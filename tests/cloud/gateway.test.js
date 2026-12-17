import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupCloudDb, teardownCloudDb, makeRequest, readJson } from "./helpers/cloudDb.js";
import * as repo from "@/cloud/db/repositories.js";
import * as chatRoute from "@/app/api/cloud/v1/chat/completions/route.js";
import * as messagesRoute from "@/app/api/cloud/v1/messages/route.js";
import * as modelsRoute from "@/app/api/cloud/v1/models/route.js";
import { query } from "@/cloud/db/client.js";

const executorMock = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => executorMock,
}));

const BASE = "http://localhost:20127";

async function seed({ keyOptions = {}, providers = [{ provider: "openai", apiKey: "sk-upstream-test" }] } = {}) {
  const user = await repo.createUser({ email: "dev@example.com", password: "password-12345" });
  const key = await repo.createApiKeyRecord({ userId: user.id, name: "test", ...keyOptions });
  const created = [];
  for (const p of providers) {
    const { provider, apiKey, priority = 1, baseUrl = null } = p;
    created.push(
      await repo.createProvider({
        provider,
        name: `${provider}-${priority}`,
        authType: "apikey",
        priority,
        isActive: true,
        baseUrl,
        credentials: { apiKey },
      })
    );
  }
  return { user, key, providers: created };
}

function openAiCompletion(content = "hello") {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 1700000000,
      model: "gpt-4o",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function sseResponse(text) {
  return new Response(text, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

async function waitFor(fn, { attempts = 40, delayMs = 10 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return null;
}

describe("cloud gateway routes", () => {
  beforeEach(async () => {
    await setupCloudDb();
    executorMock.execute.mockReset();
  });
  afterEach(() => {
    teardownCloudDb();
    vi.restoreAllMocks();
  });

  it("rejects missing, malformed, and revoked API keys without touching providers", async () => {
    const { key } = await seed();

    const missing = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        body: { model: "openai/gpt-4o", messages: [] },
      })
    );
    expect(missing.status).toBe(401);
    expect((await readJson(missing)).error.code).toBe("missing_api_key");

    const malformed = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer not-a-real-key" },
        body: { model: "openai/gpt-4o", messages: [] },
      })
    );
    expect(malformed.status).toBe(401);

    // Query-string keys are not accepted.
    const queryKey = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions?key=${key.key}`, {
        method: "POST",
        body: { model: "openai/gpt-4o", messages: [] },
      })
    );
    expect(queryKey.status).toBe(401);

    await repo.revokeApiKey(key.id);
    const revoked = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [] },
      })
    );
    expect(revoked.status).toBe(401);
    expect(executorMock.execute).not.toHaveBeenCalled();
  });

  it("completes a non-streaming chat request, decrypts provider credentials, and records usage", async () => {
    const { key, user, providers } = await seed();
    executorMock.execute.mockResolvedValue({ response: openAiCompletion("hi there") });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: {
          model: "openai/gpt-4o",
          messages: [{ role: "user", content: "hello" }],
          stream: false,
        },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const body = await readJson(res);
    expect(body.choices[0].message.content).toBe("hi there");

    expect(executorMock.execute).toHaveBeenCalledTimes(1);
    const call = executorMock.execute.mock.calls[0][0];
    expect(call.model).toBe("gpt-4o");
    expect(call.stream).toBe(false);
    expect(call.credentials.apiKey).toBe("sk-upstream-test");

    const usage = await waitFor(async () => {
      const rows = await query("SELECT * FROM cloud_usage WHERE api_key_id = $1 AND status = 'success'", [key.id]);
      return rows.rows[0] || null;
    });
    expect(usage).toBeTruthy();
    expect(usage.user_id).toBe(user.id);
    expect(usage.provider).toBe("openai");
    expect(usage.prompt_tokens).toBe(12);
    expect(usage.completion_tokens).toBe(3);
    expect(usage.endpoint).toBe("chat.completions");
    expect(usage.connection_id).toBe(providers[0].id);
  });

  it("converts Claude Messages requests to OpenAI upstream and converts the response back", async () => {
    const { key } = await seed();
    let capturedBody = null;
    executorMock.execute.mockImplementation(async (args) => {
      capturedBody = args.body;
      return { response: openAiCompletion("from claude") };
    });

    const res = await messagesRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": key.key },
        body: {
          model: "openai/gpt-4o",
          max_tokens: 128,
          messages: [{ role: "user", content: "hello" }],
        },
      })
    );
    expect(res.status).toBe(200);
    const body = await readJson(res);
    expect(body.type).toBe("message");
    expect(body.role).toBe("assistant");
    expect(body.content[0].type).toBe("text");
    expect(body.content[0].text).toBe("from claude");
    expect(body.usage).toMatchObject({ input_tokens: 12, output_tokens: 3 });
    expect(capturedBody.messages[0]).toMatchObject({ role: "user", content: "hello" });
    expect(capturedBody.stream).toBeFalsy();
  });

  it("streams SSE chunks, terminates OpenAI streams with [DONE], and records usage after completion", async () => {
    const { key } = await seed();
    const sse =
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n' +
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}\n\n' +
      "data: [DONE]\n\n";
    executorMock.execute.mockResolvedValue({ response: sseResponse(sse) });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: {
          model: "openai/gpt-4o",
          messages: [{ role: "user", content: "hi" }],
          stream: true,
        },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain('"content":"Hel"');
    expect(text).toContain('"content":"lo"');
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
    // upstream [DONE] must not produce a duplicate sentinel
    expect(text.match(/\[DONE\]/g)).toHaveLength(1);

    const usage = await waitFor(async () => {
      const rows = await query("SELECT * FROM cloud_usage WHERE api_key_id = $1 AND status = 'success'", [key.id]);
      return rows.rows[0] || null;
    });
    expect(usage).toBeTruthy();
    expect(usage.prompt_tokens).toBe(20);
    expect(usage.completion_tokens).toBe(5);
  });

  it("falls back to the next provider connection when the first returns a fallback status", async () => {
    const { key } = await seed({
      providers: [
        { provider: "openai", apiKey: "sk-first", priority: 1 },
        { provider: "openai", apiKey: "sk-second", priority: 2 },
      ],
    });
    executorMock.execute
      .mockResolvedValueOnce({
        response: new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      })
      .mockResolvedValueOnce({ response: openAiCompletion("fallback ok") });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(res.status).toBe(200);
    expect((await readJson(res)).choices[0].message.content).toBe("fallback ok");
    expect(executorMock.execute).toHaveBeenCalledTimes(2);
    expect(executorMock.execute.mock.calls[0][0].credentials.apiKey).toBe("sk-first");
    expect(executorMock.execute.mock.calls[1][0].credentials.apiKey).toBe("sk-second");
  });

  it("falls back when an upstream request fails with a network timeout", async () => {
    const { key } = await seed({
      providers: [
        { provider: "openai", apiKey: "sk-timeout", priority: 1 },
        { provider: "openai", apiKey: "sk-healthy", priority: 2 },
      ],
    });
    const timeoutError = Object.assign(new Error("connect ETIMEDOUT 1.2.3.4:443"), { code: "ETIMEDOUT" });
    executorMock.execute
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce({ response: openAiCompletion("after timeout") });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(res.status).toBe(200);
    expect((await readJson(res)).choices[0].message.content).toBe("after timeout");
    expect(executorMock.execute).toHaveBeenCalledTimes(2);
    const errorUsage = await waitFor(async () => {
      const rows = await query(
        "SELECT * FROM cloud_usage WHERE api_key_id = $1 AND status = 'error' AND error_code = 'upstream_network_error'",
        [key.id]
      );
      return rows.rows[0] || null;
    });
    expect(errorUsage).toBeTruthy();
  });

  it("falls back after an upstream 504 timeout response", async () => {
    const { key } = await seed({
      providers: [
        { provider: "openai", apiKey: "sk-gateway-timeout", priority: 1 },
        { provider: "openai", apiKey: "sk-second", priority: 2 },
      ],
    });
    executorMock.execute
      .mockResolvedValueOnce({
        response: new Response("upstream timeout", { status: 504, headers: { "content-type": "text/plain" } }),
      })
      .mockResolvedValueOnce({ response: openAiCompletion("recovered") });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(res.status).toBe(200);
    expect((await readJson(res)).choices[0].message.content).toBe("recovered");
    expect(executorMock.execute).toHaveBeenCalledTimes(2);
  });

  it("stops on client abort and does not try the next connection", async () => {
    const { key } = await seed({
      providers: [
        { provider: "openai", apiKey: "sk-abort-1", priority: 1 },
        { provider: "openai", apiKey: "sk-abort-2", priority: 2 },
      ],
    });
    const controller = new AbortController();
    controller.abort();
    executorMock.execute.mockImplementation(async () => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
        signal: controller.signal,
      })
    );
    expect(res.status).toBe(500);
    expect((await readJson(res)).error.code).toBe("gateway_error");
    expect(executorMock.execute).toHaveBeenCalledTimes(1);
    expect(executorMock.execute.mock.calls[0][0].signal.aborted).toBe(true);
  });

  it("returns a sanitized upstream error when all connections fail and never leaks the provider key", async () => {
    const { key } = await seed();
    executorMock.execute.mockResolvedValue({
      response: new Response(
        JSON.stringify({ error: { message: "invalid key sk-upstream-test and Bearer abc.def.ghi" } }),
        { status: 401, headers: { "content-type": "application/json" } }
      ),
    });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toContain("sk-upstream-test");
    expect(text).not.toContain("abc.def.ghi");
    expect(JSON.parse(text).error.message).toContain("[REDACTED");
  });

  it("converts an upstream JSON body into a single-event SSE response when stream:true was requested", async () => {
    const { key } = await seed();
    executorMock.execute.mockResolvedValue({ response: openAiCompletion("json fallback") });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }], stream: true },
      })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("json fallback");
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
  });

  it("enforces per-key rate limits durably with 429 and Retry-After", async () => {
    const { key } = await seed({ keyOptions: { rateLimitPerMin: 2 } });
    executorMock.execute.mockImplementation(async () => ({ response: openAiCompletion("ok") }));

    const send = () =>
      chatRoute.POST(
        makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${key.key}` },
          body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
        })
      );

    const first = await send();
    expect(first.status).toBe(200);
    expect(first.headers.get("x-ratelimit-limit")).toBe("2");
    expect((await send()).status).toBe(200);
    const third = await send();
    expect(third.status).toBe(429);
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await readJson(third)).error.code).toBe("rate_limit_exceeded");
    expect(executorMock.execute).toHaveBeenCalledTimes(2);
  });

  it("enforces allowed model restrictions", async () => {
    const { key } = await seed({ keyOptions: { allowedModels: ["openai/gpt-4o"] } });
    executorMock.execute.mockImplementation(async () => ({ response: openAiCompletion("ok") }));

    const allowed = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(allowed.status).toBe(200);

    const denied = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(denied.status).toBe(403);
    expect((await readJson(denied)).error.code).toBe("model_not_allowed");
  });

  it("rejects requests once the monthly budget is exhausted", async () => {
    const { key, user } = await seed({ keyOptions: { monthlyBudgetUsd: 1 } });
    await repo.insertUsage({
      userId: user.id,
      apiKeyId: key.id,
      provider: "openai",
      model: "gpt-4o",
      promptTokens: 1,
      completionTokens: 1,
      cost: 2,
      status: "success",
    });

    const res = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(res.status).toBe(402);
    expect((await readJson(res)).error.code).toBe("monthly_budget_exceeded");
    expect(executorMock.execute).not.toHaveBeenCalled();
  });

  it("resolves aliases and combos and filters models by API key restrictions", async () => {
    const { key } = await seed({
      keyOptions: { allowedModels: ["openai/*", "fast", "smart"] },
    });
    executorMock.execute.mockImplementation(async () => ({ response: openAiCompletion("aliased") }));

    await repo.upsertAlias("fast", "openai/gpt-4o-mini");
    await repo.createCombo("smart", ["openai/gpt-4o", "openai/gpt-4o-mini"]);

    const aliasRes = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "fast", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(aliasRes.status).toBe(200);
    expect(executorMock.execute.mock.calls[0][0].model).toBe("gpt-4o-mini");

    const comboRes = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "smart", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(comboRes.status).toBe(200);

    const modelsRes = await modelsRoute.GET(
      makeRequest(`${BASE}/api/cloud/v1/models`, { headers: { authorization: `Bearer ${key.key}` } })
    );
    expect(modelsRes.status).toBe(200);
    const modelsBody = await readJson(modelsRes);
    expect(modelsBody.object).toBe("list");
    const ids = modelsBody.data.map((m) => m.id);
    expect(ids).toContain("fast");
    expect(ids).toContain("smart");
    // Aliases/combos are listed; provider-owned models restricted to allow-list
    for (const id of ids) {
      if (id !== "fast" && id !== "smart") expect(id.startsWith("openai/")).toBe(true);
    }
  });

  it("returns 503 when no active provider connection exists and reports translation errors as 4xx", async () => {
    const user = await repo.createUser({ email: "empty@example.com", password: "password-12345" });
    const key = await repo.createApiKeyRecord({ userId: user.id, name: "empty" });

    const noConn = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "openai/gpt-4o", messages: [{ role: "user", content: "hi" }] },
      })
    );
    expect(noConn.status).toBe(503);
    expect((await readJson(noConn)).error.code).toBe("no_active_connection");

    const badModel = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "no-provider-prefix", messages: [] },
      })
    );
    expect(badModel.status).toBe(400);

    const unknownProvider = await chatRoute.POST(
      makeRequest(`${BASE}/api/cloud/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}` },
        body: { model: "unknown-provider/model", messages: [] },
      })
    );
    expect(unknownProvider.status).toBe(404);
    expect((await readJson(unknownProvider)).error.code).toBe("unknown_provider");
  });
});
