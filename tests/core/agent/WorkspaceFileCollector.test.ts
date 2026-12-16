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
import { WorkspaceFileCollector } from '../../../src/core/agent/WorkspaceFileCollector.js';
import type { GitIgnoreParser } from '../../../src/utils/gitIgnore.js';

const execFileAsync = promisify(execFile);
const tempRoots: string[] = [];

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

interface CollectorInternals {
  gitLsFiles: (
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    deadline: number,
  ) => Promise<string[]>;
  walkWorkspace: (
    workspaceRoot: string,
    current: string,
    ignoreFilter: GitIgnoreParser,
    acc: string[],
    deadline: number,
  ) => Promise<void>;
  runWorkspaceCollection: (
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    generation: number,
    startedAt: number,
  ) => Promise<string[]>;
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

function createIgnoreFilter(): GitIgnoreParser {
  return {
    isIgnored: () => false,
  } as unknown as GitIgnoreParser;
}

function asInternals(collector: WorkspaceFileCollector): CollectorInternals {
  return collector as unknown as CollectorInternals;
}

async function createGitWorkspace(prefix: string): Promise<string> {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(workspaceRoot);
  await execFileAsync('git', ['init'], { cwd: workspaceRoot });
  return workspaceRoot;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...new Set(tempRoots.splice(0))].map((root) => fs.remove(root)));
});

describe('WorkspaceFileCollector', () => {
  it('shares a single in-flight scan across simultaneous callers for the same root, ignore filter, and generation', async () => {
    const collector = new WorkspaceFileCollector('/repo-a', createIgnoreFilter());
    const scan = createDeferred<string[]>();
    const gitLsFilesSpy = vi.spyOn(asInternals(collector), 'gitLsFiles').mockReturnValue(scan.promise);

    const first = collector.collectWorkspaceFiles();
    const second = collector.collectWorkspaceFiles();
    const third = collector.collectWorkspaceFiles();

    expect(gitLsFilesSpy).toHaveBeenCalledTimes(1);

    scan.resolve(['src/a.ts', 'src/b.ts']);
    const [r1, r2, r3] = await Promise.all([first, second, third]);

    expect(r1).toEqual(['src/a.ts', 'src/b.ts']);
    expect(r2).toEqual(['src/a.ts', 'src/b.ts']);
    expect(r3).toEqual(['src/a.ts', 'src/b.ts']);
    expect(collector.getCachedFiles()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('starts a new generation on forced refresh and prevents an older scan from publishing stale results', async () => {
    const collector = new WorkspaceFileCollector('/repo-a', createIgnoreFilter());
    const firstScan = createDeferred<string[]>();
    const forcedScan = createDeferred<string[]>();
    const gitLsFilesSpy = vi
      .spyOn(asInternals(collector), 'gitLsFiles')
      .mockReturnValueOnce(firstScan.promise)
      .mockReturnValueOnce(forcedScan.promise);

    const initialCall = collector.collectWorkspaceFiles();
    const forcedCall = collector.collectWorkspaceFiles(true);
    const joinedForcedCall = collector.collectWorkspaceFiles(false);

    expect(gitLsFilesSpy).toHaveBeenCalledTimes(2);

    forcedScan.resolve(['src/a.ts', 'src/new.ts']);
    expect(await forcedCall).toEqual(['src/a.ts', 'src/new.ts']);
    expect(await joinedForcedCall).toEqual(['src/a.ts', 'src/new.ts']);
    expect(collector.getCachedFiles()).toEqual(['src/a.ts', 'src/new.ts']);

    // Stale scan settles later and must not overwrite newer generation cache.
    firstScan.resolve(['src/a.ts']);
    await initialCall;

    expect(collector.getCachedFiles()).toEqual(['src/a.ts', 'src/new.ts']);
  });

  it('sees newly created files on forced refresh in a real git workspace', async () => {
    const workspaceRoot = await createGitWorkspace('autohand-collector-refresh-');
    await fs.outputFile(path.join(workspaceRoot, 'initial.ts'), 'export const a = 1;\n');

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    const firstResult = await collector.collectWorkspaceFiles();
    expect(firstResult).toEqual(['initial.ts']);

    await fs.outputFile(path.join(workspaceRoot, 'added.ts'), 'export const b = 2;\n');

    // Within cache TTL, non-forced call uses cache.
    expect(await collector.collectWorkspaceFiles(false)).toEqual(['initial.ts']);

    // Forced refresh starts a new scan and sees the new file.
    const refreshed = await collector.collectWorkspaceFiles(true);
    expect([...refreshed].sort()).toEqual(['added.ts', 'initial.ts']);
    expect([...collector.getCachedFiles()].sort()).toEqual(['added.ts', 'initial.ts']);
  });

  it('never publishes results from an old scan after setWorkspace switches roots', async () => {
    const filterA = createIgnoreFilter();
    const filterB = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-a', filterA);

    const scanA = createDeferred<string[]>();
    const scanB = createDeferred<string[]>();
    const gitLsFilesSpy = vi
      .spyOn(asInternals(collector), 'gitLsFiles')
      .mockReturnValueOnce(scanA.promise)
      .mockReturnValueOnce(scanB.promise);

    const callA = collector.collectWorkspaceFiles();
    expect(gitLsFilesSpy).toHaveBeenCalledTimes(1);
    expect(gitLsFilesSpy).toHaveBeenLastCalledWith('/repo-a', filterA, expect.any(Number));

    collector.setWorkspace('/repo-b', filterB);
    expect(collector.getCachedFiles()).toEqual([]);

    // Old scan A completes before workspace B scans: must not populate workspace B cache.
    scanA.resolve(['a-only.ts']);
    await callA;
    expect(collector.getCachedFiles()).toEqual([]);

    // New scan B runs for workspace B and publishes cleanly.
    const callB = collector.collectWorkspaceFiles();
    expect(gitLsFilesSpy).toHaveBeenCalledTimes(2);
    expect(gitLsFilesSpy).toHaveBeenLastCalledWith('/repo-b', filterB, expect.any(Number));

    scanB.resolve(['b-only.ts']);
    expect(await callB).toEqual(['b-only.ts']);
    expect(collector.getCachedFiles()).toEqual(['b-only.ts']);
  });

  it('does not overwrite workspace B cache when stale scan A finishes after scan B', async () => {
    const filterA = createIgnoreFilter();
    const filterB = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-a', filterA);

    const scanA = createDeferred<string[]>();
    const scanB = createDeferred<string[]>();
    vi.spyOn(asInternals(collector), 'gitLsFiles')
      .mockReturnValueOnce(scanA.promise)
      .mockReturnValueOnce(scanB.promise);

    const callA = collector.collectWorkspaceFiles();
    collector.setWorkspace('/repo-b', filterB);
    const callB = collector.collectWorkspaceFiles();

    scanB.resolve(['b-file.ts']);
    expect(await callB).toEqual(['b-file.ts']);
    expect(collector.getCachedFiles()).toEqual(['b-file.ts']);

    scanA.resolve(['a-stale.ts']);
    await callA;
    expect(collector.getCachedFiles()).toEqual(['b-file.ts']);
  });

  it('skips fallback walk when workspace switches before gitLsFiles returns empty', async () => {
    const filterA = createIgnoreFilter();
    const filterB = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-a', filterA);

    const scanA = createDeferred<string[]>();
    vi.spyOn(asInternals(collector), 'gitLsFiles').mockReturnValueOnce(scanA.promise);
    const walkSpy = vi.spyOn(asInternals(collector), 'walkWorkspace').mockResolvedValue(undefined);

    const callA = collector.collectWorkspaceFiles();
    collector.setWorkspace('/repo-b', filterB);

    scanA.resolve([]);
    await callA;

    expect(walkSpy).not.toHaveBeenCalled();
    expect(collector.getCachedFiles()).toEqual([]);
  });

  it('prevents an old scan from publishing even after switching back to the same workspace and filter', async () => {
    const filter = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-a', filter);

    const scan1 = createDeferred<string[]>();
    const scan2 = createDeferred<string[]>();
    vi.spyOn(asInternals(collector), 'gitLsFiles')
      .mockReturnValueOnce(scan1.promise)
      .mockReturnValueOnce(scan2.promise);

    const call1 = collector.collectWorkspaceFiles();
    collector.setWorkspace('/repo-b', createIgnoreFilter());
    collector.setWorkspace('/repo-a', filter);

    const call2 = collector.collectWorkspaceFiles();
    scan2.resolve(['fresh-a.ts']);
    expect(await call2).toEqual(['fresh-a.ts']);

    scan1.resolve(['stale-a.ts']);
    await call1;
    expect(collector.getCachedFiles()).toEqual(['fresh-a.ts']);
  });

  it('clears in-flight reference on failure so failures are not cached and subsequent calls retry', async () => {
    const collector = new WorkspaceFileCollector('/repo-a', createIgnoreFilter());
    const failingScan = createDeferred<string[]>();
    const retryScan = createDeferred<string[]>();
    const gitLsFilesSpy = vi
      .spyOn(asInternals(collector), 'gitLsFiles')
      .mockReturnValueOnce(failingScan.promise)
      .mockReturnValueOnce(retryScan.promise);

    const first = collector.collectWorkspaceFiles();
    const second = collector.collectWorkspaceFiles();
    expect(gitLsFilesSpy).toHaveBeenCalledTimes(1);

    failingScan.reject(new Error('git failed'));
    expect(await first).toEqual([]);
    expect(await second).toEqual([]);
    expect(collector.getCachedFiles()).toEqual([]);

    const third = collector.collectWorkspaceFiles();
    expect(gitLsFilesSpy).toHaveBeenCalledTimes(2);

    retryScan.resolve(['recovered.ts']);
    expect(await third).toEqual(['recovered.ts']);
    expect(collector.getCachedFiles()).toEqual(['recovered.ts']);
  });

  it('clears in-flight reference in finally even when runWorkspaceCollection rejects directly', async () => {
    const collector = new WorkspaceFileCollector('/repo-a', createIgnoreFilter());
    const runSpy = vi
      .spyOn(asInternals(collector), 'runWorkspaceCollection')
      .mockRejectedValueOnce(new Error('unexpected rejection'))
      .mockResolvedValueOnce(['after-rejection.ts']);

    await expect(collector.collectWorkspaceFiles()).rejects.toThrow('unexpected rejection');
    expect(runSpy).toHaveBeenCalledTimes(1);

    expect(await collector.collectWorkspaceFiles()).toEqual(['after-rejection.ts']);
    expect(runSpy).toHaveBeenCalledTimes(2);
  });
});
