/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import {
  handler,
  metadata,
  type DreamCommandContext,
  type DreamEngineController,
} from '../../src/commands/dream.js';
import type {
  DreamCycleSummary,
  DreamDigest,
  DreamReviewEntry,
  DreamSnapshot,
} from '../../src/core/dream/types.js';
import type { MemoryEntry } from '../../src/memory/types.js';

function createMockEngine(overrides: Partial<DreamSnapshot> = {}) {
  let snapshot: DreamSnapshot = {
    state: 'armed',
    enabled: true,
    idleTimeoutMs: 10 * 60_000,
    isDreaming: false,
    lastActivityAt: Date.now(),
    totalSavedInSession: 0,
    dreamsToday: 0,
    maxDreamsPerDay: 5,
    unreviewedCount: 0,
    ...overrides,
  };

  let dreamMemories: MemoryEntry[] = [];
  let reviewEntries: DreamReviewEntry[] = [];

  const controller: DreamEngineController = {
    getSnapshot: vi.fn(() => snapshot),
    setEnabled: vi.fn((enabled: boolean) => {
      snapshot = {
        ...snapshot,
        enabled,
        state: enabled ? 'armed' : 'disabled',
        isDreaming: false,
      };
    }),
    setIdleTimeoutMinutes: vi.fn((minutes: number) => {
      snapshot = {
        ...snapshot,
        idleTimeoutMs: minutes * 60_000,
      };
    }),
    triggerNow: vi.fn(async (): Promise<DreamCycleSummary | null> => ({
      startedAt: '2026-12-16T10:00:00.000Z',
      finishedAt: '2026-12-16T10:00:02.000Z',
      interrupted: false,
      savedCount: 2,
      savedIds: ['d1', 'd2'],
      focus: 'last-change',
    })),
    interrupt: vi.fn(async (): Promise<DreamCycleSummary | null> => null),
    listDreamMemories: vi.fn(async () => dreamMemories),
    listReviewableDreams: vi.fn(async () => reviewEntries),
    pruneStaleDreams: vi.fn(async () => ({ expiredCount: 0, expiredIds: [] })),
    keepDream: vi.fn(async (id: string) => reviewEntries.some((e) => e.id === id)),
    dismissDream: vi.fn(async (id: string) => reviewEntries.some((e) => e.id === id)),
    getUnreviewedDigest: vi.fn(async (): Promise<DreamDigest | null> => null),
  };

  return {
    controller,
    setSnapshot(next: Partial<DreamSnapshot>) {
      snapshot = { ...snapshot, ...next };
    },
    setMemories(entries: MemoryEntry[]) {
      dreamMemories = entries;
    },
    setReviewEntries(entries: DreamReviewEntry[]) {
      reviewEntries = entries;
    },
  };
}

describe('/dream command', () => {
  it('exposes expected metadata and subcommands', () => {
    expect(metadata.command).toBe('/dream');
    expect(metadata.implemented).toBe(true);
    expect(metadata.subcommands?.map((s) => s.name)).toEqual([
      'on',
      'off',
      'now',
      'status',
      'list',
      'interval',
      'review',
      'keep',
      'dismiss',
      'prune',
    ]);
  });

  it('shows formatted status for /dream and /dream status including daily budget and unreviewed count', async () => {
    const mock = createMockEngine({
      state: 'cooldown',
      enabled: true,
      idleTimeoutMs: 10 * 60_000,
      totalSavedInSession: 3,
      dreamsToday: 2,
      maxDreamsPerDay: 5,
      unreviewedCount: 2,
      lastDream: {
        startedAt: '2026-12-16T10:00:00.000Z',
        finishedAt: '2026-12-16T10:00:03.000Z',
        interrupted: false,
        savedCount: 2,
        savedIds: ['a1', 'a2'],
        focus: 'last-change',
      },
    });
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const defaultOut = await handler(ctx, []);
    const statusOut = await handler(ctx, ['status']);

    expect(defaultOut).toBe(statusOut);
    expect(defaultOut).toContain('cooldown');
    expect(defaultOut).toContain('Enabled: on');
    expect(defaultOut).toContain('10 min');
    expect(defaultOut).toContain('Dreams today: 2 / 5');
    expect(defaultOut).toContain('Saved this session: 3');
    expect(defaultOut).toContain('Unreviewed insights: 2 (run /dream review)');
    expect(defaultOut).toContain('last-change');

    mock.setSnapshot({ unreviewedCount: 0 });
    const zeroUnreviewedOut = await handler(ctx, ['status']);
    expect(zeroUnreviewedOut).toContain('Unreviewed insights: 0');
    expect(zeroUnreviewedOut).not.toContain('/dream review');
  });

  it('enables dreaming on /dream on and persists config change', async () => {
    const mock = createMockEngine({ enabled: false, state: 'disabled' });
    const onConfigChange = vi.fn();
    const ctx: DreamCommandContext = {
      dreamEngine: mock.controller,
      onConfigChange,
    };

    const output = await handler(ctx, ['on']);

    expect(mock.controller.setEnabled).toHaveBeenCalledWith(true);
    expect(onConfigChange).toHaveBeenCalledWith({ enabled: true });
    expect(output).toContain('enabled');
    expect(output).toContain('10 min');
  });

  it('disables dreaming on /dream off and stops any active dream while preserving saved insights', async () => {
    const mock = createMockEngine({ enabled: true, state: 'reflecting', isDreaming: true });
    vi.mocked(mock.controller.interrupt).mockResolvedValueOnce({
      startedAt: '2026-12-16T10:00:00.000Z',
      finishedAt: '2026-12-16T10:00:01.000Z',
      interrupted: true,
      savedCount: 1,
      savedIds: ['partial-1'],
      focus: 'last-change',
    });
    const onConfigChange = vi.fn();
    const ctx: DreamCommandContext = {
      dreamEngine: mock.controller,
      onConfigChange,
    };

    const output = await handler(ctx, ['off']);

    expect(mock.controller.interrupt).toHaveBeenCalledTimes(1);
    expect(mock.controller.setEnabled).toHaveBeenCalledWith(false);
    expect(onConfigChange).toHaveBeenCalledWith({ enabled: false });
    expect(output).toContain('disabled');
    expect(output).toContain('saved 1 learned insight');
  });

  it('triggers immediate reflection on /dream now', async () => {
    const mock = createMockEngine();
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const output = await handler(ctx, ['now']);

    expect(mock.controller.triggerNow).toHaveBeenCalledTimes(1);
    expect(output).toContain('completed');
    expect(output).toContain('2 insights');
    expect(output).toContain('last-change');
  });

  it('lists saved dream insights or shows empty hint on /dream list', async () => {
    const mock = createMockEngine();
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const emptyOut = await handler(ctx, ['list']);
    expect(emptyOut).toContain('No dream insights saved yet');

    mock.setMemories([
      {
        id: 'dream-1',
        content: 'Cache git status calls during rapid refresh ticks.',
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
        source: 'dream',
        tags: [
          'dream',
          'perf',
          'dream-confidence:high',
          'dream-anchor:src/core/gitStatus.ts:42',
          'dream-sha:abc1234deadbeef',
        ],
      },
    ]);

    const listOut = await handler(ctx, ['list']);
    expect(listOut).toContain('Dream Insights (1)');
    expect(listOut).toContain('[high]');
    expect(listOut).toContain('Cache git status calls during rapid refresh ticks.');
    expect(listOut).toContain('@ src/core/gitStatus.ts:42');
    expect(listOut).toContain('abc1234');
    expect(listOut).toContain('dream-1');
    expect(listOut).toContain('dream, perf');
    expect(listOut).not.toContain('dream-confidence:');
    expect(listOut).not.toContain('dream-anchor:');
  });

  it('handles /dream review interactively, non-interactively, and when empty', async () => {
    const mock = createMockEngine();
    const onOpenDreamReview = vi.fn();

    // Empty state does not open interactive panel
    const emptyOut = await handler(
      { dreamEngine: mock.controller, onOpenDreamReview },
      ['review'],
    );
    expect(mock.controller.listReviewableDreams).toHaveBeenCalledWith({
      includeStale: false,
      autoExpire: true,
    });
    expect(onOpenDreamReview).not.toHaveBeenCalled();
    expect(emptyOut).toContain('No unreviewed dream insights');

    const sampleEntries: DreamReviewEntry[] = [
      {
        id: 'dream-10',
        content: 'Debounce workspace file watcher bursts before recomputing tree.',
        tags: ['dream', 'perf'],
        anchors: [{ file: 'src/core/watcher.ts', line: 88 }],
        commitSha: '1a2b3c4d5e6f',
        confidence: 'high',
        stale: false,
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
      },
    ];
    mock.setReviewEntries(sampleEntries);

    // Interactive mode opens panel and returns null
    const interactiveOut = await handler(
      { dreamEngine: mock.controller, onOpenDreamReview },
      ['review'],
    );
    expect(onOpenDreamReview).toHaveBeenCalledTimes(1);
    expect(onOpenDreamReview).toHaveBeenCalledWith(sampleEntries);
    expect(interactiveOut).toBeNull();

    // Non-interactive mode returns numbered list with IDs, confidence, and file:line anchors
    const nonInteractiveOut = await handler(
      { dreamEngine: mock.controller, onOpenDreamReview, isNonInteractive: true },
      ['review'],
    );
    expect(onOpenDreamReview).toHaveBeenCalledTimes(1);
    expect(nonInteractiveOut).toContain('✦ Dream Review');
    expect(nonInteractiveOut).toContain('1.');
    expect(nonInteractiveOut).toContain('[high]');
    expect(nonInteractiveOut).toContain('Debounce workspace file watcher bursts');
    expect(nonInteractiveOut).toContain('@ src/core/watcher.ts:88');
    expect(nonInteractiveOut).toContain('1a2b3c4');
    expect(nonInteractiveOut).toContain('ID: dream-10');
  });

  it('promotes dream insight on /dream keep <id> and validates missing/unknown IDs', async () => {
    const mock = createMockEngine();
    mock.setReviewEntries([
      {
        id: 'dream-keep-1',
        content: 'Reuse connection pool across retries.',
        tags: ['dream'],
        anchors: [],
        stale: false,
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
      },
    ]);
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const missingOut = await handler(ctx, ['keep']);
    expect(missingOut).toContain('Usage: /dream keep <id>');

    const okOut = await handler(ctx, ['keep', 'dream-keep-1']);
    expect(mock.controller.keepDream).toHaveBeenCalledWith('dream-keep-1');
    expect(okOut).toContain('Promoted dream insight "dream-keep-1"');

    const notFoundOut = await handler(ctx, ['keep', 'does-not-exist']);
    expect(notFoundOut).toContain('not found');
  });

  it('dismisses dream insight on /dream dismiss <id> and reports negative preference recording', async () => {
    const mock = createMockEngine();
    mock.setReviewEntries([
      {
        id: 'dream-dismiss-1',
        content: 'Rename variable foo to bar.',
        tags: ['dream'],
        anchors: [],
        stale: false,
        createdAt: '2026-12-16T09:00:00.000Z',
        updatedAt: '2026-12-16T09:00:00.000Z',
      },
    ]);
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const missingOut = await handler(ctx, ['dismiss']);
    expect(missingOut).toContain('Usage: /dream dismiss <id>');

    const okOut = await handler(ctx, ['dismiss', 'dream-dismiss-1']);
    expect(mock.controller.dismissDream).toHaveBeenCalledWith('dream-dismiss-1');
    expect(okOut).toContain('Dismissed dream insight "dream-dismiss-1"');
    expect(okOut).toContain('negative preference');

    const notFoundOut = await handler(ctx, ['dismiss', 'unknown-id']);
    expect(notFoundOut).toContain('not found');
  });

  it('expires stale dream insights on /dream prune', async () => {
    const mock = createMockEngine();
    const ctx: DreamCommandContext = { dreamEngine: mock.controller };

    const noneOut = await handler(ctx, ['prune']);
    expect(mock.controller.pruneStaleDreams).toHaveBeenCalledTimes(1);
    expect(noneOut).toContain('No stale dream insights found');

    vi.mocked(mock.controller.pruneStaleDreams!).mockResolvedValueOnce({
      expiredCount: 2,
      expiredIds: ['stale-1', 'stale-2'],
    });
    const prunedOut = await handler(ctx, ['prune']);
    expect(prunedOut).toContain('Expired 2 stale dream insights');
    expect(prunedOut).toContain('stale-1, stale-2');
  });

  it('updates idle timeout on /dream interval <minutes> and rejects invalid values', async () => {
    const mock = createMockEngine();
    const onConfigChange = vi.fn();
    const ctx: DreamCommandContext = {
      dreamEngine: mock.controller,
      onConfigChange,
    };

    const okOut = await handler(ctx, ['interval', '15']);
    expect(mock.controller.setIdleTimeoutMinutes).toHaveBeenCalledWith(15);
    expect(onConfigChange).toHaveBeenCalledWith({ idleTimeoutMinutes: 15 });
    expect(okOut).toContain('15 min');

    const missingOut = await handler(ctx, ['interval']);
    expect(missingOut).toContain('Usage: /dream interval');

    const zeroOut = await handler(ctx, ['interval', '0']);
    expect(zeroOut).toContain('Invalid interval');

    const negativeOut = await handler(ctx, ['interval', '-3']);
    expect(negativeOut).toContain('Invalid interval');

    const nanOut = await handler(ctx, ['interval', 'abc']);
    expect(nanOut).toContain('Invalid interval');
  });

  it('returns usage for unknown subcommands and handles unavailable engine gracefully', async () => {
    const mock = createMockEngine();
    const unknownOut = await handler({ dreamEngine: mock.controller }, ['unknown']);
    expect(unknownOut).toContain('Usage: /dream');

    const unavailableOut = await handler({}, ['status']);
    expect(unavailableOut).toContain('not active');
  });
});
