import { isAPIError } from "better-auth/api";
import {
  revokeUserAccessAfterTwoFactorChange,
  revokeVerificationStateAfterPasswordReset,
} from "@/server/security/auth-lifecycle";
import { notifySecurityChange } from "@/server/security/security-notifications";
import { logActivityBestEffort } from "@/server/activity";

const FACTOR_CHANGE_EVENTS = {
  "/two-factor/disable": "totp-disabled",
  "/two-factor/generate-backup-codes": "recovery-codes-regenerated",
  "/passkey/verify-registration": "passkey-added",
} as const;

const SESSION_REVOCATION_PATHS = new Set(["/revoke-session", "/revoke-other-sessions", "/revoke-sessions"]);

/** Endpoints that finish a sign-in by issuing a new session. */
export const SIGN_IN_PATHS = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/passkey/verify-authentication",
]);

type SessionLike = { user: { id: string }; session: { token: string } };

/** The parts of Better Auth's after-hook context these handlers read. */
export type AuthAfterHookContext = {
  path: string;
  headers?: Headers;
  context: {
    session?: SessionLike | null;
    newSession?: SessionLike | null;
    returned?: unknown;
  };
};

/**
 * Better Auth runs after-hooks for failed requests too, with the thrown
 * APIError in `returned`. Only a successful response may revoke access or send
 * a security notice; otherwise a wrong password on "disable 2FA" would sign
 * the owner out and delete pending password-reset links.
 */
function succeeded(returned: unknown) {
  if (returned === undefined || returned === null || isAPIError(returned)) return false;
  if (returned instanceof Response) return returned.ok;
  return true;
}

export async function handleAuthAfterHook({ path, headers, context }: AuthAfterHookContext) {
  if (!succeeded(context.returned)) return;

  const session = context.session;
  if (session) {
    const userId = session.user.id;
    const event = FACTOR_CHANGE_EVENTS[path as keyof typeof FACTOR_CHANGE_EVENTS];
    if (event) {
      // Disabling 2FA replaces the session; keep the one the user now holds.
      const keepToken = context.newSession?.session.token ?? session.session.token;
      await revokeUserAccessAfterTwoFactorChange(userId, keepToken);
      notifySecurityChange(userId, event);
    }
    if (SESSION_REVOCATION_PATHS.has(path)) notifySecurityChange(userId, "sessions-revoked");
    if (path === "/change-password") {
      // Pending reset links and trusted-device grants predate the new password.
      await revokeVerificationStateAfterPasswordReset(userId);
      notifySecurityChange(userId, "password-changed");
    }
    if ((event || SESSION_REVOCATION_PATHS.has(path) || path === "/change-password") && headers) {
      await logActivityBestEffort(headers, userId, "SETTINGS_CHANGED");
    }
  }

  if (path === "/two-factor/verify-backup-code") {
    const returned = context.returned as { user?: { id?: string } };
    if (returned.user?.id) notifySecurityChange(returned.user.id, "recovery-code-used");
  }
}

/**
 * Logs a completed sign-in. This runs after the two-factor plugin's hook,
 * which clears `newSession` when a password sign-in still needs a second
 * factor; the sign-in is logged when that factor is verified instead. A
 * request that already had a session is a factor check, not a sign-in.
 */
export async function handleSignInAfterHook({ path, headers, context }: AuthAfterHookContext) {
  if (!SIGN_IN_PATHS.has(path) || !headers) return;
  if (!succeeded(context.returned) || context.session || !context.newSession) return;
  await logActivityBestEffort(headers, context.newSession.user.id, "LOGIN");
}
