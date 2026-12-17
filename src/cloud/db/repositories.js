// PostgreSQL repositories for the Cloud Edition.
//
// Design notes:
// - JSON payloads are stored as TEXT (portable across managed Postgres and the
//   in-memory test engine) and parsed at the repository boundary.
// - Provider credentials are encrypted at rest with AES-256-GCM (secretBox).
// - All list/read APIs for the dashboard return metadata only, never secrets.
// - Concurrent token refresh uses optimistic compare-and-swap on
//   credential_version; login lockout and rate limits are durable rows.

import crypto from "node:crypto";
import { query, withTransaction } from "../db/client.js";
import { encryptJson, decryptJson } from "../security/secretBox.js";
import { hashApiKey, generateApiKey } from "../security/apiKey.js";
import { hashPassword, verifyPassword } from "../security/password.js";

const nowIso = () => new Date().toISOString();

function parseJson(text, fallback) {
  if (text === null || text === undefined) return fallback;
  if (typeof text === "object") return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function toBool(value) {
  return value === true || value === 1 || value === "1";
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    isActive: toBool(row.is_active),
    sessionVersion: Number(row.session_version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapApiKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    prefix: row.prefix,
    last4: row.last4,
    isActive: toBool(row.is_active) && !row.revoked_at,
    expiresAt: row.expires_at,
    rateLimitPerMin: row.rate_limit_per_min === null ? null : Number(row.rate_limit_per_min),
    monthlyBudgetUsd: row.monthly_budget_usd === null ? null : Number(row.monthly_budget_usd),
    allowedModels: parseJson(row.allowed_models, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

function mapProvider(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    provider: row.provider,
    name: row.name,
    authType: row.auth_type,
    priority: Number(row.priority),
    isActive: toBool(row.is_active),
    baseUrl: row.base_url,
    credentialVersion: Number(row.credential_version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Settings / meta
// ---------------------------------------------------------------------------

export async function getSetting(key, fallback = null) {
  const res = await query(`SELECT value FROM cloud_settings WHERE key = $1`, [key]);
  if (!res.rows.length) return fallback;
  return parseJson(res.rows[0].value, fallback);
}

export async function setSetting(key, value) {
  await query(
    `INSERT INTO cloud_settings(key, value, updated_at) VALUES($1, $2, $3)
     ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [key, JSON.stringify(value), nowIso()]
  );
  return value;
}

export async function deleteSetting(key) {
  await query(`DELETE FROM cloud_settings WHERE key = $1`, [key]);
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export async function countUsers() {
  const res = await query(`SELECT COUNT(*)::int AS count FROM cloud_users`);
  return Number(res.rows[0]?.count || 0);
}

export async function createUser({ email, password, role = "user" }) {
  const id = crypto.randomUUID();
  const hash = await hashPassword(password);
  const ts = nowIso();
  const res = await query(
    `INSERT INTO cloud_users(id, email, password_hash, role, is_active, session_version, created_at, updated_at)
     VALUES($1, $2, $3, $4, 1, 1, $5, $5) RETURNING *`,
    [id, String(email).trim().toLowerCase(), hash, role, ts]
  );
  return mapUser(res.rows[0]);
}

export async function getUserByEmail(email) {
  const res = await query(`SELECT * FROM cloud_users WHERE email = $1`, [
    String(email).trim().toLowerCase(),
  ]);
  return mapUser(res.rows[0]);
}

export async function getUserById(id) {
  const res = await query(`SELECT * FROM cloud_users WHERE id = $1`, [id]);
  return mapUser(res.rows[0]);
}

export async function verifyUserPassword(email, password) {
  const res = await query(`SELECT * FROM cloud_users WHERE email = $1`, [
    String(email).trim().toLowerCase(),
  ]);
  const row = res.rows[0];
  if (!row || !toBool(row.is_active)) return null;
  const ok = await verifyPassword(password, row.password_hash);
  return ok ? mapUser(row) : null;
}

export async function updateUserPassword(userId, newPassword) {
  const hash = await hashPassword(newPassword);
  const res = await query(
    `UPDATE cloud_users SET password_hash = $2, session_version = session_version + 1, updated_at = $3
     WHERE id = $1 RETURNING *`,
    [userId, hash, nowIso()]
  );
  return mapUser(res.rows[0]);
}

export async function setUserActive(userId, isActive) {
  const res = await query(
    `UPDATE cloud_users SET is_active = $2, session_version = session_version + 1, updated_at = $3
     WHERE id = $1 RETURNING *`,
    [userId, isActive ? 1 : 0, nowIso()]
  );
  return mapUser(res.rows[0]);
}

export async function listUsers() {
  const res = await query(`SELECT * FROM cloud_users ORDER BY created_at ASC`);
  return res.rows.map(mapUser);
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

export async function createApiKeyRecord({
  userId,
  name,
  expiresAt = null,
  rateLimitPerMin = null,
  monthlyBudgetUsd = null,
  allowedModels = [],
}) {
  const generated = generateApiKey();
  const id = crypto.randomUUID();
  const ts = nowIso();
  await query(
    `INSERT INTO cloud_api_keys(
       id, user_id, name, prefix, last4, key_hash, is_active, expires_at,
       rate_limit_per_min, monthly_budget_usd, allowed_models, created_at, updated_at
     ) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$11)`,
    [
      id,
      userId,
      name,
      generated.prefix,
      generated.last4,
      generated.hash,
      expiresAt,
      rateLimitPerMin,
      monthlyBudgetUsd,
      JSON.stringify(Array.isArray(allowedModels) ? allowedModels : []),
      ts,
    ]
  );
  return {
    id,
    userId,
    name,
    key: generated.key, // returned exactly once
    prefix: generated.prefix,
    last4: generated.last4,
    isActive: true,
    expiresAt,
    rateLimitPerMin,
    monthlyBudgetUsd,
    allowedModels,
    createdAt: ts,
    updatedAt: ts,
  };
}

export async function listApiKeys(userId = null) {
  const res = userId
    ? await query(`SELECT * FROM cloud_api_keys WHERE user_id = $1 ORDER BY created_at ASC`, [userId])
    : await query(`SELECT * FROM cloud_api_keys ORDER BY created_at ASC`);
  return res.rows.map(mapApiKey);
}

export async function getApiKeyById(id, userId = null) {
  const res = userId
    ? await query(`SELECT * FROM cloud_api_keys WHERE id = $1 AND user_id = $2`, [id, userId])
    : await query(`SELECT * FROM cloud_api_keys WHERE id = $1`, [id]);
  return mapApiKey(res.rows[0]);
}

export async function getApiKeyByRawKey(rawKey) {
  const hash = hashApiKey(rawKey);
  const res = await query(`SELECT * FROM cloud_api_keys WHERE key_hash = $1`, [hash]);
  return mapApiKey(res.rows[0]);
}

export async function touchApiKey(id) {
  await query(`UPDATE cloud_api_keys SET last_used_at = $2 WHERE id = $1`, [id, nowIso()]);
}

export async function revokeApiKey(id, userId = null) {
  const ts = nowIso();
  const res = userId
    ? await query(
        `UPDATE cloud_api_keys SET is_active = 0, revoked_at = $3, updated_at = $3
         WHERE id = $1 AND user_id = $2 RETURNING *`,
        [id, userId, ts]
      )
    : await query(
        `UPDATE cloud_api_keys SET is_active = 0, revoked_at = $2, updated_at = $2
         WHERE id = $1 RETURNING *`,
        [id, ts]
      );
  return mapApiKey(res.rows[0]);
}

export async function updateApiKey(id, patch, userId = null) {
  const current = await getApiKeyById(id, userId);
  if (!current) return null;
  const next = { ...current, ...patch };
  const ts = nowIso();
  const params = [
    next.name ?? current.name,
    next.expiresAt ?? null,
    next.rateLimitPerMin ?? null,
    next.monthlyBudgetUsd ?? null,
    JSON.stringify(next.allowedModels ?? []),
    ts,
    id,
  ];
  let sql = `UPDATE cloud_api_keys SET name=$1, expires_at=$2, rate_limit_per_min=$3,
             monthly_budget_usd=$4, allowed_models=$5, updated_at=$6 WHERE id=$7`;
  if (userId) {
    sql += ` AND user_id=$8`;
    params.push(userId);
  }
  sql += ` RETURNING *`;
  const res = await query(sql, params);
  return mapApiKey(res.rows[0]);
}

// ---------------------------------------------------------------------------
// Provider connections (credentials encrypted at rest)
// ---------------------------------------------------------------------------

const providerAad = (id) => `providerConnection:${id}`;

export async function createProvider({
  provider,
  name = null,
  authType = "apikey",
  priority = 1,
  isActive = true,
  baseUrl = null,
  credentials = {},
  ownerUserId = null,
}) {
  const id = crypto.randomUUID();
  const ts = nowIso();
  const encrypted = encryptJson(credentials || {}, providerAad(id));
  const res = await query(
    `INSERT INTO cloud_providers(
       id, owner_user_id, provider, name, auth_type, priority, is_active,
       base_url, encrypted_credentials, credential_version, created_at, updated_at
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$10) RETURNING *`,
    [id, ownerUserId, provider, name, authType, priority, isActive ? 1 : 0, baseUrl, encrypted, ts]
  );
  return mapProvider(res.rows[0]);
}

export async function listProviders({ activeOnly = false } = {}) {
  const res = activeOnly
    ? await query(`SELECT * FROM cloud_providers WHERE is_active = 1 ORDER BY provider, priority, created_at`)
    : await query(`SELECT * FROM cloud_providers ORDER BY provider, priority, created_at`);
  return res.rows.map(mapProvider);
}

export async function getProvider(id) {
  const res = await query(`SELECT * FROM cloud_providers WHERE id = $1`, [id]);
  return mapProvider(res.rows[0]);
}

export async function getProviderCredentials(id) {
  const res = await query(`SELECT * FROM cloud_providers WHERE id = $1`, [id]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...mapProvider(row),
    credentials: decryptJson(row.encrypted_credentials, providerAad(id)),
  };
}

export async function getProviderCredentialsByProvider(provider, { activeOnly = true } = {}) {
  const res = activeOnly
    ? await query(
        `SELECT * FROM cloud_providers WHERE provider = $1 AND is_active = 1 ORDER BY priority, created_at`,
        [provider]
      )
    : await query(`SELECT * FROM cloud_providers WHERE provider = $1 ORDER BY priority, created_at`, [provider]);
  return res.rows.map((row) => ({
    ...mapProvider(row),
    credentials: decryptJson(row.encrypted_credentials, providerAad(row.id)),
  }));
}

export async function listProviderCredentials() {
  const res = await query(`SELECT * FROM cloud_providers ORDER BY provider, priority, created_at`);
  return res.rows.map((row) => ({
    ...mapProvider(row),
    credentials: decryptJson(row.encrypted_credentials, providerAad(row.id)),
  }));
}

export async function updateProvider(id, patch) {
  const current = await getProviderCredentials(id);
  if (!current) return null;
  const meta = {
    name: patch.name ?? current.name,
    authType: patch.authType ?? current.authType,
    priority: patch.priority ?? current.priority,
    isActive: patch.isActive ?? current.isActive,
    baseUrl: patch.baseUrl ?? current.baseUrl,
  };
  let encrypted = null;
  if (patch.credentials) {
    encrypted = encryptJson(patch.credentials, providerAad(id));
  }
  const ts = nowIso();
  if (encrypted) {
    const res = await query(
      `UPDATE cloud_providers SET name=$2, auth_type=$3, priority=$4, is_active=$5, base_url=$6,
         encrypted_credentials=$7, credential_version=credential_version+1, updated_at=$8
       WHERE id=$1 RETURNING *`,
      [id, meta.name, meta.authType, meta.priority, meta.isActive ? 1 : 0, meta.baseUrl, encrypted, ts]
    );
    return mapProvider(res.rows[0]);
  }
  const res = await query(
    `UPDATE cloud_providers SET name=$2, auth_type=$3, priority=$4, is_active=$5, base_url=$6, updated_at=$7
     WHERE id=$1 RETURNING *`,
    [id, meta.name, meta.authType, meta.priority, meta.isActive ? 1 : 0, meta.baseUrl, ts]
  );
  return mapProvider(res.rows[0]);
}

// Compare-and-swap token update used by the refresh singleflight. Returns false
// when another instance already rotated the credentials (caller should re-read).
export async function updateProviderCredentialsCas(id, expectedVersion, credentialsPatch) {
  const current = await getProviderCredentials(id);
  if (!current) return { updated: false, reason: "not_found" };
  if (current.credentialVersion !== expectedVersion) {
    return { updated: false, reason: "version_conflict", current };
  }
  const merged = { ...current.credentials, ...credentialsPatch };
  const encrypted = encryptJson(merged, providerAad(id));
  const res = await query(
    `UPDATE cloud_providers SET encrypted_credentials=$2, credential_version=credential_version+1, updated_at=$3
     WHERE id=$1 AND credential_version=$4 RETURNING *`,
    [id, encrypted, nowIso(), expectedVersion]
  );
  if (!res.rows.length) return { updated: false, reason: "version_conflict" };
  return { updated: true, provider: mapProvider(res.rows[0]), credentials: merged };
}

export async function deleteProvider(id) {
  const res = await query(`DELETE FROM cloud_providers WHERE id = $1`, [id]);
  return (res.rowCount || 0) > 0;
}

// ---------------------------------------------------------------------------
// Model aliases & combos
// ---------------------------------------------------------------------------

export async function listAliases() {
  const res = await query(`SELECT * FROM cloud_model_aliases ORDER BY alias`);
  return res.rows.map((r) => ({ alias: r.alias, target: r.target }));
}

export async function upsertAlias(alias, target) {
  const ts = nowIso();
  await query(
    `INSERT INTO cloud_model_aliases(alias, target, created_at, updated_at) VALUES($1,$2,$3,$3)
     ON CONFLICT(alias) DO UPDATE SET target=EXCLUDED.target, updated_at=EXCLUDED.updated_at`,
    [alias, target, ts]
  );
  return { alias, target };
}

export async function deleteAlias(alias) {
  const res = await query(`DELETE FROM cloud_model_aliases WHERE alias = $1`, [alias]);
  return (res.rowCount || 0) > 0;
}

export async function listCombos() {
  const res = await query(`SELECT * FROM cloud_combos ORDER BY name`);
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    models: parseJson(r.models, []),
  }));
}

export async function createCombo(name, models) {
  const id = crypto.randomUUID();
  const ts = nowIso();
  const res = await query(
    `INSERT INTO cloud_combos(id, name, models, created_at, updated_at) VALUES($1,$2,$3,$4,$4) RETURNING *`,
    [id, name, JSON.stringify(models), ts]
  );
  return { id, name, models };
}

export async function deleteCombo(id) {
  const res = await query(`DELETE FROM cloud_combos WHERE id = $1`, [id]);
  return (res.rowCount || 0) > 0;
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export async function insertUsage(entry) {
  const res = await query(
    `INSERT INTO cloud_usage(
       ts, user_id, api_key_id, provider, model, connection_id, endpoint,
       prompt_tokens, completion_tokens, cost, status, latency_ms, request_id, error_code
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [
      entry.ts || nowIso(),
      entry.userId || null,
      entry.apiKeyId || null,
      entry.provider || null,
      entry.model || null,
      entry.connectionId || null,
      entry.endpoint || null,
      entry.promptTokens || 0,
      entry.completionTokens || 0,
      entry.cost || 0,
      entry.status || "success",
      entry.latencyMs || null,
      entry.requestId || null,
      entry.errorCode || null,
    ]
  );
  return res.rows[0]?.id;
}

export async function getUsageForKeySince(apiKeyId, sinceIso) {
  const res = await query(
    `SELECT COALESCE(SUM(cost),0) AS cost,
            COALESCE(SUM(prompt_tokens + completion_tokens),0) AS tokens
     FROM cloud_usage WHERE api_key_id = $1 AND ts >= $2`,
    [apiKeyId, sinceIso]
  );
  const row = res.rows[0] || {};
  return { cost: Number(row.cost || 0), tokens: Number(row.tokens || 0) };
}

export async function listUsage({ userId = null, apiKeyId = null, limit = 100, since = null } = {}) {
  const where = [];
  const params = [];
  if (userId) { params.push(userId); where.push(`user_id = $${params.length}`); }
  if (apiKeyId) { params.push(apiKeyId); where.push(`api_key_id = $${params.length}`); }
  if (since) { params.push(since); where.push(`ts >= $${params.length}`); }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 1000));
  const sql = `SELECT * FROM cloud_usage${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
               ORDER BY ts DESC LIMIT $${params.length}`;
  const res = await query(sql, params);
  return res.rows.map((r) => ({
    id: r.id,
    ts: r.ts,
    userId: r.user_id,
    apiKeyId: r.api_key_id,
    provider: r.provider,
    model: r.model,
    endpoint: r.endpoint,
    promptTokens: Number(r.prompt_tokens),
    completionTokens: Number(r.completion_tokens),
    cost: Number(r.cost),
    status: r.status,
    latencyMs: r.latency_ms,
  }));
}

export async function summarizeUsage({ userId = null, since = null } = {}) {
  const where = [];
  const params = [];
  if (userId) { params.push(userId); where.push(`user_id = $${params.length}`); }
  if (since) { params.push(since); where.push(`ts >= $${params.length}`); }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const totals = await query(
    `SELECT COUNT(*)::int AS requests,
            COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens),0) AS completion_tokens,
            COALESCE(SUM(cost),0) AS cost
     FROM cloud_usage${clause}`,
    params
  );
  const byProvider = await query(
    `SELECT provider, COUNT(*)::int AS requests, COALESCE(SUM(cost),0) AS cost
     FROM cloud_usage${clause} GROUP BY provider ORDER BY requests DESC`,
    params
  );
  const row = totals.rows[0] || {};
  return {
    requests: Number(row.requests || 0),
    promptTokens: Number(row.prompt_tokens || 0),
    completionTokens: Number(row.completion_tokens || 0),
    cost: Number(row.cost || 0),
    byProvider: byProvider.rows.map((r) => ({
      provider: r.provider,
      requests: Number(r.requests),
      cost: Number(r.cost),
    })),
  };
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export async function logAudit({
  actorUserId = null,
  actorApiKeyId = null,
  action,
  targetType = null,
  targetId = null,
  ip = null,
  metadata = null,
}) {
  await query(
    `INSERT INTO cloud_audit_log(ts, actor_user_id, actor_api_key_id, action, target_type, target_id, ip, metadata)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      nowIso(),
      actorUserId,
      actorApiKeyId,
      action,
      targetType,
      targetId,
      ip,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
}

export async function listAudit({ limit = 100 } = {}) {
  const res = await query(
    `SELECT * FROM cloud_audit_log ORDER BY ts DESC LIMIT $1`,
    [Math.min(Math.max(Number(limit) || 100, 1), 1000)]
  );
  return res.rows.map((r) => ({
    id: r.id,
    ts: r.ts,
    actorUserId: r.actor_user_id,
    actorApiKeyId: r.actor_api_key_id,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    ip: r.ip,
    metadata: parseJson(r.metadata, null),
  }));
}

// ---------------------------------------------------------------------------
// OAuth state (durable, one-time, TTL)
// ---------------------------------------------------------------------------

export async function createOAuthState({
  stateHash,
  userId,
  provider,
  codeVerifierEncrypted,
  redirectUri,
  expiresAt,
}) {
  await query(
    `INSERT INTO cloud_oauth_states(state_hash, user_id, provider, code_verifier_encrypted, redirect_uri, expires_at, created_at)
     VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [stateHash, userId, provider, codeVerifierEncrypted, redirectUri, expiresAt, nowIso()]
  );
}

// Atomic single-use consumption. Returns null for unknown, expired or reused state.
export async function consumeOAuthState(stateHash, provider) {
  const res = await query(
    `UPDATE cloud_oauth_states SET consumed_at = $3
     WHERE state_hash = $1 AND provider = $2 AND consumed_at IS NULL AND expires_at > $3
     RETURNING *`,
    [stateHash, provider, nowIso()]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    stateHash: row.state_hash,
    userId: row.user_id,
    provider: row.provider,
    codeVerifierEncrypted: row.code_verifier_encrypted,
    redirectUri: row.redirect_uri,
    expiresAt: row.expires_at,
  };
}

export async function cleanupOAuthStates() {
  const res = await query(`DELETE FROM cloud_oauth_states WHERE expires_at < $1`, [nowIso()]);
  return res.rowCount || 0;
}

// ---------------------------------------------------------------------------
// Distributed rate limiting / login lockout / locks
// ---------------------------------------------------------------------------

export async function incrementRateLimit(bucket, windowSeconds, limit) {
  const now = new Date();
  const windowMs = windowSeconds * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const expiresAt = new Date(windowStart.getTime() + windowMs * 2);
  const res = await query(
    `INSERT INTO cloud_rate_limits(bucket, window_start, count, expires_at)
     VALUES($1,$2,1,$3)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN cloud_rate_limits.window_start = EXCLUDED.window_start
                    THEN cloud_rate_limits.count + 1 ELSE 1 END,
       window_start = EXCLUDED.window_start,
       expires_at = EXCLUDED.expires_at
     RETURNING count, window_start, expires_at`,
    [bucket, windowStart.toISOString(), expiresAt.toISOString()]
  );
  const row = res.rows[0];
  const count = Number(row.count);
  return {
    allowed: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt: new Date(row.expires_at).getTime(),
  };
}

const LOCK_STEPS_MS = [30_000, 120_000, 600_000, 1_800_000];
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 60 * 60 * 1000;

export async function checkLoginLock(bucket) {
  const res = await query(`SELECT * FROM cloud_login_attempts WHERE bucket = $1`, [bucket]);
  const row = res.rows[0];
  if (!row || !row.lock_until) return { locked: false };
  const until = new Date(row.lock_until).getTime();
  if (until <= Date.now()) return { locked: false };
  return { locked: true, retryAfter: Math.ceil((until - Date.now()) / 1000) };
}

export async function recordLoginFailure(bucket) {
  return withTransaction(async (tx) => {
    const sel = await tx.query(`SELECT * FROM cloud_login_attempts WHERE bucket = $1 FOR UPDATE`, [bucket]);
    const row = sel.rows[0];
    const now = Date.now();
    let fails = 0;
    let lockLevel = 0;
    let lockUntil = null;

    if (row) {
      const lastFail = row.last_fail_at ? new Date(row.last_fail_at).getTime() : 0;
      const existingLock = row.lock_until ? new Date(row.lock_until).getTime() : 0;
      if (now - lastFail > FAIL_WINDOW_MS && existingLock <= now) {
        fails = 0;
        lockLevel = 0;
      } else {
        fails = Number(row.fails) || 0;
        lockLevel = Number(row.lock_level) || 0;
        lockUntil = row.lock_until;
      }
    }

    fails += 1;
    if (fails >= MAX_FAILS) {
      const step = LOCK_STEPS_MS[Math.min(lockLevel, LOCK_STEPS_MS.length - 1)];
      lockUntil = new Date(now + step).toISOString();
      lockLevel += 1;
      fails = 0;
    }
    const ts = new Date(now).toISOString();
    if (row) {
      await tx.query(
        `UPDATE cloud_login_attempts SET fails=$2, lock_until=$3, lock_level=$4, last_fail_at=$5 WHERE bucket=$1`,
        [bucket, fails, lockUntil, lockLevel, ts]
      );
    } else {
      await tx.query(
        `INSERT INTO cloud_login_attempts(bucket, fails, lock_until, lock_level, last_fail_at)
         VALUES($1,$2,$3,$4,$5)`,
        [bucket, fails, lockUntil, lockLevel, ts]
      );
    }
    return {
      remainingBeforeLock: Math.max(0, MAX_FAILS - fails),
      lockedUntil: lockUntil,
    };
  });
}

export async function resetLoginFailures(bucket) {
  await query(`DELETE FROM cloud_login_attempts WHERE bucket = $1`, [bucket]);
}

// Lease lock used for token refresh singleflight. Portable across Postgres
// providers (no advisory-lock dependency).
export async function acquireLock(name, owner, ttlSeconds) {
  const now = new Date();
  const nowIsoStr = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  // Steal an expired lease atomically...
  const stolen = await query(
    `UPDATE cloud_locks SET owner = $2, expires_at = $3, acquired_at = $4
     WHERE name = $1 AND expires_at < $4 RETURNING name`,
    [name, owner, expiresAt, nowIsoStr]
  );
  if (stolen.rows.length) return true;
  // ...otherwise only insert if no row exists. A concurrent insert surfaces as a
  // unique violation and is treated as contention.
  const existing = await query(`SELECT name FROM cloud_locks WHERE name = $1`, [name]);
  if (existing.rows.length) return false;
  try {
    const inserted = await query(
      `INSERT INTO cloud_locks(name, owner, expires_at, acquired_at) VALUES($1,$2,$3,$4) RETURNING name`,
      [name, owner, expiresAt, nowIsoStr]
    );
    return inserted.rows.length > 0;
  } catch (error) {
    if (error?.code === "23505" || /duplicate key|unique/i.test(error?.message || "")) return false;
    throw error;
  }
}

export async function releaseLock(name, owner) {
  const res = await query(`DELETE FROM cloud_locks WHERE name = $1 AND owner = $2`, [name, owner]);
  return (res.rowCount || 0) > 0;
}

export async function cleanupExpiredLoginAttempts() {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const now = nowIso();
  const res = await query(
    `DELETE FROM cloud_login_attempts
     WHERE (lock_until IS NULL OR lock_until < $2) AND (last_fail_at IS NULL OR last_fail_at < $1)`,
    [cutoff, now]
  );
  return res.rowCount || 0;
}

export async function cleanupExpiredCoordinationRows() {
  const ts = nowIso();
  const locks = await query(`DELETE FROM cloud_locks WHERE expires_at < $1`, [ts]);
  const limits = await query(`DELETE FROM cloud_rate_limits WHERE expires_at < $1`, [ts]);
  return { locks: locks.rowCount || 0, rateLimits: limits.rowCount || 0 };
}

// Exported for unit tests.
export const __testing = { LOCK_STEPS_MS, MAX_FAILS, FAIL_WINDOW_MS, providerAad };
