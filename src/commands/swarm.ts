/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import chalk from 'chalk';
import type { SlashCommand } from '../core/slashCommandTypes.js';
import type {
  SwarmActionInput, SwarmActionResult, SwarmBoardPost, SwarmBoardPostKind, SwarmBudgetConfig,
  SwarmDiffResult, SwarmMemberSnapshot, SwarmMemberState, SwarmMergeResult, SwarmModelChoice,
  SwarmPlan, SwarmSnapshot,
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

export interface SwarmStartOptions { title?: string; }
export interface SwarmMergeCommandOptions { testCommand?: string; killAfter?: boolean; }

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
  onToggleSwarmView?: (visible: boolean, initialTab?: 'roster' | 'board' | 'plan') => void;
  onStartSwarmGoal?: (goal: string) => Promise<void> | void;
  syncSwarmTools?: (active: boolean) => void;
  isNonInteractive?: boolean;
}

const DEFAULT_BOARD_LIMIT = 15;
const MAX_DERIVED_TITLE_LENGTH = 48;
const NO_ACTIVE_SWARM = chalk.yellow('No active swarm. Start one with /swarm <goal>.');
const ACTIVE_SUBCOMMANDS = new Set([
  'view', 'status', 'board', 'post', 'model', 'kill', 'title', 'diff', 'merge', 'budget', 'plan',
]);

const STATE_COLORS: Record<SwarmMemberState, (text: string) => string> = {
  working: chalk.yellow,
  waiting: chalk.green,
  killed: chalk.red,
  stopped: chalk.gray,
};

const SUBCOMMAND_ARGS: Record<string, string> = {
  board: ' [limit]',
  post: ' <message>',
  models: ' [--all]',
  model: ' [target] <model>',
  kill: ' <name>',
  title: ' <title>',
  diff: ' [worker]',
  merge: ' <worker> [--test <cmd>] [--keep]',
  budget: ' [maxTokens|off] [maxCostUsd]',
};

const formatUsage = (): string => {
  const rows: [string, string][] = [
    ['/swarm <goal>', 'Start a swarm and submit a goal to the coordinator'],
    ['/swarm', 'Open the swarm panel when active, or show this guide'],
    ...(metadata.subcommands ?? []).map(({ name, description }): [string, string] => [
      `/swarm ${name}${SUBCOMMAND_ARGS[name] ?? ''}`,
      description,
    ]),
  ];
  return [
    chalk.bold('Swarm Commands:'),
    '',
    ...rows.map(([cmd, desc]) => `  ${chalk.cyan(cmd.padEnd(46))}  ${desc}`),
  ].join('\n');
};

const formatTokenCount = (tokens: number): string => {
  const safe = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`;
  return String(Math.round(safe));
};

const formatUsd = (costUsd: number): string => {
  const safe = Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
  return `$${safe.toFixed(safe > 0 && safe < 0.01 ? 4 : 2)}`;
};

function formatBudgetLimits(budget: SwarmBudgetConfig | undefined): string | null {
  if (!budget) return null;
  const parts = [
    budget.maxTokens !== undefined && `${formatTokenCount(budget.maxTokens)} tok`,
    budget.maxCostUsd !== undefined && formatUsd(budget.maxCostUsd),
    budget.perWorkerMaxTokens !== undefined && `${formatTokenCount(budget.perWorkerMaxTokens)} tok/worker`,
    budget.perWorkerMaxCostUsd !== undefined && `${formatUsd(budget.perWorkerMaxCostUsd)}/worker`,
  ].filter(Boolean) as string[];
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatMemberRow(member: SwarmMemberSnapshot): string {
  const color = STATE_COLORS[member.state] ?? chalk.gray;
  const model = member.provider ? `${member.provider}/${member.model}` : member.model;
  const turns = `${member.turnsCompleted} ${member.turnsCompleted === 1 ? 'turn' : 'turns'}`;
  const cost = member.costUsd > 0 ? `  ${chalk.gray(formatUsd(member.costUsd))}` : '';
  return `  ${color('●')} ${chalk.white(member.name)}  ${color(member.state)}  ${chalk.gray(model)}  ${chalk.gray(`workspace:${member.workspaceMode}`)}  ${chalk.gray(turns)}${cost}`;
}

function formatSwarmStatus(snapshot: SwarmSnapshot): string {
  const coordinator = snapshot.coordinatorProvider
    ? `${snapshot.coordinatorProvider}/${snapshot.coordinatorModel}`
    : snapshot.coordinatorModel;
  const limits = formatBudgetLimits(snapshot.budget);
  const lines = [
    chalk.bold(`Swarm: ${snapshot.title || snapshot.id || 'unnamed'}`),
    `${chalk.gray('Coordinator:')} ${coordinator}`,
    `${chalk.gray('Members:')} ${snapshot.members.length}  ${chalk.gray('Board posts:')} ${snapshot.board.length}`,
    `${chalk.gray('Burn:')} ${formatTokenCount(snapshot.totalTokensUsed ?? 0)} tok · ${formatUsd(snapshot.totalCostUsd ?? 0)}${limits ? ` ${chalk.gray(`(limit: ${limits})`)}` : ''}`,
    ...(snapshot.budgetExceeded ? [chalk.red.bold('⚠ BUDGET EXCEEDED — swarm budget limit reached.')] : []),
    '',
    ...(snapshot.members.length === 0
      ? [chalk.gray('  No workers spawned yet.')]
      : [chalk.bold('Roster:'), ...snapshot.members.map(formatMemberRow)]),
  ];
  return lines.join('\n');
}

function formatDiffResults(results: readonly SwarmDiffResult[]): string {
  if (results.length === 0) return 'No isolated workers to diff.';
  return results.map((entry) => {
    const header = `${chalk.bold(entry.worker)} ${chalk.gray(`(${entry.workspaceMode} · ${entry.workspacePath})`)}`;
    if (!entry.hasChanges) return `${header}\n  ${chalk.gray('No changes.')}`;
    return [header, entry.stat.trim(), entry.diff.trim()].filter(Boolean).join('\n');
  }).join('\n\n');
}

function formatMergeResult(result: SwarmMergeResult): string {
  return [
    (result.ok ? chalk.green : chalk.yellow)(result.summary),
    ...(result.changeId ? [`${chalk.gray('Backend:')} ${result.backend} (${result.changeId})`] : []),
    ...(result.conflicts?.length ? [chalk.red('Conflicts:'), ...result.conflicts.map((f) => `  - ${f}`)] : []),
    ...(result.testOutput?.trim() ? ['', chalk.gray('Test output:'), result.testOutput.trim()] : []),
  ].join('\n');
}

function formatBudgetStatus(snapshot: SwarmSnapshot): string {
  const tokensUsed = snapshot.totalTokensUsed ?? 0;
  return [
    chalk.bold('Swarm Budget:'),
    `  ${chalk.gray('Burn:')} ${formatTokenCount(tokensUsed)} tok (${tokensUsed}) · ${formatUsd(snapshot.totalCostUsd ?? 0)}`,
    `  ${chalk.gray('Limits:')} ${formatBudgetLimits(snapshot.budget) ?? 'none'}`,
    ...(snapshot.budgetExceeded ? [`  ${chalk.red.bold('⚠ BUDGET EXCEEDED')}`] : []),
  ].join('\n');
}

function formatSwarmPlan(plan: SwarmPlan): string {
  const referenced = new Set<string>();
  const threadLines = plan.threads.length === 0
    ? [chalk.gray('No threads defined in plan.')]
    : plan.threads.flatMap((t) => [
        `▸ ${chalk.cyan(t.title)}${t.goal ? ` — ${t.goal}` : ''}`,
        ...(t.tasks.length === 0
          ? [chalk.gray('  (no assigned tasks)')]
          : t.tasks.map((key) => {
              referenced.add(key);
              return plan.tasks[key] ? `  • ${key}: ${plan.tasks[key]}` : `  • ${key}`;
            })),
      ]);
  const unreferenced = Object.entries(plan.tasks).filter(([key]) => !referenced.has(key));
  return [
    chalk.bold(plan.goal.title),
    plan.goal.line,
    '',
    ...threadLines,
    ...(unreferenced.length > 0 ? ['', chalk.bold('Tasks:'), ...unreferenced.map(([k, d]) => `  • ${k}: ${d}`)] : []),
  ].join('\n');
}

function formatBoardPosts(posts: SwarmBoardPost[], total: number): string {
  if (total === 0) return 'Swarm board is empty.';
  const header = posts.length < total
    ? `Swarm board (last ${posts.length} of ${total} posts):`
    : `Swarm board (${total} ${total === 1 ? 'post' : 'posts'}):`;
  return [
    chalk.bold(header),
    '',
    ...posts.flatMap((p) => [
      `  ${chalk.gray(`#${p.seq}`)} ${chalk.cyan(p.author)}${p.kind !== 'post' ? chalk.gray(` [${p.kind}]`) : ''} ${chalk.gray(p.timestamp)}`,
      `    ${p.body}`,
    ]),
  ].join('\n');
}

function formatModelsFallback(data: Record<string, unknown> | undefined): string | null {
  const models = data?.models;
  if (!Array.isArray(models) || models.length === 0) return null;
  const rows = models.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || !('model' in entry)) return [];
    const choice = entry as SwarmModelChoice;
    return [`  ${choice.provider ? `${choice.provider}/${choice.model}` : choice.model}${choice.displayName ? ` (${choice.displayName})` : ''}`];
  });
  return [chalk.bold('Available swarm models:'), '', ...rows].join('\n');
}

const parsePositiveInt = (raw: string): number | null => {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const parsePositiveUsd = (raw: string): number | null => {
  const cleaned = raw.startsWith('$') ? raw.slice(1) : raw;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function readFlagValue(tokens: readonly string[], index: number, flag: string): { value: string | undefined; nextIndex: number } | null {
  const token = tokens[index]!;
  if (token === flag) return { value: tokens[index + 1], nextIndex: index + 1 };
  if (token.startsWith(`${flag}=`)) return { value: token.slice(flag.length + 1), nextIndex: index };
  return null;
}

type MergeArgsResult = { ok: true; worker: string; options: SwarmMergeCommandOptions } | { ok: false; error: string };

function parseMergeArgs(rest: readonly string[]): MergeArgsResult {
  const usage = 'Usage: /swarm merge <worker> [--test <cmd>] [--keep]';
  const tokens = rest.map((t) => t.trim()).filter(Boolean);
  let worker: string | undefined;
  const options: SwarmMergeCommandOptions = {};

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === '--keep') { options.killAfter = false; continue; }
    const testFlag = readFlagValue(tokens, i, '--test');
    if (testFlag) {
      const value = testFlag.value?.trim();
      if (!value || (token === '--test' && value.startsWith('--'))) {
        return { ok: false, error: `Missing command for --test. ${usage}` };
      }
      options.testCommand = value;
      i = testFlag.nextIndex;
      continue;
    }
    if (token.startsWith('-')) return { ok: false, error: `Unknown option "${token}". ${usage}` };
    if (worker !== undefined) return { ok: false, error: usage };
    worker = token;
  }
  return worker ? { ok: true, worker, options } : { ok: false, error: usage };
}

type BudgetArgsResult =
  | { ok: true; mode: 'show' }
  | { ok: true; mode: 'clear' }
  | { ok: true; mode: 'set'; budget: SwarmBudgetConfig }
  | { ok: false; error: string };

function parseBudgetArgs(rest: readonly string[]): BudgetArgsResult {
  const usage = 'Usage: /swarm budget [maxTokens|off] [maxCostUsd] or /swarm budget --tokens <n> --usd <n>';
  const tokens = rest.map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return { ok: true, mode: 'show' };
  if (tokens.length === 1 && ['off', 'clear'].includes(tokens[0]!.toLowerCase())) return { ok: true, mode: 'clear' };

  if (tokens.some((t) => t.startsWith('--'))) {
    const budget: SwarmBudgetConfig = {};
    for (let i = 0; i < tokens.length; i += 1) {
      const tokFlag = readFlagValue(tokens, i, '--tokens');
      if (tokFlag) {
        const parsed = tokFlag.value ? parsePositiveInt(tokFlag.value) : null;
        if (parsed === null) return { ok: false, error: `Invalid token budget "${tokFlag.value ?? ''}". ${usage}` };
        budget.maxTokens = parsed;
        i = tokFlag.nextIndex;
        continue;
      }
      const usdFlag = readFlagValue(tokens, i, '--usd');
      if (usdFlag) {
        const parsed = usdFlag.value ? parsePositiveUsd(usdFlag.value) : null;
        if (parsed === null) return { ok: false, error: `Invalid USD budget "${usdFlag.value ?? ''}". ${usage}` };
        budget.maxCostUsd = parsed;
        i = usdFlag.nextIndex;
        continue;
      }
      return { ok: false, error: `Unknown option "${tokens[i]}". ${usage}` };
    }
    return budget.maxTokens !== undefined || budget.maxCostUsd !== undefined
      ? { ok: true, mode: 'set', budget }
      : { ok: false, error: usage };
  }

  if (tokens.length > 2) return { ok: false, error: usage };
  const maxTokens = parsePositiveInt(tokens[0]!);
  if (maxTokens === null) return { ok: false, error: `Invalid token budget "${tokens[0]}". ${usage}` };
  const budget: SwarmBudgetConfig = { maxTokens };
  if (tokens.length === 2) {
    const maxCostUsd = parsePositiveUsd(tokens[1]!);
    if (maxCostUsd === null) return { ok: false, error: `Invalid USD budget "${tokens[1]}". ${usage}` };
    budget.maxCostUsd = maxCostUsd;
  }
  return { ok: true, mode: 'set', budget };
}

const deriveTitle = (goal: string): string => {
  const normalized = goal.replace(/\s+/g, ' ').trim();
  return normalized.length <= MAX_DERIVED_TITLE_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_DERIVED_TITLE_LENGTH - 1)}…`;
};

function openPanelOrStatus(ctx: SwarmCommandContext, manager: SwarmManagerLike): string | null {
  if (ctx.isNonInteractive || !ctx.onToggleSwarmView) return formatSwarmStatus(manager.getSnapshot());
  ctx.onToggleSwarmView(true);
  return null;
}

async function runCoordinatorAction(manager: SwarmManagerLike, input: SwarmActionInput): Promise<string> {
  const result = await manager.executeAction(input, 'coordinator');
  return (result.ok ? chalk.green : chalk.yellow)(result.summary);
}

export async function handler(ctx: SwarmCommandContext, args: string[] = []): Promise<string | null> {
  const manager = ctx.swarmManager;
  if (!manager) return chalk.yellow('Swarm manager not available.');

  const first = args[0]?.trim() ?? '';
  const subcommand = first.toLowerCase();
  const rest = args.slice(1);

  if (!first) return manager.isActive() ? openPanelOrStatus(ctx, manager) : formatUsage();
  if (subcommand === 'help') return formatUsage();
  if (ACTIVE_SUBCOMMANDS.has(subcommand) && !manager.isActive()) return NO_ACTIVE_SWARM;

  switch (subcommand) {
    case 'view':
      return openPanelOrStatus(ctx, manager);
    case 'hide':
      ctx.onToggleSwarmView?.(false);
      return 'Swarm panel hidden. Workers remain active; use /swarm shutdown to stop them.';
    case 'status':
      return formatSwarmStatus(manager.getSnapshot());
    case 'board': {
      if (rest.length === 0 && !ctx.isNonInteractive && ctx.onToggleSwarmView) {
        ctx.onToggleSwarmView(true, 'board');
        return null;
      }
      if (rest.length > 1) return chalk.yellow('Usage: /swarm board [limit]');
      const limit = rest[0] === undefined ? DEFAULT_BOARD_LIMIT : parsePositiveInt(rest[0].trim());
      if (limit === null) return chalk.yellow('Invalid limit. Usage: /swarm board [limit]');
      const { board } = manager.getSnapshot();
      return formatBoardPosts(board.slice(-limit), board.length);
    }
    case 'post': {
      const message = rest.join(' ').trim();
      if (!message) return chalk.yellow('Usage: /swarm post <message>');
      const posted = await manager.post('user', message, 'post');
      const mentions = posted.mentions.length > 0 ? ` (mentioned: ${posted.mentions.map((m) => `@${m}`).join(', ')})` : '';
      return chalk.green(`Posted #${posted.seq} to swarm board${mentions}.`);
    }
    case 'models': {
      const showAll = rest.some((arg) => arg === '--all' || arg === '-a' || arg.toLowerCase() === 'all');
      const result = await manager.executeAction({ action: 'models', all: showAll }, 'coordinator');
      if (!result.ok) return chalk.yellow(result.summary);
      return result.summary || formatModelsFallback(result.data) || 'No swarm models available.';
    }
    case 'model': {
      const usage = 'Usage: /swarm model <target|all|coordinator> <model> or /swarm model <model>';
      const target = rest.length === 1 ? 'coordinator' : rest[0]?.trim() ?? '';
      const model = (rest.length === 1 ? rest[0]! : rest.slice(1).join(' ')).trim();
      if (rest.length === 0 || !target || !model) return chalk.yellow(usage);
      return runCoordinatorAction(manager, { action: 'model', name: target, model });
    }
    case 'kill': {
      const name = rest[0]?.trim();
      if (!name || rest.length > 1) return chalk.yellow('Usage: /swarm kill <name>');
      return runCoordinatorAction(manager, { action: 'kill', name });
    }
    case 'title': {
      const title = rest.join(' ').trim();
      if (!title) return chalk.yellow('Usage: /swarm title <title>');
      return runCoordinatorAction(manager, { action: 'title', title });
    }
    case 'diff': {
      if (!manager.diffWorker) return chalk.yellow('Swarm diff is not supported by this manager.');
      if (rest.length > 1) return chalk.yellow('Usage: /swarm diff [worker]');
      try {
        return formatDiffResults(await manager.diffWorker(rest[0]?.trim() || undefined));
      } catch (err) {
        return chalk.yellow(err instanceof Error ? err.message : String(err));
      }
    }
    case 'merge': {
      if (!manager.mergeWorker) return chalk.yellow('Swarm merge is not supported by this manager.');
      const parsed = parseMergeArgs(rest);
      if (!parsed.ok) return chalk.yellow(parsed.error);
      return formatMergeResult(await manager.mergeWorker(parsed.worker, parsed.options));
    }
    case 'budget': {
      const parsed = parseBudgetArgs(rest);
      if (!parsed.ok) return chalk.yellow(parsed.error);
      if (parsed.mode === 'show') return formatBudgetStatus(manager.getSnapshot());
      if (!manager.setBudget) return chalk.yellow('Swarm budget updates are not supported by this manager.');
      if (parsed.mode === 'clear') {
        await manager.setBudget(undefined);
        return chalk.green('Swarm budget cleared.');
      }
      await manager.setBudget(parsed.budget);
      return chalk.green(`Swarm budget updated: ${formatBudgetLimits(parsed.budget) ?? 'updated'}.`);
    }
    case 'plan': {
      const { plan } = manager.getSnapshot();
      return plan ? formatSwarmPlan(plan) : 'No swarm plan set yet. The coordinator can publish one with the swarm plan action.';
    }
    case 'shutdown':
    case 'stop': {
      if (!manager.isActive()) return chalk.yellow('No active swarm to shut down.');
      const snapshot = manager.getSnapshot();
      await manager.shutdown();
      ctx.syncSwarmTools?.(false);
      ctx.onToggleSwarmView?.(false);
      return chalk.green(`Swarm "${snapshot.title || snapshot.id || 'active'}" shut down and worktrees cleaned up.`);
    }
    default: {
      const goal = args.join(' ').trim();
      const wasActive = manager.isActive();
      if (!wasActive) await manager.start({ title: deriveTitle(goal) });
      ctx.syncSwarmTools?.(true);
      await ctx.onStartSwarmGoal?.(goal);
      return chalk.green(wasActive ? `Submitted goal to active swarm: ${goal}` : `Swarm started for goal: ${goal}`);
    }
  }
}
