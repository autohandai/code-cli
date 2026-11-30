/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentDelegator } from '../../../src/core/agents/AgentDelegator.js';
import { AgentRegistry } from '../../../src/core/agents/AgentRegistry.js';
import type { ActionExecutor } from '../../../src/core/actionExecutor.js';
import { MESSAGE_MAIN_TOOL } from '../../../src/core/lanes/LaneManager.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import type { ToolActionOutcome } from '../../../src/types.js';

afterEach(() => { vi.restoreAllMocks(); });

const call = (name: string, args: Record<string, unknown>) => ({ id: name, created: 0, raw: null, content: '',
  toolCalls: [{ id: `call-${name}`, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }] });

describe('AgentDelegator run-scoped tools', () => {
  it('gives the delegated run its own tools and keeps them out of nested runs', async () => {
    const registry = AgentRegistry.getInstance();
    vi.spyOn(registry, 'loadAgents').mockResolvedValue();
    vi.spyOn(registry, 'getAgent').mockImplementation(name => ({
      name, description: name, systemPrompt: name, path: `/tmp/${name}.md`,
      tools: name === 'implementer' ? ['read_file', 'delegate_task'] : ['read_file'],
    }));
    const complete = vi.fn()
      .mockResolvedValueOnce(call('message_main', { message: 'Which colour?' }))
      .mockResolvedValueOnce(call('delegate_task', { agent_name: 'helper', task: 'look' }))
      .mockResolvedValueOnce({ id: 'helper', created: 0, raw: null, content: 'Helper done.' })
      .mockResolvedValue({ id: 'done', created: 0, raw: null, content: 'Done.' });
    const llm: LLMProvider = {
      getName: () => 'openai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    };
    const handle = vi.fn(async (): Promise<ToolActionOutcome> => ({ success: true, output: 'Delivered.' }));
    const delegator = new AgentDelegator(llm, { executeForTool: vi.fn() } as unknown as ActionExecutor, {
      maxDepth: 3, confirmApproval: async () => true,
    });

    const result = await delegator.delegateTaskForTool('implementer', 'Fix it', { runTools: [{ definition: MESSAGE_MAIN_TOOL, handle }] });

    expect(result).toMatchObject({ success: true, output: 'Done.' });
    expect(handle).toHaveBeenCalledOnce();
    const toolNames = (index: number) => (complete.mock.calls[index]?.[0].tools ?? []).map((tool: { name: string }) => tool.name);
    expect(toolNames(0)).toContain('message_main');
    expect(toolNames(2)).not.toContain('message_main');
  });
});
