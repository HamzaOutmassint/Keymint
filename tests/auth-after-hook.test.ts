import { beforeEach, describe, expect, it, vi } from "vitest";
import { APIError } from "better-auth/api";

const mocks = vi.hoisted(() => ({
  revoke: vi.fn(async () => undefined),
  notify: vi.fn(),
  revokeVerification: vi.fn(async () => undefined),
  log: vi.fn(async () => undefined),
}));

vi.mock("@/server/security/auth-lifecycle", () => ({
  revokeUserAccessAfterTwoFactorChange: mocks.revoke,
  revokeVerificationStateAfterPasswordReset: mocks.revokeVerification,
}));
vi.mock("@/server/security/security-notifications", () => ({ notifySecurityChange: mocks.notify }));
vi.mock("@/server/activity", () => ({ logActivityBestEffort: mocks.log }));

import { handleAuthAfterHook, handleSignInAfterHook } from "@/server/security/auth-after-hook";

const headers = new Headers({ "user-agent": "test" });

const session = { user: { id: "user-1" }, session: { token: "old-token" } };
const wrongPassword = APIError.from("BAD_REQUEST", { code: "INVALID_PASSWORD", message: "Invalid password" });

beforeEach(() => vi.clearAllMocks());

describe("Better Auth after-hook", () => {
  it.each(["/two-factor/disable", "/two-factor/generate-backup-codes", "/passkey/verify-registration"])(
    "does nothing when %s fails",
    async (path) => {
      await handleAuthAfterHook({ path, context: { session, returned: wrongPassword } });
      expect(mocks.revoke).not.toHaveBeenCalled();
      expect(mocks.notify).not.toHaveBeenCalled();
      expect(mocks.log).not.toHaveBeenCalled();
    },
  );

  it("does nothing when the endpoint returned no result", async () => {
    await handleAuthAfterHook({ path: "/two-factor/disable", context: { session } });
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it("does nothing for an unsuccessful Response", async () => {
    const returned = new Response(null, { status: 400 });
    await handleAuthAfterHook({ path: "/two-factor/disable", context: { session, returned } });
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it("keeps the replacement session when 2FA is disabled", async () => {
    const newSession = { user: { id: "user-1" }, session: { token: "new-token" } };
    await handleAuthAfterHook({
      path: "/two-factor/disable",
      context: { session, newSession, returned: { status: true } },
    });
    expect(mocks.revoke).toHaveBeenCalledWith("user-1", "new-token");
    expect(mocks.notify).toHaveBeenCalledWith("user-1", "totp-disabled");
  });

  it("keeps the current session after regenerating recovery codes", async () => {
    await handleAuthAfterHook({
      path: "/two-factor/generate-backup-codes",
      context: { session, returned: { status: true, backupCodes: [] } },
    });
    expect(mocks.revoke).toHaveBeenCalledWith("user-1", "old-token");
    expect(mocks.notify).toHaveBeenCalledWith("user-1", "recovery-codes-regenerated");
  });

  it("notifies on successful session revocation only", async () => {
    await handleAuthAfterHook({ path: "/revoke-other-sessions", context: { session, returned: wrongPassword } });
    expect(mocks.notify).not.toHaveBeenCalled();
    await handleAuthAfterHook({ path: "/revoke-other-sessions", context: { session, returned: { status: true } } });
    expect(mocks.notify).toHaveBeenCalledWith("user-1", "sessions-revoked");
  });

  it("notifies when a recovery code signs the user in", async () => {
    await handleAuthAfterHook({
      path: "/two-factor/verify-backup-code",
      context: { returned: { token: "t", user: { id: "user-2" } } },
    });
    expect(mocks.notify).toHaveBeenCalledWith("user-2", "recovery-code-used");
  });

  it("logs factor changes and session revocations on the server", async () => {
    await handleAuthAfterHook({
      path: "/passkey/verify-registration",
      headers,
      context: { session, returned: { id: "passkey-1" } },
    });
    await handleAuthAfterHook({
      path: "/revoke-session",
      headers,
      context: { session, returned: { status: true } },
    });
    expect(mocks.log).toHaveBeenCalledTimes(2);
    expect(mocks.log).toHaveBeenCalledWith(headers, "user-1", "SETTINGS_CHANGED");
  });

  it("notifies, logs and drops reset links after a login password change", async () => {
    await handleAuthAfterHook({
      path: "/change-password",
      headers,
      context: { session, returned: { token: null, user: { id: "user-1" } } },
    });
    expect(mocks.revokeVerification).toHaveBeenCalledWith("user-1");
    expect(mocks.notify).toHaveBeenCalledWith("user-1", "password-changed");
    expect(mocks.log).toHaveBeenCalledWith(headers, "user-1", "SETTINGS_CHANGED");
  });

  it("does nothing when a login password change fails", async () => {
    await handleAuthAfterHook({ path: "/change-password", headers, context: { session, returned: wrongPassword } });
    expect(mocks.revokeVerification).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });
});

describe("server-side sign-in logging", () => {
  const issued = { user: { id: "user-3" }, session: { token: "fresh" } };

  it.each(["/sign-in/email", "/two-factor/verify-totp", "/two-factor/verify-backup-code", "/passkey/verify-authentication"])(
    "logs a sign-in completed by %s",
    async (path) => {
      await handleSignInAfterHook({ path, headers, context: { newSession: issued, returned: { token: "fresh" } } });
      expect(mocks.log).toHaveBeenCalledWith(headers, "user-3", "LOGIN");
    },
  );

  it("does not log a password sign-in that still waits for a second factor", async () => {
    // The two-factor plugin clears newSession before this hook runs.
    await handleSignInAfterHook({
      path: "/sign-in/email",
      headers,
      context: { newSession: null, returned: { twoFactorRedirect: true } },
    });
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it("does not log failed sign-ins, factor checks with a session, or other paths", async () => {
    await handleSignInAfterHook({ path: "/two-factor/verify-totp", headers, context: { newSession: issued, returned: wrongPassword } });
    await handleSignInAfterHook({ path: "/two-factor/verify-totp", headers, context: { session, newSession: issued, returned: { status: true } } });
    await handleSignInAfterHook({ path: "/two-factor/disable", headers, context: { session, newSession: issued, returned: { status: true } } });
    expect(mocks.log).not.toHaveBeenCalled();
  });
});
