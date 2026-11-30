/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { deliverAgentTargetMessage, listAgentMessageTargets } from '../../../src/core/agent/AgentMessageTargets.js';
import { handleAgentInkSubmittedInstruction } from '../../../src/core/agent/AgentUIRuntime.js';
import type { Lane } from '../../../src/core/lanes/LaneManager.js';

const lane: Lane = {
  id: 'subagent-lane-1', name: 'selection-highlight', description: 'Fix the highlight',
  agentName: 'implementer', status: 'running', startedAt: 0,
};

function laneRuntime(viewing?: Lane) {
  return {
    list: () => [lane],
    viewing: () => viewing,
    message: vi.fn(async (reference: string, message: string) => ({
      ok: true, lane, receipt: `Message sent to lane ${reference === lane.id ? lane.name : reference}; ${message.length} chars.`,
    })),
  };
}

function targetHost(runtime = laneRuntime()) {
  const runs = [
    { id: lane.id, source: 'delegate', name: 'implementer', task: 'Fix', status: 'running', startedAt: 0, updatedAt: 0, cancellable: true, messageable: true },
    { id: 'subagent-2', source: 'delegate', name: 'reviewer', task: 'Review', status: 'running', startedAt: 0, updatedAt: 0, cancellable: true, messageable: true },
  ];
  return {
    agentRunStore: { getSnapshot: () => ({ runs, updatedAt: 0 }), sendMessage: vi.fn().mockResolvedValue(true) },
    laneRuntime: runtime,
  } as never as Parameters<typeof deliverAgentTargetMessage>[0] & { agentRunStore: { sendMessage: ReturnType<typeof vi.fn> }; laneRuntime: ReturnType<typeof laneRuntime> };
}

describe('lanes as message targets', () => {
  it('addresses a lane by its lane name, and other runs as before', () => {
    const targets = listAgentMessageTargets(targetHost());
    expect(targets.map(target => target.alias)).toEqual(['selection-highlight', 'reviewer']);
    expect(targets[0]?.label).toBe('lane selection-highlight');
  });

  it('sends :lane-name messages through the lane, so the lane sees and logs them', async () => {
    const h = targetHost();
    const delivery = await deliverAgentTargetMessage(h, ':selection-highlight use the accent colour');
    expect(h.laneRuntime.message).toHaveBeenCalledWith(lane.id, 'use the accent colour');
    expect(h.agentRunStore.sendMessage).not.toHaveBeenCalled();
    expect(delivery).toMatchObject({ ok: true, receipt: expect.stringContaining('selection-highlight') });
  });
});

function submitHost(runtime: ReturnType<typeof laneRuntime>) {
  return {
    isInstructionActive: false,
    parseSlashCommand: (input: string) => ({ command: input.trim().split(/\s+/)[0] ?? '', args: [] }),
    handleSlashCommand: vi.fn().mockResolvedValue(null),
    executeImmediateShellCommand: vi.fn(),
    laneRuntime: runtime,
    agentRunStore: { getSnapshot: () => ({ runs: [], updatedAt: 0 }), sendMessage: vi.fn() },
    inkRenderer: {
      addUserMessage: vi.fn(), addAssistantMessage: vi.fn(), addQueuedInstruction: vi.fn(), addNotification: vi.fn(),
      isRunning: () => true, isDuplicateQueuedInstruction: () => false,
    },
    inkInstructionResolver: null,
  };
}

describe('the composer while a lane is in view', () => {
  it('sends a plain message to the viewed lane instead of the main conversation', async () => {
    const runtime = laneRuntime(lane);
    const host = submitHost(runtime);
    await handleAgentInkSubmittedInstruction(host as never, 'use the accent colour');
    expect(runtime.message).toHaveBeenCalledWith(lane.id, 'use the accent colour');
    expect(host.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
    expect(host.inkRenderer.addUserMessage).not.toHaveBeenCalled();
  });

  it('tells the user when the viewed lane cannot take the message', async () => {
    const runtime = laneRuntime(lane);
    runtime.message.mockResolvedValueOnce({ ok: false, lane, receipt: 'Lane selection-highlight has finished.' });
    const host = submitHost(runtime);
    await handleAgentInkSubmittedInstruction(host as never, 'one more thing');
    expect(host.inkRenderer.addNotification).toHaveBeenCalledWith('Lane selection-highlight has finished.');
  });

  it('still runs slash commands while a lane is in view', async () => {
    const runtime = laneRuntime(lane);
    const host = submitHost(runtime);
    host.isInstructionActive = false;
    await handleAgentInkSubmittedInstruction(host as never, '/lanes');
    expect(runtime.message).not.toHaveBeenCalled();
  });

  it('sends to main as usual when no lane is in view', async () => {
    const runtime = laneRuntime(undefined);
    const host = submitHost(runtime);
    await handleAgentInkSubmittedInstruction(host as never, 'run the tests');
    expect(runtime.message).not.toHaveBeenCalled();
    expect(host.inkRenderer.addQueuedInstruction).toHaveBeenCalledWith('run the tests');
  });
});
