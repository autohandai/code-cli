/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import * as snapshots from '../../../src/actions/gitSessionSnapshot.js';
import { IntentDetector } from '../../../src/core/IntentDetector.js';
import { InstructionRunner, type AgentInstructionHost } from '../../../src/core/agent/InstructionRunner.js';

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
  it('can interrupt a coding turn while waiting for the baseline without starting tools', async () => {
    const host = createHost();
    const controller = new AbortController();
    let release!: (ready: boolean) => void;
    const gate = new Promise<boolean>(resolve => { release = resolve; });
    const capture = vi.spyOn(snapshots, 'prepareSessionGitSnapshot').mockReturnValueOnce(gate);
    try {
      const turn = new InstructionRunner(host).run('inspect package.json', { signal: controller.signal });
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
      expect(host.isInstructionActive).toBe(true);
      controller.abort();
      expect(await turn).toBe(false);
      expect(host.lastTurnOutcome).toBe('interrupted');
      expect(host.isInstructionActive).toBe(false);
      expect(host.activeAbortController).toBeNull();
      expect(host.buildTurnContext).not.toHaveBeenCalled();
      expect(host.runReactLoop).not.toHaveBeenCalled();
    } finally {
      release(true);
      capture.mockRestore();
    }
  });

  it('waits for a pending greeting baseline before the next task can change the environment', async () => {
    const host = createHost();
    let release!: (ready: boolean) => void;
    const gate = new Promise<boolean>(resolve => { release = resolve; });
    const pending = vi.spyOn(snapshots, 'pendingSessionGitSnapshot').mockReturnValueOnce(gate);
    try {
      const turn = new InstructionRunner(host).run('edit package.json', { intent: 'implementation' });
      await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce());
      expect(host.runEnvironmentBootstrap).not.toHaveBeenCalled();
      release(true);
      expect(await turn).toBe(true);
      expect(host.runEnvironmentBootstrap).toHaveBeenCalledOnce();
      expect(host.runReactLoop).toHaveBeenCalledOnce();
    } finally {
      release(true);
      pending.mockRestore();
    }
  });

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
});
