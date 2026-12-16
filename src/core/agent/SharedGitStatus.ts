/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { setBounded } from '../../utils/bounded.js';

const execFileAsync = promisify(execFile);

const DEFAULT_GIT_STATUS_ARGS: readonly string[] = ['status', '-sb'];
const MAX_TRACKED_WORKSPACES = 64;

export type SharedGitStatusExecutor = (
  workspaceRoot: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal }
) => Promise<string | undefined>;

export interface SharedGitStatusOptions {
  args?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  executor?: SharedGitStatusExecutor;
}

interface InFlightGitStatusEntry {
  workspaceRoot: string;
  revision: number;
  signal?: AbortSignal;
  executor?: SharedGitStatusExecutor;
  promise: Promise<string | undefined>;
}

interface WorkspaceGitStatusState {
  revisionCounter: number;
  revisions: Map<string, number>;
  inFlight: Map<string, InFlightGitStatusEntry>;
}

const runtimeGitStatusStates = new WeakMap<object, WorkspaceGitStatusState>();

function getOrCreateRuntimeState(runtime: object): WorkspaceGitStatusState {
  let state = runtimeGitStatusStates.get(runtime);
  if (!state) {
    state = {
      revisionCounter: 0,
      revisions: new Map<string, number>(),
      inFlight: new Map<string, InFlightGitStatusEntry>(),
    };
    runtimeGitStatusStates.set(runtime, state);
  }
  return state;
}

function buildSharingKey(
  resolvedRoot: string,
  args: readonly string[],
  timeoutMs: number | undefined,
  revision: number
): string {
  const timeoutPart = timeoutMs === undefined ? '' : String(timeoutMs);
  return `${resolvedRoot}\0${args.join('\0')}\0${timeoutPart}\0${revision}`;
}

async function defaultGitStatusExecutor(
  workspaceRoot: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal }
): Promise<string | undefined> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return String(stdout || '').trim() || undefined;
}

/**
 * Coalesces concurrent `git status` reads for the same runtime, workspace,
 * options, and workspace write revision. Results are never cached after
 * settlement; only an actively running child process is shared.
 */
export function readSharedGitStatus(
  runtime: object | null | undefined,
  workspaceRoot: string | undefined,
  options?: SharedGitStatusOptions
): Promise<string | undefined> {
  if (!workspaceRoot || options?.signal?.aborted) {
    return Promise.resolve(undefined);
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const args = options?.args && options.args.length > 0 ? options.args : DEFAULT_GIT_STATUS_ARGS;
  const executor = options?.executor ?? defaultGitStatusExecutor;

  const executeOnce = async (): Promise<string | undefined> => {
    try {
      const result = await executor(resolvedRoot, args, {
        timeoutMs: options?.timeoutMs,
        signal: options?.signal,
      });
      if (typeof result !== 'string') {
        return undefined;
      }
      return result.trim() || undefined;
    } catch {
      return undefined;
    }
  };

  if (!runtime || typeof runtime !== 'object') {
    return executeOnce();
  }

  const state = getOrCreateRuntimeState(runtime);
  const revision = state.revisions.get(resolvedRoot) ?? 0;
  const key = buildSharingKey(resolvedRoot, args, options?.timeoutMs, revision);
  const existing = state.inFlight.get(key);

  if (existing) {
    if (existing.signal === options?.signal && existing.executor === options?.executor) {
      return existing.promise;
    }
    return executeOnce();
  }

  const promise = executeOnce().finally(() => {
    if (state.inFlight.get(key)?.promise === promise) {
      state.inFlight.delete(key);
    }
  });
  const entry: InFlightGitStatusEntry = {
    workspaceRoot: resolvedRoot,
    revision,
    signal: options?.signal,
    executor: options?.executor,
    promise,
  };
  state.inFlight.set(key, entry);
  return promise;
}

/**
 * Advances the workspace revision and detaches any in-flight `git status`
 * entries so subsequent callers spawn a fresh process after a workspace write.
 */
export function invalidateSharedGitStatus(
  runtime: object | null | undefined,
  workspaceRoot?: string
): void {
  if (!runtime || typeof runtime !== 'object') {
    return;
  }
  const state = runtimeGitStatusStates.get(runtime);
  if (!state) {
    return;
  }

  if (workspaceRoot) {
    const resolvedRoot = path.resolve(workspaceRoot);
    state.revisionCounter += 1;
    setBounded(state.revisions, resolvedRoot, state.revisionCounter, MAX_TRACKED_WORKSPACES);
    for (const [key, entry] of state.inFlight.entries()) {
      if (entry.workspaceRoot === resolvedRoot) {
        state.inFlight.delete(key);
      }
    }
    return;
  }

  state.revisionCounter += 1;
  const rootsToBump = new Set<string>(state.revisions.keys());
  for (const entry of state.inFlight.values()) {
    rootsToBump.add(entry.workspaceRoot);
  }
  for (const trackedRoot of rootsToBump) {
    setBounded(state.revisions, trackedRoot, state.revisionCounter, MAX_TRACKED_WORKSPACES);
  }
  state.inFlight.clear();
}
