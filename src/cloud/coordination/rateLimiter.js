// Durable per-key rate limiting and monthly budget enforcement.
// State lives in PostgreSQL (cloud_rate_limits / cloud_usage) so limits hold
// across serverless instances.

import { incrementRateLimit, getUsageForKeySince } from "../db/repositories.js";

export class RateLimitError extends Error {
  constructor(message, { status = 429, code = "rate_limit_exceeded", retryAfter = 1, headers = {} } = {}) {
    super(message);
    this.name = "RateLimitError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.headers = headers;
  }
}

export function rateLimitHeaders({ limit, remaining, resetAt }) {
  return {
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": String(Math.max(0, remaining)),
    "X-RateLimit-Reset": String(Math.ceil(resetAt / 1000)),
  };
}

export async function enforceKeyRateLimit(key) {
  const limit = Number(key?.rateLimitPerMin);
  if (!Number.isFinite(limit) || limit <= 0) return { headers: {} };
  const result = await incrementRateLimit(`key:${key.id}:1m`, 60, limit);
  const headers = rateLimitHeaders(result);
  if (!result.allowed) {
    throw new RateLimitError("API key rate limit exceeded", {
      retryAfter: Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000)),
      headers,
    });
  }
  return { headers };
}

export function startOfMonthIso(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export async function assertMonthlyBudget(key) {
  const budget = key?.monthlyBudgetUsd;
  if (budget === null || budget === undefined) return;
  const max = Number(budget);
  if (!Number.isFinite(max) || max < 0) return;
  const { cost } = await getUsageForKeySince(key.id, startOfMonthIso());
  if (cost >= max) {
    throw new RateLimitError("API key monthly budget exceeded", {
      status: 402,
      code: "monthly_budget_exceeded",
      retryAfter: 60,
    });
  }
}

// Generic durable bucket for unauthenticated endpoints (login, bootstrap,
// OAuth callbacks). Throws RateLimitError when over limit.
export async function enforceBucket(bucket, limit, windowSeconds) {
  const result = await incrementRateLimit(bucket, windowSeconds, limit);
  if (!result.allowed) {
    const retryAfter = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
    throw new RateLimitError("Too many requests", { retryAfter, headers: rateLimitHeaders(result) });
  }
  return rateLimitHeaders(result);
}
