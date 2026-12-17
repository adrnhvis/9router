// Provider connection lookup for the Cloud Edition gateway.
// Credentials are decrypted only in memory right before an upstream call and
// are never logged or returned to clients.

import { getProviderCredentialsByProvider } from "../db/repositories.js";
import { refreshConnectionIfNeeded } from "../oauth/tokenRefresh.js";

export function buildExecutorCredentials(connection) {
  const credentials = { ...(connection.credentials || {}) };
  if (connection.baseUrl) {
    credentials.providerSpecificData = {
      ...(credentials.providerSpecificData || {}),
      baseUrl: connection.baseUrl,
    };
  }
  return credentials;
}

// Returns an ordered list of { provider, model, connection, credentials } for
// every configured fallback target. Providers with no active connections are
// skipped here and reported as "no_connection" candidates by the caller.
export async function resolveConnections(candidates, { log = null } = {}) {
  const targets = [];
  for (const candidate of candidates) {
    const connections = await getProviderCredentialsByProvider(candidate.provider, { activeOnly: true });
    if (!connections.length) {
      targets.push({
        provider: candidate.provider,
        model: candidate.model,
        connection: null,
        credentials: null,
        skipReason: "no_active_connection",
      });
      continue;
    }
    for (const raw of connections) {
      let connection = raw;
      let credentials = buildExecutorCredentials(connection);
      if (connection.authType === "oauth") {
        const refreshed = await refreshConnectionIfNeeded(connection, { log });
        if (!refreshed.connection) {
          targets.push({
            provider: candidate.provider,
            model: candidate.model,
            connection: null,
            credentials: null,
            skipReason: "connection_disappeared",
          });
          continue;
        }
        connection = refreshed.connection;
        credentials = buildExecutorCredentials(connection);
      }
      targets.push({
        provider: candidate.provider,
        model: candidate.model,
        connection,
        credentials,
        skipReason: null,
      });
    }
  }
  return targets;
}
