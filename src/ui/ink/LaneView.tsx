/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { LaneEvent } from '../../core/lanes/LaneManager.js';
import type { LaneViewState } from '../../core/lanes/laneRuntime.js';
import { formatLaneElapsed, formatLaneTokens } from '../../core/lanes/laneFormat.js';
import { useTheme } from '../theme/ThemeContext.js';

export type LaneViewTone = 'text' | 'muted' | 'accent' | 'success' | 'warning' | 'error';

export interface LaneViewLine {
  text: string;
  tone: LaneViewTone;
}

const RESULT_PREVIEW_LINES = 3;

/** Model and tool text is shown, never interpreted: strip escapes and control characters. */
function printable(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

function wrap(line: string, width: number): string[] {
  const room = Math.max(1, width);
  if (line.length <= room) return [line];
  const rows: string[] = [];
  let rest = line;
  while (rest.length > room) {
    const space = rest.lastIndexOf(' ', room);
    const cut = space > 0 ? space : room;
    rows.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) rows.push(rest);
  return rows;
}

function rowsFor(event: LaneEvent): LaneViewLine[] {
  const lines = printable(event.text).split('\n').map(line => line.trimEnd());
  const first = lines[0] ?? '';
  switch (event.kind) {
    case 'opened': return [{ text: `Task: ${first}`, tone: 'muted' }];
    case 'thinking': return [{ text: '… thinking', tone: 'muted' }];
    case 'assistant': return lines.map(text => ({ text, tone: 'text' as const }));
    case 'tool': return [{ text: `⏺ ${first}`, tone: 'accent' }];
    case 'tool_result': {
      const output = lines.slice(1).filter(line => line.trim());
      const shown = output.slice(0, RESULT_PREVIEW_LINES).map((text, index) => ({ text: `${index === 0 ? '  ⎿ ' : '    '}${text}`, tone: 'muted' as const }));
      if (output.length > RESULT_PREVIEW_LINES) shown.push({ text: `    … ${output.length - RESULT_PREVIEW_LINES} more lines`, tone: 'muted' });
      return shown.length ? shown : [{ text: '  ⎿ (no output)', tone: 'muted' }];
    }
    case 'to_main': return [{ text: `→ main: ${first}`, tone: 'warning' }, ...lines.slice(1).map(text => ({ text, tone: 'warning' as const }))];
    case 'to_lane': return [{ text: `you → lane: ${first}`, tone: 'accent' }, ...lines.slice(1).map(text => ({ text, tone: 'accent' as const }))];
    case 'instruction': return [{ text: '  ⎿ read by the lane', tone: 'muted' }];
    case 'cancel_requested': return [{ text: 'Cancellation requested.', tone: 'warning' }];
    case 'settled': return lines.map((text, index) => ({
      text, tone: index === 0 ? (/completed/.test(text) ? 'success' as const : /failed/.test(text) ? 'error' as const : 'warning' as const) : 'text' as const,
    }));
  }
}

/** The lane's transcript as rows of at most `width` columns, newest last, at most `maxLines` of them. */
export function laneViewLines(events: readonly LaneEvent[], width: number, maxLines: number): LaneViewLine[] {
  const rows: LaneViewLine[] = [];
  let previous: LaneEvent['kind'] | undefined;
  for (const event of events) {
    if (event.kind === 'thinking' && previous === 'thinking') continue;
    previous = event.kind;
    for (const row of rowsFor(event)) {
      for (const text of wrap(row.text, width)) rows.push({ text, tone: row.tone });
    }
  }
  return maxLines > 0 ? rows.slice(-maxLines) : [];
}

export interface LaneViewProps {
  view: LaneViewState;
  width: number;
  /** Rows for the whole view, header included. */
  maxRows: number;
  /** The first Ctrl+C was pressed; the next one cancels the lane. */
  cancelArmed: boolean;
  clock?: () => number;
}

const HEADER_ROWS = 2;
const BORDER_ROWS = 2;
const BORDER_COLUMNS = 2;

/** Rows the lane view may take: most of the screen, leaving room for the composer and its footer. */
export function laneViewRowBudget(terminalRows: number | undefined): number {
  if (terminalRows === undefined) return 16;
  return Math.max(6, Math.floor(terminalRows * 0.6));
}

/** A lane's live transcript, shown in place of main while the user views that lane. */
export const LaneView = memo(function LaneView({ view, width, maxRows, cancelArmed, clock = Date.now }: LaneViewProps) {
  const { colors } = useTheme();
  const { lane, events } = view;
  const running = lane.status === 'running';
  const [now, setNow] = useState(clock);
  useEffect(() => {
    if (!running) return undefined;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), 1000);
    return () => clearInterval(timer);
  }, [running, clock]);

  const tone: Record<LaneViewTone, string | undefined> = {
    text: undefined, muted: colors.muted, accent: colors.accent, success: colors.success, warning: colors.warning, error: colors.error,
  };
  const meta = [
    lane.status,
    formatLaneElapsed((lane.finishedAt ?? now) - lane.startedAt),
    formatLaneTokens(lane.totalTokens),
  ].filter(Boolean).join(' · ');
  const hint = cancelArmed
    ? `Press Ctrl+C again to cancel lane ${lane.name}`
    : ['Esc back to main', running ? 'Ctrl+C cancel lane' : '', 'what you send goes to this lane'].filter(Boolean).join(' · ');
  const lines = laneViewLines(events, Math.max(10, width - BORDER_COLUMNS), Math.max(1, maxRows - HEADER_ROWS - BORDER_ROWS));

  return (
    <Box flexDirection="column" width={width} flexShrink={0} borderStyle="round" borderColor={colors.accent} paddingX={0}>
      <Text wrap="truncate"><Text bold>Lane {lane.name}</Text><Text color={colors.muted}>{`  ${lane.description}  ${meta}`}</Text></Text>
      <Text wrap="truncate" color={cancelArmed ? colors.warning : colors.muted}>{hint}</Text>
      {lines.length === 0
        ? <Text color={colors.muted}>Nothing yet.</Text>
        : lines.map((line, index) => <Text key={index} wrap="truncate" color={tone[line.tone]}>{line.text}</Text>)}
    </Box>
  );
});
