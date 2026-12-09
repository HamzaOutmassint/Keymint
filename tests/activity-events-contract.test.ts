import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIGRATIONS = "prisma/migrations";
const CONSTRAINT = "ActivityLog_canonical_event_check";

/** The newest migration that (re)defines the canonical activity constraint. */
function latestActivityMigration(): { name: string; sql: string } {
  const names = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names.reverse()) {
    const sql = readFileSync(`${MIGRATIONS}/${name}/migration.sql`, "utf8");
    if (sql.includes(`ADD CONSTRAINT "${CONSTRAINT}"`)) return { name, sql };
  }
  throw new Error("No migration defines the activity constraint");
}

const latest = latestActivityMigration();
const activity = readFileSync("server/activity.ts", "utf8");
const route = readFileSync("app/api/logs/event/route.ts", "utf8");
const logClient = readFileSync("features/activity/log-client.ts", "utf8");
const pairs = [...activity.matchAll(/^\s+([A-Z_]+): "([^"]+)",$/gm)].map(([, action, description]) => [action, description]);
const routeActions = [...(route.match(/z\.enum\(\[([\s\S]*?)\]\)/)?.[1] ?? "").matchAll(/"([A-Z_]+)"/g)].map(([, action]) => action);
const clientActions = [...logClient.matchAll(/\|\s+"([A-Z_]+)"/g)].map(([, action]) => action);

describe("canonical activity events", () => {
  it("uses the environment project migration as the latest constraint", () => {
    expect(latest.name).toBe("20261208120000_env_project_activity");
  });

  it("keeps every server action and description in the latest database constraint", () => {
    expect(pairs.length).toBeGreaterThan(20);
    for (const [action, description] of pairs) {
      expect(description).not.toMatch(/['"]/);
      expect(latest.sql).toContain(`WHEN '${action}' THEN '${description}'`);
    }
  });

  it("keeps server-only events that older migrations allowed", () => {
    for (const action of ["ACTIVITY_LOGS_PURGED", "FAILED_LOGIN", "FAILED_MASTER_VERIFICATION"]) {
      expect(latest.sql).toContain(`WHEN '${action}' THEN`);
    }
  });

  it("lets the client log exactly the actions the route accepts and the database allows", () => {
    const known = new Set(pairs.map(([action]) => action));
    expect(clientActions.length).toBeGreaterThan(10);
    for (const action of clientActions) {
      expect(routeActions).toContain(action);
      expect(known.has(action)).toBe(true);
    }
    for (const action of routeActions) expect(known.has(action)).toBe(true);
  });

  it("does not let the browser log sign-ins, sign-outs or security changes it did not make", () => {
    // The server logs these from the auth hooks and the security routes.
    expect(routeActions).not.toContain("LOGIN");
    expect(routeActions).not.toContain("LOGOUT");
    expect(clientActions).not.toContain("LOGIN");
    expect(clientActions).not.toContain("LOGOUT");
  });

  it("allows the environment project events", () => {
    for (const action of [
      "ENV_PROJECT_CREATED", "ENV_PROJECT_UPDATED", "ENV_PROJECT_DELETED",
      "ENV_VALUE_REVEALED", "ENV_VALUE_COPIED", "ENV_FILE_COPIED", "ENV_FILE_IMPORTED",
    ]) {
      expect(routeActions).toContain(action);
      expect(clientActions).toContain(action);
      expect(latest.sql).toContain(`'${action}'`);
    }
  });
});
