import { z } from "zod";
import { logActivityBestEffort } from "@/server/activity";
import {
  ApiError,
  assertSameOrigin,
  handleApiError,
  ok,
  parseJson,
  requireSession,
} from "@/server/http";
import { assertRateLimit } from "@/server/rate-limit";
import { revokeAccountSession } from "@/server/security/account-sessions";
import { notifySecurityChange } from "@/server/security/security-notifications";

const schema = z.object({ id: z.string().min(1).max(128) }).strict();

/** Signs out one of the account's other devices, by session id. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await requireSession(request);
    const { id } = await parseJson(request, schema, 1_024);
    await assertRateLimit(`security-sessions:${session.user.id}`, session.user.id, 30, 60);
    if (!(await revokeAccountSession(session.user.id, id, session.session.token))) {
      throw new ApiError(404, "This device is no longer signed in");
    }
    notifySecurityChange(session.user.id, "sessions-revoked");
    await logActivityBestEffort(request, session.user.id, "SETTINGS_CHANGED");
    return ok({ revoked: true });
  } catch (error) {
    return handleApiError(error);
  }
}
