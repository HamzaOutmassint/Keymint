import { timingSafeEqual } from "node:crypto";
import { symmetricDecrypt } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { resolveServerSecurityEnvironment } from "@/lib/server-env";
import { encodeRecoveryCodes, reserveTotpStep } from "@/server/security/totp";

export { SECOND_FACTOR_HEADER } from "@/lib/security-policy";

const AUTH_SECRET = resolveServerSecurityEnvironment().authSecret;
const RECOVERY_CODE_PATTERN = /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/;

function sameCode(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function decodeRecoveryCodes(encoded: string) {
  try {
    const codes: unknown = JSON.parse(await symmetricDecrypt({ key: AUTH_SECRET, data: encoded }));
    return Array.isArray(codes) && codes.every((code) => typeof code === "string") ? codes : null;
  } catch {
    return null;
  }
}

/**
 * Consumes one recovery code. The update only matches the stored value read
 * here, so two requests racing with the same code cannot both succeed.
 */
async function consumeRecoveryCode(userId: string, code: string) {
  const factor = await prisma.twoFactor.findUnique({
    where: { userId },
    select: { backupCodes: true, verified: true },
  });
  if (!factor?.verified) return false;
  const codes = await decodeRecoveryCodes(factor.backupCodes);
  if (!codes) return false;
  const match = codes.find((candidate) => sameCode(candidate, code));
  if (!match) return false;
  const consumed = await prisma.twoFactor.updateMany({
    where: { userId, backupCodes: factor.backupCodes },
    data: { backupCodes: await encodeRecoveryCodes(codes.filter((candidate) => candidate !== match)) },
  });
  return consumed.count === 1;
}

/**
 * Checks a current authenticator code or an unused recovery code. A TOTP code
 * claims its time step, so the same code cannot confirm a second action.
 */
export async function verifySecondFactor(userId: string, rawCode: string) {
  const code = rawCode.trim();
  if (/^\d{6}$/.test(code)) {
    const factor = await prisma.twoFactor.findUnique({
      where: { userId },
      select: { verified: true },
    });
    if (!factor?.verified) return false;
    return (await reserveTotpStep(userId, code)) === "reserved";
  }
  if (RECOVERY_CODE_PATTERN.test(code)) return consumeRecoveryCode(userId, code);
  return false;
}
