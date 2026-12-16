/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs-extra';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { GitIgnoreParser } from '../../utils/gitIgnore.js';
import { killAfter } from '../../utils/processTimeout.js';

/**
 * WorkspaceFileCollector module
 *
 * Extracted from AutohandAgent for better modularity.
 * Handles workspace file discovery via git or filesystem walking.
 */

const WORKSPACE_FILES_CACHE_TTL = 30000; // 30 seconds
/**
 * Upper bound for one workspace scan (git ls-files or the walk fallback). The
 * scan runs inside startup init, which the first instruction waits on, so a huge
 * or slow tree yields a partial list instead of holding the first turn.
 */
const DEFAULT_WORKSPACE_SCAN_BUDGET_MS = 5_000;
export const GIT_LS_FILES_BATCH_SIZE = 256;
const MAX_MOBILE_QUERY_RESULTS = 20;
const MAX_MOBILE_QUERY_CANDIDATES = 50_000;
const MAX_MOBILE_QUERY_TIMEOUT_MS = 2_000;
const DEFAULT_MOBILE_QUERY_TIMEOUT_MS = 750;
const SECRET_WORKSPACE_COMPONENTS = new Set([
  '.aws',
  '.azure',
  '.git',
  '.gnupg',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.secrets',
  '.ssh',
  'credentials',
  'id_dsa',
  'id_ed25519',
  'id_ecdsa',
  'id_rsa',
  'secrets',
]);
const SECRET_WORKSPACE_EXTENSIONS = ['.key', '.p12', '.pfx', '.pem'];

export interface MobileWorkspaceFileDescriptor {
  relativePath: string;
}

export interface MobileWorkspaceFileQueryResult {
  query: string;
  files: MobileWorkspaceFileDescriptor[];
  truncated: boolean;
}

export interface MobileWorkspaceFileQueryOptions {
  limit?: number;
  timeoutMs?: number;
}

export interface WorkspaceFileCollectorOptions {
  scanBudgetMs?: number;
}

export class GitFileListStreamParser {
  private readonly decoder = new StringDecoder('utf8');
  private readonly batchSize: number;
  private pendingLine = '';
  private readonly batch: string[] = [];
  private readonly files: string[] = [];

  constructor(
    private readonly ignoreFilter: GitIgnoreParser,
    batchSize: number = GIT_LS_FILES_BATCH_SIZE,
  ) {
    this.batchSize = Math.max(1, Math.trunc(batchSize));
  }

  push(chunk: Buffer | Uint8Array | string): void {
    const text = typeof chunk === 'string'
      ? chunk
      : this.decoder.write(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        );
    if (text.length === 0) {
      return;
    }
    this.consumeText(text);
  }

  finish(): string[] {
    const trailing = this.decoder.end();
    if (trailing.length > 0) {
      this.consumeText(trailing);
    }
    if (this.pendingLine.length > 0) {
      this.batch.push(this.pendingLine);
      this.pendingLine = '';
    }
    this.flushBatch();
    return this.files;
  }

  getCompleteFiles(): string[] {
    this.flushBatch();
    return this.files;
  }

  private consumeText(text: string): void {
    let start = 0;
    let newlineIndex = text.indexOf('\n', start);
    while (newlineIndex !== -1) {
      const segment = text.slice(start, newlineIndex);
      const line = this.pendingLine.length > 0 ? this.pendingLine + segment : segment;
      this.pendingLine = '';
      this.batch.push(line);
      if (this.batch.length >= this.batchSize) {
        this.flushBatch();
      }
      start = newlineIndex + 1;
      newlineIndex = text.indexOf('\n', start);
    }
    if (start < text.length) {
      this.pendingLine += text.slice(start);
    }
    this.flushBatch();
  }

  private flushBatch(): void {
    if (this.batch.length === 0) {
      return;
    }
    for (let i = 0; i < this.batch.length; i += 1) {
      const file = this.batch[i].trim();
      if (file.length > 0 && !this.ignoreFilter.isIgnored(file)) {
        this.files.push(file);
      }
    }
    this.batch.length = 0;
  }
}

interface InFlightWorkspaceCollection {
  workspaceRoot: string;
  ignoreFilter: GitIgnoreParser;
  generation: number;
  abortController: AbortController;
  promise: Promise<string[]>;
}

export function isSafeMobileWorkspaceRelativePath(value: string): boolean {
  if (
    value.length === 0
    || value.length > 1_000
    || value !== value.trim()
    || value.startsWith('/')
    || value.startsWith('~')
    || value.includes('\\')
    || value.includes('\0')
    || /[\r\n]/.test(value)
    || /^[A-Za-z]:/.test(value)
  ) {
    return false;
  }

  const components = value.split('/');
  if (
    components.some((component) => !component || component === '.' || component === '..')
  ) {
    return false;
  }

  return !components.some((component) => {
    const normalized = component.toLowerCase();
    return normalized === '.env'
      || normalized.startsWith('.env.')
      || normalized === 'credentials'
      || normalized.startsWith('credentials.')
      || normalized === 'secrets'
      || normalized.startsWith('secrets.')
      || SECRET_WORKSPACE_COMPONENTS.has(normalized)
      || SECRET_WORKSPACE_EXTENSIONS.some((extension) => normalized.endsWith(extension));
  });
}

function mobileFileRank(relativePath: string, query: string): number | null {
  if (!query) return 0;
  const normalizedPath = relativePath.toLowerCase();
  const normalizedFilename = path.posix.basename(normalizedPath);
  if (normalizedFilename === query) return 0;
  if (normalizedFilename.startsWith(query)) return 1;
  if (normalizedFilename.includes(query)) return 2;
  if (normalizedPath.startsWith(query)) return 3;
  if (normalizedPath.includes(query)) return 4;
  return null;
}

function mobileFileBefore(
  left: { relativePath: string; rank: number },
  right: { relativePath: string; rank: number },
): number {
  if (left.rank !== right.rank) return left.rank - right.rank;
  const leftFilename = path.posix.basename(left.relativePath);
  const rightFilename = path.posix.basename(right.relativePath);
  if (leftFilename.length !== rightFilename.length) {
    return leftFilename.length - rightFilename.length;
  }
  if (left.relativePath < right.relativePath) return -1;
  if (left.relativePath > right.relativePath) return 1;
  return 0;
}

export class WorkspaceFileCollector {
  private workspaceFiles: string[] = [];
  private workspaceFilesCachedAt = 0;
  private refreshGeneration = 0;
  private inFlightCollection: InFlightWorkspaceCollection | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private workspaceRoot: string,
    private ignoreFilter: GitIgnoreParser,
    private readonly options: WorkspaceFileCollectorOptions = {},
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.refreshGeneration += 1;
    const previous = this.inFlightCollection;
    this.inFlightCollection = null;
    previous?.abortController.abort();
    this.listeners.clear();
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Listener errors must never disrupt workspace file collection.
      }
    }
  }

  setWorkspace(workspaceRoot: string, ignoreFilter: GitIgnoreParser): void {
    this.workspaceRoot = workspaceRoot;
    this.ignoreFilter = ignoreFilter;
    this.workspaceFiles = [];
    this.workspaceFilesCachedAt = 0;
    this.refreshGeneration += 1;
    const previous = this.inFlightCollection;
    this.inFlightCollection = null;
    previous?.abortController.abort();
    this.notifyListeners();
  }

  /**
   * Return cached workspace files immediately (no I/O).
   * Used by promptForInstruction to avoid blocking the prompt.
   */
  getCachedFiles(): string[] {
    return this.workspaceFiles;
  }

  /**
   * Collect all workspace files, using cache if fresh
   * Falls back to filesystem walk if git ls-files fails
   */
  async collectWorkspaceFiles(forceRefresh = false): Promise<string[]> {
    // Use cached files if still fresh (avoid blocking git ls-files on every turn)
    const now = Date.now();
    if (
      !forceRefresh
      && this.workspaceFiles.length > 0
      && (now - this.workspaceFilesCachedAt) < WORKSPACE_FILES_CACHE_TTL
    ) {
      return this.workspaceFiles;
    }

    if (forceRefresh) {
      this.refreshGeneration += 1;
    }

    const workspaceRoot = this.workspaceRoot;
    const ignoreFilter = this.ignoreFilter;
    const generation = this.refreshGeneration;

    if (
      this.inFlightCollection
      && this.inFlightCollection.workspaceRoot === workspaceRoot
      && this.inFlightCollection.ignoreFilter === ignoreFilter
      && this.inFlightCollection.generation === generation
    ) {
      return this.inFlightCollection.promise;
    }

    const abortController = new AbortController();
    const entry: InFlightWorkspaceCollection = {
      workspaceRoot,
      ignoreFilter,
      generation,
      abortController,
      promise: Promise.resolve([]),
    };

    const promise = this.runWorkspaceCollection(
      workspaceRoot,
      ignoreFilter,
      generation,
      now,
      abortController.signal,
    )
      .finally(() => {
        if (this.inFlightCollection === entry) {
          this.inFlightCollection = null;
        }
      });

    entry.promise = promise;
    this.inFlightCollection = entry;
    return promise;
  }

  private isCurrentCollection(
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    generation: number,
  ): boolean {
    return (
      this.refreshGeneration === generation
      && this.workspaceRoot === workspaceRoot
      && this.ignoreFilter === ignoreFilter
    );
  }

  private async runWorkspaceCollection(
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    generation: number,
    startedAt: number,
    signal?: AbortSignal,
  ): Promise<string[]> {
    // Load files silently without spinner to avoid blocking startup
    // The 30-second cache ensures this is fast on subsequent calls
    const deadline = startedAt + (this.options.scanBudgetMs ?? DEFAULT_WORKSPACE_SCAN_BUDGET_MS);
    try {
      if (signal?.aborted) {
        return [];
      }
      const files = await this.gitLsFiles(workspaceRoot, ignoreFilter, deadline, signal);
      if (signal?.aborted || !this.isCurrentCollection(workspaceRoot, ignoreFilter, generation)) {
        return files;
      }
      if (files.length > 0) {
        this.workspaceFiles = files;
        this.workspaceFilesCachedAt = startedAt;
        this.notifyListeners();
        return files;
      }

      // Fallback to filesystem walk if git fails
      const walkedFiles: string[] = [];
      await this.walkWorkspace(workspaceRoot, workspaceRoot, ignoreFilter, walkedFiles, deadline, signal);
      if (signal?.aborted || !this.isCurrentCollection(workspaceRoot, ignoreFilter, generation)) {
        return walkedFiles;
      }
      this.workspaceFiles = walkedFiles;
      this.workspaceFilesCachedAt = startedAt;
      this.notifyListeners();
      return walkedFiles;
    } catch {
      if (signal?.aborted || !this.isCurrentCollection(workspaceRoot, ignoreFilter, generation)) {
        return [];
      }
      // Return cached files if available, otherwise empty array
      return this.workspaceFiles.length > 0 ? this.workspaceFiles : [];
    }
  }

  async queryWorkspaceFiles(
    query: string,
    options: MobileWorkspaceFileQueryOptions = {},
  ): Promise<MobileWorkspaceFileQueryResult> {
    const limit = Math.min(
      Math.max(Math.trunc(options.limit ?? 8), 1),
      MAX_MOBILE_QUERY_RESULTS,
    );
    const timeoutMs = Math.min(
      Math.max(Math.trunc(options.timeoutMs ?? DEFAULT_MOBILE_QUERY_TIMEOUT_MS), 1),
      MAX_MOBILE_QUERY_TIMEOUT_MS,
    );
    if (
      query.length > 200
      || query.includes('\0')
      || /[\r\n]/.test(query)
    ) {
      return { query, files: [], truncated: false };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<MobileWorkspaceFileQueryResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({ query, files: [], truncated: true });
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      return await Promise.race([
        this.performMobileWorkspaceFileQuery(query, limit),
        timeout,
      ]);
    } catch {
      return { query, files: [], truncated: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async performMobileWorkspaceFileQuery(
    query: string,
    limit: number,
  ): Promise<MobileWorkspaceFileQueryResult> {
    const collectedFiles = await this.collectWorkspaceFiles(true);
    const candidateLimitReached = collectedFiles.length > MAX_MOBILE_QUERY_CANDIDATES;
    const normalizedQuery = query.trim().toLowerCase();
    const ranked = collectedFiles
      .slice(0, MAX_MOBILE_QUERY_CANDIDATES)
      .map((file) => file.split(path.sep).join('/'))
      .filter(isSafeMobileWorkspaceRelativePath)
      .flatMap((relativePath) => {
        const rank = mobileFileRank(relativePath, normalizedQuery);
        return rank === null ? [] : [{ relativePath, rank }];
      })
      .sort(mobileFileBefore);

    const workspaceRealPath = await fs.realpath(this.workspaceRoot);
    const files: MobileWorkspaceFileDescriptor[] = [];
    let truncated = candidateLimitReached;
    for (const candidate of ranked) {
      if (!await this.isContainedWorkspaceFile(workspaceRealPath, candidate.relativePath)) {
        continue;
      }
      if (files.length >= limit) {
        truncated = true;
        break;
      }
      files.push({ relativePath: candidate.relativePath });
    }

    return { query, files, truncated };
  }

  private async isContainedWorkspaceFile(
    workspaceRealPath: string,
    relativePath: string,
  ): Promise<boolean> {
    try {
      const candidateRealPath = await fs.realpath(path.resolve(this.workspaceRoot, relativePath));
      const relativeRealPath = path.relative(workspaceRealPath, candidateRealPath);
      if (
        relativeRealPath === ''
        || relativeRealPath === '..'
        || relativeRealPath.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativeRealPath)
      ) {
        return false;
      }
      return (await fs.stat(candidateRealPath)).isFile();
    } catch {
      return false;
    }
  }

  private spawnGitLsFiles(workspaceRoot: string): ChildProcess {
    return spawn('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: workspaceRoot,
    });
  }

  /**
   * Use git ls-files to get tracked and untracked files (respecting .gitignore)
   */
  private async gitLsFiles(
    workspaceRoot: string,
    ignoreFilter: GitIgnoreParser,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<string[]> {
    if (signal?.aborted) {
      return [];
    }
    return new Promise((resolve) => {
      const proc = this.spawnGitLsFiles(workspaceRoot);
      const parser = new GitFileListStreamParser(ignoreFilter);

      let settled = false;

      const onData = (chunk: Buffer | Uint8Array | string): void => {
        if (settled) return;
        parser.push(chunk);
      };

      const onClose = (code: number | null): void => {
        if (code === 0) {
          settle(parser.finish());
          return;
        }
        settle([]);
      };

      const onError = (): void => {
        settle([]);
      };

      const onAbort = (): void => {
        if (settled) return;
        proc.kill('SIGKILL');
        settle([]);
      };

      const cleanupListeners = (): void => {
        proc.stdout?.off('data', onData);
        proc.off('close', onClose);
        proc.off('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };

      const settle = (result: string[]): void => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        resolve(result);
      };

      // Settle on the budget rather than on 'close': a killed git may leave a
      // grandchild holding the stdout pipe, and 'close' would wait for it.
      // killAfter releases the watchdog itself once the child closes or errors.
      killAfter(proc, Math.max(0, deadline - Date.now()), () => {
        if (settled) return;
        proc.kill('SIGKILL');
        // Keep only complete lines; the kill may have landed mid-entry.
        settle(parser.getCompleteFiles());
      });

      signal?.addEventListener('abort', onAbort, { once: true });
      proc.stdout?.on('data', onData);
      proc.on('close', onClose);
      proc.on('error', onError);
    });
  }

  /**
   * Recursively walk workspace directory tree
   */
  private async walkWorkspace(
    workspaceRoot: string,
    current: string,
    ignoreFilter: GitIgnoreParser,
    acc: string[],
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted || Date.now() >= deadline) {
      return;
    }
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      // Directory doesn't exist or can't be read
      return;
    }
    for (const entry of entries) {
      if (signal?.aborted || Date.now() >= deadline) {
        return;
      }
      const full = path.join(current, entry.name);
      const rel = path.relative(workspaceRoot, full);
      if (rel === '' || this.shouldSkipPath(rel) || ignoreFilter.isIgnored(rel)) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isFile()) {
        acc.push(rel);
        continue;
      }
      if (
        entry.isBlockDevice()
        || entry.isCharacterDevice()
        || entry.isFIFO()
        || entry.isSocket()
      ) {
        continue;
      }
      // Directories are rechecked before descent so an entry removed or swapped
      // to a symlink between readdir and descent is not followed; unknown dirent
      // types (DT_UNKNOWN) also fall back to lstat.
      try {
        const stats = await fs.lstat(full);
        if (signal?.aborted) {
          return;
        }
        if (stats.isSymbolicLink()) {
          continue;
        }
        if (stats.isDirectory()) {
          await this.walkWorkspace(workspaceRoot, full, ignoreFilter, acc, deadline, signal);
        } else if (stats.isFile()) {
          acc.push(rel);
        }
      } catch {
        // File doesn't exist or can't be accessed, skip it
        continue;
      }
    }
  }

  /**
   * Check if path should be skipped (common build/dependency directories)
   */
  private shouldSkipPath(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, '/');
    return (
      normalized.startsWith('.git') ||
      normalized.startsWith('node_modules') ||
      normalized.startsWith('dist') ||
      normalized.startsWith('build') ||
      normalized.startsWith('.next')
    );
  }
}
