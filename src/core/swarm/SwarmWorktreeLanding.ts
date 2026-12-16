/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  executeCoordinatedFile,
  getCommandCoordination,
} from '../../session/peers/CommandCoordinationGate.js';
import { killAfter } from '../../utils/processTimeout.js';
import {
  finishSessionZit,
  type SessionZitInfo,
  type SessionZitRecordResult,
} from '../../utils/sessionZit.js';
import type {
  SwarmDiffResult,
  SwarmMergeResult,
  SwarmWorkerRecord,
} from './types.js';

export const MAX_SWARM_DIFF_CHARS = 8_000;
const GIT_COMMAND_TIMEOUT_MS = 30_000;
const TEST_COMMAND_TIMEOUT_MS = 120_000;
const DIFF_TRUNCATION_SUFFIX = '\n... [diff truncated]';

interface ExecResult {
  stdout: string;
  stderr: string;
  status: number | null;
}

export interface MergeSwarmWorkerOptions {
  testCommand?: string;
  runTest?: (command: string, cwd: string) => Promise<{ ok: boolean; output: string }>;
  finishZit?: (
    info: SessionZitInfo,
    summary?: string,
  ) => SessionZitRecordResult | Promise<SessionZitRecordResult>;
  summary?: string;
}

const repoMergeLocks = new Map<string, Promise<void>>();

async function withRepoMergeLock<T>(repoRoot: string, fn: () => Promise<T>): Promise<T> {
  const previous = repoMergeLocks.get(repoRoot) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  repoMergeLocks.set(repoRoot, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (repoMergeLocks.get(repoRoot) === chained) {
      repoMergeLocks.delete(repoRoot);
    }
  }
}

async function runProcess(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<ExecResult> {
  if (getCommandCoordination()) {
    const res = await executeCoordinatedFile(
      { file, args, cwd },
      { timeoutMs },
    );
    return {
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      status: res.status,
    };
  }

  return new Promise<ExecResult>((resolve) => {
    const child = spawn(file, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    killAfter(child, timeoutMs, () => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill failures on already-exited child.
      }
    });

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.once('error', (error) => {
      resolve({
        stdout,
        stderr: stderr || error.message,
        status: 1,
      });
    });

    child.once('close', (code) => {
      resolve({
        stdout,
        stderr: timedOut ? `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim() : stderr,
        status: timedOut ? 124 : code,
      });
    });
  });
}

async function runGit(cwd: string, args: string[]): Promise<ExecResult> {
  return runProcess('git', args, cwd, GIT_COMMAND_TIMEOUT_MS);
}

async function defaultRunTest(
  command: string,
  cwd: string,
): Promise<{ ok: boolean; output: string }> {
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const args = process.platform === 'win32' ? ['/c', command] : ['-c', command];
  const res = await runProcess(shell, args, cwd, TEST_COMMAND_TIMEOUT_MS);
  const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
  return {
    ok: res.status === 0,
    output,
  };
}

function truncateDiff(raw: string): string {
  if (raw.length <= MAX_SWARM_DIFF_CHARS) {
    return raw;
  }
  const budget = Math.max(0, MAX_SWARM_DIFF_CHARS - DIFF_TRUNCATION_SUFFIX.length);
  return `${raw.slice(0, budget)}${DIFF_TRUNCATION_SUFFIX}`;
}

function parseConflictsFromMergeOutput(output: string): string[] {
  const conflicts: string[] = [];
  const seen = new Set<string>();
  const regex = /CONFLICT \([^)]+\): Merge conflict in (.+)$/gm;
  let match: RegExpExecArray | null = regex.exec(output);
  while (match !== null) {
    const file = match[1]!.trim();
    if (file && !seen.has(file)) {
      seen.add(file);
      conflicts.push(file);
    }
    match = regex.exec(output);
  }
  return conflicts;
}

export async function diffSwarmWorker(
  worker: Pick<SwarmWorkerRecord, 'name' | 'workspaceMode' | 'workspacePath' | 'worktreeInfo'>,
): Promise<SwarmDiffResult> {
  if (worker.workspaceMode === 'inherit') {
    throw new Error(
      `Worker "${worker.name}" uses "inherit" workspace mode and has no isolated workspace to diff.`,
    );
  }

  if (!existsSync(worker.workspacePath)) {
    throw new Error(
      `Workspace path for worker "${worker.name}" does not exist: ${worker.workspacePath}`,
    );
  }

  const statusRes = await runGit(worker.workspacePath, ['status', '--short']);
  const statusShort = statusRes.status === 0 ? statusRes.stdout.trim() : '';

  let statRes = await runGit(worker.workspacePath, ['diff', '--stat', 'HEAD']);
  if (statRes.status !== 0) {
    statRes = await runGit(worker.workspacePath, ['diff', '--stat']);
  }

  let diffRes = await runGit(worker.workspacePath, ['diff', 'HEAD']);
  if (diffRes.status !== 0) {
    diffRes = await runGit(worker.workspacePath, ['diff']);
  }

  let stat = statRes.stdout.trim();
  let diff = diffRes.stdout.trim();

  if (!stat && !diff && worker.worktreeInfo?.baseRef) {
    const range = `${worker.worktreeInfo.baseRef}...HEAD`;
    const baseStatRes = await runGit(worker.workspacePath, ['diff', '--stat', range]);
    const baseDiffRes = await runGit(worker.workspacePath, ['diff', range]);
    if (baseStatRes.status === 0) {
      stat = baseStatRes.stdout.trim();
    }
    if (baseDiffRes.status === 0) {
      diff = baseDiffRes.stdout.trim();
    }
  }

  const untrackedLines = statusShort
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith('?? '));

  if (untrackedLines.length > 0) {
    const untrackedBlock = `Untracked files:\n${untrackedLines.join('\n')}`;
    stat = stat ? `${stat}\n\n${untrackedBlock}` : untrackedBlock;
  }

  const boundedDiff = truncateDiff(diff);
  const hasChanges = Boolean(stat || boundedDiff || statusShort);

  return {
    worker: worker.name,
    workspaceMode: worker.workspaceMode,
    workspacePath: worker.workspacePath,
    stat,
    diff: boundedDiff,
    hasChanges,
  };
}

export async function mergeSwarmWorker(
  worker: Pick<
    SwarmWorkerRecord,
    'name' | 'workspaceMode' | 'workspacePath' | 'worktreeInfo' | 'zitInfo'
  >,
  repoRoot: string,
  options: MergeSwarmWorkerOptions = {},
): Promise<SwarmMergeResult> {
  if (worker.workspaceMode === 'inherit') {
    return {
      ok: false,
      worker: worker.name,
      merged: false,
      backend: 'worktree',
      summary: `Worker "${worker.name}" uses "inherit" workspace mode and cannot be merged.`,
    };
  }

  const runTestFn = options.runTest ?? defaultRunTest;

  if (worker.zitInfo || worker.workspaceMode === 'zit') {
    if (!worker.zitInfo) {
      return {
        ok: false,
        worker: worker.name,
        merged: false,
        backend: 'zit',
        summary: `Worker "${worker.name}" has no active Zit workspace metadata to record.`,
      };
    }

    let testOutput: string | undefined;
    if (options.testCommand) {
      const testRes = await runTestFn(options.testCommand, worker.workspacePath);
      testOutput = testRes.output;
      if (!testRes.ok) {
        return {
          ok: false,
          worker: worker.name,
          merged: false,
          backend: 'zit',
          testOutput,
          summary: `Test command failed for worker "${worker.name}"; Zit workspace was not recorded.`,
        };
      }
    }

    const finishZit = options.finishZit ?? finishSessionZit;
    try {
      const record = await Promise.resolve(
        finishZit(worker.zitInfo, options.summary ?? `Swarm worker ${worker.name} landed`),
      );
      return {
        ok: true,
        worker: worker.name,
        merged: true,
        backend: 'zit',
        changeId: record.changeId,
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: record.changeId
          ? `Recorded Zit change ${record.changeId} for worker "${worker.name}".`
          : `Recorded Zit workspace for worker "${worker.name}" (no edits).`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        worker: worker.name,
        merged: false,
        backend: 'zit',
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: `Failed to record Zit workspace for worker "${worker.name}": ${message}`,
      };
    }
  }

  return withRepoMergeLock(repoRoot, async () => {
    if (!existsSync(worker.workspacePath)) {
      return {
        ok: false,
        worker: worker.name,
        merged: false,
        backend: 'worktree',
        summary: `Workspace path for worker "${worker.name}" does not exist: ${worker.workspacePath}`,
      };
    }

    let testOutput: string | undefined;
    if (options.testCommand) {
      const testRes = await runTestFn(options.testCommand, worker.workspacePath);
      testOutput = testRes.output;
      if (!testRes.ok) {
        return {
          ok: false,
          worker: worker.name,
          merged: false,
          backend: 'worktree',
          testOutput,
          summary: `Test command failed for worker "${worker.name}"; merge aborted.`,
        };
      }
    }

    const statusRes = await runGit(worker.workspacePath, ['status', '--porcelain']);
    if (statusRes.status !== 0) {
      return {
        ok: false,
        worker: worker.name,
        merged: false,
        backend: 'worktree',
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: `Failed to inspect worktree for worker "${worker.name}": ${statusRes.stderr.trim() || statusRes.stdout.trim()}`,
      };
    }

    if (statusRes.stdout.trim()) {
      const addRes = await runGit(worker.workspacePath, ['add', '-A']);
      if (addRes.status !== 0) {
        return {
          ok: false,
          worker: worker.name,
          merged: false,
          backend: 'worktree',
          ...(testOutput !== undefined ? { testOutput } : {}),
          summary: `Failed to stage changes for worker "${worker.name}": ${addRes.stderr.trim()}`,
        };
      }

      const commitMessage =
        options.summary ?? `swarm(${worker.name}): land worker changes`;
      let commitRes = await runGit(worker.workspacePath, ['commit', '-m', commitMessage]);
      if (commitRes.status !== 0) {
        commitRes = await runGit(worker.workspacePath, [
          '-c',
          'user.name=Autohand Swarm',
          '-c',
          'user.email=swarm@autohand.local',
          'commit',
          '-m',
          commitMessage,
        ]);
      }
      if (commitRes.status !== 0) {
        return {
          ok: false,
          worker: worker.name,
          merged: false,
          backend: 'worktree',
          ...(testOutput !== undefined ? { testOutput } : {}),
          summary: `Failed to commit worktree changes for worker "${worker.name}": ${commitRes.stderr.trim() || commitRes.stdout.trim()}`,
        };
      }
    }

    const headRes = await runGit(worker.workspacePath, ['rev-parse', 'HEAD']);
    if (headRes.status !== 0 || !headRes.stdout.trim()) {
      return {
        ok: false,
        worker: worker.name,
        merged: false,
        backend: 'worktree',
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: `Failed to resolve HEAD in worktree for worker "${worker.name}".`,
      };
    }
    const workerHead = headRes.stdout.trim();

    const aheadRes = await runGit(repoRoot, ['rev-list', '--count', `HEAD..${workerHead}`]);
    if (aheadRes.status === 0 && Number.parseInt(aheadRes.stdout.trim(), 10) === 0) {
      return {
        ok: true,
        worker: worker.name,
        merged: false,
        backend: 'worktree',
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: `Worker "${worker.name}" has no new commits to merge.`,
      };
    }

    const mergeRes = await runGit(repoRoot, ['merge', '--no-edit', workerHead]);
    if (mergeRes.status === 0) {
      return {
        ok: true,
        worker: worker.name,
        merged: true,
        backend: 'worktree',
        ...(testOutput !== undefined ? { testOutput } : {}),
        summary: `Merged changes from worker "${worker.name}" into ${repoRoot}.`,
      };
    }

    const unmergedRes = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']);
    let conflicts = unmergedRes.status === 0
      ? unmergedRes.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : [];

    if (conflicts.length === 0) {
      conflicts = parseConflictsFromMergeOutput(`${mergeRes.stdout}\n${mergeRes.stderr}`);
    }

    await runGit(repoRoot, ['merge', '--abort']);

    const details = mergeRes.stderr.trim() || mergeRes.stdout.trim() || 'merge failed';
    return {
      ok: false,
      worker: worker.name,
      merged: false,
      backend: 'worktree',
      ...(conflicts.length > 0 ? { conflicts } : {}),
      ...(testOutput !== undefined ? { testOutput } : {}),
      summary: conflicts.length > 0
        ? `Merge conflict landing worker "${worker.name}" (${conflicts.length} file(s)): ${conflicts.join(', ')}`
        : `Failed to merge worker "${worker.name}": ${details}`,
    };
  });
}
