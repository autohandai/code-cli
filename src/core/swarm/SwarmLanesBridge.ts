/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Lane, LaneEvent, LaneEventKind, LaneStatus } from '../lanes/LaneManager.js';
import type { LaneViewState } from '../lanes/laneRuntime.js';
import type {
  SwarmBoardPost,
  SwarmMemberSnapshot,
  SwarmSnapshot,
  SwarmWorkerEvent,
} from './types.js';

export const SWARM_LANE_PREFIX = 'swarm:';

export function isSwarmLaneId(id: string): boolean {
  return id.startsWith(SWARM_LANE_PREFIX) && id.length > SWARM_LANE_PREFIX.length;
}

export function swarmWorkerNameFromLaneId(id: string): string | null {
  return isSwarmLaneId(id) ? id.slice(SWARM_LANE_PREFIX.length) : null;
}

function parseTimestamp(value: string, fallback: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function memberToLaneStatus(member: SwarmMemberSnapshot): LaneStatus {
  if (member.state === 'working') return 'running';
  if (member.state === 'killed') return 'cancelled';
  return 'completed';
}

function swarmMemberToLane(member: SwarmMemberSnapshot): Lane {
  const now = Date.now();
  const startedAt = parseTimestamp(member.createdAt, now);
  const finishedAt = member.state === 'working'
    ? undefined
    : parseTimestamp(member.updatedAt, now);
  const description = member.lastActivity?.trim()
    || `${member.workspaceMode} · ${member.state}`;

  return {
    id: `${SWARM_LANE_PREFIX}${member.name}`,
    name: member.name,
    agentName: member.model,
    description,
    status: memberToLaneStatus(member),
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    totalTokens: member.tokensUsed,
    ...(member.pendingMentions > 0 ? { unread: member.pendingMentions } : {}),
  };
}

export function swarmSnapshotToLanes(snapshot: SwarmSnapshot | null | undefined): Lane[] {
  if (!snapshot?.active) {
    return [];
  }
  return snapshot.members.map(swarmMemberToLane);
}

interface UnsequencedLaneEvent {
  at: number;
  order: number;
  kind: LaneEventKind;
  text: string;
}

function workerEventToLaneEvent(
  event: SwarmWorkerEvent,
  order: number,
  fallbackAt: number,
): UnsequencedLaneEvent {
  let kind: LaneEventKind;
  switch (event.kind) {
    case 'thinking':
      kind = 'thinking';
      break;
    case 'tool':
    case 'edit':
      kind = 'tool';
      break;
    case 'status':
      kind = 'assistant';
      break;
  }
  return {
    at: parseTimestamp(event.timestamp, fallbackAt),
    order,
    kind,
    text: event.text,
  };
}

function postInvolvesWorker(post: SwarmBoardPost, workerName: string): boolean {
  return (
    post.author === workerName
    || post.mentions.includes(workerName)
    || post.mentions.includes('all')
  );
}

function boardPostToLaneEvent(
  post: SwarmBoardPost,
  workerName: string,
  order: number,
  fallbackAt: number,
): UnsequencedLaneEvent {
  const at = parseTimestamp(post.timestamp, fallbackAt);

  if (post.kind === 'brief') {
    return { at, order, kind: 'opened', text: post.body };
  }
  if (post.author === workerName) {
    const kind: LaneEventKind = post.mentions.includes('coordinator') ? 'to_main' : 'assistant';
    return { at, order, kind, text: post.body };
  }
  if (post.author === 'user') {
    return { at, order, kind: 'to_lane', text: post.body };
  }
  if (post.kind === 'system') {
    return { at, order, kind: 'assistant', text: `[system] ${post.body}` };
  }
  return { at, order, kind: 'to_lane', text: `[@${post.author}] ${post.body}` };
}

export function swarmWorkerToLaneView(
  snapshot: SwarmSnapshot | null | undefined,
  workerName: string,
): LaneViewState | null {
  if (!snapshot?.active) {
    return null;
  }
  const member = snapshot.members.find((candidate) => candidate.name === workerName);
  if (!member) {
    return null;
  }

  const lane = swarmMemberToLane(member);
  const combined: UnsequencedLaneEvent[] = [];
  let order = 0;

  for (const event of member.liveEvents) {
    combined.push(workerEventToLaneEvent(event, order++, lane.startedAt));
  }
  for (const post of snapshot.board) {
    if (postInvolvesWorker(post, workerName)) {
      combined.push(boardPostToLaneEvent(post, workerName, order++, lane.startedAt));
    }
  }

  combined.sort((a, b) => a.at - b.at || a.order - b.order);

  const events: LaneEvent[] = combined.map((entry, index) => ({
    seq: index + 1,
    at: entry.at,
    kind: entry.kind,
    text: entry.text,
  }));

  return { lane, events };
}
