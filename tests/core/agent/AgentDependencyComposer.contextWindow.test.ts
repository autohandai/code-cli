import { describe, expect, it, vi } from 'vitest';
import { AutohandAgent } from '../../../src/core/agent.js';
import type { FileActionManager } from '../../../src/actions/filesystem.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import type { AgentRuntime, CustomProviderModel } from '../../../src/types.js';
import type { ContextOrchestrator } from '../../../src/core/context/orchestrator.js';

interface AgentContextState {
  llm: LLMProvider;
  contextWindow: number;
  contextOrchestrator: ContextOrchestrator;
}

function createAgent(
  getContextWindow: () => Promise<number | undefined>,
  configuredWindow?: number,
  options: AgentRuntime['options'] = {},
): { state: AgentContextState; runtime: AgentRuntime } {
  const provider: LLMProvider = {
    getName: () => 'llamacpp',
    complete: vi.fn(),
    isAvailable: vi.fn(async () => true),
    listModels: vi.fn(async () => ['canvas-pirate']),
    setModel: vi.fn(),
    getContextWindow,
  };
  const files = {
    root: '/test/workspace',
    setTurnProvider: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
  } as unknown as FileActionManager;
  const runtime: AgentRuntime = {
    config: {
      configPath: '/test/config.json',
      provider: 'llamacpp',
      llamacpp: { model: 'canvas-pirate', contextWindow: configuredWindow },
      permissions: { mode: 'unrestricted' },
      ui: { useInkRenderer: false },
    },
    workspaceRoot: '/test/workspace',
    options: { model: 'canvas-pirate', ...options },
  };
  const agent = new AutohandAgent(provider, files, runtime);
  return { state: agent as unknown as AgentContextState, runtime };
}

function createCustomProviderAgent(options: {
  models?: CustomProviderModel[];
  providerContextWindow?: number;
  reportedWindow?: number;
  runtimeOptions?: AgentRuntime['options'];
} = {}): { state: AgentContextState; runtime: AgentRuntime } {
  const provider: LLMProvider = {
    getName: () => 'custom:exo',
    complete: vi.fn(),
    isAvailable: vi.fn(async () => true),
    listModels: vi.fn(async () => ['qwen3-32b']),
    setModel: vi.fn(),
    ...(options.reportedWindow !== undefined
      ? { getContextWindow: async () => options.reportedWindow }
      : {}),
  };
  const files = {
    root: '/test/workspace',
    setTurnProvider: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
  } as unknown as FileActionManager;
  const runtime: AgentRuntime = {
    config: {
      configPath: '/test/config.json',
      provider: 'custom:exo',
      customProviders: {
        exo: {
          id: 'exo',
          displayName: 'Exo',
          apiFormat: 'openai-compatible',
          baseUrl: 'http://localhost:52415/v1',
          apiKeyRequired: false,
          model: 'qwen3-32b',
          contextWindow: options.providerContextWindow,
          models: options.models ?? [],
        },
      },
      permissions: { mode: 'unrestricted' },
      ui: { useInkRenderer: false },
    },
    workspaceRoot: '/test/workspace',
    options: { model: 'qwen3-32b', ...options.runtimeOptions },
  };
  const agent = new AutohandAgent(provider, files, runtime);
  return { state: agent as unknown as AgentContextState, runtime };
}

describe('AgentDependencyComposer runtime context discovery', () => {
  it('keeps startup synchronous while applying the server context when it arrives', async () => {
    const metadata = Promise.withResolvers<number | undefined>();
    const discovery = vi.fn(() => metadata.promise);
    const { state } = createAgent(discovery);
    expect(state.contextWindow).toBe(128000);
    expect(discovery).toHaveBeenCalledOnce();
    const setContextWindow = vi.spyOn(state.contextOrchestrator, 'setContextWindow');

    metadata.resolve(4096);
    await vi.waitFor(() => expect(state.contextWindow).toBe(4096));
    expect(setContextWindow).toHaveBeenCalledWith(4096);
  });

  it.each([1024, 32768])('caps configured context %s by the actual server limit', async (configured) => {
    const { state } = createAgent(async () => 4096, configured);
    await vi.waitFor(() => expect(state.contextWindow).toBe(Math.min(configured, 4096)));
  });

  it('uses an authoritative server limit larger than a model-name estimate', async () => {
    const { state } = createAgent(async () => 262144);
    await vi.waitFor(() => expect(state.contextWindow).toBe(262144));
  });

  it('ignores an old provider result after the user switches providers', async () => {
    const metadata = Promise.withResolvers<number | undefined>();
    const { state, runtime } = createAgent(() => metadata.promise);
    state.llm = { ...state.llm, getName: () => 'openai' };
    runtime.config.provider = 'openai';
    metadata.resolve(4096);
    await metadata.promise;
    await Promise.resolve();
    expect(state.contextWindow).toBe(128000);
  });

  it('ignores an old model result even when the provider instance is reused', async () => {
    const metadata = Promise.withResolvers<number | undefined>();
    const { state, runtime } = createAgent(() => metadata.promise);
    runtime.options.model = 'another-model';
    metadata.resolve(4096);
    await metadata.promise;
    await Promise.resolve();
    expect(state.contextWindow).toBe(128000);
  });

  it('retains the configured fallback when metadata is unavailable', async () => {
    const { state } = createAgent(async () => undefined, 8192);
    await Promise.resolve();
    expect(state.contextWindow).toBe(8192);
  });

  it('retains the fallback when metadata discovery fails', async () => {
    const { state } = createAgent(async () => { throw new Error('offline'); }, 8192);
    await Promise.resolve();
    await Promise.resolve();
    expect(state.contextWindow).toBe(8192);
  });

  it.each([{ bare: true }, { daemon: false }])('does not make optional metadata calls for %j', (options) => {
    const discovery = vi.fn(async () => 4096);
    createAgent(discovery, undefined, options);
    expect(discovery).not.toHaveBeenCalled();
  });
});

describe('AgentDependencyComposer custom model context window', () => {
  it('reads a custom model context window at startup', () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'qwen3-32b', contextWindow: 262144 }],
    });
    expect(state.contextWindow).toBe(262144);
  });

  it('prefers the model entry over the provider-level context window', () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'qwen3-32b', contextWindow: 262144 }],
      providerContextWindow: 8192,
    });
    expect(state.contextWindow).toBe(262144);
  });

  it('falls back to the provider-level window when the model has no entry', () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'other-model', contextWindow: 262144 }],
      providerContextWindow: 8192,
    });
    expect(state.contextWindow).toBe(8192);
  });

  it('falls back to the inferred window when neither is configured', () => {
    const { state } = createCustomProviderAgent({ models: [] });
    expect(state.contextWindow).toBe(128000);
  });

  it('treats an invalid model entry as absent and uses the provider-level window', () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'qwen3-32b', contextWindow: 0 }],
      providerContextWindow: 8192,
    });
    expect(state.contextWindow).toBe(8192);
  });

  it('floors a fractional model context window', () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'qwen3-32b', contextWindow: 262144.9 }],
    });
    expect(state.contextWindow).toBe(262144);
  });

  it('caps a custom model window by an authoritative server limit', async () => {
    const { state } = createCustomProviderAgent({
      models: [{ id: 'qwen3-32b', contextWindow: 262144 }],
      reportedWindow: 4096,
    });
    await vi.waitFor(() => expect(state.contextWindow).toBe(4096));
  });

  it('uses an authoritative server limit larger than a model-name estimate', async () => {
    const { state } = createCustomProviderAgent({ models: [], reportedWindow: 262144 });
    await vi.waitFor(() => expect(state.contextWindow).toBe(262144));
  });
});
