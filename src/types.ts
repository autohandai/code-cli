/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AutoCommitSnapshot } from './actions/gitSessionSnapshot.js';
import type { Ora } from 'ora';
import type { ThemeDefinition } from './ui/theme/types.js';
import type { KeybindingProfileId } from './keybindings/profiles.js';
import type { TeamActivitySnapshot } from './core/teams/types.js';
import type { GoalCheckpointInput, GoalCompletionEvidence } from './goals/types.js';
import type { ZitClaimGuard } from './utils/sessionZit.js';
import type { ImageMimeType } from './utils/imageHeader.js';
import type { AuthUser } from './auth/types.js';

export type { AuthUser };

// InkRenderer type defined inline to avoid tsx dev mode issues with .tsx imports
interface InkRendererInterface {
  start(): void;
  stop(): void;
  setWorking(isWorking: boolean, status?: string): void;
  setStatus(status: string): void;
  setElapsed(elapsed: string): void;
  setTokens(tokens: string): void;
  addToolCall(tool: string, detail: string): void;
  addToolOutput(tool: string, success: boolean, output: string): void;
  addToolOutputs(outputs: Array<{ tool: string; success: boolean; output: string }>): void;
  setThinking(thought: string | null): void;
  addUserMessage(message: string): void;
  addQueuedInstruction(instruction: string): void;
  peekQueuedInstruction(): Readonly<{ text: string; sequence: number }> | undefined;
  dequeueQueuedInstruction(): { text: string; sequence: number } | undefined;
  dequeueInstruction(): string | undefined;
  hasQueuedInstructions(): boolean;
  getQueueCount(): number;
  setFinalResponse(response: string): void;
  reset(): void;
}

type Primitive = string | number | boolean | null;

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export const BUILT_IN_PROVIDER_NAMES = [
  'autohandai',
  'openrouter',
  'anthropic',
  'ollama',
  'llamacpp',
  'openai',
  'mlx',
  'llmgateway',
  'azure',
  'zai',
  'sakana',
  'vertexai',
  'xai',
  'cerebras',
  'nvidia',
  'deepseek',
  'bedrock',
] as const;

export type BuiltInProviderName = (typeof BUILT_IN_PROVIDER_NAMES)[number];
export type BlueprintLocalProviderName = 'blueprint-local';
export type CustomProviderId = `custom:${string}`;
export type ExtensionProviderId = `extension:${string}`;
export type ProviderName =
  | BuiltInProviderName
  | BlueprintLocalProviderName
  | CustomProviderId
  | ExtensionProviderId;

export type AzureAuthMethod = 'api-key' | 'entra-id' | 'managed-identity';
export type OpenAIAuthMode = 'api-key' | 'chatgpt';
export type XAIAuthMode = 'api-key' | 'oauth';
export type BedrockApiMode = 'converse' | 'openai-chat' | 'openai-responses';
export type BedrockAuthMode = 'aws-credentials' | 'bedrock-api-key';

export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = typeof REASONING_EFFORTS[number];

export interface ProviderSettings {
  apiKey?: string;
  baseUrl?: string;
  port?: number;
  model: string;
  /** Exact model context window from provider metadata or user config. */
  contextWindow?: number;
  /** Permit optional model calls for readiness, suggestions, titles, memory, and checkpoint advice. */
  backgroundCalls?: boolean;
  /** Cap session threads including the lead for this provider (1-64). */
  maxConcurrentThreads?: number;
  /** Reasoning effort level for reasoning-capable models (e.g., OpenAI) */
  reasoningEffort?: ReasoningEffort;
}

/**
 * Answer-only in-process inference settings for Blueprint.
 *
 * This closed shape deliberately has no endpoint, executable, argument, or
 * downloader fields. The model bytes remain user-supplied and are identified
 * by an exact SHA-256 before every load.
 */
export interface BlueprintLocalSettings {
  model: string;
  modelPath: string;
  modelSha256: string;
}

export interface ExtensionProviderSettings extends ProviderSettings {
  [key: string]: unknown;
}

export type CustomProviderApiFormat = 'openai-compatible';

export interface CustomProviderModel {
  id: string;
  label?: string;
  contextWindow?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface CustomProviderSettings extends ProviderSettings {
  /** Explicit endpoint capability; requires features.promptCaching to attach a session cache key. */
  supportsPromptCacheKey?: boolean;
  /** Stable config key and telemetry-safe provider identifier. */
  id: string;
  /** User-facing provider name shown in /model. */
  displayName: string;
  /** API compatibility contract used by the generic provider adapter. */
  apiFormat: CustomProviderApiFormat;
  /** Whether this endpoint requires a bearer API key. Defaults to true. */
  apiKeyRequired?: boolean;
  /** Optional curated models for this provider. */
  models?: CustomProviderModel[];
  /** Hidden from provider selection without deleting saved credentials. */
  disabled?: boolean;
}

export type AutohandAIPlan = 'cloud' | 'local';
export type AutohandAIAuthMode = 'account' | 'api-key';

export interface AutohandAISettings extends ProviderSettings {
  plan: AutohandAIPlan;
  orchestration?: boolean;
  authMode?: AutohandAIAuthMode;
  apiKey?: string;
  /** Autohand account token for CLI-authenticated Cloud usage. SDKs must use apiKey. */
  accountToken?: string;
  /** Chosen with `autohand account`; set at provider construction, never saved here. */
  accountId?: string;
  localModelPath?: string;
  serverCommand?: string;
}

export interface OpenRouterSettings extends ProviderSettings {
  apiKey: string;
}

export interface AnthropicSettings extends ProviderSettings {
  apiKey: string;
}

export interface LLMGatewaySettings extends ProviderSettings {
  apiKey: string;
  /** Autohand account the requests bill to; omitted, the API chooses. */
  accountId?: string;
  /**
   * Preserve OpenAI `image_url` content parts rather than flattening them to
   * text. This is a transport capability, not a user-configurable setting.
   */
  supportsImageInput?: boolean;
  /**
   * Forward `LLMRequest.promptCache` as `prompt_cache_key`. Only set for gateways
   * verified to accept it; this is a transport capability, not a user setting.
   */
  supportsPromptCacheKey?: boolean;
}

export interface OpenAIChatGPTAuth {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  accountId: string;
  expiresAt?: string;
  lastRefresh?: string;
}

export interface OpenAISettings extends ProviderSettings {
  authMode?: OpenAIAuthMode;
  chatgptAuth?: OpenAIChatGPTAuth;
}

export interface AzureSettings extends ProviderSettings {
  /** Azure resource name (e.g., "my-openai-resource") */
  resourceName?: string;
  /** Deployment name (e.g., "gpt-4o") */
  deploymentName?: string;
  /** Azure API version (default: "2024-10-21") */
  apiVersion?: string;
  /** Authentication method (default: "api-key") */
  authMethod?: AzureAuthMethod;
  /** Azure tenant ID — required for entra-id auth */
  tenantId?: string;
  /** Azure client ID — required for entra-id auth */
  clientId?: string;
  /** Azure client secret — required for entra-id auth (service principal) */
  clientSecret?: string;
}

export interface ZaiSettings extends ProviderSettings {
  apiKey: string;
}

export interface SakanaSettings extends ProviderSettings {
  apiKey: string;
}

export interface DeepSeekSettings extends ProviderSettings {
  apiKey: string;
}

export interface BedrockSettings extends ProviderSettings {
  model: string;
  region: string;
  apiMode?: BedrockApiMode;
  authMode?: BedrockAuthMode;
  profile?: string;
  endpoint?: string;
  apiKey?: string;
}

/** Stored xAI OAuth (SuperGrok / X Premium) credentials. */
export interface XAIOAuthAuth {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresAt?: string;
  lastRefresh?: string;
  email?: string;
  userId?: string;
}

/** xAI (Grok) settings for the xAI API or SuperGrok OAuth login. */
export interface XAISettings extends ProviderSettings {
  /** xAI API key — required for authMode api-key. */
  apiKey?: string;
  /** Authentication mode: paid API key or SuperGrok / X Premium OAuth. */
  authMode?: XAIAuthMode;
  /** OAuth credentials when authMode is oauth. */
  oauthAuth?: XAIOAuthAuth;
}

/** Cerebras AI settings for the Cerebras API. */
export interface CerebrasSettings extends ProviderSettings {
    /** Cerebras API key (required). */
    apiKey: string;
}

/** NVIDIA chat template kwargs for reasoning models like DeepSeek and Z.ai GLM */
export interface NvidiaChatTemplateKwargs {
  /** Enable thinking/reasoning mode (DeepSeek models use 'thinking', Z.ai uses 'enable_thinking') */
  thinking?: boolean;
  enable_thinking?: boolean;
  /** Reasoning effort level for DeepSeek models */
  reasoning_effort?: ReasoningEffort;
  /** Clear thinking output for Z.ai GLM models */
  clear_thinking?: boolean;
}

/** NVIDIA AI Cloud settings for the NVIDIA API. */
export interface NvidiaAISettings extends ProviderSettings {
  /** NVIDIA API key (required, prefix: nvapi-). */
  apiKey: string;
  /** Chat template kwargs for reasoning/thinking modes (DeepSeek v4 Pro, Z.ai GLM models) */
  chatTemplateKwargs?: NvidiaChatTemplateKwargs;
  /** Enable streaming responses (default: false) */
  stream?: boolean;
}

export interface VertexAISettings extends ProviderSettings {
  /** Google Cloud Auth Token (from gcloud auth print-access-token) */
  authToken: string;
  /** Endpoint URL (default: aiplatform.googleapis.com) */
  endpoint?: string;
  /** Region (default: global) */
  region?: string;
  /** Google Cloud Project ID */
  projectId: string;
}

export interface WorkspaceSettings {
  defaultRoot?: string;
  allowDangerousOps?: boolean;
}

export interface NotificationConfig {
  /** Enable/disable native OS notifications (default: true) */
  enabled?: boolean;
  /** Custom notification title (default: 'Autohand') */
  title?: string;
  /** Play notification sound on macOS (default: true) */
  sound?: boolean;
}

export interface StatusLineSettings {
  /** Show provider and model in the composer status line (default: true). */
  showProviderModel?: boolean;
  /** Show remaining context percentage in the status line (default: true). */
  showContext?: boolean;
  /** Show the current workspace path in the status line (default: true). */
  showWorkspacePath?: boolean;
  /** Show the active git branch or worktree label in the status line (default: true). */
  showGitBranch?: boolean;
  /** Show composer command hints such as ?, /, @, and ! (default: true). */
  showCommandHint?: boolean;
  /** Show pull request number, falling back to PR #123 when none is associated (default: true). */
  showPullRequest?: boolean;
  /** Show lines added and removed during the current session (default: false). */
  showSessionLines?: boolean;
  /** Show queued request count in the status line (default: true). */
  showQueue?: boolean;
  /** Show active turn status text while the agent is working (default: true). */
  showActiveStatus?: boolean;
  /** Show elapsed time and token metrics while the agent is working (default: true). */
  showActiveMetrics?: boolean;
  /** Show the cancel hint while the agent is working (default: true). */
  showCancelHint?: boolean;
  /** Show the mode word (PLAN/YOLO/AUTO) next to the glyph in the help line (default: true). */
  showModeLabel?: boolean;
}

// ── Status bar section model ──────────────────────────────────────────────

/** Priority tier for overflow pipeline (lowest dropped first). */
export type SectionPriority = 'critical' | 'high' | 'normal' | 'low' | 'ambient';

/** A single pluggable status bar section. */
export interface StatusSectionConfig {
  /** Section identifier — must be a known section ID (see STATUS_SECTION_IDS). */
  id: string;
  /** Which line this section renders on (1 = identity, 2 = state). */
  line: 1 | 2;
  /** Whether this section is enabled (default: true). */
  enabled?: boolean;
  /** Override the default priority for this section. */
  priority?: SectionPriority;
  /** Override the theme color token for this section. */
  color?: string;
}

/** All known section IDs from the design doc. */
export const STATUS_SECTION_IDS = [
  // Line 1: identity
  'project', 'git', 'gitAhead', 'gitBehind', 'dirty', 'worktree', 'pr',
  'model', 'provider', 'mode', 'context', 'tokens', 'cost', 'clock',
  // Line 2: state
  'agents', 'mcp', 'diff', 'research', 'tasks', 'hints',
] as const;

/** Layout mode for the status bar. */
export type StatusBarLayout = 'classic' | 'two-line';

/** New section-based status bar configuration. */
export interface StatusBarConfig {
  /** Layout mode (default: classic for backward compatibility). */
  layout?: StatusBarLayout;
  /** Ordered list of sections to render. */
  sections?: StatusSectionConfig[];
}

export type TaskListPosition = 'up' | 'above-composer';

export interface UISettings {
  /** Theme name: built-in, config-provided, Ghostty, or custom theme from ~/.autohand/themes/*.json */
  theme?: string;
  /** Inline custom themes keyed by name for project/team config. */
  customThemes?: Record<string, Partial<ThemeDefinition>>;
  autoConfirm?: boolean;
  /** Max characters to display from read/find tool output (full content still sent to the model) */
  readFileCharLimit?: number;
  /** Hide tool output blocks from terminal display while preserving transcript/model context (default: false) */
  silentToolOutput?: boolean;
  /**
   * How tool results appear in the transcript: `compact` shows the first lines and
   * opens the rest on demand, `full` prints everything (default: compact).
   */
  toolOutput?: 'compact' | 'full';
  /** Position of the active task list in the Ink composer area (default: above-composer). */
  taskListPosition?: TaskListPosition;
  /** Show notification when work is completed (default: true) */
  showCompletionNotification?: boolean;
  /** Ask the model to include a concise completion report after action turns (default: true) */
  completionReportEnabled?: boolean;
  /** Show LLM thinking/reasoning process (default: false) */
  showThinking?: boolean;
  /** Render assistant markdown (headings, lists, code, tables) in the terminal instead of showing it as written (default: true) */
  renderMarkdown?: boolean;
  /** Deprecated: Ink 7 + React 19 is now the default interactive UI and this setting is ignored. */
  useInkRenderer?: boolean;
  /** Ring terminal bell when task completes - shows badge on terminal tab (default: false) */
  terminalBell?: boolean;
  /** Check for CLI updates on startup (default: true) */
  checkForUpdates?: boolean;
  /** Hours between update checks (default: 24) */
  updateCheckInterval?: number;
  /** Offer to install a newer version when an interactive session starts (default: true) */
  promptForUpdates?: boolean;
  /** Custom activity verbs for working indicator (string for fixed, string[] for pool) */
  activityVerbs?: string | string[];
  /** Show rotating activity verbs in the working indicator (default: true) */
  activityVerbsEnabled?: boolean;
  /** Symbol shown before activity verb (default: '✳') */
  activitySymbol?: string;
  /** Display language locale (e.g., 'en', 'zh-cn', 'fr') */
  locale?: string;
  /** Native OS desktop notifications when user attention is needed (default: true) */
  notifications?: boolean | NotificationConfig;
  /** Show LLM-generated next-step suggestions in prompt placeholder (default: true) */
  promptSuggestions?: boolean;
  /** Background, read-only repository review offered after the first completed turn (default: true). */
  repositoryReadiness?: boolean;
  /** Rotate capability tips below the working status or completion summary, above the composer (default: true) */
  showTips?: boolean;
  /**
   * While a turn runs, `select` queues drafts with Enter and steers only a
   * selected queued message. `steer` and `queue` retain the direct Enter and
   * Shift+Enter steering shortcuts for existing configurations. Default: select.
   */
  enterWhileWorking?: 'select' | 'steer' | 'queue';
  /**
   * Interaction mode a terminal session starts in (full-screen default: automode; classic: default).
   * Explicit flags and a restricted permission mode always take precedence.
   */
  defaultInteractionMode?: 'default' | 'plan' | 'automode' | 'yolo';
  /** Enable mouse click-to-position editing in the Ink composer (default: true). */
  mouseComposerCursor?: boolean;
  /** Directory a session opened from `/agents` runs in when it was saved elsewhere: ask each time (default), its own, or the current one. */
  resumeDirectory?: 'ask' | 'session' | 'current';
  /** Shortcut profile for the Ink composer: Autohand defaults or another agent's conventions (default: autohand). */
  keybindingProfile?: KeybindingProfileId;
  /** Legacy fixed composer status-line display preferences (migrated to statusBar). */
  statusLine?: StatusLineSettings;
  /** New section-based status bar configuration. */
  statusBar?: StatusBarConfig;
}

export interface AgentSettings {
  /** Maximum iterations per user request (default: 100) */
  maxIterations?: number;
  /** Default delegated-agent model request cap, including its final summary (default: 30; 1..1000). */
  subagentMaxIterations?: number;
  /** Limits for one run, shared with in-process sub-agents; CLI flags --max-requests, --max-tokens, --max-duration win. */
  budget?: {
    /** Model requests before the run stops. */
    maxRequests?: number;
    /** Reported tokens before the run stops. */
    maxTokens?: number;
    /** Seconds of wall time before the run stops. */
    maxDurationSeconds?: number;
  };
  /** Enable request queue - allow typing while agent works (default: true) */
  enableRequestQueue?: boolean;
  /** Switch the session into auto mode while a goal is active (default: true) */
  goalAutoMode?: boolean;
  /** End authenticated interactive sessions after an idle timeout (default: true) */
  idleLogoutEnabled?: boolean;
  /** Milliseconds of inactivity before ending an authenticated session (default: 14400000 — 4 hours) */
  idleTimeoutMs?: number;
  /** Maximum session failure retries before giving up (default: 3) */
  sessionRetryLimit?: number;
  /** Delay in milliseconds between retries (default: 1000) */
  sessionRetryDelay?: number;
  /** Enable debug output (default: false) */
  debug?: boolean;
  /** Max tool calls to execute in parallel per iteration (default: 5, set 1 for sequential) */
  parallelToolConcurrency?: number;
  /** Cache local tool schema selection for equivalent turns (default: true) */
  toolSelectionCache?: boolean;
  /** Extract and save durable memories after completed interactive turns (default: true) */
  autoMemory?: boolean;
  /**
   * Give stored memories to the model: prompt and context injection, sub-agent lessons and the
   * memory-reading tools (default: true). Saving memories is governed separately by `autoMemory`.
   */
  useMemories?: boolean;
}

export interface SessionsSettings {
  /** How this session reacts to other sessions in the same workspace (default: warn). */
  awareness?: 'passive' | 'warn' | 'coordinate';
  communication?: import('./session/peers/PeerSettings.js').PeerCommunicationSettings;
}

export interface TelemetrySettings {
  /** Enable/disable telemetry (default: false, opt-in) */
  enabled?: boolean;
  /** API endpoint (default: https://api.autohand.ai) */
  apiBaseUrl?: string;
  /** Upload full session content to cloud (default: false, explicit opt-in) */
  enableSessionSync?: boolean;
  /** Company secret for API authentication */
  companySecret?: string;
}

export interface TracesSettings {
  /** Version of the trace consent notice the user has answered. */
  consentVersion?: number;
  /** Master switch for local agent-session monitoring and Work Map (default: false). */
  enabled?: boolean;
  /** Upload normalized trace data to the authenticated Autohand account (default: false). */
  cloudSync?: boolean;
  /** Metadata omits message/part content; full requires a separate explicit choice. */
  contentMode?: 'metadata' | 'full';
  /** Make locally derived aggregate data available to discovery and the agent (default: true when enabled). */
  discoveryMap?: boolean;
  /** Override the control-plane API endpoint. */
  apiBaseUrl?: string;
  /** Daemon scan interval in milliseconds. */
  pollIntervalMs?: number;
}

export interface AutoReportSettings {
  /** Enable auto-reporting of errors to GitHub (default: true, opt-out) */
  enabled?: boolean;
}

export interface FeatureFlagSettings {
  /** Full-screen interactive terminal (default: true); opt out with false and restart. */
  fullScreenMode?: boolean;
  multi_agent_v2?: {
    /** Total session threads including the main agent. Integer 1–64; default 9. */
    max_concurrent_threads_per_session?: number;
  };
  /** Gate Autohand-hosted inference provider, models, setup, RPC, and ACP surfaces. */
  autohand_inference?: boolean;
  /** Remote feature flag environment (default: production) */
  environment?: string;
  /** Local opt-outs for remote feature flags. Users can only force remote-enabled flags off. */
  remoteOverrides?: Record<string, 'off'>;
  /** Enable the CLI token activity dashboard for /usage daily/weekly/monthly. */
  cliUsageV2?: boolean;
  /** Enable the v2 usage dashboard command and /status usage panel. */
  usageV2?: boolean;
  /** Enable AWS Bedrock provider support. */
  awsBedrockProvider?: boolean;
  /** Enable persistent goals across CLI, tools, RPC, and ACP. Defaults to true. */
  slashGoal?: boolean;
  /** Use compact programmatic tool dispatch by default; false restores direct tool selection. */
  codeMode?: boolean;
  /** Opt in to bounded local skill discovery and revision-pinned task instructions. */
  adaptiveSkills?: boolean;
  /** Show real-time token usage (tokens up/down + context window occupancy) in the status line. */
  tokenUsageStatus?: boolean;
  /** Enable experimental provider-native prompt cache affinity. */
  promptCaching?: boolean;
  /** Resolve and run explicitly requested specialist rosters before the lead turn. */
  automaticSpecialists?: boolean;
  /** Enable the experimental /fork session branching surface. */
  experimentalFork?: boolean;
  /** Enable the experimental /clone session duplication surface. */
  experimentalClone?: boolean;
  /** Enable the experimental /handoff session surface. */
  experimentalHandoff?: boolean;
  /** Enable lanes: named background agents listed under the composer. */
  cliLanes?: boolean;
  /** Enable negotiated browser automation protocol v2 tools. */
  experimentalBrowserToolsV2?: boolean;
  /** Record model-visible file coverage in the active session. */
  readStateLedger?: boolean;
  /** Deduplicate repeated unchanged file windows; implies readStateLedger. */
  readStateDedup?: boolean;
  /** Require a complete unchanged read before direct file mutations; implies earlier read-state flags. */
  readBeforeWrite?: boolean;
}

export type PermissionMode = 'interactive' | 'unrestricted' | 'restricted' | 'external';

export interface PermissionRule {
  tool: string;
  pattern?: string;
  action: 'allow' | 'deny' | 'prompt';
}

export interface PermissionSettings {
  /** Runtime workspace layer. Kept separate so source-rule semantics cannot shadow user denies. */
  workspaceScopes?: PermissionSettings[];
  /** Source semantics for rules added by the Claude permission importer. */
  importedClaudeRules?: import('./permissions/importedClaudeRules.js').ImportedClaudeRule[];
  /** Permission mode: interactive (default), unrestricted (no prompts), restricted (deny all dangerous), external (callback) */
  mode?: PermissionMode;
  /** Commands/tools that never require approval (e.g., "run_command:npm *") */
  allowList?: string[];
  /** Commands/tools that are always blocked (e.g., "run_command:rm -rf *") */
  denyList?: string[];
  /** @deprecated legacy alias for allowList */
  whitelist?: string[];
  /** @deprecated legacy alias for denyList */
  blacklist?: string[];
  /** Custom rules for fine-grained control */
  rules?: PermissionRule[];
  /** Remember user decisions for this session (default: true) */
  rememberSession?: boolean;
}

/** A partial config a profile layers on top of the file for one run. */
export type ConfigProfile = Partial<Omit<AutohandConfig, 'profiles' | 'auth'>>;

export interface RunConfigOverlayEntry {
  path: string[];
  applied: unknown;
  hadBase: boolean;
  base?: unknown;
}

/** Runtime-only record of the profile and `--set` values layered at load time. */
export interface RunConfigOverlaySnapshot {
  profile?: string;
  entries: RunConfigOverlayEntry[];
}

export interface ShellSettings {
  executable?: string;
  dialect?: 'posix' | 'fish' | 'cmd' | 'powershell';
  /** Environment inherited by commands Autohand runs; see docs/config-reference.md. */
  env?: {
    inherit?: 'all' | 'essential' | 'none';
    include?: string[];
    exclude?: string[];
    set?: Record<string, string>;
  };
}

export interface NetworkSettings {
  /** Maximum retry attempts for failed requests (default: 3, max: 5) */
  maxRetries?: number;
  /** Timeout in milliseconds for requests (default: 30000) */
  timeout?: number;
  /** Delay between retries in milliseconds (default: 1000) */
  retryDelay?: number;
}

export interface ExternalAgentsConfig {
  enabled?: boolean;
  paths?: string[];
}

/** Auth settings stored in config */
export interface AuthSettings {
  token?: string;
  user?: AuthUser;
  expiresAt?: string;
  /** Command that prints an Autohand API key for bare mode authentication. */
  apiKeyHelper?: string;
}

export interface CommunitySkillsSettings {
  /** Enable community skills features (default: true) */
  enabled?: boolean;
  /** Show skill suggestions on startup when no vendor skills exist (default: true) */
  showSuggestionsOnStartup?: boolean;
  /** Automatically backup discovered vendor skills to API (default: true) */
  autoBackup?: boolean;
}

// ============ MCP (Model Context Protocol) Config Types ============

export interface McpSettings {
  /** Enable MCP support (default: true) */
  enabled?: boolean;
  /** Manually configured MCP servers */
  servers?: McpServerConfigEntry[];
}

/** MCP server entry in config.json (mirrors McpServerConfig from mcp/types.ts) */
export interface McpServerConfigEntry {
  /** Unique name for this server */
  name: string;
  /** Transport type: 'stdio' spawns a process, 'sse'/'http' connects via HTTP */
  transport: 'stdio' | 'sse' | 'http';
  /** Command to start the server (stdio transport) */
  command?: string;
  /** Arguments for the command */
  args?: string[];
  /** Endpoint URL (sse/http transport) */
  url?: string;
  /** Environment variables to pass to the server */
  env?: Record<string, string>;
  /** Custom HTTP headers (http/sse transport) */
  headers?: Record<string, string>;
  /** Whether to auto-connect on startup (default: true) */
  autoConnect?: boolean;
  /** Keep this server on this device; do not publish it to the account control plane. */
  localOnly?: boolean;
  /** JSON-RPC framing for stdio servers (default: Content-Length with compatibility fallback) */
  stdioFraming?: 'content-length' | 'newline';
  /** Account-scoped connector ID assigned by the Autohand Console control plane. */
  managedConnectorId?: string;
  /** Last connector revision applied from the Autohand Console control plane. */
  managedConnectorRevision?: number;
}

// ============ Community MCP Registry Types ============

/** MCP server category in the community registry */
export interface McpRegistryCategory {
  id: string;
  name: string;
  description: string;
}

/** Community MCP server from GitHub registry */
export interface GitHubCommunityMcp {
  id: string;
  name: string;
  description: string;
  category: string;
  tags?: string[];
  transport: 'stdio' | 'sse' | 'http';
  command?: string;
  /** Endpoint URL for HTTP and SSE transports. */
  url?: string;
  args?: string[];
  envVars?: string[];
  requiredArgs?: string[];
  isFeatured?: boolean;
  isCurated?: boolean;
  rating?: number;
  installCount?: number;
  directory: string;
  files: string[];
  version?: string;
  license?: string;
  author?: string;
  npmPackage?: string;
  sourceUrl?: string;
}

/** Community MCP registry index fetched from GitHub */
export interface CommunityMcpRegistry {
  version: string;
  updatedAt: string;
  servers: GitHubCommunityMcp[];
  categories: McpRegistryCategory[];
}

/** Cached MCP registry with timestamp */
export interface CachedMcpRegistry {
  registry: CommunityMcpRegistry;
  fetchedAt: number;
  etag?: string;
}

// ============ Auto-Mode Types ============

/** Status of an auto-mode session */
export type AutomodeStatus = 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';

/** Cancel reason for auto-mode */
export type AutomodeCancelReason =
  | 'user_escape'      // ESC key pressed
  | 'user_cancel'      // /automode cancel command
  | 'hook_cancel'      // Cancelled via hook
  | 'rpc_cancel'       // Cancelled via RPC call
  | 'acp_cancel'       // Cancelled via ACP
  | 'max_iterations'   // Hit iteration limit
  | 'max_runtime'      // Hit runtime limit
  | 'max_cost'         // Hit cost limit
  | 'circuit_breaker'  // Circuit breaker triggered
  | 'completion'       // Completion promise detected
  | 'error';           // Error occurred

/** Auto-mode progress stored in a private run directory under AUTOHAND_HOME. */
export interface AutomodeSessionState {
  /** Session ID */
  sessionId: string;
  /** Original prompt */
  prompt: string;
  /** Start timestamp */
  startedAt: string;
  /** Current iteration */
  currentIteration: number;
  /** Maximum iterations */
  maxIterations: number;
  /** Current status */
  status: AutomodeStatus;
  /** Git branch name */
  branch?: string;
  /** Worktree path (if using worktree) */
  worktreePath?: string;
  /** Last checkpoint commit */
  lastCheckpoint?: {
    commit: string;
    message: string;
    timestamp: string;
  };
  /** Files created during session */
  filesCreated: number;
  /** Files modified during session */
  filesModified: number;
  /** Completion promise to detect */
  completionPromise: string;
  /** Cancel reason if cancelled */
  cancelReason?: AutomodeCancelReason;
  /** Error message if failed */
  errorMessage?: string;
}

/** Iteration log entry for changelog */
export interface AutomodeIterationLog {
  iteration: number;
  timestamp: string;
  actions: string[];
  checkpoint?: {
    commit: string;
    message: string;
  };
  tokensUsed?: number;
  cost?: number;
}

/** Circuit breaker state */
export interface AutomodeCircuitBreaker {
  /** Consecutive iterations with no file changes */
  noProgressCount: number;
  /** Consecutive iterations with same error output */
  sameErrorCount: number;
  /** Last error hash for comparison */
  lastErrorHash?: string;
  /** Consecutive test-only iterations */
  testOnlyCount: number;
  /** Consecutive iterations modifying only the same file(s) */
  sameFileRepeatCount: number;
  /** Serialized set of files modified in the last iteration */
  lastModifiedFiles?: string;
}

/** Share settings in config */
export interface ShareSettings {
  /** Enable/disable /share command (default: true) */
  enabled?: boolean;
}

/** Settings sync configuration */
export interface SyncSettings {
  /** Enable/disable background sync (default: false; explicitly opt in). */
  enabled?: boolean;
  /** Sync interval in milliseconds (default: 300000 = 5 min) */
  interval?: number;
  /** Session history budget in MiB (default 100, maximum 1024). */
  sessionsBudgetMb?: number;
  /** Glob patterns to exclude from sync */
  exclude?: string[];
  /** Include telemetry data in sync (requires user consent, default: false) */
  includeTelemetry?: boolean;
  /** Include feedback data in sync (requires user consent, default: false) */
  includeFeedback?: boolean;
}

/** Auto-mode settings in config */
export interface AutomodeSettings {
  /** Default max iterations (default: 50) */
  maxIterations?: number;
  /** Default max runtime in minutes (default: 120) */
  maxRuntime?: number;
  /** Default max cost in dollars (default: 10) */
  maxCost?: number;
  /** Default checkpoint interval (default: 5) */
  checkpointInterval?: number;
  /** Default completion promise text (default: "DONE") */
  completionPromise?: string;
  /** Use git worktree by default (default: true) */
  useWorktree?: boolean;
  /** Circuit breaker: max no-progress iterations (default: 3) */
  noProgressThreshold?: number;
  /** Circuit breaker: max same-error iterations (default: 5) */
  sameErrorThreshold?: number;
  /** Circuit breaker: max test-only iterations (default: 3) */
  testOnlyThreshold?: number;
  /** Circuit breaker: max same-file-only iterations (default: 3) */
  sameFileThreshold?: number;
}

// ============ Hooks System Types ============

/** Hook events that can be subscribed to */
export type HookEvent =
  | 'program-status'
  | 'pre-tool'
  | 'post-tool'
  | 'file-modified'
  | 'pre-prompt'
  | 'stop'              // Agent finished responding (turn complete)
  | 'post-response'     // Alias for 'stop' (backward compatibility)
  | 'session-error'
  | 'rate-limit'        // Provider rate limit ended the turn (no session retry)
  | 'subagent-start'
  | 'subagent-progress'
  | 'subagent-message'
  | 'subagent-cancel-requested'
  | 'subagent-stop'     // Subagent (Task tool) finished
  | 'lane-open'         // A background lane started (cli_lanes)
  | 'lane-message'      // A message went from main to a lane or from a lane to main
  | 'lane-cancel-requested'
  | 'lane-stop'         // A lane finished: completed, partial, failed or cancelled
  | 'computer-use-start'
  | 'computer-use-progress'
  | 'computer-use-error'
  | 'computer-use-stop'
  | 'session-start'     // Session begins (startup, resume, clear)
  | 'session-end'       // Session ends (quit, exit)
  | 'pre-clear'          // Fires before memory extraction on /clear or /new
  | 'permission-request' // Permission dialog shown
  | 'permission-denied'  // User or policy refused a permission request
  | 'notification'      // Notification sent to user
  // Auto-mode events
  | 'automode:start'    // Auto-mode loop started
  | 'automode:iteration' // Each iteration of auto-mode loop
  | 'automode:checkpoint' // Git commit checkpoint made
  | 'automode:pause'    // Auto-mode loop paused
  | 'automode:resume'   // Auto-mode loop resumed
  | 'automode:cancel'   // Auto-mode loop cancelled (trigger to cancel)
  | 'automode:complete' // Auto-mode loop completed successfully
  | 'automode:error'    // Auto-mode error occurred
  // Auto-research events
  | 'autoresearch:start'    // Auto-research session started or resumed
  | 'autoresearch:pause'    // Auto-research session paused
  | 'autoresearch:init'     // init_experiment configured the session
  | 'autoresearch:before'   // Before an auto-research experiment iteration runs
  | 'autoresearch:run'      // run_experiment executed the benchmark
  | 'autoresearch:after'    // After an auto-research experiment iteration runs
  | 'autoresearch:log'      // log_experiment recorded a result
  | 'autoresearch:decision' // Deterministic ledger decision persisted
  | 'autoresearch:replay'   // Detached replay completed
  | 'autoresearch:rescore'  // Stored measurements were rescored
  | 'autoresearch:prune'    // Artifact retention preview or apply completed
  | 'autoresearch:complete' // Auto-research loop completed
  | 'autoresearch:error'    // Auto-research error occurred
  // Learn events
  | 'pre-learn'          // Fires before a learn operation begins
  | 'post-learn'         // Fires after a learn operation completes
  // Goal authoring events
  | 'goal-written:completed' // Fires after a goal objective is created
  // Team events
  | 'team-created'       // Lead creates a team
  | 'teammate-spawned'   // Teammate process started
  | 'teammate-idle'      // Teammate finished task and is idle
  | 'task-assigned'      // Task assigned to a teammate
  | 'task-completed'     // Task marked as done
  | 'team-shutdown'       // Team cleanup completed
  // Review events
  | 'review:start'
  | 'review:end'
  | 'review:paused'
  | 'review:failed'
  | 'review:completed'
  // Mode events
  | 'mode-change'        // Permission mode changed (unrestricted, yolo, etc.)
  // Context lifecycle events
  | 'context:compact'    // Context was compacted (messages removed/summarized)
  | 'context:overflow'   // Context overflow detected (API 400 error)
  | 'context:warning'    // Context usage crossed warning threshold
  | 'context:critical';  // Context usage crossed critical threshold

/** Filter to limit when a hook fires */
export interface HookFilter {
  /** Only fire for specific tools (e.g., ["run_command", "write_file"]) */
  tool?: string[];
  /** Only fire for specific file paths (glob patterns like "src/**.ts") */
  path?: string[];
}

export type ImportedHookSource = 'claude' | 'codex' | 'cursor' | 'grok';

export interface ImportedHookOrigin {
  id: string;
  source: ImportedHookSource;
  event: string;
  configPath: string;
  workspaceRoot?: string;
  workingDirectory?: string;
}

/** Hook definition for config-based hooks */
/** Event names from the original hooks documentation; each maps onto real lifecycle events. */
export type LegacyHookEvent =
  | 'on_session_start' | 'on_session_end' | 'on_session_resume'
  | 'before_tool_call' | 'after_tool_call' | 'on_tool_error'
  | 'on_file_change' | 'on_file_create' | 'on_file_delete' | 'on_file_read'
  | 'before_command' | 'after_command'
  | 'on_user_message' | 'on_agent_response'
  | 'on_error' | 'on_permission_denied'
  | 'on_automode_start' | 'on_automode_stop' | 'on_automode_iteration'
  | 'on_subagent_start' | 'on_subagent_stop'
  | 'on_permission_request' | 'on_notification';

/** Any name a hook may be configured under: a lifecycle event or a legacy alias. */
export type HookEventName = HookEvent | LegacyHookEvent;

export interface HookDefinition {
  importedFrom?: ImportedHookOrigin;
  /** Event to hook into (lifecycle event or legacy alias) */
  event: HookEventName;
  /** Shell command to execute (receives context via env vars and JSON via stdin) */
  command: string;
  /** Description for /hooks display */
  description?: string;
  /** Whether hook is enabled (default: true) */
  enabled?: boolean;
  /** Timeout in ms (default: 5000) */
  timeout?: number;
  /** Run async without blocking (default: false) */
  async?: boolean;
  /** Regex pattern to match tool names, notification types, session types, etc. */
  matcher?: string;
  /** Filter to specific tools or paths */
  filter?: HookFilter;
}

/** Hooks configuration settings */
export interface HooksSettings {
  /** Enable/disable hooks globally (default: true) */
  enabled?: boolean;
  /** Registered hook definitions */
  hooks?: HookDefinition[];
}

/** Hook response for control flow decisions (parsed from stdout JSON) */
export interface HookResponse {
  /** Decision for tool/permission hooks: allow, deny, ask, or block */
  decision?: 'allow' | 'deny' | 'ask' | 'block';
  /** Reason for decision (shown to agent or user) */
  reason?: string;
  /** Whether to continue execution (false stops the agent) */
  continue?: boolean;
  /** Message shown when continue is false */
  stopReason?: string;
  /** Modified tool input (for pre-tool/permission-request hooks) */
  updatedInput?: Record<string, unknown>;
  /** Additional context to add to conversation */
  additionalContext?: string;
}

/** Saved provider/model exception for a named sub-agent definition. */
export interface TeamAgentModelOverride {
  provider?: ProviderName;
  model?: string;
}

/** Team coordination settings */
export interface TeamSettings {
  /** Enable team features (default: true) */
  enabled?: boolean;
  /** Legacy display preference retained for configuration compatibility. */
  teammateMode?: 'auto' | 'in-process' | 'tmux';
  /** Maximum simultaneous teammates (default: 5) */
  maxTeammates?: number;
  /** Provider used for teammates when no member-specific assignment is supplied. */
  defaultProvider?: ProviderName;
  /** Model used for teammates when no member-specific assignment is supplied. */
  defaultModel?: string;
  /** Provider/model exceptions keyed by registered sub-agent name. */
  agentModelOverrides?: Record<string, TeamAgentModelOverride>;
}

export interface ChromeConfigSettings {
  /** Installed extension id used for direct handoff into the Chrome extension UI */
  extensionId?: string;
  /** Preferred Chromium browser for `/browser` launches */
  browser?: 'auto' | 'chrome' | 'chromium' | 'brave' | 'edge';
  /** Browser user data root used to target the correct installed profile */
  userDataDir?: string;
  /** Browser profile directory name, such as "Default" or "Profile 1" */
  profileDirectory?: string;
  /** Fallback install/continue URL when the extension id is not configured */
  installUrl?: string;
  /** Whether to start the browser bridge automatically with the CLI (default: false) */
  enabledByDefault?: boolean;
}

export interface DreamSettings {
  enabled?: boolean;
  idleTimeoutMinutes?: number;
  maxMemoriesPerDream?: number;
  scope?: 'project' | 'user';
  provider?: string;
  model?: string;
  maxDreamsPerDay?: number;
  maxTokensPerDream?: number;
  screensaver?: boolean;
}

export interface AutohandConfig {
  provider?: ProviderName;
  /** In-process GGUF inference available only to Blueprint answer-only RPC. */
  blueprintLocal?: BlueprintLocalSettings;
  autohandai?: AutohandAISettings;
  openrouter?: OpenRouterSettings;
  /** Anthropic Claude Messages API settings */
  anthropic?: AnthropicSettings;
  ollama?: ProviderSettings;
  llamacpp?: ProviderSettings;
  openai?: OpenAISettings;
  mlx?: ProviderSettings;
  llmgateway?: LLMGatewaySettings;
  /** Azure OpenAI settings */
  azure?: AzureSettings;
  /** Z.ai (Zhipu AI) settings */
  zai?: ZaiSettings;
  /** Sakana.AI Fugu API settings */
  sakana?: SakanaSettings;
  /** Google Cloud Vertex AI settings */
  vertexai?: VertexAISettings;
  /** xAI settings (gGrok models via xAI's API) */
  xai?: XAISettings;
  /** Cerebras AI settings (GLM and Qwen models) */
  cerebras?: CerebrasSettings;
  /** NVIDIA AI Cloud settings (NVIDIA NIM models) */
  nvidia?: NvidiaAISettings;
  /** DeepSeek API settings */
  deepseek?: DeepSeekSettings;
  /** AWS Bedrock settings */
  bedrock?: BedrockSettings;
  /** User-defined providers that can be selected with provider: "custom:<id>" */
  customProviders?: Record<string, CustomProviderSettings>;
  /** Configuration owned by trusted runtime providers selected with provider: "extension:<id>" */
  extensionProviders?: Partial<Record<ExtensionProviderId, ExtensionProviderSettings>>;
  workspace?: WorkspaceSettings;
  ui?: UISettings;
  agent?: AgentSettings;
  sessions?: SessionsSettings;
  telemetry?: TelemetrySettings;
  traces?: TracesSettings;
  permissions?: PermissionSettings;
  network?: NetworkSettings;
  /** Child-process controls for shell tools and `!` commands. */
  shell?: ShellSettings;
  /** Model-facing command output; terminal capture retains its independent limit. */
  tools?: { maxCommandOutputChars?: number };
  /** Named run profiles selected with `--profile <name>`; each is a partial config layered for that run only. */
  profiles?: Record<string, ConfigProfile>;
  externalAgents?: ExternalAgentsConfig;
  api?: {
    baseUrl?: string;
    accountId?: string;
    companySecret?: string;
  };
  /** Authentication settings */
  auth?: AuthSettings;
  /** Community skills settings */
  communitySkills?: CommunitySkillsSettings;
  skills?: import('./skills/types.js').AdaptiveSkillSettings;
  /** Hooks system settings */
  hooks?: HooksSettings;
  /** Auto-mode settings */
  automode?: AutomodeSettings;
  /** Share settings */
  share?: ShareSettings;
  /** Settings sync configuration (syncs ~/.autohand/ to cloud for logged users) */
  sync?: SyncSettings;
  /** Auto-report settings (automatic error reporting to GitHub) */
  autoReport?: AutoReportSettings;
  /** Local feature flag preferences and remote flag opt-outs */
  features?: FeatureFlagSettings;
  /** Web search provider settings */
  search?: SearchSettings;
  /** MCP (Model Context Protocol) settings */
  mcp?: McpSettings;
  /** Team coordination settings */
  teams?: TeamSettings;
  /** Browser extension integration settings */
  chrome?: ChromeConfigSettings;
  /** Idle background reflection (dream) settings */
  dream?: DreamSettings;
  /**
   * Set once the "your provider hit a rate limit — try Autohand?" offer has been shown, so it
   * never nags a second time. Only relevant for users on their own (non-autohandai) provider.
   */
  autohandaiSwitchPromptShown?: boolean;
}

/** Supported web search providers */
export type SearchProvider = 'autohand' | 'brave' | 'duckduckgo' | 'parallel' | 'google' | 'browser-profile' | 'exa' | 'keenable';

/** Web search provider settings */
export interface SearchSettings {
  /** Active search provider (default: browser-profile; explicit configuration takes precedence) */
  provider?: SearchProvider;
  /** Brave Search API key */
  braveApiKey?: string;
  /** Parallel.ai API key */
  parallelApiKey?: string;
  /** Exa.ai API key */
  exaApiKey?: string;
  /** Keenable API key */
  keenableApiKey?: string;
}

export interface LoadedConfig extends AutohandConfig {
  configPath: string;
  /** True if config was just created (first run) */
  isNewConfig?: boolean;
  /**
   * Runtime-only: the workspace whose `.autohand/` project files were layered
   * into this config. Reloads use it to keep the same project overlays.
   * Never persisted.
   */
  overlayWorkspaceRoot?: string;
  /**
   * Runtime-only record of what workspace overlays contributed at load time.
   * `saveConfig` uses it to keep project data out of the file it writes.
   * Never persisted.
   */
  workspaceOverlay?: WorkspaceOverlaySnapshot;
  /**
   * Runtime-only trust state for project hooks, MCP servers, and tool files
   * declared in `<workspace>/.autohand/`. Present only when the workspace
   * declares any. Never persisted.
   */
  workspaceTrust?: WorkspaceTrustState;
  /**
   * Runtime-only record of the `--profile` and `--set` values layered at load
   * time. `saveConfig` restores the file's own values under those paths unless
   * the user changed them during the run. Never persisted.
   */
  runOverlay?: RunConfigOverlaySnapshot;
}

/** Whether a workspace's project hooks, MCP servers, and tool files may run. */
export interface WorkspaceTrustState {
  /** Workspace whose project files declare the entries */
  workspaceRoot: string;
  /** Hash of the declared hooks, MCP servers, and tool files; any change asks again */
  fingerprint: string;
  /** True when the user trusted this workspace for exactly these entries */
  trusted: boolean;
  /** Project hooks after layering, in the order they apply */
  hooks: HookDefinition[];
  /** Project MCP servers after layering */
  mcpServers: McpServerConfigEntry[];
  /** Project tool files under `.autohand/tools/`, sorted by name, with content hashes */
  tools: WorkspaceTrustToolEntry[];
}

/** A project tool file, identified by workspace-relative path and content hash. */
export interface WorkspaceTrustToolEntry {
  /** Path relative to the workspace root, e.g. `.autohand/tools/deploy.json` */
  file: string;
  /** Hex sha256 of the file bytes */
  sha256: string;
}

/** Keys of plain settings objects that workspace overlays merge field by field. */
export type WorkspaceOverlayObjectKey = 'agent' | 'network' | 'telemetry' | 'permissions' | 'dream';

/**
 * What `.autohand/config.*` and `.autohand/settings.local.json` changed when a
 * config was loaded for a workspace. A plain JSON value so it survives spreads
 * and `structuredClone`.
 */
export interface WorkspaceOverlaySnapshot {
  hooks?: {
    /** The hooks section of the file being loaded, before any overlay */
    base?: HooksSettings;
    /** The hooks section after overlays were merged */
    applied?: HooksSettings;
    /** Identities of hooks contributed by overlays */
    overlayIds: string[];
    /** Whether an overlay set `hooks.enabled` */
    enabledOverridden: boolean;
  };
  mcp?: {
    base?: McpSettings;
    applied?: McpSettings;
    /** Names of MCP servers contributed by overlays */
    overlayNames: string[];
    enabledOverridden: boolean;
  };
  fields?: Partial<Record<WorkspaceOverlayObjectKey, {
    /** True when the file being loaded had no such section */
    baseMissing: boolean;
    /** Per overlaid field: value before overlays and value after */
    values: Record<string, { base?: unknown; applied?: unknown }>;
  }>>;
}

/** Client context determines which tools are available */
export type ClientContext =
  | 'cli'
  | 'vscode'
  | 'browser'
  | 'slack'
  | 'api'
  | 'restricted'
  | 'blueprint';

/**
 * A custom agent injected for the lifetime of a single session via
 * `--agents <json>`. Normalized from the Claude Code input format (which uses a
 * `prompt` field) into the registry's `systemPrompt` shape.
 */
export interface InlineAgentDefinition {
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  model?: string;
  maxIterations?: number;
  /** Reasoning depth requested by the inline definition. */
  reasoning?: ReasoningEffort;
  /** Skills active for the agent from its first request. */
  skills?: string[];
}

export interface CLIOptions {
  cloud?: boolean;
  cloudAccount?: string;
  cloudRepository?: string;
  cloudConnector?: string;
  cloudBranch?: string;
  cloudProvider?: string;
  /** Select a provider for this process without updating saved configuration. */
  provider?: ProviderName;
  prompt?: string;
  /** Structured output mode for a one-shot command. */
  commandOutputFormat?: CommandOutputFormat;
  /** Raw value from --output-format, normalized into commandOutputFormat at startup. */
  outputFormat?: string;
  /** Raw value from --json, normalized into commandOutputFormat at startup. */
  json?: string | boolean;
  /** Minimal mode: disable featureful startup and require explicit context/auth. */
  bare?: boolean;
  /** Disable background services and background child processes for this run. */
  daemon?: boolean;
  /** Disable startup network operations while retaining local cached state. */
  offline?: boolean;
  path?: string;
  plan?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  debug?: boolean;
  model?: string;
  config?: string;
  temperature?: number;
  resumeSessionId?: string;
  /** SDK-only saved session reference for ordinary RPC startup. */
  sdkSessionReference?: string;
  /** SDK-only continuation of this workspace's most recent saved session. */
  sdkResumeLast?: boolean;
  continue?: boolean;
  resume?: string | boolean;
  /** Keep this run out of session history: nothing saved, no auto-memory, no session sync. */
  ephemeral?: boolean;
  /** --output-schema <file>: the command-mode final answer must be JSON validating against this schema. */
  outputSchema?: string;
  /** --max-requests: model requests this run may make, sub-agents included. */
  maxRequests?: number;
  /** --max-tokens: reported tokens this run may spend, sub-agents included. */
  maxTokens?: number;
  /** --max-duration: seconds of wall time this run may take. */
  maxDuration?: number;
  /** --profile: layer `profiles.<name>` from the config for this run only. */
  profile?: string;
  /** --set key=value overrides for this run only. */
  set?: string[];
  /** Name the workspace's most recent session and exit. */
  rename?: string;
  /** Run in unrestricted mode - no approval prompts */
  unrestricted?: boolean;
  /** --allowed-tools: only these tool patterns are advertised and authorized this run. */
  allowedTools?: string[];
  /** --disallowed-tools: these tool patterns are never advertised or authorized this run. */
  disallowedTools?: string[];
  /** Run in restricted mode - deny all dangerous operations */
  restricted?: boolean;
  /** Run the classified, tool-free Blueprint answer RPC profile. */
  answerOnly?: boolean;
  /** Run only the scoped Autohand device-authorization RPC profile. */
  setupOnly?: boolean;
  /** Disable authenticated idle logout for this process when false */
  idleLogout?: boolean;
  /** Non-interactive /goal command input. Empty value prints goal status. */
  goal?: string;
  /** Fork an existing session reference before entering the interactive loop. */
  fork?: string;
  /**
   * Client context for tool filtering (default: 'cli'). RPC is a transport, not
   * a client: the browser side panel, VS Code, the CLI and third-party
   * integrations all speak it, so each declares itself via --client-context.
   * Only 'browser' loads the browser skill prompt and browser_* tools, which
   * keeps every other client from paying ~2.6k tokens per request for them.
   */
  clientContext?: ClientContext;
  /** Auto-commit with LLM-generated message (runs lint & test first) */
  autoCommit?: boolean;
  /** Activate this skill after a preceding --skill-install flow continues into interactive mode. */
  activateSkillOnStartup?: string;
  /** Auto-generate skills based on project analysis */
  autoSkill?: boolean;
  /** Display current permission settings and exit */
  permissions?: boolean;
  /** Sign in to Autohand account */
  login?: boolean;
  /** Sign out of Autohand account */
  logout?: boolean;
  /** Submit feedback */
  feedback?: boolean;
  /** Enable/disable settings sync (default: false; explicit opt-in required) */
  syncSettings?: boolean;
  /** Enable/disable idle background reflection (dream) */
  dream?: boolean;
  /** Generate git patch without applying changes */
  patch?: boolean;
  /** Output file for patch (default: stdout) */
  output?: string;
  /** Launch in dedicated tmux session */
  tmux?: boolean;
  /** Legacy team display preference retained for CLI compatibility. */
  teammateMode?: 'auto' | 'in-process' | 'tmux';
  // Auto-mode options
  /** Inline task prompt for standalone auto-mode loop */
  autoMode?: string;
  /** Enable interactive auto-mode state for the current session */
  interactiveAutoMode?: boolean;
  /** Max iterations for auto-mode (default: 50) */
  maxIterations?: number;
  /** Completion promise text to detect (default: "DONE") */
  completionPromise?: string;
  /** Run the session in an isolated git worktree (optional explicit worktree name) */
  worktree?: boolean | string;
  /** Run the session in a Zit workspace (optional explicit intent) */
  zit?: boolean | string;
  /** Disable git worktree isolation */
  noWorktree?: boolean;
  /** Checkpoint interval (default: 5) */
  checkpointInterval?: number;
  /** Max runtime in minutes (default: 120) */
  maxRuntime?: number;
  /** Max API cost in dollars (default: 10) */
  maxCost?: number;
  /** Continue into interactive mode after auto-mode completes (TTY only) */
  interactiveOnComplete?: boolean;
  /** Additional directories to include in workspace scope */
  addDir?: string[];
  /** Display language override (e.g., 'en', 'zh-cn', 'fr') */
  displayLanguage?: string;
  /** Enable/disable context compaction (default: true) */
  contextCompact?: boolean;
  /** Web search provider */
  searchEngine?: SearchProvider;
  /** Replace entire system prompt (inline string or file path) */
  sysPrompt?: string;
  /** File path that replaces the entire system prompt. Alias for sysPrompt. */
  systemPromptFile?: string;
  /** Append to system prompt (inline string or file path) */
  appendSysPrompt?: string;
  /** File path appended to the system prompt. Alias for appendSysPrompt. */
  appendSystemPromptFile?: string;
  /** Session-scoped instructions appended after the system prompt (set internally, e.g. by --zit). */
  sessionInstructions?: string;
  /** Explicit MCP config file for bare mode or custom startup. */
  mcpConfig?: string;
  /**
   * Custom agents injected non-interactively. Accepts either inline JSON in the
   * Claude Code format (`{"reviewer":{"description":"...","prompt":"..."}}`) or
   * an external agents directory path.
   */
  agents?: string;
  /**
   * Validated inline agent definitions parsed from `--agents <json>` at startup.
   * Populated by the CLI when `agents` holds inline JSON, then registered as
   * session-scoped agents on the runtime.
   */
  inlineAgents?: InlineAgentDefinition[];
  /** Explicit plugin/meta-tool directory for bare mode or custom startup. */
  pluginDir?: string;
  /** Thinking/reasoning depth level (none, normal, extended) */
  thinking?: string | boolean;
  /** Granular auto-approve pattern (e.g., 'allow:read,write') */
  yolo?: string;
  /** Timeout in seconds for auto-approve mode */
  timeout?: number;
  /** Permission settings from before --yolo was applied, restored when --timeout ends. */
  yoloBasePermissions?: PermissionSettings;
  /** Enable browser integration. False when --no-browser is used. */
  browser?: boolean;
  /** @deprecated Compatibility input for --chrome and --no-chrome. */
  chrome?: boolean;
  /** @deprecated Compatibility input for older programmatic callers. */
  noChrome?: boolean;
}

/** Output contract for one-shot command mode. */
export type CommandOutputFormat = 'text' | 'stream-json' | 'json';

/** Message priority for context management - higher priority messages are retained longer */
export type MessagePriority = 'critical' | 'high' | 'medium' | 'low';

/** Metadata for smart context compression */
export interface MessageMetadata {
  /** Files mentioned or read in this message */
  files?: string[];
  /** Tools used in this message */
  tools?: string[];
  /** Whether this contains a user decision or preference */
  isDecision?: boolean;
  /** Whether this contains error information */
  isError?: boolean;
  /** Original token count before compression */
  originalTokens?: number;
  /** Whether this message was compressed */
  isCompressed?: boolean;
}

/**
 * Text content part for multimodal messages
 */
export interface TextContentPart {
  type: 'text';
  text: string;
}

/**
 * Image content part for multimodal messages (OpenAI/OpenRouter format)
 */
export interface ImageContentPart {
  type: 'image_url';
  image_url: {
    url: string; // data:image/...;base64,... format
  };
}

/**
 * Content parts for multimodal messages
 */
export type ContentPart = TextContentPart | ImageContentPart;

/**
 * Provider-native reasoning content captured from a response so it can be
 * replayed verbatim on the following request. The shape is opaque to Autohand:
 * only the provider that produced a block may interpret it. Anthropic rejects
 * modified or reconstructed thinking blocks, so these are never edited.
 */
export type ProviderReasoningBlock = Readonly<Record<string, unknown>>;

export interface LLMMessage {
  role: MessageRole;
  content: string;
  name?: string;
  /** Replaceable runtime state; serialized at the request tail rather than inside the cached policy. */
  runtimeContextKey?: string;
  /** Tool call ID for tool response messages (required when role is 'tool') */
  tool_call_id?: string;
  /** Tool calls made by the assistant (included when role is 'assistant' and model invoked tools) */
  tool_calls?: LLMToolCall[];
  /** Provider-native reasoning blocks to replay unchanged on the next request */
  reasoningBlocks?: ProviderReasoningBlock[];
  /** Priority for context management (default: medium) */
  priority?: MessagePriority;
  /** Metadata for smart compression */
  metadata?: MessageMetadata;
}

/**
 * Message with multimodal content for API requests
 * Used when converting LLMMessage to API format with images
 */
export interface MultimodalMessage extends Omit<LLMMessage, 'content'> {
  content: string | ContentPart[];
}

/**
 * Function/tool definition for LLM function calling
 * Compatible with OpenAI/OpenRouter function calling API
 */
export interface FunctionDefinition {
  name: string;
  description: string;
  parameters?: {
    type: 'object';
    properties: Record<string, {
      type: string;
      description: string;
      enum?: string[];
      items?: { type: string };
    }>;
    required?: string[];
  };
}

/**
 * Tool call returned by the LLM
 */
export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;  // JSON string of arguments
  };
}

/**
 * Tool choice option for function calling
 */
export type ToolChoice =
  | 'auto'      // LLM decides whether to call a function
  | 'required'  // LLM must call at least one function
  | 'none'      // LLM should not call any function
  | { type: 'function'; function: { name: string } };  // Force specific function

/** Thinking/reasoning depth level for LLM requests */
export type ThinkingLevel = 'none' | 'normal' | 'extended';

/**
 * Provider-agnostic prompt cache affinity for a single logical agent session.
 * Providers that do not support cache affinity ignore this directive.
 */
export interface PromptCacheDirective {
  key: string;
}

export interface LLMRequest {
  reasoningEffort?: ReasoningEffort;
  messages: MultimodalMessage[];
  /** Logical conversation identity for provider routing; never part of the model payload. */
  sessionId?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  /** Live provider deltas; completion still returns the assembled answer and tool calls. */
  onDelta?: (delta: { type: 'content' | 'reasoning'; text: string }) => void;
  /** Tool/function definitions for function calling */
  tools?: FunctionDefinition[];
  /** How the model should choose which tool to use */
  toolChoice?: ToolChoice;
  model?: string;
  signal?: AbortSignal;
  /**
   * Strict output grammar supplied by a trusted caller.
   * Providers that do not support constrained generation may ignore it.
   */
  outputSchema?: Record<string, unknown>;
  /** Thinking/reasoning depth level (default: 'normal') */
  thinkingLevel?: ThinkingLevel;
  /** Optional provider-native prompt cache affinity. */
  promptCache?: PromptCacheDirective;
  /** Chat template kwargs for NVIDIA reasoning models (DeepSeek, Z.ai GLM) */
  chatTemplateKwargs?: NvidiaChatTemplateKwargs;
  /**
   * Called by providers that retry transient failures internally, once before each wait and
   * once when the retry is sent, so the UI can show the pause instead of a silent stall.
   */
  onRetry?: (event: LLMRetryEvent) => void;
}

export type LLMRetryEvent =
  | {
      phase: 'waiting';
      /** How long the provider will sleep before the next attempt. */
      delayMs: number;
      /** 1-based retry number. */
      attempt: number;
      maxAttempts: number;
      /** Short human-readable cause, e.g. "Autohand AI uncached input-token throughput". */
      reason: string;
    }
  | { phase: 'retrying'; attempt: number; maxAttempts: number };

/** Token usage statistics from LLM response */
export interface LLMUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Input tokens read from a provider prompt cache, when explicitly reported. */
  cacheReadTokens?: number;
  /** Input tokens written to a provider prompt cache, when explicitly reported. */
  cacheWriteTokens?: number;
}

export type TokenUsageStatus = 'actual' | 'unavailable';

export type TurnUsage =
  | {
      kind: 'actual';
      provider?: ProviderName;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      /**
       * Summed over only the requests in the turn that reported a figure, so a
       * turn against a provider that never reports cache usage is not recorded
       * as a turn that missed cache.
       */
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | {
      kind: 'unavailable';
      provider?: ProviderName;
      reason: 'not_reported';
    };

export interface LLMResponse {
  /** Embedded assistant output images for the live UI only. */
  imageUrls?: string[];
  id: string;
  created: number;
  content: string;
  /** Tool calls from the LLM (native function calling) */
  toolCalls?: LLMToolCall[];
  /** Finish reason from the API */
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  /** Token usage statistics */
  usage?: LLMUsage;
  /** Provider-native reasoning blocks that must be replayed on the next request */
  reasoningBlocks?: ProviderReasoningBlock[];
  /**
   * Human-readable reasoning text surfaced for display, when the provider
   * returns reasoning separately from `content` (e.g. Ollama's
   * `message.thinking`). Unlike `reasoningBlocks` this is never replayed back
   * to the provider — it exists so the CLI can show the model's thinking.
   */
  reasoning?: string;
  raw: unknown;
}

export interface ToolRegistryEntry {
  name: string;
  description: string;
  requiresApproval?: boolean;
  approvalMessage?: string;
  source: 'builtin' | 'meta' | 'extension';
  scope?: 'user' | 'project';
  disabled?: boolean;
  createdAt?: string;
  schemaVersion?: number;
  handlerPreview?: string;
  reuseHint?: string;
  extensionId?: string;
  extensionVersion?: string;
}

export type BrowserTarget =
  | { kind: 'ref'; ref: string }
  | { kind: 'selector'; selector: string }
  | { kind: 'role'; role: string; name?: string; exact?: boolean };

export type BrowserTargetInput = {
  target?: BrowserTarget;
  selector?: string;
  ref?: string;
  role?: string;
  name?: string;
  exact?: boolean;
};

export type BrowserWaitCondition =
  | ({ kind: 'element'; state?: 'attached' | 'visible' | 'hidden' | 'enabled' } & BrowserTargetInput)
  | ({ kind: 'text'; text: string; match?: 'contains' | 'equals' } & BrowserTargetInput)
  | ({ kind: 'value'; value: string; match?: 'contains' | 'equals' } & BrowserTargetInput)
  | { kind: 'url'; url: string; match?: 'contains' | 'equals' }
  | { kind: 'load' }
  | { kind: 'network_idle'; idleMs?: number };

export type BrowserFormAssignment =
  | ({ kind: 'text'; text: string; clear?: boolean } & BrowserTargetInput)
  | ({ kind: 'checked'; checked: boolean } & BrowserTargetInput)
  | ({ kind: 'option'; value?: string; label?: string; index?: number } & BrowserTargetInput)
  | ({ kind: 'files'; paths: string[] } & BrowserTargetInput);

export type AgentAction =
  | { type: 'list_hooks' }
  | {
      type: 'inspect_work_map';
      since?: string;
      agents?: import('./integrations/ahtraces/workMap.js').TraceHarness[];
    }
  | { type: 'create_hook'; prompt: string; event?: HookEvent; level?: string }
  | {
      type: 'set_lifecycle_hook';
      event: HookEvent;
      command: string;
      description: string;
      level?: string;
      filter?: HookFilter;
      matcher?: string;
      timeout?: number;
      async?: boolean;
      enabled?: boolean;
    }
  | { type: 'set_hook_enabled'; event: HookEvent; index: number; enabled: boolean }
  | { type: 'read_file'; path: string; offset?: number; limit?: number }
  | { type: 'write_file'; path: string; contents: string }
  | { type: 'append_file'; path: string; contents?: string; content?: string }
  | { type: 'apply_patch'; path: string; patch?: string; diff?: string }
  | {
      type: 'notebook_edit';
      path: string;
      cell_index?: number;
      cell_id?: string;
      new_source?: string;
      cell_type?: 'code' | 'markdown';
      edit_mode?: 'replace' | 'insert' | 'delete';
    }
  | { type: 'tools_registry' }
  | { type: 'tool_search'; query: string; limit?: number }
  | { type: 'get_goal' }
  | {
      type: 'create_goal';
      objective: string;
      acceptance_criteria?: string[];
      token_budget?: number;
      time_budget_seconds?: number;
      min_tokens_before_wrap_up?: number;
      min_time_seconds_before_wrap_up?: number;
    }
  | {
      type: 'create_goal_from_template';
      template: string;
      acceptance_criteria?: string[];
      flags?: Record<string, string>;
      args?: string;
      token_budget?: number;
      time_budget_seconds?: number;
      min_tokens_before_wrap_up?: number;
      min_time_seconds_before_wrap_up?: number;
    }
  | {
      type: 'update_goal';
      objective?: string;
      completion_evidence?: GoalCompletionEvidence;
      stop_reason?: string;
      resume_when?: string;
      checkpoint?: GoalCheckpointInput;
      status?: string;
      token_budget?: number | null;
      time_budget_seconds?: number | null;
      min_tokens_before_wrap_up?: number | null;
      min_time_seconds_before_wrap_up?: number | null;
    }
  | { type: 'clear_goal' }
  | { type: 'list_goal_templates' }
  | {
      type: 'enqueue_goal';
      objective: string;
      acceptance_criteria?: string[];
      token_budget?: number;
      time_budget_seconds?: number;
      min_tokens_before_wrap_up?: number;
      min_time_seconds_before_wrap_up?: number;
    }
  | { type: 'list_goal_queue' }
  | { type: 'start_queued_goal' }
  | { type: 'dequeue_goal'; rationale: string; authority: string }
  | { type: 'remove_queued_goal'; queueId?: string; queue_id?: string }
  | {
      type: 'find';
      query: string;
      path?: string;
      context?: number;
      limit?: number;
      window?: number;
      mode?: 'auto' | 'exact' | 'context' | 'semantic';
    }
  | { type: 'create_directory'; path: string }
  | { type: 'delete_path'; path: string }
  | { type: 'rename_path'; from: string; to: string }
  | { type: 'copy_path'; from: string; to: string }
  | { type: 'search_replace'; path: string; blocks: string }
  | {
      type: 'run_command';
      command: string;
      args?: string[];
      /** Directory relative to workspace root to execute in */
      directory?: string;
      /** Brief description shown to user */
      description?: string;
      /** Run process in background with PID tracking */
      background?: boolean;
      /** Run command with inherited stdio for interactive prompts (passwords, etc.) */
      interactive?: boolean;
      /** Optional timeout in milliseconds */
      timeout?: number;
    }
  | {
      type: 'shell';
      command: string;
      args?: string[];
      directory?: string;
      description?: string;
      background?: boolean;
      /** Optional timeout in milliseconds */
      timeout?: number;
    }
  | { type: 'add_dependency'; name: string; version: string; dev?: boolean }
  | { type: 'remove_dependency'; name: string; dev?: boolean }
  | { type: 'format_file'; path: string; formatter: string }
  | { type: 'glob'; pattern?: string; patterns?: string[]; path?: string; limit?: number }
  | {
      type: 'find_grep';
      query: string;
      path?: string;
      exclude?: string;
      caseSensitive?: boolean;
      beforeContext?: number;
      afterContext?: number;
      classifyDefinitions?: boolean;
      limit?: number;
    }
  | { type: 'fff_find'; query: string; limit?: number }
  | { type: 'list_tree'; path?: string; depth?: number }
  | { type: 'file_stats'; path: string }
  | { type: 'checksum'; path: string; algorithm?: string }
  | { type: 'git_diff'; path?: string }
  | { type: 'git_checkout'; path: string }
  | { type: 'git_status' }
  | { type: 'git_list_untracked' }
  | { type: 'git_diff_range'; range?: string; staged?: boolean; paths?: string[] }
  | { type: 'git_apply_patch'; patch?: string; diff?: string }
  | { type: 'git_worktree_list' }
  | { type: 'git_worktree_add'; path: string; ref?: string }
  | { type: 'git_worktree_remove'; path: string; force?: boolean }
  // Advanced Worktree Operations
  | { type: 'git_worktree_status_all' }
  | { type: 'git_worktree_cleanup'; dry_run?: boolean; remove_merged?: boolean; remove_stale?: boolean }
  | { type: 'git_worktree_run_parallel'; command: string; timeout?: number; max_concurrent?: number }
  | { type: 'git_worktree_sync'; strategy?: 'rebase' | 'merge'; main_branch?: string; dry_run?: boolean }
  | { type: 'git_worktree_create_for_pr'; pr_number: number | string; remote?: string }
  | { type: 'git_worktree_create_from_template'; branch: string; template: string; base_branch?: string; run_setup?: boolean }
  // Git Stash Operations
  | { type: 'git_stash'; message?: string; include_untracked?: boolean; keep_index?: boolean }
  | { type: 'git_stash_list' }
  | { type: 'git_stash_pop'; stash_ref?: string }
  | { type: 'git_stash_apply'; stash_ref?: string }
  | { type: 'git_stash_drop'; stash_ref?: string }
  // Git Branch Operations
  | { type: 'git_branch'; branch_name?: string; delete?: boolean; force?: boolean }
  | { type: 'git_switch'; branch_name: string; create?: boolean }
  // Git Cherry-pick Operations
  | { type: 'git_cherry_pick'; commits: string[]; no_commit?: boolean; mainline?: number }
  | { type: 'git_cherry_pick_abort' }
  | { type: 'git_cherry_pick_continue' }
  // Git Rebase Operations
  | { type: 'git_rebase'; upstream: string; onto?: string; autosquash?: boolean }
  | { type: 'git_rebase_abort' }
  | { type: 'git_rebase_continue' }
  | { type: 'git_rebase_skip' }
  // Git Merge Operations
  | { type: 'git_merge'; branch: string; no_commit?: boolean; no_ff?: boolean; squash?: boolean; message?: string }
  | { type: 'git_merge_abort' }
  // Git Commit Operations
  | { type: 'git_commit'; message: string; amend?: boolean; allow_empty?: boolean }
  | { type: 'git_add'; paths: string[] }
  | { type: 'git_reset'; mode?: 'soft' | 'mixed' | 'hard'; ref?: string }
  // Auto Commit
  | { type: 'auto_commit'; message?: string; stage_all?: boolean }
  // Git Log Operations
  | { type: 'git_log'; max_count?: number; oneline?: boolean; graph?: boolean; all?: boolean }
  // Git Remote Operations
  | { type: 'git_fetch'; remote?: string; branch?: string }
  | { type: 'git_pull'; remote?: string; branch?: string }
  | { type: 'git_push'; remote?: string; branch?: string; force?: boolean; set_upstream?: boolean }
  | { type: 'custom_command'; name: string; command: string; args?: string[]; description?: string; dangerous?: boolean }
  | { type: 'plan'; notes: string }
  | { type: 'exit_plan_mode'; summary?: string }
  | { type: 'run_tool_script'; script: string; description?: string; timeout_ms?: number }
  | { type: 'multi_file_edit'; file_path: string; edits: Array<{ old_string: string; new_string: string; replace_all?: boolean }> }
  | { type: 'todo_write'; tasks: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm: string }> }
  | {
    type: 'smart_context_cropper';
    need_user_approve?: boolean;
    crop_direction: 'top' | 'bottom';
    crop_amount: number;
    deleted_messages_summary?: string;
  }
  | { type: 'save_memory'; fact: string; level?: 'user' | 'project' }
  | { type: 'recall_memory'; query?: string; level?: 'user' | 'project' }
  | {
    type: 'inspect_memory';
    operation: 'outline' | 'zoom' | 'forget' | 'rebuild';
    level?: 'user' | 'project';
    snapshot_id?: string;
    node_id?: string;
    max_lines?: number;
    max_chars?: number;
  }
  | { type: 'delete_memory'; id: string; level?: 'user' | 'project' }
  | { type: 'create_meta_tool'; name: string; description: string; parameters: Record<string, unknown>; handler: string; scope?: 'user' | 'project' }
  | { type: 'delegate_task'; agent_name: string; task: string; maxIterations?: number; research_only?: boolean; lane_name?: string; lane_description?: string }
  | { type: 'delegate_parallel'; maxIterations?: number; research_only?: boolean; tasks: Array<{ agent_name: string; task: string; maxIterations?: number; research_only?: boolean }> }
  | { type: 'orchestrate_specialists'; objective: string; requested_roles: string[] }
  | { type: 'install_specialist_roster'; plan_id: string; agent_names: string[] }
  | { type: 'compose_team'; objective: string; team_name?: string }
  // Team coordination tools
  | { type: 'create_team'; name: string }
  | { type: 'add_teammate'; name: string; agent_name: string; provider?: ProviderName; model?: string; requested_role?: string; agent_source?: string }
  | { type: 'create_task'; subject: string; description: string; blocked_by?: string[] }
  | { type: 'task_get'; task_id: string }
  | { type: 'task_list'; status?: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled'; owner?: string }
  | { type: 'task_update'; task_id: string; subject?: string; description?: string; blocked_by?: string[]; status?: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' }
  | { type: 'task_stop'; task_id: string }
  | { type: 'task_output'; task_id: string; output: string }
  | { type: 'team_status' }
  | { type: 'send_team_message'; to: string; content: string }
  // Swarm coordination tools
  | {
      type: 'swarm';
      action: import('./core/swarm/types.js').SwarmActionName;
      name?: string;
      brief?: string;
      model?: string;
      n?: number;
      tasks?: string[];
      fork?: string;
      workspace?: import('./core/swarm/types.js').SwarmWorkspaceMode;
      all?: boolean;
      title?: string;
      plan?: import('./core/swarm/types.js').SwarmPlan;
    }
  | { type: 'swarm_post'; message: string }
  | ({ type: 'list_peers' } & import('./session/peers/PeerDirectory.js').PeerListQuery)
  | { type: 'send_peer_message'; to: string; content: string; topic?: string; replyTo?: string }
  | { type: 'peer_messages'; after?: string; from?: string; replyTo?: string; messageId?: string; waitMs?: number }
  /** A lane's message to the user in the main conversation; only lane runs are given this tool. */
  | { type: 'message_main'; message: string }
  | ({ type: 'coordinate_resource' } & import('./session/peers/ResourceCoordinator.js').ResourceOperation)
  | { type: 'skill'; command: 'list' | 'search' | 'info' | 'activate' | 'deactivate'; name?: string }
  | { type: 'sleep'; seconds: number; reason?: string }
  | { type: 'enter_worktree'; name?: string }
  | { type: 'exit_worktree'; keep?: boolean; discard_changes?: boolean }
  // Web Search Operations
  | {
      type: 'capture_test_evidence';
      url: string;
      steps?: import('./testing/visualEvidence.js').VisualEvidenceStep[];
      max_frames?: number;
      timeout_ms?: number;
    }
  | { type: 'web_search'; query: string; max_results?: number; search_type?: 'general' | 'packages' | 'docs' | 'changelog' }
  | { type: 'fetch_url'; url: string; selector?: string; max_length?: number }
  | { type: 'package_info'; package_name: string; registry?: 'npm' | 'pypi' | 'crates' | 'go' | 'rubygems'; version?: string }
  | { type: 'web_repo'; repo: string; operation: 'info' | 'list' | 'fetch'; path?: string; branch?: string }
  // Project Tracker
  | {
      type: 'project_tracker';
      action: 'list_issues' | 'get_issue' | 'list_prs' | 'get_pr' | 'get_user';
      number?: number;
      state?: 'open' | 'closed' | 'merged' | 'all';
      assignee?: string;
      author?: string;
      labels?: string;
      base?: string;
      limit?: number;
      repo?: string;
    }
  // Skills Discovery
  | { type: 'find_agent_skills'; query: string; category?: string; limit?: number }
  | { type: 'install_agent_skill'; name: string; scope?: 'project' | 'user'; activate?: boolean }
  // Community MCP discovery and installation
  | { type: 'find_mcp_servers'; query: string; category?: string; limit?: number }
  | { type: 'install_mcp_server'; server_id: string; required_args?: string[]; overwrite?: boolean }
  // Sub-agent catalog
  | { type: 'find_sub_agents'; query: string; category?: string; limit?: number }
  | { type: 'install_sub_agent'; name: string; overwrite?: boolean }
  // User interaction
  | { type: 'ask_followup_question'; question: string; suggested_answers?: string[] }
  // Schedule management
  | { type: 'cron_create'; prompt: string; interval: string; max_runs?: number; expires_in?: string }
  | { type: 'cron_delete'; schedule_id: string }
  | { type: 'list_schedules' }
  | { type: 'cancel_schedule'; schedule_id: string }
  // Browser tools (available when Chrome extension is connected via /browser)
  | { type: 'browser_screenshot'; format?: 'png' | 'jpeg'; quality?: number; save?: boolean; filename?: string }
  | { type: 'browser_take_full_page_screenshot'; format?: 'png' | 'jpeg'; quality?: number; save?: boolean; filename?: string }
  | ({ type: 'browser_click' } & BrowserTargetInput)
  | ({ type: 'browser_type'; text: string; clear?: boolean } & BrowserTargetInput)
  | { type: 'browser_navigate'; url: string }
  | { type: 'browser_scroll'; direction?: 'up' | 'down' | 'left' | 'right'; amount?: number; selector?: string }
  | { type: 'browser_find_element'; selector?: string; text?: string; role?: string }
  | { type: 'browser_press_key'; key: string; modifiers?: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } }
  | { type: 'browser_get_page_context'; max_chars?: number }
  | { type: 'browser_get_element'; selector: string }
  | { type: 'browser_wait_for_element'; selector: string; timeout?: number }
  | { type: 'browser_read_console'; level?: 'error' | 'warn' | 'log' | 'info' | 'debug'; limit?: number }
  | { type: 'browser_read_network'; urlPattern?: string; method?: string; status?: string; limit?: number }
  | { type: 'browser_get_tabs' }
  | { type: 'browser_get_tab_groups' }
  | { type: 'browser_execute_js'; code: string }
  | { type: 'browser_snapshot'; maxElements?: number }
  | { type: 'browser_wait_for'; condition: BrowserWaitCondition; timeout?: number }
  | { type: 'browser_get_runtime_state' }
  | { type: 'browser_handle_dialog'; action: 'inspect' | 'accept' | 'dismiss'; promptText?: string }
  | { type: 'browser_wait_for_download'; downloadId?: number; filenamePattern?: string; timeout?: number }
  | ({ type: 'browser_inspect_form' } & BrowserTargetInput)
  | ({ type: 'browser_fill_form'; assignments: BrowserFormAssignment[] } & BrowserTargetInput)
  | ({ type: 'browser_validate_form' } & BrowserTargetInput)
  | ({ type: 'browser_submit_form'; submitter?: BrowserTarget; wait?: BrowserWaitCondition; timeout?: number } & BrowserTargetInput)
  | ({ type: 'browser_reset_form' } & BrowserTargetInput)
  | { type: 'browser_go_back' }
  | { type: 'browser_go_forward' }
  | { type: 'browser_reload' }
  | { type: 'browser_open_tab'; url: string; active?: boolean; windowId?: number }
  | { type: 'browser_close_tab'; tabId?: number }
  | { type: 'browser_switch_tab'; tabId?: number; urlPattern?: string; titlePattern?: string; active?: boolean }
  | { type: 'browser_group_tabs'; tabIds?: number[]; title?: string; color?: string; collapsed?: boolean }
  | ({ type: 'browser_hover' } & BrowserTargetInput)
  | ({ type: 'browser_drag'; source: BrowserTarget; destination: BrowserTarget })
  | ({ type: 'browser_select_option'; value?: string; label?: string; index?: number } & BrowserTargetInput)
  | ({ type: 'browser_upload_file'; paths: string[] } & BrowserTargetInput)
  | { type: 'browser_read_page_interactive'; max_chars?: number }
  | { type: 'browser_read_page_all'; max_chars?: number }
  | { type: 'browser_get_selected_text' }
  | { type: 'browser_extract_links' }
  | { type: 'request_directory_access'; path: string; reason?: string }
  | { type: 'code_review'; path?: string; scope?: 'full' | 'diff' | 'file'; instructions?: string }
  | {
      type: 'init_experiment';
      name: string;
      metricName: string;
      metricUnit: string;
      direction: 'lower' | 'higher';
      measureScript: string;
      maxIterations?: number;
      timeoutMs?: number;
      filesInScope?: string[];
      checksScript?: string;
      secondaryObjectives?: Array<{
        name: string;
        unit: string;
        direction: 'lower' | 'higher';
      }>;
      constraints?: Array<{
        metricName: string;
        operator: '<' | '<=' | '>' | '>=';
        threshold: number;
      }>;
      sampling?: {
        minSamples?: number;
        maxSamples?: number;
        confidenceThreshold?: number;
      };
      retention?: {
        maxArtifactBytes?: number;
        maxArtifactAgeDays?: number;
      };
      environmentAllowlist?: string[];
      subagents?: {
        ideaGeneration?: boolean;
        measurementAnalysis?: boolean;
        finalization?: boolean;
      };
    }
  | { type: 'run_experiment'; description: string }
  | {
      type: 'log_experiment';
      attemptId?: string;
      metric?: number;
      status?: 'kept' | 'discarded' | 'checks_failed' | 'crashed';
      description: string;
      commit?: string;
      output?: string;
      hypothesis?: string;
      learned?: string;
      nextFocus?: string;
    }
  | { type: 'replay_experiment'; attemptId: string; evaluator?: 'original' | 'current' }
  | {
      type: 'analyze_experiments';
      operation: 'history' | 'rescore' | 'compare' | 'pareto' | 'pin' | 'unpin' | 'prune';
      attemptId?: string;
      otherAttemptId?: string;
      all?: boolean;
      dryRun?: boolean;
      yes?: boolean;
    };

export type ExplorationEvent = { kind: 'read' | 'list' | 'search'; target: string };

export interface ToolCallRequest {
  /** Unique ID for this tool call (required for native function calling) */
  id?: string;
  tool: AgentAction['type'];
  args?: Record<string, Primitive | Record<string, Primitive> | Primitive[]>;
}

export interface AssistantReactPayload {
  /** Public text delivered alongside tool calls. */
  commentary?: string;
  malformedToolCall?: boolean;
  automode?: 'complete';
  thought?: string;
  reflection?: string;
  toolCalls?: ToolCallRequest[];
  finalResponse?: string;
  response?: string;
}

export type ToolFailureKind =
  | 'authorization'
  | 'validation'
  | 'command'
  | 'aborted'
  | 'operational';

/**
 * How a turn ended. A turn the user stopped is not a failure, and neither is one whose answer
 * was delivered but whose checkpoint review is unresolved: UIs, protocol hosts and lifecycle
 * hooks report both separately so nobody chases an error that never happened.
 */
export type TurnOutcome = 'completed' | 'failed' | 'interrupted' | 'needs_review';

export type ToolImageMimeType = ImageMimeType;

export interface ToolImageInput {
  data: string;
  mimeType: ToolImageMimeType;
  label?: string;
}

export interface ToolImageRegistrationResult {
  refs: string[];
  error?: string;
}

export type ToolActionOutcome = {
  /** Bounded model observation, separate from terminal and diagnostic output. */
  modelOutput?: string;
} & (
  | {
      success: true;
      output?: string;
      status?: 'completed' | 'partial';
      reason?: 'iteration_limit';
      /** Local artifact paths for runtime-only multimodal handoff; never image bytes or URLs. */
      imagePaths?: string[];
      /** Opaque runtime-only image handles; never image bytes or URLs. */
      imageRefs?: string[];
    }
  | {
      success: false;
      kind: ToolFailureKind;
      error: string;
      output?: string;
      exitCode?: number | null;
      imagePaths?: string[];
      imageRefs?: string[];
    });

export type ToolExecutionResult = {
  tool: AgentAction['type'];
} & ToolActionOutcome;

export interface ToolExecutionContext {
  executeNestedToolCalls?: (
    calls: ToolCallRequest[],
    execute: () => Promise<ToolExecutionResult[]>,
  ) => Promise<ToolExecutionResult[]>;
  handleSmartContextCrop?: (call: ToolCallRequest) => Promise<string>;
  deferGoalCompletion?: (
    prepared: import('./goals/types.js').GoalMutationResult,
    commit: () => Promise<import('./goals/types.js').GoalMutationResult>,
  ) => import('./goals/types.js').GoalMutationResult;
  peerMessaging?: import('./session/peers/PeerMessaging.js').PeerClient;
  resourceCoordinator?: import('./session/peers/ResourceCoordinator.js').ResourceCoordinatorClient;
  peerAutomatic?: boolean;
  toolCallId?: string;
  tool?: AgentAction['type'];
  /** Whether approval was already handled by the caller */
  approvalHandled?: boolean;
  /** Active instruction cancellation signal for foreground work. */
  signal?: AbortSignal;
  /** Set on a call made by a `run_tool_script` script: the id of that script's own tool call. */
  parentToolCallId?: string;
  /**
   * False when the result goes to a script, not into the model's context. Such
   * a read must not count as the model having seen the file.
   */
  modelVisible?: boolean;
  /** Privately retain tool-returned images without placing image bytes in tool output or history. */
  registerToolImages?: (
    images: readonly ToolImageInput[],
    signal?: AbortSignal,
  ) => Promise<ToolImageRegistrationResult>;
}

export interface ToolOutputChunk {
  tool: AgentAction['type'];
  toolCallId?: string;
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface AgentRuntime {
  goalContinuity?: import('./goals/GoalContinuity.js').GoalRuntimeContinuity;
  skillTaskId?: string;
  skillPolicyEpoch?: () => number;
  sessionGitSnapshot?: AutoCommitSnapshot | null;
  sessionGitSnapshotError?: string;
  sessionGitSnapshotFinalized?: boolean;
  /** Exact paths approved for the nested automatic-commit instruction. */
  autoCommitPaths?: readonly string[];
  config: LoadedConfig;
  workspaceRoot: string;
  /** Original repository when --zit runs the agent in an isolated workspace. */
  repositorySourceRoot?: string;
  /** Additional directories with same access as workspaceRoot */
  additionalDirs?: string[];
  options: CLIOptions;
  spinner?: Ora;
  /** Ink-based renderer for flicker-free UI (experimental) */
  inkRenderer?: InkRendererInterface;
  /** True when running in RPC mode (stdout must be JSON-RPC only) */
  isRpcMode?: boolean;
  /** True for an ACP session (with isRpcMode): the client can show and steer background lanes. */
  isAcpMode?: boolean;
  /** True when running one-shot command mode via --prompt/positional prompt */
  isCommandMode?: boolean;
  /** True when final command output is emitted by a transport writer. */
  commandOutputCaptured?: boolean;
  /** Claims files in the --zit workspace before tools write them. */
  zitClaims?: ZitClaimGuard;
}

export interface AgentStatusSnapshot {
  model: string;
  workspace: string;
  contextPercent: number;
  tokensUsed: number;
  tokensUsageStatus?: TokenUsageStatus;
  sessionTokensUsed?: number;
}

export interface AgentOutputEvent {
  /**
   * `message_delta` and `thought_delta` carry one streamed fragment of the
   * model's reply in `content` / `thought` while the completion is still in
   * flight; the whole reply still follows as `message` / `thinking`.
   */
  type: 'message' | 'message_delta' | 'thinking' | 'thought_delta' | 'tool_start' | 'tool_end' | 'error' | 'schedule_triggered' | 'file_modified' | 'team_update' | 'peer_update' | 'resource_update' | 'program_status' | 'skill_attachment';
  receipt?: import('./skills/SkillRuntime.js').SkillAttachmentReceipt;
  programStatus?: import('./core/agent/AgentProgramStatus.js').ProgramStatusReport;
  peerEvent?: import('./session/peers/PeerProtocol.js').PeerEvent;
  resourceEvent?: import('./session/peers/PeerProtocol.js').PeerEvent;
  content?: string;
  /**
   * True on a `message` / `thinking` event whose text already reached listeners
   * in full through delta events, so incremental consumers must not repeat it.
   */
  streamed?: boolean;
  thought?: string;
  toolName?: string;
  toolId?: string;
  /** On tool events for a call made by a script: the id of the `run_tool_script` call. */
  parentToolId?: string;
  toolArgs?: Record<string, unknown>;
  toolOutput?: string;
  toolSuccess?: boolean;
  /** The tool was stopped by the user or host; `toolSuccess` is false but nothing failed. */
  toolInterrupted?: boolean;
  toolError?: string;
  scheduleId?: string;
  /** File path for file_modified events */
  filePath?: string;
  /** Change type for file_modified events */
  changeType?: 'create' | 'modify' | 'delete';
  /** Complete live team state for TUI, RPC, and ACP consumers. */
  teamActivity?: TeamActivitySnapshot;
}

// ============ Community Skills Marketplace Types ============

/** Skill category in the community registry */
export interface SkillCategory {
  id: string;
  name: string;
  count: number;
  icon?: string;
}

/** Community skill from GitHub registry with multi-file support */
export interface GitHubCommunitySkill {
  id: string;
  name: string;
  description: string;
  /** Category ID (e.g., "languages", "frameworks", "workflows") */
  category: string;
  /** Tags for search/filtering */
  tags?: string[];
  /** Programming languages this skill is relevant to */
  languages?: string[];
  /** Frameworks this skill is relevant to */
  frameworks?: string[];
  /** Whether this skill is featured/highlighted */
  isFeatured?: boolean;
  /** Whether this skill has been curated/reviewed */
  isCurated?: boolean;
  /** Average user rating (0-5) */
  rating?: number;
  /** Number of times this skill has been installed */
  downloadCount?: number;
  /** Directory name in the GitHub repo */
  directory: string;
  /** List of files in the skill directory (relative paths) */
  files: string[];
  /** Skill version */
  version?: string;
  /** License (e.g., "MIT", "Apache-2.0") */
  license?: string;
  /** Author or maintainer */
  author?: string;
  /** Source repository in owner/repo format when imported from a broader catalog */
  source?: string;
  /** Source URL for external catalog entries */
  sourceUrl?: string;
  /** Human-readable catalog URL for the skill */
  url?: string;
  /** Full SKILL.md content when provided by a catalog detail endpoint */
  content?: string;
  /** Allowed tools for this skill */
  allowedTools?: string;
  /** Security score for the skill (0-100, higher is safer) */
  securityScore?: number;
}

/** Registry index fetched from GitHub */
export interface CommunitySkillsRegistry {
  version: string;
  updatedAt: string;
  skills: GitHubCommunitySkill[];
  categories: SkillCategory[];
}

/** Cached registry with timestamp */
export interface CachedRegistry {
  registry: CommunitySkillsRegistry;
  fetchedAt: number;
  etag?: string;
}

/** Cache configuration */
export interface SkillsCacheConfig {
  /** TTL in milliseconds (default: 24 hours) */
  ttlMs?: number;
  /** Cache directory path */
  cacheDir?: string;
  /** Maximum number of skill bodies to cache */
  maxSkillsCache?: number;
}

/** Skill install scope */
export type SkillInstallScope = 'user' | 'project';

/**
 * LLM-powered /learn analysis types
 */

/** A ranked skill recommendation from the registry catalog */
export interface LearnRecommendation {
  slug: string;
  score: number;
  reason: string;
}

/** An existing skill flagged as redundant, outdated, or conflicting */
export interface LearnAuditEntry {
  skill: string;
  status: 'redundant' | 'outdated' | 'conflicting';
  reason: string;
}

/** Full Phase 1 LLM response: analyze + rank + audit */
export interface LearnAnalysisResponse {
  projectSummary: string;
  audit: LearnAuditEntry[];
  recommendations: LearnRecommendation[];
  gapAnalysis: string | null;
}

/** Phase 2 LLM response: custom skill generation */
export interface LearnGeneratedSkill {
  name: string;
  description: string;
  allowedTools: string[];
  body: string;
}
