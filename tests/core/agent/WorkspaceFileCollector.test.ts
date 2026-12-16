/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import type { Dirent } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import {
  GIT_LS_FILES_BATCH_SIZE,
  GitFileListStreamParser,
  WorkspaceFileCollector,
} from '../../../src/core/agent/WorkspaceFileCollector.js';
import type { GitIgnoreParser } from '../../../src/utils/gitIgnore.js';

const execFileAsync = promisify(execFile);
const tempRoots: string[] = [];

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

interface CollectorInternals {
  spawnGitLsFiles: (workspaceRoot: string) => ChildProcess;
  gitLsFiles: (
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    deadline: number,
    signal?: AbortSignal,
  ) => Promise<string[]>;
  walkWorkspace: (
    workspaceRoot: string,
    current: string,
    ignoreFilter: GitIgnoreParser,
    acc: string[],
    deadline: number,
    signal?: AbortSignal,
  ) => Promise<void>;
  runWorkspaceCollection: (
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    generation: number,
    startedAt: number,
    signal?: AbortSignal,
  ) => Promise<string[]>;
}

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

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createIgnoreFilter(
  predicate: (file: string) => boolean = () => false,
): GitIgnoreParser {
  return {
    isIgnored: predicate,
  } as unknown as GitIgnoreParser;
}

function asInternals(collector: WorkspaceFileCollector): CollectorInternals {
  return collector as unknown as CollectorInternals;
}

async function createTempWorkspace(prefix: string): Promise<string> {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(workspaceRoot);
  return workspaceRoot;
}

async function createGitWorkspace(prefix: string): Promise<string> {
  const workspaceRoot = await createTempWorkspace(prefix);
  await execFileAsync('git', ['init'], { cwd: workspaceRoot });
  return workspaceRoot;
}

function createUnknownDirent(name: string): Dirent {
  return {
    name,
    parentPath: '',
    path: '',
    isFile: () => false,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
  } as Dirent;
}

afterEach(async () => {
  vi.useRealTimers();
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
    expect(gitLsFilesSpy).toHaveBeenLastCalledWith('/repo-a', filterA, expect.any(Number), expect.any(AbortSignal));

    collector.setWorkspace('/repo-b', filterB);
    expect(collector.getCachedFiles()).toEqual([]);

    // Old scan A completes before workspace B scans: must not populate workspace B cache.
    scanA.resolve(['a-only.ts']);
    await callA;
    expect(collector.getCachedFiles()).toEqual([]);

    // New scan B runs for workspace B and publishes cleanly.
    const callB = collector.collectWorkspaceFiles();
    expect(gitLsFilesSpy).toHaveBeenCalledTimes(2);
    expect(gitLsFilesSpy).toHaveBeenLastCalledWith('/repo-b', filterB, expect.any(Number), expect.any(AbortSignal));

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

  it('decodes multi-byte UTF-8 filenames split across stdout chunk boundaries', async () => {
    const collector = new WorkspaceFileCollector('/repo-utf8', createIgnoreFilter());
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);

    const pending = asInternals(collector).gitLsFiles(
      '/repo-utf8',
      createIgnoreFilter(),
      Date.now() + 5_000,
    );

    const payload = Buffer.from(
      'src/café.ts\nsrc/日本語/モジュール.ts\nsrc/🚀-launch.ts\nsrc/final-ünicode.ts',
      'utf8',
    );
    // Split directly inside multi-byte UTF-8 code points (2-byte, 3-byte, and 4-byte).
    const splitPoints = [
      Buffer.from('src/caf', 'utf8').length + 1, // mid 'é' (2 bytes)
      Buffer.from('src/café.ts\nsrc/日', 'utf8').length + 1, // mid '本' (3 bytes)
      Buffer.from('src/café.ts\nsrc/日本語/モジュール.ts\nsrc/', 'utf8').length + 2, // mid '🚀' (4 bytes)
      Buffer.from('src/café.ts\nsrc/日本語/モジュール.ts\nsrc/🚀-launch.ts\nsrc/final-', 'utf8').length + 1, // mid 'ü' at EOF without trailing newline
    ];

    let offset = 0;
    for (const end of splitPoints) {
      fake.stdout.emit('data', payload.subarray(offset, end));
      offset = end;
    }
    fake.stdout.emit('data', payload.subarray(offset));
    fake.emitter.emit('close', 0);

    await expect(pending).resolves.toEqual([
      'src/café.ts',
      'src/日本語/モジュール.ts',
      'src/🚀-launch.ts',
      'src/final-ünicode.ts',
    ]);
    expect(fake.stdout.listenerCount('data')).toBe(0);
    expect(fake.emitter.listenerCount('close')).toBe(0);
    // Only killAfter's once('error') release listener remains after a clean close.
    expect(fake.emitter.listenerCount('error')).toBeLessThanOrEqual(1);
  });

  it('handles CRLF and LF line endings split across chunk boundaries and trims blank lines', async () => {
    const collector = new WorkspaceFileCollector('/repo-crlf', createIgnoreFilter());
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);

    const pending = asInternals(collector).gitLsFiles(
      '/repo-crlf',
      createIgnoreFilter(),
      Date.now() + 5_000,
    );

    fake.stdout.emit('data', Buffer.from('  src/first.ts  \r', 'utf8'));
    fake.stdout.emit('data', Buffer.from('\n\r\n   \nsrc/second.ts\r', 'utf8'));
    fake.stdout.emit('data', Buffer.from('\nsrc/third.ts\nsrc/fourth.ts\r', 'utf8'));
    fake.emitter.emit('close', 0);

    await expect(pending).resolves.toEqual([
      'src/first.ts',
      'src/second.ts',
      'src/third.ts',
      'src/fourth.ts',
    ]);
  });

  it('preserves exact ordering and ignore filtering across bounded batches', async () => {
    const ignored = new Set<string>();
    const expected: string[] = [];
    const lines: string[] = [];
    const totalFiles = GIT_LS_FILES_BATCH_SIZE * 2 + 17;

    for (let i = 0; i < totalFiles; i += 1) {
      const file = `src/dir-${String(i % 7)}/file-${String(i).padStart(4, '0')}.ts`;
      lines.push(file);
      if (i % 5 === 0) {
        ignored.add(file);
      } else {
        expected.push(file);
      }
    }

    const filter = createIgnoreFilter((file) => ignored.has(file));
    const collector = new WorkspaceFileCollector('/repo-batch', filter);
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);

    const pending = asInternals(collector).gitLsFiles(
      '/repo-batch',
      filter,
      Date.now() + 5_000,
    );

    // Emit all lines in one large chunk to exercise multiple bounded batch flushes inside a single data event.
    fake.stdout.emit('data', Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
    fake.emitter.emit('close', 0);

    await expect(pending).resolves.toEqual(expected);

    // Also verify small explicit batchSize on GitFileListStreamParser directly.
    const seenOrder: string[] = [];
    const smallBatchParser = new GitFileListStreamParser(
      createIgnoreFilter((file) => {
        seenOrder.push(file);
        return file.endsWith('.ignore');
      }),
      2,
    );
    smallBatchParser.push(Buffer.from('a.ts\nb.ignore\nc.ts\nd.ts\ne.ignore\nf.ts', 'utf8'));
    expect(smallBatchParser.finish()).toEqual(['a.ts', 'c.ts', 'd.ts', 'f.ts']);
    expect(seenOrder).toEqual(['a.ts', 'b.ignore', 'c.ts', 'd.ts', 'e.ignore', 'f.ts']);
  });

  it('keeps only complete lines on timeout, kills git, and detaches listeners', async () => {
    vi.useFakeTimers();
    const filter = createIgnoreFilter((file) => file === 'ignored.ts');
    const collector = new WorkspaceFileCollector('/repo-timeout', filter);
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);

    const pending = asInternals(collector).gitLsFiles(
      '/repo-timeout',
      filter,
      Date.now() + 100,
    );

    // Emit complete lines followed by an unterminated line ending with CR and an incomplete UTF-8 sequence.
    fake.stdout.emit('data', Buffer.from('a.ts\r\nignored.ts\nb.ts\npartial-cr.ts\r', 'utf8'));
    // Note: partial-cr.ts has no \n yet, so it must NOT be published on timeout.
    vi.advanceTimersByTime(100);

    const result = await pending;
    expect(result).toEqual(['a.ts', 'b.ts']);
    expect(fake.kill).toHaveBeenCalledWith('SIGKILL');
    expect(fake.stdout.listenerCount('data')).toBe(0);
    // gitLsFiles detached its own close/error listeners; only killAfter's once() listeners remain.
    expect(fake.emitter.listenerCount('close')).toBeLessThanOrEqual(1);
    expect(fake.emitter.listenerCount('error')).toBeLessThanOrEqual(1);

    // Late chunks and close after timeout must not mutate the resolved list.
    fake.stdout.emit('data', Buffer.from('\nlate.ts\n', 'utf8'));
    fake.emitter.emit('close', 0);
    expect(result).toEqual(['a.ts', 'b.ts']);
    expect(fake.emitter.listenerCount('close')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops incomplete UTF-8 trailing bytes on timeout without corrupting complete lines', async () => {
    vi.useFakeTimers();
    const collector = new WorkspaceFileCollector('/repo-utf8-timeout', createIgnoreFilter());
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);

    const pending = asInternals(collector).gitLsFiles(
      '/repo-utf8-timeout',
      createIgnoreFilter(),
      Date.now() + 50,
    );

    const validPrefix = Buffer.from('ok-café.ts\npartial-', 'utf8');
    const truncatedEmoji = Buffer.from([0xf0, 0x9f]); // first 2 bytes of 🚀
    fake.stdout.emit('data', Buffer.concat([validPrefix, truncatedEmoji]));

    vi.advanceTimersByTime(50);

    await expect(pending).resolves.toEqual(['ok-café.ts']);
    expect(fake.kill).toHaveBeenCalledWith('SIGKILL');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns empty and falls back to walkWorkspace on non-zero exit even after partial stdout', async () => {
    vi.useFakeTimers();
    const filter = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-fail', filter);
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);
    const walkSpy = vi
      .spyOn(asInternals(collector), 'walkWorkspace')
      .mockImplementation(async (_root, _cur, _ignore, acc) => {
        acc.push('walked-fallback.ts');
      });

    const collectionPromise = collector.collectWorkspaceFiles();

    fake.stdout.emit('data', Buffer.from('partial-before-failure.ts\n', 'utf8'));
    fake.emitter.emit('close', 128);

    await expect(collectionPromise).resolves.toEqual(['walked-fallback.ts']);
    expect(walkSpy).toHaveBeenCalledTimes(1);
    expect(fake.stdout.listenerCount('data')).toBe(0);
    expect(fake.emitter.listenerCount('close')).toBe(0);
    expect(fake.emitter.listenerCount('error')).toBeLessThanOrEqual(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns empty, releases watchdog timer, and falls back to walkWorkspace on spawn error', async () => {
    vi.useFakeTimers();
    const filter = createIgnoreFilter();
    const collector = new WorkspaceFileCollector('/repo-error', filter);
    const fake = createFakeGitProcess();
    vi.spyOn(asInternals(collector), 'spawnGitLsFiles').mockReturnValue(fake.proc);
    const walkSpy = vi
      .spyOn(asInternals(collector), 'walkWorkspace')
      .mockImplementation(async (_root, _cur, _ignore, acc) => {
        acc.push('walked-after-error.ts');
      });

    const collectionPromise = collector.collectWorkspaceFiles();

    fake.stdout.emit('data', Buffer.from('partial-before-error.ts\n', 'utf8'));
    fake.emitter.emit('error', new Error('spawn git ENOENT'));

    await expect(collectionPromise).resolves.toEqual(['walked-after-error.ts']);
    expect(walkSpy).toHaveBeenCalledTimes(1);
    expect(fake.stdout.listenerCount('data')).toBe(0);
    expect(fake.emitter.listenerCount('close')).toBeLessThanOrEqual(1);
    expect(fake.emitter.listenerCount('error')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('WorkspaceFileCollector fallback walk (withFileTypes)', () => {
  it('collects ordinary files without calling stat or lstat on them', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-ordinary-');
    await fs.outputFile(path.join(workspaceRoot, 'a.ts'), 'export const a = 1;\n');
    await fs.outputFile(path.join(workspaceRoot, 'b.ts'), 'export const b = 2;\n');
    await fs.outputFile(path.join(workspaceRoot, 'src', 'index.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'src', 'nested', 'util.ts'), 'export {};\n');

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    vi.spyOn(asInternals(collector), 'gitLsFiles').mockResolvedValue([]);

    const statSpy = vi.spyOn(fs, 'stat');
    const lstatSpy = vi.spyOn(fs, 'lstat');

    const files = await collector.collectWorkspaceFiles();

    expect([...files].sort()).toEqual([
      'a.ts',
      'b.ts',
      path.join('src', 'index.ts'),
      path.join('src', 'nested', 'util.ts'),
    ]);
    expect(statSpy).not.toHaveBeenCalled();

    const lstatTargets = lstatSpy.mock.calls.map(([target]) => String(target));
    // Only directories are rechecked with lstat before descent; zero ordinary files.
    expect(lstatTargets.sort()).toEqual([
      path.join(workspaceRoot, 'src'),
      path.join(workspaceRoot, 'src', 'nested'),
    ]);
  });

  it('skips built-in and ignoreFilter ignored directories without lstat or descent', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-ignored-');
    await fs.outputFile(path.join(workspaceRoot, 'README.md'), '# hello\n');
    await fs.outputFile(path.join(workspaceRoot, 'src', 'app.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.outputFile(path.join(workspaceRoot, 'node_modules', 'pkg', 'index.js'), '');
    await fs.outputFile(path.join(workspaceRoot, 'dist', 'bundle.js'), '');
    await fs.outputFile(path.join(workspaceRoot, 'build', 'out.js'), '');
    await fs.outputFile(path.join(workspaceRoot, '.next', 'cache.json'), '{}');
    await fs.outputFile(path.join(workspaceRoot, 'ignored-dir', 'secret.ts'), '');
    await fs.outputFile(path.join(workspaceRoot, 'ignored.log'), 'log');

    const filter = createIgnoreFilter(
      (rel) => rel === 'ignored-dir' || rel.startsWith(`ignored-dir${path.sep}`) || rel === 'ignored.log',
    );
    const collector = new WorkspaceFileCollector(workspaceRoot, filter);
    vi.spyOn(asInternals(collector), 'gitLsFiles').mockResolvedValue([]);

    const readdirSpy = vi.spyOn(fs, 'readdir');
    const lstatSpy = vi.spyOn(fs, 'lstat');

    const files = await collector.collectWorkspaceFiles();

    expect([...files].sort()).toEqual(['README.md', path.join('src', 'app.ts')]);

    const readdirTargets = readdirSpy.mock.calls.map(([target]) => String(target));
    const lstatTargets = lstatSpy.mock.calls.map(([target]) => String(target));
    for (const skipped of ['.git', 'node_modules', 'dist', 'build', '.next', 'ignored-dir', 'ignored.log']) {
      const fullSkipped = path.join(workspaceRoot, skipped);
      expect(readdirTargets).not.toContain(fullSkipped);
      expect(lstatTargets).not.toContain(fullSkipped);
    }
  });

  it('skips symlinks to files, symlinks to directories, and broken symlinks', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-symlinks-');
    const externalDir = await createTempWorkspace('autohand-walk-external-');
    await fs.outputFile(path.join(workspaceRoot, 'real.ts'), 'export const x = 1;\n');
    await fs.outputFile(path.join(workspaceRoot, 'real-dir', 'nested.ts'), 'export {};\n');
    await fs.outputFile(path.join(externalDir, 'outside.ts'), 'export {};\n');

    await fs.symlink(path.join(workspaceRoot, 'real.ts'), path.join(workspaceRoot, 'link-file.ts'));
    await fs.symlink(externalDir, path.join(workspaceRoot, 'link-dir'));
    await fs.symlink(
      path.join(workspaceRoot, 'does-not-exist.ts'),
      path.join(workspaceRoot, 'broken-link.ts'),
    );

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    vi.spyOn(asInternals(collector), 'gitLsFiles').mockResolvedValue([]);

    const readdirSpy = vi.spyOn(fs, 'readdir');
    const lstatSpy = vi.spyOn(fs, 'lstat');

    const files = await collector.collectWorkspaceFiles();

    expect([...files].sort()).toEqual([path.join('real-dir', 'nested.ts'), 'real.ts']);

    const readdirTargets = readdirSpy.mock.calls.map(([target]) => String(target));
    expect(readdirTargets).not.toContain(path.join(workspaceRoot, 'link-dir'));

    const lstatTargets = lstatSpy.mock.calls.map(([target]) => String(target));
    expect(lstatTargets).not.toContain(path.join(workspaceRoot, 'link-file.ts'));
    expect(lstatTargets).not.toContain(path.join(workspaceRoot, 'link-dir'));
    expect(lstatTargets).not.toContain(path.join(workspaceRoot, 'broken-link.ts'));
  });

  it('falls back to lstat when dirent type is unknown (DT_UNKNOWN)', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-unknown-');
    await fs.outputFile(path.join(workspaceRoot, 'unknown-file.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'unknown-dir', 'inside.ts'), 'export {};\n');
    await fs.symlink(
      path.join(workspaceRoot, 'unknown-file.ts'),
      path.join(workspaceRoot, 'unknown-link.ts'),
    );

    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(((
      target: fs.PathLike,
      options?: unknown,
    ) => {
      if (String(target) === workspaceRoot) {
        return Promise.resolve([
          createUnknownDirent('unknown-file.ts'),
          createUnknownDirent('unknown-dir'),
          createUnknownDirent('unknown-link.ts'),
          createUnknownDirent('vanished.ts'),
        ]);
      }
      return realReaddir(target, options as { withFileTypes: true });
    }) as typeof fs.readdir);

    const lstatSpy = vi.spyOn(fs, 'lstat');

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    const acc: string[] = [];
    await asInternals(collector).walkWorkspace(
      workspaceRoot,
      workspaceRoot,
      createIgnoreFilter(),
      acc,
      Date.now() + 5_000,
    );

    expect([...acc].sort()).toEqual([
      path.join('unknown-dir', 'inside.ts'),
      'unknown-file.ts',
    ]);

    const lstatTargets = lstatSpy.mock.calls.map(([target]) => String(target));
    expect(lstatTargets).toContain(path.join(workspaceRoot, 'unknown-file.ts'));
    expect(lstatTargets).toContain(path.join(workspaceRoot, 'unknown-dir'));
    expect(lstatTargets).toContain(path.join(workspaceRoot, 'unknown-link.ts'));
    expect(lstatTargets).toContain(path.join(workspaceRoot, 'vanished.ts'));
  });

  it('handles disappearing directories and directory-to-symlink swaps before descent without aborting', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-race-');
    const externalDir = await createTempWorkspace('autohand-walk-race-ext-');
    await fs.outputFile(path.join(workspaceRoot, 'keep.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'dir-keep', 'ok.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'dir-vanish', 'gone.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'dir-swapped', 'orig.ts'), 'export {};\n');
    await fs.outputFile(path.join(workspaceRoot, 'dir-race-after-lstat', 'late.ts'), 'export {};\n');
    await fs.outputFile(path.join(externalDir, 'escaped.ts'), 'export {};\n');

    const vanishPath = path.join(workspaceRoot, 'dir-vanish');
    const swappedPath = path.join(workspaceRoot, 'dir-swapped');
    const raceAfterLstatPath = path.join(workspaceRoot, 'dir-race-after-lstat');

    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation((async (
      target: fs.PathLike,
      options?: unknown,
    ) => {
      const entries = await realReaddir(target, options as { withFileTypes: true });
      if (String(target) === workspaceRoot) {
        // Mutate directories after readdir returns dirents, before the loop rechecks them.
        await fs.remove(vanishPath);
        await fs.remove(swappedPath);
        await fs.symlink(externalDir, swappedPath);
      }
      return entries;
    }) as typeof fs.readdir);

    const realLstat = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation((async (target: fs.PathLike) => {
      const stats = await realLstat(target);
      if (String(target) === raceAfterLstatPath) {
        await fs.remove(raceAfterLstatPath);
      }
      return stats;
    }) as typeof fs.lstat);

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    const acc: string[] = [];
    await asInternals(collector).walkWorkspace(
      workspaceRoot,
      workspaceRoot,
      createIgnoreFilter(),
      acc,
      Date.now() + 5_000,
    );

    expect([...acc].sort()).toEqual([
      path.join('dir-keep', 'ok.ts'),
      'keep.ts',
    ]);
  });

  it('returns partial results cleanly when the scan deadline is reached mid-walk', async () => {
    const workspaceRoot = await createTempWorkspace('autohand-walk-deadline-');
    await fs.outputFile(path.join(workspaceRoot, 'a.ts'), '1');
    await fs.outputFile(path.join(workspaceRoot, 'b.ts'), '2');
    await fs.outputFile(path.join(workspaceRoot, 'c.ts'), '3');
    await fs.outputFile(path.join(workspaceRoot, 'sub', 'd.ts'), '4');

    const realReaddir = fs.readdir.bind(fs);
    const readdirSpy = vi.spyOn(fs, 'readdir').mockImplementation((async (
      target: fs.PathLike,
      options?: unknown,
    ) => {
      const entries = (await realReaddir(target, options as { withFileTypes: true })) as Dirent[];
      // Deterministic order: a.ts, b.ts, c.ts, sub
      return [...entries].sort((left, right) => left.name.localeCompare(right.name));
    }) as typeof fs.readdir);

    // Date.now() is called once at walkWorkspace entry and once per loop iteration:
    // call 1 (entry): 1000 < 1050
    // call 2 (a.ts):  1010 < 1050 -> collected
    // call 3 (b.ts):  1020 < 1050 -> collected
    // call 4 (c.ts):  1050 >= 1050 -> stops cleanly
    const nowValues = [1000, 1010, 1020, 1050];
    let nowIndex = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const value = nowValues[Math.min(nowIndex, nowValues.length - 1)];
      nowIndex += 1;
      return value;
    });

    const collector = new WorkspaceFileCollector(workspaceRoot, createIgnoreFilter());
    const acc: string[] = [];
    await asInternals(collector).walkWorkspace(
      workspaceRoot,
      workspaceRoot,
      createIgnoreFilter(),
      acc,
      1050,
    );

    expect(acc).toEqual(['a.ts', 'b.ts']);
    const readdirTargets = readdirSpy.mock.calls.map(([target]) => String(target));
    expect(readdirTargets).toEqual([workspaceRoot]);
  });
});
