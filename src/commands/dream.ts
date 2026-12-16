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
  DreamConfig,
  DreamCycleSummary,
  DreamDigest,
  DreamEvidenceAnchor,
  DreamReviewEntry,
  DreamSnapshot,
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

const DREAM_USAGE = [
  'Usage: /dream [status|on|off|now|list|review|keep <id>|dismiss <id>|prune|interval <minutes>]',
  '',
  'Subcommands:',
  '  /dream                   Show dream status',
  '  /dream status            Show dream status',
  '  /dream on                Enable idle dreaming for this session',
  '  /dream off               Disable dreaming and stop any active reflection',
  '  /dream now               Start a dream reflection immediately',
  '  /dream list              List saved dream improvement memories',
  '  /dream review            Review unreviewed dream insights',
  '  /dream keep <id>         Promote a dream insight to permanent project memory',
  '  /dream dismiss <id>      Dismiss a dream insight and avoid similar suggestions',
  '  /dream prune             Expire stale dream insights',
  '  /dream interval <mins>   Update idle threshold in minutes (minimum 1)',
].join('\n');

const INTERNAL_DREAM_TAG_PREFIXES = ['dream-confidence:', 'dream-sha:', 'dream-anchor:'] as const;

function isInternalDreamTag(tag: string): boolean {
  return INTERNAL_DREAM_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix));
}

function formatAnchors(anchors: readonly DreamEvidenceAnchor[]): string {
  return anchors
    .map((anchor) => (anchor.line !== undefined ? `${anchor.file}:${anchor.line}` : anchor.file))
    .join(', ');
}

function formatConfidenceBadge(confidence?: 'high' | 'medium'): string {
  if (!confidence) {
    return '';
  }
  return confidence === 'high' ? chalk.green('[high]') : chalk.yellow('[medium]');
}

function formatMinutes(ms: number): string {
  const minutes = ms / 60_000;
  const formatted = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
  return `${formatted} min`;
}

function formatStateLabel(snapshot: DreamSnapshot): string {
  if (snapshot.isDreaming) {
    return `dreaming (${snapshot.state})`;
  }
  return snapshot.state;
}

function formatStatus(snapshot: DreamSnapshot): string {
  const unreviewedHint = snapshot.unreviewedCount > 0 ? ' (run /dream review)' : '';
  const lines = [
    chalk.bold.cyan('Dream Reflection Status'),
    `  State: ${formatStateLabel(snapshot)}`,
    `  Enabled: ${snapshot.enabled ? 'on' : 'off'}`,
    `  Idle timeout: ${formatMinutes(snapshot.idleTimeoutMs)}`,
    `  Dreams today: ${snapshot.dreamsToday} / ${snapshot.maxDreamsPerDay}`,
    `  Saved this session: ${snapshot.totalSavedInSession}`,
    `  Unreviewed insights: ${snapshot.unreviewedCount}${unreviewedHint}`,
  ];

  if (snapshot.lastDream) {
    const { lastDream } = snapshot;
    const outcome = lastDream.interrupted
      ? 'interrupted'
      : lastDream.error
        ? `error (${lastDream.error})`
        : 'completed';
    lines.push(
      `  Last dream: ${lastDream.finishedAt} (${outcome}, focus: ${lastDream.focus}, saved: ${lastDream.savedCount})`,
    );
  } else {
    lines.push('  Last dream: none yet');
  }

  return lines.join('\n');
}

function formatDreamMemories(entries: MemoryEntry[]): string {
  if (entries.length === 0) {
    return [
      chalk.bold.cyan('Dream Insights'),
      chalk.gray('No dream insights saved yet. Run /dream now or wait for idle reflection.'),
    ].join('\n');
  }

  const lines = [
    chalk.bold.cyan(`Dream Insights (${entries.length})`),
  ];

  for (const entry of entries) {
    const date = new Date(entry.updatedAt).toLocaleDateString();
    const meta = parseDreamEntryMetadata(entry);
    const displayTags = (entry.tags ?? []).filter((tag) => !isInternalDreamTag(tag));
    const tags = displayTags.length ? chalk.cyan(` [${displayTags.join(', ')}]`) : '';
    const confidence = formatConfidenceBadge(meta.confidence);
    const contentPrefix = confidence ? `${confidence} ` : '';
    lines.push('', chalk.white(`  ${contentPrefix}${entry.content}`));
    if (meta.anchors.length > 0) {
      const shaSuffix = meta.commitSha ? ` (${meta.commitSha.slice(0, 7)})` : '';
      lines.push(chalk.gray(`    @ ${formatAnchors(meta.anchors)}${shaSuffix}`));
    }
    lines.push(chalk.gray(`    ID: ${entry.id} | Updated: ${date}${tags}`));
  }

  return lines.join('\n');
}

function formatReviewList(entries: DreamReviewEntry[]): string {
  if (entries.length === 0) {
    return [
      chalk.bold.cyan('✦ Dream Review'),
      chalk.gray('No unreviewed dream insights awaiting review. Run /dream now or wait for idle reflection.'),
    ].join('\n');
  }

  const noun = entries.length === 1 ? 'idea' : 'ideas';
  const lines = [
    chalk.bold.cyan(`✦ Dream Review (${entries.length} ${noun} awaiting review)`),
  ];

  entries.forEach((entry, index) => {
    const confidence = formatConfidenceBadge(entry.confidence);
    const prefix = confidence ? `${confidence} ` : '';
    lines.push('', chalk.white(`  ${index + 1}. ${prefix}${entry.content}`));
    if (entry.anchors.length > 0 || entry.commitSha) {
      const parts: string[] = [];
      if (entry.anchors.length > 0) {
        parts.push(`@ ${formatAnchors(entry.anchors)}`);
      }
      if (entry.commitSha) {
        parts.push(`(${entry.commitSha.slice(0, 7)})`);
      }
      lines.push(chalk.gray(`     ${parts.join(' ')}`));
    }
    const tags = entry.tags.length > 0 ? chalk.cyan(` [${entry.tags.join(', ')}]`) : '';
    lines.push(chalk.gray(`     ID: ${entry.id}${tags}`));
  });

  lines.push('', chalk.gray('Use /dream keep <id> to promote or /dream dismiss <id> to discard.'));
  return lines.join('\n');
}

function formatCycleSummary(summary: DreamCycleSummary | null): string {
  if (!summary) {
    return chalk.yellow('Dream reflection could not be started.');
  }

  if (summary.error && summary.savedCount === 0) {
    return chalk.red(`Dream reflection failed: ${summary.error}`);
  }

  const noun = summary.savedCount === 1 ? 'insight' : 'insights';
  if (summary.interrupted) {
    return chalk.yellow(
      `Dream reflection interrupted (focus: ${summary.focus}); saved ${summary.savedCount} ${noun}.`,
    );
  }

  if (summary.savedCount === 0) {
    return chalk.gray(`Dream reflection completed (focus: ${summary.focus}); no new insights saved.`);
  }

  return chalk.green(
    `Dream reflection completed (focus: ${summary.focus}); saved ${summary.savedCount} ${noun} to memory.`,
  );
}

async function listFromMemoryManager(memoryManager: Pick<MemoryManager, 'list'>): Promise<MemoryEntry[]> {
  const entries = await memoryManager.list('project');
  return entries.filter((entry) => entry.source === 'dream' || (entry.tags?.includes('dream') ?? false));
}

export async function handler(ctx: DreamCommandContext, args: string[] = []): Promise<string | null> {
  const subcommand = args[0]?.trim().toLowerCase();

  if (subcommand === 'list') {
    if (ctx.dreamEngine) {
      const entries = await ctx.dreamEngine.listDreamMemories();
      return formatDreamMemories(entries);
    }
    if (ctx.memoryManager) {
      const entries = await listFromMemoryManager(ctx.memoryManager);
      return formatDreamMemories(entries);
    }
    return chalk.yellow('Dream memory store is not available in this session.');
  }

  if (!ctx.dreamEngine) {
    return chalk.yellow('Dream reflection is not active in this session.');
  }

  if (!subcommand || subcommand === 'status') {
    return formatStatus(ctx.dreamEngine.getSnapshot());
  }

  if (subcommand === 'on') {
    ctx.dreamEngine.setEnabled(true);
    await ctx.onConfigChange?.({ enabled: true });
    const snapshot = ctx.dreamEngine.getSnapshot();
    return chalk.green(
      `Dream reflection enabled (idle timeout: ${formatMinutes(snapshot.idleTimeoutMs)}).`,
    );
  }

  if (subcommand === 'off') {
    const wasDreaming = ctx.dreamEngine.getSnapshot().isDreaming;
    const interruptedSummary = wasDreaming ? await ctx.dreamEngine.interrupt() : null;
    ctx.dreamEngine.setEnabled(false);
    await ctx.onConfigChange?.({ enabled: false });

    if (interruptedSummary && interruptedSummary.savedCount > 0) {
      const noun = interruptedSummary.savedCount === 1 ? 'insight' : 'insights';
      return chalk.yellow(
        `Dream reflection disabled. Stopped active dream and saved ${interruptedSummary.savedCount} learned ${noun}.`,
      );
    }
    return chalk.yellow('Dream reflection disabled.');
  }

  if (subcommand === 'now') {
    const summary = await ctx.dreamEngine.triggerNow();
    return formatCycleSummary(summary);
  }

  if (subcommand === 'review') {
    if (!ctx.dreamEngine.listReviewableDreams) {
      return chalk.yellow('Dream review is not supported in this session.');
    }
    const entries = await ctx.dreamEngine.listReviewableDreams({
      includeStale: false,
      autoExpire: true,
    });
    if (!ctx.isNonInteractive && ctx.onOpenDreamReview && entries.length > 0) {
      ctx.onOpenDreamReview(entries);
      return null;
    }
    return formatReviewList(entries);
  }

  if (subcommand === 'keep') {
    const id = args[1]?.trim();
    if (!id) {
      return chalk.red('Usage: /dream keep <id>');
    }
    if (!ctx.dreamEngine.keepDream) {
      return chalk.yellow('Dream promotion is not supported in this session.');
    }
    const promoted = await ctx.dreamEngine.keepDream(id);
    if (!promoted) {
      return chalk.yellow(`Dream insight "${id}" was not found.`);
    }
    return chalk.green(`Promoted dream insight "${id}" to permanent project memory.`);
  }

  if (subcommand === 'dismiss') {
    const id = args[1]?.trim();
    if (!id) {
      return chalk.red('Usage: /dream dismiss <id>');
    }
    if (!ctx.dreamEngine.dismissDream) {
      return chalk.yellow('Dream dismissal is not supported in this session.');
    }
    const dismissed = await ctx.dreamEngine.dismissDream(id);
    if (!dismissed) {
      return chalk.yellow(`Dream insight "${id}" was not found.`);
    }
    return chalk.yellow(`Dismissed dream insight "${id}" and recorded negative preference.`);
  }

  if (subcommand === 'prune') {
    if (!ctx.dreamEngine.pruneStaleDreams) {
      return chalk.yellow('Dream pruning is not supported in this session.');
    }
    const result = await ctx.dreamEngine.pruneStaleDreams();
    if (result.expiredCount === 0) {
      return chalk.gray('No stale dream insights found.');
    }
    const noun = result.expiredCount === 1 ? 'insight' : 'insights';
    return chalk.green(`Expired ${result.expiredCount} stale dream ${noun} (${result.expiredIds.join(', ')}).`);
  }

  if (subcommand === 'interval') {
    const rawValue = args[1];
    if (!rawValue) {
      return chalk.red('Usage: /dream interval <minutes> (must be a positive number >= 1).');
    }

    const minutes = Number(rawValue);
    if (!Number.isFinite(minutes) || minutes < 1) {
      return chalk.red(`Invalid interval "${rawValue}". Provide a positive number of minutes (>= 1).`);
    }

    ctx.dreamEngine.setIdleTimeoutMinutes(minutes);
    await ctx.onConfigChange?.({ idleTimeoutMinutes: minutes });
    const snapshot = ctx.dreamEngine.getSnapshot();
    return chalk.green(`Dream idle timeout updated to ${formatMinutes(snapshot.idleTimeoutMs)}.`);
  }

  return DREAM_USAGE;
}

export const dream = handler;
