// Shared request pipeline for /api/cloud/v1/* gateway routes:
// API key auth → durable per-key rate limit + monthly budget → body parse →
// open-sse provider execution with fallback → usage persistence.

import { authenticateApiKey } from "../auth/apiKeyAuth.js";
import { enforceKeyRateLimit, assertMonthlyBudget, RateLimitError } from "../coordination/rateLimiter.js";
import { runGateway, gatewayErrorResponse } from "./runner.js";
import { readJsonBody, HttpError } from "../http.js";
import { getDatabaseUrl } from "../config.js";

export async function handleGatewayRequest(request, { sourceFormat, endpoint }) {
  try {
    if (!getDatabaseUrl({ required: false })) {
      throw new HttpError(503, "cloud_not_configured", "CLOUD_DATABASE_URL is not configured");
    }
    const auth = await authenticateApiKey(request);
    let rateHeaders = {};
    try {
      const rate = await enforceKeyRateLimit(auth.key);
      rateHeaders = rate.headers || {};
      await assertMonthlyBudget(auth.key);
    } catch (error) {
      if (error instanceof RateLimitError) {
        const response = gatewayErrorResponse(error, sourceFormat);
        for (const [key, value] of Object.entries(error.headers || {})) response.headers.set(key, value);
        if (error.retryAfter) response.headers.set("Retry-After", String(error.retryAfter));
        return response;
      }
      throw error;
    }

    const body = await readJsonBody(request);
    const stream = body.stream === true;
    const response = await runGateway({
      body,
      sourceFormat,
      stream,
      auth,
      endpoint,
      signal: request.signal,
    });
    for (const [key, value] of Object.entries(rateHeaders)) response.headers.set(key, value);
    return response;
  } catch (error) {
    return gatewayErrorResponse(error, sourceFormat);
  }
}
