import type { VaultRecordEnvelope } from "@/lib/vault-crypto";

export const MAX_RECORDS_PER_BATCH = 100;
/** Stays well under the 8 MiB request cap of the batch and rotation endpoints. */
export const MAX_BATCH_BYTES = 6 * 1024 * 1024;

/**
 * Splits records into request-sized batches by count and by serialized size,
 * keeping their order. Envelopes are Base64url and ASCII JSON, so string
 * length equals byte length. A single record always fits on its own, because
 * records are capped at 64 KiB of plaintext.
 */
export function chunkRecords<T extends { envelope: VaultRecordEnvelope }>(
  items: readonly T[],
  options: { maxCount?: number; maxBytes?: number } = {},
): T[][] {
  const maxCount = options.maxCount ?? MAX_RECORDS_PER_BATCH;
  const maxBytes = options.maxBytes ?? MAX_BATCH_BYTES;
  const batches: T[][] = [];
  let batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = JSON.stringify(item).length + 1;
    if (batch.length && (batch.length >= maxCount || bytes + size > maxBytes)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
