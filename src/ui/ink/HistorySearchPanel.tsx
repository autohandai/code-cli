/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { memo, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { isEscapeInput } from './components/Modal.js';
import { parseCursorPositionReport, parseSgrMouseInput } from './mouseInput.js';
import { useTheme } from '../theme/ThemeContext.js';

export interface HistorySearchPanelProps {
  entries: readonly string[];
  initialQuery?: string;
  interactive?: boolean;
  terminalColumns?: number;
  terminalRows?: number;
  onSelect: (text: string) => void;
  onClose: () => void;
  onCtrlC?: () => void;
}

const WORD_BOUNDARY_RE = /[\s/_.-]/;

/**
 * Scores a history entry against a search query.
 * - Returns `0` for an empty query.
 * - Returns a score in `[500, 1700]` for case-insensitive substring matches.
 * - Returns a score in `[1, 499]` for case-insensitive subsequence matches.
 * - Returns `-1` when there is no match.
 */
export function fuzzyScoreHistoryEntry(query: string, text: string): number {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return 0;
  }

  const normalizedText = text.toLowerCase();
  const substringIndex = normalizedText.indexOf(normalizedQuery);
  if (substringIndex !== -1) {
    const exactBonus = normalizedText === normalizedQuery ? 500 : 0;
    const prefixBonus = substringIndex === 0 ? 200 : 0;
    const boundaryBonus =
      substringIndex > 0 && WORD_BOUNDARY_RE.test(normalizedText[substringIndex - 1]!)
        ? 100
        : 0;
    const lengthPenalty = Math.min(200, normalizedText.length - normalizedQuery.length) * 0.1;
    return Math.max(500, 1000 + exactBonus + prefixBonus + boundaryBonus - substringIndex * 2 - lengthPenalty);
  }

  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  let firstMatch = -1;
  let lastMatch = -1;

  for (let ti = 0; ti < normalizedText.length && qi < normalizedQuery.length; ti += 1) {
    if (normalizedText[ti] === normalizedQuery[qi]) {
      if (firstMatch === -1) {
        firstMatch = ti;
      }
      if (lastMatch === ti - 1) {
        consecutive += 1;
        bonus += consecutive * 10;
      } else {
        consecutive = 0;
      }
      if (ti === 0 || WORD_BOUNDARY_RE.test(normalizedText[ti - 1]!)) {
        bonus += 15;
      }
      lastMatch = ti;
      qi += 1;
    }
  }

  if (qi < normalizedQuery.length) {
    return -1;
  }

  const spanPenalty = lastMatch - firstMatch + 1 - normalizedQuery.length;
  return Math.min(499, Math.max(1, 100 + bonus - spanPenalty - firstMatch * 0.5));
}

/**
 * Filters and ranks history entries (assumed chronological: oldest first, newest last).
 * Returns deduplicated entries ordered by fuzzy match score (descending) with recency as tie-breaker,
 * or most-recent-first when `query` is empty.
 */
export function filterHistoryEntries(entries: readonly string[], query: string): string[] {
  const seen = new Set<string>();
  const scored: Array<{ text: string; score: number; recencyRank: number }> = [];
  let recencyRank = 0;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (!entry.trim() || seen.has(entry)) {
      continue;
    }
    seen.add(entry);
    const score = fuzzyScoreHistoryEntry(query, entry);
    if (score >= 0) {
      scored.push({ text: entry, score, recencyRank });
      recencyRank += 1;
    }
  }

  if (query.trim().length > 0) {
    scored.sort((a, b) => b.score - a.score || a.recencyRank - b.recencyRank);
  }

  return scored.map((item) => item.text);
}

interface DecodedKittyKey {
  char: string;
  ctrl: boolean;
}

function decodeKittyCsiU(raw: string): DecodedKittyKey | null {
  const match = raw.match(/^(?:\x1b)?\[(\d+)(?:;(\d+))?u$/);
  if (!match) return null;
  const code = Number(match[1]);
  const modifiers = match[2] ? Number(match[2]) : 1;
  if (!Number.isFinite(code) || code <= 0) return null;
  const modBits = Math.max(0, modifiers - 1);
  const ctrl = (modBits & 4) !== 0;

  if (code === 27) return { char: '\x1b', ctrl: false };
  if (code === 13) return { char: '\r', ctrl: false };
  if (code === 127 || code === 8) return { char: '\x7f', ctrl: false };
  if (code >= 32 && code <= 126) {
    if (ctrl || modifiers === 1 || modifiers === 2) {
      return { char: String.fromCharCode(code), ctrl };
    }
  }
  return null;
}

function normalizeHistoryKey(input: string, key: Key): {
  isEsc: boolean;
  isUp: boolean;
  isDown: boolean;
  isCtrlR: boolean;
  isEnter: boolean;
  isBackspace: boolean;
  isCtrlC: boolean;
  printable: string;
} {
  const kitty = decodeKittyCsiU(input);
  const effective = kitty ? kitty.char : input;
  const hasCtrl = key.ctrl || (kitty?.ctrl ?? false);

  const isCtrlC = (hasCtrl && effective.toLowerCase() === 'c') || effective === '\x03';
  const isCtrlR = (hasCtrl && effective.toLowerCase() === 'r') || effective === '\x12';
  const isEsc = isEscapeInput(input, key) || kitty?.char === '\x1b';
  const isUp = key.upArrow || input === '\x1b[A' || input === '\x1bOA';
  const isDown = key.downArrow || input === '\x1b[B' || input === '\x1bOB';
  const isEnter = key.return || effective === '\r' || effective === '\n';
  const isBackspace = key.backspace || key.delete || effective === '\x7f' || effective === '\x08';
  const printable =
    !hasCtrl && !key.meta && !isEsc && !isEnter && !isBackspace && !isUp && !isDown && !isCtrlR && !isCtrlC
      ? effective.replace(/[\x00-\x1f\x7f]/g, '')
      : '';

  return { isEsc, isUp, isDown, isCtrlR, isEnter, isBackspace, isCtrlC, printable };
}

function formatEntryPreview(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export const HistorySearchPanel = memo(({
  entries,
  initialQuery = '',
  interactive = true,
  terminalColumns = 80,
  terminalRows = 24,
  onSelect,
  onClose,
  onCtrlC,
}: HistorySearchPanelProps) => {
  const { colors } = useTheme();
  const [query, setQuery] = useState(initialQuery);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const matches = useMemo(() => filterHistoryEntries(entries, query), [entries, query]);
  const clampedIndex = matches.length === 0 ? 0 : Math.min(selectedIndex, matches.length - 1);

  const stateRef = useRef({
    matches,
    clampedIndex,
    onSelect,
    onClose,
    onCtrlC,
  });
  stateRef.current = {
    matches,
    clampedIndex,
    onSelect,
    onClose,
    onCtrlC,
  };

  const cardWidth = Math.max(40, Math.min(terminalColumns - 2, 92));
  const innerWidth = Math.max(34, cardWidth - 4);
  const maxVisible = Math.max(3, Math.min(10, terminalRows - 8));

  const windowStart =
    matches.length <= maxVisible
      ? 0
      : Math.max(0, Math.min(clampedIndex - Math.floor(maxVisible / 2), matches.length - maxVisible));
  const visibleMatches = matches.slice(windowStart, windowStart + maxVisible);

  useInput((input, key) => {
    if (parseSgrMouseInput(input) || parseCursorPositionReport(input)) {
      return;
    }

    const cur = stateRef.current;
    const norm = normalizeHistoryKey(input, key);

    if (norm.isCtrlC) {
      cur.onCtrlC?.();
      return;
    }

    if (norm.isEsc) {
      cur.onClose();
      return;
    }

    if (norm.isCtrlR || norm.isDown) {
      if (cur.matches.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % cur.matches.length);
      }
      return;
    }

    if (norm.isUp) {
      if (cur.matches.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + cur.matches.length) % cur.matches.length);
      }
      return;
    }

    if (norm.isEnter) {
      const selected = cur.matches[cur.clampedIndex];
      if (selected !== undefined) {
        cur.onSelect(selected);
      }
      return;
    }

    if (norm.isBackspace) {
      setQuery((prev) => prev.slice(0, -1));
      setSelectedIndex(0);
      return;
    }

    if (norm.printable) {
      setQuery((prev) => prev + norm.printable);
      setSelectedIndex(0);
    }
  }, { isActive: interactive });

  const counterText =
    matches.length === 0
      ? '0 matches'
      : `${clampedIndex + 1}/${matches.length}`;

  return (
    <Box
      flexDirection="column"
      width={cardWidth}
      borderStyle="round"
      borderColor={colors.accent}
      paddingX={1}
    >
      <Box justifyContent="space-between" width={innerWidth}>
        <Text bold color={colors.accent}>✦ History Search</Text>
        <Text color={colors.muted}>{counterText}</Text>
      </Box>

      <Box marginBottom={1}>
        <Text color={colors.accent} bold>{'› '}</Text>
        <Text color={colors.text}>{query}</Text>
        <Text color={colors.accent}>█</Text>
      </Box>

      {matches.length === 0 ? (
        <Box>
          <Text color={colors.muted}>No matching history entries</Text>
        </Box>
      ) : (
        <Box flexDirection="column">
          {visibleMatches.map((entry, offset) => {
            const actualIndex = windowStart + offset;
            const isSelected = actualIndex === clampedIndex;
            const preview = formatEntryPreview(entry, Math.max(16, innerWidth - 2));
            return (
              <Box key={`${actualIndex}-${entry}`} width={innerWidth}>
                <Text
                  color={isSelected ? colors.accent : colors.text}
                  bold={isSelected}
                  wrap="truncate"
                >
                  {`${isSelected ? '›' : ' '} ${preview}`}
                </Text>
              </Box>
            );
          })}
        </Box>
      )}

      <Box marginTop={1}>
        <Text color={colors.muted} wrap="truncate">
          [↑/↓] navigate · [Ctrl+R] next · [Enter] select · [Esc] close
        </Text>
      </Box>
    </Box>
  );
});

HistorySearchPanel.displayName = 'HistorySearchPanel';
