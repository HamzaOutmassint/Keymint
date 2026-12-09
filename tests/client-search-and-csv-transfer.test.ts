import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { searchVault, type VaultSnapshot } from "@/features/vault/data";
import { credentialFromCsv, parseCredentialCsv, serializeCredentialCsv } from "@/features/vault/transfer";
import type { Category, Credential } from "@/types/vault";

const category: Category = {
  id: "cat-local", name: "Finance", color: "#3B82F6", icon: "folder",
  updatedAt: "2026-08-02T12:00:00.000Z", _count: { credentials: 1 },
};
const credential: Credential = {
  id: "cred-local", name: "Bank", username: "alice", email: "alice@example.test",
  website: "https://bank.example.test", password: "=plaintext-password", notes: "tax notes",
  categoryId: category.id, favorite: false, createdAt: "2026-08-02T12:00:00.000Z",
  updatedAt: "2026-08-02T12:00:00.000Z", passwordUpdatedAt: "2026-08-02T12:00:00.000Z",
  lastViewed: null, category,
};
const snapshot: VaultSnapshot = {
  cursor: "1", envelopes: [], payloads: [], categories: [category], credentials: [credential], envProjects: [], payloadById: new Map(), unreadable: [],
};

describe("local decrypted search", () => {
  it.each(["bank", "alice@example", "tax notes", "finance"])("matches %s without a server query", (query) => {
    expect(searchVault(snapshot, query).credentials.map((item) => item.id)).toEqual(["cred-local"]);
  });
  it("returns no material for a blank query", () => {
    expect(searchVault(snapshot, "  ")).toEqual({ credentials: [], categories: [], envProjects: [], recent: [] });
  });
});

describe("local CSV import/export", () => {
  it("round-trips bounded rows and neutralizes spreadsheet formulas", () => {
    const csv = serializeCredentialCsv([credential]);
    expect(csv).not.toContain('"=plaintext-password"');
    expect(csv).toContain('"\'=plaintext-password"');
    expect(parseCredentialCsv(csv)).toEqual([{
      name: "Bank", username: "alice", email: "alice@example.test",
      website: "https://bank.example.test", password: "'=plaintext-password",
      notes: "tax notes", category: "Finance", favorite: "false",
    }]);
  });
  it("exports credentials only, never environment variables", () => {
    const settings = readFileSync("app/(vault)/settings/page.tsx", "utf8");
    const calls = settings.match(/serializeCredentialCsv\([^)]*\)/g) ?? [];
    expect(calls).toEqual(["serializeCredentialCsv(vault.data.credentials)"]);
    const csv = serializeCredentialCsv(snapshot.credentials);
    expect(csv.split("\n")[0]).not.toMatch(/environment|variable|project/i);
  });

  it("rejects non-canonical headers and malformed quoted fields", () => {
    expect(() => parseCredentialCsv("password,name\nsecret,item\n")).toThrow(/header/);
    expect(() => parseCredentialCsv('name,username,email,website,password,notes,category,favorite\n"unterminated')).toThrow(/unterminated/);
  });
});

describe("CSV import into an existing credential", () => {
  const existing = {
    categoryId: "folder-1",
    email: "old@example.test",
    favorite: true,
    lastViewedAt: "2026-11-01T00:00:00.000Z",
    name: "Bank",
    notes: "old notes",
    password: "same-password",
    passwordUpdatedAt: "2026-10-01T00:00:00.000Z",
    username: "alice",
    website: "https://bank.example.test",
    recoveryCodes: { codes: [{ code: "abcde-12345", usedAt: null }], updatedAt: "2026-10-01T00:00:00.000Z" },
  };
  const row = {
    email: "new@example.test", favorite: false, name: "Bank", notes: "new notes",
    password: "same-password", username: "alice", website: "https://bank.example.test",
  };
  const now = "2026-12-09T12:00:00.000Z";

  it("keeps recovery codes, last viewed time, and the folder when the row names none", () => {
    const merged = credentialFromCsv(row, null, now, existing);
    expect(merged.recoveryCodes).toEqual(existing.recoveryCodes);
    expect(merged.lastViewedAt).toBe(existing.lastViewedAt);
    expect(merged.categoryId).toBe("folder-1");
    expect(merged).toMatchObject({ email: "new@example.test", notes: "new notes", favorite: false });
  });

  it("changes the password date only when the password changes", () => {
    expect(credentialFromCsv(row, null, now, existing).passwordUpdatedAt).toBe(existing.passwordUpdatedAt);
    expect(credentialFromCsv({ ...row, password: "rotated" }, null, now, existing).passwordUpdatedAt).toBe(now);
  });

  it("uses the folder the row names", () => {
    expect(credentialFromCsv(row, "folder-2", now, existing).categoryId).toBe("folder-2");
  });

  it("builds a fresh value for a new credential", () => {
    expect(credentialFromCsv(row, null, now)).toEqual({ ...row, categoryId: null, lastViewedAt: null, passwordUpdatedAt: now });
  });
});
