import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), deleteMany: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { session: { findMany: mocks.findMany, deleteMany: mocks.deleteMany } },
}));

import { listAccountSessions, revokeAccountSession } from "@/server/security/account-sessions";
import { describeUserAgent, deviceLabel } from "@/lib/user-agent";

const NOW = new Date("2026-12-09T12:00:00Z");
const at = (iso: string) => new Date(iso);

function row(overrides: Record<string, unknown>) {
  return {
    id: "s",
    token: "token",
    ipAddress: null,
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0",
    createdAt: at("2026-12-09T08:00:00Z"),
    updatedAt: at("2026-12-09T08:00:00Z"),
    expiresAt: at("2026-12-16T08:00:00Z"),
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("listAccountSessions", () => {
  it("asks only for the user's unexpired sessions", async () => {
    mocks.findMany.mockResolvedValue([]);
    await listAccountSessions("user-1", "current", NOW);
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({ userId: "user-1", expiresAt: { gt: NOW } });
  });

  it("marks this device, puts it first, and orders the rest by last activity", async () => {
    mocks.findMany.mockResolvedValue([
      row({ id: "old", token: "a", updatedAt: at("2026-12-01T00:00:00Z"), createdAt: at("2026-12-01T00:00:00Z") }),
      row({ id: "recent", token: "b", updatedAt: at("2026-12-09T11:00:00Z") }),
      row({ id: "mine", token: "current", updatedAt: at("2026-12-02T00:00:00Z"), createdAt: at("2026-12-02T00:00:00Z") }),
    ]);
    const sessions = await listAccountSessions("user-1", "current", NOW);
    expect(sessions.map((item) => [item.id, item.current])).toEqual([
      ["mine", true],
      ["recent", false],
      ["old", false],
    ]);
  });

  it("never returns session tokens or raw user agents", async () => {
    mocks.findMany.mockResolvedValue([row({ token: "secret-session-token" })]);
    const [item] = await listAccountSessions("user-1", "current", NOW);
    expect(JSON.stringify(item)).not.toContain("secret-session-token");
    expect(Object.keys(item).sort()).toEqual(["current", "expiresAt", "id", "ipAddress", "label", "lastActiveAt"]);
    expect(item.label).toBe("Firefox on Linux");
  });

  it("uses the later of sign-in and refresh as the last activity", async () => {
    // A password confirmation moves createdAt forward without touching updatedAt.
    mocks.findMany.mockResolvedValue([
      row({ createdAt: at("2026-12-09T11:30:00Z"), updatedAt: at("2026-12-08T00:00:00Z") }),
    ]);
    const [item] = await listAccountSessions("user-1", "current", NOW);
    expect(item.lastActiveAt).toBe("2026-12-09T11:30:00.000Z");
  });

  it("reports an empty IP address as unavailable", async () => {
    mocks.findMany.mockResolvedValue([row({ ipAddress: "" })]);
    const [item] = await listAccountSessions("user-1", "current", NOW);
    expect(item.ipAddress).toBeNull();
  });
});

describe("revokeAccountSession", () => {
  it("deletes only another session of the same user", async () => {
    mocks.deleteMany.mockResolvedValue({ count: 1 });
    await expect(revokeAccountSession("user-1", "s-2", "current")).resolves.toBe(true);
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { id: "s-2", userId: "user-1", token: { not: "current" } },
    });
  });

  it("reports a session that is gone, belongs to someone else, or is this device", async () => {
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    await expect(revokeAccountSession("user-1", "s-9", "current")).resolves.toBe(false);
  });
});

describe("device labels", () => {
  it.each([
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36", "Chrome on Linux"],
    ["Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36", "Chrome on Android"],
    ["Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0", "Edge on Windows"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1", "Safari on iOS"],
    ["curl/8.0", "Unknown device"],
    [null, "Unknown device"],
  ])("describes %s as %s", (userAgent, label) => {
    expect(deviceLabel(userAgent)).toBe(label);
  });

  it("keeps the activity log's Android-before-Linux order", () => {
    expect(describeUserAgent("Mozilla/5.0 (Linux; Android 15) Mobile")).toMatchObject({ os: "Android", device: "Mobile" });
  });
});
