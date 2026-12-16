/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let idCounter = 0;
vi.mock('../../../src/modes/rpc/protocol.js', () => ({
  writeNotification: vi.fn(),
  createTimestamp: () => '2026-12-16T22:00:00.000Z',
  generateId: (prefix: string) => `${prefix}_${++idCounter}`,
}));

import { RPCAdapter } from '../../../src/modes/rpc/adapter.js';
import { writeNotification } from '../../../src/modes/rpc/protocol.js';
import { RPC_METHODS, RPC_NOTIFICATIONS } from '../../../src/modes/rpc/types.js';
import { initializeAgentForRPC } from '../../../src/core/agent/AgentLifecycleRunner.js';
import { DreamEngine } from '../../../src/core/dream/DreamEngine.js';
import type {
  DreamCycleSummary,
  DreamReviewEntry,
  DreamSnapshot,
} from '../../../src/core/dream/types.js';
import type {
  SwarmActionResult,
  SwarmBoardPost,
  SwarmDiffResult,
  SwarmMergeResult,
  SwarmSnapshot,
} from '../../../src/core/swarm/types.js';

function createSwarmSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    active: true,
    id: 'swarm-1',
    title: 'Swarm',
    coordinatorProvider: 'openrouter',
    coordinatorModel: 'claude-sonnet-4',
    members: [],
    board: [],
    totalTokensUsed: 0,
    totalCostUsd: 0,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

function createDreamSnapshot(overrides: Partial<DreamSnapshot> = {}): DreamSnapshot {
  return {
    state: 'armed',
    enabled: true,
    idleTimeoutMs: 600_000,
    isDreaming: false,
    lastActivityAt: 1700000000000,
    totalSavedInSession: 0,
    dreamsToday: 0,
    maxDreamsPerDay: 5,
    unreviewedCount: 0,
    ...overrides,
  };
}

function createMockSwarmManager() {
  const listeners = new Set<(snapshot: SwarmSnapshot) => void>();
  let snapshot = createSwarmSnapshot({ active: false });

  const unsubscribeSpy = vi.fn();
  const manager = {
    getSnapshot: vi.fn(() => snapshot),
    start: vi.fn((options?: { title?: string }) => {
      snapshot = createSwarmSnapshot({ active: true, title: options?.title ?? 'Swarm' });
      return snapshot;
    }),
    executeAction: vi.fn(async (input: { action: string }): Promise<SwarmActionResult> => ({
      ok: true,
      action: input.action as SwarmActionResult['action'],
      summary: `executed ${input.action}`,
    })),
    post: vi.fn((author: string, body: string, kind: SwarmBoardPost['kind'] = 'post'): SwarmBoardPost => ({
      id: 'post-1',
      seq: 1,
      author,
      mentions: [],
      body,
      timestamp: '2026-12-16T22:00:00.000Z',
      kind,
    })),
    diffWorker: vi.fn(async (name?: string): Promise<SwarmDiffResult[]> => [{
      worker: name ?? 'worker-1',
      workspaceMode: 'branch',
      workspacePath: '/tmp/wt',
      stat: '1 file changed',
      diff: '+hello',
      hasChanges: true,
    }]),
    mergeWorker: vi.fn(async (name: string): Promise<SwarmMergeResult> => ({
      ok: true,
      worker: name,
      merged: true,
      backend: 'worktree',
      summary: `merged ${name}`,
    })),
    shutdown: vi.fn(async () => {
      snapshot = createSwarmSnapshot({ active: false });
    }),
    subscribe: vi.fn((listener: (snap: SwarmSnapshot) => void) => {
      listeners.add(listener);
      return () => {
        unsubscribeSpy();
        listeners.delete(listener);
      };
    }),
    emitSnapshot(next: SwarmSnapshot) {
      snapshot = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
    unsubscribeSpy,
    listenerCount: () => listeners.size,
  };

  return manager;
}

function createMockDreamEngine() {
  const listeners = new Set<(snapshot: DreamSnapshot) => void>();
  let snapshot = createDreamSnapshot();
  const unsubscribeSpy = vi.fn();

  const summary: DreamCycleSummary = {
    startedAt: '2026-12-16T21:59:00.000Z',
    finishedAt: '2026-12-16T22:00:00.000Z',
    interrupted: false,
    savedCount: 1,
    savedIds: ['dream-1'],
    focus: 'repository',
  };

  const reviewEntries: DreamReviewEntry[] = [
    {
      id: 'dream-1',
      content: 'Cache workspace scan results',
      tags: ['perf'],
      anchors: [{ file: 'src/index.ts', line: 10 }],
      stale: false,
      createdAt: '2026-12-16T21:59:00.000Z',
      updatedAt: '2026-12-16T22:00:00.000Z',
    },
  ];

  const engine = {
    getSnapshot: vi.fn(() => snapshot),
    triggerNow: vi.fn(async () => summary),
    listReviewableDreams: vi.fn(async () => reviewEntries),
    keepDream: vi.fn(async () => true),
    dismissDream: vi.fn(async () => true),
    pruneStaleDreams: vi.fn(async () => ({ expiredCount: 1, expiredIds: ['dream-stale'] })),
    setEnabled: vi.fn((enabled: boolean) => {
      snapshot = createDreamSnapshot({
        ...snapshot,
        enabled,
        state: enabled ? 'armed' : 'disabled',
      });
    }),
    setIdleTimeoutMinutes: vi.fn((minutes: number) => {
      snapshot = createDreamSnapshot({
        ...snapshot,
        idleTimeoutMs: minutes * 60_000,
      });
    }),
    recordUserActivity: vi.fn(),
    dispose: vi.fn(),
    subscribe: vi.fn((listener: (snap: DreamSnapshot) => void) => {
      listeners.add(listener);
      return () => {
        unsubscribeSpy();
        listeners.delete(listener);
      };
    }),
    emitSnapshot(next: DreamSnapshot) {
      snapshot = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
    unsubscribeSpy,
    listenerCount: () => listeners.size,
  };

  return engine;
}

function createMockAgent(
  swarmManager: ReturnType<typeof createMockSwarmManager>,
  dreamEngine: ReturnType<typeof createMockDreamEngine>,
) {
  return {
    setStatusListener: vi.fn(),
    setOutputListener: vi.fn(),
    getImageManager: vi.fn().mockReturnValue({ clear: vi.fn() }),
    getSessionManager: vi.fn().mockReturnValue(undefined),
    cancelCurrentInstruction: vi.fn(),
    shutdownRuntimeResources: vi.fn().mockResolvedValue(undefined),
    getStatusSnapshot: vi.fn().mockReturnValue({ tokensUsed: 0 }),
    isSlashCommand: vi.fn().mockReturnValue(false),
    getFileManager: vi.fn().mockReturnValue(undefined),
    getHookManager: vi.fn().mockReturnValue(undefined),
    getLlmProvider: vi.fn().mockReturnValue(undefined),
    getMemoryManager: vi.fn().mockReturnValue(undefined),
    getAndResetFileModCount: vi.fn().mockReturnValue({ count: 0, paths: [] }),
    getAndResetExecutedActions: vi.fn().mockReturnValue([]),
    runInstruction: vi.fn().mockResolvedValue(true),
    getSwarmManager: vi.fn().mockReturnValue(swarmManager),
    getDreamEngine: vi.fn().mockReturnValue(dreamEngine),
  };
}

describe('RPC Swarm & Dream protocol methods and lifecycle', () => {
  let swarmManager: ReturnType<typeof createMockSwarmManager>;
  let dreamEngine: ReturnType<typeof createMockDreamEngine>;
  let agent: ReturnType<typeof createMockAgent>;
  let adapter: RPCAdapter;

  beforeEach(() => {
    vi.clearAllMocks();
    swarmManager = createMockSwarmManager();
    dreamEngine = createMockDreamEngine();
    agent = createMockAgent(swarmManager, dreamEngine);
    adapter = new RPCAdapter();
    adapter.initialize(
      agent as never,
      { history: () => [], reset: vi.fn() } as never,
      'claude-sonnet-4',
      '/workspace',
      { configPath: '' },
    );
  });

  afterEach(async () => {
    await adapter.shutdown();
  });

  it('declares all swarm and dream RPC methods and notifications', () => {
    expect(RPC_METHODS.SWARM_STATUS).toBe('autohand.swarm.status');
    expect(RPC_METHODS.SWARM_START).toBe('autohand.swarm.start');
    expect(RPC_METHODS.SWARM_ACTION).toBe('autohand.swarm.action');
    expect(RPC_METHODS.SWARM_POST).toBe('autohand.swarm.post');
    expect(RPC_METHODS.SWARM_DIFF).toBe('autohand.swarm.diff');
    expect(RPC_METHODS.SWARM_MERGE).toBe('autohand.swarm.merge');
    expect(RPC_METHODS.SWARM_SHUTDOWN).toBe('autohand.swarm.shutdown');

    expect(RPC_METHODS.DREAM_STATUS).toBe('autohand.dream.status');
    expect(RPC_METHODS.DREAM_NOW).toBe('autohand.dream.now');
    expect(RPC_METHODS.DREAM_REVIEW).toBe('autohand.dream.review');
    expect(RPC_METHODS.DREAM_KEEP).toBe('autohand.dream.keep');
    expect(RPC_METHODS.DREAM_DISMISS).toBe('autohand.dream.dismiss');
    expect(RPC_METHODS.DREAM_PRUNE).toBe('autohand.dream.prune');
    expect(RPC_METHODS.DREAM_CONFIG).toBe('autohand.dream.config');

    expect(RPC_NOTIFICATIONS.SWARM_UPDATE).toBe('autohand.swarmUpdate');
    expect(RPC_NOTIFICATIONS.DREAM_UPDATE).toBe('autohand.dreamUpdate');
  });

  it('handles swarm status, start, action, post, diff, merge, and shutdown', async () => {
    expect(adapter.handleSwarmStatus().active).toBe(false);

    const started = adapter.handleSwarmStart({ title: 'Refactor Auth' });
    expect(started.active).toBe(true);
    expect(started.title).toBe('Refactor Auth');
    expect(swarmManager.start).toHaveBeenCalledWith({ title: 'Refactor Auth' });

    const actionResult = await adapter.handleSwarmAction({
      action: 'add',
      name: 'reviewer',
      brief: 'Review auth changes',
      caller: 'coordinator',
    });
    expect(actionResult).toEqual({
      ok: true,
      action: 'add',
      summary: 'executed add',
    });
    expect(swarmManager.executeAction).toHaveBeenCalledWith(
      { action: 'add', name: 'reviewer', brief: 'Review auth changes' },
      'coordinator',
    );

    const post = adapter.handleSwarmPost({ body: '@reviewer please audit auth.ts' });
    expect(post.body).toBe('@reviewer please audit auth.ts');
    expect(swarmManager.post).toHaveBeenCalledWith('coordinator', '@reviewer please audit auth.ts', 'post');

    const diffs = await adapter.handleSwarmDiff({ name: 'reviewer' });
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.worker).toBe('reviewer');
    expect(swarmManager.diffWorker).toHaveBeenCalledWith('reviewer');

    const mergeResult = await adapter.handleSwarmMerge({
      name: 'reviewer',
      testCommand: 'bun test',
      killAfter: true,
    });
    expect(mergeResult.ok).toBe(true);
    expect(mergeResult.merged).toBe(true);
    expect(swarmManager.mergeWorker).toHaveBeenCalledWith('reviewer', {
      testCommand: 'bun test',
      killAfter: true,
    });

    const shutdownResult = await adapter.handleSwarmShutdown();
    expect(shutdownResult).toEqual({ success: true });
    expect(swarmManager.shutdown).toHaveBeenCalledTimes(1);
  });

  it('validates required swarm post body and merge worker name', async () => {
    expect(() => adapter.handleSwarmPost({ body: '   ' })).toThrow('Missing required parameter: body');
    await expect(adapter.handleSwarmMerge({ name: '' })).rejects.toThrow('Missing required parameter: name');
  });

  it('handles dream status, now, review, keep, dismiss, prune, and config', async () => {
    expect(adapter.handleDreamStatus().state).toBe('armed');

    const nowResult = await adapter.handleDreamNow();
    expect(nowResult.summary?.savedCount).toBe(1);
    expect(nowResult.snapshot.state).toBe('armed');
    expect(dreamEngine.triggerNow).toHaveBeenCalledTimes(1);

    const reviewResult = await adapter.handleDreamReview({ includeStale: false });
    expect(reviewResult.entries).toHaveLength(1);
    expect(dreamEngine.listReviewableDreams).toHaveBeenCalledWith({ includeStale: false });

    const keepResult = await adapter.handleDreamKeep({ id: 'dream-1' });
    expect(keepResult.success).toBe(true);
    expect(keepResult.id).toBe('dream-1');
    expect(dreamEngine.keepDream).toHaveBeenCalledWith('dream-1');

    const dismissResult = await adapter.handleDreamDismiss({ id: 'dream-1' });
    expect(dismissResult.success).toBe(true);
    expect(dismissResult.id).toBe('dream-1');
    expect(dreamEngine.dismissDream).toHaveBeenCalledWith('dream-1');

    const pruneResult = await adapter.handleDreamPrune();
    expect(pruneResult.expiredCount).toBe(1);
    expect(pruneResult.expiredIds).toEqual(['dream-stale']);

    const configResult = adapter.handleDreamConfig({ enabled: false, idleTimeoutMinutes: 20 });
    expect(dreamEngine.setEnabled).toHaveBeenCalledWith(false);
    expect(dreamEngine.setIdleTimeoutMinutes).toHaveBeenCalledWith(20);
    expect(configResult.enabled).toBe(false);
    expect(configResult.idleTimeoutMs).toBe(20 * 60_000);
  });

  it('validates required dream keep and dismiss id', async () => {
    await expect(adapter.handleDreamKeep({ id: ' ' })).rejects.toThrow('Missing required parameter: id');
    await expect(adapter.handleDreamDismiss({ id: '' })).rejects.toThrow('Missing required parameter: id');
  });

  it('pushes SWARM_UPDATE and DREAM_UPDATE notifications on state changes', () => {
    const nextSwarm = createSwarmSnapshot({ active: true, title: 'Live Swarm' });
    swarmManager.emitSnapshot(nextSwarm);

    expect(writeNotification).toHaveBeenCalledWith(RPC_NOTIFICATIONS.SWARM_UPDATE, {
      snapshot: nextSwarm,
      timestamp: '2026-12-16T22:00:00.000Z',
    });

    const nextDream = createDreamSnapshot({ state: 'reflecting', isDreaming: true });
    dreamEngine.emitSnapshot(nextDream);

    expect(writeNotification).toHaveBeenCalledWith(RPC_NOTIFICATIONS.DREAM_UPDATE, {
      snapshot: nextDream,
      timestamp: '2026-12-16T22:00:00.000Z',
    });
  });

  it('records user activity on prompt and abort so idle dreaming stops immediately', async () => {
    adapter.startPrompt('req-1', { message: 'hello' });
    expect(dreamEngine.recordUserActivity).toHaveBeenCalledTimes(1);

    adapter.handleAbort(null);
    expect(dreamEngine.recordUserActivity).toHaveBeenCalledTimes(2);
  });

  it('cleans up subscriptions, disposes dream engine, and shuts down swarm on adapter shutdown', async () => {
    expect(swarmManager.listenerCount()).toBe(1);
    expect(dreamEngine.listenerCount()).toBe(1);

    await adapter.shutdown();

    expect(swarmManager.unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(dreamEngine.unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(swarmManager.listenerCount()).toBe(0);
    expect(dreamEngine.listenerCount()).toBe(0);
    expect(dreamEngine.dispose).toHaveBeenCalledTimes(1);
    expect(swarmManager.shutdown).toHaveBeenCalledTimes(1);

    vi.mocked(writeNotification).mockClear();
    swarmManager.emitSnapshot(createSwarmSnapshot({ active: true }));
    dreamEngine.emitSnapshot(createDreamSnapshot({ state: 'reflecting', isDreaming: true }));
    expect(writeNotification).not.toHaveBeenCalled();
  });
});

describe('initializeAgentForRPC dream engine arming', () => {
  function createRpcHost(options: Record<string, unknown> = {}) {
    const dreamStart = vi.fn();
    return {
      host: {
        runtime: {
          workspaceRoot: '/workspace',
          config: { mcp: { enabled: false } },
          options,
        },
        activeProvider: 'openrouter',
        initializeManagers: vi.fn().mockResolvedValue(undefined),
        skillsRegistry: { setWorkspace: vi.fn().mockResolvedValue(undefined) },
        resetConversationContext: vi.fn().mockResolvedValue(undefined),
        sessionManager: {
          createSession: vi.fn().mockResolvedValue({
            metadata: { sessionId: 'sess-1', model: 'claude-sonnet-4' },
          }),
        },
        injectSessionBootstrap: vi.fn().mockResolvedValue(undefined),
        telemetryManager: { startSession: vi.fn().mockResolvedValue(undefined) },
        hookManager: { executeHooks: vi.fn().mockResolvedValue([]) },
        dreamEngine: { start: dreamStart },
      },
      dreamStart,
    };
  }

  it('arms dreamEngine in normal RPC sessions', async () => {
    const { host, dreamStart } = createRpcHost();
    await initializeAgentForRPC(host);
    expect(dreamStart).toHaveBeenCalledTimes(1);
  });

  it('does not arm dreamEngine in bare, ephemeral, or no-daemon RPC sessions', async () => {
    for (const options of [{ bare: true }, { ephemeral: true }, { daemon: false }]) {
      const { host, dreamStart } = createRpcHost(options);
      await initializeAgentForRPC(host);
      expect(dreamStart).not.toHaveBeenCalled();
    }
  });
});

describe('DreamEngine.subscribe', () => {
  it('notifies subscribers on state transitions and cleans up on unsubscribe/dispose', () => {
    const engine = new DreamEngine({
      config: {
        enabled: true,
        idleTimeoutMinutes: 10,
        maxMemoriesPerDream: 3,
        scope: 'project',
      },
      workspaceRoot: '/workspace',
      llm: { complete: vi.fn() },
      memoryManager: {
        store: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        getProjectMemoryScope: () => 'project',
      },
    });

    const received: DreamSnapshot[] = [];
    const unsubscribe = engine.subscribe((snapshot) => {
      received.push(snapshot);
    });

    engine.setEnabled(false);
    expect(received.at(-1)?.state).toBe('disabled');

    unsubscribe();
    const countAfterUnsub = received.length;
    engine.setEnabled(true);
    expect(received.length).toBe(countAfterUnsub);

    engine.dispose();
  });
});
