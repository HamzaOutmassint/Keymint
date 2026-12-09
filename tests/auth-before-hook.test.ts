import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAPIError } from "better-auth/api";

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn(),
  verifyPassword: vi.fn(),
  verifySecondFactor: vi.fn(),
  log: vi.fn(),
}));

vi.mock("@/server/rate-limit", () => ({ assertRateLimit: mocks.rateLimit }));
vi.mock("@/server/security/reauthentication", () => ({ verifyAccountPassword: mocks.verifyPassword }));
vi.mock("@/server/security/second-factor", () => ({
  SECOND_FACTOR_HEADER: "keymint-second-factor",
  verifySecondFactor: mocks.verifySecondFactor,
}));
vi.mock("@/server/activity", () => ({ logActivityBestEffort: mocks.log }));

import { handleAuthBeforeHook } from "@/server/security/auth-before-hook";

const withTwoFactor = { user: { id: "user-1", twoFactorEnabled: true } };
const withoutTwoFactor = { user: { id: "user-1", twoFactorEnabled: false } };

function run(path: string, options: { session?: object | null; code?: string; password?: string } = {}) {
  const headers = new Headers(options.code ? { "keymint-second-factor": options.code } : {});
  const session = options.session === undefined ? withTwoFactor : options.session;
  return handleAuthBeforeHook({
    path,
    headers,
    body: options.password === undefined ? {} : { password: options.password },
    loadSession: async () => session as never,
  });
}

async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(isAPIError(error)).toBe(true);
  return error as { status: string; body?: { code?: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockResolvedValue(undefined);
  mocks.verifyPassword.mockResolvedValue(true);
  mocks.verifySecondFactor.mockResolvedValue(true);
});

describe("password attempt limit", () => {
  it.each(["/change-password", "/two-factor/disable", "/two-factor/get-totp-uri", "/two-factor/generate-backup-codes"])(
    "limits %s per account",
    async (path) => {
      await run(path, { session: withoutTwoFactor, password: "pw" });
      expect(mocks.rateLimit).toHaveBeenCalledWith("security-password:user-1", "user-1", 5, 300);
    },
  );

  it("turns the limiter's 429 into a Better Auth error", async () => {
    mocks.rateLimit.mockRejectedValue(new Response(null, { status: 429 }));
    const error = await rejection(run("/change-password", { session: withoutTwoFactor }));
    expect(error.status).toBe("TOO_MANY_REQUESTS");
  });

  it("leaves signed-out requests and other paths to the endpoint", async () => {
    await run("/change-password", { session: null });
    await run("/get-session");
    await run("/sign-in/email", { session: null });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });
});

describe("second factor for 2FA changes", () => {
  it.each(["/two-factor/disable", "/two-factor/generate-backup-codes", "/passkey/verify-registration"])(
    "requires a code for %s when 2FA is on",
    async (path) => {
      const error = await rejection(run(path, { password: "pw" }));
      expect(error.body?.code).toBe("SECOND_FACTOR_REQUIRED");
      expect(mocks.verifySecondFactor).not.toHaveBeenCalled();
    },
  );

  it("does not ask for a code when 2FA is off", async () => {
    await run("/passkey/verify-registration", { session: withoutTwoFactor });
    expect(mocks.verifySecondFactor).not.toHaveBeenCalled();
  });

  it("accepts a valid code and limits code attempts", async () => {
    await run("/two-factor/disable", { password: "pw", code: "123456" });
    expect(mocks.verifySecondFactor).toHaveBeenCalledWith("user-1", "123456");
    expect(mocks.rateLimit).toHaveBeenCalledWith("security-second-factor:user-1", "user-1", 5, 300);
  });

  it("rejects a wrong code", async () => {
    mocks.verifySecondFactor.mockResolvedValue(false);
    const error = await rejection(run("/passkey/verify-registration", { code: "000000" }));
    expect(error.body?.code).toBe("INVALID_SECOND_FACTOR");
  });

  it("checks the password before using up the code", async () => {
    mocks.verifyPassword.mockResolvedValue(false);
    const error = await rejection(run("/two-factor/generate-backup-codes", { password: "wrong", code: "AAAAA-11111" }));
    expect(error.body?.code).toBe("INVALID_PASSWORD");
    expect(mocks.verifySecondFactor).not.toHaveBeenCalled();
  });
});

describe("sign-out logging", () => {
  it("logs the sign-out before the session is removed", async () => {
    await run("/sign-out", { session: withoutTwoFactor });
    expect(mocks.log).toHaveBeenCalledWith(expect.any(Headers), "user-1", "LOGOUT");
  });

  it("logs nothing for a sign-out without a session", async () => {
    await run("/sign-out", { session: null });
    expect(mocks.log).not.toHaveBeenCalled();
  });
});
