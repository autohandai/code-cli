/**
 * ACP Mode Type Definitions
 * Constants, session state, and helpers for native ACP integration.
 */

import type { ToolKind, SessionConfigOption } from "@agentclientprotocol/sdk";
import type { BuiltInProviderName, LoadedConfig, ReasoningEffort } from "../../types.js";
import {
  getProviderDefaultModel,
  getProviderModelOptions,
  type ModelCatalogEntry,
  normalizeAutohandAICloudModelId,
  resolveModelEffort,
  getProviderRunnableModelIds,
  mergeModelIds,
} from "../../providers/modelCatalog.js";
import { AUTOHAND_AI_LOCAL_CODING_MODEL_FALLBACKS } from "../../providers/autohandAILocalSetup.js";
import { isAutohandInferenceEnabled } from "../../featureFlags.js";

// ============================================================================
// Hook Lifecycle Notification Constants
// ============================================================================

/**
 * Hook notification method strings for ACP ext notifications.
 * Mirrors RPC_NOTIFICATIONS hook constants for parity with the VS Code extension.
 */
export const ACP_HOOK_NOTIFICATIONS = {
  HOOK_PROGRAM_STATUS: 'autohand.hook.programStatus',
  HOOK_PRE_TOOL: "autohand.hook.preTool",
  HOOK_POST_TOOL: "autohand.hook.postTool",
  HOOK_FILE_MODIFIED: "autohand.hook.fileModified",
  HOOK_PRE_PROMPT: "autohand.hook.prePrompt",
  HOOK_POST_RESPONSE: "autohand.hook.postResponse",
  HOOK_SESSION_ERROR: "autohand.hook.sessionError",
  HOOK_STOP: "autohand.hook.stop",
  HOOK_SESSION_START: "autohand.hook.sessionStart",
  HOOK_SESSION_END: "autohand.hook.sessionEnd",
  HOOK_SUBAGENT_STOP: "autohand.hook.subagentStop",
  HOOK_PERMISSION_REQUEST: "autohand.hook.permissionRequest",
  HOOK_NOTIFICATION: "autohand.hook.notification",
  HOOK_REVIEW_START: "autohand.hook.reviewStart",
  HOOK_REVIEW_END: "autohand.hook.reviewEnd",
  HOOK_REVIEW_PAUSED: "autohand.hook.reviewPaused",
  HOOK_REVIEW_FAILED: "autohand.hook.reviewFailed",
  HOOK_REVIEW_COMPLETED: "autohand.hook.reviewCompleted",
  // Setup wizard notifications
  SETUP_STARTED: "autohand.setup.started",
  SETUP_STEP_START: "autohand.setup.stepStart",
  SETUP_STEP_COMPLETE: "autohand.setup.stepComplete",
  SETUP_CANCELLED: "autohand.setup.cancelled",
  SETUP_ERROR: "autohand.setup.error",
  SETUP_COMPLETE: "autohand.setup.complete",
} as const;

// ============================================================================
// Tool Kind Mapping
// ============================================================================

/**
 * Maps internal tool names to ACP ToolKind values.
 * Used to classify tool calls for the ACP UI.
 */
export const TOOL_KIND_MAP: Record<string, ToolKind> = {
  // Read operations
  read_file: "read",
  list_tree: "read",
  list_directory: "read",
  file_stats: "read",
  file_info: "read",

  // Search operations
  find_grep: "search",
  fff_find: "search",
  find: "search",
  web_search: "fetch",
  web_repo: "fetch",

  // Edit operations
  write_file: "edit",
  append_file: "edit",
  apply_patch: "edit",
  format_file: "edit",
  replace_in_file: "edit",
  search_replace: "edit",
  create_directory: "edit",
  copy_path: "edit",

  // Move/delete operations
  rename_path: "move",
  delete_path: "delete",

  // Execute operations
  run_command: "execute",
  run_tool_script: "execute",
  custom_command: "execute",
  git_status: "execute",
  git_diff: "execute",
  git_commit: "execute",
  git_add: "execute",
  git_init: "execute",
  git_log: "execute",
  git_list_untracked: "execute",
  git_checkout: "execute",
  git_branch: "execute",

  // Dependencies
  dependency_add: "execute",
  dependency_remove: "execute",
  dependency_update: "execute",
  dependency_list: "read",

  // Think/plan operations
  todo_write: "think",
  plan: "think",
  smart_context_cropper: "think",
  thinking: "think",

  // Memory/other operations
  save_memory: "other",
  recall_memory: "other",
  tools_registry: "other",
  tool_search: "other",
  get_goal: "think",
  create_goal: "think",
  create_goal_from_template: "think",
  update_goal: "think",
  clear_goal: "think",
  list_goal_templates: "read",
  enqueue_goal: "think",
  list_goal_queue: "read",
  start_queued_goal: "think",
  dequeue_goal: "think",
  remove_queued_goal: "think",
  skill: "other",
  sleep: "other",
  project_info: "read",
  workspace_info: "read",

  // MCP tools (prefixed with mcp__)
  // These are dynamically matched via resolveToolKind()
};

/**
 * Human-readable display names for tools.
 */
export const TOOL_DISPLAY_NAMES: Record<string, string> = {
  // Read operations
  read_file: "Read",
  list_tree: "List",
  tool_search: "Search tools",
  skill: "Skill",
  sleep: "Wait",
  list_directory: "List",
  file_stats: "Stats",
  file_info: "Info",

  // Search operations
  find_grep: "Search",
  fff_find: "Find files",
  find: "Search",
  search: "Search",
  search_files: "Search",
  search_with_context: "Search",
  semantic_search: "Search",
  web_search: "Web Search",
  web_repo: "Web Repo",

  // Edit operations
  write_file: "Write",
  append_file: "Append",
  apply_patch: "Patch",
  notebook_edit: "Notebook",
  format_file: "Format",
  replace_in_file: "Replace",
  search_replace: "Replace",
  create_directory: "Create",
  copy_path: "Copy",

  // Move/delete operations
  rename_path: "Rename",
  delete_path: "Delete",

  // Execute operations
  run_command: "Run",
  run_tool_script: "Run script",
  custom_command: "Custom",
  git_status: "Git Status",
  git_diff: "Git Diff",
  git_commit: "Git Commit",
  git_add: "Git Add",
  git_init: "Git Init",
  git_log: "Git Log",
  git_list_untracked: "Git Untracked",
  git_checkout: "Git Checkout",
  git_branch: "Git Branch",

  // Dependencies
  dependency_add: "Add Dep",
  dependency_remove: "Remove Dep",
  dependency_update: "Update Dep",
  dependency_list: "List Deps",

  // Think/plan operations
  todo_write: "Todo",
  plan: "Plan",
  smart_context_cropper: "Thinking",
  thinking: "Thinking",

  // Memory/other
  save_memory: "Save Memory",
  recall_memory: "Recall Memory",
  tools_registry: "Tools",
  get_goal: "Get Goal",
  create_goal: "Create Goal",
  create_goal_from_template: "Goal Template",
  update_goal: "Update Goal",
  clear_goal: "Clear Goal",
  list_goal_templates: "Goal Templates",
  enqueue_goal: "Queue Goal",
  list_goal_queue: "Goal Queue",
  start_queued_goal: "Start Queued Goal",
  dequeue_goal: "Dequeue Goal",
  remove_queued_goal: "Remove Queued Goal",
  project_info: "Project Info",
  workspace_info: "Workspace Info",
};

/**
 * Resolve the ACP ToolKind for a given tool name.
 * Falls back to 'other' for unknown tools.
 */
export function resolveToolKind(toolName: string): ToolKind {
  // Direct match
  if (toolName in TOOL_KIND_MAP) {
    return TOOL_KIND_MAP[toolName];
  }

  // MCP tools follow naming: mcp__<server>__<tool>
  if (toolName.startsWith("mcp__")) {
    return "execute";
  }

  return "other";
}

/**
 * Resolve the display name for a given tool name.
 */
export function resolveToolDisplayName(toolName: string): string {
  if (toolName in TOOL_DISPLAY_NAMES) {
    return TOOL_DISPLAY_NAMES[toolName];
  }

  // MCP tools: format as "MCP: server/tool"
  if (toolName.startsWith("mcp__")) {
    const parts = toolName.split("__");
    if (parts.length >= 3) {
      return `MCP: ${parts[1]}/${parts.slice(2).join("/")}`;
    }
  }

  // Fallback: convert snake_case to Title Case
  return toolName
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// ============================================================================
// Default ACP Commands (Slash Commands)
// ============================================================================

export interface AcpCommand {
  name: string;
  description: string;
}

/**
 * Slash commands exposed to the ACP client UI.
 * Mirrors the external adapter's command list for Zed compatibility.
 */
export const DEFAULT_ACP_COMMANDS: AcpCommand[] = [
  { name: "help", description: "Show available commands" },
  { name: "new", description: "Start a new conversation" },
  { name: "model", description: "Select or change the model" },
  { name: "resume", description: "Resume a previous session" },
  { name: "sessions", description: "List recent sessions" },
  { name: "session", description: "Show current session info" },
  { name: "status", description: "Show Autohand status" },
  { name: "undo", description: "Undo the last file change" },
  { name: "init", description: "Create AGENTS.md file" },
  { name: "memory", description: "Manage conversation memory" },
  { name: "skills", description: "List available skills" },
  { name: "export", description: "Export conversation" },
  { name: "permissions", description: "Manage tool permissions" },
  { name: "feedback", description: "Send feedback to Autohand" },
  { name: "agents", description: "List available agents" },
  { name: "hooks", description: "Manage lifecycle hooks" },
  { name: "automode", description: "Toggle autonomous agent loop" },
  { name: "autoresearch", description: "Manage autonomous experiment loops" },
  { name: "add-dir", description: "Add additional working directory" },
  { name: "share", description: "Share session transcript" },
  { name: "formatters", description: "Manage code formatters" },
  { name: "lint", description: "Run code linting" },
  { name: "mcp", description: "Manage MCP servers" },
  {
    name: "mcp install",
    description: "Browse and install community MCP servers",
  },
  { name: "sync", description: "Sync settings with cloud" },
  { name: "history", description: "Show conversation history" },
  { name: "about", description: "Show Autohand version and links" },
  { name: "plan", description: "Toggle plan mode" },
  { name: "goal", description: "Manage persistent goals and queued goal work" },
  { name: "ide", description: "IDE integration settings" },
  { name: "search", description: "Configure web search" },
  { name: "login", description: "Sign in to Autohand account" },
  { name: "logout", description: "Sign out of Autohand account" },
  { name: "learn", description: "Analyze project and recommend skills" },
  { name: "skills search", description: "Search community skills" },
  { name: "skills trending", description: "Show trending community skills" },
  { name: "skills remove", description: "Remove an installed skill" },
];

// ============================================================================
// Default ACP Modes
// ============================================================================

export interface AcpMode {
  id: string;
  name: string;
  description: string;
}

/**
 * Session modes available in the ACP UI.
 */
export const DEFAULT_ACP_MODES: AcpMode[] = [
  {
    id: "default",
    name: "Ask",
    description: "Ask before actions that need approval",
  },
  {
    id: "plan",
    name: "Plan",
    description: "Inspect and plan without making changes",
  },
  {
    id: "yolo",
    name: "YOLO",
    description: "Auto-approve actions without interruption",
  },
  {
    id: "automode",
    name: "Auto",
    description: "Run an interactive autonomous workflow",
  },
];

// ============================================================================
// Session State
// ============================================================================

/**
 * ACP session state - simplified vs. the external adapter's subprocess-heavy state.
 * No stdout buffer, no conversation file watching, no subprocess fields.
 */
export interface AcpSessionState {
  sessionId: string;
  modeId: string;
  modelId: string;
  workspaceRoot: string;
  createdAt: number;
  abortController: AbortController;
  /** Number of prompts processed in this session (used for title generation). */
  promptCount: number;
}

// ============================================================================
// Helper Functions
// ============================================================================

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: "None", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
};

export function buildReasoningOption(model: ModelCatalogEntry | undefined, selected?: ReasoningEffort): SessionConfigOption | undefined {
  const currentValue = resolveModelEffort(model, selected);
  if (!currentValue || !model?.reasoningEfforts) return undefined;
  return {
    type: "select",
    id: "reasoning_effort",
    name: "Reasoning Effort",
    category: "reasoning",
    currentValue,
    options: model.reasoningEfforts.map(value => ({ value, name: EFFORT_LABELS[value] })),
  };
}

/**
 * Build ACP config options from the loaded config.
 */
export function buildConfigOptions(
  config: LoadedConfig,
  allowedModels?: readonly string[],
): SessionConfigOption[] {
  const options: SessionConfigOption[] = [];

  const currentModel = resolveDefaultModel(config);
  const cloudModels = config.provider === "autohandai" && config.autohandai?.plan !== "local"
    ? new Map(getProviderModelOptions("autohandai").map(model => [model.id, model]))
    : undefined;

  options.push({
    type: "select",
    id: "model",
    name: "Model",
    description: "Select the model used for this session",
    category: "model",
    options: parseAvailableModels(config, allowedModels).map(value => {
      const model = cloudModels?.get(value);
      const name = model?.displayName ?? value.split("/").pop() ?? value;
      if (!cloudModels) return { value, name };
      return { value, name, _meta: { autohand: {
        reasoningEfforts: model?.reasoningEfforts ?? [],
        defaultReasoningEffort: model?.reasoningEffort,
        displayName: model?.displayName,
        contextWindow: model?.contextWindow,
      } } };
    }),
    currentValue: currentModel,
  });

  const currentEntry = cloudModels?.get(normalizeAutohandAICloudModelId(currentModel) ?? currentModel);
  const reasoning = buildReasoningOption(currentEntry, config.autohandai?.reasoningEffort);
  if (reasoning) options.push(reasoning);

  // Thinking level
  options.push({
    type: "select",
    id: "thinking_level",
    name: "Thinking Level",
    description: "Control the depth of LLM reasoning",
    options: [
      { value: "none", name: "None" },
      { value: "normal", name: "Normal" },
      { value: "extended", name: "Extended" },
    ],
    currentValue: "normal",
  });

  // Auto-commit
  options.push({
    type: "select",
    id: "auto_commit",
    name: "Auto Commit",
    description: "Automatically commit changes with LLM-generated messages",
    options: [
      { value: "off", name: "Off" },
      { value: "on", name: "On" },
    ],
    currentValue: "off",
  });

  // Context compaction — default enabled; ACP sessions can toggle via applyAcpConfigOption
  // contextCompact is a CLI option, not stored in LoadedConfig, so default to true
  const contextCompactEnabled = true;
  options.push({
    type: "select",
    id: "context_compact",
    name: "Context Compaction",
    description: "Automatically compact context when sessions grow long",
    options: [
      { value: "on", name: "On" },
      { value: "off", name: "Off" },
    ],
    currentValue: contextCompactEnabled ? "on" : "off",
  });

  return options;
}

/**
 * Parse available models from config, returning a list of model IDs.
 */
function hasProviderModel(value: unknown): value is { model: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "model" in value &&
    typeof (value as { model?: unknown }).model === "string"
  );
}

function isBuiltInProviderName(value: string): value is BuiltInProviderName {
  return [
    "openrouter",
    "anthropic",
    "ollama",
    "llamacpp",
    "openai",
    "mlx",
    "llmgateway",
    "azure",
    "zai",
    "sakana",
    "vertexai",
    "xai",
    "cerebras",
    "nvidia",
    "deepseek",
    "bedrock",
    "autohandai",
  ].includes(value);
}

/** The on-device plan runs MLX models; a hosted id left over from the cloud plan is not one of them. */
function localAutohandModels(config: LoadedConfig): string[] | undefined {
  if (config.provider !== "autohandai" || config.autohandai?.plan !== "local") return undefined;
  const configured = config.autohandai.model;
  const hosted = new Set(getProviderModelOptions("autohandai").map((model) => model.id));
  return mergeModelIds(
    configured && !hosted.has(configured) ? [configured] : [],
    AUTOHAND_AI_LOCAL_CODING_MODEL_FALLBACKS.map((model) => model.id),
  );
}

export function parseAvailableModels(config: LoadedConfig, allowedModels?: readonly string[]): string[] {
  const local = localAutohandModels(config);
  if (local) return local;
  const models: string[] = [];

  const providerName = config.provider ?? "openrouter";
  const providerConfig = (config as unknown as Record<string, unknown>)[providerName];
  const catalogProvider = providerName === "autohandai" && !isAutohandInferenceEnabled(config)
    ? "openrouter"
    : isBuiltInProviderName(providerName)
      ? providerName
      : "openrouter";
  const catalogModels = getProviderRunnableModelIds(catalogProvider).filter(model => allowedModels === undefined || allowedModels.includes(model));

  // A configured model is useful for custom providers, but Autohand AI must
  // only expose models its own catalog supports. A stale persisted selection
  // cannot become a selectable model for a provider that will reject it.
  if (
    hasProviderModel(providerConfig) &&
    (providerName !== "autohandai" || (
      isAutohandInferenceEnabled(config) &&
      catalogModels.includes(providerConfig.model)
    ))
  ) {
    models.push(providerConfig.model);
  }
  return mergeModelIds(models, catalogModels);
}

/**
 * Resolve the default mode ID based on config.
 */
export function resolveDefaultMode(config?: LoadedConfig): string {
  if (config?.permissions?.mode === "unrestricted") return "yolo";
  if (config?.permissions?.mode === "restricted") return "plan";
  return "default";
}

/**
 * Resolve the default model ID from config.
 */
export function resolveDefaultModel(config: LoadedConfig): string {
  const local = localAutohandModels(config);
  if (local?.[0]) return local[0];
  const providerName = config.provider ?? "openrouter";
  if (providerName === "autohandai" && !isAutohandInferenceEnabled(config)) {
    return getProviderDefaultModel("openrouter");
  }
  const providerConfig = (config as unknown as Record<string, unknown>)[providerName];
  if (hasProviderModel(providerConfig)) {
    return providerConfig.model;
  }
  return isBuiltInProviderName(providerName)
    ? getProviderDefaultModel(providerName, getProviderDefaultModel("openrouter"))
    : getProviderDefaultModel("openrouter");
}
