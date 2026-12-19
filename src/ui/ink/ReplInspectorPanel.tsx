/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
import { isEscapeInput } from './components/Modal.js';
import { parseCursorPositionReport, parseSgrMouseInput } from './mouseInput.js';
import { useTheme } from '../theme/ThemeContext.js';
import type { ColorToken } from '../theme/types.js';

export interface ReplInspectorExtensionSummary {
  id: string;
  version: string;
  scope: string;
  trusted: boolean;
  commands: string[];
  views: string[];
  keybindings: number;
  hooks: number;
  providers: string[];
  selectionActions: number;
  mentionProviders: number;
  inputTransforms: number;
}

export interface ReplInspectorSnapshot {
  renderer: 'full-screen-ink' | 'ink' | 'plain';
  terminalColumns: number;
  terminalRows: number;
  mouseEnabled: boolean;
  osc8Links: boolean;
  keybindingProfile: string;
  keybindings: Array<{ left: string; right: string }>;
  triggers: Array<{ prefix: string; label: string; source: 'builtin' | string }>;
  extensions: Array<ReplInspectorExtensionSummary>;
  diagnostics: Array<{ extensionId?: string; message: string }>;
}

export type ReplInspectorTab = 'overview' | 'keybindings' | 'extensions' | 'triggers';

export interface ReplInspectorPanelProps {
  snapshot: ReplInspectorSnapshot;
  interactive?: boolean;
  initialTab?: ReplInspectorTab;
  onClose?: () => void;
  onCtrlC?: () => void;
  terminalRows?: number;
  terminalColumns?: number;
}

export type ReplInspectorKeyAction =
  | { type: 'ctrl-c' }
  | { type: 'close' }
  | { type: 'scroll'; delta: -1 | 1 }
  | { type: 'next-tab' }
  | { type: 'prev-tab' }
  | { type: 'select-tab'; tab: ReplInspectorTab }
  | null;

const TABS: readonly ReplInspectorTab[] = ['overview', 'keybindings', 'extensions', 'triggers'];

const TAB_LABELS: Record<ReplInspectorTab, string> = {
  overview: '[1] Overview',
  keybindings: '[2] Keybindings',
  extensions: '[3] Extensions',
  triggers: '[4] Triggers',
};

// eslint-disable-next-line no-control-regex
const KITTY_CSI_U_RE = /^\x1b\[(\d+)(?:;(\d+)(?::(\d+))?)?u$/;
// eslint-disable-next-line no-control-regex
const CSI_ARROW_RE = /^\x1b\[(?:1;(\d+)(?::(\d+))?)?([AB])$/;

const clean = (value: string): string =>
  sanitizeAnnouncementText(value, { maxCharacters: 4096, preserveParagraphs: false });

const clamp = (value: number, max: number): number => Math.max(0, Math.min(max, value));

/**
 * Normalizes keyboard input across standard terminals, Kitty CSI-u, and SS3 arrows,
 * while ignoring SGR mouse sequences, cursor position reports, and Kitty key-release events.
 */
export function normalizeReplInspectorAction(input: string, key: Key): ReplInspectorKeyAction {
  if (parseSgrMouseInput(input) || parseCursorPositionReport(input)) {
    return null;
  }

  const csiU = KITTY_CSI_U_RE.exec(input);
  if (csiU) {
    const eventType = csiU[3] ? Number(csiU[3]) : 1;
    if (eventType === 3) return null;
    const codePoint = Number(csiU[1]);
    const modifiers = csiU[2] ? Number(csiU[2]) : 1;
    const hasShift = ((modifiers - 1) & 1) !== 0;
    const hasAlt = ((modifiers - 1) & 2) !== 0;
    const hasCtrl = ((modifiers - 1) & 4) !== 0;

    if (hasCtrl && (codePoint === 99 || codePoint === 67)) return { type: 'ctrl-c' };
    if (codePoint === 27) return { type: 'close' };
    if (codePoint === 9 && !hasCtrl && !hasAlt) {
      return { type: hasShift ? 'prev-tab' : 'next-tab' };
    }
    if (!hasCtrl && !hasAlt) {
      const ch = String.fromCodePoint(codePoint).toLowerCase();
      if (ch === 'q') return { type: 'close' };
      const tabByDigit = TABS[Number(ch) - 1];
      if (tabByDigit) return { type: 'select-tab', tab: tabByDigit };
    }
    return null;
  }

  const csiArrow = CSI_ARROW_RE.exec(input);
  if (csiArrow) {
    const eventType = csiArrow[2] ? Number(csiArrow[2]) : 1;
    if (eventType === 3) return null;
    return { type: 'scroll', delta: csiArrow[3] === 'A' ? -1 : 1 };
  }

  const lower = input.toLowerCase();
  if ((key.ctrl && lower === 'c') || input === '\x03') return { type: 'ctrl-c' };
  if (isEscapeInput(input, key)) return { type: 'close' };
  if (key.upArrow || input === '\x1b[A' || input === '\x1bOA') return { type: 'scroll', delta: -1 };
  if (key.downArrow || input === '\x1b[B' || input === '\x1bOB') return { type: 'scroll', delta: 1 };
  if (key.tab || input === '\t') return { type: key.shift ? 'prev-tab' : 'next-tab' };
  if (key.ctrl || key.meta) return null;
  if (lower === 'q') return { type: 'close' };

  if (input.length === 1) {
    const tabByKey = TABS[Number(input) - 1];
    if (tabByKey) return { type: 'select-tab', tab: tabByKey };
  }

  return null;
}

interface InspectorRow {
  key: string;
  render: () => React.ReactNode;
}

const Hairline = memo(({ width }: { width: number }) => {
  const { colors } = useTheme();
  return <Text color={colors.muted} dimColor>{'─'.repeat(Math.max(10, width))}</Text>;
});
Hairline.displayName = 'Hairline';

function formatExtensionContributions(ext: ReplInspectorExtensionSummary): string {
  const parts: string[] = [];
  if (ext.commands.length > 0) parts.push(`commands: ${ext.commands.map(clean).join(', ')}`);
  if (ext.views.length > 0) parts.push(`views: ${ext.views.map(clean).join(', ')}`);
  if (ext.providers.length > 0) parts.push(`providers: ${ext.providers.map(clean).join(', ')}`);
  if (ext.keybindings > 0) parts.push(`keybindings: ${ext.keybindings}`);
  if (ext.hooks > 0) parts.push(`hooks: ${ext.hooks}`);
  if (ext.selectionActions > 0) parts.push(`selectionActions: ${ext.selectionActions}`);
  if (ext.mentionProviders > 0) parts.push(`mentionProviders: ${ext.mentionProviders}`);
  if (ext.inputTransforms > 0) parts.push(`inputTransforms: ${ext.inputTransforms}`);
  return parts.length > 0 ? parts.join(' · ') : 'No active contributions';
}

export const ReplInspectorPanel = memo(({
  snapshot,
  interactive,
  initialTab = 'overview',
  onClose,
  onCtrlC,
  terminalRows = 24,
  terminalColumns = 80,
}: ReplInspectorPanelProps) => {
  const { colors, theme } = useTheme();
  const isInteractive = interactive ?? Boolean(onClose || onCtrlC);
  const safeColumns = Math.max(40, Math.floor(terminalColumns));
  const safeRows = Math.max(10, Math.floor(terminalRows));

  const [tab, setTab] = useState<ReplInspectorTab>(initialTab);
  const [scrollOffset, setScrollOffset] = useState(0);

  useEffect(() => {
    setTab(initialTab);
    setScrollOffset(0);
  }, [initialTab]);

  const rows = useMemo((): InspectorRow[] => {
    if (tab === 'overview') {
      const labelWidth = 20;
      const kv = (id: string, label: string, value: string, tone?: ColorToken): InspectorRow => ({
        key: id,
        render: () => (
          <Box>
            <Box width={labelWidth} flexShrink={0}>
              <Text color={colors.muted}>{label}</Text>
            </Box>
            <Text>{tone ? theme.fg(tone, value) : value}</Text>
          </Box>
        ),
      });

      const list: InspectorRow[] = [
        kv('renderer', 'Renderer', clean(snapshot.renderer), 'accent'),
        kv('terminal', 'Terminal', `${snapshot.terminalColumns} × ${snapshot.terminalRows}`),
        kv('mouse', 'Mouse Tracking', snapshot.mouseEnabled ? 'enabled' : 'disabled', snapshot.mouseEnabled ? 'success' : 'muted'),
        kv('osc8', 'OSC 8 Links', snapshot.osc8Links ? 'enabled' : 'disabled', snapshot.osc8Links ? 'success' : 'muted'),
        kv('profile', 'Keybinding Profile', clean(snapshot.keybindingProfile)),
        kv(
          'counts',
          'Loaded',
          `${snapshot.keybindings.length} keybindings · ${snapshot.extensions.length} extensions · ${snapshot.triggers.length} triggers`,
        ),
      ];

      list.push({
        key: 'diag-header',
        render: () => (
          <Box marginTop={1}>
            <Text bold color={snapshot.diagnostics.length > 0 ? colors.warning : colors.muted}>
              Diagnostics ({snapshot.diagnostics.length})
            </Text>
          </Box>
        ),
      });

      if (snapshot.diagnostics.length === 0) {
        list.push({
          key: 'diag-empty',
          render: () => <Text color={colors.muted}>No diagnostics reported.</Text>,
        });
      } else {
        snapshot.diagnostics.forEach((diag, idx) => {
          list.push({
            key: `diag-${idx}`,
            render: () => (
              <Box gap={1}>
                <Text color={colors.warning}>!</Text>
                {diag.extensionId ? <Text color={colors.accent}>[{clean(diag.extensionId)}]</Text> : null}
                <Text wrap="truncate">{clean(diag.message)}</Text>
              </Box>
            ),
          });
        });
      }

      return list;
    }

    if (tab === 'keybindings') {
      if (snapshot.keybindings.length === 0) {
        return [{
          key: 'kb-empty',
          render: () => <Text color={colors.muted}>No keybindings registered.</Text>,
        }];
      }

      const leftWidth = Math.min(
        26,
        Math.max(12, ...snapshot.keybindings.map((kb) => clean(kb.left).length + 2)),
      );

      return snapshot.keybindings.map((kb, idx) => ({
        key: `kb-${idx}`,
        render: () => (
          <Box>
            <Box width={leftWidth} flexShrink={0}>
              <Text color={colors.accent} bold>{clean(kb.left)}</Text>
            </Box>
            <Text wrap="truncate">{clean(kb.right)}</Text>
          </Box>
        ),
      }));
    }

    if (tab === 'extensions') {
      if (snapshot.extensions.length === 0) {
        return [{
          key: 'ext-empty',
          render: () => <Text color={colors.muted}>No extensions loaded.</Text>,
        }];
      }

      const list: InspectorRow[] = [];
      snapshot.extensions.forEach((ext, idx) => {
        const contributions = formatExtensionContributions(ext);
        list.push({
          key: `ext-head-${idx}-${ext.id}`,
          render: () => (
            <Box gap={1}>
              <Text bold>{clean(ext.id)}</Text>
              <Text color={colors.muted}>v{clean(ext.version)}</Text>
              <Text color={colors.muted}>[{clean(ext.scope)}]</Text>
              <Text color={ext.trusted ? colors.success : colors.warning}>
                {ext.trusted ? 'trusted' : 'untrusted'}
              </Text>
            </Box>
          ),
        });
        list.push({
          key: `ext-meta-${idx}-${ext.id}`,
          render: () => (
            <Text color={colors.muted} wrap="truncate">  {contributions}</Text>
          ),
        });
      });
      return list;
    }

    if (snapshot.triggers.length === 0) {
      return [{
        key: 'trig-empty',
        render: () => <Text color={colors.muted}>No input triggers registered.</Text>,
      }];
    }

    const prefixWidth = Math.min(
      14,
      Math.max(6, ...snapshot.triggers.map((t) => clean(t.prefix).length + 2)),
    );

    return snapshot.triggers.map((trigger, idx) => ({
      key: `trig-${idx}`,
      render: () => (
        <Box>
          <Box width={prefixWidth} flexShrink={0}>
            <Text color={colors.accent} bold>{clean(trigger.prefix)}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate">{clean(trigger.label)}</Text>
          </Box>
          <Text color={trigger.source === 'builtin' ? colors.muted : colors.success}>
            {' '}[{clean(trigger.source)}]
          </Text>
        </Box>
      ),
    }));
  }, [colors, snapshot, tab, theme]);

  const availableRows = Math.max(3, safeRows - 6);
  const maxOffset = Math.max(0, rows.length - availableRows);
  const clampedOffset = Math.min(scrollOffset, maxOffset);
  const visibleRows = useMemo(
    () => (isInteractive ? rows.slice(clampedOffset, clampedOffset + availableRows) : rows),
    [availableRows, clampedOffset, isInteractive, rows],
  );

  const handleInput = useRef<(input: string, key: Key) => void>(() => {});
  handleInput.current = (input, key) => {
    const action = normalizeReplInspectorAction(input, key);
    if (!action) return;
    if (action.type === 'ctrl-c') {
      onCtrlC?.();
      return;
    }
    if (action.type === 'close') {
      onClose?.();
      return;
    }
    if (action.type === 'next-tab') {
      setTab((current) => TABS[(TABS.indexOf(current) + 1) % TABS.length] ?? 'overview');
      setScrollOffset(0);
      return;
    }
    if (action.type === 'prev-tab') {
      setTab((current) => TABS[(TABS.indexOf(current) - 1 + TABS.length) % TABS.length] ?? 'overview');
      setScrollOffset(0);
      return;
    }
    if (action.type === 'select-tab') {
      setTab(action.tab);
      setScrollOffset(0);
      return;
    }
    if (action.type === 'scroll') {
      setScrollOffset((offset) => clamp(offset + action.delta, maxOffset));
    }
  };

  useInput(useCallback((input, key) => handleInput.current(input, key), []), { isActive: isInteractive });

  const scrollSummary = isInteractive && rows.length > availableRows
    ? ` · ${clampedOffset + 1}-${Math.min(clampedOffset + availableRows, rows.length)}/${rows.length}`
    : '';

  return (
    <Box flexDirection="column" width={safeColumns}>
      <Box justifyContent="space-between" width={safeColumns}>
        <Box gap={1}>
          <Text bold color={colors.accent}>REPL Inspector</Text>
          <Text color={colors.muted}>·</Text>
          <Text color={colors.muted}>{clean(snapshot.renderer)}</Text>
          <Text color={colors.muted}>·</Text>
          <Text color={colors.muted}>{snapshot.terminalColumns}×{snapshot.terminalRows}</Text>
        </Box>
        <Text color={colors.muted}>Profile: {clean(snapshot.keybindingProfile)}</Text>
      </Box>

      <Box gap={2}>
        {TABS.map((id) => (
          <Text key={id} color={tab === id ? colors.accent : colors.muted} bold={tab === id}>
            {TAB_LABELS[id]}
          </Text>
        ))}
      </Box>

      <Hairline width={safeColumns} />

      <Box flexDirection="column">
        {visibleRows.map((row) => (
          <React.Fragment key={row.key}>{row.render()}</React.Fragment>
        ))}
      </Box>

      <Hairline width={safeColumns} />

      {isInteractive ? (
        <Text color={colors.muted}>
          ↑/↓ scroll · Tab/1-4 tabs · Esc/q close{scrollSummary}
        </Text>
      ) : null}
    </Box>
  );
});
ReplInspectorPanel.displayName = 'ReplInspectorPanel';
