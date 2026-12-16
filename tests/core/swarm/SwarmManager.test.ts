/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { AgentRunStore } from '../../../src/core/agents/AgentRunStore.js';
import { SwarmManager, type SwarmWorkspaceProvisionInput } from '../../../src/core/swarm/SwarmManager.js';
import type { SwarmWorkerExecutor, SwarmWorkerTurnInput } from '../../../src/core/swarm/SwarmWorkerRunner.js';
import {
  SWARM_POST_TOOL_DEFINITION,
  SWARM_TOOL_DEFINITION,
  SWARM_TOOL_NAMES,
  syncSwarmTools,
} from '../../../src/core/swarm/swarmTool.js';
import {
  validateSwarmWorkerName,
  type SwarmBoardPost,
  type SwarmModelChoice,
} from '../../../src/core/swarm/types.js';
import type { LLMMessage } from '../../../src/types.js';
import type { SessionWorktreeInfo } from '../../../src/utils/sessionWorktree.js';

const MOCK_MODELS: SwarmModelChoice[] = [
  { provider: 'anthropic', model: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' },
  { provider: 'anthropic', model: 'claude-opus-4-5', displayName: 'Claude Opus 4.5' },
  { provider: 'openai', model: 'gpt-5', displayName: 'GPT-5' },
  { provider: 'autohandai', model: 'moa', displayName: 'Moa' },
];

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeWorktree(input: SwarmWorkspaceProvisionInput): {
  workspacePath: string;
  worktreeInfo: SessionWorktreeInfo;
} {
  const worktreePath = `/tmp/worktrees/${input.mode}-${input.name}`;
  return {
    workspacePath: worktreePath,
    worktreeInfo: {
      repoRoot: input.cwd,
      worktreePath,
      branchName: input.mode === 'branch' ? `swarm/${input.name}-abc123` : `autohand-${input.name}`,
      createdBranch: true,
      baseRef: 'refs/heads/main',
    },
  };
}

describe('validateSwarmWorkerName', () => {
  it('accepts valid lowercase names up to 24 characters', () => {
    expect(validateSwarmWorkerName('a')).toBeNull();
    expect(validateSwarmWorkerName('worker-1')).toBeNull();
    expect(validateSwarmWorkerName('qa_runner_09')).toBeNull();
    expect(validateSwarmWorkerName('a'.repeat(24))).toBeNull();
  });

  it('rejects uppercase, >24 chars, invalid characters, and reserved names', () => {
    expect(validateSwarmWorkerName('')).not.toBeNull();
    expect(validateSwarmWorkerName('Worker')).not.toBeNull();
    expect(validateSwarmWorkerName('-leading-dash')).not.toBeNull();
    expect(validateSwarmWorkerName('a'.repeat(25))).not.toBeNull();
    expect(validateSwarmWorkerName('all')).not.toBeNull();
    expect(validateSwarmWorkerName('coordinator')).not.toBeNull();
    expect(validateSwarmWorkerName('coordinator-1')).not.toBeNull();
  });
});

describe('syncSwarmTools', () => {
  it('registers and unregisters swarm and swarm_post tools', () => {
    const registered = new Map<string, unknown>();
    const registry = {
      register: vi.fn((def) => {
        registered.set(def.name, def);
      }),
      unregister: vi.fn((name) => registered.delete(name)),
    };

    expect(SWARM_TOOL_NAMES).toEqual(['swarm', 'swarm_post']);

    syncSwarmTools(registry, true);
    expect(registered.has(SWARM_TOOL_DEFINITION.name)).toBe(true);
    expect(registered.has(SWARM_POST_TOOL_DEFINITION.name)).toBe(true);

    syncSwarmTools(registry, false);
    expect(registered.size).toBe(0);
  });
});

describe('SwarmManager', () => {
  it('adds single worker, n homogeneous copies, tasks sharded group, and rejects duplicate names', async () => {
    const executed: Array<{ name: string; mentions: string[] }> = [];
    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      executed.push({
        name: input.worker.name,
        mentions: input.mentions.map((m) => m.body),
      });
      return {
        response: `@coordinator done from ${input.worker.name}`,
        history: [...input.worker.conversationHistory, { role: 'assistant', content: 'done' }],
        tokensUsed: 42,
        postedToBoard: false,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      listModels: ({ all, provider }) =>
        all ? MOCK_MODELS : MOCK_MODELS.filter((m) => m.provider === provider),
    });

    manager.start({ title: 'Release Prep' });

    const single = await manager.executeAction({
      action: 'add',
      name: 'scout',
      brief: 'Inspect package.json',
    });
    expect(single.ok).toBe(true);

    const dup = await manager.executeAction({
      action: 'add',
      name: 'scout',
      brief: 'Duplicate should fail',
    });
    expect(dup.ok).toBe(false);

    const copies = await manager.executeAction({
      action: 'add',
      name: 'fuzz',
      n: 2,
      brief: 'Run fuzz target',
    });
    expect(copies.ok).toBe(true);

    const sharded = await manager.executeAction({
      action: 'add',
      name: 'audit',
      brief: 'Security audit',
      tasks: ['Check auth module', 'Check billing module'],
    });
    expect(sharded.ok).toBe(true);

    await manager.waitForIdle();

    const snapshot = manager.getSnapshot();
    const names = snapshot.members.map((m) => m.name);
    expect(names).toEqual(['scout', 'fuzz-1', 'fuzz-2', 'audit-1', 'audit-2']);
    expect(snapshot.members.every((m) => m.state === 'waiting')).toBe(true);
    expect(snapshot.members.every((m) => m.turnsCompleted === 1)).toBe(true);

    const audit1 = executed.find((e) => e.name === 'audit-1');
    const audit2 = executed.find((e) => e.name === 'audit-2');
    expect(audit1?.mentions[0]).toContain('Check auth module');
    expect(audit2?.mentions[0]).toContain('Check billing module');

    // Killed worker names remain reserved and cannot be reused
    const killed = await manager.executeAction({ action: 'kill', name: 'scout' });
    expect(killed.ok).toBe(true);
    const reuseKilled = await manager.executeAction({
      action: 'add',
      name: 'scout',
      brief: 'Reuse killed name',
    });
    expect(reuseKilled.ok).toBe(false);
  });

  it('forks conversation history from coordinator and from another worker', async () => {
    const receivedHistories = new Map<string, LLMMessage[]>();
    const coordinatorHistory: LLMMessage[] = [
      { role: 'user', content: 'Design the swarm protocol' },
      { role: 'assistant', content: 'We will use a shared message board.' },
    ];

    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      receivedHistories.set(input.worker.name, [...input.worker.conversationHistory]);
      return {
        response: `Result from ${input.worker.name}`,
        history: [
          ...input.worker.conversationHistory,
          { role: 'assistant', content: `Memory from ${input.worker.name}` },
        ],
        tokensUsed: 15,
        postedToBoard: false,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      getCoordinatorHistory: () => coordinatorHistory,
    });
    manager.start();

    await manager.executeAction({
      action: 'add',
      name: 'alpha',
      fork: 'coordinator',
      brief: 'Start from coordinator context',
    });
    await manager.waitForIdle();

    expect(receivedHistories.get('alpha')).toEqual(coordinatorHistory);

    await manager.executeAction({
      action: 'add',
      name: 'beta',
      fork: 'alpha',
      brief: 'Continue alpha work',
    });
    await manager.waitForIdle();

    const betaHistory = receivedHistories.get('beta') ?? [];
    expect(betaHistory).toHaveLength(3);
    expect(betaHistory[2]?.content).toBe('Memory from alpha');
  });

  it('provisions inherit/share/branch workspaces and cleans up only isolated worktrees on kill', async () => {
    const provisioned: SwarmWorkspaceProvisionInput[] = [];
    const cleaned: SessionWorktreeInfo[] = [];

    const manager = new SwarmManager({
      workspaceRoot: '/repo/root',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'ok',
        history: input.worker.conversationHistory,
        tokensUsed: 5,
        postedToBoard: true,
      }),
      provisionWorkspace: async (input) => {
        provisioned.push(input);
        return makeFakeWorktree(input);
      },
      cleanupWorkspace: async (info) => {
        cleaned.push(info);
      },
    });
    manager.start();

    await manager.executeAction({ action: 'add', name: 'reader', workspace: 'inherit' });
    await manager.executeAction({ action: 'add', name: 'shared', workspace: 'share' });
    await manager.executeAction({ action: 'add', name: 'branched', workspace: 'branch' });

    expect(provisioned.map((p) => `${p.mode}:${p.name}`)).toEqual([
      'share:shared',
      'branch:branched',
    ]);

    const snapshot = manager.getSnapshot();
    expect(snapshot.members.find((m) => m.name === 'reader')?.workspacePath).toBe('/repo/root');
    expect(snapshot.members.find((m) => m.name === 'shared')?.workspacePath).toBe('/tmp/worktrees/share-shared');
    expect(snapshot.members.find((m) => m.name === 'branched')?.workspacePath).toBe('/tmp/worktrees/branch-branched');

    await manager.executeAction({ action: 'kill', name: 'reader' });
    expect(cleaned).toHaveLength(0);

    await manager.executeAction({ action: 'kill', name: 'shared' });
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0]?.worktreePath).toBe('/tmp/worktrees/share-shared');

    await manager.executeAction({ action: 'kill', name: 'branched' });
    expect(cleaned).toHaveLength(2);
    expect(cleaned[1]?.worktreePath).toBe('/tmp/worktrees/branch-branched');
  });

  it('queues mentions while working, revives stopped workers, and delivers @coordinator/@all notifications', async () => {
    const turn1Gate = createDeferred<void>();
    const turn1Started = createDeferred<void>();
    const seenBatches: string[][] = [];
    const coordinatorNotes: SwarmBoardPost[] = [];

    let callCount = 0;
    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      callCount += 1;
      seenBatches.push(input.mentions.map((m) => m.body));
      if (callCount === 1) {
        turn1Started.resolve();
        await turn1Gate.promise;
        input.postToBoard(input.worker.name, '@coordinator finished batch 1');
        return {
          response: 'ignored duplicate',
          history: [...input.worker.conversationHistory, { role: 'assistant', content: 'turn-1' }],
          tokensUsed: 10,
          postedToBoard: true,
        };
      }
      return {
        response: `@all finished batch ${callCount}`,
        history: [...input.worker.conversationHistory, { role: 'assistant', content: `turn-${callCount}` }],
        tokensUsed: 10,
        postedToBoard: false,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      coordinatorCoalesceMs: 0,
      workerExecutor,
      onCoordinatorNotification: (post) => {
        coordinatorNotes.push(post);
      },
    });
    manager.start();

    await manager.executeAction({ action: 'add', name: 'dev', brief: 'First task' });
    await turn1Started.promise;

    expect(manager.getSnapshot().members[0]?.state).toBe('working');

    // Queue a second mention while dev is working
    manager.post('coordinator', '@dev Second task while busy');
    expect(manager.getSnapshot().members[0]?.pendingMentions).toBe(1);

    // Release turn 1; worker should drain the queued mention automatically
    turn1Gate.resolve();
    await manager.waitForIdle();

    expect(seenBatches).toHaveLength(2);
    expect(seenBatches[0]?.[0]).toContain('First task');
    expect(seenBatches[1]?.[0]).toContain('Second task while busy');
    expect(manager.getSnapshot().members[0]?.state).toBe('waiting');
    expect(manager.getSnapshot().members[0]?.turnsCompleted).toBe(2);

    // Stop worker and revive it with an @mention
    expect(manager.stopWorker('dev')).toBe(true);
    expect(manager.getSnapshot().members[0]?.state).toBe('stopped');

    manager.post('user', '@dev Wake up from stopped');
    await manager.waitForIdle();

    expect(seenBatches).toHaveLength(3);
    expect(manager.getSnapshot().members[0]?.state).toBe('waiting');

    // Both @coordinator (turn 1) and @all (turns 2 and 3) should notify coordinator
    expect(coordinatorNotes).toHaveLength(3);
    expect(coordinatorNotes[0]?.body).toContain('@coordinator finished batch 1');
    expect(coordinatorNotes[1]?.body).toContain('@all finished batch 2');
  });

  it('switches models for single waiting/stopped worker, groups, all, and coordinator while preserving history and rejecting working/killed', async () => {
    const busyGate = createDeferred<void>();
    const busyStarted = createDeferred<void>();
    const seenModelsByTurn: Array<{ name: string; model: string; historyLen: number }> = [];
    const onCoordinatorModelChange = vi.fn();

    const workerExecutor: SwarmWorkerExecutor = async (input) => {
      seenModelsByTurn.push({
        name: input.worker.name,
        model: `${input.worker.provider}/${input.worker.model}`,
        historyLen: input.worker.conversationHistory.length,
      });
      if (input.worker.name === 'busy') {
        busyStarted.resolve();
        await busyGate.promise;
      }
      return {
        response: 'done',
        history: [...input.worker.conversationHistory, { role: 'assistant', content: 'saved-memory' }],
        tokensUsed: 10,
        postedToBoard: true,
      };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      listModels: ({ all, provider }) =>
        all ? MOCK_MODELS : MOCK_MODELS.filter((m) => m.provider === provider),
      onCoordinatorModelChange,
    });
    manager.start();

    // Coordinator model switch via display name
    const coordSwitch = await manager.executeAction({
      action: 'model',
      name: 'coordinator',
      model: 'GPT-5',
    });
    expect(coordSwitch.ok).toBe(true);
    expect(onCoordinatorModelChange).toHaveBeenCalledWith('openai', 'gpt-5');
    expect(manager.getSnapshot().coordinatorProvider).toBe('openai');
    expect(manager.getSnapshot().coordinatorModel).toBe('gpt-5');

    // Add single worker, run one turn to populate history, then switch model
    await manager.executeAction({ action: 'add', name: 'solo', brief: 'Build memory' });
    await manager.waitForIdle();
    expect(manager.stopWorker('solo')).toBe(true);

    const soloSwitch = await manager.executeAction({
      action: 'model',
      name: 'solo',
      model: 'claude-opus-4-5',
    });
    expect(soloSwitch.ok).toBe(true);

    // Wake solo again and verify history was preserved across model switch
    manager.post('coordinator', '@solo Continue with new model');
    await manager.waitForIdle();
    const soloTurns = seenModelsByTurn.filter((t) => t.name === 'solo');
    expect(soloTurns).toHaveLength(2);
    expect(soloTurns[1]?.model).toBe('anthropic/claude-opus-4-5');
    expect(soloTurns[1]?.historyLen).toBe(1);

    // Add a group and switch by base name
    await manager.executeAction({ action: 'add', name: 'batch', n: 2 });
    const groupSwitch = await manager.executeAction({
      action: 'model',
      name: 'batch',
      model: 'moa',
    });
    expect(groupSwitch.ok).toBe(true);
    expect(manager.getSnapshot().members.find((m) => m.name === 'batch-1')?.model).toBe('moa');
    expect(manager.getSnapshot().members.find((m) => m.name === 'batch-2')?.model).toBe('moa');

    // Switch all live workers
    const allSwitch = await manager.executeAction({
      action: 'model',
      name: 'all',
      model: 'claude-sonnet-4-5',
    });
    expect(allSwitch.ok).toBe(true);
    expect(
      manager.getSnapshot().members.every((m) => m.model === 'claude-sonnet-4-5'),
    ).toBe(true);

    // Reject switching a killed worker
    await manager.executeAction({ action: 'kill', name: 'solo' });
    const killedSwitch = await manager.executeAction({
      action: 'model',
      name: 'solo',
      model: 'gpt-5',
    });
    expect(killedSwitch.ok).toBe(false);

    // Reject switching a working worker
    await manager.executeAction({ action: 'add', name: 'busy', brief: 'Stay busy' });
    await busyStarted.promise;
    const busySwitch = await manager.executeAction({
      action: 'model',
      name: 'busy',
      model: 'gpt-5',
    });
    expect(busySwitch.ok).toBe(false);

    busyGate.resolve();
    await manager.waitForIdle();
  });

  it('enforces ownership rules for helpers, killing parent without killing helpers, and coordinator-only title', async () => {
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
      listModels: ({ all, provider }) =>
        all ? MOCK_MODELS : MOCK_MODELS.filter((m) => m.provider === provider),
    });
    manager.start({ title: 'Initial' });

    await manager.executeAction({ action: 'add', name: 'lead-a' }, 'coordinator');
    await manager.executeAction({ action: 'add', name: 'lead-b' }, 'coordinator');

    // lead-a spawns its own helper
    const spawnHelper = await manager.executeAction(
      { action: 'add', name: 'helper-a', model: 'gpt-5' },
      'lead-a',
    );
    expect(spawnHelper.ok).toBe(true);
    expect(manager.getSnapshot().members.find((m) => m.name === 'helper-a')?.addedBy).toBe('lead-a');

    // lead-b cannot switch or kill helper-a or lead-a
    expect(
      (await manager.executeAction({ action: 'model', name: 'helper-a', model: 'moa' }, 'lead-b')).ok,
    ).toBe(false);
    expect(
      (await manager.executeAction({ action: 'kill', name: 'helper-a' }, 'lead-b')).ok,
    ).toBe(false);

    // lead-a can switch its own helper and itself
    expect(
      (await manager.executeAction({ action: 'model', name: 'helper-a', model: 'moa' }, 'lead-a')).ok,
    ).toBe(true);
    expect(
      (await manager.executeAction({ action: 'model', model: 'gpt-5' }, 'lead-a')).ok,
    ).toBe(true);
    expect(manager.getSnapshot().members.find((m) => m.name === 'lead-a')?.model).toBe('gpt-5');

    // Workers cannot set title
    expect(
      (await manager.executeAction({ action: 'title', title: 'Hijacked' }, 'lead-a')).ok,
    ).toBe(false);
    expect(manager.getSnapshot().title).toBe('Initial');

    // Coordinator can set title
    expect(
      (await manager.executeAction({ action: 'title', title: 'Official' }, 'coordinator')).ok,
    ).toBe(true);
    expect(manager.getSnapshot().title).toBe('Official');

    // Killing lead-a does NOT kill helper-a
    const killParent = await manager.executeAction({ action: 'kill', name: 'lead-a' }, 'coordinator');
    expect(killParent.ok).toBe(true);
    expect(manager.getSnapshot().members.find((m) => m.name === 'lead-a')?.state).toBe('killed');
    expect(manager.getSnapshot().members.find((m) => m.name === 'helper-a')?.state).toBe('waiting');
  });

  it('aborts active workers, cleans up all isolated worktrees, updates AgentRunStore, and clears listeners on shutdown', async () => {
    const runStarted = createDeferred<void>();
    const abortObserved = createDeferred<void>();
    const cleanedWorktrees: SessionWorktreeInfo[] = [];
    const agentRunStore = new AgentRunStore();
    const snapshots: boolean[] = [];

    const workerExecutor: SwarmWorkerExecutor = async (input: SwarmWorkerTurnInput) => {
      runStarted.resolve();
      await new Promise<void>((_, reject) => {
        if (input.signal.aborted) {
          abortObserved.resolve();
          reject(new Error('Aborted'));
          return;
        }
        input.signal.addEventListener(
          'abort',
          () => {
            abortObserved.resolve();
            reject(new Error('Aborted'));
          },
          { once: true },
        );
      });
      return { response: '', history: [], tokensUsed: 0, postedToBoard: true };
    };

    const manager = new SwarmManager({
      workspaceRoot: '/repo',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor,
      agentRunStore,
      provisionWorkspace: async (input) => makeFakeWorktree(input),
      cleanupWorkspace: async (info) => {
        cleanedWorktrees.push(info);
      },
    });

    manager.subscribe((snap) => {
      snapshots.push(snap.active);
    });

    manager.start({ title: 'Cleanup Test' });
    await manager.executeAction({
      action: 'add',
      name: 'runner',
      workspace: 'branch',
      brief: 'Long running job',
    });
    await manager.executeAction({
      action: 'add',
      name: 'reader',
      workspace: 'inherit',
    });

    await runStarted.promise;
    expect(agentRunStore.getSnapshot().runs).toHaveLength(2);

    await manager.shutdown();
    await abortObserved.promise;

    expect(manager.isActive()).toBe(false);
    expect(cleanedWorktrees).toHaveLength(1);
    expect(cleanedWorktrees[0]?.worktreePath).toBe('/tmp/worktrees/branch-runner');
    expect(snapshots[snapshots.length - 1]).toBe(false);

    const finalRuns = agentRunStore.getSnapshot().runs;
    expect(finalRuns.every((run) => run.status === 'cancelled')).toBe(true);
  });

  it('supports status, models (curated vs all), and setPlan', async () => {
    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'ok',
        history: input.worker.conversationHistory,
        tokensUsed: 1,
        postedToBoard: true,
      }),
      listModels: ({ all, provider }) =>
        all ? MOCK_MODELS : MOCK_MODELS.filter((m) => m.provider === provider),
    });
    manager.start({ title: 'Plan Test' });

    const defaultModels = await manager.executeAction({ action: 'models' });
    expect(defaultModels.ok).toBe(true);
    expect((defaultModels.data?.models as SwarmModelChoice[]).length).toBe(2);

    const allModels = await manager.executeAction({ action: 'models', all: true });
    expect(allModels.ok).toBe(true);
    expect((allModels.data?.models as SwarmModelChoice[]).length).toBe(4);

    manager.setPlan({
      goal: { title: 'Ship Swarm', line: 'Implement /swarm core runtime' },
      tasks: { t1: 'SwarmManager', t2: 'Tests' },
      threads: [{ id: 'core', title: 'Core', goal: 'Build runtime', tasks: ['t1', 't2'] }],
    });
    expect(manager.getSnapshot().plan?.goal.title).toBe('Ship Swarm');

    const status = await manager.executeAction({ action: 'status' });
    expect(status.ok).toBe(true);
    expect(status.summary).toContain('Plan Test');
    expect(status.summary).toContain('0 member(s)');
  });
});
