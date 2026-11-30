/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useEffect, useRef, useState } from 'react';
import { Box, Text, measureElement, useBoxMetrics, type DOMElement } from 'ink';
import type { Lane, LaneStatus } from '../../core/lanes/LaneManager.js';
import { formatLaneElapsed, formatLaneTokens } from '../../core/lanes/laneFormat.js';
import { useTheme } from '../theme/ThemeContext.js';
import type { OutputLayout } from './mouseInput.js';

const MARKERS: Record<LaneStatus, string> = {
  running: '○', completed: '✓', partial: '◐', failed: '✗', cancelled: '⊘',
};
const MARKER_WIDTH = 2;
const FOCUS_PREFIX = '› ';
const GAP = 2;
const MIN_DESCRIPTION_WIDTH = 4;

/** The row id of the main conversation, for selection and mouse targets. */
export const MAIN_LANE_ROW = 'main';

export interface LaneRowLayout {
  marker: string;
  name: string;
  description: string;
  meta: string;
}

export interface LaneRowState {
  focused?: boolean;
  viewing?: boolean;
}

/** Lane text comes from a model: keep it to one line of printable characters. */
function printable(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/ +/g, ' ').trim();
}

function truncate(value: string, width: number): string {
  if (value.length <= width) return value;
  return width <= 1 ? '…' : `${value.slice(0, width - 1)}…`;
}

/**
 * Fits one lane into `width` columns. The name is kept longest, then elapsed time,
 * then tokens; the description takes whatever is left. A focused row says what Enter does.
 */
export function layoutLaneRow(lane: Lane, width: number, now: number, state: LaneRowState = {}): LaneRowLayout {
  const name = printable(lane.name);
  const unread = lane.unread ? `${lane.unread} new · ` : '';
  const description = `${unread}${printable(lane.description)}`;
  const elapsed = formatLaneElapsed((lane.finishedAt ?? now) - lane.startedAt);
  const tokens = formatLaneTokens(lane.totalTokens);
  const suffix = state.viewing ? ' · viewing' : '';
  const room = width - MARKER_WIDTH - (state.focused ? FOCUS_PREFIX.length : 0);
  const candidates = state.focused
    ? ['Enter to view']
    : [tokens ? `${elapsed} · ${tokens}${suffix}` : `${elapsed}${suffix}`, `${elapsed}${suffix}`, elapsed];
  const meta = candidates.find(candidate => name.length + GAP + candidate.length <= room) ?? '';
  const afterName = room - name.length - (meta ? GAP + meta.length : 0) - GAP;
  return {
    marker: MARKERS[lane.status],
    name: truncate(name, Math.max(1, room)),
    description: description.length <= afterName || afterName >= MIN_DESCRIPTION_WIDTH ? truncate(description, Math.max(0, afterName)) : '',
    meta,
  };
}

/**
 * Chooses the lanes that fit in `capacity` rows. When they do not all fit, the last
 * row is given to the overflow count; the kept lane (the focused one) wins, then
 * running lanes, then the latest to finish.
 */
export function selectVisibleLanes(lanes: readonly Lane[], capacity: number, keepId?: string): { visible: Lane[]; hidden: number } {
  if (lanes.length <= capacity) return { visible: [...lanes], hidden: 0 };
  const byPriority = [...lanes].sort((left, right) =>
    Number(right.id === keepId) - Number(left.id === keepId)
    || Number(right.status === 'running') - Number(left.status === 'running')
    || (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
  const kept = new Set(byPriority.slice(0, Math.max(0, capacity - 1)));
  const visible = lanes.filter(lane => kept.has(lane));
  return { visible, hidden: lanes.length - visible.length };
}

/** Rows the lanes list may take, including `main`, so it never crowds a short terminal. */
export function lanesRowBudget(terminalRows: number | undefined): number {
  if (terminalRows === undefined) return 5;
  if (terminalRows < 10) return 2;
  return Math.min(6, Math.max(3, Math.floor(terminalRows / 6)));
}

export interface LanesListProps {
  lanes: readonly Lane[];
  width: number;
  /** Total rows available, counting the `main` row and the overflow row. */
  maxRows: number;
  clock?: () => number;
  /** Keyboard focus: 0 is `main`, n is the nth lane; null or absent when the list is not focused. */
  focusedIndex?: number | null;
  /** The lane shown in place of main, if any. */
  viewingId?: string;
  /** Reports each row's position on screen so a click can select it. */
  onRowLayoutChange?: (rowId: string, layout: OutputLayout | null) => void;
}

/** Reports one row's screen position to the mouse handler while it is on screen. */
const MeasuredRow = memo(function MeasuredRow({ rowId, onLayoutChange, children }: {
  rowId: string;
  onLayoutChange?: (rowId: string, layout: OutputLayout | null) => void;
  children: React.ReactNode;
}) {
  const rowRef = useRef<DOMElement | null>(null);
  const metrics = useBoxMetrics(rowRef);
  useEffect(() => {
    if (!onLayoutChange || !metrics.hasMeasured || !rowRef.current) return undefined;
    const { x, y, width, height } = measureElement(rowRef.current);
    onLayoutChange(rowId, { x, y, width, height });
    return () => onLayoutChange(rowId, null);
  }, [metrics.hasMeasured, metrics.height, metrics.left, metrics.top, metrics.width, onLayoutChange, rowId]);
  return <Box ref={rowRef} flexShrink={0}>{children}</Box>;
});

/** The main conversation and its lanes, listed underneath the composer. */
export const LanesList = memo(function LanesList({
  lanes, width, maxRows, clock = Date.now, focusedIndex = null, viewingId, onRowLayoutChange,
}: LanesListProps) {
  const { colors } = useTheme();
  const [now, setNow] = useState(clock);
  const running = lanes.some(lane => lane.status === 'running');

  useEffect(() => {
    if (!running) return undefined;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    return () => clearInterval(timer);
  }, [running, clock]);

  if (lanes.length === 0) return null;

  const focusedLane = focusedIndex !== null && focusedIndex > 0 ? lanes[focusedIndex - 1] : undefined;
  const { visible, hidden } = selectVisibleLanes(lanes, Math.max(1, maxRows - 1), focusedLane?.id);
  const markerColor: Record<LaneStatus, string | undefined> = {
    running: undefined, completed: colors.success, partial: colors.warning, failed: colors.error, cancelled: colors.muted,
  };
  const mainFocused = focusedIndex === 0;

  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      <MeasuredRow rowId={MAIN_LANE_ROW} onLayoutChange={onRowLayoutChange}>
        <Text bold={!viewingId} color={mainFocused ? colors.accent : undefined} wrap="truncate">
          {mainFocused ? FOCUS_PREFIX : ''}● main{mainFocused ? <Text color={colors.muted}>{viewingId ? '  Enter for main' : '  ↓ lanes · Esc composer'}</Text> : null}
        </Text>
      </MeasuredRow>
      {visible.map((lane) => {
        const focused = lane.id === focusedLane?.id;
        const viewing = lane.id === viewingId;
        const row = layoutLaneRow(lane, width, now, { focused, viewing });
        return (
          <MeasuredRow key={lane.id} rowId={lane.id} onLayoutChange={onRowLayoutChange}>
            <Box width={width} justifyContent="space-between">
              <Text wrap="truncate" bold={viewing} color={focused ? colors.accent : undefined}>
                {focused ? FOCUS_PREFIX : ''}<Text color={markerColor[lane.status]}>{row.marker}</Text> {row.name}
                {row.description ? <Text color={lane.unread ? colors.warning : colors.muted}>{'  '}{row.description}</Text> : null}
              </Text>
              {row.meta ? <Box flexShrink={0} marginLeft={GAP}><Text color={focused ? colors.accent : colors.muted}>{row.meta}</Text></Box> : null}
            </Box>
          </MeasuredRow>
        );
      })}
      {hidden > 0 ? <Text color={colors.muted} wrap="truncate">{`  +${hidden} more`}</Text> : null}
    </Box>
  );
});
