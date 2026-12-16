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
import {
  diffSwarmWorker,
  mergeSwarmWorker,
  type MergeSwarmWorkerOptions,
} from './SwarmWorktreeLanding.js';
import type { SwarmWorkerExecutor } from './SwarmWorkerRunner.js';
import {
  MAX_SWARM_BOARD_POSTS,
  MAX_SWARM_WORKER_EVENTS,
  parseSwarmMentions,
  validateSwarmWorkerName,
  type SwarmActionInput,
  type SwarmActionResult,
  type SwarmBoardPost,
  type SwarmBoardPostKind,
  type SwarmBudgetConfig,
  type SwarmDiffResult,
  type SwarmMemberSnapshot,
  type SwarmMergeResult,
  type SwarmModelChoice,
  type SwarmPlan,
  type SwarmSnapshot,
  type SwarmWatchdogConfig,
  type SwarmWorkerEvent,
  type SwarmWorkerRecord,
  type SwarmWorkspaceMode,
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
  provisionZitWorkspace?: (
    input: SwarmZitProvisionInput,
  ) => SessionZitInfo | Promise<SessionZitInfo>;
  finishZitWorkspace?: (
    info: SessionZitInfo,
    summary?: string,
  ) => SessionZitRecordResult | Promise<SessionZitRecordResult>;
  watchdog?: SwarmWatchdogConfig;
  fallbackModel?: SwarmFallbackModelConfig;
  budget?: SwarmBudgetConfig;
  maxTurnsPerWorker?: number;
  coordinatorCoalesceMs?: number;
  maxCoordinatorWakeups?: number;
  estimateCostUsd?: (provider: string, model: string, tokens: number) => number;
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

export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const record = err as Record<string, unknown>;
    if (record.status === 429 || record.statusCode === 429 || record.code === 429) {
      return true;
    }
    if (
      typeof record.code === 'string'
      && /rate[\s_-]?limit|resource_exhausted|quota|429/i.test(record.code)
    ) {
      return true;
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate[\s_-]?limit|quota|too many requests|resource_exhausted|overloaded/i.test(
    message,
  );
}

export function defaultEstimateCostUsd(
  _provider: string,
  model: string,
  tokens: number,
): number {
  const safeTokens = Math.max(0, tokens);
  const lower = model.toLowerCase();
  let usdPerMillion = 3;
  if (/opus|\bo1\b|\bo3\b|\bpro\b/.test(lower)) {
    usdPerMillion = 15;
  } else if (/sonnet|gpt-4o|gpt-5/.test(lower)) {
    usdPerMillion = 5;
  } else if (/haiku|mini|flash|nano|lite/.test(lower)) {
    usdPerMillion = 0.5;
  }
  return (safeTokens / 1_000_000) * usdPerMillion;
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

function defaultProvisionZitWorkspace(input: SwarmZitProvisionInput): SessionZitInfo {
  return prepareSessionZit({
    cwd: input.cwd,
    zit: input.intent,
  });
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
  private readonly provisionWorkspace: (
    input: SwarmWorkspaceProvisionInput,
  ) => Promise<SwarmWorkspaceProvisionResult>;
  private readonly cleanupWorkspace: (info: SessionWorktreeInfo) => Promise<string | void>;
  private readonly provisionZitWorkspace: (
    input: SwarmZitProvisionInput,
  ) => SessionZitInfo | Promise<SessionZitInfo>;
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
    this.provisionZitWorkspace = options.provisionZitWorkspace ?? defaultProvisionZitWorkspace;
    this.finishZitWorkspace = options.finishZitWorkspace ?? finishSessionZit;
    this.estimateCostUsd = options.estimateCostUsd ?? defaultEstimateCostUsd;
    this.maxTurnsPerWorker =
      options.maxTurnsPerWorker !== undefined && Number.isFinite(options.maxTurnsPerWorker)
        ? Math.max(1, Math.floor(options.maxTurnsPerWorker))
        : DEFAULT_MAX_TURNS_PER_WORKER;
    this.coordinatorCoalesceMs =
      options.coordinatorCoalesceMs !== undefined && Number.isFinite(options.coordinatorCoalesceMs)
        ? Math.max(0, Math.floor(options.coordinatorCoalesceMs))
        : DEFAULT_COORDINATOR_COALESCE_MS;
    this.maxCoordinatorWakeups =
      options.maxCoordinatorWakeups !== undefined && Number.isFinite(options.maxCoordinatorWakeups)
        ? Math.max(1, Math.floor(options.maxCoordinatorWakeups))
        : DEFAULT_MAX_COORDINATOR_WAKEUPS;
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
    this.members.clear();
    this.board.length = 0;
    this.boardSeq = 0;
    this.plan = undefined;
    this.lastBoardActivityAt = this.now();
    this.lastNonSystemBoardSeq = 0;
    this.lastDeadlockNudgeSeq = -1;
    this.nudgedStalledWorkers.clear();
    this.workerTurnCapBaseline.clear();
    this.turnLimitNoticedWorkers.clear();
    this.coordinatorWakeups = 0;
    this.clearCoordinatorCoalesce();
    void this.store?.clear();
    this.persistRoster();
    this.maybeStartWatchdog();
    this.notify();
    return this.getSnapshot();
  }

  public async restore(): Promise<boolean> {
    if (!this.store) {
      return false;
    }
    const saved = await this.store.restore(this.options.workspaceRoot);
    if (!saved) {
      return false;
    }

    this.stopWatchdog();
    this.active = true;
    this.id = saved.id;
    this.title = saved.title;
    this.coordinatorProvider = saved.coordinatorProvider;
    this.coordinatorModel = saved.coordinatorModel;
    this.boardSeq = saved.boardSeq;
    this.budget = saved.budget ? { ...saved.budget } : this.budget;
    this.plan = saved.plan
      ? {
          goal: { ...saved.plan.goal },
          tasks: { ...saved.plan.tasks },
          threads: saved.plan.threads.map((t) => ({ ...t, tasks: [...t.tasks] })),
        }
      : undefined;

    this.board.length = 0;
    for (const post of saved.board.slice(-MAX_SWARM_BOARD_POSTS)) {
      this.board.push({ ...post, mentions: [...post.mentions] });
    }

    this.members.clear();
    for (const member of saved.members) {
      this.members.set(member.name, member);
      if (member.state !== 'killed') {
        this.registerAgentRun(member, `Restored swarm worker ${member.name}`);
      }
    }

    this.lastBoardActivityAt = this.now();
    const lastNonSystem = [...this.board].reverse().find((p) => p.kind !== 'system');
    this.lastNonSystemBoardSeq = lastNonSystem?.seq ?? 0;
    this.lastDeadlockNudgeSeq = -1;
    this.nudgedStalledWorkers.clear();
    this.workerTurnCapBaseline.clear();
    this.turnLimitNoticedWorkers.clear();
    this.coordinatorWakeups = 0;
    this.clearCoordinatorCoalesce();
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
      if (member.zitInfo) {
        zitToClean.push(member.zitInfo);
        member.zitInfo = undefined;
      }
    }

    if (this.activeTurns.size > 0) {
      await Promise.allSettled([...this.activeTurns]);
    }

    if (worktreesToClean.length > 0) {
      await Promise.allSettled(worktreesToClean.map((info) => this.cleanupWorkspace(info)));
    }

    if (zitToClean.length > 0) {
      await Promise.allSettled(
        zitToClean.map((info) =>
          Promise.resolve(this.finishZitWorkspace(info, 'Swarm shut down')).catch(() => undefined),
        ),
      );
    }

    this.members.clear();
    this.board.length = 0;
    this.boardSeq = 0;
    this.plan = undefined;
    this.nudgedStalledWorkers.clear();
    this.workerTurnCapBaseline.clear();
    this.turnLimitNoticedWorkers.clear();
    this.coordinatorWakeups = 0;
    this.clearCoordinatorCoalesce();
    this.notify();
    this.listeners.clear();
  }

  public getSnapshot(): SwarmSnapshot {
    const members: SwarmMemberSnapshot[] = [];
    let totalTokensUsed = 0;
    let totalCostUsd = 0;

    for (const member of this.members.values()) {
      totalTokensUsed += member.tokensUsed;
      totalCostUsd += member.costUsd;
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
        costUsd: member.costUsd,
        pendingMentions: member.pendingMentions.length,
        liveEvents: member.liveEvents.map((e) => ({ ...e })),
        ...(member.budgetExceeded ? { budgetExceeded: true } : {}),
        ...(member.zitInfo ? { zitWorkspaceId: member.zitInfo.workspaceId } : {}),
        ...(member.lastActivity !== undefined ? { lastActivity: member.lastActivity } : {}),
        ...(member.lastError !== undefined ? { lastError: member.lastError } : {}),
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      });
    }

    const swarmBudgetExceeded = this.isSwarmBudgetExceeded(totalTokensUsed, totalCostUsd);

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
      totalTokensUsed,
      totalCostUsd,
      ...(this.budget ? { budget: { ...this.budget } } : {}),
      ...(swarmBudgetExceeded ? { budgetExceeded: true } : {}),
      ...(this.preferZit ? { defaultZit: true } : {}),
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
    if (!member || member.state === 'killed') {
      return;
    }
    const nowMs = this.now();
    const fullEvent: SwarmWorkerEvent = {
      id: event.id ?? randomUUID(),
      timestamp: event.timestamp ?? new Date(nowMs).toISOString(),
      kind: event.kind,
      text: event.text,
    };
    pushBounded(member.liveEvents, fullEvent, MAX_SWARM_WORKER_EVENTS);
    member.lastProgressAt = nowMs;
    member.lastActivity = fullEvent.text;
    member.updatedAt = new Date(nowMs).toISOString();
    this.nudgedStalledWorkers.delete(name);
    this.notify();
  }

  public startWatchdog(): void {
    if (this.watchdogTimer !== null) {
      return;
    }
    const intervalMs =
      this.options.watchdog?.checkIntervalMs ?? DEFAULT_WATCHDOG_CHECK_INTERVAL_MS;
    const safeInterval = Math.max(10, intervalMs);
    this.watchdogTimer = setInterval(() => {
      this.runWatchdogCheck();
    }, safeInterval);
    this.watchdogTimer.unref?.();
  }

  public stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  public runWatchdogCheck(): void {
    if (!this.active) {
      return;
    }

    const nowMs = this.now();
    const stallTimeoutMs =
      this.options.watchdog?.stallTimeoutMs ?? DEFAULT_WATCHDOG_STALL_TIMEOUT_MS;
    const deadlockTimeoutMs =
      this.options.watchdog?.deadlockTimeoutMs ?? DEFAULT_WATCHDOG_DEADLOCK_TIMEOUT_MS;

    let anyWorking = false;
    const waitingWithPending: SwarmWorkerRecord[] = [];
    const waitingMembers: SwarmWorkerRecord[] = [];

    for (const member of this.members.values()) {
      if (member.state === 'working') {
        anyWorking = true;
        const elapsed = nowMs - member.lastProgressAt;
        if (elapsed >= stallTimeoutMs) {
          const lastNudgedProgress = this.nudgedStalledWorkers.get(member.name);
          if (lastNudgedProgress !== member.lastProgressAt) {
            this.nudgedStalledWorkers.set(member.name, member.lastProgressAt);
            const elapsedSec = Math.max(1, Math.round(elapsed / 1000));
            this.post(
              'system',
              `Watchdog: @${member.name} has made no progress for ${elapsedSec}s. @coordinator please check or intervene.`,
              'system',
            );
          }
        } else {
          this.nudgedStalledWorkers.delete(member.name);
        }
      } else {
        this.nudgedStalledWorkers.delete(member.name);
        if (member.state === 'waiting') {
          waitingMembers.push(member);
          if (member.pendingMentions.length > 0) {
            waitingWithPending.push(member);
          }
        }
      }
    }

    if (anyWorking || waitingMembers.length === 0) {
      return;
    }

    const hasPendingStuck = waitingWithPending.some(
      (member) => nowMs - member.lastProgressAt >= deadlockTimeoutMs,
    );
    const hasUnacknowledgedWork =
      this.lastNonSystemBoardSeq > 0
      && nowMs - this.lastBoardActivityAt >= deadlockTimeoutMs;

    if (
      (hasPendingStuck || hasUnacknowledgedWork)
      && this.lastDeadlockNudgeSeq !== this.lastNonSystemBoardSeq
    ) {
      this.lastDeadlockNudgeSeq = this.lastNonSystemBoardSeq;
      const elapsedSec = Math.max(
        1,
        Math.round((nowMs - this.lastBoardActivityAt) / 1000),
      );
      const names = waitingMembers.map((m) => `@${m.name}`).join(', ');
      this.post(
        'system',
        `Watchdog: possible swarm deadlock detected — no active workers for ${elapsedSec}s while ${names} are waiting. @coordinator please review.`,
        'system',
      );
    }
  }

  public async diffWorker(name?: string): Promise<SwarmDiffResult[]> {
    if (!this.active) {
      throw new Error('No active swarm. Start a swarm first.');
    }

    if (name !== undefined) {
      const targetName = name.trim();
      const member = this.members.get(targetName);
      if (!member) {
        throw new Error(`Worker "${targetName}" not found.`);
      }
      return [await diffSwarmWorker(member)];
    }

    const isolated = [...this.members.values()].filter(
      (member) => member.state !== 'killed' && member.workspaceMode !== 'inherit',
    );
    const results: SwarmDiffResult[] = [];
    for (const member of isolated) {
      results.push(await diffSwarmWorker(member));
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
    if (!this.active) {
      return {
        ok: false,
        worker: name,
        merged: false,
        backend: 'worktree',
        summary: 'No active swarm. Start a swarm first.',
      };
    }

    const member = this.members.get(name.trim());
    if (!member) {
      return {
        ok: false,
        worker: name,
        merged: false,
        backend: 'worktree',
        summary: `Worker "${name}" not found.`,
      };
    }

    if (member.state === 'working') {
      return {
        ok: false,
        worker: member.name,
        merged: false,
        backend: member.zitInfo || member.workspaceMode === 'zit' ? 'zit' : 'worktree',
        summary: `Worker "${member.name}" is currently working. Wait until it finishes before merging.`,
      };
    }

    const result = await mergeSwarmWorker(member, this.options.workspaceRoot, {
      testCommand: options?.testCommand,
      runTest: options?.runTest,
      finishZit: this.finishZitWorkspace,
      summary: options?.summary,
    });

    if (result.conflicts && result.conflicts.length > 0) {
      this.post(
        'system',
        `@coordinator @${member.name} Merge conflict landing ${member.name}: ${result.conflicts.join(', ')}`,
        'system',
      );
    }

    if (result.ok) {
      if (result.backend === 'zit') {
        member.zitInfo = undefined;
      }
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
    if (!member || member.state !== 'waiting') {
      return false;
    }
    member.state = 'stopped';
    member.updatedAt = this.nowIso();
    this.persistRoster();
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
    if (kind !== 'system') {
      this.lastBoardActivityAt = this.now();
      this.lastNonSystemBoardSeq = post.seq;
    }
    void this.store?.appendBoardPost(post);
    this.notify();

    if (!this.active) {
      return post;
    }

    if (author === 'user') {
      this.coordinatorWakeups = 0;
    }

    if (kind === 'system') {
      if (mentions.includes('coordinator')) {
        this.deliverCoordinatorNotification(post);
      }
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
      if (author === 'user') {
        this.workerTurnCapBaseline.set(target.name, target.turnsCompleted);
        this.turnLimitNoticedWorkers.delete(target.name);
      } else if (this.isWorkerTurnLimitReached(target)) {
        this.notifyWorkerTurnLimitReached(target);
        continue;
      }

      pushBounded(target.pendingMentions, post, MAX_PENDING_MENTIONS);
      if (target.state === 'waiting' || target.state === 'stopped') {
        this.wakeWorker(target);
      }
    }

    if (
      author !== 'coordinator'
      && (mentions.includes('coordinator') || mentions.includes('all'))
    ) {
      this.enqueueCoordinatorNotification(post);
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
      case 'plan':
        return this.handlePlan(input, caller);
      case 'shutdown':
        return this.handleShutdown(caller);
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

    const requestedWorkspaceMode: SwarmWorkspaceMode = input.workspace ?? 'inherit';
    const useZit =
      requestedWorkspaceMode === 'zit'
      || (this.preferZit && (requestedWorkspaceMode === 'share' || requestedWorkspaceMode === 'branch'));
    const effectiveWorkspaceMode: SwarmWorkspaceMode = useZit ? 'zit' : requestedWorkspaceMode;
    const callerWorkspacePath = callerMember?.workspacePath ?? this.options.workspaceRoot;

    const created: SwarmWorkerRecord[] = [];
    for (const spec of specs) {
      let workspacePath = callerWorkspacePath;
      let worktreeInfo: SessionWorktreeInfo | undefined;
      let zitInfo: SessionZitInfo | undefined;

      if (useZit) {
        zitInfo = await Promise.resolve(
          this.provisionZitWorkspace({
            name: spec.name,
            cwd: callerWorkspacePath,
            intent: spec.brief || spec.name,
          }),
        );
        workspacePath = zitInfo.workspacePath;
      } else if (effectiveWorkspaceMode === 'share' || effectiveWorkspaceMode === 'branch') {
        const provisioned = await this.provisionWorkspace({
          name: spec.name,
          mode: effectiveWorkspaceMode,
          cwd: callerWorkspacePath,
          swarmId: this.id,
        });
        workspacePath = provisioned.workspacePath;
        worktreeInfo = provisioned.worktreeInfo;
      }

      const nowMs = this.now();
      const timestamp = new Date(nowMs).toISOString();
      const record: SwarmWorkerRecord = {
        name: spec.name,
        addedBy: caller,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        state: 'waiting',
        workspaceMode: effectiveWorkspaceMode,
        workspacePath,
        ...(worktreeInfo ? { worktreeInfo } : {}),
        ...(zitInfo ? { zitInfo } : {}),
        runId: randomUUID(),
        conversationHistory: cloneHistory(forkedHistory),
        pendingMentions: [],
        activeAbortController: null,
        turnsCompleted: 0,
        tokensUsed: 0,
        costUsd: 0,
        lastProgressAt: nowMs,
        liveEvents: [],
        createdAt: timestamp,
        updatedAt: timestamp,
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
      summary: `Added ${names.join(', ')} (${resolvedModel.provider}/${resolvedModel.model}, workspace=${effectiveWorkspaceMode}).`,
      data: {
        names,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        workspaceMode: effectiveWorkspaceMode,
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
      this.persistRoster();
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

    this.persistRoster();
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

    if (member.zitInfo) {
      const zitInfo = member.zitInfo;
      member.zitInfo = undefined;
      await Promise.resolve(this.finishZitWorkspace(zitInfo, 'Swarm worker killed')).catch(
        () => undefined,
      );
    }

    this.nudgedStalledWorkers.delete(member.name);
    this.workerTurnCapBaseline.delete(member.name);
    this.turnLimitNoticedWorkers.delete(member.name);
    this.finishAgentRun(member.runId, 'cancelled', `Killed by ${caller}`);

    const allWorkersKilled =
      this.members.size > 0
      && [...this.members.values()].every((entry) => entry.state === 'killed');
    if (allWorkersKilled) {
      this.stopWatchdog();
      this.clearCoordinatorCoalesce();
      this.active = false;
    }

    this.persistRoster();
    this.post('system', `Worker ${member.name} was killed by ${caller}.`, 'system');

    if (this.active && this.pendingCoordinatorPosts.length > 0 && this.hasSwarmConverged()) {
      this.flushCoordinatorNotifications();
    }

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
    this.persistRoster();
    this.notify();

    return {
      ok: true,
      action: 'title',
      summary: `Updated swarm title to "${this.title}".`,
      data: { title: this.title },
    };
  }

  private handlePlan(input: SwarmActionInput, caller: string): SwarmActionResult {
    if (caller !== 'coordinator') {
      return {
        ok: false,
        action: 'plan',
        summary: 'Permission denied: only the coordinator can update the swarm plan.',
      };
    }

    const plan = input.plan;
    if (
      !plan
      || !plan.goal
      || typeof plan.goal.title !== 'string'
      || typeof plan.goal.line !== 'string'
      || !plan.tasks
      || typeof plan.tasks !== 'object'
      || !Array.isArray(plan.threads)
    ) {
      return {
        ok: false,
        action: 'plan',
        summary: 'A valid plan with goal, tasks, and threads is required.',
      };
    }

    this.setPlan(plan);
    const taskCount = Object.keys(this.plan!.tasks).length;
    const threadCount = this.plan!.threads.length;
    return {
      ok: true,
      action: 'plan',
      summary: `Updated swarm plan "${this.plan!.goal.title}" (${taskCount} task(s), ${threadCount} thread(s)).`,
      data: { plan: this.plan },
    };
  }

  private async handleShutdown(caller: string): Promise<SwarmActionResult> {
    if (caller !== 'coordinator') {
      return {
        ok: false,
        action: 'shutdown',
        summary: 'Permission denied: only the coordinator can shut down the swarm.',
      };
    }

    const title = this.title;
    const memberCount = this.members.size;
    await this.shutdown();
    return {
      ok: true,
      action: 'shutdown',
      summary: `Shut down swarm "${title}" (${memberCount} member(s) cleaned up).`,
      data: { title, memberCount },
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

    if (this.enforceTurnLimitForWorker(member)) {
      member.pendingMentions.length = 0;
      return;
    }

    if (this.enforceBudgetForWorker(member)) {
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
      if (this.enforceTurnLimitForWorker(member)) {
        member.pendingMentions.length = 0;
        break;
      }

      if (this.enforceBudgetForWorker(member)) {
        break;
      }

      const batch = member.pendingMentions.splice(0);
      const controller = new AbortController();
      member.activeAbortController = controller;
      member.state = 'working';
      member.lastError = undefined;
      member.lastActivity = 'working';
      member.lastProgressAt = this.now();
      member.updatedAt = this.nowIso();
      this.nudgedStalledWorkers.delete(member.name);
      this.options.agentRunStore?.progress(member.runId, {
        status: 'running',
        activity: 'working',
      });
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
            executeSwarmAction: (actionInput, actionCaller) =>
              this.executeAction(actionInput, actionCaller),
            postToBoard: (postAuthor, postBody) => this.post(postAuthor, postBody, 'post'),
            onProgress: (activity) => {
              if (member.state === 'working') {
                member.lastActivity = activity;
                member.lastProgressAt = this.now();
                member.updatedAt = this.nowIso();
                this.nudgedStalledWorkers.delete(member.name);
                this.options.agentRunStore?.progress(member.runId, { activity });
                this.notify();
              }
            },
            onWorkerEvent: (event) => {
              if (member.state === 'working') {
                this.recordWorkerEvent(member.name, event);
              }
            },
          });

          if (member.activeAbortController === controller) {
            member.activeAbortController = null;
          }
          if (!this.active || this.isKilled(member)) {
            break;
          }

          const turnTokens = Math.max(0, result.tokensUsed);
          member.conversationHistory = cloneHistory(result.history);
          member.tokensUsed += turnTokens;
          member.costUsd += this.estimateCostUsd(member.provider, member.model, turnTokens);
          member.turnsCompleted += 1;
          member.lastActivity = undefined;
          member.lastProgressAt = this.now();
          member.updatedAt = this.nowIso();

          void this.store?.saveWorkerHistory(member.name, member.conversationHistory);
          this.persistRoster();

          if (!result.postedToBoard && result.response.trim()) {
            this.post(member.name, result.response.trim(), 'post');
          }

          this.enforceBudgetForWorker(member);
          break;
        } catch (error) {
          if (!this.active || this.isKilled(member)) {
            if (member.activeAbortController === controller) {
              member.activeAbortController = null;
            }
            break;
          }

          if (
            !retriedWithFallback
            && !controller.signal.aborted
            && isQuotaOrRateLimitError(error)
            && this.tryApplyFallbackModel(member)
          ) {
            retriedWithFallback = true;
            member.lastProgressAt = this.now();
            member.updatedAt = this.nowIso();
            continue;
          }

          if (member.activeAbortController === controller) {
            member.activeAbortController = null;
          }

          const errorMessage = error instanceof Error ? error.message : String(error);
          member.lastError = errorMessage;
          member.lastActivity = undefined;
          member.lastProgressAt = this.now();
          member.updatedAt = this.nowIso();
          this.persistRoster();

          if (!controller.signal.aborted) {
            this.post(
              member.name,
              `@${member.addedBy} Error during turn: ${errorMessage}`,
              'status',
            );
          }
          break;
        }
      }

      if (this.active && !this.isKilled(member)) {
        member.state = 'waiting';
        member.updatedAt = this.nowIso();
        this.options.agentRunStore?.progress(member.runId, {
          status: 'pending',
          activity: 'waiting',
        });
        this.persistRoster();
        this.notify();
      }
    }

    if (this.active && this.pendingCoordinatorPosts.length > 0 && this.hasSwarmConverged()) {
      this.flushCoordinatorNotifications();
    }
  }

  private isWorkerTurnLimitReached(member: SwarmWorkerRecord): boolean {
    const baseline = this.workerTurnCapBaseline.get(member.name) ?? 0;
    return member.turnsCompleted - baseline >= this.maxTurnsPerWorker;
  }

  private enforceTurnLimitForWorker(member: SwarmWorkerRecord): boolean {
    if (member.pendingMentions.some((post) => post.author === 'user')) {
      this.workerTurnCapBaseline.set(member.name, member.turnsCompleted);
      this.turnLimitNoticedWorkers.delete(member.name);
      return false;
    }
    if (!this.isWorkerTurnLimitReached(member)) {
      return false;
    }
    this.notifyWorkerTurnLimitReached(member);
    return true;
  }

  private notifyWorkerTurnLimitReached(member: SwarmWorkerRecord): void {
    if (this.turnLimitNoticedWorkers.has(member.name)) {
      return;
    }
    this.turnLimitNoticedWorkers.add(member.name);
    this.post(
      'system',
      `@coordinator Worker ${member.name} reached its turn limit (${this.maxTurnsPerWorker} turns). Please synthesize results or kill ${member.name}.`,
      'system',
    );
  }

  private hasSwarmConverged(): boolean {
    let working = 0;
    let totalPendingMentions = 0;
    for (const member of this.members.values()) {
      if (member.state === 'killed') continue;
      if (member.state === 'working') {
        working += 1;
      }
      totalPendingMentions += member.pendingMentions.length;
    }
    return working === 0 && totalPendingMentions === 0;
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
    if (this.pendingCoordinatorPosts.length === 0) {
      return;
    }
    const posts = this.pendingCoordinatorPosts.splice(0);
    if (!this.active || !this.options.onCoordinatorNotification) {
      return;
    }

    const converged = this.hasSwarmConverged();
    let payload: SwarmBoardPost;
    if (posts.length === 1) {
      const single = posts[0]!;
      payload = {
        ...single,
        mentions: [...single.mentions],
        body: converged ? `${single.body}\n\n${SWARM_CONVERGENCE_FOOTER}` : single.body,
      };
    } else {
      const last = posts[posts.length - 1]!;
      const uniqueAuthors: string[] = [];
      for (const item of posts) {
        if (!uniqueAuthors.includes(item.author)) {
          uniqueAuthors.push(item.author);
        }
      }
      const combinedMentions = [...new Set(posts.flatMap((item) => item.mentions))];
      const combinedBody = posts
        .map((item) => `[${item.author}] ${item.body}`)
        .join('\n\n');
      payload = {
        id: last.id,
        seq: last.seq,
        author: uniqueAuthors.join(', '),
        mentions: combinedMentions,
        body: converged ? `${combinedBody}\n\n${SWARM_CONVERGENCE_FOOTER}` : combinedBody,
        timestamp: last.timestamp,
        kind: last.kind,
      };
    }

    this.deliverCoordinatorNotification(payload);
  }

  private deliverCoordinatorNotification(post: SwarmBoardPost): void {
    if (!this.active || !this.options.onCoordinatorNotification) {
      return;
    }
    if (this.coordinatorWakeups >= this.maxCoordinatorWakeups) {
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

  private tryApplyFallbackModel(member: SwarmWorkerRecord): boolean {
    const fallbackConfig = this.options.fallbackModel;
    if (!fallbackConfig || !fallbackConfig.model.trim()) {
      return false;
    }

    const resolved = fallbackConfig.provider
      ? { provider: fallbackConfig.provider, model: fallbackConfig.model.trim() }
      : this.resolveModelSelection(fallbackConfig.model.trim(), member.provider);

    if (member.provider === resolved.provider && member.model === resolved.model) {
      return false;
    }

    const previous = `${member.provider}/${member.model}`;
    member.provider = resolved.provider;
    member.model = resolved.model;
    member.updatedAt = this.nowIso();
    this.options.agentRunStore?.progress(member.runId, {
      provider: resolved.provider,
      model: resolved.model,
    });
    this.persistRoster();
    this.post(
      'system',
      `Worker @${member.name} hit rate limit/quota on ${previous}; auto-switched to ${resolved.provider}/${resolved.model} and retrying.`,
      'system',
    );
    return true;
  }

  private getTotalUsage(): { totalTokensUsed: number; totalCostUsd: number } {
    let totalTokensUsed = 0;
    let totalCostUsd = 0;
    for (const member of this.members.values()) {
      totalTokensUsed += member.tokensUsed;
      totalCostUsd += member.costUsd;
    }
    return { totalTokensUsed, totalCostUsd };
  }

  private isSwarmBudgetExceeded(totalTokensUsed: number, totalCostUsd: number): boolean {
    if (!this.budget) return false;
    if (this.budget.maxTokens !== undefined && totalTokensUsed >= this.budget.maxTokens) {
      return true;
    }
    if (this.budget.maxCostUsd !== undefined && totalCostUsd >= this.budget.maxCostUsd) {
      return true;
    }
    return false;
  }

  private checkBudgetExceeded(member: SwarmWorkerRecord): string | null {
    if (!this.budget) return null;
    if (
      this.budget.perWorkerMaxTokens !== undefined
      && member.tokensUsed >= this.budget.perWorkerMaxTokens
    ) {
      return `worker token limit (${member.tokensUsed}/${this.budget.perWorkerMaxTokens})`;
    }
    if (
      this.budget.perWorkerMaxCostUsd !== undefined
      && member.costUsd >= this.budget.perWorkerMaxCostUsd
    ) {
      return `worker cost limit ($${member.costUsd.toFixed(4)}/$${this.budget.perWorkerMaxCostUsd.toFixed(4)})`;
    }
    const { totalTokensUsed, totalCostUsd } = this.getTotalUsage();
    if (this.budget.maxTokens !== undefined && totalTokensUsed >= this.budget.maxTokens) {
      return `swarm token limit (${totalTokensUsed}/${this.budget.maxTokens})`;
    }
    if (this.budget.maxCostUsd !== undefined && totalCostUsd >= this.budget.maxCostUsd) {
      return `swarm cost limit ($${totalCostUsd.toFixed(4)}/$${this.budget.maxCostUsd.toFixed(4)})`;
    }
    return null;
  }

  private enforceBudgetForWorker(member: SwarmWorkerRecord): boolean {
    const reason = this.checkBudgetExceeded(member);
    if (!reason) {
      if (member.budgetExceeded) {
        member.budgetExceeded = false;
      }
      return false;
    }
    if (!member.budgetExceeded) {
      member.budgetExceeded = true;
      member.updatedAt = this.nowIso();
      this.persistRoster();
      this.post(
        'system',
        `Budget exceeded for @${member.name}: ${reason}. @coordinator increase budget or stop workers to continue.`,
        'system',
      );
    }
    return true;
  }

  private maybeStartWatchdog(): void {
    if (this.options.watchdog && this.options.watchdog.enabled !== false) {
      this.startWatchdog();
    }
  }

  private persistRoster(): void {
    if (!this.store || !this.id) {
      return;
    }
    void this.store.saveRoster({
      id: this.id,
      title: this.title,
      coordinatorProvider: this.coordinatorProvider,
      coordinatorModel: this.coordinatorModel,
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
