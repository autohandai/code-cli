/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { getProviderConfig } from '../src/config.js';
import { resolveProviderContextWindow } from '../src/core/context/contextWindowResolver.js';
import type { AutohandConfig } from '../src/types.js';

describe('getProviderConfig', () => {
  it('returns autohandai cloud settings with the default base url', () => {
    const cfg: AutohandConfig = {
      features: { autohand_inference: true },
      provider: 'autohandai',
      autohandai: {
        plan: 'cloud',
        authMode: 'api-key',
        apiKey: 'ah-test-key',
        model: 'fantail',
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://inference.autohand.ai/v1');
    expect(result!.model).toBe('fantail');
    expect(result!.apiKey).toBe('ah-test-key');
    expect(result!.contextWindow).toBe(262144);
  });

  it('replaces a stale persisted Fantail context window with the catalog contract', () => {
    const result = getProviderConfig({
      features: { autohand_inference: true },
      provider: 'autohandai',
      autohandai: {
        plan: 'cloud',
        authMode: 'api-key',
        apiKey: 'ah-test-key',
        model: 'fantail',
        contextWindow: 16000,
      },
    });

    expect(result?.contextWindow).toBe(262144);
  });

  it('returns null when autohandai sdk/api-key cloud config has no API key', () => {
    const cfg: AutohandConfig = {
      features: { autohand_inference: true },
      provider: 'autohandai',
      autohandai: {
        plan: 'cloud',
        authMode: 'api-key',
        apiKey: '',
        model: 'fantail',
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns null for autohandai while autohand_inference is disabled', () => {
    const cfg: AutohandConfig = {
      features: { autohand_inference: false },
      provider: 'autohandai',
      autohandai: {
        plan: 'cloud',
        authMode: 'api-key',
        apiKey: 'ah-test-key',
        model: 'fantail',
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns openrouter settings when configured', () => {
    const cfg: AutohandConfig = {
      provider: 'openrouter',
      openrouter: { apiKey: 'test', model: 'foo', baseUrl: 'https://example.com' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://example.com');
    expect(result!.model).toBe('foo');
    expect(result!.apiKey).toBe('test');
  });

  it('returns Anthropic settings with the Messages API base URL when configured', () => {
    const cfg: AutohandConfig = {
      provider: 'anthropic',
      anthropic: { apiKey: 'test-anthropic-key', model: 'claude-sonnet-5' }
    };

    const result = getProviderConfig(cfg);

    expect(result).toEqual(expect.objectContaining({
      apiKey: 'test-anthropic-key',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-5'
    }));
  });

  it('returns null when Anthropic config has no API key', () => {
    const cfg: AutohandConfig = {
      provider: 'anthropic',
      anthropic: { apiKey: '', model: 'claude-sonnet-5' }
    };

    expect(getProviderConfig(cfg)).toBeNull();
  });

  it('returns default base url for ollama when missing', () => {
    const cfg: AutohandConfig = {
      provider: 'ollama',
      ollama: { model: 'llama2' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toMatch(/^http:\/\/localhost:/);
    expect(result!.model).toBe('llama2');
  });

  it('returns null when provider config is missing', () => {
    const cfg: AutohandConfig = {
      provider: 'ollama',
      openrouter: { apiKey: 'x', model: 'y' }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns llmgateway settings when configured', () => {
    const cfg: AutohandConfig = {
      provider: 'llmgateway',
      llmgateway: { apiKey: 'lg-test-key', model: 'gpt-4o', baseUrl: 'https://api.llmgateway.io/v1' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://api.llmgateway.io/v1');
    expect(result!.model).toBe('gpt-4o');
    expect(result!.apiKey).toBe('lg-test-key');
  });

  it('returns default base url for llmgateway when missing', () => {
    const cfg: AutohandConfig = {
      provider: 'llmgateway',
      llmgateway: { apiKey: 'lg-test-key', model: 'gpt-4o' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://api.llmgateway.io/v1');
    expect(result!.model).toBe('gpt-4o');
  });

  it('returns null when llmgateway config has no api key', () => {
    const cfg: AutohandConfig = {
      provider: 'llmgateway',
      llmgateway: { apiKey: '', model: 'gpt-4o' }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns openai chatgpt settings when configured with oauth tokens', () => {
    const cfg: AutohandConfig = {
      provider: 'openai',
      openai: {
        authMode: 'chatgpt',
        model: 'gpt-5.4',
        chatgptAuth: {
          accessToken: 'chatgpt-access-token',
          refreshToken: 'chatgpt-refresh-token',
          accountId: 'account-123'
        }
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://api.openai.com/v1');
    expect(result!.model).toBe('gpt-5.4');
    expect((result as AutohandConfig['openai'])?.authMode).toBe('chatgpt');
    expect((result as AutohandConfig['openai'])?.chatgptAuth?.accountId).toBe('account-123');
  });

  it('returns null when openai chatgpt settings are missing account id', () => {
    const cfg: AutohandConfig = {
      provider: 'openai',
      openai: {
        authMode: 'chatgpt',
        model: 'gpt-5.4',
        chatgptAuth: {
          accessToken: 'chatgpt-access-token'
        }
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns nvidia settings when configured', () => {
    const cfg: AutohandConfig = {
      provider: 'nvidia',
      nvidia: { apiKey: 'nvapi-test-key', model: 'meta/llama-3.3-70b-instruct', baseUrl: 'https://integrate.api.nvidia.com/v1' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://integrate.api.nvidia.com/v1');
    expect(result!.model).toBe('meta/llama-3.3-70b-instruct');
    expect(result!.apiKey).toBe('nvapi-test-key');
  });

  it('returns default base url for nvidia when missing', () => {
    const cfg: AutohandConfig = {
      provider: 'nvidia',
      nvidia: { apiKey: 'nvapi-test-key', model: 'meta/llama-3.3-70b-instruct' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://integrate.api.nvidia.com/v1');
  });

  it('returns null when nvidia config has no api key', () => {
    const cfg: AutohandConfig = {
      provider: 'nvidia',
      nvidia: { apiKey: '', model: 'meta/llama-3.3-70b-instruct' }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns default base url for sakana when missing', () => {
    const cfg: AutohandConfig = {
      provider: 'sakana',
      sakana: { apiKey: 'sakana-test-key', model: 'fugu' }
    };

    const result = getProviderConfig(cfg);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe('https://api.sakana.ai/v1');
    expect(result!.model).toBe('fugu');
    expect(result!.apiKey).toBe('sakana-test-key');
  });

  it('returns null when sakana config has no api key', () => {
    const cfg: AutohandConfig = {
      provider: 'sakana',
      sakana: { apiKey: '', model: 'fugu' }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns custom OpenAI-compatible provider settings when configured', () => {
    const cfg: AutohandConfig = {
      provider: 'custom:acme',
      customProviders: {
        acme: {
          id: 'acme',
          displayName: 'Acme AI',
          apiFormat: 'openai-compatible',
          baseUrl: 'https://api.acme.example/v1',
          apiKey: 'acme-test-key',
          apiKeyRequired: true,
          model: 'acme-code-1',
          contextWindow: 256000,
          reasoningEffort: 'high'
        }
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toEqual(expect.objectContaining({
      baseUrl: 'https://api.acme.example/v1',
      model: 'acme-code-1',
      apiKey: 'acme-test-key',
      contextWindow: 256000,
      reasoningEffort: 'high'
    }));
  });

  it('allows custom OpenAI-compatible providers with optional API keys', () => {
    const cfg: AutohandConfig = {
      provider: 'custom:local-openai',
      customProviders: {
        'local-openai': {
          id: 'local-openai',
          displayName: 'Local OpenAI Proxy',
          apiFormat: 'openai-compatible',
          baseUrl: 'http://localhost:8080/v1',
          apiKeyRequired: false,
          model: 'local-code-model'
        }
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toEqual(expect.objectContaining({
      baseUrl: 'http://localhost:8080/v1',
      model: 'local-code-model'
    }));
  });

  it('returns null for custom providers that require an API key but do not have one', () => {
    const cfg: AutohandConfig = {
      provider: 'custom:acme',
      customProviders: {
        acme: {
          id: 'acme',
          displayName: 'Acme AI',
          apiFormat: 'openai-compatible',
          baseUrl: 'https://api.acme.example/v1',
          apiKeyRequired: true,
          model: 'acme-code-1'
        }
      }
    };

    const result = getProviderConfig(cfg);
    expect(result).toBeNull();
  });

  it('returns runtime extension provider settings without discarding provider-owned fields', () => {
    const cfg: AutohandConfig = {
      provider: 'extension:company-release',
      extensionProviders: {
        'extension:company-release': {
          model: 'release-model',
          endpointId: 'release-cluster',
        },
      },
    };

    expect(getProviderConfig(cfg)).toEqual({
      model: 'release-model',
      endpointId: 'release-cluster',
    });
  });
});

describe('resolveProviderContextWindow', () => {
  const customConfig = (overrides: Record<string, unknown> = {}): AutohandConfig => ({
    provider: 'custom:exo',
    customProviders: {
      exo: {
        id: 'exo',
        displayName: 'Exo',
        apiFormat: 'openai-compatible',
        baseUrl: 'http://localhost:52415/v1',
        apiKeyRequired: false,
        model: 'qwen3-32b',
        models: [{ id: 'qwen3-32b', contextWindow: 262144 }],
        ...overrides,
      },
    },
  });

  it('returns undefined when config is undefined', () => {
    expect(resolveProviderContextWindow(undefined, 'openai', 'gpt-5.5')).toBeUndefined();
  });

  it('resolves a custom model entry window', () => {
    expect(resolveProviderContextWindow(customConfig(), 'custom:exo', 'qwen3-32b')).toBe(262144);
  });

  it('resolves the custom model entry when the provider argument is undefined', () => {
    expect(resolveProviderContextWindow(customConfig(), undefined, 'qwen3-32b')).toBe(262144);
  });

  it('falls back to the provider-level window for a custom provider', () => {
    const cfg = customConfig({ models: [], contextWindow: 8192 });
    expect(resolveProviderContextWindow(cfg, 'custom:exo', 'qwen3-32b')).toBe(8192);
  });

  it('returns undefined for an invalid provider-level window', () => {
    const cfg = customConfig({ models: [], contextWindow: 0 });
    expect(resolveProviderContextWindow(cfg, 'custom:exo', 'qwen3-32b')).toBeUndefined();
  });

  it('returns undefined for a non-number provider-level window', () => {
    const cfg = customConfig({ models: [], contextWindow: '262144' as unknown as number });
    expect(resolveProviderContextWindow(cfg, 'custom:exo', 'qwen3-32b')).toBeUndefined();
  });

  it('floors a fractional provider-level window', () => {
    const cfg = customConfig({ models: [], contextWindow: 8192.7 });
    expect(resolveProviderContextWindow(cfg, 'custom:exo', 'qwen3-32b')).toBe(8192);
  });

  it('resolves a built-in provider-level window', () => {
    const cfg: AutohandConfig = {
      provider: 'openai',
      openai: { apiKey: 'test-key', model: 'gpt-5.5', contextWindow: 258000 },
    };
    expect(resolveProviderContextWindow(cfg, 'openai', 'gpt-5.5')).toBe(258000);
  });

  it('returns undefined when the provider is not configured', () => {
    const cfg: AutohandConfig = { provider: 'openai' };
    expect(resolveProviderContextWindow(cfg, 'openai', 'gpt-5.5')).toBeUndefined();
  });
});
