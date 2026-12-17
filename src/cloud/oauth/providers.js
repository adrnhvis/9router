// OAuth provider glue for the Cloud Edition.
// Reuses the existing open-sse/src OAuth provider definitions
// (authorize URL builders + token exchange) while replacing every piece of
// process-local state (state, PKCE verifier, pending connection) with the
// durable PostgreSQL-backed flow in ./state.js and ../db/repositories.js.

import {
  PROVIDERS as OAUTH_PROVIDERS,
  generateAuthData,
  exchangeTokens,
} from "@/lib/oauth/providers/index.js";

export function isSupportedOAuthProvider(provider) {
  const handler = OAUTH_PROVIDERS[provider];
  if (!handler) return false;
  // Device-code flows need a polling channel and are intentionally out of scope
  // for the stateless browser-redirect flow exposed by the Cloud Edition.
  return handler.flowType !== "device_code";
}

export function listOAuthProviders() {
  return Object.keys(OAUTH_PROVIDERS).filter(isSupportedOAuthProvider);
}

export function getOAuthHandler(provider) {
  return OAUTH_PROVIDERS[provider] || null;
}

export async function startOAuth(provider, redirectUri, meta = {}) {
  if (!isSupportedOAuthProvider(provider)) {
    throw new Error(`OAuth provider "${provider}" is not supported`);
  }
  const data = await generateAuthData(provider, redirectUri, meta);
  if (!data?.authUrl || !data?.state) {
    throw new Error(`Provider "${provider}" did not return a redirect URL`);
  }
  return data;
}

export function normalizeOAuthTokens(tokens) {
  const credentials = { ...tokens };
  const expiresIn = Number(credentials.expiresIn);
  if (Number.isFinite(expiresIn) && expiresIn > 0) {
    credentials.expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  } else if (tokens.expires_at) {
    credentials.expiresAt = new Date(
      Number(tokens.expires_at) > 1e12 ? Number(tokens.expires_at) : Number(tokens.expires_at) * 1000
    ).toISOString();
  }
  delete credentials.expiresIn;
  delete credentials.expires_at;
  return credentials;
}

export async function completeOAuth(provider, { code, redirectUri, codeVerifier, state }) {
  if (!isSupportedOAuthProvider(provider)) {
    throw new Error(`OAuth provider "${provider}" is not supported`);
  }
  const tokens = await exchangeTokens(provider, code, redirectUri, codeVerifier, state);
  return normalizeOAuthTokens(tokens);
}
