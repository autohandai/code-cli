/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * InkRenderer - Manages the Ink render instance and state updates
 * This provides an imperative API for the agent to control the UI
 *
 * Key optimization: Uses React state internally via ref/useImperativeHandle
 * instead of calling instance.rerender() on every state change. This eliminates
 * flickering by letting React handle efficient DOM updates.
 */
import { isDeepStrictEqual } from 'node:util';
import { disableKittyProtocol, enableKittyProtocol, KITTY_DISAMBIGUATE_FLAG } from '../kittyProtocol.js';
import { acquireAlternateScreen, shouldUseFullScreen } from '../terminal/alternateScreen.js';
import { holdConsoleOutput } from '../terminal/fullScreenConsole.js';
import { FullScreenTranscript } from './fullScreenTranscript.js';
import React, { useState, useImperativeHandle, forwardRef, useCallback, useRef } from 'react';
import { render, type Instance } from 'ink';
import { COMPUTER_USE_TOOL_PREFIX, computerUseStepLabel, computerUseStepResult } from '../../computer/computerUseOutput.js';
import {
  AgentUI,
  createInitialUIState,
  formatCompletionSummary,
  MAX_TOOL_OUTPUT_ENTRIES,
  MAX_VISIBLE_NOTIFICATIONS,
  type ActivityItem,
  type AnnouncementLineState,
  type FeedbackSurveyState,
  type TipLineState,
  type AgentUILineExtensions,
  type AgentUIState,
  type CommandResultState,
  type ContextTokenDisplay,
} from './AgentUI.js';
import type { GoalEditRequest } from './GoalPanel.js';
import { hasWorkspaceDiffDetails } from '../diffPresentation.js';
import type { LiveCommandEntry, ToolOutputEntry, ToolOutputBatchEntry, ToolOutputItem, BatchToolItem } from './ToolOutput.js';
import type { SlashCommand } from '../../core/slashCommandTypes.js';
import type { ResolvedKeybindings } from '../../keybindings/profiles.js';
import type { SkillMentionInfo } from '../mentionFilter.js';
import type { MessageTarget } from '../messageTargets.js';
import type {
  ExtensionKeybinding,
  ExtensionRuntimeView,
  ExtensionSelectionAction,
} from '../../extensions/ExtensionRuntimeHost.js';
import type { ReplInspectorSnapshot } from './ReplInspectorPanel.js';
import { ThemeProvider } from '../theme/ThemeContext.js';
import { getTypedMessageHistory } from '../../session/TypedMessageHistory.js';
import { I18nProvider } from '../i18n/index.js';
import { inkRenderOptions } from '../inkRenderOptions.js';
import { stripAnsiCodes } from '../displayUtils.js';
import { TIP_ROTATION_MS } from '../tips.js';
import { fitsIdleTip, idleTipWidth } from './TipLine.js';
import { repaintInPlace } from './inPlaceRepaint.js';
import { safeSetRawMode } from '../rawMode.js';
import { TerminalImageGallery, terminalPreviewMode, readWorkspaceImage } from '../terminalImagePreview.js';
import { markdownImageFiles } from '../terminalMarkdown.js';
import type { ChatLogMessage } from '../../session/chatLog.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import {
  serializeWorkspaceChangeSet,
  type WorkspaceChangeSet,
} from '../../core/agent/WorkspaceChangeCapture.js';
import type { InteractionMode } from '../../core/agent/InteractionModeController.js';
import type { TeamActivitySnapshot } from '../../core/teams/types.js';
import type { SwarmSnapshot } from '../../core/swarm/types.js';
import type { DreamLiveInsight, DreamReviewEntry, DreamState } from '../../core/dream/types.js';
import type { SelectionContextAction } from './SelectionContextMenu.js';
import type { AgentRunsSnapshot, AgentRunSource } from '../../core/agents/AgentRunStore.js';
import type { Lane } from '../../core/lanes/LaneManager.js';
import type { LaneViewState } from '../../core/lanes/laneRuntime.js';
import type { GoalSessionSnapshot } from '../../goals/types.js';
import type { TaskListPosition } from '../../types.js';
import type { PeerDescriptor, PeerReceipt, PeerScope } from '../../session/peers/PeerProtocol.js';
import type { PeerComposerDraft, PeerInstructionMetadata } from '../peerMention.js';
import type { LineExtension, LineSegment } from './StatusLine.js';
import type { AxoCommand } from '../axo/axoCommand.js';
import { AXO_NO_ANSWER } from '../axo/axoPose.js';
import { applyAxoCommand, AXO_AWAY, sendAxoHome, withAxoCue } from '../axo/axoState.js';
import { readAxoEnabled, writeAxoEnabled } from '../axo/axoStateFile.js';
import {
  createSequencedQueuedWork,
  type SequencedQueuedWork,
} from '../../utils/queuedWorkSequence.js';
import { defineStateMachine, StateMachine } from '../../utils/stateMachine.js';

export type InkRendererLifecycleState = 'idle' | 'mounted' | 'paused' | 'resuming' | 'stopped';
export type InkRendererLifecycleEvent = 'start' | 'pause' | 'resume' | 'mounted' | 'stop';

/** `resuming` covers resume()'s macrotask yield; a pause or stop landing there cancels the remount. */
export const INK_RENDERER_LIFECYCLE = defineStateMachine<InkRendererLifecycleState, InkRendererLifecycleEvent>({
  name: 'InkRenderer',
  initial: 'idle',
  transitions: {
    idle: { start: 'mounted', stop: 'stopped' },
    mounted: { pause: 'paused', stop: 'stopped' },
    paused: { resume: 'resuming', stop: 'stopped' },
    resuming: { mounted: 'mounted', pause: 'paused', stop: 'stopped' },
    stopped: {},
  },
});

export interface InkRendererOptions {
  /** Whether Axo was out last session; injectable for tests. Defaults to `~/.autohand/axo.json`. */
  loadAxoEnabled?: () => boolean;
  /** Remembers whether Axo is out; injectable for tests. Defaults to `~/.autohand/axo.json`. */
  saveAxoEnabled?: (enabled: boolean) => void | Promise<void>;
  /** Asks the model for Axo's one-line answer to `~axo <question>`; null when it can't. */
  askAxo?: (question: string, signal: AbortSignal) => Promise<string | null>;
  fullScreenMode?: boolean;
  onSteer?: (text: string) => void;
  onSteerQueuedMessage?: (text: string) => boolean;
  onWorkingSpinnerFrame?: (frame: number) => void;
  onInstruction: (text: string, metadata?: PeerInstructionMetadata) => void;
  peerScopes?: PeerScope[];
  peersProvider?: (scope?: PeerScope) => PeerDescriptor[];
  onPeersRefresh?: (scope?: PeerScope) => Promise<unknown>;
  onPeerMessage?: (input: { to: string; content: string; replyTo?: string }) => Promise<PeerReceipt>;
  onEscape: () => void;
  onCtrlC: () => void;
  onDismissAnnouncement?: (id: string) => void;
  onFeedbackSurveyAnswer?: (id: string, key: string) => void;
  enableQueueInput?: boolean;
  getAttachedImage?: (id: number) => Buffer | undefined;
  /** Called when a dragged/dropped image is detected in the input */
  onImageDetected?: (data: Buffer, mimeType: string, filename?: string) => number;
  /** Provider for file list used in @ mention autocomplete */
  filesProvider?: () => string[];
  /** Slash commands for / autocomplete */
  slashCommands?: SlashCommand[];
  /** Provider for skill list used in $ mention autocomplete */
  skillsProvider?: () => SkillMentionInfo[];
  messageTargetsProvider?: () => MessageTarget[];
  /** Base path used for shell path completion. Defaults to process.cwd(). */
  workspaceRoot?: string;
  /** Lazy provider for the current next-step suggestion shown as ghost text. */
  suggestionProvider?: () => string | undefined;
  /** Optional async LLM resolver for ! command suggestions. */
  resolveShellSuggestion?: (input: string) => Promise<string | null>;
  /** Optional extension points for status/help lines. */
  lineExtensions?: AgentUILineExtensions;
  extensionKeybindings?: ExtensionKeybinding[];
  runtimeLineExtensions?: AgentUILineExtensions;
  getInteractionMode?: () => InteractionMode;
  onCycleInteractionMode?: () => InteractionMode;
  mouseComposerCursor?: boolean;
  keybindings?: ResolvedKeybindings;
  taskListPositionProvider?: () => TaskListPosition;
  onEditGoalObjective?: (request: GoalEditRequest) => void | Promise<void>;
  onToggleSwarmPanel?: () => void;
  onSwarmCommand?: (command: string) => void;
  onDreamReviewAct?: (entry: DreamReviewEntry) => void;
  onDreamReviewKeep?: (entry: DreamReviewEntry) => void;
  onDreamReviewDismiss?: (entry: DreamReviewEntry) => void;
  onCloseDreamReview?: () => void;
  onDreamDialogReview?: () => void;
  onDreamDialogRunAgain?: () => void;
  onCloseDreamDialog?: () => void;
  onCloseReplInspector?: () => void;
  onOpenEditor?: (currentText: string, onApply: (editedText: string) => void) => void;
  onSelectionAction?: (action: SelectionContextAction) => void;
  onUserActivity?: () => void;
  onCancelAgentRun?: (id: string) => void | Promise<unknown>;
  onMessageAgentRun?: (id: string, text: string) => Promise<boolean>;
  /** Show a lane in place of main, or main again with null. */
  onSelectLane?: (id: string | null) => void;
  onCancelLane?: (id: string) => void;
  /** Draws the next tip `accept` allows; tips rotate beside the composer while no turn runs. */
  tipProvider?: (accept: (tip: string) => boolean) => string | undefined;
}

export interface SetWorkingOptions {
  succeeded?: boolean;
  /** The user stopped the turn: not a success, and not a failure either. */
  interrupted?: boolean;
  /** The answer was delivered but its checkpoint review is unresolved: not approved, and not a failure. */
  needsReview?: boolean;
}

const MAX_LIVE_OUTPUT_CHARS = 256 * 1024;
const MAX_COMPLETED_LIVE_OUTPUT_CHARS = 64 * 1024;
const MAX_COMPLETED_COMMAND_CHARS = 4 * 1024;
const LIVE_OUTPUT_TRUNCATION_MARKER = '[earlier live output truncated]';

function appendBoundedLiveOutput(current: string, addition: string): string {
  const combined = current + addition;
  if (combined.length <= MAX_LIVE_OUTPUT_CHARS) {
    return combined;
  }

  const suffixLength = MAX_LIVE_OUTPUT_CHARS - LIVE_OUTPUT_TRUNCATION_MARKER.length - 1;
  return `${LIVE_OUTPUT_TRUNCATION_MARKER}\n${combined.slice(-suffixLength)}`;
}

function completedOutputTail(output: string, maxChars: number): string {
  const normalized = output.trimEnd();
  if (normalized.length <= maxChars) {
    return normalized;
  }

  const prefix = `${LIVE_OUTPUT_TRUNCATION_MARKER}\n`;
  if (maxChars <= prefix.length) {
    return normalized.slice(-maxChars);
  }
  return `${prefix}${normalized.slice(-(maxChars - prefix.length))}`;
}

function formatCompletedLiveOutput(
  command: string,
  sections: string[],
): string {
  const rawHeader = `$ ${command}`;
  const header = rawHeader.length <= MAX_COMPLETED_COMMAND_CHARS
    ? rawHeader
    : `${rawHeader.slice(0, MAX_COMPLETED_COMMAND_CHARS - 1)}…`;
  const nonEmptySections = sections.filter((section) => section.trim().length > 0);
  if (nonEmptySections.length === 0) {
    return header;
  }

  const separatorChars = nonEmptySections.length;
  const availableChars = MAX_COMPLETED_LIVE_OUTPUT_CHARS - header.length - separatorChars;
  const sectionBudget = Math.max(1, Math.floor(availableChars / nonEmptySections.length));
  return [
    header,
    ...nonEmptySections.map((section) => completedOutputTail(section, sectionBudget)),
  ].join('\n');
}

function stringArraysEqual(left: string[] = [], right: string[] = []): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function lineSegmentsEqual(left: LineSegment[] = [], right: LineSegment[] = []): boolean {
  return left.length === right.length && left.every((segment, index) => {
    const other = right[index];
    return other !== undefined
      && segment.id === other.id
      && segment.text === other.text
      && segment.color === other.color
      && segment.visible === other.visible;
  });
}

function lineExtensionsEqual(left?: LineExtension, right?: LineExtension): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.replaceDefault === right.replaceDefault
    && left.separator === right.separator
    && stringArraysEqual(left.hiddenDefaultSegmentIds, right.hiddenDefaultSegmentIds)
    && lineSegmentsEqual(left.segments, right.segments);
}

function agentUILineExtensionsEqual(
  left?: AgentUILineExtensions,
  right?: AgentUILineExtensions,
): boolean {
  return left === right
    || Boolean(left && right
      && lineExtensionsEqual(left.status, right.status)
      && lineExtensionsEqual(left.help, right.help));
}

function contextTokensEqual(
  left: ContextTokenDisplay | undefined,
  right: ContextTokenDisplay | undefined,
): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.used === right.used && left.total === right.total;
}

function hasStateChanges(current: AgentUIState, partial: Partial<AgentUIState>): boolean {
  for (const key of Object.keys(partial) as Array<keyof AgentUIState>) {
    if (!Object.is(current[key], partial[key])) {
      return true;
    }
  }
  return false;
}

/**
 * Ref handle exposed by AgentUIWrapper for imperative state updates
 */
export interface AgentUIWrapperHandle {
  updateState: (partial: Partial<AgentUIState>) => void;
  getState: () => AgentUIState;
}

interface AgentUIWrapperProps {
  fullScreenTranscript?: FullScreenTranscript;
  initialState: AgentUIState;
  onSteer?: (text: string) => void;
  onSteerQueuedInstruction: (index: number, sequence: number | undefined, originalText: string, text: string) => boolean;
  onWorkingSpinnerFrame?: (frame: number) => void;
  onInstruction: InkRendererOptions['onInstruction'];
  peerScopes?: InkRendererOptions['peerScopes'];
  peersProvider?: InkRendererOptions['peersProvider'];
  onPeersRefresh?: InkRendererOptions['onPeersRefresh'];
  onPeerMessage?: InkRendererOptions['onPeerMessage'];
  onEscape: () => void;
  onCtrlC: () => void;
  onDismissAnnouncement?: (id: string) => void;
  onFeedbackSurveyAnswer?: (id: string, key: string) => void;
  onToggleLiveCommandExpanded: (id?: string) => void;
  onToggleToolOutputExpanded: (id?: string) => void;
  onToggleTeamPanel: () => void;
  onToggleSwarmPanel: () => void;
  onCloseSwarmPanel: () => void;
  onSwarmCommand?: (command: string) => void;
  onDreamReviewAct?: (entry: DreamReviewEntry) => void;
  onDreamReviewKeep?: (entry: DreamReviewEntry) => void;
  onDreamReviewDismiss?: (entry: DreamReviewEntry) => void;
  onCloseDreamReview: () => void;
  onDreamDialogReview?: () => void;
  onDreamDialogRunAgain?: () => void;
  onCloseDreamDialog: () => void;
  onCloseReplInspector: () => void;
  onCloseExtensionView: (value?: string) => void;
  onOpenEditor?: (currentText: string, onApply: (editedText: string) => void) => void;
  onSelectionAction?: (action: SelectionContextAction) => void;
  onUserActivity?: () => void;
  onAxoCommand: (command: AxoCommand) => void;
  onAxoGone: () => void;
  onCloseAgentRunsPanel: () => void;
  onCancelAgentRun?: (id: string) => void | Promise<unknown>;
  onMessageAgentRun?: (id: string, text: string) => Promise<boolean>;
  onSelectLane?: (id: string | null) => void;
  onCancelLane?: (id: string) => void;
  onToggleGoalPanel: () => void;
  onEditGoalObjective?: (request: GoalEditRequest) => void | Promise<void>;
  onInputChange: (input: string, metadata?: PeerInstructionMetadata) => void;
  enableQueueInput?: boolean;
  onImageDetected?: (data: Buffer, mimeType: string, filename?: string) => number;
  filesProvider?: () => string[];
  slashCommands?: SlashCommand[];
  skillsProvider?: () => SkillMentionInfo[];
  messageTargetsProvider?: () => MessageTarget[];
  workspaceRoot?: string;
  suggestionProvider?: () => string | undefined;
  resolveShellSuggestion?: (input: string) => Promise<string | null>;
  lineExtensions?: AgentUILineExtensions;
  extensionKeybindings?: ExtensionKeybinding[];
  onReplaceQueuedInstruction: (index: number, text: string, metadata?: PeerInstructionMetadata) => void;
  onRemoveQueuedInstruction: (index: number) => void;
  getInteractionMode?: () => InteractionMode;
  onCycleInteractionMode?: () => InteractionMode;
  mouseComposerCursor?: boolean;
  keybindings?: ResolvedKeybindings;
  taskListPositionProvider?: () => TaskListPosition;
}

/**
 * Wrapper component that holds state internally and exposes update methods via ref.
 * This eliminates the need to call instance.rerender() - React handles updates.
 */
const AgentUIWrapper = forwardRef<AgentUIWrapperHandle, AgentUIWrapperProps>(
  function AgentUIWrapper(props, ref) {
    const {
      initialState,
      onInstruction,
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
      onCloseReplInspector,
      onCloseExtensionView,
      onOpenEditor,
      onSelectionAction,
      onUserActivity,
      onAxoCommand,
      onAxoGone,
      onCloseAgentRunsPanel,
      onCancelAgentRun,
      onMessageAgentRun,
      onSelectLane,
      onCancelLane,
      onToggleGoalPanel,
      onEditGoalObjective,
      onInputChange,
      enableQueueInput,
      onImageDetected,
      filesProvider,
      slashCommands,
      skillsProvider,
      messageTargetsProvider,
      peerScopes,
  peersProvider,
      onPeersRefresh,
      onPeerMessage,
      workspaceRoot,
      suggestionProvider,
      resolveShellSuggestion,
      lineExtensions,
      extensionKeybindings,
      onReplaceQueuedInstruction,
      onRemoveQueuedInstruction,
      getInteractionMode,
      onCycleInteractionMode,
      mouseComposerCursor,
      fullScreenTranscript,
      keybindings,
      taskListPositionProvider,
    } = props;

    const [state, setState] = useState<AgentUIState>(initialState);

    // Use ref to always get latest state without recreating the handle
    const stateRef = useRef<AgentUIState>(state);
    stateRef.current = state;

    // Expose imperative methods via ref - stable functions that don't change
    useImperativeHandle(ref, () => ({
      updateState: (partial: Partial<AgentUIState>) => {
        setState(prev => (hasStateChanges(prev, partial) ? { ...prev, ...partial } : prev));
      },
      getState: () => stateRef.current
    }), []); // Empty deps - functions are stable

    // Handle input changes - sync to parent for pause/resume preservation
    const handleInputChange = useCallback((input: string, metadata?: PeerInstructionMetadata) => {
      setState(prev => ({ ...prev, currentInput: input, peerInputMetadata: metadata, peerDraft: undefined }));
      onInputChange(input, metadata);
    }, [onInputChange]);

    return (
      <AgentUI
        state={state}
        typedMessageHistory={getTypedMessageHistory()}
        onInstruction={onInstruction}
        onSteer={onSteer}
        onSteerQueuedInstruction={onSteerQueuedInstruction}
        onWorkingSpinnerFrame={onWorkingSpinnerFrame}
        onEscape={onEscape}
        onCtrlC={onCtrlC}
        onDismissAnnouncement={onDismissAnnouncement}
        onFeedbackSurveyAnswer={onFeedbackSurveyAnswer}
        onToggleLiveCommandExpanded={onToggleLiveCommandExpanded}
        onToggleToolOutputExpanded={onToggleToolOutputExpanded}
        onToggleTeamPanel={onToggleTeamPanel}
        onToggleSwarmPanel={onToggleSwarmPanel}
        onCloseSwarmPanel={onCloseSwarmPanel}
        onSwarmCommand={onSwarmCommand}
        onDreamReviewAct={onDreamReviewAct}
        onDreamReviewKeep={onDreamReviewKeep}
        onDreamReviewDismiss={onDreamReviewDismiss}
        onCloseDreamReview={onCloseDreamReview}
        onDreamDialogReview={onDreamDialogReview}
        onDreamDialogRunAgain={onDreamDialogRunAgain}
        onCloseDreamDialog={onCloseDreamDialog}
        onCloseReplInspector={onCloseReplInspector}
        onCloseExtensionView={onCloseExtensionView}
        onOpenEditor={onOpenEditor}
        onSelectionAction={onSelectionAction}
        onUserActivity={onUserActivity}
        onAxoCommand={onAxoCommand}
        onAxoGone={onAxoGone}
        onCloseAgentRunsPanel={onCloseAgentRunsPanel}
        onCancelAgentRun={onCancelAgentRun}
        onMessageAgentRun={onMessageAgentRun}
        onSelectLane={onSelectLane}
        onCancelLane={onCancelLane}
        onToggleGoalPanel={onToggleGoalPanel}
        onEditGoalObjective={onEditGoalObjective}
        onInputChange={handleInputChange}
        enableQueueInput={enableQueueInput}
        onImageDetected={onImageDetected}
        filesProvider={filesProvider}
        slashCommands={slashCommands}
        skillsProvider={skillsProvider}
        messageTargetsProvider={messageTargetsProvider}
        peerScopes={peerScopes}
        peersProvider={peersProvider}
        onPeersRefresh={onPeersRefresh}
        onPeerMessage={onPeerMessage}
        workspaceRoot={workspaceRoot}
        suggestionProvider={suggestionProvider}
        resolveShellSuggestion={resolveShellSuggestion}
        lineExtensions={lineExtensions}
        extensionKeybindings={extensionKeybindings}
        onReplaceQueuedInstruction={onReplaceQueuedInstruction}
        onRemoveQueuedInstruction={onRemoveQueuedInstruction}
        getInteractionMode={getInteractionMode}
        onCycleInteractionMode={onCycleInteractionMode}
        mouseComposerCursor={mouseComposerCursor}
        fullScreenTranscript={fullScreenTranscript}
        keybindings={keybindings}
        taskListPosition={taskListPositionProvider?.() ?? 'above-composer'}
      />
    );
  }
);

/**
 * Patch process.stdout.write to wrap terminal output in DEC Mode 2026
 * (Synchronized Output). This batches all writes within a single microtask
 * into one atomic terminal update, eliminating flicker from partial frames.
 *
 * Inspired by pi-mono's TUI differential renderer:
 * https://github.com/badlogic/pi-mono/blob/main/packages/tui/src/tui.ts
 *
 * On unsupported terminals the CSI sequences are silently ignored, so this
 * is safe to enable unconditionally.
 */
function patchStdoutForSyncOutput(preparePaint: (paint: string) => string, shouldBatchOutput: () => boolean): () => void {
  const originalWrite = process.stdout.write;
  const chunks: Buffer[] = [];
  let pendingBytes = 0;
  let callbacks: Array<(error?: Error | null) => void> = [];
  let flushQueued = false;
  let inkFrameActive = false;
  // Ink clears its region, prints console or <Static> output and repaints the
  // frame in separate writes; the paint is only repainted in place as a whole.
  let inkFrame = '';

  const endInkFrame = (): void => {
    if (!inkFrame) return;
    const content = Buffer.from(preparePaint(repaintInPlace(inkFrame, process.stdout.columns || 80, process.stdout.rows || 0)), 'utf8');
    inkFrame = '';
    chunks.push(content);
    pendingBytes += content.length;
  };

  const flush = (): boolean => {
    flushQueued = false;
    if (chunks.length === 0 && callbacks.length === 0) return true;
    const content = chunks.length === 0 ? Buffer.alloc(0)
      : Buffer.concat([Buffer.from('\x1b[?2026h'), ...chunks, Buffer.from('\x1b[?2026l')]);
    chunks.length = 0;
    pendingBytes = 0;
    const completed = callbacks;
    callbacks = [];
    return originalWrite.call(process.stdout, content, undefined, (error?: Error | null) => {
      for (const callback of completed) callback(error);
    });
  };

  const patchedWrite = function (
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void
  ): boolean {
    const str = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    if (!shouldBatchOutput() && !inkFrameActive && str !== '\x1b[?2026h' && str !== '\x1b[?2026l') {
      flush();
      return originalWrite.call(process.stdout, chunk,
        typeof encodingOrCallback === 'string' ? encodingOrCallback : undefined,
        typeof encodingOrCallback === 'function' ? encodingOrCallback : callback);
    }
    if (str === '\x1b[?2026h') inkFrameActive = true;
    else if (str === '\x1b[?2026l') {
      inkFrameActive = false;
      endInkFrame();
    } else if (inkFrameActive) inkFrame += str;
    else {
      const content = typeof chunk === 'string'
        ? Buffer.from(chunk, typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8')
        : Buffer.from(chunk);
      chunks.push(content);
      pendingBytes += content.length;
    }
    const complete = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    if (complete) callbacks.push(complete);
    if (pendingBytes >= process.stdout.writableHighWaterMark) return flush();
    if (!flushQueued) {
      flushQueued = true;
      queueMicrotask(flush);
    }
    return !process.stdout.writableNeedDrain;
  };

  process.stdout.write = patchedWrite as typeof process.stdout.write;

  return () => {
    try {
      endInkFrame();
      flush();
    } finally {
      process.stdout.write = originalWrite;
    }
  };
}

/**
 * InkRenderer wraps the Ink render instance and provides
 * imperative methods to update the UI state from the agent.
 *
 * Optimized to use React state internally - only calls render() once on start,
 * then uses ref-based state updates for all subsequent changes.
 */
export class InkRenderer {
  private readonly imageGallery = new TerminalImageGallery();
  private readonly lifecycle = new StateMachine(INK_RENDERER_LIFECYCLE);
  private pendingResume: Promise<void> | null = null;
  private instance: Instance | null = null;
  private fullScreenTranscript: FullScreenTranscript | undefined;
  private releaseScreen: (() => void) | undefined;
  private keyboardProtocolEnabled = false;
  private state: AgentUIState;
  private options: InkRendererOptions;
  private toolIdCounter = 0;
  private pendingSuggestionId = 0;
  private suggestionRefreshSeq = 0;
  private wrapperRef: React.RefObject<AgentUIWrapperHandle | null>;
  private notificationContentsByKey = new Map<string, string>();
  /** Pending live command output buffers (accumulated between flushes) */
  private pendingLiveOutput = new Map<string, { stdout: string; stderr: string }>();
  /** Timer for throttling live command output flushes */
  /** Set when the elapsed or token counters move; cleared once a summary row reports them. */
  private countersChangedSinceSummary = false;
  private liveOutputFlushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Flush interval in ms - batches rapid output to prevent flickering */
  private static readonly LIVE_OUTPUT_FLUSH_INTERVAL_MS = 100;

  private static readonly DUPLICATE_INSTRUCTION_SUPPRESSION_MS = 1000;

  /** Terminal size last painted by the full-screen frame; a resize that keeps it leaves the screen alone. */
  private paintedViewport: { columns: number | undefined; rows: number | undefined } | null = null;

  private tipTimer: ReturnType<typeof setInterval> | null = null;

  /** Cleanup function for stdout sync-output patch */
  private unpatchedStdout: (() => void) | null = null;
  private releaseConsole: (() => void) | null = null;

  private lastQueuedInstruction: { text: string; at: number } | null = null;
  private queuedInstructionEntries: Array<SequencedQueuedWork & Partial<PeerInstructionMetadata>> = [];

  constructor(options: InkRendererOptions) {
    this.options = options;
    this.state = {
      ...createInitialUIState(),
      axo: { enabled: (options.loadAxoEnabled ?? readAxoEnabled)(), cue: null },
      lineExtensions: options.lineExtensions,
      extensionKeybindings: options.extensionKeybindings,
      extensionLineExtensions: options.runtimeLineExtensions,
      interactionMode: options.getInteractionMode?.() ?? 'default',
    };
    this.wrapperRef = React.createRef<AgentUIWrapperHandle>();
  }

  /**
   * Handle input changes from AgentUI to preserve across pause/resume
   */
  private handleInputChange = (input: string, metadata?: PeerInstructionMetadata): void => {
    this.state = { ...this.state, currentInput: input, peerInputMetadata: metadata, peerDraft: undefined };
    this.options.onUserActivity?.();
  };

  /**
   * Erase reflowed rows inside the next paint. iTerm2 archives erase-display
   * operations into scrollback; cursor-addressed line erases avoid that behavior.
   */
  private resizeFramePrefix = (paint: string): string => {
    if (!this.fullScreenTranscript) return '';
    const viewport = { columns: process.stdout.columns, rows: process.stdout.rows };
    if (this.paintedViewport?.columns === viewport.columns && this.paintedViewport.rows === viewport.rows) return '';
    if (!stripAnsiCodes(paint).trim()) return '';
    this.paintedViewport = viewport;
    return this.eraseFullScreenRows();
  };

  private eraseFullScreenRows(): string {
    return Array.from({ length: Math.max(1, process.stdout.rows ?? 24) }, (_, row) => `\x1b[${row + 1};1H\x1b[2K`).join('') + '\x1b[H';
  }

  private prepareFramePaint = (paint: string): string => {
    if (!this.fullScreenTranscript || !this.instance) return paint;
    const prefix = this.resizeFramePrefix(paint);
    const inkOverflowClear = '\x1b[2J\x1b[3J\x1b[H';
    // A frame can arrive before SIGWINCH updates React. Cursor motion clamps at
    // the new bottom row; line feeds would scroll the stale frame into history.
    const safePaint = paint.replaceAll(inkOverflowClear, '\x1b[H').replaceAll(/\r?\n/gu, '\x1b[1E');
    if (!paint.includes(inkOverflowClear)) return prefix + safePaint;
    return (prefix || this.eraseFullScreenRows()) + safePaint;
  };

  /**
   * Start the Ink renderer
   */
  start(): void {
    if (!this.lifecycle.is('idle')) {
      return;
    }

    if (shouldUseFullScreen(this.options.fullScreenMode, process.stdin.isTTY, process.stdout.isTTY, process.env.TERM)) {
      this.fullScreenTranscript = new FullScreenTranscript();
      this.paintedViewport = { columns: process.stdout.columns, rows: process.stdout.rows };
      this.releaseScreen = acquireAlternateScreen(process.stdout);
    }

    try {
      // Enable synchronized output wrapping to eliminate flicker from partial
      // frame updates. Must happen before Ink starts writing to stdout.
      this.unpatchedStdout = patchStdoutForSyncOutput(this.prepareFramePaint, () => this.instance !== null);

      // Shift+Enter, Alt+Enter and Esc are only distinguishable when the
      // terminal encodes modified keys. Ink parses the kitty CSI u form; iTerm2,
      // Ghostty, kitty and WezTerm honour the request, others ignore it.
      if (process.stdout.isTTY) {
        enableKittyProtocol(process.stdout, KITTY_DISAMBIGUATE_FLAG);
        this.keyboardProtocolEnabled = true;
      }

      this.syncTips();

      // Ink turns on raw mode in an effect after its first paint. Keys typed in between are
      // cooked by the terminal, so an Enter arrives as Ctrl+J and becomes a newline.
      safeSetRawMode(process.stdin, true);
      this.instance = this.mountAgentUI();
      this.lifecycle.send('start');
    } catch (error) {
      if (!this.instance) safeSetRawMode(process.stdin, false);
      void this.stop().catch(() => undefined);
      this.releaseScreen?.();
      this.releaseScreen = undefined;
      throw error;
    }
  }

  /**
   * Render a fresh Ink instance for the agent UI from the current state.
   * Shared by the initial start() and by resume() after a modal.
   */
  private mountAgentUI(): Instance {
    if (this.fullScreenTranscript) {
      // Ink would print console output above the frame and repaint the frame below it.
      this.releaseConsole ??= holdConsoleOutput(text => {
        if (text.trim()) writeAutohandDebugLine(`[DEBUG] console output held in full screen: ${text}`);
      });
    }
    return render(
      <ThemeProvider>
        <I18nProvider>
          <AgentUIWrapper
            ref={this.wrapperRef}
            initialState={this.state}
            onInstruction={this.options.onInstruction}
            onSteer={this.options.onSteer}
            onSteerQueuedInstruction={(index, sequence, originalText, text) => this.steerQueuedInstruction(index, sequence, originalText, text)}
            onWorkingSpinnerFrame={this.options.onWorkingSpinnerFrame}
            onEscape={this.options.onEscape}
            onCtrlC={this.options.onCtrlC}
            onDismissAnnouncement={this.options.onDismissAnnouncement}
            onFeedbackSurveyAnswer={this.options.onFeedbackSurveyAnswer}
            onToggleLiveCommandExpanded={(id) => this.toggleActiveLiveCommandExpanded(id)}
            onToggleToolOutputExpanded={(id) => this.toggleToolOutputExpanded(id)}
            onToggleTeamPanel={() => this.toggleTeamPanel()}
            onToggleSwarmPanel={this.options.onToggleSwarmPanel ?? (() => this.toggleSwarmPanel())}
            onCloseSwarmPanel={() => this.setSwarmPanelVisible(false)}
            onSwarmCommand={this.options.onSwarmCommand}
            onDreamReviewAct={this.options.onDreamReviewAct}
            onDreamReviewKeep={this.options.onDreamReviewKeep}
            onDreamReviewDismiss={this.options.onDreamReviewDismiss}
            onCloseDreamReview={this.options.onCloseDreamReview ?? (() => this.closeDreamReview())}
            onDreamDialogReview={this.options.onDreamDialogReview}
            onDreamDialogRunAgain={this.options.onDreamDialogRunAgain}
            onCloseDreamDialog={this.options.onCloseDreamDialog ?? (() => this.closeDreamDialog())}
            onCloseReplInspector={this.options.onCloseReplInspector ?? (() => this.closeReplInspector())}
            onCloseExtensionView={(value) => this.closeExtensionView(value)}
            onOpenEditor={this.options.onOpenEditor}
            onSelectionAction={this.options.onSelectionAction}
            onUserActivity={this.options.onUserActivity}
            onAxoCommand={(command) => this.handleAxoCommand(command)}
            onAxoGone={() => this.sendAxoHome()}
            onCloseAgentRunsPanel={() => this.setAgentRunsPanelVisible(false)}
            onCancelAgentRun={this.options.onCancelAgentRun}
            onMessageAgentRun={this.options.onMessageAgentRun}
            onSelectLane={this.options.onSelectLane}
            onCancelLane={this.options.onCancelLane}
            onToggleGoalPanel={() => this.toggleGoalPanel()}
            onEditGoalObjective={this.options.onEditGoalObjective}
            onInputChange={this.handleInputChange}
            enableQueueInput={this.options.enableQueueInput}
            onImageDetected={this.options.onImageDetected}
            filesProvider={this.options.filesProvider}
            slashCommands={this.options.slashCommands}
            skillsProvider={this.options.skillsProvider}
            messageTargetsProvider={this.options.messageTargetsProvider}
            peerScopes={this.options.peerScopes}
            peersProvider={this.options.peersProvider}
            onPeersRefresh={this.options.onPeersRefresh}
            onPeerMessage={this.options.onPeerMessage}
            workspaceRoot={this.options.workspaceRoot}
            suggestionProvider={this.options.suggestionProvider}
            resolveShellSuggestion={this.options.resolveShellSuggestion}
            lineExtensions={this.options.lineExtensions}
            extensionKeybindings={this.options.extensionKeybindings}
            onReplaceQueuedInstruction={(index, text, metadata) => this.replaceQueuedInstruction(index, text, metadata)}
            onRemoveQueuedInstruction={(index) => this.removeQueuedInstruction(index)}
            getInteractionMode={this.options.getInteractionMode}
            onCycleInteractionMode={this.options.onCycleInteractionMode}
            mouseComposerCursor={this.options.mouseComposerCursor}
            fullScreenTranscript={this.fullScreenTranscript}
            keybindings={this.options.keybindings}
            taskListPositionProvider={this.options.taskListPositionProvider}
          />
        </I18nProvider>
      </ThemeProvider>,
      inkRenderOptions({
        // Ensure Ink handles stdin for input capture
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
        // Let AgentUI handle Ctrl+C (clear text / warn-then-exit) instead of Ink forcing exit
        exitOnCtrlC: false,
        patchConsole: !this.fullScreenTranscript,
      })
    );
  }

  /** The console belongs to the terminal again once no full-screen frame is mounted. */
  private releaseHeldConsole(): void {
    this.releaseConsole?.();
    this.releaseConsole = null;
  }

  /**
   * Stop the Ink renderer and cleanup
   */
  async stop(): Promise<void> {
    this.imageGallery.clear();
    this.lifecycle.trySend('stop');
    let waitForExit: Promise<void> | undefined;
    try {
      if (this.keyboardProtocolEnabled) {
        this.keyboardProtocolEnabled = false;
        disableKittyProtocol(process.stdout);
      }
      if (this.instance) {
        const instance = this.instance;
        this.instance = null;
        try {
          instance.clear();
        } finally {
          try {
            instance.unmount();
          } finally {
            try {
              waitForExit = Promise.resolve(instance.waitUntilExit()).then(() => undefined);
            } catch {
              waitForExit = Promise.resolve();
            }
          }
        }
      }
    } finally {
      this.releaseHeldConsole();
      this.stopTips();
      if (this.liveOutputFlushTimer) {
        clearTimeout(this.liveOutputFlushTimer);
        this.liveOutputFlushTimer = null;
      }
      this.pendingLiveOutput.clear();

      if (this.unpatchedStdout) {
        this.unpatchedStdout();
        this.unpatchedStdout = null;
      }

      await waitForExit?.catch(() => undefined);
      this.releaseScreen?.();
      this.releaseScreen = undefined;
      this.fullScreenTranscript = undefined;
      this.paintedViewport = null;
    }
  }

  /**
   * Update the UI state via React's internal state management
   * This is much more efficient than calling instance.rerender()
   */
  private updateState(partial: Partial<AgentUIState>): void {
    if (!hasStateChanges(this.state, partial)) {
      return;
    }
    this.state = { ...this.state, ...partial };

    // Use React state update if wrapper is mounted
    if (this.wrapperRef.current) {
      this.wrapperRef.current.updateState(partial);
    }
  }

  private archiveCompletedTurnMessages(
    messages: ChatLogMessage[],
    finalResponse: string | undefined,
    completionStats: AgentUIState['completionStats'],
    thinking: string | null = null,
  ): ChatLogMessage[] {
    let nextMessages = messages;

    if (finalResponse) {
      const alreadyArchived = nextMessages
        .some((message) =>
          message.role === 'assistant' && message.content === finalResponse
        );
      if (!alreadyArchived) {
        // The thought is only set when show-thinking is on; keep it ahead of
        // the reply it belongs to so the transcript reads in order.
        const thought = thinking?.trim();
        nextMessages = [
          ...nextMessages,
          ...(thought ? [{ role: 'thinking' as const, content: thought }] : []),
          this.historyMessage('assistant', finalResponse),
        ];
      }
    }

    if (completionStats) {
      const content = formatCompletionSummary(completionStats);
      const alreadyArchived = nextMessages
        .some((message) =>
          message.role === 'completion' && message.content === content
        );
      if (!alreadyArchived) {
        nextMessages = [
          ...nextMessages,
          { role: 'completion', content },
        ];
      }
    }

    return nextMessages;
  }

  /**
   * Set working state (starts/stops the spinner)
   * When stopping work, captures elapsed/tokens as completion stats
   */
  setWorking(isWorking: boolean, status = '', options: SetWorkingOptions = {}): void {
    if (!isWorking && this.state.computerUseSteps?.length) {
      const steps = this.state.computerUseSteps.map(step => step.status === 'running'
        ? { ...step, status: 'cancelled' as const, detail: 'Interrupted' }
        : step);
      this.addToolOutput('computer_use', steps.every(step => step.status === 'done'), JSON.stringify(steps));
      this.updateState({ computerUseSteps: [] });
    }
    const archivedFinalResponse = isWorking
      ? this.state.finalResponse?.trim()
      : undefined;
    const updates: Partial<AgentUIState> = {
      isWorking,
      status,
      // Clear final response when starting new work
      finalResponse: isWorking ? null : this.state.finalResponse,
      streamingResponse: null,
      thinking: isWorking ? null : this.state.thinking,
    };

    if (isWorking) {
      const archivedMessages = this.archiveCompletedTurnMessages(
        this.state.chatMessages,
        archivedFinalResponse,
        this.state.completionStats,
        this.state.thinking,
      );
      if (archivedMessages !== this.state.chatMessages) {
        updates.chatMessages = archivedMessages;
      }
    } else {
      Object.assign(updates, this.archiveIdleReply(this.state.chatMessages, this.state.finalResponse, this.state.thinking));
    }

    // When stopping work, save completion stats from current elapsed/tokens.
    // Only a turn that actually ran gets a summary: an idle transition after a
    // slash command would otherwise reuse the previous turn's counters and
    // label them "Completed" even when that turn failed.
    const turnEnded = options.succeeded !== undefined || options.interrupted === true || options.needsReview === true || this.countersChangedSinceSummary;
    if (!isWorking && turnEnded && (this.state.elapsed || this.state.tokens)) {
      const completionStatus = options.interrupted
        ? 'interrupted'
        : options.needsReview
          ? 'needs_review'
        : options.succeeded === false
          ? 'failed'
          : this.state.completionStats?.status;
      updates.completionStats = {
        elapsed: this.state.elapsed || '0s',
        tokens: this.state.tokens || '0 tokens',
        ...(completionStatus ? { status: completionStatus } : {})
      };
      this.countersChangedSinceSummary = false;
    }

    // Turn outcome for ambient UI (Axo): known even when no summary row is written.
    if (isWorking) updates.lastTurnOutcome = undefined;
    else if (options.interrupted) updates.lastTurnOutcome = 'interrupted';
    else if (options.needsReview) updates.lastTurnOutcome = 'needs_review';
    else if (options.succeeded !== undefined) {
      updates.lastTurnOutcome = options.succeeded ? 'completed' : 'failed';
    }

    // When starting new work, clear completion stats
    if (isWorking) {
      updates.completionStats = null;
      updates.commandResult = undefined;
    }

    if (isWorking && this.state.tip?.kind === 'upgrade') {
      updates.tip = undefined;
    }

    this.updateState(updates);
    this.syncTips();
  }

  /**
   * Update the status text
   */
  setStatus(status: string): void {
    if (this.state.status === status) {
      return;
    }
    this.updateState({ status });
  }

  setInteractionMode(interactionMode: InteractionMode): void {
    if (this.state.interactionMode === interactionMode) {
      return;
    }
    this.updateState({ interactionMode });
  }

  /**
   * Update elapsed time display
   */
  setElapsed(elapsed: string): void {
    this.countersChangedSinceSummary = true;
    if (this.state.elapsed === elapsed) {
      return;
    }
    this.updateState({ elapsed });
  }

  /**
   * Update token count display
   */
  setTokens(tokens: string): void {
    this.countersChangedSinceSummary = true;
    if (this.state.tokens === tokens) {
      return;
    }
    this.updateState({ tokens });
  }

  private historyMessage(role: 'user' | 'assistant', content: string, renderMarkdown = true): ChatLogMessage {
    const message: ChatLogMessage = { role, content, ...(renderMarkdown ? {} : { renderMarkdown: false }) };
    if (!terminalPreviewMode()) return message;
    if (role === 'user' && this.options.getAttachedImage) {
      const ids = new Set(Array.from(content.matchAll(/\[Image #(\d+)\]/g), match => Number(match[1])));
      for (const id of [...ids].slice(0, 4)) {
        const data = this.options.getAttachedImage(id);
        if (data) this.showImagePreview(`[Image #${id}]`, () => data, message);
      }
    } else if (role === 'assistant' && renderMarkdown && this.options.workspaceRoot) {
      const root = this.options.workspaceRoot;
      for (const file of markdownImageFiles(content)) {
        this.showImagePreview('Image: ' + file, () => readWorkspaceImage(root, file), message);
      }
    }
    return message;
  }

  showEmbeddedImage(label: string, url: string): void {
    this.showImagePreview(label, () => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  }

  private showImagePreview(label: string, load: () => Buffer | undefined | Promise<Buffer | undefined>, owner?: ChatLogMessage): void {
    this.imageGallery.show(load, (preview, evicted) => {
      const messages = this.state.chatMessages.map(message =>
        evicted !== undefined && message.preview?.id === evicted ? { ...message, preview: undefined } : message);
      const index = owner ? messages.indexOf(owner) : -1;
      if (owner && index < 0) return;
      // Ink Static is append-only. In full screen, anchor a late decode to its originating reply.
      let at = messages.length;
      if (this.fullScreenTranscript && index >= 0) {
        at = index + 1;
        while (messages[at]?.role === 'image') at++;
      }
      messages.splice(at, 0, { role: 'image', content: stripAnsiCodes(label).replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').slice(0, 240), preview });
      this.updateState({ chatMessages: messages });
    });
  }

  addUserMessage(message: string): void {
    const archivedMessages = this.archiveCompletedTurnMessages(
      this.state.chatMessages,
      this.state.finalResponse?.trim() || undefined,
      this.state.completionStats,
      this.state.thinking,
    );

    this.updateState({
      userMessages: [...this.state.userMessages, message],
      chatMessages: [...archivedMessages, this.historyMessage('user', message)],
      finalResponse: this.state.finalResponse ? null : this.state.finalResponse,
      thinking: this.state.thinking ? null : this.state.thinking,
      completionStats: this.state.completionStats ? null : this.state.completionStats,
    });
  }

  addAssistantMessage(message: string, renderMarkdown = true): void {
    const content = renderMarkdown ? message.trim() : message;
    if (!content.trim()) {
      return;
    }

    this.updateState({
      streamingResponse: null,
      chatMessages: [...this.state.chatMessages, this.historyMessage('assistant', content, renderMarkdown)],
    });
  }

  /**
   * Keep high-frequency operational command results adjacent to the status
   * line, rather than growing the transcript above the composer.
   */
  setCommandResult(command: string, output: string): void {
    const content = output.trim();
    if (!content) {
      return;
    }
    const commandResult: CommandResultState = { command, output: content };
    this.updateState({ commandResult });
  }

  /**
   * Show or clear the paired-phone line. Returns whether a standing indicator shows it: the
   * full-screen header does, the classic layout has nowhere to keep one.
   */
  setMobileConnected(mobileConnected: boolean): boolean {
    this.updateState({ mobileConnected });
    return Boolean(this.fullScreenTranscript);
  }

  addNotification(message: string, options?: { placement: 'transcript' }): void {
    const content = message.trim();
    if (!content) {
      return;
    }

    if (options?.placement === 'transcript') {
      this.updateState({ chatMessages: [...this.state.chatMessages, { role: 'notification', content }] });
      return;
    }

    this.updateState({
      notifications: this.appendNotifications(content),
    });
  }

  /** Only the newest notifications are ever drawn, so older ones are released immediately. */
  private appendNotifications(content: string): string[] {
    return [...this.state.notifications, content].slice(-MAX_VISIBLE_NOTIFICATIONS);
  }

  /** Only the newest tool outputs are ever drawn, so older ones are released immediately. */
  private appendToolOutputs(...entries: ToolOutputItem[]): ToolOutputItem[] {
    return [...this.state.toolOutputs, ...entries].slice(-MAX_TOOL_OUTPUT_ENTRIES);
  }

  upsertNotification(key: string, message: string): void {
    const content = message.trim();
    if (!content) {
      return;
    }

    const previousContent = this.notificationContentsByKey.get(key);
    if (previousContent === content) {
      return;
    }

    const previousIndex = previousContent === undefined
      ? -1
      : this.state.notifications.lastIndexOf(previousContent);
    const notifications = previousIndex === -1
      ? this.appendNotifications(content)
      : this.state.notifications.map((notification, index) =>
        index === previousIndex ? content : notification,
      );

    this.notificationContentsByKey.set(key, content);
    this.updateState({ notifications });
  }

  setChatMessages(messages: ChatLogMessage[]): void {
    this.imageGallery.clear();
    this.updateState({
      chatMessages: messages,
      staticChatMessageOffset: 0,
      chatHistoryEpoch: this.state.chatHistoryEpoch + 1,
      userMessages: messages
        .filter((message) => message.role === 'user')
        .map((message) => message.content),
    });
  }

  startComputerUseStep(id: string, tool: string, args: Record<string, unknown>): void {
    if (!tool.startsWith(COMPUTER_USE_TOOL_PREFIX)) return;
    this.updateState({ computerUseSteps: [
      ...(this.state.computerUseSteps ?? []).filter(step => step.id !== id),
      { id, label: computerUseStepLabel(tool, args), status: 'running' },
    ] });
  }

  finishComputerUseStep(id: string, success: boolean, output: string): void {
    this.updateState({ computerUseSteps: (this.state.computerUseSteps ?? []).map(step => step.id === id
      ? { ...step, ...computerUseStepResult(success, output) }
      : step) });
  }

  addToolCall(tool: string, detail: string): void {
    this.updateState({
      chatMessages: [
        ...this.state.chatMessages,
        { role: 'tool_call', tool, content: detail.trim() },
      ],
    });
  }

  /**
   * Add a tool output entry
   */
  addToolOutput(
    tool: string,
    success: boolean,
    output: string,
    thought?: string,
    expandedOutput?: string,
    options: { interrupted?: boolean } = {},
  ): void {
    const interrupted = options.interrupted === true ? { interrupted: true } : {};
    const entry: ToolOutputEntry = {
      id: `tool-${++this.toolIdCounter}`,
      tool,
      success,
      ...interrupted,
      output,
      timestamp: Date.now(),
      thought,
      expandedOutput,
    };
    this.updateState({
      toolOutputs: this.appendToolOutputs(entry),
      expandedToolOutputId: undefined,
      chatMessages: [
        ...this.state.chatMessages,
        { role: 'tool', tool, success, ...interrupted, content: output, expandedOutput },
      ],
    });
  }

  addWorkspaceChanges(changeSet: WorkspaceChangeSet): void {
    const output = serializeWorkspaceChangeSet(changeSet);
    const expandable = hasWorkspaceDiffDetails(changeSet, (process.stdout.columns ?? 80) - 1);
    this.addToolOutput('workspace_changes', true, output, undefined, expandable ? output : undefined);
  }

  /**
   * Add multiple tool outputs at once (batched)
   */
  addToolOutputs(outputs: Array<{
    tool: string;
    success: boolean;
    output: string;
    thought?: string;
    expandedOutput?: string;
  }>): void {
    const entries: ToolOutputEntry[] = outputs.map((o, i) => ({
      id: `tool-${++this.toolIdCounter}`,
      tool: o.tool,
      success: o.success,
      output: o.output,
      expandedOutput: o.expandedOutput,
      timestamp: Date.now(),
      // Only show thought on first tool (to avoid repetition)
      thought: i === 0 ? o.thought : undefined
    }));
    this.updateState({
      toolOutputs: this.appendToolOutputs(...entries),
      expandedToolOutputId: undefined,
      chatMessages: [
        ...this.state.chatMessages,
        ...entries.map((entry) => ({
          role: 'tool' as const,
          tool: entry.tool,
          success: entry.success,
          content: entry.output,
          expandedOutput: entry.expandedOutput,
        })),
      ],
    });
  }

  /**
   * Add a grouped batch of parallel tool results, grouped by tool type.
   */
  addToolOutputBatch(
    items: BatchToolItem[],
    thought?: string
  ): void {
    // Group items by tool type
    const groupMap = new Map<string, BatchToolItem[]>();
    for (const item of items) {
      const existing = groupMap.get(item.tool) ?? [];
      existing.push(item);
      groupMap.set(item.tool, existing);
    }

    const groups = Array.from(groupMap.entries()).map(([tool, groupItems]) => ({
      tool,
      items: groupItems
    }));

    const entry: ToolOutputBatchEntry = {
      id: `tool-batch-${++this.toolIdCounter}`,
      type: 'batch' as const,
      thought,
      groups,
      allSuccess: items.every(i => i.success),
      timestamp: Date.now()
    };

    this.updateState({
      toolOutputs: this.appendToolOutputs(entry),
      expandedToolOutputId: undefined,
      chatMessages: [
        ...this.state.chatMessages,
        {
          role: 'tool_batch',
          tool: groups.length === 1 ? groups[0]!.tool : 'tools',
          success: entry.allSuccess,
          content: '',
          groups,
        },
      ],
    });
  }

  /**
   * Reset all state and clear the terminal screen.
   * Used by /clear and /new to give a fresh UI without corrupting
   * Ink's log-update state with raw ANSI escape sequences.
   */
  resetAndClearScreen(): void {
    this.imageGallery.clear();
    const newState = {
      ...createInitialUIState(),
      chatHistoryEpoch: this.state.chatHistoryEpoch + 1,
      interactionMode: this.options.getInteractionMode?.() ?? this.state.interactionMode,
      announcement: this.state.announcement,
      feedbackSurvey: this.state.feedbackSurvey,
      // /clear and /new start a fresh task, not a fresh Axo.
      axo: this.state.axo,
    };
    this.queuedInstructionEntries = [];
    this.notificationContentsByKey.clear();
    this.state = newState;
    if (this.wrapperRef.current) {
      this.wrapperRef.current.updateState(newState);
    }
    if (this.instance) {
      this.instance.clear();
    }
    process.stdout.write('\x1b[2J\x1b[H');
  }

  /**
   * Remove a live command from the live commands list without converting it to a static tool output.
   * Used when the caller will handle adding the final output themselves.
   */
  removeLiveCommand(id: string): void {
    this.updateState({
      liveCommands: this.state.liveCommands.filter((item) => item.id !== id)
    });
  }

  startLiveCommand(command: string): string {
    const id = `live-command-${++this.toolIdCounter}`;
    const entry: LiveCommandEntry = {
      id,
      command,
      stdout: '',
      stderr: '',
      startedAt: Date.now(),
      isExpanded: false,
    };
    this.updateState({
      liveCommands: [...this.state.liveCommands, entry],
      expandedToolOutputId: undefined,
    });
    return id;
  }

  /**
   * Append output to a live command.
   * Output is buffered and flushed periodically to prevent flickering
   * from rapid React state updates during streaming.
   */
  appendLiveCommandOutput(id: string, stream: 'stdout' | 'stderr', chunk: string): void {
    // Accumulate output in a buffer instead of triggering a React update on every chunk.
    // This prevents flickering by batching rapid output into periodic flushes.
    let pending = this.pendingLiveOutput.get(id);
    if (!pending) {
      pending = { stdout: '', stderr: '' };
      this.pendingLiveOutput.set(id, pending);
    }
    if (stream === 'stdout') {
      pending.stdout = appendBoundedLiveOutput(pending.stdout, stripAnsiCodes(chunk));
    } else {
      pending.stderr = appendBoundedLiveOutput(pending.stderr, stripAnsiCodes(chunk));
    }

    // Schedule a flush if not already pending
    if (!this.liveOutputFlushTimer) {
      this.liveOutputFlushTimer = setTimeout(
        () => this.flushLiveCommandOutput(),
        InkRenderer.LIVE_OUTPUT_FLUSH_INTERVAL_MS
      );
    }
  }

  /** Flush accumulated live command output buffers to React state */
  private flushLiveCommandOutput(): void {
    if (this.liveOutputFlushTimer) {
      clearTimeout(this.liveOutputFlushTimer);
    }
    this.liveOutputFlushTimer = null;

    if (this.pendingLiveOutput.size === 0) {
      return;
    }

    this.updateState({
      liveCommands: this.state.liveCommands.map((entry) => {
        const pending = this.pendingLiveOutput.get(entry.id);
        if (!pending) {
          return entry;
        }

        return {
          ...entry,
          stdout: appendBoundedLiveOutput(entry.stdout, pending.stdout),
          stderr: appendBoundedLiveOutput(entry.stderr, pending.stderr),
        };
      })
    });

    // Clear pending buffers
    this.pendingLiveOutput.clear();
  }

  finishLiveCommand(id: string, success: boolean, error?: string, toolOrigin: ChatLogMessage['toolOrigin'] = 'agent'): void {
    // Flush any pending output for this command before finalizing
    if (this.pendingLiveOutput.has(id)) {
      // Apply pending output directly to the entry without going through React
      const pending = this.pendingLiveOutput.get(id)!;
      this.state = {
        ...this.state,
        liveCommands: this.state.liveCommands.map((e) => {
          if (e.id !== id) return e;
          return {
            ...e,
            stdout: appendBoundedLiveOutput(e.stdout, pending.stdout),
            stderr: appendBoundedLiveOutput(e.stderr, pending.stderr),
          };
        })
      };
      this.pendingLiveOutput.delete(id);
    }

    // Cancel any pending flush timer if this was the last pending command
    if (this.pendingLiveOutput.size === 0 && this.liveOutputFlushTimer) {
      clearTimeout(this.liveOutputFlushTimer);
      this.liveOutputFlushTimer = null;
    }

    const entry = this.state.liveCommands.find((item) => item.id === id);
    if (!entry) {
      return;
    }

    const sections: string[] = [];
    if (entry.stdout.trim()) {
      sections.push(entry.stdout);
    }
    if (entry.stderr.trim()) {
      sections.push(entry.stderr);
    }
    if (!success && error && !sections.includes(error)) {
      sections.push(error);
    }

    const finalizedEntry: ToolOutputEntry = {
      id: `tool-${++this.toolIdCounter}`,
      tool: 'shell',
      success,
      output: formatCompletedLiveOutput(entry.command, sections),
      timestamp: Date.now(),
    };

    this.updateState({
      liveCommands: this.state.liveCommands.filter((item) => item.id !== id),
      toolOutputs: this.appendToolOutputs(finalizedEntry),
      expandedToolOutputId: undefined,
      chatMessages: [
        ...this.state.chatMessages,
        {
          role: 'tool',
          tool: finalizedEntry.tool,
          toolOrigin,
          success,
          content: finalizedEntry.output,
        },
      ],
    });
  }

  toggleActiveLiveCommandExpanded(commandId?: string): void {
    let active = commandId
      ? this.state.liveCommands.find((entry) => entry.id === commandId)
      : this.state.liveCommands[this.state.liveCommands.length - 1];
    if (!active) {
      return;
    }

    if (this.pendingLiveOutput.has(active.id)) {
      this.flushLiveCommandOutput();
      active = commandId
        ? this.state.liveCommands.find((entry) => entry.id === commandId)
        : this.state.liveCommands[this.state.liveCommands.length - 1];
      if (!active) {
        return;
      }
    }

    this.updateState({
      liveCommands: this.state.liveCommands.map((entry) =>
        entry.id === active.id
          ? { ...entry, isExpanded: !entry.isExpanded }
          : entry
      )
    });
  }

  toggleLatestToolOutputExpanded(): void {
    this.toggleToolOutputExpanded();
  }

  /** Toggle the details of one finished tool result; without an id, the latest that has any. */
  toggleToolOutputExpanded(id?: string): void {
    const expandable = this.state.toolOutputs.filter((entry): entry is ToolOutputEntry => (
      entry.type !== 'batch' && Boolean(entry.expandedOutput)
    ));
    // Without an id the key closes whatever is open before it opens the latest result.
    const target = expandable.find((entry) => entry.id === (id ?? this.state.expandedToolOutputId))
      ?? (id === undefined ? expandable.at(-1) : undefined);
    if (!target) return;

    this.updateState({
      expandedToolOutputId: this.state.expandedToolOutputId === target.id
        ? undefined
        : target.id,
    });
  }

  /**
   * Set thinking output
   */
  setThinking(thought: string | null): void {
    this.updateState({ thinking: thought });
  }

  /**
   * Set context percentage (0-100)
   */
  setContextPercent(percent: number): void {
    if (this.state.contextPercent === percent) {
      return;
    }
    this.updateState({ contextPercent: percent });
  }

  /**
   * Set current context token usage and total context window.
   */
  setContextTokens(contextTokens: ContextTokenDisplay | undefined): void {
    if (contextTokensEqual(this.state.contextTokens, contextTokens)) {
      return;
    }
    this.updateState({ contextTokens });
  }

  /**
   * Set provider and model for display in the status line
   */
  setProviderModel(provider: string, model: string): void {
    if (this.state.provider === provider && this.state.model === model) {
      return;
    }
    this.updateState({ provider, model });
  }

  setPlanLabel(planLabel: string | undefined): void {
    if (this.state.planLabel === planLabel) {
      return;
    }
    this.updateState({ planLabel });
  }

  setUsageLabel(usageLabel: string | undefined): void {
    if (this.state.usageLabel === usageLabel) {
      return;
    }
    this.updateState({ usageLabel });
  }

  setAnnouncement(announcement: AnnouncementLineState | undefined): void {
    this.updateState({ announcement });
  }

  setFeedbackSurvey(feedbackSurvey: FeedbackSurveyState | undefined): void {
    this.updateState({ feedbackSurvey });
  }

  setTip(tip: TipLineState | undefined): void {
    this.updateState({ tip });
  }

  private syncTips(): void {
    if (!this.options.tipProvider) {
      return;
    }
    if (!this.state.tip) {
      this.showNextTip();
    }
    if (this.tipTimer) {
      return;
    }
    this.tipTimer = setInterval(() => this.showNextTip(), TIP_ROTATION_MS);
    this.tipTimer.unref?.();
  }

  private stopTips(): void {
    if (this.tipTimer) {
      clearInterval(this.tipTimer);
      this.tipTimer = null;
    }
  }

  private showNextTip(): void {
    if (this.state.tip?.kind === 'upgrade') {
      return;
    }
    const width = idleTipWidth(process.stdout.columns ?? 80);
    const text = this.options.tipProvider?.((tip) => fitsIdleTip(tip, width));
    this.updateState({ tip: text ? { kind: 'tip', text } : undefined });
  }

  /**
   * Replace todo-kind activity items while preserving active sub-agent rows.
   */
  setTodoActivityItems(todos: ActivityItem[]): void {
    const existing = this.state.activityItems ?? [];
    const subagents = existing.filter((item) => item.kind === 'subagent');
    this.updateState({
      activityItems: [...todos.filter((item) => item.kind === 'todo'), ...subagents],
    });
  }

  /**
   * Upsert a single activity row (used for sub-agent start/stop lifecycle).
   */
  upsertActivityItem(item: ActivityItem): void {
    const existing = this.state.activityItems ?? [];
    const index = existing.findIndex((entry) => entry.id === item.id);
    if (index === -1) {
      this.updateState({ activityItems: [...existing, item] });
      return;
    }
    const next = existing.slice();
    next[index] = { ...existing[index], ...item };
    this.updateState({ activityItems: next });
  }

  /** Clear all sticky activity rows (new turn / /new). */
  clearActivityItems(): void {
    this.updateState({ activityItems: [] });
  }

  setTeamActivity(teamActivity: TeamActivitySnapshot): void {
    this.updateState({ teamActivity });
  }

  setAgentRuns(agentRuns: AgentRunsSnapshot): void {
    this.updateState({ agentRuns });
  }

  /** Lanes listed underneath the composer; an empty list removes the section. */
  setLanes(lanes: Lane[]): void {
    this.updateState({ lanes: lanes.length > 0 ? lanes : undefined });
  }

  /** The lane shown in place of main; null returns to main. */
  setLaneView(view: LaneViewState | null): void {
    this.updateState({ laneView: view ?? undefined });
  }

  setAgentRunsPanelVisible(visible: boolean, source?: AgentRunSource): void {
    this.updateState({ agentRunsPanelVisible: visible, agentRunsSource: source });
  }

  setTeamPanelVisible(visible: boolean): void {
    this.updateState({ teamPanelVisible: visible });
  }

  toggleTeamPanel(): void {
    this.setTeamPanelVisible(!this.state.teamPanelVisible);
  }

  setSwarmActivity(snapshot: SwarmSnapshot | null): void {
    if (!snapshot?.active) {
      this.updateState({ swarmActivity: snapshot, swarmPanelVisible: false });
      return;
    }
    this.updateState({ swarmActivity: snapshot });
  }

  setSwarmPanelVisible(visible: boolean, initialTab?: 'roster' | 'board' | 'plan'): void {
    this.updateState({
      swarmPanelVisible: visible,
      ...(initialTab ? { swarmPanelTab: initialTab } : {}),
    });
  }

  toggleSwarmPanel(): void {
    this.setSwarmPanelVisible(!this.state.swarmPanelVisible);
  }

  setDreamActive(
    active: boolean,
    lenses?: string[],
    screensaverEnabled?: boolean,
    details?: {
      state?: DreamState;
      activityLog?: string[];
      liveInsights?: DreamLiveInsight[];
    },
  ): void {
    const partial: Partial<AgentUIState> = { dreamActive: active };
    if (lenses !== undefined) {
      const current = this.state.dreamLenses ?? [];
      const changed = current.length !== lenses.length
        || lenses.some((lens, index) => current[index] !== lens);
      if (changed) {
        partial.dreamLenses = [...lenses];
      }
    } else if (!active && (this.state.dreamLenses?.length ?? 0) > 0) {
      partial.dreamLenses = [];
    }
    if (screensaverEnabled !== undefined) {
      partial.dreamScreensaverEnabled = screensaverEnabled;
    }
    if (details?.state !== undefined) {
      partial.dreamState = details.state;
    }
    if (details?.activityLog !== undefined) {
      partial.dreamActivityLog = [...details.activityLog];
    }
    if (details?.liveInsights !== undefined) {
      partial.dreamLiveInsights = [...details.liveInsights];
    }
    this.updateState(partial);
  }

  openDreamDialog(): void {
    this.updateState({
      dreamDialogVisible: true,
      dreamReviewVisible: false,
    });
  }

  closeDreamDialog(): void {
    this.updateState({ dreamDialogVisible: false });
  }

  openReplInspector(snapshot: ReplInspectorSnapshot): void {
    this.updateState({
      replInspectorVisible: true,
      replInspectorSnapshot: snapshot,
    });
  }

  closeReplInspector(): void {
    this.updateState({ replInspectorVisible: false });
  }

  setExtensionSelectionActions(actions: ExtensionSelectionAction[]): void {
    this.updateState({ extensionSelectionActions: [...actions] });
  }

  openExtensionView(
    view: ExtensionRuntimeView,
    options: { workspaceRoot: string; args: string[]; props?: Record<string, unknown> },
  ): Promise<string | null> {
    if (this.state.activeExtensionView) {
      this.state.activeExtensionView.resolve(null);
    }
    return new Promise<string | null>((resolve) => {
      this.updateState({
        activeExtensionView: {
          view,
          workspaceRoot: options.workspaceRoot,
          args: options.args,
          props: options.props,
          resolve,
        },
      });
    });
  }

  closeExtensionView(value?: string): void {
    const current = this.state.activeExtensionView;
    this.updateState({ activeExtensionView: null });
    current?.resolve(value ?? null);
  }

  setDreamDigestCount(count: number): void {
    this.updateState({ dreamDigestCount: Math.max(0, Math.floor(count)) });
  }

  openDreamReview(entries: DreamReviewEntry[]): void {
    this.updateState({
      dreamReviewVisible: true,
      dreamReviewEntries: [...entries],
    });
  }

  setDreamReviewEntries(entries: DreamReviewEntry[]): void {
    this.updateState({ dreamReviewEntries: [...entries] });
  }

  closeDreamReview(): void {
    this.updateState({ dreamReviewVisible: false });
  }

  /** `~axo …` from the composer. Summoning or dismissing Axo is remembered across sessions. */
  handleAxoCommand(command: AxoCommand): void {
    const before = this.state.axo ?? AXO_AWAY;
    // Anything Axo is asked replaces an answer still on its way.
    this.axoQuestion?.abort();
    this.axoQuestion = null;
    const askAxo = this.options.askAxo;
    const axo = command.kind === 'say' && askAxo
      ? withAxoCue(before, { kind: 'think', text: command.text }, Date.now())
      : applyAxoCommand(before, command, Date.now());
    this.updateState({ axo });
    if (axo.enabled !== before.enabled) void (this.options.saveAxoEnabled ?? writeAxoEnabled)(axo.enabled);
    if (command.kind === 'say' && askAxo) void this.answerAxoQuestion(askAxo, command.text);
  }

  private axoQuestion: AbortController | null = null;

  private async answerAxoQuestion(
    askAxo: NonNullable<InkRendererOptions['askAxo']>,
    question: string,
  ): Promise<void> {
    const controller = new AbortController();
    this.axoQuestion = controller;
    let answer: string | null = null;
    try {
      answer = await askAxo(question, controller.signal);
    } catch {
      answer = null;
    }
    // A newer command, or Axo going home, makes this answer stale.
    if (this.axoQuestion !== controller || !this.state.axo?.enabled) return;
    this.axoQuestion = null;
    this.updateState({ axo: withAxoCue(this.state.axo, { kind: 'answer', text: answer ?? AXO_NO_ANSWER }, Date.now()) });
  }

  /** Axo finished its goodbye after `~axo home`. */
  sendAxoHome(): void {
    this.axoQuestion?.abort();
    this.axoQuestion = null;
    this.updateState({ axo: sendAxoHome() });
    void (this.options.saveAxoEnabled ?? writeAxoEnabled)(false);
  }

  setGoalActivity(goalActivity: GoalSessionSnapshot): void {
    this.updateState({ goalActivity });
  }

  setGoalPanelVisible(visible: boolean): void {
    this.updateState({ goalPanelVisible: visible });
  }

  toggleGoalPanel(): void {
    this.setGoalPanelVisible(!this.state.goalPanelVisible);
  }

  /**
   * Replace all status/help line extension points.
   */
  setLineExtensions(lineExtensions: AgentUILineExtensions | undefined): void {
    this.updateState({ lineExtensions });
  }

  /**
   * Replace built-in configured status/help line fields without overwriting
   * extension-provided line extensions.
   */
  setConfiguredLineExtensions(configuredLineExtensions: AgentUILineExtensions | undefined): void {
    if (agentUILineExtensionsEqual(this.state.configuredLineExtensions, configuredLineExtensions)) {
      return;
    }
    this.updateState({ configuredLineExtensions });
  }

  setShowModeLabel(showModeLabel: boolean): void {
    if (this.state.showModeLabel === showModeLabel) {
      return;
    }
    this.updateState({ showModeLabel });
  }

  setRuntimeSlashCommands(commands: SlashCommand[]): void {
    // A new command list resets the open dropdown, even when a reload changed no commands.
    if (isDeepStrictEqual(this.state.runtimeSlashCommands ?? this.options.slashCommands, commands)) return;
    this.updateState({ runtimeSlashCommands: [...commands] });
  }

  setExtensionKeybindings(keybindings: ExtensionKeybinding[]): void {
    this.updateState({ extensionKeybindings: [...keybindings] });
  }

  setRuntimeLineExtensions(lineExtensions: AgentUILineExtensions | undefined): void {
    this.updateState({ extensionLineExtensions: lineExtensions });
  }

  /**
   * Clear the composer input (e.g. after a slash command completes)
   */
  clearInput(): void {
    this.updateState({ currentInput: '', peerDraft: undefined, peerInputMetadata: undefined });
  }

  setInput(text: string): void {
    this.updateState({ currentInput: text, peerDraft: undefined, peerInputMetadata: undefined });
  }

  setPeerDraft(draft: PeerComposerDraft): void {
    this.updateState({
      currentInput: draft.text ?? `:${draft.reference.alias} `,
      peerDraft: structuredClone(draft),
      peerInputMetadata: {
        peerReferences: [structuredClone(draft.reference)],
        peerScope: draft.scope ?? this.state.peerInputMetadata?.peerScope ?? 'workspace',
        ...(draft.replyTo ? { peerReplyTo: draft.replyTo } : {}),
      },
    });
  }

  refreshPeers(): void {
    this.updateState({ peerDirectoryVersion: (this.state.peerDirectoryVersion ?? 0) + 1 });
  }

  refreshWorkspaceFiles(): void {
    this.updateState({ workspaceFilesVersion: (this.state.workspaceFilesVersion ?? 0) + 1 });
  }

  setPendingSuggestion(pendingSuggestion?: Promise<void>): void {
    const pendingId = ++this.pendingSuggestionId;
    if (!pendingSuggestion) {
      return;
    }

    pendingSuggestion.then(() => {
      if (pendingId !== this.pendingSuggestionId) {
        return;
      }
      const currentInput = this.wrapperRef.current?.getState().currentInput ?? this.state.currentInput;
      if (currentInput.trim().length > 0 || !this.options.suggestionProvider?.()) {
        return;
      }

      this.updateState({ suggestionRefreshId: ++this.suggestionRefreshSeq });
    }).catch(() => {});
  }

  /**
   * Pause input handling by stopping the renderer (preserves state)
   * Use this before external prompts that need stdin access
   */
  pause(): void {
    writeAutohandDebugLine(`[DEBUG] InkRenderer.pause: lifecycle=${this.lifecycle.state}`);
    if (!this.lifecycle.trySend('pause')) {
      return;
    }
    const instance = this.instance;
    if (instance) {
      // Sync state from wrapper before unmounting
      if (this.wrapperRef.current) {
        const currentInput = this.state.currentInput;
        const queuedInstructions = this.state.queuedInstructions;
        const queuedInstructionSequences = this.state.queuedInstructionSequences;
        const queuedInstructionMetadata = this.state.queuedInstructionMetadata;
        this.state = {
          ...this.wrapperRef.current.getState(),
          currentInput,
          queuedInstructions,
          queuedInstructionSequences,
          queuedInstructionMetadata,
        };
      }
      // Ink 7 schedules useInput cleanup through React's passive-effect queue.
      // Callers yield a macrotask after pause() so the modal can attach a fresh
      // readable listener and re-enable raw mode without racing the composer.
      // Clear the live composer frame before unmounting so it does not remain
      // above the fresh composer after the modal closes. resume() replays the
      // canonical chat transcript instead of relying on this frame's pixels.
      try {
        instance.clear();
      } finally {
        instance.unmount();
        this.releaseHeldConsole();
        this.instance = null;
      }

      // Safety net: ensure stdin is in a clean paused, non-raw state before
      // modal prompts take ownership. Do not remove global listeners here:
      // Ink owns its own cleanup, and other integrations may share stdin.
      safeSetRawMode(process.stdin, false);
    }
  }

  /**
   * Resume input handling by restarting the renderer with preserved state
   */
  async resume(): Promise<void> {
    writeAutohandDebugLine(`[DEBUG] InkRenderer.resume: lifecycle=${this.lifecycle.state}`);
    if (this.lifecycle.is('resuming')) {
      await this.pendingResume;
      return;
    }
    if (!this.lifecycle.trySend('resume')) {
      return;
    }
    const pending = this.remountAfterModal();
    this.pendingResume = pending;
    try {
      await pending;
    } finally {
      if (this.pendingResume === pending) this.pendingResume = null;
    }
  }

  private async remountAfterModal(): Promise<void> {
    // Yield a macrotask so React 19's Scheduler flushes any pending passive
    // effect cleanup from a just-unmounted Ink instance (from pause()).
    // Ink's reconciler uses Scheduler.unstable_scheduleCallback (macrotask) for
    // passive effects, so without this yield the previous instance's useInput
    // cleanup runs AFTER the new instance's useInput effect, calling setRawMode(false)
    // and removing the readable listener we just attached — symptom: composer
    // renders but keyboard is frozen (stdin in cooked/line-buffered mode).
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!this.lifecycle.is('resuming')) {
      return;
    }

    // Ensure stdin is restored to proper state after Modal prompts
    if (process.stdin.isTTY) {
      safeSetRawMode(process.stdin, true);
    }
    // DO NOT call process.stdin.resume() here.
    // After the modal's cleanup, the stream has no 'readable' listener,
    // so resume() would switch it to flowing mode. When the Composer
    // later attaches its own 'readable' listener, Node.js does NOT
    // automatically switch back to paused mode, so the Composer never
    // receives keystrokes.

    // Clear terminal from cursor to end of screen to remove residual
    // dynamic content (thinking, status, input box) from the previous
    // Ink instance. This prevents composer stacking on modal return.
    // \x1b[J = Erase in Display (clear from cursor to end of screen)
    process.stdout.write('\x1b[J');

    // Clear line and move to new line for clean restart
    if (!this.fullScreenTranscript) process.stdout.write('\n');
    this.fullScreenTranscript?.invalidate();

    // Create fresh ref for new instance
    this.wrapperRef = React.createRef<AgentUIWrapperHandle>();
    this.lastQueuedInstruction = null;

    // Unmounting the previous Ink instance removes its visible primary-screen
    // frame before the alternate-screen modal opens. Replay the canonical
    // chatMessages state when remounting so modal commands never erase the
    // user's transcript. Legacy arrays stay empty to avoid rendering their
    // entries alongside the canonical chat history.
    this.state = {
      ...this.state,
      staticChatMessageOffset: 0,
      userMessages: [],
      toolOutputs: [],
      notifications: [],
    };

    try {
      this.instance = this.mountAgentUI();
    } catch (error) {
      this.lifecycle.send('pause');
      throw error;
    }
    this.lifecycle.send('mounted');
    writeAutohandDebugLine('[DEBUG] InkRenderer.resume: instance created successfully');
  }

  /**
   * True when this text repeats the previous submission inside the duplicate
   * window, so queueing it would be a no-op and it must not be shown as accepted.
   */
  isDuplicateQueuedInstruction(instruction: string): boolean {
    return this.lastQueuedInstruction?.text === instruction &&
      Date.now() - this.lastQueuedInstruction.at < InkRenderer.DUPLICATE_INSTRUCTION_SUPPRESSION_MS;
  }

  /**
   * Add a queued instruction
   */
  addQueuedInstruction(instruction: string, metadata?: PeerInstructionMetadata): void {
    if (this.isDuplicateQueuedInstruction(instruction)) {
      return;
    }

    this.lastQueuedInstruction = { text: instruction, at: Date.now() };
    this.queuedInstructionEntries.push({ ...createSequencedQueuedWork(instruction), ...(metadata?.peerReferences.length ? structuredClone(metadata) : {}) });
    this.updateState({
      queuedInstructions: [...this.state.queuedInstructions, instruction],
      queuedInstructionSequences: this.queueSequences(),
      queuedInstructionMetadata: this.queueMetadata()
    });
  }

  /**
   * Replace an existing queued instruction while preserving queue order.
   */
  replaceQueuedInstruction(index: number, instruction: string, metadata?: PeerInstructionMetadata): boolean {
    if (index < 0 || index >= this.state.queuedInstructions.length) {
      return false;
    }

    const queuedInstructions = [...this.state.queuedInstructions];
    queuedInstructions[index] = instruction;
    const queuedEntry = this.queuedInstructionEntries[index];
    if (queuedEntry) {
      this.queuedInstructionEntries[index] = {
        sequence: queuedEntry.sequence,
        text: instruction,
        ...(metadata?.peerReferences.length ? structuredClone(metadata) : {}),
      };
    }
    this.updateState({ queuedInstructions, queuedInstructionSequences: this.queueSequences(), queuedInstructionMetadata: this.queueMetadata() });
    return true;
  }

  /**
   * Remove an existing queued instruction while preserving FIFO order.
   */
  removeQueuedInstruction(index: number): boolean {
    if (index < 0 || index >= this.state.queuedInstructions.length) {
      return false;
    }

    const queuedInstructions = this.state.queuedInstructions.filter((_, idx) => idx !== index);
    this.queuedInstructionEntries = this.queuedInstructionEntries.filter((_, idx) => idx !== index);
    this.updateState({ queuedInstructions, queuedInstructionSequences: this.queueSequences(), queuedInstructionMetadata: this.queueMetadata() });
    return true;
  }

  /** Send an unchanged queue entry into the active turn, then remove that entry. */
  steerQueuedInstruction(index: number, sequence: number | undefined, originalText: string, text: string): boolean {
    const queued = this.queuedInstructionEntries[index];
    if (!queued || sequence === undefined || queued.sequence !== sequence || queued.text !== originalText || !this.options.onSteerQueuedMessage?.(text)) {
      return false;
    }
    return this.removeQueuedInstruction(index);
  }

  private queueSequences(): number[] {
    return this.queuedInstructionEntries.map(entry => entry.sequence);
  }

  /**
   * Remove and return the next queued instruction
   */
  private queueMetadata(): Array<PeerInstructionMetadata | undefined> {
    return this.queuedInstructionEntries.map(entry => entry.peerReferences ? { peerReferences: structuredClone(entry.peerReferences), ...(entry.peerScope ? { peerScope: entry.peerScope } : {}) } : undefined);
  }

  dequeueInstruction(): string | undefined {
    return this.dequeueQueuedInstruction()?.text;
  }

  /** Inspect the oldest queued instruction without mutating the editable UI queue. */
  peekQueuedInstruction(): Readonly<SequencedQueuedWork & Partial<PeerInstructionMetadata>> | undefined {
    return this.queuedInstructionEntries[0];
  }

  /** Remove the oldest queued instruction while retaining its global FIFO ordinal. */
  dequeueQueuedInstruction(): (SequencedQueuedWork & Partial<PeerInstructionMetadata>) | undefined {
    const next = this.queuedInstructionEntries.shift();
    if (!next) return undefined;
    this.updateState({ queuedInstructions: this.state.queuedInstructions.slice(1), queuedInstructionSequences: this.queueSequences(), queuedInstructionMetadata: this.queueMetadata() });
    return next;
  }

  /**
   * Check if there are queued instructions
   */
  hasQueuedInstructions(): boolean {
    return this.state.queuedInstructions.length > 0;
  }

  /**
   * Get the queue count
   */
  getQueueCount(): number {
    return this.state.queuedInstructions.length;
  }

  /**
   * Clear all queued instructions
   */
  clearQueue(): void {
    this.queuedInstructionEntries = [];
    this.updateState({ queuedInstructions: [], queuedInstructionSequences: [], queuedInstructionMetadata: [] });
  }

  /**
   * Set the final response (displayed when not working)
   */
  setFinalResponse(response: string): void {
    const updates: Partial<AgentUIState> = { finalResponse: response, streamingResponse: null };
    if (!this.state.isWorking) {
      Object.assign(updates, this.archiveIdleReply(this.state.chatMessages, response, this.state.thinking));
    }
    this.updateState(updates);
  }

  /**
   * Move a finished reply (and the thought ahead of it) into the transcript.
   * A reply left in the dynamic frame makes Ink clear the screen and scrollback
   * on every repaint once it is taller than the viewport.
   */
  private archiveIdleReply(
    messages: ChatLogMessage[],
    finalResponse: string | null | undefined,
    thinking: string | null,
  ): Partial<AgentUIState> {
    const reply = finalResponse?.trim();
    if (!reply) {
      return {};
    }
    const archived = this.archiveCompletedTurnMessages(messages, reply, null, thinking);
    return {
      thinking: null,
      ...(archived !== messages ? { chatMessages: archived } : {}),
    };
  }

  /** A transient, bounded view of streamed content while the turn is still running. */
  setStreamingResponse(response: string | null): void {
    this.updateState({ streamingResponse: response });
  }

  /**
   * Clear all state for a new task
   */
  reset(): void {
    this.imageGallery.clear();
    const newState = {
      ...createInitialUIState(),
      interactionMode: this.options.getInteractionMode?.() ?? this.state.interactionMode,
      announcement: this.state.announcement,
      feedbackSurvey: this.state.feedbackSurvey,
      // /clear and /new start a fresh task, not a fresh Axo.
      axo: this.state.axo,
    };
    this.queuedInstructionEntries = [];
    this.notificationContentsByKey.clear();
    this.state = newState;

    // Use React state update if wrapper is mounted
    if (this.wrapperRef.current) {
      this.wrapperRef.current.updateState(newState);
    }
  }

  /**
   * Get current state (for external access)
   */
  getState(): Readonly<AgentUIState> {
    return this.state;
  }

  /**
   * Check if the Ink renderer is currently mounted and running
   */
  isRunning(): boolean {
    return this.lifecycle.is('mounted');
  }

  get lifecycleState(): InkRendererLifecycleState {
    return this.lifecycle.state;
  }
}
