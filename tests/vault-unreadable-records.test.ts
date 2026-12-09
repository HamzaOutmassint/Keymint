import { describe, expect, it } from "vitest";
import { VaultCryptoRuntime } from "@/features/vault/crypto-runtime";
import { decodeBase64Url, encodeBase64Url } from "@/lib/vault-crypto";

const NOW = "2026-12-09T10:00:00.000Z";
const credential = {
  categoryId: null, email: "", favorite: false, lastViewedAt: null,
  name: "Example", notes: "", password: "secret",
  passwordUpdatedAt: NOW, username: "alice", website: "",
};

describe("opening a vault that holds an unreadable record", () => {
  it("sets the bad record aside and still opens the others", async () => {
    const runtime = new VaultCryptoRuntime();
    const setup = await runtime.beginSetup({
      ownerId: "user-1",
      vaultId: "5a0fdb76-2ec2-4e0d-b6ac-30d339325c92",
      masterPassword: "correct-master-password",
    });
    await runtime.confirmSetup(setup.recoveryKey);
    const good = await runtime.encryptRecord({ id: "good", type: "credential", now: NOW, value: credential });
    const victim = await runtime.encryptRecord({ id: "victim", type: "credential", now: NOW, value: credential });

    // Someone with only a session stores random ciphertext under a valid header.
    const garbage = decodeBase64Url(victim.envelope.ciphertext);
    crypto.getRandomValues(garbage);
    const forged = { ...victim.envelope, ciphertext: encodeBase64Url(garbage) };

    await expect(runtime.decryptRecords([good.envelope, forged])).rejects.toThrow();
    const opened = await runtime.openRecords([good.envelope, forged]);
    expect(opened.payloads.map((item) => item.id)).toEqual(["good"]);
    expect(opened.unreadable).toEqual([{ id: "victim", revision: "1" }]);

    // The tombstone for it needs only the plaintext id and revision.
    const tombstone = await runtime.deleteRecord({ id: "victim", revision: "1" } as never, NOW);
    expect(tombstone.protected).toMatchObject({ recordId: "victim", revision: "2", state: "deleted" });
    runtime.lock();
  }, 30_000);
});
