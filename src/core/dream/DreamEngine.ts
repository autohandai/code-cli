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
  type DreamLensId,
  type DreamLiveInsight,
  type DreamReviewEntry,
  type DreamSnapshot,
  type DreamState,
  type DreamTasteProfile,
} from './types.js';

const LIMITS = {
  minInsightLength: 12,
  maxDiffChars: 6_000,
  gitTimeoutMs: 5_000,
  gitMaxBufferBytes: 512 * 1024,
  msPerMinute: 60_000,
  maxHighChurnFiles: 8,
  maxTodoScanFiles: 8,
  maxTodoHotspots: 15,
  maxTodoFileBytes: 256 * 1024,
  maxDismissedFingerprints: 100,
  maxPromptExistingDreams: 20,
  maxPromptProjectMemories: 12,
  maxPromptUserMemories: 8,
  maxPromptCapabilities: 8,
  maxProjectInstructionsChars: 2_400,
  maxMemoryOutlineChars: 1_600,
  memoryDuplicateSimilarity: 0.85,
  maxPromptDismissed: 30,
  maxPromptErrors: 10,
  maxAnchorsPerInsight: 5,
  maxUserSignals: 12,
  maxUserSignalLength: 240,
  maxTasteTags: 20,
  maxPromptTasteTags: 6,
  consolidationJaccardThreshold: 0.45,
  minConsolidationThreshold: 6,
} as const;

const TAGS = {
  confidence: 'dream-confidence:',
  sha: 'dream-sha:',
  anchor: 'dream-anchor:',
  promoted: 'dream-promoted',
} as const;

const DISMISSED_FILENAME = '.dream-dismissed.json';
const TASTE_FILENAME = '.dream-taste.json';

export interface DreamLLMClient {
  complete: (req: LLMRequest) => Promise<LLMResponse>;
}

export type LLMCompleteLike = DreamLLMClient;

export type DreamMemoryStore = Pick<MemoryManager, 'store' | 'list' | 'getProjectMemoryScope'>
  & Partial<Pick<MemoryManager, 'delete' | 'updateMemory' | 'listAll' | 'getLearnedProjectCapabilities' | 'getMemoryOutline' | 'findSimilar'>>;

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
  lensStreamBuffers: Map<DreamLensId, string>;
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

interface EvaluatedDreamEntry {
  entry: MemoryEntry;
  metadata: DreamEntryMetadata;
  staleness: { stale: boolean; reason?: string };
}

function clamp(value: number | undefined, fallback: number, min: number, max: number, floor = true): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, floor ? Math.floor(value) : value));
}

function getLocalDateKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeInsightFingerprint(content: string): string {
  return content.trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeDreamContextFingerprint(ctx: DreamContext, userSignalVersion: number): string {
  return `${ctx.headSha ?? ''}|${ctx.gitStatus ?? ''}|${ctx.gitDiffStat ?? ''}|${ctx.recentSessionErrors?.length ?? 0}|${userSignalVersion}|${ctx.userSignals?.length ?? 0}`;
}

function hasDreamSignal(ctx: DreamContext): boolean {
  return Boolean(
    ctx.gitStatus?.trim()
    || ctx.gitDiff?.trim()
    || ctx.recentCommits?.trim()
    || ctx.todoHotspots?.length
    || ctx.recentSessionErrors?.length
    || ctx.userSignals?.length,
  );
}

export function selectActiveLenses(context: DreamContext, forced: boolean): DreamLensId[] {
  const lenses: DreamLensId[] = [];
  const hasDiff = Boolean(context.gitDiff?.trim());
  const hasStatus = Boolean(context.gitStatus?.trim());
  const hasCommits = Boolean(context.recentCommits?.trim());

  if (hasDiff || hasStatus || hasCommits) {
    lenses.push('change');
  }
  if ((context.userSignals?.length ?? 0) > 0) {
    lenses.push('user-learning');
  }
  if (
    (!hasDiff && !hasStatus)
    || (context.todoHotspots?.length ?? 0) > 0
    || (context.highChurnFiles?.length ?? 0) > 0
    || (context.recentSessionErrors?.length ?? 0) > 0
  ) {
    lenses.push('health');
  }
  if (
    Boolean(context.projectInstructions?.trim())
    || (context.projectMemories?.length ?? 0) > 0
    || (context.userMemories?.length ?? 0) > 0
    || (context.learnedCapabilities?.length ?? 0) > 0
  ) {
    lenses.push('instructions');
  }
  if (forced && lenses.length === 0) {
    lenses.push('change');
  }
  return lenses;
}

function createEmptyTasteProfile(): DreamTasteProfile {
  return {
    likedTags: {},
    dislikedTags: {},
    actedCount: 0,
    keptCount: 0,
    dismissedCount: 0,
  };
}

function pruneTasteTagMap(map: Record<string, number>, maxEntries: number): Record<string, number> {
  const entries = Object.entries(map)
    .filter(([tag, count]) => Boolean(tag) && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxEntries);
  return Object.fromEntries(entries);
}

function extractTasteTags(tags: string[]): string[] {
  const unique = new Set<string>();
  for (const rawTag of tags) {
    const normalized = rawTag.trim().toLowerCase();
    if (!normalized || normalized === 'dream' || normalized === TAGS.promoted || isInternalDreamTag(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return [...unique];
}

function parseTasteTagRecord(raw: unknown): Record<string, number> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalized = key.trim().toLowerCase();
    if (normalized && typeof value === 'number' && Number.isFinite(value) && value > 0) {
      result[normalized] = Math.floor(value);
    }
  }
  return pruneTasteTagMap(result, LIMITS.maxTasteTags);
}

function parseTasteProfile(raw: unknown): DreamTasteProfile {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createEmptyTasteProfile();
  }
  const rec = raw as Record<string, unknown>;
  const toNonNegInt = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  return {
    likedTags: parseTasteTagRecord(rec.likedTags),
    dislikedTags: parseTasteTagRecord(rec.dislikedTags),
    actedCount: toNonNegInt(rec.actedCount),
    keptCount: toNonNegInt(rec.keptCount),
    dismissedCount: toNonNegInt(rec.dismissedCount),
  };
}

function tokenizeForSimilarity(content: string): Set<string> {
  const tokens = content
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length >= 3);
  return new Set(tokens);
}

export function computeTokenJaccard(a: string, b: string): number {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error
    && (error.name === 'AbortError' || ('code' in error && error.code === 'ABORT_ERR'));
}

function createAbortError(): Error {
  const err = new Error('Dream reflection aborted');
  err.name = 'AbortError';
  return err;
}

function isInternalDreamTag(tag: string): boolean {
  return tag.startsWith(TAGS.confidence) || tag.startsWith(TAGS.sha) || tag.startsWith(TAGS.anchor);
}

function isUnpromotedDreamEntry(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return !tags.includes(TAGS.promoted) && (entry.source === 'dream' || tags.includes('dream'));
}

function runGitReadOnly(workspaceRoot: string, args: string[], signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: workspaceRoot,
        signal,
        timeout: LIMITS.gitTimeoutMs,
        maxBuffer: LIMITS.gitMaxBufferBytes,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) {
          if (signal.aborted || isAbortError(error)) reject(createAbortError());
          else resolve('');
          return;
        }
        resolve(typeof stdout === 'string' ? stdout.trim() : '');
      },
    );
  });
}

function parseHighChurnFiles(rawLogNames: string): string[] {
  if (!rawLogNames) return [];
  const counts = new Map<string, number>();
  for (const rawLine of rawLogNames.split(/\r?\n/)) {
    const file = rawLine.trim();
    if (file) counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, LIMITS.maxHighChurnFiles)
    .map(([file]) => file);
}

function extractChangedFilesFromStatus(gitStatus: string): string[] {
  if (!gitStatus) return [];
  const files: string[] = [];
  for (const rawLine of gitStatus.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith('##')) continue;
    const payload = rawLine.length > 3 ? rawLine.slice(3).trim() : '';
    const target = payload ? payload.split(' -> ').pop()?.trim().replace(/^"(.*)"$/, '$1') : '';
    if (target) files.push(target);
  }
  return files;
}

async function scanTodoHotspots(
  workspaceRoot: string,
  candidateFiles: string[],
  signal: AbortSignal,
): Promise<string[]> {
  if (candidateFiles.length === 0 || signal.aborted) return [];
  const resolvedRoot = path.resolve(workspaceRoot);
  const uniqueFiles = [...new Set(candidateFiles)].slice(0, LIMITS.maxTodoScanFiles);

  const perFile = await Promise.all(
    uniqueFiles.map(async (relPath): Promise<string[]> => {
      if (signal.aborted) throw createAbortError();
      const fullPath = path.resolve(resolvedRoot, relPath);
      if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) return [];
      try {
        const stat = await nodeFs.stat(fullPath);
        if (!stat.isFile() || stat.size > LIMITS.maxTodoFileBytes) return [];
        const content = await nodeFs.readFile(fullPath, { encoding: 'utf8', signal });
        if (content.includes('\0')) return [];
        const matches: string[] = [];
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < LIMITS.maxTodoHotspots; i += 1) {
          if (/\b(?:TODO|FIXME)\b/i.test(lines[i])) {
            matches.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
          }
        }
        return matches;
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw createAbortError();
        return [];
      }
    }),
  );

  return perFile.flat().slice(0, LIMITS.maxTodoHotspots);
}

async function readProjectInstructions(workspaceRoot: string, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) return undefined;
  const resolvedRoot = path.resolve(workspaceRoot);
  for (const candidate of ['AGENTS.md', 'CLAUDE.md', '.autohand/instructions.md']) {
    const fullPath = path.resolve(resolvedRoot, candidate);
    if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) continue;
    try {
      const content = await nodeFs.readFile(fullPath, { encoding: 'utf8', signal });
      const trimmed = content.trim();
      if (trimmed) {
        return trimmed.length > LIMITS.maxProjectInstructionsChars
          ? `${trimmed.slice(0, LIMITS.maxProjectInstructionsChars)}\n... [truncated]`
          : trimmed;
      }
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw createAbortError();
    }
  }
  return undefined;
}

export async function gatherDefaultDreamContext(workspaceRoot: string, signal: AbortSignal): Promise<DreamContext> {
  if (signal.aborted) throw createAbortError();
  const gitArgs: string[][] = [
    ['status', '-sb'], ['diff', 'HEAD', '--stat'], ['diff', 'HEAD'],
    ['log', '-n', '8', '--oneline'], ['rev-parse', 'HEAD'],
    ['log', '-n', '25', '--name-only', '--pretty=format:'], ['diff', '--name-only', 'HEAD'],
  ];
  const [[gitStatus, gitDiffStat, rawDiff, recentCommits, headSha, rawChurnLog, rawChangedNames], projectInstructions] =
    await Promise.all([
      Promise.all(gitArgs.map((args) => runGitReadOnly(workspaceRoot, args, signal))),
      readProjectInstructions(workspaceRoot, signal),
    ]);
  if (signal.aborted) throw createAbortError();

  const highChurnFiles = parseHighChurnFiles(rawChurnLog);
  const diffFiles = rawChangedNames ? rawChangedNames.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const todoHotspots = await scanTodoHotspots(workspaceRoot, [...extractChangedFilesFromStatus(gitStatus), ...diffFiles], signal);
  if (signal.aborted) throw createAbortError();

  const gitDiff = rawDiff.length > LIMITS.maxDiffChars ? `${rawDiff.slice(0, LIMITS.maxDiffChars)}\n... [truncated]` : rawDiff;
  const hasUncommitted = gitStatus.split(/\r?\n/).some((l) => Boolean(l.trim()) && !l.startsWith('##'));
  const hasChanges = hasUncommitted || gitDiffStat.length > 0 || gitDiff.length > 0 || recentCommits.length > 0;

  return {
    focus: hasChanges ? 'last-change' : 'repository',
    gitStatus, gitDiffStat, gitDiff, recentCommits,
    ...(headSha ? { headSha } : {}),
    ...(highChurnFiles.length > 0 ? { highChurnFiles } : {}),
    ...(todoHotspots.length > 0 ? { todoHotspots } : {}),
    ...(projectInstructions ? { projectInstructions } : {}),
  };
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json|ndjson|jsonl)?\s*\n?([\s\S]*?)(?:\n?```\s*)?$/i);
  return match ? match[1].trim() : trimmed;
}

function normalizeAnchors(rawAnchors: unknown): DreamEvidenceAnchor[] | undefined {
  if (!Array.isArray(rawAnchors)) return undefined;
  const anchors: DreamEvidenceAnchor[] = [];
  const seen = new Set<string>();

  for (const item of rawAnchors) {
    if (anchors.length >= LIMITS.maxAnchorsPerInsight) break;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const file = typeof rec.file === 'string' ? rec.file.trim().replace(/^\.\//, '') : '';
    if (!file) continue;

    const line = typeof rec.line === 'number' && Number.isFinite(rec.line) && rec.line > 0
      ? Math.floor(rec.line)
      : undefined;
    const commitSha = typeof rec.commitSha === 'string' && rec.commitSha.trim() ? rec.commitSha.trim() : undefined;
    const key = `${file}:${line ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    anchors.push({ file, ...(line !== undefined ? { line } : {}), ...(commitSha ? { commitSha } : {}) });
  }
  return anchors.length > 0 ? anchors : undefined;
}

function normalizeCandidate(candidate: unknown, defaultCommitSha?: string): DreamInsight | null {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
  const rec = candidate as Record<string, unknown>;
  const content = typeof rec.content === 'string' ? rec.content.trim() : '';
  if (content.length < LIMITS.minInsightLength) return null;

  const tagSet = new Set<string>(['dream']);
  if (Array.isArray(rec.tags)) {
    for (const rawTag of rec.tags) {
      if (typeof rawTag === 'string') {
        const normalized = rawTag.trim().toLowerCase();
        if (normalized && !isInternalDreamTag(normalized)) tagSet.add(normalized);
      }
    }
  }

  const confidence = rec.confidence === 'high' || rec.confidence === 'medium' ? rec.confidence : undefined;
  const commitSha = typeof rec.commitSha === 'string' && rec.commitSha.trim()
    ? rec.commitSha.trim()
    : defaultCommitSha?.trim() || undefined;
  const anchors = normalizeAnchors(rec.anchors);

  return {
    content,
    tags: [...tagSet],
    ...(anchors ? { anchors } : {}),
    ...(confidence ? { confidence } : {}),
    ...(commitSha ? { commitSha } : {}),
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
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) objectStart = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && objectStart !== -1) {
        try {
          results.push(JSON.parse(text.slice(objectStart, i + 1)));
        } catch {
          // Ignore malformed object slices
        }
        objectStart = -1;
      }
    }
  }
  return results;
}

function parseJsonCandidates(text: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (typeof parsed === 'object' && parsed !== null) {
      const rec = parsed as Record<string, unknown>;
      if (Array.isArray(rec.insights)) return rec.insights;
      if (Array.isArray(rec.memories)) return rec.memories;
      if (typeof rec.content === 'string') return [rec];
    }
    return [];
  } catch {
    return extractBalancedJsonObjects(text);
  }
}

export function parseNdjsonInsightLine(line: string, defaultCommitSha?: string): DreamInsight | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('```') || trimmed === '[' || trimmed === ']' || trimmed === ',') return null;
  const cleaned = trimmed.endsWith(',') ? trimmed.slice(0, -1).trim() : trimmed;
  for (const candidate of parseJsonCandidates(cleaned)) {
    const normalized = normalizeCandidate(candidate, defaultCommitSha);
    if (normalized) return normalized;
  }
  return null;
}

export function parseDreamInsights(raw: string, maxCount: number, defaultCommitSha?: string): DreamInsight[] {
  const limit = Math.max(0, Math.floor(maxCount));
  if (limit === 0 || !raw?.trim()) return [];
  const insights: DreamInsight[] = [];
  const seen = new Set<string>();

  for (const candidate of parseJsonCandidates(stripMarkdownFences(raw))) {
    if (insights.length >= limit) break;
    const normalized = normalizeCandidate(candidate, defaultCommitSha);
    if (!normalized) continue;
    const key = normalizeInsightFingerprint(normalized.content);
    if (seen.has(key)) continue;
    seen.add(key);
    insights.push(normalized);
  }
  return insights;
}

function encodeDreamTags(insight: DreamInsight, defaultCommitSha?: string): string[] {
  const tags = new Set<string>(['dream']);
  for (const tag of insight.tags) {
    if (tag && !isInternalDreamTag(tag)) tags.add(tag);
  }
  if (insight.confidence) tags.add(`${TAGS.confidence}${insight.confidence}`);
  const sha = (insight.commitSha ?? defaultCommitSha)?.trim();
  if (sha) tags.add(`${TAGS.sha}${sha.slice(0, 12)}`);
  for (const a of insight.anchors ?? []) {
    tags.add(a.line !== undefined ? `${TAGS.anchor}${a.file}:${a.line}` : `${TAGS.anchor}${a.file}`);
  }
  return [...tags];
}

export function parseDreamEntryMetadata(entry: MemoryEntry): DreamEntryMetadata {
  const anchors: DreamEvidenceAnchor[] = [];
  let commitSha: string | undefined;
  let confidence: 'high' | 'medium' | undefined;

  for (const tag of entry.tags ?? []) {
    if (tag.startsWith(TAGS.confidence)) {
      const value = tag.slice(TAGS.confidence.length);
      if (value === 'high' || value === 'medium') confidence = value;
    } else if (tag.startsWith(TAGS.sha)) {
      const value = tag.slice(TAGS.sha.length).trim();
      if (value) commitSha = value;
    } else if (tag.startsWith(TAGS.anchor)) {
      const rest = tag.slice(TAGS.anchor.length).trim();
      if (!rest) continue;
      const match = rest.match(/^(.+):(\d+)$/);
      const line = match ? Number(match[2]) : undefined;
      anchors.push(
        match
          ? { file: match[1], ...(line !== undefined && Number.isFinite(line) && line > 0 ? { line } : {}) }
          : { file: rest },
      );
    }
  }
  return { anchors, ...(commitSha ? { commitSha } : {}), ...(confidence ? { confidence } : {}) };
}

const LENS_SYSTEM_FOCUS: Readonly<Record<DreamLensId, string>> = {
  change: 'Lens: Change & Performance Review — inspect recent git status, diffs, and commits for performance bottlenecks (O(n^2) loops, unnecessary re-renders, redundant I/O, timer/listener leaks), correctness bugs, edge cases, and missing regression tests.',
  'user-learning': 'Lens: User Learning — distill durable engineering preferences, recurring corrections, learned capabilities, and workflow rules from recent user signals and user-scope memories.',
  health: 'Lens: Performance & Repo Quality — identify performance hotspots, architectural coupling, high-churn files, TODO/FIXME debt, error-handling gaps, and recurring session errors.',
  instructions: 'Lens: Project Instructions & Memory Hygiene — cross-check AGENTS.md, learned project capabilities, and existing project/user memories to propose missing engineering guardrails, instruction updates, or stale/conflicting memory cleanups.',
};

function formatTasteGuidance(profile?: DreamTasteProfile): string {
  if (!profile) return '';
  const topTags = (map: Record<string, number>): string[] =>
    Object.entries(map)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, LIMITS.maxPromptTasteTags)
      .map(([tag]) => tag);
  const liked = topTags(profile.likedTags);
  const disliked = topTags(profile.dislikedTags);
  const lines: string[] = [];
  if (liked.length > 0) lines.push(`- Prefer insights around: ${liked.join(', ')}`);
  if (disliked.length > 0) lines.push(`- Avoid insights around: ${disliked.join(', ')}`);
  return lines.join('\n');
}

function buildLensPrompt(lens: DreamLensId, context: DreamContext, maxMemories: number): LLMRequest['messages'] {
  const sections: string[] = [`Focus: ${context.focus} | Lens: ${lens}`];
  if (context.headSha) sections.push(`HEAD: ${context.headSha.slice(0, 12)}`);
  const add = (heading: string, body?: string): void => { if (body) sections.push(`## ${heading}\n${body}`); };
  const list = (items?: string[]): string => (items?.length ? items.map((i) => `- ${i}`).join('\n') : '');

  if (lens === 'change') {
    add('git status -sb', context.gitStatus);
    add('git diff HEAD --stat', context.gitDiffStat);
    add('git diff HEAD', context.gitDiff);
    add('recent commits', context.recentCommits);
    add('project instructions (AGENTS.md excerpt)', context.projectInstructions);
  } else if (lens === 'user-learning') {
    add('recent user signals & corrections', list(context.userSignals));
    add('existing user-scope memories', list(context.userMemories));
    add('learned project capabilities', list(context.learnedCapabilities));
  } else if (lens === 'instructions') {
    add('project instructions (AGENTS.md excerpt)', context.projectInstructions);
    add('existing permanent project memories', list(context.projectMemories));
    add('existing user-scope memories', list(context.userMemories));
    add('learned project capabilities', list(context.learnedCapabilities));
    add('memory summary outline', context.memoryOutline);
    add('recent commits', context.recentCommits);
  } else {
    add('high-churn files', list(context.highChurnFiles));
    add('TODO / FIXME hotspots', list(context.todoHotspots));
    add('recent session errors', list(context.recentSessionErrors));
    add('existing permanent project memories', list(context.projectMemories));
    if (!context.gitDiff?.trim() && !context.gitStatus?.trim()) {
      add('recent commits', context.recentCommits);
    }
  }

  add('User engineering taste (learned from past reviews)', formatTasteGuidance(context.tasteProfile));
  add('Already noted or dismissed by the user — do NOT repeat these; explore new angles.', [
    ...(context.existingDreamSummaries ?? []).map((s) => `- [existing] ${s}`),
    ...(context.dismissedFingerprints ?? []).map((fp) => `- [dismissed] ${fp}`),
  ].join('\n'));

  return [
    {
      role: 'system',
      content: [
        'You are performing a quiet, read-only background reflection on a software repository.',
        LENS_SYSTEM_FOCUS[lens],
        `Return ONLY NDJSON (one compact JSON object per line, no array brackets, no markdown fences, no prose) with up to ${maxMemories} concrete, high-signal improvement suggestions.`,
        'Each line must have the shape: {"content":"...","tags":["..."],"confidence":"high","anchors":[{"file":"src/...","line":42}]}.',
        'Include focused category tags such as "perf", "quality", "instructions", "architecture", "testing", or "memory" alongside domain tags.',
        'Confidence must be "high" or "medium". Anchors should reference specific files (and line numbers when known) from the evidence.',
        'Keep each suggestion specific, actionable, and deeply grounded in the evidence (1-3 sentences explaining what to improve and why it matters).',
      ].join(' '),
    },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export class DreamEngine {
  private config: DreamConfig;
  private readonly opts: DreamEngineOptions;
  private readonly now: () => number;
  private readonly dismissedFilePath: string;
  private readonly tasteFilePath: string;
  private onStateChange?: (snapshot: DreamSnapshot) => void;
  private onInsightsSaved?: (summary: DreamCycleSummary) => void;

  private state: DreamState;
  private activeLenses: DreamLensId[] = [];
  private activityLog: string[] = [];
  private liveInsights: DreamLiveInsight[] = [];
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
  private userSignals: string[] = [];
  private userSignalVersion = 0;
  private tasteProfile: DreamTasteProfile = createEmptyTasteProfile();
  private tasteLoaded = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCycle: ActiveDreamCycle | null = null;
  private readonly listeners = new Set<(snapshot: DreamSnapshot) => void>();

  constructor(options: DreamEngineOptions) {
    this.opts = options;
    this.config = {
      enabled: options.config.enabled,
      idleTimeoutMinutes: clamp(options.config.idleTimeoutMinutes, DEFAULT_DREAM_CONFIG.idleTimeoutMinutes, 1, Number.MAX_SAFE_INTEGER, false),
      maxMemoriesPerDream: clamp(options.config.maxMemoriesPerDream, DEFAULT_DREAM_CONFIG.maxMemoriesPerDream, 1, 10),
      scope: options.config.scope,
      ...(options.config.provider ? { provider: options.config.provider } : {}),
      ...(options.config.model ? { model: options.config.model } : {}),
      maxDreamsPerDay: clamp(options.config.maxDreamsPerDay, DEFAULT_DREAM_CONFIG.maxDreamsPerDay ?? 5, 1, 100),
      maxTokensPerDream: clamp(options.config.maxTokensPerDream, DEFAULT_DREAM_CONFIG.maxTokensPerDream ?? 1024, 128, 8192),
      screensaver: options.config.screensaver ?? DEFAULT_DREAM_CONFIG.screensaver ?? true,
    };
    this.onStateChange = options.onStateChange;
    this.onInsightsSaved = options.onInsightsSaved;
    this.now = options.now ?? (() => Date.now());
    this.dismissedFilePath = path.join(options.workspaceRoot, PROJECT_DIR_NAME, 'memory', DISMISSED_FILENAME);
    this.tasteFilePath = path.join(options.workspaceRoot, PROJECT_DIR_NAME, 'memory', TASTE_FILENAME);
    this.lastActivityAt = this.now();
    this.dreamsTodayDate = getLocalDateKey(this.lastActivityAt);
    this.state = this.config.enabled ? 'armed' : 'disabled';
  }

  getSnapshot(): DreamSnapshot {
    this.syncDailyCounter();
    return {
      state: this.state,
      enabled: this.config.enabled,
      idleTimeoutMs: Math.round(this.config.idleTimeoutMinutes * LIMITS.msPerMinute),
      isDreaming: isDreamingState(this.state),
      lastActivityAt: this.lastActivityAt,
      ...(this.lastDream ? { lastDream: this.lastDream } : {}),
      totalSavedInSession: this.totalSavedInSession,
      dreamsToday: this.dreamsToday,
      maxDreamsPerDay: this.config.maxDreamsPerDay ?? DEFAULT_DREAM_CONFIG.maxDreamsPerDay ?? 5,
      unreviewedCount: this.config.enabled ? this.unreviewedCount : 0,
      activeLenses: [...this.activeLenses],
      activityLog: [...this.activityLog],
      liveInsights: [...this.liveInsights],
    };
  }

  subscribe(listener: (snapshot: DreamSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  start(): void {
    this.arm();
  }

  arm(): void {
    if (this.disposed) return;
    this.clearTimer();
    if (!this.config.enabled) {
      this.transitionTo('disabled');
      return;
    }
    if (this.activeCycle !== null) return;
    this.transitionTo('armed');
    if (this.busy) return;
    this.idleTimer = setTimeout(
      () => this.handleIdleTimeout(),
      Math.round(this.config.idleTimeoutMinutes * LIMITS.msPerMinute),
    );
  }

  recordUserActivity(): void {
    if (this.disposed) return;
    this.lastActivityAt = this.now();
    if (this.isActive()) {
      void this.interrupt();
      return;
    }
    if (this.config.enabled) this.arm();
  }

  recordUserSignal(signal: string): void {
    if (this.disposed) return;
    const normalized = signal.trim().replace(/\s+/g, ' ').slice(0, LIMITS.maxUserSignalLength);
    if (!normalized) return;
    pushBounded(this.userSignals, normalized, LIMITS.maxUserSignals);
    this.userSignalVersion += 1;
  }

  async getTasteProfile(): Promise<DreamTasteProfile> {
    const profile = await this.loadTasteProfile();
    return {
      likedTags: { ...profile.likedTags },
      dislikedTags: { ...profile.dislikedTags },
      actedCount: profile.actedCount,
      keptCount: profile.keptCount,
      dismissedCount: profile.dismissedCount,
    };
  }

  setBusy(busy: boolean): void {
    if (this.disposed) return;
    this.busy = busy;
    if (busy) {
      this.clearTimer();
      if (this.isActive()) void this.interrupt();
      return;
    }
    this.lastActivityAt = this.now();
    if (this.config.enabled && !this.isActive()) this.arm();
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.config = { ...this.config, enabled };
    if (!enabled) {
      this.clearTimer();
      if (this.isActive()) void this.interrupt();
      else this.transitionTo('disabled');
      return;
    }
    if (!this.isActive()) this.arm();
    else this.emitStateChange();
  }

  setIdleTimeoutMinutes(minutes: number): void {
    if (this.disposed) return;
    this.config = {
      ...this.config,
      idleTimeoutMinutes: clamp(minutes, DEFAULT_DREAM_CONFIG.idleTimeoutMinutes, 1, Number.MAX_SAFE_INTEGER, false),
    };
    if (this.state === 'armed' && this.config.enabled && !this.busy) this.arm();
    else this.emitStateChange();
  }

  async triggerNow(): Promise<DreamCycleSummary | null> {
    return this.startCycle(true);
  }

  async interrupt(): Promise<DreamCycleSummary | null> {
    const cycle = this.activeCycle;
    if (!cycle) return null;
    cycle.interrupted = true;
    if (!cycle.controller.signal.aborted) cycle.controller.abort();
    return this.finalizeCycle(cycle, { interrupted: true });
  }

  async listDreamMemories(): Promise<MemoryEntry[]> {
    const entries = await this.opts.memoryManager.list(this.config.scope);
    return entries.filter((entry) => entry.source === 'dream' || (entry.tags?.includes('dream') ?? false));
  }

  async listReviewableDreams(
    options: { includeStale?: boolean; autoExpire?: boolean } = {},
  ): Promise<DreamReviewEntry[]> {
    const { includeStale = true, autoExpire = false } = options;
    const { evaluated } = await this.evaluateReviewableEntries(autoExpire, true);
    const reviewEntries: DreamReviewEntry[] = [];

    for (const { entry, metadata, staleness } of evaluated) {
      if (staleness.stale && (autoExpire && this.opts.memoryManager.delete || !includeStale)) continue;
      reviewEntries.push({
        id: entry.id,
        content: entry.content,
        tags: entry.tags?.length ? entry.tags.filter((tag) => !isInternalDreamTag(tag)) : ['dream'],
        anchors: metadata.anchors,
        ...(metadata.commitSha ? { commitSha: metadata.commitSha } : {}),
        ...(metadata.confidence ? { confidence: metadata.confidence } : {}),
        stale: staleness.stale,
        ...(staleness.reason ? { staleReason: staleness.reason } : {}),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }
    return reviewEntries;
  }

  async pruneStaleDreams(): Promise<{ expiredCount: number; expiredIds: string[] }> {
    const { expiredIds } = await this.evaluateReviewableEntries(true, false);
    return { expiredCount: expiredIds.length, expiredIds };
  }

  async actOnDream(id: string): Promise<boolean> {
    return this.mutateDreamEntry(id, async (target) => {
      if (!this.opts.memoryManager.updateMemory) return false;
      const tags = (target.tags ?? []).filter((tag) => tag !== 'dream');
      if (!tags.includes(TAGS.promoted)) tags.push(TAGS.promoted);
      await this.opts.memoryManager.updateMemory(target.id, target.content, this.config.scope, tags);
      await this.recordTasteFeedback(target.tags ?? [], 'act');
      return true;
    });
  }

  async keepDream(id: string): Promise<boolean> {
    return this.mutateDreamEntry(id, async (target) => {
      if (!this.opts.memoryManager.updateMemory) return false;
      const tags = (target.tags ?? []).filter((tag) => tag !== 'dream');
      if (!tags.includes(TAGS.promoted)) tags.push(TAGS.promoted);
      await this.opts.memoryManager.updateMemory(target.id, target.content, this.config.scope, tags);
      await this.recordTasteFeedback(target.tags ?? [], 'keep');
      return true;
    });
  }

  async dismissDream(id: string): Promise<boolean> {
    return this.mutateDreamEntry(id, async (target) => {
      await this.recordDismissedFingerprint(target.content);
      await this.recordTasteFeedback(target.tags ?? [], 'dismiss');
      if (this.opts.memoryManager.delete) await this.opts.memoryManager.delete(target.id, this.config.scope);
      return true;
    });
  }

  private async mutateDreamEntry(id: string, action: (target: MemoryEntry) => Promise<boolean>): Promise<boolean> {
    const entries = await this.opts.memoryManager.list(this.config.scope);
    const target = entries.find((e) => e.id === id);
    if (!target || !(await action(target))) return false;
    this.setUnreviewedCount(entries.filter((e) => e.id !== id && isUnpromotedDreamEntry(e)).length);
    return true;
  }

  async getUnreviewedDigest(): Promise<DreamDigest | null> {
    const entries = await this.listReviewableDreams({ includeStale: false });
    if (entries.length === 0) return null;
    return {
      count: entries.length,
      summary: `✦ Dreamed ${entries.length} ${entries.length === 1 ? 'idea' : 'ideas'} while idle · /dream review`,
      entries,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();

    const cycle = this.activeCycle;
    this.activeCycle = null;
    if (cycle) {
      cycle.interrupted = true;
      if (!cycle.controller.signal.aborted) cycle.controller.abort();
      cycle.resolveCompletion(this.buildSummary(cycle, true, [...cycle.savedIds]));
    }

    this.onStateChange = undefined;
    this.onInsightsSaved = undefined;
    this.listeners.clear();
    this.activeLenses = [];
    this.state = 'disabled';
  }

  private isActive(): boolean { return this.activeCycle !== null || isDreamingState(this.state); }
  private isCycleStopped(cycle: ActiveDreamCycle): boolean { return this.disposed || cycle.interrupted || cycle.controller.signal.aborted; }

  private async startCycle(forced: boolean): Promise<DreamCycleSummary | null> {
    if (this.disposed) return null;
    if (this.activeCycle) {
      if (forced) this.activeCycle.forced = true;
      return this.activeCycle.completionPromise;
    }
    this.clearTimer();

    let resolveCompletion!: (summary: DreamCycleSummary) => void;
    const completionPromise = new Promise<DreamCycleSummary>((resolve) => { resolveCompletion = resolve; });
    const cycle: ActiveDreamCycle = {
      controller: new AbortController(), startedAt: new Date(this.now()).toISOString(), forced, focus: 'repository',
      lensStreamBuffers: new Map(), persistedContents: new Set(), dismissedSet: new Set(),
      savedIds: [], persistChain: Promise.resolve(), expectedScope: this.opts.memoryManager.getProjectMemoryScope?.(),
      interrupted: false, finalizePromise: null, completionPromise, resolveCompletion,
    };

    this.activeCycle = cycle;
    void this.runCycle(cycle);
    return completionPromise;
  }

  private buildSummary(cycle: ActiveDreamCycle, interrupted: boolean, savedIds: string[], error?: string): DreamCycleSummary {
    return {
      startedAt: cycle.startedAt, finishedAt: new Date(this.now()).toISOString(),
      interrupted, savedCount: savedIds.length, savedIds, focus: cycle.focus,
      ...(error ? { error } : {}),
    };
  }

  private syncDailyCounter(): void {
    const today = getLocalDateKey(this.now());
    if (today !== this.dreamsTodayDate) { this.dreamsTodayDate = today; this.dreamsToday = 0; }
  }

  private setUnreviewedCount(nextCount: number): void {
    const normalized = Math.max(0, nextCount);
    if (this.unreviewedCount !== normalized) { this.unreviewedCount = normalized; this.emitStateChange(); }
  }

  private clearTimer(): void {
    if (this.idleTimer !== null) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }

  private handleIdleTimeout(): void {
    this.idleTimer = null;
    if (this.disposed || !this.config.enabled || this.activeCycle || this.state === 'cooldown') return;
    if (this.busy || this.opts.isBusy?.()) {
      this.arm();
      return;
    }
    this.syncDailyCounter();
    if (this.dreamsToday >= (this.config.maxDreamsPerDay ?? DEFAULT_DREAM_CONFIG.maxDreamsPerDay ?? 5)) {
      this.transitionTo('cooldown');
      return;
    }
    void this.startCycle(false);
  }

  private addDismissed(raw: string): void {
    const fp = normalizeInsightFingerprint(raw);
    if (fp && !this.dismissedFingerprints.includes(fp)) {
      pushBounded(this.dismissedFingerprints, fp, LIMITS.maxDismissedFingerprints);
    }
  }

  private async loadDismissedFingerprints(): Promise<string[]> {
    if (this.dismissedLoaded) return [...this.dismissedFingerprints];
    this.dismissedLoaded = true;
    try {
      if (await fs.pathExists(this.dismissedFilePath)) {
        const raw: unknown = await fs.readJson(this.dismissedFilePath);
        const list = Array.isArray(raw)
          ? raw
          : (typeof raw === 'object' && raw !== null && Array.isArray((raw as Record<string, unknown>).fingerprints)
            ? (raw as Record<string, unknown>).fingerprints as unknown[]
            : []);
        for (const item of list) {
          if (typeof item === 'string') this.addDismissed(item);
        }
      }
    } catch {
      // Fall back to in-memory dismissed fingerprints if disk read fails
    }
    return [...this.dismissedFingerprints];
  }

  private async recordDismissedFingerprint(content: string): Promise<void> {
    await this.loadDismissedFingerprints();
    if (!normalizeInsightFingerprint(content)) return;
    this.addDismissed(content);
    try {
      await fs.ensureDir(path.dirname(this.dismissedFilePath));
      await atomicWriteJson(this.dismissedFilePath, this.dismissedFingerprints);
    } catch {
      // Non-writable or mock workspace root: keep in-memory fingerprint active
    }
  }

  private async loadTasteProfile(): Promise<DreamTasteProfile> {
    if (this.tasteLoaded) return this.tasteProfile;
    this.tasteLoaded = true;
    try {
      if (await fs.pathExists(this.tasteFilePath)) {
        const raw: unknown = await fs.readJson(this.tasteFilePath);
        this.tasteProfile = parseTasteProfile(raw);
      }
    } catch {
      // Fall back to in-memory taste profile if disk read fails
    }
    return this.tasteProfile;
  }

  private async recordTasteFeedback(tags: string[], action: 'act' | 'keep' | 'dismiss'): Promise<void> {
    await this.loadTasteProfile();
    const meaningfulTags = extractTasteTags(tags);
    if (action === 'act') {
      this.tasteProfile.actedCount += 1;
      for (const tag of meaningfulTags) {
        this.tasteProfile.likedTags[tag] = (this.tasteProfile.likedTags[tag] ?? 0) + 2;
      }
      this.tasteProfile.likedTags = pruneTasteTagMap(this.tasteProfile.likedTags, LIMITS.maxTasteTags);
    } else if (action === 'keep') {
      this.tasteProfile.keptCount += 1;
      for (const tag of meaningfulTags) {
        this.tasteProfile.likedTags[tag] = (this.tasteProfile.likedTags[tag] ?? 0) + 1;
      }
      this.tasteProfile.likedTags = pruneTasteTagMap(this.tasteProfile.likedTags, LIMITS.maxTasteTags);
    } else {
      this.tasteProfile.dismissedCount += 1;
      for (const tag of meaningfulTags) {
        this.tasteProfile.dislikedTags[tag] = (this.tasteProfile.dislikedTags[tag] ?? 0) + 1;
      }
      this.tasteProfile.dislikedTags = pruneTasteTagMap(this.tasteProfile.dislikedTags, LIMITS.maxTasteTags);
    }
    try {
      await fs.ensureDir(path.dirname(this.tasteFilePath));
      await atomicWriteJson(this.tasteFilePath, this.tasteProfile);
    } catch {
      // Non-writable or mock workspace root: keep in-memory taste profile active
    }
  }

  private async consolidateDreamMemories(): Promise<number> {
    const { updateMemory, delete: deleteMemory } = this.opts.memoryManager;
    if (!updateMemory || !deleteMemory) return 0;

    const threshold = Math.max(LIMITS.minConsolidationThreshold, this.config.maxMemoriesPerDream * 3);
    const entries = await this.opts.memoryManager.list(this.config.scope);
    const unpromoted = entries.filter(isUnpromotedDreamEntry);
    if (unpromoted.length <= threshold) return 0;

    const sorted = unpromoted
      .map((entry, idx) => ({ entry, idx, time: Date.parse(entry.createdAt) || 0 }))
      .sort((a, b) => b.time - a.time || b.idx - a.idx);

    const deletedIds = new Set<string>();
    for (let i = 0; i < sorted.length; i += 1) {
      const keeper = sorted[i].entry;
      if (deletedIds.has(keeper.id)) continue;

      const mergedTags = new Set<string>(keeper.tags ?? ['dream']);
      const duplicatesToRemove: string[] = [];

      for (let j = i + 1; j < sorted.length; j += 1) {
        const candidate = sorted[j].entry;
        if (deletedIds.has(candidate.id)) continue;
        if (computeTokenJaccard(keeper.content, candidate.content) >= LIMITS.consolidationJaccardThreshold) {
          for (const tag of candidate.tags ?? []) mergedTags.add(tag);
          deletedIds.add(candidate.id);
          duplicatesToRemove.push(candidate.id);
        }
      }

      if (duplicatesToRemove.length > 0) {
        await updateMemory(keeper.id, keeper.content, this.config.scope, [...mergedTags]);
        for (const dupId of duplicatesToRemove) {
          await deleteMemory(dupId, this.config.scope);
        }
      }
    }

    return deletedIds.size;
  }

  private async evaluateReviewableEntries(
    deleteStale: boolean,
    ignoreDeleteErrors: boolean,
  ): Promise<{ evaluated: EvaluatedDreamEntry[]; expiredIds: string[] }> {
    const entries = await this.opts.memoryManager.list(this.config.scope);
    const reviewable = entries.filter(isUnpromotedDreamEntry);
    const diffCache = new Map<string, Promise<Set<string>>>();

    const evaluated = await Promise.all(
      reviewable.map(async (entry): Promise<EvaluatedDreamEntry> => {
        const metadata = parseDreamEntryMetadata(entry);
        const staleness = await this.evaluateStaleness(entry, metadata, diffCache);
        return { entry, metadata, staleness };
      }),
    );

    const expiredIds: string[] = [];
    let nonStaleCount = 0;
    for (const { entry, staleness } of evaluated) {
      if (!staleness.stale) {
        nonStaleCount += 1;
      } else if (deleteStale) {
        if (this.opts.memoryManager.delete) {
          try {
            await this.opts.memoryManager.delete(entry.id, this.config.scope);
          } catch (error) {
            if (!ignoreDeleteErrors) throw error;
          }
        }
        expiredIds.push(entry.id);
      }
    }

    this.setUnreviewedCount(nonStaleCount);
    return { evaluated, expiredIds };
  }

  private async evaluateStaleness(
    entry: MemoryEntry,
    metadata: DreamEntryMetadata,
    diffCache: Map<string, Promise<Set<string>>>,
  ): Promise<{ stale: boolean; reason?: string }> {
    if (this.opts.checkStaleness) return this.opts.checkStaleness(entry, metadata);
    if (metadata.anchors.length === 0) return { stale: false };

    const resolvedRoot = path.resolve(this.opts.workspaceRoot);
    const resolvedPaths: string[] = [];
    for (const anchor of metadata.anchors) {
      const fullPath = path.resolve(resolvedRoot, anchor.file);
      if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return { stale: true, reason: `Anchored file outside workspace: ${anchor.file}` };
      }
      resolvedPaths.push(fullPath);
    }

    const existsList = await Promise.all(resolvedPaths.map((fullPath) => fs.pathExists(fullPath)));
    const missingIdx = existsList.findIndex((exists) => !exists);
    if (missingIdx !== -1) {
      return { stale: true, reason: `Anchored file no longer exists: ${metadata.anchors[missingIdx].file}` };
    }

    if (metadata.commitSha) {
      const sha = metadata.commitSha;
      let changedPromise = diffCache.get(sha);
      if (!changedPromise) {
        changedPromise = runGitReadOnly(
          this.opts.workspaceRoot,
          ['diff', '--name-only', `${sha}..HEAD`],
          new AbortController().signal,
        ).then((raw) => new Set(raw.split(/\r?\n/).map((l) => l.trim().replace(/\\/g, '/')).filter(Boolean)));
        diffCache.set(sha, changedPromise);
      }
      const changedFiles = await changedPromise;
      for (const anchor of metadata.anchors) {
        if (changedFiles.has(anchor.file.replace(/\\/g, '/'))) {
          return { stale: true, reason: `Anchored file changed since ${sha.slice(0, 7)}: ${anchor.file}` };
        }
      }
    }
    return { stale: false };
  }

  private enqueueInsightPersist(cycle: ActiveDreamCycle, insight: DreamInsight): void {
    if (this.disposed) return;
    const key = normalizeInsightFingerprint(insight.content);
    if (!key || cycle.persistedContents.has(key) || cycle.dismissedSet.has(key) || cycle.persistedContents.size >= this.config.maxMemoriesPerDream) {
      return;
    }

    cycle.persistedContents.add(key);
    const tags = encodeDreamTags(insight, cycle.headSha);
    cycle.persistChain = cycle.persistChain.then(async () => {
      if (this.disposed) return;
      try {
        if (this.opts.memoryManager.findSimilar) {
          const match = await this.opts.memoryManager.findSimilar(insight.content, this.config.scope);
          const isPermanentDuplicate = match
            && match.score >= LIMITS.memoryDuplicateSimilarity
            && match.entry.source !== 'dream'
            && !(match.entry.tags?.includes('dream') ?? false);
          if (isPermanentDuplicate) {
            this.recordActivity('Skipped duplicate already covered in permanent memory.');
            return;
          }
        }
        const stored = await this.opts.memoryManager.store(
          insight.content,
          this.config.scope,
          tags,
          'dream',
          undefined,
          cycle.expectedScope,
        );
        cycle.savedIds.push(stored.id);
        pushBounded(this.liveInsights, {
          content: insight.content,
          confidence: insight.confidence,
          anchors: insight.anchors,
        }, 6);
        const badge = insight.confidence ? `[${insight.confidence}] ` : '';
        const preview = insight.content.replace(/\s+/g, ' ').trim().slice(0, 72);
        this.recordActivity(`✦ Saved ${badge}${preview}${insight.content.length > 72 ? '…' : ''}`);
      } catch (error) {
        if (!cycle.persistError) cycle.persistError = error instanceof Error ? error.message : String(error);
      }
    });
  }

  private async enrichContext(
    rawContext: DreamContext,
    signal: AbortSignal,
  ): Promise<{ context: DreamContext; dismissed: string[]; statsLine: string }> {
    const [dismissed, existingDreamSummaries, loadedTaste, allMemories, capabilities, outline] = await Promise.all([
      this.loadDismissedFingerprints(),
      rawContext.existingDreamSummaries
        ? Promise.resolve(rawContext.existingDreamSummaries)
        : this.listDreamMemories()
            .then((existing) => existing.slice(0, LIMITS.maxPromptExistingDreams).map((e) => e.content.trim().slice(0, 160)).filter(Boolean))
            .catch(() => [] as string[]),
      rawContext.tasteProfile ? Promise.resolve(rawContext.tasteProfile) : this.loadTasteProfile(),
      this.opts.memoryManager.listAll
        ? this.opts.memoryManager.listAll().catch(() => ({ project: [] as MemoryEntry[], user: [] as MemoryEntry[] }))
        : Promise.resolve({ project: [] as MemoryEntry[], user: [] as MemoryEntry[] }),
      this.opts.memoryManager.getLearnedProjectCapabilities
        ? this.opts.memoryManager.getLearnedProjectCapabilities(LIMITS.maxPromptCapabilities).catch(() => [])
        : Promise.resolve([]),
      this.opts.memoryManager.getMemoryOutline
        ? this.opts.memoryManager.getMemoryOutline(this.config.scope).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (signal.aborted) throw createAbortError();

    const isNonDream = (e: MemoryEntry): boolean => e.source !== 'dream' && !(e.tags?.includes('dream') ?? false);
    const projectMemories = rawContext.projectMemories
      ?? allMemories.project.filter(isNonDream).slice(0, LIMITS.maxPromptProjectMemories).map((e) => e.content.trim().slice(0, 200)).filter(Boolean);
    const userMemories = rawContext.userMemories
      ?? allMemories.user.filter(isNonDream).slice(0, LIMITS.maxPromptUserMemories).map((e) => e.content.trim().slice(0, 200)).filter(Boolean);
    const learnedCapabilities = rawContext.learnedCapabilities
      ?? capabilities
          .slice(0, LIMITS.maxPromptCapabilities)
          .map((cap) => `${cap.kind}:${cap.name} (${cap.uses}x, ${cap.successfulUses} ok${cap.failedUses > 0 ? `, ${cap.failedUses} failed` : ''})`);
    const rawOutline = typeof outline === 'string'
      ? outline
      : outline && typeof outline === 'object' && 'text' in outline && typeof (outline as { text?: unknown }).text === 'string'
        ? (outline as { text: string }).text
        : '';
    const memoryOutline = rawContext.memoryOutline
      ?? (rawOutline.trim() ? rawOutline.trim().slice(0, LIMITS.maxMemoryOutlineChars) : undefined);

    const recentSessionErrors = rawContext.recentSessionErrors ?? this.opts.getRecentSessionErrors?.().slice(0, LIMITS.maxPromptErrors);
    const dismissedFingerprints = rawContext.dismissedFingerprints ?? dismissed.slice(-LIMITS.maxPromptDismissed);
    const userSignals = rawContext.userSignals ?? (this.userSignals.length > 0 ? [...this.userSignals] : undefined);
    const hasTaste = Object.keys(loadedTaste.likedTags).length > 0 || Object.keys(loadedTaste.dislikedTags).length > 0;

    const parts: string[] = [];
    if (projectMemories.length > 0) parts.push(`${projectMemories.length} project memories`);
    if (userMemories.length > 0) parts.push(`${userMemories.length} user memories`);
    if (learnedCapabilities.length > 0) parts.push(`${learnedCapabilities.length} learned capabilities`);
    if (rawContext.projectInstructions) parts.push('AGENTS.md');
    const statsLine = parts.length > 0
      ? `Synced memory store: ${parts.join(', ')}.`
      : 'Synced memory store & taste profile.';

    return {
      context: {
        ...rawContext,
        ...(recentSessionErrors?.length ? { recentSessionErrors } : {}),
        ...(existingDreamSummaries.length ? { existingDreamSummaries } : {}),
        ...(dismissedFingerprints.length ? { dismissedFingerprints } : {}),
        ...(userSignals?.length ? { userSignals } : {}),
        ...(hasTaste ? { tasteProfile: loadedTaste } : {}),
        ...(projectMemories.length ? { projectMemories } : {}),
        ...(userMemories.length ? { userMemories } : {}),
        ...(learnedCapabilities.length ? { learnedCapabilities } : {}),
        ...(memoryOutline ? { memoryOutline } : {}),
      },
      dismissed: [...new Set([...dismissed, ...dismissedFingerprints.map(normalizeInsightFingerprint)])],
      statsLine,
    };
  }

  private async runLens(
    cycle: ActiveDreamCycle,
    lens: DreamLensId,
    context: DreamContext,
    llmClient: DreamLLMClient,
  ): Promise<DreamInsight[]> {
    let streamBuffer = '';
    let ndjsonLineBuffer = '';
    const flushLines = (): void => {
      let idx = ndjsonLineBuffer.indexOf('\n');
      while (idx !== -1) {
        const line = ndjsonLineBuffer.slice(0, idx);
        ndjsonLineBuffer = ndjsonLineBuffer.slice(idx + 1);
        if (cycle.persistedContents.size < this.config.maxMemoriesPerDream) {
          const insight = parseNdjsonInsightLine(line, cycle.headSha);
          if (insight) this.enqueueInsightPersist(cycle, insight);
        }
        idx = ndjsonLineBuffer.indexOf('\n');
      }
    };

    const lensLabel = lens === 'user-learning'
      ? 'User Learning'
      : lens === 'health'
        ? 'Perf & Quality'
        : lens === 'instructions'
          ? 'Instructions & Memory'
          : 'Change Review';
    this.recordActivity(`Lens [${lensLabel}]: analyzing evidence…`);

    const response = await raceWithAbort(
      llmClient.complete({
        messages: buildLensPrompt(lens, context, this.config.maxMemoriesPerDream),
        ...(this.config.model ? { model: this.config.model } : {}),
        temperature: 0.2,
        maxTokens: this.config.maxTokensPerDream ?? DEFAULT_DREAM_CONFIG.maxTokensPerDream ?? 2048,
        signal: cycle.controller.signal,
        onDelta: (delta) => {
          if (delta.type === 'content' && !cycle.controller.signal.aborted && !this.disposed) {
            streamBuffer += delta.text;
            ndjsonLineBuffer += delta.text;
            cycle.lensStreamBuffers.set(lens, streamBuffer);
            flushLines();
          }
        },
      }),
      cycle.controller.signal,
    );

    const parsed = parseDreamInsights(
      response.content || streamBuffer,
      this.config.maxMemoriesPerDream,
      cycle.headSha,
    );
    if (!cycle.controller.signal.aborted && !this.disposed) {
      this.recordActivity(`Lens [${lensLabel}] complete · ${parsed.length} ${parsed.length === 1 ? 'finding' : 'findings'}`);
    }
    return parsed;
  }

  private recordActivity(line: string): void {
    pushBounded(this.activityLog, line, 16);
    this.emitStateChange();
  }

  private async runCycle(cycle: ActiveDreamCycle): Promise<void> {
    try {
      this.activityLog = [];
      this.liveInsights = [];
      this.transitionTo('gathering');
      this.recordActivity('Inspecting git diff, recent commits, and repo hotspots…');
      const gather = this.opts.gatherContext ?? gatherDefaultDreamContext;
      const rawContext = await raceWithAbort(gather(this.opts.workspaceRoot, cycle.controller.signal), cycle.controller.signal);
      if (this.isCycleStopped(cycle)) return;

      this.recordActivity('Loading project/user memory, capabilities & taste profile…');
      const { context, dismissed, statsLine } = await raceWithAbort(this.enrichContext(rawContext, cycle.controller.signal), cycle.controller.signal);
      if (this.isCycleStopped(cycle)) return;
      this.recordActivity(statsLine);

      cycle.focus = context.focus;
      cycle.headSha = context.headSha;
      for (const fp of dismissed) cycle.dismissedSet.add(fp);

      const fingerprint = computeDreamContextFingerprint(context, this.userSignalVersion);
      cycle.fingerprint = fingerprint;

      if (!cycle.forced && (!hasDreamSignal(context) || (this.lastDreamFingerprint !== null && fingerprint === this.lastDreamFingerprint))) {
        this.recordActivity('No new repository signal since last dream.');
        const summary = this.buildSummary(cycle, false, []);
        if (this.activeCycle === cycle) this.activeCycle = null;
        if (!this.disposed) {
          this.activeLenses = [];
          this.lastDream = summary;
          this.clearTimer();
          this.transitionTo(this.config.enabled ? 'cooldown' : 'disabled');
        }
        cycle.resolveCompletion(summary);
        return;
      }

      const lenses = selectActiveLenses(context, cycle.forced);
      this.activeLenses = [...lenses];
      this.transitionTo('reflecting');
      const lensNames = lenses.map((l) =>
        l === 'user-learning'
          ? 'User Learning'
          : l === 'health'
            ? 'Perf & Quality'
            : l === 'instructions'
              ? 'Instructions & Memory'
              : 'Change Review',
      );
      this.recordActivity(`Focusing on ${context.focus} · running ${lensNames.join(', ')}…`);

      const llmClient = this.opts.resolveLlm?.(this.config) ?? this.opts.llm;
      const results = await Promise.allSettled(
        lenses.map((lens) => this.runLens(cycle, lens, context, llmClient)),
      );
      if (this.isCycleStopped(cycle)) return;

      const parsedInsights: DreamInsight[] = [];
      const errors: string[] = [];
      for (const result of results) {
        if (result.status === 'fulfilled') {
          parsedInsights.push(...result.value);
        } else if (!isAbortError(result.reason)) {
          errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
        }
      }

      const allFailed = results.length > 0 && errors.length === results.length;
      await this.finalizeCycle(cycle, {
        interrupted: false,
        parsedInsights,
        ...(allFailed ? { error: errors[0] } : {}),
      });
    } catch (error) {
      if (this.isCycleStopped(cycle) || isAbortError(error)) {
        if (!this.disposed && !cycle.finalizePromise) await this.finalizeCycle(cycle, { interrupted: true });
        return;
      }
      await this.finalizeCycle(cycle, { interrupted: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private finalizeCycle(
    cycle: ActiveDreamCycle,
    outcome: { interrupted: boolean; error?: string; parsedInsights?: DreamInsight[] },
  ): Promise<DreamCycleSummary> {
    if (cycle.finalizePromise) return cycle.finalizePromise;

    const finalize = async (): Promise<DreamCycleSummary> => {
      const remaining = outcome.parsedInsights
        ?? [...cycle.lensStreamBuffers.values()].flatMap((buf) =>
          parseDreamInsights(buf, this.config.maxMemoriesPerDream, cycle.headSha),
        );
      for (const insight of remaining) this.enqueueInsightPersist(cycle, insight);
      if (cycle.persistedContents.size > 0 && !this.disposed) this.transitionTo('saving');
      await cycle.persistChain;

      const wasInterrupted = outcome.interrupted || cycle.interrupted;
      let consolidatedCount = 0;
      if (!wasInterrupted && !this.disposed) {
        try {
          if (cycle.savedIds.length > 0) {
            this.recordActivity('Consolidating & deduplicating dream memory…');
          }
          consolidatedCount = await this.consolidateDreamMemories();
        } catch {
          // Best-effort sleep consolidation must not fail dream completion
        }
      }

      const savedIds = [...cycle.savedIds];
      const summary = this.buildSummary(
        cycle,
        wasInterrupted,
        savedIds,
        outcome.error ?? cycle.persistError,
      );
      if (this.activeCycle === cycle) this.activeCycle = null;

      if (!this.disposed) {
        if (summary.error && savedIds.length === 0) {
          pushBounded(this.activityLog, `⚠ Dream failed: ${summary.error}`, 16);
        } else if (summary.interrupted) {
          pushBounded(this.activityLog, `⏸ Interrupted · saved ${savedIds.length} ${savedIds.length === 1 ? 'insight' : 'insights'}`, 16);
        } else {
          pushBounded(this.activityLog, `✓ Completed · ${savedIds.length} ${savedIds.length === 1 ? 'insight' : 'insights'} saved`, 16);
        }
        this.activeLenses = [];
        this.syncDailyCounter();
        if (!summary.interrupted && !summary.error) {
          this.dreamsToday += 1;
          if (cycle.fingerprint !== undefined) this.lastDreamFingerprint = cycle.fingerprint;
        }
        this.totalSavedInSession += savedIds.length;
        this.unreviewedCount = Math.max(0, this.unreviewedCount + savedIds.length - consolidatedCount);
        this.lastDream = summary;

        if (!this.config.enabled) this.transitionTo('disabled');
        else if (summary.interrupted) this.arm();
        else {
          this.clearTimer();
          this.transitionTo('cooldown');
        }
        if (savedIds.length > 0) this.onInsightsSaved?.(summary);
      }

      cycle.resolveCompletion(summary);
      return summary;
    };

    cycle.finalizePromise = finalize();
    return cycle.finalizePromise;
  }

  private transitionTo(nextState: DreamState): void {
    if (this.state === nextState) return;
    this.state = nextState;
    this.emitStateChange();
  }

  private emitStateChange(): void {
    if (this.disposed || (!this.onStateChange && this.listeners.size === 0)) return;
    const snapshot = this.getSnapshot();
    this.onStateChange?.(snapshot);
    for (const listener of this.listeners) listener(snapshot);
  }
}
