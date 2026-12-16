/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { LLMMessage } from '../../types.js';
import type { SessionWorktreeInfo } from '../../utils/sessionWorktree.js';
import type { SessionZitInfo } from '../../utils/sessionZit.js';

export type SwarmMemberState = 'waiting' | 'working' | 'stopped' | 'killed';

export type SwarmWorkspaceMode = 'inherit' | 'share' | 'branch' | 'zit';

export type SwarmActionName =
  | 'status'
  | 'models'
  | 'add'
  | 'model'
  | 'kill'
  | 'title'
  | 'plan'
  | 'shutdown';

export type SwarmBoardPostKind = 'brief' | 'post' | 'system' | 'status';

export type SwarmWorkerEventKind = 'tool' | 'edit' | 'thinking' | 'status';

export const MAX_SWARM_BOARD_POSTS = 500;
export const MAX_SWARM_WORKER_EVENTS = 40;
export const MAX_SWARM_WORKER_NAME_LENGTH = 24;
export const SWARM_WORKER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/;

export interface SwarmWorkerEvent {
  id: string;
  timestamp: string;
  kind: SwarmWorkerEventKind;
  text: string;
}

export interface SwarmBudgetConfig {
  maxTokens?: number;
  maxCostUsd?: number;
  perWorkerMaxTokens?: number;
  perWorkerMaxCostUsd?: number;
}

export interface SwarmWatchdogConfig {
  enabled?: boolean;
  stallTimeoutMs?: number;
  deadlockTimeoutMs?: number;
  checkIntervalMs?: number;
}

export interface SwarmDiffResult {
  worker: string;
  workspaceMode: SwarmWorkspaceMode;
  workspacePath: string;
  stat: string;
  diff: string;
  hasChanges: boolean;
}

export interface SwarmMergeResult {
  ok: boolean;
  worker: string;
  merged: boolean;
  backend: 'worktree' | 'zit';
  changeId?: string | null;
  conflicts?: string[];
  testOutput?: string;
  summary: string;
}

export interface SwarmBoardPost {
  id: string;
  seq: number;
  author: string;
  mentions: string[];
  body: string;
  timestamp: string;
  kind: SwarmBoardPostKind;
}

export interface SwarmPlanThread {
  id: string;
  title: string;
  goal: string;
  tasks: string[];
}

export interface SwarmPlan {
  goal: {
    title: string;
    line: string;
  };
  tasks: Record<string, string>;
  threads: SwarmPlanThread[];
}

export interface SwarmMemberSnapshot {
  name: string;
  addedBy: string;
  provider: string;
  model: string;
  state: SwarmMemberState;
  workspaceMode: SwarmWorkspaceMode;
  workspacePath: string;
  runId: string;
  turnsCompleted: number;
  tokensUsed: number;
  costUsd: number;
  pendingMentions: number;
  liveEvents: SwarmWorkerEvent[];
  budgetExceeded?: boolean;
  zitWorkspaceId?: string;
  lastActivity?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SwarmSnapshot {
  active: boolean;
  id: string;
  title: string;
  coordinatorProvider: string;
  coordinatorModel: string;
  members: SwarmMemberSnapshot[];
  board: SwarmBoardPost[];
  plan?: SwarmPlan;
  totalTokensUsed: number;
  totalCostUsd: number;
  budget?: SwarmBudgetConfig;
  budgetExceeded?: boolean;
  defaultZit?: boolean;
  updatedAt: number;
}

export interface SwarmActionInput {
  action: SwarmActionName;
  name?: string;
  brief?: string;
  model?: string;
  n?: number;
  tasks?: string[];
  fork?: string;
  workspace?: SwarmWorkspaceMode;
  all?: boolean;
  title?: string;
  plan?: SwarmPlan;
}

export interface SwarmActionResult {
  ok: boolean;
  action: SwarmActionName;
  summary: string;
  data?: Record<string, unknown>;
}

export interface SwarmWorkerRecord {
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
  conversationHistory: LLMMessage[];
  pendingMentions: SwarmBoardPost[];
  activeAbortController: AbortController | null;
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

export interface SwarmModelChoice {
  provider: string;
  model: string;
  displayName?: string;
}

export function validateSwarmWorkerName(name: string): string | null {
  if (!name || typeof name !== 'string') {
    return 'Worker name is required.';
  }
  if (name.length > MAX_SWARM_WORKER_NAME_LENGTH) {
    return `Worker name "${name}" exceeds ${MAX_SWARM_WORKER_NAME_LENGTH} characters.`;
  }
  if (!SWARM_WORKER_NAME_PATTERN.test(name)) {
    return `Worker name "${name}" must be lowercase, start with a letter or digit, and use only a-z, 0-9, -, and _.`;
  }
  if (name === 'all' || name === 'coordinator' || name.startsWith('coordinator-')) {
    return `Worker name "${name}" is reserved.`;
  }
  return null;
}

export function parseSwarmMentions(body: string): string[] {
  const mentions: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|[\s(])@([a-z0-9][a-z0-9_-]{0,23})\b/gi;
  let match: RegExpExecArray | null = regex.exec(body);
  while (match !== null) {
    const token = match[1]!.toLowerCase();
    if (!seen.has(token)) {
      seen.add(token);
      mentions.push(token);
    }
    match = regex.exec(body);
  }
  return mentions;
}
