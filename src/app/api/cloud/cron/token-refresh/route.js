import { requireCronSecret } from "@/cloud/auth/guards.js";
import { refreshDueConnections } from "@/cloud/oauth/tokenRefresh.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request) {
  try {
    ensureCloudConfigured();
    requireCronSecret(request);
    const summary = await refreshDueConnections({ limit: 50 });
    return jsonResponse({ ok: true, ...summary });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function GET(request) {
  return handle(request);
}

export async function POST(request) {
  return handle(request);
}
