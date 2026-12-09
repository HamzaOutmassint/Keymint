import { prisma } from "@/lib/prisma";
import { deviceLabel } from "@/lib/user-agent";

/** What the device list may show. Session tokens never leave the server. */
export type AccountSession = {
  id: string;
  current: boolean;
  label: string;
  ipAddress: string | null;
  /**
   * The latest of sign-in, password confirmation, and Better Auth's daily
   * session refresh: accurate to about a day for a device in steady use.
   */
  lastActiveAt: string;
  expiresAt: string;
};

export async function listAccountSessions(
  userId: string,
  currentToken: string,
  now = new Date(),
): Promise<AccountSession[]> {
  const rows = await prisma.session.findMany({
    where: { userId, expiresAt: { gt: now } },
    select: {
      id: true,
      token: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      updatedAt: true,
      expiresAt: true,
    },
  });
  return rows
    .map((row) => {
      const lastActive = row.updatedAt > row.createdAt ? row.updatedAt : row.createdAt;
      return {
        id: row.id,
        current: row.token === currentToken,
        label: deviceLabel(row.userAgent),
        ipAddress: row.ipAddress || null,
        lastActiveAt: lastActive.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
      };
    })
    .sort((a, b) =>
      a.current !== b.current
        ? (a.current ? -1 : 1)
        : b.lastActiveAt.localeCompare(a.lastActiveAt),
    );
}

/**
 * Signs out one other device. The current session is excluded: signing out
 * here goes through Better Auth's sign-out, which also clears the cookie.
 */
export async function revokeAccountSession(
  userId: string,
  sessionId: string,
  currentToken: string,
) {
  const deleted = await prisma.session.deleteMany({
    where: { id: sessionId, userId, token: { not: currentToken } },
  });
  return deleted.count === 1;
}
