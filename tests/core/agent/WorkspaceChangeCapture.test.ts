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
});
