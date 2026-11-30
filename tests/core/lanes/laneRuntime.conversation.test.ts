/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { AgentRunStore } from '../../../src/core/agents/AgentRunStore.js';
import type { PendingAgentInstruction } from '../../../src/core/agent/PostTurnActionCoordinator.js';
import type { LaneTaskOptions } from '../../../src/core/lanes/LaneManager.js';
import { areLanesAvailable, createLaneRuntime, type LaneRuntimeHost, type LaneViewState } from '../../../src/core/lanes/laneRuntime.js';
import { ToolManager } from '../../../src/core/toolManager.js';
import type { LoadedConfig, ToolActionOutcome } from '../../../src/types.js';

const config = (cliLanes?: boolean): LoadedConfig =>
  ({ configPath: '/fixture/config.json', features: cliLanes === undefined ? {} : { cliLanes } }) as LoadedConfig;

function harness(environment: { config: LoadedConfig; isCommandMode?: boolean; isRpcMode?: boolean; isAcpMode?: boolean } = { config: config(true) }) {
  const settle: Array<(outcome: ToolActionOutcome) => void> = [];
  const options: LaneTaskOptions[] = [];
  const delegateTaskForTool = vi.fn((_agent: string, _task: string, laneOptions?: LaneTaskOptions) => {
    if (laneOptions) options.push(laneOptions);
    return new Promise<ToolActionOutcome>(resolve => { settle.push(resolve); });
  });
  const runs = new AgentRunStore();
  const sendMessage = vi.spyOn(runs, 'sendMessage').mockResolvedValue(true);
  const requestCancel = vi.spyOn(runs, 'requestCancel').mockResolvedValue(true);
  const notifications: string[] = [];
  const views: Array<LaneViewState | null> = [];
  const executeHooks = vi.fn(async () => []);
  const host: LaneRuntimeHost = {
    delegator: { delegateTaskForTool },
    agentRunStore: runs,
    toolManager: new ToolManager({
      executor: async () => ({ success: true }), confirmApproval: vi.fn(),
    } as unknown as ConstructorParameters<typeof ToolManager>[0]),
    inkRenderer: {
      setLanes: () => {},
      addNotification: message => { notifications.push(message); },
      setLaneView: view => { views.push(view); },
    },
    hookManager: { executeHooks },
    sessionManager: { getCurrentSession: () => ({ metadata: { sessionId: 'session-1' } }) },
    pendingInkInstructions: [] as PendingAgentInstruction[],
    inkInstructionResolver: null,
  };
  const runtime = createLaneRuntime(host, environment);
  return { runtime, host, settle, options, sendMessage, requestCancel, notifications, views, executeHooks };
}

const request = { agent_name: 'implementer', task: 'Fix it', lane_name: 'fix-it', lane_description: 'Fix the thing' };
const messageMain = (h: ReturnType<typeof harness>) =>
  h.options[0]!.runTools!.find(tool => tool.definition.name === 'message_main')!;

describe('lanes under ACP', () => {
  it('are available to ACP sessions but still not to plain RPC or command mode', () => {
    expect(areLanesAvailable({ config: config(true), isRpcMode: true, isAcpMode: true })).toBe(true);
    expect(areLanesAvailable({ config: config(false), isRpcMode: true, isAcpMode: true })).toBe(false);
    expect(areLanesAvailable({ config: config(true), isRpcMode: true })).toBe(false);
  });

  it('do not queue a hand-back turn in ACP, where the client receives the lane report itself', async () => {
    const h = harness({ config: config(true), isRpcMode: true, isAcpMode: true });
    h.runtime.open(request);
    h.settle[0]!({ success: true, output: 'Patched' });
    await vi.waitFor(() => expect(h.runtime.find('fix-it')?.status).toBe('completed'));
    expect(h.host.pendingInkInstructions).toEqual([]);
  });
});

describe('lane runtime conversation', () => {
  it('fires lane hooks with the lane, its state and the parent session', async () => {
    const h = harness();
    h.runtime.open(request);
    await h.runtime.message('fix-it', 'Use the accent colour.');
    await messageMain(h).handle({ message: 'Which file?' });
    await h.runtime.cancel('fix-it');
    h.settle[0]!({ success: false, kind: 'aborted', error: 'cancelled' });
    await vi.waitFor(() => expect(h.executeHooks).toHaveBeenCalledWith('lane-stop', expect.anything()));

    const calls = h.executeHooks.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
    expect(calls.map(([event]) => event)).toEqual(['lane-open', 'lane-message', 'lane-message', 'lane-cancel-requested', 'lane-stop']);
    expect(calls[0]![1]).toMatchObject({
      sessionId: 'session-1', laneName: 'fix-it', laneDescription: 'Fix the thing', laneAgent: 'implementer',
      laneStatus: 'running', laneElapsedMs: expect.any(Number),
    });
    expect(calls[1]![1]).toMatchObject({ laneMessage: 'Use the accent colour.', laneMessageDirection: 'to_lane' });
    expect(calls[2]![1]).toMatchObject({ laneMessage: 'Which file?', laneMessageDirection: 'to_main' });
    expect(calls[4]![1]).toMatchObject({ laneStatus: 'cancelled' });
  });

  it('keeps working when a lane hook throws', async () => {
    const h = harness();
    h.executeHooks.mockRejectedValue(new Error('hook broke'));
    expect(h.runtime.open(request).success).toBe(true);
    expect((await h.runtime.message('fix-it', 'hello')).ok).toBe(true);
  });

  it('delivers to the lane through its agent run and cancels through it', async () => {
    const h = harness();
    h.runtime.open(request);
    const id = h.runtime.find('fix-it')!.id;
    expect((await h.runtime.message('fix-it', 'hello')).ok).toBe(true);
    expect(h.sendMessage).toHaveBeenCalledWith(id, 'hello');
    expect((await h.runtime.cancel('fix-it')).ok).toBe(true);
    expect(h.requestCancel).toHaveBeenCalledWith(id);
  });

  it('shows a lane message in main, tagged with the lane name', async () => {
    const h = harness();
    h.runtime.open(request);
    await messageMain(h).handle({ message: 'Which file?' });
    expect(h.notifications).toContain('Lane fix-it: Which file?');
  });

  it('renders the viewed lane and keeps the view current as the lane works, then clears it on return to main', () => {
    const h = harness();
    h.runtime.open(request);
    const viewed = h.runtime.view('fix-it');
    expect(viewed?.name).toBe('fix-it');
    expect(h.views.at(-1)?.lane.name).toBe('fix-it');
    expect(h.views.at(-1)?.events.map(event => event.kind)).toEqual(['opened']);

    h.runtime.recordProgress(viewed!.id, { status: 'assistant', text: 'Reading the theme.' });
    expect(h.views.at(-1)?.events.at(-1)).toMatchObject({ kind: 'assistant', text: 'Reading the theme.' });

    h.runtime.view(null);
    expect(h.views.at(-1)).toBeNull();
    const count = h.views.length;
    h.runtime.recordProgress(viewed!.id, { status: 'assistant', text: 'Still going.' });
    expect(h.views).toHaveLength(count);
  });

  it('clears the view when the lane in view is replaced by a new lane of the same name', async () => {
    const h = harness();
    h.runtime.open(request);
    h.runtime.view('fix-it');
    h.settle[0]!({ success: true, output: 'done' });
    await vi.waitFor(() => expect(h.runtime.find('fix-it')?.status).toBe('completed'));
    h.runtime.open(request);
    expect(h.runtime.viewing()).toBeUndefined();
    expect(h.views.at(-1)).toBeNull();
  });

  it('does not touch the view while no lane is in view', () => {
    const h = harness();
    h.runtime.open(request);
    h.runtime.recordProgress(h.runtime.find('fix-it')!.id, { status: 'assistant', text: 'working' });
    expect(h.views).toEqual([]);
  });

  it('refuses to view a lane that does not exist and leaves the current view alone', () => {
    const h = harness();
    h.runtime.open(request);
    h.runtime.view('fix-it');
    expect(h.runtime.view('missing')).toBeUndefined();
    expect(h.runtime.viewing()?.name).toBe('fix-it');
  });
});
