/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import chalk from 'chalk';
import type { SlashCommand } from '../core/slashCommandTypes.js';
import type {
  SwarmActionInput,
  SwarmActionResult,
  SwarmBoardPost,
  SwarmBoardPostKind,
  SwarmMemberSnapshot,
  SwarmMemberState,
  SwarmModelChoice,
  SwarmSnapshot,
} from '../core/swarm/types.js';

export const metadata: SlashCommand = {
  command: '/swarm',
  description: 'coordinate a message-board swarm of specialized agents',
  implemented: true,
  subcommands: [
    { name: 'view', description: 'open the interactive swarm panel' },
    { name: 'hide', description: 'close the swarm panel' },
    { name: 'status', description: 'show swarm roster and states' },
    { name: 'board', description: 'show recent shared message board posts' },
    { name: 'post', description: 'post a message to the swarm board' },
    { name: 'models', description: 'list available models for swarm workers' },
    { name: 'model', description: 'switch model for a worker, group, all, or coordinator' },
    { name: 'kill', description: 'permanently terminate a worker and remove its worktree' },
    { name: 'title', description: 'set the swarm title' },
    { name: 'shutdown', description: 'shut down the active swarm and clean up worktrees' },
  ],
};

export interface SwarmStartOptions {
  title?: string;
}

export interface SwarmManagerLike {
  isActive(): boolean;
  start(opts?: SwarmStartOptions): SwarmSnapshot | void | Promise<SwarmSnapshot | void>;
  shutdown(): Promise<void> | void;
  getSnapshot(): SwarmSnapshot;
  executeAction(input: SwarmActionInput, caller: string): Promise<SwarmActionResult> | SwarmActionResult;
  post(author: string, body: string, kind?: SwarmBoardPostKind): SwarmBoardPost | Promise<SwarmBoardPost>;
}

export interface SwarmCommandContext {
  swarmManager?: SwarmManagerLike;
  onToggleSwarmView?: (visible: boolean) => void;
  onStartSwarmGoal?: (goal: string) => Promise<void> | void;
  syncSwarmTools?: (active: boolean) => void;
  isNonInteractive?: boolean;
}

const DEFAULT_BOARD_LIMIT = 15;
const MAX_DERIVED_TITLE_LENGTH = 48;

function formatUsage(): string {
  return [
    chalk.bold('Swarm Commands:'),
    '',
    `  ${chalk.cyan('/swarm <goal>')}                   Start a swarm and submit a goal to the coordinator`,
    `  ${chalk.cyan('/swarm')}                          Open the swarm panel when active, or show this guide`,
    `  ${chalk.cyan('/swarm view')}                     Open the interactive swarm panel`,
    `  ${chalk.cyan('/swarm hide')}                     Close the swarm panel without stopping workers`,
    `  ${chalk.cyan('/swarm status')}                   Show swarm roster, states, and board count`,
    `  ${chalk.cyan('/swarm board [limit]')}            Show recent shared message board posts (default ${DEFAULT_BOARD_LIMIT})`,
    `  ${chalk.cyan('/swarm post <message>')}           Post a message to the shared board as user`,
    `  ${chalk.cyan('/swarm models [--all]')}           List available models for swarm workers`,
    `  ${chalk.cyan('/swarm model <target> <model>')}   Switch model for a worker, group, all, or coordinator`,
    `  ${chalk.cyan('/swarm model <model>')}            Switch model for the coordinator`,
    `  ${chalk.cyan('/swarm kill <name>')}              Terminate a worker and remove its worktree`,
    `  ${chalk.cyan('/swarm title <title>')}            Set the swarm title`,
    `  ${chalk.cyan('/swarm shutdown')}                 Shut down the active swarm and clean up worktrees`,
  ].join('\n');
}

function stateColor(state: SwarmMemberState): (text: string) => string {
  switch (state) {
    case 'working':
      return chalk.yellow;
    case 'waiting':
      return chalk.green;
    case 'killed':
      return chalk.red;
    case 'stopped':
    default:
      return chalk.gray;
  }
}

function formatMemberRow(member: SwarmMemberSnapshot): string {
  const color = stateColor(member.state);
  const modelLabel = member.provider ? `${member.provider}/${member.model}` : member.model;
  const turnsLabel = `${member.turnsCompleted} ${member.turnsCompleted === 1 ? 'turn' : 'turns'}`;
  return `  ${color('●')} ${chalk.white(member.name)}  ${color(member.state)}  ${chalk.gray(modelLabel)}  ${chalk.gray(`workspace:${member.workspaceMode}`)}  ${chalk.gray(turnsLabel)}`;
}

function formatSwarmStatus(snapshot: SwarmSnapshot): string {
  const title = snapshot.title || snapshot.id || 'unnamed';
  const coordinatorModel = snapshot.coordinatorProvider
    ? `${snapshot.coordinatorProvider}/${snapshot.coordinatorModel}`
    : snapshot.coordinatorModel;
  const lines: string[] = [
    chalk.bold(`Swarm: ${title}`),
    `${chalk.gray('Coordinator:')} ${coordinatorModel}`,
    `${chalk.gray('Members:')} ${snapshot.members.length}  ${chalk.gray('Board posts:')} ${snapshot.board.length}`,
  ];

  if (snapshot.members.length === 0) {
    lines.push('', chalk.gray('  No workers spawned yet.'));
  } else {
    lines.push('', chalk.bold('Roster:'));
    for (const member of snapshot.members) {
      lines.push(formatMemberRow(member));
    }
  }

  return lines.join('\n');
}

function formatBoardPosts(posts: SwarmBoardPost[], total: number): string {
  if (total === 0) {
    return 'Swarm board is empty.';
  }
  const header =
    posts.length < total
      ? chalk.bold(`Swarm board (last ${posts.length} of ${total} posts):`)
      : chalk.bold(`Swarm board (${total} ${total === 1 ? 'post' : 'posts'}):`);

  const lines = [header, ''];
  for (const post of posts) {
    const kindTag = post.kind !== 'post' ? chalk.gray(` [${post.kind}]`) : '';
    lines.push(`  ${chalk.gray(`#${post.seq}`)} ${chalk.cyan(post.author)}${kindTag} ${chalk.gray(post.timestamp)}`);
    lines.push(`    ${post.body}`);
  }
  return lines.join('\n');
}

function formatModelsFallback(data: Record<string, unknown> | undefined): string | null {
  const models = data?.models;
  if (!Array.isArray(models) || models.length === 0) {
    return null;
  }
  const lines = [chalk.bold('Available swarm models:'), ''];
  for (const entry of models) {
    if (typeof entry === 'object' && entry !== null && 'model' in entry) {
      const choice = entry as SwarmModelChoice;
      const label = choice.provider ? `${choice.provider}/${choice.model}` : choice.model;
      const display = choice.displayName ? ` (${choice.displayName})` : '';
      lines.push(`  ${label}${display}`);
    }
  }
  return lines.join('\n');
}

function deriveTitle(goal: string): string {
  const normalized = goal.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_DERIVED_TITLE_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_DERIVED_TITLE_LENGTH - 1)}…`;
}

function parseBoardLimit(raw: string | undefined): number | null {
  if (raw === undefined) {
    return DEFAULT_BOARD_LIMIT;
  }
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

export async function handler(ctx: SwarmCommandContext, args: string[] = []): Promise<string | null> {
  if (!ctx.swarmManager) {
    return chalk.yellow('Swarm manager not available.');
  }

  const first = args[0]?.trim() ?? '';
  const subcommand = first.toLowerCase();
  const rest = args.slice(1);

  if (!first) {
    if (ctx.swarmManager.isActive()) {
      if (ctx.isNonInteractive || !ctx.onToggleSwarmView) {
        return formatSwarmStatus(ctx.swarmManager.getSnapshot());
      }
      ctx.onToggleSwarmView(true);
      return null;
    }
    return formatUsage();
  }

  if (subcommand === 'help') {
    return formatUsage();
  }

  switch (subcommand) {
    case 'view': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      if (ctx.isNonInteractive || !ctx.onToggleSwarmView) {
        return formatSwarmStatus(ctx.swarmManager.getSnapshot());
      }
      ctx.onToggleSwarmView(true);
      return null;
    }

    case 'hide': {
      ctx.onToggleSwarmView?.(false);
      return 'Swarm panel hidden. Workers remain active; use /swarm shutdown to stop them.';
    }

    case 'status': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      return formatSwarmStatus(ctx.swarmManager.getSnapshot());
    }

    case 'board': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      if (rest.length > 1) {
        return chalk.yellow('Usage: /swarm board [limit]');
      }
      const limit = parseBoardLimit(rest[0]?.trim());
      if (limit === null) {
        return chalk.yellow('Invalid limit. Usage: /swarm board [limit]');
      }
      const snapshot = ctx.swarmManager.getSnapshot();
      const recent = snapshot.board.slice(-limit);
      return formatBoardPosts(recent, snapshot.board.length);
    }

    case 'post': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      const message = rest.join(' ').trim();
      if (!message) {
        return chalk.yellow('Usage: /swarm post <message>');
      }
      const posted = await ctx.swarmManager.post('user', message, 'post');
      const mentionsSuffix =
        posted.mentions.length > 0
          ? ` (mentioned: ${posted.mentions.map((mention) => `@${mention}`).join(', ')})`
          : '';
      return chalk.green(`Posted #${posted.seq} to swarm board${mentionsSuffix}.`);
    }

    case 'models': {
      const showAll = rest.some((arg) => arg === '--all' || arg === '-a' || arg.toLowerCase() === 'all');
      const result = await ctx.swarmManager.executeAction({ action: 'models', all: showAll }, 'coordinator');
      if (!result.ok) {
        return chalk.yellow(result.summary);
      }
      return result.summary || formatModelsFallback(result.data) || 'No swarm models available.';
    }

    case 'model': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      if (rest.length === 0) {
        return chalk.yellow('Usage: /swarm model <target|all|coordinator> <model> or /swarm model <model>');
      }
      const target = rest.length === 1 ? 'coordinator' : rest[0]!.trim();
      const model = (rest.length === 1 ? rest[0]! : rest.slice(1).join(' ')).trim();
      if (!target || !model) {
        return chalk.yellow('Usage: /swarm model <target|all|coordinator> <model> or /swarm model <model>');
      }
      const result = await ctx.swarmManager.executeAction(
        { action: 'model', name: target, model },
        'coordinator',
      );
      return result.ok ? chalk.green(result.summary) : chalk.yellow(result.summary);
    }

    case 'kill': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      const name = rest[0]?.trim();
      if (!name || rest.length > 1) {
        return chalk.yellow('Usage: /swarm kill <name>');
      }
      const result = await ctx.swarmManager.executeAction({ action: 'kill', name }, 'coordinator');
      return result.ok ? chalk.green(result.summary) : chalk.yellow(result.summary);
    }

    case 'title': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      const title = rest.join(' ').trim();
      if (!title) {
        return chalk.yellow('Usage: /swarm title <title>');
      }
      const result = await ctx.swarmManager.executeAction({ action: 'title', title }, 'coordinator');
      return result.ok ? chalk.green(result.summary) : chalk.yellow(result.summary);
    }

    case 'shutdown':
    case 'stop': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm to shut down.');
      }
      const snapshot = ctx.swarmManager.getSnapshot();
      const label = snapshot.title || snapshot.id || 'active';
      await ctx.swarmManager.shutdown();
      ctx.syncSwarmTools?.(false);
      ctx.onToggleSwarmView?.(false);
      return chalk.green(`Swarm "${label}" shut down and worktrees cleaned up.`);
    }

    default: {
      const goal = args.join(' ').trim();
      const wasActive = ctx.swarmManager.isActive();
      if (!wasActive) {
        await ctx.swarmManager.start({ title: deriveTitle(goal) });
      }
      ctx.syncSwarmTools?.(true);
      await ctx.onStartSwarmGoal?.(goal);
      return wasActive
        ? chalk.green(`Submitted goal to active swarm: ${goal}`)
        : chalk.green(`Swarm started for goal: ${goal}`);
    }
  }
}
