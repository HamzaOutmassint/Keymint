import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  createVaultRecordProtectedHeader,
  createMasterVaultKeyWrapper,
  createRecoveryVaultKeyWrapper,
  decryptVaultRecord,
  encryptVaultRecord,
  generateRecoveryKey,
  generateVaultKey,
  openMasterVaultKeyWrapper,
  secureErase,
  type CredentialValueV1,
  type VaultPayload,
} from "@/lib/vault-crypto";
import { applyEncryptedRecordMutation, syncEncryptedRecords } from "@/server/vault-record-storage";
import { getVaultRecoveryMaterial, replaceMasterWrapper, replaceRecoveryWrappers, serializeVaultRecord, wrapperCreateData } from "@/server/v2-vault";
import {
  abortVaultKeyRotation,
  beginVaultKeyRotation,
  commitVaultKeyRotation,
  stageVaultKeyRotationRecords,
} from "@/server/vault-key-rotation";

const runDatabaseTests = process.env.RUN_DATABASE_TESTS === "1";
const describeDatabase = runDatabaseTests ? describe : describe.skip;
const userId = `database-race-${crypto.randomUUID()}`;
const vaultId = crypto.randomUUID();
const key = generateVaultKey();
const now = "2026-08-04T19:00:00.000Z";
const value: CredentialValueV1 = {
  categoryId: null, email: "", favorite: false, lastViewedAt: null,
  name: "Race test", notes: "", password: "secret", passwordUpdatedAt: now,
  username: "alice", website: "",
};

async function envelope(recordId: string, revision: string, name = value.name) {
  const payload: VaultPayload = {
    id: recordId,
    type: "credential",
    payloadVersion: 1,
    revision,
    createdAt: now,
    updatedAt: now,
    value: { ...value, name },
  };
  return encryptVaultRecord({
    vaultKey: key,
    protected: createVaultRecordProtectedHeader({
      ownerId: userId, vaultId, recordId, keyVersion: 1, revision,
      state: "active", recordType: "credential",
    }),
    payload,
  });
}

describeDatabase("PostgreSQL vault mutation concurrency", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: { id: userId, name: "Database Race", email: `${userId}@example.test`, emailVerified: true },
    });
    await prisma.vault.create({ data: { id: vaultId, userId, protocolVersion: 2 } });
  });

  afterAll(async () => {
    secureErase(key);
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("commits a concurrent idempotent create exactly once", async () => {
    const record = await envelope("idempotent-record", "1");
    const mutationId = crypto.randomUUID();
    const options = { userId, mutationId, mode: "create" as const, records: [{ expectedRevision: null, envelope: record }] };
    const [first, second] = await Promise.all([
      applyEncryptedRecordMutation(options),
      applyEncryptedRecordMutation(options),
    ]);
    expect(second).toEqual(first);
    await expect(prisma.vaultRecord.count({ where: { vaultId, recordId: "idempotent-record" } })).resolves.toBe(1);
    await expect(prisma.vaultMutation.count({ where: { vaultId, mutationId } })).resolves.toBe(1);
  });

  it("allows only one writer to advance the same source revision", async () => {
    const created = await envelope("revision-record", "1");
    await applyEncryptedRecordMutation({
      userId, mutationId: crypto.randomUUID(), mode: "create",
      records: [{ expectedRevision: null, envelope: created }],
    });
    const [left, right] = await Promise.all([
      envelope("revision-record", "2", "Left writer"),
      envelope("revision-record", "2", "Right writer"),
    ]);
    const settled = await Promise.allSettled([
      applyEncryptedRecordMutation({
        userId, mutationId: crypto.randomUUID(), mode: "update",
        records: [{ expectedRevision: "1", envelope: left }],
      }),
      applyEncryptedRecordMutation({
        userId, mutationId: crypto.randomUUID(), mode: "update",
        records: [{ expectedRevision: "1", envelope: right }],
      }),
    ]);
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(settled.filter((result) => result.status === "rejected")).toHaveLength(1);
    await expect(prisma.vaultRecord.findUniqueOrThrow({
      where: { vaultId_recordId: { vaultId, recordId: "revision-record" } },
      select: { revision: true },
    })).resolves.toEqual({ revision: "2" });
  });

  it("rolls rotation back on a snapshot conflict, then atomically cuts over after restaging", async () => {
    const masterWrapper = (wrapRevision: string, masterPassword: string) => createMasterVaultKeyWrapper({
      vaultKey: key, masterPassword, ownerId: userId, vaultId, keyVersion: 1, wrapRevision,
    });
    const sourceRecovery = await generateRecoveryKey();
    await prisma.vaultKeyEnvelope.createMany({ data: [
      wrapperCreateData(await masterWrapper("1", "initial-master-password")),
      wrapperCreateData(await createRecoveryVaultKeyWrapper({
        vaultKey: key, recoverySecret: sourceRecovery.recoverySecret,
        ownerId: userId, vaultId, keyVersion: 1, wrapRevision: "1",
      })),
    ] });
    const newKey = generateVaultKey();
    const recovery = await generateRecoveryKey();
    const wrappers = {
      masterWrapper: await createMasterVaultKeyWrapper({
        vaultKey: newKey, masterPassword: "rotated-master-password",
        ownerId: userId, vaultId, keyVersion: 2, wrapRevision: "1",
      }),
      recoveryWrapper: await createRecoveryVaultKeyWrapper({
        vaultKey: newKey, recoverySecret: recovery.recoverySecret,
        ownerId: userId, vaultId, keyVersion: 2, wrapRevision: "1",
      }),
    };
    const rotateCurrentRows = async () => {
      const rows = await prisma.vaultRecord.findMany({ where: { vaultId }, orderBy: { recordId: "asc" } });
      return Promise.all(rows.map(async (row) => {
        const source = serializeVaultRecord(row);
        const payload = await decryptVaultRecord(key, source);
        const revision = (BigInt(payload.revision) + 1n).toString();
        return {
          expectedRevision: payload.revision,
          envelope: await encryptVaultRecord({
            vaultKey: newKey,
            protected: createVaultRecordProtectedHeader({
              ownerId: userId, vaultId, recordId: payload.id, keyVersion: 2, revision,
              state: payload.type === "tombstone" ? "deleted" : "active", recordType: payload.type,
            }),
            payload: { ...payload, revision } as VaultPayload,
          }),
        };
      }));
    };

    const begin = (rotationId: string, sourceMasterWrapRevision: string) => beginVaultKeyRotation({
      userId, rotationId, sourceKeyVersion: 1, sourceMasterWrapRevision, ...wrappers,
    });
    const stage = async (rotationId: string) =>
      stageVaultKeyRotationRecords({ userId, rotationId, records: await rotateCurrentRows() });

    const firstRotationId = crypto.randomUUID();
    await begin(firstRotationId, "1");
    await stage(firstRotationId);
    await expect(replaceMasterWrapper(userId, await masterWrapper("1", "rejected-password"))).rejects.toThrow();
    await expect(prisma.vaultKeyRotation.findUnique({ where: { id: firstRotationId } })).resolves.not.toBeNull();

    const rewrapped = await masterWrapper("2", "updated-master-password");
    await replaceMasterWrapper(userId, rewrapped);
    await expect(commitVaultKeyRotation(userId, firstRotationId)).rejects.toMatchObject({ status: 404 });
    await expect(begin(crypto.randomUUID(), "1")).rejects.toMatchObject({ status: 409 });
    const afterRewrap = await getVaultRecoveryMaterial(userId);
    await expect(openMasterVaultKeyWrapper("updated-master-password", afterRewrap.masterWrapper)).resolves.toEqual(key);

    const recoveryRotationId = crypto.randomUUID();
    await begin(recoveryRotationId, "2");
    await stage(recoveryRotationId);
    const recoveredMaster = await masterWrapper("3", "recovered-master-password");
    await replaceRecoveryWrappers(userId, recoveredMaster, await createRecoveryVaultKeyWrapper({
      vaultKey: key, recoverySecret: sourceRecovery.recoverySecret,
      ownerId: userId, vaultId, keyVersion: 1, wrapRevision: "2",
    }));
    await expect(commitVaultKeyRotation(userId, recoveryRotationId)).rejects.toMatchObject({ status: 404 });
    const afterRecovery = await getVaultRecoveryMaterial(userId);
    await expect(openMasterVaultKeyWrapper("recovered-master-password", afterRecovery.masterWrapper)).resolves.toEqual(key);

    const staleRotationId = crypto.randomUUID();
    await begin(staleRotationId, "3");
    await stage(staleRotationId);
    await applyEncryptedRecordMutation({
      userId, mutationId: crypto.randomUUID(), mode: "create",
      records: [{ expectedRevision: null, envelope: await envelope("create-before-rotation", "1") }],
    });
    await expect(commitVaultKeyRotation(userId, staleRotationId)).rejects.toThrow(/restart/);
    await expect(prisma.vault.findUniqueOrThrow({ where: { id: vaultId }, select: { currentKeyVersion: true } }))
      .resolves.toEqual({ currentKeyVersion: 1 });

    const rotationId = crypto.randomUUID();
    await begin(rotationId, "3");
    await abortVaultKeyRotation(userId, staleRotationId);
    await stage(rotationId);

    // Pause a writer after it has read version 1; let the real rotation
    // commit on another connection before the writer enters its transaction.
    const captured = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const vaultReader: { findFirst(args?: Prisma.VaultFindFirstArgs): PromiseLike<unknown> } = prisma.vault;
    const findFirst = vaultReader.findFirst.bind(vaultReader);
    const spy = vi.spyOn(vaultReader, "findFirst").mockImplementationOnce(async (args) => {
      const result = await findFirst(args);
      captured.resolve();
      await resume.promise;
      return result;
    });
    const mutationId = crypto.randomUUID();
    const write = applyEncryptedRecordMutation({
      userId, mutationId, mode: "create",
      records: [{ expectedRevision: null, envelope: await envelope("create-after-rotation", "1") }],
    });
    const rejected = expect(write).rejects.toMatchObject({ status: 409 });
    try {
      await Promise.race([captured.promise, write]);
      await expect(commitVaultKeyRotation(userId, rotationId)).resolves.toMatchObject({ rotated: true, keyVersion: 2 });
    } finally {
      resume.resolve();
      spy.mockRestore();
      await rejected;
    }
    await expect(prisma.vaultMutation.count({ where: { vaultId, mutationId } })).resolves.toBe(0);
    await expect(prisma.vaultRecord.count({ where: { vaultId, recordId: "create-after-rotation" } })).resolves.toBe(0);
    const synced = await syncEncryptedRecords(userId, 0);
    expect(synced.records.map((record) => record.protected.recordId)).toContain("create-before-rotation");
    await expect(replaceMasterWrapper(userId, recoveredMaster)).rejects.toThrow();
    await expect(prisma.vault.findUniqueOrThrow({ where: { id: vaultId }, select: { currentKeyVersion: true } }))
      .resolves.toEqual({ currentKeyVersion: 2 });
    const rotatedRows = await prisma.vaultRecord.findMany({ where: { vaultId } });
    expect(rotatedRows.every((row) => row.keyVersion === 2)).toBe(true);
    for (const row of rotatedRows) await expect(decryptVaultRecord(newKey, serializeVaultRecord(row))).resolves.toBeTruthy();
    const afterRotation = await getVaultRecoveryMaterial(userId);
    await expect(openMasterVaultKeyWrapper("rotated-master-password", afterRotation.masterWrapper)).resolves.toEqual(newKey);
    secureErase(newKey, recovery.recoverySecret, sourceRecovery.recoverySecret);
  }, 30_000);
}, 30_000);
