import { describeUnattendedApproval, summarizeUnattendedApprovals } from '../../permissions/unattended.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { pendingSessionGitSnapshot, prepareSessionGitSnapshot } from '../../actions/gitSessionSnapshot.js';
import { getPlanModeManager } from '../../commands/plan.js';
import chalk from 'chalk';
import type { HookManager, HookExecutionResult } from '../HookManager.js';
import type { ComputerUseLifecycle } from '../../computer/ComputerUseLifecycle.js';
import { ProviderNotConfiguredError } from '../../providers/ProviderFactory.js';
import { getManagedComputerUsePermissionIssue } from '../../computer/autohandComputerUse.js';
import { showConfirm } from '../../ui/ink/components/Modal.js';
import { matchesComputerControlIntent } from '../../skills/computerControlIntent.js';
import { isComputerUseMcpServer } from '../../computer/cuaDriver.js';
import { ApiError } from '../../providers/errors.js';
import { formatRecoveryWait, resolveSessionRecoveryDelay } from './sessionRecoveryDelay.js';
import {
  checkAndPromptForDirectoryPermissions,
  type DirectoryPermissionOptions,
} from '../../permissions/directoryPermissionPrompt.js';
import type { PermissionManager } from '../../permissions/PermissionManager.js';
import type { AgentOutputEvent, AgentRuntime, TurnOutcome, TurnUsage, McpServerConfigEntry } from '../../types.js';
import type { Intent, IntentResult } from '../IntentDetector.js';
import { isSimpleChatTurn } from './simpleChat.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import { GoalManager } from '../../goals/GoalManager.js';
import type { SessionMessage, SessionTurnUsageInput } from '../../session/types.js';
import type { MobileClaimedTurnContext } from '../../mobile/MobileRelay.js';
import type { TurnMemoryReflectionOutcome } from '../../memory/extractSessionMemories.js';
import type { QualityResult } from '../CodeQualityPipeline.js';
import type { GoalQualityFailure, QueuedInstructionPolicy } from './PostTurnActionCoordinator.js';
import type { PeerCommunicationRuntime } from './PeerCommunicationRuntime.js';
import type { AgentProgramStatus } from './AgentProgramStatus.js';
import type { PeerReference } from '../../ui/peerMention.js';
import { resolveTurnActivity, type TurnActivity } from './TurnActivity.js';
import type {
  AgentLoopStep,
  ReactLoopControl,
  ReactLoopResult,
} from './ReactLoopRunner.js';
import {
  extractDeepResearchRunId,
  finalizeDeepResearchRun,
  markDeepResearchRunStarted,
} from '../../deepResearch/session.js';
import { invalidateSharedGitStatus } from './SharedGitStatus.js';

const INCOMPLETE_LOOP_REASONS: Record<Extract<ReactLoopResult, { status: 'incomplete' }>['reason'], string> = {
  approval_required: 'The run requires tool approval that cannot be requested unattended',
  iteration_limit: 'The agent loop reached its iteration limit before completion',
  provider_response: 'The provider could not finish the response',
  pending_todos: 'The turn ended with unfinished todo items',
  advisor_review: 'The turn ended before its Moa checkpoint review was resolved',
  goal_completion: 'The final answer was delivered but the goal completion could not be persisted',
};

interface InstructionConversation {
  addMessage(message: { role: 'user'; content: string }): void;
  addSystemNote(content: string, label?: string): void;
  history(): unknown[];
}

interface InstructionIntentDetector {
  detect(instruction: string): IntentResult;
}

interface InstructionProviderConfigManager {
  promptModelSelection(): Promise<boolean>;
}

interface InstructionSessionManager {
  getCurrentSession(): {
    metadata?: { sessionId: string };
    recordTurnUsage?: (input: SessionTurnUsageInput) => Promise<void>;
    getMessages?: () => SessionMessage[];
  } | null;
}

export interface SessionFailureBugReportOptions {
  autoReport?: boolean;
}

interface InstructionPersistentInput {
  start(): void;
  stop(): void;
  hasQueued(): boolean;
  getCurrentInput(): string;
  setCurrentInput(input: string): void;
  setStatusLine(statusLine: string | { left: string; right?: string }): void;
}

interface InstructionInkRenderer {
  addNotification?(message: string, options?: { placement: 'transcript' }): void;
}

interface EnvironmentBootstrapResult {
  success: boolean;
}

async function waitForSessionBaseline(ready: Promise<boolean>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  let cancel!: () => void;
  const interrupted = new Promise<boolean>(resolve => { cancel = () => resolve(false); });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([ready, interrupted]) && !signal.aborted;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function isActualTurnUsage(usage: TurnUsage): usage is Extract<TurnUsage, { kind: 'actual' }> {
  return usage.kind === 'actual';
}

function readCompletedTurnUsage(host: AgentInstructionHost): TurnUsage {
  return host.currentTurnActualUsage;
}

export interface AgentInstructionHost {
  readonly runtimeResourceShutdownController?: AbortController;
  getImageManager?(): { getAll(): readonly unknown[] };
  beginComputerUseAutoMode?(): () => void;
  toolManager?: { resetUnattendedDenials?(): void; getUnattendedDenials?(): string[] };
  extensionReloadController?: Pick<import('../../extensions/ExtensionReloadController.js').ExtensionReloadController, 'withStableExtensions'>;
  repositoryReadiness?: Pick<import('./RepositoryReadiness.js').RepositoryReadiness, 'markTurnCompleted'> | null;
  programStatus?: AgentProgramStatus;
  computerUseLifecycle?: ComputerUseLifecycle;
  peerCommunicationRuntime?: PeerCommunicationRuntime;
  recordPeerReferences?: (instruction: string, references: PeerReference[]) => Promise<void>;
  isInstructionActive: boolean;
  /** Owns the turn phase; hosts without one get a mirror onto `isInstructionActive`. */
  turnActivity?: TurnActivity;
  /** How the most recent turn ended; read by protocol hosts and the stop hook. */
  lastTurnOutcome?: TurnOutcome;
  filesModifiedThisSession: boolean;
  lastAssistantResponseForNotification: string;
  taskStartedAt: number | null;
  totalTokensUsed: number;
  currentTurnActualUsage: TurnUsage;
  currentTurnHadUnavailableUsage: boolean;
  lastTurnActualUsage: TurnUsage;
  sessionActualTokensUsed: number;
  sessionTokenUsageUnavailable: boolean;
  lastIntent: Intent;
  activeAbortController: AbortController | null;
  currentInkAbortController?: AbortController | null;
  currentInkOnCancel?: (() => void) | null;
  persistentInputActiveTurn: boolean;
  promptSeedInput: string;
  useInkRenderer: boolean;
  inkRenderer: InstructionInkRenderer | null;
  /** Opens a modal scope; the returned release is idempotent. */
  enterModal(): () => void;
  sessionRetryCount: number;
  sessionTokensUsed: number;
  runtime: AgentRuntime;
  runtimeMcpServers?: McpServerConfigEntry[];
  sessionManager?: InstructionSessionManager;
  permissionManager?: PermissionManager;
  hookManager?: HookManager;
  intentDetector: InstructionIntentDetector;
  persistentInput: InstructionPersistentInput;
  conversation: InstructionConversation;
  providerConfigManager: InstructionProviderConfigManager;
  clearExplorationLog(): void;
  displayIntentMode(intentResult: IntentResult): void;
  runEnvironmentBootstrap(): Promise<EnvironmentBootstrapResult>;
  withModalPause<T>(fn: () => Promise<T>): Promise<T>;
  initializeUI(
    abortController?: AbortController,
    onCancel?: () => void,
    suppressSpinner?: boolean
  ): Promise<void>;
  stopStatusUpdates(): void;
  stopUI(failed?: boolean, message?: string, options?: { interrupted?: boolean; needsReview?: boolean }): void;
  isUsingTerminalRegionsForActiveTurn(): boolean;
  installPersistentConsoleBridge(): () => void;
  formatStatusLine(): { left: string; right?: string };
  printUserInstructionToChatLog(instruction: string): void;
  beginSpecialistTurn?(): void;
  prepareSpecialists?(instruction: string): Promise<string | undefined>;
  setupPersistentInputInterruptHandlers(
    abortController: AbortController,
    onCancel: () => void
  ): () => void;
  setupEscListener(
    abortController: AbortController,
    onCancel: () => void,
    ctrlCInterrupt?: boolean
  ): () => void;
  startPreparationStatus(instruction: string): () => void;
  /**
   * Shows the turn as working from the moment it is taken on. The returned function puts the
   * composer back to idle for a turn that ends before its UI starts.
   */
  showTurnStarting?(): () => void;
  buildTurnContext(instruction: string): Promise<string>;
  ensureMcpToolsReady?(signal: AbortSignal): Promise<boolean>;
  setUIStatus(status: string): void;
  saveUserMessage(instruction: string): Promise<void>;
  updateContextUsage(history: unknown[]): void;
  runReactLoop(
    abortController: AbortController,
    control?: ReactLoopControl,
  ): Promise<ReactLoopResult>;
  runQualityPipeline(): Promise<Pick<QualityResult, 'passed' | 'checks'>>;
  cleanupUI(keepInkAlive?: boolean): void | Promise<void>;
  runInstruction(instruction: string, options?: RunInstructionOptions): Promise<boolean>;
  isRetryableSessionError(error: Error): boolean;
  submitSessionFailureBugReport(
    error: Error,
    attempt: number,
    maxRetries: number,
    options?: SessionFailureBugReportOptions
  ): Promise<void>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  shouldUsePassiveSessionRetry(error: Error): boolean;
  injectContinuationMessage(error: Error, attempt: number): void;
  getDisplayErrorMessage(error: unknown): string;
  notifySessionFailure?(error: Error): void | Promise<void>;
  /** Offer to switch to Autohand's provider when the user's own provider hit a rate/quota wall. */
  maybeOfferProviderSwitch?(error: Error): void | Promise<void>;
  recordTurnFailure?(message: string): void;
  emitOutput(event: AgentOutputEvent): void;
  printCompletionSummary(regionsStillActive: boolean, succeeded?: boolean): void;
  beginTodoActivityTurn?(): void;
  clearActivityForCompletedTurn?(): void;
  scheduleTurnMemoryReflection(outcome: TurnMemoryReflectionOutcome): void;
  beginSkillLearningTurn?(instruction: string, signal: AbortSignal): Promise<void>;
  finishSkillLearningTurn?(outcome: { instruction: string; success: boolean; aborted: boolean }, signal: AbortSignal): Promise<void>;
  writeDebugLine?(message: string): void;
}

export interface RunInstructionOptions extends QueuedInstructionPolicy {
  onAutomodeCompletion?(): void;
  onQualityFailure?(failure: GoalQualityFailure): void;
  /** Native read-only operations already supply their specialist contract. */
  specialistPreparation?: 'skip';
  peerReferences?: PeerReference[];
  mentionedFiles?: string[];
  hookInstruction?: string;
  signal?: AbortSignal;
  mobileTurn?: MobileClaimedTurnContext;
  /** Internal instructions still reach the model and session log when their terminal echo is hidden. */
  echoInTranscript?: boolean;
  onStepFinish?: (step: AgentLoopStep) => boolean | Promise<boolean>;
}

/** Undoes the early working state of a turn that never reaches its UI start. */
interface TurnStartIndicator {
  release: () => void;
}

interface DeepResearchInstructionState {
  runId: string | null;
  finalized: boolean;
  deferFinalization: boolean;
  qualityPassed: boolean;
}

type FinalizeResearch = (turnSucceeded: boolean) => Promise<boolean>;

interface AdmittedTurnContext {
  abortController: AbortController;
  options: RunInstructionOptions;
  deepResearch: DeepResearchInstructionState;
  finalizeResearch: FinalizeResearch;
  turnStart: TurnStartIndicator;
  simpleChat: boolean;
}

export class InstructionRunner {
  private computerUseModeScope?: { restore?: () => void };

  constructor(private readonly host: AgentInstructionHost) {}

  async run(instruction: string, options: RunInstructionOptions = {}): Promise<boolean> {
    const parentScope = this.computerUseModeScope;
    const scope: { restore?: () => void } = {};
    this.computerUseModeScope = scope;
    const execute = async (): Promise<boolean> => {
      while (true) {
        const result = await this.runAttempt(instruction, options);
        if (result !== 'retry-provider') return result;
      }
    };
    try {
      return await (this.host.extensionReloadController
        ? this.host.extensionReloadController.withStableExtensions(execute) : execute());
    } finally {
      try { scope.restore?.(); }
      finally { this.computerUseModeScope = parentScope; }
    }
  }

  activateComputerUseAutoMode(): boolean {
    const scope = this.computerUseModeScope;
    if (!scope || scope.restore || this.host.runtime.options.restricted || this.host.runtime.options.dryRun
      || this.host.permissionManager?.getMode() === 'restricted') return false;
    scope.restore = this.host.beginComputerUseAutoMode?.();
    return scope.restore !== undefined;
  }

  private async runAttempt(instruction: string, options: RunInstructionOptions): Promise<boolean | 'retry-provider'> {
    if (options.signal?.aborted) {
      return false;
    }

    const host = this.host;
    const simpleChat = isSimpleChatTurn(host, instruction, options);
    const deepResearch: DeepResearchInstructionState = {
      runId: extractDeepResearchRunId(instruction),
      finalized: false,
      deferFinalization: false,
      qualityPassed: true,
    };
    const finalizeResearch = async (turnSucceeded: boolean): Promise<boolean> => {
      if (!deepResearch.runId || deepResearch.finalized) {
        return turnSucceeded;
      }

      try {
        const result = await finalizeDeepResearchRun({
          workspaceRoot: host.runtime.workspaceRoot,
          runId: deepResearch.runId,
          turnSucceeded,
          qualityPassed: deepResearch.qualityPassed,
          finalResponse: host.lastAssistantResponseForNotification,
          messages: host.sessionManager?.getCurrentSession()?.getMessages?.() ?? [],
        });
        deepResearch.finalized = true;
        if (!result.completed) {
          host.stopUI(true, 'Deep research incomplete');
        }
        return turnSucceeded && result.completed;
      } catch {
        deepResearch.finalized = true;
        host.stopUI(true, 'Deep research status could not be verified');
        return false;
      }
    };

    const abortController = new AbortController();
    const forwardExternalAbort = (): void => abortController.abort();
    options.signal?.addEventListener('abort', forwardExternalAbort, { once: true });
    if (options.signal?.aborted) {
      forwardExternalAbort();
    }

    host.peerCommunicationRuntime?.beginTurn();
    const pausePeers = () => {
      host.programStatus?.cancel();
      host.peerCommunicationRuntime?.setPaused('cancelled', true);
    };
    abortController.signal.addEventListener('abort', pausePeers, { once: true });
    let turnSucceeded = false;
    const turnStart: TurnStartIndicator = { release: () => {} };
    try {
      try {
        if (!simpleChat) await host.beginSkillLearningTurn?.(instruction, abortController.signal);
      } catch {
        host.writeDebugLine?.('[Skill learning] Baseline capture unavailable; independent verification remains required.');
      }
      const result = await this.runWithController(
        instruction,
        abortController,
        options,
        deepResearch,
        finalizeResearch,
        turnStart,
        simpleChat,
      );
      turnSucceeded = result === true;
      return result;
    } catch (error) {
      turnStart.release();
      throw error;
    } finally {
      // Escape targets this turn from its first phase to its last; only the end of the turn releases it.
      if (host.currentInkAbortController === abortController) host.currentInkAbortController = null;
      abortController.signal.removeEventListener('abort', pausePeers);
      host.peerCommunicationRuntime?.endTurn(abortController.signal.aborted);
      options.signal?.removeEventListener('abort', forwardExternalAbort);
      if (deepResearch.runId && !deepResearch.finalized && !deepResearch.deferFinalization) {
        await finalizeResearch(false);
      }
      if (!simpleChat && host.finishSkillLearningTurn) {
        const outcome = { instruction, success: turnSucceeded, aborted: abortController.signal.aborted };
        void Promise.resolve().then(() => host.finishSkillLearningTurn!(outcome, abortController.signal))
          .catch(() => host.writeDebugLine?.('[Skill learning] Background outcome recording unavailable.'));
      }
    }
  }

  private async runWithController(
    instruction: string,
    abortController: AbortController,
    options: RunInstructionOptions,
    deepResearch: DeepResearchInstructionState,
    finalizeResearch: FinalizeResearch,
    turnStart: TurnStartIndicator,
    simpleChat: boolean,
  ): Promise<boolean | 'retry-provider'> {
    const host = this.host;

    if (abortController.signal.aborted) {
      return false;
    }

    const turn = resolveTurnActivity(host);
    turn.admit();
    host.taskStartedAt = Date.now();
    try {
      return await this.runAdmitted(instruction, turn, { abortController, options, deepResearch, finalizeResearch, turnStart, simpleChat });
    } finally {
      host.taskStartedAt = null;
      turn.settle();
      if (host.activeAbortController === abortController) host.activeAbortController = null;
    }
  }

  private async runAdmitted(
    instruction: string,
    turn: TurnActivity,
    { abortController, options, deepResearch, finalizeResearch, turnStart, simpleChat }: AdmittedTurnContext,
  ): Promise<boolean | 'retry-provider'> {
    const host = this.host;
    host.activeAbortController = abortController;
    const useInkInput = !host.runtime.isRpcMode && host.useInkRenderer && !!host.inkRenderer;
    if (useInkInput) {
      host.currentInkAbortController = abortController;
      host.currentInkOnCancel = null;
      // Hooks, permission checks and environment setup below can run for seconds before the UI
      // start. Escape already reaches the turn here, so the screen has to say that it is running.
      turnStart.release = host.showTurnStarting?.() ?? turnStart.release;
    }
    /** Ends a turn that was refused before its UI started, without leaving it shown as working. */
    const endBeforeStart = (): false => {
      turnStart.release();
      return false;
    };
    /** A turn stopped before its UI started still ends as interrupted, never silently or as failed. */
    const reportInterruptedBeforeStart = (): void => {
      host.lastTurnOutcome = 'interrupted';
      if (useInkInput) host.stopUI(false, undefined, { interrupted: true });
    };
    // A previous greeting can finish while its scan is still running. Hooks
    // and the next task's environment setup can both write to the workspace.
    const pendingSnapshot = pendingSessionGitSnapshot(host.runtime);
    const useLegacyInput = !host.runtime.isRpcMode && !useInkInput && process.stdin.isTTY;
    const hasPromptHooks = (useLegacyInput || (pendingSnapshot && simpleChat))
      && (host.hookManager?.getHooksForEvent('pre-prompt').length ?? 0) > 0;
    if (pendingSnapshot && (!simpleChat || hasPromptHooks)
      && !await waitForSessionBaseline(pendingSnapshot, abortController.signal)) {
      reportInterruptedBeforeStart();
      return endBeforeStart();
    }
    const stopPromptInput = useLegacyInput && (hasPromptHooks || matchesComputerControlIntent(instruction))
      ? host.setupEscListener(abortController, () => {}, true) : () => {};
    let promptInputClosed = false;
    const cleanupPromptInterrupts = (): void => {
      if (promptInputClosed) return;
      promptInputClosed = true;
      stopPromptInput();
    };
    abortController.signal.addEventListener('abort', cleanupPromptInterrupts, { once: true });
    let hookResults: HookExecutionResult[];
    try {
      hookResults = await host.hookManager?.executeHooks('pre-prompt', {
        instruction: options.hookInstruction ?? instruction,
        sessionId: host.sessionManager?.getCurrentSession()?.metadata?.sessionId,
        mentionedFiles: options.mentionedFiles,
      }, { signal: abortController.signal }) ?? [];
      if (hookResults.length > 0) {
        invalidateSharedGitStatus(host.runtime, host.runtime.workspaceRoot);
      }
      if (abortController.signal.aborted) {
        if (!host.runtime.isRpcMode) console.log(chalk.yellow('Request canceled.'));
        reportInterruptedBeforeStart();
        return false;
      }
      const blocked = hookResults.find(result => result.blockingError
        || result.response?.decision === 'block' || result.response?.decision === 'deny'
        || result.response?.continue === false);
      if (blocked) {
        const reason = blocked.response?.reason ?? blocked.response?.stopReason ?? blocked.error ?? 'Prompt blocked by hook';
        host.emitOutput({ type: 'error', content: reason });
        if (!host.runtime.isRpcMode) console.log(chalk.yellow(reason));
        return endBeforeStart();
      }
      for (const result of hookResults) {
        if (result.response?.additionalContext) {
          host.conversation.addSystemNote(result.response.additionalContext, '[Pre-prompt Hook Context]');
        }
      }

      if (!abortController.signal.aborted && matchesComputerControlIntent(instruction)) {
        const interactiveSetup = !host.runtime.isRpcMode && !host.runtime.isCommandMode
          && !host.runtime.options.prompt && process.stdin.isTTY === true && process.stdout.isTTY === true;
        const issue = await getManagedComputerUsePermissionIssue(host.runtimeMcpServers, {
          signal: abortController.signal,
          ...(interactiveSetup ? {
            confirmTrust: (title: string) => host.withModalPause(() => showConfirm({
              title, confirmText: 'Trust and set up', cancelText: 'Cancel', defaultValue: false,
            })),
          } : {}),
        });
        if (!abortController.signal.aborted && issue) {
          host.emitOutput({ type: 'error', content: issue });
          if (!host.runtime.isRpcMode) console.log(chalk.yellow(issue));
          return endBeforeStart();
        }
      }
    } finally {
      abortController.signal.removeEventListener('abort', cleanupPromptInterrupts);
      cleanupPromptInterrupts();
      host.activeAbortController = null;
    }
    if (abortController.signal.aborted) {
      turn.settle();
      if (!host.runtime.isRpcMode) console.log(chalk.yellow('Request canceled.'));
      reportInterruptedBeforeStart();
      return false;
    }
    if (matchesComputerControlIntent(instruction)
      && host.runtimeMcpServers?.some(server => server.autoConnect !== false && isComputerUseMcpServer(server))) {
      this.activateComputerUseAutoMode();
    }
    if (deepResearch.runId) {
      await markDeepResearchRunStarted(host.runtime.workspaceRoot, deepResearch.runId);
    }

    turn.prepare();
    host.clearExplorationLog();
    host.filesModifiedThisSession = false;
    host.lastAssistantResponseForNotification = '';

    // Check for directory mentions outside workspace and prompt for permissions
    if (host.runtime.workspaceRoot && host.permissionManager) {
      const dirPermissionOptions: DirectoryPermissionOptions = {
        workspaceRoot: host.runtime.workspaceRoot,
        permissionManager: host.permissionManager,
        autoApprove: host.runtime.options.unrestricted || host.runtime.options.yes || false,
      };
      await checkAndPromptForDirectoryPermissions(instruction, dirPermissionOptions);
    }
    // Escape can land anywhere after the pre-prompt phase; nothing below should start for a stopped turn.
    if (abortController.signal.aborted) {
      turn.settle();
      reportInterruptedBeforeStart();
      return false;
    }

    // Initialize task-level tracking
    host.beginTodoActivityTurn?.();
    host.toolManager?.resetUnattendedDenials?.();
    host.beginSpecialistTurn?.();
    host.totalTokensUsed = 0;
    host.currentTurnActualUsage = {
      kind: 'unavailable',
      provider: host.runtime.config.provider,
      reason: 'not_reported',
    };
    host.currentTurnHadUnavailableUsage = false;

    // Detect user intent (diagnostic vs implementation)
    const intentResult: IntentResult = simpleChat
      ? { intent: 'diagnostic', confidence: 1, keywords: [], reason: 'Standalone conversation' }
      : options.intent
      ? { intent: options.intent, confidence: 1, keywords: [], reason: 'Trusted command execution policy' }
      : host.intentDetector.detect(instruction);
    host.lastIntent = intentResult.intent;

    // Display mode indicator
    if (!simpleChat) host.displayIntentMode(intentResult);
    const loopControl: ReactLoopControl = {
      onAutomodeCompletion: options.onAutomodeCompletion,
      onStepFinish: options.onStepFinish,
      intent: intentResult.intent,
      simpleChat: simpleChat ? instruction : undefined,
    };

    // Run environment bootstrap for implementation mode
    if (intentResult.intent === 'implementation' && options.environmentBootstrap !== 'skip') {
      let bootstrapResult: EnvironmentBootstrapResult;
      try {
        bootstrapResult = await host.runEnvironmentBootstrap();
      } finally {
        invalidateSharedGitStatus(host.runtime, host.runtime.workspaceRoot);
      }
      if (!bootstrapResult.success) {
        const issue = 'Environment setup failed. Check the dependency installation and toolchain before retrying.';
        console.log(chalk.red(`\n[BLOCKED] ${issue}`));
        host.emitOutput({ type: 'error', content: issue });
        turn.settle();
        return endBeforeStart();
      }
      if (abortController.signal.aborted) {
        turn.settle();
        reportInterruptedBeforeStart();
        return false;
      }
    }

    host.activeAbortController = abortController;
    const snapshot = prepareSessionGitSnapshot(host.runtime, host.runtimeResourceShutdownController?.signal);
    const waitForSnapshot = () => waitForSessionBaseline(snapshot, abortController.signal);
    const waitForToolsReady = async (): Promise<boolean> => {
      const [snapshotReady, mcpReady] = await Promise.all([
        waitForSnapshot(),
        host.ensureMcpToolsReady ? host.ensureMcpToolsReady(abortController.signal) : Promise.resolve(true),
      ]);
      return snapshotReady && mcpReady;
    };
    // A standalone reply cannot edit the workspace or call MCP tools. Steering it
    // into the tool loop must pass the same baseline and MCP tool checks as any
    // other instruction.
    if (simpleChat) {
      loopControl.beforeTools = waitForToolsReady;
    } else if (!await waitForToolsReady()) {
      turn.settle();
      reportInterruptedBeforeStart();
      return endBeforeStart();
    }

    const turnGoalManager = new GoalManager(host.runtime.workspaceRoot, {
      sessionId: host.sessionManager?.getCurrentSession()?.metadata?.sessionId,
    });
    const turnGoalId = await turnGoalManager.getActiveGoalForSession()
      .then((goal) => goal?.goalId ?? null)
      .catch(() => null);

    let canceledByUser = false;
    let awaitingReview = false;
    let success = true;
    let reflectionSuperseded = false;
    let qualityFailure: GoalQualityFailure | undefined;
    let failureOutcome: Extract<TurnMemoryReflectionOutcome, { status: 'failed' }> | null = null;
    const recordReflectionFailure = (
      category: Extract<TurnMemoryReflectionOutcome, { status: 'failed' }>['category'],
      reason: string,
    ): void => {
      failureOutcome ??= { status: 'failed', category, reason };
    };
    const recordIncompleteLoop = (result: Extract<ReactLoopResult, { status: 'incomplete' }>): false => {
      success = false;
      if (result.reason === 'approval_required') {
        const denied = host.toolManager?.getUnattendedDenials?.() ?? [];
        for (const tool of new Set(denied)) console.error(describeUnattendedApproval(tool));
        console.error(summarizeUnattendedApprovals(denied));
      }
      recordReflectionFailure('incomplete', INCOMPLETE_LOOP_REASONS[result.reason]);
      // The answer was delivered; only its review is open. That is not a failed turn.
      awaitingReview = result.reason === 'advisor_review';
      if (awaitingReview) host.stopUI(false, undefined, { needsReview: true });
      else host.stopUI(true);
      host.clearActivityForCompletedTurn?.();
      return false;
    };
    const finalizeResearchForTurn = async (turnSucceeded: boolean): Promise<boolean> => {
      const finalized = await finalizeResearch(turnSucceeded);
      if (turnSucceeded && !finalized) {
        recordReflectionFailure('deep-research', 'Deep research completion contract was not met');
      }
      return finalized;
    };

    const queueEnabled = host.runtime.config.agent?.enableRequestQueue !== false;
    const isCommandMode = host.runtime.isCommandMode === true || Boolean(host.runtime.options?.prompt);
    const canUsePersistentInput = !isCommandMode && process.stdout.isTTY && process.stdin.isTTY && queueEnabled;

    // Initialize UI (InkRenderer or ora spinner)
    // Pass abort controller for InkRenderer to handle ESC/Ctrl+C
    // From here the turn's own teardown owns the working state.
    turnStart.release = () => {};
    await host.initializeUI(abortController, () => {
      if (!canceledByUser) {
        canceledByUser = true;
        host.stopStatusUpdates();
        host.stopUI(false, undefined, { interrupted: true });
        // Don't console.log here — terminal regions may still be active,
        // which routes output through writeAbove and corrupts the composer.
        // The cancel message is printed in the finally block after cleanup.
      }
    }, canUsePersistentInput);

    writeAutohandDebugLine(
      `[DEBUG] runInstruction: after initializeUI, inkRenderer exists=${!!host.inkRenderer}, useInkRenderer=${host.useInkRenderer}`,
      host.writeDebugLine?.bind(host)
    );

    const shouldUsePersistentInput = canUsePersistentInput && !host.inkRenderer;
    let cleanupConsoleBridge: () => void = () => {};

    if (shouldUsePersistentInput) {
      host.persistentInput.start();
      host.persistentInputActiveTurn = true;
      if (host.isUsingTerminalRegionsForActiveTurn() && host.runtime.spinner?.isSpinning) {
        host.runtime.spinner.stop();
      }
      cleanupConsoleBridge = host.installPersistentConsoleBridge();
      if (host.promptSeedInput && !host.persistentInput.getCurrentInput()) {
        host.persistentInput.setCurrentInput(host.promptSeedInput);
        host.promptSeedInput = '';
      }
      host.persistentInput.setStatusLine(host.formatStatusLine());
    } else {
      host.persistentInputActiveTurn = false;
    }

    // Print user instruction AFTER persistent input is started so it
    // renders inside the scroll region (not overwritten by the fixed region).
    if (options.echoInTranscript !== false) {
      host.printUserInstructionToChatLog(instruction);
    }

    // Only one input owner should handle interrupts:
    // InkRenderer, PersistentInput, or fallback ESC listener.
    const handleCancel = () => {
      if (!canceledByUser) {
        canceledByUser = true;
        host.stopStatusUpdates();
        host.stopUI(false, undefined, { interrupted: true });
        // Don't console.log here — terminal regions may still be active,
        // which routes output through writeAbove and corrupts the composer.
        // The cancel message is printed in the finally block after cleanup.
      }
    };

    const cleanupEsc = host.useInkRenderer
      ? () => {} // No-op, Ink handles input
      : shouldUsePersistentInput
        ? host.setupPersistentInputInterruptHandlers(abortController, handleCancel)
        : host.setupEscListener(abortController, handleCancel, true);

    // Everything after the interrupt listener is registered runs inside this
    // try so the finally below always releases it, including the early abort
    // return and any failure raised while preparing specialists.
    let stopPreparation: () => void = () => {};
    turn.start();
    try {
      const specialistResults = simpleChat || options.specialistPreparation === 'skip'
        ? undefined : await host.prepareSpecialists?.(instruction);
      if (specialistResults) {
        host.conversation.addSystemNote(specialistResults, '[Specialist Results]');
      }
      if (abortController.signal.aborted) {
        success = false;
        return false;
      }

      const preparationDenials = host.toolManager?.getUnattendedDenials?.() ?? [];
      if (preparationDenials.length > 0) {
        host.conversation.addMessage({ role: 'user', content: instruction });
        await host.saveUserMessage(instruction);
        host.conversation.addSystemNote(`${summarizeUnattendedApprovals(preparationDenials)} Stop this turn without retrying tools.`);
        return recordIncompleteLoop({ status: 'incomplete', reason: 'approval_required' });
      }

      stopPreparation = host.startPreparationStatus(instruction);
      const turnContext = simpleChat ? '' : await host.buildTurnContext(instruction);
      stopPreparation();
      host.setUIStatus('Reasoning with the AI (ReAct loop)...');
      host.conversation.addMessage({ role: 'user', content: instruction });
      if (turnContext) host.conversation.addSystemNote(turnContext);

      // Save user message to session
      await host.saveUserMessage(instruction);
      if (options.peerReferences?.length) await host.recordPeerReferences?.(instruction, options.peerReferences);

      host.updateContextUsage(host.conversation.history());
      const loopResult = await host.runReactLoop(abortController, loopControl);

      if (abortController.signal.aborted) {
        success = false;
        return false;
      }

      if (loopResult.status === 'stopped') {
        deepResearch.deferFinalization = true;
        reflectionSuperseded = true;
        success = true;
        return true;
      }

      if (loopResult.status === 'incomplete') {
        return recordIncompleteLoop(loopResult);
      }

      if (host.lastIntent === 'implementation' && host.filesModifiedThisSession && options.qualityPipeline !== 'agent-managed') {
        const leaveModal = host.enterModal();
        try {
          // PersistentInput uses terminal scroll regions that must be torn down
          // before child-process quality output is printed. Ink owns the live
          // composer tree, so keep it mounted to avoid per-turn flicker.
          if (host.persistentInputActiveTurn) {
            host.promptSeedInput = host.persistentInput.getCurrentInput();
            host.persistentInput.stop();
            host.persistentInputActiveTurn = false;
          }
          cleanupConsoleBridge();
          cleanupConsoleBridge = () => {}; // Prevent double-cleanup in finally
          const quality = await host.runQualityPipeline();
          deepResearch.qualityPassed = quality.passed;
          if (!quality.passed) {
            const failedChecks = quality.checks.filter(check => check.status === 'failed');
            qualityFailure = { turnGoalId, failedChecks: [...new Set(failedChecks.map(check => check.command))].sort().join(', ') };
            success = false;
            recordReflectionFailure('quality', 'Quality checks failed');
            host.stopUI(true, 'Quality checks failed');
          }
        } finally {
          leaveModal();
        }
      }
      success = await finalizeResearchForTurn(success);
      // The task panel describes this turn; once the turn is over, an
      // "in progress" entry would otherwise sit above the composer forever.
      host.clearActivityForCompletedTurn?.();
    } catch (error) {
      qualityFailure = undefined;
      success = false;
      if (abortController.signal.aborted) {
        host.clearActivityForCompletedTurn?.();
        return false;
      }

      // Handle unconfigured provider by prompting for configuration
      if (error instanceof ProviderNotConfiguredError) {
        await host.cleanupUI();
        console.log(chalk.yellow(`\nNo provider is configured yet. Let's set one up!\n`));
        const providerConfigured = await host.providerConfigManager.promptModelSelection();
        if (!providerConfigured) {
          console.log(chalk.yellow('Provider setup was cancelled. Configure a provider with /model, then retry your request.'));
          recordReflectionFailure('provider', 'Provider setup was cancelled before a provider was configured');
          return false;
        }
        // After configuration, retry the instruction
        deepResearch.deferFinalization = true;
        reflectionSuperseded = true;
        return 'retry-provider';
      }

      // Session failure retry logic
      let err = error instanceof Error ? error : new Error(String(error));
      const encounteredProviderFailure = err instanceof ApiError || host.isRetryableSessionError(err);
      const maxRetries = host.runtime.config.agent?.sessionRetryLimit ?? 3;
      const configuredDelayMs = host.runtime.config.agent?.sessionRetryDelay;

      while (host.isRetryableSessionError(err) && host.sessionRetryCount < maxRetries) {
        host.sessionRetryCount++;

        await host.submitSessionFailureBugReport(err, host.sessionRetryCount, maxRetries, {
          autoReport: false,
        });

        // Provider outages back off from seconds, not milliseconds: the
        // client already retried the request itself before the turn failed.
        const delay = resolveSessionRecoveryDelay({ attempt: host.sessionRetryCount, error: err, configuredDelayMs });

        // Show retry message to user
        console.log(chalk.yellow(`\n⚠ Session encountered an error: ${err.message}`));
        console.log(chalk.cyan(`  Attempting recovery (${host.sessionRetryCount}/${maxRetries}) in ${formatRecoveryWait(delay)}...`));
        try {
          await host.sleep(delay, abortController.signal);
        } catch (waitError) {
          if (abortController.signal.aborted) return false;
          throw waitError;
        }
        if (abortController.signal.aborted) {
          return false;
        }

        // Retry plain transport/service outages without mutating the prompt.
        // Injecting "continue the task" guidance after a dropped connection
        // causes the model to resume with extra behavioral instructions once
        // the service comes back, which can snowball into unnecessary tool use.
        if (!host.shouldUsePassiveSessionRetry(err)) {
          host.injectContinuationMessage(err, host.sessionRetryCount);
        }

        // Retry the ReAct loop
        try {
          host.setUIStatus('Recovering session...');
          const retryResult = await host.runReactLoop(abortController, loopControl);
          if (abortController.signal.aborted) {
            return false;
          }
          if (retryResult.status === 'stopped') {
            deepResearch.deferFinalization = true;
            reflectionSuperseded = true;
            host.sessionRetryCount = 0;
            return true;
          }
          if (retryResult.status === 'incomplete') {
            return recordIncompleteLoop(retryResult);
          }

          // If we get here, retry succeeded - reset counter
          host.sessionRetryCount = 0;
          success = true;
          success = await finalizeResearchForTurn(success);
          if (success) {
            host.clearActivityForCompletedTurn?.();
          }
          return success;
        } catch (retryError) {
          err = retryError instanceof Error ? retryError : new Error(String(retryError));
        }
      }

      // Reset retry counter on non-retryable errors or max retries exceeded
      await host.submitSessionFailureBugReport(err, host.sessionRetryCount, maxRetries, {
        autoReport: true,
      });
      host.sessionRetryCount = 0;

      // Fires once per terminal failure, after retries are exhausted or skipped.
      // A misbehaving user hook must not replace the provider error the user
      // actually needs to see, so failures here are swallowed.
      try {
        await host.notifySessionFailure?.(err);
      } catch {
        // ignore hook failures
      }

      host.stopUI(true, 'Session failed');
      const errorMessage = host.getDisplayErrorMessage(err);
      recordReflectionFailure(
        encounteredProviderFailure || err instanceof ApiError ? 'provider' : 'unexpected',
        errorMessage,
      );
      host.recordTurnFailure?.(errorMessage);
      host.clearActivityForCompletedTurn?.();
      host.emitOutput({ type: 'error', content: errorMessage });
      const inkRenderer = host.useInkRenderer ? host.inkRenderer : null;
      if (inkRenderer?.addNotification) {
        inkRenderer.addNotification(errorMessage, { placement: 'transcript' });
      } else if (err instanceof Error) {
        console.error(chalk.red(errorMessage));
      } else {
        console.error(errorMessage);
      }

      // After the error is shown, offer a switch to Autohand's provider if this was a
      // rate-limit/quota wall on the user's own provider. Swallowed like notifySessionFailure:
      // a prompt failure must never replace the error the user actually needs to see.
      try {
        await host.maybeOfferProviderSwitch?.(err);
      } catch {
        // ignore
      }
      success = await finalizeResearchForTurn(success);
    } finally {
      // IMPORTANT: Keep the console bridge active until AFTER terminal regions
      // are disabled. Otherwise, in-flight streaming output bypasses writeAbove
      // and writes directly to stdout while regions are still active, corrupting
      // the fixed-region composer box (overlapping borders, leaked tool data).
      turn.finish();
      host.permissionManager?.setPlanEditApproval(undefined);
      getPlanModeManager().completeExecution();
      cleanupEsc();
      stopPreparation();
      host.stopStatusUpdates();
      await host.computerUseLifecycle?.finish(abortController.signal.aborted ? 'cancelled' : success ? 'finished' : 'failed');
      const keepPersistentInputForNextTurn =
        host.persistentInputActiveTurn &&
        (host.persistentInput.hasQueued() || host.persistentInput.getCurrentInput().trim().length > 0);
      if (host.persistentInputActiveTurn) {
        host.promptSeedInput = host.persistentInput.getCurrentInput();
      }
      // Stop the spinner BEFORE disabling scroll regions. ora tracks its
      // cursor position relative to the active scroll region; if regions are
      // reset first, ora.stop() moves the cursor to an incorrect absolute
      // row (typically row 1), causing the next prompt to render at the top.
      // When using Ink, keep the renderer alive between turns to prevent the
      // composer from disappearing and reappearing during back-to-back turns.
      writeAutohandDebugLine(
        `[DEBUG] runInstruction finally: useInkRenderer=${host.useInkRenderer}, inkRenderer exists=${!!host.inkRenderer}`,
        host.writeDebugLine?.bind(host)
      );
      if (abortController.signal.aborted) host.stopUI(false, undefined, { interrupted: true });
      await host.cleanupUI(host.useInkRenderer);

      if (host.persistentInputActiveTurn && !keepPersistentInputForNextTurn) {
        host.persistentInput.stop();
        host.persistentInputActiveTurn = false;
      }

      // Restore original console AFTER regions are disabled so no output
      // leaks into the fixed-region area during the transition.
      cleanupConsoleBridge();

      // Print the cancel message AFTER terminal regions are torn down so it
      // goes to normal stdout instead of being routed through writeAbove.
      if (canceledByUser && !host.useInkRenderer) {
        console.log('\n' + chalk.yellow('Request canceled by user (ESC).'));
      }

      // Ensure the cursor is on a fresh blank line after cleanup so the next
      // prompt box doesn't overwrite the last output row.
      if (
        process.stdout.isTTY
        && !host.useInkRenderer
        && (host.runtime?.options?.commandOutputFormat ?? 'text') === 'text'
      ) {
        process.stdout.write('\n');
      }

      // Show completion summary (skip if using Ink - it handles this via completionStats)
      if (host.taskStartedAt && !canceledByUser && !host.useInkRenderer) {
        host.printCompletionSummary(keepPersistentInputForNextTurn, success && !canceledByUser);
      }

      // Accumulate exact provider-reported session usage only when the whole turn reported usage.
      const turnCompletedAt = Date.now();
      const completedTurnUsage = readCompletedTurnUsage(host);
      if (isActualTurnUsage(completedTurnUsage) && !host.currentTurnHadUnavailableUsage) {
        host.sessionActualTokensUsed += completedTurnUsage.totalTokens;
      } else {
        host.sessionTokenUsageUnavailable = true;
      }
      host.lastTurnActualUsage = completedTurnUsage;
      host.sessionTokensUsed = host.sessionActualTokensUsed;

      try {
        const turnTokens = isActualTurnUsage(completedTurnUsage) && !host.currentTurnHadUnavailableUsage
          ? completedTurnUsage.totalTokens
          : 0;
        await turnGoalManager.recordTurnUsage({ tokensUsed: turnTokens, goalId: turnGoalId });
      } catch {
        // Goal accounting is best-effort and must never mask the turn result.
      }

      try {
        const usageInput: SessionTurnUsageInput = isActualTurnUsage(completedTurnUsage) && !host.currentTurnHadUnavailableUsage
          ? {
              promptTokens: completedTurnUsage.promptTokens,
              completionTokens: completedTurnUsage.completionTokens,
              totalTokens: completedTurnUsage.totalTokens,
              ...(completedTurnUsage.cacheReadTokens === undefined
                ? {}
                : { cacheReadTokens: completedTurnUsage.cacheReadTokens }),
              ...(completedTurnUsage.cacheWriteTokens === undefined
                ? {}
                : { cacheWriteTokens: completedTurnUsage.cacheWriteTokens }),
              tokenUsageStatus: 'actual',
              durationMs: host.taskStartedAt ? turnCompletedAt - host.taskStartedAt : undefined,
              occurredAt: new Date(turnCompletedAt).toISOString(),
            }
          : {
              tokenUsageStatus: 'unavailable',
              durationMs: host.taskStartedAt ? turnCompletedAt - host.taskStartedAt : undefined,
              occurredAt: new Date(turnCompletedAt).toISOString(),
            };
        await host.sessionManager?.getCurrentSession()?.recordTurnUsage?.(usageInput);
      } catch {
        // Local usage capture is best-effort and must never mask the turn result.
      }

      if (!simpleChat && !reflectionSuperseded && !host.runtime.isCommandMode && !host.runtime.options?.prompt) {
        const outcome: TurnMemoryReflectionOutcome = canceledByUser || abortController.signal.aborted
          ? {
              status: 'canceled',
              reason: canceledByUser ? 'user' : 'external',
            }
          : success
            ? { status: 'succeeded' }
            : failureOutcome ?? {
                status: 'failed',
                category: 'unexpected',
                reason: 'The turn ended without a successful result',
              };
        host.scheduleTurnMemoryReflection(outcome);
      }

      host.lastTurnOutcome = canceledByUser || abortController.signal.aborted ? 'interrupted'
        : success ? 'completed' : awaitingReview ? 'needs_review' : 'failed';
      turn.settle();
      host.activeAbortController = null;
      host.clearExplorationLog();
      if (!simpleChat && success && !canceledByUser && !abortController.signal.aborted && !reflectionSuperseded
        && !host.runtime.isCommandMode && !host.runtime.options?.prompt && options.echoInTranscript !== false) {
        host.repositoryReadiness?.markTurnCompleted();
      }
    }
    if (qualityFailure && !canceledByUser && !abortController.signal.aborted) {
      options.onQualityFailure?.(qualityFailure);
    }
    return success;
  }
}
