import { handleApiError, ok, requireSession } from "@/server/http";
import { listAccountSessions } from "@/server/security/account-sessions";

/**
 * Lists the account's active sessions. Unlike Better Auth's /list-sessions,
 * this needs no recent sign-in, and it returns ids instead of session tokens.
 */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    return ok(await listAccountSessions(session.user.id, session.session.token));
  } catch (error) {
    return handleApiError(error);
  }
}
