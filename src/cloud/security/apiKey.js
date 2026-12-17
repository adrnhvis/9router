// API key generation and hashing.
// - Full key is shown once at creation; only SHA-256 hash + a short prefix is stored.
// - SHA-256 is appropriate here (unlike passwords) because keys carry 256 bits of entropy.

import crypto from "node:crypto";

const KEY_PREFIX = "9rc_";
const KEY_BYTES = 32;

export function generateApiKey() {
  const secret = crypto.randomBytes(KEY_BYTES).toString("base64url");
  const key = `${KEY_PREFIX}${secret}`;
  return {
    key,
    prefix: key.slice(0, 12),
    last4: key.slice(-4),
    hash: hashApiKey(key),
  };
}

export function hashApiKey(key) {
  if (typeof key !== "string" || !key) throw new Error("API key required");
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

export function isWellFormedApiKey(key) {
  return typeof key === "string" && key.startsWith(KEY_PREFIX) && key.length >= 40 && key.length <= 128;
}

// Constant-time compare of two hex hashes.
export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function maskApiKey(key) {
  if (!key || typeof key !== "string") return "";
  if (key.length <= 8) return "****";
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}
