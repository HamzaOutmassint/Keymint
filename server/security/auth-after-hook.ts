import { isAPIError } from "better-auth/api";
import { revokeUserAccessAfterTwoFactorChange } from "@/server/security/auth-lifecycle";
import { notifySecurityChange } from "@/server/security/security-notifications";

const FACTOR_CHANGE_EVENTS = {
  "/two-factor/disable": "totp-disabled",
  "/two-factor/generate-backup-codes": "recovery-codes-regenerated",
  "/passkey/verify-registration": "passkey-added",
} as const;

const SESSION_REVOCATION_PATHS = new Set(["/revoke-session", "/revoke-other-sessions", "/revoke-sessions"]);

type SessionLike = { user: { id: string }; session: { token: string } };

/** The parts of Better Auth's after-hook context this handler reads. */
export type AuthAfterHookContext = {
  path: string;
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

export async function handleAuthAfterHook({ path, context }: AuthAfterHookContext) {
  if (!succeeded(context.returned)) return;

  const session = context.session;
  if (session) {
    const event = FACTOR_CHANGE_EVENTS[path as keyof typeof FACTOR_CHANGE_EVENTS];
    if (event) {
      // Disabling 2FA replaces the session; keep the one the user now holds.
      const keepToken = context.newSession?.session.token ?? session.session.token;
      await revokeUserAccessAfterTwoFactorChange(session.user.id, keepToken);
      notifySecurityChange(session.user.id, event);
    }
    if (SESSION_REVOCATION_PATHS.has(path)) {
      notifySecurityChange(session.user.id, "sessions-revoked");
    }
  }

  if (path === "/two-factor/verify-backup-code") {
    const returned = context.returned as { user?: { id?: string } };
    if (returned.user?.id) notifySecurityChange(returned.user.id, "recovery-code-used");
  }
}
