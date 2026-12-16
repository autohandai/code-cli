/**
 * RPC Mode Entry Point
 * JSON-RPC 2.0 server for VS Code extension communication
 * Spec: https://www.jsonrpc.org/specification
 */

import fs from 'fs-extra';
import path from 'node:path';
import { AutohandAgent } from '../../core/agent.js';
import { ConversationManager } from '../../core/conversationManager.js';
import { FileActionManager } from '../../actions/filesystem.js';
import { ProviderFactory } from '../../providers/ProviderFactory.js';
import { applyCliProviderOverride, loadConfig, saveConfig } from '../../config.js';
import { getFeatureState } from '../../features/featureRegistry.js';
import { checkAuthenticated } from '../../auth/index.js';
import { prepareBareModeConfig } from '../../runtime/bareMode.js';
import { checkWorkspaceSafety } from '../../startup/workspaceSafety.js';
import { validateWorkspacePath } from '../../startup/checks.js';
import {
  normalizeYoloInput,
  parseYoloPattern,
  buildPermissionSettingsFromYolo,
} from '../../permissions/yoloMode.js';
import type { CLIOptions, AgentRuntime, ClientContext, LoadedConfig } from '../../types.js';
import { cleanupSessionWorktree, isSessionWorktreeEnabled, prepareSessionWorktree, type SessionWorktreeInfo } from '../../utils/sessionWorktree.js';
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  PromptParams,
  StepDecisionParams,
  GetMessagesParams,
  BrowserCapabilitiesSetParams,
  BrowserHandoffCreateParams,
  BrowserHandoffAttachParams,
  BrowserHandoffAttachLatestParams,
  PermissionResponseParams,
  PermissionAcknowledgedParams,
  DirectoryAccessResponseParams,
  DirectoryAccessAcknowledgedParams,
  ChangesDecisionParams,
  GetSkillsRegistryParams,
  InstallSkillParams,
  AutomodeStartParams,
  AutomodeCancelParams,
  AutomodeGetLogParams,
  AutoresearchStartParams,
  AutoresearchReplayParams,
  AutoresearchRescoreParams,
  AutoresearchCompareParams,
  AutoresearchPinParams,
  AutoresearchPruneParams,
  PlanModeSetParams,
  GetHistoryParams,
  SessionAttachParams,
  YoloSetParams,
  McpListToolsParams,
  McpSetVscodeToolsParams,
  McpInvokeResponseParams,
  LearnRecommendParams,
  LearnGenerateParams,
  SwarmStartParams,
  SwarmActionParams,
  SwarmPostParams,
  SwarmDiffParams,
  SwarmMergeParams,
  DreamReviewParams,
  DreamKeepParams,
  DreamDismissParams,
  DreamConfigParams,
} from './types.js';
import {
  RPC_METHODS,
  JSON_RPC_ERROR_CODES,
  isNotification,
  createResponse,
  createErrorResponse,
} from './types.js';
import { RPCAdapter } from './adapter.js';
import {
  LineReader,
  parseRequest,
  writeResponse,
  writeErrorResponse,
  writeBatchResponse,
  writeInternalError,
} from './protocol.js';
import { getPlanModeManager } from '../../commands/plan.js';
import { getRpcErrorMetadata, writeRpcDebugLine, writeRpcSessionNotice } from './logging.js';
import { shutdownBrowserToolBridge } from '../../browser/browserToolBridge.js';
import { configureSearchFromAccount } from '../../actions/web.js';
import {
  applyAnswerOnlyRuntimeConfig,
  BlueprintAnswerError,
  createAnswerOnlyRuntimeProfile,
  inspectBlueprintRuntime,
} from './blueprintAnswer.js';
import { handleBlueprintRpcRequest } from './blueprintRpc.js';
import { AuthClient } from '../../auth/AuthClient.js';
import { AUTH_CONFIG } from '../../constants.js';
import {
  BlueprintSetupError,
  BlueprintSetupSessionManager,
  createSetupOnlyRuntimeProfile,
} from './blueprintSetup.js';
import { handleBlueprintSetupRpcRequest } from './blueprintSetupRpc.js';
import { resolveWorkspaceTrust } from '../../startup/workspaceTrustPrompt.js';
import { runtimeVersion } from '../../utils/runtimeVersion.js';
import { announceRpcUpdate } from './updateNotice.js';

// Store original console methods
const originalConsole = {
  log: console.log,
  warn: console.warn,
  error: console.error,
  info: console.info,
  debug: console.debug,
};

/**
 * Suppress console output in RPC mode
 * All output must be JSON-RPC 2.0 messages
 */
function suppressConsole(): void {
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  console.info = () => {};
  console.debug = () => {};
}

/**
 * Restore console output (for debugging)
 */
export function restoreConsole(): void {
  console.log = originalConsole.log;
  console.warn = originalConsole.warn;
  console.error = originalConsole.error;
  console.info = originalConsole.info;
  console.debug = originalConsole.debug;
}

async function flushRpcOutput(): Promise<void> {
  if (!process.stdout.writable) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, 250);
    try {
      process.stdout.write('', finish);
    } catch {
      finish();
    }
  });
}

function createRpcLifecycleAbortError(): Error {
  const error = new Error('RPC lifecycle aborted');
  error.name = 'AbortError';
  return error;
}

function awaitRpcLifecycleStep<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void task.catch(() => {});
    return Promise.reject(createRpcLifecycleAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(createRpcLifecycleAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

type RpcShutdownReason = 'disconnected' | 'error';

function writeBlueprintResponse(response: JsonRpcResponse): void {
  if (response.error) {
    writeErrorResponse(
      response.id,
      response.error.code,
      response.error.message,
      response.error.data,
    );
    return;
  }
  writeResponse(response.id, response.result);
}

function writeBlueprintStartupError(error: unknown): void {
  if (error instanceof BlueprintAnswerError) {
    const code = error.kind === 'profile_violation'
      ? JSON_RPC_ERROR_CODES.PROFILE_VIOLATION
      : JSON_RPC_ERROR_CODES.INITIALIZATION_FAILED;
    writeErrorResponse(null, code, error.message, {
      kind: error.kind,
      stage: 'startup',
      retryable: error.retryable,
    });
    return;
  }
  writeErrorResponse(
    null,
    JSON_RPC_ERROR_CODES.INITIALIZATION_FAILED,
    'Blueprint answer-only initialization failed.',
    {
      kind: 'initialization_failed',
      stage: 'startup',
      retryable: false,
    },
  );
}

async function runBlueprintAnswerOnlyRpcMode(options: CLIOptions): Promise<0 | 1> {
  suppressConsole();
  let reader: LineReader | null = null;
  let exitCode: 0 | 1 = 0;
  let terminationRequested = false;
  const terminationController = new AbortController();
  const handleStdoutError = (error: Error): void => {
    writeRpcDebugLine(`answer-only stdout error: ${getRpcErrorMetadata(error)}`);
  };
  const handleStdinError = (error: Error): void => {
    writeRpcDebugLine(`answer-only stdin error: ${getRpcErrorMetadata(error)}`);
  };
  const handleTermination = (): void => {
    terminationRequested = true;
    terminationController.abort();
    reader?.dispose();
  };

  process.stdout.on('error', handleStdoutError);
  process.stdin.on('error', handleStdinError);
  process.on('SIGINT', handleTermination);
  process.on('SIGTERM', handleTermination);

  try {
    const profile = createAnswerOnlyRuntimeProfile(options);
    const loadedConfig = await loadConfig(options.config, process.cwd(), {
      createIfMissing: false,
      initializeTheme: false,
    });
    const config = applyAnswerOnlyRuntimeConfig(loadedConfig);
    const runtimeFacts = await inspectBlueprintRuntime({
      config,
      profile,
      ...(options.model ? { modelOverride: options.model } : {}),
    });
    reader = new LineReader(process.stdin);

    while (!terminationRequested) {
      let line: string;
      try {
        line = await awaitRpcLifecycleStep(
          reader.readLine(),
          terminationController.signal,
        );
      } catch (error) {
        if (terminationRequested
            || (error instanceof Error && (error.name === 'AbortError'
              || error.message === 'Stream closed'))) {
          break;
        }
        throw error;
      }

      const parsed = parseRequest(line);
      if (parsed.type === 'error') {
        writeErrorResponse(null, parsed.code, parsed.message);
        continue;
      }
      if (parsed.type === 'batch') {
        writeErrorResponse(
          null,
          JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          'Batch requests are disabled in Blueprint answer-only mode.',
          {
            kind: 'batch_disabled',
            stage: 'request',
            retryable: false,
          },
        );
        continue;
      }

      const outcome = await awaitRpcLifecycleStep(
        handleBlueprintRpcRequest(parsed.request, {
          config,
          profile,
          runtimeFacts,
          providerFactory: () => {
            const provider = ProviderFactory.createBlueprintAnswerProvider(config);
            if (runtimeFacts.model) provider.setModel(runtimeFacts.model);
            return provider;
          },
        }),
        terminationController.signal,
      );
      if (outcome.response) writeBlueprintResponse(outcome.response);
      if (outcome.terminal) {
        exitCode = 1;
        break;
      }
    }
  } catch (error) {
    if (!terminationRequested) {
      writeBlueprintStartupError(error);
      exitCode = 1;
    }
  } finally {
    reader?.dispose();
    process.stdout.off('error', handleStdoutError);
    process.stdin.off('error', handleStdinError);
    process.off('SIGINT', handleTermination);
    process.off('SIGTERM', handleTermination);
    await flushRpcOutput();
    restoreConsole();
  }
  return exitCode;
}

async function runBlueprintSetupOnlyRpcMode(options: CLIOptions): Promise<0 | 1> {
  suppressConsole();
  let reader: LineReader | null = null;
  let sessions: BlueprintSetupSessionManager | null = null;
  let exitCode: 0 | 1 = 0;
  let terminationRequested = false;
  const terminationController = new AbortController();
  const handleStdoutError = (error: Error): void => {
    writeRpcDebugLine(`setup-only stdout error: ${getRpcErrorMetadata(error)}`);
  };
  const handleStdinError = (error: Error): void => {
    writeRpcDebugLine(`setup-only stdin error: ${getRpcErrorMetadata(error)}`);
  };
  const handleTermination = (): void => {
    terminationRequested = true;
    terminationController.abort();
    reader?.dispose();
  };

  process.stdout.on('error', handleStdoutError);
  process.stdin.on('error', handleStdinError);
  process.on('SIGINT', handleTermination);
  process.on('SIGTERM', handleTermination);

  try {
    createSetupOnlyRuntimeProfile(options);
    const config = await loadConfig(options.config, process.cwd(), {
      createIfMissing: false,
      initializeTheme: false,
    });
    const authClient = new AuthClient({ timeout: 10_000 });
    sessions = new BlueprintSetupSessionManager({
      authClient,
      persistCredentials: async (token, user) => {
        const expiresAt = new Date(
          Date.now() + AUTH_CONFIG.sessionExpiryDays * 24 * 60 * 60 * 1000,
        ).toISOString();
        const updatedConfig: LoadedConfig = {
          ...config,
          auth: { token, user, expiresAt },
        };
        await saveConfig(updatedConfig);
        config.auth = updatedConfig.auth;
      },
    });
    reader = new LineReader(process.stdin);

    while (!terminationRequested) {
      let line: string;
      try {
        line = await awaitRpcLifecycleStep(
          reader.readLine(),
          terminationController.signal,
        );
      } catch (error) {
        if (terminationRequested
            || (error instanceof Error && (error.name === 'AbortError'
              || error.message === 'Stream closed'))) {
          break;
        }
        throw error;
      }

      const parsed = parseRequest(line);
      if (parsed.type === 'error') {
        writeErrorResponse(null, parsed.code, parsed.message);
        continue;
      }
      if (parsed.type === 'batch') {
        writeErrorResponse(
          null,
          JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          'Batch requests are disabled in Blueprint setup-only mode.',
          {
            kind: 'batch_disabled',
            stage: 'request',
            retryable: false,
          },
        );
        continue;
      }

      const outcome = await awaitRpcLifecycleStep(
        handleBlueprintSetupRpcRequest(parsed.request, sessions),
        terminationController.signal,
      );
      writeBlueprintResponse(outcome.response);
      if (outcome.terminal) {
        exitCode = 1;
        break;
      }
    }
  } catch (error) {
    if (!terminationRequested) {
      if (error instanceof BlueprintSetupError) {
        writeErrorResponse(
          null,
          error.kind === 'profile_violation'
            ? JSON_RPC_ERROR_CODES.PROFILE_VIOLATION
            : JSON_RPC_ERROR_CODES.INITIALIZATION_FAILED,
          error.message,
          {
            kind: error.kind === 'profile_violation'
              ? 'profile_violation'
              : 'initialization_failed',
            stage: 'startup',
            retryable: false,
          },
        );
      } else {
        writeErrorResponse(
          null,
          JSON_RPC_ERROR_CODES.INITIALIZATION_FAILED,
          'Blueprint setup-only initialization failed.',
          {
            kind: 'initialization_failed',
            stage: 'startup',
            retryable: false,
          },
        );
      }
      exitCode = 1;
    }
  } finally {
    reader?.dispose();
    await sessions?.shutdown().catch(() => {});
    process.stdout.off('error', handleStdoutError);
    process.stdin.off('error', handleStdinError);
    process.off('SIGINT', handleTermination);
    process.off('SIGTERM', handleTermination);
    await flushRpcOutput();
    restoreConsole();
  }
  return exitCode;
}

export async function shutdownRpcRuntime(
  adapter: Pick<RPCAdapter, 'shutdown'> | null,
  agent: Partial<Pick<AutohandAgent, 'shutdown' | 'shutdownRuntimeResources'>> | null,
  reason: RpcShutdownReason,
): Promise<void> {
  try {
    await adapter?.shutdown(reason);
  } catch {
    // The transport may already be closed; agent resources still need teardown.
  }

  try {
    await agent?.shutdown?.({
      sessionEndReason: reason,
      telemetryReason: reason === 'error' ? 'crashed' : 'completed',
      showSessionSummary: false,
    });
  } finally {
    await agent?.shutdownRuntimeResources?.().catch(() => {});
  }
}

/**
 * Run the CLI in JSON-RPC 2.0 mode
 */
export async function runRpcMode(options: CLIOptions): Promise<0 | 1> {
  if (options.setupOnly === true) {
    return runBlueprintSetupOnlyRpcMode(options);
  }
  if (options.answerOnly === true || options.clientContext === 'blueprint') {
    return runBlueprintAnswerOnlyRpcMode(options);
  }

  const previousClient = process.env.AUTOHAND_CLIENT_NAME;
  // Suppress console output - all communication via JSON-RPC
  suppressConsole();

  const handleStdoutError = (err: Error): void => {
    writeRpcDebugLine(`stdout error: ${getRpcErrorMetadata(err)}`);
  };
  const handleStdinError = (err: Error): void => {
    writeRpcDebugLine(`stdin error: ${getRpcErrorMetadata(err)}`);
  };
  const handleStdinEnd = (): void => {
    writeRpcDebugLine('stdin end extensionDisconnected=true');
  };

  let adapter: RPCAdapter | null = null;
  let agent: AutohandAgent | null = null;
  let sessionWorktree: SessionWorktreeInfo | null = null;
  let reader: LineReader | null = null;
  let exitCode = 0;
  let shutdownReason: RpcShutdownReason = 'error';
  let terminationRequested = false;
  const terminationController = new AbortController();
  const handleTerminationSignal = (): void => {
    terminationRequested = true;
    shutdownReason = 'disconnected';
    terminationController.abort();
    reader?.dispose();
  };

  // Keep the stdout guard installed until the final protocol notification drains.
  process.stdout.on('error', handleStdoutError);
  process.stdin.on('error', handleStdinError);
  process.stdin.on('end', handleStdinEnd);
  process.on('SIGINT', handleTerminationSignal);
  process.on('SIGTERM', handleTerminationSignal);

  try {
    // In RPC mode, stdout IS the communication channel — wire the browser bridge.
    const { setBrowserBridgeOutput } = await import('../../browser/browserToolBridge.js');
    setBrowserBridgeOutput(process.stdout);

    // Load configuration
    const config = await prepareBareModeConfig(
      applyCliProviderOverride((options as CLIOptions & { _authConfig?: LoadedConfig })._authConfig
        ?? await loadConfig(options.config, process.cwd()), options.provider),
      options
    );
    await configureSearchFromAccount(config, options.searchEngine);

    // RPC clients cannot answer a trust prompt; the warning goes to stderr, never the protocol stream.
    if (!options.bare) {
      await resolveWorkspaceTrust(config, { interactive: false });
    }

    // Process --yolo flag BEFORE creating runtime (same as main CLI flow)
    const normalizedYolo = normalizeYoloInput(options.yolo as string | boolean | undefined);
    if (normalizedYolo) {
      try {
        const yoloPattern = parseYoloPattern(normalizedYolo);
        options.yolo = normalizedYolo;
        config.permissions = {
          ...config.permissions,
          ...buildPermissionSettingsFromYolo(yoloPattern),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writeErrorResponse(null, JSON_RPC_ERROR_CODES.INTERNAL_ERROR, message);
        return 1;
      }
    }

    // Determine workspace
    const originalWorkspaceRoot = options.path ?? process.cwd();
    let workspaceRoot = originalWorkspaceRoot;

    // Workspace safety check
    const workspacePathValidation = await validateWorkspacePath(originalWorkspaceRoot);
    if (!workspacePathValidation.valid) {
      writeErrorResponse(
        null,
        JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
        workspacePathValidation.error || 'Invalid workspace path'
      );
      return 1;
    }
    const safetyCheck = checkWorkspaceSafety(originalWorkspaceRoot);
    if (!safetyCheck.safe) {
      writeErrorResponse(
        null,
        JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
        `Unsafe workspace: ${safetyCheck.reason || originalWorkspaceRoot}`
      );
      return 1;
    }

    // Non-interactive auth check — RPC mode cannot prompt for login
    const isAuthed = await checkAuthenticated(config);
    if (!isAuthed) {
      writeErrorResponse(
        null,
        JSON_RPC_ERROR_CODES.AUTHENTICATION_REQUIRED,
        'Authentication required. Run `autohand login` first.',
        {
          kind: 'authentication_required',
          stage: 'startup',
          retryable: true,
          providerId: config.provider ?? 'openrouter',
        },
      );
      return 1;
    }


    // Disable Ink renderer for RPC mode (stdin is not a TTY)
    if (!config.ui) {
      config.ui = {};
    }
    config.ui.useInkRenderer = false;

    if (isSessionWorktreeEnabled(options.worktree)) {
      sessionWorktree = prepareSessionWorktree({
        cwd: originalWorkspaceRoot,
        worktree: options.worktree,
        mode: 'rpc',
      });
      workspaceRoot = sessionWorktree.worktreePath;
      writeRpcDebugLine('Using git worktree enabled=true');
    }

    // Validate and resolve additional directories from --add-dir flag
    const additionalDirs: string[] = [];
    if (options.addDir && options.addDir.length > 0) {
      for (const dir of options.addDir) {
        const resolvedDir = path.resolve(dir);
        if (!await fs.pathExists(resolvedDir)) {
          throw new Error(`Additional directory does not exist: ${dir}`);
        }
        const stats = await fs.stat(resolvedDir);
        if (!stats.isDirectory()) {
          throw new Error(`Additional path is not a directory: ${dir}`);
        }
        const addDirSafetyCheck = checkWorkspaceSafety(resolvedDir);
        if (!addDirSafetyCheck.safe) {
          throw new Error(`Unsafe additional directory: ${dir} - ${addDirSafetyCheck.reason}`);
        }
        additionalDirs.push(resolvedDir);
      }
    }

    // Create runtime - permission mode is handled via RPC, not auto-approve.
    // Preserve the caller's typed context instead of assuming every RPC
    // transport is the browser extension. RPC is a transport shared by the
    // browser side panel, VS Code, the CLI and external integrations, so the
    // client declares itself via --client-context and unclaimed sessions
    // default to 'cli' rather than inheriting the browser-first policy.
    const supportedClients: readonly ClientContext[] = [
      'cli',
      'vscode',
      'browser',
      'slack',
      'api',
      'restricted',
      'blueprint',
    ];
    // 'chrome' was the pre-rename name for this context and shipped as an
    // accepted --client-context value. Keep honouring it so already-installed
    // native hosts and external clients do not break, but normalise to
    // 'browser' so only one name reaches the tool policy.
    const requestedClient = options.clientContext === ('chrome' as ClientContext)
      ? 'browser'
      : options.clientContext;
    if (requestedClient !== undefined && !supportedClients.includes(requestedClient)) {
      throw new Error(
        `Invalid --client-context value: ${String(requestedClient)}. Expected one of: ${supportedClients.join(', ')}`,
      );
    }
    const clientContext: ClientContext = requestedClient ?? 'cli';
    // The Chrome native host and integrations also run the CLI. Preserve the
    // caller on hosted requests, including when an older host passes 'chrome'.
    if (clientContext === 'browser' || clientContext === 'slack' || clientContext === 'vscode') {
      process.env.AUTOHAND_CLIENT_NAME = clientContext === 'browser' ? 'chrome' : clientContext;
    }
    const runtime: AgentRuntime = {
      config,
      workspaceRoot,
      options: {
        ...options,
        clientContext,
        // Do NOT set yes: true - permissions are handled via RPC
      },
      additionalDirs: additionalDirs.length > 0 ? additionalDirs : undefined,
      isRpcMode: true,
    };

    if (options.fork && getFeatureState(config, 'experimental_fork')?.enabled !== true) {
      throw new Error('The --fork flag is behind experimental_fork. Enable experimental_fork before forking a session.');
    }

    const hasSessionSelection = options.sdkSessionReference !== undefined || options.sdkResumeLast === true;
    const hasPublicSessionSelection = options.continue === true || options.resume !== undefined || Boolean(options.resumeSessionId);
    if ((options.fork && hasSessionSelection)
      || (options.sdkSessionReference !== undefined && options.sdkResumeLast)
      || ((hasSessionSelection || options.fork) && hasPublicSessionSelection)
      || (options.ephemeral && (hasSessionSelection || options.fork))) {
      throw new Error('RPC startup requires one persistent session selection.');
    }

    // Create LLM provider
    const provider = ProviderFactory.create(config);
    if (options.model) {
      provider.setModel(options.model);
    }

    // Create file action manager
    const files = new FileActionManager(workspaceRoot, additionalDirs);

    // Create agent
    agent = new AutohandAgent(provider, files, runtime);

    // Resolve continuation or fork before initialization creates a new latest session.
    let startupSessionId: string | undefined;
    if (hasSessionSelection || options.fork) {
      const sessions = agent.getSessionManager();
      await awaitRpcLifecycleStep(sessions.initialize(), terminationController.signal);
      if (options.fork) {
        startupSessionId = (await awaitRpcLifecycleStep(
          sessions.branchSession(options.fork, { type: 'fork' }), terminationController.signal,
        )).metadata.sessionId;
      } else {
        startupSessionId = options.sdkSessionReference !== undefined
          ? await awaitRpcLifecycleStep(sessions.resolveSessionReference(options.sdkSessionReference), terminationController.signal)
          : (await awaitRpcLifecycleStep(sessions.getLastSession(workspaceRoot), terminationController.signal))?.sessionId;
      }
      if (!startupSessionId) throw new Error('No saved session found for this workspace.');
    }

    // Initialize agent for RPC mode (sets up conversation, sessions, etc.)
    await awaitRpcLifecycleStep(
      startupSessionId
        ? agent.initializeForRPC(terminationController.signal, startupSessionId)
        : agent.initializeForRPC(terminationController.signal),
      terminationController.signal,
    );
    if (terminationController.signal.aborted) {
      throw createRpcLifecycleAbortError();
    }

    // Get conversation manager
    const conversation = ConversationManager.getInstance();

    // Inject the browser automation skill into the conversation
    // This tells the LLM to prioritize browser_* tools over file/CLI tools.
    // Only for the browser client: the note names every browser trigger keyword
    // ('browser', 'chrome', 'page', 'tab', 'click', 'screenshot', 'console',
    // 'network'), so injecting it elsewhere permanently marks the 'browser'
    // category relevant and defeats relevance-based tool filtering.
    if (clientContext === 'browser') {
      try {
        const { CHROME_AUTOMATION_SYSTEM_PROMPT } = await import('../../browser/chromeSkill.js');
        conversation.addSystemNote(CHROME_AUTOMATION_SYSTEM_PROMPT);
      } catch {
        // chromeSkill not available — continue without
      }
    }

    // Create RPC adapter
    adapter = new RPCAdapter();
    adapter.initialize(
      agent,
      conversation,
      options.model ?? config.openrouter?.model ?? 'unknown',
      workspaceRoot,
      config,
      config.mcp?.servers,
      startupSessionId ? 'resume' : 'startup',
    );
    void announceRpcUpdate({
      currentVersion: runtimeVersion,
      checkForUpdates: config.ui?.checkForUpdates,
      offline: options.offline === true,
      isClosed: () => terminationController.signal.aborted,
    });

    // Connect agent confirmation to RPC adapter for permission handling
    agent.setConfirmationCallback(async (message, context) => {
      if (!adapter) {
        throw new Error('RPC adapter not initialized');
      }
      const tool = context?.tool ?? 'action';
      const description = message;
      const permContext: { command?: string; path?: string; args?: string[] } = {};
      if (context?.command) permContext.command = context.command;
      if (context?.path) permContext.path = context.path;
      return adapter.requestPermission(tool, description, permContext);
    });

    // Connect agent directory access to RPC adapter
    agent.setDirectoryAccessCallback(async (path, reason) => {
      if (!adapter) {
        throw new Error('RPC adapter not initialized');
      }
      return adapter.requestDirectoryAccess(path, reason);
    });

    // Setup stdin reader
    reader = new LineReader(process.stdin);
    if (terminationRequested) reader.dispose();

    // Main request loop
    while (true) {
      try {
        const line = await awaitRpcLifecycleStep(
          reader.readLine(),
          terminationController.signal,
        );
        writeRpcDebugLine(`stdin read line size=${line.length}b`);
        await awaitRpcLifecycleStep(
          handleLine(line, adapter, terminationController.signal),
          terminationController.signal,
        );
      } catch (error) {
        if (terminationRequested && error instanceof Error && error.name === 'AbortError') {
          break;
        }
        // Stream closed or fatal error
        if (error instanceof Error && error.message === 'Stream closed') {
          writeRpcDebugLine('Extension disconnected shuttingDown=true');
          break;
        }
        const message = error instanceof Error ? error.message : String(error);
        writeRpcDebugLine(`Fatal error in request loop: ${getRpcErrorMetadata(error)}`);
        writeInternalError(null, message);
      }
    }

    shutdownReason = 'disconnected';
  } catch (error) {
    const terminatedDuringLifecycle = terminationRequested
      && error instanceof Error
      && error.name === 'AbortError';
    shutdownReason = terminatedDuringLifecycle ? 'disconnected' : 'error';
    exitCode = terminatedDuringLifecycle
      ? 0
      : 1;
    if (!terminatedDuringLifecycle) {
      writeErrorResponse(
        null,
        JSON_RPC_ERROR_CODES.INITIALIZATION_FAILED,
        'RPC initialization failed.',
        {
          kind: 'initialization_failed',
          stage: 'startup',
          retryable: false,
        },
      );
    }
  } finally {
    if (previousClient === undefined) delete process.env.AUTOHAND_CLIENT_NAME;
    else process.env.AUTOHAND_CLIENT_NAME = previousClient;
    reader?.dispose();
    process.stdin.off('error', handleStdinError);
    process.stdin.off('end', handleStdinEnd);
    process.off('SIGINT', handleTerminationSignal);
    process.off('SIGTERM', handleTerminationSignal);

    await Promise.resolve().then(() => shutdownBrowserToolBridge()).catch(() => {});
    await shutdownRpcRuntime(adapter, agent, shutdownReason).catch(() => {});
    if (sessionWorktree) writeRpcSessionNotice(await cleanupSessionWorktree(sessionWorktree));
    await flushRpcOutput();
    process.stdout.off('error', handleStdoutError);
    restoreConsole();
  }

  return exitCode === 0 ? 0 : 1;
}

/**
 * Handle a single line of input (may contain single request or batch)
 */
async function handleLine(
  line: string,
  adapter: RPCAdapter,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  writeRpcDebugLine(`handleLine inputLength=${line.length}`);
  const parseResult = parseRequest(line);

  if (parseResult.type === 'error') {
    writeErrorResponse(null, parseResult.code, parseResult.message);
    return;
  }

  if (parseResult.type === 'batch') {
    // Handle batch request
    const responses = await Promise.all(
      parseResult.requests.map((req) => handleSingleRequest(req, adapter))
    );
    if (signal?.aborted) return;

    // Filter out null responses (from notifications)
    const validResponses = responses.filter((r): r is JsonRpcResponse => r !== null);

    // Only send batch response if there are responses to send
    writeBatchResponse(validResponses);
    return;
  }

  // Handle single request
  const response = await handleSingleRequest(parseResult.request, adapter);
  if (signal?.aborted) return;
  if (response !== null) {
    process.stdout.write(JSON.stringify(response) + '\n');
  }
}

/**
 * Handle a single JSON-RPC 2.0 request
 * Returns null for notifications (no response expected)
 */
async function handleSingleRequest(
  request: JsonRpcRequest,
  adapter: RPCAdapter
): Promise<JsonRpcResponse | null> {
  const { method, params, id } = request;

  // Notifications don't get responses
  const shouldRespond = !isNotification(request);

  try {
    let result: unknown;

    switch (method) {
      case RPC_METHODS.PROMPT: {
        const promptParams = params as PromptParams | undefined;
        if (!promptParams?.message) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: message'
            );
          }
          return null;
        }
        result = adapter.startPrompt(id ?? null, promptParams);
        break;
      }

      case RPC_METHODS.ABORT: {
        // Abort can be called as notification (no id) for instant response
        writeRpcDebugLine(`ABORT received hasRequestId=${id !== undefined}, isNotification=${!shouldRespond}`);
        result = adapter.handleAbort(id ?? null);
        break;
      }

      case RPC_METHODS.STEP_DECISION: {
        const stepDecision = params as StepDecisionParams | undefined;
        if (!stepDecision?.stepId || typeof stepDecision.stop !== 'boolean') {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'stepDecision requires stepId and boolean stop parameters'
            );
          }
          return null;
        }
        result = adapter.handleStepDecision(stepDecision);
        break;
      }

      case RPC_METHODS.RESET: {
        result = await adapter.handleReset(id!);
        break;
      }

      case RPC_METHODS.GET_STATE: {
        result = adapter.handleGetState(id!);
        break;
      }

      case RPC_METHODS.GET_MESSAGES: {
        const messagesParams = params as GetMessagesParams | undefined;
        result = adapter.handleGetMessages(id!, messagesParams?.limit);
        break;
      }

      case RPC_METHODS.BROWSER_CAPABILITIES_SET: {
        const capabilitiesParams = params as BrowserCapabilitiesSetParams | undefined;
        result = adapter.handleBrowserCapabilitiesSet(id!, capabilitiesParams ?? {
          protocolVersion: 0,
          extensionVersion: '',
          tools: [],
        });
        break;
      }

      case RPC_METHODS.BROWSER_HANDOFF_CREATE: {
        const handoffCreateParams = params as BrowserHandoffCreateParams | undefined;
        result = await adapter.handleBrowserHandoffCreate(id!, handoffCreateParams);
        break;
      }

      case RPC_METHODS.BROWSER_HANDOFF_ATTACH: {
        const handoffAttachParams = params as BrowserHandoffAttachParams | undefined;
        if (!handoffAttachParams?.token) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: token'
            );
          }
          return null;
        }
        result = await adapter.handleBrowserHandoffAttach(id!, handoffAttachParams);
        break;
      }

      case RPC_METHODS.BROWSER_HANDOFF_ATTACH_LATEST: {
        const handoffAttachLatestParams = params as BrowserHandoffAttachLatestParams | undefined;
        result = await adapter.handleBrowserHandoffAttachLatest(id!, handoffAttachLatestParams);
        break;
      }

      case RPC_METHODS.PERMISSION_RESPONSE: {
        const permParams = params as PermissionResponseParams | undefined;
        if (!permParams?.requestId || (permParams?.decision === undefined && permParams?.allowed === undefined)) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: requestId and a permission decision'
            );
          }
          return null;
        }
        result = adapter.handlePermissionResponse(
          id!,
          permParams.requestId,
          permParams.decision
            ? { decision: permParams.decision, alternative: permParams.alternative }
            : Boolean(permParams.allowed)
        );
        break;
      }

      case RPC_METHODS.PERMISSION_ACKNOWLEDGED: {
        const ackParams = params as PermissionAcknowledgedParams | undefined;
        if (!ackParams?.requestId) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: requestId'
            );
          }
          return null;
        }
        result = adapter.handlePermissionAcknowledged(ackParams.requestId);
        break;
      }

      case RPC_METHODS.DIRECTORY_ACCESS_RESPONSE: {
        const dirParams = params as DirectoryAccessResponseParams | undefined;
        if (!dirParams?.requestId || typeof dirParams.granted !== 'boolean') {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: requestId, granted'
            );
          }
          return null;
        }
        result = adapter.handleDirectoryAccessResponse(dirParams.requestId, dirParams.granted);
        break;
      }

      case RPC_METHODS.DIRECTORY_ACCESS_ACKNOWLEDGED: {
        const dirAckParams = params as DirectoryAccessAcknowledgedParams | undefined;
        if (!dirAckParams?.requestId) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: requestId'
            );
          }
          return null;
        }
        result = adapter.handleDirectoryAccessAcknowledged(dirAckParams.requestId);
        break;
      }

      case RPC_METHODS.CHANGES_DECISION: {
        const decisionParams = params as ChangesDecisionParams | undefined;
        if (!decisionParams?.batchId || !decisionParams?.action) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: batchId, action'
            );
          }
          return null;
        }
        result = await adapter.handleChangesDecision(id!, decisionParams);
        break;
      }

      case RPC_METHODS.GET_SKILLS_REGISTRY: {
        const registryParams = params as GetSkillsRegistryParams | undefined;
        result = await adapter.handleGetSkillsRegistry(id!, registryParams);
        break;
      }

      case RPC_METHODS.INSTALL_SKILL: {
        const installParams = params as InstallSkillParams | undefined;
        if (!installParams?.skillName || !installParams?.scope) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: skillName, scope'
            );
          }
          return null;
        }
        result = await adapter.handleInstallSkill(id!, installParams);
        break;
      }

      // Auto-mode RPC methods
      case RPC_METHODS.AUTOMODE_START: {
        const startParams = params as AutomodeStartParams | undefined;
        if (!startParams?.prompt) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: prompt'
            );
          }
          return null;
        }
        result = await adapter.handleAutomodeStart(id!, startParams);
        break;
      }

      case RPC_METHODS.AUTOMODE_STATUS: {
        result = adapter.handleAutomodeStatus(id!);
        break;
      }

      case RPC_METHODS.AUTOMODE_PAUSE: {
        result = await adapter.handleAutomodePause(id!);
        break;
      }

      case RPC_METHODS.AUTOMODE_RESUME: {
        result = await adapter.handleAutomodeResume(id!);
        break;
      }

      case RPC_METHODS.AUTOMODE_CANCEL: {
        const cancelParams = params as AutomodeCancelParams | undefined;
        result = await adapter.handleAutomodeCancel(id!, cancelParams?.reason);
        break;
      }

      case RPC_METHODS.AUTOMODE_GET_LOG: {
        const logParams = params as AutomodeGetLogParams | undefined;
        result = adapter.handleAutomodeGetLog(id!, logParams?.limit);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_START: {
        const startParams = params as AutoresearchStartParams | undefined;
        if (!startParams?.objective) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: objective'
            );
          }
          return null;
        }
        result = await adapter.handleAutoresearchStart(startParams);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_STATUS: {
        result = await adapter.handleAutoresearchStatus();
        break;
      }

      case RPC_METHODS.AUTORESEARCH_STOP: {
        result = await adapter.handleAutoresearchStop();
        break;
      }

      case RPC_METHODS.AUTORESEARCH_HISTORY: {
        result = await adapter.handleAutoresearchHistory();
        break;
      }

      case RPC_METHODS.AUTORESEARCH_REPLAY: {
        const replayParams = params as AutoresearchReplayParams | undefined;
        if (!replayParams?.attemptId) {
          if (shouldRespond) return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: attemptId');
          return null;
        }
        if (replayParams.evaluator !== undefined
          && replayParams.evaluator !== 'original'
          && replayParams.evaluator !== 'current') {
          if (shouldRespond) return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Replay evaluator must be original or current');
          return null;
        }
        result = await adapter.handleAutoresearchReplay(replayParams);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_RESCORE: {
        const rescoreParams = params as AutoresearchRescoreParams | undefined;
        if (!rescoreParams?.all && !rescoreParams?.attemptId) {
          if (shouldRespond) return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing attemptId or all=true');
          return null;
        }
        result = await adapter.handleAutoresearchRescore(rescoreParams);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_COMPARE: {
        const compareParams = params as AutoresearchCompareParams | undefined;
        if (!compareParams?.leftAttemptId || !compareParams.rightAttemptId) {
          if (shouldRespond) return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing leftAttemptId or rightAttemptId');
          return null;
        }
        result = await adapter.handleAutoresearchCompare(compareParams);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_PARETO: {
        result = await adapter.handleAutoresearchPareto();
        break;
      }

      case RPC_METHODS.AUTORESEARCH_PIN: {
        const pinParams = params as AutoresearchPinParams | undefined;
        if (!pinParams?.attemptId || pinParams.pinned === undefined) {
          if (shouldRespond) return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing attemptId or pinned');
          return null;
        }
        result = await adapter.handleAutoresearchPin(pinParams);
        break;
      }

      case RPC_METHODS.AUTORESEARCH_PRUNE: {
        result = await adapter.handleAutoresearchPrune((params as AutoresearchPruneParams | undefined) ?? {});
        break;
      }

      case RPC_METHODS.PLAN_MODE_SET: {
        const planParams = params as PlanModeSetParams | undefined;
        if (planParams?.enabled === undefined) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: enabled'
            );
          }
          return null;
        }
        const planModeManager = getPlanModeManager();
        if (planParams.enabled) {
          planModeManager.enable();
        } else {
          planModeManager.disable();
        }
        writeRpcDebugLine(`Plan mode set enabled=${planParams.enabled}`);
        result = { success: true };
        break;
      }

      case RPC_METHODS.GET_HISTORY: {
        const historyParams = params as GetHistoryParams | undefined;
        result = await adapter.handleGetHistory(id!, historyParams);
        break;
      }

      case RPC_METHODS.GET_SESSION: {
        result = await adapter.handleGetSession(id!, params as { sessionId: string });
        break;
      }

      case RPC_METHODS.SESSION_ATTACH: {
        const sessionParams = params as SessionAttachParams | undefined;
        if (!sessionParams?.sessionId) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: sessionId'
            );
          }
          return null;
        }
        result = await adapter.handleSessionAttach(id!, sessionParams);
        break;
      }

      case RPC_METHODS.YOLO_SET:
      case RPC_METHODS.YOLO_SET_COMPAT: {
        const yoloParams = params as YoloSetParams | undefined;
        if (typeof yoloParams?.pattern !== 'string') {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: pattern'
            );
          }
          return null;
        }
        result = adapter.handleYoloSet(id!, yoloParams);
        break;
      }

      case RPC_METHODS.MCP_LIST_SERVERS: {
        result = adapter.handleMcpListServers(id!);
        break;
      }

      case RPC_METHODS.MCP_LIST_TOOLS: {
        const mcpToolsParams = params as McpListToolsParams | undefined;
        result = adapter.handleMcpListTools(id!, mcpToolsParams);
        break;
      }

      case RPC_METHODS.MCP_SET_VSCODE_TOOLS: {
        const setToolsParams = params as McpSetVscodeToolsParams | undefined;
        if (!setToolsParams?.tools) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: tools'
            );
          }
          return null;
        }
        result = adapter.handleMcpSetVscodeTools(id!, setToolsParams);
        break;
      }

      case RPC_METHODS.MCP_INVOKE_RESPONSE: {
        const invokeParams = params as McpInvokeResponseParams | undefined;
        if (!invokeParams?.requestId || invokeParams?.success === undefined) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: requestId, success'
            );
          }
          return null;
        }

        // Check if this is a browser tool response first
        if (invokeParams.requestId.startsWith('browser_')) {
          const { resolveBrowserToolResponse } = await import('../../browser/browserToolBridge.js');
          const handled = resolveBrowserToolResponse(
            invokeParams.requestId,
            invokeParams.success,
            typeof invokeParams.result === 'string' ? invokeParams.result : JSON.stringify(invokeParams.result),
            invokeParams.error,
          );
          if (handled) {
            result = { success: true };
            break;
          }
        }

        result = adapter.handleMcpInvokeResponse(id!, invokeParams);
        break;
      }

      case RPC_METHODS.MCP_GET_SERVER_CONFIGS: {
        result = adapter.handleMcpGetServerConfigs(id!);
        break;
      }

      // Learn command methods
      case RPC_METHODS.LEARN_RECOMMEND: {
        const learnParams = params as LearnRecommendParams | undefined;
        result = await adapter.handleLearnRecommend(id!, learnParams);
        break;
      }

      case RPC_METHODS.LEARN_UPDATE: {
        result = await adapter.handleLearnUpdate(id!);
        break;
      }

      case RPC_METHODS.LEARN_GENERATE: {
        const generateParams = params as LearnGenerateParams | undefined;
        if (!generateParams?.scope) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: scope'
            );
          }
          return null;
        }
        result = await adapter.handleLearnGenerate(id!, generateParams);
        break;
      }

      // SDK control methods
      case RPC_METHODS.SET_PERMISSION_MODE: {
        const setPermParams = params as { mode?: string } | undefined;
        if (!setPermParams?.mode) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: mode'
            );
          }
          return null;
        }
        result = await adapter.handleSetPermissionMode(setPermParams as any);
        break;
      }

      case RPC_METHODS.SET_MODEL: {
        const setModelParams = params as { model?: string } | undefined;
        result = await adapter.handleSetModel(setModelParams as any);
        break;
      }

      case RPC_METHODS.SET_MAX_THINKING_TOKENS: {
        const setThinkingParams = params as { maxThinkingTokens?: number | null } | undefined;
        result = await adapter.handleSetMaxThinkingTokens(setThinkingParams as any);
        break;
      }

      case RPC_METHODS.APPLY_FLAG_SETTINGS: {
        const applyFlagsParams = params as { settings?: Record<string, unknown> } | undefined;
        if (!applyFlagsParams?.settings) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: settings'
            );
          }
          return null;
        }
        result = await adapter.handleApplyFlagSettings(applyFlagsParams as any);
        break;
      }

      case RPC_METHODS.GET_SUPPORTED_MODELS: {
        result = await adapter.handleGetSupportedModels();
        break;
      }

      case RPC_METHODS.GET_SUPPORTED_COMMANDS: {
        result = await adapter.handleGetSupportedCommands();
        break;
      }

      case RPC_METHODS.GET_SUPPORTED_AGENTS: {
        result = adapter.handleGetSupportedAgents();
        break;
      }

      case RPC_METHODS.GET_TOOLS_REGISTRY: {
        result = adapter.handleGetToolsRegistry();
        break;
      }

      case RPC_METHODS.GET_CONTEXT_USAGE: {
        result = await adapter.handleGetContextUsage();
        break;
      }

      case RPC_METHODS.GOAL_GET: {
        result = await adapter.handleGoalGet();
        break;
      }

      case RPC_METHODS.GOAL_CREATE: {
        const goalParams = params as { objective?: string } | undefined;
        if (!goalParams?.objective) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: objective');
          }
          return null;
        }
        result = await adapter.handleGoalCreate(goalParams as any);
        break;
      }

      case RPC_METHODS.GOAL_UPDATE: {
        result = await adapter.handleGoalUpdate((params ?? {}) as any);
        break;
      }

      case RPC_METHODS.GOAL_CLEAR: {
        result = await adapter.handleGoalClear();
        break;
      }

      case RPC_METHODS.GOAL_QUEUE: {
        const queueParams = params as { objective?: string } | undefined;
        if (!queueParams?.objective) {
          result = await adapter.handleGoalGet();
        } else {
          result = await adapter.handleGoalQueue(queueParams as any);
        }
        break;
      }

      case RPC_METHODS.GOAL_START_QUEUED: {
        result = await adapter.handleGoalStartQueued();
        break;
      }

      case RPC_METHODS.GOAL_LIST_TEMPLATES: {
        result = await adapter.handleGoalListTemplates();
        break;
      }

      case RPC_METHODS.SWARM_STATUS: {
        result = adapter.handleSwarmStatus();
        break;
      }

      case RPC_METHODS.SWARM_START: {
        result = adapter.handleSwarmStart(params as SwarmStartParams | undefined);
        break;
      }

      case RPC_METHODS.SWARM_ACTION: {
        const actionParams = params as Partial<SwarmActionParams> | undefined;
        if (!actionParams?.action) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: action');
          }
          return null;
        }
        result = await adapter.handleSwarmAction(actionParams as SwarmActionParams);
        break;
      }

      case RPC_METHODS.SWARM_POST: {
        const postParams = params as Partial<SwarmPostParams> | undefined;
        if (!postParams?.body || !postParams.body.trim()) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: body');
          }
          return null;
        }
        result = adapter.handleSwarmPost(postParams as SwarmPostParams);
        break;
      }

      case RPC_METHODS.SWARM_DIFF: {
        result = await adapter.handleSwarmDiff(params as SwarmDiffParams | undefined);
        break;
      }

      case RPC_METHODS.SWARM_MERGE: {
        const mergeParams = params as Partial<SwarmMergeParams> | undefined;
        if (!mergeParams?.name || !mergeParams.name.trim()) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: name');
          }
          return null;
        }
        result = await adapter.handleSwarmMerge(mergeParams as SwarmMergeParams);
        break;
      }

      case RPC_METHODS.SWARM_SHUTDOWN: {
        result = await adapter.handleSwarmShutdown();
        break;
      }

      case RPC_METHODS.DREAM_STATUS: {
        result = adapter.handleDreamStatus();
        break;
      }

      case RPC_METHODS.DREAM_NOW: {
        result = await adapter.handleDreamNow();
        break;
      }

      case RPC_METHODS.DREAM_REVIEW: {
        result = await adapter.handleDreamReview(params as DreamReviewParams | undefined);
        break;
      }

      case RPC_METHODS.DREAM_KEEP: {
        const keepParams = params as Partial<DreamKeepParams> | undefined;
        if (!keepParams?.id || !keepParams.id.trim()) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: id');
          }
          return null;
        }
        result = await adapter.handleDreamKeep(keepParams as DreamKeepParams);
        break;
      }

      case RPC_METHODS.DREAM_DISMISS: {
        const dismissParams = params as Partial<DreamDismissParams> | undefined;
        if (!dismissParams?.id || !dismissParams.id.trim()) {
          if (shouldRespond) {
            return createErrorResponse(id!, JSON_RPC_ERROR_CODES.INVALID_PARAMS, 'Missing required parameter: id');
          }
          return null;
        }
        result = await adapter.handleDreamDismiss(dismissParams as DreamDismissParams);
        break;
      }

      case RPC_METHODS.DREAM_PRUNE: {
        result = await adapter.handleDreamPrune();
        break;
      }

      case RPC_METHODS.DREAM_CONFIG: {
        result = adapter.handleDreamConfig((params ?? {}) as DreamConfigParams);
        break;
      }

      case RPC_METHODS.SET_CONTEXT_COMPACT: {
        const compactParams = params as { enabled?: boolean } | undefined;
        if (compactParams?.enabled === undefined) {
          if (shouldRespond) {
            return {
              jsonrpc: '2.0',
              error: { code: -32602, message: 'Missing enabled parameter' },
              id: id ?? null,
            };
          }
          return null;
        }
        result = await adapter.handleSetContextCompact({ enabled: compactParams.enabled });
        break;
      }

      case RPC_METHODS.RELOAD_PLUGINS: {
        result = await adapter.handleReloadPlugins();
        break;
      }

      case RPC_METHODS.GET_ACCOUNT_INFO: {
        result = await adapter.handleGetAccountInfo();
        break;
      }

      case RPC_METHODS.MCP_TOGGLE_SERVER: {
        const toggleParams = params as { serverName?: string; enabled?: boolean } | undefined;
        if (!toggleParams?.serverName || toggleParams?.enabled === undefined) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameters: serverName, enabled'
            );
          }
          return null;
        }
        result = await adapter.handleMcpToggleServer(toggleParams as any);
        break;
      }

      case RPC_METHODS.MCP_RECONNECT_SERVER: {
        const reconnectParams = params as { serverName?: string } | undefined;
        if (!reconnectParams?.serverName) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: serverName'
            );
          }
          return null;
        }
        result = await adapter.handleMcpReconnectServer(reconnectParams as any);
        break;
      }

      case RPC_METHODS.MCP_SET_SERVERS: {
        const setServersParams = params as { servers?: Record<string, unknown> } | undefined;
        if (!setServersParams?.servers) {
          if (shouldRespond) {
            return createErrorResponse(
              id!,
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'Missing required parameter: servers'
            );
          }
          return null;
        }
        result = await adapter.handleMcpSetServers(setServersParams as any);
        break;
      }

      default: {
        if (shouldRespond) {
          return createErrorResponse(
            id!,
            JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
            `Method not found: ${method}`
          );
        }
        return null;
      }
    }

    if (shouldRespond) {
      return createResponse(id!, result);
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (shouldRespond) {
      return createErrorResponse(
        id!,
        JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
        message
      );
    }
    return null;
  }
}

export * from './types.js';
export * from './protocol.js';
