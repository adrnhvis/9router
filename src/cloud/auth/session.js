// Dashboard session for the Cloud Edition.
// JWT HS256 in an HttpOnly, SameSite=Lax cookie. The secret MUST come from the
// environment; there is no file fallback. Tokens embed the user's
// session_version so a password change / disable invalidates existing tokens.

import { SignJWT, jwtVerify } from "jose";
import { getJwtSecret, trustProxy } from "../config.js";
import { getUserById } from "../db/repositories.js";

export const SESSION_COOKIE = "9r_cloud_session";
export const SESSION_MAX_AGE_SEC = 8 * 60 * 60;

let cachedKey = null;
let cachedSecret = null;

function key() {
  const secret = getJwtSecret();
  if (cachedSecret !== secret) {
    cachedSecret = secret;
    cachedKey = new TextEncoder().encode(secret);
  }
  return cachedKey;
}

export async function createSessionToken(user) {
  return new SignJWT({
    typ: "cloud_session",
    email: user.email,
    role: user.role,
    sv: user.sessionVersion,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SEC}s`)
    .sign(key());
}

export async function verifySessionToken(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"] });
    if (payload.typ !== "cloud_session" || !payload.sub) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookieHeader(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function shouldUseSecureCookie(request) {
  if (process.env.CLOUD_COOKIE_SECURE === "true") return true;
  if (process.env.CLOUD_COOKIE_SECURE === "false") return false;
  const proto = request?.headers?.get?.("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export function buildSessionCookie(token, request) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (shouldUseSecureCookie(request)) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearSessionCookie(request) {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (shouldUseSecureCookie(request)) parts.push("Secure");
  return parts.join("; ");
}

export async function readSession(request) {
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const token = cookies[SESSION_COOKIE];
  const payload = await verifySessionToken(token);
  if (!payload) return null;
  const user = await getUserById(payload.sub);
  if (!user || !user.isActive) return null;
  if (Number(payload.sv) !== Number(user.sessionVersion)) return null;
  return { user, payload };
}

export function getClientIp(request) {
  if (trustProxy()) {
    const xff = request.headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0].trim();
    const real = request.headers.get("x-real-ip");
    if (real) return real.trim();
  }
  return "unknown";
}
