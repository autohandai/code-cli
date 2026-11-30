/**
 * Hook Manager - Executes lifecycle hooks based on config
 * @license Apache-2.0
 */
import { buildAutohandChildProcessEnv } from '../utils/childProcessEnv.js';
import type { ChildProcess } from 'node:child_process';
import { spawnCoordinatedProcess, waitForProcessPublication } from '../session/peers/CommandCoordinationGate.js';
import { matchesImportedHook, importedHookInput, importedHookEnvironment, importedHookResponse } from './ImportedHookAdapter.js';
import { HOOK_EVENTS, canonicalHookEvent, hookIdentifier } from './hookEvents.js';
import { legacyHookMatches, normalizeHooksSettings, renderHookCommandTemplate, resolveHookEvents } from './legacyHookEvents.js';
import { minimatch } from 'minimatch';
import type { HooksSettings, HookDefinition, HookEvent, HookFilter, HookResponse, HookEventName, TurnOutcome } from '../types.js';
import type { ExtensionRuntimeHook } from '../extensions/ExtensionRuntimeHost.js';

/** Context passed to hooks via environment variables and JSON stdin */
export interface HookContext {
  programStatus?: import('./agent/AgentProgramStatus.js').ProgramStatusReport;
  /** Event that triggered the hook */
  event: HookEvent;
  previousMode?: string;
  mode?: string;
  /** Workspace root path */
  workspace: string;
  /** Session ID */
  sessionId?: string;
  /** Tool name (for tool events) */
  tool?: string;
  /** Tool call ID */
  toolCallId?: string;
  /** For a call made by a `run_tool_script` script: the id of that script's tool call. */
  parentToolCallId?: string;
  computerUseId?: string;
  computerUseAction?: string;
  computerUseStatus?: 'running' | 'done' | 'unverified' | 'failed' | 'cancelled' | 'finished';
  /** JSON-encoded tool args */
  args?: Record<string, unknown>;
  /** Tool success status (for post-tool) */
  success?: boolean;
  /** The tool was stopped by the user or host (for post-tool); `success` is false but nothing failed. */
  interrupted?: boolean;
  /** Tool output (for post-tool) */
  output?: string;
  /** Duration in ms (for post-tool, stop, session-end) */
  duration?: number;
  /** File path (for file-modified) */
  path?: string;
  /** Change type (for file-modified) */
  changeType?: 'create' | 'modify' | 'delete';
  /** User instruction (for pre-prompt) */
  instruction?: string;
  /** Mentioned files (for pre-prompt) */
  mentionedFiles?: string[];
  /** Tokens used (for stop) */
  tokensUsed?: number;
  /** Whether tokensUsed is actual provider-reported usage or unavailable */
  tokensUsageStatus?: 'actual' | 'unavailable';
  /** Tool calls count (for stop) */
  toolCallsCount?: number;
  /** Error message (for session-error, rate-limit) */
  error?: string;
  /** Error code (for session-error, rate-limit) */
  errorCode?: string;

  // Rate limit hooks
  /** Provider-advertised retry delay in ms (for rate-limit) */
  retryAfterMs?: number;
  /** HTTP status that produced the rate limit (for rate-limit) */
  httpStatus?: number;
  /** Model that was rate limited (for rate-limit) */
  model?: string;
  /** Provider that reported the rate limit (for rate-limit) */
  provider?: string;

  // Session hooks
  /** Session type for session-start (startup, resume, clear) */
  sessionType?: 'startup' | 'resume' | 'clear';
  /** Session end reason */
  sessionEndReason?: 'quit' | 'clear' | 'exit' | 'error';

  // Stop hooks
  /** Tool calls in this turn (for stop) */
  toolCallsInTurn?: number;
  /** Turn duration ms (for stop) */
  turnDuration?: number;
  /** How the turn ended (for stop). An interrupted turn is not a failed one. */
  turnOutcome?: TurnOutcome;

  // Subagent hooks
  /** Subagent task ID (for subagent-stop) */
  subagentId?: string;
  /** Subagent name (for subagent-stop) */
  subagentName?: string;
  /** Subagent type (for subagent-stop) */
  subagentType?: string;
  /** Subagent success status (for subagent-stop) */
  subagentSuccess?: boolean;
  /** Subagent error message (for subagent-stop) */
  subagentError?: string;
  /** Subagent duration ms (for subagent-stop) */
  subagentDuration?: number;
  subagentParentId?: string;
  subagentSource?: string;
  subagentStatus?: string;
  subagentReason?: 'iteration_limit';
  subagentWorkspace?: string;
  subagentTask?: string;
  subagentActivity?: string;
  subagentMessage?: string;

  // Lane hooks (cli_lanes)
  /** Lane run id, the same id its agent run has */
  laneId?: string;
  laneName?: string;
  laneDescription?: string;
  /** Agent the lane runs as */
  laneAgent?: string;
  /** running, completed, partial, failed or cancelled */
  laneStatus?: string;
  laneElapsedMs?: number;
  laneTokens?: number;
  /** The message, for lane-message */
  laneMessage?: string;
  /** to_lane (from the user in main) or to_main (from the lane), for lane-message */
  laneMessageDirection?: 'to_lane' | 'to_main';

  // Permission hooks
  /** Permission type (for permission-request) */
  permissionType?: string;
  /** Shell command associated with a permission request */
  command?: string;

  // Notification hooks
  /** Notification type (for notification) */
  notificationType?: string;
  /** Notification message (for notification) */
  notificationMessage?: string;

  // Context lifecycle hooks
  /** Number of messages removed during context compaction */
  croppedCount?: number;
  /** Summary produced by context compaction */
  summary?: string;
  /** Raw context usage ratio (for example, 0.8 means 80%) */
  usagePercent?: number;
  /** Machine-readable context compaction reason */
  reason?: string;
  /** Token count before overflow recovery */
  tokensBefore?: number;
  /** Token count after overflow recovery */
  tokensAfter?: number;
  /** Tokens remaining in the safe context window */
  remainingTokens?: number;

  // Auto-mode hooks
  /** Auto-mode session ID */
  automodeSessionId?: string;
  /** Auto-mode prompt/task */
  automodePrompt?: string;
  /** Auto-mode current iteration */
  automodeIteration?: number;
  /** Auto-mode max iterations */
  automodeMaxIterations?: number;
  /** Auto-mode actions in current iteration */
  automodeActions?: string[];
  /** Auto-mode files created */
  automodeFilesCreated?: number;
  /** Auto-mode files modified */
  automodeFilesModified?: number;
  /** Auto-mode cancel reason */
  automodeCancelReason?: string;
  /** Auto-mode checkpoint commit hash */
  automodeCheckpointCommit?: string;
  /** Auto-mode total cost */
  automodeTotalCost?: number;

  // Auto-research hooks
  /** Auto-research goal or objective text */
  autoresearchGoal?: string;
  /** Whether auto-research is active after the event */
  autoresearchActive?: boolean;
  /** Auto-research completed iteration count */
  autoresearchIteration?: number;
  /** Auto-research maximum iteration count */
  autoresearchMaxIterations?: number;
  /** Auto-research slash subcommand that triggered the event */
  autoresearchSubcommand?: string;
  /** Immutable auto-research ledger attempt id */
  autoresearchAttemptId?: string;
  /** Deterministic decision outcome for the attempt */
  autoresearchDecision?: string;

  // Multi-directory support
  /** Additional workspace directories (from --add-dir or /add-dir) */
  additionalWorkspaces?: string[];

  // Review hooks
  /** Review target path (for review events) */
  reviewPath?: string;
  /** Review scope (for review events) */
  reviewScope?: string;
  /** Review instructions/focus (for review events) */
  reviewInstructions?: string;
  /** Review error message (for review:failed) */
  reviewError?: string;
  /** Review kind selected by the caller */
  reviewKind?: string;
  /** Report audience selected by the caller */
  reviewAudience?: string;
  /** Report format selected by the caller */
  reviewFormat?: string;
  /** Surface that executed the review */
  reviewSurface?: string;
  /** Current review lifecycle status */
  reviewStatus?: string;
  /** Git comparison base, when provided */
  reviewBase?: string;
  /** Git comparison head, when provided */
  reviewHead?: string;

  // Goal hooks
  /** Goal ID (for goal-written:completed) */
  goalId?: string;
  /** Goal objective text (for goal-written:completed) */
  goalObjective?: string;
  /** Source that created the goal (for goal-written:completed) */
  goalSource?: string;

  // Team hooks
  /** Team name (for team events) */
  teamName?: string;
  /** Teammate name (for teammate events) */
  teammateName?: string;
  /** Teammate agent definition name (for teammate events) */
  teammateAgentName?: string;
  /** Teammate process ID (for teammate events) */
  teammatePid?: number;
  /** Team task ID (for task events) */
  teamTaskId?: string;
  /** Team task owner (for task events) */
  teamTaskOwner?: string;
  /** Team task result (for task-completed) */
  teamTaskResult?: string;
  /** Total team members (for team events) */
  teamMemberCount?: number;
  /** Completed tasks count (for team task/idle/shutdown events) */
  teamTasksCompleted?: number;
  /** Total tasks count (for team task/idle/shutdown events) */
  teamTasksTotal?: number;
}

/** Result of hook execution */
export interface HookExecutionResult {
  hook: HookDefinition;
  success: boolean;
  /** Whether execution was cancelled through an AbortSignal. */
  aborted?: boolean;
  stdout?: string;
  stderr?: string;
  error?: string;
  duration: number;
  /** Exit code from the process */
  exitCode?: number;
  /** Whether this was a blocking error (exit code 2) */
  blockingError?: boolean;
  /** Parsed JSON response from stdout (for control flow) */
  response?: HookResponse;
}

/** Options for HookManager constructor */
export interface HookManagerOptions {
  settings?: HooksSettings;
  workspaceRoot: string;
  /** Callback to persist settings to config */
  onPersist?: () => Promise<void>;
  /** Optional logger for hook output */
  onHookOutput?: (result: HookExecutionResult) => void;
}

/** Per-execution lifecycle controls for hooks. */
export interface HookExecutionOptions {
  signal?: AbortSignal;
  /** Grace period between SIGTERM and SIGKILL. */
  killGracePeriodMs?: number;
}

/** Failure-isolated observer for every requested hook lifecycle event. */
export type HookLifecycleListener = (context: Readonly<HookContext>) => void;

/** Default timeout for hooks (5 seconds) */
const DEFAULT_HOOK_TIMEOUT = 5000;
const DEFAULT_KILL_GRACE_PERIOD_MS = 1000;

export class HookManager {
  private settings: HooksSettings;
  private workspaceRoot: string;
  private onPersist?: () => Promise<void>;
  private onHookOutput?: (result: HookExecutionResult) => void;
  private lifecycleListeners = new Set<HookLifecycleListener>();
  private initialized = false;
  private extensionHooks: ExtensionRuntimeHook[] = [];
  private scopedRuntimeHooks: readonly ExtensionRuntimeHook[] | null = null;

  constructor(options: HookManagerOptions) {
    this.settings = normalizeHooksSettings(options.settings) ?? { enabled: true, hooks: [] };
    this.workspaceRoot = options.workspaceRoot;
    this.onPersist = options.onPersist;
    this.onHookOutput = options.onHookOutput;
  }

  setWorkspaceRoot(workspaceRoot: string): void {
    this.workspaceRoot = workspaceRoot;
  }

  /**
   * Observe lifecycle events independently of user hook configuration.
   * Returns a disposer so protocol adapters can detach during shutdown.
   */
  subscribeLifecycle(listener: HookLifecycleListener): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  private notifyLifecycle(context: HookContext): void {
    for (const listener of this.lifecycleListeners) {
      try {
        listener(context);
      } catch {
        // Protocol observers must never change hook execution semantics.
      }
    }
  }

  /**
   * Initialize hooks - set up default hooks if none exist
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    // If no hooks configured, set up all defaults
    if (!this.settings.hooks || this.settings.hooks.length === 0) {
      await this.installDefaultHooks();
    } else {
      // Merge any missing default hooks with existing ones
      await this.mergeDefaultHooks();
    }

    // Ensure all hook scripts exist
    await this.ensureHookScripts();
  }

  /**
   * Install default hooks (disabled by default)
   */
  private async installDefaultHooks(): Promise<void> {
    try {
      const { DEFAULT_HOOKS, SMART_COMMIT_HOOK } = await import('./defaultHooks.js');
      this.settings.hooks = [...DEFAULT_HOOKS, SMART_COMMIT_HOOK];
      if (this.onPersist) {
        await this.onPersist();
      }
    } catch {
      // Ignore errors - defaults are optional
    }
  }

  /**
   * Get a unique identifier for a hook (used for deduplication)
   * Uses script filename for script-based hooks, or event+description for inline commands
   */
  private getHookIdentifier(hook: HookDefinition): string {
    return hookIdentifier(hook);
  }

  /**
   * Merge any missing default hooks with existing user hooks
   * This ensures new built-in hooks are added when upgrading
   */
  private async mergeDefaultHooks(): Promise<void> {
    try {
      const { DEFAULT_HOOKS, SMART_COMMIT_HOOK } = await import('./defaultHooks.js');
      const allDefaults = [...DEFAULT_HOOKS, SMART_COMMIT_HOOK];
      const existingHooks = this.settings.hooks ?? [];

      // Find hooks that don't exist yet (using stable identifiers)
      const existingIds = new Set(existingHooks.map(h => this.getHookIdentifier(h)));
      const missingHooks = allDefaults.filter(h => !existingIds.has(this.getHookIdentifier(h)));

      if (missingHooks.length > 0) {
        // Add missing hooks (disabled by default)
        this.settings.hooks = [...existingHooks, ...missingHooks];
        if (this.onPersist) {
          await this.onPersist();
        }
      }
    } catch (error) {
      // Log error for debugging but don't fail
      console.error('[hooks] Failed to merge default hooks:', error);
    }
  }

  /**
   * Ensure all hook scripts exist in ~/.autohand/hooks/
   * Installs bundled scripts for built-in hooks
   * On Windows, also creates PowerShell (.ps1) versions
   */
  private async ensureHookScripts(): Promise<void> {
    try {
      const fs = await import('fs-extra');
      const path = await import('path');
      const os = await import('os');

      const hooksDir = path.join(os.homedir(), '.autohand', 'hooks');
      const isWindows = os.platform() === 'win32';

      // Create hooks directory if needed
      await fs.ensureDir(hooksDir);

      // Import all hook scripts (bash versions)
      const { HOOK_SCRIPTS, HOOK_SCRIPTS_WINDOWS } = await import('./defaultHooks.js');

      // Install bash scripts (for Mac/Linux, and WSL on Windows)
      for (const [scriptName, scriptContent] of Object.entries(HOOK_SCRIPTS)) {
        const scriptPath = path.join(hooksDir, scriptName);

        // Only create if doesn't exist (don't overwrite user modifications)
        if (!await fs.pathExists(scriptPath)) {
          await fs.writeFile(scriptPath, scriptContent as string, { mode: 0o755 });
        }
      }

      // On Windows, also install PowerShell versions
      if (isWindows && HOOK_SCRIPTS_WINDOWS) {
        for (const [scriptName, scriptContent] of Object.entries(HOOK_SCRIPTS_WINDOWS)) {
          const scriptPath = path.join(hooksDir, scriptName);

          if (!await fs.pathExists(scriptPath)) {
            await fs.writeFile(scriptPath, scriptContent as string);
          }
        }
      }
    } catch (error) {
      // Log error for debugging but don't fail initialization
      // This is non-critical - hooks will still work with inline commands
      if (process.env.DEBUG || process.env.AUTOHAND_DEBUG) {
        console.error('[hooks] Failed to install hook scripts:', error);
      }
    }
  }

  /**
   * Check if hooks are globally enabled
   */
  isEnabled(): boolean {
    return this.settings.enabled !== false;
  }

  /**
   * Get all registered hooks
   */
  getHooks(): HookDefinition[] {
    return this.settings.hooks ?? [];
  }

  setExtensionHooks(hooks: ExtensionRuntimeHook[]): void {
    this.extensionHooks = [...hooks];
  }

  getExtensionHooks(): ExtensionRuntimeHook[] {
    return [...this.extensionHooks];
  }

  addScopedRuntimeHooks(hooks: readonly ExtensionRuntimeHook[]): () => void {
    if (this.scopedRuntimeHooks !== null) throw new Error('A runtime hook scope is already active.');
    if (hooks.length > 100) throw new Error('A runtime hook scope supports at most 100 hooks.');
    const scope = hooks.map(hook => ({ ...hook }));
    this.scopedRuntimeHooks = scope;
    return () => {
      if (this.scopedRuntimeHooks === scope) this.scopedRuntimeHooks = null;
    };
  }

  /**
   * Get current settings
   */
  getSettings(): HooksSettings {
    return { ...this.settings };
  }

  /**
   * Update settings
   */
  async updateSettings(settings: Partial<HooksSettings>): Promise<void> {
    const previous = this.settings;
    this.settings = { ...this.settings, ...settings };
    try {
      await this.onPersist?.();
    } catch (error) {
      this.settings = previous;
      throw error;
    }
  }

  /**
   * Replace the in-memory settings with a freshly merged set without
   * persisting; the caller already wrote the file that changed.
   */
  replaceSettings(settings: HooksSettings): void {
    this.settings = normalizeHooksSettings(settings) ?? { enabled: true, hooks: [] };
  }

  /**
   * Add a new hook
   */
  async addHook(hook: HookDefinition): Promise<void> {
    const previous = this.settings;
    this.settings = { ...previous, hooks: [...(previous.hooks ?? []), { ...hook, enabled: hook.enabled !== false }] };
    try {
      await this.onPersist?.();
    } catch (error) {
      this.settings = previous;
      throw error;
    }
  }

  /**
   * Remove a hook by index within its event type
   */
  async removeHook(event: HookEventName, index: number): Promise<boolean> {
    const hooks = this.settings.hooks ?? [];
    const eventHooks = hooks.filter(h => h.event === event);

    if (index < 0 || index >= eventHooks.length) {
      return false;
    }

    const hookToRemove = eventHooks[index];
    const globalIndex = hooks.indexOf(hookToRemove);

    if (globalIndex !== -1) {
      hooks.splice(globalIndex, 1);
      this.settings.hooks = hooks;
      if (this.onPersist) {
        await this.onPersist();
      }
      return true;
    }
    return false;
  }

  /**
   * Toggle a hook's enabled status
   */
  async toggleHook(event: HookEventName, index: number): Promise<boolean> {
    const hooks = this.settings.hooks ?? [];
    const eventHooks = hooks.filter(h => h.event === event);

    if (index < 0 || index >= eventHooks.length) {
      return false;
    }

    return this.setHookEnabled(event, index, eventHooks[index].enabled === false);
  }

  async setHookEnabled(event: HookEventName, index: number, enabled: boolean): Promise<boolean> {
    const hooks = this.settings.hooks ?? [];
    const hook = hooks.filter(candidate => candidate.event === event)[index];
    if (!Number.isInteger(index) || index < 0 || !hook) return false;
    if ((hook.enabled !== false) === enabled) return true;
    await this.updateSettings({ hooks: hooks.map(candidate => candidate === hook ? { ...candidate, enabled } : candidate) });
    return true;
  }

  /**
   * Check if a hook's filter matches the context
   */
  private matchesFilter(filter: HookFilter | undefined, context: HookContext): boolean {
    if (!filter) return true;

    // Check tool filter
    if (filter.tool && filter.tool.length > 0) {
      if (!context.tool || !filter.tool.includes(context.tool)) {
        return false;
      }
    }

    // Check path filter (glob patterns)
    if (filter.path && filter.path.length > 0) {
      if (!context.path) return false;
      const matches = filter.path.some(pattern => minimatch(context.path!, pattern));
      if (!matches) return false;
    }

    return true;
  }

  /**
   * Check if a hook's regex matcher matches the context
   * Matchers apply to tool names, notification types, session types, etc.
   */
  private matchesMatcher(hook: HookDefinition, context: HookContext): boolean {
    if (!hook.matcher) return true;

    // Determine what value to match based on event type
    let value = '';
    switch (hook.event) {
      case 'pre-tool':
      case 'post-tool':
      case 'computer-use-start':
      case 'computer-use-progress':
      case 'computer-use-error':
      case 'permission-request':
        value = context.tool ?? '';
        break;
      case 'computer-use-stop':
        value = context.computerUseStatus ?? '';
        break;
      case 'notification':
        value = context.notificationType ?? '';
        break;
      case 'session-start':
        value = context.sessionType ?? '';
        break;
      case 'session-end':
        value = context.sessionEndReason ?? '';
        break;
      case 'subagent-start':
      case 'subagent-progress':
      case 'subagent-message':
      case 'subagent-cancel-requested':
      case 'subagent-stop':
        value = context.subagentType ?? '';
        break;
      case 'lane-open':
      case 'lane-message':
      case 'lane-cancel-requested':
      case 'lane-stop':
        value = context.laneName ?? '';
        break;
      case 'automode:start':
      case 'automode:iteration':
      case 'automode:checkpoint':
      case 'automode:pause':
      case 'automode:resume':
      case 'automode:cancel':
      case 'automode:complete':
      case 'automode:error':
        value = [
          context.automodePrompt,
          context.automodeCancelReason,
          context.automodeCheckpointCommit,
          context.automodeIteration,
        ].filter((part) => part !== undefined && part !== null).join(' ');
        break;
      case 'autoresearch:start':
      case 'autoresearch:pause':
      case 'autoresearch:init':
      case 'autoresearch:before':
      case 'autoresearch:run':
      case 'autoresearch:after':
      case 'autoresearch:log':
      case 'autoresearch:decision':
      case 'autoresearch:replay':
      case 'autoresearch:rescore':
      case 'autoresearch:prune':
      case 'autoresearch:complete':
      case 'autoresearch:error':
        value = [
          context.autoresearchGoal,
          context.autoresearchSubcommand,
          context.autoresearchAttemptId,
          context.autoresearchDecision,
          context.tool,
          formatMatcherArgs(context.args),
          context.error,
        ].filter((part) => part !== undefined && part !== null).join(' ');
        break;
      case 'review:start':
      case 'review:end':
      case 'review:paused':
      case 'review:failed':
      case 'review:completed':
        value = [
          context.reviewPath,
          context.reviewScope,
          context.reviewInstructions,
          context.reviewError,
          context.reviewKind,
          context.reviewAudience,
          context.reviewFormat,
          context.reviewSurface,
          context.reviewStatus,
          context.reviewBase,
          context.reviewHead,
        ].filter((part) => part !== undefined && part !== null).join(' ');
        break;
      case 'goal-written:completed':
        value = [context.goalObjective, context.goalSource]
          .filter((part) => part !== undefined && part !== null)
          .join(' ');
        break;
      case 'team-created':
      case 'team-shutdown':
        value = context.teamName ?? '';
        break;
      case 'teammate-spawned':
      case 'teammate-idle':
        value = [context.teamName, context.teammateName, context.teammateAgentName]
          .filter((part) => part !== undefined && part !== null)
          .join(' ');
        break;
      case 'task-assigned':
      case 'task-completed':
        value = [context.teamTaskId, context.teamTaskOwner, context.teamTaskResult]
          .filter((part) => part !== undefined && part !== null)
          .join(' ');
        break;
      default:
        return true; // No matcher for other events
    }

    try {
      return new RegExp(hook.matcher).test(value);
    } catch {
      // Invalid regex - don't match
      return false;
    }
  }

  /**
   * Build environment variables from hook context
   */
  private buildEnvironment(context: HookContext): Record<string, string> {
    // Hooks inherit the same child environment as shell tools, so the
    // shell.env policy applies here too.
    const env: Record<string, string> = {
      ...(buildAutohandChildProcessEnv() as Record<string, string>),
      HOOK_EVENT: context.event,
      HOOK_WORKSPACE: context.workspace,
    };

    if (context.previousMode) env.HOOK_PREVIOUS_MODE = context.previousMode;
    if (context.mode) env.HOOK_MODE = context.mode;

    // Session info
    if (context.sessionId) env.HOOK_SESSION_ID = context.sessionId;

    // Tool hooks
    if (context.tool) env.HOOK_TOOL = context.tool;
    if (context.toolCallId) env.HOOK_TOOL_CALL_ID = context.toolCallId;
    if (context.parentToolCallId) env.HOOK_PARENT_TOOL_CALL_ID = context.parentToolCallId;
    if (context.computerUseId) env.HOOK_COMPUTER_USE_ID = context.computerUseId;
    if (context.computerUseAction) env.HOOK_COMPUTER_USE_ACTION = context.computerUseAction;
    if (context.computerUseStatus) env.HOOK_COMPUTER_USE_STATUS = context.computerUseStatus;
    if (context.args) env.HOOK_ARGS = JSON.stringify(context.args);
    if (context.success !== undefined) env.HOOK_SUCCESS = String(context.success);
    if (context.interrupted) env.HOOK_INTERRUPTED = 'true';
    if (context.output) env.HOOK_OUTPUT = context.output;
    if (context.duration !== undefined) env.HOOK_DURATION = String(context.duration);

    // File hooks
    if (context.path) env.HOOK_PATH = context.path;
    if (context.changeType) env.HOOK_CHANGE_TYPE = context.changeType;

    // Prompt hooks
    if (context.instruction) env.HOOK_INSTRUCTION = context.instruction;
    if (context.mentionedFiles) env.HOOK_MENTIONED_FILES = JSON.stringify(context.mentionedFiles);

    // Stop/response hooks
    if (context.tokensUsed !== undefined) env.HOOK_TOKENS = String(context.tokensUsed);
    if (context.tokensUsageStatus !== undefined) env.HOOK_TOKENS_USAGE_STATUS = context.tokensUsageStatus;
    if (context.toolCallsCount !== undefined) env.HOOK_TOOL_CALLS_COUNT = String(context.toolCallsCount);
    if (context.toolCallsInTurn !== undefined) env.HOOK_TURN_TOOL_CALLS = String(context.toolCallsInTurn);
    if (context.turnDuration !== undefined) env.HOOK_TURN_DURATION = String(context.turnDuration);
    if (context.turnOutcome !== undefined) env.HOOK_TURN_OUTCOME = context.turnOutcome;

    // Error hooks
    if (context.error) env.HOOK_ERROR = context.error;
    if (context.errorCode) env.HOOK_ERROR_CODE = context.errorCode;

    // Rate limit hooks
    if (context.retryAfterMs !== undefined) env.HOOK_RETRY_AFTER_MS = String(context.retryAfterMs);
    if (context.httpStatus !== undefined) env.HOOK_HTTP_STATUS = String(context.httpStatus);
    if (context.model) env.HOOK_MODEL = context.model;
    if (context.provider) env.HOOK_PROVIDER = context.provider;

    // Session start/end hooks
    if (context.sessionType) env.HOOK_SESSION_TYPE = context.sessionType;
    if (context.sessionEndReason) env.HOOK_SESSION_END_REASON = context.sessionEndReason;

    // Subagent hooks
    if (context.subagentId) env.HOOK_SUBAGENT_ID = context.subagentId;
    if (context.subagentName) env.HOOK_SUBAGENT_NAME = context.subagentName;
    if (context.subagentType) env.HOOK_SUBAGENT_TYPE = context.subagentType;
    if (context.subagentParentId) env.HOOK_SUBAGENT_PARENT_ID = context.subagentParentId;
    if (context.subagentSource) env.HOOK_SUBAGENT_SOURCE = context.subagentSource;
    if (context.subagentStatus) env.HOOK_SUBAGENT_STATUS = context.subagentStatus;
    if (context.subagentWorkspace) env.HOOK_SUBAGENT_WORKSPACE = context.subagentWorkspace;
    if (context.subagentActivity) env.HOOK_SUBAGENT_ACTIVITY = context.subagentActivity;
    if (context.subagentSuccess !== undefined) env.HOOK_SUBAGENT_SUCCESS = String(context.subagentSuccess);
    if (context.subagentDuration !== undefined) env.HOOK_SUBAGENT_DURATION = String(context.subagentDuration);
    if (context.subagentError !== undefined) env.HOOK_SUBAGENT_ERROR = context.subagentError.slice(0, 4_000);

    // Lane hooks
    if (context.laneId) env.HOOK_LANE_ID = context.laneId;
    if (context.laneName) env.HOOK_LANE_NAME = context.laneName;
    if (context.laneDescription) env.HOOK_LANE_DESCRIPTION = context.laneDescription;
    if (context.laneAgent) env.HOOK_LANE_AGENT = context.laneAgent;
    if (context.laneStatus) env.HOOK_LANE_STATUS = context.laneStatus;
    if (context.laneElapsedMs !== undefined) env.HOOK_LANE_ELAPSED_MS = String(context.laneElapsedMs);
    if (context.laneTokens !== undefined) env.HOOK_LANE_TOKENS = String(context.laneTokens);
    if (context.laneMessage !== undefined) env.HOOK_LANE_MESSAGE = context.laneMessage.slice(0, 8_000);
    if (context.laneMessageDirection) env.HOOK_LANE_MESSAGE_DIRECTION = context.laneMessageDirection;

    // Permission hooks
    if (context.permissionType) env.HOOK_PERMISSION_TYPE = context.permissionType;

    // Notification hooks
    if (context.notificationType) env.HOOK_NOTIFICATION_TYPE = context.notificationType;
    if (context.notificationMessage) env.HOOK_NOTIFICATION_MSG = context.notificationMessage;

    // Context lifecycle hooks
    if (context.croppedCount !== undefined) env.HOOK_CROPPED_COUNT = String(context.croppedCount);
    if (context.summary !== undefined) env.HOOK_CONTEXT_SUMMARY = context.summary;
    if (context.usagePercent !== undefined) env.HOOK_USAGE_PERCENT = String(context.usagePercent);
    if (context.reason !== undefined) env.HOOK_CONTEXT_REASON = context.reason;
    if (context.tokensBefore !== undefined) env.HOOK_TOKENS_BEFORE = String(context.tokensBefore);
    if (context.tokensAfter !== undefined) env.HOOK_TOKENS_AFTER = String(context.tokensAfter);
    if (context.remainingTokens !== undefined) env.HOOK_REMAINING_TOKENS = String(context.remainingTokens);

    // Auto-mode hooks
    if (context.automodeSessionId) env.HOOK_AUTOMODE_SESSION_ID = context.automodeSessionId;
    if (context.automodePrompt) env.HOOK_AUTOMODE_PROMPT = context.automodePrompt;
    if (context.automodeIteration !== undefined) env.HOOK_AUTOMODE_ITERATION = String(context.automodeIteration);
    if (context.automodeMaxIterations !== undefined) env.HOOK_AUTOMODE_MAX_ITERATIONS = String(context.automodeMaxIterations);
    if (context.automodeActions) env.HOOK_AUTOMODE_ACTIONS = JSON.stringify(context.automodeActions);
    if (context.automodeFilesCreated !== undefined) env.HOOK_AUTOMODE_FILES_CREATED = String(context.automodeFilesCreated);
    if (context.automodeFilesModified !== undefined) env.HOOK_AUTOMODE_FILES_MODIFIED = String(context.automodeFilesModified);
    if (context.automodeCancelReason) env.HOOK_AUTOMODE_CANCEL_REASON = context.automodeCancelReason;
    if (context.automodeCheckpointCommit) env.HOOK_AUTOMODE_CHECKPOINT = context.automodeCheckpointCommit;
    if (context.automodeTotalCost !== undefined) env.HOOK_AUTOMODE_COST = String(context.automodeTotalCost);

    // Auto-research hooks
    if (context.autoresearchGoal) env.HOOK_AUTORESEARCH_GOAL = context.autoresearchGoal;
    if (context.autoresearchActive !== undefined) env.HOOK_AUTORESEARCH_ACTIVE = String(context.autoresearchActive);
    if (context.autoresearchIteration !== undefined) env.HOOK_AUTORESEARCH_ITERATION = String(context.autoresearchIteration);
    if (context.autoresearchMaxIterations !== undefined) env.HOOK_AUTORESEARCH_MAX_ITERATIONS = String(context.autoresearchMaxIterations);
    if (context.autoresearchSubcommand) env.HOOK_AUTORESEARCH_SUBCOMMAND = context.autoresearchSubcommand;
    if (context.autoresearchAttemptId) env.HOOK_AUTORESEARCH_ATTEMPT_ID = context.autoresearchAttemptId;
    if (context.autoresearchDecision) env.HOOK_AUTORESEARCH_DECISION = context.autoresearchDecision;

    // Review hooks
    if (context.event.startsWith('review:')) {
      if (context.reviewPath) env.HOOK_REVIEW_PATH = context.reviewPath;
      if (context.reviewScope) env.HOOK_REVIEW_SCOPE = context.reviewScope;
      if (context.reviewError) env.HOOK_REVIEW_ERROR = context.reviewError;
      if (context.reviewInstructions) env.HOOK_REVIEW_INSTRUCTIONS = context.reviewInstructions;
      if (context.reviewKind) env.HOOK_REVIEW_KIND = context.reviewKind;
      if (context.reviewAudience) env.HOOK_REVIEW_AUDIENCE = context.reviewAudience;
      if (context.reviewFormat) env.HOOK_REVIEW_FORMAT = context.reviewFormat;
      if (context.reviewSurface) env.HOOK_REVIEW_SURFACE = context.reviewSurface;
      if (context.reviewStatus) env.HOOK_REVIEW_STATUS = context.reviewStatus;
      if (context.reviewBase) env.HOOK_REVIEW_BASE = context.reviewBase;
      if (context.reviewHead) env.HOOK_REVIEW_HEAD = context.reviewHead;
    }

    // Goal hooks
    if (context.goalId) env.HOOK_GOAL_ID = context.goalId;
    if (context.goalObjective) env.HOOK_GOAL_OBJECTIVE = context.goalObjective;
    if (context.goalSource) env.HOOK_GOAL_SOURCE = context.goalSource;

    // Team hooks
    if (context.teamName) env.HOOK_TEAM_NAME = context.teamName;
    if (context.teammateName) env.HOOK_TEAMMATE_NAME = context.teammateName;
    if (context.teammateAgentName) env.HOOK_TEAMMATE_AGENT = context.teammateAgentName;
    if (context.teammatePid !== undefined) env.HOOK_TEAMMATE_PID = String(context.teammatePid);
    if (context.teamTaskId) env.HOOK_TEAM_TASK_ID = context.teamTaskId;
    if (context.teamTaskOwner) env.HOOK_TEAM_TASK_OWNER = context.teamTaskOwner;
    if (context.teamTaskResult) env.HOOK_TEAM_TASK_RESULT = context.teamTaskResult;
    if (context.teamMemberCount !== undefined) env.HOOK_TEAM_MEMBER_COUNT = String(context.teamMemberCount);
    if (context.teamTasksCompleted !== undefined) env.HOOK_TEAM_TASKS_COMPLETED = String(context.teamTasksCompleted);
    if (context.teamTasksTotal !== undefined) env.HOOK_TEAM_TASKS_TOTAL = String(context.teamTasksTotal);

    // Multi-directory support
    if (context.additionalWorkspaces && context.additionalWorkspaces.length > 0) {
      env.HOOK_ADDITIONAL_WORKSPACES = JSON.stringify(context.additionalWorkspaces);
    }

    if (context.programStatus) env.HOOK_PROGRAM_STATUS = JSON.stringify(context.programStatus);
    return env as Record<string, string>;
  }

  /**
   * Build JSON input to pass via stdin to hook
   */
  getContextFields(): string[] {
    return Object.keys(this.buildJsonContext({ event: 'pre-tool', workspace: this.workspaceRoot }));
  }

  private buildJsonInput(context: HookContext): string {
    return JSON.stringify(this.buildJsonContext(context));
  }

  private buildJsonContext(context: HookContext): Record<string, unknown> {
    return {
      previous_mode: context.previousMode,
      mode: context.mode,
      session_id: context.sessionId,
      cwd: context.workspace,
      hook_event_name: context.event,
      program_status: context.programStatus,
      // Tool context
      tool_name: context.tool,
      tool_input: context.args,
      tool_use_id: context.toolCallId,
      parent_tool_use_id: context.parentToolCallId,
      computer_use_id: context.computerUseId,
      computer_use_action: context.computerUseAction,
      computer_use_status: context.computerUseStatus,
      tool_response: context.output,
      tool_success: context.success,
      interrupted: context.interrupted,
      // File context
      file_path: context.path,
      change_type: context.changeType,
      // Prompt context
      instruction: context.instruction,
      mentioned_files: context.mentionedFiles,
      // Stop/response context
      tokens_used: context.tokensUsed,
      tokens_usage_status: context.tokensUsageStatus,
      tool_calls_count: context.toolCallsCount,
      turn_tool_calls: context.toolCallsInTurn,
      turn_duration: context.turnDuration,
      turn_outcome: context.turnOutcome,
      duration: context.duration,
      // Error context
      error: context.error,
      error_code: context.errorCode,
      // Session context
      session_type: context.sessionType,
      session_end_reason: context.sessionEndReason,
      // Subagent context
      subagent_id: context.subagentId,
      subagent_name: context.subagentName,
      subagent_type: context.subagentType,
      subagent_success: context.subagentSuccess,
      subagent_error: context.subagentError,
      subagent_duration: context.subagentDuration,
      subagent_parent_id: context.subagentParentId,
      subagent_source: context.subagentSource,
      subagent_status: context.subagentStatus,
      subagent_workspace: context.subagentWorkspace,
      subagent_task: context.subagentTask,
      subagent_activity: context.subagentActivity,
      subagent_message: context.subagentMessage,
      // Lane context
      lane_id: context.laneId,
      lane_name: context.laneName,
      lane_description: context.laneDescription,
      lane_agent: context.laneAgent,
      lane_status: context.laneStatus,
      lane_elapsed_ms: context.laneElapsedMs,
      lane_tokens: context.laneTokens,
      lane_message: context.laneMessage,
      lane_message_direction: context.laneMessageDirection,
      // Permission context
      permission_type: context.permissionType,
      // Notification context
      notification_type: context.notificationType,
      notification_message: context.notificationMessage,
      // Context lifecycle context
      cropped_count: context.croppedCount,
      summary: context.summary,
      usage_percent: context.usagePercent,
      context_reason: context.reason,
      tokens_before: context.tokensBefore,
      tokens_after: context.tokensAfter,
      remaining_tokens: context.remainingTokens,
      // Auto-mode context
      automode_session_id: context.automodeSessionId,
      automode_prompt: context.automodePrompt,
      automode_iteration: context.automodeIteration,
      automode_max_iterations: context.automodeMaxIterations,
      automode_actions: context.automodeActions,
      automode_files_created: context.automodeFilesCreated,
      automode_files_modified: context.automodeFilesModified,
      automode_cancel_reason: context.automodeCancelReason,
      automode_checkpoint_commit: context.automodeCheckpointCommit,
      automode_total_cost: context.automodeTotalCost,
      // Auto-research context
      autoresearch_goal: context.autoresearchGoal,
      autoresearch_active: context.autoresearchActive,
      autoresearch_iteration: context.autoresearchIteration,
      autoresearch_max_iterations: context.autoresearchMaxIterations,
      autoresearch_subcommand: context.autoresearchSubcommand,
      autoresearch_attempt_id: context.autoresearchAttemptId,
      autoresearch_decision: context.autoresearchDecision,
      // Review context
      review_path: context.reviewPath,
      review_scope: context.reviewScope,
      review_instructions: context.reviewInstructions,
      review_error: context.reviewError,
      review_kind: context.reviewKind,
      review_audience: context.reviewAudience,
      review_format: context.reviewFormat,
      review_surface: context.reviewSurface,
      review_status: context.reviewStatus,
      review_base: context.reviewBase,
      review_head: context.reviewHead,
      // Goal context
      goal_id: context.goalId,
      goal_objective: context.goalObjective,
      goal_source: context.goalSource,
      // Team context
      team_name: context.teamName,
      teammate_name: context.teammateName,
      teammate_agent_name: context.teammateAgentName,
      teammate_pid: context.teammatePid,
      team_task_id: context.teamTaskId,
      team_task_owner: context.teamTaskOwner,
      team_task_result: context.teamTaskResult,
      team_member_count: context.teamMemberCount,
      team_tasks_completed: context.teamTasksCompleted,
      team_tasks_total: context.teamTasksTotal,
      // Multi-directory support
      additional_workspaces: context.additionalWorkspaces,
    };
  }

  /**
   * Parse JSON response from hook stdout
   */
  private parseHookResponse(stdout: string): HookResponse | undefined {
    const trimmed = stdout.trim();
    if (!trimmed.startsWith('{')) {
      return undefined;
    }

    try {
      return JSON.parse(trimmed) as HookResponse;
    } catch {
      // Not valid JSON - ignore
      return undefined;
    }
  }

  /**
   * Execute a single hook
   */
  private async executeHook(
    hook: HookDefinition,
    context: HookContext,
    options: HookExecutionOptions = {},
  ): Promise<HookExecutionResult> {
    const startTime = Date.now();
    const timeout = hook.timeout ?? DEFAULT_HOOK_TIMEOUT;
    const killGracePeriodMs = options.killGracePeriodMs ?? DEFAULT_KILL_GRACE_PERIOD_MS;
    const env = { ...this.buildEnvironment(context), ...(hook.importedFrom ? importedHookEnvironment(hook.importedFrom, context) : {}) };
    const jsonInput = hook.importedFrom ? JSON.stringify(importedHookInput(hook.importedFrom, context)) : this.buildJsonInput(context);

    if (options.signal?.aborted) {
      return {
        hook,
        success: false,
        aborted: true,
        error: 'Hook execution aborted',
        duration: 0,
      };
    }

    let child: ChildProcess;
    try {
      child = await spawnCoordinatedProcess({ file: hook.command, args: [], cwd: hook.importedFrom?.workingDirectory ?? this.workspaceRoot }, {
        shell: true, detached: process.platform !== 'win32', env, stdio: ['pipe', 'pipe', 'pipe'],
      }, options.signal);
    } catch (error) {
      return { hook, success: false, aborted: options.signal?.aborted, error: error instanceof Error ? error.message : String(error), duration: Date.now() - startTime, exitCode: -1 };
    }

    return new Promise<HookExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let stdinError: Error | undefined;
      let settled = false;
      let terminationReason: 'abort' | 'timeout' | undefined;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        clearTimeout(timeoutId);
        if (forceKillTimer) {
          clearTimeout(forceKillTimer);
          forceKillTimer = undefined;
        }
        options.signal?.removeEventListener('abort', handleAbort);
      };

      const complete = (result: HookExecutionResult): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (!options.signal?.aborted) {
          this.onHookOutput?.(result);
        }
        void waitForProcessPublication(child).then(() => resolve(result), error => resolve({ ...result, success: false, error: error instanceof Error ? error.message : String(error) }));
      };

      const signalHook = (signal: NodeJS.Signals): void => {
        if (process.platform !== 'win32' && child.pid !== undefined) {
          try {
            process.kill(-child.pid, signal);
            return;
          } catch {
            child.kill(signal);
            return;
          }
        }
        child.kill(signal);
      };

      const terminate = (reason: 'abort' | 'timeout'): void => {
        if (settled || terminationReason) return;
        terminationReason = reason;
        signalHook('SIGTERM');
        if (settled) return;
        forceKillTimer = setTimeout(() => {
          forceKillTimer = undefined;
          if (!settled) {
            signalHook('SIGKILL');
          }
        }, killGracePeriodMs);
        forceKillTimer.unref?.();
      };

      function handleAbort(): void {
        terminate('abort');
      }

      const timeoutId = setTimeout(() => terminate('timeout'), timeout);
      timeoutId.unref?.();
      options.signal?.addEventListener('abort', handleAbort, { once: true });
      if (options.signal?.aborted) handleAbort();

      child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
        // Hooks may exit without reading their context; their exit status still applies.
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') {
          stdinError = error;
        }
      });
      child.stdin?.write(jsonInput);
      child.stdin?.end();

      child.stdout?.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr?.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('close', (code) => {
        const duration = Date.now() - startTime;
        const exitCode = code ?? 0;

        // Exit code 2 = blocking error (special handling)
        const isBlockingError = exitCode === 2 && (hook.importedFrom?.source !== 'grok' || context.event === 'pre-tool');

        // Parse JSON response if exit code is 0 and stdout looks like JSON
        let response: HookResponse | undefined;
        if (exitCode === 0) {
          response = hook.importedFrom ? importedHookResponse(hook.importedFrom, stdout, context) : this.parseHookResponse(stdout);
        }

        const result: HookExecutionResult = {
          hook,
          success: terminationReason === undefined && stdinError === undefined && exitCode === 0,
          aborted: terminationReason === 'abort',
          stdout: stdout.trim() || undefined,
          stderr: stderr.trim() || undefined,
          error: terminationReason === 'abort'
            ? 'Hook execution aborted'
            : terminationReason === 'timeout'
              ? `Hook timed out after ${timeout}ms`
            : isBlockingError
              ? stderr.trim() || 'Hook blocked execution'
              : stdinError?.message,
          duration,
          exitCode,
          blockingError: isBlockingError,
          response,
        };

        complete(result);
      });

      child.on('error', (err) => {
        const duration = Date.now() - startTime;

        const result: HookExecutionResult = {
          hook,
          success: false,
          aborted: terminationReason === 'abort',
          error: terminationReason === 'abort'
            ? 'Hook execution aborted'
            : terminationReason === 'timeout'
              ? `Hook timed out after ${timeout}ms`
              : err.message,
          duration,
          exitCode: -1,
        };

        complete(result);
      });
    });
  }

  /**
   * Get hooks for an event, including alias handling
   */
  getHooksForEvent(event: HookEvent): HookDefinition[] {
    const [canonical] = resolveHookEvents(event);
    return this.getHooks().filter(h => h.enabled !== false && resolveHookEvents(h.event).includes(canonical));
  }

  /**
   * Execute all hooks for an event
   *
   * Sync hooks are executed sequentially and block until complete.
   * Async hooks are executed in parallel and don't block.
   */
  async executeHooks(
    event: HookEvent,
    context: Omit<HookContext, 'event' | 'workspace'>,
    options: HookExecutionOptions = {},
  ): Promise<HookExecutionResult[]> {
    const alreadyAborted = options.signal?.aborted === true;
    if (alreadyAborted && event !== 'post-tool') {
      return [];
    }

    const fullContext: HookContext = {
      ...context,
      event,
      workspace: this.workspaceRoot,
    };

    this.notifyLifecycle(fullContext);

    if (alreadyAborted) {
      return [];
    }

    if (!this.isEnabled()) {
      return [];
    }

    const runtimeResults = await this.executeExtensionHooks(event, fullContext, options);
    if (runtimeResults.some((result) => result.response?.continue === false)) {
      return runtimeResults;
    }

    // Get hooks for event, then filter by both filter and matcher
    const hooks = this.getHooksForEvent(event).filter(h =>
      legacyHookMatches(h.event, fullContext)
      && this.matchesFilter(h.filter, fullContext)
      && (h.importedFrom ? matchesImportedHook(h, fullContext) : this.matchesMatcher(h, fullContext))
    ).map(h => ({ ...h, event: fullContext.event, command: renderHookCommandTemplate(h.command, fullContext) }));

    if (hooks.length === 0) {
      return runtimeResults;
    }

    const syncHooks = hooks.filter(h => !h.async);
    const asyncHooks = hooks.filter(h => h.async);
    const results: HookExecutionResult[] = [...runtimeResults];

    // Execute sync hooks sequentially
    for (const hook of syncHooks) {
      if (options.signal?.aborted) break;

      const result = await this.executeHook(hook, fullContext, options);
      results.push(result);

      // If hook returned continue: false, stop processing
      if (result.response?.continue === false) {
        break;
      }
    }

    // Execute async hooks in parallel (fire and forget, but still collect results)
    if (asyncHooks.length > 0 && !options.signal?.aborted) {
      const asyncResults = await Promise.all(
        asyncHooks.map(hook => this.executeHook(hook, fullContext, options))
      );
      results.push(...asyncResults);
    }

    return results;
  }

  private async executeExtensionHooks(
    event: HookEvent,
    context: HookContext,
    options: HookExecutionOptions,
  ): Promise<HookExecutionResult[]> {
    const matchesEvent = (hookEvent: HookEvent): boolean =>
      hookEvent === event
      || (event === 'stop' && hookEvent === 'post-response')
      || (event === 'post-response' && hookEvent === 'stop');
    const scope = this.scopedRuntimeHooks;
    const hooks = [...this.extensionHooks, ...(scope ?? [])].filter((hook) => matchesEvent(hook.event));
    const results: HookExecutionResult[] = [];

    for (const hook of hooks) {
      if (options.signal?.aborted) {
        break;
      }
      const belongsToScope = scope?.includes(hook) ?? false;
      if (belongsToScope && this.scopedRuntimeHooks !== scope) continue;
      const startedAt = Date.now();
      const definition: HookDefinition = {
        event: hook.event,
        command: `[extension:${hook.extensionId}]`,
        description: `Runtime hook from ${hook.extensionId}`,
      };
      let result: HookExecutionResult;
      try {
        const response = await hook.handler(context);
        result = {
          hook: definition,
          success: true,
          duration: Date.now() - startedAt,
          response: response ?? undefined,
        };
      } catch (error) {
        result = {
          hook: definition,
          success: false,
          duration: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (belongsToScope && this.scopedRuntimeHooks !== scope) continue;
      results.push(result);
      this.onHookOutput?.(result);
      if (result.response?.continue === false) {
        break;
      }
    }

    return results;
  }

  /**
   * Test a hook by executing it with a sample context
   */
  async testHook(hook: HookDefinition, options: HookExecutionOptions = {}): Promise<HookExecutionResult> {
    const context: HookContext = {
      event: canonicalHookEvent(hook.event),
      workspace: this.workspaceRoot,
      tool: 'test_tool',
      toolCallId: 'test_123',
      args: { test: true },
      success: true,
      path: 'test/file.ts',
      changeType: 'modify',
      instruction: 'Test instruction',
      tokensUsed: 100,
    };

    return this.executeHook(hook, context, options);
  }

  /**
   * Get a summary of hooks by event
   */
  getSummary(): Record<HookEvent, { total: number; enabled: number }> {
    const summary: Record<HookEvent, { total: number; enabled: number }> = {} as Record<HookEvent, { total: number; enabled: number }>;

    for (const event of HOOK_EVENTS) {
      const eventHooks = this.getHooks().filter(h => resolveHookEvents(h.event).includes(event));
      summary[event] = {
        total: eventHooks.length,
        enabled: eventHooks.filter(h => h.enabled !== false).length,
      };
    }

    return summary;
  }
}

function formatMatcherArgs(args?: Record<string, unknown>): string | undefined {
  if (!args) {
    return undefined;
  }

  try {
    return JSON.stringify(args);
  } catch {
    return undefined;
  }
}
