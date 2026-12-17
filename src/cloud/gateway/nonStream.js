// Non-streaming provider → client format conversion for the Cloud Edition.
// Mirrors the subset of open-sse's nonStreamingHandler used by the cloud
// gateway (OpenAI Chat, Claude Messages, Gemini, Ollama, Responses) without
// importing the local SQLite-backed handlers.

import { FORMATS } from "open-sse/translator/formats.js";
import { openAICompletionToClaudeMessage } from "open-sse/translator/concerns/claudeMessage.js";
import { ollamaBodyToOpenAI } from "open-sse/translator/response/ollama-to-openai.js";
import { ROLE, RESPONSES_ITEM } from "open-sse/translator/schema/index.js";

function openAICompletionToResponses(responseBody) {
  const choice = responseBody?.choices?.[0];
  if (!choice) return responseBody;
  const message = choice.message || {};
  const output = [];

  const reasoning = message.reasoning_content || message.reasoning;
  if (typeof reasoning === "string" && reasoning.length > 0) {
    output.push({
      type: RESPONSES_ITEM.REASONING,
      summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text: reasoning }],
    });
  }

  const text = typeof message.content === "string" ? message.content : "";
  if (text.length > 0) {
    output.push({
      type: RESPONSES_ITEM.MESSAGE,
      role: ROLE.ASSISTANT,
      content: [{ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: [] }],
    });
  }

  for (const tc of message.tool_calls || []) {
    const fn = tc.function || {};
    output.push({
      type: RESPONSES_ITEM.FUNCTION_CALL,
      id: `fc_${tc.id || ""}`,
      call_id: tc.id || "",
      name: fn.name || "",
      arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments || {}),
    });
  }

  const usage = responseBody.usage || {};
  const status = choice.finish_reason === "tool_calls" || choice.finish_reason === "stop"
    ? "completed"
    : (choice.finish_reason || "completed");

  return {
    id: `resp_${responseBody.id || ""}`.replace(/^resp_chatcmpl-/, "resp_"),
    object: "response",
    created_at: responseBody.created || Math.floor(Date.now() / 1000),
    model: responseBody.model || "unknown",
    status,
    background: false,
    error: null,
    output,
    usage: {
      input_tokens: usage.prompt_tokens || usage.input_tokens || 0,
      output_tokens: usage.completion_tokens || usage.output_tokens || 0,
      total_tokens: usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
    },
  };
}

function geminiBodyToOpenAI(responseBody) {
  const response = responseBody.response || responseBody;
  const candidate = response?.candidates?.[0];
  if (!candidate) return responseBody;
  const content = candidate.content;
  const usage = response.usageMetadata || responseBody.usageMetadata;
  let textContent = "";
  let reasoningContent = "";
  const toolCalls = [];

  for (const part of content?.parts || []) {
    if (part.thought === true && part.text) reasoningContent += part.text;
    else if (part.text !== undefined) textContent += part.text;
    if (part.functionCall) {
      toolCalls.push({
        id: `call_${part.functionCall.name}_${Date.now()}_${toolCalls.length}`,
        type: "function",
        function: {
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args || {}),
        },
      });
    }
  }

  const message = { role: "assistant" };
  if (textContent) message.content = textContent;
  if (reasoningContent) message.reasoning_content = reasoningContent;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  if (!message.content && !message.tool_calls) message.content = "";

  let finishReason = (candidate.finishReason || "stop").toLowerCase();
  if (finishReason === "stop" && toolCalls.length > 0) finishReason = "tool_calls";

  const result = {
    id: `chatcmpl-${response.responseId || Date.now()}`,
    object: "chat.completion",
    created: Math.floor(new Date(response.createTime || Date.now()).getTime() / 1000),
    model: response.modelVersion || "gemini",
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };
  if (usage) {
    result.usage = {
      prompt_tokens: (usage.promptTokenCount || 0) + (usage.thoughtsTokenCount || 0),
      completion_tokens: usage.candidatesTokenCount || 0,
      total_tokens: usage.totalTokenCount || 0,
    };
  }
  return result;
}

function claudeBodyToOpenAI(responseBody) {
  // Some providers configured as Claude return OpenAI-shaped bodies.
  if (responseBody.choices || (responseBody.content && !Array.isArray(responseBody.content))) {
    return responseBody;
  }
  let textContent = "";
  let thinkingContent = "";
  const toolCalls = [];
  for (const block of responseBody.content || []) {
    if (block.type === "text") textContent += block.text ?? "";
    else if (block.type === "thinking") thinkingContent += block.thinking || "";
    else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: { name: block.name, arguments: JSON.stringify(block.input || {}) },
      });
    }
  }
  const message = { role: "assistant" };
  if (textContent) message.content = textContent;
  if (thinkingContent) message.reasoning_content = thinkingContent;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  if (!message.content && !message.tool_calls) message.content = "";

  let finishReason = responseBody.stop_reason || "stop";
  if (finishReason === "end_turn") finishReason = "stop";
  if (finishReason === "tool_use") finishReason = "tool_calls";

  const result = {
    id: `chatcmpl-${responseBody.id || Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: responseBody.model || "claude",
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };
  if (responseBody.usage) {
    result.usage = {
      prompt_tokens: responseBody.usage.input_tokens || 0,
      completion_tokens: responseBody.usage.output_tokens || 0,
      total_tokens: (responseBody.usage.input_tokens || 0) + (responseBody.usage.output_tokens || 0),
    };
  }
  return result;
}

export function translateNonStreamingBody(responseBody, targetFormat, sourceFormat) {
  if (targetFormat === sourceFormat) return responseBody;
  if (targetFormat === FORMATS.OPENAI) {
    if (sourceFormat === FORMATS.OPENAI_RESPONSES) return openAICompletionToResponses(responseBody);
    if (sourceFormat === FORMATS.CLAUDE) return openAICompletionToClaudeMessage(responseBody);
    return responseBody;
  }
  if (
    targetFormat === FORMATS.GEMINI ||
    targetFormat === FORMATS.ANTIGRAVITY ||
    targetFormat === FORMATS.GEMINI_CLI ||
    targetFormat === FORMATS.VERTEX
  ) {
    return geminiBodyToOpenAI(responseBody);
  }
  if (targetFormat === FORMATS.CLAUDE) return claudeBodyToOpenAI(responseBody);
  if (targetFormat === FORMATS.OLLAMA) return ollamaBodyToOpenAI(responseBody);
  return responseBody;
}

export function extractUsageFromResponseBody(body, targetFormat) {
  if (!body || typeof body !== "object") return null;
  if (body.usage && typeof body.usage === "object") {
    const u = body.usage;
    const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
    const completion = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
    if (prompt || completion) return { prompt_tokens: prompt, completion_tokens: completion };
  }
  if (targetFormat === FORMATS.CLAUDE && body.type === "message" && body.usage) {
    return {
      prompt_tokens: Number(body.usage.input_tokens) || 0,
      completion_tokens: Number(body.usage.output_tokens) || 0,
    };
  }
  if (body.usageMetadata) {
    const u = body.usageMetadata;
    return {
      prompt_tokens: Number(u.promptTokenCount) || 0,
      completion_tokens: Number(u.candidatesTokenCount) || 0,
    };
  }
  return null;
}
