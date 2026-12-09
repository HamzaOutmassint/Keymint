import { describe, expect, it } from "vitest";

import { chunkRecords, MAX_BATCH_BYTES, MAX_RECORDS_PER_BATCH } from "@/features/vault/record-batches";
import {
  createVaultRecordProtectedHeader,
  MAX_RECORD_CIPHERTEXT_BYTES,
  type VaultRecordEnvelope,
} from "@/lib/vault-crypto";

const REQUEST_CAP_BYTES = 8 * 1024 * 1024;

function envelope(index: number, ciphertextBytes: number): VaultRecordEnvelope {
  return {
    protected: createVaultRecordProtectedHeader({
      ownerId: "user_batches", vaultId: "11111111-1111-4111-8111-111111111111",
      recordId: `record-${index}`, keyVersion: 1, revision: "18446744073709551615",
      state: "active", recordType: "envProject",
    }),
    nonce: "A".repeat(16),
    // Base64url of `ciphertextBytes` bytes, without padding.
    ciphertext: "A".repeat(Math.ceil((ciphertextBytes * 4) / 3)),
  };
}

const requestBytes = (batch: unknown[]) =>
  new TextEncoder().encode(JSON.stringify({ mutationId: crypto.randomUUID(), records: batch })).byteLength;

describe("chunkRecords", () => {
  it("splits by count and keeps order", () => {
    const items = Array.from({ length: 250 }, (_, index) => ({ envelope: envelope(index, 32), expectedRevision: null }));
    const batches = chunkRecords(items);
    expect(batches.map((batch) => batch.length)).toEqual([MAX_RECORDS_PER_BATCH, MAX_RECORDS_PER_BATCH, 50]);
    expect(batches.flat()).toEqual(items);
  });

  it("keeps 100 maximum-size records under the request cap, which one batch of them would exceed", () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
      envelope: envelope(index, MAX_RECORD_CIPHERTEXT_BYTES), expectedRevision: "18446744073709551615",
    }));
    expect(requestBytes(items)).toBeGreaterThan(REQUEST_CAP_BYTES);
    const batches = chunkRecords(items);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) expect(requestBytes(batch)).toBeLessThanOrEqual(MAX_BATCH_BYTES + 1024);
    expect(batches.flat()).toEqual(items);
  });

  it("respects custom limits and always places a lone oversized record in its own batch", () => {
    const items = [10, 10, 500, 10].map((size, index) => ({ envelope: envelope(index, size) }));
    const batches = chunkRecords(items, { maxBytes: 1200, maxCount: 3 });
    expect(batches.map((batch) => batch.map((item) => item.envelope.protected.recordId))).toEqual([
      ["record-0", "record-1"], ["record-2"], ["record-3"],
    ]);
  });

  it("returns no batches for no records", () => {
    expect(chunkRecords([])).toEqual([]);
  });
});
