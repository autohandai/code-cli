/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DreamEngine,
  parseDreamInsights,
  type DreamLLMClient,
  type DreamMemoryStore,
} from '../../../src/core/dream/DreamEngine.js';
import type { DreamConfig, DreamContext, DreamCycleSummary } from '../../../src/core/dream/types.js';
import type { LLMRequest, LLMResponse } from '../../../src/types.js';
import type { MemoryEntry } from '../../../src/memory/types.js';

function createContext(focus: 'last-change' | 'repository' = 'last-change'): DreamContext {
  return {
    focus,
    gitStatus: focus === 'last-change' ? '## main\n M src/index.ts' : '## main',
    gitDiffStat: focus === 'last-change' ? ' src/index.ts | 4 ++--' : '',
    gitDiff: focus === 'last-change' ? '+const timeout = 5000;' : '',
    recentCommits: focus === 'last-change' ? 'abc1234 feat: update runtime' : '',
  };
}

function createMemoryStore() {
  const stored: MemoryEntry[] = [];
  let seq = 0;
  const scope = '["/repo","/repo/.autohand/memory",null]';

  const store = vi.fn(
    async (
      content: string,
      _level: 'project' | 'user',
      tags?: string[],
      source?: string,
      _origin?: MemoryEntry['origin'] | null,
      _expectedProjectScope?: string,
    ): Promise<MemoryEntry> => {
      seq += 1;
      const now = new Date().toISOString();
      const entry: MemoryEntry = {
        id: `mem-${seq}`,
        content,
        createdAt: now,
        updatedAt: now,
        tags,
        source,
      };
      stored.push(entry);
      return entry;
    },
  );

  const list = vi.fn(async (): Promise<MemoryEntry[]> => [...stored]);
  const getProjectMemoryScope = vi.fn((): string | undefined => scope);

  const manager: DreamMemoryStore = {
    store,
    list,
    getProjectMemoryScope,
  };

  return { manager, stored, store, list, getProjectMemoryScope, scope };
}

function createConfig(overrides: Partial<DreamConfig> = {}): DreamConfig {
  return {
    enabled: true,
    idleTimeoutMinutes: 10,
    maxMemoriesPerDream: 3,
    scope: 'project',
    ...overrides,
  };
}

function createResponse(content: string): LLMResponse {
  return {
    id: 'resp-1',
    created: Date.now(),
    content,
    raw: {},
  };
}

describe('parseDreamInsights', () => {
  it('parses a clean JSON array and normalizes tags, length, dedupe, and maxCount', () => {
    const raw = JSON.stringify([
      { content: 'Add AbortSignal.timeout to outbound webhook calls to prevent hanging sockets.', tags: ['Reliability', 'networking'] },
      { content: 'Too short', tags: ['short'] },
      { content: 'Add AbortSignal.timeout to outbound webhook calls to prevent hanging sockets.', tags: ['dup'] },
      { content: 'Bound session telemetry arrays using pushBounded to avoid unbounded heap growth.', tags: ['dream', 'Memory'] },
      { content: 'Extract shared retry backoff helper into src/utils to reduce duplication.', tags: ['refactor'] },
    ]);

    const insights = parseDreamInsights(raw, 2);
    expect(insights).toHaveLength(2);
    expect(insights[0]).toEqual({
      content: 'Add AbortSignal.timeout to outbound webhook calls to prevent hanging sockets.',
      tags: ['dream', 'reliability', 'networking'],
    });
    expect(insights[1]).toEqual({
      content: 'Bound session telemetry arrays using pushBounded to avoid unbounded heap growth.',
      tags: ['dream', 'memory'],
    });
  });

  it('parses markdown-fenced JSON blocks', () => {
    const raw = [
      '```json',
      '[',
      '  {"content": "Cache parsed manifest schemas by mtime to avoid repeated JSON parsing.", "tags": ["perf"]}',
      ']',
      '```',
    ].join('\n');

    const insights = parseDreamInsights(raw, 3);
    expect(insights).toEqual([
      {
        content: 'Cache parsed manifest schemas by mtime to avoid repeated JSON parsing.',
        tags: ['dream', 'perf'],
      },
    ]);
  });

  it('recovers completed objects from truncated partial JSON streams', () => {
    const partial = [
      '```json',
      '[',
      '  {"content": "Use atomicWriteJson for workspace state files to prevent partial writes.", "tags": ["durability"]},',
      '  {"content": "Handle {brace} tokens safely in prompt templates when rendering diffs.", "tags": ["parsing"]},',
      '  {"content": "Incomplete suggestion cut off mid-str',
    ].join('\n');

    const insights = parseDreamInsights(partial, 5);
    expect(insights).toHaveLength(2);
    expect(insights[0].content).toContain('atomicWriteJson');
    expect(insights[0].tags).toEqual(['dream', 'durability']);
    expect(insights[1].content).toContain('{brace}');
    expect(insights[1].tags).toEqual(['dream', 'parsing']);
  });
});

describe('DreamEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires automatically after the default 10 minute idle timeout and saves insights', async () => {
    const memory = createMemoryStore();
    const complete = vi.fn(async (_req: LLMRequest) =>
      createResponse(
        JSON.stringify([
          {
            content: 'Add regression coverage for workspace switch abort handling.',
            tags: ['testing'],
          },
        ]),
      ),
    );
    const onInsightsSaved = vi.fn();

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 10 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext('last-change')),
      onInsightsSaved,
    });

    engine.start();
    expect(engine.getSnapshot().state).toBe('armed');

    await vi.advanceTimersByTimeAsync(9 * 60_000 + 59_000);
    expect(complete).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(memory.store).toHaveBeenCalledWith(
      'Add regression coverage for workspace switch abort handling.',
      'project',
      ['dream', 'testing'],
      'dream',
      undefined,
      memory.scope,
    );
    expect(onInsightsSaved).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');
    expect(engine.getSnapshot().totalSavedInSession).toBe(1);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('respects custom 2 minute idle timeout and resets timer on user activity', async () => {
    const memory = createMemoryStore();
    const complete = vi.fn(async () =>
      createResponse(
        JSON.stringify([
          { content: 'Split large command handlers into pure formatters and side-effect runners.', tags: ['architecture'] },
        ]),
      ),
    );

    let gatherCount = 0;
    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => ({
        ...createContext('last-change'),
        headSha: `sha-${++gatherCount}`,
      })),
    });

    engine.start();

    await vi.advanceTimersByTimeAsync(90_000);
    engine.recordUserActivity();

    await vi.advanceTimersByTimeAsync(90_000);
    expect(complete).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not dream while isBusy() is true and re-arms instead', async () => {
    const memory = createMemoryStore();
    let busy = true;
    const complete = vi.fn(async () =>
      createResponse(
        JSON.stringify([
          { content: 'Verify timer cleanup across all long-lived managers on shutdown.', tags: ['lifecycle'] },
        ]),
      ),
    );

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext('repository')),
      isBusy: () => busy,
    });

    engine.start();

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).not.toHaveBeenCalled();
    expect(engine.getSnapshot().state).toBe('armed');

    busy = false;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(1);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('enters cooldown after dreaming and does not re-dream until new user activity arrives', async () => {
    const memory = createMemoryStore();
    const complete = vi.fn(async () =>
      createResponse(
        JSON.stringify([
          { content: 'Document state-machine guards for background reflection cycles.', tags: ['docs'] },
        ]),
      ),
    );

    let gatherCount = 0;
    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => ({
        ...createContext('last-change'),
        headSha: `sha-${++gatherCount}`,
      })),
    });

    engine.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');

    // Long idle period overnight should NOT re-trigger
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');

    // New user activity breaks cooldown and re-arms
    engine.recordUserActivity();
    expect(engine.getSnapshot().state).toBe('armed');

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().state).toBe('cooldown');

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts immediately on recordUserActivity() and persists partial streamed insights without blocking on a stuck LLM', async () => {
    const memory = createMemoryStore();
    let capturedSignal: AbortSignal | undefined;
    let llmStartedResolve!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      llmStartedResolve = resolve;
    });

    const llm: DreamLLMClient = {
      complete: vi.fn((req: LLMRequest) => {
        capturedSignal = req.signal;
        req.onDelta?.({
          type: 'content',
          text: '[{"content": "Consolidate duplicated git status parsers into a single utility.", "tags": ["cleanup"]}, {"content": "Cut off mid-stream',
        });
        llmStartedResolve();
        // Intentionally never settles even after abort to verify interrupt() never hangs!
        return new Promise<LLMResponse>(() => undefined);
      }),
    };

    const onInsightsSaved = vi.fn();
    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 5 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext('last-change')),
      onInsightsSaved,
    });

    const cyclePromise = engine.triggerNow();
    await llmStarted;

    expect(engine.getSnapshot().state).toBe('reflecting');
    expect(capturedSignal?.aborted).toBe(false);

    engine.recordUserActivity();

    expect(capturedSignal?.aborted).toBe(true);

    const summary: DreamCycleSummary | null = await cyclePromise;
    expect(summary).not.toBeNull();
    expect(summary?.interrupted).toBe(true);
    expect(summary?.savedCount).toBe(1);
    expect(memory.store).toHaveBeenCalledWith(
      'Consolidate duplicated git status parsers into a single utility.',
      'project',
      ['dream', 'cleanup'],
      'dream',
      undefined,
      memory.scope,
    );
    expect(onInsightsSaved).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('armed');
    expect(engine.getSnapshot().isDreaming).toBe(false);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lists only dream memories from MemoryManager', async () => {
    const memory = createMemoryStore();
    memory.stored.push(
      {
        id: 'm1',
        content: 'Dream insight via source',
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
        source: 'dream',
        tags: ['perf'],
      },
      {
        id: 'm2',
        content: 'Regular user memory',
        createdAt: '2026-12-16T09:01:00.000Z',
        updatedAt: '2026-12-16T09:01:00.000Z',
        source: 'user',
        tags: ['style'],
      },
      {
        id: 'm3',
        content: 'Dream insight via tag',
        createdAt: '2026-12-16T09:02:00.000Z',
        updatedAt: '2026-12-16T09:02:00.000Z',
        tags: ['dream', 'refactor'],
      },
    );

    const engine = new DreamEngine({
      config: createConfig(),
      workspaceRoot: '/repo',
      llm: { complete: vi.fn() },
      memoryManager: memory.manager,
    });

    const dreamMemories = await engine.listDreamMemories();
    expect(dreamMemories.map((m) => m.id)).toEqual(['m1', 'm3']);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('dispose() clears all timers and aborts any active dream', async () => {
    const memory = createMemoryStore();
    let capturedSignal: AbortSignal | undefined;
    let llmStartedResolve!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      llmStartedResolve = resolve;
    });

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 5 }),
      workspaceRoot: '/repo',
      llm: {
        complete: vi.fn((req: LLMRequest) => {
          capturedSignal = req.signal;
          llmStartedResolve();
          return new Promise<LLMResponse>(() => undefined);
        }),
      },
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext('last-change')),
    });

    engine.start();
    expect(vi.getTimerCount()).toBe(1);

    const pending = engine.triggerNow();
    await llmStarted;
    expect(capturedSignal?.aborted).toBe(false);

    engine.dispose();

    expect(vi.getTimerCount()).toBe(0);
    expect(capturedSignal?.aborted).toBe(true);
    expect(engine.getSnapshot().state).toBe('disabled');

    const summary = await pending;
    expect(summary?.interrupted).toBe(true);
  });
});
