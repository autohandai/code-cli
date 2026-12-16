/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  initializeAgentManagers,
  shutdownAgentRuntimeResources,
  type AgentLifecycleHost,
} from '../../../src/core/agent/AgentLifecycleRunner.js';
import { switchAgentWorkspaceContext } from '../../../src/core/agent/AgentCommandRuntime.js';
import { MentionResolver } from '../../../src/core/agent/MentionResolver.js';
import { WorkspaceFileCollector } from '../../../src/core/agent/WorkspaceFileCollector.js';
import type { GitIgnoreParser } from '../../../src/utils/gitIgnore.js';
import {
  AgentUI,
  createInitialUIState,
  type AgentUIProps,
  type AgentUIState,
} from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';

interface FakeGitProcess {
  proc: ChildProcess;
  emitter: EventEmitter;
  stdout: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
}

function createFakeGitProcess(): FakeGitProcess {
  const emitter = new EventEmitter();
  const stdout = new EventEmitter();
  const kill = vi.fn().mockReturnValue(true);
  const proc = Object.assign(emitter, {
    stdout,
    kill,
  }) as unknown as ChildProcess;
  return { proc, emitter, stdout, kill };
}

function createIgnoreFilter(
  predicate: (file: string) => boolean = () => false,
): GitIgnoreParser {
  return {
    isIgnored: predicate,
  } as unknown as GitIgnoreParser;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildAgentUIElement(
  state: AgentUIState,
  props: Partial<AgentUIProps> = {},
): React.ReactElement {
  return React.createElement(
    I18nProvider,
    null,
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(AgentUI, {
        state,
        onInstruction: vi.fn(),
        onEscape: vi.fn(),
        onCtrlC: vi.fn(),
        ...props,
      }),
    ),
  );
}

const tempRoots: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) {
      await fs.remove(dir);
    }
  }
});

describe('Deferred workspace file scan', () => {
  it('completes initializeAgentManagers without calling or awaiting workspaceFileCollector in normal and bare modes', async () => {
    const stalledScan = vi.fn(() => new Promise<string[]>(() => {}));
    const createHost = (bare: boolean): AgentLifecycleHost => ({
      runtime: { options: { bare } },
      getParallelismLimit: () => 4,
      sessionManager: { initialize: vi.fn(async () => {}) },
      projectManager: { initialize: vi.fn(async () => {}) },
      memoryManager: { initialize: vi.fn(async () => {}) },
      skillsRegistry: { initialize: vi.fn(async () => {}) },
      hookManager: { initialize: vi.fn(async () => {}) },
      workspaceFileCollector: { collectWorkspaceFiles: stalledScan },
    });

    const normalHost = createHost(false);
    await initializeAgentManagers(normalHost);
    expect(normalHost.sessionManager.initialize).toHaveBeenCalledTimes(1);
    expect(normalHost.projectManager.initialize).toHaveBeenCalledTimes(1);
    expect(normalHost.memoryManager.initialize).toHaveBeenCalledTimes(1);
    expect(normalHost.skillsRegistry.initialize).toHaveBeenCalledTimes(1);
    expect(normalHost.hookManager.initialize).toHaveBeenCalledTimes(1);
    expect(stalledScan).not.toHaveBeenCalled();

    const bareHost = createHost(true);
    await initializeAgentManagers(bareHost);
    expect(bareHost.sessionManager.initialize).toHaveBeenCalledTimes(1);
    expect(bareHost.skillsRegistry.initialize).toHaveBeenCalledTimes(1);
    expect(bareHost.projectManager.initialize).not.toHaveBeenCalled();
    expect(stalledScan).not.toHaveBeenCalled();
  });

  it('aborts an in-flight git ls-files scan on setWorkspace and notifies listeners safely', async () => {
    vi.useFakeTimers();
    const filterA = createIgnoreFilter();
    const filterB = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-a', filterA);

    const fakeA = createFakeGitProcess();
    const fakeB = createFakeGitProcess();
    const spawnSpy = vi
      .spyOn(collector as unknown as { spawnGitLsFiles: (root: string) => ChildProcess }, 'spawnGitLsFiles')
      .mockReturnValueOnce(fakeA.proc)
      .mockReturnValueOnce(fakeB.proc);

    const throwingListener = vi.fn(() => {
      throw new Error('listener failure');
    });
    const listener = vi.fn();
    const unsubThrowing = collector.subscribe(throwingListener);
    const unsub = collector.subscribe(listener);

    const scanA = collector.collectWorkspaceFiles();
    expect(spawnSpy).toHaveBeenCalledTimes(1);

    // Switching workspace immediately kills stalled git ls-files and notifies listeners.
    collector.setWorkspace('/repo-b', filterB);
    expect(fakeA.kill).toHaveBeenCalledWith('SIGKILL');
    expect(await scanA).toEqual([]);
    expect(throwingListener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(collector.getCachedFiles()).toEqual([]);

    // Emitting close on killed child releases killAfter's watchdog timer.
    fakeA.emitter.emit('close', null);
    expect(vi.getTimerCount()).toBe(0);

    // Unsubscribing stops future notifications.
    unsubThrowing();

    // New scan for workspace B publishes and notifies remaining listener.
    const scanB = collector.collectWorkspaceFiles();
    fakeB.stdout.emit('data', Buffer.from('src/workspace-b.ts\n', 'utf8'));
    fakeB.emitter.emit('close', 0);

    expect(await scanB).toEqual(['src/workspace-b.ts']);
    expect(collector.getCachedFiles()).toEqual(['src/workspace-b.ts']);
    expect(throwingListener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    unsub();
  });

  it('aborts active git ls-files scan on dispose, clears listeners, and leaves zero timers', async () => {
    vi.useFakeTimers();
    const collector = new WorkspaceFileCollector('/repo-dispose', createIgnoreFilter());
    const fake = createFakeGitProcess();
    vi.spyOn(
      collector as unknown as { spawnGitLsFiles: (root: string) => ChildProcess },
      'spawnGitLsFiles',
    ).mockReturnValue(fake.proc);

    const listener = vi.fn();
    collector.subscribe(listener);

    const pending = collector.collectWorkspaceFiles();
    collector.dispose();

    expect(fake.kill).toHaveBeenCalledWith('SIGKILL');
    expect(await pending).toEqual([]);
    expect(listener).not.toHaveBeenCalled();

    // Late stdout/close after dispose must not publish or notify.
    fake.stdout.emit('data', Buffer.from('late.ts\n', 'utf8'));
    fake.emitter.emit('close', 0);
    expect(collector.getCachedFiles()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('disposes workspaceFileCollector and releases workspaceFilesUnsubscribe on runtime shutdown', async () => {
    const unsubscribe = vi.fn();
    const dispose = vi.fn();
    const host: AgentLifecycleHost = {
      pendingInkInstructions: [],
      workspaceFilesUnsubscribe: unsubscribe,
      workspaceFileCollector: { dispose },
      runtime: { isRpcMode: true },
    };

    await shutdownAgentRuntimeResources(host);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(host.workspaceFilesUnsubscribe).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('kicks off a non-blocking warm scan in switchAgentWorkspaceContext when Ink is running', async () => {
    const setWorkspace = vi.fn();
    const collectWorkspaceFiles = vi.fn(() => new Promise<string[]>(() => {}));
    const host = {
      runtime: { workspaceRoot: '/repo-a' },
      memoryManager: { setWorkspace: vi.fn() },
      hookManager: { setWorkspaceRoot: vi.fn() },
      files: { setWorkspaceRoot: vi.fn() },
      persistentInput: { setWorkspaceRoot: vi.fn() },
      ignoreFilter: createIgnoreFilter(),
      workspaceFileCollector: { setWorkspace, collectWorkspaceFiles },
      skillsRegistry: { setWorkspace: vi.fn(async () => {}) },
      inkRenderer: { isRunning: () => true },
    };

    await switchAgentWorkspaceContext(host, '/repo-b');

    expect(setWorkspace).toHaveBeenCalledWith('/repo-b', expect.anything());
    expect(collectWorkspaceFiles).toHaveBeenCalledTimes(1);
  });

  it('refreshes an early @ file mention dropdown in AgentUI when background scan results arrive', async () => {
    const collector = new WorkspaceFileCollector('/repo-late', createIgnoreFilter());
    const fake = createFakeGitProcess();
    vi.spyOn(
      collector as unknown as { spawnGitLsFiles: (root: string) => ChildProcess },
      'spawnGitLsFiles',
    ).mockReturnValue(fake.proc);

    const filesProvider = () => collector.getCachedFiles();
    let uiState: AgentUIState = createInitialUIState();

    const { stdin, lastFrame, rerender } = render(
      buildAgentUIElement(uiState, { filesProvider }),
    );
    await wait(30);

    // Start background scan (stalled).
    const scanPromise = collector.collectWorkspaceFiles();

    // Wire subscriber just like AgentUIRuntime -> InkRenderer.refreshWorkspaceFiles().
    const unsubscribe = collector.subscribe(() => {
      uiState = {
        ...uiState,
        workspaceFilesVersion: (uiState.workspaceFilesVersion ?? 0) + 1,
      };
      rerender(buildAgentUIElement(uiState, { filesProvider }));
    });

    // User types "@" before git ls-files finishes: no file suggestions yet.
    stdin.write('@');
    await wait(30);
    expect(lastFrame()).not.toContain('late-arrival.ts');

    // Background scan resolves and publishes files.
    fake.stdout.emit('data', Buffer.from('src/late-arrival.ts\nsrc/other.ts\n', 'utf8'));
    fake.emitter.emit('close', 0);
    await scanPromise;
    await wait(30);

    // Without any extra keystroke, the @ dropdown refreshes with the newly arrived file.
    expect(lastFrame()).toContain('late-arrival.ts');
    unsubscribe();
  });

  it('awaits the in-flight scan for file-dependent MentionResolver requests and sees the active workspace', async () => {
    const workspaceA = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-scan-a-'));
    const workspaceB = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-scan-b-'));
    tempRoots.push(workspaceA, workspaceB);

    await fs.outputFile(path.join(workspaceA, 'only-a.ts'), 'export const fromA = true;\n');
    await fs.outputFile(path.join(workspaceB, 'target-b.ts'), 'export const fromB = true;\n');

    const collector = new WorkspaceFileCollector(workspaceA, createIgnoreFilter());
    const fakeA = createFakeGitProcess();
    const fakeB = createFakeGitProcess();
    vi.spyOn(
      collector as unknown as { spawnGitLsFiles: (root: string) => ChildProcess },
      'spawnGitLsFiles',
    )
      .mockReturnValueOnce(fakeA.proc)
      .mockReturnValueOnce(fakeB.proc);

    // Start stalled scan for workspace A, then switch to workspace B.
    const scanA = collector.collectWorkspaceFiles();
    collector.setWorkspace(workspaceB, createIgnoreFilter());
    await scanA;
    fakeA.emitter.emit('close', null);

    // Kick off warm scan for workspace B (still in flight).
    void collector.collectWorkspaceFiles().catch(() => {});

    const selectFile = vi.fn(async ({ files }: { files: string[] }) => files[0] ?? null);
    const resolver = new MentionResolver({
      getWorkspaceRoot: () => workspaceB,
      files: {
        readFile: (relativePath: string) => fs.readFile(path.join(workspaceB, relativePath), 'utf8'),
      },
      collectWorkspaceFiles: () => collector.collectWorkspaceFiles(),
      getStatusLine: () => '',
      selectFile,
    });

    // MentionResolver awaits the in-flight scan for workspace B.
    const resolvePromise = resolver.resolve('inspect @target-b');

    // Finish workspace B's scan while MentionResolver is awaiting it.
    fakeB.stdout.emit('data', Buffer.from('target-b.ts\n', 'utf8'));
    fakeB.emitter.emit('close', 0);

    const resolved = await resolvePromise;
    expect(selectFile).toHaveBeenCalledWith(expect.objectContaining({
      files: ['target-b.ts'],
      seed: 'target-b',
    }));
    expect(resolved).toContain('target-b.ts');
    const flushed = resolver.flush();
    expect(flushed?.files).toEqual(['target-b.ts']);
    expect(flushed?.block).toContain('fromB = true');
  });
});
