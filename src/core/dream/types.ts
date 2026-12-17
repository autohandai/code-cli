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

export type DreamLensId = 'change' | 'user-learning' | 'health' | 'instructions';

export interface DreamTasteProfile {
  likedTags: Record<string, number>;
  dislikedTags: Record<string, number>;
  actedCount: number;
  keptCount: number;
  dismissedCount: number;
}

export interface DreamEvidenceAnchor {
  file: string;
  line?: number;
  commitSha?: string;
}

export interface DreamConfig {
  enabled: boolean;
  idleTimeoutMinutes: number;
  maxMemoriesPerDream: number;
  scope: DreamScope;
  provider?: string;
  model?: string;
  maxDreamsPerDay?: number;
  maxTokensPerDream?: number;
  screensaver?: boolean;
}

export const DEFAULT_DREAM_CONFIG: Readonly<DreamConfig> = {
  enabled: true,
  idleTimeoutMinutes: 10,
  maxMemoriesPerDream: 5,
  scope: 'project',
  maxDreamsPerDay: 5,
  maxTokensPerDream: 2048,
  screensaver: true,
};

export interface DreamInsight {
  content: string;
  tags: string[];
  anchors?: DreamEvidenceAnchor[];
  confidence?: 'high' | 'medium';
  commitSha?: string;
}

export interface DreamContext {
  focus: DreamFocus;
  gitStatus: string;
  gitDiffStat: string;
  gitDiff: string;
  recentCommits: string;
  headSha?: string;
  recentSessionErrors?: string[];
  highChurnFiles?: string[];
  todoHotspots?: string[];
  existingDreamSummaries?: string[];
  dismissedFingerprints?: string[];
  userSignals?: string[];
  tasteProfile?: DreamTasteProfile;
  projectMemories?: string[];
  userMemories?: string[];
  learnedCapabilities?: string[];
  memoryOutline?: string;
  projectInstructions?: string;
}

export interface DreamReviewEntry {
  id: string;
  content: string;
  tags: string[];
  anchors: DreamEvidenceAnchor[];
  commitSha?: string;
  confidence?: 'high' | 'medium';
  stale: boolean;
  staleReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DreamDigest {
  count: number;
  summary: string;
  entries: DreamReviewEntry[];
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

export interface DreamLiveInsight {
  content: string;
  confidence?: 'high' | 'medium';
  anchors?: DreamEvidenceAnchor[];
}

export interface DreamSnapshot {
  state: DreamState;
  enabled: boolean;
  idleTimeoutMs: number;
  isDreaming: boolean;
  lastActivityAt: number;
  lastDream?: DreamCycleSummary;
  totalSavedInSession: number;
  dreamsToday: number;
  maxDreamsPerDay: number;
  unreviewedCount: number;
  activeLenses: DreamLensId[];
  activityLog?: string[];
  liveInsights?: DreamLiveInsight[];
}

export function isDreamingState(state: DreamState): boolean {
  return state === 'gathering' || state === 'reflecting' || state === 'saving';
}
