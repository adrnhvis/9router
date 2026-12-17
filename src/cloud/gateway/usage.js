// Usage accounting for the Cloud Edition gateway.
// Tokens are normalized to OpenAI-style prompt_tokens/completion_tokens and
// priced with the shared open-sse pricing tables. Nothing here touches SQLite.

import { calculateCostFromTokens, getPricingForModel } from "open-sse/providers/pricing.js";
import { insertUsage } from "../db/repositories.js";

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") return { promptTokens: 0, completionTokens: 0 };
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
  return {
    promptTokens: Number.isFinite(prompt) && prompt > 0 ? Math.round(prompt) : 0,
    completionTokens: Number.isFinite(completion) && completion > 0 ? Math.round(completion) : 0,
  };
}

export function computeCost(provider, model, usage) {
  const pricing = getPricingForModel(provider, model);
  if (!pricing) return 0;
  const cost = calculateCostFromTokens(usage || {}, pricing);
  return Number.isFinite(cost) && cost > 0 ? cost : 0;
}

export async function recordUsage({
  userId = null,
  apiKeyId = null,
  provider = null,
  model = null,
  connectionId = null,
  endpoint = null,
  usage = null,
  status = "success",
  latencyMs = null,
  requestId = null,
  errorCode = null,
}) {
  const normalized = normalizeUsage(usage);
  const cost = computeCost(provider, model, normalized);
  try {
    await insertUsage({
      userId,
      apiKeyId,
      provider,
      model,
      connectionId,
      endpoint,
      promptTokens: normalized.promptTokens,
      completionTokens: normalized.completionTokens,
      cost,
      status,
      latencyMs,
      requestId,
      errorCode,
    });
  } catch {
    // Usage persistence is best-effort and must never fail a user request.
  }
  return { ...normalized, cost };
}
