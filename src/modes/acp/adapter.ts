import { executeWorkflowGoal, withWorkflowGoalConfig } from './workflowGoal.js';
import { parseWorkflowExecution } from './workflowExecution.js';
import { parseWorkflowSkillHooks } from './workflowHooks.js';
import { isPeerCommunicationAvailable } from '../../session/peers/PeerSettings.js';
import { getAutohandAIModel, resolveModelEffort } from "../../providers/modelCatalog.js";
import { AUTOHAND_AI_DEFAULT_BASE_URL, getAutohandAIAvailableModelOptions, resolveAutohandAICloudBaseUrl, usesAutohandAICloud } from "../../providers/AutohandAIProvider.js";
/**
 * ACP Adapter
 * Core adapter implementing the ACP Agent interface in-process.
 * Replaces the external subprocess-based adapter for direct Zed integration.
 */

import type {
  Agent,
  AgentSideConnection,
  AuthenticateRequest,
  AuthenticateResponse,
  CancelNotification,
  InitializeRequest,
  InitializeResponse,
  LoadSessionRequest,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  SetSessionModeRequest,
  SetSessionModeResponse,
  ListSessionsRequest,
  ListSessionsResponse,
  ResumeSessionRequest,
  ResumeSessionResponse,
  ForkSessionRequest,
  ForkSessionResponse,
  McpServer,
  SessionConfigOption,
  SessionModeState,
  SetSessionConfigOptionRequest,
  SetSessionConfigOptionResponse,
  PlanEntry,
  ToolCallStatus,
  CreateElicitationResponse,
} from '@agentclientprotocol/sdk';
import { methods, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';

import type { SwarmManager } from '../../core/swarm/SwarmManager.js';
import type { SwarmActionInput } from '../../core/swarm/types.js';
import type { DreamEngine } from '../../core/dream/DreamEngine.js';
import type { DreamSnapshot } from '../../core/dream/types.js';
import { AutohandAgent } from '../../core/agent.js';
import { parseTodoWritePlanEntries } from '../../core/agent/TurnTodos.js';
import { isLikelyFilePathSlashInput } from '../../core/slashInputDetection.js';
import { ConversationManager } from '../../core/conversationManager.js';
import type { ImageMimeType } from '../../core/ImageManager.js';
import { FileActionManager } from '../../actions/filesystem.js';
import { normalizeAgentRunTerminalStatus, type AgentRunTerminalStatus } from '../../core/agents/AgentRunStore.js';
import { ProviderFactory } from '../../providers/ProviderFactory.js';
import { DEFAULT_CONTROL_PLANE_API_URL, loadConfig } from '../../config.js';
import { prepareBareModeConfig } from '../../runtime/bareMode.js';
import { resolveRunToolScope } from '../../permissions/runToolScope.js';
import type { AgentOutputEvent, AgentRuntime, CLIOptions, LoadedConfig, LLMToolCall, TurnOutcome } from '../../types.js';
import type { McpServerConfig } from '../../mcp/types.js';
import { cleanupSessionWorktree, isSessionWorktreeEnabled, prepareSessionWorktree, type SessionWorktreeInfo } from '../../utils/sessionWorktree.js';
import { ApiError, classifyApiError, type ApiErrorCode } from '../../providers/errors.js';
import type { SessionMessage } from '../../session/types.js';
import { isGoalFeatureEnabled } from '../../goals/feature.js';
import { configureSearchFromAccount } from '../../actions/web.js';
import { resolveReviewCommand } from '../../commands/review.js';
import {
  executeReviewWithLifecycle,
  type ReviewLifecycleContext,
  type ReviewLifecycleEvent,
} from '../../review/reviewLifecycle.js';
import type { ReviewRequest } from '../../review/reviewRequest.js';
import { REVIEW_KINDS } from '../../review/reviewRequest.js';
import { buildCommandUseData } from '../../telemetry/commandUsage.js';
import { defineStateMachine, StateMachine } from '../../utils/stateMachine.js';

import {
  ACP_HOOK_NOTIFICATIONS,
  DEFAULT_ACP_COMMANDS,
  DEFAULT_ACP_MODES,
  type AcpCommand,
  type AcpSessionState,
  buildConfigOptions,
  buildReasoningOption,
  parseAvailableModels,
  resolveDefaultMode,
  resolveDefaultModel,
  resolveToolKind,
  resolveToolDisplayName,
} from './types.js';
import { createPermissionBridge } from './permissions.js';
import { resolveWorkspaceTrust } from '../../startup/workspaceTrustPrompt.js';
import { resolveBackgroundUpdateNotice } from '../../startup/startupUpdate.js';
import { runtimeVersion } from '../../utils/runtimeVersion.js';

import packageJson from '../../../package.json' with { type: 'json' };

const REVIEW_ACP_NOTIFICATIONS = {
  'review:start': ACP_HOOK_NOTIFICATIONS.HOOK_REVIEW_START,
  'review:end': ACP_HOOK_NOTIFICATIONS.HOOK_REVIEW_END,
  'review:paused': ACP_HOOK_NOTIFICATIONS.HOOK_REVIEW_PAUSED,
  'review:failed': ACP_HOOK_NOTIFICATIONS.HOOK_REVIEW_FAILED,
  'review:completed': ACP_HOOK_NOTIFICATIONS.HOOK_REVIEW_COMPLETED,
} as const satisfies Record<ReviewLifecycleEvent, string>;

interface AssistantReplayParts {
  thought?: string;
  text?: string;
}

interface LegacySessionModelState {
  availableModels: Array<{
    modelId: string;
    name: string;
  }>;
  currentModelId: string;
}

interface LegacySetSessionModelRequest {
  sessionId: string;
  modelId: string;
}

type LegacySetSessionModelResponse = { configOptions?: SessionConfigOption[] };
type ResponseWithLegacyModels<T> = T & { models: LegacySessionModelState };

const AUTOHAND_ACP_AUTH_METHODS: NonNullable<InitializeResponse['authMethods']> = [
  {
    id: 'autohand-setup',
    name: 'Set up Autohand Code',
    description: 'Configure authentication and a model in an interactive terminal.',
    type: 'terminal',
    args: ['--setup'],
  },
];

/** ACP has no field for nesting, so a script's tool calls name their parent in vendor metadata. */
function parentToolCallMeta(parentToolId: string | undefined): { _meta?: { autohand: { parentToolCallId: string } } } {
  return parentToolId === undefined ? {} : { _meta: { autohand: { parentToolCallId: parentToolId } } };
}

function isSupportedImageMimeType(mimeType: string): mimeType is ImageMimeType {
  return (
    mimeType === 'image/png'
    || mimeType === 'image/jpeg'
    || mimeType === 'image/gif'
    || mimeType === 'image/webp'
  );
}

function stringField(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function decodeJsonStringLiteral(value: string): string {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value;
  }
}

function extractJsonStringField(raw: string, field: string): string | undefined {
  const match = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 's'));
  return match?.[1] ? decodeJsonStringLiteral(match[1]).trim() || undefined : undefined;
}

function parseAssistantReplayParts(content: string): AssistantReplayParts {
  const trimmed = content.trim();
  if (!trimmed) {
    return {};
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { text: trimmed };
    }

    const record = parsed as Record<string, unknown>;
    const thought = stringField(record, 'thought');
    const text =
      stringField(record, 'finalResponse') ??
      stringField(record, 'response') ??
      stringField(record, 'content') ??
      stringField(record, 'message');

    if (thought || text) {
      return { thought, text };
    }
  } catch {
    const thought = extractJsonStringField(trimmed, 'thought');
    const text =
      extractJsonStringField(trimmed, 'finalResponse') ??
      extractJsonStringField(trimmed, 'response');

    if (thought || text) {
      return { thought, text };
    }

    if (trimmed.startsWith('{') || trimmed.includes('"thought"')) {
      return {};
    }
  }

  return { text: trimmed };
}

/**
 * Prompt lifecycle of one ACP session. Overlapping prompts are admitted and run
 * in order (the agent queues them); `drain` covers a live turn ending while only
 * cancelled turns remain.
 */
export const ACP_SESSION_LIFECYCLE = defineStateMachine({
  name: 'AcpSession',
  initial: 'idle',
  transitions: {
    idle: { prompt: 'prompting', cancel: 'idle', close: 'closed' },
    prompting: { prompt: 'prompting', cancel: 'cancelling', drain: 'cancelling', settle: 'idle', close: 'closed' },
    cancelling: { prompt: 'prompting', cancel: 'cancelling', settle: 'idle', close: 'closed' },
    closed: {},
  },
});

export type AcpSessionLifecycleState = keyof typeof ACP_SESSION_LIFECYCLE.transitions;

export interface AcpPromptTurn {
  readonly signal: AbortSignal;
}

/**
 * Gives every prompt its own cancellation scope so a later prompt can neither
 * swallow an earlier cancel nor take the earlier prompt out of reach of the next one.
 */
export class AcpSessionLifecycle {
  private readonly machine = new StateMachine(ACP_SESSION_LIFECYCLE);
  private readonly turns: AbortController[] = [];
  private outOfTurn = new AbortController();

  constructor(private readonly session: AbortController = new AbortController()) {}

  get state(): AcpSessionLifecycleState {
    return this.machine.state;
  }

  /** Scope for work the running turn starts, or the session's when no turn runs. */
  get activeSignal(): AbortSignal {
    return (this.turns[0] ?? this.outOfTurn).signal;
  }

  beginTurn(): AcpPromptTurn {
    this.machine.send('prompt');
    const turn = new AbortController();
    this.turns.push(turn);
    return turn;
  }

  endTurn(turn: AcpPromptTurn): void {
    const index = this.turns.findIndex(controller => controller.signal === turn.signal);
    if (index < 0) return;
    this.turns.splice(index, 1);
    if (this.machine.is('closed')) return;
    if (this.turns.length === 0) this.machine.send('settle');
    else if (this.turns.every(controller => controller.signal.aborted)) this.machine.trySend('drain');
  }

  /** Cancels what is in flight now; later prompts and questions start clean. */
  cancel(): void {
    if (!this.machine.trySend('cancel')) return;
    for (const turn of this.turns) turn.abort();
    this.outOfTurn.abort();
    this.outOfTurn = new AbortController();
  }

  close(): void {
    if (!this.machine.trySend('close')) return;
    this.session.abort();
    this.outOfTurn.abort();
    for (const turn of this.turns) turn.abort();
  }
}

interface AcpSessionEntry {
  readonly state: AcpSessionState;
  readonly agent: AutohandAgent;
  readonly config: LoadedConfig;
  readonly permissionBridge: ReturnType<typeof createPermissionBridge>;
  readonly configOptions: SessionConfigOption[];
  readonly lifecycle: AcpSessionLifecycle;
  stopForwardingHooks?: () => void;
  stopForwardingLanes?: () => void;
  stopForwardingSwarm?: () => void;
  stopForwardingDream?: () => void;
}

type SwarmDreamCapableAgent = AutohandAgent & {
  getSwarmManager?: () => SwarmManager | undefined;
  getDreamEngine?: () => (DreamEngine & {
    subscribe?: (listener: (snapshot: DreamSnapshot) => void) => () => void;
  }) | undefined;
};

function getAgentSwarmManager(agent: AutohandAgent): SwarmManager | undefined {
  return (agent as SwarmDreamCapableAgent).getSwarmManager?.();
}

function getAgentDreamEngine(agent: AutohandAgent): (DreamEngine & {
  subscribe?: (listener: (snapshot: DreamSnapshot) => void) => () => void;
}) | undefined {
  return (agent as SwarmDreamCapableAgent).getDreamEngine?.();
}

/** Namespaced ACP extension methods for background lanes (`cli_lanes`). */
export const ACP_LANE_METHODS = {
  LIST: '_autohand/lanes/list',
  GET: '_autohand/lanes/get',
  MESSAGE: '_autohand/lanes/message',
  CANCEL: '_autohand/lanes/cancel',
} as const;

/** Sent for every new entry in a lane's transcript, the lane's state included. */
export const ACP_LANE_UPDATE_NOTIFICATION = '_autohand/lanes/update';

/** Namespaced ACP extension methods for `/swarm`. */
export const ACP_SWARM_METHODS = {
  STATUS: '_autohand/swarm/status',
  START: '_autohand/swarm/start',
  ACTION: '_autohand/swarm/action',
  POST: '_autohand/swarm/post',
  DIFF: '_autohand/swarm/diff',
  MERGE: '_autohand/swarm/merge',
  SHUTDOWN: '_autohand/swarm/shutdown',
} as const;

/** Sent whenever the swarm state snapshot changes. */
export const ACP_SWARM_UPDATE_NOTIFICATION = '_autohand/swarm/update';

/** Namespaced ACP extension methods for `/dream`. */
export const ACP_DREAM_METHODS = {
  STATUS: '_autohand/dream/status',
  NOW: '_autohand/dream/now',
  REVIEW: '_autohand/dream/review',
  KEEP: '_autohand/dream/keep',
  DISMISS: '_autohand/dream/dismiss',
  PRUNE: '_autohand/dream/prune',
  CONFIG: '_autohand/dream/config',
} as const;

/** Sent whenever the dream engine state snapshot changes. */
export const ACP_DREAM_UPDATE_NOTIFICATION = '_autohand/dream/update';

/** Desktop supplies its selected account to this ACP process independently of the CLI login. */
function applyAcpAccountCredential(config: LoadedConfig): LoadedConfig {
  const token = process.env.AUTOHAND_API_KEY?.trim();
  if (!token || !usesAutohandAICloud(config, config.provider) ||
      config.autohandai?.authMode !== 'account' ||
      resolveAutohandAICloudBaseUrl(config.autohandai.baseUrl).replace(/\/$/, '') !== AUTOHAND_AI_DEFAULT_BASE_URL ||
      (config.api?.baseUrl ?? DEFAULT_CONTROL_PLANE_API_URL).replace(/\/$/, '') !== DEFAULT_CONTROL_PLANE_API_URL) {
    return config;
  }

  // Incidental saves restore the CLI login from disk. Strip the process token
  // even on a first save, when there is no config file to restore it from.
  const entries = [...(config.runOverlay?.entries ?? [])];
  const accountPinnedForRun = entries.some(({ path }) => path[0] === 'api' && (path.length === 1 || path[1] === 'accountId'));
  entries.push(
    { path: ['auth', 'token'], applied: token, hadBase: false },
    { path: ['autohandai', 'accountToken'], applied: token,
      hadBase: config.autohandai.accountToken !== undefined, base: config.autohandai.accountToken },
  );
  let api = config.api;
  if (api?.accountId && !accountPinnedForRun) {
    entries.push({ path: ['api', 'accountId'], applied: undefined, hadBase: true, base: api.accountId });
    api = { ...api, accountId: undefined };
  }
  return {
    ...config,
    auth: config.auth?.token === token ? config.auth : { token },
    autohandai: { ...config.autohandai, accountToken: token },
    api,
    runOverlay: { ...config.runOverlay, entries },
  };
}

/**
 * AutohandAcpAdapter implements the ACP Agent interface.
 * All agent interaction happens in-process (no subprocess spawning).
 */
export class AutohandAcpAdapter implements Agent {
  private sessions = new Map<string, AcpSessionEntry>();
  private sessionWorktrees = new Map<string, SessionWorktreeInfo>();
  private config: LoadedConfig | null = null;
  private clientCapabilities?: InitializeRequest['clientCapabilities'];
  private updateCheckStarted = false;
  private toolStartTimes = new Map<string, number>();
  private static readonly LIST_SESSIONS_PAGE_SIZE = 50;

  constructor(
    private connection: AgentSideConnection,
    private cliOptions: CLIOptions = {}
  ) {}

  private async ensureConfig(): Promise<LoadedConfig> {
    if (!this.config) {
      const loaded = await prepareBareModeConfig(
        (this.cliOptions as CLIOptions & { _authConfig?: LoadedConfig })._authConfig
          ?? await loadConfig(this.cliOptions.config, process.cwd()),
        this.cliOptions
      );
      this.config = applyAcpAccountCredential(loaded);
      await configureSearchFromAccount(this.config, this.cliOptions.searchEngine);
      // ACP clients cannot answer a trust prompt; the warning goes to stderr, never the protocol stream.
      if (!this.cliOptions.bare) {
        await resolveWorkspaceTrust(this.config, { interactive: false });
      }
    }
    return this.config;
  }

  private buildSessionModes(modeId: string): SessionModeState {
    return {
      availableModes: DEFAULT_ACP_MODES.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
      })),
      currentModeId: modeId,
    } as SessionModeState;
  }

  private async availableModelIds(config: LoadedConfig): Promise<string[]> {
    if (config.provider === 'autohandai' && config.autohandai?.plan !== 'local') {
      const models = await getAutohandAIAvailableModelOptions({
        ...config.autohandai, accountToken: config.auth?.token ?? config.autohandai?.accountToken,
      });
      return parseAvailableModels(config, models.map(model => model.id));
    }
    return parseAvailableModels(config);
  }

  private async buildSessionModels(config: LoadedConfig, modelId: string): Promise<LegacySessionModelState> {
    return {
      availableModels: (await this.availableModelIds(config)).map((m) => ({
        modelId: m,
        name: m.split('/').pop() ?? m,
      })),
      currentModelId: modelId,
    };
  }

  private getSessionCommands(config: LoadedConfig): AcpCommand[] {
    if (isGoalFeatureEnabled(config)) return DEFAULT_ACP_COMMANDS;
    return DEFAULT_ACP_COMMANDS.filter((cmd) => cmd.name !== 'goal');
  }

  private async publishSessionCommands(sessionId: string, config: LoadedConfig): Promise<void> {
    await this.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: this.getSessionCommands(config).map((command) => ({
          name: command.name,
          description: command.description,
        })),
      },
    });
  }

  private cloneConfigOptions(options: SessionConfigOption[]): SessionConfigOption[] {
    return structuredClone(options);
  }

  private getSessionConfigOptions(sessionId: string): SessionConfigOption[] {
    const options = this.sessions.get(sessionId)?.configOptions ?? [];
    return this.cloneConfigOptions(options);
  }

  private updateModelConfigOption(sessionId: string, modelId: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    const options = entry.configOptions;
    const option = options.find(option => option.id === 'model');
    if (option?.type === 'select') option.currentValue = modelId;
    if (usesAutohandAICloud(entry.config, entry.config.provider)) {
      const reasoning = buildReasoningOption(getAutohandAIModel(modelId), entry.config.autohandai?.reasoningEffort);
      const index = options.findIndex(option => option.id === 'reasoning_effort');
      if (index >= 0) options.splice(index, 1);
      if (reasoning) options.splice(1, 0, reasoning);
    }
  }

  private async applySessionModel(sessionId: string, modelId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      throw RequestError.invalidParams({ message: 'Session not found' });
    }
    const { state: session, agent } = entry;

    const config = await this.ensureConfig();
    await this.validateModel(config, modelId);

    const persistedSession = agent.getSessionManager().getCurrentSession();
    if (!persistedSession) {
      throw RequestError.invalidParams({ message: 'Session persistence is unavailable' });
    }

    const previousModel = persistedSession.metadata.model;
    const previousLastActiveAt = persistedSession.metadata.lastActiveAt;
    persistedSession.metadata.model = modelId;
    persistedSession.metadata.lastActiveAt = new Date().toISOString();
    try {
      await persistedSession.save();
    } catch (error) {
      persistedSession.metadata.model = previousModel;
      persistedSession.metadata.lastActiveAt = previousLastActiveAt;
      throw error;
    }

    session.modelId = modelId;
    agent.applyAcpModel(modelId);
    this.updateModelConfigOption(sessionId, modelId);
    process.stderr.write(`[ACP] Session ${sessionId} model set to: ${modelId}\n`);
  }

  private validateMode(modeId: string): void {
    if (!DEFAULT_ACP_MODES.some((mode) => mode.id === modeId)) {
      throw RequestError.invalidParams({ message: `Unsupported mode: ${modeId}` });
    }
  }

  private async validateModel(config: LoadedConfig, modelId: string): Promise<void> {
    const models = await this.availableModelIds(config);
    if (!models.includes(modelId)) {
      throw RequestError.invalidParams({ message: `Unsupported model: ${modelId}` });
    }
  }

  private convertAcpMcpServers(mcpServers: McpServer[] | undefined): McpServerConfig[] {
    if (!mcpServers || mcpServers.length === 0) {
      return [];
    }

    return mcpServers.map((server): McpServerConfig => {
      if ('command' in server) {
        return {
          name: server.name,
          transport: 'stdio',
          command: server.command,
          args: [...server.args],
          env: Object.fromEntries(server.env.map((variable: { name: string; value: string }) => [variable.name, variable.value])),
          autoConnect: true,
        };
      }

      if (server.type === 'acp') {
        throw RequestError.invalidParams({
          message: `ACP-channel MCP server "${server.name}" is not supported by this adapter`,
        });
      }

      return {
        name: server.name,
        transport: server.type,
        url: server.url,
        headers: Object.fromEntries(server.headers.map((header: { name: string; value: string }) => [header.name, header.value])),
        autoConnect: true,
      };
    });
  }

  private async connectSessionMcpServers(agent: AutohandAgent, mcpServers: McpServer[] | undefined): Promise<void> {
    const converted = this.convertAcpMcpServers(mcpServers);
    if (converted.length === 0) {
      return;
    }
    await agent.connectAcpMcpServers(converted);
  }

  private resolveWorkspaceRoot(cwd: string): string {
    let workspaceRoot = cwd;

    if (isSessionWorktreeEnabled(this.cliOptions.worktree)) {
      const sessionWorktree = prepareSessionWorktree({
        cwd,
        worktree: this.cliOptions.worktree,
        mode: 'acp',
      });
      workspaceRoot = sessionWorktree.worktreePath;
      this.sessionWorktrees.set(workspaceRoot, sessionWorktree);
      process.stderr.write(
        `[ACP] Using git worktree ${sessionWorktree.worktreePath} (${sessionWorktree.branchName})\n`
      );
    }

    return workspaceRoot;
  }

  private async createManagedSession(
    workspaceRoot: string,
    existingSessionId?: string,
  ): Promise<{ config: LoadedConfig; state: AcpSessionState; agent: AutohandAgent }> {
    const baseConfig = await this.ensureConfig();
    const config = { ...baseConfig, ...structuredClone(baseConfig) };

    // Disable Ink renderer for ACP mode
    if (!config.ui) {
      config.ui = {};
    }
    config.ui.useInkRenderer = false;

    const modeId = resolveDefaultMode(config);
    const modelId = resolveDefaultModel(config);

    // The session reports this model as current, so clients will not select it again.
    if (config.provider === 'autohandai' && config.autohandai?.plan === 'local') config.autohandai.model = modelId;
    if (!existingSessionId && config.autohandai && usesAutohandAICloud(config, config.provider)) {
      config.autohandai.reasoningEffort = resolveModelEffort(getAutohandAIModel(modelId), config.autohandai.reasoningEffort);
    }

    const runtime: AgentRuntime = {
      config,
      workspaceRoot,
      options: {
        bare: this.cliOptions.bare,
        allowedTools: this.cliOptions.allowedTools,
        disallowedTools: this.cliOptions.disallowedTools,
        ephemeral: this.cliOptions.ephemeral,
        yes: modeId === 'yolo' || modeId === 'automode',
        unrestricted: modeId === 'yolo' || modeId === 'automode',
        restricted: false,
        dryRun: false,
        contextCompact: true, // Default enabled; ACP config can toggle via applyAcpConfigOption
      },
      isRpcMode: true,
      isAcpMode: true,
    };

    const provider = ProviderFactory.create(config);
    const files = new FileActionManager(workspaceRoot);
    const agent = new AutohandAgent(provider, files, runtime);
    await agent.initializeForRPC(undefined, existingSessionId);
    agent.applyAcpMode(modeId);

    const activeSession = agent.getSessionManager().getCurrentSession();
    if (!activeSession) {
      throw new Error('Agent initialization did not create or load a persistent session');
    }
    const managedSessionId = existingSessionId ?? activeSession.metadata.sessionId;

    const state: AcpSessionState = {
      sessionId: managedSessionId,
      modeId,
      modelId,
      workspaceRoot,
      createdAt: Date.now(),
      abortController: new AbortController(),
      promptCount: 0,
    };

    const previous = this.sessions.get(managedSessionId);
    if (previous) this.retireSession(previous);
    if (previous && previous.agent !== agent) {
      void this.shutdownAgent(previous.agent);
    }
    const permBridge = createPermissionBridge({
      connection: this.connection,
      sessionId: managedSessionId,
      modeId,
    });
    const entry: AcpSessionEntry = {
      state,
      agent,
      get config() { return runtime.config; },
      permissionBridge: permBridge,
      configOptions: [],
      lifecycle: new AcpSessionLifecycle(state.abortController),
    };
    this.sessions.set(managedSessionId, entry);
    entry.stopForwardingHooks = this.forwardHookLifecycle(managedSessionId, agent);
    entry.stopForwardingLanes = agent.getLaneRuntime?.()?.subscribe((lane, event) => {
      void this.emitHookSafe(ACP_LANE_UPDATE_NOTIFICATION, { sessionId: managedSessionId, lane, event });
    });
    entry.stopForwardingSwarm = getAgentSwarmManager(agent)?.subscribe((snapshot) => {
      void this.emitHookSafe(ACP_SWARM_UPDATE_NOTIFICATION, { sessionId: managedSessionId, swarm: snapshot });
    });
    entry.stopForwardingDream = getAgentDreamEngine(agent)?.subscribe?.((snapshot) => {
      void this.emitHookSafe(ACP_DREAM_UPDATE_NOTIFICATION, { sessionId: managedSessionId, dream: snapshot });
    });
    entry.configOptions.push(...buildConfigOptions(config, await this.availableModelIds(config)));

    agent.setOutputListener((event: AgentOutputEvent) => {
      this.handleAgentOutput(managedSessionId, event);
    });

    agent.setConfirmationCallback(async (message, context) => {
      return permBridge.confirmAction(message, context);
    });
    if (this.clientCapabilities?.elicitation?.form) {
      agent.setFollowupQuestionCallback(async (question, suggestedAnswers) => {
        const signal = entry.lifecycle.activeSignal;
        if (this.sessions.get(managedSessionId) !== entry || signal.aborted) {
          return null;
        }
        const request = this.connection.request(methods.client.elicitation.create, {
          mode: 'form',
          sessionId: managedSessionId,
          message: question,
          requestedSchema: {
            type: 'object',
            properties: {
              answer: {
                type: 'string',
                title: 'Answer',
                description: suggestedAnswers?.length
                  ? `${question}\nSuggested answers:\n${suggestedAnswers.map(answer => `- ${answer}`).join('\n')}`
                  : question,
                minLength: 1,
              },
            },
            required: ['answer'],
          },
        }, { cancellationSignal: signal });
        let cancelElicitation: (() => void) | undefined;
        const cancelled = new Promise<CreateElicitationResponse>(resolve => {
          cancelElicitation = () => resolve({ action: 'cancel' });
          signal.addEventListener('abort', cancelElicitation, { once: true });
          if (signal.aborted) cancelElicitation();
        });
        let response: CreateElicitationResponse;
        try {
          response = await Promise.race([request, cancelled]);
        } finally {
          if (cancelElicitation) signal.removeEventListener('abort', cancelElicitation);
        }
        if (signal.aborted || this.sessions.get(managedSessionId) !== entry) {
          return null;
        }
        if (response.action === 'decline' || response.action === 'cancel') {
          return null;
        }
        if (response.action !== 'accept') {
          return undefined;
        }
        const content = response.content;
        const answer = content && typeof content === 'object' && 'answer' in content
          ? content.answer
          : undefined;
        return typeof answer === 'string' && answer.trim() ? answer : undefined;
      });
    }
    await this.publishSessionCommands(managedSessionId, config);

    return { config, state, agent };
  }

  private restoreConversation(messages: SessionMessage[]): void {
    const conversation = ConversationManager.getInstance();
    if (!conversation.isInitialized()) {
      throw new Error('Conversation manager is not initialized');
    }

    for (const msg of messages) {
      if (msg.role === 'system') {
        if (!msg.content.startsWith('You are Autohand')) {
          conversation.addSystemNote(msg.content);
        }
        continue;
      }

      let convertedToolCalls: LLMToolCall[] | undefined;
      if (msg.toolCalls && Array.isArray(msg.toolCalls)) {
        convertedToolCalls = msg.toolCalls.map((tc: any) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.tool || tc.function?.name || 'unknown',
            arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {}),
          },
        }));
      }

      conversation.addMessage({
        role: msg.role,
        content: msg.content,
        name: msg.name,
        tool_calls: convertedToolCalls,
        tool_call_id: msg.tool_call_id,
      });
    }
  }

  private async replayConversation(sessionId: string, messages: SessionMessage[]): Promise<void> {
    for (const msg of messages) {
      if (!msg.content?.trim()) {
        continue;
      }

      if (msg.role === 'user') {
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: msg.content },
          },
        });
        continue;
      }

      if (msg.role === 'assistant') {
        const replayParts = parseAssistantReplayParts(msg.content);
        if (replayParts.thought) {
          await this.connection.sessionUpdate({
            sessionId,
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: replayParts.thought },
            },
          });
        }
        if (replayParts.text) {
          await this.connection.sessionUpdate({
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: replayParts.text },
            },
          });
        }
        continue;
      }

      if (msg.role === 'tool') {
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `[tool] ${msg.content}` },
          },
        });
        continue;
      }

      if (msg.role === 'system' && !msg.content.startsWith('You are Autohand')) {
        await this.connection.sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `[system] ${msg.content}` },
          },
        });
      }
    }
  }

  private async restoreSession(
    sessionId: string,
    cwd: string,
    mcpServers?: McpServer[]
  ): Promise<{ config: LoadedConfig; state: AcpSessionState; messages: SessionMessage[] }> {
    const workspaceRoot = this.resolveWorkspaceRoot(cwd);
    const { config, state, agent } = await this.createManagedSession(
      workspaceRoot,
      sessionId,
    );
    await this.connectSessionMcpServers(agent, mcpServers);
    const sessionManager = agent.getSessionManager();

    try {
      const loadedSession = sessionManager.getCurrentSession();
      if (!loadedSession) {
        throw new Error(`Session not found after initialization: ${sessionId}`);
      }
      const messages = loadedSession.getMessages();
      this.restoreConversation(messages);

      if (loadedSession.metadata.model) {
        state.modelId = loadedSession.metadata.model;
        agent.applyAcpModel(state.modelId);
        this.updateModelConfigOption(sessionId, state.modelId);
      }

      return { config, state, messages };
    } catch (error) {
      this.forgetSession(sessionId);
      throw error;
    }
  }

  // ==========================================================================
  // ACP Agent Interface: initialize
  // ==========================================================================

  async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    this.clientCapabilities = params.clientCapabilities;

    // Load config once for the lifetime of the connection
    this.config = await this.ensureConfig();
    const scope = resolveRunToolScope(this.cliOptions);
    const allToolsDeny = scope?.denied.some(pattern => pattern.kind === '*' && !pattern.argument) === true;
    this.announceUpdateInBackground();

    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        promptCapabilities: {
          embeddedContext: true,
          image: true,
        },
        loadSession: true,
        mcpCapabilities: {
          http: true,
          sse: true,
        },
        sessionCapabilities: {
          list: {},
          resume: {},
          fork: {},
        },
      },
      agentInfo: {
        name: 'autohand-cli',
        title: 'Autohand Code',
        version: packageJson.version,
      },
      authMethods: AUTOHAND_ACP_AUTH_METHODS,
      _meta: {
        autohandWorkspaceSetup: 1,
        autohandWorkflowSkillHooks: 1,
        autohandWorkflowExecution: 2,
        // Context a host prepends to a prompt (`<autohand_*>`, `<*_context>` blocks) is
        // not read as the user asking for specialists; see userAuthoredInstruction.
        hostContext: { version: 1 },
        autohandRunToolScope: { version: 1, allToolsDeny },
        // A newer Autohand is reported once, after initialize, as `_autohand/updateAvailable`.
        autohandUpdateNotice: { version: 1 },
        ...(isPeerCommunicationAvailable(this.config.sessions?.communication) && this.clientCapabilities?._meta?.autohandPeerEvents === 1
          ? { peerCommunication: { version: 1 } } : {}),
      },
    };
  }

  /**
   * Checks for a newer Autohand without holding up the connection and tells the client
   * through an extension notification. ACP never prompts or installs.
   */
  private announceUpdateInBackground(): void {
    if (this.updateCheckStarted) return;
    this.updateCheckStarted = true;
    void resolveBackgroundUpdateNotice(runtimeVersion, {
      checkForUpdates: this.config?.ui?.checkForUpdates,
      offline: this.cliOptions.offline === true,
    }).then(async (notice) => {
      if (notice) await this.connection.extNotification('_autohand/updateAvailable', { ...notice });
    }).catch(() => {});
  }

  // ==========================================================================
  // ACP Agent Interface: authenticate
  // ==========================================================================

  async authenticate(_params: AuthenticateRequest): Promise<AuthenticateResponse> {
    // In native mode, authentication is handled by the CLI config.
    // If the config has valid auth, we're good.
    if (this.config?.auth?.token) {
      return {};
    }

    // No token - but we can proceed without auth for local providers
    const provider = this.config?.provider ?? 'openrouter';
    const providerConfig = (this.config as Record<string, any>)?.[provider];
    if (providerConfig?.apiKey) {
      return {};
    }

    throw RequestError.authRequired({
      message: 'Please run `autohand --setup` or `autohand --login` in your terminal.',
    });
  }

  // ==========================================================================
  // ACP Agent Interface: newSession
  // ==========================================================================

  async newSession(params: NewSessionRequest): Promise<ResponseWithLegacyModels<NewSessionResponse>> {
    const workspaceRoot = this.resolveWorkspaceRoot(params.cwd);
    const { config, state, agent } = await this.createManagedSession(workspaceRoot);
    const { sessionId } = state;
    await this.connectSessionMcpServers(agent, params.mcpServers);
    this.emitHookSessionStart(sessionId, 'startup');

    const response: ResponseWithLegacyModels<NewSessionResponse> = {
      sessionId,
      modes: this.buildSessionModes(state.modeId),
      models: await this.buildSessionModels(config, state.modelId),
      configOptions: this.getSessionConfigOptions(sessionId),
      _meta: {
        commands: this.getSessionCommands(config).map((cmd) => ({
          name: cmd.name,
          description: cmd.description,
        })),
      },
    };

    return response;
  }

  // ==========================================================================
  // ACP Agent Interface: prompt
  // ==========================================================================

  async prompt(params: PromptRequest): Promise<PromptResponse> {
    const entry = this.sessions.get(params.sessionId);
    if (!entry || entry.lifecycle.state === 'closed') {
      throw RequestError.invalidParams({ message: 'Session not found' });
    }

    getAgentDreamEngine(entry.agent)?.recordUserActivity?.();

    let workflowExecution;
    let workflowHooks;
    try {
      workflowExecution = parseWorkflowExecution(params._meta?.autohandWorkflowExecution);
      workflowHooks = parseWorkflowSkillHooks(params._meta?.autohandWorkflowSkillHooks);
    } catch (error) {
      throw RequestError.invalidParams({ message: error instanceof Error ? error.message : String(error) });
    }

    const turn = entry.lifecycle.beginTurn();
    try {
      return await this.runPromptTurn(params, entry, turn, workflowExecution, workflowHooks);
    } finally {
      entry.lifecycle.endTurn(turn);
    }
  }

  private async runPromptTurn(
    params: PromptRequest,
    { state: session, agent, config: sessionConfig }: AcpSessionEntry,
    turn: AcpPromptTurn,
    workflowExecution: ReturnType<typeof parseWorkflowExecution>,
    workflowHooks: ReturnType<typeof parseWorkflowSkillHooks>,
  ): Promise<PromptResponse> {
    // Resolve prompt text from content blocks
    let instruction = '';
    const appendInstructionPart = (part: string): void => {
      const separator = instruction && !instruction.endsWith('\n') ? '\n' : '';
      instruction += `${separator}${part}`;
    };
    const imageManager = agent.getImageManager();
    imageManager.clear();
    if (params.prompt) {
      for (const block of params.prompt) {
        if (block.type === 'text') {
          appendInstructionPart(block.text);
        } else if (block.type === 'image') {
          if (!isSupportedImageMimeType(block.mimeType)) {
            throw RequestError.invalidParams({
              message: `Unsupported image MIME type: ${block.mimeType}`,
            });
          }
          const imageBytes = Buffer.from(block.data, 'base64');
          if (imageBytes.length === 0) {
            throw RequestError.invalidParams({ message: 'ACP image data is empty' });
          }
          const imageId = imageManager.add(imageBytes, block.mimeType);
          const placeholder = imageManager.formatPlaceholder(imageId);
          appendInstructionPart(placeholder);
        } else if (block.type === 'resource') {
          const embeddedText =
            'text' in block.resource && block.resource.text
              ? `\n${block.resource.text}`
              : '';
          appendInstructionPart(`[Resource: ${block.resource.uri}]${embeddedText}`);
        } else if (block.type === 'resource_link') {
          appendInstructionPart(`[Resource: ${block.uri}]`);
        }
      }
    }

    if (!instruction.trim()) {
      if (workflowExecution || workflowHooks.length) throw RequestError.invalidParams({ message: 'Workflow execution requires prompt context.' });
      return { stopReason: 'end_turn' };
    }

    // Update session title on first prompt (so Zed shows it in recent sessions)
    session.promptCount++;
    if (session.promptCount === 1) {
      const title = instruction.trim().slice(0, 120);
      this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          title,
          updatedAt: new Date().toISOString(),
        },
      });
    } else {
      // Update timestamp on subsequent prompts
      this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          updatedAt: new Date().toISOString(),
        },
      });
    }

    // Check if it's a slash command
    // BUT: exclude file paths like /var/folders/... or /Users/...
    const workflowContext = workflowExecution ? instruction : undefined;
    const trimmed = workflowExecution?.type === 'review' ? `/review ${workflowExecution.arguments}`.trim() : instruction.trim();
    if (workflowExecution?.type === 'review' && !agent.isSlashCommandSupported('/review')) {
      throw RequestError.invalidParams({ message: 'Native workflow review is unavailable in this CLI.' });
    }
    let reviewRequest: ReviewRequest | undefined;
    if (workflowExecution?.type !== 'goal' && trimmed.startsWith('/') && !isLikelyFilePathSlashInput(trimmed)) {
      // Use parseSlashCommand to handle two-word commands ("/mcp install", "/skills new")
      // and preserve the "/" prefix required by the handler.
      const { command, args } = agent.parseSlashCommand(trimmed);

      if (workflowExecution || agent.isSlashCommand(trimmed)) {
        if (command === '/review' && agent.isSlashCommandSupported(command)) {
          await agent.trackCommandUsage(buildCommandUseData({
            command,
            args,
            knownSubcommands: REVIEW_KINDS,
            surface: 'acp',
          })).catch(() => {});
          const resolution = await resolveReviewCommand(session.workspaceRoot, args);
          if (resolution.type === 'output') {
            if (workflowExecution || workflowHooks.length) throw RequestError.invalidParams({ message: resolution.output });
            await this.connection.sessionUpdate({
              sessionId: params.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: resolution.output },
              },
            });
            return { stopReason: 'end_turn' };
          }
          instruction = workflowContext ? `${resolution.instruction}\n\n## Workflow context\n${workflowContext}` : resolution.instruction;
          reviewRequest = resolution.request;
        } else {
          if (workflowHooks.length) throw RequestError.invalidParams({ message: 'Workflow skill hooks require an executable prompt or review.' });
          try {
            if (agent.isSlashCommandSupported(command)) {
              const result = await agent.handleSlashCommand(command, args, 'acp');
              if (result !== null) {
                await this.connection.sessionUpdate({
                  sessionId: params.sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: result },
                  },
                });
              } else {
                await this.connection.sessionUpdate({
                  sessionId: params.sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: `Command ${command} executed.` },
                  },
                });
              }
            } else {
              await this.connection.sessionUpdate({
                sessionId: params.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: `Unknown command: ${command}. Type /help for available commands.` },
                },
              });
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            await this.connection.sessionUpdate({
              sessionId: params.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: `Error: ${errMsg}` },
              },
            });
          }
          return { stopReason: 'end_turn' };
        }
      }
    }

    // Regular prompts and /review both run through the LLM.
    let releaseWorkflowHooks: (() => void) | undefined;
    try {
      if (workflowHooks.length) {
        const manager = agent.getHookManager?.();
        if (!manager) throw new Error('Workflow skill hooks require a hook manager.');
        releaseWorkflowHooks = manager.addScopedRuntimeHooks(workflowHooks);
      }
    } catch (error) {
      throw RequestError.invalidParams({ message: error instanceof Error ? error.message : String(error) });
    }
    const turnStart = Date.now();
    try {
      this.emitHookPrePrompt(params.sessionId, reviewRequest ? trimmed : instruction, []);
      const runInstruction = (prompt = instruction): Promise<boolean> => agent.runInstruction(prompt, {
        ...(reviewRequest ? { hookInstruction: trimmed, specialistPreparation: 'skip' as const, environmentBootstrap: 'skip' as const, qualityPipeline: 'agent-managed' as const } : {}),
        ...(this.clientCapabilities?._meta?.autohandWorkspaceSetup === 'agent-managed'
          ? { environmentBootstrap: 'skip' as const, qualityPipeline: 'agent-managed' as const }
          : {}),
        signal: turn.signal,
      });
      const success = reviewRequest
        ? await executeReviewWithLifecycle({
            request: reviewRequest,
            surface: 'acp',
            sessionId: params.sessionId,
            signal: turn.signal,
            hookManager: agent.getHookManager?.(),
            permissionManager: agent.getPermissionManager?.(),
            onEvent: (event, context) => this.emitHookReview(event, context),
            execute: () => runInstruction(),
          })
        : workflowExecution?.type === 'goal'
          ? await (async () => {
              const persistentSessionId = agent.getSessionManager().getCurrentSession()?.metadata.sessionId;
              if (!persistentSessionId) throw new Error('Workflow goals require a managed persistent session.');
              await withWorkflowGoalConfig(sessionConfig, () => executeWorkflowGoal({
                workspaceRoot: session.workspaceRoot,
                goalContinuity: agent.getGoalContinuity(),
                sessionId: persistentSessionId,
                executionId: workflowExecution.executionId,
                instruction,
                signal: turn.signal,
                runTurn: async prompt => {
                  if (!await runInstruction(prompt)) throw new Error('The native workflow goal turn failed.');
                },
              }));
              return true;
            })()
          : await runInstruction();
      const turnDuration = Date.now() - turnStart;
      // A turn that was stopped is not a failed turn: the client gets `cancelled`, and hooks get
      // an outcome instead of `success: false`, whichever path interrupted it.
      const interrupted = !success && (
        turn.signal.aborted
        || agent.getLastTurnOutcome?.() === 'interrupted'
      );
      // The answer was delivered with its review still open. The client sees a normal end of
      // turn carrying that notice; hooks get the outcome instead of `success: false`.
      const needsReview = !success && !interrupted && agent.getLastTurnOutcome?.() === 'needs_review';
      const turnOutcome: TurnOutcome = interrupted ? 'interrupted' : success ? 'completed' : needsReview ? 'needs_review' : 'failed';
      try {
        await agent.getHookManager?.()?.executeHooks('stop', {
          sessionId: params.sessionId, turnDuration, turnOutcome, ...(interrupted || needsReview ? {} : { success }),
        }, { signal: turn.signal });
      } catch (error) {
        process.stderr.write(`[ACP] Stop hook failed: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      this.emitHookStop(params.sessionId, 0, 0, turnDuration, turnOutcome);
      if (interrupted) {
        return { stopReason: 'cancelled' };
      }
      if (needsReview) {
        return { stopReason: 'end_turn' };
      }
      if (!success) {
        throw RequestError.internalError(undefined, 'Autohand Code could not complete this turn. Check the reported setup or tool error before retrying.');
      }
      return { stopReason: 'end_turn' };
    } catch (err) {
      if (turn.signal.aborted) {
        return { stopReason: 'cancelled' };
      }
      if (err instanceof RequestError) throw err;
      const classified = this.classifyAndFormatError(err);
      process.stderr.write(`[ACP] Prompt error (${classified.code}): ${classified.message}\n`);
      this.emitHookSessionError(params.sessionId, classified.message, classified.code);

      await this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `Error (${classified.code}): ${classified.message}` },
        },
      });
      if (workflowExecution) throw RequestError.internalError(undefined, classified.message);
      return { stopReason: 'end_turn' };
    } finally {
      releaseWorkflowHooks?.();
    }
  }

  // ==========================================================================
  // ACP Agent Interface: cancel
  // ==========================================================================

  /**
   * Release every session's agent (MCP connections, background processes,
   * telemetry) when the ACP connection closes. Without this the process exit
   * orphans the MCP servers each session spawned.
   */
  async dispose(): Promise<void> {
    const entries = [...this.sessions.values()];
    for (const entry of entries) this.retireSession(entry);
    this.sessions.clear();
    const agents = entries.map((entry) => entry.agent);
    await Promise.all(agents.map((agent) => this.shutdownAgent(agent)));
    await this.cleanupWorktrees();
  }

  private async cleanupWorktrees(): Promise<void> {
    const worktrees = [...this.sessionWorktrees.values()];
    this.sessionWorktrees.clear();
    for (const worktree of worktrees) process.stderr.write(`${await cleanupSessionWorktree(worktree)}\n`);
  }

  private async shutdownAgent(agent: AutohandAgent): Promise<void> {
    try {
      await agent.shutdown({
        sessionEndReason: 'completed',
        telemetryReason: 'completed',
        showSessionSummary: false,
      });
    } catch {
      // Session finalization is best-effort; runtime resources still need teardown.
    } finally {
      await agent.shutdownRuntimeResources().catch(() => {});
    }
  }

  async cancel(params: CancelNotification): Promise<void> {
    const entry = this.sessions.get(params.sessionId);
    if (!entry) return;
    entry.lifecycle.cancel();
    entry.agent.cancelCurrentInstruction();
  }

  // ==========================================================================
  // ACP Agent Interface: setSessionMode
  // ==========================================================================

  async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    const entry = this.sessions.get(params.sessionId);
    if (!entry) {
      throw RequestError.invalidParams({ message: 'Session not found' });
    }
    const { state: session, agent } = entry;

    this.validateMode(params.modeId);

    session.modeId = params.modeId;
    entry.permissionBridge.setMode(params.modeId);
    agent.applyAcpMode(params.modeId);
    process.stderr.write(`[ACP] Session ${params.sessionId} mode set to: ${params.modeId}\n`);
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'current_mode_update',
        currentModeId: params.modeId,
      },
    });

    return {};
  }

  // ==========================================================================
  // ACP Agent Interface: unstable_setSessionModel
  // ==========================================================================

  // The current SDK dispatches the former session/set_model RPC through its extension hook.
  async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (method === 'session/set_model') {
      if (typeof params?.sessionId !== 'string' || typeof params.modelId !== 'string') {
        throw RequestError.invalidParams({ message: 'Expected sessionId and modelId strings' });
      }
      return this.unstable_setSessionModel({ sessionId: params.sessionId, modelId: params.modelId });
    }
    if ((Object.values(ACP_SWARM_METHODS) as string[]).includes(method)) {
      return this.swarmExtMethod(method, params);
    }
    if ((Object.values(ACP_DREAM_METHODS) as string[]).includes(method)) {
      return this.dreamExtMethod(method, params);
    }
    return this.laneExtMethod(method, params);
  }

  async unstable_setSessionModel(
    params: LegacySetSessionModelRequest,
  ): Promise<LegacySetSessionModelResponse> {
    await this.applySessionModel(params.sessionId, params.modelId);
    const entry = this.sessions.get(params.sessionId);
    return entry && usesAutohandAICloud(entry.config, entry.config.provider)
      ? { configOptions: this.cloneConfigOptions(entry.configOptions) } : {};
  }

  async setSessionConfigOption(
    params: SetSessionConfigOptionRequest
  ): Promise<SetSessionConfigOptionResponse> {
    const entry = this.sessions.get(params.sessionId);
    if (!entry) {
      throw RequestError.invalidParams({ message: 'Session not found' });
    }
    const { configOptions: options, agent } = entry;

    const option = options.find((entry) => entry.id === params.configId);
    if (!option) {
      throw RequestError.invalidParams({ message: `Unknown config option: ${params.configId}` });
    }

    const validValues: string[] = [];
    if (option.type === 'select' && 'options' in option) {
      for (const entry of option.options) {
        if ('value' in entry) {
          validValues.push(entry.value);
        } else if ('options' in entry) {
          for (const subEntry of entry.options) {
            validValues.push(subEntry.value);
          }
        }
      }
    }
    if ((typeof params.value === 'string' || params.configId === 'reasoning_effort') && !validValues.includes(String(params.value))) {
      throw RequestError.invalidParams({
        message: `Invalid value "${params.value}" for config option "${params.configId}"`,
      });
    }

    if (params.configId === 'model') {
      const modelId = String(params.value);
      await this.applySessionModel(params.sessionId, modelId);
    } else {
      option.currentValue = params.value;
      agent.applyAcpConfigOption(params.configId, String(params.value));
    }

    return {
      configOptions: this.cloneConfigOptions(options),
    };
  }

  async unstable_setSessionConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse> {
    return this.setSessionConfigOption(params);
  }

  // ==========================================================================
  // ACP Agent Interface: listSessions (optional)
  // ==========================================================================

  async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    // Delegate to SessionManager for persistent session listing
    try {
      const { SessionManager } = await import('../../session/SessionManager.js');
      const sessionManager = new SessionManager();
      await sessionManager.initialize();
      const sessions = await sessionManager.listSessions();
      const filtered = params.cwd
        ? sessions.filter((session) => session.projectPath === params.cwd)
        : sessions;

      const offset = params.cursor ? Number.parseInt(params.cursor, 10) : 0;
      if (Number.isNaN(offset) || offset < 0) {
        throw RequestError.invalidParams({ message: `Invalid cursor: ${params.cursor}` });
      }
      const paged = filtered.slice(offset, offset + AutohandAcpAdapter.LIST_SESSIONS_PAGE_SIZE);
      const nextOffset = offset + paged.length;
      const nextCursor = nextOffset < filtered.length ? String(nextOffset) : undefined;

      return {
        sessions: paged.map((s) => ({
          sessionId: s.sessionId,
          cwd: s.projectPath ?? '',
          title: s.summary ?? s.projectName ?? `Session ${s.sessionId.slice(0, 8)}`,
          updatedAt: s.lastActiveAt ?? s.createdAt,
        })),
        ...(nextCursor ? { nextCursor } : {}),
      };
    } catch (err) {
      process.stderr.write(`[ACP] Failed to list sessions: ${err instanceof Error ? err.message : String(err)}\n`);
      return { sessions: [] };
    }
  }

  async unstable_listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    return this.listSessions(params);
  }

  // ==========================================================================
  // ACP Agent Interface: resumeSession (optional)
  // ==========================================================================

  async resumeSession(
    _params: ResumeSessionRequest,
  ): Promise<ResponseWithLegacyModels<ResumeSessionResponse>> {
    try {
      const params = _params;
      const { config, state } = await this.restoreSession(params.sessionId, params.cwd, params.mcpServers);

      this.emitHookSessionStart(params.sessionId, 'resume');
      process.stderr.write(`[ACP] Resumed session ${params.sessionId}\n`);
      return {
        modes: this.buildSessionModes(state.modeId),
        models: await this.buildSessionModels(config, state.modelId),
        configOptions: this.getSessionConfigOptions(params.sessionId),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw RequestError.invalidParams({ message: `Failed to resume session: ${message}` });
    }
  }

  async unstable_resumeSession(
    params: ResumeSessionRequest,
  ): Promise<ResponseWithLegacyModels<ResumeSessionResponse>> {
    return this.resumeSession(params);
  }

  // ==========================================================================
  // ACP Agent Interface: unstable_forkSession (optional)
  // ==========================================================================

  async unstable_forkSession(params: ForkSessionRequest): Promise<ForkSessionResponse> {
    const source = this.sessions.get(params.sessionId);
    if (!source) {
      throw RequestError.invalidParams({ message: 'Source session not found' });
    }
    const { state: sourceSession, agent: sourceAgent } = source;

    // Best-effort memory extraction from source session before forking
    try {
      const conversation = ConversationManager.getInstance();
      const { extractAndSaveSessionMemories } = await import('../../memory/extractSessionMemories.js');
      await extractAndSaveSessionMemories({
        llm: sourceAgent.getLlmProvider(),
        memoryManager: sourceAgent.getMemoryManager(),
        conversationHistory: conversation.history(),
        workspaceRoot: sourceSession.workspaceRoot,
      });
    } catch {
      // Memory extraction is best-effort; don't block fork
    }

    const { SessionManager } = await import('../../session/SessionManager.js');
    const persistentSessionManager = new SessionManager();
    await persistentSessionManager.initialize();
    const forkedSession = await persistentSessionManager.branchSession(params.sessionId, {
      type: 'fork',
      projectPath: params.cwd,
    });
    const forkedSessionId = forkedSession.metadata.sessionId;
    await this.restoreSession(forkedSessionId, params.cwd, params.mcpServers);
    this.emitHookSessionStart(forkedSessionId, 'startup');

    return {
      sessionId: forkedSessionId,
    };
  }

  // ==========================================================================
  // ACP Agent Interface: loadSession (optional)
  // ==========================================================================

  async loadSession(
    params: LoadSessionRequest,
  ): Promise<ResponseWithLegacyModels<LoadSessionResponse>> {
    try {
      const { config, state, messages } = await this.restoreSession(params.sessionId, params.cwd, params.mcpServers);
      await this.replayConversation(params.sessionId, messages);

      this.emitHookSessionStart(params.sessionId, 'resume');
      process.stderr.write(`[ACP] Loaded session ${params.sessionId} with ${messages.length} messages\n`);
      return {
        modes: this.buildSessionModes(state.modeId),
        models: await this.buildSessionModels(config, state.modelId),
        configOptions: this.getSessionConfigOptions(params.sessionId),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw RequestError.invalidParams({ message: `Failed to load session: ${message}` });
    }
  }

  // ==========================================================================
  // Hook Lifecycle Notifications
  // ==========================================================================

  /**
   * Safely emit a hook notification via extNotification.
   * Hook notifications must never crash the agent — errors are logged and swallowed.
   */
  /**
   * Mirror hook events to the client for the notifications ACP declares but
   * never sent. Events the adapter already emits by hand are skipped so a
   * client never sees the same event twice.
   */
  private forwardHookLifecycle(sessionId: string, agent: AutohandAgent): (() => void) | undefined {
    const unsubscribe = agent.getHookManager?.()?.subscribeLifecycle?.((context) => {
      switch (context.event) {
        case 'program-status':
          if (context.programStatus) {
            void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_PROGRAM_STATUS, {
              ...context.programStatus, sessionId, timestamp: new Date().toISOString(),
            });
          }
          break;
        case 'permission-request':
          this.emitHookPermissionRequest(sessionId, context.tool ?? '', context.path, context.command, context.args);
          break;
        case 'notification':
          this.emitHookNotification(sessionId, context.notificationType ?? '', context.notificationMessage ?? '');
          break;
        case 'subagent-stop':
          this.emitHookSubagentStop(
            sessionId,
            context.subagentId ?? '',
            context.subagentName ?? '',
            context.subagentType ?? '',
            context.subagentSuccess ?? false,
            context.subagentDuration ?? 0,
            context.subagentError,
            normalizeAgentRunTerminalStatus(context.subagentStatus),
            context.subagentReason,
          );
          break;
        case 'post-response':
          this.emitHookPostResponse(sessionId, context.tokensUsed ?? 0, context.toolCallsCount ?? 0, context.duration ?? 0);
          break;
        default:
          break;
      }
    });
    agent.programStatus?.start();
    return unsubscribe;
  }

  /**
   * Autohand extension methods. Lanes have no ACP-standard equivalent, so a client
   * lists, reads, messages and cancels them here and receives `_autohand/lanes/update`.
   */
  private async laneExtMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const lanes = Object.values(ACP_LANE_METHODS) as string[];
    if (!lanes.includes(method)) throw RequestError.methodNotFound(method);

    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const entry = this.sessions.get(sessionId);
    if (!entry) throw RequestError.invalidParams({ sessionId }, 'Session not found');
    const runtime = entry.agent.getLaneRuntime?.();
    if (!runtime) throw RequestError.invalidParams(undefined, 'Lanes are unavailable in this session; turn on the cli_lanes experiment');
    if (method === ACP_LANE_METHODS.LIST) return { lanes: runtime.list() };

    const reference = typeof params.lane === 'string' ? params.lane.trim() : '';
    if (!reference) throw RequestError.invalidParams(undefined, 'lane (a lane name or id) is required');
    if (method === ACP_LANE_METHODS.GET) {
      const lane = runtime.find(reference);
      if (!lane) throw RequestError.invalidParams({ lane: reference }, `No lane named "${reference}"`);
      return { lane, events: runtime.events(lane.id) };
    }
    if (method === ACP_LANE_METHODS.MESSAGE) {
      const message = typeof params.message === 'string' ? params.message : '';
      if (!message.trim()) throw RequestError.invalidParams(undefined, 'message is required');
      const delivery = await runtime.message(reference, message);
      return { ok: delivery.ok, receipt: delivery.receipt };
    }
    const delivery = await runtime.cancel(reference);
    return { ok: delivery.ok, receipt: delivery.receipt };
  }

  private async swarmExtMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const entry = this.sessions.get(sessionId);
    if (!entry) throw RequestError.invalidParams({ sessionId }, 'Session not found');
    const swarmManager = getAgentSwarmManager(entry.agent);
    if (!swarmManager) throw RequestError.invalidParams(undefined, 'Swarm is unavailable in this session');

    if (method === ACP_SWARM_METHODS.STATUS) {
      return { swarm: swarmManager.getSnapshot() };
    }
    if (method === ACP_SWARM_METHODS.START) {
      const goal = typeof params.goal === 'string' ? params.goal.trim() : '';
      if (!goal) throw RequestError.invalidParams(undefined, 'goal is required');
      const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim() : undefined;
      if (!swarmManager.isActive()) {
        swarmManager.start(title ? { title } : undefined);
      } else if (title) {
        await swarmManager.executeAction({ action: 'title', title }, 'coordinator');
      }
      await entry.agent.handleSlashCommand('/swarm', [goal]);
      return { ok: true, swarm: swarmManager.getSnapshot() };
    }
    if (method === ACP_SWARM_METHODS.ACTION) {
      if (typeof params.action !== 'string' || !params.action.trim()) {
        throw RequestError.invalidParams(undefined, 'action is required');
      }
      const actionInput: Record<string, unknown> = { ...params };
      delete actionInput.sessionId;
      const result = await swarmManager.executeAction(actionInput as unknown as SwarmActionInput, 'coordinator');
      return { result, swarm: swarmManager.getSnapshot() };
    }
    if (method === ACP_SWARM_METHODS.POST) {
      const message = typeof params.message === 'string' ? params.message.trim() : '';
      if (!message) throw RequestError.invalidParams(undefined, 'message is required');
      const post = swarmManager.post('user', message, 'post');
      return { post, swarm: swarmManager.getSnapshot() };
    }
    if (method === ACP_SWARM_METHODS.DIFF) {
      const worker = typeof params.worker === 'string' && params.worker.trim() ? params.worker.trim() : undefined;
      const diffs = await swarmManager.diffWorker(worker);
      return { diffs };
    }
    if (method === ACP_SWARM_METHODS.MERGE) {
      const worker = typeof params.worker === 'string' ? params.worker.trim() : '';
      if (!worker) throw RequestError.invalidParams(undefined, 'worker is required');
      const options: { testCommand?: string; killAfter?: boolean } = {};
      if (typeof params.testCommand === 'string' && params.testCommand.trim()) {
        options.testCommand = params.testCommand.trim();
      }
      if (typeof params.killAfter === 'boolean') {
        options.killAfter = params.killAfter;
      }
      const result = await swarmManager.mergeWorker(worker, options);
      return { result };
    }
    if (method === ACP_SWARM_METHODS.SHUTDOWN) {
      await swarmManager.shutdown();
      return { ok: true, swarm: swarmManager.getSnapshot() };
    }
    throw RequestError.methodNotFound(method);
  }

  private async dreamExtMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const entry = this.sessions.get(sessionId);
    if (!entry) throw RequestError.invalidParams({ sessionId }, 'Session not found');
    const dreamEngine = getAgentDreamEngine(entry.agent);
    if (!dreamEngine) throw RequestError.invalidParams(undefined, 'Dream engine is unavailable in this session');

    if (method === ACP_DREAM_METHODS.STATUS) {
      return { dream: dreamEngine.getSnapshot() };
    }
    if (method === ACP_DREAM_METHODS.NOW) {
      const summary = await dreamEngine.triggerNow();
      return { summary, dream: dreamEngine.getSnapshot() };
    }
    if (method === ACP_DREAM_METHODS.REVIEW) {
      const entries = await dreamEngine.listReviewableDreams({ includeStale: false, autoExpire: true });
      return { entries };
    }
    if (method === ACP_DREAM_METHODS.KEEP) {
      const id = typeof params.id === 'string' ? params.id.trim() : '';
      if (!id) throw RequestError.invalidParams(undefined, 'id is required');
      const ok = await dreamEngine.keepDream(id);
      return { ok };
    }
    if (method === ACP_DREAM_METHODS.DISMISS) {
      const id = typeof params.id === 'string' ? params.id.trim() : '';
      if (!id) throw RequestError.invalidParams(undefined, 'id is required');
      const ok = await dreamEngine.dismissDream(id);
      return { ok };
    }
    if (method === ACP_DREAM_METHODS.PRUNE) {
      const { expiredCount, expiredIds } = await dreamEngine.pruneStaleDreams();
      return { expiredCount, expiredIds };
    }
    if (method === ACP_DREAM_METHODS.CONFIG) {
      const hasEnabled = typeof params.enabled === 'boolean';
      const hasIdleTimeout = typeof params.idleTimeoutMinutes === 'number' && Number.isFinite(params.idleTimeoutMinutes);
      if (!hasEnabled && !hasIdleTimeout) {
        throw RequestError.invalidParams(undefined, 'enabled (boolean) or idleTimeoutMinutes (number) is required');
      }
      if (hasEnabled) {
        dreamEngine.setEnabled(params.enabled as boolean);
      }
      if (hasIdleTimeout) {
        dreamEngine.setIdleTimeoutMinutes(params.idleTimeoutMinutes as number);
      }
      return { dream: dreamEngine.getSnapshot() };
    }
    throw RequestError.methodNotFound(method);
  }

  private retireSession(entry: AcpSessionEntry): void {
    entry.lifecycle.close();
    entry.stopForwardingHooks?.();
    entry.stopForwardingHooks = undefined;
    entry.stopForwardingLanes?.();
    entry.stopForwardingLanes = undefined;
    entry.stopForwardingSwarm?.();
    entry.stopForwardingSwarm = undefined;
    entry.stopForwardingDream?.();
    entry.stopForwardingDream = undefined;
    getAgentDreamEngine(entry.agent)?.dispose?.();
    void getAgentSwarmManager(entry.agent)?.shutdown?.().catch(() => {});
  }

  private forgetSession(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    this.retireSession(entry);
    entry.agent.programStatus?.dispose();
    this.sessions.delete(sessionId);
  }

  /**
   * End every live session when the connection closes. Without this, hooks that
   * clean up or record the end of a session never run for ACP clients.
   */
  async shutdown(reason: 'quit' | 'exit' | 'error' = 'exit'): Promise<void> {
    const sessions = [...this.sessions.entries()];
    for (const [, entry] of sessions) entry.lifecycle.close();
    const agents: AutohandAgent[] = [];
    for (const [sessionId, { state, agent }] of sessions) {
      const duration = Math.max(0, Date.now() - state.createdAt);
      agents.push(agent);
      try {
        await agent.getHookManager?.()?.executeHooks('session-end', {
          sessionId,
          sessionEndReason: reason,
          duration,
        });
      } catch (error) {
        process.stderr.write(
          `[ACP] Session end hook failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
      this.emitHookSessionEnd(sessionId, reason, duration);
      this.forgetSession(sessionId);
    }
    // The hooks above already ended the session; only the MCP servers, relays
    // and background processes each agent still owns need releasing.
    await Promise.all(agents.map((agent) => agent.shutdownRuntimeResources().catch(() => {})));
    await this.cleanupWorktrees();
  }

  private async emitHookSafe(method: string, params: Record<string, unknown>): Promise<void> {
    try {
      await this.connection.extNotification(method, params);
    } catch (err) {
      process.stderr.write(
        `[ACP] Failed to emit hook notification ${method}: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  }

  private emitHookReview(
    event: ReviewLifecycleEvent,
    context: ReviewLifecycleContext,
  ): Promise<void> {
    return this.emitHookSafe(REVIEW_ACP_NOTIFICATIONS[event], {
      sessionId: context.sessionId,
      event,
      kind: context.reviewKind,
      audience: context.reviewAudience,
      format: context.reviewFormat,
      surface: context.reviewSurface,
      status: context.reviewStatus,
      target: context.reviewPath,
      base: context.reviewBase,
      head: context.reviewHead,
      focus: context.reviewInstructions,
      duration: context.duration,
      success: context.success,
      error: context.reviewError,
      timestamp: new Date().toISOString(),
    });
  }

  emitHookPreTool(sessionId: string, toolId: string, toolName: string, args: Record<string, unknown>): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_PRE_TOOL, {
      sessionId, toolId, toolName, args, timestamp: new Date().toISOString(),
    });
  }

  emitHookPostTool(
    sessionId: string, toolId: string, toolName: string,
    success: boolean, duration: number, output?: string
  ): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_POST_TOOL, {
      sessionId, toolId, toolName, success, duration, output, timestamp: new Date().toISOString(),
    });
  }

  emitHookFileModified(sessionId: string, filePath: string, changeType: 'create' | 'modify' | 'delete', toolId: string): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_FILE_MODIFIED, {
      sessionId, filePath, changeType, toolId, timestamp: new Date().toISOString(),
    });
  }

  emitHookPrePrompt(sessionId: string, instruction: string, mentionedFiles: string[]): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_PRE_PROMPT, {
      sessionId, instruction, mentionedFiles, timestamp: new Date().toISOString(),
    });
  }

  emitHookPostResponse(sessionId: string, tokensUsed: number, toolCallsCount: number, duration: number): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_POST_RESPONSE, {
      sessionId, tokensUsed, toolCallsCount, duration, timestamp: new Date().toISOString(),
    });
  }

  emitHookSessionError(sessionId: string, error: string, code?: string, context?: Record<string, unknown>): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_SESSION_ERROR, {
      sessionId, error, code, context, timestamp: new Date().toISOString(),
    });
  }

  emitHookStop(sessionId: string, tokensUsed: number, toolCallsCount: number, duration: number, outcome?: TurnOutcome): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_STOP, {
      sessionId, tokensUsed, toolCallsCount, duration, ...(outcome ? { outcome } : {}), timestamp: new Date().toISOString(),
    });
  }

  emitHookSessionStart(sessionId: string, sessionType: 'startup' | 'resume' | 'clear'): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_SESSION_START, {
      sessionId, sessionType, timestamp: new Date().toISOString(),
    });
  }

  emitHookSessionEnd(sessionId: string, reason: 'quit' | 'clear' | 'exit' | 'error', duration: number): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_SESSION_END, {
      sessionId, reason, duration, timestamp: new Date().toISOString(),
    });
  }

  emitHookSubagentStop(
    sessionId: string, subagentId: string, subagentName: string,
    subagentType: string, success: boolean, duration: number, error?: string,
    status?: AgentRunTerminalStatus, reason?: 'iteration_limit'
  ): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_SUBAGENT_STOP, {
      sessionId, subagentId, subagentName, subagentType, success, duration, error, timestamp: new Date().toISOString(),
      ...(status === undefined ? {} : { status }),
      ...(status === 'partial' && reason === 'iteration_limit' ? { reason } : {}),
    });
  }

  emitHookPermissionRequest(
    sessionId: string, tool: string, path?: string, command?: string, args?: Record<string, unknown>
  ): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_PERMISSION_REQUEST, {
      sessionId, tool, path, command, args, timestamp: new Date().toISOString(),
    });
  }

  emitHookNotification(sessionId: string, notificationType: string, message: string): void {
    void this.emitHookSafe(ACP_HOOK_NOTIFICATIONS.HOOK_NOTIFICATION, {
      sessionId, notificationType, message, timestamp: new Date().toISOString(),
    });
  }

  // ==========================================================================
  // Agent Output → ACP Session Updates
  // ==========================================================================

  /**
   * Translates AutohandAgent output events into ACP session update notifications.
   * This is the core bridge between the agent's internal event system and the ACP protocol.
   */
  private async handleAgentOutput(sessionId: string, event: AgentOutputEvent): Promise<void> {
    try {
      switch (event.type) {
        case 'skill_attachment':
          if (event.receipt && this.sessions.has(sessionId)) {
            await this.connection.extNotification('_autohand/skillAttachment', { sessionId, receipt: event.receipt, timestamp: new Date().toISOString() });
          }
          break;
        case 'peer_update':
        case 'resource_update': {
          const update = event.type === 'peer_update' ? event.peerEvent : event.resourceEvent;
          if (update && this.sessions.has(sessionId) && isPeerCommunicationAvailable(this.config?.sessions?.communication)
            && this.clientCapabilities?._meta?.autohandPeerEvents === 1) {
            await this.connection.extNotification(event.type === 'peer_update' ? 'autohand.peerUpdate' : 'autohand.resourceUpdate', { sessionId, event: update });
          }
          break;
        }
        // ACP chunks are incremental: streamed deltas go out as they arrive,
        // and the whole reply only follows when it did not stream (structured
        // protocol responses, retries that rewrote the text, non-streaming providers).
        case 'thought_delta':
        case 'thinking':
          if (event.thought && !event.streamed) {
            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                content: {
                  type: 'text',
                  text: event.thought,
                },
              },
            });
          }
          break;

        case 'message_delta':
        case 'message':
          if (event.content && !event.streamed) {
            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: {
                  type: 'text',
                  text: event.content,
                },
              },
            });
          }
          break;

        case 'tool_start':
          if (event.toolName) {
            const toolCallId = event.toolId ?? `tool_${Date.now()}`;
            const kind = resolveToolKind(event.toolName);
            const title = resolveToolDisplayName(event.toolName);

            // Build locations from tool args
            const locations: Array<{ path: string }> = [];
            if (event.toolArgs?.path && typeof event.toolArgs.path === 'string') {
              locations.push({ path: event.toolArgs.path });
            }
            if (event.toolArgs?.file && typeof event.toolArgs.file === 'string') {
              locations.push({ path: event.toolArgs.file });
            }

            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId,
                title,
                kind,
                status: 'in_progress' as ToolCallStatus,
                locations,
                rawInput: event.toolArgs ?? {},
                ...parentToolCallMeta(event.parentToolId),
              },
            });

            // Hook: record start time and emit pre-tool notification
            this.toolStartTimes.set(toolCallId, Date.now());
            this.emitHookPreTool(sessionId, toolCallId, event.toolName, event.toolArgs ?? {});
          }
          break;

        case 'tool_end':
          if (event.toolName) {
            const toolCallId = event.toolId ?? 'unknown';
            const status: ToolCallStatus = event.toolSuccess === true ? 'completed' : 'failed';
            const rawOutput = event.toolOutput !== undefined || event.toolError !== undefined
              ? {
                  ...(event.toolOutput === undefined ? {} : { output: event.toolOutput }),
                  ...(event.toolError === undefined ? {} : { error: event.toolError }),
                }
              : undefined;

            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId,
                status,
                rawOutput,
                ...parentToolCallMeta(event.parentToolId),
              },
            });

            if (event.toolName === 'todo_write' && event.toolSuccess === true) {
              const planEntries = parseTodoWritePlanEntries(event.toolOutput);
              if (planEntries !== null) {
                await this.emitPlanUpdate(sessionId, planEntries);
              }
            }

            // Hook: compute duration and emit post-tool notification
            const startTime = this.toolStartTimes.get(toolCallId);
            const duration = startTime ? Date.now() - startTime : 0;
            this.toolStartTimes.delete(toolCallId);
            this.emitHookPostTool(
              sessionId, toolCallId, event.toolName,
              event.toolSuccess === true, duration, event.toolOutput ?? event.toolError
            );
          }
          break;

        case 'team_update': {
          const snapshot = event.teamActivity;
          if (!snapshot?.team) {
            break;
          }
          const entries: PlanEntry[] = snapshot.tasks.map((task) => {
            const status = task.status;
            const interrupted = status === 'failed' || status === 'cancelled';
            const content = task.owner ? `${task.subject} → ${task.owner}` : task.subject;
            return {
              content: interrupted ? `[${status}] ${content}` : content,
              priority: 'medium' as const,
              status: interrupted ? 'pending' as const : status,
              _meta: {
                teamName: snapshot.team?.name,
                taskId: task.id,
                taskStatus: status,
                ...(task.owner ? { owner: task.owner } : {}),
              },
            };
          });
          await this.emitPlanUpdate(sessionId, entries, {
            teamName: snapshot.team.name,
            memberCount: snapshot.team.members.length,
          });
          break;
        }

        case 'schedule_triggered':
          if (event.content) {
            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: `[Scheduled job triggered] ${event.content}` },
              },
            });
          }
          break;

        case 'file_modified':
          if (event.filePath) {
            this.emitHookFileModified(
              sessionId,
              event.filePath,
              event.changeType ?? 'modify',
              event.toolId ?? '',
            );
          }
          break;

        case 'error':
          if (event.content) {
            const classified = this.classifyAndFormatError(event.content);
            await this.connection.sessionUpdate({
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: {
                  type: 'text',
                  text: `Error (${classified.code}): ${classified.message}`,
                },
              },
            });

            // Hook: emit session error notification with classification
            this.emitHookSessionError(sessionId, classified.message, classified.code);
          }
          break;
      }
    } catch (err) {
      // Don't let notification errors crash the agent
      process.stderr.write(
        `[ACP] Failed to send session update: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  }

  private async emitPlanUpdate(
    sessionId: string,
    entries: PlanEntry[],
    meta?: Record<string, unknown>,
  ): Promise<void> {
    await this.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: 'plan',
        entries,
        ...(meta ? { _meta: meta } : {}),
      },
    });
  }

  /**
   * Classify an error and return a structured result for ACP consumers.
   * Accepts either an Error instance (including ApiError), a string, or an unknown.
   */
  private classifyAndFormatError(error: unknown): { message: string; code: ApiErrorCode; recoverable: boolean } {
    if (error instanceof ApiError) {
      return {
        message: error.rawDetail || error.message,
        code: error.code,
        recoverable: error.retryable,
      };
    }

    const message = error instanceof Error ? error.message : String(error);
    const classified = classifyApiError(0, message);
    return {
      message,
      code: classified.code,
      recoverable: classified.retryable,
    };
  }
}
