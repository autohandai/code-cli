/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import {
  handler,
  metadata,
  type SwarmCommandContext,
  type SwarmManagerLike,
} from '../../src/commands/swarm.js';
import type {
  SwarmActionResult,
  SwarmBoardPost,
  SwarmDiffResult,
  SwarmMemberSnapshot,
  SwarmMergeResult,
  SwarmSnapshot,
} from '../../src/core/swarm/types.js';

function makeMember(overrides: Partial<SwarmMemberSnapshot> = {}): SwarmMemberSnapshot {
  return {
    name: 'researcher',
    addedBy: 'coordinator',
    provider: 'anthropic',
    model: 'claude-sonnet-4',
    state: 'working',
    workspaceMode: 'inherit',
    workspacePath: '/repo',
    runId: 'run-1',
    turnsCompleted: 3,
    tokensUsed: 1200,
    costUsd: 0.04,
    pendingMentions: 0,
    liveEvents: [],
    createdAt: '2026-12-16T10:00:00Z',
    updatedAt: '2026-12-16T10:05:00Z',
    ...overrides,
  };
}

function makePost(seq: number, overrides: Partial<SwarmBoardPost> = {}): SwarmBoardPost {
  return {
    id: `post-${seq}`,
    seq,
    author: 'coordinator',
    mentions: [],
    body: `Board message ${seq}`,
    timestamp: `2026-12-16T10:${String(seq).padStart(2, '0')}:00Z`,
    kind: 'post',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    active: true,
    id: 'swarm-1',
    title: 'Fix auth race',
    coordinatorProvider: 'anthropic',
    coordinatorModel: 'claude-opus-4',
    members: [
      makeMember({ name: 'researcher', state: 'working', workspaceMode: 'inherit', turnsCompleted: 3, costUsd: 0.05 }),
      makeMember({ name: 'builder', state: 'waiting', workspaceMode: 'branch', model: 'gpt-5', provider: 'openai', turnsCompleted: 1, costUsd: 0.03 }),
    ],
    board: [makePost(1), makePost(2)],
    totalTokensUsed: 12400,
    totalCostUsd: 0.08,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

function createMockManager(initialActive = false, snapshotOverrides: Partial<SwarmSnapshot> = {}) {
  let active = initialActive;
  let snapshot = makeSnapshot({ active: initialActive, ...snapshotOverrides });

  const manager: SwarmManagerLike = {
    isActive: vi.fn(() => active),
    start: vi.fn((opts) => {
      active = true;
      snapshot = makeSnapshot({
        active: true,
        title: opts?.title ?? snapshot.title,
      });
      return snapshot;
    }),
    shutdown: vi.fn(async () => {
      active = false;
      snapshot = { ...snapshot, active: false };
    }),
    getSnapshot: vi.fn(() => snapshot),
    executeAction: vi.fn(async (input): Promise<SwarmActionResult> => ({
      ok: true,
      action: input.action,
      summary: `Executed ${input.action}`,
    })),
    post: vi.fn((author, body, kind = 'post'): SwarmBoardPost => ({
      id: 'post-99',
      seq: 99,
      author,
      mentions: body.includes('@builder') ? ['builder'] : [],
      body,
      timestamp: '2026-12-16T10:30:00Z',
      kind,
    })),
    diffWorker: vi.fn(async (): Promise<SwarmDiffResult[]> => []),
    mergeWorker: vi.fn(async (name): Promise<SwarmMergeResult> => ({
      ok: true,
      worker: name,
      merged: true,
      backend: 'worktree',
      summary: `Merged worker ${name}`,
    })),
    setBudget: vi.fn((budget) => {
      snapshot = { ...snapshot, budget };
    }),
  };

  return manager;
}

describe('/swarm slash command', () => {
  it('exports expected metadata and subcommands', () => {
    expect(metadata.command).toBe('/swarm');
    expect(metadata.implemented).toBe(true);
    expect(metadata.subcommands?.map((s) => s.name)).toEqual([
      'view',
      'hide',
      'status',
      'board',
      'post',
      'models',
      'model',
      'kill',
      'title',
      'diff',
      'merge',
      'budget',
      'plan',
      'shutdown',
    ]);
  });

  it('returns an availability warning when swarmManager is missing', async () => {
    const output = stripAnsi((await handler({}, [])) ?? '');
    expect(output).toContain('Swarm manager not available');
  });

  describe('bare /swarm and /swarm help', () => {
    it('returns usage guide when idle', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, [])) ?? '');
      expect(output).toContain('Swarm Commands:');
      expect(output).toContain('/swarm <goal>');
      expect(output).toContain('/swarm shutdown');
    });

    it('opens panel and returns null when active and interactive', async () => {
      const swarmManager = createMockManager(true);
      const onToggleSwarmView = vi.fn();
      const result = await handler({ swarmManager, onToggleSwarmView }, []);
      expect(result).toBeNull();
      expect(onToggleSwarmView).toHaveBeenCalledWith(true);
    });

    it('returns status summary when active and non-interactive', async () => {
      const swarmManager = createMockManager(true);
      const onToggleSwarmView = vi.fn();
      const output = stripAnsi(
        (await handler({ swarmManager, onToggleSwarmView, isNonInteractive: true }, [])) ?? '',
      );
      expect(onToggleSwarmView).not.toHaveBeenCalled();
      expect(output).toContain('Swarm: Fix auth race');
      expect(output).toContain('researcher');
    });

    it('returns usage guide for /swarm help without starting a swarm', async () => {
      const swarmManager = createMockManager(false);
      const onStartSwarmGoal = vi.fn();
      const output = stripAnsi((await handler({ swarmManager, onStartSwarmGoal }, ['help'])) ?? '');
      expect(output).toContain('Swarm Commands:');
      expect(swarmManager.start).not.toHaveBeenCalled();
      expect(onStartSwarmGoal).not.toHaveBeenCalled();
    });
  });

  describe('view and hide', () => {
    it('warns when /swarm view is called with no active swarm', async () => {
      const swarmManager = createMockManager(false);
      const onToggleSwarmView = vi.fn();
      const output = stripAnsi((await handler({ swarmManager, onToggleSwarmView }, ['view'])) ?? '');
      expect(output).toContain('No active swarm');
      expect(onToggleSwarmView).not.toHaveBeenCalled();
    });

    it('opens panel on /swarm view when active', async () => {
      const swarmManager = createMockManager(true);
      const onToggleSwarmView = vi.fn();
      const result = await handler({ swarmManager, onToggleSwarmView }, ['view']);
      expect(result).toBeNull();
      expect(onToggleSwarmView).toHaveBeenCalledWith(true);
    });

    it('falls back to status summary on /swarm view when non-interactive', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi(
        (await handler({ swarmManager, isNonInteractive: true }, ['view'])) ?? '',
      );
      expect(output).toContain('Swarm: Fix auth race');
    });

    it('closes panel on /swarm hide', async () => {
      const swarmManager = createMockManager(true);
      const onToggleSwarmView = vi.fn();
      const output = stripAnsi((await handler({ swarmManager, onToggleSwarmView }, ['hide'])) ?? '');
      expect(onToggleSwarmView).toHaveBeenCalledWith(false);
      expect(output).toContain('Swarm panel hidden');
    });
  });

  describe('status', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['status'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('prints formatted roster, models, workspace modes, turns, and board count', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['status'])) ?? '');
      expect(output).toContain('Swarm: Fix auth race');
      expect(output).toContain('Coordinator: anthropic/claude-opus-4');
      expect(output).toContain('Members: 2');
      expect(output).toContain('Board posts: 2');
      expect(output).toContain('researcher');
      expect(output).toContain('working');
      expect(output).toContain('anthropic/claude-sonnet-4');
      expect(output).toContain('workspace:inherit');
      expect(output).toContain('3 turns');
      expect(output).toContain('builder');
      expect(output).toContain('waiting');
      expect(output).toContain('openai/gpt-5');
      expect(output).toContain('workspace:branch');
      expect(output).toContain('1 turn');
    });

    it('prints empty roster note when no workers have been spawned', async () => {
      const swarmManager = createMockManager(true, { members: [], board: [] });
      const output = stripAnsi((await handler({ swarmManager }, ['status'])) ?? '');
      expect(output).toContain('No workers spawned yet.');
    });

    it('includes token/cost burn and budgetExceeded warning when exceeded', async () => {
      const swarmManager = createMockManager(true, {
        totalTokensUsed: 12400,
        totalCostUsd: 2.15,
        budget: { maxTokens: 50000, maxCostUsd: 2.0 },
        budgetExceeded: true,
      });
      const output = stripAnsi((await handler({ swarmManager }, ['status'])) ?? '');
      expect(output).toContain('12.4k tok');
      expect(output).toContain('$2.15');
      expect(output).toContain('limit: 50.0k tok · $2.00');
      expect(output).toContain('BUDGET EXCEEDED');
    });
  });

  describe('board', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['board'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('handles an empty board', async () => {
      const swarmManager = createMockManager(true, { board: [] });
      const output = stripAnsi((await handler({ swarmManager }, ['board'])) ?? '');
      expect(output).toBe('Swarm board is empty.');
    });

    it('defaults to the last 15 posts', async () => {
      const posts = Array.from({ length: 20 }, (_, i) => makePost(i + 1));
      const swarmManager = createMockManager(true, { board: posts });
      const output = stripAnsi((await handler({ swarmManager }, ['board'])) ?? '');
      expect(output).toContain('last 15 of 20 posts');
      expect(output).not.toContain('#5 ');
      expect(output).toContain('#6 ');
      expect(output).toContain('#20 ');
    });

    it('respects a valid custom limit', async () => {
      const posts = Array.from({ length: 10 }, (_, i) => makePost(i + 1));
      const swarmManager = createMockManager(true, { board: posts });
      const output = stripAnsi((await handler({ swarmManager }, ['board', '3'])) ?? '');
      expect(output).toContain('last 3 of 10 posts');
      expect(output).not.toContain('#7 ');
      expect(output).toContain('#8 ');
      expect(output).toContain('#10 ');
    });

    it.each(['abc', '0', '-5', '1.5'])('rejects invalid limit "%s"', async (badLimit) => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['board', badLimit])) ?? '');
      expect(output).toContain('Invalid limit');
    });

    it('rejects extra arguments', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['board', '5', 'extra'])) ?? '');
      expect(output).toContain('Usage: /swarm board [limit]');
    });
  });

  describe('post', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['post', 'hello'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('returns usage when message is missing', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['post'])) ?? '');
      expect(output).toContain('Usage: /swarm post <message>');
    });

    it('posts to the board as user and reports mentions', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi(
        (await handler({ swarmManager }, ['post', '@builder', 'please', 'check', 'tests'])) ?? '',
      );
      expect(swarmManager.post).toHaveBeenCalledWith('user', '@builder please check tests', 'post');
      expect(output).toContain('Posted #99 to swarm board');
      expect(output).toContain('@builder');
    });
  });

  describe('models', () => {
    it('executes models action with all: false by default', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'models',
        summary: 'anthropic/claude-sonnet-4\nopenai/gpt-5',
      });
      const output = stripAnsi((await handler({ swarmManager }, ['models'])) ?? '');
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'models', all: false },
        'coordinator',
      );
      expect(output).toContain('anthropic/claude-sonnet-4');
    });

    it('passes all: true when --all is provided', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'models',
        summary: '',
        data: {
          models: [{ provider: 'openai', model: 'gpt-5', displayName: 'GPT-5' }],
        },
      });
      const output = stripAnsi((await handler({ swarmManager }, ['models', '--all'])) ?? '');
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'models', all: true },
        'coordinator',
      );
      expect(output).toContain('openai/gpt-5 (GPT-5)');
    });

    it('surfaces failure summary when models action fails', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: false,
        action: 'models',
        summary: 'Catalog unavailable',
      });
      const output = stripAnsi((await handler({ swarmManager }, ['models'])) ?? '');
      expect(output).toContain('Catalog unavailable');
    });
  });

  describe('model', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['model', 'gpt-5'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('returns usage when arguments are missing', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['model'])) ?? '');
      expect(output).toContain('Usage: /swarm model');
    });

    it('targets coordinator when only a model is supplied', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'model',
        summary: 'Switched coordinator to claude-opus-4',
      });
      const output = stripAnsi((await handler({ swarmManager }, ['model', 'claude-opus-4'])) ?? '');
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'model', name: 'coordinator', model: 'claude-opus-4' },
        'coordinator',
      );
      expect(output).toContain('Switched coordinator to claude-opus-4');
    });

    it('targets a specific worker, group, or all when two arguments are supplied', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'model',
        summary: 'Switched builder to gpt-5',
      });
      const output = stripAnsi(
        (await handler({ swarmManager }, ['model', 'builder', 'gpt-5'])) ?? '',
      );
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'model', name: 'builder', model: 'gpt-5' },
        'coordinator',
      );
      expect(output).toContain('Switched builder to gpt-5');
    });

    it('prints error summary when model switch fails', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: false,
        action: 'model',
        summary: 'Worker "builder" is currently working',
      });
      const output = stripAnsi(
        (await handler({ swarmManager }, ['model', 'builder', 'gpt-5'])) ?? '',
      );
      expect(output).toContain('currently working');
    });
  });

  describe('kill', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['kill', 'builder'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('returns usage when name is missing or extra args are given', async () => {
      const swarmManager = createMockManager(true);
      expect(stripAnsi((await handler({ swarmManager }, ['kill'])) ?? '')).toContain(
        'Usage: /swarm kill <name>',
      );
      expect(stripAnsi((await handler({ swarmManager }, ['kill', 'a', 'b'])) ?? '')).toContain(
        'Usage: /swarm kill <name>',
      );
    });

    it('executes kill action as coordinator', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'kill',
        summary: 'Killed worker builder and removed worktree',
      });
      const output = stripAnsi((await handler({ swarmManager }, ['kill', 'builder'])) ?? '');
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'kill', name: 'builder' },
        'coordinator',
      );
      expect(output).toContain('Killed worker builder');
    });
  });

  describe('title', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['title', 'New', 'Title'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('returns usage when title is empty', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['title'])) ?? '');
      expect(output).toContain('Usage: /swarm title <title>');
    });

    it('executes title action as coordinator', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.executeAction).mockResolvedValueOnce({
        ok: true,
        action: 'title',
        summary: 'Swarm title updated to "Release prep"',
      });
      const output = stripAnsi((await handler({ swarmManager }, ['title', 'Release', 'prep'])) ?? '');
      expect(swarmManager.executeAction).toHaveBeenCalledWith(
        { action: 'title', title: 'Release prep' },
        'coordinator',
      );
      expect(output).toContain('Release prep');
    });
  });

  describe('shutdown and stop', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['shutdown'])) ?? '');
      expect(output).toContain('No active swarm to shut down');
    });

    it.each(['shutdown', 'stop'])('shuts down active swarm via /swarm %s', async (cmd) => {
      const swarmManager = createMockManager(true);
      const syncSwarmTools = vi.fn();
      const onToggleSwarmView = vi.fn();
      const ctx: SwarmCommandContext = { swarmManager, syncSwarmTools, onToggleSwarmView };

      const output = stripAnsi((await handler(ctx, [cmd])) ?? '');
      expect(swarmManager.shutdown).toHaveBeenCalledOnce();
      expect(syncSwarmTools).toHaveBeenCalledWith(false);
      expect(onToggleSwarmView).toHaveBeenCalledWith(false);
      expect(output).toContain('Swarm "Fix auth race" shut down');
    });
  });

  describe('goal kickoff (/swarm <goal...>)', () => {
    it('starts swarm when idle, enables tools, and invokes onStartSwarmGoal', async () => {
      const swarmManager = createMockManager(false);
      const syncSwarmTools = vi.fn();
      const onStartSwarmGoal = vi.fn();
      const ctx: SwarmCommandContext = { swarmManager, syncSwarmTools, onStartSwarmGoal };

      const output = stripAnsi(
        (await handler(ctx, ['refactor', 'auth', 'middleware', 'and', 'add', 'tests'])) ?? '',
      );
      expect(swarmManager.start).toHaveBeenCalledWith({
        title: 'refactor auth middleware and add tests',
      });
      expect(syncSwarmTools).toHaveBeenCalledWith(true);
      expect(onStartSwarmGoal).toHaveBeenCalledWith('refactor auth middleware and add tests');
      expect(output).toContain('Swarm started for goal: refactor auth middleware and add tests');
    });

    it('truncates long derived titles when starting from a long goal', async () => {
      const swarmManager = createMockManager(false);
      const longGoal = 'implement end-to-end distributed tracing across all worker pools and CLI panels';
      await handler({ swarmManager }, longGoal.split(' '));
      const startArg = vi.mocked(swarmManager.start).mock.calls[0]?.[0];
      expect(startArg?.title).toBeDefined();
      expect(startArg!.title!.length).toBeLessThanOrEqual(48);
      expect(startArg!.title!.endsWith('…')).toBe(true);
    });

    it('reuses active swarm without calling start again', async () => {
      const swarmManager = createMockManager(true);
      const syncSwarmTools = vi.fn();
      const onStartSwarmGoal = vi.fn();
      const ctx: SwarmCommandContext = { swarmManager, syncSwarmTools, onStartSwarmGoal };

      const output = stripAnsi((await handler(ctx, ['audit', 'dependencies'])) ?? '');
      expect(swarmManager.start).not.toHaveBeenCalled();
      expect(syncSwarmTools).toHaveBeenCalledWith(true);
      expect(onStartSwarmGoal).toHaveBeenCalledWith('audit dependencies');
      expect(output).toContain('Submitted goal to active swarm: audit dependencies');
    });
  });

  describe('diff', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['diff'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('formats per-worker stat and diff output for all isolated workers', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.diffWorker!).mockResolvedValueOnce([
        {
          worker: 'builder',
          workspaceMode: 'branch',
          workspacePath: '/repo/.worktrees/builder',
          stat: ' src/auth.ts | 12 ++++++------',
          diff: 'diff --git a/src/auth.ts b/src/auth.ts\n+export const ok = true;',
          hasChanges: true,
        },
        {
          worker: 'zit-worker',
          workspaceMode: 'zit',
          workspacePath: '/repo/.zit/zit-worker',
          stat: '',
          diff: '',
          hasChanges: false,
        },
      ]);

      const output = stripAnsi((await handler({ swarmManager }, ['diff'])) ?? '');
      expect(swarmManager.diffWorker).toHaveBeenCalledWith(undefined);
      expect(output).toContain('builder (branch · /repo/.worktrees/builder)');
      expect(output).toContain('src/auth.ts | 12');
      expect(output).toContain('+export const ok = true;');
      expect(output).toContain('zit-worker (zit · /repo/.zit/zit-worker)');
      expect(output).toContain('No changes.');
    });

    it('passes specific worker name to diffWorker', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.diffWorker!).mockResolvedValueOnce([
        {
          worker: 'builder',
          workspaceMode: 'branch',
          workspacePath: '/repo/.worktrees/builder',
          stat: '',
          diff: '',
          hasChanges: false,
        },
      ]);

      const output = stripAnsi((await handler({ swarmManager }, ['diff', 'builder'])) ?? '');
      expect(swarmManager.diffWorker).toHaveBeenCalledWith('builder');
      expect(output).toContain('No changes.');
    });

    it('reports when there are no isolated workers to diff', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.diffWorker!).mockResolvedValueOnce([]);
      const output = stripAnsi((await handler({ swarmManager }, ['diff'])) ?? '');
      expect(output).toBe('No isolated workers to diff.');
    });

    it('surfaces errors thrown by diffWorker', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.diffWorker!).mockRejectedValueOnce(new Error('Worker "ghost" not found.'));
      const output = stripAnsi((await handler({ swarmManager }, ['diff', 'ghost'])) ?? '');
      expect(output).toContain('Worker "ghost" not found.');
    });
  });

  describe('merge', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['merge', 'builder'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('merges a worktree worker with default options', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.mergeWorker!).mockResolvedValueOnce({
        ok: true,
        worker: 'builder',
        merged: true,
        backend: 'worktree',
        summary: 'Merged worktree for builder into main.',
      });

      const output = stripAnsi((await handler({ swarmManager }, ['merge', 'builder'])) ?? '');
      expect(swarmManager.mergeWorker).toHaveBeenCalledWith('builder', {});
      expect(output).toContain('Merged worktree for builder into main.');
    });

    it('merges a Zit workspace worker with --test <cmd> and --keep', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.mergeWorker!).mockResolvedValueOnce({
        ok: true,
        worker: 'zit-worker',
        merged: true,
        backend: 'zit',
        changeId: 'chg_42abc',
        testOutput: 'All 14 tests passed.',
        summary: 'Landed Zit workspace for zit-worker.',
      });

      const output = stripAnsi(
        (await handler({ swarmManager }, ['merge', 'zit-worker', '--test', 'bun test', '--keep'])) ?? '',
      );
      expect(swarmManager.mergeWorker).toHaveBeenCalledWith('zit-worker', {
        testCommand: 'bun test',
        killAfter: false,
      });
      expect(output).toContain('Landed Zit workspace for zit-worker.');
      expect(output).toContain('Backend: zit (chg_42abc)');
      expect(output).toContain('All 14 tests passed.');
    });

    it('parses --test=<cmd> syntax', async () => {
      const swarmManager = createMockManager(true);
      await handler({ swarmManager }, ['merge', 'builder', '--test=vitest run']);
      expect(swarmManager.mergeWorker).toHaveBeenCalledWith('builder', {
        testCommand: 'vitest run',
      });
    });

    it('formats conflict file list when merge fails with conflicts', async () => {
      const swarmManager = createMockManager(true);
      vi.mocked(swarmManager.mergeWorker!).mockResolvedValueOnce({
        ok: false,
        worker: 'builder',
        merged: false,
        backend: 'worktree',
        conflicts: ['src/auth.ts', 'src/session.ts'],
        summary: 'Merge failed with 2 conflicts.',
      });

      const output = stripAnsi((await handler({ swarmManager }, ['merge', 'builder'])) ?? '');
      expect(output).toContain('Merge failed with 2 conflicts.');
      expect(output).toContain('Conflicts:');
      expect(output).toContain('- src/auth.ts');
      expect(output).toContain('- src/session.ts');
    });

    it('returns usage error when worker or --test command is missing', async () => {
      const swarmManager = createMockManager(true);
      expect(stripAnsi((await handler({ swarmManager }, ['merge'])) ?? '')).toContain(
        'Usage: /swarm merge <worker>',
      );
      expect(stripAnsi((await handler({ swarmManager }, ['merge', 'builder', '--test'])) ?? '')).toContain(
        'Missing command for --test',
      );
    });
  });

  describe('budget', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['budget'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('shows current burn and active limits when called with no args', async () => {
      const swarmManager = createMockManager(true, {
        totalTokensUsed: 12400,
        totalCostUsd: 0.08,
        budget: { maxTokens: 50000, maxCostUsd: 2.0 },
      });
      const output = stripAnsi((await handler({ swarmManager }, ['budget'])) ?? '');
      expect(output).toContain('12.4k tok');
      expect(output).toContain('$0.08');
      expect(output).toContain('50.0k tok · $2.00');
    });

    it.each(['off', 'clear'])('clears budget via /swarm budget %s', async (arg) => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['budget', arg])) ?? '');
      expect(swarmManager.setBudget).toHaveBeenCalledWith(undefined);
      expect(output).toContain('Swarm budget cleared.');
    });

    it('sets budget via positional maxTokens and maxCostUsd', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi((await handler({ swarmManager }, ['budget', '100000', '3.50'])) ?? '');
      expect(swarmManager.setBudget).toHaveBeenCalledWith({
        maxTokens: 100000,
        maxCostUsd: 3.5,
      });
      expect(output).toContain('Swarm budget updated:');
      expect(output).toContain('100.0k tok · $3.50');
    });

    it('sets budget via --tokens and --usd flags', async () => {
      const swarmManager = createMockManager(true);
      const output = stripAnsi(
        (await handler({ swarmManager }, ['budget', '--tokens', '25000', '--usd', '$1.25'])) ?? '',
      );
      expect(swarmManager.setBudget).toHaveBeenCalledWith({
        maxTokens: 25000,
        maxCostUsd: 1.25,
      });
      expect(output).toContain('25.0k tok · $1.25');
    });

    it('rejects invalid budget arguments', async () => {
      const swarmManager = createMockManager(true);
      expect(stripAnsi((await handler({ swarmManager }, ['budget', '-5'])) ?? '')).toContain(
        'Invalid token budget',
      );
      expect(stripAnsi((await handler({ swarmManager }, ['budget', '--usd', 'abc'])) ?? '')).toContain(
        'Invalid USD budget',
      );
    });
  });

  describe('plan', () => {
    it('warns when no swarm is active', async () => {
      const swarmManager = createMockManager(false);
      const output = stripAnsi((await handler({ swarmManager }, ['plan'])) ?? '');
      expect(output).toContain('No active swarm');
    });

    it('prints concise hint when no plan is set', async () => {
      const swarmManager = createMockManager(true, { plan: undefined });
      const output = stripAnsi((await handler({ swarmManager }, ['plan'])) ?? '');
      expect(output).toContain('No swarm plan set yet');
    });

    it('prints goal and threads with tasks when plan is set', async () => {
      const swarmManager = createMockManager(true, {
        plan: {
          goal: {
            title: 'Ship Swarm v2',
            line: 'Add diff, merge, budget, and live telemetry.',
          },
          tasks: {
            builder: 'Implement merge pipeline',
            reviewer: 'Verify Zit isolation',
          },
          threads: [
            {
              id: 't1',
              title: 'Merge Pipeline',
              goal: 'Safe worktree and Zit landing',
              tasks: ['builder'],
            },
          ],
        },
      });
      const output = stripAnsi((await handler({ swarmManager }, ['plan'])) ?? '');
      expect(output).toContain('Ship Swarm v2');
      expect(output).toContain('Add diff, merge, budget, and live telemetry.');
      expect(output).toContain('Merge Pipeline — Safe worktree and Zit landing');
      expect(output).toContain('builder: Implement merge pipeline');
      expect(output).toContain('reviewer: Verify Zit isolation');
    });
  });
});
