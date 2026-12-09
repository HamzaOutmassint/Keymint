import { beforeEach, describe, expect, it, vi } from "vitest";
import { APIError } from "better-auth/api";

const mocks = vi.hoisted(() => ({
  revoke: vi.fn(async () => undefined),
  notify: vi.fn(),
}));

vi.mock("@/server/security/auth-lifecycle", () => ({ revokeUserAccessAfterTwoFactorChange: mocks.revoke }));
vi.mock("@/server/security/security-notifications", () => ({ notifySecurityChange: mocks.notify }));

import { handleAuthAfterHook } from "@/server/security/auth-after-hook";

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
});
