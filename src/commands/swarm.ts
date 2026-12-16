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
  SwarmBudgetConfig,
  SwarmDiffResult,
  SwarmMemberSnapshot,
  SwarmMemberState,
  SwarmMergeResult,
  SwarmModelChoice,
  SwarmPlan,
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
    { name: 'diff', description: 'inspect per-worktree/Zit diff for one or all isolated workers' },
    { name: 'merge', description: 'land a worker worktree or Zit workspace into the main workspace' },
    { name: 'budget', description: 'show or set swarm token/USD budgets' },
    { name: 'plan', description: 'show the active swarm goal and work threads' },
    { name: 'shutdown', description: 'shut down the active swarm and clean up worktrees' },
  ],
};

export interface SwarmStartOptions {
  title?: string;
}

export interface SwarmMergeCommandOptions {
  testCommand?: string;
  killAfter?: boolean;
}

export interface SwarmManagerLike {
  isActive(): boolean;
  start(opts?: SwarmStartOptions): SwarmSnapshot | void | Promise<SwarmSnapshot | void>;
  shutdown(): Promise<void> | void;
  getSnapshot(): SwarmSnapshot;
  executeAction(input: SwarmActionInput, caller: string): Promise<SwarmActionResult> | SwarmActionResult;
  post(author: string, body: string, kind?: SwarmBoardPostKind): SwarmBoardPost | Promise<SwarmBoardPost>;
  diffWorker?(name?: string): Promise<SwarmDiffResult[]> | SwarmDiffResult[];
  mergeWorker?(name: string, options?: SwarmMergeCommandOptions): Promise<SwarmMergeResult> | SwarmMergeResult;
  setBudget?(budget: SwarmBudgetConfig | undefined): void | Promise<void>;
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
    `  ${chalk.cyan('/swarm diff [worker]')}            Inspect per-worktree/Zit diff for one or all isolated workers`,
    `  ${chalk.cyan('/swarm merge <worker> [--test <cmd>] [--keep]')}  Land a worker worktree or Zit workspace`,
    `  ${chalk.cyan('/swarm budget [maxTokens|off] [maxCostUsd]')}     Show or set swarm token/USD budgets`,
    `  ${chalk.cyan('/swarm plan')}                     Show the active swarm goal and work threads`,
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

function formatTokenCount(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`;
  }
  return String(Math.round(safe));
}

function formatUsd(costUsd: number): string {
  const safe = Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
  if (safe > 0 && safe < 0.01) {
    return `$${safe.toFixed(4)}`;
  }
  return `$${safe.toFixed(2)}`;
}

function formatBudgetLimits(budget: SwarmBudgetConfig | undefined): string | null {
  if (!budget) {
    return null;
  }
  const parts: string[] = [];
  if (budget.maxTokens !== undefined) {
    parts.push(`${formatTokenCount(budget.maxTokens)} tok`);
  }
  if (budget.maxCostUsd !== undefined) {
    parts.push(formatUsd(budget.maxCostUsd));
  }
  if (budget.perWorkerMaxTokens !== undefined) {
    parts.push(`${formatTokenCount(budget.perWorkerMaxTokens)} tok/worker`);
  }
  if (budget.perWorkerMaxCostUsd !== undefined) {
    parts.push(`${formatUsd(budget.perWorkerMaxCostUsd)}/worker`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatMemberRow(member: SwarmMemberSnapshot): string {
  const color = stateColor(member.state);
  const modelLabel = member.provider ? `${member.provider}/${member.model}` : member.model;
  const turnsLabel = `${member.turnsCompleted} ${member.turnsCompleted === 1 ? 'turn' : 'turns'}`;
  const costSuffix = member.costUsd > 0 ? `  ${chalk.gray(formatUsd(member.costUsd))}` : '';
  return `  ${color('●')} ${chalk.white(member.name)}  ${color(member.state)}  ${chalk.gray(modelLabel)}  ${chalk.gray(`workspace:${member.workspaceMode}`)}  ${chalk.gray(turnsLabel)}${costSuffix}`;
}

function formatSwarmStatus(snapshot: SwarmSnapshot): string {
  const title = snapshot.title || snapshot.id || 'unnamed';
  const coordinatorModel = snapshot.coordinatorProvider
    ? `${snapshot.coordinatorProvider}/${snapshot.coordinatorModel}`
    : snapshot.coordinatorModel;
  const tokensUsed = snapshot.totalTokensUsed ?? 0;
  const costUsd = snapshot.totalCostUsd ?? 0;
  const budgetSummary = formatBudgetLimits(snapshot.budget);
  const burnLine = `${chalk.gray('Burn:')} ${formatTokenCount(tokensUsed)} tok · ${formatUsd(costUsd)}${
    budgetSummary ? ` ${chalk.gray(`(limit: ${budgetSummary})`)}` : ''
  }`;
  const lines: string[] = [
    chalk.bold(`Swarm: ${title}`),
    `${chalk.gray('Coordinator:')} ${coordinatorModel}`,
    `${chalk.gray('Members:')} ${snapshot.members.length}  ${chalk.gray('Board posts:')} ${snapshot.board.length}`,
    burnLine,
  ];

  if (snapshot.budgetExceeded) {
    lines.push(chalk.red.bold('⚠ BUDGET EXCEEDED — swarm budget limit reached.'));
  }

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

function formatDiffResults(results: readonly SwarmDiffResult[]): string {
  if (results.length === 0) {
    return 'No isolated workers to diff.';
  }

  const sections: string[] = [];
  for (const entry of results) {
    const header = `${chalk.bold(entry.worker)} ${chalk.gray(`(${entry.workspaceMode} · ${entry.workspacePath})`)}`;
    if (!entry.hasChanges) {
      sections.push(`${header}\n  ${chalk.gray('No changes.')}`);
      continue;
    }
    const parts = [header];
    const stat = entry.stat.trim();
    const diff = entry.diff.trim();
    if (stat) {
      parts.push(stat);
    }
    if (diff) {
      parts.push(diff);
    }
    sections.push(parts.join('\n'));
  }

  return sections.join('\n\n');
}

function formatMergeResult(result: SwarmMergeResult): string {
  const lines: string[] = [
    result.ok ? chalk.green(result.summary) : chalk.yellow(result.summary),
  ];

  if (result.changeId) {
    lines.push(`${chalk.gray('Backend:')} ${result.backend} (${result.changeId})`);
  }

  if (result.conflicts && result.conflicts.length > 0) {
    lines.push(chalk.red('Conflicts:'));
    for (const file of result.conflicts) {
      lines.push(`  - ${file}`);
    }
  }

  if (result.testOutput?.trim()) {
    lines.push('', chalk.gray('Test output:'), result.testOutput.trim());
  }

  return lines.join('\n');
}

function formatBudgetStatus(snapshot: SwarmSnapshot): string {
  const tokensUsed = snapshot.totalTokensUsed ?? 0;
  const costUsd = snapshot.totalCostUsd ?? 0;
  const limits = formatBudgetLimits(snapshot.budget);
  const lines: string[] = [
    chalk.bold('Swarm Budget:'),
    `  ${chalk.gray('Burn:')} ${formatTokenCount(tokensUsed)} tok (${tokensUsed}) · ${formatUsd(costUsd)}`,
    `  ${chalk.gray('Limits:')} ${limits ?? 'none'}`,
  ];
  if (snapshot.budgetExceeded) {
    lines.push(`  ${chalk.red.bold('⚠ BUDGET EXCEEDED')}`);
  }
  return lines.join('\n');
}

function formatSwarmPlan(plan: SwarmPlan): string {
  const lines: string[] = [
    chalk.bold(plan.goal.title),
    plan.goal.line,
  ];
  const referencedTasks = new Set<string>();

  if (plan.threads.length === 0) {
    lines.push('', chalk.gray('No threads defined in plan.'));
  } else {
    lines.push('');
    for (const thread of plan.threads) {
      const goalSuffix = thread.goal ? ` — ${thread.goal}` : '';
      lines.push(`▸ ${chalk.cyan(thread.title)}${goalSuffix}`);
      if (thread.tasks.length === 0) {
        lines.push(chalk.gray('  (no assigned tasks)'));
        continue;
      }
      for (const taskKey of thread.tasks) {
        referencedTasks.add(taskKey);
        const description = plan.tasks[taskKey];
        lines.push(description ? `  • ${taskKey}: ${description}` : `  • ${taskKey}`);
      }
    }
  }

  const unreferencedTasks = Object.entries(plan.tasks).filter(([key]) => !referencedTasks.has(key));
  if (unreferencedTasks.length > 0) {
    lines.push('', chalk.bold('Tasks:'));
    for (const [key, description] of unreferencedTasks) {
      lines.push(`  • ${key}: ${description}`);
    }
  }

  return lines.join('\n');
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function parsePositiveUsd(raw: string): number | null {
  const cleaned = raw.startsWith('$') ? raw.slice(1) : raw;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

type MergeArgsParseResult =
  | { ok: true; worker: string; options: SwarmMergeCommandOptions }
  | { ok: false; error: string };

function parseMergeArgs(rest: readonly string[]): MergeArgsParseResult {
  const usage = 'Usage: /swarm merge <worker> [--test <cmd>] [--keep]';
  let worker: string | undefined;
  let testCommand: string | undefined;
  let keep = false;

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!.trim();
    if (!token) {
      continue;
    }
    if (token === '--keep') {
      keep = true;
      continue;
    }
    if (token === '--test') {
      const next = rest[i + 1]?.trim();
      if (!next || next.startsWith('--')) {
        return { ok: false, error: `Missing command for --test. ${usage}` };
      }
      testCommand = next;
      i += 1;
      continue;
    }
    if (token.startsWith('--test=')) {
      const value = token.slice('--test='.length).trim();
      if (!value) {
        return { ok: false, error: `Missing command for --test. ${usage}` };
      }
      testCommand = value;
      continue;
    }
    if (token.startsWith('-')) {
      return { ok: false, error: `Unknown option "${token}". ${usage}` };
    }
    if (worker !== undefined) {
      return { ok: false, error: usage };
    }
    worker = token;
  }

  if (!worker) {
    return { ok: false, error: usage };
  }

  const options: SwarmMergeCommandOptions = {};
  if (testCommand !== undefined) {
    options.testCommand = testCommand;
  }
  if (keep) {
    options.killAfter = false;
  }

  return { ok: true, worker, options };
}

type BudgetArgsParseResult =
  | { ok: true; mode: 'show' }
  | { ok: true; mode: 'clear' }
  | { ok: true; mode: 'set'; budget: SwarmBudgetConfig }
  | { ok: false; error: string };

function parseBudgetArgs(rest: readonly string[]): BudgetArgsParseResult {
  const usage = 'Usage: /swarm budget [maxTokens|off] [maxCostUsd] or /swarm budget --tokens <n> --usd <n>';
  const tokens = rest.map((arg) => arg.trim()).filter((arg) => arg.length > 0);

  if (tokens.length === 0) {
    return { ok: true, mode: 'show' };
  }

  if (tokens.length === 1) {
    const lower = tokens[0]!.toLowerCase();
    if (lower === 'off' || lower === 'clear') {
      return { ok: true, mode: 'clear' };
    }
  }

  const hasFlag = tokens.some((token) => token.startsWith('--'));
  if (hasFlag) {
    const budget: SwarmBudgetConfig = {};
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token === '--tokens' || token.startsWith('--tokens=')) {
        const raw = token === '--tokens' ? tokens[++i] : token.slice('--tokens='.length);
        const parsed = raw ? parsePositiveInt(raw) : null;
        if (parsed === null) {
          return { ok: false, error: `Invalid token budget "${raw ?? ''}". ${usage}` };
        }
        budget.maxTokens = parsed;
        continue;
      }
      if (token === '--usd' || token.startsWith('--usd=')) {
        const raw = token === '--usd' ? tokens[++i] : token.slice('--usd='.length);
        const parsed = raw ? parsePositiveUsd(raw) : null;
        if (parsed === null) {
          return { ok: false, error: `Invalid USD budget "${raw ?? ''}". ${usage}` };
        }
        budget.maxCostUsd = parsed;
        continue;
      }
      return { ok: false, error: `Unknown option "${token}". ${usage}` };
    }

    if (budget.maxTokens === undefined && budget.maxCostUsd === undefined) {
      return { ok: false, error: usage };
    }
    return { ok: true, mode: 'set', budget };
  }

  if (tokens.length > 2) {
    return { ok: false, error: usage };
  }

  const maxTokens = parsePositiveInt(tokens[0]!);
  if (maxTokens === null) {
    return { ok: false, error: `Invalid token budget "${tokens[0]}". ${usage}` };
  }

  const budget: SwarmBudgetConfig = { maxTokens };
  if (tokens.length === 2) {
    const maxCostUsd = parsePositiveUsd(tokens[1]!);
    if (maxCostUsd === null) {
      return { ok: false, error: `Invalid USD budget "${tokens[1]}". ${usage}` };
    }
    budget.maxCostUsd = maxCostUsd;
  }

  return { ok: true, mode: 'set', budget };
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

    case 'diff': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      if (!ctx.swarmManager.diffWorker) {
        return chalk.yellow('Swarm diff is not supported by this manager.');
      }
      if (rest.length > 1) {
        return chalk.yellow('Usage: /swarm diff [worker]');
      }
      const workerName = rest[0]?.trim() || undefined;
      try {
        const results = await ctx.swarmManager.diffWorker(workerName);
        return formatDiffResults(results);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return chalk.yellow(message);
      }
    }

    case 'merge': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      if (!ctx.swarmManager.mergeWorker) {
        return chalk.yellow('Swarm merge is not supported by this manager.');
      }
      const parsed = parseMergeArgs(rest);
      if (!parsed.ok) {
        return chalk.yellow(parsed.error);
      }
      const result = await ctx.swarmManager.mergeWorker(parsed.worker, parsed.options);
      return formatMergeResult(result);
    }

    case 'budget': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      const parsed = parseBudgetArgs(rest);
      if (!parsed.ok) {
        return chalk.yellow(parsed.error);
      }
      if (parsed.mode === 'show') {
        return formatBudgetStatus(ctx.swarmManager.getSnapshot());
      }
      if (!ctx.swarmManager.setBudget) {
        return chalk.yellow('Swarm budget updates are not supported by this manager.');
      }
      if (parsed.mode === 'clear') {
        await ctx.swarmManager.setBudget(undefined);
        return chalk.green('Swarm budget cleared.');
      }
      await ctx.swarmManager.setBudget(parsed.budget);
      const summary = formatBudgetLimits(parsed.budget) ?? 'updated';
      return chalk.green(`Swarm budget updated: ${summary}.`);
    }

    case 'plan': {
      if (!ctx.swarmManager.isActive()) {
        return chalk.yellow('No active swarm. Start one with /swarm <goal>.');
      }
      const snapshot = ctx.swarmManager.getSnapshot();
      if (!snapshot.plan) {
        return 'No swarm plan set yet. The coordinator can publish one with the swarm plan action.';
      }
      return formatSwarmPlan(snapshot.plan);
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
