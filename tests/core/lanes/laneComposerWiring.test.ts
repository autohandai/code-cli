/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { GoalManager } from '../../../src/goals/GoalManager.js';
import type { LaneRuntime } from '../../../src/core/lanes/laneRuntime.js';
import { describe, expect, it, vi } from 'vitest';
import type { FileActionManager } from '../../../src/actions/filesystem.js';
import { AutohandAgent } from '../../../src/core/agent.js';
import type { PendingAgentInstruction, QueuedAgentInstruction } from '../../../src/core/agent/PostTurnActionCoordinator.js';
import type { ToolManager } from '../../../src/core/toolManager.js';
import type { AgentRuntime, LLMProvider, ToolActionOutcome } from '../../../src/types.js';

interface AgentInternals {
  getLaneRuntime(): LaneRuntime;
  goalActivityUnsubscribe(): void;
  inkRenderer?: { addNotification: ReturnType<typeof vi.fn> };
  toolManager: ToolManager;
  delegator: { delegateTaskForTool: ReturnType<typeof vi.fn> };
  hookManager: { executeHooks: ReturnType<typeof vi.fn> };
  telemetryManager: { trackToolUse: ReturnType<typeof vi.fn> };
  pendingInkInstructions: PendingAgentInstruction[];
}

function createAgent(features: Record<string, unknown>, runtimeOverrides: Partial<AgentRuntime> = {}) {
  const llm = { generate: vi.fn(), generateStream: vi.fn(), getModel: vi.fn().mockReturnValue('test-model') } as unknown as LLMProvider;
  const files = { root: '/test/workspace', setTurnProvider: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() } as unknown as FileActionManager;
  const runtime = {
    config: {
      provider: 'openrouter', openrouter: { model: 'test-model' },
      permissions: { mode: 'unrestricted' }, ui: { useInkRenderer: false },
      features: { automaticSpecialists: false, ...features },
    },
    workspaceRoot: '/test/workspace', options: {}, ...runtimeOverrides,
  } as AgentRuntime;
  const internals = new AutohandAgent(llm, files, runtime) as unknown as AgentInternals;
  internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
  internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
  return { internals, runtime };
}

const laneCall = {
  id: 'open-lane', tool: 'delegate_task' as const,
  args: { agent_name: 'implementer', task: 'Fix the highlight', lane_name: 'selection-highlight', lane_description: 'Fix invisible selection highlight' },
};

const advertisedLaneOption = (internals: AgentInternals) =>
  internals.toolManager.toFunctionDefinitions().find(tool => tool.name === 'delegate_task')?.parameters?.properties.lane_name;

describe('lanes in the agent runtime', () => {
  it('opens a lane without waiting for the delegated run, then queues its report for the lead', async () => {
    const { internals } = createAgent({ cliLanes: true });
    let finish: (outcome: ToolActionOutcome) => void = () => {};
    internals.delegator.delegateTaskForTool = vi.fn(() => new Promise<ToolActionOutcome>(resolve => { finish = resolve; }));

    expect(advertisedLaneOption(internals)).toBeDefined();
    const [result] = await internals.toolManager.execute([laneCall]);

    expect(result.success).toBe(true);
    expect(result.output).toContain('Lane "selection-highlight" is open and running in the background');
    expect(internals.delegator.delegateTaskForTool).toHaveBeenCalledOnce();
    const [agentName, task, options] = internals.delegator.delegateTaskForTool.mock.calls[0] as [string, string, { subagentId: string; signal?: AbortSignal }];
    expect([agentName, task]).toEqual(['implementer', 'Fix the highlight']);
    expect(options.subagentId).toMatch(/^subagent-/);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(internals.pendingInkInstructions).toEqual([]);

    finish({ success: true, output: 'Highlight fixed in src/ui/selection.ts', status: 'completed' });
    await vi.waitFor(() => expect(internals.pendingInkInstructions).toHaveLength(1));
    const report = internals.pendingInkInstructions[0] as QueuedAgentInstruction;
    expect(report.echoInTranscript).toBe(false);
    expect(report.text).toContain('Lane "selection-highlight" (Fix invisible selection highlight) completed');
    expect(report.text).toContain('Highlight fixed in src/ui/selection.ts');
  });

  it('parks a goal whose lane misses its deadline and preserves the report for resume', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lane-deadline-'));
    const { internals, runtime } = createAgent({ cliLanes: true }, { workspaceRoot });
    runtime.config.network = { timeout: 5 };
    try {
      const goals = new GoalManager(workspaceRoot);
      const { goal } = await goals.createGoal({ objective: 'Fix cart' });
      let finish!: (outcome: ToolActionOutcome) => void;
      internals.delegator.delegateTaskForTool = vi.fn(() => new Promise<ToolActionOutcome>(resolve => { finish = resolve; }));
      await internals.toolManager.execute([laneCall]);
      const lanes = internals.getLaneRuntime();
      const controller = new AbortController();
      const waiting = lanes.collectGoalReports(goal!.goalId, controller.signal);
      try {
        await vi.waitFor(async () => expect((await goals.getSessionSnapshot()).goal).toMatchObject({
          status: 'waiting', stopReason: expect.stringContaining('selection-highlight'),
        }));
        expect((await waiting).join(' ')).toMatch(/still running.*selection-highlight/i);
        finish({ success: true, output: 'Cart passed' });
        await goals.updateGoal({ status: 'active' });
        expect((await lanes.collectGoalReports(goal!.goalId, controller.signal)).join(' ')).toContain('Cart passed');
      } finally { controller.abort(); }
    } finally {
      internals.goalActivityUnsubscribe();
      await fs.remove(workspaceRoot);
    }
  });

  it('keeps the owning goal on a delegated lane after the queue advances', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lane-goal-owner-'));
    const { internals } = createAgent({ cliLanes: true }, { workspaceRoot });
    try {
      const goals = new GoalManager(workspaceRoot);
      const { goal } = await goals.createGoal({ objective: 'Fix cart' });
      await goals.enqueueGoal({ objective: 'Fix slug', source: 'tool' });
      let finish!: (outcome: ToolActionOutcome) => void;
      internals.delegator.delegateTaskForTool = vi.fn(() => new Promise<ToolActionOutcome>(resolve => { finish = resolve; }));
      const [opened] = await internals.toolManager.execute([laneCall]);
      expect(opened.success).toBe(true);
      const lanes = internals.getLaneRuntime();
      expect(lanes.pendingGoalLanes()).toMatchObject([{ goalId: goal!.goalId, status: 'running' }]);
      const waiting = lanes.collectGoalReports(goal!.goalId, new AbortController().signal);
      await goals.updateGoal({ status: 'complete' });
      const addNotification = vi.fn();
      internals.inkRenderer = { addNotification };
      finish({ success: true, output: 'Cart tests passed' });
      expect(await waiting).toEqual([]);
      expect(lanes.pendingGoalLanes()).toEqual([]);
      expect(internals.pendingInkInstructions).toEqual([]);
      expect(addNotification).toHaveBeenCalledWith(expect.stringContaining('Cart tests passed'), { placement: 'transcript' });
    } finally {
      internals.goalActivityUnsubscribe();
      await fs.remove(workspaceRoot);
    }
  });

  it.each([
    ['the experiment is off', { cliLanes: false }, {}],
    ['the experiment is unset', {}, {}],
    ['the session is a protocol session', { cliLanes: true }, { isRpcMode: true }],
  ])('delegates synchronously and advertises no lane option when %s', async (_label, features, runtimeOverrides) => {
    const { internals } = createAgent(features, runtimeOverrides);
    internals.delegator.delegateTaskForTool = vi.fn().mockResolvedValue({ success: true, output: 'ran inline', status: 'completed' });

    expect(advertisedLaneOption(internals)).toBeUndefined();
    const [result] = await internals.toolManager.execute([laneCall]);

    expect(result.output).toBe('ran inline');
    expect(internals.delegator.delegateTaskForTool.mock.calls[0]?.[2]).not.toHaveProperty('subagentId');
    expect(internals.pendingInkInstructions).toEqual([]);
  });
});
