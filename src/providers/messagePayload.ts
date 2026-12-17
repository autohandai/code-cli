/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Outbound message normalization for OpenAI-compatible chat endpoints.
 *
 * Aggregators forward conversation history to the upstream provider largely
 * unchanged, so shapes OpenAI tolerates but Anthropic rejects surface as an
 * opaque `400 Provider returned error`. Context compaction, cropping, and
 * interrupted turns all leave history in one of those shapes, so it is repaired
 * on the way out rather than depended upon upstream.
 */

import type { LLMToolCall, MultimodalMessage } from "../types.js";

export const EMPTY_TOOL_RESULT_PLACEHOLDER = "(no output)";
export const UNANSWERED_TOOL_CALL_PLACEHOLDER =
  "Tool result unavailable — this call was dropped from the conversation history.";
export const OMITTED_IMAGE_INPUT_PLACEHOLDER =
  "[Image input omitted because this provider does not support image inputs.]";

/**
 * Convert OpenAI-style multimodal content into the string-only form required
 * by local and gateway transports that do not accept image content parts.
 */
export function toTextOnlyContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return "";
  }

  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object" || !("type" in part)) {
      continue;
    }

    if (part.type === "text" && "text" in part && typeof part.text === "string") {
      parts.push(part.text);
      continue;
    }

    if (part.type === "image_url") {
      parts.push(OMITTED_IMAGE_INPUT_PLACEHOLDER);
    }
  }

  return parts.join("\n");
}

export interface NormalizeOutboundMessagesOptions {
  /**
   * Convert message content for this transport, e.g. flattening multimodal
   * parts to text when the target model has no image input. Defaults to
   * passing content through unchanged.
   */
  transformContent?: (content: MultimodalMessage["content"]) => unknown;
  /**
   * How to handle a tool result whose tool call is no longer in history.
   * `drop` (default) removes it; `recover` re-homes it so its content survives.
   */
  orphanedToolResults?: "drop" | "recover";
  /** Builds the replacement message when `orphanedToolResults` is `recover`. */
  recoverOrphanedToolResult?: (message: MultimodalMessage) => Record<string, unknown>;
  /**
   * Preserve `reasoning_content` on assistant messages within the current turn
   * (after the last real user message). Defaults to `true`.
   */
  preserveReasoningContent?: boolean;
}

export function isBlankContent(content: unknown): boolean {
  if (typeof content === "string") {
    return !content.trim();
  }
  if (Array.isArray(content)) {
    return content.length === 0;
  }
  return content === null || content === undefined;
}

function hasValidToolArguments(call: LLMToolCall): boolean {
  try {
    const argumentsValue: unknown = JSON.parse(call.function.arguments);
    return typeof argumentsValue === "object" && argumentsValue !== null && !Array.isArray(argumentsValue);
  } catch {
    return false;
  }
}

export function normalizeToolCallHistory(messages: readonly MultimodalMessage[]): MultimodalMessage[] {
  const normalized: MultimodalMessage[] = [];
  const invalidCalls = new Map<string, string>();
  let recoveredResults: MultimodalMessage[] = [];
  const flushRecoveredResults = (): void => {
    normalized.push(...recoveredResults);
    recoveredResults = [];
  };

  for (const message of messages) {
    if (message.role === "tool") {
      const invalidName = message.tool_call_id ? invalidCalls.get(message.tool_call_id) : undefined;
      if (invalidName !== undefined) {
        recoveredResults.push({
          role: "user",
          content: `[Recovered tool result: ${invalidName}; historical arguments were invalid]\n${toTextOnlyContent(message.content)}`,
        });
      } else {
        normalized.push(message);
      }
      continue;
    }

    flushRecoveredResults();
    if (message.role !== "assistant" || !message.tool_calls?.length) {
      normalized.push(message);
      continue;
    }

    const validCalls = message.tool_calls.filter(hasValidToolArguments);
    if (validCalls.length === message.tool_calls.length) {
      normalized.push(message);
      continue;
    }
    const validSet = new Set(validCalls);
    const invalidNames: string[] = [];
    for (const call of message.tool_calls) {
      if (validSet.has(call)) continue;
      invalidCalls.set(call.id, call.function.name);
      invalidNames.push(call.function.name);
    }
    const notice = `[Historical tool calls omitted from native replay because their arguments were not valid JSON objects: ${invalidNames.join(", ")}.]`;
    const content = Array.isArray(message.content)
      ? [...message.content, { type: "text" as const, text: notice }]
      : [message.content, notice].filter(Boolean).join("\n");
    normalized.push({
      ...message,
      content,
      tool_calls: validCalls.length ? validCalls : undefined,
    });
  }
  flushRecoveredResults();
  return normalized;
}

/** Keep runtime context at its conversation position instead of moving it into the cached prefix. */
export function normalizePromptRoles(messages: readonly MultimodalMessage[]): MultimodalMessage[] {
  const normalized: MultimodalMessage[] = [];
  const leading: string[] = [];
  const currentContext: MultimodalMessage[] = [];
  let inConversation = false;
  for (const message of messages) {
    if (message.role === 'system' && message.runtimeContextKey) {
      currentContext.push({ role: 'user', content: `<autohand-context>\n${toTextOnlyContent(message.content)}\n</autohand-context>` });
      continue;
    }
    if (message.role === 'system' && !inConversation) {
      const text = toTextOnlyContent(message.content);
      if (text.trim()) leading.push(text);
      continue;
    }
    if (!inConversation) {
      if (leading.length) normalized.push({ role: 'system', content: leading.join('\n\n') });
      if (message.role === 'assistant') {
        normalized.push({ role: 'user', content: '[Continue from the following conversation history.]' });
      }
      inConversation = true;
    }
    normalized.push(message.role === 'system'
      ? { role: 'user', content: `<autohand-context>\n${toTextOnlyContent(message.content)}\n</autohand-context>` }
      : message);
  }
  if (!inConversation && leading.length) normalized.push({ role: 'system', content: leading.join('\n\n') });
  return [...normalized, ...currentContext];
}

function readReasoningContent(message: MultimodalMessage): string | undefined {
  if (message.role !== "assistant") {
    return undefined;
  }
  const direct = (message as MultimodalMessage & { reasoning_content?: unknown }).reasoning_content;
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct;
  }
  if (!message.reasoningBlocks?.length) {
    return undefined;
  }
  const parts: string[] = [];
  for (const block of message.reasoningBlocks) {
    if (
      block.type === "reasoning_content"
      && typeof block.reasoning_content === "string"
      && block.reasoning_content.trim().length > 0
    ) {
      parts.push(block.reasoning_content);
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function toOutboundMessage(
  message: MultimodalMessage,
  transformContent: (content: MultimodalMessage["content"]) => unknown,
  includeReasoningContent: boolean,
): Record<string, unknown> {
  const outbound: Record<string, unknown> = {
    role: message.role,
    content: transformContent(message.content),
  };

  if (message.role === "tool" && message.tool_call_id) {
    outbound.tool_call_id = message.tool_call_id;
  }

  if (message.role === "assistant" && message.tool_calls?.length) {
    outbound.tool_calls = message.tool_calls;
    // OpenAI-shaped clients send `null`, not `""`, for a tool-only assistant
    // turn. Aggregators translate an empty string into an empty text block,
    // which Anthropic rejects as a malformed request.
    if (isBlankContent(outbound.content)) {
      outbound.content = null;
    }
  }

  if (includeReasoningContent) {
    const reasoningContent = readReasoningContent(message);
    if (reasoningContent !== undefined) {
      outbound.reasoning_content = reasoningContent;
    }
  }

  if (message.role === "tool" && isBlankContent(outbound.content)) {
    outbound.content = EMPTY_TOOL_RESULT_PLACEHOLDER;
  }

  // Some providers use `name` for tool/function context.
  if (message.name) {
    outbound.name = message.name;
  }

  return outbound;
}

/**
 * Repair conversation history into a payload every upstream provider accepts:
 *
 * - blank turns that carry neither text nor tool calls are dropped
 * - blank tool results become a placeholder rather than an empty content block
 * - tool results with no matching tool call are dropped (or recovered)
 * - tool calls whose results were cropped away get a synthetic result
 * - the conversation never opens on an assistant turn
 */
export function normalizeOutboundMessages(
  messages: MultimodalMessage[],
  options: NormalizeOutboundMessagesOptions = {},
): Record<string, unknown>[] {
  const preserveReasoningContent = options.preserveReasoningContent !== false;
  // Locate the last real user turn before normalizePromptRoles turns system/runtime
  // context entries into trailing user messages.
  let lastRealUser: MultimodalMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastRealUser = messages[i];
      break;
    }
  }
  messages = normalizePromptRoles(normalizeToolCallHistory(messages));
  const turnStartIndex = lastRealUser ? messages.lastIndexOf(lastRealUser) : -1;
  const transformContent = options.transformContent ?? ((content) => content);
  const knownToolCallIds = new Set<string>();
  const answeredToolCallIds = new Set<string>();

  for (const message of messages) {
    if (message.role === "assistant" && message.tool_calls?.length) {
      for (const call of message.tool_calls) {
        if (call.id) knownToolCallIds.add(call.id);
      }
    }
    if (message.role === "tool" && message.tool_call_id) {
      answeredToolCallIds.add(message.tool_call_id);
    }
  }

  const outbound: Record<string, unknown>[] = [];
  const emittedToolCallIds = new Set<string>();
  // Synthetic results are appended after the turn's real results so the
  // recovered history still reads in the order the tools actually ran.
  let backfill: Record<string, unknown>[] = [];
  const flushBackfill = (): void => {
    if (backfill.length) {
      outbound.push(...backfill);
      backfill = [];
    }
  };

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "tool") {
      const isOrphaned = !message.tool_call_id || !knownToolCallIds.has(message.tool_call_id);
      if (!isOrphaned) {
        outbound.push(toOutboundMessage(message, transformContent, false));
        continue;
      }
      if (options.orphanedToolResults !== "recover" || isBlankContent(message.content)) {
        continue;
      }
      flushBackfill();
      outbound.push(
        options.recoverOrphanedToolResult?.(message) ?? {
          role: "user",
          content: String(message.content),
        },
      );
      continue;
    }

    flushBackfill();

    const hasToolCalls = message.role === "assistant" && Boolean(message.tool_calls?.length);
    if (!hasToolCalls && isBlankContent(message.content)) {
      continue;
    }

    const includeReasoningContent = preserveReasoningContent && index > turnStartIndex;
    outbound.push(toOutboundMessage(message, transformContent, includeReasoningContent));

    if (!hasToolCalls) {
      continue;
    }
    for (const call of message.tool_calls ?? []) {
      if (!call.id || emittedToolCallIds.has(call.id)) continue;
      emittedToolCallIds.add(call.id);
      if (answeredToolCallIds.has(call.id)) continue;
      backfill.push({
        role: "tool",
        tool_call_id: call.id,
        content: UNANSWERED_TOOL_CALL_PLACEHOLDER,
      });
    }
  }
  flushBackfill();

  // An assistant turn cannot open a conversation.
  while (outbound.length && outbound[0]?.role !== "user" && outbound[0]?.role !== "system") {
    outbound.shift();
  }

  return outbound;
}
