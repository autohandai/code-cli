import { executeReviewWithLifecycle } from '../../../src/review/reviewLifecycle.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as inputPrompt from '../../../src/ui/inputPrompt.js';
import { buildGoalContinuationInstruction } from '../../../src/goals/GoalManager.js';
import { AutohandAgent } from '../../../src/core/agent.js';
import type { FileActionManager } from '../../../src/actions/filesystem.js';
import {
  EXIT_PLAN_MODE_TOOL_DEFINITION,
  type ToolManager,
} from '../../../src/core/toolManager.js';
import { CommunitySkillsCache } from '../../../src/skills/CommunitySkillsCache.js';
import { GitHubRegistryFetcher } from '../../../src/skills/GitHubRegistryFetcher.js';
import * as communityInstaller from '../../../src/skills/communityInstaller.js';
import { getPlanModeManager } from '../../../src/commands/plan.js';
import { getAuthClient } from '../../../src/auth/index.js';
import * as configModule from '../../../src/config.js';
import * as communityMcpInstaller from '../../../src/commands/mcp-install.js';
import type { AgentRunStore } from '../../../src/core/agents/AgentRunStore.js';
import type { SpecialistOrchestrator } from '../../../src/core/agents/SpecialistOrchestrator.js';
import type { SessionThreadBudget } from '../../../src/core/agents/SessionThreadBudget.js';
import type { SlashCommandHandler } from '../../../src/core/slashCommandHandler.js';
import type { SubagentStartContext, SubagentStopContext } from '../../../src/core/agents/AgentDelegator.js';
import { TeamManager } from '../../../src/core/teams/TeamManager.js';
import { TeammateProcess } from '../../../src/core/teams/TeammateProcess.js';
import type {
  AgentAction,
  AgentOutputEvent,
  AgentRuntime,
  LLMProvider,
  ToolActionOutcome,
  ToolExecutionContext,
} from '../../../src/types.js';

interface AgentOutcomeInternals {
  mcpReady: Promise<void> | null;
  modalActive: boolean;
  activeAbortController?: AbortController;
  agentRunStore: AgentRunStore;
  sessionThreadBudget: SessionThreadBudget;
  slashHandler: SlashCommandHandler;
  conversation: {
    addSystemNote: ReturnType<typeof vi.fn>;
  };
  actionExecutor: {
    executeForTool(action: AgentAction, context?: ToolExecutionContext): Promise<ToolActionOutcome>;
  };
  hookManager: {
    executeHooks: ReturnType<typeof vi.fn>;
  };
  telemetryManager: {
    trackToolUse: ReturnType<typeof vi.fn>;
  };
  delegator: {
    onSubagentStop?: (context: SubagentStopContext) => Promise<void>;
    delegateTask: ReturnType<typeof vi.fn>;
    delegateTaskForTool: ReturnType<typeof vi.fn>;
    delegateParallelForTool: ReturnType<typeof vi.fn>;
    onSubagentStart?: (context: SubagentStartContext) => Promise<void>;
  };
  getInteractionMode(): string;
  inkRenderer?: {
    upsertActivityItem: ReturnType<typeof vi.fn>;
    setStatus?: (status: string) => void;
    getState?: () => { status: string };
  };
  specialistOrchestrator: {
    beginTurn(): void;
    rememberTurnResult(roles: readonly string[], results: string, agentNames?: readonly string[]): void;
    continueInterview: ReturnType<typeof vi.fn>;
    installStagedCatalogSelections: ReturnType<typeof vi.fn>;
  };
  prepareSpecialists(instruction: string): Promise<string | undefined>;
  setUIStatus(status: string): void;
  orchestrateSpecialistsFromTool: ReturnType<typeof vi.fn>;
  teamManager: {
    getTeam: ReturnType<typeof vi.fn>;
    shutdown: ReturnType<typeof vi.fn>;
    createTeam?: ReturnType<typeof vi.fn>;
    addTeammate?: ReturnType<typeof vi.fn>;
    tasks?: { createTask: ReturnType<typeof vi.fn> };
    tryAssignIdleTeammate?: ReturnType<typeof vi.fn>;
  };
  mcpManager: {
    callTool: ReturnType<typeof vi.fn>;
  };
  skillsRegistry: {
    activateSkill: ReturnType<typeof vi.fn>;
    deactivateSkill: ReturnType<typeof vi.fn>;
    findSimilar: ReturnType<typeof vi.fn>;
    getSkill: ReturnType<typeof vi.fn>;
    isSkillInstalled: ReturnType<typeof vi.fn>;
  };
  toolManager: ToolManager;
}

function createAgent(
  options: AgentRuntime['options'] = {},
  permissionMode: 'interactive' | 'unrestricted' = 'unrestricted',
  automaticSpecialists = false,
): { agent: AutohandAgent; internals: AgentOutcomeInternals; runtime: AgentRuntime } {
  const llm = {
    generate: vi.fn(),
    generateStream: vi.fn(),
    getModel: vi.fn().mockReturnValue('test-model'),
  } as unknown as LLMProvider;
  const files = {
    root: '/test/workspace',
    setTurnProvider: vi.fn(),
    readFile: vi.fn().mockResolvedValue('original contents'),
    writeFile: vi.fn(),
  } as unknown as FileActionManager;
  const runtime = {
    config: {
      provider: 'openrouter',
      openrouter: { model: 'test-model' },
      permissions: { mode: permissionMode },
      ui: { useInkRenderer: false },
      features: { automaticSpecialists },
    },
    workspaceRoot: '/test/workspace',
    options,
  } as AgentRuntime;
  const agent = new AutohandAgent(llm, files, runtime);
  return {
    agent,
    internals: agent as unknown as AgentOutcomeInternals,
    runtime,
  };
}

describe('AgentDependencyComposer typed tool outcomes', () => {
  it.each(['reported', 'thrown', 'aborted'] as const)('reports native %s outcomes to lifecycle hooks', async (mode) => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__type_text' as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'Type', parameters: { type: 'object', properties: {} } });
    const error = 'type_text incomplete: delivered 0 of 11 characters';
    internals.mcpManager.callTool = mode === 'reported'
      ? vi.fn().mockResolvedValue({ isError: true, content: [{ type: 'text', text: error }] })
      : vi.fn().mockRejectedValue(Object.assign(new Error(error), { name: mode === 'aborted' ? 'AbortError' : 'Error' }));
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    await internals.toolManager.execute([{ id: 'native-write', tool, args: {} }]);
    const calls = internals.hookManager.executeHooks.mock.calls;
    expect(calls.some(([event]) => event === 'post-tool')).toBe(true);
    const failures = calls.filter(([event]) => event === 'computer-use-error');
    if (mode === 'aborted') {
      expect(failures).toHaveLength(0);
      expect(calls.at(-1)?.[1]).toMatchObject({ computerUseStatus: 'cancelled' });
    } else {
      expect(failures).toHaveLength(1);
      expect(failures[0]?.[1]).toMatchObject({
        tool, toolCallId: 'native-write', computerUseStatus: 'failed', success: false,
        error: expect.stringContaining(error),
      });
    }
  });

  it('emits Computer Use lifecycle progress alongside the generic tool hooks', async () => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__type_text' as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'Type', parameters: { type: 'object', properties: {} } });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({ structuredContent: { effect: 'unverifiable' } });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    await internals.toolManager.execute([{ id: 'native-write', tool, args: {} }]);
    expect(internals.hookManager.executeHooks.mock.calls.map(([event]) => event)).toEqual([
      'pre-tool', 'computer-use-start', 'computer-use-progress', 'post-tool', 'computer-use-progress',
    ]);
    const progress = internals.hookManager.executeHooks.mock.calls.filter(([event]) => event === 'computer-use-progress');
    expect(progress[0]?.[1]).toMatchObject({ toolCallId: 'native-write', computerUseStatus: 'running' });
    expect(progress[1]?.[1]).toMatchObject({ toolCallId: 'native-write', computerUseStatus: 'unverified' });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    getPlanModeManager().restore({ enabled: false, plan: null, phase: 'planning' });
  });

  it.each(['add_teammate', 'compose_team', 'cron_create', 'install_mcp_server'])('blocks background tool %s with --no-daemon before executing it', async tool => {
    const { internals } = createAgent({ daemon: false });
    internals.teamManager.addTeammate = vi.fn();
    const [result] = await internals.toolManager.execute([{ id: 'no-daemon', tool, args: { name: 'helper', agent_name: 'helper', prompt: 'repeat', interval: '1m' } }]);
    expect(result).toMatchObject({ success: false, kind: 'authorization' });
    expect(internals.teamManager.addTeammate).not.toHaveBeenCalled();
  });

  it.each([{}, { yes: true }, { unrestricted: true }])('starts in read-only plan mode with permission options %j', async (permissions) => {
    const { internals } = createAgent({ ...permissions, plan: true });
    internals.actionExecutor.executeForTool = vi.fn();

    expect(internals.getInteractionMode()).toBe('plan');
    expect(getPlanModeManager().getPhase()).toBe('planning');
    const [result] = await internals.toolManager.execute([{
      id: 'startup-write', tool: 'write_file', args: { path: 'blocked.txt', contents: 'blocked' },
    }]);
    expect(result).toMatchObject({ success: false, kind: 'authorization' });
    expect(internals.actionExecutor.executeForTool).not.toHaveBeenCalled();
  });

  it('starts a new planning phase even when an earlier plan was accepted', () => {
    getPlanModeManager().restore({ enabled: true, plan: null, phase: 'executing' });
    const { internals } = createAgent({ plan: true });

    expect(internals.getInteractionMode()).toBe('plan');
    expect(getPlanModeManager().getPhase()).toBe('planning');
  });

  it.each([{}, { yes: true }, { unrestricted: true }])('keeps an explicit command-line plan pending review with %j', async (permissions) => {
    const { internals } = createAgent({ ...permissions, plan: true, prompt: 'Plan a refactor' });
    getPlanModeManager().restore({
      enabled: true, phase: 'planning',
      plan: {
        id: 'startup-plan', rawText: '1. Refactor the module', createdAt: Date.now(),
        steps: [{ number: 1, description: 'Refactor the module', status: 'pending' }],
      },
    });
    internals.toolManager.register(EXIT_PLAN_MODE_TOOL_DEFINITION);
    internals.conversation = { addSystemNote: vi.fn() };
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{ id: 'plan-ready', tool: 'exit_plan_mode', args: {} }]);

    expect(result).toMatchObject({ success: true, output: expect.stringContaining('Plan ready for review') });
    expect(getPlanModeManager().getPhase()).toBe('planning');
    expect(internals.conversation.addSystemNote).toHaveBeenCalledWith(expect.stringContaining('Do not execute'));
  });

  it('brokers teammate authorization through live lead hooks without executing the tool', async () => {
    const { agent, internals } = createAgent({ yes: true }, 'interactive');
    const host = agent as unknown as { teamManager: TeamManager; sessionManager: { getCurrentSession(): unknown } };
    const session = vi.spyOn(host.sessionManager, 'getCurrentSession').mockReturnValue({ metadata: { sessionId: 'lead-session' } });
    let incoming: Parameters<TeammateProcess['spawn']>[0] = () => {};
    let exited: Parameters<TeammateProcess['spawn']>[1] = () => {};
    const spawn = vi.spyOn(TeammateProcess.prototype, 'spawn').mockImplementation((onMessage, onExit) => { incoming = onMessage; exited = onExit; });
    const send = vi.spyOn(TeammateProcess.prototype, 'send').mockImplementation(() => {});
    const execute = vi.spyOn(internals.actionExecutor, 'executeForTool');
    internals.hookManager.executeHooks = vi.fn(async (event) => event === 'pre-tool' ? [{
      hook: { event: 'pre-tool', command: 'lead-policy' }, success: true, duration: 0,
      response: { decision: 'block', reason: 'Lead hook forbids this write' },
    }] : []);
    try {
      host.teamManager.createTeam('auth-team');
      host.teamManager.addTeammate({ name: 'worker', agentName: 'tester' });
      incoming({ method: 'team.ready', params: {} });
      const task = host.teamManager.tasks.createTask({ subject: 'Write', description: 'Write a file' });
      host.teamManager.tryAssignIdleTeammate();
      incoming({ method: 'team.authorizeTool', params: { requestId: 'request', taskId: task.id, runId: task.runId,
        call: { id: 'write', tool: 'write_file', args: { path: 'a.txt', contents: 'x' } } } });
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ method: 'team.authorizationResult', params: {
        requestId: 'request', result: { allowed: false, error: 'Lead hook forbids this write' },
      } }));
      expect(execute).not.toHaveBeenCalled();
      expect(internals.hookManager.executeHooks.mock.calls.map(([event]) => event)).not.toContain('post-tool');
    } finally {
      exited(0);
      session.mockRestore(); spawn.mockRestore(); send.mockRestore(); execute.mockRestore();
    }
  });

  it('applies thread settings to the live config after a provider replaces it', async () => {
    const { internals, runtime } = createAgent();
    const originalConfig = runtime.config;
    runtime.config = {
      ...originalConfig,
      provider: 'autohandai',
      autohandai: { model: 'moa' },
      features: {
        ...originalConfig.features,
        multi_agent_v2: { max_concurrent_threads_per_session: 4 },
      },
    };
    const saveConfig = vi.spyOn(configModule, 'saveConfig').mockResolvedValue();

    try {
      const result = await internals.slashHandler.handle('/settings', ['max_agents', '1']);

      expect(result).toContain('features.multi_agent_v2.max_concurrent_threads_per_session = 1');
      expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'autohandai',
        autohandai: { model: 'moa' },
        features: expect.objectContaining({
          multi_agent_v2: { max_concurrent_threads_per_session: 1 },
        }),
      }));
      expect(runtime.config.features?.multi_agent_v2?.max_concurrent_threads_per_session).toBe(1);
      expect(internals.sessionThreadBudget.maxThreads).toBe(1);
      expect(() => internals.sessionThreadBudget.tryAcquire('disallowed-child')).toThrow('Delegation is disabled');
      expect(originalConfig.features?.multi_agent_v2).toBeUndefined();
    } finally {
      saveConfig.mockRestore();
    }
  });

  it.each([
    { savedAccount: undefined, environmentAccount: undefined, expectedAccount: undefined },
    { savedAccount: 'team-account', environmentAccount: undefined, expectedAccount: 'team-account' },
    { savedAccount: 'team-account', environmentAccount: 'shell-account', expectedAccount: 'shell-account' },
  ])('uses the current sign-in token and selected account $expectedAccount for entitlement', async ({ savedAccount, environmentAccount, expectedAccount }) => {
    vi.stubEnv('AUTOHAND_ACCOUNT_ID', environmentAccount);
    const { agent, runtime } = createAgent();
    runtime.config.api = { ...runtime.config.api, accountId: savedAccount };
    runtime.config.auth = {
      token: 'current-auth-token',
      user: { id: 'user-1', email: 'user@example.com', name: 'Test User' },
    };
    runtime.config.autohandai = {
      plan: 'cloud',
      authMode: 'account',
      accountToken: 'stale-provider-token',
      model: 'fantail',
    };
    const fetchEntitlement = vi.spyOn(getAuthClient(), 'fetchEntitlement').mockResolvedValue({
      tier: 'pro',
      freeRemaining: null,
    });

    const slashHandler = (agent as unknown as {
      slashHandler: { ctx: { getAccountEntitlement: () => Promise<unknown> } };
    }).slashHandler;
    try {
      await slashHandler.ctx.getAccountEntitlement();
      expect(fetchEntitlement).toHaveBeenCalledExactlyOnceWith('current-auth-token', expectedAccount);
    } finally {
      fetchEntitlement.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('uses one typed failure for telemetry, post-tool hooks, output, and manager result', async () => {
    const { agent, internals } = createAgent();
    const failure: ToolActionOutcome = {
      success: false,
      kind: 'command',
      error: 'Command exited with code 7.',
      output: 'partial stdout',
      exitCode: 7,
    };
    internals.actionExecutor.executeForTool = vi.fn().mockResolvedValue(failure);
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const outputListener = vi.fn<(event: AgentOutputEvent) => void>();
    agent.setOutputListener(outputListener);

    const [result] = await internals.toolManager.execute([{
      id: 'stable-tool-id',
      tool: 'read_file',
      args: { path: 'src/index.ts' },
    }]);

    expect(result).toEqual({ tool: 'read_file', ...failure });
    expect(internals.telemetryManager.trackToolUse).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'read_file',
      success: false,
      error: failure.error,
    }));
    expect(internals.hookManager.executeHooks).toHaveBeenCalledWith('post-tool', expect.objectContaining({
      tool: 'read_file',
      toolCallId: 'stable-tool-id',
      success: false,
      output: 'partial stdout',
    }));
    expect(outputListener).toHaveBeenCalledWith({
      type: 'tool_end',
      toolId: 'stable-tool-id',
      toolName: 'read_file',
      toolSuccess: false,
      toolOutput: 'partial stdout',
      toolError: failure.error,
    });
  });

  it('reuses the actual pre-run agent once, then permits a later turn', async () => {
    const { internals } = createAgent();
    internals.delegator.delegateTaskForTool = vi.fn().mockResolvedValue({ success: true, output: 'new task' });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.specialistOrchestrator.rememberAgentResults([{ agents: ['reviewer'], outcome: { success: true, output: 'cached review' } }]);
    const call = { tool: 'delegate_task', args: { agent_name: 'reviewer', task: 'Review again' } };
    const [cached] = await internals.toolManager.execute([call]);
    expect(cached).toMatchObject({ success: true, output: expect.stringContaining('already ran for this turn') });
    expect(internals.delegator.delegateTaskForTool).not.toHaveBeenCalled();
    (internals as unknown as { beginSpecialistTurn(): void }).beginSpecialistTurn();
    await internals.prepareSpecialists('A later turn with specialists disabled');
    await internals.toolManager.execute([call]);
    expect(internals.delegator.delegateTaskForTool).toHaveBeenCalledOnce();
  });

  it('runs only uncached agents in a mixed parallel delegation', async () => {
    const { internals } = createAgent();
    internals.delegator.delegateParallelForTool = vi.fn().mockResolvedValue({ success: true, output: 'fresh security result' });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.specialistOrchestrator.rememberAgentResults([{ agents: ['reviewer'], outcome: { success: true, output: 'cached review' } }]);
    const fresh = { agent_name: 'security-auditor', task: 'Inspect security' };
    const [result] = await internals.toolManager.execute([{ tool: 'delegate_parallel', args: { tasks: [{ agent_name: 'reviewer', task: 'Review' }, fresh] } }]);
    expect(internals.delegator.delegateParallelForTool).toHaveBeenCalledWith([fresh], { signal: undefined });
    expect(result).toMatchObject({ success: true, output: expect.stringContaining('cached review') });
    expect(result.success && result.output).toContain('fresh security result');
  });

  it.each(['delegate_task', 'delegate_parallel'])('reuses a failed partial pre-run without converting it to success via %s', async tool => {
    const { internals } = createAgent();
    internals.delegator.delegateTaskForTool = vi.fn();
    internals.delegator.delegateParallelForTool = vi.fn();
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.specialistOrchestrator.rememberAgentResults([{ agents: ['reviewer'], outcome: { success: false, kind: 'operational', error: 'Review failed', output: 'Partial evidence' } }]);
    const args = tool === 'delegate_task' ? { agent_name: 'reviewer', task: 'Retry' } : { tasks: [{ agent_name: 'reviewer', task: 'Retry' }] };
    const [result] = await internals.toolManager.execute([{ tool, args }]);
    expect(result).toMatchObject({ success: false, kind: 'operational', error: 'Review failed', output: expect.stringContaining('already ran for this turn') });
    expect(result.output).toContain('Partial evidence');
    expect(internals.delegator.delegateTaskForTool).not.toHaveBeenCalled();
    expect(internals.delegator.delegateParallelForTool).not.toHaveBeenCalled();
  });

  it('preserves a typed delegation failure without inspecting its display text', async () => {
    const { internals } = createAgent();
    internals.delegator.delegateTask = vi.fn().mockResolvedValue('legacy false-success string');
    internals.delegator.delegateTaskForTool = vi.fn().mockResolvedValue({
      success: false,
      kind: 'operational',
      error: 'Agent reviewer was not found.',
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      id: 'delegate-failed',
      tool: 'delegate_task',
      args: { agent_name: 'reviewer', task: 'Review this change' },
    }]);

    expect(internals.delegator.delegateTaskForTool).toHaveBeenCalledWith(
      'reviewer',
      'Review this change',
      { signal: undefined },
    );
    expect(result).toEqual({
      tool: 'delegate_task',
      success: false,
      kind: 'operational',
      error: 'Agent reviewer was not found.',
    });
  });

  it('forwards foreground cancellation through the delegation tool boundary', async () => {
    const { internals } = createAgent();
    const controller = new AbortController();
    internals.delegator.delegateTaskForTool = vi.fn().mockResolvedValue({ success: true, output: 'Verified.' });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    await internals.toolManager.execute([{
      id: 'delegate-signal', tool: 'delegate_task', args: { agent_name: 'reviewer', task: 'Review source.' },
    }], undefined, { signal: controller.signal });

    expect(internals.delegator.delegateTaskForTool).toHaveBeenCalledWith(
      'reviewer', 'Review source.', { signal: controller.signal },
    );
  });

  it('switches default interactive sessions to auto mode when a subagent starts', async () => {
    const { internals } = createAgent({}, 'interactive');
    internals.inkRenderer = { upsertActivityItem: vi.fn() };

    await internals.delegator.onSubagentStart?.({
      subagentId: 'subagent-1',
      subagentName: 'reviewer',
      subagentType: 'builtin',
      task: 'Review the authentication flow',
    });

    expect(internals.getInteractionMode()).toBe('automode');
    expect(internals.inkRenderer.upsertActivityItem).toHaveBeenCalledWith({
      id: 'subagent-1',
      kind: 'subagent',
      label: 'reviewer: Review the authentication flow',
      status: 'in_progress',
      detail: 'builtin',
    });
  });

  it('connects subagent lifecycle and cancellation to the live run inspector', async () => {
    const { internals } = createAgent();
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    const cancel = vi.fn();
    const sendMessage = vi.fn(() => true);
    const context: SubagentStartContext = {
      subagentId: 'observed-reader', subagentName: 'reader', subagentType: 'builtin',
      task: 'Inspect source.', parentId: 'lead', depth: 1, provider: 'autohandai', model: 'moa', cancel, sendMessage,
    };
    await internals.delegator.onSubagentStart?.(context);
    expect(internals.agentRunStore.getSnapshot().runs).toEqual([expect.objectContaining({
      id: 'observed-reader', source: 'delegate', parentId: 'lead', provider: 'autohandai', model: 'moa',
    })]);
    expect(await internals.agentRunStore.sendMessage('observed-reader', 'Check tests.')).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith('Check tests.');
    await internals.agentRunStore.requestCancel('observed-reader');
    expect(cancel).toHaveBeenCalledOnce();
    await internals.delegator.onSubagentStop?.({
      ...context, success: false, status: 'cancelled', duration: 10,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });
    expect(internals.agentRunStore.getSnapshot().runs[0]).toMatchObject({
      status: 'cancelled', cancellable: false, usage: { totalTokens: 2 },
    });
    expect(await internals.agentRunStore.sendMessage('observed-reader', 'Too late.')).toBe(false);
    expect(internals.hookManager.executeHooks.mock.calls.filter(([event]) => event === 'subagent-stop')).toHaveLength(1);
  });

  it('applies lifecycle hook instructions and cancellation to only the emitting subagent', async () => {
    const { internals } = createAgent();
    const sendMessage = vi.fn(() => true);
    const cancel = vi.fn();
    internals.hookManager.executeHooks = vi.fn(async event => [{
      hook: { event, command: 'local-worker-policy' }, success: true, duration: 0,
      response: event === 'subagent-start' ? { additionalContext: 'Stay read-only.' }
        : event === 'subagent-progress' ? { continue: false }
          : { additionalContext: 'Must not recursively trigger actions.' },
    }]);
    await internals.delegator.onSubagentStart?.({
      subagentId: 'controlled-worker', subagentName: 'reader', subagentType: 'builtin',
      task: 'Read source.', sendMessage, cancel,
    });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('Stay read-only.');
    expect(cancel).not.toHaveBeenCalled();
    internals.agentRunStore.progress('controlled-worker', { activity: 'read_file' });
    await internals.agentRunStore.waitForLifecycle('controlled-worker');
    expect(cancel).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(internals.hookManager.executeHooks).toHaveBeenCalledWith('subagent-start', expect.objectContaining({
      subagentId: 'controlled-worker', subagentType: 'builtin',
    }));
  });

  it('maps an MCP protocol error result to an operational failure', async () => {
    const { internals } = createAgent();
    internals.toolManager.register({
      name: 'mcp__filesystem__read' as AgentAction['type'],
      description: 'Read through MCP',
      parameters: { type: 'object', properties: {} },
    });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: 'MCP read failed' }],
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      id: 'mcp-failed',
      tool: 'mcp__filesystem__read' as AgentAction['type'],
      args: {},
    }]);

    expect(result).toEqual({
      tool: 'mcp__filesystem__read',
      success: false,
      kind: 'operational',
      error: 'MCP read failed',
      output: 'MCP read failed',
    });
  });

  it('deduplicates native observations while retaining actionable state and screenshot references', async () => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__get_window_state' as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'Observe a window', parameters: { type: 'object', properties: {} } });
    const tree = 'selector:(null)]]\n' + '[22] AXTextField = "iMessage" (Message) actions=[press,scrolltovisible,cancel,showmenu]\n'.repeat(12);
    const state = {
      _note: 'Prefer elements over tree_markdown',
      pid: 31493, window_id: 23893, snapshot_id: 's00000002',
      elements: [{ element_token: 's00000002:22', role: 'AXTextField', label: 'Message', value: 'iMessage' }],
      elements_complete: false, total_element_count: 149, returned_element_count: 1,
      screenshot_scale: 2, screenshot_width: 1568, screenshot_height: 926,
      tree_markdown: tree,
    };
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: tree }, { type: 'image', data: 'fixture-image', mimeType: 'image/png' }],
      structuredContent: state,
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const [result] = await internals.toolManager.execute([{ id: 'observe', tool, args: {} }], undefined, {
      registerToolImages: async () => ({ refs: ['tool-image:00000000-0000-4000-8000-000000000000'] }),
    });
    expect(result).toMatchObject({ success: true });
    expect(result.output).not.toContain('tree_markdown');
    expect(result.output).not.toContain('selector:(null)');
    expect(result.output).not.toContain('_note');
    expect(result.output).toContain('s00000002:22');
    expect(result.output).toContain('"elements_complete":false');
    expect(result.output).toContain('"screenshot_scale":2');
    expect(result.imageRefs).toEqual(['tool-image:00000000-0000-4000-8000-000000000000']);
    expect(result.output!.length).toBeLessThan(JSON.stringify(state).length / 2);
  });

  it('does not duplicate a structured observation whose tree is a single line', async () => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__get_window_state' as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'Observe', parameters: { type: 'object', properties: {} } });
    const state = { elements: [{ element_token: 's1:22', role: 'AXButton' }], tree_markdown: '[22] AXButton' };
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(state) }], structuredContent: state,
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const [result] = await internals.toolManager.execute([{ id: 'observe', tool, args: {} }]);
    expect(result.output).toBe('{"elements":[{"element_token":"s1:22","role":"AXButton"}]}');
  });

  it.each([
    { server: 'autohand-computer-use', isError: true, elements: [{ element_token: 's1:2' }] },
    { server: 'autohand-computer-use', isError: false, elements: [] },
    { server: 'other', isError: false, elements: [{ element_token: 's1:2' }] },
  ])('preserves error evidence, tree fallbacks, and other servers: %j', async ({ server, isError, elements }) => {
    const { internals } = createAgent();
    const tool = `mcp__${server}__get_window_state` as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'Observe', parameters: { type: 'object', properties: {} } });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({ isError,
      content: [{ type: 'text', text: 'delivered 0 of 11 characters; retry only the remaining suffix' }],
      structuredContent: { elements, tree_markdown: '[2] Message field', elements_complete: false },
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const [result] = await internals.toolManager.execute([{ id: 'evidence', tool, args: {} }]);
    expect(result.success).toBe(!isError);
    expect(result.output).toContain('retry only the remaining suffix');
    expect(result.output).toContain('tree_markdown');
    expect(result.output).toContain('"elements_complete":false');
  });

  it.each([false, true])('preserves structured MCP window IDs alongside a text summary (error=%s)', async (isError) => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__list_windows' as AgentAction['type'];
    internals.toolManager.register({
      name: tool,
      description: 'List windows',
      parameters: { type: 'object', properties: {} },
    });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({
      isError,
      content: [{ type: 'text', text: 'Found 1 window(s).' }],
      structuredContent: { windows: [{ window_id: 280, pid: 6844, title: 'Spotify Free' }] },
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{ id: 'windows', tool, args: {} }]);

    expect(result.success).toBe(!isError);
    expect(result.output).toBe('Found 1 window(s).\n{"windows":[{"window_id":280,"pid":6844,"title":"Spotify Free"}]}');
  });

  it.each([0, 150])('dispatches a ready native tool while an unrelated MCP server is still starting (hook delay %dms)', async hookDelay => {
    const { internals } = createAgent();
    const tool = 'mcp__autohand-computer-use__list_windows' as AgentAction['type'];
    internals.toolManager.register({ name: tool, description: 'List windows', parameters: { type: 'object', properties: {} } });
    let release!: () => void;
    internals.mcpReady = new Promise<void>(resolve => { release = resolve; });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'Spotify' }] });
    internals.hookManager.executeHooks = vi.fn(async () => {
      if (hookDelay) await new Promise<void>(resolve => setTimeout(resolve, hookDelay));
      return [];
    });
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const pending = internals.toolManager.execute([{ id: 'windows', tool, args: {} }]);
    try {
      await vi.waitFor(() => expect(internals.mcpManager.callTool).toHaveBeenCalledOnce(), { timeout: 5_000 });
    } finally {
      release();
      await pending;
    }
  });

  it('keeps MCP image bytes out of textual tool output while registering a runtime observation', async () => {
    const { internals } = createAgent();
    const screenshotData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    const imageRef = 'tool-image:00000000-0000-4000-8000-000000000000';
    const registerToolImages = vi.fn().mockResolvedValue({ refs: [imageRef] });
    internals.toolManager.register({
      name: 'mcp__cua-driver__get_state' as AgentAction['type'],
      description: 'Capture the desktop',
      parameters: { type: 'object', properties: {} },
    });
    internals.mcpManager.callTool = vi.fn().mockResolvedValue({
      content: [
        { type: 'image', data: screenshotData, mimeType: 'image/png' },
        { type: 'text', text: 'desktop screenshot 3456x2234 px (screen 1728x1117 pts @ 2x)' },
      ],
      structuredContent: {
        display: 'primary',
        platform: 'macos',
        screenshot_width: 3456,
        screenshot_height: 2234,
        preview: { type: 'image', data: screenshotData, mimeType: 'image/png' },
      },
    });
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute(
      [{ id: 'mcp-screenshot', tool: 'mcp__cua-driver__get_state' as AgentAction['type'], args: {} }],
      undefined,
      { registerToolImages },
    );

    expect(registerToolImages).toHaveBeenCalledExactlyOnceWith([
      { data: screenshotData, mimeType: 'image/png', label: 'MCP image 1' },
    ], undefined);
    expect(result).toEqual({
      tool: 'mcp__cua-driver__get_state',
      success: true,
      output: 'desktop screenshot 3456x2234 px (screen 1728x1117 pts @ 2x)\n'
        + JSON.stringify({ display: 'primary', platform: 'macos', screenshot_width: 3456, screenshot_height: 2234,
          preview: { type: 'image', data: `[binary content omitted: ${screenshotData.length} characters]`, mimeType: 'image/png' } })
        + '\n[1 image available for visual inspection.]',
      imageRefs: [imageRef],
    });
    expect(JSON.stringify(result)).not.toContain(screenshotData);
    expect(JSON.stringify(internals.hookManager.executeHooks.mock.calls)).not.toContain(screenshotData);
    expect(JSON.stringify(internals.telemetryManager.trackToolUse.mock.calls)).not.toContain(screenshotData);
  });

  it('forwards the active signal through pre-tool and post-tool hooks', async () => {
    const { internals } = createAgent();
    const controller = new AbortController();
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    internals.actionExecutor.executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'contents',
    });

    await internals.toolManager.execute(
      [{ id: 'signal-hooks', tool: 'read_file', args: { path: 'README.md' } }],
      undefined,
      { signal: controller.signal },
    );

    expect(internals.hookManager.executeHooks).toHaveBeenCalledWith(
      'pre-tool',
      expect.objectContaining({ toolCallId: 'signal-hooks' }),
      { signal: controller.signal },
    );
    expect(internals.hookManager.executeHooks).toHaveBeenCalledWith(
      'post-tool',
      expect.objectContaining({ toolCallId: 'signal-hooks', success: true }),
      { signal: controller.signal },
    );
  });

  it('publishes the canonical permission request with the exact tool context', async () => {
    const { agent, internals } = createAgent({}, 'interactive');
    const confirmApproval = vi.fn().mockResolvedValue({ decision: 'allow_once' });
    agent.setConfirmationCallback(confirmApproval);
    internals.actionExecutor.executeForTool = vi.fn().mockResolvedValue({
      success: true,
      output: 'completed',
    });
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const lifecycleListener = vi.fn();
    const unsubscribe = agent.getHookManager().subscribeLifecycle(lifecycleListener);

    const [result] = await internals.toolManager.execute([{
      id: 'permission-tool-id',
      tool: 'run_command',
      args: { command: 'printf', args: ['%s', 'hook'] },
    }]);
    unsubscribe();

    expect(result.success).toBe(true);
    expect(confirmApproval).toHaveBeenCalledOnce();
    expect(lifecycleListener.mock.calls.filter(([context]) =>
      context.event === 'permission-request'
    )).toEqual([[
      {
        event: 'permission-request',
        workspace: '/test/workspace',
        tool: 'run_command',
        toolCallId: 'permission-tool-id',
        command: 'printf %s hook',
        args: { command: 'printf', args: ['%s', 'hook'] },
        permissionType: 'tool_approval',
      },
    ]]);
  });

  it('uses one canonical approval for an aggregated specialist catalog installation', async () => {
    const { agent, internals } = createAgent({}, 'interactive', true);
    const confirmApproval = vi.fn().mockResolvedValue({ decision: 'allow_once' });
    agent.setConfirmationCallback(confirmApproval);
    internals.specialistOrchestrator.installStagedCatalogSelections = vi.fn().mockResolvedValue({
      installedAgents: ['ui-designer', 'ux-researcher'],
      failedAgents: [],
    });

    const [result] = await internals.toolManager.execute([{
      id: 'specialist-install',
      tool: 'install_specialist_roster',
      args: { plan_id: 'plan-1', agent_names: ['ui-designer', 'ux-researcher'] },
    }]);

    expect(confirmApproval).toHaveBeenCalledOnce();
    expect(confirmApproval).toHaveBeenCalledWith(
      expect.stringContaining('ui-designer, ux-researcher'),
      expect.objectContaining({ tool: 'install_specialist_roster' }),
    );
    expect(internals.specialistOrchestrator.installStagedCatalogSelections).toHaveBeenCalledWith(
      'plan-1',
      ['ui-designer', 'ux-researcher'],
    );
    expect(result).toMatchObject({ success: true });
  });

  it('discovers community MCP servers without executing catalog configuration', async () => {
    const { internals } = createAgent();
    const findServers = vi.spyOn(communityMcpInstaller, 'findCommunityMcpServers').mockResolvedValue([{
      id: 'filesystem',
      name: 'Filesystem',
      description: 'Read approved files.',
      category: 'developer-tools',
      transport: 'stdio',
      requiredArgs: ['directory'],
      requiredEnvironmentVariables: [],
    }]);

    const [result] = await internals.toolManager.execute([{
      tool: 'find_mcp_servers',
      args: { query: 'file access' },
    }]);

    expect(findServers).toHaveBeenCalledWith('file access', undefined, undefined);
    expect(result).toMatchObject({ success: true });
    expect(result.output).toContain('filesystem');
    findServers.mockRestore();
  });

  it('approval-gates catalog MCP installation and refreshes tools after connection', async () => {
    const { agent, internals } = createAgent({}, 'interactive');
    const confirmApproval = vi.fn().mockResolvedValue({ decision: 'allow_once' });
    agent.setConfirmationCallback(confirmApproval);
    const syncMcpTools = vi.fn();
    (internals as unknown as { syncMcpTools: () => void }).syncMcpTools = syncMcpTools;
    const resolveServer = vi.spyOn(communityMcpInstaller, 'resolveCommunityMcpServer').mockResolvedValue({
      id: 'filesystem',
      name: 'Filesystem',
      description: 'Read approved files.',
      category: 'developer-tools',
      transport: 'stdio',
      command: 'npx',
      directory: 'developer-tools/filesystem',
      files: ['README.md'],
    });
    const installServer = vi.spyOn(communityMcpInstaller, 'installCommunityMcpServer').mockResolvedValue({
      success: true,
      connected: true,
      message: 'MCP server "Filesystem" installed and connected (1 tools available).',
    });

    const [result] = await internals.toolManager.execute([{
      tool: 'install_mcp_server',
      args: { server_id: 'filesystem', required_args: ['/workspace'] },
    }]);

    expect(confirmApproval).toHaveBeenCalledOnce();
    expect(resolveServer).toHaveBeenCalledWith('filesystem');
    expect(installServer).toHaveBeenCalledWith(
      expect.objectContaining({ mcpManager: internals.mcpManager }),
      expect.objectContaining({ id: 'filesystem' }),
      { requiredArgs: ['/workspace'], overwrite: undefined },
    );
    expect(syncMcpTools).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ success: true, output: expect.stringContaining('installed and connected') });
    resolveServer.mockRestore();
    installServer.mockRestore();
  });

  it('exposes only the high-level specialist tool to the model when the feature is enabled', () => {
    const enabled = createAgent({}, 'unrestricted', true).internals.toolManager;
    const disabled = createAgent({}, 'unrestricted', false).internals.toolManager;

    expect(enabled.listDefinitions().map((definition) => definition.name))
      .toContain('orchestrate_specialists');
    expect(enabled.listDefinitions().map((definition) => definition.name))
      .not.toContain('install_specialist_roster');
    expect(enabled.listAllDefinitions().map((definition) => definition.name))
      .toContain('install_specialist_roster');
    expect(disabled.listAllDefinitions().map((definition) => definition.name))
      .not.toContain('orchestrate_specialists');
  });

  it('exposes compose_team as a model-visible team composition tool', () => {
    const enabled = createAgent({}, 'unrestricted', true).internals.toolManager;
    expect(enabled.listDefinitions().map((definition) => definition.name))
      .toContain('compose_team');
  });

  it('composes a team from a task objective with a ranked roster and task graph', async () => {
    const { internals } = createAgent({}, 'unrestricted', true);
    internals.teamManager = {
      getTeam: vi.fn().mockReturnValue(null),
      shutdown: vi.fn().mockResolvedValue(undefined),
      createTeam: vi.fn().mockReturnValue({ name: 'composed-team', status: 'active', members: [] }),
      addTeammate: vi.fn().mockReturnValue({}),
      tasks: { createTask: vi.fn().mockReturnValue({ id: 'task-1', subject: 'Testing: add tests for the auth middleware' }) },
      tryAssignIdleTeammate: vi.fn(),
    } as unknown as AgentOutcomeInternals['teamManager'];

    const [result] = await internals.toolManager.execute([{
      tool: 'compose_team',
      args: { objective: 'add tests for the auth middleware', team_name: 'composed-team' },
    }]);

    expect(result.success).toBe(true);
    expect(result.output).toContain('Recommended roster');
    expect(result.output).toContain('composed-team');
  });

  it('runs model-discovered specialists through the high-level tool', async () => {
    const { internals } = createAgent({}, 'unrestricted', true);
    internals.orchestrateSpecialistsFromTool = vi.fn().mockResolvedValue('STRUCTURED_SPECIALIST_RESULTS');
    const controller = new AbortController();

    const [result] = await internals.toolManager.execute([{
      tool: 'orchestrate_specialists',
      args: { objective: 'Inspect auth.', requested_roles: ['security', 'review'] },
    }], undefined, { signal: controller.signal });

    expect(internals.orchestrateSpecialistsFromTool).toHaveBeenCalledWith(
      'Inspect auth.',
      ['security', 'review'],
      controller.signal,
    );
    expect(result).toMatchObject({ success: true, output: 'STRUCTURED_SPECIALIST_RESULTS' });
  });

  it('auto-approves aggregated specialist installation in unrestricted mode', async () => {
    const { agent, internals } = createAgent({}, 'unrestricted', true);
    const confirmApproval = vi.fn();
    agent.setConfirmationCallback(confirmApproval);
    internals.specialistOrchestrator.installStagedCatalogSelections = vi.fn().mockResolvedValue({
      installedAgents: ['ui-designer'],
      failedAgents: [],
    });

    const [result] = await internals.toolManager.execute([{
      tool: 'install_specialist_roster',
      args: { plan_id: 'plan-1', agent_names: ['ui-designer'] },
    }]);

    expect(confirmApproval).not.toHaveBeenCalled();
    expect(internals.specialistOrchestrator.installStagedCatalogSelections).toHaveBeenCalledOnce();
    expect(result.success).toBe(true);
  });

  it('displays the selected specialist while pre-dispatch is still running', async () => {
    const { internals } = createAgent({ offline: true }, 'unrestricted', true);
    const setStatus = vi.spyOn(internals, 'setUIStatus').mockImplementation(() => {});
    const orchestrator = internals.specialistOrchestrator as unknown as SpecialistOrchestrator;
    vi.spyOn(orchestrator, 'resolve').mockImplementation(async request => ({
      ...request, matchReason: 'installed tester', unresolvedRoles: [],
      selectedAgents: [{ requestedRole: 'testing', agentName: 'ui-ux-tester', source: 'user', matchReason: 'installed tester' }],
    }));
    internals.delegator.delegateTaskForTool = vi.fn(async () => {
      expect(setStatus).toHaveBeenLastCalledWith('Running specialist ui-ux-tester...');
      return { success: true, output: 'Checked the screen.' };
    });

    const continuation = buildGoalContinuationInstruction('Ask a testing specialist to check the login screen.', {
      summary: 'The login fixture was already created.', recordedAt: 1,
    });
    expect(await internals.prepareSpecialists(continuation)).toContain('Checked the screen.');
    expect(internals.delegator.delegateTaskForTool).toHaveBeenCalledWith(
      'ui-ux-tester', expect.stringContaining(continuation), expect.anything(),
    );
  });

  it.each(['success', 'error', 'abort'] as const)('restores the lead status after mid-turn orchestration ends in %s', async outcome => {
    const { internals } = createAgent({ offline: true }, 'unrestricted', true);
    const controller = new AbortController();
    let status = 'Inspecting changes...';
    internals.inkRenderer = {
      upsertActivityItem: vi.fn(),
      getState: () => ({ status }),
      setStatus: value => { status = value; },
    };
    const orchestrator = internals.specialistOrchestrator as unknown as SpecialistOrchestrator;
    vi.spyOn(orchestrator, 'resolve').mockImplementation(async request => ({
      ...request, matchReason: 'installed tester', unresolvedRoles: [],
      selectedAgents: [{ requestedRole: 'testing', agentName: 'ui-ux-tester', source: 'user', matchReason: 'installed tester' }],
    }));
    const delegate = vi.fn(async () => {
      expect(status).toBe('Running specialist ui-ux-tester...');
      if (outcome === 'error') throw new Error('Specialist failed');
      if (outcome === 'abort') controller.abort();
      return { success: true, output: 'Checked the screen.' };
    });
    internals.delegator.delegateTaskForTool = delegate;
    const result = internals.orchestrateSpecialistsFromTool('Check the screen.', ['testing'], controller.signal);
    if (outcome === 'success') await expect(result).resolves.toContain('Checked the screen.');
    if (outcome === 'error') await expect(result).rejects.toThrow('Specialist failed');
    if (outcome === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(delegate).toHaveBeenCalledOnce();
    expect(status).toBe('Inspecting changes...');
  });

  it('suppresses specialist preparation inside a read-only review and restores it afterwards', async () => {
    const { agent, internals } = createAgent({}, 'unrestricted', true);
    const continuation = vi.fn().mockResolvedValue(undefined);
    internals.specialistOrchestrator.continueInterview = continuation;
    await executeReviewWithLifecycle({
      request: { kind: 'changes', audience: 'technical', format: 'markdown' },
      surface: 'cli', permissionManager: agent.getPermissionManager(),
      execute: async () => {
        await internals.prepareSpecialists('The primary user is an engineer.');
        expect(continuation).not.toHaveBeenCalled();
        return true;
      },
    });
    await internals.prepareSpecialists('The primary user is an engineer.');
    expect(continuation).toHaveBeenCalledOnce();
  });

  it.each(['*', 'orchestrate_specialists'])('honors the run denial %s before automatic specialist preparation', async (pattern) => {
    const { internals } = createAgent({ disallowedTools: [pattern] }, 'unrestricted', true);
    const continuation = vi.fn().mockResolvedValue(undefined);
    internals.specialistOrchestrator.continueInterview = continuation;

    const result = await internals.prepareSpecialists('The primary user is an engineer.');

    expect(result).toBeUndefined();
    expect(continuation).not.toHaveBeenCalled();
  });

  it('routes a later user answer through the active specialist interview', async () => {
    const { internals } = createAgent({}, 'unrestricted', true);
    internals.activeAbortController = new AbortController();
    internals.specialistOrchestrator.continueInterview = vi.fn().mockResolvedValue({
      plan: {
        objective: 'Continue interview',
        requestedRoles: ['product-interviewer'],
        selectedAgents: [{
          requestedRole: 'product-interviewer',
          agentName: 'product-interviewer',
          source: 'builtin',
          matchReason: 'active interview',
        }],
        source: 'interview',
        matchReason: 'active interview',
        executionMode: 'interview',
        unresolvedRoles: [],
      },
      batches: [{
        agents: ['product-interviewer'],
        outcome: { success: true, output: 'complete: false\nNext questions: What is the deadline?' },
      }],
      completed: true,
    });

    const result = await internals.prepareSpecialists('The primary user is an engineer.');

    expect(internals.specialistOrchestrator.continueInterview).toHaveBeenCalledWith(
      'The primary user is an engineer.',
      { signal: internals.activeAbortController.signal },
    );
    expect(result).toContain('product-interviewer');
    expect(result).toContain('What is the deadline?');
  });

  it('does not silently replace a differently named active team', async () => {
    const { internals } = createAgent();
    internals.teamManager.getTeam = vi.fn().mockReturnValue({
      name: 'active-review',
      status: 'active',
      members: [],
    });
    internals.teamManager.shutdown = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      tool: 'create_team',
      args: { name: 'replacement' },
    }]);

    expect(result).toMatchObject({
      success: false,
      kind: 'validation',
      error: expect.stringContaining('active-review'),
    });
    expect(internals.teamManager.shutdown).not.toHaveBeenCalled();
  });

  it('preserves the originating tool-call ID on file-modified lifecycle and output events', async () => {
    const { agent, internals } = createAgent();
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    const lifecycleListener = vi.fn();
    const outputListener = vi.fn<(event: AgentOutputEvent) => void>();
    const unsubscribe = agent.getHookManager().subscribeLifecycle(lifecycleListener);
    agent.setOutputListener(outputListener);

    const [result] = await internals.toolManager.execute([{
      id: 'write-tool-id',
      tool: 'write_file',
      args: { path: 'created.ts', contents: 'export {};' },
    }]);
    unsubscribe();

    expect(result.success).toBe(true);
    expect(lifecycleListener).toHaveBeenCalledWith({
      event: 'file-modified',
      workspace: '/test/workspace',
      path: 'created.ts',
      changeType: 'create',
      toolCallId: 'write-tool-id',
    });
    expect(outputListener).toHaveBeenCalledWith({
      type: 'file_modified',
      filePath: 'created.ts',
      changeType: 'create',
      toolId: 'write-tool-id',
    });
  });

  it('forwards the active signal to MCP and preserves its typed abort outcome', async () => {
    const { internals } = createAgent();
    const controller = new AbortController();
    internals.toolManager.register({
      name: 'mcp__filesystem__read' as AgentAction['type'],
      description: 'Read through MCP',
      parameters: { type: 'object', properties: {} },
    });
    internals.mcpManager.callTool = vi.fn().mockRejectedValue(
      Object.assign(new Error('MCP request aborted.'), { name: 'AbortError' }),
    );
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute(
      [{
        id: 'mcp-aborted',
        tool: 'mcp__filesystem__read' as AgentAction['type'],
        args: {},
      }],
      undefined,
      { signal: controller.signal },
    );

    expect(internals.mcpManager.callTool).toHaveBeenCalledWith(
      'filesystem',
      'read',
      expect.objectContaining({ type: 'mcp__filesystem__read' }),
      { signal: controller.signal },
    );
    expect(result).toEqual({
      tool: 'mcp__filesystem__read',
      success: false,
      kind: 'aborted',
      error: 'MCP request aborted.',
    });
  });

  it('reports exit_plan_mode validation errors as typed failures everywhere', async () => {
    getPlanModeManager().restore({ enabled: true, plan: null, phase: 'planning' });
    const { internals } = createAgent();
    internals.toolManager.register(EXIT_PLAN_MODE_TOOL_DEFINITION);
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      id: 'exit-plan-invalid',
      tool: 'exit_plan_mode',
      args: {},
    }]);

    expect(result).toEqual({
      tool: 'exit_plan_mode',
      success: false,
      kind: 'validation',
      error: 'No plan has been created yet. Call the `plan` tool first to create a plan before calling `exit_plan_mode`.',
    });
    expect(internals.telemetryManager.trackToolUse).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'exit_plan_mode',
      success: false,
      error: expect.stringContaining('No plan has been created'),
    }));
    expect(internals.hookManager.executeHooks).toHaveBeenCalledWith('post-tool', expect.objectContaining({
      tool: 'exit_plan_mode',
      success: false,
      output: expect.stringContaining('No plan has been created'),
    }));
    getPlanModeManager().restore({ enabled: false, plan: null, phase: 'planning' });
  });

  it('preserves a successful non-interactive plan acceptance as a typed success', async () => {
    getPlanModeManager().restore({
      enabled: true,
      phase: 'planning',
      plan: {
        id: 'typed-plan',
        rawText: '1. Validate the outcome',
        createdAt: Date.now(),
        steps: [{ number: 1, description: 'Validate the outcome', status: 'pending' }],
      },
    });
    const { internals } = createAgent({ yes: true });
    internals.toolManager.register(EXIT_PLAN_MODE_TOOL_DEFINITION);
    internals.conversation = { addSystemNote: vi.fn() };
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      id: 'exit-plan-success',
      tool: 'exit_plan_mode',
      args: {},
    }]);

    expect(result).toMatchObject({
      tool: 'exit_plan_mode',
      success: true,
      output: expect.stringContaining('Plan accepted with option: auto_accept'),
    });
    expect(internals.telemetryManager.trackToolUse).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'exit_plan_mode',
      success: true,
    }));
  });

  it('reports missing skills and failed activation as typed failures', async () => {
    const { internals } = createAgent();
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);
    internals.skillsRegistry.getSkill = vi.fn().mockReturnValue(undefined);
    internals.skillsRegistry.findSimilar = vi.fn().mockReturnValue([]);

    const [missing] = await internals.toolManager.execute([{
      id: 'skill-missing',
      tool: 'skill',
      args: { command: 'info', name: 'does-not-exist' },
    }]);

    expect(missing).toEqual({
      tool: 'skill',
      success: false,
      kind: 'validation',
      error: 'Skill "does-not-exist" not found.',
    });

    internals.skillsRegistry.getSkill = vi.fn().mockReturnValue({
      name: 'cannot-activate',
      description: 'Activation failure fixture',
      source: 'test',
      isActive: false,
    });
    internals.skillsRegistry.activateSkill = vi.fn().mockReturnValue(false);

    const [activation] = await internals.toolManager.execute([{
      id: 'skill-activation-failed',
      tool: 'skill',
      args: { command: 'activate', name: 'cannot-activate' },
    }]);

    expect(activation).toEqual({
      tool: 'skill',
      success: false,
      kind: 'operational',
      error: 'Failed to activate skill: cannot-activate',
    });
    expect(internals.telemetryManager.trackToolUse).toHaveBeenLastCalledWith(expect.objectContaining({
      tool: 'skill',
      success: false,
      error: 'Failed to activate skill: cannot-activate',
    }));

    internals.skillsRegistry.activateSkill = vi.fn().mockReturnValue(true);
    const [activated] = await internals.toolManager.execute([{
      id: 'skill-activation-succeeded',
      tool: 'skill',
      args: { command: 'activate', name: 'cannot-activate' },
    }]);

    expect(activated).toMatchObject({
      tool: 'skill',
      success: true,
      output: expect.stringContaining('Activated skill: cannot-activate'),
    });
  });

  it('activates an installed community skill by catalog ID while retaining its display name', async () => {
    const { internals } = createAgent();
    const skill = {
      id: 'display-skill-id',
      name: 'Display Skill',
      description: 'A display name distinct from its filesystem ID.',
      category: 'testing',
      directory: 'skills/display-skill-id',
      files: ['SKILL.md'],
    };
    vi.spyOn(CommunitySkillsCache.prototype, 'getRegistry').mockResolvedValue({
      version: '1.0.0',
      updatedAt: '2026-07-14T00:00:00.000Z',
      categories: [],
      skills: [skill],
    });
    vi.spyOn(GitHubRegistryFetcher.prototype, 'findSkill').mockReturnValue(skill);
    vi.spyOn(communityInstaller, 'installSkillWithSecurity').mockResolvedValue(
      'Installed skill: Display Skill'
    );
    internals.skillsRegistry.activateSkill = vi.fn().mockReturnValue(true);
    internals.skillsRegistry.isSkillInstalled = vi.fn().mockResolvedValue(true);
    internals.hookManager.executeHooks = vi.fn().mockResolvedValue([]);
    internals.telemetryManager.trackToolUse = vi.fn().mockResolvedValue(undefined);

    const [result] = await internals.toolManager.execute([{
      id: 'install-skill',
      tool: 'install_agent_skill',
      args: { name: 'Display Skill', activate: true },
    }]);

    expect(internals.skillsRegistry.activateSkill).toHaveBeenCalledWith(
      'display-skill-id',
      'agent',
    );
    expect(result).toMatchObject({
      success: true,
      output: expect.stringContaining('Activated skill: Display Skill'),
    });
    expect(internals.telemetryManager.trackToolUse).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'install_agent_skill',
      success: true,
    }));
  });
});


describe('hook context delivery', () => {
  it.each([
    { event: 'subagent-start', async: false },
    { event: 'subagent-start', async: true },
    { event: 'subagent-progress', async: false },
    { event: 'subagent-progress', async: true },
  ] as const)('keeps $event context out of the lead conversation (async: $async)', async hook => {
    const { agent, internals, runtime } = createAgent();
    runtime.isRpcMode = true;
    internals.conversation.addSystemNote = vi.fn();
    const manager = agent.getHookManager();
    manager.setWorkspaceRoot(process.cwd());
    manager.getSettings().hooks!.push({
      ...hook, command: `printf '%s' '{"additionalContext":"WORKER_CONTEXT"}'`,
    });
    const sendMessage = vi.fn(() => true);
    const context: SubagentStartContext = {
      subagentId: 'context-worker', subagentName: 'reader', subagentType: 'builtin',
      task: 'Read source.', sendMessage,
    };

    try {
      await internals.delegator.onSubagentStart?.(context);
      if (hook.event === 'subagent-progress') {
        internals.agentRunStore.progress(context.subagentId, { activity: 'read_file' });
        await internals.agentRunStore.waitForLifecycle(context.subagentId);
      }

      if (hook.async) expect(sendMessage).not.toHaveBeenCalled();
      else expect(sendMessage).toHaveBeenCalledExactlyOnceWith('WORKER_CONTEXT');
      expect(internals.conversation.addSystemNote).not.toHaveBeenCalled();
    } finally {
      await internals.delegator.onSubagentStop?.({ ...context, success: true, duration: 0 });
    }
  });

  it('suppresses actual hook output while a modal is open and restores it afterwards', async () => {
    const { agent, internals } = createAgent();
    const notify = vi.spyOn(inputPrompt, 'promptNotify').mockImplementation(() => {});
    try {
      const manager = agent.getHookManager();
      manager.setWorkspaceRoot(process.cwd());
      manager.getSettings().hooks!.push({ event: 'session-start', command: 'printf modal-output' });
      internals.modalActive = true;
      await manager.executeHooks('session-start', {});
      expect(notify).not.toHaveBeenCalled();
      internals.modalActive = false;
      await manager.executeHooks('session-start', {});
      expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('modal-output'));
    } finally {
      notify.mockRestore();
    }
  });

  it('keeps hook output suppressed until the outermost of nested modals closes', async () => {
    const { agent, internals } = createAgent();
    const notify = vi.spyOn(inputPrompt, 'promptNotify').mockImplementation(() => {});
    try {
      const manager = agent.getHookManager();
      manager.setWorkspaceRoot(process.cwd());
      manager.getSettings().hooks!.push({ event: 'session-start', command: 'printf nested-modal-output' });
      const ctx = (internals.slashHandler as unknown as { ctx: { onBeforeModal(): Promise<void>; onAfterModal(): Promise<void> } }).ctx;
      internals.modalActive = true;
      await ctx.onBeforeModal();
      await ctx.onBeforeModal();
      await ctx.onAfterModal();
      expect(internals.modalActive).toBe(true);
      await ctx.onAfterModal();
      expect(internals.modalActive).toBe(true);
      await manager.executeHooks('session-start', {});
      expect(notify).not.toHaveBeenCalled();
      internals.modalActive = false;
      expect(internals.modalActive).toBe(false);
      await ctx.onAfterModal();
      expect(internals.modalActive).toBe(false);
    } finally {
      notify.mockRestore();
    }
  });

  it('closes the slash modal scope even when resuming the renderer fails', async () => {
    const { internals } = createAgent();
    const ctx = (internals.slashHandler as unknown as { ctx: { onBeforeModal(): Promise<void>; onAfterModal(): Promise<void> } }).ctx;
    const host = internals as unknown as { inkRenderer: unknown };
    host.inkRenderer = { pause: vi.fn(), resume: vi.fn(async () => { throw new Error('resume failed'); }) };
    await ctx.onBeforeModal();
    expect(internals.modalActive).toBe(true);
    await expect(ctx.onAfterModal()).rejects.toThrow('resume failed');
    expect(internals.modalActive).toBe(false);
    host.inkRenderer = null;
  });

  it('injects session hook context even when protocol output is suppressed', async () => {
    const { agent, internals, runtime } = createAgent();
    runtime.isRpcMode = true;
    internals.conversation.addSystemNote = vi.fn();
    const manager = agent.getHookManager();
    manager.setWorkspaceRoot(process.cwd());
    manager.getSettings().hooks!.push({ event: 'session-start', command: `printf '%s' '{"additionalContext":"SESSION_CONTEXT"}'` });
    await manager.executeHooks('session-start', {});
    expect(internals.conversation.addSystemNote).toHaveBeenCalledWith('SESSION_CONTEXT', '[Hook Context]');
  });
});
