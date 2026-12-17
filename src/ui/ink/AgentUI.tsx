/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { FULL_SCREEN_GUTTER, FULL_SCREEN_HEADER_ROWS, FullScreenFrame, FullScreenInset, FullScreenMouseContext, fullScreenFooterWidth } from './FullScreenFrame.js';
import { copyToClipboard } from '../clipboard.js';
import { linkifyTerminalUrls } from '../terminalLinks.js';
import type { FullScreenMessage, FullScreenTranscript } from './fullScreenTranscript.js';
import { toolDisplayLabel } from '../toolLabels.js';
import React, { useState, useEffect, memo, useMemo, useRef, useCallback } from 'react';
import { Box, Static, Text, useInput, usePaste, useStdout, type Key as InkKey } from 'ink';
import {
  StatusLine,
  formatLineSegments,
  mergeLineExtensions,
  renderLineSegments,
  type LineExtension,
  type LineSegment,
} from './StatusLine.js';
import { ExpandedToolOutput, LiveCommandBlock, getLiveCommandViews, ToolOutputStatic, ToolOutputBatchStatic, ThemedDiffOutput, type LiveCommandEntry, type ToolOutputEntry, type ToolOutputBatchEntry, type ToolOutputItem } from './ToolOutput.js';
import { InputLine } from './InputLine.js';
import { ThinkingOutput } from './ThinkingOutput.js';
import { FileMentionDropdown, parseFileSuggestions, matchFileMention, type FileMentionSuggestion } from './FileMentionDropdown.js';
import { SlashCommandDropdown, matchSlashCommand, buildSlashSuggestions, buildSubcommandSuggestions, type SlashCommandSuggestion } from './SlashCommandDropdown.js';
import { SkillMentionDropdown, matchSkillMention, buildSkillSuggestions, type SkillSuggestion } from './SkillMentionDropdown.js';
import { MessageTargetDropdown } from './MessageTargetDropdown.js';
import { buildTargetSuggestions, matchTargetMention, type MessageTarget, type MessageTargetSuggestion } from '../messageTargets.js';
import { canSteerComposerInput } from '../composerSteering.js';
import { usePeerComposer } from './usePeerComposer.js';
import { useTerminalWindowSize } from './useTerminalWindowSize.js';
import { PeerMentionDropdown } from './PeerMentionDropdown.js';
import type { PeerDescriptor, PeerReceipt, PeerScope } from '../../session/peers/PeerProtocol.js';
import type { PeerComposerDraft, PeerInstructionMetadata } from '../peerMention.js';
import type { SlashCommand } from '../../core/slashCommandTypes.js';
import type { ExtensionKeybinding } from '../../extensions/ExtensionRuntimeHost.js';
import type { SkillMentionInfo } from '../mentionFilter.js';
import { UserMessage } from './UserMessage.js';
import { ShortcutsHelpPanel } from './ShortcutsHelpPanel.js';
import { SitrepMessage, parseSitrepText } from './SitrepMessage.js';
import { TaskActivityPanel, type ActivityItem } from './TaskActivityPanel.js';
import { TeamPanel } from './TeamPanel.js';
import { SwarmPanel } from './SwarmPanel.js';
import { DreamReviewPanel } from './DreamReviewPanel.js';
import { DreamScreensaver } from './DreamScreensaver.js';
import { SelectionContextMenu, type SelectionContextAction } from './SelectionContextMenu.js';
import { AgentRunsPanel } from './AgentRunsPanel.js';
import type { AgentRunsSnapshot, AgentRunSource } from '../../core/agents/AgentRunStore.js';
import type { Lane } from '../../core/lanes/LaneManager.js';
import { LanesList, lanesRowBudget } from './LanesList.js';
import { LaneView, laneViewRowBudget } from './LaneView.js';
import { useLaneNavigation, type LaneNavigation } from './useLaneNavigation.js';
import type { LaneViewState } from '../../core/lanes/laneRuntime.js';
import type { TeamActivitySnapshot } from '../../core/teams/types.js';
import type { SwarmSnapshot } from '../../core/swarm/types.js';
import type { DreamLiveInsight, DreamReviewEntry, DreamState } from '../../core/dream/types.js';
import { GoalPanel, getEditableGoalItems, goalTargetKey, type GoalEditRequest } from './GoalPanel.js';
import type { GoalSessionSnapshot } from '../../goals/types.js';
import { useTheme } from '../theme/ThemeContext.js';
import { useTranslation } from '../i18n/index.js';
import { getPlanModeManager } from '../../commands/plan.js';
import type { InputBorderStyle } from '../box.js';
import { PLAN_BORDER_COLOR, hexToAnsiRgb } from '../box.js';
import { AxoBuddy, shouldShowAxo } from '../axo/AxoBuddy.js';
import { parseAxoInput, type AxoCommand } from '../axo/axoCommand.js';
import type { AxoUIState } from '../axo/axoState.js';
import { TextBuffer } from '../textBuffer.js';
import { handleTextBufferKey, type KeyHandlerResult } from '../textBufferKeyHandler.js';
import {
  DEFAULT_KEYBINDINGS,
  actionShortcutHint,
  matchesChord,
  normalizeChord,
  parseChord,
  type KeyEvent,
  type ResolvedKeybindings,
} from '../../keybindings/profiles.js';
import {
  getInlineGhostCompletionSuffix,
  getPrimaryHotTipSuggestion,
  getPromptBlockWidth,
  isShiftEnterResidualSequence,
  processImagesInText,
  resolveComposerCursorPosition,
} from '../inputPrompt.js';
import { renderTerminalMarkdown } from '../../core/immediateCommandRouter.js';
import { MarkdownText } from './components/MarkdownText.js';
import { buildFileMentionSuggestions } from '../mentionFilter.js';
import { getContentDisplay } from '../displayUtils.js';
import type { ChatLogMessage } from '../../session/chatLog.js';
import type { ComputerUseStep } from '../../computer/computerUseOutput.js';
import { ComputerUseProgress } from './ComputerUseProgress.js';
import { TypedMessageHistory, type TypedMessageEntry } from '../../session/TypedMessageHistory.js';
import type { TaskListPosition, TurnOutcome } from '../../types.js';
import { formatCompactTokens } from '../../core/agent/AgentFormatter.js';
import type { InteractionMode } from '../../core/agent/InteractionModeController.js';
import { AnnouncementLine } from './AnnouncementLine.js';
import { FeedbackSurveyLine, type FeedbackSurveyState } from './FeedbackSurveyLine.js';
import { IdleTipRow, TipLine } from './TipLine.js';
import {
  DISABLE_SGR_MOUSE_TRACKING,
  ENABLE_SGR_MOUSE_TRACKING,
  REQUEST_CURSOR_POSITION,
  parseCursorPositionReport,
  parseSgrMouseInput,
  resolveComposerClickPosition,
  resolveMouseTargetClick,
  type ComposerOutputLayout,
  type OutputLayout,
  type SgrMouseInput,
} from './mouseInput.js';

/**
 * A pending composer click is only valid while we await the terminal's DSR
 * cursor-position reply. If that reply is delayed beyond this window, a later
 * CPR-shaped report must not reposition the caret from a stale click.
 */
const PENDING_MOUSE_CLICK_EXPIRY_MS = 2_000;

const EMPTY_FILE_SUGGESTIONS: FileMentionSuggestion[] = [];
const EMPTY_SLASH_SUGGESTIONS: SlashCommandSuggestion[] = [];
const EMPTY_SKILL_SUGGESTIONS: SkillSuggestion[] = [];
const EMPTY_TARGET_SUGGESTIONS: MessageTargetSuggestion[] = [];

/**
 * Fixed, theme-independent colors for the status-line mode glyph — these must
 * stay legible on any light/dark theme, so they deliberately bypass useTheme().
 */
const INTERACTION_MODE_GLYPH_COLOR: Record<InteractionMode, string | undefined> = {
  default: undefined,
  plan: PLAN_BORDER_COLOR,
  automode: '#ff6b6b',
  yolo: '#c678dd',
};

function getInteractionModeLabel(mode: InteractionMode): string {
  return mode === 'automode' ? 'AUTO' : mode.toUpperCase();
}

/**
 * Ink's <Text color> prop routes through chalk's color-support auto-detection,
 * which no-ops in non-TTY/low-color environments (including ink-testing-library).
 * The mode glyph must always render its fixed color, so — like PLAN_BORDER_COLOR
 * and SHELL_BORDER_COLOR elsewhere — embed the ANSI escape directly in the text.
 */
function colorizeGlyphText(hex: string, text: string): string {
  return `${hexToAnsiRgb(hex, 'fg')}${text}\x1b[39m`;
}

export type { ActivityItem } from './TaskActivityPanel.js';
export type { FeedbackSurveyState } from './FeedbackSurveyLine.js';

export interface ContextTokenDisplay {
  used: number;
  total: number;
}

export type TurnCompletionStatus = TurnOutcome;

export interface AnnouncementLineState {
  id: string;
  text: string;
  hint: string;
  visible: boolean;
  tone?: 'accent' | 'warning' | 'error';
}

/** A tip rotating beside the idle composer, or an upgrade hint pinned under the status line. */
export interface TipLineState {
  text: string;
  kind: 'tip' | 'upgrade';
}

/** The "Completed in 0m 4s · ↑1.2k ↓40" line a finished turn leaves above the composer. */
export function formatCompletionSummary(stats: { elapsed: string; tokens: string; status?: TurnCompletionStatus }): string {
  const label = stats.status === 'failed' ? 'Failed in' : stats.status === 'interrupted' ? 'Interrupted in'
    : stats.status === 'needs_review' ? 'Needs review after' : 'Completed in';
  return `${label} ${stats.elapsed} · ${stats.tokens}`;
}

/** A slash-command result held in the fixed composer area until the next turn. */
export interface CommandResultState {
  command: string;
  output: string;
}

/**
 * Renderer-side retention limits. The renderer lives for the whole session, so
 * anything appended to its state without a cap grows for hours. These bounds
 * match what the UI can actually draw; older entries are never shown again.
 */
export const MAX_TOOL_OUTPUT_ENTRIES = 50;
export const MAX_VISIBLE_NOTIFICATIONS = 3;

export interface AgentUIState {
  /** Axo, the hidden `~axo` mascot. Absent or disabled means it stays away. */
  axo?: AxoUIState;
  /** How the last turn ended, whether or not it produced a summary row; cleared when the next starts. */
  lastTurnOutcome?: TurnCompletionStatus;
  computerUseSteps?: ComputerUseStep[];
  peerDirectoryVersion?: number;
  workspaceFilesVersion?: number;
  isWorking: boolean;
  status: string;
  elapsed: string;
  tokens: string;
  toolOutputs: ToolOutputItem[];
  expandedToolOutputId?: string;
  liveCommands: LiveCommandEntry[];
  thinking: string | null;
  queuedInstructions: string[];
  queuedInstructionSequences?: number[];
  queuedInstructionMetadata?: Array<PeerInstructionMetadata | undefined>;
  /** User messages displayed in the conversation */
  userMessages: string[];
  /** Completed user/assistant turns displayed in order. */
  chatMessages: ChatLogMessage[];
  /** Background notices displayed outside transcript/static chat history. */
  notifications: string[];
  /** Number of chat messages already committed to terminal scrollback by a previous Ink mount. */
  staticChatMessageOffset: number;
  /** Changes whenever canonical chat history is replaced so Ink Static keys stay unique. */
  chatHistoryEpoch: number;
  currentInput: string;
  peerInputMetadata?: PeerInstructionMetadata;
  peerDraft?: PeerComposerDraft;
  finalResponse: string | null;
  streamingResponse?: string | null;
  /** Completion stats shown after work finishes */
  completionStats: { elapsed: string; tokens: string; status?: TurnCompletionStatus } | null;
  /** Context percentage remaining (0-100) */
  contextPercent?: number;
  /** Current context occupancy and active model context window. */
  contextTokens?: ContextTokenDisplay;
  /** Current LLM provider key (e.g. 'openai', 'openrouter') */
  provider?: string;
  /** Current LLM model name */
  model?: string;
  /** Account plan label shown next to the autohand name (e.g. 'Free', 'Pro', 'Max'). */
  planLabel?: string;
  /** Autohand AI quota meter for the busiest window, e.g. '7d 75%'. */
  usageLabel?: string;
  /** Optional extension points for the fixed status/help lines. */
  lineExtensions?: AgentUILineExtensions;
  /** Built-in status-line settings rendered separately from extension-provided line extensions. */
  configuredLineExtensions?: AgentUILineExtensions;
  /** Runtime slash commands replaced when extensions are enabled or disabled. */
  runtimeSlashCommands?: SlashCommand[];
  /** Runtime keybindings replaced when extensions are enabled or disabled. */
  extensionKeybindings?: ExtensionKeybinding[];
  /** Runtime extension status/help segments kept separate from transient UI extensions. */
  extensionLineExtensions?: AgentUILineExtensions;
  /** Monotonic refresh signal used when lazy suggestion providers resolve. */
  suggestionRefreshId?: number;
  /** Current mutually-exclusive editing interaction mode. */
  interactionMode: InteractionMode;
  /** Whether to show the mode word (PLAN/YOLO/AUTO) next to the glyph in the help line. */
  showModeLabel?: boolean;
  /**
   * Grouped multi-step / multi-agent activity (todo_write + sub-agents).
   * Rendered sticky below the status line and above the composer.
   */
  activityItems?: ActivityItem[];
  /** Live background team state owned by TeamManager. */
  teamActivity?: TeamActivitySnapshot;
  /** Whether the expanded team view is visible. */
  teamPanelVisible: boolean;
  /** Live background swarm state owned by SwarmManager. */
  swarmActivity?: SwarmSnapshot | null;
  /** Whether the expanded swarm panel is visible. */
  swarmPanelVisible?: boolean;
  /** Active tab when opening the expanded swarm panel. */
  swarmPanelTab?: 'roster' | 'board' | 'plan';
  /** Whether background memory consolidation (/dream) is actively running. */
  dreamActive?: boolean;
  /** Active reflection lenses currently running during a dream cycle. */
  dreamLenses?: string[];
  /** Whether the ambient dream screensaver is enabled when idle dreaming runs. */
  dreamScreensaverEnabled?: boolean;
  /** Number of unreviewed dream insights awaiting /dream review. */
  dreamDigestCount?: number;
  /** Whether the interactive dream review panel is visible. */
  dreamReviewVisible?: boolean;
  /** Dream insights currently shown in the interactive review panel. */
  dreamReviewEntries?: DreamReviewEntry[];
  /** Current DreamEngine lifecycle state for the full-screen dream dialog. */
  dreamState?: DreamState;
  /** Live step-by-step dream activity lines. */
  dreamActivityLog?: string[];
  /** Live discovered dream insights during the active/most recent cycle. */
  dreamLiveInsights?: DreamLiveInsight[];
  /** Whether the explicit /dream now full-screen dialog is visible. */
  dreamDialogVisible?: boolean;
  agentRuns?: AgentRunsSnapshot;
  agentRunsPanelVisible: boolean;
  agentRunsSource?: AgentRunSource;
  /** Background lanes of the `cli_lanes` experiment, listed underneath the composer. */
  lanes?: Lane[];
  /** The lane shown in place of main, with its transcript so far. */
  laneView?: LaneViewState;
  /** Live persistent goal state for the current session. */
  goalActivity?: GoalSessionSnapshot;
  /** Whether the expanded persistent goals view is visible. */
  goalPanelVisible: boolean;
  /** Highest-priority active CLI announcement rendered above status. */
  announcement?: AnnouncementLineState;
  /** Optional session survey rendered above status; never takes focus from the composer. */
  feedbackSurvey?: FeedbackSurveyState;
  /** A phone is paired with this session and has claimed the pairing. */
  mobileConnected?: boolean;
  /** Rotating tip while working, or a pinned upgrade hint, rendered under the status line. */
  tip?: TipLineState;
  /** Compact command result placed below the status line instead of transcript history. */
  commandResult?: CommandResultState;
}

export interface AgentUILineExtensions {
  status?: LineExtension;
  help?: LineExtension;
}

export interface AgentUIProps {
  fullScreenTranscript?: FullScreenTranscript;
  state: AgentUIState;
  typedMessageHistory?: TypedMessageHistory;
  /** Optional direct steering shortcut for explicit legacy configurations. */
  onSteer?: (text: string) => void;
  /** Steer a selected queued message, removing it only when accepted. */
  onSteerQueuedInstruction?: (index: number, sequence: number | undefined, originalText: string, text: string) => boolean;
  /** Each status-row spinner frame, so the terminal tab can animate in step. */
  onWorkingSpinnerFrame?: (frame: number) => void;
  /** Select from the queue to steer by default; legacy shortcut mappings remain configurable. */
  enterWhileWorking?: 'select' | 'steer' | 'queue';
  onInstruction: (text: string, metadata?: PeerInstructionMetadata) => void;
  /** `~axo …` typed in the composer; handled locally, never sent as a turn. */
  onAxoCommand?: (command: AxoCommand) => void;
  /** Axo finished its goodbye after `~axo home`. */
  onAxoGone?: () => void;
  peerScopes?: PeerScope[];
  peersProvider?: (scope?: PeerScope) => PeerDescriptor[];
  onPeersRefresh?: (scope?: PeerScope) => Promise<unknown>;
  onPeerMessage?: (input: { to: string; content: string; replyTo?: string }) => Promise<PeerReceipt>;
  onEscape: () => void;
  onCtrlC: () => void;
  /** Dismiss the currently rendered announcement without changing composer input. */
  onDismissAnnouncement?: (id: string) => void;
  /** An option key pressed on an empty composer while the survey is showing. */
  onFeedbackSurveyAnswer?: (id: string, key: string) => void;
  onToggleLiveCommandExpanded?: (id?: string) => void;
  onToggleToolOutputExpanded?: (id?: string) => void;
  /** Toggle the expanded live team view. */
  onToggleTeamPanel?: () => void;
  /** Toggle the expanded live swarm panel (Ctrl+S when swarm active). */
  onToggleSwarmPanel?: () => void;
  onCloseSwarmPanel?: () => void;
  onSwarmCommand?: (command: string) => void;
  onDreamReviewAct?: (entry: DreamReviewEntry) => void;
  onDreamReviewKeep?: (entry: DreamReviewEntry) => void;
  onDreamReviewDismiss?: (entry: DreamReviewEntry) => void;
  onCloseDreamReview?: () => void;
  onDreamDialogReview?: () => void;
  onDreamDialogRunAgain?: () => void;
  onCloseDreamDialog?: () => void;
  onSelectionAction?: (action: SelectionContextAction) => void;
  onUserActivity?: () => void;
  onCloseAgentRunsPanel?: () => void;
  onCancelAgentRun?: (id: string) => void | Promise<unknown>;
  onMessageAgentRun?: (id: string, text: string) => Promise<boolean>;
  /** Show a lane in place of main (`null` returns to main). Lanes are not selectable without it. */
  onSelectLane?: (id: string | null) => void;
  /** Cancel a lane from its view. */
  onCancelLane?: (id: string) => void;
  /** Toggle the expanded persistent goals view. */
  onToggleGoalPanel?: () => void;
  /** Persist a composer edit for an active or queued goal. */
  onEditGoalObjective?: (request: GoalEditRequest) => void | Promise<void>;
  onInputChange?: (input: string, metadata?: PeerInstructionMetadata) => void;
  enableQueueInput?: boolean;
  /** Called when a dragged/dropped image is detected in the input */
  onImageDetected?: (data: Buffer, mimeType: string, filename?: string) => number;
  /** Provider for file list used in @ mention autocomplete */
  filesProvider?: () => string[];
  /** Slash commands for / autocomplete */
  slashCommands?: SlashCommand[];
  /** Provider for skills used in $ mention autocomplete */
  skillsProvider?: () => SkillMentionInfo[];
  /** Actors the user can address with `:alias`: running sub-agents, teammates, peers. */
  messageTargetsProvider?: () => MessageTarget[];
  /** Base path used for shell path completion. Defaults to process.cwd(). */
  workspaceRoot?: string;
  /** Lazy provider for the model-generated empty-input next-prompt suggestion. */
  suggestionProvider?: () => string | undefined;
  /** Legacy resolver accepted for renderer compatibility; `!` input stays free-form. */
  resolveShellSuggestion?: (input: string) => Promise<string | null>;
  /** Optional extension points for the fixed status/help lines. */
  lineExtensions?: AgentUILineExtensions;
  /** Trusted extension shortcuts routed through registered slash commands. */
  extensionKeybindings?: ExtensionKeybinding[];
  /** Replace a queued instruction owned by the renderer. */
  onReplaceQueuedInstruction?: (index: number, text: string, metadata?: PeerInstructionMetadata) => void;
  /** Remove a queued instruction owned by the renderer. */
  onRemoveQueuedInstruction?: (index: number) => void;
  /** Read the canonical interaction mode owned by the agent session. */
  getInteractionMode?: () => InteractionMode;
  /** Cycle the canonical interaction mode and return the selected mode. */
  onCycleInteractionMode?: () => InteractionMode;
  /** Enable click-to-position composer input. */
  mouseComposerCursor?: boolean;
  /** Resolved shortcut profile; defaults to Autohand's own chords. */
  keybindings?: ResolvedKeybindings;
  /** Place the task list above status or directly above the composer. */
  taskListPosition?: TaskListPosition;
}

interface TextBufferKeyInfo {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

/** Chords no extension may take, whichever profile is active. */
const FIXED_RESERVED_KEYBINDINGS = ['ctrl+c', 'ctrl+d', 'ctrl+x', 'ctrl+s', 'ctrl+enter', 'escape', 'enter', 'return'];

/** Normalises an Ink keypress into the shape the keybinding matcher reads. */
export function toInkKeyEvent(input: string, key: InkKey): KeyEvent {
  const name = key.return
    ? 'return'
    : key.tab
      ? 'tab'
      : key.escape
        ? 'escape'
        : key.upArrow
          ? 'up'
          : key.downArrow
            ? 'down'
            : key.leftArrow
              ? 'left'
              : key.rightArrow
                ? 'right'
                : key.backspace
                  ? 'backspace'
                  : key.delete
                    ? 'delete'
                    : input === ' '
                      ? 'space'
                      : undefined;
  return { input, name, ctrl: key.ctrl, shift: key.shift, meta: key.meta };
}

export function isTeamViewShortcut(input: string, key: InkKey): boolean {
  return DEFAULT_KEYBINDINGS.matches('toggleTeamPanel', toInkKeyEvent(input, key));
}

export function isGoalViewShortcut(input: string, key: InkKey): boolean {
  return DEFAULT_KEYBINDINGS.matches('toggleGoals', toInkKeyEvent(input, key));
}

export function matchesExtensionKeybinding(
  input: string,
  key: InkKey,
  binding: Pick<ExtensionKeybinding, 'key' | 'command'>,
  reserved: ReadonlySet<string> = DEFAULT_KEYBINDINGS.reservedChords(),
): boolean {
  const chord = parseChord(binding.key);
  if (!chord) {
    return false;
  }
  const normalized = normalizeChord(chord);
  if (reserved.has(normalized) || FIXED_RESERVED_KEYBINDINGS.includes(normalized)) {
    return false;
  }
  return matchesChord(chord, toInkKeyEvent(input, key));
}

const INK_TEXTBUFFER_VIEWPORT_HEIGHT = 10;
/** Debounce delay for image detection after input changes (ms) */
const INK_IMAGE_SCAN_DELAY_MS = 150;
const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';
const INK_HOME_KEY_INPUTS = new Set(['\x1b[H', '\x1bOH', '\x1b[1~', '\x1b[7~']);
const INK_END_KEY_INPUTS = new Set(['\x1b[F', '\x1bOF', '\x1b[4~', '\x1b[8~']);

export interface ChatHistoryItem {
  index: number;
  key: string;
  message: ChatLogMessage;
}

export interface FullScreenHistory {
  messages: FullScreenMessage[];
  detailsIndexById: Map<string, number>;
}

export interface FullScreenTailInput {
  liveCommandItems: readonly LiveCommandEntry[];
  thinking: string | null;
  isWorking: boolean;
  streamingResponse?: string | null;
  chatIncludesFinalResponse: boolean;
  finalResponse: string | null;
  computerUseSteps?: readonly ComputerUseStep[];
  notifications: readonly string[];
}

const EMPTY_FULL_SCREEN_DETAILS_IDS = new Map<string, string>();
const EMPTY_FULL_SCREEN_MESSAGES: FullScreenMessage[] = [];
const EMPTY_FULL_SCREEN_HISTORY: FullScreenHistory = {
  messages: EMPTY_FULL_SCREEN_MESSAGES,
  detailsIndexById: new Map<string, number>(),
};

export function buildFullScreenDetailsIds(
  toolOutputItems: readonly ToolOutputItem[],
): Map<string, string> {
  const detailsIds = new Map<string, string>();
  for (const item of toolOutputItems) {
    if (item.type !== 'batch' && item.expandedOutput) {
      detailsIds.set(`${item.tool}\u0000${item.expandedOutput}`, item.id);
    }
  }
  return detailsIds;
}

export function buildFullScreenHistory(params: {
  chatHistoryItems: readonly ChatHistoryItem[];
  chatIncludesToolOutput: boolean;
  toolOutputItems: readonly ToolOutputItem[];
  detailsIds: ReadonlyMap<string, string>;
  expandableChatMessages: WeakMap<ChatLogMessage, FullScreenMessage>;
}): FullScreenHistory {
  const {
    chatHistoryItems,
    chatIncludesToolOutput,
    toolOutputItems,
    detailsIds,
    expandableChatMessages,
  } = params;
  const messages: FullScreenMessage[] = [];
  const detailsIndexById = new Map<string, number>();

  for (const { message } of chatHistoryItems) {
    const detailsId = message.role === 'tool' && message.expandedOutput
      ? detailsIds.get(`${message.tool}\u0000${message.expandedOutput}`)
      : undefined;
    let entry: FullScreenMessage;
    if (!detailsId) {
      entry = message;
    } else {
      const known = expandableChatMessages.get(message);
      if (known?.detailsId === detailsId) {
        entry = known;
      } else {
        entry = { ...message, detailsId };
        expandableChatMessages.set(message, entry);
      }
    }
    const index = messages.length;
    messages.push(entry);
    if (entry.detailsId !== undefined) {
      detailsIndexById.set(entry.detailsId, index);
    }
  }

  if (!chatIncludesToolOutput) {
    for (const item of toolOutputItems) {
      const entry: FullScreenMessage = item.type === 'batch'
        ? { role: 'tool_batch', content: '', groups: item.groups, success: item.allSuccess }
        : {
            role: 'tool',
            tool: item.tool,
            content: item.output,
            success: item.success,
            ...(item.interrupted ? { interrupted: true } : {}),
            ...(item.expandedOutput ? { detailsId: item.id } : {}),
          };
      const index = messages.length;
      messages.push(entry);
      if (entry.detailsId !== undefined) {
        detailsIndexById.set(entry.detailsId, index);
      }
    }
  }

  return { messages, detailsIndexById };
}

export function buildFullScreenTail(input: FullScreenTailInput): FullScreenMessage[] {
  const messages: FullScreenMessage[] = [];
  for (const item of input.liveCommandItems) {
    const { stdoutView, stderrView } = getLiveCommandViews(item);
    const output = [...stdoutView.lines, ...(stderrView.lines.length > 0 ? ['stderr', ...stderrView.lines] : [])];
    const hint = item.isExpanded ? 'Ctrl+O collapse' : 'Ctrl+O expand';
    messages.push({
      role: 'tool_call',
      tool: `Running ${item.command}`,
      detailsId: item.id,
      content: [hint, ...(output.length > 0 ? output : ['No output yet'])].join('\n'),
    });
  }
  if (input.thinking) {
    messages.push({ role: 'thinking', content: input.thinking });
  }
  if (input.isWorking && input.streamingResponse) {
    messages.push({ role: 'assistant', content: input.streamingResponse });
  }
  if (!input.chatIncludesFinalResponse && !input.isWorking && input.finalResponse) {
    messages.push({ role: 'assistant', content: input.finalResponse });
  }
  if (input.computerUseSteps?.length) {
    messages.push({ role: 'tool', tool: 'computer_use', content: JSON.stringify(input.computerUseSteps) });
  }
  for (const notification of input.notifications) {
    messages.push({ role: 'notification', content: notification });
  }
  return messages;
}

export function assembleFullScreenMessages(
  history: FullScreenHistory,
  tail: readonly FullScreenMessage[],
  expandedDetailsMessage: FullScreenMessage | undefined,
): FullScreenMessage[] {
  if (tail.length === 0 && !expandedDetailsMessage) {
    return history.messages;
  }
  const messages = tail.length > 0
    ? [...history.messages, ...tail]
    : [...history.messages];
  if (expandedDetailsMessage) {
    // Details take the place of the result they belong to, so opening and closing them leaves
    // the rest of the transcript where the reader had it.
    const targetId = expandedDetailsMessage.detailsId;
    let index = -1;
    if (targetId !== undefined) {
      for (let i = tail.length - 1; i >= 0; i--) {
        if (tail[i]?.detailsId === targetId) {
          index = history.messages.length + i;
          break;
        }
      }
      if (index < 0) {
        index = history.detailsIndexById.get(targetId) ?? -1;
      }
    } else {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.detailsId === undefined) {
          index = i;
          break;
        }
      }
    }
    if (index >= 0) {
      messages[index] = expandedDetailsMessage;
    } else {
      messages.push(expandedDetailsMessage);
    }
  }
  return messages;
}

interface MarkdownDiffSegment {
  type: 'text' | 'diff';
  content: string;
}

const DIFF_FENCE_RE = /^```[ \t]*(?:diff|patch)[^\n]*\r?\n([\s\S]*?)^```[ \t]*$/gim;
const GIT_INDEX_RE = /^index [0-9a-f]{4,}\.\.[0-9a-f]{4,}(?: [0-7]{6})?$/i;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

function hasFileHeaderPair(lines: string[], index: number): boolean {
  return /^---\s+/.test(lines[index] ?? '') && /^\+\+\+\s+/.test(lines[index + 1] ?? '');
}

function isRawDiffStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (line.startsWith('diff --git ')) {
    return true;
  }
  if (GIT_INDEX_RE.test(line)) {
    return lines.slice(index + 1, index + 5).some((candidate, offset) =>
      /^---\s+/.test(candidate) && /^\+\+\+\s+/.test(lines[index + 2 + offset] ?? '')
    );
  }
  if (hasFileHeaderPair(lines, index)) {
    return true;
  }
  if (HUNK_HEADER_RE.test(line)) {
    return true;
  }
  return false;
}

function isRawDiffContinuation(line: string): boolean {
  return line === '' ||
    line.startsWith('diff --git ') ||
    GIT_INDEX_RE.test(line) ||
    /^---\s+/.test(line) ||
    /^\+\+\+\s+/.test(line) ||
    HUNK_HEADER_RE.test(line) ||
    line.startsWith('+') ||
    line.startsWith('-') ||
    line.startsWith(' ') ||
    line.startsWith('\\ No newline');
}

function splitRawDiffSegments(content: string): MarkdownDiffSegment[] {
  const lines = content.split(/\r?\n/);
  const segments: MarkdownDiffSegment[] = [];
  let textLines: string[] = [];
  let index = 0;

  const flushText = (): void => {
    if (textLines.length > 0) {
      segments.push({ type: 'text', content: textLines.join('\n') });
      textLines = [];
    }
  };

  while (index < lines.length) {
    if (!isRawDiffStart(lines, index)) {
      textLines.push(lines[index] ?? '');
      index += 1;
      continue;
    }

    flushText();
    const diffLines: string[] = [];
    while (index < lines.length && isRawDiffContinuation(lines[index] ?? '')) {
      diffLines.push(lines[index] ?? '');
      index += 1;
    }
    segments.push({ type: 'diff', content: diffLines.join('\n').trimEnd() });
  }

  flushText();
  return segments;
}

export function splitMarkdownDiffFences(content: string): MarkdownDiffSegment[] {
  const segments: MarkdownDiffSegment[] = [];
  let cursor = 0;

  for (const match of content.matchAll(DIFF_FENCE_RE)) {
    const start = match.index ?? 0;
    const before = content.slice(cursor, start);
    if (before) {
      segments.push(...splitRawDiffSegments(before));
    }
    segments.push({ type: 'diff', content: (match[1] ?? '').trimEnd() });
    cursor = start + match[0].length;
  }

  const after = content.slice(cursor);
  if (after) {
    segments.push(...splitRawDiffSegments(after));
  }

  return segments.length > 0 ? segments : [{ type: 'text', content }];
}

export interface InkPasteState {
  isInPaste: boolean;
  buffer: string;
  hiddenContent: string | null;
  hiddenPastes?: Array<{ visual: string; actual: string }>;
  hiddenPlaceholder?: string | null;
}

export interface InkPasteConsumeResult {
  handled: boolean;
  completedText?: string;
}

function getInkTextBufferViewportWidth(columns: number | undefined): number {
  return Math.max(1, getPromptBlockWidth(columns) - 4);
}

function mapInkKeyToTextBufferKey(input: string, key: InkKey): TextBufferKeyInfo {
  let name: string | undefined;

  if (key.leftArrow) {
    name = 'left';
  } else if (key.rightArrow) {
    name = 'right';
  } else if (key.upArrow) {
    name = 'up';
  } else if (key.downArrow) {
    name = 'down';
  } else if (key.return) {
    name = 'return';
  } else if (key.backspace) {
    name = 'backspace';
  } else if (input === '\x7f' || input === '\b') {
    name = 'backspace';
  } else if (key.delete) {
    name = 'delete';
  } else if (input === '\x1b[3~') {
    name = 'delete';
  } else if (key.tab) {
    name = 'tab';
  } else if (INK_HOME_KEY_INPUTS.has(input)) {
    name = 'home';
  } else if (INK_END_KEY_INPUTS.has(input)) {
    name = 'end';
  } else if (key.ctrl && input === 'a') {
    name = 'a';
  } else if (key.ctrl && input === 'e') {
    name = 'e';
  }

  return {
    name,
    ctrl: key.ctrl,
    meta: key.meta,
    shift: key.shift,
    sequence: input,
  };
}

export function getTextBufferCursorOffset(buffer: TextBuffer): number {
  return buffer.getCursorOffset();
}

const COMPOSER_TRIGGER_CHARS = new Set(['/', '@', '$', '!', '#', ':']);
/** How often a `$` typed before skills loaded is re-checked while they stay absent. */
const SKILL_RECHECK_INTERVAL_MS = 250;
const SKILL_RECHECK_MAX_MS = 30_000;
const INVISIBLE_OR_WHITESPACE_RE = /[\s\u200B-\u200D\uFEFF]/u;

function compactComposerTriggerText(text: string): string {
  return Array.from(text)
    .filter(char => !INVISIBLE_OR_WHITESPACE_RE.test(char))
    .join('');
}

export function isBareComposerTrigger(text: string, cursorOffset = text.length): boolean {
  const compactText = compactComposerTriggerText(text);
  if (compactText.length !== 1 || !COMPOSER_TRIGGER_CHARS.has(compactText)) {
    return false;
  }

  const compactBeforeCursor = compactComposerTriggerText(text.slice(0, cursorOffset));
  return compactBeforeCursor === compactText;
}

export function clearBareComposerTrigger(buffer: TextBuffer): boolean {
  if (!isBareComposerTrigger(buffer.getText(), getTextBufferCursorOffset(buffer))) {
    return false;
  }

  buffer.setText('');
  return true;
}

function isForwardDeleteKey(input: string, key: InkKey): boolean {
  return key.delete || input === '\x1b[3~';
}

/**
 * Ink reports a read as one input event and only flags Enter when the read is exactly "\r".
 * A busy terminal can combine Enter with the end of a draft or the start of the next one.
 * Split only a single edge Enter. Leave multiline input and escape sequences intact.
 */
export function splitTypedAheadEnter(input: string, key: InkKey): string | null {
  if (key.ctrl || key.meta || key.shift || key.return || input.length < 2) return null;
  const enterFirst = input.startsWith('\r');
  if (!enterFirst && !input.endsWith('\r')) return null;
  const text = enterFirst ? input.slice(1) : input.slice(0, -1);
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/u.test(text) ? null : text;
}

export function consumeInkBracketedPasteInput(
  input: string,
  pasteState: InkPasteState
): InkPasteConsumeResult {
  if (!input) {
    return { handled: false };
  }

  if (pasteState.isInPaste) {
    const endIndex = input.indexOf(BRACKETED_PASTE_END);
    if (endIndex === -1) {
      pasteState.buffer += input;
      return { handled: true };
    }

    const completedText = pasteState.buffer + input.slice(0, endIndex);
    pasteState.isInPaste = false;
    pasteState.buffer = '';
    return { handled: true, completedText };
  }

  const startIndex = input.indexOf(BRACKETED_PASTE_START);
  if (startIndex === -1) {
    return { handled: false };
  }

  const pasteStart = startIndex + BRACKETED_PASTE_START.length;
  const afterStart = input.slice(pasteStart);
  const endIndex = afterStart.indexOf(BRACKETED_PASTE_END);
  if (endIndex === -1) {
    pasteState.isInPaste = true;
    pasteState.buffer = afterStart;
    return { handled: true };
  }

  return {
    handled: true,
    completedText: afterStart.slice(0, endIndex),
  };
}

export function storeInkHiddenPaste(
  pasteState: InkPasteState,
  visual: string,
  actual: string
): void {
  pasteState.hiddenContent = actual;
  pasteState.hiddenPlaceholder = visual;
  pasteState.hiddenPastes = [...(pasteState.hiddenPastes ?? []), { visual, actual }];
}

export function clearInkHiddenPastes(pasteState: InkPasteState): void {
  pasteState.hiddenContent = null;
  delete pasteState.hiddenPlaceholder;
  pasteState.hiddenPastes = [];
}

export function resolveInkHiddenPastes(text: string, pasteState: InkPasteState): string {
  let resolved = text;

  for (const paste of pasteState.hiddenPastes ?? []) {
    resolved = resolved.replace(paste.visual, paste.actual);
  }

  return resolved;
}

export function resolveInkComposerSubmitText(
  visibleText: string,
  pasteState: Pick<InkPasteState, 'hiddenContent' | 'hiddenPlaceholder'>
): string {
  const { hiddenContent, hiddenPlaceholder } = pasteState;
  if (!hiddenContent || !hiddenPlaceholder || !visibleText.includes(hiddenPlaceholder)) {
    return visibleText;
  }

  return visibleText.replace(hiddenPlaceholder, hiddenContent);
}

export function arePeerMetadataEqual(
  a?: PeerInstructionMetadata,
  b?: PeerInstructionMetadata,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.peerScope !== b.peerScope || a.peerReplyTo !== b.peerReplyTo) return false;
  if (a.peerReferences.length !== b.peerReferences.length) return false;
  for (let i = 0; i < a.peerReferences.length; i++) {
    const left = a.peerReferences[i]!;
    const right = b.peerReferences[i]!;
    if (
      left.peerId !== right.peerId
      || left.instanceId !== right.instanceId
      || left.runId !== right.runId
      || left.alias !== right.alias
      || left.start !== right.start
      || left.end !== right.end
    ) {
      return false;
    }
  }
  return true;
}

export function clearInkComposerInputForSubmit(
  buffer: TextBuffer,
  pasteState: InkPasteState,
  options: {
    setInput: (value: string) => void;
    setCursorOffset: (value: number) => void;
    onInputChange?: (value: string) => void;
    clearPendingInputSync?: () => void;
  }
): void {
  buffer.setText('');
  clearInkHiddenPastes(pasteState);
  options.clearPendingInputSync?.();
  options.setInput('');
  options.setCursorOffset(0);
  options.onInputChange?.('');
}

export function isShiftEnterKey(input: string, key: InkKey): boolean {
  return (key.return && key.shift === true) || isShiftEnterResidualSequence(input);
}

export function handleInkTextBufferInput(
  buffer: TextBuffer,
  input: string,
  key: InkKey,
  keybindings: ResolvedKeybindings = DEFAULT_KEYBINDINGS,
): KeyHandlerResult {
  if (isShiftEnterResidualSequence(input) || keybindings.matches('newline', toInkKeyEvent(input, key))) {
    buffer.insert('\n');
    return 'handled';
  }

  if (isForwardDeleteKey(input, key) && clearBareComposerTrigger(buffer)) {
    return 'handled';
  }

  return handleTextBufferKey(buffer, input, mapInkKeyToTextBufferKey(input, key));
}

export function getComposerHelpLine(
  _isWorking: boolean,
  providerDisplay: string,
  contextDisplay: string | ContextTokenDisplay,
  commandHint: string,
  lineExtension?: LineExtension,
  usageLabel?: string,
): string {
  const contextText = typeof contextDisplay === 'string'
    ? contextDisplay
    : formatContextTokenDisplay(contextDisplay);
  const defaultSegments: LineSegment[] = [
    { id: 'provider', text: providerDisplay },
    { id: 'usage', text: usageLabel ?? '' },
    { id: 'context', text: contextText },
    { id: 'command-hint', text: commandHint },
  ];

  return formatLineSegments(defaultSegments, lineExtension);
}

function formatContextTokenDisplay(contextTokens: ContextTokenDisplay): string {
  if (!Number.isFinite(contextTokens.total) || contextTokens.total <= 0) {
    return '';
  }

  const used = Math.max(0, contextTokens.used);
  const ratio = Math.max(0, Math.min(used / contextTokens.total, 1));
  return `context: ${(ratio * 100).toFixed(1)}% (${formatCompactTokens(used)}/${formatCompactTokens(contextTokens.total)})`;
}

/**
 * Check if text potentially contains an image path (quick heuristic).
 * Mirrors the logic from inputPrompt.ts.
 */
function hasPotentialImagePath(text: string): boolean {
  const imageExtPattern = /\.(png|jpg|jpeg|gif|webp)$/i;
  // Check for quoted paths, escaped paths, or simple paths
  if (imageExtPattern.test(text)) {
    return true;
  }
  if (/["'].*\.(png|jpg|jpeg|gif|webp)["']/i.test(text)) {
    return true;
  }
  return false;
}

function normalizeComposerSuggestionCandidate(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ');
}

function matchesCurrentAssistantResponseSuggestion(
  suggestion: string,
  state: AgentUIState
): boolean {
  const normalizedSuggestion = normalizeComposerSuggestionCandidate(suggestion);
  if (!normalizedSuggestion) {
    return false;
  }

  const assistantCandidates = [
    state.finalResponse,
    ...state.chatMessages
      .filter((message) => message.role === 'assistant')
      .map((message) => message.content),
  ];

  return assistantCandidates.some((candidate) => {
    const normalizedCandidate = normalizeComposerSuggestionCandidate(candidate);
    if (!normalizedCandidate) {
      return false;
    }
    if (normalizedSuggestion === normalizedCandidate) {
      return true;
    }
    if (normalizedSuggestion.endsWith('\u2026')) {
      return normalizedCandidate.startsWith(normalizedSuggestion.slice(0, -1));
    }
    return false;
  });
}

export function AgentUI({
  state,
  typedMessageHistory,
  onInstruction,
  onAxoCommand,
  onAxoGone,
  onSteer,
  onSteerQueuedInstruction,
  onWorkingSpinnerFrame,
  onEscape,
  onCtrlC,
  onDismissAnnouncement,
  onFeedbackSurveyAnswer,
  onToggleLiveCommandExpanded,
  onToggleToolOutputExpanded,
  onToggleTeamPanel,
  onToggleSwarmPanel,
  onCloseSwarmPanel,
  onSwarmCommand,
  onDreamReviewAct,
  onDreamReviewKeep,
  onDreamReviewDismiss,
  onCloseDreamReview,
  onDreamDialogReview,
  onDreamDialogRunAgain,
  onCloseDreamDialog,
  onSelectionAction,
  onUserActivity,
  onCloseAgentRunsPanel,
  onCancelAgentRun,
  onSelectLane,
  onCancelLane,
  onMessageAgentRun,
  onToggleGoalPanel,
  onEditGoalObjective,
  onInputChange,
  enableQueueInput = true,
  enterWhileWorking = 'select',
  onImageDetected,
  filesProvider,
  slashCommands: slashCommandProps,
  skillsProvider,
  messageTargetsProvider,
  peerScopes,
  peersProvider,
  onPeersRefresh,
  onPeerMessage,
  workspaceRoot,
  suggestionProvider,
  lineExtensions,
  extensionKeybindings: extensionKeybindingProps = [],
  onReplaceQueuedInstruction,
  onRemoveQueuedInstruction,
  getInteractionMode,
  onCycleInteractionMode,
  fullScreenTranscript,
  mouseComposerCursor = false,
  keybindings = DEFAULT_KEYBINDINGS,
  taskListPosition = 'above-composer',
}: AgentUIProps) {
  const { stdout } = useStdout();
  const [, redrawFullScreen] = useState(0);
  const fullScreenOwnsMouse = Boolean(fullScreenTranscript) && mouseComposerCursor;
  useEffect(() => {
    if (!fullScreenOwnsMouse || !stdout.isTTY) return;
    stdout.write(ENABLE_SGR_MOUSE_TRACKING);
    return () => {
      stdout.write(DISABLE_SGR_MOUSE_TRACKING);
    };
  }, [fullScreenOwnsMouse, stdout]);
  const fullScreenKeys = useRef(false);
  const transcriptDragRef = useRef(false);
  const lastDragPosRef = useRef<{ viewRow: number; column: number } | null>(null);
  const dragScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopDragAutoScroll = useCallback(() => {
    if (dragScrollTimerRef.current !== null) {
      clearInterval(dragScrollTimerRef.current);
      dragScrollTimerRef.current = null;
    }
  }, []);
  useEffect(() => stopDragAutoScroll, [stopDragAutoScroll]);
  const [selectionMenuText, setSelectionMenuText] = useState<string | null>(null);
  const selectionMenuOpen = selectionMenuText !== null;
  const teamViewVisible = state.teamPanelVisible && Boolean(state.teamActivity?.team);
  const swarmViewVisible = Boolean(state.swarmPanelVisible && state.swarmActivity?.active);
  const dreamReviewOpen = Boolean(state.dreamReviewVisible);
  const dreamDialogOpen = Boolean(state.dreamDialogVisible);
  fullScreenKeys.current = Boolean(fullScreenTranscript) && !state.agentRunsPanelVisible && !teamViewVisible && !swarmViewVisible && !dreamReviewOpen && !dreamDialogOpen && !selectionMenuOpen;
  const { colors } = useTheme();
  const { t } = useTranslation();
  const slashCommands = state.runtimeSlashCommands ?? slashCommandProps;
  const extensionKeybindings = state.extensionKeybindings ?? extensionKeybindingProps;
  const [input, setInput] = useState(state.currentInput || '');
  const [cursorOffset, setCursorOffset] = useState((state.currentInput || '').length);
  const [inputHistory] = useState(() => typedMessageHistory ?? new TypedMessageHistory());
  const historyNavigationRef = useRef<{
    entries: readonly TypedMessageEntry[];
    index: number;
    draft: string;
    row: number;
    col: number;
    hiddenContent: string | null;
    hiddenPastes: InkPasteState['hiddenPastes'];
    peerMetadata: PeerInstructionMetadata;
  } | null>(null);
  useEffect(() => { void inputHistory.refresh().catch(() => {}); }, [inputHistory]);
  const [isReadingHistory, setIsReadingHistory] = useState(false);
  const readingHistoryRef = useRef(false);
  const [ctrlCCount, setCtrlCCount] = useState(0);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>(
    getInteractionMode?.() ?? state.interactionMode ?? 'default'
  );
  const [queueSelectionIndex, setQueueSelectionIndex] = useState<number | null>(null);
  const [editingQueueIndex, setEditingQueueIndex] = useState<number | null>(null);
  const [goalSelectionKey, setGoalSelectionKey] = useState<string | null>(null);
  const [editingGoal, setEditingGoal] = useState<GoalEditRequest | null>(null);
  const goalItems = useMemo(() => getEditableGoalItems(state.goalActivity), [state.goalActivity]);
  const selectedGoalPosition = goalItems.findIndex((item) => goalTargetKey(item) === goalSelectionKey);
  const goalSelectionIndex = selectedGoalPosition < 0 ? null : selectedGoalPosition;
  const editedGoalUnavailable = editingGoal !== null && !goalItems.some((item) => goalTargetKey(item) === goalTargetKey(editingGoal));
  
  // File mention autocomplete state
  const [fileMentionSuggestions, setFileMentionSuggestions] = useState<FileMentionSuggestion[]>(EMPTY_FILE_SUGGESTIONS);
  const [fileMentionActiveIndex, setFileMentionActiveIndex] = useState(0);
  const [fileMentionVisible, setFileMentionVisible] = useState(false);
  const fileMentionStartIndexRef = useRef<number | null>(null);

  // Slash command autocomplete state
  const [slashSuggestions, setSlashSuggestions] = useState<SlashCommandSuggestion[]>(EMPTY_SLASH_SUGGESTIONS);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashVisible, setSlashVisible] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const slashStartIndexRef = useRef<number | null>(null);
  const slashFullMatchRef = useRef<string | null>(null);

  // Skill ($) mention autocomplete state
  const [skillSuggestions, setSkillSuggestions] = useState<SkillSuggestion[]>(EMPTY_SKILL_SUGGESTIONS);
  const [skillActiveIndex, setSkillActiveIndex] = useState(0);
  const [skillVisible, setSkillVisible] = useState(false);
  const skillStartIndexRef = useRef<number | null>(null);
  // Message target (:) mention autocomplete state
  const [targetSuggestions, setTargetSuggestions] = useState<MessageTargetSuggestion[]>(EMPTY_TARGET_SUGGESTIONS);
  const [targetActiveIndex, setTargetActiveIndex] = useState(0);
  const [targetVisible, setTargetVisible] = useState(false);
  const targetStartIndexRef = useRef<number | null>(null);
  const textBufferRef = useRef<TextBuffer>(
    new TextBuffer(
      getInkTextBufferViewportWidth(process.stdout.columns),
      INK_TEXTBUFFER_VIEWPORT_HEIGHT,
      state.currentInput || undefined
    )
  );

  // Track the last processed input to avoid re-processing the same text
  const lastProcessedInputRef = useRef<string>('');
  // Debounce timer for image scanning
  const imageScanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Paste state tracking for bracketed paste mode
  const pasteStateRef = useRef<InkPasteState>({
    isInPaste: false,
    buffer: '',
    hiddenContent: null,
    hiddenPastes: [],
  });

  // Refs for stable input handler access — prevents useInput re-registration
  // on every render while keeping handler logic up-to-date.
  const inputRef = useRef(input);
  inputRef.current = input;
  const composerLayoutRef = useRef<ComposerOutputLayout | null>(null);
  const liveCommandLayoutsRef = useRef(new Map<string, OutputLayout>());
  const goalRowLayoutsRef = useRef(new Map<string, OutputLayout>());
  const laneNavigation = useLaneNavigation({ lanes: state.lanes, viewing: state.laneView?.lane, onSelectLane, onCancelLane });
  const laneNavigationRef = useRef<LaneNavigation>(laneNavigation);
  laneNavigationRef.current = laneNavigation;
  const pendingMouseClickRef = useRef<{ input: SgrMouseInput; at: number } | null>(null);
  const handleComposerLayoutChange = useCallback((layout: ComposerOutputLayout | null) => {
    composerLayoutRef.current = layout;
  }, []);
  const handleLiveCommandLayoutChange = useCallback((id: string, layout: OutputLayout | null) => {
    if (layout) {
      liveCommandLayoutsRef.current.set(id, layout);
    } else {
      liveCommandLayoutsRef.current.delete(id);
    }
  }, []);
  const handleGoalRowLayoutChange = useCallback((target: GoalEditRequest, layout: OutputLayout | null) => {
    const key = `${target.kind}:${target.id}`;
    if (layout) {
      goalRowLayoutsRef.current.set(key, layout);
    } else {
      goalRowLayoutsRef.current.delete(key);
    }
  }, []);
  const cursorOffsetRef = useRef(cursorOffset);
  cursorOffsetRef.current = cursorOffset;
  const fileMentionVisibleRef = useRef(fileMentionVisible);
  fileMentionVisibleRef.current = fileMentionVisible;
  const fileMentionSuggestionsRef = useRef(fileMentionSuggestions);
  fileMentionSuggestionsRef.current = fileMentionSuggestions;
  const fileMentionActiveIndexRef = useRef(fileMentionActiveIndex);
  fileMentionActiveIndexRef.current = fileMentionActiveIndex;
  const isWorkingRef = useRef(state.isWorking);
  isWorkingRef.current = state.isWorking;
  const liveCommandsRef = useRef(state.liveCommands);
  liveCommandsRef.current = state.liveCommands;
  const enableQueueInputRef = useRef(enableQueueInput);
  enableQueueInputRef.current = enableQueueInput;
  const enterWhileWorkingRef = useRef(enterWhileWorking);
  enterWhileWorkingRef.current = enterWhileWorking;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onCtrlCRef = useRef(onCtrlC);
  onCtrlCRef.current = onCtrlC;
  const keybindingsRef = useRef(keybindings);
  keybindingsRef.current = keybindings;
  const onDismissAnnouncementRef = useRef(onDismissAnnouncement);
  onDismissAnnouncementRef.current = onDismissAnnouncement;
  const announcementRef = useRef(state.announcement);
  announcementRef.current = state.announcement;
  const onFeedbackSurveyAnswerRef = useRef(onFeedbackSurveyAnswer);
  onFeedbackSurveyAnswerRef.current = onFeedbackSurveyAnswer;
  const feedbackSurveyRef = useRef(state.feedbackSurvey);
  feedbackSurveyRef.current = state.feedbackSurvey;
  const onToggleLiveCommandExpandedRef = useRef(onToggleLiveCommandExpanded);
  onToggleLiveCommandExpandedRef.current = onToggleLiveCommandExpanded;
  const onToggleToolOutputExpandedRef = useRef(onToggleToolOutputExpanded);
  onToggleToolOutputExpandedRef.current = onToggleToolOutputExpanded;
  const onToggleTeamPanelRef = useRef(onToggleTeamPanel);
  onToggleTeamPanelRef.current = onToggleTeamPanel;
  const onToggleSwarmPanelRef = useRef(onToggleSwarmPanel);
  onToggleSwarmPanelRef.current = onToggleSwarmPanel;
  const swarmActiveRef = useRef(Boolean(state.swarmActivity?.active));
  swarmActiveRef.current = Boolean(state.swarmActivity?.active);
  const onToggleGoalPanelRef = useRef(onToggleGoalPanel);
  onToggleGoalPanelRef.current = onToggleGoalPanel;
  const onEditGoalObjectiveRef = useRef(onEditGoalObjective);
  onEditGoalObjectiveRef.current = onEditGoalObjective;
  const onInstructionRef = useRef(onInstruction);
  const onAxoCommandRef = useRef(onAxoCommand);
  onAxoCommandRef.current = onAxoCommand;
  const onSteerRef = useRef(onSteer);
  onSteerRef.current = onSteer;
  const onSteerQueuedInstructionRef = useRef(onSteerQueuedInstruction);
  onSteerQueuedInstructionRef.current = onSteerQueuedInstruction;
  onInstructionRef.current = onInstruction;
  const onInputChangeRef = useRef(onInputChange);
  onInputChangeRef.current = onInputChange;
  const onReplaceQueuedInstructionRef = useRef(onReplaceQueuedInstruction);
  onReplaceQueuedInstructionRef.current = onReplaceQueuedInstruction;
  const onRemoveQueuedInstructionRef = useRef(onRemoveQueuedInstruction);
  onRemoveQueuedInstructionRef.current = onRemoveQueuedInstruction;
  const getInteractionModeRef = useRef(getInteractionMode);
  getInteractionModeRef.current = getInteractionMode;
  const onCycleInteractionModeRef = useRef(onCycleInteractionMode);
  onCycleInteractionModeRef.current = onCycleInteractionMode;
  const queuedInstructionsRef = useRef(state.queuedInstructions);
  queuedInstructionsRef.current = state.queuedInstructions;
  const queuedInstructionSequencesRef = useRef(state.queuedInstructionSequences);
  queuedInstructionSequencesRef.current = state.queuedInstructionSequences;
  const queuedInstructionMetadataRef = useRef(state.queuedInstructionMetadata);
  queuedInstructionMetadataRef.current = state.queuedInstructionMetadata;
  const queueSelectionIndexRef = useRef(queueSelectionIndex);
  queueSelectionIndexRef.current = queueSelectionIndex;
  const editingQueueIndexRef = useRef(editingQueueIndex);
  editingQueueIndexRef.current = editingQueueIndex;
  const editingQueueIdentityRef = useRef<{ sequence: number | undefined; text: string } | null>(null);
  const goalSelectionIndexRef = useRef(goalSelectionIndex);
  goalSelectionIndexRef.current = goalSelectionIndex;
  const editingGoalRef = useRef(editingGoal);
  editingGoalRef.current = editingGoal;
  const goalItemsRef = useRef(goalItems);
  goalItemsRef.current = goalItems;
  const setGoalSelectionIndex = useCallback((index: number | null) => {
    const target = index === null ? undefined : goalItemsRef.current[index];
    setGoalSelectionKey(target ? goalTargetKey(target) : null);
  }, []);
  const goalPanelVisibleRef = useRef(state.goalPanelVisible);
  goalPanelVisibleRef.current = state.goalPanelVisible;
  const onImageDetectedRef = useRef(onImageDetected);
  onImageDetectedRef.current = onImageDetected;
  const filesProviderRef = useRef(filesProvider);
  filesProviderRef.current = filesProvider;
  const slashCommandsRef = useRef(slashCommands);
  slashCommandsRef.current = slashCommands;
  const extensionKeybindingsRef = useRef(extensionKeybindings);
  extensionKeybindingsRef.current = extensionKeybindings;
  const slashVisibleRef = useRef(slashVisible);
  slashVisibleRef.current = slashVisible;
  const slashSuggestionsRef = useRef(slashSuggestions);
  slashSuggestionsRef.current = slashSuggestions;
  const slashActiveIndexRef = useRef(slashActiveIndex);
  slashActiveIndexRef.current = slashActiveIndex;
  // Enter on a bare registered command runs it even while its subcommands are
  // listed for discovery; only arrow navigation turns Enter into "accept".
  const slashNavigatedRef = useRef(false);
  const showShortcutsRef = useRef(showShortcuts);
  showShortcutsRef.current = showShortcuts;
  const skillsProviderRef = useRef(skillsProvider);
  skillsProviderRef.current = skillsProvider;
  const workspaceRootRef = useRef(workspaceRoot);
  workspaceRootRef.current = workspaceRoot;
  const suggestionProviderRef = useRef(suggestionProvider);
  suggestionProviderRef.current = suggestionProvider;
  const skillVisibleRef = useRef(skillVisible);
  skillVisibleRef.current = skillVisible;
  const skillSuggestionsRef = useRef(skillSuggestions);
  skillSuggestionsRef.current = skillSuggestions;
  const skillActiveIndexRef = useRef(skillActiveIndex);
  skillActiveIndexRef.current = skillActiveIndex;
  const messageTargetsProviderRef = useRef(messageTargetsProvider);
  messageTargetsProviderRef.current = messageTargetsProvider;
  const targetVisibleRef = useRef(targetVisible);
  targetVisibleRef.current = targetVisible;
  const targetSuggestionsRef = useRef(targetSuggestions);
  targetSuggestionsRef.current = targetSuggestions;
  const targetActiveIndexRef = useRef(targetActiveIndex);
  targetActiveIndexRef.current = targetActiveIndex;
  // The TextBuffer is the keystroke source of truth. Sync it into React and
  // the renderer owner immediately so pause/resume, submit, and external
  // status updates cannot observe a stale composer draft.
  const inputSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingInputSyncRef = useRef<{ text: string; offset: number } | null>(null);
  const onUserActivityRef = useRef(onUserActivity);
  onUserActivityRef.current = onUserActivity;
  const lastNotifiedDraftRef = useRef<{
    callback: AgentUIProps['onInputChange'];
    text: string;
    hasMetadataArg: boolean;
    metadata: PeerInstructionMetadata | undefined;
  } | null>(null);

  const notifyParentInputChange = useCallback((callback: AgentUIProps['onInputChange'], text: string) => {
    if (!callback) {
      lastNotifiedDraftRef.current = null;
      return;
    }
    const hasMetadataArg = Boolean(peersProviderRef.current);
    const metadata = hasMetadataArg && text ? peerComposerRef.current.snapshotMetadata() : undefined;
    const last = lastNotifiedDraftRef.current;
    if (
      last
      && last.callback === callback
      && last.text === text
      && last.hasMetadataArg === hasMetadataArg
      && arePeerMetadataEqual(last.metadata, metadata)
    ) {
      return;
    }
    const textChanged = last !== null && last.text !== text;
    lastNotifiedDraftRef.current = { callback, text, hasMetadataArg, metadata };
    if (textChanged) {
      onUserActivityRef.current?.();
    }
    if (hasMetadataArg) callback(text, metadata);
    else callback(text);
  }, []);

  const flushInputSync = useCallback(() => {
    inputSyncTimerRef.current = null;
    const pending = pendingInputSyncRef.current;
    if (!pending) return;
    pendingInputSyncRef.current = null;
    setInput(pending.text);
    setCursorOffset(pending.offset);
    notifyParentInputChange(onInputChangeRef.current, pending.text);
  }, [notifyParentInputChange]);

  const syncInputFromBuffer = useCallback((): { text: string; cursorOffset: number } => {
    const buffer = textBufferRef.current;
    const text = buffer.getText();
    const cursorOffset = getTextBufferCursorOffset(buffer);
    pendingInputSyncRef.current = {
      text,
      offset: cursorOffset,
    };
    flushInputSync();
    return { text, cursorOffset };
  }, [flushInputSync]);

  const beginGoalEdit = useCallback((target: GoalEditRequest, index: number) => {
    historyNavigationRef.current = null;
    textBufferRef.current.setText(target.objective);
    editingGoalRef.current = target;
    goalSelectionIndexRef.current = index;
    setEditingGoal(target);
    setGoalSelectionIndex(index);
    syncInputFromBuffer();
  }, [setGoalSelectionIndex, syncInputFromBuffer]);

  const lastColumnsRef = useRef(process.stdout.columns);

  const syncBufferViewport = useCallback(() => {
    const columns = process.stdout.columns;
    if (columns === lastColumnsRef.current) return;
    lastColumnsRef.current = columns;
    textBufferRef.current.setViewport(
      getInkTextBufferViewportWidth(columns),
      INK_TEXTBUFFER_VIEWPORT_HEIGHT
    );
  }, []);

  const clearFileMentionSuggestions = useCallback(() => {
    const hadState = fileMentionVisibleRef.current
      || fileMentionSuggestionsRef.current.length > 0
      || fileMentionActiveIndexRef.current !== 0
      || fileMentionStartIndexRef.current !== null;
    fileMentionVisibleRef.current = false;
    fileMentionSuggestionsRef.current = EMPTY_FILE_SUGGESTIONS;
    fileMentionActiveIndexRef.current = 0;
    fileMentionStartIndexRef.current = null;
    if (!hadState) return;
    setFileMentionVisible(false);
    setFileMentionSuggestions(EMPTY_FILE_SUGGESTIONS);
    setFileMentionActiveIndex(0);
  }, []);

  const clearSlashSuggestions = useCallback(() => {
    const hadState = slashVisibleRef.current
      || slashSuggestionsRef.current.length > 0
      || slashActiveIndexRef.current !== 0
      || slashStartIndexRef.current !== null
      || slashNavigatedRef.current
      || slashFullMatchRef.current !== null;
    slashVisibleRef.current = false;
    slashSuggestionsRef.current = EMPTY_SLASH_SUGGESTIONS;
    slashActiveIndexRef.current = 0;
    slashStartIndexRef.current = null;
    slashNavigatedRef.current = false;
    slashFullMatchRef.current = null;
    if (!hadState) return;
    setSlashVisible(false);
    setSlashSuggestions(EMPTY_SLASH_SUGGESTIONS);
    setSlashActiveIndex(0);
  }, []);

  const clearSkillSuggestions = useCallback(() => {
    const hadState = skillVisibleRef.current
      || skillSuggestionsRef.current.length > 0
      || skillActiveIndexRef.current !== 0
      || skillStartIndexRef.current !== null;
    skillVisibleRef.current = false;
    skillSuggestionsRef.current = EMPTY_SKILL_SUGGESTIONS;
    skillActiveIndexRef.current = 0;
    skillStartIndexRef.current = null;
    if (!hadState) return;
    setSkillVisible(false);
    setSkillSuggestions(EMPTY_SKILL_SUGGESTIONS);
    setSkillActiveIndex(0);
  }, []);

  const clearTargetSuggestions = useCallback(() => {
    const hadState = targetVisibleRef.current
      || targetSuggestionsRef.current.length > 0
      || targetActiveIndexRef.current !== 0
      || targetStartIndexRef.current !== null;
    targetVisibleRef.current = false;
    targetSuggestionsRef.current = EMPTY_TARGET_SUGGESTIONS;
    targetActiveIndexRef.current = 0;
    targetStartIndexRef.current = null;
    if (!hadState) return;
    setTargetVisible(false);
    setTargetSuggestions(EMPTY_TARGET_SUGGESTIONS);
    setTargetActiveIndex(0);
  }, []);

  const dismissAutocompleteState = useCallback(() => {
    clearSlashSuggestions();
    clearSkillSuggestions();
    clearTargetSuggestions();
    clearFileMentionSuggestions();
  }, [
    clearFileMentionSuggestions,
    clearSkillSuggestions,
    clearSlashSuggestions,
    clearTargetSuggestions,
  ]);

  const insertPastedText = useCallback((pastedText: string) => {
    readingHistoryRef.current = false;
    setIsReadingHistory(false);
    historyNavigationRef.current = null;
    const imageDetector = onImageDetectedRef.current;
    const processedText = imageDetector
      ? processImagesInText(pastedText, imageDetector, { announce: false })
      : pastedText;
    const display = getContentDisplay(processedText);
    const pasteState = pasteStateRef.current;
    const buffer = textBufferRef.current;

    if (display.isPasted) {
      storeInkHiddenPaste(pasteState, display.visual, display.actual);
      buffer.insert(display.visual);
    } else {
      clearInkHiddenPastes(pasteState);
      buffer.insert(processedText);
    }

    syncInputFromBuffer();
  }, [syncInputFromBuffer]);

  const acceptActiveAutocompleteSuggestion = useCallback((options?: { preserveExactSlashSubmit?: boolean }): boolean => {
    if (slashVisibleRef.current && slashSuggestionsRef.current.length > 0 && slashStartIndexRef.current !== null) {
      const suggestion = slashSuggestionsRef.current[slashActiveIndexRef.current];
      if (!suggestion) {
        return false;
      }

      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      if (options?.preserveExactSlashSubmit) {
        const typedCommand = currentText.trim();
        const typedBareRegisteredCommand = !slashNavigatedRef.current
          && (slashCommandsRef.current ?? []).some((command) => command.implemented && command.command === typedCommand);
        if (typedCommand === suggestion.command || typedBareRegisteredCommand) {
          return false;
        }
      }

      const beforeSlash = currentText.slice(0, slashStartIndexRef.current);
      const afterCursor = currentText.slice(getTextBufferCursorOffset(buffer));
      const replacement = `${suggestion.command} `;
      buffer.setText(beforeSlash + replacement + afterCursor);
      syncInputFromBuffer();

      clearSlashSuggestions();
      return true;
    }

    if (targetVisibleRef.current && targetSuggestionsRef.current.length > 0 && targetStartIndexRef.current !== null) {
      const suggestion = targetSuggestionsRef.current[targetActiveIndexRef.current];
      if (!suggestion) {
        return false;
      }

      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      const beforeMention = currentText.slice(0, targetStartIndexRef.current);
      const afterCursor = currentText.slice(getTextBufferCursorOffset(buffer));
      buffer.setText(`${beforeMention}${suggestion.alias} ${afterCursor}`);
      syncInputFromBuffer();

      clearTargetSuggestions();
      return true;
    }

    if (skillVisibleRef.current && skillSuggestionsRef.current.length > 0 && skillStartIndexRef.current !== null) {
      const suggestion = skillSuggestionsRef.current[skillActiveIndexRef.current];
      if (!suggestion) {
        return false;
      }

      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      const beforeMention = currentText.slice(0, skillStartIndexRef.current);
      const afterCursor = currentText.slice(getTextBufferCursorOffset(buffer));
      const replacement = `${suggestion.name} `;
      buffer.setText(beforeMention + replacement + afterCursor);
      syncInputFromBuffer();

      clearSkillSuggestions();
      return true;
    }

    if (fileMentionVisibleRef.current && fileMentionSuggestionsRef.current.length > 0 && fileMentionStartIndexRef.current !== null) {
      const suggestion = fileMentionSuggestionsRef.current[fileMentionActiveIndexRef.current];
      if (!suggestion) {
        return false;
      }

      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      const beforeMention = currentText.slice(0, fileMentionStartIndexRef.current);
      const afterCursor = currentText.slice(getTextBufferCursorOffset(buffer));
      const replacement = `@${suggestion.path} `;
      buffer.setText(beforeMention + replacement + afterCursor);
      syncInputFromBuffer();

      clearFileMentionSuggestions();
      return true;
    }

    return false;
  }, [
    clearFileMentionSuggestions,
    clearSkillSuggestions,
    clearSlashSuggestions,
    clearTargetSuggestions,
    syncInputFromBuffer,
  ]);

  // Subscribe to plan mode changes
  useEffect(() => {
    const planModeManager = getPlanModeManager();
    const updateIndicator = () => {
      setInteractionMode(
        getInteractionModeRef.current?.()
          ?? (planModeManager.isEnabled() ? 'plan' : 'default')
      );
    };

    planModeManager.on('enabled', updateIndicator);
    planModeManager.on('disabled', updateIndicator);
    planModeManager.on('execution:started', updateIndicator);

    // Set initial indicator
    updateIndicator();

    return () => {
      planModeManager.off('enabled', updateIndicator);
      planModeManager.off('disabled', updateIndicator);
      planModeManager.off('execution:started', updateIndicator);
    };
  }, []);

  useEffect(() => {
    setInteractionMode(getInteractionModeRef.current?.() ?? state.interactionMode);
  }, [state.interactionMode]);

  // Sync input changes to parent for preservation across pause/resume
  useEffect(() => {
    notifyParentInputChange(onInputChange, input);
  }, [input, onInputChange, notifyParentInputChange]);

  // Sync viewport on every render. Terminal resize flows through
  // useTerminalWindowSize(), which gives React a real update when stdout emits resize.
  useEffect(() => {
    syncBufferViewport();
  }, [syncBufferViewport]);

  useEffect(() => {
    const buffer = textBufferRef.current;
    if (state.currentInput !== buffer.getText()) {
      historyNavigationRef.current = null;
      buffer.setText(state.currentInput || '');
      syncInputFromBuffer();
    }
  }, [state.currentInput, syncInputFromBuffer]);

  useEffect(() => {
    const queueLength = state.queuedInstructions.length;
    setQueueSelectionIndex((current) => {
      if (current === null) {
        return null;
      }
      if (queueLength === 0) {
        editingQueueIdentityRef.current = null;
        return null;
      }
      return Math.min(current, queueLength - 1);
    });
    setEditingQueueIndex((current) => {
      if (current === null) {
        return null;
      }
      if (queueLength === 0) {
        return null;
      }
      return Math.min(current, queueLength - 1);
    });
  }, [state.queuedInstructions.length]);

  useEffect(() => {
    if (goalSelectionKey !== null && !goalItems.some((item) => goalTargetKey(item) === goalSelectionKey)) {
      setGoalSelectionKey(null);
    }
  }, [goalItems, goalSelectionKey]);

  // Reset ctrl+c count after 2 seconds
  useEffect(() => {
    if (ctrlCCount > 0) {
      const timer = setTimeout(() => setCtrlCCount(0), 2000);
      return () => clearTimeout(timer);
    }
  }, [ctrlCCount]);

  // Debounced image detection: when input changes and contains potential image paths,
  // process them through processImagesInText and update the input with [Image #N] placeholders.
  useEffect(() => {
    if (!onImageDetected) {
      return;
    }

    // Clear any pending scan
    if (imageScanTimerRef.current) {
      clearTimeout(imageScanTimerRef.current);
      imageScanTimerRef.current = null;
    }

    // Skip if already processed (e.g., after a replacement)
    if (input === lastProcessedInputRef.current) {
      return;
    }

    // Quick heuristic check before scheduling the scan
    if (!hasPotentialImagePath(input)) {
      lastProcessedInputRef.current = input;
      return;
    }

    // Debounce: wait for typing to settle before scanning
    imageScanTimerRef.current = setTimeout(() => {
      imageScanTimerRef.current = null;

      const processed = processImagesInText(input, onImageDetected, {
        announce: false,
      });

      if (processed !== input) {
        // Image was detected and replaced with [Image #N]
        lastProcessedInputRef.current = processed;
        clearInkHiddenPastes(pasteStateRef.current);
        const buffer = textBufferRef.current;
        buffer.setText(processed);
        syncInputFromBuffer();
      } else {
        lastProcessedInputRef.current = input;
      }
    }, INK_IMAGE_SCAN_DELAY_MS);

    return () => {
      if (imageScanTimerRef.current) {
        clearTimeout(imageScanTimerRef.current);
        imageScanTimerRef.current = null;
      }
    };
  }, [input, onImageDetected, syncInputFromBuffer]);

  const peerComposer = usePeerComposer({
    initialMetadata: state.peerInputMetadata,
    peerScopes, peersProvider, onPeersRefresh, onPeerMessage, onInstruction,
    isLocalTarget: alias => (messageTargetsProviderRef.current?.() ?? []).some(target => target.alias.toLowerCase() === alias.toLowerCase()),
    read: () => ({ text: textBufferRef.current.getText(), cursor: getTextBufferCursorOffset(textBufferRef.current) }),
    replace: (text, cursor) => {
      const buffer = textBufferRef.current;
      buffer.setText(text);
      const prefix = text.slice(0, cursor).split('\n');
      buffer.setCursorPosition(prefix.length - 1, prefix.at(-1)?.length ?? 0);
      if (!text) clearInkHiddenPastes(pasteStateRef.current);
      syncInputFromBuffer();
    },
    onSubmitted: (text, metadata) => { void inputHistory.record(text, workspaceRootRef.current ?? process.cwd(), metadata).catch(() => {}); },
  });
  const peerComposerRef = useRef(peerComposer);
  peerComposerRef.current = peerComposer;
  const peersProviderRef = useRef(peersProvider);
  peersProviderRef.current = peersProvider;
  const peerDirectoryVersionRef = useRef(state.peerDirectoryVersion);
  peerDirectoryVersionRef.current = state.peerDirectoryVersion;
  const workspaceFilesVersionRef = useRef(state.workspaceFilesVersion);
  workspaceFilesVersionRef.current = state.workspaceFilesVersion;
  const immediateAutocompleteRef = useRef<{
    bufferRevision: number;
    peersProvider: AgentUIProps['peersProvider'];
    peerDirectoryVersion: number | undefined;
    filesProvider: AgentUIProps['filesProvider'];
    workspaceFilesVersion: number | undefined;
    slashCommands: SlashCommand[] | undefined;
    skillsProvider: AgentUIProps['skillsProvider'];
    skillRecheckTick: number;
    needsSkillRecheck: boolean;
    messageTargetsProvider: AgentUIProps['messageTargetsProvider'];
  } | null>(null);
  useEffect(() => {
    const stamp = immediateAutocompleteRef.current;
    if (
      stamp
      && stamp.bufferRevision === textBufferRef.current.getRevision()
      && stamp.peersProvider === peersProvider
      && stamp.peerDirectoryVersion === state.peerDirectoryVersion
    ) {
      return;
    }
    peerComposer.update(input, cursorOffset);
  }, [input, cursorOffset, peersProvider, state.peerDirectoryVersion, peerComposer.update]);
  useEffect(() => { if (state.peerDraft) peerComposer.applyDraft(state.peerDraft); }, [state.peerDraft, peerComposer.applyDraft]);

  // Update file mention suggestions when input changes
  useEffect(() => {
    if (historyNavigationRef.current) return;

    // Guard against stale React state if the buffer has already moved ahead
    // of this render. The synchronous handler updates refs immediately.
    const buffer = textBufferRef.current;
    if (input !== buffer.getText() || cursorOffset !== getTextBufferCursorOffset(buffer)) {
      return;
    }

    const stamp = immediateAutocompleteRef.current;
    if (
      stamp
      && stamp.bufferRevision === buffer.getRevision()
      && stamp.filesProvider === filesProvider
      && stamp.workspaceFilesVersion === state.workspaceFilesVersion
    ) {
      return;
    }

    if (!filesProvider) {
      clearFileMentionSuggestions();
      return;
    }

    const mention = matchFileMention(input, cursorOffset);
    if (!mention) {
      clearFileMentionSuggestions();
      return;
    }

    const files = filesProvider();
    const matchingFiles = buildFileMentionSuggestions(files, mention.seed, 5);
    
    if (matchingFiles.length === 0) {
      clearFileMentionSuggestions();
      return;
    }

    fileMentionStartIndexRef.current = mention.startIndex;
    setFileMentionSuggestions(parseFileSuggestions(matchingFiles));
    setFileMentionVisible(true);
    setFileMentionActiveIndex(prev => Math.min(prev, matchingFiles.length - 1));
  }, [input, cursorOffset, filesProvider, state.workspaceFilesVersion, clearFileMentionSuggestions]);

  // Update slash command suggestions when input changes
  useEffect(() => {
    if (historyNavigationRef.current) return;

    // Guard against stale React state (same pattern as file mentions).
    const buffer = textBufferRef.current;
    if (input !== buffer.getText() || cursorOffset !== getTextBufferCursorOffset(buffer)) {
      return;
    }

    const stamp = immediateAutocompleteRef.current;
    if (stamp && stamp.bufferRevision === buffer.getRevision() && stamp.slashCommands === slashCommands) {
      return;
    }

    const cmds = slashCommandsRef.current;
    if (!cmds || cmds.length === 0) {
      clearSlashSuggestions();
      return;
    }

    const trimmed = input.replace(/^\s+/, '');
    if (!trimmed.startsWith('/')) {
      clearSlashSuggestions();
      return;
    }

    // Check subcommand mode first (e.g. "/learn " → show subcommands)
    const subcommandResult = buildSubcommandSuggestions(trimmed, cmds);
    if (subcommandResult !== null) {
      if (subcommandResult.length > 0) {
        const match = matchSlashCommand(input, cursorOffset);
        slashStartIndexRef.current = match?.startIndex ?? 0;
        slashFullMatchRef.current = trimmed;
        setSlashSuggestions(subcommandResult);
        setSlashVisible(true);
        setSlashActiveIndex(0);
      } else {
        clearSlashSuggestions();
      }
      return;
    }

    // Top-level command matching (e.g. "/mo" → /model)
    const match = matchSlashCommand(input, cursorOffset);
    if (!match) {
      clearSlashSuggestions();
      return;
    }

    const suggestions = buildSlashSuggestions(match.seed, cmds);
    if (suggestions.length === 0) {
      clearSlashSuggestions();
      return;
    }

    slashStartIndexRef.current = match.startIndex;
    slashFullMatchRef.current = input.slice(match.startIndex);
    setSlashSuggestions(suggestions);
    setSlashVisible(true);
    setSlashActiveIndex(0);
  }, [input, cursorOffset, slashCommands, clearSlashSuggestions]);

  // A `$` typed before the skills registry has loaded finds nothing; re-check
  // the pending mention for a while so the dropdown appears once skills arrive.
  const [skillRecheckTick, setSkillRecheckTick] = useState(0);
  const skillRecheckTickRef = useRef(skillRecheckTick);
  skillRecheckTickRef.current = skillRecheckTick;
  const skillRecheckRef = useRef<{
    timer?: ReturnType<typeof setTimeout>;
    mentionKey?: string;
    startedAt?: number;
  }>({});
  const clearSkillRecheck = useCallback(() => {
    if (skillRecheckRef.current.timer) clearTimeout(skillRecheckRef.current.timer);
    skillRecheckRef.current = {};
  }, []);
  useEffect(() => clearSkillRecheck, [clearSkillRecheck]);

  // Update skill ($) mention suggestions when input changes
  useEffect(() => {
    if (historyNavigationRef.current) return;

    const buffer = textBufferRef.current;
    if (input !== buffer.getText() || cursorOffset !== getTextBufferCursorOffset(buffer)) {
      return;
    }

    const stamp = immediateAutocompleteRef.current;
    if (
      stamp
      && !stamp.needsSkillRecheck
      && stamp.bufferRevision === buffer.getRevision()
      && stamp.skillsProvider === skillsProvider
      && stamp.skillRecheckTick === skillRecheckTick
    ) {
      return;
    }

    const provider = skillsProviderRef.current;
    if (!provider) {
      clearSkillRecheck();
      clearSkillSuggestions();
      return;
    }

    const mention = matchSkillMention(input, cursorOffset);
    if (!mention) {
      clearSkillRecheck();
      clearSkillSuggestions();
      return;
    }

    const suggestions = buildSkillSuggestions(mention.seed, provider());
    if (suggestions.length === 0) {
      clearSkillSuggestions();
      // Built-in skills load one by one. A nonempty registry can still be
      // missing the matching skill, so retry this mention for a bounded period.
      const mentionKey = `${mention.startIndex}:${mention.seed}`;
      if (skillRecheckRef.current.mentionKey !== mentionKey) {
        clearSkillRecheck();
        skillRecheckRef.current.mentionKey = mentionKey;
        skillRecheckRef.current.startedAt = Date.now();
      }
      if (
        !skillRecheckRef.current.timer
        && Date.now() - (skillRecheckRef.current.startedAt ?? 0) < SKILL_RECHECK_MAX_MS
      ) {
        skillRecheckRef.current.timer = setTimeout(() => {
          skillRecheckRef.current.timer = undefined;
          setSkillRecheckTick((tick) => tick + 1);
        }, SKILL_RECHECK_INTERVAL_MS);
      }
      return;
    }

    clearSkillRecheck();
    skillStartIndexRef.current = mention.startIndex;
    setSkillSuggestions(suggestions);
    setSkillVisible(true);
    setSkillActiveIndex(prev => Math.min(prev, suggestions.length - 1));
  }, [input, cursorOffset, skillsProvider, skillRecheckTick, clearSkillRecheck, clearSkillSuggestions]);

  // Update message target (:) suggestions when input changes
  useEffect(() => {
    if (historyNavigationRef.current) return;

    const buffer = textBufferRef.current;
    if (input !== buffer.getText() || cursorOffset !== getTextBufferCursorOffset(buffer)) {
      return;
    }

    const stamp = immediateAutocompleteRef.current;
    if (stamp && stamp.bufferRevision === buffer.getRevision() && stamp.messageTargetsProvider === messageTargetsProvider) {
      return;
    }

    const provider = messageTargetsProviderRef.current;
    if (!provider) {
      clearTargetSuggestions();
      return;
    }

    const mention = matchTargetMention(input, cursorOffset);
    if (!mention) {
      clearTargetSuggestions();
      return;
    }

    const suggestions = buildTargetSuggestions(mention.seed, provider());
    if (suggestions.length === 0) {
      clearTargetSuggestions();
      return;
    }

    targetStartIndexRef.current = mention.startIndex;
    setTargetSuggestions(suggestions);
    setTargetVisible(true);
    setTargetActiveIndex(prev => Math.min(prev, suggestions.length - 1));
  }, [input, cursorOffset, messageTargetsProvider, clearTargetSuggestions]);

  // Stable input handler that reads mutable values from refs.
  // Empty dependency array means useInput never re-registers, eliminating
  // a major source of flicker during rapid keystrokes.
  /**
   * Full-screen mouse reporting takes drag selection away from the terminal,
   * so the transcript selects and copies itself. A click without a drag only
   * acts on the rows of an entry that has details to show (a running command,
   * a finished tool result, open details); any other transcript cell is inert.
   */
  const handleSelectionContextAction = useCallback((action: SelectionContextAction) => {
    setSelectionMenuText(null);
    if (action.type === 'copy') {
      copyToClipboard(action.text, { write: data => stdout.write(data) });
      return;
    }
    if (action.type === 'quote') {
      const quoted = action.text
        .split(/\r?\n/)
        .map(line => `> ${line}`)
        .join('\n');
      const existing = textBufferRef.current.getText();
      const nextText = existing.trim().length > 0
        ? `${existing}\n\n${quoted}\n\n`
        : `${quoted}\n\n`;
      textBufferRef.current.setText(nextText);
      syncInputFromBuffer();
      fullScreenTranscript?.clearSelection();
      redrawFullScreen(v => v + 1);
      return;
    }
    fullScreenTranscript?.clearSelection();
    redrawFullScreen(v => v + 1);
    onSelectionAction?.(action);
  }, [fullScreenTranscript, onSelectionAction, stdout, syncInputFromBuffer]);

  const handleTranscriptPointer = useCallback((mouse: SgrMouseInput): boolean => {
    if (!fullScreenTranscript || mouse.action === 'wheel') return false;
    if (mouse.button === 'right' && mouse.action === 'press') {
      const selected = fullScreenTranscript.getSelectedText();
      if (!selected) return false;
      stopDragAutoScroll();
      transcriptDragRef.current = false;
      lastDragPosRef.current = null;
      setSelectionMenuText(selected);
      return true;
    }
    if (mouse.button !== 'left') return false;
    const viewRow = mouse.row - 1 - FULL_SCREEN_HEADER_ROWS;
    const column = Math.max(0, mouse.column - 1 - FULL_SCREEN_GUTTER);
    if (mouse.action === 'press') {
      if (!fullScreenTranscript.isBodyRow(viewRow)) return false;
      stopDragAutoScroll();
      transcriptDragRef.current = true;
      lastDragPosRef.current = { viewRow, column };
      fullScreenTranscript.beginSelection(viewRow, column);
      return true;
    }
    if (!transcriptDragRef.current) return false;
    lastDragPosRef.current = { viewRow, column };
    fullScreenTranscript.extendSelection(viewRow, column);
    if (mouse.action === 'drag') {
      const step = fullScreenTranscript.edgeScrollStep(viewRow);
      if (step !== 0) {
        if (dragScrollTimerRef.current === null) {
          dragScrollTimerRef.current = setInterval(() => {
            const pos = lastDragPosRef.current;
            if (!pos || !transcriptDragRef.current) {
              stopDragAutoScroll();
              return;
            }
            const nextStep = fullScreenTranscript.edgeScrollStep(pos.viewRow);
            if (nextStep === 0) {
              stopDragAutoScroll();
              return;
            }
            if (fullScreenTranscript.scrollAndExtendSelection(nextStep, pos.viewRow, pos.column)) {
              redrawFullScreen(value => value + 1);
            }
          }, 60);
        }
      } else {
        stopDragAutoScroll();
      }
      return true;
    }
    stopDragAutoScroll();
    lastDragPosRef.current = null;
    transcriptDragRef.current = false;
    const text = fullScreenTranscript.endSelection();
    if (text) {
      copyToClipboard(text, { write: data => stdout.write(data) });
      return true;
    }
    // A click on a group's summary line opens or closes the group; a click on one of its calls opens that call.
    if (fullScreenTranscript.toggleGroupAt(viewRow)) {
      redrawFullScreen(value => value + 1);
      return true;
    }
    const detailsId = fullScreenTranscript.detailsAt(viewRow);
    if (!detailsId) return true;
    if (liveCommandsRef.current.some(command => command.id === detailsId)) onToggleLiveCommandExpandedRef.current?.(detailsId);
    else onToggleToolOutputExpandedRef.current?.(detailsId);
    return true;
  }, [fullScreenTranscript, stdout, stopDragAutoScroll]);

  const handleInput = useCallback((char: string, rawKey: InkKey) => {
    // Ink leaves xterm modifyOtherKeys Enter as an unparsed escape fragment.
    const key = /^(?:\x1b)?\[27;5;13~$/.test(char)
      ? { ...rawKey, return: true, ctrl: true, shift: false, meta: false, escape: false }
      : rawKey;
    const mouseInput = mouseComposerCursor ? parseSgrMouseInput(char) : null;
    if (!mouseInput && !parseCursorPositionReport(char)) {
      onUserActivityRef.current?.();
    }
    if (!mouseInput && fullScreenKeys.current && fullScreenTranscript?.searchQuery === null
      && (key.ctrl || key.super) && !key.meta && !key.shift) {
      if (char === 'a' && (fullScreenTranscript.isReadingHistory || !textBufferRef.current.getText()) && fullScreenTranscript.selectAll()) {
        redrawFullScreen(value => value + 1);
        return;
      }
      if (char === 'c' && !fullScreenTranscript.copiedSelection && fullScreenTranscript.hasSelection) {
        const text = fullScreenTranscript.endSelection();
        if (text) copyToClipboard(text, { write: data => stdout.write(data) });
        redrawFullScreen(value => value + 1);
        return;
      }
    }
    if (!mouseInput) fullScreenTranscript?.clearSelection();
    if (!mouseInput && fullScreenKeys.current && (!key.escape || fullScreenTranscript?.searchQuery != null) && fullScreenTranscript?.handleKey(char, key)) { redrawFullScreen(value => value + 1); return; }
    syncBufferViewport();
    const keyEvent = toInkKeyEvent(char, key);
    const activeKeybindings = keybindingsRef.current;

    if (mouseComposerCursor) {
      if (mouseInput) {
        if (mouseInput.action === 'wheel') {
          if (fullScreenTranscript) {
            const delta = mouseInput.button === 'wheel-up' ? -3 : 3;
            if (transcriptDragRef.current && lastDragPosRef.current) {
              fullScreenTranscript.scrollAndExtendSelection(delta, lastDragPosRef.current.viewRow, lastDragPosRef.current.column);
            } else {
              fullScreenTranscript.scroll(delta);
            }
            redrawFullScreen(value => value + 1);
            return;
          }
          // Mouse reporting redirects the wheel away from native scrollback.
          // Yield it until keyboard input resumes; background goal updates must
          // not recapture the wheel or move the composer cursor while reading.
          pendingMouseClickRef.current = null;
          readingHistoryRef.current = true;
          setIsReadingHistory(true);
          return;
        }
        if (handleTranscriptPointer(mouseInput)) {
          redrawFullScreen(value => value + 1);
          return;
        }
        if (
          !readingHistoryRef.current
          && mouseInput.action === 'press'
          && mouseInput.button === 'left'
          && composerLayoutRef.current
        ) {
          pendingMouseClickRef.current = {
            input: mouseInput,
            at: Date.now(),
          };
          stdout.write(REQUEST_CURSOR_POSITION);
        }
        return;
      }

      const terminalCursor = parseCursorPositionReport(char);
      if (terminalCursor) {
        const pendingClick = pendingMouseClickRef.current;
        const layout = composerLayoutRef.current;
        pendingMouseClickRef.current = null;
        if (
          !pendingClick
          || !layout
          || Date.now() - pendingClick.at > PENDING_MOUSE_CLICK_EXPIRY_MS
        ) {
          return;
        }

        const clickedLiveCommandId = [...liveCommandLayoutsRef.current.entries()]
          .find(([, target]) => resolveMouseTargetClick(pendingClick.input, terminalCursor, layout, target))
          ?.[0];
        if (clickedLiveCommandId) {
          onToggleLiveCommandExpandedRef.current?.(clickedLiveCommandId);
          return;
        }

        const clickedGoalKey = [...goalRowLayoutsRef.current.entries()]
          .find(([, target]) => resolveMouseTargetClick(pendingClick.input, terminalCursor, layout, target))
          ?.[0];
        if (clickedGoalKey) {
          const index = goalItemsRef.current.findIndex((target) => (
            `${target.kind}:${target.id}` === clickedGoalKey
          ));
          const target = goalItemsRef.current[index];
          if (target && index >= 0) {
            beginGoalEdit(target, index);
          }
          return;
        }

        if (laneNavigationRef.current.handleClick(target => resolveMouseTargetClick(pendingClick.input, terminalCursor, layout, target))) {
          return;
        }

        // Clicks outside a measured target stay inert: expanding output from
        // anywhere made every click in the transcript unusable for selection.
        const clickedCell = resolveComposerClickPosition(pendingClick.input, terminalCursor, layout);
        if (!clickedCell) {
          return;
        }

        const cursor = resolveComposerCursorPosition(
          inputRef.current,
          layout.width,
          clickedCell.visualRow + (layout.firstVisibleRow ?? 0),
          clickedCell.visualColumn,
        );
        if (!cursor) {
          return;
        }

        textBufferRef.current.setCursorPosition(cursor.row, cursor.column);
        syncInputFromBuffer();
        setCtrlCCount(0);
        return;
      }

      // Any other input while a click is pending means the DSR reply was lost
      // (tmux without passthrough, a repaint racing the query). Drop the stale
      // click so a later CPR-shaped report cannot hijack the caret.
      pendingMouseClickRef.current = null;
      readingHistoryRef.current = false;
      setIsReadingHistory(false);
    }

    const pasteResult = consumeInkBracketedPasteInput(char, pasteStateRef.current);
    if (pasteResult.handled) {
      if (pasteResult.completedText !== undefined) {
        insertPastedText(pasteResult.completedText);
      }
      return;
    }

    const portableSteeringKey = key.ctrl && char === 's' && !key.shift && !key.meta && !key.super && !key.hyper;
    const queuedSteeringKey = (key.return && key.ctrl || portableSteeringKey) && !key.shift && !key.meta && !key.super && !key.hyper;
    if (queuedSteeringKey
      && (key.eventType === 'release' || key.eventType === 'repeat')) return;

    if (queuedSteeringKey
      && isWorkingRef.current && enableQueueInputRef.current
      && editingQueueIndexRef.current === null && editingGoalRef.current === null
      && queuedInstructionsRef.current.length > 0 && onSteerQueuedInstructionRef.current) {
      const index = queueSelectionIndexRef.current ?? 0;
      const text = queuedInstructionsRef.current[index];
      if (text !== undefined && canSteerComposerInput(text)
        && onSteerQueuedInstructionRef.current(index, queuedInstructionSequencesRef.current?.[index], text, text)) {
        queueSelectionIndexRef.current = null;
        setQueueSelectionIndex(null);
        setCtrlCCount(0);
      }
      return;
    }

    if (portableSteeringKey && editingQueueIndexRef.current === null) {
      if (swarmActiveRef.current) {
        onToggleSwarmPanelRef.current?.();
      }
      return;
    }

    if (activeKeybindings.matches('toggleTeamPanel', keyEvent)) {
      onToggleTeamPanelRef.current?.();
      return;
    }

    if (activeKeybindings.matches('toggleGoals', keyEvent)) {
      onToggleGoalPanelRef.current?.();
      return;
    }

    const reservedChords = activeKeybindings.reservedChords();
    const extensionKeybinding = extensionKeybindingsRef.current.find((binding) =>
      matchesExtensionKeybinding(char, key, binding, reservedChords)
      && (binding.when === 'always' || textBufferRef.current.getText().trim().length === 0));
    if (extensionKeybinding) {
      onInstructionRef.current(extensionKeybinding.command);
      return;
    }

    if (peerComposerRef.current.handleKey(key)) {
      notifyParentInputChange(onInputChangeRef.current, textBufferRef.current.getText());
      return;
    }

    // Cycle the interaction mode (Shift+Tab in every profile)
    if (activeKeybindings.matches('cycleMode', keyEvent)) {
      const cycleInteractionMode = onCycleInteractionModeRef.current;
      if (cycleInteractionMode) {
        setInteractionMode(cycleInteractionMode());
        return;
      }
      const planModeManager = getPlanModeManager();
      planModeManager.handleShiftTab();
      setInteractionMode(planModeManager.isEnabled() ? 'plan' : 'default');
      return;
    }

    // Lanes: select one from the list, and Esc / Ctrl+C act on the lane in view.
    {
      const menusOpen = slashVisibleRef.current || skillVisibleRef.current || targetVisibleRef.current || fileMentionVisibleRef.current;
      const composerIdle = !menusOpen && textBufferRef.current.getText().length === 0
        && editingQueueIndexRef.current === null && editingGoalRef.current === null;
      const arrowsFree = queueSelectionIndexRef.current === null && goalSelectionIndexRef.current === null
        && !(goalPanelVisibleRef.current && goalItemsRef.current.length > 0)
        && !(isWorkingRef.current && enableQueueInputRef.current && queuedInstructionsRef.current.length > 0);
      if (laneNavigationRef.current.handleKey(char, key, { composerIdle, arrowsFree })) {
        setCtrlCCount(0);
        return;
      }
    }

    // Handle escape - cancel current operation
    if (key.escape) {
      // Close any open dropdowns/menus first before calling onEscape
      if (slashVisibleRef.current || skillVisibleRef.current || targetVisibleRef.current || fileMentionVisibleRef.current) {
        dismissAutocompleteState();
        if (clearBareComposerTrigger(textBufferRef.current)) {
          syncInputFromBuffer();
          setCtrlCCount(0);
        }
        return;
      }
      if (queueSelectionIndexRef.current !== null || editingQueueIndexRef.current !== null) {
        const wasEditingQueue = editingQueueIndexRef.current !== null;
        queueSelectionIndexRef.current = null;
        editingQueueIndexRef.current = null;
        editingQueueIdentityRef.current = null;
        setQueueSelectionIndex(null);
        setEditingQueueIndex(null);
        if (wasEditingQueue) {
          textBufferRef.current.setText('');
          clearInkHiddenPastes(pasteStateRef.current);
          syncInputFromBuffer();
        }
        setCtrlCCount(0);
        return;
      }
      if (goalSelectionIndexRef.current !== null || editingGoalRef.current !== null) {
        const wasEditingGoal = editingGoalRef.current !== null;
        goalSelectionIndexRef.current = null;
        editingGoalRef.current = null;
        setGoalSelectionIndex(null);
        setEditingGoal(null);
        if (wasEditingGoal) {
          textBufferRef.current.setText('');
          clearInkHiddenPastes(pasteStateRef.current);
          syncInputFromBuffer();
        }
        setCtrlCCount(0);
        return;
      }
      if (clearBareComposerTrigger(textBufferRef.current)) {
        dismissAutocompleteState();
        syncInputFromBuffer();
        setCtrlCCount(0);
        return;
      }
      if (showShortcutsRef.current) {
        setShowShortcuts(false);
        return;
      }
      if (fullScreenKeys.current && fullScreenTranscript?.handleKey(char, key)) {
        redrawFullScreen(value => value + 1);
        return;
      }
      onEscapeRef.current();
      return;
    }

    // Handle Ctrl+C - clear input if non-empty, otherwise warn then exit
    if (key.ctrl && char === 'c') {
      historyNavigationRef.current = null;
      const currentInput = textBufferRef.current.getText();

      if (currentInput.length > 0) {
        // Clear the input on first Ctrl+C when there's text
        textBufferRef.current.setText('');
        clearInkHiddenPastes(pasteStateRef.current);
        syncInputFromBuffer();
        setCtrlCCount(0);
        return;
      }

      // Input is empty: first press shows the warning, second asks the host
      // runtime to abort active work and exit instead of queueing /quit.
      // Use functional update to avoid dependency on ctrlCCount.
      setCtrlCCount(prev => {
        if (prev === 0) {
          return 1;
        } else {
          setImmediate(() => onCtrlCRef.current());
          return prev;
        }
      });
      return;
    }

    if (key.ctrl && char === 'x' && announcementRef.current?.visible) {
      onDismissAnnouncementRef.current?.(announcementRef.current.id);
      return;
    }

    // The survey only claims its option keys while there is no draft, so a
    // prompt can always be typed and submitted without answering it.
    const survey = feedbackSurveyRef.current;
    if (
      survey &&
      !survey.acknowledgement &&
      !key.ctrl &&
      !key.meta &&
      textBufferRef.current.getText().length === 0 &&
      survey.options.some((option) => option.key === char)
    ) {
      onFeedbackSurveyAnswerRef.current?.(survey.id, char);
      return;
    }

    if (activeKeybindings.matches('toggleLiveOutput', keyEvent)) {
      if (liveCommandsRef.current.length > 0) {
        onToggleLiveCommandExpandedRef.current?.();
      } else {
        onToggleToolOutputExpandedRef.current?.();
      }
      return;
    }

    // Profile-only chords: an exit key on an empty composer takes the same path
    // as the second Ctrl+C, and a history key opens the typed-message history.
    if (activeKeybindings.matches('exit', keyEvent)) {
      if (textBufferRef.current.getText().length === 0) {
        setImmediate(() => onCtrlCRef.current());
      }
      return;
    }

    if (activeKeybindings.matches('openHistory', keyEvent)) {
      onInstructionRef.current('/whatityped');
      return;
    }

    // Block input only when working AND queue-input is disabled.
    // When idle (isWorking=false), always allow input so the user can
    // compose their next prompt.
    if (isWorkingRef.current && !enableQueueInputRef.current) {
      return;
    }

    const queueLength = queuedInstructionsRef.current.length;
    const currentComposerText = textBufferRef.current.getText();
    const goalItems = goalItemsRef.current;
    const selectedGoalIndex = goalSelectionIndexRef.current;
    const canNavigateGoals =
      goalPanelVisibleRef.current
      && editingGoalRef.current === null
      && goalItems.length > 0
      && currentComposerText.trim().length === 0
      && !slashVisibleRef.current
      && !skillVisibleRef.current
      && !fileMentionVisibleRef.current;

    if (canNavigateGoals && (key.upArrow || key.downArrow)) {
      const nextIndex = selectedGoalIndex === null
        ? (key.upArrow ? goalItems.length - 1 : 0)
        : key.upArrow
          ? (selectedGoalIndex > 0 ? selectedGoalIndex - 1 : goalItems.length - 1)
          : (selectedGoalIndex < goalItems.length - 1 ? selectedGoalIndex + 1 : 0);
      goalSelectionIndexRef.current = nextIndex;
      setGoalSelectionIndex(nextIndex);
      setCtrlCCount(0);
      return;
    }

    if (canNavigateGoals && selectedGoalIndex !== null && key.return) {
      const selectedGoal = goalItems[selectedGoalIndex];
      if (selectedGoal) {
        beginGoalEdit(selectedGoal, selectedGoalIndex);
      }
      setCtrlCCount(0);
      return;
    }

    const selectedQueueIndex = queueSelectionIndexRef.current;
    const canNavigateQueue =
      isWorkingRef.current &&
      enableQueueInputRef.current &&
      editingQueueIndexRef.current === null &&
      queueLength > 0 &&
      currentComposerText.trim().length === 0 &&
      !slashVisibleRef.current &&
      !skillVisibleRef.current &&
      !fileMentionVisibleRef.current;

    if (canNavigateQueue && (key.upArrow || key.downArrow)) {
      const nextIndex = selectedQueueIndex === null
        ? (key.upArrow ? queueLength - 1 : 0)
        : key.upArrow
          ? (selectedQueueIndex > 0 ? selectedQueueIndex - 1 : queueLength - 1)
          : (selectedQueueIndex < queueLength - 1 ? selectedQueueIndex + 1 : 0);
      queueSelectionIndexRef.current = nextIndex;
      setQueueSelectionIndex(nextIndex);
      setCtrlCCount(0);
      return;
    }

    if (canNavigateQueue && selectedQueueIndex !== null && (key.delete || key.backspace)) {
      onRemoveQueuedInstructionRef.current?.(selectedQueueIndex);
      queueSelectionIndexRef.current = null;
      editingQueueIndexRef.current = null;
      editingQueueIdentityRef.current = null;
      setQueueSelectionIndex(null);
      setEditingQueueIndex(null);
      setCtrlCCount(0);
      return;
    }

    if (canNavigateQueue && selectedQueueIndex !== null && key.return) {
      const selectedInstruction = queuedInstructionsRef.current[selectedQueueIndex];
      if (selectedInstruction !== undefined) {
        textBufferRef.current.setText(selectedInstruction);
        editingQueueIdentityRef.current = {
          sequence: queuedInstructionSequencesRef.current?.[selectedQueueIndex],
          text: selectedInstruction,
        };
        peerComposerRef.current.restoreMetadata(queuedInstructionMetadataRef.current?.[selectedQueueIndex]);
        editingQueueIndexRef.current = selectedQueueIndex;
        setEditingQueueIndex(selectedQueueIndex);
        syncInputFromBuffer();
      }
      setCtrlCCount(0);
      return;
    }

    // Handle arrow keys for slash / skill / file mention / shell navigation
    // Priority: slash > skill > file mention > shell (only one is ever visible)
    if (slashVisibleRef.current && slashSuggestionsRef.current.length > 0) {
      if (key.upArrow) {
        slashNavigatedRef.current = true;
        setSlashActiveIndex(prev =>
          prev > 0 ? prev - 1 : slashSuggestionsRef.current.length - 1
        );
        return;
      }
      if (key.downArrow) {
        slashNavigatedRef.current = true;
        setSlashActiveIndex(prev =>
          prev < slashSuggestionsRef.current.length - 1 ? prev + 1 : 0
        );
        return;
      }
    } else if (targetVisibleRef.current && targetSuggestionsRef.current.length > 0) {
      if (key.upArrow) {
        setTargetActiveIndex(prev =>
          prev > 0 ? prev - 1 : targetSuggestionsRef.current.length - 1
        );
        return;
      }
      if (key.downArrow) {
        setTargetActiveIndex(prev =>
          prev < targetSuggestionsRef.current.length - 1 ? prev + 1 : 0
        );
        return;
      }
    } else if (skillVisibleRef.current && skillSuggestionsRef.current.length > 0) {
      if (key.upArrow) {
        setSkillActiveIndex(prev =>
          prev > 0 ? prev - 1 : skillSuggestionsRef.current.length - 1
        );
        return;
      }
      if (key.downArrow) {
        setSkillActiveIndex(prev =>
          prev < skillSuggestionsRef.current.length - 1 ? prev + 1 : 0
        );
        return;
      }
    } else if (fileMentionVisibleRef.current && fileMentionSuggestionsRef.current.length > 0) {
      if (key.upArrow) {
        setFileMentionActiveIndex(prev => 
          prev > 0 ? prev - 1 : fileMentionSuggestionsRef.current.length - 1
        );
        return;
      }
      if (key.downArrow) {
        setFileMentionActiveIndex(prev => 
          prev < fileMentionSuggestionsRef.current.length - 1 ? prev + 1 : 0
        );
        return;
      }
    }

    if ((key.upArrow || key.downArrow) && !key.ctrl && !key.meta && !key.shift
      && editingQueueIndexRef.current === null && editingGoalRef.current === null) {
      const buffer = textBufferRef.current;
      const [row] = buffer.getVisualCursor();
      let navigation = historyNavigationRef.current;
      if (!navigation && key.upArrow && row === 0 && inputHistory.entries().length > 0) {
        navigation = {
          entries: [...inputHistory.entries()], index: -1, draft: buffer.getText(),
          row: buffer.getCursorRow(), col: buffer.getCursorCol(),
          hiddenContent: pasteStateRef.current.hiddenContent,
          hiddenPastes: [...(pasteStateRef.current.hiddenPastes ?? [])],
          peerMetadata: peerComposerRef.current.snapshotMetadata(),
        };
        historyNavigationRef.current = navigation;
      }
      if (navigation) {
        navigation.index = key.upArrow
          ? Math.min(navigation.index + 1, navigation.entries.length - 1)
          : navigation.index - 1;
        clearInkHiddenPastes(pasteStateRef.current);
        if (navigation.index < 0) {
          buffer.setText(navigation.draft);
          buffer.setCursor(navigation.row, navigation.col);
          pasteStateRef.current.hiddenContent = navigation.hiddenContent;
          pasteStateRef.current.hiddenPastes = navigation.hiddenPastes;
          peerComposerRef.current.restoreMetadata(navigation.peerMetadata);
          historyNavigationRef.current = null;
        } else {
          buffer.setText(navigation.entries[navigation.index].text);
          peerComposerRef.current.restoreMetadata(navigation.entries[navigation.index]);
        }
        dismissAutocompleteState();
        syncInputFromBuffer();
        setCtrlCCount(0);
        return;
      }
    }

    if (
      (key.return || key.rightArrow) &&
      acceptActiveAutocompleteSuggestion({
        preserveExactSlashSubmit: key.return,
      })
    ) {
      return;
    }

    // Handle Tab for slash / skill / file mention acceptance
    // Priority matches the arrow-key block above
    if (key.tab && !key.shift) {
      if (acceptActiveAutocompleteSuggestion()) {
        return;
      }

      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      const trimmedText = currentText.trim();

      if (trimmedText.length === 0) {
        const suggestion = suggestionProviderRef.current?.();
        if (suggestion?.trim()) {
          buffer.setText(suggestion);
          syncInputFromBuffer();
        }
        return;
      }

      if (trimmedText.startsWith('!')) {
        return;
      }

      return;
    }

    if (key.rightArrow) {
      const buffer = textBufferRef.current;
      const currentText = buffer.getText();
      const cursorAtEnd = getTextBufferCursorOffset(buffer) === currentText.length;

      if (cursorAtEnd) {
        const trimmedText = currentText.trim();
        if (trimmedText.length === 0) {
          const suggestion = suggestionProviderRef.current?.();
          if (suggestion?.trim()) {
            buffer.setText(suggestion);
            syncInputFromBuffer();
            return;
          }
        } else {
          const inlineGhostSuffix = getInlineGhostCompletionSuffix(
            currentText,
            filesProviderRef.current?.() ?? [],
            slashCommandsRef.current ?? [],
            workspaceRootRef.current,
            undefined,
            skillsProviderRef.current,
          );

          if (inlineGhostSuffix) {
            buffer.setText(`${currentText}${inlineGhostSuffix}`);
            syncInputFromBuffer();
            return;
          }
        }
      }
    }

    // ── Toggle shortcut help on the profile's help chord when input is empty ──
    if (activeKeybindings.matches('toggleShortcutsHelp', keyEvent)) {
      const currentText = textBufferRef.current.getText();
      if (currentText.trim() === '' || currentText.trim() === '?') {
        if (currentText.trim() === '?') {
          textBufferRef.current.setText('');
          syncInputFromBuffer();
        }
        setShowShortcuts(prev => !prev);
        return;
      }
    }

    // ── Auto-hide shortcut help on editable keys ──
    if (showShortcutsRef.current) {
      const isNavigationKey = key.escape || key.tab || key.return || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow;
      const isModifierKey = key.ctrl || key.meta;
      if ((!isNavigationKey && !isModifierKey && char) || key.backspace || key.delete) {
        setShowShortcuts(false);
        // Fall through to process the key normally
      }
    }

    const buffer = textBufferRef.current;
    const textBeforeKey = buffer.getText();
    // A fresh draft queues during a turn. Explicit legacy mappings may steer
    // directly; a selected queue edit always has its own submit behavior.
    let submitChar = char;
    let submitKey = key;
    if (portableSteeringKey && editingQueueIndexRef.current !== null) {
      submitChar = '\r';
      submitKey = { ...key, return: true };
    }
    const saveSelectedQueueEdit = editingQueueIndexRef.current !== null && isShiftEnterKey(char, key);
    // Shell, slash, and :alias inputs skip this split and run at once.
    if (isWorkingRef.current && enableQueueInputRef.current && editingQueueIndexRef.current === null && onSteerRef.current && textBeforeKey.trim().length > 0 && canSteerComposerInput(textBeforeKey)) {
      const shiftEnter = isShiftEnterKey(char, key);
      const plainEnter = !shiftEnter && key.return === true && !key.meta && !key.ctrl;
      const steerKey = enterWhileWorkingRef.current === 'steer'
        ? plainEnter
        : enterWhileWorkingRef.current === 'queue' && shiftEnter;
      if (steerKey) {
        const steered = textBeforeKey;
        buffer.setText('');
        clearInkHiddenPastes(pasteStateRef.current);
        dismissAutocompleteState();
        syncInputFromBuffer();
        setCtrlCCount(0);
        onSteerRef.current(steered);
        return;
      }
      if (enterWhileWorkingRef.current === 'steer' && shiftEnter) {
        // Shift+Enter queues: hand the buffer a plain Enter so the submit path runs.
        submitChar = '\r';
        submitKey = { ...key, return: true, shift: false, meta: false };
      }
    }
    if (saveSelectedQueueEdit) {
      submitChar = '\r';
      submitKey = { ...key, return: true, shift: false, meta: false };
    }
    const result = handleInkTextBufferInput(buffer, submitChar, submitKey, activeKeybindings);

    if (result === 'submit') {
      historyNavigationRef.current = null;
      const pasteState = pasteStateRef.current;
      
      // Keep the compact paste marker editable in the Composer while resolving
      // it back to the actual pasted text only at submit time.
      let text = resolveInkHiddenPastes(buffer.getText(), pasteState);
      text = text.trim();

      // `~axo` belongs to Axo: it never becomes a turn, a queued message, or history.
      const axoCommand = onAxoCommandRef.current ? parseAxoInput(text) : null;
      if (axoCommand) {
        clearInkComposerInputForSubmit(buffer, pasteState, {
          setInput,
          setCursorOffset,
          onInputChange: (value) => notifyParentInputChange(onInputChangeRef.current, value),
          clearPendingInputSync: () => {
            pendingInputSyncRef.current = null;
            if (inputSyncTimerRef.current) {
              clearTimeout(inputSyncTimerRef.current);
              inputSyncTimerRef.current = null;
            }
          },
        });
        dismissAutocompleteState();
        onAxoCommandRef.current?.(axoCommand);
        return;
      }

      const goalEdit = editingGoalRef.current;

      if (goalEdit !== null) {
        if (!goalItemsRef.current.some((item) => goalTargetKey(item) === goalTargetKey(goalEdit))) return;
        clearInkComposerInputForSubmit(buffer, pasteState, {
          setInput,
          setCursorOffset,
          onInputChange: (value) => notifyParentInputChange(onInputChangeRef.current, value),
          clearPendingInputSync: () => {
            pendingInputSyncRef.current = null;
            if (inputSyncTimerRef.current) {
              clearTimeout(inputSyncTimerRef.current);
              inputSyncTimerRef.current = null;
            }
          },
        });
        dismissAutocompleteState();
        goalSelectionIndexRef.current = null;
        editingGoalRef.current = null;
        setGoalSelectionIndex(null);
        setEditingGoal(null);

        if (text.length > 0) {
          void onEditGoalObjectiveRef.current?.({ ...goalEdit, objective: text });
        }
        return;
      }

      const editingIndex = editingQueueIndexRef.current;

      if (editingIndex !== null) {
        const selectedIdentity = editingQueueIdentityRef.current;
        const currentIndex = selectedIdentity?.sequence === undefined
          ? editingIndex
          : queuedInstructionSequencesRef.current?.indexOf(selectedIdentity.sequence) ?? -1;
        if (currentIndex < 0) {
          queueSelectionIndexRef.current = null;
          editingQueueIndexRef.current = null;
          editingQueueIdentityRef.current = null;
          setQueueSelectionIndex(null);
          setEditingQueueIndex(null);
          return;
        }
        if (text && peerComposerRef.current.submit(text, {
          onInstruction: (value, metadata) => onReplaceQueuedInstructionRef.current?.(currentIndex, value, metadata),
          onAccepted: kind => {
            if (kind === 'direct') onRemoveQueuedInstructionRef.current?.(currentIndex);
            if (editingQueueIndexRef.current !== editingIndex) return;
            dismissAutocompleteState();
            queueSelectionIndexRef.current = null;
            editingQueueIndexRef.current = null;
            editingQueueIdentityRef.current = null;
            setQueueSelectionIndex(null);
            setEditingQueueIndex(null);
          },
        })) return;
        const steerSelectedQueueMessage = Boolean(
          !saveSelectedQueueEdit
          && text
          && isWorkingRef.current
          && canSteerComposerInput(text)
          && onSteerQueuedInstructionRef.current,
        );
        if (steerSelectedQueueMessage) {
          if (!selectedIdentity || !onSteerQueuedInstructionRef.current?.(currentIndex, selectedIdentity.sequence, selectedIdentity.text, text)) {
            return;
          }
        }
        clearInkComposerInputForSubmit(buffer, pasteState, {
          setInput,
          setCursorOffset,
          onInputChange: (value) => notifyParentInputChange(onInputChangeRef.current, value),
          clearPendingInputSync: () => {
            pendingInputSyncRef.current = null;
            if (inputSyncTimerRef.current) {
              clearTimeout(inputSyncTimerRef.current);
              inputSyncTimerRef.current = null;
            }
          },
        });
        dismissAutocompleteState();
        queueSelectionIndexRef.current = null;
        editingQueueIndexRef.current = null;
        editingQueueIdentityRef.current = null;
        setQueueSelectionIndex(null);
        setEditingQueueIndex(null);

        if (steerSelectedQueueMessage) return;
        if (text.length > 0) {
          onReplaceQueuedInstructionRef.current?.(currentIndex, text);
        } else {
          onRemoveQueuedInstructionRef.current?.(currentIndex);
        }
        return;
      }
      
      if (!text) {
        return;
      }
      if (peerComposerRef.current.submit(text)) return;
      clearInkComposerInputForSubmit(buffer, pasteState, {
        setInput,
        setCursorOffset,
        onInputChange: (value) => notifyParentInputChange(onInputChangeRef.current, value),
        clearPendingInputSync: () => {
          pendingInputSyncRef.current = null;
          if (inputSyncTimerRef.current) {
            clearTimeout(inputSyncTimerRef.current);
            inputSyncTimerRef.current = null;
          }
        },
      });
      dismissAutocompleteState();
      void inputHistory.record(text, workspaceRootRef.current ?? process.cwd()).catch(() => {});
      onInstructionRef.current(text);

      return;
    }

    if (result === 'handled') {
      const { text: currentText, cursorOffset: currentOffset } = syncInputFromBuffer();
      if (currentText !== textBeforeKey) historyNavigationRef.current = null;
      const bufferRevision = buffer.getRevision();

      // Immediate mention detection so Tab works after rapid typing even
      // before React effects have run the derived suggestion pass.
      peerComposerRef.current.update(currentText, currentOffset);
      if (currentText.trim() === '') {
        dismissAutocompleteState();
        clearSkillRecheck();
        immediateAutocompleteRef.current = {
          bufferRevision,
          peersProvider: peersProviderRef.current,
          peerDirectoryVersion: peerDirectoryVersionRef.current,
          filesProvider: filesProviderRef.current,
          workspaceFilesVersion: workspaceFilesVersionRef.current,
          slashCommands: slashCommandsRef.current,
          skillsProvider: skillsProviderRef.current,
          skillRecheckTick: skillRecheckTickRef.current,
          needsSkillRecheck: false,
          messageTargetsProvider: messageTargetsProviderRef.current,
        };
        return;
      }

      const provider = filesProviderRef.current;
      if (provider) {
        const mention = matchFileMention(currentText, currentOffset);
        if (mention) {
          const files = provider();
          const matchingFiles = buildFileMentionSuggestions(files, mention.seed, 5);
          if (matchingFiles.length > 0) {
            fileMentionStartIndexRef.current = mention.startIndex;
            fileMentionSuggestionsRef.current = parseFileSuggestions(matchingFiles);
            fileMentionVisibleRef.current = true;
            fileMentionActiveIndexRef.current = Math.min(fileMentionActiveIndexRef.current, matchingFiles.length - 1);
            setFileMentionSuggestions(fileMentionSuggestionsRef.current);
            setFileMentionVisible(true);
            setFileMentionActiveIndex(prev => Math.min(prev, matchingFiles.length - 1));
          } else {
            clearFileMentionSuggestions();
          }
        } else {
          clearFileMentionSuggestions();
        }
      } else {
        clearFileMentionSuggestions();
      }

      // Immediate slash command detection (same pattern as file mentions)
      const cmds = slashCommandsRef.current;
      if (cmds && cmds.length > 0) {
        const trimmed = currentText.replace(/^\s+/, '');
        if (trimmed.startsWith('/')) {
          const subcmdResult = buildSubcommandSuggestions(trimmed, cmds);
          if (subcmdResult !== null) {
            if (subcmdResult.length > 0) {
              const slashMatch = matchSlashCommand(currentText, currentOffset);
              slashStartIndexRef.current = slashMatch?.startIndex ?? 0;
              slashFullMatchRef.current = trimmed;
              slashSuggestionsRef.current = subcmdResult;
              slashVisibleRef.current = true;
              slashNavigatedRef.current = false;
              slashActiveIndexRef.current = 0;
              setSlashSuggestions(subcmdResult);
              setSlashVisible(true);
              setSlashActiveIndex(0);
            } else {
              clearSlashSuggestions();
            }
          } else {
            const slashMatch = matchSlashCommand(currentText, currentOffset);
            if (slashMatch) {
              const slashSuggs = buildSlashSuggestions(slashMatch.seed, cmds);
              if (slashSuggs.length > 0) {
                slashStartIndexRef.current = slashMatch.startIndex;
                slashFullMatchRef.current = currentText.slice(slashMatch.startIndex);
                slashSuggestionsRef.current = slashSuggs;
                slashVisibleRef.current = true;
                slashNavigatedRef.current = false;
                slashActiveIndexRef.current = 0;
                setSlashSuggestions(slashSuggs);
                setSlashVisible(true);
                setSlashActiveIndex(0);
              } else {
                clearSlashSuggestions();
              }
            } else {
              clearSlashSuggestions();
            }
          }
        } else {
          clearSlashSuggestions();
        }
      } else {
        clearSlashSuggestions();
      }

      let needsSkillRecheck = false;
      const skillProvider = skillsProviderRef.current;
      if (skillProvider) {
        const skillMention = matchSkillMention(currentText, currentOffset);
        if (skillMention) {
          const skillSuggs = buildSkillSuggestions(skillMention.seed, skillProvider());
          needsSkillRecheck = skillSuggs.length === 0;
          if (skillSuggs.length > 0) {
            skillStartIndexRef.current = skillMention.startIndex;
            skillSuggestionsRef.current = skillSuggs;
            skillVisibleRef.current = true;
            skillActiveIndexRef.current = Math.min(skillActiveIndexRef.current, skillSuggs.length - 1);
            setSkillSuggestions(skillSuggs);
            setSkillVisible(true);
            setSkillActiveIndex(prev => Math.min(prev, skillSuggs.length - 1));
          } else {
            clearSkillSuggestions();
          }
        } else {
          clearSkillSuggestions();
        }
      } else {
        clearSkillSuggestions();
      }
      if (!needsSkillRecheck) {
        clearSkillRecheck();
      }

      const targetProvider = messageTargetsProviderRef.current;
      if (targetProvider) {
        const targetMention = matchTargetMention(currentText, currentOffset);
        const targetSuggs = targetMention ? buildTargetSuggestions(targetMention.seed, targetProvider()) : [];
        if (targetMention && targetSuggs.length > 0) {
          targetStartIndexRef.current = targetMention.startIndex;
          targetSuggestionsRef.current = targetSuggs;
          targetVisibleRef.current = true;
          targetActiveIndexRef.current = Math.min(targetActiveIndexRef.current, targetSuggs.length - 1);
          setTargetSuggestions(targetSuggs);
          setTargetVisible(true);
          setTargetActiveIndex(prev => Math.min(prev, targetSuggs.length - 1));
        } else {
          clearTargetSuggestions();
        }
      } else {
        clearTargetSuggestions();
      }

      immediateAutocompleteRef.current = {
        bufferRevision,
        peersProvider: peersProviderRef.current,
        peerDirectoryVersion: peerDirectoryVersionRef.current,
        filesProvider: filesProviderRef.current,
        workspaceFilesVersion: workspaceFilesVersionRef.current,
        slashCommands: slashCommandsRef.current,
        skillsProvider: skillsProviderRef.current,
        skillRecheckTick: skillRecheckTickRef.current,
        needsSkillRecheck,
        messageTargetsProvider: messageTargetsProviderRef.current,
      };
      return;
    }
  }, [
    acceptActiveAutocompleteSuggestion,
    beginGoalEdit,
    clearFileMentionSuggestions,
    clearSkillRecheck,
    clearSkillSuggestions,
    clearSlashSuggestions,
    clearTargetSuggestions,
    dismissAutocompleteState,
    handleTranscriptPointer,
    insertPastedText,
    inputHistory,
    mouseComposerCursor,
    stdout,
    syncBufferViewport,
    syncInputFromBuffer,
  ]);

  // Extra safety: wrap in a ref so useInput never re-registers even if
  // the above callback identity changes unexpectedly.
  const handleInputRef = useRef(handleInput);
  handleInputRef.current = handleInput;
  const stableHandleInput = useCallback((char: string, key: InkKey) => {
    const typedAhead = pasteStateRef.current.isInPaste ? null : splitTypedAheadEnter(char, key);
    if (typedAhead === null) {
      handleInputRef.current(char, key);
      return;
    }
    const enterFirst = char.startsWith('\r');
    if (!enterFirst) handleInputRef.current(typedAhead, key);
    handleInputRef.current('\r', { ...key, return: true });
    if (enterFirst) handleInputRef.current(typedAhead, key);
  }, []);

  const handlePaste = useCallback((pastedText: string) => {
    if (state.agentRunsPanelVisible || teamViewVisible || swarmViewVisible || dreamReviewOpen || dreamDialogOpen || selectionMenuOpen || (isWorkingRef.current && !enableQueueInputRef.current)) {
      return;
    }
    insertPastedText(pastedText);
  }, [insertPastedText, state.agentRunsPanelVisible, teamViewVisible, swarmViewVisible, dreamReviewOpen, dreamDialogOpen, selectionMenuOpen]);

  // Ink owns bracketed-paste framing at the stdin parser boundary. Its paste
  // channel buffers split protocol markers and keeps pasted bytes out of
  // useInput, so the composer receives the complete payload exactly once.
  usePaste(handlePaste);
  useInput(stableHandleInput, { isActive: !state.agentRunsPanelVisible && !teamViewVisible && !swarmViewVisible && !dreamReviewOpen && !dreamDialogOpen && !selectionMenuOpen });

  // Memoize tool outputs to prevent unnecessary re-renders
  // Static items use the entry id as key and never re-render
  const toolOutputItems = useMemo(() =>
    state.toolOutputs.slice(-MAX_TOOL_OUTPUT_ENTRIES),
    [state.toolOutputs]
  );
  const liveCommandItems = useMemo(() =>
    state.liveCommands.slice(-3),
    [state.liveCommands]
  );
  const expandedToolOutput = useMemo(() => {
    if (!state.expandedToolOutputId) return undefined;
    const entry = toolOutputItems.find((item) => (
      item.type !== 'batch' && item.id === state.expandedToolOutputId
    ));
    return entry?.type === 'batch' ? undefined : entry;
  }, [state.expandedToolOutputId, toolOutputItems]);

  // Calculate input width from a resize-aware hook.
  // With synchronized-output patching (InkRenderer), rapid resize re-renders
  // are batched atomically, so the old 100ms debounce is no longer needed
  // and was actually causing a layout lag during drag-resize.
  const windowSize = useTerminalWindowSize();
  const inputWidth = fullScreenTranscript ? fullScreenFooterWidth(windowSize.columns ?? 80) : getPromptBlockWidth(windowSize.columns);
  const composerNextPromptSuggestion = useMemo(() => {
    if (
      state.isWorking ||
      input.trim().length > 0 ||
      slashVisible ||
      fileMentionVisible ||
      skillVisible
    ) {
      return undefined;
    }
    const suggestion = suggestionProvider?.();
    if (!suggestion?.trim()) {
      return undefined;
    }
    if (matchesCurrentAssistantResponseSuggestion(suggestion, state)) {
      return undefined;
    }
    return suggestion;
  }, [
    input,
    suggestionProvider,
    state.finalResponse,
    state.chatMessages,
    state.suggestionRefreshId,
    state.isWorking,
    slashVisible,
    fileMentionVisible,
    skillVisible,
  ]);
  const composerInlineGhostSuffix = useMemo(() => {
    if (!input || input.includes('\n')) {
      return undefined;
    }
    if (input.trimStart().startsWith('!')) {
      return undefined;
    }
    return getInlineGhostCompletionSuffix(
      input,
      filesProvider?.() ?? [],
      slashCommands ?? [],
      workspaceRoot,
      undefined,
      skillsProvider,
    ) ?? undefined;
  }, [
    input,
    filesProvider,
    slashCommands,
    workspaceRoot,
    skillsProvider,
    state.suggestionRefreshId,
    state.workspaceFilesVersion,
  ]);
  const chatHistoryItems = useMemo<ChatHistoryItem[]>(() => {
    const sourceMessages = state.chatMessages.length > 0
      ? state.chatMessages
      : state.userMessages.map((content): ChatLogMessage => ({ role: 'user', content }));

    return sourceMessages.map((message, index) => ({
        index,
        key: `${state.chatHistoryEpoch}:${index}`,
        message,
      }));
  }, [state.chatHistoryEpoch, state.chatMessages, state.userMessages]);
  const staticChatMessageOffset = Math.min(
    Math.max(0, state.staticChatMessageOffset),
    chatHistoryItems.length
  );
  const staticChatHistoryItems = useMemo(
    () => chatHistoryItems.slice(staticChatMessageOffset),
    [chatHistoryItems, staticChatMessageOffset]
  );
  const chatIncludesToolOutput = useMemo(() =>
    state.chatMessages.some((message) => message.role === 'tool' || message.role === 'tool_batch'),
    [state.chatMessages]
  );
  const chatIncludesFinalResponse = useMemo(() => {
    const finalResponse = state.finalResponse?.trim();
    if (!finalResponse || state.isWorking) {
      return false;
    }
    return state.chatMessages.some((message) =>
      message.role === 'assistant' && message.content === finalResponse
    );
  }, [state.chatMessages, state.finalResponse, state.isWorking]);

  // Compute border style to match readline/terminal regions behavior
  const inputBorderStyle: InputBorderStyle = (() => {
    if (/^[\s\u200B-\u200D\uFEFF]*!/u.test(input)) {
      return 'shell';
    }
    if (interactionMode === 'plan') {
      return 'plan';
    }
    return 'default';
  })();
  const effectiveLineExtensions = state.lineExtensions ?? lineExtensions;
  const effectiveConfiguredLineExtensions = state.configuredLineExtensions;
  const effectiveRuntimeLineExtensions = state.extensionLineExtensions;

  // Chat-log entries carry no id. A result that has details is matched to its tool output
  // entry so a click can open that one; the decorated message is reused to keep the
  // transcript's per-message format cache warm.
  const expandableChatMessages = useRef(new WeakMap<ChatLogMessage, FullScreenMessage>());
  const expandedDetailsMessage = useMemo((): FullScreenMessage | undefined => expandedToolOutput?.expandedOutput ? {
    role: 'tool',
    tool: expandedToolOutput.tool,
    success: expandedToolOutput.success,
    ...(expandedToolOutput.interrupted ? { interrupted: true } : {}),
    detailsId: expandedToolOutput.id,
    expanded: true,
    content: expandedToolOutput.expandedOutput,
  } : undefined, [expandedToolOutput]);
  const fullScreenDetailsIds = useMemo(
    () => (fullScreenTranscript ? buildFullScreenDetailsIds(toolOutputItems) : EMPTY_FULL_SCREEN_DETAILS_IDS),
    [fullScreenTranscript, toolOutputItems],
  );
  const fullScreenHistory = useMemo(
    () => (fullScreenTranscript
      ? buildFullScreenHistory({
          chatHistoryItems,
          chatIncludesToolOutput,
          toolOutputItems,
          detailsIds: fullScreenDetailsIds,
          expandableChatMessages: expandableChatMessages.current,
        })
      : EMPTY_FULL_SCREEN_HISTORY),
    [fullScreenTranscript, fullScreenDetailsIds, chatHistoryItems, chatIncludesToolOutput, toolOutputItems],
  );
  const fullScreenTail = useMemo(
    () => (fullScreenTranscript
      ? buildFullScreenTail({
          liveCommandItems,
          thinking: state.thinking,
          isWorking: state.isWorking,
          streamingResponse: state.streamingResponse,
          chatIncludesFinalResponse,
          finalResponse: state.finalResponse,
          computerUseSteps: state.computerUseSteps,
          notifications: state.notifications,
        })
      : EMPTY_FULL_SCREEN_MESSAGES),
    [
      fullScreenTranscript,
      liveCommandItems,
      state.thinking,
      state.isWorking,
      state.streamingResponse,
      chatIncludesFinalResponse,
      state.finalResponse,
      state.computerUseSteps,
      state.notifications,
    ],
  );
  const fullScreenMessages = useMemo(
    () => (fullScreenTranscript
      ? assembleFullScreenMessages(fullScreenHistory, fullScreenTail, expandedDetailsMessage)
      : EMPTY_FULL_SCREEN_MESSAGES),
    [fullScreenTranscript, fullScreenHistory, fullScreenTail, expandedDetailsMessage],
  );

  // In full-screen mode these views sit behind the frame's left gutter and get that much less room.
  const panelColumns = fullScreenTranscript && windowSize.columns !== undefined ? windowSize.columns - FULL_SCREEN_GUTTER : windowSize.columns;
  const showDreamScreensaver = Boolean(
    state.dreamActive
    && state.dreamScreensaverEnabled !== false
    && !state.isWorking
    && input.length === 0
    && !state.agentRunsPanelVisible
    && !teamViewVisible
    && !swarmViewVisible
    && !dreamReviewOpen
    && !dreamDialogOpen
    && !selectionMenuOpen
  );
  const fullScreenDreamActive = dreamDialogOpen || showDreamScreensaver;
  const bottom = state.agentRunsPanelVisible ? (
        <AgentRunsPanel
          snapshot={state.agentRuns ?? { runs: [], updatedAt: 0 }}
          source={state.agentRunsSource}
          terminalRows={windowSize.rows}
          terminalColumns={panelColumns}
          onClose={() => onCloseAgentRunsPanel?.()}
          onCancel={onCancelAgentRun}
          onMessage={onMessageAgentRun}
          onCtrlC={onCtrlC}
        />
      ) : teamViewVisible && state.teamActivity?.team ? (
        <TeamPanel key={`${state.teamActivity.team.name}:${state.teamActivity.team.createdAt}`}
          team={state.teamActivity.team} tasks={state.teamActivity.tasks}
          keybindings={keybindings} terminalRows={windowSize.rows} terminalColumns={panelColumns}
          onHide={() => onToggleTeamPanelRef.current?.()}
          onCommand={command => onInstructionRef.current(command)} onCtrlC={onCtrlC} />
      ) : swarmViewVisible && state.swarmActivity ? (
        <SwarmPanel
          snapshot={state.swarmActivity}
          interactive={true}
          initialTab={state.swarmPanelTab}
          onClose={onCloseSwarmPanel}
          onCommand={onSwarmCommand}
          onCtrlC={onCtrlC}
          terminalRows={windowSize.rows}
          terminalColumns={panelColumns}
        />
      ) : dreamReviewOpen ? (
        <DreamReviewPanel
          entries={state.dreamReviewEntries ?? []}
          interactive={true}
          onAct={onDreamReviewAct}
          onKeep={onDreamReviewKeep}
          onDismiss={onDreamReviewDismiss}
          onClose={onCloseDreamReview}
          onCtrlC={onCtrlC}
          terminalRows={windowSize.rows}
          terminalColumns={panelColumns}
        />
      ) : fullScreenDreamActive ? (
        <DreamScreensaver
          activeLenses={state.dreamLenses}
          savedCount={state.dreamDigestCount ?? 0}
          terminalColumns={panelColumns}
          terminalRows={windowSize.rows}
          fullScreen={true}
          dialogMode={dreamDialogOpen}
          dreamState={state.dreamState}
          isDreaming={Boolean(state.dreamActive)}
          activityLog={state.dreamActivityLog}
          liveInsights={state.dreamLiveInsights}
          onReview={onDreamDialogReview}
          onDreamAgain={onDreamDialogRunAgain}
          onClose={onCloseDreamDialog}
          onCtrlC={onCtrlC}
        />
      ) : selectionMenuText !== null ? (
        <SelectionContextMenu
          selectedText={selectionMenuText}
          interactive={true}
          terminalColumns={panelColumns}
          onAction={handleSelectionContextAction}
          onClose={() => setSelectionMenuText(null)}
          onCtrlC={onCtrlC}
        />
      ) : <FixedBottom
        axo={state.axo}
        lastTurnOutcome={state.lastTurnOutcome}
        onAxoGone={onAxoGone}
        fullScreen={Boolean(fullScreenTranscript)}
        goalEditUnavailable={editedGoalUnavailable}
        onWorkingSpinnerFrame={onWorkingSpinnerFrame}
        announcement={state.announcement}
        feedbackSurvey={state.feedbackSurvey}
        tip={state.tip}
        terminalColumns={windowSize.columns ?? process.stdout.columns ?? 80}
        terminalRows={windowSize.rows}
        isWorking={state.isWorking}
        status={state.status}
        elapsed={state.elapsed}
        tokens={state.tokens}
        queuedInstructions={state.queuedInstructions}
        queueSteeringEnabled={enableQueueInput && Boolean(onSteerQueuedInstruction)}
        selectedQueueIndex={queueSelectionIndex}
        completionStats={
          // The renderer archives a summary into the transcript and clears this
          // in the same update, so every finished turn keeps its own row.
          state.completionStats
        }
        activityItems={state.activityItems ?? []}
        lanes={state.lanes}
        laneView={state.laneView}
        laneFocusIndex={laneNavigation.focusedIndex}
        laneCancelArmed={laneNavigation.cancelArmed}
        onLaneRowLayoutChange={laneNavigation.onRowLayoutChange}
        placeholderText={state.laneView ? `→ ${state.laneView.lane.name}  message this lane · Esc for main` : undefined}
        teamActivity={state.teamActivity}
        teamPanelVisible={state.teamPanelVisible}
        swarmActivity={state.swarmActivity}
        dreamActive={state.dreamActive}
        dreamLenses={state.dreamLenses}
        showDreamScreensaver={showDreamScreensaver}
        panelColumns={panelColumns}
        dreamDigestCount={state.dreamDigestCount}
        goalActivity={state.goalActivity}
        goalPanelVisible={state.goalPanelVisible}
        selectedGoalIndex={goalSelectionIndex}
        onGoalRowLayoutChange={handleGoalRowLayoutChange}
        commandResult={state.commandResult}
        enableQueueInput={enableQueueInput}
        input={input}
        cursorOffset={cursorOffset}
        ctrlCCount={ctrlCCount}
        contextPercent={state.contextPercent}
        contextTokens={state.contextTokens}
        provider={state.provider}
        model={state.model}
        planLabel={state.planLabel}
        usageLabel={state.usageLabel}
        lineExtensions={effectiveLineExtensions}
        configuredLineExtensions={effectiveConfiguredLineExtensions}
        runtimeLineExtensions={effectiveRuntimeLineExtensions}
        fileMentionDropdown={
          <FileMentionDropdown
            suggestions={fileMentionSuggestions}
            activeIndex={fileMentionActiveIndex}
            visible={fileMentionVisible && enableQueueInput}
          />
        }
        peerMentionDropdown={<PeerMentionDropdown {...peerComposer.view} />}
        skillMentionDropdown={
          <SkillMentionDropdown
            suggestions={skillSuggestions}
            activeIndex={skillActiveIndex}
            visible={skillVisible && enableQueueInput}
          />
        }
        messageTargetDropdown={
          <MessageTargetDropdown
            suggestions={targetSuggestions}
            activeIndex={targetActiveIndex}
            visible={targetVisible}
          />
        }
        slashCommandDropdown={
          <SlashCommandDropdown
            suggestions={slashSuggestions}
            activeIndex={slashActiveIndex}
            visible={slashVisible && enableQueueInput}
          />
        }
        inputWidth={inputWidth}
        borderStyle={inputBorderStyle}
        nextPromptSuggestion={composerNextPromptSuggestion}
        inlineGhostSuffix={composerInlineGhostSuffix}
        mouseComposerCursor={mouseComposerCursor}
        keybindings={keybindings}
        isReadingHistory={isReadingHistory || fullScreenTranscript?.searchQuery != null}
        enableMouseTargetControls={mouseComposerCursor && (
          liveCommandItems.length > 0
          || (state.goalPanelVisible && goalItemsRef.current.length > 0)
        )}
        onComposerLayoutChange={handleComposerLayoutChange}
        showShortcuts={showShortcuts}
        interactionMode={interactionMode}
        showModeLabel={state.showModeLabel ?? true}
        taskListPosition={taskListPosition}
      />;

  if (fullScreenTranscript) return <FullScreenMouseContext.Provider value={fullScreenOwnsMouse}>
    {state.agentRunsPanelVisible || teamViewVisible || swarmViewVisible || dreamReviewOpen || fullScreenDreamActive ? <FullScreenInset rows={windowSize.rows ?? 24}>{bottom}</FullScreenInset> : <FullScreenFrame
      model={fullScreenTranscript} messages={fullScreenMessages} detailsId={liveCommandItems.slice().reverse().find(entry => entry.isExpanded)?.id ?? expandedToolOutput?.id}
      rows={windowSize.rows ?? 24} columns={windowSize.columns ?? 80}
      footer={bottom}
      workspaceRoot={workspaceRoot}
      notice={state.mobileConnected ? `✓ ${t('ui.mobileConnected')}` : undefined}
    />}
  </FullScreenMouseContext.Provider>;

  return (
    <Box flexDirection="column">
      {liveCommandItems.map((item) => (
        <LiveCommandBlock
          key={item.id}
          entry={item}
          onLayoutChange={(layout) => handleLiveCommandLayoutChange(item.id, layout)}
        />
      ))}

      <Static key={`chat-history-${state.chatHistoryEpoch}`} items={staticChatHistoryItems}>
        {({ message, index, key }) => (
          <ChatHistoryMessage key={`chat-${key}`} message={message} index={index} />
        )}
      </Static>

      {/* Tool outputs - rendered dynamically so Ink manages them during resize.
          Components are memoized so React skips execution when data is unchanged. */}
      {!chatIncludesToolOutput && toolOutputItems.map((item: ToolOutputItem) => (
        item.type === 'batch'
          ? <ToolOutputBatchStatic key={item.id} entry={item as ToolOutputBatchEntry} />
          : <ToolOutputStatic key={item.id} entry={item as ToolOutputEntry} />
      ))}

      {expandedToolOutput ? <ExpandedToolOutput key={expandedToolOutput.id} entry={expandedToolOutput} terminalRows={windowSize.rows} terminalColumns={windowSize.columns} /> : null}

      <ComputerUseProgress steps={state.computerUseSteps ?? []} />

      {/* Dynamic content section */}
      <DynamicContent
        thinking={state.thinking}
        streamingResponse={state.streamingResponse}
        finalResponse={chatIncludesFinalResponse ? null : state.finalResponse}
        isWorking={state.isWorking}
      />

      <NotificationStack notifications={state.notifications} />

      {/* Fixed bottom section - always renders for layout stability */}
      {bottom}
    </Box>
  );
}

/**
 * Memoized dynamic content (thinking, final response)
 */
interface DynamicContentProps {
  thinking: string | null;
  finalResponse: string | null;
  streamingResponse?: string | null;
  isWorking: boolean;
}

const DynamicContent = memo(function DynamicContent({
  thinking,
  finalResponse,
  streamingResponse,
  isWorking
}: DynamicContentProps) {
  // Parse final response to detect SITREP sections
  const content = useMemo(() => {
    if (!finalResponse || isWorking) return null;

    // Check if this contains a SITREP block
    const sitrepMatch = finalResponse.match(/SITREP:\s*\n([\s\S]*?)(?=\n\n|$)/);
    if (sitrepMatch) {
      const sitrepText = sitrepMatch[0];
      const sitrepProps = parseSitrepText(sitrepText);
      const beforeSitrep = finalResponse.slice(0, sitrepMatch.index).trim();
      const afterSitrep = finalResponse.slice(sitrepMatch.index! + sitrepText.length).trim();

      return {
        before: beforeSitrep || null,
        sitrep: sitrepProps,
        after: afterSitrep || null
      };
    }

    // No SITREP, return plain text
    return { before: finalResponse, sitrep: null, after: null };
  }, [finalResponse, isWorking]);

  return (
    <>
      {/* Thinking output: a final-turn thought stays above its reply while idle */}
      <ThinkingOutput thought={thinking} />

      {isWorking && streamingResponse && (
        <Box marginTop={1}><MarkdownDiffContent content={streamingResponse} markdown /></Box>
      )}

      {/* Final response (when not working) */}
      {content && (
        <>
          {content.before && (
            <Box marginTop={1}>
              <MarkdownDiffContent content={content.before} markdown />
            </Box>
          )}
          {content.sitrep && (
            <SitrepMessage
              done={content.sitrep.done}
              files={content.sitrep.files}
              status={content.sitrep.status}
              next={content.sitrep.next}
              verify={content.sitrep.verify}
            />
          )}
          {content.after && (
            <Box marginTop={1}>
              <MarkdownDiffContent content={content.after} markdown />
            </Box>
          )}
        </>
      )}
    </>
  );
}, (prev, next) => {
  return prev.thinking === next.thinking &&
         prev.finalResponse === next.finalResponse &&
         prev.streamingResponse === next.streamingResponse &&
         prev.isWorking === next.isWorking;
});

const ChatHistoryMessage = memo(function ChatHistoryMessage({
  message,
  index,
}: {
  message: ChatLogMessage;
  index: number;
}) {
  if (message.role === 'image') {
    return <Box flexDirection="column">{(message.preview?.lines ?? [message.content]).map((line, row) =>
      <Text key={row} wrap="truncate">{line}</Text>
    )}</Box>;
  }

  if (message.role === 'user') {
    return (
      <UserMessage>
        {message.content}
      </UserMessage>
    );
  }

  if (message.role === 'tool') {
    return (
      <ToolOutputStatic
        entry={{
          id: `chat-tool-${index}`,
          tool: message.tool ?? 'tool',
          success: message.success ?? true,
          ...(message.interrupted ? { interrupted: true } : {}),
          output: message.content,
          expandedOutput: message.expandedOutput,
          timestamp: index,
        }}
      />
    );
  }

  if (message.role === 'tool_batch') {
    return (
      <ToolOutputBatchStatic
        entry={{
          id: `chat-tool-batch-${index}`,
          type: 'batch',
          groups: message.groups ?? [],
          allSuccess: message.success ?? true,
          timestamp: index,
        }}
      />
    );
  }

  if (message.role === 'tool_call') {
    return <ToolCallHistoryMessage tool={toolDisplayLabel(message.tool ?? 'tool', 'running')} detail={message.content} />;
  }

  if (message.role === 'completion') {
    return <CompletionHistoryMessage content={message.content} />;
  }

  if (message.role === 'thinking') {
    return <ThinkingHistoryMessage content={message.content} />;
  }

  if (message.role === 'notification') {
    return <NotificationHistoryMessage content={message.content} />;
  }

  return (
    <Box marginTop={1}>
      <MarkdownDiffContent content={message.content} markdown={message.renderMarkdown !== false} />
    </Box>
  );
});

const ToolCallHistoryMessage = memo(function ToolCallHistoryMessage({
  tool,
  detail,
}: {
  tool: string;
  detail: string;
}) {
  const { colors } = useTheme();

  return (
    <Box marginBottom={1}>
      <Text color={colors.accent}>⠋</Text>
      <Text bold> {tool}</Text>
      {detail ? <Text color={colors.muted}> {detail}</Text> : null}
    </Box>
  );
});

const MarkdownDiffContent = memo(function MarkdownDiffContent({
  content,
  markdown = false,
}: {
  content: string;
  /** Assistant text: render as terminal markdown when `ui.renderMarkdown` is on. */
  markdown?: boolean;
}) {
  const segments = useMemo(() => splitMarkdownDiffFences(content), [content]);

  return (
    <Box flexDirection="column">
      {segments.map((segment, index) => {
        if (segment.type === 'diff') {
          return <ThemedDiffOutput key={`diff-${index}`} output={segment.content} />;
        }
        if (markdown) {
          return <MarkdownText key={`text-${index}`} content={segment.content.trim()} />;
        }
        return (
          <Text key={`text-${index}`}>
            {renderTerminalMarkdown(segment.content.trim())}
          </Text>
        );
      })}
    </Box>
  );
});

const NotificationHistoryMessage = memo(function NotificationHistoryMessage({
  content,
}: {
  content: string;
}) {
  const { colors } = useTheme();
  const linked = useMemo(() => linkifyTerminalUrls(content), [content]);
  return (
    <Box marginTop={1}>
      <Text color={colors.warning}>{linked}</Text>
    </Box>
  );
});

const NotificationStack = memo(function NotificationStack({
  notifications,
}: {
  notifications: string[];
}) {
  const recentNotifications = notifications.slice(-MAX_VISIBLE_NOTIFICATIONS);
  if (recentNotifications.length === 0) {
    return null;
  }

  return (
    <Box flexDirection="column">
      {recentNotifications.map((content, index) => (
        <NotificationHistoryMessage key={`${index}-${content}`} content={content} />
      ))}
    </Box>
  );
}, (prev, next) => prev.notifications === next.notifications);

const ThinkingHistoryMessage = memo(function ThinkingHistoryMessage({
  content,
}: {
  content: string;
}) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  return (
    <Box marginTop={1}>
      <Text color={colors.dim} dimColor>{t('ui.thinking')}: {content}</Text>
    </Box>
  );
});

const CompletionHistoryMessage = memo(function CompletionHistoryMessage({
  content,
}: {
  content: string;
}) {
  const { colors } = useTheme();
  return (
    <Box marginTop={1}>
      <Text color={colors.muted}>{content}</Text>
    </Box>
  );
});

/**
 * Status section - status line, queue, completion stats
 * Memoized to prevent re-renders when only input changes
 */
interface StatusSectionProps {
  feedbackSurvey?: FeedbackSurveyState;
  fullScreen?: boolean;
  terminalRows?: number;
  onWorkingSpinnerFrame?: (frame: number) => void;
  isWorking: boolean;
  status: string;
  elapsed: string;
  tokens: string;
  queuedInstructions: string[];
  queueSteeringEnabled?: boolean;
  selectedQueueIndex: number | null;
  completionStats: { elapsed: string; tokens: string; status?: TurnCompletionStatus } | null;
  activityItems?: ActivityItem[];
  teamActivity?: TeamActivitySnapshot;
  teamShortcut?: string;
  teamPanelVisible: boolean;
  swarmActivity?: SwarmSnapshot | null;
  dreamActive?: boolean;
  dreamDigestCount?: number;
  goalActivity?: GoalSessionSnapshot;
  goalPanelVisible: boolean;
  selectedGoalIndex: number | null;
  onGoalRowLayoutChange?: (target: GoalEditRequest, layout: OutputLayout | null) => void;
  commandResult?: CommandResultState;
  contextPercent?: number;
  contextTokens?: ContextTokenDisplay;
  provider?: string;
  model?: string;
  taskListPosition: TaskListPosition;
  lineExtension?: LineExtension;
  tip?: TipLineState;
  columns: number;
}

interface QueuedInstructionsPanelProps {
  queuedInstructions: string[];
  queueSteeringEnabled?: boolean;
  selectedQueueIndex: number | null;
  maxRows: number;
}

function formatQueuedInstructionRow(instruction: string, width: number): string {
  const singleLine = instruction.replace(/\s+/g, ' ').trim();
  const maxLength = Math.max(20, width - 8);
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `${singleLine.slice(0, Math.max(0, maxLength - 1))}…`;
}

const QueuedInstructionsPanel = memo(function QueuedInstructionsPanel({
  queuedInstructions,
  queueSteeringEnabled,
  selectedQueueIndex,
  maxRows,
}: QueuedInstructionsPanelProps) {
  const { colors } = useTheme();
  const windowSize = useTerminalWindowSize();
  const width = getPromptBlockWidth(windowSize.columns);
  const focused = selectedQueueIndex !== null;
  const start = Math.max(0, Math.min((selectedQueueIndex ?? 0) - maxRows + 1, queuedInstructions.length - maxRows));
  const visibleInstructions = queuedInstructions.slice(start, start + maxRows);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color={colors.muted} bold>
        Queue · {queuedInstructions.length} pending
        {queueSteeringEnabled ? <Text bold={false}> · ctrl+s or ctrl+enter steer {focused ? 'selected' : 'next'}</Text> : null}
      </Text>
      {visibleInstructions.map((instruction, visibleIndex) => {
        const idx = start + visibleIndex;
        const selected = selectedQueueIndex === idx;
        const prefix = selected ? '›' : ' ';
        return (
          <Box key={`${idx}:${instruction}`}>
            <Text color={selected ? colors.accent : colors.muted} bold={selected}>
              {prefix} {idx + 1}. {formatQueuedInstructionRow(instruction, width)}
            </Text>
          </Box>
        );
      })}
      {queuedInstructions.length > visibleInstructions.length && <Text color={colors.muted} wrap="truncate">{queuedInstructions.length - visibleInstructions.length} more · ↑↓ to select</Text>}
      {focused && (
        <Text color={colors.muted}>
          enter edit, then steer · shift+enter save · delete remove · esc clear selection
        </Text>
      )}
    </Box>
  );
}, (prev, next) => (
  prev.queuedInstructions === next.queuedInstructions &&
  prev.queueSteeringEnabled === next.queueSteeringEnabled &&
  prev.selectedQueueIndex === next.selectedQueueIndex &&
  prev.maxRows === next.maxRows
));

const CommandResultPanel = memo(function CommandResultPanel({
  commandResult,
}: {
  commandResult: CommandResultState;
}) {
  const { colors } = useTheme();

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Text color={colors.accent} bold>{commandResult.command}</Text>
      <MarkdownDiffContent content={commandResult.output} />
    </Box>
  );
}, (previous, next) => (
  previous.commandResult.command === next.commandResult.command
  && previous.commandResult.output === next.commandResult.output
));

const StatusSection = memo(function StatusSection({
  fullScreen = false,
  terminalRows,
  onWorkingSpinnerFrame,
  isWorking,
  status,
  elapsed,
  tokens,
  queuedInstructions,
  queueSteeringEnabled,
  selectedQueueIndex,
  completionStats,
  activityItems = [],
  teamActivity,
  teamShortcut,
  teamPanelVisible,
  swarmActivity,
  dreamActive,
  dreamDigestCount,
  goalActivity,
  goalPanelVisible,
  selectedGoalIndex,
  onGoalRowLayoutChange,
  commandResult,
  contextPercent,
  contextTokens,
  provider,
  model,
  taskListPosition,
  lineExtension,
  tip,
  columns,
  feedbackSurvey,
}: StatusSectionProps) {
  const { colors } = useTheme();

  // Show queue or completion stats in a stable position
  const showQueue = queuedInstructions.length > 0 && isWorking;
  const showCompletionStats = !isWorking && completionStats;
  const showActivity = activityItems.length > 0;
  const survey = feedbackSurvey ? <FeedbackSurveyLine survey={feedbackSurvey} columns={columns} /> : null;

  return (
    <>
      {showActivity && taskListPosition === 'up' ? (
        <TaskActivityPanel items={activityItems} terminalRows={terminalRows} />
      ) : null}

      {/* A running turn has its status row right under the survey; an idle one keeps that row and
          the tip row blank, so there the survey goes below them, against the completion summary. */}
      {isWorking && survey}

      {/* Status line with spinner - always renders for stability */}
      <StatusLine
        isWorking={isWorking}
        status={status}
        elapsed={elapsed}
        tokens={tokens}
        queueCount={queuedInstructions.length}
        contextPercent={contextPercent}
        contextTokens={contextTokens}
        provider={provider}
        model={model}
        teamActivity={teamActivity}
        teamShortcut={teamShortcut}
        swarmActivity={swarmActivity}
        dreamActive={dreamActive}
        dreamDigestCount={dreamDigestCount}
        lineExtension={lineExtension}
        onSpinnerFrame={onWorkingSpinnerFrame}
      />
      <TipLine tip={tip} columns={columns} />

      {/* Keep interactive panels adjacent to the status line, before the composer. */}
      {commandResult && <CommandResultPanel commandResult={commandResult} />}
      {showActivity && taskListPosition === 'above-composer' ? (
        <TaskActivityPanel items={activityItems} terminalRows={terminalRows} />
      ) : null}
      {teamPanelVisible && teamActivity?.team && (
        <TeamPanel team={teamActivity.team} tasks={teamActivity.tasks} />
      )}
      {goalPanelVisible && goalActivity ? (
        <GoalPanel
          compact={fullScreen}
          snapshot={goalActivity}
          selectedIndex={selectedGoalIndex}
          onRowLayoutChange={onGoalRowLayoutChange}
        />
      ) : null}

      {/* Info section - either queue or completion stats, stable position */}
      {showQueue && (
        <QueuedInstructionsPanel
          maxRows={Math.max(1, Math.min(5, Math.floor((terminalRows ?? 24) / 4)))}
          queuedInstructions={queuedInstructions}
          queueSteeringEnabled={queueSteeringEnabled}
          selectedQueueIndex={selectedQueueIndex}
        />
      )}
      {!isWorking && survey ? <Box marginTop={showCompletionStats ? 1 : 0} flexDirection="column">{survey}</Box> : null}
      <IdleTipRow
        attached={!isWorking && survey !== null}
        summary={showCompletionStats ? formatCompletionSummary(showCompletionStats) : undefined}
        tip={tip?.kind === 'tip' ? tip.text : undefined}
        columns={columns}
      />
    </>
  );
}, (prev, next) => {
  // Only re-render if status-related props change
  return prev.fullScreen === next.fullScreen &&
         prev.feedbackSurvey === next.feedbackSurvey &&
         prev.isWorking === next.isWorking &&
         prev.terminalRows === next.terminalRows &&
         prev.status === next.status &&
         prev.elapsed === next.elapsed &&
         prev.tokens === next.tokens &&
         prev.contextPercent === next.contextPercent &&
         prev.contextTokens?.used === next.contextTokens?.used &&
         prev.contextTokens?.total === next.contextTokens?.total &&
         prev.queuedInstructions === next.queuedInstructions &&
         prev.queueSteeringEnabled === next.queueSteeringEnabled &&
         prev.selectedQueueIndex === next.selectedQueueIndex &&
         prev.completionStats?.elapsed === next.completionStats?.elapsed &&
         prev.completionStats?.tokens === next.completionStats?.tokens &&
         prev.completionStats?.status === next.completionStats?.status &&
         prev.activityItems === next.activityItems &&
         prev.teamActivity === next.teamActivity &&
         prev.teamShortcut === next.teamShortcut &&
         prev.teamPanelVisible === next.teamPanelVisible &&
         prev.swarmActivity === next.swarmActivity &&
         prev.dreamActive === next.dreamActive &&
         prev.dreamDigestCount === next.dreamDigestCount &&
         prev.goalActivity === next.goalActivity &&
         prev.goalPanelVisible === next.goalPanelVisible &&
         prev.selectedGoalIndex === next.selectedGoalIndex &&
         prev.onGoalRowLayoutChange === next.onGoalRowLayoutChange &&
         prev.commandResult?.command === next.commandResult?.command &&
         prev.commandResult?.output === next.commandResult?.output &&
         prev.provider === next.provider &&
         prev.model === next.model &&
         prev.tip === next.tip &&
         prev.columns === next.columns &&
         prev.taskListPosition === next.taskListPosition &&
         prev.lineExtension === next.lineExtension;
});

/** Keep passive composers memoized while refreshing cursor intent during active editing. */
interface InputLineWrapperProps {
  maxRows?: number;
  enableQueueInput: boolean;
  input: string;
  cursorOffset: number;
  /** Terminal width for InputLine */
  inputWidth: number;
  /** Border style for the input box */
  borderStyle?: InputBorderStyle;
  placeholderText?: string;
  nextPromptSuggestion?: string;
  inlineGhostSuffix?: string;
  enableHardwareCursor?: boolean;
  refreshHardwareCursor?: boolean;
  enableMouseCursor?: boolean;
  onLayoutChange?: (layout: ComposerOutputLayout | null) => void;
}

const InputLineWrapper = memo(function InputLineWrapper({
  maxRows,
  enableQueueInput,
  input,
  cursorOffset,
  inputWidth,
  borderStyle,
  placeholderText,
  nextPromptSuggestion,
  inlineGhostSuffix,
  enableHardwareCursor,
  enableMouseCursor,
  onLayoutChange,
}: InputLineWrapperProps) {
  if (!enableQueueInput) {
    return null;
  }

  return (
    <InputLine
      maxRows={maxRows}
      value={input}
      cursorOffset={cursorOffset}
      isActive={true}
      width={inputWidth}
      borderStyle={borderStyle}
      placeholderText={placeholderText}
      nextPromptSuggestion={nextPromptSuggestion}
      inlineGhostSuffix={inlineGhostSuffix}
      enableHardwareCursor={enableHardwareCursor}
      enableMouseCursor={enableMouseCursor}
      onLayoutChange={onLayoutChange}
    />
  );
}, (previous, next) => {
  if (next.refreshHardwareCursor) {
    return false;
  }

  return previous.maxRows === next.maxRows
    && previous.enableQueueInput === next.enableQueueInput
    && previous.input === next.input
    && previous.cursorOffset === next.cursorOffset
    && previous.inputWidth === next.inputWidth
    && previous.borderStyle === next.borderStyle
    && previous.placeholderText === next.placeholderText
    && previous.nextPromptSuggestion === next.nextPromptSuggestion
    && previous.inlineGhostSuffix === next.inlineGhostSuffix
    && previous.enableHardwareCursor === next.enableHardwareCursor
    && previous.refreshHardwareCursor === next.refreshHardwareCursor
    && previous.enableMouseCursor === next.enableMouseCursor
    && previous.onLayoutChange === next.onLayoutChange;
});

/**
 * Help line section - shows context info and command hints
 * Memoized separately from InputLine to prevent resize flicker
 */
interface HelpLineSectionProps {
  isWorking: boolean;
  contextPercent?: number;
  contextTokens?: ContextTokenDisplay;
  provider?: string;
  model?: string;
  planLabel?: string;
  usageLabel?: string;
  lineExtension?: LineExtension;
  interactionMode?: InteractionMode;
  showModeLabel?: boolean;
  /** Row width; the composer reserves the last terminal column and so must this line. */
  width?: number;
}

const HelpLineSection = memo(function HelpLineSection({
  isWorking,
  contextPercent,
  contextTokens,
  provider,
  model,
  planLabel,
  usageLabel,
  lineExtension,
  interactionMode = 'default',
  showModeLabel = true,
  width,
}: HelpLineSectionProps) {
  const { colors, theme } = useTheme();
  const { t } = useTranslation();

  // Format context usage.
  const contextDisplay = contextTokens !== undefined
    ? contextTokens
    : contextPercent !== undefined
    ? `${Math.round(contextPercent)}% context left`
    : '';

  // Format provider/model display with an optional account plan label.
  const namePrefix = planLabel ? `Autohand (${planLabel})` : 'Autohand';
  const providerDisplay = provider
    ? `${namePrefix} (${t(`providers.${provider}`) ?? provider}${model ? `, ${model}` : ''})`
    : '';

  const segments = lineExtension?.replaceDefault ? lineExtension.segments ?? [] : [];
  const hasStatusBarSegments = segments.length > 0;
  const hasModeSection = segments.some((segment) => segment.id === 'mode');
  const glyphColor = !hasModeSection ? INTERACTION_MODE_GLYPH_COLOR[interactionMode] : undefined;
  const modeLabel = interactionMode !== 'default' && showModeLabel && !hasModeSection
    ? getInteractionModeLabel(interactionMode)
    : '';

  const leftSegments = segments.filter((segment) => segment.id !== 'hints');
  const rightSegments = segments.filter((segment) => segment.id === 'hints');

  return (
    <Box width={width} flexShrink={0} justifyContent={rightSegments.length > 0 ? 'space-between' : undefined}>
      <Box flexShrink={1}>
        {glyphColor ? (
          <Box flexShrink={0}>
            <Text>{colorizeGlyphText(glyphColor, modeLabel ? `● ${modeLabel} ` : '● ')}</Text>
          </Box>
        ) : null}
        {hasStatusBarSegments ? (
          <Text>
            {renderLineSegments(leftSegments, ' · ', theme)}
          </Text>
        ) : (
          <Text color={colors.dim}>
            {getComposerHelpLine(isWorking, providerDisplay, contextDisplay, t('ui.commandHint'), lineExtension, usageLabel)}
          </Text>
        )}
      </Box>
      {rightSegments.length > 0 && (
        <Text>
          {renderLineSegments(rightSegments, ' · ', theme)}
        </Text>
      )}
    </Box>
  );
}, (prev, next) => {
  return prev.isWorking === next.isWorking &&
         prev.contextPercent === next.contextPercent &&
         prev.contextTokens?.used === next.contextTokens?.used &&
         prev.contextTokens?.total === next.contextTokens?.total &&
         prev.provider === next.provider &&
         prev.model === next.model &&
         prev.planLabel === next.planLabel &&
         prev.usageLabel === next.usageLabel &&
         prev.interactionMode === next.interactionMode &&
         prev.showModeLabel === next.showModeLabel &&
         prev.width === next.width &&
         prev.lineExtension === next.lineExtension;
});

/**
 * Ctrl+C warning section
 */
interface CtrlCWarningProps {
  ctrlCCount: number;
}

const CtrlCWarning = memo(function CtrlCWarning({
  ctrlCCount,
}: CtrlCWarningProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();

  if (ctrlCCount !== 1) {
    return null;
  }

  return (
    <Box>
      <Text color={colors.warning}>{t('ui.ctrlCToExit')}</Text>
    </Box>
  );
}, (prev, next) => {
  return prev.ctrlCCount === next.ctrlCCount;
});

const FooterClearance = memo(function FooterClearance() {
  return (
    <Box flexDirection="column">
      <Text> </Text>
      <Text> </Text>
      <Text> </Text>
    </Box>
  );
});

/**
 * File mention dropdown wrapper
 */
interface FileMentionWrapperProps {
  fileMentionDropdown?: React.ReactNode;
}

const FileMentionWrapper = memo(function FileMentionWrapper({
  fileMentionDropdown,
}: FileMentionWrapperProps) {
  return fileMentionDropdown ?? null;
}, (prev, next) => {
  return prev.fileMentionDropdown === next.fileMentionDropdown;
});

/**
 * Slash command dropdown wrapper
 */
interface SlashCommandWrapperProps {
  slashCommandDropdown?: React.ReactNode;
}

const SlashCommandWrapper = memo(function SlashCommandWrapper({
  slashCommandDropdown,
}: SlashCommandWrapperProps) {
  return slashCommandDropdown ?? null;
}, (prev, next) => {
  return prev.slashCommandDropdown === next.slashCommandDropdown;
});

/**
 * Skill mention dropdown wrapper
 */
interface SkillMentionWrapperProps {
  skillMentionDropdown?: React.ReactNode;
  messageTargetDropdown?: React.ReactNode;
}

const SkillMentionWrapper = memo(function SkillMentionWrapper({
  skillMentionDropdown,
  messageTargetDropdown,
}: SkillMentionWrapperProps) {
  return skillMentionDropdown ?? null;
}, (prev, next) => {
  return prev.skillMentionDropdown === next.skillMentionDropdown;
});

interface MessageTargetWrapperProps {
  messageTargetDropdown?: React.ReactNode;
}

const MessageTargetWrapper = memo(function MessageTargetWrapper({
  messageTargetDropdown,
}: MessageTargetWrapperProps) {
  return messageTargetDropdown ?? null;
}, (prev, next) => prev.messageTargetDropdown === next.messageTargetDropdown);

/**
 * Fixed bottom section - status line, queue, input
 * Split into StatusSection and InputSection for better memoization
 */
interface FixedBottomProps {
  goalEditUnavailable?: boolean;
  axo?: AxoUIState;
  lastTurnOutcome?: TurnCompletionStatus;
  onAxoGone?: () => void;
  fullScreen?: boolean;
  onWorkingSpinnerFrame?: (frame: number) => void;
  announcement?: AnnouncementLineState;
  feedbackSurvey?: FeedbackSurveyState;
  terminalColumns: number;
  terminalRows?: number;
  isWorking: boolean;
  status: string;
  elapsed: string;
  tokens: string;
  queuedInstructions: string[];
  queueSteeringEnabled?: boolean;
  selectedQueueIndex: number | null;
  completionStats: { elapsed: string; tokens: string; status?: TurnCompletionStatus } | null;
  activityItems?: ActivityItem[];
  lanes?: Lane[];
  laneView?: LaneViewState;
  laneFocusIndex?: number | null;
  laneCancelArmed?: boolean;
  onLaneRowLayoutChange?: (rowId: string, layout: OutputLayout | null) => void;
  teamActivity?: TeamActivitySnapshot;
  teamPanelVisible: boolean;
  swarmActivity?: SwarmSnapshot | null;
  dreamActive?: boolean;
  dreamLenses?: string[];
  showDreamScreensaver?: boolean;
  panelColumns?: number;
  dreamDigestCount?: number;
  goalActivity?: GoalSessionSnapshot;
  goalPanelVisible: boolean;
  selectedGoalIndex: number | null;
  onGoalRowLayoutChange?: (target: GoalEditRequest, layout: OutputLayout | null) => void;
  commandResult?: CommandResultState;
  tip?: TipLineState;
  enableQueueInput: boolean;
  input: string;
  cursorOffset: number;
  ctrlCCount: number;
  contextPercent?: number;
  contextTokens?: ContextTokenDisplay;
  provider?: string;
  model?: string;
  planLabel?: string;
  usageLabel?: string;
  lineExtensions?: AgentUILineExtensions;
  configuredLineExtensions?: AgentUILineExtensions;
  runtimeLineExtensions?: AgentUILineExtensions;
  fileMentionDropdown?: React.ReactNode;
  peerMentionDropdown?: React.ReactNode;
  slashCommandDropdown?: React.ReactNode;
  skillMentionDropdown?: React.ReactNode;
  messageTargetDropdown?: React.ReactNode;
  /** Terminal width for InputLine */
  inputWidth: number;
  /** Border style for the input box */
  borderStyle?: InputBorderStyle;
  placeholderText?: string;
  nextPromptSuggestion?: string;
  inlineGhostSuffix?: string;
  mouseComposerCursor?: boolean;
  isReadingHistory: boolean;
  /** Keep mouse tracking active while a rendered block exposes a click target. */
  enableMouseTargetControls: boolean;
  onComposerLayoutChange?: (layout: ComposerOutputLayout | null) => void;
  /** Whether the shortcuts help panel is visible */
  showShortcuts: boolean;
  keybindings: ResolvedKeybindings;
  /** Current mutually-exclusive editing interaction mode, rendered as a colored glyph. */
  interactionMode?: InteractionMode;
  /** Whether to show the mode word (PLAN/YOLO/AUTO) next to the glyph. */
  showModeLabel?: boolean;
  taskListPosition: TaskListPosition;
}

interface ComposerCursorIntent {
  enabled: boolean;
  refreshOnParentRender: boolean;
}

/** Keep passive repainting passive, but preserve cursor intent once an idle user edits. */
function useUserDrivenComposerCursor(
  isWorking: boolean,
  input: string,
  cursorOffset: number,
): ComposerCursorIntent {
  const previousIsWorking = useRef(isWorking);
  const previousInput = useRef({ input, cursorOffset });
  const completionInput = useRef<{ input: string; cursorOffset: number } | null>(null);
  const hasIdleUserEdit = useRef(false);
  const justCompleted = previousIsWorking.current && !isWorking;
  const inputChanged = previousInput.current.input !== input
    || previousInput.current.cursorOffset !== cursorOffset;
  const inputChangedAfterCompletion = completionInput.current !== null && (
    completionInput.current.input !== input
    || completionInput.current.cursorOffset !== cursorOffset
  );

  useEffect(() => {
    if (isWorking) {
      completionInput.current = null;
      hasIdleUserEdit.current = false;
    } else if (previousIsWorking.current) {
      completionInput.current = { input, cursorOffset };
      hasIdleUserEdit.current = false;
    } else if (inputChangedAfterCompletion) {
      completionInput.current = null;
      hasIdleUserEdit.current = true;
    } else if (inputChanged) {
      hasIdleUserEdit.current = true;
    }
    previousIsWorking.current = isWorking;
    previousInput.current = { input, cursorOffset };
  }, [cursorOffset, input, inputChanged, inputChangedAfterCompletion, isWorking]);

  const enabled = isWorking || justCompleted
    ? false
    : completionInput.current !== null
      ? inputChangedAfterCompletion
      : true;

  return {
    enabled,
    refreshOnParentRender: enabled && (hasIdleUserEdit.current || inputChanged),
  };
}

const FixedBottom = memo(function FixedBottom({
  goalEditUnavailable = false,
  axo,
  lastTurnOutcome,
  onAxoGone,
  fullScreen = false,
  onWorkingSpinnerFrame,
  announcement,
  feedbackSurvey,
  terminalColumns,
  terminalRows,
  isWorking,
  status,
  elapsed,
  tokens,
  queuedInstructions,
  queueSteeringEnabled,
  selectedQueueIndex,
  completionStats,
  activityItems = [],
  lanes,
  laneView,
  laneFocusIndex,
  laneCancelArmed = false,
  onLaneRowLayoutChange,
  teamActivity,
  teamPanelVisible,
  swarmActivity,
  dreamActive,
  dreamLenses,
  showDreamScreensaver = false,
  panelColumns,
  dreamDigestCount,
  goalActivity,
  goalPanelVisible,
  selectedGoalIndex,
  onGoalRowLayoutChange,
  commandResult,
  tip,
  enableQueueInput,
  input,
  cursorOffset,
  ctrlCCount,
  contextPercent,
  contextTokens,
  provider,
  model,
  planLabel,
  usageLabel,
  lineExtensions,
  configuredLineExtensions,
  runtimeLineExtensions,
  fileMentionDropdown,
  peerMentionDropdown,
  slashCommandDropdown,
  skillMentionDropdown,
  messageTargetDropdown,
  inputWidth,
  borderStyle,
  placeholderText,
  nextPromptSuggestion,
  inlineGhostSuffix,
  mouseComposerCursor,
  isReadingHistory,
  enableMouseTargetControls,
  onComposerLayoutChange,
  showShortcuts,
  keybindings,
  interactionMode,
  showModeLabel,
  taskListPosition,
}: FixedBottomProps) {
  const { colors } = useTheme();
  const composerCursorIntent = useUserDrivenComposerCursor(isWorking, input, cursorOffset);
  const menus = <>
    <FileMentionWrapper fileMentionDropdown={fileMentionDropdown} />
    {peerMentionDropdown}
    <SlashCommandWrapper slashCommandDropdown={slashCommandDropdown} />
    <SkillMentionWrapper skillMentionDropdown={skillMentionDropdown} />
    <MessageTargetWrapper messageTargetDropdown={messageTargetDropdown} />
  </>;

  return (
    <>
      <Box flexDirection="column" flexShrink={fullScreen ? 1 : 0} overflow={fullScreen ? 'hidden' : 'visible'} justifyContent={fullScreen ? 'flex-end' : undefined}>
        {/* Rows keep their height when the full-screen footer runs out of room; the box clips its top instead of letting Yoga squash rows onto each other. */}
        <Box flexDirection="column" flexShrink={0}>
          {announcement ? (
            <AnnouncementLine
              text={announcement.text}
              hint={announcement.hint}
              visible={announcement.visible}
              columns={terminalColumns}
              {...(announcement.tone ? { tone: announcement.tone } : {})}
            />
          ) : null}
          <StatusSection
            feedbackSurvey={feedbackSurvey}
            fullScreen={fullScreen}
            terminalRows={terminalRows}
            onWorkingSpinnerFrame={onWorkingSpinnerFrame}
            isWorking={isWorking}
            status={status}
            elapsed={elapsed}
            tokens={tokens}
            queuedInstructions={queuedInstructions}
            queueSteeringEnabled={queueSteeringEnabled}
            selectedQueueIndex={selectedQueueIndex}
            completionStats={completionStats}
            activityItems={activityItems}
            teamActivity={teamActivity}
            teamShortcut={actionShortcutHint(keybindings, 'toggleTeamPanel', '/team view')}
            teamPanelVisible={teamPanelVisible}
            swarmActivity={swarmActivity}
            dreamActive={dreamActive}
            dreamDigestCount={dreamDigestCount}
            goalActivity={goalActivity}
            goalPanelVisible={goalPanelVisible}
            selectedGoalIndex={selectedGoalIndex}
            onGoalRowLayoutChange={onGoalRowLayoutChange}
            commandResult={commandResult}
            tip={tip}
            columns={terminalColumns}
            contextPercent={contextPercent}
            contextTokens={contextTokens}
            provider={provider}
            model={model}
            taskListPosition={taskListPosition}
            lineExtension={mergeLineExtensions(
              configuredLineExtensions?.status,
              lineExtensions?.status,
              runtimeLineExtensions?.status,
            )}
          />
          {axo && onAxoGone && shouldShowAxo(axo.enabled, terminalColumns, terminalRows) ? (
            <AxoBuddy
              axo={axo}
              isWorking={isWorking}
              turnStatus={lastTurnOutcome}
              input={input}
              columns={terminalColumns}
              rows={terminalRows}
              onGone={onAxoGone}
            />
          ) : null}
          {fullScreen && menus}
        </Box>
        <ShortcutsHelpPanel visible={showShortcuts && !isWorking} keybindings={keybindings} columns={terminalColumns} fullScreen={fullScreen} />
      </Box>
      {goalEditUnavailable ? <Box flexShrink={0}><Text color={colors.warning}>Goal is unavailable. Draft kept; Esc cancels.</Text></Box> : null}
      {laneView ? <LaneView view={laneView} width={inputWidth} maxRows={laneViewRowBudget(terminalRows)} cancelArmed={laneCancelArmed} /> : null}
      <InputLineWrapper
        maxRows={fullScreen ? Math.max(1, Math.min(4, Math.floor((terminalRows ?? 24) / 4))) : undefined}
        enableQueueInput={enableQueueInput}
        input={input}
        cursorOffset={cursorOffset}
        inputWidth={inputWidth}
        borderStyle={borderStyle}
        placeholderText={placeholderText}
        nextPromptSuggestion={nextPromptSuggestion}
        inlineGhostSuffix={inlineGhostSuffix}
        enableHardwareCursor={!isReadingHistory && (composerCursorIntent.enabled || enableMouseTargetControls)}
        refreshHardwareCursor={!isReadingHistory && composerCursorIntent.refreshOnParentRender}
        enableMouseCursor={mouseComposerCursor && !isReadingHistory}
        onLayoutChange={onComposerLayoutChange}
      />
      <HelpLineSection
        isWorking={isWorking}
        contextPercent={contextPercent}
        contextTokens={contextTokens}
        provider={provider}
        model={model}
        planLabel={planLabel}
        usageLabel={usageLabel}
        interactionMode={interactionMode}
        showModeLabel={showModeLabel}
        width={inputWidth}
        lineExtension={mergeLineExtensions(
          configuredLineExtensions?.help,
          lineExtensions?.help,
          runtimeLineExtensions?.help,
        )}
      />
      {lanes?.length ? (
        <LanesList lanes={lanes} width={inputWidth} maxRows={lanesRowBudget(terminalRows)}
          focusedIndex={laneFocusIndex} viewingId={laneView?.lane.id} onRowLayoutChange={onLaneRowLayoutChange} />
      ) : null}
      {!fullScreen && menus}
      <CtrlCWarning ctrlCCount={ctrlCCount} />
      {!fullScreen && <FooterClearance />}
    </>
  );
});

/**
 * Create initial UI state
 */
export function createInitialUIState(): AgentUIState {
  return {
    isWorking: false,
    status: '',
    elapsed: '',
    tokens: '',
    toolOutputs: [],
    expandedToolOutputId: undefined,
    liveCommands: [],
    thinking: null,
    queuedInstructions: [],
    queuedInstructionSequences: [],
    userMessages: [],
    chatMessages: [],
    notifications: [],
    staticChatMessageOffset: 0,
    chatHistoryEpoch: 0,
    currentInput: '',
    finalResponse: null,
    streamingResponse: null,
    completionStats: null,
    // Default to 100% before any tokens are consumed so the welcome helpline
    // shows "100% context left" right after startup, before the first prompt.
    contextPercent: 100,
    contextTokens: undefined,
    provider: undefined,
    model: undefined,
    lineExtensions: undefined,
    configuredLineExtensions: undefined,
    interactionMode: 'default',
    showModeLabel: true,
    activityItems: [],
    teamPanelVisible: false,
    swarmActivity: null,
    swarmPanelVisible: false,
    dreamActive: false,
    dreamLenses: [],
    dreamScreensaverEnabled: true,
    dreamDigestCount: 0,
    dreamReviewVisible: false,
    dreamReviewEntries: [],
    agentRunsPanelVisible: false,
    goalPanelVisible: false,
  };
}
