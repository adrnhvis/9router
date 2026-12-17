import { requireUser } from "@/cloud/auth/guards.js";
import { listUsage, summarizeUsage } from "@/cloud/db/repositories.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const url = new URL(request.url);
    const all = url.searchParams.get("all") === "true" && user.role === "admin";
    const userId = all ? null : user.id;
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
    let since = null;
    const sinceParam = url.searchParams.get("since");
    if (sinceParam) {
      const ts = new Date(sinceParam).getTime();
      if (Number.isFinite(ts)) since = new Date(ts).toISOString();
    }
    const [summary, entries] = await Promise.all([
      summarizeUsage({ userId, since }),
      listUsage({ userId, limit, since }),
    ]);
    return jsonResponse({ summary, entries });
  } catch (error) {
    return handleCloudError(error);
  }
}
