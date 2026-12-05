/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { LLMGatewayClient } from "./LLMGatewayClient.js";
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

export class CustomOpenAICompatibleProvider implements LLMProvider {
  private readonly providerName: CustomProviderId;
  private readonly client: LLMGatewayClient;
  private readonly models: string[];
  private readonly modelReasoningEfforts = new Map<string, ReasoningEffort>();
  private readonly apiKeyRequired: boolean;
  private readonly apiKey?: string;
  private model: string;

  constructor(config: CustomProviderSettings, networkSettings?: NetworkSettings) {
    this.providerName = toCustomProviderName(config.id);
    this.model = config.model;
    this.models = config.models?.map((entry) => entry.id) ?? [config.model];
    for (const entry of config.models ?? []) {
      if (entry.reasoningEffort !== undefined) this.modelReasoningEfforts.set(entry.id, entry.reasoningEffort);
    }
    this.apiKeyRequired = config.apiKeyRequired !== false;
    this.apiKey = config.apiKey;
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
    );
  }

  getName(): string {
    return this.providerName;
  }

  getCapabilities(): LLMProviderCapabilities {
    return { nativeToolCalling: true };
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
    return this.client.complete({ ...request, reasoningEffort: request.reasoningEffort ?? modelEffort });
  }
}

