import { isSimpleChatInstruction } from '../../src/core/agent/simpleChat.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import { InkRenderer } from '../../src/ui/ink/InkRenderer.js';
import { initializeAgentUIManager } from '../../src/core/agent/AgentUIRuntime.js';
import type { InkUIManagerOptions } from '../../src/ui/InkUIManager.js';
import { ThemeProvider } from '../../src/ui/theme/ThemeContext.js';
import { StatusLine } from '../../src/ui/ink/StatusLine.js';
import { stripVTControlCharacters } from 'node:util';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { AutohandAgent } from '../../src/core/agent.js';
import { pendingSessionGitSnapshot, resetSessionGitSnapshot } from '../../src/actions/gitSessionSnapshot.js';
import { getPlanModeManager } from '../../src/commands/plan.js';
import { ApiError } from '../../src/providers/errors.js';
import { buildToolLoopCallSignature } from '../../src/core/agent/ToolLoopSignature.js';
import { setNodePtyLoaderForTests } from '../../src/ui/shellCommand.js';
import type { AgentRuntime, LLMProvider } from '../../src/types.js';
import type { FileActionManager } from '../../src/actions/filesystem.js';
import type { InteractionMode } from '../../src/core/agent/InteractionModeController.js';

async function waitForAssertion(assertion: () => void, attempts = 20): Promise<void> {
  let lastError: unknown;

  for (let index = 0; index < attempts; index++) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function disposeTestSessionSnapshot(runtime: AgentRuntime): Promise<void> {
  const pending = pendingSessionGitSnapshot(runtime);
  resetSessionGitSnapshot(runtime);
  await pending;
}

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

function createInteractionModeAgent(options: AgentRuntime['options'] = {}): {
  agent: AutohandAgent;
  runtime: AgentRuntime;
} {
  const runtime = {
    config: {
      provider: 'openrouter',
      openrouter: { model: 'test-model' },
      permissions: { mode: 'interactive' },
      ui: { useInkRenderer: false },
    },
    workspaceRoot: '/test/workspace',
    options,
  } as AgentRuntime;
  const llm = {
    generate: vi.fn(),
    generateStream: vi.fn(),
    getModel: vi.fn().mockReturnValue('test-model'),
  } as unknown as LLMProvider;
  const files = {
    root: '/test/workspace',
    setTurnProvider: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
  } as unknown as FileActionManager;

  return {
    agent: new AutohandAgent(llm, files, runtime),
    runtime,
  };
}

describe('agent startup and active input UI', () => {
  // Agents built here refresh remote feature flags. A live response landing during a
  // fake-timer test schedules undici timers on the fake clock, so no test reaches the network.
  const network = vi.fn(async () => { throw new Error('Network is disabled in agent startup UI tests'); });
  beforeEach(() => { network.mockClear(); vi.stubGlobal('fetch', network); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps agent construction off the network', async () => {
    createInteractionModeAgent();
    await vi.waitFor(() => expect(network).toHaveBeenCalled());
    expect(network.mock.calls.map(([url]) => String(url))).toEqual([expect.stringContaining('/v1/feature-flags/evaluate')]);
  });

  it.each(['allow:read_file', 'deny:run_command'])(
    'preserves granular startup YOLO policy %s instead of broadening it to allow all',
    (yoloPattern) => {
      const { runtime } = createInteractionModeAgent({ yolo: yoloPattern });

      expect(runtime.options.yolo).toBe(yoloPattern);
    }
  );

  it.each([
    {
      name: 'restricted',
      options: { restricted: true },
      expected: { restricted: true, dryRun: false },
    },
    {
      name: 'dry-run',
      options: { dryRun: true },
      expected: { restricted: false, dryRun: true },
    },
  ])('preserves the $name safety baseline for granular startup YOLO', ({ options, expected }) => {
    const yoloPattern = 'allow:read_file';
    const { agent, runtime } = createInteractionModeAgent({
      ...options,
      yolo: yoloPattern,
    });
    const internals = agent as unknown as {
      getInteractionMode(): InteractionMode;
      permissionManager: { getMode(): string };
    };

    expect(internals.getInteractionMode()).toBe('yolo');
    expect(runtime.options.yolo).toBe(yoloPattern);
    expect(runtime.options.yes).toBe(false);
    expect(runtime.options.unrestricted).toBe(false);
    expect(runtime.options.restricted).toBe(expected.restricted);
    expect(runtime.options.dryRun).toBe(expected.dryRun);
    expect(internals.permissionManager.getMode()).toBe('restricted');
  });

  it('does not broaden granular startup YOLO to tools outside its allow policy', async () => {
    const { agent, runtime } = createInteractionModeAgent({
      yolo: 'allow:read_file',
    });
    const confirmationCallback = vi.fn().mockResolvedValue(false);
    agent.setConfirmationCallback(confirmationCallback);

    const decision = await (agent as unknown as {
      confirmDangerousAction(
        message: string,
        context: { tool: string; command: string }
      ): Promise<{ decision: string }>;
    }).confirmDangerousAction('Run command?', {
      tool: 'run_command',
      command: 'bun test',
    });

    expect(runtime.options.yes).toBe(false);
    expect(runtime.options.unrestricted).toBe(false);
    expect(decision).toEqual({ decision: 'deny_once' });
    expect(confirmationCallback).toHaveBeenCalledOnce();
  });

  it('gives interactive automode precedence over a conflicting startup YOLO flag', () => {
    const { agent, runtime } = createInteractionModeAgent({
      interactiveAutoMode: true,
      yolo: 'allow:read_file',
    });
    const internals = agent as unknown as {
      getInteractionMode(): InteractionMode;
      interactiveAutomodeEnabled: boolean;
    };

    expect(internals.getInteractionMode()).toBe('automode');
    expect(internals.interactiveAutomodeEnabled).toBe(true);
    expect(runtime.options.yolo).toBeUndefined();
  });

  it('cycles the real agent through mutually-exclusive modes and restores default approvals', () => {
    const planModeManager = getPlanModeManager();
    planModeManager.disable();
    const { agent, runtime } = createInteractionModeAgent();
    const internals = agent as unknown as {
      cycleInteractionMode(): InteractionMode;
      interactiveAutomodeEnabled: boolean;
      permissionManager: { getMode(): string };
    };

    try {
      expect(internals.cycleInteractionMode()).toBe('plan');
      expect(planModeManager.isEnabled()).toBe(true);
      expect(runtime.options.yolo).toBeUndefined();
      expect(internals.interactiveAutomodeEnabled).toBe(false);
      expect(internals.permissionManager.getMode()).toBe('interactive');

      expect(internals.cycleInteractionMode()).toBe('automode');
      expect(planModeManager.isEnabled()).toBe(false);
      expect(runtime.options.yolo).toBeUndefined();
      expect(internals.interactiveAutomodeEnabled).toBe(true);
      expect(internals.permissionManager.getMode()).toBe('unrestricted');

      expect(internals.cycleInteractionMode()).toBe('yolo');
      expect(planModeManager.isEnabled()).toBe(false);
      expect(runtime.options.yolo).toBe('allow:*');
      expect(internals.interactiveAutomodeEnabled).toBe(false);
      expect(internals.permissionManager.getMode()).toBe('unrestricted');

      expect(internals.cycleInteractionMode()).toBe('default');
      expect(planModeManager.isEnabled()).toBe(false);
      expect(runtime.options.yolo).toBeUndefined();
      expect(internals.interactiveAutomodeEnabled).toBe(false);
      expect(runtime.options.yes).toBe(false);
      expect(runtime.options.unrestricted).toBe(false);
      expect(runtime.options.restricted).toBe(false);
      expect(runtime.options.dryRun).toBe(false);
      expect(internals.permissionManager.getMode()).toBe('interactive');
    } finally {
      planModeManager.disable();
    }
  });

  it.each([
    {
      name: 'restricted',
      options: { restricted: true },
      expected: { restricted: true, dryRun: false },
    },
    {
      name: 'dry-run',
      options: { dryRun: true },
      expected: { restricted: false, dryRun: true },
    },
  ])('restores the $name baseline after cycling through elevated modes', ({ options, expected }) => {
    const planModeManager = getPlanModeManager();
    planModeManager.disable();
    const { agent, runtime } = createInteractionModeAgent(options);
    const internals = agent as unknown as {
      cycleInteractionMode(): InteractionMode;
      permissionManager: { getMode(): string };
    };

    try {
      internals.cycleInteractionMode();
      internals.cycleInteractionMode();
      expect(runtime.options.unrestricted).toBe(true);
      expect(runtime.options.dryRun).toBe(false);

      internals.cycleInteractionMode();
      internals.cycleInteractionMode();

      expect(runtime.options.yes).toBe(false);
      expect(runtime.options.unrestricted).toBe(false);
      expect(runtime.options.restricted).toBe(expected.restricted);
      expect(runtime.options.dryRun).toBe(expected.dryRun);
      expect(internals.permissionManager.getMode()).toBe('restricted');
    } finally {
      planModeManager.disable();
    }
  });

  it('syncInteractiveAutomodePermissions enables unrestricted approvals when interactive auto-mode is on', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: false,
        unrestricted: false,
        restricted: false,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'interactive';
    agent.interactiveAutomodeEnabled = true;

    (agent as any).syncInteractiveAutomodePermissions();

    expect(agent.runtime.options.yes).toBe(true);
    expect(agent.runtime.options.unrestricted).toBe(true);
    expect(agent.runtime.options.restricted).toBe(false);
    expect(agent.permissionManager.setMode).toHaveBeenCalledWith('unrestricted');
  });

  it('syncInteractiveAutomodePermissions restores the baseline mode when interactive auto-mode is turned off', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: true,
        unrestricted: false,
        restricted: false,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'interactive';
    agent.baseUnrestrictedMode = false;
    agent.baseRestrictedMode = false;
    agent.interactiveAutomodeEnabled = false;

    (agent as any).syncInteractiveAutomodePermissions();

    expect(agent.runtime.options.yes).toBe(false);
    expect(agent.runtime.options.unrestricted).toBe(false);
    expect(agent.runtime.options.restricted).toBe(false);
    expect(agent.permissionManager.setMode).toHaveBeenCalledWith('interactive');
  });

  it('restores baseline approvals after enabling and disabling interactive auto-mode', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: false,
        unrestricted: false,
        restricted: false,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'interactive';
    agent.baseYesMode = false;
    agent.baseUnrestrictedMode = false;
    agent.baseRestrictedMode = false;
    agent.interactiveAutomodeEnabled = false;

    (agent as any).setInteractiveAutomodeEnabled(true);
    (agent as any).setInteractiveAutomodeEnabled(false);

    expect(agent.runtime.options.yes).toBe(false);
    expect(agent.runtime.options.unrestricted).toBe(false);
    expect(agent.runtime.options.restricted).toBe(false);
    expect(agent.permissionManager.setMode).toHaveBeenLastCalledWith('interactive');
  });

  it('syncInteractiveAutomodePermissions preserves the --yes CLI baseline', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: true,
        unrestricted: false,
        restricted: false,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'interactive';
    agent.baseYesMode = true;
    agent.interactiveAutomodeEnabled = false;

    (agent as any).syncInteractiveAutomodePermissions();

    expect(agent.runtime.options.yes).toBe(true);
    expect(agent.runtime.options.unrestricted).toBe(false);
    expect(agent.runtime.options.restricted).toBe(false);
    expect(agent.permissionManager.setMode).toHaveBeenCalledWith('interactive');
  });

  it('syncInteractiveAutomodePermissions respects --unrestricted CLI flag', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: false,
        unrestricted: true,
        restricted: false,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'interactive';
    agent.baseUnrestrictedMode = true;
    agent.baseRestrictedMode = false;
    agent.interactiveAutomodeEnabled = false;

    (agent as any).syncInteractiveAutomodePermissions();

    expect(agent.runtime.options.yes).toBe(true);
    expect(agent.runtime.options.unrestricted).toBe(true);
    expect(agent.runtime.options.restricted).toBe(false);
    expect(agent.permissionManager.setMode).toHaveBeenCalledWith('unrestricted');
  });

  it('syncInteractiveAutomodePermissions respects --restricted CLI flag', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {
        yes: true,
        unrestricted: true,
        restricted: true,
      },
    };
    agent.permissionManager = {
      setMode: vi.fn(),
    };
    agent.basePermissionMode = 'unrestricted';
    agent.baseUnrestrictedMode = false;
    agent.baseRestrictedMode = true;
    agent.interactiveAutomodeEnabled = false;

    (agent as any).syncInteractiveAutomodePermissions();

    expect(agent.runtime.options.yes).toBe(false);
    expect(agent.runtime.options.unrestricted).toBe(false);
    expect(agent.runtime.options.restricted).toBe(true);
    expect(agent.permissionManager.setMode).toHaveBeenCalledWith('restricted');
  });

  it('resolveWorkspacePath allows absolute paths inside additional directories', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'autohand-agent-workspace-'));
    const additionalDir = mkdtempSync(join(tmpdir(), 'autohand-agent-extra-'));
    const targetPath = join(additionalDir, 'src', 'feature.ts');

    try {
      agent.runtime = {
        workspaceRoot,
        additionalDirs: [additionalDir],
      };
      agent.files = {
        getAllowedDirectories: () => [workspaceRoot, additionalDir],
      };

      expect((agent as any).resolveWorkspacePath(targetPath)).toBe(targetPath);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(additionalDir, { recursive: true, force: true });
    }
  });

  it('resolveWorkspacePath explains how to grant access when a directory is out of scope', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'autohand-agent-workspace-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'autohand-agent-outside-'));
    const targetPath = join(outsideDir, 'secret.txt');

    try {
      agent.runtime = {
        workspaceRoot,
        additionalDirs: [],
      };
      agent.files = {
        getAllowedDirectories: () => [workspaceRoot],
      };

      expect(() => (agent as any).resolveWorkspacePath(targetPath)).toThrow(
        /\/add-dir <path>|--add-dir <path>/
      );
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('confirmDangerousAction auto-approves run_command when yes mode is enabled', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const confirmationCallback = vi.fn().mockResolvedValue(false);

    agent.runtime = {
      options: {
        yes: true,
      },
      config: {},
    };
    agent.confirmationCallback = confirmationCallback;

    const approved = await (agent as any).confirmDangerousAction('Run command?', {
      tool: 'run_command',
      command: 'bun test'
    });

    expect(approved).toEqual({ decision: 'allow_once' });
    expect(confirmationCallback).not.toHaveBeenCalled();
  });

  it('confirmDangerousAction auto-approves run_command when yolo allows it', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const confirmationCallback = vi.fn().mockResolvedValue(false);

    agent.runtime = {
      options: {
        yes: false,
        yolo: 'allow:run_command',
      },
      config: {},
    };
    agent.confirmationCallback = confirmationCallback;

    const approved = await (agent as any).confirmDangerousAction('Run command?', {
      tool: 'run_command',
      command: 'bun test'
    });

    expect(approved).toEqual({ decision: 'allow_once' });
    expect(confirmationCallback).not.toHaveBeenCalled();
  });

  function createInitGateAgent(options: { initDone?: boolean } = {}) {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.initReady = Promise.resolve();
    agent.initDone = options.initDone ?? true;
    agent.flushMcpStartupSummaryIfPending = vi.fn();
    agent.sessionManager = {
      getCurrentSession: () => ({ metadata: { sessionId: 'session-1' } }),
    };
    agent.hookManager = {
      executeHooks: vi.fn().mockResolvedValue(undefined),
    };
    agent.mcpStartupCoordinator = {
      describePendingConnections: vi.fn(() => 'Connecting MCP servers (github)...'),
    };
    agent.ui = { setWorking: vi.fn() };
    return agent;
  }

  it('keeps the first-turn wait line off the terminal unless AUTOHAND_DEBUG is set', async () => {
    const agent = createInitGateAgent();
    agent.writeDebugLine = vi.fn();
    vi.stubEnv('AUTOHAND_DEBUG', '');
    try {
      await (agent as any).ensureInitComplete();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(agent.writeDebugLine).not.toHaveBeenCalled();
  });

  it('reports the first-turn wait through the debug writer when AUTOHAND_DEBUG is set', async () => {
    const agent = createInitGateAgent();
    agent.writeDebugLine = vi.fn();
    vi.stubEnv('AUTOHAND_DEBUG', '1');
    try {
      await (agent as any).ensureInitComplete();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(agent.writeDebugLine).toHaveBeenCalledWith(
      expect.stringMatching(/^\[DEBUG\] first turn waited \d+ ms on startup init$/),
    );
  });

  it('releases the first instruction once MCP registration completes before the deadline', async () => {
    const agent = createInitGateAgent();
    let resolveMcp: (() => void) | undefined;
    agent.mcpReady = new Promise<void>((resolve) => {
      resolveMcp = resolve;
    });

    let completed = false;
    const completion = (agent as any).ensureInitComplete().then(() => {
      completed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(completed).toBe(false);
    expect(agent.hookManager.executeHooks).not.toHaveBeenCalled();

    resolveMcp?.();
    await completion;

    expect(agent.initReady).toBeNull();
    expect(agent.flushMcpStartupSummaryIfPending).toHaveBeenCalledTimes(1);
    expect(agent.hookManager.executeHooks).toHaveBeenCalledWith('session-start', {
      sessionId: 'session-1',
      sessionType: 'startup',
    });
  });

  it('releases the first instruction after the MCP first-turn deadline when a server never answers', async () => {
    vi.useFakeTimers();
    try {
      const agent = createInitGateAgent();
      agent.mcpReady = new Promise<void>(() => {});

      let completed = false;
      const completion = (agent as any).ensureInitComplete().then(() => {
        completed = true;
      });

      await vi.advanceTimersByTimeAsync(1_500);
      expect(completed).toBe(false);

      await vi.advanceTimersByTimeAsync(600);
      await completion;

      expect(completed).toBe(true);
      expect(agent.initReady).toBeNull();
      expect(agent.hookManager.executeHooks).toHaveBeenCalledWith('session-start', {
        sessionId: 'session-1',
        sessionType: 'startup',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what startup is waiting on and clears it before the turn starts', async () => {
    const agent = createInitGateAgent({ initDone: false });
    let resolveMcp: (() => void) | undefined;
    agent.mcpReady = new Promise<void>((resolve) => {
      resolveMcp = resolve;
    });

    const completion = (agent as any).ensureInitComplete();
    await new Promise((resolve) => setImmediate(resolve));

    expect(agent.ui.setWorking).toHaveBeenCalledWith(true, 'Connecting MCP servers (github)...');

    resolveMcp?.();
    await completion;

    expect(agent.ui.setWorking).toHaveBeenLastCalledWith(false);
  });

  it('does not touch the working state when startup already finished', async () => {
    const agent = createInitGateAgent();
    agent.mcpStartupCoordinator.describePendingConnections.mockReturnValue(null);
    agent.mcpReady = Promise.resolve();

    await (agent as any).ensureInitComplete();

    expect(agent.ui.setWorking).not.toHaveBeenCalled();
  });

  it('forceRenderSpinner renders a single-line status to avoid log box artifacts', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = { text: '' };

    agent.taskStartedAt = Date.now() - 1000;
    agent.sessionTokensUsed = 0;
    agent.totalTokensUsed = 12345;
    agent.inkRenderer = null;
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = 'queued prompt text';
    agent.lastRenderedStatus = '';
    agent.runtime = {
      spinner,
    };
    agent.activityIndicator = {
      getVerb: () => 'Working',
      getTip: () => 'Tip',
      next: vi.fn(),
    };

    (agent as any).forceRenderSpinner();

    expect(spinner.text).toContain('Working...');
    expect(spinner.text).not.toContain('typing:');
    expect(spinner.text).not.toContain('┌');
  });

  it('flushMcpStartupSummaryIfPending delegates to the MCP startup coordinator', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.mcpStartupCoordinator = {
      flushSummaryIfPending: vi.fn(),
    };

    (agent as any).flushMcpStartupSummaryIfPending();
    (agent as any).flushMcpStartupSummaryIfPending();

    expect(agent.mcpStartupCoordinator.flushSummaryIfPending).toHaveBeenCalledTimes(2);
  });

  it('setUIStatus keeps spinner output on one line', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = { text: '' };

    agent.runtime = { spinner };
    agent.inkRenderer = null;
    agent.queueInput = '';
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.contextPercentLeft = 74;

    (agent as any).setUIStatus('Reasoning with the AI (ReAct loop)...');

    expect(spinner.text).toContain('Reasoning with the AI');
    expect(spinner.text).not.toContain('\n');
  });

  it('setUIStatus routes active-turn status to activity row when terminal regions are enabled', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = {
      text: 'initial',
      isSpinning: true,
      stop: vi.fn(),
      start: vi.fn(),
    };
    const setStatusLine = vi.fn();
    const setActivityLine = vi.fn();
    const originalTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS;
    process.env.AUTOHAND_TERMINAL_REGIONS = '1';

    agent.runtime = { spinner };
    agent.inkRenderer = null;
    agent.queueInput = '';
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = true;
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine,
      setActivityLine,
    };
    agent.contextPercentLeft = 74;

    try {
      (agent as any).setUIStatus('Composing... (esc to interrupt · 0m 02s · 28.7k tokens)');

      expect(setStatusLine).toHaveBeenCalled();
      expect(setActivityLine).toHaveBeenCalledTimes(1);
      expect(String(setActivityLine.mock.calls[0]?.[0] ?? '')).toContain('Composing...');
      expect(spinner.stop).toHaveBeenCalledTimes(1);
      expect(spinner.text).toBe('initial');
    } finally {
      if (originalTerminalRegions === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalTerminalRegions;
      }
    }
  });

  it('notifyUser does not replace the active Ink turn status', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const inkRenderer = {
      isRunning: () => true,
      setStatus: vi.fn(),
      addNotification: vi.fn(),
    };
    agent.inkRenderer = inkRenderer;

    agent.notifyUser('Session sync failed. Run /logout and /login if you continue to see this message.');

    expect(inkRenderer.addNotification).toHaveBeenCalledWith(
      'Session sync failed. Run /logout and /login if you continue to see this message.'
    );
    expect(inkRenderer.setStatus).not.toHaveBeenCalled();
  });

  it('notifyUser suppresses duplicate background warnings in one session', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const inkRenderer = {
      isRunning: () => true,
      setStatus: vi.fn(),
      addNotification: vi.fn(),
    };
    agent.inkRenderer = inkRenderer;

    const message = 'Session sync failed. Run /logout and /login if you continue to see this message.';

    agent.notifyUser(message);
    agent.notifyUser(message);

    expect(inkRenderer.addNotification).toHaveBeenCalledTimes(1);
    expect(inkRenderer.addNotification).toHaveBeenCalledWith(message);
    expect(inkRenderer.setStatus).not.toHaveBeenCalled();
  });

  it('notifies the active UI when the mobile relay reports a claimed pairing', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.notifyUser = vi.fn();
    const setPairingClaimHandler = vi.fn();

    agent.setMobileRelayController({ setPairingClaimHandler } as any);

    expect(setPairingClaimHandler).toHaveBeenCalledTimes(1);
    const onPairingClaimed = setPairingClaimHandler.mock.calls[0]?.[0];
    onPairingClaimed({
      id: 'pairing-1',
      status: 'claimed',
      claimedAt: '2026-07-20T01:02:03.000Z',
    });
    expect(agent.notifyUser).toHaveBeenCalledWith(
      '✓ Autohand Mobile connected to this session. See it with /devices; unpair with /devices unpair.'
    );
  });

  it('leaves a claimed pairing to the standing header line when the renderer shows one', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.notifyUser = vi.fn();
    agent.inkRenderer = { setMobileConnected: vi.fn(() => true) };
    const setPairingClaimHandler = vi.fn();

    agent.setMobileRelayController({ setPairingClaimHandler } as any);
    setPairingClaimHandler.mock.calls[0]?.[0]();

    expect(agent.inkRenderer.setMobileConnected).toHaveBeenCalledExactlyOnceWith(true);
    expect(agent.notifyUser).not.toHaveBeenCalled();
    expect(agent.setMobileConnected(false)).toBe(true);
    expect(agent.inkRenderer.setMobileConnected).toHaveBeenLastCalledWith(false);
  });

  it('ensureSpinnerRunning does not restart ora while terminal regions are active', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = {
      isSpinning: false,
      start: vi.fn(),
      stop: vi.fn(),
    };
    const originalTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS;
    process.env.AUTOHAND_TERMINAL_REGIONS = '1';

    agent.runtime = { spinner };
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = true;

    try {
      (agent as any).ensureSpinnerRunning();
      expect(spinner.start).not.toHaveBeenCalled();
      expect(spinner.stop).not.toHaveBeenCalled();
    } finally {
      if (originalTerminalRegions === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalTerminalRegions;
      }
    }
  });

  it('reportInteractiveLoopError emits the error and exits the active menu surface', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const stop = vi.fn();
    const getCurrentInput = vi.fn(() => '/model');
    const outputListener = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    agent.outputListener = outputListener;
    agent.persistentInputActiveTurn = true;
    agent.promptSeedInput = '';
    agent.persistentInput = {
      getCurrentInput,
      stop,
    };

    try {
      (agent as any).reportInteractiveLoopError('Device authorization is unknown. Please try again.');

      expect(outputListener).toHaveBeenCalledWith({
        type: 'error',
        content: 'Device authorization is unknown. Please try again.',
      });
      expect(stop).toHaveBeenCalledTimes(1);
      expect(agent.persistentInputActiveTurn).toBe(false);
      expect(agent.promptSeedInput).toBe('/model');
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('startPreparationStatus renders single-line status during preparation', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = { text: '' };

    agent.runtime = { spinner };
    agent.inkRenderer = null;
    agent.queueInput = '';
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.contextPercentLeft = 74;

    const stop = (agent as any).startPreparationStatus('build tests');

    expect(spinner.text).toContain('Preparing to');
    expect(spinner.text).not.toContain('\n');

    stop();
  });

  it('buildSpinnerStatusText clamps to one line to avoid terminal wraps', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const out = process.stdout as NodeJS.WriteStream & { columns?: number };
    const originalColumns = out.columns;
    out.columns = 44;

    try {
      agent.queueInput = 'queued prompt text that is intentionally long';
      const text = (agent as any).buildSpinnerStatusText(
        'Working... (esc to interrupt · 00m 02s · 999999 tokens [12 queued]) and this keeps going',
        '\u001b[46mPLAN\u001b[49m 100% context left · ? shortcuts · / commands · @ mention files · $ skills · ! terminal'
      );

      const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
      // Reserves 2 columns for ora spinner prefix.
      expect(plain.length).toBeLessThanOrEqual(41);
      expect(plain).not.toContain('\n');
    } finally {
      out.columns = originalColumns;
    }
  });

  it('registers and removes resize handler around status updates', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = {
      isSpinning: true,
      stop: vi.fn(),
      start: vi.fn(),
    };
    let restoreStdoutTTY: () => void = () => {};
    const onSpy = vi.spyOn(process.stdout, 'on');
    const offSpy = vi.spyOn(process.stdout, 'off');
    const forceRender = vi.fn();

    agent.runtime = { spinner };
    agent.activityIndicator = { next: vi.fn() };
    agent.lastRenderedStatus = 'cached';
    agent.statusInterval = null;
    agent.forceRenderSpinner = forceRender;
    agent.persistentInputActiveTurn = false;
    agent.resizeHandler = null;

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      (agent as any).startStatusUpdates();
      expect(onSpy).toHaveBeenCalled();
      const resizeCall = onSpy.mock.calls.find((call) => call[0] === 'resize');
      expect(resizeCall).toBeDefined();
      const handler = resizeCall?.[1] as (() => void);
      expect(typeof handler).toBe('function');

      handler();
      expect(spinner.stop).toHaveBeenCalled();
      expect(spinner.start).toHaveBeenCalled();
      expect(forceRender).toHaveBeenCalled();

      (agent as any).stopStatusUpdates();
      expect(offSpy).toHaveBeenCalledWith('resize', handler);
      expect(agent.resizeHandler).toBeNull();
    } finally {
      restoreStdoutTTY();
      onSpy.mockRestore();
      offSpy.mockRestore();
      (agent as any).stopStatusUpdates();
    }
  });

  it('formatStatusLine includes command hints and context value', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const planModeManager = getPlanModeManager();
    planModeManager.disable();
    agent.contextPercentLeft = 53;
    agent.sessionTokensUsed = 21000;
    agent.totalTokensUsed = 900;
    agent.inkRenderer = null;
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };

    const line = (agent as any).formatStatusLine();

    expect(line.left).toContain('53% context left');
    expect(line.left).not.toContain('plan:off');
    expect(line.left).toContain('? shortcuts');
    expect(line.left).toContain('/ commands');
    expect(line.left).toContain('@ mention files');
    expect(line.left).toContain('! terminal');
  });

  it('formatStatusLine shows plan:on when plan mode is enabled', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const planModeManager = getPlanModeManager();
    planModeManager.enable();
    agent.contextPercentLeft = 99;
    agent.sessionTokensUsed = 0;
    agent.totalTokensUsed = 0;
    agent.inkRenderer = null;
    agent.persistentInput = {
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };

    try {
      const line = (agent as any).formatStatusLine();
      expect(line.left).toContain('PLAN');
      expect(line.left).toContain('99% context left');
    } finally {
      planModeManager.disable();
    }
  });

  it('completion notification body uses latest assistant response preview', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.lastAssistantResponseForNotification = '  Added worktree support and fixed composer rendering.  ';

    const body = (agent as any).getCompletionNotificationBody();

    expect(body).toBe('Added worktree support and fixed composer rendering.');
  });

  it('completion notification body falls back when response is empty', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.lastAssistantResponseForNotification = '   ';
    agent.conversation = {
      history: vi.fn(() => []),
    };

    const body = (agent as any).getCompletionNotificationBody();

    expect(body).toBe('Task completed');
  });

  it('completion notification body falls back to latest assistant message when cached preview is empty', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.lastAssistantResponseForNotification = '   ';
    agent.conversation = {
      history: vi.fn(() => [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '{"finalResponse":"Great progress on the UI composer."}' },
      ]),
    };

    const body = (agent as any).getCompletionNotificationBody();

    expect(body).toBe('Great progress on the UI composer.');
  });

  it('does not expose thought-only JSON in a completion notification fallback', () => {
    const agent = Object.create(AutohandAgent.prototype) as unknown as {
      lastAssistantResponseForNotification: string;
      conversation: { history: () => Array<{ role: string; content: string }> };
      getCompletionNotificationBody(): string;
    };
    agent.lastAssistantResponseForNotification = '';
    agent.conversation = {
      history: vi.fn(() => [
        { role: 'assistant', content: '{"thought":"Private reasoning still in progress."}' },
      ]),
    };

    const body = agent.getCompletionNotificationBody();

    expect(body).toBe('Task completed');
  });

  it('forceRenderSpinner does not show live typing preview while working', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const spinner = { text: '' };
    const originalTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS;
    process.env.AUTOHAND_TERMINAL_REGIONS = '0';

    try {
      agent.taskStartedAt = Date.now() - 1000;
      agent.sessionTokensUsed = 0;
      agent.totalTokensUsed = 0;
      agent.inkRenderer = null;
      agent.persistentInputActiveTurn = true;
      agent.persistentInput = {
        getQueueLength: () => 0,
        getCurrentInput: () => 'next message while working',
        setStatusLine: vi.fn(),
        setActivityLine: vi.fn(),
      };
      agent.queueInput = '';
      agent.lastRenderedStatus = '';
      agent.runtime = { spinner };
      agent.activityIndicator = {
        getVerb: () => 'Working',
        getTip: () => 'Tip',
        next: vi.fn(),
      };

      (agent as any).forceRenderSpinner();

      expect(spinner.text).toContain('Working...');
      expect(spinner.text).not.toContain('typing:');
      expect(spinner.text).not.toContain('next message');
    } finally {
      if (originalTerminalRegions === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalTerminalRegions;
      }
    }
  });

  it('setupEscListener restores paused stdin after queue capture finishes', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    let paused = true;
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = false;
    (mockInput as any).isPaused = vi.fn(() => paused);
    (mockInput as any).setRawMode = vi.fn((mode: boolean) => {
      (mockInput as any).isRaw = mode;
      return mockInput;
    });
    (mockInput as any).resume = vi.fn(() => {
      paused = false;
      return mockInput;
    });
    (mockInput as any).pause = vi.fn(() => {
      paused = true;
      return mockInput;
    });

    agent.runtime = {
      config: {
        agent: {
          enableRequestQueue: true,
        },
      },
    };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = {
      queue: [],
      getQueueLength: () => 0,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = '';

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      expect((mockInput as any).resume).toHaveBeenCalled();
      expect((mockInput as any).isPaused()).toBe(false);
      cleanup();
      expect((mockInput as any).pause).toHaveBeenCalledOnce();
      expect((mockInput as any).isPaused()).toBe(true);
    } finally {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('setupEscListener queues cooked input chunks that include newline submit', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const queue: Array<{ text: string; timestamp: number }> = [];
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = false;
    (mockInput as any).setRawMode = vi.fn((mode: boolean) => {
      (mockInput as any).isRaw = mode;
      return mockInput;
    });
    (mockInput as any).resume = vi.fn(() => mockInput);
    (mockInput as any).setEncoding = vi.fn();

    agent.runtime = {
      options: {},
      config: {
        agent: {
          enableRequestQueue: true,
        },
      },
    };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = {
      queue,
      enqueue: (text: string) => queue.push({ text, timestamp: Date.now() }),
      getQueueLength: () => queue.length,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = '';

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      mockInput.emit('keypress', 'queued while working\n');
      expect(queue).toHaveLength(1);
      expect(queue[0]?.text).toBe('queued while working');
      cleanup();
    } finally {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('setupEscListener runs a slash command typed mid-turn instead of steering it', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = true;
    (mockInput as any).setRawMode = vi.fn(() => mockInput);
    (mockInput as any).resume = vi.fn(() => mockInput);
    (mockInput as any).setEncoding = vi.fn();

    agent.runtime = { config: { agent: { enableRequestQueue: true } }, options: {} };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = { queue: [], enqueue: vi.fn(), getQueueLength: () => 0, writeAbove: vi.fn(), setStatusLine: vi.fn(), setActivityLine: vi.fn() };
    agent.persistentInputActiveTurn = false;
    agent.queueInput = '';
    agent.steerActiveInstruction = vi.fn(async () => true);
    agent.parseSlashCommand = vi.fn(() => ({ command: 'ps', args: [] }));
    agent.isSlashCommandSupported = vi.fn((command: string) => command === 'ps');
    agent.handleSlashCommand = vi.fn(async () => null);

    Object.defineProperty(process, 'stdin', { configurable: true, value: mockInput });
    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      for (const ch of '/ps') mockInput.emit('keypress', ch, { name: ch, sequence: ch });
      mockInput.emit('keypress', '\r', { name: 'return', sequence: '\r' });
      expect(agent.steerActiveInstruction).not.toHaveBeenCalled();
      expect(agent.persistentInput.enqueue).not.toHaveBeenCalled();
      expect(agent.handleSlashCommand).toHaveBeenCalledWith('ps', []);
      cleanup();
    } finally {
      Object.defineProperty(process, 'stdin', { configurable: true, value: originalStdin });
    }
  });

  it('setupEscListener queues line submissions from stdin data fallback by default', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const queue: Array<{ text: string; timestamp: number }> = [];
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = false;
    (mockInput as any).setRawMode = vi.fn((mode: boolean) => {
      (mockInput as any).isRaw = mode;
      return mockInput;
    });
    (mockInput as any).resume = vi.fn(() => mockInput);
    (mockInput as any).setEncoding = vi.fn();

    agent.runtime = {
      options: {},
      config: {
        agent: {
          enableRequestQueue: true,
        },
      },
    };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = {
      queue,
      enqueue: (text: string) => queue.push({ text, timestamp: Date.now() }),
      getQueueLength: () => queue.length,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = '';

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      mockInput.emit('data', 'queued from cooked data mode\n');
      expect(queue).toHaveLength(1);
      expect(queue[0]?.text).toBe('queued from cooked data mode');
      cleanup();
    } finally {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('setupEscListener preserves direct steering when explicitly configured', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const queue: Array<{ text: string; timestamp: number }> = [];
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = false;
    (mockInput as any).setRawMode = vi.fn((mode: boolean) => {
      (mockInput as any).isRaw = mode;
      return mockInput;
    });
    (mockInput as any).resume = vi.fn(() => mockInput);
    (mockInput as any).setEncoding = vi.fn();

    agent.runtime = {
      config: {
        agent: {
          enableRequestQueue: true,
        },
        ui: {
          enterWhileWorking: 'steer',
        },
      },
    };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = {
      queue,
      enqueue: (text: string) => queue.push({ text, timestamp: Date.now() }),
      getQueueLength: () => queue.length,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = '';
    agent.steerActiveInstruction = vi.fn(async () => true);

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      mockInput.emit('data', 'steered from cooked data mode\n');
      expect(agent.steerActiveInstruction).toHaveBeenCalledWith('steered from cooked data mode');
      expect(queue).toHaveLength(0);
      cleanup();
    } finally {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('setupEscListener uses line-based queue fallback when raw mode is unavailable', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const queue: Array<{ text: string; timestamp: number }> = [];
    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = false;
    // Simulate runtimes where setRawMode exists but does not transition into raw mode.
    (mockInput as any).setRawMode = vi.fn(() => mockInput);
    (mockInput as any).resume = vi.fn(() => mockInput);
    (mockInput as any).pause = vi.fn(() => mockInput);
    (mockInput as any).setEncoding = vi.fn();

    agent.runtime = {
      options: {},
      config: {
        agent: {
          enableRequestQueue: true,
        },
      },
    };
    agent.updateInputLine = vi.fn();
    agent.persistentInput = {
      queue,
      enqueue: (text: string) => queue.push({ text, timestamp: Date.now() }),
      getQueueLength: () => queue.length,
      setStatusLine: vi.fn(),
      setActivityLine: vi.fn(),
    };
    agent.queueInput = '';

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      const cleanup = (agent as any).setupEscListener(new AbortController(), vi.fn());
      mockInput.emit('data', 'queued from line fallback\n');
      expect(queue).toHaveLength(1);
      expect(queue[0]?.text).toBe('queued from line fallback');
      cleanup();
    } finally {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('persistent input interrupt handlers cancel on escape', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const input = new EventEmitter();
    const controller = new AbortController();
    const onCancel = vi.fn();

    agent.persistentInput = input;

    const cleanup = (agent as any).setupPersistentInputInterruptHandlers(controller, onCancel);
    input.emit('escape');

    expect(controller.signal.aborted).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('persistent input interrupt handlers require double ctrl+c to cancel', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const input = new EventEmitter();
    const controller = new AbortController();
    const onCancel = vi.fn();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    agent.persistentInput = input;

    try {
      const cleanup = (agent as any).setupPersistentInputInterruptHandlers(controller, onCancel);
      input.emit('ctrl-c');
      expect(controller.signal.aborted).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();

      input.emit('ctrl-c');
      expect(controller.signal.aborted).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      cleanup();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('console bridge routes logs above composer while persistent input is active', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS;
    const originalLog = console.log;
    const originalInfo = console.info;
    const originalWarn = console.warn;
    const originalError = console.error;
    const writeAbove = vi.fn();

    process.env.AUTOHAND_TERMINAL_REGIONS = '1';
    agent.persistentInputActiveTurn = true;
    agent.persistentInput = { writeAbove };
    agent.persistentConsoleBridgeCleanup = null;

    try {
      const cleanup = (agent as any).installPersistentConsoleBridge();
      console.log('queued', 'line');
      console.info('info line');
      console.warn('warn line');
      console.error('error line');

      expect(writeAbove).toHaveBeenCalledWith('queued line\n');
      expect(writeAbove).toHaveBeenCalledWith('info line\n');
      expect(writeAbove).toHaveBeenCalledWith('warn line\n');
      expect(writeAbove).toHaveBeenCalledWith('error line\n');

      cleanup();
      expect(console.log).toBe(originalLog);
      expect(console.info).toBe(originalInfo);
      expect(console.warn).toBe(originalWarn);
      expect(console.error).toBe(originalError);
    } finally {
      console.log = originalLog;
      console.info = originalInfo;
      console.warn = originalWarn;
      console.error = originalError;
      if (originalTerminalRegions === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalTerminalRegions;
      }
    }
  });

  it('writeDebugLine pauses the composer and writes debug output to stderr scrollback while active', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS;
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const pause = vi.fn();
    const resume = vi.fn();

    process.env.AUTOHAND_TERMINAL_REGIONS = '1';
    agent.persistentInputActiveTurn = true;
    agent.persistentInput = { pause, resume };

    try {
      (agent as any).writeDebugLine('[SUGGESTION] debug line');
      expect(pause).toHaveBeenCalledTimes(1);
      expect(stderrSpy).toHaveBeenCalledWith('[SUGGESTION] debug line\n');
      expect(resume).toHaveBeenCalledTimes(1);
    } finally {
      stderrSpy.mockRestore();
      if (originalTerminalRegions === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalTerminalRegions;
      }
    }
  });

  it('writeDebugLine falls back to stderr when composer is inactive', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    agent.persistentInputActiveTurn = false;
    agent.readlinePromptActive = false;
    agent.deferredDebugLines = [];
    agent.persistentInput = { writeAbove: vi.fn() };

    try {
      (agent as any).writeDebugLine('[AGENT DEBUG] line');
      expect(stderrSpy).toHaveBeenCalledWith('[AGENT DEBUG] line\n');
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('writeDebugLine defers output while readline prompt is active', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    agent.persistentInputActiveTurn = false;
    agent.readlinePromptActive = true;
    agent.deferredDebugLines = [];
    agent.persistentInput = { pause: vi.fn(), resume: vi.fn() };

    try {
      (agent as any).writeDebugLine('[SUGGESTION] Generated "test" in 500ms');
      // Should NOT write to stderr immediately
      expect(stderrSpy).not.toHaveBeenCalled();
      // Should buffer the line instead
      expect(agent.deferredDebugLines).toEqual(['[SUGGESTION] Generated "test" in 500ms\n']);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('flushDeferredDebugLines writes buffered debug lines to stderr', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    agent.deferredDebugLines = [
      '[SUGGESTION] line one\n',
      '[SUGGESTION] line two\n',
    ];

    try {
      (agent as any).flushDeferredDebugLines();
      expect(stderrSpy).toHaveBeenCalledTimes(2);
      expect(stderrSpy).toHaveBeenNthCalledWith(1, '[SUGGESTION] line one\n');
      expect(stderrSpy).toHaveBeenNthCalledWith(2, '[SUGGESTION] line two\n');
      expect(agent.deferredDebugLines).toEqual([]);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('writeDebugLine writes immediately when readline prompt is not active and composer is off', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    agent.persistentInputActiveTurn = false;
    agent.readlinePromptActive = false;
    agent.deferredDebugLines = [];
    agent.persistentInput = { pause: vi.fn(), resume: vi.fn() };

    try {
      (agent as any).writeDebugLine('[AGENT DEBUG] immediate');
      expect(stderrSpy).toHaveBeenCalledWith('[AGENT DEBUG] immediate\n');
      expect(agent.deferredDebugLines).toEqual([]);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('leaves interactive commands in control of input and captures input for ordinary commands', async () => {
    const agent = Object.create(AutohandAgent.prototype);
    agent.runtime = { options: {}, config: {} };
    agent.handleSlashCommand = vi.fn(async (command: string) => command);
    agent.persistentInput = { start: vi.fn(), stop: vi.fn(), getCurrentInput: () => '', hasQueued: () => false };
    agent.installPersistentConsoleBridge = () => () => {};
    const restoreInput = overrideStreamTTY(process.stdin, true);
    const restoreOutput = overrideStreamTTY(process.stdout, true);
    try {
      for (const command of ['/permissions', '/hooks', '/browser', '/chrome', '/theme', '/model', '/resume', '/feedback', '/status']) {
        expect(await agent.runSlashCommandWithInput(command, [])).toBe(command);
      }
      expect(agent.persistentInput.start).not.toHaveBeenCalled();
      for (const command of ['/diff', '/help']) {
        expect(await agent.runSlashCommandWithInput(command, [])).toBe(command);
      }
      expect(agent.persistentInput.start).toHaveBeenCalledTimes(2);
      expect(agent.persistentInput.stop).toHaveBeenCalledTimes(2);
    } finally {
      restoreOutput();
      restoreInput();
    }
  });

  it('does not dispatch slash commands in bare mode', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.runtime = {
      options: { bare: true },
      config: { agent: { enableRequestQueue: true } },
    };
    agent.slashHandler = {
      handle: vi.fn().mockResolvedValue('help output'),
      isCommandSupported: vi.fn().mockReturnValue(true),
    };

    await expect(agent.handleSlashCommand('/help', [])).resolves.toBe(
      'Slash commands are disabled in bare mode.'
    );
    expect(agent.isSlashCommandSupported('/help')).toBe(false);
    expect(agent.slashHandler.handle).not.toHaveBeenCalled();
    expect(agent.slashHandler.isCommandSupported).not.toHaveBeenCalled();
  });

  it('installs console bridge after persistent input activation in runInstruction', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};

    const stateAtBridgeInstall: boolean[] = [];
    const cleanupBridge = vi.fn();
    const cleanupEsc = vi.fn();
    const stopPreparation = vi.fn();

    agent.runtime = {
      config: { agent: { enableRequestQueue: true } },
      workspaceRoot: process.cwd(),
    };
    agent.intentDetector = {
      detect: vi.fn(() => ({ intent: 'diagnostic' })),
    };
    agent.displayIntentMode = vi.fn();
    agent.initializeUI = vi.fn(async () => {});
    agent.inkRenderer = null;
    agent.persistentInput = {
      start: vi.fn(),
      stop: vi.fn(),
      hasQueued: vi.fn(() => false),
      getQueueLength: vi.fn(() => 0),
      getCurrentInput: vi.fn(() => ''),
      setCurrentInput: vi.fn(),
      setStatusLine: vi.fn(),
    };
    agent.formatStatusLine = vi.fn(() => ({ left: '100% context left', right: '' }));
    agent.installPersistentConsoleBridge = vi.fn(() => {
      stateAtBridgeInstall.push(agent.persistentInputActiveTurn);
      return cleanupBridge;
    });
    agent.setupPersistentInputInterruptHandlers = vi.fn(() => cleanupEsc);
    agent.startPreparationStatus = vi.fn(() => stopPreparation);
    agent.buildTurnContext = vi.fn(async (instruction: string) => instruction);
    agent.setUIStatus = vi.fn();
    agent.conversation = {
      addMessage: vi.fn(),
      history: vi.fn(() => []),
    };
    agent.saveUserMessage = vi.fn(async () => {});
    agent.updateContextUsage = vi.fn();
    agent.runReactLoop = vi.fn(async () => ({ status: 'completed' as const }));
    agent.stopStatusUpdates = vi.fn();
    agent.cleanupUI = vi.fn();
    agent.clearExplorationLog = vi.fn();
    agent.pendingInkInstructions = [];
    agent.taskStartedAt = null;
    agent.totalTokensUsed = 0;
    agent.sessionTokensUsed = 0;
    agent.filesModifiedThisSession = false;
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = false;
    agent.promptSeedInput = '';
    agent.printUserInstructionToChatLog = vi.fn();

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);

      await (agent as any).runInstruction('hello');

      expect(agent.persistentInput.start).toHaveBeenCalledTimes(1);
      expect(agent.installPersistentConsoleBridge).toHaveBeenCalledTimes(1);
      expect(stateAtBridgeInstall).toEqual([true]);
      expect(cleanupBridge).toHaveBeenCalledTimes(1);
      expect(cleanupEsc).toHaveBeenCalledTimes(1);
      expect(stopPreparation).toHaveBeenCalled();
      // User instruction must be printed AFTER persistent input starts
      // so it renders inside the scroll region (not overwritten by fixed region)
      expect(agent.printUserInstructionToChatLog).toHaveBeenCalledWith('hello');
      const startOrder = agent.persistentInput.start.mock.invocationCallOrder[0];
      const printOrder = agent.printUserInstructionToChatLog.mock.invocationCallOrder[0];
      expect(printOrder).toBeGreaterThan(startOrder);
    } finally {
      restoreStdoutTTY();
      restoreStdinTTY();
      await disposeTestSessionSnapshot(agent.runtime);
    }
  });

  it('does not print queued-processing messages into interactive chat output', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const writeAbove = vi.fn();
    const originalEnv = process.env.AUTOHAND_TERMINAL_REGIONS;
    const originalLog = console.log;
    const logSpy = vi.fn();

    agent.persistentInputActiveTurn = true;
    agent.useInkRenderer = false;
    agent.persistentInput = { writeAbove };

    try {
      process.env.AUTOHAND_TERMINAL_REGIONS = '1';
      console.log = logSpy as unknown as typeof console.log;

      (agent as any).logQueuedProcessingMessage('tell me if I have future', 1);

      expect(writeAbove).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      if (originalEnv === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalEnv;
      }
      console.log = originalLog;
    }
  });

  it('retries transport outages without injecting continuation prompts back into the model', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};
    const cleanupBridge = vi.fn();
    const cleanupEsc = vi.fn();
    const stopPreparation = vi.fn();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    agent.runtime = {
      config: {
        agent: {
          enableRequestQueue: true,
          sessionRetryLimit: 3,
          sessionRetryDelay: 0,
        },
      },
      workspaceRoot: process.cwd(),
    };
    agent.intentDetector = {
      detect: vi.fn(() => ({ intent: 'diagnostic' })),
    };
    agent.displayIntentMode = vi.fn();
    agent.initializeUI = vi.fn(async () => {});
    agent.inkRenderer = null;
    agent.persistentInput = {
      start: vi.fn(),
      stop: vi.fn(),
      hasQueued: vi.fn(() => false),
      getQueueLength: vi.fn(() => 0),
      getCurrentInput: vi.fn(() => ''),
      setCurrentInput: vi.fn(),
      setStatusLine: vi.fn(),
    };
    agent.formatStatusLine = vi.fn(() => ({ left: '100% context left', right: '' }));
    agent.installPersistentConsoleBridge = vi.fn(() => cleanupBridge);
    agent.setupPersistentInputInterruptHandlers = vi.fn(() => cleanupEsc);
    agent.startPreparationStatus = vi.fn(() => stopPreparation);
    agent.buildTurnContext = vi.fn(async (instruction: string) => instruction);
    agent.setUIStatus = vi.fn();
    agent.conversation = {
      addMessage: vi.fn(),
      history: vi.fn(() => []),
      addSystemNote: vi.fn(),
    };
    agent.saveUserMessage = vi.fn(async () => {});
    agent.updateContextUsage = vi.fn();
    agent.runReactLoop = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(
          'Unable to connect to the AI service. Please check your internet connection.',
          'network_error',
          0,
          true,
        ),
      )
      .mockResolvedValueOnce({ status: 'completed' });
    agent.submitSessionFailureBugReport = vi.fn(async () => {});
    agent.sleep = vi.fn(async () => {});
    agent.injectContinuationMessage = vi.fn();
    agent.stopStatusUpdates = vi.fn();
    agent.cleanupUI = vi.fn();
    agent.clearExplorationLog = vi.fn();
    agent.printCompletionSummary = vi.fn();
    agent.pendingInkInstructions = [];
    agent.taskStartedAt = null;
    agent.totalTokensUsed = 0;
    agent.sessionTokensUsed = 0;
    agent.filesModifiedThisSession = false;
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = false;
    agent.promptSeedInput = '';
    agent.printUserInstructionToChatLog = vi.fn();
    agent.sessionRetryCount = 0;

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);

      const result = await (agent as any).runInstruction('hello');

      expect(result).toBe(true);
      expect(agent.runReactLoop).toHaveBeenCalledTimes(2);
      expect(agent.submitSessionFailureBugReport).toHaveBeenCalledTimes(1);
      expect(agent.sleep).toHaveBeenCalledWith(0, expect.any(AbortSignal));
      expect(agent.injectContinuationMessage).not.toHaveBeenCalled();
      expect(agent.setUIStatus).toHaveBeenCalledWith('Recovering session...');
      expect(agent.sessionRetryCount).toBe(0);
    } finally {
      logSpy.mockRestore();
      restoreStdoutTTY();
      restoreStdinTTY();
      await disposeTestSessionSnapshot(agent.runtime);
    }
  });

  it('ensureStdinReady does not reset raw mode while persistent input owns stdin', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const setRawMode = vi.fn();
    const resume = vi.fn();
    const emitSpy = vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => {});

    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = true;
    (mockInput as any).setRawMode = setRawMode;
    (mockInput as any).isPaused = () => true;
    (mockInput as any).resume = resume;

    agent.persistentInputActiveTurn = true;

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      (agent as any).ensureStdinReady();
      expect(setRawMode).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
    } finally {
      emitSpy.mockRestore();
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('ensureStdinReady does not reset raw mode while Ink renderer is running', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const setRawMode = vi.fn();
    const resume = vi.fn();
    const emitSpy = vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => {});

    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = true;
    (mockInput as any).setRawMode = setRawMode;
    (mockInput as any).isPaused = () => true;
    (mockInput as any).resume = resume;

    agent.persistentInputActiveTurn = false;
    agent.inkRenderer = { isRunning: () => true };

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      (agent as any).ensureStdinReady();
      expect(setRawMode).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
      expect(emitSpy).not.toHaveBeenCalled();
    } finally {
      emitSpy.mockRestore();
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('ensureStdinReady restores cooked mode when persistent input is inactive', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const originalStdin = process.stdin;
    const mockInput = new EventEmitter() as NodeJS.ReadStream;
    const setRawMode = vi.fn((mode: boolean) => {
      (mockInput as any).isRaw = mode;
      return mockInput;
    });
    const resume = vi.fn();
    const emitSpy = vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => {});

    (mockInput as any).isTTY = true;
    (mockInput as any).isRaw = true;
    (mockInput as any).setRawMode = setRawMode;
    (mockInput as any).isPaused = () => true;
    (mockInput as any).resume = resume;

    agent.persistentInputActiveTurn = false;

    Object.defineProperty(process, 'stdin', {
      configurable: true,
      value: mockInput,
    });

    try {
      (agent as any).ensureStdinReady();
      expect(setRawMode).toHaveBeenCalledWith(false);
      expect(resume).toHaveBeenCalled();
      expect(emitSpy).toHaveBeenCalledWith(mockInput);
    } finally {
      emitSpy.mockRestore();
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: originalStdin,
      });
    }
  });

  it('prints submitted user instruction into chat log for non-ink mode', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = false;

    try {
      (agent as any).printUserInstructionToChatLog('build the feature');

      expect(logSpy).toHaveBeenCalledTimes(1);
      const firstArg = String(logSpy.mock.calls[0]?.[0] ?? '');
      expect(firstArg).toContain('› build the feature');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('does not duplicate an Ink instruction that was echoed on submit', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.useInkRenderer = true;
    agent.inkSubmittedInstructionEchoes = ['already visible'];
    agent.inkRenderer = {
      addUserMessage: vi.fn(),
    };

    (agent as any).printUserInstructionToChatLog('already visible');

    expect(agent.inkRenderer.addUserMessage).not.toHaveBeenCalled();
    expect(agent.inkSubmittedInstructionEchoes).toEqual([]);
  });

  it('routes submitted user instruction above composer when terminal regions are active', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const writeAbove = vi.fn();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const originalEnv = process.env.AUTOHAND_TERMINAL_REGIONS;

    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = true;
    agent.persistentInput = { writeAbove };

    try {
      process.env.AUTOHAND_TERMINAL_REGIONS = '1';
      (agent as any).printUserInstructionToChatLog('queued message');
      expect(writeAbove).toHaveBeenCalledTimes(1);
      expect(String(writeAbove.mock.calls[0]?.[0] ?? '')).toContain('› queued message');
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      if (originalEnv === undefined) {
        delete process.env.AUTOHAND_TERMINAL_REGIONS;
      } else {
        process.env.AUTOHAND_TERMINAL_REGIONS = originalEnv;
      }
      logSpy.mockRestore();
    }
  });

  it('classifies whole-message pleasantries as simple chat', () => {
    expect(isSimpleChatInstruction('hello')).toBe(true);
    expect(isSimpleChatInstruction('hey!')).toBe(true);
    expect(isSimpleChatInstruction('good morning')).toBe(true);
    expect(isSimpleChatInstruction('thanks')).toBe(true);
    expect(isSimpleChatInstruction('bye')).toBe(true);
    expect(isSimpleChatInstruction('how are you?')).toBe(true);
    expect(isSimpleChatInstruction('hello there')).toBe(true);
    expect(isSimpleChatInstruction('tell me a joke')).toBe(true);
    expect(isSimpleChatInstruction('tell me a good joke')).toBe(true);
    expect(isSimpleChatInstruction('cool stuff oyu build here')).toBe(true);
    expect(isSimpleChatInstruction('Cool stuff you built here!')).toBe(true);
  });

  it('does not fast-path requests that merely open with a pleasantry', () => {
    // The fast path is anchored: the whole message must be the pleasantry, so
    // a greeting followed by an actual request still goes through the full
    // ReAct loop rather than being answered without tools.
    expect(isSimpleChatInstruction('hello there, fix the tests')).toBe(false);
    expect(isSimpleChatInstruction('tell me a joke and save it')).toBe(false);
    expect(isSimpleChatInstruction('cool stuff, build here')).toBe(false);
    expect(isSimpleChatInstruction('cool stuff you built here. Run tests')).toBe(false);
    expect(isSimpleChatInstruction('say something funny')).toBe(false);
    expect(isSimpleChatInstruction('hi, can you read config.ts')).toBe(false);
  });

  it('does not classify time-sensitive requests as simple chat', () => {
    expect(isSimpleChatInstruction("what's the weather today in lisbon")).toBe(false);
    expect(isSimpleChatInstruction('latest ai news')).toBe(false);
  });

  it('does not classify coding requests as simple chat', () => {
    expect(isSimpleChatInstruction('fix the failing test in parser.ts')).toBe(false);
    expect(isSimpleChatInstruction('search for TODO comments')).toBe(false);
  });

  it('routes casual prompts through runInstruction in interactive loop', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    agent.pendingInkInstructions = [];
    agent.inkRenderer = null;
    agent.useInkRenderer = false;
    agent.persistentInputActiveTurn = false;
    agent.promptSeedInput = '';
    agent.errorLogger = {
      log: vi.fn(async () => {}),
      getLogPath: vi.fn(() => '/tmp/error.log'),
    };
    agent.persistentInput = {
      hasQueued: vi.fn(() => false),
      dequeue: vi.fn(),
      getQueueLength: vi.fn(() => 0),
      getCurrentInput: vi.fn(() => ''),
      stop: vi.fn(),
    };
    agent.promptForInstruction = vi
      .fn()
      .mockResolvedValueOnce('cool work on the ui')
      .mockResolvedValueOnce('/exit');
    agent.ensureInitComplete = vi.fn(async () => {});
    agent.flushMcpStartupSummaryIfPending = vi.fn();
    agent.printUserInstructionToChatLog = vi.fn();
    agent.runInstruction = vi.fn(async () => true);
    agent.ensureStdinReady = vi.fn();
    agent.runtime = {
      config: {
        ui: {
          terminalBell: false,
          showCompletionNotification: false,
        },
        agent: {},
      },
      options: {},
      workspaceRoot: process.cwd(),
    };
    agent.telemetryManager = {
      trackCommand: vi.fn(async () => {}),
      recordInteraction: vi.fn(),
      trackError: vi.fn(async () => {}),
    };
    agent.feedbackManager = {
      shouldPrompt: vi.fn(() => null),
      recordInteraction: vi.fn(),
    };
    agent.hookManager = {
      executeHooks: vi.fn(async () => {}),
    };
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => ({ metadata: { sessionId: 'session-1' }, save: vi.fn(async () => {}) })),
    };
    agent.closeSession = vi.fn(async () => {});
    agent.notificationService = {
      notify: vi.fn(async () => {}),
    };
    agent.autoReportManager = {
      reportError: vi.fn(async () => {}),
    };
    agent.conversation = {
      history: vi.fn(() => []),
    };
    agent.activeProvider = 'openai';
    agent.contextPercentLeft = 100;
    agent.shouldExit = false;
    agent.parseSlashCommand = vi.fn((input: string) => ({ command: input.trim(), args: [] }));
    agent.isSlashCommandSupported = vi.fn(() => true);
    agent.handleSlashCommand = vi.fn(async (cmd: string) => {
      if (cmd === '/exit') {
        agent.shouldExit = true;
        return 'exit';
      }
      return null;
    });

    try {
      await (agent as any).runInteractiveLoop();
      expect(agent.runInstruction).toHaveBeenCalledWith('cool work on the ui');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('sets the mounted Ink renderer idle before waiting for composer input', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const inkSetWorking = vi.fn();
    const uiSetWorking = vi.fn();

    agent.useInkRenderer = true;
    agent.inkRenderer = null;
    agent.ui = {
      setWorking: uiSetWorking,
    };
    agent.initializeUI = vi.fn(async () => {
      agent.inkRenderer = {
        isRunning: () => true,
        hasQueuedInstructions: () => false,
        setWorking: inkSetWorking,
      };
    });
    agent.pendingInkInstructions = [];
    agent.persistentInputActiveTurn = false;
    agent.persistentInput = {
      hasQueued: () => false,
      getCurrentInput: () => '',
      stop: vi.fn(),
    };
    agent.shouldExit = false;
    agent.runtime = {
      workspaceRoot: process.cwd(),
    };
    agent.errorLogger = {
      log: vi.fn(async () => {}),
    };
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => null),
    };
    agent.telemetryManager = {
      endSession: vi.fn(async () => {}),
    };

    Object.defineProperty(agent, 'inkInstructionResolver', {
      configurable: true,
      get: () => null,
      set: () => {
        throw new Error('EPERM idle wait reached');
      },
    });

    await (agent as any).runInteractiveLoop();

    expect(inkSetWorking).toHaveBeenCalledWith(false);
    expect(uiSetWorking).toHaveBeenCalledWith(false);
  });

  it('closes the session before leaving the interactive loop after an exit request', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const closeSession = vi.fn(async () => {});

    agent.useInkRenderer = false;
    agent.shouldExit = true;
    agent.closeSession = closeSession;

    await (agent as any).runInteractiveLoop();

    expect(closeSession).toHaveBeenCalledOnce();
  });

  it('does not print user instruction log in ink renderer mode', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    agent.useInkRenderer = true;
    agent.inkRenderer = {
      addUserMessage: vi.fn(),
    };

    try {
      (agent as any).printUserInstructionToChatLog('do not echo');
      expect(logSpy).not.toHaveBeenCalled();
      expect(agent.inkRenderer.addUserMessage).toHaveBeenCalledWith('do not echo');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('initializes Ink through UIManager instead of creating a second renderer owner', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};
    const renderer = { isRunning: () => true };
    const ui = {
      start: vi.fn(async () => {}),
      setProviderModel: vi.fn(),
      setWorking: vi.fn(),
      getInkRenderer: vi.fn(() => renderer),
    };

    agent.useInkRenderer = true;
    agent.inkRenderer = null;
    agent.ui = ui;
    agent.activeProvider = 'openrouter';
    agent.runtime = {
      config: {
        provider: 'openrouter',
        openrouter: { apiKey: 'test-key', model: 'openrouter/test-model' },
      },
      options: {},
      inkRenderer: null,
    };

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);

      await (agent as any).initializeUI(new AbortController(), vi.fn(), true);

      expect(ui.setProviderModel).toHaveBeenCalledWith('openrouter', 'openrouter/test-model');
      expect(ui.start).toHaveBeenCalledTimes(1);
      expect(ui.setWorking).toHaveBeenCalledWith(true, 'Gathering context...');
      expect(ui.getInkRenderer).toHaveBeenCalled();
      expect(agent.inkRenderer).toBe(renderer);
      expect(agent.runtime.inkRenderer).toBe(renderer);
    } finally {
      restoreStdoutTTY();
      restoreStdinTTY();
    }
  });

  it('syncs the Ink status line from the active provider config', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const ui = { setProviderModel: vi.fn() };

    agent.ui = ui;
    agent.activeProvider = 'openai';
    agent.runtime = {
      config: {
        openai: { apiKey: 'test-key', model: 'gpt-5.1-codex' },
      },
      options: {},
    };

    (agent as any).syncProviderModelStatusLine();

    expect(ui.setProviderModel).toHaveBeenCalledWith('openai', 'gpt-5.1-codex');
  });

  it('syncs the Ink status line with custom provider display name', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const ui = { setProviderModel: vi.fn() };

    agent.ui = ui;
    agent.activeProvider = 'custom:acme';
    agent.runtime = {
      config: {
        provider: 'custom:acme',
        customProviders: {
          acme: {
            id: 'acme',
            displayName: 'Acme AI',
            apiFormat: 'openai-compatible',
            baseUrl: 'https://api.acme.example/v1',
            apiKey: 'acme-key',
            model: 'acme-code-1',
          },
        },
      },
      options: {},
    };

    (agent as any).syncProviderModelStatusLine();

    expect(ui.setProviderModel).toHaveBeenCalledWith('Acme AI', 'acme-code-1');
  });

  it('updates the Ink status line when ACP changes the model', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const ui = { setProviderModel: vi.fn() };

    agent.ui = ui;
    agent.activeProvider = 'openrouter';
    agent.runtime = {
      config: {
        provider: 'openrouter',
        openrouter: { apiKey: 'test-key', model: 'old/model' },
      },
      options: {},
    };
    agent.llm = { setModel: vi.fn() };
    agent.contextOrchestrator = { setModel: vi.fn() };
    agent.emitStatus = vi.fn();

    (agent as any).applyAcpModel('new/model');

    expect(agent.runtime.config.openrouter.model).toBe('new/model');
    expect(ui.setProviderModel).toHaveBeenCalledWith('openrouter', 'new/model');
    expect(agent.llm.setModel).toHaveBeenCalledWith('new/model');
    expect(agent.contextOrchestrator.setModel).toHaveBeenCalledWith('new/model');
    expect(agent.emitStatus).toHaveBeenCalled();
  });

  it.each([undefined, false, true])('wires skills and the explicit full-screen setting (%s) into the Ink composer', (fullScreenMode) => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};

    if (fullScreenMode !== undefined) agent.runtime = { config: { features: { fullScreenMode } } };
    agent.useInkRenderer = true;
    agent.ui = null;
    agent.workspaceFileCollector = {
      getCachedFiles: vi.fn(() => []),
    };
    agent.skillsRegistry = {
      listSkills: vi.fn(() => [
        {
          name: 'code-review',
          description: 'Review code changes',
          isActive: true,
          source: 'autohand-user',
        },
      ]),
    };

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);

      (agent as any).initializeUIManager();

      const options = (agent.ui as any).options;
      expect(options.fullScreenMode).toBe(fullScreenMode !== false);
      expect(options.skillsProvider).toBeTypeOf('function');
      expect(options.skillsProvider()).toEqual([
        {
          name: 'code-review',
          description: 'Review code changes',
          isActive: true,
          source: 'autohand-user',
        },
      ]);
    } finally {
      restoreStdoutTTY();
      restoreStdinTTY();
    }
  });

  it('wires the image manager into Ink composer image detection', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};
    const imageData = Buffer.from('fake-png-data');

    agent.useInkRenderer = true;
    agent.ui = null;
    agent.workspaceFileCollector = {
      getCachedFiles: vi.fn(() => []),
    };
    agent.skillsRegistry = {
      listSkills: vi.fn(() => []),
    };
    agent.imageManager = {
      add: vi.fn(() => 42),
    };

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);

      (agent as any).initializeUIManager();

      const options = (agent.ui as any).options;
      expect(options.onImageDetected).toBeTypeOf('function');
      expect(options.onImageDetected(imageData, 'image/png', 'Screenshot.png')).toBe(42);
      expect(agent.imageManager.add).toHaveBeenCalledWith(
        imageData,
        'image/png',
        'Screenshot.png'
      );
    } finally {
      restoreStdoutTTY();
      restoreStdinTTY();
    }
  });

  it('advances the Ink turn clock while the current activity is still pending', async () => {
    vi.useFakeTimers();
    const baseline = vi.getTimerCount();
    const restoreOut = overrideStreamTTY(process.stdout, true);
    const restoreIn = overrideStreamTTY(process.stdin, true);
    const renderer = new InkRenderer({ onInstruction: vi.fn(), onEscape: vi.fn(), onCtrlC: vi.fn() });
    const host = {
      ui: null as { options: Pick<InkUIManagerOptions, 'onWorkingSpinnerFrame'> } | null,
      runtime: { options: { bare: true }, config: {} }, useInkRenderer: true,
      taskStartedAt: Date.now(), inkRenderer: renderer,
    };
    let timerCountAfterUnmount: number;
    let screen: ReturnType<typeof render> | undefined;
    try {
      initializeAgentUIManager(host);
      const row = () => React.createElement(ThemeProvider, null, React.createElement(StatusLine, {
        ...renderer.getState(), onSpinnerFrame: host.ui?.options.onWorkingSpinnerFrame,
      }));
      renderer.setWorking(true, 'Gathering context...');
      renderer.setElapsed('0m 00s');
      screen = render(row());
      renderer.setStatus('Running specialist ui-ux-tester...');
      await vi.advanceTimersByTimeAsync(2100);
      screen.rerender(row());
      await vi.advanceTimersByTimeAsync(50);
      expect(stripVTControlCharacters(screen.lastFrame() ?? '')).toContain('Running specialist ui-ux-tester... · (0m 02s)');

      renderer.setStatus('Working...');
      const command = renderer.startLiveCommand('npm test');
      await vi.advanceTimersByTimeAsync(2000);
      screen.rerender(row());
      await vi.advanceTimersByTimeAsync(50);
      expect(stripVTControlCharacters(screen.lastFrame() ?? '')).toContain('Working... · (0m 04s)');
      renderer.finishLiveCommand(command, true);
    } finally {
      screen?.unmount();
      await renderer.stop();
      restoreIn();
      restoreOut();
      await vi.advanceTimersByTimeAsync(100);
      timerCountAfterUnmount = vi.getTimerCount();
      vi.useRealTimers();
    }
    expect(timerCountAfterUnmount).toBe(baseline);
  });

  it('wires the status-row spinner frames into the terminal tab title', () => {
    const agent = Object.create(AutohandAgent.prototype) as unknown as {
      useInkRenderer: boolean;
      ui: { options: { onWorkingSpinnerFrame?: (frame: number) => void } } | null;
      workspaceFileCollector: { getCachedFiles: () => string[] };
      skillsRegistry: { listSkills: () => unknown[] };
      terminalTitle: { setFrame: ReturnType<typeof vi.fn> };
      initializeUIManager(): void;
    };
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};
    agent.useInkRenderer = true;
    agent.ui = null;
    agent.workspaceFileCollector = { getCachedFiles: vi.fn(() => []) };
    agent.skillsRegistry = { listSkills: vi.fn(() => []) };
    agent.terminalTitle = { setFrame: vi.fn() };

    try {
      restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
      restoreStdinTTY = overrideStreamTTY(process.stdin, true);
      agent.initializeUIManager();
      const options = agent.ui?.options;
      expect(options?.onWorkingSpinnerFrame).toBeTypeOf('function');
      options?.onWorkingSpinnerFrame?.(7);
      expect(agent.terminalTitle.setFrame).toHaveBeenCalledWith(7);
    } finally {
      restoreStdoutTTY();
      restoreStdinTTY();
    }
  });

  it('handleInkSubmittedInstruction executes shell commands immediately instead of queueing them', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.inkRenderer = {
      addQueuedInstruction: vi.fn(),
    };
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).handleInkSubmittedInstruction('!bun run proof');

    expect(agent.executeImmediateShellCommandForInk).toHaveBeenCalledWith('bun run proof');
    expect(agent.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
  });

  it('handleInkSubmittedInstruction still queues normal text', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.inkRenderer = {
      addQueuedInstruction: vi.fn(),
    };
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).handleInkSubmittedInstruction('regular task');

    expect(agent.inkRenderer.addQueuedInstruction).toHaveBeenCalledWith('regular task');
    expect(agent.executeImmediateShellCommandForInk).not.toHaveBeenCalled();
  });

  it('handleInkSubmittedInstruction echoes idle Ink text before queue processing', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.isInstructionActive = false;
    agent.inkRenderer = {
      addQueuedInstruction: vi.fn(),
      addUserMessage: vi.fn(),
      isRunning: vi.fn(() => true),
    };
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).handleInkSubmittedInstruction('regular task');

    expect(agent.inkRenderer.addUserMessage).toHaveBeenCalledWith('regular task');
    expect(agent.inkRenderer.addQueuedInstruction).toHaveBeenCalledWith('regular task');
    expect(agent.inkRenderer.addUserMessage.mock.invocationCallOrder[0]).toBeLessThan(
      agent.inkRenderer.addQueuedInstruction.mock.invocationCallOrder[0]
    );
  });

  it('handleInkSubmittedInstruction keeps active-turn input in the queue instead of the chat log', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.isInstructionActive = true;
    agent.inkRenderer = {
      addQueuedInstruction: vi.fn(),
      addUserMessage: vi.fn(),
      isRunning: vi.fn(() => true),
    };
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).handleInkSubmittedInstruction('queued while working');

    expect(agent.inkRenderer.addQueuedInstruction).toHaveBeenCalledWith('queued while working');
    expect(agent.inkRenderer.addUserMessage).not.toHaveBeenCalled();
  });

  it('handleInkSubmittedInstruction shows deep research status immediately during an active turn', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.isInstructionActive = true;
    agent.inkRenderer = {
      addQueuedInstruction: vi.fn(),
      addUserMessage: vi.fn(),
      addAssistantMessage: vi.fn(),
      isRunning: vi.fn(() => true),
    };
    agent.handleSlashCommand = vi.fn(async () => 'State: Running\nProgress: 2/6 completed');

    await (agent as any).handleInkSubmittedInstruction('/deep-search status');

    expect(agent.handleSlashCommand).toHaveBeenCalledWith('/deep-search', ['status']);
    expect(agent.inkRenderer.addUserMessage).toHaveBeenCalledWith('/deep-search status');
    expect(agent.inkRenderer.addAssistantMessage).toHaveBeenCalledWith(
      'State: Running\nProgress: 2/6 completed',
      false,
    );
    expect(agent.inkRenderer.addQueuedInstruction).not.toHaveBeenCalled();
  });

  it('does not force PTY for immediate Ink shell commands', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.inkRenderer = null;
    expect((agent as any).shouldPreferPtyForImmediateShellCommands()).toBe(false);

    agent.inkRenderer = {
      startLiveCommand: vi.fn(),
      appendLiveCommandOutput: vi.fn(),
      finishLiveCommand: vi.fn(),
    };
    expect((agent as any).shouldPreferPtyForImmediateShellCommands()).toBe(false);
  });

  it('executes immediate Ink shell commands through the non-PTY streaming path', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    let restoreStdoutTTY: () => void = () => {};
    let restoreStdinTTY: () => void = () => {};
    const commandId = 'live-command-test';

    restoreStdoutTTY = overrideStreamTTY(process.stdout, true);
    restoreStdinTTY = overrideStreamTTY(process.stdin, true);
    setNodePtyLoaderForTests(async () => {
      throw new Error('node-pty should not be loaded for immediate Ink shell commands');
    });

    agent.runtime = {
      workspaceRoot: process.cwd(),
    };
    agent.inkRenderer = {
      startLiveCommand: vi.fn(() => commandId),
      appendLiveCommandOutput: vi.fn(),
      finishLiveCommand: vi.fn(),
    };

    try {
      const result = await (agent as any).executeImmediateShellCommandForInk('pwd');

      expect(result.success).toBe(true);
      expect(agent.inkRenderer.startLiveCommand).toHaveBeenCalledWith('! pwd');
      const stdoutChunk = String(agent.inkRenderer.appendLiveCommandOutput.mock.calls[0]?.[2] ?? '').trim();
      expect(agent.inkRenderer.appendLiveCommandOutput).toHaveBeenCalledWith(
        commandId,
        'stdout',
        expect.any(String)
      );
      expect(stdoutChunk.toLowerCase()).toBe(process.cwd().toLowerCase());
      expect(agent.inkRenderer.finishLiveCommand).toHaveBeenCalledWith(commandId, true, undefined, 'user');
    } finally {
      setNodePtyLoaderForTests();
      restoreStdoutTTY();
      restoreStdinTTY();
    }
  });

  it('routes immediate shell commands to the composer executor when Ink is disabled', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.inkRenderer = null;
    agent.executeImmediateShellCommandForComposer = vi.fn(async () => {});
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).executeImmediateShellCommand('git status', {
      persistentInputActiveTurn: true,
      terminalRegionsDisabled: false,
      writeAbove: vi.fn(),
    });

    expect(agent.executeImmediateShellCommandForComposer).toHaveBeenCalledWith('git status', expect.any(Object));
    expect(agent.executeImmediateShellCommandForInk).not.toHaveBeenCalled();
  });

  it('routes immediate shell commands to the Ink live block when Ink is enabled', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    agent.inkRenderer = {
      startLiveCommand: vi.fn(),
      appendLiveCommandOutput: vi.fn(),
      finishLiveCommand: vi.fn(),
    };
    agent.executeImmediateShellCommandForComposer = vi.fn(async () => {});
    agent.executeImmediateShellCommandForInk = vi.fn(async () => {});

    await (agent as any).executeImmediateShellCommand('git status');

    expect(agent.executeImmediateShellCommandForInk).toHaveBeenCalledWith('git status');
    expect(agent.executeImmediateShellCommandForComposer).not.toHaveBeenCalled();
  });

  it('buildToolLoopCallSignature is stable for key and call ordering', () => {
    const first = buildToolLoopCallSignature([
      { id: '1', tool: 'git_log', args: { max_count: 1, oneline: true } },
      { id: '2', tool: 'find_grep', args: { query: 'TODO', path: 'src' } },
    ]);
    const second = buildToolLoopCallSignature([
      { id: '2', tool: 'find_grep', args: { path: 'src', query: 'TODO' } },
      { id: '1', tool: 'git_log', args: { oneline: true, max_count: 1 } },
    ]);
    expect(first).toBe(second);
  });

  it('buildSystemPrompt teaches the right tool-choice rubric for discovery and shell usage', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.runtime = {
      options: {},
      workspaceRoot: process.cwd(),
      config: {},
    };
    agent.toolManager = {
      listDefinitions: vi.fn(() => [{
        name: 'find_grep',
        description: 'Search code, symbols, and matching context in the workspace',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Text or pattern to find' },
          },
          required: ['query']
        }
      }]),
    };
    agent.memoryManager = {
      getContextMemories: vi.fn(async () => ''),
    };
    agent.loadInstructionFiles = vi.fn(async () => []);
    agent.skillsRegistry = {
      listSkills: vi.fn(() => []),
      getActiveSkills: vi.fn(() => []),
    };
    agent.teamManager = {
      getTeam: vi.fn(() => null),
    };

    const prompt = await (agent as any).buildSystemPrompt();

    expect(prompt).toContain('Use `fff_find` for file path discovery.');
    expect(prompt).toContain('Use `find_grep` for content/code discovery.');
    expect(prompt).toContain('Use `fff_find` first when you need file discovery by filename, extension, or path pattern.');
    expect(prompt).toContain('Use `find_grep` as the default code discovery tool for content, symbols, imports, and regex lookup.');
    expect(prompt).toContain('Use `read_file` after search identifies the exact file or region you need.');
    expect(prompt).toContain('Prefer dedicated file tools (`fff_find`, `find_grep`, `read_file`, `git_status`, `git_diff`) over `run_command` whenever they can accomplish the task.');
    expect(prompt).toContain('The legacy tools `search`, `search_with_context`, and `semantic_search` are compatibility aliases');
    expect(prompt).toContain('File discovery: `fff_find(query="**/*.test.ts")`');
    expect(prompt).toContain('Content search: `find_grep(query="UserController")`');
    expect(prompt).not.toContain('Legacy glob:');
    expect(prompt).not.toContain('Legacy find:');
    expect(prompt).toContain('Prefer dedicated tools over `run_command` whenever a dedicated tool exists.');
    expect(prompt).toContain('If the user mentions a directory or path outside the current workspace scope, proactively call `request_directory_access` to request access');
    expect(prompt).toContain('Do not use `run_command` as a workaround for directory access');
    expect(prompt).toContain('{"tool": "run_command", "args": {"command": "npm test"}}');
    expect(prompt).toContain('{"tool": "run_command", "args": {"command": "bun run build"}}');
    expect(prompt).toContain('{"tool": "run_command", "args": {"command": "git status"}}');
    expect(prompt).toContain('If independent tool calls do not depend on each other, batch them in the same response.');
    expect(prompt).toContain('If the user needs to run an interactive shell command themselves, tell them to use `! <command>`');
  });

  it('runReactLoop breaks repeated identical tool loops and emits fallback response', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const spinner = {
      isSpinning: true,
      text: '',
      start: vi.fn(function (this: any) {
        this.isSpinning = true;
        return this;
      }),
      stop: vi.fn(function (this: any) {
        this.isSpinning = false;
        return this;
      }),
    };
    const addSystemNote = vi.fn();
    const emitSpy = vi.fn();
    const executeTools = vi.fn(async () => [{
      tool: 'git_log',
      success: false,
      error: 'Tool failed: blocked',
    }]);
    const llmComplete = vi.fn(async () => ({
      id: 'id-1',
      created: Date.now(),
      content: '',
      raw: {},
    }));

    agent.runtime = {
      spinner,
      config: {
        agent: { maxIterations: 20, debug: false },
        ui: { showThinking: false },
      },
      options: { model: 'test-model' },
      workspaceRoot: process.cwd(),
    };
    agent.conversation = {
      history: vi.fn(() => []),
      addMessage: vi.fn(),
      addSystemNote,
    };
    agent.llm = { complete: llmComplete };
    agent.toolManager = {
      toFunctionDefinitions: vi.fn(() => []),
      listToolNames: vi.fn(() => []),
      unregister: vi.fn(() => true),
      execute: executeTools,
    };
    agent.contextCompactionEnabled = false;
    agent.contextOrchestrator = {
      setModel: vi.fn(),
      prepareRequest: vi.fn(async () => ({
        messages: [],
        tools: [],
        usage: { totalTokens: 0, usagePercent: 0, isWarning: false, isCritical: false, isExceeded: false },
        wasCropped: false,
        croppedCount: 0,
      })),
      isEnabled: vi.fn(() => false),
      checkMidTurnCompaction: vi.fn(async () => false),
      handleOverflow: vi.fn(async () => ({ messages: [], usage: {}, croppedCount: 0 })),
    };
    agent.updateContextUsage = vi.fn();
    agent.getMessagesWithImages = vi.fn(() => []);
    agent.getReactionParser = vi.fn(() => ({
      parseAssistantResponse: vi.fn(() => ({
        thought: 'Retrying',
        reflection: 'The git log output shows the same commits as before, no new changes detected',
        toolCalls: [{ id: 'call-1', tool: 'git_log', args: { max_count: 1, oneline: true } }],
      })),
    }));
    agent.saveAssistantMessage = vi.fn(async () => {});
    agent.saveToolMessage = vi.fn(async () => {});
    agent.startStatusUpdates = vi.fn();
    agent.stopStatusUpdates = vi.fn();
    agent.forceRenderSpinner = vi.fn();
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => ({ metadata: { sessionId: 'session-1' } })),
    };
    agent.projectManager = {
      recordSuccess: vi.fn(async () => {}),
      recordFailure: vi.fn(async () => {}),
    };
    agent.activityIndicator = { getVerb: vi.fn(() => 'Working'), getTip: vi.fn(() => 'Tip'), next: vi.fn() };
    agent.contextPercentLeft = 100;
    agent.queueInput = '';
    agent.totalTokensUsed = 0;
    agent.sessionTokensUsed = 0;
    agent.searchQueries = [];
    agent.executedActionNames = [];
    agent.persistentInputActiveTurn = false;
    agent.inkRenderer = null;
    agent.outputListener = emitSpy;

    try {
      await expect((agent as any).runReactLoop(new AbortController()))
        .resolves.toEqual({ status: 'incomplete', reason: 'provider_response' });
      expect(executeTools).toHaveBeenCalledTimes(3);
      expect(addSystemNote).toHaveBeenCalledWith(expect.stringContaining('Critical Loop Guard'));
      expect(emitSpy).toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        content: expect.stringContaining('Repeated tool calls stopped without progress.'),
      }));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('promptForInstruction does not block on startup suggestion', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    // Simulate a slow startup suggestion that takes 10 seconds
    agent.pendingSuggestion = new Promise<void>((resolve) => {
      setTimeout(resolve, 10_000);
    });
    agent.isStartupSuggestion = true;
    agent.suggestionEngine = {
      getSuggestion: () => null,
      clear: vi.fn(),
    };
    agent.formatStatusLine = vi.fn(() => ({ left: '', right: '' }));
    agent.promptSeedInput = '';
    agent.workspaceFileCollector = {
      getCachedFiles: () => [],
      collectWorkspaceFiles: vi.fn(async () => {}),
    };

    // Startup suggestion should NOT block the prompt at all.
    // The prompt must appear instantly (within one tick).
    void (agent as any).promptForInstruction([], []).catch(() => {});

    // After a single tick, pendingSuggestion should already be cleared
    // because startup skips the await entirely.
    await new Promise((r) => setTimeout(r, 50));
    expect(agent.pendingSuggestion).toBeNull();
    expect(agent.isStartupSuggestion).toBe(false);
  });

  it('promptForInstruction clears pendingSuggestion immediately (lazy provider pattern)', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    // Simulate a slow turn suggestion (10s) — with lazy provider,
    // the prompt doesn't block waiting for it.
    agent.pendingSuggestion = new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 10_000);
    });
    agent.isStartupSuggestion = false; // turn, not startup
    agent.suggestionEngine = {
      getSuggestion: () => null,
      clear: vi.fn(),
    };
    agent.formatStatusLine = vi.fn(() => ({ left: '', right: '' }));
    agent.promptSeedInput = '';
    agent.workspaceFileCollector = {
      getCachedFiles: () => [],
      collectWorkspaceFiles: vi.fn(async () => {}),
    };

    // Start promptForInstruction — it captures pendingSuggestion and clears it immediately
    void (agent as any).promptForInstruction([], []).catch(() => {});

    // pendingSuggestion should be nulled right away (no 3s wait)
    await new Promise((r) => setImmediate(r));
    expect(agent.pendingSuggestion).toBeNull();

    // The suggestion engine should NOT be eagerly cleared — the lazy provider
    // reads getSuggestion() on each render cycle, so clear() is not called here.
    expect(agent.suggestionEngine.clear).not.toHaveBeenCalled();
  });

  it('routes completion summary through writeAbove when persistent input is kept for next turn', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const writeAboveCalls: string[] = [];

    agent.taskStartedAt = Date.now() - 2000;
    agent.sessionTokensUsed = 0;
    agent.totalTokensUsed = 5000;
    agent.useInkRenderer = false;
    agent.inkRenderer = null;
    agent.pendingInkInstructions = [];
    agent.persistentInputActiveTurn = true;
    agent.persistentInput = {
      hasQueued: () => true,
      getCurrentInput: () => '',
      getQueueLength: () => 1,
      writeAbove: (text: string) => writeAboveCalls.push(text),
      stop: vi.fn(),
    };

    // Spy on console.log to verify it is NOT used
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Call the completion summary logic directly:
    // When persistentInputActiveTurn is true and hasQueued() returns true,
    // keepPersistentInputForNextTurn is true, so regions stay active.
    // The completion message must go through writeAbove, not console.log.
    const keepPersistentInputForNextTurn =
      agent.persistentInputActiveTurn &&
      (agent.persistentInput.hasQueued() || agent.persistentInput.getCurrentInput().trim().length > 0);

    expect(keepPersistentInputForNextTurn).toBe(true);

    // Simulate the completion summary output path
    (agent as any).printCompletionSummary(keepPersistentInputForNextTurn);

    // Should have used writeAbove, not console.log
    expect(writeAboveCalls.length).toBe(1);
    expect(writeAboveCalls[0]).toContain('Completed in');
    expect(writeAboveCalls[0]).toContain('used');

    // console.log should NOT have been called with the completion message
    const completionCalls = consoleLogSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('Completed in')
    );
    expect(completionCalls).toHaveLength(0);

    consoleLogSpy.mockRestore();
  });

  it('uses console.log for completion summary when persistent input is stopped', () => {
    const agent = Object.create(AutohandAgent.prototype) as any;

    agent.taskStartedAt = Date.now() - 2000;
    agent.sessionTokensUsed = 0;
    agent.totalTokensUsed = 5000;
    agent.useInkRenderer = false;
    agent.inkRenderer = null;
    agent.pendingInkInstructions = [];
    agent.persistentInput = {
      getQueueLength: () => 0,
      writeAbove: vi.fn(),
    };

    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    // keepPersistentInputForNextTurn is false — regions are torn down
    (agent as any).printCompletionSummary(false);

    // Should have used console.log
    const completionCalls = consoleLogSpy.mock.calls.filter(
      (args) => typeof args[0] === 'string' && args[0].includes('Completed in')
    );
    expect(completionCalls).toHaveLength(1);

    // writeAbove should NOT have been called
    expect(agent.persistentInput.writeAbove).not.toHaveBeenCalled();

    consoleLogSpy.mockRestore();
  });

  it('closeSession awaits async cleanup before telemetry shutdown', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    let resolveDisconnect!: () => void;
    let resolveHooks!: () => void;
    let resolveSync!: () => void;
    let resolveEnd!: () => void;
    let resolveTeamShutdown!: () => void;

    const disconnectAll = vi.fn(
      () => new Promise<void>((resolve) => { resolveDisconnect = resolve; })
    );
    const executeHooks = vi.fn(
      () => new Promise<void>((resolve) => { resolveHooks = resolve; })
    );
    const syncSession = vi.fn(
      () => new Promise<void>((resolve) => { resolveSync = resolve; })
    );
    const endSession = vi.fn(
      () => new Promise<void>((resolve) => { resolveEnd = resolve; })
    );
    const shutdown = vi.fn(async () => {});
    const shutdownTeam = vi.fn(
      () => new Promise<void>((resolve) => { resolveTeamShutdown = resolve; })
    );
    const shutdownRepeats = vi.fn();
    const startedAt = new Date('2026-05-13T10:00:00.000Z').getTime();
    const endedAt = new Date('2026-05-13T10:01:30.000Z').getTime();
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(endedAt);

    agent.sessionStartedAt = startedAt;
    agent.runtime = { workspaceRoot: process.cwd() };
    agent.persistentInput = { dispose: vi.fn() };
    agent.mcpManager = { disconnectAll };
    agent.teamManager = { shutdown: shutdownTeam };
    agent.repeatManager = { shutdown: shutdownRepeats };
    agent.hookManager = { executeHooks };
    agent.telemetryManager = { syncSession, endSession, shutdown };
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => ({
        metadata: { sessionId: 'session-123' },
        getMessages: () => [
          { role: 'user', content: 'hello', timestamp: new Date().toISOString() },
        ],
      })),
      closeSession: vi.fn(async () => {}),
    };

    const closePromise = Promise.all([
      agent.shutdown(),
      agent.shutdown(),
    ]);
    await waitForAssertion(() => {
      expect(disconnectAll).toHaveBeenCalledTimes(1);
      expect(executeHooks).toHaveBeenCalledTimes(1);
      expect(syncSession).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
      expect(shutdownTeam).toHaveBeenCalledTimes(1);
      expect(shutdownRepeats).toHaveBeenCalledTimes(1);
    });
    expect(syncSession).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({
        workspaceRoot: process.cwd(),
        startTime: '2026-05-13T10:00:00.000Z',
        endTime: '2026-05-13T10:01:30.000Z',
        durationSeconds: 90,
      }),
    }));
    expect(shutdown).not.toHaveBeenCalled();

    resolveDisconnect();
    resolveHooks();
    resolveSync();
    resolveEnd();
    resolveTeamShutdown();
    await closePromise;

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(agent.sessionManager.closeSession).toHaveBeenCalledTimes(1);
    expect(syncSession.mock.invocationCallOrder[0]).toBeLessThan(shutdown.mock.invocationCallOrder[0]);
    expect(endSession.mock.invocationCallOrder[0]).toBeLessThan(shutdown.mock.invocationCallOrder[0]);
    dateNowSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('continues resource teardown when persisting the session fails', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    agent.runtime = { workspaceRoot: process.cwd() };
    agent.persistentInput = { dispose: vi.fn() };
    agent.repeatManager = { shutdown: vi.fn() };
    agent.teamManager = { shutdown: vi.fn(async () => {}) };
    agent.mcpManager = { disconnectAll: vi.fn(async () => {}) };
    agent.hookManager = { executeHooks: vi.fn(async () => {}) };
    agent.telemetryManager = {
      syncSession: vi.fn(async () => {}),
      endSession: vi.fn(async () => {}),
      shutdown: vi.fn(async () => {}),
    };
    agent.sessionStartedAt = Date.now() - 1000;
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => ({
        metadata: { sessionId: 'session-save-failure' },
        getMessages: () => [],
      })),
      closeSession: vi.fn().mockRejectedValue(new Error('disk unavailable')),
    };

    await expect(agent.shutdown()).rejects.toThrow('disk unavailable');

    expect(agent.repeatManager.shutdown).toHaveBeenCalledTimes(1);
    expect(agent.teamManager.shutdown).toHaveBeenCalledTimes(1);
    expect(agent.mcpManager.disconnectAll).toHaveBeenCalledTimes(1);
    expect(agent.telemetryManager.shutdown).toHaveBeenCalledTimes(1);
    logSpy.mockRestore();
  });

  it('closeSession tears down the active Ink composer before printing exit output', async () => {
    const agent = Object.create(AutohandAgent.prototype) as any;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const inkStop = vi.fn();
    const inkRenderer = {
      hasQueuedInstructions: vi.fn(() => false),
      stop: inkStop,
    };

    agent.inkRenderer = inkRenderer;
    agent.runtime = { workspaceRoot: process.cwd(), inkRenderer };
    agent.pendingInkInstructions = [];
    agent.persistentInput = { dispose: vi.fn() };
    agent.mcpManager = { disconnectAll: vi.fn(async () => {}) };
    agent.hookManager = { executeHooks: vi.fn(async () => {}) };
    agent.telemetryManager = {
      syncSession: vi.fn(async () => {}),
      endSession: vi.fn(async () => {}),
      shutdown: vi.fn(async () => {}),
    };
    agent.sessionStartedAt = Date.now() - 1000;
    agent.sessionManager = {
      getCurrentSession: vi.fn(() => ({
        metadata: { sessionId: 'session-123' },
        getMessages: () => [
          { role: 'user', content: 'hello', timestamp: new Date().toISOString() },
        ],
      })),
      closeSession: vi.fn(async () => {}),
    };

    try {
      await (agent as any).closeSession();

      expect(inkStop).toHaveBeenCalledTimes(1);
      expect(agent.inkRenderer).toBeNull();
      expect(agent.runtime.inkRenderer).toBeUndefined();
      expect(inkStop.mock.invocationCallOrder[0]).toBeLessThan(
        logSpy.mock.invocationCallOrder[0]
      );
    } finally {
      logSpy.mockRestore();
    }
  });
});
