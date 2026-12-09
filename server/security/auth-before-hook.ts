import { APIError } from "better-auth/api";
import { assertRateLimit } from "@/server/rate-limit";
import { verifyAccountPassword } from "@/server/security/reauthentication";
import { SECOND_FACTOR_HEADER, verifySecondFactor } from "@/server/security/second-factor";
import { logActivityBestEffort } from "@/server/activity";

/** Better Auth routes that check the login password of a signed-in user. */
export const PASSWORD_CHECK_PATHS = new Set([
  "/change-password",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/generate-backup-codes",
]);

/** Routes that weaken or replace 2FA, so they need a current second factor. */
export const SECOND_FACTOR_PATHS = new Set([
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/passkey/verify-registration",
]);

/** Five attempts per five minutes, shared with Keymint's own password routes. */
export const SECURITY_ATTEMPT_LIMIT = 5;
export const SECURITY_ATTEMPT_WINDOW_SECONDS = 5 * 60;

type HookSession = { user: { id: string; twoFactorEnabled?: boolean | null } };

export type AuthBeforeHookInput = {
  path: string;
  body?: unknown;
  headers?: Headers;
  /** Resolves the caller's session from its cookie; null when signed out. */
  loadSession: () => Promise<HookSession | null>;
};

async function limitAttempts(scope: "security-password" | "security-second-factor", userId: string) {
  try {
    await assertRateLimit(`${scope}:${userId}`, userId, SECURITY_ATTEMPT_LIMIT, SECURITY_ATTEMPT_WINDOW_SECONDS);
  } catch (error) {
    if (error instanceof Response && error.status === 429) {
      throw APIError.from("TOO_MANY_REQUESTS", {
        code: "TOO_MANY_ATTEMPTS",
        message: "Too many attempts. Wait a few minutes and try again.",
      });
    }
    throw error;
  }
}

export async function handleAuthBeforeHook({ path, body, headers, loadSession }: AuthBeforeHookInput) {
  if (path === "/sign-out") {
    // Logged before the session is deleted; afterwards the user is unknown.
    const session = await loadSession();
    if (session && headers) await logActivityBestEffort(headers, session.user.id, "LOGOUT");
    return;
  }

  const checksPassword = PASSWORD_CHECK_PATHS.has(path);
  const needsSecondFactor = SECOND_FACTOR_PATHS.has(path);
  if (!checksPassword && !needsSecondFactor) return;

  const session = await loadSession();
  // Signed-out requests reach the endpoint, which rejects them itself.
  if (!session) return;
  const userId = session.user.id;

  if (checksPassword) await limitAttempts("security-password", userId);
  if (!needsSecondFactor || !session.user.twoFactorEnabled) return;

  const code = headers?.get(SECOND_FACTOR_HEADER)?.trim();
  if (!code) {
    throw APIError.from("FORBIDDEN", {
      code: "SECOND_FACTOR_REQUIRED",
      message: "Enter a code from your authenticator app or a recovery code",
    });
  }
  if (checksPassword) {
    // Check the password first, so a mistyped password does not use up a
    // recovery code or the current authenticator time step.
    const password = (body as { password?: unknown } | undefined)?.password;
    if (typeof password !== "string" || !(await verifyAccountPassword(userId, password))) {
      throw APIError.from("BAD_REQUEST", {
        code: "INVALID_PASSWORD",
        message: "The login password is incorrect",
      });
    }
  }
  await limitAttempts("security-second-factor", userId);
  if (!(await verifySecondFactor(userId, code))) {
    throw APIError.from("UNAUTHORIZED", {
      code: "INVALID_SECOND_FACTOR",
      message: "The authenticator code or recovery code is incorrect",
    });
  }
}
