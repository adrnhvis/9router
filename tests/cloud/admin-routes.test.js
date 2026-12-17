import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupCloudDb, teardownCloudDb, makeRequest, readJson, cookieFrom } from "./helpers/cloudDb.js";
import { query } from "@/cloud/db/client.js";
import * as repo from "@/cloud/db/repositories.js";
import * as bootstrapRoute from "@/app/api/cloud/auth/bootstrap/route.js";
import * as loginRoute from "@/app/api/cloud/auth/login/route.js";
import * as sessionRoute from "@/app/api/cloud/auth/session/route.js";
import * as keysRoute from "@/app/api/cloud/keys/route.js";
import * as keyIdRoute from "@/app/api/cloud/keys/[id]/route.js";
import * as providersRoute from "@/app/api/cloud/providers/route.js";
import * as providerIdRoute from "@/app/api/cloud/providers/[id]/route.js";
import * as aliasesRoute from "@/app/api/cloud/aliases/route.js";
import * as combosRoute from "@/app/api/cloud/combos/route.js";
import * as usageRoute from "@/app/api/cloud/usage/route.js";
import * as auditRoute from "@/app/api/cloud/audit/route.js";
import * as usersRoute from "@/app/api/cloud/admin/users/route.js";
import * as userIdRoute from "@/app/api/cloud/admin/users/[id]/route.js";
import * as modelsAdminRoute from "@/app/api/cloud/models/route.js";
import * as tokenRefreshCron from "@/app/api/cloud/cron/token-refresh/route.js";
import * as cleanupCron from "@/app/api/cloud/cron/cleanup/route.js";

const BASE = "http://localhost:20127";
const BOOT_TOKEN = "test-bootstrap-token-1234567890";
const CRON_SECRET = "test-cron-secret-1234567890abcd";

async function adminCookie() {
  const res = await bootstrapRoute.POST(
    makeRequest(`${BASE}/api/cloud/auth/bootstrap`, {
      method: "POST",
      headers: { "x-bootstrap-token": BOOT_TOKEN },
      body: { email: "admin@example.com", password: "admin-password-123" },
    })
  );
  const body = await readJson(res);
  return { cookie: cookieFrom(res), user: body.user };
}

async function createAndLoginUser(admin, email, password = "user-password-123") {
  const created = await usersRoute.POST(
    makeRequest(`${BASE}/api/cloud/admin/users`, {
      method: "POST",
      headers: { cookie: admin.cookie },
      body: { email, password, role: "user" },
    })
  );
  expect(created.status).toBe(201);
  const login = await loginRoute.POST(
    makeRequest(`${BASE}/api/cloud/auth/login`, { method: "POST", body: { email, password } })
  );
  expect(login.status).toBe(200);
  return { cookie: cookieFrom(login), body: await readJson(login) };
}

describe("cloud admin & API routes", () => {
  beforeEach(async () => {
    await setupCloudDb();
  });
  afterEach(() => teardownCloudDb());

  it("API keys are shown once, listed without secrets, owner-scoped, and revocable", async () => {
    const admin = await adminCookie();
    const userA = await createAndLoginUser(admin, "a@example.com");
    const userB = await createAndLoginUser(admin, "b@example.com");

    const created = await keysRoute.POST(
      makeRequest(`${BASE}/api/cloud/keys`, {
        method: "POST",
        headers: { cookie: userA.cookie },
        body: {
          name: "laptop",
          rateLimitPerMin: 60,
          monthlyBudgetUsd: 10,
          allowedModels: ["openai/*"],
        },
      })
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson(created);
    expect(createdBody.secret.startsWith("9rc_")).toBe(true);
    expect(createdBody.key.id).toBeTruthy();
    const keyId = createdBody.key.id;

    const listA = await readJson(
      await keysRoute.GET(makeRequest(`${BASE}/api/cloud/keys`, { headers: { cookie: userA.cookie } }))
    );
    expect(listA.keys).toHaveLength(1);
    expect(JSON.stringify(listA)).not.toContain(createdBody.secret);
    expect(listA.keys[0].key_hash).toBeUndefined();
    expect(listA.keys[0].rateLimitPerMin).toBe(60);

    const listB = await readJson(
      await keysRoute.GET(makeRequest(`${BASE}/api/cloud/keys`, { headers: { cookie: userB.cookie } }))
    );
    expect(listB.keys).toHaveLength(0);

    // user B cannot modify or revoke user A's key
    const hijack = await keyIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/keys/${keyId}`, {
        method: "PATCH",
        headers: { cookie: userB.cookie },
        body: { name: "stolen" },
      }),
      { params: Promise.resolve({ id: keyId }) }
    );
    expect(hijack.status).toBe(404);
    const hijackDelete = await keyIdRoute.DELETE(
      makeRequest(`${BASE}/api/cloud/keys/${keyId}`, { method: "DELETE", headers: { cookie: userB.cookie } }),
      { params: Promise.resolve({ id: keyId }) }
    );
    expect(hijackDelete.status).toBe(404);

    // admin sees all keys but still no secrets
    const all = await readJson(
      await keysRoute.GET(makeRequest(`${BASE}/api/cloud/keys?all=true`, { headers: { cookie: admin.cookie } }))
    );
    expect(all.keys).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain(createdBody.secret);

    // validation
    const invalid = await keysRoute.POST(
      makeRequest(`${BASE}/api/cloud/keys`, {
        method: "POST",
        headers: { cookie: userA.cookie },
        body: { name: "bad", rateLimitPerMin: -1 },
      })
    );
    expect(invalid.status).toBe(400);

    const patched = await keyIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/keys/${keyId}`, {
        method: "PATCH",
        headers: { cookie: userA.cookie },
        body: { name: "renamed", allowedModels: ["openai/gpt-4o"] },
      }),
      { params: Promise.resolve({ id: keyId }) }
    );
    expect(patched.status).toBe(200);
    const patchedBody = await readJson(patched);
    expect(patchedBody.key.name).toBe("renamed");
    expect(patchedBody.key.allowedModels).toEqual(["openai/gpt-4o"]);

    const revoked = await keyIdRoute.DELETE(
      makeRequest(`${BASE}/api/cloud/keys/${keyId}`, { method: "DELETE", headers: { cookie: userA.cookie } }),
      { params: Promise.resolve({ id: keyId }) }
    );
    expect(revoked.status).toBe(200);
    const found = await repo.getApiKeyByRawKey(createdBody.secret);
    expect(found.isActive).toBe(false);
  });

  it("providers are admin-only, credentials are write-only and encrypted at rest", async () => {
    const admin = await adminCookie();
    const user = await createAndLoginUser(admin, "user@example.com");

    const forbidden = await providersRoute.POST(
      makeRequest(`${BASE}/api/cloud/providers`, {
        method: "POST",
        headers: { cookie: user.cookie },
        body: { provider: "openai", credentials: { apiKey: "sk-nope" } },
      })
    );
    expect(forbidden.status).toBe(403);
    const forbiddenList = await providersRoute.GET(
      makeRequest(`${BASE}/api/cloud/providers`, { headers: { cookie: user.cookie } })
    );
    expect(forbiddenList.status).toBe(403);

    const unknown = await providersRoute.POST(
      makeRequest(`${BASE}/api/cloud/providers`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { provider: "not-a-provider", credentials: { apiKey: "x" } },
      })
    );
    expect(unknown.status).toBe(400);

    const missingCreds = await providersRoute.POST(
      makeRequest(`${BASE}/api/cloud/providers`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { provider: "openai" },
      })
    );
    expect(missingCreds.status).toBe(400);

    const created = await providersRoute.POST(
      makeRequest(`${BASE}/api/cloud/providers`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: {
          provider: "openai-compatible-chat-test",
          name: "test compat",
          baseUrl: "https://llm.example.com/v1/",
          credentials: { apiKey: "sk-super-secret-value-123456" },
          priority: 3,
        },
      })
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson(created);
    expect(createdBody.provider.id).toBeTruthy();
    expect(JSON.stringify(createdBody)).not.toContain("sk-super-secret-value-123456");
    expect(createdBody.provider.credentials).toBeUndefined();
    expect(createdBody.provider.baseUrl).toBe("https://llm.example.com/v1");
    const id = createdBody.provider.id;

    const raw = await query("SELECT encrypted_credentials FROM cloud_providers WHERE id = $1", [id]);
    expect(raw.rows[0].encrypted_credentials).not.toContain("sk-super-secret-value-123456");

    const listed = await providersRoute.GET(
      makeRequest(`${BASE}/api/cloud/providers`, { headers: { cookie: admin.cookie } })
    );
    expect(listed.status).toBe(200);
    const listedText = await listed.text();
    expect(listedText).not.toContain("sk-super-secret-value-123456");
    expect(JSON.parse(listedText).providers).toHaveLength(1);

    const patched = await providerIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/providers/${id}`, {
        method: "PATCH",
        headers: { cookie: admin.cookie },
        body: { name: "updated", priority: 1, isActive: false },
      }),
      { params: Promise.resolve({ id }) }
    );
    expect(patched.status).toBe(200);
    const patchedBody = await readJson(patched);
    expect(patchedBody.provider.name).toBe("updated");
    expect(patchedBody.provider.isActive).toBe(false);

    // credentials preserved after metadata-only patch
    const creds = await repo.getProviderCredentials(id);
    expect(creds.credentials.apiKey).toBe("sk-super-secret-value-123456");

    const deleted = await providerIdRoute.DELETE(
      makeRequest(`${BASE}/api/cloud/providers/${id}`, { method: "DELETE", headers: { cookie: admin.cookie } }),
      { params: Promise.resolve({ id }) }
    );
    expect(deleted.status).toBe(200);
    const missing = await providerIdRoute.DELETE(
      makeRequest(`${BASE}/api/cloud/providers/${id}`, { method: "DELETE", headers: { cookie: admin.cookie } }),
      { params: Promise.resolve({ id }) }
    );
    expect(missing.status).toBe(404);
  });

  it("aliases, combos, and model listings require a session and admin for writes", async () => {
    const admin = await adminCookie();
    const user = await createAndLoginUser(admin, "models@example.com");

    const forbiddenAlias = await aliasesRoute.POST(
      makeRequest(`${BASE}/api/cloud/aliases`, {
        method: "POST",
        headers: { cookie: user.cookie },
        body: { alias: "fast", target: "openai/gpt-4o-mini" },
      })
    );
    expect(forbiddenAlias.status).toBe(403);

    const badAlias = await aliasesRoute.POST(
      makeRequest(`${BASE}/api/cloud/aliases`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { alias: "fast", target: "no-slash" },
      })
    );
    expect(badAlias.status).toBe(400);

    const alias = await aliasesRoute.POST(
      makeRequest(`${BASE}/api/cloud/aliases`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { alias: "fast", target: "openai/gpt-4o-mini" },
      })
    );
    expect(alias.status).toBe(200);

    const combo = await combosRoute.POST(
      makeRequest(`${BASE}/api/cloud/combos`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { name: "smart", models: ["openai/gpt-4o", "claude/claude-sonnet"] },
      })
    );
    expect(combo.status).toBe(201);

    await repo.createProvider({ provider: "openai", credentials: { apiKey: "k" }, isActive: true });

    const models = await modelsAdminRoute.GET(
      makeRequest(`${BASE}/api/cloud/models`, { headers: { cookie: user.cookie } })
    );
    expect(models.status).toBe(200);
    const modelsBody = await readJson(models);
    expect(modelsBody.aliases).toEqual([{ alias: "fast", target: "openai/gpt-4o-mini" }]);
    expect(modelsBody.combos).toHaveLength(1);
    expect(modelsBody.models.some((m) => m.id.startsWith("openai/"))).toBe(true);
    expect(JSON.stringify(modelsBody)).not.toContain('"apiKey":"k"');

    const delAlias = await aliasesRoute.DELETE(
      makeRequest(`${BASE}/api/cloud/aliases?alias=fast`, { method: "DELETE", headers: { cookie: admin.cookie } })
    );
    expect(delAlias.status).toBe(200);
  });

  it("usage is scoped per user unless an admin requests all", async () => {
    const admin = await adminCookie();
    const userA = await createAndLoginUser(admin, "ua@example.com");
    const userB = await createAndLoginUser(admin, "ub@example.com");

    await repo.insertUsage({ userId: userA.body.user.id, provider: "openai", model: "gpt-4o", promptTokens: 10, completionTokens: 5, cost: 0.01 });
    await repo.insertUsage({ userId: userB.body.user.id, provider: "claude", model: "claude", promptTokens: 20, completionTokens: 10, cost: 0.02 });

    const own = await usageRoute.GET(makeRequest(`${BASE}/api/cloud/usage`, { headers: { cookie: userA.cookie } }));
    expect(own.status).toBe(200);
    const ownBody = await readJson(own);
    expect(ownBody.summary.requests).toBe(1);
    expect(ownBody.summary.promptTokens).toBe(10);

    const ownAll = await readJson(
      await usageRoute.GET(makeRequest(`${BASE}/api/cloud/usage?all=true`, { headers: { cookie: userA.cookie } }))
    );
    expect(ownAll.summary.requests).toBe(1); // ?all=true ignored for non-admin

    const adminAll = await readJson(
      await usageRoute.GET(makeRequest(`${BASE}/api/cloud/usage?all=true`, { headers: { cookie: admin.cookie } }))
    );
    expect(adminAll.summary.requests).toBe(2);
    expect(adminAll.summary.cost).toBeCloseTo(0.03, 5);
  });

  it("audit log is admin-only and records security events", async () => {
    const admin = await adminCookie();
    const user = await createAndLoginUser(admin, "audit@example.com");

    expect((await auditRoute.GET(makeRequest(`${BASE}/api/cloud/audit`, { headers: { cookie: user.cookie } }))).status).toBe(403);
    const res = await auditRoute.GET(makeRequest(`${BASE}/api/cloud/audit`, { headers: { cookie: admin.cookie } }));
    expect(res.status).toBe(200);
    const body = await readJson(res);
    const actions = body.entries.map((e) => e.action);
    expect(actions).toContain("bootstrap_admin");
    expect(actions).toContain("user_created");
    expect(actions).toContain("login");
  });

  it("admins manage users, duplicate emails conflict, and disabling a user revokes sessions", async () => {
    const admin = await adminCookie();
    const user = await createAndLoginUser(admin, "managed@example.com");

    const dup = await usersRoute.POST(
      makeRequest(`${BASE}/api/cloud/admin/users`, {
        method: "POST",
        headers: { cookie: admin.cookie },
        body: { email: "managed@example.com", password: "another-password-123" },
      })
    );
    expect(dup.status).toBe(409);

    const selfDisable = await userIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/admin/users/${admin.user.id}`, {
        method: "PATCH",
        headers: { cookie: admin.cookie },
        body: { isActive: false },
      }),
      { params: Promise.resolve({ id: admin.user.id }) }
    );
    expect(selfDisable.status).toBe(400);

    const blocked = await userIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/admin/users/${user.body.user.id}`, {
        method: "PATCH",
        headers: { cookie: user.cookie },
        body: { isActive: false },
      }),
      { params: Promise.resolve({ id: user.body.user.id }) }
    );
    expect(blocked.status).toBe(403);

    const disabled = await userIdRoute.PATCH(
      makeRequest(`${BASE}/api/cloud/admin/users/${user.body.user.id}`, {
        method: "PATCH",
        headers: { cookie: admin.cookie },
        body: { isActive: false },
      }),
      { params: Promise.resolve({ id: user.body.user.id }) }
    );
    expect(disabled.status).toBe(200);

    const staleSession = await sessionRoute.GET(
      makeRequest(`${BASE}/api/cloud/auth/session`, { headers: { cookie: user.cookie } })
    );
    expect(staleSession.status).toBe(401);
  });

  it("cron endpoints require the cron secret and return honest summaries", async () => {
    const noSecret = await tokenRefreshCron.GET(makeRequest(`${BASE}/api/cloud/cron/token-refresh`));
    expect(noSecret.status).toBe(401);
    const wrong = await tokenRefreshCron.POST(
      makeRequest(`${BASE}/api/cloud/cron/token-refresh`, { method: "POST", headers: { authorization: "Bearer wrong" } })
    );
    expect(wrong.status).toBe(401);

    const okRefresh = await tokenRefreshCron.POST(
      makeRequest(`${BASE}/api/cloud/cron/token-refresh`, { method: "POST", headers: { authorization: `Bearer ${CRON_SECRET}` } })
    );
    expect(okRefresh.status).toBe(200);
    const refreshBody = await readJson(okRefresh);
    expect(refreshBody).toMatchObject({ ok: true, scanned: 0, due: 0, refreshed: 0 });

    const okCleanup = await cleanupCron.GET(
      makeRequest(`${BASE}/api/cloud/cron/cleanup`, { headers: { "x-cron-secret": CRON_SECRET } })
    );
    expect(okCleanup.status).toBe(200);
    const cleanupBody = await readJson(okCleanup);
    expect(cleanupBody.ok).toBe(true);
    expect(typeof cleanupBody.oauthStates).toBe("number");
  });
});
