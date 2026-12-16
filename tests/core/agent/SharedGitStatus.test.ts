/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectAgentContextSummary,
  type AgentContextRuntimeHost,
} from '../../../src/core/agent/AgentContextRuntime.js';
import {
  markAgentFilesModified,
  type AgentSessionAccountingHost,
} from '../../../src/core/agent/AgentSessionAccounting.js';
import {
  invalidateSharedGitStatus,
  readSharedGitStatus,
  type SharedGitStatusExecutor,
} from '../../../src/core/agent/SharedGitStatus.js';
import { readGitStatus } from '../../../src/actions/gitSessionSnapshot.js';
import type { AgentRuntime } from '../../../src/types.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createRuntime(workspaceRoot: string): AgentRuntime {
  return {
    config: { configPath: path.join(workspaceRoot, 'config.json') },
    workspaceRoot,
    options: {},
  };
}

function createContextHost(
  runtime: AgentRuntime,
  shutdownController?: AbortController,
): AgentContextRuntimeHost {
  return {
    activeProvider: 'openai',
    contextPercentLeft: 100,
    contextWindow: 128_000,
    conversation: {
      addSystemNote: vi.fn(),
      history: () => [],
      reset: vi.fn(),
    },
    ignoreFilter: { isIgnored: () => false },
    inkRenderer: null,
    memoryManager: {
      getContextMemories: vi.fn(async () => ''),
    },
    mentionResolver: {
      clear: vi.fn(),
      flush: () => null,
    },
    persistentInput: { getQueueLength: () => 0 },
    projectManager: {
      getKnowledge: vi.fn(async () => null),
    },
    runtime,
    runtimeResourceShutdownController: shutdownController,
    skillsRegistry: {
      getActiveSkills: () => [],
    },
    buildSystemPrompt: vi.fn(async () => ''),
    emitStatus: vi.fn(),
    generateSessionBootstrap: vi.fn(async () => ''),
    getParallelismLimit: () => 4,
    recordExploration: vi.fn(),
    updateContextUsage: vi.fn(),
  };
}

function createAccountingHost(runtime: AgentRuntime): AgentSessionAccountingHost {
  return {
    activeProvider: 'openai',
    contextPercentLeft: 100,
    conversation: { history: () => [] },
    executedActionNames: [],
    fileModCount: 0,
    filesModifiedThisSession: false,
    hookManager: {
      executeHooks: vi.fn(async () => []),
    },
    lastActivityAt: Date.now(),
    lastAssistantResponseForNotification: '',
    mcpManager: { disconnectAll: vi.fn(async () => undefined) },
    modifiedFilePaths: new Set<string>(),
    getReactionParser: () => ({ parseAssistantReactPayload: () => ({}) }) as never,
    persistentInput: { dispose: vi.fn() },
    runtime,
    sessionManager: {
      getCurrentSession: () => null,
      closeSession: vi.fn(async () => undefined),
    },
    sessionStartedAt: Date.now(),
    telemetryManager: {
      shutdown: vi.fn(async () => undefined),
      syncSession: vi.fn(async () => undefined),
      endSession: vi.fn(async () => undefined),
    },
    totalTokensUsed: 0,
    currentTurnActualUsage: {
      kind: 'unavailable',
      provider: 'openai',
      reason: 'not_reported',
    },
    lastTurnActualUsage: {
      kind: 'unavailable',
      provider: 'openai',
      reason: 'not_reported',
    },
    sessionActualTokensUsed: 0,
    sessionTokenUsageUnavailable: false,
    cleanupModelResponse: (raw: string) => raw,
    closeSession: vi.fn(async () => undefined),
    emitOutput: vi.fn(),
    emitStatus: vi.fn(),
    getStatusSnapshot: () => ({
      model: 'test-model',
      workspace: runtime.workspaceRoot,
      contextPercent: 100,
      tokensUsed: 0,
      tokensUsageStatus: 'actual',
      sessionTokensUsed: 0,
    }),
  };
}

describe('SharedGitStatus', () => {
  let tempRoot: string;
  let workspaceRoot: string;
  let originalPath: string | undefined;

  beforeEach(async () => {
    originalPath = process.env.PATH;
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-shared-git-status-'));
    workspaceRoot = path.join(tempRoot, 'workspace');
    await fs.ensureDir(workspaceRoot);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    await fs.remove(tempRoot);
  });

  it('coalesces concurrent calls with matching runtime, workspace, options, and revision', async () => {
    const runtime = createRuntime(workspaceRoot);
    const gate = createDeferred<string | undefined>();
    const executor = vi.fn<SharedGitStatusExecutor>(() => gate.promise);

    const first = readSharedGitStatus(runtime, workspaceRoot, { executor });
    const second = readSharedGitStatus(runtime, path.join(workspaceRoot, '.'), { executor });

    expect(executor).toHaveBeenCalledTimes(1);

    gate.resolve('## main\n M src/index.ts\n');
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toBe('## main\n M src/index.ts');
    expect(secondResult).toBe('## main\n M src/index.ts');
    expect(executor).toHaveBeenCalledTimes(1);
  });

  it('discards the result after settlement so subsequent calls spawn a fresh execution', async () => {
    const runtime = createRuntime(workspaceRoot);
    let invocation = 0;
    const executor = vi.fn<SharedGitStatusExecutor>(async () => {
      invocation += 1;
      return `## main\n?? file-${invocation}.ts`;
    });

    const first = await readSharedGitStatus(runtime, workspaceRoot, { executor });
    const second = await readSharedGitStatus(runtime, workspaceRoot, { executor });

    expect(first).toBe('## main\n?? file-1.ts');
    expect(second).toBe('## main\n?? file-2.ts');
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('invalidates in-flight reads on intervening write via invalidateSharedGitStatus', async () => {
    const runtime = createRuntime(workspaceRoot);
    const preWriteGate = createDeferred<string | undefined>();
    const postWriteGate = createDeferred<string | undefined>();
    const executor = vi.fn<SharedGitStatusExecutor>()
      .mockImplementationOnce(() => preWriteGate.promise)
      .mockImplementationOnce(() => postWriteGate.promise);

    const preWritePromise = readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(executor).toHaveBeenCalledTimes(1);

    invalidateSharedGitStatus(runtime, workspaceRoot);

    const postWritePromise = readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(executor).toHaveBeenCalledTimes(2);

    postWriteGate.resolve('## main\n M after-write.ts');
    preWriteGate.resolve('## main\n M before-write.ts');

    expect(await postWritePromise).toBe('## main\n M after-write.ts');
    expect(await preWritePromise).toBe('## main\n M before-write.ts');
  });

  it('invalidates in-flight reads when markAgentFilesModified runs', async () => {
    const runtime = createRuntime(workspaceRoot);
    const accountingHost = createAccountingHost(runtime);
    const preWriteGate = createDeferred<string | undefined>();
    const postWriteGate = createDeferred<string | undefined>();
    const executor = vi.fn<SharedGitStatusExecutor>()
      .mockImplementationOnce(() => preWriteGate.promise)
      .mockImplementationOnce(() => postWriteGate.promise);

    const preWritePromise = readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(executor).toHaveBeenCalledTimes(1);

    markAgentFilesModified(accountingHost, path.join(workspaceRoot, 'app.ts'), 'modify');

    const postWritePromise = readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(executor).toHaveBeenCalledTimes(2);

    preWriteGate.resolve('## main');
    postWriteGate.resolve('## main\n M app.ts');

    expect(await preWritePromise).toBe('## main');
    expect(await postWritePromise).toBe('## main\n M app.ts');
  });

  it('spawns separate processes when workspace, options, signal, or runtime differ', async () => {
    const runtimeA = createRuntime(workspaceRoot);
    const runtimeB = createRuntime(workspaceRoot);
    const otherWorkspace = path.join(tempRoot, 'other-workspace');
    await fs.ensureDir(otherWorkspace);

    const gates = Array.from({ length: 6 }, () => createDeferred<string | undefined>());
    let callIndex = 0;
    const executor = vi.fn<SharedGitStatusExecutor>(() => gates[callIndex++].promise);

    const signalA = new AbortController().signal;
    const signalB = new AbortController().signal;

    const calls = [
      readSharedGitStatus(runtimeA, workspaceRoot, { executor }),
      readSharedGitStatus(runtimeA, otherWorkspace, { executor }),
      readSharedGitStatus(runtimeA, workspaceRoot, { args: ['status', '--short'], executor }),
      readSharedGitStatus(runtimeA, workspaceRoot, { timeoutMs: 2_000, executor }),
      readSharedGitStatus(runtimeA, workspaceRoot, { signal: signalA, executor }),
      readSharedGitStatus(runtimeB, workspaceRoot, { signal: signalB, executor }),
    ];

    expect(executor).toHaveBeenCalledTimes(6);

    gates.forEach((gate, idx) => gate.resolve(`## branch-${idx}`));
    const results = await Promise.all(calls);
    expect(results).toEqual([
      '## branch-0',
      '## branch-1',
      '## branch-2',
      '## branch-3',
      '## branch-4',
      '## branch-5',
    ]);
  });

  it('cleans up failed in-flight entries in finally so subsequent calls recover', async () => {
    const runtime = createRuntime(workspaceRoot);
    const failingGate = createDeferred<string | undefined>();
    const executor = vi.fn<SharedGitStatusExecutor>()
      .mockImplementationOnce(() => failingGate.promise)
      .mockImplementationOnce(async () => '## main\n M recovered.ts');

    const first = readSharedGitStatus(runtime, workspaceRoot, { executor });
    const coalesced = readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(executor).toHaveBeenCalledTimes(1);

    failingGate.reject(new Error('git status failed'));
    expect(await first).toBeUndefined();
    expect(await coalesced).toBeUndefined();

    const retry = await readSharedGitStatus(runtime, workspaceRoot, { executor });
    expect(retry).toBe('## main\n M recovered.ts');
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('returns undefined immediately when signal is already aborted', async () => {
    const runtime = createRuntime(workspaceRoot);
    const controller = new AbortController();
    controller.abort();
    const executor = vi.fn<SharedGitStatusExecutor>(async () => '## main');

    const result = await readSharedGitStatus(runtime, workspaceRoot, {
      signal: controller.signal,
      executor,
    });

    expect(result).toBeUndefined();
    expect(executor).not.toHaveBeenCalled();
  });

  it('shares a real git child process between startup suggestions and context assembly while keeping porcelain snapshots separate', async () => {
    const binDir = path.join(tempRoot, 'bin');
    const logFile = path.join(tempRoot, 'git-invocations.log');
    const gateFile = path.join(tempRoot, 'release-git.gate');
    await fs.ensureDir(binDir);

    const fakeGitPath = path.join(binDir, 'git');
    await fs.writeFile(
      fakeGitPath,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}`,
        'if [ "$1" = "status" ] && [ "$2" = "-sb" ]; then',
        '  i=0',
        `  while [ ! -f ${JSON.stringify(gateFile)} ] && [ "$i" -lt 200 ]; do`,
        '    sleep 0.01',
        '    i=$((i + 1))',
        '  done',
        '  printf "## main\\n M shared.ts\\n"',
        '  exit 0',
        'fi',
        'if [ "$1" = "status" ] && [ "$2" = "--porcelain=v1" ]; then',
        '  printf " M porcelain-only.ts\\0"',
        '  exit 0',
        'fi',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 },
    );
    await fs.chmod(fakeGitPath, 0o755);

    process.env.PATH = `${binDir}${path.delimiter}${originalPath ?? ''}`;

    const runtime = createRuntime(workspaceRoot);
    const shutdownController = new AbortController();
    const contextHost = createContextHost(runtime, shutdownController);

    // Concurrent startup suggestion call and context assembly call share one child process.
    const suggestionPromise = readSharedGitStatus(runtime, workspaceRoot, {
      signal: shutdownController.signal,
    });
    const contextPromise = collectAgentContextSummary(contextHost);

    // Wait briefly so both callers have entered readSharedGitStatus before releasing git.
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Porcelain snapshot runs completely separately and does not block on or reuse the shared -sb process.
    const porcelain = readGitStatus(workspaceRoot);
    expect(porcelain.entries).toEqual([{ status: ' M', path: 'porcelain-only.ts' }]);

    await fs.writeFile(gateFile, 'go');
    const [suggestionStatus, contextSummary] = await Promise.all([suggestionPromise, contextPromise]);

    expect(suggestionStatus).toBe('## main\n M shared.ts');
    expect(contextSummary.gitStatus).toBe('## main\n M shared.ts');

    const invocationsAfterCoalesce = (await fs.readFile(logFile, 'utf8')).trim().split('\n');
    expect(invocationsAfterCoalesce.filter((line) => line === 'status -sb')).toHaveLength(1);
    expect(invocationsAfterCoalesce.filter((line) => line.startsWith('status --porcelain=v1'))).toHaveLength(1);

    // After settlement, a subsequent context assembly spawns a fresh child process.
    await collectAgentContextSummary(contextHost);
    const invocationsAfterSecondCall = (await fs.readFile(logFile, 'utf8')).trim().split('\n');
    expect(invocationsAfterSecondCall.filter((line) => line === 'status -sb')).toHaveLength(2);
  });
});
