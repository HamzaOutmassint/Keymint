/**
 * The authenticated record types of Vault Protocol V2. This is the single
 * allowlist shared by the browser, the server-side envelope validator, and
 * backups. Adding a type is additive, but older builds reject records of a
 * type they do not know, so open tabs must reload after an upgrade.
 */
export const VAULT_RECORD_TYPES = [
  "credential",
  "category",
  "vaultSettings",
  "vaultActivity",
  "envProject",
  "tombstone",
] as const;

export type VaultRecordType = (typeof VAULT_RECORD_TYPES)[number];

/** Record types whose payloads carry a value, as opposed to deletion tombstones. */
export type ActiveVaultRecordType = Exclude<VaultRecordType, "tombstone">;

/** Returns true when `value` is one of the supported authenticated record types. */
export function isVaultRecordType(value: unknown): value is VaultRecordType {
  return typeof value === "string" && (VAULT_RECORD_TYPES as readonly string[]).includes(value);
}
