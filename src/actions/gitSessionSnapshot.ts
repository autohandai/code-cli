/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

export interface GitStatusEntry {
  status: string;
  path: string;
  originalPath?: string;
}

export interface AutoCommitSnapshot {
  repositoryRoot: string;
  gitDirectory: string;
  status: string;
  files: ReadonlyMap<string, string>;
  indexEntries: ReadonlyMap<string, string>;
  dirtyPaths: ReadonlySet<string>;
}

const gitOptions = { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 } as const;
const statusArgs = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
const pathsArgs = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
const indexArgs = ['ls-files', '--stage', '-z'];
const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
const execFileAsync = promisify(execFile);

export function readSnapshotGit(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { ...gitOptions, cwd });
  if (result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || 'Unable to read Git state');
  return result.stdout;
}

export function readGitStatus(cwd: string): { raw: string; entries: GitStatusEntry[] } {
  return parseGitStatus(readSnapshotGit(cwd, statusArgs));
}

function parseGitStatus(raw: string): { raw: string; entries: GitStatusEntry[] } {
  const chunks = raw.split('\0');
  const entries: GitStatusEntry[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const line = chunks[i];
    if (!line) continue;
    const status = line.slice(0, 2);
    const entry: GitStatusEntry = { status, path: line.slice(3) };
    if (status.includes('R') || status.includes('C')) entry.originalPath = chunks[++i];
    entries.push(entry);
  }
  return { raw, entries };
}

export function statusEntryPaths(entry: GitStatusEntry): string[] {
  return entry.status.includes('R') && entry.originalPath ? [entry.originalPath, entry.path] : [entry.path];
}

export function readGitIndex(cwd: string): Map<string, string> {
  return parseGitIndex(readSnapshotGit(cwd, indexArgs));
}

function parseGitIndex(raw: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of raw.split('\0')) {
    if (!line) continue;
    const separator = line.indexOf('\t');
    const name = line.slice(separator + 1);
    const value = line.slice(0, separator);
    entries.set(name, (entries.get(name) ?? '') + value + '\n');
  }
  return entries;
}

function gitPath(root: string, relative: string): string {
  const file = path.resolve(root, relative);
  const location = path.relative(root, file);
  if (location === '..' || location.startsWith('..' + path.sep) || path.isAbsolute(location)) throw new Error('Git path is outside the repository');
  return file;
}

function checkResolvedPath(root: string, file: string): void {
  const resolved = path.relative(root, file);
  if (resolved === '..' || resolved.startsWith('..' + path.sep) || path.isAbsolute(resolved)) throw new Error('Git path resolves outside the repository');
}

function checkIdentity(relative: string, initial: fs.Stats, current: fs.Stats): void {
  if (current.ino !== initial.ino || current.dev !== initial.dev) throw new Error('File changed while capturing Git state: ' + relative);
}

function checkUnchanged(relative: string, current: fs.Stats, after: fs.Stats): void {
  if (after.size !== current.size || after.mtimeMs !== current.mtimeMs || after.ctimeMs !== current.ctimeMs) throw new Error('File changed while capturing Git state: ' + relative);
}

export function fingerprintGitPath(root: string, relative: string): string {
  const file = gitPath(root, relative);
  let stat: fs.Stats;
  try { stat = fs.lstatSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'; throw error; }
  if (stat.isSymbolicLink()) return 'symlink:' + fs.readlinkSync(file);
  if (stat.isDirectory()) return 'gitlink:' + readSnapshotGit(file, ['rev-parse', 'HEAD']).trim();
  if (!stat.isFile()) throw new Error('Cannot safely fingerprint ' + relative);
  checkResolvedPath(root, fs.realpathSync(file));
  const hash = createHash('sha256');
  const descriptor = fs.openSync(file, readFlags);
  try {
    const current = fs.fstatSync(descriptor);
    checkIdentity(relative, stat, current);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size: number;
    while ((size = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
    checkUnchanged(relative, current, fs.fstatSync(descriptor));
  } finally { fs.closeSync(descriptor); }
  return 'file:' + (stat.mode & 0o111) + ':' + hash.digest('hex');
}

function parsePaths(raw: string): string[] {
  const paths = [...new Set(raw.split('\0').filter(Boolean))];
  if (paths.length > 100_000) throw new Error('Repository exceeds the safe automatic-commit snapshot limit');
  return paths;
}

export function captureAutoCommitSnapshot(cwd: string): AutoCommitSnapshot {
  const repositoryRoot = fs.realpathSync(readSnapshotGit(cwd, ['rev-parse', '--show-toplevel']).trim());
  const gitDirectory = readSnapshotGit(repositoryRoot, ['rev-parse', '--absolute-git-dir']).trim();
  const status = readGitStatus(repositoryRoot);
  const paths = parsePaths(readSnapshotGit(repositoryRoot, pathsArgs));
  return {
    repositoryRoot, gitDirectory, status: status.raw,
    files: new Map(paths.map(file => [file, fingerprintGitPath(repositoryRoot, file)])),
    indexEntries: readGitIndex(repositoryRoot),
    dirtyPaths: new Set(status.entries.flatMap(statusEntryPaths)),
  };
}

async function readGit(cwd: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const { stdout } = await execFileAsync('git', args, { ...gitOptions, cwd, signal });
  return stdout;
}

async function fingerprintFile(root: string, relative: string, buffer: Buffer, signal: AbortSignal): Promise<string> {
  const file = gitPath(root, relative);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
  if (stat.isSymbolicLink()) return 'symlink:' + await fs.promises.readlink(file);
  if (stat.isDirectory()) return 'gitlink:' + (await readGit(file, ['rev-parse', 'HEAD'], signal)).trim();
  if (!stat.isFile()) throw new Error('Cannot safely fingerprint ' + relative);
  checkResolvedPath(root, await fs.promises.realpath(file));
  signal.throwIfAborted();
  const descriptor = await fs.promises.open(file, readFlags);
  try {
    const current = await descriptor.stat();
    checkIdentity(relative, stat, current);
    const hash = createHash('sha256');
    while (true) {
      signal.throwIfAborted();
      const { bytesRead } = await descriptor.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    checkUnchanged(relative, current, await descriptor.stat());
    return 'file:' + (stat.mode & 0o111) + ':' + hash.digest('hex');
  } finally {
    await descriptor.close();
  }
}

async function captureSessionSnapshot(cwd: string, signal: AbortSignal): Promise<AutoCommitSnapshot> {
  const root = await readGit(cwd, ['rev-parse', '--show-toplevel'], signal);
  const repositoryRoot = await fs.promises.realpath(root.trim());
  const gitDirectory = (await readGit(repositoryRoot, ['rev-parse', '--absolute-git-dir'], signal)).trim();
  const status = parseGitStatus(await readGit(repositoryRoot, statusArgs, signal));
  const paths = parsePaths(await readGit(repositoryRoot, pathsArgs, signal));
  const fingerprints = new Array<string>(paths.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    while (next < paths.length) {
      signal.throwIfAborted();
      const index = next++;
      fingerprints[index] = await fingerprintFile(repositoryRoot, paths[index], buffer, signal);
    }
  };
  // Leave room in the filesystem thread pool for the session and composer
  // while offloaded files download. Drain already-open handles on failure.
  const workers = Array.from({ length: Math.min(paths.length, 2) }, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    next = paths.length;
    await Promise.allSettled(workers);
    throw error;
  }
  return {
    repositoryRoot, gitDirectory, status: status.raw,
    files: new Map(paths.map((file, index) => [file, fingerprints[index]])),
    indexEntries: parseGitIndex(await readGit(repositoryRoot, indexArgs, signal)),
    dirtyPaths: new Set(status.entries.flatMap(statusEntryPaths)),
  };
}

export interface SessionGitState {
  workspaceRoot: string;
  sessionGitSnapshot?: AutoCommitSnapshot | null;
  sessionGitSnapshotError?: string;
  sessionGitSnapshotFinalized?: boolean;
}

interface PendingSnapshot {
  controller: AbortController;
  ready: Promise<boolean>;
}

const pending = new WeakMap<SessionGitState, PendingSnapshot>();

export function pendingSessionGitSnapshot(runtime: SessionGitState): Promise<boolean> | undefined {
  return pending.get(runtime)?.ready;
}

function cancelPendingSnapshot(runtime: SessionGitState): void {
  const snapshot = pending.get(runtime);
  pending.delete(runtime);
  snapshot?.controller.abort();
}

/** A new session captures its baseline at the first instruction, after setup. */
export function resetSessionGitSnapshot(runtime: SessionGitState | undefined): void {
  if (!runtime) return;
  cancelPendingSnapshot(runtime);
  delete runtime.sessionGitSnapshot;
  delete runtime.sessionGitSnapshotError;
  runtime.sessionGitSnapshotFinalized = false;
}

export function initializeSessionGitSnapshot(runtime: SessionGitState | undefined, force = false): void {
  if (!runtime?.workspaceRoot) return;
  if (!force && runtime.sessionGitSnapshot !== undefined) return;
  cancelPendingSnapshot(runtime);
  runtime.sessionGitSnapshotFinalized = false;
  try {
    runtime.sessionGitSnapshot = captureAutoCommitSnapshot(runtime.workspaceRoot);
    runtime.sessionGitSnapshotError = undefined;
  } catch (error) {
    runtime.sessionGitSnapshot = null;
    runtime.sessionGitSnapshotError = error instanceof Error ? error.message : 'Unable to capture Git state';
  }
}

/** Freeze the baseline after setup, before the first agent instruction can edit files. */
export function finalizeSessionGitSnapshot(runtime: SessionGitState): void {
  if (runtime.sessionGitSnapshotFinalized) return;
  initializeSessionGitSnapshot(runtime, true);
  runtime.sessionGitSnapshotFinalized = true;
}

/** Keep a single baseline across queued turns. A reset must never publish the old session's result. */
export function prepareSessionGitSnapshot(runtime: SessionGitState, shutdown?: AbortSignal): Promise<boolean> {
  if (runtime.sessionGitSnapshotFinalized || !runtime.workspaceRoot) return Promise.resolve(true);
  const current = pendingSessionGitSnapshot(runtime);
  if (current) return current;
  const cwd = runtime.workspaceRoot;
  const controller = new AbortController();
  const signal = shutdown ? AbortSignal.any([controller.signal, shutdown]) : controller.signal;
  const ready = captureSessionSnapshot(cwd, signal).then(
    snapshot => ({ snapshot, error: undefined }),
    (error: unknown) => ({
      snapshot: null,
      error: error instanceof Error ? error.message : 'Unable to capture Git state',
    }),
  ).then(({ snapshot, error }) => {
    if (signal.aborted || runtime.workspaceRoot !== cwd) return false;
    runtime.sessionGitSnapshot = snapshot;
    runtime.sessionGitSnapshotError = error;
    runtime.sessionGitSnapshotFinalized = true;
    return true;
  }).finally(() => {
    if (pending.get(runtime)?.controller === controller) pending.delete(runtime);
  });
  pending.set(runtime, { controller, ready });
  return ready;
}
