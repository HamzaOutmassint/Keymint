import {
  envEnvironmentNameIdentity,
  type ActiveVaultRecordType,
  type CategoryPayloadV1,
  type CategoryValueV1,
  type CredentialPayloadV1,
  type CredentialValueV1,
  type EnvProjectPayloadV1,
  type EnvProjectValueV1,
  type JsonObject,
  type VaultPayload,
  type VaultPayloadBase,
} from "@/lib/vault-crypto";
import type { VaultSnapshot } from "./data";

/** The subset of `useVaultMutations()` a backup import needs. */
export type BackupImportMutations = {
  saveCategory: (value: CategoryValueV1, id?: string) => Promise<VaultPayloadBase>;
  saveCredential: (value: CredentialValueV1, id?: string) => Promise<VaultPayloadBase>;
  saveEnvProject: (value: EnvProjectValueV1, id?: string, options?: { log?: boolean }) => Promise<VaultPayloadBase>;
  saveRecord: (type: VaultPayloadBase["type"], value: JsonObject, id?: string) => Promise<VaultPayloadBase>;
};

type ImportState = {
  snapshot: VaultSnapshot;
  strategy: "skip" | "overwrite";
  mutations: BackupImportMutations;
  /** Backup category ID to the ID it has in this vault. */
  categoryMap: Map<string, string>;
  /** Backup record ID to the ID it has in this vault, for activity references. */
  recordMap: Map<string, string>;
};

type PayloadOf<T extends ActiveVaultRecordType> = VaultPayloadBase & { type: T };

/**
 * One handler per record type, in import order: categories first so
 * credentials can be re-linked to them, activity last so it can reference the
 * imported records. The mapped type makes a missing record type a build error.
 */
const handlers: { [T in ActiveVaultRecordType]: (payload: PayloadOf<T>, state: ImportState) => Promise<void> } = {
  category: async (payload, state) => {
    const { value } = payload as CategoryPayloadV1;
    const existing = state.snapshot.categories.find((item) => item.name.toLocaleLowerCase() === value.name.toLocaleLowerCase());
    const saved = existing ?? await state.mutations.saveCategory(value);
    state.categoryMap.set(payload.id, saved.id);
    state.recordMap.set(payload.id, saved.id);
  },
  credential: async (payload, state) => {
    const { value } = payload as CredentialPayloadV1;
    const existing = state.snapshot.credentials.find((item) =>
      item.name.toLocaleLowerCase() === value.name.toLocaleLowerCase() &&
      item.username.toLocaleLowerCase() === value.username.toLocaleLowerCase());
    if (existing && state.strategy === "skip") {
      state.recordMap.set(payload.id, existing.id);
      return;
    }
    const saved = await state.mutations.saveCredential({
      ...value,
      categoryId: value.categoryId ? state.categoryMap.get(value.categoryId) ?? null : null,
    }, existing?.id);
    state.recordMap.set(payload.id, saved.id);
  },
  envProject: async (payload, state) => {
    const { value } = payload as EnvProjectPayloadV1;
    const identity = envEnvironmentNameIdentity(value.name);
    const existing = state.snapshot.envProjects.find((item) => envEnvironmentNameIdentity(item.name) === identity);
    if (existing && state.strategy === "skip") {
      state.recordMap.set(payload.id, existing.id);
      return;
    }
    // The import logs one VAULT_IMPORTED event instead of one event per project.
    const saved = await state.mutations.saveEnvProject(value, existing?.id, { log: false });
    state.recordMap.set(payload.id, saved.id);
  },
  vaultSettings: async (payload, state) => {
    const existing = state.snapshot.payloads.find((item) => item.type === "vaultSettings");
    if (existing && state.strategy === "skip") return;
    await state.mutations.saveRecord("vaultSettings", payload.value, existing?.id);
  },
  vaultActivity: async (payload, state) => {
    const recordId = payload.value.recordId;
    await state.mutations.saveRecord("vaultActivity", {
      ...payload.value,
      recordId: typeof recordId === "string" ? state.recordMap.get(recordId) ?? null : null,
    });
  },
};

const IMPORT_ORDER = Object.keys(handlers) as ActiveVaultRecordType[];

/**
 * Re-encrypts decrypted backup payloads into the current vault. Duplicates
 * are skipped or overwritten according to `strategy`. Unknown record types
 * fail the import rather than being silently dropped.
 */
export async function importBackupPayloads(
  payloads: readonly VaultPayload[],
  options: { snapshot: VaultSnapshot; strategy: "skip" | "overwrite"; mutations: BackupImportMutations },
): Promise<void> {
  const state: ImportState = { ...options, categoryMap: new Map(), recordMap: new Map() };
  for (const payload of payloads) {
    // A deletion marker has nothing to import; backups never contain them.
    if (payload.type === "tombstone") continue;
    if (!(IMPORT_ORDER as readonly string[]).includes(payload.type)) {
      throw new Error("This backup contains a record type this version of Keymint cannot import");
    }
  }
  for (const type of IMPORT_ORDER) {
    const handler = handlers[type] as (payload: VaultPayloadBase, state: ImportState) => Promise<void>;
    for (const payload of payloads) {
      if (payload.type === type) await handler(payload as VaultPayloadBase, state);
    }
  }
}
