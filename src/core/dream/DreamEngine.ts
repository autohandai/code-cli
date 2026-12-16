/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFile } from 'node:child_process';
import { promises as nodeFs } from 'node:fs';
import path from 'node:path';
import fs from 'fs-extra';
import { PROJECT_DIR_NAME } from '../../constants.js';
import type { LLMRequest, LLMResponse } from '../../types.js';
import type { MemoryManager } from '../../memory/MemoryManager.js';
import type { MemoryEntry } from '../../memory/types.js';
import { atomicWriteJson } from '../../utils/atomicFile.js';
import { pushBounded } from '../../utils/bounded.js';
import {
  DEFAULT_DREAM_CONFIG,
  isDreamingState,
  type DreamConfig,
  type DreamContext,
  type DreamCycleSummary,
  type DreamDigest,
  type DreamEvidenceAnchor,
  type DreamFocus,
  type DreamInsight,
  type DreamReviewEntry,
  type DreamSnapshot,
  type DreamState,
} from './types.js';

const MIN_INSIGHT_LENGTH = 12;
const MAX_DIFF_CHARS = 6_000;
const GIT_COMMAND_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER_BYTES = 512 * 1024;
const MS_PER_MINUTE = 60_000;
const MAX_HIGH_CHURN_FILES = 8;
const MAX_TODO_SCAN_FILES = 8;
const MAX_TODO_HOTSPOTS = 15;
const MAX_TODO_FILE_BYTES = 256 * 1024;
const MAX_DISMISSED_FINGERPRINTS = 100;
const MAX_PROMPT_EXISTING_DREAMS = 20;
const MAX_PROMPT_DISMISSED = 30;
const MAX_PROMPT_ERRORS = 10;
const MAX_ANCHORS_PER_INSIGHT = 5;
const DISMISSED_FILENAME = '.dream-dismissed.json';

const CONFIDENCE_TAG_PREFIX = 'dream-confidence:';
const SHA_TAG_PREFIX = 'dream-sha:';
const ANCHOR_TAG_PREFIX = 'dream-anchor:';
const PROMOTED_TAG = 'dream-promoted';

export interface DreamLLMClient {
  complete: (req: LLMRequest) => Promise<LLMResponse>;
}

export type LLMCompleteLike = DreamLLMClient;

export type DreamMemoryStore = Pick<MemoryManager, 'store' | 'list' | 'getProjectMemoryScope'>
  & Partial<Pick<MemoryManager, 'delete' | 'updateMemory'>>;

export interface DreamEntryMetadata {
  anchors: DreamEvidenceAnchor[];
  commitSha?: string;
  confidence?: 'high' | 'medium';
}

export type DreamStalenessCheck = (
  entry: MemoryEntry,
  metadata: DreamEntryMetadata,
) => Promise<{ stale: boolean; reason?: string }>;

export interface DreamEngineOptions {
  config: DreamConfig;
  workspaceRoot: string;
  llm: DreamLLMClient;
  memoryManager: DreamMemoryStore;
  gatherContext?: (workspaceRoot: string, signal: AbortSignal) => Promise<DreamContext>;
  getRecentSessionErrors?: () => string[];
  checkStaleness?: DreamStalenessCheck;
  resolveLlm?: (config: DreamConfig) => LLMCompleteLike | undefined;
  isBusy?: () => boolean;
  onStateChange?: (snapshot: DreamSnapshot) => void;
  onInsightsSaved?: (summary: DreamCycleSummary) => void;
  now?: () => number;
}

interface ActiveDreamCycle {
  controller: AbortController;
  startedAt: string;
  forced: boolean;
  focus: DreamFocus;
  headSha?: string;
  fingerprint?: string;
  streamBuffer: string;
  ndjsonLineBuffer: string;
  parsedInsights: DreamInsight[] | null;
  persistedContents: Set<string>;
  dismissedSet: Set<string>;
  savedIds: string[];
  persistChain: Promise<void>;
  persistError?: string;
  expectedScope: string | undefined;
  interrupted: boolean;
  finalizePromise: Promise<DreamCycleSummary> | null;
  completionPromise: Promise<DreamCycleSummary>;
  resolveCompletion: (summary: DreamCycleSummary) => void;
}

function clampIdleMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    return DEFAULT_DREAM_CONFIG.idleTimeoutMinutes;
  }
  return Math.max(1, minutes);
}

function clampMaxMemories(maxMemories: number): number {
  if (!Number.isFinite(maxMemories)) {
    return DEFAULT_DREAM_CONFIG.maxMemoriesPerDream;
  }
  return Math.min(10, Math.max(1, Math.floor(maxMemories)));
}

function clampMaxDreamsPerDay(maxDreams?: number): number {
  if (maxDreams === undefined || !Number.isFinite(maxDreams)) {
    return DEFAULT_DREAM_CONFIG.maxDreamsPerDay ?? 5;
  }
  return Math.min(100, Math.max(1, Math.floor(maxDreams)));
}

function clampMaxTokensPerDream(maxTokens?: number): number {
  if (maxTokens === undefined || !Number.isFinite(maxTokens)) {
    return DEFAULT_DREAM_CONFIG.maxTokensPerDream ?? 1024;
  }
  return Math.min(8192, Math.max(128, Math.floor(maxTokens)));
}

function getLocalDateKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function normalizeInsightFingerprint(content: string): string {
  return content.trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeDreamContextFingerprint(context: DreamContext): string {
  return `${context.headSha ?? ''}|${context.gitStatus ?? ''}|${context.gitDiffStat ?? ''}|${context.recentSessionErrors?.length ?? 0}`;
}

function hasDreamSignal(context: DreamContext): boolean {
  return Boolean(
    context.gitStatus?.trim()
    || context.gitDiff?.trim()
    || context.recentCommits?.trim()
    || (context.todoHotspots && context.todoHotspots.length > 0)
    || (context.recentSessionErrors && context.recentSessionErrors.length > 0),
  );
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

function isInternalDreamTag(tag: string): boolean {
  return tag.startsWith(CONFIDENCE_TAG_PREFIX)
    || tag.startsWith(SHA_TAG_PREFIX)
    || tag.startsWith(ANCHOR_TAG_PREFIX);
}

function isUnpromotedDreamEntry(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  if (tags.includes(PROMOTED_TAG)) {
    return false;
  }
  return entry.source === 'dream' || tags.includes('dream');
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

function parseHighChurnFiles(rawLogNames: string): string[] {
  if (!rawLogNames) {
    return [];
  }
  const counts = new Map<string, number>();
  for (const rawLine of rawLogNames.split(/\r?\n/)) {
    const file = rawLine.trim();
    if (!file) {
      continue;
    }
    counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_HIGH_CHURN_FILES)
    .map(([file]) => file);
}

function extractChangedFilesFromStatus(gitStatus: string): string[] {
  if (!gitStatus) {
    return [];
  }
  const files: string[] = [];
  for (const rawLine of gitStatus.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith('##')) {
      continue;
    }
    const statusPayload = rawLine.length > 3 ? rawLine.slice(3).trim() : '';
    if (!statusPayload) {
      continue;
    }
    const renameParts = statusPayload.split(' -> ');
    const target = renameParts[renameParts.length - 1]?.trim().replace(/^"(.*)"$/, '$1');
    if (target) {
      files.push(target);
    }
  }
  return files;
}

async function scanTodoHotspots(
  workspaceRoot: string,
  candidateFiles: string[],
  signal: AbortSignal,
): Promise<string[]> {
  if (candidateFiles.length === 0 || signal.aborted) {
    return [];
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const hotspots: string[] = [];
  const uniqueFiles = [...new Set(candidateFiles)].slice(0, MAX_TODO_SCAN_FILES);

  for (const relPath of uniqueFiles) {
    if (signal.aborted) {
      throw createAbortError();
    }
    if (hotspots.length >= MAX_TODO_HOTSPOTS) {
      break;
    }

    const fullPath = path.resolve(resolvedRoot, relPath);
    if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) {
      continue;
    }

    try {
      const stat = await nodeFs.stat(fullPath);
      if (!stat.isFile() || stat.size > MAX_TODO_FILE_BYTES) {
        continue;
      }
      const content = await nodeFs.readFile(fullPath, { encoding: 'utf8', signal });
      if (content.includes('\0')) {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (hotspots.length >= MAX_TODO_HOTSPOTS) {
          break;
        }
        const line = lines[i];
        if (/\b(?:TODO|FIXME)\b/i.test(line)) {
          const snippet = line.trim().slice(0, 140);
          hotspots.push(`${relPath}:${i + 1}: ${snippet}`);
        }
      }
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        throw createAbortError();
      }
      // Ignore unreadable or deleted files
    }
  }

  return hotspots;
}

export async function gatherDefaultDreamContext(
  workspaceRoot: string,
  signal: AbortSignal,
): Promise<DreamContext> {
  if (signal.aborted) {
    throw createAbortError();
  }

  const [
    gitStatus,
    gitDiffStat,
    rawDiff,
    recentCommits,
    headSha,
    rawChurnLog,
    rawChangedNames,
  ] = await Promise.all([
    runGitReadOnly(workspaceRoot, ['status', '-sb'], signal),
    runGitReadOnly(workspaceRoot, ['diff', 'HEAD', '--stat'], signal),
    runGitReadOnly(workspaceRoot, ['diff', 'HEAD'], signal),
    runGitReadOnly(workspaceRoot, ['log', '-n', '3', '--oneline'], signal),
    runGitReadOnly(workspaceRoot, ['rev-parse', 'HEAD'], signal),
    runGitReadOnly(workspaceRoot, ['log', '-n', '20', '--name-only', '--pretty=format:'], signal),
    runGitReadOnly(workspaceRoot, ['diff', '--name-only', 'HEAD'], signal),
  ]);

  if (signal.aborted) {
    throw createAbortError();
  }

  const highChurnFiles = parseHighChurnFiles(rawChurnLog);
  const diffFiles = rawChangedNames
    ? rawChangedNames.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    : [];
  const statusFiles = extractChangedFilesFromStatus(gitStatus);
  const todoHotspots = await scanTodoHotspots(
    workspaceRoot,
    [...statusFiles, ...diffFiles],
    signal,
  );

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
    ...(headSha ? { headSha } : {}),
    ...(highChurnFiles.length > 0 ? { highChurnFiles } : {}),
    ...(todoHotspots.length > 0 ? { todoHotspots } : {}),
  };
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const closedFenceMatch = trimmed.match(/^```(?:json|ndjson|jsonl)?\s*\n?([\s\S]*?)\n?```\s*$/i);
  if (closedFenceMatch) {
    return closedFenceMatch[1].trim();
  }
  const openFenceMatch = trimmed.match(/^```(?:json|ndjson|jsonl)?\s*\n?([\s\S]*)$/i);
  if (openFenceMatch) {
    return openFenceMatch[1].trim();
  }
  return trimmed;
}

function normalizeAnchors(rawAnchors: unknown): DreamEvidenceAnchor[] | undefined {
  if (!Array.isArray(rawAnchors)) {
    return undefined;
  }

  const anchors: DreamEvidenceAnchor[] = [];
  const seen = new Set<string>();

  for (const item of rawAnchors) {
    if (anchors.length >= MAX_ANCHORS_PER_INSIGHT) {
      break;
    }
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.file !== 'string') {
      continue;
    }
    const file = record.file.trim().replace(/^\.\//, '');
    if (!file) {
      continue;
    }
    const line = typeof record.line === 'number' && Number.isFinite(record.line) && record.line > 0
      ? Math.floor(record.line)
      : undefined;
    const commitSha = typeof record.commitSha === 'string' && record.commitSha.trim()
      ? record.commitSha.trim()
      : undefined;

    const dedupeKey = `${file}:${line ?? ''}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);

    anchors.push({
      file,
      ...(line !== undefined ? { line } : {}),
      ...(commitSha ? { commitSha } : {}),
    });
  }

  return anchors.length > 0 ? anchors : undefined;
}

function normalizeCandidate(candidate: unknown, defaultCommitSha?: string): DreamInsight | null {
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
        if (normalized.length > 0 && !isInternalDreamTag(normalized)) {
          tagSet.add(normalized);
        }
      }
    }
  }

  const confidence = record.confidence === 'high' || record.confidence === 'medium'
    ? record.confidence
    : undefined;
  const rawSha = typeof record.commitSha === 'string' && record.commitSha.trim()
    ? record.commitSha.trim()
    : defaultCommitSha?.trim() || undefined;
  const anchors = normalizeAnchors(record.anchors);

  return {
    content,
    tags: [...tagSet],
    ...(anchors ? { anchors } : {}),
    ...(confidence ? { confidence } : {}),
    ...(rawSha ? { commitSha: rawSha } : {}),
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

export function parseNdjsonInsightLine(
  line: string,
  defaultCommitSha?: string,
): DreamInsight | null {
  const trimmed = line.trim();
  if (
    !trimmed
    || trimmed.startsWith('```')
    || trimmed === '['
    || trimmed === ']'
    || trimmed === ','
  ) {
    return null;
  }

  const withoutTrailingComma = trimmed.endsWith(',')
    ? trimmed.slice(0, -1).trim()
    : trimmed;

  try {
    const parsed: unknown = JSON.parse(withoutTrailingComma);
    return normalizeCandidate(parsed, defaultCommitSha);
  } catch {
    const extracted = extractBalancedJsonObjects(withoutTrailingComma);
    for (const candidate of extracted) {
      const normalized = normalizeCandidate(candidate, defaultCommitSha);
      if (normalized) {
        return normalized;
      }
    }
    return null;
  }
}

export function parseDreamInsights(
  raw: string,
  maxCount: number,
  defaultCommitSha?: string,
): DreamInsight[] {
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
    const normalized = normalizeCandidate(candidate, defaultCommitSha);
    if (!normalized) {
      continue;
    }
    const dedupeKey = normalizeInsightFingerprint(normalized.content);
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    insights.push(normalized);
  }

  return insights;
}

function encodeDreamTags(insight: DreamInsight, defaultCommitSha?: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const addTag = (tag: string): void => {
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  };

  addTag('dream');
  for (const tag of insight.tags) {
    if (!isInternalDreamTag(tag)) {
      addTag(tag);
    }
  }

  if (insight.confidence) {
    addTag(`${CONFIDENCE_TAG_PREFIX}${insight.confidence}`);
  }

  const effectiveSha = (insight.commitSha ?? defaultCommitSha)?.trim();
  if (effectiveSha) {
    addTag(`${SHA_TAG_PREFIX}${effectiveSha.slice(0, 12)}`);
  }

  if (insight.anchors) {
    for (const anchor of insight.anchors) {
      const encoded = anchor.line !== undefined
        ? `${ANCHOR_TAG_PREFIX}${anchor.file}:${anchor.line}`
        : `${ANCHOR_TAG_PREFIX}${anchor.file}`;
      addTag(encoded);
    }
  }

  return tags;
}

export function parseDreamEntryMetadata(entry: MemoryEntry): DreamEntryMetadata {
  const anchors: DreamEvidenceAnchor[] = [];
  let commitSha: string | undefined;
  let confidence: 'high' | 'medium' | undefined;

  for (const tag of entry.tags ?? []) {
    if (tag.startsWith(CONFIDENCE_TAG_PREFIX)) {
      const value = tag.slice(CONFIDENCE_TAG_PREFIX.length);
      if (value === 'high' || value === 'medium') {
        confidence = value;
      }
    } else if (tag.startsWith(SHA_TAG_PREFIX)) {
      const value = tag.slice(SHA_TAG_PREFIX.length).trim();
      if (value) {
        commitSha = value;
      }
    } else if (tag.startsWith(ANCHOR_TAG_PREFIX)) {
      const rest = tag.slice(ANCHOR_TAG_PREFIX.length).trim();
      if (!rest) {
        continue;
      }
      const lineMatch = rest.match(/^(.+):(\d+)$/);
      if (lineMatch) {
        const line = Number(lineMatch[2]);
        anchors.push({
          file: lineMatch[1],
          ...(Number.isFinite(line) && line > 0 ? { line } : {}),
        });
      } else {
        anchors.push({ file: rest });
      }
    }
  }

  return {
    anchors,
    ...(commitSha ? { commitSha } : {}),
    ...(confidence ? { confidence } : {}),
  };
}

function extractDisplayTags(tags: string[] | undefined): string[] {
  if (!tags || tags.length === 0) {
    return ['dream'];
  }
  return tags.filter((tag) => !isInternalDreamTag(tag));
}

function buildReflectionPrompt(context: DreamContext, maxMemories: number): LLMRequest['messages'] {
  const sections: string[] = [
    `Focus: ${context.focus}`,
  ];

  if (context.headSha) {
    sections.push(`HEAD: ${context.headSha.slice(0, 12)}`);
  }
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
  if (context.highChurnFiles && context.highChurnFiles.length > 0) {
    sections.push(`## high-churn files\n${context.highChurnFiles.map((file) => `- ${file}`).join('\n')}`);
  }
  if (context.todoHotspots && context.todoHotspots.length > 0) {
    sections.push(`## TODO / FIXME hotspots\n${context.todoHotspots.map((line) => `- ${line}`).join('\n')}`);
  }
  if (context.recentSessionErrors && context.recentSessionErrors.length > 0) {
    sections.push(`## recent session errors\n${context.recentSessionErrors.map((err) => `- ${err}`).join('\n')}`);
  }

  const dedupeLines: string[] = [];
  if (context.existingDreamSummaries && context.existingDreamSummaries.length > 0) {
    for (const summary of context.existingDreamSummaries) {
      dedupeLines.push(`- [existing] ${summary}`);
    }
  }
  if (context.dismissedFingerprints && context.dismissedFingerprints.length > 0) {
    for (const fp of context.dismissedFingerprints) {
      dedupeLines.push(`- [dismissed] ${fp}`);
    }
  }
  if (dedupeLines.length > 0) {
    sections.push(
      `## Already noted or dismissed by the user — do NOT repeat these; explore new angles.\n${dedupeLines.join('\n')}`,
    );
  }

  return [
    {
      role: 'system',
      content: [
        'You are performing a quiet, read-only background reflection on a software repository.',
        'Return ONLY NDJSON (one compact JSON object per line, no array brackets, no markdown fences, no prose) with up to ' + String(maxMemories) + ' concrete, high-signal improvement suggestions.',
        'Each line must have the shape: {"content":"...","tags":["..."],"confidence":"high","anchors":[{"file":"src/...","line":42}]}.',
        'Confidence must be "high" or "medium". Anchors should reference specific files (and line numbers when known) from the evidence.',
        'Keep each suggestion specific, actionable, and concise (1-2 sentences).',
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
  private readonly getRecentSessionErrors?: () => string[];
  private readonly checkStaleness?: DreamStalenessCheck;
  private readonly resolveLlm?: (config: DreamConfig) => LLMCompleteLike | undefined;
  private readonly isBusyCallback?: () => boolean;
  private onStateChange?: (snapshot: DreamSnapshot) => void;
  private onInsightsSaved?: (summary: DreamCycleSummary) => void;
  private readonly now: () => number;

  private state: DreamState;
  private busy = false;
  private disposed = false;
  private lastActivityAt: number;
  private lastDream?: DreamCycleSummary;
  private lastDreamFingerprint: string | null = null;
  private totalSavedInSession = 0;
  private dreamsTodayDate: string;
  private dreamsToday = 0;
  private unreviewedCount = 0;
  private dismissedFingerprints: string[] = [];
  private dismissedLoaded = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCycle: ActiveDreamCycle | null = null;
  private readonly listeners = new Set<(snapshot: DreamSnapshot) => void>();

  constructor(options: DreamEngineOptions) {
    this.config = {
      enabled: options.config.enabled,
      idleTimeoutMinutes: clampIdleMinutes(options.config.idleTimeoutMinutes),
      maxMemoriesPerDream: clampMaxMemories(options.config.maxMemoriesPerDream),
      scope: options.config.scope,
      ...(options.config.provider ? { provider: options.config.provider } : {}),
      ...(options.config.model ? { model: options.config.model } : {}),
      maxDreamsPerDay: clampMaxDreamsPerDay(options.config.maxDreamsPerDay),
      maxTokensPerDream: clampMaxTokensPerDream(options.config.maxTokensPerDream),
    };
    this.workspaceRoot = options.workspaceRoot;
    this.llm = options.llm;
    this.memoryManager = options.memoryManager;
    this.gatherContext = options.gatherContext ?? gatherDefaultDreamContext;
    this.getRecentSessionErrors = options.getRecentSessionErrors;
    this.checkStaleness = options.checkStaleness;
    this.resolveLlm = options.resolveLlm;
    this.isBusyCallback = options.isBusy;
    this.onStateChange = options.onStateChange;
    this.onInsightsSaved = options.onInsightsSaved;
    this.now = options.now ?? (() => Date.now());
    this.lastActivityAt = this.now();
    this.dreamsTodayDate = getLocalDateKey(this.lastActivityAt);
    this.state = this.config.enabled ? 'armed' : 'disabled';
  }

  getSnapshot(): DreamSnapshot {
    this.syncDailyCounter();
    return {
      state: this.state,
      enabled: this.config.enabled,
      idleTimeoutMs: this.getIdleTimeoutMs(),
      isDreaming: isDreamingState(this.state),
      lastActivityAt: this.lastActivityAt,
      ...(this.lastDream ? { lastDream: this.lastDream } : {}),
      totalSavedInSession: this.totalSavedInSession,
      dreamsToday: this.dreamsToday,
      maxDreamsPerDay: this.getMaxDreamsPerDay(),
      unreviewedCount: this.config.enabled ? this.unreviewedCount : 0,
    };
  }

  subscribe(listener: (snapshot: DreamSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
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
    return this.startCycle(true);
  }

  private async startCycle(forced: boolean): Promise<DreamCycleSummary | null> {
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
      forced,
      focus: 'repository',
      streamBuffer: '',
      ndjsonLineBuffer: '',
      parsedInsights: null,
      persistedContents: new Set<string>(),
      dismissedSet: new Set<string>(),
      savedIds: [],
      persistChain: Promise.resolve(),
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

  async listReviewableDreams(
    options: { includeStale?: boolean; autoExpire?: boolean } = {},
  ): Promise<DreamReviewEntry[]> {
    const includeStale = options.includeStale ?? true;
    const autoExpire = options.autoExpire ?? false;
    const entries = await this.memoryManager.list(this.config.scope);
    const reviewableRaw = entries.filter(isUnpromotedDreamEntry);
    const diffCache = new Map<string, Set<string>>();
    const reviewEntries: DreamReviewEntry[] = [];
    let nonStaleCount = 0;

    for (const entry of reviewableRaw) {
      const metadata = parseDreamEntryMetadata(entry);
      const staleness = await this.evaluateStaleness(entry, metadata, diffCache);

      if (!staleness.stale) {
        nonStaleCount += 1;
      } else if (autoExpire && this.memoryManager.delete) {
        try {
          await this.memoryManager.delete(entry.id, this.config.scope);
        } catch {
          // Ignore delete failures during auto-expiry
        }
        continue;
      }

      if (!includeStale && staleness.stale) {
        continue;
      }

      reviewEntries.push({
        id: entry.id,
        content: entry.content,
        tags: extractDisplayTags(entry.tags),
        anchors: metadata.anchors,
        ...(metadata.commitSha ? { commitSha: metadata.commitSha } : {}),
        ...(metadata.confidence ? { confidence: metadata.confidence } : {}),
        stale: staleness.stale,
        ...(staleness.reason ? { staleReason: staleness.reason } : {}),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }

    this.setUnreviewedCount(nonStaleCount);
    return reviewEntries;
  }

  async pruneStaleDreams(): Promise<{ expiredCount: number; expiredIds: string[] }> {
    const entries = await this.memoryManager.list(this.config.scope);
    const reviewableRaw = entries.filter(isUnpromotedDreamEntry);
    const diffCache = new Map<string, Set<string>>();
    const expiredIds: string[] = [];
    let remainingNonStale = 0;

    for (const entry of reviewableRaw) {
      const metadata = parseDreamEntryMetadata(entry);
      const staleness = await this.evaluateStaleness(entry, metadata, diffCache);
      if (staleness.stale) {
        if (this.memoryManager.delete) {
          await this.memoryManager.delete(entry.id, this.config.scope);
        }
        expiredIds.push(entry.id);
      } else {
        remainingNonStale += 1;
      }
    }

    this.setUnreviewedCount(remainingNonStale);
    return {
      expiredCount: expiredIds.length,
      expiredIds,
    };
  }

  async keepDream(id: string): Promise<boolean> {
    const entries = await this.memoryManager.list(this.config.scope);
    const target = entries.find((entry) => entry.id === id);
    if (!target || !this.memoryManager.updateMemory) {
      return false;
    }

    const promotedTags = (target.tags ?? []).filter((tag) => tag !== 'dream');
    if (!promotedTags.includes(PROMOTED_TAG)) {
      promotedTags.push(PROMOTED_TAG);
    }

    await this.memoryManager.updateMemory(target.id, target.content, this.config.scope, promotedTags);
    const remaining = entries.filter((entry) => entry.id !== id && isUnpromotedDreamEntry(entry)).length;
    this.setUnreviewedCount(remaining);
    return true;
  }

  async dismissDream(id: string): Promise<boolean> {
    const entries = await this.memoryManager.list(this.config.scope);
    const target = entries.find((entry) => entry.id === id);
    if (!target) {
      return false;
    }

    await this.recordDismissedFingerprint(target.content);

    if (this.memoryManager.delete) {
      await this.memoryManager.delete(target.id, this.config.scope);
    }

    const remaining = entries.filter((entry) => entry.id !== id && isUnpromotedDreamEntry(entry)).length;
    this.setUnreviewedCount(remaining);
    return true;
  }

  async getUnreviewedDigest(): Promise<DreamDigest | null> {
    const entries = await this.listReviewableDreams({ includeStale: false });
    if (entries.length === 0) {
      return null;
    }

    const noun = entries.length === 1 ? 'idea' : 'ideas';
    return {
      count: entries.length,
      summary: `✦ Dreamed ${entries.length} ${noun} while idle · /dream review`,
      entries,
    };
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
        savedCount: cycle.savedIds.length,
        savedIds: [...cycle.savedIds],
        focus: cycle.focus,
      });
    }

    this.onStateChange = undefined;
    this.onInsightsSaved = undefined;
    this.listeners.clear();
    this.state = 'disabled';
  }

  private getIdleTimeoutMs(): number {
    return Math.round(this.config.idleTimeoutMinutes * MS_PER_MINUTE);
  }

  private getMaxDreamsPerDay(): number {
    return clampMaxDreamsPerDay(this.config.maxDreamsPerDay);
  }

  private getMaxTokensPerDream(): number {
    return clampMaxTokensPerDream(this.config.maxTokensPerDream);
  }

  private syncDailyCounter(): void {
    const today = getLocalDateKey(this.now());
    if (today !== this.dreamsTodayDate) {
      this.dreamsTodayDate = today;
      this.dreamsToday = 0;
    }
  }

  private setUnreviewedCount(nextCount: number): void {
    const normalized = Math.max(0, nextCount);
    if (this.unreviewedCount !== normalized) {
      this.unreviewedCount = normalized;
      this.emitStateChange();
    }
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

    this.syncDailyCounter();
    if (this.dreamsToday >= this.getMaxDreamsPerDay()) {
      this.transitionTo('cooldown');
      return;
    }

    void this.startCycle(false);
  }

  private getDismissedFilePath(): string {
    return path.join(this.workspaceRoot, PROJECT_DIR_NAME, 'memory', DISMISSED_FILENAME);
  }

  private async loadDismissedFingerprints(): Promise<string[]> {
    if (this.dismissedLoaded) {
      return [...this.dismissedFingerprints];
    }

    this.dismissedLoaded = true;
    try {
      const filePath = this.getDismissedFilePath();
      if (await fs.pathExists(filePath)) {
        const raw: unknown = await fs.readJson(filePath);
        const list = Array.isArray(raw)
          ? raw
          : (typeof raw === 'object' && raw !== null && Array.isArray((raw as Record<string, unknown>).fingerprints)
            ? (raw as Record<string, unknown>).fingerprints as unknown[]
            : []);

        for (const item of list) {
          if (typeof item === 'string') {
            const fp = normalizeInsightFingerprint(item);
            if (fp && !this.dismissedFingerprints.includes(fp)) {
              pushBounded(this.dismissedFingerprints, fp, MAX_DISMISSED_FINGERPRINTS);
            }
          }
        }
      }
    } catch {
      // Fall back to in-memory dismissed fingerprints if disk read fails
    }

    return [...this.dismissedFingerprints];
  }

  private async recordDismissedFingerprint(content: string): Promise<void> {
    await this.loadDismissedFingerprints();
    const fp = normalizeInsightFingerprint(content);
    if (!fp) {
      return;
    }
    if (!this.dismissedFingerprints.includes(fp)) {
      pushBounded(this.dismissedFingerprints, fp, MAX_DISMISSED_FINGERPRINTS);
    }

    try {
      const filePath = this.getDismissedFilePath();
      await fs.ensureDir(path.dirname(filePath));
      await atomicWriteJson(filePath, this.dismissedFingerprints);
    } catch {
      // Non-writable or mock workspace root: keep in-memory fingerprint active
    }
  }

  private async evaluateStaleness(
    entry: MemoryEntry,
    metadata: DreamEntryMetadata,
    diffCache: Map<string, Set<string>>,
  ): Promise<{ stale: boolean; reason?: string }> {
    if (this.checkStaleness) {
      return this.checkStaleness(entry, metadata);
    }

    if (metadata.anchors.length === 0) {
      return { stale: false };
    }

    const resolvedRoot = path.resolve(this.workspaceRoot);
    for (const anchor of metadata.anchors) {
      const fullPath = path.resolve(resolvedRoot, anchor.file);
      if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return { stale: true, reason: `Anchored file outside workspace: ${anchor.file}` };
      }
      if (!(await fs.pathExists(fullPath))) {
        return { stale: true, reason: `Anchored file no longer exists: ${anchor.file}` };
      }
    }

    if (metadata.commitSha) {
      let changedFiles = diffCache.get(metadata.commitSha);
      if (!changedFiles) {
        const controller = new AbortController();
        const rawDiff = await runGitReadOnly(
          this.workspaceRoot,
          ['diff', '--name-only', `${metadata.commitSha}..HEAD`],
          controller.signal,
        );
        changedFiles = new Set(
          rawDiff
            .split(/\r?\n/)
            .map((line) => line.trim().replace(/\\/g, '/'))
            .filter(Boolean),
        );
        diffCache.set(metadata.commitSha, changedFiles);
      }

      for (const anchor of metadata.anchors) {
        const normalizedAnchor = anchor.file.replace(/\\/g, '/');
        if (changedFiles.has(normalizedAnchor)) {
          return {
            stale: true,
            reason: `Anchored file changed since ${metadata.commitSha.slice(0, 7)}: ${anchor.file}`,
          };
        }
      }
    }

    return { stale: false };
  }

  private enqueueInsightPersist(cycle: ActiveDreamCycle, insight: DreamInsight): void {
    if (this.disposed) {
      return;
    }

    const dedupeKey = normalizeInsightFingerprint(insight.content);
    if (
      !dedupeKey
      || cycle.persistedContents.has(dedupeKey)
      || cycle.dismissedSet.has(dedupeKey)
      || cycle.persistedContents.size >= this.config.maxMemoriesPerDream
    ) {
      return;
    }

    cycle.persistedContents.add(dedupeKey);
    const tags = encodeDreamTags(insight, cycle.headSha);

    cycle.persistChain = cycle.persistChain.then(async () => {
      if (this.disposed) {
        return;
      }
      try {
        const stored = await this.memoryManager.store(
          insight.content,
          this.config.scope,
          tags,
          'dream',
          undefined,
          cycle.expectedScope,
        );
        cycle.savedIds.push(stored.id);
      } catch (error) {
        if (!cycle.persistError) {
          cycle.persistError = error instanceof Error ? error.message : String(error);
        }
      }
    });
  }

  private processNdjsonBuffer(cycle: ActiveDreamCycle): void {
    let newlineIndex = cycle.ndjsonLineBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = cycle.ndjsonLineBuffer.slice(0, newlineIndex);
      cycle.ndjsonLineBuffer = cycle.ndjsonLineBuffer.slice(newlineIndex + 1);

      if (cycle.persistedContents.size < this.config.maxMemoriesPerDream) {
        const insight = parseNdjsonInsightLine(line, cycle.headSha);
        if (insight) {
          this.enqueueInsightPersist(cycle, insight);
        }
      }

      newlineIndex = cycle.ndjsonLineBuffer.indexOf('\n');
    }
  }

  private async enrichContext(
    rawContext: DreamContext,
    signal: AbortSignal,
  ): Promise<{ context: DreamContext; dismissed: string[] }> {
    const dismissed = await this.loadDismissedFingerprints();
    if (signal.aborted) {
      throw createAbortError();
    }

    let existingDreamSummaries = rawContext.existingDreamSummaries;
    if (!existingDreamSummaries) {
      try {
        const existing = await this.listDreamMemories();
        existingDreamSummaries = existing
          .slice(0, MAX_PROMPT_EXISTING_DREAMS)
          .map((entry) => entry.content.trim().slice(0, 160))
          .filter(Boolean);
      } catch {
        existingDreamSummaries = [];
      }
    }

    const recentSessionErrors = rawContext.recentSessionErrors
      ?? this.getRecentSessionErrors?.().slice(0, MAX_PROMPT_ERRORS);
    const dismissedFingerprints = rawContext.dismissedFingerprints
      ?? dismissed.slice(-MAX_PROMPT_DISMISSED);

    const context: DreamContext = {
      ...rawContext,
      ...(recentSessionErrors && recentSessionErrors.length > 0 ? { recentSessionErrors } : {}),
      ...(existingDreamSummaries && existingDreamSummaries.length > 0 ? { existingDreamSummaries } : {}),
      ...(dismissedFingerprints.length > 0 ? { dismissedFingerprints } : {}),
    };

    return { context, dismissed: [...new Set([...dismissed, ...dismissedFingerprints.map(normalizeInsightFingerprint)])] };
  }

  private async runCycle(cycle: ActiveDreamCycle): Promise<void> {
    try {
      this.transitionTo('gathering');
      const rawContext = await raceWithAbort(
        this.gatherContext(this.workspaceRoot, cycle.controller.signal),
        cycle.controller.signal,
      );

      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted) {
        return;
      }

      const { context, dismissed } = await raceWithAbort(
        this.enrichContext(rawContext, cycle.controller.signal),
        cycle.controller.signal,
      );

      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted) {
        return;
      }

      cycle.focus = context.focus;
      cycle.headSha = context.headSha;
      for (const fp of dismissed) {
        cycle.dismissedSet.add(fp);
      }

      const fingerprint = computeDreamContextFingerprint(context);
      cycle.fingerprint = fingerprint;

      if (!cycle.forced) {
        const noSignal = !hasDreamSignal(context);
        const unchangedRepo =
          this.lastDreamFingerprint !== null && fingerprint === this.lastDreamFingerprint;
        if (noSignal || unchangedRepo) {
          this.finalizeSkippedCycle(cycle);
          return;
        }
      }

      this.transitionTo('reflecting');

      const llmClient = this.resolveLlm?.(this.config) ?? this.llm;
      const response = await raceWithAbort(
        llmClient.complete({
          messages: buildReflectionPrompt(context, this.config.maxMemoriesPerDream),
          ...(this.config.model ? { model: this.config.model } : {}),
          temperature: 0.2,
          maxTokens: this.getMaxTokensPerDream(),
          signal: cycle.controller.signal,
          onDelta: (delta) => {
            if (delta.type === 'content' && !cycle.controller.signal.aborted && !this.disposed) {
              cycle.streamBuffer += delta.text;
              cycle.ndjsonLineBuffer += delta.text;
              this.processNdjsonBuffer(cycle);
            }
          },
        }),
        cycle.controller.signal,
      );

      if (this.disposed || cycle.interrupted || cycle.controller.signal.aborted) {
        return;
      }

      const finalRaw = response.content || cycle.streamBuffer;
      cycle.parsedInsights = parseDreamInsights(
        finalRaw,
        this.config.maxMemoriesPerDream,
        cycle.headSha,
      );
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
      const remainingInsights = cycle.parsedInsights
        ?? parseDreamInsights(
          cycle.streamBuffer,
          this.config.maxMemoriesPerDream,
          cycle.headSha,
        );

      const beforeEnqueueCount = cycle.persistedContents.size;
      for (const insight of remainingInsights) {
        this.enqueueInsightPersist(cycle, insight);
      }

      if ((cycle.persistedContents.size > beforeEnqueueCount || cycle.persistedContents.size > 0) && !this.disposed) {
        this.transitionTo('saving');
      }

      await cycle.persistChain;

      const persistError = outcome.error ?? cycle.persistError;
      const savedIds = [...cycle.savedIds];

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
        this.syncDailyCounter();
        if (!summary.interrupted && !summary.error) {
          this.dreamsToday += 1;
          if (cycle.fingerprint !== undefined) {
            this.lastDreamFingerprint = cycle.fingerprint;
          }
        }
        this.totalSavedInSession += savedIds.length;
        this.unreviewedCount += savedIds.length;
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

  private finalizeSkippedCycle(cycle: ActiveDreamCycle): void {
    const summary: DreamCycleSummary = {
      startedAt: cycle.startedAt,
      finishedAt: new Date(this.now()).toISOString(),
      interrupted: false,
      savedCount: 0,
      savedIds: [],
      focus: cycle.focus,
    };

    if (this.activeCycle === cycle) {
      this.activeCycle = null;
    }

    if (!this.disposed) {
      this.lastDream = summary;
      this.clearTimer();
      this.transitionTo(this.config.enabled ? 'cooldown' : 'disabled');
    }

    cycle.resolveCompletion(summary);
  }

  private transitionTo(nextState: DreamState): void {
    const changed = this.state !== nextState;
    this.state = nextState;
    if (changed) {
      this.emitStateChange();
    }
  }

  private emitStateChange(): void {
    if (this.disposed) {
      return;
    }
    if (!this.onStateChange && this.listeners.size === 0) {
      return;
    }
    const snapshot = this.getSnapshot();
    this.onStateChange?.(snapshot);
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
