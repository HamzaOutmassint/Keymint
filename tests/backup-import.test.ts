import { beforeEach, describe, expect, it, vi } from "vitest";

import { importBackupPayloads, type BackupImportMutations } from "@/features/vault/backup-import";
import type { VaultSnapshot } from "@/features/vault/data";
import type { EnvProjectValueV1, VaultPayload, VaultPayloadBase } from "@/lib/vault-crypto";
import type { EnvProject } from "@/types/vault";

const AT = "2026-12-08T12:00:00.000Z";
const ENV_ID = "33333333-3333-4333-8333-333333333333";

function projectValue(name: string, value = "v"): EnvProjectValueV1 {
  return {
    environments: [{ id: ENV_ID, name: "Production", variables: [{ key: "API_KEY", secret: true, value }] }],
    favorite: false,
    name,
    notes: "",
  };
}

function active(id: string, type: VaultPayloadBase["type"], value: unknown): VaultPayload {
  return { createdAt: AT, id, payloadVersion: 1, revision: "1", type, updatedAt: AT, value } as VaultPayload;
}

function existingProject(id: string, name: string): EnvProject {
  const value = projectValue(name);
  return { id, name, notes: "", favorite: false, environments: value.environments, variableCount: 1, createdAt: AT, updatedAt: AT };
}

function snapshot(envProjects: EnvProject[] = []): VaultSnapshot {
  return { cursor: "1", envelopes: [], payloads: [], categories: [], credentials: [], envProjects, payloadById: new Map(), unreadable: [] };
}

let saved: Array<{ type: string; value: unknown; id?: string; options?: unknown }>;
let mutations: BackupImportMutations;

beforeEach(() => {
  saved = [];
  let counter = 0;
  const record = (type: VaultPayloadBase["type"]) => vi.fn(async (value: unknown, id?: string, options?: unknown) => {
    saved.push({ type, value, id, options });
    return { id: id ?? `new-${++counter}` } as VaultPayloadBase;
  });
  mutations = {
    saveCategory: record("category"),
    saveCredential: record("credential"),
    saveEnvProject: record("envProject"),
    saveRecord: vi.fn(async (type, value, id) => {
      saved.push({ type, value, id });
      return { id: id ?? `new-${++counter}` } as VaultPayloadBase;
    }),
  };
});

describe("importBackupPayloads", () => {
  it("imports new projects without logging one event per project", async () => {
    await importBackupPayloads([active("b1", "envProject", projectValue("Billing"))], {
      snapshot: snapshot(), strategy: "skip", mutations,
    });
    expect(saved).toEqual([{ type: "envProject", value: projectValue("Billing"), id: undefined, options: { log: false } }]);
  });

  it("skips a project whose name already exists, case-insensitively", async () => {
    await importBackupPayloads([active("b1", "envProject", projectValue("BILLING", "from-backup"))], {
      snapshot: snapshot([existingProject("local-1", "Billing")]), strategy: "skip", mutations,
    });
    expect(saved).toEqual([]);
  });

  it("overwrites a project with the same name in place", async () => {
    await importBackupPayloads([active("b1", "envProject", projectValue("billing", "from-backup"))], {
      snapshot: snapshot([existingProject("local-1", "Billing")]), strategy: "overwrite", mutations,
    });
    expect(saved).toEqual([{ type: "envProject", value: projectValue("billing", "from-backup"), id: "local-1", options: { log: false } }]);
  });

  it("imports categories before credentials and activity last, re-linking references", async () => {
    await importBackupPayloads([
      active("act", "vaultActivity", { recordId: "b-project" }),
      active("b-project", "envProject", projectValue("Billing")),
      active("b-cat", "category", { color: "", icon: "", name: "Work" }),
    ], { snapshot: snapshot(), strategy: "skip", mutations });
    expect(saved.map((item) => item.type)).toEqual(["category", "envProject", "vaultActivity"]);
    expect(saved[2].value).toEqual({ recordId: "new-2" });
  });

  it("ignores deletion markers", async () => {
    await importBackupPayloads([{ deletedAt: AT, id: "x", payloadVersion: 1, revision: "2", type: "tombstone" }], {
      snapshot: snapshot(), strategy: "skip", mutations,
    });
    expect(saved).toEqual([]);
  });

  it("refuses a backup with an unknown record type before saving anything", async () => {
    const payloads = [
      active("b1", "envProject", projectValue("Billing")),
      { ...active("b2", "category", {}), type: "sshKey" } as unknown as VaultPayload,
    ];
    await expect(importBackupPayloads(payloads, { snapshot: snapshot(), strategy: "skip", mutations }))
      .rejects.toThrow(/cannot import/);
    expect(saved).toEqual([]);
  });
});
