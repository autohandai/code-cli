/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunStore } from '../../../src/core/agents/AgentRunStore.js';
import {
  deliverAgentTargetMessage,
  listAgentMessageTargets,
  type MessageTargetHost,
} from '../../../src/core/agent/AgentMessageTargets.js';
import {
  handleAgentInkSubmittedInstruction,
  syncCombinedLanes,
  type AgentUIRuntimeHost,
} from '../../../src/core/agent/AgentUIRuntime.js';
import type { Lane } from '../../../src/core/lanes/LaneManager.js';
import {
  SWARM_LANE_PREFIX,
  isSwarmLaneId,
  swarmSnapshotToLanes,
  swarmWorkerNameFromLaneId,
  swarmWorkerToLaneView,
} from '../../../src/core/swarm/SwarmLanesBridge.js';
import { SwarmManager } from '../../../src/core/swarm/SwarmManager.js';
import type { SwarmWorkerExecutor } from '../../../src/core/swarm/SwarmWorkerRunner.js';
import type {
  SwarmMemberSnapshot,
  SwarmModelChoice,
  SwarmSnapshot,
} from '../../../src/core/swarm/types.js';

const MOCK_MODELS: SwarmModelChoice[] = [
  { provider: 'anthropic', model: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' },
  { provider: 'openai', model: 'gpt-5', displayName: 'GPT-5' },
];

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMember(overrides: Partial<SwarmMemberSnapshot> & { name: string }): SwarmMemberSnapshot {
  return {
    addedBy: 'coordinator',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    state: 'waiting',
    workspaceMode: 'share',
    workspacePath: '/tmp/ws',
    runId: `swarm-run-${overrides.name}`,
    turnsCompleted: 1,
    tokensUsed: 1200,
    costUsd: 0.01,
    pendingMentions: 0,
    liveEvents: [],
    createdAt: '2026-12-16T10:00:00.000Z',
    updatedAt: '2026-12-16T10:01:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    active: true,
    id: 'swarm-test-1',
    title: 'Test Swarm',
    coordinatorProvider: 'anthropic',
    coordinatorModel: 'claude-sonnet-4-5',
    members: [],
    board: [],
    totalTokensUsed: 0,
    totalCostUsd: 0,
    updatedAt: Date.parse('2026-12-16T10:05:00.000Z'),
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on temp dirs.
    }
  }
});

describe('Swarm :alias Message Targets', () => {
  it('lists waiting, working, and stopped swarm workers without duplicating AgentRunStore entries and excludes killed workers', () => {
    const runStore = new AgentRunStore();
    runStore.start({
      id: 'swarm-run-auditor',
      name: 'auditor',
      agentType: 'swarm-worker',
      source: 'subagent',
      task: 'audit code',
    });
    runStore.registerMessage('swarm-run-auditor', () => true);
    runStore.start({
      id: 'swarm-run-dead',
      name: 'dead',
      agentType: 'swarm-worker',
      source: 'subagent',
      task: 'killed worker',
    });
    runStore.start({
      id: 'regular-run-1',
      name: 'explorer',
      agentType: 'explore',
      source: 'subagent',
      task: 'explore repo',
    });
    runStore.registerMessage('regular-run-1', () => true);

    const snapshot = makeSnapshot({
      members: [
        makeMember({ name: 'auditor', state: 'waiting', model: 'gpt-5', runId: 'swarm-run-auditor' }),
        makeMember({ name: 'builder', state: 'working', model: 'claude-sonnet-4-5', runId: 'swarm-run-builder' }),
        makeMember({ name: 'reviewer', state: 'stopped', model: 'gpt-5', runId: 'swarm-run-reviewer' }),
        makeMember({ name: 'dead', state: 'killed', model: 'gpt-5', runId: 'swarm-run-dead' }),
      ],
    });

    const host: MessageTargetHost = {
      agentRunStore: runStore,
      swarmManager: {
        isActive: () => true,
        getSnapshot: () => snapshot,
        post: vi.fn(),
      },
    };

    const targets = listAgentMessageTargets(host);
    const aliases = targets.map((t) => t.alias);

    expect(aliases).toContain('auditor');
    expect(aliases).toContain('builder');
    expect(aliases).toContain('reviewer');
    expect(aliases).toContain('explorer');
    expect(aliases).not.toContain('dead');
    // No duplicate entry for auditor from AgentRunStore.
    expect(targets.filter((t) => t.label === 'auditor')).toHaveLength(1);

    const auditorTarget = targets.find((t) => t.alias === 'auditor')!;
    expect(auditorTarget.kind).toBe('swarm');
    expect(auditorTarget.id).toBe('auditor');
    expect(auditorTarget.detail).toBe('waiting · gpt-5');
    expect(auditorTarget.messageable).toBe(true);

    const builderTarget = targets.find((t) => t.alias === 'builder')!;
    expect(builderTarget.kind).toBe('swarm');
    expect(builderTarget.detail).toBe('working · claude-sonnet-4-5');
    expect(builderTarget.messageable).toBe(true);

    const reviewerTarget = targets.find((t) => t.alias === 'reviewer')!;
    expect(reviewerTarget.kind).toBe('swarm');
    expect(reviewerTarget.detail).toBe('stopped · gpt-5');
    expect(reviewerTarget.messageable).toBe(true);
  });

  it('omits swarm workers when swarm is inactive', () => {
    const host: MessageTargetHost = {
      swarmManager: {
        isActive: () => false,
        getSnapshot: () => makeSnapshot({
          active: false,
          members: [makeMember({ name: 'auditor', state: 'waiting' })],
        }),
        post: vi.fn(),
      },
    };

    expect(listAgentMessageTargets(host)).toEqual([]);
  });

  it('deliverAgentTargetMessage posts @auditor message to SwarmManager and wakes auditor', async () => {
    const workspaceRoot = makeTempDir('autohand-swarm-target-');
    const executedPrompts: string[] = [];
    let wakeResolve!: () => void;
    const woken = new Promise<void>((resolve) => {
      wakeResolve = resolve;
    });

    const executor: SwarmWorkerExecutor = vi.fn(async (input) => {
      const prompt = input.mentions.map((p) => p.body).join('\n');
      executedPrompts.push(prompt);
      if (prompt.includes('check line 10')) {
        wakeResolve();
      }
      return {
        response: 'Checked line 10 — looks good.',
        history: [...input.worker.conversationHistory, { role: 'assistant', content: 'Checked line 10.' }],
        tokensUsed: 50,
        postedToBoard: false,
      };
    });

    const runStore = new AgentRunStore();
    const swarmManager = new SwarmManager({
      workspaceRoot,
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      listModels: ({ all, provider }) =>
        all ? MOCK_MODELS : MOCK_MODELS.filter((m) => m.provider === provider),
      agentRunStore: runStore,
      workerExecutor: executor,
    });

    swarmManager.start({ title: 'Audit Swarm' });
    const addResult = await swarmManager.executeAction({
      action: 'add',
      name: 'auditor',
      brief: 'Initial audit brief',
      model: 'gpt-5',
      workspace: 'share',
    }, 'coordinator');
    expect(addResult.ok).toBe(true);
    await swarmManager.waitForIdle();

    const host: MessageTargetHost = {
      agentRunStore: runStore,
      swarmManager,
    };

    const targets = listAgentMessageTargets(host);
    expect(targets.filter((t) => t.id === 'auditor')).toHaveLength(1);
    expect(targets[0]?.kind).toBe('swarm');

    const delivery = await deliverAgentTargetMessage(host, ':auditor check line 10');
    expect(delivery).not.toBeNull();
    expect(delivery?.ok).toBe(true);
    expect(delivery?.target.kind).toBe('swarm');
    expect(delivery?.target.id).toBe('auditor');
    expect(delivery?.receipt).toBe('Message sent to swarm worker @auditor.');

    await woken;
    expect(executedPrompts.some((p) => p.includes('@auditor check line 10'))).toBe(true);

    const boardPosts = swarmManager.getSnapshot().board;
    expect(boardPosts.some((p) => p.author === 'user' && p.body === '@auditor check line 10')).toBe(true);

    await swarmManager.shutdown();
  });
});

describe('SwarmLanesBridge', () => {
  it('parses swarm lane ids accurately', () => {
    expect(SWARM_LANE_PREFIX).toBe('swarm:');
    expect(isSwarmLaneId('swarm:auditor')).toBe(true);
    expect(isSwarmLaneId('swarm:')).toBe(false);
    expect(isSwarmLaneId('subagent-123')).toBe(false);

    expect(swarmWorkerNameFromLaneId('swarm:auditor')).toBe('auditor');
    expect(swarmWorkerNameFromLaneId('swarm:')).toBeNull();
    expect(swarmWorkerNameFromLaneId('subagent-123')).toBeNull();
  });

  it('swarmSnapshotToLanes returns empty array when snapshot is null, undefined, or inactive', () => {
    expect(swarmSnapshotToLanes(null)).toEqual([]);
    expect(swarmSnapshotToLanes(undefined)).toEqual([]);
    expect(swarmSnapshotToLanes(makeSnapshot({
      active: false,
      members: [makeMember({ name: 'auditor', state: 'working' })],
    }))).toEqual([]);
  });

  it('swarmSnapshotToLanes maps working, waiting, stopped, and killed members to Lane objects', () => {
    const snapshot = makeSnapshot({
      members: [
        makeMember({
          name: 'worker-a',
          state: 'working',
          model: 'claude-sonnet-4-5',
          workspaceMode: 'branch',
          lastActivity: 'Editing src/app.ts',
          tokensUsed: 4200,
          pendingMentions: 2,
          createdAt: '2026-12-16T10:00:00.000Z',
          updatedAt: '2026-12-16T10:02:00.000Z',
        }),
        makeMember({
          name: 'worker-b',
          state: 'waiting',
          model: 'gpt-5',
          workspaceMode: 'share',
          lastActivity: undefined,
          tokensUsed: 800,
          pendingMentions: 0,
          createdAt: '2026-12-16T10:00:00.000Z',
          updatedAt: '2026-12-16T10:01:30.000Z',
        }),
        makeMember({
          name: 'worker-c',
          state: 'killed',
          model: 'gpt-5',
          workspaceMode: 'zit',
          lastActivity: undefined,
          tokensUsed: 100,
          pendingMentions: 0,
          createdAt: '2026-12-16T10:00:00.000Z',
          updatedAt: '2026-12-16T10:00:45.000Z',
        }),
      ],
    });

    const lanes = swarmSnapshotToLanes(snapshot);
    expect(lanes).toHaveLength(3);

    expect(lanes[0]).toEqual({
      id: 'swarm:worker-a',
      name: 'worker-a',
      agentName: 'claude-sonnet-4-5',
      description: 'Editing src/app.ts',
      status: 'running',
      startedAt: Date.parse('2026-12-16T10:00:00.000Z'),
      totalTokens: 4200,
      unread: 2,
    });
    expect(lanes[0]?.finishedAt).toBeUndefined();

    expect(lanes[1]).toEqual({
      id: 'swarm:worker-b',
      name: 'worker-b',
      agentName: 'gpt-5',
      description: 'share · waiting',
      status: 'completed',
      startedAt: Date.parse('2026-12-16T10:00:00.000Z'),
      finishedAt: Date.parse('2026-12-16T10:01:30.000Z'),
      totalTokens: 800,
    });
    expect(lanes[1]?.unread).toBeUndefined();

    expect(lanes[2]).toEqual({
      id: 'swarm:worker-c',
      name: 'worker-c',
      agentName: 'gpt-5',
      description: 'zit · killed',
      status: 'cancelled',
      startedAt: Date.parse('2026-12-16T10:00:00.000Z'),
      finishedAt: Date.parse('2026-12-16T10:00:45.000Z'),
      totalTokens: 100,
    });
  });

  it('swarmWorkerToLaneView merges liveEvents and relevant board posts chronologically', () => {
    const snapshot = makeSnapshot({
      members: [
        makeMember({
          name: 'auditor',
          state: 'working',
          model: 'gpt-5',
          liveEvents: [
            {
              id: 'ev-1',
              timestamp: '2026-12-16T10:00:10.000Z',
              kind: 'thinking',
              text: 'Analyzing auth middleware',
            },
            {
              id: 'ev-2',
              timestamp: '2026-12-16T10:00:20.000Z',
              kind: 'tool',
              text: 'read_file src/auth.ts',
            },
            {
              id: 'ev-3',
              timestamp: '2026-12-16T10:00:30.000Z',
              kind: 'edit',
              text: 'write_file src/auth.ts',
            },
          ],
        }),
      ],
      board: [
        {
          id: 'post-1',
          seq: 1,
          author: 'coordinator',
          mentions: ['auditor'],
          body: '@auditor Review src/auth.ts',
          timestamp: '2026-12-16T10:00:05.000Z',
          kind: 'brief',
        },
        {
          id: 'post-2',
          seq: 2,
          author: 'coordinator',
          mentions: ['other'],
          body: '@other Unrelated task',
          timestamp: '2026-12-16T10:00:15.000Z',
          kind: 'post',
        },
        {
          id: 'post-3',
          seq: 3,
          author: 'user',
          mentions: ['auditor'],
          body: '@auditor check line 10',
          timestamp: '2026-12-16T10:00:25.000Z',
          kind: 'post',
        },
        {
          id: 'post-4',
          seq: 4,
          author: 'coordinator',
          mentions: ['all'],
          body: '@all Sync up soon',
          timestamp: '2026-12-16T10:00:35.000Z',
          kind: 'post',
        },
        {
          id: 'post-5',
          seq: 5,
          author: 'auditor',
          mentions: ['coordinator'],
          body: '@coordinator Found an issue on line 10',
          timestamp: '2026-12-16T10:00:40.000Z',
          kind: 'post',
        },
      ],
    });

    const view = swarmWorkerToLaneView(snapshot, 'auditor');
    expect(view).not.toBeNull();
    expect(view?.lane.id).toBe('swarm:auditor');
    expect(view?.lane.name).toBe('auditor');
    expect(view?.events).toHaveLength(7);

    // Verify chronological order and monotonic seq
    expect(view?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(view?.events.map((e) => e.kind)).toEqual([
      'opened',
      'thinking',
      'tool',
      'to_lane',
      'tool',
      'to_lane',
      'to_main',
    ]);
    // Unrelated post to @other is excluded
    expect(view?.events.some((e) => e.text.includes('Unrelated task'))).toBe(false);
    // Broadcast @all post is included
    expect(view?.events.some((e) => e.text.includes('@all Sync up soon'))).toBe(true);
  });

  it('swarmWorkerToLaneView returns null for inactive swarm or unknown worker', () => {
    expect(swarmWorkerToLaneView(makeSnapshot({ active: false }), 'auditor')).toBeNull();
    expect(swarmWorkerToLaneView(makeSnapshot({ members: [] }), 'missing')).toBeNull();
  });
});

describe('syncCombinedLanes & viewed swarm worker input routing', () => {
  it('merges regular lanes and swarm lanes and clears viewedSwarmWorkerName when swarm stops', () => {
    const regularLane: Lane = {
      id: 'subagent-1',
      name: 'lint',
      agentName: 'code-reviewer',
      description: 'Run linter',
      status: 'running',
      startedAt: Date.parse('2026-12-16T10:00:00.000Z'),
    };
    let currentSnapshot = makeSnapshot({
      active: true,
      members: [makeMember({ name: 'auditor', state: 'working' })],
    });

    const setLanes = vi.fn();
    const setLaneView = vi.fn();
    const host: AgentUIRuntimeHost = {
      viewedSwarmWorkerName: 'auditor',
      laneRuntime: {
        list: () => [regularLane],
        viewing: () => undefined,
      },
      swarmManager: {
        isActive: () => currentSnapshot.active,
        getSnapshot: () => currentSnapshot,
      },
      inkRenderer: {
        setLanes,
        setLaneView,
      },
    };

    syncCombinedLanes(host);
    expect(setLanes).toHaveBeenLastCalledWith([
      regularLane,
      expect.objectContaining({ id: 'swarm:auditor', name: 'auditor', status: 'running' }),
    ]);
    expect(setLaneView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        lane: expect.objectContaining({ id: 'swarm:auditor' }),
      }),
    );

    // Swarm becomes inactive
    currentSnapshot = makeSnapshot({ active: false, members: [] });
    syncCombinedLanes(host);
    expect(setLanes).toHaveBeenLastCalledWith([regularLane]);
    expect(host.viewedSwarmWorkerName).toBeNull();
    expect(setLaneView).toHaveBeenLastCalledWith(null);
  });

  it('routes plain composer input to viewedSwarmWorkerName while preserving :alias and /commands', async () => {
    const post = vi.fn();
    const addNotification = vi.fn();
    const addUserMessage = vi.fn();
    const snapshot = makeSnapshot({
      active: true,
      members: [
        makeMember({ name: 'auditor', state: 'working' }),
        makeMember({ name: 'builder', state: 'waiting' }),
      ],
    });

    const host: AgentUIRuntimeHost = {
      viewedSwarmWorkerName: 'auditor',
      swarmManager: {
        isActive: () => true,
        getSnapshot: () => snapshot,
        post,
      },
      inkRenderer: {
        addNotification,
        addUserMessage,
        addQueuedInstruction: vi.fn(),
      },
    };

    // Plain input goes to viewed swarm worker
    await handleAgentInkSubmittedInstruction(host, 'check line 42');
    expect(post).toHaveBeenCalledWith('user', '@auditor check line 42', 'post');

    // :alias input routes to that specific worker instead
    post.mockClear();
    await handleAgentInkSubmittedInstruction(host, ':builder build the widget');
    expect(post).toHaveBeenCalledWith('user', '@builder build the widget', 'post');
    expect(addNotification).toHaveBeenCalledWith('Message sent to swarm worker @builder.');
  });
});
