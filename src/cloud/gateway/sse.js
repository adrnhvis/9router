// Cloud-edition SSE transformer.
//
// Reuses open-sse's request/response translators (translateResponse/initState)
// and pure stream/usage helpers, but implements its own streaming loop so the
// cloud gateway has zero dependency on the local SQLite usage DB.

import { FORMATS } from "open-sse/translator/formats.js";
import { translateResponse, initState } from "open-sse/translator/index.js";
import { parseSSELine, hasValuableContent, formatSSE } from "open-sse/utils/streamHelpers.js";
import {
  extractUsage,
  mergeUsage,
  hasValidUsage,
  estimateUsage,
  addBufferToUsage,
  filterUsageForFormat,
} from "open-sse/utils/usageTracking.js";
import {
  getOpenAIResponsesEventName,
  isOpenAIResponsesTerminalEvent,
  formatIncompleteOpenAIResponsesStreamFailure,
} from "open-sse/utils/responsesStreamHelpers.js";

const encoder = new TextEncoder();

function accumulateContent(parsed, counters) {
  if (parsed.delta?.text) {
    counters.contentLength += parsed.delta.text.length;
  }
  if (parsed.delta?.thinking) {
    counters.contentLength += parsed.delta.thinking.length;
  }
  const delta = parsed.choices?.[0]?.delta;
  if (delta?.content && typeof delta.content === "string") {
    counters.contentLength += delta.content.length;
  }
  if (delta?.reasoning_content && typeof delta.reasoning_content === "string") {
    counters.contentLength += delta.reasoning_content.length;
  }
  const parts = parsed.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (typeof part?.text === "string") counters.contentLength += part.text.length;
    }
  }
}

function shouldEmitDone(sourceFormat) {
  return (
    sourceFormat === FORMATS.OPENAI ||
    sourceFormat === FORMATS.OPENAI_RESPONSES ||
    sourceFormat === FORMATS.OPENAI_RESPONSE
  );
}

export function createCloudSSEStream({
  upstreamBody,
  targetFormat,
  sourceFormat,
  provider,
  model,
  requestBody,
  onComplete,
}) {
  const state = {
    ...initState(sourceFormat),
    provider,
    targetFormat,
  };
  const counters = { contentLength: 0 };
  let finalized = false;
  let reader = null;
  let currentOpenAIResponsesEvent = null;
  let openAIResponsesTerminalSeen = false;
  let doneSent = false;

  const finalize = () => {
    if (finalized) return;
    finalized = true;
    let usage = state.usage;
    if (!hasValidUsage(usage) && counters.contentLength > 0) {
      usage = estimateUsage(requestBody, counters.contentLength, sourceFormat);
      state.usage = usage;
    }
    try {
      onComplete?.({ usage: usage || null, contentLength: counters.contentLength });
    } catch {
      // Usage callbacks must never break the stream.
    }
  };

  return new ReadableStream({
    async start(controller) {
      const decoder = new TextDecoder("utf-8", { fatal: false });
      let buffer = "";

      const emitItem = (item) => {
        if (item === null || item === undefined) return;
        if (!hasValuableContent(item, sourceFormat)) return;
        const isFinishChunk = item.type === "message_delta" || item.choices?.[0]?.finish_reason;
        if (state.finishReason && isFinishChunk && !hasValidUsage(item.usage) && counters.contentLength > 0) {
          const estimated = estimateUsage(requestBody, counters.contentLength, sourceFormat);
          item.usage = filterUsageForFormat(estimated, sourceFormat);
          state.usage = estimated;
        } else if (state.finishReason && isFinishChunk && state.usage) {
          item.usage = filterUsageForFormat(addBufferToUsage(state.usage), sourceFormat);
        }
        controller.enqueue(encoder.encode(formatSSE(item, sourceFormat)));
      };

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const isResponsesStream = targetFormat === FORMATS.OPENAI_RESPONSES;
        if (isResponsesStream && trimmed.startsWith("event:")) {
          currentOpenAIResponsesEvent = trimmed.slice(6).trim();
          return;
        }
        const parsed = parseSSELine(trimmed, targetFormat);
        if (!parsed) return;
        if (isResponsesStream) {
          const eventName = getOpenAIResponsesEventName(currentOpenAIResponsesEvent, parsed);
          if (isOpenAIResponsesTerminalEvent(eventName, parsed)) openAIResponsesTerminalSeen = true;
          currentOpenAIResponsesEvent = null;
        }
        if (parsed.done && targetFormat !== FORMATS.OLLAMA) {
          return;
        }
        accumulateContent(parsed, counters);
        const extracted = extractUsage(parsed);
        if (extracted) state.usage = mergeUsage(state.usage, extracted);

        const translated = translateResponse(targetFormat, sourceFormat, parsed, state);
        if (Array.isArray(translated)) {
          for (const item of translated) emitItem(item);
        }
      };

      try {
        const body = upstreamBody;
        if (body && typeof body.getReader === "function") {
          reader = body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            for (const line of lines) handleLine(line);
          }
        } else if (typeof body === "string") {
          buffer = body;
        }
        const remainder = decoder.decode();
        if (remainder) buffer += remainder;
        if (buffer.trim()) handleLine(buffer);

        // Flush deferred translator output (e.g. Responses completion events).
        const flushed = translateResponse(targetFormat, sourceFormat, null, state);
        if (Array.isArray(flushed)) {
          for (const item of flushed) emitItem(item);
        }

        const keepsResponses = targetFormat === FORMATS.OPENAI_RESPONSES && sourceFormat === FORMATS.OPENAI_RESPONSES;
        if (keepsResponses && !openAIResponsesTerminalSeen) {
          controller.enqueue(encoder.encode(formatIncompleteOpenAIResponsesStreamFailure()));
        }
        if (shouldEmitDone(sourceFormat) && !doneSent) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          doneSent = true;
        }
        finalize();
        controller.close();
      } catch (error) {
        finalize();
        try {
          controller.error(error);
        } catch {
          // controller already closed/cancelled
        }
      }
    },
    cancel(reason) {
      if (reader) {
        reader.cancel(reason).catch(() => {});
      }
      finalize();
    },
  });
}
