import { newDb } from "pg-mem";
import { setPoolForTests } from "@/cloud/db/client.js";
import { runMigrations } from "@/cloud/db/migrations.js";

export function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const { Pool } = db.adapters.createPg();
  return new Pool();
}

export async function setupCloudDb({ migrate = true } = {}) {
  process.env.CLOUD_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.CLOUD_JWT_SECRET = "test-jwt-secret-".padEnd(64, "x");
  process.env.CLOUD_BOOTSTRAP_TOKEN = "test-bootstrap-token-1234567890";
  process.env.CLOUD_CRON_SECRET = "test-cron-secret-1234567890abcd";
  process.env.CLOUD_DATABASE_URL = "postgres://user:pass@localhost:5432/cloud_test";
  const pool = createPgMemPool();
  setPoolForTests(pool);
  if (migrate) await runMigrations();
  return pool;
}

export function teardownCloudDb() {
  setPoolForTests(null);
}

export function makeRequest(url, { method = "GET", headers = {}, body, signal } = {}) {
  const init = { method, headers: { ...headers } };
  if (signal) init.signal = signal;
  if (body !== undefined) {
    if (typeof body === "string") init.body = body;
    else {
      init.body = JSON.stringify(body);
      if (!init.headers["content-type"]) init.headers["content-type"] = "application/json";
    }
  }
  return new Request(url, init);
}

export async function readJson(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export function cookieFrom(response) {
  const header = response.headers.get("set-cookie");
  if (!header) return "";
  return header.split(";")[0];
}
