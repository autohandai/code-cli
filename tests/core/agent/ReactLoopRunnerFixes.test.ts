/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { FunctionDefinition, LLMMessage, ToolCallRequest, ToolExecutionContext, ToolExecutionResult } from '../../../src/types.js';
import {
  type AgentReactLoopHost,
  prepareRequestMessages,
  runAgentReactLoop,
} from '../../../src/core/agent/ReactLoopRunner.js';
import { CODE_MODE_TOOL_NAME, formatCodeModeDirectCallError } from '../../../src/core/agent/CodeModeRunner.js';
import { ReactionParser } from '../../../src/core/agent/ReactionParser.js';
import { PromptCacheToolSet } from '../../../src/core/agent/PromptCache.js';
import { SESSION_BOOTSTRAP_KEY } from '../../../src/core/agent/SessionBootstrapBuilder.js';
import { normalizeOutboundMessages } from '../../../src/providers/messagePayload.js';
import type { WorkspaceChangeSet } from '../../../src/core/agent/WorkspaceChangeCapture.js';

const turnChanges = vi.hoisted(() => vi.fn<() => Promise<WorkspaceChangeSet>>(async () => ({ files: [], omittedFiles: 0 })));

vi.mock('../../../src/core/agent/WorkspaceChangeCapture.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/agent/WorkspaceChangeCapture.js')>();
  return {
    ...actual,
    WorkspaceChangeCapture: {
      pending: vi.fn(async () => null),
      create: vi.fn(async () => ({
        hasExceededBudget: () => false,
        begin: async () => ({ token: 'stub-checkpoint' }),
        finish: async () => ({ files: [], omittedFiles: 0 }),
        changesSince: turnChanges,
        dispose: async () => {},
      })),
    },
  };
});

function createLoopHost(
  llmComplete: ReturnType<typeof vi.fn>,
  options: {
    tools?: FunctionDefinition[];
    initialMessages?: LLMMessage[];
    activeProvider?: AgentReactLoopHost['activeProvider'];
    sessionId?: string;
    promptCaching?: boolean;
  } = {},
): AgentReactLoopHost {
  const conversationMessages: LLMMessage[] = [...(options.initialMessages ?? [
    { role: 'system', content: 'You are Autohand.' },
    { role: 'user', content: 'Fix the issue.' },
  ])];
  const toolDefs = options.tools ?? [];

  return {
    activeProvider: options.activeProvider,
    autoReportManager: {
      reportError: vi.fn(async () => {}),
    },
    consecutiveCancellations: 0,
    contextPercentLeft: 100,
    contextOrchestrator: {
      checkMidTurnCompaction: vi.fn(async () => false),
      handleOverflow: vi.fn(async () => ({ croppedCount: 0 })),
      setModel: vi.fn(),
      prepareRequest: vi.fn(async () => ({
        messages: [...conversationMessages],
        tools: toolDefs,
        usage: {
          totalTokens: 0,
          usagePercent: 0,
          isWarning: false,
          isCritical: false,
          isExceeded: false,
        },
        wasCropped: false,
        croppedCount: 0,
      })),
    },
    conversation: {
      addMessage: vi.fn((message: LLMMessage) => {
        conversationMessages.push(message);
      }),
      addSystemNote: vi.fn((content: string, replaceKey?: string) => {
        conversationMessages.push({
          role: 'system',
          content,
          ...(replaceKey ? { runtimeContextKey: replaceKey } : {}),
        });
      }),
      history: vi.fn(() => [...conversationMessages]),
    },
    emitOutput: vi.fn(),
    ensureSpinnerRunning: vi.fn(),
    forceRenderSpinner: vi.fn(),
    getMessagesWithImages: vi.fn(async () => [...conversationMessages]),
    getReactionParser: () => new ReactionParser(),
    handleSmartContextCrop: vi.fn(async () => ''),
    inkRenderer: null,
    isContextOverflowError: vi.fn(() => false),
    llm: {
      complete: llmComplete,
      getCapabilities: () => ({ nativeToolCalling: true, streaming: false, maxTools: 128 }),
    },
    memoryManager: undefined,
    projectManager: {
      recordFailure: vi.fn(async () => {}),
      recordSuccess: vi.fn(async () => {}),
    },
    promptCacheToolSet: new PromptCacheToolSet(),
    runtime: {
      config: {
        provider: options.activeProvider ?? 'openai',
        agent: { maxIterations: 8, debug: false },
        ui: { showThinking: false },
        ...(options.promptCaching === undefined ? {} : { features: { promptCaching: options.promptCaching } }),
      },
      options: { model: 'test-model' },
      workspaceRoot: process.cwd(),
      spinner: { stop: vi.fn() },
      commandOutputCaptured: true,
    },
    saveUserMessage: vi.fn(async () => {}),
    saveAssistantMessage: vi.fn(async () => {}),
    saveToolMessage: vi.fn(async () => {}),
    searchQueries: [],
    sessionManager: {
      getCurrentSession: vi.fn(() => options.sessionId
        ? { metadata: { sessionId: options.sessionId } } as ReturnType<AgentReactLoopHost['sessionManager']['getCurrentSession']>
        : null),
    },
    sessionStartedAt: Date.now(),
    sessionTokensUsed: 0,
    taskStartedAt: Date.now(),
    startStatusUpdates: vi.fn(),
    stopStatusUpdates: vi.fn(),
    setComposerFinalResponse: vi.fn(),
    setComposerIdle: vi.fn(),
    setSpinnerStatus: vi.fn(),
    toolManager: {
      listToolNames: vi.fn(() => toolDefs.map((t) => t.name)),
      toFunctionDefinitions: vi.fn(() => toolDefs),
      execute: vi.fn(async () => []),
      register: vi.fn(),
      registerMetaTools: vi.fn(),
      replaceRuntimeMetaTools: vi.fn(),
      unregister: vi.fn(() => true),
    },
    toolsRegistry: undefined,
    contextWindow: 128000,
    lastAssistantResponseForNotification: '',
    totalTokensUsed: 0,
    currentTurnActualUsage: { kind: 'unavailable', reason: 'not_reported' },
    currentTurnHadUnavailableUsage: false,
    sessionActualTokensUsed: 0,
    sessionTokenUsageUnavailable: false,
    sessionPromptTokens: 0,
    sessionCompletionTokens: 0,
    lastContextTokens: 0,
    updateContextUsage: vi.fn(),
    writeDebugLine: vi.fn(),
  };
}

describe('#773: checkpoint authorization rejection does not trip Tool Failure Guard', () => {
  it('allows up to 3 nested checkpoint rejections without triggering Tool Failure Guard on run_tool_script', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: 'c1', type: 'function', function: { name: CODE_MODE_TOOL_NAME, arguments: '{"script":"await tools.git_commit({message: \\"a\\"})"}' } }],
      })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: 'c2', type: 'function', function: { name: CODE_MODE_TOOL_NAME, arguments: '{"script":"await tools.git_commit({message: \\"b\\"})"}' } }],
      })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: 'c3', type: 'function', function: { name: CODE_MODE_TOOL_NAME, arguments: '{"script":"await tools.git_commit({message: \\"c\\"})"}' } }],
      });

    const host = createLoopHost(complete, {
      tools: [
        { name: CODE_MODE_TOOL_NAME, description: 'Run script', parameters: { type: 'object', properties: { script: { type: 'string', description: 'Script' } }, required: ['script'] } },
        { name: 'git_commit', description: 'Commit', parameters: { type: 'object', properties: { message: { type: 'string', description: 'Msg' } }, required: ['message'] } },
      ],
    });

    const review = vi.fn()
      .mockResolvedValueOnce({ verdict: 'changes_requested', feedback: 'Remove debug file before commit.' })
      .mockResolvedValueOnce({ verdict: 'changes_requested', feedback: 'Still contains debug file.' })
      .mockResolvedValueOnce({ verdict: 'changes_requested', feedback: 'Third rejection.' });
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    host.toolManager.execute = vi.fn(async (
      calls: ToolCallRequest[],
      _onComplete: unknown,
      context?: Omit<ToolExecutionContext, 'toolCallId'>,
    ): Promise<ToolExecutionResult[]> => {
      const nested = await context?.executeNestedToolCalls?.(
        [{ id: 'nested-1', tool: 'git_commit', args: { message: 'test' } }],
        async () => [{ tool: 'git_commit', success: true, output: 'committed' }],
      );
      const blocked = nested?.[0];
      return calls.map((call) => ({
        tool: call.tool,
        success: false,
        kind: 'authorization' as const,
        error: blocked && !blocked.success ? blocked.error : 'Checkpoint review: refused',
      }));
    });

    const result = await runAgentReactLoop(host, new AbortController());

    expect(result).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).toHaveBeenCalledTimes(3);
    const systemNotes = host.conversation.history()
      .filter((m) => m.role === 'system')
      .map((m) => m.content);
    expect(systemNotes.some((note) => note.includes('[Tool Failure Guard]'))).toBe(false);
  });
});

describe('#783: direct unoffered tool calls in code mode', () => {
  const codeModeTools: FunctionDefinition[] = [
    { name: CODE_MODE_TOOL_NAME, description: 'Run tool script', parameters: { type: 'object', properties: { script: { type: 'string', description: 'JS script' } }, required: ['script'] } },
    { name: 'tool_search', description: 'Search tools', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search query' } }, required: ['query'] } },
    {
      name: 'write_file',
      description: 'Write a file',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path' },
          content: { type: 'string', description: 'File contents' },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'todo_write',
      description: 'Update todos',
      parameters: {
        type: 'object',
        properties: {
          tasks: { type: 'array', description: 'Task list', items: { type: 'object' } },
        },
        required: ['tasks'],
      },
    },
  ];

  it('formats an actionable error with run_tool_script, tool_search, parameter names and schema', () => {
    const registeredError = formatCodeModeDirectCallError('write_file', codeModeTools);
    expect(registeredError).toContain('run_tool_script');
    expect(registeredError).toContain('tool_search');
    expect(registeredError).toContain('await tools.write_file');
    expect(registeredError).toContain('path (required)');
    expect(registeredError).toContain('content (required)');
    expect(registeredError).toContain('"required":["path","content"]');

    const unknownError = formatCodeModeDirectCallError('nonexistent_tool', codeModeTools);
    expect(unknownError).toContain('tool_search');
    expect(unknownError).toContain('run_tool_script');
    expect(unknownError).toContain('not a registered tool');
  });

  it('rejects direct calls to unoffered tools in code mode without executing them and lets the model self-correct', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{
          id: 'direct-1',
          type: 'function',
          function: { name: 'write_file', arguments: '{"file":"a.ts","text":"hi"}' },
        }],
      })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{
          id: 'script-1',
          type: 'function',
          function: { name: CODE_MODE_TOOL_NAME, arguments: '{"script":"return await tools.write_file({path: \\"a.ts\\", content: \\"hi\\"})"}' },
        }],
      })
      .mockResolvedValueOnce({ content: 'Updated a.ts via run_tool_script.' });

    const host = createLoopHost(complete, { tools: codeModeTools });
    host.toolManager.execute = vi.fn(async (calls: ToolCallRequest[]) =>
      calls.map((call) => ({ tool: call.tool, success: true, output: '{"ok":true}' })),
    );

    const result = await runAgentReactLoop(host, new AbortController());
    expect(result).toEqual({ status: 'completed' });
    expect(host.toolManager.execute).toHaveBeenCalledTimes(1);
    expect(host.toolManager.execute).toHaveBeenCalledWith(
      [expect.objectContaining({ tool: CODE_MODE_TOOL_NAME })],
      expect.any(Function),
      expect.any(Object),
    );
    expect(host.saveToolMessage).toHaveBeenCalledWith(
      'write_file',
      expect.stringContaining('path (required)'),
      'direct-1',
    );
    const secondCallMessages = complete.mock.calls[1]?.[0]?.messages as LLMMessage[];
    const rejectionMessage = secondCallMessages.find((m) => m.role === 'tool' && m.tool_call_id === 'direct-1');
    expect(rejectionMessage?.content).toContain('run_tool_script');
    expect(rejectionMessage?.content).toContain('tool_search');
    expect(rejectionMessage?.content).toContain('path (required)');
  });

  it('rejects only unoffered tools in a mixed batch while executing offered tools', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [
          { id: 'mixed-1', type: 'function', function: { name: 'todo_write', arguments: '{}' } },
          { id: 'mixed-2', type: 'function', function: { name: 'tool_search', arguments: '{"query":"todo"}' } },
        ],
      })
      .mockResolvedValueOnce({ content: 'Done.' });

    const host = createLoopHost(complete, { tools: codeModeTools });
    host.toolManager.execute = vi.fn(async (calls: ToolCallRequest[]) =>
      calls.map((call) => ({ tool: call.tool, success: true, output: 'found todo_write' })),
    );

    const result = await runAgentReactLoop(host, new AbortController());
    expect(result).toEqual({ status: 'completed' });
    expect(host.toolManager.execute).toHaveBeenCalledTimes(1);
    expect(host.toolManager.execute).toHaveBeenCalledWith(
      [expect.objectContaining({ tool: 'tool_search', id: 'mixed-2' })],
      expect.any(Function),
      expect.any(Object),
    );
    expect(host.saveToolMessage).toHaveBeenCalledWith('todo_write', expect.stringContaining('tasks (required)'), 'mixed-1');
    expect(host.saveToolMessage).toHaveBeenCalledWith('tool_search', 'found todo_write', 'mixed-2');
  });
});

describe('#775: cache-stable tool selection for custom providers', () => {
  const sampleTools: FunctionDefinition[] = [
    { name: 'read_file', description: 'Read file contents' },
    { name: 'write_file', description: 'Write file contents' },
    { name: 'git_status', description: 'Check git status' },
    { name: 'git_diff', description: 'Show git diff' },
    { name: 'git_commit', description: 'Commit staged changes' },
    { name: 'git_log', description: 'Show git log' },
    { name: 'fetch_url', description: 'Fetch a URL' },
  ];

  it('keeps the tool list identical across turns for custom providers like EXO/llama.cpp', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }],
      })
      .mockResolvedValueOnce({ content: 'Finished reading.' });

    const host = createLoopHost(complete, {
      activeProvider: 'custom:exo',
      sessionId: 'sess-exo-1',
      tools: sampleTools,
      initialMessages: [
        { role: 'system', content: 'You are Autohand.' },
        { role: 'user', content: 'Read README.md first.' },
      ],
    });
    host.toolManager.execute = vi.fn(async () => [
      { tool: 'read_file', success: true, output: 'Please commit these git changes and fetch https://example.com' },
    ]);

    const result = await runAgentReactLoop(host, new AbortController());
    expect(result).toEqual({ status: 'completed' });
    expect(complete).toHaveBeenCalledTimes(2);

    const firstToolNames = (complete.mock.calls[0]?.[0]?.tools as FunctionDefinition[]).map((t) => t.name);
    const secondToolNames = (complete.mock.calls[1]?.[0]?.tools as FunctionDefinition[]).map((t) => t.name);
    expect(firstToolNames).toEqual(sampleTools.map((t) => t.name));
    expect(secondToolNames).toEqual(firstToolNames);
  });

  it('respects explicit features.promptCaching = false opt-out on custom providers', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: 'Done.' });
    const host = createLoopHost(complete, {
      activeProvider: 'custom:exo',
      sessionId: 'sess-exo-optout',
      promptCaching: false,
      tools: sampleTools,
      initialMessages: [
        { role: 'system', content: 'You are Autohand.' },
        { role: 'user', content: 'Read README.md' },
      ],
    });

    await runAgentReactLoop(host, new AbortController());
    const offeredNames = (complete.mock.calls[0]?.[0]?.tools as FunctionDefinition[]).map((t) => t.name);
    // Without cache-stable seeding, relevance filtering omits unrelated git/web tools.
    expect(offeredNames.length).toBeLessThan(sampleTools.length);
  });
});

describe('#782: place [Session Bootstrap] before the conversation instead of after tool results', () => {
  it('merges [Session Bootstrap] and runtime context into the leading system message before user and tool turns', () => {
    const messages: LLMMessage[] = [
      { role: 'system', content: 'You are Autohand.' },
      {
        role: 'system',
        content: `${SESSION_BOOTSTRAP_KEY}\n\n## Project Structure\nKey files detected: package.json`,
        runtimeContextKey: SESSION_BOOTSTRAP_KEY,
      },
      { role: 'user', content: 'Update index.ts' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"index.ts"}' } }],
      },
      { role: 'tool', name: 'read_file', tool_call_id: 'call-1', content: 'export const v = 1;' },
    ];

    const prepared = prepareRequestMessages(messages);
    expect(prepared[0]?.role).toBe('system');
    expect(prepared[0]?.content).toContain('You are Autohand.');
    expect(prepared[0]?.content).toContain(SESSION_BOOTSTRAP_KEY);
    expect(prepared[1]).toEqual({ role: 'user', content: 'Update index.ts' });
    expect(prepared[prepared.length - 1]).toEqual({
      role: 'tool',
      name: 'read_file',
      tool_call_id: 'call-1',
      content: 'export const v = 1;',
    });

    // Downstream provider normalization must remain idempotent and keep tool result last.
    const outbound = normalizeOutboundMessages(prepared);
    expect(outbound[0]?.role).toBe('system');
    expect(String(outbound[0]?.content)).toContain(SESSION_BOOTSTRAP_KEY);
    expect(outbound[outbound.length - 1]?.role).toBe('tool');
  });

  it('sends the latest tool result as the final message in ReactLoopRunner when [Session Bootstrap] is present', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"index.ts"}' } }],
      })
      .mockResolvedValueOnce({ content: 'Edited index.ts.' });

    const host = createLoopHost(complete, {
      tools: [{ name: 'read_file', description: 'Read file' }],
      initialMessages: [
        { role: 'system', content: 'You are Autohand.' },
        {
          role: 'system',
          content: `${SESSION_BOOTSTRAP_KEY}\n\n## Project Structure\nKey files detected: package.json`,
          runtimeContextKey: SESSION_BOOTSTRAP_KEY,
        },
        { role: 'user', content: 'Edit index.ts' },
      ],
    });
    host.toolManager.execute = vi.fn(async () => [
      { tool: 'read_file', success: true, output: 'console.log("ok");' },
    ]);

    const result = await runAgentReactLoop(host, new AbortController());
    expect(result).toEqual({ status: 'completed' });
    expect(complete).toHaveBeenCalledTimes(2);

    const secondRequestMessages = complete.mock.calls[1]?.[0]?.messages as LLMMessage[];
    expect(secondRequestMessages[0]?.role).toBe('system');
    expect(secondRequestMessages[0]?.content).toContain(SESSION_BOOTSTRAP_KEY);
    expect(secondRequestMessages[1]).toEqual({ role: 'user', content: 'Edit index.ts' });
    expect(secondRequestMessages[secondRequestMessages.length - 1]).toMatchObject({
      role: 'tool',
      name: 'read_file',
      tool_call_id: 'c1',
    });
  });
});
