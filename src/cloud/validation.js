// Input validation helpers for Cloud Edition admin routes.

export function parseApiKeyInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) return { error: "name is required (1-100 characters)" };
    out.name = name;
  }
  if (body.expiresAt !== undefined && body.expiresAt !== null) {
    const ts = new Date(body.expiresAt).getTime();
    if (!Number.isFinite(ts)) return { error: "expiresAt must be a valid ISO date" };
    out.expiresAt = new Date(ts).toISOString();
  } else if (body.expiresAt === null) {
    out.expiresAt = null;
  }
  if (body.rateLimitPerMin !== undefined) {
    if (body.rateLimitPerMin === null) out.rateLimitPerMin = null;
    else {
      const n = Number(body.rateLimitPerMin);
      if (!Number.isInteger(n) || n <= 0 || n > 1_000_000) {
        return { error: "rateLimitPerMin must be a positive integer or null" };
      }
      out.rateLimitPerMin = n;
    }
  }
  if (body.monthlyBudgetUsd !== undefined) {
    if (body.monthlyBudgetUsd === null) out.monthlyBudgetUsd = null;
    else {
      const n = Number(body.monthlyBudgetUsd);
      if (!Number.isFinite(n) || n < 0) {
        return { error: "monthlyBudgetUsd must be a non-negative number or null" };
      }
      out.monthlyBudgetUsd = n;
    }
  }
  if (body.allowedModels !== undefined) {
    if (body.allowedModels === null) out.allowedModels = [];
    else if (
      !Array.isArray(body.allowedModels) ||
      body.allowedModels.some((m) => typeof m !== "string" || !m.trim())
    ) {
      return { error: "allowedModels must be an array of non-empty strings" };
    } else out.allowedModels = body.allowedModels.map((m) => m.trim());
  }
  return { value: out };
}

export function parseProviderInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.provider !== undefined) {
    const provider = typeof body.provider === "string" ? body.provider.trim() : "";
    if (!provider || !/^[a-z0-9][a-z0-9._-]*$/i.test(provider)) {
      return { error: "provider is required" };
    }
    out.provider = provider;
  }
  if (!partial || body.authType !== undefined) {
    const authType = body.authType === undefined ? "apikey" : String(body.authType);
    if (!["apikey", "oauth"].includes(authType)) {
      return { error: "authType must be 'apikey' or 'oauth'" };
    }
    out.authType = authType;
  }
  if (body.name !== undefined) {
    if (body.name !== null && typeof body.name !== "string") return { error: "name must be a string" };
    out.name = body.name === null ? null : body.name.trim().slice(0, 100);
  }
  if (body.priority !== undefined) {
    const n = Number(body.priority);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return { error: "priority must be a non-negative integer" };
    out.priority = n;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") return { error: "isActive must be a boolean" };
    out.isActive = body.isActive;
  }
  if (body.baseUrl !== undefined) {
    if (body.baseUrl === null || body.baseUrl === "") out.baseUrl = null;
    else {
      try {
        const u = new URL(body.baseUrl);
        if (!["http:", "https:"].includes(u.protocol)) throw new Error();
        out.baseUrl = u.toString().replace(/\/$/, "");
      } catch {
        return { error: "baseUrl must be a valid http(s) URL" };
      }
    }
  }
  if (body.credentials !== undefined) {
    if (body.credentials === null || typeof body.credentials !== "object" || Array.isArray(body.credentials)) {
      return { error: "credentials must be an object" };
    }
    out.credentials = body.credentials;
  }
  return { value: out };
}
