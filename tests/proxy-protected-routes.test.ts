import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

const VAULT_PAGES = ["/dashboard", "/categories", "/projects", "/search", "/activity", "/settings"];

describe("proxy route protection", () => {
  it.each(VAULT_PAGES)("redirects %s to /login without a session", (pathname) => {
    const response = proxy(new NextRequest(`https://keymint.test${pathname}`));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://keymint.test/login");
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
  });
});
