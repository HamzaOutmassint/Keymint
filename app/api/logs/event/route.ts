import { z } from "zod";
import { logActivity } from "@/server/activity";
import { assertRateLimit } from "@/server/rate-limit";
import {
  assertSameOrigin,
  handleApiError,
  ok,
  parseJson,
  requireSession,
} from "@/server/http";

// Sign-in, sign-out and security changes are logged by the server when they
// happen; the browser cannot add or fake those entries.
const eventSchema = z.object({
  action: z.enum([
    "PASSWORD_VIEWED", "PASSWORD_COPIED",
    "PASSWORD_CREATED", "PASSWORD_EDITED", "PASSWORD_DELETED",
    "RECOVERY_CODES_VIEWED", "RECOVERY_CODE_COPIED",
    "CATEGORY_CREATED", "CATEGORY_DELETED", "SETTINGS_CHANGED",
    "VAULT_EXPORTED", "VAULT_IMPORTED",
    "ENV_PROJECT_CREATED", "ENV_PROJECT_UPDATED", "ENV_PROJECT_DELETED",
    "ENV_VALUE_REVEALED", "ENV_VALUE_COPIED", "ENV_FILE_COPIED", "ENV_FILE_IMPORTED",
  ]),
}).strict();
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await requireSession(request);
    await assertRateLimit(`activity-event:${session.user.id}`, session.user.id, 10, 60);
    const body = await parseJson(request, eventSchema);
    await logActivity(request, session.user.id, body.action);
    return ok({ logged: true });
  } catch (error) {
    return handleApiError(error);
  }
}
