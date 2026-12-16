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
import type { ColorToken } from '../theme/types.js';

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

function clean(value: string): string {
  return sanitizeAnnouncementText(value, { maxCharacters: 4096, preserveParagraphs: true });
}

function formatAnchor(anchor: DreamEvidenceAnchor): string {
  const file = clean(anchor.file);
  return anchor.line !== undefined ? `${file}:${anchor.line}` : file;
}

function formatAnchorsSummary(anchors: readonly DreamEvidenceAnchor[]): string {
  return anchors.map(formatAnchor).join(', ');
}

function formatShortSha(commitSha: string): string {
  return clean(commitSha).trim().slice(0, 7);
}

function truncateSingleLine(text: string, maxLength: number): string {
  const normalized = clean(text).replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 1))}…`;
}

function getConfidenceToken(confidence: 'high' | 'medium'): ColorToken {
  return confidence === 'high' ? 'success' : 'warning';
}

const ConfidenceBadge = memo(({ confidence }: { confidence?: 'high' | 'medium' }) => {
  const { theme } = useTheme();
  if (!confidence) {
    return null;
  }
  return <Text>{theme.fg(getConfidenceToken(confidence), `[${confidence}]`)}</Text>;
});
ConfidenceBadge.displayName = 'ConfidenceBadge';

export const DreamReviewPanel = memo(
  ({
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

    const clampedIndex = useMemo(() => {
      if (entries.length === 0) {
        return -1;
      }
      return Math.max(0, Math.min(selectedIndex, entries.length - 1));
    }, [entries.length, selectedIndex]);

    const selectedEntry = clampedIndex >= 0 ? entries[clampedIndex] : undefined;

    const handleInput = useRef<(input: string, key: Key) => void>(() => {});
    handleInput.current = (input, key) => {
      if (key.ctrl && input === 'c') {
        onCtrlC?.();
        return;
      }

      if (key.escape) {
        onClose?.();
        return;
      }

      if (entries.length === 0) {
        return;
      }

      if (key.upArrow || key.downArrow) {
        const delta = key.downArrow ? 1 : -1;
        setSelectedIndex(Math.max(0, Math.min(entries.length - 1, clampedIndex + delta)));
        return;
      }

      if (!selectedEntry) {
        return;
      }

      const lower = input.toLowerCase();
      if (lower === 'a') {
        onAct?.(selectedEntry);
        return;
      }
      if (lower === 'k') {
        onKeep?.(selectedEntry);
        return;
      }
      if (lower === 'd') {
        onDismiss?.(selectedEntry);
      }
    };

    useInput(
      useCallback((input, key) => handleInput.current(input, key), []),
      { isActive: isInteractive },
    );

    const listLimit = isInteractive
      ? Math.max(3, Math.floor(terminalRows) - 12)
      : entries.length;
    const listStart = Math.max(0, clampedIndex - listLimit + 1);
    const visibleEntries = entries.slice(listStart, listStart + listLimit);
    const summaryWidth = Math.max(24, terminalColumns - 32);
    const countLabel = entries.length === 1
      ? '1 idea awaiting review'
      : `${entries.length} ideas awaiting review`;

    return (
      <Box flexDirection="column" marginTop={1} marginBottom={1} width={terminalColumns}>
        <Box gap={1}>
          <Text bold color={colors.accent}>
            ✦ Dream Review
          </Text>
          <Text color={colors.muted}>({countLabel})</Text>
        </Box>

        {isInteractive ? (
          <Text color={colors.muted}>
            [↑/↓] select · [a] act · [k] keep · [d] dismiss · [Esc] close
          </Text>
        ) : null}

        {entries.length === 0 ? (
          <Box marginTop={1}>
            <Text color={colors.muted}>All dream insights reviewed. Press Esc to close.</Text>
          </Box>
        ) : (
          <>
            <Box flexDirection="column" marginTop={1}>
              {visibleEntries.map((entry, offset) => {
                const index = listStart + offset;
                const isSelected = isInteractive && index === clampedIndex;
                const anchorsText = entry.anchors.length > 0
                  ? `@ ${formatAnchorsSummary(entry.anchors)}`
                  : '';
                const shortSha = entry.commitSha ? formatShortSha(entry.commitSha) : '';

                return (
                  <Box key={entry.id} flexDirection="column">
                    <Box gap={1}>
                      {isInteractive ? (
                        <Text color={isSelected ? colors.accent : colors.muted}>
                          {isSelected ? '›' : ' '}
                        </Text>
                      ) : null}
                      <ConfidenceBadge confidence={entry.confidence} />
                      <Text color={isSelected ? colors.accent : undefined} bold={isSelected}>
                        {truncateSingleLine(entry.content, summaryWidth)}
                      </Text>
                    </Box>
                    {anchorsText || shortSha ? (
                      <Box gap={1} marginLeft={isInteractive ? 2 : 0}>
                        {anchorsText ? <Text color={colors.muted}>{anchorsText}</Text> : null}
                        {shortSha ? <Text color={colors.muted}>({shortSha})</Text> : null}
                      </Box>
                    ) : null}
                  </Box>
                );
              })}

              {entries.length > listLimit ? (
                <Text color={colors.muted}>
                  Showing {listStart + 1}–{Math.min(listStart + listLimit, entries.length)} of{' '}
                  {entries.length}
                </Text>
              ) : null}
            </Box>

            {selectedEntry ? (
              <Box flexDirection="column" marginTop={1}>
                <Box gap={1}>
                  <Text bold color={colors.mdHeading}>
                    Selected Insight
                  </Text>
                  <ConfidenceBadge confidence={selectedEntry.confidence} />
                  {selectedEntry.commitSha ? (
                    <Text color={colors.muted}>
                      commit {formatShortSha(selectedEntry.commitSha)}
                    </Text>
                  ) : null}
                </Box>
                <Text>{clean(selectedEntry.content)}</Text>
                {selectedEntry.anchors.length > 0 ? (
                  <Text color={colors.muted}>
                    @ {formatAnchorsSummary(selectedEntry.anchors)}
                  </Text>
                ) : null}
                <Text color={colors.muted}>
                  ID: {clean(selectedEntry.id)}
                  {selectedEntry.tags.length > 0
                    ? ` · [${selectedEntry.tags.map(clean).join(', ')}]`
                    : ''}
                </Text>
              </Box>
            ) : null}
          </>
        )}
      </Box>
    );
  },
);
DreamReviewPanel.displayName = 'DreamReviewPanel';
