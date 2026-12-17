/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { LLMGatewayClient, type LLMGatewayStreamTimeouts } from "./LLMGatewayClient.js";
import type { LLMProvider, LLMProviderCapabilities } from "./LLMProvider.js";
import type {
  CustomProviderId,
  CustomProviderSettings,
  LLMRequest,
  LLMResponse,
  NetworkSettings,
  ReasoningEffort,
} from "../types.js";
import { toCustomProviderName } from "./customProviders.js";

export const CUSTOM_PROVIDER_FIRST_TOKEN_TIMEOUT_MS = 180_000;
export const CUSTOM_PROVIDER_STREAM_IDLE_TIMEOUT_MS = 45_000;

export class CustomOpenAICompatibleProvider implements LLMProvider {
  private readonly providerName: CustomProviderId;
  private readonly client: LLMGatewayClient;
  private readonly models: string[];
  private readonly modelReasoningEfforts = new Map<string, ReasoningEffort>();
  private readonly apiKeyRequired: boolean;
  private readonly apiKey?: string;
  private model: string;

  constructor(
    config: CustomProviderSettings,
    networkSettings?: NetworkSettings,
    streamTimeouts?: LLMGatewayStreamTimeouts,
  ) {
    this.providerName = toCustomProviderName(config.id);
    this.model = config.model;
    this.models = config.models?.map((entry) => entry.id) ?? [config.model];
    for (const entry of config.models ?? []) {
      if (entry.reasoningEffort !== undefined) this.modelReasoningEfforts.set(entry.id, entry.reasoningEffort);
    }
    this.apiKeyRequired = config.apiKeyRequired !== false;
    this.apiKey = config.apiKey;
    const firstTokenTimeoutMs = streamTimeouts?.firstTokenTimeoutMs
      ?? Math.max(networkSettings?.timeout ?? CUSTOM_PROVIDER_FIRST_TOKEN_TIMEOUT_MS, CUSTOM_PROVIDER_FIRST_TOKEN_TIMEOUT_MS);
    const idleTimeoutMs = streamTimeouts?.idleTimeoutMs ?? CUSTOM_PROVIDER_STREAM_IDLE_TIMEOUT_MS;
    this.client = new LLMGatewayClient(
      {
        apiKey: config.apiKey ?? "",
        baseUrl: config.baseUrl,
        model: config.model,
        reasoningEffort: config.reasoningEffort,
        supportsPromptCacheKey: config.supportsPromptCacheKey === true,
      },
      networkSettings,
      {
        serviceName: config.displayName,
        credentialName: `${config.displayName} API key`,
        accountName: `${config.displayName} account`,
      },
      "external",
      {
        firstTokenTimeoutMs,
        idleTimeoutMs,
      },
    );
  }

  getName(): string {
    return this.providerName;
  }

  getCapabilities(): LLMProviderCapabilities {
    return { nativeToolCalling: true, streaming: true };
  }

  setModel(model: string): void {
    this.model = model;
    this.client.setDefaultModel(model);
  }

  async listModels(): Promise<string[]> {
    return this.models;
  }

  async isAvailable(): Promise<boolean> {
    return !this.apiKeyRequired || Boolean(this.apiKey);
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const modelEffort = this.modelReasoningEfforts.get(request.model ?? this.model);
    const stream = request.stream ?? Boolean(request.onDelta);
    return this.client.complete({
      ...request,
      stream,
      reasoningEffort: request.reasoningEffort ?? modelEffort,
    });
  }
}

