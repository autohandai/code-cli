/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import * as snapshots from '../../../src/actions/gitSessionSnapshot.js';
import {
  ensureAgentInitComplete,
  ensureAgentMcpToolsReady,
  runAgentInteractiveLoop,
  type AgentLifecycleHost,
} from '../../../src/core/agent/AgentLifecycleRunner.js';
import { InstructionRunner, type AgentInstructionHost } from '../../../src/core/agent/InstructionRunner.js';
import { McpStartupCoordinator } from '../../../src/core/agent/McpStartupCoordinator.js';
import { runAgentReactLoop, type AgentReactLoopHost } from '../../../src/core/agent/ReactLoopRunner.js';
import { ReactionParser } from '../../../src/core/agent/ReactionParser.js';
import { isSimpleChatTurn } from '../../../src/core/agent/simpleChat.js';
import { SteeringQueue } from '../../../src/core/agent/SteeringQueue.js';

function createLifecycleHost(options: {
  initReady?: Promise<void>;
  initDone?: boolean;
  mcpReady?: Promise<void> | null;
  pendingMcpStatus?: string | null;
  onFlushSummary?: () => void;
  onSessionStart?: () => void;
} = {}): AgentLifecycleHost {
  return {
    initReady: options.initReady ?? Promise.resolve(),
    initDone: options.initDone ?? true,
    mcpReady: options.mcpReady ?? null,
    flushMcpStartupSummaryIfPending: vi.fn(() => {
      options.onFlushSummary?.();
    }),
    sessionManager: {
      getCurrentSession: () => ({ metadata: { sessionId: 'session-1' } }),
    },
    hookManager: {
      executeHooks: vi.fn(async (event: string) => {
        if (event === 'session-start') options.onSessionStart?.();
        return undefined;
      }),
    },
    mcpStartupCoordinator: {
      describePendingConnections: vi.fn(() => options.pendingMcpStatus === undefined
        ? 'Connecting MCP servers (github)...'
        : options.pendingMcpStatus),
    },
    ui: {
      setWorking: vi.fn(),
    },
    setUIStatus: vi.fn(),
  };
}

describe('MCP first-turn wait', () => {
  it('lets a tool-free greeting proceed while a silent server hangs, then waits on the next tool-capable turn without re-running session-start', async () => {
    vi.useFakeTimers();
    try {
      const host = createLifecycleHost({
        mcpReady: new Promise<void>(() => {}),
      });

      // First turn: tool-free greeting skips MCP wait and does not touch working status.
      await ensureAgentInitComplete(host, undefined, { waitForMcp: false });
      expect(host.initReady).toBeNull();
      expect(host.ui.setWorking).not.toHaveBeenCalled();
      expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);
      expect(host.hookManager.executeHooks).toHaveBeenCalledWith('session-start', {
        sessionId: 'session-1',
        sessionType: 'startup',
      });

      // Second turn: tool-capable request waits for the MCP deadline.
      let secondTurnDone = false;
      const secondTurn = ensureAgentInitComplete(host, undefined, { waitForMcp: true }).then(() => {
        secondTurnDone = true;
      });
      await Promise.resolve();
      expect(secondTurnDone).toBe(false);
      expect(host.ui.setWorking).toHaveBeenCalledWith(true, 'Connecting MCP servers (github)...');

      await vi.advanceTimersByTimeAsync(1_500);
      expect(secondTurnDone).toBe(false);

      await vi.advanceTimersByTimeAsync(600);
      await secondTurn;

      expect(secondTurnDone).toBe(true);
      expect(host.ui.setWorking).toHaveBeenLastCalledWith(false);
      expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);

      // Third turn: one-shot gate is already settled; does not wait again.
      host.ui.setWorking.mockClear();
      await ensureAgentInitComplete(host, undefined, { waitForMcp: true });
      expect(host.ui.setWorking).not.toHaveBeenCalled();
      expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves startup message order when an instant server finishes before a greeting', async () => {
    const events: string[] = [];
    const coordinator = new McpStartupCoordinator({
      isEnabled: () => true,
      getConfiguredServers: () => [{ name: 'github', transport: 'stdio', autoConnect: true }],
      getRuntimeServers: () => [{ name: 'github', status: 'connected', toolCount: 2 }],
      writeLine: (line) => {
        if (line.includes('MCP startup')) events.push(line.includes('connecting') ? 'mcp-start' : 'mcp-summary');
      },
    });
    coordinator.prepareForInteractiveStartup();
    coordinator.markConnectStarted();
    coordinator.markSummaryPending();

    const host = createLifecycleHost({
      mcpReady: Promise.resolve(),
      pendingMcpStatus: null,
      onFlushSummary: () => coordinator.flushSummaryIfPending(),
      onSessionStart: () => { events.push('session-start'); },
    });
    host.mcpStartupCoordinator = coordinator;

    await ensureAgentInitComplete(host, undefined, { waitForMcp: false });
    await ensureAgentInitComplete(host, undefined, { waitForMcp: true });

    expect(events).toEqual(['mcp-start', 'mcp-summary', 'session-start']);
    expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);
  });

  it('releases a late server on the first tool-capable turn as soon as it connects', async () => {
    const events: string[] = [];
    let resolveMcp!: () => void;
    const mcpReady = new Promise<void>((resolve) => { resolveMcp = resolve; });
    let connected = false;

    const coordinator = new McpStartupCoordinator({
      isEnabled: () => true,
      getConfiguredServers: () => [{ name: 'github', transport: 'stdio', autoConnect: true }],
      getRuntimeServers: () => connected ? [{ name: 'github', status: 'connected', toolCount: 1 }] : [],
      writeLine: (line) => {
        if (line.includes('MCP startup') && !line.includes('connecting')) events.push('mcp-summary');
      },
    });
    coordinator.prepareForInteractiveStartup();
    coordinator.markConnectStarted();

    const host = createLifecycleHost({
      mcpReady,
      onFlushSummary: () => coordinator.flushSummaryIfPending(),
      onSessionStart: () => { events.push('session-start'); },
    });
    host.mcpStartupCoordinator = coordinator;

    // Greeting completes while server is still connecting.
    await ensureAgentInitComplete(host, undefined, { waitForMcp: false });
    expect(events).toEqual(['session-start']);

    // Tool-capable turn waits for late server.
    let toolTurnDone = false;
    const toolTurn = ensureAgentInitComplete(host, undefined, { waitForMcp: true }).then(() => {
      toolTurnDone = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(toolTurnDone).toBe(false);
    expect(host.ui.setWorking).toHaveBeenCalledWith(true, 'Connecting MCP servers (github)...');

    connected = true;
    coordinator.markSummaryPending();
    resolveMcp();
    await toolTurn;

    expect(toolTurnDone).toBe(true);
    expect(events).toEqual(['session-start', 'mcp-summary']);
    expect(host.ui.setWorking).toHaveBeenLastCalledWith(false);
    expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);
  });

  it('runs session-start strictly once when greeting and tool-capable callers overlap', async () => {
    let resolveInit!: () => void;
    let resolveMcp!: () => void;
    const host = createLifecycleHost({
      initReady: new Promise<void>((resolve) => { resolveInit = resolve; }),
      initDone: false,
      mcpReady: new Promise<void>((resolve) => { resolveMcp = resolve; }),
    });

    let greetingDone = false;
    let toolDone = false;
    const greeting = ensureAgentInitComplete(host, undefined, { waitForMcp: false }).then(() => {
      greetingDone = true;
    });
    const toolTurn = ensureAgentInitComplete(host, undefined, { waitForMcp: true }).then(() => {
      toolDone = true;
    });

    resolveInit();
    await greeting;
    await new Promise((resolve) => setImmediate(resolve));

    expect(greetingDone).toBe(true);
    expect(toolDone).toBe(false);
    expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);

    resolveMcp();
    await toolTurn;

    expect(toolDone).toBe(true);
    expect(host.hookManager.executeHooks).toHaveBeenCalledTimes(1);
  });

  it('clears the deadline timer on abort and keeps the gate pending for the next tool-capable turn', async () => {
    vi.useFakeTimers();
    try {
      const baselineTimers = vi.getTimerCount();
      let resolveMcp!: () => void;
      const host = createLifecycleHost({
        mcpReady: new Promise<void>((resolve) => { resolveMcp = resolve; }),
      });

      const controller = new AbortController();
      const firstWait = ensureAgentMcpToolsReady(host, controller.signal, { showWorkingStatus: false });
      expect(host.setUIStatus).toHaveBeenCalledWith('Connecting MCP servers (github)...');
      expect(host.ui.setWorking).not.toHaveBeenCalled();

      controller.abort();
      expect(await firstWait).toBe(false);
      expect(vi.getTimerCount()).toBe(baselineTimers);
      expect(host.ui.setWorking).not.toHaveBeenCalled();

      // Gate was not marked settled, so the next tool-capable turn still waits.
      let secondSettled = false;
      const secondWait = ensureAgentMcpToolsReady(host, undefined, { showWorkingStatus: false }).then((ok) => {
        secondSettled = true;
        return ok;
      });
      await Promise.resolve();
      expect(secondSettled).toBe(false);

      resolveMcp();
      expect(await secondWait).toBe(true);
      expect(vi.getTimerCount()).toBe(baselineTimers);
    } finally {
      vi.useRealTimers();
    }
  });

  it('awaits ensureMcpToolsReady when a greeting is steered so the model sees MCP tools', async () => {
    const snapshotSpy = vi.spyOn(snapshots, 'prepareSessionGitSnapshot').mockReturnValue(Promise.resolve(true));
    try {
      let resolveMcp!: () => void;
      const registeredTools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [
        { name: 'read_file', description: 'Read file', parameters: {} },
      ];
      const mcpReady = new Promise<void>((resolve) => {
        resolveMcp = () => {
          registeredTools.push({
            name: 'mcp__github__list_issues',
            description: 'List GitHub issues',
            parameters: {},
          });
          resolve();
        };
      });

      const lifecycleHost = createLifecycleHost({ mcpReady });
      const steering = new SteeringQueue();
      const seenToolNames: string[][] = [];
      let callIndex = 0;

      const complete = vi.fn(async (request: { tools?: Array<{ name: string }> }) => {
        callIndex++;
        if (callIndex === 1) {
          steering.push('list github issues');
          return { content: 'Hey!' };
        }
        seenToolNames.push((request.tools ?? []).map((tool) => tool.name));
        return { content: 'Listed issues.' };
      });

      const conversationMessages: Array<{ role: string; content: string }> = [
        { role: 'user', content: 'hey' },
      ];
      const parser = new ReactionParser();
      const reactLoopHost = {
        activeProvider: 'openai',
        consecutiveCancellations: 0,
        contextOrchestrator: {
          checkMidTurnCompaction: vi.fn(async () => false),
          handleOverflow: vi.fn(async () => ({ croppedCount: 0 })),
          setModel: vi.fn(),
          prepareRequest: vi.fn(async (tools: unknown) => ({
            messages: [...conversationMessages],
            tools,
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
          addMessage: vi.fn((message: { role: string; content: string }) => {
            conversationMessages.push(message);
          }),
          addSystemNote: vi.fn(),
          history: vi.fn(() => [...conversationMessages]),
        },
        cleanupModelResponse: (content: string) => content.trim(),
        emitOutput: vi.fn(),
        ensureSpinnerRunning: vi.fn(),
        forceRenderSpinner: vi.fn(),
        getMessagesWithImages: vi.fn(async () => [{ role: 'user', content: 'hey' }]),
        getReactionParser: () => parser,
        handleSmartContextCrop: vi.fn(async () => ''),
        inkRenderer: null,
        isContextOverflowError: vi.fn(() => false),
        llm: {
          complete,
          getCapabilities: () => ({ nativeToolCalling: true, streaming: false }),
        },
        memoryManager: undefined,
        projectManager: {
          recordFailure: vi.fn(async () => {}),
          recordSuccess: vi.fn(async () => {}),
        },
        runtime: {
          config: {
            provider: 'openai',
            permissions: { mode: 'interactive' },
            agent: { maxIterations: 5, debug: false },
            ui: { showThinking: false },
          },
          options: { model: 'test-model' },
          workspaceRoot: '/tmp',
          commandOutputCaptured: true,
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
        setUIStatus: lifecycleHost.setUIStatus,
        steering,
        toolManager: {
          listToolNames: vi.fn(() => registeredTools.map((tool) => tool.name)),
          register: vi.fn(),
          registerMetaTools: vi.fn(),
          replaceRuntimeMetaTools: vi.fn(),
          unregister: vi.fn(() => true),
          toFunctionDefinitions: vi.fn(() => [...registeredTools]),
          execute: vi.fn(async () => []),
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
      } as unknown as AgentReactLoopHost;

      const instructionHost: AgentInstructionHost = {
        isInstructionActive: false,
        filesModifiedThisSession: false,
        lastAssistantResponseForNotification: '',
        taskStartedAt: null,
        totalTokensUsed: 0,
        currentTurnActualUsage: { kind: 'unavailable', reason: 'not_reported' },
        currentTurnHadUnavailableUsage: false,
        lastTurnActualUsage: { kind: 'unavailable', reason: 'not_reported' },
        sessionActualTokensUsed: 0,
        sessionTokenUsageUnavailable: false,
        lastIntent: 'diagnostic',
        activeAbortController: null,
        persistentInputActiveTurn: false,
        promptSeedInput: '',
        useInkRenderer: false,
        inkRenderer: null,
        enterModal: vi.fn(() => vi.fn()),
        sessionRetryCount: 0,
        sessionTokensUsed: 0,
        runtime: {
          config: { configPath: '/tmp/config.json', agent: { enableRequestQueue: true } },
          workspaceRoot: '/tmp',
          options: {},
          isCommandMode: false,
        },
        intentDetector: {
          detect: vi.fn(() => ({ intent: 'diagnostic', confidence: 1, reasons: [] })),
        },
        persistentInput: {
          start: vi.fn(),
          stop: vi.fn(),
          hasQueued: vi.fn(() => false),
          getCurrentInput: vi.fn(() => ''),
          setCurrentInput: vi.fn(),
          setStatusLine: vi.fn(),
        },
        conversation: {
          addSystemNote: vi.fn(),
          addMessage: vi.fn(),
          history: vi.fn(() => []),
        },
        providerConfigManager: {
          promptModelSelection: vi.fn(),
        },
        clearExplorationLog: vi.fn(),
        displayIntentMode: vi.fn(),
        runEnvironmentBootstrap: vi.fn(async () => ({ success: true })),
        withModalPause: async (fn) => fn(),
        initializeUI: vi.fn(async () => {}),
        stopStatusUpdates: vi.fn(),
        stopUI: vi.fn(),
        isUsingTerminalRegionsForActiveTurn: vi.fn(() => false),
        installPersistentConsoleBridge: vi.fn(() => vi.fn()),
        formatStatusLine: vi.fn(() => ({ left: 'status' })),
        printUserInstructionToChatLog: vi.fn(),
        setupPersistentInputInterruptHandlers: vi.fn(() => vi.fn()),
        setupEscListener: vi.fn(() => vi.fn()),
        startPreparationStatus: vi.fn(() => vi.fn()),
        buildTurnContext: vi.fn(async (instruction) => instruction),
        ensureMcpToolsReady: (signal) => ensureAgentMcpToolsReady(lifecycleHost, signal, { showWorkingStatus: false }),
        setUIStatus: lifecycleHost.setUIStatus,
        saveUserMessage: vi.fn(async () => {}),
        updateContextUsage: vi.fn(),
        runReactLoop: (abortController, control) => runAgentReactLoop(reactLoopHost, abortController, control),
        runQualityPipeline: vi.fn(async () => ({ passed: true, checks: [] })),
        cleanupUI: vi.fn(),
        runInstruction: vi.fn(async () => true),
        isRetryableSessionError: vi.fn(() => false),
        submitSessionFailureBugReport: vi.fn(async () => {}),
        sleep: vi.fn(async () => {}),
        shouldUsePassiveSessionRetry: vi.fn(() => false),
        injectContinuationMessage: vi.fn(),
        getDisplayErrorMessage: vi.fn((error) => String(error)),
        emitOutput: vi.fn(),
        printCompletionSummary: vi.fn(),
        scheduleTurnMemoryReflection: vi.fn(),
      };

      const turn = new InstructionRunner(instructionHost).run('hey');
      await vi.waitFor(() => expect(lifecycleHost.setUIStatus).toHaveBeenCalledWith('Connecting MCP servers (github)...'));
      expect(lifecycleHost.ui.setWorking).not.toHaveBeenCalled();
      expect(seenToolNames).toHaveLength(0);

      resolveMcp();
      expect(await turn).toBe(true);
      expect(seenToolNames).toEqual([['read_file', 'mcp__github__list_issues']]);
      expect(lifecycleHost.ui.setWorking).not.toHaveBeenCalled();
    } finally {
      snapshotSpy.mockRestore();
    }
  });

  it('passes waitForMcp: false for greetings and waitForMcp: true for tool-capable requests in the interactive loop', async () => {
    const ensureInitComplete = vi.fn(async () => {});
    const host: AgentLifecycleHost = {
      useInkRenderer: false,
      inkRenderer: null,
      pendingInkInstructions: [],
      persistentInputActiveTurn: false,
      promptSeedInput: '',
      shouldExit: false,
      lastActivityAt: Date.now(),
      lastErrorMessage: null,
      consecutiveErrorCount: 0,
      processingInteractiveTurn: false,
      activeProvider: 'openai',
      contextPercentLeft: 100,
      runtime: {
        config: { ui: { terminalBell: false, showCompletionNotification: false }, agent: {} },
        options: {},
        workspaceRoot: '/tmp',
      },
      persistentInput: {
        hasQueued: vi.fn(() => false),
        dequeue: vi.fn(),
        getQueueLength: vi.fn(() => 0),
        getCurrentInput: vi.fn(() => ''),
        stop: vi.fn(),
      },
      promptForInstruction: vi.fn()
        .mockResolvedValueOnce('hey')
        .mockResolvedValueOnce('inspect package.json')
        .mockResolvedValueOnce('/exit'),
      ensureInitComplete,
      parseSlashCommand: vi.fn((input: string) => ({ command: input.split(/\s+/)[0], args: input.split(/\s+/).slice(1) })),
      isSlashCommandSupported: vi.fn(() => true),
      flushMcpStartupSummaryIfPending: vi.fn(),
      runInstruction: vi.fn(async () => true),
      ensureStdinReady: vi.fn(),
      getStatusSnapshot: vi.fn(() => ({ tokensUsed: 0, tokensUsageStatus: 'unavailable' })),
      getCompletionNotificationBody: vi.fn(() => 'done'),
      getNotificationGuards: vi.fn(() => ({})),
      sessionManager: {
        getCurrentSession: vi.fn(() => ({ metadata: { sessionId: 'session-1' }, save: vi.fn(async () => {}) })),
      },
      hookManager: {
        executeHooks: vi.fn(async () => {}),
      },
      telemetryManager: {
        trackCommand: vi.fn(async () => {}),
        recordInteraction: vi.fn(),
        trackError: vi.fn(async () => {}),
      },
      feedbackManager: {
        shouldPrompt: vi.fn(() => null),
        recordInteraction: vi.fn(),
      },
      notificationService: {
        notify: vi.fn(async () => {}),
      },
      conversation: {
        history: vi.fn(() => []),
      },
      closeSession: vi.fn(async () => {}),
    };

    await runAgentInteractiveLoop(host);

    expect(ensureInitComplete).toHaveBeenNthCalledWith(1, { waitForMcp: false });
    expect(ensureInitComplete).toHaveBeenNthCalledWith(2, { waitForMcp: true });
    expect(ensureInitComplete).toHaveBeenNthCalledWith(3, { waitForMcp: true });
  });

  it('uses a single predicate for tool-free greeting eligibility', () => {
    const baseHost = { runtime: { isCommandMode: false, isRpcMode: false, options: {} } };
    expect(isSimpleChatTurn(baseHost, 'hey')).toBe(true);
    expect(isSimpleChatTurn(baseHost, '/mcp')).toBe(false);
    expect(isSimpleChatTurn(baseHost, 'inspect package.json')).toBe(false);
    expect(isSimpleChatTurn({ ...baseHost, getImageManager: () => ({ getAll: () => [{}] }) }, 'hey')).toBe(false);
    expect(isSimpleChatTurn(baseHost, 'hey', { peerReferences: [{}] })).toBe(false);
    expect(isSimpleChatTurn(baseHost, 'hey', { mentionedFiles: ['a.ts'] })).toBe(false);
    expect(isSimpleChatTurn(baseHost, 'hey', { echoInTranscript: false })).toBe(false);
    expect(isSimpleChatTurn({ runtime: { isCommandMode: true, options: {} } }, 'hey')).toBe(false);
  });
});
