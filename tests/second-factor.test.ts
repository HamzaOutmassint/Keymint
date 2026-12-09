import { beforeEach, describe, expect, it, vi } from "vitest";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";

const SECRET = "test-auth-secret-with-enough-length-0123456789";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  reserve: vi.fn(),
}));

vi.mock("@/lib/server-env", () => ({
  resolveServerSecurityEnvironment: () => ({ authSecret: "test-auth-secret-with-enough-length-0123456789" }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { twoFactor: { findUnique: mocks.findUnique, updateMany: mocks.updateMany } },
}));
vi.mock("@/server/security/totp", async () => {
  const crypto = await import("better-auth/crypto");
  return {
    reserveTotpStep: mocks.reserve,
    encodeRecoveryCodes: (codes: string[]) =>
      crypto.symmetricEncrypt({ key: "test-auth-secret-with-enough-length-0123456789", data: JSON.stringify(codes) }),
  };
});

import { verifySecondFactor } from "@/server/security/second-factor";

const codes = ["AAAAA-11111", "BBBBB-22222", "CCCCC-33333"];
let stored: string;

beforeEach(async () => {
  vi.clearAllMocks();
  stored = await symmetricEncrypt({ key: SECRET, data: JSON.stringify(codes) });
  mocks.findUnique.mockResolvedValue({ verified: true, backupCodes: stored });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.reserve.mockResolvedValue("reserved");
});

describe("verifySecondFactor", () => {
  it("accepts a current authenticator code by claiming its time step", async () => {
    await expect(verifySecondFactor("user-1", " 123456 ")).resolves.toBe(true);
    expect(mocks.reserve).toHaveBeenCalledWith("user-1", "123456");
  });

  it.each(["invalid", "replayed"])("rejects an authenticator code that is %s", async (result) => {
    mocks.reserve.mockResolvedValue(result);
    await expect(verifySecondFactor("user-1", "123456")).resolves.toBe(false);
  });

  it("rejects codes when two-factor authentication is not verified", async () => {
    mocks.findUnique.mockResolvedValue({ verified: false, backupCodes: stored });
    await expect(verifySecondFactor("user-1", "123456")).resolves.toBe(false);
    await expect(verifySecondFactor("user-1", "BBBBB-22222")).resolves.toBe(false);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("consumes a matching recovery code and keeps the others", async () => {
    await expect(verifySecondFactor("user-1", "BBBBB-22222")).resolves.toBe(true);
    const update = mocks.updateMany.mock.calls[0][0];
    // Compare-and-swap on the value that was read, so a racing request fails.
    expect(update.where).toEqual({ userId: "user-1", backupCodes: stored });
    const remaining = JSON.parse(await symmetricDecrypt({ key: SECRET, data: update.data.backupCodes }));
    expect(remaining).toEqual(["AAAAA-11111", "CCCCC-33333"]);
  });

  it("fails when another request consumed the codes first", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(verifySecondFactor("user-1", "BBBBB-22222")).resolves.toBe(false);
  });

  it("rejects an unknown recovery code without writing", async () => {
    await expect(verifySecondFactor("user-1", "ZZZZZ-99999")).resolves.toBe(false);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("rejects anything that is neither shape without a lookup", async () => {
    for (const code of ["", "12345", "1234567", "not a code", "AAAAA11111"]) {
      await expect(verifySecondFactor("user-1", code)).resolves.toBe(false);
    }
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("rejects recovery codes it cannot decrypt", async () => {
    mocks.findUnique.mockResolvedValue({ verified: true, backupCodes: "not-ciphertext" });
    await expect(verifySecondFactor("user-1", "AAAAA-11111")).resolves.toBe(false);
  });
});
