/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  buildMessageTargets,
  parseLeadingTargetMessage,
  type MessageTarget,
} from '../../ui/messageTargets.js';
import type { AgentRun, AgentRunsSnapshot } from '../agents/AgentRunStore.js';
import type { SwarmBoardPost, SwarmSnapshot } from '../swarm/types.js';
import type { TeamMember } from '../teams/types.js';
import type { ActiveAgentRecord } from '../../session/ActiveAgentRegistry.js';
import type { PeerDescriptor, PeerScope } from '../../session/peers/PeerProtocol.js';

export interface MessageTargetHost {
  agentRunStore?: { getSnapshot(): AgentRunsSnapshot | { runs: AgentRun[] }; sendMessage(id: string, message: string): Promise<boolean> } | null;
  teamManager?: { getTeam(): { members: TeamMember[] } | null; sendMessageTo(to: string, from: string, content: string): void } | null;
  swarmManager?: { isActive(): boolean; getSnapshot(): SwarmSnapshot; post(author: string, body: string, kind?: 'post'): SwarmBoardPost } | null;
  peerAwareness?: { getPeers(): ActiveAgentRecord[] } | null;
  peerMessaging?: { policy: { enabled: boolean } } | null;
  /** Lanes take messages through their runtime, so the lane logs and reports them. */
  laneRuntime?: {
    list(): ReadonlyArray<{ id: string; name: string }>;
    message(reference: string, message: string): Promise<{ ok: boolean; receipt: string }>;
  } | null;
}

export interface TargetMessageDelivery {
  ok: boolean;
  target: MessageTarget;
  receipt: string;
}

export function listAgentMessageTargets(host: MessageTargetHost): MessageTarget[] {
  return buildMessageTargets({
    runs: host.agentRunStore?.getSnapshot().runs ?? [],
    teammates: host.teamManager?.getTeam()?.members ?? [],
    swarmMembers: host.swarmManager?.isActive() ? host.swarmManager.getSnapshot().members : [],
    peers: host.peerAwareness?.getPeers() ?? [],
    peerMessagingEnabled: host.peerMessaging?.policy.enabled === true,
    lanes: host.laneRuntime?.list() ?? [],
  });
}

/**
 * Peers the composer offers after `:`. This session's own sub-agent runs share its
 * instance and are already listed as local run targets with direct delivery, so
 * offering them again as peers would route the same worker through a second path.
 */
export function composerPeerTargets(
  messaging: { self: Pick<PeerDescriptor, 'instanceId'>; cachedPeers(scope?: PeerScope): PeerDescriptor[] } | null | undefined,
  scope: PeerScope,
): PeerDescriptor[] {
  if (!messaging) return [];
  const ownInstance = messaging.self.instanceId;
  return messaging.cachedPeers(scope).filter((peer) => peer.instanceId !== ownInstance);
}

/**
 * Delivers a `:alias message` line to its recipient without involving the
 * model. Returns null when the text is not a direct send, so callers fall
 * through to their normal handling.
 */
export async function deliverAgentTargetMessage(host: MessageTargetHost, text: string): Promise<TargetMessageDelivery | null> {
  const parsed = parseLeadingTargetMessage(text, listAgentMessageTargets(host));
  if (!parsed) return null;
  const { target, message } = parsed;
  if (!target.messageable) {
    return { ok: false, target, receipt: `${target.label} cannot receive messages: ${target.reason ?? 'unavailable'}` };
  }
  if (!message) {
    return { ok: false, target, receipt: `Add the message after :${target.alias}.` };
  }
  if (target.kind === 'run' && host.laneRuntime?.list().some((lane) => lane.id === target.id)) {
    const delivery = await host.laneRuntime.message(target.id, message);
    return { ok: delivery.ok, target, receipt: delivery.receipt };
  }
  if (target.kind === 'run') {
    const queued = await host.agentRunStore?.sendMessage(target.id, message);
    return queued
      ? { ok: true, target, receipt: `Message queued for ${target.label}; it is read on the next model request.` }
      : { ok: false, target, receipt: `${target.label} could not take the message; it may have finished.` };
  }
  if (target.kind === 'teammate') {
    try {
      host.teamManager?.sendMessageTo(target.id, 'lead', message);
      return { ok: true, target, receipt: `Message sent to teammate ${target.label}.` };
    } catch (error) {
      return { ok: false, target, receipt: error instanceof Error ? error.message : String(error) };
    }
  }
  if (target.kind === 'swarm') {
    if (!host.swarmManager?.isActive()) {
      return { ok: false, target, receipt: `Swarm is no longer active; could not message @${target.id}.` };
    }
    try {
      host.swarmManager.post('user', `@${target.id} ${message}`, 'post');
      return { ok: true, target, receipt: `Message sent to swarm worker @${target.id}.` };
    } catch (error) {
      return { ok: false, target, receipt: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ok: false, target, receipt: target.reason ?? 'unavailable' };
}
