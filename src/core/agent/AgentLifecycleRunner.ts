/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { extensionRuntimeHost } from '../../extensions/ExtensionRuntimeHost.js';
import chalk from 'chalk';
import type { RunInstructionOptions } from './InstructionRunner.js';
import { GoalManager } from '../../goals/GoalManager.js';
import { goalManagerContinuityOptions } from '../../goals/GoalContinuity.js';
import { resetSessionGitSnapshot, type SessionGitState } from '../../actions/gitSessionSnapshot.js';
import { isAxoInput } from '../../ui/axo/axoCommand.js';
import { isStartupTimingEnabled, startupTimeline } from '../../startup/startupTimeline.js';
import { buildOutputSchemaInstruction, buildOutputSchemaRepairInstruction, checkOutputAgainstSchema, type OutputSchemaSpec } from '../../modes/outputSchema.js';
import { autoNameAgentSessionFromInstruction, refineAgentSessionTitle, syncAgentTerminalTitleName } from './AgentSessionTitle.js';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { getProviderConfig, saveConfig } from '../../config.js';
import { applyStartupProviderDefaults } from '../../commands/login.js';
import type {
  AgentRuntime,
  LLMToolCall,
  LoadedConfig,
  ProviderName,
  ProviderSettings,
  TurnUsage,
} from '../../types.js';
import type { ProviderModelMetadata } from '../../telemetry/types.js';
import type {
  SessionMessage,
  SessionMetadata,
  SessionUsageMetadata,
} from '../../session/types.js';
import type { Session } from '../../session/SessionManager.js';
import { renderTerminalMarkdown } from '../immediateCommandRouter.js';
import { isLikelyFilePathSlashInput } from '../slashInputDetection.js';
import { isWorkflowDiscoveryShortcut } from '../../discovery/preview.js';
import { isShellCommand, parseShellCommand } from '../../ui/shellCommand.js';
import { plan as planCommand } from '../../commands/plan.js';
import type { SlashCommandContext } from '../slashCommandTypes.js';
import type { InteractionMode } from './InteractionModeController.js';
import { runWithConcurrency } from '../../utils/parallel.js';
import { buildSessionChatLog } from '../../session/chatLog.js';
import { formatExitCleanup, formatForceExit } from '../../ui/theme/startup.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import { BARE_SLASH_COMMANDS_DISABLED_MESSAGE } from '../../runtime/bareMode.js';
import type { ImageManager } from '../ImageManager.js';
import { SessionDiffStatsTracker } from '../SessionDiffStatsTracker.js';
import { syncSwarmTools } from '../swarm/swarmTool.js';
import { shouldForceAgentIdleLogout } from './AgentSessionAccounting.js';
import {
  consumeAgentInkSubmittedInstructionEcho,
} from './AgentUIRuntime.js';
import { formatAgentSlashCommandResultForStdout, renderAgentSlashCommandResult } from './AgentCommandRuntime.js';
import {
  createQueuedAgentInstruction,
  hasPendingGoalContinuation,
  resolveActiveGoalContinuation,
  unpackQueuedAgentInstruction,
  type PendingPostTurnAction,
  type GoalQualityFailure,
  type QueuedInstructionPolicy,
  type SequencedQueuedAgentInstruction,
  type QueuedMobileComposerCommand,
} from './PostTurnActionCoordinator.js';
import { stopMobileRelay, type MobileClaimedTurnContext } from '../../mobile/MobileRelay.js';
import type { MobileImageAttachment } from '../../mobile/MobileHandoffClient.js';
import { validateMobileCommandInvocationForWorkspace } from '../../mobile/MobileCommandPolicy.js';
import { executeReviewWithLifecycle } from '../../review/reviewLifecycle.js';
import type { ReviewExecutionSurface } from '../../review/reviewLifecycle.js';
import type { ReviewRequest } from '../../review/reviewRequest.js';
import { matchesComputerControlIntent } from '../../skills/computerControlIntent.js';
import { resolveComputerUseMcpServerName } from '../../computer/cuaDriver.js';
import { invalidateSharedGitStatus, readSharedGitStatus } from './SharedGitStatus.js';
import { isSimpleChatTurn } from './simpleChat.js';

const execFileAsync = promisify(execFile);
const RUNTIME_RESOURCE_SHUTDOWN_TIMEOUT_MS = 2_500;
/**
 * Grace period given to a background process between SIGTERM and SIGKILL during
 * teardown. Deliberately well inside RUNTIME_RESOURCE_SHUTDOWN_TIMEOUT_MS: if
 * the kill outlives the shutdown deadline the cleanup is abandoned mid-flight
 * and detached children are orphaned.
 */
const BACKGROUND_PROCESS_KILL_GRACE_MS = 1_000;
const COMMAND_FINALIZATION_TIMEOUT_MS = 2_500;
const COMMAND_HOOK_KILL_GRACE_PERIOD_MS = 100;
/**
 * How long the first instruction waits for MCP servers that are still doing
 * their handshake. Servers that answer later register through syncMcpTools and
 * reach the next model request; a dead server must never hold the first turn.
 */
const MCP_FIRST_TURN_DEADLINE_MS = 2_000;
const COMPUTER_CONTROL_FIRST_TURN_DEADLINE_MS = 8_000;
const STARTUP_WAIT_STATUS = 'Finishing startup...';
const rpcStartupRestoredSessions = new WeakMap<AgentLifecycleHost, string>();

export interface AgentLifecycleHost {
  [key: string]: any;
}

export interface RunAgentCommandModeOptions {
  onAutomodeCompletion?(): void;
  signal?: AbortSignal;
  keepAlive?: boolean;
  /** --output-schema: the final answer must validate; one repair turn is attempted. */
  outputSchema?: OutputSchemaSpec;
  review?: {
    request: ReviewRequest;
    surface: ReviewExecutionSurface;
  };
}

export interface ExecuteAgentInstructionTurnOptions {
  peerReferences?: import('../../ui/peerMention.js').PeerReference[];
  echoInTranscript?: boolean;
  postTurnAction?: PendingPostTurnAction;
  mobileTurn?: MobileClaimedTurnContext;
  executionPolicy?: RunInstructionOptions;
}

export function preemptPendingStartupSuggestion(host: AgentLifecycleHost): void {
  const controller = host.startupSuggestionController as AbortController | null | undefined;
  if (!controller && !host.isStartupSuggestion) {
    return;
  }

  host.startupSuggestionController = null;
  host.isStartupSuggestion = false;
  host.pendingSuggestion = null;

  callResourceCleanupSync(() => controller?.abort());
  callResourceCleanupSync(() => host.suggestionEngine?.cancel?.());
  callResourceCleanupSync(() => host.suggestionEngine?.clear?.());
  callResourceCleanupSync(() => host.persistentInput?.setPendingSuggestion?.(undefined));
  callResourceCleanupSync(() => host.inkRenderer?.setPendingSuggestion?.(undefined));
}

export async function executeAgentInstructionTurn(
  host: AgentLifecycleHost,
  instruction: string,
  options: ExecuteAgentInstructionTurnOptions = {},
): Promise<boolean> {
  const execute = (): Promise<boolean> => {
    if (options.peerReferences?.length) {
      return host.runInstruction(instruction, { ...options.executionPolicy, peerReferences: options.peerReferences,
        ...(options.mobileTurn ? { mobileTurn: options.mobileTurn } : {}),
        ...(options.echoInTranscript === false ? { echoInTranscript: false } : {}),
      });
    }
    if (options.mobileTurn) {
      return host.runInstruction(instruction, {
        ...options.executionPolicy,
        mobileTurn: options.mobileTurn,
        ...(options.echoInTranscript === false ? { echoInTranscript: false } : {}),
      });
    }
    if (options.echoInTranscript === false) {
      return host.runInstruction(instruction, { ...options.executionPolicy, echoInTranscript: false });
    }
    if (options.executionPolicy) {
      return host.runInstruction(instruction, options.executionPolicy);
    }
    return host.runInstruction(instruction);
  };

  preemptPendingStartupSuggestion(host);

  if (options.postTurnAction?.kind !== 'review-lifecycle') {
    return execute();
  }

  return executeReviewWithLifecycle({
    request: options.postTurnAction.request,
    surface: options.postTurnAction.surface,
    sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
    hookManager: host.hookManager,
    permissionManager: host.permissionManager,
    execute,
  });
}

type ProviderSettingsHost = {
  runtime?: {
    config?: LoadedConfig;
  };
  activeProvider?: ProviderName;
};

function buildProviderTelemetryMetadata(
  providerSettings: ProviderSettings | null,
): ProviderModelMetadata {
  if (!providerSettings) {
    return {};
  }

  return {
    ...("displayName" in providerSettings && typeof providerSettings.displayName === "string"
      ? { providerDisplayName: providerSettings.displayName }
      : {}),
    ...("apiFormat" in providerSettings && typeof providerSettings.apiFormat === "string"
      ? { providerApiFormat: providerSettings.apiFormat }
      : {}),
    ...(providerSettings.reasoningEffort
      ? { reasoningEffort: providerSettings.reasoningEffort }
      : {}),
    ...(providerSettings.contextWindow
      ? { contextWindow: providerSettings.contextWindow }
      : {}),
  };
}

function getHostProviderSettings(host: ProviderSettingsHost): ProviderSettings | null {
  if (!host.runtime?.config || !host.activeProvider) {
    return null;
  }
  return getProviderConfig(host.runtime.config, host.activeProvider);
}

export interface FreshAgentSessionStateHost {
  runtime: Pick<AgentRuntime, 'workspaceRoot'>;
  taskStartedAt: number | null;
  totalTokensUsed: number;
  currentTurnActualUsage: TurnUsage;
  currentTurnHadUnavailableUsage: boolean;
  lastTurnActualUsage: TurnUsage;
  sessionActualTokensUsed: number;
  sessionTokenUsageUnavailable: boolean;
  sessionTokensUsed: number;
  sessionPromptTokens: number;
  sessionCompletionTokens: number;
  lastContextTokens: number;
  filesModifiedThisSession: boolean;
  fileModCount: number;
  modifiedFilePaths?: Set<string>;
  executedActionNames: string[];
  searchQueries: string[];
  sessionRetryCount: number;
  consecutiveCancellations: number;
  restoredChatMessages: unknown[];
  lastAssistantResponseForNotification: string;
  lastActivityAt: number;
  imageManager?: Pick<ImageManager, 'clear'>;
  sessionDiffStatsTracker?: SessionDiffStatsTracker;
  specialistOrchestrator?: { clearSessionContext(): void };
}

export function resetFreshAgentSessionState(
  host: FreshAgentSessionStateHost,
  startedAt: number,
): void {
  host.taskStartedAt = null;
  host.totalTokensUsed = 0;
  host.currentTurnActualUsage = { kind: 'unavailable', reason: 'not_reported' };
  host.currentTurnHadUnavailableUsage = false;
  host.lastTurnActualUsage = { kind: 'unavailable', reason: 'not_reported' };
  host.sessionActualTokensUsed = 0;
  host.sessionTokenUsageUnavailable = false;
  host.sessionTokensUsed = 0;
  host.sessionPromptTokens = 0;
  host.sessionCompletionTokens = 0;
  host.lastContextTokens = 0;
  host.filesModifiedThisSession = false;
  host.fileModCount = 0;
  host.modifiedFilePaths?.clear();
  host.executedActionNames = [];
  host.searchQueries = [];
  host.sessionRetryCount = 0;
  host.consecutiveCancellations = 0;
  host.restoredChatMessages = [];
  host.lastAssistantResponseForNotification = '';
  host.lastActivityAt = startedAt;
  host.imageManager?.clear();
  host.specialistOrchestrator?.clearSessionContext();
  if (host.sessionDiffStatsTracker) {
    host.sessionDiffStatsTracker = new SessionDiffStatsTracker(host.runtime.workspaceRoot);
  }
}

/**
 * Rotate only the agent conversation/session identity while leaving the
 * interactive process and its mobile relay transport alive.
 */
export interface AgentSessionIdentity {
  agentSessionId: string;
}

export interface FreshAgentSessionRecord {
  getMessages(): SessionMessage[];
  metadata: {
    sessionId: string;
    model?: string;
    projectName?: string;
    status?: string;
    summary?: string;
    client?: string;
    clientVersion?: string;
    usage?: SessionUsageMetadata;
  };
}

export interface FreshAgentSessionHost {
  runtime: SessionGitState & {
    workspaceRoot: string;
    options: Pick<AgentRuntime['options'], 'bare' | 'model'>;
    config: LoadedConfig;
  };
  activeProvider: ProviderName;
  sessionStartedAt: number;
  sessionManager: {
    getCurrentSession(): FreshAgentSessionRecord | null;
    closeSession(summary: string): Promise<void>;
    createSession(workspaceRoot: string, model: string): Promise<FreshAgentSessionRecord>;
    listSessions?(): Promise<SessionMetadata[]>;
  };
  hookManager: {
    executeHooks(
      event: 'session-end' | 'session-start',
      context: Record<string, unknown>,
    ): Promise<unknown>;
  };
  telemetryManager: {
    endSession(status: 'completed'): Promise<unknown>;
    startSession(
      sessionId: string,
      model: string,
      provider: ProviderName,
      startedAt: number,
      metadata: ProviderModelMetadata,
    ): Promise<unknown>;
  };
  feedbackManager: {
    startSession(): void;
  };
  imageManager: Pick<ImageManager, 'add' | 'formatPlaceholder'>;
  stopActiveAgentHeartbeat?(): Promise<void>;
  startActiveAgentHeartbeat?(): Promise<void>;
  flushScheduledSessionSnapshot(): Promise<void>;
  cancelPendingTurnMemoryReflections(): void;
  syncFreshAgentSessionSnapshot(
    session: FreshAgentSessionRecord,
    endedAt: number,
  ): Promise<void>;
  resetConversationContext(): Promise<void>;
  resetAgentStateForFreshSession(startedAt: number): void;
  injectSessionBootstrap(): Promise<void>;
  restoreSessionState?(sessionId: string | Session): Promise<FreshAgentSessionRecord>;
}

export async function startFreshAgentSession(
  host: FreshAgentSessionHost,
  closeReason = 'Session ended - new mobile task started',
): Promise<AgentSessionIdentity> {
  const previousSession = host.sessionManager.getCurrentSession();

  host.cancelPendingTurnMemoryReflections();
  await host.stopActiveAgentHeartbeat?.();
  await host.flushScheduledSessionSnapshot?.();

  if (previousSession) {
    await host.sessionManager.closeSession(closeReason);
    const endedAt = Date.now();
    if (host.runtime?.options?.bare !== true) {
      await Promise.allSettled([
        host.hookManager.executeHooks('session-end', {
          sessionId: previousSession.metadata.sessionId,
          sessionEndReason: 'clear',
          duration: Math.max(0, endedAt - host.sessionStartedAt),
        }),
        host.syncFreshAgentSessionSnapshot(previousSession, endedAt),
        host.telemetryManager.endSession('completed'),
      ]);
    }
  }

  resetSessionGitSnapshot(host.runtime);
  const startedAt = Date.now();
  await host.resetConversationContext();
  host.resetAgentStateForFreshSession(startedAt);

  const providerSettings = getHostProviderSettings(host);
  const model = host.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
  const session = await host.sessionManager.createSession(host.runtime.workspaceRoot, model);
  const sessionId = session.metadata.sessionId;
  host.sessionStartedAt = startedAt;

  if (host.runtime?.options?.bare !== true) {
    host.feedbackManager.startSession();
  }
  await startHostActiveAgentHeartbeat(host);
  if (host.runtime?.options?.bare !== true) {
    await host.injectSessionBootstrap();
    await host.telemetryManager.startSession(
      sessionId,
      model,
      host.activeProvider,
      host.sessionStartedAt,
      buildProviderTelemetryMetadata(providerSettings),
    );
    const sessionStartHookResults = await host.hookManager.executeHooks('session-start', {
      sessionId,
      sessionType: 'clear',
    });
    if (Array.isArray(sessionStartHookResults) && sessionStartHookResults.length > 0) {
      invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
    }
  }

  return { agentSessionId: sessionId };
}

export type MobileAgentContext = 'fresh' | 'continue' | 'resume';

type AgentContextClaimedTurn = MobileClaimedTurnContext['turn'] & {
  agentContext?: MobileAgentContext;
  resumeSessionId?: string;
  agentSessionId?: string;
};

export interface MobileAgentSessionExecutionContext extends MobileClaimedTurnContext {
  pendingImages?: readonly MobileImageAttachment[];
}

export interface PreparedMobileAgentSession extends AgentSessionIdentity {
  instruction: string;
}

function readMobileAgentContext(turn: AgentContextClaimedTurn): MobileAgentContext {
  if (turn.agentContext === undefined) {
    return 'continue';
  }
  if (
    turn.agentContext === 'fresh'
    || turn.agentContext === 'continue'
    || turn.agentContext === 'resume'
  ) {
    return turn.agentContext;
  }
  throw new Error(`Unsupported mobile agent context: ${String(turn.agentContext)}`);
}

const CANONICAL_RESUME_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function readCanonicalResumeSessionId(turn: AgentContextClaimedTurn): string {
  const resumeSessionId = turn.resumeSessionId;
  if (
    typeof resumeSessionId !== 'string'
    || resumeSessionId.length < 1
    || resumeSessionId.length > 200
    || !CANONICAL_RESUME_SESSION_ID.test(resumeSessionId)
  ) {
    throw new Error('Resume mobile work requires a canonical resume session ID');
  }
  return resumeSessionId;
}

async function restoreHistoricalMobileAgentSession(
  host: FreshAgentSessionHost,
  turn: AgentContextClaimedTurn,
): Promise<AgentSessionIdentity> {
  const resumeSessionId = readCanonicalResumeSessionId(turn);
  if (!host.sessionManager.listSessions || !host.restoreSessionState) {
    throw new Error('Historical mobile session restore is unavailable');
  }

  const target = (await host.sessionManager.listSessions())
    .find((session) => session.sessionId === resumeSessionId);
  if (!target) {
    throw new Error(`Resume agent session not found locally: ${resumeSessionId}`);
  }
  if (path.resolve(target.projectPath) !== path.resolve(host.runtime.workspaceRoot)) {
    throw new Error(
      `Resume agent session ${resumeSessionId} belongs to a different workspace`,
    );
  }

  const restored = await host.restoreSessionState(resumeSessionId);
  if (restored.metadata.sessionId !== resumeSessionId) {
    throw new Error(`Restored agent session identity did not match ${resumeSessionId}`);
  }
  return { agentSessionId: resumeSessionId };
}

function hydratePendingMobileImages(
  host: FreshAgentSessionHost,
  mobileTurn: MobileAgentSessionExecutionContext,
  instruction: string,
): string {
  const images = mobileTurn.pendingImages;
  if (!images?.length) {
    return instruction;
  }

  const placeholders = images.map((image) => {
    const data = Buffer.from(image.data, 'base64');
    const id = host.imageManager.add(data, image.mimeType, image.filename);
    return host.imageManager.formatPlaceholder(id);
  });
  mobileTurn.pendingImages = undefined;
  return `${instruction}\n\n${placeholders.join('\n')}`;
}

/**
 * Resolve the agent-side session identity for a claimed mobile turn.
 *
 * The relay session remains owned by MobileRelay; only `agentSessionId` is
 * written back to the turn for running and terminal event payloads.
 */
export async function prepareMobileAgentSession(
  host: FreshAgentSessionHost,
  mobileTurn: MobileAgentSessionExecutionContext,
  instruction: string,
): Promise<PreparedMobileAgentSession> {
  const turn = mobileTurn.turn as AgentContextClaimedTurn;
  const agentContext = readMobileAgentContext(turn);
  turn.agentSessionId = undefined;
  let agentSessionId: string | undefined;
  if (agentContext === 'fresh') {
    try {
      ({ agentSessionId } = await startFreshAgentSession(host));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to start a fresh agent session: ${message}`);
    }
  } else if (agentContext === 'resume') {
    try {
      ({ agentSessionId } = await restoreHistoricalMobileAgentSession(host, turn));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to resume agent session: ${message}`);
    }
  } else {
    agentSessionId = host.sessionManager.getCurrentSession()?.metadata.sessionId;
  }

  if (!agentSessionId) {
    throw new Error('No active agent session is available for this mobile turn');
  }

  turn.agentContext = agentContext;
  turn.agentSessionId = agentSessionId;
  return {
    agentSessionId,
    instruction: hydratePendingMobileImages(host, mobileTurn, instruction),
  };
}

async function startHostActiveAgentHeartbeat(
  host: { startActiveAgentHeartbeat?(): Promise<void> },
): Promise<void> {
  try {
    await host.startActiveAgentHeartbeat?.();
  } catch {
    // Local dashboard heartbeats are best-effort and must never change session flow.
  }
}

function activateStartupSkill(host: AgentLifecycleHost): void {
  const skillName = host.runtime?.options?.activateSkillOnStartup;
  if (typeof skillName !== 'string' || !skillName.trim()) {
    return;
  }

  const activated = host.skillsRegistry.activateSkill(skillName);
  if (!activated) {
    host.notifyUser?.(`Installed skill "${skillName}" could not be activated for this session.`);
  }
}

function isRuntimeResourceShutdownStarted(host: AgentLifecycleHost): boolean {
  return Boolean(host.runtimeResourceShutdownPromise)
    || host.runtimeResourceShutdownController?.signal.aborted === true;
}

/**
 * Retroactively catches accounts that authenticated before autohandai defaulting existed and
 * never re-run /login (applyPostLoginProviderDefault only fires on a fresh /login). A no-op,
 * including the write, on every run after the first time it actually applies — see
 * applyStartupProviderDefaults in commands/login.ts.
 */
async function applyStartupProviderDefaultsToHost(host: AgentLifecycleHost): Promise<void> {
  const before = host.runtime.config as LoadedConfig;
  const after = applyStartupProviderDefaults(before);
  if (after === before) return;
  host.runtime.config = after;
  await saveConfig(after);
}

export async function runAgentInteractive(host: AgentLifecycleHost, initialInstruction?: string): Promise<void> {
    await applyStartupProviderDefaultsToHost(host);

    // Bail out early if stdin is not a TTY - interactive mode requires a terminal
    if (!process.stdin.isTTY) {
      console.error(chalk.red('Interactive mode requires a terminal (TTY). Use --prompt for non-interactive usage.'));
      process.exitCode = 1;
      return;
    }

    // Queue piped text so the first loop iteration processes it before prompting.
    if (initialInstruction) {
      host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: initialInstruction }));
    }

    host.mcpStartupCoordinator.prepareForInteractiveStartup();

    await initializeInteractiveComposer(host);
    void host.workspaceFileCollector?.collectWorkspaceFiles?.().catch(() => {});

    // Start ALL initialization in background so prompt appears instantly.
    // The user can start typing while managers initialize.
    // When they submit, we await initReady before processing.
    host.initSessionType = 'startup';
    host.initReady = host.performBackgroundInit();
    // The rejection is consumed when the first instruction awaits initReady;
    // without this the process error reporter logs it as unhandled first.
    host.initReady.catch(() => undefined);

    // Fire startup suggestion LLM call immediately so the first prompt
    // shows contextual ghost text. Git context is gathered asynchronously
    // and the LLM call runs fully in the background.
    // promptForInstruction() awaits this work with a startup deadline,
    // then falls back to no suggestion if the call hasn't resolved.
    if (host.suggestionEngine) {
      const engine = host.suggestionEngine;
      const workspaceRoot = host.runtime.workspaceRoot;
      const collector = host.workspaceFileCollector;
      const startupController = new AbortController();
      host.startupSuggestionController = startupController;
      host.isStartupSuggestion = true;
      host.pendingSuggestion = (async () => {
        try {
          const [gitStatus, recentCommits] = await runWithConcurrency<string | undefined>([
            {
              label: 'git_status',
              run: () => readSharedGitStatus(host.runtime, workspaceRoot, {
                signal: host.runtimeResourceShutdownController?.signal,
              }),
            },
            {
              label: 'git_log',
              run: () => execFileAsync('git', ['log', '--oneline', '-5'], {
                cwd: workspaceRoot,
                encoding: 'utf8',
                signal: host.runtimeResourceShutdownController?.signal,
              })
                .then(({ stdout }) => String(stdout || '').trim() || undefined)
                .catch(() => undefined),
            },
          ], host.getParallelismLimit());
          if (startupController.signal.aborted) {
            return;
          }
          const recentFiles = collector.getCachedFiles().slice(0, 20);
          await engine.generateFromProjectContext({
            gitStatus,
            recentCommits,
            recentFiles,
          }, { signal: startupController.signal });
        } finally {
          if (host.startupSuggestionController === startupController) {
            host.startupSuggestionController = null;
          }
        }
      })();
      host.persistentInput.setPendingSuggestion(host.pendingSuggestion);
      host.inkRenderer?.setPendingSuggestion?.(host.pendingSuggestion);
    }

    // Install exit signal handlers to stop queue processing immediately on SIGINT/SIGTERM
    host.installExitSignalHandlers();
    host.dreamEngine?.start?.();
    void host.dreamEngine?.getUnreviewedDigest?.()
      .then((digest: { count: number } | null) => {
        if (digest && digest.count > 0) {
          host.inkRenderer?.setDreamDigestCount?.(digest.count);
        }
      })
      .catch(() => {});

    // Show prompt immediately - don't wait for init
    await host.runInteractiveLoop();

    // Clean up signal handlers
    host.removeExitSignalHandlers();
  }

export function installAgentExitSignalHandlers(host: AgentLifecycleHost): void {
    if (host.exitSignalHandlersInstalled) return;
    host.exitSignalHandlersInstalled = true;

    const handleExitSignal = () => {
      if (host.shouldExit) {
        // Second signal - force immediate exit. process.exit skips the async
        // shutdown path, so detached background children must be signalled here.
        console.log(formatForceExit());
        callResourceCleanupSync(() => host.backgroundProcessRegistry?.killAllSync());
        process.exit(0);
      }
      host.shouldExit = true;
      host.runtimeResourceShutdownController?.abort();
      console.log(formatExitCleanup());
      host.clearAllQueuesAndAbort();
    };

    host.exitSignalHandler = handleExitSignal;
    process.on('SIGINT', handleExitSignal);
    process.on('SIGTERM', handleExitSignal);
  }

export function removeAgentExitSignalHandlers(host: AgentLifecycleHost): void {
    const handleExitSignal = host.exitSignalHandler;
    if (handleExitSignal) {
      process.off('SIGINT', handleExitSignal);
      process.off('SIGTERM', handleExitSignal);
      host.exitSignalHandler = null;
    }
    host.exitSignalHandlersInstalled = false;
  }

function abortAgentRuntimeWork(host: AgentLifecycleHost): void {
    // Clear pending instruction queues
    callResourceCleanupSync(() => {
      host.pendingInkInstructions.length = 0;
    });
    callResourceCleanupSync(() => host.inkRenderer?.clearQueue());
    // Clear persistent input queue
    callResourceCleanupSync(() => {
      while (host.persistentInput?.hasQueued?.()) {
        host.persistentInput.dequeue();
      }
    });

    // Abort any active abort controllers to stop current work
    const activeAbortController = host.activeAbortController;
    host.activeAbortController = null;
    callResourceCleanupSync(() => activeAbortController?.abort());
    const currentInkAbortController = host.currentInkAbortController;
    host.currentInkAbortController = null;
    callResourceCleanupSync(() => currentInkAbortController?.abort());
    const turnMemoryReflectionAbortController = host.turnMemoryReflectionAbortController;
    host.turnMemoryReflectionAbortController = null;
    callResourceCleanupSync(() => turnMemoryReflectionAbortController?.abort());
    const startupSuggestionController = host.startupSuggestionController as AbortController | null | undefined;
    host.startupSuggestionController = null;
    host.isStartupSuggestion = false;
    callResourceCleanupSync(() => startupSuggestionController?.abort());
    callResourceCleanupSync(() => host.shellSuggestionProvider?.abort());
    callResourceCleanupSync(() => host.suggestionEngine?.cancel());
    host.pendingSuggestion = null;
    callResourceCleanupSync(() => host.persistentInput?.setPendingSuggestion?.(undefined));
    callResourceCleanupSync(() => host.inkRenderer?.setPendingSuggestion?.(undefined));

    // Resolve any pending ink instruction resolver to unblock the loop
    const instructionResolver = host.inkInstructionResolver;
    host.inkInstructionResolver = null;
    callResourceCleanupSync(instructionResolver ?? undefined);
  }

export function clearAgentQueuesAndAbort(host: AgentLifecycleHost): void {
    abortAgentRuntimeWork(host);

    // Stop any active team processes
    if (host.teamManager) {
      host.teamManager.shutdown().catch(() => {});
    }
    if (host.swarmManager) {
      host.swarmManager.shutdown().catch(() => {});
    }
  }

export function requestAgentExit(host: AgentLifecycleHost): void {
    host.shouldExit = true;
    host.runtimeResourceShutdownController?.abort();
    host.clearAllQueuesAndAbort();
  }

function callResourceCleanup(action: () => unknown): Promise<unknown> {
    try {
      return Promise.resolve(action());
    } catch (error) {
      return Promise.reject(error);
    }
  }

function callResourceCleanupSync(action: (() => unknown) | undefined): void {
    try {
      action?.();
    } catch {
      // Cleanup remains best-effort so one faulty resource cannot skip the rest.
    }
  }

/**
 * Release process-scoped resources without finalizing the current session.
 * Session hooks, telemetry endSession, and SessionManager.closeSession belong
 * to the outer lifecycle boundary and must not be duplicated here.
 */
export async function shutdownAgentRuntimeResources(host: AgentLifecycleHost): Promise<void> {
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(resolve, RUNTIME_RESOURCE_SHUTDOWN_TIMEOUT_MS);
    });

    try {
      abortAgentRuntimeWork(host);
      removeAgentExitSignalHandlers(host);

      callResourceCleanupSync(() => host.stopStatusUpdates?.());
      callResourceCleanupSync(host.persistentConsoleBridgeCleanup ?? undefined);
      host.persistentConsoleBridgeCleanup = null;
      callResourceCleanupSync(host.announcementUnsubscribe ?? undefined);
      host.announcementUnsubscribe = null;
      callResourceCleanupSync(() => host.feedbackSurvey?.dispose());
      callResourceCleanupSync(host.teamActivityUnsubscribe ?? undefined);
      host.teamActivityUnsubscribe = null;
      callResourceCleanupSync(host.swarmUnsubscribe ?? undefined);
      host.swarmUnsubscribe = null;
      callResourceCleanupSync(() => host.dreamEngine?.dispose?.());
      callResourceCleanupSync(host.goalActivityUnsubscribe ?? undefined);
      host.goalActivityUnsubscribe = null;
      callResourceCleanupSync(host.workspaceFilesUnsubscribe ?? undefined);
      host.workspaceFilesUnsubscribe = null;
      callResourceCleanupSync(() => host.workspaceFileCollector?.dispose?.());

      callResourceCleanupSync(() => host.repeatManager?.shutdown());
      callResourceCleanupSync(() => stopMobileRelay());
      host.persistentInputActiveTurn = false;
      callResourceCleanupSync(() => host.persistentInput?.dispose?.());
      // Protocol transports own stdin across replacement agent sessions.
      if (!host.runtime?.isRpcMode) {
        callResourceCleanupSync(() => process.stdin.pause());
      }

      const cleanupTasks: Promise<unknown>[] = [];
      cleanupTasks.push(callResourceCleanup(async () => {
        await host.extensionReloadController?.stop();
        extensionRuntimeHost.setNotifier(null);
        await extensionRuntimeHost.deactivateAll();
      }));
      if (host.repositoryReadiness) cleanupTasks.push(callResourceCleanup(() => host.repositoryReadiness.stop()));
      if (host.ui) {
        const ui = host.ui;
        host.ui = null;
        host.inkRenderer = null;
        if (host.runtime) host.runtime.inkRenderer = undefined;
        cleanupTasks.push(callResourceCleanup(() => ui.stop()));
      } else {
        cleanupTasks.push(callResourceCleanup(() => host.cleanupUI?.(false)));
      }
      callResourceCleanupSync(() => host.runtime?.spinner?.stop?.());
      if (host.runtime) host.runtime.spinner = undefined;

      const heartbeat = host.activeAgentHeartbeat;
      host.activeAgentHeartbeat = null;

      if (heartbeat) cleanupTasks.push(callResourceCleanup(() => heartbeat.stop()));
      if (host.peerRuntime) {
        const peers = host.peerRuntime;
        host.peerRuntime = undefined;
        cleanupTasks.push(callResourceCleanup(() => peers.close()));
      }
      if (host.teamManager) cleanupTasks.push(callResourceCleanup(() => host.teamManager.shutdown()));
      if (host.swarmManager) cleanupTasks.push(callResourceCleanup(() => host.swarmManager.shutdown()));
      if (host.mcpManager) cleanupTasks.push(callResourceCleanup(() => host.mcpManager.disconnectAll()));
      if (host.backgroundProcessRegistry) {
        cleanupTasks.push(callResourceCleanup(() => host.backgroundProcessRegistry.killAll(BACKGROUND_PROCESS_KILL_GRACE_MS)));
      }
      if (host.initReady) cleanupTasks.push(callResourceCleanup(() => host.initReady));
      if (Array.isArray(host.turnMemoryReflectionQueue)) {
        host.turnMemoryReflectionQueue.length = 0;
      }
      if (host.flushTurnMemoryReflection) {
        cleanupTasks.push(callResourceCleanup(() => host.flushTurnMemoryReflection()));
      }
      if (host.skillsRegistry?.flushCapabilityUsage) {
        cleanupTasks.push(callResourceCleanup(() => host.skillsRegistry.flushCapabilityUsage()));
      }
      const snapshotFlush = host.flushScheduledSessionSnapshot
        ? callResourceCleanup(() => host.flushScheduledSessionSnapshot())
        : Promise.resolve().then(() => {
            if (host.sessionSyncTimer) clearTimeout(host.sessionSyncTimer);
            host.sessionSyncTimer = undefined;
          });
      cleanupTasks.push(snapshotFlush);
      if (host.telemetryManager) {
        cleanupTasks.push(callResourceCleanup(() => host.telemetryManager.shutdown()));
      }

      await Promise.race([Promise.allSettled(cleanupTasks), deadline]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

export async function initializeAgentManagers(host: AgentLifecycleHost): Promise<void> {
    if (host.runtime?.options?.bare === true) {
      await runWithConcurrency([
        { label: 'session_manager', run: async () => host.sessionManager.initialize() },
        { label: 'skills_registry', run: async () => host.skillsRegistry.initialize() },
      ], host.getParallelismLimit());
      return;
    }

    await runWithConcurrency([
      { label: 'session_manager', run: async () => host.sessionManager.initialize() },
      { label: 'project_manager', run: async () => host.projectManager.initialize() },
      { label: 'memory_manager', run: async () => host.memoryManager.initialize() },
      { label: 'skills_registry', run: async () => host.skillsRegistry.initialize() },
      { label: 'hook_manager', run: async () => host.hookManager.initialize() },
    ], host.getParallelismLimit());
  }

export async function performAgentBackgroundInit(
  host: AgentLifecycleHost,
  signal?: AbortSignal,
): Promise<void> {
    try {
      // Phase 1: Parallel manager initialization
      await awaitLifecycleStep(Promise.resolve(host.initializeManagers()), signal);
      if (isRuntimeResourceShutdownStarted(host)) return;
      await host.extensionReloadController?.start();
      if (isRuntimeResourceShutdownStarted(host)) return;
      startupTimeline.mark('managers ready (sessions, memory, skills, hooks)');

      // Fire MCP connections in background (non-blocking, like Claude Code).
      // Servers connect asynchronously; tools become available once ready.
      // Does NOT block the main init pipeline or user prompt.
      if (host.runtime.config.mcp?.enabled !== false) {
        host.mcpStartupCoordinator.markConnectStarted();
        host.mcpReady = host.mcpManager
          .connectAll(host.runtimeMcpServers ?? host.runtime.config.mcp?.servers ?? [])
          .then(() => {
            if (!isRuntimeResourceShutdownStarted(host)) host.syncMcpTools();
          })
          .catch(() => { /* individual server errors already captured by connectAll */ })
          .finally(() => {
            if (!isRuntimeResourceShutdownStarted(host)) {
              host.mcpStartupCoordinator.markSummaryPending();
            }
          });
      }

      // Phase 2: Sequential setup that depends on phase 1

      await awaitLifecycleStep(
        Promise.resolve(host.skillsRegistry.setWorkspace(host.runtime.workspaceRoot)),
        signal,
      );
      if (isRuntimeResourceShutdownStarted(host)) return;
      activateStartupSkill(host);
      if (host.runtime?.options?.bare !== true) {
        host.feedbackManager.startSession();
      }
      const providerSettings = getHostProviderSettings(host);
      const model = host.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
      const providerTelemetryMetadata = buildProviderTelemetryMetadata(providerSettings);
      host.sessionStartedAt = Date.now();
      const [, session] = await awaitLifecycleStep(Promise.all([
        host.resetConversationContext(),
        host.sessionManager.createSession(host.runtime.workspaceRoot, model),
      ]), signal);
      if (isRuntimeResourceShutdownStarted(host)) return;
      syncAgentTerminalTitleName(host);
      await awaitLifecycleStep(startHostActiveAgentHeartbeat(host), signal);
      if (isRuntimeResourceShutdownStarted(host)) return;

      // Inject explicit session bootstrap so the LLM is consciously aware of
      // memories, AGENTS.md, skills, and project context from the first turn.
      if (host.runtime?.options?.bare !== true) {
        await awaitLifecycleStep(Promise.resolve(host.injectSessionBootstrap()), signal);
        if (isRuntimeResourceShutdownStarted(host)) return;
      }

      // Phase 3: Telemetry (no stdout output)
      if (session && host.runtime?.options?.bare !== true) {
        if (isRuntimeResourceShutdownStarted(host)) return;
        await awaitLifecycleStep(host.telemetryManager.startSession(
          session.metadata.sessionId,
          model,
          host.activeProvider,
          host.sessionStartedAt,
          providerTelemetryMetadata,
        ), signal);
      }

      // NOTE: session-start hook is fired in ensureInitComplete() AFTER the
      // prompt closes, so its output doesn't corrupt the readline display.
    } catch (error) {
      if (!(signal?.aborted && error instanceof Error && error.name === 'AbortError')) {
        throw error;
      }
    } finally {
      host.initDone = true;
      startupTimeline.mark('background init done (system prompt, session, bootstrap)');
    }
  }

function describeStartupWait(host: AgentLifecycleHost, waitForMcp = true): string | null {
    if (waitForMcp) {
      const pendingMcp = host.mcpStartupCoordinator?.describePendingConnections?.() ?? null;
      if (pendingMcp) return pendingMcp;
    }
    return startupInitPhase(host) === 'initializing' ? STARTUP_WAIT_STATUS : null;
  }

function waitForMcpFirstTurnDeadline(
  mcpReady: Promise<void>,
  signal?: AbortSignal,
): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const raceParticipants: Promise<boolean>[] = [
      mcpReady.then(() => true, () => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), MCP_FIRST_TURN_DEADLINE_MS);
        timer.unref?.();
      }),
    ];
    if (signal) {
      raceParticipants.push(new Promise<boolean>((resolve) => {
        onAbort = () => resolve(false);
        signal.addEventListener('abort', onAbort, { once: true });
      }));
    }
    return Promise.race(raceParticipants).finally(() => {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    });
  }

interface McpFirstTurnWaitState {
  mcpReady: Promise<void>;
  settled: boolean;
}

const mcpFirstTurnWaits = new WeakMap<AgentLifecycleHost, McpFirstTurnWaitState>();

export interface EnsureAgentMcpToolsReadyOptions {
  showWorkingStatus?: boolean;
}

export interface EnsureAgentInitCompleteOptions {
  waitForMcp?: boolean;
}

async function waitForMcpToolsReadyInternal(
  host: AgentLifecycleHost,
  signal: AbortSignal | undefined,
  statusMode: 'working' | 'status' | 'none',
): Promise<boolean> {
  const mcpReady = host.mcpReady;
  if (!mcpReady || isRuntimeResourceShutdownStarted(host)) {
    return !signal?.aborted;
  }

  let state = mcpFirstTurnWaits.get(host);
  if (!state || state.mcpReady !== mcpReady) {
    state = { mcpReady, settled: false };
    mcpFirstTurnWaits.set(host, state);
  }

  if (state.settled) {
    host.flushMcpStartupSummaryIfPending?.();
    return true;
  }

  const shutdownSignal = host.runtimeResourceShutdownController?.signal;
  const effectiveSignal = signal && shutdownSignal && signal !== shutdownSignal
    ? AbortSignal.any([signal, shutdownSignal])
    : signal ?? shutdownSignal;

  if (effectiveSignal?.aborted) {
    return false;
  }

  const pendingMcp = statusMode === 'none'
    ? null
    : (host.mcpStartupCoordinator?.describePendingConnections?.() ?? null);
  if (pendingMcp) {
    if (statusMode === 'working') {
      host.ui?.setWorking?.(true, pendingMcp);
    } else {
      host.setUIStatus?.(pendingMcp);
    }
  }

  try {
    const completed = await waitForMcpFirstTurnDeadline(mcpReady, effectiveSignal);
    if (!completed || effectiveSignal?.aborted) {
      return false;
    }
    state.settled = true;
    if (!isRuntimeResourceShutdownStarted(host)) {
      host.flushMcpStartupSummaryIfPending?.();
    }
    return true;
  } finally {
    if (statusMode === 'working' && pendingMcp) {
      host.ui?.setWorking?.(false);
    }
  }
}

export async function ensureAgentMcpToolsReady(
  host: AgentLifecycleHost,
  signal?: AbortSignal,
  options: EnsureAgentMcpToolsReadyOptions = {},
): Promise<boolean> {
  return waitForMcpToolsReadyInternal(
    host,
    signal,
    options.showWorkingStatus === true ? 'working' : 'status',
  );
}

/**
 * Startup init is tracked by two host facts so plain test hosts stay simple:
 * `initReady` (pending work the first turn must await) and `initDone`
 * (background init settled). Every reader goes through this derivation.
 */
export type StartupInitPhase = 'notStarted' | 'initializing' | 'awaitingFirstTurn' | 'finalizing' | 'complete';

const initFinalizations = new WeakMap<AgentLifecycleHost, Promise<void>>();

export function startupInitPhase(host: AgentLifecycleHost): StartupInitPhase {
  if (initFinalizations.has(host)) return 'finalizing';
  if (!host.initReady) return host.initDone ? 'complete' : 'notStarted';
  return host.initDone ? 'awaitingFirstTurn' : 'initializing';
}

export async function ensureAgentInitComplete(
  host: AgentLifecycleHost,
  signal?: AbortSignal,
  options: EnsureAgentInitCompleteOptions = {},
): Promise<void> {
  const waitForMcp = options.waitForMcp ?? true;
  const inFlight = initFinalizations.get(host);
  if (inFlight) {
    await inFlight;
    if (waitForMcp) {
      await ensureAgentMcpToolsReady(host, signal, { showWorkingStatus: true });
    }
    return;
  }
  if (!host.initReady) {
    if (waitForMcp) {
      await ensureAgentMcpToolsReady(host, signal, { showWorkingStatus: true });
    }
    return;
  }
  const finalization = finalizeAgentInit(host, signal, waitForMcp).finally(() => {
    initFinalizations.delete(host);
  });
  initFinalizations.set(host, finalization);
  await finalization;
}

async function finalizeAgentInit(
  host: AgentLifecycleHost,
  signal?: AbortSignal,
  waitForMcp = true,
): Promise<void> {
    let waitStatus = describeStartupWait(host, waitForMcp);
    if (waitStatus) host.ui?.setWorking?.(true, waitStatus);
    try {
      await awaitLifecycleStep(host.initReady, signal);
      host.initReady = null;
      if (isRuntimeResourceShutdownStarted(host)) return;

      // Connection starts while the user is typing. The first tool-capable request gets
      // a short window to see the final tool set; a server that is still silent
      // after that registers later through syncMcpTools instead of holding the turn.
      if (waitForMcp && host.mcpReady) {
        const pendingMcp = host.mcpStartupCoordinator?.describePendingConnections?.() ?? null;
        if (pendingMcp && pendingMcp !== waitStatus) {
          waitStatus = pendingMcp;
          host.ui?.setWorking?.(true, waitStatus);
        }
        const mcpReadyOk = await waitForMcpToolsReadyInternal(host, signal, 'none');
        if (!mcpReadyOk) return;
      } else {
        host.flushMcpStartupSummaryIfPending?.();
      }
      if (isRuntimeResourceShutdownStarted(host)) return;

      // Fire session-start hook now that the prompt is closed and stdout is clean
      const session = host.sessionManager.getCurrentSession();
      if (host.runtime?.options?.bare !== true) {
        const sessionStartHookResults = await awaitLifecycleStep(host.hookManager.executeHooks('session-start', {
          sessionId: session?.metadata.sessionId,
          sessionType: host.initSessionType === 'resume' ? 'resume' : 'startup',
        }), signal);
        if (Array.isArray(sessionStartHookResults) && sessionStartHookResults.length > 0) {
          invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
        }
      }
    } catch (error) {
      if (signal?.aborted && error instanceof Error && error.name === 'AbortError') return;
      throw error;
    } finally {
      if (waitStatus) host.ui?.setWorking?.(false);
      const gate = startupTimeline.mark('first turn released');
      writeAutohandDebugLine(`[DEBUG] first turn waited ${Math.round(gate.delta)} ms on startup init`, host.writeDebugLine?.bind(host));
      if (isStartupTimingEnabled() && gate.delta >= 1_000) {
        host.inkRenderer?.addNotification?.(`Startup timing: the first turn waited ${Math.round(gate.delta)} ms for background init (${waitStatus ?? 'init'}).`);
      }
    }
  }

function createLifecycleAbortError(): Error {
    const error = new Error('Agent initialization aborted');
    error.name = 'AbortError';
    return error;
  }

function awaitLifecycleStep<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return task;
    if (signal.aborted) {
      void task.catch(() => {});
      return Promise.reject(createLifecycleAbortError());
    }

    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(createLifecycleAbortError());
      signal.addEventListener('abort', onAbort, { once: true });
      task.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', onAbort);
      });
    });
  }

interface CommandFinalizationDeadline {
  readonly hardSignal: AbortSignal;
  readonly hookSignal: AbortSignal;
  readonly started: boolean;
  readonly expired: boolean;
  start(): void;
  dispose(): void;
}

async function waitForComputerControlTools(
  host: AgentLifecycleHost,
  instruction: string,
): Promise<void> {
  if (!matchesComputerControlIntent(instruction)) return;
  if (!host.mcpManager?.waitForServerSettlement) return;

  const serverName = resolveComputerUseMcpServerName(
    host.runtimeMcpServers ?? host.runtime.config.mcp?.servers,
  );
  const status = await host.mcpManager.waitForServerSettlement(
    serverName,
    {
      timeoutMs: COMPUTER_CONTROL_FIRST_TURN_DEADLINE_MS,
      signal: host.runtimeResourceShutdownController?.signal,
    },
  );
  if (status === 'connected' && !isRuntimeResourceShutdownStarted(host)) {
    host.syncMcpTools();
  }
}

function createCommandFinalizationDeadline(
  lifecycleSignal?: AbortSignal,
): CommandFinalizationDeadline {
    const hookController = new AbortController();
    const hardController = new AbortController();
    let started = false;
    let hookTimer: ReturnType<typeof setTimeout> | undefined;
    let hardTimer: ReturnType<typeof setTimeout> | undefined;

    const start = (): void => {
      if (started) return;
      started = true;
      hookTimer = setTimeout(
        () => hookController.abort(createLifecycleAbortError()),
        Math.max(0, COMMAND_FINALIZATION_TIMEOUT_MS - COMMAND_HOOK_KILL_GRACE_PERIOD_MS),
      );
      hardTimer = setTimeout(
        () => hardController.abort(createLifecycleAbortError()),
        COMMAND_FINALIZATION_TIMEOUT_MS,
      );
      hookTimer.unref?.();
      hardTimer.unref?.();
    };

    if (lifecycleSignal?.aborted) {
      start();
    } else {
      lifecycleSignal?.addEventListener('abort', start, { once: true });
    }

    return {
      get hardSignal() {
        return hardController.signal;
      },
      get hookSignal() {
        return hookController.signal;
      },
      get started() {
        return started;
      },
      get expired() {
        return hardController.signal.aborted;
      },
      start,
      dispose: () => {
        lifecycleSignal?.removeEventListener('abort', start);
        if (hookTimer) clearTimeout(hookTimer);
        if (hardTimer) clearTimeout(hardTimer);
      },
    };
  }

export async function initializeAgentForRPC(
  host: AgentLifecycleHost,
  signal?: AbortSignal,
  existingSessionId?: string,
): Promise<void> {
    rpcStartupRestoredSessions.delete(host);
    // Initialize managers in parallel for faster startup
    await awaitLifecycleStep(Promise.resolve(host.initializeManagers()), signal);
    // Start MCP connections concurrently with the remaining initialization.
    if (host.runtime.config.mcp?.enabled !== false) {
      host.mcpReady = host.mcpManager
        .connectAll(host.runtimeMcpServers ?? host.runtime.config.mcp?.servers ?? [])
        .then(() => { host.syncMcpTools(); })
        .catch(() => {})
        .finally(() => {
          host.mcpStartupCoordinator.markSummaryPending();
        });
    }
    // These must run sequentially after the parallel init
    await awaitLifecycleStep(
      Promise.resolve(existingSessionId
        ? host.skillsRegistry.setWorkspace(host.runtime.workspaceRoot, { createIdentity: false })
        : host.skillsRegistry.setWorkspace(host.runtime.workspaceRoot)),
      signal,
    );
    const providerSettings = getHostProviderSettings(host);
    const configuredModel = host.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
    const providerTelemetryMetadata = buildProviderTelemetryMetadata(providerSettings);
    host.sessionStartedAt = Date.now();
    const [, session] = await awaitLifecycleStep(Promise.all([
      existingSessionId ? Promise.resolve() : host.resetConversationContext(),
      existingSessionId
        ? host.sessionManager.loadSession(existingSessionId)
        : host.sessionManager.createSession(host.runtime.workspaceRoot, configuredModel),
    ]), signal);
    const model = session?.metadata?.model ?? configuredModel;
    if (existingSessionId) {
      await awaitLifecycleStep(restoreAgentSessionState(host, session), signal);
      rpcStartupRestoredSessions.set(host, session.metadata.sessionId);
    }
    await awaitLifecycleStep(startHostActiveAgentHeartbeat(host), signal);

    if (!existingSessionId) await awaitLifecycleStep(Promise.resolve(host.injectSessionBootstrap()), signal);

    // Do not acknowledge initialization until the first RPC/command turn can
    // advertise every successfully connected MCP tool.
    if (host.mcpReady) {
      await awaitLifecycleStep(host.mcpReady, signal);
    }

    // Start telemetry session
    if (session) {
      await awaitLifecycleStep(host.telemetryManager.startSession(
        session.metadata.sessionId,
        model,
        host.activeProvider,
        host.sessionStartedAt,
        providerTelemetryMetadata
      ), signal);
    }

    // Fire session-start hook
    const sessionStartHookResults = await awaitLifecycleStep(host.hookManager.executeHooks('session-start', {
      sessionId: session?.metadata.sessionId,
      sessionType: existingSessionId ? 'resume' : 'startup',
    }), signal);
    if (Array.isArray(sessionStartHookResults) && sessionStartHookResults.length > 0) {
      invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
    }

    const dreamDisabledByMode =
      host.runtime?.options?.bare === true
      || host.runtime?.options?.ephemeral === true
      || host.runtime?.options?.daemon === false;
    if (!dreamDisabledByMode) {
      host.dreamEngine?.start?.();
    }
  }

/**
 * Checks the run's final answer against the output schema. A first failure
 * gets one repair turn that only asks for the corrected document; a second
 * failure ends the run with the violations as its error.
 */
async function enforceCommandOutputSchema(
  host: AgentLifecycleHost,
  spec: OutputSchemaSpec,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  let check = checkOutputAgainstSchema(host.lastEmittedMessage, spec);
  if (!check.ok) {
    const repaired = await awaitLifecycleStep(
      Promise.resolve(host.runInstruction(buildOutputSchemaRepairInstruction(check.errors), { signal })),
      signal,
    );
    check = repaired ? checkOutputAgainstSchema(host.lastEmittedMessage, spec) : check;
  }
  if (check.ok && check.json !== undefined) {
    host.emitCommandOutput?.({ type: 'message', content: check.json });
    return true;
  }
  host.emitCommandOutput?.({
    type: 'error',
    content: `The final response did not match the output schema (${spec.path}):\n${check.errors.map((error) => `- ${error}`).join('\n')}`,
  });
  return false;
}

export async function runAgentCommandMode(
  host: AgentLifecycleHost,
  instruction: string,
  commandOptions: AbortSignal | RunAgentCommandModeOptions = {},
): Promise<boolean> {
    await applyStartupProviderDefaultsToHost(host);

    const options = 'aborted' in commandOptions
      ? { signal: commandOptions }
      : commandOptions;
    const signal = options.signal;
    const previousCommandMode = host.runtime.isCommandMode;
    const previousUseInkRenderer = host.useInkRenderer;
    let initialized = false;
    let succeeded = false;
    let completedNormally = false;
    let executionFailed = false;
    let turnStartedAt: number | null = null;
    let stopHookFired = false;
    const finalizationDeadline = createCommandFinalizationDeadline(signal);
    host.runtime.isCommandMode = true;
    host.useInkRenderer = false;

    const executeCommandHook = (
      event: 'stop' | 'session-end',
      payload: Record<string, unknown>,
    ): Promise<unknown> => {
      if (signal || finalizationDeadline.started) {
        return host.hookManager.executeHooks(event, payload, {
          signal: finalizationDeadline.hookSignal,
          killGracePeriodMs: COMMAND_HOOK_KILL_GRACE_PERIOD_MS,
        });
      }
      return host.hookManager.executeHooks(event, payload);
    };

    const awaitFinalizationStep = <T>(task: Promise<T>): Promise<T> => (
      awaitLifecycleStep(task, finalizationDeadline.hardSignal)
    );

    const finalizeCommandTurn = async (): Promise<void> => {
      if (turnStartedAt === null || stopHookFired) return;
      stopHookFired = true;

      let finalizationError: unknown;
      let sessionId: string | undefined;
      let snapshot: { tokensUsed?: number; tokensUsageStatus?: string } | undefined;
      try {
        sessionId = host.sessionManager.getCurrentSession()?.metadata.sessionId;
      } catch (error) {
        finalizationError = error;
      }
      try {
        snapshot = host.getStatusSnapshot();
      } catch (error) {
        finalizationError ??= error;
      }
      try {
        await awaitFinalizationStep(executeCommandHook('stop', {
          sessionId,
          turnDuration: Date.now() - turnStartedAt,
          ...(host.lastTurnOutcome ? { turnOutcome: host.lastTurnOutcome } : {}),
          tokensUsed: snapshot?.tokensUsed ?? 0,
          tokensUsageStatus: snapshot?.tokensUsageStatus ?? 'unavailable',
        }));
      } catch {
        // Stop hooks are best-effort and never change command completion.
      }
      if (finalizationError !== undefined) {
        throw finalizationError;
      }
    };

    try {
      if (signal?.aborted) {
        throw createLifecycleAbortError();
      }
      rpcStartupRestoredSessions.delete(host);
      await awaitLifecycleStep(
        Promise.resolve(host.runtime.options.resumeSessionId
          ? host.initializeForRPC(signal, host.runtime.options.resumeSessionId)
          : host.initializeForRPC(signal)),
        signal,
      );
      initialized = true;

      const startupRestoredSession = rpcStartupRestoredSessions.get(host);
      rpcStartupRestoredSessions.delete(host);
      if (host.runtime.options.resumeSessionId && !(startupRestoredSession === host.runtime.options.resumeSessionId
        && host.sessionManager.getCurrentSession()?.metadata?.sessionId === startupRestoredSession)) {
        await awaitLifecycleStep(host.restoreSessionState(host.runtime.options.resumeSessionId), signal);
      }

      if (options.review) {
        await host.telemetryManager.trackCommand({
          command: 'review',
          subcommand: options.review.request.kind,
          surface: 'cli',
        }).catch(() => {});
      }

      turnStartedAt = Date.now();
      const effectiveInstruction = options.outputSchema && !options.review
        ? `${instruction}\n\n${buildOutputSchemaInstruction(options.outputSchema)}`
        : instruction;
      const executeInstruction = (): Promise<boolean> => awaitLifecycleStep(
        Promise.resolve(host.runInstruction(effectiveInstruction, {
          signal,
          onAutomodeCompletion: options.onAutomodeCompletion,
          ...(options.review ? { echoInTranscript: false } : {}),
        })),
        signal,
      );
      succeeded = options.review
        ? await executeReviewWithLifecycle({
            request: options.review.request,
            surface: options.review.surface,
            sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
            signal,
            hookManager: host.hookManager,
            permissionManager: host.permissionManager,
            execute: executeInstruction,
          })
        : await executeInstruction();

      if (succeeded && options.outputSchema && !options.review) {
        succeeded = await enforceCommandOutputSchema(host, options.outputSchema, signal);
      }

      if (!succeeded) {
        finalizationDeadline.start();
      }
      await finalizeCommandTurn();

      if (signal?.aborted) {
        throw createLifecycleAbortError();
      }

      if (succeeded) {
        if (
          host.runtime.config.ui?.terminalBell === true
          && process.stdout.isTTY
          && !options.review
          && (host.runtime.options.commandOutputFormat ?? 'text') === 'text'
        ) {
          process.stdout.write('\x07');
        }

        if (host.runtime.config.ui?.showCompletionNotification !== false) {
          host.notificationService.notify(
            { body: host.getCompletionNotificationBody(), reason: 'task_complete' },
            host.getNotificationGuards()
          ).catch(() => {});
        }

        if (host.runtime.options.autoCommit) {
          await awaitLifecycleStep(
            Promise.resolve(host.performAutoCommit(signal)),
            signal,
          );
        }
      }
      if (host.runtime.options.dream === true && !signal?.aborted) {
        try {
          await host.dreamEngine?.triggerNow();
        } catch {
          // Dream reflection in command mode is best-effort and must never alter command exit status.
        }
      }
      completedNormally = true;
      return succeeded;
    } catch (error) {
      executionFailed = true;
      finalizationDeadline.start();
      if (signal?.aborted && error instanceof Error && error.name === 'AbortError') {
        return false;
      }
      throw error;
    } finally {
      try {
        const commandCompleted = completedNormally && succeeded;
        let finalizationError: unknown;
        if (initialized) {
          try {
            await finalizeCommandTurn();
          } catch (error) {
            finalizationError = error;
          }

        }

        if (!options.keepAlive) {
          try {
            await awaitFinalizationStep(Promise.resolve(host.shutdown({
              sessionEndReason: commandCompleted ? 'exit' : 'error',
              telemetryReason: commandCompleted ? 'completed' : 'crashed',
              showSessionSummary: false,
            })));
          } catch (error) {
            finalizationError ??= error;
          }
        }

        if (
          finalizationError !== undefined
          && !executionFailed
          && !finalizationDeadline.expired
        ) {
          throw finalizationError;
        }
      } finally {
        finalizationDeadline.dispose();
        host.runtime.isCommandMode = previousCommandMode;
        host.useInkRenderer = previousUseInkRenderer;
      }
    }
  }

async function restoreHostGoalCheckpoint(host: AgentLifecycleHost, sessionId: string): Promise<void> {
  if (typeof host.runtime?.workspaceRoot !== 'string' || !sessionId) return;
  const manager: GoalManager = host.goalActivityManager?.restoreSessionCheckpoint ? host.goalActivityManager : new GoalManager(host.runtime.workspaceRoot, {
    sessionId, ...goalManagerContinuityOptions(host.runtime.goalContinuity),
  });
  const restored = await manager.restoreSessionCheckpoint();
  if (!restored.ok) throw new Error(restored.message ?? 'Goal checkpoint recovery was refused.');
}

export interface RestoreAgentSessionOptions {
  preserveVisibleMessages?: boolean;
}

export async function restoreAgentSessionState(host: AgentLifecycleHost, sessionOrId: string | Session, options: RestoreAgentSessionOptions = {}) {
    resetSessionGitSnapshot(host.runtime);
    const session = typeof sessionOrId === 'string'
      ? await host.sessionManager.loadSession(sessionOrId)
      : sessionOrId;

    if (typeof host.runtime?.workspaceRoot === 'string') {
      await host.skillsRegistry?.setWorkspace?.(host.runtime.workspaceRoot, { createIdentity: false });
    }
    const restoredSessionId = session.metadata?.sessionId ?? (typeof sessionOrId === 'string' ? sessionOrId : undefined);
    if (restoredSessionId) await restoreHostGoalCheckpoint(host, restoredSessionId);
    await host.resetConversationContext();
    await host.injectSessionBootstrap();
    const messages: import('../../session/types.js').SessionMessage[] = session.getMessages();
    let checkpoint = -1;
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'system' && messages[index]._meta?.contextCompaction === true) {
        checkpoint = index;
        break;
      }
    }
    const activeMessages = checkpoint >= 0 ? messages.slice(checkpoint) : messages;
    host.restoredChatMessages = buildSessionChatLog(activeMessages);
    for (const msg of activeMessages) {
      if (msg.role === 'system') {
        if (!msg.content.startsWith('You are Autohand')) {
          host.conversation.addSystemNote(msg.content);
        }
      } else {
        let convertedToolCalls: LLMToolCall[] | undefined;
        const sessionToolCalls = (msg as any).toolCalls;
        if (sessionToolCalls && Array.isArray(sessionToolCalls)) {
          convertedToolCalls = sessionToolCalls.map((tc: any) => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.tool || tc.function?.name || 'unknown',
              arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {})
            }
          }));
        }

        host.conversation.addMessage({
          role: msg.role,
          content: msg.content,
          name: msg.name,
          tool_calls: convertedToolCalls,
          tool_call_id: (msg as any).tool_call_id
        });
        if (msg.role === 'user') {
          const restoredTurn = host.conversation.getLastTurn?.();
          if (restoredTurn) restoredTurn.undoUnavailable = 'File undo history is unavailable for this restored conversation turn';
        }
      }
    }

    await host.injectProjectKnowledge();
    host.updateContextUsage(host.conversation.history());
    if (host.inkRenderer?.setChatMessages) {
      const visibleMessages = options.preserveVisibleMessages
        ? host.inkRenderer.getState?.().chatMessages ?? []
        : [];
      host.inkRenderer.setChatMessages([...host.restoredChatMessages, ...visibleMessages]);
    }
    if (host.goalActivityManager?.getSessionSnapshot) {
      host.goalActivitySnapshot = await host.goalActivityManager.getSessionSnapshot();
      host.inkRenderer?.setGoalActivity?.(host.goalActivitySnapshot);
    }
    return session;
  }

export async function attachAgentSession(
  host: AgentLifecycleHost,
  sessionId: string
): Promise<{ sessionId: string; model: string; workspaceRoot: string; messageCount: number }> {
    await host.initializeManagers();
    const session = await host.restoreSessionState(sessionId);
    host.sessionStartedAt = Date.now();
    const providerSettings = getHostProviderSettings(host);
    await startHostActiveAgentHeartbeat(host);

    await host.telemetryManager.startSession(
      sessionId,
      session.metadata.model,
      host.activeProvider,
      host.sessionStartedAt,
      buildProviderTelemetryMetadata(providerSettings)
    );

    return {
      sessionId: session.metadata.sessionId,
      model: session.metadata.model,
      workspaceRoot: session.metadata.projectPath,
      messageCount: session.getMessages().length,
    };
  }

export async function resumeAgentSession(host: AgentLifecycleHost, sessionId: string): Promise<void> {
    host.installExitSignalHandlers();
    try {
      await initializeInteractiveComposer(host);
      if (host.useInkRenderer && host.inkRenderer) host.setComposerIdle();

      await host.initializeManagers();
      if (host.shouldExit || isRuntimeResourceShutdownStarted(host)) return;
      void host.workspaceFileCollector?.collectWorkspaceFiles?.().catch(() => {});

      // Prepare MCP startup coordinator so auto-connect servers are identified
      // before the interactive loop begins (mirrors runAgentInteractive).
      host.mcpStartupCoordinator.prepareForInteractiveStartup();

      if (host.mcpManager && host.runtime.config.mcp?.enabled !== false) {
        try {
          host.mcpStartupCoordinator.markConnectStarted();
          host.mcpReady = host.mcpManager
            .connectAll(host.runtimeMcpServers ?? host.runtime.config.mcp?.servers ?? [])
            .then(() => { if (!isRuntimeResourceShutdownStarted(host)) host.syncMcpTools(); })
            .catch(() => { /* individual server errors already captured by connectAll */ })
            .finally(() => { if (!isRuntimeResourceShutdownStarted(host)) host.mcpStartupCoordinator.markSummaryPending(); });
        } catch {
          // A failed optional handshake must not prevent restoring the conversation.
        }
      }

      // The interactive loop starts only after restoration. Fresh-session background
      // initialization would clear that history and create an unwanted second session.
      host.initDone = true;
      host.initReady = Promise.resolve();
      host.initSessionType = 'resume';

      try {
        const session = await host.restoreSessionState(sessionId, { preserveVisibleMessages: true });
        if (host.shouldExit || isRuntimeResourceShutdownStarted(host)) return;
        if (host.swarmManager?.restore) {
          const restoredSwarm = await host.swarmManager.restore().catch(() => false);
          if (restoredSwarm && host.toolManager) {
            syncSwarmTools(host.toolManager, true);
          }
        }
        host.sessionStartedAt = Date.now();
        const providerSettings = getHostProviderSettings(host);
        await startHostActiveAgentHeartbeat(host);

        console.log(chalk.cyan(`\n📂 Resumed session ${sessionId}`));

        // Start telemetry for resumed session
        await host.telemetryManager.startSession(
          sessionId,
          session.metadata.model,
          host.activeProvider,
          host.sessionStartedAt,
          buildProviderTelemetryMetadata(providerSettings)
        );

        // Start interactive loop
        await host.runInteractiveLoop();
      } catch (error) {
        if (host.shouldExit || isRuntimeResourceShutdownStarted(host)) return;
        console.error(chalk.red(`Failed to resume session: ${(error as Error).message}`));
        await host.telemetryManager.trackError({
          type: 'session_resume_failed',
          message: (error as Error).message,
          context: 'resumeSession'
        });
        // Fallback to new session
        const providerSettings = getHostProviderSettings(host);
        const model = host.runtime?.options?.model ?? providerSettings?.model ?? 'unconfigured';
        host.sessionStartedAt = Date.now();
        const workspaceRoot = host.runtime?.workspaceRoot ?? process.cwd();
        const fallbackSession = await host.sessionManager.createSession(workspaceRoot, model);
        await startHostActiveAgentHeartbeat(host);
        await host.telemetryManager.startSession(
          fallbackSession.metadata.sessionId,
          model,
          host.activeProvider,
          host.sessionStartedAt,
          buildProviderTelemetryMetadata(providerSettings)
        );
        await host.runInteractiveLoop();
      }
    } finally {
      // Clean up signal handlers on success, error, or fallback path.
      // They are re-installed by runAgentInteractive on the next fresh session.
      host.removeExitSignalHandlers();
    }
  }

export function logAgentQueuedProcessingMessage(host: AgentLifecycleHost, instruction: string, remaining = 0): void {
    void host;
    void instruction;
    void remaining;
  }

function pendingQueuedWorkHead(
  host: AgentLifecycleHost,
): SequencedQueuedAgentInstruction | undefined {
  const value = host.pendingInkInstructions[0];
  if (value === undefined) return undefined;
  const queued = unpackQueuedAgentInstruction(value);
  if (queued !== value) host.pendingInkInstructions[0] = queued;
  return queued;
}

function totalQueuedWorkCount(host: AgentLifecycleHost): number {
  return host.pendingInkInstructions.length
    + (host.inkRenderer?.getQueueCount?.() ?? 0)
    + (host.persistentInput?.getQueueLength?.() ?? 0);
}

function dequeueOldestQueuedWork(
  host: AgentLifecycleHost,
): { queued: SequencedQueuedAgentInstruction; remaining: number } | undefined {
  const pending = pendingQueuedWorkHead(host);
  const ink = host.inkRenderer?.peekQueuedInstruction?.();
  const persistent = host.persistentInput?.peek?.();
  const heads = [
    pending ? { source: 'pending' as const, sequence: pending.sequence } : undefined,
    ink ? { source: 'ink' as const, sequence: ink.sequence } : undefined,
    persistent ? { source: 'persistent' as const, sequence: persistent.sequence } : undefined,
  ].filter((head): head is NonNullable<typeof head> => head !== undefined);
  heads.sort((left, right) => left.sequence - right.sequence);

  const oldest = heads[0];
  let queued: SequencedQueuedAgentInstruction | undefined;
  if (oldest?.source === 'pending') {
    const value = host.pendingInkInstructions.shift();
    if (value !== undefined) queued = unpackQueuedAgentInstruction(value);
  } else if (oldest?.source === 'ink') {
    const value = host.inkRenderer.dequeueQueuedInstruction();
    if (value) queued = { ...value };
  } else if (oldest?.source === 'persistent') {
    const value = host.persistentInput.dequeue();
    if (value) queued = { text: value.text, sequence: value.sequence };
  } else if (pending) {
    // Compatibility for test/custom renderers that predate sequenced queue heads.
    const value = host.pendingInkInstructions.shift();
    if (value !== undefined) queued = unpackQueuedAgentInstruction(value);
  } else if (host.inkRenderer?.hasQueuedInstructions?.()) {
    const text = host.inkRenderer.dequeueInstruction();
    if (text) queued = createQueuedAgentInstruction({ text });
  } else if (host.persistentInput?.hasQueued?.()) {
    const value = host.persistentInput.dequeue();
    if (value) {
      queued = typeof value.sequence === 'number'
        ? { text: value.text, sequence: value.sequence }
        : createQueuedAgentInstruction({ text: value.text });
    }
  }

  return queued
    ? { queued, remaining: totalQueuedWorkCount(host) }
    : undefined;
}

async function completeQueuedMobileComposerCommand(
  mobileCommand: QueuedMobileComposerCommand,
  outcome: Parameters<QueuedMobileComposerCommand['completion']>[0],
): Promise<void> {
  try {
    await mobileCommand.completion(outcome);
  } catch {
    // The relay completion callback is best-effort and must not break the CLI loop.
  }
}

async function executeQueuedMobileComposerCommand(
  host: AgentLifecycleHost,
  mobileCommand: QueuedMobileComposerCommand,
): Promise<void> {
  try {
    await host.ensureInitComplete();
    host.flushMcpStartupSummaryIfPending();

    const decision = await validateMobileCommandInvocationForWorkspace(
      mobileCommand.command,
      mobileCommand.args,
      host.runtime.workspaceRoot,
    );
    if (!decision.allowed) {
      await completeQueuedMobileComposerCommand(mobileCommand, {
        status: 'rejected',
        message: decision.reason,
      });
      return;
    }

    let handled: string | null;
    try {
      handled = await host.handleSlashCommand(
        mobileCommand.command,
        [...mobileCommand.args],
      );
    } finally {
      invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
    }
    await completeQueuedMobileComposerCommand(mobileCommand, {
      status: 'completed',
      message: typeof handled === 'string' && handled.trim()
        ? handled
        : `Command ${mobileCommand.command} completed.`,
    });
  } catch (error) {
    await completeQueuedMobileComposerCommand(mobileCommand, {
      status: 'failed',
      message: error instanceof Error ? error.message : 'Command execution failed.',
    });
  }
}

async function initializeInteractiveComposer(host: AgentLifecycleHost): Promise<void> {
    if (host.useInkRenderer && !host.inkRenderer) {
      await host.initializeUI(undefined, undefined, true);
      if (host.restoredChatMessages?.length && host.inkRenderer?.setChatMessages) {
        host.inkRenderer.setChatMessages(host.restoredChatMessages);
        host.restoredChatMessages = [];
      }
      // Set to idle state so the Composer accepts input immediately
      host.setComposerIdle();
      startupTimeline.mark('composer ready');
      if (isStartupTimingEnabled()) {
        host.inkRenderer?.addNotification?.(startupTimeline.format());
      }
      host.inkRenderer?.setPendingSuggestion?.(host.pendingSuggestion ?? undefined);
    }
  }

export async function runAgentInteractiveLoop(host: AgentLifecycleHost): Promise<void> {
    await initializeInteractiveComposer(host);
    const qualityRetries = { attempts: 0 };

    while (true) {
      // Check if we should exit immediately (SIGINT/SIGTERM received)
      if (host.shouldExit) {
        await host.closeSession();
        return;
      }

      try {
        let instruction: string | null = null;
        let echoInTranscript: boolean | undefined;
        let executionPolicy: QueuedInstructionPolicy | undefined;
        let peerReferences: ExecuteAgentInstructionTurnOptions['peerReferences'];
        let postTurnAction: PendingPostTurnAction | undefined;
        let mobileTurn: MobileClaimedTurnContext | undefined;
        let mobileCommand: QueuedMobileComposerCommand | undefined;

        // Check shouldExit again before processing any queued items
        if (host.shouldExit) {
          await host.closeSession();
          return;
        }

        const nextQueuedWork = dequeueOldestQueuedWork(host);
        if (nextQueuedWork) {
          instruction = nextQueuedWork.queued.text ?? null;
          echoInTranscript = nextQueuedWork.queued.echoInTranscript;
          executionPolicy = nextQueuedWork.queued.executionPolicy;
          host.processingInteractiveTurn = Boolean(executionPolicy?.goalId);
          peerReferences = nextQueuedWork.queued.peerReferences;
          postTurnAction = nextQueuedWork.queued.postTurnAction;
          mobileTurn = nextQueuedWork.queued.mobileTurn;
          mobileCommand = nextQueuedWork.queued.mobileCommand;
          if (instruction) {
            if (host.runtime.spinner?.isSpinning) {
              host.runtime.spinner.stop();
              host.lastRenderedStatus = '';
            }
            host.logQueuedProcessingMessage(instruction, nextQueuedWork.remaining);
          }
        }

        if (!instruction && !mobileCommand) {
          if (host.pendingGoalControl) {
            await host.pendingGoalControl;
            continue;
          }
          if (host.persistentInputActiveTurn) {
            host.promptSeedInput = host.persistentInput.getCurrentInput();
            host.persistentInput.stop();
            host.persistentInputActiveTurn = false;
          }
          // If Ink is still active (idle between turns), wait for the next
          // instruction from the Composer instead of stopping the renderer and
          // falling back to readline. This keeps the Composer alive after
          // non-interactive slash commands like /help and /history.
          writeAutohandDebugLine(
            `[DEBUG] Idle check: inkRenderer exists=${!!host.inkRenderer}, isRunning=${host.inkRenderer?.isRunning()}`,
            host.writeDebugLine?.bind(host)
          );
          if (host.inkRenderer?.isRunning()) {
            // Ensure the renderer is in idle (not working) state so the
            // Composer accepts input.
            writeAutohandDebugLine('[DEBUG] Entering idle-wait, setting working=false', host.writeDebugLine?.bind(host));
            host.setComposerIdle();

            // Wait for the user to submit text in the Composer.
            // handleInkSubmittedInstruction resolves host promise when it
            // queues a new instruction.
            writeAutohandDebugLine('[DEBUG] Waiting for resolver...', host.writeDebugLine?.bind(host));
            await new Promise<void>(resolve => {
              host.inkInstructionResolver = resolve;
            });
            writeAutohandDebugLine('[DEBUG] Resolver resolved', host.writeDebugLine?.bind(host));

            // Restart through the sequenced head arbiter. This prevents a
            // submission from another source after wakeup from overtaking the
            // item that originally resolved the wait.
            continue;
          } else {
            // Ink is not running — drain any stale queued instructions and
            // fall back to readline.
            writeAutohandDebugLine('[DEBUG] Ink not running, falling back to readline', host.writeDebugLine?.bind(host));
            if (host.inkRenderer) {
              while (host.inkRenderer.hasQueuedInstructions()) {
                const qi = host.inkRenderer.dequeueQueuedInstruction?.();
                if (qi) {
                  host.pendingInkInstructions.push(qi);
                  continue;
                }
                const text = host.inkRenderer.dequeueInstruction();
                if (text) {
                  host.pendingInkInstructions.push(createQueuedAgentInstruction({ text }));
                }
              }
              writeAutohandDebugLine('[DEBUG] Stopping inkRenderer in fallback path', host.writeDebugLine?.bind(host));
              await host.inkRenderer.stop();
              host.inkRenderer = null;
              host.runtime.inkRenderer = undefined;
              host.inkInstructionResolver = null;
            }
            writeAutohandDebugLine('[DEBUG] Calling promptForInstruction in readline mode', host.writeDebugLine?.bind(host));
            instruction = await host.promptForInstruction();
            peerReferences = host.promptPeerReferences;
            host.promptPeerReferences = undefined;
            writeAutohandDebugLine(`[DEBUG] promptForInstruction returned: ${instruction}`, host.writeDebugLine?.bind(host));
          }
        }

        if (!instruction && !mobileCommand) {
          continue;
        }

        if (mobileCommand) {
          await executeQueuedMobileComposerCommand(host, mobileCommand);
          continue;
        }

        if (!instruction) {
          continue;
        }

        // The user moved on: an unanswered session survey must not linger.
        host.feedbackSurvey?.clear();

        // `~axo` needs the full terminal UI; without it there is no Axo to show.
        if (!mobileTurn && isAxoInput(instruction)) {
          if (!host.inkRenderer?.isRunning()) console.log(chalk.gray('Axo only lives in the full terminal UI.'));
          continue;
        }

        // Handle ! shell commands locally (never send to LLM)
        if (!mobileTurn && isShellCommand(instruction)) {
          const shellCmd = parseShellCommand(instruction);
          await host.executeImmediateShellCommand(shellCmd);
          continue;
        }

        // Ensure background init is complete before processing user input.
        // Slash commands depend on initialized managers too; for example,
        // /skills reads the registry populated during startup.
        // A tool-free greeting can proceed while MCP servers finish connecting.
        const isToolFreeGreeting = isSimpleChatTurn(host, instruction, {
          intent: executionPolicy?.intent,
          mobileTurn,
          echoInTranscript,
          peerReferences,
        });
        await host.ensureInitComplete({ waitForMcp: !isToolFreeGreeting });
        await waitForComputerControlTools(host, instruction);
        host.flushMcpStartupSummaryIfPending();

        // Handle slash commands locally (never send to LLM).
        // The readline path (promptForInstruction) handles slash commands
        // before runInstruction, but instructions from the Ink queue bypass
        // that path. Without host, /help etc. go through the full ReAct loop
        // which sends them to the LLM and leaves the composer frozen.
        if (!mobileTurn && (instruction.startsWith('/') || isWorkflowDiscoveryShortcut(instruction, host.skillsRegistry, host.runtime.options.bare))) {
          if (host.runtime.options.bare && !isLikelyFilePathSlashInput(instruction)) {
            if (host.inkRenderer?.isRunning()) {
              if (!consumeAgentInkSubmittedInstructionEcho(host, instruction)) {
                host.inkRenderer.addUserMessage(instruction);
              }
              host.inkRenderer.addAssistantMessage(BARE_SLASH_COMMANDS_DISABLED_MESSAGE);
            } else {
              console.log(chalk.gray(BARE_SLASH_COMMANDS_DISABLED_MESSAGE));
            }
            if (host.ui || host.inkRenderer) {
              host.setComposerIdle();
              host.clearComposerInput();
              continue;
            }
            continue;
          }

          const parsed = host.parseSlashCommand(instruction);
          const isKnownSlashCommand = host.isSlashCommandSupported(parsed.command);
          if (isKnownSlashCommand || !isLikelyFilePathSlashInput(instruction)) {
            const command = parsed.command;
            const args = parsed.args;

            // /quit and /exit are handled above (line 1795)
            if (command !== '/quit' && command !== '/exit') {
              const isInkRunning = host.inkRenderer?.isRunning();

              // Echo the slash command to the chat log so it's visible.
              // In Ink mode this must stay inside the renderer; raw stdout
              // fights the composer and duplicates the input frame.
              if (isInkRunning) {
                if (!consumeAgentInkSubmittedInstructionEcho(host, instruction)) {
                  host.inkRenderer.addUserMessage(instruction);
                }
              } else if (command !== '/plan') {
                console.log(chalk.white(`\n› ${instruction}`));
              }

              writeAutohandDebugLine(
                `[DEBUG] Before runSlashCommandWithInput: inkRenderer exists=${!!host.inkRenderer}, isRunning=${host.inkRenderer?.isRunning()}`,
                host.writeDebugLine?.bind(host)
              );

              // For /plan in Ink mode, redirect console output to user messages
              // to avoid stdout corruption that freezes the composer.
              let handled: string | null = null;
              try {
                if (command === '/plan' && host.inkRenderer?.isRunning()) {
                  const logBuffer: string[] = [];
                  // The mode controller owns plan/auto/yolo exclusivity; without it
                  // /plan would enable planning while the session stays in auto mode.
                  const planContext = typeof host.setInteractionMode === 'function'
                    ? {
                      getInteractionMode: () => host.getInteractionMode(),
                      setInteractionMode: (mode: InteractionMode) => host.setInteractionMode(mode),
                    }
                    : {};
                  handled = await planCommand(planContext as SlashCommandContext, args.join(' '), {
                    output: (msg: string) => logBuffer.push(msg),
                  });
                  if (logBuffer.length > 0) {
                    host.inkRenderer.addUserMessage(logBuffer.join('\n'));
                  }
                } else {
                  handled = await host.runSlashCommandWithInput(command, args);
                }
              } finally {
                invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
              }

              writeAutohandDebugLine(
                `[DEBUG] After runSlashCommandWithInput: inkRenderer exists=${!!host.inkRenderer}, isRunning=${host.inkRenderer?.isRunning()}`,
                host.writeDebugLine?.bind(host)
              );
              if (handled !== null && !renderAgentSlashCommandResult(host, command, handled)) {
                console.log(formatAgentSlashCommandResultForStdout(command, handled));
              }
              // Ensure the renderer is in idle state so the Composer accepts input
              // after non-interactive slash commands like /help, /clear, /history
              writeAutohandDebugLine(
                `[DEBUG] After slash command output: inkRenderer exists=${!!host.inkRenderer}, isRunning=${host.inkRenderer?.isRunning()}`,
                host.writeDebugLine?.bind(host)
              );
              if (host.ui || host.inkRenderer) {
                // Submission already consumed its text; current input belongs
                // to a later draft or a command prefill.
                host.setComposerIdle();
                // Return to the top of the loop so the idle-wait path can await
                // the next Composer submission without falling through to
                // instruction.startsWith('/') which would throw on null.
                continue;
              } else {
                continue;
              }
            }
          }
        }

        // Handle # trigger for storing memories (never send to LLM).
        // The readline path (promptForInstruction) handles # memory storage,
        // but instructions from the Ink queue bypass that path.
        if (!mobileTurn && instruction.startsWith('#')) {
          const content = instruction.slice(1).trim();
          if (host.inkRenderer) {
            host.modalActive = true;
            host.inkRenderer.pause();
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          try {
            await host.handleMemoryStore(content);
          } finally {
            if (host.inkRenderer) {
              host.modalActive = false;
              await host.inkRenderer.resume();
            }
          }
          continue;
        }

        // Check idle timeout — force logout if session has been idle too long.
        // Must check BEFORE updating lastActivityAt so the idle duration is accurate.
        if (shouldForceAgentIdleLogout(host.runtime, host.lastActivityAt)) {
          await host.forceIdleLogout();
          return;
        }

        // Update activity timestamp on every user interaction
        host.lastActivityAt = Date.now();

        if (!mobileTurn && (instruction.trim() === '/exit' || instruction.trim() === '/quit')) {
          // Fire-and-forget: don't block quit on telemetry
          host.telemetryManager.trackCommand({ command: instruction }).catch(() => {});
          await host.closeSession();
          return;
        }

        // Reset error tracking on successful prompt
        host.lastErrorMessage = null;
        host.consecutiveErrorCount = 0;

        if (!host.runtime.options.bare && !mobileTurn) {
          instruction = await extensionRuntimeHost.applyInputTransforms(instruction, host.runtime.workspaceRoot);
        }

        // Check shouldExit before processing the instruction
        if (host.shouldExit) {
          return;
        }

        host.processingInteractiveTurn = true;
        const turnStartTime = Date.now();
        await autoNameAgentSessionFromInstruction(host, instruction);
        let qualityFailure: GoalQualityFailure | undefined;
        const turnPolicy: RunInstructionOptions | undefined = host.goalActivityManager || host.interactiveAutomodeEnabled
          ? { ...executionPolicy, onQualityFailure: failure => { qualityFailure = failure; } }
          : executionPolicy;
        const turnSucceeded = await executeAgentInstructionTurn(host, instruction, {
          ...(peerReferences?.length ? { peerReferences } : {}),
          ...(turnPolicy ? { executionPolicy: turnPolicy } : {}),
          ...(mobileTurn ? { mobileTurn } : {}),
          ...(echoInTranscript !== undefined ? { echoInTranscript } : {}),
          ...(postTurnAction ? { postTurnAction } : {}),
        });
        if (postTurnAction?.kind === 'publish-research') {
          const consumedAction = postTurnAction;
          postTurnAction = undefined;
          let publicationResult: string | null = null;
          try {
            publicationResult = await host.runPostTurnAction(consumedAction, turnSucceeded);
          } catch {
            publicationResult = [
              'The publication prompt could not be completed. The report remains local.',
              `Recovery: /publish-research ${consumedAction.reportPath}`,
            ].join('\n');
          }
          if (publicationResult && host.inkRenderer?.isRunning()) {
            host.inkRenderer.addAssistantMessage(publicationResult);
          } else if (publicationResult) {
            console.log(renderTerminalMarkdown(publicationResult));
          }
        }
        const goalContinuation = await resolveActiveGoalContinuation(
          {
            runtime: host.runtime,
            notifyUser: host.notifyUser?.bind(host),
            sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
            shouldExit: host.shouldExit,
            interactiveAutomodeEnabled: host.interactiveAutomodeEnabled,
            runtimeResourceShutdownController: host.runtimeResourceShutdownController,
          },
          turnSucceeded,
          qualityRetries,
          qualityFailure,
          host.getResolvedTodoTitles?.(),
        );
        if (goalContinuation && !hasPendingGoalContinuation(host.pendingInkInstructions, goalContinuation.executionPolicy?.goalId)) {
          host.pendingInkInstructions.push(createQueuedAgentInstruction(goalContinuation));
        }
        host.flushMcpStartupSummaryIfPending();

        // Start generating next-step suggestion in background.
        // The promise is awaited in promptForInstruction() with a deadline
        // so the LLM call runs concurrently with hooks/notifications below.
        if (host.suggestionEngine) {
          host.pendingSuggestion = host.suggestionEngine.generate(host.conversation.history());
          host.persistentInput.setPendingSuggestion(host.pendingSuggestion);
          host.inkRenderer?.setPendingSuggestion?.(host.pendingSuggestion);
        }
        void refineAgentSessionTitle(host, host.runtimeResourceShutdownController?.signal);

        // Fire stop hook after turn completes (non-blocking)
        const turnDuration = Date.now() - turnStartTime;
        const session = host.sessionManager.getCurrentSession();
        const snapshot = host.getStatusSnapshot();
        host.hookManager.executeHooks('stop', {
          sessionId: session?.metadata.sessionId,
          turnDuration,
          turnOutcome: host.lastTurnOutcome ?? (turnSucceeded ? 'completed' : 'failed'),
          tokensUsed: snapshot.tokensUsed,
          tokensUsageStatus: snapshot.tokensUsageStatus,
        }).catch(() => {
          // Ignore hook errors - they shouldn't block the user
        });

        // Restore stdin to known state after hook execution
        // Hook commands with shell: true can sometimes leave stdin in unexpected state
        host.ensureStdinReady();

        // Ring terminal bell to notify user (shows badge on terminal tab)
        if (host.runtime.config.ui?.terminalBell === true) {
          process.stdout.write('\x07');
        }

        // Native OS notification for task completion
        if (host.runtime.config.ui?.showCompletionNotification !== false) {
          host.notificationService.notify(
            { body: host.getCompletionNotificationBody(), reason: 'task_complete' },
            host.getNotificationGuards()
          ).catch(() => {});
        }

        host.feedbackManager.recordInteraction();
        host.telemetryManager.recordInteraction();

        const feedbackTrigger = host.feedbackManager.shouldPrompt({
          userMessage: instruction,
          taskCompleted: true
        });

        if (feedbackTrigger) {
          const session = host.sessionManager.getCurrentSession();
          host.feedbackSurvey?.show(feedbackTrigger, session?.metadata.sessionId);
        }

        console.log();
      } catch (error) {
        const errorObj = error as any;
        const isCancel = errorObj.name === 'ExitPromptError' ||
          errorObj.isCanceled ||
          errorObj.message?.includes('canceled') ||
          errorObj.message?.includes('User force closed') ||
          !errorObj.message;

        if (isCancel) {
          host.lastErrorMessage = null;
          host.consecutiveErrorCount = 0;
          continue;
        }

        // TTY/IO errors (errno 5 = EIO, setRawMode failures) are unrecoverable.
        // Exit immediately instead of retrying — the terminal is gone.
        const isTTYError = /setRawMode|errno:\s*\d+|EIO|EPERM/.test(errorObj.message ?? '');
        if (isTTYError) {
          await host.errorLogger.log(error as Error, {
            context: 'Interactive loop (TTY failure)',
            workspace: host.runtime.workspaceRoot
          });
          const session = host.sessionManager.getCurrentSession();
          if (session) {
            session.metadata.status = 'completed';
            await session.save();
          }
          await host.telemetryManager.endSession('completed');
          return;
        }

        const errorMessage = host.getDisplayErrorMessage(error);

        // Track consecutive identical errors to prevent infinite telemetry spam
        if (errorMessage === host.lastErrorMessage) {
          host.consecutiveErrorCount++;
        } else {
          host.lastErrorMessage = errorMessage;
          host.consecutiveErrorCount = 1;
        }

        // Only send telemetry for the first occurrence of a repeated error
        if (host.consecutiveErrorCount <= 1) {
          await host.errorLogger.log(error as Error, {
            context: 'Interactive loop',
            workspace: host.runtime.workspaceRoot
          });

          await host.telemetryManager.trackError({
            type: 'interactive_loop_error',
            message: errorMessage,
            stack: (error as Error).stack,
            context: 'Interactive loop'
          });

          // Auto-report to GitHub (fire-and-forget, non-blocking)
          host.autoReportManager.reportError(error as Error, {
            errorType: 'interactive_loop_error',
            model: host.runtime.options.model ?? getProviderConfig(host.runtime.config, host.activeProvider)?.model,
            provider: host.activeProvider,
            sessionId: host.sessionManager.getCurrentSession()?.metadata.sessionId,
            conversationLength: host.conversation.history().length,
            contextUsagePercent: Math.round((1 - host.contextPercentLeft / 100) * 100),
          }).catch(() => {});
        }

        // Exit if the same error repeats 3 times - it won't fix itself
        if (host.consecutiveErrorCount >= 3) {
          console.error(chalk.red(`\nFatal: "${errorMessage}" repeated ${host.consecutiveErrorCount} times. Exiting.`));
          const session = host.sessionManager.getCurrentSession();
          if (session) {
            session.metadata.status = 'crashed';
            await session.save();
          }
          await host.telemetryManager.endSession('crashed');
          process.exitCode = 1;
          return;
        }

        const session = host.sessionManager.getCurrentSession();
        if (session) {
          session.metadata.status = 'crashed';
          await session.save();
        }

        host.reportInteractiveLoopError(errorMessage);
        console.error(chalk.gray(`Error logged to: ${host.errorLogger.getLogPath()}\n`));

        continue;
      } finally {
        host.processingInteractiveTurn = false;
      }
    }
  }
