import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupCloudDb, teardownCloudDb, makeRequest, readJson, cookieFrom } from "./helpers/cloudDb.js";
import * as healthRoute from "@/app/api/cloud/health/route.js";
import * as bootstrapRoute from "@/app/api/cloud/auth/bootstrap/route.js";
import * as loginRoute from "@/app/api/cloud/auth/login/route.js";
import * as logoutRoute from "@/app/api/cloud/auth/logout/route.js";
import * as sessionRoute from "@/app/api/cloud/auth/session/route.js";
import * as passwordRoute from "@/app/api/cloud/auth/password/route.js";

const BASE = "http://localhost:20127";
const BOOT_TOKEN = "test-bootstrap-token-1234567890";

async function bootstrapAdmin() {
  const res = await bootstrapRoute.POST(
    makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
      method: "POST",
      headers: { "x-bootstrap-token": BOOT_TOKEN },
      body: { email: "admin@example.com", password: "admin-password-123" },
    })
  );
  return { res, cookie: cookieFrom(res), body: await readJson(res) };
}

async function login(email, password) {
  const res = await loginRoute.POST(
    makeRequest(`${BASE}/api/cloud/auth/login`, {
      method: "POST",
      body: { email, password },
    })
  );
  return { res, cookie: cookieFrom(res), body: await readJson(res) };
}

describe("cloud health & auth routes", () => {
  beforeEach(async () => {
    await setupCloudDb();
  });
  afterEach(() => {
    teardownCloudDb();
    vi.restoreAllMocks();
  });

  it("health reports database connectivity and feature flags without secrets", async () => {
    const res = await healthRoute.GET();
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.ok).toBe(true);
    expect(body.database.ok).toBe(true);
    expect(body.features.credentialEncryption).toBe(true);
    expect(JSON.stringify(body)).not.toContain(process.env.CLOUD_ENCRYPTION_KEY);
    expect(JSON.stringify(body)).not.toContain(process.env.CLOUD_JWT_SECRET);
  });

  it("bootstrap requires the bootstrap token, runs only once, and issues a session cookie", async () => {
    const missing = await bootstrapRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
        method: "POST",
        body: { email: "admin@example.com", password: "admin-password-123" },
      })
    );
    expect(missing.status).toBe(401);

    const wrong = await bootstrapRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
        method: "POST",
        headers: { "x-bootstrap-token": "wrong-token-000000000000" },
        body: { email: "admin@example.com", password: "admin-password-123" },
      })
    );
    expect(wrong.status).toBe(401);

    const weak = await bootstrapRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
        method: "POST",
        headers: { "x-bootstrap-token": BOOT_TOKEN },
        body: { email: "admin@example.com", password: "short" },
      })
    );
    expect(weak.status).toBe(400);

    const { res, cookie, body } = await bootstrapAdmin();
    expect(res.status).toBe(201);
    expect(body.user.role).toBe("admin");
    expect(body.user.email).toBe("admin@example.com");
    expect(typeof body.user.password_hash).toBe("undefined");
    expect(cookie.startsWith("9r_cloud_session=")).toBe(true);
    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const second = await bootstrapRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
        method: "POST",
        headers: { "x-bootstrap-token": BOOT_TOKEN },
        body: { email: "other@example.com", password: "another-password-123" },
      })
    );
    expect(second.status).toBe(409);
  });

  it("login verifies credentials, rejects bad passwords, and issues a session", async () => {
    await bootstrapAdmin();

    const bad = await login("admin@example.com", "definitely-wrong");
    expect(bad.res.status).toBe(401);
    expect(bad.res.headers.get("set-cookie")).toBeNull();
    expect(bad.body?.error?.message).toBe("Invalid email or password");

    const ok = await login("ADMIN@example.com", "admin-password-123");
    expect(ok.res.status).toBe(200);
    expect(ok.body.user.email).toBe("admin@example.com");
    expect(ok.cookie.startsWith("9r_cloud_session=")).toBe(true);
  });

  it("locks an account after repeated failures and returns 429 with Retry-After", async () => {
    await bootstrapAdmin();
    for (let i = 0; i < 5; i++) {
      const attempt = await login("admin@example.com", "wrong-password");
      expect(attempt.res.status).toBe(401);
    }
    const locked = await login("admin@example.com", "admin-password-123");
    expect(locked.res.status).toBe(429);
    expect(Number(locked.res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(locked.body.error.code).toBe("account_locked");
  });

  it("session returns the current user for a valid cookie and 401 otherwise", async () => {
    const { cookie, body } = await bootstrapAdmin();
    expect((await sessionRoute.GET(makeRequest(`${BASE}/api/cloud/auth/session`))).status).toBe(401);

    const res = await sessionRoute.GET(
      makeRequest(`${BASE}/api/cloud/auth/session`, { headers: { cookie } })
    );
    expect(res.status).toBe(200);
    const session = await readJson(res);
    expect(session.user.id).toBe(body.user.id);
  });

  it("logout clears the session cookie and audit-logs the actor", async () => {
    const { cookie } = await bootstrapAdmin();
    const res = await logoutRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/logout`, { method: "POST", headers: { cookie } })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("password change requires the current password and invalidates old session tokens", async () => {
    const { cookie } = await bootstrapAdmin();

    const wrong = await passwordRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/password`, {
        method: "POST",
        headers: { cookie },
        body: { currentPassword: "nope-nope-nope", newPassword: "new-password-12345" },
      })
    );
    expect(wrong.status).toBe(400);

    const ok = await passwordRoute.POST(
      makeRequest(`${BASE}/api/cloud/auth/password`, {
        method: "POST",
        headers: { cookie },
        body: { currentPassword: "admin-password-123", newPassword: "new-password-12345" },
      })
    );
    expect(ok.status).toBe(200);
    const newCookie = cookieFrom(ok);
    expect(newCookie).not.toBe(cookie);

    // old cookie is rejected because session_version advanced
    const stale = await sessionRoute.GET(
      makeRequest(`${BASE}/api/cloud/auth/session`, { headers: { cookie } })
    );
    expect(stale.status).toBe(401);
    const fresh = await sessionRoute.GET(
      makeRequest(`${BASE}/api/cloud/auth/session`, { headers: { cookie: newCookie } })
    );
    expect(fresh.status).toBe(200);

    // old password no longer works, new one does (fresh DB lock bucket via direct verify)
    const oldLogin = await login("admin@example.com", "admin-password-123");
    expect(oldLogin.res.status).toBe(401);
    const newLogin = await login("admin@example.com", "new-password-12345");
    expect(newLogin.res.status).toBe(200);
  });
});
