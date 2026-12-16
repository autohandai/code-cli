/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SwarmManager } from '../../../src/core/swarm/SwarmManager.js';
import type { SwarmWorkerExecutor } from '../../../src/core/swarm/SwarmWorkerRunner.js';
import type { SwarmBoardPost, SwarmSnapshot } from '../../../src/core/swarm/types.js';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SwarmManager Smart Auto-Stop & Convergence', () => {
  it('stops infinite worker ping-pong at maxTurnsPerWorker with a single @coordinator notice while allowing explicit user override', async () => {
    const coordinatorNotes: SwarmBoardPost[] = [];
    const workerTurns: Record<string, number> = { alpha: 0, beta: 0 };

    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      const name = input.worker.name;
      workerTurns[name] = (workerTurns[name] ?? 0) + 1;
      const peer = name === 'alpha' ? 'beta' : 'alpha';
      return {
        response: `@${peer} ping ${workerTurns[name]} from ${name}`,
        history: [
          ...input.worker.conversationHistory,
          { role: 'assistant', content: `turn-${workerTurns[name]}` },
        ],
        tokensUsed: 10,
        postedToBoard: false,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      maxTurnsPerWorker: 2,
      coordinatorCoalesceMs: 0,
      onCoordinatorNotification: (post) => coordinatorNotes.push(post),
    });

    manager.start({ title: 'Ping-Pong Guard' });
    await manager.executeAction({ action: 'add', name: 'alpha' });
    await manager.executeAction({ action: 'add', name: 'beta' });

    manager.post('coordinator', '@alpha start loop');
    await manager.waitForIdle();

    expect(workerTurns.alpha).toBe(2);
    expect(workerTurns.beta).toBe(2);

    const alphaNotices = manager
      .getSnapshot()
      .board.filter(
        (post) => post.kind === 'system' && post.body.includes('alpha') && post.body.includes('turn limit'),
      );
    expect(alphaNotices).toHaveLength(1);
    expect(alphaNotices[0]?.mentions).toContain('coordinator');
    expect(coordinatorNotes.some((note) => note.id === alphaNotices[0]?.id)).toBe(true);

    // Additional non-user mentions should NOT wake alpha or spam duplicate notices
    manager.post('coordinator', '@alpha try waking automatically again');
    await manager.waitForIdle();
    expect(workerTurns.alpha).toBe(2);
    const alphaNoticesAfterRetry = manager
      .getSnapshot()
      .board.filter(
        (post) => post.kind === 'system' && post.body.includes('alpha') && post.body.includes('turn limit'),
      );
    expect(alphaNoticesAfterRetry).toHaveLength(1);

    // Explicit user message bypasses/resets the turn cap cleanly
    manager.post('user', '@alpha explicit user follow-up');
    await manager.waitForIdle();
    expect(workerTurns.alpha).toBe(3);

    await manager.shutdown();
  });

  it('coalesces concurrent @coordinator worker reports into one combined notification with convergence footer', async () => {
    const gate1 = createDeferred<void>();
    const gate2 = createDeferred<void>();
    const gate3 = createDeferred<void>();
    const allStarted = {
      w1: createDeferred<void>(),
      w2: createDeferred<void>(),
      w3: createDeferred<void>(),
    };
    const coordinatorNotes: SwarmBoardPost[] = [];

    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      const name = input.worker.name as 'w1' | 'w2' | 'w3';
      allStarted[name].resolve();
      if (name === 'w1') await gate1.promise;
      if (name === 'w2') await gate2.promise;
      if (name === 'w3') await gate3.promise;
      return {
        response: `@coordinator ${name} verified cleanly`,
        history: input.worker.conversationHistory,
        tokensUsed: 15,
        postedToBoard: false,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      coordinatorCoalesceMs: 150,
      onCoordinatorNotification: (post) => coordinatorNotes.push(post),
    });

    manager.start({ title: 'Parallel Verification' });
    await manager.executeAction({ action: 'add', name: 'w1', brief: 'Task 1' });
    await manager.executeAction({ action: 'add', name: 'w2', brief: 'Task 2' });
    await manager.executeAction({ action: 'add', name: 'w3', brief: 'Task 3' });

    await Promise.all([allStarted.w1.promise, allStarted.w2.promise, allStarted.w3.promise]);

    gate1.resolve();
    gate2.resolve();
    gate3.resolve();
    await manager.waitForIdle();

    expect(coordinatorNotes).toHaveLength(1);
    const combined = coordinatorNotes[0]!;
    expect(combined.body).toContain('w1 verified cleanly');
    expect(combined.body).toContain('w2 verified cleanly');
    expect(combined.body).toContain('w3 verified cleanly');
    expect(combined.body).toContain('[Swarm converged: all workers are now waiting (0 working).');
    expect(combined.body).toContain('swarm(action: "shutdown")');

    await manager.shutdown();
  });

  it('caps automatic coordinator wakeups at maxCoordinatorWakeups and resets on explicit user post', async () => {
    const coordinatorNotes: SwarmBoardPost[] = [];

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: `@coordinator report ${input.worker.turnsCompleted + 1}`,
        history: input.worker.conversationHistory,
        tokensUsed: 5,
        postedToBoard: false,
      }),
      coordinatorCoalesceMs: 0,
      maxCoordinatorWakeups: 2,
      onCoordinatorNotification: (post) => coordinatorNotes.push(post),
    });

    manager.start({ title: 'Wakeup Cap' });
    await manager.executeAction({ action: 'add', name: 'scout' });

    manager.post('coordinator', '@scout turn 1');
    await manager.waitForIdle();
    manager.post('coordinator', '@scout turn 2');
    await manager.waitForIdle();
    manager.post('coordinator', '@scout turn 3');
    await manager.waitForIdle();

    // Only the first 2 automatic wakeups should reach onCoordinatorNotification
    expect(coordinatorNotes).toHaveLength(2);

    // Explicit user post resets the automatic coordinator wakeup counter
    manager.post('user', '@scout turn 4 from user');
    await manager.waitForIdle();
    expect(coordinatorNotes).toHaveLength(3);

    await manager.shutdown();
  });

  it('supports coordinator-only shutdown action and rejects non-coordinator callers', async () => {
    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'ok',
        history: input.worker.conversationHistory,
        tokensUsed: 5,
        postedToBoard: true,
      }),
    });

    manager.start({ title: 'Shutdown Action' });
    await manager.executeAction({ action: 'add', name: 'worker1' });

    const denied = await manager.executeAction({ action: 'shutdown' }, 'worker1');
    expect(denied.ok).toBe(false);
    expect(denied.summary).toContain('Permission denied');
    expect(manager.isActive()).toBe(true);

    const accepted = await manager.executeAction({ action: 'shutdown' }, 'coordinator');
    expect(accepted.ok).toBe(true);
    expect(accepted.action).toBe('shutdown');
    expect(manager.isActive()).toBe(false);
    expect(manager.getSnapshot().members).toHaveLength(0);
  });

  it('auto-deactivates swarm and stops watchdog when all remaining workers are killed', async () => {
    vi.useFakeTimers();
    const snapshots: SwarmSnapshot[] = [];

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      watchdog: { enabled: true, checkIntervalMs: 1_000 },
      workerExecutor: async (input) => ({
        response: 'ok',
        history: input.worker.conversationHistory,
        tokensUsed: 5,
        postedToBoard: true,
      }),
    });

    const baselineTimers = vi.getTimerCount();
    manager.subscribe((snap) => snapshots.push(snap));
    manager.start({ title: 'All Killed' });
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    await manager.executeAction({ action: 'add', name: 'w1' });
    await manager.executeAction({ action: 'add', name: 'w2' });

    await manager.executeAction({ action: 'kill', name: 'w1' });
    expect(manager.isActive()).toBe(true);

    await manager.executeAction({ action: 'kill', name: 'w2' });
    expect(manager.isActive()).toBe(false);
    expect(snapshots[snapshots.length - 1]?.active).toBe(false);
    expect(vi.getTimerCount()).toBe(baselineTimers);
  });

  it('clears pending coordinator coalesce timers on shutdown with zero timer leaks', async () => {
    vi.useFakeTimers();
    const w1Started = createDeferred<void>();
    const w2Started = createDeferred<void>();
    const w1Gate = createDeferred<void>();
    const w2Gate = createDeferred<void>();
    const coordinatorNotes: SwarmBoardPost[] = [];

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      coordinatorCoalesceMs: 500,
      onCoordinatorNotification: (post) => coordinatorNotes.push(post),
      workerExecutor: async (input) => {
        if (input.worker.name === 'w1') {
          w1Started.resolve();
          await w1Gate.promise;
          return {
            response: '@coordinator w1 finished first',
            history: input.worker.conversationHistory,
            tokensUsed: 5,
            postedToBoard: false,
          };
        }
        w2Started.resolve();
        await new Promise<void>((_, reject) => {
          input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          w2Gate.promise.then(() => reject(new Error('done'))).catch(() => undefined);
        });
        return {
          response: 'never',
          history: input.worker.conversationHistory,
          tokensUsed: 0,
          postedToBoard: true,
        };
      },
    });

    const baselineTimers = vi.getTimerCount();
    manager.start({ title: 'Timer Leak Check' });
    await manager.executeAction({ action: 'add', name: 'w1', brief: 'Fast task' });
    await manager.executeAction({ action: 'add', name: 'w2', brief: 'Slow task' });
    await Promise.all([w1Started.promise, w2Started.promise]);

    // w1 finishes while w2 is still working -> arms the 500ms coalesce timer
    w1Gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    // Shutting down must clear the coalesce timer and never fire after shutdown
    await manager.shutdown();
    expect(vi.getTimerCount()).toBe(baselineTimers);
    vi.advanceTimersByTime(1_000);
    expect(coordinatorNotes).toHaveLength(0);
  });
});
