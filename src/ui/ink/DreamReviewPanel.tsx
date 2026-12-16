/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import type { DreamEvidenceAnchor, DreamReviewEntry } from '../../core/dream/types.js';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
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

const clean = (v: string): string =>
  sanitizeAnnouncementText(v, { maxCharacters: 4096, preserveParagraphs: true });

const formatAnchors = (anchors: readonly DreamEvidenceAnchor[]): string =>
  anchors.map((a) => (a.line !== undefined ? `${clean(a.file)}:${a.line}` : clean(a.file))).join(', ');

const shortSha = (sha: string): string => clean(sha).trim().slice(0, 7);

const truncateLine = (text: string, max: number): string => {
  const s = clean(text).replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
};

const ConfidenceBadge = memo(({ confidence }: { confidence?: 'high' | 'medium' }) => {
  const { theme } = useTheme();
  return confidence ? <Text>{theme.fg(confidence === 'high' ? 'success' : 'warning', `[${confidence}]`)}</Text> : null;
});
ConfidenceBadge.displayName = 'ConfidenceBadge';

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

  const clampedIndex = useMemo(
    () => (entries.length === 0 ? -1 : Math.max(0, Math.min(selectedIndex, entries.length - 1))),
    [entries.length, selectedIndex],
  );
  const selectedEntry = clampedIndex >= 0 ? entries[clampedIndex] : undefined;

  const { listLimit, listStart, visibleEntries } = useMemo(() => {
    const limit = isInteractive ? Math.max(3, Math.floor(terminalRows) - 12) : entries.length;
    const start = Math.max(0, clampedIndex - limit + 1);
    return { listLimit: limit, listStart: start, visibleEntries: entries.slice(start, start + limit) };
  }, [clampedIndex, entries, isInteractive, terminalRows]);

  const selectedMeta = useMemo(() => {
    if (!selectedEntry) return undefined;
    return {
      id: clean(selectedEntry.id),
      content: clean(selectedEntry.content),
      anchors: selectedEntry.anchors.length > 0 ? `@ ${formatAnchors(selectedEntry.anchors)}` : '',
      sha: selectedEntry.commitSha ? shortSha(selectedEntry.commitSha) : '',
      tags: selectedEntry.tags.length > 0 ? ` · [${selectedEntry.tags.map(clean).join(', ')}]` : '',
      confidence: selectedEntry.confidence,
    };
  }, [selectedEntry]);

  const handleInput = useRef<(input: string, key: Key) => void>(() => {});
  handleInput.current = (input, key) => {
    if (key.ctrl && input === 'c') { onCtrlC?.(); return; }
    if (key.escape) { onClose?.(); return; }
    if (entries.length === 0) return;
    if (key.upArrow || key.downArrow) {
      setSelectedIndex(Math.max(0, Math.min(entries.length - 1, clampedIndex + (key.downArrow ? 1 : -1))));
      return;
    }
    if (!selectedEntry) return;
    const lower = input.toLowerCase();
    if (lower === 'a') onAct?.(selectedEntry);
    else if (lower === 'k') onKeep?.(selectedEntry);
    else if (lower === 'd') onDismiss?.(selectedEntry);
  };

  useInput(useCallback((input, key) => handleInput.current(input, key), []), { isActive: isInteractive });

  const summaryWidth = Math.max(24, terminalColumns - 32);
  const countLabel = `${entries.length} idea${entries.length === 1 ? '' : 's'} awaiting review`;

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} width={terminalColumns}>
      <Box gap={1}>
        <Text bold color={colors.accent}>✦ Dream Review</Text>
        <Text color={colors.muted}>({countLabel})</Text>
      </Box>
      {isInteractive ? (
        <Text color={colors.muted}>[↑/↓] select · [a] act · [k] keep · [d] dismiss · [Esc] close</Text>
      ) : null}

      {entries.length === 0 ? (
        <Text color={colors.muted}>All dream insights reviewed. Press Esc to close.</Text>
      ) : (
        <>
          <Box flexDirection="column">
            {visibleEntries.map((entry, offset) => {
              const isSelected = isInteractive && listStart + offset === clampedIndex;
              const anchorsText = entry.anchors.length > 0 ? `@ ${formatAnchors(entry.anchors)}` : '';
              const sha = entry.commitSha ? shortSha(entry.commitSha) : '';
              return (
                <Box key={entry.id} flexDirection="column">
                  <Box gap={1}>
                    {isInteractive ? <Text color={isSelected ? colors.accent : colors.muted}>{isSelected ? '›' : ' '}</Text> : null}
                    <ConfidenceBadge confidence={entry.confidence} />
                    <Text color={isSelected ? colors.accent : undefined} bold={isSelected}>
                      {truncateLine(entry.content, summaryWidth)}
                    </Text>
                  </Box>
                  {anchorsText || sha ? (
                    <Box gap={1} marginLeft={isInteractive ? 2 : 0}>
                      {anchorsText ? <Text color={colors.muted}>{anchorsText}</Text> : null}
                      {sha ? <Text color={colors.muted}>({sha})</Text> : null}
                    </Box>
                  ) : null}
                </Box>
              );
            })}
            {entries.length > listLimit ? (
              <Text color={colors.muted}>
                Showing {listStart + 1}–{Math.min(listStart + listLimit, entries.length)} of {entries.length}
              </Text>
            ) : null}
          </Box>

          {selectedMeta ? (
            <Box flexDirection="column" borderStyle="single" borderColor={colors.muted} paddingX={1}>
              <Box gap={1}>
                <Text bold color={colors.mdHeading}>Selected Insight</Text>
                <ConfidenceBadge confidence={selectedMeta.confidence} />
                {selectedMeta.sha ? <Text color={colors.muted}>commit {selectedMeta.sha}</Text> : null}
              </Box>
              <Text>{selectedMeta.content}</Text>
              {selectedMeta.anchors ? <Text color={colors.muted}>{selectedMeta.anchors}</Text> : null}
              <Text color={colors.muted}>ID: {selectedMeta.id}{selectedMeta.tags}</Text>
            </Box>
          ) : null}
        </>
      )}
    </Box>
  );
});
DreamReviewPanel.displayName = 'DreamReviewPanel';
