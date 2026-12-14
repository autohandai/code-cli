/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, measureElement, useBoxMetrics, useStdout, useInput, type DOMElement } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { useTheme } from '../theme/ThemeContext.js';
import { formatDiffRows, formatWorkspaceChanges, isDiffOutput } from '../diffPresentation.js';
import { renderTerminalMarkdown } from '../../core/immediateCommandRouter.js';
import { stripAnsiCodes } from '../displayUtils.js';
import { hiddenLineCount } from '../toolOutput.js';
import { TodoListOutput } from './TodoListOutput.js';
import { TeamTaskListOutput } from './TeamTaskListOutput.js';
import { ComputerUseProgress } from './ComputerUseProgress.js';
import { isComputerUseStep } from '../../computer/computerUseOutput.js';
import type { OutputLayout } from './mouseInput.js';
import { toolDisplayLabel } from '../toolLabels.js';
import { isBlockedResult, summarizeToolCalls } from '../toolCallGroups.js';

/** Tools whose JSON results are painted as panels instead of printed verbatim. */
const TEAM_TASK_TOOLS = new Set([
  'task_list',
  'task_get',
  'create_task',
  'task_update',
  'task_stop',
  'task_output',
]);

/**
 * Shared by the live and <Static> renderers so a tool only has to be routed once.
 * Returns null when the tool has no dedicated panel.
 */
function specialToolRenderer(tool: string, output: string, success: boolean, expandable: boolean): React.ReactElement | null {
  if (tool === 'computer_use') {
    try {
      const steps: unknown = JSON.parse(output);
      if (Array.isArray(steps) && steps.every(isComputerUseStep)) return <ComputerUseProgress steps={steps} />;
    } catch { return null; }
  }
  if (tool === 'workspace_changes') {
    return <WorkspaceChangesOutput output={output} compact={expandable} />;
  }
  if (tool === 'todo_write') {
    return <TodoListOutput output={output} />;
  }
  // Failed task calls return a plain message ("Task ... not found."), which
  // belongs in the standard error box rather than an empty panel.
  if (success && TEAM_TASK_TOOLS.has(tool)) {
    return <TeamTaskListOutput output={output} />;
  }
  return null;
}

export interface ToolOutputEntry {
  id: string;
  type?: 'single';
  tool: string;
  success: boolean;
  /** The user stopped the tool mid-run; shown as interrupted rather than failed. */
  interrupted?: boolean;
  output: string;
  timestamp: number;
  /** Internal model reasoning captured with the tool call; not rendered in completed history. */
  thought?: string;
  /** Bounded detail hidden from the transcript until the user expands it. */
  expandedOutput?: string;
}

export interface LiveCommandEntry {
  id: string;
  command: string;
  stdout: string;
  stderr: string;
  startedAt: number;
  isExpanded: boolean;
}

const LIVE_COMMAND_COLLAPSED_LINES = 5;

function getVisibleTail(text: string, maxLines: number): { lines: string[]; hiddenLineCount: number } {
  const normalized = text.trimEnd();
  if (!normalized) {
    return { lines: [], hiddenLineCount: 0 };
  }

  const lines = normalized.split('\n');
  if (lines.length <= maxLines) {
    return { lines, hiddenLineCount: 0 };
  }

  return {
    lines: lines.slice(-maxLines),
    hiddenLineCount: lines.length - maxLines,
  };
}

function getLines(text: string): string[] {
  const normalized = text.trimEnd();
  return normalized ? normalized.split('\n') : [];
}

export function ThemedDiffOutput({ output, inset = 0 }: { output: string; inset?: number }) {
  const { theme } = useTheme();
  const { stdout } = useStdout();
  const width = Math.max(1, (stdout.columns ?? 80) - inset - 1);
  return <Text>{formatDiffRows(output, width, theme).join('\n')}</Text>;
}

export function WorkspaceChangesOutput({ output, compact = false }: { output: string; compact?: boolean }) {
  const { theme } = useTheme();
  const { stdout } = useStdout();
  const rows = formatWorkspaceChanges(output, Math.max(1, (stdout.columns ?? 80) - 1), theme, compact);
  return <Box flexDirection="column" marginBottom={1}>
    <Text>{rows?.join('\n') ?? renderTerminalMarkdown(output)}</Text>
    {compact && <Text>{theme.fg('muted', 'Ctrl+O expand')}</Text>}
  </Box>;
}

function getCollapsedLiveCommandViews(
  stdout: string,
  stderr: string,
  maxLines: number
): {
  stdoutView: { lines: string[]; hiddenLineCount: number };
  stderrView: { lines: string[]; hiddenLineCount: number };
} {
  const stdoutLines = getLines(stdout);
  const stderrLines = getLines(stderr);
  const totalLines = stdoutLines.length + stderrLines.length;

  if (totalLines <= maxLines) {
    return {
      stdoutView: { lines: stdoutLines, hiddenLineCount: 0 },
      stderrView: { lines: stderrLines, hiddenLineCount: 0 },
    };
  }

  if (stdoutLines.length === 0) {
    return {
      stdoutView: { lines: [], hiddenLineCount: 0 },
      stderrView: getVisibleTail(stderr, maxLines),
    };
  }

  if (stderrLines.length > 0) {
    return {
      stdoutView: { lines: [], hiddenLineCount: stdoutLines.length },
      stderrView: getVisibleTail(stderr, maxLines),
    };
  }

  return {
    stdoutView: getVisibleTail(stdout, maxLines),
    stderrView: { lines: [], hiddenLineCount: 0 },
  };
}

/** A single tool call within a batch group */
export interface BatchToolItem {
  tool: string;
  label: string;      // e.g., "src/index.ts" or "npm test"
  detail?: string;    // e.g., "1769 lines • 65.69 KB"
  success: boolean;
}

/** Grouped batch of parallel tool calls */
export interface ToolOutputBatchEntry {
  id: string;
  type: 'batch';
  thought?: string;
  groups: Array<{
    tool: string;
    items: BatchToolItem[];
  }>;
  allSuccess: boolean;
  timestamp: number;
}

/** Union type for Static items */
export type ToolOutputItem = ToolOutputEntry | ToolOutputBatchEntry;

export interface ToolOutputProps {
  entry: ToolOutputEntry;
}

/** A preview says how much it leaves out; a summary of the detail only says it can be opened. */
function expandHint(shown: string, expanded: string): string {
  const hidden = hiddenLineCount(shown, expanded);
  return hidden > 0
    ? `+ ${hidden} ${hidden === 1 ? 'line' : 'lines'} (ctrl+o to expand)`
    : 'Ctrl+O expand';
}

function ToolOutputComponent({ entry }: ToolOutputProps) {
  const { colors } = useTheme();
  const { tool, success, output } = entry;

  const renderedOutput = output ? renderTerminalMarkdown(output) : '';

  const special = specialToolRenderer(tool, output, success, Boolean(entry.expandedOutput));
  if (special) {
    return special;
  }

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box>
        {entry.interrupted
          ? <Text color={colors.muted}>⊘</Text>
          : <Text color={success ? colors.success : colors.error}>{success ? '✔' : '✖'}</Text>}
        <Text bold> {toolDisplayLabel(tool, 'done')}</Text>
      </Box>
      {output && (
        success ? (
          isDiffOutput(tool, output)
            ? <ThemedDiffOutput output={output} />
            : <Text color={colors.toolOutput}>{renderedOutput}</Text>
        ) : (
          <Box flexDirection="column">
            <Text color={colors.error}>┌─ Error ─────────────────────────────────</Text>
            <Text><Text color={colors.error}>│ </Text>{renderedOutput}</Text>
            <Text color={colors.error}>└─────────────────────────────────────────</Text>
          </Box>
        )
      )}
      {entry.expandedOutput ? (
        <Text color={colors.muted}>{expandHint(output, entry.expandedOutput)}</Text>
      ) : null}
    </Box>
  );
}

export interface ExpandedToolOutputProps extends ToolOutputProps {
  terminalRows?: number;
  terminalColumns?: number;
}

export function ExpandedToolOutput({ entry, terminalRows = 24, terminalColumns = 80 }: ExpandedToolOutputProps) {
  const { colors, theme } = useTheme();
  const [offset, setOffset] = useState(0);
  const pageSize = Math.max(1, Math.min(40, Math.floor(terminalRows / 2) - 3, terminalRows - 16));
  const lines = useMemo(() => {
    const plain = stripAnsiCodes(entry.expandedOutput ?? '');
    const width = Math.max(1, terminalColumns - 1);
    if (entry.tool === 'workspace_changes') {
      const rows = formatWorkspaceChanges(plain, width, theme);
      if (rows) return rows;
    }
    return isDiffOutput(entry.tool, plain) ? formatDiffRows(plain, width, theme)
      : wrapAnsi(plain, width, { hard: true, trim: false }).split('\n');
  }, [entry.expandedOutput, entry.tool, theme, terminalColumns]);
  const lastPageOffset = Math.floor((lines.length - 1) / pageSize) * pageSize;
  const start = Math.min(Math.floor(offset / pageSize) * pageSize, lastPageOffset);

  useInput((_input, key) => {
    if (key.pageDown) setOffset(Math.min(start + pageSize, lastPageOffset));
    if (key.pageUp) setOffset(Math.max(0, start - pageSize));
  });

  if (!entry.expandedOutput) return null;
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={colors.muted} wrap="truncate">{toolDisplayLabel(entry.tool, 'done')} details · Ctrl+O collapse</Text>
      <Text color={colors.toolOutput}>{lines.slice(start, start + pageSize).join('\n')}</Text>
      <Text color={colors.muted} wrap="truncate">{`Rows ${start + 1}–${Math.min(start + pageSize, lines.length)} of ${lines.length} · PgUp/PgDn`}</Text>
    </Box>
  );
}

/**
 * Static version of ToolOutput for use in Ink's <Static> component.
 * Renders completed tool outputs that never need to update.
 *
 * Memoized so it does not re-execute when parent re-renders on resize.
 */
export const ToolOutputStatic = memo(ToolOutputComponent, (prev, next) =>
  prev.entry.id === next.entry.id &&
  prev.entry.output === next.entry.output &&
  prev.entry.expandedOutput === next.entry.expandedOutput &&
  prev.entry.thought === next.entry.thought
);

/** Max items to show per group before collapsing */
const MAX_VISIBLE_PER_GROUP = 4;

/**
 * Renders a batch of parallel tool calls the way the full-screen transcript shows consecutive
 * calls: one summary line ("Read 3 files, ran 1 shell command"), then each call on a ⎿ row.
 *
 * Memoized so it does not re-execute when parent re-renders on resize.
 */
function ToolOutputBatchStaticComponent({ entry }: { entry: ToolOutputBatchEntry }) {
  const { colors } = useTheme();
  const { groups } = entry;
  const summary = summarizeToolCalls(groups.flatMap(group => group.items.map(item => ({
    tool: item.tool,
    success: item.success,
    blocked: isBlockedResult({ role: 'tool', tool: item.tool, success: item.success, content: item.detail ?? item.label }),
  }))));

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={colors.muted}>{summary}</Text>
      {groups.map((group, gi) => {
        const visible = group.items.slice(0, MAX_VISIBLE_PER_GROUP);
        const hidden = group.items.length - visible.length;

        return (
          <Box key={`${group.tool}-${gi}`} flexDirection="column">
            {visible.map((item, ii) => {
              const shouldRenderDiffDetail = item.detail && isDiffOutput(item.tool, item.detail);
              return (
                <Box key={`${item.label}-${ii}`} flexDirection="column">
                  <Box>
                    <Text color={colors.muted}>{'  ⎿ '}</Text>
                    {!item.success && <Text color={colors.error}>× </Text>}
                    <Text color={item.success ? colors.toolOutput : colors.error}>
                      {renderTerminalMarkdown(item.label)}
                    </Text>
                    {item.detail && !shouldRenderDiffDetail && (
                      <Text color={colors.muted}> · {renderTerminalMarkdown(item.detail)}</Text>
                    )}
                  </Box>
                  {shouldRenderDiffDetail && (
                    <Box marginLeft={4}>
                      <ThemedDiffOutput inset={4} output={item.detail ?? ''} />
                    </Box>
                  )}
                </Box>
              );
            })}

            {hidden > 0 && (
              <Box>
                <Text color={colors.muted}>  ⎿ +{hidden} more</Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

export const ToolOutputBatchStatic = memo(ToolOutputBatchStaticComponent, (prev, next) =>
  prev.entry.id === next.entry.id &&
  prev.entry.thought === next.entry.thought &&
  prev.entry.groups.length === next.entry.groups.length
);


export interface LiveCommandBlockProps {
  entry: LiveCommandEntry;
  /** Publishes the click target for this command while it is rendered live. */
  onLayoutChange?: (layout: OutputLayout | null) => void;
}

export function getLiveCommandViews(entry: LiveCommandEntry) {
  return entry.isExpanded
    ? {
      stdoutView: { lines: getLines(entry.stdout), hiddenLineCount: 0 },
      stderrView: { lines: getLines(entry.stderr), hiddenLineCount: 0 },
    }
    : getCollapsedLiveCommandViews(entry.stdout, entry.stderr, LIVE_COMMAND_COLLAPSED_LINES);
}

export function LiveCommandBlock({ entry, onLayoutChange }: LiveCommandBlockProps) {
  const { colors } = useTheme();
  const rootRef = useRef<DOMElement | null>(null);
  const metrics = useBoxMetrics(rootRef);
  const { stdoutView, stderrView } = getLiveCommandViews(entry);
  const hiddenLineCount = stdoutView.hiddenLineCount + stderrView.hiddenLineCount;
  const hint = entry.isExpanded ? 'Ctrl+O collapse' : 'Ctrl+O expand';
  const hasVisibleOutput = stdoutView.lines.length > 0 || stderrView.lines.length > 0;

  useEffect(() => {
    if (!onLayoutChange || !metrics.hasMeasured || !rootRef.current) {
      return;
    }
    const { x, y, width, height } = measureElement(rootRef.current);
    onLayoutChange({ x, y, width, height });
    return () => onLayoutChange(null);
  }, [entry.isExpanded, metrics.hasMeasured, metrics.height, metrics.left, metrics.top, metrics.width, onLayoutChange]);

  return (
    <Box ref={rootRef} flexDirection="column" marginBottom={1}>
      <Box>
        <Text color={colors.accent}>●</Text>
        <Text bold> Running {entry.command}</Text>
      </Box>
      {hiddenLineCount > 0 ? (
        <Text color={colors.muted}>showing last {stdoutView.lines.length + stderrView.lines.length} lines · click or {hint}</Text>
      ) : (
        <Text color={colors.muted}>click or {hint}</Text>
      )}
      <Box flexDirection="column" borderStyle="single" borderColor={colors.borderMuted} paddingX={1}>
        {hasVisibleOutput ? (
          <>
            {stdoutView.lines.length > 0 ? (
              <Text color={colors.toolOutput}>{renderTerminalMarkdown(stdoutView.lines.join('\n'))}</Text>
            ) : null}
            {stderrView.lines.length > 0 ? (
              <Box flexDirection="column">
                <Text color={colors.error}>stderr</Text>
                <Text color={colors.error}>{renderTerminalMarkdown(stderrView.lines.join('\n'))}</Text>
              </Box>
            ) : null}
          </>
        ) : (
          <Text color={colors.muted}>No output yet</Text>
        )}
      </Box>
    </Box>
  );
}
