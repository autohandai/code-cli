/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Text } from 'ink';
import { WORKING_SPINNER_FRAMES } from '../terminalTitle.js';
import { useTheme } from '../theme/ThemeContext.js';
import { useTranslation } from '../i18n/index.js';
import type { Theme } from '../theme/Theme.js';
import type { TeamActivitySnapshot } from '../../core/teams/types.js';
import type { SwarmSnapshot } from '../../core/swarm/types.js';
import { formatCompactTokens } from '../../core/agent/AgentFormatter.js';
import { summarizeTaskOutcomes } from '../taskPanelModel.js';

export type LineSegmentColor =
  | 'text'
  | 'muted'
  | 'accent'
  | 'success'
  | 'warning'
  | 'error'
  | 'dim';

export interface LineSegment {
  id: string;
  text: string;
  color?: LineSegmentColor;
  visible?: boolean;
  /** When true, reserves visual space even when text is empty — prevents layout popping. */
  reserveSpace?: boolean;
}

export interface LineExtension {
  segments?: LineSegment[];
  replaceDefault?: boolean;
  hiddenDefaultSegmentIds?: string[];
  separator?: string;
}

export interface StatusLineProps {
  isWorking: boolean;
  status: string;
  elapsed?: string;
  tokens?: string;
  queueCount?: number;
  /** Context percentage remaining (0-100) */
  contextPercent?: number;
  /** Total tokens used (for display like "45K/128K") */
  contextTokens?: { used: number; total: number };
  /** Current LLM provider key (e.g. 'openai', 'openrouter') */
  provider?: string;
  /** Current LLM model name */
  model?: string;
  /** Live background team state shown even while the lead is idle. */
  teamActivity?: TeamActivitySnapshot;
  teamShortcut?: string;
  /** Live background swarm state shown even while the coordinator is idle. */
  swarmActivity?: SwarmSnapshot | null;
  /** Whether background memory consolidation (/dream) is actively running. */
  dreamActive?: boolean;
  /** Number of unreviewed dream insights awaiting /dream review. */
  dreamDigestCount?: number;
  /** Optional extension points for status-line text segments. */
  lineExtension?: LineExtension;
  /** Fires with each spinner frame so the terminal tab can animate in step. */
  onSpinnerFrame?: (frame: number) => void;
}

export const WORKING_SPINNER_INTERVAL_MS = 80;

/** The status-row spinner; the single animation clock the tab title follows. */
function WorkingSpinner({ onFrame }: { onFrame?: (frame: number) => void }) {
  const [frame, setFrame] = useState(0);
  const frameRef = useRef(0);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  useEffect(() => {
    // The tab title is told about the frame on the timer itself, not from a
    // render, so it keeps pace even when Ink batches or defers the repaint.
    const timer = setInterval(() => {
      frameRef.current = (frameRef.current + 1) % WORKING_SPINNER_FRAMES.length;
      onFrameRef.current?.(frameRef.current);
      setFrame(frameRef.current);
    }, WORKING_SPINNER_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);
  return <Text>{WORKING_SPINNER_FRAMES[frame]}</Text>;
}

export function buildTeamActivitySegment(
  snapshot: TeamActivitySnapshot | undefined,
  shortcut = 'ctrl+t',
): { segment?: LineSegment; busy: boolean } {
  if (!snapshot?.team || snapshot.team.status !== 'active') return { busy: false };
  const outcome = summarizeTaskOutcomes(snapshot.tasks);
  const working = snapshot.team.members.filter((member) => member.status === 'working').length;
  const spawning = snapshot.team.members.filter((member) => member.status === 'spawning').length;
  const busy = working > 0 || spawning > 0 || outcome.open > 0;
  const workerLabel = working > 0
    ? `${working} working`
    : spawning > 0
      ? `${spawning} starting`
      : 'team idle';

  return {
    busy,
    segment: {
      id: 'team-activity',
      text: `${snapshot.team.name} · ${outcome.settled ? outcome.label : `${outcome.completed}/${outcome.total} done · ${workerLabel}`} · ${shortcut} team`,
      color: outcome.failed > 0 ? 'error' : busy || outcome.cancelled > 0 ? 'warning' : 'success',
    },
  };
}

export function buildSwarmActivitySegment(
  snapshot: SwarmSnapshot | null | undefined,
): { segment?: LineSegment; busy: boolean } {
  if (!snapshot?.active) return { busy: false };
  const working = snapshot.members.filter((member) => member.state === 'working').length;
  const waiting = snapshot.members.filter((member) => member.state === 'waiting').length;
  const stopped = snapshot.members.filter((member) => member.state === 'stopped').length;
  // Once workers were spawned and every single one has been killed, hide the finished badge.
  if (snapshot.members.length > 0 && working === 0 && waiting === 0 && stopped === 0) {
    return { busy: false };
  }
  const busy = working > 0;
  const parts = [
    `swarm: ${snapshot.title}`,
    `${working} working`,
    `${waiting} waiting`,
  ];
  if (snapshot.totalTokensUsed > 0) {
    parts.push(`${formatCompactTokens(snapshot.totalTokensUsed)} tok`);
  }
  if (snapshot.totalCostUsd > 0) {
    parts.push(`$${snapshot.totalCostUsd.toFixed(2)}`);
  }
  if (snapshot.budgetExceeded) {
    parts.push('BUDGET');
  }
  parts.push('ctrl+s');

  return {
    busy,
    segment: {
      id: 'swarm-activity',
      text: parts.join(' · '),
      color: snapshot.budgetExceeded ? 'error' : busy ? 'warning' : 'success',
    },
  };
}

function normalizeSegmentText(segment: LineSegment): string {
  return typeof segment.text === 'string' ? segment.text : String(segment.text ?? '');
}

export function resolveLineSegments(
  defaults: LineSegment[],
  extension?: LineExtension
): { segments: LineSegment[]; separator: string } {
  const extensionSegments = extension?.segments ?? [];
  const hiddenDefaultSegmentIds = new Set(extension?.hiddenDefaultSegmentIds ?? []);
  const visibleDefaults = defaults.filter((segment) => !hiddenDefaultSegmentIds.has(segment.id));
  const segments = extension?.replaceDefault
    ? extensionSegments
    : [...visibleDefaults, ...extensionSegments];

  return {
    segments: segments.filter((segment) =>
      segment.visible !== false && (segment.reserveSpace || normalizeSegmentText(segment).trim().length > 0)
    ),
    separator: extension?.separator ?? ' · ',
  };
}

export function formatLineSegments(
  defaults: LineSegment[],
  extension?: LineExtension
): string {
  const { segments, separator } = resolveLineSegments(defaults, extension);
  return segments.map((segment) => normalizeSegmentText(segment)).join(separator);
}

export function mergeLineExtensions(
  ...extensions: Array<LineExtension | undefined>
): LineExtension | undefined {
  const active = extensions.filter((extension): extension is LineExtension => extension !== undefined);
  if (active.length === 0) {
    return undefined;
  }
  const separator = [...active].reverse().find((extension) => extension.separator !== undefined)?.separator;

  return {
    replaceDefault: active.some((extension) => extension.replaceDefault),
    hiddenDefaultSegmentIds: Array.from(new Set(active.flatMap((extension) => extension.hiddenDefaultSegmentIds ?? []))),
    segments: active.flatMap((extension) => extension.segments ?? []),
    separator,
  };
}

function getSegmentToken(color?: LineSegmentColor): Parameters<Theme['fg']>[0] {
  switch (color) {
    case 'accent':
      return 'accent';
    case 'success':
      return 'success';
    case 'warning':
      return 'warning';
    case 'error':
      return 'error';
    case 'dim':
      return 'dim';
    case 'muted':
      return 'muted';
    case 'text':
    default:
      return 'text';
  }
}

export function renderLineSegments(
  segments: LineSegment[],
  separator: string,
  theme: Theme
): ReactNode[] {
  return segments.flatMap((segment, index) => {
    const nodes: ReactNode[] = [];
    if (index > 0) {
      nodes.push(<Text key={`${segment.id}:sep`}>{theme.fg('muted', separator)}</Text>);
    }
    const text = normalizeSegmentText(segment);
    // Reserve space: render invisible placeholder when text is empty
    const displayText = text.trim().length > 0 ? text : (segment.reserveSpace ? '\u00A0' : '');
    nodes.push(
      <Text key={segment.id}>{theme.fg(getSegmentToken(segment.color), displayText)}</Text>
    );
    return nodes;
  });
}

function buildStatusSegments(
  status: string,
  elapsed: string | undefined,
  tokens: string | undefined,
  queueCount: number,
  cancelHint: string
): LineSegment[] {
  const metrics = [elapsed, tokens].filter((part): part is string => Boolean(part));
  return [
    { id: 'status', text: status },
    {
      id: 'metrics',
      text: metrics.length > 0 ? `(${metrics.join(' · ')})` : '',
      color: 'muted',
    },
    {
      id: 'queue',
      text: queueCount > 0 ? `[${queueCount} queued]` : '',
      color: 'accent',
    },
    { id: 'cancel', text: cancelHint, color: 'muted' },
  ];
}

function StatusLineComponent({
  isWorking,
  status,
  elapsed,
  tokens,
  queueCount = 0,
  teamActivity,
  teamShortcut,
  swarmActivity,
  dreamActive,
  dreamDigestCount,
  lineExtension,
  onSpinnerFrame,
}: StatusLineProps) {
  const { colors, theme } = useTheme();
  const { t } = useTranslation();
  const teamStatus = buildTeamActivitySegment(teamActivity, teamShortcut);
  const swarmStatus = buildSwarmActivitySegment(swarmActivity);
  const dreamSegment: LineSegment | undefined = dreamActive
    ? { id: 'dream-activity', text: 'dreaming…', color: 'muted' }
    : (dreamDigestCount ?? 0) > 0
      ? {
          id: 'dream-digest',
          text: `✦ Dreamed ${dreamDigestCount} ${dreamDigestCount === 1 ? 'idea' : 'ideas'} · /dream review`,
          color: 'accent',
        }
      : undefined;
  const defaultSegments: LineSegment[] = [
    ...(isWorking ? buildStatusSegments(status, elapsed, tokens, queueCount, t('ui.escToCancel')) : []),
    ...(teamStatus.segment ? [teamStatus.segment] : []),
    ...(swarmStatus.segment ? [swarmStatus.segment] : []),
    ...(dreamSegment ? [dreamSegment] : []),
  ];
  const { segments, separator } = resolveLineSegments(defaultSegments, lineExtension);

  // Always render to maintain stable layout - show placeholder when not working
  // and no custom status segments were supplied.
  if (!isWorking && segments.length === 0) {
    return (
      <Box height={1}>
        <Text color={colors.dim}> </Text>
      </Box>
    );
  }

  return (
    <Box>
      {(isWorking || teamStatus.busy || swarmStatus.busy) && (
        <>
          <Text color={colors.accent}>
            <WorkingSpinner onFrame={onSpinnerFrame} />
          </Text>
          <Text> </Text>
        </>
      )}
      {renderLineSegments(segments, separator, theme)}
    </Box>
  );
}

/**
 * Memoized StatusLine - prevents unnecessary re-renders
 * Note: We don't memoize too strictly since spinner animation needs updates
 */
export const StatusLine = memo(StatusLineComponent, (prev, next) => {
  // Don't skip re-render when working (spinner needs animation updates)
  if (prev.isWorking || next.isWorking) {
    // Only skip if all values are identical
    return prev.isWorking === next.isWorking &&
           prev.status === next.status &&
           prev.elapsed === next.elapsed &&
           prev.tokens === next.tokens &&
           prev.queueCount === next.queueCount &&
           prev.contextPercent === next.contextPercent &&
           prev.contextTokens?.used === next.contextTokens?.used &&
           prev.contextTokens?.total === next.contextTokens?.total &&
           prev.provider === next.provider &&
           prev.model === next.model &&
           prev.teamActivity === next.teamActivity &&
           prev.swarmActivity === next.swarmActivity &&
           prev.dreamActive === next.dreamActive &&
           prev.dreamDigestCount === next.dreamDigestCount &&
           prev.lineExtension === next.lineExtension;
  }
  // When both are not working, can safely skip
  return prev.teamActivity === next.teamActivity &&
         prev.swarmActivity === next.swarmActivity &&
         prev.dreamActive === next.dreamActive &&
         prev.dreamDigestCount === next.dreamDigestCount &&
         prev.lineExtension === next.lineExtension;
});
