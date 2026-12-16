/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DreamEngine,
  gatherDefaultDreamContext,
  parseDreamEntryMetadata,
  parseDreamInsights,
  parseNdjsonInsightLine,
  type DreamLLMClient,
  type DreamMemoryStore,
} from '../../../src/core/dream/DreamEngine.js';
import {
  DEFAULT_DREAM_CONFIG,
  type DreamConfig,
  type DreamContext,
} from '../../../src/core/dream/types.js';
import type { LLMRequest, LLMResponse } from '../../../src/types.js';
import type { MemoryEntry } from '../../../src/memory/types.js';

function createContext(overrides: Partial<DreamContext> = {}): DreamContext {
  return {
    focus: 'last-change',
    gitStatus: '## main\n M src/core/runtime.ts',
    gitDiffStat: ' src/core/runtime.ts | 10 +++++-----',
    gitDiff: '+const timeoutMs = 5000;',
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

  const del = vi.fn(async (id: string): Promise<void> => {
    const idx = stored.findIndex((entry) => entry.id === id);
    if (idx !== -1) {
      stored.splice(idx, 1);
    }
  });

  const updateMemory = vi.fn(
    async (
      id: string,
      content: string,
      _level: 'project' | 'user',
      tags?: string[],
    ): Promise<MemoryEntry> => {
      const idx = stored.findIndex((entry) => entry.id === id);
      if (idx === -1) {
        throw new Error(`Memory entry not found: ${id}`);
      }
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
    id: 'resp-v2',
    created: Date.now(),
    content,
    raw: {},
  };
}

describe('Dream v2 parsers and metadata', () => {
  it('parseNdjsonInsightLine parses NDJSON with anchors, confidence, and defaultCommitSha', () => {
    const line = '{"content":"Add AbortSignal.timeout to webhook dispatch in src/net/hook.ts.","tags":["Reliability"],"confidence":"high","anchors":[{"file":"./src/net/hook.ts","line":42}]},';
    const parsed = parseNdjsonInsightLine(line, 'deadbeef1234567890');

    expect(parsed).toEqual({
      content: 'Add AbortSignal.timeout to webhook dispatch in src/net/hook.ts.',
      tags: ['dream', 'reliability'],
      confidence: 'high',
      commitSha: 'deadbeef1234567890',
      anchors: [{ file: 'src/net/hook.ts', line: 42 }],
    });

    expect(parseNdjsonInsightLine('')).toBeNull();
    expect(parseNdjsonInsightLine('```ndjson')).toBeNull();
    expect(parseNdjsonInsightLine('[')).toBeNull();
    expect(parseNdjsonInsightLine('{"content":"too short"}')).toBeNull();
  });

  it('parseDreamInsights supports multi-line NDJSON alongside JSON arrays', () => {
    const ndjson = [
      '{"content":"Extract retry helper from src/api/client.ts to share backoff logic.","tags":["refactor"],"confidence":"high","anchors":[{"file":"src/api/client.ts","line":88}]}',
      '{"content":"Bound telemetry queue with pushBounded in src/telemetry/buffer.ts.","tags":["memory"],"confidence":"medium","anchors":[{"file":"src/telemetry/buffer.ts","line":19}]}',
    ].join('\n');

    const insights = parseDreamInsights(ndjson, 5, '1234567890abcdef');
    expect(insights).toHaveLength(2);
    expect(insights[0].confidence).toBe('high');
    expect(insights[0].anchors).toEqual([{ file: 'src/api/client.ts', line: 88 }]);
    expect(insights[0].commitSha).toBe('1234567890abcdef');
    expect(insights[1].confidence).toBe('medium');
    expect(insights[1].anchors).toEqual([{ file: 'src/telemetry/buffer.ts', line: 19 }]);
  });

  it('parseDreamEntryMetadata round-trips anchors, commitSha, and confidence from entry tags', () => {
    const entry: MemoryEntry = {
      id: 'm-1',
      content: 'Use killAfter for spawned git subprocesses.',
      createdAt: '2026-12-16T10:00:00.000Z',
      updatedAt: '2026-12-16T10:00:00.000Z',
      source: 'dream',
      tags: [
        'dream',
        'lifecycle',
        'dream-confidence:high',
        'dream-sha:abc123456789',
        'dream-anchor:src/core/DreamEngine.ts:91',
        'dream-anchor:src/utils/processTimeout.ts',
      ],
    };

    const meta = parseDreamEntryMetadata(entry);
    expect(meta).toEqual({
      confidence: 'high',
      commitSha: 'abc123456789',
      anchors: [
        { file: 'src/core/DreamEngine.ts', line: 91 },
        { file: 'src/utils/processTimeout.ts' },
      ],
    });
  });
});

describe('DreamEngine v2 upgrades', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists NDJSON insights immediately as each newline arrives and preserves them on mid-stream interrupt', async () => {
    const memory = createFullMemoryStore();
    let emitDelta!: (text: string) => void;
    let llmStartedResolve!: () => void;
    const llmStarted = new Promise<void>((resolve) => {
      llmStartedResolve = resolve;
    });

    const llm: DreamLLMClient = {
      complete: vi.fn((req: LLMRequest) => {
        emitDelta = (text: string) => {
          req.onDelta?.({ type: 'content', text });
        };
        llmStartedResolve();
        // Never settles so we prove interrupt() does not block on the provider
        return new Promise<LLMResponse>(() => undefined);
      }),
    };

    const engine = new DreamEngine({
      config: createConfig({ maxMemoriesPerDream: 3 }),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext()),
    });

    const pending = engine.triggerNow();
    await llmStarted;

    // Stream first complete NDJSON line
    emitDelta(
      '{"content":"Add AbortSignal.timeout to fetch calls in src/net/client.ts.","tags":["reliability"],"confidence":"high","anchors":[{"file":"src/net/client.ts","line":42}]}\n',
    );
    await Promise.resolve();
    await Promise.resolve();

    // Persisted immediately before stream finishes!
    expect(memory.store).toHaveBeenCalledTimes(1);
    expect(memory.stored[0].tags).toEqual([
      'dream',
      'reliability',
      'dream-confidence:high',
      'dream-sha:abc123456789',
      'dream-anchor:src/net/client.ts:42',
    ]);

    // Stream second complete line + a third incomplete line
    emitDelta(
      '{"content":"Deduplicate path normalization helpers across src/utils.","tags":["cleanup"],"confidence":"medium"}\n{"content":"Incomplete insight cut off mid',
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(memory.store).toHaveBeenCalledTimes(2);

    // Interrupt mid-stream
    const summary = await engine.interrupt();
    const completed = await pending;

    expect(summary?.interrupted).toBe(true);
    expect(completed?.interrupted).toBe(true);
    expect(summary?.savedCount).toBe(2);
    expect(memory.store).toHaveBeenCalledTimes(2);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('injects richer read-only evidence, existing dreams, and dismissed fingerprints into the reflection prompt', async () => {
    const memory = createFullMemoryStore();
    memory.stored.push({
      id: 'existing-1',
      content: 'Existing dream suggestion about caching schema validation.',
      createdAt: '2026-12-16T09:00:00.000Z',
      updatedAt: '2026-12-16T09:00:00.000Z',
      source: 'dream',
      tags: ['dream', 'perf'],
    });

    let capturedRequest: LLMRequest | undefined;
    const llm: DreamLLMClient = {
      complete: vi.fn(async (req: LLMRequest) => {
        capturedRequest = req;
        return createResponse(
          '{"content":"Guard against unhandled stderr streams in McpClientManager.","tags":["lifecycle"],"confidence":"high"}\n',
        );
      }),
    };

    const engine = new DreamEngine({
      config: createConfig(),
      workspaceRoot: '/repo',
      llm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () =>
        createContext({
          highChurnFiles: ['src/core/agent.ts', 'src/core/dream/DreamEngine.ts'],
          todoHotspots: ['src/core/agent.ts:120: // TODO: extract retry guard'],
        }),
      ),
      getRecentSessionErrors: () => ['ECONNRESET while fetching provider models'],
    });

    // Dismiss an existing entry first so its fingerprint is recorded
    memory.stored.push({
      id: 'dismiss-me',
      content: 'Do not suggest rewriting the logger in Rust.',
      createdAt: '2026-12-16T09:05:00.000Z',
      updatedAt: '2026-12-16T09:05:00.000Z',
      source: 'dream',
      tags: ['dream'],
    });
    await engine.dismissDream('dismiss-me');

    await engine.triggerNow();

    expect(capturedRequest).toBeDefined();
    const systemPrompt = capturedRequest!.messages[0].content;
    const userPrompt = capturedRequest!.messages[1].content;

    expect(systemPrompt).toContain('NDJSON');
    expect(userPrompt).toContain('HEAD: abc123456789');
    expect(userPrompt).toContain('## high-churn files');
    expect(userPrompt).toContain('src/core/agent.ts');
    expect(userPrompt).toContain('## TODO / FIXME hotspots');
    expect(userPrompt).toContain('src/core/agent.ts:120: // TODO: extract retry guard');
    expect(userPrompt).toContain('## recent session errors');
    expect(userPrompt).toContain('ECONNRESET while fetching provider models');
    expect(userPrompt).toContain('Already noted or dismissed by the user — do NOT repeat these; explore new angles.');
    expect(userPrompt).toContain('Existing dream suggestion about caching schema validation.');
    expect(userPrompt).toContain('do not suggest rewriting the logger in rust.');

    engine.dispose();
  });

  it('gathers headSha, highChurnFiles, and todoHotspots from a real read-only git workspace', async () => {
    vi.useRealTimers();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-dream-v2-'));
    try {
      const git = (args: string[]) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          stdio: 'pipe',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
        }).toString('utf8').trim();

      git(['init']);
      await fs.ensureDir(path.join(tmpDir, 'src'));
      await fs.writeFile(path.join(tmpDir, 'src/hot.ts'), 'export const v = 1;\n');
      await fs.writeFile(path.join(tmpDir, 'src/cold.ts'), 'export const c = 1;\n');
      git(['add', '.']);
      git(['commit', '-m', 'init']);

      await fs.writeFile(path.join(tmpDir, 'src/hot.ts'), 'export const v = 2;\n');
      git(['add', '.']);
      git(['commit', '-m', 'touch hot 2']);

      await fs.writeFile(path.join(tmpDir, 'src/hot.ts'), 'export const v = 3;\n// TODO: bound retry loop\n');

      const expectedSha = git(['rev-parse', 'HEAD']);
      const controller = new AbortController();
      const context = await gatherDefaultDreamContext(tmpDir, controller.signal);

      expect(context.headSha).toBe(expectedSha);
      expect(context.highChurnFiles?.[0]).toBe('src/hot.ts');
      expect(context.todoHotspots).toEqual([
        'src/hot.ts:2: // TODO: bound retry loop',
      ]);
    } finally {
      await fs.remove(tmpDir);
    }
  });

  it('detects stale anchored dreams and expires them via pruneStaleDreams() and autoExpire', async () => {
    const memory = createFullMemoryStore();
    memory.stored.push(
      {
        id: 'fresh-1',
        content: 'Keep timeout helpers centralized in src/utils/processTimeout.ts.',
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
        source: 'dream',
        tags: [
          'dream',
          'lifecycle',
          'dream-confidence:high',
          'dream-sha:aaa111222333',
          'dream-anchor:src/utils/processTimeout.ts:12',
        ],
      },
      {
        id: 'stale-1',
        content: 'Refactor removed legacy parser in src/legacy/old.ts.',
        createdAt: '2026-12-16T09:01:00.000Z',
        updatedAt: '2026-12-16T09:01:00.000Z',
        source: 'dream',
        tags: [
          'dream',
          'cleanup',
          'dream-confidence:medium',
          'dream-sha:aaa111222333',
          'dream-anchor:src/legacy/old.ts:45',
        ],
      },
    );

    const engine = new DreamEngine({
      config: createConfig(),
      workspaceRoot: '/repo',
      llm: { complete: vi.fn() },
      memoryManager: memory.manager,
      checkStaleness: async (_entry, meta) => {
        if (meta.anchors.some((a) => a.file === 'src/legacy/old.ts')) {
          return { stale: true, reason: 'Anchored file no longer exists: src/legacy/old.ts' };
        }
        return { stale: false };
      },
    });

    const allReviewable = await engine.listReviewableDreams({ includeStale: true });
    expect(allReviewable).toHaveLength(2);
    expect(allReviewable[0]).toMatchObject({
      id: 'fresh-1',
      stale: false,
      confidence: 'high',
      commitSha: 'aaa111222333',
      anchors: [{ file: 'src/utils/processTimeout.ts', line: 12 }],
      tags: ['dream', 'lifecycle'],
    });
    expect(allReviewable[1]).toMatchObject({
      id: 'stale-1',
      stale: true,
      staleReason: 'Anchored file no longer exists: src/legacy/old.ts',
    });
    expect(engine.getSnapshot().unreviewedCount).toBe(1);

    const freshOnly = await engine.listReviewableDreams({ includeStale: false });
    expect(freshOnly.map((e) => e.id)).toEqual(['fresh-1']);

    const pruned = await engine.pruneStaleDreams();
    expect(pruned).toEqual({ expiredCount: 1, expiredIds: ['stale-1'] });
    expect(memory.delete).toHaveBeenCalledWith('stale-1', 'project');
    expect(memory.stored.map((e) => e.id)).toEqual(['fresh-1']);
    expect(engine.getSnapshot().unreviewedCount).toBe(1);

    engine.dispose();
  });

  it('supports keepDream promotion, dismissDream negative-preference persistence, and getUnreviewedDigest', async () => {
    vi.useRealTimers();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-dream-dismiss-'));
    try {
      const memory = createFullMemoryStore();
      memory.stored.push(
        {
          id: 'd-1',
          content: 'Add explicit abort cleanup in McpClientManager handshake.',
          createdAt: '2026-12-16T09:00:00.000Z',
          updatedAt: '2026-12-16T09:00:00.000Z',
          source: 'dream',
          tags: ['dream', 'mcp'],
        },
        {
          id: 'd-2',
          content: 'Rewrite all shell scripts in Python for portability.',
          createdAt: '2026-12-16T09:01:00.000Z',
          updatedAt: '2026-12-16T09:01:00.000Z',
          source: 'dream',
          tags: ['dream', 'scripts'],
        },
      );

      const llm: DreamLLMClient = {
        complete: vi.fn(async () =>
          createResponse(
            [
              '{"content":"Rewrite all shell scripts in Python for portability.","tags":["scripts"]}',
              '{"content":"Bound workspace event buffers using pushBounded.","tags":["memory"]}',
            ].join('\n'),
          ),
        ),
      };

      const engine = new DreamEngine({
        config: createConfig(),
        workspaceRoot: tmpDir,
        llm,
        memoryManager: memory.manager,
        gatherContext: vi.fn(async () => createContext()),
        checkStaleness: async () => ({ stale: false }),
      });

      const digestBefore = await engine.getUnreviewedDigest();
      expect(digestBefore?.count).toBe(2);
      expect(digestBefore?.summary).toBe('✦ Dreamed 2 ideas while idle · /dream review');

      // Keep d-1 -> removes 'dream', adds 'dream-promoted'
      const kept = await engine.keepDream('d-1');
      expect(kept).toBe(true);
      expect(memory.updateMemory).toHaveBeenCalledWith(
        'd-1',
        'Add explicit abort cleanup in McpClientManager handshake.',
        'project',
        ['mcp', 'dream-promoted'],
      );
      expect(engine.getSnapshot().unreviewedCount).toBe(1);

      const digestAfterKeep = await engine.getUnreviewedDigest();
      expect(digestAfterKeep?.count).toBe(1);
      expect(digestAfterKeep?.summary).toBe('✦ Dreamed 1 idea while idle · /dream review');

      // Dismiss d-2 -> deletes from MemoryManager and writes .dream-dismissed.json
      const dismissed = await engine.dismissDream('d-2');
      expect(dismissed).toBe(true);
      expect(memory.delete).toHaveBeenCalledWith('d-2', 'project');
      expect(engine.getSnapshot().unreviewedCount).toBe(0);
      expect(await engine.getUnreviewedDigest()).toBeNull();

      const dismissedFile = path.join(tmpDir, '.autohand', 'memory', '.dream-dismissed.json');
      expect(await fs.pathExists(dismissedFile)).toBe(true);
      const savedFingerprints = await fs.readJson(dismissedFile);
      expect(savedFingerprints).toContain('rewrite all shell scripts in python for portability.');

      // Subsequent dream cycle blocks re-saving the dismissed insight even if LLM emits it
      const summary = await engine.triggerNow();
      expect(summary?.savedCount).toBe(1);
      expect(memory.stored.some((e) => e.content.includes('Python'))).toBe(false);
      expect(memory.stored.some((e) => e.content.includes('pushBounded'))).toBe(true);

      engine.dispose();
    } finally {
      await fs.remove(tmpDir);
    }
  });

  it('uses dedicated resolveLlm with configured provider/model/maxTokensPerDream and enforces maxDreamsPerDay with date rollover', async () => {
    const memory = createFullMemoryStore();
    const defaultComplete = vi.fn(async () => createResponse(''));
    const cheapComplete = vi.fn(async (_req: LLMRequest) =>
      createResponse(
        '{"content":"Cache resolved provider metadata per workspace session.","tags":["perf"],"confidence":"high"}\n',
      ),
    );
    const resolveLlm = vi.fn((cfg: DreamConfig): DreamLLMClient | undefined => {
      if (cfg.provider === 'ollama') {
        return { complete: cheapComplete };
      }
      return undefined;
    });

    let gatherCount = 0;
    const engine = new DreamEngine({
      config: createConfig({
        idleTimeoutMinutes: 2,
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        maxDreamsPerDay: 2,
        maxTokensPerDream: 512,
      }),
      workspaceRoot: '/repo',
      llm: { complete: defaultComplete },
      resolveLlm,
      memoryManager: memory.manager,
      gatherContext: vi.fn(async () => createContext({ headSha: `sha-${++gatherCount}` })),
    });

    engine.start();
    expect(engine.getSnapshot().dreamsToday).toBe(0);
    expect(engine.getSnapshot().maxDreamsPerDay).toBe(2);

    // Dream 1 via idle timeout
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(defaultComplete).not.toHaveBeenCalled();
    expect(resolveLlm).toHaveBeenCalled();
    expect(cheapComplete).toHaveBeenCalledTimes(1);
    expect(cheapComplete.mock.calls[0][0].model).toBe('qwen2.5-coder:7b');
    expect(cheapComplete.mock.calls[0][0].maxTokens).toBe(512);
    expect(engine.getSnapshot().dreamsToday).toBe(1);

    // Dream 2 via user activity + idle timeout
    engine.recordUserActivity();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(cheapComplete).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().dreamsToday).toBe(2);

    // Dream 3 via idle timeout is blocked by maxDreamsPerDay (2)
    engine.recordUserActivity();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(cheapComplete).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshot().state).toBe('cooldown');

    // Explicit /dream now (triggerNow) still works even when at daily cap!
    const manualSummary = await engine.triggerNow();
    expect(manualSummary?.savedCount).toBe(1);
    expect(cheapComplete).toHaveBeenCalledTimes(3);
    expect(engine.getSnapshot().dreamsToday).toBe(3);

    // Advance clock to next calendar day -> daily counter resets and idle dreaming resumes
    vi.setSystemTime(new Date(2026, 11, 17, 9, 0, 0));
    expect(engine.getSnapshot().dreamsToday).toBe(0);

    engine.recordUserActivity();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(cheapComplete).toHaveBeenCalledTimes(4);
    expect(engine.getSnapshot().dreamsToday).toBe(1);

    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
