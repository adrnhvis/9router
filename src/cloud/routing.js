// Runtime routing helpers for exposing the Cloud Edition under the standard
// `/v1` base path. Kept dependency-free so `src/proxy.js` (and tests) can use it
// without pulling in database or provider code.

export const CLOUD_V1_ROUTES = Object.freeze({
  "/v1/models": "/api/cloud/v1/models",
  "/v1/chat/completions": "/api/cloud/v1/chat/completions",
  "/v1/messages": "/api/cloud/v1/messages",
  "/v1/responses": "/api/cloud/v1/responses",
});

function normalizePathname(pathname) {
  if (!pathname) return "/";
  const withoutTrailing = pathname.replace(/\/+$/, "");
  return withoutTrailing || "/";
}

export function standardV1RoutingEnabled(env = process.env) {
  const raw = env?.CLOUD_STANDARD_V1;
  return raw === "true" || raw === "1";
}

// Cloud Run / AI Studio runtime mode. Used to skip local-only startup work
// (SQLite initialization, catalog file sync) when the Cloud Edition is served.
export function cloudRuntimeEnabled(env = process.env) {
  return standardV1RoutingEnabled(env) || env?.CLOUD_TRUST_PROXY === "true";
}

export function isStandardV1Path(pathname) {
  const normalized = normalizePathname(pathname);
  return normalized === "/v1" || normalized.startsWith("/v1/");
}

export function cloudV1Target(pathname) {
  const normalized = normalizePathname(pathname);
  return CLOUD_V1_ROUTES[normalized] || null;
}

export function resolveCloudV1Request(pathname) {
  if (!isStandardV1Path(pathname)) return { action: "passthrough" };
  const target = cloudV1Target(pathname);
  if (target) return { action: "rewrite", target };
  return { action: "not_found" };
}
