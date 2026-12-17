/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import type { DreamEvidenceAnchor, DreamReviewEntry } from '../../core/dream/types.js';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
import { isEscapeInput } from './components/Modal.js';
import { useTheme } from '../theme/ThemeContext.js';

export interface DreamReviewPanelProps {
  entries: DreamReviewEntry[];
  interactive?: boolean;
  onAct?: (entry: DreamReviewEntry) => void;
  onKeep?: (entry: DreamReviewEntry) => void;
  onDismiss?: (entry: DreamReviewEntry) => void;
  onClose?: () => void;
  onCtrlC?: () => void;
  terminalRows?: number;
  terminalColumns?: number;
}

const SPLIT_PANE_MIN_COLUMNS = 100;

const clean = (value: string): string =>
  sanitizeAnnouncementText(value, { maxCharacters: 4096, preserveParagraphs: true });

const formatAnchor = (anchor: DreamEvidenceAnchor): string =>
  anchor.line !== undefined ? `${clean(anchor.file)}:${anchor.line}` : clean(anchor.file);

const shortSha = (sha: string): string => clean(sha).trim().slice(0, 7);

const primaryFileBadge = (anchors: readonly DreamEvidenceAnchor[]): string => {
  if (anchors.length === 0) return '';
  const filePath = clean(anchors[0].file).trim();
  if (!filePath) return '';
  const parts = filePath.split(/[\\/]/);
  const basename = parts[parts.length - 1] ?? filePath;
  return anchors.length > 1 ? `${basename} +${anchors.length - 1}` : basename;
};

const truncateHeadline = (text: string, max: number): string => {
  const normalized = clean(text).replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
};

const formatRelativeAge = (isoTimestamp: string, nowMs: number): string => {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return '';
  const diffSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSeconds < 60) return 'just now';
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
  return `${Math.floor(diffSeconds / 86400)}d ago`;
};

const formatTopicTags = (tags: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const cleaned = clean(raw).trim().replace(/^#+/, '');
    if (!cleaned || cleaned.toLowerCase() === 'dream') continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(`#${cleaned}`);
  }
  return result;
};

const ConfidenceDot = memo(({ confidence }: { confidence?: 'high' | 'medium' }) => {
  const { colors } = useTheme();
  if (confidence === 'high') {
    return <Text color={colors.success}>●</Text>;
  }
  if (confidence === 'medium') {
    return <Text color={colors.warning}>◐</Text>;
  }
  return <Text color={colors.muted}>○</Text>;
});
ConfidenceDot.displayName = 'ConfidenceDot';

const ConfidencePill = memo(({ confidence }: { confidence?: 'high' | 'medium' }) => {
  const { colors } = useTheme();
  if (!confidence) return null;
  return (
    <Text bold color={confidence === 'high' ? colors.success : colors.warning}>
      [{confidence}]
    </Text>
  );
});
ConfidencePill.displayName = 'ConfidencePill';

interface QueueRowProps {
  entry: DreamReviewEntry;
  isSelected: boolean;
  isInteractive: boolean;
  rowWidth: number;
}

const QueueRow = memo(({ entry, isSelected, isInteractive, rowWidth }: QueueRowProps) => {
  const { colors } = useTheme();
  const badge = useMemo(() => primaryFileBadge(entry.anchors), [entry.anchors]);

  const { headline, showBadge } = useMemo(() => {
    const prefixCols = (isInteractive ? 2 : 0) + 2;
    const badgeCols = badge ? badge.length + 2 : 0;
    const canShowBadge = Boolean(badge) && rowWidth - prefixCols - badgeCols >= 14;
    const maxHeadline = Math.max(10, rowWidth - prefixCols - (canShowBadge ? badgeCols : 0));
    return {
      headline: truncateHeadline(entry.content, maxHeadline),
      showBadge: canShowBadge,
    };
  }, [badge, entry.content, isInteractive, rowWidth]);

  return (
    <Box justifyContent="space-between" width={rowWidth}>
      <Box gap={1}>
        {isInteractive ? (
          <Text bold={isSelected} color={isSelected ? colors.accent : colors.muted}>
            {isSelected ? '›' : ' '}
          </Text>
        ) : null}
        <ConfidenceDot confidence={entry.confidence} />
        <Text color={isSelected ? colors.accent : colors.text} bold={isSelected}>
          {headline}
        </Text>
      </Box>
      {showBadge ? (
        <Text color={isSelected ? colors.muted : (colors.dim ?? colors.muted)}>
          {badge}
        </Text>
      ) : null}
    </Box>
  );
});
QueueRow.displayName = 'QueueRow';

const DetailPane = memo(({ entry }: { entry: DreamReviewEntry }) => {
  const { colors } = useTheme();

  const detail = useMemo(
    () => ({
      id: clean(entry.id),
      content: clean(entry.content),
      sha: entry.commitSha ? shortSha(entry.commitSha) : '',
      anchors: entry.anchors.map(formatAnchor),
      tags: formatTopicTags(entry.tags),
      confidence: entry.confidence,
      stale: entry.stale,
    }),
    [entry],
  );

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      borderStyle="round"
      borderColor={colors.borderMuted ?? colors.dim}
      paddingX={1}
    >
      <Box justifyContent="space-between" flexWrap="wrap" gap={1}>
        <Box gap={1}>
          <Text bold color={colors.mdHeading}>Selected Insight</Text>
          <ConfidencePill confidence={detail.confidence} />
          {detail.stale ? <Text color={colors.warning}>[stale]</Text> : null}
        </Box>
        <Box gap={1}>
          {detail.sha ? <Text color={colors.muted}>commit {detail.sha}</Text> : null}
          <Text color={colors.dim ?? colors.muted}>ID: {detail.id}</Text>
        </Box>
      </Box>

      <Box marginTop={1}>
        <Text color={colors.text}>{detail.content}</Text>
      </Box>

      {detail.anchors.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color={colors.muted}>Evidence</Text>
          {detail.anchors.map((anchor, index) => (
            <Text key={`${anchor}-${index}`} color={colors.mdCode ?? colors.accent}>
              {'  '}@ {anchor}
            </Text>
          ))}
        </Box>
      ) : null}

      {detail.tags.length > 0 ? (
        <Box marginTop={1}>
          <Text color={colors.mdLink ?? colors.muted}>{detail.tags.join('  ')}</Text>
        </Box>
      ) : null}
    </Box>
  );
});
DetailPane.displayName = 'DetailPane';

export type DreamReviewKeyAction = 'ctrl-c' | 'close' | 'prev' | 'next' | 'act' | 'keep' | 'dismiss' | null;

// eslint-disable-next-line no-control-regex
const KITTY_CSI_U_RE = /^\x1b\[(\d+)(?:;(\d+)(?::(\d+))?)?u$/;

/**
 * Normalizes keyboard input across Ghostty, Kitty CSI-u, iTerm2, Terminal.app,
 * Windows Terminal, tmux, and SSH (including SS3 arrows, raw ESC, and CSI-u).
 */
export function normalizeDreamReviewAction(input: string, key: Key): DreamReviewKeyAction {
  const csiU = KITTY_CSI_U_RE.exec(input);
  if (csiU) {
    const eventType = csiU[3] ? Number(csiU[3]) : 1;
    if (eventType === 3) return null; // Ignore Kitty key-release events
    const codePoint = Number(csiU[1]);
    const modifiers = csiU[2] ? Number(csiU[2]) : 1;
    const hasCtrl = ((modifiers - 1) & 4) !== 0;
    const hasAlt = ((modifiers - 1) & 2) !== 0;
    if (hasCtrl && (codePoint === 99 || codePoint === 67)) return 'ctrl-c';
    if (codePoint === 27) return 'close';
    if (!hasCtrl && !hasAlt) {
      if (codePoint === 13) return 'act';
      const ch = String.fromCodePoint(codePoint).toLowerCase();
      if (ch === 'q') return 'close';
      if (ch === 'a') return 'act';
      if (ch === 'k') return 'keep';
      if (ch === 'd') return 'dismiss';
      if (ch === 'n') return 'next';
      if (ch === 'p') return 'prev';
    }
    return null;
  }

  const lower = input.toLowerCase();
  if ((key.ctrl && lower === 'c') || input === '\x03') return 'ctrl-c';
  if (isEscapeInput(input, key)) return 'close';
  if (key.upArrow || input === '\x1b[A' || input === '\x1bOA' || (key.shift && key.tab)) return 'prev';
  if (key.downArrow || input === '\x1b[B' || input === '\x1bOB' || (!key.shift && key.tab)) return 'next';
  if (key.return || input === '\r' || input === '\n') return 'act';
  if (key.ctrl || key.meta) return null;
  if (lower === 'q') return 'close';
  if (lower === 'a') return 'act';
  if (lower === 'k') return 'keep';
  if (lower === 'd') return 'dismiss';
  if (lower === 'n') return 'next';
  if (lower === 'p') return 'prev';
  return null;
}

const ActionFooter = memo(() => {
  const { colors } = useTheme();
  const sepColor = colors.dim ?? colors.muted;
  return (
    <Box flexWrap="wrap">
      <Text bold color={colors.accent}>[Enter/a] Act now</Text>
      <Text color={sepColor}> · </Text>
      <Text bold color={colors.success}>[k] Keep in memory</Text>
      <Text color={sepColor}> · </Text>
      <Text color={colors.error}>[d] Dismiss</Text>
      <Text color={sepColor}> · </Text>
      <Text color={colors.muted}>[↑/↓] Select</Text>
      <Text color={sepColor}> · </Text>
      <Text color={colors.muted}>[q/Esc] Close</Text>
    </Box>
  );
});
ActionFooter.displayName = 'ActionFooter';

export const DreamReviewPanel = memo(({
  entries,
  interactive,
  onAct,
  onKeep,
  onDismiss,
  onClose,
  onCtrlC,
  terminalRows = 24,
  terminalColumns = 80,
}: DreamReviewPanelProps) => {
  const { colors } = useTheme();
  const isInteractive = interactive ?? Boolean(onClose || onAct || onKeep || onDismiss);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const cardWidth = Math.max(40, Math.floor(terminalColumns));
  const innerWidth = Math.max(36, cardWidth - 4);
  const isSplitPane = cardWidth >= SPLIT_PANE_MIN_COLUMNS;
  const queueWidth = isSplitPane
    ? Math.max(32, Math.min(44, Math.floor(innerWidth * 0.4)))
    : innerWidth;

  const clampedIndex = useMemo(
    () => (entries.length === 0 ? -1 : Math.max(0, Math.min(selectedIndex, entries.length - 1))),
    [entries.length, selectedIndex],
  );
  const selectedEntry = clampedIndex >= 0 ? entries[clampedIndex] : undefined;

  const { listLimit, listStart, visibleEntries } = useMemo(() => {
    const chromeRows = isSplitPane ? 8 : 14;
    const limit = isInteractive ? Math.max(3, Math.floor(terminalRows) - chromeRows) : entries.length;
    const start = Math.max(0, clampedIndex - limit + 1);
    return { listLimit: limit, listStart: start, visibleEntries: entries.slice(start, start + limit) };
  }, [clampedIndex, entries, isInteractive, isSplitPane, terminalRows]);

  const relativeAge = useMemo(() => {
    if (!selectedEntry) return '';
    return formatRelativeAge(selectedEntry.updatedAt || selectedEntry.createdAt, Date.now());
  }, [selectedEntry]);

  const divider = useMemo(() => '─'.repeat(innerWidth), [innerWidth]);

  const handleInput = useRef<(input: string, key: Key) => void>(() => {});
  handleInput.current = (input, key) => {
    const action = normalizeDreamReviewAction(input, key);
    if (!action) return;
    if (action === 'ctrl-c') { onCtrlC?.(); return; }
    if (action === 'close') { onClose?.(); return; }
    if (entries.length === 0) return;
    if (action === 'prev' || action === 'next') {
      setSelectedIndex(Math.max(0, Math.min(entries.length - 1, clampedIndex + (action === 'next' ? 1 : -1))));
      return;
    }
    if (!selectedEntry) return;
    if (action === 'act') onAct?.(selectedEntry);
    else if (action === 'keep') onKeep?.(selectedEntry);
    else if (action === 'dismiss') onDismiss?.(selectedEntry);
  };

  useInput(useCallback((input, key) => handleInput.current(input, key), []), { isActive: isInteractive });

  const countLabel = `${entries.length} idea${entries.length === 1 ? '' : 's'} awaiting review`;
  const positionLabel = entries.length > 0 && clampedIndex >= 0 ? `${clampedIndex + 1}/${entries.length}` : '';

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={colors.border ?? colors.dim}
      paddingX={1}
      marginTop={1}
      marginBottom={1}
      width={cardWidth}
    >
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text bold color={colors.accent}>✦ Dream Review</Text>
          <Text color={colors.dim ?? colors.muted}>·</Text>
          <Text color={colors.muted}>{countLabel}</Text>
        </Box>
        {positionLabel ? (
          <Box gap={1}>
            <Text bold color={colors.accent}>{positionLabel}</Text>
            {relativeAge ? <Text color={colors.dim ?? colors.muted}>· {relativeAge}</Text> : null}
          </Box>
        ) : null}
      </Box>

      <Text color={colors.borderMuted ?? colors.dim}>{divider}</Text>

      {entries.length === 0 ? (
        <Box paddingY={1}>
          <Text color={colors.muted}>All dream insights reviewed. Press Esc to close.</Text>
        </Box>
      ) : (
        <>
          <Box flexDirection={isSplitPane ? 'row' : 'column'} gap={1}>
            <Box flexDirection="column" width={queueWidth} flexShrink={0}>
              {isSplitPane ? <Text bold color={colors.muted}>Queue</Text> : null}
              {visibleEntries.map((entry, offset) => (
                <QueueRow
                  key={entry.id}
                  entry={entry}
                  isSelected={isInteractive && listStart + offset === clampedIndex}
                  isInteractive={isInteractive}
                  rowWidth={queueWidth}
                />
              ))}
              {entries.length > listLimit ? (
                <Text color={colors.dim ?? colors.muted}>
                  Showing {listStart + 1}–{Math.min(listStart + listLimit, entries.length)} of {entries.length}
                </Text>
              ) : null}
            </Box>

            {selectedEntry ? <DetailPane entry={selectedEntry} /> : null}
          </Box>

          {isInteractive ? (
            <>
              <Text color={colors.borderMuted ?? colors.dim}>{divider}</Text>
              <ActionFooter />
            </>
          ) : null}
        </>
      )}
    </Box>
  );
});
DreamReviewPanel.displayName = 'DreamReviewPanel';
