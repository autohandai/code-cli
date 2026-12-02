/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecutor } from '../../src/core/actionExecutor.js';
import { withFileLock } from '../../src/utils/atomicFile.js';
import { FileActionManager } from '../../src/actions/filesystem.js';
import type { AgentRuntime } from '../../src/types.js';
import { GoalManager } from '../../src/goals/GoalManager.js';

describe('goal tools', () => {
  let workspaceRoot: string;
  let executor: ActionExecutor;
  let currentSessionId: string;
  let activatedObjectives: string[];

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-goal-tools-'));
    currentSessionId = 'session-current';
    activatedObjectives = [];
    executor = new ActionExecutor({
      runtime: {
        workspaceRoot,
        config: {
          configPath: path.join(workspaceRoot, 'config.json'),
          features: { slashGoal: true },
        },
        options: {},
      } as AgentRuntime,
      files: new FileActionManager(workspaceRoot),
      resolveWorkspacePath: (relativePath: string) => path.resolve(workspaceRoot, relativePath),
      confirmDangerousAction: vi.fn().mockResolvedValue(true),
      getCurrentSessionId: () => currentSessionId,
      onGoalActivated: (goal) => { activatedObjectives.push(goal.objective); },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(workspaceRoot);
  });

  it('discards a tool mutation waiting on storage when its turn is interrupted', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: currentSessionId });
    await manager.createGoal({ objective: 'Cart' });
    await manager.updateGoal({ status: 'paused' });
    const controller = new AbortController();
    let mutation!: ReturnType<typeof executor.execute>;
    await withFileLock(path.join(workspaceRoot, '.autohand/goals.local.json.lock'), async () => {
      mutation = executor.execute({ type: 'update_goal', status: 'active' }, { signal: controller.signal });
      controller.abort();
    });
    await expect(mutation).rejects.toMatchObject({ name: 'AbortError' });
    expect((await manager.getSessionSnapshot()).goal?.status).toBe('paused');
  });

  it('refuses a prepared turn completion after the user pauses that goal', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: currentSessionId });
    await manager.createGoal({ objective: 'Cart' });
    await manager.enqueueGoal({ objective: 'Slug', source: 'command' });
    const deferGoalCompletion = vi.fn<NonNullable<import('../../src/types.js').ToolExecutionContext['deferGoalCompletion']>>(
      prepared => prepared,
    );
    await executor.execute({ type: 'update_goal', status: 'complete' }, { deferGoalCompletion });
    const [, commit] = deferGoalCompletion.mock.calls[0]!;
    await manager.updateGoal({ status: 'paused' });

    expect(await commit()).toMatchObject({ ok: false });
    expect(await manager.getSessionSnapshot()).toMatchObject({
      goal: { objective: 'Cart', status: 'paused' }, queue: [{ objective: 'Slug' }], completed: [],
    });
    expect(activatedObjectives).toEqual([]);
  });

  it('prepares current activation before tool resume and rolls it back without success observers on refusal', async () => {
    let mode = 'automode'; let providerId = 'openrouter';
    const reference = { authority: 'local:fixture', packageId: 'checks', revision: 'sha256:fixture', resource: 'SKILL.md' };
    Reflect.set(Reflect.get(executor, 'deps'), 'onPrepareGoalActivation', () => { const prior = mode; mode = 'automode'; return () => { mode = prior; }; });
    Reflect.set(Reflect.get(executor, 'runtime'), 'goalContinuity', { getPinnedReferences: () => [reference], resolveContext: async () => ({ workspaceId: 'workspace:fixture', runtimeVersion: 'fixture', providerId,
      permissionEpoch: mode, checkedAt: Date.now(), resolveSkill: async (pin: typeof reference) => pin }) });
    await executor.execute({ type: 'create_goal', objective: 'Mode-sensitive tool goal' });
    await executor.execute({ type: 'update_goal', status: 'paused', checkpoint: { summary: 'Saved in automode' } });
    mode = 'default'; expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'active' }))).toMatchObject({ ok: true }); expect(mode).toBe('automode');
    await executor.execute({ type: 'update_goal', status: 'paused' }); mode = 'plan'; providerId = 'changed'; const before = activatedObjectives.length;
    expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'active' }))).toMatchObject({ ok: false });
    expect(mode).toBe('plan'); expect(activatedObjectives).toHaveLength(before);
  });

  it('uses the live host resolver and submitted pins for tool checkpoint and resume managers', async () => {
    const reference = { authority: 'local:fixture', packageId: 'checks', revision: 'sha256:fixture', resource: 'SKILL.md' };
    let providerId = 'openrouter';
    Reflect.set(Reflect.get(executor, 'runtime'), 'goalContinuity', { getPinnedReferences: () => [reference], resolveContext: async () => ({
      workspaceId: 'workspace:fixture', runtimeVersion: 'fixture', providerId, permissionEpoch: 'fixture', checkedAt: Date.now(), resolveSkill: async (pin: typeof reference) => pin,
    }) });
    await executor.execute({ type: 'create_goal', objective: 'Runtime goal' });
    expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'paused', checkpoint: { summary: 'Submitted procedure checkpoint' } })))
      .toMatchObject({ ok: true, goal: { checkpoint: { continuity: { skills: [reference] } } } });
    const before = activatedObjectives.length; providerId = 'changed';
    expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'active' }))).toMatchObject({ ok: false, message: expect.stringContaining('providerId changed') });
    expect(activatedObjectives).toHaveLength(before);
    providerId = 'openrouter'; expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'active' }))).toMatchObject({ ok: true });
  });

  it('activates a tool-created goal but does not reactivate it when another goal is queued', async () => {
    await executor.execute({ type: 'create_goal', objective: 'started goal' });
    await executor.execute({ type: 'create_goal', objective: 'queued goal' });

    expect(activatedObjectives).toEqual(['started goal']);
  });

  it('activates queued starts and resumes without activating pauses or edits', async () => {
    await executor.execute({ type: 'enqueue_goal', objective: 'queued goal' });
    await executor.execute({ type: 'start_queued_goal' });
    await executor.execute({ type: 'update_goal', status: 'paused' });
    await executor.execute({ type: 'update_goal', objective: 'refined goal' });
    await executor.execute({ type: 'update_goal', status: 'active' });

    expect(activatedObjectives).toEqual(['queued goal', 'refined goal']);
  });

  it('does not silently discard invalid tool statuses while applying other fields', async () => {
    await executor.execute({ type: 'create_goal', objective: 'original objective' });
    await expect(executor.execute({ type: 'update_goal', status: 'typo', objective: 'must not be saved' })).rejects.toThrow('status');
    expect(await executor.execute({ type: 'get_goal' })).toContain('original objective');
  });

  it('saves a blocked tool checkpoint without reactivating the goal', async () => {
    await executor.execute({ type: 'create_goal', objective: 'blocked tool work' });
    const output: unknown = JSON.parse(await executor.execute({ type: 'update_goal', status: 'blocked',
      stop_reason: 'Need approval', resume_when: 'User approves', checkpoint: { summary: 'Prepared patch', nextStep: 'Apply approved patch' },
    }));
    expect(output).toMatchObject({ ok: true, goal: { status: 'blocked', stopReason: 'Need approval', checkpoint: { summary: 'Prepared patch' } } });
    expect(activatedObjectives).toEqual(['blocked tool work']);
  });

  it('activates template goals after they resolve successfully', async () => {
    await fs.outputFile(path.join(workspaceRoot, '.pi-goals', 'approved.md'), 'Finish approved template work.');

    await executor.execute({ type: 'create_goal_from_template', template: 'approved' });

    expect(activatedObjectives).toEqual(['Finish approved template work.']);
  });

  it('creates and reads goals through agent tools', async () => {
    const created = await executor.execute({
      type: 'create_goal',
      objective: 'finish tool wiring',
      token_budget: 1000,
    });

    expect(created).toContain('Goal created');

    const snapshot = await executor.execute({ type: 'get_goal' });
    expect(snapshot).toContain('finish tool wiring');
    expect(snapshot).toContain('tokenBudget');
  });

  it('enforces approved criteria through tools and returns a reported receipt', async () => {
    await executor.execute({ type: 'create_goal', objective: 'evidence through tools', acceptance_criteria: ['Tests pass'] });
    expect(JSON.parse(await executor.execute({ type: 'update_goal', status: 'complete' }))).toMatchObject({ ok: false });

    const result: unknown = JSON.parse(await executor.execute({ type: 'update_goal', status: 'complete', completion_evidence: {
      summary: 'Tool verification', checks: [{ criterion: 'Tests pass', status: 'passed', evidence: '12 passed in test log' }],
    } }));

    expect(result).toMatchObject({ ok: true, completed: { completionReceipt: { summary: 'Tool verification', provenance: 'reported' } } });
  });

  it('does not attach a prior-session goal to the current session through get_goal', async () => {
    currentSessionId = 'session-prior';
    await executor.execute({
      type: 'create_goal',
      objective: 'old objective must remain dormant',
    });
    currentSessionId = 'session-current';

    const snapshot = await executor.execute({ type: 'get_goal' });

    // The current session has no goal of its own; the prior session's goal is
    // surfaced only as a peer so the agent stays aware without continuing it.
    expect(snapshot).toContain('"goal": null');
    expect(snapshot).toContain('"sessionAttachment": "none"');
    expect(snapshot).toContain('"sessionId": "session-prior"');
    expect(snapshot).toContain('old objective must remain dormant');
  });

  it('queues and starts goals through agent tools', async () => {
    await executor.execute({ type: 'enqueue_goal', objective: 'queued via tool' });

    const started = await executor.execute({ type: 'start_queued_goal' });

    expect(started).toContain('Started queued goal');
    expect(started).toContain('queued via tool');
  });

  it('queues additional create_goal calls and advances through the queue on completion', async () => {
    const first = JSON.parse(await executor.execute({ type: 'create_goal', objective: 'first approved goal' }));
    const second = JSON.parse(await executor.execute({ type: 'create_goal', objective: 'second approved goal' }));

    expect(first).toMatchObject({ ok: true, message: 'Goal created.' });
    expect(second).toMatchObject({ ok: true, message: 'Queued goal.' });
    expect(second.queued[0].objective).toBe('second approved goal');

    const completed = JSON.parse(await executor.execute({ type: 'update_goal', status: 'complete' }));

    expect(completed).toMatchObject({
      ok: true,
      message: 'Goal completed. Started next queued goal.',
      completed: { objective: 'first approved goal' },
      started: { objective: 'second approved goal' },
      goal: { objective: 'second approved goal', status: 'active' },
    });
    expect(activatedObjectives).toEqual(['first approved goal', 'second approved goal']);
  });

  it('blocks goal tools when slash_goal is disabled', async () => {
    const disabledExecutor = new ActionExecutor({
      runtime: {
        workspaceRoot,
        config: {
          configPath: path.join(workspaceRoot, 'config.json'),
          features: { slashGoal: false },
        },
        options: {},
      } as AgentRuntime,
      files: new FileActionManager(workspaceRoot),
      resolveWorkspacePath: (relativePath: string) => path.resolve(workspaceRoot, relativePath),
      confirmDangerousAction: vi.fn().mockResolvedValue(true),
    });

    const result = await disabledExecutor.execute({
      type: 'create_goal',
      objective: 'should stay disabled',
    });

    expect(result).toContain('slash_goal');
  });

  it('reports successful completion separately from an unresolved queued template', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: currentSessionId });
    await manager.createGoal({ objective: 'completed tool work' });
    await manager.enqueueGoal({ objective: 'pending template work', source: 'tool', template: 'missing-next' });

    const result: unknown = JSON.parse(await executor.execute({ type: 'update_goal', status: 'complete' }));

    expect(result).toMatchObject({
      ok: true,
      goal: { status: 'complete' },
      completed: { objective: 'completed tool work' },
      queueError: expect.stringContaining('missing-next'),
    });
    expect(activatedObjectives).toEqual([]);
  });

  it('surfaces backup warnings while acknowledging a successfully saved goal update', async () => {
    await executor.execute({ type: 'create_goal', objective: 'saved tool goal' });
    const backupPath = path.join(workspaceRoot, '.autohand', 'goals.local.json.backup');
    await fs.move(backupPath, `${backupPath}.saved-for-test`);
    await fs.ensureDir(backupPath);

    const result: unknown = JSON.parse(await executor.execute({ type: 'update_goal', objective: 'updated tool goal' }));

    expect(result).toMatchObject({
      ok: true,
      goal: { objective: 'updated tool goal' },
      storageWarning: expect.stringContaining('backup could not be refreshed'),
    });
  });

  it('classifies an unknown goal template as validation failure', async () => {
    const outcome = await executor.executeForTool(
      { type: 'create_goal_from_template', template: 'missing-template' },
      { approvalHandled: true },
    );

    expect(outcome).toEqual({
      success: false,
      kind: 'validation',
      error: "Unknown goal template 'missing-template'.",
      output: "Error: Unknown goal template 'missing-template'.",
    });
  });
});
