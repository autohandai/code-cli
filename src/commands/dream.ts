/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import type { SlashCommand } from '../core/slashCommandTypes.js';
import type { MemoryManager } from '../memory/MemoryManager.js';
import type { MemoryEntry } from '../memory/types.js';
import type { DreamConfig, DreamCycleSummary, DreamSnapshot } from '../core/dream/types.js';

export interface DreamEngineController {
  getSnapshot(): DreamSnapshot;
  setEnabled(enabled: boolean): void;
  setIdleTimeoutMinutes(minutes: number): void;
  triggerNow(): Promise<DreamCycleSummary | null>;
  interrupt(): Promise<DreamCycleSummary | null>;
  listDreamMemories(): Promise<MemoryEntry[]>;
}

export interface DreamCommandContext {
  dreamEngine?: DreamEngineController;
  memoryManager?: Pick<MemoryManager, 'list'>;
  onConfigChange?: (update: Partial<DreamConfig>) => void | Promise<void>;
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
  ],
};

const DREAM_USAGE = [
  'Usage: /dream [status|on|off|now|list|interval <minutes>]',
  '',
  'Subcommands:',
  '  /dream                   Show dream status',
  '  /dream status            Show dream status',
  '  /dream on                Enable idle dreaming for this session',
  '  /dream off               Disable dreaming and stop any active reflection',
  '  /dream now               Start a dream reflection immediately',
  '  /dream list              List saved dream improvement memories',
  '  /dream interval <mins>   Update idle threshold in minutes (minimum 1)',
].join('\n');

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
  const lines = [
    chalk.bold.cyan('Dream Reflection Status'),
    `  State: ${formatStateLabel(snapshot)}`,
    `  Enabled: ${snapshot.enabled ? 'on' : 'off'}`,
    `  Idle timeout: ${formatMinutes(snapshot.idleTimeoutMs)}`,
    `  Saved this session: ${snapshot.totalSavedInSession}`,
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
    const tags = entry.tags?.length ? chalk.cyan(` [${entry.tags.join(', ')}]`) : '';
    lines.push('', chalk.white(`  ${entry.content}`), chalk.gray(`    ID: ${entry.id} | Updated: ${date}${tags}`));
  }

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

export async function handler(ctx: DreamCommandContext, args: string[] = []): Promise<string> {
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
