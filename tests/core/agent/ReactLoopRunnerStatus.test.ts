/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { WorkspaceChangeSet } from '../../../src/core/agent/WorkspaceChangeCapture.js';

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
import {
  type AgentReactLoopHost,
  collapseToolCallLogLines,
  createRetryWaitStatus,
  formatComposerToolCallStatus,
  isDeferredFinalResponse,
  MAX_TRACKED_SEARCH_QUERIES,
  runAgentReactLoop,
  shouldDisplayToolOutput,
} from '../../../src/core/agent/ReactLoopRunner.js';
import type {
  AgentAction,
  LLMRetryEvent,
  ToolCallRequest,
  ToolExecutionContext,
} from '../../../src/types.js';
import { ReactionParser } from '../../../src/core/agent/ReactionParser.js';
import { PromptCacheToolSet } from '../../../src/core/agent/PromptCache.js';
import { WorkspaceChangeCapture, WorkspaceChangeCaptureBudgetError } from '../../../src/core/agent/WorkspaceChangeCapture.js';

describe('ReactLoopRunner composer status', () => {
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

  it('keeps a non-budget workspace capture error blocking completion review', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.captureAdvisorDiff = async () => { throw new Error('Git index is corrupt'); };
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Unexpected approval' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).not.toHaveBeenCalled();
    expect(host.workspaceChangeCaptureDisabled).not.toBe(true);
    expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message',
      content: expect.stringContaining('Git index is corrupt'),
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

  it('still blocks an oversized commit diff when the turn changed no files', async () => {
    vi.mocked(WorkspaceChangeCapture.pending).mockResolvedValueOnce({ omittedFiles: 113, files: [] });
    vi.mocked(WorkspaceChangeCapture.create).mockResolvedValueOnce({
      hasExceededBudget: () => false, begin: async () => ({ token: 'turn-start' }),
      finish: async () => ({ files: [], omittedFiles: 0 }), isUnchangedSince: async () => true, dispose: async () => {},
    } as never);
    const complete = vi.fn().mockResolvedValue({ content: JSON.stringify({ toolCalls: [
      { tool: 'git_commit', args: { message: 'Must not commit an unreviewed oversized diff' } },
    ] }) });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Unexpected approval' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).not.toHaveBeenCalled();
    expect(host.toolManager.execute).not.toHaveBeenCalled();
  });

  it('keeps commit execution blocked when its workspace capture exceeds the budget', async () => {
    const complete = vi.fn().mockResolvedValue({ content: JSON.stringify({ toolCalls: [
      { tool: 'git_commit', args: { message: 'Must not commit unreviewed changes' } },
    ] }) });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.captureAdvisorDiff = async () => { throw new WorkspaceChangeCaptureBudgetError('git add -A', 3000); };
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Unexpected approval' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'advisor_review' });
    expect(review).not.toHaveBeenCalled();
    expect(host.toolManager.execute).not.toHaveBeenCalled();
  });

  it('preserves cancellation while a completion capture exceeds its budget', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'read_file', args: { path: 'package.json' } },
    ] }) }).mockResolvedValue({ content: 'Repository facts verified.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    const controller = new AbortController();
    host.captureAdvisorDiff = async () => {
      controller.abort();
      throw new WorkspaceChangeCaptureBudgetError('git add -A', 3000);
    };
    const review = vi.fn(async () => ({ verdict: 'approved' as const, feedback: 'Unexpected approval' }));
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });

    await expect(runAgentReactLoop(host, controller)).rejects.toMatchObject({ name: 'AbortError' });
    expect(review).not.toHaveBeenCalled();
  });

  it('publishes one confirmed reply only after the required completion review approves it', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [
      { tool: 'run_command', args: { command: 'seq 1 400000' } },
    ] }) }).mockResolvedValue({ content: '400000' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'run_command', success: true, output: '400000' }]);
    const pending = Promise.withResolvers<{ verdict: 'approved'; feedback: string }>();
    const review = vi.fn(() => pending.promise);
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });
    host.captureAdvisorDiff = async () => 'No workspace changes';
    const turn = runAgentReactLoop(host, new AbortController());
    try {
      await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
      expect(vi.mocked(host.emitOutput).mock.calls.filter(([event]) => event.type === 'message')).toEqual([]);
      pending.resolve({ verdict: 'approved', feedback: 'Command evidence verified.' });
      expect(await turn).toEqual({ status: 'completed' });
      const messages = vi.mocked(host.emitOutput).mock.calls.filter(([event]) => event.type === 'message');
      expect(messages.map(([event]) => event.content)).toEqual(['400000']);
      expect(review).toHaveBeenCalledWith('completion', expect.any(Object));
    } finally {
      pending.resolve({ verdict: 'approved', feedback: 'Command evidence verified.' });
      await turn;
    }
  });

  it('refuses an oversized prepared request before spending a provider call', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'too-large', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.contextWindow = 128000;
    host.getMessagesWithImages = async () => [
      { role: 'system', content: 'Policy' },
      { role: 'user', content: 'uncroppable content '.repeat(60000) },
    ];
    await expect(runAgentReactLoop(host, new AbortController())).rejects.toThrow(/context.*limit/i);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([32768, 262144])('waits for first-turn runtime context %s before budgeting a fast request', async (limit) => {
    const complete = vi.fn().mockResolvedValue({ id: 'local', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const metadata = Promise.withResolvers<number | undefined>();
    host.llm.getContextWindow = vi.fn(() => metadata.promise);
    const prepareRequest = vi.mocked(host.contextOrchestrator.prepareRequest);
    const turn = runAgentReactLoop(host, new AbortController());
    try {
      await vi.waitFor(() => expect(host.llm.getContextWindow).toHaveBeenCalledOnce());
      expect(prepareRequest).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      metadata.resolve(limit);
      await turn;
      expect(host.contextWindow).toBe(limit);
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: Math.min(16000, limit / 4) }));
    } finally {
      metadata.resolve(limit);
      await turn;
    }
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

  it('rejects a prompt larger than the discovered4096-token context before provider spending', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'unexpected', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getContextWindow = async () => 4096;
    host.getMessagesWithImages = async () => [
      { role: 'system', content: 'Policy' },
      { role: 'user', content: 'uncroppable content '.repeat(4000) },
    ];
    await expect(runAgentReactLoop(host, new AbortController())).rejects.toThrow(/configured context limit \(4096 tokens\)/i);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([{ bare: true }, { daemon: false }])('keeps optional metadata off for %j requests', async (options) => {
    const complete = vi.fn().mockResolvedValue({ id: 'local', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    Object.assign(host.runtime.options, options);
    host.llm.getContextWindow = vi.fn(async () => 4096);
    await runAgentReactLoop(host, new AbortController());
    expect(host.llm.getContextWindow).not.toHaveBeenCalled();
  });

  it('ignores stale metadata after a provider switches while preflight is pending', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'local', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const metadata = Promise.withResolvers<number | undefined>();
    const oldProvider = host.llm;
    oldProvider.getContextWindow = vi.fn(() => metadata.promise);
    const turn = runAgentReactLoop(host, new AbortController());
    try {
      await vi.waitFor(() => expect(oldProvider.getContextWindow).toHaveBeenCalledOnce());
      host.llm = { ...oldProvider, getContextWindow: undefined };
      metadata.resolve(4096);
      await turn;
      expect(host.contextWindow).toBe(128000);
    } finally {
      metadata.resolve(4096);
      await turn;
    }
  });

  it('cancels pending metadata without sending or budgeting a request', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'unexpected', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getContextWindow = vi.fn(() => new Promise(() => {}));
    const controller = new AbortController();
    const turn = runAgentReactLoop(host, controller);
    await vi.waitFor(() => expect(host.llm.getContextWindow).toHaveBeenCalledOnce());
    controller.abort();
    await expect(turn).resolves.toMatchObject({ status: 'aborted' });
    expect(host.contextOrchestrator.prepareRequest).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('refreshes metadata after the model changes during preflight', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'local', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const metadata = Promise.withResolvers<number | undefined>();
    const oldProvider = host.llm;
    oldProvider.getContextWindow = vi.fn(() => metadata.promise);
    const nextDiscovery = vi.fn(async () => 32768);
    const turn = runAgentReactLoop(host, new AbortController());
    try {
      await vi.waitFor(() => expect(oldProvider.getContextWindow).toHaveBeenCalledOnce());
      host.runtime.options.model = 'new-local-model';
      host.llm = { ...oldProvider, getContextWindow: nextDiscovery };
      metadata.resolve(4096);
      await turn;
      expect(nextDiscovery).toHaveBeenCalledOnce();
      expect(host.contextWindow).toBe(32768);
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ model: 'new-local-model', maxTokens: 8192 }));
    } finally {
      metadata.resolve(4096);
      await turn;
    }
  });

  it('stops before a lead request when specialist preparation already denied unattended approval', async () => {
    const llmComplete = vi.fn().mockResolvedValue({ id: 'unexpected', created: 1, raw: {}, content: '{"finalResponse":"Should not run"}' });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    host.toolManager.getUnattendedDenials = vi.fn().mockReturnValue(['install_specialist_roster']);
    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'approval_required' });
    expect(llmComplete).not.toHaveBeenCalled();
    expect(host.conversation.addSystemNote).toHaveBeenCalledWith(expect.stringContaining('install_specialist_roster'));
  });

  it('ends the turn after missing unattended approval without another model request or completion review', async () => {
    const llmComplete = vi.fn().mockResolvedValueOnce({ id: 'tool', created: 1, raw: {}, content: JSON.stringify({ toolCalls: [{ tool: 'write_file', args: { path: 'hello.txt', contents: 'hi' } }] }) }).mockResolvedValueOnce({ id: 'retry', created: 2, raw: {}, content: '{"finalResponse":"Retrying"}' });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'write_file', success: false, kind: 'authorization', error: 'Needs approval' }]);
    host.toolManager.getUnattendedDenials = vi.fn().mockReturnValueOnce([]).mockReturnValue(['write_file']);
    expect(await runAgentReactLoop(host, new AbortController())).toEqual({ status: 'incomplete', reason: 'approval_required' });
    expect(llmComplete).toHaveBeenCalledOnce();
    expect(host.conversation.addSystemNote).toHaveBeenCalledWith(expect.stringContaining("this run can't ask"));
  });

  it('stops before the model request that would exceed the run budget and records usage', async () => {
    const { RunBudget, RunBudgetExceededError } = await import('../../../src/core/agent/RunBudget.js');
    const llmComplete = vi.fn()
      .mockResolvedValueOnce({ id: 'first', created: 1, raw: {}, usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 },
        content: JSON.stringify({ toolCalls: [{ tool: 'list_tree', args: { path: '.' } }] }) })
      .mockResolvedValueOnce({ id: 'second', created: 2, raw: {}, content: '{"finalResponse":"Done."}' });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'list_tree', success: true, output: 'src/' }]);
    const budget = new RunBudget({ maxRequests: 1 });
    host.runBudget = budget;
    await expect(runAgentReactLoop(host, new AbortController())).rejects.toBeInstanceOf(RunBudgetExceededError);
    expect(llmComplete).toHaveBeenCalledTimes(1);
    expect(budget.status()).toMatchObject({ requests: 1, tokens: 60 });
  });

  it('renders cloud content deltas before completion without exposing reasoning or duplicating history', async () => {
    const preview = vi.fn();
    const complete = vi.fn(async (request) => {
      expect(request.stream).toBe(true);
      request.onDelta({ type: 'reasoning', text: 'private reasoning' });
      expect(preview).not.toHaveBeenCalledWith('private reasoning');
      request.onDelta({ type: 'content', text: 'The answer' });
      expect(preview).toHaveBeenCalledWith('The answer');
      expect(host.saveAssistantMessage).not.toHaveBeenCalled();
      return { id: 'streamed', created: 1, content: 'The answer is ready.', raw: {} };
    });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: true });
    host.inkRenderer = {
      setStatus: vi.fn(), addToolCall: vi.fn(), addToolOutputBatch: vi.fn(),
      addToolOutput: vi.fn(), setThinking: vi.fn(), setElapsed: vi.fn(),
      setTokens: vi.fn(), setWorking: vi.fn(), setFinalResponse: vi.fn(),
      setStreamingResponse: preview,
    };
    await runAgentReactLoop(host, new AbortController());
    // The streamed text stays up until the renderer's final response replaces it.
    expect(preview).toHaveBeenLastCalledWith('The answer');
    expect(host.saveAssistantMessage).toHaveBeenCalledTimes(1);
    expect(host.inkRenderer.setFinalResponse).toHaveBeenCalledWith('The answer is ready.');
  });

  it('streams content and reasoning to output listeners without a renderer and marks the final events as streamed', async () => {
    const complete = vi.fn(async (request) => {
      expect(request.stream).toBe(true);
      request.onDelta({ type: 'reasoning', text: 'think ' });
      request.onDelta({ type: 'reasoning', text: 'hard' });
      request.onDelta({ type: 'content', text: 'The answer' });
      request.onDelta({ type: 'content', text: ' is ready.' });
      return { id: 'streamed', created: 1, content: 'The answer is ready.', reasoning: 'think hard', raw: {} };
    });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: true });
    await runAgentReactLoop(host, new AbortController());
    const events = vi.mocked(host.emitOutput).mock.calls.map(([event]) => event);
    expect(events).toEqual([
      { type: 'thought_delta', thought: 'think ' },
      { type: 'thought_delta', thought: 'hard' },
      { type: 'message_delta', content: 'The answer' },
      { type: 'message_delta', content: ' is ready.' },
      { type: 'thinking', thought: 'think hard', streamed: true },
      { type: 'message', content: 'The answer is ready.', streamed: true },
    ]);
    const streamed = events.filter((event) => event.type === 'message_delta').map((event) => event.content).join('');
    expect(streamed).toBe('The answer is ready.');
    expect(host.saveAssistantMessage).toHaveBeenCalledTimes(1);
  });

  it('does not stream a structured protocol response as message text', async () => {
    const complete = vi.fn(async (request) => {
      request.onDelta({ type: 'content', text: '{"finalResponse":' });
      request.onDelta({ type: 'content', text: '"Done."}' });
      return { id: 'json', created: 1, content: '{"finalResponse":"Done."}', raw: {} };
    });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: true });
    await runAgentReactLoop(host, new AbortController());
    expect(vi.mocked(host.emitOutput).mock.calls.map(([event]) => event)).toEqual([
      { type: 'message', content: 'Done.' },
    ]);
  });

  it('sends the whole final message when the streamed text was rewritten before delivery', async () => {
    const complete = vi.fn(async (request) => {
      request.onDelta({ type: 'content', text: 'Done.<|eot_id|>' });
      return { id: 'artifact', created: 1, content: 'Done.<|eot_id|>', raw: {} };
    });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.cleanupModelResponse = (content: string) => content.replace(/<\|.*?\|>/g, '').trim();
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, streaming: true });
    await runAgentReactLoop(host, new AbortController());
    expect(vi.mocked(host.emitOutput).mock.calls.map(([event]) => event)).toEqual([
      { type: 'message_delta', content: 'Done.<|eot_id|>' },
      { type: 'message', content: 'Done.' },
    ]);
  });

  it.each([
    { attached: 1, error: undefined },
    { attached: 0, error: 'Screenshot was removed before visual inspection.' },
  ])('attaches captured tool images before saving text-only observations ($attached)', async (attachment) => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const llmComplete = vi.fn()
      .mockResolvedValueOnce({
        id: 'capture', created: 1, raw: {},
        content: JSON.stringify({ toolCalls: [{ tool: 'capture_test_evidence', args: { url: 'http://localhost:3000' } }] }),
      })
      .mockResolvedValueOnce({ id: 'answer', created: 2, raw: {}, content: '{"finalResponse":"Evidence captured."}' });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    const attachToolImages = vi.fn(async () => attachment);
    Object.assign(host, { attachToolImages });
    const imagePaths = ['.autohand/test-evidence/run-proof/frame-001.png'];
    host.toolManager.execute = vi.fn().mockResolvedValue([
      { tool: 'capture_test_evidence', success: true, output: 'Capture passed; visual inspection pending.', imagePaths },
    ]);
    const controller = new AbortController();

    try {
      await runAgentReactLoop(host, controller);

      const toolMessage = vi.mocked(host.conversation.addMessage).mock.calls
        .map(([message]) => message).find((message) => message.role === 'tool');
      expect(toolMessage).toBeDefined();
      expect(attachToolImages).toHaveBeenCalledWith(toolMessage, imagePaths, controller.signal);
      expect(attachToolImages.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(host.saveToolMessage).mock.invocationCallOrder[0],
      );
      expect(typeof toolMessage?.content).toBe('string');
      expect(toolMessage?.content).not.toContain('base64');
      if (attachment.error) expect(toolMessage?.content).toContain(attachment.error);
      expect(host.saveToolMessage).toHaveBeenCalledWith('capture_test_evidence', toolMessage?.content, toolMessage?.tool_call_id);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('keeps registered MCP images private while attaching them before saving the tool observation', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const llmComplete = vi.fn()
      .mockResolvedValueOnce({
        id: 'capture', created: 1, raw: {},
        content: JSON.stringify({ toolCalls: [{ tool: 'mcp__cua-driver__get_state', args: {} }] }),
      })
      .mockResolvedValueOnce({ id: 'answer', created: 2, raw: {}, content: '{"finalResponse":"Screen inspected."}' });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    const imageRef = 'tool-image:11111111-1111-4111-8111-111111111111';
    const registerToolImages = vi.fn(async () => ({ refs: [imageRef] }));
    const attachRegisteredToolImages = vi.fn(async () => ({ attached: 1 }));
    Object.assign(host, { registerToolImages, attachRegisteredToolImages });
    host.toolManager.execute = vi.fn(async (
      _calls,
      _onProgress,
      context?: ToolExecutionContext,
    ) => {
      expect(context?.registerToolImages).toBe(registerToolImages);
      return [{
        tool: 'mcp__cua-driver__get_state' as AgentAction['type'],
        success: true,
        output: 'desktop screenshot 1x1 px\n[1 image available for visual inspection.]',
        imageRefs: [imageRef],
      }];
    });
    const controller = new AbortController();

    try {
      await runAgentReactLoop(host, controller);

      const toolMessage = vi.mocked(host.conversation.addMessage).mock.calls
        .map(([message]) => message).find((message) => message.role === 'tool');
      expect(toolMessage).toBeDefined();
      expect(attachRegisteredToolImages).toHaveBeenCalledExactlyOnceWith(
        toolMessage,
        [imageRef],
        controller.signal,
      );
      expect(attachRegisteredToolImages.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(host.saveToolMessage).mock.invocationCallOrder[0],
      );
      expect(toolMessage?.content).toBe('desktop screenshot 1x1 px\n[1 image available for visual inspection.]');
      expect(JSON.stringify(toolMessage)).not.toContain('base64');
      expect(host.saveToolMessage).toHaveBeenCalledWith(
        'mcp__cua-driver__get_state',
        toolMessage?.content,
        toolMessage?.tool_call_id,
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it('pauses the periodic status while the provider waits on a rate limit and resumes when the retry is sent', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const llmComplete = vi.fn().mockImplementationOnce(async (request: { onRetry?: (event: LLMRetryEvent) => void }) => {
      request.onRetry?.({ phase: 'waiting', delayMs: 2_000, attempt: 1, maxAttempts: 3, reason: 'Autohand AI uncached input-token throughput' });
      request.onRetry?.({ phase: 'retrying', attempt: 1, maxAttempts: 3 });
      return { id: 'answer', created: 1, raw: {}, content: '{"finalResponse":"Done."}' };
    });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(host.stopStatusUpdates).toHaveBeenCalled();
      expect(host.setSpinnerStatus).toHaveBeenCalledWith(
        'Waiting 2s for Autohand AI uncached input-token throughput (retry 1/3)... (esc to interrupt)',
      );
      const stopOrder = vi.mocked(host.stopStatusUpdates).mock.invocationCallOrder[0];
      const resumeOrder = vi.mocked(host.startStatusUpdates).mock.invocationCallOrder
        .find((order) => order > stopOrder);
      expect(resumeOrder).toBeDefined();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('counts down the wait once a second and stops updating when the retry starts', () => {
    vi.useFakeTimers();
    const host = {
      inkRenderer: { setStatus: vi.fn() } as unknown as AgentReactLoopHost['inkRenderer'],
      setSpinnerStatus: vi.fn(),
      startStatusUpdates: vi.fn(),
      stopStatusUpdates: vi.fn(),
    };

    try {
      const wait = createRetryWaitStatus(host);
      wait.handle({ phase: 'waiting', delayMs: 3_000, attempt: 2, maxAttempts: 3, reason: 'Autohand AI request rate limit' });
      expect(host.stopStatusUpdates).toHaveBeenCalledTimes(1);
      expect(host.setSpinnerStatus).toHaveBeenLastCalledWith(
        'Waiting 3s for Autohand AI request rate limit (retry 2/3)... (esc to interrupt)',
      );
      vi.advanceTimersByTime(1_000);
      expect(host.setSpinnerStatus).toHaveBeenLastCalledWith(
        'Waiting 2s for Autohand AI request rate limit (retry 2/3)... (esc to interrupt)',
      );
      expect(host.inkRenderer?.setStatus).toHaveBeenLastCalledWith(
        'Waiting 2s for Autohand AI request rate limit (retry 2/3)... (esc to interrupt)',
      );

      wait.handle({ phase: 'retrying', attempt: 2, maxAttempts: 3 });
      expect(host.startStatusUpdates).toHaveBeenCalledTimes(1);
      const renders = host.setSpinnerStatus.mock.calls.length;
      vi.advanceTimersByTime(5_000);
      expect(host.setSpinnerStatus.mock.calls.length).toBe(renders);

      // Disposing after a resume must not resume twice.
      wait.dispose();
      expect(host.startStatusUpdates).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('omits prompt cache affinity while the experimental gate is disabled', async () => {
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValue({
      id: 'final-response',
      created: 1,
      content: '{"finalResponse":"Done."}',
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.sessionManager.getCurrentSession = vi.fn(() => ({
      metadata: { sessionId: 'session-123' },
    }));

    await runAgentReactLoop(host, new AbortController());

    expect(llmComplete.mock.calls[0]?.[0]?.promptCache).toBeUndefined();
    expect(llmComplete.mock.calls[0]?.[0]?.sessionId).toBe('session-123');
  });

  it('uses a stable opaque session cache key even when the active provider changes', async () => {
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValue({
      id: 'final-response',
      created: 1,
      content: '{"finalResponse":"Done."}',
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.sessionManager.getCurrentSession = vi.fn(() => ({
      metadata: { sessionId: 'session-123' },
    }));
    host.isPromptCachingEnabled = () => true;

    host.activeProvider = 'openai';
    await runAgentReactLoop(host, new AbortController());
    host.activeProvider = 'anthropic';
    await runAgentReactLoop(host, new AbortController());

    expect(llmComplete).toHaveBeenCalledTimes(2);
    expect(llmComplete.mock.calls[0]?.[0]?.promptCache).toEqual({
      key: 'ahpc_DzK47b3oj6VjrqBwQcBE1QfMuE8dOKcQsbV0KLKX-S8',
    });
    expect(llmComplete.mock.calls[1]?.[0]?.promptCache).toEqual({
      key: 'ahpc_DzK47b3oj6VjrqBwQcBE1QfMuE8dOKcQsbV0KLKX-S8',
    });
    expect(llmComplete.mock.calls[0]?.[0]?.promptCache?.key).not.toContain('session-123');
  });

  it('preserves provider reasoning blocks on the stored assistant turn', async () => {
    const parser = new ReactionParser();
    const reasoningBlocks = [{ type: 'thinking', thinking: '', signature: 'sig-1' }];
    const llmComplete = vi.fn().mockResolvedValue({
      id: 'final-response',
      created: 1,
      content: '{"finalResponse":"Done."}',
      reasoningBlocks,
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);

    await runAgentReactLoop(host, new AbortController());

    expect(host.conversation.addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', reasoningBlocks }),
    );
  });

  it('omits reasoning blocks from the assistant turn when the provider reports none', async () => {
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValue({
      id: 'final-response',
      created: 1,
      content: '{"finalResponse":"Done."}',
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);

    await runAgentReactLoop(host, new AbortController());

    const assistantTurn = (host.conversation.addMessage as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0])
      .find((message) => message.role === 'assistant');
    expect(assistantTurn).toBeDefined();
    expect(assistantTurn).not.toHaveProperty('reasoningBlocks');
  });

  it('omits prompt cache affinity when no session is active', async () => {
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValue({
      id: 'final-response',
      created: 1,
      content: '{"finalResponse":"Done."}',
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);

    await runAgentReactLoop(host, new AbortController());

    expect(llmComplete.mock.calls[0]?.[0]?.promptCache).toBeUndefined();
  });

  it('keeps the react loop behind an explicit typed host adapter', () => {
    const loopSource = readFileSync('src/core/agent/ReactLoopRunner.ts', 'utf-8');
    const agentSource = readFileSync('src/core/agent.ts', 'utf-8');

    expect(loopSource).not.toContain('[key: string]: any');
    expect(agentSource).not.toContain('runAgentReactLoop(this as unknown as AgentReactLoopHost');
  });

  it('does not include model-provided tool names in composer status', () => {
    expect(formatComposerToolCallStatus(1)).toBe('Calling tool...');
    expect(formatComposerToolCallStatus(3)).toBe('Calling 3 tools...');
  });

  it('shows completed tool output by default and only hides it when explicitly silenced', () => {
    expect(shouldDisplayToolOutput({ ui: {} } as any)).toBe(true);
    expect(shouldDisplayToolOutput({ ui: { silentToolOutput: false } } as any)).toBe(true);
    expect(shouldDisplayToolOutput({ ui: { silentToolOutput: true } } as any)).toBe(false);
  });

  it('shows a tool the user interrupted as interrupted, not as a failed tool', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addToolOutput = vi.fn();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'tool-call', created: 1, raw: {},
      content: JSON.stringify({ thought: 'Run it.', toolCalls: [{ tool: 'run_command', args: { command: 'sleep', args: ['30'] } }] }),
    });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.ui = { silentToolOutput: false };
    host.inkRenderer = {
      setStatus: vi.fn(), addToolCall: vi.fn(), addToolOutputBatch: vi.fn(), addToolOutput,
      setThinking: vi.fn(), setElapsed: vi.fn(), setTokens: vi.fn(), setWorking: vi.fn(), setFinalResponse: vi.fn(),
    };
    const controller = new AbortController();
    host.toolManager.execute = vi.fn(async (_calls, onResult) => {
      controller.abort();
      const result = { tool: 'run_command' as const, success: false as const, kind: 'aborted' as const, error: 'Tool execution aborted.' };
      onResult(0, result);
      return [result];
    });

    try {
      await runAgentReactLoop(host, controller);
      expect(addToolOutput).toHaveBeenCalledWith('run_command', false, 'Interrupted', undefined, undefined, { interrupted: true });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('logs parsed tool calls to Ink by default before completed tool output', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addToolCall = vi.fn();
    const addToolOutput = vi.fn();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          thought: 'I need to inspect the entrypoint before answering.',
          toolCalls: [
            {
              tool: 'read_file',
              args: { path: 'src/index.ts' },
            },
          ],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"The entrypoint is src/index.ts."}',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.ui = { showThinking: true, silentToolOutput: false };
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall,
      addToolOutputBatch: vi.fn(),
      addToolOutput,
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };
    host.toolManager.execute = vi.fn(async (_calls, onResult) => {
      const result = {
        tool: 'read_file' as const,
        success: true,
        output: 'console.log("hello");',
      };
      onResult(0, result);
      return [result];
    });

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(addToolCall).toHaveBeenCalledWith('read_file', 'src/index.ts');
      expect(addToolCall.mock.invocationCallOrder[0]).toBeLessThan(addToolOutput.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER);
      expect(addToolOutput).toHaveBeenCalledWith(
        'read_file',
        true,
        expect.stringContaining('src/index.ts'),
        'I need to inspect the entrypoint before answering.',
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  describe('compact tool output', () => {
    const FULL = Array.from({ length: 83 }, (_, index) => `line ${index + 1}`).join('\n');

    async function runOneTool(
      result: { tool: 'fetch_url' | 'run_command'; success: boolean; output?: string; error?: string },
      ui: Record<string, unknown>,
      withInk = true,
    ) {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const addToolOutput = vi.fn();
      const llmComplete = vi
        .fn()
        .mockResolvedValueOnce({
          id: 'tool-call',
          created: 1,
          content: JSON.stringify({ toolCalls: [{ tool: result.tool, args: { url: 'https://example.test', command: 'bun', args: ['test'] } }] }),
          raw: {},
        })
        .mockResolvedValueOnce({ id: 'answer', created: 2, content: '{"finalResponse":"Done."}', raw: {} });
      const host = createReactLoopTestHost(llmComplete, new ReactionParser());
      host.runtime.config.ui = ui;
      if (withInk) {
        host.inkRenderer = {
          setStatus: vi.fn(),
          addToolCall: vi.fn(),
          addToolOutputBatch: vi.fn(),
          addToolOutput,
          setThinking: vi.fn(),
          setElapsed: vi.fn(),
          setTokens: vi.fn(),
          setWorking: vi.fn(),
          setFinalResponse: vi.fn(),
        };
      }
      host.toolManager.execute = vi.fn(async (_calls, onResult) => {
        onResult(0, result);
        return [result];
      });
      let logged = '';
      try {
        await runAgentReactLoop(host, new AbortController());
        logged = logSpy.mock.calls.flat().join('\n');
      } finally {
        logSpy.mockRestore();
      }
      const recorded = JSON.stringify(vi.mocked(host.conversation.addMessage).mock.calls);
      return { addToolOutput, logged, recorded };
    }

    it('shows a short preview by default and keeps the full result for expansion', async () => {
      const { addToolOutput } = await runOneTool({ tool: 'fetch_url', success: true, output: FULL }, {});

      expect(addToolOutput).toHaveBeenCalledExactlyOnceWith('fetch_url', true, 'line 1\nline 2\nline 3', undefined, FULL);
    });

    it('still records the complete result for the model', async () => {
      const { recorded } = await runOneTool({ tool: 'fetch_url', success: true, output: FULL }, {});

      expect(recorded).toContain('line 83');
    });

    it('shows everything when ui.toolOutput is full', async () => {
      const { addToolOutput } = await runOneTool({ tool: 'fetch_url', success: true, output: FULL }, { toolOutput: 'full' });

      expect(addToolOutput).toHaveBeenCalledExactlyOnceWith('fetch_url', true, FULL, undefined);
    });

    it('previews the end of a failed command and keeps the whole error', async () => {
      const { addToolOutput } = await runOneTool({ tool: 'run_command', success: false, error: FULL }, {});

      expect(addToolOutput).toHaveBeenCalledExactlyOnceWith(
        'run_command', false, 'line 79\nline 80\nline 81\nline 82\nline 83', undefined, FULL,
      );
    });

    it('prints the complete result where nothing can be expanded later', async () => {
      const { logged } = await runOneTool({ tool: 'fetch_url', success: true, output: FULL }, {}, false);

      expect(logged).toContain('line 83');
    });
  });

  it('passes the instruction signal to tools and skips the exhaustion summary after abort', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const controller = new AbortController();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'tool-call',
      created: 1,
      content: JSON.stringify({
        thought: 'Inspect the file.',
        toolCalls: [{ tool: 'read_file', args: { path: 'src/index.ts' } }],
      }),
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.toolManager.execute = vi.fn(async () => {
      controller.abort();
      return [{
        tool: 'read_file',
        success: false,
        kind: 'aborted',
        error: 'Tool execution aborted.',
      }];
    });

    try {
      await runAgentReactLoop(host, controller);

      expect(host.toolManager.execute).toHaveBeenCalledWith(
        [expect.objectContaining({ tool: 'read_file' })],
        expect.any(Function),
        expect.objectContaining({ signal: controller.signal }),
      );
      expect(llmComplete).toHaveBeenCalledTimes(1);
      expect(host.conversation.addSystemNote).not.toHaveBeenCalledWith(
        expect.stringContaining('used all available iterations'),
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it('stops at a completed tool-step boundary before another model call', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          thought: 'Inspect the entrypoint.',
          toolCalls: [{ tool: 'read_file', args: { path: 'src/index.ts' } }],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer-that-must-not-run',
        created: 2,
        content: '{"finalResponse":"This step must remain suspended."}',
        raw: {},
      });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.toolManager.execute = vi.fn(async () => [{
      tool: 'read_file',
      success: true,
      output: 'export const entrypoint = true;',
    }]);
    const onStepFinish = vi.fn(async () => true);

    try {
      const result = await runAgentReactLoop(host, new AbortController(), {
        onStepFinish,
      });

      expect(result).toEqual({ status: 'stopped', stepNumber: 1 });
      expect(onStepFinish).toHaveBeenCalledWith({
        stepNumber: 1,
        thought: 'Inspect the entrypoint.',
        toolCalls: [expect.objectContaining({
          tool: 'read_file',
          args: { path: 'src/index.ts' },
        })],
        toolResults: [{
          tool: 'read_file',
          success: true,
          output: 'export const entrypoint = true;',
        }],
      });
      expect(llmComplete).toHaveBeenCalledTimes(1);
      expect(host.conversation.addSystemNote).not.toHaveBeenCalledWith(
        expect.stringContaining('used all available iterations'),
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it('does not attach the agent cache namespace to the exhaustion summary request', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          thought: 'Inspect the entrypoint.',
          toolCalls: [{ tool: 'read_file', args: { path: 'src/index.ts' } }],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'exhaustion-summary',
        created: 2,
        content: 'Inspected the entrypoint; implementation remains.',
        raw: {},
      });
    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.agent = { maxIterations: 1, debug: false };
    host.sessionManager.getCurrentSession = vi.fn(() => ({
      metadata: { sessionId: 'session-123' },
    }));
    host.isPromptCachingEnabled = () => true;
    host.toolManager.execute = vi.fn(async () => [{
      tool: 'read_file',
      success: true,
      output: 'export const entrypoint = true;',
    }]);

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(2);
      expect(llmComplete.mock.calls[0]?.[0]?.promptCache).toEqual({
        key: 'ahpc_DzK47b3oj6VjrqBwQcBE1QfMuE8dOKcQsbV0KLKX-S8',
      });
      expect(llmComplete.mock.calls[1]?.[0]?.promptCache).toBeUndefined();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('does not account for or publish a completion returned after provider abort', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const controller = new AbortController();
    const llmComplete = vi.fn(async () => {
      controller.abort();
      return {
        id: 'late-completion',
        created: 1,
        content: '{"finalResponse":"This must not be published."}',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        raw: {},
      };
    });
    const host = createReactLoopTestHost(llmComplete, parser);

    try {
      await runAgentReactLoop(host, controller);

      expect(host.totalTokensUsed).toBe(0);
      expect(host.conversation.addMessage).not.toHaveBeenCalled();
      expect(host.saveAssistantMessage).not.toHaveBeenCalled();
      expect(host.emitOutput).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message' }));
      expect(host.toolManager.execute).not.toHaveBeenCalled();
      expect(host.stopStatusUpdates).toHaveBeenCalled();
      expect(host.runtime.spinner?.stop).toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('does not interpolate model thought text into Ink status updates', () => {
    const source = readFileSync('src/core/agent/ReactLoopRunner.ts', 'utf-8');

    expect(source).not.toContain('Thinking: ${thoughtPreview}');
    expect(source).not.toContain('Calling: ${toolNames}');
  });

  it('does not replace Ink activity verbs with tool lifecycle text', () => {
    const source = readFileSync('src/core/agent/ReactLoopRunner.ts', 'utf-8');

    expect(source).not.toContain('host.inkRenderer.setStatus(formatComposerToolCallStatus');
    expect(source).not.toContain("host.inkRenderer.setStatus('Running tool...')");
    expect(source).not.toContain("host.inkRenderer.setStatus('Responding...')");
    expect(source).not.toContain("host.inkRenderer.setStatus('Thinking...')");
  });

  it('detects meta final responses that promise an answer instead of answering', () => {
    expect(
      isDeferredFinalResponse(
        'I now have a comprehensive understanding of the repository. Let me provide a clear, informative summary about this repo to the user.',
      ),
    ).toBe(true);
    expect(
      isDeferredFinalResponse(
        "I'll perform a comprehensive code review of the workspace. Let me start by gathering context about the project structure and recent changes.",
      ),
    ).toBe(true);
    expect(
      isDeferredFinalResponse(
        'First, let me check the git status and recent changes more thoroughly.',
      ),
    ).toBe(true);
    expect(
      isDeferredFinalResponse(
        'I need to continue gathering information for the comprehensive code review. The glob for test files returned nothing, so let me search differently.',
      ),
    ).toBe(true);
    expect(
      isDeferredFinalResponse(
        [
          'Got it — that sounds like the autocomplete layer is now swallowing editor-editing keys.',
          '',
          'I’ll need to inspect the actual current implementation before changing anything, especially:',
          '- src/ui/inputPrompt.ts',
          '- src/ui/ink/AgentUI.tsx',
          '- related Composer/input tests',
          '',
          'SITREP:',
          '- Done: Confirmed this is a regression in key handling.',
          '- Status: blocked by this turn’s no-tool constraint.',
          '- Next: I should inspect the relevant input/autocomplete code.',
        ].join('\n'),
      ),
    ).toBe(true);
  });

  it('allows real concise answers and summaries', () => {
    expect(isDeferredFinalResponse('This repo is a TypeScript CLI built with React and Ink.')).toBe(false);
    expect(
      isDeferredFinalResponse(
        'Let me explain why this repo exits early: the model returned a planning sentence instead of an answer.',
      ),
    ).toBe(false);
    expect(
      isDeferredFinalResponse(
        'Let me summarize: the CLI is TypeScript, Ink, Bun, and Vitest.',
      ),
    ).toBe(false);
    expect(
      isDeferredFinalResponse(
        'I can now answer: the branch is read from .git/HEAD first.',
      ),
    ).toBe(false);
    expect(
      isDeferredFinalResponse(
        'Here is the summary:\n- TypeScript CLI\n- Ink UI\n- Vitest tests',
      ),
    ).toBe(false);
  });

  it('renders deferred-sounding text by default instead of spending a repair turn', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addSystemNote = vi.fn();
    const emitOutput = vi.fn();
    const deferredText =
      'I need to continue gathering information for the comprehensive code review. The glob for test files returned nothing, so let me search differently.';
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'deferred',
        created: 1,
        content: deferredText,
        raw: {},
      });

    const host = {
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
        addSystemNote,
        history: vi.fn(() => []),
      },
      cleanupModelResponse: (content: string) => content.trim(),
      emitOutput,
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

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(1);
      expect(addSystemNote).not.toHaveBeenCalled();
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: deferredText,
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('repairs empty no-tool responses without saving them or forbidding tools', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addMessage = vi.fn();
    const addSystemNote = vi.fn();
    const emitOutput = vi.fn();
    const saveAssistantMessage = vi.fn(async () => {});
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'empty',
        created: 1,
        content: '',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'The codebase has src, tests, docs, and configuration files.',
        raw: {},
      });

    const host = {
      activeProvider: undefined,
      autoReportManager: {
        reportError: vi.fn(async () => {}),
      },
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
        addMessage,
        addSystemNote,
        history: vi.fn(() => []),
      },
      cleanupModelResponse: (content: string) => content.trim(),
      emitOutput,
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
      saveAssistantMessage,
      saveToolMessage: vi.fn(async () => {}),
      searchQueries: [],
      sessionManager: {
        getCurrentSession: vi.fn(() => null),
      },
      sessionStartedAt: Date.now(),
      sessionTokensUsed: 0,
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
      totalTokensUsed: 0,
      updateContextUsage: vi.fn(),
      writeDebugLine: vi.fn(),
    } satisfies AgentReactLoopHost;

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(2);
      expect(addMessage).toHaveBeenCalledTimes(1);
      expect(addMessage).toHaveBeenCalledWith({
        role: 'assistant',
        content: 'The codebase has src, tests, docs, and configuration files.',
      });
      expect(saveAssistantMessage).toHaveBeenCalledTimes(1);
      expect(addSystemNote).toHaveBeenCalledWith(expect.stringContaining('emitted no usable finalResponse and no tool calls'));
      expect(addSystemNote).toHaveBeenCalledWith(expect.stringContaining('emit the required tool call'));
      expect(addSystemNote).not.toHaveBeenCalledWith(expect.stringContaining('Do not call any more tools'));
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: 'The codebase has src, tests, docs, and configuration files.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('does not save JSON-only no-tool responses that clean to empty', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser({
      cleanupModelResponse: (content) => content.replace(/^\{\s*"toolCalls"\s*:\s*\[\s*\]\s*\}$/u, '').trim(),
    });
    const addMessage = vi.fn();
    const addSystemNote = vi.fn();
    const emitOutput = vi.fn();
    const saveAssistantMessage = vi.fn(async () => {});
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'json-only',
        created: 1,
        content: '{"toolCalls":[]}',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'The codebase structure lives under src and tests.',
        raw: {},
      });

    const host = {
      activeProvider: undefined,
      autoReportManager: {
        reportError: vi.fn(async () => {}),
      },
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
        addMessage,
        addSystemNote,
        history: vi.fn(() => []),
      },
      cleanupModelResponse: (content: string) => content.replace(/^\{\s*"toolCalls"\s*:\s*\[\s*\]\s*\}$/u, '').trim(),
      emitOutput,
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
      saveAssistantMessage,
      saveToolMessage: vi.fn(async () => {}),
      searchQueries: [],
      sessionManager: {
        getCurrentSession: vi.fn(() => null),
      },
      sessionStartedAt: Date.now(),
      sessionTokensUsed: 0,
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
      totalTokensUsed: 0,
      updateContextUsage: vi.fn(),
      writeDebugLine: vi.fn(),
    } satisfies AgentReactLoopHost;

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(2);
      expect(addMessage).toHaveBeenCalledTimes(1);
      expect(saveAssistantMessage).toHaveBeenCalledTimes(1);
      expect(addSystemNote).toHaveBeenCalledWith(expect.stringContaining('no usable finalResponse and no tool calls'));
      expect(addSystemNote).not.toHaveBeenCalledWith(expect.stringContaining('Do not call any more tools'));
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: 'The codebase structure lives under src and tests.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('recovers from repeated invalid deferred responses without auto-reporting the turn', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addSystemNote = vi.fn();
    const emitOutput = vi.fn();
    const reportError = vi.fn(async () => {});
    const setComposerFinalResponse = vi.fn();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'deferred-1',
        created: 1,
        content: 'Let me run the focused regression test before changing anything.',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'deferred-2',
        created: 2,
        content: 'SITREP:\n- Status: blocked by no-tool constraint.\n- Next: inspect the React loop.',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'deferred-recovery',
        created: 3,
        content: 'The React loop needs a final-answer recovery after repeated deferred responses.',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.activeProvider = 'openai';
    host.autoReportManager.reportError = reportError;
    host.conversation.addSystemNote = addSystemNote;
    host.emitOutput = emitOutput;
    host.setComposerFinalResponse = setComposerFinalResponse;
    host.responseCompletionHooks = [
      ({ response }) => response.includes('focused regression test') ||
        response.includes('blocked by no-tool constraint')
          ? {
              kind: 'invalid_deferred_action',
              reason: response.includes('blocked by no-tool constraint')
                ? 'blocked_without_tools'
                : 'announced_action_without_tool',
              excerpt: response,
            }
          : undefined,
    ];

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(3);
      expect(addSystemNote).toHaveBeenCalledTimes(2);
      expect(addSystemNote).toHaveBeenLastCalledWith(expect.stringContaining('Tools are unavailable for one recovery response'));
      expect(reportError).not.toHaveBeenCalled();
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: 'The React loop needs a final-answer recovery after repeated deferred responses.',
      });
      expect(emitOutput).not.toHaveBeenCalledWith({
        type: 'message',
        content: 'The model stopped before providing a usable answer. Please retry the request.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('shows tool-list answers instead of the premature-stop fallback', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const emitOutput = vi.fn();
    const toolListAnswer = [
      "I'll provide the tools I have for you:",
      '- read_file and find_grep for source inspection',
      '- apply_patch for focused edits',
      '- shell for validation commands',
    ].join('\n');
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'tool-list-answer',
      created: 1,
      content: toolListAnswer,
      raw: {},
    });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.emitOutput = emitOutput;

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(1);
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: toolListAnswer,
      });
      expect(emitOutput).not.toHaveBeenCalledWith({
        type: 'message',
        content: 'The model stopped before providing a usable answer. Please retry the request.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('uses host completion hooks before ending a no-tool turn', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addSystemNote = vi.fn();
    const emitOutput = vi.fn();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'custom-invalid',
        created: 1,
        content: 'CUSTOM_DEFERRED_MARKER',
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: 'Finished with a real answer.',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.conversation.addSystemNote = addSystemNote;
    host.emitOutput = emitOutput;
    host.responseCompletionHooks = [
      ({ response }) => response === 'CUSTOM_DEFERRED_MARKER'
        ? {
            kind: 'invalid_deferred_action',
            reason: 'announced_action_without_tool',
            excerpt: response,
          }
        : undefined,
    ];

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledTimes(2);
      expect(addSystemNote).toHaveBeenCalledWith(expect.stringContaining('CUSTOM_DEFERRED_MARKER'));
      expect(emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: 'Finished with a real answer.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('accumulates actual provider usage for a turn', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'answer',
      created: 1,
      content: 'Done.',
      usage: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      },
      raw: {},
    });

    const host = createReactLoopTestHost(llmComplete, parser);
    const setContextTokens = vi.fn();
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall: vi.fn(),
      addToolOutputBatch: vi.fn(),
      addToolOutput: vi.fn(),
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setContextTokens,
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(host.currentTurnActualUsage).toEqual({
        kind: 'actual',
        provider: undefined,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      });
      expect(host.currentTurnHadUnavailableUsage).toBe(false);
      expect(host.totalTokensUsed).toBe(15);
      expect(setContextTokens).toHaveBeenCalledWith({ used: 10, total: 128000 });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('marks missing provider usage as unavailable instead of zero', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'answer',
      created: 1,
      content: 'Done.',
      raw: {},
    });

    const host = createReactLoopTestHost(llmComplete, parser);

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(host.currentTurnActualUsage).toEqual({
        kind: 'unavailable',
        provider: undefined,
        reason: 'not_reported',
      });
      expect(host.currentTurnHadUnavailableUsage).toBe(true);
      expect(host.totalTokensUsed).toBe(0);
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each(['autohandai', 'openai', 'custom:fixture'] as const)(
    'keeps a compact tool envelope across changing goal and research work on %s', async (provider) => {
      const complete = vi.fn().mockResolvedValue({ id: 'compact', created: 1, content: 'Done.', raw: {} });
      const host = createReactLoopTestHost(complete, new ReactionParser());
      host.activeProvider = provider;
      host.llm.getCapabilities = () => ({ nativeToolCalling: true, maxTools: 128 });
      const tools = [
        { name: 'run_tool_script', description: 'Run a tool program' },
        { name: 'tool_search', description: 'Discover tool schemas' },
        { name: 'ask_followup_question', description: 'Ask the user' },
        { name: 'get_goal', description: 'Inspect the goal' },
        { name: 'research_search', description: 'Search research sources' },
        ...Array.from({ length: 150 }, (_, i) => ({ name: `fixture_${i}`, description: 'Read and edit code' })),
      ];
      host.toolManager.toFunctionDefinitions = () => tools;
      for (const content of ['Read and edit code', 'Inspect get_goal', 'Use research_search']) {
        host.conversation.history = () => [{ role: 'user', content }];
        await runAgentReactLoop(host, new AbortController());
      }
      const envelopes = complete.mock.calls.map(([request]) => JSON.stringify(request.tools));
      expect(new Set(envelopes).size).toBe(1);
      expect(JSON.parse(envelopes[0]).map((tool: { name: string }) => tool.name)).toEqual([
        'ask_followup_question', 'run_tool_script', 'tool_search',
      ]);
    },
  );

  it('bounds the actual native request after cached tool selection reaches the Grok limit', async () => {
    const complete = vi.fn().mockResolvedValue({ id: 'bounded', created: 1, content: 'Done.', raw: {} });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.activeProvider = 'autohandai';
    host.runtime.config.autohandai = { plan: 'cloud' };
    host.isPromptCachingEnabled = () => true;
    host.llm.getCapabilities = () => ({ nativeToolCalling: true, maxTools: 128 });
    host.conversation.history = () => [{ role: 'user', content: 'Use my computer to inspect the window' }];
    host.toolManager.toFunctionDefinitions = () => [
      ...Array.from({ length: 134 }, (_, i) => ({ name: `fixture_${i}`, description: 'computer window' })),
      { name: 'tool_search', description: 'Search available capabilities' },
      { name: 'mcp__autohand-computer-use__get_window_state', description: 'Inspect the window' },
    ];
    await runAgentReactLoop(host, new AbortController());
    const sent = complete.mock.calls[0]?.[0].tools;
    expect(sent).toHaveLength(128);
    expect(sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'tool_search' }),
      expect.objectContaining({ name: 'mcp__autohand-computer-use__get_window_state' }),
    ]));
  });

  it('does not send native tool schemas to providers without native tool-call capability', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'answer',
      created: 1,
      content: '{"finalResponse":"Done.","toolCalls":[]}',
      raw: {},
    });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.activeProvider = 'openrouter';
    host.toolManager.toFunctionDefinitions = vi.fn(() => [
      {
        name: 'read_file',
        description: 'Read a file',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ]);

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledWith(expect.not.objectContaining({
        tools: expect.any(Array),
        toolChoice: expect.anything(),
      }));
      expect(host.emitOutput).toHaveBeenCalledWith({
        type: 'message',
        content: 'Done.',
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it('continues sending native tool schemas to providers with native tool-call capability', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'answer',
      created: 1,
      content: 'Done.',
      raw: {},
    });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.activeProvider = 'openai';
    host.llm = {
      complete: llmComplete,
      getName: () => 'openai',
      getCapabilities: () => ({ nativeToolCalling: true }),
      isAvailable: vi.fn(async () => true),
      listModels: vi.fn(async () => []),
      setModel: vi.fn(),
    };
    host.toolManager.toFunctionDefinitions = vi.fn(() => [
      {
        name: 'read_file',
        description: 'Read a file',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ]);

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(llmComplete).toHaveBeenCalledWith(expect.objectContaining({
        tools: [
          expect.objectContaining({
            name: 'read_file',
          }),
        ],
        toolChoice: 'auto',
      }));
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('ReactLoopRunner prompt-cache tool stability', () => {
  const definitions = [
    { name: 'read_file', description: 'Read a file', parameters: { type: 'object' as const, properties: {} } },
    { name: 'write_file', description: 'Write a file', parameters: { type: 'object' as const, properties: {} } },
  ];

  // The first request follows a request to fix something, so the editing tools
  // are relevant; by the second request the recent messages no longer mention
  // editing, which is exactly when relevance filtering would shrink the list.
  async function advertisedToolsPerIteration(
    configure: (host: AgentReactLoopHost) => void,
    instructions = ['fix the parser', 'thanks'],
  ): Promise<string[][]> {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const llmComplete = vi.fn()
        .mockResolvedValueOnce({ id: 'tool', created: 1, raw: {},
          content: JSON.stringify({ toolCalls: [{ tool: 'read_file', args: { path: 'a.ts' } }] }) })
        .mockResolvedValueOnce({ id: 'answer', created: 2, raw: {}, content: '{"finalResponse":"Done."}' });
      const host = createReactLoopTestHost(llmComplete, new ReactionParser());
      host.toolManager.toFunctionDefinitions = vi.fn(() => definitions);
      host.toolManager.execute = vi.fn().mockResolvedValue([{ tool: 'read_file', success: true, output: 'code' }]);
      host.sessionManager.getCurrentSession = vi.fn(() => ({ metadata: { sessionId: 'session-123' } }));
      host.conversation.history = vi.fn(() => [{
        role: 'user' as const,
        content: instructions[Math.min(llmComplete.mock.calls.length, instructions.length - 1)],
      }]);
      configure(host);

      await runAgentReactLoop(host, new AbortController());

      const prepareRequest = host.contextOrchestrator.prepareRequest as ReturnType<typeof vi.fn>;
      return prepareRequest.mock.calls.map(([tools]) => (tools as Array<{ name: string }>).map((tool) => tool.name));
    } finally {
      logSpy.mockRestore();
    }
  }

  it('keeps the advertised tool list identical across iterations for Autohand AI cloud', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'cloud' };
      host.isPromptCachingEnabled = () => true;
    });

    expect(perIteration).toEqual([['read_file', 'write_file'], ['read_file', 'write_file']]);
  });

  it('preserves the cached cloud tool prefix when a read becomes an edit', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'cloud', model: 'grok-4.7' };
      host.isPromptCachingEnabled = () => true;
    }, ['read the parser', 'fix the parser']);

    expect(perIteration).toEqual([['read_file', 'write_file'], ['read_file', 'write_file']]);
  });

  it('keeps relevance filtering when there is no session cache key', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'cloud' };
      host.isPromptCachingEnabled = () => true;
      host.sessionManager.getCurrentSession = vi.fn(() => null);
    }, ['read the parser', 'fix the parser']);

    expect(perIteration).toEqual([['read_file'], ['read_file', 'write_file']]);
  });

  it('keeps the tool list stable for a session across turns', async () => {
    const promptCacheToolSet = new PromptCacheToolSet();
    const configure = (host: AgentReactLoopHost) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'cloud' };
      host.isPromptCachingEnabled = () => true;
      host.promptCacheToolSet = promptCacheToolSet;
    };
    await advertisedToolsPerIteration(configure);

    const nextTurn = await advertisedToolsPerIteration((host) => {
      configure(host);
      host.conversation.history = vi.fn(() => [{ role: 'user' as const, content: 'thanks' }]);
    });

    expect(nextTurn[0]).toEqual(['read_file', 'write_file']);
  });

  it('still filters tools by relevance for other providers', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'openai';
      host.isPromptCachingEnabled = () => true;
    });

    expect(perIteration).toEqual([['read_file', 'write_file'], ['read_file']]);
  });

  it('still filters tools by relevance when prompt caching is switched off for Autohand AI cloud', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'cloud' };
      host.isPromptCachingEnabled = () => false;
    });

    expect(perIteration).toEqual([['read_file', 'write_file'], ['read_file']]);
  });

  it('still filters tools by relevance for the Autohand AI local plan', async () => {
    const perIteration = await advertisedToolsPerIteration((host) => {
      host.activeProvider = 'autohandai';
      host.runtime.config.autohandai = { plan: 'local' };
      host.isPromptCachingEnabled = () => true;
    });

    expect(perIteration).toEqual([['read_file', 'write_file'], ['read_file']]);
  });
});

describe('ReactLoopRunner parallel tool grouping', () => {
  it('collapses consecutive same-tool calls into one log line', () => {
    const calls = [
      { id: '1', tool: 'read_file', args: { path: 'src/a.ts' } },
      { id: '2', tool: 'read_file', args: { path: 'src/b.ts' } },
      { id: '3', tool: 'read_file', args: { path: 'src/c.ts' } },
      { id: '4', tool: 'run_command', args: { command: 'bun test' } },
      { id: '5', tool: 'read_file', args: { path: 'src/d.ts' } },
    ] as unknown as ToolCallRequest[];

    expect(collapseToolCallLogLines(calls)).toEqual([
      { tool: 'read_file', detail: 'src/a.ts, src/b.ts (+1 more)' },
      { tool: 'run_command', detail: 'bun test' },
      { tool: 'read_file', detail: 'src/d.ts' },
    ]);
  });

  it('keeps single tool calls as individual log lines', () => {
    const calls = [
      { id: '1', tool: 'read_file', args: { path: 'src/a.ts' } },
      { id: '2', tool: 'glob', args: { pattern: 'src/**/*.ts' } },
    ] as unknown as ToolCallRequest[];

    expect(collapseToolCallLogLines(calls)).toEqual([
      { tool: 'read_file', detail: 'src/a.ts' },
      { tool: 'glob', detail: 'src/**/*.ts' },
    ]);
  });

  it('groups parallel same-tool results into a single batch render', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addToolCall = vi.fn();
    const addToolOutput = vi.fn();
    const addToolOutputBatch = vi.fn();
    const paths = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          thought: 'Reading the four files together.',
          toolCalls: paths.map((path) => ({ tool: 'read_file', args: { path } })),
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"Done reading."}',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.ui = { showThinking: true, silentToolOutput: false };
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall,
      addToolOutputBatch,
      addToolOutput,
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };
    host.toolManager.execute = vi.fn(async (calls: ToolCallRequest[], onResult) => {
      const results = calls.map((call) => ({
        tool: 'read_file' as const,
        success: true,
        output: `first\nsecond\nthird of ${String(call.args?.path)}`,
      }));
      results.forEach((result, index) => onResult(index, result));
      return results;
    });

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(addToolCall).toHaveBeenCalledTimes(1);
      expect(addToolCall).toHaveBeenCalledWith('read_file', 'src/a.ts, src/b.ts (+2 more)');
      expect(addToolOutput).not.toHaveBeenCalled();
      expect(addToolOutputBatch).toHaveBeenCalledTimes(1);
      const [items, thought] = addToolOutputBatch.mock.calls[0] as [
        Array<{ tool: string; label: string; detail?: string; success: boolean }>,
        string | undefined,
      ];
      expect(items).toHaveLength(4);
      expect(items.every((item) => item.tool === 'read_file' && item.success)).toBe(true);
      expect(items[0]?.label).toContain('a.ts');
      expect(items[0]?.detail).toContain('lines');
      expect(thought).toBe('Reading the four files together.');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('renders singleton tools individually while grouping same-tool batches', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addToolCall = vi.fn();
    const addToolOutput = vi.fn();
    const addToolOutputBatch = vi.fn();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          thought: 'Read both files then run the tests.',
          toolCalls: [
            { tool: 'read_file', args: { path: 'src/a.ts' } },
            { tool: 'read_file', args: { path: 'src/b.ts' } },
            { tool: 'run_command', args: { command: 'bun test' } },
          ],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"All done."}',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.ui = { showThinking: true, silentToolOutput: false };
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall,
      addToolOutputBatch,
      addToolOutput,
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };
    host.toolManager.execute = vi.fn(async (calls: ToolCallRequest[], onResult) => {
      const results = calls.map((call) => ({
        tool: call.tool,
        success: true,
        output: call.tool === 'run_command' ? '3 tests passed' : `contents of ${String(call.args?.path)}`,
      }));
      results.forEach((result, index) => onResult(index, result));
      return results;
    });

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(addToolCall).toHaveBeenCalledTimes(2);
      expect(addToolCall).toHaveBeenNthCalledWith(1, 'read_file', 'src/a.ts, src/b.ts');
      expect(addToolCall).toHaveBeenNthCalledWith(2, 'run_command', 'bun test');
      expect(addToolOutputBatch).toHaveBeenCalledTimes(1);
      const [items, thought] = addToolOutputBatch.mock.calls[0] as [
        Array<{ tool: string; label: string; success: boolean }>,
        string | undefined,
      ];
      expect(items).toHaveLength(2);
      expect(thought).toBe('Read both files then run the tests.');
      expect(addToolOutput).toHaveBeenCalledTimes(1);
      expect(addToolOutput).toHaveBeenCalledWith(
        'run_command',
        true,
        expect.stringContaining('bun test'),
        undefined,
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it('keeps file diff previews out of the grouped batch and renders leftovers individually', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const addToolCall = vi.fn();
    const addToolOutput = vi.fn();
    const addToolOutputBatch = vi.fn();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'tool-call',
        created: 1,
        content: JSON.stringify({
          toolCalls: [
            { tool: 'write_file', args: { path: 'src/a.ts' } },
            { tool: 'write_file', args: { path: 'src/b.ts' } },
          ],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"Files written."}',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.runtime.config.ui = { showThinking: false, silentToolOutput: false };
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall,
      addToolOutputBatch,
      addToolOutput,
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };
    host.toolManager.execute = vi.fn(async (calls: ToolCallRequest[], onResult) => {
      const results = calls.map((call) => ({
        tool: 'write_file' as const,
        success: true,
        output: String(call.args?.path).endsWith('a.ts')
          ? 'Added 3 lines, removed 1 line in src/a.ts'
          : 'File written successfully.',
      }));
      results.forEach((result, index) => onResult(index, result));
      return results;
    });

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(addToolCall).toHaveBeenCalledTimes(1);
      expect(addToolCall).toHaveBeenCalledWith('write_file', 'src/a.ts, src/b.ts');
      expect(addToolOutputBatch).not.toHaveBeenCalled();
      expect(addToolOutput).toHaveBeenCalledTimes(2);
      expect(addToolOutput).toHaveBeenCalledWith(
        'write_file',
        true,
        'File written successfully.',
        undefined,
      );
      expect(addToolOutput).toHaveBeenCalledWith(
        'write_file',
        true,
        expect.stringContaining('Added 3 lines'),
        undefined,
      );
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('failed tool observations', () => {
  it('retains successful sibling findings alongside a failed delegation error', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [{ tool: 'delegate_parallel', args: { tasks: [
        { agent_name: 'reader', task: 'Inspect code' }, { agent_name: 'writer', task: 'Inspect docs' },
      ] } }] }) })
      .mockResolvedValueOnce({ content: 'Repository evidence reviewed.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.commandOutputCaptured = true;
    host.toolManager.execute = vi.fn(async () => [{ tool: 'delegate_parallel', success: false,
      error: '[reader] Failed to complete task within 10 iterations.',
      output: '[reader] Failed: iteration limit\n[writer] Result: DOCUMENTATION_FINDINGS',
    }]);

    await runAgentReactLoop(host, new AbortController());

    const observation = vi.mocked(host.saveToolMessage).mock.calls[0]?.[1];
    expect(observation).toContain('DOCUMENTATION_FINDINGS');
    expect(observation).toContain('Failed to complete task within 10 iterations');
  });
});

describe('programmatic runtime operations', () => {
  async function fixture(script: string, review?: 'approved' | 'changes_requested' | 'unavailable') {
    const { ActionExecutor } = await import('../../../src/core/actionExecutor.js');
    const { FileActionManager } = await import('../../../src/actions/filesystem.js');
    const { ToolManager, DEFAULT_TOOL_DEFINITIONS, CODE_MODE_TOOL_DEFINITION } = await import('../../../src/core/toolManager.js');
    const { runCodeModeScript } = await import('../../../src/core/agent/CodeModeRunner.js');
    const events: string[] = [];
    const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({
      toolCalls: [{ tool: 'run_tool_script', args: { script } }],
    }) }).mockResolvedValue({ content: 'Verified runtime operation.' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const executor = new ActionExecutor({ runtime: host.runtime, files: new FileActionManager(process.cwd()),
      resolveWorkspacePath: relative => relative, confirmDangerousAction: async () => true });
    const manager = new ToolManager({
      definitions: [CODE_MODE_TOOL_DEFINITION, ...DEFAULT_TOOL_DEFINITIONS.filter(definition =>
        ['git_commit', 'run_command', 'smart_context_cropper'].includes(definition.name))],
      executor: async (action, context) => {
        if (action.type === 'run_tool_script') return runCodeModeScript(manager, {
          script: action.script, toolCallId: context?.toolCallId ?? 'script', signal: context?.signal, context,
        });
        if (action.type === 'git_commit') {
          events.push('commit executed');
          return { success: true, output: 'Fixture commit' };
        }
        if (action.type === 'run_command') {
          events.push('test executed');
          return { success: false, kind: 'command', error: 'Fixture compiler failure' };
        }
        return executor.executeForTool(action, context);
      },
      confirmApproval: async () => true,
    });
    host.toolManager = manager;
    if (review) {
      host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review: async checkpoint => {
        events.push(`review ${checkpoint}`);
        return { verdict: review, feedback: 'Fixture review' };
      } });
      host.captureAdvisorDiff = async () => 'Fixture diff';
    }
    return { host, events };
  }

  it.each(['approved', 'changes_requested', 'unavailable'] as const)(
    'preserves the commit checkpoint for a nested Git tool: %s', async review => {
      const { host, events } = await fixture('return await tools.git_commit({ message: "Fixture" });', review);
      await runAgentReactLoop(host, new AbortController());
      expect(events).toContain('review commit');
      if (review === 'approved') {
        expect(events.indexOf('review commit')).toBeLessThan(events.indexOf('commit executed'));
      } else {
        expect(events).not.toContain('commit executed');
      }
    },
  );

  it('reviews repeated nested test failures before allowing another scripted action', async () => {
    const { host, events } = await fixture(`
      await tools.run_command({ command: 'bun test' });
      await tools.run_command({ command: 'bun test' });
      return await tools.git_commit({ message: 'Must remain blocked' });
    `);
    const observeFailure = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    host.createCheckpointAdvisor = () => ({ observeFailure, review: async checkpoint => {
      events.push(`review ${checkpoint}`);
      return { verdict: 'changes_requested', feedback: 'Resolve the repeated test failure' };
    } });
    host.captureAdvisorDiff = async () => 'Fixture diff';
    await runAgentReactLoop(host, new AbortController());
    expect(events.filter(event => event === 'test executed')).toHaveLength(2);
    expect(events).toContain('review repeated_failure');
    expect(events).not.toContain('commit executed');
  });

  it('routes scripted context cropping through the live conversation handler', async () => {
    const { host } = await fixture('return await tools.smart_context_cropper({ crop_direction: "top", crop_amount: 2 });');
    vi.mocked(host.handleSmartContextCrop).mockResolvedValue('Cropped two messages');
    await runAgentReactLoop(host, new AbortController());
    expect(host.handleSmartContextCrop).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'smart_context_cropper', args: { crop_direction: 'top', crop_amount: 2 },
    }));
    expect(host.saveToolMessage).toHaveBeenCalledWith('run_tool_script', expect.stringContaining('Cropped two messages'), expect.any(String));
  });
});

describe('goal completion delivery', () => {
  it('finishes normally and applies steering if the goal changes during lane collection', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ content: 'Initial response' }).mockResolvedValue({ content: 'Answered the steer' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const lane = { id: 'cart', name: 'cart', goalId: 'old', agentName: 'worker', status: 'running' as const,
      startedAt: 0, description: 'Fix cart' };
    const messages: string[] = [];
    host.steering = { drain: () => messages.splice(0) };
    host.goalLanes = {
      pendingGoalLanes: vi.fn().mockReturnValueOnce([lane]).mockReturnValue([]),
      collectGoalReports: async () => { messages.push('Answer my new question'); return []; },
    };
    expect((await runAgentReactLoop(host, new AbortController())).status).toBe('completed');
    expect(host.saveUserMessage).toHaveBeenCalledWith('Answer my new question');
    expect(host.lastAssistantResponseForNotification).toBe('Answered the steer');
  });

  it('delivers steering received during a lane wait on the last model iteration', async () => {
    const complete = vi.fn().mockResolvedValue({ content: 'Here is the status' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    host.runtime.config.agent = { maxIterations: 1 };
    const messages: string[] = [];
    host.steering = { drain: () => messages.splice(0) };
    host.goalLanes = {
      pendingGoalLanes: () => [{ id: 'cart', name: 'cart', goalId: 'current', agentName: 'worker',
        status: 'running', startedAt: 0, description: 'Fix cart' }],
      collectGoalReports: async () => {
        messages.push('Include the slug status');
        return ['Lane wait timed out. Still running: cart.'];
      },
    };
    expect(await runAgentReactLoop(host, new AbortController())).toMatchObject({ status: 'incomplete', reason: 'iteration_limit' });
    expect(host.saveUserMessage).toHaveBeenCalledWith('Include the slug status');
    expect(messages).toEqual([]);
  });

  it('waits for lane evidence before sending a final answer for review', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: [{ tool: 'get_goal', args: {} }] }) })
      .mockResolvedValueOnce({ content: 'Verification pending' })
      .mockResolvedValue({ content: 'Verified the lane result' });
    const host = createReactLoopTestHost(complete, new ReactionParser());
    const lane = { id: 'cart', name: 'cart', goalId: 'current', agentName: 'worker',
      status: 'running' as const, startedAt: 0, description: 'Fix cart' };
    const pendingGoalLanes = vi.fn().mockReturnValueOnce([lane]).mockReturnValue([]);
    const collectGoalReports = vi.fn(async () => ['Cart tests passed in the lane']);
    host.goalLanes = { pendingGoalLanes, collectGoalReports };
    const review = vi.fn(async () => {
      expect(collectGoalReports).toHaveBeenCalledOnce();
      expect(host.saveUserMessage).toHaveBeenCalledWith(expect.stringContaining('Cart tests passed in the lane'));
      return { verdict: 'approved' as const, feedback: 'Verified' };
    });
    host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review });
    host.captureAdvisorDiff = async () => 'No changes';
    const result = await runAgentReactLoop(host, new AbortController());
    expect(result.status).toBe('completed');
    expect(review).toHaveBeenCalledOnce();
    expect(collectGoalReports).toHaveBeenCalledWith('current', expect.any(AbortSignal));
    expect(host.conversation.addMessage).toHaveBeenCalledWith({ role: 'user', content: expect.stringContaining('Cart tests passed in the lane') });
    expect(host.lastAssistantResponseForNotification).toBe('Verified the lane result');
  });

  it.each((['unavailable', 'changes_requested', 'approved', 'disabled', 'delivery_failure', 'cancelled', 'concurrent_goal_change', 'duplicate_completion', 'running_lane', 'lane_after_prepare', 'stale_lane'] as const)
    .flatMap(mode => [{ mode, scripted: false }, { mode, scripted: true }]))(
    'preserves the original goal until successful delivery: $mode (scripted: $scripted)', async ({ mode, scripted }) => {
      const fs = (await import('fs-extra')).default;
      const { tmpdir } = await import('node:os');
      const path = await import('node:path');
      const { GoalManager } = await import('../../../src/goals/GoalManager.js');
      const { ActionExecutor } = await import('../../../src/core/actionExecutor.js');
      const { FileActionManager } = await import('../../../src/actions/filesystem.js');
      const { ToolManager, GOAL_TOOL_DEFINITIONS, CODE_MODE_TOOL_DEFINITION } = await import('../../../src/core/toolManager.js');
      const { runCodeModeScript } = await import('../../../src/core/agent/CodeModeRunner.js');
      const root = await fs.mkdtemp(path.join(tmpdir(), 'goal-delivery-'));
      try {
        const manager = new GoalManager(root);
        await manager.createGoal({ objective: 'Deliver changelog' });
        await manager.enqueueGoal({ objective: 'Repair installer', source: 'tool' });
        const controller = new AbortController();
        const calls = [
          { tool: 'update_goal', args: { status: 'complete' } },
        ];
        if (mode === 'duplicate_completion') calls.push({ tool: 'update_goal', args: { status: 'complete' } });
        const dispatchedCalls = scripted ? [{ tool: 'run_tool_script', args: {
          script: `const results = []; for (const args of ${JSON.stringify(calls.map(call => call.args))}) results.push(await tools.update_goal(args)); return results;`,
        } }] : calls;
        const complete = vi.fn().mockResolvedValueOnce({ content: JSON.stringify({ toolCalls: dispatchedCalls }) })
          .mockResolvedValue({ content: 'DELIVERED_CHANGELOG' });
        const host = createReactLoopTestHost(complete, new ReactionParser());
        host.runtime.workspaceRoot = root;
        host.runtime.config.features = { slashGoal: true };
        if (mode === 'running_lane' || mode === 'lane_after_prepare') {
          const goalId = (await manager.getActiveGoalForSession())!.goalId;
          const lane = { id: 'cart', goalId, name: 'cart', agentName: 'worker', status: 'running' as const,
            startedAt: 0, description: 'Fix cart' };
          host.goalLanes = {
            pendingGoalLanes: mode === 'lane_after_prepare' ? vi.fn().mockReturnValueOnce([]).mockReturnValueOnce([lane]).mockReturnValue([]) : id => id === goalId ? [lane] : [],
            collectGoalReports: async () => ['Cart passed'],
          };
        }
        if (mode === 'stale_lane') {
          const lane = { id: 'old', goalId: 'previous-goal', name: 'old', agentName: 'worker',
            status: 'running' as const, startedAt: 0, description: 'Previous task' };
          host.goalLanes = {
            pendingGoalLanes: id => id === undefined ? [lane] : [],
            collectGoalReports: async () => [],
          };
        }
        host.runtime.commandOutputCaptured = true;
        const executor = new ActionExecutor({ runtime: host.runtime, files: new FileActionManager(root),
          resolveWorkspacePath: (relative) => path.resolve(root, relative),
          confirmDangerousAction: async () => true });
        const toolManager = new ToolManager({ definitions: [...GOAL_TOOL_DEFINITIONS, ...(scripted ? [CODE_MODE_TOOL_DEFINITION] : [])], executor: async (action, context) => {
          if (action.type === 'run_tool_script') return runCodeModeScript(toolManager, {
            script: action.script, toolCallId: context?.toolCallId ?? 'script', signal: context?.signal, context,
          });
          const result = await executor.executeForTool(action, context);
          expect(result).toMatchObject({ success: true });
          return result;
        },
          confirmApproval: async () => true });
        host.toolManager = toolManager;
        const assertPending = async () => {
          const state = await manager.getSessionSnapshot();
          expect(state.goal?.objective).toBe('Deliver changelog');
          expect(state.completed).toHaveLength(0);
          expect(state.queue).toHaveLength(1);
        };
        if (mode !== 'disabled' && mode !== 'delivery_failure' && mode !== 'running_lane' && mode !== 'lane_after_prepare' && mode !== 'stale_lane') {
          host.createCheckpointAdvisor = () => ({ observeFailure: () => false, review: async () => {
            await assertPending();
            if (mode === 'cancelled') controller.abort();
            if (mode === 'concurrent_goal_change') await manager.updateGoal({ status: 'complete' });
            return { verdict: mode === 'cancelled' || mode === 'concurrent_goal_change' || mode === 'duplicate_completion' ? 'approved' : mode, feedback: 'Fixture review' };
          } });
          host.captureAdvisorDiff = async () => 'No changes';
        }
        let delivered = false;
        host.emitOutput = vi.fn((event) => {
          if (event.type !== 'message' || event.content !== 'DELIVERED_CHANGELOG') return;
          if (mode === 'delivery_failure') throw new Error('Output unavailable');
          delivered = true;
        });
        if (mode === 'delivery_failure') {
          await expect(runAgentReactLoop(host, controller)).rejects.toThrow('Output unavailable');
        } else {
          const result = await runAgentReactLoop(host, controller);
          expect(result.status).toBe(mode === 'approved' || mode === 'disabled' || mode === 'duplicate_completion' || mode === 'running_lane' || mode === 'lane_after_prepare' || mode === 'stale_lane' ? 'completed'
            : mode === 'cancelled' ? 'aborted' : 'incomplete');
        }
        const completionTool = scripted ? 'run_tool_script' : 'update_goal';
        expect(host.saveToolMessage).toHaveBeenCalledWith(completionTool, expect.stringContaining(
          mode === 'running_lane' ? 'cart' : '"ok": true'), expect.any(String));
        const state = await manager.getSessionSnapshot();
        if (mode === 'unavailable' || mode === 'changes_requested') {
          expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message',
            content: expect.stringContaining(mode === 'unavailable' ? 'Unreviewed draft' : 'Unapproved draft') }));
          expect(vi.mocked(host.emitOutput).mock.calls.some(([event]) => event.type === 'message'
            && event.content?.includes('DELIVERED_CHANGELOG') && event.content.includes('Work remains pending Moa review'))).toBe(true);
        }
        if (mode === 'lane_after_prepare') {
          expect(host.saveUserMessage).toHaveBeenCalledWith(expect.stringMatching(/call update_goal.*again/i));
        }
        if (mode === 'duplicate_completion') {
          expect(host.saveToolMessage).toHaveBeenCalledWith(completionTool, expect.stringContaining('already prepared'), expect.any(String));
        }
        if (mode === 'concurrent_goal_change') {
          expect(state.completed).toHaveLength(1);
          expect(state.goal).toMatchObject({ objective: 'Repair installer', status: 'active' });
          expect(host.emitOutput).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', content: expect.stringContaining('Goal completion remains pending') }));
        } else if (mode === 'approved' || mode === 'disabled' || mode === 'duplicate_completion' || mode === 'stale_lane') {
          expect(delivered).toBe(true);
          expect(state.completed).toHaveLength(1);
          expect(state.goal?.objective).toBe('Repair installer');
        } else await assertPending();
      } finally { await fs.remove(root); }
    },
  );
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

describe('thinking display default', () => {
  function createThinkingHost(ui: { showThinking?: boolean }) {
    const llmComplete = vi.fn().mockResolvedValueOnce({
      id: 'answer',
      created: 1,
      content: '{"thought":"Weigh two jokes.","finalResponse":"Light attracts bugs."}',
      raw: {},
    });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    host.runtime.config.ui = ui;
    host.inkRenderer = {
      setStatus: vi.fn(),
      addToolCall: vi.fn(),
      addToolOutputBatch: vi.fn(),
      addToolOutput: vi.fn(),
      setThinking: vi.fn(),
      setElapsed: vi.fn(),
      setTokens: vi.fn(),
      setWorking: vi.fn(),
      setFinalResponse: vi.fn(),
    };
    return host;
  }

  it('hides the thought unless ui.showThinking is explicitly on', async () => {
    const host = createThinkingHost({});
    await runAgentReactLoop(host, new AbortController());

    expect(host.inkRenderer.setThinking).not.toHaveBeenCalled();
    expect(host.inkRenderer.setFinalResponse).toHaveBeenCalledWith('Light attracts bugs.');
  });

  it('shows the thought when ui.showThinking is on', async () => {
    const host = createThinkingHost({ showThinking: true });
    await runAgentReactLoop(host, new AbortController());

    expect(host.inkRenderer.setThinking).toHaveBeenCalledWith('Weigh two jokes.');
  });

  it('keeps the tracked search history bounded across a long session', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const parser = new ReactionParser();
    const llmComplete = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'search',
        created: 1,
        content: JSON.stringify({
          thought: 'Look for the handler.',
          toolCalls: [
            { tool: 'search', args: { query: 'brand new query' } },
          ],
        }),
        raw: {},
      })
      .mockResolvedValueOnce({
        id: 'answer',
        created: 2,
        content: '{"finalResponse":"Found it."}',
        raw: {},
      });

    const host = createReactLoopTestHost(llmComplete, parser);
    host.searchQueries = Array.from({ length: MAX_TRACKED_SEARCH_QUERIES }, (_, index) => `old query ${index}`);
    host.toolManager.execute = vi.fn(async (_calls, onResult) => {
      const result = { tool: 'search' as const, success: true, output: 'match' };
      onResult(0, result);
      return [result];
    });

    try {
      await runAgentReactLoop(host, new AbortController());

      expect(host.searchQueries).toHaveLength(MAX_TRACKED_SEARCH_QUERIES);
      expect(host.searchQueries[host.searchQueries.length - 1]).toBe('brand new query');
      expect(host.searchQueries).not.toContain('old query 0');
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('steering messages during a turn', () => {
  function inkStub() {
    return {
      setStatus: vi.fn(), addToolCall: vi.fn(), addToolOutputBatch: vi.fn(), addToolOutput: vi.fn(),
      setThinking: vi.fn(), setElapsed: vi.fn(), setTokens: vi.fn(), setWorking: vi.fn(), setFinalResponse: vi.fn(),
    };
  }

  it('adds a steered message to the conversation before the next model request', async () => {
    const { SteeringQueue } = await import('../../../src/core/agent/SteeringQueue.js');
    const steering = new SteeringQueue();
    const llmComplete = vi.fn()
      .mockImplementationOnce(async () => {
        steering.push('Only touch the tests.');
        return { id: 'step', created: 1, content: '{"toolCalls":[{"tool":"read_file","args":{"path":"src/index.ts"}}]}', raw: {} };
      })
      .mockResolvedValueOnce({ id: 'answer', created: 2, content: '{"finalResponse":"Done."}', raw: {} });
    const saveUserMessage = vi.fn(async () => {});
    const host = Object.assign(createReactLoopTestHost(llmComplete, new ReactionParser()), { saveUserMessage });
    host.inkRenderer = inkStub();
    host.steering = steering;
    host.toolManager.execute = vi.fn(async (_calls, onResult) => {
      const result = { tool: 'read_file' as const, success: true, output: 'ok' };
      onResult(0, result);
      return [result];
    });

    await runAgentReactLoop(host, new AbortController());

    const addMessage = host.conversation.addMessage as ReturnType<typeof vi.fn>;
    const steerCall = addMessage.mock.calls.findIndex(([message]) => message.role === 'user' && message.content === 'Only touch the tests.');
    expect(saveUserMessage).toHaveBeenCalledWith('Only touch the tests.');
    expect(saveUserMessage).toHaveBeenCalledTimes(1);
    expect(saveUserMessage.mock.invocationCallOrder[0]).toBeLessThan(llmComplete.mock.invocationCallOrder[1]);
    expect(steerCall).toBeGreaterThanOrEqual(0);
    expect(addMessage.mock.invocationCallOrder[steerCall]).toBeLessThan(llmComplete.mock.invocationCallOrder[1]);
    const toolResultCall = addMessage.mock.calls.findIndex(([message]) => message.role === 'tool');
    expect(addMessage.mock.invocationCallOrder[toolResultCall]).toBeLessThan(addMessage.mock.invocationCallOrder[steerCall]);
  });

  it('turns a final answer into another iteration when a steer arrived during it', async () => {
    const { SteeringQueue } = await import('../../../src/core/agent/SteeringQueue.js');
    const steering = new SteeringQueue();
    const llmComplete = vi.fn()
      .mockImplementationOnce(async () => {
        steering.push('Also update the changelog.');
        return { id: 'first', created: 1, content: '{"finalResponse":"First answer."}', raw: {} };
      })
      .mockResolvedValueOnce({ id: 'second', created: 2, content: '{"finalResponse":"Second answer with changelog."}', raw: {} });
    const host = createReactLoopTestHost(llmComplete, new ReactionParser());
    host.inkRenderer = inkStub();
    host.steering = steering;

    await runAgentReactLoop(host, new AbortController());

    expect(llmComplete).toHaveBeenCalledTimes(2);
    expect(host.inkRenderer.setFinalResponse).toHaveBeenCalledTimes(1);
    expect(host.inkRenderer.setFinalResponse).toHaveBeenCalledWith('Second answer with changelog.');
    expect(host.conversation.addMessage).toHaveBeenCalledWith({ role: 'user', content: 'Also update the changelog.' });
  });

  it('does not send unpersisted steering to the model when storage fails', async () => {
    const { SteeringQueue } = await import('../../../src/core/agent/SteeringQueue.js');
    const steering = new SteeringQueue();
    steering.push('Keep this correction durable.');
    const llmComplete = vi.fn().mockResolvedValue({ id: 'answer', content: '{"finalResponse":"Done."}' });
    const saveUserMessage = vi.fn(async () => { throw new Error('Storage unavailable'); });
    const host = Object.assign(createReactLoopTestHost(llmComplete, new ReactionParser()), { saveUserMessage, steering });
    await expect(runAgentReactLoop(host, new AbortController())).rejects.toThrow('Storage unavailable');
    expect(llmComplete).not.toHaveBeenCalled();
  });
});
