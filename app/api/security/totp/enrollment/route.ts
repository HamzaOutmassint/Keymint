import { z } from "zod";
import { logActivityBestEffort } from "@/server/activity";
import { ApiError, assertSameOrigin, handleApiError, ok, parseJson, requireSession } from "@/server/http";
import { assertRateLimit } from "@/server/rate-limit";
import { revokeUserAccessAfterTwoFactorChange } from "@/server/security/auth-lifecycle";
import { verifyAccountPassword } from "@/server/security/reauthentication";
import { beginTotpEnrollment, completeTotpEnrollment } from "@/server/security/totp";
import { notifySecurityChange } from "@/server/security/security-notifications";
import { verifySecondFactor } from "@/server/security/second-factor";

const startSchema = z.object({
  password: z.string().min(1).max(128),
  // Required to replace an active authenticator: the current code or a recovery code.
  secondFactor: z.string().min(1).max(64).optional(),
});
const completeSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await requireSession(request);
    const { password, secondFactor } = await parseJson(request, startSchema, 1_024);
    await assertRateLimit(
      `security-password:${session.user.id}`,
      session.user.id,
      5,
      5 * 60,
    );
    if (!(await verifyAccountPassword(session.user.id, password))) {
      throw new ApiError(401, "The login password is incorrect");
    }
    if (session.user.twoFactorEnabled) {
      if (!secondFactor) {
        throw new ApiError(403, "Enter a code from your current authenticator app or a recovery code");
      }
      await assertRateLimit(
        `security-second-factor:${session.user.id}`,
        session.user.id,
        5,
        5 * 60,
      );
      if (!(await verifySecondFactor(session.user.id, secondFactor))) {
        throw new ApiError(401, "The authenticator code or recovery code is incorrect");
      }
    }
    return ok(await beginTotpEnrollment(session.user.id, session.user.email));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await requireSession(request);
    const { code } = await parseJson(request, completeSchema, 1_024);
    const replacing = !!session.user.twoFactorEnabled;
    const status = await completeTotpEnrollment(session.user.id, code);
    if (status === "invalid") throw new ApiError(401, "Enter a valid authentication code");
    if (status === "expired") throw new ApiError(410, "This enrollment expired. Start again.");
    if (status !== "completed") throw new ApiError(409, "This enrollment was already completed or replaced");
    await revokeUserAccessAfterTwoFactorChange(
      session.user.id,
      session.session.token,
    );
    notifySecurityChange(session.user.id, replacing ? "totp-replaced" : "totp-enabled");
    await logActivityBestEffort(request, session.user.id, "SETTINGS_CHANGED");
    return ok({ status: true });
  } catch (error) {
    return handleApiError(error);
  }
}
