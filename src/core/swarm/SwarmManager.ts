/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomUUID } from 'node:crypto';
import type { AgentRunStore } from '../agents/AgentRunStore.js';
import {
  getProviderRunnableModelIds,
  getProviderRunnableModelOptions,
  loadModelCatalog,
} from '../../providers/modelCatalog.js';
import type { BuiltInProviderName, LLMMessage, LoadedConfig } from '../../types.js';
import { pushBounded } from '../../utils/bounded.js';
import {
  cleanupSessionWorktree,
  prepareCoordinatedSessionWorktree,
  type SessionWorktreeInfo,
} from '../../utils/sessionWorktree.js';
import type { SwarmWorkerExecutor } from './SwarmWorkerRunner.js';
import {
  MAX_SWARM_BOARD_POSTS,
  parseSwarmMentions,
  validateSwarmWorkerName,
  type SwarmActionInput,
  type SwarmActionResult,
  type SwarmBoardPost,
  type SwarmBoardPostKind,
  type SwarmMemberSnapshot,
  type SwarmModelChoice,
  type SwarmPlan,
  type SwarmSnapshot,
  type SwarmWorkerRecord,
  type SwarmWorkspaceMode,
} from './types.js';

const MAX_PENDING_MENTIONS = 100;
const MAX_WORKER_HISTORY_MESSAGES = 200;

export interface SwarmWorkspaceProvisionInput {
  name: string;
  mode: 'share' | 'branch';
  cwd: string;
  swarmId: string;
}

export interface SwarmWorkspaceProvisionResult {
  workspacePath: string;
  worktreeInfo?: SessionWorktreeInfo;
}

export interface SwarmManagerOptions {
  workspaceRoot: string;
  coordinatorProvider: string;
  coordinatorModel: string;
  config?: LoadedConfig;
  workerExecutor: SwarmWorkerExecutor;
  agentRunStore?: Pick<
    AgentRunStore,
    'start' | 'progress' | 'finish' | 'registerMessage' | 'registerCancel'
  >;
  getCoordinatorHistory?: () => LLMMessage[];
  onCoordinatorNotification?: (post: SwarmBoardPost) => void;
  onCoordinatorModelChange?: (provider: string, model: string) => void | Promise<void>;
  provisionWorkspace?: (
    input: SwarmWorkspaceProvisionInput,
  ) => Promise<SwarmWorkspaceProvisionResult>;
  cleanupWorkspace?: (info: SessionWorktreeInfo) => Promise<string | void>;
  listModels?: (options: { all: boolean; provider: string }) => SwarmModelChoice[];
  now?: () => number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneHistory(messages: readonly LLMMessage[]): LLMMessage[] {
  return messages.slice(-MAX_WORKER_HISTORY_MESSAGES).map((msg) => ({ ...msg }));
}

function defaultListModels(
  options: { all: boolean; provider: string },
  coordinatorProvider: string,
  coordinatorModel: string,
): SwarmModelChoice[] {
  const results: SwarmModelChoice[] = [];
  const seen = new Set<string>();

  const pushChoice = (provider: string, model: string, displayName?: string): void => {
    const key = `${provider}::${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ provider, model, ...(displayName ? { displayName } : {}) });
  };

  if (options.all) {
    const catalog = loadModelCatalog();
    for (const providerKey of Object.keys(catalog.providers) as BuiltInProviderName[]) {
      const entries = getProviderRunnableModelOptions(providerKey);
      if (entries.length > 0) {
        for (const entry of entries) {
          pushChoice(providerKey, entry.id, entry.displayName);
        }
      } else {
        for (const id of getProviderRunnableModelIds(providerKey)) {
          pushChoice(providerKey, id);
        }
      }
    }
  } else {
    const providerKey = options.provider as BuiltInProviderName;
    const entries = getProviderRunnableModelOptions(providerKey);
    for (const entry of entries) {
      pushChoice(options.provider, entry.id, entry.displayName);
    }
  }

  if (results.length === 0) {
    pushChoice(coordinatorProvider, coordinatorModel);
  }

  return results;
}

async function defaultProvisionWorkspace(
  input: SwarmWorkspaceProvisionInput,
): Promise<SwarmWorkspaceProvisionResult> {
  const shortId = input.swarmId.slice(0, 6);
  const worktreeArg = input.mode === 'branch' ? `swarm/${input.name}-${shortId}` : true;
  try {
    const info = await prepareCoordinatedSessionWorktree({
      cwd: input.cwd,
      worktree: worktreeArg,
      mode: 'cli',
    });
    return {
      workspacePath: info.worktreePath,
      worktreeInfo: info,
    };
  } catch {
    return { workspacePath: input.cwd };
  }
}

export class SwarmManager {
  private active = false;
  private id = '';
  private title = 'Swarm';
  private coordinatorProvider: string;
  private coordinatorModel: string;
  private readonly members = new Map<string, SwarmWorkerRecord>();
  private readonly board: SwarmBoardPost[] = [];
  private boardSeq = 0;
  private plan: SwarmPlan | undefined;
  private updatedAt: number;
  private readonly listeners = new Set<(snapshot: SwarmSnapshot) => void>();
  private readonly activeTurns = new Set<Promise<void>>();
  private readonly runCleanups = new Map<string, Array<() => void>>();
  private readonly now: () => number;
  private readonly provisionWorkspace: (
    input: SwarmWorkspaceProvisionInput,
  ) => Promise<SwarmWorkspaceProvisionResult>;
  private readonly cleanupWorkspace: (info: SessionWorktreeInfo) => Promise<string | void>;

  constructor(private readonly options: SwarmManagerOptions) {
    this.coordinatorProvider = options.coordinatorProvider;
    this.coordinatorModel = options.coordinatorModel;
    this.now = options.now ?? Date.now;
    this.updatedAt = this.now();
    this.provisionWorkspace = options.provisionWorkspace ?? defaultProvisionWorkspace;
    this.cleanupWorkspace = options.cleanupWorkspace ?? cleanupSessionWorktree;
  }

  public isActive(): boolean {
    return this.active;
  }

  public start(options?: { title?: string }): SwarmSnapshot {
    if (this.active) {
      const nextTitle = options?.title?.trim();
      if (nextTitle) {
        this.title = nextTitle;
        this.notify();
      }
      return this.getSnapshot();
    }

    this.active = true;
    this.id = randomUUID();
    this.title = options?.title?.trim() || 'Swarm';
    this.members.clear();
    this.board.length = 0;
    this.boardSeq = 0;
    this.plan = undefined;
    this.notify();
    return this.getSnapshot();
  }

  public async shutdown(): Promise<void> {
    if (!this.active && this.members.size === 0) {
      this.listeners.clear();
      return;
    }

    this.active = false;
    const worktreesToClean: SessionWorktreeInfo[] = [];

    for (const member of this.members.values()) {
      if (member.activeAbortController) {
        member.activeAbortController.abort();
        member.activeAbortController = null;
      }
      member.pendingMentions.length = 0;
      if (member.state !== 'killed') {
        member.state = 'killed';
        member.updatedAt = this.nowIso();
        this.finishAgentRun(member.runId, 'cancelled', 'Swarm shut down');
      }
      if (
        (member.workspaceMode === 'share' || member.workspaceMode === 'branch')
        && member.worktreeInfo
      ) {
        worktreesToClean.push(member.worktreeInfo);
        member.worktreeInfo = undefined;
      }
    }

    if (this.activeTurns.size > 0) {
      await Promise.allSettled([...this.activeTurns]);
    }

    if (worktreesToClean.length > 0) {
      await Promise.allSettled(worktreesToClean.map((info) => this.cleanupWorkspace(info)));
    }

    this.members.clear();
    this.board.length = 0;
    this.boardSeq = 0;
    this.plan = undefined;
    this.notify();
    this.listeners.clear();
  }

  public getSnapshot(): SwarmSnapshot {
    const members: SwarmMemberSnapshot[] = [];
    for (const member of this.members.values()) {
      members.push({
        name: member.name,
        addedBy: member.addedBy,
        provider: member.provider,
        model: member.model,
        state: member.state,
        workspaceMode: member.workspaceMode,
        workspacePath: member.workspacePath,
        runId: member.runId,
        turnsCompleted: member.turnsCompleted,
        tokensUsed: member.tokensUsed,
        pendingMentions: member.pendingMentions.length,
        ...(member.lastActivity !== undefined ? { lastActivity: member.lastActivity } : {}),
        ...(member.lastError !== undefined ? { lastError: member.lastError } : {}),
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      });
    }

    return {
      active: this.active,
      id: this.id,
      title: this.title,
      coordinatorProvider: this.coordinatorProvider,
      coordinatorModel: this.coordinatorModel,
      members,
      board: this.board.map((post) => ({ ...post, mentions: [...post.mentions] })),
      ...(this.plan
        ? {
            plan: {
              goal: { ...this.plan.goal },
              tasks: { ...this.plan.tasks },
              threads: this.plan.threads.map((thread) => ({
                ...thread,
                tasks: [...thread.tasks],
              })),
            },
          }
        : {}),
      updatedAt: this.updatedAt,
    };
  }

  public subscribe(listener: (snapshot: SwarmSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setPlan(plan: SwarmPlan): void {
    this.plan = {
      goal: { ...plan.goal },
      tasks: { ...plan.tasks },
      threads: plan.threads.map((thread) => ({ ...thread, tasks: [...thread.tasks] })),
    };
    this.notify();
  }

  public stopWorker(name: string): boolean {
    const member = this.members.get(name);
    if (!member || member.state !== 'waiting') {
      return false;
    }
    member.state = 'stopped';
    member.updatedAt = this.nowIso();
    this.notify();
    return true;
  }

  public async waitForIdle(): Promise<void> {
    while (this.activeTurns.size > 0) {
      await Promise.allSettled([...this.activeTurns]);
    }
  }

  public post(
    author: string,
    body: string,
    kind: SwarmBoardPostKind = 'post',
  ): SwarmBoardPost {
    this.boardSeq += 1;
    const mentions = parseSwarmMentions(body);
    const post: SwarmBoardPost = {
      id: `post-${this.boardSeq}`,
      seq: this.boardSeq,
      author,
      mentions,
      body,
      timestamp: this.nowIso(),
      kind,
    };
    pushBounded(this.board, post, MAX_SWARM_BOARD_POSTS);
    this.notify();

    if (!this.active || kind === 'system') {
      return post;
    }

    const targets = new Set<SwarmWorkerRecord>();
    if (mentions.includes('all')) {
      for (const member of this.members.values()) {
        if (member.state !== 'killed' && member.name !== author) {
          targets.add(member);
        }
      }
    }
    for (const mention of mentions) {
      if (mention === 'all' || mention === 'coordinator') continue;
      const member = this.members.get(mention);
      if (member && member.state !== 'killed' && member.name !== author) {
        targets.add(member);
      }
    }

    for (const target of targets) {
      pushBounded(target.pendingMentions, post, MAX_PENDING_MENTIONS);
      if (target.state === 'waiting' || target.state === 'stopped') {
        this.wakeWorker(target);
      }
    }

    if (
      author !== 'coordinator'
      && (mentions.includes('coordinator') || mentions.includes('all'))
    ) {
      this.options.onCoordinatorNotification?.(post);
    }

    return post;
  }

  public async executeAction(
    input: SwarmActionInput,
    caller = 'coordinator',
  ): Promise<SwarmActionResult> {
    if (!this.active) {
      return {
        ok: false,
        action: input.action,
        summary: 'No active swarm. Start a swarm first.',
      };
    }

    switch (input.action) {
      case 'status':
        return this.handleStatus();
      case 'models':
        return this.handleModels(input);
      case 'add':
        return this.handleAdd(input, caller);
      case 'model':
        return this.handleModel(input, caller);
      case 'kill':
        return this.handleKill(input, caller);
      case 'title':
        return this.handleTitle(input, caller);
      default:
        return {
          ok: false,
          action: input.action,
          summary: `Unknown swarm action "${String(input.action)}".`,
        };
    }
  }

  private handleStatus(): SwarmActionResult {
    const snapshot = this.getSnapshot();
    const lines: string[] = [
      `Swarm "${snapshot.title}" (${snapshot.coordinatorProvider}/${snapshot.coordinatorModel}) — ${snapshot.members.length} member(s), ${snapshot.board.length} board post(s)`,
    ];

    if (snapshot.members.length === 0) {
      lines.push('No workers registered.');
    } else {
      for (const m of snapshot.members) {
        lines.push(
          `- ${m.name} [${m.state}] owner=${m.addedBy} model=${m.provider}/${m.model} workspace=${m.workspaceMode}(${m.workspacePath}) turns=${m.turnsCompleted} pending=${m.pendingMentions}`,
        );
      }
    }

    return {
      ok: true,
      action: 'status',
      summary: lines.join('\n'),
      data: {
        title: snapshot.title,
        members: snapshot.members,
        boardCount: snapshot.board.length,
      },
    };
  }

  private handleModels(input: SwarmActionInput): SwarmActionResult {
    const all = Boolean(input.all);
    const models = this.getAvailableModels(all, this.coordinatorProvider);
    const lines = models.map((choice) =>
      choice.displayName
        ? `- ${choice.provider}/${choice.model} (${choice.displayName})`
        : `- ${choice.provider}/${choice.model}`,
    );

    return {
      ok: true,
      action: 'models',
      summary: lines.length > 0
        ? `Available models (${models.length}):\n${lines.join('\n')}`
        : 'No models available.',
      data: { models },
    };
  }

  private async handleAdd(
    input: SwarmActionInput,
    caller: string,
  ): Promise<SwarmActionResult> {
    const baseName = input.name?.trim() ?? '';
    if (!baseName) {
      return { ok: false, action: 'add', summary: 'Worker name is required.' };
    }

    if (input.n !== undefined && (!Number.isInteger(input.n) || input.n < 1)) {
      return {
        ok: false,
        action: 'add',
        summary: 'Parameter "n" must be a positive integer.',
      };
    }

    const specs: Array<{ name: string; brief: string }> = [];
    const baseBrief = input.brief?.trim() ?? '';

    if (input.tasks && input.tasks.length > 0) {
      for (let i = 0; i < input.tasks.length; i += 1) {
        const taskText = input.tasks[i]!.trim();
        const combined = baseBrief && taskText
          ? `${baseBrief}\n\nAssigned task: ${taskText}`
          : taskText || baseBrief;
        specs.push({ name: `${baseName}-${i + 1}`, brief: combined });
      }
    } else if (input.n && input.n > 1) {
      for (let i = 1; i <= input.n; i += 1) {
        specs.push({ name: `${baseName}-${i}`, brief: baseBrief });
      }
    } else {
      specs.push({ name: baseName, brief: baseBrief });
    }

    for (const spec of specs) {
      const nameError = validateSwarmWorkerName(spec.name);
      if (nameError) {
        return { ok: false, action: 'add', summary: nameError };
      }
      if (this.members.has(spec.name)) {
        return {
          ok: false,
          action: 'add',
          summary: `Worker name "${spec.name}" already exists in this swarm.`,
        };
      }
    }

    let forkedHistory: LLMMessage[] = [];
    if (input.fork) {
      const forkSource = input.fork.trim();
      if (forkSource === 'coordinator') {
        forkedHistory = cloneHistory(this.options.getCoordinatorHistory?.() ?? []);
      } else {
        const sourceMember = this.members.get(forkSource);
        if (!sourceMember) {
          return {
            ok: false,
            action: 'add',
            summary: `Cannot fork from unknown member "${forkSource}".`,
          };
        }
        forkedHistory = cloneHistory(sourceMember.conversationHistory);
      }
    }

    const callerMember = caller === 'coordinator' ? undefined : this.members.get(caller);
    const defaultProvider = callerMember?.provider ?? this.coordinatorProvider;
    const defaultModel = callerMember?.model ?? this.coordinatorModel;
    const resolvedModel = input.model?.trim()
      ? this.resolveModelSelection(input.model.trim(), defaultProvider)
      : { provider: defaultProvider, model: defaultModel };

    const workspaceMode: SwarmWorkspaceMode = input.workspace ?? 'inherit';
    const callerWorkspacePath = callerMember?.workspacePath ?? this.options.workspaceRoot;

    const created: SwarmWorkerRecord[] = [];
    for (const spec of specs) {
      let workspacePath = callerWorkspacePath;
      let worktreeInfo: SessionWorktreeInfo | undefined;

      if (workspaceMode === 'share' || workspaceMode === 'branch') {
        const provisioned = await this.provisionWorkspace({
          name: spec.name,
          mode: workspaceMode,
          cwd: callerWorkspacePath,
          swarmId: this.id,
        });
        workspacePath = provisioned.workspacePath;
        worktreeInfo = provisioned.worktreeInfo;
      }

      const timestamp = this.nowIso();
      const record: SwarmWorkerRecord = {
        name: spec.name,
        addedBy: caller,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        state: 'waiting',
        workspaceMode,
        workspacePath,
        ...(worktreeInfo ? { worktreeInfo } : {}),
        runId: randomUUID(),
        conversationHistory: cloneHistory(forkedHistory),
        pendingMentions: [],
        activeAbortController: null,
        turnsCompleted: 0,
        tokensUsed: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      this.members.set(record.name, record);
      this.registerAgentRun(record, spec.brief || `Swarm worker ${record.name}`);
      created.push(record);
    }

    this.notify();

    for (let i = 0; i < created.length; i += 1) {
      const worker = created[i]!;
      const briefText = specs[i]!.brief;
      if (briefText) {
        this.post(caller, `@${worker.name} ${briefText}`, 'brief');
      }
    }

    const names = created.map((w) => w.name);
    return {
      ok: true,
      action: 'add',
      summary: `Added ${names.join(', ')} (${resolvedModel.provider}/${resolvedModel.model}, workspace=${workspaceMode}).`,
      data: {
        names,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        workspaceMode,
      },
    };
  }

  private async handleModel(
    input: SwarmActionInput,
    caller: string,
  ): Promise<SwarmActionResult> {
    const requestedModel = input.model?.trim();
    if (!requestedModel) {
      return { ok: false, action: 'model', summary: 'Target model is required.' };
    }

    const targetName = input.name?.trim();

    if (caller === 'coordinator' && (!targetName || targetName === 'coordinator')) {
      const resolved = this.resolveModelSelection(requestedModel, this.coordinatorProvider);
      this.coordinatorProvider = resolved.provider;
      this.coordinatorModel = resolved.model;
      await this.options.onCoordinatorModelChange?.(resolved.provider, resolved.model);
      this.post(
        'system',
        `Coordinator switched model to ${resolved.provider}/${resolved.model}.`,
        'system',
      );
      return {
        ok: true,
        action: 'model',
        summary: `Switched coordinator to ${resolved.provider}/${resolved.model}.`,
        data: { target: 'coordinator', provider: resolved.provider, model: resolved.model },
      };
    }

    const targets: SwarmWorkerRecord[] = [];
    if (!targetName || targetName === caller) {
      const selfMember = this.members.get(caller);
      if (!selfMember) {
        return {
          ok: false,
          action: 'model',
          summary: `Unknown worker "${caller}".`,
        };
      }
      targets.push(selfMember);
    } else if (targetName === 'all') {
      for (const member of this.members.values()) {
        if (member.state === 'killed') continue;
        if (this.canManageMember(caller, member, true)) {
          targets.push(member);
        }
      }
      if (targets.length === 0) {
        return {
          ok: false,
          action: 'model',
          summary: 'No live workers managed by caller to switch.',
        };
      }
    } else {
      const exact = this.members.get(targetName);
      if (exact) {
        if (!this.canManageMember(caller, exact, true)) {
          return {
            ok: false,
            action: 'model',
            summary: `Permission denied: "${caller}" cannot switch model for "${exact.name}" (owned by "${exact.addedBy}").`,
          };
        }
        targets.push(exact);
      } else {
        const groupPattern = new RegExp(`^${escapeRegExp(targetName)}-\\d+$`);
        const matched = [...this.members.values()].filter((m) => groupPattern.test(m.name));
        if (matched.length === 0) {
          return {
            ok: false,
            action: 'model',
            summary: `No worker or group named "${targetName}" found.`,
          };
        }
        const owned = matched.filter((m) => this.canManageMember(caller, m, true));
        if (owned.length === 0) {
          return {
            ok: false,
            action: 'model',
            summary: `Permission denied: "${caller}" does not own any workers in group "${targetName}".`,
          };
        }
        const liveOwned = owned.filter((m) => m.state !== 'killed');
        if (liveOwned.length === 0) {
          return {
            ok: false,
            action: 'model',
            summary: `All workers in group "${targetName}" are killed.`,
          };
        }
        targets.push(...liveOwned);
      }
    }

    const blocked = targets.filter((m) => m.state === 'working' || m.state === 'killed');
    if (blocked.length > 0) {
      const details = blocked.map((m) => `${m.name} (${m.state})`).join(', ');
      return {
        ok: false,
        action: 'model',
        summary: `Cannot switch model for worker(s) in non-idle state: ${details}.`,
      };
    }

    const switchedNames: string[] = [];
    let lastResolved = { provider: this.coordinatorProvider, model: requestedModel };

    for (const member of targets) {
      const resolved = this.resolveModelSelection(requestedModel, member.provider);
      lastResolved = resolved;
      member.provider = resolved.provider;
      member.model = resolved.model;
      member.updatedAt = this.nowIso();
      this.options.agentRunStore?.progress(member.runId, {
        provider: resolved.provider,
        model: resolved.model,
      });
      switchedNames.push(member.name);
    }

    this.post(
      'system',
      `Switched ${switchedNames.join(', ')} to ${lastResolved.provider}/${lastResolved.model}.`,
      'system',
    );

    for (const member of targets) {
      if (member.pendingMentions.length > 0) {
        this.wakeWorker(member);
      }
    }

    return {
      ok: true,
      action: 'model',
      summary: `Switched ${switchedNames.join(', ')} to ${lastResolved.provider}/${lastResolved.model}.`,
      data: {
        names: switchedNames,
        provider: lastResolved.provider,
        model: lastResolved.model,
      },
    };
  }

  private async handleKill(
    input: SwarmActionInput,
    caller: string,
  ): Promise<SwarmActionResult> {
    const targetName = input.name?.trim();
    if (!targetName) {
      return { ok: false, action: 'kill', summary: 'Worker name is required.' };
    }

    const member = this.members.get(targetName);
    if (!member) {
      return {
        ok: false,
        action: 'kill',
        summary: `Worker "${targetName}" not found.`,
      };
    }

    if (!this.canManageMember(caller, member, false)) {
      return {
        ok: false,
        action: 'kill',
        summary: `Permission denied: "${caller}" cannot kill "${member.name}" (owned by "${member.addedBy}").`,
      };
    }

    if (member.state === 'killed') {
      return {
        ok: false,
        action: 'kill',
        summary: `Worker "${member.name}" is already killed.`,
      };
    }

    member.state = 'killed';
    member.updatedAt = this.nowIso();
    member.pendingMentions.length = 0;

    if (member.activeAbortController) {
      member.activeAbortController.abort();
      member.activeAbortController = null;
    }

    if (
      (member.workspaceMode === 'share' || member.workspaceMode === 'branch')
      && member.worktreeInfo
    ) {
      const worktreeInfo = member.worktreeInfo;
      member.worktreeInfo = undefined;
      await this.cleanupWorkspace(worktreeInfo);
    }

    this.finishAgentRun(member.runId, 'cancelled', `Killed by ${caller}`);
    this.post('system', `Worker ${member.name} was killed by ${caller}.`, 'system');

    return {
      ok: true,
      action: 'kill',
      summary: `Killed worker "${member.name}".`,
      data: { name: member.name },
    };
  }

  private handleTitle(input: SwarmActionInput, caller: string): SwarmActionResult {
    if (caller !== 'coordinator') {
      return {
        ok: false,
        action: 'title',
        summary: 'Permission denied: only the coordinator can change the swarm title.',
      };
    }

    const nextTitle = input.title?.trim();
    if (!nextTitle) {
      return { ok: false, action: 'title', summary: 'Swarm title is required.' };
    }

    this.title = nextTitle;
    this.notify();

    return {
      ok: true,
      action: 'title',
      summary: `Updated swarm title to "${this.title}".`,
      data: { title: this.title },
    };
  }

  private canManageMember(
    caller: string,
    member: SwarmWorkerRecord,
    allowSelf: boolean,
  ): boolean {
    if (caller === 'coordinator') return true;
    if (member.addedBy === caller) return true;
    return allowSelf && member.name === caller;
  }

  private getAvailableModels(all: boolean, provider: string): SwarmModelChoice[] {
    if (this.options.listModels) {
      return this.options.listModels({ all, provider });
    }
    return defaultListModels(
      { all, provider },
      this.coordinatorProvider,
      this.coordinatorModel,
    );
  }

  private resolveModelSelection(
    requested: string,
    defaultProvider: string,
  ): { provider: string; model: string } {
    const normalized = requested.trim();
    const lower = normalized.toLowerCase();
    const catalog = this.getAvailableModels(true, defaultProvider);

    const exactProviderMatch = catalog.find(
      (entry) => entry.provider === defaultProvider && entry.model === normalized,
    );
    if (exactProviderMatch) {
      return { provider: exactProviderMatch.provider, model: exactProviderMatch.model };
    }

    const exactModelMatch = catalog.find((entry) => entry.model === normalized);
    if (exactModelMatch) {
      return { provider: exactModelMatch.provider, model: exactModelMatch.model };
    }

    const qualifiedMatch = catalog.find(
      (entry) => `${entry.provider}/${entry.model}` === normalized,
    );
    if (qualifiedMatch) {
      return { provider: qualifiedMatch.provider, model: qualifiedMatch.model };
    }

    const displayNameMatch = catalog.find(
      (entry) => entry.displayName?.toLowerCase() === lower,
    );
    if (displayNameMatch) {
      return { provider: displayNameMatch.provider, model: displayNameMatch.model };
    }

    const slashIndex = normalized.indexOf('/');
    if (slashIndex > 0) {
      const prefix = normalized.slice(0, slashIndex);
      const rest = normalized.slice(slashIndex + 1);
      const knownProviders = new Set(catalog.map((entry) => entry.provider));
      if (knownProviders.has(prefix) && rest) {
        return { provider: prefix, model: rest };
      }
    }

    return { provider: defaultProvider, model: normalized };
  }

  private wakeWorker(member: SwarmWorkerRecord): void {
    if (
      !this.active
      || member.state === 'killed'
      || member.state === 'working'
      || member.pendingMentions.length === 0
    ) {
      return;
    }

    const turnPromise = this.runWorkerLoop(member).finally(() => {
      this.activeTurns.delete(turnPromise);
    });
    this.activeTurns.add(turnPromise);
  }

  private async runWorkerLoop(member: SwarmWorkerRecord): Promise<void> {
    while (
      this.active
      && member.state !== 'killed'
      && member.pendingMentions.length > 0
    ) {
      const batch = member.pendingMentions.splice(0);
      const controller = new AbortController();
      member.activeAbortController = controller;
      member.state = 'working';
      member.lastError = undefined;
      member.lastActivity = 'working';
      member.updatedAt = this.nowIso();
      this.options.agentRunStore?.progress(member.runId, {
        status: 'running',
        activity: 'working',
      });
      this.notify();

      try {
        const result = await this.options.workerExecutor({
          worker: member,
          mentions: batch,
          recentBoard: this.board.slice(-20),
          swarmTitle: this.title,
          signal: controller.signal,
          executeSwarmAction: (actionInput, actionCaller) =>
            this.executeAction(actionInput, actionCaller),
          postToBoard: (postAuthor, postBody) => this.post(postAuthor, postBody, 'post'),
          onProgress: (activity) => {
            if (member.state === 'working') {
              member.lastActivity = activity;
              member.updatedAt = this.nowIso();
              this.options.agentRunStore?.progress(member.runId, { activity });
              this.notify();
            }
          },
        });

        if (member.activeAbortController === controller) {
          member.activeAbortController = null;
        }
        if (!this.active || this.isKilled(member)) {
          break;
        }

        member.conversationHistory = cloneHistory(result.history);
        member.tokensUsed += Math.max(0, result.tokensUsed);
        member.turnsCompleted += 1;
        member.lastActivity = undefined;
        member.updatedAt = this.nowIso();

        if (!result.postedToBoard && result.response.trim()) {
          this.post(member.name, result.response.trim(), 'post');
        }
      } catch (error) {
        if (member.activeAbortController === controller) {
          member.activeAbortController = null;
        }
        if (!this.active || this.isKilled(member)) {
          break;
        }

        const errorMessage = error instanceof Error ? error.message : String(error);
        member.lastError = errorMessage;
        member.lastActivity = undefined;
        member.updatedAt = this.nowIso();

        if (!controller.signal.aborted) {
          this.post(
            member.name,
            `@${member.addedBy} Error during turn: ${errorMessage}`,
            'status',
          );
        }
      }

      if (this.active && !this.isKilled(member)) {
        member.state = 'waiting';
        member.updatedAt = this.nowIso();
        this.options.agentRunStore?.progress(member.runId, {
          status: 'pending',
          activity: 'waiting',
        });
        this.notify();
      }
    }
  }

  private isKilled(member: SwarmWorkerRecord): boolean {
    return member.state === 'killed';
  }

  private registerAgentRun(member: SwarmWorkerRecord, task: string): void {
    const store = this.options.agentRunStore;
    if (!store) return;

    store.start({
      id: member.runId,
      source: 'team',
      name: member.name,
      task,
      workspaceRoot: member.workspacePath,
      provider: member.provider,
      model: member.model,
      agentType: 'swarm-worker',
    });

    const disposers: Array<() => void> = [];
    disposers.push(
      store.registerMessage(member.runId, (message) => {
        if (!this.active || member.state === 'killed') return false;
        this.post('user', `@${member.name} ${message}`, 'post');
        return true;
      }),
    );
    disposers.push(
      store.registerCancel(member.runId, async () => {
        await this.executeAction({ action: 'kill', name: member.name }, 'coordinator');
      }),
    );
    this.runCleanups.set(member.runId, disposers);
  }

  private finishAgentRun(
    runId: string,
    status: 'completed' | 'cancelled' | 'failed',
    result?: string,
  ): void {
    const disposers = this.runCleanups.get(runId);
    if (disposers) {
      for (const dispose of disposers) {
        dispose();
      }
      this.runCleanups.delete(runId);
    }
    this.options.agentRunStore?.finish(runId, { status, result });
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private notify(): void {
    this.updatedAt = this.now();
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
