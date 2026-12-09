import { expect, it } from "vitest";
import { POST } from "@/app/api/auth/[...all]/route";

it("does not dispatch the enrolled authenticator seed-read route", async () => {
  const response = await POST(new Request("http://localhost:3000/api/auth/two-factor/get-totp-uri", {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({ password: "unused-test-password" }),
  }));

  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toContain("no-store");
});
