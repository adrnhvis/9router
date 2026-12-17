import { getDatabaseUrl } from "@/cloud/config.js";
import { healthCheck } from "@/cloud/db/client.js";
import { jsonResponse, errorResponse } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const configured = Boolean(getDatabaseUrl({ required: false }));
  let database = { ok: false, latencyMs: null };
  if (configured) {
    try {
      database = await healthCheck();
    } catch {
      database = { ok: false, latencyMs: null, error: "unreachable" };
    }
  }
  const ok = configured && database.ok;
  const payload = {
    service: "9router-cloud",
    ok,
    database: { configured, ok: Boolean(database.ok), latencyMs: database.latencyMs ?? null },
    features: {
      postgres: true,
      credentialEncryption: Boolean(process.env.CLOUD_ENCRYPTION_KEY),
      sessions: Boolean(process.env.CLOUD_JWT_SECRET || process.env.JWT_SECRET),
      bootstrap: Boolean(process.env.CLOUD_BOOTSTRAP_TOKEN),
      cron: Boolean(process.env.CLOUD_CRON_SECRET || process.env.CRON_SECRET),
    },
  };
  if (!ok) return errorResponse(503, "unhealthy", "Cloud database is not reachable or not configured");
  return jsonResponse(payload);
}
