/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFile } from 'node:child_process';
import type { LLMRequest, LLMResponse } from '../../types.js';
import type { MemoryManager } from '../../memory/MemoryManager.js';
import type { MemoryEntry } from '../../memory/types.js';
import {
  isDreamingState,
  type DreamConfig,
  type DreamContext,
  type DreamCycleSummary,
  type DreamFocus,
  type DreamInsight,
  type DreamSnapshot,
  type DreamState,
} from './types.js';

const MIN_INSIGHT_LENGTH = 12;
const MAX_DIFF_CHARS = 6_000;
const GIT_COMMAND_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER_BYTES = 512 * 1024;
const MS_PER_MINUTE = 60_000;

export interface DreamLLMClient {
  complete: (req: LLMRequest) => Promise<LLMResponse>;
}

export type DreamMemoryStore = Pick<MemoryManager, 'store' | 'list' | 'getProjectMemoryScope'>;

export interface DreamEngineOptions {
  config: DreamConfig;
  workspaceRoot: string;
  llm: DreamLLMClient;
  memoryManager: DreamMemoryStore;
  gatherContext?: (workspaceRoot: string, signal: AbortSignal) => Promise<DreamContext>;
  isBusy?: () => boolean;
  onStateChange?: (snapshot: DreamSnapshot) => void;
  onInsightsSaved?: (summary: DreamCycleSummary) => void;
  now?: () => number;
}

interface ActiveDreamCycle {
  controller: AbortController;
  startedAt: string;
  focus: DreamFocus;
  streamBuffer: string;
  parsedInsights: DreamInsight[] | null;
  expectedScope: string | undefined;
  interrupted: boolean;
  finalizePromise: Promise<DreamCycleSummary> | null;
  completionPromise: Promise<DreamCycleSummary>;
  resolveCompletion: (summary: DreamCycleSummary) => void;
}

function clampIdleMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    return 10;
  }
  return Math.max(1, minutes);
}

function clampMaxMemories(maxMemories: number): number {
  if (!Number.isFinite(maxMemories)) {
    return 3;
  }
  return Math.min(10, Math.max(1, Math.floor(maxMemories)));
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === 'AbortError' || ('code' in error && error.code === 'ABORT_ERR');
  }
  return false;
}

function createAbortError(): Error {
  const err = new Error('Dream reflection aborted');
  err.name = 'AbortError';
  return err;
}

function runGitReadOnly(workspaceRoot: string, args: string[], signal: AbortSignal): Promise<string> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: workspaceRoot,
        signal,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) {
          if (signal.aborted || isAbortError(error)) {
            reject(createAbortError());
            return;
          }
          resolve('');
          return;
        }
        resolve(typeof stdout === 'string' ? stdout.trim() : '');
      },
    );
  });
}

function hasUncommittedGitStatus(gitStatus: string): boolean {
  if (!gitStatus) {
    return false;
  }
  return gitStatus
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith('##'));
}

export async function gatherDefaultDreamContext(
  workspaceRoot: string,
  signal: AbortSignal,
): Promise<DreamContext> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const [gitStatus, gitDiffStat, rawDiff, recentCommits] = await Promise.all([
    runGitReadOnly(workspaceRoot, ['status', '-sb'], signal),
    runGitReadOnly(workspaceRoot, ['diff', 'HEAD', '--stat'], signal),
    runGitReadOnly(workspaceRoot, ['diff', 'HEAD'], signal),
    runGitReadOnly(workspaceRoot, ['log', '-n', '3', '--oneline'], signal),
  ]);

  if (signal.aborted) {
    throw createAbortError();
  }

  const gitDiff = rawDiff.length > MAX_DIFF_CHARS
    ? `${rawDiff.slice(0, MAX_DIFF_CHARS)}\n... [truncated]`
    : rawDiff;

  const hasChanges = hasUncommittedGitStatus(gitStatus)
    || gitDiffStat.length > 0
    || gitDiff.length > 0
    || recentCommits.length > 0;

  return {
    focus: hasChanges ? 'last-change' : 'repository',
    gitStatus,
    gitDiffStat,
    gitDiff,
    recentCommits,
  };
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const closedFenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i);
  if (closedFenceMatch) {
    return closedFenceMatch[1].trim();
  }
  const openFenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*)$/i);
  if (openFenceMatch) {
    return openFenceMatch[1].trim();
  }
  return trimmed;
}

function normalizeCandidate(candidate: unknown): DreamInsight | null {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    return null;
  }

  const record = candidate as Record<string, unknown>;
  if (typeof record.content !== 'string') {
    return null;
  }

  const content = record.content.trim();
  if (content.length < MIN_INSIGHT_LENGTH) {
    return null;
  }

  const tagSet = new Set<string>(['dream']);
  if (Array.isArray(record.tags)) {
    for (const rawTag of record.tags) {
      if (typeof rawTag === 'string') {
        const normalized = rawTag.trim().toLowerCase();
        if (normalized.length > 0) {
          tagSet.add(normalized);
        }
      }
    }
  }

  return {
    content,
    tags: [...tagSet],
  };
}

/**
 * Scans a possibly truncated or prose-wrapped string for balanced JSON objects,
 * respecting string literals and escape sequences so partial streams preserve
 * every completed insight object.
 */
function extractBalancedJsonObjects(text: string): unknown[] {
  const results: unknown[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objectStart = -1;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        objectStart = i;
      }
      depth += 1;
      continue;
    }

    if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && objectStart !== -1) {
        const slice = text.slice(objectStart, i + 1);
        objectStart = -1;
        try {
          results.push(JSON.parse(slice));
        } catch {
          // Ignore malformed object slices
        }
      }
    }
  }

  return results;
}

export function parseDreamInsights(raw: string, maxCount: number): DreamInsight[] {
  const limit = Math.max(0, Math.floor(maxCount));
  if (limit === 0 || !raw || !raw.trim()) {
    return [];
  }

  const cleaned = stripMarkdownFences(raw);
  let candidates: unknown[] = [];

  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      candidates = parsed;
    } else if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      if (Array.isArray(record.insights)) {
        candidates = record.insights;
      } else if (Array.isArray(record.memories)) {
        candidates = record.memories;
      } else if (typeof record.content === 'string') {
        candidates = [record];
      }
    }
  } catch {
    candidates = extractBalancedJsonObjects(cleaned);
  }

  const insights: DreamInsight[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (insights.length >= limit) {
      break;
    }
    const normalized = normalizeCandidate(candidate);
    if (!normalized) {
      continue;
    }
    const dedupeKey = normalized.content.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    insights.push(normalized);
  }

  return insights;
}

function buildReflectionPrompt(context: DreamContext, maxMemories: number): LLMRequest['messages'] {
  const sections: string[] = [
    `Focus: ${context.focus}`,
  ];

  if (context.gitStatus) {
    sections.push(`## git status -sb\n${context.gitStatus}`);
  }
  if (context.gitDiffStat) {
    sections.push(`## git diff HEAD --stat\n${context.gitDiffStat}`);
  }
  if (context.gitDiff) {
    sections.push(`## git diff HEAD\n${context.gitDiff}`);
  }
  if (context.recentCommits) {
    sections.push(`## recent commits\n${context.recentCommits}`);
  }

  return [
    {
      role: 'system',
      content: [
        'You are performing a quiet, read-only background reflection on a software repository.',
        'Return ONLY a JSON array of up to ' + String(maxMemories) + ' concrete, high-signal improvement suggestions.',
        'Each item must have the shape: { "content": string, "tags": string[] }.',
        'Keep each suggestion specific, actionable, and concise (1-2 sentences). Do not include markdown prose outside JSON.',
      ].join(' '),
    },
    {
      role: 'user',
      content: sections.join('\n\n'),
    },
  ];
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // Attach a noop catch so the underlying promise never causes an unhandled rejection
    promise.catch(() => undefined);
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError());
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class DreamEngine {
  private config: DreamConfig;
  private readonly workspaceRoot: string;
  private readonly llm: DreamLLMClient;
  private readonly memoryManager: DreamMemoryStore;
  private readonly gatherContext: (workspaceRoot: string, signal: AbortSignal) => Promise<DreamContext>;
  private readonly isBusyCallback?: () => boolean;
  private onStateChange?: (snapshot: DreamSnapshot) => void;
  private onInsightsSaved?: (summary: DreamCycleSummary) => void;
  private readonly now: () => number;

  private state: DreamState;
  private busy = false;
  private disposed = false;
  private lastActivityAt: number;
  private lastDream?: DreamCycleSummary;
  private totalSavedInSession = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCycle: ActiveDreamCycle | null = null;

  constructor(options: DreamEngineOptions) {
    this.config = {
      enabled: options.config.enabled,
      idleTimeoutMinutes: clampIdleMinutes(options.config.idleTimeoutMinutes),
      maxMemoriesPerDream: clampMaxMemories(options.config.maxMemoriesPerDream),
      scope: options.config.scope,
    };
    this.workspaceRoot = options.workspaceRoot;
    this.llm = options.llm;
    this.memoryManager = options.memoryManager;
    this.gatherContext = options.gatherContext ?? gatherDefaultDreamContext;
    this.isBusyCallback = options.isBusy;
    this.onStateChange = options.onStateChange;
    this.onInsightsSaved = options.onInsightsSaved;
    this.now = options.now ?? (() => Date.now());
    this.lastActivityAt = this.now();
    this.state = this.config.enabled ? 'armed' : 'disabled';
  }

  getSnapshot(): DreamSnapshot {
    return {
      state: this.state,
      enabled: this.config.enabled,
      idleTimeoutMs: this.getIdleTimeoutMs(),
      isDreaming: isDreamingState(this.state),
      lastActivityAt: this.lastActivityAt,
      ...(this.lastDream ? { lastDream: this.lastDream } : {}),
      totalSavedInSession: this.totalSavedInSession,
    };
  }

  start(): void {
    this.arm();
  }

  arm(): void {
    if (this.disposed) {
      return;
    }

    this.clearTimer();

    if (!this.config.enabled) {
      this.transitionTo('disabled');
      return;
    }

    if (this.activeCycle !== null) {
      return;
    }

    this.transitionTo('armed');

    if (this.busy) {
      return;
    }

    this.idleTimer = setTimeout(() => {
      this.handleIdleTimeout();
    }, this.getIdleTimeoutMs());
  }

  recordUserActivity(): void {
    if (this.disposed) {
      return;
    }

    this.lastActivityAt = this.now();

    if (this.activeCycle || isDreamingState(this.state)) {
      void this.interrupt();
      return;
    }

    if (this.config.enabled) {
      this.arm();
    }
  }

  setBusy(busy: boolean): void {
    if (this.disposed) {
      return;
    }

    this.busy = busy;

    if (busy) {
      this.clearTimer();
      if (this.activeCycle || isDreamingState(this.state)) {
        void this.interrupt();
      }
      return;
    }

    this.lastActivityAt = this.now();
    if (this.config.enabled && !this.activeCycle && !isDreamingState(this.state)) {
      this.arm();
    }
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }

    this.config = { ...this.config, enabled };

    if (!enabled) {
      this.clearTimer();
      if (this.activeCycle || isDreamingState(this.state)) {
        void this.interrupt();
      } else {
        this.transitionTo('disabled');
      }
      return;
    }

    if (!this.activeCycle && !isDreamingState(this.state)) {
      this.arm();
    } else {
      this.emitStateChange();
    }
  }

  setIdleTimeoutMinutes(minutes: number): void {
    if (this.disposed) {
      return;
    }

    const clamped = clampIdleMinutes(minutes);
    this.config = { ...this.config, idleTimeoutMinutes: clamped };

    if (this.state === 'armed' && this.config.enabled && !this.busy) {
      this.arm();
    } else {
      this.emitStateChange();
    }
  }

  async triggerNow(): Promise<DreamCycleSummary | null> {
    if (this.disposed) {
      return null;
    }

    if (this.activeCycle) {
      return this.activeCycle.completionPromise;
    }

    this.clearTimer();

    let resolveCompletion!: (summary: DreamCycleSummary) => void;
    const completionPromise = new Promise<DreamCycleSummary>((resolve) => {
      resolveCompletion = resolve;
    });

    const cycle: ActiveDreamCycle = {
      controller: new AbortController(),
      startedAt: new Date(this.now()).toISOString(),
      focus: 'repository',
      streamBuffer: '',
      parsedInsights: null,
      expectedScope: this.memoryManager.getProjectMemoryScope?.(),
      interrupted: false,
      finalizePromise: null,
      completionPromise,
      resolveCompletion,
    };

    this.activeCycle = cycle;
    void this.runCycle(cycle);
    return completionPromise;
  }

  async interrupt(): Promise<DreamCycleSummary | null> {
    const cycle = this.activeCycle;
    if (!cycle) {
      return null;
    }

    cycle.interrupted = true;
    if (!cycle.controller.signal.aborted) {
      cycle.controller.abort();
    }

    return this.finalizeCycle(cycle, { interrupted: true });
  }

  async listDreamMemories(): Promise<MemoryEntry[]> {
    const entries = await this.memoryManager.list(this.config.scope);
    return entries.filter((entry) => entry.source === 'dream' || (entry.tags?.includes('dream') ?? false));
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.clearTimer();

    const cycle = this.activeCycle;
    this.activeCycle = null;
    if (cycle) {
      cycle.interrupted = true;
      if (!cycle.controller.signal.aborted) {
        cycle.controller.abort();
      }
      cycle.resolveCompletion({
        startedAt: cycle.startedAt,
        finishedAt: new Date(this.now()).toISOString(),
        interrupted: true,
        savedCount: 0,
        savedIds: [],
        focus: cycle.focus,
      });
    }

    this.onStateChange = undefined;
    this.onInsightsSaved = undefined;
    this.state = 'disabled';
  }

  private getIdleTimeoutMs(): number {
    return Math.round(this.config.idleTimeoutMinutes * MS_PER_MINUTE);
  }

  private clearTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private handleIdleTimeout(): void {
    this.idleTimer = null;

    if (this.disposed || !this.config.enabled || this.activeCycle || this.state === 'cooldown') {
      return;
    }

    if (this.busy || this.isBusyCallback?.()) {
      this.arm();
      return;
    }

    void this.triggerNow();
  }

  private async runCycle(cycle: ActiveDreamCycle): Promise<void> {
    try {
      this.transitionTo('gathering');
      const context = await raceWithAbort(
        this.gatherContext(this.workspaceRoot, cycle.controller.signal),
        cycle.controller.signal,
      );

      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted) {
        return;
      }

      cycle.focus = context.focus;
      this.transitionTo('reflecting');

      const response = await raceWithAbort(
        this.llm.complete({
          messages: buildReflectionPrompt(context, this.config.maxMemoriesPerDream),
          temperature: 0.2,
          maxTokens: 1000,
          stream: true,
          signal: cycle.controller.signal,
          onDelta: (delta) => {
            if (delta.type === 'content' && !cycle.controller.signal.aborted) {
              cycle.streamBuffer += delta.text;
            }
          },
        }),
        cycle.controller.signal,
      );

      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted) {
        return;
      }

      const finalRaw = response.content || cycle.streamBuffer;
      cycle.parsedInsights = parseDreamInsights(finalRaw, this.config.maxMemoriesPerDream);
      await this.finalizeCycle(cycle, { interrupted: false });
    } catch (error) {
      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted || isAbortError(error)) {
        if (!this.disposed && !cycle.finalizePromise) {
          await this.finalizeCycle(cycle, { interrupted: true });
        }
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      await this.finalizeCycle(cycle, { interrupted: false, error: message });
    }
  }

  private finalizeCycle(
    cycle: ActiveDreamCycle,
    outcome: { interrupted: boolean; error?: string },
  ): Promise<DreamCycleSummary> {
    if (cycle.finalizePromise) {
      return cycle.finalizePromise;
    }

    const finalize = async (): Promise<DreamCycleSummary> => {
      const insights = cycle.parsedInsights
        ?? parseDreamInsights(cycle.streamBuffer, this.config.maxMemoriesPerDream);

      const savedIds: string[] = [];
      let persistError = outcome.error;

      if (insights.length > 0 && !this.disposed) {
        this.transitionTo('saving');
        for (const insight of insights) {
          const tags = insight.tags.includes('dream') ? insight.tags : ['dream', ...insight.tags];
          try {
            const stored = await this.memoryManager.store(
              insight.content,
              this.config.scope,
              tags,
              'dream',
              undefined,
              cycle.expectedScope,
            );
            savedIds.push(stored.id);
          } catch (error) {
            if (!persistError) {
              persistError = error instanceof Error ? error.message : String(error);
            }
          }
        }
      }

      const summary: DreamCycleSummary = {
        startedAt: cycle.startedAt,
        finishedAt: new Date(this.now()).toISOString(),
        interrupted: outcome.interrupted || cycle.interrupted,
        savedCount: savedIds.length,
        savedIds,
        focus: cycle.focus,
        ...(persistError ? { error: persistError } : {}),
      };

      if (this.activeCycle === cycle) {
        this.activeCycle = null;
      }

      if (!this.disposed) {
        this.totalSavedInSession += savedIds.length;
        this.lastDream = summary;

        if (!this.config.enabled) {
          this.transitionTo('disabled');
        } else if (summary.interrupted) {
          this.arm();
        } else {
          this.clearTimer();
          this.transitionTo('cooldown');
        }

        if (savedIds.length > 0) {
          this.onInsightsSaved?.(summary);
        }
      }

      cycle.resolveCompletion(summary);
      return summary;
    };

    cycle.finalizePromise = finalize();
    return cycle.finalizePromise;
  }

  private transitionTo(nextState: DreamState): void {
    const changed = this.state !== nextState;
    this.state = nextState;
    if (changed) {
      this.emitStateChange();
    }
  }

  private emitStateChange(): void {
    if (!this.disposed && this.onStateChange) {
      this.onStateChange(this.getSnapshot());
    }
  }
}
