/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WorkspaceChangeCapture } from '../../../src/core/agent/WorkspaceChangeCapture.js';

const execFileAsync = promisify(execFile);
const tempRoots: string[] = [];

async function createGitWorkspace(): Promise<string> {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-workspace-capture-'));
  tempRoots.push(workspaceRoot);
  await execFileAsync('git', ['init'], { cwd: workspaceRoot });
  return workspaceRoot;
}

afterEach(async () => {
  if (vi.isMockFunction(fs.remove)) {
    for (const [target] of vi.mocked(fs.remove).mock.calls) {
      if (String(target).includes('autohand-change-index-')) tempRoots.push(String(target));
    }
  }
  vi.restoreAllMocks();
  await Promise.all([...new Set(tempRoots.splice(0))].map((root) => fs.remove(root)));
});

describe('WorkspaceChangeCapture', () => {
  it.each(['EBUSY', 'EPERM', 'EIO'])('keeps a captured review diff when temporary index cleanup fails with %s', async (code) => {
    const root = await createGitWorkspace();
    await fs.writeFile(path.join(root, 'new.ts'), 'export const fresh = 2;\n');
    const remove = fs.remove.bind(fs);
    const cleanup = vi.spyOn(fs, 'remove').mockImplementation(async (target) => {
      if (String(target).includes('autohand-change-index-')) {
        throw Object.assign(new Error(`${code}: cannot remove '${target}'`), { code });
      }
      return remove(target);
    });

    const changes = await WorkspaceChangeCapture.pending(root);

    expect(changes?.files.map(file => file.path)).toEqual(['new.ts']);
    expect(changes?.files[0]?.patch).toContain('+export const fresh = 2;');
    expect(cleanup).toHaveBeenCalledTimes(code === 'EIO' ? 1 : 4);
  });

  it('retries a transient Windows cleanup lock before returning the review diff', async () => {
    const root = await createGitWorkspace();
    await fs.writeFile(path.join(root, 'new.ts'), 'export const fresh = 2;\n');
    const remove = fs.remove.bind(fs);
    const cleanup = vi.spyOn(fs, 'remove')
      .mockRejectedValueOnce(Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }))
      .mockImplementation(remove);

    const changes = await WorkspaceChangeCapture.pending(root);

    expect(changes?.files.map(file => file.path)).toEqual(['new.ts']);
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(await fs.pathExists(String(cleanup.mock.calls[0]?.[0]))).toBe(false);
  });

  it('preserves a real Git capture error when temporary index cleanup also fails', async () => {
    const root = await createGitWorkspace();
    await fs.writeFile(path.join(root, '.gitattributes'), '*.txt filter=capture-failure\n');
    await fs.writeFile(path.join(root, 'new.txt'), 'cannot capture this file\n');
    await execFileAsync('git', ['config', 'filter.capture-failure.clean', 'git not-a-command'], { cwd: root });
    await execFileAsync('git', ['config', 'filter.capture-failure.required', 'true'], { cwd: root });
    vi.spyOn(fs, 'remove').mockRejectedValue(Object.assign(new Error('cleanup locked'), { code: 'EBUSY' }));

    await expect(WorkspaceChangeCapture.pending(root)).rejects.toThrow('git add');
  });

  it('retains the initialization fallback when cleanup of a failed temporary index is locked', async () => {
    const root = await createGitWorkspace();
    const mkdtemp = fs.mkdtemp.bind(fs);
    vi.spyOn(fs, 'mkdtemp').mockImplementation(async (prefix) => {
      const tempRoot = await mkdtemp(prefix);
      await fs.writeFile(path.join(tempRoot, 'index.lock'), 'held by another process');
      return tempRoot;
    });
    vi.spyOn(fs, 'remove').mockRejectedValue(Object.assign(new Error('cleanup locked'), { code: 'EBUSY' }));

    await expect(WorkspaceChangeCapture.pending(root)).resolves.toBeNull();
  });

  it('captures the pending diff including staged and untracked files without altering the real index', async () => {
    const root = await createGitWorkspace();
    await fs.writeFile(path.join(root, 'staged.ts'), 'export const staged = 1;\n');
    await execFileAsync('git', ['add', 'staged.ts'], { cwd: root });
    await fs.writeFile(path.join(root, 'new.ts'), 'export const fresh = 2;\n');
    const before = await execFileAsync('git', ['ls-files', '--stage'], { cwd: root });
    const changes = await WorkspaceChangeCapture.pending(root);
    expect(changes?.files.map(file => file.path)).toEqual(['new.ts', 'staged.ts']);
    expect((await execFileAsync('git', ['ls-files', '--stage'], { cwd: root })).stdout).toBe(before.stdout);
  });
  it('reports only changes made after the checkpoint in an already-dirty workspace', async () => {
    const workspaceRoot = await createGitWorkspace();
    await fs.outputFile(path.join(workspaceRoot, 'src/existing.ts'), 'const value = "preexisting";\n');
    await fs.outputFile(path.join(workspaceRoot, 'src/deleted.ts'), 'export const removed = true;\n');

    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const checkpoint = await capture.begin();

      await fs.outputFile(path.join(workspaceRoot, 'src/existing.ts'), 'const value = "tool-change";\n');
      await fs.outputFile(path.join(workspaceRoot, 'src/added.ts'), 'export const added = true;\n');
      await fs.remove(path.join(workspaceRoot, 'src/deleted.ts'));

      const result = await capture.finish(checkpoint);

      expect(result.files.map((file) => [file.kind, file.path])).toEqual([
        ['added', 'src/added.ts'],
        ['deleted', 'src/deleted.ts'],
        ['modified', 'src/existing.ts'],
      ]);
      const edited = result.files.find((file) => file.path === 'src/existing.ts');
      expect(edited).toMatchObject({ additions: 1, deletions: 1 });
      expect(edited?.patch).toContain('-const value = "preexisting";');
      expect(edited?.patch).toContain('+const value = "tool-change";');
    } finally {
      await capture.dispose();
    }
  });

  it('refreshes the baseline before each tool batch', async () => {
    const workspaceRoot = await createGitWorkspace();
    const filePath = path.join(workspaceRoot, 'state.txt');
    await fs.outputFile(filePath, 'initial\n');

    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const firstCheckpoint = await capture.begin();
      await fs.outputFile(filePath, 'first tool\n');
      await capture.finish(firstCheckpoint);

      await fs.outputFile(filePath, 'external edit\n');
      const secondCheckpoint = await capture.begin();
      await fs.outputFile(filePath, 'second tool\n');
      const result = await capture.finish(secondCheckpoint);

      expect(result.files).toHaveLength(1);
      expect(result.files[0]?.patch).toContain('-external edit');
      expect(result.files[0]?.patch).toContain('+second tool');
      expect(result.files[0]?.patch).not.toContain('first tool');
    } finally {
      await capture.dispose();
    }
  });

  it('falls back to an ignore-aware filesystem snapshot outside a Git repository', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-workspace-capture-plain-'));
    tempRoots.push(workspaceRoot);
    await fs.outputFile(path.join(workspaceRoot, '.gitignore'), 'ignored.txt\n');

    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const checkpoint = await capture.begin();
      await fs.outputFile(path.join(workspaceRoot, 'created.txt'), 'created outside git\n');
      await fs.outputFile(path.join(workspaceRoot, 'ignored.txt'), 'do not render\n');
      const result = await capture.finish(checkpoint);

      expect(result.files.map((file) => file.path)).toEqual(['created.txt']);
      expect(result.files[0]).toMatchObject({ kind: 'added', additions: 1, deletions: 0 });
    } finally {
      await capture.dispose();
    }
  });

  it('reports paths relative to a workspace nested inside a Git repository', async () => {
    const repositoryRoot = await createGitWorkspace();
    const workspaceRoot = path.join(repositoryRoot, 'packages/app');
    await fs.outputFile(path.join(workspaceRoot, 'src/index.ts'), 'export const value = 1;\n');

    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const checkpoint = await capture.begin();
      await fs.outputFile(path.join(workspaceRoot, 'src/index.ts'), 'export const value = 2;\n');
      const result = await capture.finish(checkpoint);

      expect(result.files.map((file) => file.path)).toEqual(['src/index.ts']);
    } finally {
      await capture.dispose();
    }
  });
});

describe('whether a turn changed the workspace', () => {
  it('reports an already-dirty workspace as unchanged until something is written after the checkpoint', async () => {
    const workspaceRoot = await createGitWorkspace();
    await fs.outputFile(path.join(workspaceRoot, 'src/existing.ts'), 'const value = "preexisting";\n');
    await fs.outputFile(path.join(workspaceRoot, 'untracked.md'), 'left by an earlier session\n');
    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const checkpoint = await capture.begin();
      expect(await capture.isUnchangedSince(checkpoint)).toBe(true);
      expect((await capture.changesSince(checkpoint))?.files).toEqual([]);
      // Asking does not consume the checkpoint: a completion review can run more than once per turn.
      expect(await capture.isUnchangedSince(checkpoint)).toBe(true);

      await fs.outputFile(path.join(workspaceRoot, 'src/existing.ts'), 'const value = "tool-change";\n');
      const changes = await capture.changesSince(checkpoint);
      expect(changes?.files.map(file => file.path)).toEqual(['src/existing.ts']);
      expect(changes?.files[0].patch).toContain('-const value = "preexisting";');
      expect(await capture.isUnchangedSince(checkpoint)).toBe(false);
      await fs.outputFile(path.join(workspaceRoot, 'src/existing.ts'), 'const value = "preexisting";\n');
      expect(await capture.isUnchangedSince(checkpoint)).toBe(true);
      await fs.outputFile(path.join(workspaceRoot, 'added.ts'), 'export {};\n');
      expect(await capture.isUnchangedSince(checkpoint)).toBe(false);
    } finally {
      await capture.dispose();
    }
  });

  it('detects a change outside a Git repository', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-workspace-capture-'));
    tempRoots.push(workspaceRoot);
    await fs.outputFile(path.join(workspaceRoot, 'notes.txt'), 'before\n');
    const capture = await WorkspaceChangeCapture.create(workspaceRoot);
    try {
      const checkpoint = await capture.begin();
      expect(await capture.isUnchangedSince(checkpoint)).toBe(true);
      await fs.outputFile(path.join(workspaceRoot, 'notes.txt'), 'after\n');
      expect(await capture.isUnchangedSince(checkpoint)).toBe(false);
    } finally {
      await capture.dispose();
    }
  });

  it('never claims the workspace is unchanged without both snapshots', async () => {
    const { WorkspaceChangeCapture: Capture, WorkspaceChangeCaptureBudgetError } = await import('../../../src/core/agent/WorkspaceChangeCapture.js');
    let fail = false;
    const backend = {
      snapshot: async () => {
        if (fail) throw new WorkspaceChangeCaptureBudgetError('git add -A', 1);
        return { kind: 'git' as const, tree: 'same' };
      },
      diff: async () => ({ files: [], omittedFiles: 0 }),
      dispose: async () => {},
    };
    const capture = Capture.withBackend(backend as never);
    expect(await capture.isUnchangedSince({ token: 'never-issued' })).toBe(false);
    const checkpoint = await capture.begin();
    expect(await capture.isUnchangedSince(checkpoint)).toBe(true);
    fail = true;
    expect(await capture.isUnchangedSince(checkpoint)).toBe(false);
    expect(capture.hasExceededBudget()).toBe(true);
    const late = await capture.begin();
    expect(await capture.isUnchangedSince(late)).toBe(false);
  });
});

describe('workspace change capture budget', () => {
  it('turns a process that outlives its budget into a budget error', async () => {
    const { runProcess, WorkspaceChangeCaptureBudgetError } = await import('../../../src/core/agent/WorkspaceChangeCapture.js');
    await expect(runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { cwd: os.tmpdir(), timeoutMs: 50 }))
      .rejects.toBeInstanceOf(WorkspaceChangeCaptureBudgetError);
    await expect(runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'], { cwd: os.tmpdir(), timeoutMs: 20_000 })).resolves.toBe('ok');
  });

  it('stops capturing after a snapshot exceeds the budget and reports it', async () => {
    const { WorkspaceChangeCapture, WorkspaceChangeCaptureBudgetError } = await import('../../../src/core/agent/WorkspaceChangeCapture.js');
    let calls = 0;
    const backend = {
      snapshot: async () => {
        calls += 1;
        throw new WorkspaceChangeCaptureBudgetError('git add -A', 1);
      },
      diff: async () => ({ files: [], omittedFiles: 0 }),
      dispose: async () => {},
    };
    const capture = WorkspaceChangeCapture.withBackend(backend as never);
    const first = await capture.begin();
    expect(capture.hasExceededBudget()).toBe(true);
    expect(await capture.finish(first)).toEqual({ files: [], omittedFiles: 0 });
    await capture.begin();
    expect(calls).toBe(1);
  });
});
