/**
 * Permission Manager - Handles tool/command approval with allow/deny lists
 * @license Apache-2.0
 */
import { formatShellCommand } from '../utils/shellExecution.js';
import { matchesImportedClaudeRule, type ImportedClaudeRule } from './importedClaudeRules.js';
import { isSimplePermissionCommand } from './commandParts.js';
import { getCommandPrefix } from './types.js';
import type {
  PermissionSettings,
  PermissionDecision,
  PermissionContext,
  PermissionMode,
  PermissionRule,
  PermissionPromptResult,
  PermissionSnapshot,
} from './types.js';
import path from 'node:path';
import {
  loadLocalProjectSettings,
  addToLocalAllowList,
  addToLocalDenyList,
  mergePermissions
} from './localProjectPermissions.js';
import { matchesToolPattern } from './toolPatterns.js';
import { filterAdvertisedTools } from './toolAdvertising.js';
import { checkRunToolScope, isToolAdvertisedByScope, type RunToolScope } from './runToolScope.js';
import { YoloTimer } from './yoloMode.js';
import { setBounded } from '../utils/bounded.js';
import { defineStateMachine, StateMachine } from '../utils/stateMachine.js';
import {
  addToSessionAllowList,
  addToSessionDenyList,
  getSessionPermissionsPath,
  loadSessionProjectPermissions,
  type SessionProjectPermissions,
} from './sessionProjectPermissions.js';
import type { ExtensionPermissionPolicy } from '../extensions/ExtensionRuntimeHost.js';

/**
 * A --yolo --timeout window: `armed` while auto-approval is live, `expired`
 * once the baseline is restored. Expiry latches until a new window is armed,
 * so explicit run allowlists stop granting approval after the window ends.
 */
export const AUTO_APPROVAL_LIFECYCLE = defineStateMachine({
  name: 'auto-approval window',
  initial: 'off',
  transitions: {
    off: { arm: 'armed' },
    armed: { arm: 'armed', expire: 'expired' },
    expired: { arm: 'armed' },
  },
});

const EXPLICIT_DENIAL_REASONS = new Set<PermissionDecision['reason']>([
  'blacklisted', 'rule_match', 'pattern_denied', 'excluded', 'run_scope_denied', 'user_denied',
  'deny_list', 'user_deny_list', 'session_deny_list', 'project_deny_list',
]);

const READ_ONLY_REVIEW_TOOLS = new Set([
  'read_file', 'find_grep', 'fff_find', 'find', 'list_tree', 'list_dir',
  'git_status', 'git_list_untracked', 'git_diff', 'git_diff_range', 'git_log', 'checksum',
]);

const PLAN_FILE_EDIT_TOOLS = new Set([
  'write_file', 'append_file', 'apply_patch', 'notebook_edit', 'search_replace',
  'format_file', 'multi_file_edit', 'delete_path', 'rename_path', 'copy_path',
]);

/** Evict the oldest recorded cache entries; explicit allow and deny rules remain in their own stores. */
export const MAX_SESSION_CACHE_ENTRIES = 1000;

/**
 * Default security blacklist - always blocked patterns for sensitive files and dangerous commands.
 * These are merged with user settings and cannot be overridden by allowLists.
 */
export const DEFAULT_SECURITY_BLACKLIST: string[] = [
  // === Sensitive Files (read/write blocked) ===
  // Environment files with secrets
  'read_file:.env',
  'read_file:.env.*',
  'read_file:*.env',
  'write_file:.env',
  'write_file:.env.*',
  'write_file:*.env',

  // Git credentials and config
  'read_file:.git/config',
  'write_file:.git/config',
  'read_file:.git/credentials',
  'write_file:.git/credentials',
  'read_file:.gitconfig',
  'write_file:.gitconfig',

  // SSH keys
  'read_file:*/.ssh/*',
  'write_file:*/.ssh/*',
  'read_file:*/id_rsa*',
  'read_file:*/id_ed25519*',
  'read_file:*/id_ecdsa*',
  'write_file:*/id_rsa*',
  'write_file:*/id_ed25519*',

  // Cloud credentials
  'read_file:*/.aws/credentials',
  'read_file:*/.aws/config',
  'write_file:*/.aws/*',
  'read_file:*/.azure/*',
  'write_file:*/.azure/*',
  'read_file:*/.gcloud/*',
  'write_file:*/.gcloud/*',

  // Private keys and certificates
  'read_file:*.pem',
  'read_file:*.key',
  'read_file:*.p12',
  'read_file:*.pfx',
  'write_file:*.pem',
  'write_file:*.key',

  // GPG keys
  'read_file:*/.gnupg/*',
  'write_file:*/.gnupg/*',

  // NPM tokens
  'read_file:.npmrc',
  'write_file:.npmrc',

  // Docker credentials
  'read_file:*/.docker/config.json',
  'write_file:*/.docker/config.json',

  // Kubernetes credentials
  'read_file:*/.kube/config',
  'write_file:*/.kube/config',

  // === Dangerous Commands ===
  // Environment exposure
  'run_command:printenv',
  'run_command:printenv *',
  'run_command:env',
  'run_command:export',
  'run_command:set',
  'shell:printenv',
  'shell:printenv *',
  'shell:env',
  'shell:export',
  'shell:set',

  // System information
  'run_command:cat /etc/passwd',
  'run_command:cat /etc/shadow',
  'run_command:cat /etc/sudoers',
  'shell:cat /etc/passwd',
  'shell:cat /etc/shadow',
  'shell:cat /etc/sudoers',

  // Privilege escalation
  'run_command:sudo *',
  'run_command:su *',
  'run_command:doas *',
  'shell:sudo *',
  'shell:su *',
  'shell:doas *',

  // Destructive operations
  'run_command:rm -rf /',
  'run_command:rm -rf /*',
  'run_command:rm -rf ~',
  'run_command:rm -rf ~/*',
  'run_command:dd if=* of=/dev/*',
  'run_command:mkfs*',
  'run_command:wipefs*',
  'run_command:shred*',
  'shell:rm -rf /',
  'shell:rm -rf /*',
  'shell:rm -rf ~',
  'shell:rm -rf ~/*',
  'shell:dd if=* of=/dev/*',
  'shell:mkfs*',
  'shell:wipefs*',
  'shell:shred*',

  // Remote code execution
  'run_command:curl * | *sh',
  'run_command:wget * | *sh',
  'run_command:curl *|*sh',
  'run_command:wget *|*sh',
  'shell:curl * | *sh',
  'shell:wget * | *sh',
  'shell:curl *|*sh',
  'shell:wget *|*sh',

  // Network tools that can exfiltrate
  'run_command:nc -e*',
  'run_command:ncat -e*',
  'run_command:netcat -e*',
  'shell:nc -e*',
  'shell:ncat -e*',
  'shell:netcat -e*',

  // Credential theft
  'run_command:cat */.ssh/*',
  'run_command:cat */.aws/*',
  'run_command:cat *.pem',
  'run_command:cat *.key',
  'shell:cat */.ssh/*',
  'shell:cat */.aws/*',
  'shell:cat *.pem',
  'shell:cat *.key',
];

export interface PermissionManagerOptions {
  settings?: PermissionSettings;
  /** Callback to persist settings to config.json */
  onPersist?: (settings: PermissionSettings) => Promise<void>;
  /** Workspace root for local project permissions */
  workspaceRoot?: string;
}

export class PermissionManager {
  private onModeChange?: (mode: PermissionMode, previousMode: PermissionMode) => void | Promise<void>;

  setModeChangeListener(listener: (mode: PermissionMode, previousMode: PermissionMode) => void | Promise<void>): void {
    this.onModeChange = listener;
  }

  private settings: PermissionSettings;
  private localSettings: PermissionSettings | undefined;
  private workspaceSettings: PermissionSettings[] = [];
  private sessionProjectSettings: SessionProjectPermissions | undefined;
  private sessionCache: Map<string, boolean> = new Map();
  private mode: PermissionMode;
  private onPersist?: (settings: PermissionSettings) => Promise<void>;
  private workspaceRoot?: string;
  private localSettingsLoaded = false;
  private extensionPolicies: ExtensionPermissionPolicy[] = [];
  private readonly readOnlyReviewHolds = new Set<symbol>();

  /** Each review holds the scope until its own release; releases may come in any order and repeat. */
  beginReadOnlyReview(): () => void {
    const hold = Symbol('read-only review');
    this.readOnlyReviewHolds.add(hold);
    return () => { this.readOnlyReviewHolds.delete(hold); };
  }

  isReadOnlyReview(): boolean {
    return this.readOnlyReview;
  }

  private get readOnlyReview(): boolean {
    return this.readOnlyReviewHolds.size > 0;
  }

  private normalizeSettings(settings: PermissionSettings | undefined): PermissionSettings {
    return {
      mode: settings?.mode ?? 'interactive',
      importedClaudeRules: [...(settings?.importedClaudeRules ?? [])],
      allowList: [...(settings?.allowList ?? settings?.whitelist ?? [])],
      denyList: [...(settings?.denyList ?? settings?.blacklist ?? [])],
      rules: [...(settings?.rules ?? [])],
      rememberSession: settings?.rememberSession ?? true,
      allowPatterns: [...(settings?.allowPatterns ?? [])],
      denyPatterns: [...(settings?.denyPatterns ?? [])],
      availableTools: [...(settings?.availableTools ?? [])],
      excludedTools: [...(settings?.excludedTools ?? [])],
      allPathsAllowed: settings?.allPathsAllowed,
      allUrlsAllowed: settings?.allUrlsAllowed,
    };
  }

  constructor(options: PermissionManagerOptions | PermissionSettings = {}) {
    // Support both old (PermissionSettings) and new (PermissionManagerOptions) signatures
    const isOptions = 'settings' in options || 'onPersist' in options || 'workspaceRoot' in options;
    const settings = isOptions ? (options as PermissionManagerOptions).settings ?? {} : options as PermissionSettings;
    this.onPersist = isOptions ? (options as PermissionManagerOptions).onPersist : undefined;
    this.workspaceRoot = isOptions ? (options as PermissionManagerOptions).workspaceRoot : undefined;

    this.settings = this.normalizeSettings(settings);
    this.workspaceSettings = (settings.workspaceScopes ?? []).map(scope => this.normalizeSettings(scope));
    this.mode = this.settings.mode || 'interactive';
  }

  /**
   * Initialize local project settings (async)
   * Call this after construction to load local .autohand/settings.local.json
   */
  async initLocalSettings(): Promise<void> {
    if (!this.workspaceRoot || this.localSettingsLoaded) return;

    try {
      const localSettings = await loadLocalProjectSettings(this.workspaceRoot);
      if (localSettings?.permissions) {
        this.localSettings = this.normalizeSettings(localSettings.permissions);
      }
      const sessionSettings = await loadSessionProjectPermissions(this.workspaceRoot);
      if (sessionSettings) {
        this.sessionProjectSettings = {
          allowList: [...(sessionSettings.allowList ?? [])],
          denyList: [...(sessionSettings.denyList ?? [])],
          version: sessionSettings.version,
        };
      }
      this.localSettingsLoaded = true;
    } catch {
      // Ignore errors - local settings are optional
    }
  }

  /**
   * Get merged settings (global + local)
   */
  private runToolScope: RunToolScope | undefined;
  private readonly additionalRunToolScopes = new Set<RunToolScope>();

  /** Installs the per-run tool scope from the CLI; it is never merged or persisted. */
  setRunToolScope(scope: RunToolScope | undefined): void {
    this.runToolScope = scope;
  }

  /** Temporary restrictions compose with CLI/user policy and never persist. */
  addRunToolScope(scope: RunToolScope): () => void {
    const snapshot = structuredClone(scope);
    this.additionalRunToolScopes.add(snapshot);
    return () => { this.additionalRunToolScopes.delete(snapshot); };
  }

  getRunToolScope(): RunToolScope | undefined {
    if (this.additionalRunToolScopes.size === 0) return this.runToolScope;
    return {
      allowed: [], denied: [],
      allOf: [...(this.runToolScope ? [this.runToolScope] : []), ...this.additionalRunToolScopes],
    };
  }

  private readonly autoApprovalLifecycle = new StateMachine(AUTO_APPROVAL_LIFECYCLE);
  private autoApprovalWindow: { timer: YoloTimer; baseline: PermissionSettings; onExpire?: () => void } | undefined;

  /**
   * Bounds --yolo to a time window (--timeout). The yolo settings are already
   * merged into the settings this manager was built with; once the window
   * ends, the next permission check restores `baseline` and prompting resumes.
   */
  expireAutoApprovalAfter(
    timeoutSeconds: number | undefined,
    baseline: PermissionSettings | undefined,
    onExpire?: () => void,
  ): void {
    if (!timeoutSeconds || timeoutSeconds <= 0) return;
    this.autoApprovalLifecycle.send('arm');
    this.autoApprovalWindow = { timer: new YoloTimer(timeoutSeconds), baseline: baseline ?? {}, onExpire };
  }

  private restoreExpiredAutoApproval(): void {
    if (!this.autoApprovalWindow || this.autoApprovalWindow.timer.isActive()) return;
    const { baseline, onExpire } = this.autoApprovalWindow;
    this.autoApprovalWindow = undefined;
    this.autoApprovalLifecycle.send('expire');
    this.settings = this.normalizeSettings(baseline);
    this.setMode(this.settings.mode || 'interactive');
    onExpire?.();
  }

  /** Run scope decision for one concrete call, matched on its command line or path. */
  checkRunToolScope(context: PermissionContext): ReturnType<typeof checkRunToolScope> {
    const call = this.contextToCall(context);
    return checkRunToolScope(this.getRunToolScope(), { kind: context.requestedTool ?? context.tool, target: call.target });
  }

  /** Tool schemas worth offering the model under the run scope and effective settings. */
  filterAdvertisedTools<T extends { name: string }>(definitions: readonly T[]): T[] {
    const scope = this.getRunToolScope();
    const inScope = definitions.filter((definition) =>
      (!this.readOnlyReview || READ_ONLY_REVIEW_TOOLS.has(definition.name))
      && isToolAdvertisedByScope(scope, definition.name));
    return filterAdvertisedTools(inScope, this.getMergedSettings());
  }

  private getMergedSettings(): PermissionSettings {
    return this.extensionPolicies.reduce(
      (settings, policy) => mergePermissions(settings, policy.settings),
      mergePermissions(this.workspaceSettings.reduce((merged, scope) => mergePermissions(merged, scope), this.settings), this.localSettings),
    );
  }

  setExtensionPolicies(policies: ExtensionPermissionPolicy[]): void {
    this.extensionPolicies = policies.map((policy) => ({
      extensionId: policy.extensionId,
      settings: {
        ...policy.settings,
        allowList: [...(policy.settings.allowList ?? policy.settings.whitelist ?? [])],
        denyList: [...(policy.settings.denyList ?? policy.settings.blacklist ?? [])],
        rules: [...(policy.settings.rules ?? [])],
        allowPatterns: [...(policy.settings.allowPatterns ?? [])],
        denyPatterns: [...(policy.settings.denyPatterns ?? [])],
        availableTools: [...(policy.settings.availableTools ?? [])],
        excludedTools: [...(policy.settings.excludedTools ?? [])],
      },
    }));
    this.sessionCache.clear();
  }

  /**
   * Set permission mode (can be overridden by CLI flags)
   */
  setMode(mode: PermissionMode): void {
    const previousMode = this.mode;
    if (mode === previousMode) return;
    this.mode = mode;
    try {
      void Promise.resolve(this.onModeChange?.(mode, previousMode)).catch(() => {});
    } catch { /* Mode changes must not depend on observers. */ }
  }

  /**
   * Get current mode
   */
  getMode(): PermissionMode {
    return this.mode;
  }

  /**
   * Check if an action should be allowed, denied, or prompted
   */
  checkPermission(context: PermissionContext): PermissionDecision {
    this.restoreExpiredAutoApproval();
    const simpleCommand = !!context.command && isSimplePermissionCommand(context.command, context.args);
    if (context.command && context.args?.length) {
      const command = formatShellCommand(context.command, context.args);
      const legacyCommand = [context.command, ...context.args].join(' ');
      context = { ...context, command, args: undefined };
      // Existing deny rules may match the old spelling, e.g. a path ending in .pem.
      // Approvals must always match the actual argument boundaries.
      if (legacyCommand !== command) {
        const previous = this.evaluatePermission({ ...context, command: legacyCommand }, simpleCommand);
        if (!previous.allowed && EXPLICIT_DENIAL_REASONS.has(previous.reason)) return previous;
      }
    }
    return this.evaluatePermission(context, simpleCommand);
  }

  private evaluatePermission(context: PermissionContext, simpleCommand: boolean): PermissionDecision {
    // SECURITY: Always check security blacklist FIRST - cannot be bypassed by any mode
    if (this.isSecurityBlacklisted(context)) {
      return { allowed: false, reason: 'blacklisted' };
    }

    const reviewTool = context.tool === 'run_command' && context.requestedTool ? context.requestedTool : context.tool;
    if (this.readOnlyReview && (!READ_ONLY_REVIEW_TOOLS.has(reviewTool)
      || (context.requestedTool !== undefined && !READ_ONLY_REVIEW_TOOLS.has(context.requestedTool)))) {
      return { allowed: false, reason: 'mode_restricted' };
    }

    if ((context.tool === 'run_command' || context.tool === 'shell') && context.command
      && !simpleCommand
      && this.getMergedSettings().importedClaudeRules?.some(rule => rule.pattern.startsWith(context.tool + ':'))) {
      const merged = this.getMergedSettings();
      const relevant = (pattern: string) => !pattern.includes(':') || pattern.startsWith(context.tool + ':') || pattern.startsWith('*:');
      const allows = [...(merged.allowList ?? []), ...(this.sessionProjectSettings?.allowList ?? [])];
      const denies = [...(merged.denyList ?? []), ...(this.sessionProjectSettings?.denyList ?? [])];
      if (allows.some(relevant) || denies.some(relevant)) {
        // Unsupported shell syntax cannot soften hard restrictions into a prompt.
        const hard = this.checkPatterns(context);
        if (hard && !hard.allowed) return hard;
        if (this.mode === 'restricted') return { allowed: false, reason: 'mode_restricted' };
        if (denies.some(relevant)) return { allowed: false, reason: 'deny_list' };
        return { allowed: false, reason: 'default' };
      }
    }

    // Pattern-based checks (AFTER security blacklist, BEFORE session cache)
    const patternDecision = this.checkPatterns(context);
    const requestedTool = context.requestedTool ?? context.tool;
    const planFileEdit = this.planEditApproval !== undefined && PLAN_FILE_EDIT_TOOLS.has(requestedTool);
    const planOperation = this.hasPlanPermissionPolicy(context);
    if (patternDecision && (!patternDecision.allowed || !planOperation) && (!this.readOnlyReview || !patternDecision.allowed)) {
      return patternDecision;
    }

    const extensionSettings = this.extensionPolicies.reduce(
      (settings, policy) => mergePermissions(settings, policy.settings),
      {} as PermissionSettings,
    );
    const extensionDenyDecision = this.checkScopedLists(
      context,
      [],
      extensionSettings.denyList,
      'user',
    );
    if (extensionDenyDecision) {
      return extensionDenyDecision;
    }

    const cacheKey = this.getCacheKey(context);
    const cachedDecision = this.settings.rememberSession
      ? this.sessionCache.get(cacheKey)
      : undefined;

    if (cachedDecision === false) {
      return { allowed: false, reason: 'user_denied', cached: true };
    }

    const scopedDenial = this.checkScopedDenials(context);
    if (scopedDenial) {
      return scopedDenial;
    }

    const ruleDenial = this.checkDenyRules(context);
    if (ruleDenial) {
      return ruleDenial;
    }

    if (this.readOnlyReview) return { allowed: true, reason: 'read_only_review' };

    if (planFileEdit) {
      if (this.mode === 'restricted') return { allowed: false, reason: 'mode_restricted' };
      return this.planEditApproval === 'auto'
        ? { allowed: true, reason: 'user_approved' }
        : { allowed: false, reason: 'default' };
    }
    if (planOperation) return { allowed: false, reason: this.mode === 'restricted' ? 'mode_restricted' : 'default' };

    if (cachedDecision === true) {
      return { allowed: true, reason: 'user_approved', cached: true };
    }

    // Check mode-based decisions
    if (this.mode === 'unrestricted') {
      return { allowed: true, reason: 'mode_unrestricted' };
    }

    if (this.mode === 'restricted') {
      return { allowed: false, reason: 'mode_restricted' };
    }

    const sessionDecision = this.checkScopedLists(
      context,
      this.sessionProjectSettings?.allowList,
      this.sessionProjectSettings?.denyList,
      'session'
    );
    if (sessionDecision) {
      return sessionDecision;
    }

    const projectDecision = this.checkScopedLists(
      context,
      this.localSettings?.allowList,
      this.localSettings?.denyList,
      'project',
      this.localSettings?.importedClaudeRules
    );
    if (projectDecision) {
      return projectDecision;
    }

    for (const scope of [...this.workspaceSettings].reverse()) {
      const decision = this.checkScopedLists(context, scope.allowList, scope.denyList, 'project', scope.importedClaudeRules);
      if (decision) return decision;
    }

    const userDecision = this.checkScopedLists(
      context,
      this.settings.allowList,
      this.settings.denyList,
      'user',
      this.settings.importedClaudeRules
    );
    if (userDecision) {
      return userDecision;
    }

    const extensionAllowDecision = this.checkScopedLists(
      context,
      extensionSettings.allowList,
      [],
      'user',
    );
    if (extensionAllowDecision) {
      return extensionAllowDecision;
    }

    // Check custom rules
    const ruleDecision = this.checkRules(context);
    if (ruleDecision) {
      return ruleDecision;
    }

    // Explicit CLI tool selection is consent for this run. Denials, safety
    // modes, plan checkpoints and rules above retain their precedence; an
    // internal additional scope alone never grants approval.
    if (!this.autoApprovalLifecycle.is('expired') && this.runToolScope && this.runToolScope.allowed.length > 0 && this.checkRunToolScope(context).allowed) {
      return { allowed: true, reason: 'user_approved' };
    }

    // Default: needs prompt (interactive mode)
    return { allowed: false, reason: 'default' };
  }

  private planEditApproval: 'auto' | 'manual' | undefined;

  setPlanEditApproval(approval: 'auto' | 'manual' | undefined): void {
    this.planEditApproval = approval;
  }

  hasPlanPermissionPolicy(context: PermissionContext): boolean {
    return this.planEditApproval !== undefined && (
      PLAN_FILE_EDIT_TOOLS.has(context.requestedTool ?? context.tool)
      || context.tool === 'write_file' || context.tool === 'run_command' || context.tool === 'shell'
    );
  }

  requiresPlanApproval(context: PermissionContext): boolean {
    return this.hasPlanPermissionPolicy(context)
      && !(this.planEditApproval === 'auto' && PLAN_FILE_EDIT_TOOLS.has(context.requestedTool ?? context.tool));
  }

  /**
   * Record a user's decision using the legacy boolean API.
   * Approved permissions are saved to the project allowList when possible.
   */
  async recordDecision(context: PermissionContext, allowed: boolean): Promise<void> {
    // Always cache in session
    const merged = this.getMergedSettings();
    if (merged.rememberSession) {
      const cacheKey = this.getCacheKey(context);
      setBounded(this.sessionCache, cacheKey, allowed, MAX_SESSION_CACHE_ENTRIES);
    }

    // Build pattern for allowList/denyList
    const pattern = this.contextToPattern(context);

    // For path-based approvals, also generate a directory wildcard so future
    // writes in the same directory are auto-approved (trust the directory).
    // Only for approvals — denials stay exact to avoid over-blocking.
    const dirPattern = allowed && context.path
      ? this.buildDirectoryWildcard(context)
      : null;

    // Save to LOCAL project settings (approve once, don't ask again for this project)
    if (allowed && this.workspaceRoot) {
      try {
        const patterns = dirPattern ? [pattern, dirPattern] : [pattern];
        for (const p of patterns) {
          await addToLocalAllowList(this.workspaceRoot, p);
        }
        // Also update local cache
        if (!this.localSettings) {
          this.localSettings = { allowList: [] };
        }
        if (!this.localSettings.allowList) {
          this.localSettings.allowList = [];
        }
        for (const p of patterns) {
          if (!this.localSettings.allowList.includes(p)) {
            this.localSettings.allowList.push(p);
          }
        }
      } catch {
        // If local save fails, fall back to global
        this.addToAllowList(pattern);
        if (dirPattern) this.addToAllowList(dirPattern);
      }
    } else if (allowed) {
      // No workspace root - save to global
      this.addToAllowList(pattern);
      if (dirPattern) this.addToAllowList(dirPattern);
    } else {
      // Denied - add exact path only to denyList (no directory wildcards for denials)
      this.addToDenyList(pattern);
    }

    // Persist global settings if callback provided
    if (this.onPersist) {
      await this.onPersist(this.settings);
    }
  }

  async applyPromptDecision(context: PermissionContext, result: PermissionPromptResult): Promise<void> {
    const pattern = this.contextToPattern(context);
    const dirPattern = this.buildDirectoryWildcard(context);
    const allowPatterns = dirPattern ? [pattern, dirPattern] : [pattern];

    switch (result.decision) {
      case 'allow_once':
      case 'deny_once':
      case 'alternative':
        return;
      case 'allow_session': {
        if (!this.workspaceRoot) {
          return;
        }
        for (const entry of allowPatterns) {
          await addToSessionAllowList(this.workspaceRoot, entry);
        }
        this.sessionProjectSettings = {
          ...(this.sessionProjectSettings ?? {}),
          allowList: Array.from(new Set([...(this.sessionProjectSettings?.allowList ?? []), ...allowPatterns])),
          denyList: [...(this.sessionProjectSettings?.denyList ?? [])],
        };
        return;
      }
      case 'deny_session': {
        if (!this.workspaceRoot) {
          return;
        }
        await addToSessionDenyList(this.workspaceRoot, pattern);
        this.sessionProjectSettings = {
          ...(this.sessionProjectSettings ?? {}),
          allowList: [...(this.sessionProjectSettings?.allowList ?? [])],
          denyList: Array.from(new Set([...(this.sessionProjectSettings?.denyList ?? []), pattern])),
        };
        return;
      }
      case 'allow_always_project':
        await this.persistAllowPatterns('project', allowPatterns);
        return;
      case 'allow_prefix_project':
      case 'allow_prefix_user': {
        const prefixPattern = this.commandPrefixPattern(context);
        if (!prefixPattern) return;
        await this.persistAllowPatterns(result.decision === 'allow_prefix_user' ? 'user' : 'project', [prefixPattern]);
        return;
      }
      case 'deny_always_project': {
        if (!this.workspaceRoot) {
          this.addToDenyList(pattern);
          if (this.onPersist) {
            await this.onPersist(this.settings);
          }
          return;
        }
        await addToLocalDenyList(this.workspaceRoot, pattern);
        if (!this.localSettings) {
          this.localSettings = this.normalizeSettings({});
        }
        this.localSettings.denyList = Array.from(new Set([...(this.localSettings.denyList ?? []), pattern]));
        return;
      }
      case 'allow_always_user':
        await this.persistAllowPatterns('user', allowPatterns);
        return;
      case 'deny_always_user':
        this.addToDenyList(pattern);
        if (this.onPersist) {
          await this.onPersist(this.settings);
        }
        return;
    }
  }

  private async persistAllowPatterns(scope: 'project' | 'user', patterns: string[]): Promise<void> {
    if (scope === 'user' || !this.workspaceRoot) {
      for (const entry of patterns) {
        this.addToAllowList(entry);
      }
      if (this.onPersist) {
        await this.onPersist(this.settings);
      }
      return;
    }
    for (const entry of patterns) {
      await addToLocalAllowList(this.workspaceRoot, entry);
    }
    if (!this.localSettings) {
      this.localSettings = this.normalizeSettings({});
    }
    this.localSettings.allowList = Array.from(new Set([...(this.localSettings.allowList ?? []), ...patterns]));
  }

  /**
   * Pattern that approves every invocation of the context's executable
   * (e.g. run_command:git:*), regardless of its arguments.
   */
  private commandPrefixPattern(context: PermissionContext): string | null {
    const prefix = getCommandPrefix(context.command);
    return prefix ? PermissionManager.createPrefixPattern(context.tool, prefix) : null;
  }

  /**
   * Convert context to a pattern string for whitelist/blacklist
   */
  private contextToPattern(context: PermissionContext): string {
    const target = context.command || context.path ? this.getFullCommand(context) : '*';
    return `${context.tool}:${target}`;
  }

  /**
   * Build a directory-level wildcard pattern for path-based approvals.
   * E.g., write_file:/project/tests/foo.ts → write_file:/project/tests/*
   * This allows future writes in the same directory to be auto-approved.
   */
  private buildDirectoryWildcard(context: PermissionContext): string | null {
    if (!context.path) return null;
    const dir = path.dirname(context.path);
    // Don't create wildcards for root-level paths
    if (dir === '.' || dir === '/') return null;
    return `${context.tool}:${dir}/*`;
  }

  /**
   * Convert a PermissionContext to the { kind, target } shape used by matchesToolPattern.
   */
  private contextToCall(context: PermissionContext): { kind: string; target: string } {
    return { kind: context.tool, target: this.getFullCommand(context) };
  }

  /**
   * Check pattern-based allow/deny rules (denyPatterns, availableTools, excludedTools,
   * allowPatterns, allPathsAllowed, allUrlsAllowed).
   * Returns a decision when a pattern fires, or null to continue with normal flow.
   */
  private checkPatterns(context: PermissionContext): PermissionDecision | null {
    const settings = this.getMergedSettings();
    const call = this.contextToCall(context);

    // 0. The run scope from the CLI is checked before any merged policy so a
    //    local or extension allowlist cannot widen it. It names the tool the
    //    model called, not the capability the call maps to.
    const scoped = checkRunToolScope(this.getRunToolScope(), { kind: context.requestedTool ?? context.tool, target: call.target });
    if (!scoped.allowed) {
      return { allowed: false, reason: scoped.reason };
    }

    // 1. denyPatterns – always denied
    if (settings.denyPatterns?.length) {
      for (const p of settings.denyPatterns) {
        if (matchesToolPattern(p, call)) {
          return { allowed: false, reason: 'pattern_denied' };
        }
      }
    }

    // 2. availableTools – if non-empty, tool must appear in the list
    if (settings.availableTools?.length) {
      const inAvailable = settings.availableTools.some(p => matchesToolPattern(p, call));
      if (!inAvailable) {
        return { allowed: false, reason: 'not_in_available' };
      }
    }

    // 3. excludedTools – always denied
    if (settings.excludedTools?.length) {
      for (const p of settings.excludedTools) {
        if (matchesToolPattern(p, call)) {
          return { allowed: false, reason: 'excluded' };
        }
      }
    }

    // Imported and existing deny lists must also beat broad allowPatterns and path grants.
    const scopedDenial = this.checkScopedDenials(context) ?? this.checkDenyRules(context);
    // 4. allowPatterns – explicitly allowed
    if (settings.allowPatterns?.length) {
      for (const p of settings.allowPatterns) {
        if (matchesToolPattern(p, call)) {
          return scopedDenial ?? { allowed: true, reason: 'pattern_allowed' };
        }
      }
    }

    // 5. allPathsAllowed – allow any file-path tool
    const fileTools = new Set(['read_file', 'write_file', 'list_dir', 'delete_path', 'move_path', 'copy_path']);
    if (settings.allPathsAllowed && fileTools.has(context.tool)) {
      return scopedDenial ?? { allowed: true, reason: 'all_paths_allowed' };
    }

    // 6. allUrlsAllowed – allow url tool
    if (settings.allUrlsAllowed && context.tool === 'url') {
      return scopedDenial ?? { allowed: true, reason: 'all_urls_allowed' };
    }

    return null;
  }

  /**
   * Check if context matches the immutable security blacklist
   * This check CANNOT be bypassed by any mode, allowList, or user setting
   */
  private isSecurityBlacklisted(context: PermissionContext): boolean {
    return DEFAULT_SECURITY_BLACKLIST.some(pattern => this.matchesPattern(context, pattern));
  }

  /**
   * Check scoped allow/deny lists, returning a source-specific decision if matched.
   */
  private matchesScopedPattern(context: PermissionContext, pattern: string, action: 'allow' | 'deny', importedRules?: ImportedClaudeRule[]): boolean {
    const imported = importedRules?.find(rule => rule.pattern === pattern && rule.action === action);
    return imported ? matchesImportedClaudeRule(context, imported, this.workspaceRoot) : this.matchesPattern(context, pattern);
  }

  private checkScopedLists(
    context: PermissionContext,
    allowList: string[] | undefined,
    denyList: string[] | undefined,
    scope: 'session' | 'project' | 'user',
    importedRules?: ImportedClaudeRule[]
  ): PermissionDecision | null {
    const normalizedAllowList = allowList ?? [];
    const normalizedDenyList = denyList ?? [];

    if (normalizedDenyList.some(pattern => this.matchesScopedPattern(context, pattern, 'deny', importedRules))) {
      return {
        allowed: false,
        reason: scope === 'user' ? 'deny_list' : `${scope}_deny_list` as PermissionDecision['reason'],
      };
    }

    if (normalizedAllowList.some(pattern => this.matchesScopedPattern(context, pattern, 'allow', importedRules))) {
      return {
        allowed: true,
        reason: scope === 'user' ? 'allow_list' : `${scope}_allow_list` as PermissionDecision['reason'],
      };
    }

    return null;
  }

  private checkScopedDenials(context: PermissionContext): PermissionDecision | null {
    const scopes = [
      {
        denyList: this.sessionProjectSettings?.denyList,
        reason: 'session_deny_list' as const,
      },
      {
        denyList: this.localSettings?.denyList,
        importedRules: this.localSettings?.importedClaudeRules,
        reason: 'project_deny_list' as const,
      },
      ...[...this.workspaceSettings].reverse().map(scope => ({
        denyList: scope.denyList,
        importedRules: scope.importedClaudeRules,
        reason: 'project_deny_list' as const,
      })),
      {
        denyList: this.settings.denyList,
        importedRules: this.settings.importedClaudeRules,
        reason: 'deny_list' as const,
      },
    ];

    for (const scope of scopes) {
      if (scope.denyList?.some((pattern) => this.matchesScopedPattern(context, pattern, 'deny', scope.importedRules))) {
        return { allowed: false, reason: scope.reason };
      }
    }

    return null;
  }

  private checkDenyRules(context: PermissionContext): PermissionDecision | null {
    const rule = (this.getMergedSettings().rules ?? []).find((candidate) => (
      candidate.action === 'deny' && this.ruleMatches(context, candidate)
    ));
    return rule ? { allowed: false, reason: 'rule_match' } : null;
  }

  /**
   * Check custom rules (uses merged global + local settings)
   */
  private checkRules(context: PermissionContext): PermissionDecision | null {
    const merged = this.getMergedSettings();
    const rules = merged.rules || [];

    for (const rule of rules) {
      if (this.ruleMatches(context, rule)) {
        if (rule.action === 'allow') {
          return { allowed: true, reason: 'rule_match' };
        }
        if (rule.action === 'deny') {
          return { allowed: false, reason: 'rule_match' };
        }
        // 'prompt' action falls through to default behavior
      }
    }

    return null;
  }

  /**
   * Check if a rule matches the context
   */
  private ruleMatches(context: PermissionContext, rule: PermissionRule): boolean {
    // Tool must match
    if (rule.tool !== '*' && rule.tool !== context.tool) {
      return false;
    }

    // If pattern specified, it must match
    if (rule.pattern) {
      const fullCommand = this.getFullCommand(context);
      return this.globMatch(fullCommand, rule.pattern);
    }

    return true;
  }

  /**
   * Match context against a pattern string
   * Format: "tool:pattern" or just "pattern" for run_command
   * Supports prefix patterns like "write_file:*" and directory-specific patterns
   */
  private matchesPattern(context: PermissionContext, pattern: string): boolean {
    // Parse pattern
    const colonIndex = pattern.indexOf(':');
    let toolPattern: string;
    let commandPattern: string;

    if (colonIndex !== -1) {
      toolPattern = pattern.substring(0, colonIndex);
      commandPattern = pattern.substring(colonIndex + 1);
    } else {
      // Assume run_command if no tool specified
      toolPattern = 'run_command';
      commandPattern = pattern;
    }

    // Check tool match
    if (toolPattern !== '*' && toolPattern !== context.tool) {
      return false;
    }

    // Handle prefix patterns (tool:*)
    if (commandPattern === '*') {
      return true;
    }

    // Handle directory/workspace-specific prefix patterns
    if (commandPattern.endsWith(':*')) {
      const prefix = commandPattern.slice(0, -2);
      const fullCommand = this.getFullCommand(context);
      
      // Check if the command/path starts with the prefix
      if (fullCommand.startsWith(prefix)) {
        // Ensure it's a proper prefix (either exact match or followed by separator)
        return fullCommand === prefix || 
               fullCommand.startsWith(prefix + ' ') || 
               fullCommand.startsWith(prefix + '/') ||
               fullCommand.startsWith(prefix + path.sep);
      }
      return false;
    }

    // Handle workspace-relative patterns like "write_file:src/*" or "write_file:src/core/*"
    if (this.workspaceRoot && commandPattern.includes('/*')) {
      // For file operations, check if the path matches the workspace pattern
      if (context.path) {
        // Any pattern containing /* is treated as a workspace-relative glob pattern
        // This handles src/*, src/core/*, tests/unit/*, etc.
        const workspacePattern = path.join(this.workspaceRoot, commandPattern);
        const resolvedPath = path.resolve(this.workspaceRoot, context.path);
        return this.globMatch(resolvedPath, workspacePattern);
      }
    }

    // Check command/path match with standard glob matching
    const fullCommand = this.getFullCommand(context);
    return this.globMatch(fullCommand, commandPattern);
  }

  /**
   * Get full command string from context
   */
  private getFullCommand(context: PermissionContext): string {
    if (context.command) {
      return formatShellCommand(context.command, context.args);
    }
    if (context.path) {
      return context.path;
    }
    return context.tool;
  }

  /**
   * Simple glob matching (* for wildcards)
   */
  private globMatch(text: string, pattern: string): boolean {
    // Convert glob pattern to regex
    const regexPattern = pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&') // Escape regex chars
      .replace(/\*/g, '.*') // Convert * to .*
      .replace(/\?/g, '.'); // Convert ? to .

    const regex = new RegExp(`^${regexPattern}$`, 'i');
    return regex.test(text);
  }

  /**
   * Generate cache key from context
   */
  private getCacheKey(context: PermissionContext): string {
    return JSON.stringify([context.tool, context.command && this.getFullCommand(context), context.path]);
  }

  /**
   * Clear session cache
   */
  clearCache(): void {
    this.sessionCache.clear();
  }

  /**
   * Get session cache stats
   */
  getCacheStats(): { size: number; entries: string[] } {
    return {
      size: this.sessionCache.size,
      entries: Array.from(this.sessionCache.keys())
    };
  }

  /**
   * Add to allowList dynamically
   */
  addToAllowList(pattern: string): void {
    if (!this.settings.allowList) {
      this.settings.allowList = [];
    }
    if (!this.settings.allowList.includes(pattern)) {
      this.settings.allowList.push(pattern);
    }
  }

  /**
   * Add to denyList dynamically
   */
  addToDenyList(pattern: string): void {
    if (!this.settings.denyList) {
      this.settings.denyList = [];
    }
    if (!this.settings.denyList.includes(pattern)) {
      this.settings.denyList.push(pattern);
    }
  }

  /**
   * Remove from allowList
   */
  async removeFromAllowList(pattern: string): Promise<boolean> {
    if (!this.settings.allowList) return false;
    const index = this.settings.allowList.indexOf(pattern);
    if (index !== -1) {
      this.settings.allowList.splice(index, 1);
      this.settings.importedClaudeRules = this.settings.importedClaudeRules?.filter(rule => rule.pattern !== pattern || rule.action !== 'allow');
      if (this.onPersist) {
        await this.onPersist(this.settings);
      }
      return true;
    }
    return false;
  }

  /**
   * Remove from denyList
   */
  async removeFromDenyList(pattern: string): Promise<boolean> {
    if (!this.settings.denyList) return false;
    const index = this.settings.denyList.indexOf(pattern);
    if (index !== -1) {
      this.settings.denyList.splice(index, 1);
      this.settings.importedClaudeRules = this.settings.importedClaudeRules?.filter(rule => rule.pattern !== pattern || rule.action !== 'deny');
      if (this.onPersist) {
        await this.onPersist(this.settings);
      }
      return true;
    }
    return false;
  }

  /**
   * Get current allowList
   */
  getAllowList(): string[] {
    return [...(this.settings.allowList || [])];
  }

  /**
   * Get current denyList
   */
  getDenyList(): string[] {
    return [...(this.settings.denyList || [])];
  }

  /**
   * Get current settings (for display)
   */
  getEffectiveSettings(): PermissionSettings {
    return structuredClone(this.getMergedSettings());
  }

  getSettings(): PermissionSettings {
    return {
      ...this.settings,
      allowList: [...(this.settings.allowList || [])],
      denyList: [...(this.settings.denyList || [])],
      rules: [...(this.settings.rules || [])],
      allowPatterns: [...(this.settings.allowPatterns || [])],
      denyPatterns: [...(this.settings.denyPatterns || [])],
      availableTools: [...(this.settings.availableTools || [])],
      excludedTools: [...(this.settings.excludedTools || [])],
    };
  }

  /**
   * Create a prefix pattern for a tool (e.g., write_file:src:*)
   */
  static createPrefixPattern(tool: string, prefix: string): string {
    return `${tool}:${prefix}:*`;
  }

  /**
   * Create a workspace-relative pattern (e.g., write_file:src/*)
   */
  static createWorkspacePattern(tool: string, workspaceDir: string): string {
    return `${tool}:${workspaceDir}/*`;
  }

  /**
   * Create a tool wildcard pattern (e.g., write_file:*)
   */
  static createToolWildcardPattern(tool: string): string {
    return `${tool}:*`;
  }

  /**
   * Add a prefix pattern to allowList
   */
  addPrefixPattern(tool: string, prefix: string): void {
    const pattern = PermissionManager.createPrefixPattern(tool, prefix);
    this.addToAllowList(pattern);
  }

  /**
   * Add a workspace-relative pattern to allowList
   */
  addWorkspacePattern(tool: string, workspaceDir: string): void {
    const pattern = PermissionManager.createWorkspacePattern(tool, workspaceDir);
    this.addToAllowList(pattern);
  }

  /**
   * Add a tool wildcard pattern to allowList
   */
  addToolWildcardPattern(tool: string): void {
    const pattern = PermissionManager.createToolWildcardPattern(tool);
    this.addToAllowList(pattern);
  }

  getWhitelist(): string[] {
    return this.getAllowList();
  }

  getBlacklist(): string[] {
    return this.getDenyList();
  }

  async removeFromWhitelist(pattern: string): Promise<boolean> {
    return this.removeFromAllowList(pattern);
  }

  async removeFromBlacklist(pattern: string): Promise<boolean> {
    return this.removeFromDenyList(pattern);
  }

  addToWhitelist(pattern: string): void {
    this.addToAllowList(pattern);
  }

  addToBlacklist(pattern: string): void {
    this.addToDenyList(pattern);
  }

  getPermissionSnapshot(userConfigPath: string): PermissionSnapshot {
    const effective = this.getMergedSettings();
    const effectiveAllowList = Array.from(new Set([
      ...(effective.allowList ?? []),
      ...(this.sessionProjectSettings?.allowList ?? []),
    ]));
    const effectiveDenyList = Array.from(new Set([
      ...(effective.denyList ?? []),
      ...(this.sessionProjectSettings?.denyList ?? []),
    ]));

    return {
      mode: this.mode,
      rememberSession: effective.rememberSession !== false,
      session: {
        path: this.workspaceRoot ? getSessionPermissionsPath(this.workspaceRoot) : '(project session unavailable)',
        allowList: [...(this.sessionProjectSettings?.allowList ?? [])],
        denyList: [...(this.sessionProjectSettings?.denyList ?? [])],
      },
      project: {
        path: this.workspaceRoot
          ? path.join(this.workspaceRoot, '.autohand', 'settings.local.json')
          : '(project unavailable)',
        allowList: [...(this.localSettings?.allowList ?? [])],
        denyList: [...(this.localSettings?.denyList ?? [])],
      },
      user: {
        path: userConfigPath,
        allowList: [...(this.settings.allowList ?? [])],
        denyList: [...(this.settings.denyList ?? [])],
      },
      effective: {
        path: 'merged',
        allowList: effectiveAllowList,
        denyList: effectiveDenyList,
      },
    };
  }
}
