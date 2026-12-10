import { describe, expect, it } from "vitest";

import { VaultCryptoRuntime } from "@/features/vault/crypto-runtime";
import { measureEnvProjectRecordBytes } from "@/lib/env-projects";
import {
  AuthenticationError,
  canonicalizeJson,
  createVaultRecordProtectedHeader,
  decryptBackup,
  decryptVaultRecord,
  encodeUtf8,
  encryptBackup,
  encryptVaultRecord,
  MAX_ENV_ENVIRONMENTS,
  MAX_ENV_VALUE_LENGTH,
  MAX_ENV_VARIABLE_NOTE_LENGTH,
  MAX_ENV_VARIABLES_PER_ENVIRONMENT,
  MAX_RECORD_PLAINTEXT_BYTES,
  secureErase,
  validateVaultRecordEnvelope,
  validateVaultRecordProtectedHeader,
  type EnvProjectValueV1,
  type VaultPayload,
} from "@/lib/vault-crypto";

const OWNER_ID = "user_env";
const VAULT_ID = "11111111-1111-4111-8111-111111111111";
const RECORD_ID = "22222222-2222-4222-8222-222222222222";
const DEV_ID = "33333333-3333-4333-8333-333333333333";
const PROD_ID = "44444444-4444-4444-8444-444444444444";
const AT = "2026-12-08T12:00:00.000Z";
// A value that must never appear in an error message or in ciphertext.
const SENTINEL = "sentinel-value-7f3a9c";

function project(overrides: Partial<EnvProjectValueV1> = {}): EnvProjectValueV1 {
  return {
    environments: [
      {
        id: DEV_ID,
        name: "Development",
        variables: [
          { key: "DATABASE_URL", secret: true, value: `postgres://dev:${SENTINEL}@localhost/app` },
          { key: "NEXT_PUBLIC_SITE_URL", secret: false, value: "http://localhost:3000" },
        ],
      },
      { id: PROD_ID, name: "Production", variables: [] },
    ],
    favorite: false,
    name: "Keymint demo",
    notes: "",
    ...overrides,
  };
}

function payload(value: unknown, revision = "1"): VaultPayload {
  return {
    createdAt: AT, id: RECORD_ID, payloadVersion: 1, revision,
    type: "envProject", updatedAt: AT, value,
  } as VaultPayload;
}

function header(recordType: "envProject" | "credential" = "envProject", revision = "1") {
  return createVaultRecordProtectedHeader({
    ownerId: OWNER_ID, vaultId: VAULT_ID, recordId: RECORD_ID, keyVersion: 1,
    revision, state: "active", recordType,
  });
}

function without(value: EnvProjectValueV1, key: keyof EnvProjectValueV1): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  delete copy[key];
  return copy;
}

function withVariable(variable: unknown): EnvProjectValueV1 {
  const value = project();
  (value.environments[0].variables as unknown[]).push(variable);
  return value;
}

function withEnvironment(environment: unknown): EnvProjectValueV1 {
  const value = project();
  (value.environments as unknown[]).push(environment);
  return value;
}

async function encrypt(value: unknown, vaultKey = new Uint8Array(32).fill(7)) {
  return encryptVaultRecord({ vaultKey, protected: header(), payload: payload(value) });
}

describe("environment project records", () => {
  it("round-trips a project without exposing values in the ciphertext", async () => {
    const vaultKey = new Uint8Array(32).fill(51);
    const original = payload(project());
    const envelope = await encryptVaultRecord({ vaultKey, protected: header(), payload: original });
    expect(JSON.stringify(envelope)).not.toContain(SENTINEL);
    expect(JSON.stringify(envelope)).not.toContain("DATABASE_URL");
    expect(envelope.protected.envelopeVersion === 2 && envelope.protected.recordType).toBe("envProject");
    expect(await decryptVaultRecord(vaultKey, envelope)).toEqual(original);
    secureErase(vaultKey);
  });

  it("is accepted by the server's opaque envelope validator", async () => {
    const envelope = await encrypt(project());
    expect(() => validateVaultRecordEnvelope(structuredClone(envelope))).not.toThrow();
  });

  it("rejects an envProject header on a deleted record", () => {
    expect(() => validateVaultRecordProtectedHeader({ ...header(), state: "deleted" })).toThrow(/record type/);
  });

  it("fails authentication when the record type is swapped to credential", async () => {
    const vaultKey = new Uint8Array(32).fill(52);
    const envelope = await encrypt(project(), vaultKey);
    const tampered = structuredClone(envelope);
    if (tampered.protected.envelopeVersion !== 2) throw new Error("Expected a V2 header");
    tampered.protected.recordType = "credential";
    await expect(decryptVaultRecord(vaultKey, tampered)).rejects.toBeInstanceOf(AuthenticationError);
    secureErase(vaultKey);
  });

  it("refuses to encrypt a project under a credential header", async () => {
    await expect(encryptVaultRecord({
      vaultKey: new Uint8Array(32).fill(53), protected: header("credential"), payload: payload(project()),
    })).rejects.toThrow(/record type/);
  });

  it("accepts the documented edge cases", async () => {
    const value = project({
      notes: "Line one\nLine two\twith a tab",
      environments: [{
        id: DEV_ID,
        name: "Staging (EU)",
        variables: [
          { key: "EMPTY", secret: true, value: "" },
          { key: "PEM", secret: true, value: "-----BEGIN-----\r\nabc\n-----END-----" },
          { key: "_UNDERSCORE.dotted-name", secret: false, value: "  padded  " },
          { key: "lowercase", secret: false, value: "ünïcödé ✓" },
          { key: "K".repeat(256), secret: true, value: "x" },
          { key: "WITH_NOTE", secret: true, value: "x", note: "Stripe key for checkout\nRotate yearly" },
          { key: "LONG_NOTE", secret: false, value: "x", note: "n".repeat(MAX_ENV_VARIABLE_NOTE_LENGTH) },
        ],
      }],
    });
    await expect(encrypt(value)).resolves.toBeDefined();
  });

  it.each([
    ["unknown project key", { ...project(), color: "red" }],
    ["missing favorite", without(project(), "favorite")],
    ["non-boolean favorite", project({ favorite: "yes" as unknown as boolean })],
    ["empty name", project({ name: "" })],
    ["untrimmed name", project({ name: " Keymint " })],
    ["over-long name", project({ name: "x".repeat(121) })],
    ["name with a newline", project({ name: "Key\nmint" })],
    ["name with a zero-width space", project({ name: "Key​mint" })],
    ["name with a bidi override", project({ name: "Key‮mint" })],
    ["name with a line separator", project({ name: "Key mint" })],
    ["over-long notes", project({ notes: "x".repeat(2001) })],
    ["notes with an escape character", project({ notes: "\u001b[31m" })],
    ["no environments", project({ environments: [] })],
    ["too many environments", project({
      environments: Array.from({ length: MAX_ENV_ENVIRONMENTS + 1 }, (_, index) => ({
        id: crypto.randomUUID(), name: `Env ${index}`, variables: [],
      })),
    })],
    ["unknown environment key", withEnvironment({ id: crypto.randomUUID(), name: "QA", variables: [], color: "red" })],
    ["non-UUID environment id", withEnvironment({ id: "qa", name: "QA", variables: [] })],
    ["duplicate environment id", withEnvironment({ id: DEV_ID, name: "QA", variables: [] })],
    ["duplicate environment name, case-insensitive", withEnvironment({ id: crypto.randomUUID(), name: "PRODUCTION", variables: [] })],
    ["empty environment name", withEnvironment({ id: crypto.randomUUID(), name: "", variables: [] })],
    ["over-long environment name", withEnvironment({ id: crypto.randomUUID(), name: "e".repeat(41), variables: [] })],
    ["variables not an array", withEnvironment({ id: crypto.randomUUID(), name: "QA", variables: {} })],
    ["too many variables", withEnvironment({
      id: crypto.randomUUID(),
      name: "QA",
      variables: Array.from({ length: MAX_ENV_VARIABLES_PER_ENVIRONMENT + 1 }, (_, index) => ({ key: `K${index}`, secret: false, value: "" })),
    })],
    ["unknown variable key", withVariable({ key: "A", secret: true, value: "x", comment: "hi" })],
    ["empty note", withVariable({ key: "A", secret: true, value: "x", note: "" })],
    ["untrimmed note", withVariable({ key: "A", secret: true, value: "x", note: " Stripe key " })],
    ["non-string note", withVariable({ key: "A", secret: true, value: "x", note: 1 })],
    ["null note", withVariable({ key: "A", secret: true, value: "x", note: null })],
    ["over-long note", withVariable({ key: "A", secret: true, value: "x", note: "n".repeat(MAX_ENV_VARIABLE_NOTE_LENGTH + 1) })],
    ["note with an escape character", withVariable({ key: "A", secret: true, value: "x", note: "\u001b[31m" })],
    ["missing secret flag", withVariable({ key: "A", value: "x" })],
    ["non-string value", withVariable({ key: "A", secret: true, value: 1 })],
    ["key starting with a digit", withVariable({ key: "1A", secret: true, value: "x" })],
    ["key with a space", withVariable({ key: "A B", secret: true, value: "x" })],
    ["key with an equals sign", withVariable({ key: "A=B", secret: true, value: "x" })],
    ["empty key", withVariable({ key: "", secret: true, value: "x" })],
    ["over-long key", withVariable({ key: "K".repeat(257), secret: true, value: "x" })],
    ["duplicate key", withVariable({ key: "DATABASE_URL", secret: true, value: "x" })],
  ])("rejects %s", async (_label, value) => {
    await expect(encrypt(value)).rejects.toThrow();
  });

  it.each([
    ["NUL", "\u0000"],
    ["escape", "\u001b[2J"],
    ["vertical tab", "\u000b"],
    ["form feed", "\u000c"],
    ["DEL", "\u007f"],
    ["C1 control", "\u009b"],
  ])("rejects a value containing %s without echoing it", async (_label, character) => {
    const error = await encrypt(withVariable({ key: "BAD", secret: true, value: `${SENTINEL}${character}` })).catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("BAD");
    expect((error as Error).message).not.toContain(SENTINEL);
  });

  it("rejects an over-long value without echoing it", async () => {
    const error = await encrypt(withVariable({
      key: "LONG", secret: true, value: SENTINEL + "x".repeat(MAX_ENV_VALUE_LENGTH),
    })).catch((caught) => caught);
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).not.toContain(SENTINEL);
  });

  it("accepts a payload of exactly 64 KiB and rejects one byte more", async () => {
    const sized = (length: number) => project({
      environments: [{ id: DEV_ID, name: "Development", variables: [{ key: "BIG", secret: true, value: "a".repeat(length) }] }],
    });
    const base = encodeUtf8(canonicalizeJson(payload(sized(0)))).byteLength;
    const exact = sized(MAX_RECORD_PLAINTEXT_BYTES - base);
    expect(encodeUtf8(canonicalizeJson(payload(exact))).byteLength).toBe(MAX_RECORD_PLAINTEXT_BYTES);
    await expect(encrypt(exact)).resolves.toBeDefined();
    await expect(encrypt(sized(MAX_RECORD_PLAINTEXT_BYTES - base + 1))).rejects.toBeInstanceOf(RangeError);
  });

  it("measures the size with worst-case metadata, so later metadata changes always fit", () => {
    const value = project({ favorite: true });
    const actual = encodeUtf8(canonicalizeJson(payload(value, "1"))).byteLength;
    const worst = encodeUtf8(canonicalizeJson(payload({ ...value, favorite: false }, "18446744073709551615"))).byteLength;
    expect(measureEnvProjectRecordBytes(value)).toBeGreaterThanOrEqual(actual);
    expect(measureEnvProjectRecordBytes(value)).toBeGreaterThanOrEqual(worst);
  });

  it("survives an encrypted .kmvault backup round trip", async () => {
    const vaultKey = new Uint8Array(32).fill(54);
    const recoverySecret = new Uint8Array(32).fill(55);
    const original = payload(project());
    const record = await encryptVaultRecord({ vaultKey, protected: header(), payload: original });
    const backup = await encryptBackup({
      backupId: "55555555-5555-4555-8555-555555555555",
      createdAt: AT,
      exportedAt: AT,
      source: { keyVersion: 1, ownerId: OWNER_ID, vaultId: VAULT_ID },
      records: [record],
      vaultKey,
      protection: { type: "recovery-key", recoverySecret },
    });
    expect(JSON.stringify(backup)).not.toContain(SENTINEL);
    const opened = await decryptBackup(backup, { type: "recovery-key", recoverySecret });
    expect(opened.records).toEqual([original]);
    secureErase(vaultKey, recoverySecret, opened.vaultKey);
  });

  it("is deleted with a tombstone and re-encrypted by Vault Key rotation", async () => {
    const runtime = new VaultCryptoRuntime();
    const setup = await runtime.beginSetup({
      ownerId: OWNER_ID, vaultId: VAULT_ID, masterPassword: "old-master-password",
    });
    await runtime.confirmSetup(setup.recoveryKey);
    const created = await runtime.encryptRecord({
      type: "envProject", now: AT, value: project() as unknown as Parameters<typeof runtime.encryptRecord>[0]["value"],
    });

    const tombstone = await runtime.deleteRecord(created.payload, AT);
    expect(tombstone.protected).toMatchObject({ recordType: "tombstone", state: "deleted", revision: "2" });
    expect(JSON.stringify(tombstone)).not.toContain(SENTINEL);

    const pending = await runtime.beginKeyRotation("new-master-password");
    await runtime.confirmKeyRotation(pending.recoveryKey);
    const [rotated] = await runtime.rotateRecordEnvelopes([created.envelope]);
    expect(rotated.envelope.protected).toMatchObject({ keyVersion: 2, recordType: "envProject" });
    runtime.adoptKeyRotation();
    const [decrypted] = await runtime.decryptRecords([rotated.envelope]);
    expect(decrypted).toMatchObject({ type: "envProject", value: project() });
    runtime.lock();
  }, 60_000);
});
