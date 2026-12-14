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
  OpenRouterSettings,
  NetworkSettings,
  FunctionDefinition,
  MultimodalMessage,
} from "../types.js";
import { ApiError, classifyApiError, createApiError, waitForProviderRetry, type ApiErrorCode } from "./errors.js";
import { modelSupportsImages } from "./modelCapabilities.js";
import {
  anthropicModelSupportsTemperature,
  isAnthropicModel,
  normalizeAnthropicModelKey,
} from "./anthropicModels.js";
import { normalizeOpenRouterModelId } from "./modelCatalog.js";
import { normalizeOutboundMessages } from "./messagePayload.js";
import { normalizeLLMUsage } from "./usage.js";
import { normalizeProviderFinishReason } from "./finishReason.js";
import { discardResponseBody } from "../utils/responseBody.js";

/**
 * Sanitize messages for API consumption.
 * Only includes fields expected by OpenAI-compatible APIs:
 * - role, content (always)
 * - tool_call_id (for tool messages)
 * - tool_calls (for assistant messages)
 * - name (for function messages, optional)
 * Excludes internal fields like priority, metadata.
 */
function messageContainsImageContent(messages: MultimodalMessage[]): boolean {
  return messages.some((msg) =>
    Array.isArray(msg.content) &&
    msg.content.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        part.type === "image_url"
    )
  );
}

function getTextContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return "";
  }

  return content
    .filter(
      (part): part is { type: string; text?: string } =>
        typeof part === "object" && part !== null && "type" in part
    )
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("\n");
}

function sanitizeMessages(
  messages: MultimodalMessage[],
  allowImageInputs: boolean
): Record<string, unknown>[] {
  return normalizeOutboundMessages(messages, {
    transformContent: (content) =>
      allowImageInputs || !Array.isArray(content) ? content : getTextContent(content),
  });
}

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * App attribution OpenRouter reads for its public app rankings. HTTP-Referer creates the app,
 * X-OpenRouter-Title names it (X-Title is the older alias), and cli-agent is a recognised category.
 */
export const OPENROUTER_ATTRIBUTION_HEADERS = {
  "HTTP-Referer": "https://autohand.ai",
  "X-OpenRouter-Title": "Autohand Code",
  "X-Title": "Autohand Code",
  "X-OpenRouter-Categories": "cli-agent",
} as const;

const DEFAULT_MAX_RETRIES = 3;
const MAX_ALLOWED_RETRIES = 5;
const DEFAULT_RETRY_DELAY = 1000;
const DEFAULT_TIMEOUT = 30000;

const OPENROUTER_FRIENDLY_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
  model_not_found:
    "OpenRouter could not find the requested model. Use /model to select a different one.",
  auth_failed:
    "Authentication failed. Please verify your OpenRouter API key in ~/.autohand/config.json.",
  payment_required:
    "Payment required. Please check your OpenRouter account balance or billing settings.",
  access_denied:
    "Access denied. Your OpenRouter API key may not have permission for this model.",
  server_error:
    "The OpenRouter service encountered an error. Please try again later. Check OpenRouter status at https://status.openrouter.ai",
  network_error:
    "Unable to connect to OpenRouter. Please check your internet connection.",
  timeout:
    "The request timed out. The OpenRouter service may be experiencing high load.",
};

/**
 * Pull the upstream provider's error text out of OpenRouter's error metadata so
 * a provider-side rejection is diagnosable instead of collapsing into a generic
 * "malformed request".
 */
function extractUpstreamErrorDetail(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object") {
    return "";
  }
  const { raw, provider_name: providerName } = metadata as {
    raw?: unknown;
    provider_name?: unknown;
  };
  const rawDetail =
    typeof raw === "string" ? raw : raw !== undefined ? JSON.stringify(raw) : "";
  if (!rawDetail) {
    return "";
  }
  return typeof providerName === "string" && providerName
    ? `${providerName}: ${rawDetail}`
    : rawDetail;
}

function withOpenRouterMessage(error: ApiError): ApiError {
  const friendlyMessage = OPENROUTER_FRIENDLY_MESSAGES[error.code];
  if (!friendlyMessage) {
    return error;
  }

  return new ApiError(
    error.rawDetail ? `${friendlyMessage}\n${error.rawDetail}` : friendlyMessage,
    error.code,
    error.httpStatus,
    error.retryable,
    error.retryAfterMs,
    error.rawDetail,
  );
}

/**
 * OpenRouter normalizes upstream provider failures into a canonical
 * `error.metadata.error_type` (see openrouter.ai/docs/api-reference/errors).
 * For these, the top-level `error.message` is often an uninformative
 * wrapper like "Provider returned error" carrying no signal for the shared
 * status-driven classifier, which then falls back to whatever the bare
 * HTTP status implies — typically a non-retryable 400 "malformed request".
 * OpenRouter documents these specific error types as transient upstream
 * failures instead, so map the ones they classify as retryable directly
 * rather than losing that signal.
 */
/**
 * OpenRouter rejects requests whose `max_tokens` exceeds what the remaining
 * account credits can still cover with a 402 whose body names the affordable
 * budget ("You requested up to 16000 tokens, but can only afford 1355").
 * The account is not empty — the request was just too large — so the client
 * retries once with the named budget instead of failing the turn.
 */
function extractAffordableMaxTokens(errorDetail: string): number | undefined {
  const match = errorDetail.match(/can only afford\s+(\d+)/i);
  if (!match) {
    return undefined;
  }
  const affordable = Number(match[1]);
  return Number.isFinite(affordable) && affordable > 0 ? affordable : undefined;
}

const OPENROUTER_TRANSIENT_ERROR_TYPES: Partial<Record<string, { code: ApiErrorCode; message: string }>> = {
  provider_unavailable: {
    code: 'server_error',
    message: 'The upstream model provider returned an invalid or empty response. Please try again. Check OpenRouter status at https://status.openrouter.ai',
  },
  provider_overloaded: {
    code: 'server_error',
    message: 'The upstream model provider is temporarily overloaded. Please try again. Check OpenRouter status at https://status.openrouter.ai',
  },
  timeout: {
    code: 'timeout',
    message: 'The upstream model provider did not respond in time. Please try again. Check OpenRouter status at https://status.openrouter.ai',
  },
  server: {
    code: 'server_error',
    message: 'The upstream model provider encountered an internal error. Please try again. Check OpenRouter status at https://status.openrouter.ai',
  },
};

const OPENROUTER_ERROR_CODES: Readonly<Partial<Record<string, ApiErrorCode>>> = {
  context_length_exceeded: 'context_overflow',
  string_too_long: 'context_overflow',
  payload_too_large: 'context_overflow',
  authentication: 'auth_failed',
  permission_denied: 'access_denied',
  payment_required: 'payment_required',
  not_found: 'model_not_found',
  rate_limit_exceeded: 'rate_limited',
  invalid_request: 'invalid_request',
  invalid_prompt: 'invalid_request',
  unprocessable: 'invalid_request',
};

function asErrorRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

interface OpenRouterCompletion {
  id?: string;
  created?: number;
  error?: unknown;
  usage?: unknown;
  choices?: Array<{
    error?: unknown;
    finish_reason?: unknown;
    message?: {
      content?: string;
      tool_calls?: Array<{
        id: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

export class OpenRouterClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private defaultModel: string;
  private readonly maxRetries: number;
  private readonly retryDelay: number;
  private readonly timeout: number;

  constructor(settings: OpenRouterSettings, networkSettings?: NetworkSettings) {
    this.apiKey = settings.apiKey ?? "";
    this.baseUrl = settings.baseUrl ?? DEFAULT_BASE_URL;
    this.defaultModel = settings.model;

    // Network settings with sensible defaults and max limits
    const configuredRetries =
      networkSettings?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.maxRetries = Math.min(
      Math.max(0, configuredRetries),
      MAX_ALLOWED_RETRIES
    );
    this.retryDelay = networkSettings?.retryDelay ?? DEFAULT_RETRY_DELAY;
    this.timeout = networkSettings?.timeout ?? DEFAULT_TIMEOUT;
  }

  setDefaultModel(model: string): void {
    this.defaultModel = model;
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // Retired IDs can still reach us from a saved session, a --model flag, or a
    // stale config, and OpenRouter rejects them as malformed requests.
    const selectedModel = normalizeOpenRouterModelId(request.model ?? this.defaultModel);
    const allowImageInputs = messageContainsImageContent(request.messages)
      ? await modelSupportsImages(selectedModel)
      : false;

    // Claude 5, Opus 4.7, and Opus 4.8 reject sampling parameters outright, and
    // OpenRouter forwards `temperature` untouched.
    const anthropicModelKey = isAnthropicModel(selectedModel)
      ? normalizeAnthropicModelKey(selectedModel)
      : undefined;
    const acceptsTemperature =
      !anthropicModelKey || anthropicModelSupportsTemperature(anthropicModelKey);

    const payload: Record<string, unknown> = {
      model: selectedModel,
      messages: sanitizeMessages(request.messages, allowImageInputs),
      ...(acceptsTemperature ? { temperature: request.temperature ?? 0.2 } : {}),
      max_tokens: request.maxTokens ?? 16000, // Increased from 1000 to allow large file generation
      stream: request.stream ?? false,
    };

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

    // Add thinking/reasoning level support for compatible models
    const model = selectedModel.toLowerCase();
    if (request.thinkingLevel && request.thinkingLevel !== 'normal') {
      // OpenAI o1/o3 models use reasoning_effort
      if (model.includes('o1') || model.includes('o3')) {
        if (request.thinkingLevel === 'extended') {
          payload.reasoning_effort = 'high';
        } else if (request.thinkingLevel === 'none') {
          payload.reasoning_effort = 'low';
        }
      }
      // Claude extended thinking goes through OpenRouter's unified `reasoning`
      // field. A nested `provider.anthropic.thinking` object is not part of the
      // routing schema, and `budget_tokens` is rejected outright on Claude 5,
      // Opus 4.7, and Opus 4.8.
      if (anthropicModelKey && request.thinkingLevel === 'extended') {
        payload.reasoning = { effort: 'high' };
      }
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...OPENROUTER_ATTRIBUTION_HEADERS,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    // Validate payload size before sending
    let payloadJson = JSON.stringify(payload);
    const payloadSizeBytes = payloadJson.length;
    const maxPayloadSize = 5 * 1024 * 1024; // 5MB safety limit

    if (payloadSizeBytes > maxPayloadSize) {
      const sizeMB = (payloadSizeBytes / (1024 * 1024)).toFixed(2);
      throw new ApiError(
        `Request payload too large (${sizeMB}MB). ` +
          `This usually happens when the conversation history grows too long. ` +
          `Try using /undo to remove recent turns or /new to start fresh.`,
        'context_overflow',
        400,
        true,
      );
    }

    let lastError: Error | null = null;
    let downgradedToAffordableBudget = false;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.makeRequest(
          payload,
          headers,
          request.signal,
          payloadJson
        );
        return response;
      } catch (error) {
        if (request.signal?.aborted) {
          throw new ApiError('Request cancelled.', 'cancelled', 0, false);
        }
        lastError = error as Error;

        // A 402 naming an affordable budget means credits remain but the
        // requested max_tokens was too large for them. Resend once with the
        // named budget instead of failing the turn; the downgrade does not
        // consume a retry attempt.
        if (!downgradedToAffordableBudget && error instanceof ApiError) {
          const affordable = extractAffordableMaxTokens(error.rawDetail ?? '');
          if (
            error.code === 'payment_required'
            && affordable !== undefined
            && typeof payload.max_tokens === 'number'
            && affordable < payload.max_tokens
          ) {
            downgradedToAffordableBudget = true;
            payload.max_tokens = affordable;
            payloadJson = JSON.stringify(payload);
            attempt--;
            continue;
          }
        }

        // Don't retry if user cancelled or if it's a non-retryable error
        if (this.isNonRetryableError(error as Error)) {
          throw error;
        }

        // If we have more attempts left, wait before retrying
        if (attempt < this.maxRetries) {
          const retryAfterMs = error instanceof ApiError ? error.retryAfterMs : undefined;
          const delay = Math.max(
            this.retryDelay * Math.pow(2, attempt),
            retryAfterMs ?? 0
          );
          await waitForProviderRetry(delay, request.signal);
        }
      }
    }

    // All retries exhausted
    throw (
      lastError ??
      new ApiError("Failed to communicate with the AI service. Please try again.", 'network_error', 0, true)
    );
  }

  private async makeRequest(
    payload: object,
    headers: Record<string, string>,
    signal?: AbortSignal,
    preSerializedBody?: string
  ): Promise<LLMResponse> {
    const deadline = AbortSignal.timeout(this.timeout);
    const combinedSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response | undefined;

    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: preSerializedBody ?? JSON.stringify(payload),
        signal: combinedSignal,
      });

      if (!response.ok) {
        throw await this.buildApiError(response);
      }

      const json = await response.json() as OpenRouterCompletion;
      const embeddedError = json?.error ?? json?.choices?.find(choice => choice?.error)?.error;
      if (embeddedError) {
        throw await this.buildApiError(response, { error: embeddedError });
      }
      const message = json?.choices?.[0]?.message;
      const toolCalls: LLMToolCall[] | undefined = Array.isArray(message?.tool_calls)
        ? message.tool_calls.map(call => ({
          id: call.id,
          type: "function" as const,
          function: {
            name: call.function?.name ?? "",
            arguments: call.function?.arguments ?? "{}",
          },
        }))
        : undefined;

      const imageUrls: string[] = [];
      const text = assistantOutput(message, imageUrls);
      return {
        id: json.id ?? "autohand-local",
        created: json.created ?? Date.now(),
        content: generatedImageContent(text, imageUrls),
        ...(imageUrls.length ? { imageUrls } : {}),
        toolCalls,
        finishReason: normalizeProviderFinishReason(json?.choices?.[0]?.finish_reason),
        usage: normalizeLLMUsage(json?.usage),
        raw: json,
      };
    } catch (error) {
      if (signal?.aborted) {
        throw new ApiError('Request cancelled.', 'cancelled', 0, false);
      }
      if (deadline.aborted) {
        throw new ApiError(
          OPENROUTER_FRIENDLY_MESSAGES.timeout!,
          'timeout', 0, true,
        );
      }
      if (response) throw error;
      throw new ApiError(
        OPENROUTER_FRIENDLY_MESSAGES.network_error!,
        'network_error', 0, true,
      );
    } finally {
      if (response && !response.bodyUsed) discardResponseBody(response);
    }
  }

  private async buildApiError(response: Response, payload?: unknown): Promise<ApiError> {
    let status = response.status;

    // Try to get the actual error message from the response
    let errorDetail = "";
    let errorType: string | undefined;
    const responseText = payload === undefined ? await response.text() : undefined;
    try {
      const body = asErrorRecord(payload ?? JSON.parse(responseText ?? ''));
      const error = asErrorRecord(body?.error);
      const metadata = asErrorRecord(error?.metadata);
      const detail = error?.message ?? body?.error ?? body?.message;
      errorDetail = typeof detail === 'string' ? detail : detail === undefined ? '' : JSON.stringify(detail);
      if (response.ok) {
        status = typeof error?.code === 'number' && error.code >= 400 && error.code <= 599
          ? error.code
          : 0;
      }
      if (typeof metadata?.error_type === 'string') {
        errorType = metadata.error_type;
        errorDetail += `\nOpenRouter error type: ${errorType}`;
      }
      // OpenRouter's own message is often the opaque wrapper "Provider returned
      // error"; the upstream provider's actual complaint lives in metadata.
      const upstreamDetail = extractUpstreamErrorDetail(metadata);
      if (upstreamDetail) {
        errorDetail = errorDetail ? `${errorDetail}\n${upstreamDetail}` : upstreamDetail;
      }
    } catch {
      errorDetail = responseText ?? '';
    }

    const transient = errorType ? OPENROUTER_TRANSIENT_ERROR_TYPES[errorType] : undefined;
    if (transient) {
      const classified = createApiError(transient.code, status, true, errorDetail, response.headers);
      return new ApiError(
        errorDetail ? `${transient.message}\n${errorDetail}` : transient.message,
        transient.code,
        status,
        true,
        classified.retryAfterMs,
        errorDetail,
      );
    }

    const typedCode = errorType ? OPENROUTER_ERROR_CODES[errorType] : undefined;
    return withOpenRouterMessage(typedCode
      ? createApiError(typedCode, status, typedCode === 'rate_limited', errorDetail, response.headers)
      : classifyApiError(status, errorDetail, response.headers));
  }

  private isNonRetryableError(error: Error): boolean {
    // OpenRouterClient always throws ApiError from makeRequest/buildApiError,
    // so the only path here is the ApiError branch. The string-matching fallback
    // was dead code and has been removed.
    if (error instanceof ApiError) {
      return !error.retryable;
    }
    // Defensive: delegate to the centralized classifier for unexpected errors
    const classified = classifyApiError(0, error.message);
    return !classified.retryable;
  }

}
