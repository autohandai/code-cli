import { describeShellCommand } from '../../utils/shellExecution.js';
import { summarizeUnattendedApprovals } from '../../permissions/unattended.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import type { GoalMutationResult } from '../../goals/types.js';
import { formatToolObservation } from './AgentToolOutputRuntime.js';
import type { PermissionManager } from '../../permissions/PermissionManager.js';
import { getProviderConfig } from '../../config.js';
import { ensureSearchConfiguration, isSearchConfigured } from '../../actions/web.js';
import type { SkillsRegistry } from '../../skills/SkillsRegistry.js';
import { prepareSkillRequest } from './SkillRequestAttachment.js';
import { normalizePromptRoles, toTextOnlyContent } from '../../providers/messagePayload.js';
import { ApiError } from '../../providers/errors.js';
import { resolveRuntimeContextWindow } from '../../providers/runtimeContextWindow.js';
import { DEFAULT_TOOL_OUTPUT_MODE, formatToolOutputForDisplay, type ToolOutputDisplay, type ToolOutputMode } from '../../ui/toolOutput.js';
import { COMPUTER_USE_TOOL_PREFIX } from '../../computer/computerUseOutput.js';
import { getPlanModeManager } from '../../commands/plan.js';
import type {
  AgentAction,
  AgentOutputEvent,
  AgentRuntime,
  AssistantReactPayload,
  FunctionDefinition,
  LLMMessage,
  MultimodalMessage,
  LLMResponse,
  LLMUsage,
  ProviderName,
  TurnUsage,
  ToolCallRequest,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolImageInput,
  ToolImageRegistrationResult,
  LLMRetryEvent,
} from '../../types.js';
import type { LLMProvider } from '../../providers/LLMProvider.js';
import type { MemoryManager } from '../../memory/MemoryManager.js';
import type { AutoReportManager } from '../../reporting/AutoReportManager.js';
import type { ProjectManager } from '../../session/ProjectManager.js';
import type { SessionManager } from '../../session/SessionManager.js';
import type { ConversationManager } from '../conversationManager.js';
import type { Intent } from '../IntentDetector.js';
import { cleanSimpleChatReply, simpleChatMessages } from './SimpleChatHandler.js';
import type { SteeringQueue } from './SteeringQueue.js';
import type { ContextOrchestrator } from '../context/orchestrator.js';
import type { ToolManager } from '../toolManager.js';
import type { ToolsRegistry } from '../toolsRegistry.js';
import { calculateContextUsage, getContextWindow } from '../context/tokenizer.js';
import { filterToolsByRelevance, limitToolSelection } from '../toolFilter.js';
import { selectCodeModeTools } from './CodeModeRunner.js';
import type { PeerCommunicationRuntime } from './PeerCommunicationRuntime.js';
import type { AgentPeerRuntime } from './AgentPeerRuntime.js';
import { pushBounded } from '../../utils/bounded.js';
import { EXIT_PLAN_MODE_TOOL_DEFINITION, PLAN_TOOL_DEFINITION } from '../toolManager.js';
import {
  buildHostTokenUsageStatus,
  formatElapsedTime,
  formatTurnUsage,
  formatToolResultsBatch,
} from './AgentFormatter.js';
import {
  truncateToolLoopSignature,
} from './ToolLoopSignature.js';
import {
  inspectExpectedNativeToolResults,
  resolveAssistantToolCalls,
  ToolLoopGuard,
  ToolReflectionGuard,
} from './ToolLoopPolicy.js';
import { isAutohandDebugEnabled } from '../../utils/debugLog.js';
import { syncDynamicRuntimeExtensions } from './dynamicRuntimeExtensions.js';
import { isDeferredFinalResponse } from './ResponseCompletionClassifier.js';
import type { ResponseCompletionHook } from './ResponseCompletionClassifier.js';
import { evaluateAssistantTurn } from './TurnOutcomeEvaluator.js';
import { TruncationRecoveryTracker } from './TruncationRecovery.js';
import {
  WorkspaceChangeCapture,
  WorkspaceChangeCaptureBudgetError,
  WORKSPACE_CHANGE_CAPTURE_BUDGET_MS,
  type WorkspaceChangeCheckpoint,
  type WorkspaceChangeSet,
} from './WorkspaceChangeCapture.js';
import { stripAnsiCodes } from '../../ui/displayUtils.js';
import {
  getSessionPromptCacheDirective as deriveSessionPromptCacheDirective,
  PromptCacheToolSet,
} from './PromptCache.js';
import { usesAutohandAICloud } from '../../providers/AutohandAIProvider.js';
import { combineDeltaHandlers, StreamedOutputRelay, StreamingResponsePreview } from './StreamingResponsePreview.js';
import type { RunBudgetGate } from './RunBudget.js';
import { CheckpointAdvisor, checkpointForCalls, type AdvisorCheckpoint, type AdvisorReview, type TurnAdvisor } from './CheckpointAdvisor.js';
import { areProviderBackgroundCallsEnabled, canUseMoaAdvisor, isAutohandOrchestrationEnabled, ORCHESTRATION_INSTRUCTIONS } from './AutohandOrchestration.js';
import { createTeamMemberProvider } from '../teams/TeamModelPolicy.js';

const COMPLETION_REMINDER_TOOL_BATCH_THRESHOLD = 3;
const MAX_TOOL_FREE_RECOVERIES = 2;

/**
 * Turns provider retry events into a visible countdown. The periodic status renderer rewrites
 * the spinner line every second from its own verb and elapsed time, so it is paused for the
 * duration of the wait and resumed the moment the retry is sent.
 */
export function createRetryWaitStatus(
  host: Pick<AgentReactLoopHost, 'inkRenderer' | 'setSpinnerStatus' | 'startStatusUpdates' | 'stopStatusUpdates'>,
): { handle: (event: LLMRetryEvent) => void; dispose: () => void } {
  let countdown: ReturnType<typeof setInterval> | null = null;
  let waiting = false;

  const clearCountdown = () => {
    if (countdown) {
      clearInterval(countdown);
      countdown = null;
    }
  };
  const resume = () => {
    clearCountdown();
    if (waiting) {
      waiting = false;
      host.startStatusUpdates();
    }
  };
  const render = (remainingMs: number, event: Extract<LLMRetryEvent, { phase: 'waiting' }>) => {
    const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const label = `Waiting ${seconds}s for ${event.reason} (retry ${event.attempt}/${event.maxAttempts})... (esc to interrupt)`;
    host.setSpinnerStatus(label);
    host.inkRenderer?.setStatus(label);
  };

  return {
    handle(event) {
      if (event.phase !== 'waiting') {
        resume();
        return;
      }
      clearCountdown();
      if (!waiting) {
        waiting = true;
        host.stopStatusUpdates();
      }
      const endsAt = Date.now() + event.delayMs;
      render(event.delayMs, event);
      countdown = setInterval(() => {
        const remaining = endsAt - Date.now();
        if (remaining <= 0) {
          clearCountdown();
          return;
        }
        render(remaining, event);
      }, 1000);
      countdown.unref?.();
    },
    dispose: resume,
  };
}

class LoopAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoopAbortedError';
  }
}

export interface ReactLoopInkRenderer {
  addNotification?(message: string): void;
  startComputerUseStep?(id: string, tool: string, args: Record<string, unknown>): void;
  finishComputerUseStep?(id: string, success: boolean, output: string): void;
  setStatus(status: string): void;
  addToolCall(tool: AgentAction['type'], detail: string): void;
  addToolOutputBatch(
    items: Array<{ tool: AgentAction['type']; label: string; detail?: string; success: boolean }>,
    thought?: string,
  ): void;
  addToolOutput(
    tool: AgentAction['type'],
    success: boolean,
    output: string,
    thought?: string,
    expandedOutput?: string,
    options?: { interrupted?: boolean },
  ): void;
  addWorkspaceChanges?(changeSet: WorkspaceChangeSet): void;
  setThinking(thought: string | null): void;
  setElapsed(elapsed: string): void;
  setTokens(tokens: string): void;
  setContextTokens?(contextTokens: { used: number; total: number } | undefined): void;
  setWorking(isWorking: boolean): void;
  addAssistantMessage?(message: string, renderMarkdown?: boolean): void;
  setFinalResponse(response: string): void;
  setStreamingResponse?(response: string | null): void;
}

export interface AgentReactLoopHost {
  goalLanes?: Pick<import('../lanes/laneRuntime.js').LaneRuntime, 'pendingGoalLanes' | 'collectGoalReports'>;
  skillsRegistry?: SkillsRegistry;
  accountTier?: string;
  createCheckpointAdvisor?(): TurnAdvisor | undefined;
  captureAdvisorDiff?(): Promise<string>;
  peerCommunicationRuntime?: PeerCommunicationRuntime;
  peerRuntime?: AgentPeerRuntime;
  activeProvider?: ProviderName;
  autoReportManager: Pick<AutoReportManager, 'reportError'>;
  consecutiveCancellations: number;
  contextOrchestrator: Pick<
    ContextOrchestrator,
    'checkMidTurnCompaction' | 'handleOverflow' | 'prepareRequest' | 'setModel'
  > & Partial<Pick<ContextOrchestrator, 'setContextWindow'>>;
  contextPercentLeft: number;
  conversation: Pick<ConversationManager, 'addMessage' | 'addSystemNote' | 'history'>;
  /** Messages the user steered into this turn; drained before each model request. */
  steering?: Pick<SteeringQueue, 'drain'> & { readonly size?: number };
  /** Narrows advertised tool schemas to what the effective permissions can authorize. */
  permissionManager?: Pick<PermissionManager, 'filterAdvertisedTools' | 'setExtensionPolicies'>;
  /** Set once the per-turn git snapshot exceeded its budget on this repository. */
  workspaceChangeCaptureDisabled?: boolean;
  /** Run budget shared with in-process sub-agents; checked before every model request. */
  runBudget?: RunBudgetGate;
  inkRenderer: ReactLoopInkRenderer | null;
  lastAssistantResponseForNotification: string;
  llm: LLMProvider;
  memoryManager?: MemoryManager;
  projectManager: Pick<ProjectManager, 'recordFailure' | 'recordSuccess'>;
  responseCompletionHooks?: readonly ResponseCompletionHook[];
  runtime: AgentRuntime;
  searchQueries: string[];
  sessionManager: Pick<SessionManager, 'getCurrentSession'>;
  sessionStartedAt: number;
  sessionTokensUsed: number;
  taskStartedAt: number | null;
  toolManager: Pick<
    ToolManager,
    'execute' | 'listToolNames' | 'register' | 'registerMetaTools' | 'replaceRuntimeMetaTools' | 'toFunctionDefinitions' | 'unregister'
  > & Partial<Pick<ToolManager, 'getUnattendedDenials'>>;
  toolsRegistry?: ToolsRegistry;
  contextWindow: number;
  totalTokensUsed: number;
  currentTurnActualUsage: TurnUsage;
  currentTurnHadUnavailableUsage: boolean;
  sessionActualTokensUsed: number;
  sessionTokenUsageUnavailable: boolean;
  /** Cumulative input tokens this session (tokens going up). */
  sessionPromptTokens: number;
  /** Cumulative output tokens this session (tokens going down). */
  sessionCompletionTokens: number;
  /** Most recent request's prompt tokens (current context-window occupancy). */
  lastContextTokens: number;

  cleanupModelResponse(content: string): string;
  emitOutput(event: AgentOutputEvent): void;
  ensureSpinnerRunning(): void;
  forceRenderSpinner(): void;
  getMessagesWithImages(): Promise<MultimodalMessage[]>;
  registerToolImages?(images: readonly ToolImageInput[], signal?: AbortSignal): Promise<ToolImageRegistrationResult>;
  attachToolImages?(message: LLMMessage, imagePaths: readonly string[], signal: AbortSignal): Promise<{ attached: number; error?: string }>;
  attachRegisteredToolImages?(message: LLMMessage, imageRefs: readonly string[], signal: AbortSignal): Promise<{ attached: number; error?: string }>;
  getReactionParser(): { parseAssistantResponse(completion: LLMResponse): AssistantReactPayload };
  handleSmartContextCrop(call: ToolCallRequest): Promise<string>;
  hasIncompleteTodoActivity?(): boolean;
  isContextOverflowError(errorOrMessage: Error | string): boolean;
  isPromptCachingEnabled?(): boolean;
  /** Keeps Autohand AI cloud tool lists stable for the session; see PromptCacheToolSet. */
  promptCacheToolSet?: PromptCacheToolSet;
  saveUserMessage(content: string): Promise<void>;
  saveAssistantMessage(content: string, toolCalls?: ToolCallRequest[]): Promise<void>;
  saveToolMessage(name: AgentAction['type'], content: string, toolCallId?: string): Promise<void>;
  setComposerFinalResponse(response: string): void;
  setComposerIdle(): void;
  setSpinnerStatus(status: string): void;
  startStatusUpdates(): void;
  stopStatusUpdates(): void;
  updateContextUsage(messages: LLMMessage[], tools?: FunctionDefinition[]): void;
  writeDebugLine(message: string): void;
}

export interface AgentLoopStep {
  stepNumber: number;
  thought?: string;
  toolCalls: ToolCallRequest[];
  toolResults: ToolExecutionResult[];
}

export interface ReactLoopControl {
  simpleChat?: string;
  intent?: Intent;
  onStepFinish?: (step: AgentLoopStep) => boolean | Promise<boolean>;
}

export type ReactLoopResult =
  | { status: 'completed' }
  | { status: 'incomplete'; reason: 'iteration_limit' | 'pending_todos' | 'advisor_review' | 'goal_completion' | 'approval_required' }
  | { status: 'stopped'; stepNumber: number }
  | { status: 'aborted' };

function getSessionPromptCacheDirective(host: AgentReactLoopHost) {
  if (host.isPromptCachingEnabled?.() !== true) return undefined;
  const sessionId = host.sessionManager.getCurrentSession()?.metadata.sessionId;
  return deriveSessionPromptCacheDirective(sessionId);
}

/**
 * Seed cloud sessions with available tools so moving from reading to editing does
 * not invalidate the entire conversation cache. Bound the seed for large MCP
 * registries; current relevant tools still take precedence at the provider limit.
 */
function selectCacheStableTools(
  host: AgentReactLoopHost,
  allTools: FunctionDefinition[],
  relevant: FunctionDefinition[],
  toolSet: PromptCacheToolSet,
  messages: LLMMessage[],
): FunctionDefinition[] {
  if (!usesAutohandAICloud(host.runtime.config, host.activeProvider) || host.isPromptCachingEnabled?.() !== true) {
    return relevant;
  }
  const sessionId = host.sessionManager.getCurrentSession()?.metadata.sessionId;
  if (!sessionId) return relevant;
  const initialTools = limitToolSelection(
    allTools, relevant, messages, host.llm.getCapabilities?.().maxTools ?? 128,
  );
  return toolSet.select(sessionId, allTools, relevant, initialTools);
}

/**
 * Sums an optional per-request figure across a turn. A provider that says
 * nothing contributes nothing rather than a zero, because a zero here is a
 * measurement — "this request hit cache for nothing" — and would make every
 * silent provider look like a permanent cache miss.
 */
function addOptionalTokens(existing: number | undefined, incoming: number | undefined): number | undefined {
  return incoming === undefined ? existing : (existing ?? 0) + incoming;
}

export function addUsageToTurn(existing: TurnUsage, provider: ProviderName | undefined, usage: LLMUsage): TurnUsage {
  const previous = existing.kind === 'actual' ? existing : undefined;
  const cacheReadTokens = addOptionalTokens(previous?.cacheReadTokens, usage.cacheReadTokens);
  const cacheWriteTokens = addOptionalTokens(previous?.cacheWriteTokens, usage.cacheWriteTokens);

  return {
    kind: 'actual',
    provider,
    promptTokens: (previous?.promptTokens ?? 0) + usage.promptTokens,
    completionTokens: (previous?.completionTokens ?? 0) + usage.completionTokens,
    totalTokens: (previous?.totalTokens ?? 0) + usage.totalTokens,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}

export function formatComposerToolCallStatus(toolCount: number): string {
  return toolCount === 1 ? 'Calling tool...' : `Calling ${toolCount} tools...`;
}

export function shouldDisplayToolOutput(config: { ui?: { silentToolOutput?: boolean } }): boolean {
  return config.ui?.silentToolOutput !== true;
}

function getStringArg(args: ToolCallRequest['args'] | undefined, key: string): string | undefined {
  const value = args?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getStringArrayArg(args: ToolCallRequest['args'] | undefined, key: string): string[] {
  const value = args?.[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function truncateToolCallDetail(value: string, maxLength = 160): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
}

type ToolArgs = ToolCallRequest['args'];

function getNumberArg(args: ToolArgs | undefined, key: string): number | undefined {
  const value = args?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function joinDetailParts(parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.length > 0)).join(' · ');
}

/**
 * Per-tool argument summaries for the spinner status line. Without these, tools
 * whose arguments are neither a path, command, query, nor URL fall through to a
 * raw `JSON.stringify(args)` dump — which is how `sleep` used to render as
 * `sleep {"reason":"...","seconds":180}`.
 */
const TOOL_DETAIL_FORMATTERS: Record<string, (args: ToolArgs | undefined) => string> = {
  // A script is many lines of code; its one-line purpose is what belongs in the log.
  run_tool_script: (args) =>
    getStringArg(args, 'description')
    ?? getStringArg(args, 'script')?.split('\n').map((line) => line.trim()).find(Boolean)
    ?? '',
  sleep: (args) => {
    const seconds = getNumberArg(args, 'seconds');
    return joinDetailParts([seconds === undefined ? undefined : `${seconds}s`, getStringArg(args, 'reason')]);
  },
  task_list: (args) => joinDetailParts([getStringArg(args, 'status'), getStringArg(args, 'owner')]),
  task_get: (args) => getStringArg(args, 'task_id') ?? '',
  task_stop: (args) => getStringArg(args, 'task_id') ?? '',
  task_output: (args) => getStringArg(args, 'task_id') ?? '',
  task_update: (args) => {
    const id = getStringArg(args, 'task_id');
    const status = getStringArg(args, 'status');
    if (!id) return status ?? '';
    return status ? `${id} → ${status}` : id;
  },
  create_task: (args) => getStringArg(args, 'subject') ?? '',
  add_teammate: (args) => getStringArg(args, 'name') ?? '',
  todo_write: (args) => {
    const tasks = args?.tasks;
    if (!Array.isArray(tasks)) return '';
    return `${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
  },
};

/** Scalar-only summary. Nested objects and arrays must never reach the status line. */
function formatScalarArgs(args: NonNullable<ToolArgs>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.join(', ');
}

export function formatToolCallLogDetail(call: ToolCallRequest): string {
  const args = call.args;

  const humanize = TOOL_DETAIL_FORMATTERS[call.tool];
  if (humanize) {
    return truncateToolCallDetail(humanize(args));
  }

  const path = getStringArg(args, 'path') ?? getStringArg(args, 'file') ?? getStringArg(args, 'cwd');
  if (path) {
    return truncateToolCallDetail(path);
  }

  const command = args?.command ?? args?.cmd;
  if (typeof command === 'string' && command) {
    const commandArgs = getStringArrayArg(args, 'args');
    return truncateToolCallDetail(describeShellCommand(command, commandArgs));
  }

  const query = getStringArg(args, 'query') ?? getStringArg(args, 'pattern') ?? getStringArg(args, 'search_query');
  if (query) {
    return truncateToolCallDetail(query);
  }

  const url = getStringArg(args, 'url') ?? getStringArg(args, 'uri');
  if (url) {
    return truncateToolCallDetail(url);
  }

  if (!args || Object.keys(args).length === 0) {
    return '';
  }

  return truncateToolCallDetail(formatScalarArgs(args));
}

export interface ToolCallLogLine {
  tool: AgentAction['type'];
  detail: string;
}

const MAX_GROUPED_LOG_DETAILS = 2;
/** Only the most recent searches are ever summarised back to the model; older ones are dropped. */
export const MAX_TRACKED_SEARCH_QUERIES = 20;

/**
 * Collapse runs of parallel calls to the same tool into a single log line so
 * the Ink history shows one "⠋ read_file a.ts, b.ts (+N more)" entry instead
 * of one entry per file.
 */
export function collapseToolCallLogLines(calls: ToolCallRequest[]): ToolCallLogLine[] {
  const lines: ToolCallLogLine[] = [];
  let index = 0;
  while (index < calls.length) {
    const tool = calls[index]!.tool;
    const details: string[] = [];
    let count = 0;
    while (index < calls.length && calls[index]!.tool === tool) {
      const detail = formatToolCallLogDetail(calls[index]!);
      if (detail) {
        details.push(detail);
      }
      count += 1;
      index += 1;
    }
    if (count === 1) {
      lines.push({ tool, detail: details[0] ?? '' });
      continue;
    }
    const shown = details.slice(0, MAX_GROUPED_LOG_DETAILS);
    const hidden = details.length - shown.length;
    const joined = shown.join(', ');
    lines.push({
      tool,
      detail: truncateToolCallDetail(hidden > 0 ? `${joined} (+${hidden} more)` : joined),
    });
  }
  return lines;
}

function isFileDiffPreview(result: ToolExecutionResult): boolean {
  if (!result.success || !result.output) return false;
  if (result.tool === 'git_diff' || result.tool === 'git_diff_range') return false;
  return /^\s*Added .+, removed .+/m.test(stripAnsiCodes(result.output));
}

function normalizeWorkspaceChangePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

const INTERNAL_TASK_STATE_PATH = '.autohand/agents/tasks/todos.json';

export function excludeInternalTaskStateChanges(changeSet: WorkspaceChangeSet): WorkspaceChangeSet {
  const files = changeSet.files.filter(
    (file) => normalizeWorkspaceChangePath(file.path) !== INTERNAL_TASK_STATE_PATH,
  );
  return files.length === changeSet.files.length ? changeSet : { ...changeSet, files };
}

function getToolCallFilePath(call: ToolCallRequest | undefined): string | null {
  const pathValue = getStringArg(call?.args, 'path') ?? getStringArg(call?.args, 'file_path');
  if (pathValue) return normalizeWorkspaceChangePath(pathValue);
  if (call?.tool === 'add_dependency' || call?.tool === 'remove_dependency') return 'package.json';
  return null;
}

export { isDeferredFinalResponse };

function wasInterrupted(result: ToolExecutionResult): boolean {
  return !result.success && result.kind === 'aborted';
}

function recordCompletionUsage(host: AgentReactLoopHost, usage: LLMUsage | undefined): void {
  // Track token usage from response and immediately update UI
  host.runBudget?.recordUsage(usage);
  if (usage) {
    host.currentTurnActualUsage = addUsageToTurn(
      host.currentTurnActualUsage,
      host.activeProvider,
      usage,
    );
    host.totalTokensUsed += usage.totalTokens;
    // Track input/output split and current context occupancy for the
    // real-time token_usage_status display.
    host.sessionPromptTokens += usage.promptTokens;
    host.sessionCompletionTokens += usage.completionTokens;
    host.lastContextTokens = usage.promptTokens;
    host.inkRenderer?.setContextTokens?.(
      host.contextWindow > 0
        ? { used: usage.promptTokens, total: host.contextWindow }
        : undefined
    );
    // Immediately render updated token count
    host.forceRenderSpinner();
  } else {
    host.currentTurnHadUnavailableUsage = true;
    host.currentTurnActualUsage = {
      kind: 'unavailable',
      provider: host.activeProvider,
      reason: 'not_reported',
    };
  }
}

function deliverFinalResponse(
  host: AgentReactLoopHost,
  response: string,
  thought?: string,
  streamedOutput?: StreamedOutputRelay,
): void {
  const showThinking = host.runtime.config.ui?.showThinking === true;
  host.stopStatusUpdates();
  host.lastAssistantResponseForNotification = response;

  if (thought) {
    host.emitOutput({
      type: 'thinking',
      thought,
      ...(streamedOutput?.hasStreamedThought(thought) ? { streamed: true } : {}),
    });
  }
  host.emitOutput({
    type: 'message',
    content: response,
    ...(streamedOutput?.hasStreamedContent(response) ? { streamed: true } : {}),
  });

  if (host.inkRenderer) {
    if (showThinking && thought) {
      host.inkRenderer.setThinking(thought);
    }
    host.inkRenderer.setElapsed(formatElapsedTime(host.taskStartedAt ?? host.sessionStartedAt));
    host.inkRenderer.setTokens(
      buildHostTokenUsageStatus(host, host.currentTurnActualUsage?.kind !== 'actual')
        ?? formatTurnUsage(host.currentTurnActualUsage)
    );
    host.inkRenderer.setWorking(false);
    host.inkRenderer.setFinalResponse(response);
  } else {
    host.runtime.spinner?.stop();
    if (!host.runtime.commandOutputCaptured) {
      if (showThinking && thought) {
        console.log(chalk.gray(`Thinking: ${thought}`));
        console.log();
      }
      console.log(response);
    }
  }
}

async function resolveTurnModel(host: AgentReactLoopHost, signal: AbortSignal): Promise<string> {
  let model = host.runtime.options.model ?? getProviderConfig(host.runtime.config, host.activeProvider)?.model ?? 'unconfigured';
  let contextProvider = host.llm;
  if (!host.runtime.options.bare && host.runtime.options.daemon !== false && contextProvider.getContextWindow) {
    const contextSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    while (!contextSignal.aborted && contextProvider.getContextWindow) {
      const providerName = host.activeProvider;
      const reported = await resolveRuntimeContextWindow(
        async signal => contextProvider.getContextWindow?.(signal),
        contextSignal,
      );
      if (signal.aborted) break;
      const settings = getProviderConfig(host.runtime.config, host.activeProvider);
      const currentModel = host.runtime.options.model ?? settings?.model ?? 'unconfigured';
      if (host.llm !== contextProvider || host.activeProvider !== providerName || currentModel !== model) {
        contextProvider = host.llm;
        model = currentModel;
        continue;
      }
      if (reported) host.contextWindow = Math.min(reported, getContextWindow(model, settings?.contextWindow ?? reported));
      break;
    }
  }
  return model;
}

function responseTokenLimit(contextWindow: number): number {
  return contextWindow > 0 ? Math.min(16000, Math.max(1, Math.floor(contextWindow * 0.25))) : 16000;
}

async function answerSimpleChat(host: AgentReactLoopHost, instruction: string, signal: AbortSignal): Promise<ReactLoopResult> {
  const messages = simpleChatMessages(instruction);
  const retryWait = createRetryWaitStatus(host);
  host.startStatusUpdates();
  try {
    await resolveTurnModel(host, signal);
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
      host.runBudget?.assertRequestAllowed();
      host.runBudget?.recordRequest();
      // Buffer the short reply so private reasoning and unsolicited tool calls never reach the terminal.
      const completion = await host.llm.complete({
        messages,
        signal,
        model: host.runtime.options.model,
        temperature: host.runtime.options.temperature ?? 0.7,
        maxTokens: responseTokenLimit(host.contextWindow),
        thinkingLevel: 'none',
        sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
        promptCache: getSessionPromptCacheDirective(host),
        onRetry: retryWait.handle,
      });
      recordCompletionUsage(host, completion.usage);
      if (signal.aborted) break;
      const payload = host.getReactionParser().parseAssistantResponse(completion);
      if (payload.toolCalls?.length || completion.toolCalls?.length) continue;
      const reply = cleanSimpleChatReply(host.cleanupModelResponse(payload.finalResponse ?? payload.response ?? completion.content));
      if (!reply.trim()) continue;
      host.conversation.addMessage({ role: 'assistant', content: reply });
      await host.saveAssistantMessage(reply, undefined);
      host.updateContextUsage(host.conversation.history());
      deliverFinalResponse(host, reply);
      return { status: 'completed' };
    }
    if (signal.aborted) return { status: 'aborted' };
    throw new Error('The model did not provide a conversational reply.');
  } finally {
    retryWait.dispose();
    host.stopStatusUpdates();
  }
}

export async function runAgentReactLoop(
  host: AgentReactLoopHost,
  abortController: AbortController,
  control: ReactLoopControl = {},
): Promise<ReactLoopResult> {
    host.consecutiveCancellations = 0;
    if (control.simpleChat && !host.steering?.size) {
      const result = await answerSimpleChat(host, control.simpleChat, abortController.signal);
      if (result.status === 'aborted' || !host.steering?.size) return result;
    }

    const debugMode = host.runtime.config.agent?.debug === true || isAutohandDebugEnabled();
    if (debugMode) host.writeDebugLine('[AGENT DEBUG] runReactLoop started');

    // Check if we're executing an accepted plan - bypass iteration limit
    const planModeManager = getPlanModeManager();
    const isExecutingPlan = planModeManager.isEnabled() && planModeManager.getPhase() === 'executing';

    // For plan execution, use effectively unlimited iterations (user accepted the plan)
    // Otherwise use configurable limit (default 100)
    const maxIterations = isExecutingPlan
      ? 1000
      : (host.runtime.config.agent?.maxIterations ?? 100);

    // Gate plan and exit_plan_mode tools: only register when plan mode is
    // enabled and we are in the planning phase. This ensures the LLM literally
    // cannot call these tools unless the user entered plan mode, preventing
    // unsolicited plan generation.
    if (planModeManager.isPlanning()) {
      if (!host.toolManager.listToolNames().includes('plan')) {
        host.toolManager.register(PLAN_TOOL_DEFINITION);
      }
      if (!host.toolManager.listToolNames().includes('exit_plan_mode')) {
        host.toolManager.register(EXIT_PLAN_MODE_TOOL_DEFINITION);
      }
    } else {
      host.toolManager.unregister('plan');
      host.toolManager.unregister('exit_plan_mode');
    }

    const refreshRuntimeTools = async () => {
      await ensureSearchConfiguration(abortController.signal);
      await syncDynamicRuntimeExtensions(host, host.runtime);
      let definitions = host.toolManager.toFunctionDefinitions();

      // Direct URL and repository tools do not depend on a search provider.
      // Hide only web_search when its configured provider cannot run.
      if (!isSearchConfigured()) {
        definitions = definitions.filter((tool) => tool.name !== 'web_search');
      }

      // Tools the permission settings exclude outright are not advertised at
      // all; this also covers MCP and delegated tools registered at runtime.
      if (host.permissionManager) {
        definitions = host.permissionManager.filterAdvertisedTools(definitions);
      }

      return definitions;
    };

    const supportsNativeToolCalling = host.llm.getCapabilities?.().nativeToolCalling === true;
    const promptCacheToolSet = host.promptCacheToolSet ?? new PromptCacheToolSet();

    // Get all function definitions for tool awareness and native tool calling.
    // Providers without native support keep using Autohand's text protocol and
    // must not receive OpenAI-style tool schemas in the API request.
    let allTools = await refreshRuntimeTools();

    if (debugMode) host.writeDebugLine(`[AGENT DEBUG] Loaded ${allTools.length} tools, maxIterations=${maxIterations}`);

    // Start status updates for the main loop
    host.startStatusUpdates();

    const showThinking = host.runtime.config.ui?.showThinking === true;
    const displayToolOutput = shouldDisplayToolOutput(host.runtime.config);
    // Once capture blows its budget on this repository, later turns skip it
    // instead of paying the same wait again before every tool call.
    const workspaceChangeCapture = host.inkRenderer && displayToolOutput && !host.workspaceChangeCaptureDisabled
      ? await WorkspaceChangeCapture.create(host.runtime.workspaceRoot).catch((error: unknown) => {
          if (error instanceof WorkspaceChangeCaptureBudgetError) host.workspaceChangeCaptureDisabled = true;
          if (debugMode) host.writeDebugLine(`[DEBUG] Workspace change capture unavailable: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        })
      : null;
    // What the workspace looked like before this turn's first tool ran, so a completion review
    // can tell uncommitted work that was already there from work this turn did.
    let turnChangeCapture: WorkspaceChangeCapture | null = null;
    let turnBaseline: WorkspaceChangeCheckpoint | undefined;
    const recordTurnBaseline = async (): Promise<void> => {
      if (host.workspaceChangeCaptureDisabled) return;
      try {
        turnChangeCapture = workspaceChangeCapture ?? await WorkspaceChangeCapture.create(host.runtime.workspaceRoot);
        turnBaseline = await turnChangeCapture.begin();
      } catch (error) {
        abortController.signal.throwIfAborted();
        if (debugMode) host.writeDebugLine(`[DEBUG] Turn baseline unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    try {
    const advisor = !areProviderBackgroundCallsEnabled(host.runtime.config, host.activeProvider) ? undefined
      : host.createCheckpointAdvisor ? host.createCheckpointAdvisor()
      : canUseMoaAdvisor({ ...host.runtime.config, provider: host.activeProvider ?? host.runtime.config.provider }, host.accountTier, host.runtime.options.model ?? host.runtime.config.autohandai?.model)
        ? new CheckpointAdvisor({
            provider: createTeamMemberProvider(host.runtime.config, { provider: 'autohandai', model: 'moa', reasoningEffort: 'high', source: 'agent-nature' }),
            budget: host.runBudget,
            recordUsage: usage => {
              if (usage) {
                host.currentTurnActualUsage = addUsageToTurn(host.currentTurnActualUsage, host.activeProvider, usage);
                host.totalTokensUsed += usage.totalTokens;
                host.sessionPromptTokens += usage.promptTokens;
                host.sessionCompletionTokens += usage.completionTokens;
              } else {
                host.currentTurnHadUnavailableUsage = true;
                host.currentTurnActualUsage = { kind: 'unavailable', provider: host.activeProvider, reason: 'not_reported' };
              }
            },
          }) : undefined;
    const orchestrationEnabled = isAutohandOrchestrationEnabled(host.runtime.config, host.activeProvider);
    const orchestrationKey = '[Autohand AI orchestration]';
    const orchestrationHistory = host.conversation.history();
    const previousOrchestrationNote = [...orchestrationHistory].reverse().find(message => message.role === 'system' && message.content?.startsWith(orchestrationKey));
    if (usesAutohandAICloud(host.runtime.config, host.activeProvider ?? host.runtime.config.provider)
      || orchestrationHistory.some(message => message.role === 'system'
        && (message.content?.includes(orchestrationKey) || message.content?.includes(ORCHESTRATION_INSTRUCTIONS)))) {
      const instruction = orchestrationEnabled
        ? `${ORCHESTRATION_INSTRUCTIONS}${advisor ? '' : ' Moa reviews are unavailable for the current account/model; verify the work yourself.'}`
        : 'Autohand AI orchestration is disabled for the current provider or setting. This supersedes earlier orchestration instructions. Use ordinary delegation with the selected worker models and tools; no Moa checkpoint review will run.';
      const note = `${orchestrationKey} ${instruction}`;
      if (previousOrchestrationNote?.content !== note) host.conversation.addSystemNote(note);
    }
    let hadToolWork = false;
    let pendingGoalCompletion: { goalId?: string; commit: () => Promise<GoalMutationResult> } | undefined;
    let advisorRejections = 0;
    let revisingAnswerOnly = false;
    let rejectedRevisionCalls = 0;
    const consultAdvisor = async (checkpoint: AdvisorCheckpoint, evidence: string): Promise<AdvisorReview> => {
      host.setSpinnerStatus(`Moa reviewing ${checkpoint.replaceAll('_', ' ')}... (esc to interrupt)`);
      let context = evidence;
      if (checkpoint === 'commit' || checkpoint === 'completion') {
        let unavailableDiffReason: string | undefined;
        if (checkpoint === 'completion' && (host.workspaceChangeCaptureDisabled || workspaceChangeCapture?.hasExceededBudget())) {
          host.workspaceChangeCaptureDisabled = true;
          unavailableDiffReason = 'Workspace change capture exceeded its time budget earlier in this session';
        } else {
          try {
            if (host.captureAdvisorDiff) context += `\n${await host.captureAdvisorDiff()}`;
            else {
              const changes = checkpoint === 'commit'
                ? await WorkspaceChangeCapture.pending(host.runtime.workspaceRoot)
                : turnChangeCapture && turnBaseline ? await turnChangeCapture.changesSince(turnBaseline) : null;
              if (changes?.omittedFiles || changes?.files.some(file => file.patch.includes('[diff truncated]'))) {
                return { verdict: 'unavailable', feedback: 'The workspace diff exceeds the review limit. Review a smaller change before completing.' };
              }
              if (!changes) unavailableDiffReason = checkpoint === 'commit' ? 'This workspace is not a Git repository' : 'No reliable turn baseline';
              else if (checkpoint === 'commit') context += `\nWorkspace diff against HEAD (includes staged and untracked files): ${JSON.stringify(changes)}`;
              else if (changes.files.length) context += `\nWorkspace changes since this turn began: ${JSON.stringify(changes)}`;
              else context += '\nNo workspace changes since this turn began. Pre-existing work is outside this turn unless explicitly requested.';
            }
          } catch (error) {
            abortController.signal.throwIfAborted();
            if (checkpoint !== 'completion' || !(error instanceof WorkspaceChangeCaptureBudgetError)) {
              return { verdict: 'unavailable', feedback: `Cannot capture the workspace diff: ${error instanceof Error ? error.message : String(error)}` };
            }
            host.workspaceChangeCaptureDisabled = true;
            unavailableDiffReason = error.message;
          }
        }
        if (unavailableDiffReason) {
          context += `\nWorkspace diff unavailable: ${unavailableDiffReason}. Review the available session evidence and disclose this limitation. Do not assume the workspace has no changes.`;
        }
      }
      abortController.signal.throwIfAborted();
      const reviewContext = { history: host.conversation.history(), context, signal: abortController.signal };
      let review = await advisor!.review(checkpoint, reviewContext);
      if (review.verdict === 'unavailable') {
        abortController.signal.throwIfAborted();
        host.setSpinnerStatus('Moa review unavailable; retrying review... (esc to interrupt)');
        review = await advisor!.review(checkpoint, reviewContext);
      }
      const scope = checkpoint === 'completion' && review.verdict === 'changes_requested'
        ? ' Feedback cannot expand the user request or authorize new work.' : '';
      host.conversation.addSystemNote(`[Moa ${checkpoint} review: ${review.verdict}] ${review.feedback}${scope}`);
      return review;
    };
    const executeNestedToolCalls: NonNullable<ToolExecutionContext['executeNestedToolCalls']> = async (calls, execute) => {
      const refused = (feedback: string): ToolExecutionResult[] => calls.map(call => ({
        tool: call.tool, success: false, kind: 'authorization', error: `Checkpoint review: ${feedback}`,
      }));
      const checkpoint = checkpointForCalls(calls);
      if (advisor && checkpoint) {
        const review = await consultAdvisor(checkpoint, JSON.stringify(calls));
        if (review.verdict !== 'approved') {
          advisorRejections += 1;
          return refused(review.feedback);
        }
      }
      const results = await execute();
      for (const [index, result] of results.entries()) {
        const call = calls[index];
        if (advisor && call && advisor.observeFailure(call, result)) {
          const review = await consultAdvisor('repeated_failure', JSON.stringify({ call, result }));
          if (review.verdict !== 'approved') {
            advisorRejections += 1;
            return refused(review.feedback);
          }
        }
      }
      return results;
    };
    const perToolFailureLimit = 2; // Max consecutive failures for same tool (regardless of args)
    const loopGuard = new ToolLoopGuard();
    const toolConsecutiveFailures = new Map<string, number>();
    const reflectionGuard = new ToolReflectionGuard();
    let expectedOutboundToolResultIds: string[] = [];
    let invalidDeferredActionCount = 0;
    let consecutiveEmptyResponseCount = 0;
    const truncationRecovery = new TruncationRecoveryTracker();
    let consecutiveSuccessfulToolBatches = 0;
    let completionReminderSent = false;
    let pendingToolFreeRecovery = false;
    let toolFreeRecoveryCount = 0;
    let invalidLoopGuardFinalCount = 0;
    let pendingTodoReminderSent = false;
    // The relay of the most recent model request; the final events it already
    // streamed to output listeners are flagged so protocol hosts do not repeat them.
    let streamedOutput: StreamedOutputRelay | undefined;

    let visibleDraft: string | undefined;
    const renderProvisionalResponse = async (response: string, reason: string): Promise<void> => {
      const notice = `Turn update: ${reason}`;
      const content = visibleDraft === response ? notice : `Draft — completion is not confirmed\n\n${response}\n\n${notice}`;
      visibleDraft = response;
      host.emitOutput({ type: 'message', content });
      if (host.inkRenderer) {
        host.inkRenderer.setStreamingResponse?.(null);
        host.inkRenderer.addAssistantMessage?.(content);
      } else if (!host.runtime.commandOutputCaptured) {
        console.log(content);
      }
      await host.saveAssistantMessage(notice, undefined);
    };

    const renderFinalResponse = (
      response: string,
      options: { thought?: string } = {},
    ): void => {
      consecutiveEmptyResponseCount = 0;
      deliverFinalResponse(host, response, options.thought, streamedOutput);
    };

    const recordRejectedNativeToolCalls = async (
      calls: ToolCallRequest[],
      content: string,
    ): Promise<void> => {
      if (!supportsNativeToolCalling) return;

      for (const call of calls) {
        if (!call.id) continue;
        host.conversation.addMessage({
          role: 'tool',
          name: call.tool,
          content,
          tool_call_id: call.id,
        });
        await host.saveToolMessage(call.tool, content, call.id);
      }
    };

    // Steered messages join the conversation only between iterations, once
    // every tool result of the previous assistant turn is in place; a user
    // message between a tool call and its result is a shape providers reject.
    const drainSteering = async (): Promise<boolean> => {
      const steered = host.steering?.drain() ?? [];
      for (const content of steered) {
        await host.saveUserMessage(content);
        host.conversation.addMessage({ role: 'user', content });
        host.inkRenderer?.setStatus?.('Applying your steering message...');
      }
      return steered.length > 0;
    };

    const stopForUnattendedApproval = (): ReactLoopResult | undefined => {
      const denied = host.toolManager.getUnattendedDenials?.() ?? [];
      if (denied.length === 0) return undefined;
      const summary = summarizeUnattendedApprovals(denied);
      host.conversation.addSystemNote(`${summary} Stop this turn without retrying tools.`);
      renderFinalResponse(summary);
      return { status: 'incomplete', reason: 'approval_required' };
    };
    const preparationFailure = stopForUnattendedApproval();
    if (preparationFailure) return preparationFailure;

    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
      // Check for abort at the start of each iteration
      if (abortController.signal.aborted) {
        if (debugMode) host.writeDebugLine('[AGENT DEBUG] Abort detected at loop start, breaking');
        break;
      }
      await drainSteering();

      // Filter tools by relevance to reduce token overhead
      await host.peerCommunicationRuntime?.safeBoundary();
      if (abortController.signal.aborted) break;
      const messages = host.conversation.history();
      const programmaticTools = selectCodeModeTools(allTools, host.llm.getCapabilities?.().maxTools);
      const relevantTools = programmaticTools ?? filterToolsByRelevance(allTools, messages, {
        cache: host.runtime.config.agent?.toolSelectionCache !== false,
        // The browser side panel is browser-first by definition, so browser_*
        // tools stay available even before the user mentions a page.
        baselineCategories: host.runtime.options.clientContext === 'browser' ? ['browser'] : [],
      });
      let tools = programmaticTools ?? limitToolSelection(
        selectCacheStableTools(host, allTools, relevantTools, promptCacheToolSet, messages),
        relevantTools, messages, host.llm.getCapabilities?.().maxTools,
      );

      // Filter tools for plan mode (read-only tools only during planning phase)
      const planModeManager = getPlanModeManager();
      if (planModeManager.isPlanning()) {
        tools = tools.filter(tool => planModeManager.allowsTool(tool.name));
        if (debugMode) {
          host.writeDebugLine(`[AGENT DEBUG] Plan mode active: filtered to ${tools.length} read-only tools`);
        }
      }

      // Set whenever the loop deliberately removes tools for a recovery turn:
      // the assistant physically cannot emit a tool call, so announcing a next
      // step is narration rather than a deferred action worth rejecting.
      let toolsWithheldForRecovery = pendingToolFreeRecovery;
      pendingToolFreeRecovery = false;
      const toolsWithheldByLoopGuard = loopGuard.isForcingFinalResponse();
      if (toolsWithheldByLoopGuard || toolsWithheldForRecovery || revisingAnswerOnly) {
        tools = [];
      }

      // Use ContextOrchestrator for smart auto-compaction
      const model = await resolveTurnModel(host, abortController.signal);
      if (abortController.signal.aborted) break;
      host.contextOrchestrator.setModel(model);
      host.contextOrchestrator.setContextWindow?.(host.contextWindow);

      const prepared = await host.contextOrchestrator.prepareRequest(
        tools,
        iteration,
        host.runtime.spinner,
      );

      if (prepared.wasCropped) {
        console.log(chalk.cyan(`ℹ Auto-compacted ${prepared.croppedCount} messages`));
        if (prepared.summary) {
          console.log(chalk.gray(`   Summary preserved in context`));
        }
      }

      host.updateContextUsage(prepared.messages, tools);

      // Keep spinner active without switching to a non-boxed status renderer.
      host.ensureSpinnerRunning();
      if (!host.inkRenderer) {
        host.forceRenderSpinner();
      }
      // Get messages with images included for multimodal support
      let messagesWithImages = await host.getMessagesWithImages();

      if (supportsNativeToolCalling && expectedOutboundToolResultIds.length > 0) {
        const integrity = inspectExpectedNativeToolResults(
          messagesWithImages,
          expectedOutboundToolResultIds,
        );
        if (!integrity.ok) {
          tools = [];
          toolsWithheldForRecovery = true;
          const integrityNote =
            '[Tool Result Integrity] One or more prior tool results were not available in the outbound provider payload. ' +
            'Tools have been disabled for this recovery response. Do not retry the calls; explain the integrity failure ' +
            'or answer from results that remain visible.';
          host.conversation.addSystemNote(integrityNote);

          const missingByAssistantId = new Map(
            integrity.missingResults.map((result) => [result.id, result]),
          );
          messagesWithImages = messagesWithImages.flatMap((message): MultimodalMessage[] => {
            if (message.role !== 'assistant' || !message.tool_calls?.length) {
              return [message];
            }
            const syntheticResults = message.tool_calls.flatMap((call): LLMMessage[] => {
              const missing = missingByAssistantId.get(call.id);
              if (!missing) return [];
              return [{
                role: 'tool',
                name: missing.tool,
                content: 'Tool result not available in the outbound payload; the call will not be retried automatically.',
                tool_call_id: missing.id,
              }];
            });
            return [message, ...syntheticResults];
          });
          messagesWithImages.push({ role: 'system', content: integrityNote });
          expectedOutboundToolResultIds = [];

          host.autoReportManager.reportError(
            new Error('Outbound native tool history failed integrity validation'),
            {
              errorType: 'tool_result_integrity',
              model: host.runtime.options.model,
              provider: host.activeProvider,
              conversationLength: host.conversation.history().length,
              context: {
                missingAssistantCallIds: integrity.missingAssistantCallIds,
                missingToolResultIds: integrity.missingResults.map((result) => result.id),
              },
            },
          ).catch(() => {});
        }
      }

      if (debugMode) host.writeDebugLine(`[AGENT DEBUG] Calling LLM with ${messagesWithImages.length} messages, ${tools.length} tools`);

      let completion;
      try {
        // ACP and CLI can override thinking level at runtime; fall back to env and then normal.
        const runtimeThinking = host.runtime.options.thinking;
        const thinkingLevel = (
          typeof runtimeThinking === 'string' && ['none', 'normal', 'extended'].includes(runtimeThinking)
            ? runtimeThinking
            : process.env.AUTOHAND_THINKING_LEVEL
        ) as 'none' | 'normal' | 'extended' | undefined ?? 'normal';

        const requestTools = supportsNativeToolCalling && tools.length > 0 ? tools : undefined;
        let requestMessages = normalizePromptRoles(messagesWithImages);
        const maxTokens = responseTokenLimit(host.contextWindow);
        const baseUsage = calculateContextUsage(
          requestMessages.map(message => ({ ...message, content: toTextOnlyContent(message.content) })),
          requestTools ?? [], model, maxTokens, host.contextWindow,
        );
        const skillRequest = await prepareSkillRequest({
          config: host.runtime.config, skillsRegistry: host.skillsRegistry, sessionManager: host.sessionManager,
          emitOutput: event => host.emitOutput(event), notify: message => host.inkRenderer?.addNotification?.(message),
          getPolicyEpoch: host.runtime.skillPolicyEpoch,
          assertTaskPins: references => host.runtime.goalContinuity?.assertTaskPins?.(references) ?? Promise.resolve(),
        }, requestMessages, Math.min(host.runtime.config.skills?.maxInstructionTokens ?? 16_000, Math.max(0, baseUsage.remainingTokens - 256)), abortController.signal);
        requestMessages = skillRequest.messages;
        const requestUsage = calculateContextUsage(
          requestMessages.map((message) => ({ ...message, content: toTextOnlyContent(message.content) })),
          requestTools ?? [], model, maxTokens, host.contextWindow,
        );
        if (requestUsage.isExceeded) {
          throw new ApiError(
            `The prepared request exceeds the configured context limit (${requestUsage.contextWindow} tokens) after compaction. Reduce the input or start a new session.`,
            'context_overflow', 0, false,
          );
        }

        host.runBudget?.assertRequestAllowed();
        host.runBudget?.recordRequest();
        const retryWait = createRetryWaitStatus(host);
        // Streamed cloud completions: the first tokens reach the terminal while
        // the answer is still being generated, and the client no longer has to
        // wait for the whole completion inside one timeout budget.
        const supportsStreaming = host.llm.getCapabilities?.().streaming === true;
        const deferReviewedOutput = Boolean(advisor && hadToolWork);
        const preview = supportsStreaming && !deferReviewedOutput && host.inkRenderer?.setStreamingResponse
          ? new StreamingResponsePreview((text) => host.inkRenderer?.setStreamingResponse?.(text))
          : undefined;
        // Output listeners (ACP, RPC, command output) receive the same deltas
        // as the terminal preview, so protocol hosts show the reply as it arrives.
        streamedOutput = supportsStreaming && !deferReviewedOutput ? new StreamedOutputRelay((event) => host.emitOutput(event)) : undefined;
        const relay = streamedOutput;
        const onRetry = relay
          ? (event: LLMRetryEvent) => { retryWait.handle(event); relay.onRetry(event); }
          : retryWait.handle;
        let skillAcknowledgment: Promise<void> | undefined;
        const acknowledgeSkills = (): void => {
          skillAcknowledgment ??= skillRequest.acknowledge().catch((error: unknown) => {
            if (debugMode) host.writeDebugLine(`[SKILLS] Request receipt unavailable: ${error instanceof Error ? error.message : String(error)}`);
          });
        };
        try {
          completion = await host.llm.complete({
            messages: requestMessages,
            temperature: host.runtime.options.temperature ?? 0.2,
            model: host.runtime.options.model,
            signal: abortController.signal,
            tools: requestTools,
            toolChoice: requestTools ? 'auto' : undefined,
            maxTokens,
            thinkingLevel,
            promptCache: getSessionPromptCacheDirective(host),
            sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
            onRetry,
            ...(supportsStreaming ? { stream: true, onDelta: combineDeltaHandlers(preview?.onDelta, relay?.onDelta, delta => { if (delta.text) acknowledgeSkills(); }) } : {}),
          });
          acknowledgeSkills();
          await skillAcknowledgment;
          if (!abortController.signal.aborted) preview?.settle();
        } finally {
          retryWait.dispose();
          preview?.dispose();
        }
        if (abortController.signal.aborted) {
          host.stopStatusUpdates();
          host.runtime.spinner?.stop();
          return { status: 'aborted' };
        }
        if (debugMode) host.writeDebugLine(`[AGENT DEBUG] LLM returned: content length=${completion.content?.length ?? 0}, toolCalls=${completion.toolCalls?.length ?? 0}`);
      } catch (llmError) {
        const errMsg = llmError instanceof Error ? llmError.message : String(llmError);
        const errStack = llmError instanceof Error ? llmError.stack : '';
        if (debugMode) host.writeDebugLine(`[AGENT DEBUG] LLM ERROR: ${errMsg}`);
        if (debugMode) host.writeDebugLine(`[AGENT DEBUG] LLM STACK: ${errStack}`);

        // Detect context overflow (400 from API) and auto-compact before retrying
        if (host.isContextOverflowError(llmError instanceof Error ? llmError : errMsg)) {
          // Auto-report context overflow (fire-and-forget)
          host.autoReportManager.reportError(
            llmError instanceof Error ? llmError : new Error(errMsg),
            {
              errorType: 'context_overflow',
              model: host.runtime.options.model,
              provider: host.activeProvider,
              conversationLength: host.conversation.history().length,
              contextUsagePercent: Math.round((1 - host.contextPercentLeft / 100) * 100),
            }
          ).catch(() => {});

          host.runtime.spinner?.stop();
          console.log(chalk.yellow('\n⚠ Context too long for model, auto-compacting...'));

          // Delegate to ContextOrchestrator for aggressive overflow recovery
          const overflowResult = await host.contextOrchestrator.handleOverflow(tools);
          if (overflowResult.croppedCount > 0) {
            console.log(chalk.gray(`   Compacted ${overflowResult.croppedCount} messages, retrying...`));
            continue; // Retry the current iteration with compacted context
          }
        }

        throw llmError;
      }

      recordCompletionUsage(host, completion.usage);

      const payload = host.getReactionParser().parseAssistantResponse(completion);
      if (revisingAnswerOnly && (payload.toolCalls?.length || completion.toolCalls?.length)) {
        if (++rejectedRevisionCalls >= 2) {
          renderFinalResponse('The review requested an answer revision, but the model kept proposing extra actions. No additional tools ran.');
          return { status: 'incomplete', reason: 'advisor_review' };
        }
        host.conversation.addSystemNote('Revise only the answer using the available evidence. Do not call tools.');
        continue;
      }
      if (debugMode) host.writeDebugLine(`[AGENT DEBUG] Parsed payload: finalResponse=${!!payload.finalResponse}, thought=${!!payload.thought}, toolCalls=${payload.toolCalls?.length ?? 0}`);
      const turnOutcome = evaluateAssistantTurn({
        completion,
        payload,
        cleanupModelResponse: host.cleanupModelResponse,
        responseCompletionHooks: host.responseCompletionHooks,
      });

      const goalLanes = host.goalLanes;
      const draft = turnOutcome.type === 'finish' ? turnOutcome.response
        : turnOutcome.type === 'repair' ? turnOutcome.rejectedResponse : undefined;
      const pendingLanes = draft ? goalLanes?.pendingGoalLanes(pendingGoalCompletion?.goalId) : undefined;
      const laneGoalId = pendingLanes?.[0]?.goalId;
      if (draft && goalLanes && pendingLanes && laneGoalId) {
        const prepared = pendingGoalCompletion;
        pendingGoalCompletion = undefined;
        const names = pendingLanes.map(lane => lane.name).join(', ');
        host.setSpinnerStatus(`Waiting for goal lane reports: ${names} (esc to interrupt)`);
        const reports = await goalLanes.collectGoalReports(laneGoalId, abortController.signal);
        if (abortController.signal.aborted) return { status: 'aborted' };
        if (reports.length) {
          await renderProvisionalResponse(draft, `collecting lane reports for ${names} before verification.`);
          const verification = prepared
            ? 'The prepared completion was cleared. Once the goal is active and verified, call update_goal(status=complete) again.'
            : 'Verify the lane results before submitting completion evidence for an active goal.';
          const content = [...reports, verification].join('\n\n');
          await host.saveUserMessage(content);
          host.conversation.addMessage({ role: 'user', content });
          continue;
        }
        const running = goalLanes.pendingGoalLanes(laneGoalId).filter(lane => lane.status === 'running');
        const remaining = running.map(lane => lane.name).join(', ') || 'none';
        const note = prepared ? ' The prepared completion was cleared. If this goal resumes, call update_goal(status=complete) again after verification.' : '';
        host.conversation.addSystemNote(`Lane collection ended for the previous goal. Still running: ${remaining}.${note}`);
      }

      if (turnOutcome.type === 'repair') {
        if (turnOutcome.reason === 'truncated_response') {
          const partialContent = completion.content.trim();
          if (partialContent) {
            host.conversation.addMessage({
              role: 'assistant',
              content: completion.content,
            });
            await host.saveAssistantMessage(completion.content);
            host.updateContextUsage(host.conversation.history(), tools);
          }

          const truncationDecision = truncationRecovery.observeTruncation(turnOutcome.instruction);
          if (truncationDecision.type === 'exhausted') {
            renderFinalResponse(
              `The provider ${truncationDecision.summary}. I stopped without marking the task complete so partial output is not mistaken for a finished result. Please retry with a narrower requested output or a model with a larger output limit.`,
            );
            throw new LoopAbortedError(`The provider ${truncationDecision.summary}`);
          }
          host.conversation.addSystemNote(truncationDecision.note);
          continue;
        }

        truncationRecovery.observeCompleteResponse();
        if (turnOutcome.reason === 'invalid_deferred_action') {
          if (toolsWithheldForRecovery) {
            invalidDeferredActionCount = 0;
            if (toolFreeRecoveryCount >= MAX_TOOL_FREE_RECOVERIES) {
              renderFinalResponse(
                `The model kept announcing steps instead of executing them through ${MAX_TOOL_FREE_RECOVERIES} tool-free recoveries. `
                + 'I stopped without marking the task complete so the narrated plan is not mistaken for a finished result.',
              );
              throw new LoopAbortedError('Tool-free recovery limit exceeded');
            }
            host.conversation.addSystemNote(
              '[System] RECOVERY: The tool-free recovery response still described unfinished work. '
              + 'Tool access is restored for the next response. Emit the required tool call, or provide a complete answer now.'
            );
            continue;
          }

          if (toolsWithheldByLoopGuard) {
            invalidLoopGuardFinalCount += 1;
            if (invalidLoopGuardFinalCount >= 2) {
              renderFinalResponse('The repeated-tool loop stopped without a complete answer. The task remains incomplete; the available tool results are preserved in the session.');
              throw new LoopAbortedError('The model could not provide a complete answer after the repeated-tool loop guard');
            }
            host.conversation.addSystemNote(
              '[System] RECOVERY: Repeated tools remain disabled. Provide a complete answer from the available evidence; '
              + 'do not describe another future action.'
            );
            continue;
          }

          invalidDeferredActionCount += 1;
          if (invalidDeferredActionCount < 2) {
            host.conversation.addSystemNote(turnOutcome.instruction);
            continue;
          }

          invalidDeferredActionCount = 0;
          pendingToolFreeRecovery = true;
          toolFreeRecoveryCount += 1;
          host.conversation.addSystemNote(
            '[System] RECOVERY: You twice announced an action without emitting a tool call. ' +
            'Tools are unavailable for one recovery response. Do not narrate another action, progress update, ' +
            'or next step; provide a complete final answer from the evidence already available. ' +
            'If work is still required, tool access will be restored on the following response.',
          );
          continue;
        }

        if (turnOutcome.reason === 'empty_no_tool_response') {
          consecutiveEmptyResponseCount += 1;

          if (consecutiveEmptyResponseCount >= 3) {
            if (debugMode) host.writeDebugLine('[AGENT DEBUG] Exiting after 3 consecutive empty responses');
            console.log(chalk.yellow('\n⚠ Model not providing response after multiple attempts. Showing available context.'));
            const fallback = 'The model did not provide a clear response. Please try rephrasing your question.';
            host.setComposerIdle();
            renderFinalResponse(fallback);
            throw new LoopAbortedError('Model produced empty responses after multiple attempts');
          }
        }

        host.conversation.addSystemNote(turnOutcome.instruction);
        continue;
      }

      consecutiveEmptyResponseCount = 0;
      truncationRecovery.observeCompleteResponse();
      invalidDeferredActionCount = 0;
      const assistantToolCalls = resolveAssistantToolCalls(
        completion.toolCalls,
        payload.toolCalls,
        supportsNativeToolCalling,
      );
      const currentAssistantToolCallIds = assistantToolCalls.map((call) => call.id);
      const assistantMessage: LLMMessage = { role: 'assistant', content: completion.content };
      if (assistantToolCalls.length) {
        assistantMessage.tool_calls = assistantToolCalls;
      }
      // Anthropic validates thinking-block ordering and signatures on replay,
      // so provider-native reasoning rides along with the assistant turn.
      if (completion.reasoningBlocks?.length) {
        assistantMessage.reasoningBlocks = completion.reasoningBlocks;
      }
      host.conversation.addMessage(assistantMessage);
      await host.saveAssistantMessage(completion.content, payload.toolCalls);
      host.updateContextUsage(host.conversation.history(), tools);

      // Debug: show what the model returned (helps diagnose response issues)
      if (debugMode) {
        host.writeDebugLine(`[DEBUG] Iteration ${iteration}:`);
        host.writeDebugLine(`[DEBUG]   - toolCalls: ${payload.toolCalls?.length ?? 0}`);
        host.writeDebugLine(`[DEBUG]   - thought: ${payload.thought?.slice(0, 100) || '(none)'}`);
        host.writeDebugLine(`[DEBUG]   - finalResponse: ${payload.finalResponse?.slice(0, 100) || '(none)'}`);
        host.writeDebugLine(`[DEBUG]   - raw content: ${completion.content?.slice(0, 200) || '(empty)'}`);
        host.writeDebugLine(`[DEBUG]   - finishReason: ${completion.finishReason ?? '(none)'}`);
      }

      // Show what the LLM is doing for visibility
      const toolCount = payload.toolCalls?.length ?? 0;
      const hasResponse = Boolean(payload.finalResponse || payload.response || (!toolCount && completion.content.trim()));

      if (!host.inkRenderer) {
        // Console mode: show iteration status
        if (iteration > 0) {
          const status = toolCount > 0
            ? `→ Step ${iteration + 1}: calling ${toolCount} tool(s)`
            : hasResponse
              ? `→ Step ${iteration + 1}: preparing response`
              : `→ Step ${iteration + 1}: thinking...`;
          console.log(chalk.gray(status));
        }
      }

      if (toolsWithheldForRecovery && payload.toolCalls?.length) {
        await recordRejectedNativeToolCalls(
          payload.toolCalls,
          'Tool call not executed: tools were unavailable for the one-response completion recovery.',
        );
        expectedOutboundToolResultIds = currentAssistantToolCallIds;
        host.conversation.addSystemNote(
          '[System] RECOVERY: A tool call emitted during the tool-free recovery was not executed. '
          + 'Tool access is restored for the next response; retry the required call once, or provide a complete answer.'
        );
        continue;
      }
      const reflectionDecision = reflectionGuard.evaluate(payload, {
        requireExplicitReflection: !supportsNativeToolCalling,
      });
      if (reflectionDecision.type === 'integrity_failure' && payload.toolCalls?.length) {
        pendingToolFreeRecovery = true;
        const integrityMessage =
          '[Tool Result Integrity] The assistant reported that prior tool results were unavailable. ' +
          'The proposed follow-up tools were not executed to prevent a blind retry loop. ' +
          'Use the tool results already present in the conversation and provide a finalResponse now.';
        await recordRejectedNativeToolCalls(
          payload.toolCalls,
          'Tool call not executed: prior tool-result visibility was reported as unavailable.',
        );
        host.conversation.addSystemNote(integrityMessage);
        expectedOutboundToolResultIds = currentAssistantToolCallIds;

        host.autoReportManager.reportError(
          new Error('Assistant reported missing tool observations'),
          {
            errorType: 'tool_result_integrity',
            model: host.runtime.options.model,
            provider: host.activeProvider,
            conversationLength: host.conversation.history().length,
          },
        ).catch(() => {});
        continue;
      }

      if (reflectionDecision.type === 'require_reflection' && payload.toolCalls?.length) {
        await recordRejectedNativeToolCalls(
          payload.toolCalls,
          'Tool call not executed: reflection on the previous tool results is required first.',
        );
        host.conversation.addSystemNote(
          '[Reflection Required] You received tool results but did not reflect on them. ' +
          'Before calling more tools, include a "reflection" field summarizing what you learned ' +
          'from the previous tool outputs and how they inform your next action. ' +
          'Alternatively, provide a substantive "thought" (50+ chars) that analyzes the results.'
        );
        expectedOutboundToolResultIds = currentAssistantToolCallIds;
        if (debugMode) host.writeDebugLine('[AGENT DEBUG] Reflection guard triggered: model called tools without reflecting');
        continue;
      }

      if (reflectionDecision.type === 'proceed_unreflected' && debugMode) {
        host.writeDebugLine('[AGENT DEBUG] Reflection guard exhausted its reminder; letting the tool call proceed');
      }

      if (payload.toolCalls && payload.toolCalls.length > 0) {
        if (advisor && !turnChangeCapture) await recordTurnBaseline();
        const checkpoint = checkpointForCalls(payload.toolCalls);
        if (advisor && checkpoint) {
          const review = await consultAdvisor(checkpoint, JSON.stringify(payload));
          if (review.verdict !== 'approved') {
            await recordRejectedNativeToolCalls(payload.toolCalls, `Checkpoint review: ${review.feedback}`);
            expectedOutboundToolResultIds = currentAssistantToolCallIds;
            advisorRejections += 1;
            if (review.verdict === 'unavailable' || advisorRejections >= 3) {
              renderFinalResponse(`Work paused for Moa review: ${review.feedback}`);
              return { status: 'incomplete', reason: 'advisor_review' };
            }
            continue;
          }
        }
        const loopDecision = loopGuard.observeCalls(payload.toolCalls);
        if (loopDecision.type === 'reject') {
          await recordRejectedNativeToolCalls(
            payload.toolCalls,
            'Tool call not executed: the loop guard requires a final response.',
          );
          expectedOutboundToolResultIds = currentAssistantToolCallIds;
          host.conversation.addSystemNote(
            '[Critical Loop Guard] You are still calling tools after being told to stop. ' +
            'Do not call tools again. Provide your finalResponse now.'
          );

          if (loopDecision.exhausted) {
            host.stopStatusUpdates();
            const loopFallback =
              'I stopped repeated tool calls to prevent a loop and token waste. ' +
              'Please confirm if you want a direct answer now or a narrower retry instruction.';
            host.lastAssistantResponseForNotification = loopFallback;
            host.setComposerIdle();
            host.setComposerFinalResponse(loopFallback);
            host.emitOutput({ type: 'message', content: loopFallback });
            throw new LoopAbortedError('Repeated tool-call limit exceeded');
          }

          continue;
        }

        if (loopDecision.type === 'force_final') {
          await recordRejectedNativeToolCalls(
            payload.toolCalls,
            'Tool call not executed: repeated tool calls forced a final response.',
          );
          expectedOutboundToolResultIds = currentAssistantToolCallIds;
          host.conversation.addSystemNote(
            `[Critical Loop Guard] Repeated tool call sequence detected (${loopDecision.repeatCount}x). ` +
            `Last sequence: ${truncateToolLoopSignature(loopDecision.signature)}. ` +
            'Stop calling tools and provide your finalResponse using the current results.'
          );
          continue;
        }

        const cropCalls = payload.toolCalls.filter((call) => call.tool === 'smart_context_cropper');
        const otherCalls = payload.toolCalls.filter((call) => call.tool !== 'smart_context_cropper');

        // Collect all output lines for a single batch write
        const outputLines: string[] = [];
        const stepResults: ToolExecutionResult[] = [];

        // Extract thought for display
        // Note: by this point, parseAssistantReactPayload has already extracted
        // the thought string from JSON, so payload.thought is clean text.
        const thought = showThinking && payload.thought
          ? payload.thought
          : undefined;

        if (host.inkRenderer && displayToolOutput) {
          const nativeLane = Boolean(host.inkRenderer.startComputerUseStep && host.inkRenderer.finishComputerUseStep);
          if (nativeLane) {
            otherCalls.forEach((call, index) => {
              if (call.tool.startsWith(COMPUTER_USE_TOOL_PREFIX)) {
                host.inkRenderer?.startComputerUseStep?.(call.id ?? `computer-${iteration}-${index}`, call.tool, call.args ?? {});
              }
            });
          }
          for (const line of collapseToolCallLogLines(payload.toolCalls.filter(call => !nativeLane || !call.tool.startsWith(COMPUTER_USE_TOOL_PREFIX)))) {
            host.inkRenderer.addToolCall(line.tool, line.detail);
          }
        }

        // Handle smart_context_cropper calls (add to conversation + collect output)
        if (cropCalls.length) {
          for (const call of cropCalls) {
            const content = await host.handleSmartContextCrop(call);
            host.conversation.addMessage({
              role: 'tool',
              name: 'smart_context_cropper',
              content,
              tool_call_id: call.id
            });
            await host.saveToolMessage('smart_context_cropper', content, call.id);
            stepResults.push({
              tool: 'smart_context_cropper',
              success: true,
              output: content,
            });
            host.updateContextUsage(host.conversation.history(), tools);
            outputLines.push(`${chalk.cyan('✂ smart_context_cropper')}`);
            outputLines.push(chalk.gray(content));
            outputLines.push('');
          }
        }

        // Execute other tools
        let results: ToolExecutionResult[] = [];
        if (otherCalls.length) {
          let completedCount = 0;
          const totalTools = otherCalls.length;
          const charLimit = host.runtime.config.ui?.readFileCharLimit ?? 300;
          // A preview is only worth showing where it can be opened again: the
          // Ink transcript. Plain and command output print the result in full.
          const toolOutputMode: ToolOutputMode = host.inkRenderer
            ? host.runtime.config.ui?.toolOutput ?? DEFAULT_TOOL_OUTPUT_MODE
            : 'full';
          const deferredDiffResults: Array<{
            result: ToolExecutionResult;
            call: ToolCallRequest | undefined;
            thought?: string;
          }> = [];

          const formatResultForDisplay = (
            result: ToolExecutionResult,
            call: ToolCallRequest | undefined,
          ): ToolOutputDisplay => {
            const filePath = call?.args?.path as string | undefined;
            const command = call?.args?.command as string | undefined;
            const commandArgs = call?.args?.args as string[] | undefined;
            if (result.success) {
              return formatToolOutputForDisplay({
                tool: result.tool,
                content: result.output ?? '',
                charLimit,
                mode: toolOutputMode,
                filePath,
                command,
                commandArgs,
              });
            }
            const output = result.error ?? result.output ?? 'Tool failed';
            if (toolOutputMode === 'compact') {
              return formatToolOutputForDisplay({ tool: result.tool, content: output, charLimit, mode: 'compact', failed: true });
            }
            return { output, truncated: false, totalChars: output.length };
          };

          // Execute all tools with progress callback
          const renderToolResult = (
            result: ToolExecutionResult,
            call: ToolCallRequest | undefined,
            resultThought?: string,
            deferDiffPreview = true,
          ): void => {
            if (!host.inkRenderer || !displayToolOutput) {
              return;
            }
            if (result.tool === 'todo_write' && result.success) {
              return;
            }
            // A tool the user stopped is not a failed tool; its abort message is not an error to read.
            if (wasInterrupted(result)) {
              host.inkRenderer.addToolOutput(result.tool, false, 'Interrupted', undefined, undefined, { interrupted: true });
              return;
            }
            if (deferDiffPreview && workspaceChangeCapture && isFileDiffPreview(result)) {
              deferredDiffResults.push({ result, call, thought: resultThought });
              return;
            }
            const display = formatResultForDisplay(result, call);
            if (display.expandedOutput !== undefined) {
              host.inkRenderer.addToolOutput(
                result.tool,
                result.success,
                display.output,
                resultThought,
                display.expandedOutput,
              );
            } else {
              host.inkRenderer.addToolOutput(
                result.tool,
                result.success,
                display.output,
                resultThought,
              );
            }
          };

          // Parallel calls to the same tool are collected and flushed as one
          // grouped batch (✔ read_file (N) + tree items) once all members land.
          interface PendingBatchItem {
            item: { tool: AgentAction['type']; label: string; detail?: string; success: boolean };
            output: string;
            thought?: string;
            expandedOutput?: string;
          }
          interface PendingToolGroup {
            expected: number;
            items: PendingBatchItem[];
          }
          const toolCallCounts = new Map<AgentAction['type'], number>();
          for (const call of otherCalls) {
            toolCallCounts.set(call.tool, (toolCallCounts.get(call.tool) ?? 0) + 1);
          }
          const pendingGroups = new Map<AgentAction['type'], PendingToolGroup>();
          for (const [tool, count] of toolCallCounts) {
            if (count > 1) {
              pendingGroups.set(tool, { expected: count, items: [] });
            }
          }

          const toBatchItem = (result: ToolExecutionResult, displayOutput: string): PendingBatchItem['item'] => {
            const [firstLine, ...rest] = displayOutput.split('\n');
            const detailText = rest.join(' ').trim();
            return {
              tool: result.tool,
              label: truncateToolCallDetail((firstLine ?? '').trim() || result.tool, 120),
              detail: detailText ? truncateToolCallDetail(detailText, 100) : undefined,
              success: result.success,
            };
          };

          const flushToolGroup = (group: PendingToolGroup): void => {
            if (!host.inkRenderer || !displayToolOutput || group.items.length === 0) {
              return;
            }
            if (group.items.length === 1) {
              const single = group.items[0]!;
              if (single.expandedOutput !== undefined) {
                host.inkRenderer.addToolOutput(
                  single.item.tool,
                  single.item.success,
                  single.output,
                  single.thought,
                  single.expandedOutput,
                );
              } else {
                host.inkRenderer.addToolOutput(
                  single.item.tool,
                  single.item.success,
                  single.output,
                  single.thought,
                );
              }
            } else {
              host.inkRenderer.addToolOutputBatch(
                group.items.map(({ item }) => item),
                group.items.find((entry) => entry.thought)?.thought,
              );
            }
            group.items = [];
          };

          const checkpoint = workspaceChangeCapture
            ? await workspaceChangeCapture.begin().catch((error: unknown) => {
                if (debugMode) host.writeDebugLine(`[DEBUG] Workspace change checkpoint failed: ${error instanceof Error ? error.message : String(error)}`);
                return null;
              })
            : null;
          let workspaceChanges: WorkspaceChangeSet | null = null;

          try {
            results = await host.toolManager.execute(otherCalls, (index: number, result: ToolExecutionResult) => {
              completedCount++;
              // Update spinner with progress count for parallel execution
              if (totalTools > 1 && !host.inkRenderer) {
                host.setSpinnerStatus(`Running tools (${completedCount}/${totalTools})...`);
              }
              const resultThought = completedCount === 1 ? thought : undefined;
              const call = otherCalls[index];
              if (displayToolOutput && result.tool.startsWith(COMPUTER_USE_TOOL_PREFIX)
                && host.inkRenderer?.startComputerUseStep && host.inkRenderer.finishComputerUseStep) {
                host.inkRenderer.finishComputerUseStep(call?.id ?? `computer-${iteration}-${index}`, result.success,
                  result.success ? result.output ?? '' : result.error ?? result.output ?? '');
                return;
              }
              const group = host.inkRenderer && displayToolOutput ? pendingGroups.get(result.tool) : undefined;
              if (!group) {
                renderToolResult(result, call, resultThought);
                return;
              }
              if (wasInterrupted(result)) {
                group.expected -= 1;
                renderToolResult(result, call, resultThought);
                if (group.items.length >= group.expected) flushToolGroup(group);
                return;
              }
              if (workspaceChangeCapture && isFileDiffPreview(result)) {
                group.expected -= 1;
                deferredDiffResults.push({ result, call, thought: resultThought });
                return;
              }
              const display = formatResultForDisplay(result, call);
              group.items.push({
                item: toBatchItem(result, display.output),
                output: display.output,
                thought: resultThought,
                expandedOutput: display.expandedOutput,
              });
              if (group.items.length >= group.expected) {
                flushToolGroup(group);
              }
            }, {
              signal: abortController.signal,
              executeNestedToolCalls,
              handleSmartContextCrop: async call => {
                const output = await host.handleSmartContextCrop(call);
                host.updateContextUsage(host.conversation.history(), tools);
                return output;
              },
              deferGoalCompletion: (prepared, commit) => {
                const lanes = host.goalLanes?.pendingGoalLanes(prepared.goal?.goalId) ?? [];
                if (lanes.length) return { ...prepared, ok: false, completionPending: false,
                  message: `Goal completion must wait for lane reports: ${lanes.map(lane => lane.name).join(', ')}. Finish independent work, then yield for their results.` };
                if (pendingGoalCompletion) return { ...prepared, ok: false, completionPending: false,
                  message: 'Goal completion is already prepared for this turn. Deliver the final response before completing another goal.' };
                pendingGoalCompletion = { goalId: prepared.goal?.goalId, commit };
                return prepared;
              },
              registerToolImages: host.registerToolImages,
              ...(host.peerRuntime?.automatic ? { peerAutomatic: true } : {}),
            });
          } finally {
            if (workspaceChangeCapture && checkpoint) {
              workspaceChanges = await workspaceChangeCapture.finish(checkpoint).catch((error: unknown) => {
                if (debugMode) host.writeDebugLine(`[DEBUG] Workspace change comparison failed: ${error instanceof Error ? error.message : String(error)}`);
                return null;
              });
            }
          }

          // Safety net for partial batches (e.g. aborted mid-flight): render
          // whatever group members completed instead of dropping them.
          for (const group of pendingGroups.values()) {
            flushToolGroup(group);
          }

          if (!abortController.signal.aborted && host.inkRenderer && displayToolOutput) {
            const visibleWorkspaceChanges = workspaceChanges
              ? excludeInternalTaskStateChanges(workspaceChanges)
              : null;
            const changedPaths = new Set(
              visibleWorkspaceChanges?.files.map((file) => normalizeWorkspaceChangePath(file.path)) ?? []
            );
            for (const deferred of deferredDiffResults) {
              const filePath = getToolCallFilePath(deferred.call);
              if (!filePath || !changedPaths.has(filePath)) {
                renderToolResult(deferred.result, deferred.call, deferred.thought, false);
              }
            }
            if (visibleWorkspaceChanges && visibleWorkspaceChanges.files.length > 0) {
              host.inkRenderer.addWorkspaceChanges?.(visibleWorkspaceChanges);
            }
          }

          if (!abortController.signal.aborted && !host.inkRenderer && displayToolOutput) {
            // Ora mode: batch output
            host.runtime.spinner?.stop();
            outputLines.push(formatToolResultsBatch(results, charLimit, otherCalls, thought));
          }

          // Add tool messages to conversation after ALL tools complete (needs full ordered results)
          for (let i = 0; i < results.length; i++) {
            const result = results[i];
            const content = formatToolObservation(result);
            const toolMessage: LLMMessage = {
              role: 'tool',
              name: result.tool,
              content,
              tool_call_id: otherCalls[i]?.id
            };
            const imageErrors: string[] = [];
            if (!abortController.signal.aborted && result.imagePaths?.length) {
              const attachment = await host.attachToolImages?.(toolMessage, result.imagePaths, abortController.signal);
              if (!attachment) imageErrors.push('Screenshot attachment is unavailable in this runtime.');
              else if (attachment.error) imageErrors.push(attachment.error);
            }
            if (!abortController.signal.aborted && result.imageRefs?.length) {
              const attachment = await host.attachRegisteredToolImages?.(toolMessage, result.imageRefs, abortController.signal);
              if (!attachment) imageErrors.push('Tool image attachment is unavailable in this runtime.');
              else if (attachment.error) imageErrors.push(attachment.error);
            }
            if (imageErrors.length > 0) {
              toolMessage.content += `\n[Visual inspection unavailable] ${imageErrors.join(' ').slice(0, 1_000)}`;
            }
            host.conversation.addMessage(toolMessage);
            await host.saveToolMessage(result.tool, toolMessage.content, otherCalls[i]?.id);
          }
          if (abortController.signal.aborted) {
            host.stopStatusUpdates();
            host.runtime.spinner?.stop();
            return { status: 'aborted' };
          }
          if (results.some((result) => result.success && result.tool === 'create_meta_tool')) {
            allTools = await refreshRuntimeTools();
          }
          stepResults.push(...results);
          host.updateContextUsage(host.conversation.history(), tools);

          // Mid-turn compaction: if tool outputs pushed us into critical territory,
          // compact immediately instead of waiting for the next iteration's
          // prepareRequest(). This prevents a single massive tool result from
          // causing a context-overflow 400 on the next LLM call.
          const midTurnCompacted = await host.contextOrchestrator.checkMidTurnCompaction(tools, iteration);
          if (midTurnCompacted) {
            if (debugMode) {
              const midTurnUsage = calculateContextUsage(
                host.conversation.history(),
                tools,
                host.runtime.options.model ?? '',
                undefined,
                host.contextWindow
              );
              host.writeDebugLine(`[AGENT DEBUG] Mid-turn compaction triggered at ${Math.round(midTurnUsage.usagePercent * 100)}%`);
            }
            console.log(chalk.cyan(`ℹ Mid-turn compaction applied`));
          }

          // Detect when ALL tool calls were denied by the user
          const allDenied = results.length > 0 && results.every(r =>
            !r.success && (r.output === 'Tool execution skipped by user.' || r.error === 'Tool execution skipped by user.')
          );
          if (allDenied) {
            const deniedTools = results.map(r => r.tool).join(', ');
            host.conversation.addSystemNote(
              `[IMPORTANT] The user has explicitly declined the following tool call(s): ${deniedTools}. ` +
              `Do NOT retry the same tool(s) with the same arguments. The user said "No". ` +
              `Instead, ask the user how they would like to proceed, or suggest an alternative approach. ` +
              `If there is nothing else to do, provide your final response.`
            );
          }

          // Track per-tool consecutive failures (catches loops where LLM varies args but same tool keeps failing)
          for (const [resultIndex, result] of results.entries()) {
            const call = otherCalls[resultIndex];
            if (advisor && call && advisor.observeFailure(call, result)) {
              const review = await consultAdvisor('repeated_failure', JSON.stringify({ call, result }));
              if (review.verdict !== 'approved') {
                advisorRejections += 1;
                if (review.verdict === 'unavailable' || advisorRejections >= 3) {
                  renderFinalResponse(`Work paused for Moa review: ${review.feedback}`);
                  return { status: 'incomplete', reason: 'advisor_review' };
                }
              }
              toolConsecutiveFailures.delete(result.tool);
              continue;
            }
            if (!result.success) {
              const count = (toolConsecutiveFailures.get(result.tool) ?? 0) + 1;
              toolConsecutiveFailures.set(result.tool, count);
              if (count >= perToolFailureLimit) {
                const errorSnippet = (result.error ?? result.output ?? '').slice(0, 200);
                host.conversation.addSystemNote(
                  `[Tool Failure Guard] The "${result.tool}" tool has failed ${count} times consecutively. ` +
                  `Latest error: ${errorSnippet}\n` +
                  `STOP using "${result.tool}". Do NOT retry it with different arguments. Instead:\n` +
                  `- If you can answer from your own knowledge, provide a finalResponse directly.\n` +
                  `- If the tool requires configuration (e.g., API key, provider), tell the user what to configure.\n` +
                  `- If the task cannot be completed without this tool, explain the limitation to the user.`
                );
              }
            } else {
              toolConsecutiveFailures.delete(result.tool);
            }
          }

          // Detect repeated ask_followup_question cancellations — force the LLM to stop asking
          if (host.consecutiveCancellations >= 2) {
            host.conversation.addSystemNote(
              `[CRITICAL] The user has cancelled ask_followup_question ${host.consecutiveCancellations} times in a row. ` +
              `STOP calling ask_followup_question immediately. Do NOT ask the user any more questions. ` +
              `Provide your best final response now using the information you already have.`
            );
          }

          if (loopGuard.observeResults(results).forcedFinalResponse) {
            host.conversation.addSystemNote(
              '[Critical Loop Guard] Tool calls and outputs are repeating without progress. ' +
              'Stop calling tools and provide your finalResponse now.'
            );
          }
        }

        // Output remaining items for Ora mode
        if (!host.inkRenderer && displayToolOutput) {
          if (outputLines.length > 0) {
            console.log('\n' + outputLines.join('\n'));
          }
        }

        // Record success/failure for each tool (async, non-blocking display)
        if (results.length > 0) {
          const sessionId = host.sessionManager.getCurrentSession()?.metadata.sessionId || 'unknown';
          for (const result of results) {
            if (result.success) {
              await host.projectManager.recordSuccess(host.runtime.workspaceRoot, {
                timestamp: new Date().toISOString(),
                sessionId,
                tool: result.tool,
                context: 'Tool execution',
                tags: [result.tool]
              });
            } else {
              await host.projectManager.recordFailure(host.runtime.workspaceRoot, {
                timestamp: new Date().toISOString(),
                sessionId,
                tool: result.tool,
                error: result.error || 'Unknown error',
                context: 'Tool execution',
                tags: [result.tool]
              });
            }
          }
        }

        // Only explicit denials prove that the batch did no work. Missing results still need review.
        hadToolWork ||= stepResults.length === 0 || stepResults.some(result => result.success || result.kind !== 'authorization');
        if (stepResults.length > 0 && stepResults.every((result) => result.success)) {
          consecutiveSuccessfulToolBatches += 1;
          toolFreeRecoveryCount = 0;
        } else {
          consecutiveSuccessfulToolBatches = 0;
        }

        if (
          !completionReminderSent
          && consecutiveSuccessfulToolBatches >= COMPLETION_REMINDER_TOOL_BATCH_THRESHOLD
        ) {
          completionReminderSent = true;
          host.conversation.addSystemNote(
            '[Reminder] You have completed several consecutive tool batches. Reassess the original request: '
            + 'continue with any tools still needed, or provide a complete answer only when every requirement is satisfied.'
          );
        }

        // Search-specific throttling to prevent excessive sequential searches
        const searchTools = ['find', 'search', 'search_with_context', 'semantic_search'];
        const searchCallsThisIteration = otherCalls.filter((call) => searchTools.includes(call.tool));

        // Track search queries for this iteration
        for (const call of searchCallsThisIteration) {
          const query = String(call.args?.query || call.args?.pattern || 'unknown');
          pushBounded(host.searchQueries, query, MAX_TRACKED_SEARCH_QUERIES);
        }

        // Add search limit warning if too many searches in one iteration
        if (searchCallsThisIteration.length >= 3) {
          host.conversation.addSystemNote(
            '[Search Limit] You have made 3+ searches this iteration. Please analyze the search results before searching again. Consider combining patterns (e.g., `pattern1|pattern2`) if you need more information.'
          );
        }

        // Add search history summary if accumulated too many searches
        if (host.searchQueries.length > 5) {
          const recentSearches = host.searchQueries.slice(-5).map((q: string) => `"${q}"`).join(', ');
          host.conversation.addSystemNote(
            `[Search Summary] Recent searches: ${recentSearches}. Avoid repeating similar searches - analyze existing results first.`
          );
        }

        const approvalFailure = stopForUnattendedApproval();
        if (approvalFailure) return approvalFailure;

        const stepNumber = iteration + 1;
        const shouldStop = await control.onStepFinish?.({
          stepNumber,
          ...(payload.thought ? { thought: payload.thought } : {}),
          toolCalls: payload.toolCalls,
          toolResults: stepResults,
        }) ?? false;
        if (shouldStop) {
          host.stopStatusUpdates();
          host.runtime.spinner?.stop();
          return { status: 'stopped', stepNumber };
        }

        // Mark that the next iteration must include reflection on these tool results
        reflectionGuard.expectReflection();
        expectedOutboundToolResultIds = currentAssistantToolCallIds;

        // Check for abort after tool execution before continuing
        if (abortController.signal.aborted) {
          if (debugMode) host.writeDebugLine('[AGENT DEBUG] Abort detected after tools, breaking');
          break;
        }

        continue;
      }

      if (turnOutcome.type !== 'finish') {
        throw new Error(`Unexpected non-final turn outcome after tool handling: ${turnOutcome.type}`);
      }
      // A steer that arrived while the model was answering deserves a reply
      // of its own instead of being read only by the next turn.
      if (await drainSteering()) {
        await renderProvisionalResponse(turnOutcome.response, 'new user instructions arrived while this reply was being prepared.');
        continue;
      }
      if ((await host.peerCommunicationRuntime?.finishTurn())?.continueTurn) {
        await renderProvisionalResponse(turnOutcome.response, 'new peer messages need to be handled before this turn finishes.');
        continue;
      }
      if (host.hasIncompleteTodoActivity?.()) {
        if (!pendingTodoReminderSent && !toolsWithheldByLoopGuard) {
          pendingTodoReminderSent = true;
          host.conversation.addSystemNote(
            '[Completion Check] The current turn still has unfinished todo items. '
            + 'Continue the work and update the todo list explicitly before providing a final answer.'
          );
          await renderProvisionalResponse(turnOutcome.response, 'the current turn still has unfinished todo items.');
          continue;
        }
        renderFinalResponse(turnOutcome.response, { thought: payload.thought });
        return { status: 'incomplete', reason: 'pending_todos' };
      }
      if (advisor && hadToolWork) {
        let review: AdvisorReview;
        try {
          review = await consultAdvisor('completion', turnOutcome.response);
        } catch (error) {
          if (abortController.signal.aborted) {
            await renderProvisionalResponse(turnOutcome.response, 'completion review was interrupted; this draft has not been approved.');
          }
          throw error;
        }
        if (review.verdict !== 'approved') {
          advisorRejections += 1;
          if (review.verdict === 'unavailable' || advisorRejections >= 3) {
            const label = review.verdict === 'unavailable' ? 'Unreviewed draft' : 'Unapproved draft';
            renderFinalResponse(`${label}\n\n${turnOutcome.response}\n\nWork remains pending Moa review: ${review.feedback}\nResolve the review feedback and ask to continue before treating this work as complete.`);
            return { status: 'incomplete', reason: 'advisor_review' };
          }
          if (control.intent === 'diagnostic' && !pendingGoalCompletion && !isExecutingPlan) {
            revisingAnswerOnly = true;
            host.conversation.addSystemNote('This review is for the answer only. Use existing evidence, state any gaps, and do not call tools.');
          }
          await renderProvisionalResponse(turnOutcome.response, `completion review requested changes. ${review.feedback}`);
          continue;
        }
      }
      if (abortController.signal.aborted) return { status: 'aborted' };
      renderFinalResponse(turnOutcome.response, { thought: payload.thought });
      if (pendingGoalCompletion) {
        const completed = await pendingGoalCompletion.commit();
        if (!completed.ok) {
          renderFinalResponse(`${turnOutcome.response}\n\nGoal completion remains pending: ${completed.message}`);
          return { status: 'incomplete', reason: 'goal_completion' };
        }
        host.conversation.addSystemNote(`[Goal completion after delivery] ${completed.message}`);
      }
      return { status: 'completed' };
    }
    if (abortController.signal.aborted) {
      host.stopStatusUpdates();
      host.runtime.spinner?.stop();
      return { status: 'aborted' };
    }
    host.stopStatusUpdates();
    host.runtime.spinner?.stop();
    console.log(chalk.yellow(`\n⚠ Task exceeded ${maxIterations} tool iterations without completing.`));

    await drainSteering();

    // Try to get a final summary from the LLM instead of hard-throwing
    try {
      host.conversation.addSystemNote(
        '[System] You have used all available iterations. Provide a final summary of what was accomplished and what remains to be done. Do not call any more tools.'
      );

      const summaryCompletion = await host.llm.complete({
        messages: host.conversation.history(),
        temperature: 0.2,
        model: host.runtime.options.model,
        maxTokens: 2000,
      });

      const summaryResponse = summaryCompletion.content?.trim();
      if (summaryResponse) {
        host.lastAssistantResponseForNotification = summaryResponse;
        host.setComposerIdle();
        host.setComposerFinalResponse(summaryResponse);
        host.emitOutput({ type: 'message', content: summaryResponse });
        return { status: 'incomplete', reason: 'iteration_limit' };
      }
    } catch {
      // Summary call failed - fall through to static summary
    }

    // Last resort: show a static summary of what was accomplished
    const { summarizeWithLLM } = await import('../context/summarizer.js');
    const staticSummary = await summarizeWithLLM(
      host.conversation.history().slice(1), // skip system prompt
      host.llm,
      host.memoryManager,
    );
    const fallbackMsg = `Task did not complete within ${maxIterations} iterations.\n\nProgress summary:\n${staticSummary}`;
    host.lastAssistantResponseForNotification = fallbackMsg;
    host.setComposerIdle();
    host.setComposerFinalResponse(fallbackMsg);
    host.emitOutput({ type: 'message', content: fallbackMsg });
    return { status: 'incomplete', reason: 'iteration_limit' };
    } finally {
      if (workspaceChangeCapture?.hasExceededBudget() && !host.workspaceChangeCaptureDisabled) {
        host.workspaceChangeCaptureDisabled = true;
        if (debugMode) host.writeDebugLine(`[DEBUG] Workspace change capture disabled for this session: a git snapshot exceeded ${WORKSPACE_CHANGE_CAPTURE_BUDGET_MS} ms.`);
      }
      await workspaceChangeCapture?.dispose().catch((error: unknown) => {
        if (debugMode) host.writeDebugLine(`[DEBUG] Workspace change capture cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      const ownTurnCapture = turnChangeCapture as WorkspaceChangeCapture | null;
      if (ownTurnCapture && ownTurnCapture !== workspaceChangeCapture) await ownTurnCapture.dispose().catch(() => {});
    }
  }
