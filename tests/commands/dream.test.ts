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
import type { DreamCycleSummary, DreamSnapshot } from '../../src/core/dream/types.js';
import type { MemoryEntry } from '../../src/memory/types.js';

function createMockEngine(overrides: Partial<DreamSnapshot> = {}) {
  let snapshot: DreamSnapshot = {
    state: 'armed',
    enabled: true,
    idleTimeoutMs: 10 * 60_000,
    isDreaming: false,
    lastActivityAt: Date.now(),
    totalSavedInSession: 0,
    ...overrides,
  };

  let dreamMemories: MemoryEntry[] = [];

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
  };

  return {
    controller,
    setSnapshot(next: Partial<DreamSnapshot>) {
      snapshot = { ...snapshot, ...next };
    },
    setMemories(entries: MemoryEntry[]) {
      dreamMemories = entries;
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
    ]);
  });

  it('shows formatted status for /dream and /dream status', async () => {
    const mock = createMockEngine({
      state: 'cooldown',
      enabled: true,
      idleTimeoutMs: 10 * 60_000,
      totalSavedInSession: 3,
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
    expect(defaultOut).toContain('Saved this session: 3');
    expect(defaultOut).toContain('last-change');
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
        tags: ['dream', 'perf'],
      },
    ]);

    const listOut = await handler(ctx, ['list']);
    expect(listOut).toContain('Dream Insights (1)');
    expect(listOut).toContain('Cache git status calls during rapid refresh ticks.');
    expect(listOut).toContain('dream-1');
    expect(listOut).toContain('dream, perf');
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
