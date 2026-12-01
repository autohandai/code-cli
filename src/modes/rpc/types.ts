/**
 * RPC Mode Type Definitions
 * JSON-RPC 2.0 protocol types for VS Code extension communication
 * Spec: https://www.jsonrpc.org/specification
 */
import type { PermissionPromptDecision, PermissionPromptResult } from '../../permissions/types.js';
import type { AuthUser, McpServerConfigEntry, ToolRegistryEntry, TurnOutcome } from '../../types.js';
import type { AgentDefinition } from '../../core/agents/AgentRegistry.js';
import type { AgentRunTerminalStatus } from '../../core/agents/AgentRunStore.js';
import type {
  ExperimentConstraintConfig,
  ExperimentRetentionConfig,
  ExperimentSamplingConfig,
  OptimizationDirection,
  SecondaryObjectiveConfig,
  SubagentDelegationConfig,
} from '../../autoresearch/session.js';
import type {
  AutoresearchHistoryAttempt,
  ExperimentComparison,
  PruneArtifactsResult,
} from '../../autoresearch/analysis.js';
import type { DecisionRecord, EvaluationRecord } from '../../autoresearch/ledger.js';

// ============================================================================
// Blueprint answer-only contract
// ============================================================================

export type RpcClientContext = 'vscode' | 'browser' | 'blueprint';

export type BlueprintArtifactClass =
  | 'code'
  | 'source_snippet'
  | 'symbol'
  | 'repository_path'
  | 'comment'
  | 'diff'
  | 'lineage'
  | 'rationale'
  | 'design_record'
  | 'document_chunk'
  | 'media_chunk'
  | 'binary_media'
  | 'credential';

export type InferenceDestination =
  | { kind: 'in_process'; provider?: string }
  | { kind: 'local_subprocess'; provider: string }
  | { kind: 'local_service'; provider: string; origin: string }
  | { kind: 'hosted'; provider: string; origin?: string }
  | { kind: 'opaque' };

export type AuthenticationState =
  | 'not_required'
  | 'configured'
  | 'missing'
  | 'unknown';

export interface BlueprintCliIdentity {
  invocationPath: string;
  resolvedPath: string;
  symlinkChain: Array<{ path: string; target: string }>;
  package: {
    name: string;
    version: string;
    commit?: string;
  };
  artifacts: Array<{
    path: string;
    size: number;
    sha256: string;
  }>;
  identityHash: string;
}

export interface RuntimeFacts {
  cliVersion: string;
  answerContractVersion: 1;
  cliIdentity: BlueprintCliIdentity;
  providerId: string;
  model?: string;
  authentication: AuthenticationState;
  clientContext: RpcClientContext;
  answerOnly: boolean;
  permissionMode: 'restricted';
  toolsEnabled: false;
  hooksEnabled: false;
  mcpEnabled: false;
  memoryEnabled: false;
  sessionPersistenceEnabled: false;
  inferenceDestination: InferenceDestination;
}

export interface BlueprintAnswerEnvelope {
  contractVersion: 1;
  policyHash: string;
  artifacts: Array<{
    id: string;
    class: BlueprintArtifactClass;
    content: string;
  }>;
  outputSchema: Record<string, unknown>;
}

export interface BlueprintAnswerResult {
  contractVersion: 1;
  result: unknown;
  providerId: string;
  model?: string;
  inferenceDestination: InferenceDestination;
}

// ============================================================================
// JSON-RPC 2.0 Base Types
// ============================================================================

/**
 * JSON-RPC 2.0 Request object
 * A request without an id is a Notification (no response expected)
 */
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params?: JsonRpcParams;
  id?: JsonRpcId;
}

/**
 * JSON-RPC 2.0 Response object
 * Must contain either result or error, never both
 */
export interface JsonRpcResponse {
  jsonrpc: '2.0';
  result?: unknown;
  error?: JsonRpcError;
  id: JsonRpcId;
}

/**
 * JSON-RPC 2.0 Error object
 */
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * Valid ID types for JSON-RPC 2.0
 * null is used when the request id cannot be determined (e.g., parse error)
 */
export type JsonRpcId = string | number | null;

/**
 * Valid params types for JSON-RPC 2.0
 * Can be object (named params) or array (positional params)
 */
export type JsonRpcParams = Record<string, unknown> | unknown[];

/**
 * A batch is an array of requests/responses
 */
export type JsonRpcBatch<T> = T[];

// ============================================================================
// JSON-RPC 2.0 Standard Error Codes
// ============================================================================

export const JSON_RPC_ERROR_CODES = {
  // Standard JSON-RPC 2.0 errors
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,

  // Server errors (reserved for implementation-defined errors: -32000 to -32099)
  EXECUTION_ERROR: -32000,
  PERMISSION_DENIED: -32001,
  TIMEOUT: -32002,
  AGENT_BUSY: -32003,
  ABORTED: -32004,
  INITIALIZATION_FAILED: -32010,
  AUTHENTICATION_REQUIRED: -32011,
  ANSWER_CONTRACT_INVALID: -32012,
  OUTPUT_LIMIT_EXCEEDED: -32013,
  PROFILE_VIOLATION: -32014,
  INFERENCE_DESTINATION_BLOCKED: -32015,
  OUTPUT_INVALID: -32016,
} as const;

export type JsonRpcErrorCode = (typeof JSON_RPC_ERROR_CODES)[keyof typeof JSON_RPC_ERROR_CODES];

// ============================================================================
// Autohand RPC Methods
// ============================================================================

/**
 * Available RPC methods (Client -> Server requests)
 */
export const RPC_METHODS = {
  // Client -> Server requests
  RUNTIME_INSPECT: 'autohand.runtimeInspect',
  ANSWER: 'autohand.answer',
  LOGIN_BEGIN: 'autohand.login.begin',
  LOGIN_POLL: 'autohand.login.poll',
  LOGIN_CANCEL: 'autohand.login.cancel',
  PROMPT: 'autohand.prompt',
  STEP_DECISION: 'autohand.stepDecision',
  ABORT: 'autohand.abort',
  RESET: 'autohand.reset',
  GET_STATE: 'autohand.getState',
  GET_MESSAGES: 'autohand.getMessages',
  BROWSER_HANDOFF_CREATE: 'autohand.browserHandoff.create',
  BROWSER_HANDOFF_ATTACH: 'autohand.browserHandoff.attach',
  BROWSER_HANDOFF_ATTACH_LATEST: 'autohand.browserHandoff.attachLatest',
  BROWSER_CAPABILITIES_SET: 'autohand.browserCapabilities.set',
  PERMISSION_RESPONSE: 'autohand.permissionResponse',
  PERMISSION_ACKNOWLEDGED: 'autohand.permissionAcknowledged',
  DIRECTORY_ACCESS_RESPONSE: 'autohand.directoryAccessResponse',
  DIRECTORY_ACCESS_ACKNOWLEDGED: 'autohand.directoryAccessAcknowledged',
  // Multi-file change preview
  CHANGES_DECISION: 'autohand.changesDecision',
  // Skills management (non-interactive for RPC mode)
  GET_SKILLS_REGISTRY: 'autohand.getSkillsRegistry',
  INSTALL_SKILL: 'autohand.installSkill',
  // Auto-mode control
  AUTOMODE_START: 'autohand.automode.start',
  AUTOMODE_STATUS: 'autohand.automode.status',
  AUTOMODE_PAUSE: 'autohand.automode.pause',
  AUTOMODE_RESUME: 'autohand.automode.resume',
  AUTOMODE_CANCEL: 'autohand.automode.cancel',
  AUTOMODE_GET_LOG: 'autohand.automode.getLog',
  // Auto-research control
  AUTORESEARCH_START: 'autohand.autoresearch.start',
  AUTORESEARCH_STATUS: 'autohand.autoresearch.status',
  AUTORESEARCH_STOP: 'autohand.autoresearch.stop',
  AUTORESEARCH_HISTORY: 'autohand.autoresearch.history',
  AUTORESEARCH_REPLAY: 'autohand.autoresearch.replay',
  AUTORESEARCH_RESCORE: 'autohand.autoresearch.rescore',
  AUTORESEARCH_COMPARE: 'autohand.autoresearch.compare',
  AUTORESEARCH_PARETO: 'autohand.autoresearch.pareto',
  AUTORESEARCH_PIN: 'autohand.autoresearch.pin',
  AUTORESEARCH_PRUNE: 'autohand.autoresearch.prune',
  // Plan mode control
  PLAN_MODE_SET: 'autohand.planModeSet',
  // Session history
  GET_HISTORY: 'autohand.getHistory',
  GET_SESSION: 'autohand.getSession',
  SESSION_ATTACH: 'autohand.session.attach',
  // YOLO mode control
  YOLO_SET: 'autohand.yoloSet',
  YOLO_SET_COMPAT: 'autohand.yolo.set',
  // MCP (Model Context Protocol) management
  MCP_LIST_SERVERS: 'autohand.mcp.listServers',
  MCP_LIST_TOOLS: 'autohand.mcp.listTools',
  MCP_SET_VSCODE_TOOLS: 'autohand.mcp.setVscodeTools',
  MCP_INVOKE_RESPONSE: 'autohand.mcp.invokeResponse',
  MCP_GET_SERVER_CONFIGS: 'autohand.mcp.getServerConfigs',
  LEARN_RECOMMEND: 'autohand.learn.recommend',
  LEARN_UPDATE: 'autohand.learn.update',
  LEARN_GENERATE: 'autohand.learn.generate',
  SKILLS_SEARCH: 'autohand.skills.search',
  SKILLS_TRENDING: 'autohand.skills.trending',
  SKILLS_REMOVE: 'autohand.skills.remove',
  SKILLS_INSTALL: 'autohand.skills.install',
  // SDK control methods
  SET_PERMISSION_MODE: 'autohand.permissionModeSet',
  SET_MODEL: 'autohand.modelSet',
  SET_MAX_THINKING_TOKENS: 'autohand.maxThinkingTokensSet',
  APPLY_FLAG_SETTINGS: 'autohand.applyFlagSettings',
  GET_SUPPORTED_MODELS: 'autohand.getSupportedModels',
  GET_SUPPORTED_COMMANDS: 'autohand.getSupportedCommands',
  GET_SUPPORTED_AGENTS: 'autohand.getSupportedAgents',
  GET_TOOLS_REGISTRY: 'autohand.getToolsRegistry',
  GET_CONTEXT_USAGE: 'autohand.getContextUsage',
  RELOAD_PLUGINS: 'autohand.reloadPlugins',
  GET_ACCOUNT_INFO: 'autohand.getAccountInfo',
  MCP_TOGGLE_SERVER: 'autohand.mcp.toggleServer',
  MCP_RECONNECT_SERVER: 'autohand.mcp.reconnectServer',
  MCP_SET_SERVERS: 'autohand.mcp.setServers',
  // Context compaction control
  SET_CONTEXT_COMPACT: 'autohand.setContextCompact',
  // Setup wizard
  SETUP: 'autohand.setup',
  GOAL_GET: 'autohand.goal.get',
  GOAL_CREATE: 'autohand.goal.create',
  GOAL_UPDATE: 'autohand.goal.update',
  GOAL_CLEAR: 'autohand.goal.clear',
  GOAL_QUEUE: 'autohand.goal.queue',
  GOAL_START_QUEUED: 'autohand.goal.startQueued',
  GOAL_LIST_TEMPLATES: 'autohand.goal.listTemplates',
} as const;

export type RpcMethod = (typeof RPC_METHODS)[keyof typeof RPC_METHODS];

/**
 * Available notification methods (Server -> Client notifications)
 */
export const RPC_NOTIFICATIONS = {
  AGENT_START: 'autohand.agentStart',
  AGENT_END: 'autohand.agentEnd',
  PING: 'autohand.ping',
  TURN_START: 'autohand.turnStart',
  TURN_END: 'autohand.turnEnd',
  MESSAGE_START: 'autohand.messageStart',
  MESSAGE_UPDATE: 'autohand.messageUpdate',
  MESSAGE_END: 'autohand.messageEnd',
  TOOL_START: 'autohand.toolStart',
  TOOL_UPDATE: 'autohand.toolUpdate',
  TOOL_END: 'autohand.toolEnd',
  STEP_END: 'autohand.stepEnd',
  /** A newer Autohand release exists; sent once per connection, never blocks. */
  UPDATE_AVAILABLE: 'autohand.updateAvailable',
  PERMISSION_REQUEST: 'autohand.permissionRequest',
  DIRECTORY_ACCESS_REQUEST: 'autohand.directoryAccessRequest',
  ERROR: 'autohand.error',
  // Multi-file change preview notifications
  CHANGES_BATCH_START: 'autohand.changesBatchStart',
  CHANGES_BATCH_UPDATE: 'autohand.changesBatchUpdate',
  CHANGES_BATCH_END: 'autohand.changesBatchEnd',
  // Hook lifecycle notifications
  HOOK_PROGRAM_STATUS: 'autohand.hook.programStatus',
  HOOK_PRE_TOOL: 'autohand.hook.preTool',
  HOOK_POST_TOOL: 'autohand.hook.postTool',
  HOOK_FILE_MODIFIED: 'autohand.hook.fileModified',
  HOOK_PRE_PROMPT: 'autohand.hook.prePrompt',
  HOOK_POST_RESPONSE: 'autohand.hook.postResponse',
  HOOK_SESSION_ERROR: 'autohand.hook.sessionError',
  HOOK_RATE_LIMIT: 'autohand.hook.rateLimit',
  HOOK_STOP: 'autohand.hook.stop',
  HOOK_SESSION_START: 'autohand.hook.sessionStart',
  HOOK_SESSION_END: 'autohand.hook.sessionEnd',
  HOOK_SUBAGENT_STOP: 'autohand.hook.subagentStop',
  HOOK_COMPUTER_USE_START: 'autohand.hook.computerUseStart',
  HOOK_COMPUTER_USE_PROGRESS: 'autohand.hook.computerUseProgress',
  HOOK_COMPUTER_USE_ERROR: 'autohand.hook.computerUseError',
  HOOK_COMPUTER_USE_STOP: 'autohand.hook.computerUseStop',
  HOOK_SUBAGENT_START: 'autohand.hook.subagentStart',
  HOOK_SUBAGENT_PROGRESS: 'autohand.hook.subagentProgress',
  HOOK_SUBAGENT_MESSAGE: 'autohand.hook.subagentMessage',
  HOOK_SUBAGENT_CANCEL_REQUESTED: 'autohand.hook.subagentCancelRequested',
  HOOK_PERMISSION_REQUEST: 'autohand.hook.permissionRequest',
  HOOK_NOTIFICATION: 'autohand.hook.notification',
  HOOK_REVIEW_START: 'autohand.hook.reviewStart',
  HOOK_REVIEW_END: 'autohand.hook.reviewEnd',
  HOOK_REVIEW_PAUSED: 'autohand.hook.reviewPaused',
  HOOK_REVIEW_FAILED: 'autohand.hook.reviewFailed',
  HOOK_REVIEW_COMPLETED: 'autohand.hook.reviewCompleted',
  // Auto-mode lifecycle notifications
  AUTOMODE_START: 'autohand.automode.start',
  AUTOMODE_ITERATION: 'autohand.automode.iteration',
  AUTOMODE_CHECKPOINT: 'autohand.automode.checkpoint',
  AUTOMODE_PAUSE: 'autohand.automode.pause',
  AUTOMODE_RESUME: 'autohand.automode.resume',
  AUTOMODE_CANCEL: 'autohand.automode.cancel',
  AUTOMODE_COMPLETE: 'autohand.automode.complete',
  AUTOMODE_ERROR: 'autohand.automode.error',
  // Auto-research lifecycle notifications
  AUTORESEARCH_START: 'autohand.autoresearch.start',
  AUTORESEARCH_STATUS: 'autohand.autoresearch.status',
  AUTORESEARCH_PAUSE: 'autohand.autoresearch.pause',
  AUTORESEARCH_EVENT: 'autohand.autoresearch.event',
  // Mode change notifications
  MODE_CHANGE: 'autohand.modeChange',
  // Pipe mode notifications
  PIPE_OUTPUT: 'autohand.pipe.output',
  PIPE_COMPLETE: 'autohand.pipe.complete',
  PIPE_ERROR: 'autohand.pipe.error',
  // MCP bridge notifications (Server -> Client)
  MCP_INVOKE_REQUEST: 'autohand.mcp.invokeRequest',
  MCP_TOOLS_CHANGED: 'autohand.mcp.toolsChanged',
  LEARN_INSTALL_COMPLETE: 'autohand.learn.installComplete',
  LEARN_SECURITY_WARNING: 'autohand.learn.securityWarning',
  LEARN_PROGRESS: 'autohand.learn.progress',
  SCHEDULE_TRIGGERED: 'autohand.schedule.triggered',
  // Setup wizard notifications
  SETUP_STARTED: 'autohand.setup.started',
  SETUP_STEP_START: 'autohand.setup.stepStart',
  SETUP_STEP_COMPLETE: 'autohand.setup.stepComplete',
  SETUP_CANCELLED: 'autohand.setup.cancelled',
  SETUP_ERROR: 'autohand.setup.error',
  SETUP_COMPLETE: 'autohand.setup.complete',
  // Context lifecycle notifications
  HOOK_CONTEXT_COMPACTED: 'autohand.hook.contextCompacted',
  HOOK_CONTEXT_OVERFLOW: 'autohand.hook.contextOverflow',
  HOOK_CONTEXT_WARNING: 'autohand.hook.contextWarning',
  HOOK_CONTEXT_CRITICAL: 'autohand.hook.contextCritical',
} as const;

export type RpcNotification = (typeof RPC_NOTIFICATIONS)[keyof typeof RPC_NOTIFICATIONS];

// ============================================================================
// Request Parameter Types
// ============================================================================

/**
 * Supported image MIME types for multimodal prompts
 */
export type RpcImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/**
 * Image attachment for multimodal RPC prompts
 * Used to send images via the VS Code extension
 */
export interface RpcImageAttachment {
  /** Base64-encoded image data (without data: URL prefix) */
  data: string;
  /** Image MIME type */
  mimeType: RpcImageMimeType;
  /** Optional filename for display */
  filename?: string;
}

/**
 * Maximum image size in bytes (10MB)
 */
export const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

/**
 * Valid image MIME types
 */
export const VALID_IMAGE_MIME_TYPES: RpcImageMimeType[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

/**
 * Type guard to check if a MIME type is valid
 */
export function isValidImageMimeType(mimeType: string): mimeType is RpcImageMimeType {
  return VALID_IMAGE_MIME_TYPES.includes(mimeType as RpcImageMimeType);
}

export interface PromptParams {
  message: string;
  context?: {
    files?: string[];
    selection?: {
      file: string;
      startLine: number;
      endLine: number;
      text: string;
    };
  };
  /** Image attachments for multimodal prompts */
  images?: RpcImageAttachment[];
  /** Thinking/reasoning depth level */
  thinkingLevel?: 'none' | 'normal' | 'extended';
  /** Ask the RPC host whether to stop after each completed tool step. */
  stopWhen?: { mode: 'host' };
}

export interface StepDecisionParams {
  stepId: string;
  stop: boolean;
}

export interface StepDecisionResult {
  success: boolean;
}

export interface AbortParams {
  // No params needed
}

export interface ResetParams {
  // No params needed
}

export interface GetStateParams {
  // No params needed
}

export interface GetMessagesParams {
  limit?: number;
}

export interface BrowserHandoffCreateParams {
  extensionId?: string;
  installUrl?: string;
}

export interface BrowserHandoffCreateResult {
  token: string;
  sessionId: string;
  workspaceRoot: string;
  createdAt: string;
  expiresAt: string;
  url: string;
}

export interface BrowserHandoffAttachParams {
  token: string;
}

export interface BrowserHandoffAttachResult {
  success: boolean;
  sessionId?: string;
  workspaceRoot?: string;
  messageCount?: number;
}

export interface BrowserHandoffAttachLatestParams {
  // No params needed
}

export interface BrowserCapabilitiesSetParams {
  protocolVersion: number;
  extensionVersion: string;
  tools: string[];
}

export interface BrowserCapabilitiesSetResult {
  enabled: boolean;
  protocolVersion: 1 | 2;
  tools: string[];
}

export interface PermissionResponseParams {
  requestId: string;
  decision?: PermissionPromptDecision;
  allowed?: boolean;
  alternative?: string;
  remember?: boolean;
}

export interface PermissionAcknowledgedParams {
  requestId: string;
}

export interface DirectoryAccessResponseParams {
  requestId: string;
  granted: boolean;
}

export interface DirectoryAccessAcknowledgedParams {
  requestId: string;
}

// ============================================================================
// Plan Mode Types
// ============================================================================

export interface PlanModeSetParams {
  enabled: boolean;
}

export interface PlanModeSetResult {
  success: boolean;
}

// ============================================================================
// YOLO Mode Types
// ============================================================================

export interface YoloSetParams {
  pattern: string;
  timeoutSeconds?: number;
}

export interface YoloSetResult {
  success: boolean;
  expiresIn?: number;
}

// ============================================================================
// Session History Types (RPC Mode)
// ============================================================================

/**
 * Request params for getting paginated session history
 */
export interface GetHistoryParams {
  page?: number;
  pageSize?: number;
}

/**
 * A history entry returned via RPC
 */
export interface RpcHistoryEntry {
  sessionId: string;
  createdAt: string;
  lastActiveAt: string;
  projectName: string;
  model: string;
  messageCount: number;
  status: 'active' | 'completed' | 'crashed';
}

/**
 * Response for paginated session history
 */
export interface GetHistoryResult {
  sessions: RpcHistoryEntry[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
}

/**
 * Request params for loading a specific session
 */
export interface GetSessionParams {
  sessionId: string;
}

/**
 * Response for loading a specific session's messages + metadata
 */
export interface GetSessionResult {
  success: boolean;
  sessionId: string;
  projectName: string;
  model: string;
  messageCount: number;
  status: string;
  createdAt: string;
  lastActiveAt: string;
  summary?: string;
  messages: RpcMessage[];
  workspaceRoot: string;
  error?: string;
}

export interface SessionAttachParams {
  sessionId: string;
}

export interface SessionAttachResult {
  success: boolean;
  sessionId?: string;
  workspaceRoot?: string;
  messageCount?: number;
  error?: string;
}

// ============================================================================
// Skills Management Types (RPC Mode)
// ============================================================================

/**
 * Community skill info for RPC responses
 */
export interface RpcCommunitySkill {
  id: string;
  name: string;
  description: string;
  category: string;
  tags?: string[];
  rating?: number;
  downloadCount?: number;
  isFeatured?: boolean;
  isCurated?: boolean;
}

/**
 * Get skills registry request params (no params needed)
 */
export interface GetSkillsRegistryParams {
  /** Force refresh from GitHub (ignore cache) */
  forceRefresh?: boolean;
}

/**
 * Get skills registry response
 */
export interface GetSkillsRegistryResult {
  success: boolean;
  skills: RpcCommunitySkill[];
  categories: Array<{ name: string; count: number }>;
  error?: string;
}

/**
 * Install skill request params
 */
export interface InstallSkillParams {
  /** Skill name or ID to install */
  skillName: string;
  /** Install scope: 'user' (~/.autohand/skills) or 'project' (.autohand/skills) */
  scope: 'user' | 'project';
  /** Force overwrite if skill already exists */
  force?: boolean;
}

/**
 * Install skill response
 */
export interface InstallSkillResult {
  success: boolean;
  skillName?: string;
  path?: string;
  error?: string;
}

// ============================================================================
// Learn Command Types (RPC Mode)
// ============================================================================

export interface LearnRecommendParams {
  deep?: boolean;
}

export interface LearnRecommendResult {
  success: boolean;
  projectSummary: string;
  audit: Array<{
    skill: string;
    status: 'redundant' | 'outdated' | 'conflicting';
    reason: string;
  }>;
  recommendations: Array<{
    slug: string;
    score: number;
    reason: string;
  }>;
  gapAnalysis: string | null;
  error?: string;
}

export interface LearnUpdateParams {
  // No params needed
}

export interface LearnUpdateResult {
  success: boolean;
  updated: number;
  unchanged: number;
  results: Array<{
    name: string;
    status: 'updated' | 'unchanged' | 'failed';
  }>;
  error?: string;
}

export interface LearnGenerateParams {
  scope: 'project' | 'user';
}

export interface LearnGenerateResult {
  success: boolean;
  skillName?: string;
  skillPath?: string;
  error?: string;
}

export interface LearnProgressNotificationParams {
  status: 'analyzing' | 'loading-registry' | 'evaluating' | 'generating' | 'updating';
  timestamp: string;
}

// ============================================================================
// Notification Parameter Types (Server -> Client)
// ============================================================================

export interface AgentStartParams {
  sessionId: string;
  model: string;
  workspace: string;
  timestamp: string;
}

export interface AgentEndParams {
  sessionId: string;
  reason: 'completed' | 'aborted' | 'error';
  timestamp: string;
}

export interface TurnStartParams {
  turnId: string;
  timestamp: string;
}

export interface TurnEndParams {
  turnId: string;
  timestamp: string;
  tokensUsed?: number;
  tokensUsageStatus?: 'actual' | 'unavailable';
  durationMs?: number;
  contextPercent?: number;
  reason?: 'completed' | 'aborted' | 'stop_condition';
}

export interface MessageStartParams {
  messageId: string;
  role: 'assistant';
  timestamp: string;
}

export interface MessageUpdateParams {
  messageId?: string;
  delta: string;
  thought?: string;
  timestamp: string;
}

export interface MessageEndParams {
  messageId: string;
  content: string;
  timestamp: string;
}

export interface ToolStartParams {
  toolId: string;
  /** Present when the call was made by a `run_tool_script` script: that script's toolId. */
  parentToolId?: string;
  toolName: string;
  args: Record<string, unknown>;
  timestamp: string;
}

export interface ToolUpdateParams {
  toolId: string;
  output: string;
  stream: 'stdout' | 'stderr';
  timestamp: string;
}

export interface ToolEndParams {
  toolId: string;
  /** Present when the call was made by a `run_tool_script` script: that script's toolId. */
  parentToolId?: string;
  toolName: string;
  success: boolean;
  /** The tool was stopped by the user or host. `success` is false, but it did not fail. */
  interrupted?: boolean;
  output?: string;
  error?: string;
  timestamp: string;
}

export interface PermissionRequestParams {
  requestId: string;
  tool: string;
  description: string;
  context: {
    command?: string;
    path?: string;
    args?: string[];
  };
  options?: PermissionPromptDecision[];
  timestamp: string;
}

export interface ErrorNotificationParams {
  code: number;
  message: string;
  recoverable: boolean;
  timestamp: string;
}

// ============================================================================
// Hook Lifecycle Notification Types
// ============================================================================

/**
 * Notification params for pre-tool hook event
 * Fired before a tool begins execution
 */
export interface HookPreToolNotificationParams {
  toolId: string;
  toolName: string;
  args: Record<string, unknown>;
  timestamp: string;
}

/**
 * Notification params for post-tool hook event
 * Fired after a tool completes execution
 */
export interface HookPostToolNotificationParams {
  toolId: string;
  toolName: string;
  success: boolean;
  duration: number;
  output?: string;
  timestamp: string;
}

/**
 * Notification params for file-modified hook event
 * Fired when a file is created, modified, or deleted
 */
export interface HookFileModifiedNotificationParams {
  filePath: string;
  changeType: 'create' | 'modify' | 'delete';
  toolId: string;
  timestamp: string;
}

/**
 * Notification params for pre-prompt hook event
 * Fired before sending a prompt to the LLM
 */
export interface HookPrePromptNotificationParams {
  instruction: string;
  mentionedFiles: string[];
  timestamp: string;
}

/**
 * Notification params for post-response hook event
 * Fired after receiving a response from the LLM
 */
export interface HookPostResponseNotificationParams {
  tokensUsed: number;
  tokensUsageStatus?: 'actual' | 'unavailable';
  toolCallsCount: number;
  duration: number;
  timestamp: string;
}

/**
 * Notification params for session-error hook event
 * Fired when an error occurs during agent execution
 */
export interface HookSessionErrorNotificationParams {
  error: string;
  code?: string;
  context?: Record<string, unknown>;
  timestamp: string;
}

/**
 * Notification params for the rate-limit hook event.
 *
 * Fired when a provider rate limit ends the turn. Rate limits are not
 * session-retried, so this arrives once, immediately, alongside
 * `autohand.hook.sessionError`. `retryAfterMs` is present only when the
 * provider advertised a Retry-After.
 */
export interface HookRateLimitNotificationParams {
  error: string;
  code?: string;
  retryAfterMs?: number;
  httpStatus?: number;
  model?: string;
  provider?: string;
  timestamp: string;
}

/** Notification params for the canonical stop hook event. */
export interface HookStopNotificationParams {
  tokensUsed: number;
  tokensUsageStatus?: 'actual' | 'unavailable';
  toolCallsCount: number;
  duration: number;
  /** How the turn ended. `interrupted` means the user or host stopped it; it did not fail. */
  outcome?: TurnOutcome;
  timestamp: string;
}

/** Notification params for session-start hook events. */
export interface HookSessionStartNotificationParams {
  sessionType: 'startup' | 'resume' | 'clear';
  timestamp: string;
}

/** Notification params for session-end hook events. */
export interface HookSessionEndNotificationParams {
  reason: 'quit' | 'clear' | 'exit' | 'error';
  duration: number;
  timestamp: string;
}

/** Notification params for subagent-stop hook events. */
export interface HookSubagentStopNotificationParams {
  subagentId: string;
  subagentName: string;
  subagentType: string;
  success: boolean;
  status?: AgentRunTerminalStatus;
  reason?: 'iteration_limit';
  duration: number;
  error?: string;
  timestamp: string;
}

export interface HookSubagentActivityNotificationParams {
  subagentId: string;
  subagentName: string;
  subagentType: string;
  parentId?: string;
  source?: string;
  status?: string;
  workspace?: string;
  activity?: string;
  message?: string;
  timestamp: string;
}

export interface HookComputerUseNotificationParams {
  runId: string;
  status?: 'running' | 'done' | 'unverified' | 'failed' | 'cancelled' | 'finished';
  action?: string;
  tool?: string;
  toolCallId?: string;
  success?: boolean;
  error?: string;
  duration?: number;
  toolCallsCount?: number;
  timestamp: string;
}

/** Notification params for permission-request hook events. */
export interface HookPermissionRequestNotificationParams {
  tool: string;
  path?: string;
  command?: string;
  args?: Record<string, unknown>;
  timestamp: string;
}

/** Notification params for requested user notifications. */
export interface HookNotificationNotificationParams {
  notificationType: string;
  message: string;
  timestamp: string;
}

/** Notification params emitted after context compaction. */
export interface HookContextCompactedNotificationParams {
  croppedCount: number;
  summary?: string;
  usagePercent: number;
  reason: string;
  timestamp: string;
}

/** Notification params emitted after context overflow recovery. */
export interface HookContextOverflowNotificationParams {
  tokensBefore: number;
  tokensAfter: number;
  croppedCount: number;
  usagePercent: number;
  timestamp: string;
}

/** Notification params emitted at the context warning threshold. */
export interface HookContextWarningNotificationParams {
  usagePercent: number;
  remainingTokens: number;
  timestamp: string;
}

/** Notification params emitted at the context critical threshold. */
export interface HookContextCriticalNotificationParams {
  usagePercent: number;
  remainingTokens: number;
  timestamp: string;
}

// ============================================================================
// Multi-File Change Preview Types
// ============================================================================

/**
 * Proposed file change for preview
 */
export interface ProposedFileChange {
  id: string;
  filePath: string;
  changeType: 'create' | 'modify' | 'delete';
  originalContent: string;
  proposedContent: string;
  description: string;
  toolId: string;
  toolName: string;
}

export interface ChangesBatchStartParams {
  batchId: string;
  turnId: string;
  timestamp: string;
}

export interface ChangesBatchUpdateParams {
  batchId: string;
  change: ProposedFileChange;
  timestamp: string;
}

export interface ChangesBatchEndParams {
  batchId: string;
  changeCount: number;
  timestamp: string;
}

export interface ChangesDecisionParams {
  batchId: string;
  action: 'accept_all' | 'reject_all' | 'accept_selected';
  selectedChangeIds?: string[];
}

export interface ChangesDecisionResult {
  success: boolean;
  appliedCount: number;
  skippedCount: number;
  errors?: Array<{ changeId: string; error: string }>;
}

// ============================================================================
// Response Result Types
// ============================================================================

export interface PromptResult {
  success: boolean;
}

export interface AbortResult {
  success: boolean;
}

export interface ResetResult {
  sessionId: string;
}

export interface GetStateResult {
  status: 'idle' | 'processing' | 'waiting_permission';
  sessionId: string | null;
  model: string;
  workspace: string;
  contextPercent: number;
  messageCount: number;
  /** Safe authenticated profile metadata. Credentials are never exposed over RPC. */
  authenticatedUser?: AuthUser;
}

export interface GetMessagesResult {
  messages: RpcMessage[];
}

export interface PermissionResponseResult {
  success: boolean;
}

export interface PermissionAcknowledgedResult {
  success: boolean;
}

// ============================================================================
// State Types
// ============================================================================

export interface RpcMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
  }>;
}

// ============================================================================
// Permission Handling
// ============================================================================

export interface PendingPermission {
  requestId: string;
  resolve: (decision: PermissionPromptResult) => void;
  reject: (error: Error) => void;
  /** Short timeout for acknowledgment (30s) - cleared when ack received */
  ackTimeout: NodeJS.Timeout | null;
  /** Long timeout for user response (1 hour) - set after ack received */
  responseTimeout: NodeJS.Timeout | null;
  /** Whether extension has acknowledged receiving the request */
  acknowledged: boolean;
}

export interface PendingDirectoryAccess {
  requestId: string;
  path: string;
  resolve: (granted: string | undefined) => void;
  reject: (error: Error) => void;
  /** Short timeout for acknowledgment (30s) - cleared when ack received */
  ackTimeout: NodeJS.Timeout | null;
  /** Long timeout for user response (1 hour) - set after ack received */
  responseTimeout: NodeJS.Timeout | null;
  /** Whether extension has acknowledged receiving the request */
  acknowledged: boolean;
}

// ============================================================================
// Type Guards
// ============================================================================

export function isJsonRpcRequest(obj: unknown): obj is JsonRpcRequest {
  if (typeof obj !== 'object' || obj === null) return false;
  const req = obj as Record<string, unknown>;
  return req.jsonrpc === '2.0' && typeof req.method === 'string';
}

export function isJsonRpcResponse(obj: unknown): obj is JsonRpcResponse {
  if (typeof obj !== 'object' || obj === null) return false;
  const res = obj as Record<string, unknown>;
  return res.jsonrpc === '2.0' && ('result' in res || 'error' in res);
}

export function isJsonRpcBatch(obj: unknown): obj is JsonRpcBatch<JsonRpcRequest | JsonRpcResponse> {
  return Array.isArray(obj) && obj.length > 0;
}

export function isNotification(request: JsonRpcRequest): boolean {
  return request.id === undefined;
}

// ============================================================================
// Helper Functions
// ============================================================================

export function createRequest(
  method: string,
  params?: JsonRpcParams,
  id?: JsonRpcId
): JsonRpcRequest {
  const request: JsonRpcRequest = {
    jsonrpc: '2.0',
    method,
  };
  if (params !== undefined) {
    request.params = params;
  }
  if (id !== undefined) {
    request.id = id;
  }
  return request;
}

export function createResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    result,
    id,
  };
}

export function createErrorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  const response: JsonRpcResponse = {
    jsonrpc: '2.0',
    error: { code, message },
    id,
  };
  if (data !== undefined) {
    response.error!.data = data;
  }
  return response;
}

export function createNotification(method: string, params?: JsonRpcParams): JsonRpcRequest {
  const notification: JsonRpcRequest = {
    jsonrpc: '2.0',
    method,
  };
  if (params !== undefined) {
    notification.params = params;
  }
  // Notifications have no id
  return notification;
}

// ============================================================================
// Auto-Mode RPC Types
// ============================================================================

/**
 * Auto-mode start request params
 */
export interface AutomodeStartParams {
  /** Task description/prompt */
  prompt: string;
  /** Maximum iterations (default: 50) */
  maxIterations?: number;
  /** Completion marker text (default: "DONE") */
  completionPromise?: string;
  /** Use git worktree isolation (default: true) */
  useWorktree?: boolean;
  /** Checkpoint interval in iterations (default: 5) */
  checkpointInterval?: number;
  /** Maximum runtime in minutes (default: 120) */
  maxRuntime?: number;
  /** Maximum cost in dollars (default: 10) */
  maxCost?: number;
}

/**
 * Auto-mode start result
 */
export interface AutomodeStartResult {
  success: boolean;
  sessionId?: string;
  error?: string;
}

/**
 * Auto-mode status result
 */
export interface AutomodeStatusResult {
  active: boolean;
  paused: boolean;
  state?: {
    sessionId: string;
    status: 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
    currentIteration: number;
    maxIterations: number;
    filesCreated: number;
    filesModified: number;
    branch?: string;
    lastCheckpoint?: {
      commit: string;
      message: string;
      timestamp: string;
    };
  };
}

/**
 * Auto-mode pause result
 */
export interface AutomodePauseResult {
  success: boolean;
  error?: string;
}

/**
 * Auto-mode resume result
 */
export interface AutomodeResumeResult {
  success: boolean;
  error?: string;
}

/**
 * Auto-mode cancel params
 */
export interface AutomodeCancelParams {
  /** Reason for cancellation */
  reason?: string;
}

/**
 * Auto-mode cancel result
 */
export interface AutomodeCancelResult {
  success: boolean;
  error?: string;
}

/**
 * Auto-mode get log params
 */
export interface AutomodeGetLogParams {
  /** Limit number of iterations returned */
  limit?: number;
}

/**
 * Auto-mode iteration log entry
 */
export interface AutomodeLogEntry {
  iteration: number;
  timestamp: string;
  actions: string[];
  tokensUsed?: number;
  cost?: number;
  checkpoint?: {
    commit: string;
    message: string;
  };
}

/**
 * Auto-mode get log result
 */
export interface AutomodeGetLogResult {
  success: boolean;
  iterations: AutomodeLogEntry[];
  error?: string;
}

// ============================================================================
// Auto-Research RPC Types
// ============================================================================

export interface AutoresearchRpcState {
  active: boolean;
  goal: string;
  iteration: number;
  maxIterations: number;
}

export interface AutoresearchStartParams {
  objective: string;
  maxIterations?: number;
  timeoutMs?: number;
  metricName?: string;
  metricUnit?: string;
  direction?: OptimizationDirection;
  measureCommand?: string;
  measureScript?: string;
  checksCommand?: string;
  checksScript?: string;
  filesInScope?: string[];
  subagents?: SubagentDelegationConfig;
  secondaryObjectives?: SecondaryObjectiveConfig[];
  constraints?: ExperimentConstraintConfig[];
  sampling?: Partial<ExperimentSamplingConfig>;
  retention?: ExperimentRetentionConfig;
  environmentAllowlist?: string[];
}

export interface AutoresearchStartResult {
  success: boolean;
  message?: string;
  instruction?: string;
  active?: boolean;
  state?: AutoresearchRpcState;
  statusText?: string;
  runsLogged?: number;
  attempts?: AutoresearchHistoryAttempt[];
  paretoAttemptIds?: string[];
  error?: string;
}

export interface AutoresearchStatusResult {
  success: boolean;
  active: boolean;
  state?: AutoresearchRpcState;
  statusText: string;
  runsLogged: number;
  attempts?: AutoresearchHistoryAttempt[];
  paretoAttemptIds?: string[];
  error?: string;
}

export interface AutoresearchStopResult {
  success: boolean;
  message?: string;
  active?: boolean;
  state?: AutoresearchRpcState;
  statusText?: string;
  runsLogged?: number;
  attempts?: AutoresearchHistoryAttempt[];
  paretoAttemptIds?: string[];
  error?: string;
}

export interface AutoresearchHistoryResult {
  success: boolean;
  attempts: AutoresearchHistoryAttempt[];
  error?: string;
}

export interface AutoresearchReplayParams {
  attemptId: string;
  evaluator?: 'original' | 'current';
}

export interface AutoresearchReplayResult {
  success: boolean;
  attemptId?: string;
  evaluatorMode?: 'original' | 'current';
  metrics?: Record<string, number>;
  samples?: EvaluationRecord['samples'];
  decision?: DecisionRecord;
  driftWarnings?: string[];
  error?: string;
}

export interface AutoresearchRescoreParams {
  attemptId?: string;
  all?: boolean;
}

export interface AutoresearchRescoreResult {
  success: boolean;
  decisions: DecisionRecord[];
  error?: string;
}

export interface AutoresearchCompareParams {
  leftAttemptId: string;
  rightAttemptId: string;
}

export interface AutoresearchCompareResult {
  success: boolean;
  comparison?: ExperimentComparison;
  error?: string;
}

export interface AutoresearchParetoResult {
  success: boolean;
  attemptIds: string[];
  error?: string;
}

export interface AutoresearchPinParams {
  attemptId: string;
  pinned: boolean;
}

export interface AutoresearchPinResult {
  success: boolean;
  attemptId: string;
  pinned: boolean;
  error?: string;
}

export interface AutoresearchPruneParams {
  dryRun?: boolean;
  yes?: boolean;
}

export interface AutoresearchPruneResult extends PruneArtifactsResult {
  success: boolean;
  error?: string;
}

export interface AutoresearchEventNotificationParams {
  operation: 'history' | 'replay' | 'rescore' | 'compare' | 'pareto' | 'pin' | 'prune';
  phase: 'started' | 'completed' | 'failed';
  attemptId?: string;
  success: boolean;
  applied?: boolean;
  error?: string;
  timestamp: string;
}

// ============================================================================
// Auto-Mode Notification Types
// ============================================================================

/**
 * Auto-mode start notification
 */
export interface AutomodeStartNotificationParams {
  sessionId: string;
  prompt: string;
  maxIterations: number;
  timestamp: string;
}

/**
 * Auto-mode iteration notification
 */
export interface AutomodeIterationNotificationParams {
  sessionId: string;
  iteration: number;
  actions: string[];
  tokensUsed?: number;
  timestamp: string;
}

/**
 * Auto-mode checkpoint notification
 */
export interface AutomodeCheckpointNotificationParams {
  sessionId: string;
  iteration: number;
  commit: string;
  timestamp: string;
}

/**
 * Auto-mode pause notification
 */
export interface AutomodePauseNotificationParams {
  sessionId: string;
  iteration: number;
  timestamp: string;
}

/**
 * Auto-mode resume notification
 */
export interface AutomodeResumeNotificationParams {
  sessionId: string;
  iteration: number;
  timestamp: string;
}

/**
 * Auto-mode cancel notification
 */
export interface AutomodeCancelNotificationParams {
  sessionId: string;
  reason: string;
  iteration: number;
  timestamp: string;
}

/**
 * Auto-mode complete notification
 */
export interface AutomodeCompleteNotificationParams {
  sessionId: string;
  iterations: number;
  filesCreated: number;
  filesModified: number;
  timestamp: string;
}

/**
 * Auto-mode error notification
 */
export interface AutomodeErrorNotificationParams {
  sessionId: string;
  error: string;
  timestamp: string;
}

// ============================================================================
// Pipe Mode Notification Types
// ============================================================================

/**
 * Notification params for pipe mode output events.
 * Sent to RPC clients when pipe mode produces output.
 */
export interface PipeOutputNotificationParams {
  type: 'progress' | 'result' | 'error';
  content: string;
  timestamp: string;
}




// ============================================================================
// MCP (Model Context Protocol) RPC Types
// ============================================================================

/**
 * Result for autohand.mcp.listServers
 * Returns a list of all known MCP servers and their connection status.
 */
export interface McpListServersResult {
  servers: Array<{ name: string; status: string; toolCount: number }>;
}

/**
 * Params for autohand.mcp.listTools
 * Optionally filter tools by server name.
 */
export interface McpListToolsParams {
  serverName?: string;
}

/**
 * Result for autohand.mcp.listTools
 * Returns a list of all available MCP tools, optionally filtered by server.
 */
export interface McpListToolsResult {
  tools: Array<{ name: string; description: string; serverName: string }>;
}

/**
 * Params for setting VS Code MCP tools
 * Extension sends its MCP tool descriptors so the CLI agent can invoke them.
 */
export interface McpSetVscodeToolsParams {
  tools: Array<{
    name: string;
    description: string;
    serverName: string;
    inputSchema?: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  }>;
}

/**
 * Params for MCP invoke response from extension
 * The extension sends this after executing a VS Code MCP tool invocation.
 */
export interface McpInvokeResponseParams {
  requestId: string;
  success: boolean;
  result?: string;
  error?: string;
}

/**
 * Result for getMcpServerConfigs
 * Returns the MCP server configurations from the CLI config.
 */
export interface McpGetServerConfigsResult {
  configs: Array<{
    name: string;
    transport: 'stdio' | 'sse' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    autoConnect?: boolean;
  }>;
}

/**
 * Notification params for MCP invoke request (Server -> Client)
 * The CLI sends this when the agent needs to call a VS Code MCP tool.
 */
export interface McpInvokeRequestNotificationParams {
  requestId: string;
  toolName: string;
  args: Record<string, unknown>;
  timestamp: string;
}

/**
 * Notification params for MCP tools changed (Server -> Client)
 * The CLI sends this when the set of available MCP tools changes.
 */
export interface McpToolsChangedNotificationParams {
  tools: Array<{ name: string; description: string; serverName: string }>;
  timestamp: string;
}

// ============================================================================
// SDK Control RPC Types
// ============================================================================

/**
 * Params for setPermissionMode
 */
export interface SetPermissionModeParams {
  mode: 'default' | 'bypassPermissions' | 'interactive' | 'unrestricted' | 'restricted';
}

/**
 * Result for setPermissionMode
 */
export interface SetPermissionModeResult {
  success: boolean;
  currentMode: string;
  previousMode: string;
}

/**
 * Params for setModel
 */
export interface SetModelParams {
  model?: string;
}

/**
 * Result for setModel
 */
export interface SetModelResult {
  success: boolean;
  currentModel?: string;
}

/**
 * Params for setMaxThinkingTokens
 */
export interface SetMaxThinkingTokensParams {
  maxThinkingTokens: number | null;
}

/**
 * Result for setMaxThinkingTokens
 */
export interface SetMaxThinkingTokensResult {
  success: boolean;
  currentMaxThinkingTokens: number | null;
}

/**
 * Params for applyFlagSettings
 */
export interface ApplyFlagSettingsParams {
  settings: Record<string, unknown>;
}

/**
 * Result for applyFlagSettings
 */
export interface ApplyFlagSettingsResult {
  success: boolean;
  appliedSettings: string[];
}

/**
 * Result for getSupportedModels
 */
export interface GetSupportedModelsResult {
  models: Array<{
    id: string;
    displayName: string;
  }>;
}

/**
 * Result for getSupportedCommands
 */
export interface GetSupportedCommandsResult {
  commands: string[];
}

/** Effective agent definitions available for delegation in this runtime. */
export interface GetSupportedAgentsResult {
  agents: Array<Pick<AgentDefinition,
    'name' | 'description' | 'tools' | 'model' | 'source' |
    'extensionId' | 'extensionVersion' | 'extensionScope'
  > & { id: string }>;
}

/**
 * Result for getToolsRegistry
 */
export interface GetToolsRegistryResult {
  tools: ToolRegistryEntry[];
  diagnostics: Array<{
    file: string;
    reason: string;
  }>;
}

/**
 * Result for getContextUsage
 */
export interface GetContextUsageResult {
  systemPrompt: number;
  tools: number;
  messages: number;
  mcpTools: number;
  memoryFiles: number;
  total: number;
  contextWindow?: number;
  usagePercent?: number;
  isWarning?: boolean;
  isCritical?: boolean;
}

/**
 * Params for setContextCompact
 */
export interface SetContextCompactParams {
  enabled: boolean;
}

/**
 * Result for setContextCompact
 */
export interface SetContextCompactResult {
  enabled: boolean;
}

/**
 * Result for reloadPlugins
 */
export interface ReloadPluginsResult {
  success: boolean;
  reloadedPlugins: string[];
}

/**
 * Result for getAccountInfo
 */
export interface GetAccountInfoResult {
  email: string;
}

/**
 * Params for MCP toggle server
 */
export interface McpToggleServerParams {
  serverName: string;
  enabled: boolean;
}

/**
 * Result for MCP toggle server
 */
export interface McpToggleServerResult {
  success: boolean;
  serverName: string;
  status: 'enabled' | 'disabled';
}

/**
 * Params for MCP reconnect server
 */
export interface McpReconnectServerParams {
  serverName: string;
}

/**
 * Result for MCP reconnect server
 */
export interface McpReconnectServerResult {
  success: boolean;
  serverName: string;
  status: 'connected' | 'disconnected';
}

/**
 * Params for MCP set servers
 */
export interface McpSetServersParams {
  servers: Record<string, McpServerConfigEntry>;
}

/**
 * Result for MCP set servers
 */
export interface McpSetServersResult {
  success: boolean;
  configuredServers: string[];
}

// ============================================================================
// Setup Wizard Types
// ============================================================================

/**
 * Params for setup RPC method
 */
export interface SetupParams {
  /** If true, skip the welcome screen */
  skipWelcome?: boolean;
  /** If true, run quick setup (skip advanced options) */
  quickSetup?: boolean;
}

/**
 * Result for setup RPC method
 */
export interface SetupResult {
  success: boolean;
  provider?: string;
  model?: string;
  locale?: string;
  skippedSteps: string[];
  agentsFileCreated?: boolean;
  cancelled: boolean;
  error?: string;
}

/**
 * Notification params for setup started event
 */
export interface SetupStartedNotificationParams {
  timestamp: string;
  locale: string;
  workspaceRoot: string;
}

/**
 * Notification params for setup step events
 */
export interface SetupStepNotificationParams {
  step: string;
  timestamp: string;
  data?: Record<string, unknown>;
}

/**
 * Notification params for setup cancelled event
 */
export interface SetupCancelledNotificationParams {
  timestamp: string;
  step: string;
}

/**
 * Notification params for setup error event
 */
export interface SetupErrorNotificationParams {
  timestamp: string;
  error: string;
  context?: Record<string, unknown>;
}

/**
 * Notification params for setup complete event
 */
export interface SetupCompleteNotificationParams {
  timestamp: string;
  success: boolean;
  provider?: string;
  model?: string;
  skippedSteps: string[];
  agentsFileCreated?: boolean;
}
