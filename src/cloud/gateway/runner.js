// Cloud Edition gateway runner.
//
// Reuses the open-sse request translators and provider executors while keeping
// the surrounding orchestration (model resolution, connection fallback,
// streaming, usage persistence, error shaping) free of local-SQLite imports.

import crypto from "node:crypto";
import { getExecutor } from "open-sse/executors/index.js";
import { translateRequest } from "open-sse/translator/index.js";
import { getTargetFormat } from "open-sse/services/provider.js";
import { FORMATS } from "open-sse/translator/formats.js";
import {
  getModelTargetFormat,
  getModelUpstreamId,
  PROVIDER_ID_TO_ALIAS,
} from "open-sse/config/providerModels.js";
import { resolveModelCandidates } from "./models.js";
import { resolveConnections } from "./connections.js";
import { createCloudSSEStream } from "./sse.js";
import { translateNonStreamingBody, extractUsageFromResponseBody } from "./nonStream.js";
import { recordUsage } from "./usage.js";
import { assertModelAllowed } from "../auth/apiKeyAuth.js";
import { redactString } from "../security/redact.js";
import { formatSSE } from "open-sse/utils/streamHelpers.js";

const FALLBACK_STATUSES = new Set([401, 403, 408, 409, 429, 500, 502, 503, 504]);
const MAX_ERROR_BODY = 512;

export class GatewayError extends Error {
  constructor(message, status = 502, code = "gateway_error", headers = {}) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function gatewayErrorResponse(error, sourceFormat = FORMATS.OPENAI) {
  const status = Number(error?.status) || 500;
  const code = error?.code || "gateway_error";
  const message = redactString(error?.message || "Internal server error");
  let payload;
  if (sourceFormat === FORMATS.CLAUDE) {
    const type =
      status === 429
        ? "rate_limit_error"
        : status === 401
          ? "authentication_error"
          : status === 403
            ? "permission_error"
            : status >= 400 && status < 500
              ? "invalid_request_error"
              : "api_error";
    payload = { type: "error", error: { type, message } };
  } else {
    payload = { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", code } };
  }
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    ...(error?.headers || {}),
  };
  if (error?.retryAfter) headers["Retry-After"] = String(error.retryAfter);
  return new Response(JSON.stringify(payload), { status, headers });
}

function streamHeaders(requestId, extra = {}) {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    "Access-Control-Allow-Origin": "*",
    "X-Request-Id": requestId,
    ...extra,
  };
}

function jsonHeaders(requestId, extra = {}) {
  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "X-Request-Id": requestId,
    ...extra,
  };
}

function safeUpstreamMessage(text) {
  let message = "";
  try {
    const parsed = JSON.parse(text);
    message =
      parsed?.error?.message ||
      (typeof parsed?.error === "string" ? parsed.error : null) ||
      parsed?.message ||
      text;
  } catch {
    message = text;
  }
  return redactString(String(message || "")).replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_BODY);
}

function isAbort(error) {
  return error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

export async function runGateway({
  body,
  sourceFormat,
  stream,
  auth,
  endpoint,
  signal,
  requestId = crypto.randomUUID(),
}) {
  const startedAt = Date.now();
  const { key, user } = auth || {};
  if (!key || !user) throw new GatewayError("Missing API key context", 401, "missing_api_key");

  const requestedModel = body?.model;
  const resolved = await resolveModelCandidates(requestedModel);

  // An API key's model allow-list filters candidates (e.g. a combo or combo
  // model may span providers); reject only when no candidate is permitted.
  const allowedCandidates = [];
  let disallowedError = null;
  for (const candidate of resolved.candidates) {
    try {
      assertModelAllowed(key, requestedModel, `${candidate.provider}/${candidate.model}`);
      allowedCandidates.push(candidate);
    } catch (error) {
      disallowedError = error;
    }
  }
  if (!allowedCandidates.length && disallowedError) throw disallowedError;

  const targets = (await resolveConnections(allowedCandidates)).filter((t) => t.connection && t.credentials);
  if (!targets.length) {
    await recordUsage({
      userId: user.id,
      apiKeyId: key.id,
      model: requestedModel,
      endpoint,
      status: "error",
      errorCode: "no_active_connection",
      latencyMs: Date.now() - startedAt,
      requestId,
    });
    throw new GatewayError(
      `No active provider connection is configured for "${requestedModel}"`,
      503,
      "no_active_connection"
    );
  }

  let lastFailure = null;

  for (const target of targets) {
    const { provider, model, connection, credentials } = target;
    const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
    const targetFormat =
      getModelTargetFormat(alias, model) || getTargetFormat(provider, credentials) || FORMATS.OPENAI;
    const upstreamModel = getModelUpstreamId(alias, model, body) || model;

    let translatedBody;
    try {
      translatedBody = translateRequest(
        sourceFormat,
        targetFormat,
        upstreamModel,
        JSON.parse(JSON.stringify(body)),
        Boolean(stream),
        credentials,
        provider,
        null,
        [],
        connection.id,
        null
      );
    } catch (error) {
      lastFailure = new GatewayError(
        `Request translation failed: ${redactString(error?.message || String(error))}`,
        400,
        "translation_failed"
      );
      break; // translation problems are not provider-specific; do not fall back
    }
    if (!translatedBody) {
      lastFailure = new GatewayError(
        `Failed to translate request from ${sourceFormat} to ${targetFormat}`,
        400,
        "translation_failed"
      );
      break;
    }

    let upstream;
    try {
      const executor = getExecutor(provider);
      const result = await executor.execute({
        model: upstreamModel,
        body: translatedBody,
        stream: Boolean(stream),
        credentials,
        signal,
      });
      upstream = result?.response;
      if (!upstream) throw new Error("Provider executor returned no response");
    } catch (error) {
      if (isAbort(error) || signal?.aborted) throw error;
      lastFailure = new GatewayError(
        `Upstream request to ${provider} failed: ${redactString(error?.message || String(error))}`,
        502,
        "upstream_network_error"
      );
      await recordUsage({
        userId: user.id,
        apiKeyId: key.id,
        provider,
        model,
        connectionId: connection.id,
        endpoint,
        status: "error",
        errorCode: "upstream_network_error",
        latencyMs: Date.now() - startedAt,
        requestId,
      });
      continue;
    }

    if (!upstream.ok) {
      const errorText = await upstream.text().catch(() => "");
      const message = safeUpstreamMessage(errorText) || `HTTP ${upstream.status}`;
      const status = FALLBACK_STATUSES.has(upstream.status) ? upstream.status : 502;
      lastFailure = new GatewayError(
        `Provider ${provider} returned ${upstream.status}: ${message}`,
        status,
        "upstream_error"
      );
      await recordUsage({
        userId: user.id,
        apiKeyId: key.id,
        provider,
        model,
        connectionId: connection.id,
        endpoint,
        status: "error",
        errorCode: `upstream_${upstream.status}`,
        latencyMs: Date.now() - startedAt,
        requestId,
      });
      if (FALLBACK_STATUSES.has(upstream.status)) continue;
      break;
    }

    const contentType = (upstream.headers.get("content-type") || "").toLowerCase();

    if (stream) {
      // Upstream ignored stream:true and returned JSON. Translate it into a
      // single-event SSE response for the client.
      if (contentType.includes("application/json")) {
        const json = await upstream.json().catch(() => null);
        if (!json || json.error) {
          lastFailure = new GatewayError(
            `Provider ${provider} returned an invalid streaming response`,
            502,
            "upstream_invalid_response"
          );
          continue;
        }
        const translated = translateNonStreamingBody(json, targetFormat, sourceFormat);
        const usage = extractUsageFromResponseBody(json, targetFormat);
        await recordUsage({
          userId: user.id,
          apiKeyId: key.id,
          provider,
          model,
          connectionId: connection.id,
          endpoint,
          usage,
          status: "success",
          latencyMs: Date.now() - startedAt,
          requestId,
        });
        const frames = [formatSSE(translated, sourceFormat)];
        if (sourceFormat === FORMATS.OPENAI || sourceFormat === FORMATS.OPENAI_RESPONSES) {
          frames.push("data: [DONE]\n\n");
        }
        const text = frames.join("");
        const streamBody = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          },
        });
        return new Response(streamBody, { status: 200, headers: streamHeaders(requestId) });
      }

      if (contentType && !contentType.includes("text/event-stream") && !contentType.includes("application/x-ndjson")) {
        const errorText = await upstream.text().catch(() => "");
        lastFailure = new GatewayError(
          `Provider ${provider} returned non-SSE response (${contentType}): ${safeUpstreamMessage(errorText)}`,
          502,
          "upstream_invalid_response"
        );
        continue;
      }

      const sseStream = createCloudSSEStream({
        upstreamBody: upstream.body,
        targetFormat,
        sourceFormat,
        provider,
        model,
        requestBody: body,
        onComplete: async ({ usage }) => {
          await recordUsage({
            userId: user.id,
            apiKeyId: key.id,
            provider,
            model,
            connectionId: connection.id,
            endpoint,
            usage,
            status: "success",
            latencyMs: Date.now() - startedAt,
            requestId,
          });
        },
      });

      return new Response(sseStream, { status: 200, headers: streamHeaders(requestId) });
    }

    // Non-streaming
    let json;
    try {
      json = await upstream.json();
    } catch {
      lastFailure = new GatewayError(
        `Provider ${provider} returned malformed JSON`,
        502,
        "upstream_invalid_response"
      );
      continue;
    }
    if (json?.error && !json?.choices && !json?.content && !json?.candidates) {
      lastFailure = new GatewayError(
        `Provider ${provider} returned an error: ${redactString(
          typeof json.error === "string" ? json.error : json.error.message || JSON.stringify(json.error)
        ).slice(0, MAX_ERROR_BODY)}`,
        502,
        "upstream_error"
      );
      continue;
    }

    const usage = extractUsageFromResponseBody(json, targetFormat);
    const translated = translateNonStreamingBody(json, targetFormat, sourceFormat);
    if (translated?.usage && usage) {
      translated.usage = {
        ...translated.usage,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.prompt_tokens + usage.completion_tokens,
      };
    }
    await recordUsage({
      userId: user.id,
      apiKeyId: key.id,
      provider,
      model,
      connectionId: connection.id,
      endpoint,
      usage,
      status: "success",
      latencyMs: Date.now() - startedAt,
      requestId,
    });
    return new Response(JSON.stringify(translated), {
      status: 200,
      headers: jsonHeaders(requestId),
    });
  }

  const finalError =
    lastFailure || new GatewayError("All provider connections failed", 502, "upstream_error");
  await recordUsage({
    userId: user.id,
    apiKeyId: key.id,
    model: requestedModel,
    endpoint,
    status: "error",
    errorCode: finalError.code,
    latencyMs: Date.now() - startedAt,
    requestId,
  });
  throw finalError;
}
