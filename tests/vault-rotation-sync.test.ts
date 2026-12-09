import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { syncSequence: number; recordId: string };

const mocks = vi.hoisted(() => ({
  rows: [] as Row[],
  vault: { id: "vault-1", syncSequence: 0, currentKeyVersion: 2 },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    vault: {
      findFirst: vi.fn(async () => mocks.vault),
      findUnique: vi.fn(async () => ({ syncSequence: mocks.vault.syncSequence })),
    },
    vaultRecord: {
      findMany: vi.fn(async (args: { where: { syncSequence: { gt: number; lte: number } }; take: number }) =>
        mocks.rows
          .filter((row) => row.syncSequence > args.where.syncSequence.gt && row.syncSequence <= args.where.syncSequence.lte)
          .sort((a, b) => a.syncSequence - b.syncSequence || a.recordId.localeCompare(b.recordId))
          .slice(0, args.take),
      ),
    },
  },
}));

vi.mock("@/server/v2-vault", () => ({
  serializeVaultRecord: (row: Row) => ({ protected: { recordId: row.recordId } }),
  validateMutationRecord: vi.fn(),
  validateRotationWrapper: vi.fn(),
  recordCreateData: vi.fn(),
  wrapperCreateData: vi.fn(),
}));

import { MAX_RECORDS_PER_SYNC_SEQUENCE, MAX_VAULT_RECORDS, VAULT_SYNC_PAGE_SIZE } from "@/lib/vault-limits";
import { rotationSyncSequences } from "@/server/vault-key-rotation";
import { selectSyncPage, syncEncryptedRecords } from "@/server/vault-record-storage";

/** Lays out records exactly as a rotation commit writes them. */
function rotatedVault(count: number, snapshotSequence: number) {
  const sequences = rotationSyncSequences(count, snapshotSequence);
  mocks.rows = Array.from({ length: count }, (_, index) => ({
    recordId: `record-${String(index).padStart(5, "0")}`,
    syncSequence: sequences.sequenceAt(index),
  }));
  mocks.vault.syncSequence = sequences.finalSequence;
  return sequences;
}

async function syncEverything() {
  const seen: string[] = [];
  let cursor = 0;
  for (let page = 0; page < 100; page += 1) {
    const result = await syncEncryptedRecords("user-1", cursor);
    seen.push(...result.records.map((record) => record.protected.recordId));
    cursor = Number(result.cursor);
    if (!result.hasMore) return seen;
  }
  throw new Error("sync did not finish");
}

beforeEach(() => {
  mocks.rows = [];
  mocks.vault.syncSequence = 0;
});

describe("sync after a Vault Key rotation", () => {
  it("keeps every sequence group small enough for one sync page", () => {
    expect(MAX_RECORDS_PER_SYNC_SEQUENCE).toBeLessThanOrEqual(VAULT_SYNC_PAGE_SIZE);
    const sequences = rotationSyncSequences(MAX_VAULT_RECORDS, 41);
    const groups = new Map<number, number>();
    for (let index = 0; index < MAX_VAULT_RECORDS; index += 1) {
      const sequence = sequences.sequenceAt(index);
      groups.set(sequence, (groups.get(sequence) ?? 0) + 1);
    }
    expect(Math.max(...groups.values())).toBe(MAX_RECORDS_PER_SYNC_SEQUENCE);
    expect(Math.min(...groups.keys())).toBe(42);
    expect(Math.max(...groups.keys())).toBe(sequences.finalSequence);
  });

  it("advances the vault sequence even when no records are rotated", () => {
    expect(rotationSyncSequences(0, 7).finalSequence).toBe(8);
  });

  it.each([1, 100, 101, 500, 501, 1234, MAX_VAULT_RECORDS])("loads all %i records after rotation", async (count) => {
    rotatedVault(count, 9);
    const seen = await syncEverything();
    expect(seen).toHaveLength(count);
    expect(new Set(seen).size).toBe(count);
  });

  it("fails on one sequence larger than a page, which is why rotation splits them", () => {
    const rows = Array.from({ length: VAULT_SYNC_PAGE_SIZE + 1 }, (_, index) => ({ syncSequence: 3, recordId: String(index) }));
    expect(() => selectSyncPage(rows, 3)).toThrow(/invalid/);
  });
});
