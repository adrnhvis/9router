import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupCloudDb, teardownCloudDb, makeRequest, readJson, cookieFrom } from "./helpers/cloudDb.js";
import { query } from "@/cloud/db/client.js";
import * as repo from "@/cloud/db/repositories.js";
import * as bootstrapRoute from "@/app/api/cloud/auth/bootstrap/route.js";
import * as authorizeRoute from "@/app/api/cloud/oauth/[provider]/authorize/route.js";
import * as callbackRoute from "@/app/api/cloud/oauth/[provider]/callback/route.js";
import { saveOAuthState, takeOAuthState, hashState } from "@/cloud/oauth/state.js";
import { normalizeOAuthTokens, isSupportedOAuthProvider } from "@/cloud/oauth/providers.js";

const exchangeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/oauth/providers/index.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, exchangeTokens: exchangeMock };
});

const refreshMock = vi.hoisted(() => vi.fn());
vi.mock("open-sse/services/tokenRefresh.js", () => ({
  refreshTokenByProvider: refreshMock,
}));

import * as tokenRefresh from "@/cloud/oauth/tokenRefresh.js";

const BASE = "http://localhost:20127";
const BOOT_TOKEN = "test-bootstrap-token-1234567890";

async function adminCookie() {
  const res = await bootstrapRoute.POST(
    makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
      method: "POST",
      headers: { "x-bootstrap-token": BOOT_TOKEN },
      body: { email: "admin@example.com", password: "admin-password-123" },
    })
  );
  return { cookie: cookieFrom(res), user: (await readJson(res)).user };
}

describe("cloud OAuth flow", () => {
  beforeEach(async () => {
    await setupCloudDb();
    exchangeMock.mockReset();
    refreshMock.mockReset();
  });
  afterEach(() => {
    teardownCloudDb();
    vi.restoreAllMocks();
  });

  it("stores only hashed state and encrypted PKCE verifier, and consumes state once", async () => {
    const user = await repo.createUser({ email: "oauth@example.com", password: "password-12345" });
    const state = "raw-state-value-that-must-not-be-stored";
    const verifier = "pkce-verifier-secret-value";
    const saved = await saveOAuthState({
      state,
      userId: user.id,
      provider: "claude",
      codeVerifier: verifier,
      redirectUri: "https://app.example.com/cb",
      ttlSeconds: 600,
    });
    expect(saved.stateHash).toBe(hashState(state));

    const raw = await query("SELECT * FROM cloud_oauth_states WHERE state_hash = $1", [saved.stateHash]);
    expect(raw.rows).toHaveLength(1);
    const row = raw.rows[0];
    expect(row.state_hash).toBe(hashState(state));
    expect(JSON.stringify(row)).not.toContain(state);
    expect(JSON.stringify(row)).not.toContain(verifier);
    expect(row.code_verifier_encrypted.startsWith("v1.")).toBe(true);

    // wrong provider does not consume or return the state
    expect(await takeOAuthState(state, "codex")).toBeNull();
    const taken = await takeOAuthState(state, "claude");
    expect(taken.userId).toBe(user.id);
    expect(taken.codeVerifier).toBe(verifier);
    expect(taken.redirectUri).toBe("https://app.example.com/cb");
    // single use
    expect(await takeOAuthState(state, "claude")).toBeNull();
  });

  it("authorize requires a session and returns a provider auth URL with durable state", async () => {
    const { cookie } = await adminCookie();

    const unauth = await authorizeRoute.POST(
      makeRequest(`${BASE}/api/cloud/oauth/claude/authorize`, { method: "POST" }),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    expect(unauth.status).toBe(401);

    const unsupported = await authorizeRoute.POST(
      makeRequest(`${BASE}/api/cloud/oauth/not-real/authorize`, { method: "POST", headers: { cookie } }),
      { params: Promise.resolve({ provider: "not-real" }) }
    );
    expect(unsupported.status).toBe(400);

    const res = await authorizeRoute.POST(
      makeRequest(`${BASE}/api/cloud/oauth/claude/authorize`, { method: "POST", headers: { cookie } }),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.authUrl).toMatch(/^https:\/\//);
    expect(body.authUrl).toContain("state=");
    expect(body.redirectUri).toBe(`${BASE}/api/cloud/oauth/claude/callback`);

    const authUrl = new URL(body.authUrl);
    const state = authUrl.searchParams.get("state");
    expect(state).toBeTruthy();
    const rows = await query("SELECT * FROM cloud_oauth_states WHERE state_hash = $1", [hashState(state)]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].provider).toBe("claude");
    expect(rows.rows[0].redirect_uri).toBe(`${BASE}/api/cloud/oauth/claude/callback`);
    expect(JSON.stringify(rows.rows[0])).not.toContain(state);
  });

  it("callback exchanges the code, stores encrypted OAuth credentials, and rejects replay", async () => {
    const { cookie } = await adminCookie();
    exchangeMock.mockResolvedValue({
      accessToken: "access-token-1",
      refreshToken: "refresh-token-1",
      expiresIn: 3600,
      scope: "user:inference",
    });

    const auth = await authorizeRoute.POST(
      makeRequest(`${BASE}/api/cloud/oauth/claude/authorize`, { method: "POST", headers: { cookie } }),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    const authUrl = new URL((await readJson(auth)).authUrl);
    const state = authUrl.searchParams.get("state");

    const callbackReq = makeRequest(
      `${BASE}/api/cloud/oauth/claude/callback?code=auth-code-1&state=${encodeURIComponent(state)}`
    );
    const res = await callbackRoute.GET(callbackReq, { params: Promise.resolve({ provider: "claude" }) });
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.ok).toBe(true);
    expect(body.provider.provider).toBe("claude");
    expect(body.provider.authType).toBe("oauth");
    expect(JSON.stringify(body)).not.toContain("access-token-1");
    expect(JSON.stringify(body)).not.toContain("refresh-token-1");
    expect(exchangeMock).toHaveBeenCalledTimes(1);
    const args = exchangeMock.mock.calls[0];
    expect(args[0]).toBe("claude");
    expect(args[1]).toBe("auth-code-1");
    expect(typeof args[3]).toBe("string");
    expect(args[3].length).toBeGreaterThan(10); // PKCE verifier decrypted from DB

    const raw = await query("SELECT * FROM cloud_providers WHERE id = $1", [body.provider.id]);
    expect(raw.rows[0].encrypted_credentials).not.toContain("access-token-1");
    const creds = await repo.getProviderCredentials(body.provider.id);
    expect(creds.credentials.accessToken).toBe("access-token-1");
    expect(creds.credentials.refreshToken).toBe("refresh-token-1");
    expect(new Date(creds.credentials.expiresAt).getTime()).toBeGreaterThan(Date.now() + 3000_000);

    // replaying the same callback state fails without calling the token endpoint again
    const replay = await callbackRoute.GET(
      makeRequest(`${BASE}/api/cloud/oauth/claude/callback?code=auth-code-1&state=${encodeURIComponent(state)}`),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    expect(replay.status).toBe(400);
    expect((await readJson(replay)).error.code).toBe("invalid_state");
    expect(exchangeMock).toHaveBeenCalledTimes(1);
  });

  it("callback surfaces provider denial and exchange failures without storing credentials", async () => {
    const { cookie } = await adminCookie();
    const denied = await callbackRoute.GET(
      makeRequest(`${BASE}/api/cloud/oauth/claude/callback?error=access_denied&error_description=User%20denied`),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    expect(denied.status).toBe(400);
    expect((await readJson(denied)).error.code).toBe("oauth_denied");

    const auth = await authorizeRoute.POST(
      makeRequest(`${BASE}/api/cloud/oauth/claude/authorize`, { method: "POST", headers: { cookie } }),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    const state = new URL((await readJson(auth)).authUrl).searchParams.get("state");
    exchangeMock.mockRejectedValue(new Error("token endpoint rejected code"));
    const failed = await callbackRoute.GET(
      makeRequest(`${BASE}/api/cloud/oauth/claude/callback?code=bad&state=${encodeURIComponent(state)}`),
      { params: Promise.resolve({ provider: "claude" }) }
    );
    expect(failed.status).toBe(502);
    expect((await readJson(failed)).error.code).toBe("oauth_exchange_failed");
    expect(await repo.listProviders()).toHaveLength(0);
  });

  it("normalizes token expiry and reports supported providers", () => {
    const normalized = normalizeOAuthTokens({ accessToken: "a", expiresIn: 60 });
    expect(normalized.expiresAt).toBeTruthy();
    expect(Number.isNaN(new Date(normalized.expiresAt).getTime())).toBe(false);
    expect(normalized.expiresIn).toBeUndefined();
    expect(isSupportedOAuthProvider("claude")).toBe(true);
    expect(isSupportedOAuthProvider("not-real")).toBe(false);
  });
});

describe("cloud OAuth token refresh coordination", () => {
  beforeEach(async () => {
    await setupCloudDb();
    refreshMock.mockReset();
  });
  afterEach(() => teardownCloudDb());

  async function oauthProvider(expiresInMs) {
    return repo.createProvider({
      provider: "claude",
      name: "claude-oauth",
      authType: "oauth",
      priority: 1,
      isActive: true,
      credentials: {
        accessToken: "old-access",
        refreshToken: "old-refresh",
        expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      },
    });
  }

  it("refreshes a near-expiry connection via lease + CAS and persists the rotated token", async () => {
    const created = await oauthProvider(30_000);
    const connection = await repo.getProviderCredentials(created.id);
    refreshMock.mockResolvedValue({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresIn: 3600,
    });

    const result = await tokenRefresh.refreshConnectionIfNeeded(connection);
    expect(result.refreshed).toBe(true);
    expect(result.connection.credentials.accessToken).toBe("new-access");
    expect(refreshMock).toHaveBeenCalledTimes(1);

    const stored = await repo.getProviderCredentials(created.id);
    expect(stored.credentials.accessToken).toBe("new-access");
    expect(stored.credentials.refreshToken).toBe("new-refresh");
    expect(stored.credentialVersion).toBe(2);
    // lease is released
    const locks = await query("SELECT * FROM cloud_locks WHERE name = $1", [`token-refresh:${created.id}`]);
    expect(locks.rows).toHaveLength(0);
  });

  it("does not refresh a connection whose token is still fresh", async () => {
    const created = await oauthProvider(3600_000);
    const connection = await repo.getProviderCredentials(created.id);
    const result = await tokenRefresh.refreshConnectionIfNeeded(connection);
    expect(result.refreshed).toBe(false);
    expect(result.connection.credentials.accessToken).toBe("old-access");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("rejects a stale write when another instance rotated the token concurrently (CAS conflict)", async () => {
    const created = await oauthProvider(30_000);
    const connection = await repo.getProviderCredentials(created.id);
    refreshMock.mockImplementation(async () => {
      // Simulate another instance committing first while we were awaiting refresh.
      await repo.updateProviderCredentialsCas(created.id, 1, { accessToken: "winner-access" });
      return { accessToken: "loser-access", expiresIn: 3600 };
    });

    const result = await tokenRefresh.refreshConnectionIfNeeded(connection);
    expect(result.refreshed).toBe(false);
    expect(result.conflict).toBe(true);
    expect(result.connection.credentials.accessToken).toBe("winner-access");

    const stored = await repo.getProviderCredentials(created.id);
    expect(stored.credentials.accessToken).toBe("winner-access");
    expect(stored.credentialVersion).toBe(2);
  });

  it("keeps the existing connection and reports failure when refresh throws or returns no token", async () => {
    const created = await oauthProvider(30_000);
    const connection = await repo.getProviderCredentials(created.id);
    refreshMock.mockRejectedValue(new Error("network down"));
    const failed = await tokenRefresh.refreshConnectionIfNeeded(connection);
    expect(failed.refreshed).toBe(false);
    expect(failed.failed).toBe(true);
    expect(failed.connection.credentials.accessToken).toBe("old-access");

    refreshMock.mockResolvedValue({});
    const empty = await tokenRefresh.refreshConnectionIfNeeded(connection);
    expect(empty.failed).toBe(true);
    const locks = await query("SELECT * FROM cloud_locks WHERE name = $1", [`token-refresh:${created.id}`]);
    expect(locks.rows).toHaveLength(0);
  });

  it("cron sweep refreshes only due connections and summarizes counts", async () => {
    const due = await oauthProvider(30_000);
    await oauthProvider(3600_000);
    await repo.createProvider({ provider: "openai", authType: "apikey", credentials: { apiKey: "sk-x" } });
    refreshMock.mockResolvedValue({ accessToken: "swept-access", expiresIn: 3600 });

    const summary = await tokenRefresh.refreshDueConnections();
    expect(summary).toMatchObject({ scanned: 3, due: 1, refreshed: 1, failed: 0 });
    const stored = await repo.getProviderCredentials(due.id);
    expect(stored.credentials.accessToken).toBe("swept-access");
  });
});
