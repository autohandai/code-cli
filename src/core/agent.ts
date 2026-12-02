/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { checkRunToolScopeByName, resolveRunToolScope } from '../permissions/runToolScope.js';
import chalk from 'chalk';
import { areProviderBackgroundCallsEnabled } from './agent/AutohandOrchestration.js';
import { selectCodeModeTools } from './agent/CodeModeRunner.js';
import { getAutohandAIModel, resolveModelEffort } from '../providers/modelCatalog.js';
import { usesAutohandAICloud } from '../providers/AutohandAIProvider.js';
import type { RunBudget } from './agent/RunBudget.js';
import { SteeringQueue } from './agent/SteeringQueue.js';
import { isPeerCommunicationAvailable } from '../session/peers/PeerSettings.js';
import { AgentProgramStatus, shouldWriteProgramStatus, withProgramStatusPrompt } from './agent/AgentProgramStatus.js';
import { syncAgentTerminalTitleName } from './agent/AgentSessionTitle.js';
import { shouldWriteTerminalTitle, TerminalTitleController } from '../ui/terminalTitle.js';
import { isITerm2 } from '../ui/mouseReporting.js';
import type { SessionAutoNamer } from './agent/SessionAutoNamer.js';
import type { ExtensionReloadController } from '../extensions/ExtensionReloadController.js';
import type { RepositoryReadiness } from './agent/RepositoryReadiness.js';
import type { AxoResponder } from './agent/AxoResponder.js';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { AUTOHAND_HOME } from '../constants.js';
import { AgentPeerRuntime } from './agent/AgentPeerRuntime.js';
import { withCommandCoordination } from '../session/peers/CommandCoordinationGate.js';
import { showModal, type ModalOption } from '../ui/ink/components/Modal.js';
import { FileActionManager } from '../actions/filesystem.js';
import { getProviderConfig, saveConfig } from '../config.js';
import { resolveAutohandAIModelForTier } from './agent/AutohandAIModelTierPolicy.js';
import { entitlementToken, getAuthClient, selectedAccountId } from '../auth/index.js';
import {
  formatComposerPlanLabel,
  formatUpgradeHint,
  nextPlanTier,
  planSummaryFromEntitlement,
  type PlanSummary,
} from '../billing/planSummary.js';
import {
  UsageNoticeTracker,
  configuredTimeZone,
  formatUsageBadge,
  mostUsedWindow,
  readUsage,
  type UsageNotice,
} from '../billing/usageNotice.js';
import type { AccountQuota } from '../auth/AuthClient.js';

/** Slow on purpose: the plan changes rarely and this must not add load. */
const ACCOUNT_PLAN_REFRESH_MS = 30_000;
import { safePrompt } from '../utils/prompt.js';
import { t } from '../i18n/index.js';
import { maybeOfferAutohandAISwitch } from '../commands/login.js';
import { getFeatureState, isAwsBedrockProviderEnabled } from '../features/featureRegistry.js';
import type { RemoteFeatureFlagManager } from '../features/RemoteFeatureFlagManager.js';
import type { LLMProvider } from '../providers/LLMProvider.js';
import { ApiError, readStorageCapacityError, waitForProviderRetry } from '../providers/errors.js';
import { safeEmitKeypressEvents } from '../ui/inputPrompt.js';

import { safeSetRawMode } from '../ui/rawMode.js';
import { getPlanModeManager } from '../commands/plan.js';
import { isAutohandDebugEnabled, writeAutohandDebugLine } from '../utils/debugLog.js';
import type { UIManager } from '../ui/UIManager.js';
import { GitIgnoreParser } from '../utils/gitIgnore.js';
import { ConversationManager } from './conversationManager.js';
import { ToolImageStore } from './ToolImageStore.js';
import { ContextOrchestrator } from './context/orchestrator.js';
import {
  BROWSER_V2_TOOL_DEFINITIONS,
  DEFAULT_TOOL_DEFINITIONS,
  ToolManager,
} from './toolManager.js';
import { ActionExecutor } from './actionExecutor.js';
import { GoalManager } from '../goals/GoalManager.js';
import { SlashCommandHandler } from './slashCommandHandler.js';
import { SessionManager } from '../session/SessionManager.js';
import { ProjectManager } from '../session/ProjectManager.js';
import { SessionDiffStatsTracker } from './SessionDiffStatsTracker.js';
import type { ChatLogMessage } from '../session/chatLog.js';
import { ToolsRegistry } from './toolsRegistry.js';
import type {
  AgentRuntime,
  AgentAction,
  LLMMessage,
  MultimodalMessage,
  AgentStatusSnapshot,
  AgentOutputEvent,
  ToolCallRequest,
  ExplorationEvent,
  ProviderName,
  ToolOutputChunk,
  ToolActionOutcome,
  TurnUsage,
  McpSettings,
} from '../types.js';

import { AgentDelegator } from './agents/AgentDelegator.js';
import {
  createSpecialistRequest,
  detectSpecialistRequest,
  formatSpecialistResults,
  formatSpecialistRoster,
  SpecialistOrchestrator,
  type SpecialistRequest,
} from './agents/SpecialistOrchestrator.js';
import type { ToolDefinition } from './toolManager.js';
import { ErrorLogger } from './errorLogger.js';
import { MemoryManager, wrapSharedProjectMemory } from '../memory/MemoryManager.js';
import { areMemoriesUsed } from '../memory/memoryUse.js';
import { FeedbackManager } from '../feedback/FeedbackManager.js';
import type { FeedbackSurveyController } from './agent/FeedbackSurveyController.js';
import { TelemetryManager } from '../telemetry/TelemetryManager.js';
import type { CommandUseData, CommandUseSurface } from '../telemetry/types.js';
import {
  extractAndSaveSessionMemories,
  type ExtractedMemory,
  type TurnMemoryReflectionOutcome,
} from '../memory/extractSessionMemories.js';
import { SkillsRegistry } from '../skills/SkillsRegistry.js';
import { CommunitySkillsClient } from '../skills/CommunitySkillsClient.js';
import { McpClientManager } from '../mcp/McpClientManager.js';
import type { McpServerConfig } from '../mcp/types.js';
import { resolveRuntimeMcpServers } from '../computer/cuaDriver.js';
import { PersistentInput } from '../ui/persistentInput.js';
// InkRenderer type - using 'any' to avoid bun bundling ink at compile time
// The actual type comes from dynamic import at runtime
type InkRenderer = any;
import { PermissionManager } from '../permissions/PermissionManager.js';
import {
  isAllowedPermissionPrompt,
  type PermissionMode,
  type PermissionPromptResponse,
  type PermissionPromptResult,
} from '../permissions/types.js';
import { HookManager } from './HookManager.js';
import type { LaneRuntime } from './lanes/laneRuntime.js';
import { TeamManager } from './teams/TeamManager.js';
import type { AgentRunStore } from './agents/AgentRunStore.js';
import type { SessionThreadBudget } from './agents/SessionThreadBudget.js';
import { RepeatManager } from './RepeatManager.js';
import type { SessionWorktreeInfo } from '../utils/sessionWorktree.js';
import { ActivityIndicator } from '../ui/activityIndicator.js';
import { NotificationService } from '../utils/notification.js';
import type { VersionCheckResult } from '../utils/versionCheck.js';
// New feature modules
import { ImageManager } from './ImageManager.js';
import { IntentDetector, type Intent, type IntentResult } from './IntentDetector.js';
import { EnvironmentBootstrap, type BootstrapResult } from './EnvironmentBootstrap.js';
import { CodeQualityPipeline } from './CodeQualityPipeline.js';
import { formatExplorationLabel } from './agent/AgentFormatter.js';
import { WorkspaceFileCollector } from './agent/WorkspaceFileCollector.js';
import { BackgroundProcessRegistry } from './agent/BackgroundProcessRegistry.js';
import { ProviderConfigManager } from './agent/ProviderConfigManager.js';
import { ReactionParser } from './agent/ReactionParser.js';
import { ShellSuggestionProvider } from './agent/ShellSuggestionProvider.js';
import { SimpleChatHandler, type SimpleChatAgent } from './agent/SimpleChatHandler.js';
import { ModalDepth, TurnActivity } from './agent/TurnActivity.js';
import {
  isPromptCachingEnabled as resolvePromptCachingEnabled,
  PromptCacheToolSet,
} from './agent/PromptCache.js';
import { McpStartupCoordinator } from './agent/McpStartupCoordinator.js';
import { MentionResolver } from './agent/MentionResolver.js';
import { SystemPromptBuilder } from './agent/SystemPromptBuilder.js';
import {
  InteractionModeController,
  type InteractionMode,
  type InteractionModePermissionProfile,
} from './agent/InteractionModeController.js';
import {
  syncDynamicRuntimeExtensions,
  type DynamicRuntimeExtensionHost,
} from './agent/dynamicRuntimeExtensions.js';
import {
  runAgentReactLoop,
  type AgentReactLoopHost,
  type ReactLoopControl,
  type ReactLoopResult,
} from './agent/ReactLoopRunner.js';
import { DEFAULT_RESPONSE_COMPLETION_HOOKS } from './agent/ResponseCompletionClassifier.js';
import { initializeAgentDependencies, type AgentDependencyHost } from './agent/AgentDependencyComposer.js';
import type { ComputerUseLifecycle } from '../computer/ComputerUseLifecycle.js';
import {
  InstructionRunner,
  type AgentInstructionHost,
  type RunInstructionOptions,
  type SessionFailureBugReportOptions,
} from './agent/InstructionRunner.js';
import { getConfigStatusLineSettings } from './agent/StatusLineSettings.js';
import { buildStatusBarActivityData, buildStatusBarExtensions } from './agent/StatusBarRenderer.js';
import {
  agentSleep,
  injectAgentContinuationMessage,
  installAgentPersistentConsoleBridge,
  isAgentContextOverflowError,
  isAgentRetryableSessionError,
  setupAgentEscListener,
  setupAgentPersistentInputInterruptHandlers,
  shouldUsePassiveAgentSessionRetry,
  startAgentPreparationStatus,
  type AgentInputRecoveryHost,
  type AgentInputTurnHost,
} from './agent/InputTurnCoordinator.js';
import {
  attachAgentSession,
  clearAgentQueuesAndAbort,
  ensureAgentInitComplete,
  initializeAgentForRPC,
  initializeAgentManagers,
  installAgentExitSignalHandlers,
  logAgentQueuedProcessingMessage,
  performAgentBackgroundInit,
  prepareMobileAgentSession,
  startFreshAgentSession,
  resetFreshAgentSessionState,
  requestAgentExit,
  removeAgentExitSignalHandlers,
  restoreAgentSessionState,
  resumeAgentSession,
  runAgentCommandMode,
  runAgentInteractive,
  runAgentInteractiveLoop,
  shutdownAgentRuntimeResources,
  type FreshAgentSessionHost,
  type FreshAgentSessionRecord,
  type FreshAgentSessionStateHost,
  type RunAgentCommandModeOptions,
  type RestoreAgentSessionOptions,
} from './agent/AgentLifecycleRunner.js';
import { promptForAgentInstruction, type AgentPromptInstructionHost } from './agent/PromptInstructionReader.js';
import {
  type AdmittedInstruction,
  applyAgentAcpConfigOption,
  applyAgentAcpMode,
  applyAgentAcpModel,
  confirmAgentDangerousAction,
  connectAgentAcpMcpServers,
  enterAgentSessionWorktree,
  executeAgentAskFollowupQuestion,
  executeAgentSleepTool,
  exitAgentSessionWorktree,
  handleAgentExitPlanMode,
  handleAgentPlanCreated,
  handleAgentSkillTool,
  handleAgentSlashCommand,
  isAgentDestructiveCommand,
  isAgentSlashCommand,
  isAgentSlashCommandSupported,
  parseAgentSlashCommand,
  requestAgentDirectoryAccess,
  resolveAgentWorkspacePath,
  runAgentSlashCommandWithInput,
  setAgentDirectoryAccessCallback,
  switchAgentWorkspaceContext,
} from './agent/AgentCommandRuntime.js';
import {
  addAgentUIToolOutput,
  addAgentUIToolOutputs,
  buildAgentSpinnerStatusText,
  withPeerLineExtension,
  cleanupAgentUI,
  clearAgentActivityForCompletedTurn,
  clearAgentComposerInput,
  ensureAgentSpinnerRunning,
  executeAgentImmediateShellCommand,
  executeAgentImmediateShellCommandForComposer,
  executeAgentImmediateShellCommandForInk,
  fitAgentSpinnerLine,
  forceRenderAgentSpinner,
  formatAgentSpinnerFooter,
  handleAgentInkSubmittedInstruction,
  initializeAgentUI,
  initializeAgentUIManager,
  initAgentFallbackSpinner,
  syncAgentAnnouncementLine,
  consumeAgentInkSubmittedInstructionEcho,
  isAgentUsingTerminalRegionsForActiveTurn,
  notifyAgentUser,
  printAgentCompletionSummary,
  resumeAgentSpinnerAfterModalPause,
  setAgentComposerFinalResponse,
  setAgentComposerIdle,
  setAgentPersistentInputActivityLine,
  setAgentSpinnerStatus,
  setAgentUIStatus,
  createSpecialistStatus,
  shouldAgentPreferPtyForImmediateShellCommands,
  showAgentTurnStarting,
  startAgentStatusUpdates,
  stopAgentStatusUpdates,
  stopAgentUI,
  type StopAgentUIOptions,
  updateAgentInputLine,
  withAgentModalPause,
  steerAgentActiveInstruction,
} from './agent/AgentUIRuntime.js';
import {
  buildAgentTurnContext,
  collectAgentContextSummary,
  formatAgentStatusLine,
  generateAgentSessionBootstrap,
  injectAgentProjectKnowledge,
  injectAgentSessionBootstrap,
  loadAgentInstructionFiles,
  resetAgentConversationContext,
  resolveStatusLineGitLabel,
  type StatusLineGitLabelHost,
  updateAgentContextUsage,
  type AgentContextRuntimeHost,
} from './agent/AgentContextRuntime.js';
import {
  handleAgentToolOutput,
  queueAgentToolMessageChunk,
  saveAgentToolMessage,
  type AgentToolOutputRuntimeHost,
} from './agent/AgentToolOutputRuntime.js';
import {
  createAgentInstructionsFile,
  displayAgentIntentMode,
  handleAgentMemoryStore,
  reportAgentMemoryStore,
  performAgentAutoCommit,
  printAgentGitDiff,
  runAgentEnvironmentBootstrap,
  runAgentQualityPipeline,
  undoAgentLastMutation,
  type AgentProjectOperationsHost,
} from './agent/AgentProjectOperations.js';
import {
  closeAgentSession,
  emitAgentOutput,
  emitAgentStatus,
  forceAgentIdleLogout,
  flushScheduledAgentSessionSnapshot,
  getAgentCompletionNotificationBody,
  getAgentNotificationGuards,
  getAgentStatusSnapshot,
  getAndResetAgentExecutedActions,
  getAndResetAgentFileModCount,
  markAgentFilesModified,
  normalizeAgentCompletionNotificationBody,
  recordAgentExecutedAction,
  saveAgentAssistantMessage,
  saveAgentUserMessage,
  setAgentOutputListener,
  setAgentStatusListener,
  syncAgentSessionSnapshot,
  type AgentShutdownOptions,
  type AgentSessionAccountingHost,
} from './agent/AgentSessionAccounting.js';
import { AutoReportManager } from '../reporting/AutoReportManager.js';
import type {
  AnnouncementManager,
} from '../announcements/AnnouncementManager.js';
import { SuggestionEngine } from './SuggestionEngine.js';
import { ActiveAgentHeartbeat, ActiveAgentRegistry } from '../session/ActiveAgentRegistry.js';
import {
  buildActivity,
  PeerAwarenessManager,
  resolveAwarenessTier,
  type PeerWarning,
} from '../session/peers/index.js';
import type {
  MobileClaimedTurnOutcome,
  MobileRelayController,
} from '../mobile/MobileRelay.js';
import { AuthClient } from '../auth/AuthClient.js';
import { OpenResearchClient, ResearchPublicationError } from '../research/OpenResearchClient.js';
import {
  assertResearchPublicationDraftUnchanged,
  buildResearchPublicationDraft,
  validateResearchMarkdownPath,
} from '../research/ResearchManifestBuilder.js';
import {
  defaultOpenResearchOrigin,
  formatResearchPublicationOutcome,
  ResearchPublicationService,
} from '../research/ResearchPublicationService.js';
import { TerminalResearchPublicationPrompts } from '../research/TerminalResearchPublicationPrompts.js';
import {
  executePendingPostTurnAction,
  createQueuedAgentInstruction,
  hasPendingGoalContinuation,
  type PendingAgentInstruction,
  type PendingPostTurnAction,
  type PostTurnActionHost,
} from './agent/PostTurnActionCoordinator.js';

function formatTurnMemoryUpdate(saved: ExtractedMemory[], sharedProject = false): string {
  const lines = ['[Auto Memory Update] Background reflection saved these memories for future turns:'];
  for (const memory of saved) {
    const line = `- ${memory.level}: ${memory.content}`;
    lines.push(memory.level === 'project' && sharedProject ? wrapSharedProjectMemory(line) : line);
  }
  return lines.join('\n');
}

interface TurnMemoryReflectionRequest {
  outcome: TurnMemoryReflectionOutcome;
  conversationHistory: LLMMessage[];
  sessionId?: string;
  projectMemoryScope?: string;
  sharedProjectMemory?: boolean;
  session?: ReturnType<SessionManager['getCurrentSession']>;
  requestLabel?: string;
}

export class AutohandAgent {
  private static readonly INTERACTIVE_SLASH_COMMANDS = new Set([
    '/browser', '/chrome', '/hooks', '/feedback', '/permissions', '/login', '/logout', '/account',
    '/agents-new', '/agents new', '/resume', '/theme', '/language',
    '/model', '/skills', '/skills install', '/skills-install',
    '/skills new', '/skills-new', '/mcp', '/mcp install', '/mcp-install',
    '/experiments', '/squad', '/publish-research', '/peers',
  ]);

  private contextWindow!: number;
  private contextPercentLeft = 100;
  private ignoreFilter!: GitIgnoreParser;
  private statusListener?: (snapshot: AgentStatusSnapshot) => void;
  private outputListener?: (event: AgentOutputEvent) => void;
  private confirmationCallback?: (message: string, context?: { tool?: string; path?: string; command?: string }) => Promise<PermissionPromptResponse>;
  private followupQuestionCallback?: (
    question: string,
    suggestedAnswers?: string[],
  ) => Promise<string | null | undefined>;
  private mobileRelayController?: MobileRelayController;
  private mobileTurnFailureMessage: string | null = null;
  private conversation!: ConversationManager;
  private toolManager!: ToolManager;
  private actionExecutor!: ActionExecutor;
  private toolsRegistry!: ToolsRegistry;
  private slashHandler!: SlashCommandHandler;
  private sessionManager!: SessionManager;
  private projectManager!: ProjectManager;
  private toolOutputQueue: Promise<void> = Promise.resolve();
  private memoryManager!: MemoryManager;
  private turnMemoryReflectionInFlight: Promise<void> | null = null;
  private turnMemoryReflectionQueue: TurnMemoryReflectionRequest[] = [];
  private turnMemoryReflectionAbortController: AbortController | null = null;
  private permissionManager!: PermissionManager;
  private hookManager!: HookManager;
  private computerUseLifecycle?: ComputerUseLifecycle;
  private delegator!: AgentDelegator;
  private readonly showSpecialistStatus = createSpecialistStatus(this);
  private specialistOrchestrator!: SpecialistOrchestrator;
  private feedbackManager!: FeedbackManager;
  private feedbackSurvey!: FeedbackSurveyController;
  private telemetryManager!: TelemetryManager;
  private featureFlagManager?: RemoteFeatureFlagManager;
  private skillsRegistry!: SkillsRegistry;
  private communityClient!: CommunitySkillsClient;
  private mcpManager!: McpClientManager;
  private runtimeMcpServers: McpServerConfig[] = [];
  private mcpStartupCoordinator!: McpStartupCoordinator;
  /** Background MCP connection promise - resolves when all servers finish connecting */
  private mcpReady: Promise<void> | null = null;
  private activeAbortController: AbortController | null = null;
  private workspaceFileCollector!: WorkspaceFileCollector;
  private backgroundProcessRegistry!: BackgroundProcessRegistry;
  private mentionResolver!: MentionResolver;
  private providerConfigManager!: ProviderConfigManager;
  private reactionParser!: ReactionParser;
  private simpleChatHandler!: SimpleChatHandler;
  private readonly promptCacheToolSet = new PromptCacheToolSet();
  private turnActivityState?: TurnActivity;
  private get turnActivity(): TurnActivity {
    return (this.turnActivityState ??= new TurnActivity());
  }
  private get isInstructionActive(): boolean { return this.turnActivity.active; }
  private set isInstructionActive(active: boolean) { this.turnActivity.setActive(active); }
  private lastTurnOutcome: import('../types.js').TurnOutcome | undefined;
  private hasPrintedExplorationHeader = false;
  private activeProvider!: ProviderName;
  private errorLogger!: ErrorLogger;
  private autoReportManager!: AutoReportManager;
  private announcementManager!: AnnouncementManager;
  private announcementUnsubscribe: ReturnType<AnnouncementManager['subscribe']> | null = null;
  private notificationService!: NotificationService;
  private versionCheckResult?: VersionCheckResult;
  private teamManager!: TeamManager;
  private agentRunStore!: AgentRunStore;
  /** Set by the dependency composer; present whether or not `cli_lanes` is on. */
  private laneRuntime?: LaneRuntime;
  private sessionThreadBudget!: SessionThreadBudget;
  private repeatManager!: RepeatManager;
  private shutdownPromise: Promise<void> | null = null;
  private teamShutdownPromise: Promise<void> | null = null;
  private sessionWorktreeState: (SessionWorktreeInfo & { originalWorkspaceRoot: string }) | null = null;
  private suggestionEngine: SuggestionEngine | null = null;
  private pendingSuggestion: Promise<void> | null = null;
  private isStartupSuggestion = false;
  private shellSuggestionProvider!: ShellSuggestionProvider;
  private instructionRunner!: InstructionRunner;
  private sessionDiffStatsTracker?: SessionDiffStatsTracker;
  /** Account plan shown on the status line; refreshed so upgrades appear mid-session. */
  private accountPlan: PlanSummary | null = null;
  private lastPaymentNotice: string | null = null;
  private accountPlanRefresh?: Promise<void>;
  private accountPlanTimer?: ReturnType<typeof setInterval>;
  /** Autohand AI quota warnings: announced once per window, shown on the announcement line. */
  private usageNoticeTracker?: UsageNoticeTracker;
  private usageNotice?: UsageNotice;
  /** Footer meter for the busiest quota window, e.g. '7d 75%'. */
  private usageBadge?: string;
  private activeAgentHeartbeat: ActiveAgentHeartbeat | null = null;
  private peerRuntime?: AgentPeerRuntime;
  private instructionAdmission?: Promise<void>;
  private instructionAdmissionCount = 0;
  private admittedInstruction?: AdmittedInstruction;
  private pendingGoalControl?: Promise<void>;
  private promptPeerReferences?: import('../ui/peerMention.js').PeerReference[];
  private promptSeedDraft?: import('../ui/inputPrompt.js').PromptDraft;
  private get peerMessaging() { return this.peerRuntime?.messaging; }
  private get resourceCoordinator() { return this.peerRuntime?.coordinator; }
  private get peerCommunicationRuntime() { return this.peerRuntime?.scheduler; }
  private async recordPeerReferences(instruction: string, references: import('../ui/peerMention.js').PeerReference[]): Promise<void> {
    await this.peerRuntime?.recordReferences(instruction, references);
  }
  private readonly peerAwareness: PeerAwarenessManager;
  private currentPeerToolName?: string;
  private currentPeerCommand?: string;
  private currentInstructionText?: string;
  private peerActiveToolCount = 0;
  private peerAwaitingInputCount = 0;
  /** Messages steered into the running turn with Shift+Enter. */
  readonly steering = new SteeringQueue();
  /** Terminal tab title: session name plus working / waiting / idle marker. */
  readonly terminalTitle = new TerminalTitleController(
    (text) => { process.stdout.write(text); },
    shouldWriteTerminalTitle(process.argv, process.stdout.isTTY),
    { tabColour: isITerm2() },
  );
  readonly programStatus: AgentProgramStatus;
  sessionAutoNamer: SessionAutoNamer | null = null;
  repositoryReadiness: RepositoryReadiness | null = null;
  extensionReloadController?: ExtensionReloadController;
  /** Answers `~axo <question>`; see AxoResponder. */
  axoResponder: AxoResponder | null = null;
  sessionTitleRefined = false;
  private readonly runtimeResourceShutdownController = new AbortController();
  private runtimeResourceShutdownPromise: Promise<void> | null = null;

  private taskStartedAt: number | null = null;
  private totalTokensUsed = 0;
  private currentTurnActualUsage: TurnUsage = { kind: 'unavailable', reason: 'not_reported' };
  private currentTurnHadUnavailableUsage = false;
  private lastTurnActualUsage: TurnUsage = { kind: 'unavailable', reason: 'not_reported' };
  private sessionActualTokensUsed = 0;
  private sessionTokenUsageUnavailable = false;
  // Real-time token usage status (experimental `token_usage_status` feature).
  // Cumulative input (up) / output (down) tokens, and the most recent request's
  // prompt tokens, which approximate current context-window occupancy.
  private sessionPromptTokens = 0;
  private sessionCompletionTokens = 0;
  private lastContextTokens = 0;
  private statusInterval: NodeJS.Timeout | null = null;
  private resizeHandler: (() => void) | null = null;
  private sessionSyncTimer?: ReturnType<typeof setTimeout>;
  private sessionStartedAt: number = Date.now();
  private sessionTokensUsed = 0;
  // UI Manager - unified interface for Ink or Plain terminal UI
  private ui: UIManager | null = null;
  private inkRenderer: InkRenderer | null = null;
  private useInkRenderer = false;
  private pendingInkInstructions: PendingAgentInstruction[] = [];
  /** One-line summary a slash command asked its result to be collapsed under; consumed when that result renders. */
  private collapsedCommandResultSummary?: string;
  private restoredChatMessages: ChatLogMessage[] = [];
  private inkInstructionResolver: (() => void) | null = null;
  private readlinePromptActive = false;
  private modalDepthState?: ModalDepth;
  private releaseFlaggedModal?: () => void;
  private get modalDepth(): ModalDepth {
    return (this.modalDepthState ??= new ModalDepth((visible) => {
      this.peerCommunicationRuntime?.setPaused('permission', visible || this.peerAwaitingInputCount > 0);
    }));
  }
  private get modalActive(): boolean { return this.modalDepth.visible; }
  /** Boolean writers share one modal scope; nested modals hold their own through enterModal(). */
  private set modalActive(visible: boolean) {
    if (visible) {
      this.releaseFlaggedModal ??= this.modalDepth.enter();
      return;
    }
    const release = this.releaseFlaggedModal;
    this.releaseFlaggedModal = undefined;
    release?.();
  }
  private enterModal(): () => void { return this.modalDepth.enter(); }
  private deferredDebugLines: string[] = [];
  private queueInput = '';
  private promptSeedInput = '';
  private interactiveAutomodeEnabled = false;
  private baseYesMode = false;
  private baseUnrestrictedMode = false;
  private baseRestrictedMode = false;
  private baseDryRunMode = false;
  private basePermissionMode: PermissionMode = 'interactive';
  private interactionModeController!: InteractionModeController;
  private lastRenderedStatus = '';
  private activityIndicator!: ActivityIndicator;
  private lastAssistantResponseForNotification = '';
  private persistentInput!: PersistentInput;
  private persistentInputActiveTurn = false;
  private currentInkAbortController: AbortController | null = null;
  private currentInkOnCancel: (() => void) | null = null;

  // New feature modules
  private imageManager!: ImageManager;
  private toolImages?: { workspaceRoot: string; store: ToolImageStore };
  private intentDetector!: IntentDetector;
  private environmentBootstrap!: EnvironmentBootstrap;
  private codeQualityPipeline!: CodeQualityPipeline;
  private lastIntent: Intent = 'diagnostic';
  private filesModifiedThisSession = false;
  private fileModCount = 0;
  private modifiedFilePaths = new Set<string>();
  private executedActionNames: string[] = [];
  private searchQueries: string[] = [];
  private sessionRetryCount = 0;
  private consecutiveCancellations = 0;
  private lastActivityAt = Date.now();

  // Exit flag - set when SIGINT/SIGTERM received to stop queue processing immediately
  private shouldExit = false;
  private exitSignalHandlersInstalled = false;
  private exitSignalHandler: (() => void) | null = null;

  // Context compaction - auto-compresses context to prevent "context too long" errors
  private contextOrchestrator!: ContextOrchestrator;

  constructor(
    private llm: LLMProvider,
    private readonly files: FileActionManager,
    private readonly runtime: AgentRuntime
  ) {
    this.baseYesMode = runtime.options.yes === true;
    this.baseUnrestrictedMode = runtime.options.unrestricted === true;
    this.baseRestrictedMode = runtime.options.restricted === true;
    this.baseDryRunMode = runtime.options.dryRun === true;
    this.peerAwareness = new PeerAwarenessManager({
      workspaceRoot: runtime.workspaceRoot,
      sessionId: String(process.pid),
      tier: resolveAwarenessTier(runtime.config),
    });
    initializeAgentDependencies(this as unknown as AgentDependencyHost, llm, files, runtime);
    this.programStatus = new AgentProgramStatus({
      id: `autohand-${randomUUID().replaceAll('-', '').slice(0, 20)}`,
      enabled: !runtime.isRpcMode && !runtime.options.prompt
        && (runtime.options.commandOutputFormat ?? 'text') === 'text'
        && shouldWriteProgramStatus(process.argv, process.stdout.isTTY),
      write: sequence => { process.stdout.write(sequence); },
      onChange: programStatus => {
        this.emitOutput({ type: 'program_status', programStatus });
        void this.hookManager.executeHooks('program-status', {
          programStatus, sessionId: this.sessionManager.getCurrentSession()?.metadata.sessionId,
        }).catch(() => {});
      },
    });
    this.interactionModeController = new InteractionModeController({
      isPlanEnabled: () => getPlanModeManager().isEnabled(),
      isYoloEnabled: () => Boolean(this.runtime.options.yolo),
      isAutomodeEnabled: () => this.interactiveAutomodeEnabled,
      setPlanEnabled: (enabled) => {
        const manager = getPlanModeManager();
        if (enabled === manager.isEnabled()) {
          return;
        }
        if (enabled) {
          manager.enable();
        } else {
          manager.disable();
        }
      },
      setYoloEnabled: (enabled) => {
        this.runtime.options.yolo = enabled ? 'allow:*' : undefined;
      },
      setAutomodeEnabled: (enabled) => {
        this.interactiveAutomodeEnabled = enabled;
      },
      setPermissionProfile: (profile) => this.setInteractionModePermissionProfile(profile),
    });
    if (runtime.options.plan) {
      getPlanModeManager().disable();
      this.interactionModeController.setMode('plan');
    } else {
      this.interactionModeController.normalizeCurrentMode();
    }
    this.sessionDiffStatsTracker = new SessionDiffStatsTracker(runtime.workspaceRoot);
    this.instructionRunner = new InstructionRunner(this as unknown as AgentInstructionHost);
  }

  private syncMcpTools(): void {
    const mcpTools = this.mcpManager.getAllTools();
    const toolDefs: ToolDefinition[] = mcpTools.map((tool) => ({
      name: tool.name as AgentAction['type'],
      description: `[MCP:${tool.serverName}] ${tool.description}`,
      parameters: {
        type: 'object' as const,
        properties: Object.fromEntries(
          Object.entries(tool.parameters.properties).map(([key, schema]) => {
            const s = schema as Record<string, unknown>;
            return [key, {
              type: (s.type as string) || 'string',
              description: (s.description as string) || key,
            }];
          })
        ),
        required: tool.parameters.required,
      },
      requiresApproval: false,
    }));

    this.toolManager.replaceMcpTools(toolDefs);
  }

  configureBrowserV2Tools(toolNames: readonly string[]): string[] {
    const allowed = new Set(toolNames);
    const legacyDefinitions = new Map(
      DEFAULT_TOOL_DEFINITIONS.map((definition) => [definition.name, definition]),
    );
    for (const definition of BROWSER_V2_TOOL_DEFINITIONS) {
      const legacy = legacyDefinitions.get(definition.name);
      if (legacy) {
        this.toolManager.register(legacy);
      } else {
        this.toolManager.unregister(definition.name);
      }
    }
    const definitions = BROWSER_V2_TOOL_DEFINITIONS.filter((definition) =>
      allowed.has(definition.name)
    );
    for (const definition of definitions) {
      this.toolManager.register(definition);
    }
    return definitions.map((definition) => definition.name);
  }

  // Context compaction toggle methods for /cc command
  toggleContextCompaction(): void {
    this.contextOrchestrator.toggle();
  }

  isContextCompactionEnabled(): boolean {
    return this.contextOrchestrator.isEnabled();
  }

  setContextCompaction(enabled: boolean): void {
    this.contextOrchestrator.setEnabled(enabled);
  }

  getContextOrchestrator(): ContextOrchestrator {
    return this.contextOrchestrator;
  }

  /** Promise that resolves when background init is complete */
  private initReady: Promise<void> | null = null;
  private initDone = false;
  private initSessionType: 'startup' | 'resume' = 'startup';

  private getParallelismLimit(): number {
    return this.runtime?.config?.agent?.parallelToolConcurrency ?? 5;
  }
  private persistentConsoleBridgeCleanup: (() => void) | null = null;

  rebindInteractiveStreams(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout
  ): void {
    this.persistentInput.rebindStreams(input, output);
  }

  async runInteractive(initialInstruction?: string): Promise<void> {
    this.startAccountPlanRefresh();
    this.programStatus.start();
    try {
      await runAgentInteractive(this, initialInstruction);
    } finally {
      this.programStatus.dispose();
    }
  }

  /** Release process resources without ending or closing the current session. */
  shutdownRuntimeResources(): Promise<void> {
    this.runtimeResourceShutdownController?.abort();
    this.programStatus?.dispose();
    this.runtimeResourceShutdownPromise ??= shutdownAgentRuntimeResources(this);
    return this.runtimeResourceShutdownPromise;
  }

  /**
   * Install SIGINT/SIGTERM handlers to trigger immediate exit with queue cleanup.
   * This ensures queued requests and child processes are terminated when user exits.
   */
  private installExitSignalHandlers(): void {
    return installAgentExitSignalHandlers(this);
  }

  /**
   * Remove exit signal handlers (cleanup).
   */
  private removeExitSignalHandlers(): void {
    return removeAgentExitSignalHandlers(this);
  }

  /**
   * Clear all queues and abort any active work for immediate exit.
   */
  private clearAllQueuesAndAbort(): void {
    return clearAgentQueuesAndAbort(this);
  }

  /**
   * Shared parallel initialization for all managers + workspace file collection.
   * Used by performBackgroundInit, initializeForRPC, and resumeSession.
   */
  private async initializeManagers(): Promise<void> {
    return initializeAgentManagers(this);
  }

  /**
   * Background initialization - runs while prompt is visible.
   * Everything here happens concurrently with the user reading/typing.
   * NOTE: Must NOT write to stdout - the prompt is already rendering.
   */
  private async performBackgroundInit(): Promise<void> {
    return performAgentBackgroundInit(this, this.runtimeResourceShutdownController?.signal);
  }

  /**
   * Ensure background initialization is complete before processing instructions.
   * Called once when user submits their first instruction (prompt is closed).
   * Also fires the session-start hook here so output renders cleanly.
   */
  private async ensureInitComplete(): Promise<void> {
    return ensureAgentInitComplete(this, this.runtimeResourceShutdownController?.signal);
  }

  /**
   * Initialize the agent for RPC mode (no interactive loop or command mode)
   */
  async initializeForRPC(signal?: AbortSignal, existingSessionId?: string): Promise<void> {
    return initializeAgentForRPC(this, signal, existingSessionId);
  }

  async runCommandMode(
    instruction: string,
    options: AbortSignal | RunAgentCommandModeOptions = {},
  ): Promise<boolean> {
    return runAgentCommandMode(
      this,
      instruction,
      'aborted' in options
        ? options
        : {
            ...options,
            signal: options.signal ?? this.runtimeResourceShutdownController?.signal,
          },
    );
  }

  requestExit(): void {
    requestAgentExit(this);
  }

  /**
   * Auto-commit: Run lint, test, then use LLM to generate commit message
   */
  private async performAutoCommit(signal?: AbortSignal): Promise<void> {
    return performAgentAutoCommit(this.createProjectOperationsHost(), signal);
  }

  private createProjectOperationsHost(): AgentProjectOperationsHost {
    return {
      codeQualityPipeline: this.codeQualityPipeline,
      environmentBootstrap: this.environmentBootstrap,
      files: this.files,
      memoryManager: this.memoryManager,
      runInstruction: (instruction, options) => this.runInstruction(instruction, options),
      runtime: this.runtime,
    };
  }

  private async restoreSessionState(session: string | import('../session/SessionManager.js').Session, options?: RestoreAgentSessionOptions) {
    return restoreAgentSessionState(this, session, options);
  }

  async attachSession(sessionId: string): Promise<{ sessionId: string; model: string; workspaceRoot: string; messageCount: number }> {
    return attachAgentSession(this, sessionId);
  }

  async resumeSession(sessionId: string): Promise<void> {
    await resumeAgentSession(this, sessionId);
    syncAgentTerminalTitleName(this);
  }

  private lastErrorMessage: string | null = null;
  private consecutiveErrorCount = 0;

  private logQueuedProcessingMessage(instruction: string, remaining = 0): void {
    return logAgentQueuedProcessingMessage(this, instruction, remaining);
  }

  private async runInteractiveLoop(): Promise<void> {
    return runAgentInteractiveLoop(this);
  }

  private async promptForInstruction(): Promise<string | null> {
    const read = () => promptForAgentInstruction(this.createPromptInstructionHost());
    return this.peerRuntime ? withCommandCoordination({ coordinator: this.peerRuntime.coordinator,
      waitTimeoutMs: this.peerRuntime.messaging.policy.resourceWaitTimeoutMs,
      onWaiting: activity => this.notifyUser(`Waiting for resource ${activity.resource} · ${activity.requestId}`),
    }, read) : read();
  }

  private createPromptInstructionHost(): AgentPromptInstructionHost {
    const agent = this;

    return {
      get peerMessaging() { return agent.peerMessaging; },
      setPeerReferences: references => { agent.promptPeerReferences = references; },
      get promptSeedDraft() { return agent.promptSeedDraft; },
      set promptSeedDraft(value) { agent.promptSeedDraft = value; },
      hasPendingInstruction: () => agent.pendingInkInstructions.length > 0,
      flushDeferredDebugLines: () => agent.flushDeferredDebugLines(),
      formatStatusLine: () => agent.formatStatusLine(),
      handleMemoryStore: (content: string) => agent.handleMemoryStore(content),
      imageManager: agent.imageManager,
      isSlashCommandSupported: (command: string) => agent.isSlashCommandSupported(command),
      get isStartupSuggestion() { return agent.isStartupSuggestion; },
      set isStartupSuggestion(value: boolean) { agent.isStartupSuggestion = value; },
      mentionResolver: agent.mentionResolver,
      parseSlashCommand: (input: string) => agent.parseSlashCommand(input),
      get pendingSuggestion() { return agent.pendingSuggestion; },
      set pendingSuggestion(value: Promise<void> | null) { agent.pendingSuggestion = value; },
      get promptSeedInput() { return agent.promptSeedInput; },
      set promptSeedInput(value: string) { agent.promptSeedInput = value; },
      get readlinePromptActive() { return agent.readlinePromptActive; },
      set readlinePromptActive(value: boolean) { agent.readlinePromptActive = value; },
      resolveLlmShellSuggestion: (input: string) => agent.resolveLlmShellSuggestion(input),
      runSlashCommandWithInput: (command: string, args: string[]) => agent.runSlashCommandWithInput(command, args),
      runtime: agent.runtime,
      skillsRegistry: agent.skillsRegistry,
      get suggestionEngine() { return agent.suggestionEngine; },
      workspaceFileCollector: agent.workspaceFileCollector,
      writeDebugLine: (line: string) => agent.writeDebugLine(line),
      cycleInteractionMode: () => agent.cycleInteractionMode(),
    };
  }

  private async resolveLlmShellSuggestion(inputLine: string): Promise<string | null> {
    return this.getShellSuggestionProvider().resolve(inputLine);
  }

  private getShellSuggestionProvider(): ShellSuggestionProvider {
    if (!this.shellSuggestionProvider) {
      this.shellSuggestionProvider = new ShellSuggestionProvider({
        runtime: this.runtime,
        conversation: this.conversation,
        getLlm: () => this.llm,
        getParallelismLimit: () => this.getParallelismLimit(),
      });
    }
    return this.shellSuggestionProvider;
  }

  private async handleMemoryStore(content: string): Promise<void> {
    reportAgentMemoryStore(this.inkRenderer, await handleAgentMemoryStore(this.createProjectOperationsHost(), content));
  }

  private scheduleTurnMemoryReflection(outcome: TurnMemoryReflectionOutcome): void {
    if (this.runtimeResourceShutdownPromise) {
      return;
    }
    if (!this.shouldRunTurnMemoryReflection()) {
      return;
    }

    const conversationHistory = this.conversation.history().filter((message) =>
      !(message.role === 'system'
        && typeof message.content === 'string'
        && message.content.includes('[Auto Memory Update]'))
    );
    const session = this.sessionManager?.getCurrentSession?.();
    const requestLabel = [...conversationHistory].reverse().find(message => message.role === 'user' && typeof message.content === 'string')?.content;
    this.turnMemoryReflectionQueue ??= [];
    this.turnMemoryReflectionQueue.push({
      outcome,
      conversationHistory,
      sessionId: session?.metadata?.sessionId,
      session,
      requestLabel: typeof requestLabel === 'string' ? requestLabel.replace(/\s+/g, ' ').slice(0, 120) : undefined,
      projectMemoryScope: this.memoryManager?.getProjectMemoryScope?.(),
      sharedProjectMemory: this.memoryManager?.hasSharedProjectMemory?.() ?? false,
    });
    this.startQueuedTurnMemoryReflection();
  }

  private startQueuedTurnMemoryReflection(): void {
    if (this.turnMemoryReflectionInFlight || this.runtimeResourceShutdownPromise) {
      return;
    }

    this.turnMemoryReflectionInFlight = this.runQueuedTurnMemoryReflection()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.writeTurnMemoryDebugLine(`[memory] turn reflection failed: ${message}`);
      })
      .finally(() => {
        this.turnMemoryReflectionInFlight = null;
        if (this.turnMemoryReflectionQueue.length > 0 && !this.runtimeResourceShutdownPromise) {
          this.startQueuedTurnMemoryReflection();
        }
      });
  }

  private cancelPendingTurnMemoryReflections(): void {
    this.turnMemoryReflectionQueue = [];
    this.turnMemoryReflectionAbortController?.abort();
  }

  private shouldRunTurnMemoryReflection(): boolean {
    if (this.runtime.options?.bare || this.runtime.options?.ephemeral || this.runtime.options?.daemon === false) return false;
    if (this.runtime.isCommandMode || this.runtime.options?.prompt) return false;
    return this.runtime.config?.agent?.autoMemory !== false
      && areProviderBackgroundCallsEnabled(this.runtime.config, this.activeProvider);
  }

  private async runQueuedTurnMemoryReflection(): Promise<void> {
    let request = this.turnMemoryReflectionQueue.shift();
    while (request) {
      await this.runTurnMemoryReflectionOnce(request);
      request = this.turnMemoryReflectionQueue.shift();
    }
  }

  private async runTurnMemoryReflectionOnce(request: TurnMemoryReflectionRequest): Promise<void> {
    const abortController = new AbortController();
    this.turnMemoryReflectionAbortController = abortController;

    try {
      const saved = await extractAndSaveSessionMemories({
        llm: this.llm,
        memoryManager: this.memoryManager,
        conversationHistory: request.conversationHistory,
        workspaceRoot: this.runtime.workspaceRoot,
        signal: abortController.signal,
        options: {
          minUserMessages: 1,
          source: 'turn-reflection',
          origin: request.sessionId ? { sessionId: request.sessionId } : null,
          expectedProjectScope: request.projectMemoryScope,
          turnOutcome: request.outcome,
        },
      });

      const currentScope = this.memoryManager?.getProjectMemoryScope?.();
      const currentSaved = saved.filter(memory => memory.level !== 'project'
        || request.projectMemoryScope === undefined || request.projectMemoryScope === currentScope);
      if (abortController.signal.aborted || this.runtimeResourceShutdownPromise || currentSaved.length === 0) {
        return;
      }

      const receipt = `Memories saved for “${request.requestLabel ?? 'previous request'}”:\n${currentSaved.map(memory => `- ${memory.level}: ${memory.content}`).join('\n')}`;
      await request.session?.append?.({ role: 'system', content: receipt, timestamp: new Date().toISOString(), _meta: { kind: 'memory_receipt' } });
      if (abortController.signal.aborted || this.runtimeResourceShutdownPromise) return;
      if (request.sessionId === this.sessionManager?.getCurrentSession?.()?.metadata?.sessionId) {
        if (areMemoriesUsed(this.runtime.config)) {
          this.conversation.addSystemNote(
            formatTurnMemoryUpdate(currentSaved, request.sharedProjectMemory),
            '[Auto Memory Update]',
          );
        }
        this.inkRenderer?.setCommandResult('/memory', receipt);
      }
      this.writeTurnMemoryDebugLine(
        `[memory] turn reflection saved ${currentSaved.length} ${currentSaved.length === 1 ? 'memory' : 'memories'}`,
      );
    } finally {
      if (this.turnMemoryReflectionAbortController === abortController) {
        this.turnMemoryReflectionAbortController = null;
      }
    }
  }

  private writeTurnMemoryDebugLine(message: string): void {
    if (this.runtimeResourceShutdownPromise || !isAutohandDebugEnabled()) {
      return;
    }

    this.writeDebugLine(message);
  }

  private async flushTurnMemoryReflection(timeoutMs = 1500): Promise<void> {
    if (!this.turnMemoryReflectionInFlight) {
      return;
    }

    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(resolve, timeoutMs);
      deadlineTimer.unref?.();
    });
    try {
      await Promise.race([this.turnMemoryReflectionInFlight, deadline]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

  private printGitDiff(): void {
    return printAgentGitDiff(this.createProjectOperationsHost());
  }

  private async undoLastMutation(): Promise<void> {
    return undoAgentLastMutation(this.createProjectOperationsHost());
  }


  private async promptApprovalMode(): Promise<void> {
    const options: ModalOption[] = [
      { label: 'Require approval before risky actions', value: 'confirm' },
      { label: 'Auto-confirm actions (dangerous)', value: 'prompt' }
    ];

    const result = await showModal({
      title: 'Choose confirmation mode',
      options,
      initialIndex: this.runtime.options.yes ? 1 : 0
    });

    if (!result) {
      // User cancelled, keep current setting
      return;
    }

    this.baseYesMode = result.value === 'prompt';
    this.runtime.options.yes = this.baseYesMode;
    console.log(
      result.value === 'prompt'
        ? chalk.yellow('Auto-confirm enabled. Use responsibly.')
        : chalk.green('Manual approvals required before risky writes.')
    );
  }

  private async createAgentsFile(): Promise<void> {
    return createAgentInstructionsFile(this.createProjectOperationsHost());
  }

  /**
   * Detect if instruction is simple chat that doesn't need tools
   * Fast path for conversational responses
   */
  private isSimpleChat(instruction: string): boolean {
    return this.getSimpleChatHandler().isSimpleChat(instruction);
  }

  private getSimpleChatHandler(): SimpleChatHandler {
    if (!this.simpleChatHandler) {
      this.simpleChatHandler = new SimpleChatHandler(this as unknown as SimpleChatAgent);
    }
    return this.simpleChatHandler;
  }

  private isPromptCachingEnabled(): boolean {
    return resolvePromptCachingEnabled(this.runtime.config, this.featureFlagManager, this.activeProvider);
  }

  /**
   * Handle simple chat without spinner/tools (fast path)
   */
  private async handleSimpleChat(instruction: string): Promise<boolean> {
    return this.getSimpleChatHandler().handle(instruction);
  }

  async runInstruction(instruction: string, options?: RunInstructionOptions): Promise<boolean> {
    this.instructionAdmissionCount = (this.instructionAdmissionCount ?? 0) + 1;
    const execution = (this.instructionAdmission ?? Promise.resolve()).then(async () => {
      const controller = new AbortController();
      const signals = [controller.signal, options?.signal, this.runtimeResourceShutdownController?.signal].filter((signal): signal is AbortSignal => !!signal);
      const signal = AbortSignal.any(signals);
      this.admittedInstruction = { controller, goalId: options?.goalId };
      let succeeded: boolean;
      try {
        if (options?.goalId) {
          while (this.pendingGoalControl) await this.pendingGoalControl;
          const active = await new GoalManager(this.runtime.workspaceRoot, {
            sessionId: this.sessionManager.getCurrentSession()?.metadata.sessionId,
          }).getActiveGoalForSession();
          // A later resume carries the latest checkpoint for this goal.
          if (active?.goalId !== options.goalId || hasPendingGoalContinuation(this.pendingInkInstructions, options.goalId)) return false;
        }
        if (signal.aborted || this.shouldExit) return false;
        const execute = () => this.executeAdmittedInstruction(instruction, { ...options, signal });
        succeeded = await (this.programStatus?.run(execute, { signal }) ?? execute());
      } finally {
        // A live goal control may still be acquiring the storage lock as this turn settles.
        while (this.pendingGoalControl) await this.pendingGoalControl;
        this.admittedInstruction = undefined;
        this.instructionAdmissionCount--;
      }
      return succeeded && !signal.aborted;
    });
    this.instructionAdmission = execution.then(() => {}, () => {});
    return execution;
  }

  private async executeAdmittedInstruction(instruction: string, options?: RunInstructionOptions): Promise<boolean> {
    // The turn runs on the last known plan; the refresh completes in the
    // background so a slow or failing /auth/me never delays the prompt.
    await this.alignCloudModelWithTier(this.accountPlan?.tier);
    void this.refreshAccountPlan();
    if (options?.signal?.aborted || this.shouldExit) return false;
    this.currentInstructionText = instruction;
    try {
      if (this.peerRuntime) {
        this.peerRuntime.automatic = options?.peerAutomatic === true;
        return await withCommandCoordination({ coordinator: this.peerRuntime.coordinator,
          signal: options?.signal,
          waitTimeoutMs: this.peerMessaging?.policy.resourceWaitTimeoutMs,
          onWaiting: snapshot => this.notifyUser(`Waiting for resource ${snapshot.resource} · ${snapshot.requestId ?? ''}`),
        }, () => this.runInstructionWithPeerActivity(instruction, options));
      }
      return await this.runInstructionWithPeerActivity(instruction, options);
    } finally {
      if (this.currentInstructionText === instruction) {
        this.currentInstructionText = undefined;
      }
    }
  }

  private createFreshAgentSessionHost(): FreshAgentSessionHost {
    const agent = this;
    return {
      runtime: {
        workspaceRoot: agent.runtime.workspaceRoot,
        options: agent.runtime.options,
        config: agent.runtime.config,
      },
      activeProvider: agent.activeProvider,
      get sessionStartedAt() {
        return agent.sessionStartedAt;
      },
      set sessionStartedAt(value: number) {
        agent.sessionStartedAt = value;
      },
      sessionManager: agent.sessionManager,
      hookManager: agent.hookManager,
      telemetryManager: agent.telemetryManager,
      feedbackManager: agent.feedbackManager,
      imageManager: agent.imageManager,
      stopActiveAgentHeartbeat: () => agent.stopActiveAgentHeartbeat(),
      startActiveAgentHeartbeat: () => agent.startActiveAgentHeartbeat(),
      flushScheduledSessionSnapshot: () => agent.flushScheduledSessionSnapshot(),
      cancelPendingTurnMemoryReflections: () => agent.cancelPendingTurnMemoryReflections(),
      syncFreshAgentSessionSnapshot: (
        session: FreshAgentSessionRecord,
        endedAt: number,
      ) => syncAgentSessionSnapshot(
        agent as unknown as AgentSessionAccountingHost,
        {
          force: true,
          session,
          endTimeMs: endedAt,
        },
      ),
      resetConversationContext: () => agent.resetConversationContext(),
      resetAgentStateForFreshSession: (startedAt: number) => {
        resetFreshAgentSessionState(
          agent as unknown as FreshAgentSessionStateHost,
          startedAt,
        );
      },
      injectSessionBootstrap: () => agent.injectSessionBootstrap(),
      restoreSessionState: (sessionId: string) => agent.restoreSessionState(sessionId),
    };
  }

  private async startNewConversationSession(): Promise<void> {
    await startFreshAgentSession(this.createFreshAgentSessionHost(), 'Session ended - new conversation started');
  }

  private async runInstructionWithPeerActivity(
    instruction: string,
    options?: RunInstructionOptions,
  ): Promise<boolean> {
    this.instructionRunner ??= new InstructionRunner(this as unknown as AgentInstructionHost);
    const mobileTurn = options?.mobileTurn;
    const relay = mobileTurn?.relay;
    const claimedTurn = mobileTurn?.turn;
    if (!relay || !claimedTurn) {
      return this.instructionRunner.run(instruction, options);
    }

    this.mobileTurnFailureMessage = null;
    let turnOutcome: MobileClaimedTurnOutcome | undefined;
    const batchId = `mobile-batch-${randomUUID()}`;
    const previousFollowupQuestionCallback = this.followupQuestionCallback;
    const mobileFollowupQuestionCallback = (question: string, suggestedAnswers?: string[]) =>
      relay.requestFollowupQuestion(question, suggestedAnswers);
    let previewActive = false;
    try {
      this.files.enterPreviewMode(batchId);
      previewActive = true;
      this.followupQuestionCallback = mobileFollowupQuestionCallback;
      const preparedSession = await prepareMobileAgentSession(
        this.createFreshAgentSessionHost(),
        mobileTurn,
        instruction,
      );
      await relay.publishClaimedTurnSession(claimedTurn);
      const succeeded = await this.instructionRunner.run(preparedSession.instruction, options);
      const changes = this.files.getPendingChanges();
      if (!succeeded || changes.length === 0) {
        this.files.clearPendingChanges();
        this.files.exitPreviewMode();
        previewActive = false;
        turnOutcome = succeeded
          ? {
              status: 'completed',
              ...(this.lastAssistantResponseForNotification
                ? { output: this.lastAssistantResponseForNotification }
                : {}),
            }
          : {
              status: 'failed',
              error: this.mobileTurnFailureMessage ?? 'The CLI could not complete this request.',
            };
        return succeeded;
      }

      const decision = await relay.requestChangesDecision(batchId, changes);
      const result = decision.action === 'reject_all'
        ? { applied: [], errors: [] }
        : await this.files.applyPendingChanges(decision.selectedChangeIds);
      this.files.clearPendingChanges();
      this.files.exitPreviewMode();
      previewActive = false;
      const changesSucceeded = result.errors.length === 0;
      turnOutcome = changesSucceeded
        ? {
            status: 'completed',
            ...(this.lastAssistantResponseForNotification
              ? { output: this.lastAssistantResponseForNotification }
              : {}),
          }
        : {
            status: 'failed',
            error: result.errors.join('\n') || 'The requested workspace changes were not applied.',
          };
      return succeeded && changesSucceeded;
    } catch (error) {
      if (previewActive) {
        this.files.clearPendingChanges();
        this.files.exitPreviewMode();
        previewActive = false;
      }
      turnOutcome = {
        status: 'failed',
        error: this.mobileTurnFailureMessage ?? this.getDisplayErrorMessage(error),
      };
      throw error;
    } finally {
      if (this.followupQuestionCallback === mobileFollowupQuestionCallback) {
        this.followupQuestionCallback = previousFollowupQuestionCallback;
      }
      await relay.finishClaimedTurn(
        claimedTurn,
        turnOutcome ?? {
          status: 'failed',
          error: this.mobileTurnFailureMessage ?? 'The CLI turn ended without a result.',
        }
      );
      void relay.refreshDeliveryStatus();
      if (turnOutcome?.status === 'completed') {
        const latestAssistant = [...this.conversation.history()]
          .reverse()
          .find((message) => message.role === 'assistant' && typeof message.content === 'string');
        if (typeof latestAssistant?.content === 'string') {
          await relay.publishArtifactsFromText(latestAssistant.content);
        }
      }
    }
  }

  private handleToolOutput(chunk: ToolOutputChunk): void {
    return handleAgentToolOutput(this.createToolOutputRuntimeHost(), chunk);
  }

  private createToolOutputRuntimeHost(): AgentToolOutputRuntimeHost {
    const agent = this;

    return {
      queueToolMessageChunk: (name, content, toolCallId, stream) => {
        agent.queueToolMessageChunk(name, content, toolCallId, stream);
      },
      sessionManager: agent.sessionManager,
      get toolOutputQueue() { return agent.toolOutputQueue; },
      set toolOutputQueue(value) { agent.toolOutputQueue = value; },
    };
  }

  private queueToolMessageChunk(
    name: string,
    content: string,
    toolCallId: string,
    stream?: 'stdout' | 'stderr'
  ): void {
    return queueAgentToolMessageChunk(
      this.createToolOutputRuntimeHost(),
      name,
      content,
      toolCallId,
      stream
    );
  }

  private async saveToolMessage(name: string, content: string, toolCallId?: string): Promise<void> {
    return saveAgentToolMessage(
      this.createToolOutputRuntimeHost(),
      name,
      content,
      toolCallId
    );
  }

  /**
   * Force logout when the session has been idle beyond the configured timeout.
   * Clears the local auth token, informs the user, and exits.
   */
  private async forceIdleLogout(): Promise<void> {
    return forceAgentIdleLogout(this as unknown as AgentSessionAccountingHost);
  }

  async shutdown(options: AgentShutdownOptions = {}): Promise<void> {
    this.shutdownPromise ??= (async () => {
      await this.computerUseLifecycle?.finish('cancelled');
      await this.flushTurnMemoryReflection();
      await closeAgentSession(this as unknown as AgentSessionAccountingHost, options);
    })();
    return this.shutdownPromise;
  }

  private async closeSession(): Promise<void> {
    return this.shutdown();
  }

  private flushScheduledSessionSnapshot(): Promise<void> {
    return flushScheduledAgentSessionSnapshot(this as unknown as AgentSessionAccountingHost);
  }

  private async runReactLoop(
    abortController: AbortController,
    control?: ReactLoopControl,
  ): Promise<ReactLoopResult> {
    return runAgentReactLoop(this.createReactLoopHost(), abortController, control);
  }

  private beginTodoActivityTurn(): void {
    this.actionExecutor?.beginTodoActivityTurn();
  }

  private hasIncompleteTodoActivity(): boolean {
    return this.actionExecutor?.hasIncompleteTodoActivity() ?? false;
  }

  private clearActivityForCompletedTurn(): void {
    return clearAgentActivityForCompletedTurn(this);
  }

  private createReactLoopHost(): AgentReactLoopHost {
    const agent = this;

    return {
      get goalLanes() { return agent.laneRuntime; },
      get activeProvider() { return agent.activeProvider; },
      get accountTier() { return agent.accountPlan?.tier; },
      autoReportManager: agent.autoReportManager,
      steering: agent.steering,
      get permissionManager() { return agent.permissionManager; },
      get runBudget() { return agent.runBudget; },
      get consecutiveCancellations() { return agent.consecutiveCancellations; },
      set consecutiveCancellations(value) { agent.consecutiveCancellations = value; },
      contextOrchestrator: agent.contextOrchestrator,
      get contextWindow() { return agent.contextWindow; },
      set contextWindow(value) { agent.contextWindow = value; },
      get contextPercentLeft() { return agent.contextPercentLeft; },
      conversation: agent.conversation,
      skillsRegistry: agent.skillsRegistry,
      get inkRenderer() { return agent.inkRenderer as AgentReactLoopHost['inkRenderer']; },
      responseCompletionHooks: DEFAULT_RESPONSE_COMPLETION_HOOKS,
      get lastAssistantResponseForNotification() { return agent.lastAssistantResponseForNotification; },
      set lastAssistantResponseForNotification(value) { agent.lastAssistantResponseForNotification = value; },
      llm: agent.llm,
      memoryManager: agent.memoryManager,
      projectManager: agent.projectManager,
      runtime: agent.runtime,
      searchQueries: agent.searchQueries,
      sessionManager: agent.sessionManager,
      get sessionStartedAt() { return agent.sessionStartedAt; },
      get sessionTokensUsed() { return agent.sessionTokensUsed; },
      get taskStartedAt() { return agent.taskStartedAt; },
      toolManager: agent.toolManager,
      get totalTokensUsed() { return agent.totalTokensUsed; },
      set totalTokensUsed(value) { agent.totalTokensUsed = value; },
      get currentTurnActualUsage() { return agent.currentTurnActualUsage; },
      set currentTurnActualUsage(value) { agent.currentTurnActualUsage = value; },
      get currentTurnHadUnavailableUsage() { return agent.currentTurnHadUnavailableUsage; },
      set currentTurnHadUnavailableUsage(value) { agent.currentTurnHadUnavailableUsage = value; },
      get sessionActualTokensUsed() { return agent.sessionActualTokensUsed; },
      get sessionTokenUsageUnavailable() { return agent.sessionTokenUsageUnavailable; },
      get sessionPromptTokens() { return agent.sessionPromptTokens; },
      set sessionPromptTokens(value) { agent.sessionPromptTokens = value; },
      get sessionCompletionTokens() { return agent.sessionCompletionTokens; },
      set sessionCompletionTokens(value) { agent.sessionCompletionTokens = value; },
      get lastContextTokens() { return agent.lastContextTokens; },
      set lastContextTokens(value) { agent.lastContextTokens = value; },
      cleanupModelResponse: (content) => agent.cleanupModelResponse(content),
      emitOutput: (event) => agent.emitOutput(event),
      ensureSpinnerRunning: () => agent.ensureSpinnerRunning(),
      forceRenderSpinner: () => agent.forceRenderSpinner(),
      getMessagesWithImages: () => agent.getMessagesWithImages(),
      registerToolImages: (images, signal) => agent.getToolImageStore().register(images, signal),
      attachToolImages: (message, imagePaths, signal) => agent.getToolImageStore().attach(message, imagePaths, signal),
      attachRegisteredToolImages: (message, imageRefs, signal) => agent.getToolImageStore().attachRegistered(message, imageRefs, signal),
      getReactionParser: () => agent.getReactionParser(),
      handleSmartContextCrop: (call) => agent.handleSmartContextCrop(call),
      hasIncompleteTodoActivity: () => agent.hasIncompleteTodoActivity(),
      isContextOverflowError: (errorOrMessage) => agent.isContextOverflowError(errorOrMessage),
      isPromptCachingEnabled: () => agent.isPromptCachingEnabled(),
      promptCacheToolSet: agent.promptCacheToolSet,
      saveUserMessage: content => agent.saveUserMessage(content),
      saveAssistantMessage: (content, toolCalls) => agent.saveAssistantMessage(content, toolCalls),
      saveToolMessage: (name, content, toolCallId) => agent.saveToolMessage(name, content, toolCallId),
      setComposerFinalResponse: (response) => agent.setComposerFinalResponse(response),
      setComposerIdle: () => agent.setComposerIdle(),
      setSpinnerStatus: (status) => agent.setSpinnerStatus(status),
      startStatusUpdates: () => agent.startStatusUpdates(),
      stopStatusUpdates: () => agent.stopStatusUpdates(),
      updateContextUsage: (messages, tools) => agent.updateContextUsage(messages, tools),
      writeDebugLine: (message) => agent.writeDebugLine(message),
    };
  }

  private getReactionParser(): ReactionParser {
    if (!this.reactionParser) {
      this.reactionParser = new ReactionParser({
        cleanupModelResponse: (content) => this.cleanupModelResponse(content),
      });
    }
    return this.reactionParser;
  }

  private async handleSmartContextCrop(call: ToolCallRequest): Promise<string> {
    const args = (call.args ?? {}) as Record<string, unknown>;
    const direction = typeof args.crop_direction === 'string' ? args.crop_direction.toLowerCase() : '';
    if (direction !== 'top' && direction !== 'bottom') {
      return 'smart_context_cropper skipped: invalid crop_direction';
    }
    const amount = Number(args.crop_amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      return 'smart_context_cropper skipped: crop_amount must be positive';
    }
    const needApproval = Boolean(args.need_user_approve);
    if (needApproval) {
      const approved = await this.confirmDangerousAction(
        `Crop ${direction} ${Math.floor(amount)} message(s) from the conversation?`,
        { tool: 'smart_context_cropper' }
      );
      if (!isAllowedPermissionPrompt(approved)) {
        return 'smart_context_cropper canceled by user.';
      }
    }

    const removed = this.conversation.cropHistory(direction, Math.floor(amount));
    if (!removed.length) {
      return 'smart_context_cropper: no eligible messages to remove.';
    }

    const summary = typeof args.deleted_messages_summary === 'string' ? args.deleted_messages_summary.trim() : '';
    if (summary) {
      this.conversation.addSystemNote(`Cropped summary: ${summary}`);
    }

    return `Cropped ${removed.length} message(s) from the ${direction}.`;
  }

  private async buildTurnContext(instruction: string): Promise<string> {
    return buildAgentTurnContext(this as unknown as AgentContextRuntimeHost, instruction);
  }

  private beginSpecialistTurn(): void {
    this.specialistOrchestrator?.beginTurn();
  }

  private async prepareSpecialists(instruction: string): Promise<string | undefined> {
    if (!checkRunToolScopeByName(resolveRunToolScope(this.runtime.options), 'orchestrate_specialists').allowed) return undefined;
    if (getFeatureState(this.runtime.config, 'automatic_specialists')?.enabled !== true) {
      return undefined;
    }
    if (!this.specialistOrchestrator) {
      return undefined;
    }
    if (this.permissionManager.isReadOnlyReview()) return undefined;

    const request = detectSpecialistRequest(instruction);
    if (!request) {
      const continuation = await this.specialistOrchestrator.continueInterview(instruction, { signal: this.activeAbortController?.signal });
      if (!continuation) return undefined;
      const results = formatSpecialistResults(continuation);
      if (continuation.completed && continuation.plan.unresolvedRoles.length === 0) {
        this.specialistOrchestrator.rememberTurnResult(continuation.plan.requestedRoles, results);
      }
      return results;
    }

    const { results, completed } = await this.runSpecialistOrchestration(request);
    // Role-level reuse requires a complete roster; agent outcomes are cached as each batch runs.
    if (completed) {
      this.specialistOrchestrator.rememberTurnResult(request.requestedRoles, results);
    }
    return results;
  }

  private async orchestrateSpecialistsFromTool(
    objective: string,
    requestedRoles: string[],
    signal?: AbortSignal,
  ): Promise<string> {
    const request = createSpecialistRequest(objective, requestedRoles, 'tool');
    const alreadyRun = this.specialistOrchestrator.turnResultFor(request.requestedRoles);
    if (alreadyRun) {
      return `These specialists already ran for this turn. Use their results below instead of running them again.\n${alreadyRun}`;
    }
    return (await this.runSpecialistOrchestration(request, signal)).results;
  }

  private async runSpecialistOrchestration(
    request: SpecialistRequest,
    signal = this.activeAbortController?.signal,
  ): Promise<{ results: string; completed: boolean }> {
    signal?.throwIfAborted();
    const restoreStatus = this.showSpecialistStatus('Preparing specialists...');
    const plan = await this.specialistOrchestrator.resolve(request).finally(restoreStatus);
    signal?.throwIfAborted();
    console.log(`\n${formatSpecialistRoster(plan)}\n`);
    const stagedInstallation = this.specialistOrchestrator.stageCatalogInstallation(plan);
    if (stagedInstallation) {
      const [installation] = await this.toolManager.execute([{
        tool: 'install_specialist_roster',
        args: {
          plan_id: stagedInstallation.planId,
          agent_names: stagedInstallation.agentNames,
        },
      }], undefined, { signal });
      if (!installation?.success) {
        this.specialistOrchestrator.declineStagedCatalogInstallation(stagedInstallation.planId);
      }
      signal?.throwIfAborted();
    }
    if (this.toolManager.getUnattendedDenials().length > 0 || plan.selectedAgents.length === 0) {
      return {
        results: formatSpecialistResults({ plan, batches: [], completed: false }),
        completed: false,
      };
    }

    const result = await this.specialistOrchestrator.execute(plan, { signal });
    return {
      results: formatSpecialistResults(result),
      completed: result.completed && plan.unresolvedRoles.length === 0,
    };
  }

  private async buildSystemPrompt(): Promise<string> {
    return new SystemPromptBuilder({
      runtime: this.runtime,
      supportsNativeToolCalling: this.llm?.getCapabilities?.().nativeToolCalling === true,
      refreshRuntimeExtensions: async () => {
        await syncDynamicRuntimeExtensions(
          this as unknown as DynamicRuntimeExtensionHost,
          this.runtime,
        );
      },
      getToolDefinitions: () => {
        const definitions = this.toolManager?.listDefinitions() ?? [];
        return this.permissionManager?.filterAdvertisedTools(definitions) ?? definitions;
      },
      getContextMemories: () => this.memoryManager.getContextMemories(),
      loadInstructionFiles: () => this.loadInstructionFiles(),
      listSkills: () => this.skillsRegistry.listSkills(),
      getActiveSkills: () => this.skillsRegistry.getActiveSkills(),
      getTeam: () => this.teamManager.getTeam(),
    }).build();
  }

  /**
   * Generate a concise summary of removed messages using LLM-powered summarization.
   * Delegates to the summarizer module for rich summaries,
   * falling back to static extraction if LLM is unavailable.
   */
  private async summarizeRemovedMessages(messages: LLMMessage[]): Promise<string> {
    const { summarizeWithLLM } = await import('./context/summarizer.js');
    return summarizeWithLLM(messages, this.llm, this.memoryManager);
  }

  private cleanupModelResponse(content: string): string {
    let cleaned = content;

    // Remove common artifacts from models
    cleaned = cleaned.replace(/<end_of.turn>/gi, '');
    cleaned = cleaned.replace(/<\|.*?\|>/g, ''); // Remove tokens like <|eot_id|>

    // Strip <tool_call> XML blocks that leaked through (some models output these
    // as text instead of using native tool calling; if extractXmlToolCalls didn't
    // catch them, they must not be displayed as raw text)
    cleaned = cleaned.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '');
    // Also strip unclosed <tool_call> tags at the end of content
    cleaned = cleaned.replace(/<tool_call>[\s\S]*$/g, '');

    // Remove broken JSON fragments at the end
    cleaned = cleaned.replace(/```json[\s\S]*$/i, '');
    cleaned = cleaned.replace(/\{"?toolCalls"?\s*:\s*\[\][\s\S]*$/i, '');
    cleaned = cleaned.replace(/,?\s*"finalResponse"\s*:\s*"[^"]*"\s*\}?\]?\}?$/i, '');

    // Remove **Thought:** prefix pattern
    cleaned = cleaned.replace(/^\*\*Thought:\*\*\s*/i, '');

    // A valid structured answer can end in the same brackets as a leaked fragment.
    try {
      JSON.parse(cleaned);
    } catch {
      cleaned = cleaned.replace(/\}\s*\]\s*\}?\s*$/g, '');
    }

    // Clean up excessive whitespace
    cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

    return cleaned;
  }

  private recordExploration(event: ExplorationEvent): void {
    if (!this.isInstructionActive) {
      return;
    }
    if (!this.hasPrintedExplorationHeader) {
      console.log('\n' + chalk.bold('* Explored'));
      this.hasPrintedExplorationHeader = true;
    }
    const label = formatExplorationLabel(event.kind);
    console.log(`  ${chalk.cyan(label)} ${event.target}`);
  }

  private clearExplorationLog(): void {
    this.hasPrintedExplorationHeader = false;
  }

  /**
   * Initialize the UIManager for the active terminal mode.
   * Ink is the default interactive UI; Plain is only used for non-TTY/fallback paths.
   */
  private initializeUIManager(): void {
    return initializeAgentUIManager(this);
  }

  /**
   * Refresh the plan and payment notice without requiring a restart. At an idle
   * instruction boundary, align the Cloud model with current access. Failed
   * refreshes retain the last known display; the API enforces each request.
   * Prompt admission does not wait for this: the turn starts on the last known
   * plan and picks up the fresh one afterwards.
   */
  refreshAccountPlan(): Promise<void> {
    if (!usesAutohandAICloud(this.runtime.config, this.activeProvider)) {
      const hadPlan = Boolean(this.accountPlan) || Boolean(this.usageBadge) || Boolean(this.usageNotice);
      this.accountPlan = null;
      this.lastPaymentNotice = null;
      if (hadPlan) this.syncProviderModelStatusLine();
      return Promise.resolve();
    }
    if (this.accountPlanRefresh) return this.accountPlanRefresh;
    const pending = this.readAccountPlan().finally(() => { this.accountPlanRefresh = undefined; });
    this.accountPlanRefresh = pending;
    return pending;
  }

  private async readAccountPlan(): Promise<void> {
    const currentToken = () => entitlementToken(this.runtime.config, this.activeProvider);
    const token = currentToken();
    if (!token) {
      this.accountPlan = null;
      return;
    }

    try {
      const entitlement = await getAuthClient().fetchEntitlement(token, selectedAccountId(this.runtime.config));
      if (!entitlement || token !== currentToken() || !usesAutohandAICloud(this.runtime.config, this.activeProvider)) return;
      const next = planSummaryFromEntitlement(entitlement);
      const payment = entitlement.paymentAccess;
      const noticeId = payment ? `${payment.actionUrl}:${payment.since}` : null;
      if (payment && noticeId !== this.lastPaymentNotice) {
        const content = `${payment.message}\nManage billing: ${payment.actionUrl}`;
        this.emitOutput({ type: 'message', content });
        if (!this.runtime.isRpcMode) this.notifyUser(content);
      }
      this.lastPaymentNotice = noticeId;
      await this.applyAccountQuota(entitlement.quota, entitlement.tier);
      await this.alignCloudModelWithTier(entitlement.tier);
      const changed =
        next?.tier !== this.accountPlan?.tier ||
        next?.interval !== this.accountPlan?.interval ||
        next?.accountName !== this.accountPlan?.accountName;
      this.accountPlan = next;
      if (changed) {
        this.syncProviderModelStatusLine();
      }
    } catch {
      // Leave the last known plan in place rather than blanking the status line.
    }
  }

  /**
   * Turn the quota from the entitlement into the footer meter and, when a window
   * crosses 75, 90, 95 or 100 percent, an announcement-line warning. Each
   * threshold is announced once per window (shared across sessions); a warning
   * on screen stays until dismissed with Ctrl+X or until its window resets.
   */
  private async applyAccountQuota(quota: AccountQuota | undefined, tier: string): Promise<void> {
    const badge = formatUsageBadge(mostUsedWindow(readUsage(quota)));
    let notice = this.usageNotice && UsageNoticeTracker.stillApplies(this.usageNotice, quota)
      ? this.usageNotice
      : undefined;
    this.usageNoticeTracker ??= new UsageNoticeTracker();
    const fresh = await this.usageNoticeTracker.evaluate(quota, {
      timeZone: configuredTimeZone(),
      managedPlan: nextPlanTier(tier) === null,
    });
    if (fresh) notice = fresh;
    const badgeChanged = badge !== this.usageBadge;
    const noticeChanged = notice?.id !== this.usageNotice?.id;
    this.usageBadge = badge;
    this.usageNotice = notice;
    if (badgeChanged) this.ui?.setUsageLabel?.(badge);
    if (noticeChanged) syncAgentAnnouncementLine(this);
  }

  /**
   * Downgrade a Cloud model the tier cannot run (Moa on Free) before a request
   * is made. Only idle boundaries switch models, so a refresh landing mid-turn
   * defers to the next prompt admission, which re-applies the last known tier.
   */
  private async alignCloudModelWithTier(tier: string | undefined): Promise<void> {
    if (this.isInstructionActive || !this.providerConfigManager) return;
    const settings = this.runtime.config.autohandai;
    const model = this.runtime.options.model ?? settings?.model;
    if (!model) return;
    const resolvedModel = resolveAutohandAIModelForTier({ provider: this.activeProvider, plan: settings?.plan, model, tier });
    if (resolvedModel === model) return;
    if (settings) settings.reasoningEffort = resolveModelEffort(getAutohandAIModel(resolvedModel), settings.reasoningEffort);
    await this.providerConfigManager.applyModelChangeRemote('autohandai', resolvedModel);
  }

  private startAccountPlanRefresh(): void {
    if (this.runtime.options.daemon === false || this.accountPlanTimer) return;
    void this.refreshAccountPlan();
    this.accountPlanTimer = setInterval(() => {
      void this.refreshAccountPlan();
    }, ACCOUNT_PLAN_REFRESH_MS);
    this.accountPlanTimer.unref?.();
  }

  private stopAccountPlanRefresh(): void {
    if (!this.accountPlanTimer) return;
    clearInterval(this.accountPlanTimer);
    this.accountPlanTimer = undefined;
  }

  private syncProviderModelStatusLine(provider: ProviderName = this.activeProvider): void {
    const autohandCloud = usesAutohandAICloud(this.runtime.config, provider);
    const planLabel = formatComposerPlanLabel(autohandCloud ? this.accountPlan : null);
    if (!autohandCloud && this.inkRenderer?.getState?.()?.tip?.kind === 'upgrade') {
      this.ui?.setTip?.(undefined);
    }
    if (!autohandCloud) {
      this.usageBadge = undefined;
      if (this.usageNotice) {
        this.usageNotice = undefined;
        syncAgentAnnouncementLine(this);
      }
    }
    this.ui?.setUsageLabel?.(autohandCloud ? this.usageBadge : undefined);
    const providerSettings = getProviderConfig(this.runtime.config, provider);
    const model = this.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
    const providerLabel =
      providerSettings && 'displayName' in providerSettings && typeof providerSettings.displayName === 'string'
        ? providerSettings.displayName
        : provider;
    this.ui?.setProviderModel?.(providerLabel, model);
    this.ui?.setPlanLabel?.(planLabel);
    const statusLineSettings = getConfigStatusLineSettings(this.runtime.config);
    this.inkRenderer?.setConfiguredLineExtensions?.(withPeerLineExtension(buildStatusBarExtensions(this.runtime.config, {
      workspaceRoot: this.runtime.workspaceRoot,
      homeDir: os.homedir(),
      gitLabel: resolveStatusLineGitLabel(this as unknown as StatusLineGitLabelHost),
      sessionDiffStats: this.sessionDiffStatsTracker?.getStats(),
      sessionHasFileChanges: this.filesModifiedThisSession === true,
      ...(this.runtime.config.ui?.statusBar !== undefined ? {
        ...buildStatusBarActivityData(this.inkRenderer?.getState(), this.mcpManager?.getServers()),
        interactionMode: this.getInteractionMode(),
        model,
        providerLabel,
        planLabel,
        contextPercentLeft: this.contextPercentLeft,
        sessionTokensUsed: this.totalTokensUsed ?? 0,
        sessionTokenUsageUnavailable: this.sessionTokenUsageUnavailable,
        commandHint: t('ui.commandHint'),
      } : {}),
    }), this.peerAwareness.getPeers().length));
    this.inkRenderer?.setShowModeLabel?.(statusLineSettings.showModeLabel);
  }

  /**
   * Initialize the UI for a new instruction.
   * Uses InkRenderer when enabled, otherwise falls back to ora spinner.
   */
  private async initializeUI(
    abortController?: AbortController,
    onCancel?: () => void,
    suppressSpinner = false
  ): Promise<void> {
    return initializeAgentUI(this, abortController, onCancel, suppressSpinner);
  }

  /**
   * Initialize fallback ora spinner when InkRenderer can't be loaded.
   */
  private initFallbackSpinner(): void {
    return initAgentFallbackSpinner(this);
  }

  /**
   * Update the UI status text.
   */
  private setUIStatus(status: string): void {
    return setAgentUIStatus(this, status);
  }

  private setComposerIdle(): void {
    return setAgentComposerIdle(this);
  }

  private clearComposerInput(): void {
    return clearAgentComposerInput(this);
  }

  private setComposerFinalResponse(response: string): void {
    return setAgentComposerFinalResponse(this, response);
  }

  /**
   * Stop the UI and show completion state.
   */
  private stopUI(failed = false, message?: string, options?: StopAgentUIOptions): void {
    return stopAgentUI(this, failed, message, options);
  }

  /**
   * Clean up the UI completely.
   * Preserves any queued instructions from InkRenderer before stopping.
   * When `keepInkAlive` is true, the Ink renderer is transitioned to idle
   * instead of being destroyed, preventing the composer disappear/reappear
   * flicker between back-to-back turns.
   */
  private async cleanupUI(keepInkAlive = false): Promise<void> {
    this.stopAccountPlanRefresh();
    await cleanupAgentUI(this, keepInkAlive);
  }

  /**
   * Print the turn-completion summary line.  When terminal regions are still
   * active (queued instruction keeps persistent input alive), route through
   * writeAbove so the message lands in the scroll region instead of on top of
   * the composer.
   */
  private printCompletionSummary(regionsStillActive: boolean, succeeded = true): void {
    return printAgentCompletionSummary(this, regionsStillActive, succeeded);
  }

  notifyUser(message: string): void {
    return notifyAgentUser(this, message);
  }

  /**
   * Add tool output to the UI.
   */
  private addUIToolOutput(tool: string, success: boolean, output: string): void {
    return addAgentUIToolOutput(this, tool, success, output);
  }

  /**
   * Add batched tool outputs to the UI.
   */
  private addUIToolOutputs(outputs: Array<{ tool: string; success: boolean; output: string; thought?: string }>): void {
    return addAgentUIToolOutputs(this, outputs);
  }

  private async handleInkSubmittedInstruction(text: string): Promise<void> {
    return handleAgentInkSubmittedInstruction(this, text);
  }

  private shouldPreferPtyForImmediateShellCommands(): boolean {
    return shouldAgentPreferPtyForImmediateShellCommands(this);
  }

  private async executeImmediateShellCommand(
    shellCmd: string,
    routeOpts?: { persistentInputActiveTurn: boolean; terminalRegionsDisabled: boolean; writeAbove: (text: string) => void }
  ): Promise<{ success: boolean; output?: string; error?: string }> {
    return executeAgentImmediateShellCommand(this, shellCmd, routeOpts);
  }

  private async executeImmediateShellCommandForComposer(
    shellCmd: string,
    routeOpts?: { persistentInputActiveTurn: boolean; terminalRegionsDisabled: boolean; writeAbove: (text: string) => void }
  ): Promise<{ success: boolean; output?: string; error?: string }> {
    return executeAgentImmediateShellCommandForComposer(this, shellCmd, routeOpts);
  }

  private async executeImmediateShellCommandForInk(shellCmd: string): Promise<{ success: boolean; output?: string; error?: string }> {
    return executeAgentImmediateShellCommandForInk(this, shellCmd);
  }

  private async collectContextSummary(): Promise<{ workspaceRoot: string; gitStatus?: string; recentFiles: string[] }> {
    return collectAgentContextSummary(this as unknown as AgentContextRuntimeHost);
  }

  private async loadInstructionFiles(): Promise<string[]> {
    return loadAgentInstructionFiles(this as unknown as AgentContextRuntimeHost);
  }

  private async injectProjectKnowledge(): Promise<void> {
    return injectAgentProjectKnowledge(this as unknown as AgentContextRuntimeHost);
  }

  private setupEscListener(controller: AbortController, onCancel: () => void, ctrlCInterrupt = false): () => void {
    return setupAgentEscListener(this as unknown as AgentInputTurnHost, controller, onCancel, ctrlCInterrupt);
  }


  /**
   * Wire ESC/Ctrl+C through PersistentInput while it owns stdin.
   * This prevents dual keypress listeners from racing the cursor state.
   */
  private setupPersistentInputInterruptHandlers(
    controller: AbortController,
    onCancel: () => void
  ): () => void {
    return setupAgentPersistentInputInterruptHandlers(this as unknown as AgentInputTurnHost, controller, onCancel);
  }


  private installPersistentConsoleBridge(): () => void {
    return installAgentPersistentConsoleBridge(this as unknown as AgentInputTurnHost);
  }


  private showTurnStarting(): () => void {
    return showAgentTurnStarting(this);
  }

  private startPreparationStatus(instruction: string): () => void {
    return startAgentPreparationStatus(this as unknown as AgentInputTurnHost, instruction);
  }


  /**
   * Sleep helper for retry delays
   */
  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return signal ? waitForProviderRetry(ms, signal) : agentSleep(ms);
  }


  /**
   * Detect context-overflow errors from API 400 responses.
   * These are recoverable via auto-compaction and retry.
   */
  private isContextOverflowError(errorOrMessage: Error | string): boolean {
    return isAgentContextOverflowError(errorOrMessage);
  }


  /**
   * Categorize errors to determine retry behavior.
   * Returns true if the error is retryable.
   */
  private isRetryableSessionError(error: Error): boolean {
    return isAgentRetryableSessionError(error);
  }


  /**
   * Transport/service retries should simply wait and retry the same turn.
   * They must not inject extra continuation instructions back into the model.
   */
  private shouldUsePassiveSessionRetry(error: Error): boolean {
    return shouldUsePassiveAgentSessionRetry(error);
  }


  /**
   * Inject a continuation message into the conversation to help the LLM
   * recover from a failure and continue the task.
   */
  private injectContinuationMessage(error: Error, retryAttempt: number): void {
    injectAgentContinuationMessage(this as unknown as AgentInputRecoveryHost, error, retryAttempt);
  }


  /**
   * Submit a detailed bug report when a session failure occurs.
   */
  private async submitSessionFailureBugReport(
    error: Error,
    retryAttempt: number,
    maxRetries: number,
    options: SessionFailureBugReportOptions = {}
  ): Promise<void> {
    try {
      // Gather context for the bug report
      const history = this.conversation.history();
      const recentToolCalls = history
        .filter(m => m.role === 'assistant' && m.tool_calls)
        .slice(-3)
        .flatMap(m => m.tool_calls?.map(tc => tc.function?.name) || [])
        .filter(Boolean) as string[];

      const model = this.runtime.options.model ??
        getProviderConfig(this.runtime.config, this.activeProvider)?.model;

      await this.telemetryManager.trackSessionFailureBug({
        error,
        retryAttempt,
        maxRetries,
        conversationLength: history.length,
        lastToolCalls: recentToolCalls,
        iterationCount: (this as any).__currentIteration ?? 0,
        contextUsage: this.contextPercentLeft,
        model,
        provider: this.activeProvider
      });

      // Also log to local error logger for debugging
      await this.errorLogger.log(error, {
        context: `Session failure (retry ${retryAttempt + 1}/${maxRetries})`,
        workspace: this.runtime.workspaceRoot
      });

      if (options.autoReport === false) {
        writeAutohandDebugLine(
          `[DEBUG] Skipping session failure auto-report during retry attempt ${retryAttempt}/${maxRetries}`,
          this.writeDebugLine.bind(this)
        );
        return;
      }

      // Auto-report to GitHub (fire-and-forget, non-blocking)
      this.autoReportManager.reportError(error, {
        errorType: 'session_failure',
        model,
        provider: this.activeProvider,
        sessionId: this.sessionManager.getCurrentSession()?.metadata.sessionId,
        conversationLength: history.length,
        lastToolCalls: recentToolCalls,
        contextUsagePercent: Math.round((1 - this.contextPercentLeft / 100) * 100),
        retryAttempt,
        maxRetries,
      }).catch(() => {});
    } catch (reportError) {
      // Don't let bug reporting failure prevent the retry
      console.error(chalk.gray(`[Debug] Failed to submit bug report: ${(reportError as Error).message}`));
    }
  }

  /**
   * Fire lifecycle hooks for a terminal session failure.
   *
   * `session-error` fires for every terminal failure. Rate limits additionally
   * fire `rate-limit` so automations can react to quota exhaustion specifically
   * (switch model, top up credits, page someone) without parsing error text.
   */
  private async notifySessionFailure(error: Error): Promise<void> {
    const apiError = error instanceof ApiError ? error : undefined;
    const sessionId = this.sessionManager.getCurrentSession()?.metadata.sessionId;
    const model = this.runtime.options.model ??
      getProviderConfig(this.runtime.config, this.activeProvider)?.model;

    await this.hookManager.executeHooks('session-error', {
      sessionId,
      error: error.message,
      errorCode: apiError?.code,
    });

    if (apiError?.code === 'rate_limited') {
      await this.hookManager.executeHooks('rate-limit', {
        sessionId,
        error: error.message,
        errorCode: apiError.code,
        retryAfterMs: apiError.retryAfterMs,
        httpStatus: apiError.httpStatus,
        model,
        provider: this.activeProvider,
      });
      if (usesAutohandAICloud(this.runtime.config, this.activeProvider)) {
        this.ui?.setTip?.({ kind: 'upgrade', text: formatUpgradeHint(this.accountPlan) });
        // Pick up the exhausted window now so the footer and the 100% notice agree with the error.
        void this.refreshAccountPlan();
      }
    }
  }

  private async maybeOfferProviderSwitch(error: Error): Promise<void> {
    if (!(error instanceof ApiError)) return;

    const config = this.runtime.config;
    const next = await maybeOfferAutohandAISwitch({
      config,
      errorCode: error.code,
      activeProvider: this.activeProvider,
      providerLabel: this.activeProvider ?? 'current provider',
      isInteractive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
      fetchEntitlement: (token) => getAuthClient().fetchEntitlement(token, selectedAccountId(this.runtime.config)),
      confirm: async (message) => {
        const result = await safePrompt<{ switch: boolean }>({
          type: 'confirm',
          name: 'switch',
          message,
          initial: true,
        });
        return Boolean(result?.switch);
      },
      persist: saveConfig,
    });

    if (next !== config) {
      this.runtime.config = next;
      if (next.provider === 'autohandai') {
        console.log(chalk.green("Switched to Autohand's Fantail model. Send your message again to use it."));
      }
    }
  }

  /**
   * Display the detected intent mode to the user (only in debug mode)
   */
  private displayIntentMode(result: IntentResult): void {
    return displayAgentIntentMode(result);
  }

  /**
   * Run environment bootstrap before implementation
   */
  private async runEnvironmentBootstrap(): Promise<BootstrapResult> {
    return runAgentEnvironmentBootstrap(this.createProjectOperationsHost());
  }

  private async saveUserMessage(content: string): Promise<void> {
    return saveAgentUserMessage(this as unknown as AgentSessionAccountingHost, content);
  }

  private async saveAssistantMessage(content: string, toolCalls?: ToolCallRequest[]): Promise<void> {
    return saveAgentAssistantMessage(
      this as unknown as AgentSessionAccountingHost,
      content,
      toolCalls
    );
  }


  /**
   * Run code quality pipeline after file modifications
   */
  private async runQualityPipeline() {
    return runAgentQualityPipeline(this.createProjectOperationsHost());
  }

  /**
   * Mark that files were modified during this session (called by action executor)
   */
  markFilesModified(
    filePath?: string,
    changeType?: 'create' | 'modify' | 'delete',
    toolCallId?: string,
  ): void {
    return markAgentFilesModified(
      this as unknown as AgentSessionAccountingHost,
      filePath,
      changeType,
      toolCallId,
    );
  }

  /**
   * Get file modification count and modified paths since last reset, then reset counters.
   * Used by auto-mode to track per-iteration file changes.
   */
  getAndResetFileModCount(): { count: number; paths: string[] } {
    return getAndResetAgentFileModCount(this as unknown as AgentSessionAccountingHost);
  }

  /**
   * Record an executed action name (tool call) for tracking.
   */
  recordExecutedAction(actionType: string): void {
    return recordAgentExecutedAction(this as unknown as AgentSessionAccountingHost, actionType);
  }

  /**
   * Get and reset executed action names since last call.
   */
  getAndResetExecutedActions(): string[] {
    return getAndResetAgentExecutedActions(this as unknown as AgentSessionAccountingHost);
  }

  /**
   * Get the image manager for adding/managing images
   */
  getImageManager(): ImageManager {
    return this.imageManager;
  }

  /**
   * Get the file action manager for preview mode and change batching
   */
  getFileManager(): FileActionManager {
    return this.files;
  }

  /**
   * Get the hook manager for lifecycle hooks
   */
  getHookManager(): HookManager {
    return this.hookManager;
  }

  /** Background lanes of the `cli_lanes` experiment, for protocol adapters. */
  getLaneRuntime(): LaneRuntime | undefined {
    return this.laneRuntime;
  }

  /**
   * Get the skills registry for skill management
   */
  getSkillsRegistry(): SkillsRegistry {
    return this.skillsRegistry;
  }

  /**
   * Get the auto-mode manager (if running in auto-mode)
   * Returns undefined when not in auto-mode - automode is CLI-driven
   */
  getAutomodeManager(): import('./AutomodeManager.js').AutomodeManager | undefined {
    // Auto-mode manager is created externally when running with --auto-mode flag
    // This method is primarily for RPC integration
    return undefined;
  }

  /**
   * Get the session manager for session history access
   */
  getSessionManager(): SessionManager {
    return this.sessionManager;
  }

  getGoalContinuity(): import('../goals/GoalContinuity.js').GoalRuntimeContinuity | undefined {
    return this.runtime.goalContinuity;
  }

  /**
   * The most recent final assistant response, e.g. to summarise a session.
   */
  getUnattendedToolDenials(): string[] {
    return this.toolManager.getUnattendedDenials();
  }

  getLastAssistantResponse(): string {
    return this.lastAssistantResponseForNotification;
  }

  /**
   * Get the MCP client manager for server/tool listing
   */
  getMcpManager(): McpClientManager {
    return this.mcpManager;
  }

  /**
   * Get the dynamic tools registry for non-interactive management surfaces.
   */
  getToolsRegistry(): ToolsRegistry {
    return this.toolsRegistry;
  }

  /**
   * Get the memory manager for memory extraction and storage
   */
  getMemoryManager(): MemoryManager {
    return this.memoryManager;
  }

  /**
   * Get the LLM provider for direct model access (e.g. memory extraction)
   */
  getLlmProvider(): LLMProvider {
    return this.llm;
  }

  /**
   * Get current tool definitions for context usage calculations.
   * Used by RPC adapter to provide real context usage data.
   */
  getToolDefinitions(): import('../types.js').FunctionDefinition[] {
    const tools = this.toolManager?.toFunctionDefinitions() ?? [];
    return selectCodeModeTools(tools, this.llm?.getCapabilities?.().maxTools) ?? tools;
  }

  /**
   * Get the permission manager for mode control
   */
  getPermissionManager(): PermissionManager {
    return this.permissionManager;
  }

  /**
   * Cancel the currently active instruction loop, if any.
   * Used by ACP/RPC adapters to propagate session/cancel.
   */
  cancelCurrentInstruction(): void {
    this.peerCommunicationRuntime?.setPaused('cancelled', true);
    this.admittedInstruction?.controller.abort();
    this.activeAbortController?.abort();
  }

  setMobileRelayController(controller: MobileRelayController): void {
    this.mobileRelayController = controller;
    controller.setPairingClaimHandler(() => {
      // The full-screen header carries the connection for as long as it lasts; elsewhere a note says it once.
      if (!this.setMobileConnected(true)) {
        this.notifyUser('✓ Autohand Mobile connected to this session. See it with /devices; unpair with /devices unpair.');
      }
    });
  }

  /** Reflect the phone connection in the UI. Returns whether a standing indicator shows it. */
  setMobileConnected(connected: boolean): boolean {
    return this.inkRenderer?.setMobileConnected?.(connected) === true;
  }

  private recordTurnFailure(message: string): void {
    this.mobileTurnFailureMessage = message;
  }

  /**
   * Apply ACP mode changes to runtime and permission behavior.
   */
  applyAcpMode(modeId: string): void {
    if (this.interactionModeController) {
      if (
        modeId === 'default' ||
        modeId === 'plan' ||
        modeId === 'yolo' ||
        modeId === 'automode'
      ) {
        // The controller derives permissions from the baseline. Saving what YOLO or
        // Auto granted as the new baseline would keep it after leaving that mode.
        this.setInteractionMode(modeId);
        return;
      }
      this.setInteractionMode('default');
    }
    applyAgentAcpMode(this, modeId);
    this.baseYesMode = this.runtime.options.yes === true;
    this.baseUnrestrictedMode = this.runtime.options.unrestricted === true;
    this.baseRestrictedMode = this.runtime.options.restricted === true;
    this.baseDryRunMode = this.runtime.options.dryRun === true;
    this.basePermissionMode = this.permissionManager.getMode();
  }

  private setInteractiveAutomodeEnabled(enabled: boolean): void {
    if (this.interactionModeController) {
      if (enabled) {
        this.setInteractionMode('automode');
      } else if (this.getInteractionMode() === 'automode') {
        this.setInteractionMode('default');
      }
      return;
    }
    this.interactiveAutomodeEnabled = enabled;
    this.syncInteractiveAutomodePermissions();
  }

  private activateComputerUseAutoMode(): boolean {
    return this.instructionRunner.activateComputerUseAutoMode();
  }

  private beginComputerUseAutoMode(): () => void {
    const restore = this.interactionModeController.enterTemporaryMode('automode');
    this.inkRenderer?.setInteractionMode?.(this.getInteractionMode());
    this.persistentInput?.setStatusLine(this.formatStatusLine());
    return () => {
      restore();
      this.inkRenderer?.setInteractionMode?.(this.getInteractionMode());
      this.persistentInput?.setStatusLine(this.formatStatusLine());
    };
  }

  private getInteractionMode(): InteractionMode {
    return this.interactionModeController.getMode();
  }

  private setInteractionMode(mode: InteractionMode): InteractionMode {
    const selectedMode = this.interactionModeController.setMode(mode);
    this.inkRenderer?.setInteractionMode?.(selectedMode);
    return selectedMode;
  }

  private cycleInteractionMode(): InteractionMode {
    const selectedMode = this.interactionModeController.cycle();
    this.inkRenderer?.setInteractionMode?.(selectedMode);
    return selectedMode;
  }

  private setInteractionModePermissionProfile(
    profile: InteractionModePermissionProfile
  ): void {
    if (profile === 'unrestricted') {
      this.runtime.options.yes = true;
      this.runtime.options.unrestricted = true;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('unrestricted');
      return;
    }

    this.syncInteractiveAutomodePermissions();
  }

  private syncInteractiveAutomodePermissions(): void {
    if (this.interactiveAutomodeEnabled) {
      this.runtime.options.yes = true;
      this.runtime.options.unrestricted = true;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('unrestricted');
      return;
    }

    // CLI flags override config file settings (restricted takes precedence for safety)
    if (this.baseDryRunMode) {
      this.runtime.options.yes = false;
      this.runtime.options.unrestricted = false;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = true;
      this.permissionManager.setMode('restricted');
      return;
    }

    if (this.baseRestrictedMode) {
      this.runtime.options.yes = false;
      this.runtime.options.unrestricted = false;
      this.runtime.options.restricted = true;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('restricted');
      return;
    }

    if (this.baseUnrestrictedMode) {
      this.runtime.options.yes = true;
      this.runtime.options.unrestricted = true;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('unrestricted');
      return;
    }

    if (this.baseYesMode) {
      this.runtime.options.yes = true;
      this.runtime.options.unrestricted = false;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('interactive');
      return;
    }

    if (this.basePermissionMode === 'restricted') {
      this.runtime.options.yes = false;
      this.runtime.options.unrestricted = false;
      this.runtime.options.restricted = true;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('restricted');
      return;
    }

    if (this.basePermissionMode === 'unrestricted') {
      this.runtime.options.yes = true;
      this.runtime.options.unrestricted = true;
      this.runtime.options.restricted = false;
      this.runtime.options.dryRun = false;
      this.permissionManager.setMode('unrestricted');
      return;
    }

    this.runtime.options.yes = false;
    this.runtime.options.unrestricted = false;
    this.runtime.options.restricted = false;
    this.runtime.options.dryRun = false;
    this.permissionManager.setMode('interactive');
  }

  /**
   * Apply ACP model changes for subsequent and in-flight iterations.
   */
  applyAcpModel(modelId: string): void {
    return applyAgentAcpModel(this, modelId);
  }

  /**
   * Apply ACP config option changes to runtime behavior.
   */
  applyAcpConfigOption(configId: string, value: string): void {
    return applyAgentAcpConfigOption(this, configId, value);
  }

  /**
   * Connect ACP-provided MCP servers and refresh available MCP tools.
   */
  async connectAcpMcpServers(configs: McpServerConfig[]): Promise<void> {
    return connectAgentAcpMcpServers(this, configs);
  }

  /**
   * Apply account-managed MCP changes pulled by the background sync service.
   * This replaces the active connection set so disabled or deleted connectors
   * stop exposing their tools during the same CLI session.
   */
  async applyManagedMcpSettings(mcp: McpSettings | undefined): Promise<void> {
    this.runtime.config.mcp = mcp;
    this.runtimeMcpServers = resolveRuntimeMcpServers(this.runtime.config, {
      bare: this.runtime.options.bare || this.runtime.options.daemon === false,
      offline: this.runtime.options.offline,
    });
    await this.mcpManager.disconnectAll();
    if (mcp?.enabled !== false) {
      await this.mcpManager.connectAll(this.runtimeMcpServers);
    }
    this.syncMcpTools();
  }

  /**
   * Run a slash command with PersistentInput active so the user can type
   * while long-running commands like /learn execute.
   */
  private async runSlashCommandWithInput(command: string, args: string[]): Promise<string | null> {
    return runAgentSlashCommandWithInput(this, command, args);
  }

  /**
   * Handle a slash command (e.g., /skills, /skills install, /model)
   * Returns the command output or null if the command doesn't exist
   */
  async handleSlashCommand(
    command: string,
    args: string[] = [],
    surface: CommandUseSurface = 'interactive',
  ): Promise<string | null> {
    const execute = () => handleAgentSlashCommand(this, command, args, surface);
    return this.programStatus?.run(execute, { message: command }) ?? execute();
  }

  async trackCommandUsage(data: CommandUseData): Promise<void> {
    await this.telemetryManager.trackCommand(data);
  }

  /**
   * Check if a string is a slash command
   */
  isSlashCommand(input: string): boolean {
    return isAgentSlashCommand(this, input);
  }

  /**
   * Check if a slash command is supported (exists in the command map)
   */
  isSlashCommandSupported(command: string): boolean {
    return isAgentSlashCommandSupported(this, command);
  }

  /**
   * Parse a slash command string into command and args
   * e.g., "/skills install myskill" -> { command: "/skills install", args: ["myskill"] }
   */
  parseSlashCommand(input: string): { command: string; args: string[] } {
    return parseAgentSlashCommand(this, input);
  }

  private getToolImageStore(): ToolImageStore {
    const workspaceRoot = this.runtime.workspaceRoot;
    if (this.toolImages?.workspaceRoot !== workspaceRoot) {
      this.toolImages = { workspaceRoot, store: new ToolImageStore(workspaceRoot) };
    }
    return this.toolImages.store;
  }

  private async getMessagesWithImages(): Promise<MultimodalMessage[]> {
    const messages = this.conversation.history();
    const images = this.imageManager.getAll();

    if (images.length === 0) {
      return this.getToolImageStore().prepare(messages);
    }

    // Find the last user message to attach images to
    let lastUserMessageIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUserMessageIndex = i;
        break;
      }
    }

    // Use ImageManager's size-limited format (prevents 53MB+ payloads)
    const imageContents = await this.imageManager.toOpenAIFormat();

    const result: MultimodalMessage[] = messages.map((msg, i) => {
      if (i === lastUserMessageIndex && imageContents.length > 0) {
        return {
          ...msg,
          content: [{ type: 'text', text: msg.content }, ...imageContents],
        };
      }
      return msg;
    });

    return this.getToolImageStore().prepare(result);
  }


  /**
   * Update the spinner display (called on input change)
   * Triggers immediate re-render with current input
   */
  private updateInputLine(): void {
    return updateAgentInputLine(this);
  }

  /**
   * Force an immediate spinner render with current state
   */
  private forceRenderSpinner(): void {
    return forceRenderAgentSpinner(this);
  }

  private formatSpinnerFooter(footer: { left: string; right?: string }): string {
    return formatAgentSpinnerFooter(this, footer);
  }

  private buildSpinnerStatusText(statusLine: string, footerLine?: string): string {
    return buildAgentSpinnerStatusText(this, statusLine, footerLine);
  }

  private fitSpinnerLine(value: string, width: number): string {
    return fitAgentSpinnerLine(this, value, width);
  }

  private setSpinnerStatus(status: string): void {
    return setAgentSpinnerStatus(this, status);
  }

  private startStatusUpdates(): void {
    return startAgentStatusUpdates(this);
  }

  private stopStatusUpdates(): void {
    return stopAgentStatusUpdates(this);
  }

  private isUsingTerminalRegionsForActiveTurn(): boolean {
    return isAgentUsingTerminalRegionsForActiveTurn(this);
  }

  private setPersistentInputActivityLine(activity: string): void {
    return setAgentPersistentInputActivityLine(this, activity);
  }

  private ensureSpinnerRunning(): void {
    return ensureAgentSpinnerRunning(this);
  }

  private resumeSpinnerAfterModalPause(): void {
    return resumeAgentSpinnerAfterModalPause(this);
  }

  /**
   * Pause all UI (status updates, spinner, persistent input, ink renderer),
   * execute a callback, then restore everything. Used by confirmAction,
   * executeAskFollowupQuestion, and handlePlanCreated.
   */
  private async withModalPause<T>(fn: () => Promise<T>): Promise<T> {
    return withProgramStatusPrompt('Waiting for input', () => withAgentModalPause(this, fn));
  }

  private async requestResearchPublication(reportPath: string): Promise<string> {
    const authClient = new AuthClient();
    const publicationClient = new OpenResearchClient();
    const publicationController = new AbortController();
    const shutdownSignal = this.runtimeResourceShutdownController.signal;
    const abortPublication = () => publicationController.abort(shutdownSignal.reason);
    if (shutdownSignal.aborted) {
      abortPublication();
    } else {
      shutdownSignal.addEventListener('abort', abortPublication, { once: true });
    }
    const service = new ResearchPublicationService({
      validateReport: validateResearchMarkdownPath,
      buildDraft: buildResearchPublicationDraft,
      verifyUnchanged: assertResearchPublicationDraftUnchanged,
      validateSession: async (token: string) => {
        try {
          return await authClient.validateSession(token);
        } catch {
          throw new ResearchPublicationError(
            'The current Autohand login could not be validated.',
            'network',
            'auth_validation_unavailable',
          );
        }
      },
      publish: (draft, token, options) => publicationClient.publish(draft, token, options),
      prompts: new TerminalResearchPublicationPrompts(),
    });
    const ci = process.env.CI?.toLowerCase();
    const interactive = process.stdin.isTTY === true
      && process.stdout.isTTY === true
      && ci !== '1'
      && ci !== 'true'
      && process.env.AUTOHAND_NON_INTERACTIVE !== '1'
      && this.runtime.isRpcMode !== true
      && this.runtime.isCommandMode !== true
      && !this.runtime.options.prompt
      && !this.shouldExit;
    const runOffer = () => service.offer({
      workspaceRoot: this.runtime.workspaceRoot,
      reportPath,
      token: this.runtime.config.auth?.token,
      interactive,
      apiBaseUrl: defaultOpenResearchOrigin(),
      signal: publicationController.signal,
    });
    // The post-turn modal exposes no active ESC signal after confirmation; shutdown remains cancellable.
    try {
      const outcome = interactive
        ? await this.withModalPause(runOffer)
        : await runOffer();
      return formatResearchPublicationOutcome(outcome, reportPath);
    } finally {
      shutdownSignal.removeEventListener('abort', abortPublication);
    }
  }

  private async runPostTurnAction(
    action: PendingPostTurnAction,
    turnSucceeded: boolean,
  ): Promise<string | null> {
    return executePendingPostTurnAction(
      this.createPostTurnActionHost(),
      action,
      turnSucceeded,
    );
  }

  private createPostTurnActionHost(): PostTurnActionHost {
    const agent = this;

    return {
      get interactiveAutomodeEnabled() { return agent.interactiveAutomodeEnabled; },
      requestResearchPublication: (reportPath) => agent.requestResearchPublication(reportPath),
      runtime: agent.runtime,
      runtimeResourceShutdownController: agent.runtimeResourceShutdownController,
      get shouldExit() { return agent.shouldExit; },
    };
  }

  private updateContextUsage(messages: LLMMessage[], tools?: import('../types.js').FunctionDefinition[]): void {
    return updateAgentContextUsage(this as unknown as AgentContextRuntimeHost, messages, tools);
  }

  /**
   * Ensure stdin is in a known good state for readline input.
   * This is called after operations that may interfere with stdin state,
   * such as hook execution with shell: true.
   */
  private ensureStdinReady(): void {
    const stdin = process.stdin as NodeJS.ReadStream;
    if (!stdin.isTTY) return;

    // When the Ink renderer is active, it manages raw mode and readable
    // listeners via its own reference counting. External manipulation breaks
    // Ink 7's stdin handling and leaves the composer unresponsive.
    if (this.inkRenderer?.isRunning()) {
      return;
    }

    // When persistent input is active, it owns raw mode and key handling.
    // Do not override stdin state between queued turns.
    if (this.persistentInputActiveTurn) {
      return;
    }

    // Ensure stdin is not paused and is readable
    // Some operations (like shell spawns) can leave stdin in an unexpected state
    try {
      // First, ensure raw mode is off (readline will set it as needed)
      if (typeof stdin.setRawMode === 'function' && (stdin as any).isRaw) {
        safeSetRawMode(stdin, false);
      }

      // Resume stdin if it was paused
      if (stdin.isPaused()) {
        stdin.resume();
      }

      // Re-apply keypress events setup (idempotent operation)
      safeEmitKeypressEvents(stdin);
    } catch {
      // Ignore errors - best effort restoration
    }
  }

  setVersionCheckResult(result: VersionCheckResult): void {
    this.versionCheckResult = result;
    // The status line renders the update notice from this field, so repaint it
    // now instead of waiting for an unrelated render to pick the change up.
    this.emitStatus();
  }

  private formatStatusLine(): { left: string; right: string } {
    return formatAgentStatusLine(this as unknown as AgentContextRuntimeHost);
  }

  private printUserInstructionToChatLog(instruction: string): void {
    const normalized = instruction.replace(/\r\n/g, '\n').trim();
    if (!normalized) {
      return;
    }

    // Use InkRenderer if available
    if (this.useInkRenderer && this.inkRenderer) {
      if (consumeAgentInkSubmittedInstructionEcho(this, normalized)) {
        return;
      }
      this.inkRenderer.addUserMessage(normalized);
      return;
    }

    const lines = normalized.split('\n');
    const usingTerminalRegions = this.persistentInputActiveTurn &&
      process.env.AUTOHAND_TERMINAL_REGIONS !== '0';
    if (usingTerminalRegions) {
      this.persistentInput.writeAbove(`${chalk.white(`› ${lines[0] ?? ''}`)}\n`);
      for (const line of lines.slice(1)) {
        this.persistentInput.writeAbove(`${chalk.white(`  ${line}`)}\n`);
      }
      return;
    }

    console.log(chalk.white(`\n› ${lines[0] ?? ''}`));
    for (const line of lines.slice(1)) {
      console.log(chalk.white(`  ${line}`));
    }
  }

  private flushMcpStartupSummaryIfPending(): void {
    this.mcpStartupCoordinator.flushSummaryIfPending();
  }

  private async resetConversationContext(): Promise<void> {
    return resetAgentConversationContext(this as unknown as AgentContextRuntimeHost);
  }

  /**
   * Generate an explicit session bootstrap note that surfaces the most
   * important context — memories, AGENTS.md, skills, and project structure —
   * as a coherent "here's what you should know" block. This is injected as a
   * system note so the LLM explicitly sees it, rather than passively hoping it
   * notices buried system prompt content.
   */
  private async generateSessionBootstrap(): Promise<string> {
    return generateAgentSessionBootstrap(this as unknown as AgentContextRuntimeHost);
  }

  /**
   * Inject the session bootstrap into the conversation. Called once per
   * session start (new CLI invocation, /new, /clear, or resumed session).
   */
  private async injectSessionBootstrap(): Promise<void> {
    return injectAgentSessionBootstrap(this as unknown as AgentContextRuntimeHost);
  }

  private availableProviders(): ProviderName[] {
    const providers: ProviderName[] = [];
    if (this.runtime.config.openrouter) providers.push('openrouter');
    if (this.runtime.config.anthropic) providers.push('anthropic');
    if (this.runtime.config.ollama) providers.push('ollama');
    if (this.runtime.config.llamacpp) providers.push('llamacpp');
    if (this.runtime.config.openai) providers.push('openai');
    if (this.runtime.config.mlx) providers.push('mlx');
    if (this.runtime.config.llmgateway) providers.push('llmgateway');
    if (this.runtime.config.zai) providers.push('zai');
    if (this.runtime.config.sakana) providers.push('sakana');
    if (this.runtime.config.bedrock && isAwsBedrockProviderEnabled(this.runtime.config)) providers.push('bedrock');
    return providers.length ? providers : ['openrouter'];
  }


  private getNotificationGuards() {
    return getAgentNotificationGuards(this as unknown as AgentSessionAccountingHost);
  }

  private getCompletionNotificationBody(): string {
    return getAgentCompletionNotificationBody(this as unknown as AgentSessionAccountingHost);
  }

  private normalizeCompletionNotificationBody(raw: string): string {
    return normalizeAgentCompletionNotificationBody(
      this as unknown as AgentSessionAccountingHost,
      raw
    );
  }

  steerActiveInstruction(text: string): Promise<boolean> {
    return steerAgentActiveInstruction(this, text);
  }

  /** Marks the tab amber while a confirmation or question waits on the user. */
  private beginAwaitingInput(): void {
    this.peerAwaitingInputCount += 1;
    this.terminalTitle?.setState('waiting');
    this.peerCommunicationRuntime?.setPaused('permission', true);
  }

  private endAwaitingInput(): void {
    this.peerAwaitingInputCount = Math.max(0, this.peerAwaitingInputCount - 1);
    if (this.peerAwaitingInputCount === 0) this.terminalTitle?.setState('working');
    this.peerCommunicationRuntime?.setPaused('permission', this.modalActive || this.peerAwaitingInputCount > 0);
  }

  private async confirmDangerousAction(
    message: string,
    context?: { tool?: string; path?: string; command?: string }
  ): Promise<PermissionPromptResult> {
    this.beginAwaitingInput();
    try {
      return await confirmAgentDangerousAction(this, message, context);
    } finally {
      this.endAwaitingInput();
    }
  }

  /**
   * Request access to a directory outside the workspace.
   * In RPC mode, sends a notification to the client for user approval.
   * In interactive mode, shows a modal prompt.
   */
  private directoryAccessCallback?: (path: string, reason?: string) => Promise<string | undefined>;

  setDirectoryAccessCallback(callback: (path: string, reason?: string) => Promise<string | undefined>): void {
    return setAgentDirectoryAccessCallback(this, callback);
  }

  private async requestDirectoryAccess(dirPath: string, reason?: string): Promise<string | undefined> {
    return requestAgentDirectoryAccess(this, dirPath, reason);
  }

  /**
   * Handle ask_followup_question tool with proper TUI coordination.
   * Uses Ink-based question modal for consistent UX.
   */
  private async executeAskFollowupQuestion(
    question: string,
    suggestedAnswers?: string[]
  ): Promise<string> {
    this.beginAwaitingInput();
    try {
      return await executeAgentAskFollowupQuestion(this, question, suggestedAnswers);
    } finally {
      this.endAwaitingInput();
    }
  }

  /**
   * Handle plan creation - sets plan on manager and confirms to the LLM.
   * This is called when the LLM uses the `plan` tool.
   *
   * The acceptance modal is NOT shown here. The LLM must call `exit_plan_mode`
   * when ready to present the plan for approval.
   */
  private async handlePlanCreated(plan: import('../modes/planMode/types.js').Plan, filePath: string): Promise<string> {
    return handleAgentPlanCreated(this, plan, filePath);
  }

  /**
   * Handle exit_plan_mode tool - presents the plan to the user for approval.
   * This transitions from planning phase to execution (or back to planning
   * if the user rejects).
   */
  private async handleExitPlanMode(_summary?: string): Promise<ToolActionOutcome> {
    return handleAgentExitPlanMode(this, _summary);
  }

  private resolveWorkspacePath(relativePath: string): string {
    return resolveAgentWorkspacePath(this, relativePath);
  }

  private async switchWorkspaceContext(workspaceRoot: string): Promise<void> {
    return switchAgentWorkspaceContext(this, workspaceRoot);
  }

  private async enterSessionWorktree(name?: string): Promise<string> {
    return enterAgentSessionWorktree(this, name);
  }

  private handleSkillTool(
    action: Extract<AgentAction, { type: 'skill' }>
  ): ToolActionOutcome {
    return handleAgentSkillTool(this, action);
  }

  private async executeSleepTool(seconds: number, reason?: string): Promise<string> {
    return executeAgentSleepTool(this, seconds, reason);
  }

  private async exitSessionWorktree(keep = false, discardChanges = false): Promise<string> {
    return exitAgentSessionWorktree(this, keep, discardChanges);
  }

  private isDestructiveCommand(command: string): boolean {
    return isAgentDestructiveCommand(this, command);
  }

  setStatusListener(listener?: (snapshot: AgentStatusSnapshot) => void): void {
    return setAgentStatusListener(this as unknown as AgentSessionAccountingHost, listener);
  }

  setOutputListener(listener?: (event: AgentOutputEvent) => void): void {
    return setAgentOutputListener(this as unknown as AgentSessionAccountingHost, listener);
  }

  /** The last final message this run emitted; command mode validates it against --output-schema. */
  lastEmittedMessage?: string;

  /** Requests, tokens, and time this run may spend; undefined when no limit is set. */
  runBudget?: RunBudget;

  /** Command mode uses this to publish a validated result or a terminal error. */
  emitCommandOutput(event: AgentOutputEvent): void {
    this.emitOutput(event);
  }

  setFollowupQuestionCallback(
    callback: (question: string, suggestedAnswers?: string[]) => Promise<string | null | undefined>
  ): void {
    this.followupQuestionCallback = callback;
  }

  /**
   * Set a callback for confirmation prompts (used by RPC mode)
   * When set, this callback is used instead of the default Modal prompt
   */
  setConfirmationCallback(
    callback: (message: string, context?: { tool?: string; path?: string; command?: string }) => Promise<PermissionPromptResponse>
  ): void {
    this.confirmationCallback = callback;
  }

  private getDisplayErrorMessage(error: unknown): string {
    const storage = readStorageCapacityError(error);
    if (storage) return storage.message;
    if (error instanceof Error && error.message.trim()) {
      return error.message;
    }

    const fallback = String(error ?? '').trim();
    return fallback || 'Unknown error occurred';
  }

  private reportInteractiveLoopError(errorMessage: string): void {
    this.emitOutput({ type: 'error', content: errorMessage });

    if (this.persistentInputActiveTurn) {
      this.promptSeedInput = this.persistentInput.getCurrentInput();
      this.persistentInput.stop();
      this.persistentInputActiveTurn = false;
    }

    console.error(chalk.red('\nAn error occurred:'));
    console.error(chalk.red(errorMessage));
  }

  private writeDebugLine(message: string): void {
    const line = message.endsWith('\n') ? message : `${message}\n`;

    // Defer debug output while the readline prompt is active so async
    // callbacks (e.g. SuggestionEngine) don't corrupt the prompt box.
    if (this.readlinePromptActive && !this.persistentInputActiveTurn) {
      this.deferredDebugLines.push(line);
      return;
    }

    if (this.inkRenderer?.isRunning?.()) {
      this.inkRenderer.addNotification(message.trim());
      return;
    }

    if (
      this.persistentInputActiveTurn &&
      process.env.AUTOHAND_TERMINAL_REGIONS !== '0'
    ) {
      this.persistentInput.pause();
      try {
        process.stderr.write(line);
      } finally {
        this.persistentInput.resume();
      }
      return;
    }

    process.stderr.write(line);
  }

  private flushDeferredDebugLines(): void {
    if (this.deferredDebugLines.length === 0) return;
    const lines = this.deferredDebugLines.splice(0);
    for (const line of lines) {
      process.stderr.write(line);
    }
  }

  private emitOutput(event: AgentOutputEvent): void {
    return emitAgentOutput(this as unknown as AgentSessionAccountingHost, event);
  }

  private emitStatus(): void {
    emitAgentStatus(this as unknown as AgentSessionAccountingHost);
    this.activeAgentHeartbeat?.update(this.isInstructionActive ? 'working' : 'idle').catch(() => {});
  }

  /** How the most recent turn ended: an interrupted turn is distinct from a failed one. */
  getLastTurnOutcome(): import('../types.js').TurnOutcome | undefined {
    return this.lastTurnOutcome;
  }

  getStatusSnapshot(): AgentStatusSnapshot {
    return getAgentStatusSnapshot(this as unknown as AgentSessionAccountingHost);
  }

  private async startActiveAgentHeartbeat(): Promise<void> {
    if (this.runtime.options.daemon === false) return;
    if (this.runtimeResourceShutdownPromise || this.runtimeResourceShutdownController?.signal.aborted) return;

    const previousHeartbeat = this.activeAgentHeartbeat;
    await previousHeartbeat?.stop().catch(() => {});
    const previousPeers = this.peerRuntime;
    this.peerRuntime = undefined;
    await previousPeers?.close();
    if (this.runtimeResourceShutdownPromise || this.runtimeResourceShutdownController?.signal.aborted) return;

    const session = this.sessionManager.getCurrentSession();
    const sessionId = session?.metadata.sessionId;
    if (sessionId) {
      this.peerAwareness.setSessionId(sessionId);
    }
    await this.peerAwareness.adoptRepoBaseline().catch(() => {});

    if (session && isPeerCommunicationAvailable(this.runtime.config.sessions?.communication)) {
      let activatePeerRuntime = () => {};
      const peerRuntimeReady = new Promise<void>(resolve => { activatePeerRuntime = resolve; });
      this.peerRuntime = await AgentPeerRuntime.start({
        home: AUTOHAND_HOME, workspaceRoot: this.runtime.workspaceRoot, sessionId: session.metadata.sessionId,
        policy: this.runtime.config.sessions?.communication, heartbeatManagedExternally: true,
        activity: () => ({ phase: this.peerAwaitingInputCount ? 'waiting_input' : this.isInstructionActive ? 'thinking' : 'idle' }),
        appendContext: (message, recordId) => session.appendContext(message, recordId),
        addContext: content => this.conversation.addMessage({ role: 'user', content }),
        notify: message => { if (this.inkRenderer) this.inkRenderer.addNotification(message); else this.notifyUser(message); },
        emitOutput: event => this.emitOutput(event),
        requestAutoTurn: async () => {
          await peerRuntimeReady;
          if (!this.peerRuntime || this.shouldExit || this.runtimeResourceShutdownController.signal.aborted) return false;
          const text = 'Process the newly received external peer messages within the existing user goal and local permissions. Reply through peer tools only when useful.';
          if (this.runtime.isRpcMode || this.runtime.isCommandMode) {
            if (this.isInstructionActive || this.instructionAdmissionCount) return false;
            await this.runInstruction(text, { peerAutomatic: true, echoInTranscript: false, environmentBootstrap: 'skip' });
          } else {
            this.pendingInkInstructions.push(createQueuedAgentInstruction({ text, echoInTranscript: false,
              executionPolicy: { environmentBootstrap: 'skip', peerAutomatic: true } }));
            this.inkInstructionResolver?.();
            this.inkInstructionResolver = null;
            if (this.readlinePromptActive) {
              const { promptSuspend } = await import('../ui/inputPrompt.js');
              promptSuspend();
            }
          }
        },
        onError: error => this.notifyUser(`Peer communication: ${error instanceof Error ? error.message : String(error)}`),
      }).catch(error => {
        this.notifyUser(`Peer communication unavailable: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      });
      activatePeerRuntime();
    }
    if (this.runtimeResourceShutdownPromise || this.runtimeResourceShutdownController.signal.aborted) {
      await this.peerRuntime?.close();
      this.peerRuntime = undefined;
      return;
    }

    const heartbeat = new ActiveAgentHeartbeat(
      new ActiveAgentRegistry(this.peerMessaging?.policy.coordinationDirectory
        ? path.join(this.peerMessaging.policy.coordinationDirectory, 'active-agents') : undefined),
      {
        runtime: this.runtime,
        getProvider: () => this.activeProvider,
        getSession: () => this.sessionManager.getCurrentSession(),
        getCommunication: () => this.peerMessaging?.getAdvertisement(),
        getStatusSnapshot: () => this.getStatusSnapshot(),
        getActivity: () => buildActivity({
          isInstructionActive: this.isInstructionActive,
          awaitingInput: this.peerAwaitingInputCount > 0,
          activeTool: this.currentPeerToolName,
          instruction: this.currentInstructionText,
          command: this.currentPeerCommand,
          pathsWritten: this.peerAwareness.getPathsWritten(),
          claims: this.peerAwareness.getClaims(),
          headRef: this.peerAwareness.getRepoBaseline(),
        }),
        onHeartbeat: async (record) => {
          this.peerAwareness.setSessionId(record.sessionId);
          await this.refreshPeerAwareness();
          await this.peerMessaging?.list().catch(() => {});
          this.inkRenderer?.refreshPeers();
        },
      },
    );
    this.activeAgentHeartbeat = heartbeat;
    await heartbeat.start();
    if (
      this.runtimeResourceShutdownPromise
      || this.runtimeResourceShutdownController?.signal.aborted
      || this.activeAgentHeartbeat !== heartbeat
    ) {
      if (this.activeAgentHeartbeat === heartbeat) this.activeAgentHeartbeat = null;
      await heartbeat.stop().catch(() => {});
    }
  }

  private async stopActiveAgentHeartbeat(): Promise<void> {
    const heartbeat = this.activeAgentHeartbeat;
    this.activeAgentHeartbeat = null;
    await heartbeat?.stop().catch(() => {});
    const peers = this.peerRuntime;
    this.peerRuntime = undefined;
    await peers?.close();
  }

  private async updateActiveAgentHeartbeat(status?: 'idle' | 'working'): Promise<void> {
    await this.activeAgentHeartbeat?.update(status ?? (this.isInstructionActive ? 'working' : 'idle'));
  }

  private setPeerToolActivity(activity?: { tool: string; command?: string }): void {
    if (activity) {
      this.peerActiveToolCount += 1;
      this.currentPeerToolName = activity.tool;
      this.currentPeerCommand = activity.command;
      return;
    }
    this.peerActiveToolCount = Math.max(0, this.peerActiveToolCount - 1);
    if (this.peerActiveToolCount === 0) {
      this.currentPeerToolName = undefined;
      this.currentPeerCommand = undefined;
    }
  }

  private emitPeerWarning(warning: PeerWarning): void {
    if (this.inkRenderer) {
      this.inkRenderer.addNotification(warning.message);
      return;
    }
    this.notifyUser(warning.message);
  }

  private notifyPeerJoin(peerCount: number): void {
    const count = Math.max(1, peerCount);
    const message = `${count} other session${count === 1 ? '' : 's'} joined this project · /peers`;
    if (this.inkRenderer) {
      this.inkRenderer.upsertNotification('peer-join', message);
      return;
    }
    this.notifyUser(message);
  }

  private async refreshPeerAwareness(): Promise<void> {
    const refresh = await this.peerAwareness.refresh();
    for (const warning of refresh.warnings) {
      this.emitPeerWarning(warning);
    }
    if (refresh.joined.length > 0) {
      this.notifyPeerJoin(this.peerAwareness.getPeers().length);
    }
    this.syncProviderModelStatusLine();
  }
}
