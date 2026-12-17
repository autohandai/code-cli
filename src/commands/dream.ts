/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import type { SlashCommand } from '../core/slashCommandTypes.js';
import type { MemoryManager } from '../memory/MemoryManager.js';
import type { MemoryEntry } from '../memory/types.js';
import { parseDreamEntryMetadata } from '../core/dream/DreamEngine.js';
import type {
  DreamConfig, DreamCycleSummary, DreamDigest, DreamEvidenceAnchor, DreamReviewEntry, DreamSnapshot,
} from '../core/dream/types.js';

export interface DreamEngineController {
  getSnapshot(): DreamSnapshot;
  setEnabled(enabled: boolean): void;
  setIdleTimeoutMinutes(minutes: number): void;
  triggerNow(): Promise<DreamCycleSummary | null>;
  interrupt(): Promise<DreamCycleSummary | null>;
  listDreamMemories(): Promise<MemoryEntry[]>;
  listReviewableDreams?(options?: { includeStale?: boolean; autoExpire?: boolean }): Promise<DreamReviewEntry[]>;
  pruneStaleDreams?(): Promise<{ expiredCount: number; expiredIds: string[] }>;
  keepDream?(id: string): Promise<boolean>;
  dismissDream?(id: string): Promise<boolean>;
  getUnreviewedDigest?(): Promise<DreamDigest | null>;
}

export interface DreamCommandContext {
  dreamEngine?: DreamEngineController;
  memoryManager?: Pick<MemoryManager, 'list'>;
  onConfigChange?: (update: Partial<DreamConfig>) => void | Promise<void>;
  onOpenDreamReview?: (entries: DreamReviewEntry[]) => void;
  onOpenDreamDialog?: () => void;
  isNonInteractive?: boolean;
}

export const metadata: SlashCommand = {
  command: '/dream',
  description: 'Manage idle repository reflection and dream memory suggestions',
  implemented: true,
  subcommands: [
    { name: 'on', description: 'Enable idle dreaming for this session' },
    { name: 'off', description: 'Disable dreaming and stop any active reflection' },
    { name: 'now', description: 'Start an async dream reflection immediately' },
    { name: 'status', description: 'Show current dream state, idle timeout, and saved insight count' },
    { name: 'list', description: 'List saved dream improvement memories' },
    { name: 'interval', description: 'Update the idle timeout in minutes (e.g. /dream interval 15)' },
    { name: 'review', description: 'Review unreviewed dream insights interactively or as a list' },
    { name: 'keep', description: 'Promote a dream insight to permanent project memory (e.g. /dream keep <id>)' },
    { name: 'dismiss', description: 'Dismiss a dream insight and record a negative preference (e.g. /dream dismiss <id>)' },
    { name: 'prune', description: 'Expire stale dream insights whose anchored files changed or were removed' },
  ],
};

const SUBCOMMAND_ARGS: Record<string, string> = { keep: ' <id>', dismiss: ' <id>', interval: ' <mins>' };
const DREAM_USAGE = [
  'Usage: /dream [status|on|off|now|list|review|keep <id>|dismiss <id>|prune|interval <minutes>]',
  '',
  'Subcommands:',
  `  ${'/dream'.padEnd(24)} Show dream status`,
  ...(metadata.subcommands ?? []).map(
    ({ name, description }) => `  ${`/dream ${name}${SUBCOMMAND_ARGS[name] ?? ''}`.padEnd(24)} ${description}`,
  ),
].join('\n');

const INTERNAL_DREAM_TAG_PREFIXES = ['dream-confidence:', 'dream-sha:', 'dream-anchor:'] as const;
const plural = (count: number, singular: string): string => `${count} ${count === 1 ? singular : `${singular}s`}`;

const formatMinutes = (ms: number): string => {
  const mins = ms / 60_000;
  return `${Number.isInteger(mins) ? String(mins) : mins.toFixed(1)} min`;
};

const formatConfidence = (confidence?: 'high' | 'medium'): string =>
  !confidence ? '' : confidence === 'high' ? `${chalk.green('[high]')} ` : `${chalk.yellow('[medium]')} `;

function formatInsightBlock(opts: {
  prefix: string;
  indent: string;
  content: string;
  confidence?: 'high' | 'medium';
  anchors: readonly DreamEvidenceAnchor[];
  commitSha?: string;
  metaLine: string;
  tags: readonly string[];
}): string[] {
  const anchorParts = [
    ...(opts.anchors.length > 0
      ? [`@ ${opts.anchors.map((a) => (a.line !== undefined ? `${a.file}:${a.line}` : a.file)).join(', ')}`]
      : []),
    ...(opts.commitSha ? [`(${opts.commitSha.slice(0, 7)})`] : []),
  ];
  const tagSuffix = opts.tags.length > 0 ? chalk.cyan(` [${opts.tags.join(', ')}]`) : '';
  return [
    '',
    chalk.white(`  ${opts.prefix}${formatConfidence(opts.confidence)}${opts.content}`),
    ...(anchorParts.length > 0 ? [chalk.gray(`${opts.indent}${anchorParts.join(' ')}`)] : []),
    chalk.gray(`${opts.indent}${opts.metaLine}${tagSuffix}`),
  ];
}

function formatStatus(snapshot: DreamSnapshot): string {
  const state = snapshot.isDreaming ? `dreaming (${snapshot.state})` : snapshot.state;
  const unreviewedHint = snapshot.unreviewedCount > 0 ? ' (run /dream review)' : '';
  const last = snapshot.lastDream;
  const lastLine = last
    ? `${last.finishedAt} (${last.interrupted ? 'interrupted' : last.error ? `error (${last.error})` : 'completed'}, focus: ${last.focus}, saved: ${last.savedCount})`
    : 'none yet';

  return [
    chalk.bold.cyan('Dream Reflection Status'),
    `  State: ${state}`,
    `  Enabled: ${snapshot.enabled ? 'on' : 'off'}`,
    `  Idle timeout: ${formatMinutes(snapshot.idleTimeoutMs)}`,
    `  Dreams today: ${snapshot.dreamsToday} / ${snapshot.maxDreamsPerDay}`,
    `  Saved this session: ${snapshot.totalSavedInSession}`,
    `  Unreviewed insights: ${snapshot.unreviewedCount}${unreviewedHint}`,
    `  Last dream: ${lastLine}`,
  ].join('\n');
}

function formatDreamMemories(entries: MemoryEntry[]): string {
  if (entries.length === 0) {
    return `${chalk.bold.cyan('Dream Insights')}\n${chalk.gray('No dream insights saved yet. Run /dream now or wait for idle reflection.')}`;
  }
  return [
    chalk.bold.cyan(`Dream Insights (${entries.length})`),
    ...entries.flatMap((entry) => {
      const meta = parseDreamEntryMetadata(entry);
      const displayTags = (entry.tags ?? []).filter(
        (tag) => !INTERNAL_DREAM_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix)),
      );
      return formatInsightBlock({
        prefix: '',
        indent: '    ',
        content: entry.content,
        confidence: meta.confidence,
        anchors: meta.anchors,
        commitSha: meta.anchors.length > 0 ? meta.commitSha : undefined,
        metaLine: `ID: ${entry.id} | Updated: ${new Date(entry.updatedAt).toLocaleDateString()}`,
        tags: displayTags,
      });
    }),
  ].join('\n');
}

function formatReviewList(entries: DreamReviewEntry[]): string {
  if (entries.length === 0) {
    return `${chalk.bold.cyan('✦ Dream Review')}\n${chalk.gray('No unreviewed dream insights awaiting review. Run /dream now or wait for idle reflection.')}`;
  }
  return [
    chalk.bold.cyan(`✦ Dream Review (${plural(entries.length, 'idea')} awaiting review)`),
    ...entries.flatMap((entry, index) =>
      formatInsightBlock({
        prefix: `${index + 1}. `,
        indent: '     ',
        content: entry.content,
        confidence: entry.confidence,
        anchors: entry.anchors,
        commitSha: entry.commitSha,
        metaLine: `ID: ${entry.id}`,
        tags: entry.tags,
      }),
    ),
    '',
    chalk.gray('Use /dream keep <id> to promote or /dream dismiss <id> to discard.'),
  ].join('\n');
}

function formatCycleSummary(summary: DreamCycleSummary | null): string {
  if (!summary) return chalk.yellow('Dream reflection could not be started.');
  if (summary.error && summary.savedCount === 0) return chalk.red(`Dream reflection failed: ${summary.error}`);
  if (summary.interrupted) {
    return chalk.yellow(`Dream reflection interrupted (focus: ${summary.focus}); saved ${plural(summary.savedCount, 'insight')}.`);
  }
  if (summary.savedCount === 0) {
    return chalk.gray(`Dream reflection completed (focus: ${summary.focus}); no new insights saved.`);
  }
  return chalk.green(`Dream reflection completed (focus: ${summary.focus}); saved ${plural(summary.savedCount, 'insight')} to memory.`);
}

async function runInsightAction(
  id: string | undefined,
  usage: string,
  fn: ((id: string) => Promise<boolean>) | undefined,
  unsupported: string,
  onSuccess: (id: string) => string,
): Promise<string> {
  if (!id) return chalk.red(usage);
  if (!fn) return chalk.yellow(unsupported);
  return (await fn(id)) ? onSuccess(id) : chalk.yellow(`Dream insight "${id}" was not found.`);
}

export async function handler(ctx: DreamCommandContext, args: string[] = []): Promise<string | null> {
  const subcommand = args[0]?.trim().toLowerCase();

  if (subcommand === 'list') {
    if (ctx.dreamEngine) return formatDreamMemories(await ctx.dreamEngine.listDreamMemories());
    if (ctx.memoryManager) {
      const entries = await ctx.memoryManager.list('project');
      return formatDreamMemories(entries.filter((e) => e.source === 'dream' || (e.tags?.includes('dream') ?? false)));
    }
    return chalk.yellow('Dream memory store is not available in this session.');
  }

  const engine = ctx.dreamEngine;
  if (!engine) return chalk.yellow('Dream reflection is not active in this session.');

  switch (subcommand) {
    case undefined:
    case '':
    case 'status':
      return formatStatus(engine.getSnapshot());
    case 'on':
      engine.setEnabled(true);
      await ctx.onConfigChange?.({ enabled: true });
      return chalk.green(`Dream reflection enabled (idle timeout: ${formatMinutes(engine.getSnapshot().idleTimeoutMs)}).`);
    case 'off': {
      const interrupted = engine.getSnapshot().isDreaming ? await engine.interrupt() : null;
      engine.setEnabled(false);
      await ctx.onConfigChange?.({ enabled: false });
      return interrupted && interrupted.savedCount > 0
        ? chalk.yellow(`Dream reflection disabled. Stopped active dream and saved ${plural(interrupted.savedCount, 'learned insight')}.`)
        : chalk.yellow('Dream reflection disabled.');
    }
    case 'now': {
      if (!ctx.isNonInteractive && ctx.onOpenDreamDialog) {
        ctx.onOpenDreamDialog();
        void engine.triggerNow().catch(() => {});
        return null;
      }
      return formatCycleSummary(await engine.triggerNow());
    }
    case 'review': {
      if (!engine.listReviewableDreams) return chalk.yellow('Dream review is not supported in this session.');
      const entries = await engine.listReviewableDreams({ includeStale: false, autoExpire: true });
      if (!ctx.isNonInteractive && ctx.onOpenDreamReview && entries.length > 0) {
        ctx.onOpenDreamReview(entries);
        return null;
      }
      return formatReviewList(entries);
    }
    case 'keep':
      return runInsightAction(
        args[1]?.trim(),
        'Usage: /dream keep <id>',
        engine.keepDream?.bind(engine),
        'Dream promotion is not supported in this session.',
        (id) => chalk.green(`Promoted dream insight "${id}" to permanent project memory.`),
      );
    case 'dismiss':
      return runInsightAction(
        args[1]?.trim(),
        'Usage: /dream dismiss <id>',
        engine.dismissDream?.bind(engine),
        'Dream dismissal is not supported in this session.',
        (id) => chalk.yellow(`Dismissed dream insight "${id}" and recorded negative preference.`),
      );
    case 'prune': {
      if (!engine.pruneStaleDreams) return chalk.yellow('Dream pruning is not supported in this session.');
      const { expiredCount, expiredIds } = await engine.pruneStaleDreams();
      return expiredCount === 0
        ? chalk.gray('No stale dream insights found.')
        : chalk.green(`Expired ${plural(expiredCount, 'stale dream insight')} (${expiredIds.join(', ')}).`);
    }
    case 'interval': {
      const rawValue = args[1];
      if (!rawValue) return chalk.red('Usage: /dream interval <minutes> (must be a positive number >= 1).');
      const minutes = Number(rawValue);
      if (!Number.isFinite(minutes) || minutes < 1) {
        return chalk.red(`Invalid interval "${rawValue}". Provide a positive number of minutes (>= 1).`);
      }
      engine.setIdleTimeoutMinutes(minutes);
      await ctx.onConfigChange?.({ idleTimeoutMinutes: minutes });
      return chalk.green(`Dream idle timeout updated to ${formatMinutes(engine.getSnapshot().idleTimeoutMs)}.`);
    }
    default:
      return DREAM_USAGE;
  }
}

export const dream = handler;
