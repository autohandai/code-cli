/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { SuggestionEngine } from '../../src/core/SuggestionEngine.js';
import type { LLMProvider } from '../../src/providers/LLMProvider.js';
import type { LLMRequest, LLMResponse } from '../../src/types.js';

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

describe('SuggestionEngine priority and stale-response protection', () => {
  it('aborts an in-flight startup suggestion immediately, ignores late resolution, and allows subsequent generate()', async () => {
    const heldResponse = createDeferred<LLMResponse>();
    const signals: Array<AbortSignal | undefined> = [];

    const complete = vi.fn((request: LLMRequest): Promise<LLMResponse> => {
      signals.push(request.signal);
      if (signals.length === 1) {
        return heldResponse.promise;
      }
      return Promise.resolve({
        id: 'turn-2',
        created: Date.now(),
        content: 'Run the test suite',
        raw: {},
      });
    });

    const llm = { complete } as unknown as LLMProvider;
    const engine = new SuggestionEngine(llm);

    const startupPromise = engine.generateFromProjectContext({
      gitStatus: 'M src/index.ts',
      recentFiles: ['src/index.ts'],
    });

    expect(complete).toHaveBeenCalledTimes(1);
    const startupSignal = signals[0];
    expect(startupSignal).toBeDefined();
    expect(startupSignal?.aborted).toBe(false);

    // Preempt on user prompt submit
    engine.cancel();
    engine.clear();

    expect(startupSignal?.aborted).toBe(true);
    await startupPromise;
    expect(engine.getNextPromptSuggestion()).toBeNull();

    // Release the held stale startup response after preemption
    heldResponse.resolve({
      id: 'stale-startup',
      created: Date.now(),
      content: 'Review the uncommitted changes',
      raw: {},
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(engine.getNextPromptSuggestion()).toBeNull();

    // Subsequent post-turn suggestion generation must still work normally
    await engine.generate([
      { role: 'user', content: 'Fix the failing test' },
      { role: 'assistant', content: 'Updated the assertion in the test file.' },
    ]);

    expect(complete).toHaveBeenCalledTimes(2);
    expect(engine.getNextPromptSuggestion()).toBe('Run the test suite');
  });

  it('aborts via external signal and swallows late post-abort provider rejection without unhandledRejection', async () => {
    const heldResponse = createDeferred<LLMResponse>();
    let capturedSignal: AbortSignal | undefined;

    const complete = vi.fn((request: LLMRequest): Promise<LLMResponse> => {
      capturedSignal = request.signal;
      return heldResponse.promise;
    });

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      const llm = { complete } as unknown as LLMProvider;
      const engine = new SuggestionEngine(llm);
      const externalController = new AbortController();

      const startupPromise = engine.generateFromProjectContext(
        {
          gitStatus: 'M src/app.ts',
          recentFiles: ['src/app.ts'],
        },
        { signal: externalController.signal },
      );

      expect(complete).toHaveBeenCalledTimes(1);
      expect(capturedSignal?.aborted).toBe(false);

      externalController.abort();
      expect(capturedSignal?.aborted).toBe(true);
      await startupPromise;

      // Reject the held provider promise after abort has already settled the race
      heldResponse.reject(new Error('Late network socket reset'));
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(unhandledRejections).toEqual([]);
      expect(engine.getNextPromptSuggestion()).toBeNull();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('skips provider call entirely when generateFromProjectContext receives an already-aborted signal', async () => {
    const complete = vi.fn();
    const llm = { complete } as unknown as LLMProvider;
    const engine = new SuggestionEngine(llm);
    const controller = new AbortController();
    controller.abort();

    await engine.generateFromProjectContext(
      {
        gitStatus: 'M src/index.ts',
        recentFiles: ['src/index.ts'],
      },
      { signal: controller.signal },
    );

    expect(complete).not.toHaveBeenCalled();
    expect(engine.getNextPromptSuggestion()).toBeNull();
  });
});
