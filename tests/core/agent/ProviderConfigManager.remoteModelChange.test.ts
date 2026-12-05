/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecutor } from '../../../src/core/actionExecutor.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import { TelemetryManager } from '../../../src/telemetry/TelemetryManager.js';
import type { AgentRuntime } from '../../../src/types.js';
import { AgentDelegator } from '../../../src/core/agents/AgentDelegator.js';
import { AgentRegistry } from '../../../src/core/agents/AgentRegistry.js';

// Hoisted so the factories below see initialized mocks even when a static
// import chain evaluates the mocked modules before this file's body runs.
const { mockSaveConfig, mockCreate } = vi.hoisted(() => ({
  mockSaveConfig: vi.fn(),
  mockCreate: vi.fn(),
}));

vi.mock('../../../src/config.js', () => ({
  saveConfig: mockSaveConfig,
  getProviderConfig: (config: Record<string, unknown>, provider?: string) => {
    const chosen = provider ?? (config.provider as string | undefined);
    return chosen ? (config[chosen] as Record<string, unknown> | null) ?? null : null;
  },
}));

vi.mock('../../../src/providers/ProviderFactory.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../../src/providers/ProviderFactory.js')
  >();
  return {
    ...actual,
    ProviderFactory: {
      create: mockCreate,
      isValidProvider: actual.ProviderFactory.isValidProvider,
      getRuntimeProviderDisplayName: actual.ProviderFactory.getRuntimeProviderDisplayName,
    },
  };
});

vi.mock('../../../src/i18n/index.js', () => ({
  t: (key: string) => key,
}));

vi.mock('chalk', () => ({
  default: {
    green: (s: string) => s,
    red: (s: string) => s,
    gray: (s: string) => s,
    cyan: (s: string) => s,
    yellow: (s: string) => s,
    white: (s: string) => s,
  },
}));

const { ProviderConfigManager } = await import('../../../src/core/agent/ProviderConfigManager.js');

function createMockLlm(): LLMProvider {
  return {
    complete: vi.fn(async () => ({
      id: 'test-response',
      created: 0,
      content: '',
      raw: null,
    })),
    getName: () => 'openrouter',
    isAvailable: vi.fn(async () => true),
    listModels: vi.fn(async () => []),
    setModel: vi.fn(),
  };
}

describe('ProviderConfigManager.applyModelChangeRemote', () => {
  let runtime: AgentRuntime;
  let manager: InstanceType<typeof ProviderConfigManager>;
  let setLlm: ReturnType<typeof vi.fn>;
  let setActiveProvider: ReturnType<typeof vi.fn>;
  let setDelegator: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mockCreate.mockReturnValue(createMockLlm());

    runtime = {
      workspaceRoot: '/repo',
      config: {
        configPath: '/tmp/config.json',
        provider: 'openrouter',
        openrouter: { apiKey: 'key', model: 'tencent/hy3:free' },
      },
      options: { model: 'tencent/hy3:free' },
    };
    setLlm = vi.fn();
    setActiveProvider = vi.fn();
    setDelegator = vi.fn();

    manager = new ProviderConfigManager(
      runtime,
      createMockLlm,
      setLlm,
      () => runtime.config.provider ?? 'openrouter',
      setActiveProvider,
      () => undefined,
      setDelegator,
      new TelemetryManager({ enabled: false }),
      {} as ActionExecutor,
      vi.fn(),
      vi.fn(),
      vi.fn(),
    );
  });

  it('refreshes an active extension provider and delegator without persisting or changing the model', () => {
    runtime.config.provider = 'extension:live';
    manager.refreshExtensionProvider();
    expect(mockCreate).toHaveBeenCalledWith(runtime.config);
    expect(setLlm).toHaveBeenCalledOnce();
    expect(setDelegator).toHaveBeenCalledOnce();
    expect(setActiveProvider).toHaveBeenCalledWith('extension:live');
    expect(mockCreate.mock.results[0].value.setModel).toHaveBeenCalledWith('tencent/hy3:free');
    expect(mockSaveConfig).not.toHaveBeenCalled();
  });

  it('leaves built-in providers alone during an extension refresh', () => {
    manager.refreshExtensionProvider();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(setLlm).not.toHaveBeenCalled();
  });

  it('switches provider and model, persists config, and reinitializes the LLM client', async () => {
    const result = await manager.applyModelChangeRemote('openrouter', 'anthropic/claude-sonnet-4.5');

    expect(result).toEqual({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4.5',
      status: 'applied',
    });
    expect(runtime.options.model).toBe('anthropic/claude-sonnet-4.5');
    expect(runtime.config.openrouter.model).toBe('anthropic/claude-sonnet-4.5');
    expect(mockSaveConfig).toHaveBeenCalledWith(runtime.config);
    expect(setLlm).toHaveBeenCalled();
    expect(setDelegator).toHaveBeenCalled();
    expect(setActiveProvider).toHaveBeenCalledWith('openrouter');
  });

  it('applies the phone\'s Moa reasoning effort and drops it for Fantail', async () => {
    runtime.config.provider = 'autohandai';
    runtime.config.autohandai = { plan: 'cloud', authMode: 'account', accountToken: 'tok', model: 'fantail' };
    runtime.options.model = 'fantail';

    expect((await manager.applyModelChangeRemote('autohandai', 'moa', { reasoningEffort: 'xhigh' })).status).toBe('applied');
    expect(runtime.config.autohandai.model).toBe('moa');
    expect(runtime.config.autohandai.reasoningEffort).toBe('xhigh');

    // Effort only, same model.
    await manager.applyModelChangeRemote('autohandai', 'moa', { reasoningEffort: 'medium' });
    expect(runtime.config.autohandai.reasoningEffort).toBe('medium');

    // An effort Moa does not offer is ignored.
    await manager.applyModelChangeRemote('autohandai', 'moa', { reasoningEffort: 'none' });
    expect(runtime.config.autohandai.reasoningEffort).toBe('medium');

    await manager.applyModelChangeRemote('autohandai', 'deepseek-v4-flash');
    expect(runtime.config.autohandai.reasoningEffort).toBe('high');
    await manager.applyModelChangeRemote('autohandai', 'deepseek-v4-flash', { reasoningEffort: 'max' });
    expect(runtime.config.autohandai.reasoningEffort).toBe('max');

    await manager.applyModelChangeRemote('autohandai', 'fantail', { reasoningEffort: 'high' });
    expect(runtime.config.autohandai.model).toBe('fantail');
    expect(runtime.config.autohandai.reasoningEffort).toBeUndefined();
  });

  it.each([4096, 262144])('refreshes the llama.cpp server limit to %s without waiting before switching', async (limit) => {
    const metadata = Promise.withResolvers<number | undefined>();
    const nextProvider: LLMProvider = {
      ...createMockLlm(),
      getName: () => 'llamacpp',
      getContextWindow: vi.fn(() => metadata.promise),
    };
    let activeProvider = createMockLlm();
    const contextUpdates = vi.fn();
    runtime.config.llamacpp = { model: 'old-model', baseUrl: 'http://localhost:8080' };
    mockCreate.mockReturnValue(nextProvider);
    manager = new ProviderConfigManager(
      runtime, () => activeProvider,
      (provider) => { activeProvider = provider; },
      () => runtime.config.provider ?? 'openrouter', setActiveProvider,
      () => undefined, setDelegator, new TelemetryManager({ enabled: false }),
      {} as ActionExecutor, contextUpdates, vi.fn(), vi.fn(),
    );

    const result = await manager.applyModelChangeRemote('llamacpp', 'canvas-pirate');
    expect(result.status).toBe('applied');
    expect(nextProvider.getContextWindow).toHaveBeenCalledOnce();
    metadata.resolve(limit);
    await vi.waitFor(() => expect(contextUpdates).toHaveBeenLastCalledWith(limit));
  });

  it('does not apply a stale context limit after a second model switch', async () => {
    const firstMetadata = Promise.withResolvers<number | undefined>();
    const secondMetadata = Promise.withResolvers<number | undefined>();
    const firstProvider: LLMProvider = {
      ...createMockLlm(), getName: () => 'llamacpp', getContextWindow: () => firstMetadata.promise,
    };
    const secondProvider: LLMProvider = {
      ...createMockLlm(), getName: () => 'llamacpp', getContextWindow: () => secondMetadata.promise,
    };
    let activeProvider = createMockLlm();
    const contextUpdates = vi.fn();
    runtime.config.llamacpp = { model: 'old-model', baseUrl: 'http://localhost:8080' };
    mockCreate.mockReturnValueOnce(firstProvider).mockReturnValueOnce(secondProvider);
    manager = new ProviderConfigManager(
      runtime, () => activeProvider,
      (provider) => { activeProvider = provider; },
      () => runtime.config.provider ?? 'openrouter', setActiveProvider,
      () => undefined, setDelegator, new TelemetryManager({ enabled: false }),
      {} as ActionExecutor, contextUpdates, vi.fn(), vi.fn(),
    );

    await manager.applyModelChangeRemote('llamacpp', 'canvas-pirate');
    await manager.applyModelChangeRemote('llamacpp', 'another-model');
    secondMetadata.resolve(8192);
    await vi.waitFor(() => expect(contextUpdates).toHaveBeenLastCalledWith(8192));
    firstMetadata.resolve(4096);
    await firstMetadata.promise;
    await Promise.resolve();
    expect(contextUpdates).toHaveBeenLastCalledWith(8192);
  });

  it('preserves live subagent observers after switching the provider model', async () => {
    const registry = AgentRegistry.getInstance();
    vi.spyOn(registry, 'loadAgents').mockResolvedValue();
    vi.spyOn(registry, 'getAgent').mockReturnValue({
      name: 'reader', description: 'Reader', systemPrompt: 'Read source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    });
    const onSubagentStart = vi.fn();
    const onSubagentStop = vi.fn();
    const previous = new AgentDelegator(createMockLlm(), {} as ActionExecutor, { onSubagentStart, onSubagentStop });
    manager = new ProviderConfigManager(
      runtime, createMockLlm, setLlm, () => 'openrouter', setActiveProvider,
      () => previous, setDelegator, new TelemetryManager({ enabled: false }),
      {} as ActionExecutor, vi.fn(), vi.fn(), vi.fn(),
    );

    await manager.applyModelChangeRemote('openrouter', 'anthropic/claude-sonnet-4.5');
    const changed: AgentDelegator = setDelegator.mock.calls[0]![0];
    await changed.delegateTaskForTool('reader', 'Read source.');
    expect(onSubagentStart).toHaveBeenCalledOnce();
    expect(onSubagentStop).toHaveBeenCalledOnce();
  });

  it('rejects an unrecognized provider without touching runtime state', async () => {
    const result = await manager.applyModelChangeRemote('not-a-real-provider', 'anthropic/claude-sonnet-4.5');

    expect(result.status).toBe('failed');
    expect(result.error).toContain('not-a-real-provider');
    expect(runtime.options.model).toBe('tencent/hy3:free');
    expect(mockSaveConfig).not.toHaveBeenCalled();
    expect(setLlm).not.toHaveBeenCalled();
  });

  it('preserves custom model reasoning effort and label when switching models', async () => {
    const selected = { id: 'qwen', label: 'Qwen', reasoningEffort: 'none' } as const;
    runtime.config.customProviders = {
      exo: {
        id: 'exo', displayName: 'EXO', apiFormat: 'openai-compatible',
        baseUrl: 'http://localhost:52415/v1', model: 'other', models: [selected],
      },
    };

    const result = await manager.applyModelChangeRemote('custom:exo', selected.id);

    expect(result.status).toBe('applied');
    expect(runtime.config.customProviders.exo.models).toEqual([expect.objectContaining(selected)]);
  });

  it('rejects an unconfigured custom provider without touching runtime state', async () => {
    const initialConfig = structuredClone(runtime.config);
    const initialOptions = structuredClone(runtime.options);

    const result = await manager.applyModelChangeRemote('custom:missing', 'missing/model');

    expect(result).toEqual({
      provider: 'custom:missing',
      model: 'missing/model',
      status: 'failed',
      error: 'Unknown provider: custom:missing',
    });
    expect(runtime.config).toEqual(initialConfig);
    expect(runtime.options).toEqual(initialOptions);
    expect(mockSaveConfig).not.toHaveBeenCalled();
    expect(setLlm).not.toHaveBeenCalled();
    expect(setDelegator).not.toHaveBeenCalled();
    expect(setActiveProvider).not.toHaveBeenCalled();
  });

  it('rejects an empty model id', async () => {
    const result = await manager.applyModelChangeRemote('openrouter', '   ');

    expect(result.status).toBe('failed');
    expect(runtime.options.model).toBe('tencent/hy3:free');
    expect(mockSaveConfig).not.toHaveBeenCalled();
  });

  it('reports failed with the underlying error message if applying throws', async () => {
    mockCreate.mockImplementation(() => {
      throw new Error('OpenRouter rejected the request');
    });

    const result = await manager.applyModelChangeRemote('openrouter', 'anthropic/claude-sonnet-4.5');

    expect(result).toEqual({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4.5',
      status: 'failed',
      error: 'OpenRouter rejected the request',
    });
  });
});
