import { z } from "zod";
import { logActivityBestEffort } from "@/server/activity";
import {
  assertFreshAccountAuthentication,
  assertSameOrigin,
  assertVaultProtocolV2,
  handleApiError,
  ok,
  parseJson,
  requireSession,
} from "@/server/http";
import { commitVaultKeyRotation } from "@/server/vault-key-rotation";

const schema = z.object({ rotationId: z.uuid() }).strict();

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    assertVaultProtocolV2(request);
    const session = await requireSession(request);
    assertFreshAccountAuthentication(session);
    const { rotationId } = await parseJson(request, schema, 1_024);
    const result = await commitVaultKeyRotation(session.user.id, rotationId);
    await logActivityBestEffort(request, session.user.id, "SETTINGS_CHANGED");
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
