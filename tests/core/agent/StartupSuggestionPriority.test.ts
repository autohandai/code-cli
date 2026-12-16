/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SuggestionEngine } from '../../../src/core/SuggestionEngine.js';
import {
  executeAgentInstructionTurn,
  preemptPendingStartupSuggestion,
  runAgentInteractive,
  type AgentLifecycleHost,
} from '../../../src/core/agent/AgentLifecycleRunner.js';
import { handleAgentInkSubmittedInstruction } from '../../../src/core/agent/AgentUIRuntime.js';
import { InkRenderer } from '../../../src/ui/ink/InkRenderer.js';
import * as sharedGitStatus from '../../../src/core/agent/SharedGitStatus.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import type { LLMRequest, LLMResponse } from '../../../src/types.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function overrideStdinTTY(value: boolean): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', {
    value,
    configurable: true,
    writable: true,
  });

  return () => {
    if (descriptor) {
      Object.defineProperty(process.stdin, 'isTTY', descriptor);
    } else {
      delete (process.stdin as typeof process.stdin & { isTTY?: boolean }).isTTY;
    }
  };
}

describe('Startup suggestion priority', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preempts startup suggestion during git context gathering with 0 LLM calls', async () => {
    const restoreTTY = overrideStdinTTY(true);
    const gitStatusDeferred = createDeferred<string | undefined>();
    vi.spyOn(sharedGitStatus, 'readSharedGitStatus').mockReturnValue(gitStatusDeferred.promise);

    const complete = vi.fn();
    const suggestionEngine = new SuggestionEngine({ complete } as unknown as LLMProvider);
    const persistentInputSetPending = vi.fn();
    const inkSetPending = vi.fn();
    const inkAddQueued = vi.fn();
    const inkAddUserMessage = vi.fn();

    let capturedPendingPromise: Promise<void> | null = null;

    const host: AgentLifecycleHost = {
      runtime: {
        workspaceRoot: '/test/workspace',
        config: { provider: 'openrouter', openrouter: { model: 'test-model' } },
      },
      pendingInkInstructions: [],
      mcpStartupCoordinator: {
        prepareForInteractiveStartup: vi.fn(),
      },
      useInkRenderer: false,
      inkRenderer: {
        isRunning: () => true,
        setPendingSuggestion: inkSetPending,
        addQueuedInstruction: inkAddQueued,
        addUserMessage: inkAddUserMessage,
        isDuplicateQueuedInstruction: () => false,
      },
      persistentInput: {
        setPendingSuggestion: persistentInputSetPending,
      },
      workspaceFileCollector: {
        getCachedFiles: () => ['src/index.ts'],
      },
      suggestionEngine,
      startupSuggestionController: null,
      isStartupSuggestion: false,
      pendingSuggestion: null,
      isInstructionActive: false,
      performBackgroundInit: vi.fn().mockResolvedValue(undefined),
      getParallelismLimit: () => 2,
      installExitSignalHandlers: vi.fn(),
      removeExitSignalHandlers: vi.fn(),
      runInteractiveLoop: vi.fn(async () => {
        capturedPendingPromise = host.pendingSuggestion;
        // User submits a prompt while git status is still pending
        await handleAgentInkSubmittedInstruction(host, 'Explain the architecture');
      }),
    };

    try {
      await runAgentInteractive(host);

      // Verify preemption happened immediately
      expect(host.startupSuggestionController).toBeNull();
      expect(host.isStartupSuggestion).toBe(false);
      expect(host.pendingSuggestion).toBeNull();
      expect(inkSetPending).toHaveBeenLastCalledWith(undefined);
      expect(persistentInputSetPending).toHaveBeenLastCalledWith(undefined);

      // Release git status after submit
      gitStatusDeferred.resolve('M src/index.ts');
      await capturedPendingPromise;

      expect(complete).not.toHaveBeenCalled();
      expect(suggestionEngine.getNextPromptSuggestion()).toBeNull();
    } finally {
      restoreTTY();
    }
  });

  it('does not preempt startup suggestion when submitting a slash command in Ink mode', async () => {
    const controller = new AbortController();
    const cancelSpy = vi.fn();
    const clearSpy = vi.fn();
    const inkSetPending = vi.fn();

    const host: AgentLifecycleHost = {
      isInstructionActive: false,
      startupSuggestionController: controller,
      isStartupSuggestion: true,
      pendingSuggestion: Promise.resolve(),
      suggestionEngine: {
        cancel: cancelSpy,
        clear: clearSpy,
      },
      inkRenderer: {
        isRunning: () => true,
        isDuplicateQueuedInstruction: () => false,
        addQueuedInstruction: vi.fn(),
        addUserMessage: vi.fn(),
        setPendingSuggestion: inkSetPending,
      },
    };

    await handleAgentInkSubmittedInstruction(host, '/help');

    expect(controller.signal.aborted).toBe(false);
    expect(host.startupSuggestionController).toBe(controller);
    expect(host.isStartupSuggestion).toBe(true);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();
    expect(inkSetPending).not.toHaveBeenCalled();
  });

  it('preempts startup suggestion in readline mode even after PromptInstructionReader cleared isStartupSuggestion', async () => {
    const heldResponse = createDeferred<LLMResponse>();
    let capturedSignal: AbortSignal | undefined;

    const complete = vi.fn((request: LLMRequest): Promise<LLMResponse> => {
      if (!capturedSignal) {
        capturedSignal = request.signal;
        return heldResponse.promise;
      }
      return Promise.resolve({
        id: 'post-turn',
        created: Date.now(),
        content: 'Add unit tests for the handler',
        raw: {},
      });
    });

    const suggestionEngine = new SuggestionEngine({ complete } as unknown as LLMProvider);
    const startupController = new AbortController();
    const startupPromise = suggestionEngine.generateFromProjectContext(
      {
        gitStatus: 'M src/handler.ts',
        recentFiles: ['src/handler.ts'],
      },
      { signal: startupController.signal },
    );

    let signalAbortedWhenInstructionRan = false;
    const host: AgentLifecycleHost = {
      startupSuggestionController: startupController,
      // PromptInstructionReader clears these two when opening the readline prompt,
      // before the user submits the instruction.
      isStartupSuggestion: false,
      pendingSuggestion: null,
      suggestionEngine,
      persistentInput: { setPendingSuggestion: vi.fn() },
      inkRenderer: { setPendingSuggestion: vi.fn() },
      runInstruction: vi.fn(async () => {
        signalAbortedWhenInstructionRan = Boolean(capturedSignal?.aborted);
        return true;
      }),
    };

    const result = await executeAgentInstructionTurn(host, 'Explain src/handler.ts');

    expect(result).toBe(true);
    expect(signalAbortedWhenInstructionRan).toBe(true);
    expect(startupController.signal.aborted).toBe(true);
    expect(host.startupSuggestionController).toBeNull();
    await startupPromise;

    // Late startup response must not populate a stale suggestion
    heldResponse.resolve({
      id: 'stale-startup',
      created: Date.now(),
      content: 'Review uncommitted handler changes',
      raw: {},
    });
    await Promise.resolve();
    expect(suggestionEngine.getNextPromptSuggestion()).toBeNull();

    // Future post-turn suggestions must continue working normally
    await suggestionEngine.generate([
      { role: 'user', content: 'Explain src/handler.ts' },
      { role: 'assistant', content: 'It routes incoming requests.' },
    ]);
    expect(suggestionEngine.getNextPromptSuggestion()).toBe('Add unit tests for the handler');
  });

  it('preemptPendingStartupSuggestion is a no-op when no startup suggestion is active', () => {
    const cancelSpy = vi.fn();
    const clearSpy = vi.fn();
    const setPendingSpy = vi.fn();
    const postTurnPromise = Promise.resolve();

    const host: AgentLifecycleHost = {
      startupSuggestionController: null,
      isStartupSuggestion: false,
      pendingSuggestion: postTurnPromise,
      suggestionEngine: { cancel: cancelSpy, clear: clearSpy },
      inkRenderer: { setPendingSuggestion: setPendingSpy },
      persistentInput: { setPendingSuggestion: setPendingSpy },
    };

    preemptPendingStartupSuggestion(host);

    expect(host.pendingSuggestion).toBe(postTurnPromise);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();
    expect(setPendingSpy).not.toHaveBeenCalled();
  });

  it('invalidates stale InkRenderer.setPendingSuggestion promises and protects active drafts', async () => {
    let currentSuggestion: string | undefined = 'Review uncommitted changes';
    const renderer = new InkRenderer({
      onInstruction: vi.fn(),
      onEscape: vi.fn(),
      onCtrlC: vi.fn(),
      suggestionProvider: () => currentSuggestion,
    });

    const firstPending = createDeferred<void>();
    renderer.setPendingSuggestion(firstPending.promise);
    // Invalidate via undefined (preemption)
    renderer.setPendingSuggestion(undefined);

    firstPending.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(renderer.getState().suggestionRefreshId).toBeUndefined();

    // Draft protection: when user has typed a draft, resolving a valid pending suggestion
    // must neither overwrite currentInput nor bump suggestionRefreshId.
    renderer.setInput('my in-progress draft');
    const draftPending = createDeferred<void>();
    renderer.setPendingSuggestion(draftPending.promise);
    draftPending.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(renderer.getState().currentInput).toBe('my in-progress draft');
    expect(renderer.getState().suggestionRefreshId).toBeUndefined();

    // Superseding a pending suggestion with a newer one: stale promise is ignored,
    // newer promise bumps suggestionRefreshId monotonically when composer is empty.
    renderer.setInput('');
    const stalePending = createDeferred<void>();
    const freshPending = createDeferred<void>();
    renderer.setPendingSuggestion(stalePending.promise);
    renderer.setPendingSuggestion(freshPending.promise);

    stalePending.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderer.getState().suggestionRefreshId).toBeUndefined();

    currentSuggestion = 'Run the unit tests';
    freshPending.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderer.getState().suggestionRefreshId).toBe(1);
    expect(renderer.getState().currentInput).toBe('');
  });
});
