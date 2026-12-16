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
  SwarmWorkerEventKind,
} from '../../core/swarm/types.js';
import { sanitizeAnnouncementText } from '../../announcements/AnnouncementContent.js';
import { useTheme } from '../theme/ThemeContext.js';
import type { ColorToken } from '../theme/types.js';
import { InputLine } from './InputLine.js';
import { TextBuffer } from '../textBuffer.js';
import { handleTextBufferKey } from '../textBufferKeyHandler.js';

export type SwarmPanelMode =
  | 'list'
  | 'details'
  | 'message'
  | 'confirm-kill'
  | 'confirm-shutdown';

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

interface SwarmMessageInputProps {
  workerName: string;
  width: number;
  rows: number;
  onSubmit: (text: string) => void;
}

interface MemberStateIndicator {
  icon: string;
  token: ColorToken;
}

interface SwarmStateSummary {
  working: number;
  waiting: number;
  stopped: number;
  killed: number;
  label: string;
}

const MENTION_SPLIT_PATTERN = /(@[a-z0-9][a-z0-9_-]{0,23}\b)/gi;
const MENTION_EXACT_PATTERN = /^@[a-z0-9][a-z0-9_-]{0,23}$/i;
const TAB_ORDER: readonly SwarmPanelTab[] = ['roster', 'board', 'plan'];
const MAX_VISIBLE_LIVE_EVENTS = 6;

function clean(value: string): string {
  return sanitizeAnnouncementText(value, { maxCharacters: 8192, preserveParagraphs: true });
}

function formatTokens(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`;
  }
  return String(Math.round(safe));
}

function formatUsd(costUsd: number): string {
  const safe = Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0;
  if (safe > 0 && safe < 0.01) {
    return `$${safe.toFixed(4)}`;
  }
  return `$${safe.toFixed(2)}`;
}

function formatHeaderBurn(snapshot: SwarmSnapshot): string {
  const tokensUsed = snapshot.totalTokensUsed ?? 0;
  const costUsd = snapshot.totalCostUsd ?? 0;
  const tokenLimit = snapshot.budget?.maxTokens;
  const costLimit = snapshot.budget?.maxCostUsd;
  const tokenPart =
    tokenLimit !== undefined
      ? `${formatTokens(tokensUsed)} / ${formatTokens(tokenLimit)} tok`
      : `${formatTokens(tokensUsed)} tok`;
  const costPart =
    costLimit !== undefined
      ? `${formatUsd(costUsd)} / ${formatUsd(costLimit)}`
      : formatUsd(costUsd);
  return `${tokenPart} · ${costPart}`;
}

function getLiveEventIndicator(kind: SwarmWorkerEventKind): MemberStateIndicator {
  switch (kind) {
    case 'tool':
      return { icon: '⚙', token: 'accent' };
    case 'edit':
      return { icon: '✎', token: 'success' };
    case 'thinking':
      return { icon: '…', token: 'muted' };
    case 'status':
    default:
      return { icon: '•', token: 'warning' };
  }
}

function getMemberStateIndicator(state: SwarmMemberState): MemberStateIndicator {
  switch (state) {
    case 'working':
      return { icon: '●', token: 'warning' };
    case 'waiting':
      return { icon: '○', token: 'success' };
    case 'stopped':
      return { icon: '◐', token: 'muted' };
    case 'killed':
      return { icon: '✗', token: 'error' };
  }
}

function isHelperWorker(member: SwarmMemberSnapshot): boolean {
  return Boolean(member.addedBy && member.addedBy !== 'coordinator' && member.addedBy !== member.name);
}

function summarizeSwarmStates(members: readonly SwarmMemberSnapshot[]): SwarmStateSummary {
  let working = 0;
  let waiting = 0;
  let stopped = 0;
  let killed = 0;

  for (const member of members) {
    switch (member.state) {
      case 'working':
        working += 1;
        break;
      case 'waiting':
        waiting += 1;
        break;
      case 'stopped':
        stopped += 1;
        break;
      case 'killed':
        killed += 1;
        break;
    }
  }

  const base = `${working} working · ${waiting} waiting · ${stopped} stopped`;
  const label = killed > 0 ? `${base} · ${killed} killed` : base;
  return { working, waiting, stopped, killed, label };
}

function formatPostTimestamp(timestamp: string): string {
  const isoMatch = /T(\d{2}:\d{2}:\d{2})/.exec(timestamp);
  if (isoMatch?.[1]) {
    return isoMatch[1];
  }
  return clean(timestamp);
}

function getPostsForWorker(board: readonly SwarmBoardPost[], workerName: string): SwarmBoardPost[] {
  const target = workerName.toLowerCase();
  return board.filter(
    (post) =>
      post.author.toLowerCase() === target ||
      post.mentions.some((mention) => {
        const normalized = mention.toLowerCase();
        return normalized === target || normalized === 'all';
      }),
  );
}

function nextTab(current: SwarmPanelTab): SwarmPanelTab {
  const index = TAB_ORDER.indexOf(current);
  return TAB_ORDER[(index + 1) % TAB_ORDER.length] ?? 'roster';
}

function buildPlanLines(plan: SwarmPlan): string[] {
  const lines: string[] = [];
  const referencedTasks = new Set<string>();

  for (const thread of plan.threads) {
    const goalSuffix = thread.goal ? ` — ${clean(thread.goal)}` : '';
    lines.push(`▸ ${clean(thread.title)}${goalSuffix}`);
    if (thread.tasks.length === 0) {
      lines.push('  (no assigned tasks)');
      continue;
    }
    for (const taskKey of thread.tasks) {
      referencedTasks.add(taskKey);
      const description = plan.tasks[taskKey];
      lines.push(
        description
          ? `  • ${clean(taskKey)}: ${clean(description)}`
          : `  • ${clean(taskKey)}`,
      );
    }
  }

  const unreferencedTasks = Object.entries(plan.tasks).filter(([key]) => !referencedTasks.has(key));
  if (unreferencedTasks.length > 0) {
    lines.push('Tasks');
    for (const [key, description] of unreferencedTasks) {
      lines.push(`  • ${clean(key)}: ${clean(description)}`);
    }
  }

  return lines;
}

const HighlightedPostBody = memo(({ body }: { body: string }) => {
  const { colors } = useTheme();
  const segments = clean(body).split(MENTION_SPLIT_PATTERN);

  return (
    <Text>
      {segments.map((segment, index) =>
        MENTION_EXACT_PATTERN.test(segment) ? (
          <Text key={index} color={colors.accent} bold>
            {segment}
          </Text>
        ) : (
          <React.Fragment key={index}>{segment}</React.Fragment>
        ),
      )}
    </Text>
  );
});
HighlightedPostBody.displayName = 'HighlightedPostBody';

const MemberStateIcon = memo(({ state }: { state: SwarmMemberState }) => {
  const { theme } = useTheme();
  const indicator = getMemberStateIndicator(state);
  return <Text>{theme.fg(indicator.token, indicator.icon)}</Text>;
});
MemberStateIcon.displayName = 'MemberStateIcon';

function SwarmMessageInput({ workerName, width, rows, onSubmit }: SwarmMessageInputProps) {
  const [buffer] = useState(() => new TextBuffer(Math.max(1, width - 4), rows));
  const [view, setView] = useState({ value: '', offset: 0 });

  const refresh = useCallback(() => {
    const lines = buffer.getRenderedLines();
    const [visualRow] = buffer.getVisualCursor();
    const visualStart = buffer.getVisualLayout().visualToLogical[visualRow]?.[1] ?? 0;
    const cursor = Array.from(buffer.getLines()[buffer.getCursorRow()] ?? '')
      .slice(0, buffer.getCursorCol())
      .join('').length;
    const preceding = lines.slice(0, visualRow - buffer.getScrollRow());
    const offset =
      preceding.reduce((total, line) => total + line.length + 1, 0) + cursor - visualStart;
    setView({ value: lines.join('\n'), offset });
  }, [buffer]);

  useEffect(() => {
    buffer.setViewport(Math.max(1, width - 4), rows);
    refresh();
  }, [buffer, refresh, rows, width]);

  usePaste((text) => {
    buffer.insert(text);
    refresh();
  });

  useInput((input, key) => {
    if (
      key.escape ||
      (key.ctrl && !key.leftArrow && !key.rightArrow && input !== 'a' && input !== 'e')
    ) {
      return;
    }
    const name = key.return
      ? 'return'
      : key.backspace
        ? 'backspace'
        : key.delete
          ? 'delete'
          : key.leftArrow
            ? 'left'
            : key.rightArrow
              ? 'right'
              : key.upArrow
                ? 'up'
                : key.downArrow
                  ? 'down'
                  : key.home
                    ? 'home'
                    : key.end
                      ? 'end'
                      : key.ctrl
                        ? input
                        : undefined;
    const result = handleTextBufferKey(buffer, input, {
      name,
      ctrl: key.ctrl,
      meta: key.meta,
      shift: key.shift,
    });
    if (result === 'submit') {
      onSubmit(buffer.getText());
    } else if (result === 'handled') {
      refresh();
    }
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

export const SwarmPanel = memo(
  ({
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

    const summary = useMemo(() => summarizeSwarmStates(snapshot.members), [snapshot.members]);

    const selectedIndex = useMemo(() => {
      if (snapshot.members.length === 0) return -1;
      const idx = snapshot.members.findIndex((member) => member.name === selectedName);
      return idx >= 0 ? idx : 0;
    }, [selectedName, snapshot.members]);

    const selectedMember = selectedIndex >= 0 ? snapshot.members[selectedIndex] : undefined;
    const messageTarget = snapshot.members.find((member) => member.name === messageTargetName) ?? selectedMember;
    const killTarget = snapshot.members.find((member) => member.name === killTargetName) ?? selectedMember;

    const availableRows = Math.max(3, Math.floor(terminalRows) - 8);
    const workerPosts = useMemo(
      () => (selectedMember ? getPostsForWorker(snapshot.board, selectedMember.name) : []),
      [selectedMember, snapshot.board],
    );

    const workerLiveEvents = useMemo(
      () => selectedMember?.liveEvents ?? [],
      [selectedMember],
    );
    const visibleLiveEvents = useMemo(
      () => workerLiveEvents.slice(-MAX_VISIBLE_LIVE_EVENTS),
      [workerLiveEvents],
    );

    const planLines = useMemo(
      () => (snapshot.plan ? buildPlanLines(snapshot.plan) : []),
      [snapshot.plan],
    );

    const liveEventRows = Math.max(1, visibleLiveEvents.length);
    const detailPostsPageSize = Math.max(1, availableRows - 5 - liveEventRows);
    const maxDetailOffset = Math.max(0, workerPosts.length - detailPostsPageSize);
    const boardPageSize = Math.max(1, Math.floor(availableRows / 2));
    const maxBoardOffset = Math.max(0, snapshot.board.length - boardPageSize);
    const maxPlanOffset = Math.max(0, planLines.length - availableRows);

    const clampedDetailOffset = Math.min(detailOffset, maxDetailOffset);
    const clampedBoardOffset = Math.min(boardOffset, maxBoardOffset);
    const clampedPlanOffset = Math.min(planOffset, maxPlanOffset);

    const handleMessageSubmit = useCallback(
      (rawText: string) => {
        const trimmed = rawText.trim();
        if (!trimmed || !messageTarget) {
          return;
        }
        onCommand?.(`/swarm post @${messageTarget.name} ${trimmed}`);
        setMode('list');
      },
      [messageTarget, onCommand],
    );

    const handleInput = useRef<(input: string, key: Key) => void>(() => {});
    handleInput.current = (input, key) => {
      if (key.ctrl && input === 'c') {
        onCtrlC?.();
        return;
      }

      if (key.escape) {
        if (mode !== 'list') {
          setMode('list');
        } else {
          onClose?.();
        }
        return;
      }

      if (mode === 'message') {
        return;
      }

      const lower = input.toLowerCase();

      if (mode === 'confirm-kill') {
        if (lower === 'y' && killTarget) {
          onCommand?.(`/swarm kill ${killTarget.name}`);
          setMode('list');
        } else if (lower === 'n') {
          setMode('list');
        }
        return;
      }

      if (mode === 'confirm-shutdown') {
        if (lower === 'y') {
          onCommand?.('/swarm shutdown');
          setMode('list');
        } else if (lower === 'n') {
          setMode('list');
        }
        return;
      }

      if (mode === 'details') {
        if (key.upArrow || key.downArrow) {
          setDetailOffset((offset) =>
            Math.max(0, Math.min(maxDetailOffset, offset + (key.downArrow ? 1 : -1))),
          );
          return;
        }
        if (lower === 'm' && selectedMember) {
          setMessageTargetName(selectedMember.name);
          setMode('message');
          return;
        }
        if (lower === 'k' && selectedMember && selectedMember.state !== 'killed') {
          setKillTargetName(selectedMember.name);
          setMode('confirm-kill');
          return;
        }
        if (lower === 's' && snapshot.active) {
          setMode('confirm-shutdown');
        }
        return;
      }

      // mode === 'list'
      if (key.tab) {
        setTab((current) => nextTab(current));
        return;
      }
      if (input === '1') {
        setTab('roster');
        return;
      }
      if (input === '2') {
        setTab('board');
        return;
      }
      if (input === '3') {
        setTab('plan');
        return;
      }

      if (lower === 's' && snapshot.active) {
        setMode('confirm-shutdown');
        return;
      }

      if (tab === 'roster') {
        if ((key.upArrow || key.downArrow) && snapshot.members.length > 0) {
          const nextIdx = Math.max(
            0,
            Math.min(snapshot.members.length - 1, selectedIndex + (key.downArrow ? 1 : -1)),
          );
          setSelectedName(snapshot.members[nextIdx]?.name);
          return;
        }
        if (key.return && selectedMember) {
          setDetailOffset(0);
          setMode('details');
          return;
        }
        if (lower === 'm' && selectedMember) {
          setMessageTargetName(selectedMember.name);
          setMode('message');
          return;
        }
        if (lower === 'k' && selectedMember && selectedMember.state !== 'killed') {
          setKillTargetName(selectedMember.name);
          setMode('confirm-kill');
        }
        return;
      }

      if (tab === 'board' && (key.upArrow || key.downArrow)) {
        setBoardOffset((offset) =>
          Math.max(0, Math.min(maxBoardOffset, offset + (key.downArrow ? 1 : -1))),
        );
        return;
      }

      if (tab === 'plan' && (key.upArrow || key.downArrow)) {
        setPlanOffset((offset) =>
          Math.max(0, Math.min(maxPlanOffset, offset + (key.downArrow ? 1 : -1))),
        );
      }
    };

    useInput(
      useCallback((input, key) => handleInput.current(input, key), []),
      { isActive: isInteractive },
    );

    const swarmTitle = clean(snapshot.title || snapshot.id);
    const headerBurn = formatHeaderBurn(snapshot);
    const rosterLimit = isInteractive ? availableRows : snapshot.members.length;
    const rosterStart = Math.max(0, selectedIndex - rosterLimit + 1);
    const visibleMembers = snapshot.members.slice(rosterStart, rosterStart + rosterLimit);
    const visibleBoard = snapshot.board.slice(clampedBoardOffset, clampedBoardOffset + boardPageSize);
    const visiblePlanLines = planLines.slice(clampedPlanOffset, clampedPlanOffset + availableRows);

    return (
      <Box flexDirection="column" marginTop={1} marginBottom={1} width={terminalColumns}>
        <Box gap={1} flexWrap="wrap">
          <Text bold>Swarm: {swarmTitle}</Text>
          <Text>{theme.fg(snapshot.active ? 'success' : 'muted', summary.label)}</Text>
          <Text color={colors.muted}>{headerBurn}</Text>
          {snapshot.budgetExceeded ? (
            <Text color={colors.error} bold>
              BUDGET EXCEEDED
            </Text>
          ) : null}
        </Box>

        {mode === 'confirm-kill' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={colors.warning}>
              Kill worker @{clean(killTarget?.name ?? 'unknown')}? y confirm · n cancel
            </Text>
          </Box>
        ) : mode === 'confirm-shutdown' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color={colors.warning}>
              Shut down swarm &quot;{swarmTitle}&quot; and stop all workers? y confirm · n cancel
            </Text>
          </Box>
        ) : mode === 'message' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Post to @{clean(messageTarget?.name ?? 'unknown')}</Text>
            <Text color={colors.muted}>
              Sends /swarm post @{clean(messageTarget?.name ?? 'unknown')} &lt;message&gt;
            </Text>
            <SwarmMessageInput
              workerName={clean(messageTarget?.name ?? 'worker')}
              width={terminalColumns}
              rows={Math.max(1, Math.min(4, terminalRows - 9))}
              onSubmit={handleMessageSubmit}
            />
            <Text color={colors.muted}>Enter send · Esc cancel</Text>
          </Box>
        ) : mode === 'details' ? (
          <Box flexDirection="column" marginTop={1}>
            {selectedMember ? (
              <>
                <Box gap={1}>
                  <MemberStateIcon state={selectedMember.state} />
                  <Text bold>
                    {clean(selectedMember.name)} · {selectedMember.state}
                  </Text>
                  {isHelperWorker(selectedMember) ? (
                    <Text color={colors.accent}>← {clean(selectedMember.addedBy)}</Text>
                  ) : null}
                </Box>
                <Text color={colors.muted}>
                  Model: {clean(selectedMember.provider)}/{clean(selectedMember.model)}
                </Text>
                <Text color={colors.muted}>
                  Workspace: {selectedMember.workspaceMode} · {clean(selectedMember.workspacePath)}
                </Text>
                <Text color={colors.muted}>
                  Turns: {selectedMember.turnsCompleted} · Tokens: {selectedMember.tokensUsed}
                  {selectedMember.costUsd > 0 ? ` · Cost: ${formatUsd(selectedMember.costUsd)}` : ''} · Pending mentions:{' '}
                  {selectedMember.pendingMentions}
                </Text>
                {selectedMember.lastActivity ? (
                  <Text>Activity: {clean(selectedMember.lastActivity)}</Text>
                ) : null}
                {selectedMember.lastError ? (
                  <Text color={colors.error}>Error: {clean(selectedMember.lastError)}</Text>
                ) : null}
                <Box flexDirection="column" marginTop={1}>
                  <Text bold>Live Activity ({workerLiveEvents.length})</Text>
                  {visibleLiveEvents.length === 0 ? (
                    <Text color={colors.muted}>
                      {selectedMember.state === 'working'
                        ? 'Waiting for live worker events...'
                        : 'No live activity recorded.'}
                    </Text>
                  ) : (
                    visibleLiveEvents.map((event) => {
                      const indicator = getLiveEventIndicator(event.kind);
                      return (
                        <Box key={event.id} gap={1}>
                          <Text>{theme.fg(indicator.token, indicator.icon)}</Text>
                          <Text color={colors.muted}>[{formatPostTimestamp(event.timestamp)}]</Text>
                          <Text>{clean(event.text)}</Text>
                        </Box>
                      );
                    })
                  )}
                </Box>
                <Box flexDirection="column" marginTop={1}>
                  <Text bold>Recent posts ({workerPosts.length})</Text>
                  {workerPosts.length === 0 ? (
                    <Text color={colors.muted}>
                      No board posts involving @{clean(selectedMember.name)} yet.
                    </Text>
                  ) : (
                    workerPosts
                      .slice(clampedDetailOffset, clampedDetailOffset + detailPostsPageSize)
                      .map((post) => (
                        <Box key={post.id} gap={1}>
                          <Text color={colors.muted}>[{formatPostTimestamp(post.timestamp)}]</Text>
                          <Text color={colors.accent} bold>
                            {clean(post.author)}:
                          </Text>
                          <HighlightedPostBody body={post.body} />
                        </Box>
                      ))
                  )}
                </Box>
              </>
            ) : (
              <Text color={colors.muted}>Worker unavailable.</Text>
            )}
            <Text color={colors.muted}>
              ↑/↓ scroll · m post @worker · k kill · Esc back
            </Text>
          </Box>
        ) : (
          <>
            <Box gap={2} marginTop={1}>
              <Text color={tab === 'roster' ? colors.accent : colors.muted} bold={tab === 'roster'}>
                [1] Roster ({snapshot.members.length})
              </Text>
              <Text color={tab === 'board' ? colors.accent : colors.muted} bold={tab === 'board'}>
                [2] Board ({snapshot.board.length})
              </Text>
              <Text color={tab === 'plan' ? colors.accent : colors.muted} bold={tab === 'plan'}>
                [3] Plan
              </Text>
            </Box>

            {tab === 'roster' ? (
              <Box flexDirection="column" marginTop={1}>
                {isInteractive ? (
                  <Text color={colors.muted}>
                    ↑/↓ select · Enter details · m post @worker · k kill · s shutdown · Tab/1-3 tabs · Esc close
                  </Text>
                ) : null}
                {visibleMembers.length === 0 ? (
                  <Text color={colors.muted}>No swarm workers yet.</Text>
                ) : (
                  visibleMembers.map((member) => {
                    const isSelected = isInteractive && member.name === selectedMember?.name;
                    const turnsLabel = `${member.turnsCompleted} turn${member.turnsCompleted === 1 ? '' : 's'}`;
                    return (
                      <Box key={member.name} gap={1}>
                        {isInteractive ? <Text>{isSelected ? '›' : ' '}</Text> : null}
                        <MemberStateIcon state={member.state} />
                        <Text color={isSelected ? colors.accent : undefined} bold={isSelected}>
                          {clean(member.name)}
                        </Text>
                        <Text color={colors.muted}>[{clean(member.model)}]</Text>
                        <Text color={member.workspaceMode === 'zit' ? colors.accent : colors.muted}>
                          ({member.workspaceMode})
                        </Text>
                        {isHelperWorker(member) ? (
                          <Text color={colors.accent}>← {clean(member.addedBy)}</Text>
                        ) : null}
                        <Text color={colors.muted}>{turnsLabel}</Text>
                        {member.costUsd > 0 ? (
                          <Text color={colors.muted}>{formatUsd(member.costUsd)}</Text>
                        ) : null}
                      </Box>
                    );
                  })
                )}
              </Box>
            ) : tab === 'board' ? (
              <Box flexDirection="column" marginTop={1}>
                {isInteractive ? (
                  <Text color={colors.muted}>
                    ↑/↓ scroll · Tab/1-3 tabs · s shutdown · Esc close
                  </Text>
                ) : null}
                {snapshot.board.length === 0 ? (
                  <Text color={colors.muted}>No board posts yet.</Text>
                ) : (
                  <>
                    {visibleBoard.map((post) => (
                      <Box key={post.id} flexDirection="column" marginBottom={0}>
                        <Box gap={1}>
                          <Text color={colors.muted}>[{formatPostTimestamp(post.timestamp)}]</Text>
                          <Text color={colors.accent} bold>
                            {clean(post.author)}
                          </Text>
                          {post.kind !== 'post' ? (
                            <Text color={colors.muted}>({post.kind})</Text>
                          ) : null}
                        </Box>
                        <Box marginLeft={2}>
                          <HighlightedPostBody body={post.body} />
                        </Box>
                      </Box>
                    ))}
                    {snapshot.board.length > boardPageSize ? (
                      <Text color={colors.muted}>
                        Showing {clampedBoardOffset + 1}–
                        {Math.min(clampedBoardOffset + boardPageSize, snapshot.board.length)} of{' '}
                        {snapshot.board.length}
                      </Text>
                    ) : null}
                  </>
                )}
              </Box>
            ) : (
              <Box flexDirection="column" marginTop={1}>
                {isInteractive ? (
                  <Text color={colors.muted}>
                    ↑/↓ scroll · Tab/1-3 tabs · s shutdown · Esc close
                  </Text>
                ) : null}
                {snapshot.plan ? (
                  <Box flexDirection="column">
                    <Text bold color={colors.mdHeading}>
                      {clean(snapshot.plan.goal.title)}
                    </Text>
                    <Text>{clean(snapshot.plan.goal.line)}</Text>
                    <Box flexDirection="column" marginTop={1}>
                      {visiblePlanLines.length === 0 ? (
                        <Text color={colors.muted}>No threads defined in plan.</Text>
                      ) : (
                        visiblePlanLines.map((line, index) => (
                          <Text key={index}>{line}</Text>
                        ))
                      )}
                    </Box>
                  </Box>
                ) : (
                  <Text color={colors.muted}>
                    No swarm plan set yet. Use the coordinator to publish a goal and worker threads.
                  </Text>
                )}
              </Box>
            )}
          </>
        )}
      </Box>
    );
  },
);
SwarmPanel.displayName = 'SwarmPanel';
