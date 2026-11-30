/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { SlashCommand } from '../core/slashCommands.js';
import type { Lane, LaneStatus } from '../core/lanes/LaneManager.js';
import { formatLaneElapsed, formatLaneTokens } from '../core/lanes/laneFormat.js';

export const metadata: SlashCommand = {
  command: '/lanes',
  description: 'list background lanes (cli_lanes experiment)',
  implemented: true,
};

export const laneMetadata: SlashCommand = {
  command: '/lane',
  description: 'view a background lane by name, or `/lane main` to return',
  implemented: true,
};

export interface LanesCommandContext {
  enabled: () => boolean;
  list: () => Lane[];
  viewing: () => Lane | undefined;
  view: (reference: string | null) => Lane | undefined;
  now?: () => number;
}

const MARKERS: Record<LaneStatus, string> = {
  running: '○', completed: '✓', partial: '◐', failed: '✗', cancelled: '⊘',
};
const LANES_OFF = 'Lanes are off. Turn them on with /experiments enable cli_lanes.';

function row(lane: Lane, now: number, viewed: boolean): string {
  const details = [
    formatLaneElapsed((lane.finishedAt ?? now) - lane.startedAt),
    formatLaneTokens(lane.totalTokens),
    lane.unread ? `${lane.unread} unread` : '',
    viewed ? 'viewing' : '',
  ].filter(Boolean).join(' · ');
  return `${MARKERS[lane.status]} ${lane.name}  ${lane.description}  ${details}`;
}

export async function lanes(ctx: LanesCommandContext): Promise<string> {
  if (!ctx.enabled()) return LANES_OFF;
  const all = ctx.list();
  if (all.length === 0) return 'No lanes yet. Ask for one, for example "open a new lane and fix the flaky test".';
  const now = (ctx.now ?? Date.now)();
  const viewed = ctx.viewing()?.id;
  return [
    'Lanes',
    '',
    ...all.map(lane => row(lane, now, lane.id === viewed)),
    '',
    'Open one with /lane <name>, or select it in the list under the composer (↓ from an empty composer, then Enter).',
    'Return with /lane main or Esc. Message a lane from main with :<name> <message>.',
  ].join('\n');
}

export async function lane(ctx: LanesCommandContext, args: string[] = []): Promise<string> {
  if (!ctx.enabled()) return LANES_OFF;
  const name = args.join(' ').trim();
  if (!name) return 'Usage: /lane <name>, or /lane main to return to the main conversation.';
  if (name === 'main') {
    ctx.view(null);
    return 'Back to main.';
  }
  const opened = ctx.view(name);
  if (!opened) {
    const names = ctx.list().map(candidate => candidate.name);
    return `No lane named "${name}".${names.length ? ` Lanes: ${names.join(', ')}.` : ''}`;
  }
  return `Viewing lane ${opened.name}. Messages you send now go to this lane; Esc or /lane main returns to main.`;
}
