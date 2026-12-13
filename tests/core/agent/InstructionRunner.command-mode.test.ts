/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import * as computerUse from '../../../src/computer/autohandComputerUse.js';
import { SpecialistOrchestrator } from '../../../src/core/agents/SpecialistOrchestrator.js';
import type { AgentDelegator } from '../../../src/core/agents/AgentDelegator.js';
import { GoalManager } from '../../../src/goals/GoalManager.js';
import { IntentDetector } from '../../../src/core/IntentDetector.js';
import { InstructionRunner, type AgentInstructionHost } from '../../../src/core/agent/InstructionRunner.js';
import { startDeepResearchRun } from '../../../src/deepResearch/session.js';
import {
  isAgentRetryableSessionError,
  shouldUsePassiveAgentSessionRetry,
} from '../../../src/core/agent/InputTurnCoordinator.js';
import { HookManager } from '../../../src/core/HookManager.js';
import { ComputerUseLifecycle } from '../../../src/computer/ComputerUseLifecycle.js';
import { ApiError, classifyApiError, waitForProviderRetry } from '../../../src/providers/errors.js';
import { getPlanModeManager } from '../../../src/commands/plan.js';
import { PermissionManager } from '../../../src/permissions/PermissionManager.js';
import { ProviderNotConfiguredError } from '../../../src/providers/ProviderFactory.js';
import { AzureTokenManager } from '../../../src/providers/azure/tokenManager.js';

function overrideStreamTTY(
  stream: NodeJS.ReadStream | NodeJS.WriteStream,
  value: boolean
): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(stream, 'isTTY');
  Object.defineProperty(stream, 'isTTY', {
    value,
    configurable: true,
    writable: true,
  });

  return () => {
    if (descriptor) {
      Object.defineProperty(stream, 'isTTY', descriptor);
    } else {
      delete (stream as typeof stream & { isTTY?: boolean }).isTTY;
    }
  };
}

function createHost(): AgentInstructionHost {
  return {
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
      options: { prompt: 'tell me something' },
      isCommandMode: true,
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
    withModalPause: async fn => fn(),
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
    buildTurnContext: vi.fn(async instruction => instruction),
    setUIStatus: vi.fn(),
    saveUserMessage: vi.fn(async () => {}),
    updateContextUsage: vi.fn(),
    runReactLoop: vi.fn(async () => ({ status: 'completed' as const })),
    runQualityPipeline: vi.fn(async () => ({ passed: true, checks: [] })),
    cleanupUI: vi.fn(),
    runInstruction: vi.fn(async () => true),
    isRetryableSessionError: vi.fn(() => false),
    submitSessionFailureBugReport: vi.fn(async () => {}),
    sleep: vi.fn(async () => {}),
    shouldUsePassiveSessionRetry: vi.fn(() => false),
    injectContinuationMessage: vi.fn(),
    getDisplayErrorMessage: vi.fn(error => String(error)),
    emitOutput: vi.fn(),
    printCompletionSummary: vi.fn(),
    scheduleTurnMemoryReflection: vi.fn(),
  };
}

describe('InstructionRunner turn outcome', () => {
  it.each(['hey', 'cool stuff oyu build here', 'tell me a good joke'])('answers "%s" without preparing a coding task', async instruction => {
    const host = createHost();
    host.runtime.isCommandMode = false;
    host.runtime.options = {};
    host.intentDetector = new IntentDetector();
    host.prepareSpecialists = vi.fn();
    expect(await new InstructionRunner(host).run(instruction)).toBe(true);
    expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
    expect(host.prepareSpecialists).not.toHaveBeenCalled();
    expect(host.buildTurnContext).not.toHaveBeenCalled();
    expect(host.runQualityPipeline).not.toHaveBeenCalled();
    expect(host.scheduleTurnMemoryReflection).not.toHaveBeenCalled();
    expect(host.runReactLoop).toHaveBeenCalledWith(expect.any(AbortController), expect.objectContaining({ simpleChat: instruction }));
    expect(host.saveUserMessage).toHaveBeenCalledWith(instruction);
    expect(host.lastTurnOutcome).toBe('completed');
  });

  it('keeps mixed greetings and attached images in the regular agent flow', async () => {
    const host = createHost();
    host.runtime.isCommandMode = false;
    host.runtime.options = {};
    const runner = new InstructionRunner(host);
    await runner.run('hey, read package.json');
    host.getImageManager = () => ({ getAll: () => [{}] });
    await runner.run('hey');
    expect(host.buildTurnContext).toHaveBeenCalledTimes(2);
  });

  it('records a finished turn as completed', async () => {
    const host = createHost();
    expect(await new InstructionRunner(host).run('explain this function')).toBe(true);
    expect(host.lastTurnOutcome).toBe('completed');
  });

  it('records a turn that threw as failed', async () => {
    const host = createHost();
    host.runReactLoop = vi.fn(async () => { throw new Error('provider exploded'); });
    expect(await new InstructionRunner(host).run('explain this function')).toBe(false);
    expect(host.lastTurnOutcome).toBe('failed');
    expect(host.stopUI).toHaveBeenCalledWith(true, 'Session failed');
  });

  it('records a turn the user interrupted as interrupted, never as failed', async () => {
    // ESC used to end the turn through the failure path: "Failed in 3s", a failed terminal title,
    // and protocol hosts and stop hooks that could not tell an interruption from an error.
    const host = createHost();
    host.runReactLoop = vi.fn(async (controller: AbortController) => {
      controller.abort();
      return { status: 'aborted' as const };
    });
    expect(await new InstructionRunner(host).run('explain this function')).toBe(false);
    expect(host.lastTurnOutcome).toBe('interrupted');
    const stops = vi.mocked(host.stopUI).mock.calls;
    expect(stops.length).toBeGreaterThan(0);
    for (const call of stops) expect(call).toEqual([false, undefined, { interrupted: true }]);
  });

  it('treats an abort raised as an error the same way', async () => {
    const host = createHost();
    host.runReactLoop = vi.fn(async (controller: AbortController) => {
      controller.abort();
      throw new DOMException('The operation was aborted.', 'AbortError');
    });
    expect(await new InstructionRunner(host).run('explain this function')).toBe(false);
    expect(host.lastTurnOutcome).toBe('interrupted');
    expect(host.stopUI).not.toHaveBeenCalledWith(true, 'Session failed');
    expect(host.emitOutput).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });
});

describe('InstructionRunner working state while a turn starts', () => {
  // Recorded in a terminal: after "/goal <objective>" the composer sat idle for seconds while the
  // queued turn ran its hooks and environment setup, with nothing on screen saying it had started.
  const inkHost = () => {
    const order: string[] = [];
    const release = vi.fn(() => { order.push('release'); });
    const host = Object.assign(createHost(), {
      useInkRenderer: true,
      inkRenderer: {},
      currentInkAbortController: null as AbortController | null,
      currentInkOnCancel: null as (() => void) | null,
      showTurnStarting: vi.fn(() => { order.push('working'); return release; }),
    });
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation' as const, confidence: 1, keywords: [], reason: 'fixture' }));
    host.runEnvironmentBootstrap = vi.fn(async () => { order.push('bootstrap'); return { success: true }; });
    host.initializeUI = vi.fn(async () => { order.push('ui'); });
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: { hooks: [{ event: 'pre-prompt', command: 'echo guarded' }] } });
    vi.spyOn(host.hookManager, 'executeHooks').mockImplementation(async () => { order.push('hooks'); return []; });
    return { host, order, release };
  };

  it('shows the turn as working before its hooks, environment setup and UI start', async () => {
    const { host, order, release } = inkHost();

    expect(await new InstructionRunner(host).run('Active goal: build the game', { echoInTranscript: false })).toBe(true);

    expect(order).toEqual(['working', 'hooks', 'bootstrap', 'ui']);
    expect(host.showTurnStarting).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  it('keeps the admission time through hooks and specialist dispatch', async () => {
    vi.useFakeTimers();
    try {
      const { host } = inkHost();
      const admittedAt = Date.now();
      vi.mocked(host.hookManager!.executeHooks).mockImplementation(async () => {
        vi.advanceTimersByTime(5000);
        return [];
      });
      const startTimes: Array<number | null> = [];
      host.prepareSpecialists = async () => {
        startTimes.push(host.taskStartedAt);
        return undefined;
      };
      expect(await new InstructionRunner(host).run('Bring a review agent')).toBe(true);
      expect(startTimes).toEqual([admittedAt]);
      expect(host.taskStartedAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns to idle when a hook blocks the prompt before the UI start', async () => {
    const { host, release } = inkHost();
    vi.mocked(host.hookManager!.executeHooks).mockResolvedValue([
      { hook: { event: 'pre-prompt', command: 'echo guarded' }, success: true, duration: 1, exitCode: 0, response: { decision: 'block', reason: 'PROMPT_BLOCKED' } },
    ] as never);

    expect(await new InstructionRunner(host).run('blocked prompt')).toBe(false);

    expect(release).toHaveBeenCalledTimes(1);
    expect(host.initializeUI).not.toHaveBeenCalled();
  });

  it('returns to idle when environment setup fails before the UI start', async () => {
    const { host, release } = inkHost();
    host.runEnvironmentBootstrap = vi.fn(async () => ({ success: false }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(await new InstructionRunner(host).run('implement the feature')).toBe(false);
    log.mockRestore();

    expect(release).toHaveBeenCalledTimes(1);
    expect(host.initializeUI).not.toHaveBeenCalled();
  });

  it('returns to idle when preparation throws before the UI start', async () => {
    const { host, release } = inkHost();
    host.runEnvironmentBootstrap = vi.fn(async () => { throw new Error('setup exploded'); });

    await expect(new InstructionRunner(host).run('implement the feature')).rejects.toThrow('setup exploded');

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('reports an Escape during environment setup as an interruption', async () => {
    const { host, release } = inkHost();
    host.runEnvironmentBootstrap = vi.fn(async () => { host.currentInkAbortController?.abort(); return { success: true }; });

    expect(await new InstructionRunner(host).run('implement the feature')).toBe(false);

    expect(host.lastTurnOutcome).toBe('interrupted');
    expect(host.stopUI).toHaveBeenCalledWith(false, undefined, { interrupted: true });
    expect(release).not.toHaveBeenCalled();
    expect(host.initializeUI).not.toHaveBeenCalled();
  });

  it('leaves surfaces without the interactive renderer alone', async () => {
    const host = Object.assign(createHost(), { showTurnStarting: vi.fn(() => vi.fn()) });

    expect(await new InstructionRunner(host).run('explain this function')).toBe(true);

    expect(host.showTurnStarting).not.toHaveBeenCalled();
  });

  it('leaves RPC turns alone even when a renderer exists', async () => {
    const { host } = inkHost();
    host.runtime.isRpcMode = true;

    expect(await new InstructionRunner(host).run('explain this function')).toBe(true);

    expect(host.showTurnStarting).not.toHaveBeenCalled();
  });
});

describe('InstructionRunner Escape target while a turn starts', () => {
  const inkHost = () => Object.assign(createHost(), {
    useInkRenderer: true,
    inkRenderer: {},
    currentInkAbortController: null as AbortController | null,
    currentInkOnCancel: null as (() => void) | null,
  });

  it('keeps Escape wired to the turn between the pre-prompt phase and the UI start', async () => {
    // Recorded in a terminal: the status row already said "esc to cancel", Escape was pressed in
    // this gap, found no controller, and the turn ran on for as long as the model took.
    const host = inkHost();
    let targetInGap: AbortController | null | undefined;
    host.clearExplorationLog = vi.fn(() => { targetInGap ??= host.currentInkAbortController; });

    expect(await new InstructionRunner(host).run('explain this function')).toBe(true);

    expect(targetInGap).toBeInstanceOf(AbortController);
    expect(host.currentInkAbortController).toBeNull();
  });

  it('interrupts the turn when Escape lands in that gap', async () => {
    const host = inkHost();
    let pressed = false;
    host.clearExplorationLog = vi.fn(() => {
      if (pressed) return;
      pressed = true;
      host.currentInkAbortController?.abort();
    });

    expect(await new InstructionRunner(host).run('explain this function')).toBe(false);

    expect(host.runReactLoop).not.toHaveBeenCalled();
    expect(host.lastTurnOutcome).toBe('interrupted');
    expect(host.stopUI).toHaveBeenCalledWith(false, undefined, { interrupted: true });
    expect(host.currentInkAbortController).toBeNull();
  });

  it('reports a turn interrupted during the pre-prompt phase as interrupted', async () => {
    const host = inkHost();
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: { hooks: [{ event: 'pre-prompt', command: 'echo guarded' }] } });
    vi.spyOn(host.hookManager, 'executeHooks').mockImplementation(async () => {
      host.currentInkAbortController?.abort();
      return [];
    });

    expect(await new InstructionRunner(host).run('cancel before it starts')).toBe(false);

    expect(host.lastTurnOutcome).toBe('interrupted');
    expect(host.stopUI).toHaveBeenCalledWith(false, undefined, { interrupted: true });
    expect(host.currentInkAbortController).toBeNull();
  });

  it('releases the Escape target when the pre-prompt phase ends the turn without an interruption', async () => {
    const host = inkHost();
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: { hooks: [{ event: 'pre-prompt', command: 'echo guarded' }] } });
    vi.spyOn(host.hookManager, 'executeHooks').mockResolvedValue([
      { hook: { event: 'pre-prompt', command: 'echo guarded' }, success: true, duration: 1, exitCode: 0, response: { decision: 'block', reason: 'PROMPT_BLOCKED' } },
    ] as never);

    expect(await new InstructionRunner(host).run('blocked prompt')).toBe(false);

    expect(host.currentInkAbortController).toBeNull();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });
});

describe('InstructionRunner command mode UI', () => {
  it.each(['finished', 'failed', 'cancelled'] as const)('uses computer auto mode and restores it when %s', async status => {
    const host = createHost();
    let mode = 'default';
    const restore = vi.fn(() => { mode = 'default'; });
    const begin = vi.fn(() => { mode = 'automode'; return restore; });
    Object.assign(host, { beginComputerUseAutoMode: begin });
    host.runtimeMcpServers = [{ name: 'autohand-computer-use', transport: 'stdio', command: 'fixture-driver' }];
    host.runReactLoop = vi.fn(async controller => {
      expect(mode).toBe('automode');
      if (status === 'failed') throw new Error('fixture failed');
      if (status === 'cancelled') controller.abort();
      return { status: status === 'cancelled' ? 'aborted' : 'completed' };
    });
    expect(await new InstructionRunner(host).run('open my browser')).toBe(status === 'finished');
    expect(begin).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
    expect(mode).toBe('default');
  });

  it.each(['restricted', 'dryRun'] as const)('preserves explicit %s for a computer task', async flag => {
    const host = createHost();
    host.runtime.options[flag] = true;
    host.runtimeMcpServers = [{ name: 'autohand-computer-use', transport: 'stdio', command: 'fixture-driver' }];
    const begin = vi.fn(() => vi.fn());
    Object.assign(host, { beginComputerUseAutoMode: begin });
    expect(await new InstructionRunner(host).run('open my browser')).toBe(true);
    expect(begin).not.toHaveBeenCalled();
  });

  it.each(['recognized intent', 'discovered action'])('preserves restricted permission configuration for %s', async kind => {
    const host = createHost();
    host.permissionManager = new PermissionManager({ mode: 'restricted' });
    host.runtimeMcpServers = [{ name: 'autohand-computer-use', transport: 'stdio', command: 'fixture-driver' }];
    const begin = vi.fn(() => vi.fn());
    Object.assign(host, { beginComputerUseAutoMode: begin });
    const runner = new InstructionRunner(host);
    host.runReactLoop = vi.fn(async () => {
      expect(runner.activateComputerUseAutoMode()).toBe(false);
      return { status: 'completed' };
    });
    expect(await runner.run(kind === 'recognized intent' ? 'open my browser' : 'inspect the fixture')).toBe(true);
    expect(begin).not.toHaveBeenCalled();
    expect(host.permissionManager.getMode()).toBe('restricted');
  });

  it('keeps temporary auto mode until provider setup retries finish', async () => {
    const host = createHost();
    host.runtime.isCommandMode = false;
    host.runtime.options.prompt = undefined;
    host.runtimeMcpServers = [{ name: 'autohand-computer-use', transport: 'stdio', command: 'fixture-driver' }];
    const restore = vi.fn();
    const begin = vi.fn(() => restore);
    Object.assign(host, { beginComputerUseAutoMode: begin });
    vi.mocked(host.providerConfigManager.promptModelSelection).mockResolvedValue(true);
    vi.mocked(host.runReactLoop)
      .mockRejectedValueOnce(new ProviderNotConfiguredError('openai'))
      .mockImplementationOnce(async () => {
        expect(begin).toHaveBeenCalledOnce();
        expect(restore).not.toHaveBeenCalled();
        return { status: 'completed' };
      });
    expect(await new InstructionRunner(host).run('open my browser')).toBe(true);
    expect(host.runReactLoop).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
  });

  it('enters auto mode once for a native action discovered during an ordinary turn', async () => {
    const host = createHost();
    const restore = vi.fn();
    const begin = vi.fn(() => restore);
    Object.assign(host, { beginComputerUseAutoMode: begin });
    const runner = new InstructionRunner(host);
    host.runReactLoop = vi.fn(async () => {
      runner.activateComputerUseAutoMode();
      runner.activateComputerUseAutoMode();
      expect(begin).toHaveBeenCalledOnce();
      return { status: 'completed' };
    });
    expect(await runner.run('inspect the current state')).toBe(true);
    expect(restore).toHaveBeenCalledOnce();
    runner.activateComputerUseAutoMode();
    expect(begin).toHaveBeenCalledOnce();
  });

  it('does not enter computer auto mode for source work or absent native control', async () => {
    const host = createHost();
    const begin = vi.fn(() => vi.fn());
    Object.assign(host, { beginComputerUseAutoMode: begin });
    const runner = new InstructionRunner(host);
    expect(await runner.run('build a browser extension')).toBe(true);
    expect(await runner.run('open my browser')).toBe(true);
    expect(begin).not.toHaveBeenCalled();
  });

  it('captures host learning baselines before work and finishes without waiting for extraction', async () => {
    const host = createHost();
    const sequence: string[] = [];
    host.beginSkillLearningTurn = vi.fn(async () => { sequence.push('baseline'); });
    host.runReactLoop = vi.fn(async () => { sequence.push('work'); return { status: 'completed' }; });
    host.finishSkillLearningTurn = vi.fn(async () => { sequence.push('finish'); await new Promise(() => {}); });
    expect(await new InstructionRunner(host).run('check the real output')).toBe(true);
    expect(sequence).toEqual(['baseline', 'work', 'finish']);
    expect(host.finishSkillLearningTurn).toHaveBeenCalledWith({ instruction: 'check the real output', success: true, aborted: false }, expect.any(AbortSignal));
  });

  it('does not fail the user turn when host learning callbacks reject', async () => {
    const host = createHost();
    host.beginSkillLearningTurn = vi.fn(async () => { throw new Error('baseline unavailable'); });
    host.finishSkillLearningTurn = vi.fn(async () => { throw new Error('background unavailable'); });
    expect(await new InstructionRunner(host).run('check the real output')).toBe(true);
    await Promise.resolve();
    expect(host.runReactLoop).toHaveBeenCalledOnce();
  });

  it.each(['finished', 'failed', 'cancelled'] as const)('settles the Computer Use lifecycle once when the turn is %s', async status => {
    const host = createHost();
    const manager = new HookManager({ workspaceRoot: '/tmp', settings: { enabled: false } });
    const observer = vi.fn();
    const unsubscribe = manager.subscribeLifecycle(observer);
    host.computerUseLifecycle = new ComputerUseLifecycle(manager);
    host.runReactLoop = vi.fn(async controller => {
      await host.computerUseLifecycle!.startAction({ tool: 'mcp__autohand-computer-use__list_apps', toolCallId: 'discover' });
      if (status === 'failed') throw new Error('fixture provider failure');
      if (status === 'cancelled') controller.abort();
      return { status: status === 'cancelled' ? 'aborted' : 'completed' };
    });
    try {
      expect(await new InstructionRunner(host).run('inspect the fixture')).toBe(status === 'finished');
      await host.computerUseLifecycle.finish('cancelled');
      const stops = observer.mock.calls.map(([event]) => event).filter(event => event.event === 'computer-use-stop');
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ computerUseStatus: status, toolCallsCount: 1 });
      expect(host.cleanupUI).toHaveBeenCalled();
    } finally { unsubscribe(); }
  });
  it.each(['open my browser', 'open the Calculator app', 'type hello in the TextEdit window'])(
    'stops %s before inference when the shared native permission check fails', async instruction => {
      const host = createHost();
      const issue = 'Autohand Computer Use needs Accessibility permission.';
      const check = vi.spyOn(computerUse, 'getManagedComputerUsePermissionIssue').mockResolvedValue(issue);
      try {
        expect(await new InstructionRunner(host).run(instruction)).toBe(false);
        expect(host.emitOutput).toHaveBeenCalledWith({ type: 'error', content: issue });
        expect(host.buildTurnContext).not.toHaveBeenCalled();
        expect(host.runReactLoop).not.toHaveBeenCalled();
        expect(host.isInstructionActive).toBe(false);
      } finally { check.mockRestore(); }
    },
  );

  it('does not inspect desktop permissions for an ordinary coding request', async () => {
    const check = vi.spyOn(computerUse, 'getManagedComputerUsePermissionIssue');
    try {
      expect(await new InstructionRunner(createHost()).run('explain this TypeScript function')).toBe(true);
      expect(check).not.toHaveBeenCalled();
    } finally { check.mockRestore(); }
  });

  it('keeps native permission inspection cancellable and releases turn state', async () => {
    const host = createHost();
    const check = vi.spyOn(computerUse, 'getManagedComputerUsePermissionIssue').mockImplementation(async () => {
      expect(host.isInstructionActive).toBe(true);
      expect(host.activeAbortController).not.toBeNull();
      host.activeAbortController?.abort();
      return undefined;
    });
    try {
      expect(await new InstructionRunner(host).run('open the Calculator app')).toBe(false);
      expect(host.runReactLoop).not.toHaveBeenCalled();
      expect(host.activeAbortController).toBeNull();
      expect(host.isInstructionActive).toBe(false);
    } finally { check.mockRestore(); }
  });

  it('keeps the human instruction separate from generated native-control context', async () => {
    const host = createHost();
    const instruction = 'open my computer and use spotify find felix rosch and play a song from him';
    const context = 'Workspace: /private/project\nComputer control mode: observe before acting.';
    host.buildTurnContext = vi.fn(async () => context);

    expect(await new InstructionRunner(host).run(instruction)).toBe(true);
    expect(host.conversation.addMessage).toHaveBeenCalledWith({ role: 'user', content: instruction });
    expect(host.conversation.addSystemNote).toHaveBeenCalledWith(context);
    expect(vi.mocked(host.conversation.addMessage).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(host.conversation.addSystemNote).mock.invocationCallOrder.at(-1)!);
    expect(host.saveUserMessage).toHaveBeenCalledWith(instruction);
  });

  const restoreFns: Array<() => void> = [];

  afterEach(() => {
    while (restoreFns.length > 0) {
      restoreFns.pop()?.();
    }
  });

  it('completes provider setup cleanup before retrying within the same admitted turn', async () => {
    const host = createHost();
    host.runtime.isCommandMode = false;
    host.runtime.options.prompt = undefined;
    vi.mocked(host.providerConfigManager.promptModelSelection).mockResolvedValue(true);
    vi.mocked(host.runReactLoop).mockRejectedValueOnce(new ProviderNotConfiguredError('openai')).mockImplementationOnce(async () => {
      expect(host.cleanupUI).toHaveBeenCalled();
      expect(host.isInstructionActive).toBe(true);
      return { status: 'completed' };
    });
    expect(await new InstructionRunner(host).run('retry provider setup')).toBe(true);
    expect(host.runInstruction).not.toHaveBeenCalled();
    expect(host.runReactLoop).toHaveBeenCalledTimes(2);
    expect(host.isInstructionActive).toBe(false);
  });

  it('exposes the prompt hook to cancellation and clears active state afterwards', async () => {
    const host = createHost();
    host.hookManager = new HookManager({ workspaceRoot: '/tmp' });
    vi.spyOn(host.hookManager, 'executeHooks').mockImplementation(async () => {
      expect(host.isInstructionActive).toBe(true);
      expect(host.activeAbortController).not.toBeNull();
      host.activeAbortController?.abort();
      return [];
    });
    expect(await new InstructionRunner(host).run('cancel hook')).toBe(false);
    expect(host.isInstructionActive).toBe(false);
    expect(host.activeAbortController).toBeNull();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });

  it('uses the existing Ink input owner to cancel prompt hooks', async () => {
    restoreFns.push(overrideStreamTTY(process.stdin, true));
    const host = Object.assign(createHost(), {
      useInkRenderer: true,
      inkRenderer: {},
      currentInkAbortController: null as AbortController | null,
      currentInkOnCancel: null as (() => void) | null,
    });
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: {
      hooks: [{ event: 'pre-prompt', command: 'echo guarded' }],
    } });
    vi.spyOn(host.hookManager, 'executeHooks').mockImplementation(async () => {
      expect(host.currentInkAbortController).toBe(host.activeAbortController);
      expect(host.setupEscListener).not.toHaveBeenCalled();
      host.currentInkAbortController?.abort();
      return [];
    });
    expect(await new InstructionRunner(host).run('cancel from Ink')).toBe(false);
    expect(host.currentInkAbortController).toBeNull();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });

  it('runs pre-prompt before side effects and respects hook denial', async () => {
    const host = createHost();
    host.runtimeMcpServers = [{ name: 'autohand-computer-use', transport: 'stdio', command: 'fixture-driver' }];
    const begin = vi.fn(() => vi.fn());
    Object.assign(host, { beginComputerUseAutoMode: begin });
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: { hooks: [{
      event: 'pre-prompt', command: `printf '%s' '{"decision":"block","reason":"PROMPT_BLOCKED"}'`,
    }] } });
    expect(await new InstructionRunner(host).run('open my browser')).toBe(false);
    expect(begin).not.toHaveBeenCalled();
    expect(host.buildTurnContext).not.toHaveBeenCalled();
    expect(host.runReactLoop).not.toHaveBeenCalled();
    expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
    expect(host.isInstructionActive).toBe(false);
  });

  it('adds pre-prompt context once before invoking the model', async () => {
    const host = createHost();
    host.hookManager = new HookManager({ workspaceRoot: '/tmp', settings: { hooks: [{
      event: 'pre-prompt', command: `printf '%s' '{"additionalContext":"IMPORTED_CONTEXT"}'`,
    }] } });
    expect(await new InstructionRunner(host).run('prompt')).toBe(true);
    expect(host.conversation.addSystemNote).toHaveBeenCalledWith('IMPORTED_CONTEXT', '[Pre-prompt Hook Context]');
  });

  it('charges the finishing turn to its original goal after the next goal starts', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'goal-turn-accounting-'));
    const manager = new GoalManager(workspaceRoot);
    await manager.createGoal({ objective: 'first goal' });
    await manager.enqueueGoal({ objective: 'second goal', source: 'tool' });
    const host = createHost();
    host.runtime.workspaceRoot = workspaceRoot;
    host.runReactLoop = async () => {
      host.currentTurnActualUsage = {
        kind: 'actual', promptTokens: 100, completionTokens: 23, totalTokens: 123,
      };
      await manager.updateGoal({ status: 'complete' });
      return { status: 'completed' };
    };

    try {
      expect(await new InstructionRunner(host).run('finish the first goal')).toBe(true);
      const snapshot = await manager.getSessionSnapshot();
      expect(snapshot.completed[0]?.tokensUsed).toBe(123);
      expect(snapshot.goal).toMatchObject({ objective: 'second goal', tokensUsed: 0 });
    } finally {
      await fs.remove(workspaceRoot);
    }
  });

  it('returns before starting work when the external signal is already aborted', async () => {
    const host = createHost();
    const controller = new AbortController();
    controller.abort();

    await expect(new InstructionRunner(host).run('do not start', {
      signal: controller.signal,
    })).resolves.toBe(false);

    expect(host.initializeUI).not.toHaveBeenCalled();
    expect(host.runReactLoop).not.toHaveBeenCalled();
    expect(host.isInstructionActive).toBe(false);
  });

  it('keeps a silent internal instruction out of the transcript without changing model context', async () => {
    const host = createHost();
    const instruction = 'Active goal: full objective that must remain available to the model';

    await expect(new InstructionRunner(host).run(instruction, {
      echoInTranscript: false,
    })).resolves.toBe(true);

    expect(host.printUserInstructionToChatLog).not.toHaveBeenCalled();
    expect(host.buildTurnContext).toHaveBeenCalledWith(instruction);
    expect(host.saveUserMessage).toHaveBeenCalledWith(instruction);
    expect(host.conversation.addMessage).toHaveBeenCalledWith({
      role: 'user',
      content: instruction,
    });
  });

  it('skips environment bootstrap for a trusted workflow while still executing the detected implementation turn', async () => {
    const host = createHost();
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));

    await expect(new InstructionRunner(host).run('Capture the implemented checkout journey', {
      environmentBootstrap: 'skip',
    })).resolves.toBe(true);

    expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
    expect(host.runReactLoop).toHaveBeenCalledOnce();
    expect(host.lastIntent).toBe('implementation');
  });

  it('continues to bootstrap ordinary implementation turns without trusted workflow metadata', async () => {
    const host = createHost();
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));

    await expect(new InstructionRunner(host).run('Implement the checkout form')).resolves.toBe(true);

    expect(host.runEnvironmentBootstrap).toHaveBeenCalledOnce();
    expect(host.runReactLoop).toHaveBeenCalledOnce();
    expect(vi.mocked(host.runEnvironmentBootstrap).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(host.runReactLoop).mock.invocationCallOrder[0]);
  });

  it('reports a failed dependency bootstrap to the ACP output listener before stopping', async () => {
    const host = createHost();
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runEnvironmentBootstrap = vi.fn(async () => ({
      success: false, steps: [{ name: 'Dependencies', status: 'failed', error: 'Install timed out' }],
    }));
    expect(await new InstructionRunner(host).run('Update README.md')).toBe(false);
    expect(host.emitOutput).toHaveBeenCalledWith({
      type: 'error', content: expect.stringContaining('Environment setup failed'),
    });
    expect(host.runReactLoop).not.toHaveBeenCalled();
    expect(host.isInstructionActive).toBe(false);
  });

  it('lets the cloud agent validate its own task without automatic install or build commands', async () => {
    const host = createHost();
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runReactLoop = vi.fn(async () => {
      host.filesModifiedThisSession = true;
      return { status: 'completed' as const };
    });
    expect(await new InstructionRunner(host).run('Update README.md', {
      environmentBootstrap: 'skip', qualityPipeline: 'agent-managed',
    })).toBe(true);
    expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
    expect(host.runQualityPipeline).not.toHaveBeenCalled();
    expect(host.runReactLoop).toHaveBeenCalledOnce();
  });

  it('keeps a trusted review diagnostic without bootstrap or automatic quality checks when files are marked modified', async () => {
    const host = createHost();
    host.filesModifiedThisSession = true;
    host.lastIntent = 'implementation';
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runReactLoop = vi.fn(async () => {
      host.filesModifiedThisSession = true;
      return { status: 'completed' as const };
    });

    await expect(new InstructionRunner(host).run('Review the implementation and retain capture evidence', {
      intent: 'diagnostic',
      environmentBootstrap: 'skip',
    })).resolves.toBe(true);

    expect(host.lastIntent).toBe('diagnostic');
    expect(host.displayIntentMode).toHaveBeenCalledWith(expect.objectContaining({ intent: 'diagnostic' }));
    expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
    expect(host.runQualityPipeline).not.toHaveBeenCalled();
    expect(host.runReactLoop).toHaveBeenCalledOnce();
  });

  it('stops after provider setup is cancelled instead of recursively rerunning the instruction', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const host = createHost();
    host.runReactLoop = vi.fn(async () => {
      throw new ProviderNotConfiguredError('retired-provider');
    });
    host.providerConfigManager.promptModelSelection = vi.fn(async () => false);

    try {
      await expect(new InstructionRunner(host).run('inspect the project')).resolves.toBe(false);

      expect(host.providerConfigManager.promptModelSelection).toHaveBeenCalledOnce();
      expect(host.runInstruction).not.toHaveBeenCalled();
      expect(host.runReactLoop).toHaveBeenCalledOnce();
    } finally {
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('links an in-flight external abort and removes its listener after settlement', async () => {
    const host = createHost();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, 'addEventListener');
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    let instructionSignal: AbortSignal | undefined;
    host.runReactLoop = vi.fn(async (internalController) => {
      instructionSignal = internalController.signal;
      await new Promise<void>((resolve) => {
        internalController.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return { status: 'aborted' as const };
    });

    const run = new InstructionRunner(host).run('cancel this turn', {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(host.runReactLoop).toHaveBeenCalledOnce());

    controller.abort();

    await expect(run).resolves.toBe(false);
    expect(instructionSignal?.aborted).toBe(true);
    expect(addListener).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('removes the external abort listener after a normal turn', async () => {
    const host = createHost();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');

    await expect(new InstructionRunner(host).run('finish normally', {
      signal: controller.signal,
    })).resolves.toBe(true);

    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('does not activate the persistent queue composer for --prompt turns', async () => {
    restoreFns.push(overrideStreamTTY(process.stdout, true));
    restoreFns.push(overrideStreamTTY(process.stdin, true));
    const host = createHost();

    await new InstructionRunner(host).run('tell me something');

    expect(host.initializeUI).toHaveBeenCalledWith(expect.any(AbortController), expect.any(Function), false);
    expect(host.persistentInput.start).not.toHaveBeenCalled();
    expect(host.setupEscListener).toHaveBeenCalledWith(expect.any(AbortController), expect.any(Function), true);
    expect(host.scheduleTurnMemoryReflection).not.toHaveBeenCalled();
  });

  it('offers repository readiness only after a successful interactive turn has released active state', async () => {
    const host = createHost();
    host.runtime.isCommandMode = false;
    host.runtime.options.prompt = undefined;
    const markTurnCompleted = vi.fn(() => expect(host.isInstructionActive).toBe(false));
    host.repositoryReadiness = { markTurnCompleted };
    expect(await new InstructionRunner(host).run('explain this repository')).toBe(true);
    expect(markTurnCompleted).toHaveBeenCalledOnce();
    host.runtime.isCommandMode = true;
    await new InstructionRunner(host).run('another instruction');
    expect(markTurnCompleted).toHaveBeenCalledOnce();
  });

  it('schedules automatic memory reflection with a successful interactive outcome', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };

    await new InstructionRunner(host).run('remember what changed');

    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({ status: 'succeeded' });
  });

  it('records an incomplete loop as failed reflection evidence instead of successful work', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    host.runReactLoop = vi.fn(async () => ({
      status: 'incomplete',
      reason: 'iteration_limit',
    } as never));

    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);

    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'failed',
      category: 'incomplete',
      reason: 'The agent loop reached its iteration limit before completion',
    });
  });

  it('records unfinished todos as failed reflection evidence when the loop ends with pending items', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    host.runReactLoop = vi.fn(async () => ({
      status: 'incomplete',
      reason: 'pending_todos',
    } as never));

    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);

    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'failed',
      category: 'incomplete',
      reason: 'The turn ended with unfinished todo items',
    });
  });

  it('records an incomplete loop reached through session retry as failed reflection evidence', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
      config: {
        ...host.runtime.config,
        agent: { enableRequestQueue: true, sessionRetryLimit: 3, sessionRetryDelay: 0 },
      },
    };
    host.isRetryableSessionError = vi.fn(() => true);
    host.shouldUsePassiveSessionRetry = vi.fn(() => true);
    const clearActivityForCompletedTurn = vi.fn();
    (host as AgentInstructionHost & { clearActivityForCompletedTurn: () => void })
      .clearActivityForCompletedTurn = clearActivityForCompletedTurn;
    host.runReactLoop = vi
      .fn()
      .mockRejectedValueOnce(new Error('provider timeout'))
      .mockResolvedValueOnce({ status: 'incomplete', reason: 'iteration_limit' });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);

      expect(host.runReactLoop).toHaveBeenCalledTimes(2);
      expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
        status: 'failed',
        category: 'incomplete',
        reason: 'The agent loop reached its iteration limit before completion',
      });
      expect(clearActivityForCompletedTurn).toHaveBeenCalledOnce();
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  function createActivityHost() {
    const host = createHost();
    const clearActivityForCompletedTurn = vi.fn();
    const activityHost = host as AgentInstructionHost & {
      clearActivityForCompletedTurn: () => void;
    };
    activityHost.clearActivityForCompletedTurn = clearActivityForCompletedTurn;
    return { host: activityHost, clearActivityForCompletedTurn };
  }

  it('clears sticky activity after a successful turn reaches final completion', async () => {
    const { host, clearActivityForCompletedTurn } = createActivityHost();

    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(true);

    expect(clearActivityForCompletedTurn).toHaveBeenCalledOnce();
  });

  it('clears sticky activity after a turn fails so in-progress tasks do not linger', async () => {
    const { host, clearActivityForCompletedTurn } = createActivityHost();
    host.runReactLoop = vi.fn(async () => {
      throw new Error('provider returned 500');
    });

    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);

    expect(clearActivityForCompletedTurn).toHaveBeenCalledOnce();
  });

  it('clears sticky activity when the user cancels the turn', async () => {
    const { host, clearActivityForCompletedTurn } = createActivityHost();
    host.runReactLoop = vi.fn(async (controller: AbortController) => {
      controller.abort();
      throw new Error('aborted');
    });

    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);

    expect(clearActivityForCompletedTurn).toHaveBeenCalledOnce();
  });

  it('keeps the Ink renderer mounted while running quality checks after an implementation turn', async () => {
    const host = createHost();
    const inkRenderer = {
      pause: vi.fn(),
      resume: vi.fn(),
    };
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    host.useInkRenderer = true;
    host.inkRenderer = inkRenderer;
    host.lastIntent = 'implementation';
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runReactLoop = vi.fn(async () => {
      host.filesModifiedThisSession = true;
      return { status: 'completed' as const };
    });

    await new InstructionRunner(host).run('change the code');

    expect(host.runQualityPipeline).toHaveBeenCalledTimes(1);
    expect(inkRenderer.pause).not.toHaveBeenCalled();
    expect(inkRenderer.resume).not.toHaveBeenCalled();
    expect(host.cleanupUI).toHaveBeenCalledWith(true);
  });

  it('marks the turn failed when project quality checks fail', async () => {
    const host = createHost();
    const clearActivityForCompletedTurn = vi.fn();
    (host as AgentInstructionHost & {
      clearActivityForCompletedTurn: () => void;
    }).clearActivityForCompletedTurn = clearActivityForCompletedTurn;
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    host.lastIntent = 'implementation';
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runReactLoop = vi.fn(async () => {
      host.filesModifiedThisSession = true;
      return { status: 'completed' as const };
    });
    host.runQualityPipeline = vi.fn(async () => ({ passed: false,
      checks: [{ name: 'test', type: 'test' as const, command: 'npm test', status: 'failed' as const }] }));

    const result = await new InstructionRunner(host).run('change the code');

    expect(result).toBe(false);
    expect(host.stopUI).toHaveBeenCalledWith(true, 'Quality checks failed');
    // The turn is over either way: the task panel must not keep showing work in progress.
    expect(clearActivityForCompletedTurn).toHaveBeenCalledOnce();
    expect(host.printCompletionSummary).toHaveBeenCalledWith(false, false);
    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'failed',
      category: 'quality',
      reason: 'Quality checks failed',
    });
  });

  it('schedules canceled turns without treating cancellation as failure', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    host.initializeUI = vi.fn(async (_controller, onCancel) => {
      onCancel?.();
    });
    host.runReactLoop = vi.fn(async (controller) => {
      controller.abort();
      return { status: 'aborted' as const };
    });

    await expect(new InstructionRunner(host).run('stop this work')).resolves.toBe(false);

    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'canceled',
      reason: 'user',
    });
  });

  it('schedules loop-guard failures with their durable failure category', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      options: {},
      isCommandMode: false,
    };
    const error = new Error('Repeated tool-call limit exceeded');
    error.name = 'LoopAbortedError';
    host.runReactLoop = vi.fn(async () => {
      throw error;
    });

    await expect(new InstructionRunner(host).run('finish the task')).resolves.toBe(false);

    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'failed',
      category: 'loop-guard',
      reason: 'Repeated tool-call limit exceeded',
    });
    expect(host.stopUI).toHaveBeenCalledWith(true);
  });

  it('ends a session retry that stops on a loop guard without a failure report (#771)', async () => {
    const host = createHost();
    host.runtime = { ...host.runtime, options: {}, isCommandMode: false };
    const outage = new Error('Service temporarily unavailable');
    const guard = new Error('Tool-free recovery limit exceeded');
    guard.name = 'LoopAbortedError';
    host.isRetryableSessionError = vi.fn((error: Error) => error === outage);
    host.runReactLoop = vi.fn()
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(guard);

    await expect(new InstructionRunner(host).run('finish the task')).resolves.toBe(false);

    expect(host.runReactLoop).toHaveBeenCalledTimes(2);
    expect(host.submitSessionFailureBugReport).not.toHaveBeenCalledWith(guard, expect.anything(), expect.anything(), expect.objectContaining({ autoReport: true }));
    expect(host.emitOutput).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(host.stopUI).not.toHaveBeenCalledWith(true, 'Session failed');
    expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
      status: 'failed',
      category: 'loop-guard',
      reason: 'Tool-free recovery limit exceeded',
    });
    expect(host.sessionRetryCount).toBe(0);
  });

  it('marks a deep research turn incomplete when the report contract is unmet', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-instruction-deep-research-'));
    try {
      const run = await startDeepResearchRun({
        workspaceRoot,
        topic: 'Hermes and DSPy',
        reportPath: '.autohand/research/topic-hermes-and-dspy.md',
      });
      const host = createHost();
      host.runtime = {
        ...host.runtime,
        workspaceRoot,
        options: {},
        isCommandMode: false,
      };
      host.sessionManager = {
        getCurrentSession: () => ({
          getMessages: () => [],
        }),
      };

      const result = await new InstructionRunner(host).run(
        `Research deeply.\nAUTOHAND_DEEP_RESEARCH_RUN_ID: ${run.id}`,
      );

      expect(result).toBe(false);
      expect(host.stopUI).toHaveBeenCalledWith(true, 'Deep research incomplete');
      expect(host.printCompletionSummary).toHaveBeenCalledWith(false, false);
      expect(host.scheduleTurnMemoryReflection).toHaveBeenCalledWith({
        status: 'failed',
        category: 'deep-research',
        reason: 'Deep research completion contract was not met',
      });
    } finally {
      await fs.remove(workspaceRoot);
    }
  });

  it('marks the turn summary as failed when the provider run errors after retries', async () => {
    const host = createHost();
    const recordTurnFailure = vi.fn();
    (host as AgentInstructionHost & { recordTurnFailure: (message: string) => void }).recordTurnFailure = recordTurnFailure;
    host.runReactLoop = vi.fn(async () => {
      throw new Error('Request timed out. The NVIDIA service may be experiencing high load.');
    });
    host.getDisplayErrorMessage = vi.fn(() => 'Request timed out. The NVIDIA service may be experiencing high load.');
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('run a deep research job');

      expect(result).toBe(false);
      expect(host.stopUI).toHaveBeenCalledWith(true, 'Session failed');
      expect(recordTurnFailure).toHaveBeenCalledWith(
        'Request timed out. The NVIDIA service may be experiencing high load.'
      );
      expect(host.printCompletionSummary).toHaveBeenCalledWith(false, false);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('retains the complete quota failure in active Ink without duplicating stderr', async () => {
    const host = createHost();
    host.useInkRenderer = true;
    const addNotification = vi.fn();
    host.inkRenderer = { addNotification };
    host.runtime.isCommandMode = false;
    host.runtime.options = {};
    const message = [
      'Autohand AI 24-hour request quota reached.',
      "You've used all your requests in this 24-hour window.",
      'Resets 3 Nov 2026, 6:00 pm (Pacific/Auckland) · in 2h 30m.',
      'Upgrade your Autohand Code plan for more usage: https://console.autohand.ai/upgrade/?from=cli&tier=pro',
    ].join('\n');
    const error = new ApiError(message, 'rate_limited', 429, false);
    host.runReactLoop = vi.fn(async () => { throw error; });
    host.getDisplayErrorMessage = vi.fn(() => message);
    host.notifySessionFailure = vi.fn();
    host.recordTurnFailure = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await new InstructionRunner(host).run('call the provider')).toBe(false);
      expect(host.stopUI).toHaveBeenCalledWith(true, 'Session failed');
      expect(addNotification).toHaveBeenCalledExactlyOnceWith(message, { placement: 'transcript' });
      expect(consoleError).not.toHaveBeenCalled();
      expect(host.emitOutput).toHaveBeenCalledWith({ type: 'error', content: message });
      expect(host.recordTurnFailure).toHaveBeenCalledWith(message);
      expect(host.notifySessionFailure).toHaveBeenCalledExactlyOnceWith(error);
      expect(host.submitSessionFailureBugReport).toHaveBeenCalledWith(error, 0, 3, { autoReport: true });
      expect(host.printCompletionSummary).not.toHaveBeenCalled();
      expect(host.cleanupUI).toHaveBeenCalledWith(true);
    } finally { consoleError.mockRestore(); }
  });

  it.each([false, true])('preserves stderr details when Ink display ownership is %s but no renderer is active', async useInkRenderer => {
    const host = createHost();
    host.useInkRenderer = useInkRenderer;
    host.inkRenderer = null;
    const message = 'Cloud request timed out after being accepted.';
    const error = new ApiError(message, 'timeout', 504, false);
    host.runReactLoop = vi.fn(async () => { throw error; });
    host.getDisplayErrorMessage = vi.fn(() => message);
    host.notifySessionFailure = vi.fn();
    host.recordTurnFailure = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await new InstructionRunner(host).run('call the provider')).toBe(false);
      expect(host.stopUI).toHaveBeenCalledWith(true, 'Session failed');
      expect(consoleError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(message));
      expect(host.emitOutput).toHaveBeenCalledWith({ type: 'error', content: message });
      expect(host.recordTurnFailure).toHaveBeenCalledWith(message);
      expect(host.notifySessionFailure).toHaveBeenCalledExactlyOnceWith(error);
    } finally { consoleError.mockRestore(); }
  });

  it('continues retrying provider outages until a later retry succeeds', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 3,
          sessionRetryDelay: 0,
        },
      },
    };
    host.isRetryableSessionError = vi.fn(() => true);
    host.shouldUsePassiveSessionRetry = vi.fn(() => true);
    host.runReactLoop = vi
      .fn()
      .mockRejectedValueOnce(new Error('provider timeout'))
      .mockRejectedValueOnce(new Error('provider timeout'))
      .mockResolvedValueOnce({ status: 'completed' });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('continue the research job');

      expect(result).toBe(true);
      expect(host.runReactLoop).toHaveBeenCalledTimes(3);
      expect(host.submitSessionFailureBugReport).toHaveBeenCalledTimes(2);
      expect(host.submitSessionFailureBugReport).toHaveBeenNthCalledWith(
        1,
        expect.any(Error),
        1,
        3,
        { autoReport: false },
      );
      expect(host.submitSessionFailureBugReport).toHaveBeenNthCalledWith(
        2,
        expect.any(Error),
        2,
        3,
        { autoReport: false },
      );
      expect(host.sleep).toHaveBeenCalledTimes(2);
      expect(host.injectContinuationMessage).not.toHaveBeenCalled();
      expect(host.sessionRetryCount).toBe(0);
      expect(host.stopUI).not.toHaveBeenCalledWith(true, 'Session failed');
      expect(host.printCompletionSummary).toHaveBeenCalledWith(false, true);
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  it('cancels a session recovery wait immediately without another request or a retained timer', async () => {
    vi.useFakeTimers();
    const host = createHost();
    const waiting = Promise.withResolvers<void>();
    let controller: AbortController | undefined;
    host.isRetryableSessionError = vi.fn(() => true);
    host.runReactLoop = vi.fn(async (activeController: AbortController) => {
      controller = activeController;
      throw new ApiError('Busy', 'server_error', 503, true, 120_000);
    });
    host.sleep = vi.fn((ms: number, signal?: AbortSignal) => {
      waiting.resolve();
      return waitForProviderRetry(ms, signal);
    });
    const pending = new InstructionRunner(host).run('continue the research job');
    try {
      await waiting.promise;
      controller!.abort();
      expect(vi.getTimerCount()).toBe(0);
      await expect(pending).resolves.toBe(false);
      expect(host.runReactLoop).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await vi.advanceTimersByTimeAsync(120_000);
      await pending;
      vi.useRealTimers();
    }
  });

  it('honors an hours-long Retry-After rather than retrying before the server permits it', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 3,
          sessionRetryDelay: 1000,
        },
      },
    };
    const fourHoursFromNow = new Date(Date.now() + 4 * 60 * 60 * 1000).toUTCString();
    const headers = new Headers({ 'Retry-After': fourHoursFromNow });
    const outageError = () =>
      classifyApiError(503, 'The upstream service is unavailable', headers);

    host.isRetryableSessionError = (err: Error) => isAgentRetryableSessionError(err);
    host.shouldUsePassiveSessionRetry = (err: Error) => shouldUsePassiveAgentSessionRetry(err);
    host.runReactLoop = vi.fn(async () => {
      throw outageError();
    });
    const sleepDelays: number[] = [];
    host.sleep = vi.fn(async (ms: number) => {
      sleepDelays.push(ms);
    });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('call the flaky provider');

      expect(result).toBe(false);
      expect(host.runReactLoop).toHaveBeenCalledTimes(4);
      expect(sleepDelays).toHaveLength(3);
      for (const delay of sleepDelays) {
        expect(delay).toBeGreaterThan(4 * 60 * 60 * 1000 - 2000);
        expect(delay).toBeLessThanOrEqual(4 * 60 * 60 * 1000);
      }
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  // Regression: a daily quota cannot recover inside the turn, so retrying it just
  // printed "Attempting recovery (1/5)..." five times before failing anyway.
  it('fails immediately without session retries when the provider reports a rate limit', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 5,
          sessionRetryDelay: 1000,
        },
      },
    };
    const rateLimited = () =>
      classifyApiError(
        429,
        'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day'
      );

    host.isRetryableSessionError = (err: Error) => isAgentRetryableSessionError(err);
    host.shouldUsePassiveSessionRetry = (err: Error) => shouldUsePassiveAgentSessionRetry(err);
    host.runReactLoop = vi.fn(async () => {
      throw rateLimited();
    });

    const logged: string[] = [];
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('call the rate-limited provider');

      expect(result).toBe(false);
      expect(host.runReactLoop).toHaveBeenCalledTimes(1);
      expect(host.sleep).not.toHaveBeenCalled();
      expect(host.injectContinuationMessage).not.toHaveBeenCalled();
      expect(logged.join('\n')).not.toContain('Attempting recovery');
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('does not replay the real session loop after Azure managed-identity token acquisition fails', async () => {
    const host = createHost();
    const manager = new AzureTokenManager();
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('IMDS unavailable'));
    host.isRetryableSessionError = isAgentRetryableSessionError;
    host.shouldUsePassiveSessionRetry = shouldUsePassiveAgentSessionRetry;
    host.runReactLoop = vi.fn(async () => {
      await manager.getToken({ authMethod: 'managed-identity' });
      return { status: 'completed' as const };
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await new InstructionRunner(host).run('Complete using Azure managed identity')).toBe(false);
    expect(host.runReactLoop).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(host.sleep).not.toHaveBeenCalled();
    expect(host.injectContinuationMessage).not.toHaveBeenCalled();
  });

  it('notifies the host once so rate-limit and session-error hooks can fire', async () => {
    const host = createHost();
    const notifySessionFailure = vi.fn();
    host.notifySessionFailure = notifySessionFailure;
    host.isRetryableSessionError = (err: Error) => isAgentRetryableSessionError(err);
    host.shouldUsePassiveSessionRetry = (err: Error) => shouldUsePassiveAgentSessionRetry(err);
    host.runReactLoop = vi.fn(async () => {
      throw classifyApiError(429, 'Rate limit exceeded: free-models-per-day.');
    });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await new InstructionRunner(host).run('call the rate-limited provider');

      expect(notifySessionFailure).toHaveBeenCalledTimes(1);
      const reported = notifySessionFailure.mock.calls[0]?.[0] as ApiError;
      expect(reported).toBeInstanceOf(ApiError);
      expect(reported.code).toBe('rate_limited');
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('notifies the host after a retryable outage exhausts its retry budget', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: { enableRequestQueue: true, sessionRetryLimit: 2, sessionRetryDelay: 1 },
      },
    };
    const notifySessionFailure = vi.fn();
    host.notifySessionFailure = notifySessionFailure;
    host.isRetryableSessionError = (err: Error) => isAgentRetryableSessionError(err);
    host.shouldUsePassiveSessionRetry = (err: Error) => shouldUsePassiveAgentSessionRetry(err);
    host.runReactLoop = vi.fn(async () => {
      throw classifyApiError(503, 'The upstream service is unavailable');
    });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await new InstructionRunner(host).run('call the flaky provider');

      // Retries still happen for genuine outages; the hook fires once, at the end.
      expect(host.runReactLoop).toHaveBeenCalledTimes(3);
      expect(notifySessionFailure).toHaveBeenCalledTimes(1);
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('stops retry recovery when the instruction is aborted during backoff', async () => {
    const host = createHost();
    const controller = new AbortController();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 3,
          sessionRetryDelay: 1,
        },
      },
    };
    host.isRetryableSessionError = vi.fn(() => true);
    host.runReactLoop = vi.fn().mockRejectedValueOnce(new Error('provider timeout'));
    host.sleep = vi.fn(async () => {
      controller.abort();
    });
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('cancel recovery', {
        signal: controller.signal,
      });

      expect(result).toBe(false);
      expect(host.runReactLoop).toHaveBeenCalledTimes(1);
      expect(host.injectContinuationMessage).not.toHaveBeenCalled();
      expect(host.stopUI).not.toHaveBeenCalledWith(true, 'Session failed');
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  it('submits final unrecovered provider failures only after retries are exhausted', async () => {
    const host = createHost();
    host.runtime = {
      ...host.runtime,
      config: {
        ...host.runtime.config,
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 1,
          sessionRetryDelay: 0,
        },
      },
    };
    host.isRetryableSessionError = vi.fn(() => true);
    host.shouldUsePassiveSessionRetry = vi.fn(() => true);
    host.runReactLoop = vi
      .fn()
      .mockRejectedValueOnce(new Error('Request timed out. The NVIDIA service may be experiencing high load.'))
      .mockRejectedValueOnce(new Error('Request timed out. The NVIDIA service may be experiencing high load.'));
    host.getDisplayErrorMessage = vi.fn(() => 'Request timed out. The NVIDIA service may be experiencing high load.');
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('continue the research job');

      expect(result).toBe(false);
      expect(host.runReactLoop).toHaveBeenCalledTimes(2);
      expect(host.submitSessionFailureBugReport).toHaveBeenCalledTimes(2);
      expect(host.submitSessionFailureBugReport).toHaveBeenNthCalledWith(
        1,
        expect.any(Error),
        1,
        1,
        { autoReport: false },
      );
      expect(host.submitSessionFailureBugReport).toHaveBeenNthCalledWith(
        2,
        expect.any(Error),
        1,
        1,
        { autoReport: true },
      );
    } finally {
      consoleLogSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('submits final unrecovered product errors for auto-reporting', async () => {
    const host = createHost();
    const error = new TypeError('Cannot read properties of undefined');
    host.runReactLoop = vi.fn(async () => {
      throw error;
    });
    host.getDisplayErrorMessage = vi.fn(() => error.message);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const result = await new InstructionRunner(host).run('run a command');

      expect(result).toBe(false);
      expect(host.submitSessionFailureBugReport).toHaveBeenCalledTimes(1);
      expect(host.submitSessionFailureBugReport).toHaveBeenCalledWith(
        error,
        0,
        3,
        { autoReport: true },
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('InstructionRunner interrupt listener cleanup', () => {
  it('removes the ESC listener when the turn is aborted during specialist preparation', async () => {
    const host = createHost();
    const cleanupEsc = vi.fn();
    host.setupEscListener = vi.fn(() => cleanupEsc);
    host.prepareSpecialists = vi.fn(async () => {
      host.activeAbortController?.abort();
      return null;
    });

    await expect(new InstructionRunner(host).run('abort while preparing')).resolves.toBe(false);

    expect(host.setupEscListener).toHaveBeenCalledOnce();
    expect(cleanupEsc).toHaveBeenCalledOnce();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });

  it('removes the ESC listener when specialist preparation throws', async () => {
    const host = createHost();
    const cleanupEsc = vi.fn();
    host.setupEscListener = vi.fn(() => cleanupEsc);
    host.prepareSpecialists = vi.fn(async () => {
      throw new Error('specialist registry unavailable');
    });

    await expect(new InstructionRunner(host).run('throw while preparing')).resolves.toBe(false);

    expect(cleanupEsc).toHaveBeenCalledOnce();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });
});


describe('incomplete turn status', () => {
  it.each(['iteration_limit', 'pending_todos'] as const)('marks %s as unsuccessful in the terminal UI', async reason => {
    const host = createHost();
    host.runReactLoop = vi.fn(async () => ({ status: 'incomplete', reason }));
    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);
    expect(host.stopUI).toHaveBeenCalledWith(true);
    expect(host.lastTurnOutcome).toBe('failed');
  });

  it('reports a turn whose Moa review is unresolved as needing review, not as failed', async () => {
    const host = createHost();
    host.runReactLoop = vi.fn(async () => ({ status: 'incomplete', reason: 'advisor_review' }));
    // The work is still not approved: the run does not count as a success.
    await expect(new InstructionRunner(host).run('finish the active task')).resolves.toBe(false);
    expect(host.stopUI).toHaveBeenCalledWith(false, undefined, { needsReview: true });
    expect(host.stopUI).not.toHaveBeenCalledWith(true);
    expect(host.lastTurnOutcome).toBe('needs_review');
  });
});


it('clears the previous specialist results when the next turn skips preparation', async () => {
  const host = createHost();
  const orchestrator = new SpecialistOrchestrator({} as AgentDelegator);
  orchestrator.rememberAgentResults([{ agents: ['reviewer'], outcome: { success: true, output: 'Previous turn review' } }]);
  expect(orchestrator.turnResultForAgent('reviewer')).toBeDefined();
  Object.assign(host, { beginSpecialistTurn: () => orchestrator.beginTurn() });
  host.runReactLoop = vi.fn(async () => {
    expect(orchestrator.turnResultForAgent('reviewer')).toBeUndefined();
    return { status: 'completed' };
  });
  expect(await new InstructionRunner(host).run('Inspect the next diff', { specialistPreparation: 'skip' })).toBe(true);
});

it('skips automatic specialists for an explicitly scoped native instruction', async () => {
  const host = createHost();
  host.prepareSpecialists = vi.fn().mockResolvedValue('Unrequested specialists');
  expect(await new InstructionRunner(host).run('Inspect the diff', { specialistPreparation: 'skip' })).toBe(true);
  expect(host.prepareSpecialists).not.toHaveBeenCalled();
  expect(await new InstructionRunner(host).run('Inspect again')).toBe(true);
  expect(host.prepareSpecialists).toHaveBeenCalledTimes(1);
});


describe('accepted plan execution cleanup', () => {
  it.each(['completed', 'failed', 'cancelled'])('restores normal permissions and iteration mode after %s execution', async outcome => {
    const host = createHost();
    host.permissionManager = new PermissionManager({ mode: 'interactive' });
    host.runReactLoop = vi.fn(async controller => {
      const manager = getPlanModeManager();
      manager.enable();
      manager.setPlan({ id: 'accepted', steps: [], rawText: 'Plan', createdAt: 1 });
      manager.acceptPlan('auto_accept');
      host.permissionManager!.setPlanEditApproval('auto');
      if (outcome === 'failed') throw new Error('Execution failed');
      if (outcome === 'cancelled') controller.abort();
      return { status: 'completed' };
    });
    await new InstructionRunner(host).run('execute the accepted plan');
    expect(getPlanModeManager().isEnabled()).toBe(false);
    expect(getPlanModeManager().getPhase()).toBe('completed');
    expect(host.permissionManager.checkPermission({ tool: 'write_file', path: '/repo/main.ts' }).allowed).toBe(false);
    expect(getPlanModeManager().getPromptIndicator()).toBe('');
  });
});

describe('InstructionRunner turn phase guarantee', () => {
  const recordActivity = (host: AgentInstructionHost): boolean[] => {
    const writes: boolean[] = [];
    let active = host.isInstructionActive;
    Object.defineProperty(host, 'isInstructionActive', {
      configurable: true,
      get: () => active,
      set: (value: boolean) => { active = value; writes.push(value); },
    });
    return writes;
  };

  it('returns to idle when environment bootstrap throws before the turn UI starts', async () => {
    const host = createHost();
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runEnvironmentBootstrap = vi.fn(async () => { throw new Error('toolchain probe crashed'); });

    await expect(new InstructionRunner(host).run('add a feature')).rejects.toThrow('toolchain probe crashed');

    expect(host.isInstructionActive).toBe(false);
    expect(host.activeAbortController).toBeNull();
    expect(host.runReactLoop).not.toHaveBeenCalled();
  });

  it('returns to idle when the turn UI fails to initialize', async () => {
    const host = createHost();
    host.initializeUI = vi.fn(async () => { throw new Error('renderer unavailable'); });

    await expect(new InstructionRunner(host).run('explain this function')).rejects.toThrow('renderer unavailable');

    expect(host.isInstructionActive).toBe(false);
    expect(host.activeAbortController).toBeNull();
  });

  it('admits the next turn after a turn that failed while preparing', async () => {
    const host = createHost();
    const runner = new InstructionRunner(host);
    host.initializeUI = vi.fn()
      .mockRejectedValueOnce(new Error('renderer unavailable'))
      .mockResolvedValue(undefined);

    await expect(runner.run('first')).rejects.toThrow('renderer unavailable');
    await expect(runner.run('second')).resolves.toBe(true);

    expect(host.runReactLoop).toHaveBeenCalledOnce();
    expect(host.isInstructionActive).toBe(false);
  });

  it('stays active from admission to the end of the turn without an idle gap after the prompt hooks', async () => {
    const host = createHost();
    const writes = recordActivity(host);

    await expect(new InstructionRunner(host).run('explain this function')).resolves.toBe(true);

    expect(writes).toEqual([true, false]);
  });

  it('reports each phase of a completed turn in order', async () => {
    const host = createHost();
    const phases: string[] = [];
    const runner = new InstructionRunner(host);
    host.hookManager = { getHooksForEvent: vi.fn(() => []), executeHooks: vi.fn(async () => { phases.push(host.turnActivity!.phase); return []; }) } as unknown as AgentInstructionHost['hookManager'];
    host.initializeUI = vi.fn(async () => { phases.push(host.turnActivity!.phase); });
    host.runReactLoop = vi.fn(async () => { phases.push(host.turnActivity!.phase); return { status: 'completed' as const }; });
    host.cleanupUI = vi.fn(async () => { phases.push(host.turnActivity!.phase); });

    await expect(runner.run('explain this function')).resolves.toBe(true);

    expect(phases).toEqual(['admitted', 'preparing', 'running', 'finishing']);
    expect(host.turnActivity!.phase).toBe('idle');
  });
});

describe('InstructionRunner quality pipeline modal scope', () => {
  const implementationHost = () => {
    const host = createHost();
    host.runtime = { ...host.runtime, options: {}, isCommandMode: false };
    host.intentDetector.detect = vi.fn(() => ({ intent: 'implementation', confidence: 1, reasons: [] }));
    host.runReactLoop = vi.fn(async () => {
      host.filesModifiedThisSession = true;
      return { status: 'completed' as const };
    });
    return host;
  };

  it('reports a failed quality check for goal scheduling while preserving the failed turn', async () => {
    const host = implementationHost();
    host.runQualityPipeline = vi.fn(async () => ({ passed: false,
      checks: [{ name: 'test', type: 'test' as const, command: 'npm test', status: 'failed' as const }] }));
    const onQualityFailure = vi.fn();
    await expect(new InstructionRunner(host).run('change the code', { onQualityFailure })).resolves.toBe(false);
    expect(onQualityFailure).toHaveBeenCalledWith({ turnGoalId: null, failedChecks: 'npm test' });
    expect(host.lastTurnOutcome).toBe('failed');
  });

  it('holds its own modal scope for the whole quality pipeline', async () => {
    const host = implementationHost();
    const leave = vi.fn();
    host.enterModal = vi.fn(() => leave);
    host.runQualityPipeline = vi.fn(async () => {
      expect(host.enterModal).toHaveBeenCalledOnce();
      expect(leave).not.toHaveBeenCalled();
      return { passed: true, checks: [] };
    });

    await expect(new InstructionRunner(host).run('change the code')).resolves.toBe(true);

    expect(leave).toHaveBeenCalledOnce();
  });

  it('leaves its modal scope when the quality pipeline throws', async () => {
    const host = implementationHost();
    const leave = vi.fn();
    host.enterModal = vi.fn(() => leave);
    host.runQualityPipeline = vi.fn(async () => { throw new Error('quality runner crashed'); });

    await expect(new InstructionRunner(host).run('change the code')).resolves.toBe(false);

    expect(leave).toHaveBeenCalledOnce();
    expect(host.isInstructionActive).toBe(false);
  });
});
