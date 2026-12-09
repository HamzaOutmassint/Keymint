// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listSessions: vi.fn(),
  revokeOtherSessions: vi.fn(),
  api: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({
    data: { user: { twoFactorEnabled: false }, session: { token: "this-device" } },
    refetch: vi.fn(),
  }),
  authClient: {
    listSessions: mocks.listSessions,
    revokeOtherSessions: mocks.revokeOtherSessions,
    revokeSession: vi.fn(),
    passkey: { listUserPasskeys: vi.fn(async () => ({ data: [] })) },
    twoFactor: {},
  },
}));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/ui")>(),
  api: mocks.api,
}));
vi.mock("@/features/activity/log-client", () => ({ logClientActivity: vi.fn(async () => undefined) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SecurityCenter } from "@/features/settings/security-center";

const STALE = { error: { message: "Session is not fresh", status: 403 } };
const DEVICES = {
  data: [
    { id: "1", token: "this-device", userAgent: "Chrome/1 Windows", ipAddress: "", createdAt: new Date().toISOString() },
    { id: "2", token: "other", userAgent: "Firefox/1 Android", ipAddress: "", createdAt: new Date().toISOString() },
  ],
};

function renderCenter() {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}><SecurityCenter /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.revokeOtherSessions.mockResolvedValue({ data: { status: true } });
  mocks.api.mockResolvedValue({ reauthenticated: true });
});
afterEach(cleanup);

describe("signed-in devices when the sign-in is no longer recent", () => {
  it("still offers to sign out other devices", async () => {
    mocks.listSessions.mockResolvedValue(STALE);
    renderCenter();
    expect(await screen.findByText(/Confirm your login password to see which devices/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out other devices" }));
    await waitFor(() => expect(mocks.revokeOtherSessions).toHaveBeenCalledTimes(1));
  });

  it("lists the devices after the password is confirmed", async () => {
    mocks.listSessions.mockResolvedValueOnce(STALE).mockResolvedValue(DEVICES);
    renderCenter();
    fireEvent.click(await screen.findByRole("button", { name: "Show devices" }));
    fireEvent.change(screen.getByLabelText("Login password"), { target: { value: "login-password" } });
    const dialogButtons = screen.getAllByRole("button", { name: "Show devices" });
    fireEvent.click(dialogButtons.at(-1)!);
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith("/api/security/reauth", expect.objectContaining({
      method: "POST", body: JSON.stringify({ password: "login-password" }),
    })));
    expect(await screen.findByText(/Firefox on Android/)).toBeInTheDocument();
    expect(screen.queryByText(/Confirm your login password to see which devices/)).not.toBeInTheDocument();
  });
});
