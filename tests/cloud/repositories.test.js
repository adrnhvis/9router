import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupCloudDb, teardownCloudDb } from "./helpers/cloudDb.js";
import { runMigrations, rollbackLastMigration, getAppliedVersions } from "@/cloud/db/migrations.js";
import { query } from "@/cloud/db/client.js";
import * as repo from "@/cloud/db/repositories.js";

describe("cloud migrations", () => {
  afterEach(() => teardownCloudDb());

  it("applies once, is idempotent, and rolls back cleanly", async () => {
    await setupCloudDb({ migrate: false });
    const first = await runMigrations();
    expect(first.applied.map((m) => m.version)).toEqual([1]);
    const second = await runMigrations();
    expect(second.applied).toEqual([]);
    expect((await getAppliedVersions()).length).toBe(1);

    const rolled = await rollbackLastMigration();
    expect(rolled.rolledBack.version).toBe(1);
    expect((await getAppliedVersions()).length).toBe(0);
    await expect(query("SELECT * FROM cloud_users")).rejects.toThrow();

    // Re-running migrations on a *fresh* database (pg-mem keeps primary-key
    // relation names after DROP TABLE, which real PostgreSQL does not).
    await setupCloudDb({ migrate: false });
    const reapplied = await runMigrations();
    expect(reapplied.applied.map((m) => m.version)).toEqual([1]);
  });
});

describe("cloud repositories", () => {
  beforeEach(async () => {
    await setupCloudDb();
  });
  afterEach(() => teardownCloudDb());

  it("creates users, verifies passwords, and bumps session_version on password/active changes", async () => {
    const user = await repo.createUser({ email: "Admin@Example.com", password: "correct horse battery", role: "admin" });
    expect(user.email).toBe("admin@example.com");
    expect(user.role).toBe("admin");
    expect(user.isActive).toBe(true);
    expect(user.sessionVersion).toBe(1);

    expect(await repo.verifyUserPassword("admin@example.com", "wrong password")).toBeNull();
    const verified = await repo.verifyUserPassword("ADMIN@example.com", "correct horse battery");
    expect(verified.id).toBe(user.id);

    const updated = await repo.updateUserPassword(user.id, "a brand new password");
    expect(updated.sessionVersion).toBe(2);
    expect(await repo.verifyUserPassword("admin@example.com", "correct horse battery")).toBeNull();
    expect(await repo.verifyUserPassword("admin@example.com", "a brand new password")).not.toBeNull();

    const disabled = await repo.setUserActive(user.id, false);
    expect(disabled.isActive).toBe(false);
    expect(disabled.sessionVersion).toBe(3);
    expect(await repo.verifyUserPassword("admin@example.com", "a brand new password")).toBeNull();
    expect(await repo.countUsers()).toBe(1);
  });

  it("stores API keys as hashes only, resolves by raw key, and revokes them", async () => {
    const user = await repo.createUser({ email: "u@example.com", password: "password-12345" });
    const created = await repo.createApiKeyRecord({
      userId: user.id,
      name: "ci",
      rateLimitPerMin: 30,
      monthlyBudgetUsd: 5,
      allowedModels: ["openai/*"],
    });
    expect(created.key.startsWith("9rc_")).toBe(true);

    const rawRows = await query("SELECT * FROM cloud_api_keys WHERE id = $1", [created.id]);
    expect(rawRows.rows[0].key_hash).not.toContain(created.key);
    expect(rawRows.rows[0].key_hash).toHaveLength(64);
    expect(JSON.stringify(rawRows.rows[0])).not.toContain(created.key);

    const found = await repo.getApiKeyByRawKey(created.key);
    expect(found.id).toBe(created.id);
    expect(found.rateLimitPerMin).toBe(30);
    expect(found.monthlyBudgetUsd).toBe(5);
    expect(found.allowedModels).toEqual(["openai/*"]);
    expect(found.isActive).toBe(true);
    expect(await repo.getApiKeyByRawKey("9rc_not-a-real-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBeNull();

    // listing never exposes the secret or hash
    const listed = await repo.listApiKeys(user.id);
    expect(JSON.stringify(listed)).not.toContain(created.key);
    expect(listed[0].keyHash).toBeUndefined();

    const patched = await repo.updateApiKey(created.id, { name: "ci-2", allowedModels: ["openai/gpt-4o"] }, user.id);
    expect(patched.name).toBe("ci-2");
    expect(patched.allowedModels).toEqual(["openai/gpt-4o"]);
    expect(await repo.updateApiKey(created.id, { name: "hijack" }, "someone-else")).toBeNull();

    const revoked = await repo.revokeApiKey(created.id, user.id);
    expect(revoked.isActive).toBe(false);
    expect(revoked.revokedAt).toBeTruthy();
    const afterRevoke = await repo.getApiKeyByRawKey(created.key);
    expect(afterRevoke.isActive).toBe(false);
  });

  it("encrypts provider credentials at rest and supports optimistic CAS updates", async () => {
    const created = await repo.createProvider({
      provider: "openai",
      name: "primary",
      authType: "apikey",
      priority: 1,
      credentials: { apiKey: "sk-plaintext-should-never-appear" },
    });
    const raw = await query("SELECT encrypted_credentials FROM cloud_providers WHERE id = $1", [created.id]);
    expect(raw.rows[0].encrypted_credentials.startsWith("v1.")).toBe(true);
    expect(raw.rows[0].encrypted_credentials).not.toContain("sk-plaintext-should-never-appear");

    const decrypted = await repo.getProviderCredentials(created.id);
    expect(decrypted.credentials.apiKey).toBe("sk-plaintext-should-never-appear");
    expect(decrypted.credentialVersion).toBe(1);

    // list APIs never include credentials
    const listed = await repo.listProviders();
    expect(listed[0].credentials).toBeUndefined();
    expect(JSON.stringify(listed)).not.toContain("sk-plaintext-should-never-appear");

    const cas1 = await repo.updateProviderCredentialsCas(created.id, 1, { accessToken: "token-1" });
    expect(cas1.updated).toBe(true);
    expect(cas1.provider.credentialVersion).toBe(2);
    expect(cas1.credentials).toEqual({
      apiKey: "sk-plaintext-should-never-appear",
      accessToken: "token-1",
    });

    // stale version is rejected and does not overwrite
    const cas2 = await repo.updateProviderCredentialsCas(created.id, 1, { accessToken: "stale-token" });
    expect(cas2.updated).toBe(false);
    expect(cas2.reason).toBe("version_conflict");
    const latest = await repo.getProviderCredentials(created.id);
    expect(latest.credentials.accessToken).toBe("token-1");

    const renamed = await repo.updateProvider(created.id, { name: "renamed", isActive: false, priority: 7 });
    expect(renamed.name).toBe("renamed");
    expect(renamed.isActive).toBe(false);
    expect(renamed.priority).toBe(7);
    expect(renamed.credentialVersion).toBe(2);

    const p2 = await repo.createProvider({ provider: "openai", credentials: { apiKey: "k2" } });
    expect((await repo.getProviderCredentialsByProvider("openai", { activeOnly: true })).map((c) => c.id)).toEqual([p2.id]);

    expect(await repo.deleteProvider(p2.id)).toBe(true);
    expect(await repo.getProvider(p2.id)).toBeNull();
  });

  it("manages aliases, combos, usage, and audit logs", async () => {
    await repo.upsertAlias("fast", "openai/gpt-4o-mini");
    expect(await repo.listAliases()).toEqual([{ alias: "fast", target: "openai/gpt-4o-mini" }]);
    await repo.upsertAlias("fast", "openai/gpt-4o");
    expect((await repo.listAliases())[0].target).toBe("openai/gpt-4o");
    expect(await repo.deleteAlias("fast")).toBe(true);

    const combo = await repo.createCombo("smart", ["openai/gpt-4o", "claude/claude-sonnet"]);
    expect((await repo.listCombos())[0].models).toEqual(["openai/gpt-4o", "claude/claude-sonnet"]);
    expect(await repo.deleteCombo(combo.id)).toBe(true);

    const user = await repo.createUser({ email: "usage@example.com", password: "password-12345" });
    const key = await repo.createApiKeyRecord({ userId: user.id, name: "k" });
    await repo.insertUsage({ userId: user.id, apiKeyId: key.id, provider: "openai", model: "gpt-4o", promptTokens: 100, completionTokens: 50, cost: 0.25, status: "success", endpoint: "chat.completions" });
    await repo.insertUsage({ userId: user.id, apiKeyId: key.id, provider: "claude", model: "claude", promptTokens: 10, completionTokens: 5, cost: 0.1, status: "success", endpoint: "messages" });
    await repo.insertUsage({ userId: user.id, apiKeyId: key.id, provider: "openai", model: "gpt-4o", promptTokens: 0, completionTokens: 0, cost: 0, status: "error", errorCode: "upstream_500" });

    const totals = await repo.getUsageForKeySince(key.id, new Date(Date.now() - 60000).toISOString());
    expect(totals.cost).toBeCloseTo(0.35, 5);
    expect(totals.tokens).toBe(165);

    const recent = await repo.listUsage({ userId: user.id, limit: 10 });
    expect(recent.length).toBe(3);
    const summary = await repo.summarizeUsage({ userId: user.id });
    expect(summary.requests).toBe(3);
    expect(summary.promptTokens).toBe(110);
    expect(summary.completionTokens).toBe(55);
    expect(summary.byProvider.find((p) => p.provider === "openai").requests).toBe(2);

    await repo.logAudit({ actorUserId: user.id, action: "login", ip: "127.0.0.1", metadata: { ok: true } });
    const audit = await repo.listAudit({ limit: 5 });
    expect(audit[0].action).toBe("login");
    expect(audit[0].metadata).toEqual({ ok: true });
  });

  it("enforces durable rate limits and progressive login lockout", async () => {
    const r1 = await repo.incrementRateLimit("bucket:a", 60, 2);
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);
    const r2 = await repo.incrementRateLimit("bucket:a", 60, 2);
    expect(r2.allowed).toBe(true);
    const r3 = await repo.incrementRateLimit("bucket:a", 60, 2);
    expect(r3.allowed).toBe(false);
    expect(r3.count).toBe(3);

    expect((await repo.checkLoginLock("login:user@example.com")).locked).toBe(false);
    for (let i = 0; i < 4; i++) {
      const attempt = await repo.recordLoginFailure("login:user@example.com");
      expect(attempt.lockedUntil).toBeNull();
    }
    const fifth = await repo.recordLoginFailure("login:user@example.com");
    expect(fifth.lockedUntil).toBeTruthy();
    const lock = await repo.checkLoginLock("login:user@example.com");
    expect(lock.locked).toBe(true);
    expect(lock.retryAfter).toBeGreaterThan(0);

    await repo.resetLoginFailures("login:user@example.com");
    expect((await repo.checkLoginLock("login:user@example.com")).locked).toBe(false);
  });

  it("consumes OAuth state atomically (single-use, provider-bound, TTL-bound)", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    await repo.createOAuthState({ stateHash: "h1", userId: "u1", provider: "claude", codeVerifierEncrypted: "enc", redirectUri: "https://x/cb", expiresAt: future });
    const consumed = await repo.consumeOAuthState("h1", "claude");
    expect(consumed.userId).toBe("u1");
    expect(consumed.codeVerifierEncrypted).toBe("enc");
    expect(await repo.consumeOAuthState("h1", "claude")).toBeNull(); // replay
    expect(await repo.consumeOAuthState("h1", "codex")).toBeNull();

    const past = new Date(Date.now() - 1000).toISOString();
    await repo.createOAuthState({ stateHash: "h2", userId: "u1", provider: "claude", codeVerifierEncrypted: "enc", redirectUri: "https://x/cb", expiresAt: past });
    expect(await repo.consumeOAuthState("h2", "claude")).toBeNull(); // expired

    await repo.createOAuthState({ stateHash: "h3", userId: "u1", provider: "claude", codeVerifierEncrypted: "enc", redirectUri: "https://x/cb", expiresAt: future });
    expect(await repo.cleanupOAuthStates()).toBe(1); // only h2 expired
  });

  it("provides lease locks for cross-instance coordination", async () => {
    expect(await repo.acquireLock("refresh:1", "owner-a", 30)).toBe(true);
    expect(await repo.acquireLock("refresh:1", "owner-b", 30)).toBe(false);
    expect(await repo.releaseLock("refresh:1", "owner-b")).toBe(false);
    expect(await repo.releaseLock("refresh:1", "owner-a")).toBe(true);
    expect(await repo.acquireLock("refresh:1", "owner-b", 30)).toBe(true);

    await repo.releaseLock("refresh:1", "owner-b");
    expect(await repo.acquireLock("expired:1", "owner-a", -5)).toBe(true);
    expect(await repo.acquireLock("expired:1", "owner-b", 30)).toBe(true); // steals expired lease

    const cleaned = await repo.cleanupExpiredCoordinationRows();
    expect(cleaned.locks).toBeGreaterThanOrEqual(0);
  });
});
