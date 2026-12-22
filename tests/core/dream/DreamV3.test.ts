/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceIdleCycle } from './advanceIdleCycle.js';
import {
  DreamEngine,
  computeTokenJaccard,
  selectActiveLenses,
  type DreamLLMClient,
  type DreamMemoryStore,
} from '../../../src/core/dream/DreamEngine.js';
import {
  DEFAULT_DREAM_CONFIG,
  type DreamConfig,
  type DreamContext,
  type DreamLensId,
  type DreamTasteProfile,
} from '../../../src/core/dream/types.js';
import type { LLMRequest, LLMResponse } from '../../../src/types.js';
import type { MemoryEntry } from '../../../src/memory/types.js';

function createContext(overrides: Partial<DreamContext> = {}): DreamContext {
  return {
    focus: 'last-change',
    gitStatus: '## main\n M src/core/runtime.ts',
    gitDiffStat: ' src/core/runtime.ts | 8 ++++----',
    gitDiff: '+const deadlineMs = 5000;',
    recentCommits: 'abc1234 feat: update runtime',
    headSha: 'abc1234567890abcdef1234567890abcdef123456',
    ...overrides,
  };
}

function createFullMemoryStore() {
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
      const now = new Date(Date.now() + seq * 1000).toISOString();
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

  const del = vi.fn(async (id: string): Promise<void> => {
    const idx = stored.findIndex((entry) => entry.id === id);
    if (idx !== -1) stored.splice(idx, 1);
  });

  const updateMemory = vi.fn(
    async (
      id: string,
      content: string,
      _level: 'project' | 'user',
      tags?: string[],
    ): Promise<MemoryEntry> => {
      const idx = stored.findIndex((entry) => entry.id === id);
      if (idx === -1) throw new Error(`Memory entry not found: ${id}`);
      const updated: MemoryEntry = {
        ...stored[idx],
        content,
        tags: tags ?? stored[idx].tags,
        updatedAt: new Date().toISOString(),
      };
      stored[idx] = updated;
      return updated;
    },
  );

  const manager: DreamMemoryStore = {
    store,
    list,
    getProjectMemoryScope,
    delete: del,
    updateMemory,
  };

  return { manager, stored, store, list, delete: del, updateMemory, scope };
}

function createConfig(overrides: Partial<DreamConfig> = {}): DreamConfig {
  return {
    ...DEFAULT_DREAM_CONFIG,
    ...overrides,
  };
}

function createResponse(content: string): LLMResponse {
  return {
    id: 'resp-v3',
    created: Date.now(),
    content,
    raw: {},
  };
}

describe('Dream v3 Parallel Lenses, Taste Learning & Consolidation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('selects signal-gated lenses accurately and runs change + user-learning + health concurrently', async () => {
    expect(
      selectActiveLenses(
        createContext({
          userSignals: ['Always use AbortSignal.timeout for fetch'],
          todoHotspots: ['src/net.ts:12: // TODO: add retry cap'],
        }),
        false,
      ),
    ).toEqual(['change', 'user-learning', 'health']);

    expect(
      selectActiveLenses(
        {
          focus: 'repository',
          gitStatus: '',
          gitDiffStat: '',
          gitDiff: '',
          recentCommits: '',
        },
        false,
      ),
    ).toEqual(['health']);

    expect(DEFAULT_DREAM_CONFIG.screensaver).toBe(true);

    const memory = createFullMemoryStore();
    const observedReflectingLenses: DreamLensId[][] = [];
    const seenPrompts: string[] = [];

    const llm: DreamLLMClient = {
      complete: vi.fn(async (req: LLMRequest) => {
        const userMsg = req.messages[1]?.content ?? '';
        seenPrompts.push(userMsg);
        if (userMsg.includes('Lens: change')) {
          return createResponse(
            '{"content":"Add retry jitter to outbound webhook dispatch in src/core/runtime.ts.","tags":["reliability"],"confidence":"high"}\n',
          );
        }
        if (userMsg.includes('Lens: user-learning')) {
          return createResponse(
            '{"content":"Always prefer AbortSignal.timeout over manual setTimeout AbortController.","tags":["lifecycle"],"confidence":"high"}\n',
          );
        }
        // Also emit a duplicate of the change insight to verify cross-lens deduplication
        return createResponse(
          [
            '{"content":"Add retry jitter to outbound webhook dispatch in src/core/runtime.ts.","tags":["reliability"],"confidence":"high"}',
            '{"content":"Resolve TODO retry cap in src/net.ts before high-churn regressions grow.","tags":["tech-debt"],"confidence":"medium"}',
          ].join('\n'),
        );
      }),
    };

    const engine = new DreamEngine({
      config: createConfig({ maxMemoriesPerDream: 3 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () =>
        createContext({
          todoHotspots: ['src/net.ts:12: // TODO: add retry cap'],
        }),
      ),
    });

    engine.recordUserSignal('Always use AbortSignal.timeout for fetch calls');

    const unsubscribe = engine.subscribe((snap) => {
      if (snap.state === 'reflecting') {
        observedReflectingLenses.push([...snap.activeLenses]);
      }
    });

    const summary = await engine.triggerNow();
    unsubscribe();

    expect(observedReflectingLenses.length).toBeGreaterThanOrEqual(1);
    expect(observedReflectingLenses[0]).toEqual(['change', 'user-learning', 'health']);
    expect(engine.getSnapshot().activeLenses).toEqual([]);
    expect(llm.complete).toHaveBeenCalledTimes(3);
    expect(seenPrompts.some((p) => p.includes('Lens: change'))).toBe(true);
    expect(seenPrompts.some((p) => p.includes('Lens: user-learning'))).toBe(true);
    expect(seenPrompts.some((p) => p.includes('Lens: health'))).toBe(true);
    expect(summary?.savedCount).toBe(3);
    expect(memory.stored).toHaveLength(3);
    expect(engine.getSnapshot().activityLog?.length).toBeGreaterThan(0);
    expect(engine.getSnapshot().liveInsights?.length).toBe(3);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts all concurrent lenses immediately on interrupt() and preserves partial streamed insights', async () => {
    const memory = createFullMemoryStore();
    const capturedSignals: AbortSignal[] = [];
    let startedCount = 0;
    let allStartedResolve!: () => void;
    const allStarted = new Promise<void>((resolve) => {
      allStartedResolve = resolve;
    });

    const llm: DreamLLMClient = {
      complete: vi.fn((req: LLMRequest) => {
        if (req.signal) capturedSignals.push(req.signal);
        const userMsg = req.messages[1]?.content ?? '';
        if (userMsg.includes('Lens: change')) {
          req.onDelta?.({
            type: 'content',
            text: '{"content":"Guard git diff truncation boundary in src/core/runtime.ts.","tags":["reliability"],"confidence":"high"}\n',
          });
        }
        if (userMsg.includes('Lens: user-learning')) {
          req.onDelta?.({
            type: 'content',
            text: '{"content":"Keep CLI error messages concise and actionable without stack noise.","tags":["ux"],"confidence":"high"}\n',
          });
        }
        startedCount += 1;
        if (startedCount === 3) allStartedResolve();
        // Never settles to prove interrupt() cancels all lenses without blocking
        return new Promise<LLMResponse>(() => undefined);
      }),
    };

    const engine = new DreamEngine({
      config: createConfig({ maxMemoriesPerDream: 3 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () =>
        createContext({
          highChurnFiles: ['src/core/runtime.ts'],
        }),
      ),
    });

    engine.recordUserSignal('Keep CLI error messages concise and actionable');

    const pending = engine.triggerNow();
    await allStarted;

    expect(engine.getSnapshot().state).toBe('reflecting');
    expect(engine.getSnapshot().activeLenses).toEqual(['change', 'user-learning', 'health']);
    expect(capturedSignals).toHaveLength(3);
    expect(capturedSignals.every((s) => !s.aborted)).toBe(true);

    const interrupted = await engine.interrupt();
    const completed = await pending;

    expect(capturedSignals.every((s) => s.aborted)).toBe(true);
    expect(interrupted?.interrupted).toBe(true);
    expect(completed?.interrupted).toBe(true);
    expect(interrupted?.savedCount).toBe(2);
    expect(engine.getSnapshot().activeLenses).toEqual([]);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('wakes the User-Learning Lens via recordUserSignal() even when the git tree is unchanged', async () => {
    const memory = createFullMemoryStore();
    const requests: LLMRequest[] = [];
    const llm: DreamLLMClient = {
      complete: vi.fn(async (req: LLMRequest) => {
        requests.push(req);
        return createResponse(
          '{"content":"Prefer functional Ink components and avoid class components.","tags":["style"],"confidence":"high"}\n',
        );
      }),
    };

    const engine = new DreamEngine({
      config: createConfig({ idleTimeoutMinutes: 2 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext()),
    });

    engine.start();

    // First idle dream runs change lens
    await advanceIdleCycle(engine, 2 * 60_000);
    expect(requests).toHaveLength(1);

    // User activity without repo change or new user signal -> skipped (0 tokens)
    engine.recordUserActivity();
    await advanceIdleCycle(engine, 2 * 60_000);
    expect(requests).toHaveLength(1);

    // Record 14 user signals (bounded to latest 12) -> bumps userSignalVersion
    for (let i = 1; i <= 14; i += 1) {
      engine.recordUserSignal(`  Preference #${i}:   use strict TypeScript without any  `);
    }
    engine.recordUserActivity();
    await advanceIdleCycle(engine, 2 * 60_000);

    // Second dream woke up with both change + user-learning lenses!
    expect(requests.length).toBe(3);
    const userLearningReq = requests.find((r) => r.messages[1]?.content.includes('Lens: user-learning'));
    expect(userLearningReq).toBeDefined();
    expect(userLearningReq?.messages[1]?.content).not.toContain('Preference #1:');
    expect(userLearningReq?.messages[1]?.content).not.toContain('Preference #2:');
    expect(userLearningReq?.messages[1]?.content).toContain('Preference #3: use strict TypeScript without any');
    expect(userLearningReq?.messages[1]?.content).toContain('Preference #14: use strict TypeScript without any');

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('persists closed-loop taste profile across actOnDream, keepDream, and dismissDream and injects taste into prompts', async () => {
    vi.useRealTimers();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-dream-v3-taste-'));
    try {
      const memory = createFullMemoryStore();
      memory.stored.push(
        {
          id: 'd-act',
          content: 'Replace bare setTimeout subprocess kill with killAfter.',
          createdAt: '2026-12-16T09:00:00.000Z',
          updatedAt: '2026-12-16T09:00:00.000Z',
          source: 'dream',
          tags: ['dream', 'lifecycle', 'reliability', 'dream-confidence:high'],
        },
        {
          id: 'd-keep',
          content: 'Bound telemetry event array using pushBounded.',
          createdAt: '2026-12-16T09:01:00.000Z',
          updatedAt: '2026-12-16T09:01:00.000Z',
          source: 'dream',
          tags: ['dream', 'memory', 'lifecycle'],
        },
        {
          id: 'd-dismiss',
          content: 'Rewrite shell scripts in Ruby for readability.',
          createdAt: '2026-12-16T09:02:00.000Z',
          updatedAt: '2026-12-16T09:02:00.000Z',
          source: 'dream',
          tags: ['dream', 'scripts', 'style'],
        },
      );

      let capturedPrompt = '';
      const llm: DreamLLMClient = {
        complete: vi.fn(async (req: LLMRequest) => {
          capturedPrompt = req.messages[1]?.content ?? '';
          return createResponse(
            '{"content":"Ensure fetch error branches call discardResponseBody.","tags":["lifecycle"],"confidence":"high"}\n',
          );
        }),
      };

      const engine = new DreamEngine({
        config: createConfig(),
        workspaceRoot: tmpDir,
        llm,
        memoryManager: memory.manager,
        gatherContext: vi.fn(async () => createContext()),
      });

      expect(await engine.actOnDream('d-act')).toBe(true);
      expect(await engine.keepDream('d-keep')).toBe(true);
      expect(await engine.dismissDream('d-dismiss')).toBe(true);

      // Verify promotion on actOnDream
      const actedEntry = memory.stored.find((e) => e.id === 'd-act');
      expect(actedEntry?.tags).toContain('dream-promoted');
      expect(actedEntry?.tags).not.toContain('dream');

      // Verify atomic persistence to .dream-taste.json
      const tasteFile = path.join(tmpDir, '.autohand', 'memory', '.dream-taste.json');
      expect(await fs.pathExists(tasteFile)).toBe(true);
      const savedProfile = (await fs.readJson(tasteFile)) as DreamTasteProfile;
      expect(savedProfile.actedCount).toBe(1);
      expect(savedProfile.keptCount).toBe(1);
      expect(savedProfile.dismissedCount).toBe(1);
      expect(savedProfile.likedTags.lifecycle).toBe(3); // +2 from act, +1 from keep
      expect(savedProfile.likedTags.reliability).toBe(2);
      expect(savedProfile.likedTags.memory).toBe(1);
      expect(savedProfile.dislikedTags.scripts).toBe(1);
      expect(savedProfile.dislikedTags.style).toBe(1);
      // Internal tags must not leak into taste profile
      expect(savedProfile.likedTags['dream-confidence:high']).toBeUndefined();
      expect(savedProfile.likedTags.dream).toBeUndefined();

      // Subsequent dream injects learned taste into lens prompt
      await engine.triggerNow();
      expect(capturedPrompt).toContain('User engineering taste (learned from past reviews)');
      expect(capturedPrompt).toContain('Prefer insights around: lifecycle, reliability, memory');
      expect(capturedPrompt).toContain('Avoid insights around: scripts, style');

      engine.dispose();
    } finally {
      await fs.remove(tmpDir);
    }
  });

  it('consolidates overlapping unpromoted dream memories when count exceeds threshold', async () => {
    const memory = createFullMemoryStore();
    // With maxMemoriesPerDream = 2, threshold = Math.max(6, 2 * 3) = 6.
    // Pre-populate 6 unpromoted entries (including an older overlapping entry),
    // then let triggerNow() add 1 new overlapping entry -> total 7 > 6 triggers consolidation!
    const baseEntries: MemoryEntry[] = [
      {
        id: 'old-overlap',
        content: 'Add AbortSignal.timeout deadlines to outbound webhook fetch calls in src/net/client.ts.',
        createdAt: '2026-12-16T08:00:00.000Z',
        updatedAt: '2026-12-16T08:00:00.000Z',
        source: 'dream',
        tags: ['dream', 'networking', 'legacy-tag'],
      },
      {
        id: 'distinct-1',
        content: 'Extract markdown table width calculator into shared terminal layout helper.',
        createdAt: '2026-12-16T08:01:00.000Z',
        updatedAt: '2026-12-16T08:01:00.000Z',
        source: 'dream',
        tags: ['dream', 'ui'],
      },
      {
        id: 'distinct-2',
        content: 'Validate MCP server manifest schemas once per startup instead of per tool call.',
        createdAt: '2026-12-16T08:02:00.000Z',
        updatedAt: '2026-12-16T08:02:00.000Z',
        source: 'dream',
        tags: ['dream', 'mcp'],
      },
      {
        id: 'distinct-3',
        content: 'Document workspace lock recovery steps in docs/state-machines.md.',
        createdAt: '2026-12-16T08:03:00.000Z',
        updatedAt: '2026-12-16T08:03:00.000Z',
        source: 'dream',
        tags: ['dream', 'docs'],
      },
      {
        id: 'distinct-4',
        content: 'Cache compiled regex patterns for git status parsing across turns.',
        createdAt: '2026-12-16T08:04:00.000Z',
        updatedAt: '2026-12-16T08:04:00.000Z',
        source: 'dream',
        tags: ['dream', 'perf'],
      },
      {
        id: 'distinct-5',
        content: 'Ensure SQLite WAL checkpoints run cleanly before process exit.',
        createdAt: '2026-12-16T08:05:00.000Z',
        updatedAt: '2026-12-16T08:05:00.000Z',
        source: 'dream',
        tags: ['dream', 'storage'],
      },
    ];
    memory.stored.push(...baseEntries);

    const newerContent = 'Add AbortSignal.timeout deadlines to outbound webhook fetch calls in src/net/client.ts to prevent hangs.';
    expect(computeTokenJaccard(baseEntries[0].content, newerContent)).toBeGreaterThanOrEqual(0.45);

    const llm: DreamLLMClient = {
      complete: vi.fn(async () =>
        createResponse(
          `{"content":"${newerContent}","tags":["reliability"],"confidence":"high"}\n`,
        ),
      ),
    };

    const engine = new DreamEngine({
      config: createConfig({ maxMemoriesPerDream: 2 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext()),
    });

    const summary = await engine.triggerNow();
    expect(summary?.savedCount).toBe(1);

    // Older overlapping entry should be deleted and its tags merged into the newer entry
    expect(memory.delete).toHaveBeenCalledWith('old-overlap', 'project');
    expect(memory.stored.some((e) => e.id === 'old-overlap')).toBe(false);

    const newerEntry = memory.stored.find((e) => e.id === summary?.savedIds[0]);
    expect(newerEntry).toBeDefined();
    expect(newerEntry?.tags).toContain('reliability');
    expect(newerEntry?.tags).toContain('networking');
    expect(newerEntry?.tags).toContain('legacy-tag');

    // All 5 distinct entries remain untouched
    expect(memory.stored).toHaveLength(6);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('integrates project/user memories, learned capabilities, AGENTS.md, and deduplicates against permanent memory', async () => {
    const memory = createFullMemoryStore();
    const permanentEntry: MemoryEntry = {
      id: 'perm-1',
      content: 'Always use killAfter for spawned child watchdogs.',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      tags: ['lifecycle'],
      source: 'user',
    };
    const userEntry: MemoryEntry = {
      id: 'user-1',
      content: 'Prefer concise responses with clickable file links.',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      tags: ['style'],
      source: 'user',
    };
    memory.manager.listAll = vi.fn(async () => ({
      project: [permanentEntry],
      user: [userEntry],
    }));
    memory.manager.getLearnedProjectCapabilities = vi.fn(async () => [
      {
        kind: 'slash_command' as const,
        name: 'proof',
        source: 'builtin',
        uses: 12,
        activationObservations: 12,
        legacyActivationObservations: 0,
        successfulUses: 11,
        failedUses: 1,
        userUses: 10,
        agentUses: 2,
        lastUsedAt: '2026-12-17T00:00:00.000Z',
        score: 0.9,
      },
    ]);
    memory.manager.getMemoryOutline = vi.fn(async () => ({
      text: 'Project memory outline: lifecycle & Ink TUI',
    }) as never);
    memory.manager.findSimilar = vi.fn(async (content: string) =>
      content.includes('killAfter')
        ? { entry: permanentEntry, score: 0.92 }
        : null,
    );

    const seenPrompts: string[] = [];
    const llm: DreamLLMClient = {
      complete: vi.fn(async (req: LLMRequest): Promise<LLMResponse> => {
        const userMsg = req.messages.find((m) => m.role === 'user')?.content ?? '';
        seenPrompts.push(userMsg);
        if (userMsg.includes('Lens: instructions')) {
          return {
            id: 'resp-instructions',
            created: Date.now(),
            content: [
              JSON.stringify({
                content: 'Always use killAfter for spawned child watchdogs.',
                tags: ['instructions'],
                confidence: 'high',
                anchors: [{ file: 'AGENTS.md', line: 90 }],
              }),
              JSON.stringify({
                content: 'Document DreamEngine memory hygiene invariants in AGENTS.md so contributors preserve findSimilar deduplication.',
                tags: ['instructions', 'memory'],
                confidence: 'high',
                anchors: [{ file: 'AGENTS.md', line: 100 }],
              }),
            ].join('\n'),
          };
        }
        return { id: 'resp-other', created: Date.now(), content: '' };
      }),
    };

    const engine = new DreamEngine({
      config: createConfig({ maxMemoriesPerDream: 5 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () =>
        createContext({
          projectInstructions: '# AGENTS.md\nStrict TypeScript always.',
        }),
      ),
    });

    const summary = await engine.triggerNow();
    const instructionsPrompt = seenPrompts.find((p) => p.includes('Lens: instructions'));
    expect(instructionsPrompt).toBeDefined();
    expect(instructionsPrompt).toContain('Always use killAfter for spawned child watchdogs.');
    expect(instructionsPrompt).toContain('Prefer concise responses with clickable file links.');
    expect(instructionsPrompt).toContain('slash_command:proof (12x, 11 ok, 1 failed)');
    expect(instructionsPrompt).toContain('Project memory outline: lifecycle & Ink TUI');
    expect(instructionsPrompt).toContain('# AGENTS.md');

    // Duplicate of permanent memory should be skipped; novel instruction insight should be saved
    expect(summary?.savedCount).toBe(1);
    expect(memory.stored).toHaveLength(1);
    expect(memory.stored[0].content).toContain('Document DreamEngine memory hygiene invariants');
    expect(engine.getSnapshot().activityLog?.some((line) => line.includes('Synced memory store'))).toBe(true);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
