/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomUUID } from 'node:crypto';
import { AgentRegistry, type AgentDefinition } from '../agents/AgentRegistry.js';
import { SubAgent, type RunScopedTool, type SubAgentProgress } from '../agents/SubAgent.js';
import type { ActionExecutor } from '../actionExecutor.js';
import type { RunBudgetGate } from '../agent/RunBudget.js';
import type { ToolAuthorizationOptions, ToolManagerOptions } from '../toolManager.js';
import { createTeamMemberProvider } from '../teams/TeamModelPolicy.js';
import type {
  ClientContext,
  LLMMessage,
  LoadedConfig,
  ProviderName,
  ToolActionOutcome,
} from '../../types.js';
import { buildZitSessionInstructions } from '../../utils/sessionZit.js';
import { SWARM_POST_TOOL_DEFINITION, SWARM_TOOL_DEFINITION } from './swarmTool.js';
import type {
  SwarmActionInput,
  SwarmActionName,
  SwarmActionResult,
  SwarmBoardPost,
  SwarmPlan,
  SwarmPlanThread,
  SwarmWorkerEvent,
  SwarmWorkerEventKind,
  SwarmWorkerRecord,
  SwarmWorkspaceMode,
} from './types.js';

const MAX_WORKER_HISTORY_MESSAGES = 200;
const MAX_HISTORY_PROMPT_MESSAGES = 40;
const MAX_HISTORY_ENTRY_CHARS = 1_500;
const EDIT_TOOL_PATTERN = /^(write|edit|patch|delete|rename|replace|multi_edit|apply_patch)/i;

const VALID_SWARM_ACTIONS = new Set<SwarmActionName>([
  'status',
  'models',
  'add',
  'model',
  'kill',
  'title',
  'plan',
  'shutdown',
]);

const VALID_WORKSPACE_MODES = new Set<SwarmWorkspaceMode>([
  'inherit',
  'share',
  'branch',
  'zit',
]);

export interface SwarmWorkerTurnInput {
  worker: Readonly<SwarmWorkerRecord>;
  mentions: readonly SwarmBoardPost[];
  recentBoard: readonly SwarmBoardPost[];
  swarmTitle: string;
  signal: AbortSignal;
  executeSwarmAction: (input: SwarmActionInput, caller: string) => Promise<SwarmActionResult>;
  postToBoard: (author: string, body: string) => SwarmBoardPost;
  onProgress?: (activity: string) => void;
  onWorkerEvent?: (event: SwarmWorkerEvent) => void;
}

export interface SwarmWorkerTurnResult {
  response: string;
  history: LLMMessage[];
  tokensUsed: number;
  postedToBoard: boolean;
}

export type SwarmWorkerExecutor = (input: SwarmWorkerTurnInput) => Promise<SwarmWorkerTurnResult>;

export interface DefaultSwarmWorkerExecutorDeps {
  config: LoadedConfig;
  actionExecutor: ActionExecutor;
  createActionExecutor?: (workspacePath: string) => ActionExecutor;
  clientContext?: ClientContext;
  maxDepth?: number;
  maxIterations?: number;
  authorization?: ToolAuthorizationOptions;
  confirmApproval?: ToolManagerOptions['confirmApproval'];
  runBudget?: RunBudgetGate;
}

function getBaseWorkerDefinition(): AgentDefinition {
  const implementer = AgentRegistry.getInstance().getAgent('implementer');
  if (implementer) {
    return implementer;
  }
  return {
    name: 'swarm-worker',
    description: 'General-purpose autonomous swarm worker',
    systemPrompt:
      'You are an autonomous software engineering worker operating inside a coordinated multi-agent swarm.',
    tools: ['*'],
    path: 'builtin://swarm-worker',
    source: 'builtin',
  };
}

function serializeHistoryForPrompt(history: readonly LLMMessage[]): string {
  const relevant = history
    .filter((msg) => msg.role === 'user' || msg.role === 'assistant')
    .slice(-MAX_HISTORY_PROMPT_MESSAGES);
  if (relevant.length === 0) {
    return '';
  }

  const lines = relevant.map((msg) => {
    const label = msg.role === 'user' ? 'INPUT' : 'ASSISTANT';
    const rawContent = typeof msg.content === 'string'
      ? msg.content
      : JSON.stringify(msg.content);
    const clipped = rawContent.length > MAX_HISTORY_ENTRY_CHARS
      ? `${rawContent.slice(0, MAX_HISTORY_ENTRY_CHARS)}... [truncated]`
      : rawContent;
    return `[${label}]\n${clipped}`;
  });

  return [
    '## Prior Conversation History',
    'Continue seamlessly from your previous turns in this swarm:',
    '',
    lines.join('\n\n'),
  ].join('\n');
}

export function buildSwarmWorkerSystemPrompt(
  basePrompt: string,
  input: Pick<SwarmWorkerTurnInput, 'worker' | 'swarmTitle'>,
): string {
  const { worker, swarmTitle } = input;
  const ownerMention = worker.addedBy === 'coordinator'
    ? '@coordinator'
    : `@${worker.addedBy} (or @coordinator)`;

  const sections = [
    basePrompt,
    [
      '## Swarm Worker Identity & Protocol',
      `- Swarm: ${swarmTitle}`,
      `- Roster name: @${worker.name}`,
      `- Added by (owner): ${worker.addedBy}`,
      `- Model: ${worker.provider}/${worker.model}`,
      `- Workspace mode: ${worker.workspaceMode}`,
      `- Workspace path: ${worker.workspacePath}`,
      '',
      '### Communication Rules',
      `- Communicate on the shared message board using \`swarm_post({ message: "..." })\`.`,
      `- Report findings, progress, blockers, or final results by mentioning ${ownerMention}.`,
      '- You may mention other workers with `@<name>` to collaborate directly.',
      '- If you need dedicated sub-workers for parallel tasks, call `swarm({ action: "add", name: "...", brief: "..." })`. You may manage (`model`, `kill`) only yourself or helpers you added.',
      '- Keep board posts concise, factual, and grounded in verified tool output.',
    ].join('\n'),
    worker.zitInfo ? buildZitSessionInstructions(worker.zitInfo) : '',
    serializeHistoryForPrompt(worker.conversationHistory),
  ].filter(Boolean);

  return sections.join('\n\n');
}

function formatMentionsTask(input: SwarmWorkerTurnInput): string {
  const mentionLines = input.mentions.map(
    (post) => `[#${post.seq}] ${post.author} (${post.kind}): ${post.body}`,
  );
  const recentContext = input.recentBoard
    .filter((post) => !input.mentions.some((m) => m.id === post.id))
    .slice(-10)
    .map((post) => `[#${post.seq}] ${post.author}: ${post.body}`);

  const parts: string[] = [];
  if (recentContext.length > 0) {
    parts.push('## Recent Board Context', recentContext.join('\n'), '');
  }
  parts.push(
    '## New Mentions Addressing You',
    mentionLines.join('\n'),
    '',
    `Complete the requested work in ${input.worker.workspacePath} and post your result to the board using \`swarm_post\`.`,
  );
  return parts.join('\n');
}

function parseSwarmPlan(raw: unknown): SwarmPlan | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const goalRaw = obj.goal;
  if (!goalRaw || typeof goalRaw !== 'object') {
    return undefined;
  }
  const goalObj = goalRaw as Record<string, unknown>;
  if (typeof goalObj.title !== 'string' || typeof goalObj.line !== 'string') {
    return undefined;
  }
  const tasksRaw = obj.tasks;
  if (!tasksRaw || typeof tasksRaw !== 'object' || Array.isArray(tasksRaw)) {
    return undefined;
  }
  const tasks: Record<string, string> = {};
  for (const [key, value] of Object.entries(tasksRaw as Record<string, unknown>)) {
    if (typeof value === 'string') {
      tasks[key] = value;
    }
  }
  if (!Array.isArray(obj.threads)) {
    return undefined;
  }
  const threads: SwarmPlanThread[] = [];
  for (const item of obj.threads) {
    if (!item || typeof item !== 'object') {
      return undefined;
    }
    const threadObj = item as Record<string, unknown>;
    if (
      typeof threadObj.id !== 'string'
      || typeof threadObj.title !== 'string'
      || typeof threadObj.goal !== 'string'
      || !Array.isArray(threadObj.tasks)
      || !threadObj.tasks.every((t) => typeof t === 'string')
    ) {
      return undefined;
    }
    threads.push({
      id: threadObj.id,
      title: threadObj.title,
      goal: threadObj.goal,
      tasks: [...(threadObj.tasks as string[])],
    });
  }
  return {
    goal: { title: goalObj.title, line: goalObj.line },
    tasks,
    threads,
  };
}

function parseSwarmActionArgs(args: Record<string, unknown>): SwarmActionInput | string {
  const rawAction = args.action;
  if (typeof rawAction !== 'string' || !VALID_SWARM_ACTIONS.has(rawAction as SwarmActionName)) {
    return 'swarm requires a valid action: status, models, add, model, kill, title, or plan.';
  }

  const parsed: SwarmActionInput = {
    action: rawAction as SwarmActionName,
  };
  if (typeof args.name === 'string') parsed.name = args.name;
  if (typeof args.brief === 'string') parsed.brief = args.brief;
  if (typeof args.model === 'string') parsed.model = args.model;
  if (typeof args.n === 'number' && Number.isFinite(args.n)) parsed.n = args.n;
  if (Array.isArray(args.tasks) && args.tasks.every((item) => typeof item === 'string')) {
    parsed.tasks = args.tasks as string[];
  }
  if (typeof args.fork === 'string') parsed.fork = args.fork;
  if (typeof args.workspace === 'string' && VALID_WORKSPACE_MODES.has(args.workspace as SwarmWorkspaceMode)) {
    parsed.workspace = args.workspace as SwarmWorkspaceMode;
  }
  if (typeof args.all === 'boolean') parsed.all = args.all;
  if (typeof args.title === 'string') parsed.title = args.title;
  if (args.plan !== undefined) {
    const plan = parseSwarmPlan(args.plan);
    if (plan) {
      parsed.plan = plan;
    }
  }
  return parsed;
}

function formatProgressActivity(progress: SubAgentProgress): string {
  if (progress.status === 'tool' && progress.tool) {
    return `running ${progress.tool}`;
  }
  if (progress.status === 'assistant' && progress.text) {
    return progress.text.slice(0, 80);
  }
  return progress.status;
}

export function mapSubAgentProgressToWorkerEvent(progress: SubAgentProgress): SwarmWorkerEvent {
  let kind: SwarmWorkerEventKind = 'status';
  let text: string = progress.status;

  if (progress.status === 'tool') {
    const toolName = progress.tool ?? 'tool';
    kind = EDIT_TOOL_PATTERN.test(toolName) ? 'edit' : 'tool';
    text = `running ${toolName}`;
  } else if (progress.status === 'thinking') {
    kind = 'thinking';
    text = progress.text?.trim().slice(0, 120) || 'thinking';
  } else if (progress.status === 'assistant') {
    kind = 'status';
    text = progress.text?.trim().slice(0, 120) || 'responding';
  } else if (progress.status === 'instruction') {
    kind = 'status';
    text = progress.text?.trim().slice(0, 120) || 'received instruction';
  }

  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    kind,
    text,
  };
}

export function createDefaultSwarmWorkerExecutor(
  deps: DefaultSwarmWorkerExecutorDeps,
): SwarmWorkerExecutor {
  return async (input: SwarmWorkerTurnInput): Promise<SwarmWorkerTurnResult> => {
    const { worker, signal, executeSwarmAction, postToBoard, onProgress, onWorkerEvent } = input;
    signal.throwIfAborted();

    let postedToBoard = false;

    const runTools: RunScopedTool[] = [
      {
        definition: SWARM_TOOL_DEFINITION,
        handle: async (args: Record<string, unknown>): Promise<ToolActionOutcome> => {
          const parsed = parseSwarmActionArgs(args);
          if (typeof parsed === 'string') {
            return { success: false, kind: 'validation', error: parsed };
          }
          const result = await executeSwarmAction(parsed, worker.name);
          if (!result.ok) {
            return { success: false, kind: 'validation', error: result.summary };
          }
          return { success: true, output: result.summary };
        },
      },
      {
        definition: SWARM_POST_TOOL_DEFINITION,
        handle: async (args: Record<string, unknown>): Promise<ToolActionOutcome> => {
          const message = typeof args.message === 'string' ? args.message.trim() : '';
          if (!message) {
            return { success: false, kind: 'validation', error: 'swarm_post requires a non-empty message.' };
          }
          const post = postToBoard(worker.name, message);
          postedToBoard = true;
          return {
            success: true,
            output: `Posted [#${post.seq}] to swarm board.`,
          };
        },
      },
    ];

    const baseDef = getBaseWorkerDefinition();
    const workerDefinition: AgentDefinition = {
      ...baseDef,
      name: worker.name,
      systemPrompt: buildSwarmWorkerSystemPrompt(baseDef.systemPrompt, input),
    };

    const provider = createTeamMemberProvider(deps.config, {
      provider: worker.provider as ProviderName,
      model: worker.model,
      source: 'member-override',
    });

    const executor = deps.createActionExecutor
      ? deps.createActionExecutor(worker.workspacePath)
      : deps.actionExecutor;

    const subAgent = new SubAgent(workerDefinition, provider, executor, {
      workspaceRoot: worker.workspacePath,
      clientContext: deps.clientContext ?? 'cli',
      depth: 1,
      maxDepth: deps.maxDepth ?? 3,
      featureConfig: deps.config,
      authorization: deps.authorization,
      confirmApproval: deps.confirmApproval,
      runBudget: deps.runBudget,
      model: worker.model,
      runTools,
      onProgress: (progress) => {
        onProgress?.(formatProgressActivity(progress));
        onWorkerEvent?.(mapSubAgentProgressToWorkerEvent(progress));
      },
    });

    const taskPrompt = formatMentionsTask(input);
    const response = await subAgent.run(taskPrompt, {
      signal,
      maxIterations: deps.maxIterations,
    });

    const usage = subAgent.getUsage();
    const nextHistory: LLMMessage[] = [
      ...worker.conversationHistory.map((msg) => ({ ...msg })),
      { role: 'user', content: taskPrompt },
      { role: 'assistant', content: response },
    ];
    const updatedHistory = nextHistory.slice(-MAX_WORKER_HISTORY_MESSAGES);

    return {
      response,
      history: updatedHistory,
      tokensUsed: usage.totalTokens,
      postedToBoard,
    };
  };
}
