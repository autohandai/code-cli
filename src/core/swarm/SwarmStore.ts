/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { LLMMessage } from '../../types.js';
import type { SessionWorktreeInfo } from '../../utils/sessionWorktree.js';
import type { SessionZitInfo } from '../../utils/sessionZit.js';
import {
  MAX_SWARM_BOARD_POSTS,
  MAX_SWARM_WORKER_EVENTS,
  type SwarmBoardPost,
  type SwarmBudgetConfig,
  type SwarmMemberState,
  type SwarmPlan,
  type SwarmWorkerEvent,
  type SwarmWorkerRecord,
  type SwarmWorkspaceMode,
} from './types.js';

const MAX_PERSISTED_HISTORY_MESSAGES = 200;

export interface PersistedSwarmWorker {
  name: string;
  addedBy: string;
  provider: string;
  model: string;
  state: SwarmMemberState;
  workspaceMode: SwarmWorkspaceMode;
  workspacePath: string;
  worktreeInfo?: SessionWorktreeInfo;
  zitInfo?: SessionZitInfo;
  runId: string;
  turnsCompleted: number;
  tokensUsed: number;
  costUsd: number;
  lastProgressAt: number;
  liveEvents: SwarmWorkerEvent[];
  budgetExceeded?: boolean;
  lastActivity?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedSwarmRoster {
  id: string;
  title: string;
  coordinatorProvider: string;
  coordinatorModel: string;
  boardSeq: number;
  budget?: SwarmBudgetConfig;
  defaultZit?: boolean;
  members: PersistedSwarmWorker[];
}

export interface RestoredSwarmState {
  id: string;
  title: string;
  coordinatorProvider: string;
  coordinatorModel: string;
  boardSeq: number;
  budget?: SwarmBudgetConfig;
  defaultZit?: boolean;
  members: SwarmWorkerRecord[];
  board: SwarmBoardPost[];
  plan?: SwarmPlan;
}

function atomicWriteJsonSync(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup errors on failed atomic write.
    }
    throw error;
  }
}

function readJsonFileSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function serializeWorkerForRoster(worker: SwarmWorkerRecord): PersistedSwarmWorker {
  return {
    name: worker.name,
    addedBy: worker.addedBy,
    provider: worker.provider,
    model: worker.model,
    state: worker.state,
    workspaceMode: worker.workspaceMode,
    workspacePath: worker.workspacePath,
    ...(worker.worktreeInfo ? { worktreeInfo: { ...worker.worktreeInfo } } : {}),
    ...(worker.zitInfo ? { zitInfo: { ...worker.zitInfo } } : {}),
    runId: worker.runId,
    turnsCompleted: worker.turnsCompleted,
    tokensUsed: worker.tokensUsed,
    costUsd: worker.costUsd,
    lastProgressAt: worker.lastProgressAt,
    liveEvents: worker.liveEvents.slice(-MAX_SWARM_WORKER_EVENTS).map((e) => ({ ...e })),
    ...(worker.budgetExceeded ? { budgetExceeded: true } : {}),
    ...(worker.lastActivity !== undefined ? { lastActivity: worker.lastActivity } : {}),
    ...(worker.lastError !== undefined ? { lastError: worker.lastError } : {}),
    createdAt: worker.createdAt,
    updatedAt: worker.updatedAt,
  };
}

export class SwarmStore {
  private readonly swarmDir: string;
  private readonly rosterPath: string;
  private readonly boardPath: string;
  private readonly planPath: string;
  private readonly workersDir: string;

  constructor(sessionDir: string) {
    this.swarmDir = path.join(sessionDir, 'swarm');
    this.rosterPath = path.join(this.swarmDir, 'roster.json');
    this.boardPath = path.join(this.swarmDir, 'board.jsonl');
    this.planPath = path.join(this.swarmDir, 'plan.json');
    this.workersDir = path.join(this.swarmDir, 'workers');
  }

  public getDirectory(): string {
    return this.swarmDir;
  }

  public async clear(): Promise<void> {
    if (existsSync(this.swarmDir)) {
      rmSync(this.swarmDir, { recursive: true, force: true });
    }
  }

  public async saveRoster(roster: PersistedSwarmRoster): Promise<void> {
    atomicWriteJsonSync(this.rosterPath, roster);
  }

  public async appendBoardPost(post: SwarmBoardPost): Promise<void> {
    mkdirSync(this.swarmDir, { recursive: true });
    appendFileSync(this.boardPath, `${JSON.stringify(post)}\n`, 'utf8');
  }

  public async savePlan(plan: SwarmPlan): Promise<void> {
    atomicWriteJsonSync(this.planPath, plan);
  }

  public async saveWorkerHistory(name: string, history: readonly LLMMessage[]): Promise<void> {
    const filePath = this.workerHistoryPath(name);
    const bounded = history.slice(-MAX_PERSISTED_HISTORY_MESSAGES).map((msg) => ({ ...msg }));
    atomicWriteJsonSync(filePath, bounded);
  }

  public async restore(fallbackWorkspaceRoot?: string): Promise<RestoredSwarmState | null> {
    const roster = readJsonFileSafe<PersistedSwarmRoster>(this.rosterPath);
    if (!roster || typeof roster.id !== 'string' || !Array.isArray(roster.members)) {
      return null;
    }

    const board = this.readBoard();
    const plan = readJsonFileSafe<SwarmPlan>(this.planPath) ?? undefined;

    const members: SwarmWorkerRecord[] = [];
    for (const persisted of roster.members) {
      if (!persisted || typeof persisted.name !== 'string') {
        continue;
      }

      const historyRaw = readJsonFileSafe<LLMMessage[]>(this.workerHistoryPath(persisted.name));
      const conversationHistory = Array.isArray(historyRaw)
        ? historyRaw.slice(-MAX_PERSISTED_HISTORY_MESSAGES).map((msg) => ({ ...msg }))
        : [];

      const workspaceStillExists =
        typeof persisted.workspacePath === 'string' && existsSync(persisted.workspacePath);

      const workspacePath = workspaceStillExists
        ? persisted.workspacePath
        : (fallbackWorkspaceRoot ?? persisted.workspacePath);
      const worktreeInfo = workspaceStillExists ? persisted.worktreeInfo : undefined;
      const zitInfo = workspaceStillExists ? persisted.zitInfo : undefined;

      const restoredState: SwarmMemberState =
        persisted.state === 'killed' ? 'killed' : 'stopped';

      members.push({
        name: persisted.name,
        addedBy: persisted.addedBy,
        provider: persisted.provider,
        model: persisted.model,
        state: restoredState,
        workspaceMode: persisted.workspaceMode,
        workspacePath,
        ...(worktreeInfo ? { worktreeInfo: { ...worktreeInfo } } : {}),
        ...(zitInfo ? { zitInfo: { ...zitInfo } } : {}),
        runId: persisted.runId,
        conversationHistory,
        pendingMentions: [],
        activeAbortController: null,
        turnsCompleted: typeof persisted.turnsCompleted === 'number' ? persisted.turnsCompleted : 0,
        tokensUsed: typeof persisted.tokensUsed === 'number' ? persisted.tokensUsed : 0,
        costUsd: typeof persisted.costUsd === 'number' ? persisted.costUsd : 0,
        lastProgressAt: typeof persisted.lastProgressAt === 'number' ? persisted.lastProgressAt : 0,
        liveEvents: Array.isArray(persisted.liveEvents)
          ? persisted.liveEvents.slice(-MAX_SWARM_WORKER_EVENTS).map((e) => ({ ...e }))
          : [],
        ...(persisted.budgetExceeded ? { budgetExceeded: true } : {}),
        ...(persisted.lastActivity !== undefined ? { lastActivity: persisted.lastActivity } : {}),
        ...(persisted.lastError !== undefined ? { lastError: persisted.lastError } : {}),
        createdAt: persisted.createdAt,
        updatedAt: persisted.updatedAt,
      });
    }

    const maxBoardSeq = board.reduce((max, post) => Math.max(max, post.seq), 0);
    const boardSeq = Math.max(typeof roster.boardSeq === 'number' ? roster.boardSeq : 0, maxBoardSeq);

    return {
      id: roster.id,
      title: typeof roster.title === 'string' ? roster.title : 'Swarm',
      coordinatorProvider: roster.coordinatorProvider,
      coordinatorModel: roster.coordinatorModel,
      boardSeq,
      ...(roster.budget ? { budget: { ...roster.budget } } : {}),
      ...(roster.defaultZit ? { defaultZit: true } : {}),
      members,
      board,
      ...(plan ? { plan } : {}),
    };
  }

  private workerHistoryPath(name: string): string {
    const safeName = name.replace(/[^a-z0-9_-]/gi, '_');
    return path.join(this.workersDir, `${safeName}.history.json`);
  }

  private readBoard(): SwarmBoardPost[] {
    if (!existsSync(this.boardPath)) {
      return [];
    }
    try {
      const raw = readFileSync(this.boardPath, 'utf8');
      const posts: SwarmBoardPost[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as SwarmBoardPost;
          if (parsed && typeof parsed.id === 'string' && typeof parsed.body === 'string') {
            posts.push(parsed);
          }
        } catch {
          // Skip partially written or corrupted trailing lines on crash recovery.
        }
      }
      return posts.slice(-MAX_SWARM_BOARD_POSTS);
    } catch {
      return [];
    }
  }
}
