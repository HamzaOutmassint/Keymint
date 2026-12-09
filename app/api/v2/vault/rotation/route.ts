import { z } from "zod";
import {
  ApiError,
  assertFreshAccountAuthentication,
  assertSameOrigin,
  assertVaultProtocolV2,
  handleApiError,
  ok,
  parseJson,
  requireSession,
} from "@/server/http";
import {
  abortVaultKeyRotation,
  beginVaultKeyRotation,
  getVaultKeyRotation,
} from "@/server/vault-key-rotation";

const beginSchema = z.object({
  rotationId: z.uuid(),
  sourceKeyVersion: z.number().int().positive().optional(),
  sourceMasterWrapRevision: z.string().regex(/^[1-9][0-9]{0,19}$/).optional(),
  masterWrapper: z.unknown(),
  recoveryWrapper: z.unknown(),
}).strict();

export async function GET(request: Request) {
  try {
    assertVaultProtocolV2(request);
    const session = await requireSession(request);
    return ok(await getVaultKeyRotation(session.user.id));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    assertVaultProtocolV2(request);
    const session = await requireSession(request);
    assertFreshAccountAuthentication(session);
    const body = await parseJson(request, beginSchema, 32_768);
    const { sourceKeyVersion, sourceMasterWrapRevision, ...rotation } = body;
    if (sourceKeyVersion === undefined || sourceMasterWrapRevision === undefined) {
      throw new ApiError(409, "Reload and unlock the vault before starting a key rotation");
    }
    return ok(await beginVaultKeyRotation({
      userId: session.user.id, sourceKeyVersion, sourceMasterWrapRevision, ...rotation,
    }), { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    assertVaultProtocolV2(request);
    const session = await requireSession(request);
    const rotationId = new URL(request.url).searchParams.get("rotationId");
    if (!rotationId || !z.uuid().safeParse(rotationId).success) throw new ApiError(400, "Invalid rotation ID");
    return ok(await abortVaultKeyRotation(session.user.id, rotationId));
  } catch (error) {
    return handleApiError(error);
  }
}
