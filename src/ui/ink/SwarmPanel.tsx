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

const isHelper = (m: SwarmMemberSnapshot): boolean =>
  Boolean(m.addedBy && m.addedBy !== 'coordinator' && m.addedBy !== m.name);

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
  member, liveEvents, totalLiveEvents, posts, totalPosts,
}: {
  member: SwarmMemberSnapshot | undefined;
  liveEvents: readonly SwarmWorkerEvent[];
  totalLiveEvents: number;
  posts: readonly SwarmBoardPost[];
  totalPosts: number;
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
      <Text color={colors.muted}>↑/↓ scroll · m post @worker · k kill · Esc back</Text>
    </Box>
  );
});
WorkerDetailsView.displayName = 'WorkerDetailsView';

export const SwarmPanel = memo(({
  snapshot,
  interactive,
  onClose,
  onCommand,
  onCtrlC,
  terminalRows = 24,
  terminalColumns = 80,
}: SwarmPanelProps) => {
  const { theme, colors } = useTheme();
  const isInteractive = interactive ?? Boolean(onClose || onCommand);
  const [tab, setTab] = useState<SwarmPanelTab>('roster');
  const [mode, setMode] = useState<SwarmPanelMode>('list');
  const [selectedName, setSelectedName] = useState<string | undefined>(snapshot.members[0]?.name);
  const [messageTargetName, setMessageTargetName] = useState<string | undefined>();
  const [killTargetName, setKillTargetName] = useState<string | undefined>();
  const [detailOffset, setDetailOffset] = useState(0);
  const [boardOffset, setBoardOffset] = useState(0);
  const [planOffset, setPlanOffset] = useState(0);

  const summary = useMemo(() => summarizeStates(snapshot.members), [snapshot.members]);
  const swarmTitle = useMemo(() => clean(snapshot.title || snapshot.id), [snapshot.id, snapshot.title]);
  const headerBurn = useMemo(() => fmtBurn(snapshot), [snapshot]);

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

  const availableRows = Math.max(3, Math.floor(terminalRows) - 8);
  const detailPostsPageSize = Math.max(1, availableRows - 5 - Math.max(1, visibleLiveEvents.length));
  const boardPageSize = Math.max(1, Math.floor(availableRows / 2));
  const maxDetailOffset = Math.max(0, workerPosts.length - detailPostsPageSize);
  const maxBoardOffset = Math.max(0, snapshot.board.length - boardPageSize);
  const maxPlanOffset = Math.max(0, planLines.length - availableRows);
  const clampedDetailOffset = Math.min(detailOffset, maxDetailOffset);
  const clampedBoardOffset = Math.min(boardOffset, maxBoardOffset);
  const clampedPlanOffset = Math.min(planOffset, maxPlanOffset);

  const visibleMembers = useMemo(() => {
    const limit = isInteractive ? availableRows : snapshot.members.length;
    const start = Math.max(0, selectedIndex - limit + 1);
    return snapshot.members.slice(start, start + limit);
  }, [availableRows, isInteractive, selectedIndex, snapshot.members]);

  const visibleBoard = useMemo(
    () => snapshot.board.slice(clampedBoardOffset, clampedBoardOffset + boardPageSize),
    [boardPageSize, clampedBoardOffset, snapshot.board],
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
    if (key.ctrl && input === 'c') { onCtrlC?.(); return; }
    if (key.escape) { if (mode !== 'list') setMode('list'); else onClose?.(); return; }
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

    const delta = key.downArrow ? 1 : key.upArrow ? -1 : 0;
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
    } else if (delta) {
      if (tab === 'board') setBoardOffset((o) => clamp(o + delta, maxBoardOffset));
      else setPlanOffset((o) => clamp(o + delta, maxPlanOffset));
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
    : '↑/↓ scroll · Tab/1-3 tabs · s shutdown · Esc close';

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} width={terminalColumns}>
      <Box gap={1} flexWrap="wrap">
        <Text bold>Swarm: {swarmTitle}</Text>
        <Text>{theme.fg(snapshot.active ? 'success' : 'muted', summary.label)}</Text>
        <Text color={colors.muted}>{headerBurn}</Text>
        {snapshot.budgetExceeded ? <Text color={colors.error} bold>BUDGET EXCEEDED</Text> : null}
      </Box>

      {mode === 'confirm-kill' || mode === 'confirm-shutdown' ? (
        <Text color={colors.warning}>
          {mode === 'confirm-kill'
            ? `Kill worker @${clean(killTarget?.name ?? 'unknown')}? y confirm · n cancel`
            : `Shut down swarm "${swarmTitle}" and stop all workers? y confirm · n cancel`}
        </Text>
      ) : mode === 'message' ? (
        <Box flexDirection="column">
          <Text bold>Post to @{clean(messageTarget?.name ?? 'unknown')}</Text>
          <Text color={colors.muted}>Sends /swarm post @{clean(messageTarget?.name ?? 'unknown')} &lt;message&gt;</Text>
          <SwarmMessageInput
            workerName={clean(messageTarget?.name ?? 'worker')}
            width={terminalColumns}
            rows={Math.max(1, Math.min(4, terminalRows - 9))}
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
        />
      ) : (
        <>
          <Box gap={2}>
            {tabs.map(([id, label]) => (
              <Text key={id} color={tab === id ? colors.accent : colors.muted} bold={tab === id}>{label}</Text>
            ))}
          </Box>
          <Box flexDirection="column">
            {tab === 'roster' ? (
              visibleMembers.length === 0 ? <Text color={colors.muted}>No swarm workers yet.</Text> : (
                visibleMembers.map((m) => {
                  const isSelected = isInteractive && m.name === selectedMember?.name;
                  const [icon, token] = STATE_ICONS[m.state];
                  return (
                    <Box key={m.name} gap={1}>
                      {isInteractive ? <Text>{isSelected ? '›' : ' '}</Text> : null}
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
              snapshot.board.length === 0 ? <Text color={colors.muted}>No board posts yet.</Text> : (
                <>
                  {visibleBoard.map((post) => (
                    <Box key={post.id} flexDirection="column">
                      <Box gap={1}>
                        <Text color={colors.muted}>[{fmtTime(post.timestamp)}]</Text>
                        <Text color={colors.accent} bold>{clean(post.author)}</Text>
                        {post.kind !== 'post' ? <Text color={colors.muted}>({post.kind})</Text> : null}
                      </Box>
                      <Box marginLeft={2}><HighlightedPostBody body={post.body} /></Box>
                    </Box>
                  ))}
                  {snapshot.board.length > boardPageSize ? (
                    <Text color={colors.muted}>
                      Showing {clampedBoardOffset + 1}–{Math.min(clampedBoardOffset + boardPageSize, snapshot.board.length)} of {snapshot.board.length}
                    </Text>
                  ) : null}
                </>
              )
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
            {isInteractive ? <Text color={colors.muted}>{listHint}</Text> : null}
          </Box>
        </>
      )}
    </Box>
  );
});
SwarmPanel.displayName = 'SwarmPanel';
