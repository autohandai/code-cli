/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { SubAgent } from '../../../src/core/agents/SubAgent.js';
import { AgentRegistry, type AgentDefinition } from '../../../src/core/agents/AgentRegistry.js';
import type { LLMProvider } from '../../../src/providers/LLMProvider.js';
import type { ActionExecutor } from '../../../src/core/actionExecutor.js';
import { PermissionManager } from '../../../src/permissions/PermissionManager.js';
import type { ToolAuthorizationOptions, ToolManager } from '../../../src/core/toolManager.js';
import type { FunctionDefinition, LoadedConfig } from '../../../src/types.js';

function nativeToolCall(name: string, args: Record<string, unknown>, id = `call-${name}`) {
  return {
    id,
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  };
}

describe('SubAgent', () => {
  it('caps a native child request while retaining discovery and the requested tool when code mode is disabled', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'bounded', created: 0, raw: null, content: 'Reviewed.' });
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Inspect assigned source.', tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'openai', complete,
      getCapabilities: () => ({ nativeToolCalling: true, maxTools: 128 }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      featureConfig: { provider: 'openai', features: { codeMode: false } } as LoadedConfig,
    });
    const definitions: FunctionDefinition[] = [
      ...Array.from({ length: 140 }, (_, index) => ({ name: `fixture_${index}`, description: 'Inspect source.' })),
      { name: 'tool_search', description: 'Discover available tools.' },
      { name: 'read_file', description: 'Read the assigned source.' },
    ];
    const internals = agent as unknown as { toolManager: { toFunctionDefinitions(): FunctionDefinition[] } };
    vi.spyOn(internals.toolManager, 'toFunctionDefinitions').mockReturnValue(definitions);
    await expect(agent.run('Use fixture_139 and read_file to inspect the source.')).resolves.toBe('Reviewed.');
    const sent = complete.mock.calls[0][0].tools;
    expect(sent).toHaveLength(128);
    expect(sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'tool_search' }),
      expect.objectContaining({ name: 'read_file' }),
      expect.objectContaining({ name: 'fixture_139' }),
    ]));
  });

  it('retains a newly discovered child tool within the next native request budget', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ id: 'discovery', created: 0, raw: null, content: '',
      toolCalls: [nativeToolCall('tool_search', { query: 'fixture_139' })],
    }).mockResolvedValue({ id: 'reviewed', created: 0, raw: null, content: 'Reviewed.' });
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Inspect assigned source.', tools: ['read_file', 'tool_search'], path: '/tmp/reader.md',
    }, {
      getName: () => 'openai', complete,
      getCapabilities: () => ({ nativeToolCalling: true, maxTools: 128 }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      featureConfig: { provider: 'openai', features: { codeMode: false } } as LoadedConfig,
    });
    const definitions: FunctionDefinition[] = [
      ...Array.from({ length: 140 }, (_, index) => ({ name: `fixture_${index}`, description: 'Inspect source.' })),
      { name: 'tool_search', description: 'Discover available tools.' },
    ];
    const internals = agent as unknown as { toolManager: Pick<ToolManager, 'toFunctionDefinitions' | 'execute'> };
    vi.spyOn(internals.toolManager, 'toFunctionDefinitions').mockReturnValue(definitions);
    vi.spyOn(internals.toolManager, 'execute').mockResolvedValue([
      { tool: 'tool_search', success: true, output: '{"name":"fixture_139","description":"Inspect source."}' },
    ]);
    await expect(agent.run('Discover a suitable tool, then inspect the source.')).resolves.toBe('Reviewed.');
    expect(complete).toHaveBeenCalledTimes(2);
    const [first, next] = complete.mock.calls.map(([request]) => request.tools);
    expect(first).toHaveLength(128);
    expect(first).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'fixture_139' })]));
    expect(next).toHaveLength(128);
    expect(next).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'tool_search' }), expect.objectContaining({ name: 'fixture_139' }),
    ]));
  });

  it('sends the bounded command observation instead of raw display output to the child provider', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ id: 'command', created: 0, raw: null, content: '',
      toolCalls: [nativeToolCall('run_command', { command: 'seq 1 400000' })],
    }).mockResolvedValue({ id: 'result', created: 0, raw: null, content: '400000' });
    const executeForTool = vi.fn().mockResolvedValue({
      success: true, output: 'RAW_DISPLAY_ONLY '.repeat(10_000), modelOutput: 'Bounded command result: 400000',
    });
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Inspect assigned source.', tools: ['run_command'], path: '/tmp/reader.md',
    }, {
      getName: () => 'openai', complete,
      getCapabilities: () => ({ nativeToolCalling: true, maxTools: 128 }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1, confirmApproval: async () => true,
      featureConfig: { provider: 'openai', features: { codeMode: false } } as LoadedConfig,
    });
    await expect(agent.run('Run the command and report the last number.')).resolves.toBe('400000');
    expect(executeForTool).toHaveBeenCalledOnce();
    const observation = complete.mock.calls[1][0].messages.find((message: { role: string }) => message.role === 'tool');
    expect(observation?.content).toBe('Bounded command result: 400000');
    expect(JSON.stringify(complete.mock.calls[1][0])).not.toContain('RAW_DISPLAY_ONLY');
  });

  it.each(['task', 'tool output'])('refuses an oversized %s before sending a child request beyond the configured context window', async source => {
    const complete = vi.fn(async (_request: Parameters<LLMProvider['complete']>[0]) => ({
      id: 'fixture', created: 0, raw: null, content: '',
      toolCalls: [nativeToolCall('read_file', { path: 'large.txt' })],
    }));
    const large = 'Long context content. '.repeat(20_000);
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Inspect assigned source.', tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'custom:fixture', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: true, output: large }) } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      featureConfig: {
        provider: 'custom:fixture', features: { codeMode: false }, customProviders: { fixture: {
          id: 'fixture', displayName: 'Fixture', apiFormat: 'openai-compatible', apiKeyRequired: false,
          baseUrl: 'http://127.0.0.1:1', model: 'fixture', contextWindow: 8192,
        } },
      } as LoadedConfig,
    });
    await expect(agent.run(source === 'task' ? large : 'Read large.txt.')).rejects.toThrow('configured context limit');
    expect(complete).toHaveBeenCalledTimes(source === 'task' ? 0 : 1);
    if (source === 'tool output') expect(complete.mock.calls[0][0]).toMatchObject({ maxTokens: 2048 });
  });

  it('uses compact scripts and local schema discovery without escaping its tool allowlist', async () => {
    const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
    const executeForTool = vi.fn(async () => ({ success: true as const, output: 'verified file' }));
    const replies = [
      { content: '', toolCalls: [nativeToolCall('tool_search', { query: 'read_file write_file' })] },
      { content: 'The discovered schema permits reading the assigned file.', toolCalls: [nativeToolCall('run_tool_script', {
        script: "const read = await tools.read_file({path:'a.ts'}); let refused = false; try { await tools.write_file({path:'a.ts',contents:'x'}); } catch { refused = true; } return {value:read.output,refused};",
      })] },
      { content: 'Verified.' },
    ];
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Inspect assigned source.', tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'custom:fixture',
      complete: async request => { requests.push(request); return { id: 'fixture', created: 0, raw: null, ...replies.shift()! }; },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      featureConfig: { provider: 'custom:fixture' } as LoadedConfig,
    });
    await expect(agent.run('Inspect a.ts')).resolves.toBe('Verified.');
    expect(requests.map(request => request.tools?.map(tool => tool.name))).toEqual([
      ['run_tool_script', 'tool_search'], ['run_tool_script', 'tool_search'], ['run_tool_script', 'tool_search'],
    ]);
    const discovery = requests[1].messages.find(message => message.role === 'tool');
    expect(String(discovery?.content)).toContain('"parameters"');
    expect(String(discovery?.content)).toContain('read_file');
    expect(String(discovery?.content)).not.toContain('write_file');
    const output = requests[2].messages.find(message => message.role === 'tool' && message.name === 'run_tool_script');
    expect(String(output?.content)).toContain('verified file');
    expect(String(output?.content)).toContain('"refused": true');
    expect(executeForTool).toHaveBeenCalledTimes(1);
    expect(requests[0].messages[0].content).not.toContain('read_file(');
    expect(requests[0].messages[0].content).not.toContain('tools.write_file(');
    expect(requests[2].messages.filter(message => message.role === 'system')).toHaveLength(1);
  });

  it('shows a writer the allowed script calls for writes and goal completion', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'fixture', created: 0, raw: null, content: 'Ready.' });
    const agent = new SubAgent({
      name: 'writer', description: 'Writer', systemPrompt: 'Verify assigned work.',
      tools: ['write_file', 'update_goal'], path: '/fixture/writer.md',
    }, {
      getName: () => 'autohandai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      featureConfig: { features: { codeMode: true, slashGoal: true } } as LoadedConfig,
    });
    await agent.run('Check readiness.');
    const prompt = complete.mock.calls[0][0].messages[0].content;
    expect(prompt).toContain('tools.write_file({ path, contents })');
    expect(prompt).toContain("tools.update_goal({ status: 'complete', completion_evidence })");
    expect(prompt).toContain("status: 'passed' | 'failed' | 'notRun'");
  });

  it.each([true, false])('preserves user scope and uses plain-text startup output (native tools: %s)', async nativeToolCalling => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai',
      complete: async request => {
        requests.push(request);
        return { id: 'review', created: 0, raw: null, content: nativeToolCalling ? 'Reviewed.' : '{"finalResponse":"Reviewed."}' };
      },
      getCapabilities: () => ({ nativeToolCalling }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      workspaceRoot: '/selected-repo', userRequest: 'Review payments. Do not edit files.',
    });
    try {
      await expect(agent.run('Inspect payment validation.')).resolves.toBe('Reviewed.');
      expect(requests[0].messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('/selected-repo') });
      expect(requests[0].messages.filter(message => message.role === 'user')).toEqual([
        { role: 'user', content: 'Original user request:\nReview payments. Do not edit files.' },
        { role: 'user', content: 'Inspect payment validation.' },
      ]);
      const output = log.mock.calls.flat().join('\n');
      expect(output).toContain("Sub-agent 'reader'");
      expect(output).not.toMatch(/\p{Extended_Pictographic}/u);
    } finally {
      log.mockRestore();
    }
  });

  it('gives a delegated agent its declared skills and a working skill tool when a registry is provided', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
    const skill = (name: string, body: string) => ({ name, description: `${name} help`, body, path: `/s/${name}`, source: 'builtin' as const, isActive: false });
    const skillsRegistry = {
      list: [skill('systematic-debugging', 'Reproduce before fixing.'), skill('pull-request-review', 'Read the whole diff.')],
      listSkills() { return this.list; },
      getSkill(name: string) { return this.list.find((entry) => entry.name === name) ?? null; },
    };
    let turn = 0;
    const agent = new SubAgent({
      name: 'debugger', description: 'Debug', systemPrompt: 'Find the bug.',
      tools: ['read_file', 'skill'], path: '/tmp/debugger.md', skills: ['systematic-debugging'],
    }, {
      getName: () => 'autohandai',
      complete: async request => {
        requests.push(request);
        turn += 1;
        if (turn === 1) {
          return { id: 'r1', created: 0, raw: null, content: '', toolCalls: [nativeToolCall('skill', { command: 'activate', name: 'pull-request-review' })] };
        }
        if (turn === 2) {
          // A reflection accompanies the second call so the loop guard lets it run.
          return { id: 'r2', created: 0, raw: null, content: 'The review skill covers this task; the debugging skill is no longer needed.', toolCalls: [nativeToolCall('skill', { command: 'deactivate', name: 'systematic-debugging' }, 'call-deactivate')] };
        }
        return { id: 'r3', created: 0, raw: null, content: 'Diagnosed.' };
      },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1, skillsRegistry });
    const skillText = (index: number) => String(requests[index].messages
      .filter(message => message.role === 'user' && String(message.content).includes('<!-- subagent-skills -->')).at(-1)?.content);
    try {
      await expect(agent.run('Why does login fail?')).resolves.toBe('Diagnosed.');
      expect(skillText(0)).toContain('### Skill: systematic-debugging\nReproduce before fixing.');
      expect(skillText(0)).toContain('- **pull-request-review**: pull-request-review help');
      expect(String(requests[0].messages[0].content)).toContain('skill(');
      const toolResult = requests[1].messages.find((message) => message.role === 'tool');
      expect(String(toolResult?.content)).toContain('Activated skill: pull-request-review\n\nRead the whole diff.');
      expect(skillText(1)).toContain('### Skill: pull-request-review\nRead the whole diff.');
      expect(skillText(2)).not.toContain('### Skill: systematic-debugging');
      expect(skillText(2)).toContain('- **systematic-debugging**: systematic-debugging help');
      expect(requests[2].messages[0]).toEqual(requests[0].messages[0]);
      expect(requests[2].messages.filter(message => message.role === 'system')).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });

  it('charges every sub-agent request to the shared run budget and stops when it is spent', async () => {
    const { RunBudget, RunBudgetExceededError } = await import('../../../src/core/agent/RunBudget.js');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const budget = new RunBudget({ maxRequests: 2 });
    budget.recordRequest(); // the lead already spent one
    let turn = 0;
    const agent = new SubAgent({
      name: 'worker', description: 'Work', systemPrompt: 'Work.', tools: ['read_file'], path: '/tmp/worker.md',
    }, {
      getName: () => 'autohandai',
      complete: async () => {
        turn += 1;
        if (turn === 1) return { id: 'r1', created: 0, raw: null, content: '', usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
          toolCalls: [nativeToolCall('read_file', { path: 'a.ts' })] };
        return { id: 'r2', created: 0, raw: null, content: 'Read it.' };
      },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: true, output: 'contents' }) } as unknown as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1, runBudget: budget });
    try {
      await expect(agent.run('Read a.ts')).rejects.toBeInstanceOf(RunBudgetExceededError);
      expect(turn).toBe(1);
      expect(budget.status()).toMatchObject({ requests: 2, tokens: 10 });
    } finally {
      log.mockRestore();
    }
  });

  it('does not advertise the skill tool to a delegated agent without a registry', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
    const agent = new SubAgent({
      name: 'plain', description: 'Plain', systemPrompt: 'Work.', tools: ['*'], path: '/tmp/plain.md',
    }, {
      getName: () => 'autohandai',
      complete: async request => { requests.push(request); return { id: 'r', created: 0, raw: null, content: 'Done.' }; },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1 });
    try {
      await agent.run('Go.');
      expect((requests[0].tools ?? []).map((tool) => tool.function?.name ?? (tool as { name?: string }).name)).not.toContain('skill');
    } finally {
      log.mockRestore();
    }
  });

  it('provides installed role names to a child that may delegate further', async () => {
    const roster = vi.spyOn(AgentRegistry.getInstance(), 'getAllAgents').mockReturnValue([{
      name: 'security-reviewer', description: 'Review trust boundaries.', systemPrompt: 'Review security.',
      tools: ['read_file'], path: '/tmp/security-reviewer.md', source: 'builtin',
    }]);
    const complete = vi.fn(async () => ({ content: 'Verified.' }));
    try {
      const agent = new SubAgent({
        name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
        tools: ['read_file'], path: '/tmp/reader.md',
      }, {
        getName: () => 'autohandai', complete,
        getCapabilities: () => ({ nativeToolCalling: true }),
        listModels: async () => [], isAvailable: async () => true, setModel: () => {},
      }, { executeForTool: vi.fn() } as unknown as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 3 });
      await agent.run('Review security.');
      expect(complete.mock.calls[0]?.[0].messages[0].content).toContain('security-reviewer');
      expect(complete.mock.calls[0]?.[0].messages[0].content).toContain('Review trust boundaries.');
    } finally {
      roster.mockRestore();
    }
  });

  it('does not advertise parent-only operations or depth-exhausted delegation to wildcard children', async () => {
    const complete = vi.fn(async () => ({ content: 'Verified.' }));
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['*'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: vi.fn() } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 3, maxDepth: 3,
      getToolDefinitions: () => [{ name: 'mcp__server__read', description: 'Parent MCP connection' }],
    });

    await agent.run('Inspect source.');
    const toolNames = complete.mock.calls[0]?.[0].tools.map(tool => tool.name);
    expect(toolNames).toContain('read_file');
    expect(toolNames).not.toEqual(expect.arrayContaining(['delegate_task']));
    for (const unsupported of ['delegate_parallel', 'create_team', 'add_teammate', 'task_stop', 'skill', 'sleep', 'install_mcp_server', 'mcp__server__read']) {
      expect(toolNames).not.toContain(unsupported);
    }
  });

  it('delivers teammate instructions before the next provider request', async () => {
    const pending = ['Stay read-only.'];
    const observedInstructions: string[][] = [];
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai',
      complete: async request => {
        observedInstructions.push(request.messages.filter(message => message.role === 'user').map(message => String(message.content)));
        if (observedInstructions.length === 1) {
          pending.push('Focus on tests.');
          return { content: '', toolCalls: [nativeToolCall('read_file', { path: 'package.json' })] };
        }
        return { content: 'Verified.' };
      },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: true, output: 'package contents' }) } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1, getPendingInstructions: () => pending.splice(0),
    });

    await agent.run('Read package.json');
    expect(observedInstructions).toEqual([
      ['Read package.json', 'Stay read-only.'],
      ['Read package.json', 'Stay read-only.', 'Focus on tests.'],
    ]);
    expect(pending).toEqual([]);
  });

  it.each([true, false])('consumes messages arriving during the final response before completing (native=%s)', async nativeToolCalling => {
    const pending: string[] = [];
    const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.', tools: [], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai',
      complete: async request => {
        requests.push(request);
        if (requests.length === 1) pending.push('Also review the test evidence.');
        const response = requests.length === 1 ? 'Initial answer.' : 'Follow-up reviewed.';
        return { content: nativeToolCalling ? response : JSON.stringify({ finalResponse: response }) };
      },
      getCapabilities: () => ({ nativeToolCalling }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1, getPendingInstructions: () => pending.splice(0),
    });
    await expect(agent.run('Review source.')).resolves.toBe('Follow-up reviewed.');
    expect(requests).toHaveLength(2);
    expect(requests[1].messages).toContainEqual({ role: 'user', content: 'Also review the test evidence.' });
  });

  it('does not reset the iteration budget when messages keep arriving at completion', async () => {
    const pending: string[] = [];
    const complete = vi.fn(async () => {
      pending.push('One more thing.');
      return { content: 'Done.' };
    });
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Read.', tools: [], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1, getPendingInstructions: () => pending.splice(0),
    });
    await expect(agent.run('Read')).resolves.toContain('Partial result: iteration limit reached');
    expect(complete).toHaveBeenCalledTimes(30);
    expect(agent.getCompletionState()).toEqual({ status: 'partial', reason: 'iteration_limit' });
  });

  it('publishes tool progress and cumulative token usage for the live run inspector', async () => {
    const onProgress = vi.fn();
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: '', toolCalls: [nativeToolCall('read_file', { path: 'package.json' })],
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, cacheReadTokens: 1 } })
      .mockResolvedValueOnce({ content: 'Verified.', usage: {
        promptTokens: 4, completionTokens: 5, totalTokens: 9, cacheReadTokens: 2, cacheWriteTokens: 1,
      } });
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: true, output: 'package contents' }) } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1, onProgress,
    });

    await agent.run('Read package.json');
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ status: 'tool', tool: 'read_file' }));
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12, cacheReadTokens: 3, cacheWriteTokens: 1 },
    }));
  });

  it('reports iteration exhaustion as partial work instead of discarding observations or claiming completion', async () => {
    let iteration = 0;
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai',
      complete: async () => ({
        content: '{"reflection":"The previous file was checked; a different file remains."}',
        toolCalls: [nativeToolCall('read_file', { path: `file-${++iteration}.ts` })],
      }),
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: true, output: `contents ${iteration}` }) } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
    });

    await expect(agent.run('Keep reading')).resolves.toContain('contents 29');
    expect(agent.getCompletionState()).toEqual({ status: 'partial', reason: 'iteration_limit' });
  });

  it('does not accept a progress update as the delegated task result', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'verified source' });
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: 'I will inspect the source now.' })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [nativeToolCall('read_file', { path: 'src/index.ts' }, 'call-read')],
      })
      .mockResolvedValueOnce({ content: 'Inspection completed with verified evidence.' });
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
    });

    try {
      await expect(agent.run('Inspect src/index.ts')).resolves.toBe('Inspection completed with verified evidence.');
      expect(complete).toHaveBeenCalledTimes(3);
      expect(executeForTool).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it('preserves a truncated fragment for a bounded replacement attempt', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: 'Partial delegated result.', finishReason: 'length' as const })
      .mockResolvedValueOnce({ content: 'Complete delegated result.' });
    const agent = new SubAgent({
      name: 'writer', description: 'Write result', systemPrompt: 'Produce a complete result.',
      tools: [], path: '/tmp/writer.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1 });

    try {
      await expect(agent.run('Write the result')).resolves.toBe('Complete delegated result.');
      expect(complete.mock.calls[1]?.[0]?.messages).toContainEqual({
        role: 'assistant',
        content: 'Partial delegated result.',
      });
    } finally {
      log.mockRestore();
    }
  });

  it('fails explicitly after bounded consecutive truncation repairs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: 'First fragment.', finishReason: 'length' as const })
      .mockResolvedValueOnce({ content: 'Second fragment.', finishReason: 'length' as const })
      .mockResolvedValueOnce({ content: 'Third fragment.', finishReason: 'length' as const })
      .mockResolvedValueOnce({ content: 'Unreachable complete result.' });
    const agent = new SubAgent({
      name: 'writer', description: 'Write result', systemPrompt: 'Produce a complete result.',
      tools: [], path: '/tmp/writer.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1 });

    try {
      await expect(agent.run('Write the result')).rejects.toThrow(/truncated 3 consecutive responses/i);
      expect(complete).toHaveBeenCalledTimes(3);
      const secondRecoveryNote = (complete.mock.calls[2]?.[0]?.messages as Array<{ role: string; content: string }>)
        .filter((message) => message.role === 'user' && message.content.includes('Recovery'))
        .at(-1);
      expect(secondRecoveryNote?.content).toContain('Recovery 2/3');
    } finally {
      log.mockRestore();
    }
  });

  it('rejects reasoning-only output instead of exposing it as a delegated result', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: '{"thought":"I still need to verify the result."}' })
      .mockResolvedValueOnce({ content: 'Verified delegated result.' });
    const agent = new SubAgent({
      name: 'reviewer', description: 'Review result', systemPrompt: 'Verify before answering.',
      tools: [], path: '/tmp/reviewer.md',
    }, {
      getName: () => 'legacy', complete,
      getCapabilities: () => ({ nativeToolCalling: false }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, { clientContext: 'cli', depth: 1, maxDepth: 1 });

    try {
      await expect(agent.run('Review the result')).resolves.toBe('Verified delegated result.');
      expect(complete).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });

  it('includes context queued by a progress hook in the immediately following provider request', async () => {
    const pending: string[] = [];
    let queued = false;
    const complete = vi.fn(async () => ({ content: 'Verified.' }));
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Read.', tools: [], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      getPendingInstructions: () => pending.splice(0),
      onProgress: async () => { if (!queued) { queued = true; pending.push('Check the policy.'); } },
    });
    await expect(agent.run('Read')).resolves.toBe('Verified.');
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]?.[0].messages).toContainEqual({ role: 'user', content: 'Check the policy.' });
  });

  it('honours cancellation from a progress hook before starting the provider', async () => {
    const controller = new AbortController();
    const complete = vi.fn(async () => ({ content: 'Must not start.' }));
    const agent = new SubAgent({
      name: 'reader', description: 'Reader', systemPrompt: 'Read.', tools: [], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, {} as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      onProgress: async () => { controller.abort(); },
    });
    await expect(agent.run('Read', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(complete).not.toHaveBeenCalled();
  });

  it('does not execute proposed tools after the parent aborts during a provider request', async () => {
    const controller = new AbortController();
    const executeForTool = vi.fn().mockResolvedValue({ success: true });
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai',
      complete: async () => {
        controller.abort();
        return { content: '', toolCalls: [nativeToolCall('read_file', { path: 'package.json' })] };
      },
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
    });

    await expect(agent.run('Read package.json', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(executeForTool).not.toHaveBeenCalled();
  });

  it('forwards parent cancellation to native requests and nested tool execution', async () => {
    const signal = new AbortController().signal;
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: '', toolCalls: [nativeToolCall('read_file', { path: 'package.json' })] })
      .mockResolvedValueOnce({ content: 'Verified package.' });
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'package contents' });
    const agent = new SubAgent({
      name: 'reader', description: 'Read source', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md',
    }, {
      getName: () => 'autohandai', complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
    });

    await expect(agent.run('Read package.json', { signal })).resolves.toBe('Verified package.');

    expect(complete.mock.calls.every(([request]) => request.signal === signal)).toBe(true);
    expect(executeForTool).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'read_file' }), expect.objectContaining({ signal }),
    );
  });

  it('does not send native tool schemas to providers without native tool-call capability', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const agentDefinition: AgentDefinition = {
      name: 'repo-reader',
      description: 'Repo Reader',
      systemPrompt: 'You inspect repositories.',
      tools: ['read_file'],
      path: '/tmp/repo-reader.md',
      source: 'external'
    };
    const complete = vi.fn().mockResolvedValue({
      id: 'answer',
      created: 1,
      content: '{"finalResponse":"Done.","toolCalls":[]}',
      raw: {}
    });
    const llm = {
      getName: () => 'openrouter',
      complete,
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn()
    } satisfies LLMProvider;
    const actionExecutor = {
      execute: vi.fn()
    } as unknown as ActionExecutor;

    const subAgent = new SubAgent(agentDefinition, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0
    });

    try {
      await expect(subAgent.run('inspect package')).resolves.toBe('Done.');
      expect(complete).toHaveBeenCalledWith(expect.not.objectContaining({
        tools: expect.any(Array),
        toolChoice: expect.anything()
      }));
      const systemPrompt = complete.mock.calls[0]?.[0]?.messages.find(
        (message) => message.role === 'system',
      )?.content;
      expect(systemPrompt).toContain('"reflection"');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('uses the shared legacy reaction protocol and carries tool result ids into the next request', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'package contents',
    });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'tool-turn',
        created: 1,
        content: '[TOOL_CALL]{"name":"read_file","arguments":{"path":"package.json"}}[/TOOL_CALL]',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"Done."}',
        raw: {},
      });
    const llm = {
      getName: () => 'legacy',
      complete,
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const subAgent = new SubAgent({
      name: 'legacy-reader',
      description: 'Legacy reader',
      systemPrompt: 'Read repository files.',
      tools: ['read_file'],
      path: '/tmp/legacy-reader.md',
      source: 'external',
    }, llm, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Read package.json')).resolves.toBe('Done.');
      expect(executeForTool).toHaveBeenCalledOnce();
      expect(complete).toHaveBeenCalledTimes(2);
      const secondRequest = complete.mock.calls[1]?.[0];
      expect(secondRequest?.messages).toContainEqual(expect.objectContaining({
        role: 'tool',
        content: 'package contents',
        tool_call_id: expect.any(String),
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('sends native tool schemas to providers with native tool-call capability', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const agentDefinition: AgentDefinition = {
      name: 'repo-reader',
      description: 'Repo Reader',
      systemPrompt: 'You inspect repositories.',
      tools: ['read_file'],
      path: '/tmp/repo-reader.md',
      source: 'external'
    };
    const complete = vi.fn().mockResolvedValue({
      id: 'answer',
      created: 1,
      content: 'Done.',
      raw: {}
    });
    const llm = {
      getName: () => 'openai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn()
    } satisfies LLMProvider;
    const actionExecutor = {
      execute: vi.fn()
    } as unknown as ActionExecutor;

    const subAgent = new SubAgent(agentDefinition, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0
    });

    try {
      await expect(subAgent.run('inspect package')).resolves.toBe('Done.');
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({
        tools: [
          expect.objectContaining({
            name: 'read_file'
          })
        ],
        toolChoice: 'auto'
      }));
      const firstRequest = complete.mock.calls[0]?.[0];
      const systemPrompt = firstRequest?.messages.find(
        (message) => message.role === 'system',
      )?.content;
      expect(systemPrompt).toContain('Use the native tool interface');
      expect(systemPrompt).not.toContain('Always respond with structured JSON');
    } finally {
      logSpy.mockRestore();
    }
  });

  describe('prompt cache affinity', () => {
    const cloudConfig = { autohandai: { plan: 'cloud' } } as LoadedConfig;

    async function cacheKeysForRun(options: { provider: string; featureConfig?: LoadedConfig; agents?: number }) {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const keys: Array<Array<string | undefined>> = [];
      try {
        for (let index = 0; index < (options.agents ?? 1); index += 1) {
          const perAgent: Array<string | undefined> = [];
          let turn = 0;
          const agent = new SubAgent({
            name: 'reader', description: 'Read', systemPrompt: 'Read files.', tools: ['read_file'], path: '/tmp/reader.md',
          }, {
            getName: () => options.provider,
            complete: async request => {
              perAgent.push(request.promptCache?.key);
              turn += 1;
              return turn === 1
                ? { id: 'r1', created: 0, raw: null, content: '', toolCalls: [nativeToolCall('read_file', { path: 'a.ts' })] }
                : { id: 'r2', created: 0, raw: null, content: 'Read it.' };
            },
            getCapabilities: () => ({ nativeToolCalling: true }),
            listModels: async () => [], isAvailable: async () => true, setModel: () => {},
          }, {
            executeForTool: vi.fn(async () => ({ success: true, output: 'code' })),
          } as unknown as ActionExecutor, {
            clientContext: 'cli', depth: 1, maxDepth: 1, featureConfig: options.featureConfig,
          });
          await expect(agent.run('Read a.ts')).resolves.toBe('Read it.');
          keys.push(perAgent);
        }
        return keys;
      } finally {
        logSpy.mockRestore();
      }
    }

    it('sends one key for every request of an Autohand AI cloud sub-agent and a different key per sub-agent', async () => {
      const [first, second] = await cacheKeysForRun({ provider: 'autohandai', featureConfig: cloudConfig, agents: 2 });

      expect(first).toHaveLength(2);
      expect(first[0]).toMatch(/^ahpc_[A-Za-z0-9_-]{43}$/);
      expect(first[1]).toBe(first[0]);
      expect(second[0]).toMatch(/^ahpc_/);
      expect(second[1]).toBe(second[0]);
      expect(second[0]).not.toBe(first[0]);
    });

    it('sends no key without provider opt-in, for the local plan, or when caching is switched off', async () => {
      const cases: Array<{ provider: string; featureConfig?: LoadedConfig }> = [
        { provider: 'openai', featureConfig: cloudConfig },
        { provider: 'autohandai', featureConfig: { autohandai: { plan: 'local' } } as LoadedConfig },
        { provider: 'autohandai', featureConfig: { ...cloudConfig, features: { promptCaching: false } } as LoadedConfig },
        { provider: 'autohandai' },
      ];
      for (const testCase of cases) {
        const [keys] = await cacheKeysForRun(testCase);
        expect(keys).toEqual([undefined, undefined]);
      }
    });

    it.each(['openai', 'custom:fixture'])('uses independent stable subagent keys when %s explicitly opts in', async provider => {
      const [first, second] = await cacheKeysForRun({
        provider, agents: 2, featureConfig: { features: { promptCaching: true } } as LoadedConfig,
      });
      expect(first[0]).toMatch(/^ahpc_/);
      expect(first[1]).toBe(first[0]);
      expect(second[1]).toBe(second[0]);
      expect(second[0]).not.toBe(first[0]);
    });

    it('honours the lead session prompt caching resolver, including its remote kill switch', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const requests: Array<Parameters<LLMProvider['complete']>[0]> = [];
      const agent = new SubAgent({
        name: 'reader', description: 'Read', systemPrompt: 'Read files.', tools: ['read_file'], path: '/tmp/reader.md',
      }, {
        getName: () => 'autohandai',
        complete: async request => { requests.push(request); return { id: 'r', created: 0, raw: null, content: 'Done.' }; },
        getCapabilities: () => ({ nativeToolCalling: true }),
        listModels: async () => [], isAvailable: async () => true, setModel: () => {},
      }, {} as ActionExecutor, {
        clientContext: 'cli', depth: 1, maxDepth: 1, featureConfig: cloudConfig,
        isPromptCachingEnabled: () => false,
      });
      try {
        await agent.run('Read a.ts');
        expect(requests[0]?.promptCache).toBeUndefined();
      } finally {
        logSpy.mockRestore();
      }
    });
  });

  it('treats wildcard tool access as all default tools for Markdown agents without explicit tools', () => {
    const agentDefinition: AgentDefinition = {
      name: 'react-expert',
      description: 'React Expert',
      systemPrompt: 'You are a React expert.',
      tools: ['*'],
      path: '/tmp/react-expert.md',
      source: 'external'
    };
    const llm = {
      getName: () => 'test',
      complete: vi.fn(),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn()
    } satisfies LLMProvider;
    const actionExecutor = {
      execute: vi.fn()
    } as unknown as ActionExecutor;

    const subAgent = new SubAgent(agentDefinition, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 1
    });

    const toolNames = (subAgent as unknown as {
      toolManager: { listToolNames: () => string[] };
    }).toolManager.listToolNames();

    expect(toolNames).toContain('read_file');
    expect(toolNames).toContain('create_meta_tool');
  });

  it('resolves an extension agent allowlist against active extension tool definitions', () => {
    const agentDefinition: AgentDefinition = {
      name: 'code-health-reviewer',
      description: 'Code Health Reviewer',
      systemPrompt: 'Review maintainability risks.',
      tools: ['find_todos'],
      path: '/tmp/code-health-reviewer.md',
      source: 'extension',
      extensionId: 'autohand.code-health',
      extensionVersion: '1.0.0',
      extensionScope: 'user',
    };
    const llm = {
      getName: () => 'test',
      complete: vi.fn(),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const actionExecutor = {
      executeForTool: vi.fn(),
    } as unknown as ActionExecutor;

    const subAgent = new SubAgent(agentDefinition, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
      getToolDefinitions: () => [{
        name: 'find_todos',
        description: 'Find TODO and FIXME markers',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      }],
    });

    const toolNames = (subAgent as unknown as {
      toolManager: { listToolNames: () => string[] };
    }).toolManager.listToolNames();

    expect(toolNames).toContain('find_todos');
    expect(toolNames).not.toContain('read_file');
  });

  it('records native tool_calls on assistant messages so Responses API providers can continue multi-turn tool use', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'file contents',
    });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'tool-turn',
        created: 1,
        content: '',
        toolCalls: [nativeToolCall('read_file', { path: 'package.json' })],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Done.',
        raw: {},
      });
    const llm = {
      getName: () => 'xai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const actionExecutor = { executeForTool } as unknown as ActionExecutor;

    const subAgent = new SubAgent({
      name: 'researcher',
      description: 'Built-in researcher',
      systemPrompt: 'You research codebases.',
      tools: ['read_file'],
      path: '/tmp/researcher.md',
      source: 'builtin',
    }, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Read package.json')).resolves.toBe('Done.');
      expect(complete).toHaveBeenCalledTimes(2);

      const secondCallMessages = complete.mock.calls[1]?.[0]?.messages as Array<Record<string, unknown>>;
      const assistantWithTools = secondCallMessages.find(
        (message) => message.role === 'assistant' && Array.isArray(message.tool_calls),
      );
      expect(assistantWithTools).toEqual(expect.objectContaining({
        role: 'assistant',
        tool_calls: [expect.objectContaining({
          id: 'call-read_file',
          type: 'function',
          function: expect.objectContaining({
            name: 'read_file',
          }),
        })],
      }));

      const toolResult = secondCallMessages.find((message) => message.role === 'tool');
      expect(toolResult).toEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-read_file',
        content: 'file contents',
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('promotes a native-capable provider JSON fallback into matched assistant and tool history', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'fallback file contents',
    });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'fallback-tool-turn',
        created: 1,
        content: JSON.stringify({
          thought: 'Read the requested file.',
          toolCalls: [{ tool: 'read_file', args: { path: 'package.json' } }],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Done.',
        raw: {},
      });
    const llm = {
      getName: () => 'autohandai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const subAgent = new SubAgent({
      name: 'fallback-reader',
      description: 'Fallback reader',
      systemPrompt: 'Inspect repository files.',
      tools: ['read_file'],
      path: '/tmp/fallback-reader.md',
      source: 'builtin',
    }, llm, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Read package.json')).resolves.toBe('Done.');
      const secondRequestMessages = complete.mock.calls[1]?.[0]?.messages as Array<Record<string, unknown>>;
      const assistantCall = secondRequestMessages.find(
        (message) => message.role === 'assistant' && Array.isArray(message.tool_calls),
      )?.tool_calls as Array<{ id: string; function: { name: string } }> | undefined;
      expect(assistantCall?.[0]).toEqual(expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'read_file' }),
      }));
      expect(secondRequestMessages).toContainEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: assistantCall?.[0]?.id,
        content: 'fallback file contents',
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('stops a repeated call-and-result loop before executing the fourth duplicate', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'the same package contents',
    });
    const repeatedCalls = [1, 2, 3, 4].map((sequence) => ({
      id: `tool-turn-${sequence}`,
      created: sequence,
      content: sequence === 1
        ? 'Reading package.json.'
        : '{"reflection":"The prior output is unchanged and I am deliberately checking the same file again.","thought":"Repeating the read."}',
      toolCalls: [nativeToolCall('read_file', { path: 'package.json' }, `call-${sequence}`)],
      raw: {},
    }));
    const complete = vi.fn()
      .mockResolvedValueOnce(repeatedCalls[0])
      .mockResolvedValueOnce(repeatedCalls[1])
      .mockResolvedValueOnce(repeatedCalls[2])
      .mockResolvedValueOnce(repeatedCalls[3])
      .mockResolvedValueOnce({
        id: 'answer',
        created: 5,
        content: 'Done from the existing result.',
        raw: {},
      });
    const llm = {
      getName: () => 'autohandai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const subAgent = new SubAgent({
      name: 'looping-reader',
      description: 'Looping reader',
      systemPrompt: 'Inspect repository files.',
      tools: ['read_file'],
      path: '/tmp/looping-reader.md',
      source: 'builtin',
    }, llm, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Read package.json')).resolves.toBe('Done from the existing result.');
      expect(executeForTool).toHaveBeenCalledTimes(3);
      expect(complete).toHaveBeenCalledTimes(5);
      expect(complete.mock.calls[3]?.[0]?.tools).toBeUndefined();
      expect(complete.mock.calls[4]?.[0]?.tools).toBeUndefined();
      const finalRequestMessages = complete.mock.calls[4]?.[0]?.messages as Array<Record<string, unknown>>;
      const rejectedAssistantIndex = finalRequestMessages.findIndex((message) =>
        message.role === 'assistant'
        && Array.isArray(message.tool_calls)
        && message.tool_calls.some((call: { id?: string }) => call.id === 'call-4')
      );
      expect(finalRequestMessages[rejectedAssistantIndex + 1]).toEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-4',
        content: expect.stringContaining('not executed'),
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('rejects integrity recovery calls once and restores delegated tool access afterward', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'package contents' });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'initial-read',
        created: 1,
        content: 'Reading package.json.',
        toolCalls: [nativeToolCall('read_file', { path: 'package.json' }, 'call-1')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'blind-retry',
        created: 2,
        content: '{"reflection":"The previous tool output was not visible.","thought":"Retrying it."}',
        toolCalls: [nativeToolCall('read_file', { path: 'package.json' }, 'call-2')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'withheld-retry',
        created: 3,
        content: '',
        toolCalls: [nativeToolCall('read_file', { path: 'withheld.ts' }, 'call-3')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'restored-read',
        created: 4,
        content: '',
        toolCalls: [nativeToolCall('read_file', { path: 'restored.ts' }, 'call-4')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 5,
        content: 'Recovered without blindly repeating the read.',
        raw: {},
      });
    const llm = {
      getName: () => 'autohandai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const subAgent = new SubAgent({
      name: 'integrity-reader',
      description: 'Integrity reader',
      systemPrompt: 'Inspect repository files.',
      tools: ['read_file'],
      path: '/tmp/integrity-reader.md',
      source: 'builtin',
    }, llm, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Read package.json')).resolves.toBe('Recovered without blindly repeating the read.');
      expect(executeForTool).toHaveBeenCalledTimes(2);
      expect(complete.mock.calls[2]?.[0]?.tools).toBeUndefined();
      expect(complete.mock.calls[3]?.[0]?.tools).toBeDefined();
      expect(complete.mock.calls[2]?.[0]?.messages).toContainEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-2',
        content: expect.stringContaining('not executed'),
      }));
      expect(complete.mock.calls[3]?.[0]?.messages).toContainEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-3',
        content: expect.stringContaining('not executed'),
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('executes consecutive native delegated tool calls without synthetic reflection prose', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executedIds: string[] = [];
    const executeForTool = vi.fn().mockImplementation((_action, context) => {
      executedIds.push(context?.toolCallId);
      return Promise.resolve({ success: true, output: 'observed output' });
    });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'first-read',
        created: 1,
        content: 'Initial read.',
        toolCalls: [nativeToolCall('read_file', { path: 'first.ts' }, 'call-1')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'unreflected-read',
        created: 2,
        content: 'Next read.',
        toolCalls: [nativeToolCall('read_file', { path: 'blocked.ts' }, 'call-2')],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'reflected-read',
        created: 3,
        content: '{"reflection":"The first file identified the exact dependency I need to inspect next.","thought":"Reading that dependency."}',
        toolCalls: [nativeToolCall('read_file', { path: 'allowed.ts' }, 'call-3')],
        raw: {},
      })
      .mockResolvedValueOnce({ id: 'answer', created: 4, content: 'Done.', raw: {} });
    const llm = {
      getName: () => 'autohandai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const subAgent = new SubAgent({
      name: 'reflective-reader',
      description: 'Reflective reader',
      systemPrompt: 'Inspect repository files.',
      tools: ['read_file'],
      path: '/tmp/reflective-reader.md',
      source: 'builtin',
    }, llm, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli',
      depth: 0,
      maxDepth: 0,
    });

    try {
      await expect(subAgent.run('Inspect dependencies')).resolves.toBe('Done.');
      expect(executedIds).toEqual(['call-1', 'call-2', 'call-3']);
      expect(complete.mock.calls[2]?.[0]?.messages).toContainEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-2',
        content: 'observed output',
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('uses the parent authorization policy before nested tool execution', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'should not run' });
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'tool-turn',
        created: 1,
        content: 'Checking environment',
        toolCalls: [nativeToolCall('run_command', { command: 'echo blocked' })],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Done after denial.',
        raw: {},
      });
    const llm = {
      getName: () => 'openai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const actionExecutor = { executeForTool } as unknown as ActionExecutor;
    const authorization: ToolAuthorizationOptions = {
      permissionManager: new PermissionManager({
        mode: 'interactive',
        denyList: ['run_command:echo blocked'],
      }),
    };
    const subAgent = new SubAgent({
      name: 'nested-runner',
      description: 'Nested Runner',
      systemPrompt: 'Run nested checks.',
      tools: ['run_command'],
      path: '/tmp/nested-runner.md',
      source: 'external',
    }, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 1,
      maxDepth: 1,
      authorization,
    });

    try {
      await expect(subAgent.run('inspect environment')).resolves.toBe('Done after denial.');
      expect(executeForTool).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('uses the parent confirmation result for nested prompts before shared executor side effects', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'should not run' });
    const confirmApproval = vi.fn().mockResolvedValue(false);
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'tool-turn',
        created: 1,
        content: 'Running command',
        toolCalls: [nativeToolCall('run_command', { command: 'echo nested' })],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Done after confirmation denial.',
        raw: {},
      });
    const llm = {
      getName: () => 'openai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const actionExecutor = { executeForTool } as unknown as ActionExecutor;
    const subAgent = new SubAgent({
      name: 'nested-runner',
      description: 'Nested Runner',
      systemPrompt: 'Run nested checks.',
      tools: ['run_command'],
      path: '/tmp/nested-runner.md',
      source: 'external',
    }, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 1,
      maxDepth: 1,
      authorization: {
        permissionManager: new PermissionManager({ mode: 'interactive' }),
      },
      confirmApproval,
    });

    try {
      await expect(subAgent.run('run command')).resolves.toBe('Done after confirmation denial.');
      expect(confirmApproval).toHaveBeenCalledWith(
        expect.stringContaining('Run this command'),
        expect.objectContaining({ tool: 'run_command', command: 'echo nested' }),
      );
      expect(executeForTool).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('stops after a nested unattended denial without another provider request or a synthetic success', async () => {
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'must not run' });
    const complete = vi.fn().mockResolvedValueOnce({ id: 'denied', created: 1, raw: {},
      content: 'I will write the file.', toolCalls: [nativeToolCall('write_file', { path: '/tmp/denied.txt', contents: 'no' })],
    }).mockResolvedValue({ id: 'unexpected', created: 2, raw: {}, content: 'I finished successfully.' });
    const agent = new SubAgent({ name: 'writer', description: 'Writer', systemPrompt: 'Write a file.',
      tools: ['write_file'], path: '/tmp/writer.md', source: 'external' }, {
      getName: () => 'openai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool } as unknown as ActionExecutor, {
      clientContext: 'cli', depth: 1, maxDepth: 1,
      authorization: { permissionManager: new PermissionManager({ mode: 'interactive' }) },
      confirmApproval: async () => ({ decision: 'deny_once', reason: 'non_interactive' }),
    });
    await expect(agent.run('Write the file')).rejects.toMatchObject({ name: 'UnattendedApprovalError', tools: ['write_file'] });
    expect(complete).toHaveBeenCalledOnce();
    expect(executeForTool).not.toHaveBeenCalled();
  });

  it('runs parent pre-tool hooks for nested calls and fails closed on a block', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const executeForTool = vi.fn().mockResolvedValue({ success: true, output: 'should not run' });
    const runPreToolHooks = vi.fn().mockResolvedValue([{
      hook: { event: 'pre-tool', command: 'nested-policy' },
      success: true,
      duration: 1,
      response: { decision: 'block', reason: 'nested hook blocked the read' },
    }]);
    const complete = vi.fn()
      .mockResolvedValueOnce({
        id: 'tool-turn',
        created: 1,
        content: 'Reading file',
        toolCalls: [nativeToolCall('read_file', { path: 'src/index.ts' })],
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Done after hook block.',
        raw: {},
      });
    const llm = {
      getName: () => 'openai',
      complete,
      getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: vi.fn().mockResolvedValue([]),
      isAvailable: vi.fn().mockResolvedValue(true),
      setModel: vi.fn(),
    } satisfies LLMProvider;
    const actionExecutor = { executeForTool } as unknown as ActionExecutor;
    const authorization: ToolAuthorizationOptions = {
      permissionManager: new PermissionManager({ mode: 'unrestricted' }),
      runPreToolHooks,
    };
    const subAgent = new SubAgent({
      name: 'nested-reader',
      description: 'Nested Reader',
      systemPrompt: 'Read nested files.',
      tools: ['read_file'],
      path: '/tmp/nested-reader.md',
      source: 'external',
    }, llm, actionExecutor, {
      clientContext: 'cli',
      depth: 1,
      maxDepth: 1,
      authorization,
    });

    try {
      await expect(subAgent.run('inspect file')).resolves.toBe('Done after hook block.');
      expect(runPreToolHooks).toHaveBeenCalledWith(expect.objectContaining({
        tool: 'read_file',
        args: { path: 'src/index.ts' },
      }));
      expect(executeForTool).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });
});


describe('SubAgent failed observations', () => {
  it('lets a worker use partial evidence returned alongside an operational error', async () => {
    const complete: LLMProvider['complete'] = async request => {
      const observation = request.messages.find(message => message.role === 'tool');
      return observation
        ? { content: String(observation.content).includes('PARTIAL_EVIDENCE') ? 'Verified partial evidence.' : 'Partial evidence was lost.' }
        : { content: '', toolCalls: [nativeToolCall('read_file', { path: 'fixture.txt' })] };
    };
    const agent = new SubAgent({ name: 'reader', description: 'Reader', systemPrompt: 'Inspect source.',
      tools: ['read_file'], path: '/tmp/reader.md' }, {
      getName: () => 'autohandai', complete, getCapabilities: () => ({ nativeToolCalling: true }),
      listModels: async () => [], isAvailable: async () => true, setModel: () => {},
    }, { executeForTool: async () => ({ success: false, kind: 'operational', error: 'Source unavailable', output: 'PARTIAL_EVIDENCE' }) } as unknown as ActionExecutor,
    { clientContext: 'cli', depth: 1, maxDepth: 1 });

    await expect(agent.run('Review available evidence.')).resolves.toBe('Verified partial evidence.');
  });
});
