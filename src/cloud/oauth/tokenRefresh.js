// Durable, cross-instance coordinated OAuth token refresh.
//
// Refresh is a compare-and-swap operation: a lease in cloud_locks prevents a
// stampede across instances, and updateProviderCredentialsCas ensures a token
// rotated by another instance is never overwritten with a stale copy.

import { refreshTokenByProvider } from "open-sse/services/tokenRefresh.js";
import {
  getProviderCredentials,
  updateProviderCredentialsCas,
  listProviderCredentials,
} from "../db/repositories.js";
import { tryAcquireLease, sleep } from "../coordination/lock.js";

export const REFRESH_LEAD_MS = 120_000;
const LEASE_TTL_SECONDS = 45;
const WAIT_ATTEMPTS = 30;
const WAIT_INTERVAL_MS = 500;

export function needsRefresh(connection, now = Date.now()) {
  const creds = connection?.credentials || {};
  if (!creds.refreshToken) return false;
  if (!creds.expiresAt) return false;
  const exp = new Date(creds.expiresAt).getTime();
  if (!Number.isFinite(exp)) return false;
  return exp - now <= REFRESH_LEAD_MS;
}

export function buildCredentialPatch(refreshed, now = Date.now()) {
  const patch = {};
  if (refreshed.accessToken) patch.accessToken = refreshed.accessToken;
  if (refreshed.refreshToken) patch.refreshToken = refreshed.refreshToken;
  if (refreshed.idToken) patch.idToken = refreshed.idToken;
  const expiresIn = Number(refreshed.expiresIn);
  if (Number.isFinite(expiresIn) && expiresIn > 0) {
    patch.expiresAt = new Date(now + expiresIn * 1000).toISOString();
  } else if (refreshed.expiresAt) {
    patch.expiresAt = refreshed.expiresAt;
  }
  if (refreshed.providerSpecificData) {
    patch.providerSpecificData = refreshed.providerSpecificData;
  }
  return patch;
}

export async function refreshConnectionIfNeeded(connection, { log = null, now = Date.now() } = {}) {
  if (!connection || !needsRefresh(connection, now)) {
    return { connection, refreshed: false };
  }
  const id = connection.id;
  const lease = await tryAcquireLease(`token-refresh:${id}`, LEASE_TTL_SECONDS);
  if (!lease) {
    // Another instance is refreshing. Poll for its result briefly rather than
    // firing a duplicate refresh against a rotating refresh token.
    for (let attempt = 0; attempt < WAIT_ATTEMPTS; attempt++) {
      await sleep(WAIT_INTERVAL_MS);
      const current = await getProviderCredentials(id);
      if (!current) return { connection: null, refreshed: false };
      if (!needsRefresh(current)) return { connection: current, refreshed: false, waited: true };
    }
    return { connection, refreshed: false, timedOut: true };
  }

  try {
    const current = await getProviderCredentials(id);
    if (!current) return { connection: null, refreshed: false };
    if (!needsRefresh(current, now)) return { connection: current, refreshed: false };

    let refreshed = null;
    try {
      refreshed = await refreshTokenByProvider(current.provider, current.credentials, log);
    } catch (error) {
      log?.warn?.("CLOUD_TOKEN_REFRESH", `Refresh threw for ${current.provider}: ${error.message}`);
      refreshed = null;
    }
    if (!refreshed || !refreshed.accessToken) {
      return { connection: current, refreshed: false, failed: true };
    }

    const patch = buildCredentialPatch(refreshed, now);
    const cas = await updateProviderCredentialsCas(id, current.credentialVersion, patch);
    if (cas.updated) {
      return {
        connection: { ...cas.provider, credentials: cas.credentials },
        refreshed: true,
      };
    }
    // Version conflict: another instance committed a newer token first.
    const latest = await getProviderCredentials(id);
    return { connection: latest, refreshed: false, conflict: true };
  } finally {
    await lease.release();
  }
}

// Used by the scheduled cron route. Never runs from the request path when a
// connection does not need a token.
export async function refreshDueConnections({ limit = 50, log = null } = {}) {
  const connections = await listProviderCredentials();
  const due = connections.filter((c) => needsRefresh(c)).slice(0, Math.max(1, limit));
  const summary = { scanned: connections.length, due: due.length, refreshed: 0, failed: 0, skipped: 0 };
  for (const connection of due) {
    const result = await refreshConnectionIfNeeded(connection, { log });
    if (result.refreshed) summary.refreshed++;
    else if (result.failed || result.timedOut || result.conflict) summary.failed++;
    else summary.skipped++;
  }
  return summary;
}
