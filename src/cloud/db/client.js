// PostgreSQL access for the Cloud Edition.
// A single pooled client is cached on globalThis so Next.js dev HMR and
// serverless warm invocations reuse connections instead of creating a pool
// per request.

import pg from "pg";
import { getDatabaseUrl } from "../config.js";

const GLOBAL_KEY = "__9routerCloudPool";

function sslOption() {
  const raw = process.env.CLOUD_DATABASE_SSL;
  if (raw === "true") return { rejectUnauthorized: false };
  if (raw === "false") return false;
  return undefined;
}

export function createPool(connectionString = getDatabaseUrl()) {
  if (!connectionString) throw new Error("Database URL is not configured");
  return new pg.Pool({
    connectionString,
    max: Number(process.env.CLOUD_DB_POOL_MAX || 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: sslOption(),
  });
}

export function getPool() {
  if (!globalThis[GLOBAL_KEY]) {
    globalThis[GLOBAL_KEY] = createPool();
  }
  return globalThis[GLOBAL_KEY];
}

// Test hook: swap the pool (e.g. pg-mem). Pass null to reset.
export function setPoolForTests(pool) {
  if (pool === null) {
    delete globalThis[GLOBAL_KEY];
  } else {
    globalThis[GLOBAL_KEY] = pool;
  }
}

export async function query(text, params = []) {
  const pool = getPool();
  return pool.query(text, params);
}

export async function withTransaction(fn) {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx = {
      query: (text, params = []) => client.query(text, params),
    };
    const result = await fn(tx);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure; original error wins
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function healthCheck() {
  const started = Date.now();
  const res = await query("SELECT 1 AS ok");
  return {
    ok: res.rows?.[0]?.ok === 1 || res.rows?.[0]?.ok === "1",
    latencyMs: Date.now() - started,
  };
}

export async function closePool() {
  const pool = globalThis[GLOBAL_KEY];
  if (!pool) return;
  delete globalThis[GLOBAL_KEY];
  try {
    await pool.end?.();
  } catch {
    // pool may already be closed
  }
}
