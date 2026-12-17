// Cloud Edition configuration. All secrets are read lazily from the environment
// and never written to disk or the database. This module has no filesystem
// dependency so it can be imported by any serverless route.

export class CloudConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "CloudConfigError";
    this.code = "CLOUD_CONFIG";
  }
}

function env(name, fallback = undefined) {
  const value = process.env[name];
  if (value === undefined || value === null || value === "") return fallback;
  return value;
}

export function getDatabaseUrl({ required = true } = {}) {
  const url = env("CLOUD_DATABASE_URL") || env("DATABASE_URL") || env("POSTGRES_URL");
  if (!url && required) {
    throw new CloudConfigError("CLOUD_DATABASE_URL is not configured");
  }
  return url || null;
}

export function getJwtSecret() {
  const secret = env("CLOUD_JWT_SECRET") || env("JWT_SECRET");
  if (!secret || secret.length < 32) {
    throw new CloudConfigError(
      "CLOUD_JWT_SECRET (or JWT_SECRET) must be set to a random value of at least 32 characters; " +
        "the Cloud Edition never falls back to a file-based secret"
    );
  }
  return secret;
}

export function getEncryptionKeyRaw() {
  const raw = env("CLOUD_ENCRYPTION_KEY");
  if (!raw) {
    throw new CloudConfigError(
      "CLOUD_ENCRYPTION_KEY is not configured (base64-encoded 32-byte key)"
    );
  }
  return raw;
}

export function getBootstrapToken() {
  return env("CLOUD_BOOTSTRAP_TOKEN", null);
}

export function getCronSecret() {
  return env("CLOUD_CRON_SECRET", null);
}

export function getPublicOrigin() {
  const origin = env("CLOUD_PUBLIC_ORIGIN");
  if (!origin) return null;
  return origin.replace(/\/$/, "");
}

export function trustProxy() {
  const raw = env("CLOUD_TRUST_PROXY");
  if (raw !== undefined) return raw === "true";
  // Vercel sets x-forwarded-for itself and overwrites client-supplied values.
  return env("VERCEL") === "1";
}

export function getMaxBodyBytes() {
  const raw = Number(env("CLOUD_MAX_BODY_BYTES", String(4.5 * 1024 * 1024)));
  if (!Number.isFinite(raw) || raw <= 0) return Math.floor(4.5 * 1024 * 1024);
  return Math.floor(raw);
}

export function isProduction() {
  return env("NODE_ENV", "development") === "production";
}

export function getOAuthClientConfig(providerId) {
  const key = providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const clientId = env(`CLOUD_OAUTH_${key}_CLIENT_ID`) || null;
  const clientSecret = env(`CLOUD_OAUTH_${key}_CLIENT_SECRET`) || null;
  return { clientId, clientSecret };
}

export function getOAuthStateTtlSeconds() {
  const raw = Number(env("CLOUD_OAUTH_STATE_TTL_SECONDS", "600"));
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 600;
}
