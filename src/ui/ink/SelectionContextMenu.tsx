/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
import { isEscapeInput } from './components/Modal.js';
import { parseCursorPositionReport, parseSgrMouseInput } from './mouseInput.js';
import { useTheme } from '../theme/ThemeContext.js';

export type SelectionContextAction =
  | { type: 'open-lane'; text: string; question?: string }
  | { type: 'quote'; text: string }
  | { type: 'spawn-swarm'; text: string }
  | { type: 'parallel-session'; text: string }
  | { type: 'save-memory'; text: string }
  | { type: 'copy'; text: string };

export interface SelectionContextMenuProps {
  selectedText: string;
  interactive?: boolean;
  terminalColumns?: number;
  onAction: (action: SelectionContextAction) => void;
  onClose: () => void;
  onCtrlC?: () => void;
}

interface MenuItem {
  id: SelectionContextAction['type'];
  shortcut: string;
  label: string;
  hint: string;
}

const MENU_ITEMS: readonly MenuItem[] = [
  { id: 'open-lane', shortcut: 'l', label: 'Open new Lane to discuss...', hint: 'Ask a focused question in a dedicated lane' },
  { id: 'quote', shortcut: 'q', label: 'Quote into composer', hint: 'Insert excerpt into main prompt' },
  { id: 'spawn-swarm', shortcut: 's', label: 'Spawn Swarm worker', hint: 'Delegate excerpt to a background worker' },
  { id: 'parallel-session', shortcut: 'p', label: 'Open parallel session', hint: 'Launch a new Autohand terminal tab' },
  { id: 'save-memory', shortcut: 'm', label: 'Save to Memory', hint: 'Store excerpt in project memory' },
  { id: 'copy', shortcut: 'c', label: 'Copy to clipboard', hint: 'Re-copy selected text' },
];

const SHORTCUT_TO_ACTION: Record<string, SelectionContextAction['type']> = {
  l: 'open-lane',
  q: 'quote',
  s: 'spawn-swarm',
  p: 'parallel-session',
  m: 'save-memory',
  c: 'copy',
};

function decodeKittyCsiU(raw: string): string | null {
  const match = raw.match(/^(?:\x1b)?\[(\d+)(?:;(\d+))?u$/);
  if (!match) return null;
  const code = Number(match[1]);
  const modifiers = match[2] ? Number(match[2]) : 1;
  if (!Number.isFinite(code) || code <= 0) return null;
  if (code === 27) return '\x1b';
  if (code === 13) return '\r';
  if (code === 127 || code === 8) return '\x7f';
  if (code >= 32 && code <= 126 && (modifiers === 1 || modifiers === 2)) {
    return String.fromCharCode(code);
  }
  return null;
}

function normalizeKey(input: string, key: Key): {
  isEsc: boolean;
  isUp: boolean;
  isDown: boolean;
  isEnter: boolean;
  isBackspace: boolean;
  isCtrlC: boolean;
  shortcut: string;
  printable: string;
} {
  const kitty = decodeKittyCsiU(input);
  const effective = kitty ?? input;
  const isCtrlC = (key.ctrl && effective.toLowerCase() === 'c') || effective === '\x03';
  const isEsc = isEscapeInput(input, key) || kitty === '\x1b';
  const isUp = key.upArrow || input === '\x1b[A' || input === '\x1bOA';
  const isDown = key.downArrow || input === '\x1b[B' || input === '\x1bOB';
  const isEnter = key.return || effective === '\r' || effective === '\n';
  const isBackspace = key.backspace || key.delete || effective === '\x7f' || effective === '\x08';
  const trimmed = effective.length === 1 && !key.ctrl && !key.meta ? effective : '';
  const shortcut = trimmed.toLowerCase();
  const printable =
    !key.ctrl && !key.meta && !isEsc && !isEnter && !isBackspace && !isUp && !isDown
      ? effective.replace(/[\x00-\x1f\x7f]/g, '')
      : '';
  return { isEsc, isUp, isDown, isEnter, isBackspace, isCtrlC, shortcut, printable };
}

function formatSnippetPreview(text: string, maxChars: number): string {
  const cleaned = sanitizeAnnouncementText(text, { maxCharacters: 400, preserveParagraphs: false })
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '(empty selection)';
  if (cleaned.length <= maxChars) return `"${cleaned}"`;
  return `"${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…"`;
}

export const SelectionContextMenu = memo(({
  selectedText,
  interactive = true,
  terminalColumns = 80,
  onAction,
  onClose,
  onCtrlC,
}: SelectionContextMenuProps) => {
  const { colors } = useTheme();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mode, setMode] = useState<'menu' | 'lane-prompt'>('menu');
  const [question, setQuestion] = useState('');

  const stateRef = useRef({ selectedIndex, mode, question, selectedText, onAction, onClose, onCtrlC });
  stateRef.current = { selectedIndex, mode, question, selectedText, onAction, onClose, onCtrlC };

  const stats = useMemo(() => {
    const lineCount = selectedText.split(/\r?\n/).length;
    const charCount = selectedText.length;
    return `${lineCount} ${lineCount === 1 ? 'line' : 'lines'} · ${charCount} chars`;
  }, [selectedText]);

  const cardWidth = Math.max(40, Math.min(terminalColumns - 2, 92));
  const innerWidth = Math.max(34, cardWidth - 4);
  const preview = useMemo(
    () => formatSnippetPreview(selectedText, Math.max(20, innerWidth - 2)),
    [selectedText, innerWidth],
  );

  useInput((input, key) => {
    if (parseSgrMouseInput(input) || parseCursorPositionReport(input)) {
      return;
    }
    const cur = stateRef.current;
    const norm = normalizeKey(input, key);

    if (norm.isCtrlC) {
      cur.onCtrlC?.();
      return;
    }

    if (cur.mode === 'lane-prompt') {
      if (norm.isEsc) {
        setMode('menu');
        return;
      }
      if (norm.isEnter) {
        const trimmed = cur.question.trim();
        cur.onAction({
          type: 'open-lane',
          text: cur.selectedText,
          question: trimmed || undefined,
        });
        return;
      }
      if (norm.isBackspace) {
        setQuestion(prev => prev.slice(0, -1));
        return;
      }
      if (norm.printable) {
        setQuestion(prev => prev + norm.printable);
      }
      return;
    }

    if (norm.isEsc) {
      cur.onClose();
      return;
    }

    if (norm.isUp || norm.shortcut === 'k') {
      setSelectedIndex(prev => (prev - 1 + MENU_ITEMS.length) % MENU_ITEMS.length);
      return;
    }

    if (norm.isDown || norm.shortcut === 'j') {
      setSelectedIndex(prev => (prev + 1) % MENU_ITEMS.length);
      return;
    }

    const triggerAction = (actionType: SelectionContextAction['type']) => {
      if (actionType === 'open-lane') {
        setQuestion('');
        setMode('lane-prompt');
        return;
      }
      cur.onAction({ type: actionType, text: cur.selectedText });
    };

    if (norm.isEnter) {
      const item = MENU_ITEMS[cur.selectedIndex];
      if (item) triggerAction(item.id);
      return;
    }

    const mapped = SHORTCUT_TO_ACTION[norm.shortcut];
    if (mapped) {
      triggerAction(mapped);
    }
  }, { isActive: interactive });

  return (
    <Box
      flexDirection="column"
      width={cardWidth}
      borderStyle="round"
      borderColor={colors.accent}
      paddingX={1}
    >
      <Box justifyContent="space-between" width={innerWidth}>
        <Text bold color={colors.accent}>
          {mode === 'lane-prompt' ? '✦ Open Lane on Selection' : '✦ Selection Actions'}
        </Text>
        <Text color={colors.muted}>{stats}</Text>
      </Box>

      <Box marginBottom={1}>
        <Text color={colors.muted} wrap="truncate">{preview}</Text>
      </Box>

      {mode === 'lane-prompt' ? (
        <Box flexDirection="column">
          <Text color={colors.text}>Question about selection (Enter for general discussion):</Text>
          <Box marginTop={1} marginBottom={1}>
            <Text color={colors.accent} bold>{'› '}</Text>
            <Text color={colors.text}>{question}</Text>
            <Text color={colors.accent}>█</Text>
          </Box>
          <Text color={colors.muted} wrap="truncate">[Enter] open lane · [Esc] back</Text>
        </Box>
      ) : (
        <Box flexDirection="column">
          {MENU_ITEMS.map((item, idx) => {
            const isSelected = idx === selectedIndex;
            return (
              <Box key={item.id} justifyContent="space-between" width={innerWidth}>
                <Text color={isSelected ? colors.accent : colors.text} bold={isSelected} wrap="truncate">
                  {`${isSelected ? '›' : ' '} [${item.shortcut}] ${item.label}`}
                </Text>
                {innerWidth >= 62 && (
                  <Text color={colors.muted} wrap="truncate">{item.hint}</Text>
                )}
              </Box>
            );
          })}
          <Box marginTop={1}>
            <Text color={colors.muted} wrap="truncate">
              [↑/↓] select · [Enter] run · [l/q/s/p/m/c] shortcut · [Esc] close
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  );
});

SelectionContextMenu.displayName = 'SelectionContextMenu';
