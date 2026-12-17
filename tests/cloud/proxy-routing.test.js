import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/dashboardGuard", () => ({
  proxy: vi.fn(async () => new Response("local", { status: 200 })),
  isAuthenticated: vi.fn(async () => false),
}));

vi.mock("@/lib/mimoLoginSession", () => ({
  sessionFromRequest: vi.fn(() => null),
  isAccountProxyPath: vi.fn(() => false),
  isMimoTakeoverPath: vi.fn(() => false),
  takeoverUpstreamPath: vi.fn((p) => p),
  proxyAccountRequest: vi.fn(),
  runTakeover: vi.fn(),
  attachSessionCookie: vi.fn((res) => res),
  originOf: vi.fn((req) => new URL(req.url).origin),
}));

import { NextRequest } from "next/server";
import proxy from "@/proxy.js";

describe("proxy Cloud Edition /v1 routing", () => {
  const previous = process.env.CLOUD_STANDARD_V1;
  afterEach(() => {
    if (previous === undefined) delete process.env.CLOUD_STANDARD_V1;
    else process.env.CLOUD_STANDARD_V1 = previous;
  });

  it("leaves /v1 untouched when the cloud routing flag is off", async () => {
    delete process.env.CLOUD_STANDARD_V1;
    const res = await proxy(new NextRequest("https://example.test/v1/models"));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("rewrites supported /v1 endpoints to the Cloud gateway, preserving query", async () => {
    process.env.CLOUD_STANDARD_V1 = "true";
    const res = await proxy(new NextRequest("https://example.test/v1/chat/completions?foo=bar", { method: "POST" }));
    const rewrite = res.headers.get("x-middleware-rewrite");
    expect(rewrite).toBeTruthy();
    const url = new URL(rewrite);
    expect(url.pathname).toBe("/api/cloud/v1/chat/completions");
    expect(url.search).toBe("?foo=bar");
  });

  it("returns JSON 404 for unsupported /v1 endpoints instead of local routes", async () => {
    process.env.CLOUD_STANDARD_V1 = "true";
    const res = await proxy(new NextRequest("https://example.test/v1/embeddings", { method: "POST" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("cloud_route_not_found");
  });
});
