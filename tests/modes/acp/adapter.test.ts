/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type {
  AgentSideConnection,
  AuthenticateRequest,
  InitializeRequest,
  NewSessionRequest,
} from "@agentclientprotocol/sdk";
import type { LoadedConfig } from "../../../src/types.js";
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProviderFactory } from '../../../src/providers/ProviderFactory.js';
import type { AutohandAgent } from "../../../src/core/agent.js";

const updateCheck = vi.hoisted(() => ({ resolve: vi.fn(async (): Promise<unknown> => null) }));
vi.mock('../../../src/startup/startupUpdate.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/startup/startupUpdate.js')>(),
  resolveBackgroundUpdateNotice: updateCheck.resolve,
}));

const goalExecution = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../../../src/modes/acp/workflowGoal.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/modes/acp/workflowGoal.js')>(),
  executeWorkflowGoal: goalExecution.run,
}));

const {
  mockAgent,
  mockSessionManager,
  mockPersistentSessionManager,
  MockPersistentSessionManagerClass,
  mockConversation,
  mockImageManager,
  mockLoadConfig,
  mockPrepareSessionWorktree,
  mockIsSessionWorktreeEnabled,
  mockFileActionManager,
  mockPersistedSessionSave,
  SessionManagerMockClass,
} = vi.hoisted(() => {
  const mockSessionManager = {
    getCurrentSession: vi.fn(),
    loadSession: vi.fn(),
    listSessions: vi.fn(),
  };
  const mockPersistentSessionManager = {
    branchSession: vi.fn(),
    initialize: vi.fn(),
    listSessions: vi.fn(),
  };
  const MockPersistentSessionManagerClass = vi
    .fn()
    .mockImplementation(() => mockPersistentSessionManager);

  const mockConversation = {
    isInitialized: vi.fn().mockReturnValue(true),
    addSystemNote: vi.fn(),
    addMessage: vi.fn(),
  };
  const mockImageManager = {
    clear: vi.fn(),
    add: vi.fn().mockReturnValue(1),
    formatPlaceholder: vi.fn().mockReturnValue("[Image #1]"),
  };
  const mockPermissionManager = {
    getMode: vi.fn().mockReturnValue("external"),
    setMode: vi.fn(),
  };

  const mockAgent = {
    shutdown: vi.fn().mockResolvedValue(undefined),
    shutdownRuntimeResources: vi.fn().mockResolvedValue(undefined),
    initializeForRPC: vi.fn().mockResolvedValue(undefined),
    setOutputListener: vi.fn(),
    setConfirmationCallback: vi.fn(),
    setFollowupQuestionCallback: vi.fn(),
    connectAcpMcpServers: vi.fn().mockResolvedValue(undefined),
    applyAcpMode: vi.fn(),
    applyAcpModel: vi.fn(),
    applyAcpConfigOption: vi.fn(),
    cancelCurrentInstruction: vi.fn(),
    getSessionManager: vi.fn().mockReturnValue(mockSessionManager),
    getGoalContinuity: vi.fn<AutohandAgent["getGoalContinuity"]>().mockReturnValue(undefined),
    getImageManager: vi.fn().mockReturnValue(mockImageManager),
    getHookManager: vi.fn(),
    getPermissionManager: vi.fn().mockReturnValue(mockPermissionManager),
    runInstruction: vi.fn().mockResolvedValue(true),
    isSlashCommand: vi.fn().mockReturnValue(false),
    isSlashCommandSupported: vi.fn().mockReturnValue(false),
    handleSlashCommand: vi.fn().mockResolvedValue(null),
    trackCommandUsage: vi.fn().mockResolvedValue(undefined),
    parseSlashCommand: vi.fn().mockImplementation((input: string) => {
      const parts = input.trim().split(/\s+/);
      return { command: parts[0], args: parts.slice(1) };
    }),
  };

  const mockLoadConfig = vi.fn<() => Promise<LoadedConfig>>();

  const mockPrepareSessionWorktree = vi.fn();
  const mockIsSessionWorktreeEnabled = vi
    .fn()
    .mockImplementation(
      (value: unknown) => value !== undefined && value !== false,
    );

  const mockFileActionManager = vi.fn();
  const mockPersistedSessionSave = vi.fn().mockResolvedValue(undefined);

  const SessionManagerMockClass = class {
    constructor() {
      return mockPersistentSessionManager;
    }
  };

  return {
    mockAgent,
    mockSessionManager,
    mockPersistentSessionManager,
    MockPersistentSessionManagerClass,
    mockConversation,
    mockImageManager,
    mockLoadConfig,
    mockPrepareSessionWorktree,
    mockIsSessionWorktreeEnabled,
    mockFileActionManager,
    mockPersistedSessionSave,
    SessionManagerMockClass,
  };
});

import { ApiError } from "../../../src/providers/errors.js";

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const agentConstruction = vi.hoisted(() => ({ runtimes: [] as unknown[] }));
vi.mock("../../../src/core/agent.js", () => ({
  AutohandAgent: class {
    constructor(_provider: unknown, _files: unknown, runtime: unknown) {
      agentConstruction.runtimes.push(runtime);
      return mockAgent;
    }
  },
}));

vi.mock("../../../src/providers/ProviderFactory.js", () => ({
  ProviderFactory: {
    create: vi.fn().mockReturnValue({
      getName: () => "openrouter",
      streamChat: vi.fn(),
    }),
  },
}));

vi.mock("../../../src/actions/filesystem.js", () => ({
  FileActionManager: class {
    constructor(workspaceRoot: string) {
      mockFileActionManager(workspaceRoot);
    }
  },
}));

vi.mock("../../../src/utils/sessionWorktree.js", () => ({
  prepareSessionWorktree: mockPrepareSessionWorktree,
  isSessionWorktreeEnabled: mockIsSessionWorktreeEnabled,
  cleanupSessionWorktree: vi.fn().mockResolvedValue('Removed worktree fixture'),
}));

vi.mock("../../../src/core/conversationManager.js", () => ({
  ConversationManager: {
    getInstance: () => mockConversation,
  },
}));

vi.mock("../../../src/config.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../src/config.js")>(),
  loadConfig: mockLoadConfig,
  resolveWorkspaceRoot: vi.fn().mockReturnValue("/workspace"),
}));

// Mock SessionManager for dynamic import
vi.mock("../../../src/session/SessionManager.js", () => ({
  SessionManager: SessionManagerMockClass,
}));

// Mock the package.json import
vi.mock("../../../package.json", () => ({
  default: { version: "0.7.9" },
}));

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------

import { AutohandAcpAdapter } from "../../../src/modes/acp/adapter.js";
import { executeAgentAskFollowupQuestion } from "../../../src/core/agent/AgentCommandRuntime.js";
import {
  AgentSideConnection as SdkAgentSideConnection,
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<LoadedConfig> = {}): LoadedConfig {
  return {
    configPath: "/tmp/test-config.json",
    provider: "openrouter",
    openrouter: {
      apiKey: "sk-test",
      model: "your-modelcard-id-here",
    },
    ui: {},
    ...overrides,
  } as LoadedConfig;
}

function makeConnection(): AgentSideConnection {
  return {
    requestPermission: vi.fn(),
    request: vi.fn(),
    sessionUpdate: vi.fn().mockResolvedValue(undefined),
    extNotification: vi.fn().mockResolvedValue(undefined),
  } as unknown as AgentSideConnection;
}

function makeInitRequest(
  overrides: Partial<InitializeRequest> = {},
): InitializeRequest {
  return {
    protocolVersion: "2025-03-26",
    clientCapabilities: {},
    ...overrides,
  } as InitializeRequest;
}

function makeAuthRequest(methodId = "autohand-setup"): AuthenticateRequest {
  return { methodId };
}

function makeNewSessionRequest(
  overrides: Partial<NewSessionRequest> = {},
): NewSessionRequest {
  return {
    cwd: "/workspace",
    mcpServers: [],
    ...overrides,
  } as NewSessionRequest;
}

// ===========================================================================
// AutohandAcpAdapter
// ===========================================================================

describe("AutohandAcpAdapter", () => {
  let connection: AgentSideConnection;
  let adapter: AutohandAcpAdapter;
  let config: LoadedConfig;

  beforeEach(() => {
    vi.clearAllMocks();

    // Re-establish the constructor mock after clearAllMocks resets it
    MockPersistentSessionManagerClass.mockImplementation(
      () => mockPersistentSessionManager,
    );
    mockAgent.initializeForRPC.mockImplementation(
      async (_signal?: AbortSignal, existingSessionId?: string) => {
        if (!existingSessionId) {
          return;
        }
        const loadedSession = await mockSessionManager.loadSession(existingSessionId);
        mockSessionManager.getCurrentSession.mockReturnValue(loadedSession);
      },
    );
    mockAgent.getSessionManager.mockReturnValue(mockSessionManager);
    mockAgent.getHookManager.mockReset().mockReturnValue(undefined);
    mockAgent.runInstruction.mockResolvedValue(true);
    mockAgent.isSlashCommand.mockReturnValue(false);
    mockAgent.isSlashCommandSupported.mockReturnValue(false);
    mockAgent.handleSlashCommand.mockResolvedValue(null);
    mockAgent.trackCommandUsage.mockReset().mockResolvedValue(undefined);
    mockAgent.connectAcpMcpServers.mockResolvedValue(undefined);
    mockAgent.applyAcpMode.mockImplementation(() => {});
    mockAgent.applyAcpModel.mockImplementation(() => {});
    mockAgent.applyAcpConfigOption.mockImplementation(() => {});
    mockAgent.cancelCurrentInstruction.mockImplementation(() => {});
    mockAgent.parseSlashCommand.mockImplementation((input: string) => {
      const parts = input.trim().split(/\s+/);
      return { command: parts[0], args: parts.slice(1) };
    });
    mockIsSessionWorktreeEnabled.mockImplementation(
      (value: unknown) => value !== undefined && value !== false,
    );
    mockPrepareSessionWorktree.mockReturnValue({
      repoRoot: "/workspace",
      worktreePath: "/workspace-worktree",
      branchName: "autohand-acp-test",
      createdBranch: true,
    });
    mockSessionManager.listSessions.mockResolvedValue([]);
    mockSessionManager.getCurrentSession.mockReturnValue({
      metadata: {
        sessionId: "persisted-session-123",
        model: "your-modelcard-id-here",
        projectPath: "/workspace",
      },
      getMessages: () => [],
      save: mockPersistedSessionSave,
    });
    mockPersistentSessionManager.initialize.mockResolvedValue(undefined);
    mockPersistentSessionManager.listSessions.mockResolvedValue([]);
    mockSessionManager.loadSession.mockResolvedValue({
      metadata: {
        model: "your-modelcard-id-here",
        projectPath: "/workspace",
      },
      getMessages: () => [],
    });
    mockConversation.isInitialized.mockReturnValue(true);
    mockImageManager.add.mockReturnValue(1);
    mockImageManager.formatPlaceholder.mockReturnValue("[Image #1]");

    connection = makeConnection();
    config = makeConfig();
    mockLoadConfig.mockResolvedValue(config);
    adapter = new AutohandAcpAdapter(connection);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // initialize()
  // -------------------------------------------------------------------------

  describe("peer communication events", () => {
    it("negotiates the peer extension and forwards idle events with structured provenance", async () => {
      config.sessions = { communication: { enabled: true } };
      const initialized = await adapter.initialize(makeInitRequest({
        clientCapabilities: { _meta: { autohandPeerEvents: 1 } },
      }));
      expect(initialized._meta).toMatchObject({ peerCommunication: { version: 1 } });
      const session = await adapter.newSession(makeNewSessionRequest());
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      const event = { type: 'message', messageId: 'peer-message-1', from: 'peer-a', to: 'peer-b', state: 'accepted', cursor: '1' };
      await outputListener({ type: 'peer_update', peerEvent: event });
      await vi.waitFor(() => expect(connection.extNotification).toHaveBeenCalledWith(
        'autohand.peerUpdate', expect.objectContaining({ sessionId: session.sessionId, event }),
      ));
    });

    it("does not send unsolicited peer extension notifications to a legacy client", async () => {
      config.sessions = { communication: { enabled: true } };
      await adapter.initialize(makeInitRequest());
      await adapter.newSession(makeNewSessionRequest());
      vi.mocked(connection.extNotification).mockClear();
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      await outputListener({ type: 'peer_update', peerEvent: { type: 'receipt', messageId: 'peer-message-1', state: 'consumed', cursor: '1' } });
      expect(vi.mocked(connection.extNotification).mock.calls.some(([method]) => method === 'autohand.peerUpdate')).toBe(false);
    });
  });

  describe("update notice", () => {
    const notice = {
      currentVersion: '0.9.12', latestVersion: '0.9.13', channel: 'stable', updateCommand: 'npm install -g autohand-cli@latest',
    };

    it("advertises the notice and sends it after initialize when a newer version exists", async () => {
      updateCheck.resolve.mockResolvedValueOnce(notice);
      const initialized = await adapter.initialize(makeInitRequest());
      expect(initialized._meta).toMatchObject({ autohandUpdateNotice: { version: 1 } });
      await vi.waitFor(() => expect(connection.extNotification).toHaveBeenCalledWith('_autohand/updateAvailable', notice));
      expect(updateCheck.resolve).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ offline: false }));
    });

    it("sends nothing when the installation is current or the check fails", async () => {
      updateCheck.resolve.mockResolvedValueOnce(null);
      await adapter.initialize(makeInitRequest());
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(vi.mocked(connection.extNotification).mock.calls.some(([method]) => method === '_autohand/updateAvailable')).toBe(false);
    });

    it("never holds initialize up while the check runs", async () => {
      updateCheck.resolve.mockImplementationOnce(() => new Promise(() => {}));
      await expect(adapter.initialize(makeInitRequest())).resolves.toMatchObject({ protocolVersion: expect.any(Number) });
    });

    it("checks once per connection", async () => {
      updateCheck.resolve.mockResolvedValue(null);
      await adapter.initialize(makeInitRequest());
      await adapter.initialize(makeInitRequest());
      expect(updateCheck.resolve).toHaveBeenCalledTimes(1);
    });
  });

  describe("initialize()", () => {
    it("reports whether the process activated an all-tools denial", async () => {
      const scoped = new AutohandAcpAdapter(connection, { disallowedTools: ['*'] });
      const initialized = await scoped.initialize(makeInitRequest());
      expect(initialized._meta).toMatchObject({ autohandRunToolScope: { version: 1, allToolsDeny: true } });
      const partial = new AutohandAcpAdapter(connection, { disallowedTools: ['read_file'] });
      expect((await partial.initialize(makeInitRequest()))._meta).toMatchObject({ autohandRunToolScope: { version: 1, allToolsDeny: false } });
    });

    it("tells the client that host context blocks are not read as user intent", async () => {
      // Clients gate context they prepend to a prompt (response modes, user profile)
      // on this: an agent that does not advertise it would scan that text for
      // specialist requests. Advertised to every client, with or without peer events.
      const result = await adapter.initialize(makeInitRequest());
      expect(result._meta).toMatchObject({ hostContext: { version: 1 }, autohandRunToolScope: { version: 1, allToolsDeny: false } });

      config.sessions = { communication: { enabled: true } };
      const withPeers = await adapter.initialize(makeInitRequest({
        clientCapabilities: { _meta: { autohandPeerEvents: 1 } },
      }));
      expect(withPeers._meta).toEqual({
        autohandWorkspaceSetup: 1,
        autohandWorkflowSkillHooks: 1,
        autohandWorkflowExecution: 2,
        hostContext: { version: 1 },
        autohandRunToolScope: { version: 1, allToolsDeny: false },
        autohandUpdateNotice: { version: 1 },
        peerCommunication: { version: 1 },
      });
    });

    it("returns correct protocol version", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.protocolVersion).toBeDefined();
      // PROTOCOL_VERSION from @agentclientprotocol/sdk can be a number or string
      expect(result.protocolVersion).toBeTruthy();
    });

    it("returns agent capabilities including promptCapabilities", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.agentCapabilities).toBeDefined();
      expect(result.agentCapabilities.promptCapabilities).toEqual({
        embeddedContext: true,
        image: true,
      });
    });

    it("returns agent capabilities with loadSession support", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.agentCapabilities.loadSession).toBe(true);
    });

    it("returns agent capabilities with MCP capabilities", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.agentCapabilities.mcpCapabilities).toEqual({
        http: true,
        sse: true,
      });
    });

    it("returns agent capabilities with session capabilities", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.agentCapabilities.sessionCapabilities).toEqual({
        list: {},
        resume: {},
        fork: {},
      });
    });

    it("returns correct agent info", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.agentInfo).toBeDefined();
      expect(result.agentInfo!.name).toBe("autohand-cli");
      expect(result.agentInfo!.title).toBe("Autohand Code");
      expect(result.agentInfo!.version).toBe("0.7.9");
    });

    it("advertises terminal setup for ACP Registry authentication", async () => {
      const result = await adapter.initialize(makeInitRequest());

      expect(result.authMethods).toEqual([
        {
          id: "autohand-setup",
          name: "Set up Autohand Code",
          description: "Configure authentication and a model in an interactive terminal.",
          type: "terminal",
          args: ["--setup"],
        },
      ]);
    });

    it("loads config during initialization", async () => {
      await adapter.initialize(makeInitRequest());

      expect(mockLoadConfig).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // authenticate()
  // -------------------------------------------------------------------------

  describe("authenticate()", () => {
    it.each([undefined, 'terminal-token', 'desktop-token'])("uses the Desktop account for hosted chat without changing the CLI login (saved token: %s)", async (saved) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-desktop-login-'));
      const configPath = path.join(directory, 'config.json');
      const auth = saved ? { token: saved, user: { id: 'terminal', name: 'CLI', email: 'cli@example.test' } } : undefined;
      const api = saved ? { accountId: 'terminal-team' } : undefined;
      vi.stubEnv('AUTOHAND_API_KEY', 'desktop-token');
      try {
        const autohandai = { plan: 'cloud', authMode: 'account', model: 'moa',
          ...(saved ? { accountToken: saved } : {}),
        } as const;
        if (saved) await fs.writeFile(configPath, JSON.stringify({ auth, api, autohandai }));
        mockLoadConfig.mockResolvedValue(makeConfig({ configPath, provider: 'autohandai', autohandai, auth, api }));
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
          Response.json({ data: [{ id: 'moa' }] }));
        await adapter.initialize(makeInitRequest());
        await expect(adapter.authenticate(makeAuthRequest())).resolves.toEqual({});
        await adapter.newSession(makeNewSessionRequest());
        const runtime = vi.mocked(ProviderFactory.create).mock.calls[0]![0];
        expect(runtime.auth?.token).toBe('desktop-token');
        if (saved !== 'desktop-token') expect(runtime.auth?.user).toBeUndefined();
        expect(runtime.api?.accountId).toBeUndefined();
        expect(fetch.mock.calls.some(([url, init]) => String(url).endsWith('/models') &&
          new Headers(init?.headers).get('Authorization') === 'Bearer desktop-token')).toBe(true);

        const { saveConfig } = await vi.importActual<typeof import('../../../src/config.js')>('../../../src/config.js');
        // Provider settings can copy auth.token into accountToken during a model change.
        await saveConfig({ ...runtime, configPath, autohandai: { ...autohandai, accountToken: runtime.auth?.token } });
        const contents = await fs.readFile(configPath, 'utf8');
        if (saved !== 'desktop-token') expect(contents).not.toContain('desktop-token');
        const persisted: LoadedConfig = JSON.parse(contents);
        expect(persisted.autohandai?.accountToken).toBe(autohandai.accountToken);
        expect(persisted.auth?.token).toBe(auth?.token);
        expect(persisted.auth?.user).toEqual(auth?.user);
        expect(persisted.api?.accountId).toBe(api?.accountId);
      } finally {
        vi.unstubAllEnvs();
        await fs.rm(directory, { recursive: true, force: true });
      }
    });

    it.each([
      { api: { baseUrl: 'https://private.example' } },
      { autohandai: { plan: 'cloud', authMode: 'account', model: 'moa', baseUrl: 'https://private.example/v1' } },
    ] as const)('keeps the Desktop credential away from private endpoints', async (overrides) => {
      vi.stubEnv('AUTOHAND_API_KEY', 'desktop-token');
      try {
        mockLoadConfig.mockResolvedValue(makeConfig({
          provider: 'autohandai', autohandai: { plan: 'cloud', authMode: 'account', model: 'moa' }, ...overrides,
        }));
        await adapter.initialize(makeInitRequest());
        await expect(adapter.authenticate(makeAuthRequest())).rejects.toMatchObject({ code: -32000 });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it.each([
      ['cloud', 'account', '  '],
      ['local', 'account', 'desktop-token'],
      ['cloud', 'api-key', 'desktop-token'],
    ] as const)('requires the configured credential for %s / %s', async (plan, authMode, token) => {
      vi.stubEnv('AUTOHAND_API_KEY', token);
      try {
        mockLoadConfig.mockResolvedValue(makeConfig({
          provider: 'autohandai', autohandai: { plan, authMode, model: 'moa' },
        }));
        await adapter.initialize(makeInitRequest());
        await expect(adapter.authenticate(makeAuthRequest())).rejects.toMatchObject({ code: -32000 });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("succeeds with valid auth token", async () => {
      const configWithAuth = makeConfig({ auth: { token: "valid-token" } });
      mockLoadConfig.mockResolvedValue(configWithAuth);

      // Must initialize first to load config
      await adapter.initialize(makeInitRequest());

      const result = await adapter.authenticate(makeAuthRequest());

      expect(result).toEqual({});
    });

    it("succeeds with provider API key", async () => {
      const configWithKey = makeConfig({
        auth: undefined,
        openrouter: { apiKey: "sk-or-valid", model: "your-modelcard-id-here" },
      });
      mockLoadConfig.mockResolvedValue(configWithKey);

      await adapter.initialize(makeInitRequest());

      const result = await adapter.authenticate(makeAuthRequest());

      expect(result).toEqual({});
    });

    it("throws when no auth available", async () => {
      const configNoAuth = makeConfig({
        auth: undefined,
        provider: "openrouter",
        openrouter: undefined,
      } as any);
      mockLoadConfig.mockResolvedValue(configNoAuth);

      await adapter.initialize(makeInitRequest());

      await expect(adapter.authenticate(makeAuthRequest())).rejects.toMatchObject({
        code: -32000,
        data: {
          message: 'Please run `autohand --setup` or `autohand --login` in your terminal.',
        },
      });
    });
  });

  // -------------------------------------------------------------------------
  // newSession()
  // -------------------------------------------------------------------------

  describe("lanes", () => {
    type LaneListener = (lane: Record<string, unknown>, event: Record<string, unknown>) => void;
    const lane = { id: "subagent-lane-1", name: "fix-it", description: "Fix it", agentName: "implementer", status: "running", startedAt: 0 };
    let listener: LaneListener | null;
    let laneRuntime: {
      list: ReturnType<typeof vi.fn>; find: ReturnType<typeof vi.fn>; events: ReturnType<typeof vi.fn>;
      subscribe: ReturnType<typeof vi.fn>; message: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>;
    };
    let sessionId: string;

    beforeEach(async () => {
      listener = null;
      laneRuntime = {
        list: vi.fn().mockReturnValue([lane]),
        find: vi.fn((reference: string) => (reference === "fix-it" || reference === lane.id ? lane : undefined)),
        events: vi.fn().mockReturnValue([{ seq: 1, at: 0, kind: "opened", text: "Fix it" }]),
        subscribe: vi.fn((next: LaneListener) => { listener = next; return () => { listener = null; }; }),
        message: vi.fn().mockResolvedValue({ ok: true, receipt: "Message sent to lane fix-it." }),
        cancel: vi.fn().mockResolvedValue({ ok: true, receipt: "Cancelling lane fix-it." }),
      };
      (mockAgent as Record<string, unknown>).getLaneRuntime = vi.fn().mockReturnValue(laneRuntime);
      agentConstruction.runtimes.length = 0;
      await adapter.initialize(makeInitRequest());
      sessionId = (await adapter.newSession(makeNewSessionRequest())).sessionId;
    });

    afterEach(() => {
      delete (mockAgent as Record<string, unknown>).getLaneRuntime;
    });

    it("marks the session as an ACP session so lanes can run in it", () => {
      expect(agentConstruction.runtimes.at(-1)).toMatchObject({ isRpcMode: true, isAcpMode: true });
    });

    it("lists the session's lanes", async () => {
      await expect(adapter.extMethod("_autohand/lanes/list", { sessionId })).resolves.toEqual({ lanes: [lane] });
    });

    it("returns one lane with its transcript so far", async () => {
      await expect(adapter.extMethod("_autohand/lanes/get", { sessionId, lane: "fix-it" })).resolves.toEqual({
        lane, events: [{ seq: 1, at: 0, kind: "opened", text: "Fix it" }],
      });
      await expect(adapter.extMethod("_autohand/lanes/get", { sessionId, lane: "missing" })).rejects.toThrow(/No lane named "missing"/);
    });

    it("sends a message to a lane and cancels one", async () => {
      await expect(adapter.extMethod("_autohand/lanes/message", { sessionId, lane: "fix-it", message: "use the accent" }))
        .resolves.toEqual({ ok: true, receipt: "Message sent to lane fix-it." });
      expect(laneRuntime.message).toHaveBeenCalledWith("fix-it", "use the accent");
      await expect(adapter.extMethod("_autohand/lanes/cancel", { sessionId, lane: "fix-it" }))
        .resolves.toEqual({ ok: true, receipt: "Cancelling lane fix-it." });
      expect(laneRuntime.cancel).toHaveBeenCalledWith("fix-it");
    });

    it("streams each lane event to the client as a lane update", () => {
      expect(listener).toBeTypeOf("function");
      listener!(lane, { seq: 2, at: 1, kind: "to_main", text: "Which colour?" });
      expect(connection.extNotification).toHaveBeenCalledWith("_autohand/lanes/update", {
        sessionId, lane, event: { seq: 2, at: 1, kind: "to_main", text: "Which colour?" },
      });
    });

    it("stops streaming when the session ends", async () => {
      await adapter.shutdown("exit");
      expect(listener).toBeNull();
    });

    it("rejects bad requests with clear errors", async () => {
      await expect(adapter.extMethod("_autohand/lanes/list", { sessionId: "nope" })).rejects.toThrow(/session/i);
      await expect(adapter.extMethod("_autohand/lanes/message", { sessionId, lane: "fix-it" })).rejects.toThrow(/message/);
      await expect(adapter.extMethod("_autohand/lanes/cancel", { sessionId })).rejects.toThrow(/lane/);
      await expect(adapter.extMethod("_autohand/unknown", { sessionId })).rejects.toThrow();
    });

    it("says lanes are unavailable when the session has none", async () => {
      (mockAgent as Record<string, unknown>).getLaneRuntime = vi.fn().mockReturnValue(undefined);
      await expect(adapter.extMethod("_autohand/lanes/list", { sessionId })).rejects.toThrow(/cli_lanes/);
    });
  });

  describe("hook lifecycle", () => {
    let executeHooks: ReturnType<typeof vi.fn>;
    let lifecycleListener: ((context: Record<string, unknown>) => void) | null;

    beforeEach(async () => {
      executeHooks = vi.fn().mockResolvedValue([]);
      lifecycleListener = null;
      mockAgent.getHookManager.mockReturnValue({
        executeHooks,
        subscribeLifecycle: (listener: (context: Record<string, unknown>) => void) => {
          lifecycleListener = listener;
          return () => {
            lifecycleListener = null;
          };
        },
      });
      await adapter.initialize(makeInitRequest());
      await adapter.newSession(makeNewSessionRequest());
    });

    it("runs the session-end hook and notifies the client when the connection closes", async () => {
      mockAgent.shutdownRuntimeResources.mockClear();
      await adapter.shutdown("exit");

      // Ending the session must not leave its MCP servers or background processes behind.
      expect(mockAgent.shutdownRuntimeResources).toHaveBeenCalledOnce();

      expect(executeHooks).toHaveBeenCalledWith(
        "session-end",
        expect.objectContaining({ sessionEndReason: "exit" }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.sessionEnd",
        expect.objectContaining({ reason: "exit" }),
      );
    });

    it("forwards permission, notification, and subagent hook events to the client", () => {
      expect(typeof lifecycleListener).toBe("function");

      lifecycleListener!({ event: "permission-request", tool: "run_command", command: "ls" });
      lifecycleListener!({ event: "notification", notificationType: "info", notificationMessage: "done" });
      lifecycleListener!({
        event: "subagent-stop",
        subagentId: "a1",
        subagentName: "helper",
        subagentType: "task",
        subagentSuccess: true,
        subagentDuration: 5,
      });

      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.permissionRequest",
        expect.objectContaining({ tool: "run_command", command: "ls" }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.notification",
        expect.objectContaining({ notificationType: "info", message: "done" }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.subagentStop",
        expect.objectContaining({ subagentName: "helper", success: true }),
      );
    });

    it('forwards partial worker status and reason while retaining the legacy success boolean', () => {
      lifecycleListener!({ event: 'subagent-stop', subagentId: 'limited', subagentName: 'reviewer', subagentType: 'task',
        subagentSuccess: false, subagentDuration: 20, subagentStatus: 'partial', subagentReason: 'iteration_limit',
        subagentMessage: 'PRIVATE_WORKER_REPORT_NOT_FOR_STOP_EVENT',
      });
      expect(connection.extNotification).toHaveBeenCalledWith('autohand.hook.subagentStop', expect.objectContaining({
        subagentId: 'limited', success: false, status: 'partial', reason: 'iteration_limit',
      }));
      const payload = vi.mocked(connection.extNotification).mock.calls.find(([method, params]) => method === 'autohand.hook.subagentStop' && params.subagentId === 'limited')?.[1];
      expect(JSON.stringify(payload)).not.toContain('PRIVATE_WORKER_REPORT');
      expect(payload).not.toHaveProperty('result');
      expect(payload).not.toHaveProperty('output');
    });

    it("forwards program status with the ACP session identity and no terminal escapes", () => {
      lifecycleListener!({ event: 'program-status', programStatus: {
        state: 'blocked', kind: 'question', app: 'autohand', id: 'autohand-1', message: 'Choose an answer',
      } });
      expect(connection.extNotification).toHaveBeenCalledWith('autohand.hook.programStatus',
        expect.objectContaining({ sessionId: expect.any(String), state: 'blocked', kind: 'question', message: 'Choose an answer' }));
    });
  });

  describe("dispose()", () => {
    it("shuts down every session agent so MCP servers and background processes do not outlive the connection", async () => {
      mockAgent.shutdown.mockClear();
      mockAgent.shutdownRuntimeResources.mockClear();
      const { sessionId } = await adapter.newSession(makeNewSessionRequest());

      await adapter.dispose();

      expect(mockAgent.shutdown).toHaveBeenCalledOnce();
      expect(mockAgent.shutdownRuntimeResources).toHaveBeenCalledOnce();
      mockAgent.runInstruction.mockClear();
      await expect(
        adapter.prompt({ sessionId, prompt: [{ type: "text", text: "hi" }] }),
      ).rejects.toThrow();
      expect(mockAgent.runInstruction).not.toHaveBeenCalled();
    });
  });

  describe("newSession()", () => {
    beforeEach(async () => {
      await adapter.initialize(makeInitRequest());
    });

    it("creates session with a valid session ID", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result.sessionId).toBeDefined();
      expect(typeof result.sessionId).toBe("string");
      expect(result.sessionId.length).toBeGreaterThan(0);
    });

    it("returns the persisted agent session ID", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result.sessionId).toBe("persisted-session-123");
    });

    it("returns available modes matching DEFAULT_ACP_MODES", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result.modes).toBeDefined();
      expect(result.modes!.availableModes).toHaveLength(4);

      const modeIds = result.modes!.availableModes.map((m: any) => m.id);
      expect(modeIds).toEqual(["default", "plan", "yolo", "automode"]);
    });

    it("returns available models including popular models", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result.models).toBeDefined();
      expect(result.models!.availableModels.length).toBeGreaterThanOrEqual(5);

      const modelIds = result.models!.availableModels.map(
        (m: any) => m.modelId,
      );
      expect(modelIds).toContain("your-modelcard-id-here");
    });

    it("returns config options", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result.configOptions).toBeDefined();
      expect(result.configOptions!.length).toBe(4);

      const configIds = result.configOptions!.map((o) => o.id);
      expect(configIds).toContain("model");
      expect(configIds).toContain("thinking_level");
      expect(configIds).toContain("auto_commit");
      expect(configIds).toContain("context_compact");
    });

    it("returns feature-enabled commands in _meta", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(result._meta).toBeDefined();
      expect(result._meta!.commands).toBeDefined();
      const commands = result._meta!.commands as Array<{
        name: string;
        description: string;
      }>;
      expect(commands).toHaveLength(37);

      const cmdNames = commands.map((c) => c.name);
      expect(cmdNames).toContain("help");
      expect(cmdNames).toContain("model");
      expect(cmdNames).toContain("undo");
      expect(cmdNames).toContain("mcp");
      expect(cmdNames).toContain("login");
      expect(cmdNames).toContain("logout");
      expect(cmdNames).toContain("learn");
      expect(cmdNames).toContain("autoresearch");
      expect(cmdNames).toContain("goal");
    });

    it("publishes commands through the standard ACP session update", async () => {
      const result = await adapter.newSession(makeNewSessionRequest());

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId: result.sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: expect.arrayContaining([
            expect.objectContaining({ name: "help" }),
            expect.objectContaining({ name: "model" }),
          ]),
        },
      });
    });

    it("includes goal command metadata when slash_goal is enabled", async () => {
      config.features = { slashGoal: true };

      const result = await adapter.newSession(makeNewSessionRequest());
      const commands = result._meta!.commands as Array<{
        name: string;
        description: string;
      }>;

      expect(commands).toHaveLength(37);
      const cmdNames = commands.map((c) => c.name);
      expect(cmdNames).toContain("goal");
    });

    it("initializes agent for RPC mode", async () => {
      await adapter.newSession(makeNewSessionRequest());

      expect(mockAgent.initializeForRPC).toHaveBeenCalledTimes(1);
    });

    it("connects ACP-provided MCP servers on session creation", async () => {
      await adapter.newSession(
        makeNewSessionRequest({
          mcpServers: [
            {
              type: "http",
              name: "remote-http",
              url: "https://mcp.example/http",
              headers: [{ name: "Authorization", value: "Bearer test" }],
            },
            {
              type: "stdio",
              name: "local-stdio",
              command: "npx",
              args: ["-y", "@modelcontextprotocol/server-filesystem"],
              env: [{ name: "NODE_ENV", value: "test" }],
            },
          ],
        }),
      );

      expect(mockAgent.connectAcpMcpServers).toHaveBeenCalledTimes(1);
      expect(mockAgent.connectAcpMcpServers).toHaveBeenCalledWith([
        {
          name: "remote-http",
          transport: "http",
          url: "https://mcp.example/http",
          headers: { Authorization: "Bearer test" },
          autoConnect: true,
        },
        {
          name: "local-stdio",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem"],
          env: { NODE_ENV: "test" },
          autoConnect: true,
        },
      ]);
    });

    it("rejects ACP-channel MCP servers until the adapter supports their connection bridge", async () => {
      await expect(
        adapter.newSession(
          makeNewSessionRequest({
            mcpServers: [
              {
                type: "acp",
                name: "editor-mcp",
                serverId: "server-123",
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        data: {
          message: 'ACP-channel MCP server "editor-mcp" is not supported by this adapter',
        },
      });

      expect(mockAgent.connectAcpMcpServers).not.toHaveBeenCalled();
    });

    it("sets output listener on the agent", async () => {
      await adapter.newSession(makeNewSessionRequest());

      expect(mockAgent.setOutputListener).toHaveBeenCalledTimes(1);
      expect(typeof mockAgent.setOutputListener.mock.calls[0][0]).toBe(
        "function",
      );
    });

    it("sets confirmation callback on the agent", async () => {
      await adapter.newSession(makeNewSessionRequest());

      expect(mockAgent.setConfirmationCallback).toHaveBeenCalledTimes(1);
      expect(typeof mockAgent.setConfirmationCallback.mock.calls[0][0]).toBe(
        "function",
      );
    });

    describe("follow-up elicitation", () => {
      async function askFollowup(question = "Which environment?", choices?: string[]) {
        const callback = mockAgent.setFollowupQuestionCallback.mock.calls.at(-1)?.[0];
        const host = {
          runtime: { options: {}, config: { ui: {} }, isRpcMode: true },
          followupQuestionCallback: callback,
          consecutiveCancellations: 0,
        };
        return executeAgentAskFollowupQuestion(host, question, choices);
      }

      async function createElicitingSession() {
        await adapter.initialize(makeInitRequest({ clientCapabilities: { elicitation: { form: {} } } }));
        return adapter.newSession(makeNewSessionRequest());
      }

      it("collects a real answer through the advertised form capability", async () => {
        vi.mocked(connection.request).mockResolvedValue({ action: "accept", content: { answer: "Staging" } });
        const session = await createElicitingSession();

        await expect(askFollowup("Which environment?", ["Staging", "Production"]))
          .resolves.toBe("<answer>Staging</answer>");
        expect(connection.request).toHaveBeenCalledWith(methods.client.elicitation.create, {
          mode: "form",
          sessionId: session.sessionId,
          message: "Which environment?",
          requestedSchema: {
            type: "object",
            properties: {
              answer: {
                type: "string",
                title: "Answer",
                description: "Which environment?\nSuggested answers:\n- Staging\n- Production",
                minLength: 1,
              },
            },
            required: ["answer"],
          },
        }, { cancellationSignal: expect.any(AbortSignal) });
      });

      it.each(["answer", "cancel"] as const)("round-trips a follow-up over the SDK's serialized channel: %s", async outcome => {
        let agentInput: ReadableStreamDefaultController<Uint8Array> | undefined;
        let clientInput: ReadableStreamDefaultController<Uint8Array> | undefined;
        const agentMessages: string[] = [];
        const toAgent = new ReadableStream<Uint8Array>({ start(controller) { agentInput = controller; } });
        const toClient = new ReadableStream<Uint8Array>({ start(controller) { clientInput = controller; } });
        const agentOutput = new WritableStream<Uint8Array>({
          write(chunk) {
            agentMessages.push(new TextDecoder().decode(chunk));
            clientInput?.enqueue(chunk);
          },
        });
        const clientOutput = new WritableStream<Uint8Array>({ write(chunk) { agentInput?.enqueue(chunk); } });
        let wireAdapter: AutohandAcpAdapter | undefined;
        const wireAgent = new SdkAgentSideConnection(conn => {
          wireAdapter = new AutohandAcpAdapter(conn);
          return wireAdapter;
        }, ndJsonStream(agentOutput, toAgent));
        let peerFormRetired = false;
        const elicitation = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
          if (outcome === "answer") {
            return { action: "accept", content: { answer: "A typed client answer" } };
          }
          return new Promise<{ action: "cancel" }>(resolve => {
            signal.addEventListener("abort", () => {
              peerFormRetired = true;
              resolve({ action: "cancel" });
            }, { once: true });
          });
        });
        const wireClient = client()
          .onNotification(methods.client.session.update, async () => {})
          .onRequest(methods.client.elicitation.create, elicitation)
          .connect(ndJsonStream(clientOutput, toClient));
        try {
          await wireClient.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { elicitation: { form: {} } } });
          const session = await wireClient.agent.request(methods.agent.session.new, { cwd: "/workspace", mcpServers: [] });

          const answer = askFollowup("Which environment?", ["Staging", "Production"]);
          if (outcome === "cancel") {
            await vi.waitFor(() => expect(elicitation).toHaveBeenCalledOnce());
            await wireClient.agent.notify(methods.agent.session.cancel, { sessionId: session.sessionId });
            await expect(answer).resolves.toContain("User cancelled this question");
            await vi.waitFor(() => expect(peerFormRetired).toBe(true), { timeout: 300, interval: 10 });
            const messages = agentMessages.join("").trim().split("\n").map(line => JSON.parse(line));
            const request = messages.find(message => message.method === methods.client.elicitation.create);
            expect(messages).toContainEqual(expect.objectContaining({
              method: methods.protocol.cancelRequest, params: { requestId: request?.id },
            }));
            await expect(wireClient.agent.request(methods.agent.session.list, {})).resolves.toMatchObject({ sessions: [] });
            expect(wireClient.signal.aborted).toBe(false);
            expect(wireAgent.signal.aborted).toBe(false);
          } else {
            await expect(answer).resolves.toBe("<answer>A typed client answer</answer>");
          }
          expect(elicitation).toHaveBeenCalledWith(expect.objectContaining({
            params: expect.objectContaining({ sessionId: session.sessionId, mode: "form" }),
          }));
          expect(agentMessages.join("")).toContain('"method":"elicitation/create"');
        } finally {
          await wireAdapter?.dispose();
          agentInput?.close();
          clientInput?.close();
          wireClient.close();
          await Promise.all([wireAgent.closed, wireClient.closed]);
        }
      });

      it("preserves free-text answers returned by the client", async () => {
        vi.mocked(connection.request).mockResolvedValue({ action: "accept", content: { answer: "Use the local sandbox" } });
        await createElicitingSession();

        await expect(askFollowup("Which environment?", ["Staging", "Production"]))
          .resolves.toBe("<answer>Use the local sandbox</answer>");
      });

      it("omits enum constraints for open questions", async () => {
        vi.mocked(connection.request).mockResolvedValue({ action: "accept", content: { answer: "The API times out" } });
        await createElicitingSession();

        await expect(askFollowup("What failed?"))
          .resolves.toBe("<answer>The API times out</answer>");
        expect(connection.request).toHaveBeenCalledWith(methods.client.elicitation.create, expect.objectContaining({
          requestedSchema: expect.objectContaining({
            properties: {
              answer: { type: "string", title: "Answer", description: "What failed?", minLength: 1 },
            },
          }),
        }), { cancellationSignal: expect.any(AbortSignal) });
      });

      it.each([{}, { elicitation: { url: {} } }])("keeps unsupported clients unanswered without attempting elicitation: %j", async clientCapabilities => {
        await adapter.initialize(makeInitRequest({ clientCapabilities }));
        await adapter.newSession(makeNewSessionRequest());

        await expect(askFollowup()).resolves.toMatch(/^<unanswered>/);
        expect(mockAgent.setFollowupQuestionCallback).not.toHaveBeenCalled();
        expect(connection.request).not.toHaveBeenCalled();
      });

      it.each(["decline", "cancel"] as const)("maps client %s to question cancellation", async action => {
        vi.mocked(connection.request).mockResolvedValue({ action });
        await createElicitingSession();

        await expect(askFollowup()).resolves.toContain("User cancelled this question");
      });

      it.each([
        { action: "accept" },
        { action: "accept", content: { answer: " " } },
        { action: "accept", content: { answer: true } },
        { action: "future_action" },
      ])("does not invent an answer from an unusable client response: %j", async response => {
        vi.mocked(connection.request).mockResolvedValue(response);
        await createElicitingSession();

        await expect(askFollowup()).resolves.toMatch(/^<unanswered>/);
      });

      it("keeps a transport failure distinct from user cancellation", async () => {
        vi.mocked(connection.request).mockRejectedValue(new Error("Transport closed"));
        await createElicitingSession();

        await expect(askFollowup()).resolves.toMatch(/^<unanswered>/);
      });

      it("ends a cancelled session question without waiting for or accepting a late client answer", async () => {
        let answer: ((value: { action: "accept"; content: { answer: string } }) => void) | undefined;
        vi.mocked(connection.request).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
        const session = await createElicitingSession();
        const result = askFollowup();
        let settled = false;
        void result.then(() => { settled = true; });
        await vi.waitFor(() => expect(connection.request).toHaveBeenCalledOnce());
        try {
          await adapter.cancel({ sessionId: session.sessionId });
          await vi.waitFor(() => expect(settled).toBe(true), { timeout: 200, interval: 10 });
          await expect(result).resolves.toContain("User cancelled this question");
        } finally {
          answer?.({ action: "accept", content: { answer: "Production" } });
        }
      });

      it.each(["loadSession", "resumeSession"] as const)("does not let a retired callback question the replacement %s", async method => {
        const session = await createElicitingSession();
        const oldCallback = mockAgent.setFollowupQuestionCallback.mock.calls.at(-1)?.[0];
        await adapter[method]({ sessionId: session.sessionId, cwd: "/workspace", mcpServers: [] });

        await expect(oldCallback("A stale question")).resolves.toBeNull();
        expect(connection.request).not.toHaveBeenCalled();
      });

      it.each(["loadSession", "resumeSession", "dispose", "shutdown"] as const)("releases an outstanding question when %s retires its session", async method => {
        let reply: ((value: { action: "accept"; content: { answer: string } }) => void) | undefined;
        vi.mocked(connection.request).mockImplementation(() => new Promise(resolve => { reply = resolve; }));
        const session = await createElicitingSession();
        const question = askFollowup();
        let settled = false;
        void question.then(() => { settled = true; });
        await vi.waitFor(() => expect(connection.request).toHaveBeenCalledOnce());
        try {
          if (method === "loadSession" || method === "resumeSession") {
            await adapter[method]({ sessionId: session.sessionId, cwd: "/workspace", mcpServers: [] });
          } else {
            await adapter[method]();
          }
          await vi.waitFor(() => expect(settled).toBe(true), { timeout: 200, interval: 10 });
          await expect(question).resolves.toContain("User cancelled this question");
        } finally {
          reply?.({ action: "accept", content: { answer: "A stale answer" } });
        }
      });
    });

    it("uses original workspace when worktree option is not enabled", async () => {
      await adapter.newSession(makeNewSessionRequest());

      expect(mockPrepareSessionWorktree).not.toHaveBeenCalled();
      expect(mockFileActionManager).toHaveBeenCalledWith("/workspace");
    });

    it("creates and uses a worktree when CLI worktree option is enabled", async () => {
      adapter = new AutohandAcpAdapter(connection, { worktree: true });
      await adapter.initialize(makeInitRequest());

      await adapter.newSession(makeNewSessionRequest());

      expect(mockPrepareSessionWorktree).toHaveBeenCalledWith({
        cwd: "/workspace",
        worktree: true,
        mode: "acp",
      });
      expect(mockFileActionManager).toHaveBeenCalledWith("/workspace-worktree");
    });

    it.each(['dispose', 'shutdown'] as const)('safely cleans up worktrees after ACP %s releases agents', async method => {
      const { cleanupSessionWorktree } = await import('../../../src/utils/sessionWorktree.js');
      adapter = new AutohandAcpAdapter(connection, { worktree: true });
      await adapter.initialize(makeInitRequest());
      await adapter.newSession(makeNewSessionRequest());
      await adapter[method]();
      expect(cleanupSessionWorktree).toHaveBeenCalledOnce();
      expect(cleanupSessionWorktree).toHaveBeenCalledWith(mockPrepareSessionWorktree.mock.results[0].value);
      expect(mockAgent.shutdownRuntimeResources.mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(cleanupSessionWorktree).mock.invocationCallOrder[0]);
    });
  });

  // -------------------------------------------------------------------------
  // prompt()
  // -------------------------------------------------------------------------

  describe("prompt()", () => {
    let sessionId: string;

    beforeEach(async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());
      sessionId = session.sessionId;
    });

    it.each([true, false])("releases workflow skill hooks after a turn with success=%s", async (success) => {
      const release = vi.fn();
      const attach = vi.fn().mockReturnValue(release);
      mockAgent.getHookManager.mockReturnValue({ addScopedRuntimeHooks: attach, executeHooks: vi.fn().mockResolvedValue([]) });
      mockAgent.runInstruction.mockResolvedValueOnce(success);
      const result = adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Review" }], _meta: { autohandWorkflowSkillHooks: [{ event: "file-modified", skill: "testing", context: "Run tests." }] } });
      if (success) await expect(result).resolves.toMatchObject({ stopReason: "end_turn" });
      else await expect(result).rejects.toThrow();
      expect(attach).toHaveBeenCalledTimes(1);
      expect(attach.mock.calls[0]?.[0]?.[0]?.event).toBe("file-modified");
      expect(release).toHaveBeenCalledTimes(1);
    });

    it("handles empty instruction (returns end_turn)", async () => {
      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "   " }],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.runInstruction).not.toHaveBeenCalled();
    });

    it("handles empty prompt array (returns end_turn)", async () => {
      const result = await adapter.prompt({
        sessionId,
        prompt: [],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.runInstruction).not.toHaveBeenCalled();
    });

    it("handles slash commands", async () => {
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      mockAgent.handleSlashCommand.mockResolvedValue("Help output here");

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "/help" }],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.isSlashCommand).toHaveBeenCalledWith("/help");
      expect(mockAgent.handleSlashCommand).toHaveBeenCalledWith("/help", [], "acp");
      expect(connection.sessionUpdate).toHaveBeenCalled();
    });

    it("executes native workflow goals through the durable runner with preserved context", async () => {
      goalExecution.run.mockImplementationOnce(async options => {
        await options.runTurn("Durable goal continuation: " + options.instruction);
      });
      const result = await adapter.prompt({ sessionId,
        prompt: [{ type: "text", text: "Previous step: preserved" }],
        _meta: { autohandWorkflowExecution: { type: "goal", executionId: "run:node" } },
      });
      expect(result.stopReason).toBe("end_turn");
      expect(goalExecution.run).toHaveBeenCalledWith(expect.objectContaining({
        executionId: "run:node", instruction: "Previous step: preserved", sessionId,
      }));
      expect(mockAgent.runInstruction).toHaveBeenCalledWith("Durable goal continuation: Previous step: preserved", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it("runs explicit workflow review with host context and scoped hooks", async () => {
      const release = vi.fn();
      const hookManager = { executeHooks: vi.fn().mockResolvedValue([]), addScopedRuntimeHooks: vi.fn().mockReturnValue(release) };
      mockAgent.getHookManager.mockReturnValue(hookManager);
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      const result = await adapter.prompt({ sessionId,
        prompt: [{ type: "text", text: "Host context and preceding findings: KEEP_CONTEXT_42" }],
        _meta: {
          autohandWorkflowExecution: { type: "review", arguments: "changes --focus cancellation" },
          autohandWorkflowSkillHooks: [{ event: "pre-prompt", skill: "testing", context: "Read existing tests." }],
        },
      });
      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.runInstruction.mock.calls[0]?.[0]).toContain("# Autohand Review invocation");
      expect(mockAgent.runInstruction.mock.calls[0]?.[0]).toContain("KEEP_CONTEXT_42");
      expect(hookManager.executeHooks.mock.calls.map(([event]) => event)).toContain("review:completed");
      expect(hookManager.addScopedRuntimeHooks).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it("rejects failed native reviews instead of returning a successful stop reason", async () => {
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      mockAgent.runInstruction.mockRejectedValueOnce(new Error("Review engine failed"));
      await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Workflow context" }], _meta: { autohandWorkflowExecution: { type: "review", arguments: "changes" } } })).rejects.toThrow();
    });

    it("does not report review help as a completed workflow step", async () => {
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Workflow context" }], _meta: { autohandWorkflowExecution: { type: "review", arguments: "--help" } } })).rejects.toThrow();
      expect(mockAgent.runInstruction).not.toHaveBeenCalled();
    });

    it.each(["   ", "/help"])("rejects invalid workflow metadata before handling %s", async text => {
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text }], _meta: { autohandWorkflowExecution: { type: "unknown" } } })).rejects.toThrow();
      expect(mockAgent.runInstruction).not.toHaveBeenCalled();
      expect(mockAgent.handleSlashCommand).not.toHaveBeenCalled();
    });

    it("executes /review through the model and review lifecycle", async () => {
      const hookManager = {
        executeHooks: vi.fn().mockResolvedValue([]),
      };
      mockAgent.getHookManager.mockReturnValue(hookManager);
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{
          type: "text",
          text: "/review architecture packages/api --audience technical",
        }],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.handleSlashCommand).not.toHaveBeenCalled();
      expect(mockAgent.trackCommandUsage).toHaveBeenCalledWith({
        command: "/review",
        subcommand: "architecture",
        surface: "acp",
      });
      expect(mockAgent.runInstruction).toHaveBeenCalledWith(
        expect.stringContaining("# Autohand Review invocation"),
        { signal: expect.any(AbortSignal), hookInstruction: '/review architecture packages/api --audience technical', specialistPreparation: 'skip', environmentBootstrap: 'skip', qualityPipeline: 'agent-managed' },
      );
      expect(mockAgent.runInstruction.mock.calls[0]?.[0]).toContain(
        '"kind": "architecture"',
      );
      expect(hookManager.executeHooks.mock.calls.map(([event]) => event)).toEqual([
        "review:start",
        "review:completed",
        "review:end",
        "stop",
      ]);
      expect(mockAgent.getPermissionManager().setMode.mock.calls).toEqual([
        ["restricted"],
        ["external"],
      ]);
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.reviewStart",
        expect.objectContaining({
          event: "review:start",
          kind: "architecture",
          surface: "acp",
          status: "running",
        }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.reviewCompleted",
        expect.objectContaining({ event: "review:completed", success: true }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.reviewEnd",
        expect.objectContaining({ event: "review:end", status: "completed" }),
      );
      expect(connection.extNotification).toHaveBeenCalledWith(
        "autohand.hook.prePrompt",
        expect.objectContaining({
          instruction: "/review architecture packages/api --audience technical",
        }),
      );
    });

    it("calls agent.runInstruction for regular prompts", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockResolvedValue(true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Add unit tests for the auth module" }],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.runInstruction).toHaveBeenCalledWith(
        "Add unit tests for the auth module",
        { signal: expect.any(AbortSignal) },
      );
    });

    it("lets a cloud host delegate dependency setup to the agent without changing permissions", async () => {
      await adapter.initialize(makeInitRequest({
        clientCapabilities: { _meta: { autohandWorkspaceSetup: 'agent-managed' } },
      }));
      await adapter.prompt({ sessionId, prompt: [{ type: 'text', text: 'Update README.md' }] });
      expect(mockAgent.runInstruction).toHaveBeenCalledWith('Update README.md', {
        signal: expect.any(AbortSignal), environmentBootstrap: 'skip', qualityPipeline: 'agent-managed',
      });
      expect(mockAgent.applyAcpMode).not.toHaveBeenCalledWith('yolo');
    });

    it("rejects a failed instruction instead of returning a successful empty turn", async () => {
      mockAgent.runInstruction.mockResolvedValue(false);
      await expect(adapter.prompt({
        sessionId, prompt: [{ type: 'text', text: 'Update README.md' }],
      })).rejects.toMatchObject({ code: -32603 });
    });

    describe("turn outcome", () => {
      const stopContext = (executeHooks: ReturnType<typeof vi.fn>) =>
        executeHooks.mock.calls.find(([event]) => event === "stop")?.[1] as Record<string, unknown>;
      const stopNotification = () => vi.mocked(connection.extNotification).mock.calls
        .find(([method]) => method === "autohand.hook.stop")?.[1] as Record<string, unknown>;
      let executeHooks: ReturnType<typeof vi.fn>;
      beforeEach(() => {
        executeHooks = vi.fn().mockResolvedValue([]);
        mockAgent.getHookManager.mockReturnValue({ executeHooks });
        vi.mocked(connection.extNotification).mockClear();
      });
      afterEach(() => {
        mockAgent.getHookManager.mockReset();
        delete (mockAgent as { getLastTurnOutcome?: unknown }).getLastTurnOutcome;
      });

      it("ends an interrupted turn as cancelled, not as an internal error, and tells stop hooks so", async () => {
        // The agent can be interrupted without a session/cancel notification (a peer, a
        // shutdown, its own cancel path). That used to reject the prompt with -32603.
        mockAgent.runInstruction.mockResolvedValue(false);
        Object.assign(mockAgent, { getLastTurnOutcome: vi.fn(() => "interrupted") });

        await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Update README.md" }] }))
          .resolves.toEqual({ stopReason: "cancelled" });

        expect(stopContext(executeHooks)).toMatchObject({ turnOutcome: "interrupted" });
        expect(stopContext(executeHooks)).not.toHaveProperty("success");
        expect(stopNotification()).toMatchObject({ outcome: "interrupted" });
      });

      it("reports a client cancellation as interrupted", async () => {
        mockAgent.runInstruction.mockImplementation(async () => {
          await adapter.cancel({ sessionId });
          return false;
        });

        await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Update README.md" }] }))
          .resolves.toEqual({ stopReason: "cancelled" });
        expect(stopNotification()).toMatchObject({ outcome: "interrupted" });
      });

      it("ends a turn that awaits its review normally and tells stop hooks it needs review", async () => {
        mockAgent.runInstruction.mockResolvedValue(false);
        Object.assign(mockAgent, { getLastTurnOutcome: vi.fn(() => "needs_review") });

        await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Update README.md" }] }))
          .resolves.toEqual({ stopReason: "end_turn" });
        expect(stopContext(executeHooks)).toMatchObject({ turnOutcome: "needs_review" });
        expect(stopContext(executeHooks)).not.toHaveProperty("success");
        expect(stopNotification()).toMatchObject({ outcome: "needs_review" });
      });

      it("still rejects a turn that failed and reports it as failed", async () => {
        mockAgent.runInstruction.mockResolvedValue(false);
        Object.assign(mockAgent, { getLastTurnOutcome: vi.fn(() => "failed") });

        await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Update README.md" }] }))
          .rejects.toMatchObject({ code: -32603 });
        expect(stopContext(executeHooks)).toMatchObject({ turnOutcome: "failed", success: false });
        expect(stopNotification()).toMatchObject({ outcome: "failed" });
      });

      it("reports a finished turn as completed", async () => {
        mockAgent.runInstruction.mockResolvedValue(true);

        await expect(adapter.prompt({ sessionId, prompt: [{ type: "text", text: "Update README.md" }] }))
          .resolves.toEqual({ stopReason: "end_turn" });
        expect(stopContext(executeHooks)).toMatchObject({ turnOutcome: "completed", success: true });
        expect(stopNotification()).toMatchObject({ outcome: "completed" });
      });
    });

    it("keeps adjacent ACP text blocks separated", async () => {
      await adapter.prompt({
        sessionId,
        prompt: [
          { type: "text", text: "<autohand_host_context>policy</autohand_host_context>" },
          { type: "text", text: "Fix the ACP reload path." },
        ],
      });

      expect(mockAgent.runInstruction).toHaveBeenCalledWith(
        "<autohand_host_context>policy</autohand_host_context>\nFix the ACP reload path.",
        { signal: expect.any(AbortSignal) },
      );
    });

    it("forwards ACP image blocks to the agent's multimodal input", async () => {
      const imageBytes = Buffer.from("test-image-bytes");

      const result = await adapter.prompt({
        sessionId,
        prompt: [
          {
            type: "image",
            data: imageBytes.toString("base64"),
            mimeType: "image/png",
          },
        ],
      });

      expect(result.stopReason).toBe("end_turn");
      expect(mockImageManager.clear).toHaveBeenCalledTimes(1);
      expect(mockImageManager.add).toHaveBeenCalledWith(
        imageBytes,
        "image/png",
      );
      expect(mockAgent.runInstruction).toHaveBeenCalledWith("[Image #1]", {
        signal: expect.any(AbortSignal),
      });
    });

    it("includes embedded ACP text resource contents in the agent instruction", async () => {
      const result = await adapter.prompt({
        sessionId,
        prompt: [
          {
            type: "resource",
            resource: {
              uri: "file:///workspace/CONTEXT.md",
              mimeType: "text/markdown",
              text: "Use the persisted ACP session contract.",
            },
          },
        ],
      });

      expect(result.stopReason).toBe("end_turn");
      expect(mockAgent.runInstruction).toHaveBeenCalledWith(
        "[Resource: file:///workspace/CONTEXT.md]\nUse the persisted ACP session contract.",
        { signal: expect.any(AbortSignal) },
      );
    });

    it("executes configured stop hooks after an ACP turn", async () => {
      const executeHooks = vi.fn().mockResolvedValue([]);
      mockAgent.getHookManager.mockReturnValue({ executeHooks });
      await adapter.prompt({ sessionId, prompt: [{ type: "text", text: "hello" }] });
      expect(executeHooks).toHaveBeenCalledWith('stop', expect.objectContaining({ sessionId }), { signal: expect.any(AbortSignal) });
    });

    it("throws for invalid session ID", async () => {
      await expect(
        adapter.prompt({
          sessionId: "nonexistent-session",
          prompt: [{ type: "text", text: "hello" }],
        } as any),
      ).rejects.toThrow();
    });

    it("handles runInstruction errors gracefully", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockRejectedValue(
        new Error("LLM request failed"),
      );

      // Suppress stderr
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Do something" }],
      } as any);

      expect(result.stopReason).toBe("end_turn");
      expect(connection.sessionUpdate).toHaveBeenCalled();

      stderrSpy.mockRestore();
    });

    it("classifies ApiError and passes error code to sessionUpdate", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockRejectedValue(
        new ApiError(
          "Model xyz not found",
          "model_not_found",
          404,
          false,
          undefined,
          "Model xyz not found",
        ),
      );

      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Do something" }],
      } as any);

      expect(result.stopReason).toBe("end_turn");

      // Verify the sessionUpdate includes the classified error code
      const updateCalls = connection.sessionUpdate.mock.calls;
      const errorUpdate = updateCalls.find((call: any[]) =>
        call[0]?.update?.content?.text?.includes("model_not_found"),
      );
      expect(errorUpdate).toBeDefined();

      stderrSpy.mockRestore();
    });

    it("classifies string errors via heuristic and passes error code to sessionUpdate", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockRejectedValue(
        new Error("Authentication failed: Invalid API key"),
      );

      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Do something" }],
      } as any);

      expect(result.stopReason).toBe("end_turn");

      // Verify stderr includes error code classification
      const stderrCalls = stderrSpy.mock.calls.map((c: any[]) => String(c[0]));
      const hasClassifiedError = stderrCalls.some(
        (msg: string) => msg.includes("(") && msg.includes(")"),
      );
      expect(hasClassifiedError).toBe(true);

      stderrSpy.mockRestore();
    });

    it("still returns cancelled when prompt is cancelled even if error occurs", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      // Simulate an error that occurs after cancellation
      mockAgent.runInstruction.mockImplementation(async () => {
        // Cancel the session during execution
        await adapter.cancel({ sessionId });
        throw new ApiError("Request cancelled.", "cancelled", 0, false);
      });

      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Do something" }],
      } as any);

      // Cancellation should take priority
      expect(result.stopReason).toBe("cancelled");

      stderrSpy.mockRestore();
    });

    it("returns cancelled stopReason when prompt is cancelled while instruction is in flight", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      let instructionSignal: AbortSignal | undefined;
      mockAgent.runInstruction.mockImplementation((_instruction, options) => {
        instructionSignal = options?.signal;
        return new Promise((resolve) => {
          options?.signal?.addEventListener('abort', () => resolve(false), { once: true });
        });
      });

      const promptPromise = adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Run a long task" }],
      } as any);

      await new Promise((resolve) => setTimeout(resolve, 10));
      await adapter.cancel({ sessionId });

      const result = await promptPromise;
      expect(result.stopReason).toBe("cancelled");
      expect(instructionSignal?.aborted).toBe(true);
      expect(mockAgent.cancelCurrentInstruction).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // cancel()
  // -------------------------------------------------------------------------

  describe("cancel()", () => {
    it("aborts the session and forwards cancellation to the active agent", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      // cancel() should complete without error
      await adapter.cancel({ sessionId: session.sessionId });
      expect(mockAgent.cancelCurrentInstruction).toHaveBeenCalledTimes(1);
    });

    it("does nothing for non-existent session", async () => {
      await adapter.initialize(makeInitRequest());

      // Should not throw for a session that does not exist
      await adapter.cancel({ sessionId: "nonexistent" });
    });

    describe("with overlapping prompts on one session", () => {
      let sessionId: string;
      const signals: AbortSignal[] = [];
      const releases: Array<(success: boolean) => void> = [];
      const text = (value: string) => ({ sessionId, prompt: [{ type: "text" as const, text: value }] });

      beforeEach(async () => {
        signals.length = 0;
        releases.length = 0;
        mockAgent.runInstruction.mockImplementation((_instruction, options) => {
          if (options?.signal) signals.push(options.signal);
          return new Promise<boolean>((resolve) => releases.push(resolve));
        });
        await adapter.initialize(makeInitRequest());
        ({ sessionId } = await adapter.newSession(makeNewSessionRequest()));
      });

      it("keeps the first prompt cancellable after a second prompt is queued behind it", async () => {
        const first = adapter.prompt(text("first"));
        const second = adapter.prompt(text("second"));
        await vi.waitFor(() => expect(signals).toHaveLength(2));

        await adapter.cancel({ sessionId });

        expect(signals[0]?.aborted).toBe(true);
        expect(signals[1]?.aborted).toBe(true);
        releases.forEach((release) => release(false));
        await expect(first).resolves.toEqual({ stopReason: "cancelled" });
        await expect(second).resolves.toEqual({ stopReason: "cancelled" });
      });

      it("still reports a cancelled prompt as cancelled when the next prompt arrives before it settles", async () => {
        const first = adapter.prompt(text("first"));
        await vi.waitFor(() => expect(signals).toHaveLength(1));
        await adapter.cancel({ sessionId });
        const second = adapter.prompt(text("second"));
        await vi.waitFor(() => expect(signals).toHaveLength(2));

        expect(signals[1]?.aborted).toBe(false);
        releases[0]?.(false);
        await expect(first).resolves.toEqual({ stopReason: "cancelled" });
        releases[1]?.(true);
        await expect(second).resolves.toEqual({ stopReason: "end_turn" });
      });

      it("does not let a prompt that started after a cancel inherit it", async () => {
        const first = adapter.prompt(text("first"));
        await vi.waitFor(() => expect(signals).toHaveLength(1));
        await adapter.cancel({ sessionId });
        releases[0]?.(false);
        await first;

        const second = adapter.prompt(text("second"));
        await vi.waitFor(() => expect(signals).toHaveLength(2));
        expect(signals[1]?.aborted).toBe(false);
        releases[1]?.(false);
        await expect(second).rejects.toThrow();
      });
    });

    it("cancels an outstanding out-of-turn question without silencing the next one", async () => {
      let reply: ((value: { action: "accept"; content: { answer: string } }) => void) | undefined;
      vi.mocked(connection.request).mockImplementation(() => new Promise(resolve => { reply = resolve as typeof reply; }));
      await adapter.initialize(makeInitRequest({ clientCapabilities: { elicitation: { form: {} } } }));
      const { sessionId } = await adapter.newSession(makeNewSessionRequest());
      const ask = mockAgent.setFollowupQuestionCallback.mock.calls.at(-1)?.[0] as (question: string) => Promise<string | null | undefined>;

      const first = ask("Which environment?");
      await vi.waitFor(() => expect(connection.request).toHaveBeenCalledTimes(1));
      await adapter.cancel({ sessionId });
      await expect(first).resolves.toBeNull();

      const second = ask("Which region?");
      await vi.waitFor(() => expect(connection.request).toHaveBeenCalledTimes(2));
      reply?.({ action: "accept", content: { answer: "Sydney" } });
      await expect(second).resolves.toBe("Sydney");
    });
  });

  // -------------------------------------------------------------------------
  // unstable_resumeSession()
  // -------------------------------------------------------------------------

  describe("unstable_resumeSession()", () => {
    it("loads session history into conversation context", async () => {
      await adapter.initialize(makeInitRequest());
      mockSessionManager.loadSession.mockResolvedValue({
        metadata: {
          model: "openai/gpt-4o",
          projectPath: "/workspace",
        },
        getMessages: () => [
          {
            role: "system",
            content: "System note",
            timestamp: "2025-01-01T00:00:00Z",
          },
          { role: "user", content: "hello", timestamp: "2025-01-01T00:00:01Z" },
          {
            role: "assistant",
            content: "hi",
            timestamp: "2025-01-01T00:00:02Z",
          },
        ],
      });

      const response = await adapter.resumeSession({
        sessionId: "session-123",
        cwd: "/workspace",
      } as any);

      expect(mockSessionManager.loadSession).toHaveBeenCalledWith(
        "session-123",
      );
      expect(response.models?.currentModelId).toBe("openai/gpt-4o");
      expect(
        response.configOptions?.find((option) => option.id === "model")
          ?.currentValue,
      ).toBe("openai/gpt-4o");
      expect(mockAgent.applyAcpModel).toHaveBeenCalledWith("openai/gpt-4o");
      expect(mockConversation.addSystemNote).toHaveBeenCalledWith(
        "System note",
      );
      expect(mockConversation.addMessage).toHaveBeenCalledTimes(2);
    });

    it("connects ACP-provided MCP servers when resuming a session", async () => {
      await adapter.initialize(makeInitRequest());

      await adapter.unstable_resumeSession({
        sessionId: "session-123",
        cwd: "/workspace",
        mcpServers: [
          {
            type: "sse",
            name: "remote-sse",
            url: "https://mcp.example/sse",
            headers: [{ name: "X-Test", value: "1" }],
          },
        ],
      } as any);

      expect(mockAgent.connectAcpMcpServers).toHaveBeenCalledWith([
        {
          name: "remote-sse",
          transport: "sse",
          url: "https://mcp.example/sse",
          headers: { "X-Test": "1" },
          autoConnect: true,
        },
      ]);
    });

    it("throws invalid params when session cannot be resumed", async () => {
      await adapter.initialize(makeInitRequest());
      mockSessionManager.loadSession.mockRejectedValue(
        new Error("Session not found"),
      );

      await expect(
        adapter.unstable_resumeSession({
          sessionId: "missing-session",
          cwd: "/workspace",
        } as any),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // unstable_forkSession()
  // -------------------------------------------------------------------------

  describe("unstable_forkSession()", () => {
    it("forks persisted history into the requested workspace and forwards MCP servers", async () => {
      await adapter.initialize(makeInitRequest());
      const source = await adapter.newSession(makeNewSessionRequest());
      const forkedSession = {
        metadata: {
          sessionId: "persisted-fork-456",
          model: "your-modelcard-id-here",
          projectPath: "/fork-workspace",
        },
        getMessages: () => [],
      };
      mockPersistentSessionManager.branchSession.mockResolvedValue(forkedSession);
      mockSessionManager.loadSession.mockResolvedValue(forkedSession);

      const response = await adapter.unstable_forkSession({
        sessionId: source.sessionId,
        cwd: "/fork-workspace",
        mcpServers: [
          {
            type: "http",
            name: "fork-mcp",
            url: "https://mcp.example/fork",
            headers: [],
          },
        ],
      });

      expect(mockPersistentSessionManager.branchSession).toHaveBeenCalledWith(
        source.sessionId,
        {
          type: "fork",
          projectPath: "/fork-workspace",
        },
      );
      expect(mockAgent.initializeForRPC).toHaveBeenLastCalledWith(
        undefined,
        "persisted-fork-456",
      );
      expect(mockAgent.connectAcpMcpServers).toHaveBeenLastCalledWith([
        {
          name: "fork-mcp",
          transport: "http",
          url: "https://mcp.example/fork",
          headers: {},
          autoConnect: true,
        },
      ]);
      expect(response.sessionId).toBe("persisted-fork-456");
    });
  });

  // -------------------------------------------------------------------------
  // loadSession()
  // -------------------------------------------------------------------------

  describe("loadSession()", () => {
    it("replays loaded messages through session updates", async () => {
      await adapter.initialize(makeInitRequest());
      mockSessionManager.loadSession.mockResolvedValue({
        metadata: {
          model: "your-modelcard-id-here",
          projectPath: "/workspace",
        },
        getMessages: () => [
          {
            role: "system",
            content: "System note",
            timestamp: "2025-01-01T00:00:00Z",
          },
          { role: "user", content: "hello", timestamp: "2025-01-01T00:00:01Z" },
          {
            role: "assistant",
            content: "hi",
            timestamp: "2025-01-01T00:00:02Z",
          },
          {
            role: "tool",
            content: "tool output",
            timestamp: "2025-01-01T00:00:03Z",
          },
        ],
      });

      const response = await adapter.loadSession({
        sessionId: "session-456",
        cwd: "/workspace",
        mcpServers: [],
      } as any);

      expect(response.modes?.currentModeId).toBeDefined();
      expect(connection.sessionUpdate).toHaveBeenCalled();
      const sessionUpdates = (connection.sessionUpdate as any).mock.calls.map(
        (call: any[]) => call[0]?.update?.sessionUpdate,
      );
      expect(sessionUpdates).toContain("user_message_chunk");
      expect(sessionUpdates).toContain("agent_message_chunk");
    });

    it("replays structured assistant thought payloads as thinking updates", async () => {
      await adapter.initialize(makeInitRequest());
      mockSessionManager.loadSession.mockResolvedValue({
        metadata: {
          model: "your-modelcard-id-here",
          projectPath: "/workspace",
        },
        getMessages: () => [
          { role: "user", content: "hello", timestamp: "2025-01-01T00:00:01Z" },
          {
            role: "assistant",
            content: JSON.stringify({
              thought: "The user is asking a casual question about my capabilities.",
            }),
            timestamp: "2025-01-01T00:00:02Z",
          },
          {
            role: "assistant",
            content: JSON.stringify({
              thought: "I should answer directly.",
              finalResponse: "I can help with code, debugging, and planning.",
            }),
            timestamp: "2025-01-01T00:00:03Z",
          },
        ],
      });

      await adapter.loadSession({
        sessionId: "session-structured-thought",
        cwd: "/workspace",
        mcpServers: [],
      } as any);

      const emittedUpdates = connection.sessionUpdate.mock.calls.map(
        (call) => call[0]?.update,
      );
      expect(emittedUpdates).toContainEqual({
        sessionUpdate: "agent_thought_chunk",
        content: {
          type: "text",
          text: "The user is asking a casual question about my capabilities.",
        },
      });
      expect(emittedUpdates).toContainEqual({
        sessionUpdate: "agent_thought_chunk",
        content: {
          type: "text",
          text: "I should answer directly.",
        },
      });
      expect(emittedUpdates).toContainEqual({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "I can help with code, debugging, and planning.",
        },
      });
      expect(emittedUpdates).not.toContainEqual({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: expect.stringContaining('"thought"'),
        },
      });
    });

    it("connects ACP-provided MCP servers when loading a session", async () => {
      await adapter.initialize(makeInitRequest());

      await adapter.loadSession({
        sessionId: "session-456",
        cwd: "/workspace",
        mcpServers: [
          {
            type: "http",
            name: "remote-http",
            url: "https://mcp.example/http",
            headers: [],
          },
        ],
      } as any);

      expect(mockAgent.connectAcpMcpServers).toHaveBeenCalledWith([
        {
          name: "remote-http",
          transport: "http",
          url: "https://mcp.example/http",
          headers: {},
          autoConnect: true,
        },
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // unstable_listSessions()
  // -------------------------------------------------------------------------

  describe("unstable_listSessions()", () => {
    it("supports cursor pagination", async () => {
      const sessions = Array.from({ length: 75 }, (_, index) => ({
        sessionId: `session-${index + 1}`,
        projectPath: "/workspace",
        summary: `Session ${index + 1}`,
        createdAt: new Date(2025, 0, 1).toISOString(),
        lastActiveAt: new Date(2025, 0, 2).toISOString(),
      }));
      mockPersistentSessionManager.listSessions.mockResolvedValue(sessions);

      const firstPage = await adapter.listSessions({} as any);
      expect(firstPage.sessions).toHaveLength(50);
      expect(firstPage.nextCursor).toBe("50");

      const secondPage = await adapter.unstable_listSessions({
        cursor: firstPage.nextCursor,
      } as any);
      expect(secondPage.sessions).toHaveLength(25);
      expect(secondPage.nextCursor).toBeUndefined();
      expect(secondPage.sessions[0].sessionId).toBe("session-51");
    });

    it("filters sessions by cwd when provided", async () => {
      mockPersistentSessionManager.listSessions.mockResolvedValue([
        {
          sessionId: "a",
          projectPath: "/workspace/a",
          summary: "A",
          createdAt: new Date(2025, 0, 1).toISOString(),
          lastActiveAt: new Date(2025, 0, 2).toISOString(),
        },
        {
          sessionId: "b",
          projectPath: "/workspace/b",
          summary: "B",
          createdAt: new Date(2025, 0, 1).toISOString(),
          lastActiveAt: new Date(2025, 0, 2).toISOString(),
        },
      ]);

      const result = await adapter.unstable_listSessions({
        cwd: "/workspace/a",
      } as any);
      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0].sessionId).toBe("a");
      expect(result.sessions[0].cwd).toBe("/workspace/a");
    });

    it("returns empty sessions when cursor is invalid", async () => {
      mockPersistentSessionManager.listSessions.mockResolvedValue([
        {
          sessionId: "a",
          projectPath: "/workspace/a",
          summary: "A",
          createdAt: new Date(2025, 0, 1).toISOString(),
          lastActiveAt: new Date(2025, 0, 2).toISOString(),
        },
      ]);
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.unstable_listSessions({
        cursor: "invalid-cursor",
      } as any);
      expect(result.sessions).toEqual([]);

      stderrSpy.mockRestore();
    });
  });

  // -------------------------------------------------------------------------
  // setSessionMode()
  // -------------------------------------------------------------------------

  describe("setSessionMode()", () => {
    it("updates session mode", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      // Suppress stderr from mode change log
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.setSessionMode({
        sessionId: session.sessionId,
        modeId: "yolo",
      } as any);

      expect(result).toEqual({});
      expect(mockAgent.applyAcpMode).toHaveBeenCalledWith("yolo");
      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId: session.sessionId,
        update: {
          sessionUpdate: "current_mode_update",
          currentModeId: "yolo",
        },
      });

      stderrSpy.mockRestore();
    });

    it("throws for unsupported mode ids", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      await expect(
        adapter.setSessionMode({
          sessionId: session.sessionId,
          modeId: "unsupported-mode",
        } as any),
      ).rejects.toThrow();
    });

    it("throws for non-existent session", async () => {
      await adapter.initialize(makeInitRequest());

      await expect(
        adapter.setSessionMode({
          sessionId: "nonexistent",
          modeId: "yolo",
        } as any),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // unstable_setSessionModel()
  // -------------------------------------------------------------------------

  describe("unstable_setSessionModel()", () => {
    it("updates session model", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      // Suppress stderr from model change log
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.unstable_setSessionModel({
        sessionId: session.sessionId,
        modelId: "openai/gpt-5",
      } as any);

      expect(result).toEqual({});
      expect(mockAgent.applyAcpModel).toHaveBeenCalledWith("openai/gpt-5");

      const configResult = await adapter.setSessionConfigOption({
        sessionId: session.sessionId,
        configId: "thinking_level",
        value: "extended",
      });
      expect(
        configResult.configOptions.find((option) => option.id === "model")
          ?.currentValue,
      ).toBe("openai/gpt-5");

      stderrSpy.mockRestore();
    });

    it("throws for unsupported model ids", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      await expect(
        adapter.unstable_setSessionModel({
          sessionId: session.sessionId,
          modelId: "not-a-real-model",
        } as any),
      ).rejects.toThrow();
    });

    it("throws for non-existent session", async () => {
      await adapter.initialize(makeInitRequest());

      await expect(
        adapter.unstable_setSessionModel({
          sessionId: "nonexistent",
          modelId: "openai/gpt-4o",
        } as any),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // unstable_setSessionConfigOption()
  // -------------------------------------------------------------------------

  describe("unstable_setSessionConfigOption()", () => {
    it("replaces the reasoning control on standard and legacy model changes", async () => {
      config.provider = "autohandai";
      config.features = { autohand_inference: true };
      config.autohandai = { plan: "cloud", apiKey: "test", model: "moa", reasoningEffort: "xhigh" };
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
        data: ["moa", "gemini-4-argon", "fantail", "deepseek-v4-flash"].map(id => ({ id })),
      }));
      await adapter.initialize(makeInitRequest());
      const { sessionId } = await adapter.newSession(makeNewSessionRequest());
      const change = (configId: string, value: string) => adapter.setSessionConfigOption({ sessionId, configId, value });
      await change("auto_commit", "on");
      const gemini = await change("model", "gemini-4-argon");
      expect(gemini.configOptions.find(o => o.id === "reasoning_effort")).toMatchObject({
        currentValue: "high", options: [{ value: "low" }, { value: "medium" }, { value: "high" }],
      });
      expect(gemini.configOptions.find(o => o.id === "auto_commit")?.currentValue).toBe("on");
      const fantail = await adapter.extMethod("session/set_model", { sessionId, modelId: "fantail" });
      expect(fantail.configOptions).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: "reasoning_effort" })]));
      const deepseek = await change("model", "deepseek-v4-flash");
      expect(deepseek.configOptions.find(o => o.id === "reasoning_effort")?.currentValue).toBe("high");
      await change("reasoning_effort", "max");
      await expect(change("reasoning_effort", "medium")).rejects.toThrow();
    });

    it("applies model changes through the standard ACP model config option", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      const result = await adapter.setSessionConfigOption({
        sessionId: session.sessionId,
        configId: "model",
        value: "openai/gpt-5",
      });

      expect(mockAgent.applyAcpModel).toHaveBeenCalledWith("openai/gpt-5");
      expect(mockSessionManager.getCurrentSession().metadata.model).toBe(
        "openai/gpt-5",
      );
      expect(mockPersistedSessionSave).toHaveBeenCalledTimes(1);
      expect(mockAgent.applyAcpConfigOption).not.toHaveBeenCalledWith(
        "model",
        "openai/gpt-5",
      );
      expect(
        result.configOptions.find((option) => option.id === "model")
          ?.currentValue,
      ).toBe("openai/gpt-5");

      stderrSpy.mockRestore();
    });

    it("updates known config options and applies the change to the active agent", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      const result = await adapter.unstable_setSessionConfigOption({
        sessionId: session.sessionId,
        configId: "thinking_level",
        value: "extended",
      } as any);

      expect(mockAgent.applyAcpConfigOption).toHaveBeenCalledWith(
        "thinking_level",
        "extended",
      );
      expect(
        result.configOptions.find((opt: any) => opt.id === "thinking_level")
          ?.currentValue,
      ).toBe("extended");
    });

    it("throws for unknown config option ids", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      await expect(
        adapter.unstable_setSessionConfigOption({
          sessionId: session.sessionId,
          configId: "unknown_option",
          value: "on",
        } as any),
      ).rejects.toThrow();
    });

    it("throws for invalid option values", async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());

      await expect(
        adapter.unstable_setSessionConfigOption({
          sessionId: session.sessionId,
          configId: "thinking_level",
          value: "invalid",
        } as any),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Hook notification emission
  // -------------------------------------------------------------------------

  describe("hook notification emission", () => {
    let sessionId: string;

    beforeEach(async () => {
      await adapter.initialize(makeInitRequest());
      const session = await adapter.newSession(makeNewSessionRequest());
      sessionId = session.sessionId;
    });

    it("emits thinking output through the ACP thought chunk update", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];

      await outputListener({
        type: "thinking",
        thought: "I should inspect the current implementation.",
      });

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: {
            type: "text",
            text: "I should inspect the current implementation.",
          },
        },
      });
    });

    it("streams model deltas as ACP chunks and does not repeat text the final events already delivered", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({ type: "thought_delta", thought: "Considering " });
      await outputListener({ type: "thought_delta", thought: "the request." });
      await outputListener({ type: "message_delta", content: "hello " });
      await outputListener({ type: "message_delta", content: "world" });
      await outputListener({ type: "thinking", thought: "Considering the request.", streamed: true });
      await outputListener({ type: "message", content: "hello world", streamed: true });

      const updates = connection.sessionUpdate.mock.calls.map((call) => call[0]);
      expect(updates).toEqual([
        { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Considering " } } },
        { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "the request." } } },
        { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello " } } },
        { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } } },
      ]);
      const streamedText = updates
        .filter((call) => call.update.sessionUpdate === "agent_message_chunk")
        .map((call) => call.update.content.text)
        .join("");
      expect(streamedText).toBe("hello world");
    });

    it("still delivers a final message that never reached the client as deltas", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({ type: "message_delta", content: "" });
      await outputListener({ type: "message", content: "Full answer." });

      expect(connection.sessionUpdate).toHaveBeenCalledExactlyOnceWith({
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Full answer." } },
      });
    });

    it("maps live team tasks to ACP plan updates", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({
        type: "team_update",
        teamActivity: {
          team: {
            name: "release-readiness",
            createdAt: "2026-08-17T00:00:00.000Z",
            leadSessionId: "lead-1",
            status: "active",
            members: [{
              name: "planner",
              agentName: "repo-reader",
              pid: 42,
              status: "working",
            }],
          },
          tasks: [{
            id: "task-1",
            subject: "Plan the rollout",
            description: "Produce the implementation sequence.",
            status: "completed",
            owner: "planner",
            blockedBy: [],
            createdAt: "2026-08-17T00:00:01.000Z",
            completedAt: "2026-08-17T00:00:02.000Z",
          }],
        },
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: {
          sessionUpdate: "plan",
          entries: [{
            content: "Plan the rollout → planner",
            priority: "medium",
            status: "completed",
            _meta: {
              teamName: "release-readiness",
              taskId: "task-1",
              taskStatus: "completed",
              owner: "planner",
            },
          }],
          _meta: {
            teamName: "release-readiness",
            memberCount: 1,
          },
        },
      });
    });

    it.each([
      { taskStatus: "pending", planStatus: "pending", prefix: "" },
      { taskStatus: "in_progress", planStatus: "in_progress", prefix: "" },
      { taskStatus: "completed", planStatus: "completed", prefix: "" },
      { taskStatus: "failed", planStatus: "pending", prefix: "[failed] " },
      { taskStatus: "cancelled", planStatus: "pending", prefix: "[cancelled] " },
    ] as const)("preserves $taskStatus team tasks in ACP plan content and metadata", async ({ taskStatus, planStatus, prefix }) => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({
        type: "team_update",
        teamActivity: {
          team: {
            name: "release-readiness",
            createdAt: "2026-08-17T00:00:00.000Z",
            leadSessionId: "lead-1",
            status: "active",
            members: [],
          },
          tasks: [undefined, "planner"].map((owner, index) => ({
            id: `task-${index}`,
            subject: "Plan the rollout",
            description: "Produce the implementation sequence.",
            status: taskStatus,
            owner,
            blockedBy: [],
            createdAt: "2026-08-17T00:00:01.000Z",
          })),
        },
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(connection.sessionUpdate).toHaveBeenCalledExactlyOnceWith({
        sessionId,
        update: {
          sessionUpdate: "plan",
          entries: [undefined, "planner"].map((owner, index) => ({
            content: `${prefix}Plan the rollout${owner ? ` → ${owner}` : ""}`,
            priority: "medium",
            status: planStatus,
            _meta: {
              teamName: "release-readiness",
              taskId: `task-${index}`,
              taskStatus,
              ...(owner ? { owner } : {}),
            },
          })),
          _meta: {
            teamName: "release-readiness",
            memberCount: 0,
          },
        },
      });
    });

    it("maps successful todo_write tool_end updates to ACP plan updates", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      const todoOutput = JSON.stringify({
        tasks: [
          { title: "Inspect ACP adapter", status: "completed", priority: "high" },
          { title: "Emit plan updates for todo_write", status: "in_progress" },
          { title: "Run regression suite", status: "pending", priority: "low" },
        ],
        summary: "Updated task list: 33% complete (1/3)",
      });

      await outputListener({
        type: "tool_end",
        toolId: "todo-1",
        toolName: "todo_write",
        toolSuccess: true,
        toolOutput: todoOutput,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "todo-1",
          status: "completed",
          rawOutput: { output: todoOutput },
        },
      });
      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: {
          sessionUpdate: "plan",
          entries: [
            { content: "Inspect ACP adapter", priority: "high", status: "completed" },
            { content: "Emit plan updates for todo_write", priority: "medium", status: "in_progress" },
            { content: "Run regression suite", priority: "low", status: "pending" },
          ],
        },
      });
    });

    it("emits an empty ACP plan update when todo_write clears the task list", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({
        type: "tool_end",
        toolId: "todo-clear",
        toolName: "todo_write",
        toolSuccess: true,
        toolOutput: "Task list cleared (0 tasks)",
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: {
          sessionUpdate: "plan",
          entries: [],
        },
      });
    });

    it("does not emit an ACP plan update when todo_write fails or is skipped", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];
      connection.sessionUpdate.mockClear();

      await outputListener({
        type: "tool_end",
        toolId: "todo-fail",
        toolName: "todo_write",
        toolSuccess: false,
        toolError: "disk full",
      });
      await outputListener({
        type: "tool_end",
        toolId: "todo-skip",
        toolName: "todo_write",
        toolSuccess: true,
        toolOutput: "todo_write skipped: tasks must be an array",
      });
      await new Promise((resolve) => setImmediate(resolve));

      const planCalls = connection.sessionUpdate.mock.calls.filter(
        (call: Array<{ update?: { sessionUpdate?: string } }>) => call[0]?.update?.sessionUpdate === "plan",
      );
      expect(planCalls).toHaveLength(0);
    });

    it("emits sessionStart hook with startup type on newSession", async () => {
      // newSession already called in beforeEach — check that extNotification was called with sessionStart
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const sessionStartCall = extNotif.mock.calls.find(
        (call: any[]) => call[0] === "autohand.hook.sessionStart",
      );
      expect(sessionStartCall).toBeDefined();
      expect(sessionStartCall![1]).toMatchObject({
        sessionId: expect.any(String),
        sessionType: "startup",
        timestamp: expect.any(String),
      });
    });

    it("emits prePrompt and stop hooks during regular prompt execution", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockResolvedValue(true);

      await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Write tests" }],
      } as any);

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const methods = extNotif.mock.calls.map((call: any[]) => call[0]);
      expect(methods).toContain("autohand.hook.prePrompt");
      expect(methods).toContain("autohand.hook.stop");

      const prePromptCall = extNotif.mock.calls.find(
        (call: any[]) => call[0] === "autohand.hook.prePrompt",
      );
      expect(prePromptCall![1]).toMatchObject({
        sessionId,
        instruction: "Write tests",
        mentionedFiles: [],
      });
    });

    it("emits sessionError hook when prompt throws", async () => {
      mockAgent.isSlashCommand.mockReturnValue(false);
      mockAgent.runInstruction.mockRejectedValue(new Error("LLM failed"));
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "Do something" }],
      } as any);

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const errorCalls = extNotif.mock.calls.filter(
        (call: any[]) => call[0] === "autohand.hook.sessionError",
      );
      expect(errorCalls.length).toBeGreaterThanOrEqual(1);
      expect(errorCalls[0][1]).toMatchObject({
        sessionId,
        error: "LLM failed",
      });

      stderrSpy.mockRestore();
    });

    it("emits preTool and postTool hooks via handleAgentOutput", async () => {
      // Capture the output listener callback
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];

      // Simulate tool_start event
      await outputListener({
        type: "tool_start",
        toolId: "tool-123",
        toolName: "read_file",
        toolArgs: { path: "/foo/bar.ts" },
      });

      // Allow fire-and-forget hook emission to settle
      await new Promise((resolve) => setTimeout(resolve, 10));

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const preToolCall = extNotif.mock.calls.find(
        (call: any[]) => call[0] === "autohand.hook.preTool",
      );
      expect(preToolCall).toBeDefined();
      expect(preToolCall![1]).toMatchObject({
        sessionId,
        toolId: "tool-123",
        toolName: "read_file",
        args: { path: "/foo/bar.ts" },
      });

      // Simulate tool_end event
      await outputListener({
        type: "tool_end",
        toolId: "tool-123",
        toolName: "read_file",
        toolSuccess: true,
        toolOutput: "file contents",
      });

      // Allow fire-and-forget hook emission to settle
      await new Promise((resolve) => setTimeout(resolve, 10));

      const postToolCall = extNotif.mock.calls.find(
        (call: any[]) => call[0] === "autohand.hook.postTool",
      );
      expect(postToolCall).toBeDefined();
      expect(postToolCall![1]).toMatchObject({
        sessionId,
        toolId: "tool-123",
        toolName: "read_file",
        success: true,
        duration: expect.any(Number),
        output: "file contents",
      });
    });

    it("marks a tool call made by a script with its parent call, and leaves direct calls unmarked", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];

      await outputListener({ type: "tool_start", toolId: "script-1:0", toolName: "read_file", toolArgs: { path: "a.ts" }, parentToolId: "script-1" });
      await outputListener({ type: "tool_end", toolId: "script-1:0", toolName: "read_file", toolSuccess: true, toolOutput: "ok", parentToolId: "script-1" });
      await outputListener({ type: "tool_start", toolId: "direct-1", toolName: "read_file", toolArgs: { path: "b.ts" } });

      const updates = connection.sessionUpdate.mock.calls.map(([params]: [{ update: Record<string, unknown> }]) => params.update);
      const nested = updates.filter((update) => update.toolCallId === "script-1:0");
      expect(nested).toHaveLength(2);
      for (const update of nested) {
        expect(update._meta).toEqual({ autohand: { parentToolCallId: "script-1" } });
      }
      expect(updates.find((update) => update.toolCallId === "direct-1")).not.toHaveProperty("_meta");
    });

    it("maps runtime tool failures to failed ACP updates with readable details", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];

      await outputListener({
        type: "tool_end",
        toolId: "tool-failed",
        toolName: "run_command",
        toolSuccess: false,
        toolOutput: "partial stdout",
        toolError: "Command exited with code 12.",
      });

      expect(connection.sessionUpdate).toHaveBeenCalledWith({
        sessionId,
        update: expect.objectContaining({
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-failed",
          status: "failed",
          rawOutput: {
            output: "partial stdout",
            error: "Command exited with code 12.",
          },
        }),
      });

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const postToolCall = extNotif.mock.calls.find(
        (call: unknown[]) => call[0] === "autohand.hook.postTool"
          && (call[1] as { toolId?: string }).toolId === "tool-failed",
      );
      expect(postToolCall?.[1]).toMatchObject({
        success: false,
        output: "partial stdout",
      });
    });

    it("emits sessionError hook via handleAgentOutput error event", async () => {
      const outputListener = mockAgent.setOutputListener.mock.calls[0][0];

      await outputListener({
        type: "error",
        content: "Something went wrong",
      });

      // Allow fire-and-forget hook emission to settle
      await new Promise((resolve) => setTimeout(resolve, 10));

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const errorCall = extNotif.mock.calls.find(
        (call: any[]) => call[0] === "autohand.hook.sessionError",
      );
      expect(errorCall).toBeDefined();
      expect(errorCall![1]).toMatchObject({
        sessionId,
        error: "Something went wrong",
      });
    });

    it("does not crash when extNotification throws", async () => {
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      extNotif.mockRejectedValue(new Error("Transport error"));
      const stderrSpy = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);

      // Calling a hook method directly should not throw
      adapter.emitHookPreTool(sessionId, "tool-1", "read_file", {});

      // Give the async emitHookSafe time to settle
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Should have logged the error but not thrown
      expect(stderrSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to emit hook notification"),
      );

      stderrSpy.mockRestore();
    });

    it("does NOT emit hook notifications for slash commands", async () => {
      mockAgent.isSlashCommand.mockReturnValue(true);
      mockAgent.isSlashCommandSupported.mockReturnValue(true);
      mockAgent.handleSlashCommand.mockResolvedValue("Done");

      // Clear any notifications from session creation
      (connection.extNotification as ReturnType<typeof vi.fn>).mockClear();

      await adapter.prompt({
        sessionId,
        prompt: [{ type: "text", text: "/help" }],
      } as any);

      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      const hookMethods = extNotif.mock.calls
        .map((call: any[]) => call[0])
        .filter((method: string) => method.startsWith("autohand.hook."));

      // Slash commands should NOT emit prePrompt or stop hooks
      expect(hookMethods).not.toContain("autohand.hook.prePrompt");
      expect(hookMethods).not.toContain("autohand.hook.stop");
    });

    it("emits all 12 hook notification methods with correct method strings", () => {
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      extNotif.mockClear();

      adapter.emitHookPreTool(sessionId, "t1", "read_file", {});
      adapter.emitHookPostTool(sessionId, "t1", "read_file", true, 100);
      adapter.emitHookFileModified(sessionId, "/a.ts", "modify", "t1");
      adapter.emitHookPrePrompt(sessionId, "test", []);
      adapter.emitHookPostResponse(sessionId, 500, 3, 2000);
      adapter.emitHookSessionError(sessionId, "err");
      adapter.emitHookStop(sessionId, 500, 3, 2000);
      adapter.emitHookSessionStart(sessionId, "startup");
      adapter.emitHookSessionEnd(sessionId, "quit", 5000);
      adapter.emitHookSubagentStop(
        sessionId,
        "sa1",
        "sub",
        "worker",
        true,
        1000,
      );
      adapter.emitHookPermissionRequest(sessionId, "run_command", "/bin/rm");
      adapter.emitHookNotification(sessionId, "info", "hello");

      const methods = extNotif.mock.calls.map((call: any[]) => call[0]);
      expect(methods).toEqual([
        "autohand.hook.preTool",
        "autohand.hook.postTool",
        "autohand.hook.fileModified",
        "autohand.hook.prePrompt",
        "autohand.hook.postResponse",
        "autohand.hook.sessionError",
        "autohand.hook.stop",
        "autohand.hook.sessionStart",
        "autohand.hook.sessionEnd",
        "autohand.hook.subagentStop",
        "autohand.hook.permissionRequest",
        "autohand.hook.notification",
      ]);
    });

    it("includes sessionId in all hook notification params", () => {
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      extNotif.mockClear();

      adapter.emitHookPreTool(sessionId, "t1", "read_file", {});
      adapter.emitHookPostTool(sessionId, "t1", "read_file", true, 100);
      adapter.emitHookSessionError(sessionId, "err");
      adapter.emitHookSessionStart(sessionId, "startup");

      for (const call of extNotif.mock.calls) {
        expect(call[1]).toHaveProperty("sessionId", sessionId);
        expect(call[1]).toHaveProperty("timestamp");
      }
    });

    it("emits sessionStart with resume type in unstable_resumeSession", async () => {
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      extNotif.mockClear();

      await adapter.unstable_resumeSession({
        sessionId: "session-456",
        cwd: "/workspace",
      } as any);

      // Only 'resume' should be emitted — not 'startup'
      const allSessionStartCalls = extNotif.mock.calls.filter(
        (call: any[]) => call[0] === "autohand.hook.sessionStart",
      );
      expect(allSessionStartCalls.length).toBe(1);
      expect(allSessionStartCalls[0][1]).toMatchObject({
        sessionId: "session-456",
        sessionType: "resume",
      });
    });

    it("emits sessionStart with resume type in loadSession", async () => {
      const extNotif = connection.extNotification as ReturnType<typeof vi.fn>;
      extNotif.mockClear();

      await adapter.loadSession({
        sessionId: "session-789",
        cwd: "/workspace",
        mcpServers: [],
      } as any);

      // Only 'resume' should be emitted — not 'startup'
      const allSessionStartCalls = extNotif.mock.calls.filter(
        (call: any[]) => call[0] === "autohand.hook.sessionStart",
      );
      expect(allSessionStartCalls.length).toBe(1);
      expect(allSessionStartCalls[0][1]).toMatchObject({
        sessionId: "session-789",
        sessionType: "resume",
      });
    });
  });
});
