// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revokeOtherSessions: vi.fn(),
  api: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({
    data: { user: { twoFactorEnabled: false }, session: { token: "this-device" } },
    refetch: vi.fn(),
  }),
  authClient: {
    revokeOtherSessions: mocks.revokeOtherSessions,
    passkey: { listUserPasskeys: vi.fn(async () => ({ data: [] })) },
    twoFactor: {},
  },
}));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui")>(),
  api: mocks.api,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SecurityCenter } from "@/features/settings/security-center";
import type { AccountSession } from "@/server/security/account-sessions";

const now = new Date().toISOString();
const later = new Date(Date.now() + 86_400_000).toISOString();
const THIS_DEVICE = { id: "s-1", current: true, label: "Firefox on Linux", ipAddress: null, lastActiveAt: now, expiresAt: later };
const OTHER = { id: "s-2", current: false, label: "Chrome on Android", ipAddress: "203.0.113.7", lastActiveAt: now, expiresAt: later };

let devices: AccountSession[];

function renderCenter() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><SecurityCenter /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  devices = [THIS_DEVICE, OTHER];
  mocks.revokeOtherSessions.mockResolvedValue({ data: { status: true } });
  mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/security/sessions") return devices;
    if (url === "/api/security/sessions/revoke") {
      const { id } = JSON.parse(String(init?.body));
      devices = devices.filter((device) => device.id !== id);
      return { revoked: true };
    }
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(cleanup);

describe("signed-in devices", () => {
  it("lists devices without asking for the password", async () => {
    renderCenter();
    const roster = await screen.findByLabelText("Signed-in devices");
    expect(await within(roster).findByText(/Chrome on Android/)).toBeInTheDocument();
    expect(within(roster).getByText(/Firefox on Linux/)).toBeInTheDocument();
    expect(within(roster).getByText("This device")).toBeInTheDocument();
    expect(screen.queryByLabelText("Login password")).not.toBeInTheDocument();
    // Only other devices get a sign-out button.
    expect(within(roster).getAllByRole("button", { name: "Sign out" })).toHaveLength(1);
  });

  it("signs out one device by id and removes it from the list", async () => {
    renderCenter();
    const roster = await screen.findByLabelText("Signed-in devices");
    fireEvent.click(await within(roster).findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith("/api/security/sessions/revoke", expect.objectContaining({
      method: "POST", body: JSON.stringify({ id: "s-2" }),
    })));
    await waitFor(() => expect(within(roster).queryByText(/Chrome on Android/)).not.toBeInTheDocument());
  });

  it("offers a retry when the list fails", async () => {
    mocks.api.mockRejectedValueOnce(new Error("offline"));
    renderCenter();
    expect(await screen.findByText("Signed-in devices could not be loaded.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Chrome on Android/)).toBeInTheDocument();
    expect(screen.queryByText("Signed-in devices could not be loaded.")).not.toBeInTheDocument();
  });

  it("can sign out other devices even when the list failed to load", async () => {
    mocks.api.mockRejectedValueOnce(new Error("offline"));
    renderCenter();
    expect(await screen.findByText("Signed-in devices could not be loaded.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out other devices" }));
    await waitFor(() => expect(mocks.revokeOtherSessions).toHaveBeenCalledTimes(1));
  });
});
