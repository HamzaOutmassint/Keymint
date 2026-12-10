"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiRequestError } from "@/components/ui";
import { vaultCryptoClient } from "./crypto-client";
import { useVaultStore } from "./store";
import { chunkRecords } from "./record-batches";
import type {
  CategoryPayloadV1,
  CategoryValueV1,
  CredentialPayloadV1,
  CredentialValueV1,
  EnvProjectPayloadV1,
  EnvProjectValueV1,
  JsonObject,
  VaultPayloadBase,
  VaultRecordEnvelope,
} from "@/lib/vault-crypto";
import type { Category, Credential, EnvProject } from "@/types/vault";
import { logClientActivity, type ClientActivityAction } from "@/features/activity/log-client";
import { assertEnvProjectFits } from "@/lib/env-projects";

export const VAULT_QUERY_KEY = ["decrypted-vault"] as const;

export type VaultSnapshot = {
  cursor: string;
  envelopes: VaultRecordEnvelope[];
  payloads: VaultPayloadBase[];
  categories: Category[];
  credentials: Credential[];
  envProjects: EnvProject[];
  payloadById: Map<string, VaultPayloadBase>;
  /** Records that could not be decrypted; they are hidden and left untouched. */
  unreadable: UnreadableRecord[];
};

export type UnreadableRecord = { id: string; revision: string };

type SyncResponse = { cursor: string; hasMore: boolean; records: VaultRecordEnvelope[]; protocolVersion: 2 };

function materialize(
  payloads: VaultPayloadBase[],
  envelopes: VaultRecordEnvelope[],
  cursor: string,
  unreadable: UnreadableRecord[] = [],
): VaultSnapshot {
  const categoryPayloads = payloads.filter((item): item is CategoryPayloadV1 => item.type === "category");
  const credentialPayloads = payloads.filter((item): item is CredentialPayloadV1 => item.type === "credential");
  const counts = new Map<string, number>();
  for (const item of credentialPayloads) {
    if (item.value.categoryId) counts.set(item.value.categoryId, (counts.get(item.value.categoryId) ?? 0) + 1);
  }
  const categories: Category[] = categoryPayloads.map((item) => ({
    id: item.id,
    name: item.value.name,
    color: item.value.color,
    icon: item.value.icon,
    pinned: item.value.pinned ?? false,
    updatedAt: item.updatedAt,
    _count: { credentials: counts.get(item.id) ?? 0 },
  }));
  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const credentials: Credential[] = credentialPayloads.map((item) => {
    const category = item.value.categoryId ? categoryById.get(item.value.categoryId) : undefined;
    return {
      id: item.id,
      name: item.value.name,
      username: item.value.username,
      email: item.value.email || null,
      website: item.value.website || null,
      password: item.value.password,
      notes: item.value.notes || null,
      categoryId: category?.id ?? null,
      favorite: item.value.favorite,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      passwordUpdatedAt: item.value.passwordUpdatedAt,
      lastViewed: item.value.lastViewedAt,
      recoveryCodes: item.value.recoveryCodes ?? null,
      category: category ? { id: category.id, name: category.name, color: category.color, icon: category.icon } : null,
    };
  });
  const envProjects: EnvProject[] = payloads
    .filter((item): item is EnvProjectPayloadV1 => item.type === "envProject")
    .map((item) => ({
      id: item.id,
      name: item.value.name,
      notes: item.value.notes,
      favorite: item.value.favorite,
      environments: item.value.environments,
      variableCount: item.value.environments.reduce((total, environment) => total + environment.variables.length, 0),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));
  return {
    cursor,
    envelopes,
    payloads,
    categories,
    credentials,
    envProjects,
    payloadById: new Map(payloads.map((item) => [item.id, item])),
    unreadable,
  };
}

export async function loadVaultSnapshot(): Promise<VaultSnapshot> {
  let cursor = "0";
  let hasMore = true;
  const envelopeById = new Map<string, VaultRecordEnvelope>();
  while (hasMore) {
    const response = await api<SyncResponse>(`/api/v2/vault/sync?cursor=${encodeURIComponent(cursor)}`, {
      cache: "no-store",
      headers: { "Keymint-Vault-Protocol": "2" },
    });
    if (BigInt(response.cursor) < BigInt(cursor) || (response.hasMore && response.cursor === cursor)) {
      throw new Error("Vault synchronization did not make forward progress");
    }
    for (const record of response.records) envelopeById.set(record.protected.recordId, record);
    cursor = response.cursor;
    hasMore = response.hasMore;
  }
  const opened = await vaultCryptoClient.openRecords([...envelopeById.values()]);
  const unreadableIds = new Set(opened.unreadable.map((item) => item.id));
  // Unreadable records stay out of upgrades, exports, and rotation input.
  let records = [...envelopeById.values()].filter((item) => !unreadableIds.has(item.protected.recordId));
  let decrypted = opened.payloads;
  const upgrades = await vaultCryptoClient.upgradeRecordEnvelopes(records);
  if (upgrades.length) {
    for (const batch of chunkRecords(upgrades.map(({ envelope, expectedRevision }) => ({ envelope, expectedRevision })))) {
      await persistBatch(batch);
    }
    const upgradedEnvelopeById = new Map(upgrades.map((item) => [item.envelope.protected.recordId, item.envelope]));
    const payloadById = new Map(upgrades.map((item) => [item.payload.id, item.payload]));
    records = records.map((item) => upgradedEnvelopeById.get(item.protected.recordId) ?? item);
    decrypted = decrypted.map((item) => payloadById.get(item.id) ?? item);
  }
  const payloads = decrypted.filter((item): item is VaultPayloadBase => item.type !== "tombstone");
  return materialize(payloads, records, cursor, opened.unreadable);
}

export function useVaultData() {
  const unlocked = useVaultStore((state) => state.unlocked);
  return useQuery({ queryKey: VAULT_QUERY_KEY, queryFn: loadVaultSnapshot, enabled: unlocked });
}

async function persistBatch(records: Array<{ envelope: VaultRecordEnvelope; expectedRevision: string | null }>) {
  return api("/api/v2/vault/records/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Keymint-Vault-Protocol": "2" },
    body: JSON.stringify({
      mutationId: crypto.randomUUID(),
      records,
    }),
  });
}

async function persist(envelope: VaultRecordEnvelope, expectedRevision: string | null) {
  const mutationId = crypto.randomUUID();
  if (expectedRevision === null) {
    return api("/api/v2/vault/records", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Keymint-Vault-Protocol": "2" },
      body: JSON.stringify({ mutationId, envelope }),
    });
  }
  const recordId = encodeURIComponent(envelope.protected.recordId);
  return api(`/api/v2/vault/records/${recordId}`, {
    method: envelope.protected.state === "deleted" ? "DELETE" : "PUT",
    headers: { "Content-Type": "application/json", "Keymint-Vault-Protocol": "2" },
    body: JSON.stringify({ mutationId, expectedRevision, envelope }),
  });
}

type SaveOptions = {
  /** Set to false when the caller logs one event for a bulk operation, such as an import. */
  log?: boolean;
};

function saveActivity(type: VaultPayloadBase["type"], existing: boolean): ClientActivityAction | null {
  if (type === "credential") return existing ? "PASSWORD_EDITED" : "PASSWORD_CREATED";
  if (type === "category") return existing ? null : "CATEGORY_CREATED";
  if (type === "envProject") return existing ? "ENV_PROJECT_UPDATED" : "ENV_PROJECT_CREATED";
  return null;
}

export function useVaultMutations() {
  const queryClient = useQueryClient();
  const current = (id: string) => queryClient.getQueryData<VaultSnapshot>(VAULT_QUERY_KEY)?.payloadById.get(id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: VAULT_QUERY_KEY });

  async function save(type: VaultPayloadBase["type"], value: JsonObject, id?: string, options: SaveOptions = {}) {
    const existing = id ? current(id) : undefined;
    const encrypted = await vaultCryptoClient.encryptRecord({ current: existing, type, value, now: new Date().toISOString() });
    await persist(encrypted.envelope, existing?.revision ?? null);
    const action = saveActivity(type, Boolean(existing));
    if (action && options.log !== false) await logClientActivity(action);
    await refresh();
    return encrypted.payload;
  }

  /**
   * Applies `update` to the latest decrypted project in the cache. When another
   * tab changed the project first (409), it reloads the vault and re-applies
   * the same edit once, so independent edits are not lost.
   */
  async function updateEnvProject(
    id: string,
    update: (value: EnvProjectValueV1) => EnvProjectValueV1,
    options: SaveOptions = {},
  ) {
    for (let attempt = 0; ; attempt += 1) {
      const existing = current(id);
      if (!existing || existing.type !== "envProject") throw new Error("This project no longer exists");
      const next = update((existing as EnvProjectPayloadV1).value);
      assertEnvProjectFits(next);
      try {
        return await save("envProject", next, id, options);
      } catch (error) {
        if (attempt > 0 || !(error instanceof ApiRequestError) || error.status !== 409) throw error;
        await queryClient.fetchQuery({ queryKey: VAULT_QUERY_KEY, queryFn: loadVaultSnapshot, staleTime: 0 });
      }
    }
  }

  return {
    saveRecord: save,
    saveCredential: (value: CredentialValueV1, id?: string) => save("credential", value, id),
    saveCategory: (value: CategoryValueV1, id?: string) => save("category", value, id),
    saveEnvProject: (value: EnvProjectValueV1, id?: string, options?: SaveOptions) => {
      assertEnvProjectFits(value);
      return save("envProject", value, id, options);
    },
    updateEnvProject,
    /**
     * Applies `update` to the latest decrypted credential value in the cache,
     * not a possibly stale UI copy, so quick successive edits (for example
     * marking several recovery codes used) never overwrite each other.
     */
    updateCredential: async (id: string, update: (value: CredentialValueV1) => CredentialValueV1) => {
      const existing = current(id);
      if (!existing || existing.type !== "credential") throw new Error("Encrypted vault record was not found");
      return save("credential", update((existing as CredentialPayloadV1).value), id);
    },
    remove: async (id: string) => {
      const existing = current(id);
      if (!existing) throw new Error("Encrypted vault record was not found");
      await persist(await vaultCryptoClient.deleteRecord(existing), existing.revision);
      if (existing.type === "credential") await logClientActivity("PASSWORD_DELETED");
      else if (existing.type === "category") await logClientActivity("CATEGORY_DELETED");
      else if (existing.type === "envProject") await logClientActivity("ENV_PROJECT_DELETED");
      await refresh();
    },
    /**
     * Replaces records that cannot be decrypted with tombstones. Deleting needs
     * only the record id and current revision, both in the plaintext header.
     */
    removeUnreadable: async (records: UnreadableRecord[]) => {
      const now = new Date().toISOString();
      const deletions = [];
      for (const record of records) {
        const current = { id: record.id, revision: record.revision } as VaultPayloadBase;
        deletions.push({ envelope: await vaultCryptoClient.deleteRecord(current, now), expectedRevision: record.revision });
      }
      for (const batch of chunkRecords(deletions)) await persistBatch(batch);
      await logClientActivity("SETTINGS_CHANGED");
      await refresh();
    },
    touchCredential: async (credential: Credential) => {
      const existing = current(credential.id);
      if (!existing || existing.type !== "credential") return;
      const value = { ...(existing as CredentialPayloadV1).value, lastViewedAt: new Date().toISOString() };
      const encrypted = await vaultCryptoClient.encryptRecord({ current: existing, type: "credential", value, now: new Date().toISOString() });
      await persist(encrypted.envelope, existing.revision);
      await refresh();
    },
  };
}

/**
 * Searches decrypted data in the browser. Environment projects match on the
 * project name, environment names, variable keys, and variable notes, never on values.
 */
export function searchVault(snapshot: VaultSnapshot, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { credentials: [], categories: [], envProjects: [], recent: [] };
  const categories = snapshot.categories.filter((item) => item.name.toLocaleLowerCase().includes(needle)).slice(0, 10);
  const credentials = snapshot.credentials.filter((item) =>
    [item.name, item.username, item.email, item.website, item.notes, item.category?.name]
      .some((value) => value?.toLocaleLowerCase().includes(needle)),
  ).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 20);
  const recent = [...snapshot.credentials].filter((item) => item.lastViewed)
    .sort((a, b) => Date.parse(b.lastViewed ?? "") - Date.parse(a.lastViewed ?? "")).slice(0, 5);
  const envProjects = snapshot.envProjects.filter((project) =>
    project.name.toLocaleLowerCase().includes(needle) ||
    project.environments.some((environment) =>
      environment.name.toLocaleLowerCase().includes(needle) ||
      environment.variables.some((variable) =>
        variable.key.toLocaleLowerCase().includes(needle) ||
        Boolean(variable.note?.toLocaleLowerCase().includes(needle)))),
  ).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 20);
  return { credentials, categories, envProjects, recent };
}
