/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, usePaste, type Key } from 'ink';
import type {
  SwarmBoardPost,
  SwarmMemberSnapshot,
  SwarmMemberState,
  SwarmPlan,
  SwarmSnapshot,
  SwarmWorkerEvent,
  SwarmWorkerEventKind,
} from '../../core/swarm/types.js';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
import { isEscapeInput } from './components/Modal.js';
import { parseCursorPositionReport, parseSgrMouseInput } from './mouseInput.js';
import { useTheme } from '../theme/ThemeContext.js';
import type { ColorToken } from '../theme/types.js';
import { InputLine } from './InputLine.js';
import { TextBuffer } from '../textBuffer.js';
import { handleTextBufferKey } from '../textBufferKeyHandler.js';

export type SwarmPanelMode = 'list' | 'details' | 'message' | 'confirm-kill' | 'confirm-shutdown';
export type SwarmPanelTab = 'roster' | 'board' | 'plan';

export interface SwarmPanelProps {
  snapshot: SwarmSnapshot;
  interactive?: boolean;
  initialTab?: SwarmPanelTab;
  onClose?: () => void;
  onCommand?: (command: string) => void;
  onCtrlC?: () => void;
  terminalRows?: number;
  terminalColumns?: number;
}

const MENTION_SPLIT = /(@[a-z0-9][a-z0-9_-]{0,23}\b)/gi;
const MENTION_EXACT = /^@[a-z0-9][a-z0-9_-]{0,23}$/i;
const TABS: readonly SwarmPanelTab[] = ['roster', 'board', 'plan'];
const MAX_LIVE_EVENTS = 6;

const STATE_ICONS: Record<SwarmMemberState, readonly [string, ColorToken]> = {
  working: ['●', 'warning'],
  waiting: ['○', 'success'],
  stopped: ['◐', 'muted'],
  killed: ['✗', 'error'],
};

const EVENT_ICONS: Record<SwarmWorkerEventKind, readonly [string, ColorToken]> = {
  tool: ['⚙', 'accent'],
  edit: ['✎', 'success'],
  thinking: ['…', 'muted'],
  status: ['•', 'warning'],
};

const KEY_NAMES: readonly [keyof Key, string][] = [
  ['return', 'return'], ['backspace', 'backspace'], ['delete', 'delete'],
  ['leftArrow', 'left'], ['rightArrow', 'right'], ['upArrow', 'up'],
  ['downArrow', 'down'], ['home', 'home'], ['end', 'end'],
];

const clean = (v: string): string =>
  sanitizeAnnouncementText(v, { maxCharacters: 8192, preserveParagraphs: true });

const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, v));

const fmtTokens = (n: number): string => {
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  return safe >= 1_000_000 ? `${(safe / 1_000_000).toFixed(1)}M`
    : safe >= 1_000 ? `${(safe / 1_000).toFixed(1)}k`
    : String(Math.round(safe));
};

const fmtUsd = (n: number): string => {
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  return safe > 0 && safe < 0.01 ? `$${safe.toFixed(4)}` : `$${safe.toFixed(2)}`;
};

const fmtTime = (ts: string): string => /T(\d{2}:\d{2}:\d{2})/.exec(ts)?.[1] ?? clean(ts);
const fmtShortTime = (ts: string): string => /T(\d{2}:\d{2})/.exec(ts)?.[1] ?? fmtTime(ts).slice(0, 5);

const isHelper = (m: SwarmMemberSnapshot): boolean =>
  Boolean(m.addedBy && m.addedBy !== 'coordinator' && m.addedBy !== m.name);

const truncateSingleLine = (text: string, max: number): string => {
  const normalized = clean(text).replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
};

function fmtProgressBar(done: number, total: number, width = 8): string {
  const safeTotal = Math.max(1, total);
  const filled = Math.round((Math.min(done, safeTotal) / safeTotal) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

function fmtBurn(s: SwarmSnapshot): string {
  const tok = s.totalTokensUsed ?? 0;
  const usd = s.totalCostUsd ?? 0;
  const tokPart = s.budget?.maxTokens !== undefined
    ? `${fmtTokens(tok)} / ${fmtTokens(s.budget.maxTokens)} tok`
    : `${fmtTokens(tok)} tok`;
  const usdPart = s.budget?.maxCostUsd !== undefined
    ? `${fmtUsd(usd)} / ${fmtUsd(s.budget.maxCostUsd)}`
    : fmtUsd(usd);
  return `${tokPart} · ${usdPart}`;
}

function summarizeStates(members: readonly SwarmMemberSnapshot[]) {
  const c = { working: 0, waiting: 0, stopped: 0, killed: 0 };
  for (const m of members) c[m.state] += 1;
  const base = `${c.working} working · ${c.waiting} waiting · ${c.stopped} stopped`;
  return { ...c, label: c.killed > 0 ? `${base} · ${c.killed} killed` : base };
}

function buildPlanLines(plan: SwarmPlan): string[] {
  const lines: string[] = [];
  const referenced = new Set<string>();
  for (const thread of plan.threads) {
    lines.push(`▸ ${clean(thread.title)}${thread.goal ? ` — ${clean(thread.goal)}` : ''}`);
    if (thread.tasks.length === 0) {
      lines.push('  (no assigned tasks)');
      continue;
    }
    for (const key of thread.tasks) {
      referenced.add(key);
      const desc = plan.tasks[key];
      lines.push(desc ? `  • ${clean(key)}: ${clean(desc)}` : `  • ${clean(key)}`);
    }
  }
  const rest = Object.entries(plan.tasks).filter(([k]) => !referenced.has(k));
  if (rest.length > 0) lines.push('Tasks', ...rest.map(([k, d]) => `  • ${clean(k)}: ${clean(d)}`));
  return lines;
}

function wrapBodyLines(body: string, width: number): string[] {
  const safeWidth = Math.max(20, width);
  const out: string[] = [];
  for (const rawLine of clean(body).split(/\r?\n/)) {
    if (rawLine.length <= safeWidth) {
      out.push(rawLine);
      continue;
    }
    let rest = rawLine;
    while (rest.length > safeWidth) {
      const cut = rest.lastIndexOf(' ', safeWidth);
      const splitAt = cut > Math.floor(safeWidth * 0.4) ? cut : safeWidth;
      out.push(rest.slice(0, splitAt));
      rest = rest.slice(splitAt).trimStart();
    }
    if (rest.length > 0) out.push(rest);
  }
  return out.length > 0 ? out : [''];
}

const Hairline = memo(({ width }: { width: number }) => {
  const { colors } = useTheme();
  return <Text color={colors.muted} dimColor>{'─'.repeat(Math.max(10, width))}</Text>;
});
Hairline.displayName = 'Hairline';

const HighlightedPostBody = memo(({ body }: { body: string }) => {
  const { colors } = useTheme();
  return (
    <Text>
      {clean(body).split(MENTION_SPLIT).map((seg, i) =>
        MENTION_EXACT.test(seg)
          ? <Text key={i} color={colors.accent} bold>{seg}</Text>
          : <React.Fragment key={i}>{seg}</React.Fragment>,
      )}
    </Text>
  );
});
HighlightedPostBody.displayName = 'HighlightedPostBody';

const ToneIcon = memo(({ icon, token }: { icon: string; token: ColorToken }) => {
  const { theme } = useTheme();
  return <Text>{theme.fg(token, icon)}</Text>;
});
ToneIcon.displayName = 'ToneIcon';

function SwarmMessageInput({
  workerName, width, rows, onSubmit,
}: {
  workerName: string; width: number; rows: number; onSubmit: (text: string) => void;
}) {
  const [buffer] = useState(() => new TextBuffer(Math.max(1, width - 4), rows));
  const [view, setView] = useState({ value: '', offset: 0 });

  const refresh = useCallback(() => {
    const lines = buffer.getRenderedLines();
    const [visualRow] = buffer.getVisualCursor();
    const visualStart = buffer.getVisualLayout().visualToLogical[visualRow]?.[1] ?? 0;
    const cursor = Array.from(buffer.getLines()[buffer.getCursorRow()] ?? '')
      .slice(0, buffer.getCursorCol()).join('').length;
    const offset = lines.slice(0, visualRow - buffer.getScrollRow())
      .reduce((sum, l) => sum + l.length + 1, 0) + cursor - visualStart;
    setView({ value: lines.join('\n'), offset });
  }, [buffer]);

  useEffect(() => {
    buffer.setViewport(Math.max(1, width - 4), rows);
    refresh();
  }, [buffer, refresh, rows, width]);

  usePaste((text) => { buffer.insert(text); refresh(); });

  useInput((input, key) => {
    if (key.escape || (key.ctrl && !key.leftArrow && !key.rightArrow && input !== 'a' && input !== 'e')) return;
    const name = KEY_NAMES.find(([k]) => key[k])?.[1] ?? (key.ctrl ? input : undefined);
    const res = handleTextBufferKey(buffer, input, { name, ctrl: key.ctrl, meta: key.meta, shift: key.shift });
    if (res === 'submit') onSubmit(buffer.getText());
    else if (res === 'handled') refresh();
  });

  return (
    <InputLine
      value={view.value}
      cursorOffset={view.offset}
      isActive
      width={width}
      placeholderText={`Post message to @${workerName}`}
      enableMouseCursor={false}
      enableHardwareCursor
    />
  );
}

const WorkerDetailsView = memo(({
  member, liveEvents, totalLiveEvents, posts, totalPosts, width,
}: {
  member: SwarmMemberSnapshot | undefined;
  liveEvents: readonly SwarmWorkerEvent[];
  totalLiveEvents: number;
  posts: readonly SwarmBoardPost[];
  totalPosts: number;
  width: number;
}) => {
  const { colors } = useTheme();
  if (!member) {
    return (
      <Box flexDirection="column">
        <Text color={colors.muted}>Worker unavailable.</Text>
        <Text color={colors.muted}>↑/↓ scroll · m post @worker · k kill · Esc back</Text>
      </Box>
    );
  }
  const [icon, token] = STATE_ICONS[member.state];
  return (
    <Box flexDirection="column">
      <Hairline width={width} />
      <Box gap={1}>
        <ToneIcon icon={icon} token={token} />
        <Text bold>{clean(member.name)} · {member.state}</Text>
        {isHelper(member) ? <Text color={colors.accent}>← {clean(member.addedBy)}</Text> : null}
      </Box>
      <Text color={colors.muted}>Model: {clean(member.provider)}/{clean(member.model)}</Text>
      <Text color={colors.muted}>Workspace: {member.workspaceMode} · {clean(member.workspacePath)}</Text>
      <Text color={colors.muted}>
        Turns: {member.turnsCompleted} · Tokens: {member.tokensUsed}
        {member.costUsd > 0 ? ` · Cost: ${fmtUsd(member.costUsd)}` : ''} · Pending mentions: {member.pendingMentions}
      </Text>
      {member.lastActivity ? <Text>Activity: {clean(member.lastActivity)}</Text> : null}
      {member.lastError ? <Text color={colors.error}>Error: {clean(member.lastError)}</Text> : null}
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Live Activity ({totalLiveEvents})</Text>
        {liveEvents.length === 0 ? (
          <Text color={colors.muted}>
            {member.state === 'working' ? 'Waiting for live worker events...' : 'No live activity recorded.'}
          </Text>
        ) : liveEvents.map((ev) => {
          const [evIcon, evToken] = EVENT_ICONS[ev.kind] ?? EVENT_ICONS.status;
          return (
            <Box key={ev.id} gap={1}>
              <ToneIcon icon={evIcon} token={evToken} />
              <Text color={colors.muted}>[{fmtTime(ev.timestamp)}]</Text>
              <Text>{clean(ev.text)}</Text>
            </Box>
          );
        })}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Recent posts ({totalPosts})</Text>
        {totalPosts === 0 ? (
          <Text color={colors.muted}>No board posts involving @{clean(member.name)} yet.</Text>
        ) : posts.map((post) => (
          <Box key={post.id} gap={1}>
            <Text color={colors.muted}>[{fmtTime(post.timestamp)}]</Text>
            <Text color={colors.accent} bold>{clean(post.author)}:</Text>
            <HighlightedPostBody body={post.body} />
          </Box>
        ))}
      </Box>
      <Hairline width={width} />
      <Text color={colors.muted}>↑/↓ scroll · m post @worker · k kill · Esc back</Text>
    </Box>
  );
});
WorkerDetailsView.displayName = 'WorkerDetailsView';

export const SwarmPanel = memo(({
  snapshot,
  interactive,
  initialTab = 'roster',
  onClose,
  onCommand,
  onCtrlC,
  terminalRows = 24,
  terminalColumns = 80,
}: SwarmPanelProps) => {
  const { theme, colors } = useTheme();
  const isInteractive = interactive ?? Boolean(onClose || onCommand);
  const safeColumns = Math.max(40, Math.floor(terminalColumns));
  const safeRows = Math.max(12, Math.floor(terminalRows));

  const [tab, setTab] = useState<SwarmPanelTab>(initialTab);
  const [mode, setMode] = useState<SwarmPanelMode>('list');
  const [selectedName, setSelectedName] = useState<string | undefined>(snapshot.members[0]?.name);
  const [messageTargetName, setMessageTargetName] = useState<string | undefined>();
  const [killTargetName, setKillTargetName] = useState<string | undefined>();
  const [detailOffset, setDetailOffset] = useState(0);
  const [boardSelectedIndex, setBoardSelectedIndex] = useState(0);
  const [boardOffset, setBoardOffset] = useState(0);
  const [followBoard, setFollowBoard] = useState(true);
  const [showMessagePane, setShowMessagePane] = useState(true);
  const [zoomMessagePane, setZoomMessagePane] = useState(false);
  const [boardFilterAuthor, setBoardFilterAuthor] = useState<string | null>(null);
  const [planOffset, setPlanOffset] = useState(0);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const summary = useMemo(() => summarizeStates(snapshot.members), [snapshot.members]);
  const swarmTitle = useMemo(() => clean(snapshot.title || snapshot.id), [snapshot.id, snapshot.title]);
  const headerBurn = useMemo(() => fmtBurn(snapshot), [snapshot]);

  const activeMembers = useMemo(
    () => snapshot.members.filter((m) => m.state !== 'killed'),
    [snapshot.members],
  );
  const retiredMembers = useMemo(
    () => snapshot.members.filter((m) => m.state === 'killed'),
    [snapshot.members],
  );

  const filterAuthors = useMemo(() => {
    const names = new Set<string>();
    for (const post of snapshot.board) {
      if (post.author) names.add(post.author);
    }
    return [...names];
  }, [snapshot.board]);

  const filteredBoard = useMemo(() => {
    if (!boardFilterAuthor) return snapshot.board;
    const target = boardFilterAuthor.toLowerCase();
    return snapshot.board.filter(
      (p) => p.author.toLowerCase() === target || p.mentions.some((m) => m.toLowerCase() === target),
    );
  }, [boardFilterAuthor, snapshot.board]);

  const selectedIndex = useMemo(() => {
    if (snapshot.members.length === 0) return -1;
    const idx = snapshot.members.findIndex((m) => m.name === selectedName);
    return idx >= 0 ? idx : 0;
  }, [selectedName, snapshot.members]);

  const selectedMember = selectedIndex >= 0 ? snapshot.members[selectedIndex] : undefined;
  const messageTarget = useMemo(
    () => snapshot.members.find((m) => m.name === messageTargetName) ?? selectedMember,
    [messageTargetName, selectedMember, snapshot.members],
  );
  const killTarget = useMemo(
    () => snapshot.members.find((m) => m.name === killTargetName) ?? selectedMember,
    [killTargetName, selectedMember, snapshot.members],
  );

  const workerPosts = useMemo(() => {
    if (!selectedMember) return [];
    const target = selectedMember.name.toLowerCase();
    return snapshot.board.filter((p) =>
      p.author.toLowerCase() === target ||
      p.mentions.some((m) => { const n = m.toLowerCase(); return n === target || n === 'all'; }),
    );
  }, [selectedMember, snapshot.board]);

  const workerLiveEvents = selectedMember?.liveEvents ?? [];
  const visibleLiveEvents = useMemo(() => workerLiveEvents.slice(-MAX_LIVE_EVENTS), [workerLiveEvents]);
  const planLines = useMemo(() => (snapshot.plan ? buildPlanLines(snapshot.plan) : []), [snapshot.plan]);

  const availableRows = Math.max(3, safeRows - 8);
  const detailPostsPageSize = Math.max(1, availableRows - 5 - Math.max(1, visibleLiveEvents.length));
  const boardCompactHeaderRows = (snapshot.plan ? 3 : 0) + (snapshot.members.length > 0 ? 3 : 0);
  const boardListRows = zoomMessagePane
    ? 0
    : Math.max(
        2,
        Math.min(
          10,
          showMessagePane
            ? Math.max(2, Math.floor((availableRows - boardCompactHeaderRows) / 2))
            : Math.max(3, availableRows - boardCompactHeaderRows),
        ),
      );
  const messagePaneLines = showMessagePane
    ? Math.max(3, zoomMessagePane ? availableRows - 3 : Math.max(3, availableRows - boardCompactHeaderRows - boardListRows - 4))
    : 0;

  const maxDetailOffset = Math.max(0, workerPosts.length - detailPostsPageSize);
  const maxBoardOffset = Math.max(0, filteredBoard.length - Math.max(1, boardListRows));
  const maxPlanOffset = Math.max(0, planLines.length - availableRows);
  const clampedDetailOffset = Math.min(detailOffset, maxDetailOffset);
  const clampedBoardSelected = filteredBoard.length > 0
    ? clamp(boardSelectedIndex, filteredBoard.length - 1)
    : -1;
  const clampedBoardOffset = useMemo(() => {
    if (boardListRows <= 0) return 0;
    let next = Math.min(boardOffset, maxBoardOffset);
    if (clampedBoardSelected >= 0) {
      if (clampedBoardSelected < next) next = clampedBoardSelected;
      else if (clampedBoardSelected >= next + boardListRows) {
        next = clampedBoardSelected - boardListRows + 1;
      }
    }
    return clamp(next, maxBoardOffset);
  }, [boardListRows, boardOffset, clampedBoardSelected, maxBoardOffset]);
  const clampedPlanOffset = Math.min(planOffset, maxPlanOffset);

  const selectedPost = clampedBoardSelected >= 0 ? filteredBoard[clampedBoardSelected] : undefined;
  const wrappedSelectedPost = useMemo(
    () => (selectedPost ? wrapBodyLines(selectedPost.body, safeColumns - 4) : []),
    [safeColumns, selectedPost],
  );

  const visibleMembers = useMemo(() => {
    const limit = isInteractive ? availableRows : snapshot.members.length;
    const start = Math.max(0, selectedIndex - limit + 1);
    return snapshot.members.slice(start, start + limit);
  }, [availableRows, isInteractive, selectedIndex, snapshot.members]);

  const visibleBoard = useMemo(
    () => (boardListRows > 0 ? filteredBoard.slice(clampedBoardOffset, clampedBoardOffset + boardListRows) : []),
    [boardListRows, clampedBoardOffset, filteredBoard],
  );
  const visiblePlanLines = useMemo(
    () => planLines.slice(clampedPlanOffset, clampedPlanOffset + availableRows),
    [availableRows, clampedPlanOffset, planLines],
  );
  const visibleDetailPosts = useMemo(
    () => workerPosts.slice(clampedDetailOffset, clampedDetailOffset + detailPostsPageSize),
    [clampedDetailOffset, detailPostsPageSize, workerPosts],
  );

  const handleMessageSubmit = useCallback((rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || !messageTarget) return;
    onCommand?.(`/swarm post @${messageTarget.name} ${trimmed}`);
    setMode('list');
  }, [messageTarget, onCommand]);

  const handleInput = useRef<(input: string, key: Key) => void>(() => {});
  handleInput.current = (input, key) => {
    if (parseSgrMouseInput(input) || parseCursorPositionReport(input)) return;
    if ((key.ctrl && input === 'c') || input === '\x03') { onCtrlC?.(); return; }
    if (isEscapeInput(input, key)) {
      if (mode !== 'list') setMode('list');
      else if (zoomMessagePane) setZoomMessagePane(false);
      else onClose?.();
      return;
    }
    if (mode === 'message') return;

    const lower = input.toLowerCase();
    if (mode === 'confirm-kill' || mode === 'confirm-shutdown') {
      if (lower === 'y') {
        if (mode === 'confirm-kill' && killTarget) onCommand?.(`/swarm kill ${killTarget.name}`);
        else if (mode === 'confirm-shutdown') onCommand?.('/swarm shutdown');
        setMode('list');
      } else if (lower === 'n') setMode('list');
      return;
    }

    const delta = (key.downArrow || input === '\x1b[B' || input === '\x1bOB') ? 1
      : (key.upArrow || input === '\x1b[A' || input === '\x1bOA') ? -1
      : 0;
    const tryMemberAction = (): boolean => {
      if (lower === 'm' && selectedMember) { setMessageTargetName(selectedMember.name); setMode('message'); return true; }
      if (lower === 'k' && selectedMember && selectedMember.state !== 'killed') { setKillTargetName(selectedMember.name); setMode('confirm-kill'); return true; }
      if (lower === 's' && snapshot.active) { setMode('confirm-shutdown'); return true; }
      return false;
    };

    if (mode === 'details') {
      if (delta) setDetailOffset((o) => clamp(o + delta, maxDetailOffset));
      else tryMemberAction();
      return;
    }

    if (key.tab) { setTab((c) => TABS[(TABS.indexOf(c) + 1) % TABS.length] ?? 'roster'); return; }
    const tabByKey = TABS[Number(input) - 1];
    if (tabByKey) { setTab(tabByKey); return; }
    if (lower === 's' && snapshot.active) { setMode('confirm-shutdown'); return; }

    if (tab === 'roster') {
      if (delta && snapshot.members.length > 0) setSelectedName(snapshot.members[clamp(selectedIndex + delta, snapshot.members.length - 1)]?.name);
      else if (key.return && selectedMember) { setDetailOffset(0); setMode('details'); }
      else tryMemberAction();
    } else if (tab === 'board') {
      if (delta && filteredBoard.length > 0) {
        setFollowBoard(false);
        const nextIdx = clamp((clampedBoardSelected < 0 ? 0 : clampedBoardSelected) + delta, filteredBoard.length - 1);
        setBoardSelectedIndex(nextIdx);
        setBoardOffset((o) => clamp(o + delta, maxBoardOffset));
      } else if (key.return) {
        setShowMessagePane((v) => !v);
        setZoomMessagePane(false);
      } else if (lower === 'z' && selectedPost) {
        setShowMessagePane(true);
        setZoomMessagePane((v) => !v);
      } else if (lower === 'f') {
        setFollowBoard((v) => {
          const next = !v;
          if (next && filteredBoard.length > 0) {
            setBoardSelectedIndex(filteredBoard.length - 1);
            setBoardOffset(maxBoardOffset);
          }
          return next;
        });
      } else if (lower === 'p' && filterAuthors.length > 0) {
        setBoardFilterAuthor((prev) => {
          if (!prev) return filterAuthors[0] ?? null;
          const idx = filterAuthors.indexOf(prev);
          return idx >= 0 && idx + 1 < filterAuthors.length ? filterAuthors[idx + 1]! : null;
        });
        setBoardSelectedIndex(0);
        setBoardOffset(0);
      }
    } else if (delta) {
      setPlanOffset((o) => clamp(o + delta, maxPlanOffset));
    }
  };

  useInput(useCallback((input, key) => handleInput.current(input, key), []), { isActive: isInteractive });

  const tabs: readonly [SwarmPanelTab, string][] = [
    ['roster', `[1] Roster (${snapshot.members.length})`],
    ['board', `[2] Board (${snapshot.board.length})`],
    ['plan', '[3] Plan'],
  ];

  const listHint = tab === 'roster'
    ? '↑/↓ select · Enter details · m post @worker · k kill · s shutdown · Tab/1-3 tabs · Esc close'
    : tab === 'board'
      ? `↑/↓ select · Enter ${showMessagePane ? 'hide' : 'show'} message · p filter · f follow · z zoom · Tab/1-3 tabs · s shutdown · Esc close`
      : '↑/↓ scroll · Tab/1-3 tabs · s shutdown · Esc close';

  const authorColWidth = 14;
  const bodyColWidth = Math.max(18, safeColumns - authorColWidth - 16);

  return (
    <Box flexDirection="column" width={safeColumns}>
      <Box justifyContent="space-between" width={safeColumns} flexWrap="wrap">
        <Box gap={1} flexWrap="wrap">
          <Text bold color={colors.accent}>Swarm: {swarmTitle}</Text>
          <Text color={colors.muted}>·</Text>
          <Text>{theme.fg(snapshot.active ? 'success' : 'muted', summary.label)}</Text>
          <Text color={colors.muted}>· {snapshot.board.length} {snapshot.board.length === 1 ? 'post' : 'posts'}</Text>
          {tab === 'board' ? (
            <Text color={followBoard ? colors.success : colors.muted}>[follow: {followBoard ? 'on' : 'off'}]</Text>
          ) : null}
        </Box>
        <Box gap={1}>
          <Text color={colors.muted}>{headerBurn}</Text>
          {snapshot.budgetExceeded ? <Text color={colors.error} bold>BUDGET EXCEEDED</Text> : null}
        </Box>
      </Box>

      {mode === 'confirm-kill' || mode === 'confirm-shutdown' ? (
        <Box flexDirection="column" marginTop={1}>
          <Hairline width={safeColumns} />
          <Text color={colors.warning}>
            {mode === 'confirm-kill'
              ? `Kill worker @${clean(killTarget?.name ?? 'unknown')}? y confirm · n cancel`
              : `Shut down swarm "${swarmTitle}" and stop all workers? y confirm · n cancel`}
          </Text>
        </Box>
      ) : mode === 'message' ? (
        <Box flexDirection="column" marginTop={1}>
          <Hairline width={safeColumns} />
          <Text bold>Post to @{clean(messageTarget?.name ?? 'unknown')}</Text>
          <Text color={colors.muted}>Sends /swarm post @{clean(messageTarget?.name ?? 'unknown')} &lt;message&gt;</Text>
          <SwarmMessageInput
            workerName={clean(messageTarget?.name ?? 'worker')}
            width={safeColumns}
            rows={Math.max(1, Math.min(4, safeRows - 9))}
            onSubmit={handleMessageSubmit}
          />
          <Text color={colors.muted}>Enter send · Esc cancel</Text>
        </Box>
      ) : mode === 'details' ? (
        <WorkerDetailsView
          member={selectedMember}
          liveEvents={visibleLiveEvents}
          totalLiveEvents={workerLiveEvents.length}
          posts={visibleDetailPosts}
          totalPosts={workerPosts.length}
          width={safeColumns}
        />
      ) : (
        <>
          <Box gap={2} marginTop={0}>
            {tabs.map(([id, label]) => (
              <Text key={id} color={tab === id ? colors.accent : colors.muted} bold={tab === id}>{label}</Text>
            ))}
          </Box>
          <Hairline width={safeColumns} />

          <Box flexDirection="column">
            {tab === 'roster' ? (
              visibleMembers.length === 0 ? <Text color={colors.muted}>No swarm workers yet.</Text> : (
                visibleMembers.map((m) => {
                  const isSelected = isInteractive && m.name === selectedMember?.name;
                  const [icon, token] = STATE_ICONS[m.state];
                  return (
                    <Box key={m.name} gap={1}>
                      {isInteractive ? <Text color={isSelected ? colors.accent : colors.muted}>{isSelected ? '›' : ' '}</Text> : null}
                      <ToneIcon icon={icon} token={token} />
                      <Text color={isSelected ? colors.accent : undefined} bold={isSelected}>{clean(m.name)}</Text>
                      <Text color={colors.muted}>[{clean(m.model)}]</Text>
                      <Text color={m.workspaceMode === 'zit' ? colors.accent : colors.muted}>({m.workspaceMode})</Text>
                      {isHelper(m) ? <Text color={colors.accent}>← {clean(m.addedBy)}</Text> : null}
                      <Text color={colors.muted}>{m.turnsCompleted} turn{m.turnsCompleted === 1 ? '' : 's'}</Text>
                      {m.costUsd > 0 ? <Text color={colors.muted}>{fmtUsd(m.costUsd)}</Text> : null}
                    </Box>
                  );
                })
              )
            ) : tab === 'board' ? (
              <Box flexDirection="column">
                {snapshot.plan && !zoomMessagePane ? (
                  <Box flexDirection="column">
                    <Box gap={1}>
                      <Text bold>Overview</Text>
                      <Text color={colors.muted}>· {Object.keys(snapshot.plan.tasks).length} tasks · {snapshot.plan.threads.length} threads</Text>
                    </Box>
                    <Text wrap="truncate">
                      <Text bold>{clean(snapshot.plan.goal.title)}</Text>
                      {snapshot.plan.goal.line ? <Text color={colors.muted}>  {clean(snapshot.plan.goal.line)}</Text> : null}
                    </Text>
                    {snapshot.plan.threads.slice(0, 2).map((thread, idx) => (
                      <Text key={`${thread.title}-${idx}`} wrap="truncate">
                        <Text color={colors.accent}>  ● </Text>
                        <Text>{clean(thread.title).padEnd(22).slice(0, 22)} </Text>
                        <Text color={colors.success}>{fmtProgressBar(thread.tasks.length, Math.max(1, thread.tasks.length))} </Text>
                        <Text color={colors.muted}>{thread.tasks.length} {thread.tasks.length === 1 ? 'task' : 'tasks'}</Text>
                      </Text>
                    ))}
                    <Hairline width={safeColumns} />
                  </Box>
                ) : null}

                {snapshot.members.length > 0 && !zoomMessagePane ? (
                  <Box flexDirection="column">
                    <Box gap={1}>
                      <Text bold>Roster</Text>
                      <Text color={colors.muted}>· {snapshot.members.length} members, {summary.working} working, {summary.waiting} waiting</Text>
                    </Box>
                    <Box gap={3} flexWrap="wrap">
                      {activeMembers.slice(0, 6).map((m) => {
                        const [icon, token] = STATE_ICONS[m.state];
                        return (
                          <Box key={m.name} gap={1}>
                            <ToneIcon icon={icon} token={token} />
                            <Text bold color={m.state === 'working' ? colors.accent : undefined}>{clean(m.name)}</Text>
                            <Text color={colors.muted}>{m.state}</Text>
                          </Box>
                        );
                      })}
                    </Box>
                    {retiredMembers.length > 0 ? (
                      <Text color={colors.muted} dimColor wrap="truncate">
                        Retired ({retiredMembers.length}): {retiredMembers.map((m) => clean(m.name)).join(', ')}
                      </Text>
                    ) : null}
                    <Hairline width={safeColumns} />
                  </Box>
                ) : null}

                {filteredBoard.length === 0 ? (
                  <Text color={colors.muted}>
                    {boardFilterAuthor ? `No board posts matching @${boardFilterAuthor}.` : 'No board posts yet.'}
                  </Text>
                ) : (
                  <>
                    {!zoomMessagePane ? (
                      <Box flexDirection="column">
                        <Box gap={1}>
                          <Text bold>Posts</Text>
                          <Text color={colors.muted}>
                            · {filteredBoard.length} total{boardFilterAuthor ? ` (filter: ${boardFilterAuthor})` : ''}
                          </Text>
                        </Box>
                        {visibleBoard.map((post, idx) => {
                          const absoluteIdx = clampedBoardOffset + idx;
                          const isSelected = absoluteIdx === clampedBoardSelected;
                          const seqLabel = `#${post.seq}`.padStart(3);
                          const authorLabel = clean(post.author).slice(0, authorColWidth).padEnd(authorColWidth);
                          const preview = truncateSingleLine(post.body, bodyColWidth);
                          return (
                            <Box key={post.id} gap={1}>
                              <Text color={isSelected ? colors.accent : colors.muted} bold={isSelected}>
                                {isSelected ? '>' : ' '}
                              </Text>
                              <Text color={isSelected ? colors.accent : colors.muted} bold={isSelected}>{seqLabel}</Text>
                              <Text color={colors.muted}>{fmtShortTime(post.timestamp)}</Text>
                              <Text color={isSelected ? colors.accent : colors.text} bold>{authorLabel}</Text>
                              <Text wrap="truncate">
                                {preview.split(MENTION_SPLIT).map((seg, segIdx) =>
                                  MENTION_EXACT.test(seg)
                                    ? <Text key={segIdx} color={colors.accent} bold>{seg}</Text>
                                    : <React.Fragment key={segIdx}>{seg}</React.Fragment>,
                                )}
                              </Text>
                            </Box>
                          );
                        })}
                        {filteredBoard.length > boardListRows ? (
                          <Text color={colors.muted} dimColor>
                            Showing {clampedBoardOffset + 1}–{Math.min(clampedBoardOffset + boardListRows, filteredBoard.length)} of {filteredBoard.length}
                          </Text>
                        ) : null}
                      </Box>
                    ) : null}

                    {showMessagePane && selectedPost ? (
                      <Box flexDirection="column">
                        <Hairline width={safeColumns} />
                        <Box gap={1}>
                          <Text bold>Message</Text>
                          <Text color={colors.muted}>
                            · #{selectedPost.seq} {clean(selectedPost.author)} · [{fmtTime(selectedPost.timestamp)}]
                            {selectedPost.kind !== 'post' ? ` · (${selectedPost.kind})` : ''}
                            {wrappedSelectedPost.length > messagePaneLines
                              ? ` · lines 1-${messagePaneLines} of ${wrappedSelectedPost.length}`
                              : ''}
                          </Text>
                        </Box>
                        <Box flexDirection="column" marginLeft={2}>
                          {wrappedSelectedPost.slice(0, messagePaneLines).map((line, i) => (
                            <HighlightedPostBody key={i} body={line} />
                          ))}
                        </Box>
                      </Box>
                    ) : null}
                  </>
                )}
              </Box>
            ) : snapshot.plan ? (
              <Box flexDirection="column">
                <Text bold color={colors.mdHeading}>{clean(snapshot.plan.goal.title)}</Text>
                <Text>{clean(snapshot.plan.goal.line)}</Text>
                {visiblePlanLines.length === 0
                  ? <Text color={colors.muted}>No threads defined in plan.</Text>
                  : visiblePlanLines.map((line, i) => <Text key={i}>{line}</Text>)}
              </Box>
            ) : (
              <Text color={colors.muted}>No swarm plan set yet. Use the coordinator to publish a goal and worker threads.</Text>
            )}
            <Hairline width={safeColumns} />
            {isInteractive ? <Text color={colors.muted}>{listHint}</Text> : null}
          </Box>
        </>
      )}
    </Box>
  );
});
SwarmPanel.displayName = 'SwarmPanel';
