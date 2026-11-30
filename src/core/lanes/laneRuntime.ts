/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AgentRunsSnapshot } from '../agents/AgentRunStore.js';
import type { DelegationExecutionOptions } from '../agents/AgentDelegator.js';
import { createQueuedAgentInstruction, type PendingAgentInstruction } from '../agent/PostTurnActionCoordinator.js';
import type { HookContext } from '../HookManager.js';
import type { ToolDefinition } from '../toolManager.js';
import type { HookEvent, LoadedConfig, ToolActionOutcome } from '../../types.js';
import { isCliLanesEnabled } from './feature.js';
import {
  LaneManager, formatLaneReport,
  type Lane, type LaneDelivery, type LaneEvent, type LaneLifecycleEvent, type LaneProgress, type LaneRequest,
} from './LaneManager.js';
import { syncLaneTool } from './laneTool.js';

/** What the lane view draws: the lane and its transcript so far. */
export interface LaneViewState {
  lane: Lane;
  events: LaneEvent[];
}

/** The parts of the agent runtime host that lanes read; all resolved lazily, at call time. */
export interface LaneRuntimeHost {
  delegator: {
    delegateTaskForTool(agentName: string, task: string, options?: DelegationExecutionOptions): Promise<ToolActionOutcome>;
  };
  agentRunStore: {
    subscribe(listener: (snapshot: AgentRunsSnapshot) => void): unknown;
    sendMessage?(id: string, message: string): Promise<boolean>;
    requestCancel?(id: string): Promise<boolean>;
  };
  toolManager: { listAllDefinitions(): ToolDefinition[]; register(definition: ToolDefinition): void };
  inkRenderer?: {
    setLanes?(lanes: Lane[]): void;
    addNotification?(message: string): void;
    setLaneView?(view: LaneViewState | null): void;
  } | null;
  hookManager?: { executeHooks(event: HookEvent, context: Omit<HookContext, 'event' | 'workspace'>): Promise<unknown> } | null;
  sessionManager?: { getCurrentSession?(): { metadata?: { sessionId?: string } } | null | undefined } | null;
  pendingInkInstructions: PendingAgentInstruction[];
  inkInstructionResolver: (() => void) | null;
  readlinePromptActive?: boolean;
  runtimeResourceShutdownController?: AbortController;
}

export interface LaneRuntimeEnvironment {
  config: LoadedConfig;
  isCommandMode?: boolean;
  isRpcMode?: boolean;
  /** ACP sessions are protocol sessions too, but their client can show and steer lanes. */
  isAcpMode?: boolean;
}

export interface LaneRuntime {
  accepts(request: LaneRequest): boolean;
  open(request: LaneRequest): ToolActionOutcome;
  /** Re-reads the experiment flag: updates the `delegate_task` schema and the lanes list. */
  sync(): void;
  list(): Lane[];
  find(reference: string): Lane | undefined;
  events(id: string): LaneEvent[];
  subscribe(listener: (lane: Lane, event: LaneEvent) => void): () => void;
  /** Feeds a delegated run's progress into its lane's transcript; runs that are not lanes are ignored. */
  recordProgress(id: string, progress: LaneProgress): void;
  message(reference: string, message: string): Promise<LaneDelivery>;
  cancel(reference: string): Promise<LaneDelivery>;
  /** Shows a lane in place of main, or main again with `null`. */
  view(reference: string | null): Lane | undefined;
  viewing(): Lane | undefined;
}

/** Lanes report into a conversation that is still open, so one-shot and plain protocol modes never get them. */
export function areLanesAvailable(environment: LaneRuntimeEnvironment): boolean {
  if (!isCliLanesEnabled(environment.config) || environment.isCommandMode) return false;
  return !environment.isRpcMode || environment.isAcpMode === true;
}

/** Hands a settled lane to the lead as a queued, unechoed turn, the way peer messages arrive. */
function reportToLead(host: LaneRuntimeHost, environment: LaneRuntimeEnvironment, lane: Lane, outcome: ToolActionOutcome): void {
  if (host.runtimeResourceShutdownController?.signal.aborted) return;
  // An ACP client is told through its lane updates and decides what to send next.
  if (environment.isAcpMode) return;
  host.inkRenderer?.addNotification?.(`Lane ${lane.name} ${lane.status}.`);
  host.pendingInkInstructions.push(createQueuedAgentInstruction({
    text: formatLaneReport(lane, outcome),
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
}

const LANE_HOOK_EVENTS = {
  open: 'lane-open',
  message: 'lane-message',
  'cancel-requested': 'lane-cancel-requested',
  stop: 'lane-stop',
} satisfies Record<LaneLifecycleEvent['type'], HookEvent>;

function laneHookContext(host: LaneRuntimeHost, event: LaneLifecycleEvent): Omit<HookContext, 'event' | 'workspace'> {
  const { lane } = event;
  const sessionId = host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId;
  return {
    ...(sessionId ? { sessionId } : {}),
    laneId: lane.id,
    laneName: lane.name,
    laneDescription: lane.description,
    laneAgent: lane.agentName,
    laneStatus: lane.status,
    laneElapsedMs: Math.max(0, (lane.finishedAt ?? Date.now()) - lane.startedAt),
    ...(lane.totalTokens === undefined ? {} : { laneTokens: lane.totalTokens }),
    ...(event.message === undefined ? {} : { laneMessage: event.message }),
    ...(event.direction ? { laneMessageDirection: event.direction } : {}),
  };
}

/** Lifecycle hooks are notifications: they cannot veto a lane, and a failing hook never stops one. */
function fireLaneHook(host: LaneRuntimeHost, event: LaneLifecycleEvent): void {
  const hooks = host.hookManager;
  if (!hooks) return;
  try {
    void Promise.resolve(hooks.executeHooks(LANE_HOOK_EVENTS[event.type], laneHookContext(host, event))).catch(() => {});
  } catch {
    // Hook failures must not reach the lane.
  }
}

export function createLaneRuntime(host: LaneRuntimeHost, environment: LaneRuntimeEnvironment): LaneRuntime {
  const isEnabled = (): boolean => areLanesAvailable(environment);
  // The callbacks below run only after construction, when `manager` is set.
  let viewShown = false;
  /** Draws the lane in view, or clears a view whose lane is gone; does nothing while main is shown. */
  const renderView = (): void => {
    const lane = manager.viewing();
    if (!lane && !viewShown) return;
    viewShown = Boolean(lane);
    host.inkRenderer?.setLaneView?.(lane ? { lane, events: manager.events(lane.id) } : null);
  };
  const manager: LaneManager = new LaneManager({
    isEnabled,
    runTask: (agentName, task, options) => host.delegator.delegateTaskForTool(agentName, task, options),
    runs: host.agentRunStore,
    onChange: (lanes) => {
      host.inkRenderer?.setLanes?.(lanes);
      renderView();
    },
    onSettled: (lane, outcome) => reportToLead(host, environment, lane, outcome),
    deliver: (id, message) => host.agentRunStore.sendMessage?.(id, message) ?? Promise.resolve(false),
    cancelRun: id => host.agentRunStore.requestCancel?.(id) ?? Promise.resolve(false),
    onLifecycle: event => { if (isEnabled()) fireLaneHook(host, event); },
    onMessageToMain: (lane, message) => { host.inkRenderer?.addNotification?.(`Lane ${lane.name}: ${message}`); },
    signal: host.runtimeResourceShutdownController?.signal,
  });
  manager.subscribe((lane) => {
    if (manager.viewing()?.id === lane.id) renderView();
  });
  const runtime: LaneRuntime = {
    accepts: request => manager.accepts(request),
    open: request => manager.open(request),
    sync: () => {
      syncLaneTool(host.toolManager, isEnabled());
      manager.refresh();
    },
    list: () => manager.list(),
    find: reference => manager.find(reference),
    events: id => manager.events(id),
    subscribe: listener => manager.subscribe(listener),
    recordProgress: (id, progress) => manager.recordProgress(id, progress),
    message: (reference, message) => manager.message(reference, message),
    cancel: reference => manager.cancel(reference),
    view: (reference) => {
      if (reference !== null && !manager.find(reference)) return undefined;
      const lane = manager.view(reference);
      renderView();
      return lane;
    },
    viewing: () => manager.viewing(),
  };
  runtime.sync();
  return runtime;
}
