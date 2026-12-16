/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

export type DreamState =
  | 'disabled'
  | 'armed'
  | 'gathering'
  | 'reflecting'
  | 'saving'
  | 'cooldown';

export type DreamScope = 'project' | 'user';

export type DreamFocus = 'last-change' | 'repository';

export interface DreamConfig {
  enabled: boolean;
  idleTimeoutMinutes: number;
  maxMemoriesPerDream: number;
  scope: DreamScope;
}

export const DEFAULT_DREAM_CONFIG: Readonly<DreamConfig> = {
  enabled: true,
  idleTimeoutMinutes: 10,
  maxMemoriesPerDream: 3,
  scope: 'project',
};

export interface DreamInsight {
  content: string;
  tags: string[];
}

export interface DreamContext {
  focus: DreamFocus;
  gitStatus: string;
  gitDiffStat: string;
  gitDiff: string;
  recentCommits: string;
}

export interface DreamCycleSummary {
  startedAt: string;
  finishedAt: string;
  interrupted: boolean;
  savedCount: number;
  savedIds: string[];
  focus: DreamFocus;
  error?: string;
}

export interface DreamSnapshot {
  state: DreamState;
  enabled: boolean;
  idleTimeoutMs: number;
  isDreaming: boolean;
  lastActivityAt: number;
  lastDream?: DreamCycleSummary;
  totalSavedInSession: number;
}

export function isDreamingState(state: DreamState): boolean {
  return state === 'gathering' || state === 'reflecting' || state === 'saving';
}
