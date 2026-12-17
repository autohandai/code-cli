/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionExecutor } from '../../../src/core/actionExecutor.js';
import type { FileActionManager } from '../../../src/actions/filesystem.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import { TelemetryManager } from '../../../src/telemetry/TelemetryManager.js';
import type { AgentRuntime } from '../../../src/types.js';
import {
  getContextWindow,
  resolveConfiguredContextWindow,
} from '../../../src/core/context/tokenizer.js';

const { mockSaveConfig, mockCreate, mockGetOpenRouterModelContextWindow } = vi.hoisted(() => ({
  mockSaveConfig: vi.fn(),
  mockCreate: vi.fn(),
  mockGetOpenRouterModelContextWindow: vi.fn<() => Promise<number | undefined>>(),
}));

vi.mock('../../../src/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/config.js')>();
  return {
    ...actual,
    saveConfig: mockSaveConfig,
  };
});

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

vi.mock('../../../src/providers/modelCapabilities.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../../src/providers/modelCapabilities.js')
  >();
  return {
    ...actual,
    getOpenRouterModelContextWindow: mockGetOpenRouterModelContextWindow,
  };
});

const { ProviderConfigManager } = await import('../../../src/core/agent/ProviderConfigManager.js');
const { AutohandAgent } = await import('../../../src/core/agent.js');

function createMockLlm(name = 'openrouter'): LLMProvider {
  return {
    complete: vi.fn(async () => ({
      id: 'test-response',
      created: 0,
      content: '',
      raw: null,
    })),
    getName: () => name,
    isAvailable: vi.fn(async () => true),
    listModels: vi.fn(async () => []),
    setModel: vi.fn(),
  };
}

function createMockFiles(): FileActionManager {
  return {
    root: '/tmp',
    setTurnProvider: vi.fn(),
  } as unknown as FileActionManager;
}

describe('Context window resolution (#785 and #801)', () => {
  const originalEnv = process.env.AUTOHAND_CONTEXT_WINDOW;
  const tempDirs: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.AUTOHAND_CONTEXT_WINDOW;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mockCreate.mockReturnValue(createMockLlm());
    mockGetOpenRouterModelContextWindow.mockResolvedValue(1_000_000);
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.AUTOHAND_CONTEXT_WINDOW;
    } else {
      process.env.AUTOHAND_CONTEXT_WINDOW = originalEnv;
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createWorkspace(): string {
    const dir = mkdtempSync(join(tmpdir(), 'autohand-ctx-window-'));
    tempDirs.push(dir);
    return dir;
  }

  describe('resolveConfiguredContextWindow (#785)', () => {
    it('prefers matching custom model contextWindow over provider-level contextWindow', () => {
      const settings = {
        contextWindow: 131_072,
        models: [
          { id: 'qwen3-32b', contextWindow: 262_144 },
          { id: 'small-model', contextWindow: 32_768 },
        ],
      };

      expect(resolveConfiguredContextWindow(settings, 'qwen3-32b')).toBe(262_144);
      expect(resolveConfiguredContextWindow(settings, 'small-model')).toBe(32_768);
      expect(resolveConfiguredContextWindow(settings, 'other-model')).toBe(131_072);
    });

    it('falls back to provider-level contextWindow when model entry has an invalid value', () => {
      const settings = {
        contextWindow: 131_072,
        models: [
          { id: 'zero', contextWindow: 0 },
          { id: 'negative', contextWindow: -100 },
          { id: 'nan', contextWindow: Number.NaN },
        ],
      };

      expect(resolveConfiguredContextWindow(settings, 'zero')).toBe(131_072);
      expect(resolveConfiguredContextWindow(settings, 'negative')).toBe(131_072);
      expect(resolveConfiguredContextWindow(settings, 'nan')).toBe(131_072);
    });

    it('returns undefined when neither model nor provider defines a valid contextWindow', () => {
      expect(resolveConfiguredContextWindow(null, 'qwen3-32b')).toBeUndefined();
      expect(resolveConfiguredContextWindow({ models: [{ id: 'qwen3-32b' }] }, 'qwen3-32b')).toBeUndefined();
    });
  });

  describe('Startup custom model context window (#785)', () => {
    it('reads a custom provider per-model contextWindow at startup when provider-level contextWindow is omitted', () => {
      const workspaceRoot = createWorkspace();
      const runtime: AgentRuntime = {
        workspaceRoot,
        config: {
          configPath: join(workspaceRoot, 'config.json'),
          provider: 'custom:exo',
          customProviders: {
            exo: {
              id: 'exo',
              displayName: 'EXO',
              apiFormat: 'openai-compatible',
              baseUrl: 'http://localhost:52415/v1',
              apiKeyRequired: false,
              model: 'qwen3-32b',
              models: [{ id: 'qwen3-32b', contextWindow: 262_144 }],
            },
          },
        },
        options: { bare: true },
      };

      const agent = new AutohandAgent(createMockLlm('custom:exo'), createMockFiles(), runtime);
      const contextWindow = (agent as unknown as { contextWindow: number }).contextWindow;

      expect(contextWindow).toBe(262_144);
    });

    it('uses the --model override entry contextWindow over provider-level contextWindow at startup', () => {
      const workspaceRoot = createWorkspace();
      const runtime: AgentRuntime = {
        workspaceRoot,
        config: {
          configPath: join(workspaceRoot, 'config.json'),
          provider: 'custom:exo',
          customProviders: {
            exo: {
              id: 'exo',
              displayName: 'EXO',
              apiFormat: 'openai-compatible',
              baseUrl: 'http://localhost:52415/v1',
              apiKeyRequired: false,
              model: 'default-model',
              contextWindow: 65_536,
              models: [
                { id: 'default-model', contextWindow: 131_072 },
                { id: 'qwen3-32b', contextWindow: 262_144 },
              ],
            },
          },
        },
        options: { bare: true, model: 'qwen3-32b' },
      };

      const agent = new AutohandAgent(createMockLlm('custom:exo'), createMockFiles(), runtime);
      const contextWindow = (agent as unknown as { contextWindow: number }).contextWindow;

      expect(contextWindow).toBe(262_144);
    });

    it('still honors AUTOHAND_CONTEXT_WINDOW over custom per-model contextWindow at startup', () => {
      process.env.AUTOHAND_CONTEXT_WINDOW = '49152';
      const workspaceRoot = createWorkspace();
      const runtime: AgentRuntime = {
        workspaceRoot,
        config: {
          configPath: join(workspaceRoot, 'config.json'),
          provider: 'custom:exo',
          customProviders: {
            exo: {
              id: 'exo',
              displayName: 'EXO',
              apiFormat: 'openai-compatible',
              baseUrl: 'http://localhost:52415/v1',
              apiKeyRequired: false,
              model: 'qwen3-32b',
              models: [{ id: 'qwen3-32b', contextWindow: 262_144 }],
            },
          },
        },
        options: { bare: true },
      };

      const agent = new AutohandAgent(createMockLlm('custom:exo'), createMockFiles(), runtime);
      const contextWindow = (agent as unknown as { contextWindow: number }).contextWindow;

      expect(contextWindow).toBe(49_152);
    });
  });

  describe('AUTOHAND_CONTEXT_WINDOW honored after /model switch (#801)', () => {
    function createManager(runtime: AgentRuntime) {
      const updateContextWindow = vi.fn();
      const manager = new ProviderConfigManager(
        runtime,
        () => createMockLlm(),
        vi.fn(),
        () => runtime.config.provider ?? 'openrouter',
        vi.fn(),
        () => undefined,
        vi.fn(),
        new TelemetryManager({ enabled: false }),
        {} as ActionExecutor,
        updateContextWindow,
        vi.fn(),
        vi.fn(),
      );
      return { manager, updateContextWindow };
    }

    it('honors AUTOHAND_CONTEXT_WINDOW across custom, OpenRouter, Autohand AI, and Anthropic model switches', async () => {
      process.env.AUTOHAND_CONTEXT_WINDOW = '65536';

      const runtime: AgentRuntime = {
        workspaceRoot: '/repo',
        config: {
          configPath: '/tmp/config.json',
          provider: 'openrouter',
          openrouter: { apiKey: 'or-key', model: 'openai/gpt-4o' },
          anthropic: { apiKey: 'ant-key', model: 'claude-opus-4-1' },
          autohandai: { plan: 'cloud', authMode: 'account', accountToken: 'tok', model: 'fantail' },
          customProviders: {
            exo: {
              id: 'exo',
              displayName: 'EXO',
              apiFormat: 'openai-compatible',
              baseUrl: 'http://localhost:52415/v1',
              apiKeyRequired: false,
              model: 'other',
              contextWindow: 524_288,
              models: [{ id: 'qwen3-32b', contextWindow: 262_144 }],
            },
          },
        },
        options: { model: 'openai/gpt-4o' },
      };

      const { manager, updateContextWindow } = createManager(runtime);

      // 1. Custom provider with per-model & provider-level contextWindow
      await manager.applyModelChangeRemote('custom:exo', 'qwen3-32b');
      expect(updateContextWindow).toHaveBeenLastCalledWith(65_536);

      // 2. OpenRouter metadata branch
      await manager.applyModelChangeRemote('openrouter', 'anthropic/claude-sonnet-5');
      expect(updateContextWindow).toHaveBeenLastCalledWith(65_536);
      expect(mockGetOpenRouterModelContextWindow).not.toHaveBeenCalled();

      // 3. Autohand AI catalog branch
      await manager.applyModelChangeRemote('autohandai', 'moa');
      expect(updateContextWindow).toHaveBeenLastCalledWith(65_536);

      // 4. Anthropic catalog branch
      await manager.applyModelChangeRemote('anthropic', 'claude-sonnet-5');
      expect(updateContextWindow).toHaveBeenLastCalledWith(65_536);
    });

    it('uses provider and catalog metadata normally when AUTOHAND_CONTEXT_WINDOW is unset or invalid', async () => {
      process.env.AUTOHAND_CONTEXT_WINDOW = 'not-a-number';

      const runtime: AgentRuntime = {
        workspaceRoot: '/repo',
        config: {
          configPath: '/tmp/config.json',
          provider: 'openrouter',
          openrouter: { apiKey: 'or-key', model: 'openai/gpt-4o' },
          anthropic: { apiKey: 'ant-key', model: 'claude-opus-4-1' },
          autohandai: { plan: 'cloud', authMode: 'account', accountToken: 'tok', model: 'fantail' },
          customProviders: {
            exo: {
              id: 'exo',
              displayName: 'EXO',
              apiFormat: 'openai-compatible',
              baseUrl: 'http://localhost:52415/v1',
              apiKeyRequired: false,
              model: 'other',
              models: [{ id: 'qwen3-32b', contextWindow: 262_144 }],
            },
          },
        },
        options: { model: 'openai/gpt-4o' },
      };

      const { manager, updateContextWindow } = createManager(runtime);

      await manager.applyModelChangeRemote('custom:exo', 'qwen3-32b');
      expect(updateContextWindow).toHaveBeenLastCalledWith(262_144);

      mockGetOpenRouterModelContextWindow.mockResolvedValueOnce(512_000);
      await manager.applyModelChangeRemote('openrouter', 'custom/or-model');
      expect(updateContextWindow).toHaveBeenLastCalledWith(512_000);

      await manager.applyModelChangeRemote('autohandai', 'moa');
      expect(updateContextWindow).toHaveBeenLastCalledWith(1_000_000);

      await manager.applyModelChangeRemote('anthropic', 'claude-sonnet-5');
      expect(updateContextWindow).toHaveBeenLastCalledWith(1_000_000);

      // Verify getContextWindow matches when env is invalid
      expect(getContextWindow('qwen3-32b', 262_144)).toBe(262_144);
    });
  });
});
