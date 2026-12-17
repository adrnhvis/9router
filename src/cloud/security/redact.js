// Redaction helpers. Never log secrets; when an error/body must be inspected,
// run it through these helpers first.

const SECRET_KEY_PATTERN =
  /(password|passwd|secret|token|authorization|api[_-]?key|refresh|access[_-]?token|client[_-]?secret|cookie|credential)/i;

export function redactString(input) {
  if (typeof input !== "string") return input;
  let out = input;
  // Authorization headers / bearer tokens
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
  out = out.replace(/(Basic\s+)[A-Za-z0-9+/=]+/gi, "$1[REDACTED]");
  // Common key shapes
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "[REDACTED_KEY]");
  out = out.replace(/\b(9rc_[A-Za-z0-9_-]{8,})\b/g, "[REDACTED_KEY]");
  // query params
  out = out.replace(/([?&](?:key|api_key|access_token|token|secret)=)[^&\s]+/gi, "$1[REDACTED]");
  // JSON-ish fields
  out = out.replace(
    /("(?:accessToken|refreshToken|idToken|apiKey|clientSecret|password|authorization|key)"\s*:\s*")[^"]*(")/gi,
    "$1[REDACTED]$2"
  );
  return out;
}

export function redactValue(value, depth = 0) {
  if (depth > 6) return "[TRUNCATED]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_PATTERN.test(k) ? "[REDACTED]" : redactValue(v, depth + 1);
    }
    return out;
  }
  return "[UNKNOWN]";
}

export function safeErrorMessage(error) {
  const message = error?.message ? String(error.message) : "Internal server error";
  return redactString(message);
}
