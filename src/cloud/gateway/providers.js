import { PROVIDERS } from "open-sse/config/providers.js";

const COMPAT_PREFIXES = ["openai-compatible-", "anthropic-compatible-"];

export function isKnownProvider(provider) {
  if (typeof provider !== "string" || !provider) return false;
  if (PROVIDERS[provider]) return true;
  return COMPAT_PREFIXES.some((prefix) => provider.startsWith(prefix) && provider.length > prefix.length);
}
