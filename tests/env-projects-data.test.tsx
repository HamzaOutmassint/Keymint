// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError } from "@/components/ui";
import {
  loadVaultSnapshot,
  searchVault,
  useVaultMutations,
  VAULT_QUERY_KEY,
  type VaultSnapshot,
} from "@/features/vault/data";
import {
  addEnvironment,
  applyEnvImport,
  createEnvProject,
  EnvProjectOperationError,
  planEnvImport,
  removeEnvironment,
  removeVariable,
  renameEnvironment,
  setVariable,
  setVariableSecret,
  suggestSecret,
} from "@/lib/env-projects";
import type { EnvProjectPayloadV1, EnvProjectValueV1, EnvVariableV1, VaultPayload } from "@/lib/vault-crypto";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  decryptRecords: vi.fn(),
  upgradeRecordEnvelopes: vi.fn(),
  encryptRecord: vi.fn(),
  deleteRecord: vi.fn(),
  logClientActivity: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui")>(),
  api: mocks.api,
}));
vi.mock("@/features/vault/crypto-client", () => ({
  vaultCryptoClient: {
    decryptRecords: mocks.decryptRecords,
    upgradeRecordEnvelopes: mocks.upgradeRecordEnvelopes,
    encryptRecord: mocks.encryptRecord,
    deleteRecord: mocks.deleteRecord,
  },
}));
vi.mock("@/features/activity/log-client", () => ({ logClientActivity: mocks.logClientActivity }));

const AT = "2026-12-08T12:00:00.000Z";
const PROJECT_ID = "project-1";
const DEV = "33333333-3333-4333-8333-333333333333";
const PROD = "44444444-4444-4444-8444-444444444444";
const SECRET_VALUE = "sentinel-secret-c41d";

function value(variables: EnvVariableV1[] = [{ key: "DATABASE_URL", secret: true, value: SECRET_VALUE }]): EnvProjectValueV1 {
  return {
    environments: [
      { id: DEV, name: "Development", variables },
      { id: PROD, name: "Production", variables: [{ key: "STRIPE_KEY", secret: true, value: "prod-value" }] },
    ],
    favorite: false,
    name: "Billing API",
    notes: "",
  };
}

function payload(projectValue: EnvProjectValueV1, revision = "1"): EnvProjectPayloadV1 {
  return { createdAt: AT, id: PROJECT_ID, payloadVersion: 1, revision, type: "envProject", updatedAt: AT, value: projectValue };
}

function envelope(recordId: string) {
  return { protected: { recordId }, nonce: "n", ciphertext: "c" };
}

/** Serves one sync page whose records decrypt to `payloads`. */
function serveVault(payloads: VaultPayload[]) {
  mocks.decryptRecords.mockResolvedValueOnce(payloads);
  return { cursor: "1", hasMore: false, records: payloads.map((item) => envelope(item.id)), protocolVersion: 2 };
}

function mutationsWith(snapshot: VaultSnapshot) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(VAULT_QUERY_KEY, snapshot);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { queryClient, mutations: renderHook(() => useVaultMutations(), { wrapper }).result.current };
}

async function snapshotOf(payloads: VaultPayload[]) {
  mocks.api.mockResolvedValueOnce(serveVault(payloads));
  return loadVaultSnapshot();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upgradeRecordEnvelopes.mockResolvedValue([]);
  mocks.logClientActivity.mockResolvedValue(undefined);
  mocks.encryptRecord.mockImplementation(async ({ current, type, value: next, now }) => ({
    envelope: envelope(current?.id ?? "new"),
    payload: {
      createdAt: current?.createdAt ?? now, id: current?.id ?? "new", payloadVersion: 1,
      revision: current ? String(Number(current.revision) + 1) : "1", type, updatedAt: now, value: next,
    },
  }));
});

describe("environment projects in the vault snapshot", () => {
  it("materializes projects with variable counts and drops tombstones", async () => {
    const snapshot = await snapshotOf([
      payload(value()),
      { deletedAt: AT, id: "gone", payloadVersion: 1, revision: "2", type: "tombstone" },
    ]);
    expect(snapshot.envProjects).toEqual([expect.objectContaining({
      id: PROJECT_ID, name: "Billing API", variableCount: 2, environments: value().environments,
    })]);
    expect(snapshot.payloads.map((item) => item.type)).toEqual(["envProject"]);
  });

  it("searches project names, environment names, and keys, but never values", async () => {
    const snapshot = await snapshotOf([payload(value())]);
    expect(searchVault(snapshot, "billing").envProjects).toHaveLength(1);
    expect(searchVault(snapshot, "production").envProjects).toHaveLength(1);
    expect(searchVault(snapshot, "database_url").envProjects).toHaveLength(1);
    expect(searchVault(snapshot, SECRET_VALUE).envProjects).toHaveLength(0);
    expect(searchVault(snapshot, "prod-value").envProjects).toHaveLength(0);
    expect(searchVault(snapshot, "   ").envProjects).toEqual([]);
  });
});

describe("updateEnvProject", () => {
  it("applies the edit to the latest cached payload and logs one update", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "4")]));
    mocks.api.mockResolvedValue({});
    await mutations.updateEnvProject(PROJECT_ID, (current) =>
      setVariable(current, DEV, { key: "REDIS_URL", secret: true, value: "redis://x" }));
    expect(mocks.encryptRecord).toHaveBeenCalledTimes(1);
    const call = mocks.encryptRecord.mock.calls[0][0];
    expect(call.current.revision).toBe("4");
    expect(call.value.environments[0].variables.map((item: EnvVariableV1) => item.key)).toEqual(["DATABASE_URL", "REDIS_URL"]);
    expect(mocks.api).toHaveBeenCalledWith(`/api/v2/vault/records/${PROJECT_ID}`, expect.objectContaining({ method: "PUT" }));
    expect(mocks.logClientActivity).toHaveBeenCalledExactlyOnceWith("ENV_PROJECT_UPDATED");
  });

  it("reloads and re-applies the edit once after a conflict, keeping the other tab's change", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    const concurrent = setVariable(value(), DEV, { key: "FROM_OTHER_TAB", secret: false, value: "1" });
    mocks.api
      .mockRejectedValueOnce(new ApiRequestError("Conflict", 409))
      .mockResolvedValueOnce(serveVault([payload(concurrent, "2")]))
      .mockResolvedValue({});
    await mutations.updateEnvProject(PROJECT_ID, (current) =>
      setVariable(current, DEV, { key: "MINE", secret: true, value: "2" }));
    expect(mocks.encryptRecord).toHaveBeenCalledTimes(2);
    const retry = mocks.encryptRecord.mock.calls[1][0];
    expect(retry.current.revision).toBe("2");
    expect(retry.value.environments[0].variables.map((item: EnvVariableV1) => item.key))
      .toEqual(["DATABASE_URL", "FROM_OTHER_TAB", "MINE"]);
    expect(mocks.logClientActivity).toHaveBeenCalledTimes(1);
  });

  it("gives up after a second conflict", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    mocks.api
      .mockRejectedValueOnce(new ApiRequestError("Conflict", 409))
      .mockResolvedValueOnce(serveVault([payload(value(), "2")]))
      .mockRejectedValueOnce(new ApiRequestError("Conflict", 409));
    await expect(mutations.updateEnvProject(PROJECT_ID, (current) => current)).rejects.toMatchObject({ status: 409 });
    expect(mocks.encryptRecord).toHaveBeenCalledTimes(2);
    expect(mocks.logClientActivity).not.toHaveBeenCalled();
  });

  it("does not retry other errors", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    mocks.api.mockRejectedValueOnce(new ApiRequestError("Too large", 413));
    await expect(mutations.updateEnvProject(PROJECT_ID, (current) => current)).rejects.toMatchObject({ status: 413 });
    expect(mocks.encryptRecord).toHaveBeenCalledTimes(1);
  });

  it("refuses an edit that would not fit in one record, before encrypting", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    await expect(mutations.updateEnvProject(PROJECT_ID, (current) =>
      setVariable(current, DEV, { key: "HUGE", secret: true, value: "x".repeat(65_000) }))).rejects.toBeInstanceOf(EnvProjectOperationError);
    expect(mocks.encryptRecord).not.toHaveBeenCalled();
  });

  it("does not log when the caller logs its own event", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    mocks.api.mockResolvedValue({});
    await mutations.updateEnvProject(PROJECT_ID, (current) => current, { log: false });
    expect(mocks.logClientActivity).not.toHaveBeenCalled();
  });

  it("logs creation and deletion with fixed actions", async () => {
    const { mutations } = mutationsWith(await snapshotOf([payload(value(), "1")]));
    mocks.api.mockResolvedValue({});
    mocks.deleteRecord.mockResolvedValue(envelope(PROJECT_ID));
    await mutations.saveEnvProject(createEnvProject("New project"));
    await mutations.remove(PROJECT_ID);
    expect(mocks.logClientActivity.mock.calls).toEqual([["ENV_PROJECT_CREATED"], ["ENV_PROJECT_DELETED"]]);
  });
});

describe("environment project operations", () => {
  it("creates Development, Preview, and Production with unique ids", () => {
    const project = createEnvProject("  Spaced  ");
    expect(project.name).toBe("Spaced");
    expect(project.environments.map((item) => item.name)).toEqual(["Development", "Preview", "Production"]);
    expect(new Set(project.environments.map((item) => item.id)).size).toBe(3);
  });

  it("adds, copies, renames, and removes environments", () => {
    const copied = addEnvironment(value(), "Staging", DEV);
    const staging = copied.environments[2];
    expect(staging.variables).toEqual(value().environments[0].variables);
    expect(staging.variables).not.toBe(value().environments[0].variables);
    expect(() => addEnvironment(copied, "staging")).toThrow(/already exists/);
    expect(() => renameEnvironment(copied, staging.id, "PRODUCTION")).toThrow(/already exists/);
    expect(renameEnvironment(copied, staging.id, "staging").environments[2].name).toBe("staging");
    expect(removeEnvironment(copied, staging.id).environments).toHaveLength(2);
    const single = removeEnvironment(value(), PROD);
    expect(() => removeEnvironment(single, DEV)).toThrow(/at least one/);
  });

  it("renames a variable in place and never puts values in error messages", () => {
    const renamed = setVariable(value([
      { key: "A", secret: true, value: SECRET_VALUE },
      { key: "B", secret: true, value: "b" },
    ]), DEV, { key: "A2", secret: true, value: SECRET_VALUE }, "A");
    expect(renamed.environments[0].variables.map((item) => item.key)).toEqual(["A2", "B"]);
    for (const attempt of [
      () => setVariable(renamed, DEV, { key: "B", secret: true, value: SECRET_VALUE }),
      () => setVariable(renamed, DEV, { key: "bad key", secret: true, value: SECRET_VALUE }),
      () => setVariable(renamed, "missing", { key: "C", secret: true, value: SECRET_VALUE }),
      () => removeVariable(renamed, DEV, "MISSING"),
    ]) {
      expect(attempt).toThrow(EnvProjectOperationError);
      try { attempt(); } catch (error) { expect((error as Error).message).not.toContain(SECRET_VALUE); }
    }
    expect(setVariableSecret(renamed, DEV, "B", false).environments[0].variables[1]).toEqual({ key: "B", secret: false, value: "b" });
  });

  it("suggests framework public prefixes as non-secret", () => {
    expect(suggestSecret("NEXT_PUBLIC_SITE_URL")).toBe(false);
    expect(suggestSecret("VITE_API_URL")).toBe(false);
    expect(suggestSecret("DATABASE_URL")).toBe(true);
    expect(suggestSecret("next_public_lowercase")).toBe(true);
  });
});

describe("import strategies", () => {
  const existing: EnvVariableV1[] = [
    { key: "KEEP", secret: true, value: "same" },
    { key: "CHANGE", secret: false, value: "old" },
    { key: "ONLY_EXISTING", secret: true, value: "x" },
  ];
  const imported: EnvVariableV1[] = [
    { key: "KEEP", secret: true, value: "same" },
    { key: "CHANGE", secret: true, value: "new" },
    { key: "NEW", secret: false, value: "n" },
  ];

  it("add keeps existing values and appends new keys", () => {
    const plan = planEnvImport(existing, imported, "add");
    expect(plan).toMatchObject({ added: ["NEW"], changed: [], unchanged: ["KEEP"], kept: ["CHANGE"], removed: [] });
    expect(plan.variables.find((item) => item.key === "CHANGE")?.value).toBe("old");
  });

  it("overwrite replaces values of matching keys but keeps their masking choice", () => {
    const plan = planEnvImport(existing, imported, "overwrite");
    expect(plan).toMatchObject({ added: ["NEW"], changed: ["CHANGE"], unchanged: ["KEEP"], kept: [], removed: [] });
    expect(plan.variables.find((item) => item.key === "CHANGE")).toEqual({ key: "CHANGE", secret: false, value: "new" });
    expect(plan.variables.map((item) => item.key)).toEqual(["KEEP", "CHANGE", "ONLY_EXISTING", "NEW"]);
  });

  it("replace makes the environment exactly the imported list", () => {
    const plan = planEnvImport(existing, imported, "replace");
    expect(plan).toMatchObject({ added: ["NEW"], changed: ["CHANGE"], unchanged: ["KEEP"], removed: ["ONLY_EXISTING"] });
    expect(plan.variables).toEqual(imported);
  });

  it("applies to one environment and enforces the variable limit", () => {
    const applied = applyEnvImport(value(existing), DEV, imported, "replace");
    expect(applied.environments[0].variables).toEqual(imported);
    expect(applied.environments[1]).toEqual(value().environments[1]);
    const many = Array.from({ length: 501 }, (_, index) => ({ key: `K${index}`, secret: true, value: "" }));
    expect(() => applyEnvImport(value(), DEV, many, "add")).toThrow(/at most 500/);
  });
});
