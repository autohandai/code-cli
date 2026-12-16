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
import {
  finishSessionZit,
  prepareSessionZit,
  type SessionZitInfo,
  type SessionZitRecordResult,
} from '../../utils/sessionZit.js';
import { SwarmStore, serializeWorkerForRoster } from './SwarmStore.js';
import { diffSwarmWorker, mergeSwarmWorker, type MergeSwarmWorkerOptions } from './SwarmWorktreeLanding.js';
import type { SwarmWorkerExecutor } from './SwarmWorkerRunner.js';
import {
  MAX_SWARM_BOARD_POSTS, MAX_SWARM_WORKER_EVENTS, parseSwarmMentions, validateSwarmWorkerName,
  type SwarmActionInput, type SwarmActionResult, type SwarmBoardPost, type SwarmBoardPostKind,
  type SwarmBudgetConfig, type SwarmDiffResult, type SwarmMemberSnapshot, type SwarmMergeResult,
  type SwarmModelChoice, type SwarmPlan, type SwarmSnapshot, type SwarmWatchdogConfig,
  type SwarmWorkerEvent, type SwarmWorkerRecord, type SwarmWorkspaceMode,
} from './types.js';

const MAX_PENDING_MENTIONS = 100;
const MAX_WORKER_HISTORY_MESSAGES = 200;
const DEFAULT_WATCHDOG_STALL_TIMEOUT_MS = 120_000;
const DEFAULT_WATCHDOG_DEADLOCK_TIMEOUT_MS = 180_000;
const DEFAULT_WATCHDOG_CHECK_INTERVAL_MS = 15_000;
const DEFAULT_MAX_TURNS_PER_WORKER = 6;
const DEFAULT_COORDINATOR_COALESCE_MS = 150;
const DEFAULT_MAX_COORDINATOR_WAKEUPS = 8;
const SWARM_CONVERGENCE_FOOTER =
  '[Swarm converged: all workers are now waiting (0 working). Synthesize the verified results and conclude — do not re-ping finished workers unless a specific fix is still required. Call swarm(action: "shutdown") when done.]';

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

export interface SwarmZitProvisionInput {
  name: string;
  cwd: string;
  intent: string;
}

export interface SwarmFallbackModelConfig {
  provider?: string;
  model: string;
}

export interface SwarmManagerOptions {
  workspaceRoot: string;
  coordinatorProvider: string;
  coordinatorModel: string;
  config?: LoadedConfig;
  workerExecutor: SwarmWorkerExecutor;
  sessionDir?: string;
  store?: SwarmStore;
  preferZit?: boolean;
  provisionZitWorkspace?: (input: SwarmZitProvisionInput) => SessionZitInfo | Promise<SessionZitInfo>;
  finishZitWorkspace?: (info: SessionZitInfo, summary?: string) => SessionZitRecordResult | Promise<SessionZitRecordResult>;
  watchdog?: SwarmWatchdogConfig;
  fallbackModel?: SwarmFallbackModelConfig;
  budget?: SwarmBudgetConfig;
  maxTurnsPerWorker?: number;
  coordinatorCoalesceMs?: number;
  maxCoordinatorWakeups?: number;
  estimateCostUsd?: (provider: string, model: string, tokens: number) => number;
  agentRunStore?: Pick<AgentRunStore, 'start' | 'progress' | 'finish' | 'registerMessage' | 'registerCancel'>;
  getCoordinatorHistory?: () => LLMMessage[];
  onCoordinatorNotification?: (post: SwarmBoardPost) => void;
  onCoordinatorModelChange?: (provider: string, model: string) => void | Promise<void>;
  provisionWorkspace?: (input: SwarmWorkspaceProvisionInput) => Promise<SwarmWorkspaceProvisionResult>;
  cleanupWorkspace?: (info: SessionWorktreeInfo) => Promise<string | void>;
  listModels?: (options: { all: boolean; provider: string }) => SwarmModelChoice[];
  now?: () => number;
}

export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (rec.status === 429 || rec.statusCode === 429 || rec.code === 429) return true;
    if (typeof rec.code === 'string' && /rate[\s_-]?limit|resource_exhausted|quota|429/i.test(rec.code)) return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate[\s_-]?limit|quota|too many requests|resource_exhausted|overloaded/i.test(message);
}

export function defaultEstimateCostUsd(_provider: string, model: string, tokens: number): number {
  const lower = model.toLowerCase();
  const usdPerMillion = /opus|\bo1\b|\bo3\b|\bpro\b/.test(lower)
    ? 15
    : /sonnet|gpt-4o|gpt-5/.test(lower)
      ? 5
      : /haiku|mini|flash|nano|lite/.test(lower)
        ? 0.5
        : 3;
  return (Math.max(0, tokens) / 1_000_000) * usdPerMillion;
}

function clampInt(value: number | undefined, min: number, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneHistory(messages: readonly LLMMessage[]): LLMMessage[] {
  return messages.slice(-MAX_WORKER_HISTORY_MESSAGES).map((msg) => ({ ...msg }));
}

function clonePlan(plan: SwarmPlan): SwarmPlan {
  return {
    goal: { ...plan.goal },
    tasks: { ...plan.tasks },
    threads: plan.threads.map((thread) => ({ ...thread, tasks: [...thread.tasks] })),
  };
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
    for (const providerKey of Object.keys(loadModelCatalog().providers) as BuiltInProviderName[]) {
      const entries = getProviderRunnableModelOptions(providerKey);
      if (entries.length > 0) {
        for (const entry of entries) pushChoice(providerKey, entry.id, entry.displayName);
      } else {
        for (const id of getProviderRunnableModelIds(providerKey)) pushChoice(providerKey, id);
      }
    }
  } else {
    for (const entry of getProviderRunnableModelOptions(options.provider as BuiltInProviderName)) {
      pushChoice(options.provider, entry.id, entry.displayName);
    }
  }

  if (results.length === 0) pushChoice(coordinatorProvider, coordinatorModel);
  return results;
}

async function defaultProvisionWorkspace(
  input: SwarmWorkspaceProvisionInput,
): Promise<SwarmWorkspaceProvisionResult> {
  const worktreeArg = input.mode === 'branch' ? `swarm/${input.name}-${input.swarmId.slice(0, 6)}` : true;
  try {
    const info = await prepareCoordinatedSessionWorktree({ cwd: input.cwd, worktree: worktreeArg, mode: 'cli' });
    return { workspacePath: info.worktreePath, worktreeInfo: info };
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
  private budget: SwarmBudgetConfig | undefined;
  private updatedAt: number;
  private lastBoardActivityAt: number;
  private lastNonSystemBoardSeq = 0;
  private lastDeadlockNudgeSeq = -1;
  private cachedSnapshot: SwarmSnapshot | null = null;
  private readonly listeners = new Set<(snapshot: SwarmSnapshot) => void>();
  private readonly activeTurns = new Set<Promise<void>>();
  private readonly runCleanups = new Map<string, Array<() => void>>();
  private readonly nudgedStalledWorkers = new Map<string, number>();
  private readonly workerTurnCapBaseline = new Map<string, number>();
  private readonly turnLimitNoticedWorkers = new Set<string>();
  private readonly pendingCoordinatorPosts: SwarmBoardPost[] = [];
  private coordinatorCoalesceTimer: ReturnType<typeof setTimeout> | null = null;
  private coordinatorWakeups = 0;
  private readonly maxTurnsPerWorker: number;
  private readonly coordinatorCoalesceMs: number;
  private readonly maxCoordinatorWakeups: number;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  private readonly store: SwarmStore | undefined;
  private readonly preferZit: boolean;
  private readonly provisionWorkspace: (input: SwarmWorkspaceProvisionInput) => Promise<SwarmWorkspaceProvisionResult>;
  private readonly cleanupWorkspace: (info: SessionWorktreeInfo) => Promise<string | void>;
  private readonly provisionZitWorkspace: (input: SwarmZitProvisionInput) => SessionZitInfo | Promise<SessionZitInfo>;
  private readonly finishZitWorkspace: (
    info: SessionZitInfo,
    summary?: string,
  ) => SessionZitRecordResult | Promise<SessionZitRecordResult>;
  private readonly estimateCostUsd: (provider: string, model: string, tokens: number) => number;

  constructor(private readonly options: SwarmManagerOptions) {
    this.coordinatorProvider = options.coordinatorProvider;
    this.coordinatorModel = options.coordinatorModel;
    this.now = options.now ?? Date.now;
    this.updatedAt = this.now();
    this.lastBoardActivityAt = this.updatedAt;
    this.store = options.store ?? (options.sessionDir ? new SwarmStore(options.sessionDir) : undefined);
    this.preferZit = Boolean(options.preferZit);
    this.budget = options.budget ? { ...options.budget } : undefined;
    this.provisionWorkspace = options.provisionWorkspace ?? defaultProvisionWorkspace;
    this.cleanupWorkspace = options.cleanupWorkspace ?? cleanupSessionWorktree;
    this.provisionZitWorkspace =
      options.provisionZitWorkspace ?? ((input) => prepareSessionZit({ cwd: input.cwd, zit: input.intent }));
    this.finishZitWorkspace = options.finishZitWorkspace ?? finishSessionZit;
    this.estimateCostUsd = options.estimateCostUsd ?? defaultEstimateCostUsd;
    this.maxTurnsPerWorker = clampInt(options.maxTurnsPerWorker, 1, DEFAULT_MAX_TURNS_PER_WORKER);
    this.coordinatorCoalesceMs = clampInt(options.coordinatorCoalesceMs, 0, DEFAULT_COORDINATOR_COALESCE_MS);
    this.maxCoordinatorWakeups = clampInt(options.maxCoordinatorWakeups, 1, DEFAULT_MAX_COORDINATOR_WAKEUPS);
  }

  public isActive(): boolean {
    return this.active;
  }

  public start(options?: { title?: string }): SwarmSnapshot {
    if (this.active) {
      const nextTitle = options?.title?.trim();
      if (nextTitle) {
        this.title = nextTitle;
        this.persistRoster();
        this.notify();
      }
      return this.getSnapshot();
    }

    this.active = true;
    this.id = randomUUID();
    this.title = options?.title?.trim() || 'Swarm';
    this.clearSwarmState();
    this.lastBoardActivityAt = this.now();
    this.lastNonSystemBoardSeq = 0;
    void this.store?.clear();
    this.persistRoster();
    this.maybeStartWatchdog();
    this.notify();
    return this.getSnapshot();
  }

  public async restore(): Promise<boolean> {
    if (!this.store) return false;
    const saved = await this.store.restore(this.options.workspaceRoot);
    if (!saved) return false;

    this.stopWatchdog();
    this.active = true;
    this.id = saved.id;
    this.title = saved.title;
    this.coordinatorProvider = saved.coordinatorProvider;
    this.coordinatorModel = saved.coordinatorModel;
    this.boardSeq = saved.boardSeq;
    this.budget = saved.budget ? { ...saved.budget } : this.budget;
    this.plan = saved.plan ? clonePlan(saved.plan) : undefined;

    this.board.length = 0;
    for (const post of saved.board.slice(-MAX_SWARM_BOARD_POSTS)) {
      this.board.push({ ...post, mentions: [...post.mentions] });
    }

    this.members.clear();
    for (const member of saved.members) {
      this.members.set(member.name, member);
      if (member.state !== 'killed') this.registerAgentRun(member, `Restored swarm worker ${member.name}`);
    }

    this.lastBoardActivityAt = this.now();
    this.lastNonSystemBoardSeq = [...this.board].reverse().find((p) => p.kind !== 'system')?.seq ?? 0;
    this.resetTransientState();
    this.maybeStartWatchdog();
    this.notify();
    return true;
  }

  public async shutdown(): Promise<void> {
    this.stopWatchdog();
    this.clearCoordinatorCoalesce();
    if (!this.active && this.members.size === 0) {
      this.listeners.clear();
      return;
    }

    this.active = false;
    const worktreesToClean: SessionWorktreeInfo[] = [];
    const zitToClean: SessionZitInfo[] = [];

    for (const member of this.members.values()) {
      const { worktree, zit } = this.detachMemberResources(member);
      if (member.state !== 'killed') {
        member.state = 'killed';
        member.updatedAt = this.nowIso();
        this.finishAgentRun(member.runId, 'cancelled', 'Swarm shut down');
      }
      if (worktree) worktreesToClean.push(worktree);
      if (zit) zitToClean.push(zit);
    }

    if (this.activeTurns.size > 0) await Promise.allSettled([...this.activeTurns]);
    if (worktreesToClean.length > 0) {
      await Promise.allSettled(worktreesToClean.map((info) => this.cleanupWorkspace(info)));
    }
    if (zitToClean.length > 0) {
      await Promise.allSettled(
        zitToClean.map((info) => Promise.resolve(this.finishZitWorkspace(info, 'Swarm shut down')).catch(() => undefined)),
      );
    }

    this.clearSwarmState();
    this.notify();
    this.listeners.clear();
  }

  public getSnapshot(): SwarmSnapshot {
    if (this.cachedSnapshot) return this.cachedSnapshot;

    const members: SwarmMemberSnapshot[] = [];
    let totalTokensUsed = 0;
    let totalCostUsd = 0;

    for (const m of this.members.values()) {
      totalTokensUsed += m.tokensUsed;
      totalCostUsd += m.costUsd;
      members.push({
        name: m.name, addedBy: m.addedBy, provider: m.provider, model: m.model, state: m.state,
        workspaceMode: m.workspaceMode, workspacePath: m.workspacePath, runId: m.runId,
        turnsCompleted: m.turnsCompleted, tokensUsed: m.tokensUsed, costUsd: m.costUsd,
        pendingMentions: m.pendingMentions.length, liveEvents: m.liveEvents.map((e) => ({ ...e })),
        ...(m.budgetExceeded ? { budgetExceeded: true } : {}),
        ...(m.zitInfo ? { zitWorkspaceId: m.zitInfo.workspaceId } : {}),
        ...(m.lastActivity !== undefined ? { lastActivity: m.lastActivity } : {}),
        ...(m.lastError !== undefined ? { lastError: m.lastError } : {}),
        createdAt: m.createdAt, updatedAt: m.updatedAt,
      });
    }

    const b = this.budget;
    const swarmBudgetExceeded = Boolean(
      b && ((b.maxTokens !== undefined && totalTokensUsed >= b.maxTokens) || (b.maxCostUsd !== undefined && totalCostUsd >= b.maxCostUsd)),
    );
    this.cachedSnapshot = {
      active: this.active, id: this.id, title: this.title,
      coordinatorProvider: this.coordinatorProvider, coordinatorModel: this.coordinatorModel,
      members, board: this.board.map((post) => ({ ...post, mentions: [...post.mentions] })),
      ...(this.plan ? { plan: clonePlan(this.plan) } : {}),
      totalTokensUsed, totalCostUsd,
      ...(b ? { budget: { ...b } } : {}),
      ...(swarmBudgetExceeded ? { budgetExceeded: true } : {}),
      ...(this.preferZit ? { defaultZit: true } : {}),
      updatedAt: this.updatedAt,
    };
    return this.cachedSnapshot;
  }

  public subscribe(listener: (snapshot: SwarmSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  public setPlan(plan: SwarmPlan): void {
    this.plan = clonePlan(plan);
    void this.store?.savePlan(this.plan);
    this.notify();
  }

  public setBudget(budget: SwarmBudgetConfig | undefined): void {
    this.budget = budget ? { ...budget } : undefined;
    for (const member of this.members.values()) {
      member.budgetExceeded = Boolean(this.checkBudgetExceeded(member));
    }
    this.persistRoster();
    this.notify();
  }

  public recordWorkerEvent(
    name: string,
    event: Omit<SwarmWorkerEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: string },
  ): void {
    const member = this.members.get(name);
    if (!member || member.state === 'killed') return;
    const nowMs = this.now();
    const iso = new Date(nowMs).toISOString();
    const fullEvent: SwarmWorkerEvent = {
      id: event.id ?? randomUUID(),
      timestamp: event.timestamp ?? iso,
      kind: event.kind,
      text: event.text,
    };
    pushBounded(member.liveEvents, fullEvent, MAX_SWARM_WORKER_EVENTS);
    member.lastProgressAt = nowMs;
    member.lastActivity = fullEvent.text;
    member.updatedAt = iso;
    this.nudgedStalledWorkers.delete(name);
    this.notify();
  }

  public startWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    const safeInterval = Math.max(10, this.options.watchdog?.checkIntervalMs ?? DEFAULT_WATCHDOG_CHECK_INTERVAL_MS);
    this.watchdogTimer = setInterval(() => this.runWatchdogCheck(), safeInterval);
    this.watchdogTimer.unref?.();
  }

  public stopWatchdog(): void {
    if (this.watchdogTimer === null) return;
    clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  public runWatchdogCheck(): void {
    if (!this.active) return;

    const nowMs = this.now();
    const stallTimeoutMs = this.options.watchdog?.stallTimeoutMs ?? DEFAULT_WATCHDOG_STALL_TIMEOUT_MS;
    const deadlockTimeoutMs = this.options.watchdog?.deadlockTimeoutMs ?? DEFAULT_WATCHDOG_DEADLOCK_TIMEOUT_MS;

    let anyWorking = false;
    const waitingWithPending: SwarmWorkerRecord[] = [];
    const waitingMembers: SwarmWorkerRecord[] = [];

    for (const member of this.members.values()) {
      if (member.state === 'working') {
        anyWorking = true;
        const elapsed = nowMs - member.lastProgressAt;
        if (elapsed >= stallTimeoutMs) {
          if (this.nudgedStalledWorkers.get(member.name) !== member.lastProgressAt) {
            this.nudgedStalledWorkers.set(member.name, member.lastProgressAt);
            this.postSystem(
              `Watchdog: @${member.name} has made no progress for ${Math.max(1, Math.round(elapsed / 1000))}s. @coordinator please check or intervene.`,
            );
          }
        } else {
          this.nudgedStalledWorkers.delete(member.name);
        }
      } else {
        this.nudgedStalledWorkers.delete(member.name);
        if (member.state === 'waiting') {
          waitingMembers.push(member);
          if (member.pendingMentions.length > 0) waitingWithPending.push(member);
        }
      }
    }

    if (anyWorking || waitingMembers.length === 0) return;

    const hasPendingStuck = waitingWithPending.some((m) => nowMs - m.lastProgressAt >= deadlockTimeoutMs);
    const hasUnacknowledgedWork =
      this.lastNonSystemBoardSeq > 0 && nowMs - this.lastBoardActivityAt >= deadlockTimeoutMs;

    if ((hasPendingStuck || hasUnacknowledgedWork) && this.lastDeadlockNudgeSeq !== this.lastNonSystemBoardSeq) {
      this.lastDeadlockNudgeSeq = this.lastNonSystemBoardSeq;
      const elapsedSec = Math.max(1, Math.round((nowMs - this.lastBoardActivityAt) / 1000));
      const names = waitingMembers.map((m) => `@${m.name}`).join(', ');
      this.postSystem(
        `Watchdog: possible swarm deadlock detected — no active workers for ${elapsedSec}s while ${names} are waiting. @coordinator please review.`,
      );
    }
  }

  public async diffWorker(name?: string): Promise<SwarmDiffResult[]> {
    if (!this.active) throw new Error('No active swarm. Start a swarm first.');

    if (name !== undefined) {
      const targetName = name.trim();
      const member = this.members.get(targetName);
      if (!member) throw new Error(`Worker "${targetName}" not found.`);
      return [await diffSwarmWorker(member)];
    }

    const results: SwarmDiffResult[] = [];
    for (const member of this.members.values()) {
      if (member.state !== 'killed' && member.workspaceMode !== 'inherit') {
        results.push(await diffSwarmWorker(member));
      }
    }
    return results;
  }

  public async mergeWorker(
    name: string,
    options?: {
      testCommand?: string;
      killAfter?: boolean;
      runTest?: MergeSwarmWorkerOptions['runTest'];
      summary?: string;
    },
  ): Promise<SwarmMergeResult> {
    const mergeFail = (
      summary: string,
      worker = name,
      backend: 'worktree' | 'zit' = 'worktree',
    ): SwarmMergeResult => ({ ok: false, worker, merged: false, backend, summary });

    if (!this.active) return mergeFail('No active swarm. Start a swarm first.');

    const member = this.members.get(name.trim());
    if (!member) return mergeFail(`Worker "${name}" not found.`);
    if (member.state === 'working') {
      return mergeFail(
        `Worker "${member.name}" is currently working. Wait until it finishes before merging.`,
        member.name,
        member.zitInfo || member.workspaceMode === 'zit' ? 'zit' : 'worktree',
      );
    }

    const result = await mergeSwarmWorker(member, this.options.workspaceRoot, {
      testCommand: options?.testCommand,
      runTest: options?.runTest,
      finishZit: this.finishZitWorkspace,
      summary: options?.summary,
    });

    if (result.conflicts?.length) {
      this.postSystem(`@coordinator @${member.name} Merge conflict landing ${member.name}: ${result.conflicts.join(', ')}`);
    }

    if (result.ok) {
      if (result.backend === 'zit') member.zitInfo = undefined;
      if (options?.killAfter !== false && member.state !== 'killed') {
        await this.executeAction({ action: 'kill', name: member.name }, 'coordinator');
      } else {
        this.persistRoster();
        this.notify();
      }
    }
    return result;
  }

  public stopWorker(name: string): boolean {
    const member = this.members.get(name);
    if (!member || member.state !== 'waiting') return false;
    member.state = 'stopped';
    member.updatedAt = this.nowIso();
    this.persistRoster();
    this.notify();
    return true;
  }

  public async waitForIdle(): Promise<void> {
    while (this.activeTurns.size > 0) await Promise.allSettled([...this.activeTurns]);
  }

  public post(author: string, body: string, kind: SwarmBoardPostKind = 'post'): SwarmBoardPost {
    this.boardSeq += 1;
    const mentions = parseSwarmMentions(body);
    const post: SwarmBoardPost = {
      id: `post-${this.boardSeq}`, seq: this.boardSeq, author, mentions, body, timestamp: this.nowIso(), kind,
    };
    pushBounded(this.board, post, MAX_SWARM_BOARD_POSTS);
    if (kind !== 'system') {
      this.lastBoardActivityAt = this.now();
      this.lastNonSystemBoardSeq = post.seq;
    }
    void this.store?.appendBoardPost(post);
    this.notify();

    if (!this.active) return post;
    if (author === 'user') this.coordinatorWakeups = 0;

    if (kind === 'system') {
      if (mentions.includes('coordinator')) this.deliverCoordinatorNotification(post);
      return post;
    }

    const targets = new Set<SwarmWorkerRecord>();
    if (mentions.includes('all')) {
      for (const member of this.members.values()) {
        if (member.state !== 'killed' && member.name !== author) targets.add(member);
      }
    }
    for (const mention of mentions) {
      if (mention === 'all' || mention === 'coordinator') continue;
      const member = this.members.get(mention);
      if (member && member.state !== 'killed' && member.name !== author) targets.add(member);
    }

    for (const target of targets) {
      if (author === 'user') {
        this.workerTurnCapBaseline.set(target.name, target.turnsCompleted);
        this.turnLimitNoticedWorkers.delete(target.name);
      } else if (this.isWorkerTurnLimitReached(target)) {
        this.notifyWorkerTurnLimitReached(target);
        continue;
      }

      pushBounded(target.pendingMentions, post, MAX_PENDING_MENTIONS);
      this.cachedSnapshot = null;
      if (target.state === 'waiting' || target.state === 'stopped') this.wakeWorker(target);
    }

    if (author !== 'coordinator' && (mentions.includes('coordinator') || mentions.includes('all'))) {
      this.enqueueCoordinatorNotification(post);
    }
    return post;
  }

  public async executeAction(input: SwarmActionInput, caller = 'coordinator'): Promise<SwarmActionResult> {
    if (!this.active) return this.fail(input.action, 'No active swarm. Start a swarm first.');
    switch (input.action) {
      case 'status': return this.handleStatus();
      case 'models': return this.handleModels(input);
      case 'add': return this.handleAdd(input, caller);
      case 'model': return this.handleModel(input, caller);
      case 'kill': return this.handleKill(input, caller);
      case 'title': return this.handleTitle(input, caller);
      case 'plan': return this.handlePlan(input, caller);
      case 'shutdown': return this.handleShutdown(caller);
      default: return this.fail(input.action, `Unknown swarm action "${String(input.action)}".`);
    }
  }

  private fail(action: SwarmActionInput['action'], summary: string): SwarmActionResult {
    return { ok: false, action, summary };
  }

  private ok(action: SwarmActionInput['action'], summary: string, data?: Record<string, unknown>): SwarmActionResult {
    return data ? { ok: true, action, summary, data } : { ok: true, action, summary };
  }

  private postSystem(body: string): SwarmBoardPost {
    return this.post('system', body, 'system');
  }

  private handleStatus(): SwarmActionResult {
    const snapshot = this.getSnapshot();
    const lines = [
      `Swarm "${snapshot.title}" (${snapshot.coordinatorProvider}/${snapshot.coordinatorModel}) — ${snapshot.members.length} member(s), ${snapshot.board.length} board post(s)`,
      ...(snapshot.members.length === 0
        ? ['No workers registered.']
        : snapshot.members.map(
            (m) =>
              `- ${m.name} [${m.state}] owner=${m.addedBy} model=${m.provider}/${m.model} workspace=${m.workspaceMode}(${m.workspacePath}) turns=${m.turnsCompleted} pending=${m.pendingMentions}`,
          )),
    ];
    return this.ok('status', lines.join('\n'), {
      title: snapshot.title, members: snapshot.members, boardCount: snapshot.board.length,
    });
  }

  private handleModels(input: SwarmActionInput): SwarmActionResult {
    const models = this.getAvailableModels(Boolean(input.all), this.coordinatorProvider);
    const lines = models.map((c) =>
      c.displayName ? `- ${c.provider}/${c.model} (${c.displayName})` : `- ${c.provider}/${c.model}`,
    );
    return this.ok(
      'models',
      lines.length > 0 ? `Available models (${models.length}):\n${lines.join('\n')}` : 'No models available.',
      { models },
    );
  }

  private async handleAdd(input: SwarmActionInput, caller: string): Promise<SwarmActionResult> {
    const baseName = input.name?.trim() ?? '';
    if (!baseName) return this.fail('add', 'Worker name is required.');
    if (input.n !== undefined && (!Number.isInteger(input.n) || input.n < 1)) {
      return this.fail('add', 'Parameter "n" must be a positive integer.');
    }

    const baseBrief = input.brief?.trim() ?? '';
    const specs: Array<{ name: string; brief: string }> =
      input.tasks?.length
        ? input.tasks.map((t, i) => {
            const taskText = t.trim();
            return {
              name: `${baseName}-${i + 1}`,
              brief: baseBrief && taskText ? `${baseBrief}\n\nAssigned task: ${taskText}` : taskText || baseBrief,
            };
          })
        : input.n && input.n > 1
          ? Array.from({ length: input.n }, (_, i) => ({ name: `${baseName}-${i + 1}`, brief: baseBrief }))
          : [{ name: baseName, brief: baseBrief }];

    for (const spec of specs) {
      const nameError = validateSwarmWorkerName(spec.name);
      if (nameError) return this.fail('add', nameError);
      if (this.members.has(spec.name)) {
        return this.fail('add', `Worker name "${spec.name}" already exists in this swarm.`);
      }
    }

    let forkedHistory: LLMMessage[] = [];
    if (input.fork) {
      const forkSource = input.fork.trim();
      if (forkSource === 'coordinator') {
        forkedHistory = cloneHistory(this.options.getCoordinatorHistory?.() ?? []);
      } else {
        const sourceMember = this.members.get(forkSource);
        if (!sourceMember) return this.fail('add', `Cannot fork from unknown member "${forkSource}".`);
        forkedHistory = cloneHistory(sourceMember.conversationHistory);
      }
    }

    const callerMember = caller === 'coordinator' ? undefined : this.members.get(caller);
    const defaultProvider = callerMember?.provider ?? this.coordinatorProvider;
    const defaultModel = callerMember?.model ?? this.coordinatorModel;
    const resolvedModel = input.model?.trim()
      ? this.resolveModelSelection(input.model.trim(), defaultProvider)
      : { provider: defaultProvider, model: defaultModel };

    const requestedMode: SwarmWorkspaceMode = input.workspace ?? 'inherit';
    const useZit = requestedMode === 'zit' || (this.preferZit && (requestedMode === 'share' || requestedMode === 'branch'));
    const effectiveMode: SwarmWorkspaceMode = useZit ? 'zit' : requestedMode;
    const callerWorkspacePath = callerMember?.workspacePath ?? this.options.workspaceRoot;

    const created: SwarmWorkerRecord[] = [];
    for (const spec of specs) {
      let workspacePath = callerWorkspacePath;
      let worktreeInfo: SessionWorktreeInfo | undefined;
      let zitInfo: SessionZitInfo | undefined;

      if (useZit) {
        zitInfo = await Promise.resolve(
          this.provisionZitWorkspace({ name: spec.name, cwd: callerWorkspacePath, intent: spec.brief || spec.name }),
        );
        workspacePath = zitInfo.workspacePath;
      } else if (effectiveMode === 'share' || effectiveMode === 'branch') {
        const provisioned = await this.provisionWorkspace({
          name: spec.name, mode: effectiveMode, cwd: callerWorkspacePath, swarmId: this.id,
        });
        workspacePath = provisioned.workspacePath;
        worktreeInfo = provisioned.worktreeInfo;
      }

      const nowMs = this.now();
      const timestamp = new Date(nowMs).toISOString();
      const record: SwarmWorkerRecord = {
        name: spec.name, addedBy: caller, provider: resolvedModel.provider, model: resolvedModel.model,
        state: 'waiting', workspaceMode: effectiveMode, workspacePath,
        ...(worktreeInfo ? { worktreeInfo } : {}),
        ...(zitInfo ? { zitInfo } : {}),
        runId: randomUUID(), conversationHistory: cloneHistory(forkedHistory), pendingMentions: [],
        activeAbortController: null, turnsCompleted: 0, tokensUsed: 0, costUsd: 0,
        lastProgressAt: nowMs, liveEvents: [], createdAt: timestamp, updatedAt: timestamp,
      };

      this.members.set(record.name, record);
      this.registerAgentRun(record, spec.brief || `Swarm worker ${record.name}`);
      if (record.conversationHistory.length > 0) {
        void this.store?.saveWorkerHistory(record.name, record.conversationHistory);
      }
      created.push(record);
    }

    this.persistRoster();
    this.notify();

    for (let i = 0; i < created.length; i += 1) {
      if (specs[i]!.brief) this.post(caller, `@${created[i]!.name} ${specs[i]!.brief}`, 'brief');
    }

    const names = created.map((w) => w.name);
    return this.ok(
      'add',
      `Added ${names.join(', ')} (${resolvedModel.provider}/${resolvedModel.model}, workspace=${effectiveMode}).`,
      { names, provider: resolvedModel.provider, model: resolvedModel.model, workspaceMode: effectiveMode },
    );
  }

  private resolveModelTargets(caller: string, targetName: string | undefined): SwarmWorkerRecord[] | string {
    if (!targetName || targetName === caller) {
      const selfMember = this.members.get(caller);
      return selfMember ? [selfMember] : `Unknown worker "${caller}".`;
    }
    if (targetName === 'all') {
      const targets = [...this.members.values()].filter((m) => m.state !== 'killed' && this.canManage(caller, m, true));
      return targets.length > 0 ? targets : 'No live workers managed by caller to switch.';
    }
    const exact = this.members.get(targetName);
    if (exact) return this.assertCanManage(caller, exact, true, 'switch model for') ?? [exact];

    const groupPattern = new RegExp(`^${escapeRegExp(targetName)}-\\d+$`);
    const matched = [...this.members.values()].filter((m) => groupPattern.test(m.name));
    if (matched.length === 0) return `No worker or group named "${targetName}" found.`;
    const owned = matched.filter((m) => this.canManage(caller, m, true));
    if (owned.length === 0) return `Permission denied: "${caller}" does not own any workers in group "${targetName}".`;
    const liveOwned = owned.filter((m) => m.state !== 'killed');
    return liveOwned.length > 0 ? liveOwned : `All workers in group "${targetName}" are killed.`;
  }

  private async handleModel(input: SwarmActionInput, caller: string): Promise<SwarmActionResult> {
    const requestedModel = input.model?.trim();
    if (!requestedModel) return this.fail('model', 'Target model is required.');

    const targetName = input.name?.trim();
    if (caller === 'coordinator' && (!targetName || targetName === 'coordinator')) {
      const resolved = this.resolveModelSelection(requestedModel, this.coordinatorProvider);
      this.coordinatorProvider = resolved.provider;
      this.coordinatorModel = resolved.model;
      await this.options.onCoordinatorModelChange?.(resolved.provider, resolved.model);
      this.persistRoster();
      this.postSystem(`Coordinator switched model to ${resolved.provider}/${resolved.model}.`);
      return this.ok('model', `Switched coordinator to ${resolved.provider}/${resolved.model}.`, {
        target: 'coordinator', provider: resolved.provider, model: resolved.model,
      });
    }

    const targets = this.resolveModelTargets(caller, targetName);
    if (typeof targets === 'string') return this.fail('model', targets);

    const blocked = targets.filter((m) => m.state === 'working' || m.state === 'killed');
    if (blocked.length > 0) {
      return this.fail(
        'model',
        `Cannot switch model for worker(s) in non-idle state: ${blocked.map((m) => `${m.name} (${m.state})`).join(', ')}.`,
      );
    }

    let lastResolved = { provider: this.coordinatorProvider, model: requestedModel };
    for (const member of targets) {
      lastResolved = this.resolveModelSelection(requestedModel, member.provider);
      this.applyMemberModel(member, lastResolved);
    }

    this.persistRoster();
    const switchedNames = targets.map((m) => m.name);
    const summary = `Switched ${switchedNames.join(', ')} to ${lastResolved.provider}/${lastResolved.model}.`;
    this.postSystem(summary);

    for (const member of targets) {
      if (member.pendingMentions.length > 0) this.wakeWorker(member);
    }
    return this.ok('model', summary, { names: switchedNames, provider: lastResolved.provider, model: lastResolved.model });
  }

  private async handleKill(input: SwarmActionInput, caller: string): Promise<SwarmActionResult> {
    const targetName = input.name?.trim();
    if (!targetName) return this.fail('kill', 'Worker name is required.');

    const member = this.members.get(targetName);
    if (!member) return this.fail('kill', `Worker "${targetName}" not found.`);

    const denial = this.assertCanManage(caller, member, false, 'kill');
    if (denial) return this.fail('kill', denial);
    if (member.state === 'killed') return this.fail('kill', `Worker "${member.name}" is already killed.`);

    member.state = 'killed';
    member.updatedAt = this.nowIso();
    const { worktree, zit } = this.detachMemberResources(member);
    if (worktree) await this.cleanupWorkspace(worktree);
    if (zit) await Promise.resolve(this.finishZitWorkspace(zit, 'Swarm worker killed')).catch(() => undefined);

    this.nudgedStalledWorkers.delete(member.name);
    this.workerTurnCapBaseline.delete(member.name);
    this.turnLimitNoticedWorkers.delete(member.name);
    this.finishAgentRun(member.runId, 'cancelled', `Killed by ${caller}`);

    if (this.members.size > 0 && [...this.members.values()].every((e) => e.state === 'killed')) {
      this.stopWatchdog();
      this.clearCoordinatorCoalesce();
      this.active = false;
    }

    this.persistRoster();
    this.postSystem(`Worker ${member.name} was killed by ${caller}.`);

    if (this.active && this.pendingCoordinatorPosts.length > 0 && this.hasSwarmConverged()) {
      this.flushCoordinatorNotifications();
    }
    return this.ok('kill', `Killed worker "${member.name}".`, { name: member.name });
  }

  private handleTitle(input: SwarmActionInput, caller: string): SwarmActionResult {
    const denied = this.requireCoordinator(caller, 'title', 'change the swarm title');
    if (denied) return denied;
    const nextTitle = input.title?.trim();
    if (!nextTitle) return this.fail('title', 'Swarm title is required.');

    this.title = nextTitle;
    this.persistRoster();
    this.notify();
    return this.ok('title', `Updated swarm title to "${this.title}".`, { title: this.title });
  }

  private handlePlan(input: SwarmActionInput, caller: string): SwarmActionResult {
    const denied = this.requireCoordinator(caller, 'plan', 'update the swarm plan');
    if (denied) return denied;
    const plan = input.plan;
    if (
      !plan || !plan.goal || typeof plan.goal.title !== 'string' || typeof plan.goal.line !== 'string'
      || !plan.tasks || typeof plan.tasks !== 'object' || !Array.isArray(plan.threads)
    ) {
      return this.fail('plan', 'A valid plan with goal, tasks, and threads is required.');
    }

    this.setPlan(plan);
    const taskCount = Object.keys(this.plan!.tasks).length;
    const threadCount = this.plan!.threads.length;
    return this.ok(
      'plan',
      `Updated swarm plan "${this.plan!.goal.title}" (${taskCount} task(s), ${threadCount} thread(s)).`,
      { plan: this.plan },
    );
  }

  private async handleShutdown(caller: string): Promise<SwarmActionResult> {
    const denied = this.requireCoordinator(caller, 'shutdown', 'shut down the swarm');
    if (denied) return denied;
    const title = this.title;
    const memberCount = this.members.size;
    await this.shutdown();
    return this.ok('shutdown', `Shut down swarm "${title}" (${memberCount} member(s) cleaned up).`, {
      title, memberCount,
    });
  }

  private requireCoordinator(
    caller: string,
    action: SwarmActionInput['action'],
    verb: string,
  ): SwarmActionResult | null {
    return caller === 'coordinator' ? null : this.fail(action, `Permission denied: only the coordinator can ${verb}.`);
  }

  private canManage(caller: string, member: SwarmWorkerRecord, allowSelf: boolean): boolean {
    return caller === 'coordinator' || member.addedBy === caller || (allowSelf && member.name === caller);
  }

  private assertCanManage(caller: string, member: SwarmWorkerRecord, allowSelf: boolean, verb: string): string | null {
    return this.canManage(caller, member, allowSelf)
      ? null
      : `Permission denied: "${caller}" cannot ${verb} "${member.name}" (owned by "${member.addedBy}").`;
  }

  private applyMemberModel(member: SwarmWorkerRecord, resolved: { provider: string; model: string }): void {
    member.provider = resolved.provider;
    member.model = resolved.model;
    member.updatedAt = this.nowIso();
    this.options.agentRunStore?.progress(member.runId, { provider: resolved.provider, model: resolved.model });
  }

  private detachMemberResources(member: SwarmWorkerRecord): {
    worktree?: SessionWorktreeInfo;
    zit?: SessionZitInfo;
  } {
    member.activeAbortController?.abort();
    member.activeAbortController = null;
    member.pendingMentions.length = 0;
    const worktree =
      member.workspaceMode === 'share' || member.workspaceMode === 'branch' ? member.worktreeInfo : undefined;
    const zit = member.zitInfo;
    member.worktreeInfo = undefined;
    member.zitInfo = undefined;
    return { worktree, zit };
  }

  private getAvailableModels(all: boolean, provider: string): SwarmModelChoice[] {
    return this.options.listModels
      ? this.options.listModels({ all, provider })
      : defaultListModels({ all, provider }, this.coordinatorProvider, this.coordinatorModel);
  }

  private resolveModelSelection(requested: string, defaultProvider: string): { provider: string; model: string } {
    const normalized = requested.trim();
    const lower = normalized.toLowerCase();
    const catalog = this.getAvailableModels(true, defaultProvider);

    const matched =
      catalog.find((e) => e.provider === defaultProvider && e.model === normalized)
      ?? catalog.find((e) => e.model === normalized)
      ?? catalog.find((e) => `${e.provider}/${e.model}` === normalized)
      ?? catalog.find((e) => e.displayName?.toLowerCase() === lower);
    if (matched) return { provider: matched.provider, model: matched.model };

    const slashIndex = normalized.indexOf('/');
    if (slashIndex > 0) {
      const prefix = normalized.slice(0, slashIndex);
      const rest = normalized.slice(slashIndex + 1);
      if (rest && catalog.some((e) => e.provider === prefix)) return { provider: prefix, model: rest };
    }
    return { provider: defaultProvider, model: normalized };
  }

  private wakeWorker(member: SwarmWorkerRecord): void {
    if (!this.active || member.state === 'killed' || member.state === 'working' || member.pendingMentions.length === 0) {
      return;
    }
    if (this.enforceTurnLimitForWorker(member)) {
      member.pendingMentions.length = 0;
      this.cachedSnapshot = null;
      return;
    }
    if (this.enforceBudgetForWorker(member)) return;

    const turnPromise = this.runWorkerLoop(member).finally(() => this.activeTurns.delete(turnPromise));
    this.activeTurns.add(turnPromise);
  }

  private touchProgress(member: SwarmWorkerRecord): void {
    const nowMs = this.now();
    member.lastProgressAt = nowMs;
    member.updatedAt = new Date(nowMs).toISOString();
  }

  private async runWorkerLoop(member: SwarmWorkerRecord): Promise<void> {
    while (this.active && member.state !== 'killed' && member.pendingMentions.length > 0) {
      if (this.enforceTurnLimitForWorker(member)) {
        member.pendingMentions.length = 0;
        this.cachedSnapshot = null;
        break;
      }
      if (this.enforceBudgetForWorker(member)) break;

      const batch = member.pendingMentions.splice(0);
      const controller = new AbortController();
      member.activeAbortController = controller;
      member.state = 'working';
      member.lastError = undefined;
      member.lastActivity = 'working';
      this.touchProgress(member);
      this.nudgedStalledWorkers.delete(member.name);
      this.options.agentRunStore?.progress(member.runId, { status: 'running', activity: 'working' });
      this.notify();

      let retriedWithFallback = false;
      for (;;) {
        try {
          const result = await this.options.workerExecutor({
            worker: member,
            mentions: batch,
            recentBoard: this.board.slice(-20),
            swarmTitle: this.title,
            signal: controller.signal,
            executeSwarmAction: (actionInput, actionCaller) => this.executeAction(actionInput, actionCaller),
            postToBoard: (postAuthor, postBody) => this.post(postAuthor, postBody, 'post'),
            onProgress: (activity) => {
              if (member.state !== 'working') return;
              member.lastActivity = activity;
              this.touchProgress(member);
              this.nudgedStalledWorkers.delete(member.name);
              this.options.agentRunStore?.progress(member.runId, { activity });
              this.notify();
            },
            onWorkerEvent: (event) => {
              if (member.state === 'working') this.recordWorkerEvent(member.name, event);
            },
          });

          if (member.activeAbortController === controller) member.activeAbortController = null;
          if (!this.active || this.isKilled(member)) break;

          const turnTokens = Math.max(0, result.tokensUsed);
          member.conversationHistory = cloneHistory(result.history);
          member.tokensUsed += turnTokens;
          member.costUsd += this.estimateCostUsd(member.provider, member.model, turnTokens);
          member.turnsCompleted += 1;
          member.lastActivity = undefined;
          this.touchProgress(member);
          this.cachedSnapshot = null;

          void this.store?.saveWorkerHistory(member.name, member.conversationHistory);
          this.persistRoster();

          if (!result.postedToBoard && result.response.trim()) {
            this.post(member.name, result.response.trim(), 'post');
          }
          this.enforceBudgetForWorker(member);
          break;
        } catch (error) {
          if (!this.active || this.isKilled(member)) {
            if (member.activeAbortController === controller) member.activeAbortController = null;
            break;
          }

          if (
            !retriedWithFallback && !controller.signal.aborted
            && isQuotaOrRateLimitError(error) && this.tryApplyFallbackModel(member)
          ) {
            retriedWithFallback = true;
            this.touchProgress(member);
            continue;
          }

          if (member.activeAbortController === controller) member.activeAbortController = null;
          const errorMessage = error instanceof Error ? error.message : String(error);
          member.lastError = errorMessage;
          member.lastActivity = undefined;
          this.touchProgress(member);
          this.cachedSnapshot = null;
          this.persistRoster();

          if (!controller.signal.aborted) {
            this.post(member.name, `@${member.addedBy} Error during turn: ${errorMessage}`, 'status');
          }
          break;
        }
      }

      if (this.active && !this.isKilled(member)) {
        member.state = 'waiting';
        member.updatedAt = this.nowIso();
        this.options.agentRunStore?.progress(member.runId, { status: 'pending', activity: 'waiting' });
        this.persistRoster();
        this.notify();
      }
    }

    if (this.active && this.pendingCoordinatorPosts.length > 0 && this.hasSwarmConverged()) {
      this.flushCoordinatorNotifications();
    }
  }

  private isWorkerTurnLimitReached(member: SwarmWorkerRecord): boolean {
    return member.turnsCompleted - (this.workerTurnCapBaseline.get(member.name) ?? 0) >= this.maxTurnsPerWorker;
  }

  private enforceTurnLimitForWorker(member: SwarmWorkerRecord): boolean {
    if (member.pendingMentions.some((post) => post.author === 'user')) {
      this.workerTurnCapBaseline.set(member.name, member.turnsCompleted);
      this.turnLimitNoticedWorkers.delete(member.name);
      return false;
    }
    if (!this.isWorkerTurnLimitReached(member)) return false;
    this.notifyWorkerTurnLimitReached(member);
    return true;
  }

  private notifyWorkerTurnLimitReached(member: SwarmWorkerRecord): void {
    if (this.turnLimitNoticedWorkers.has(member.name)) return;
    this.turnLimitNoticedWorkers.add(member.name);
    this.postSystem(
      `@coordinator Worker ${member.name} reached its turn limit (${this.maxTurnsPerWorker} turns). Please synthesize results or kill ${member.name}.`,
    );
  }

  private hasSwarmConverged(): boolean {
    for (const member of this.members.values()) {
      if (member.state !== 'killed' && (member.state === 'working' || member.pendingMentions.length > 0)) return false;
    }
    return true;
  }

  private enqueueCoordinatorNotification(post: SwarmBoardPost): void {
    this.pendingCoordinatorPosts.push(post);
    if (this.coordinatorCoalesceMs <= 0 || this.hasSwarmConverged()) {
      this.flushCoordinatorNotifications();
      return;
    }
    if (this.coordinatorCoalesceTimer === null) {
      this.coordinatorCoalesceTimer = setTimeout(() => {
        this.coordinatorCoalesceTimer = null;
        this.flushCoordinatorNotifications();
      }, this.coordinatorCoalesceMs);
      this.coordinatorCoalesceTimer.unref?.();
    }
  }

  private flushCoordinatorNotifications(): void {
    if (this.coordinatorCoalesceTimer !== null) {
      clearTimeout(this.coordinatorCoalesceTimer);
      this.coordinatorCoalesceTimer = null;
    }
    if (this.pendingCoordinatorPosts.length === 0) return;

    const posts = this.pendingCoordinatorPosts.splice(0);
    if (!this.active || !this.options.onCoordinatorNotification) return;

    const converged = this.hasSwarmConverged();
    const withFooter = (body: string): string => (converged ? `${body}\n\n${SWARM_CONVERGENCE_FOOTER}` : body);
    const last = posts[posts.length - 1]!;
    const payload: SwarmBoardPost =
      posts.length === 1
        ? { ...last, mentions: [...last.mentions], body: withFooter(last.body) }
        : {
            id: last.id,
            seq: last.seq,
            author: [...new Set(posts.map((p) => p.author))].join(', '),
            mentions: [...new Set(posts.flatMap((p) => p.mentions))],
            body: withFooter(posts.map((p) => `[${p.author}] ${p.body}`).join('\n\n')),
            timestamp: last.timestamp,
            kind: last.kind,
          };

    this.deliverCoordinatorNotification(payload);
  }

  private deliverCoordinatorNotification(post: SwarmBoardPost): void {
    if (!this.active || !this.options.onCoordinatorNotification || this.coordinatorWakeups >= this.maxCoordinatorWakeups) {
      return;
    }
    this.coordinatorWakeups += 1;
    this.options.onCoordinatorNotification(post);
  }

  private clearCoordinatorCoalesce(): void {
    if (this.coordinatorCoalesceTimer !== null) {
      clearTimeout(this.coordinatorCoalesceTimer);
      this.coordinatorCoalesceTimer = null;
    }
    this.pendingCoordinatorPosts.length = 0;
  }

  private resetTransientState(): void {
    this.lastDeadlockNudgeSeq = -1;
    this.nudgedStalledWorkers.clear();
    this.workerTurnCapBaseline.clear();
    this.turnLimitNoticedWorkers.clear();
    this.coordinatorWakeups = 0;
    this.clearCoordinatorCoalesce();
  }

  private clearSwarmState(): void {
    this.members.clear();
    this.board.length = 0;
    this.boardSeq = 0;
    this.plan = undefined;
    this.resetTransientState();
  }

  private tryApplyFallbackModel(member: SwarmWorkerRecord): boolean {
    const fallback = this.options.fallbackModel;
    const modelName = fallback?.model.trim();
    if (!fallback || !modelName) return false;

    const resolved = fallback.provider
      ? { provider: fallback.provider, model: modelName }
      : this.resolveModelSelection(modelName, member.provider);
    if (member.provider === resolved.provider && member.model === resolved.model) return false;

    const previous = `${member.provider}/${member.model}`;
    this.applyMemberModel(member, resolved);
    this.persistRoster();
    this.postSystem(
      `Worker @${member.name} hit rate limit/quota on ${previous}; auto-switched to ${resolved.provider}/${resolved.model} and retrying.`,
    );
    return true;
  }

  private checkBudgetExceeded(member: SwarmWorkerRecord): string | null {
    const b = this.budget;
    if (!b) return null;
    if (b.perWorkerMaxTokens !== undefined && member.tokensUsed >= b.perWorkerMaxTokens) {
      return `worker token limit (${member.tokensUsed}/${b.perWorkerMaxTokens})`;
    }
    if (b.perWorkerMaxCostUsd !== undefined && member.costUsd >= b.perWorkerMaxCostUsd) {
      return `worker cost limit ($${member.costUsd.toFixed(4)}/$${b.perWorkerMaxCostUsd.toFixed(4)})`;
    }
    if (b.maxTokens === undefined && b.maxCostUsd === undefined) return null;

    let totalTokensUsed = 0;
    let totalCostUsd = 0;
    for (const m of this.members.values()) {
      totalTokensUsed += m.tokensUsed;
      totalCostUsd += m.costUsd;
    }
    if (b.maxTokens !== undefined && totalTokensUsed >= b.maxTokens) {
      return `swarm token limit (${totalTokensUsed}/${b.maxTokens})`;
    }
    if (b.maxCostUsd !== undefined && totalCostUsd >= b.maxCostUsd) {
      return `swarm cost limit ($${totalCostUsd.toFixed(4)}/$${b.maxCostUsd.toFixed(4)})`;
    }
    return null;
  }

  private enforceBudgetForWorker(member: SwarmWorkerRecord): boolean {
    const reason = this.checkBudgetExceeded(member);
    if (!reason) {
      if (member.budgetExceeded) {
        member.budgetExceeded = false;
        this.cachedSnapshot = null;
      }
      return false;
    }
    if (!member.budgetExceeded) {
      member.budgetExceeded = true;
      member.updatedAt = this.nowIso();
      this.persistRoster();
      this.postSystem(
        `Budget exceeded for @${member.name}: ${reason}. @coordinator increase budget or stop workers to continue.`,
      );
    }
    return true;
  }

  private maybeStartWatchdog(): void {
    if (this.options.watchdog && this.options.watchdog.enabled !== false) this.startWatchdog();
  }

  private persistRoster(): void {
    if (!this.store || !this.id) return;
    void this.store.saveRoster({
      id: this.id, title: this.title,
      coordinatorProvider: this.coordinatorProvider, coordinatorModel: this.coordinatorModel,
      boardSeq: this.boardSeq,
      ...(this.budget ? { budget: { ...this.budget } } : {}),
      ...(this.preferZit ? { defaultZit: true } : {}),
      members: [...this.members.values()].map(serializeWorkerForRoster),
    });
  }

  private isKilled(member: SwarmWorkerRecord): boolean {
    return member.state === 'killed';
  }

  private registerAgentRun(member: SwarmWorkerRecord, task: string): void {
    const store = this.options.agentRunStore;
    if (!store) return;

    store.start({
      id: member.runId, source: 'team', name: member.name, task,
      workspaceRoot: member.workspacePath, provider: member.provider, model: member.model,
      agentType: 'swarm-worker',
    });

    this.runCleanups.set(member.runId, [
      store.registerMessage(member.runId, (message) => {
        if (!this.active || member.state === 'killed') return false;
        this.post('user', `@${member.name} ${message}`, 'post');
        return true;
      }),
      store.registerCancel(member.runId, async () => {
        await this.executeAction({ action: 'kill', name: member.name }, 'coordinator');
      }),
    ]);
  }

  private finishAgentRun(runId: string, status: 'completed' | 'cancelled' | 'failed', result?: string): void {
    const disposers = this.runCleanups.get(runId);
    if (disposers) {
      for (const dispose of disposers) dispose();
      this.runCleanups.delete(runId);
    }
    this.options.agentRunStore?.finish(runId, { status, result });
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private notify(): void {
    this.updatedAt = this.now();
    this.cachedSnapshot = null;
    if (this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
