// Ordered, versioned SQL migrations for the Cloud Edition.
// Each migration has an `up` and a `down` (rollback). The runner records
// applied versions in cloud_schema_migrations. On PostgreSQL the whole run is
// pinned to one pooled client so BEGIN/COMMIT and every statement share the
// same session. Run migrations from a single deploy step; concurrent runners
// serialize on the version primary key (the losing transaction rolls back).

export const MIGRATIONS = [
  {
    version: 1,
    name: "001_initial_cloud_schema",
    up: [
      `CREATE TABLE IF NOT EXISTS cloud_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        is_active INTEGER NOT NULL DEFAULT 1,
        session_version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES cloud_users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL,
        last4 TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        is_active INTEGER NOT NULL DEFAULT 1,
        expires_at TIMESTAMPTZ,
        rate_limit_per_min INTEGER,
        monthly_budget_usd DOUBLE PRECISION,
        allowed_models TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_api_keys_user ON cloud_api_keys(user_id)`,
      `CREATE TABLE IF NOT EXISTS cloud_providers (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT REFERENCES cloud_users(id) ON DELETE SET NULL,
        provider TEXT NOT NULL,
        name TEXT,
        auth_type TEXT NOT NULL DEFAULT 'apikey',
        priority INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        base_url TEXT,
        encrypted_credentials TEXT,
        credential_version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_providers_provider ON cloud_providers(provider, is_active, priority)`,
      `CREATE TABLE IF NOT EXISTS cloud_model_aliases (
        alias TEXT PRIMARY KEY,
        target TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_combos (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        models TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_usage (
        id SERIAL PRIMARY KEY,
        ts TIMESTAMPTZ NOT NULL,
        user_id TEXT,
        api_key_id TEXT,
        provider TEXT,
        model TEXT,
        connection_id TEXT,
        endpoint TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        cost DOUBLE PRECISION NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'success',
        latency_ms INTEGER,
        request_id TEXT,
        error_code TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_usage_ts ON cloud_usage(ts)`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_usage_key_ts ON cloud_usage(api_key_id, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_usage_user_ts ON cloud_usage(user_id, ts)`,
      `CREATE TABLE IF NOT EXISTS cloud_audit_log (
        id SERIAL PRIMARY KEY,
        ts TIMESTAMPTZ NOT NULL,
        actor_user_id TEXT,
        actor_api_key_id TEXT,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        ip TEXT,
        metadata TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_audit_ts ON cloud_audit_log(ts)`,
      `CREATE TABLE IF NOT EXISTS cloud_oauth_states (
        state_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        code_verifier_encrypted TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cloud_oauth_states_exp ON cloud_oauth_states(expires_at)`,
      `CREATE TABLE IF NOT EXISTS cloud_rate_limits (
        bucket TEXT PRIMARY KEY,
        window_start TIMESTAMPTZ NOT NULL,
        count INTEGER NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_login_attempts (
        bucket TEXT PRIMARY KEY,
        fails INTEGER NOT NULL DEFAULT 0,
        lock_until TIMESTAMPTZ,
        lock_level INTEGER NOT NULL DEFAULT 0,
        last_fail_at TIMESTAMPTZ
      )`,
      `CREATE TABLE IF NOT EXISTS cloud_locks (
        name TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        acquired_at TIMESTAMPTZ NOT NULL
      )`,
    ],
    down: [
      `DROP TABLE IF EXISTS cloud_locks`,
      `DROP TABLE IF EXISTS cloud_login_attempts`,
      `DROP TABLE IF EXISTS cloud_rate_limits`,
      `DROP TABLE IF EXISTS cloud_oauth_states`,
      `DROP TABLE IF EXISTS cloud_audit_log`,
      `DROP TABLE IF EXISTS cloud_usage`,
      `DROP TABLE IF EXISTS cloud_combos`,
      `DROP TABLE IF EXISTS cloud_model_aliases`,
      `DROP TABLE IF EXISTS cloud_providers`,
      `DROP TABLE IF EXISTS cloud_api_keys`,
      `DROP TABLE IF EXISTS cloud_users`,
      `DROP TABLE IF EXISTS cloud_settings`,
    ],
  },
];

async function ensureMigrationTable(db) {
  // Probe information_schema rather than issuing CREATE TABLE IF NOT EXISTS on
  // every run: the latter is a no-op on real PostgreSQL but triggers a planner
  // quirk in the pg-mem test engine when the table already exists.
  const existing = await db.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = $1`,
    ["cloud_schema_migrations"]
  );
  if (existing.rows.length) return;
  await db.query(`CREATE TABLE cloud_schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL
  )`);
}

export async function getAppliedVersions(db) {
  const target = makeDb(db);
  await ensureMigrationTable(target);
  const res = await target.query(`SELECT version, name, applied_at FROM cloud_schema_migrations ORDER BY version`);
  return res.rows;
}

function makeDb(executor) {
  if (executor && typeof executor.query === "function") return executor;
  // Lazy import to avoid loading pg at module-evaluation time in tests.
  return {
    query: async (text, params = []) => {
      const { query } = await import("./client.js");
      return query(text, params);
    },
  };
}

async function withMigrationDb(db, fn) {
  if (db) return fn(makeDb(db));
  const { getPool } = await import("./client.js");
  const pool = getPool();
  if (typeof pool.connect !== "function") return fn(makeDb(pool));
  // Pin all queries (including BEGIN/COMMIT) to one connection: pool.query()
  // checks out a client per call and would not keep a transaction together.
  const client = await pool.connect();
  try {
    return await fn({ query: (text, params = []) => client.query(text, params) });
  } finally {
    client.release();
  }
}

async function runMigrationsWith(target, to, dryRun) {
  await ensureMigrationTable(target);
  const applied = await getAppliedVersions(target);
  const appliedVersions = new Set(applied.map((r) => Number(r.version)));
  const pending = MIGRATIONS.filter(
    (m) => !appliedVersions.has(m.version) && (to === null || m.version <= to)
  );
  if (dryRun) {
    return { applied: [], pending: pending.map((m) => ({ version: m.version, name: m.name })) };
  }
  const newlyApplied = [];
  for (const migration of pending) {
    await target.query("BEGIN");
    try {
      // Re-check inside the transaction in case another runner got here first.
      const already = await target.query(
        `SELECT version FROM cloud_schema_migrations WHERE version = $1`,
        [migration.version]
      );
      if (already.rows.length) {
        await target.query("COMMIT");
        continue;
      }
      for (const stmt of migration.up) {
        await target.query(stmt);
      }
      await target.query(
        `INSERT INTO cloud_schema_migrations(version, name, applied_at) VALUES($1, $2, $3)`,
        [migration.version, migration.name, new Date().toISOString()]
      );
      await target.query("COMMIT");
      newlyApplied.push({ version: migration.version, name: migration.name });
    } catch (error) {
      try { await target.query("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
  }
  return { applied: newlyApplied, pending: [] };
}

export async function runMigrations({ db = undefined, to = null, dryRun = false } = {}) {
  return withMigrationDb(db, (target) => runMigrationsWith(target, to, dryRun));
}

async function rollbackLastWith(target) {
  await ensureMigrationTable(target);
  const applied = await getAppliedVersions(target);
  if (!applied.length) return { rolledBack: null };
  const last = applied[applied.length - 1];
  const migration = MIGRATIONS.find((m) => m.version === Number(last.version));
  if (!migration) throw new Error(`Migration ${last.version} not found in code`);
  await target.query("BEGIN");
  try {
    for (const stmt of migration.down) {
      await target.query(stmt);
    }
    await target.query(`DELETE FROM cloud_schema_migrations WHERE version = $1`, [migration.version]);
    await target.query("COMMIT");
  } catch (error) {
    try { await target.query("ROLLBACK"); } catch { /* ignore */ }
    throw error;
  }
  return { rolledBack: { version: migration.version, name: migration.name } };
}

export async function rollbackLastMigration({ db = undefined } = {}) {
  return withMigrationDb(db, (target) => rollbackLastWith(target));
}
