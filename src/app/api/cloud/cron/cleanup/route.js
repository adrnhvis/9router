import { requireCronSecret } from "@/cloud/auth/guards.js";
import {
  cleanupOAuthStates,
  cleanupExpiredCoordinationRows,
  cleanupExpiredLoginAttempts,
} from "@/cloud/db/repositories.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request) {
  try {
    ensureCloudConfigured();
    requireCronSecret(request);
    const [oauthStates, coordination, loginAttempts] = await Promise.all([
      cleanupOAuthStates(),
      cleanupExpiredCoordinationRows(),
      cleanupExpiredLoginAttempts(),
    ]);
    return jsonResponse({ ok: true, oauthStates, coordination, loginAttempts });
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
