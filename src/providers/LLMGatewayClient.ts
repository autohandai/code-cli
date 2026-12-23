/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { assistantOutput, generatedImageContent } from './assistantImages.js';
import type {
  LLMRequest,
  LLMResponse,
  LLMToolCall,
  LLMGatewaySettings,
  NetworkSettings,
  FunctionDefinition,
  MultimodalMessage,
} from "../types.js";
import { callingSurface } from "../clientSurface.js";
import { joinReasoning, splitInlineThinking } from "./inlineThinking.js";
import { ApiError, classifyApiError, readContentBlockedError, stripHtmlFromBody, waitForProviderRetry } from "./errors.js";
import { normalizeOutboundMessages, toTextOnlyContent } from "./messagePayload.js";
import { normalizeLLMUsage } from "./usage.js";
import { readOpenAIEventStream } from "./openAIEventStream.js";
import { buildChatTemplateKwargs, coerceErrorDetail } from "./openAICompatibleShared.js";
import { normalizeProviderFinishReason } from "./finishReason.js";
import { recordRateLimitHeaders } from './rateLimitHeaders.js';

/**
 * Sanitize messages for API consumption.
 * Only includes fields expected by OpenAI-compatible APIs:
 * - role, content (always)
 * - tool_call_id (for tool messages)
 * - tool_calls (for assistant messages)
 * - name (for function messages, optional)
 * Excludes internal fields like priority, metadata.
 */
/**
 * The gateway fronts several upstream providers, including Claude models that
 * reject the loose turn shapes OpenAI tolerates. Shared repair handles those;
 * the gateway keeps its own recovery for orphaned tool observations so their
 * content stays in context instead of being dropped.
 */
function sanitizeMessages(
  messages: MultimodalMessage[],
  supportsImageInput: boolean,
  preserveReasoningContent: boolean,
): Record<string, unknown>[] {
  return normalizeOutboundMessages(messages, {
    transformContent: supportsImageInput ? (content) => content : toTextOnlyContent,
    preserveReasoningContent,
    orphanedToolResults: "recover",
    recoverOrphanedToolResult: (message) => {
      const label = message.name ? `: ${message.name}` : "";
      return {
        role: "user",
        content: `[Recovered Tool Result${label}]\n${toTextOnlyContent(message.content)}`,
      };
    },
  });
}

const DEFAULT_BASE_URL = "https://api.llmgateway.io/v1";
const DEFAULT_MAX_RETRIES = 3;
const MAX_ALLOWED_RETRIES = 5;
const DEFAULT_RETRY_DELAY = 1000;
const DEFAULT_TIMEOUT = 30000;
/**
 * Buffered completions may withhold headers until generation finishes. Give them
 * a larger header budget; streamed completions use a separate idle timeout after
 * headers arrive, so ongoing generation can outlast this budget. Worker CPU limits
 * do not bound time spent waiting for inference.
 */
const COMPLETION_TIMEOUT = 300_000;

/**
 * Attribution sent to gateways other than Autohand AI. LLM Gateway rejects the whole request
 * unless x-source holds only letters, digits, hyphens, dots and slashes.
 */
export const EXTERNAL_SOURCE_TAG = "autohand.ai";

export interface LLMGatewayCompatibleErrorLabels {
  serviceName: string;
  credentialName: string;
  accountName: string;
  statusUrl?: string;
}

export interface LLMGatewayStreamTimeouts {
  /** Timeout (ms) waiting for response headers and the first streamed chunk (e.g. local model prefill). */
  firstTokenTimeoutMs?: number;
  /** Idle timeout (ms) between subsequent streamed chunks once streaming has started. */
  idleTimeoutMs?: number;
}

/**
 * Wait for the first chunk of a streaming response using a dedicated first-token
 * timeout (for long local-model prefill) before handing off to the inter-token
 * stream reader with a shorter idle timeout.
 */
async function awaitFirstStreamChunk(
  response: Response,
  firstTokenTimeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  if (!response.body) {
    return response;
  }

  const reader = response.body.getReader();
  const abort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) {
    abort();
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let firstChunk: Awaited<ReturnType<typeof reader.read>>;
  try {
    signal?.throwIfAborted();
    firstChunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(
            new ApiError(
              `Request timed out waiting for first streamed token (${Math.round(firstTokenTimeoutMs / 1000)}s).`,
              "timeout",
              0,
              false,
            ),
          );
          void reader.cancel().catch(() => undefined);
        }, firstTokenTimeoutMs);
      }),
    ]);
    signal?.throwIfAborted();
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    if (signal?.aborted) {
      throw new ApiError("Request aborted.", "cancelled", 0, false);
    }
    throw error;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
    signal?.removeEventListener("abort", abort);
  }

  let firstChunkSent = firstChunk.done;
  let readerReleased = firstChunk.done;
  if (firstChunk.done) {
    reader.releaseLock();
  }

  const releaseReader = (): void => {
    if (!readerReleased) {
      readerReleased = true;
      reader.releaseLock();
    }
  };

  const passthrough = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!firstChunkSent) {
        firstChunkSent = true;
        if (firstChunk.value !== undefined) {
          controller.enqueue(firstChunk.value);
        }
        return;
      }
      if (readerReleased) {
        controller.close();
        return;
      }
      try {
        const next = await reader.read();
        if (next.done) {
          releaseReader();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (err) {
        releaseReader();
        controller.error(err);
      }
    },
    cancel(reason) {
      if (readerReleased) {
        return;
      }
      return reader.cancel(reason).catch(() => undefined).finally(() => {
        releaseReader();
      });
    },
  });

  return new Response(passthrough, {
    status: response.status || 200,
    statusText: response.statusText,
    headers: response.headers,
  });
}

const DEFAULT_ERROR_LABELS: LLMGatewayCompatibleErrorLabels = {
  serviceName: "LLM Gateway",
  credentialName: "LLM Gateway API key",
  accountName: "LLM Gateway account",
};

/** User-friendly error messages that hide raw provider errors */
function buildFriendlyErrors(labels: LLMGatewayCompatibleErrorLabels): Record<string, string> {
  return {
    invalid_request: "The request was malformed and could not be processed.",
    context_overflow: "The conversation is too long for this model. Try /undo to remove recent turns or /new to start fresh.",
    model_not_found: `${labels.serviceName} could not find the requested model. Use /model to select a different one.`,
    auth_failed: `Authentication failed. Please verify your ${labels.credentialName} in ~/.autohand/config.json.`,
    payment_required: `Payment required. Please check your ${labels.accountName} balance or billing settings.`,
    access_denied: `Access denied. Your ${labels.credentialName} may not have permission for this model.`,
    rate_limited: "Rate limit exceeded. Please wait a moment and try again, or choose a different model.",
    server_error: `The ${labels.serviceName} service is temporarily unavailable. Please try again later.${labels.statusUrl === undefined ? "" : ` Service status: ${labels.statusUrl}`}`,
    timeout: `The request timed out. The ${labels.serviceName} service may be experiencing high load.`,
  };
}

function isTransientUpstreamProviderFailure(detail: string): boolean {
  try {
    const body = JSON.parse(detail) as unknown;
    if (!Array.isArray(body)) return false;
    return body.some((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const record = entry as Record<string, unknown>;
      return (record.code === 2005 || record.code === "2005")
        && record.message === "Failed to get response from provider";
    });
  } catch {
    return false;
  }
}

const MAX_PLAIN_ERROR_DETAIL_CHARS = 500;
const MAX_ERROR_MARKUP_CHARS = 16_384;

/** Proxy error pages can be whole HTML documents, so keep only their leading text. */
function plainErrorDetail(body: string): string {
  const markup = body
    .replace(/<(style|script)\b[\s\S]*?(?:<\/\1>|$)/gi, " ")
    .slice(0, MAX_ERROR_MARKUP_CHARS);
  return stripHtmlFromBody(markup)
    .trim()
    .slice(0, MAX_PLAIN_ERROR_DETAIL_CHARS);
}

interface StructuredGatewayError {
  type?: string;
  message?: string;
  scope?: string;
  resetAt?: number;
  upgradeUrl?: string;
  resetUrl?: string;
}

function structuredGatewayError(value: unknown): StructuredGatewayError | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const rawError = body.error;
  if (!rawError || typeof rawError !== "object" || Array.isArray(rawError)) return undefined;
  const error = rawError as Record<string, unknown>;
  return {
    ...(typeof error.type === "string" ? { type: error.type } : {}),
    ...(typeof error.message === "string" ? { message: error.message } : {}),
    ...(typeof error.scope === "string" ? { scope: error.scope } : {}),
    ...(typeof error.resetAt === "number"
      && Number.isSafeInteger(error.resetAt)
      && error.resetAt > 0
      ? { resetAt: error.resetAt }
      : {}),
    ...(typeof error.upgradeUrl === "string" ? { upgradeUrl: error.upgradeUrl } : {}),
    ...(typeof error.resetUrl === "string" ? { resetUrl: error.resetUrl } : {}),
  };
}

const AUTOHAND_QUOTA_SCOPE_LABELS = {
  window_5h: "5-hour request quota",
  window_24h: "24-hour request quota",
  window_week: "weekly request quota",
  window_month: "monthly request quota",
} as const;

const AUTOHAND_TOKEN_THROUGHPUT_SCOPE_LABELS = {
  input_tpm: "uncached input-token throughput",
  output_tpm: "output-token throughput",
} as const;

type AutohandQuotaScope = keyof typeof AUTOHAND_QUOTA_SCOPE_LABELS;
type AutohandTokenThroughputScope = keyof typeof AUTOHAND_TOKEN_THROUGHPUT_SCOPE_LABELS;
type AutohandRateLimitScope = AutohandQuotaScope | AutohandTokenThroughputScope | "rpm";

class AutohandRateLimitError extends ApiError {
  readonly scope: AutohandRateLimitScope;

  constructor(
    message: string,
    httpStatus: number,
    retryable: boolean,
    scope: AutohandRateLimitScope,
    retryAfterMs?: number,
    rawDetail?: string,
  ) {
    super(message, "rate_limited", httpStatus, retryable, retryAfterMs, rawDetail);
    this.scope = scope;
  }
}

function isAutohandQuotaScope(value: string | undefined): value is AutohandQuotaScope {
  return value === "window_5h" || value === "window_24h" || value === "window_week" || value === "window_month";
}

function isAutohandTokenThroughputScope(value: string | undefined): value is AutohandTokenThroughputScope {
  return value === "input_tpm" || value === "output_tpm";
}

function formatResetDistance(resetAtMs: number, nowMs: number): string {
  const minutes = Math.max(1, Math.ceil((resetAtMs - nowMs) / 60_000));
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const remainingMinutes = minutes % 60;
  const parts = [
    ...(days > 0 ? [`${days}d`] : []),
    ...(hours > 0 ? [`${hours}h`] : []),
    ...(remainingMinutes > 0 ? [`${remainingMinutes}m`] : []),
  ];
  return parts.join(" ") || "less than a minute";
}

function formatAutohandQuotaReset(resetAtSeconds: number | undefined): string {
  if (resetAtSeconds === undefined) {
    return "Reset time is temporarily unavailable. Run /usage to refresh your quota.";
  }

  const resetAtMs = resetAtSeconds * 1000;
  const resetAt = new Date(resetAtMs);
  if (!Number.isFinite(resetAt.getTime())) {
    return "Reset time is temporarily unavailable. Run /usage to refresh your quota.";
  }

  const configuredTimeZone = resolveConfiguredTimeZone();
  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    ...(configuredTimeZone ? { timeZone: configuredTimeZone } : {}),
  });
  const timeZone = formatter.resolvedOptions().timeZone || "local time";
  return `Resets ${formatter.format(resetAt)} (${timeZone}) · in ${formatResetDistance(resetAtMs, Date.now())}.`;
}

/**
 * Honors a TZ override explicitly: worker threads inherit the process zone and
 * ignore later TZ changes, so relying on the ICU default would render reset
 * times in the wrong zone. Unusable values fall back to the runtime default.
 */
function resolveConfiguredTimeZone(): string | undefined {
  const configured = process.env.TZ?.trim();
  if (!configured) return undefined;
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: configured }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

function buildAutohandQuotaMessage(error: StructuredGatewayError): string {
  const scope = error.scope as AutohandQuotaScope;
  const upgradeUrl = trustedAutohandUpgradeUrl(error.upgradeUrl);
  const upgradeMessage = upgradeUrl
    ? `\nUpgrade your Autohand Code plan for more usage: ${upgradeUrl}`
    : "";
  const resetUrl = ['window_5h', 'window_24h', 'window_week'].includes(error.scope ?? '')
    ? trustedAutohandResetUrl(error.resetUrl)
    : undefined;
  const resetMessage = resetUrl
    ? `\nSkip the wait: use 100 reset credits to reset this window now. Packs start at US$10: ${resetUrl}`
    : '';
  return `Autohand AI ${AUTOHAND_QUOTA_SCOPE_LABELS[scope]} reached.`
    + `\n${error.message ?? "Your current request quota is exhausted."}`
    + `\n${formatAutohandQuotaReset(error.resetAt)}`
    + upgradeMessage
    + resetMessage;
}

function trustedAutohandResetUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.origin === 'https://console.autohand.ai' && url.pathname === '/billing'
      && !url.username && !url.password && !url.hash ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function buildAutohandTokenThroughputMessage(error: StructuredGatewayError): string {
  const scope = error.scope as AutohandTokenThroughputScope;
  const upgradeUrl = trustedAutohandUpgradeUrl(error.upgradeUrl);
  const upgradeMessage = upgradeUrl
    ? `\nUpgrade your Autohand Code plan for more usage: ${upgradeUrl}`
    : "";
  return `Autohand AI ${AUTOHAND_TOKEN_THROUGHPUT_SCOPE_LABELS[scope]} reached.`
    + `\n${error.message ?? "Your token throughput is exhausted for this minute."}`
    + upgradeMessage;
}

function trustedAutohandUpgradeUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "console.autohand.ai"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export class LLMGatewayClient {
  private readonly apiKey: string;
  private readonly accountId?: string;
  private readonly baseUrl: string;
  private defaultModel: string;
  private readonly maxRetries: number;
  private readonly retryDelay: number;
  private readonly timeout: number;
  private readonly streamFirstTokenTimeoutMs: number;
  private readonly streamIdleTimeoutMs: number;
  private readonly errorLabels: LLMGatewayCompatibleErrorLabels;
  private readonly reasoningEffort?: LLMGatewaySettings["reasoningEffort"];
  private readonly supportsImageInput: boolean;
  private readonly supportsPromptCacheKey: boolean;

  constructor(
    settings: LLMGatewaySettings,
    networkSettings?: NetworkSettings,
    errorLabels: LLMGatewayCompatibleErrorLabels = DEFAULT_ERROR_LABELS,
    private readonly inferenceProvider: 'autohandai' | 'external' = 'external',
    streamTimeouts?: LLMGatewayStreamTimeouts,
  ) {
    this.apiKey = settings.apiKey ?? "";
    this.accountId = settings.accountId;
    this.baseUrl = settings.baseUrl ?? DEFAULT_BASE_URL;
    this.defaultModel = settings.model;
    this.reasoningEffort = settings.reasoningEffort;
    this.supportsImageInput = settings.supportsImageInput ?? false;
    this.supportsPromptCacheKey = settings.supportsPromptCacheKey ?? false;
    this.errorLabels = errorLabels;

    // Network settings with sensible defaults and max limits
    const configuredRetries =
      networkSettings?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.maxRetries = Math.min(
      Math.max(0, configuredRetries),
      MAX_ALLOWED_RETRIES
    );
    this.retryDelay = networkSettings?.retryDelay ?? DEFAULT_RETRY_DELAY;
    this.timeout = networkSettings?.timeout ?? DEFAULT_TIMEOUT;
    this.streamFirstTokenTimeoutMs = streamTimeouts?.firstTokenTimeoutMs ?? this.timeout;
    this.streamIdleTimeoutMs = streamTimeouts?.idleTimeoutMs ?? this.timeout;
  }

  setDefaultModel(model: string): void {
    this.defaultModel = model;
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const payload = this.buildPayload(request);

    // Add function calling support if tools are provided
    if (request.tools && request.tools.length > 0) {
      payload.tools = request.tools.map((tool: FunctionDefinition) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters ?? { type: "object", properties: {} },
        },
      }));

      // Set tool_choice based on request
      if (request.toolChoice) {
        payload.tool_choice = request.toolChoice;
      }
    }

    // Add chat_template_kwargs for NVIDIA reasoning models
    if (request.chatTemplateKwargs) {
      payload.extra_body = {
        chat_template_kwargs: buildChatTemplateKwargs(request.chatTemplateKwargs),
      };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-source": this.inferenceProvider === 'autohandai' ? "Autohand Code CLI" : EXTERNAL_SOURCE_TAG,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (this.accountId) {
      headers["X-Autohand-Account-Id"] = this.accountId;
    }
    if (this.inferenceProvider === "autohandai") {
      headers["x-autohand-client-request-id"] = crypto.randomUUID();
      // Unnamed launches keep using x-source. Never send arbitrary environment values.
      const surface = callingSurface();
      if (surface) {
        headers["x-autohand-client-type"] = surface;
      }
    }

    // Validate payload size before sending
    const payloadJson = JSON.stringify(payload);
    const payloadSizeBytes = payloadJson.length;
    const maxPayloadSize = 6 * 1024 * 1024; // Matches the inference Worker request limit.

    if (payloadSizeBytes > maxPayloadSize) {
      const sizeMB = (payloadSizeBytes / (1024 * 1024)).toFixed(2);
      throw new Error(
        `Request payload too large (${sizeMB}MB). ` +
          `This usually happens when the conversation history grows too long. ` +
          `Try using /undo to remove recent turns or /new to start fresh.`
      );
    }

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.makeRequest(
          payload,
          headers,
          request.signal,
          payloadJson,
          request.stream ?? false,
          request.onDelta,
        );
        return response;
      } catch (error) {
        if (request.signal?.aborted) {
          throw new ApiError('Request cancelled.', 'cancelled', 0, false);
        }
        lastError = error as Error;

        // Don't retry if user cancelled or if it's a non-retryable error
        if (this.isNonRetryableError(error as Error)) {
          throw error;
        }

        // If we have more attempts left, wait before retrying
        if (attempt < this.maxRetries) {
          const delay = Math.max(
            this.retryDelay * Math.pow(2, attempt),
            lastError instanceof ApiError ? lastError.retryAfterMs ?? 0 : 0,
          );
          request.onRetry?.({
            phase: "waiting",
            delayMs: delay,
            attempt: attempt + 1,
            maxAttempts: this.maxRetries,
            reason: this.describeRetryReason(lastError),
          });
          await waitForProviderRetry(delay, request.signal);
          request.onRetry?.({ phase: "retrying", attempt: attempt + 1, maxAttempts: this.maxRetries });
        }
      }
    }

    // All retries exhausted
    throw (
      lastError ??
      new Error("Failed to communicate with LLM Gateway. Please try again.")
    );
  }

  private buildPayload(request: LLMRequest): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      model: request.model ?? this.defaultModel,
      messages: sanitizeMessages(
        request.messages,
        this.supportsImageInput,
        this.inferenceProvider !== "autohandai",
      ),
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 16000,
      stream: request.stream ?? false,
      ...(request.stream ? { stream_options: { include_usage: true } } : {}),
    };
    const effort = request.reasoningEffort ?? this.reasoningEffort;
    if (effort) {
      payload.reasoning_effort = effort;
    }
    // Other upstreams behind this client may reject unknown fields, so the key
    // is only sent where the gateway uses it to route a session to a warm cache.
    if (this.supportsPromptCacheKey && request.promptCache) {
      payload.prompt_cache_key = request.promptCache.key;
    }
    return payload;
  }

  private async makeRequest(
    payload: object,
    headers: Record<string, string>,
    signal?: AbortSignal,
    preSerializedBody?: string,
    isStreaming: boolean = false,
    onDelta?: LLMRequest['onDelta'],
  ): Promise<LLMResponse> {
    let response: Response;

    const headerTimeoutMs = isStreaming
      ? this.streamFirstTokenTimeoutMs
      : Math.max(this.timeout, COMPLETION_TIMEOUT);

    try {
      // Create timeout controller
      const timeoutController = new AbortController();
      const timeoutId = setTimeout(
        () => timeoutController.abort(),
        headerTimeoutMs
      );

      // Combine user signal with timeout
      const combinedSignal = signal
        ? AbortSignal.any([signal, timeoutController.signal])
        : timeoutController.signal;

      try {
        response = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: preSerializedBody ?? JSON.stringify(payload),
          signal: combinedSignal,
        });
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      const err = error as Error;

      // A missing response does not prove the server never admitted the request.
      // Autohand AI stops here to avoid replaying a potentially metered call;
      // other gateways retain their configured transport retry policy.
      if (err.name === "AbortError") {
        const isAutohandAI = this.inferenceProvider === "autohandai";
        const requestId = headers["x-autohand-client-request-id"];
        throw new ApiError(
          `Request timed out waiting for ${this.errorLabels.serviceName} to start a response (${Math.round(headerTimeoutMs / 1000)}s).`
            + (isAutohandAI ? `\nThe request may have reached the server. Check /usage before retrying. Request ID: ${requestId}.` : ""),
          "timeout",
          0,
          !isAutohandAI,
        );
      }

      // Network error - friendly message
      throw new ApiError(
        `Unable to connect to ${this.errorLabels.serviceName}. Please check your internet connection.`,
        "network_error",
        0,
        true,
      );
    }

    if (!response.ok) {
      throw await this.buildFriendlyError(response);
    }

    recordRateLimitHeaders(this.baseUrl, response.headers);

    // Inspection gateways can explicitly return buffered JSON even for stream:true.
    // Preserve that response without inventing incremental deltas or retrying billed work.
    if (isStreaming && !response.headers?.get('content-type')?.includes('application/json')) {
      try {
        const streamSource = this.streamFirstTokenTimeoutMs > this.streamIdleTimeoutMs
          ? await awaitFirstStreamChunk(response, this.streamFirstTokenTimeoutMs, signal)
          : response;
        const streamResult = await readOpenAIEventStream(
          streamSource,
          onDelta,
          signal,
          this.streamIdleTimeoutMs,
        );
        if (this.inferenceProvider !== 'autohandai' && streamResult.reasoning && !streamResult.reasoningBlocks?.length) {
          return {
            ...streamResult,
            reasoningBlocks: [{ type: 'reasoning_content', reasoning_content: streamResult.reasoning }],
          };
        }
        return streamResult;
      } catch (error) {
        if (error instanceof ApiError && error.code !== 'cancelled' && error.code !== 'content_blocked' && this.inferenceProvider === 'autohandai') {
          throw new ApiError(
            `${error.message}\nThe accepted request was not replayed. Check /usage before retrying. Request ID: ${headers['x-autohand-client-request-id']}.`,
            error.code, error.httpStatus, false, error.retryAfterMs, error.rawDetail,
          );
        }
        throw error;
      }
    }

    const json = (await response.json().catch(() => {
      const requestId = headers['x-autohand-client-request-id'];
      throw new ApiError(
        `${this.errorLabels.serviceName} returned invalid HTTP JSON (stage=http-json; HTTP ${response.status}).`
          + (requestId ? ` The accepted request was not replayed. Check /usage before retrying. Request ID: ${requestId}.` : ''),
        'server_error', response.status, false,
      );
    })) as any;
    const message = json?.choices?.[0]?.message;
    const imageUrls: string[] = [];
    const inline = splitInlineThinking(assistantOutput(message, imageUrls));
    const reasoning = joinReasoning(message?.reasoning ?? message?.reasoning_content, inline.reasoning);
    const finishReason = json?.choices?.[0]?.finish_reason;

    // Parse tool calls if present
    let toolCalls: LLMToolCall[] | undefined;
    if (message?.tool_calls && Array.isArray(message.tool_calls)) {
      toolCalls = message.tool_calls.map((tc: any) => {
        const rawArgs = tc.function?.arguments;
        return {
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.function?.name ?? "",
            arguments: rawArgs ?? "{}",
          },
        };
      });
    }

    const usage = normalizeLLMUsage(json?.usage);
    const reasoningBlocks = this.inferenceProvider !== "autohandai" && reasoning
      ? [{ type: "reasoning_content", reasoning_content: reasoning }]
      : undefined;

    return {
      id: json.id ?? "llmgateway-response",
      created: json.created ?? Date.now(),
      content: generatedImageContent(inline.content, imageUrls),
      ...(imageUrls.length ? { imageUrls } : {}),
      toolCalls,
      finishReason: normalizeProviderFinishReason(finishReason),
      usage,
      reasoning,
      ...(reasoningBlocks ? { reasoningBlocks } : {}),
      raw: json,
    };
  }

  private async buildFriendlyError(response: Response): Promise<ApiError> {
    const status = response.status;

    // Try to get the actual error message from the response
    let errorDetail = "";
    let structuredError: StructuredGatewayError | undefined;
    const rawBody = await response.text().catch(() => "");
    try {
      const body = JSON.parse(rawBody) as unknown;
      structuredError = structuredGatewayError(body);
      const bodyRecord = body && typeof body === "object" && !Array.isArray(body)
        ? body as Record<string, unknown>
        : undefined;
      const blocked = readContentBlockedError(bodyRecord?.error ?? bodyRecord?.message, status, response.headers?.get('x-autohand-request-id'));
      if (blocked) return blocked;
      const arrayDetail = Array.isArray(body) ? coerceErrorDetail(body) : "";
      errorDetail = structuredError?.message
        ?? (coerceErrorDetail(bodyRecord?.error) || coerceErrorDetail(bodyRecord?.message) || arrayDetail);
    } catch {
      errorDetail = plainErrorDetail(rawBody);
    }

    if (isTransientUpstreamProviderFailure(errorDetail)) {
      return new ApiError(
        `${buildFriendlyErrors(this.errorLabels).server_error}\n${errorDetail}`,
        "server_error",
        status,
        true,
        undefined,
        errorDetail,
      );
    }

    if (this.inferenceProvider === "autohandai" && structuredError?.type === "model_not_available") {
      const upgradeUrl = trustedAutohandUpgradeUrl(structuredError.upgradeUrl);
      const message = `Access denied. ${structuredError.message ?? "This model is not available on your current plan."}`
        + (upgradeUrl ? `\nPlease upgrade your plan: ${upgradeUrl}` : "");
      return new ApiError(message, "access_denied", status, false, undefined, errorDetail);
    }

    if (this.inferenceProvider === "autohandai"
      && structuredError?.type === "rate_limited"
      && isAutohandQuotaScope(structuredError.scope)) {
      return new AutohandRateLimitError(
        buildAutohandQuotaMessage(structuredError),
        status,
        false,
        structuredError.scope,
        undefined,
        errorDetail,
      );
    }

    // Token-throughput buckets refill within the minute, so the throttle is transient: wait
    // out the server-supplied delay like an RPM throttle rather than abandoning the turn.
    if (this.inferenceProvider === "autohandai"
      && structuredError?.type === "rate_limited"
      && isAutohandTokenThroughputScope(structuredError.scope)) {
      const classified = classifyApiError(status, errorDetail, response.headers);
      return new AutohandRateLimitError(
        buildAutohandTokenThroughputMessage(structuredError),
        status,
        true,
        structuredError.scope,
        classified.retryAfterMs,
        errorDetail,
      );
    }

    if (this.inferenceProvider === "autohandai"
      && structuredError?.type === "rate_limited"
      && structuredError.scope === "rpm") {
      const classified = classifyApiError(status, errorDetail, response.headers);
      const friendlyMessage = buildFriendlyErrors(this.errorLabels).rate_limited;
      return new AutohandRateLimitError(
        `${friendlyMessage}\n${structuredError.message ?? errorDetail}`,
        status,
        true,
        "rpm",
        classified.retryAfterMs,
        errorDetail,
      );
    }

    const classified = classifyApiError(status, errorDetail, response.headers);
    const friendlyMessage = buildFriendlyErrors(this.errorLabels)[classified.code];
    if (friendlyMessage) {
      const upgradeUrl = this.inferenceProvider === "autohandai"
        ? trustedAutohandUpgradeUrl(structuredError?.upgradeUrl)
        : undefined;
      const upgradeMessage = classified.code === "rate_limited" && upgradeUrl
        ? `\nUpgrade your Autohand Code plan for more usage: ${upgradeUrl}`
        : "";
      const retryable = this.inferenceProvider === "autohandai"
        && classified.code === "rate_limited"
        ? false
        : classified.retryable;
      return new ApiError(
        `${errorDetail ? `${friendlyMessage}\n${errorDetail}` : friendlyMessage}${upgradeMessage}`,
        classified.code,
        classified.httpStatus,
        retryable,
        classified.retryAfterMs,
        classified.rawDetail,
      );
    }

    if (status >= 500) {
      return classifyApiError(status, errorDetail, response.headers);
    }

    if (status >= 400) {
      return classifyApiError(status, errorDetail, response.headers);
    }

    return classifyApiError(status, errorDetail, response.headers);
  }

  private describeRetryReason(error: Error): string {
    if (error instanceof AutohandRateLimitError) {
      const label = error.scope === "rpm"
        ? "request rate limit"
        : isAutohandTokenThroughputScope(error.scope)
          ? AUTOHAND_TOKEN_THROUGHPUT_SCOPE_LABELS[error.scope]
          : AUTOHAND_QUOTA_SCOPE_LABELS[error.scope];
      return `${this.errorLabels.serviceName} ${label}`;
    }
    if (error instanceof ApiError) {
      return error.code.replace(/_/g, " ");
    }
    return "a transient error";
  }

  private isNonRetryableError(error: Error): boolean {
    if (error instanceof ApiError) {
      return !error.retryable;
    }

    const message = error.message.toLowerCase();

    // Don't retry on user cancellation
    if (message.includes("cancelled") || message.includes("aborted")) {
      return true;
    }

    // Don't retry auth errors
    if (message.includes("authentication") || message.includes("api key")) {
      return true;
    }

    // Don't retry payment/access errors
    if (message.includes("payment") || message.includes("access denied")) {
      return true;
    }

    // Don't retry model not found
    if (message.includes("not found")) {
      return true;
    }

    return false;
  }

}
