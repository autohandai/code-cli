/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { AgentRunStore } from '../../../src/core/agents/AgentRunStore.js';
import {
  LaneManager, MAX_LANE_EVENTS, MAX_LANE_EVENT_TEXT, MESSAGE_MAIN_TOOL_NAME,
  type Lane, type LaneLifecycleEvent, type LaneManagerOptions, type LaneTaskOptions,
} from '../../../src/core/lanes/LaneManager.js';
import type { ToolActionOutcome } from '../../../src/types.js';

interface PendingTask {
  options: LaneTaskOptions;
  settle: (outcome: ToolActionOutcome) => void;
}

function harness(overrides: Partial<LaneManagerOptions> = {}) {
  let clock = 1_000;
  let nextId = 0;
  const tasks: PendingTask[] = [];
  const published: Lane[][] = [];
  const lifecycle: LaneLifecycleEvent[] = [];
  const toMain: Array<{ lane: Lane; text: string }> = [];
  const deliver = vi.fn(async () => true);
  const cancelRun = vi.fn(async () => true);
  const manager = new LaneManager({
    isEnabled: () => true,
    runTask: (_agent, _task, options) => new Promise<ToolActionOutcome>((resolve) => {
      tasks.push({ options, settle: resolve });
    }),
    runs: new AgentRunStore({ now: () => clock }),
    onChange: lanes => { published.push(lanes); },
    onSettled: () => {},
    deliver,
    cancelRun,
    onLifecycle: event => { lifecycle.push(event); },
    onMessageToMain: (lane, text) => { toMain.push({ lane, text }); },
    now: () => clock,
    createId: () => `lane-run-${++nextId}`,
    ...overrides,
  });
  return {
    manager, tasks, published, lifecycle, toMain, deliver, cancelRun,
    advance: (ms: number) => { clock += ms; },
    latest: () => published.at(-1) ?? [],
  };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  agent_name: 'implementer', task: 'Fix the invisible selection highlight',
  lane_name: 'selection-highlight', lane_description: 'Fix invisible selection highlight', ...overrides,
});

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('LaneManager conversation', () => {
  it('finds a lane by name or run id', () => {
    const h = harness();
    h.manager.open(request());
    expect(h.manager.find('selection-highlight')?.id).toBe('lane-run-1');
    expect(h.manager.find('lane-run-1')?.name).toBe('selection-highlight');
    expect(h.manager.find('SELECTION-HIGHLIGHT')?.id).toBe('lane-run-1');
    expect(h.manager.find('missing')).toBeUndefined();
  });

  it('logs what the lane does, in order, starting with the task it was given', () => {
    const h = harness();
    h.manager.open(request());
    h.manager.recordProgress('lane-run-1', { status: 'thinking' });
    h.manager.recordProgress('lane-run-1', { status: 'thinking' });
    h.manager.recordProgress('lane-run-1', { status: 'assistant', text: 'Looking at the theme tokens.' });
    h.manager.recordProgress('lane-run-1', { status: 'tool', tool: 'read_file' });
    h.manager.recordProgress('lane-run-1', { status: 'tool', tool: 'read_file', output: 'export const selection = "#000";' });
    h.manager.recordProgress('lane-run-1', { status: 'instruction', text: 'Use the accent colour.' });

    const events = h.manager.events('lane-run-1');
    expect(events.map(event => event.kind)).toEqual(['opened', 'thinking', 'assistant', 'tool', 'tool_result', 'instruction']);
    expect(events[0]?.text).toBe('Fix the invisible selection highlight');
    expect(events[3]?.text).toBe('read_file');
    expect(events[4]?.text).toContain('read_file');
    expect(events[4]?.text).toContain('export const selection');
    expect(events.map(event => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('ignores progress for runs that are not lanes', () => {
    const h = harness();
    h.manager.recordProgress('someone-else', { status: 'assistant', text: 'hello' });
    expect(h.manager.events('someone-else')).toEqual([]);
  });

  it('bounds the log and every entry in it', () => {
    const h = harness();
    h.manager.open(request());
    h.manager.recordProgress('lane-run-1', { status: 'assistant', text: 'x'.repeat(MAX_LANE_EVENT_TEXT * 2) });
    for (let index = 0; index < MAX_LANE_EVENTS + 20; index += 1) {
      h.manager.recordProgress('lane-run-1', { status: 'assistant', text: `step ${index}` });
    }
    const events = h.manager.events('lane-run-1');
    expect(events).toHaveLength(MAX_LANE_EVENTS);
    expect(events.at(-1)?.text).toBe(`step ${MAX_LANE_EVENTS + 19}`);
    expect(events.every(event => event.text.length <= MAX_LANE_EVENT_TEXT)).toBe(true);
  });

  it('notifies subscribers of each new event with the lane it belongs to', () => {
    const h = harness();
    const seen: string[] = [];
    const unsubscribe = h.manager.subscribe((lane, event) => { seen.push(`${lane.name}:${event.kind}`); });
    h.manager.open(request());
    h.manager.recordProgress('lane-run-1', { status: 'assistant', text: 'hi' });
    unsubscribe();
    h.manager.recordProgress('lane-run-1', { status: 'assistant', text: 'again' });
    expect(seen).toEqual(['selection-highlight:opened', 'selection-highlight:assistant']);
  });

  it('hands the lane a message_main tool that reaches the main conversation and marks the lane unread', async () => {
    const h = harness();
    h.manager.open(request());
    const tool = h.tasks[0]?.options.runTools?.find(candidate => candidate.definition.name === MESSAGE_MAIN_TOOL_NAME);
    expect(tool).toBeDefined();

    const outcome = await tool!.handle({ message: 'Should the highlight follow the accent colour?' });
    expect(outcome.success).toBe(true);
    expect(h.toMain).toEqual([{ lane: expect.objectContaining({ name: 'selection-highlight' }), text: 'Should the highlight follow the accent colour?' }]);
    expect(h.manager.find('selection-highlight')?.unread).toBe(1);
    expect(h.latest()[0]?.unread).toBe(1);
    expect(h.manager.events('lane-run-1').at(-1)).toMatchObject({ kind: 'to_main', text: 'Should the highlight follow the accent colour?' });
    expect(h.lifecycle.at(-1)).toMatchObject({ type: 'message', direction: 'to_main', message: 'Should the highlight follow the accent colour?' });
  });

  it('rejects an empty or oversized message to main', async () => {
    const h = harness();
    h.manager.open(request());
    const tool = h.tasks[0]!.options.runTools!.find(candidate => candidate.definition.name === MESSAGE_MAIN_TOOL_NAME)!;
    expect((await tool.handle({ message: '   ' })).success).toBe(false);
    expect((await tool.handle({ message: 'x'.repeat(8_001) })).success).toBe(false);
    expect((await tool.handle({})).success).toBe(false);
    expect(h.toMain).toEqual([]);
  });

  it('does not count a message as unread while the user is viewing that lane, and clears unread on view', async () => {
    const h = harness();
    h.manager.open(request());
    const tool = h.tasks[0]!.options.runTools!.find(candidate => candidate.definition.name === MESSAGE_MAIN_TOOL_NAME)!;
    await tool.handle({ message: 'first' });
    expect(h.manager.find('lane-run-1')?.unread).toBe(1);

    expect(h.manager.view('selection-highlight')?.id).toBe('lane-run-1');
    expect(h.manager.viewing()?.id).toBe('lane-run-1');
    expect(h.manager.find('lane-run-1')?.unread ?? 0).toBe(0);
    await tool.handle({ message: 'second' });
    expect(h.manager.find('lane-run-1')?.unread ?? 0).toBe(0);

    h.manager.view(null);
    expect(h.manager.viewing()).toBeUndefined();
    await tool.handle({ message: 'third' });
    expect(h.manager.find('lane-run-1')?.unread).toBe(1);
  });

  it('delivers a message to a running lane through the run, logs it and reports it as a lane message', async () => {
    const h = harness();
    h.manager.open(request());
    const result = await h.manager.message('selection-highlight', 'Use the accent colour.');
    expect(result.ok).toBe(true);
    expect(result.receipt).toContain('selection-highlight');
    expect(h.deliver).toHaveBeenCalledWith('lane-run-1', 'Use the accent colour.');
    expect(h.manager.events('lane-run-1').at(-1)).toMatchObject({ kind: 'to_lane', text: 'Use the accent colour.' });
    expect(h.lifecycle.at(-1)).toMatchObject({ type: 'message', direction: 'to_lane', message: 'Use the accent colour.' });
  });

  it('says plainly when a lane cannot take a message', async () => {
    const h = harness();
    h.manager.open(request());
    expect((await h.manager.message('missing', 'hi')).receipt).toMatch(/No lane named "missing"/);
    expect((await h.manager.message('selection-highlight', '  ')).ok).toBe(false);

    h.deliver.mockResolvedValueOnce(false);
    const refused = await h.manager.message('selection-highlight', 'hi');
    expect(refused.ok).toBe(false);
    expect(h.manager.events('lane-run-1').some(event => event.kind === 'to_lane')).toBe(false);

    h.tasks[0]!.settle({ success: true, output: 'done' });
    await flush();
    const finished = await h.manager.message('selection-highlight', 'one more thing');
    expect(finished.ok).toBe(false);
    expect(finished.receipt).toMatch(/has finished.*open a new lane/i);
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });

  it('cancels a running lane through its run and reports the request', async () => {
    const h = harness();
    h.manager.open(request());
    const result = await h.manager.cancel('selection-highlight');
    expect(result.ok).toBe(true);
    expect(h.cancelRun).toHaveBeenCalledWith('lane-run-1');
    expect(h.lifecycle.at(-1)).toMatchObject({ type: 'cancel-requested' });
    expect(h.manager.events('lane-run-1').at(-1)?.kind).toBe('cancel_requested');

    h.tasks[0]!.settle({ success: false, kind: 'aborted', error: 'cancelled' });
    await flush();
    expect((await h.manager.cancel('selection-highlight')).ok).toBe(false);
  });

  it('reports open and stop with the lane state, elapsed time and tokens', async () => {
    const h = harness();
    h.manager.open(request());
    expect(h.lifecycle[0]).toMatchObject({ type: 'open', lane: expect.objectContaining({ name: 'selection-highlight', status: 'running' }) });
    h.advance(65_000);
    h.tasks[0]!.settle({ success: true, status: 'partial', reason: 'iteration_limit', output: 'Half done.' } as ToolActionOutcome);
    await flush();
    const stop = h.lifecycle.at(-1)!;
    expect(stop).toMatchObject({ type: 'stop', lane: expect.objectContaining({ status: 'partial' }) });
    expect(stop.lane.finishedAt! - stop.lane.startedAt).toBe(65_000);
    expect(h.manager.events('lane-run-1').at(-1)).toMatchObject({ kind: 'settled' });
    expect(h.manager.events('lane-run-1').at(-1)?.text).toContain('Half done.');
  });

  it('drops the log of a lane once it is evicted from the list', async () => {
    const h = harness();
    h.manager.open(request({ lane_name: 'first' }));
    h.tasks[0]!.settle({ success: true, output: 'ok' });
    await flush();
    h.manager.open(request({ lane_name: 'first' }));
    expect(h.manager.events('lane-run-1')).toEqual([]);
    expect(h.manager.events('lane-run-2')[0]?.kind).toBe('opened');
  });

  it('forgets the viewed lane when it is replaced', async () => {
    const h = harness();
    h.manager.open(request());
    h.manager.view('selection-highlight');
    h.tasks[0]!.settle({ success: true, output: 'ok' });
    await flush();
    h.manager.open(request());
    expect(h.manager.viewing()).toBeUndefined();
  });
});
