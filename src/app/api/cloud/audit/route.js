import { requireAdmin } from "@/cloud/auth/guards.js";
import { listAudit } from "@/cloud/db/repositories.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    await requireAdmin(request);
    const url = new URL(request.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
    return jsonResponse({ entries: await listAudit({ limit }) });
  } catch (error) {
    return handleCloudError(error);
  }
}
