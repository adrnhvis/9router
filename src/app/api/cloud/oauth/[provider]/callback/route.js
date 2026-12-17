import { getClientIp } from "@/cloud/auth/session.js";
import { isSupportedOAuthProvider, completeOAuth } from "@/cloud/oauth/providers.js";
import { takeOAuthState } from "@/cloud/oauth/state.js";
import { enforceBucket } from "@/cloud/coordination/rateLimiter.js";
import { createProvider, logAudit } from "@/cloud/db/repositories.js";
import { ensureCloudConfigured } from "@/cloud/http.js";
import { redactString } from "@/cloud/security/redact.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function htmlPage(title, message, status) {
  const safeTitle = String(title).replace(/[<>&]/g, "");
  const safeMessage = String(message).replace(/[<>&]/g, "");
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title></head>` +
      `<body style="font-family:system-ui;padding:2rem"><h1>${safeTitle}</h1><p>${safeMessage}</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

function wantsHtml(request) {
  return (request.headers.get("accept") || "").includes("text/html");
}

export async function GET(request, { params }) {
  const { provider } = await params;
  const respond = (status, payload, htmlTitle, htmlMessage) => {
    if (wantsHtml(request)) return htmlPage(htmlTitle, htmlMessage, status);
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  };

  try {
    ensureCloudConfigured();
    if (!isSupportedOAuthProvider(provider)) {
      return respond(
        400,
        { error: { code: "unsupported_provider", message: `OAuth is not supported for "${provider}"` } },
        "Unsupported provider",
        "OAuth is not supported for this provider."
      );
    }
    const ip = getClientIp(request);
    try {
      await enforceBucket(`oauth:callback:${ip}`, 60, 900);
    } catch {
      return respond(
        429,
        { error: { code: "rate_limit_exceeded", message: "Too many OAuth callbacks" } },
        "Too many requests",
        "Please try again later."
      );
    }

    const url = new URL(request.url);
    const error = url.searchParams.get("error");
    if (error) {
      const description = redactString(url.searchParams.get("error_description") || error);
      return respond(
        400,
        { error: { code: "oauth_denied", message: description } },
        "Authorization failed",
        description
      );
    }
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) {
      return respond(
        400,
        { error: { code: "invalid_request", message: "Missing code or state" } },
        "Invalid callback",
        "Missing authorization code or state."
      );
    }

    const stored = await takeOAuthState(state, provider);
    if (!stored) {
      return respond(
        400,
        { error: { code: "invalid_state", message: "OAuth state is invalid, expired, or already used" } },
        "Invalid state",
        "This authorization link is invalid, expired, or was already used."
      );
    }

    let credentials;
    try {
      credentials = await completeOAuth(provider, {
        code,
        redirectUri: stored.redirectUri,
        codeVerifier: stored.codeVerifier,
        state,
      });
    } catch (error_) {
      const message = redactString(error_?.message || "Token exchange failed").slice(0, 300);
      await logAudit({
        actorUserId: stored.userId,
        action: "oauth_failed",
        targetType: "provider",
        targetId: null,
        ip,
        metadata: { provider },
      });
      return respond(
        502,
        { error: { code: "oauth_exchange_failed", message } },
        "Authorization failed",
        message
      );
    }

    const record = await createProvider({
      provider,
      name: `${provider} (OAuth)`,
      authType: "oauth",
      priority: 10,
      isActive: true,
      credentials,
      ownerUserId: stored.userId,
    });
    await logAudit({
      actorUserId: stored.userId,
      action: "oauth_connected",
      targetType: "provider",
      targetId: record.id,
      ip,
      metadata: { provider },
    });
    return respond(
      200,
      { ok: true, provider: record },
      "Connected",
      `${provider} connected successfully. You can close this window.`
    );
  } catch (error) {
    if (wantsHtml(request)) {
      return htmlPage("Error", redactString(error?.message || "Internal server error"), 500);
    }
    return new Response(
      JSON.stringify({ error: { code: error?.code || "internal_error", message: redactString(error?.message || "Internal server error") } }),
      { status: Number(error?.status) || 500, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
    );
  }
}
