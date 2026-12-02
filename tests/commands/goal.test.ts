/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goal, goalsMetadata, metadata, runGoalCli } from '../../src/commands/goal.js';
import { handleAgentInkSubmittedInstruction } from '../../src/core/agent/AgentUIRuntime.js';
import { handleAgentSlashCommand, parseAgentSlashCommand, type AdmittedInstruction } from '../../src/core/agent/AgentCommandRuntime.js';
import { GoalSnapshotStore } from '../../src/goals/GoalSnapshotStore.js';
import { runAgentInteractiveLoop } from '../../src/core/agent/AgentLifecycleRunner.js';
import type { RunInstructionOptions } from '../../src/core/agent/InstructionRunner.js';
import { createQueuedAgentInstruction, type PendingAgentInstruction, resolveActiveGoalContinuation } from '../../src/core/agent/PostTurnActionCoordinator.js';
import { AutohandAgent } from '../../src/core/agent.js';
import { withFileLock } from '../../src/utils/atomicFile.js';
import { SlashCommandHandler } from '../../src/core/slashCommandHandler.js';
import type { SlashCommandContext } from '../../src/core/slashCommandTypes.js';
import { GoalManager } from '../../src/goals/GoalManager.js';
import { ActiveAgentRegistry } from '../../src/session/ActiveAgentRegistry.js';
import type { HookEvent } from '../../src/types.js';

describe('/goal command', () => {
  let workspaceRoot: string;
  let queued: string[];
  let hookEvents: Array<{ event: HookEvent; context: Record<string, unknown> }>;
  let ctx: SlashCommandContext;

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-goal-command-'));
    queued = [];
    hookEvents = [];
    ctx = {
      workspaceRoot,
      config: {
        configPath: path.join(workspaceRoot, 'config.json'),
        features: { slashGoal: true },
      },
      sessionManager: {
        getCurrentSession: () => ({ metadata: { sessionId: 'session-current' } }),
      },
      queueInstruction: (instruction) => queued.push(instruction),
      setInteractionMode: vi.fn(),
      hookManager: {
        executeHooks: vi.fn(async (event: HookEvent, context: Record<string, unknown>) => {
          hookEvents.push({ event, context });
          return [];
        }),
      } as unknown as SlashCommandContext['hookManager'],
    } as SlashCommandContext;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(workspaceRoot);
  });

  async function runningGoal() {
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    const pendingInkInstructions: PendingAgentInstruction[] = [];
    ctx.queueInstruction = (text, postTurnAction, executionPolicy) => {
      queued.push(text);
      pendingInkInstructions.push(createQueuedAgentInstruction({ text, executionPolicy, postTurnAction, echoInTranscript: false }));
    };
    for (const objective of ['Cart', 'Slug', 'Dates']) await goal(ctx, ['queue', objective]);
    await goal(ctx, ['resume']);
    const snapshot = await manager.getSessionSnapshot();
    const controller = new AbortController();
    const host = {
      runtime: { options: {}, workspaceRoot },
      isInstructionActive: true,
      sessionManager: ctx.sessionManager,
      pendingInkInstructions,
      admittedInstruction: { controller, goalId: snapshot.goal?.goalId } as AdmittedInstruction | undefined,
      goalActivitySnapshot: snapshot,
      slashHandler: new SlashCommandHandler(ctx, [metadata, goalsMetadata]),
      inkRenderer: { addQueuedInstruction: vi.fn(), addAssistantMessage: vi.fn(), isRunning: () => true },
      parseSlashCommand: (text: string) => parseAgentSlashCommand(host, text),
      handleSlashCommand: (command: string, args: string[]) => handleAgentSlashCommand(host, command, args),
    };
    const submit = (text: string) => handleAgentInkSubmittedInstruction(host, text);
    return { manager, controller, host, submit, snapshot };
  }

  it.each(['pause', 'clear', 'complete', 'resume'])('applies /goals %s to the running goal', async (command) => {
    const { manager, controller, host, submit, snapshot } = await runningGoal();
    await submit('/goals ' + command);
    expect(host.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
    const after = await manager.getSessionSnapshot();
    expect(controller.signal.aborted).toBe(command !== 'resume');
    expect(after.queue.map(item => item.objective)).toEqual(command === 'complete' ? ['Dates'] : ['Slug', 'Dates']);
    if (command === 'clear') expect(after.goal).toBeNull();
    else if (command === 'complete') {
      expect(after.completed.map(item => item.goalId)).toEqual([snapshot.goal!.goalId]);
      expect(after.goal?.objective).toBe('Slug');
    } else {
      expect(after.goal).toMatchObject({ goalId: snapshot.goal!.goalId, status: command === 'pause' ? 'paused' : 'active' });
    }
    expect(queued).toHaveLength(command === 'complete' ? 2 : 1);
    if (command === 'pause') {
      expect(await resolveActiveGoalContinuation({ runtime: host.runtime, sessionId: 'session-current',
        interactiveAutomodeEnabled: true, shouldExit: false }, true)).toBeNull();
    }
  });

  it('waits for a submitted pause before reporting a successful turn or admitting another', async () => {
    const { manager, host, submit } = await runningGoal();
    const finish = Promise.withResolvers<boolean>();
    const execute = vi.fn().mockImplementationOnce(() => finish.promise).mockResolvedValueOnce(true);
    // Use the admission boundary that the interactive loop awaits, with a controlled model response.
    const agent = Object.assign(host, { executeAdmittedInstruction: execute });
    const run = (text: string, options?: RunInstructionOptions) => AutohandAgent.prototype.runInstruction.call(agent as unknown as AutohandAgent, text, options);
    host.pendingInkInstructions.shift();
    const firstTurn = run('Work on Cart', { goalId: host.goalActivitySnapshot.goal!.goalId });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    const secondTurn = run('User follow-up');
    let pause!: Promise<void>;
    await withFileLock(path.join(workspaceRoot, '.autohand/goals.local.json.lock'), async () => {
      pause = submit('/goals pause');
      finish.resolve(true);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(execute).toHaveBeenCalledTimes(1);
    });
    await pause;
    expect(await firstTurn).toBe(false);
    expect(await secondTurn).toBe(true);
    expect((await manager.getSessionSnapshot()).goal).toMatchObject({ objective: 'Cart', status: 'paused' });
  });

  it.each(['resume', 'clear', 'complete', 'pause'])('keeps a normal prompt running through /goals %s on a paused goal', async (command) => {
    const { manager, host, submit, controller } = await runningGoal();
    await manager.updateGoal({ status: 'paused' });
    host.goalActivitySnapshot = await manager.getSessionSnapshot();
    host.admittedInstruction!.goalId = undefined;
    await submit('/goals ' + command);
    expect(controller.signal.aborted).toBe(false);
    const after = await manager.getSessionSnapshot();
    if (command === 'clear') expect(after.goal).toBeNull();
    if (command === 'complete') expect(after.goal?.objective).toBe('Slug');
    if (command === 'pause') expect(after.goal?.status).toBe('paused');
    if (command === 'resume') expect(after.goal?.status).toBe('active');
  });

  it('does not interrupt work admitted for a different goal when the displayed active goal is cleared', async () => {
    const { manager, host, submit, controller } = await runningGoal();
    host.admittedInstruction!.goalId = 'previous-goal';
    await submit('/goals clear');
    expect((await manager.getSessionSnapshot()).goal).toBeNull();
    expect(controller.signal.aborted).toBe(false);
  });

  it('does not rewrite storage when the user pauses an already paused goal', async () => {
    const { manager, submit, controller } = await runningGoal();
    await manager.updateGoal({ status: 'paused' });
    const write = vi.spyOn(GoalSnapshotStore.prototype, 'write');
    await submit('/goals pause');
    expect(write).not.toHaveBeenCalled();
    expect(controller.signal.aborted).toBe(false);
  });

  it('checks the stored status before interrupting a goal whose view still says active', async () => {
    const { manager, submit, controller } = await runningGoal();
    await manager.updateGoal({ status: 'waiting', stopReason: 'Needs input', resumeWhen: 'Input arrives' });
    await submit('/goals clear');
    expect((await manager.getSessionSnapshot()).goal).toBeNull();
    expect(controller.signal.aborted).toBe(false);
  });

  function interactiveHost(host: Awaited<ReturnType<typeof runningGoal>>['host'],
    execute: (instruction: string, options: RunInstructionOptions) => Promise<boolean>) {
    host.admittedInstruction = undefined;
    host.isInstructionActive = false;
    const runtime = { ...host.runtime, config: { ui: { terminalBell: false, showCompletionNotification: false } } };
    return Object.assign(host, {
      runtime,
      interactiveAutomodeEnabled: true,
      shouldExit: false,
      executeAdmittedInstruction: execute,
      runInstruction: vi.fn((text: string, options?: RunInstructionOptions) =>
        AutohandAgent.prototype.runInstruction.call(host as unknown as AutohandAgent, text, options)),
      logQueuedProcessingMessage: vi.fn(),
      ensureInitComplete: vi.fn(async () => {}),
      flushMcpStartupSummaryIfPending: vi.fn(),
      getStatusSnapshot: () => ({}),
      hookManager: ctx.hookManager,
      feedbackManager: { recordInteraction: vi.fn(), shouldPrompt: () => false },
      telemetryManager: { recordInteraction: vi.fn(), trackCommand: vi.fn(async () => {}) },
      ensureStdinReady: vi.fn(),
      // End at the first idle wait, after post-turn resolution and queue draining.
      inkInstructionResolver: null as (() => void) | null,
      setComposerIdle() {
        this.shouldExit = true;
        queueMicrotask(() => this.inkInstructionResolver?.());
      },
      closeSession: vi.fn(),
      getDisplayErrorMessage(error: Error): never { throw error; },
    });
  }

  it('runs a scheduled continuation through the interactive loop and stops at pause without advancing', async () => {
    const { manager, host, submit, snapshot } = await runningGoal();
    const goalId = snapshot.goal!.goalId;
    const signals: boolean[] = [];
    const execute = vi.fn(async (_text: string, options: RunInstructionOptions) => {
      if (signals.length === 1) await submit('/goals pause');
      if (signals.length > 1) throw new Error('Unexpected extra goal turn');
      signals.push(options.signal!.aborted);
      return true;
    });
    const loopHost = interactiveHost(host, execute);
    await runAgentInteractiveLoop(loopHost);
    expect(signals).toEqual([false, true]);
    expect(loopHost.runInstruction.mock.calls.map(([, options]) => options?.goalId)).toEqual([goalId, goalId]);
    expect(await loopHost.runInstruction.mock.results[1]!.value).toBe(false);
    expect(await manager.getSessionSnapshot()).toMatchObject({
      goal: { goalId, status: 'paused' }, queue: [{ objective: 'Slug' }, { objective: 'Dates' }], completed: [],
    });
    expect(host.pendingInkInstructions).toEqual([]);
  });

  it('finishes an unrelated prompt and admits the resumed goal exactly once', async () => {
    const { manager, host, submit, snapshot } = await runningGoal();
    await manager.updateGoal({ status: 'paused' });
    host.goalActivitySnapshot = await manager.getSessionSnapshot();
    host.pendingInkInstructions.splice(0, 1, 'User edit');
    const execute = vi.fn(async (text: string, options: RunInstructionOptions) => {
      if (text === 'User edit') await submit('/goals resume');
      else await submit('/goals pause');
      return !options.signal!.aborted;
    });
    const loopHost = interactiveHost(host, execute);
    await runAgentInteractiveLoop(loopHost);
    const admissions = loopHost.runInstruction.mock.calls.map(([, options]) => options?.goalId);
    expect(admissions).toEqual([undefined, snapshot.goal!.goalId]);
    expect(await loopHost.runInstruction.mock.results[0]!.value).toBe(true);
    expect((await manager.getSessionSnapshot()).goal?.status).toBe('paused');
  });

  it('runs only the fresh continuation when a goal is paused and resumed before admission', async () => {
    const { manager, host, submit } = await runningGoal();
    const execute = vi.fn(async () => false);
    const loopHost = interactiveHost(host, execute);
    await submit('/goals pause');
    await manager.updateGoal({ checkpoint: { summary: 'Cart edit saved', nextStep: 'Verify the cart total' } });
    await submit('/goals resume');
    await runAgentInteractiveLoop(loopHost);
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('Verify the cart total'), expect.anything());
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await manager.getSessionSnapshot()).goal?.status).toBe('active');
  });

  it.each(['queued', 'dequeued'])('honors a pause while a continuation is %s and waiting for admission', async (phase) => {
    const { manager, host, submit } = await runningGoal();
    const execute = vi.fn(async () => false);
    const loopHost = interactiveHost(host, execute);
    const allowControl = Promise.withResolvers<void>();
    ctx.trackFeatureActivation = () => allowControl.promise;
    let pause: Promise<void>;
    if (phase === 'queued') pause = submit('/goals pause');
    else loopHost.ensureInitComplete.mockImplementationOnce(async () => { pause = submit('/goals pause'); });
    const loop = runAgentInteractiveLoop(loopHost);
    await vi.waitFor(() => expect(loopHost.runInstruction).toHaveBeenCalledOnce());
    allowControl.resolve();
    await loop;
    await pause!;
    expect(execute).not.toHaveBeenCalled();
    expect(host.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
    expect(await manager.getSessionSnapshot()).toMatchObject({
      goal: { objective: 'Cart', status: 'paused' }, queue: [{ objective: 'Slug' }, { objective: 'Dates' }],
    });
  });

  it('keeps a turn running if explicit completion requirements are unmet', async () => {
    const { manager, host, submit, controller } = await runningGoal();
    await manager.updateGoal({ minTokensBeforeWrapUp: 100 });
    await submit('/goals complete');
    expect(host.inkRenderer.addAssistantMessage).toHaveBeenCalledWith(expect.stringContaining('Completion floor'), false);
    expect(controller.signal.aborted).toBe(false);
    expect(await manager.getSessionSnapshot()).toMatchObject({ goal: { objective: 'Cart', status: 'active' }, completed: [] });
    expect(queued).toHaveLength(1);
  });

  it('applies a rapid pause and resume in order and schedules the resumed goal once', async () => {
    const { manager, submit, controller } = await runningGoal();
    await Promise.all([submit('/goal pause'), submit('/goal resume')]);
    expect(controller.signal.aborted).toBe(true);
    expect(await manager.getSessionSnapshot()).toMatchObject({ goal: { objective: 'Cart', status: 'active' }, completed: [] });
    expect(queued).toHaveLength(2);
    expect(queued.at(-1)).toContain('Active goal: Cart');
  });

  it.each(['pause', 'clear', 'complete', 'resume'])('never applies a stale /goals %s to the successor', async (command) => {
    const { manager, host, submit, controller } = await runningGoal();
    // Simulate a completion racing dispatch while the composer still displays the first goal.
    await manager.updateGoal({ status: 'complete' });
    await submit('/goals ' + command);
    expect(host.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
    expect(await manager.getSessionSnapshot()).toMatchObject({
      goal: { objective: 'Slug', status: 'active' }, queue: [{ objective: 'Dates' }],
    });
    expect(controller.signal.aborted).toBe(false);
    expect(queued).toHaveLength(1);
  });

  it('establishes current automode permissions before resume preflight and rolls back a refused resume', async () => {
    let mode: 'default' | 'automode' | 'plan' = 'default'; let providerId = 'openrouter';
    const reference = { authority: 'local:fixture', packageId: 'checks', revision: 'sha256:fixture', resource: 'SKILL.md' };
    ctx.getInteractionMode = () => mode;
    ctx.setInteractionMode = next => { mode = next === 'yolo' ? 'automode' : next; return mode; };
    ctx.goalContinuity = { getPinnedReferences: () => [reference], resolveContext: async () => ({ workspaceId: 'workspace:fixture', runtimeVersion: 'fixture', providerId,
      permissionEpoch: mode, checkedAt: Date.now(), resolveSkill: async pin => pin }) };
    await goal(ctx, ['Approved mode-sensitive work']); await goal(ctx, ['checkpoint', JSON.stringify({ summary: 'Saved in current automode' })]); await goal(ctx, ['pause']);
    mode = 'default'; expect(await goal(ctx, ['resume'])).toContain('status active'); expect(mode).toBe('automode');
    await goal(ctx, ['pause']); mode = 'plan'; providerId = 'changed'; const before = queued.length;
    expect(await goal(ctx, ['resume'])).toContain('providerId changed'); expect(mode).toBe('plan'); expect(queued).toHaveLength(before);
  });

  it('uses live runtime context for pinned checkpoints and resumes only after successful preflight', async () => {
    const reference = { authority: 'local:fixture', packageId: 'checks', revision: 'sha256:fixture', resource: 'SKILL.md' };
    let providerId = 'openrouter';
    ctx.goalContinuity = { getPinnedReferences: () => [reference], resolveContext: async () => ({
      workspaceId: 'workspace:fixture', runtimeVersion: 'fixture', providerId, permissionEpoch: 'fixture', checkedAt: Date.now(), resolveSkill: async pin => pin,
    }) };
    await goal(ctx, ['Approved checkpoint work']);
    await goal(ctx, ['checkpoint', JSON.stringify({ summary: 'Prepared patch', nextStep: 'Verify artifact' })]);
    await goal(ctx, ['pause']);
    const before = queued.length; providerId = 'changed';
    expect(await goal(ctx, ['resume'])).toContain('providerId changed'); expect(queued).toHaveLength(before);
    providerId = 'openrouter';
    expect(await goal(ctx, ['resume'])).toContain('status active');
    expect(queued.at(-1)).toContain('sha256:fixture'); expect(queued.at(-1)).toContain('Verify artifact');
  });

  it('creates a non-interactive goal when the supplied configuration enables goals', async () => {
    const result = await runGoalCli(workspaceRoot, 'create a reliable CLI goal', ctx.config);

    expect(result).toContain('Goal created.');
    expect((await new GoalManager(workspaceRoot).getSessionSnapshot()).goal?.objective)
      .toBe('create a reliable CLI goal');
  });

  it('creates an interactive goal without an opt-in flag', async () => {
    const config = { configPath: path.join(workspaceRoot, 'config.json') };

    const result = await goal({ ...ctx, config }, ['default interactive objective']);

    expect(result).toContain('Goal created.');
    expect((await new GoalManager(workspaceRoot, { sessionId: 'session-current' }).getSessionSnapshot()).goal?.objective)
      .toBe('default interactive objective');
  });

  it('summarizes a newly created goal in one line and keeps its details as the result', async () => {
    const summaries: string[] = [];
    ctx.collapseResult = summary => summaries.push(summary);

    const result = await goal(ctx, ['ship', 'the', 'onboarding', 'flow']);

    expect(summaries).toEqual(['Goal set · ship the onboarding flow']);
    expect(result).toContain('Goal created.');
    expect(result).toContain('Goal: ship the onboarding flow');
    expect(result).toContain('Status: active');
    expect(result).toMatch(/ID: [0-9a-f-]{36}/u);
  });

  it('keeps the summary of a long objective on one short line', async () => {
    const summaries: string[] = [];
    ctx.collapseResult = summary => summaries.push(summary);
    const objective = `rewrite   the billing module ${'and keep every invoice test green '.repeat(8)}`;

    const result = await goal(ctx, [objective]);

    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatch(/^Goal set · rewrite the billing module and keep every invoice/u);
    expect(summaries[0]).toMatch(/…$/u);
    expect(summaries[0]).not.toContain('\n');
    expect(summaries[0].length).toBeLessThanOrEqual('Goal set · '.length + 60);
    expect(result).toContain('and keep every invoice test green and keep every invoice test green');
  });

  it('leaves queued goals, the status view, and other subcommands expanded', async () => {
    await goal(ctx, ['first objective']);
    const summaries: string[] = [];
    ctx.collapseResult = summary => summaries.push(summary);

    expect(await goal(ctx, ['second objective'])).toContain('Queued 1 goal');
    expect(await goal(ctx, [])).toContain('Status: active');
    expect(await goal(ctx, ['pause'])).toContain('Status: paused');
    expect(await goal(ctx, ['resume'])).toContain('Status: active');
    expect(await goal(ctx, ['clear'])).not.toBe('');

    expect(summaries).toEqual([]);
  });

  it('prints the full creation result where nothing can collapse it', async () => {
    const result = await runGoalCli(workspaceRoot, 'plain surface objective', ctx.config);

    expect(result).toContain('Goal created.');
    expect(result).toContain('Goal: plain surface objective');
    expect(result).toContain('Status: active');
  });

  it('creates a CLI goal without an opt-in flag', async () => {
    const config = { configPath: path.join(workspaceRoot, 'config.json') };

    expect(await runGoalCli(workspaceRoot, 'default CLI objective', config)).toContain('Goal created.');
    expect((await new GoalManager(workspaceRoot).getSessionSnapshot()).goal?.objective)
      .toBe('default CLI objective');
  });

  it('keeps explicitly disabled goals off across slash and CLI commands', async () => {
    const config = { ...ctx.config, features: { slashGoal: false } };

    for (const result of [
      await goal({ ...ctx, config }, ['must remain disabled']),
      await runGoalCli(workspaceRoot, 'must remain disabled', config),
    ]) {
      expect(result).toContain('/experiments enable slash_goal');
      expect(result).not.toMatch(/experimental|behind/i);
    }
    expect(config.features.slashGoal).toBe(false);
    expect(await fs.pathExists(path.join(workspaceRoot, '.autohand', 'goals.local.json'))).toBe(false);
    expect(queued).toEqual([]);
  });

  it('preserves JSON completion evidence through the non-interactive command parser', async () => {
    const manager = new GoalManager(workspaceRoot);
    await manager.createGoal({ objective: 'CLI evidence', acceptanceCriteria: ['Tests pass'] });
    expect(await runGoalCli(workspaceRoot, 'complete', ctx.config)).toContain('completion evidence');
    const evidence = { summary: 'CLI verification', checks: [{ criterion: 'Tests pass', status: 'passed', evidence: '12 passed; report "one"' }] };

    expect(await runGoalCli(workspaceRoot, `complete ${JSON.stringify(evidence)}`, ctx.config)).toContain('Reported completion evidence: CLI verification');
    expect((await manager.getSessionSnapshot()).goal?.completionReceipt?.checks[0].evidence).toBe('12 passed; report "one"');
  });

  it('does not change interaction permissions for non-interactive goal commands', async () => {
    ctx.isNonInteractive = true;

    await goal(ctx, ['approved non-interactive goal']);

    expect(ctx.setInteractionMode).not.toHaveBeenCalled();
  });

  it('saves a waiting checkpoint through the CLI flag without starting more work', async () => {
    const manager = new GoalManager(workspaceRoot);
    await manager.createGoal({ objective: 'wait for approved credentials' });
    const progress = { stopReason: 'Need credentials', resumeWhen: 'Credentials arrive', checkpoint: { summary: 'Tests prepared', nextStep: 'Run tests' } };
    const result = await runGoalCli(workspaceRoot, `waiting ${JSON.stringify(progress)}`, ctx.config);
    expect(result).toContain('Status: waiting');
    expect(result).toContain('Resume when: Credentials arrive');
    expect(result).toContain('Checkpoint: Tests prepared');
    expect(queued).toEqual([]);
  });

  it('saves checkpoint-only commands and refuses malformed progress without mutating the goal', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    await manager.createGoal({ objective: 'checkpoint command' });
    expect(await goal(ctx, ['checkpoint', '{"summary":"Saved command progress"}'])).toContain('Checkpoint: Saved command progress');
    expect(await goal(ctx, ['blocked', '{invalid'])).toContain('Invalid goal progress');
    expect((await manager.getSessionSnapshot()).goal).toMatchObject({ status: 'active', checkpoint: { summary: 'Saved command progress' } });
    expect(queued).toEqual([]);
  });

  it('explains that the goal writer requires an interactive session when called through the CLI flag', async () => {
    const result = await runGoalCli(workspaceRoot, 'writer rough objective', ctx.config);

    expect(result).toContain('requires an interactive session');
    expect((await new GoalManager(workspaceRoot).getSessionSnapshot()).goal).toBeNull();
  });

  it('registers slash metadata', () => {
    expect(metadata.command).toBe('/goal');
    expect(metadata.implemented).toBe(true);
    expect(metadata.subcommands?.map((item) => item.name)).toContain('queue');
    expect(metadata.subcommands?.map((item) => item.name)).toContain('writer');
    expect(metadata.subcommands?.map((item) => item.name)).toContain('view');
    expect(metadata.subcommands?.map((item) => item.name)).toContain('edit');
  });

  it('repairs damaged storage explicitly without starting autonomous work', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    await manager.createGoal({ objective: 'repair this saved goal' });
    await fs.writeFile(path.join(workspaceRoot, '.autohand', 'goals.local.json'), '{damaged');

    const result = await goal(ctx, ['repair']);

    expect(result).toContain('Goal storage restored');
    expect((await manager.getSessionSnapshot()).goal?.status).toBe('paused');
    expect(queued).toEqual([]);
    expect(ctx.setInteractionMode).not.toHaveBeenCalled();
  });

  it('shows the warning if a goal was saved without a refreshed backup', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    await manager.createGoal({ objective: 'existing saved goal' });
    const backupPath = path.join(workspaceRoot, '.autohand', 'goals.local.json.backup');
    await fs.move(backupPath, `${backupPath}.saved-for-test`);
    await fs.ensureDir(backupPath);

    expect(await goal(ctx, ['save the goal'])).toContain('backup could not be refreshed');
  });

  it('retries the queue after completion without reactivating the finished goal', async () => {
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    await manager.createGoal({ objective: 'finished goal' });
    await manager.enqueueGoal({ objective: 'pending template', source: 'command', template: 'missing-next' });
    await manager.updateGoal({ status: 'complete' });

    const missing = await goal(ctx, ['resume']);

    expect(missing).toContain('missing-next');
    expect((await manager.getSessionSnapshot()).goal?.status).toBe('complete');
    expect(queued).toEqual([]);

    await fs.outputFile(path.join(workspaceRoot, '.pi-goals', 'missing-next.md'), 'Recovered next goal');
    const result = await goal(ctx, ['resume']);

    expect(result).toContain('Started queued goal');
    expect(queued).toEqual([expect.stringContaining('Recovered next goal')]);
    expect((await manager.getSnapshot()).completed).toHaveLength(1);
  });

  it('opens the live goals view without creating another goal', async () => {
    const onToggleGoalView = vi.fn();
    ctx.onToggleGoalView = onToggleGoalView;
    await goal(ctx, ['first goal']);

    const result = await goal(ctx, ['view']);

    expect(result).toContain('Opened the live goals view');
    expect(onToggleGoalView).toHaveBeenCalledWith(true);
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.queue).toEqual([]);
  });

  it('edits a queued goal by ID without changing its queue position', async () => {
    await goal(ctx, ['first goal']);
    await goal(ctx, ['queue', 'second goal']);
    const manager = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    const before = await manager.getSessionSnapshot();
    const queuedGoal = before.queue[0];
    if (!queuedGoal) {
      throw new Error('expected a queued goal');
    }

    const result = await goal(ctx, ['edit', queuedGoal.queueId, 'second goal after review']);

    expect(result).toContain('Queued goal updated.');
    expect((await manager.getSessionSnapshot()).queue).toMatchObject([
      { queueId: queuedGoal.queueId, objective: 'second goal after review' },
    ]);
  });

  it.each([false, true])('returns the queue without starting it when no panel is available (non-interactive: %s)', async (isNonInteractive) => {
    ctx.isNonInteractive = isNonInteractive;
    if (isNonInteractive) ctx.onToggleGoalView = vi.fn();
    await goal(ctx, ['queue', 'ship the queued goal']);

    const result = await goal(ctx, ['view']);

    expect(result).toContain('ship the queued goal');
    expect(result).toContain('Queued goals (1)');
    expect(queued).toEqual([]);
    expect(ctx.setInteractionMode).not.toHaveBeenCalled();
    if (ctx.onToggleGoalView) expect(ctx.onToggleGoalView).not.toHaveBeenCalled();
    const snapshot = await new GoalManager(workspaceRoot, { sessionId: 'session-current' }).getSessionSnapshot();
    expect(snapshot.goal).toBeNull();
    expect(snapshot.queue).toHaveLength(1);
  });

  it('starts the writer when /goal has no active goal or arguments', async () => {
    const result = await goal(ctx, []);

    expect(result).toContain('Goal writer started');
    expect(result).toContain('create a completion contract');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toContain('Activate the built-in goal-writer skill');
    expect(queued[0]).toContain('Rough goal request:');
    expect(hookEvents).toEqual([]);
  });

  it('starts the writer with /goal writer and rough text', async () => {
    const result = await goal(ctx, ['writer', 'fix flaky auth tests']);

    expect(result).toContain('Goal writer started');
    expect(queued[0]).toContain('fix flaky auth tests');
  });

  it('creates a goal, queues continuation guidance, and emits completed hook', async () => {
    const result = await goal(ctx, ['finish release prep']);

    expect(result).toContain('Goal created');
    expect(result).toContain('finish release prep');
    expect(queued[0]).toContain('Active goal');
    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe('finish release prep');
    expect(snapshot.sessionAttachment).toBe('attached');
    expect(hookEvents).toEqual([
      {
        event: 'goal-written:completed',
        context: expect.objectContaining({
          goalObjective: 'finish release prep',
          goalSource: 'slash',
        }),
      },
    ]);
  });

  it('stays behind slash_goal when the feature is disabled', async () => {
    const disabledCtx = {
      ...ctx,
      config: {
        configPath: path.join(workspaceRoot, 'config.json'),
      },
      isFeatureEnabled: () => false,
    } as SlashCommandContext;

    const result = await goal(disabledCtx, ['finish release prep']);

    expect(result).toContain('slash_goal');
    expect(queued).toEqual([]);
  });

  it('queues a second objective instead of refusing while a goal is active', async () => {
    await goal(ctx, ['ship', 'the', 'auth', 'fix']);
    queued.length = 0;

    const message = await goal(ctx, ['then', 'update', 'the', 'changelog']);

    expect(message).not.toContain('A goal already exists');
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe('ship the auth fix');
    expect(snapshot.queue.map((entry) => entry.objective))
      .toEqual(['then update the changelog']);
    // Queueing must not re-nudge the goal that is already running.
    expect(queued).toEqual([]);
  });

  it('creates a concurrent goal instead of abandoning a dead-owner peer goal', async () => {
    await new GoalManager(workspaceRoot, { sessionId: 'session-prior' })
      .createGoal({ objective: 'stale prior goal' });
    queued.length = 0;

    const message = await goal(ctx, ['fresh', 'objective']);

    expect(message).toContain('Goal created');
    expect(message).toContain('fresh objective');
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe('fresh objective');
    expect(snapshot.peers).toHaveLength(1);
    expect(snapshot.peers[0]).toMatchObject({
      sessionId: 'session-prior',
      objective: 'stale prior goal',
    });
    expect(queued[0]).toContain('Active goal: fresh objective');
    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');
  });

  it('starts a stranded queued goal from bare /goal without dumping its full objective', async () => {
    const longObjective = [
      'fix the failing Windows installer test and commit the repair',
      'Process completed with exit code 1.',
      'tests/windowsInstaller.spec.ts:208 AssertionError',
      'FULL_FAILURE_TRANSCRIPT_MUST_NOT_RENDER',
    ].join('\n');
    const priorSession = new GoalManager(workspaceRoot, { sessionId: 'session-prior' });
    await priorSession.createGoal({ objective: 'offline peer goal' });
    await priorSession.enqueueGoal({ objective: longObjective, source: 'command' });

    const result = await goal(ctx, []);

    expect(result).toContain('Started queued goal.');
    expect(result).toContain('fix the failing Windows installer test');
    expect(result).not.toContain('FULL_FAILURE_TRANSCRIPT_MUST_NOT_RENDER');
    expect(queued).toEqual([
      expect.stringContaining('Active goal: fix the failing Windows installer test'),
    ]);
    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');

    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe(longObjective);
    expect(snapshot.queue).toEqual([]);
    expect(snapshot.peers).toHaveLength(1);
  });

  it('leaves queued work untouched when another live session owns a goal', async () => {
    const timestamp = new Date().toISOString();
    vi.spyOn(ActiveAgentRegistry.prototype, 'listActive').mockResolvedValue([{
      version: 1,
      pid: process.pid,
      sessionId: 'session-prior',
      workspaceRoot,
      projectName: 'goal-command-test',
      provider: 'openrouter',
      model: 'test-model',
      mode: 'interactive',
      status: 'working',
      startedAt: timestamp,
      updatedAt: timestamp,
      messageCount: 0,
      contextPercent: 0,
      tokensUsed: 0,
    }]);
    const priorSession = new GoalManager(workspaceRoot, { sessionId: 'session-prior' });
    await priorSession.createGoal({ objective: 'live peer goal' });
    await priorSession.enqueueGoal({ objective: 'queued work', source: 'command' });

    const result = await goal(ctx, []);

    expect(result).toContain('Other active sessions (1)');
    expect(result).toContain('Queued goals (1)');
    expect(result).not.toContain('Started queued goal.');
    expect(queued).toEqual([]);
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal).toBeNull();
    expect(snapshot.queue).toHaveLength(1);
  });

  it('keeps active, queued, completed, and peer objectives bounded in status output', async () => {
    const objective = (label: string, tail: string): string => (
      `${label} ${'detailed failure context '.repeat(12)}${tail}`
    );
    const activeObjective = objective('active objective', 'ACTIVE_TRANSCRIPT_TAIL');
    const queuedObjective = objective('queued objective', 'QUEUED_TRANSCRIPT_TAIL');
    const completedObjective = objective('completed objective', 'COMPLETED_TRANSCRIPT_TAIL');
    const peerObjective = objective('offline peer objective', 'PEER_TRANSCRIPT_TAIL');

    const completedSession = new GoalManager(workspaceRoot, { sessionId: 'session-completed' });
    await completedSession.createGoal({ objective: completedObjective });
    await completedSession.updateGoal({ status: 'complete' });
    await new GoalManager(workspaceRoot, { sessionId: 'session-prior' })
      .createGoal({ objective: peerObjective });
    const currentSession = new GoalManager(workspaceRoot, { sessionId: 'session-current' });
    await currentSession.createGoal({ objective: activeObjective });

    const queuedResult = await goal(ctx, ['queue', queuedObjective]);
    const statusResult = await goal(ctx, []);

    expect(queuedResult).toContain('queued objective');
    expect(queuedResult).not.toContain('QUEUED_TRANSCRIPT_TAIL');
    expect(statusResult).toContain('active objective');
    expect(statusResult).toContain('queued objective');
    expect(statusResult).toContain('completed objective');
    expect(statusResult).toContain('offline peer objective');
    expect(statusResult).not.toMatch(/(?:ACTIVE|QUEUED|COMPLETED|PEER)_TRANSCRIPT_TAIL/u);

    const snapshot = await currentSession.getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe(activeObjective);
    expect(snapshot.queue[0]?.objective).toBe(queuedObjective);
    expect(snapshot.completed[0]?.objective).toBe(completedObjective);
    expect(snapshot.peers[0]?.objective).toBe(peerObjective);
  });

  it('puts the session in auto mode when a goal starts', async () => {
    await goal(ctx, ['ship', 'the', 'auth', 'fix']);

    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');
  });

  it('leaves the interaction mode alone when goal auto mode is disabled', async () => {
    ctx.config.agent = { ...(ctx.config.agent ?? {}), goalAutoMode: false };

    await goal(ctx, ['ship', 'the', 'auth', 'fix']);

    expect(ctx.setInteractionMode).not.toHaveBeenCalled();
    // The goal still runs; only the mode switch is opted out of.
    expect(queued.join('\n')).toContain('ship the auth fix');
  });

  it('starts the queued objective automatically when the active goal completes', async () => {
    await goal(ctx, ['ship', 'the', 'auth', 'fix']);
    await goal(ctx, ['then', 'update', 'the', 'changelog']);
    queued.length = 0;

    await goal(ctx, ['complete']);

    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal?.objective).toBe('then update the changelog');
    expect(snapshot.goal?.status).toBe('active');
    expect(snapshot.queue).toHaveLength(0);
    // The agent must be told to carry on, not left idle at the prompt.
    expect(queued.join('\n')).toContain('then update the changelog');
  });

  it('lists an empty queue', async () => {
    const result = await goal(ctx, ['queue']);

    expect(result).toContain('No queued goals');
  });

  it('enqueues a goal without replacing the active goal', async () => {
    await goal(ctx, ['active goal']);

    const result = await goal(ctx, ['queue', 'next goal']);

    expect(result).toContain('Queued goal');
    expect(result).toContain('next goal');
  });

  it('completes the active goal, starts the next queued goal, and queues continuation guidance', async () => {
    await goal(ctx, ['first goal']);
    await goal(ctx, ['queue', 'second goal']);
    queued = [];

    const result = await goal(ctx, ['complete']);

    expect(result).toContain('Goal completed. Started next queued goal.');
    expect(result).toContain('Started queue item:');
    expect(result).toContain('Goal: second goal');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toContain('Active goal: second goal');
    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');
  });

  it('switches to automode when resuming a paused goal', async () => {
    await goal(ctx, ['first goal']);
    await goal(ctx, ['pause']);
    (ctx.setInteractionMode as ReturnType<typeof vi.fn>).mockClear();

    const result = await goal(ctx, ['resume']);

    expect(result).toContain('Goal: first goal');
    expect(ctx.setInteractionMode).toHaveBeenCalledWith('automode');
  });

  it('does not resume a prior-session peer goal without an explicit goal of its own', async () => {
    await new GoalManager(workspaceRoot, { sessionId: 'session-prior' })
      .createGoal({ objective: 'continue deliberately' });

    const result = await goal(ctx, ['resume']);

    expect(result).toContain('No goal exists for this session to update');
    expect(queued).toHaveLength(0);
    const snapshot = await new GoalManager(workspaceRoot, {
      sessionId: 'session-current',
    }).getSessionSnapshot();
    expect(snapshot.goal).toBeNull();
    expect(snapshot.peers).toHaveLength(1);
    expect(snapshot.peers[0]).toMatchObject({
      sessionId: 'session-prior',
      objective: 'continue deliberately',
    });
  });

  it('does not change interaction mode when pausing, clearing, or drafting a goal', async () => {
    await goal(ctx, ['first goal']);
    (ctx.setInteractionMode as ReturnType<typeof vi.fn>).mockClear();

    await goal(ctx, ['pause']);
    await goal(ctx, ['clear']);
    await goal(ctx, ['writer', 'a rough idea']);

    expect(ctx.setInteractionMode).not.toHaveBeenCalled();
  });

  it('supports template invocation from bounded .pi-goals directories', async () => {
    await fs.outputFile(path.join(workspaceRoot, '.pi-goals', 'fix-issue.md'), [
      '---',
      'description: Fix an issue',
      'aliases: fix',
      '---',
      'Fix {{issue}}.',
      '',
      'Extra: {{args}}',
    ].join('\n'));

    const result = await goal(ctx, ['fix', '--issue', 'ISSUE-123', '--', 'add tests']);

    expect(result).toContain('Goal created');
    expect(result).toContain('Fix ISSUE-123');
    expect(result).toContain('add tests');
  });
});
