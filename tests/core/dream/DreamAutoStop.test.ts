/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DreamEngine,
  type DreamMemoryStore,
} from '../../../src/core/dream/DreamEngine.js';
import type {
  DreamConfig,
  DreamContext,
  DreamSnapshot,
} from '../../../src/core/dream/types.js';
import type { MemoryEntry } from '../../../src/memory/types.js';
import type { LLMResponse } from '../../../src/types.js';

function createMemoryStore(): DreamMemoryStore {
  const stored: MemoryEntry[] = [];
  let seq = 0;

  return {
    store: vi.fn(async (content, _level, tags, source): Promise<MemoryEntry> => {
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
    }),
    list: vi.fn(async () => [...stored]),
    getProjectMemoryScope: vi.fn(() => '["/repo","/repo/.autohand/memory",null]'),
  };
}

function createConfig(overrides: Partial<DreamConfig> = {}): DreamConfig {
  return {
    enabled: true,
    idleTimeoutMinutes: 2,
    maxMemoriesPerDream: 3,
    scope: 'project',
    ...overrides,
  };
}

function createResponse(content: string): LLMResponse {
  return {
    id: 'resp-auto',
    created: Date.now(),
    content,
    raw: {},
  };
}

describe('DreamEngine Smart Auto-Stop & subscribe()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips automatic idle LLM calls when repo fingerprint is unchanged (0 tokens) and resumes when fingerprint changes', async () => {
    let headSha = 'sha-1111111';
    const complete = vi.fn(async () =>
      createResponse(
        '{"content":"Add retry jitter to outbound provider requests.","tags":["reliability"],"confidence":"high"}\n',
      ),
    );

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: createMemoryStore(),
      gatherContext: vi.fn(async (): Promise<DreamContext> => ({
        focus: 'last-change',
        headSha,
        gitStatus: '## main\n M src/index.ts',
        gitDiffStat: ' src/index.ts | 2 +-',
        gitDiff: '+const a = 1;',
        recentCommits: `${headSha} feat: step`,
      })),
    });

    engine.start();

    // First idle cycle runs normally and records fingerprint
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');
    expect(engine.getSnapshot().dreamsToday).toBe(1);

    // User activity without any repo change -> second automatic idle cycle skips LLM completely!
    engine.recordUserActivity();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().state).toBe('cooldown');
    expect(engine.getSnapshot().lastDream?.savedCount).toBe(0);
    expect(engine.getSnapshot().dreamsToday).toBe(1);

    // Repo changes (new commit SHA) -> next automatic idle cycle runs again
    headSha = 'sha-2222222';
    engine.recordUserActivity();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().dreamsToday).toBe(2);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips automatic idle LLM calls when repo context has zero signal (0 tokens)', async () => {
    const complete = vi.fn(async () =>
      createResponse(
        '{"content":"Should not be called on empty context.","tags":["noop"],"confidence":"medium"}\n',
      ),
    );

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: createMemoryStore(),
      gatherContext: vi.fn(async (): Promise<DreamContext> => ({
        focus: 'repository',
        gitStatus: '',
        gitDiffStat: '',
        gitDiff: '',
        recentCommits: '',
      })),
    });

    engine.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);

    expect(complete).not.toHaveBeenCalled();
    expect(engine.getSnapshot().state).toBe('cooldown');
    expect(engine.getSnapshot().lastDream?.savedCount).toBe(0);
    expect(engine.getSnapshot().dreamsToday).toBe(0);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still runs explicit triggerNow() on demand even on unchanged or zero-signal repos', async () => {
    const complete = vi.fn(async () =>
      createResponse(
        '{"content":"Document workspace lifecycle invariants in AGENTS.md.","tags":["docs"],"confidence":"high"}\n',
      ),
    );

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: createMemoryStore(),
      gatherContext: vi.fn(async (): Promise<DreamContext> => ({
        focus: 'repository',
        gitStatus: '',
        gitDiffStat: '',
        gitDiff: '',
        recentCommits: '',
      })),
    });

    // Automatic idle skips due to zero signal
    engine.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(complete).not.toHaveBeenCalled();

    // Explicit triggerNow() forces execution
    const firstManual = await engine.triggerNow();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(firstManual?.savedCount).toBe(1);

    // Repeating explicit triggerNow() with identical fingerprint still runs
    const secondManual = await engine.triggerNow();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(secondManual?.savedCount).toBe(1);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('delivers live snapshots via subscribe(), supports clean unsubscribe, and hides unreviewedCount when disabled', async () => {
    const complete = vi.fn(async () =>
      createResponse(
        '{"content":"Centralize AbortSignal.timeout deadlines across HTTP clients.","tags":["lifecycle"],"confidence":"high"}\n',
      ),
    );

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm: { complete },
      memoryManager: createMemoryStore(),
      gatherContext: vi.fn(async (): Promise<DreamContext> => ({
        focus: 'last-change',
        headSha: 'abc1234',
        gitStatus: '## main\n M src/app.ts',
        gitDiffStat: ' src/app.ts | 1 +',
        gitDiff: '+export const ok = true;',
        recentCommits: 'abc1234 feat: app',
      })),
    });

    const statesA: DreamSnapshot['state'][] = [];
    const statesB: DreamSnapshot['state'][] = [];

    const unsubscribeA = engine.subscribe((snap) => statesA.push(snap.state));
    const unsubscribeB = engine.subscribe((snap) => statesB.push(snap.state));

    await engine.triggerNow();
    expect(statesA).toContain('gathering');
    expect(statesA).toContain('reflecting');
    expect(statesA).toContain('cooldown');
    expect(statesB).toEqual(statesA);
    expect(engine.getSnapshot().unreviewedCount).toBe(1);

    // Unsubscribe A; only B should receive subsequent updates
    unsubscribeA();
    const countABefore = statesA.length;

    engine.setEnabled(false);
    expect(statesA.length).toBe(countABefore);
    expect(statesB[statesB.length - 1]).toBe('disabled');
    expect(engine.getSnapshot().unreviewedCount).toBe(0);

    unsubscribeB();
    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
