// Server-side OAuth state storage for the Cloud Edition.
// The browser only ever sees the opaque `state`; the database stores its
// SHA-256 hash plus the PKCE verifier encrypted with AES-256-GCM. Rows are
// single-use and TTL-bound, so a captured callback URL cannot be replayed and
// state is safe across stateless instances.

import crypto from "node:crypto";
import { createOAuthState, consumeOAuthState } from "../db/repositories.js";
import { encryptSecret, decryptSecret } from "../security/secretBox.js";

export function hashState(state) {
  return crypto.createHash("sha256").update(String(state), "utf8").digest("hex");
}

const stateAad = (stateHash) => `oauthState:${stateHash}`;

export async function saveOAuthState({ state, userId, provider, codeVerifier, redirectUri, ttlSeconds }) {
  if (!state || !userId || !provider || !redirectUri) {
    throw new Error("state, userId, provider and redirectUri are required");
  }
  const stateHash = hashState(state);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const codeVerifierEncrypted = encryptSecret(String(codeVerifier || ""), stateAad(stateHash));
  await createOAuthState({
    stateHash,
    userId,
    provider,
    codeVerifierEncrypted,
    redirectUri,
    expiresAt,
  });
  return { stateHash, expiresAt };
}

// Atomic consume: returns null if unknown, expired, wrong provider or reused.
export async function takeOAuthState(state, provider) {
  if (!state) return null;
  const stateHash = hashState(state);
  const row = await consumeOAuthState(stateHash, provider);
  if (!row) return null;
  let codeVerifier = "";
  try {
    codeVerifier = decryptSecret(row.codeVerifierEncrypted, stateAad(stateHash));
  } catch {
    return null;
  }
  return {
    stateHash,
    userId: row.userId,
    provider: row.provider,
    codeVerifier,
    redirectUri: row.redirectUri,
  };
}
