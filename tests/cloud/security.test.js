import { describe, it, expect, beforeEach } from "vitest";
import {
  encryptSecret,
  decryptSecret,
  encryptJson,
  decryptJson,
  isEncrypted,
  generateEncryptionKey,
} from "@/cloud/security/secretBox.js";
import {
  generateApiKey,
  hashApiKey,
  isWellFormedApiKey,
  timingSafeEqualHex,
} from "@/cloud/security/apiKey.js";
import { redactString, redactValue } from "@/cloud/security/redact.js";

const KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const KEY_HEX = Buffer.alloc(32, 11).toString("hex");

describe("secretBox", () => {
  beforeEach(() => {
    process.env.CLOUD_ENCRYPTION_KEY = KEY_B64;
  });

  it("round-trips plaintext and JSON with versioned format", () => {
    const encrypted = encryptSecret("super-secret-api-key", "providerConnection:abc");
    expect(encrypted.startsWith("v1.")).toBe(true);
    expect(encrypted).not.toContain("super-secret-api-key");
    expect(isEncrypted(encrypted)).toBe(true);
    expect(decryptSecret(encrypted, "providerConnection:abc")).toBe("super-secret-api-key");

    const json = encryptJson({ apiKey: "sk-test-123", nested: { refreshToken: "rt" } }, "aad");
    expect(decryptJson(json, "aad")).toEqual({ apiKey: "sk-test-123", nested: { refreshToken: "rt" } });
  });

  it("uses a fresh IV per encryption (semantic security)", () => {
    const a = encryptSecret("same", "aad");
    const b = encryptSecret("same", "aad");
    expect(a).not.toBe(b);
  });

  it("rejects tampered ciphertext, tag, or AAD", () => {
    const encrypted = encryptSecret("secret", "owner:1");
    const parts = encrypted.split(".");
    const tamperedCipher = [parts[0], parts[1], parts[2], parts[3].slice(0, -2) + (parts[3].endsWith("AA") ? "BB" : "AA")].join(".");
    expect(() => decryptSecret(tamperedCipher, "owner:1")).toThrow();
    expect(() => decryptSecret(encrypted, "owner:2")).toThrow();
    expect(() => decryptSecret("v2.a.b.c", "owner:1")).toThrow();
  });

  it("accepts base64, base64url, and 64-char hex keys", () => {
    process.env.CLOUD_ENCRYPTION_KEY = KEY_HEX;
    const encrypted = encryptSecret("hex-key", "aad");
    expect(decryptSecret(encrypted, "aad")).toBe("hex-key");
    const urlsafe = Buffer.alloc(32, 3).toString("base64url");
    process.env.CLOUD_ENCRYPTION_KEY = urlsafe;
    expect(decryptSecret(encryptSecret("urlsafe", "aad"), "aad")).toBe("urlsafe");
  });

  it("rejects keys that do not decode to 32 bytes", () => {
    process.env.CLOUD_ENCRYPTION_KEY = Buffer.alloc(16, 1).toString("base64");
    expect(() => encryptSecret("x")).toThrow(/32 bytes/);
  });

  it("generates a 32-byte base64 key", () => {
    const key = generateEncryptionKey();
    expect(Buffer.from(key, "base64").length).toBe(32);
  });
});

describe("apiKey", () => {
  it("generates prefixed high-entropy keys and stores only their hash", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).not.toBe(b.key);
    expect(a.key.startsWith("9rc_")).toBe(true);
    expect(isWellFormedApiKey(a.key)).toBe(true);
    expect(a.hash).toBe(hashApiKey(a.key));
    expect(a.hash).toHaveLength(64);
    expect(a.prefix).toBe(a.key.slice(0, 12));
    expect(a.last4).toBe(a.key.slice(-4));
    expect(a.key).not.toBe(a.hash);
  });

  it("rejects malformed keys and compares hashes in constant time", () => {
    expect(isWellFormedApiKey("sk-123")).toBe(false);
    expect(isWellFormedApiKey("")).toBe(false);
    expect(timingSafeEqualHex(hashApiKey("a"), hashApiKey("a"))).toBe(true);
    expect(timingSafeEqualHex(hashApiKey("a"), hashApiKey("b"))).toBe(false);
  });
});

describe("redact", () => {
  it("redacts bearer tokens, key shapes, and secret JSON fields", () => {
    expect(redactString("Authorization: Bearer abc.def.ghi")).toBe("Authorization: Bearer [REDACTED]");
    expect(redactString("key sk-1234567890abcdef")).toContain("[REDACTED_KEY]");
    expect(redactString("key 9rc_abcdefghijklmnop")).toContain("[REDACTED_KEY]");
    const obj = redactValue({ apiKey: "sk-secret", nested: { refreshToken: "r", safe: "ok" } });
    expect(obj.apiKey).toBe("[REDACTED]");
    expect(obj.nested.refreshToken).toBe("[REDACTED]");
    expect(obj.nested.safe).toBe("ok");
  });
});
