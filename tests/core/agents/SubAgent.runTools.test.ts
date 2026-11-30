/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { SubAgent, type SubAgentProgress } from '../../../src/core/agents/SubAgent.js';
import type { ActionExecutor } from '../../../src/core/actionExecutor.js';
import { MESSAGE_MAIN_TOOL } from '../../../src/core/lanes/LaneManager.js';
import type { LoadedConfig, ToolActionOutcome } from '../../../src/types.js';

function nativeToolCall(name: string, args: Record<string, unknown>, id = `call-${name}`) {
  return { id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
}

function createAgent(complete: ReturnType<typeof vi.fn>, options: Record<string, unknown> = {}) {
  const executeForTool = vi.fn(async (): Promise<ToolActionOutcome> => ({ success: true, output: 'executor ran' }));
  const agent = new SubAgent({
    name: 'implementer', description: 'Implementer', systemPrompt: 'Do the work.', tools: ['read_file'], path: '/tmp/implementer.md',
  }, {
    getName: () => 'openai', complete,
    getCapabilities: () => ({ nativeToolCalling: true, maxTools: 128 }),
    listModels: async () => [], isAvailable: async () => true, setModel: () => {},
  }, { executeForTool } as unknown as ActionExecutor, {
    clientContext: 'cli', depth: 1, maxDepth: 1,
    featureConfig: { provider: 'openai', features: { codeMode: false } } as LoadedConfig,
    ...options,
  });
  return { agent, executeForTool };
}

describe('SubAgent run-scoped tools', () => {
  it('advertises a run-scoped tool and hands its call to the handler, not the shared executor', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ id: 'ask', created: 0, raw: null, content: '', toolCalls: [nativeToolCall('message_main', { message: 'Which colour?' })] })
      .mockResolvedValue({ id: 'done', created: 0, raw: null, content: 'Done.' });
    const handle = vi.fn(async (): Promise<ToolActionOutcome> => ({ success: true, output: 'Delivered.' }));
    const { agent, executeForTool } = createAgent(complete, { runTools: [{ definition: MESSAGE_MAIN_TOOL, handle }] });

    await expect(agent.run('Fix the highlight.')).resolves.toBe('Done.');

    expect(complete.mock.calls[0][0].tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'message_main' })]));
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ message: 'Which colour?' }));
    expect(executeForTool).not.toHaveBeenCalled();
    const toolMessage = complete.mock.calls[1][0].messages.find((message: { role: string }) => message.role === 'tool');
    expect(toolMessage.content).toContain('Delivered.');
  });

  it('does not offer message_main to a run that was not given it', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'done', created: 0, raw: null, content: 'Done.' });
    const { agent } = createAgent(complete);
    await agent.run('Fix the highlight.');
    expect(complete.mock.calls[0][0].tools ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'message_main' })]));
  });

  it('reports what the model said and each steering message it read', async () => {
    const pending = ['Use the accent colour.'];
    const complete = vi.fn()
      .mockResolvedValueOnce({ id: 'look', created: 0, raw: null, content: 'Looking at the tokens first.', toolCalls: [nativeToolCall('read_file', { path: 'a.ts' })] })
      .mockResolvedValue({ id: 'done', created: 0, raw: null, content: 'Done.' });
    const progress: SubAgentProgress[] = [];
    const { agent } = createAgent(complete, {
      getPendingInstructions: () => pending.splice(0),
      onProgress: (update: SubAgentProgress) => { progress.push(update); },
    });

    await agent.run('Fix the highlight.');

    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'instruction', text: 'Use the accent colour.' }),
      expect.objectContaining({ status: 'assistant', text: 'Looking at the tokens first.' }),
      expect.objectContaining({ status: 'assistant', text: 'Done.' }),
    ]));
    const instructionAt = progress.findIndex(update => update.status === 'instruction');
    const firstAssistantAt = progress.findIndex(update => update.status === 'assistant');
    expect(instructionAt).toBeLessThan(firstAssistantAt);
  });
});
