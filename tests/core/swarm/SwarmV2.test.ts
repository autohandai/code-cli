/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SwarmManager,
  isQuotaOrRateLimitError,
} from '../../../src/core/swarm/SwarmManager.js';
import { SwarmStore } from '../../../src/core/swarm/SwarmStore.js';
import {
  MAX_SWARM_DIFF_CHARS,
  diffSwarmWorker,
} from '../../../src/core/swarm/SwarmWorktreeLanding.js';
import {
  buildSwarmWorkerSystemPrompt,
  mapSubAgentProgressToWorkerEvent,
  type SwarmWorkerExecutor,
} from '../../../src/core/swarm/SwarmWorkerRunner.js';
import { SWARM_TOOL_DEFINITION } from '../../../src/core/swarm/swarmTool.js';
import {
  MAX_SWARM_WORKER_EVENTS,
  type SwarmBoardPost,
  type SwarmModelChoice,
  type SwarmPlan,
  type SwarmSnapshot,
} from '../../../src/core/swarm/types.js';
import type { LLMMessage } from '../../../src/types.js';
import type { SessionWorktreeInfo } from '../../../src/utils/sessionWorktree.js';
import type { SessionZitInfo } from '../../../src/utils/sessionZit.js';

const MOCK_MODELS: SwarmModelChoice[] = [
  { provider: 'anthropic', model: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' },
  { provider: 'anthropic', model: 'claude-opus-4-5', displayName: 'Claude Opus 4.5' },
  { provider: 'openai', model: 'gpt-5', displayName: 'GPT-5' },
  { provider: 'openai', model: 'gpt-4o-mini', displayName: 'GPT-4o Mini' },
];

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGitSync(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function createTempGitRepoWithWorktree(branchName: string): {
  repoRoot: string;
  worktreePath: string;
  worktreeInfo: SessionWorktreeInfo;
} {
  const baseDir = makeTempDir('autohand-swarm-git-');
  const repoRoot = path.join(baseDir, 'repo');
  const worktreePath = path.join(baseDir, 'wt-worker');

  runGitSync(baseDir, ['init', repoRoot]);
  runGitSync(repoRoot, ['config', 'user.name', 'Test User']);
  runGitSync(repoRoot, ['config', 'user.email', 'test@example.com']);
  writeFileSync(path.join(repoRoot, 'app.txt'), 'line 1\nline 2\n', 'utf8');
  runGitSync(repoRoot, ['add', '.']);
  runGitSync(repoRoot, ['commit', '-m', 'initial commit']);

  const baseRef = runGitSync(repoRoot, ['rev-parse', 'HEAD']);
  runGitSync(repoRoot, ['worktree', 'add', '-b', branchName, worktreePath]);

  return {
    repoRoot,
    worktreePath,
    worktreeInfo: {
      repoRoot,
      worktreePath,
      branchName,
      createdBranch: true,
      baseRef,
    },
  };
}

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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on temp dirs.
    }
  }
});

describe('Swarm v2: Persistence & Restart Revival', () => {
  it('persists roster, board, plan, and worker history and revives non-killed workers as stopped', async () => {
    const sessionDir = makeTempDir('autohand-swarm-session-');
    const workerWorkspace = makeTempDir('autohand-swarm-ws-');
    const seenOnRevive: Array<{ history: LLMMessage[]; workspacePath: string }> = [];

    const executor: SwarmWorkerExecutor = async (input) => {
      if (input.worker.turnsCompleted >= 1) {
        seenOnRevive.push({
          history: [...input.worker.conversationHistory],
          workspacePath: input.worker.workspacePath,
        });
      }
      return {
        response: `@coordinator turn ${input.worker.turnsCompleted + 1} done`,
        history: [
          ...input.worker.conversationHistory,
          { role: 'user', content: input.mentions[0]?.body ?? '' },
          { role: 'assistant', content: `memory-${input.worker.turnsCompleted + 1}` },
        ],
        tokensUsed: 120,
        postedToBoard: false,
      };
    };

    const manager1 = new SwarmManager({
      workspaceRoot: '/repo/root',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: executor,
      sessionDir,
      budget: { maxTokens: 10_000 },
      provisionWorkspace: async (input) => ({
        workspacePath: workerWorkspace,
        worktreeInfo: {
          repoRoot: input.cwd,
          worktreePath: workerWorkspace,
          branchName: `swarm/${input.name}`,
          createdBranch: true,
          baseRef: 'HEAD',
        },
      }),
      cleanupWorkspace: async () => undefined,
    });

    manager1.start({ title: 'Persistent Swarm' });
    const plan: SwarmPlan = {
      goal: { title: 'Ship v2', line: 'Add persistence and landing' },
      tasks: { t1: 'Persist store', t2: 'Revive workers' },
      threads: [{ id: 'core', title: 'Core', goal: 'Build store', tasks: ['t1', 't2'] }],
    };
    await manager1.executeAction({ action: 'plan', plan });
    await manager1.executeAction({
      action: 'add',
      name: 'coder',
      workspace: 'branch',
      brief: 'Implement feature',
    });
    await manager1.executeAction({ action: 'add', name: 'temp' });
    await manager1.executeAction({ action: 'kill', name: 'temp' });
    await manager1.waitForIdle();

    const swarmDir = path.join(sessionDir, 'swarm');
    expect(existsSync(path.join(swarmDir, 'roster.json'))).toBe(true);
    expect(existsSync(path.join(swarmDir, 'board.jsonl'))).toBe(true);
    expect(existsSync(path.join(swarmDir, 'plan.json'))).toBe(true);
    expect(existsSync(path.join(swarmDir, 'workers', 'coder.history.json'))).toBe(true);

    // Restore into a fresh SwarmManager instance (simulating CLI restart)
    const manager2 = new SwarmManager({
      workspaceRoot: '/repo/root',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: executor,
      sessionDir,
    });

    const restored = await manager2.restore();
    expect(restored).toBe(true);

    const snap = manager2.getSnapshot();
    expect(snap.active).toBe(true);
    expect(snap.title).toBe('Persistent Swarm');
    expect(snap.plan?.goal.title).toBe('Ship v2');
    expect(snap.budget?.maxTokens).toBe(10_000);
    expect(snap.board.length).toBeGreaterThan(0);

    const coder = snap.members.find((m) => m.name === 'coder');
    const temp = snap.members.find((m) => m.name === 'temp');
    expect(coder?.state).toBe('stopped');
    expect(coder?.workspacePath).toBe(workerWorkspace);
    expect(coder?.turnsCompleted).toBe(1);
    expect(temp?.state).toBe('killed');

    // Mentioning @coder revives it with its exact conversation memory & workspace
    manager2.post('coordinator', '@coder Continue after restart');
    await manager2.waitForIdle();

    expect(seenOnRevive).toHaveLength(1);
    expect(seenOnRevive[0]?.workspacePath).toBe(workerWorkspace);
    expect(seenOnRevive[0]?.history).toHaveLength(2);
    expect(seenOnRevive[0]?.history[1]?.content).toBe('memory-1');
  });

  it('clears missing workspace metadata on restore and tolerates corrupted trailing board line', async () => {
    const sessionDir = makeTempDir('autohand-swarm-corrupt-');
    const missingWs = path.join(sessionDir, 'deleted-worktree');
    const store = new SwarmStore(sessionDir);

    await store.saveRoster({
      id: 'swarm-1',
      title: 'Recovered',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      boardSeq: 2,
      members: [
        {
          name: 'alpha',
          addedBy: 'coordinator',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          state: 'working',
          workspaceMode: 'branch',
          workspacePath: missingWs,
          worktreeInfo: {
            repoRoot: '/repo',
            worktreePath: missingWs,
            branchName: 'swarm/alpha',
            createdBranch: true,
            baseRef: 'HEAD',
          },
          runId: 'run-1',
          turnsCompleted: 1,
          tokensUsed: 50,
          costUsd: 0.001,
          lastProgressAt: 1000,
          liveEvents: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    await store.appendBoardPost({
      id: 'post-1',
      seq: 1,
      author: 'coordinator',
      mentions: ['alpha'],
      body: '@alpha hello',
      timestamp: '2026-01-01T00:00:00.000Z',
      kind: 'post',
    });
    // Append corrupted truncated JSON line
    const boardPath = path.join(store.getDirectory(), 'board.jsonl');
    writeFileSync(boardPath, `${readFileSync(boardPath, 'utf8')}{"broken":`, 'utf8');

    const restored = await store.restore('/fallback/repo');
    expect(restored).not.toBeNull();
    expect(restored?.board).toHaveLength(1);
    expect(restored?.members[0]?.state).toBe('stopped');
    expect(restored?.members[0]?.workspacePath).toBe('/fallback/repo');
    expect(restored?.members[0]?.worktreeInfo).toBeUndefined();
  });
});

describe('Swarm v2: Zit / --zit Workspace Support', () => {
  it('provisions explicit zit and --zit preferZit workspaces, injects Zit prompt instructions, and disposes safely on kill', async () => {
    const provisionedZit: Array<{ name: string; intent: string }> = [];
    const finishedZit: Array<{ workspaceId: string; summary?: string }> = [];
    let shouldThrowOnFinish = false;

    const manager = new SwarmManager({
      workspaceRoot: '/repo/root',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      preferZit: true,
      workerExecutor: async (input) => ({
        response: 'ok',
        history: input.worker.conversationHistory,
        tokensUsed: 10,
        postedToBoard: true,
      }),
      provisionZitWorkspace: async (input): Promise<SessionZitInfo> => {
        provisionedZit.push({ name: input.name, intent: input.intent });
        return {
          repoRoot: input.cwd,
          workspacePath: `/tmp/zit/${input.name}`,
          workspaceId: `zit-ws-${input.name}`,
          zitBin: 'zit',
          zitCommand: 'zit',
          initialized: false,
        };
      },
      finishZitWorkspace: async (info, summary) => {
        finishedZit.push({ workspaceId: info.workspaceId, summary });
        if (shouldThrowOnFinish) {
          throw new Error('zit already disposed');
        }
        return { changeId: `chg-${info.workspaceId}`, writes: [] };
      },
    });

    manager.start({ title: 'Zit Swarm' });
    expect(manager.getSnapshot().defaultZit).toBe(true);

    // Explicit zit
    await manager.executeAction({ action: 'add', name: 'z1', workspace: 'zit', brief: 'Edit auth' });
    // share/branch routed to zit when preferZit=true
    await manager.executeAction({ action: 'add', name: 'z2', workspace: 'branch', brief: 'Edit api' });
    // inherit stays inherit
    await manager.executeAction({ action: 'add', name: 'reader', workspace: 'inherit' });
    await manager.waitForIdle();

    expect(provisionedZit.map((p) => p.name)).toEqual(['z1', 'z2']);

    const snap = manager.getSnapshot();
    const z1 = snap.members.find((m) => m.name === 'z1');
    const z2 = snap.members.find((m) => m.name === 'z2');
    const reader = snap.members.find((m) => m.name === 'reader');
    expect(z1?.workspaceMode).toBe('zit');
    expect(z1?.zitWorkspaceId).toBe('zit-ws-z1');
    expect(z2?.workspaceMode).toBe('zit');
    expect(z2?.zitWorkspaceId).toBe('zit-ws-z2');
    expect(reader?.workspaceMode).toBe('inherit');
    expect(reader?.zitWorkspaceId).toBeUndefined();

    // Verify system prompt includes Zit instructions when zitInfo is present
    const promptWithZit = buildSwarmWorkerSystemPrompt('Base prompt', {
      swarmTitle: 'Zit Swarm',
      worker: {
        name: 'z1',
        addedBy: 'coordinator',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        state: 'waiting',
        workspaceMode: 'zit',
        workspacePath: '/tmp/zit/z1',
        zitInfo: {
          repoRoot: '/repo/root',
          workspacePath: '/tmp/zit/z1',
          workspaceId: 'zit-ws-z1',
          zitBin: 'zit',
          zitCommand: 'zit',
          initialized: false,
        },
        runId: 'r1',
        conversationHistory: [],
        pendingMentions: [],
        activeAbortController: null,
        turnsCompleted: 0,
        tokensUsed: 0,
        costUsd: 0,
        lastProgressAt: 0,
        liveEvents: [],
        createdAt: '',
        updatedAt: '',
      },
    });
    expect(promptWithZit).toContain('## Zit workspace');
    expect(promptWithZit).toContain('zit-ws-z1');

    // Kill disposes Zit workspace and swallows errors safely
    shouldThrowOnFinish = true;
    const killRes = await manager.executeAction({ action: 'kill', name: 'z1' });
    expect(killRes.ok).toBe(true);
    expect(finishedZit).toEqual([{ workspaceId: 'zit-ws-z1', summary: 'Swarm worker killed' }]);

    await manager.shutdown();
    expect(finishedZit.map((f) => f.workspaceId)).toEqual(['zit-ws-z1', 'zit-ws-z2']);
  });
});

describe('Swarm v2: diffWorker & mergeWorker (Worktree + Conflicts + Zit)', () => {
  it('rejects inherit workspaces, diffs modified + untracked files with bounded output, and merges worktree with test gate', async () => {
    const { repoRoot, worktreePath, worktreeInfo } = createTempGitRepoWithWorktree('swarm/dev-1');
    const cleanedWorktrees: SessionWorktreeInfo[] = [];

    const manager = new SwarmManager({
      workspaceRoot: repoRoot,
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'done',
        history: input.worker.conversationHistory,
        tokensUsed: 10,
        postedToBoard: true,
      }),
      provisionWorkspace: async () => ({
        workspacePath: worktreePath,
        worktreeInfo,
      }),
      cleanupWorkspace: async (info) => {
        cleanedWorktrees.push(info);
      },
    });

    manager.start({ title: 'Landing Test' });
    await manager.executeAction({ action: 'add', name: 'reader', workspace: 'inherit' });
    await manager.executeAction({ action: 'add', name: 'dev', workspace: 'branch' });

    await expect(manager.diffWorker('reader')).rejects.toThrow(/inherit/i);

    // Edit tracked file with large content (>8,000 chars) + create untracked file
    const largeBody = `${'x'.repeat(9_500)}\n`;
    writeFileSync(path.join(worktreePath, 'app.txt'), `line 1\nline 2\n${largeBody}`, 'utf8');
    writeFileSync(path.join(worktreePath, 'new-file.txt'), 'brand new\n', 'utf8');

    const diffs = await manager.diffWorker();
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.worker).toBe('dev');
    expect(diffs[0]?.hasChanges).toBe(true);
    expect(diffs[0]?.stat).toContain('app.txt');
    expect(diffs[0]?.stat).toContain('new-file.txt');
    expect(diffs[0]!.diff.length).toBeLessThanOrEqual(MAX_SWARM_DIFF_CHARS);

    // Failing test command aborts merge
    const failedMerge = await manager.mergeWorker('dev', {
      testCommand: 'npm test',
      runTest: async () => ({ ok: false, output: '1 test failed' }),
    });
    expect(failedMerge.ok).toBe(false);
    expect(failedMerge.merged).toBe(false);
    expect(failedMerge.testOutput).toBe('1 test failed');
    expect(manager.getSnapshot().members.find((m) => m.name === 'dev')?.state).toBe('waiting');

    // Passing test command commits & merges into repoRoot and kills worker
    const okMerge = await manager.mergeWorker('dev', {
      testCommand: 'npm test',
      runTest: async () => ({ ok: true, output: 'all tests passed' }),
    });
    expect(okMerge.ok).toBe(true);
    expect(okMerge.merged).toBe(true);
    expect(okMerge.backend).toBe('worktree');
    expect(okMerge.testOutput).toBe('all tests passed');
    expect(existsSync(path.join(repoRoot, 'new-file.txt'))).toBe(true);
    expect(manager.getSnapshot().members.find((m) => m.name === 'dev')?.state).toBe('killed');
    expect(cleanedWorktrees).toHaveLength(1);
  });

  it('aborts cleanly on worktree merge conflict and posts conflict alert mentioning @worker and @coordinator', async () => {
    const { repoRoot, worktreePath, worktreeInfo } = createTempGitRepoWithWorktree('swarm/conflict-1');
    const coordinatorAlerts: SwarmBoardPost[] = [];

    const manager = new SwarmManager({
      workspaceRoot: repoRoot,
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'done',
        history: input.worker.conversationHistory,
        tokensUsed: 10,
        postedToBoard: true,
      }),
      provisionWorkspace: async () => ({
        workspacePath: worktreePath,
        worktreeInfo,
      }),
      cleanupWorkspace: async () => undefined,
      onCoordinatorNotification: (post) => coordinatorAlerts.push(post),
    });

    manager.start({ title: 'Conflict Test' });
    await manager.executeAction({ action: 'add', name: 'fixer', workspace: 'branch' });

    // Conflicting edits on both main repo and worker worktree
    writeFileSync(path.join(repoRoot, 'app.txt'), 'main repo edit\nline 2\n', 'utf8');
    runGitSync(repoRoot, ['add', 'app.txt']);
    runGitSync(repoRoot, ['commit', '-m', 'main conflicting edit']);

    writeFileSync(path.join(worktreePath, 'app.txt'), 'worker edit\nline 2\n', 'utf8');

    const mergeRes = await manager.mergeWorker('fixer');
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.merged).toBe(false);
    expect(mergeRes.backend).toBe('worktree');
    expect(mergeRes.conflicts).toContain('app.txt');

    // Repo must have cleanly aborted merge (no MERGE_HEAD)
    expect(existsSync(path.join(repoRoot, '.git', 'MERGE_HEAD'))).toBe(false);

    // Public conflict post on board mentions @fixer and @coordinator
    const conflictPost = manager
      .getSnapshot()
      .board.find((p) => p.body.includes('Merge conflict') && p.body.includes('app.txt'));
    expect(conflictPost).toBeDefined();
    expect(conflictPost?.mentions).toContain('fixer');
    expect(conflictPost?.mentions).toContain('coordinator');
    expect(coordinatorAlerts.some((p) => p.id === conflictPost?.id)).toBe(true);
  });

  it('merges zit worker via finishZitWorkspace and avoids double-disposal on kill', async () => {
    const finishCalls: string[] = [];

    const manager = new SwarmManager({
      workspaceRoot: '/repo',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => ({
        response: 'done',
        history: input.worker.conversationHistory,
        tokensUsed: 10,
        postedToBoard: true,
      }),
      provisionZitWorkspace: async (input): Promise<SessionZitInfo> => ({
        repoRoot: input.cwd,
        workspacePath: `/tmp/zit/${input.name}`,
        workspaceId: `zit-${input.name}`,
        zitBin: 'zit',
        zitCommand: 'zit',
        initialized: false,
      }),
      finishZitWorkspace: async (info) => {
        finishCalls.push(info.workspaceId);
        return { changeId: 'chg-999', writes: ['src/app.ts'] };
      },
    });

    manager.start({ title: 'Zit Land' });
    await manager.executeAction({ action: 'add', name: 'zdev', workspace: 'zit' });

    const res = await manager.mergeWorker('zdev', {
      testCommand: 'bun test',
      runTest: async () => ({ ok: true, output: 'ok' }),
    });
    expect(res.ok).toBe(true);
    expect(res.merged).toBe(true);
    expect(res.backend).toBe('zit');
    expect(res.changeId).toBe('chg-999');
    expect(manager.getSnapshot().members.find((m) => m.name === 'zdev')?.state).toBe('killed');
    // Called once for landing, NOT a second time during kill
    expect(finishCalls).toEqual(['zit-zdev']);
  });

  it('diffSwarmWorker directly rejects inherit mode', async () => {
    await expect(
      diffSwarmWorker({
        name: 'w1',
        workspaceMode: 'inherit',
        workspacePath: '/repo',
      }),
    ).rejects.toThrow(/inherit/i);
  });
});

describe('Swarm v2: action: plan & Live Streaming Worker Events', () => {
  it('supports coordinator-only action: plan and updates schema definition', async () => {
    const sessionDir = makeTempDir('autohand-swarm-plan-');
    const snapshots: SwarmSnapshot[] = [];

    const props = SWARM_TOOL_DEFINITION.parameters.properties as Record<string, { enum?: string[] }>;
    expect(props.action?.enum).toContain('plan');
    expect(props.workspace?.enum).toContain('zit');
    expect(props.plan).toBeDefined();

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
      sessionDir,
    });
    manager.subscribe((s) => snapshots.push(s));
    manager.start({ title: 'Plan Action' });
    await manager.executeAction({ action: 'add', name: 'w1' });

    const plan: SwarmPlan = {
      goal: { title: 'Refactor Auth', line: 'Migrate JWT validation' },
      tasks: { t1: 'Audit tokens', t2: 'Update middleware' },
      threads: [{ id: 'auth', title: 'Auth', goal: 'Harden auth', tasks: ['t1', 't2'] }],
    };

    // Worker cannot set plan
    const denied = await manager.executeAction({ action: 'plan', plan }, 'w1');
    expect(denied.ok).toBe(false);
    expect(denied.summary).toContain('Permission denied');

    // Coordinator can set plan
    const ok = await manager.executeAction({ action: 'plan', plan }, 'coordinator');
    expect(ok.ok).toBe(true);
    expect(manager.getSnapshot().plan?.goal.title).toBe('Refactor Auth');
    expect(snapshots[snapshots.length - 1]?.plan?.goal.title).toBe('Refactor Auth');
    expect(existsSync(path.join(sessionDir, 'swarm', 'plan.json'))).toBe(true);
  });

  it('streams live worker events bounded to MAX_SWARM_WORKER_EVENTS and maps SubAgentProgress', async () => {
    const editEv = mapSubAgentProgressToWorkerEvent({ status: 'tool', tool: 'write_file' });
    expect(editEv.kind).toBe('edit');
    expect(editEv.text).toContain('write_file');

    const toolEv = mapSubAgentProgressToWorkerEvent({ status: 'tool', tool: 'run_command' });
    expect(toolEv.kind).toBe('tool');

    const thinkEv = mapSubAgentProgressToWorkerEvent({ status: 'thinking', text: 'analyzing' });
    expect(thinkEv.kind).toBe('thinking');

    const liveSnapshots: number[] = [];
    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      workerExecutor: async (input) => {
        for (let i = 0; i < MAX_SWARM_WORKER_EVENTS + 10; i += 1) {
          input.onWorkerEvent?.({
            id: `ev-${i}`,
            timestamp: new Date().toISOString(),
            kind: i % 2 === 0 ? 'tool' : 'edit',
            text: `step-${i}`,
          });
        }
        return {
          response: 'done',
          history: input.worker.conversationHistory,
          tokensUsed: 10,
          postedToBoard: true,
        };
      },
    });

    manager.subscribe((snap) => {
      const m = snap.members.find((x) => x.name === 'streamer');
      if (m) liveSnapshots.push(m.liveEvents.length);
    });

    manager.start();
    await manager.executeAction({ action: 'add', name: 'streamer', brief: 'Stream events' });
    await manager.waitForIdle();

    const member = manager.getSnapshot().members.find((m) => m.name === 'streamer');
    expect(member?.liveEvents).toHaveLength(MAX_SWARM_WORKER_EVENTS);
    expect(member?.liveEvents[0]?.text).toBe('step-10');
    expect(member?.liveEvents[MAX_SWARM_WORKER_EVENTS - 1]?.text).toBe(
      `step-${MAX_SWARM_WORKER_EVENTS + 9}`,
    );
    expect(liveSnapshots.some((count) => count > 0)).toBe(true);
  });
});

describe('Swarm v2: Zero-LLM Stall Watchdog & Timer Lifecycle', () => {
  it('nudges on worker stall (deduplicated), detects silent deadlock, and leaves zero timers after shutdown', async () => {
    vi.useFakeTimers();
    let currentTime = 1_000_000;
    const workerGate = createDeferred<void>();
    const workerStarted = createDeferred<void>();

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      now: () => currentTime,
      watchdog: {
        enabled: true,
        stallTimeoutMs: 5_000,
        deadlockTimeoutMs: 10_000,
        checkIntervalMs: 1_000,
      },
      workerExecutor: async (input) => {
        workerStarted.resolve();
        await workerGate.promise;
        return {
          response: 'finished',
          history: input.worker.conversationHistory,
          tokensUsed: 10,
          postedToBoard: true,
        };
      },
    });

    const baselineTimers = vi.getTimerCount();
    manager.start({ title: 'Watchdog Test' });
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    await manager.executeAction({ action: 'add', name: 'slow', brief: 'Long task' });
    await workerStarted.promise;

    // Advance past stall timeout; should nudge ONCE even across multiple checks
    currentTime += 6_000;
    vi.advanceTimersByTime(1_000);
    vi.advanceTimersByTime(1_000);

    const stallNudges1 = manager
      .getSnapshot()
      .board.filter((p) => p.kind === 'system' && p.body.includes('no progress'));
    expect(stallNudges1).toHaveLength(1);
    expect(stallNudges1[0]?.mentions).toContain('slow');
    expect(stallNudges1[0]?.mentions).toContain('coordinator');

    // Progress resets stall episode; stalling again should nudge a second time
    manager.recordWorkerEvent('slow', { kind: 'tool', text: 'running grep' });
    currentTime += 6_000;
    vi.advanceTimersByTime(1_000);

    const stallNudges2 = manager
      .getSnapshot()
      .board.filter((p) => p.kind === 'system' && p.body.includes('no progress'));
    expect(stallNudges2).toHaveLength(2);

    // Finish worker so swarm enters silent deadlock state (waiting with prior board activity)
    workerGate.resolve();
    await manager.waitForIdle();

    currentTime += 12_000;
    vi.advanceTimersByTime(1_000);
    vi.advanceTimersByTime(1_000);

    const deadlockNudges = manager
      .getSnapshot()
      .board.filter((p) => p.kind === 'system' && p.body.includes('deadlock'));
    expect(deadlockNudges).toHaveLength(1);
    expect(deadlockNudges[0]?.mentions).toContain('coordinator');

    await manager.shutdown();
    expect(vi.getTimerCount()).toBe(baselineTimers);
  });
});

describe('Swarm v2: Quota / 429 Auto-Fallback', () => {
  it('identifies quota/rate-limit errors accurately', () => {
    expect(isQuotaOrRateLimitError(new Error('HTTP 429 Too Many Requests'))).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('Rate limit exceeded'))).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('RESOURCE_EXHAUSTED: quota'))).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('Provider overloaded'))).toBe(true);
    expect(isQuotaOrRateLimitError({ status: 429, message: 'busy' })).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('Syntax error in file'))).toBe(false);
    expect(isQuotaOrRateLimitError(null)).toBe(false);
  });

  it('auto-switches to fallbackModel on 429, preserves conversationHistory, and retries once', async () => {
    const attempts: Array<{ model: string; historyLen: number }> = [];
    let failFirst = true;

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-opus-4-5',
      fallbackModel: { provider: 'openai', model: 'gpt-4o-mini' },
      listModels: () => MOCK_MODELS,
      workerExecutor: async (input) => {
        attempts.push({
          model: `${input.worker.provider}/${input.worker.model}`,
          historyLen: input.worker.conversationHistory.length,
        });
        if (input.worker.turnsCompleted === 1 && failFirst) {
          failFirst = false;
          throw new Error('429 Too Many Requests: rate limit reached');
        }
        return {
          response: `ok-${attempts.length}`,
          history: [
            ...input.worker.conversationHistory,
            { role: 'assistant', content: `saved-${attempts.length}` },
          ],
          tokensUsed: 25,
          postedToBoard: true,
        };
      },
    });

    manager.start();
    // Turn 1 builds conversation history
    await manager.executeAction({ action: 'add', name: 'w1', brief: 'Turn 1' });
    await manager.waitForIdle();

    // Turn 2 hits 429 on first attempt, auto-switches to fallbackModel, retries once with history intact
    manager.post('coordinator', '@w1 Turn 2');
    await manager.waitForIdle();

    expect(attempts).toEqual([
      { model: 'anthropic/claude-opus-4-5', historyLen: 0 },
      { model: 'anthropic/claude-opus-4-5', historyLen: 1 },
      { model: 'openai/gpt-4o-mini', historyLen: 1 },
    ]);

    const member = manager.getSnapshot().members.find((m) => m.name === 'w1');
    expect(member?.provider).toBe('openai');
    expect(member?.model).toBe('gpt-4o-mini');
    expect(member?.turnsCompleted).toBe(2);

    const notice = manager
      .getSnapshot()
      .board.find((p) => p.kind === 'system' && p.body.includes('auto-switched'));
    expect(notice).toBeDefined();
  });
});

describe('Swarm v2: Token & Cost Budgets', () => {
  it('tracks token/cost usage, enforces per-worker and swarm-wide budgets, alerts @coordinator, and resumes after setBudget', async () => {
    let executedTurns = 0;

    const manager = new SwarmManager({
      workspaceRoot: '/workspace',
      coordinatorProvider: 'anthropic',
      coordinatorModel: 'claude-sonnet-4-5',
      budget: {
        perWorkerMaxTokens: 100,
        maxCostUsd: 0.05,
      },
      estimateCostUsd: (_provider, _model, tokens) => tokens * 0.0002,
      workerExecutor: async (input) => {
        executedTurns += 1;
        return {
          response: 'done',
          history: input.worker.conversationHistory,
          tokensUsed: 120,
          postedToBoard: true,
        };
      },
    });

    manager.start({ title: 'Budget Swarm' });
    await manager.executeAction({ action: 'add', name: 'a', brief: 'First work' });
    await manager.waitForIdle();

    expect(executedTurns).toBe(1);
    const snap1 = manager.getSnapshot();
    expect(snap1.totalTokensUsed).toBe(120);
    expect(snap1.totalCostUsd).toBeCloseTo(0.024, 6);
    expect(snap1.members[0]?.budgetExceeded).toBe(true);

    // Subsequent mention should NOT wake worker because perWorkerMaxTokens was exceeded
    manager.post('coordinator', '@a Should be blocked by budget');
    await manager.waitForIdle();
    expect(executedTurns).toBe(1);

    const alert = manager
      .getSnapshot()
      .board.find((p) => p.kind === 'system' && p.body.includes('Budget exceeded'));
    expect(alert).toBeDefined();
    expect(alert?.mentions).toContain('coordinator');

    // Raising budget clears budgetExceeded and allows wakeup
    manager.setBudget({ perWorkerMaxTokens: 500, maxCostUsd: 1.0 });
    expect(manager.getSnapshot().members[0]?.budgetExceeded).toBeUndefined();

    manager.post('coordinator', '@a Resume now');
    await manager.waitForIdle();
    expect(executedTurns).toBe(2);
    expect(manager.getSnapshot().totalTokensUsed).toBe(240);
  });
});
