import { requireUser } from "@/cloud/auth/guards.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    return jsonResponse({ user });
  } catch (error) {
    return handleCloudError(error);
  }
}
