/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceChangeSet } from '../../../src/core/agent/WorkspaceChangeCapture.js';
import { type AgentReactLoopHost, runAgentReactLoop } from '../../../src/core/agent/ReactLoopRunner.js';
import { ReactionParser } from '../../../src/core/agent/ReactionParser.js';
import { SteeringQueue } from '../../../src/core/agent/SteeringQueue.js';
import { WorkspaceChangeCapture, WorkspaceChangeCaptureBudgetError } from '../../../src/core/agent/WorkspaceChangeCapture.js';

const turnChanges = vi.hoisted(() => vi.fn<() => Promise<WorkspaceChangeSet>>(async () => ({ files: [], omittedFiles: 0 })));

// The real capture snapshots this repository through git under a 3 s budget.
// On a loaded host the budget trips, previews disappear and outputs regroup,
// so the grouping assertions below would depend on machine load.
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

describe('ReactLoopRunner composer status', () => {
  it.each(['before', 'during'])('checks the baseline before using tools when steered %s a greeting', async timing => {
    const steering = new SteeringQueue();
    const complete = vi.fn(async () => {
      steering.push('Edit the source');
      return { content: 'Hello!' };
    });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.steering = steering;
    host.runtime.commandOutputCaptured = true;
    if (timing === 'before') steering.push('Edit the source');
    const beforeTools = vi.fn(async () => false);
    const controller = new AbortController();
    const result = await runAgentReactLoop(host, controller, { simpleChat: 'hey', beforeTools });
    expect(result).toEqual({ status: 'aborted' });
    expect(controller.signal.aborted).toBe(true);
    expect(beforeTools).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledTimes(timing === 'before' ? 0 : 1);
    expect(host.toolManager.execute).not.toHaveBeenCalled();
    expect(host.contextOrchestrator.prepareRequest).not.toHaveBeenCalled();
  });

  it('isolates a casual answer from restored history, pending work, reasoning and recap boilerplate', async () => {
    const complete = vi.fn().mockResolvedValue({ content: 'Hello!\n\nRecap: Greeting only. No memory write was confirmed.', reasoning: 'PRIVATE_THOUGHT' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.config.ui = { showThinking: true };
    host.runtime.commandOutputCaptured = true;
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: true });
    host.hasIncompleteTodoActivity = () => true;
    host.createCheckpointAdvisor = vi.fn();
    host.getMessagesWithImages = async () => [{ role: 'user', content: 'OLD_TASK' }];
    expect(await runAgentReactLoop(host, new AbortController(), { simpleChat: 'hey' })).toEqual({ status: 'completed' });
    expect(complete).toHaveBeenCalledOnce();
    const [request] = complete.mock.calls[0];
    expect(request.messages).toEqual([{ role: 'system', content: expect.any(String) }, { role: 'user', content: 'hey' }]);
    expect(request.tools).toBeUndefined();
    expect(request.thinkingLevel).toBe('none');
    expect(host.createCheckpointAdvisor).not.toHaveBeenCalled();
    expect(host.contextOrchestrator.prepareRequest).not.toHaveBeenCalled();
    expect(host.saveAssistantMessage).toHaveBeenCalledWith('Hello!', undefined);
    expect(host.emitOutput).toHaveBeenCalledWith({ type: 'message', content: 'Hello!' });
    expect(host.emitOutput).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'thinking' }));
  });

  it('never executes a tool proposed in a casual answer even by a text-only provider', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'write_file', args: { path: 'existing.ts' } },
    ] }) }).mockResolvedValue({ content: 'Hello!' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    expect(await runAgentReactLoop(host, new AbortController(), { simpleChat: 'hey' })).toEqual({ status: 'completed' });
    expect(host.toolManager.execute).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(host.saveAssistantMessage).toHaveBeenCalledOnce();
  });

  it('does not let a completion reviewer turn a diagnostic answer into a write request', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: '{"toolCalls":[{"tool":"read_file","args":{"path":"package.json"}}]}' })
      .mockResolvedValueOnce({ content: 'Here are the package facts.' })
      .mockResolvedValueOnce({ content: '{"toolCalls":[{"tool":"write_file","args":{"path":"package.json"}}]}' })
      .mockResolvedValue({ content: 'The version is 1.0.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: '1.0' }]);
    const review = vi.fn().mockResolvedValueOnce({ verdict: 'changes_requested', feedback: 'Edit and commit the outstanding changes.' })
      .mockResolvedValue({ verdict: 'approved', feedback: 'Verified.' });
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });
    expect(await runAgentReactLoop(host, new AbortController(), { intent: 'diagnostic' })).toEqual({ status: 'completed' });
    expect(host.toolManager.execute).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledTimes(2);
    expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', content: 'The version is 1.0.' }));
  });

  it('skips completion review when every attempted tool was denied', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: '{"toolCalls":[{"tool":"read_file","args":{"path":"package.json"}}]}' })
      .mockResolvedValue({ content: 'Access to the requested file was denied.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: false, kind: 'authorization', error: 'Denied' }]);
    const review = vi.fn().mockResolvedValue({ verdict: 'approved', feedback: 'No work took place.' });
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });
    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'completed' });
    expect(review).not.toHaveBeenCalled();
  });

  it('saves ordered completed and interrupted tool results before returning on Escape', async () => {
    const controller = new AbortController();
    const complete = vi.fn().mockResolvedValue({ content: '', toolCalls: ['read_file', 'run_tool_script'].map((name, index) => ({
      id: 'call-' + index, type: 'function', function: { name, arguments: '{}' },
    })) });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: false });
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn(async () => {
      controller.abort();
      return [{ tool: 'read_file', success: true, output: 'completed sibling' },
        { tool: 'run_tool_script', success: false, kind: 'aborted' as const, error: 'Tool execution aborted.' }];
    });
    expect(await runAgentReactLoop(host, controller)).toEqual({ status: 'aborted' });
    expect(host.saveToolMessage).toHaveBeenCalledTimes(2);
    expect(host.saveToolMessage).toHaveBeenNthCalledWith(1, 'read_file', expect.stringContaining('completed sibling'), 'call-0');
    expect(host.saveToolMessage).toHaveBeenNthCalledWith(2, 'run_tool_script', expect.stringContaining('aborted'), 'call-1');
    expect(complete).toHaveBeenCalledOnce();
  });

  it('reviews completion with disclosed session evidence after the workspace diff exceeds its budget', async () => {
    turnChanges.mockClear();
    turnChanges.mockRejectedValueOnce(new WorkspaceChangeCaptureBudgetError('git add -A', 3000));
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValueOnce({ content: 'Repository facts verified.' })
      .mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
        { tool: 'read_file', args: { path: 'package.json' } },
      ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: 'Verified package' }]);
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Session evidence reviewed; workspace diff unavailable.' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'completed' });
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('Workspace diff unavailable'),
    }));
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('git add -A exceeded the 3000 ms workspace change capture budget'),
    }));
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('Do not assume the workspace has no changes'),
    }));
    expect(host.workspaceChangeCaptureDisabled).toBe(true);
    expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', content: 'Repository facts verified.' }));
    expect(host.conversation.addSystemNote).toHaveBeenCalledWith(expect.stringContaining('workspace diff unavailable'));

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'completed' });
    expect(turnChanges).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenLastCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('Workspace diff unavailable'),
    }));
  });

  it.each(['changes_requested', 'unavailable'] as const)('preserves a real %s verdict after a completion capture timeout', async verdict => {
    turnChanges.mockClear();
    turnChanges.mockRejectedValueOnce(new WorkspaceChangeCaptureBudgetError('git add -A', 3000));
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: 'Verified package' }]);
    const review = vi.fn(async () => ({ verdict, feedback: 'Review still needs verification evidence.' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).toHaveBeenCalledTimes(verdict === 'unavailable' ? 2 : 3);
    expect(turnChanges).toHaveBeenCalledOnce();
    expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message',
      content: expect.stringContaining('Review still needs verification evidence.'),
    }));
  });

  it.each([
    { omittedFiles: 1, patch: '' },
    { omittedFiles: 0, patch: '[diff truncated]' },
  ])('keeps an explicitly truncated workspace diff blocking completion review: %j', async ({ omittedFiles, patch }) => {
    turnChanges.mockResolvedValueOnce({ omittedFiles, files: [{
      path: 'large.ts', kind: 'modified', additions: 1, deletions: 1, binary: false, patch,
    }] });
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Unexpected approval' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).not.toHaveBeenCalled();
    expect(host.workspaceChangeCaptureDisabled).not.toBe(true);
  });

  it('reviews a turn that changed no files even though earlier uncommitted work exceeds the diff limit', async () => {
    vi.mocked(WorkspaceChangeCapture.pending).mockClear();
    const dispose = vi.fn(async () => {});
    const changesSince = vi.fn(async () => ({ files: [], omittedFiles: 0 }));
    vi.mocked(WorkspaceChangeCapture.create).mockResolvedValueOnce({
      hasExceededBudget: () => false, begin: async () => ({ token: 'turn-start' }),
      finish: async () => ({ files: [], omittedFiles: 0 }), changesSince, dispose,
    } as never);
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Here is what you have been working on.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: 'Verified package' }]);
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Read-only answer; nothing to review in the workspace.' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'completed' });
    expect(WorkspaceChangeCapture.pending).not.toHaveBeenCalled();
    expect(changesSince).toHaveBeenCalledWith({ token: 'turn-start' });
    expect(review).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('No workspace changes since this turn'),
    }));
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.not.stringContaining('Workspace diff against HEAD'),
    }));
    expect(host.workspaceChangeCaptureDisabled).not.toBe(true);
    expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', content: 'Here is what you have been working on.' }));
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('names the capture step that ran out of time even when the turn baseline already did', async () => {
    vi.mocked(WorkspaceChangeCapture.create).mockResolvedValueOnce({
      hasExceededBudget: () => true, begin: async () => ({ token: 'no-baseline' }),
      changesSince: async () => { throw new WorkspaceChangeCaptureBudgetError('git add -A', 3000); },
      dispose: async () => {},
    } as never);
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: 'Verified package' }]);
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Session evidence reviewed; workspace diff unavailable.' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'completed' });
    expect(review).toHaveBeenCalledWith('completion', expect.objectContaining({
      context: expect.stringContaining('git add -A exceeded the 3000 ms workspace change capture budget'),
    }));
    expect(host.workspaceChangeCaptureDisabled).toBe(true);
  });

  it('honors local context sizing on a greeting without preparing workspace history', async () => {
    const complete = vi.fn().mockResolvedValue({ content: 'Hello!' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getContextWindow = vi.fn(async () => 32768);
    await runAgentReactLoop(host, new AbortController(), { simpleChat: 'hello' });
    expect(host.contextWindow).toBe(32768);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 8192 }));
    expect(host.contextOrchestrator.prepareRequest).not.toHaveBeenCalled();
  });
});

function createReactLoopTestHost(
  llmComplete: ReturnType<typeof vi.fn>,
  parser: ReactionParser,
): AgentReactLoopHost {
  return {
    activeProvider: undefined,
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
        messages: [],
        tools: [],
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
      addMessage: vi.fn(),
      addSystemNote: vi.fn(),
      history: vi.fn(() => []),
    },
    cleanupModelResponse: (content: string) => content.trim(),
    emitOutput: vi.fn(),
    ensureSpinnerRunning: vi.fn(),
    forceRenderSpinner: vi.fn(),
    getMessagesWithImages: vi.fn(async () => []),
    getReactionParser: () => parser,
    handleSmartContextCrop: vi.fn(async () => ''),
    inkRenderer: null,
    isContextOverflowError: vi.fn(() => false),
    llm: { complete: llmComplete },
    memoryManager: undefined,
    projectManager: {
      recordFailure: vi.fn(async () => {}),
      recordSuccess: vi.fn(async () => {}),
    },
    runtime: {
      config: {
        agent: { maxIterations: 5, debug: false },
        ui: { showThinking: false },
      },
      options: { model: 'test-model' },
      workspaceRoot: process.cwd(),
      spinner: { stop: vi.fn() },
    },
    saveUserMessage: vi.fn(async () => {}),
    saveAssistantMessage: vi.fn(async () => {}),
    saveToolMessage: vi.fn(async () => {}),
    searchQueries: [],
    sessionManager: {
      getCurrentSession: vi.fn(() => null),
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
      listToolNames: vi.fn(() => []),
      toFunctionDefinitions: vi.fn(() => []),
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
    updateContextUsage: vi.fn(),
    writeDebugLine: vi.fn(),
  } satisfies AgentReactLoopHost;
}
