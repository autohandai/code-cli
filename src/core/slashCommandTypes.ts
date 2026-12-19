import type { MobileMcpServersSource } from '../mobile/MobileMcpServers.js';
import type { GoalRuntimeContinuity } from '../goals/GoalContinuity.js';
import type { UndoCommandContext } from '../commands/undo.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SessionManager, Session } from '../session/SessionManager.js';
import type { LLMProvider } from '../providers/LLMProvider.js';
import type { MemoryManager } from '../memory/MemoryManager.js';
import type { PermissionManager } from '../permissions/PermissionManager.js';
import type { HookManager } from './HookManager.js';
import type { SkillsRegistry } from '../skills/SkillsRegistry.js';
import type { AutomodeManager } from './AutomodeManager.js';
import type { FileActionManager } from '../actions/filesystem.js';
import type { McpClientManager } from '../mcp/McpClientManager.js';
import type { BackgroundProcessRegistry } from './agent/BackgroundProcessRegistry.js';
import type { TeamManager } from './teams/TeamManager.js';
import type { RepeatManager } from './RepeatManager.js';
import type { LoadedConfig, ProviderName } from '../types.js';
import type { ToolsRegistry } from './toolsRegistry.js';
import type { UsageLimitRow } from '../commands/usage.js';
import type {
  MobileImageAttachment,
  MobilePermissionMode,
} from '../mobile/MobileHandoffClient.js';
import type {
  MobileClaimedTurnContext,
  MobileComposerCommandAvailability,
  MobileComposerCommandDispatcher,
  MobilePermissionModeChange,
  MobileConnection,
  MobileRelayController,
} from '../mobile/MobileRelay.js';
import type { ExtensionService } from '../extensions/ExtensionService.js';
import type { PendingPostTurnAction, QueuedInstructionPolicy } from './agent/PostTurnActionCoordinator.js';
import type { InteractionMode } from './agent/InteractionModeController.js';
import type { AnnouncementManagerContract } from '../announcements/AnnouncementManager.js';
import type { AccountEntitlement } from '../auth/AuthClient.js';
import type { GoalEventData } from '../telemetry/types.js';
import type { DecisionDispatcher } from '../decisions/index.js';

export interface SlashCommandContext {
    goalContinuity?: GoalRuntimeContinuity;
    listWorkspaceFiles?: () => Promise<void>;
    printGitDiff?: () => void;
    getLastTurn?: UndoCommandContext['getLastTurn'];
    undoTurnMutations?: UndoCommandContext['undoTurnMutations'];
    removeLastTurn?: UndoCommandContext['removeLastTurn'];
    promptModelSelection: () => Promise<void>;
    promptApprovalMode?: () => Promise<void>;
    createAgentsFile: () => Promise<void>;
    resetConversation: (summary?: string) => void | Promise<void>;
    startNewSession?: () => Promise<unknown>;
    commandSignal?: AbortSignal;
    backgroundServicesEnabled?: boolean;
    decisionDispatcher?: DecisionDispatcher;
    setComposerInput?: (text: string) => void;
    sessionManager: SessionManager;
    currentSession?: Session;
    /** Called after /rename so surfaces such as the terminal title pick up the new name. */
    onSessionRenamed?: () => void;
    memoryManager: MemoryManager;
    permissionManager: PermissionManager;
    /** Hook manager for /hooks commands */
    hookManager?: HookManager;
    hookAuthoring?: Pick<import('./HookAuthoringService.js').HookAuthoringService, 'create'>;
    llm: LLMProvider;
    workspaceRoot: string;
    model: string;
    /** Current provider name (for /status) */
    provider?: ProviderName;
    /** Full config object (for /status and /theme) */
    config?: LoadedConfig;
    /** Get current context percentage remaining (for /status) */
    getContextPercentLeft?: () => number;
    /** Get current total tokens used (for /status) */
    getTotalTokensUsed?: () => number;
    /** Get whether token usage is exact provider-reported usage or unavailable */
    getTokenUsageStatus?: () => 'actual' | 'unavailable';
    /** Get current model context window in tokens */
    getContextWindow?: () => number;
    /** Get provider/account usage limits when available */
    getUsageLimits?: () => UsageLimitRow[] | undefined;
    /** Resolve the signed-in Autohand account's plan and catalog-backed limits. */
    getAccountEntitlement?: () => Promise<AccountEntitlement | null>;
    /** Evaluate a feature flag using the active local/remote feature state */
    isFeatureEnabled?: (key: string, localDefault?: boolean) => boolean;
    /** Track feature activation without affecting command behavior */
    trackFeatureActivation?: (key: string, metadata?: Record<string, unknown>) => void | Promise<void>;
    /**
     * Reports a goal transition. Separate from `trackFeatureActivation`,
     * which reaches the feature-flag manager rather than telemetry, so a
     * goal reported through it would never leave the machine.
     */
    trackGoalEvent?: (data: GoalEventData) => void | Promise<void>;
    /** Refresh feature-gated runtime surfaces after a feature toggle changes config. */
    refreshFeatureGatedTools?: () => void;
    /** Refresh the active composer status/help line after display settings change. */
    refreshStatusLine?: () => void;
    /** After `/account` changes the chosen account: re-read the plan and rebuild the hosted provider. */
    applyAccountChange?: () => Promise<void>;
    /** Process-scoped CLI announcement state and actions. */
    announcementManager?: AnnouncementManagerContract;
    /** Skills registry for /skills commands */
    skillsRegistry?: SkillsRegistry;
    getSkillLearningContext?: () => Promise<import('../commands/skill-learning.js').SkillLearningCommandContext>;
    /** Meta-tools registry for /tools commands */
    toolsRegistry?: ToolsRegistry;
    /** Declarative extension lifecycle service for /extensions commands. */
    extensionService?: ExtensionService;
    /** Refresh extension-owned tools and agents after a lifecycle mutation. */
    refreshDynamicExtensions?: (options?: { force?: boolean }) => Promise<void>;
    /** Auto-mode manager for /automode commands */
    automodeManager?: AutomodeManager;
    /** Interactive auto-mode toggle state for /automode commands */
    isInteractiveAutomodeEnabled?: () => boolean;
    /** Toggle interactive auto-mode state for /automode commands */
    setInteractiveAutomodeEnabled?: (enabled: boolean) => void;
    /** Read the canonical interactive editing mode. */
    getInteractionMode?: () => InteractionMode;
    /** Select one canonical interactive editing mode. */
    setInteractionMode?: (mode: InteractionMode) => InteractionMode;
    /** MCP client manager for /mcp commands */
    mcpManager?: McpClientManager;
    /** Registry of currently running background shell processes, for /ps and /stop */
    backgroundProcessRegistry?: BackgroundProcessRegistry;
    /** File action manager for /add-dir commands */
    fileManager?: FileActionManager;
    /** Additional directories added via --add-dir or /add-dir */
    additionalDirs?: string[];
    /** Callback to add an additional directory at runtime */
    addAdditionalDir?: (dir: string) => void;
    /** Toggle context compaction on/off */
    toggleContextCompaction?: () => void;
    /** Check if context compaction is enabled */
    isContextCompactionEnabled?: () => boolean;
    /** Whether running in non-interactive mode (RPC/ACP) where stdin is not a TTY */
    isNonInteractive?: boolean;
    runCancellableOperation?: <T>(operation: (signal: AbortSignal) => Promise<T>) => Promise<T>;
    /** Called before /learn shows a modal (pause persistent input) */
    onBeforeModal?: () => void | Promise<void>;
    /** Called after /learn modal closes (resume persistent input) */
    onAfterModal?: () => void | Promise<void>;
    /** Opens the session survey above the composer; false when it cannot be shown there. */
    requestFeedbackSurvey?: () => boolean;
    /** Tells the user something after the command has returned, e.g. when background work finishes. */
    notifyUser?: (message: string) => void;
    repositoryReadiness?: import('./agent/RepositoryReadiness.js').RepositoryReadiness | null;
    /** Called with the top recommended skill slug from /learn for install hint */
    onTopRecommendation?: (slug: string) => void;
    /** Team manager for /team and /tasks commands */
    teamManager?: TeamManager;
    /** Toggle the expanded live team activity view. */
    onToggleTeamView?: (visible: boolean) => void;
    /** Swarm manager for /swarm commands */
    swarmManager?: import('../commands/swarm.js').SwarmManagerLike;
    /** Toggle the interactive swarm panel. */
    onToggleSwarmView?: (visible: boolean, initialTab?: 'roster' | 'board' | 'plan') => void;
    /** Start a swarm goal by activating swarm tools and queuing the coordinator prompt. */
    onStartSwarmGoal?: (goal: string) => Promise<void> | void;
    /** Register or unregister swarm tools on the active ToolManager. */
    syncSwarmTools?: (active: boolean) => void;
    /** Dream engine controller for /dream commands */
    dreamEngine?: import('../commands/dream.js').DreamEngineController;
    /** Update in-memory dream settings when changed via /dream */
    onDreamConfigChange?: (update: Partial<import('./dream/types.js').DreamConfig>) => void | Promise<void>;
    /** Open the interactive Ink dream review panel. */
    onOpenDreamReview?: (entries: import('./dream/types.js').DreamReviewEntry[]) => void;
    onOpenDreamDialog?: () => void;
    getReplInspectorSnapshot?: () => import('../ui/ink/ReplInspectorPanel.js').ReplInspectorSnapshot;
    onOpenReplInspector?: (snapshot: import('../ui/ink/ReplInspectorPanel.js').ReplInspectorSnapshot) => void;
    onOpenExtensionView?: (
      view: import('../extensions/ExtensionRuntimeHost.js').ExtensionRuntimeView,
      options: { workspaceRoot: string; args: string[]; props?: Record<string, unknown> },
    ) => Promise<string | null>;
    onOpenEditor?: () => Promise<string | null>;
    onToggleAgentRunsView?: (visible: boolean, source?: import('./agents/AgentRunStore.js').AgentRunSource) => void;
    /** Toggle the expanded persistent goal queue view. */
    onToggleGoalView?: (visible: boolean) => void;
    /** Peer awareness manager for /peers command */
    peerAwareness?: import('../session/peers/PeerAwarenessManager.js').PeerAwarenessManager;
    peerMessaging?: import('../session/peers/PeerMessaging.js').PeerClient;
    onPeerDraft?: (draft: import('../ui/peerMention.js').PeerComposerDraft) => void;
    /** Repeat manager for /repeat recurring prompt scheduling */
    repeatManager?: RepeatManager;
    /** Queue an instruction to be sent to the LLM on the next turn (not displayed to user) */
    queueInstruction?: (instruction: string, postTurnAction?: PendingPostTurnAction, policy?: QueuedInstructionPolicy) => void;
    /**
     * Ask the surface to show this command's result collapsed under a one-line summary, with the
     * full text behind its expand gesture. Surfaces that cannot expand print the result as usual.
     */
    collapseResult?: (summary: string) => void;
    /** Run the consent-gated Open Research publication flow for a saved report. */
    requestResearchPublication?: (reportPath: string) => Promise<string>;
    /** Queue a visible user instruction, matching a typed prompt in the interactive UI */
    enqueueInstruction?: (instruction: string) => void;
    /** Queue an instruction received from the mobile relay. */
    enqueueMobileInstruction?: (instruction: string, turn: MobileClaimedTurnContext) => void;
    /** Queue a typed mobile composer command at the serialized CLI lifecycle boundary. */
    dispatchMobileComposerCommand?: MobileComposerCommandDispatcher;
    /** Report whether an allowlisted mobile command is enabled in the live CLI runtime. */
    isMobileComposerCommandAvailable?: MobileComposerCommandAvailability;
    /** Queue a visible mobile instruction and hydrate its image attachments */
    enqueueInstructionWithImages?: (instruction: string, images: MobileImageAttachment[]) => void;
    /** Queue a mobile instruction and hydrate its image attachments. */
    enqueueMobileInstructionWithImages?: (
      instruction: string,
      images: MobileImageAttachment[],
      turn: MobileClaimedTurnContext
    ) => void;
    /** This session's MCP servers, for the phone's Connectors list (names and state only). */
    mobileMcpServers?: MobileMcpServersSource;
    /** Called after /go starts the live mobile relay. */
    onMobileRelayReady?: (controller: MobileRelayController) => void;
    /** Surface the first confirmed iPhone claim for the active mobile relay. */
    onMobileConnected?: (message: string) => void;
    /** Surface revocation of the active mobile relay pairing. */
    onMobileDisconnected?: (message: string) => void;
    /** Background lanes, for /lanes and /lane. */
    lanes?: import('../commands/lanes.js').LanesCommandContext;
    /** The phone pairing of this session, for /devices. */
    mobileDevices?: {
      connection: () => MobileConnection | null;
      unpair: () => Promise<boolean>;
    };
    /** Apply a mobile-selected permission mode to the active CLI session. */
    applyMobilePermissionMode?: (mode: MobilePermissionMode) => MobilePermissionModeChange;
    /** Event emitter for RPC/ACP mode notifications */
    eventEmitter?: {
        emit: (event: string, data?: unknown) => void;
    };
    /** Set YOLO mode pattern (e.g. 'allow:*' or undefined to clear) */
    setYoloMode?: (pattern: string | undefined) => void;
    /** Clear the terminal screen / Ink UI (used by /clear, /new) */
    clearScreen?: () => void;
    /** Restore an existing session into the active conversation and UI. */
    restoreSession?: (sessionId: string) => Promise<void>;
    /** Restore an already loaded session without a duplicate disk read. */
    restoreLoadedSession?: (session: Session) => Promise<void>;
    /** Move the active CLI session to another working directory (used when opening a session saved elsewhere). */
    switchWorkspace?: (workspaceRoot: string) => Promise<void>;
}

export interface SlashCommandSubcommand {
  name: string;
  description: string;
}

export interface SlashCommand {
  command: string;
  description: string;
  implemented: boolean;
  prd?: string;
  /** Optional subcommands for slash commands that support them (e.g. /learn deep) */
  subcommands?: SlashCommandSubcommand[];
}
