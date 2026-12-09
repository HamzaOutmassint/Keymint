import { api } from "@/components/ui";

export type ClientActivityAction =
  | "PASSWORD_VIEWED"
  | "PASSWORD_COPIED"
  | "PASSWORD_CREATED"
  | "PASSWORD_EDITED"
  | "PASSWORD_DELETED"
  | "RECOVERY_CODES_VIEWED"
  | "RECOVERY_CODE_COPIED"
  | "CATEGORY_CREATED"
  | "CATEGORY_DELETED"
  | "SETTINGS_CHANGED"
  | "VAULT_EXPORTED"
  | "VAULT_IMPORTED"
  | "ENV_PROJECT_CREATED"
  | "ENV_PROJECT_UPDATED"
  | "ENV_PROJECT_DELETED"
  | "ENV_VALUE_REVEALED"
  | "ENV_VALUE_COPIED"
  | "ENV_FILE_COPIED"
  | "ENV_FILE_IMPORTED";

/** Activity telemetry must never make the completed user action fail. */
export async function logClientActivity(action: ClientActivityAction) {
  await api("/api/logs/event", {
    method: "POST",
    body: JSON.stringify({ action }),
  }).catch(() => undefined);
}

const lastLoggedAt = new Map<string, number>();

/**
 * Logs `action` at most once per `scope` (for example a project ID) per
 * interval. The server accepts 10 events a minute, so repeated reveals and
 * copies would otherwise silently drop more important events. The scope stays
 * in memory and is never sent.
 */
export async function logClientActivityThrottled(
  action: ClientActivityAction,
  scope: string,
  intervalMs = 60_000,
  now = Date.now(),
) {
  const key = `${action}:${scope}`;
  const previous = lastLoggedAt.get(key);
  if (previous !== undefined && now - previous < intervalMs) return;
  lastLoggedAt.set(key, now);
  await logClientActivity(action);
}

/** Forgets throttling state, for example after the vault locks. */
export function resetActivityThrottle() {
  lastLoggedAt.clear();
}
