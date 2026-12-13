/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { formatShellCommand } from '../utils/shellExecution.js';
import chalk from 'chalk';
import { CommandModelOutput, resolveMaxCommandOutputChars } from '../utils/commandModelOutput.js';
import { formatToolObservation } from './agent/AgentToolOutputRuntime.js';
import { setBounded } from '../utils/bounded.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import fse from 'fs-extra';
import { showModal, showInput, type ModalOption } from '../ui/ink/components/Modal.js';
import { diffLines } from 'diff';
import { highlightLine, detectLanguage } from '../ui/syntaxHighlight.js';
import { getTheme, isThemeInitialized, hexToRgb } from '../ui/theme/index.js';
import { addDependency, removeDependency } from '../actions/dependencies.js';
import { runCommand, type BackgroundProcessCompletion } from '../actions/command.js';
import type { BackgroundProcessRegistry } from './agent/BackgroundProcessRegistry.js';
import { executeStreamingShellCommand } from '../ui/shellCommand.js';
import { listDirectoryTree, fileStats as getFileStats, checksumFile } from '../actions/metadata.js';
import {
  diffFile,
  diffWorkspace,
  checkoutFile,
  gitStatus,
  gitListUntracked,
  gitDiffRange,
  applyGitPatch,
  gitListWorktrees,
  gitAddWorktree,
  gitRemoveWorktree,
  // Stash operations
  gitStash,
  gitStashList,
  gitStashPop,
  gitStashApply,
  gitStashDrop,
  // Branch operations
  gitBranch,
  gitSwitch,
  // Cherry-pick operations
  gitCherryPick,
  gitCherryPickAbort,
  gitCherryPickContinue,
  // Rebase operations
  gitRebase,
  gitRebaseAbort,
  gitRebaseContinue,
  gitRebaseSkip,
  // Merge operations
  gitMerge,
  gitMergeAbort,
  // Commit operations
  gitCommit,
  gitAdd,
  gitReset,
  getAutoCommitInfo,
  commitSessionChanges,
  stageSessionPaths,
  // Log operations
  gitLog,
  // Remote operations
  gitFetch,
  gitPull,
  gitPush
} from '../actions/git.js';
import { WorktreeManager } from '../actions/worktree.js';
import { applyFormatter } from '../actions/formatters.js';
import { applyNotebookEdit } from '../actions/notebook.js';
import { loadCustomCommand, saveCustomCommand } from './customCommands.js';
import { webSearch, fetchUrl, getPackageInfo, formatSearchResults, formatPackageInfo } from '../actions/web.js';
import { ManagedSearchCapError } from '../search/managedWebSearch.js';
import { webRepo, formatRepoInfo, formatRepoDir } from '../actions/webRepo.js';
import { projectTracker } from '../actions/projectTracker.js';
import { installSubAgentFromCatalog, searchSubAgentsCatalog } from '../actions/subAgentsCatalog.js';
import { PermissionManager } from '../permissions/PermissionManager.js';
import { extractPatchTarget } from '../utils/patchValidator.js';
import {
  getPermissionPolicyDisposition,
  type PermissionContext,
} from '../permissions/types.js';
import {
  normalizeYoloInput,
  parseYoloPattern,
  isToolAllowedByYolo,
} from '../permissions/yoloMode.js';
import type { ProjectManager } from '../session/ProjectManager.js';
import type {
  AgentAction,
  AgentRuntime,
  ExplorationEvent,
  ToolActionOutcome,
  ToolExecutionContext,
  ToolFailureKind,
  ToolOutputChunk,
} from '../types.js';
import type { FileActionManager, FileWriteReceipt, ReadFileWindowResult } from '../actions/filesystem.js';
import {
  buildToolPermissionContexts,
  DEFAULT_TOOL_DEFINITIONS,
  shouldPromptForToolPermission,
  searchToolDefinitions,
  type ToolDefinition,
  type ToolParameter,
} from './toolManager.js';
import type { FFFSearchProvider } from '../search/fffSearchProvider.js';
import { NO_DAEMON_MESSAGE } from '../runtime/noDaemon.js';
import { ToolsRegistry, createToolsRegistry, type MetaToolDefinition } from './toolsRegistry.js';
import { MetaToolService } from './metaTools/MetaToolService.js';
import type { MemoryManager } from '../memory/MemoryManager.js';
import { areMemoriesUsed, MEMORY_USE_OFF_MESSAGE } from '../memory/memoryUse.js';
import { SecurityScanner } from './SecurityScanner.js';
import { execSync } from 'node:child_process';
import { PlanFileStorage } from '../modes/planMode/PlanFileStorage.js';
import { parsePlanNotes } from '../modes/planMode/PlanParser.js';
import type { Plan } from '../modes/planMode/types.js';
import { getPlanModeManager } from '../commands/plan.js';
import { randomUUID } from 'node:crypto';
import { withCommandCoordination, type CommandCoordinationContext } from '../session/peers/CommandCoordinationGate.js';
import type { ResourceCoordinatorClient } from '../session/peers/ResourceCoordinator.js';
import type { PeerClient } from '../session/peers/PeerMessaging.js';
import { executePeerTool, PEER_TOOL_NAMES, validatePeerToolAction } from './peerTools.js';
import { GoalManager } from '../goals/GoalManager.js';
import { goalManagerContinuityOptions } from '../goals/GoalContinuity.js';
import { parseGoalStatus, type GoalMutationResult, type GoalState } from '../goals/types.js';
import { GOAL_FEATURE_DISABLED_MESSAGE, isGoalFeatureEnabled } from '../goals/feature.js';
import { initExperiment, runExperiment, logExperiment } from '../autoresearch/tools.js';
import { replayExperiment } from '../autoresearch/replay.js';
import {
  compareExperiments,
  getAutoresearchHistory,
  getParetoExperiments,
  pinExperiment,
  pruneArtifacts,
  rescoreExperiments,
} from '../autoresearch/analysis.js';
import { AgentRegistry } from './agents/AgentRegistry.js';
import {
  isGitMutationCommand,
  type PeerWarning,
} from '../session/peers/index.js';
import {
  ReadSessionLedger,
  resolveStatefulReadMode,
  type ReadStateStore,
} from './agent/ReadSessionLedger.js';
import { buildLocalWorkMap, parseWorkMapHarnesses } from '../integrations/ahtraces/workMap.js';
import { zitFileResource } from '../utils/sessionZit.js';

interface ActivityTodo {
  id?: string;
  title?: string;
  content?: string;
  status?: string;
  activeForm?: string;
  [key: string]: unknown;
}

const TODO_ACTIVITY_STATE_PATH = '.autohand/agents/tasks/todos.json';

/** Response from permission-request hook */
export interface PermissionHookResponse {
  /** Decision from hook */
  decision?: 'allow' | 'deny' | 'ask' | 'block';
  /** Reason for decision */
  reason?: string;
  /** Modified tool input */
  updatedInput?: Record<string, unknown>;
}

export interface ActionExecutorOptions {
  peerMessaging?: () => PeerClient | undefined;
  resourceCoordinator?: () => ResourceCoordinatorClient | undefined;
  resourceWaitTimeoutMs?: number;
  onResourceWaiting?: CommandCoordinationContext['onWaiting'];
  runtime: AgentRuntime;
  files: FileActionManager;
  resolveWorkspacePath: (relativePath: string) => string;
  confirmDangerousAction: (message: string, context?: { tool?: string; path?: string; command?: string }) => Promise<boolean>;
  projectManager?: ProjectManager;
  sessionId?: string;
  getCurrentSessionId?: () => string | undefined;
  getCommandOutputDirectory?: () => string | undefined;
  onExploration?: (entry: ExplorationEvent) => void;
  toolsRegistry?: ToolsRegistry;
  metaToolService?: MetaToolService;
  getRegisteredTools?: () => ToolDefinition[];
  permissionManager?: PermissionManager;
  memoryManager?: MemoryManager;
  onToolOutput?: (chunk: ToolOutputChunk) => void;
  onFileModified?: (
    filePath?: string,
    changeType?: 'create' | 'modify' | 'delete',
    toolCallId?: string,
  ) => void;
  /** Callback to handle ask_followup_question tool - delegates to agent for TUI coordination */
  onAskFollowup?: (question: string, suggestedAnswers?: string[]) => Promise<string>;
  /** Callback when a plan is created - allows agent to store plan and ask for acceptance */
  onPlanCreated?: (plan: Plan, filePath: string) => Promise<string>;
  /** Callback to check permission hooks before prompting user */
  onPermissionRequest?: (context: {
    tool: string;
    path?: string;
    command?: string;
    args?: Record<string, unknown>;
  }) => Promise<PermissionHookResponse | undefined>;
  /** Callback to fire review lifecycle hook events (review:start, review:completed, review:failed) */
  onReviewHook?: (event: string, context: {
    reviewPath?: string;
    reviewScope?: string;
    reviewInstructions?: string;
    reviewError?: string;
  }) => Promise<void>;
  /** Callback to fire auto-research lifecycle hook events. */
  onAutoresearchHook?: (event: string, context: {
    tool?: string;
    args?: Record<string, unknown>;
    output?: string;
    success?: boolean;
    error?: string;
    attemptId?: string;
    decision?: string;
  }) => Promise<void>;
  onPrepareGoalActivation?: () => (() => void);
  onGoalActivated?: (goal: GoalState) => void | Promise<void>;
  /** Callback to fire after a goal objective has been created. */
  onGoalWrittenCompleted?: (context: {
    goalId?: string;
    goalObjective: string;
    goalSource: string;
  }) => Promise<void>;
  /** Callback to wrap modal operations with proper inkRenderer pause/resume */
  onModalPause?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Callback to request directory access outside workspace - returns resolved path if granted, undefined if denied */
  onRequestDirectoryAccess?: (path: string, reason?: string) => Promise<string | undefined>;
  /** Callbacks for live command display in Ink TUI (used by shell tool) */
  onLiveCommandStart?: (command: string) => string;
  onLiveCommandOutput?: (id: string, stream: 'stdout' | 'stderr', chunk: string) => void;
  onLiveCommandFinish?: (id: string, success: boolean, error?: string) => void;
  onLiveCommandRemove?: (id: string) => void;
  onMetaToolCreated?: (definition: MetaToolDefinition) => void;
  /** Push todo_write tasks into the sticky Ink activity panel. */
  onActivityTodosUpdated?: (todos: ActivityTodo[]) => boolean | void;
  /** Registry of currently running background shell processes, for /ps and /stop. */
  backgroundProcessRegistry?: BackgroundProcessRegistry;
  /** Concurrent sessions sharing this workspace. */
  peerAwareness?: {
    warnForWrite(relativePath: string, currentMtimeMs?: number): PeerWarning[];
    warnForCommand(command: string): PeerWarning[];
    adoptRepoBaseline(): Promise<void>;
    recordRead(relativePath: string, mtimeMs: number): void;
    recordWrite(relativePath: string): void;
  };
  onPeerWarning?: (warning: PeerWarning) => void;
  onToolActivity?: (activity?: { tool: string; command?: string }) => void;
  /** Optional persistence boundary for stateful model-visible reads. */
  readStateStore?: ReadStateStore;
}

type AgentExecutorDeps = ActionExecutorOptions;
type ToolFailureOutcome = Extract<ToolActionOutcome, { success: false }>;

const READ_FILE_MAX_LINES = 2_000;
const READ_FILE_MAX_BYTES = 128 * 1024;
const READ_FILE_MAX_LINE_CHARACTERS = 2_000;

interface ToolOutcomeCapture {
  commandOutput?: CommandModelOutput;
  failure?: ToolFailureOutcome;
  imagePaths?: string[];
}

interface ActionExecutionState {
  started: boolean;
}

interface BackgroundCommandTracker {
  onExit(completion: BackgroundProcessCompletion): void;
  markStarted(): void;
}

const GOAL_TOOL_TYPES = new Set<string>([
  'get_goal',
  'create_goal',
  'create_goal_from_template',
  'update_goal',
  'clear_goal',
  'list_goal_templates',
  'enqueue_goal',
  'list_goal_queue',
  'start_queued_goal',
  'dequeue_goal',
  'remove_queued_goal',
]);

const PEER_GIT_COMMAND_BY_ACTION: Readonly<Record<string, string>> = {
  git_switch: 'git switch',
  git_cherry_pick: 'git cherry-pick',
  git_cherry_pick_abort: 'git cherry-pick',
  git_cherry_pick_continue: 'git cherry-pick',
  git_rebase: 'git rebase',
  git_rebase_abort: 'git rebase',
  git_rebase_continue: 'git rebase',
  git_rebase_skip: 'git rebase',
  git_merge: 'git merge',
  git_merge_abort: 'git merge',
  git_commit: 'git commit',
  auto_commit: 'git commit',
  git_reset: 'git reset',
  git_push: 'git push',
};

/** Tools whose writes reach FileActionManager's write guard with their content. */
const ZIT_CONTENT_CLAIMED_ACTIONS = new Set<string>([
  'write_file',
  'append_file',
  'apply_patch',
  'search_replace',
  'multi_file_edit',
  'notebook_edit',
  'format_file',
]);

/** Files a unified diff touches, from its `--- a/x` and `+++ b/x` headers. */
function pathsInUnifiedDiff(diff: string): string[] {
  const paths = new Set<string>();
  for (const line of diff.split('\n')) {
    const match = /^(?:---|\+\+\+) (?:[ab]\/)?(.+?)\s*$/.exec(line);
    if (match && match[1] !== '/dev/null') {
      paths.add(match[1]);
    }
  }
  return [...paths];
}

const PEER_DIRECT_WRITE_ACTIONS = new Set<string>([
  'write_file',
  'append_file',
  'apply_patch',
  'notebook_edit',
  'create_directory',
  'delete_path',
  'search_replace',
  'format_file',
  'git_checkout',
]);

/** Search results are full text blobs keyed by query; keep a recent window, not the session's history. */
export const MAX_SEARCH_CACHE_ENTRIES = 100;

export class ActionExecutor {
  private searchCapNoticeSession: string | undefined;
  private readonly runtime: AgentExecutorDeps['runtime'];
  private readonly files: AgentExecutorDeps['files'];
  private readonly resolveWorkspacePath: AgentExecutorDeps['resolveWorkspacePath'];
  private readonly confirmDangerousAction: AgentExecutorDeps['confirmDangerousAction'];
  private readonly projectManager?: ProjectManager;
  private readonly sessionId?: string;
  private readonly logExploration?: (entry: ExplorationEvent) => void;
  private readonly toolsRegistry: ToolsRegistry;
  private readonly metaToolService: MetaToolService;
  private readonly getRegisteredTools: () => ToolDefinition[];
  private readonly permissionManager: PermissionManager;
  private readonly memoryManager?: MemoryManager;
  private readonly onToolOutput?: (chunk: ToolOutputChunk) => void;
  private readonly onFileModified?: AgentExecutorDeps['onFileModified'];
  private readonly onAskFollowup?: AgentExecutorDeps['onAskFollowup'];
  private readonly onPlanCreated?: AgentExecutorDeps['onPlanCreated'];
  private readonly plansCreatedThisSession = new Set<string>();
  private readonly onPermissionRequest?: AgentExecutorDeps['onPermissionRequest'];
  private readonly onReviewHook?: AgentExecutorDeps['onReviewHook'];
  private readonly onAutoresearchHook?: AgentExecutorDeps['onAutoresearchHook'];
  private readonly onGoalWrittenCompleted?: AgentExecutorDeps['onGoalWrittenCompleted'];
  private readonly onGoalActivated?: AgentExecutorDeps['onGoalActivated'];
  private readonly onModalPause?: AgentExecutorDeps['onModalPause'];
  private readonly onRequestDirectoryAccess?: AgentExecutorDeps['onRequestDirectoryAccess'];
  private readonly onLiveCommandStart?: AgentExecutorDeps['onLiveCommandStart'];
  private readonly onLiveCommandOutput?: AgentExecutorDeps['onLiveCommandOutput'];
  private readonly onLiveCommandFinish?: AgentExecutorDeps['onLiveCommandFinish'];
  private readonly onLiveCommandRemove?: AgentExecutorDeps['onLiveCommandRemove'];
  private readonly onMetaToolCreated?: AgentExecutorDeps['onMetaToolCreated'];
  private readonly onActivityTodosUpdated?: AgentExecutorDeps['onActivityTodosUpdated'];
  private readonly backgroundProcessRegistry?: AgentExecutorDeps['backgroundProcessRegistry'];
  private readonly peerAwareness?: AgentExecutorDeps['peerAwareness'];
  private readonly onPeerWarning?: AgentExecutorDeps['onPeerWarning'];
  private readonly onToolActivity?: AgentExecutorDeps['onToolActivity'];
  private readonly readSessionLedger: ReadSessionLedger;
  private readonly securityScanner: SecurityScanner;
  private readonly searchCache: Map<string, string> = new Map();

  private cacheSearchResult(cacheKey: string, result: string): void {
    setBounded(this.searchCache, cacheKey, result, MAX_SEARCH_CACHE_ENTRIES);
  }
  private todoActivityForCurrentTurn: ActivityTodo[] | null = null;
  private fffSearchProviderPromise: Promise<FFFSearchProvider> | null = null;
  private fffSearchWorkspaceRoot: string | null = null;
  private fffSearchIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly FFF_SEARCH_IDLE_TTL_MS = 60_000;

  constructor(private readonly deps: AgentExecutorDeps) {
    this.runtime = deps.runtime;
    this.files = deps.files;
    const zitClaims = deps.runtime.zitClaims;
    if (zitClaims) {
      this.files.setWriteGuard((relativePath, previous, next) => {
        const result = zitClaims.claimEdit(relativePath, previous, next);
        if (!result.ok) {
          throw new Error(result.message);
        }
      });
    }
    this.resolveWorkspacePath = deps.resolveWorkspacePath;
    this.confirmDangerousAction = deps.confirmDangerousAction;
    this.projectManager = deps.projectManager;
    this.sessionId = deps.sessionId;
    this.logExploration = deps.onExploration;
    this.toolsRegistry = deps.toolsRegistry ?? createToolsRegistry(deps.runtime.workspaceRoot, undefined, {
      projectToolsTrusted: deps.runtime.config.workspaceTrust?.trusted === true,
    });
    this.metaToolService = deps.metaToolService ?? new MetaToolService(this.toolsRegistry);
    this.getRegisteredTools = deps.getRegisteredTools ?? (() => []);
    this.permissionManager = deps.permissionManager ?? new PermissionManager(deps.runtime.config.permissions);
    this.memoryManager = deps.memoryManager;
    this.onToolOutput = deps.onToolOutput;
    this.onFileModified = deps.onFileModified;
    this.onAskFollowup = deps.onAskFollowup;
    this.onPlanCreated = deps.onPlanCreated;
    this.onPermissionRequest = deps.onPermissionRequest;
    this.onReviewHook = deps.onReviewHook;
    this.onAutoresearchHook = deps.onAutoresearchHook;
    this.onGoalWrittenCompleted = deps.onGoalWrittenCompleted;
    this.onGoalActivated = deps.onGoalActivated;
    this.onModalPause = deps.onModalPause;
    this.onRequestDirectoryAccess = deps.onRequestDirectoryAccess;
    this.onLiveCommandStart = deps.onLiveCommandStart;
    this.onLiveCommandOutput = deps.onLiveCommandOutput;
    this.onLiveCommandFinish = deps.onLiveCommandFinish;
    this.onLiveCommandRemove = deps.onLiveCommandRemove;
    this.onMetaToolCreated = deps.onMetaToolCreated;
    this.onActivityTodosUpdated = deps.onActivityTodosUpdated;
    this.backgroundProcessRegistry = deps.backgroundProcessRegistry;
    this.peerAwareness = deps.peerAwareness;
    this.onPeerWarning = deps.onPeerWarning;
    this.onToolActivity = deps.onToolActivity;
    this.readSessionLedger = new ReadSessionLedger(deps.readStateStore);
    this.files.setPreviewStaleCheckEnabled?.(
      resolveStatefulReadMode(this.runtime.config) === 'enforce',
    );
    this.securityScanner = new SecurityScanner();
  }

  beginTodoActivityTurn(): void {
    this.todoActivityForCurrentTurn = null;
  }

  hasIncompleteTodoActivity(): boolean {
    return this.todoActivityForCurrentTurn?.some(
      (todo) => todo.status === 'pending' || todo.status === 'in_progress',
    ) ?? false;
  }

  private createGoalManager(signal?: AbortSignal): GoalManager {
    return new GoalManager(this.runtime.workspaceRoot, {
      sessionId: this.deps.getCurrentSessionId?.() ?? this.sessionId,
      ...goalManagerContinuityOptions(this.runtime.goalContinuity),
      signal,
    });
  }

  private shouldDisplayToolOutput(): boolean {
    return this.runtime.config.ui?.silentToolOutput !== true;
  }

  private async getFFFSearchProvider(): Promise<FFFSearchProvider> {
    if (this.fffSearchIdleTimer) {
      clearTimeout(this.fffSearchIdleTimer);
      this.fffSearchIdleTimer = null;
    }

    const workspaceRoot = this.runtime.workspaceRoot;
    if (this.fffSearchProviderPromise && this.fffSearchWorkspaceRoot === workspaceRoot) {
      return this.fffSearchProviderPromise;
    }

    if (this.fffSearchProviderPromise) {
      this.fffSearchProviderPromise.then((provider) => provider.destroy()).catch(() => {});
    }

    const { FFFSearchProvider } = await import('../search/fffSearchProvider.js');
    this.fffSearchWorkspaceRoot = workspaceRoot;
    this.fffSearchProviderPromise = this.runtime.options.daemon === false
      ? FFFSearchProvider.create(workspaceRoot, { background: false })
      : FFFSearchProvider.create(workspaceRoot);
    return this.fffSearchProviderPromise;
  }

  private scheduleFFFSearchProviderCleanup(): void {
    if (!this.fffSearchProviderPromise) {
      return;
    }
    if (this.runtime.options.daemon === false) {
      const provider = this.fffSearchProviderPromise;
      this.fffSearchProviderPromise = null;
      this.fffSearchWorkspaceRoot = null;
      void provider.then(value => value.destroy()).catch(() => {});
      return;
    }

    if (this.fffSearchIdleTimer) {
      clearTimeout(this.fffSearchIdleTimer);
    }

    this.fffSearchIdleTimer = setTimeout(() => {
      const providerPromise = this.fffSearchProviderPromise;
      this.fffSearchProviderPromise = null;
      this.fffSearchWorkspaceRoot = null;
      this.fffSearchIdleTimer = null;
      providerPromise?.then((provider) => provider.destroy()).catch(() => {});
    }, ActionExecutor.FFF_SEARCH_IDLE_TTL_MS);
    this.fffSearchIdleTimer.unref?.();
  }

  /**
   * Check permission hooks before prompting user.
   * Returns true if allowed, false if denied/blocked, undefined if should ask user.
   */
  private async checkPermissionHook(context: {
    tool: string;
    path?: string;
    command?: string;
    args?: Record<string, unknown>;
  }): Promise<{ allowed?: boolean; blocked?: boolean; reason?: string; updatedInput?: Record<string, unknown> }> {
    if (!this.onPermissionRequest) {
      return {}; // No hook handler, defer to normal flow
    }

    const hookResponse = await this.onPermissionRequest(context);
    if (!hookResponse?.decision) {
      return {}; // No decision from hook
    }

    switch (hookResponse.decision) {
      case 'allow':
        return { allowed: true, updatedInput: hookResponse.updatedInput };
      case 'deny':
        return { allowed: false, reason: hookResponse.reason ?? 'Denied by hook' };
      case 'block':
        return { blocked: true, reason: hookResponse.reason ?? 'Blocked by hook' };
      case 'ask':
      default:
        return {}; // Continue with normal prompt flow
    }
  }

  /**
   * Build the permission context for an action. Dynamic meta-tools are expanded
   * to the exact shell command that will execute so blacklist checks cannot be
   * bypassed by authorizing only the friendly tool name.
   */
  getPermissionContext(action: AgentAction): PermissionContext {
    return this.getPermissionContexts(action)[0];
  }

  getPermissionContexts(action: AgentAction): PermissionContext[] {
    if (!action || typeof action.type !== 'string' || action.type.length === 0) {
      throw new Error('Cannot authorize an action without a valid tool type.');
    }

    const values = action as unknown as Record<string, unknown>;
    const metaTool = this.toolsRegistry.getMetaTool(action.type);
    if (metaTool) {
      return [{
        tool: 'run_command',
        command: this.buildMetaToolCommand(metaTool, values),
        description: `Meta-tool ${metaTool.name}: ${metaTool.description}`,
      }];
    }

    return buildToolPermissionContexts(action);
  }

  private async authorizeDirectAction(
    action: AgentAction
  ): Promise<{ allowed: boolean; approvalHandled: boolean; output?: string }> {
    let permissionContexts: PermissionContext[];
    let permissionContext: PermissionContext;
    let dispositions: Array<ReturnType<typeof getPermissionPolicyDisposition>>;
    try {
      permissionContexts = this.getPermissionContexts(action);
      permissionContext = permissionContexts[0];
    } catch (error) {
      return {
        allowed: false,
        approvalHandled: false,
        output: `Error: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    let permissionReason = 'unknown';
    try {
      const decisions = permissionContexts.map(context => this.permissionManager.checkPermission(context));
      const deniedIndex = decisions.findIndex(decision => getPermissionPolicyDisposition(decision) === 'deny');
      if (deniedIndex !== -1) {
        permissionReason = typeof decisions[deniedIndex]?.reason === 'string'
          ? decisions[deniedIndex].reason
          : 'unknown';
      }
      dispositions = decisions.map(decision => getPermissionPolicyDisposition(decision));
    } catch (error) {
      return {
        allowed: false,
        approvalHandled: false,
        output: `Blocked: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (dispositions.includes('deny')) {
      return {
        allowed: false,
        approvalHandled: false,
        output: `Blocked: Permission policy denied ${action.type} (${permissionReason}).`,
      };
    }
    if (dispositions.every(disposition => disposition === 'allow')) {
      return { allowed: true, approvalHandled: true };
    }

    const promptIndex = dispositions.indexOf('prompt');
    permissionContext = promptIndex === -1 ? permissionContexts[0] : permissionContexts[promptIndex];

    const metaTool = this.toolsRegistry.getMetaTool(action.type);
    if (action.type === 'write_file' || metaTool) {
      // Preserve the richer legacy preview/permission-hook flows for direct
      // callers. Canonical ToolManager calls bypass these with approvalHandled.
      return { allowed: true, approvalHandled: false };
    }
    const definition = this.getRegisteredTools().find(tool => tool.name === action.type)
      ?? DEFAULT_TOOL_DEFINITIONS.find(tool => tool.name === action.type);
    const requiresApproval = shouldPromptForToolPermission(
      action.type,
      definition?.requiresApproval === true,
      permissionContext.tool,
    );
    if (!requiresApproval) {
      return { allowed: true, approvalHandled: true };
    }

    const fullCommand = permissionContext.command
      ? formatShellCommand(permissionContext.command, permissionContext.args)
      : undefined;
    const message = definition?.approvalMessage ?? `Allow tool ${action.type}?`;
    const confirmed = await this.confirmDangerousAction(message, {
      tool: permissionContext.tool,
      path: permissionContext.path,
      command: fullCommand,
    });
    if (!confirmed) {
      return {
        allowed: false,
        approvalHandled: false,
        output: `Skipped ${action.type}.`,
      };
    }
    return { allowed: true, approvalHandled: true };
  }

  private validateToolAction(action: AgentAction): ToolFailureOutcome | undefined {
    if (!action || typeof action.type !== 'string' || action.type.length === 0) {
      return {
        success: false,
        kind: 'validation',
        error: 'Unsupported action type',
        output: 'Error: Unsupported action type',
      };
    }

    const values = action as unknown as Record<string, unknown>;
    const peerFailure = validatePeerToolAction(action);
    if (peerFailure) return { success: false, kind: 'validation', error: peerFailure, output: peerFailure };
    if (action.type === 'read_file') {
      for (const field of ['offset', 'limit'] as const) {
        const value = values[field];
        if (value !== undefined
          && (typeof value !== 'number'
            || !Number.isFinite(value)
            || !Number.isInteger(value)
            || value < 0)) {
          const error = `read_file requires "${field}" to be a non-negative integer.`;
          return {
            success: false,
            kind: 'validation',
            error,
            output: `Error: ${error}`,
          };
        }
      }
    }
    if ((action.type === 'run_command' || action.type === 'shell')
      && (typeof values.command !== 'string' || values.command.length === 0)) {
      const error = `${action.type} requires a "command" argument (string)`;
      return {
        success: false,
        kind: 'validation',
        error,
        output: `Error: ${error}`,
      };
    }

    const metaTool = this.toolsRegistry.getMetaTool(action.type);
    const registeredDefinition = this.getRegisteredTools().find(tool => tool.name === action.type)
      ?? DEFAULT_TOOL_DEFINITIONS.find(tool => tool.name === action.type);
    const parameters = metaTool
      ? metaTool.parameters as unknown as ToolDefinition['parameters']
      : registeredDefinition?.parameters;
    if (!parameters) {
      return undefined;
    }

    for (const required of parameters.required ?? []) {
      const value = values[required];
      if (value === undefined || value === null || value === '') {
        const error = `${action.type} requires a "${required}" argument.`;
        return {
          success: false,
          kind: 'validation',
          error,
          output: `Error: ${error}`,
        };
      }
    }

    for (const [name, schema] of Object.entries(parameters.properties)) {
      if (values[name] !== undefined && !this.matchesToolParameter(values[name], schema)) {
        const error = `${action.type} requires "${name}" to be ${schema.type}.`;
        return {
          success: false,
          kind: 'validation',
          error,
          output: `Error: ${error}`,
        };
      }
    }
    return undefined;
  }

  private matchesToolParameter(value: unknown, schema: ToolParameter): boolean {
    if (schema.enum && (typeof value !== 'string' || !schema.enum.includes(value))) {
      return false;
    }
    switch (schema.type) {
      case 'string':
        return typeof value === 'string';
      case 'number':
        return typeof value === 'number' && Number.isFinite(value);
      case 'integer':
        return typeof value === 'number' && Number.isInteger(value);
      case 'boolean':
        return typeof value === 'boolean';
      case 'array':
        return Array.isArray(value) && (schema.items === undefined
          || value.every(item => this.matchesToolArrayItem(item, schema.items!)));
      case 'object':
        return value !== null && typeof value === 'object' && !Array.isArray(value);
      default:
        return false;
    }
  }

  private matchesToolArrayItem(
    value: unknown,
    schema: NonNullable<ToolParameter['items']>,
  ): boolean {
    if (schema.enum && (typeof value !== 'string' || !schema.enum.includes(value))) {
      return false;
    }
    if (schema.type === 'object') {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
      }
      const record = value as Record<string, unknown>;
      const objectSchema = schema as {
        properties?: Record<string, ToolParameter>;
        required?: string[];
      };
      if ((objectSchema.required ?? []).some(name => record[name] === undefined || record[name] === null)) {
        return false;
      }
      return Object.entries(objectSchema.properties ?? {}).every(([name, property]) =>
        record[name] === undefined || this.matchesToolParameter(record[name], property)
      );
    }
    return this.matchesToolParameter(value, {
      type: schema.type,
      description: schema.description ?? '',
      enum: schema.enum,
    });
  }

  private recordToolFailure(
    capture: ToolOutcomeCapture | undefined,
    kind: ToolFailureKind,
    error: string,
    output?: string,
    exitCode?: number | null,
  ): string {
    const normalizedError = error.trim() || output?.trim() || 'Tool execution failed.';
    if (capture && !capture.failure) {
      capture.failure = {
        success: false,
        kind,
        error: normalizedError,
        ...(output === undefined ? {} : { output }),
        ...(exitCode === undefined ? {} : { exitCode }),
      };
    }
    return output ?? normalizedError;
  }

  private normalizeToolError(error: unknown): string {
    if (error instanceof Error && error.message.trim().length > 0) {
      return error.message;
    }
    const message = String(error).trim();
    return message || 'Tool execution failed.';
  }

  private createBackgroundCommandTracker(
    liveCommandId: string | undefined,
  ): BackgroundCommandTracker | undefined {
    if (!liveCommandId || !this.onLiveCommandFinish) {
      return undefined;
    }

    let started = false;
    let finished = false;
    let pendingCompletion: BackgroundProcessCompletion | undefined;
    const finish = (completion: BackgroundProcessCompletion): void => {
      if (finished) {
        return;
      }
      finished = true;

      const error = this.formatBackgroundCommandError(completion);
      this.onLiveCommandFinish?.(liveCommandId, error === undefined, error);
    };

    return {
      onExit: (completion) => {
        if (finished || pendingCompletion) {
          return;
        }
        if (!started) {
          pendingCompletion = completion;
          return;
        }
        finish(completion);
      },
      markStarted: () => {
        if (started) {
          return;
        }
        started = true;
        if (pendingCompletion) {
          const completion = pendingCompletion;
          pendingCompletion = undefined;
          finish(completion);
        }
      },
    };
  }

  private formatBackgroundCommandError(completion: BackgroundProcessCompletion): string | undefined {
    if (completion.error) {
      return `Background command failed: ${this.normalizeToolError(completion.error)}`;
    }
    if (completion.signal) {
      return `Background command terminated by ${completion.signal}.`;
    }
    if (completion.code !== 0) {
      return `Background command exited with code ${completion.code ?? 'unknown'}.`;
    }
    return undefined;
  }

  private isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
    return signal?.aborted === true
      || (error instanceof Error && error.name === 'AbortError');
  }

  private createAbortedOutcome(error?: unknown): ToolActionOutcome {
    const details = error !== null && typeof error === 'object'
      ? error as Record<string, unknown>
      : undefined;
    const stdout = typeof details?.stdout === 'string' ? details.stdout : '';
    const output = typeof details?.output === 'string' ? details.output : '';
    const stderr = typeof details?.stderr === 'string' ? details.stderr : '';
    const partialOutput = [stdout || output, stderr].filter(Boolean).join('\n') || undefined;

    return {
      success: false,
      kind: 'aborted',
      error: error === undefined ? 'Tool execution aborted.' : this.normalizeToolError(error),
      ...(partialOutput === undefined ? {} : { output: partialOutput }),
    };
  }

  private rethrowAbortFailure(error: unknown, signal?: AbortSignal): void {
    if (this.isAbortFailure(error, signal)) {
      throw error;
    }
  }

  private normalizePatchAction(action: AgentAction): AgentAction {
    if (!action || action.type !== 'apply_patch') return action;
    const patch = this.pickText(action.patch, action.diff);
    if (!patch) return action;
    const target = extractPatchTarget(patch);
    return !action.path && target !== undefined ? { ...action, path: target } : action;
  }

  async execute(action: AgentAction, context?: ToolExecutionContext): Promise<string | undefined> {
    action = this.normalizePatchAction(action);
    return this.withToolActivity(action, () => this.executeLegacy(action, context));
  }

  async executeForTool(
    action: AgentAction,
    context?: ToolExecutionContext,
  ): Promise<ToolActionOutcome> {
    if (context?.signal?.aborted) {
      return this.createAbortedOutcome();
    }

    try {
      action = this.normalizePatchAction(action);
    } catch (error) {
      const message = this.normalizeToolError(error);
      return { success: false, kind: 'validation', error: message, output: `Error: ${message}` };
    }

    const validationFailure = this.validateToolAction(action);
    if (validationFailure) {
      return validationFailure;
    }

    const capture: ToolOutcomeCapture = {};
    if (action.type === 'run_command' || action.type === 'shell') {
      capture.commandOutput = new CommandModelOutput(
        resolveMaxCommandOutputChars(this.runtime.config.tools?.maxCommandOutputChars),
        this.deps.getCommandOutputDirectory?.(),
      );
    }
    const withImages = (outcome: ToolActionOutcome): ToolActionOutcome => {
      if (capture.commandOutput) {
        const observation = formatToolObservation({ tool: action.type, ...outcome });
        const modelOutput = capture.commandOutput.finish(observation);
        if (modelOutput !== observation) outcome = { ...outcome, modelOutput };
      }
      return capture.imagePaths?.length ? { ...outcome, imagePaths: capture.imagePaths } : outcome;
    };
    try {
      const output = await this.withToolActivity(
        action,
        () => this.executeLegacy(action, context, capture),
      );
      if (context?.signal?.aborted) {
        return withImages(this.createAbortedOutcome());
      }
      if (capture.failure) {
        return withImages(capture.failure);
      }
      return withImages(output === undefined ? { success: true } : { success: true, output });
    } catch (error) {
      if (this.isAbortFailure(error, context?.signal)) {
        return withImages(this.createAbortedOutcome(error));
      }
      return withImages({
        success: false,
        kind: 'operational',
        error: this.normalizeToolError(error),
      });
    }
  }

  private notifyFileModified(
    filePath: string,
    changeType: 'create' | 'modify' | 'delete',
    toolCallId?: string,
  ): void {
    this.peerAwareness?.recordWrite(this.toWorkspaceRelative(filePath) ?? filePath);
    if (toolCallId === undefined) {
      this.onFileModified?.(filePath, changeType);
      return;
    }
    this.onFileModified?.(filePath, changeType, toolCallId);
  }

  private async withToolActivity<T>(action: AgentAction, operation: () => Promise<T>): Promise<T> {
    const command = this.commandForPeerGuard(action);
    this.onToolActivity?.({
      tool: action.type,
      ...(command ? { command } : {}),
    });
    try {
      return await operation();
    } finally {
      this.onToolActivity?.();
    }
  }

  private async preflightPeerAction(action: AgentAction): Promise<string | undefined> {
    const command = this.commandForPeerGuard(action);
    if (command) {
      this.emitPeerWarnings(this.peerAwareness?.warnForCommand(command) ?? []);
    }

    for (const candidate of this.writePathsForPeerGuard(action)) {
      const relativePath = this.toWorkspaceRelative(candidate);
      if (!relativePath) {
        continue;
      }
      const currentMtimeMs = await this.readMtime(relativePath);
      const warnings = this.peerAwareness?.warnForWrite(relativePath, currentMtimeMs) ?? [];
      this.emitPeerWarnings(warnings);
      const claimConflict = warnings.find((warning) => warning.kind === 'claim-conflict');
      if (!claimConflict || this.isPeerConfirmationBypassed()) {
        continue;
      }
      const confirmed = await this.confirmDangerousAction(claimConflict.message, {
        tool: action.type,
        path: relativePath,
      });
      if (!confirmed) {
        return `Skipped ${action.type}: ${relativePath} is claimed by another session.`;
      }
    }
    return undefined;
  }

  private emitPeerWarnings(warnings: PeerWarning[]): void {
    for (const warning of warnings) {
      this.onPeerWarning?.(warning);
    }
  }

  private isPeerConfirmationBypassed(): boolean {
    return this.runtime.options.yes === true
      || this.runtime.config.ui?.autoConfirm === true
      || Boolean(this.runtime.options.yolo)
      || this.runtime.options.unrestricted === true;
  }

  private async recordPeerRead(filePath: string): Promise<void> {
    const relativePath = this.toWorkspaceRelative(filePath);
    if (!relativePath) {
      return;
    }
    const mtimeMs = await this.readMtime(relativePath);
    if (mtimeMs !== undefined) {
      this.peerAwareness?.recordRead(relativePath, mtimeMs);
    }
  }

  private async readMtime(relativePath: string): Promise<number | undefined> {
    try {
      const stats = await fse.stat(path.resolve(this.runtime.workspaceRoot, relativePath));
      return stats.mtimeMs;
    } catch {
      return undefined;
    }
  }

  private toWorkspaceRelative(filePath: string): string | undefined {
    let resolved: string;
    try {
      resolved = this.resolveWorkspacePath(filePath);
    } catch {
      return undefined;
    }
    const relativePath = path.relative(this.runtime.workspaceRoot, resolved);
    if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`)) {
      return undefined;
    }
    return relativePath.split(path.sep).join('/');
  }

  private commandForPeerGuard(action: AgentAction): string | undefined {
    if (action.type === 'run_command' || action.type === 'shell') {
      return formatShellCommand(action.command ?? '', action.args) || undefined;
    }
    if (action.type === 'git_checkout') {
      return `git checkout ${action.path ?? ''}`.trim();
    }
    return PEER_GIT_COMMAND_BY_ACTION[action.type];
  }

  private writePathsForPeerGuard(action: AgentAction): string[] {
    if (PEER_DIRECT_WRITE_ACTIONS.has(action.type)) {
      const candidate = 'path' in action && typeof action.path === 'string'
        ? action.path
        : undefined;
      return candidate ? [candidate] : [];
    }
    if (action.type === 'rename_path') {
      return [action.from, action.to].filter((value): value is string => Boolean(value));
    }
    if (action.type === 'copy_path') {
      return action.to ? [action.to] : [];
    }
    if (action.type === 'add_dependency' || action.type === 'remove_dependency') {
      return ['package.json'];
    }
    if (action.type === 'multi_file_edit') {
      return action.file_path ? [action.file_path] : [];
    }
    if (action.type === 'todo_write') {
      return ['.autohand/agents/tasks/todos.json'];
    }
    return [];
  }

  /**
   * In a --zit session, claim every file a tool is about to write. A refused
   * or failed claim blocks the tool before it touches the file.
   */
  private claimZitWritePaths(action: AgentAction): string | undefined {
    const zitClaims = this.runtime.zitClaims;
    if (!zitClaims) {
      return undefined;
    }
    const paths = this.writePathsForZitClaim(action)
      .map((candidate) => this.toWorkspaceRelative(candidate))
      .filter((candidate): candidate is string => Boolean(candidate));
    if (paths.length === 0) {
      return undefined;
    }
    const result = zitClaims.claim(paths.map(zitFileResource));
    return result.ok ? undefined : result.message;
  }

  private writePathsForZitClaim(action: AgentAction): string[] {
    // Directories and Autohand's own task list are not source files to claim.
    // Text edits are claimed by the file write guard, which sees the content
    // and so claims only the sections or symbols that change.
    if (action.type === 'create_directory' || action.type === 'todo_write' || ZIT_CONTENT_CLAIMED_ACTIONS.has(action.type)) {
      return [];
    }
    if (action.type === 'git_apply_patch') {
      return pathsInUnifiedDiff(this.pickText(action.patch, action.diff) ?? '');
    }
    return this.writePathsForPeerGuard(action);
  }

  private async executeLegacy(
    action: AgentAction,
    context?: ToolExecutionContext,
    capture?: ToolOutcomeCapture,
  ): Promise<string | undefined> {
    if (this.runtime.options.daemon === false && (
      ((action.type === 'run_command' || action.type === 'shell') && action.background === true)
      || action.type === 'add_teammate' || action.type === 'compose_team'
    )) return this.recordToolFailure(capture, 'authorization', NO_DAEMON_MESSAGE, NO_DAEMON_MESSAGE);
    const command = this.commandForPeerGuard(action);
    const executionState: ActionExecutionState = { started: false };
    try {
      const coordinator = context?.resourceCoordinator ?? this.deps.resourceCoordinator?.();
      if (PEER_TOOL_NAMES.has(action.type)) return await executePeerTool(action, context?.peerMessaging ?? this.deps.peerMessaging?.(), coordinator, context);
      if (coordinator) return await withCommandCoordination({ coordinator, signal: context?.signal, waitTimeoutMs: this.deps.resourceWaitTimeoutMs,
        onWaiting: this.deps.onResourceWaiting }, () => this.executeAction(action, context, capture, executionState));
      return await this.executeAction(action, context, capture, executionState);
    } finally {
      if (executionState.started && command && isGitMutationCommand(command)) {
        await this.peerAwareness?.adoptRepoBaseline().catch(() => {});
      }
    }
  }

  private async executeAction(
    action: AgentAction,
    context?: ToolExecutionContext,
    capture?: ToolOutcomeCapture,
    executionState?: ActionExecutionState,
  ): Promise<string | undefined> {
    if (!action || typeof action.type !== 'string' || action.type.length === 0) {
      throw new Error('Unsupported action type');
    }
    if ((action.type === 'rename_path' || action.type === 'copy_path')
      && (typeof action.from !== 'string' || typeof action.to !== 'string')) {
      throw new Error(`${action.type} requires "from" and "to" arguments.`);
    }
    if (GOAL_TOOL_TYPES.has(action.type) && !isGoalFeatureEnabled(this.runtime.config)) {
      return this.recordToolFailure(
        capture,
        'validation',
        GOAL_FEATURE_DISABLED_MESSAGE,
        GOAL_FEATURE_DISABLED_MESSAGE,
      );
    }

    if (this.runtime.options.dryRun && !['find_grep', 'fff_find', 'find', 'search', 'search_with_context', 'semantic_search', 'glob', 'plan', 'inspect_work_map'].includes(action.type)) {
      return this.recordToolFailure(
        capture,
        'authorization',
        'Dry-run mode skipped the mutation.',
        'Dry-run mode: skipped mutation',
      );
    }

    if (!context?.approvalHandled) {
      const authorization = await this.authorizeDirectAction(action);
      if (!authorization.allowed) {
        const output = authorization.output ?? `Blocked: Authorization failed for ${action.type}.`;
        return this.recordToolFailure(capture, 'authorization', output, output);
      }
      if (authorization.approvalHandled) {
        context = { ...context, approvalHandled: true };
      }
    }

    const peerPreflightFailure = await this.preflightPeerAction(action);
    if (peerPreflightFailure) {
      return this.recordToolFailure(
        capture,
        'authorization',
        peerPreflightFailure,
        peerPreflightFailure,
      );
    }

    const zitClaimFailure = this.claimZitWritePaths(action);
    if (zitClaimFailure) {
      return this.recordToolFailure(capture, 'authorization', zitClaimFailure, zitClaimFailure);
    }

    if (executionState) {
      executionState.started = true;
    }

    if (this.runtime.autoCommitPaths && action.type.startsWith('git_')
      && !['git_add', 'git_commit', 'git_status', 'git_diff', 'git_diff_range', 'git_log', 'git_list_untracked', 'git_show', 'git_blame'].includes(action.type)) {
      return this.recordToolFailure(capture, 'authorization', 'Automatic commit allows only scoped staging, committing and Git reads', 'Automatic commit allows only scoped staging, committing and Git reads');
    }

    switch (action.type) {
      case 'smart_context_cropper': {
        if (!context?.handleSmartContextCrop) {
          return this.recordToolFailure(capture, 'operational', 'Context cropping is unavailable for this worker.');
        }
        const { type, ...args } = action;
        return context.handleSmartContextCrop({ tool: type, id: context.toolCallId, args });
      }
      case 'inspect_work_map': {
        const map = await buildLocalWorkMap(this.runtime.config, {
          since: action.since ?? '30d',
          workspace: this.runtime.workspaceRoot,
          harnesses: parseWorkMapHarnesses(action.agents),
        }, context?.signal);
        return JSON.stringify(map, null, 2);
      }
      case 'plan': {
        const notes = action.notes ?? '';
        if (!notes) {
          return this.recordToolFailure(
            capture,
            'validation',
            'No plan notes provided',
            'No plan notes provided',
          );
        }

        const storage = new PlanFileStorage();

        // Clean up plans older than 30 days
        const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
        const now = Date.now();
        const existingPlanIds = await storage.listPlans();
        let cleanedCount = 0;

        for (const planId of existingPlanIds) {
          const existingPlan = await storage.loadPlan(planId);
          if (existingPlan && (now - existingPlan.createdAt) > THIRTY_DAYS_MS) {
            await storage.deletePlan(planId);
            cleanedCount++;
          }
        }

        if (cleanedCount > 0) {
          console.log(chalk.gray(`\n🧹 Cleaned up ${cleanedCount} plan(s) older than 30 days`));
        }

        // In plan mode, offer to pick up a plan from an earlier session that was
        // started and left unfinished. A plan nobody began is not work to resume,
        // and a plan written in this session is the draft being refined right now.
        if (getPlanModeManager().isEnabled() && this.onAskFollowup) {
          const unfinished: Plan[] = [];
          for (const planId of await storage.listPlans()) {
            const existingPlan = this.plansCreatedThisSession.has(planId) ? null : await storage.loadPlan(planId);
            const started = existingPlan?.steps.some(s => s.status === 'completed' || s.status === 'in_progress');
            const remaining = existingPlan?.steps.some(s => s.status === 'pending' || s.status === 'in_progress');
            if (existingPlan && started && remaining) {
              unfinished.push(existingPlan);
            }
          }

          if (unfinished.length > 0) {
            const answer = await this.onAskFollowup(
              'Would you like to resume an incomplete plan or create a new one?',
              ['Create new plan', ...unfinished.slice(0, 3).map(plan => `Resume: ${plan.id}`)],
            );
            const requestedId = answer.replace(/<\/?answer>/g, '').trim().match(/^resume[:\s]+(\S+)/i)?.[1];
            const planToResume = unfinished.find(plan => plan.id === requestedId);

            if (planToResume) {
              const filePath = path.join(storage.getPlansDirectory(), `${planToResume.id}.md`);
              if (this.onPlanCreated) {
                return this.onPlanCreated(planToResume, filePath);
              }
              return `Resumed plan ${planToResume.id}\n\nSteps:\n${planToResume.steps.map(s => {
                const status = s.status === 'completed' ? '✓' : s.status === 'in_progress' ? '>' : '○';
                return `${status} ${s.number}. ${s.description}`;
              }).join('\n')}`;
            }
          }
        }

        const steps = parsePlanNotes(notes);
        if (steps.length === 0) {
          const error = 'The plan has no steps. Write the plan as a numbered list, one concrete action per line.';
          return this.recordToolFailure(capture, 'validation', error, error);
        }

        const plan: Plan = {
          id: `plan-${randomUUID().split('-')[0]}`,
          steps,
          rawText: notes,
          createdAt: Date.now()
        };

        // Save plan to file
        const filePath = await storage.savePlan(plan);
        this.plansCreatedThisSession.add(plan.id);

        // The callback presents the plan and drives the acceptance flow
        if (this.onPlanCreated) {
          return this.onPlanCreated(plan, filePath);
        }

        console.log(chalk.cyan(`\n📋 Plan created with ${steps.length} step(s)`));
        console.log(chalk.gray(`   Saved to: ${filePath}\n`));

        // Fallback: just return the file path and steps summary
        return `Plan saved to ${filePath}\n\nSteps:\n${steps.map(s => `${s.number}. ${s.description}`).join('\n')}`;
      }
      case 'read_file': {
        if (!action.path) {
          throw new Error('read_file requires a "path" argument.');
        }

        const offset = typeof action.offset === 'number' ? action.offset : 0;
        const limit = typeof action.limit === 'number' ? action.limit : 0;
        const effectiveLimit = Math.min(limit > 0 ? limit : READ_FILE_MAX_LINES, READ_FILE_MAX_LINES);
        // A read whose result goes to a script, not into the model's context, is
        // neither deduplicated nor counted as something the model has seen.
        const statefulReadMode = context?.modelVisible === false
          ? 'off'
          : resolveStatefulReadMode(this.runtime.config);
        const viewKey = this.readViewKey(action.path, offset, effectiveLimit);

        if (typeof this.files.readFileWindow === 'function') {
          const inspection = typeof this.files.inspectReadFile === 'function'
            ? await this.files.inspectReadFile(action.path)
            : undefined;
          if (inspection && (statefulReadMode === 'dedup' || statefulReadMode === 'enforce')) {
            const duplicate = await this.readSessionLedger.consumeDuplicate({
              path: inspection.resolvedPath,
              revision: inspection.revision,
              viewKey,
              offset,
            });
            if (duplicate) {
              await this.recordPeerRead(inspection.openedPath);
              this.recordExploration('read', inspection.openedPath);
              return `Note: ${inspection.openedPath} is unchanged since the previous read (offset=${offset}, limit=${effectiveLimit}). Repeat the same read_file call to resend the full content.`;
            }
          }
          const window = await this.files.readFileWindow(action.path, {
            offset,
            lineLimit: effectiveLimit,
            maxBytes: READ_FILE_MAX_BYTES,
            maxLineCharacters: READ_FILE_MAX_LINE_CHARACTERS,
            captureDigest: statefulReadMode !== 'off',
          }, inspection);
          const openedPath = window.openedPath;
          await this.recordPeerRead(openedPath);
          this.recordExploration('read', openedPath);

          if (window.format.kind === 'binary') {
            const note = window.format.mimeType === 'application/pdf'
              ? `Note: ${openedPath} is a binary application/pdf file. Use pdftotext "${openedPath}" - to extract its text.`
              : `Note: ${openedPath} is a binary ${window.format.mimeType} file. read_file did not decode it as text.`;
            return this.withReadPathRepairNote(note, window, action.path);
          }
          if (window.reachedEof && offset > 0 && offset >= window.linesScanned && window.lines.length === 0) {
            await this.recordModelVisibleRead(
              window,
              offset,
              [],
              statefulReadMode,
              viewKey,
            );
            return this.withReadPathRepairNote(
              `Note: offset ${offset} is beyond the end of ${openedPath} (${window.linesScanned} lines scanned). Retry with a smaller offset.`,
              window,
              action.path,
            );
          }
          if (window.reachedEof && window.linesScanned === 0 && window.lines.length === 0) {
            await this.recordModelVisibleRead(
              window,
              offset,
              [],
              statefulReadMode,
              viewKey,
            );
            return this.withReadPathRepairNote(`Note: ${openedPath} is empty.`, window, action.path);
          }

          const rendered = this.formatStreamedReadWindow(
            window,
            openedPath,
            effectiveLimit,
            action.path,
          );
          const fileSizeKB = (window.sizeBytes / 1024).toFixed(2);
          console.log(chalk.cyan(`\n📄 ${openedPath}`));
          console.log(chalk.gray(`   ${window.lines.length} lines returned (${fileSizeKB} KB total)`));
          if (rendered.hasMore) {
            console.log(chalk.yellow('   More content remains'));
          }
          await this.recordModelVisibleRead(
            window,
            offset,
            rendered.completeVisibleLines,
            statefulReadMode,
            viewKey,
          );
          return rendered.output;
        }

        const fullContents = this.normalizeReadFileContents(await this.files.readFile(action.path));
        await this.recordPeerRead(action.path);
        this.recordExploration('read', action.path);

        const allLines = this.splitReadFileLines(fullContents);
        const totalLines = allLines.length;
        const fileSize = Buffer.byteLength(fullContents, 'utf8');
        const fileSizeKB = (fileSize / 1024).toFixed(2);

        if (totalLines === 0) {
          return `Note: ${action.path} is empty.`;
        }

        if (offset >= totalLines) {
          return `Note: offset ${offset} is beyond the end of ${action.path} (${totalLines} lines scanned). Retry with a smaller offset.`;
        }

        const endLineExclusive = Math.min(offset + effectiveLimit, totalLines);
        const lines = allLines.slice(offset, endLineExclusive).map((content, index) => {
          const codePoints = Array.from(content);
          return {
            lineNumber: offset + index + 1,
            content: codePoints.slice(0, READ_FILE_MAX_LINE_CHARACTERS).join(''),
            clamped: codePoints.length > READ_FILE_MAX_LINE_CHARACTERS,
          };
        });
        const compatibilityWindow: ReadFileWindowResult = {
          lines,
          ...(endLineExclusive < totalLines
            ? { continuation: { kind: 'lines' as const, offset: endLineExclusive } }
            : {}),
          reachedEof: endLineExclusive >= totalLines,
          linesScanned: totalLines,
          resolvedPath: action.path,
          openedPath: action.path,
          repairedPath: false,
          sizeBytes: fileSize,
          revision: {
            sizeBytes: fileSize,
            mtimeMs: 0,
            ctimeMs: 0,
          },
          revisionStable: false,
          format: { kind: 'text' },
        };
        const rendered = this.formatStreamedReadWindow(
          compatibilityWindow,
          action.path,
          effectiveLimit,
          action.path,
        );

        console.log(chalk.cyan(`\n📄 ${action.path}`));
        console.log(chalk.gray(`   Lines ${offset + 1}-${endLineExclusive} of ${totalLines} (${fileSizeKB} KB total)`));
        if (rendered.hasMore) {
          console.log(chalk.yellow('   More content remains'));
        }

        return rendered.output;
      }
      case 'write_file': {
        if (!action.path) {
          // Log what we received for debugging
          const receivedKeys = Object.keys(action).filter(k => k !== 'type').join(', ') || 'none';
          throw new Error(`write_file requires a "path" argument. Received arguments: [${receivedKeys}]`);
        }
        if (typeof action.contents !== 'string') {
          return 'Error: write_file requires "contents" argument.';
        }
        const filePath = this.resolveWorkspacePath(action.path);
        const fs = await import('fs-extra');
        const exists = this.files.root && await fs.pathExists(filePath);
        const oldContent = exists ? await this.files.readFile(action.path) : '';
        const newContent = action.contents;

        let resultOutput: string | null = null;

        if (!exists) {
          if (context?.approvalHandled) {
            console.log(chalk.cyan(`\n✨ Creating: ${action.path}`));
          } else {
            // Legacy direct callers retain the richer new-file preview flow.
            const permContext: PermissionContext = {
              tool: 'write_file',
              path: action.path
            };
            const decision = this.permissionManager.checkPermission(permContext);

            if (getPermissionPolicyDisposition(decision) === 'deny') {
              const output = `Blocked: Cannot create ${action.path} (${decision.reason})`;
              return this.recordToolFailure(capture, 'authorization', output, output);
            }

            if (decision.allowed) {
              console.log(chalk.cyan(`\n✨ Creating: ${action.path}`));
            } else {
              const hookResult = await this.checkPermissionHook({
                tool: 'write_file',
                path: action.path,
                args: { content: newContent }
              });

              if (hookResult.blocked) {
                const output = `Blocked: ${hookResult.reason}`;
                return this.recordToolFailure(capture, 'authorization', output, output);
              }

              if (hookResult.allowed !== undefined) {
                if (hookResult.allowed) {
                  console.log(chalk.cyan(`\n✨ Creating: ${action.path}`));
                  await this.permissionManager.recordDecision(permContext, true);
                } else {
                  await this.permissionManager.recordDecision(permContext, false);
                  const output = `Denied: ${hookResult.reason}`;
                  return this.recordToolFailure(capture, 'authorization', output, output);
                }
              } else {
                console.log(chalk.cyan(`\n✨ Creating new file: ${action.path}`));
                const preview = newContent.length > 500
                  ? newContent.substring(0, 500) + '\n... (truncated)'
                  : newContent;
                console.log(chalk.gray(preview));

                const confirmed = await this.confirmDangerousAction(
                  `Create new file ${action.path}?`,
                  { tool: 'write_file', path: action.path }
                );
                await this.permissionManager.recordDecision(permContext, confirmed);

                if (!confirmed) {
                  const output = `Skipped creating ${action.path}`;
                  return this.recordToolFailure(capture, 'authorization', output, output);
                }
              }
            }
          }
          resultOutput = this.formatDiffPreview('', newContent, action.path);
        } else if (oldContent === newContent) {
          // EXISTING FILE with identical content - skip write entirely
          return `No changes needed for ${action.path} (content identical)`;
        } else {
          const readSafetyFailure = await this.readBeforeMutationFailure(action.path);
          if (readSafetyFailure) {
            return this.recordToolFailure(
              capture,
              'authorization',
              readSafetyFailure,
              readSafetyFailure,
            );
          }
          // EXISTING FILE - show diff
          console.log(chalk.cyan(`\n📝 ${action.path}:`));
          this.showDiff(oldContent, newContent, action.path);
          resultOutput = this.formatDiffPreview(oldContent, newContent, action.path);
        }

        const receipt = await this.files.writeFile(action.path, newContent);
        await this.recordSuccessfulMutation(action.path, receipt);
        this.notifyFileModified(action.path, exists ? 'modify' : 'create', context?.toolCallId);
        return resultOutput ?? (exists ? `Updated ${action.path}` : `Created ${action.path}`);
      }
      case 'append_file': {
        if (!action.path) {
          throw new Error('append_file requires a "path" argument.');
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }
        const addition = this.pickText(action.contents, action.content) ?? '';
        const oldContent = await this.files.readFile(action.path).catch(() => '');
        const newContent = oldContent + addition;

        console.log(chalk.cyan(`\n📝 ${action.path}:`));
        this.showDiff(oldContent, newContent, action.path);

        const receipt = await this.files.appendFile(action.path, addition);
        await this.recordSuccessfulMutation(action.path, receipt);
        this.notifyFileModified(action.path, 'modify', context?.toolCallId);
        return this.formatDiffPreview(oldContent, newContent, action.path);
      }
      case 'apply_patch': {
        if (!action.path) {
          return 'Error: apply_patch requires a "path" argument.';
        }
        const oldContent = await this.files.readFile(action.path).catch(() => '');
        const patch = this.pickText(action.patch, action.diff);
        if (!patch) {
          return 'Error: apply_patch requires a "patch" argument.';
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }

        console.log(chalk.cyan(`\n🔧 ${action.path}:`));
        console.log(chalk.gray('Applying patch...'));

        const receipt = await this.files.applyPatch(action.path, patch);
        await this.recordSuccessfulMutation(action.path, receipt);

        const newContent = await this.files.readFile(action.path);
        this.showDiff(oldContent, newContent, action.path);
        this.notifyFileModified(action.path, 'modify', context?.toolCallId);

        return this.formatDiffPreview(oldContent, newContent, action.path);
      }
      case 'notebook_edit': {
        if (!action.path) {
          throw new Error('notebook_edit requires a "path" argument.');
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }

        const current = await this.files.readFile(action.path);
        const { updated, summary } = applyNotebookEdit(current, action);
        const receipt = await this.files.writeFile(action.path, updated);
        await this.recordSuccessfulMutation(action.path, receipt, current);
        this.notifyFileModified(action.path, 'modify', context?.toolCallId);
        return summary;
      }
      case 'tools_registry': {
        const tools = await this.toolsRegistry.listTools(this.getRegisteredTools());
        return JSON.stringify(tools, null, 2);
      }
      case 'get_goal': {
        const manager = this.createGoalManager();
        return JSON.stringify(await manager.getSessionSnapshot(), null, 2);
      }
      case 'list_goal_templates': {
        const manager = this.createGoalManager();
        return JSON.stringify(await manager.listTemplates(), null, 2);
      }
      case 'create_goal': {
        const manager = this.createGoalManager(context?.signal);
        const created = await manager.createOrQueueGoal({
          objective: action.objective,
          source: 'tool',
          acceptanceCriteria: action.acceptance_criteria,
          tokenBudget: action.token_budget,
          timeBudgetSeconds: action.time_budget_seconds,
          minTokensBeforeWrapUp: action.min_tokens_before_wrap_up,
          minTimeSecondsBeforeWrapUp: action.min_time_seconds_before_wrap_up,
        });
        if (!created.queued?.length) {
          await this.activateGoal(created);
          await this.emitGoalWrittenCompleted(created, 'tool');
        }
        return formatGoalToolResult(created);
      }
      case 'create_goal_from_template': {
        const manager = this.createGoalManager(context?.signal);
        const resolution = await import('../goals/templates.js').then((mod) => mod.resolveGoalTemplateByName(
          this.runtime.workspaceRoot,
          action.template,
          action.flags ?? {},
          action.args ?? '',
        ));
        if (!resolution.ok) {
          const error = 'notTemplate' in resolution
            ? `Unknown goal template '${action.template}'.`
            : resolution.error;
          return this.recordToolFailure(capture, 'validation', error, `Error: ${error}`);
        }
        const created = await manager.createOrQueueGoal({
          objective: resolution.template.objective,
          source: 'tool',
          acceptanceCriteria: action.acceptance_criteria,
          tokenBudget: action.token_budget,
          timeBudgetSeconds: action.time_budget_seconds,
          minTokensBeforeWrapUp: action.min_tokens_before_wrap_up,
          minTimeSecondsBeforeWrapUp: action.min_time_seconds_before_wrap_up,
        });
        if (!created.queued?.length) {
          await this.activateGoal(created);
          await this.emitGoalWrittenCompleted(created, 'tool-template');
        }
        return formatGoalToolResult(created);
      }
      case 'update_goal': {
        const manager = this.createGoalManager(context?.signal);
        const input = {
          objective: action.objective,
          status: parseGoalStatus(action.status),
          completionEvidence: action.completion_evidence,
          stopReason: action.stop_reason,
          resumeWhen: action.resume_when,
          checkpoint: action.checkpoint,
          tokenBudget: action.token_budget,
          timeBudgetSeconds: action.time_budget_seconds,
          minTokensBeforeWrapUp: action.min_tokens_before_wrap_up,
          minTimeSecondsBeforeWrapUp: action.min_time_seconds_before_wrap_up,
        };
        if (input.status === 'complete' && context?.deferGoalCompletion) {
          const prepared = await manager.prepareGoalCompletion(input);
          if (!prepared.ok || !prepared.goal) return formatGoalToolResult(prepared);
          const { goalId: expectedGoalId, status: expectedStatus } = prepared.goal;
          return formatGoalToolResult(context.deferGoalCompletion(prepared, async () => {
            context.signal?.throwIfAborted();
            const completed = await manager.updateGoal({ ...input, expectedGoalId, expectedStatus });
            if (completed.started) await this.activateGoal(completed);
            return completed;
          }));
        }
        const current = input.status === 'active' ? (await manager.getSessionSnapshot()).goal : undefined;
        const rollback = current?.checkpoint?.continuity ? this.deps.onPrepareGoalActivation?.() : undefined;
        try {
          const updated = await manager.updateGoal({ ...input, ...(current ? { expectedGoalId: current.goalId } : {}) });
          if (!updated.ok) rollback?.();
          if (action.status === 'active' || updated.started) await this.activateGoal(updated);
          return formatGoalToolResult(updated);
        } catch (error) { rollback?.(); throw error; }
      }
      case 'clear_goal': {
        const manager = this.createGoalManager(context?.signal);
        return formatGoalToolResult(await manager.clearGoal());
      }
      case 'enqueue_goal': {
        const manager = this.createGoalManager(context?.signal);
        return formatGoalToolResult(await manager.enqueueGoal({
          objective: action.objective,
          source: 'tool',
          acceptanceCriteria: action.acceptance_criteria,
          tokenBudget: action.token_budget,
          timeBudgetSeconds: action.time_budget_seconds,
          minTokensBeforeWrapUp: action.min_tokens_before_wrap_up,
          minTimeSecondsBeforeWrapUp: action.min_time_seconds_before_wrap_up,
        }));
      }
      case 'list_goal_queue': {
        const manager = this.createGoalManager();
        return JSON.stringify(await manager.getSessionSnapshot(), null, 2);
      }
      case 'start_queued_goal': {
        const manager = this.createGoalManager(context?.signal);
        const started = await manager.startQueuedGoal();
        await this.activateGoal(started);
        return formatGoalToolResult(started);
      }
      case 'dequeue_goal': {
        const manager = this.createGoalManager(context?.signal);
        return formatGoalToolResult(await manager.dequeueGoal({
          rationale: action.rationale,
          authority: action.authority,
        }));
      }
      case 'remove_queued_goal': {
        const manager = this.createGoalManager(context?.signal);
        const queueId = action.queueId ?? action.queue_id;
        if (!queueId) return 'Error: remove_queued_goal requires queueId.';
        return formatGoalToolResult(await manager.removeQueuedGoal(queueId));
      }
      case 'tool_search': {
        const query = action.query?.trim();
        if (!query) {
          throw new Error('tool_search requires a non-empty "query" argument.');
        }
        const limit = Number.isFinite(action.limit) ? Math.max(1, Math.min(20, Math.floor(action.limit!))) : 10;
        const registered = this.getRegisteredTools();
        const definitions = new Map(registered.map((tool) => [tool.name as string, tool]));
        const tools = await this.toolsRegistry.listTools(registered);
        const scored = searchToolDefinitions(tools, query, limit)
          .map((tool) => ({
            name: tool.name,
            description: tool.description,
            source: tool.source,
            parameters: definitions.get(tool.name)?.parameters
              ?? this.toolsRegistry.getMetaTool(tool.name)?.parameters
              ?? { type: 'object', properties: {} },
          }));

        return JSON.stringify(scored, null, 2);
      }
      case 'find':
        return this.executeFind(action);

      case 'glob':
        return this.executeGlob(action);
      case 'find_grep':
        return this.executeFFFGrep(action);
      case 'fff_find':
        return this.executeFFFFind(action);
      case 'create_directory': {
        if (!action.path) {
          return 'Error: create_directory requires a "path" argument.';
        }
        await this.files.createDirectory(action.path);
        return `Created directory ${action.path}`;
      }
      case 'delete_path': {
        if (!action.path) {
          throw new Error('delete_path requires a "path" argument.');
        }
        if (!context?.approvalHandled) {
          const confirmed = await this.confirmDangerousAction(
            `Delete ${action.path}?`,
            { tool: 'delete_path', path: action.path }
          );
          if (!confirmed) {
            return `Skipped deleting ${action.path}`;
          }
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }
        const oldDeleteContent = await this.files.readFile(action.path).catch(() => null);
        await this.files.deletePath(action.path);
        if (oldDeleteContent !== null) {
          console.log(chalk.cyan(`\n🗑️ ${action.path}:`));
          this.showDiff(oldDeleteContent, '', action.path);
          this.notifyFileModified(action.path, 'delete', context?.toolCallId);
          return this.formatDiffPreview(oldDeleteContent, '', action.path);
        }
        this.notifyFileModified(action.path, 'delete', context?.toolCallId);
        return `Deleted directory ${action.path}`;
      }
      case 'rename_path': {
        if (!action.from || !action.to) {
          throw new Error('rename_path requires "from" and "to" arguments.');
        }
        const sourceReadSafetyFailure = await this.enforceReadBeforeMutation(action.from, capture);
        if (sourceReadSafetyFailure) {
          return sourceReadSafetyFailure;
        }
        const destinationReadSafetyFailure = await this.enforceReadBeforeMutation(action.to, capture);
        if (destinationReadSafetyFailure) {
          return destinationReadSafetyFailure;
        }
        await this.files.renamePath(action.from, action.to);
        this.notifyFileModified(action.to, 'create', context?.toolCallId);
        return `Renamed ${action.from} -> ${action.to}`;
      }
      case 'copy_path': {
        if (!action.from || !action.to) {
          throw new Error('copy_path requires "from" and "to" arguments.');
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.to, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }
        await this.files.copyPath(action.from, action.to);
        this.notifyFileModified(action.to, 'create', context?.toolCallId);
        return `Copied ${action.from} -> ${action.to}`;
      }
      case 'search_replace': {
        if (!action.path) {
          return 'Error: search_replace requires a "path" argument.';
        }
        if (!action.blocks) {
          return 'Error: search_replace requires a "blocks" argument.';
        }
        const content = await this.files.readFile(action.path);
        const result = this.applySearchReplaceBlocks(content, action.blocks);
        if (content !== result) {
          const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
          if (readSafetyFailure) {
            return readSafetyFailure;
          }
          console.log(chalk.cyan(`\n🔄 ${action.path}:`));
          this.showDiff(content, result, action.path);
          const receipt = await this.files.writeFile(action.path, result);
          await this.recordSuccessfulMutation(action.path, receipt, content);
          this.notifyFileModified(action.path, 'modify', context?.toolCallId);
          return this.formatDiffPreview(content, result, action.path);
        }
        return `No changes needed for ${action.path} (content identical)`;
      }
      case 'format_file': {
        if (!action.path) {
          throw new Error('format_file requires a "path" argument.');
        }
        const readSafetyFailure = await this.enforceReadBeforeMutation(action.path, capture);
        if (readSafetyFailure) {
          return readSafetyFailure;
        }
        const oldFormatContent = await this.files.readFile(action.path).catch(() => '');
        const receipt = await this.files.formatFile(action.path, (contents, file) => applyFormatter(action.formatter, contents, file));
        await this.recordSuccessfulMutation(action.path, receipt);
        const newFormatContent = await this.files.readFile(action.path).catch(() => '');
        if (oldFormatContent !== newFormatContent) {
          console.log(chalk.cyan(`\n🎨 ${action.path}:`));
          this.showDiff(oldFormatContent, newFormatContent, action.path);
          this.notifyFileModified(action.path, 'modify', context?.toolCallId);
          return this.formatDiffPreview(oldFormatContent, newFormatContent, action.path);
        }
        return `No changes needed (already formatted): ${action.path}`;
      }
      case 'run_command': {
        if (this.runtime.autoCommitPaths && /\bgit\b/i.test(action.command ?? '')) return 'Use the scoped Git tools during automatic commit; shell Git commands are disabled.';
        if (!action.command || typeof action.command !== 'string') {
          return 'Error: run_command requires a "command" argument (string)';
        }

        const shouldStreamOutput = Boolean(
          this.onToolOutput &&
          context?.toolCallId &&
          !action.background &&
          process.env.AUTOHAND_STREAM_TOOL_OUTPUT === '1'
        );
        const emitOutput = (stream: 'stdout' | 'stderr', data: string): void => {
          if (!shouldStreamOutput) {
            return;
          }
          this.onToolOutput?.({
            tool: action.type,
            toolCallId: context?.toolCallId,
            stream,
            data
          });
        };

        this.files.markShellCommand?.();
        const cwd = path.resolve(this.runtime.workspaceRoot, action.directory ?? '.');
        const cmdStr = formatShellCommand(action.command, action.args, cwd);

        // For interactive commands, pause Ink renderer and use inherited stdio
        if (action.interactive) {
          // Pause the Ink renderer to give terminal control back to the command
          const onModalPause = this.onModalPause;
          if (onModalPause) {
            return await onModalPause(async () => {
              let result: Awaited<ReturnType<typeof runCommand>>;
              try {
                result = await runCommand(
                  cmdStr,
                  [],
                  this.runtime.workspaceRoot,
                  {
                    directory: action.directory,
                    shell: true,
                    interactive: true,
                    signal: context?.signal,
                  }
                );
              } catch (err) {
                this.rethrowAbortFailure(err, context?.signal);
                const error = err as NodeJS.ErrnoException;
                if (
                  error.code === 'ENOENT' ||
                  error.message.includes('Command not found')
                ) {
                  const output = `Error: Command not found: "${action.command}". Make sure it is installed and available on your PATH.`;
                  return this.recordToolFailure(capture, 'command', output, output, null);
                }
                const output = `Error running "${cmdStr}": ${error.message}`;
                return this.recordToolFailure(capture, 'command', output, output, null);
              }

              const header = action.description
                ? `$ ${action.description}\n> ${cmdStr}`
                : `$ ${cmdStr}`;
              const dirInfo = action.directory ? `[dir: ${action.directory}]` : '';
              const parts = [dirInfo ? `${header} ${dirInfo}` : header];
              if (result.code !== 0) {
                parts.push(`(exit code: ${result.code})`);
              }
              const output = parts.join('\n');
              if (result.code !== 0) {
                return this.recordToolFailure(
                  capture,
                  'command',
                  `Command exited with code ${result.code ?? 'unknown'}.`,
                  output,
                  result.code,
                );
              }
              return output;
            });
          }
        }

        let result: Awaited<ReturnType<typeof runCommand>>;
        const liveCommandId = this.shouldDisplayToolOutput()
          && (!action.background || Boolean(this.onLiveCommandFinish && this.onLiveCommandRemove))
          ? this.onLiveCommandStart?.(cmdStr)
          : undefined;
        const hasLiveDisplay = Boolean(liveCommandId);
        const backgroundTracker = action.background
          ? this.createBackgroundCommandTracker(liveCommandId)
          : undefined;
        let backgroundRegistryId: number | undefined;

        const emitLiveOutput = (stream: 'stdout' | 'stderr', data: string): void => {
          if (!hasLiveDisplay || !liveCommandId) {
            return;
          }
          this.onLiveCommandOutput?.(liveCommandId, stream, data);
        };

        try {
          result = await runCommand(
            cmdStr,
            [],
            this.runtime.workspaceRoot,
            {
              directory: action.directory,
              background: action.background,
              shell: true,
              signal: context?.signal,
              onStdout: (chunk) => {
                capture?.commandOutput?.append(chunk);
                emitOutput('stdout', chunk);
                emitLiveOutput('stdout', chunk);
              },
              onStderr: (chunk) => {
                capture?.commandOutput?.append(chunk);
                emitOutput('stderr', chunk);
                emitLiveOutput('stderr', chunk);
              },
              ...(action.background ? {
                onBackgroundExit: (completion: BackgroundProcessCompletion) => {
                  if (backgroundRegistryId !== undefined) {
                    this.backgroundProcessRegistry?.remove(backgroundRegistryId);
                  }
                  backgroundTracker?.onExit(completion);
                },
              } : {}),
            }
          );
        } catch (err) {
          if (liveCommandId) {
            this.onLiveCommandRemove?.(liveCommandId);
          }
          this.rethrowAbortFailure(err, context?.signal);
          const error = err as NodeJS.ErrnoException;
          if (
            error.code === 'ENOENT' ||
            error.message.includes('Command not found')
          ) {
            const output = `Error: Command not found: "${action.command}". Make sure it is installed and available on your PATH.`;
            return this.recordToolFailure(capture, 'command', output, output, null);
          }
          const output = `Error running "${cmdStr}": ${error.message}`;
          return this.recordToolFailure(capture, 'command', output, output, null);
        }

        const backgroundProcessStarted = action.background === true
          && typeof result.backgroundPid === 'number'
          && Number.isSafeInteger(result.backgroundPid)
          && result.backgroundPid > 0
          && result.code === null;
        if (backgroundProcessStarted) {
          backgroundRegistryId = this.backgroundProcessRegistry?.register(
            result.backgroundPid!,
            cmdStr,
            action.directory,
          );
          backgroundTracker?.markStarted();
        } else if (liveCommandId) {
          this.onLiveCommandRemove?.(liveCommandId);
        }

        // Build output header with description if provided
        const header = action.description
          ? `$ ${action.description}\n> ${cmdStr}`
          : `$ ${cmdStr}`;

        // Add directory info if not workspace root
        const dirInfo = action.directory ? `[dir: ${action.directory}]` : '';

        // Build output parts
        const parts = [
          dirInfo ? `${header} ${dirInfo}` : header,
          result.stdout,
          result.stderr,
        ].filter(Boolean);

        // Add background PID info if running in background
        if (result.backgroundPid) {
          parts.push(`[Background PID: ${result.backgroundPid}]`);
        }

        const output = parts.join('\n');
        if (!backgroundProcessStarted && result.code !== 0) {
          return this.recordToolFailure(
            capture,
            'command',
            result.stderr.trim() || `Command exited with code ${result.code ?? 'unknown'}.`,
            output,
            result.code,
          );
        }
        return output;
      }
      case 'shell': {
        if (!action.command || typeof action.command !== 'string') {
          return 'Error: shell requires a "command" argument (string)';
        }

        const cwd = path.resolve(this.runtime.workspaceRoot, action.directory ?? '.');
        const cmdStr = formatShellCommand(action.command, action.args, cwd);
        if (this.runtime.autoCommitPaths && /\bgit\b/i.test(cmdStr)) return 'Use the scoped Git tools during automatic commit; shell Git commands are disabled.';
        this.files.markShellCommand?.();
        const commandId = this.shouldDisplayToolOutput()
          && (!action.background || Boolean(this.onLiveCommandFinish && this.onLiveCommandRemove))
          ? this.onLiveCommandStart?.(cmdStr)
          : undefined;
        const hasLiveDisplay = Boolean(commandId);

        if (hasLiveDisplay) {
          const liveId = commandId!;
          const backgroundTracker = action.background
            ? this.createBackgroundCommandTracker(liveId)
            : undefined;
          let backgroundRegistryId: number | undefined;
          try {
            const result = await executeStreamingShellCommand(
              cmdStr,
              cwd,
              {
                onStdout: (chunk) => { capture?.commandOutput?.append(chunk); this.onLiveCommandOutput!(liveId, 'stdout', chunk); },
                onStderr: (chunk) => { capture?.commandOutput?.append(chunk); this.onLiveCommandOutput!(liveId, 'stderr', chunk); },
                preferPty: process.stdin.isTTY && process.stdout.isTTY,
                columns: process.stdout.columns,
                rows: process.stdout.rows,
                background: action.background,
                signal: context?.signal,
                ...(action.background ? {
                  onBackgroundExit: (completion: BackgroundProcessCompletion) => {
                    if (backgroundRegistryId !== undefined) {
                      this.backgroundProcessRegistry?.remove(backgroundRegistryId);
                    }
                    backgroundTracker?.onExit(completion);
                  },
                } : {}),
              }
            );
            const backgroundProcessStarted = action.background === true
              && result.success
              && typeof result.backgroundPid === 'number'
              && Number.isSafeInteger(result.backgroundPid)
              && result.backgroundPid > 0;
            if (backgroundProcessStarted) {
              backgroundRegistryId = this.backgroundProcessRegistry?.register(
                result.backgroundPid!,
                cmdStr,
                action.directory,
              );
              backgroundTracker?.markStarted();
            } else {
              this.onLiveCommandRemove!(liveId);
            }
            const header = action.description
              ? `$ ${action.description}\n> ${cmdStr}`
              : `$ ${cmdStr}`;
            const dirInfo = action.directory ? `[dir: ${action.directory}]` : '';
            const parts = [dirInfo ? `${header} ${dirInfo}` : header];
            if (result.output) parts.push(result.output);
            if (result.error) parts.push(result.error);
            if (result.backgroundPid) parts.push(`[Background PID: ${result.backgroundPid}]`);
            const output = parts.join('\n');
            if (!result.success) {
              return this.recordToolFailure(
                capture,
                'command',
                result.error?.trim() || 'Shell command failed.',
                output,
              );
            }
            return output;
          } catch (err) {
            this.onLiveCommandRemove!(liveId);
            this.rethrowAbortFailure(err, context?.signal);
            const errorMessage = this.normalizeToolError(err);
            const output = `Error running "${cmdStr}": ${errorMessage}`;
            return this.recordToolFailure(capture, 'command', output, output, null);
          }
        }

        // Fallback to regular runCommand when no live display is available
        let result: Awaited<ReturnType<typeof runCommand>>;
        let fallbackBackgroundRegistryId: number | undefined;
        try {
          result = await runCommand(
            cmdStr,
            [],
            this.runtime.workspaceRoot,
            {
              directory: action.directory,
              shell: true,
              background: action.background,
              signal: context?.signal,
              onStdout: chunk => capture?.commandOutput?.append(chunk),
              onStderr: chunk => capture?.commandOutput?.append(chunk),
              ...(action.background ? {
                onBackgroundExit: () => {
                  if (fallbackBackgroundRegistryId !== undefined) {
                    this.backgroundProcessRegistry?.remove(fallbackBackgroundRegistryId);
                  }
                },
              } : {}),
            }
          );
        } catch (err) {
          this.rethrowAbortFailure(err, context?.signal);
          const error = err as NodeJS.ErrnoException;
          if (
            error.code === 'ENOENT' ||
            error.message.includes('Command not found')
          ) {
            const output = `Error: Command not found: "${action.command}". Make sure it is installed and available on your PATH.`;
            return this.recordToolFailure(capture, 'command', output, output, null);
          }
          const output = `Error running "${cmdStr}": ${error.message}`;
          return this.recordToolFailure(capture, 'command', output, output, null);
        }

        const header = action.description
          ? `$ ${action.description}\n> ${cmdStr}`
          : `$ ${cmdStr}`;
        const dirInfo = action.directory ? `[dir: ${action.directory}]` : '';
        const parts = [
          dirInfo ? `${header} ${dirInfo}` : header,
          result.stdout,
          result.stderr,
        ].filter(Boolean);
        if (result.backgroundPid) {
          parts.push(`[Background PID: ${result.backgroundPid}]`);
        }
        const output = parts.join('\n');
        const backgroundProcessStarted = action.background === true
          && result.backgroundPid !== undefined
          && result.code === null;
        if (backgroundProcessStarted) {
          fallbackBackgroundRegistryId = this.backgroundProcessRegistry?.register(
            result.backgroundPid!,
            cmdStr,
            action.directory,
          );
        }
        if (!backgroundProcessStarted && result.code !== 0) {
          return this.recordToolFailure(
            capture,
            'command',
            result.stderr.trim() || `Command exited with code ${result.code ?? 'unknown'}.`,
            output,
            result.code,
          );
        }
        return output;
      }
      case 'add_dependency': {
        const fseAdd = (await import('fs-extra')).default;
        const pkgPathAdd = `${this.runtime.workspaceRoot}/package.json`;
        const oldPkgAdd = await fseAdd.readFile(pkgPathAdd, 'utf-8').catch(() => '');
        await addDependency(this.runtime.workspaceRoot, action.name, action.version, { dev: action.dev });
        const newPkgAdd = await fseAdd.readFile(pkgPathAdd, 'utf-8').catch(() => '');
        if (oldPkgAdd !== newPkgAdd) {
          console.log(chalk.cyan(`\n📦 package.json:`));
          this.showDiff(oldPkgAdd, newPkgAdd, 'package.json');
          this.notifyFileModified('package.json', 'modify', context?.toolCallId);
          return this.formatDiffPreview(oldPkgAdd, newPkgAdd, 'package.json');
        }
        return `Added dependency ${action.name}@${action.version}${action.dev ? ' (dev)' : ''}`;
      }
      case 'remove_dependency': {
        const fseRm = (await import('fs-extra')).default;
        const pkgPathRm = `${this.runtime.workspaceRoot}/package.json`;
        const oldPkgRm = await fseRm.readFile(pkgPathRm, 'utf-8').catch(() => '');
        await removeDependency(this.runtime.workspaceRoot, action.name, { dev: action.dev });
        const newPkgRm = await fseRm.readFile(pkgPathRm, 'utf-8').catch(() => '');
        if (oldPkgRm !== newPkgRm) {
          console.log(chalk.cyan(`\n📦 package.json:`));
          this.showDiff(oldPkgRm, newPkgRm, 'package.json');
          this.notifyFileModified('package.json', 'modify', context?.toolCallId);
          return this.formatDiffPreview(oldPkgRm, newPkgRm, 'package.json');
        }
        return `Removed dependency ${action.name}${action.dev ? ' (dev)' : ''}`;
      }
      case 'list_tree': {
        const treeRoot = this.resolveWorkspacePath(action.path ?? '.');
        const lines = await listDirectoryTree(treeRoot, {
          depth: action.depth,
          workspaceRoot: this.runtime.workspaceRoot
        });
        this.recordExploration('list', action.path ?? '.');
        return lines.join('\n');
      }
      case 'file_stats': {
        if (!action.path) {
          throw new Error('file_stats requires a "path" argument.');
        }
        this.resolveWorkspacePath(action.path);
        const stats = await getFileStats(this.runtime.workspaceRoot, action.path);
        return stats ? JSON.stringify(stats, null, 2) : `No stats for ${action.path}`;
      }
      case 'checksum': {
        if (!action.path) {
          throw new Error('checksum requires a "path" argument.');
        }
        this.resolveWorkspacePath(action.path);
        const sum = await checksumFile(this.runtime.workspaceRoot, action.path, action.algorithm);
        return `${action.algorithm ?? 'sha256'} ${action.path}: ${sum}`;
      }
      case 'git_diff': {
        const rawDiff = action.path
          ? (this.resolveWorkspacePath(action.path), diffFile(this.runtime.workspaceRoot, action.path))
          : diffWorkspace(this.runtime.workspaceRoot);
        // Return colorized diff for display
        return this.colorizeGitDiff(rawDiff);
      }
      case 'git_checkout': {
        if (!action.path) {
          throw new Error('git_checkout requires a "path" argument.');
        }
        this.resolveWorkspacePath(action.path);
        const oldCheckoutContent = await this.files.readFile(action.path).catch(() => '');
        await checkoutFile(this.runtime.workspaceRoot, action.path);
        const newCheckoutContent = await this.files.readFile(action.path).catch(() => '');
        if (oldCheckoutContent !== newCheckoutContent) {
          console.log(chalk.cyan(`\n↩️ ${action.path}:`));
          this.showDiff(oldCheckoutContent, newCheckoutContent, action.path);
          this.notifyFileModified(action.path, 'modify', context?.toolCallId);
          return this.formatDiffPreview(oldCheckoutContent, newCheckoutContent, action.path);
        }
        return `Restored ${action.path} from git (no changes).`;
      }
      case 'git_status':
        return gitStatus(this.runtime.workspaceRoot);
      case 'git_list_untracked':
        return gitListUntracked(this.runtime.workspaceRoot) || 'No untracked files.';
      case 'git_diff_range': {
        const rawDiff = gitDiffRange(this.runtime.workspaceRoot, {
          range: action.range,
          staged: action.staged,
          paths: action.paths
        });
        // Return colorized diff for display
        return this.colorizeGitDiff(rawDiff);
      }
      case 'git_apply_patch': {
        const patch = this.pickText(action.patch, action.diff);
        if (!patch) {
          throw new Error('git_apply_patch requires patch or diff content.');
        }
        await applyGitPatch(this.runtime.workspaceRoot, patch);
        return 'Applied git patch.';
      }
      case 'git_worktree_list':
        return gitListWorktrees(this.runtime.workspaceRoot);
      case 'git_worktree_add': {
        const worktreePath = this.resolveWorkspacePath(action.path);
        return gitAddWorktree(this.runtime.workspaceRoot, worktreePath, action.ref);
      }
      case 'git_worktree_remove': {
        const worktreePath = this.resolveWorkspacePath(action.path);
        return gitRemoveWorktree(this.runtime.workspaceRoot, worktreePath, action.force);
      }
      // Advanced Worktree Operations
      case 'git_worktree_status_all': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        const statuses = await manager.statusAll();

        if (statuses.length === 0) {
          return 'No worktrees found.';
        }

        const lines: string[] = [chalk.cyan('📊 Worktree Status Summary:'), ''];
        for (const status of statuses) {
          const branchName = status.worktree.branch || '(detached)';
          const cleanIcon = status.isClean ? chalk.green('✓') : chalk.yellow('!');
          const syncInfo = status.gitStatus.ahead > 0 || status.gitStatus.behind > 0
            ? chalk.gray(` [↑${status.gitStatus.ahead} ↓${status.gitStatus.behind}]`)
            : '';

          lines.push(`${cleanIcon} ${chalk.bold(branchName)}${syncInfo}`);
          lines.push(chalk.gray(`   ${status.worktree.path}`));

          if (!status.isClean) {
            const changes: string[] = [];
            if (status.gitStatus.staged > 0) changes.push(`${status.gitStatus.staged} staged`);
            if (status.gitStatus.modified > 0) changes.push(`${status.gitStatus.modified} modified`);
            if (status.gitStatus.untracked > 0) changes.push(`${status.gitStatus.untracked} untracked`);
            if (status.gitStatus.conflicts > 0) changes.push(chalk.red(`${status.gitStatus.conflicts} conflicts`));
            lines.push(chalk.yellow(`   ${changes.join(', ')}`));
          }

          if (status.lastCommit) {
            lines.push(chalk.gray(`   Last commit: ${status.lastCommit.message.substring(0, 50)}`));
          }
          lines.push('');
        }

        return lines.join('\n');
      }
      case 'git_worktree_cleanup': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        const result = await manager.cleanup({
          dryRun: action.dry_run,
          removeMerged: action.remove_merged,
          removeStale: action.remove_stale
        });

        if (action.dry_run) {
          if (result.wouldRemove.length === 0) {
            return 'No worktrees to clean up.';
          }
          return `Would remove ${result.wouldRemove.length} worktree(s):\n${result.wouldRemove.map(p => `  - ${p}`).join('\n')}`;
        }

        if (result.removed.length === 0) {
          return 'No worktrees were cleaned up.';
        }
        return `Cleaned up ${result.removed.length} worktree(s):\n${result.removed.map(p => `  - ${p}`).join('\n')}`;
      }
      case 'git_worktree_run_parallel': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        console.log(chalk.cyan(`\n🔄 Running "${action.command}" across all worktrees...\n`));

        const results = await manager.runParallel(action.command, {
          timeout: action.timeout,
          maxConcurrent: action.max_concurrent,
          signal: context?.signal,
        });

        const lines: string[] = [];
        let successCount = 0;
        let failCount = 0;

        for (const result of results) {
          const branchName = result.branch || '(detached)';
          const statusIcon = result.success ? chalk.green('✓') : chalk.red('✗');
          const duration = `${(result.duration / 1000).toFixed(1)}s`;

          lines.push(`${statusIcon} ${chalk.bold(branchName)} (${duration})`);

          if (result.success) {
            successCount++;
            if (result.output.trim()) {
              lines.push(chalk.gray(result.output.trim().split('\n').map(l => `   ${l}`).join('\n')));
            }
          } else {
            failCount++;
            lines.push(chalk.red(`   Error: ${result.error}`));
          }
          lines.push('');
        }

        lines.unshift(
          chalk.cyan(`📊 Results: ${successCount} succeeded, ${failCount} failed`),
          ''
        );

        return lines.join('\n');
      }
      case 'git_worktree_sync': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        const result = await manager.syncAll({
          strategy: action.strategy,
          mainBranch: action.main_branch,
          dryRun: action.dry_run
        });

        const lines: string[] = [chalk.cyan('🔄 Worktree Sync Results:'), ''];

        if (result.synced.length > 0) {
          lines.push(chalk.green(`Synced (${result.synced.length}):`));
          for (const path of result.synced) {
            lines.push(`  ✓ ${path}`);
          }
          lines.push('');
        }

        if (result.skipped.length > 0) {
          lines.push(chalk.yellow(`Skipped (${result.skipped.length}):`));
          for (const info of result.skipped) {
            lines.push(`  ⊘ ${info}`);
          }
          lines.push('');
        }

        if (result.failed.length > 0) {
          lines.push(chalk.red(`Failed (${result.failed.length}):`));
          for (const info of result.failed) {
            lines.push(`  ✗ ${info}`);
          }
        }

        return lines.join('\n');
      }
      case 'git_worktree_create_for_pr': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        const result = await manager.createForPR(action.pr_number, action.remote);
        return `Created worktree for PR #${action.pr_number}:\n  Path: ${result.path}\n  Branch: ${result.branch}`;
      }
      case 'git_worktree_create_from_template': {
        const manager = new WorktreeManager(this.runtime.workspaceRoot);
        const templates = manager.getTemplates();
        const template = templates.find(t => t.name === action.template);

        if (!template) {
          const available = templates.map(t => t.name).join(', ');
          throw new Error(`Unknown template "${action.template}". Available: ${available}`);
        }

        console.log(chalk.cyan(`\n📁 Creating worktree from template "${action.template}"...`));
        console.log(chalk.gray(`   Template: ${template.description}`));

        const result = await manager.create({
          branch: action.branch,
          newBranch: true,
          baseBranch: action.base_branch,
          template: action.template,
          runSetup: action.run_setup
        });

        return `Created worktree from template "${action.template}":\n  Path: ${result.path}\n  Branch: ${result.branch}`;
      }
      // Git Stash Operations
      case 'git_stash':
        return gitStash(this.runtime.workspaceRoot, {
          message: action.message,
          includeUntracked: action.include_untracked,
          keepIndex: action.keep_index
        });
      case 'git_stash_list':
        return gitStashList(this.runtime.workspaceRoot);
      case 'git_stash_pop':
        return gitStashPop(this.runtime.workspaceRoot, action.stash_ref);
      case 'git_stash_apply':
        return gitStashApply(this.runtime.workspaceRoot, action.stash_ref);
      case 'git_stash_drop':
        return gitStashDrop(this.runtime.workspaceRoot, action.stash_ref);
      // Git Branch Operations
      case 'git_branch':
        return gitBranch(this.runtime.workspaceRoot, action.branch_name, {
          delete: action.delete,
          force: action.force
        });
      case 'git_switch':
        return gitSwitch(this.runtime.workspaceRoot, action.branch_name, {
          create: action.create
        });
      // Git Cherry-pick Operations
      case 'git_cherry_pick':
        return gitCherryPick(this.runtime.workspaceRoot, action.commits, {
          noCommit: action.no_commit,
          mainline: action.mainline
        });
      case 'git_cherry_pick_abort':
        return gitCherryPickAbort(this.runtime.workspaceRoot);
      case 'git_cherry_pick_continue':
        return gitCherryPickContinue(this.runtime.workspaceRoot);
      // Git Rebase Operations
      case 'git_rebase':
        return gitRebase(this.runtime.workspaceRoot, action.upstream, {
          onto: action.onto,
          autosquash: action.autosquash
        });
      case 'git_rebase_abort':
        return gitRebaseAbort(this.runtime.workspaceRoot);
      case 'git_rebase_continue':
        return gitRebaseContinue(this.runtime.workspaceRoot);
      case 'git_rebase_skip':
        return gitRebaseSkip(this.runtime.workspaceRoot);
      // Git Merge Operations
      case 'git_merge':
        return gitMerge(this.runtime.workspaceRoot, action.branch, {
          noCommit: action.no_commit,
          noFastForward: action.no_ff,
          squash: action.squash,
          message: action.message
        });
      case 'git_merge_abort':
        return gitMergeAbort(this.runtime.workspaceRoot);
      // Git Commit Operations
      case 'git_commit': {
        if (this.runtime.autoCommitPaths) {
          if (action.amend || action.allow_empty) return this.recordToolFailure(capture, 'authorization', 'Automatic commit cannot amend or create an empty commit', 'Automatic commit cannot amend or create an empty commit');
          const scan = await this.scanBeforeCommit();
          if (scan) return this.recordToolFailure(capture, 'authorization', scan, scan);
          const result = await commitSessionChanges(this.runtime.workspaceRoot, action.message ?? 'Update session files', false, this.runtime.sessionGitSnapshot ?? null, this.runtime.autoCommitPaths);
          return result.success ? result.message : this.recordToolFailure(capture, 'command', result.message, result.message);
        }
        // Security scan before commit
        const scanResult = await this.scanBeforeCommit();
        if (scanResult) {
          return this.recordToolFailure(capture, 'authorization', scanResult, scanResult);
        }
        return gitCommit(this.runtime.workspaceRoot, {
          message: action.message,
          amend: action.amend,
          allowEmpty: action.allow_empty
        });
      }
      case 'git_add':
        if (this.runtime.autoCommitPaths) return stageSessionPaths(this.runtime.workspaceRoot, action.paths, this.runtime.sessionGitSnapshot ?? null, this.runtime.autoCommitPaths);
        return gitAdd(this.runtime.workspaceRoot, action.paths);
      case 'git_reset':
        return gitReset(this.runtime.workspaceRoot, action.mode, action.ref);
      case 'auto_commit': {
        // Security scan before commit
        const autoCommitScanResult = await this.scanBeforeCommit();
        if (autoCommitScanResult) {
          return this.recordToolFailure(
            capture,
            'authorization',
            autoCommitScanResult,
            autoCommitScanResult,
          );
        }

        // Get commit info and auto-generate message.
        const info = getAutoCommitInfo(this.runtime.workspaceRoot, this.runtime.sessionGitSnapshot ?? null);
        for (const file of info.filesLeftUncommitted ?? []) console.log(chalk.gray(`${file}: left uncommitted (yours)`));

        if (!info.canCommit) {
          console.log(chalk.yellow(`\n⚠ ${info.error}`));
          const output = info.error || 'Cannot commit';
          return this.recordToolFailure(capture, 'operational', output, output);
        }

        // Use provided message or auto-generated one
        let commitMessage = action.message || info.suggestedMessage;

        // Show changes summary
        console.log(chalk.cyan('\n📝 Changes to commit:'));
        info.filesChanged.slice(0, 10).forEach(file => {
          console.log(chalk.gray(`   ${file}`));
        });
        if (info.filesChanged.length > 10) {
          console.log(chalk.gray(`   ... and ${info.filesChanged.length - 10} more files`));
        }
        console.log();
        console.log(chalk.cyan('Suggested commit message:'));
        console.log(chalk.white(`   ${commitMessage}`));
        console.log();

        // Check for auto-approval: --yes, --yolo, CI, or non-interactive mode
        const normalizedYolo = normalizeYoloInput(this.runtime.options.yolo as string | boolean | undefined);
        const yoloAllowsCommit = normalizedYolo && isToolAllowedByYolo('auto_commit', parseYoloPattern(normalizedYolo));
        
        const autoApproveCommit = Boolean(
          this.runtime.options.unrestricted ||
          this.runtime.options.yes
          || yoloAllowsCommit
          || process.env.CI === '1'
          || process.env.AUTOHAND_NON_INTERACTIVE === '1'
        );

        if (autoApproveCommit) {
          console.log(chalk.gray('Auto-commit approval enabled; committing without prompt.'));
          const result = await commitSessionChanges(this.runtime.workspaceRoot, commitMessage, action.stage_all !== false, this.runtime.sessionGitSnapshot ?? null, this.runtime.autoCommitPaths);
          if (result.success) {
            console.log(chalk.green(`\n✓ ${result.message}`));
            return result.message;
          }
          console.log(chalk.red(`\n✗ ${result.message}`));
          return this.recordToolFailure(capture, 'command', result.message, result.message);
        }

        // Ask for confirmation with y/n/e - include the message in the modal
        const options: ModalOption[] = [
          { label: `Yes - commit with this message`, value: 'y' },
          { label: 'Edit - modify the message', value: 'e' },
          { label: 'No - cancel commit', value: 'n' }
        ];

        // Wrap modal operations with onModalPause to properly pause/resume inkRenderer
        const runModal = async () => {
          const modalResult = await showModal({
            title: `Commit with this message?\n\n"${commitMessage}"`,
            options
          });

          if (!modalResult || modalResult.value === 'n') {
            return { cancelled: true, editedMessage: null };
          }

          if (modalResult.value === 'e') {
            const editedMessage = await showInput({
              title: 'Enter commit message:',
              defaultValue: commitMessage
            });
            return { cancelled: false, editedMessage };
          }

          return { cancelled: false, editedMessage: null };
        };

        const modalOutcome = this.onModalPause
          ? await this.onModalPause(runModal)
          : await runModal();

        if (modalOutcome.cancelled) {
          console.log(chalk.yellow('Commit cancelled.'));
          return this.recordToolFailure(
            capture,
            'authorization',
            'Commit cancelled by user',
            'Commit cancelled by user',
          );
        }

        if (modalOutcome.editedMessage) {
          commitMessage = modalOutcome.editedMessage;
        }

        // Execute the commit
        const result = await commitSessionChanges(this.runtime.workspaceRoot, commitMessage, action.stage_all !== false, this.runtime.sessionGitSnapshot ?? null, this.runtime.autoCommitPaths);

        if (result.success) {
          console.log(chalk.green(`\n✓ ${result.message}`));
          return result.message;
        } else {
          console.log(chalk.red(`\n✗ ${result.message}`));
          return this.recordToolFailure(capture, 'command', result.message, result.message);
        }
      }
      // Git Log Operations
      case 'git_log':
        return gitLog(this.runtime.workspaceRoot, {
          maxCount: action.max_count,
          oneline: action.oneline,
          graph: action.graph,
          all: action.all
        });
      // Git Remote Operations
      case 'git_fetch':
        return gitFetch(this.runtime.workspaceRoot, action.remote, action.branch);
      case 'git_pull':
        return gitPull(this.runtime.workspaceRoot, action.remote, action.branch);
      case 'git_push':
        return gitPush(this.runtime.workspaceRoot, action.remote, action.branch, {
          force: action.force,
          setUpstream: action.set_upstream
        });
      case 'custom_command':
        return this.executeCustomCommand(
          action,
          context?.approvalHandled === true,
          context?.signal,
          capture,
        );
      case 'multi_file_edit': {
        if (!action.file_path) {
          return 'Error: multi_file_edit requires a "file_path" argument.';
        }
        if (!action.edits || !Array.isArray(action.edits)) {
          return 'Error: multi_file_edit requires an "edits" argument (array).';
        }
        const oldContent = await this.files.readFile(action.file_path);
        let newContent = oldContent;

        console.log(chalk.cyan(`\n✏️  ${action.file_path}:`));
        console.log(chalk.gray(`Applying ${action.edits.length} edit(s)...`));

        for (let i = 0; i < action.edits.length; i++) {
          const edit = action.edits[i];
          if (edit.replace_all) {
            const count = (newContent.match(new RegExp(this.escapeRegex(edit.old_string), 'g')) || []).length;
            if (count === 0) {
              console.log(chalk.yellow(`  ⚠ Edit ${i + 1}: No occurrences found to replace`));
              console.log(chalk.gray(`    Looking for: "${edit.old_string.substring(0, 60)}${edit.old_string.length > 60 ? '...' : ''}"`));
              const similar = this.findSimilarText(newContent, edit.old_string);
              if (similar) {
                console.log(chalk.gray(`    Similar text found: "${similar.substring(0, 60)}${similar.length > 60 ? '...' : ''}"`));
              }
              continue; // Skip this edit but continue with others
            }
            newContent = newContent.replaceAll(edit.old_string, edit.new_string);
            console.log(chalk.green(`  ✓ Edit ${i + 1}: Replaced ${count} occurrence(s)`));
          } else {
            // Try exact match first
            let firstIndex = newContent.indexOf(edit.old_string);

            // If not found, try normalizing unicode characters
            if (firstIndex === -1) {
              const normalizedOld = this.normalizeText(edit.old_string);
              const normalizedContent = this.normalizeText(newContent);
              const normalizedIndex = normalizedContent.indexOf(normalizedOld);

              if (normalizedIndex !== -1) {
                // Find the actual position by counting characters
                console.log(chalk.yellow(`  ⚠ Edit ${i + 1}: Found match with normalized text (unicode chars differ)`));
                // Extract the actual text from the original content
                const actualOldString = this.extractMatchingText(newContent, normalizedContent, normalizedOld, normalizedIndex);
                if (actualOldString) {
                  firstIndex = newContent.indexOf(actualOldString);
                  if (firstIndex !== -1) {
                    newContent = newContent.substring(0, firstIndex) + edit.new_string + newContent.substring(firstIndex + actualOldString.length);
                    console.log(chalk.green(`  ✓ Edit ${i + 1}: Applied with normalized match`));
                    continue;
                  }
                }
              }
            }

            if (firstIndex === -1) {
              // Try to find similar text and use it for replacement
              const similar = this.findSimilarText(newContent, edit.old_string);
              if (similar) {
                // Found similar text - use it for replacement
                const similarIndex = newContent.indexOf(similar);
                if (similarIndex !== -1) {
                  newContent = newContent.substring(0, similarIndex) + edit.new_string + newContent.substring(similarIndex + similar.length);
                  console.log(chalk.yellow(`  ⚠ Edit ${i + 1}: Applied with fuzzy match (whitespace/indentation differed)`));
                  console.log(chalk.gray(`    Original search: "${edit.old_string.substring(0, 60)}${edit.old_string.length > 60 ? '...' : ''}"`));
                  console.log(chalk.gray(`    Matched: "${similar.substring(0, 60)}${similar.length > 60 ? '...' : ''}"`));
                  continue;
                }
              }

              // No similar text found - show error
              console.log(chalk.red(`  ✗ Edit ${i + 1}: Could not find text to replace`));
              console.log(chalk.gray(`    Looking for (${edit.old_string.length} chars):`));
              console.log(chalk.gray(`    "${edit.old_string.substring(0, 80)}${edit.old_string.length > 80 ? '...' : ''}"`));

              // Show hex codes for debugging tricky characters
              if (edit.old_string.length < 100) {
                const nonAscii = edit.old_string.match(/[^\x20-\x7E\n\r\t]/g);
                if (nonAscii && nonAscii.length > 0) {
                  console.log(chalk.gray(`    Non-ASCII chars: ${nonAscii.map(c => `'${c}' (U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})`).join(', ')}`));
                }
              }

              throw new Error(`Could not find text to replace in edit ${i + 1}. See details above.`);
            }
            newContent = newContent.substring(0, firstIndex) + edit.new_string + newContent.substring(firstIndex + edit.old_string.length);
            console.log(chalk.green(`  ✓ Edit ${i + 1}: Applied successfully`));
          }
        }

        if (oldContent !== newContent) {
          const readSafetyFailure = await this.enforceReadBeforeMutation(action.file_path, capture);
          if (readSafetyFailure) {
            return readSafetyFailure;
          }
          this.showDiff(oldContent, newContent, action.file_path);
          const receipt = await this.files.writeFile(action.file_path, newContent);
          await this.recordSuccessfulMutation(action.file_path, receipt, oldContent);
          this.notifyFileModified(action.file_path, 'modify', context?.toolCallId);
          return this.formatDiffPreview(oldContent, newContent, action.file_path);
        }

        return `No changes needed for ${action.file_path} (content identical)`;
      }
      case 'todo_write': {
        const todoPath = TODO_ACTIVITY_STATE_PATH;

        // Validate tasks is an array
        if (!Array.isArray(action.tasks)) {
          console.log(chalk.yellow('⚠️ todo_write received invalid tasks (not an array), skipping'));
          return 'todo_write skipped: tasks must be an array';
        }

        // Filter out null/undefined tasks and validate required fields
        // LLM sends {content, status, activeForm} without id — auto-generate ids
        const validTasks = action.tasks.filter((task: any) => {
          if (!task) return false; // Skip null/undefined
          const hasContent = !!(task.content || task.title);
          return hasContent; // Only require content/title, not id
        });

        // Normalize tasks: LLM sends {content, status, activeForm} but we store {id, title, status, activeForm}
        // Preserve any extra properties the task might have
        const normalizedTasks = validTasks.map((task: any, index: number) => {
          // Support both formats: {content, status, activeForm} and {id, title, status}
          const content = task.content || task.title || '';
          const title = content;

          return {
            ...task, // Preserve extra properties like priority, tags, etc.
            id: task.id || `task-${Date.now()}-${index}`, // Auto-generate id if missing
            title,
            content, // Keep original content field
            status: task.status || 'pending',
            activeForm: task.activeForm || title,
            description: task.description
          };
        });
        // For todo_write, the LLM sends the COMPLETE updated list, not incremental updates
        // So we replace the entire todo list instead of merging
        const allTodos: ActivityTodo[] = normalizedTasks;

        // Write back. Todos are agent state, not workspace edits: never surface
        // todos.json as a modified file or the TUI renders a JSON diff.
        await this.files.writeFile(todoPath, JSON.stringify(allTodos, null, 2));
        this.todoActivityForCurrentTurn = allTodos;
        const activitySurfaceHandled = this.onActivityTodosUpdated?.(allTodos) === true;
        // Display summary with progress bar
        const total = allTodos.length;

        if (total === 0) {
          if (!activitySurfaceHandled) {
            console.log(chalk.dim('\n📋 Task list cleared'));
            console.log();
          }
          return 'Task list cleared (0 tasks)';
        }

        const completedTasks = allTodos.filter((t: any) => t.status === 'completed');
        const inProgress = allTodos.filter((t: any) => t.status === 'in_progress');
        const pendingTasks = allTodos.filter((t: any) => t.status === 'pending');
        const completed = completedTasks.length;
        const pending = pendingTasks.length;

        const percent = Math.round((completed / total) * 100);
        const barWidth = 20;
        const filled = Math.round((barWidth * percent) / 100);
        const bar = '█'.repeat(filled) + '░'.repeat(barWidth - filled);

        const titleOf = (task: Record<string, unknown>): string => {
          const title = task.title ?? task.content;
          return typeof title === 'string' && title.trim().length > 0 ? title : 'Untitled task';
        };
        const outputLines = [
          chalk.cyan('\n📋 Task Progress:'),
          `  ${chalk.green(bar)} ${percent}%`,
          chalk.gray(`  ${completed} done · ${inProgress.length} in progress · ${pending} pending`)
        ];

        if (completedTasks.length > 0) {
          outputLines.push('', chalk.green('  ✅ Completed Tasks:'));
          for (const task of completedTasks) {
            outputLines.push(chalk.green(`    ✓ ${titleOf(task)}`));
          }
        }

        if (inProgress.length > 0) {
          outputLines.push('', chalk.yellow('  🔄 Active Tasks:'));
          for (const task of inProgress) {
            outputLines.push(chalk.yellow(`    • ${titleOf(task)}`));
          }
        }

        if (pendingTasks.length > 0) {
          outputLines.push('', chalk.cyan('  ⏳ Pending Tasks:'));
          for (const task of pendingTasks) {
            outputLines.push(chalk.dim(`    ○ ${titleOf(task)}`));
          }
        }

        if (!activitySurfaceHandled) {
          console.log(`${outputLines.join('\n')}\n`);
        }

        // Structured payload lets the Ink TUI render a real task panel
        // instead of treating this like plain tool output text.
        const summary = `Updated task list: ${percent}% complete (${completed}/${total})`;
        return JSON.stringify({
          tasks: allTodos.map((task: Record<string, unknown>) => ({
            title: titleOf(task),
            status: typeof task.status === 'string' ? task.status : 'pending',
          })),
          summary,
        });
      }
      case 'save_memory': {
        if (!this.memoryManager) {
          return 'Memory manager not available';
        }
        const level = action.level ?? 'user';
        await this.memoryManager.store(action.fact, level);
        console.log(chalk.green(`\n💾 Memory saved (${level} level): "${action.fact.slice(0, 60)}${action.fact.length > 60 ? '...' : ''}"`));
        return `Saved to ${level} memory: ${action.fact}`;
      }
      case 'recall_memory': {
        if (!areMemoriesUsed(this.runtime.config)) {
          return MEMORY_USE_OFF_MESSAGE;
        }
        if (!this.memoryManager) {
          return 'Memory manager not available';
        }
        const memories = await this.memoryManager.recall(action.query, action.level);
        if (memories.length === 0) {
          return action.query
            ? `No memories found matching "${action.query}"`
            : 'No memories stored yet';
        }
        const formatted = memories.map(m => `- [${m.level}] ${m.content}`).join('\n');
        console.log(chalk.cyan(`\n🧠 Recalled ${memories.length} memor${memories.length === 1 ? 'y' : 'ies'}:`));
        console.log(chalk.gray(formatted));
        return formatted;
      }
      case 'inspect_memory': {
        if (!areMemoriesUsed(this.runtime.config)) {
          return MEMORY_USE_OFF_MESSAGE;
        }
        if (!this.memoryManager) {
          return 'Memory manager not available';
        }
        const level = action.level ?? 'project';
        const options = {
          ...(action.max_lines === undefined ? {} : { maxLines: action.max_lines }),
          ...(action.max_chars === undefined ? {} : { maxChars: action.max_chars }),
        };
        if (action.operation === 'outline') {
          const outline = await this.memoryManager.getMemoryOutline(level, options);
          return [
            `Memory outline: level=${level} snapshot=${outline.snapshotId} events=${outline.eventCount ?? 0} memories=${outline.totalEntries}`,
            outline.text || '(empty)',
            'Use inspect_memory(operation="zoom", snapshot_id="...", node_id="...") to open a summary node.',
          ].join('\n');
        }
        if (action.operation === 'zoom') {
          if (!action.snapshot_id || !action.node_id) {
            throw new Error('inspect_memory zoom requires snapshot_id and node_id');
          }
          const outline = await this.memoryManager.zoomMemory(
            level,
            action.snapshot_id,
            action.node_id,
            options,
          );
          return [
            `Memory zoom: level=${level} snapshot=${outline.snapshotId}`,
            `Nodes: ${outline.nodes.map((node) => node.id).join(', ')}`,
            outline.text || '(empty)',
          ].join('\n');
        }
        if (action.operation === 'forget') {
          const invalidated = await this.memoryManager.forgetMemorySummaries(
            level,
            action.snapshot_id,
          );
          return `Invalidated ${invalidated} derived memory summar${invalidated === 1 ? 'y' : 'ies'}; canonical events and memories were preserved.`;
        }
        const rebuilt = await this.memoryManager.rebuildFromEventLog(level);
        return `Rebuilt ${level} memory projection from canonical events: restored ${rebuilt.restored}, removed ${rebuilt.removed}.`;
      }
      case 'delete_memory': {
        if (!this.memoryManager) {
          return 'Memory manager not available';
        }
        const level = action.level ?? 'project';
        await this.memoryManager.delete(action.id, level);
        return `Deleted ${level} memory ${action.id}; the canonical deletion event was retained.`;
      }
      case 'create_meta_tool': {
        const result = await this.metaToolService.createMetaTool({
          name: action.name,
          description: action.description,
          parameters: action.parameters ?? { type: 'object', properties: {} },
          handler: action.handler,
          source: 'agent',
          scope: action.scope ?? 'user'
        }, this.getRegisteredTools());
        const metaTool = result.definition;
        this.onMetaToolCreated?.(metaTool);

        console.log(chalk.green(`\n🔧 ${result.status === 'created' ? 'Created' : 'Reused'} meta-tool: ${metaTool.name}`));
        console.log(chalk.gray(`   ${action.description}`));
        console.log(chalk.gray(`   Handler: ${action.handler}`));

        return result.message;
      }
      // Web Search Operations
      case 'capture_test_evidence': {
        const { captureVisualEvidence } = await import('../testing/visualEvidence.js');
        const evidence = await captureVisualEvidence({
          workspaceRoot: this.runtime.workspaceRoot,
          url: action.url,
          steps: action.steps,
          maxFrames: action.max_frames,
          timeoutMs: action.timeout_ms,
          signal: context?.signal,
        });
        if (capture && evidence.screenshotPaths.length > 0) {
          capture.imagePaths = [...evidence.screenshotPaths];
        }
        const output = JSON.stringify(evidence, null, 2);
        if (evidence.status !== 'passed') {
          return this.recordToolFailure(capture, 'operational', `${evidence.message}\n\nEvidence manifest:\n${output}`, output);
        }
        return output;
      }
      case 'web_search': {
        if (!action.query) {
          throw new Error('web_search requires a "query" argument.');
        }
        console.log(chalk.cyan(`\n🔍 Searching web: "${action.query}"...`));
        const { hasBrowserBridgeOutput, invokeBrowserTool } = await import('../browser/browserToolBridge.js');
        let results: Awaited<ReturnType<typeof webSearch>>;
        try {
          results = await webSearch(action.query, {
            maxResults: action.max_results,
            searchType: action.search_type,
            browserToolInvoker: hasBrowserBridgeOutput() ? invokeBrowserTool : undefined,
            signal: context?.signal,
          });
        } catch (error) {
          if (!(error instanceof ManagedSearchCapError)) throw error;
          const session = this.deps.getCurrentSessionId?.() ?? this.sessionId ?? '';
          if (this.searchCapNoticeSession !== session) {
            this.searchCapNoticeSession = session;
            console.log(chalk.yellow(error.message));
          }
          return error.message;
        }
        const formatted = formatSearchResults(results);
        console.log(chalk.gray(formatted.split('\n').slice(0, 10).join('\n')));
        if (results.length > 3) {
          console.log(chalk.gray('   ...'));
        }
        return formatted;
      }
      case 'fetch_url': {
        if (!action.url) {
          throw new Error('fetch_url requires a "url" argument.');
        }
        console.log(chalk.cyan(`\n🌐 Fetching: ${action.url}...`));
        const { hasBrowserBridgeOutput, invokeBrowserTool } = await import('../browser/browserToolBridge.js');
        const content = await fetchUrl(action.url, {
          maxLength: action.max_length,
          browserToolInvoker: hasBrowserBridgeOutput() ? invokeBrowserTool : undefined,
          signal: context?.signal,
        });
        // The page is shown once, as the tool result; a console preview here printed it twice.
        return content;
      }
      case 'package_info': {
        if (!action.package_name) {
          throw new Error('package_info requires a "package_name" argument.');
        }
        const registryLabel = action.registry ? ` (${action.registry})` : '';
        console.log(chalk.cyan(`\n📦 Getting package info: ${action.package_name}${action.version ? `@${action.version}` : ''}${registryLabel}...`));
        const info = await getPackageInfo(action.package_name, {
          registry: action.registry,
          version: action.version,
          signal: context?.signal,
        });
        const formatted = formatPackageInfo(info);
        console.log(chalk.gray(formatted));
        return formatted;
      }
      case 'web_repo': {
        if (!action.repo) {
          throw new Error('web_repo requires a "repo" argument.');
        }
        if (!action.operation) {
          throw new Error('web_repo requires an "operation" argument (info, list, or fetch).');
        }
        console.log(chalk.cyan(`\n🔗 ${action.operation}: ${action.repo}${action.path ? ` → ${action.path}` : ''}...`));

        const result = await webRepo({
          repo: action.repo,
          operation: action.operation,
          path: action.path,
          branch: action.branch,
          signal: context?.signal,
        });

        let formattedResult: string;
        switch (result.type) {
          case 'info':
            formattedResult = formatRepoInfo(result.data);
            break;
          case 'list':
            formattedResult = formatRepoDir(result.data, result.path);
            break;
          case 'fetch':
            formattedResult = result.data;
            break;
        }

        // Show preview
        const previewResult = formattedResult.slice(0, 500);
        console.log(chalk.gray(previewResult + (formattedResult.length > 500 ? '\n   ... (truncated)' : '')));
        return formattedResult;
      }
      // Project Tracker
      case 'project_tracker': {
        if (!action.action) {
          throw new Error('project_tracker requires an "action" parameter.');
        }
        console.log(chalk.cyan(`\n🔍 project_tracker: ${action.action}${action.number ? ` #${action.number}` : ''}...`));
        const trackerResult = await projectTracker(action);
        const trackerPreview = trackerResult.slice(0, 500);
        console.log(chalk.gray(trackerPreview + (trackerResult.length > 500 ? '\n   ... (truncated)' : '')));
        return trackerResult;
      }
      // Skills Discovery
      case 'find_agent_skills': {
        const query = action.query ?? '';
        console.log(chalk.cyan(`\nSearching skills: "${query}"${action.category ? ` [${action.category}]` : ''}...`));
        const { searchCommunitySkills } = await import('../actions/skills.js');
        const result = await searchCommunitySkills(query, {
          category: action.category,
          limit: action.limit,
        });
        console.log(chalk.gray(result.split('\n').slice(0, 15).join('\n')));
        return result;
      }
      case 'find_sub_agents': {
        const query = action.query ?? '';
        console.log(chalk.cyan(`\nSearching sub-agent catalog: "${query}"${action.category ? ` [${action.category}]` : ''}...`));
        const result = await searchSubAgentsCatalog(query, {
          category: action.category,
          limit: action.limit,
        });
        // Show a full catalog page (header + several multi-line agent cards).
        console.log(chalk.gray(result.split('\n').slice(0, 60).join('\n')));
        return result;
      }
      case 'install_sub_agent': {
        if (!action.name) {
          throw new Error('install_sub_agent requires a "name" argument.');
        }
        console.log(chalk.cyan(`\nInstalling sub-agent: ${action.name}...`));
        const result = await installSubAgentFromCatalog(action.name, {
          overwrite: action.overwrite,
          allowedTools: new Set([
            ...DEFAULT_TOOL_DEFINITIONS,
            ...this.getRegisteredTools(),
          ].map((definition) => definition.name)),
        });
        const registry = AgentRegistry.getInstance();
        registry.configureExternalAgents(this.runtime.config.externalAgents);
        await registry.loadAgents();
        console.log(chalk.gray(result.split('\n').slice(0, 8).join('\n')));
        return result;
      }

      // User interaction
      case 'ask_followup_question': {
        if (!action.question) {
          throw new Error('ask_followup_question requires a "question" parameter.');
        }

        // Delegate to agent via callback for proper TUI coordination
        if (this.onAskFollowup) {
          return this.onAskFollowup(action.question, action.suggested_answers);
        }

        // Fallback to Modal if no callback provided (legacy mode)
        console.log(chalk.cyan('\n❓ ' + action.question + '\n'));

        if (Array.isArray(action.suggested_answers) && action.suggested_answers.length > 0) {
          // Use select prompt with suggested answers
          const options: ModalOption[] = action.suggested_answers.map((answer, i) => ({
            label: `${i + 1}. ${answer}`,
            value: answer
          }));

          // Add "Other" option for custom input
          options.push({
            label: `${options.length + 1}. Other (type your own answer)`,
            value: '__other__'
          });

          const result = await showModal({
            title: 'Select an answer:',
            options
          });

          const selected = result?.value;

          if (!selected) {
            console.log(chalk.yellow('\nAnswer cancelled.\n'));
            return '<answer>No answer provided</answer>';
          }

          if (selected === '__other__') {
            // Fall through to text input for custom answer
            const answer = await showInput({
              title: 'Your answer:'
            });

            if (!answer) {
              console.log(chalk.yellow('\nAnswer cancelled.\n'));
              return '<answer>No answer provided</answer>';
            }

            console.log(chalk.green(`\n✓ Answer: ${answer}\n`));
            return `<answer>${answer}</answer>`;
          }

          console.log(chalk.green(`\n✓ Answer: ${selected}\n`));
          return `<answer>${selected}</answer>`;
        } else {
          // Use text input for free-form answer
          const answer = await showInput({
            title: 'Your answer:'
          });

          const finalAnswer = answer || 'No answer provided';
          console.log(chalk.green(`\n✓ Answer: ${finalAnswer}\n`));
          return `<answer>${finalAnswer}</answer>`;
        }
      }
      // Code review tool
      // Directory access tool
      case 'request_directory_access': {
        return this.executeRequestDirectoryAccess(
          action as { type: 'request_directory_access'; path: string; reason?: string },
          capture,
        );
      }
      case 'code_review': {
        return this.executeCodeReview(
          action as { type: 'code_review'; path?: string; scope?: string; instructions?: string },
          context?.signal,
          capture,
        );
      }
      // Browser tools — forwarded to Chrome extension via RPC
      case 'browser_screenshot':
      case 'browser_take_full_page_screenshot':
      case 'browser_click':
      case 'browser_type':
      case 'browser_navigate':
      case 'browser_scroll':
      case 'browser_find_element':
      case 'browser_press_key':
      case 'browser_get_page_context':
      case 'browser_get_element':
      case 'browser_wait_for_element':
      case 'browser_read_network':
      case 'browser_read_console':
      case 'browser_get_tabs':
      case 'browser_get_tab_groups':
      case 'browser_execute_js':
      case 'browser_snapshot':
      case 'browser_wait_for':
      case 'browser_get_runtime_state':
      case 'browser_handle_dialog':
      case 'browser_wait_for_download':
      case 'browser_inspect_form':
      case 'browser_fill_form':
      case 'browser_validate_form':
      case 'browser_submit_form':
      case 'browser_reset_form':
      case 'browser_go_back':
      case 'browser_go_forward':
      case 'browser_reload':
      case 'browser_open_tab':
      case 'browser_close_tab':
      case 'browser_switch_tab':
      case 'browser_group_tabs':
      case 'browser_hover':
      case 'browser_drag':
      case 'browser_select_option':
      case 'browser_upload_file':
      case 'browser_read_page_interactive':
      case 'browser_read_page_all':
      case 'browser_get_selected_text':
      case 'browser_extract_links': {
        return this.executeBrowserTool(action);
      }
      case 'init_experiment': {
        return this.executeInitExperiment(action, context?.signal);
      }
      case 'run_experiment': {
        return this.executeRunExperiment(action, context?.signal);
      }
      case 'log_experiment': {
        return this.executeLogExperiment(action);
      }
      case 'replay_experiment': {
        return this.executeReplayExperiment(action, context?.signal);
      }
      case 'analyze_experiments': {
        return this.executeAnalyzeExperiments(action);
      }
      default: {
        // Check if this is a dynamic meta-tool
        const actionType = (action as AgentAction).type;
        const metaTool = this.toolsRegistry.getMetaTool(actionType);

        if (metaTool) {
          return this.executeMetaTool(metaTool, action as Record<string, unknown>, context, capture);
        }

        throw new Error(`Unsupported action type ${actionType}`);
      }
    }
  }

  private async executeBrowserTool(action: AgentAction): Promise<string> {
    const { type, ...params } = action as Record<string, unknown>;
    const toolName = type as string;
    const [{ invokeBrowserTool }, { prepareBrowserFileInputs }] = await Promise.all([
      import('../browser/browserToolBridge.js'),
      import('../browser/browserFileInputs.js'),
    ]);
    return invokeBrowserTool(
      toolName,
      await prepareBrowserFileInputs(toolName, params, this.runtime.workspaceRoot),
    );
  }


  private async executeRequestDirectoryAccess(
    action: { type: 'request_directory_access'; path: string; reason?: string },
    capture?: ToolOutcomeCapture,
  ): Promise<string> {
    const path = await import('node:path');
    const fs = (await import('fs-extra')).default;
    const { checkWorkspaceSafety } = await import('../startup/workspaceSafety.js');

    // Resolve the path
    const resolvedPath = path.resolve(action.path);

    // Check if directory exists
    if (!await fs.pathExists(resolvedPath)) {
      const output = `Error: Directory does not exist: ${resolvedPath}`;
      return this.recordToolFailure(capture, 'validation', output, output);
    }

    // Check if it's actually a directory
    const stats = await fs.stat(resolvedPath);
    if (!stats.isDirectory()) {
      const output = `Error: Path is not a directory: ${resolvedPath}`;
      return this.recordToolFailure(capture, 'validation', output, output);
    }

    // Safety check
    const safetyResult = checkWorkspaceSafety(resolvedPath);
    if (!safetyResult.safe) {
      const output = `Error: Unsafe directory: ${resolvedPath}. ${safetyResult.reason}`;
      return this.recordToolFailure(capture, 'validation', output, output);
    }

    // Check if already in workspace
    const workspaceRoot = this.runtime.workspaceRoot;
    const additionalDirs = this.files.getAllowedDirectories();
    
    if (resolvedPath === workspaceRoot || additionalDirs.includes(resolvedPath)) {
      return `Directory is already accessible: ${resolvedPath}`;
    }

    // Check if within workspace or additional dirs
    const normalizedResolved = resolvedPath.endsWith(path.sep) ? resolvedPath.slice(0, -1) : resolvedPath;
    const normalizedWorkspace = workspaceRoot.endsWith(path.sep) ? workspaceRoot.slice(0, -1) : workspaceRoot;
    
    if (normalizedResolved.startsWith(normalizedWorkspace + path.sep)) {
      return `Directory is already within workspace: ${resolvedPath}`;
    }

    for (const dir of additionalDirs) {
      const normalizedDir = dir.endsWith(path.sep) ? dir.slice(0, -1) : dir;
      if (normalizedResolved.startsWith(normalizedDir + path.sep) || normalizedResolved === normalizedDir) {
        return `Directory is already accessible: ${resolvedPath}`;
      }
    }

    // Check if we have a callback to handle the request
    if (this.onRequestDirectoryAccess) {
      const result = await this.onRequestDirectoryAccess(resolvedPath, action.reason);
      if (result) {
        // Access granted - add to additional directories
        this.files.addAdditionalDirectory(resolvedPath);
        return `Access granted to directory: ${resolvedPath}\n\nYou can now use file tools (read_file, write_file, glob, find, etc.) to work with files in this directory.`;
      } else {
        const output = `Access denied to directory: ${resolvedPath}`;
        return this.recordToolFailure(capture, 'authorization', output, output);
      }
    }

    // No callback - check if in yolo/auto mode/unrestricted
    const normalizedYolo = normalizeYoloInput(this.runtime.options.yolo as string | boolean | undefined);
    if (normalizedYolo) {
      // In yolo mode, auto-grant access
      this.files.addAdditionalDirectory(resolvedPath);
      return `Access auto-granted (yolo mode) to directory: ${resolvedPath}\n\nYou can now use file tools (read_file, write_file, glob, find, etc.) to work with files in this directory.`;
    }

    if (this.runtime.options.unrestricted || this.runtime.options.yes) {
      this.files.addAdditionalDirectory(resolvedPath);
      return `Access auto-granted to directory: ${resolvedPath}\n\nYou can now use file tools (read_file, write_file, glob, find, etc.) to work with files in this directory.`;
    }

    // Interactive mode without callback - inform user
    const output = `Directory access required: ${resolvedPath}\n\nTo grant access, use:\n  /add-dir ${resolvedPath}\n\nOr restart with:\n  --add-dir ${resolvedPath}`;
    return this.recordToolFailure(capture, 'authorization', `Directory access required: ${resolvedPath}`, output);
  }

  private async executeCodeReview(
    action: { type: 'code_review'; path?: string; scope?: string; instructions?: string },
    signal?: AbortSignal,
    capture?: ToolOutcomeCapture,
  ): Promise<string> {
    const targetPath = action.path
      ? this.resolveWorkspacePath(action.path)
      : this.runtime.workspaceRoot;
    const scope = action.scope || 'full';

    // Fire 'review:start' hook
    await this.onReviewHook?.('review:start', {
      reviewPath: targetPath,
      reviewScope: scope,
      reviewInstructions: action.instructions,
    });

    try {
      let context = '';

      if (scope === 'diff') {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const execFileAsync = promisify(execFile);
        const result = await execFileAsync('git', ['diff', '--stat'], {
          cwd: this.runtime.workspaceRoot,
          encoding: 'utf8',
          signal,
        }).catch((error: unknown) => {
          this.rethrowAbortFailure(error, signal);
          return null;
        });
        context = result?.stdout || 'No uncommitted changes found.';
      } else if (scope === 'file' && action.path) {
        const fse = (await import('fs-extra')).default;
        context = await fse.readFile(targetPath, 'utf-8').catch(() => `Could not read ${targetPath}`);
      } else {
        // Full scope: list project structure
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const execFileAsync = promisify(execFile);
        const tree = await execFileAsync('find', [
          targetPath, '-maxdepth', '3', '-type', 'f',
          '-not', '-path', '*/node_modules/*',
          '-not', '-path', '*/.git/*',
        ], {
          cwd: this.runtime.workspaceRoot,
          encoding: 'utf8',
          signal,
        }).catch((error: unknown) => {
          this.rethrowAbortFailure(error, signal);
          return null;
        });
        context = tree?.stdout || '';
      }

      const result = [
        `Code review initiated for: ${targetPath}`,
        `Scope: ${scope}`,
        action.instructions ? `Focus: ${action.instructions}` : '',
        '',
        'Project structure:',
        context.slice(0, 5000),
      ].filter(Boolean).join('\n');

      // Fire 'review:completed' hook
      await this.onReviewHook?.('review:completed', {
        reviewPath: targetPath,
        reviewScope: scope,
        reviewInstructions: action.instructions,
      });

      return result;
    } catch (error) {
      this.rethrowAbortFailure(error, signal);
      const message = error instanceof Error ? error.message : String(error);

      // Fire 'review:failed' hook
      await this.onReviewHook?.('review:failed', {
        reviewPath: targetPath,
        reviewScope: scope,
        reviewInstructions: action.instructions,
        reviewError: message,
      });

      const output = `Review failed: ${message}`;
      return this.recordToolFailure(capture, 'operational', message, output);
    }
  }

  private async executeInitExperiment(
    action: Extract<AgentAction, { type: 'init_experiment' }>,
    signal?: AbortSignal
  ): Promise<string> {
    const result = await initExperiment(this.runtime.workspaceRoot, {
      name: action.name,
      metricName: action.metricName,
      metricUnit: action.metricUnit,
      direction: action.direction,
      measureScript: action.measureScript,
      maxIterations: action.maxIterations,
      timeoutMs: action.timeoutMs,
      filesInScope: action.filesInScope,
      checksScript: action.checksScript,
      subagents: action.subagents,
      secondaryObjectives: action.secondaryObjectives,
      constraints: action.constraints,
      sampling: action.sampling,
      retention: action.retention,
      environmentAllowlist: action.environmentAllowlist,
    }, signal);
    await this.onAutoresearchHook?.('autoresearch:init', {
      tool: 'init_experiment',
      args: action as unknown as Record<string, unknown>,
      output: result.message,
      success: result.success,
    });
    if (!result.success) throw new Error(result.message);
    return result.message;
  }

  private async executeRunExperiment(
    action: Extract<AgentAction, { type: 'run_experiment' }>,
    signal?: AbortSignal
  ): Promise<string> {
    const args = action as unknown as Record<string, unknown>;
    await this.onAutoresearchHook?.('autoresearch:before', { tool: 'run_experiment', args });
    const result = await runExperiment(this.runtime.workspaceRoot, action.description, signal);
    await this.onAutoresearchHook?.('autoresearch:run', {
      tool: 'run_experiment', args, output: result.output,
      success: result.success && !result.checksFailed, error: result.error,
    });
    await this.onAutoresearchHook?.('autoresearch:after', {
      tool: 'run_experiment', args, output: result.output,
      success: result.success && !result.checksFailed, error: result.error,
    });
    if (!result.success) throw new Error(result.error ?? 'run_experiment failed');
    if (result.decision) {
      await this.onAutoresearchHook?.('autoresearch:decision', {
        tool: 'run_experiment',
        args,
        output: result.output,
        success: result.decision.outcome === 'accepted',
        attemptId: result.attemptId,
        decision: result.decision.outcome,
      });
      const nextStep = result.decision.outcome === 'accepted'
        ? `Commit the retained candidate, then call log_experiment with attemptId '${result.attemptId}' and the commit hash.`
        : `The candidate was reverted. Call log_experiment with attemptId '${result.attemptId}'; its persisted decision cannot be overridden.`;
      return `${result.output}\n\n${nextStep}`;
    }
    return `Metric: ${result.metric}\n\n${result.output}`;
  }

  private async executeLogExperiment(action: Extract<AgentAction, { type: 'log_experiment' }>): Promise<string> {
    const result = await logExperiment(this.runtime.workspaceRoot, action);
    await this.onAutoresearchHook?.('autoresearch:log', {
      tool: 'log_experiment', args: action as unknown as Record<string, unknown>,
      output: result.summary, success: result.success, error: result.error,
    });
    if (!result.success) throw new Error(result.error ?? 'log_experiment failed');
    return result.summary ?? 'Experiment logged.';
  }

  private async executeReplayExperiment(
    action: Extract<AgentAction, { type: 'replay_experiment' }>,
    signal?: AbortSignal
  ): Promise<string> {
    const args = action as unknown as Record<string, unknown>;
    await this.onAutoresearchHook?.('autoresearch:before', { tool: 'replay_experiment', args });
    const result = await replayExperiment(this.runtime.workspaceRoot, action.attemptId, {
      evaluator: action.evaluator,
      signal,
    });
    await this.onAutoresearchHook?.('autoresearch:replay', {
      tool: 'replay_experiment',
      args,
      output: JSON.stringify(result),
      success: result.success,
      error: result.error,
      attemptId: action.attemptId,
      decision: result.decision?.outcome,
    });
    await this.onAutoresearchHook?.('autoresearch:after', {
      tool: 'replay_experiment', args, output: JSON.stringify(result), success: result.success, error: result.error,
    });
    if (!result.success) throw new Error(result.error ?? 'replay_experiment failed');
    return JSON.stringify(result, null, 2);
  }

  private async executeAnalyzeExperiments(
    action: Extract<AgentAction, { type: 'analyze_experiments' }>
  ): Promise<string> {
    let result: unknown;
    switch (action.operation) {
      case 'history':
        result = await getAutoresearchHistory(this.runtime.workspaceRoot);
        break;
      case 'rescore':
        result = await rescoreExperiments(this.runtime.workspaceRoot, {
          attemptId: action.attemptId,
          all: action.all,
        });
        await this.onAutoresearchHook?.('autoresearch:rescore', {
          tool: 'analyze_experiments', args: action as unknown as Record<string, unknown>, output: JSON.stringify(result), success: true,
        });
        break;
      case 'compare':
        if (!action.attemptId || !action.otherAttemptId) {
          throw new Error('compare requires attemptId and otherAttemptId.');
        }
        result = await compareExperiments(this.runtime.workspaceRoot, action.attemptId, action.otherAttemptId);
        break;
      case 'pareto':
        result = await getParetoExperiments(this.runtime.workspaceRoot);
        break;
      case 'pin':
      case 'unpin':
        if (!action.attemptId) throw new Error(`${action.operation} requires attemptId.`);
        result = await pinExperiment(this.runtime.workspaceRoot, action.attemptId, action.operation === 'pin');
        break;
      case 'prune': {
        const confirmed = action.yes === true;
        result = await pruneArtifacts(this.runtime.workspaceRoot, {
          dryRun: confirmed ? action.dryRun === true : true,
          includeProtected: true,
        });
        await this.onAutoresearchHook?.('autoresearch:prune', {
          tool: 'analyze_experiments', args: action as unknown as Record<string, unknown>, output: JSON.stringify(result), success: true,
        });
        break;
      }
    }
    return JSON.stringify(result, null, 2);
  }

  private pickText(...values: Array<unknown>): string | undefined {
    for (const value of values) {
      if (typeof value === 'string') {
        return value;
      }
    }
    return undefined;
  }

  private splitReadFileLines(contents: string): string[] {
    if (contents.length === 0) {
      return [];
    }
    const lines = contents.split('\n');
    if (lines.at(-1) === '') {
      lines.pop();
    }
    return lines;
  }

  private normalizeReadFileContents(contents: string): string {
    const withoutBom = contents.startsWith('\uFEFF') ? contents.slice(1) : contents;
    return withoutBom.replace(/\r\n/g, '\n');
  }

  private formatStreamedReadWindow(
    window: ReadFileWindowResult,
    filePath: string,
    limit: number,
    requestedPath: string,
  ): { output: string; hasMore: boolean; completeVisibleLines: number[] } {
    const repairNote = window.repairedPath
      ? `Note: Opened "${window.openedPath}" after repairing requested path "${requestedPath}".`
      : undefined;
    const clampNote = this.formatReadClampNote(window);
    const existingContinuationNote = this.formatReadContinuationNote(
      window.continuation,
      filePath,
      limit,
    );
    const lastLine = window.lines.at(-1);
    const possibleByteContinuationNote = lastLine
      ? this.formatReadContinuationNote({
          kind: 'bytes',
          offset: lastLine.lineNumber - 1,
          sourceLineNumber: lastLine.lineNumber,
        }, filePath, limit)
      : undefined;
    const continuationBytes = Math.max(
      Buffer.byteLength(existingContinuationNote ?? '', 'utf8'),
      Buffer.byteLength(possibleByteContinuationNote ?? '', 'utf8'),
    );
    const fixedPrefixBytes = repairNote
      ? Buffer.byteLength(repairNote, 'utf8') + 2
      : 0;
    const fixedSuffixBytes = continuationBytes > 0 || clampNote
      ? 2
        + continuationBytes
        + (continuationBytes > 0 && clampNote ? 1 : 0)
        + Buffer.byteLength(clampNote ?? '', 'utf8')
      : 0;
    const rendered = this.renderReadLinesWithinBytes(
      window.lines,
      Math.max(0, READ_FILE_MAX_BYTES - fixedPrefixBytes - fixedSuffixBytes),
    );
    const continuationNote = this.formatReadContinuationNote(
      rendered.continuation ?? window.continuation,
      filePath,
      limit,
    );
    const notes = [continuationNote, clampNote].filter((note): note is string => Boolean(note));
    const sections = [repairNote, rendered.body, notes.length > 0 ? notes.join('\n') : undefined]
      .filter((section): section is string => Boolean(section));
    return {
      output: sections.join('\n\n'),
      hasMore: Boolean(rendered.continuation ?? window.continuation),
      completeVisibleLines: rendered.completeLineNumbers
        .filter(lineNumber => !window.lines.some(
          line => line.lineNumber === lineNumber && line.clamped,
        ))
        .filter(lineNumber => !(
          window.continuation?.kind === 'bytes'
          && window.continuation.sourceLineNumber === lineNumber
        ))
        .map(lineNumber => lineNumber - 1),
    };
  }

  private renderReadLinesWithinBytes(
    lines: ReadFileWindowResult['lines'],
    maximumBytes: number,
  ): {
    body: string;
    continuation?: NonNullable<ReadFileWindowResult['continuation']>;
    completeLineNumbers: number[];
  } {
    const parts: string[] = [];
    const completeLineNumbers: number[] = [];
    let usedBytes = 0;

    for (const line of lines) {
      const separator = parts.length > 0 ? '\n' : '';
      const prefix = `${String(line.lineNumber).padStart(6)}\t`;
      const completePart = `${separator}${prefix}${line.content}`;
      const completeBytes = Buffer.byteLength(completePart, 'utf8');
      if (usedBytes + completeBytes <= maximumBytes) {
        parts.push(completePart);
        usedBytes += completeBytes;
        completeLineNumbers.push(line.lineNumber);
        continue;
      }

      const fixedPart = `${separator}${prefix}`;
      const remainingBytes = maximumBytes
        - usedBytes
        - Buffer.byteLength(fixedPart, 'utf8');
      if (remainingBytes >= 0) {
        parts.push(`${fixedPart}${this.utf8Prefix(line.content, remainingBytes)}`);
      }
      return {
        body: parts.join(''),
        completeLineNumbers,
        continuation: {
          kind: 'bytes',
          offset: line.lineNumber - 1,
          sourceLineNumber: line.lineNumber,
        },
      };
    }

    return { body: parts.join(''), completeLineNumbers };
  }

  private async recordModelVisibleRead(
    window: ReadFileWindowResult,
    offset: number,
    visibleLines: number[],
    mode: ReturnType<typeof resolveStatefulReadMode>,
    viewKey: string,
  ): Promise<void> {
    if (mode === 'off') {
      return;
    }
    await this.readSessionLedger.recordRead({
      path: window.resolvedPath,
      revision: window.revision,
      revisionStable: window.revisionStable,
      visibleLines,
      reachedEof: window.reachedEof,
      totalLines: window.linesScanned,
      sha256: window.sha256,
      offset,
      ...(mode === 'dedup' || mode === 'enforce' ? { viewKey } : {}),
    });
  }

  private readViewKey(requestedPath: string, offset: number, limit: number): string {
    return JSON.stringify({ version: 1, requestedPath, offset, limit });
  }

  private async recordSuccessfulMutation(filePath: string, receipt: FileWriteReceipt | undefined, source?: string): Promise<void> {
    if (!receipt?.previousSha256 || !receipt.sourceMatchesPrevious || resolveStatefulReadMode(this.runtime.config) === 'off') return;
    if (source !== undefined && createHash('sha256').update(source).digest('hex') !== receipt.previousSha256) return;
    try {
      const inspection = await this.files.inspectPath(filePath);
      if (inspection.kind !== 'file') return;
      const current = await this.files.hashInspectedFile(inspection);
      const expected = createHash('sha256').update(receipt.contents).digest('hex');
      if (!current.revisionStable || current.sha256 !== expected) return;
      const text = receipt.contents.replace(/^\uFEFF/u, '');
      const totalLines = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
      await this.readSessionLedger.recordMutation(inspection.resolvedPath, receipt.previousSha256, expected, current.revision, totalLines);
    } catch {
      // A completed write stays successful even if its auxiliary read state cannot be refreshed.
    }
  }

  private async readBeforeMutationFailure(filePath: string): Promise<string | undefined> {
    const mode = resolveStatefulReadMode(this.runtime.config);
    if (mode === 'off') {
      return undefined;
    }
    const inspection = await this.files.inspectPath(filePath);
    if (inspection.kind !== 'file') {
      return undefined;
    }
    const current = await this.files.hashInspectedFile(inspection);
    const authorization = await this.readSessionLedger.authorizeMutation(
      inspection.resolvedPath,
      current.sha256,
    );
    if (!current.revisionStable) {
      return mode === 'enforce' || authorization.allowed || authorization.reason === 'changed'
        ? this.formatReadBeforeMutationFailure(filePath, 'changed')
        : undefined;
    }
    if (authorization.allowed || (mode !== 'enforce' && authorization.reason !== 'changed')) {
      return undefined;
    }
    return this.formatReadBeforeMutationFailure(filePath, authorization.reason);
  }

  private async enforceReadBeforeMutation(
    filePath: string,
    capture?: ToolOutcomeCapture,
  ): Promise<string | undefined> {
    const failure = await this.readBeforeMutationFailure(filePath);
    return failure
      ? this.recordToolFailure(capture, 'authorization', failure, failure)
      : undefined;
  }

  private formatReadBeforeMutationFailure(
    filePath: string,
    reason: 'unread' | 'partial' | 'changed',
  ): string {
    const guidance = `Read the complete current file with read_file path="${filePath}" before retrying.`;
    if (reason === 'partial') {
      return `Blocked: Only part of ${filePath} has been read in this session. ${guidance}`;
    }
    if (reason === 'changed') {
      return `Blocked: ${filePath} changed after it was read. ${guidance}`;
    }
    return `Blocked: ${filePath} has not been read in this session. ${guidance}`;
  }

  private formatReadContinuationNote(
    continuation: ReadFileWindowResult['continuation'],
    filePath: string,
    limit: number,
  ): string | undefined {
    if (continuation?.kind === 'bytes') {
      return `Note: The 128 KiB read ceiling cut source line ${continuation.sourceLineNumber}. Continue with read_file path="${filePath}" offset=${continuation.offset} limit=${limit}.`;
    }
    if (continuation?.kind === 'lines') {
      return `Note: More content remains. Continue with read_file path="${filePath}" offset=${continuation.offset} limit=${limit}.`;
    }
    return undefined;
  }

  private formatReadClampNote(window: ReadFileWindowResult): string | undefined {
    const clampedLineNumbers = window.lines
      .filter(line => line.clamped)
      .map(line => line.lineNumber);
    if (clampedLineNumbers.length === 0) {
      return undefined;
    }
    const label = clampedLineNumbers.length === 1
      ? `Line ${clampedLineNumbers[0]} exceeded ${READ_FILE_MAX_LINE_CHARACTERS} characters and was clamped.`
      : `Lines ${clampedLineNumbers.join(', ')} exceeded ${READ_FILE_MAX_LINE_CHARACTERS} characters and were clamped.`;
    return `Note: ${label} Use find_grep or shell for targeted inspection.`;
  }

  private withReadPathRepairNote(
    output: string,
    window: ReadFileWindowResult,
    requestedPath: string,
  ): string {
    return window.repairedPath
      ? `Note: Opened "${window.openedPath}" after repairing requested path "${requestedPath}".\n\n${output}`
      : output;
  }

  private utf8Prefix(value: string, maximumBytes: number): string {
    if (maximumBytes <= 0) {
      return '';
    }
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length <= maximumBytes) {
      return value;
    }
    let end = maximumBytes;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) {
      end--;
    }
    return bytes.subarray(0, end).toString('utf8');
  }

  private executeFind(action: Extract<AgentAction, { type: 'find' }>): string {
    console.warn(chalk.yellow('[DEPRECATED] The `find` tool is deprecated. Use `find_grep` instead. Will be removed in v0.9.0.'));
    const mode = action.mode ?? (action.context && action.context > 0 ? 'context' : 'exact');
    const cacheKey = `find:${mode}:${action.query}:${action.path || ''}:${action.limit || ''}:${action.context || ''}:${action.window || ''}`;
    if (this.searchCache.has(cacheKey)) {
      return `[Cached] ${this.searchCache.get(cacheKey)}`;
    }

    this.recordExploration('search', action.query);

    if (mode === 'semantic') {
      const results = this.files.semanticSearch(action.query, {
        limit: action.limit,
        window: action.window,
        relativePath: action.path
      });
      if (!results.length) {
        this.cacheSearchResult(cacheKey, 'No matches found.');
        return 'No matches found.';
      }
      const result = results
        .map((hit) => `${chalk.cyan(hit.file)}\n${hit.snippet}`)
        .join('\n\n');
      this.cacheSearchResult(cacheKey, result);
      return result;
    }

    if (mode === 'context') {
      const result = this.files.searchWithContext(action.query, {
        limit: action.limit,
        context: action.context,
        relativePath: action.path
      });
      this.cacheSearchResult(cacheKey, result);
      return result;
    }

    const hits = this.files.search(action.query, action.path);
    const result = hits
      .slice(0, action.limit ?? 10)
      .map((hit) => `${hit.file}:${hit.line}: ${hit.text}`)
      .join('\n');
    this.cacheSearchResult(cacheKey, result);
    return result;
  }

  private async executeGlob(action: Extract<AgentAction, { type: 'glob' }>): Promise<string> {
    console.warn(chalk.yellow('[DEPRECATED] The `glob` tool is deprecated. Use `fff_find` instead. Will be removed in v0.9.0.'));
    const { resolveRipgrepCommand } = await import('../utils/ripgrep.js');
    const rgPath = resolveRipgrepCommand();

    const searchPath = action.path
      ? this.resolveWorkspacePath(action.path)
      : this.runtime.workspaceRoot;

    const limit = action.limit ?? 100;

    // Build rg args
    const args = ['--files'];

    // Add glob patterns
    const patterns = action.patterns ?? (action.pattern ? [action.pattern] : ['**/*']);
    for (const p of patterns) {
      args.push('--glob', p);
    }

    args.push(searchPath);

    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    try {
      const result = await execFileAsync(rgPath, args, {
        cwd: this.runtime.workspaceRoot,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });

      const files = result.stdout.trim().split('\n').filter(Boolean);

      if (files.length === 0) {
        return 'No files found matching the pattern.';
      }

      // Sort by modification time (most recent first) using stat
      const fse = (await import('fs-extra')).default;
      const withStats = await Promise.all(
        files.map(async (f) => {
          try {
            const stat = await fse.stat(f);
            return { file: f, mtime: stat.mtimeMs };
          } catch {
            return { file: f, mtime: 0 };
          }
        }),
      );
      withStats.sort((a, b) => b.mtime - a.mtime);

      const sorted = withStats.map((s) => s.file);
      const limited = sorted.slice(0, limit);
      const header = `Found ${files.length} file${files.length === 1 ? '' : 's'}${files.length > limit ? ` (showing first ${limit})` : ''}`;

      this.recordExploration('list', action.pattern ?? action.patterns?.join(', ') ?? '*');

      return `${header}\n${limited.join('\n')}`;
    } catch (error) {
      // rg exits with code 1 when no matches found
      const exitCode = (error as { code?: number | string })?.code;
      if (exitCode === 1 || exitCode === '1') {
        return 'No files found matching the pattern.';
      }
      throw error;
    }
  }

  private async executeFFFGrep(
    action: Extract<AgentAction, { type: 'find_grep' }>
  ): Promise<string> {
    const provider = await this.getFFFSearchProvider();
    try {
      return await provider.grep({
        query: action.query,
        path: action.path,
        exclude: action.exclude,
        caseSensitive: action.caseSensitive,
        beforeContext: action.beforeContext,
        afterContext: action.afterContext,
        classifyDefinitions: action.classifyDefinitions,
        limit: action.limit,
      });
    } finally {
      this.scheduleFFFSearchProviderCleanup();
    }
  }

  private async executeFFFFind(
    action: Extract<AgentAction, { type: 'fff_find' }>
  ): Promise<string> {
    const provider = await this.getFFFSearchProvider();
    try {
      return await provider.fileSearch({
        query: action.query,
        limit: action.limit,
      });
    } finally {
      this.scheduleFFFSearchProviderCleanup();
    }
  }

  private recordExploration(kind: ExplorationEvent['kind'], target?: string | null): void {
    if (!target) {
      return;
    }
    this.logExploration?.({ kind, target });
  }

  private async executeCustomCommand(
    action: Extract<AgentAction, { type: 'custom_command' }>,
    approvalHandled: boolean,
    signal?: AbortSignal,
    capture?: ToolOutcomeCapture,
  ): Promise<string> {
    const existing = await loadCustomCommand(action.name);
    const definition = existing ?? {
      name: action.name,
      command: action.command,
      args: action.args,
      description: action.description,
      dangerous: action.dangerous
    };

    // Validate command is present
    if (!definition.command || typeof definition.command !== 'string') {
      const output = `Error: custom_command "${action.name}" requires a "command" argument (string)`;
      return this.recordToolFailure(capture, 'validation', output, output);
    }

    if (!existing) {
      console.log(chalk.cyan(`Custom command: ${definition.name}`));
      console.log(chalk.gray(definition.description ?? 'No description provided.'));
      console.log(chalk.gray(`Command: ${definition.command} ${(definition.args ?? []).join(' ')}`));
      if (this.isDestructiveCommand(definition.command)) {
        console.log(chalk.red('Warning: command may be destructive.'));
      }
      if (!approvalHandled) {
        const answer = await this.confirmDangerousAction(
          'Add and run this custom command?',
          { tool: 'run_command', command: definition.command }
        );
        if (!answer) {
          return this.recordToolFailure(
            capture,
            'authorization',
            'Custom command rejected by user.',
            'Custom command rejected by user.',
          );
        }
      }
      await saveCustomCommand(definition);
    }

    const result = await runCommand(definition.command, definition.args ?? [], this.runtime.workspaceRoot, {
      signal,
    });
    const output = [`$ ${definition.command} ${(definition.args ?? []).join(' ')}`, result.stdout, result.stderr]
      .filter(Boolean)
      .join('\n');
    if (result.code !== 0) {
      return this.recordToolFailure(
        capture,
        'command',
        result.stderr.trim() || `Custom command exited with code ${result.code ?? 'unknown'}.`,
        output,
        result.code,
      );
    }
    return output;
  }

  private isDestructiveCommand(command: string): boolean {
    const lowered = command.toLowerCase();
    return lowered.includes('rm ') || lowered.includes('sudo ') || lowered.includes('dd ');
  }

  /**
   * Safely escape a value for shell interpolation
   * Uses single quotes which prevent all shell expansion except for single quotes themselves
   */
  private shellEscape(value: string): string {
    // Single-quote the value and escape any embedded single quotes
    // 'foo' -> 'foo'
    // foo'bar -> 'foo'"'"'bar'
    return "'" + value.replace(/'/g, "'\"'\"'") + "'";
  }

  private buildMetaToolCommand(
    metaTool: import('./toolsRegistry.js').MetaToolDefinition,
    args: Record<string, unknown>
  ): string {
    let command = metaTool.handler;

    // Extract all {{param}} placeholders
    const placeholderRegex = /\{\{(\w+)\}\}/g;
    let match: RegExpExecArray | null;

    while ((match = placeholderRegex.exec(metaTool.handler)) !== null) {
      const paramName = match[1];
      const value = args[paramName];

      if (value === undefined || value === null) {
        throw new Error(`Missing required parameter "${paramName}" for meta-tool "${metaTool.name}"`);
      }

      const safeValue = this.shellEscape(String(value));
      command = command.replace(new RegExp(`(["'])\\{\\{${paramName}\\}\\}\\1`, 'g'), safeValue);
      command = command.replace(new RegExp(`\\{\\{${paramName}\\}\\}`, 'g'), safeValue);
    }

    return command;
  }

  /**
   * Execute a dynamic meta-tool by substituting {{param}} placeholders
   */
  private async executeMetaTool(
    metaTool: import('./toolsRegistry.js').MetaToolDefinition,
    args: Record<string, unknown>,
    context?: ToolExecutionContext,
    capture?: ToolOutcomeCapture,
  ): Promise<string> {
    const command = this.buildMetaToolCommand(metaTool, args);

    console.log(chalk.cyan(`\n🔧 Running meta-tool: ${metaTool.name}`));
    console.log(chalk.gray(`   $ ${command}`));

    if (!context?.approvalHandled) {
      const permissionContext: PermissionContext = {
        tool: 'run_command',
        command,
        description: `Meta-tool ${metaTool.name}: ${metaTool.description}`,
      };
      const decision = this.permissionManager.checkPermission(permissionContext);
      if (getPermissionPolicyDisposition(decision) === 'deny') {
        const output = `Blocked: Cannot run meta-tool ${metaTool.name} (${decision.reason})`;
        return this.recordToolFailure(capture, 'authorization', output, output);
      }

      if (!decision.allowed) {
        const hookResult = await this.checkPermissionHook({
          tool: 'run_command',
          command,
          args,
        });

        if (hookResult.blocked) {
          const output = `Blocked: ${hookResult.reason}`;
          return this.recordToolFailure(capture, 'authorization', output, output);
        }

        if (hookResult.allowed !== undefined) {
          await this.permissionManager.recordDecision(permissionContext, hookResult.allowed);
          if (!hookResult.allowed) {
            const output = `Denied: ${hookResult.reason ?? `meta-tool ${metaTool.name}`}`;
            return this.recordToolFailure(capture, 'authorization', output, output);
          }
        } else {
          const confirmed = await this.confirmDangerousAction(
            `Run meta-tool ${metaTool.name}?`,
            { tool: 'run_command', command }
          );
          await this.permissionManager.recordDecision(permissionContext, confirmed);
          if (!confirmed) {
            const output = `Skipped running meta-tool ${metaTool.name}`;
            return this.recordToolFailure(capture, 'authorization', output, output);
          }
        }
      }
    }

    // Execute via shell (meta-tools expect shell syntax for piping, etc.)
    const result = await runCommand(command, [], this.runtime.workspaceRoot, {
      shell: true,
      timeout: 120_000,
      signal: context?.signal,
    });
    const stdout = this.truncateMetaToolOutput(result.stdout);
    const stderr = this.truncateMetaToolOutput(result.stderr);
    const output = [`$ ${command}`, stdout, stderr].filter(Boolean).join('\n');
    if (result.code !== 0) {
      return this.recordToolFailure(
        capture,
        'command',
        stderr.trim() || `Meta-tool exited with code ${result.code ?? 'unknown'}.`,
        output,
        result.code,
      );
    }
    return output;
  }

  private truncateMetaToolOutput(output: string): string {
    const limit = 200_000;
    if (output.length <= limit) {
      return output;
    }
    return `${output.slice(0, limit)}\n[meta-tool output truncated at ${limit} characters]`;
  }

  private applySearchReplaceBlocks(content: string, blocks: string): string {
    let result = content;

    // Try simple format first: SEARCH:...\nREPLACE:...
    // This is what some LLMs produce
    if (blocks.includes('SEARCH:') && blocks.includes('REPLACE:') && !blocks.includes('<<<<<<< SEARCH')) {
      const searchIdx = blocks.indexOf('SEARCH:');
      const replaceIdx = blocks.indexOf('REPLACE:');

      if (searchIdx !== -1 && replaceIdx !== -1 && replaceIdx > searchIdx) {
        const searchText = blocks.slice(searchIdx + 7, replaceIdx).trim();
        const replaceText = blocks.slice(replaceIdx + 8).trim();

        const idx = result.indexOf(searchText);
        if (idx === -1) {
          throw new Error(`SEARCH text not found: "${searchText.slice(0, 50)}..."`);
        }

        result = result.slice(0, idx) + replaceText + result.slice(idx + searchText.length);
        return result;
      }
    }

    // Git-style format: <<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE.
    // Markers count only as whole lines: a SEARCH or REPLACE text may hold
    // "=======" as content, and a git conflict holds git's own divider.
    const MARKERS = { search: '<<<<<<< SEARCH', div: '=======', replace: '>>>>>>> REPLACE' };
    let remaining = blocks;

    while (true) {
      const searchStarts = this.markerLinePositions(remaining, MARKERS.search);
      if (searchStarts.length === 0) {
        break;
      }
      const searchStart = searchStarts[0];
      const replaceStarts = this.markerLinePositions(
        remaining,
        MARKERS.replace,
        searchStart + MARKERS.search.length
      );
      const replaceEnd = replaceStarts.length > 0 ? replaceStarts[0] : -1;
      const divs =
        replaceEnd === -1
          ? []
          : this.markerLinePositions(
              remaining,
              MARKERS.div,
              searchStart + MARKERS.search.length,
              replaceEnd
            );

      if (replaceEnd === -1 || divs.length !== 1) {
        if (divs.length > 1) {
          throw new Error(
            'SEARCH/REPLACE block has more than one "=======" line, so the divider is ambiguous. ' +
              'A git merge conflict inside SEARCH is refused: rewrite the whole file with write_file instead of search_replace.'
          );
        }
        throw new Error('Malformed SEARCH/REPLACE block');
      }
      const divPos = divs[0];

      const searchText = remaining.slice(searchStart + MARKERS.search.length, divPos).replace(/^\n/, '').replace(/\n$/, '');
      const replaceText = remaining.slice(divPos + MARKERS.div.length, replaceEnd).replace(/^\n/, '').replace(/\n$/, '');

      const idx = result.indexOf(searchText);
      if (idx === -1) {
        throw new Error(`SEARCH text not found: "${searchText.slice(0, 50)}..."`);
      }

      result = result.slice(0, idx) + replaceText + result.slice(idx + searchText.length);
      remaining = remaining.slice(replaceEnd + MARKERS.replace.length);
    }

    return result;
  }

  /**
   * Positions where `marker` is a whole line of `text`, starting at or after
   * `from` and, when `to` is given, before it.
   */
  private markerLinePositions(text: string, marker: string, from = 0, to = text.length): number[] {
    const positions: number[] = [];
    let at = text.indexOf(marker, from);
    while (at !== -1 && at < to) {
      const startsLine = at === 0 || text[at - 1] === '\n';
      const endsLine = at + marker.length === text.length || text[at + marker.length] === '\n' || text.startsWith('\r\n', at + marker.length);
      if (startsLine && endsLine) {
        positions.push(at);
      }
      at = text.indexOf(marker, at + 1);
    }
    return positions;
  }

  /**
   * Escape special regex characters in a string
   */
  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Normalize text by converting common unicode variants to ASCII equivalents
   */
  private normalizeText(text: string): string {
    return text
      // Em-dash and en-dash to regular dash
      .replace(/[\u2014\u2013]/g, '-')
      // Smart quotes to regular quotes
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      // Ellipsis to three dots
      .replace(/\u2026/g, '...')
      // Non-breaking space to regular space
      .replace(/\u00A0/g, ' ')
      // Zero-width characters
      .replace(/[\u200B\u200C\u200D\uFEFF]/g, '');
  }

  /**
   * Extract the actual text from original content that matches a normalized position
   */
  private extractMatchingText(
    originalContent: string,
    normalizedContent: string,
    normalizedSearch: string,
    normalizedIndex: number
  ): string | null {
    // Map normalized index back to original index
    // This is tricky because normalization can change string lengths
    // We'll use a character-by-character mapping approach

    let origIdx = 0;
    let normIdx = 0;

    // Find the original start index
    while (normIdx < normalizedIndex && origIdx < originalContent.length) {
      const origChar = originalContent[origIdx];
      const normChar = this.normalizeText(origChar);
      origIdx++;
      normIdx += normChar.length;
    }

    const startIdx = origIdx;

    // Find the original end index
    const targetNormEnd = normalizedIndex + normalizedSearch.length;
    while (normIdx < targetNormEnd && origIdx < originalContent.length) {
      const origChar = originalContent[origIdx];
      const normChar = this.normalizeText(origChar);
      origIdx++;
      normIdx += normChar.length;
    }

    return originalContent.substring(startIdx, origIdx);
  }

  /**
   * Find text similar to the search string in the content
   * Uses a simple approach: look for lines that share significant words
   */
  private findSimilarText(content: string, search: string): string | null {
    // Extract significant words from search (3+ chars, not common words)
    const commonWords = new Set(['the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was', 'one', 'our', 'out']);
    const searchWords = search
      .toLowerCase()
      .split(/\s+/)
      .filter(w => w.length >= 3 && !commonWords.has(w))
      .slice(0, 5); // Limit to first 5 significant words

    if (searchWords.length === 0) return null;

    const lines = content.split('\n');
    let bestMatch: { line: string; originalLine: string; score: number } | null = null;

    for (const line of lines) {
      const lineLower = line.toLowerCase();
      let score = 0;

      for (const word of searchWords) {
        if (lineLower.includes(word)) {
          score++;
        }
      }

      // Also check for partial string match
      const searchStart = search.substring(0, Math.min(20, search.length)).toLowerCase();
      if (lineLower.includes(searchStart)) {
        score += 2;
      }

      if (score > 0 && (!bestMatch || score > bestMatch.score)) {
        // Store both trimmed (for display) and original (for replacement)
        bestMatch = { line: line.trim(), originalLine: line, score };
      }
    }

    // Return the original line (with indentation) for replacement
    return bestMatch && bestMatch.score >= 2 ? bestMatch.originalLine : null;
  }

  /**
   * Colorize raw git diff output with green for additions and red for removals
   */
  private colorizeGitDiff(diffOutput: string): string {
    const useTheme = isThemeInitialized();
    const theme = useTheme ? getTheme() : null;

    if (!diffOutput || diffOutput === 'No diff') {
      return theme ? theme.fg('muted', 'No changes') : chalk.gray('No changes');
    }

    const termWidth = process.stdout.columns || 100;
    const lines = diffOutput.split('\n');
    const colorizedLines: string[] = [];

    // Stats tracking
    let additions = 0;
    let deletions = 0;

    // Get theme colors if available
    const addedColor = theme?.getColor('diffAdded') || '#4caf50';
    const removedColor = theme?.getColor('diffRemoved') || '#f44336';
    const contextColor = theme?.getColor('diffContext') || '#9e9e9e';
    const accentColor = theme?.getColor('accent') || '#00bcd4';

    // Calculate dim background colors from theme
    const addedRgb = hexToRgb(addedColor);
    const removedRgb = hexToRgb(removedColor);
    const addBgR = addedRgb ? Math.floor(addedRgb.r * 0.15) : 30;
    const addBgG = addedRgb ? Math.floor(addedRgb.g * 0.2) : 50;
    const addBgB = addedRgb ? Math.floor(addedRgb.b * 0.15) : 30;
    const remBgR = removedRgb ? Math.floor(removedRgb.r * 0.25) : 60;
    const remBgG = removedRgb ? Math.floor(removedRgb.g * 0.15) : 30;
    const remBgB = removedRgb ? Math.floor(removedRgb.b * 0.15) : 30;

    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---')) {
        colorizedLines.push(chalk.bold(line));
      } else if (line.startsWith('@@')) {
        colorizedLines.push(chalk.hex(accentColor)(line));
      } else if (line.startsWith('+')) {
        additions++;
        const content = line.slice(1);
        const prefix = chalk.bgHex(addedColor).black(' + ');
        const lineContent = chalk.bgRgb(addBgR, addBgG, addBgB)(` ${content} `.padEnd(Math.max(termWidth - 5, content.length + 2)));
        colorizedLines.push(prefix + lineContent);
      } else if (line.startsWith('-')) {
        deletions++;
        const content = line.slice(1);
        const prefix = chalk.bgHex(removedColor).white(' - ');
        const lineContent = chalk.bgRgb(remBgR, remBgG, remBgB)(` ${content} `.padEnd(Math.max(termWidth - 5, content.length + 2)));
        colorizedLines.push(prefix + lineContent);
      } else if (line.startsWith('diff --git')) {
        colorizedLines.push(chalk.bold.hex(accentColor)(line));
      } else if (line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) {
        colorizedLines.push(chalk.hex(contextColor)(line));
      } else {
        colorizedLines.push(chalk.hex(contextColor)('   ') + line);
      }
    }

    // Add stats header
    const addText = additions === 1 ? '1 line' : `${additions} lines`;
    const delText = deletions === 1 ? '1 line' : `${deletions} lines`;
    const statsLine = chalk.hex(contextColor)(`  Added ${chalk.hex(addedColor)(addText)}, removed ${chalk.hex(removedColor)(delText)}\n`);

    return statsLine + colorizedLines.join('\n');
  }

  /**
   * Scan staged changes for secrets before commit
   * @returns Error message if blocked, undefined if safe to proceed
   */
  private async scanBeforeCommit(): Promise<string | undefined> {
    try {
      // Get staged diff
      const diff = execSync('git diff --cached', {
        cwd: this.runtime.workspaceRoot,
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024 // 10MB
      });

      if (!diff.trim()) {
        return undefined; // No staged changes
      }

      // Scan for secrets
      const result = this.securityScanner.scanDiff(diff);

      // Display results
      console.log(this.securityScanner.formatDisplay(result));

      // Block if high-severity secrets found
      if (this.securityScanner.shouldBlockCommit(result)) {
        return `[BLOCKED] Commit blocked: ${result.blockedCount} high-severity secret(s) detected. Remove secrets before committing.`;
      }

      return undefined; // Safe to proceed
    } catch {
      // If git command fails, proceed without blocking
      console.log(chalk.yellow('\n[WARN] Could not scan for secrets (git diff failed)'));
      return undefined;
    }
  }

  private showDiff(oldContent: string, newContent: string, filePath?: string): void {
    console.log(this.formatDiffPreview(oldContent, newContent, filePath));
    console.log();
  }

  private formatDiffPreview(oldContent: string, newContent: string, filePath?: string): string {
    const diff = diffLines(oldContent, newContent);
    const contextLines = 3;

    // Detect language for syntax highlighting
    const lang = filePath ? detectLanguage(filePath) : 'text';
    const shouldHighlight = lang !== 'text';

    // Check if theme is available
    const useTheme = isThemeInitialized();
    const theme = useTheme ? getTheme() : null;

    // Calculate stats
    let additions = 0;
    let deletions = 0;
    for (const part of diff) {
      const lineCount = part.value.split('\n').filter((l, i, a) => i < a.length - 1 || l !== '').length;
      if (part.added) additions += lineCount;
      else if (part.removed) deletions += lineCount;
    }

    const termWidth = process.stdout.columns || 100;

    // Header with stats using theme colors
    const addText = additions === 1 ? '1 line' : `${additions} lines`;
    const delText = deletions === 1 ? '1 line' : `${deletions} lines`;
    const outputLines: string[] = [];
    if (theme) {
      outputLines.push(theme.fg('muted', `  Added ${theme.fg('diffAdded', addText)}, removed ${theme.fg('diffRemoved', delText)}`));
    } else {
      outputLines.push(chalk.gray(`  Added ${chalk.green(addText)}, removed ${chalk.red(delText)}`));
    }

    interface DiffHunk {
      oldStart: number;
      newStart: number;
      changes: Array<{ line: string; type: 'add' | 'remove' | 'context'; oldNum?: number; newNum?: number }>;
    }

    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    let oldLineNum = 1;
    let newLineNum = 1;
    let contextBuffer: Array<{ line: string; oldNum: number; newNum: number }> = [];

    for (const part of diff) {
      const lines = part.value.split('\n').filter((line: string, idx: number, arr: string[]) => {
        return idx < arr.length - 1 || line !== '';
      });

      if (!part.added && !part.removed) {
        if (currentHunk) {
          const trailing = lines.slice(0, contextLines);
          for (const line of trailing) {
            currentHunk.changes.push({ line, type: 'context', oldNum: oldLineNum, newNum: newLineNum });
            oldLineNum++;
            newLineNum++;
          }

          if (lines.length > contextLines * 2) {
            hunks.push(currentHunk);
            currentHunk = null;
            const skipped = lines.length - trailing.length;
            oldLineNum += skipped - contextLines;
            newLineNum += skipped - contextLines;
            contextBuffer = lines.slice(-contextLines).map((line, i) => ({
              line,
              oldNum: oldLineNum + i,
              newNum: newLineNum + i
            }));
            oldLineNum += contextLines;
            newLineNum += contextLines;
          } else {
            for (let i = contextLines; i < lines.length; i++) {
              currentHunk.changes.push({ line: lines[i], type: 'context', oldNum: oldLineNum, newNum: newLineNum });
              oldLineNum++;
              newLineNum++;
            }
          }
        } else {
          contextBuffer = lines.slice(-contextLines).map((line, i) => ({
            line,
            oldNum: oldLineNum + lines.length - contextLines + i,
            newNum: newLineNum + lines.length - contextLines + i
          }));
          oldLineNum += lines.length;
          newLineNum += lines.length;
        }
      } else {
        if (!currentHunk) {
          currentHunk = {
            oldStart: contextBuffer.length > 0 ? contextBuffer[0].oldNum : oldLineNum,
            newStart: contextBuffer.length > 0 ? contextBuffer[0].newNum : newLineNum,
            changes: contextBuffer.map(c => ({ line: c.line, type: 'context' as const, oldNum: c.oldNum, newNum: c.newNum }))
          };
          contextBuffer = [];
        }

        if (part.added) {
          for (const line of lines) {
            currentHunk.changes.push({ line, type: 'add', newNum: newLineNum });
            newLineNum++;
          }
        } else {
          for (const line of lines) {
            currentHunk.changes.push({ line, type: 'remove', oldNum: oldLineNum });
            oldLineNum++;
          }
        }
      }
    }

    if (currentHunk) {
      hunks.push(currentHunk);
    }

    // Render hunks with syntax highlighting and background colors
    for (const hunk of hunks) {
      for (const change of hunk.changes) {
        const lineNum = change.type === 'add' ? change.newNum : change.oldNum;
        const lineNumStr = String(lineNum || 0).padStart(3);

        // Apply syntax highlighting to the line content
        const highlighted = shouldHighlight ? highlightLine(change.line, lang) : change.line;

        if (theme) {
          // Use theme colors
          const addedColor = theme.getColor('diffAdded');
          const removedColor = theme.getColor('diffRemoved');
          const contextColor = theme.getColor('diffContext');

          if (change.type === 'add') {
            // Green prefix + dim green background for content
            const addedRgb = hexToRgb(addedColor);
            const bgR = addedRgb ? Math.floor(addedRgb.r * 0.15) : 30;
            const bgG = addedRgb ? Math.floor(addedRgb.g * 0.2) : 50;
            const bgB = addedRgb ? Math.floor(addedRgb.b * 0.15) : 30;
            const prefix = chalk.bgHex(addedColor).black(` ${lineNumStr} + `);
            const content = chalk.bgRgb(bgR, bgG, bgB)(` ${highlighted} `.padEnd(Math.max(termWidth - 10, change.line.length + 2)));
            outputLines.push(prefix + content);
          } else if (change.type === 'remove') {
            // Red prefix + dim red background for content
            const removedRgb = hexToRgb(removedColor);
            const bgR = removedRgb ? Math.floor(removedRgb.r * 0.25) : 60;
            const bgG = removedRgb ? Math.floor(removedRgb.g * 0.15) : 30;
            const bgB = removedRgb ? Math.floor(removedRgb.b * 0.15) : 30;
            const prefix = chalk.bgHex(removedColor).white(` ${lineNumStr} - `);
            const content = chalk.bgRgb(bgR, bgG, bgB)(` ${highlighted} `.padEnd(Math.max(termWidth - 10, change.line.length + 2)));
            outputLines.push(prefix + content);
          } else {
            // Context lines
            outputLines.push(chalk.hex(contextColor)(` ${lineNumStr}   `) + ` ${highlighted}`);
          }
        } else {
          // Fallback to hardcoded chalk colors
          if (change.type === 'add') {
            const prefix = chalk.bgGreen.black(` ${lineNumStr} + `);
            const content = chalk.bgRgb(30, 50, 30)(` ${highlighted} `.padEnd(Math.max(termWidth - 10, change.line.length + 2)));
            outputLines.push(prefix + content);
          } else if (change.type === 'remove') {
            const prefix = chalk.bgRed.white(` ${lineNumStr} - `);
            const content = chalk.bgRgb(60, 30, 30)(` ${highlighted} `.padEnd(Math.max(termWidth - 10, change.line.length + 2)));
            outputLines.push(prefix + content);
          } else {
            outputLines.push(chalk.gray(` ${lineNumStr}   `) + ` ${highlighted}`);
          }
        }
      }
    }

    return outputLines.join('\n');
  }

  private async activateGoal(result: GoalMutationResult): Promise<void> {
    if (result.ok && result.goal?.status === 'active' && !result.queued?.length) {
      await this.onGoalActivated?.(result.goal);
    }
  }

  private async emitGoalWrittenCompleted(result: {
    ok: boolean;
    goal?: { goalId?: string; objective?: string } | null;
  }, source: string): Promise<void> {
    const objective = result.goal?.objective;
    if (!result.ok || !objective) {
      return;
    }

    await this.onGoalWrittenCompleted?.({
      goalId: result.goal?.goalId,
      goalObjective: objective,
      goalSource: source,
    });
  }
}

function formatGoalToolResult(result: {
  ok: boolean;
  completionPending?: boolean;
  storageWarning?: string;
  message?: string;
  goal: unknown;
  queue: unknown[];
  queued?: unknown[];
  queueError?: string;
  started?: unknown;
  completed?: unknown;
  completedRun?: unknown[];
  abandoned?: unknown;
  dequeued?: unknown;
  removed?: unknown;
  telemetry?: unknown;
}): string {
  return JSON.stringify({
    ok: result.ok,
    completionPending: result.completionPending,
    storageWarning: result.storageWarning,
    message: result.message,
    goal: result.goal,
    queue: result.queue,
    queued: result.queued,
    queueError: result.queueError,
    started: result.started,
    completed: result.completed,
    completedRun: result.completedRun,
    abandoned: result.abandoned,
    dequeued: result.dequeued,
    removed: result.removed,
    telemetry: result.telemetry,
  }, null, 2);
}
