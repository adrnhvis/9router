import { requireUser } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { getPublicOrigin, getOAuthStateTtlSeconds } from "@/cloud/config.js";
import { isSupportedOAuthProvider, startOAuth } from "@/cloud/oauth/providers.js";
import { saveOAuthState } from "@/cloud/oauth/state.js";
import { enforceBucket } from "@/cloud/coordination/rateLimiter.js";
import { logAudit } from "@/cloud/db/repositories.js";
import {
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const { provider } = await params;
    if (!isSupportedOAuthProvider(provider)) {
      return errorResponse(400, "unsupported_provider", `OAuth is not supported for "${provider}"`);
    }
    await enforceBucket(`oauth:start:${user.id}`, 20, 600);

    const origin = getPublicOrigin() || new URL(request.url).origin;
    const redirectUri = `${origin}/api/cloud/oauth/${encodeURIComponent(provider)}/callback`;
    const data = await startOAuth(provider, redirectUri);
    const saved = await saveOAuthState({
      state: data.state,
      userId: user.id,
      provider,
      codeVerifier: data.codeVerifier,
      redirectUri,
      ttlSeconds: getOAuthStateTtlSeconds(),
    });
    await logAudit({
      actorUserId: user.id,
      action: "oauth_started",
      targetType: "provider",
      targetId: null,
      ip: getClientIp(request),
      metadata: { provider },
    });
    return jsonResponse({
      authUrl: data.authUrl,
      redirectUri,
      expiresAt: saved.expiresAt,
    });
  } catch (error) {
    return handleCloudError(error);
  }
}
