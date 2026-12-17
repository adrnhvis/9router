// Application-level authenticated encryption (AES-256-GCM) for provider
// credentials and other secrets stored in PostgreSQL.
//
// Format (versioned to allow future key rotation):
//   v1.<base64url(iv)>.<base64url(tag)>.<base64url(ciphertext)>
// Additional authenticated data (AAD) binds a ciphertext to its logical owner
// (e.g. `providerConnection:<id>`), preventing ciphertext swapping.

import crypto from "node:crypto";
import { CloudConfigError, getEncryptionKeyRaw } from "../config.js";

const VERSION = "v1";

function decodeKey(raw) {
  let key;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    key = Buffer.from(raw, "base64");
    if (key.length !== 32) {
      // Allow urlsafe base64 variants.
      key = Buffer.from(raw, "base64url");
    }
  }
  if (key.length !== 32) {
    throw new CloudConfigError(
      "CLOUD_ENCRYPTION_KEY must decode to exactly 32 bytes (base64 or 64-char hex)"
    );
  }
  return key;
}

function b64u(buf) {
  return Buffer.from(buf).toString("base64url");
}

function fromB64u(str) {
  return Buffer.from(str, "base64url");
}

export function encryptSecret(plaintext, aad = "", keyRaw = undefined) {
  const key = decodeKey(keyRaw ?? getEncryptionKeyRaw());
  if (plaintext === null || plaintext === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(String(plaintext), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${VERSION}.${b64u(iv)}.${b64u(tag)}.${b64u(ciphertext)}`;
}

export function decryptSecret(payload, aad = "", keyRaw = undefined) {
  if (payload === null || payload === undefined) return null;
  if (typeof payload !== "string") throw new Error("encrypted payload must be a string");
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("unsupported ciphertext format");
  }
  const key = decodeKey(keyRaw ?? getEncryptionKeyRaw());
  const iv = fromB64u(parts[1]);
  const tag = fromB64u(parts[2]);
  const ciphertext = fromB64u(parts[3]);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  if (aad) decipher.setAAD(Buffer.from(String(aad), "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function isEncrypted(payload) {
  return typeof payload === "string" && payload.startsWith(`${VERSION}.`);
}

export function encryptJson(value, aad = "", keyRaw = undefined) {
  return encryptSecret(JSON.stringify(value), aad, keyRaw);
}

export function decryptJson(payload, aad = "", keyRaw = undefined) {
  const text = decryptSecret(payload, aad, keyRaw);
  return JSON.parse(text);
}

// Generate a fresh key for `.env` setup (returns base64, 32 bytes).
export function generateEncryptionKey() {
  return crypto.randomBytes(32).toString("base64");
}
