/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
  AgentSideConnection,
  InitializeRequest,
  NewSessionRequest,
} from '@agentclientprotocol/sdk';
import type { LoadedConfig } from '../../../src/types.js';
import type { SwarmSnapshot, SwarmBoardPost, SwarmDiffResult, SwarmMergeResult, SwarmActionResult } from '../../../src/core/swarm/types.js';
import type { DreamSnapshot, DreamCycleSummary, DreamReviewEntry } from '../../../src/core/dream/types.js';

const {
  mockAgent,
  mockSessionManager,
  mockConversation,
  mockLoadConfig,
} = vi.hoisted(() => {
  const mockSessionManager = {
    getCurrentSession: vi.fn(),
    loadSession: vi.fn(),
    listSessions: vi.fn(),
  };
  const mockConversation = {
    isInitialized: vi.fn().mockReturnValue(true),
    addSystemNote: vi.fn(),
    addMessage: vi.fn(),
  };
  const mockImageManager = {
    clear: vi.fn(),
    add: vi.fn().mockReturnValue(1),
    formatPlaceholder: vi.fn().mockReturnValue('[Image #1]'),
  };
  const mockPermissionManager = {
    getMode: vi.fn().mockReturnValue('external'),
    setMode: vi.fn(),
  };
  const mockAgent = {
    shutdown: vi.fn().mockResolvedValue(undefined),
    shutdownRuntimeResources: vi.fn().mockResolvedValue(undefined),
    initializeForRPC: vi.fn().mockResolvedValue(undefined),
    setOutputListener: vi.fn(),
    setConfirmationCallback: vi.fn(),
    setFollowupQuestionCallback: vi.fn(),
    connectAcpMcpServers: vi.fn().mockResolvedValue(undefined),
    applyAcpMode: vi.fn(),
    applyAcpModel: vi.fn(),
    applyAcpConfigOption: vi.fn(),
    cancelCurrentInstruction: vi.fn(),
    getSessionManager: vi.fn().mockReturnValue(mockSessionManager),
    getGoalContinuity: vi.fn().mockReturnValue(undefined),
    getImageManager: vi.fn().mockReturnValue(mockImageManager),
    getHookManager: vi.fn().mockReturnValue(undefined),
    getPermissionManager: vi.fn().mockReturnValue(mockPermissionManager),
    getSwarmManager: vi.fn(),
    getDreamEngine: vi.fn(),
    runInstruction: vi.fn().mockResolvedValue(true),
    isSlashCommand: vi.fn().mockReturnValue(false),
    isSlashCommandSupported: vi.fn().mockReturnValue(false),
    handleSlashCommand: vi.fn().mockResolvedValue(null),
    trackCommandUsage: vi.fn().mockResolvedValue(undefined),
    parseSlashCommand: vi.fn((input: string) => {
      const parts = input.trim().split(/\s+/);
      return { command: parts[0], args: parts.slice(1) };
    }),
  };
  const mockLoadConfig = vi.fn<() => Promise<LoadedConfig>>();
  return {
    mockAgent,
    mockSessionManager,
    mockConversation,
    mockImageManager,
    mockLoadConfig,
  };
});

vi.mock('../../../src/startup/startupUpdate.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/startup/startupUpdate.js')>(),
  resolveBackgroundUpdateNotice: vi.fn(async () => null),
}));

vi.mock('../../../src/core/agent.js', () => ({
  AutohandAgent: class {
    constructor() {
      return mockAgent;
    }
  },
}));

vi.mock('../../../src/providers/ProviderFactory.js', () => ({
  ProviderFactory: {
    create: vi.fn().mockReturnValue({
      getName: () => 'openrouter',
      streamChat: vi.fn(),
    }),
  },
}));

vi.mock('../../../src/actions/filesystem.js', () => ({
  FileActionManager: class {},
}));

vi.mock('../../../src/utils/sessionWorktree.js', () => ({
  prepareSessionWorktree: vi.fn(),
  isSessionWorktreeEnabled: vi.fn().mockReturnValue(false),
  cleanupSessionWorktree: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/core/conversationManager.js', () => ({
  ConversationManager: {
    getInstance: () => mockConversation,
  },
}));

vi.mock('../../../src/config.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/config.js')>(),
  loadConfig: mockLoadConfig,
  resolveWorkspaceRoot: vi.fn().mockReturnValue('/workspace'),
}));

vi.mock('../../../package.json', () => ({
  default: { version: '0.7.9' },
}));

import {
  AutohandAcpAdapter,
  ACP_SWARM_METHODS,
  ACP_SWARM_UPDATE_NOTIFICATION,
  ACP_DREAM_METHODS,
  ACP_DREAM_UPDATE_NOTIFICATION,
} from '../../../src/modes/acp/adapter.js';

function makeConfig(): LoadedConfig {
  return {
    configPath: '/tmp/test-config.json',
    provider: 'openrouter',
    openrouter: {
      apiKey: 'sk-test',
      model: 'test-model',
    },
    ui: {},
  } as LoadedConfig;
}

function makeConnection(): AgentSideConnection {
  return {
    requestPermission: vi.fn(),
    request: vi.fn(),
    sessionUpdate: vi.fn().mockResolvedValue(undefined),
    extNotification: vi.fn().mockResolvedValue(undefined),
  } as unknown as AgentSideConnection;
}

function makeInitRequest(): InitializeRequest {
  return {
    protocolVersion: '2025-03-26',
    clientCapabilities: {},
  } as unknown as InitializeRequest;
}

function makeNewSessionRequest(): NewSessionRequest {
  return {
    cwd: '/workspace',
    mcpServers: [],
  } as NewSessionRequest;
}

function makeSwarmSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    active: true,
    id: 'swarm-1',
    title: 'Ship auth',
    coordinatorProvider: 'openrouter',
    coordinatorModel: 'test-model',
    members: [],
    board: [],
    totalTokensUsed: 0,
    totalCostUsd: 0,
    ...overrides,
  };
}

function makeDreamSnapshot(overrides: Partial<DreamSnapshot> = {}): DreamSnapshot {
  return {
    state: 'armed',
    enabled: true,
    idleTimeoutMs: 600_000,
    isDreaming: false,
    lastActivityAt: 1_700_000_000_000,
    totalSavedInSession: 1,
    dreamsToday: 1,
    maxDreamsPerDay: 5,
    unreviewedCount: 2,
    ...overrides,
  };
}

describe('ACP Swarm & Dream extension protocol', () => {
  let connection: AgentSideConnection;
  let adapter: AutohandAcpAdapter;
  let sessionId: string;

  let swarmListener: ((snapshot: SwarmSnapshot) => void) | null;
  let dreamListener: ((snapshot: DreamSnapshot) => void) | null;

  let swarmSnapshot: SwarmSnapshot;
  let dreamSnapshot: DreamSnapshot;

  let mockSwarmManager: {
    isActive: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    getSnapshot: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    executeAction: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    diffWorker: ReturnType<typeof vi.fn>;
    mergeWorker: ReturnType<typeof vi.fn>;
    shutdown: ReturnType<typeof vi.fn>;
  };

  let mockDreamEngine: {
    getSnapshot: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    triggerNow: ReturnType<typeof vi.fn>;
    listReviewableDreams: ReturnType<typeof vi.fn>;
    keepDream: ReturnType<typeof vi.fn>;
    dismissDream: ReturnType<typeof vi.fn>;
    pruneStaleDreams: ReturnType<typeof vi.fn>;
    setEnabled: ReturnType<typeof vi.fn>;
    setIdleTimeoutMinutes: ReturnType<typeof vi.fn>;
    recordUserActivity: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockLoadConfig.mockResolvedValue(makeConfig());
    mockSessionManager.getCurrentSession.mockReturnValue({
      metadata: { sessionId: 'sess-swarm-dream-1' },
    });

    swarmListener = null;
    dreamListener = null;
    swarmSnapshot = makeSwarmSnapshot();
    dreamSnapshot = makeDreamSnapshot();

    const boardPost: SwarmBoardPost = {
      id: 'post-1',
      seq: 1,
      author: 'user',
      mentions: ['worker-a'],
      body: '@worker-a check tests',
      timestamp: '2026-01-01T00:00:00.000Z',
      kind: 'post',
    };
    const actionResult: SwarmActionResult = {
      ok: true,
      action: 'add',
      summary: 'Added worker-a',
    };
    const diffResults: SwarmDiffResult[] = [
      {
        worker: 'worker-a',
        workspaceMode: 'branch',
        workspacePath: '/workspace/.worktrees/worker-a',
        stat: '1 file changed',
        diff: '+hello',
        hasChanges: true,
      },
    ];
    const mergeResult: SwarmMergeResult = {
      ok: true,
      worker: 'worker-a',
      merged: true,
      backend: 'worktree',
      summary: 'Merged worker-a',
    };

    mockSwarmManager = {
      isActive: vi.fn().mockReturnValue(false),
      start: vi.fn((opts?: { title?: string }) => {
        swarmSnapshot = makeSwarmSnapshot({ active: true, title: opts?.title ?? 'Swarm' });
        return swarmSnapshot;
      }),
      getSnapshot: vi.fn(() => swarmSnapshot),
      subscribe: vi.fn((cb: (snapshot: SwarmSnapshot) => void) => {
        swarmListener = cb;
        return () => {
          swarmListener = null;
        };
      }),
      executeAction: vi.fn().mockResolvedValue(actionResult),
      post: vi.fn().mockReturnValue(boardPost),
      diffWorker: vi.fn().mockResolvedValue(diffResults),
      mergeWorker: vi.fn().mockResolvedValue(mergeResult),
      shutdown: vi.fn().mockImplementation(async () => {
        swarmSnapshot = makeSwarmSnapshot({ active: false });
      }),
    };

    const dreamSummary: DreamCycleSummary = {
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:05.000Z',
      interrupted: false,
      savedCount: 1,
      savedIds: ['mem-1'],
      focus: 'repository',
    };
    const reviewEntries: DreamReviewEntry[] = [
      {
        id: 'mem-1',
        content: 'Cache invalidation uses TTL eviction on write',
        tags: ['architecture'],
        anchors: [{ file: 'src/cache.ts', line: 42 }],
        stale: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    mockDreamEngine = {
      getSnapshot: vi.fn(() => dreamSnapshot),
      subscribe: vi.fn((cb: (snapshot: DreamSnapshot) => void) => {
        dreamListener = cb;
        return () => {
          dreamListener = null;
        };
      }),
      triggerNow: vi.fn().mockResolvedValue(dreamSummary),
      listReviewableDreams: vi.fn().mockResolvedValue(reviewEntries),
      keepDream: vi.fn().mockResolvedValue(true),
      dismissDream: vi.fn().mockResolvedValue(true),
      pruneStaleDreams: vi.fn().mockResolvedValue({ expiredCount: 2, expiredIds: ['old-1', 'old-2'] }),
      setEnabled: vi.fn((enabled: boolean) => {
        dreamSnapshot = { ...dreamSnapshot, enabled, state: enabled ? 'armed' : 'disabled' };
      }),
      setIdleTimeoutMinutes: vi.fn((minutes: number) => {
        dreamSnapshot = { ...dreamSnapshot, idleTimeoutMs: minutes * 60_000 };
      }),
      recordUserActivity: vi.fn(),
      dispose: vi.fn(),
    };

    mockAgent.getSwarmManager.mockReturnValue(mockSwarmManager);
    mockAgent.getDreamEngine.mockReturnValue(mockDreamEngine);

    connection = makeConnection();
    adapter = new AutohandAcpAdapter(connection, { workspaceRoot: '/workspace' });
    await adapter.initialize(makeInitRequest());
    sessionId = (await adapter.newSession(makeNewSessionRequest())).sessionId;
  });

  describe('exported protocol constants', () => {
    it('exports expected swarm and dream method and notification names', () => {
      expect(ACP_SWARM_METHODS).toEqual({
        STATUS: '_autohand/swarm/status',
        START: '_autohand/swarm/start',
        ACTION: '_autohand/swarm/action',
        POST: '_autohand/swarm/post',
        DIFF: '_autohand/swarm/diff',
        MERGE: '_autohand/swarm/merge',
        SHUTDOWN: '_autohand/swarm/shutdown',
      });
      expect(ACP_SWARM_UPDATE_NOTIFICATION).toBe('_autohand/swarm/update');

      expect(ACP_DREAM_METHODS).toEqual({
        STATUS: '_autohand/dream/status',
        NOW: '_autohand/dream/now',
        REVIEW: '_autohand/dream/review',
        KEEP: '_autohand/dream/keep',
        DISMISS: '_autohand/dream/dismiss',
        PRUNE: '_autohand/dream/prune',
        CONFIG: '_autohand/dream/config',
      });
      expect(ACP_DREAM_UPDATE_NOTIFICATION).toBe('_autohand/dream/update');
    });
  });

  describe('swarm extension methods', () => {
    it('returns swarm status snapshot', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.STATUS, { sessionId });
      expect(result).toEqual({ swarm: swarmSnapshot });
    });

    it('starts an inactive swarm with goal and optional title', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.START, {
        sessionId,
        goal: 'Refactor auth middleware',
        title: 'Auth refactor',
      });
      expect(mockSwarmManager.start).toHaveBeenCalledWith({ title: 'Auth refactor' });
      expect(mockAgent.handleSlashCommand).toHaveBeenCalledWith('/swarm', ['Refactor auth middleware']);
      expect(result).toEqual({ ok: true, swarm: swarmSnapshot });
    });

    it('rejects start when goal is missing', async () => {
      await expect(adapter.extMethod(ACP_SWARM_METHODS.START, { sessionId })).rejects.toThrow(/goal/i);
    });

    it('executes swarm action as coordinator without leaking sessionId', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.ACTION, {
        sessionId,
        action: 'add',
        name: 'worker-a',
        task: 'Write tests',
      });
      expect(mockSwarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'add', name: 'worker-a', task: 'Write tests' },
        'coordinator',
      );
      expect(result).toEqual({
        result: { ok: true, action: 'add', summary: 'Added worker-a' },
        swarm: swarmSnapshot,
      });
    });

    it('posts a message to the swarm board as user', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.POST, {
        sessionId,
        message: '@worker-a check tests',
      });
      expect(mockSwarmManager.post).toHaveBeenCalledWith('user', '@worker-a check tests', 'post');
      expect(result).toEqual({
        post: expect.objectContaining({ id: 'post-1', author: 'user' }),
        swarm: swarmSnapshot,
      });
    });

    it('diffs a specific worker or all workers', async () => {
      const single = await adapter.extMethod(ACP_SWARM_METHODS.DIFF, { sessionId, worker: 'worker-a' });
      expect(mockSwarmManager.diffWorker).toHaveBeenCalledWith('worker-a');
      expect(single).toEqual({ diffs: expect.arrayContaining([expect.objectContaining({ worker: 'worker-a' })]) });

      await adapter.extMethod(ACP_SWARM_METHODS.DIFF, { sessionId });
      expect(mockSwarmManager.diffWorker).toHaveBeenLastCalledWith(undefined);
    });

    it('merges a worker with optional testCommand and killAfter', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.MERGE, {
        sessionId,
        worker: 'worker-a',
        testCommand: 'bun test',
        killAfter: false,
      });
      expect(mockSwarmManager.mergeWorker).toHaveBeenCalledWith('worker-a', {
        testCommand: 'bun test',
        killAfter: false,
      });
      expect(result).toEqual({
        result: expect.objectContaining({ ok: true, worker: 'worker-a', merged: true }),
      });
    });

    it('shuts down the swarm and returns updated snapshot', async () => {
      const result = await adapter.extMethod(ACP_SWARM_METHODS.SHUTDOWN, { sessionId });
      expect(mockSwarmManager.shutdown).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ ok: true, swarm: expect.objectContaining({ active: false }) });
    });

    it('validates parameters and availability errors for swarm methods', async () => {
      await expect(adapter.extMethod(ACP_SWARM_METHODS.STATUS, { sessionId: 'unknown' })).rejects.toThrow(/session/i);
      await expect(adapter.extMethod(ACP_SWARM_METHODS.ACTION, { sessionId })).rejects.toThrow(/action/i);
      await expect(adapter.extMethod(ACP_SWARM_METHODS.POST, { sessionId })).rejects.toThrow(/message/i);
      await expect(adapter.extMethod(ACP_SWARM_METHODS.MERGE, { sessionId })).rejects.toThrow(/worker/i);

      mockAgent.getSwarmManager.mockReturnValue(undefined);
      await expect(adapter.extMethod(ACP_SWARM_METHODS.STATUS, { sessionId })).rejects.toThrow(/unavailable/i);
    });
  });

  describe('dream extension methods', () => {
    it('returns dream status snapshot', async () => {
      const result = await adapter.extMethod(ACP_DREAM_METHODS.STATUS, { sessionId });
      expect(result).toEqual({ dream: dreamSnapshot });
    });

    it('triggers a dream cycle immediately via now', async () => {
      const result = await adapter.extMethod(ACP_DREAM_METHODS.NOW, { sessionId });
      expect(mockDreamEngine.triggerNow).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        summary: expect.objectContaining({ savedCount: 1, savedIds: ['mem-1'] }),
        dream: dreamSnapshot,
      });
    });

    it('lists reviewable dreams with includeStale=false and autoExpire=true', async () => {
      const result = await adapter.extMethod(ACP_DREAM_METHODS.REVIEW, { sessionId });
      expect(mockDreamEngine.listReviewableDreams).toHaveBeenCalledWith({
        includeStale: false,
        autoExpire: true,
      });
      expect(result).toEqual({
        entries: [expect.objectContaining({ id: 'mem-1', stale: false })],
      });
    });

    it('keeps and dismisses dreams by id', async () => {
      await expect(adapter.extMethod(ACP_DREAM_METHODS.KEEP, { sessionId, id: 'mem-1' }))
        .resolves.toEqual({ ok: true });
      expect(mockDreamEngine.keepDream).toHaveBeenCalledWith('mem-1');

      await expect(adapter.extMethod(ACP_DREAM_METHODS.DISMISS, { sessionId, id: 'mem-1' }))
        .resolves.toEqual({ ok: true });
      expect(mockDreamEngine.dismissDream).toHaveBeenCalledWith('mem-1');
    });

    it('prunes stale dreams', async () => {
      const result = await adapter.extMethod(ACP_DREAM_METHODS.PRUNE, { sessionId });
      expect(mockDreamEngine.pruneStaleDreams).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ expiredCount: 2, expiredIds: ['old-1', 'old-2'] });
    });

    it('updates dream config enabled and idleTimeoutMinutes', async () => {
      const result = await adapter.extMethod(ACP_DREAM_METHODS.CONFIG, {
        sessionId,
        enabled: false,
        idleTimeoutMinutes: 15,
      });
      expect(mockDreamEngine.setEnabled).toHaveBeenCalledWith(false);
      expect(mockDreamEngine.setIdleTimeoutMinutes).toHaveBeenCalledWith(15);
      expect(result).toEqual({
        dream: expect.objectContaining({ enabled: false, idleTimeoutMs: 900_000 }),
      });
    });

    it('validates parameters and availability errors for dream methods', async () => {
      await expect(adapter.extMethod(ACP_DREAM_METHODS.STATUS, { sessionId: 'unknown' })).rejects.toThrow(/session/i);
      await expect(adapter.extMethod(ACP_DREAM_METHODS.KEEP, { sessionId })).rejects.toThrow(/id/i);
      await expect(adapter.extMethod(ACP_DREAM_METHODS.DISMISS, { sessionId })).rejects.toThrow(/id/i);
      await expect(adapter.extMethod(ACP_DREAM_METHODS.CONFIG, { sessionId })).rejects.toThrow(/enabled|idleTimeoutMinutes/i);

      mockAgent.getDreamEngine.mockReturnValue(undefined);
      await expect(adapter.extMethod(ACP_DREAM_METHODS.STATUS, { sessionId })).rejects.toThrow(/unavailable/i);
    });
  });

  describe('push notifications and lifecycle hygiene', () => {
    it('forwards live swarm and dream snapshot updates as extNotifications', () => {
      expect(swarmListener).toBeTypeOf('function');
      expect(dreamListener).toBeTypeOf('function');

      const nextSwarm = makeSwarmSnapshot({ title: 'Updated title' });
      swarmListener!(nextSwarm);
      expect(connection.extNotification).toHaveBeenCalledWith(ACP_SWARM_UPDATE_NOTIFICATION, {
        sessionId,
        swarm: nextSwarm,
      });

      const nextDream = makeDreamSnapshot({ state: 'reflecting', isDreaming: true });
      dreamListener!(nextDream);
      expect(connection.extNotification).toHaveBeenCalledWith(ACP_DREAM_UPDATE_NOTIFICATION, {
        sessionId,
        dream: nextDream,
      });
    });

    it('records user activity on dreamEngine immediately when prompt() is called', async () => {
      await adapter.prompt({
        sessionId,
        prompt: [{ type: 'text', text: 'Explain the auth flow' }],
      });
      expect(mockDreamEngine.recordUserActivity).toHaveBeenCalledTimes(1);
    });

    it('unsubscribes listeners, disposes dreamEngine, and shuts down swarmManager on session retire', async () => {
      expect(swarmListener).toBeTypeOf('function');
      expect(dreamListener).toBeTypeOf('function');

      await adapter.shutdown('exit');

      expect(swarmListener).toBeNull();
      expect(dreamListener).toBeNull();
      expect(mockDreamEngine.dispose).toHaveBeenCalledTimes(1);
      expect(mockSwarmManager.shutdown).toHaveBeenCalledTimes(1);
    });
  });
});
