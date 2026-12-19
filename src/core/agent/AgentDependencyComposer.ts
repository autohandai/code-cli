/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import { UnattendedApprovalTracker } from '../../permissions/unattended.js';
import { resolveRunToolScope } from '../../permissions/runToolScope.js';
import { RunBudget } from './RunBudget.js';
import { SessionAutoNamer } from './SessionAutoNamer.js';
import { RepositoryReadiness } from './RepositoryReadiness.js';
import { AxoResponder } from './AxoResponder.js';
import { isPeerCommunicationAvailable } from '../../session/peers/PeerSettings.js';
import { syncAgentTerminalTitleName } from './AgentSessionTitle.js';
import type { PeerComposerDraft } from '../../ui/peerMention.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { FileActionManager, type FileMutationTurn } from '../../actions/filesystem.js';
import { saveConfig, getProviderConfig } from '../../config.js';
import type { LLMProvider } from '../../providers/LLMProvider.js';
import { resolveRuntimeContextWindow } from '../../providers/runtimeContextWindow.js';
import { getOpenRouterModelContextWindow } from '../../providers/modelCapabilities.js';
import { getHelpOrderedSlashCommands, promptInterrupt, promptNotify } from '../../ui/inputPrompt.js';
import { isShellCommand, parseShellCommand } from '../../ui/shellCommand.js';
import { shouldUseInkRenderer } from '../../ui/inkMode.js';
import { getCustomProviderConfig } from '../../providers/customProviders.js';
import { getContextWindow, resolveConfiguredContextWindow } from '../context/tokenizer.js';
import { GitIgnoreParser } from '../../utils/gitIgnore.js';
import { createToolFilter } from '../toolFilter.js';
import { PEER_TOOL_NAMES } from '../peerTools.js';
import { ConversationManager } from '../conversationManager.js';
import { ContextOrchestrator } from '../context/orchestrator.js';
import {
  ToolManager,
  DEFAULT_TOOL_DEFINITIONS,
  GOAL_TOOL_DEFINITIONS,
  type ToolAuthorizationOptions,
  type ToolDefinition,
} from '../toolManager.js';
import { ActionExecutor } from '../actionExecutor.js';
import { SlashCommandHandler } from '../slashCommandHandler.js';
import { routeOutput } from '../immediateCommandRouter.js';
import { SLASH_COMMANDS } from '../slashCommands.js';
import { BARE_SLASH_COMMANDS_DISABLED_MESSAGE } from '../../runtime/bareMode.js';
import { applyNoDaemonConfig, NO_DAEMON_TOOLS } from '../../runtime/noDaemon.js';
import { parseYoloPattern, buildPermissionSettingsFromYolo } from '../../permissions/yoloMode.js';
import { SessionManager, type Session } from '../../session/SessionManager.js';
import { ProjectManager } from '../../session/ProjectManager.js';
import { createToolsRegistry } from '../toolsRegistry.js';
import type {
  AgentRuntime,
  HookEvent,
  ToolActionOutcome,
  ToolExecutionContext,
  ToolImageInput,
  ToolImageMimeType,
} from '../../types.js';
import { AgentDelegator } from '../agents/AgentDelegator.js';
import { areProviderBackgroundCallsEnabled, orchestrationThreadLimit } from './AutohandOrchestration.js';
import { AgentRunStore, type AgentRunsSnapshot, type AgentRunSource } from '../agents/AgentRunStore.js';
import { createAgentRunLifecycleHandler } from '../agents/AgentRunLifecycle.js';
import { attachTeamActivityBridge, enableAutomaticCoordinationMode } from './TeamActivityBridge.js';
import { buildTeamTaskPayload, taskToolTruncatesDescriptions } from '../teams/taskPayload.js';
import { ErrorLogger } from '../errorLogger.js';
import { MemoryManager } from '../../memory/MemoryManager.js';
import { isMemoryReadToolWithheld } from '../../memory/memoryUse.js';
import { ProjectMemorySync } from '../../sync/ProjectMemorySync.js';
import type { CapabilityUsageInput } from '../../memory/types.js';
import { FeedbackManager } from '../../feedback/FeedbackManager.js';
import { FeedbackSurveyController } from './FeedbackSurveyController.js';
import { CODE_MODE_TOOL_NAME, codeModeToolDefinitions, runCodeModeScript, syncCodeModeTool } from './CodeModeRunner.js';
import { areLanesAvailable, createLaneRuntime, type LaneRuntimeHost } from '../lanes/laneRuntime.js';
import { TelemetryManager } from '../../telemetry/TelemetryManager.js';
import { SkillsRegistry } from '../../skills/SkillsRegistry.js';
import { isAdaptiveSkillsEnabled } from '../../skills/feature.js';
import { createAdaptiveDecisionRuntime, type AdaptiveDecisionRerankRequest } from './AdaptiveDecisionRuntime.js';
import type { SkillLearningSettings } from '../../skills/SkillLearningRuntime.js';
import { createGoalPermissionEpoch, createGoalSkillRuntime } from './GoalSkillRuntime.js';
import { createAgentSkillLearning } from './AgentSkillLearning.js';
import type { SkillDefinition } from '../../skills/types.js';
import { CommunitySkillsClient } from '../../skills/CommunitySkillsClient.js';
import { CommunitySkillsCache } from '../../skills/CommunitySkillsCache.js';
import { GitHubRegistryFetcher } from '../../skills/GitHubRegistryFetcher.js';
import { fetchRegistryWithFallback, installSkillWithSecurity } from '../../skills/communityInstaller.js';
import { McpClientManager } from '../../mcp/McpClientManager.js';
import { mobileMcpServersSource } from '../../mobile/MobileMcpServers.js';
import { compactComputerUseResult, COMPUTER_USE_TOOL_PREFIX } from '../../computer/computerUseOutput.js';
import { ComputerUseLifecycle } from '../../computer/ComputerUseLifecycle.js';
import { isComputerUseMcpServer, resolveRuntimeMcpServers } from '../../computer/cuaDriver.js';
import {
  findCommunityMcpServers,
  installCommunityMcpServer,
  resolveCommunityMcpServer,
} from '../../commands/mcp-install.js';
import { AUTOHAND_PATHS, PROJECT_DIR_NAME } from '../../constants.js';
import { createPersistentInput } from '../../ui/persistentInput.js';
import { PermissionManager } from '../../permissions/PermissionManager.js';
import { HookManager } from '../HookManager.js';
import { HookAuthoringService } from '../HookAuthoringService.js';
import { executeHookTool, HOOK_TOOL_DEFINITIONS, isHookAction } from '../hookTools.js';
import { isAllowedPermissionPrompt, normalizePermissionPromptResponse, type PermissionMode } from '../../permissions/types.js';
import { TeamManager } from '../teams/TeamManager.js';
import { SwarmManager } from '../swarm/SwarmManager.js';
import { createDefaultSwarmWorkerExecutor } from '../swarm/SwarmWorkerRunner.js';
import { syncSwarmTools } from '../swarm/swarmTool.js';
import type { SwarmBoardPost, SwarmSnapshot } from '../swarm/types.js';
import { isSessionZitEnabled } from '../../utils/sessionZit.js';
import { DreamEngine } from '../dream/DreamEngine.js';
import { DEFAULT_DREAM_CONFIG, isDreamingState, type DreamConfig, type DreamReviewEntry } from '../dream/types.js';
import { authorizeTeammateTool, createTeammateConfirmation } from '../teams/TeammateAuthorization.js';
import { SessionThreadBudget } from '../agents/SessionThreadBudget.js';
import type { TeamMember, TeamTask } from '../teams/types.js';
import { createTeamMemberProvider, resolveTeamModelAssignment } from '../teams/TeamModelPolicy.js';
import { RepeatManager } from '../RepeatManager.js';
import { intervalToCron, shorthandToHuman, shorthandToMs } from '../../commands/repeat.js';
import { ActivityIndicator } from '../../ui/activityIndicator.js';
import { NotificationService, type NotificationOptions } from '../../utils/notification.js';
import { formatPlanModeToggleMessage } from '../../commands/plan.js';
import { formatInteractionModeChangeMessage } from '../../ui/interactionModePresentation.js';
import type { InteractionMode } from './InteractionModeController.js';
import packageJson from '../../../package.json' with { type: 'json' };
import { ImageManager, type ImageMimeType } from '../ImageManager.js';
import type {
  MobileImageAttachment,
  MobilePermissionMode,
} from '../../mobile/MobileHandoffClient.js';
import { IntentDetector } from '../IntentDetector.js';
import { EnvironmentBootstrap } from '../EnvironmentBootstrap.js';
import { CodeQualityPipeline } from '../CodeQualityPipeline.js';
import { WorkspaceFileCollector } from './WorkspaceFileCollector.js';
import { BackgroundProcessRegistry } from './BackgroundProcessRegistry.js';
import { ProviderConfigManager } from './ProviderConfigManager.js';
import { ReactionParser } from './ReactionParser.js';
import { ShellSuggestionProvider } from './ShellSuggestionProvider.js';
import { McpStartupCoordinator } from './McpStartupCoordinator.js';
import { MentionResolver } from './MentionResolver.js';
import { AutoReportManager } from '../../reporting/AutoReportManager.js';
import { RemoteFeatureFlagManager } from '../../features/RemoteFeatureFlagManager.js';
import { getAnnouncementManager } from '../../announcements/AnnouncementManager.js';
import { entitlementToken, getAuthClient, selectedAccountId } from '../../auth/index.js';
import { buildReplInspectorSnapshot, syncAgentAnnouncementLine, syncCombinedLanes } from './AgentUIRuntime.js';
import { activityItemsFromTodos, formatSubAgentActivityLabel } from '../../ui/ink/TaskActivityPanel.js';
import { getFeatureState } from '../../features/featureRegistry.js';
import { isPromptCachingEnabled } from './PromptCache.js';
import { SpecialistOrchestrator } from '../agents/SpecialistOrchestrator.js';
import { isGoalFeatureEnabled, resolveGoalFeatureEnabled } from '../../goals/feature.js';
import { GoalManager } from '../../goals/GoalManager.js';
import { activateGoalAutoMode } from './GoalActivation.js';
import type { GoalSessionSnapshot } from '../../goals/types.js';
import { isLikelyFilePathSlashInput } from '../slashInputDetection.js';
import { SuggestionEngine } from '../SuggestionEngine.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import { ExtensionReloadController } from '../../extensions/ExtensionReloadController.js';
import { configureAgentRegistry, syncDynamicRuntimeExtensions } from './dynamicRuntimeExtensions.js';
import { runCancellableAgentCommand } from './AgentCommandRuntime.js';
import { SquadRunMonitor } from '../agents/SquadRunSnapshot.js';
import { extensionRuntimeHost } from '../../extensions/ExtensionRuntimeHost.js';
import { ExtensionService } from '../../extensions/ExtensionService.js';
import type {
  MobileClaimedTurnContext,
  MobileComposerCommandAvailability,
  MobileComposerCommandCompletion,
  MobileComposerCommandDispatcher,
  MobilePermissionModeChange,
  MobileRelayController,
} from '../../mobile/MobileRelay.js';
import type { MobileAgentSessionExecutionContext } from './AgentLifecycleRunner.js';
import type { GoalEventData } from '../../telemetry/types.js';
import { estimateTokens } from '../context/tokenizer.js';
import {
  createQueuedAgentInstruction,
  type PendingPostTurnAction,
  type QueuedInstructionPolicy,
  type QueuedMobileComposerCommand,
} from './PostTurnActionCoordinator.js';

export interface AgentDependencyHost {
  [key: string]: any;
}

/** Queue an instruction and wake the interactive Ink loop when it is idle. */
export function enqueueInteractiveInstruction(
  host: AgentDependencyHost,
  instruction: string,
): void {
  if (host.inkRenderer) {
    host.inkRenderer.addQueuedInstruction(instruction);
  } else {
    host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: instruction }));
  }

  const resolver = host.inkInstructionResolver;
  if (resolver) {
    host.inkInstructionResolver = null;
    resolver();
  }
}

/** Queue an exact claimed mobile turn without losing its metadata in Ink's string-only queue. */
export function enqueueClaimedMobileInstruction(
  host: AgentDependencyHost,
  instruction: string,
  mobileTurn: MobileClaimedTurnContext,
): void {
  host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: instruction, mobileTurn }));

  const resolver = host.inkInstructionResolver;
  if (resolver) {
    host.inkInstructionResolver = null;
    resolver();
  }
}

/** Queue a structured mobile command at the same serialized boundary as interactive work. */
export function enqueueMobileComposerCommand(
  host: AgentDependencyHost,
  command: QueuedMobileComposerCommand['command'],
  args: readonly string[],
  completion: MobileComposerCommandCompletion,
): void {
  host.pendingInkInstructions.push(createQueuedAgentInstruction({
    mobileCommand: {
      command,
      args: [...args],
      completion,
    },
  }));

  const resolver = host.inkInstructionResolver;
  if (resolver) {
    host.inkInstructionResolver = null;
    resolver();
  }
}

/**
 * Keep decoded mobile images request-scoped until the claimed turn reaches the
 * serialized execution boundary. A fresh turn can then clear prior-session
 * images before hydrating only its own attachments.
 */
export function enqueueClaimedMobileInstructionWithImages(
  host: AgentDependencyHost,
  instruction: string,
  images: MobileImageAttachment[],
  mobileTurn: MobileClaimedTurnContext,
): void {
  (mobileTurn as MobileAgentSessionExecutionContext).pendingImages = images;
  enqueueClaimedMobileInstruction(host, instruction, mobileTurn);
}

export function configureMobileRelayController(
  host: AgentDependencyHost,
  relay: MobileRelayController,
): void {
  host.setMobileRelayController?.(relay);
  host.setConfirmationCallback?.((
    message: string,
    context?: { tool?: string; path?: string; command?: string },
  ) => relay.requestPermission(message, context));
  host.setDirectoryAccessCallback?.((path: string, reason?: string) =>
    relay.requestDirectoryAccess(path, reason));
  relay.setSessionControlHandler((command) => {
    if (command === 'cancel') {
      host.cancelCurrentInstruction?.();
    }
  });
  relay.setModelChangeHandler((provider, model, options) => options
    ? host.providerConfigManager.applyModelChangeRemote(provider, model, options)
    : host.providerConfigManager.applyModelChangeRemote(provider, model));
}

const MOBILE_PERMISSION_SAFETY_RANK: Record<MobilePermissionMode, number> = {
  restricted: 0,
  interactive: 1,
  unrestricted: 2,
};

/** Apply a mobile-selected permission mode through the session's canonical mode setter. */
export function applyMobilePermissionMode(
  host: {
    applyAcpMode(mode: MobilePermissionMode): void;
    getPermissionMode(): MobilePermissionMode;
    getInteractionMode?(): InteractionMode;
    setInteractionMode?(mode: InteractionMode): InteractionMode;
    notifyUser?(message: string): void;
  },
  mode: MobilePermissionMode,
): MobilePermissionModeChange {
  const previousMode = host.getPermissionMode();
  const previousInteractionMode = host.getInteractionMode?.();
  const restorePreviousState = (): void => {
    if (host.getPermissionMode() !== previousMode) {
      host.applyAcpMode(previousMode);
    }
    if (
      previousInteractionMode !== undefined
      && host.getInteractionMode?.() !== previousInteractionMode
    ) {
      host.setInteractionMode?.(previousInteractionMode);
    }
    const restored = host.getPermissionMode() === previousMode
      && (
        previousInteractionMode === undefined
        || host.getInteractionMode?.() === previousInteractionMode
      );
    if (!restored) {
      throw new Error(
        'Failed to restore the previous permission mode after abandoning mobile work.',
      );
    }
  };
  try {
    host.applyAcpMode(mode);
  } catch (error) {
    const failedMode = host.getPermissionMode();
    if (MOBILE_PERMISSION_SAFETY_RANK[previousMode] <= MOBILE_PERMISSION_SAFETY_RANK[failedMode]) {
      try {
        restorePreviousState();
      } catch (restoreError) {
        throw new Error(
          restoreError instanceof Error
            ? restoreError.message
            : 'Failed to restore the previous permission mode after abandoning mobile work.',
          { cause: error },
        );
      }
    }
    throw error;
  }
  const appliedMode = host.getPermissionMode();
  const appliedInteractionMode = host.getInteractionMode?.();
  if (appliedMode === mode && previousMode !== appliedMode) {
    try {
      host.notifyUser?.(`Autohand Mobile changed this session permission mode to ${mode}.`);
    } catch {
      // Local notification failures must not reclassify an applied permission change.
    }
  }
  return {
    previousMode,
    appliedMode,
    rollbackIfCurrent: () => {
      if (host.getPermissionMode() !== appliedMode) return false;
      if (
        appliedInteractionMode !== undefined
        && host.getInteractionMode?.() !== appliedInteractionMode
      ) {
        return false;
      }
      if (
        previousMode === appliedMode
        && previousInteractionMode === appliedInteractionMode
      ) {
        return true;
      }
      if (MOBILE_PERMISSION_SAFETY_RANK[previousMode] > MOBILE_PERMISSION_SAFETY_RANK[appliedMode]) {
        return false;
      }
      restorePreviousState();
      return true;
    },
  };
}

const MCP_BINARY_FIELD = /^(?:blob|data)$/i;
const MCP_LARGE_STRING_LENGTH = 64 * 1024;

function isToolImageMimeType(value: unknown): value is ToolImageMimeType {
  return value === 'image/png'
    || value === 'image/jpeg'
    || value === 'image/gif'
    || value === 'image/webp';
}

function stringifyMcpValue(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (key, entry: unknown) => {
      if (typeof entry === 'string') {
        if (MCP_BINARY_FIELD.test(key) && entry.length > 1_024) {
          return `[binary content omitted: ${entry.length} characters]`;
        }
        if (entry.length > MCP_LARGE_STRING_LENGTH) {
          return `${entry.slice(0, MCP_LARGE_STRING_LENGTH)}\n[truncated ${entry.length - MCP_LARGE_STRING_LENGTH} characters]`;
        }
        return entry;
      }
      if (entry !== null && typeof entry === 'object') {
        if (seen.has(entry)) return '[circular reference omitted]';
        seen.add(entry);
        if (isPlainRecord(entry) && (entry.type === 'image' || entry.type === 'audio') && typeof entry.data === 'string') {
          return { ...entry, data: `[binary content omitted: ${entry.data.length} characters]` };
        }
      }
      return entry;
    });
  } catch {
    return '[MCP result could not be serialized.]';
  }
}

function extractMcpContent(result: Record<string, unknown>): {
  images: ToolImageInput[];
  text: string[];
  unsupportedImages: number;
} {
  const images: ToolImageInput[] = [];
  const text: string[] = [];
  let unsupportedImages = 0;
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (!isPlainRecord(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
      text.push(item.text);
      continue;
    }
    if (item.type === 'image') {
      if (typeof item.data === 'string' && isToolImageMimeType(item.mimeType)) {
        images.push({ data: item.data, mimeType: item.mimeType, label: `MCP image ${images.length + 1}` });
      } else {
        unsupportedImages++;
      }
      continue;
    }
    if (item.type === 'resource' && isPlainRecord(item.resource) && typeof item.resource.text === 'string') {
      text.push(item.resource.text);
    }
  }
  return { images, text, unsupportedImages };
}

async function normalizeMcpToolOutcome(
  result: unknown,
  context?: ToolExecutionContext,
): Promise<ToolActionOutcome> {
  if (typeof result === 'string') {
    return { success: true, output: result };
  }

  if (!isPlainRecord(result)) {
    const output = stringifyMcpValue(result);
    return output === undefined ? { success: true } : { success: true, output };
  }

  const { images, text, unsupportedImages } = extractMcpContent(result);
  let imageRefs: string[] = [];
  const notes: string[] = [];
  if (images.length > 0) {
    if (context?.registerToolImages) {
      const registration = await context.registerToolImages(images, context.signal);
      imageRefs = registration.refs;
      if (imageRefs.length > 0) {
        notes.push(`[${imageRefs.length} image${imageRefs.length === 1 ? '' : 's'} available for visual inspection.]`);
      }
      if (registration.error) notes.push(`[Visual inspection unavailable] ${registration.error}`);
    } else {
      notes.push(`[Visual inspection unavailable] ${images.length} image${images.length === 1 ? ' was' : 's were'} not retained by this runtime.`);
    }
  }
  if (unsupportedImages > 0) {
    notes.push(`[Visual inspection unavailable] ${unsupportedImages} unsupported image${unsupportedImages === 1 ? ' was' : 's were'} omitted.`);
  }
  const structured = stringifyMcpValue(result.structuredContent);
  const outputParts = [...text, ...(structured && !text.some(part => part.trim() === structured) ? [structured] : []), ...notes];
  const output = outputParts.length > 0 ? outputParts.join('\n') : undefined;

  if (result.isError === true) {
    const error = typeof result.error === 'string' && result.error.trim().length > 0
      ? result.error
      : text.join('\n').trim() || 'MCP tool reported a failure.';
    return {
      success: false,
      kind: 'operational',
      error,
      ...(output === undefined ? {} : { output }),
      ...(imageRefs.length === 0 ? {} : { imageRefs }),
    };
  }
  return {
    success: true,
    ...(output === undefined ? {} : { output }),
    ...(imageRefs.length === 0 ? {} : { imageRefs }),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function initializeAgentDependencies(
  host: AgentDependencyHost,
  llm: LLMProvider,
  files: FileActionManager,
  runtime: AgentRuntime
): void {
    runtime.config = applyNoDaemonConfig(runtime.config, runtime.options);
    host.runtimeMcpServers = resolveRuntimeMcpServers(runtime.config, {
      bare: runtime.options.bare || runtime.options.daemon === false,
      offline: runtime.options.offline,
    });
    const initialProvider = runtime.config.provider ?? 'openrouter';
    const providerSettings = getProviderConfig(runtime.config, initialProvider);
    const customSettings = getCustomProviderConfig(runtime.config, initialProvider);
    const model = runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
    host.contextWindow = getContextWindow(
      model,
      resolveConfiguredContextWindow(customSettings ?? providerSettings, model),
    );
    if (!runtime.options.bare && runtime.options.daemon !== false && llm.getContextWindow) {
      void (async () => {
        const reported = await resolveRuntimeContextWindow(async signal => llm.getContextWindow?.(signal));
        const currentSettings = getProviderConfig(runtime.config, initialProvider);
        const currentCustomSettings = getCustomProviderConfig(runtime.config, initialProvider);
        const currentModel = runtime.options.model ?? currentSettings?.model ?? 'unconfigured';
        if (host.llm !== llm || (runtime.config.provider ?? 'openrouter') !== initialProvider || currentModel !== model) return;
        if (typeof reported !== 'number' || !Number.isSafeInteger(reported) || reported <= 0) return;
        const configuredContextWindow = resolveConfiguredContextWindow(
          currentCustomSettings ?? currentSettings,
          model,
        );
        const contextWindow = Math.min(reported, getContextWindow(model, configuredContextWindow ?? reported));
        if (contextWindow === host.contextWindow) return;
        host.contextWindow = contextWindow;
        host.contextOrchestrator?.setContextWindow?.(contextWindow);
        if (host.conversation) host.updateContextUsage?.(host.conversation.history());
      })().catch(() => {});
    }
    if (!runtime.options.bare && runtime.options.daemon !== false && initialProvider === 'openrouter' && !providerSettings?.contextWindow && model !== 'unconfigured') {
      void getOpenRouterModelContextWindow(model)
        .then((reportedContextWindow) => {
          if (!reportedContextWindow) return;
          const contextWindow = getContextWindow(model, reportedContextWindow);
          if (contextWindow === host.contextWindow) return;
          host.contextWindow = contextWindow;
          host.contextOrchestrator?.setContextWindow?.(contextWindow);
          if (host.conversation) {
            host.updateContextUsage?.(host.conversation.history());
          }
        })
        .catch(() => {
          // Provider metadata is best-effort; local inference remains the fallback.
        });
    }
    host.interactiveAutomodeEnabled = runtime.options.interactiveAutoMode === true;
    host.ignoreFilter = new GitIgnoreParser(runtime.workspaceRoot, []);
    host.workspaceFileCollector = new WorkspaceFileCollector(runtime.workspaceRoot, host.ignoreFilter);
    host.backgroundProcessRegistry = new BackgroundProcessRegistry();
    host.mentionResolver = new MentionResolver({
      getWorkspaceRoot: () => host.runtime.workspaceRoot,
      files: host.files,
      collectWorkspaceFiles: () => host.workspaceFileCollector.collectWorkspaceFiles(),
      getStatusLine: () => host.formatStatusLine().left,
      logWarning: (message) => console.log(message),
    });
    host.conversation = ConversationManager.getInstance();
    host.files.setTurnProvider(() => host.conversation.getLastTurn());
    host.shellSuggestionProvider = new ShellSuggestionProvider({
      runtime: host.runtime,
      conversation: host.conversation,
      getLlm: () => host.llm,
      getParallelismLimit: () => host.getParallelismLimit(),
    });
    const enabledToolDefinitions = DEFAULT_TOOL_DEFINITIONS.filter(definition => !PEER_TOOL_NAMES.has(definition.name)
      || isPeerCommunicationAvailable(runtime.config.sessions?.communication));
    const featureGatedToolDefinitions = isGoalFeatureEnabled(runtime.config)
      ? [...enabledToolDefinitions, ...GOAL_TOOL_DEFINITIONS]
      : enabledToolDefinitions;

    // Initialize suggestion engine if enabled in config.
    // Derive allowed tools from the user's permission config so suggestions
    // only propose actions the user can actually execute.
    if (!runtime.options.bare && runtime.config.ui?.promptSuggestions !== false) {
      const permMode = runtime.config.permissions?.mode ?? 'interactive';
      const context = permMode === 'restricted' ? 'restricted' as const : 'cli' as const;
      const toolFilter = createToolFilter(context);
      const blacklist = runtime.config.permissions?.blacklist ?? [];
      const fullyBlockedTools = new Set(
        blacklist.filter(e => !e.includes(':')).map(e => e.trim())
      );
      const toolNames = featureGatedToolDefinitions
        .map(t => t.name)
        .filter(name => toolFilter.isAllowed(name) && !fullyBlockedTools.has(name));
      host.suggestionEngine = new SuggestionEngine(host.llm, {
        isEnabled: () => areProviderBackgroundCallsEnabled(runtime.config, host.activeProvider),
        get suggest() {
          return isAdaptiveSkillsEnabled(runtime.config)
            ? (messages: readonly import('../../types.js').LLMMessage[], signal: AbortSignal) => host.adaptiveDecisionRuntime?.suggestNextAction(messages, signal) ?? Promise.resolve(null)
            : undefined;
        },
        allowedTools: toolNames,
        debugLogger: (message: string) => host.writeDebugLine(message),
      });
    }
    host.sessionAutoNamer = new SessionAutoNamer({
      getProvider: () => areProviderBackgroundCallsEnabled(runtime.config, host.activeProvider) ? host.llm : undefined,
      enabled: !runtime.options.bare && runtime.options.offline !== true && runtime.config.ui?.promptSuggestions !== false,
    });
    if (!runtime.options.bare && !runtime.options.ephemeral && !runtime.options.offline
      && !runtime.options.prompt && !runtime.isCommandMode && !runtime.isRpcMode
      && runtime.config.ui?.repositoryReadiness !== false
      && areProviderBackgroundCallsEnabled(runtime.config, initialProvider)) {
      host.repositoryReadiness = new RepositoryReadiness({
        workspaceRoot: runtime.repositorySourceRoot ?? runtime.workspaceRoot,
        signal: host.runtimeResourceShutdownController?.signal,
        getProvider: () => areProviderBackgroundCallsEnabled(runtime.config, host.activeProvider) ? host.llm : undefined,
        notify: message => {
          if (host.inkRenderer?.isRunning()) host.inkRenderer.addNotification(message, { placement: 'transcript' });
          else host.notifyUser(message);
        },
        isIdle: () => !host.isInstructionActive && !host.modalActive,
      });
      void host.repositoryReadiness.start();
    }
    // Offline means no Autohand cloud services, not no model: turns still reach the
    // provider, so a question the user puts to Axo does too.
    host.axoResponder = new AxoResponder({
      getProvider: () => host.llm,
      enabled: !runtime.options.bare,
    });

    const agentRegistry = configureAgentRegistry(runtime);
    const pluginDir = (runtime.config as typeof runtime.config & { pluginDir?: string }).pluginDir;
    const toolsRegistry = createToolsRegistry(runtime.workspaceRoot, pluginDir ?? AUTOHAND_PATHS.tools, {
      projectToolsTrusted: runtime.config.workspaceTrust?.trusted === true,
    });
    host.toolsRegistry = toolsRegistry;
    host.extensionService = new ExtensionService({
      projectRoot: join(runtime.workspaceRoot, PROJECT_DIR_NAME, 'extensions'),
      loadOptions: () => ({
        reservedToolNames: toolsRegistry
          .listMetaTools({ includeDisabled: true })
          .map((tool) => tool.name),
        reservedAgentNames: agentRegistry
          .getAllAgents()
          .filter((agent) => agent.source !== 'extension')
          .map((agent) => agent.name),
        reservedSkillNames: (host.skillsRegistry.listSkills() as SkillDefinition[])
          .filter((skill) => skill.source !== 'extension')
          .map((skill) => skill.name),
      }),
    });
    if (!runtime.options.bare && runtime.options.daemon !== false && !runtime.options.prompt
      && !runtime.isCommandMode && !runtime.isRpcMode) {
      host.extensionReloadController = new ExtensionReloadController({
        roots: [AUTOHAND_PATHS.extensions, join(runtime.workspaceRoot, PROJECT_DIR_NAME, 'extensions')],
        signal: host.runtimeResourceShutdownController?.signal,
        isIdle: () => !host.isInstructionActive && !host.modalActive,
        reload: async () => {
          const snapshot = await syncDynamicRuntimeExtensions(host, runtime);
          for (const diagnostic of snapshot.diagnostics) {
            host.notifyUser(`Extension ${diagnostic.extensionId ?? diagnostic.scope}: ${diagnostic.message}`);
          }
        },
        onError: (error) => host.writeDebugLine(`Extension reload: ${error instanceof Error ? error.message : String(error)}`),
      });
    }
    host.memoryManager = new MemoryManager(runtime.workspaceRoot, {
      getSessionId: () => host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId,
      projectMemory: runtime.options.bare || runtime.options.ephemeral
        ? undefined
        : new ProjectMemorySync({ configPath: runtime.config.configPath }),
      onProjectMemoryError: (error) => promptNotify(chalk.yellow(`Project memory: ${error.message}`)),
    });

    // Initialize context orchestrator for auto-compaction
    // Default enabled, can be toggled with --no-cc or /cc command
    host.contextOrchestrator = new ContextOrchestrator({
      model,
      contextWindow: host.contextWindow,
      conversationManager: host.conversation,
      llm: host.llm,
      memoryManager: host.memoryManager,
      enabled: runtime.options.contextCompact !== false,
      onCrop: (count, reason) => {
        if (host.contextOrchestrator.isEnabled() && count > 0) {
          console.log(chalk.cyan(`ℹ Context optimized: ${reason}`));
        }
      },
      onWarning: (usage) => {
        console.log(chalk.yellow(`⚠ Context at ${Math.round(usage.usagePercent * 100)}%`));
      },
      onOverflow: (usage) => {
        console.log(chalk.yellow(`⚠ Context overflow at ${Math.round(usage.usagePercent * 100)}%`));
      },
      onHookEvent: async ({ event, ...context }) => {
        await host.hookManager.executeHooks(event, context);
      },
      // Resolved through the host on every call, not captured now: the
      // telemetry manager and the skills registry are both built further down
      // this function, so binding either by value here would wire in undefined
      // and leave every compaction unreported.
      telemetryManager: {
        trackContextCompaction: (data) => host.telemetryManager.trackContextCompaction(data),
      },
      getSurvivingSkillSpanIds: () => host.skillsRegistry.noteContextCompaction(),
    });

    // Initialize new feature modules
    host.imageManager = new ImageManager();
    host.intentDetector = new IntentDetector();
    host.environmentBootstrap = new EnvironmentBootstrap();
    host.codeQualityPipeline = new CodeQualityPipeline();
    host.notificationService = new NotificationService();
    host.reactionParser = new ReactionParser({
      cleanupModelResponse: (content) => host.cleanupModelResponse(content),
    });

    host.activityIndicator = new ActivityIndicator({
      activityVerbs: runtime.config.ui?.activityVerbs,
      activityVerbsEnabled: runtime.config.ui?.activityVerbsEnabled,
      activitySymbol: runtime.config.ui?.activitySymbol,
      tipContext: {
        listSkills: () => (host.skillsRegistry?.listSkills() ?? []).map((skill: SkillDefinition) => ({
          name: skill.name,
          description: skill.description,
        })),
        listCommands: () => getHelpOrderedSlashCommands(SLASH_COMMANDS),
      },
    });

    // Create permission manager with persistence callback and local project support
    host.permissionManager = new PermissionManager({
      settings: runtime.config.permissions,
      workspaceRoot: runtime.workspaceRoot,
      onPersist: async (settings) => {
        runtime.config.permissions = settings;
        await saveConfig(runtime.config);
      }
    });
    // --allowed-tools / --disallowed-tools: a run-only restriction layer,
    // applied here so every launch mode that builds an agent honours it.
    host.permissionManager.setRunToolScope(resolveRunToolScope(runtime.options));
    if (runtime.options.yolo) {
      // --timeout ends auto-approval; confirmations also consult options.yolo.
      host.permissionManager.expireAutoApprovalAfter(runtime.options.timeout, runtime.options.yoloBasePermissions, () => {
        runtime.options.yolo = undefined;
        host.basePermissionMode = host.permissionManager.getMode();
        host.syncInteractiveAutomodePermissions();
      });
    }
    host.basePermissionMode = host.permissionManager.getMode();
    host.syncInteractiveAutomodePermissions();

    // Initialize local project settings (async, but non-blocking)
    host.permissionManager.initLocalSettings().catch(() => {
      // Ignore errors - local settings are optional
    });

    // Create hook manager with persistence callback
    host.hookManager = new HookManager({
      settings: runtime.config.hooks,
      workspaceRoot: runtime.workspaceRoot,
      onPersist: async () => {
        const hooks = host.hookManager.getSettings();
        await saveConfig({ ...runtime.config, hooks });
        runtime.config.hooks = hooks;
      },
      onHookOutput: (result) => {
        if (result.response?.additionalContext && ![
          'pre-tool', 'pre-prompt', 'permission-request', 'subagent-start', 'subagent-progress',
        ].includes(result.hook.event)) {
          host.conversation.addSystemNote(result.response.additionalContext, '[Hook Context]');
        }
        // In RPC mode, stdout must only contain JSON-RPC messages
        // Hook output would break the protocol, so suppress it
        if (runtime.isRpcMode) {
          return;
        }
        // Suppress hook output when a modal is active to avoid corrupting
        // the alternate screen buffer. The output will be shown after the
        // modal closes via onAfterModal.
        if (host.modalActive) {
          return;
        }
        // Route hook output through promptNotify so it renders above the
        // active composer instead of interleaving with readline output.
        if (result.stdout && !result.response) {
          promptNotify(chalk.dim(`[hook:${result.hook.event}] ${result.stdout}`));
        }
        if (result.stderr && !result.blockingError) {
          promptNotify(chalk.yellow(`[hook:${result.hook.event}] ${result.stderr}`));
        }
      }
    });
    host.computerUseLifecycle = new ComputerUseLifecycle(host.hookManager);
    host.permissionManager.setModeChangeListener?.(async (mode: PermissionMode, previousMode: PermissionMode) => {
      await host.hookManager.executeHooks('mode-change', { mode, previousMode });
    });
    host.notificationService.setListener(async (options: Readonly<NotificationOptions>) => {
      await host.hookManager.executeHooks('notification', {
        notificationType: options.reason,
        notificationMessage: options.body,
      });
    });

    // Initialize repeat manager for /repeat recurring prompts
    host.repeatManager = new RepeatManager();
  host.repeatManager.onTrigger(async (job: any) => {
      // Emit schedule_triggered event for ACP/RPC clients
      host.emitOutput({ type: 'schedule_triggered', content: job.prompt, scheduleId: job.id });

      // If the agent is busy processing an instruction, queue for later.
      // The main loop will pick it up when the current turn finishes.
      if (host.isInstructionActive) {
        host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: job.prompt }));
        return;
      }

      // In non-interactive modes (RPC/ACP), run the instruction directly
      if (host.runtime.isRpcMode) {
        await host.runInstruction(job.prompt);
        return;
      }

      // Agent is idle in interactive mode — interrupt the blocking prompt
      // so the main loop can process the instruction through the normal flow.
      promptInterrupt(job.prompt);
    });

    // Initialize team manager for /team, /tasks, /message commands
    host.agentRunStore = new AgentRunStore({
      onLifecycleEvent: createAgentRunLifecycleHandler({
        executeHooks: (event, context) => host.hookManager.executeHooks(event, context),
        sendMessage: (id, content) => host.agentRunStore.sendMessage(id, content),
        requestCancel: (id) => host.agentRunStore.requestCancel(id),
      }),
    });
    host.agentRunStore.subscribe((snapshot: AgentRunsSnapshot) => {
      host.inkRenderer?.setAgentRuns?.(snapshot);
    });
    const squadRunMonitor = new SquadRunMonitor(host.agentRunStore, {
      workspaceRoot: runtime.workspaceRoot,
      getWorkspaceRoot: () => runtime.workspaceRoot,
      signal: host.runtimeResourceShutdownController?.signal,
      isVisible: () => host.inkRenderer?.getState?.().agentRunsPanelVisible === true,
    });
    // One budget for the whole run: lead requests and in-process sub-agents alike.
    host.runBudget = RunBudget.fromSettings(runtime.options, runtime.config.agent?.budget);
    host.sessionThreadBudget = new SessionThreadBudget(() => orchestrationThreadLimit(runtime.config, host.activeProvider));
    host.teamManager = new TeamManager({
      bindPeerRun: (runId, alias) => host.peerRuntime?.bindRun(runId, alias),
      runStore: host.agentRunStore,
      leadSessionId: () => host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId,
      threadBudget: host.sessionThreadBudget,
      workspacePath: runtime.workspaceRoot,
      getWorkspacePath: () => runtime.workspaceRoot,
      configPath: runtime.config.configPath,
      maxTeammates: runtime.config.teams?.maxTeammates,
      authorizeTool: (call, signal) => authorizeTeammateTool(call, {
        definitions: host.toolManager?.listDefinitions() ?? [],
        clientContext: runtime.options.clientContext ?? (runtime.options.restricted ? 'restricted' : 'cli'),
        authorization: toolAuthorization,
        confirmApproval: createTeammateConfirmation(runtime, (message, context) => host.confirmDangerousAction(message, context)),
      }, signal),
      onTeammateMessage: (from, msg) => {
        if (msg.method === 'team.log') {
          const { level, text } = msg.params as { level: string; text: string };
          const prefix = level === 'error' ? chalk.red(`[${from}]`) : chalk.cyan(`[${from}]`);
          host.emitOutput({ type: 'message', content: `${prefix} ${text}` });
        }
      },
      onHookEvent: async (event, context) => {
        await host.hookManager.executeHooks(event, context);
      },
    });
    host.teamActivityUnsubscribe = attachTeamActivityBridge({
      teamManager: host.teamManager,
      isInteractive: !runtime.isCommandMode && !runtime.isRpcMode,
      getInteractionMode: () => host.getInteractionMode(),
      setInteractionMode: (mode) => {
        host.setInteractionMode(mode);
      },
      setTeamActivity: (snapshot) => {
        host.teamActivitySnapshot = snapshot;
        host.inkRenderer?.setTeamActivity?.(snapshot);
      },
      emitOutput: (event) => host.emitOutput(event),
      notifyUser: (message) => host.notifyUser(message),
    });

    host.actionExecutor = new ActionExecutor({
      rendersDiffInTranscript: () => Boolean(host.inkRenderer),
      runtime,
      files,
      resolveWorkspacePath: (relativePath) => host.resolveWorkspacePath(relativePath),
      confirmDangerousAction: async (message, context) => {
        const result = await host.confirmDangerousAction(message, context);
        return isAllowedPermissionPrompt(result) && result.decision !== 'alternative';
      },
      onExploration: (entry) => host.recordExploration(entry),
      onToolOutput: (chunk) => host.handleToolOutput(chunk),
      toolsRegistry: host.toolsRegistry,
      getRegisteredTools: () => host.toolManager?.listDefinitions() ?? [],
      getCurrentSessionId: () => host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId,
      getCommandOutputDirectory: () => host.sessionManager?.getCurrentSession?.()?.getArtifactDirectory?.(),
      memoryManager: host.memoryManager,
      permissionManager: host.permissionManager,
      onFileModified: (filePath, changeType, toolCallId) => {
        host.markFilesModified(filePath, changeType, toolCallId);
      },
      backgroundProcessRegistry: host.backgroundProcessRegistry,
      peerAwareness: host.peerAwareness,
      peerMessaging: () => host.peerMessaging,
      resourceCoordinator: () => host.resourceCoordinator,
      onPeerWarning: (warning) => host.emitPeerWarning(warning),
      onToolActivity: (activity) => host.setPeerToolActivity(activity),
      readStateStore: {
        getCurrentSession: () => host.sessionManager?.getCurrentSession?.() ?? null,
      },
      swarmManager: () => host.swarmManager,
      onAskFollowup: (question, suggestedAnswers) => host.executeAskFollowupQuestion(question, suggestedAnswers),
      onPlanCreated: (plan, filePath) => host.handlePlanCreated(plan, filePath),
      onPermissionRequest: async (context) => {
        const results = await host.hookManager.executeHooks('permission-request', {
          tool: context.tool,
          path: context.path,
          command: context.command,
          args: context.args,
          permissionType: 'tool_approval'
        });

        // Find the first hook with a decision
        for (const result of results) {
          if (result.response?.decision) {
            return {
              decision: result.response.decision,
              reason: result.response.reason,
              updatedInput: result.response.updatedInput
            };
          }
        }
        return undefined; // No decision from hooks
      },
      onReviewHook: async (event, context) => {
        await host.hookManager.executeHooks(event as any, {
          reviewPath: context.reviewPath,
          reviewScope: context.reviewScope,
          reviewInstructions: context.reviewInstructions,
          reviewError: context.reviewError,
        });
      },
      onAutoresearchHook: async (event, context) => {
        await host.hookManager.executeHooks(event as HookEvent, {
          ...context,
          autoresearchAttemptId: context.attemptId,
          autoresearchDecision: context.decision,
        });
      },
      onGoalWrittenCompleted: async (context) => {
        await host.hookManager.executeHooks('goal-written:completed', {
          goalId: context.goalId,
          goalObjective: context.goalObjective,
          goalSource: context.goalSource,
        });
      },
      onPrepareGoalActivation: () => activateGoalAutoMode({
        config: runtime.config,
        isNonInteractive: Boolean(runtime.isCommandMode || runtime.isRpcMode || runtime.options?.prompt),
        getInteractionMode: () => host.getInteractionMode(), permissionManager: host.permissionManager,
        setInteractionMode: (mode) => { host.setInteractionMode(mode); },
      }),
      onGoalActivated: () => { activateGoalAutoMode({
        config: runtime.config,
        isNonInteractive: Boolean(runtime.isCommandMode || runtime.isRpcMode || runtime.options?.prompt),
        getInteractionMode: () => host.getInteractionMode(), permissionManager: host.permissionManager,
        setInteractionMode: (mode) => { host.setInteractionMode(mode); },
      }); },
      onModalPause: async <T>(fn: () => Promise<T>) => host.withModalPause(fn),
      onLiveCommandStart: (command) => host.inkRenderer?.startLiveCommand(command) ?? '',
      onLiveCommandOutput: (id, stream, chunk) => host.inkRenderer?.appendLiveCommandOutput(id, stream, chunk),
      onLiveCommandFinish: (id, success, error) =>
        host.inkRenderer?.finishLiveCommand(id, success, error),
      onLiveCommandRemove: (id) => host.inkRenderer?.removeLiveCommand(id),
      onActivityTodosUpdated: (todos) => {
        if (!host.inkRenderer?.setTodoActivityItems) {
          return false;
        }
        host.inkRenderer.setTodoActivityItems(activityItemsFromTodos(todos));
        return true;
      },
      onRequestDirectoryAccess: async (path, reason) => host.requestDirectoryAccess(path, reason),
      onMetaToolCreated: () => {
        host.toolManager?.replaceRuntimeMetaTools(host.toolsRegistry.toToolDefinitions());
      },
    });

    const toolAuthorization = {
      unattendedApprovals: new UnattendedApprovalTracker(),
      permissionManager: host.permissionManager,
      resolvePermissionContext: (action) => {
        const context = host.actionExecutor.getPermissionContext(action);
        return action.type === 'exit_worktree' && action.discard_changes === true && action.keep !== true
          && host.sessionWorktreeState
          ? { ...context, path: host.sessionWorktreeState.worktreePath }
          : context;
      },
      runPreToolHooks: (context) => {
        const hookContext = {
          tool: context.tool,
          toolCallId: context.toolCallId,
          ...(context.parentToolCallId === undefined ? {} : { parentToolCallId: context.parentToolCallId }),
          args: context.args,
          path: context.path,
        };
        return context.signal === undefined
          ? host.hookManager.executeHooks('pre-tool', hookContext)
          : host.hookManager.executeHooks('pre-tool', hookContext, { signal: context.signal });
      },
      runPermissionRequestHooks: (context) => {
        const hookContext = {
          tool: context.tool,
          toolCallId: context.toolCallId,
          ...(context.parentToolCallId === undefined ? {} : { parentToolCallId: context.parentToolCallId }),
          args: context.args,
          ...(context.path === undefined ? {} : { path: context.path }),
          ...(context.command === undefined ? {} : { command: context.command }),
          permissionType: 'tool_approval' as const,
        };
        return context.signal === undefined
          ? host.hookManager.executeHooks('permission-request', hookContext)
          : host.hookManager.executeHooks('permission-request', hookContext, { signal: context.signal });
      },
      onAdditionalContext: (context) => {
        host.conversation.addSystemNote(context, '[Pre-tool Hook Context]');
      },
    } satisfies ToolAuthorizationOptions;

    const swarmSessionDir = !runtime.options.ephemeral
      ? (host.sessionManager?.getCurrentSession?.()?.getArtifactDirectory?.()
        ?? (runtime.options.resumeSessionId
          ? join(AUTOHAND_PATHS.sessions, runtime.options.resumeSessionId)
          : undefined))
      : undefined;
    host.swarmManager = new SwarmManager({
      workspaceRoot: runtime.workspaceRoot,
      coordinatorProvider: initialProvider,
      coordinatorModel: model,
      config: runtime.config,
      preferZit: isSessionZitEnabled(runtime.options.zit),
      ...(swarmSessionDir ? { sessionDir: swarmSessionDir } : {}),
      agentRunStore: host.agentRunStore,
      workerExecutor: createDefaultSwarmWorkerExecutor({
        config: runtime.config,
        actionExecutor: host.actionExecutor,
        clientContext: runtime.options.clientContext ?? (runtime.options.restricted ? 'restricted' : 'cli'),
        authorization: toolAuthorization,
        confirmApproval: createTeammateConfirmation(runtime, (message, context) => host.confirmDangerousAction(message, context)),
        runBudget: host.runBudget,
      }),
      getCoordinatorHistory: () => host.conversation?.history?.() ?? [],
      onCoordinatorNotification: (post: SwarmBoardPost) => {
        if (host.runtimeResourceShutdownController?.signal.aborted) return;
        const preview = post.body.replace(/\s+/g, ' ').trim().slice(0, 140);
        host.inkRenderer?.addNotification?.(`Swarm @${post.author}: ${preview}`);
        host.pendingInkInstructions.push(createQueuedAgentInstruction({
          text: [
            `[Swarm Board #${post.seq}] @${post.author} mentioned @coordinator:`,
            post.body,
            '',
            'Review the swarm board update, coordinate next steps with `swarm` / `swarm_post` if needed, or synthesize the result for the user.',
          ].join('\n'),
          echoInTranscript: false,
          executionPolicy: { environmentBootstrap: 'skip' },
        }));
        const resolver = host.inkInstructionResolver;
        if (resolver) {
          host.inkInstructionResolver = null;
          resolver();
        }
        if (host.readlinePromptActive) {
          void import('../../ui/inputPrompt.js').then(({ promptSuspend }) => { promptSuspend(); });
        }
      },
      onCoordinatorModelChange: async (provider, nextModel) => {
        const applied = await host.providerConfigManager.applyModelChangeRemote(provider, nextModel);
        if (applied.status === 'failed') {
          throw new Error(applied.error ?? `Failed to switch coordinator model to ${provider}/${nextModel}.`);
        }
      },
    });
    host.swarmUnsubscribe = host.swarmManager.subscribe((snapshot: SwarmSnapshot) => {
      host.inkRenderer?.setSwarmActivity?.(snapshot.active ? snapshot : null);
      syncCombinedLanes(host);
    });

    const dreamDisabledByMode =
      runtime.options.bare === true
      || runtime.options.ephemeral === true
      || runtime.options.daemon === false;
    const dreamSettings = runtime.config.dream;
    const resolvedDreamConfig: DreamConfig = {
      enabled: dreamDisabledByMode
        ? false
        : (runtime.options.dream ?? dreamSettings?.enabled ?? DEFAULT_DREAM_CONFIG.enabled),
      idleTimeoutMinutes: dreamSettings?.idleTimeoutMinutes ?? DEFAULT_DREAM_CONFIG.idleTimeoutMinutes,
      maxMemoriesPerDream: dreamSettings?.maxMemoriesPerDream ?? DEFAULT_DREAM_CONFIG.maxMemoriesPerDream,
      scope: dreamSettings?.scope ?? DEFAULT_DREAM_CONFIG.scope,
      screensaver: dreamSettings?.screensaver ?? DEFAULT_DREAM_CONFIG.screensaver,
      ...(dreamSettings?.provider ? { provider: dreamSettings.provider } : {}),
      ...(dreamSettings?.model ? { model: dreamSettings.model } : {}),
      ...(dreamSettings?.maxDreamsPerDay !== undefined ? { maxDreamsPerDay: dreamSettings.maxDreamsPerDay } : {}),
      ...(dreamSettings?.maxTokensPerDream !== undefined ? { maxTokensPerDream: dreamSettings.maxTokensPerDream } : {}),
    };
    host.dreamEngine = new DreamEngine({
      config: resolvedDreamConfig,
      workspaceRoot: runtime.workspaceRoot,
      llm: {
        complete: (req) => host.llm.complete(req),
      },
      resolveLlm: (dreamConfig) => {
        if (!dreamConfig.provider && !dreamConfig.model) {
          return undefined;
        }
        try {
          const providerName = (dreamConfig.provider ?? host.activeProvider ?? runtime.config.provider ?? 'openrouter') as import('../../types.js').ProviderName;
          const fallbackModel = runtime.options.model
            ?? getProviderConfig(runtime.config, providerName)?.model
            ?? model;
          const resolvedModel = dreamConfig.model ?? fallbackModel;
          if (!resolvedModel || resolvedModel === 'unconfigured') {
            return undefined;
          }
          const provider = createTeamMemberProvider(runtime.config, {
            provider: providerName,
            model: resolvedModel,
            source: 'member-override',
          });
          return {
            complete: (req) => provider.complete(req),
          };
        } catch {
          return undefined;
        }
      },
      memoryManager: host.memoryManager,
      isBusy: () => Boolean(host.isInstructionActive || host.modalDepth?.visible),
      onStateChange: (snapshot) => {
        host.inkRenderer?.setDreamActive?.(
          isDreamingState(snapshot.state),
          snapshot.activeLenses,
          host.runtime.config.dream?.screensaver !== false,
          {
            state: snapshot.state,
            activityLog: snapshot.activityLog,
            liveInsights: snapshot.liveInsights,
          },
        );
        host.inkRenderer?.setDreamDigestCount?.(snapshot.unreviewedCount);
      },
      onInsightsSaved: (summary) => {
        if (summary.savedCount > 0) {
          const noun = summary.savedCount === 1 ? 'insight' : 'insights';
          host.inkRenderer?.setCommandResult?.(
            '/dream',
            chalk.green(`Dream reflection saved ${summary.savedCount} ${noun} (focus: ${summary.focus}). Use /dream list to view.`),
          );
        }
      },
    });

    host.activeProvider = runtime.config.provider ?? 'openrouter';
    const initialDebugProviderSettings = getProviderConfig(host.runtime.config, host.activeProvider);
    const initialDebugModel = host.runtime.options.model ?? initialDebugProviderSettings?.model ?? 'unconfigured';
    writeAutohandDebugLine(
      `[DEBUG] Initial provider: ${host.activeProvider}, model: ${initialDebugModel}`,
      host.writeDebugLine?.bind(host)
    );
    // Determine client context for delegation
    const delegatorContext = runtime.options.clientContext
      ?? (runtime.options.restricted ? 'restricted' : 'cli');
    host.delegator = new AgentDelegator(llm, host.actionExecutor, {
      bindPeerRun: (runId, alias) => host.peerRuntime?.bindRun(runId, alias),
      workspaceRoot: runtime.workspaceRoot,
      projectMemoryEnabled: !runtime.options.bare,
      getWorkspaceRoot: () => runtime.workspaceRoot,
      getUserRequest: () => host.currentInstructionText,
      threadBudget: host.sessionThreadBudget,
      clientContext: delegatorContext,
      maxDepth: 3,
      featureConfig: runtime.config,
      isPromptCachingEnabled: (provider) => isPromptCachingEnabled(runtime.config, host.featureFlagManager, provider),
      authorization: toolAuthorization,
      confirmApproval: (message, context) => host.confirmDangerousAction(message, context),
      getToolDefinitions: () => host.toolManager?.listDefinitions() ?? [],
      getSkillsRegistry: () => host.skillsRegistry,
      runBudget: host.runBudget,
      resolveSubagentAssignment: (definition) => {
        const provider = host.activeProvider ?? runtime.config.provider ?? 'openrouter';
        const model = runtime.options.model
          ?? getProviderConfig(runtime.config, provider)?.model
          ?? 'unconfigured';
        return resolveTeamModelAssignment({
          config: runtime.config,
          active: { provider, model },
          accountTier: host.accountPlan?.tier,
          agentName: definition.name,
          agentModel: definition.model,
          agentReasoning: definition.reasoning,
        });
      },
      createSubagentProvider: (assignment) => createTeamMemberProvider(runtime.config, assignment),
      onSubagentStart: async (context) => {
        host.agentRunStore.start({
          id: context.subagentId, parentId: context.parentId, depth: context.depth,
          source: 'delegate', name: context.subagentName, task: context.task,
          workspaceRoot: context.workspaceRoot, userRequest: context.userRequest,
          provider: context.provider, model: context.model,
          agentType: context.subagentType,
        });
        if (context.cancel) host.agentRunStore.registerCancel(context.subagentId, context.cancel);
        if (context.sendMessage) host.agentRunStore.registerMessage(context.subagentId, context.sendMessage);
        enableAutomaticCoordinationMode({
          isInteractive: !runtime.isCommandMode && !runtime.isRpcMode,
          getInteractionMode: () => host.getInteractionMode(),
          setInteractionMode: (mode) => {
            host.setInteractionMode(mode);
          },
        });
        host.inkRenderer?.upsertActivityItem?.({
          id: context.subagentId,
          kind: 'subagent',
          label: formatSubAgentActivityLabel(context.subagentName, context.task),
          status: 'in_progress',
          detail: context.provider && context.model
            ? `${context.provider} · ${context.model}${context.reasoningEffort ? ` · ${context.reasoningEffort}` : ''}`
            : context.subagentType,
        });
        await host.agentRunStore.waitForLifecycle(context.subagentId);
      },
      onSubagentProgress: async (context) => {
        host.laneRuntime?.recordProgress(context.subagentId, context);
        host.agentRunStore.progress(context.subagentId, {
          status: 'running', activity: context.tool ?? 'Thinking', usage: context.usage,
          ...(context.output === undefined ? {} : { output: context.output }),
        });
        await host.agentRunStore.waitForLifecycle(context.subagentId);
      },
      onSubagentStop: async (context) => {
        host.agentRunStore.finish(context.subagentId, {
          status: context.status ?? (context.success ? 'completed' : 'failed'),
          result: context.result, error: context.error, usage: context.usage,
          reason: context.reason,
        });
        host.inkRenderer?.upsertActivityItem?.({
          id: context.subagentId,
          kind: 'subagent',
          label: formatSubAgentActivityLabel(context.subagentName, context.task),
          status: context.status === 'partial' ? 'partial' : context.success ? 'completed' : 'failed',
          detail: context.status === 'partial' ? 'Partial result · iteration limit reached' : context.success
            ? `${Math.max(0, Math.round(context.duration / 1000))}s`
            : context.error ?? 'failed',
        });
        await host.agentRunStore.waitForLifecycle(context.subagentId);
      }
    });
    host.specialistOrchestrator = new SpecialistOrchestrator(host.delegator, {
      onBatchStart: names => host.showSpecialistStatus(`Running specialist${names.length === 1 ? '' : 's'} ${names.join(', ')}...`),
      maxParallel: runtime.config.teams?.maxTeammates,
      offline: runtime.options.offline === true || runtime.options.bare === true || runtime.options.daemon === false,
      getAllowedTools: () => new Set(
        (host.toolManager?.listAllDefinitions() ?? []).map((definition: ToolDefinition) => definition.name),
      ),
    });
    host.errorLogger = new ErrorLogger(packageJson.version);
    host.autoReportManager = new AutoReportManager(runtime.config, packageJson.version);
    host.feedbackManager = new FeedbackManager({
      apiBaseUrl: runtime.config.api?.baseUrl || 'https://api.autohand.ai',
      cliVersion: packageJson.version
    });
    host.feedbackSurvey = new FeedbackSurveyController({
      getSink: () => host.inkRenderer,
      recorder: host.feedbackManager,
    });
    host.skillsRegistry = new SkillsRegistry(AUTOHAND_PATHS.skills, 'autohand-user', {
      accountConfigPath: runtime.config.configPath,
      adaptiveEnabled: () => isAdaptiveSkillsEnabled(runtime.config),
      getAdaptiveSettings: () => runtime.config.skills,
    });
    host.adaptiveDecisionRuntime = createAdaptiveDecisionRuntime({
      runtime,
      getActiveProvider: () => host.activeProvider ?? runtime.config.provider ?? 'openrouter',
      getLLM: () => host.llm,
      getEntitlement: () => {
        const token = entitlementToken(runtime.config, host.activeProvider ?? runtime.config.provider);
        return token ? getAuthClient().fetchEntitlement(token, selectedAccountId(runtime.config)) : Promise.resolve(null);
      },
    });
    runtime.skillPolicyEpoch = () => host.adaptiveDecisionRuntime.getPolicyEpoch();
    host.skillsRegistry.setAdaptiveRerank((request: AdaptiveDecisionRerankRequest) => host.adaptiveDecisionRuntime.rerankSkills(request));
    runtime.goalContinuity = createGoalSkillRuntime({
      runtime, runtimeVersion: packageJson.version,
      getRegistry: () => host.skillsRegistry,
      getSessionId: () => host.sessionManager.getCurrentSession()?.metadata.sessionId,
      getActiveProvider: () => host.activeProvider ?? runtime.config.provider ?? 'openrouter',
      getPermissionEpoch: () => createGoalPermissionEpoch(runtime, host.permissionManager),
    });
    host.agentSkillLearning = createAgentSkillLearning({
      runtime, registry: host.skillsRegistry,
      getActiveProvider: () => host.activeProvider ?? runtime.config.provider ?? 'openrouter',
      getLLM: () => host.llm, getPermissionManager: () => host.permissionManager,
      getPolicyEpoch: () => host.adaptiveDecisionRuntime.getPolicyEpoch(),
      getLastAnswer: () => {
        const message = [...host.conversation.history()].reverse().find(item => item.role === 'assistant' && typeof item.content === 'string' && item.content.trim());
        return typeof message?.content === 'string' ? message.content : '';
      },
      persistSettings: async (settings: SkillLearningSettings) => {
        await saveConfig({ ...runtime.config, skills: { ...runtime.config.skills, learning: settings } });
        runtime.config.skills = { ...runtime.config.skills, learning: settings };
      },
      isUserCommand: () => !host.isInstructionActive,
    });
    host.beginSkillLearningTurn = (instruction: string, signal: AbortSignal) => host.agentSkillLearning.beginSkillLearningTurn(instruction, signal);
    host.finishSkillLearningTurn = (outcome: { instruction: string; success: boolean; aborted: boolean }, signal: AbortSignal) => host.agentSkillLearning.finishSkillLearningTurn(outcome, signal);
    if (!runtime.options.bare) {
      host.skillsRegistry.setCapabilityUsageRecorder((usage: CapabilityUsageInput) =>
        host.memoryManager.recordCapabilityUse(usage)
      );
    }
    host.telemetryManager = new TelemetryManager({
      enabled: runtime.config.telemetry?.enabled === true,
      apiBaseUrl: runtime.config.telemetry?.apiBaseUrl || 'https://api.autohand.ai',
      enableSessionSync: runtime.config.telemetry?.enabled === true && runtime.config.telemetry?.enableSessionSync === true,
      companySecret: runtime.config.telemetry?.companySecret || runtime.config.api?.companySecret || '',
      authToken: runtime.config.auth?.token,
      clientVersion: packageJson.version,
      offline: runtime.options.offline === true || runtime.options.bare === true || runtime.options.daemon === false,
    });
    host.featureFlagManager = new RemoteFeatureFlagManager(runtime.config);
    if (!runtime.options.bare && runtime.options.daemon !== false) {
      host.featureFlagManager.refreshFeatureFlags().catch(() => {});
    }
    host.announcementManager = getAnnouncementManager(runtime.config);
    host.announcementManager.setNetworkEnabled(!runtime.options.bare && runtime.options.daemon !== false && !runtime.options.offline);
    host.announcementUnsubscribe = host.announcementManager.subscribe(() => {
      syncAgentAnnouncementLine(host);
    });
    if (!runtime.options.bare && runtime.options.daemon !== false && !runtime.options.offline) {
      host.announcementManager.refresh().catch(() => {});
    }

    // Initialize community skills client
    const communitySettings = runtime.config.communitySkills ?? {};
    host.communityClient = new CommunitySkillsClient({
      apiBaseUrl: runtime.config.api?.baseUrl || 'https://api.autohand.ai',
      enabled: communitySettings.enabled !== false,
    });

    // Initialize MCP client manager
    host.mcpManager = new McpClientManager();
    host.mcpStartupCoordinator = new McpStartupCoordinator({
      isEnabled: () => host.runtime.config.mcp?.enabled !== false,
      getConfiguredServers: () => host.runtimeMcpServers,
      getRuntimeServers: () => host.mcpManager.listServers(),
    });

    // Wire telemetry and community client to skills registry
    host.skillsRegistry.setTelemetryManager(host.telemetryManager);
    host.skillsRegistry.setCommunityClient(host.communityClient);

    // Initialize provider config manager for model selection and configuration
    host.providerConfigManager = new ProviderConfigManager(
      runtime,
      () => host.llm,
      (newLlm) => { host.llm = newLlm; },
      () => host.activeProvider,
      (provider) => {
        host.activeProvider = provider;
        host.syncProviderModelStatusLine(provider);
        const providerSettings = getProviderConfig(host.runtime.config, provider);
        const model = host.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
        writeAutohandDebugLine(`[DEBUG] Provider changed: ${provider}, model: ${model}`, host.writeDebugLine?.bind(host));
      },
      () => host.delegator,
      (newDelegator) => { host.delegator = newDelegator; },
      host.telemetryManager,
      host.actionExecutor,
      (contextWindow) => {
        host.contextWindow = contextWindow;
        const provider = host.activeProvider ?? host.runtime.config.provider ?? 'openrouter';
        const providerSettings = getProviderConfig(host.runtime.config, provider);
        const activeModel = host.runtime.options.model ?? providerSettings?.model ?? 'unconfigured';
        host.contextOrchestrator.setModel(activeModel);
        host.contextOrchestrator.setContextWindow(contextWindow);
        host.updateContextUsage?.(host.conversation.history());
      },
      () => { host.contextPercentLeft = 100; },
      () => host.emitStatus(),
      () => host.syncProviderModelStatusLine()
    );

    const specialistTools: ToolDefinition[] = getFeatureState(runtime.config, 'automatic_specialists')?.enabled === true
      ? [
          {
            name: 'orchestrate_specialists',
            description: 'Resolve and run a bounded roster of requested specialists, then return structured results for lead synthesis. Use when specialist needs are discovered during a turn.',
            parameters: {
              type: 'object',
              properties: {
                objective: { type: 'string', description: 'The concrete objective the specialists should analyze or execute' },
                requested_roles: {
                  type: 'array',
                  description: 'Requested specialist roles, such as UI, UX, security, debugger, planner, or release readiness',
                  items: { type: 'string' },
                },
              },
              required: ['objective', 'requested_roles'],
            },
            requiresApproval: false,
          },
          {
            name: 'install_specialist_roster',
            description: 'Install one previously resolved specialist roster from the default catalog.',
            parameters: {
              type: 'object',
              properties: {
                plan_id: { type: 'string', description: 'Opaque resolved specialist plan identifier' },
                agent_names: {
                  type: 'array',
                  description: 'Exact catalog agents in the resolved roster',
                  items: { type: 'string' },
                },
              },
              required: ['plan_id', 'agent_names'],
            },
            requiresApproval: true,
            approvalMessage: 'Install the resolved specialist roster from the default Autohand catalog?',
            modelVisible: false,
          },
        ]
      : [];

    const delegationTools: ToolDefinition[] = [
      {
        name: 'delegate_task',
        description: 'Delegate a task to a specialized sub-agent (synchronous). Use /agents to list available agents.',
        parameters: {
          type: 'object',
          properties: {
            agent_name: { type: 'string', description: 'Name of the agent to delegate to' },
            task: { type: 'string', description: 'Task description for the sub-agent' }
          },
          required: ['agent_name', 'task']
        },
        requiresApproval: false
      },
      {
        name: 'delegate_parallel',
        description: 'Run independent sub-agents in parallel within the configured shared session thread limit.',
        parameters: {
          type: 'object',
          properties: {
            tasks: {
              type: 'array',
              description: 'Array of delegation tasks',
              items: {
                type: 'object',
                properties: {
                  agent_name: { type: 'string', description: 'Name of the agent' },
                  task: { type: 'string', description: 'Task for the agent' }
                },
                required: ['agent_name', 'task']
              }
            }
          },
          required: ['tasks']
        },
        requiresApproval: false
      },
      ...specialistTools,
      // Team coordination tools
      {
        name: 'create_team',
        description: 'Create a named agent team for parallel work. Auto-profiles the project and returns available agents. Call this first, then add_teammate and create_task.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short team name (e.g., "auth-refactor")' }
          },
          required: ['name']
        },
        requiresApproval: false
      },
      {
        name: 'compose_team',
        description: 'Analyze a task, rank candidate sub-agents by role fit and repository context, and produce a recommended roster with a dependency-linked task graph. Feature-gated like automatic_specialists.',
        parameters: {
          type: 'object',
          properties: {
            objective: { type: 'string', description: 'The concrete objective the team should accomplish' },
            team_name: { type: 'string', description: 'Optional short team name (e.g., "auth-refactor")' }
          },
          required: ['objective']
        },
        requiresApproval: false
      },
      {
        name: 'add_teammate',
        description: 'Spawn a teammate process using an agent definition. The agent_name must match one from the Available Agents list.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Friendly name for this teammate' },
            agent_name: { type: 'string', description: 'Agent definition to use (from Available Agents)' },
            provider: { type: 'string', description: 'Optional provider override paired with the model override' },
            model: { type: 'string', description: 'Optional LLM model override' },
            requested_role: { type: 'string', description: 'Original requested specialist role' },
            agent_source: { type: 'string', description: 'Resolved agent source, such as session, catalog, extension, or builtin' }
          },
          required: ['name', 'agent_name']
        },
        requiresApproval: false
      },
      {
        name: 'create_task',
        description: 'Add a task to the team task list. Tasks auto-assign to idle teammates.',
        parameters: {
          type: 'object',
          properties: {
            subject: { type: 'string', description: 'Short task title' },
            description: { type: 'string', description: 'Full task description with acceptance criteria' },
            blocked_by: { type: 'array', description: 'Task IDs that must complete first', items: { type: 'string' } }
          },
          required: ['subject', 'description']
        },
        requiresApproval: false
      },
      {
        name: 'task_get',
        description: 'Get a task from the active team by ID.',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: 'Task ID to retrieve' }
          },
          required: ['task_id']
        },
        requiresApproval: false
      },
      {
        name: 'task_list',
        description: 'List tasks from the active team, optionally filtered by status or owner.',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Optional status filter', enum: ['pending', 'in_progress', 'completed', 'failed', 'cancelled'] },
            owner: { type: 'string', description: 'Optional owner filter' }
          }
        },
        requiresApproval: false
      },
      {
        name: 'task_update',
        description: 'Update an existing team task.',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: 'Task ID to update' },
            subject: { type: 'string', description: 'Updated task title' },
            description: { type: 'string', description: 'Updated task description' },
            blocked_by: { type: 'array', description: 'Updated dependency task IDs', items: { type: 'string' } },
            status: { type: 'string', description: 'Updated task status', enum: ['pending', 'in_progress', 'completed', 'failed', 'cancelled'] }
          },
          required: ['task_id']
        },
        requiresApproval: false
      },
      {
        name: 'task_stop',
        description: 'Cancel a team task and stop its executing teammate. Cancelled work is not retried automatically.',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: 'Task ID to stop' }
          },
          required: ['task_id']
        },
        requiresApproval: false
      },
      {
        name: 'task_output',
        description: 'Store the latest progress note or output for a team task.',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string', description: 'Task ID to update' },
            output: { type: 'string', description: 'Latest progress note, result, or output summary' }
          },
          required: ['task_id', 'output']
        },
        requiresApproval: false
      },
      {
        name: 'skill',
        description: 'Search authorized local skills, inspect an exact reference, or select/deactivate task instructions. Loading is confirmed by request receipts.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Skill operation to perform', enum: ['list', 'search', 'info', 'activate', 'deactivate'] },
            name: { type: 'string', description: 'Skill name for info, activate, or deactivate' }
          },
          required: ['command']
        },
        requiresApproval: false
      },
      {
        name: 'sleep',
        description: 'Pause execution briefly while waiting for another system or process to settle.',
        parameters: {
          type: 'object',
          properties: {
            seconds: { type: 'number', description: 'Seconds to wait (maximum 300)' },
            reason: { type: 'string', description: 'Optional short reason for the wait' }
          },
          required: ['seconds']
        },
        requiresApproval: false
      },
      {
        name: 'team_status',
        description: 'Get current team status: members, tasks, progress, available agents.',
        requiresApproval: false
      },
      {
        name: 'send_team_message',
        description: 'Send a message to a specific teammate.',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'Teammate name' },
            content: { type: 'string', description: 'Message content' }
          },
          required: ['to', 'content']
        },
        requiresApproval: false
      }
    ];

    // Determine client context - restricted mode maps to 'restricted' context
    const clientContext = runtime.options.clientContext
      ?? (runtime.options.restricted ? 'restricted' : 'cli');

    // Block ask_followup_question in command mode (--prompt flag) since it requires interactive terminal
    const blockedTools = [
      ...(runtime.options.prompt ? ['ask_followup_question'] : []),
      ...(runtime.options.daemon === false ? NO_DAEMON_TOOLS : []),
    ];
    const customPolicy = blockedTools.length > 0 ? { blockedTools } : undefined;

    host.toolManager = new ToolManager({
      onToolRequested: tool => {
        const parsed = McpClientManager.parseMcpToolName(tool);
        const server = parsed && host.runtimeMcpServers?.find((entry: { name: string }) => entry.name === parsed.serverName);
        return server && isComputerUseMcpServer(server) ? host.activateComputerUseAutoMode?.() === true : false;
      },
      getActiveProvider: () => host.activeProvider ?? runtime.config.provider ?? 'openrouter',
      isToolWithheld: toolName => isMemoryReadToolWithheld(toolName, runtime.config),
      maxConcurrency: runtime.config.agent?.parallelToolConcurrency ?? 5,
      executor: async (action, context) => {
        const startTime = Date.now();
        const toolId = context?.toolCallId ?? `tool_${randomUUID()}`;
        let toolSuccess = false;
        let toolOutput: string | undefined;
        let toolError: string | undefined;
        let toolAborted = false;
        const parentToolCall = context?.parentToolCallId === undefined ? {} : { parentToolCallId: context.parentToolCallId };
        const parentToolEvent = context?.parentToolCallId === undefined ? {} : { parentToolId: context.parentToolCallId };

        try {
          // Emit tool_start only after ToolManager's canonical authorization.
          await host.computerUseLifecycle.startAction({ tool: action.type, toolCallId: toolId, args: action });
          host.emitOutput({
            type: 'tool_start',
            toolId,
            ...parentToolEvent,
            toolName: action.type,
            toolArgs: action as Record<string, unknown>,
          });

          let outcome: ToolActionOutcome | undefined;
          let result: string | undefined;
          if (isHookAction(action)) {
            const hookLevels = { runtime: { config: runtime.config, workspaceRoot: runtime.workspaceRoot } };
            result = await executeHookTool(action, {
              manager: host.hookManager,
              getActiveProvider: () => host.activeProvider,
              levels: hookLevels,
              confirm: async preview => isAllowedPermissionPrompt(normalizePermissionPromptResponse(
                await host.confirmDangerousAction(preview, { tool: 'set_lifecycle_hook' }),
              )),
              authoring: new HookAuthoringService({
                manager: host.hookManager, workspaceRoot: runtime.workspaceRoot,
                getProvider: () => host.llm, requireAutohand: true, levels: hookLevels,
                confirm: async preview => isAllowedPermissionPrompt(normalizePermissionPromptResponse(
                  await host.confirmDangerousAction(preview, { tool: 'create_hook' }),
                )),
              }),
            }, context?.signal);
          } else if (action.type === 'delegate_task' && host.laneRuntime?.accepts(action)) {
            outcome = host.laneRuntime.open(action);
          } else if (action.type === 'delegate_task') {
            const cached = host.specialistOrchestrator.turnResultForAgent(action.agent_name);
            outcome = cached === undefined
              ? await host.delegator.delegateTaskForTool(action.agent_name, action.task, { signal: context?.signal, maxIterations: action.maxIterations, researchOnly: action.research_only })
              : cached;
          } else if (action.type === 'delegate_parallel') {
            const cached: ToolActionOutcome[] = [];
            const pending = action.tasks.filter(task => {
              const result = host.specialistOrchestrator.turnResultForAgent(task.agent_name);
              if (result === undefined) return true;
              cached.push(result);
              return false;
            });
            const freshOutcome: ToolActionOutcome = pending.length > 0
              ? await host.delegator.delegateParallelForTool(pending, { signal: context?.signal, maxIterations: action.maxIterations, researchOnly: action.research_only })
              : { success: true, output: '' };
            if (cached.length > 0) {
              const failure = [...cached, freshOutcome].find(result => !result.success);
              const output = [...new Set([...cached.map(result => result.output), freshOutcome.output])].filter(Boolean).join('\n');
              const partial = [...cached, freshOutcome].some(result => result.success && result.status === 'partial');
              outcome = { ...(failure ?? freshOutcome), output, ...(!failure && partial ? { status: 'partial', reason: 'iteration_limit' } : {}) };
            } else {
              outcome = freshOutcome;
            }
          } else if (action.type === 'orchestrate_specialists') {
            result = await host.orchestrateSpecialistsFromTool(action.objective, action.requested_roles, context?.signal);
          } else if (action.type === 'install_specialist_roster') {
            const installation = await host.specialistOrchestrator.installStagedCatalogSelections(
              action.plan_id,
              action.agent_names,
            );
            result = JSON.stringify(installation);
            if (installation.failedAgents.length > 0) {
              const error = `Failed to install specialists: ${installation.failedAgents.join(', ')}`;
              outcome = { success: false, kind: 'operational', error, output: result };
            }
          } else if (action.type === 'create_team') {
            // Reuse an identically named team, but never destroy a different active team implicitly.
            let team = host.teamManager.getTeam();
            let created = false;
            if (team && team.name !== action.name) {
              const error = `Team "${team.name}" is already active. Shut it down explicitly before creating "${action.name}".`;
              outcome = { success: false, kind: 'validation', error, output: error };
            } else {
              if (!team) {
                team = host.teamManager.createTeam(action.name);
                created = true;
              }
              // Auto-profile the project
              const { ProjectProfiler } = await import('../teams/ProjectProfiler.js');
              const profiler = new ProjectProfiler(host.runtime.workspaceRoot);
              const profile = await profiler.analyze();
              const { TeamComposer } = await import('../agents/TeamComposer.js');
              const { analyzeTask } = await import('../agents/TaskAnalyzer.js');
              const { AgentRegistry } = await import('../agents/AgentRegistry.js');
              const registry = AgentRegistry.getInstance();
              await registry.loadAgents();
              const request = analyzeTask(host.runtime.options.prompt ?? '', profile);
              const composer = new TeamComposer({
                registry,
                profile,
                maxTeammates: host.runtime.config.teams?.maxTeammates,
              });
              const composition = await composer.compose(request);
              const roster = composition.selectedAgents.length > 0
                ? `\nRecommended roster:\n${TeamComposer.formatRoster(composition)}`
                : '';
              // List available agents
              const agents = registry.getAllAgents().map(a => `  - ${a.name}: ${a.description}`).join('\n');
              const header = created
                ? `Team "${team.name}" created.`
                : `Team "${team.name}" already active (reusing). Members: ${team.members.length}, Tasks: ${host.teamManager.tasks.listTasks().length}.`;
              result = [
                header,
                `\nProject: ${profile.languages.join(', ')} | Frameworks: ${profile.frameworks.join(', ') || 'none'}`,
                `Signals: ${profile.signals.map(s => `${s.type}(${s.severity})`).join(', ') || 'none'}`,
                roster,
                `\nAvailable agents:\n${agents || '  (none)'}`,
                `\nNext: call add_teammate for each role, then create_task.`,
              ].join('\n');
            }
          } else if (action.type === 'compose_team') {
            const { TeamComposer } = await import('../agents/TeamComposer.js');
            const { analyzeTask } = await import('../agents/TaskAnalyzer.js');
            const { AgentRegistry } = await import('../agents/AgentRegistry.js');
            const { ProjectProfiler } = await import('../teams/ProjectProfiler.js');
            const registry = AgentRegistry.getInstance();
            const profiler = new ProjectProfiler(host.runtime.workspaceRoot);
            const profile = await profiler.analyze();
            const request = analyzeTask(action.objective, profile);
            const composer = new TeamComposer({
              registry,
              profile,
              maxTeammates: host.runtime.config.teams?.maxTeammates,
            });
            const composition = await composer.compose(request);
            const roster = TeamComposer.formatRoster(composition);
            const teamName = action.team_name ?? 'composed-team';
            let team = host.teamManager.getTeam();
            if (team && team.name !== teamName) {
              const error = `Team "${team.name}" is already active. Shut it down explicitly before composing "${teamName}".`;
              outcome = { success: false, kind: 'validation', error, output: error };
            } else {
              if (!team) {
                team = host.teamManager.createTeam(teamName);
              }
              for (const selected of composition.selectedAgents) {
                host.teamManager.addTeammate({
                  name: selected.agentName,
                  agentName: selected.agentName,
                  requestedRole: selected.requestedRole,
                  agentSource: selected.source,
                });
              }
              for (const task of composition.tasks) {
                host.teamManager.tasks.createTask({
                  subject: task.subject,
                  description: task.description,
                  userRequest: host.currentInstructionText,
                  workspaceRoot: runtime.workspaceRoot,
                  blockedBy: task.blockedBy,
                });
              }
              host.teamManager.tryAssignIdleTeammate();
              result = [
                roster,
                `\nTeam "${teamName}" composed with ${composition.selectedAgents.length} members and ${composition.tasks.length} tasks.`,
                `Unresolved roles: ${composition.unresolvedRoles.join(', ') || 'none'}`,
              ].join('\n');
            }
          } else if (action.type === 'add_teammate') {
            const { AgentRegistry } = await import('../agents/AgentRegistry.js');
            const registry = AgentRegistry.getInstance();
            const agentDefinition = registry.getAgent(action.agent_name);
            const activeProvider = host.activeProvider ?? host.runtime.config.provider ?? 'openrouter';
            const activeModel = host.runtime.options.model
              ?? getProviderConfig(host.runtime.config, activeProvider)?.model
              ?? 'unconfigured';
            const assignment = resolveTeamModelAssignment({
              config: host.runtime.config,
              active: { provider: activeProvider, model: activeModel },
              accountTier: host.accountPlan?.tier,
              override: { provider: action.provider, model: action.model },
              agentName: action.agent_name,
              agentModel: agentDefinition?.model,
              agentReasoning: agentDefinition?.reasoning,
            });
            host.teamManager.addTeammate({
              name: action.name,
              agentName: action.agent_name,
              provider: assignment.provider,
              model: assignment.model,
              modelSource: assignment.source,
              requestedRole: action.requested_role,
              agentSource: action.agent_source,
            });
            result = `Teammate "${action.name}" added (agent: ${action.agent_name}; ${assignment.provider} · ${assignment.model}). Process spawning.`;
          } else if (action.type === 'create_task') {
            const task = host.teamManager.tasks.createTask({
              subject: action.subject,
              description: action.description,
              userRequest: host.currentInstructionText,
              workspaceRoot: runtime.workspaceRoot,
              blockedBy: action.blocked_by,
            });
            // Auto-assign to idle teammates
            host.teamManager.tryAssignIdleTeammate();
            result = buildTeamTaskPayload({
              tasks: [task],
              headline: `Task ${task.id}: "${task.subject}" created (status: ${task.status})`,
              truncateDescriptions: taskToolTruncatesDescriptions(action.type),
            });
          } else if (action.type === 'task_get') {
            const task = host.teamManager.tasks.getTask(action.task_id);
            if (task) {
              // The one full-detail view: every other task tool truncates descriptions.
              result = buildTeamTaskPayload({ tasks: [task] });
            } else {
              const error = `Task "${action.task_id}" not found.`;
              outcome = { success: false, kind: 'validation', error, output: error };
            }
          } else if (action.type === 'task_list') {
            const filtered = host.teamManager.tasks
              .listTasks()
              .filter((task: any) => !action.status || task.status === action.status)
              .filter((task: any) => !action.owner || task.owner === action.owner);
            // Listings show status; full descriptions stay available via task_get.
            result = buildTeamTaskPayload({
              tasks: filtered,
              filter: { status: action.status, owner: action.owner },
              truncateDescriptions: taskToolTruncatesDescriptions(action.type),
            });
          } else if (action.type === 'task_update') {
            const task = host.teamManager.updateTask(action.task_id, {
              subject: action.subject,
              description: action.description,
              blockedBy: action.blocked_by,
              status: action.status,
            });
            result = buildTeamTaskPayload({
              tasks: [task],
              headline: `Task ${task.id} updated.`,
              truncateDescriptions: taskToolTruncatesDescriptions(action.type),
            });
          } else if (action.type === 'task_stop') {
            const existingTask = host.teamManager.tasks.getTask(action.task_id);
            if (!existingTask) {
              const error = `Task "${action.task_id}" not found.`;
              outcome = { success: false, kind: 'validation', error, output: error };
            } else {
              const task = host.teamManager.stopTask(action.task_id);
              result = buildTeamTaskPayload({
                tasks: [task],
                headline: task.cancelRequested ? `Cancellation requested for task ${task.id}.` : `Task ${task.id} cancelled.`,
                truncateDescriptions: taskToolTruncatesDescriptions(action.type),
              });
            }
          } else if (action.type === 'task_output') {
            const task = host.teamManager.tasks.setTaskOutput(action.task_id, action.output);
            result = buildTeamTaskPayload({
              tasks: [task],
              headline: `Task ${task.id} output updated.`,
              truncateDescriptions: taskToolTruncatesDescriptions(action.type),
            });
          } else if (action.type === 'skill') {
            outcome = host.handleSkillTool(action);
          } else if (action.type === 'sleep') {
            result = await host.executeSleepTool(action.seconds, action.reason);
          } else if (action.type === 'team_status') {
            const team = host.teamManager.getTeam();
            if (!team) {
              const error = 'No active team. Use create_team first.';
              outcome = { success: false, kind: 'validation', error, output: error };
            } else {
              const status = host.teamManager.getStatus();
              const members = team.members.map((m: TeamMember) => {
                const provenance = [
                  m.requestedRole ? `requested: ${m.requestedRole}` : '',
                  m.agentSource ? `source: ${m.agentSource}` : '',
                ].filter(Boolean).join(', ');
                return `  ${m.name} (${m.agentName}) - ${m.status}${provenance ? ` [${provenance}]` : ''}`;
              }).join('\n');
              const tasks = host.teamManager.tasks.listTasks();
              const taskLines = tasks.map((t: TeamTask) => {
                const owner = t.owner ? ` -> ${t.owner}` : '';
                const blocked = t.blockedBy.length > 0 ? ` (blocked by: ${t.blockedBy.join(', ')})` : '';
                return `  [${t.status}] ${t.id}: ${t.subject}${owner}${blocked}`;
              }).join('\n');
              result = `Team: ${team.name} (${status.memberCount} members, ${status.tasksDone}/${status.tasksTotal} done)\n\nMembers:\n${members}\n\nTasks:\n${taskLines || '  (none)'}`;
            }
          } else if (action.type === 'send_team_message') {
            host.teamManager.sendMessageTo(action.to, 'lead', action.content);
            result = `Message sent to ${action.to}.`;
          } else if (action.type === 'enter_worktree') {
            result = await host.enterSessionWorktree(action.name);
          } else if (action.type === 'exit_worktree') {
            result = await host.exitSessionWorktree(action.keep, action.discard_changes);
          } else if (action.type === 'cron_create') {
            const cron = intervalToCron(action.interval);
            const expiresInMs = action.expires_in ? shorthandToMs(action.expires_in) : undefined;
            const expiryLabel = action.expires_in ? shorthandToHuman(action.expires_in) : '3 days';
            const job = host.repeatManager.schedule(
              action.prompt,
              cron.intervalMs,
              cron.cronExpression,
              cron.humanReadable,
              {
                maxRuns: action.max_runs,
                expiresInMs,
              },
            );
            const lines = [
              'Recurring job scheduled.',
              `Job ID: ${job.id}`,
              `Prompt: ${job.prompt}`,
              `Cadence: ${cron.humanReadable}`,
              `Cron: ${cron.cronExpression}`,
            ];
            if (action.max_runs !== undefined) {
              lines.push(`Limit: ${action.max_runs} runs`);
            }
            if (cron.roundedNote) {
              lines.push(`Note: ${cron.roundedNote}`);
            }
            lines.push(`Expires: ${expiryLabel}`);
            result = lines.join('\n');
          } else if (action.type === 'cron_delete') {
            const cancelled = host.repeatManager.cancel(action.schedule_id);
            if (cancelled) {
              result = `Cancelled schedule ${action.schedule_id}.`;
            } else {
              const error = `No active schedule found with ID "${action.schedule_id}".`;
              outcome = { success: false, kind: 'validation', error, output: error };
            }
          } else if (action.type === 'list_schedules') {
            const jobs = host.repeatManager.list();
            if (jobs.length === 0) {
              result = 'No active scheduled jobs.';
            } else {
              const lines = jobs.map((j: any) =>
                `[${j.id}] "${j.prompt}" — ${j.humanInterval} (runs: ${j.runCount}${j.maxRuns ? '/' + j.maxRuns : ''}, expires: ${new Date(j.expiresAt).toLocaleString()})`
              ).join('\n');
              result = `${lines}\n\nTo cancel a job, tell the user to run: /repeat cancel <job-id>`;
            }
          } else if (action.type === 'cancel_schedule') {
            const id = (action as { schedule_id: string }).schedule_id;
            if (!id) {
              const error = 'schedule_id is required.';
              outcome = { success: false, kind: 'validation', error, output: `Error: ${error}` };
            } else {
              const cancelled = host.repeatManager.cancel(id);
              if (cancelled) {
                result = `Cancelled schedule ${id}.`;
              } else {
                const error = `No active schedule found with ID "${id}".`;
                outcome = { success: false, kind: 'validation', error, output: error };
              }
            }
          } else if (action.type === 'exit_plan_mode') {
            outcome = await host.handleExitPlanMode((action as { summary?: string }).summary);
          } else if (action.type === 'find_mcp_servers') {
            const servers = await findCommunityMcpServers(
              action.query,
              action.category,
              action.limit,
            );
            result = servers.length > 0
              ? JSON.stringify(servers)
              : 'No community MCP servers matched that search.';
          } else if (action.type === 'install_mcp_server') {
            const server = await resolveCommunityMcpServer(action.server_id);
            if (!server) {
              const error = `No community MCP server has the exact ID "${action.server_id}".`;
              outcome = { success: false, kind: 'validation', error, output: error };
            } else {
              const installation = await installCommunityMcpServer(
                {
                  config: host.runtime.config,
                  mcpManager: host.mcpManager,
                },
                server,
                {
                  requiredArgs: action.required_args,
                  overwrite: action.overwrite,
                },
              );
              if (!installation.success) {
                outcome = {
                  success: false,
                  kind: installation.kind === 'validation' ? 'validation' : 'operational',
                  error: installation.message,
                  output: installation.message,
                };
              } else {
                if (installation.connected) host.syncMcpTools();
                result = installation.message;
              }
            }
          } else if (action.type === 'install_agent_skill') {
            const skillName = (action as { name: string }).name;
            if (!skillName) {
              const error = 'install_agent_skill requires a "name" argument.';
              outcome = { success: false, kind: 'validation', error, output: `Error: ${error}` };
            } else {
              const scope = (action as { scope?: 'project' | 'user' }).scope ?? 'project';
              const activate = (action as { activate?: boolean }).activate !== false;
              const cache = new CommunitySkillsCache();
              const fetcher = new GitHubRegistryFetcher();
              const registry = await fetchRegistryWithFallback(cache, fetcher);
              if (!registry) {
                const error = 'Failed to fetch community skills registry. Please check your internet connection.';
                outcome = { success: false, kind: 'operational', error, output: error };
              } else {
                const skill = fetcher.findSkill(registry.skills, skillName);
                if (!skill) {
                  const similar = fetcher.findSimilarSkills(registry.skills, skillName, 3);
                  let msg = `Skill not found: "${skillName}".`;
                  if (similar.length > 0) {
                    msg += `\nDid you mean: ${similar.map((s) => s.name).join(', ')}`;
                  }
                  outcome = { success: false, kind: 'validation', error: msg, output: msg };
                } else {
                  const installResult = await installSkillWithSecurity(
                    {
                      skillsRegistry: host.skillsRegistry,
                      workspaceRoot: host.runtime.workspaceRoot,
                      hookManager: host.hookManager,
                      isNonInteractive: true,
                    },
                    skill,
                    cache,
                    fetcher,
                    scope,
                  );
                  const targetDir = scope === 'project'
                    ? join(host.runtime.workspaceRoot, PROJECT_DIR_NAME, 'skills')
                    : AUTOHAND_PATHS.skills;
                  const installed = await host.skillsRegistry.isSkillInstalled(skill.id, targetDir);
                  if (!installed) {
                    outcome = {
                      success: false,
                      kind: 'operational',
                      error: `Skill installation did not complete for ${skill.name}.`,
                      output: installResult,
                    };
                  } else if (activate) {
                    // Try to activate after successful install
                    try {
                      const activateResult = host.skillsRegistry.activateSkill(skill.id, 'agent');
                      if (activateResult) {
                        result = `${installResult}\n\nActivated skill: ${skill.name}`;
                      } else {
                        result = `${installResult}\n\nNote: skill installed but could not be activated automatically.`;
                      }
                    } catch {
                      result = `${installResult}\n\nNote: skill installed but activation failed.`;
                    }
                  } else {
                    result = installResult;
                  }
                }
              }
            }
          } else if (action.type === CODE_MODE_TOOL_NAME) {
            outcome = await runCodeModeScript(host.toolManager, {
              script: action.script,
              timeoutMs: action.timeout_ms,
              toolCallId: toolId,
              signal: context?.signal,
              context,
            });
          } else if (McpClientManager.isMcpTool(action.type)) {
            // Route MCP tool calls to the MCP client manager
            const parsed = McpClientManager.parseMcpToolName(action.type);
            if (parsed) {
              const { ...mcpArgs } = action as Record<string, unknown>;
              const mcpResult = await host.mcpManager.callTool(
                parsed.serverName,
                parsed.toolName,
                mcpArgs,
                { signal: context?.signal },
              );
              outcome = await normalizeMcpToolOutcome(
                action.type.startsWith(COMPUTER_USE_TOOL_PREFIX) ? compactComputerUseResult(mcpResult) : mcpResult,
                context,
              );
            } else {
              const error = `Invalid MCP tool name: ${action.type}`;
              outcome = { success: false, kind: 'validation', error, output: error };
            }
          } else {
            outcome = await host.actionExecutor.executeForTool(action, context);
          }
          const finalOutcome: ToolActionOutcome = outcome
            ?? (result === undefined ? { success: true } : { success: true, output: result });
          const readableOutput = finalOutcome.success
            ? finalOutcome.output
            : finalOutcome.output ?? finalOutcome.error;

          // Record action name for auto-mode tracking
          host.recordExecutedAction(action.type);

          // Track the same explicit outcome used by hooks and transports.
          const outputText = typeof readableOutput === 'string' ? readableOutput : '';
          await host.telemetryManager.trackToolUse({
            tool: action.type,
            success: finalOutcome.success,
            duration: Date.now() - startTime,
            resultTokens: estimateTokens(outputText),
            resultTruncated: isTruncatedToolResult(outputText),
            ...(finalOutcome.success ? {} : { error: finalOutcome.error }),
          });

          const postToolContext = {
            tool: action.type,
            toolCallId: toolId,
            ...parentToolCall,
            args: action as Record<string, unknown>,
            success: finalOutcome.success,
            output: readableOutput,
            duration: Date.now() - startTime,
          };
          if (context?.signal === undefined) {
            await host.hookManager.executeHooks('post-tool', postToolContext);
          } else {
            await host.hookManager.executeHooks('post-tool', postToolContext, { signal: context.signal });
          }

          toolSuccess = finalOutcome.success;
          toolOutput = readableOutput;
          toolError = finalOutcome.success ? undefined : finalOutcome.error;
          toolAborted = !finalOutcome.success && finalOutcome.kind === 'aborted';

          return finalOutcome;
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          const errorMessage = rawMessage.trim() || 'Tool execution failed.';
          toolOutput = errorMessage;
          toolError = errorMessage;
          toolAborted = context?.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');

          // Track failed tool use
          await host.telemetryManager.trackToolUse({
            tool: action.type,
            success: false,
            duration: Date.now() - startTime,
            error: errorMessage
          });

          // Execute post-tool hooks (failure)
          const failedPostToolContext = {
            tool: action.type,
            toolCallId: toolId,
            ...parentToolCall,
            args: action as Record<string, unknown>,
            success: false,
            ...(toolAborted ? { interrupted: true } : {}),
            output: errorMessage,
            duration: Date.now() - startTime,
          };
          if (context?.signal === undefined) {
            await host.hookManager.executeHooks('post-tool', failedPostToolContext);
          } else {
            await host.hookManager.executeHooks('post-tool', failedPostToolContext, { signal: context.signal });
          }

          return {
            success: false,
            kind: toolAborted ? 'aborted' : 'operational',
            error: errorMessage,
          } satisfies ToolActionOutcome;
        } finally {
          // Every emitted tool_start has one terminal event with the same ID.
          host.emitOutput({
            type: 'tool_end',
            toolId,
            ...parentToolEvent,
            toolName: action.type,
            toolSuccess,
            ...(toolAborted ? { toolInterrupted: true } : {}),
            toolOutput,
            toolError,
          });
          await host.computerUseLifecycle.finishAction({ tool: action.type, toolCallId: toolId, args: action,
            success: toolSuccess, output: toolOutput, error: toolError, duration: Date.now() - startTime,
          }, toolAborted || context?.signal?.aborted === true);
        }
      },
      confirmApproval: (message, context) => host.confirmDangerousAction(message, context),
      definitions: [
        ...featureGatedToolDefinitions,
        ...codeModeToolDefinitions(runtime.config),
        ...delegationTools,
        ...HOOK_TOOL_DEFINITIONS,
      ],
      clientContext,
      customPolicy,
      authorization: toolAuthorization,
    });
    host.laneRuntime = createLaneRuntime(host as LaneRuntimeHost, runtime);
    host.laneRuntime.subscribe(() => {
      syncCombinedLanes(host);
    });

    // --ephemeral keeps the session in memory; nothing about the run reaches disk.
    host.sessionManager = new SessionManager(undefined, { persist: !runtime.options.ephemeral });
    host.projectManager = new ProjectManager();
    host.goalActivityManager = new GoalManager(runtime.workspaceRoot, {
      getSessionId: () => host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId,
    });
    host.goalActivityUnsubscribe = host.goalActivityManager.subscribe((snapshot: GoalSessionSnapshot) => {
      host.goalActivitySnapshot = snapshot;
      host.inkRenderer?.setGoalActivity?.(snapshot);
    });

    // Ink 7 + React 19 is the default interactive UI. Do not let stale
    // config.ui.useInkRenderer values force the legacy composer.
    host.useInkRenderer = shouldUseInkRenderer()
      && runtime.isRpcMode !== true
      && runtime.isCommandMode !== true
      && !runtime.options?.prompt;

    // Initialize UIManager based on config
    host.initializeUIManager();

    // Initialize persistent input for queuing messages while agent works.
    // Default to terminal regions so the boxed composer stays visible during turns.
    // Allow disabling via env for troubleshooting terminals with region issues.
    // TODO: Migrate to use UIManager exclusively - this is kept for backward compatibility during transition
    const disableTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS === '0';
    host.persistentInput = createPersistentInput({
      maxQueueSize: 10,
      silentMode: disableTerminalRegions,
      workspaceRoot: host.runtime.workspaceRoot,
      resolveShellSuggestion: (input) => host.resolveLlmShellSuggestion(input),
      suggestionProvider: () => host.suggestionEngine?.getNextPromptSuggestion() ?? undefined,
      onCycleInteractionMode: () => host.cycleInteractionMode(),
    });

    host.persistentInput.on('queued', (text: string, count: number) => {
      const preview = text.length > 30 ? text.slice(0, 27) + '...' : text;
      const usingTerminalRegions = host.isUsingTerminalRegionsForActiveTurn();
      if (host.inkRenderer) {
        host.inkRenderer.addQueuedInstruction(text);
      } else if (usingTerminalRegions) {
        // In terminal-regions mode, PersistentInput already renders queued feedback.
        return;
      } else if (host.runtime.spinner) {
        host.runtime.spinner.stop();
        console.log(chalk.cyan(`✓ Queued: "${preview}" (${count} pending)`));
        host.runtime.spinner.start();
        host.lastRenderedStatus = '';
        host.forceRenderSpinner();
      }
    });

    // Handle immediate commands (! shell, / slash) from PersistentInput - bypass queue.
    // Route output through writeAbove() when terminal regions are active so it
    // appears in the scroll region above the fixed input box (not on top of it).
    host.persistentInput.on('immediate-command', (text: string) => {
      const routeOpts = {
        persistentInputActiveTurn: host.persistentInputActiveTurn,
        terminalRegionsDisabled: process.env.AUTOHAND_TERMINAL_REGIONS === '0',
        writeAbove: (t: string) => host.persistentInput.writeAbove(t),
      };

      if (isShellCommand(text)) {
        const cmd = parseShellCommand(text);
        host.executeImmediateShellCommandForComposer(cmd, routeOpts)
          .then((result: any) => {
            if (!result.success) {
              routeOutput(chalk.red(result.error || 'Command failed'), routeOpts);
            }
          })
          .catch((error: Error) => {
            routeOutput(chalk.red(error.message || 'Command failed'), routeOpts);
          });
      } else if (text.startsWith('/') && !isLikelyFilePathSlashInput(text)) {
        if (host.runtime.options.bare) {
          routeOutput(chalk.gray(BARE_SLASH_COMMANDS_DISABLED_MESSAGE), routeOpts);
          return;
        }

        const { command, args } = host.parseSlashCommand(text);
        host.handleSlashCommand(command, args)
          .then((handled: any) => {
            if (handled !== null) {
              routeOutput(handled, routeOpts);
            }
          })
          .catch((err: Error) => {
            routeOutput(chalk.red(`\nCommand error: ${err.message}`), routeOpts);
        });
      }
    });

    const displayInteractionModeChange = (message: string) => {
      const statusLine = host.formatStatusLine();
      host.persistentInput.setStatusLine(statusLine);

      const usingTerminalRegions = host.isUsingTerminalRegionsForActiveTurn();
      if (usingTerminalRegions) {
        host.persistentInput.render();
      }

      if (usingTerminalRegions) {
        host.persistentInput.writeAbove(`${message}\n`);
      } else if (host.runtime.spinner) {
        const wasSpinning = host.runtime.spinner.isSpinning;
        if (wasSpinning) {
          host.runtime.spinner.stop();
        }
        console.log(`\n${message}`);
        if (wasSpinning) {
          host.runtime.spinner.start();
        }
      } else {
        console.log(`\n${message}`);
      }

      host.lastRenderedStatus = '';
      if (!host.inkRenderer) {
        host.forceRenderSpinner();
      }
    };

    host.persistentInput.on('plan-mode-toggled', (enabled: boolean) => {
      displayInteractionModeChange(formatPlanModeToggleMessage(enabled));
    });

    host.persistentInput.on('interaction-mode-changed', (mode: InteractionMode) => {
      displayInteractionModeChange(formatInteractionModeChangeMessage(mode));
    });

    // Create context object with getter for currentSession (dynamic access)
    const sessionMgr = host.sessionManager;
    const filesMgr = host.files;
    const runtimeRef = host.runtime;
    let mobileRelayController: MobileRelayController | undefined;
    const isRuntimeFeatureEnabled = (key: string, localDefault?: boolean): boolean => {
      const configDefault = getFeatureState(runtime.config, key)?.enabled ?? false;
      return host.featureFlagManager?.isFeatureEnabled?.(key, localDefault ?? configDefault)
        ?? localDefault
        ?? configDefault;
    };
    const isMobileComposerCommandAvailable: MobileComposerCommandAvailability = (command) =>
      command !== '/goal'
      || resolveGoalFeatureEnabled(runtime.config, isRuntimeFeatureEnabled);
    const dispatchMobileComposerCommand: MobileComposerCommandDispatcher = (
      command,
      args,
      completion,
    ) => enqueueMobileComposerCommand(host, command, args, completion);
    /** Slash modals open and close in LIFO pairs; each holds its own modal scope. */
    const slashModalReleases: Array<() => void> = [];
    const slashContext = {
      goalContinuity: runtime.goalContinuity,
      decisionDispatcher: host.adaptiveDecisionRuntime.dispatcher,
      getSkillLearningContext: () => host.agentSkillLearning.getCommandContext(),
      promptModelSelection: () => host.providerConfigManager.promptModelSelection(),
      createAgentsFile: () => host.createAgentsFile(),
      sessionManager: host.sessionManager,
      memoryManager: host.memoryManager,
      permissionManager: host.permissionManager,
      hookManager: host.hookManager,
      skillsRegistry: host.skillsRegistry,
      hookAuthoring: new HookAuthoringService({
        manager: host.hookManager, workspaceRoot: runtime.workspaceRoot, getProvider: () => host.llm,
        confirm: async preview => {
          const { showHookScriptReview } = await import('../../ui/ink/components/HookScriptReview.js');
          return await showHookScriptReview(preview);
        },
      }),
      toolsRegistry: host.toolsRegistry,
      extensionService: host.extensionService,
      refreshDynamicExtensions: async (options?: { force?: boolean }) => {
        await syncDynamicRuntimeExtensions(host, host.runtime, options);
      },
      mcpManager: host.mcpManager,
      backgroundProcessRegistry: host.backgroundProcessRegistry,
      // /peers reads its manager from here. The action executor gets its own
      // reference above; omitting it here left the command reporting peer
      // awareness as unavailable while peer warnings were firing normally.
      peerAwareness: host.peerAwareness,
      get peerMessaging() { return host.peerMessaging; },
      onPeerDraft: (draft: PeerComposerDraft) => host.inkRenderer?.setPeerDraft(draft),
      llm: host.llm,
      get workspaceRoot() { return host.runtime.workspaceRoot; },
      get model() {
        const provider = host.activeProvider ?? runtime.config.provider ?? 'openrouter';
        const providerSettings = getProviderConfig(runtime.config, provider);
        return runtime.options.model ?? providerSettings?.model ?? model;
      },
      get commandSignal() { return host.activeAbortController?.signal ?? host.runtimeResourceShutdownController.signal; },
      backgroundServicesEnabled: runtime.options.daemon !== false,
      startNewSession: () => host.startNewConversationSession(),
      resetConversation: async (summary?: string) => {
        await host.resetConversationContext();
        await host.injectSessionBootstrap();
        if (summary) host.conversation.addSystemNote(summary);
        host.updateContextUsage(host.conversation.history());
      },
      restoreSession: async (sessionId: string) => {
        await host.restoreSessionState(sessionId);
      },
      restoreLoadedSession: async (session: Session) => {
        await host.restoreSessionState(session);
      },
      switchWorkspace: (workspaceRoot: string) => host.switchWorkspaceContext(workspaceRoot),
      getLastTurn: () => host.conversation.getLastTurn(),
      undoTurnMutations: (turn: FileMutationTurn) => host.files.undoTurn(turn),
      removeLastTurn: (turnId: string) => host.conversation.removeLastTurn(turnId),
      // Status command context
      get provider() {
        return host.activeProvider;
      },
      get config() {
        return runtime.config;
      },
      getContextPercentLeft: () => host.contextPercentLeft,
      getTotalTokensUsed: () => {
        const currentTurnTokens = host.currentTurnActualUsage?.kind === 'actual'
          ? host.currentTurnActualUsage.totalTokens
          : 0;
        return (host.sessionActualTokensUsed ?? host.sessionTokensUsed ?? 0) + currentTurnTokens;
      },
      getTokenUsageStatus: () => host.sessionTokenUsageUnavailable ? 'unavailable' as const : 'actual' as const,
      getContextWindow: () => host.contextWindow,
      getAccountEntitlement: () => {
        const token = entitlementToken(runtime.config, host.activeProvider);
        return token ? getAuthClient().fetchEntitlement(token, selectedAccountId(runtime.config)) : Promise.resolve(null);
      },
      applyAccountChange: async () => {
        if (host.activeProvider === 'autohandai' && runtime.options.model) {
          await host.providerConfigManager.applyModelChangeRemote('autohandai', runtime.options.model);
        }
        await host.refreshAccountPlan();
      },
      isFeatureEnabled: isRuntimeFeatureEnabled,
      trackFeatureActivation: (key: string, metadata?: Record<string, unknown>) => {
        void host.featureFlagManager?.trackFeatureActivation?.(key, metadata);
      },
      trackGoalEvent: (data: GoalEventData) => {
        void host.telemetryManager?.trackGoalEvent(data).catch(() => {});
      },
      refreshFeatureGatedTools: () => {
        const enabled = isGoalFeatureEnabled(runtime.config);
        for (const definition of GOAL_TOOL_DEFINITIONS) {
          if (enabled) {
            host.toolManager.register(definition);
          } else {
            host.toolManager.unregister(definition.name);
          }
        }
        syncCodeModeTool(host.toolManager, runtime.config);
        host.laneRuntime?.sync();
        void mobileRelayController?.refreshDeliveryStatus();
      },
      refreshStatusLine: () => {
        const statusLine = host.formatStatusLine();
        host.persistentInput?.setStatusLine?.(statusLine);
        host.syncProviderModelStatusLine?.();
        host.persistentInput?.render?.();
      },
      announcementManager: host.announcementManager,
      isInteractiveAutomodeEnabled: () => host.interactiveAutomodeEnabled,
      setInteractiveAutomodeEnabled: (enabled: boolean) => host.setInteractiveAutomodeEnabled(enabled),
      getInteractionMode: () => host.getInteractionMode(),
      setInteractionMode: (mode: InteractionMode) => host.setInteractionMode(mode),
      // Share command needs current session - use getter for dynamic access
      get currentSession() {
        return sessionMgr.getCurrentSession() ?? undefined;
      },
      onSessionRenamed: () => syncAgentTerminalTitleName(host),
      requestFeedbackSurvey: () =>
        host.feedbackSurvey?.show('manual', sessionMgr.getCurrentSession()?.metadata.sessionId) ?? false,
      notifyUser: (message: string) => host.notifyUser(message),
      get repositoryReadiness() { return host.repositoryReadiness; },
      // Add-dir command context
      fileManager: host.files,
      get additionalDirs() {
        return runtimeRef.additionalDirs ?? [];
      },
      addAdditionalDir: (dir: string) => {
        filesMgr.addAdditionalDirectory(dir);
        if (!runtimeRef.additionalDirs) {
          runtimeRef.additionalDirs = [];
        }
        if (!runtimeRef.additionalDirs.includes(dir)) {
          runtimeRef.additionalDirs.push(dir);
        }
      },
      // Context compaction toggle for /cc command
      toggleContextCompaction: () => host.toggleContextCompaction(),
      isContextCompactionEnabled: () => host.isContextCompactionEnabled(),
      // Non-interactive mode (RPC/ACP) - guards interactive commands
      isNonInteractive: runtime.isRpcMode === true,
      setComposerInput: (text: string) => {
        if (host.inkRenderer) {
          host.inkRenderer.setInput(text);
        } else {
          host.promptSeedInput = text;
        }
      },
      onBeforeModal: async () => {
        writeAutohandDebugLine(
          `[DEBUG] onBeforeModal: inkRenderer exists=${!!host.inkRenderer}, persistentInputActive=${host.persistentInputActiveTurn}`,
          host.writeDebugLine?.bind(host)
        );
        slashModalReleases.push(host.enterModal());
        if (host.inkRenderer) {
          host.inkRenderer.pause();
          // Yield a macrotask so React 19's Scheduler flushes any pending passive
          // effect cleanup from the just-unmounted Ink instance. Without this, the
          // modal's useInput effect can run before the previous Composer's cleanup,
          // causing both to appear simultaneously.
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        if (host.persistentInputActiveTurn) {
          host.persistentInput.pauseForModal();
        }
      },
      onAfterModal: async () => {
        writeAutohandDebugLine(
          `[DEBUG] onAfterModal: inkRenderer exists=${!!host.inkRenderer}, persistentInputActive=${host.persistentInputActiveTurn}`,
          host.writeDebugLine?.bind(host)
        );
        try {
          if (host.persistentInputActiveTurn) {
            try {
              host.persistentInput.resumeFromModal();
            } catch {
              // Best effort — continue to resume InkRenderer
            }
          }
          if (host.inkRenderer) {
            await host.inkRenderer.resume();
          }
        } finally {
          slashModalReleases.pop()?.();
        }
        writeAutohandDebugLine('[DEBUG] onAfterModal completed', host.writeDebugLine?.bind(host));
      },
      // After /learn recommends a skill, seed the next prompt with the install command
      onTopRecommendation: (slug: string) => {
        host.promptSeedInput = `/skills install @${slug}`;
      },
      // Team manager for /team, /tasks, /message commands
      teamManager: host.teamManager,
      swarmManager: host.swarmManager,
      onToggleSwarmView: (visible: boolean, initialTab?: 'roster' | 'board' | 'plan') =>
        host.inkRenderer?.setSwarmPanelVisible?.(visible, initialTab),
      syncSwarmTools: (active: boolean) => {
        if (host.toolManager) {
          syncSwarmTools(host.toolManager, active);
        }
      },
      onStartSwarmGoal: (goal: string) => {
        if (host.toolManager) {
          syncSwarmTools(host.toolManager, true);
        }
        const prompt = [
          `Swarm goal: ${goal}`,
          '',
          'You are the @coordinator of an active multi-agent message-board swarm.',
          'First call the `swarm` tool with `action: "add"` to spawn specialized workers with clear, non-overlapping briefs (`workspace: "inherit"` for readers/reviewers; `"share"`, `"branch"`, or `"zit"` for parallel editors), and call `swarm` with `action: "plan"` to populate the Swarm Plan tab.',
          'Do not execute the entire goal solo when workers can own distinct slices in parallel. Use `swarm_post` with `@<worker>` or `@all` mentions to coordinate on the shared board, wait for worker reports via `@coordinator` mentions, synthesize verified results, and present the final outcome to the user.',
        ].join('\n');
        if (host.runtime.isRpcMode || host.runtime.isAcpMode) {
          if (host.isInstructionActive) {
            host.pendingInkInstructions.push(createQueuedAgentInstruction({
              text: prompt,
              echoInTranscript: false,
            }));
          } else {
            void host.runInstruction(prompt, { echoInTranscript: false }).catch(() => {});
          }
          return;
        }
        host.pendingInkInstructions.push(createQueuedAgentInstruction({
          text: prompt,
          echoInTranscript: false,
        }));
        const resolver = host.inkInstructionResolver;
        if (resolver) {
          host.inkInstructionResolver = null;
          resolver();
        }
      },
      dreamEngine: host.dreamEngine,
      onDreamConfigChange: (update: Partial<DreamConfig>) => {
        host.runtime.config.dream = {
          ...host.runtime.config.dream,
          ...update,
        };
      },
      onOpenDreamReview: (entries: DreamReviewEntry[]) => {
        host.inkRenderer?.openDreamReview?.(entries);
      },
      onOpenDreamDialog: () => {
        host.inkRenderer?.openDreamDialog?.();
      },
      getReplInspectorSnapshot: () => buildReplInspectorSnapshot(host),
      onOpenReplInspector: (snapshot: import('../../ui/ink/ReplInspectorPanel.js').ReplInspectorSnapshot) => {
        host.inkRenderer?.openReplInspector?.(snapshot);
      },
      onOpenExtensionView: host.inkRenderer?.isRunning?.()
        ? (
            view: import('../../extensions/ExtensionRuntimeHost.js').ExtensionRuntimeView,
            options: { workspaceRoot: string; args: string[]; props?: Record<string, unknown> },
          ) => host.inkRenderer!.openExtensionView(view, options)
        : undefined,
      onOpenEditor: async () => {
        const { openInExternalEditor } = await import('../../utils/externalEditor.js');
        const draft = host.ui?.getCurrentInput?.() ?? '';
        const run = async () => openInExternalEditor(draft);
        const result = host.ui?.runWithPausedSurface
          ? await host.ui.runWithPausedSurface(run)
          : await run();
        if (!result.ok) {
          return chalk.yellow(result.error ?? `External editor "${result.editor}" failed.`);
        }
        const trimmed = result.text.trim();
        if (trimmed && result.changed) {
          host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: trimmed }));
          if (host.inkInstructionResolver) {
            const resolve = host.inkInstructionResolver;
            host.inkInstructionResolver = null;
            resolve();
          }
          return chalk.green(`Queued edited prompt from ${result.editor}.`);
        }
        return chalk.gray('No changes made in external editor.');
      },
      runCancellableOperation: <T>(operation: (signal: AbortSignal) => Promise<T>) => runCancellableAgentCommand({
        get activeAbortController() { return host.activeAbortController; },
        set activeAbortController(value) { host.activeAbortController = value; },
        get currentInkAbortController() { return host.currentInkAbortController; },
        set currentInkAbortController(value) { host.currentInkAbortController = value; },
        get currentInkOnCancel() { return host.currentInkOnCancel; },
        set currentInkOnCancel(value) { host.currentInkOnCancel = value; },
        runtimeResourceShutdownController: host.runtimeResourceShutdownController,
        inkRenderer: host.inkRenderer,
        setupEscListener: (controller, onCancel, ctrlCInterrupt) => host.setupEscListener(controller, onCancel, ctrlCInterrupt),
      }, operation),
      onToggleTeamView: (visible: boolean) => host.inkRenderer?.setTeamPanelVisible?.(visible),
      onToggleAgentRunsView: (visible: boolean, source?: AgentRunSource) => {
        host.inkRenderer?.setAgentRunsPanelVisible?.(visible, source);
        if (visible && (source === undefined || source === 'squad')) squadRunMonitor.start();
      },
      onToggleGoalView: (visible: boolean) => host.inkRenderer?.setGoalPanelVisible?.(visible),
      // Repeat manager for /repeat recurring prompt scheduling
      repeatManager: host.repeatManager,
      // Queue an instruction to be sent to the LLM silently (e.g. /review)
      queueInstruction: (instruction: string, postTurnAction?: PendingPostTurnAction, policy?: QueuedInstructionPolicy) => {
        host.pendingInkInstructions.push(createQueuedAgentInstruction({
          text: instruction,
          echoInTranscript: false,
          ...(policy ? { executionPolicy: { ...policy } } : {}),
          ...(postTurnAction ? { postTurnAction } : {}),
        }));
      },
      collapseResult: (summary: string) => {
        host.collapsedCommandResultSummary = summary;
      },
      requestResearchPublication: (reportPath: string) =>
        host.requestResearchPublication(reportPath),
      // Queue a remote instruction as if the user typed it into the interactive composer.
      enqueueInstruction: (instruction: string) => {
        enqueueInteractiveInstruction(host, instruction);
      },
      enqueueMobileInstruction: (instruction: string, mobileTurn: MobileClaimedTurnContext) => {
        enqueueClaimedMobileInstruction(host, instruction, mobileTurn);
      },
      dispatchMobileComposerCommand,
      isMobileComposerCommandAvailable,
      enqueueInstructionWithImages: (instruction: string, images: MobileImageAttachment[]) => {
        const placeholders = images.map((image) => {
          const data = Buffer.from(image.data, 'base64');
          const id = host.imageManager.add(data, image.mimeType as ImageMimeType, image.filename);
          return host.imageManager.formatPlaceholder(id);
        });
        const instructionWithImages = placeholders.length > 0
          ? `${instruction}\n\n${placeholders.join('\n')}`
          : instruction;

        enqueueInteractiveInstruction(host, instructionWithImages);
      },
      enqueueMobileInstructionWithImages: (
        instruction: string,
        images: MobileImageAttachment[],
        mobileTurn: MobileClaimedTurnContext,
      ) => {
        enqueueClaimedMobileInstructionWithImages(host, instruction, images, mobileTurn);
      },
      mobileMcpServers: mobileMcpServersSource({
        manager: {
          listServerSummaries: () => host.mcpManager?.listServerSummaries?.() ?? [],
          onStateChange: (listener: () => void) => host.mcpManager?.onStateChange?.(listener) ?? (() => {}),
        },
        configured: () => host.runtimeMcpServers,
      }),
      onMobileRelayReady: (relay: MobileRelayController) => {
        mobileRelayController = relay;
        configureMobileRelayController(host, relay);
      },
      onMobileConnected: (message: string) => {
        host.notifyUser?.(message);
      },
      onMobileDisconnected: (message: string) => {
        host.setMobileConnected?.(false);
        host.notifyUser?.(message);
      },
      lanes: {
        enabled: () => areLanesAvailable(runtime),
        list: () => host.laneRuntime?.list() ?? [],
        viewing: () => host.laneRuntime?.viewing(),
        view: (reference: string | null) => host.laneRuntime?.view(reference),
      },
      mobileDevices: {
        connection: () => mobileRelayController?.connection() ?? null,
        unpair: async () => {
          const unpaired = await mobileRelayController?.unpair() ?? false;
          if (unpaired) host.setMobileConnected?.(false);
          return unpaired;
        },
      },
      applyMobilePermissionMode: (mode: MobilePermissionMode) =>
        applyMobilePermissionMode({
          applyAcpMode: (selectedMode) => host.applyAcpMode(selectedMode),
          getPermissionMode: () => {
            const effectiveMode = host.permissionManager.getMode();
            return effectiveMode === 'restricted' || effectiveMode === 'unrestricted'
              ? effectiveMode
              : 'interactive';
          },
          getInteractionMode: () => host.getInteractionMode(),
          setInteractionMode: (selectedMode) => host.setInteractionMode(selectedMode),
          notifyUser: (message) => host.notifyUser?.(message),
        }, mode),
      // Set/clear YOLO mode for /yolo and /no-yolo commands
      setYoloMode: (pattern: string | undefined) => {
        host.runtime.options.yolo = pattern;
        if (pattern) {
          try {
            const yoloPattern = parseYoloPattern(pattern);
            const settings = buildPermissionSettingsFromYolo(yoloPattern);
            if (settings.mode === 'unrestricted') {
              host.permissionManager.setMode('unrestricted');
              host.runtime.options.unrestricted = true;
              host.runtime.options.yes = true;
            } else {
              host.permissionManager.setMode('interactive');
              host.runtime.options.unrestricted = false;
              host.runtime.options.yes = false;
            }
          } catch {
            // Ignore malformed patterns
          }
        } else {
          host.permissionManager.setMode(host.basePermissionMode ?? 'interactive');
          host.runtime.options.unrestricted = false;
          host.runtime.options.yes = false;
        }
      },
      // Clear terminal / Ink UI for /clear and /new
      clearScreen: () => {
        if (host.inkRenderer?.isRunning()) {
          host.inkRenderer.resetAndClearScreen();
        } else {
          process.stdout.write('\x1b[2J\x1b[H');
        }
      },
    };
    host.slashHandler = new SlashCommandHandler(
      slashContext,
      host.runtime.options.bare ? [] : SLASH_COMMANDS,
      host.runtime.options.bare ? undefined : extensionRuntimeHost,
    );
  }

  /**
   * Sync discovered MCP tools with tool definitions exposed to the LLM.
   */

/**
 * Whether a tool result was clipped before it reached the model.
 *
 * Detected from the markers the executor writes into the output itself,
 * because truncation happens inside it and is not otherwise reported back.
 * String sniffing is fragile — if those markers change this silently returns
 * false — but the alternative is implying every result was complete and
 * letting a floor read as an exact figure.
 */
function isTruncatedToolResult(result: string): boolean {
  return result.includes('... (truncated)') || result.includes('output truncated at');
}
