import { allowedPeerScopes } from '../../session/peers/PeerScope.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import { liveGoalCommand } from '../../commands/goal.js';
import { isAxoInput } from '../../ui/axo/axoCommand.js';
import { resolveMouseComposerCursor } from '../../ui/mouseReporting.js';
import { shouldUseFullScreen } from '../../ui/terminal/alternateScreen.js';
import { composerPeerTargets, deliverAgentTargetMessage, listAgentMessageTargets } from './AgentMessageTargets.js';
import { isLeadingTargetInput } from '../../ui/messageTargets.js';
import { isPeerCommunicationAvailable } from '../../session/peers/PeerSettings.js';
import os from 'node:os';
import ora from 'ora';
import { createInkUIManager } from '../../ui/InkUIManager.js';
import { createPlainUIManager } from '../../ui/PlainUIManager.js';
import { setTerminalMarkdownPreference } from '../../ui/terminalMarkdown.js';
import { getPromptBlockWidth, promptNotify } from '../../ui/inputPrompt.js';
import { executeShellCommandAsync, executeStreamingShellCommand, isShellCommand, parseShellCommand } from '../../ui/shellCommand.js';
import { canSteerComposerInput } from '../../ui/composerSteering.js';
import { createImmediateShellCommandBlockWriter, formatImmediateShellCommandHeader } from '../immediateCommandRouter.js';
import { SLASH_COMMANDS } from '../slashCommands.js';
import { buildHostTokenUsageStatus, formatElapsedTime, formatSessionActualTokens, formatTurnUsage } from './AgentFormatter.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import { getConfigStatusLineSettings } from './StatusLineSettings.js';
import { buildStatusBarActivityData, buildStatusBarExtensions } from './StatusBarRenderer.js';
import { resolveStatusLineGitLabel } from './AgentContextRuntime.js';
import { extensionRuntimeHost } from '../../extensions/ExtensionRuntimeHost.js';
import { resolveKeybindings } from '../../keybindings/profiles.js';
import { loadExternalKeybindingOverrides } from '../../keybindings/externalKeybindings.js';
import { t } from '../../i18n/index.js';
import type { AnnouncementLineState } from '../../ui/ink/AgentUI.js';
import type { AgentUILineExtensions } from '../../ui/ink/AgentUI.js';
import {
  mergeLineExtensions,
  type LineExtension,
} from '../../ui/ink/StatusLine.js';
import { createQueuedAgentInstruction } from './PostTurnActionCoordinator.js';
import { handleAgentSlashCommand, hasInteractiveTurnWork, renderAgentSlashCommandResult } from './AgentCommandRuntime.js';
import { GoalManager } from '../../goals/GoalManager.js';
import { parsePeerInput, type PeerInstructionMetadata } from '../../ui/peerMention.js';
import type { PeerClient } from '../../session/peers/PeerMessaging.js';
import { withCommandCoordination } from '../../session/peers/CommandCoordinationGate.js';

import type { UsageNotice } from '../../billing/usageNotice.js';
import { invalidateSharedGitStatus } from './SharedGitStatus.js';
import { preemptPendingStartupSuggestion } from './AgentLifecycleRunner.js';
import {
  isSwarmLaneId,
  swarmSnapshotToLanes,
  swarmWorkerNameFromLaneId,
  swarmWorkerToLaneView,
} from '../swarm/SwarmLanesBridge.js';
import { syncSwarmTools } from '../swarm/swarmTool.js';
import type { SwarmSnapshot } from '../swarm/types.js';
import type { SelectionContextAction } from '../../ui/ink/SelectionContextMenu.js';
import type { ReplInspectorSnapshot } from '../../ui/ink/ReplInspectorPanel.js';
import { launchParallelAutohandSession } from '../../utils/parallelSessionLauncher.js';
import { openInExternalEditor } from '../../utils/externalEditor.js';
import { supportsTerminalHyperlinks } from '../../ui/terminalLinks.js';

export interface AgentUIRuntimeHost {
  [key: string]: any;
}

const USER_NOTIFICATION_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const STATUS_TICK_MS = 1_000;
const MAX_PENDING_INK_SUBMIT_ECHOES = 20;
const DREAM_USER_SIGNAL_PATTERN = /^(?:no[,\s]|don'?t\b|never\b|always\b|please always\b|instead\b|prefer\b|remember\b|stop\s+using\b)/i;
const MAX_DREAM_USER_SIGNAL_LENGTH = 200;

export function buildPeerLineExtension(peerCount: number): LineExtension | undefined {
  if (peerCount <= 0) {
    return undefined;
  }
  return {
    segments: [{
      id: 'session-peers',
      text: `⚉ ${peerCount} ${peerCount === 1 ? 'peer' : 'peers'}`,
      color: 'warning',
    }],
  };
}

export function withPeerLineExtension(
  configured: AgentUILineExtensions | undefined,
  peerCount: number,
): AgentUILineExtensions | undefined {
  const peerExtension = buildPeerLineExtension(peerCount);
  if (!configured && !peerExtension) {
    return undefined;
  }
  return {
    ...configured,
    help: mergeLineExtensions(configured?.help, peerExtension),
  };
}

export function handleAgentCtrlCExitRequest(host: AgentUIRuntimeHost): void {
  if (host.shouldExit) {
    return;
  }

  host.shouldExit = true;
  // Startup waits (MCP handshakes, background init) park on this signal; without
  // the abort the exit only lands once those waits time out on their own.
  host.runtimeResourceShutdownController?.abort();
  host.clearAllQueuesAndAbort();
}

function normalizeSubmittedInstructionEcho(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

function getPendingInkSubmittedInstructionEchoes(host: AgentUIRuntimeHost): string[] {
  if (!Array.isArray(host.inkSubmittedInstructionEchoes)) {
    host.inkSubmittedInstructionEchoes = [];
  }
  return host.inkSubmittedInstructionEchoes;
}

export function consumeAgentInkSubmittedInstructionEcho(host: AgentUIRuntimeHost, text: string): boolean {
  const normalized = normalizeSubmittedInstructionEcho(text);
  if (!normalized) {
    return false;
  }

  const echoes = getPendingInkSubmittedInstructionEchoes(host);
  const index = echoes.indexOf(normalized);
  if (index === -1) {
    return false;
  }

  echoes.splice(index, 1);
  return true;
}

function shouldEchoInkSubmittedInstructionImmediately(host: AgentUIRuntimeHost, text: string): boolean {
  const normalized = normalizeSubmittedInstructionEcho(text);
  if (!normalized || normalized.startsWith('!') || normalized.startsWith('#')) {
    return false;
  }

  if (host.isInstructionActive) {
    return false;
  }

  if (!host.inkRenderer) {
    return false;
  }

  return typeof host.inkRenderer.isRunning === 'function'
    ? host.inkRenderer.isRunning()
    : true;
}

function echoInkSubmittedInstructionImmediately(host: AgentUIRuntimeHost, text: string): void {
  if (!shouldEchoInkSubmittedInstructionImmediately(host, text)) {
    return;
  }

  const normalized = normalizeSubmittedInstructionEcho(text);
  host.inkRenderer?.addUserMessage?.(normalized);

  const echoes = getPendingInkSubmittedInstructionEchoes(host);
  echoes.push(normalized);
  if (echoes.length > MAX_PENDING_INK_SUBMIT_ECHOES) {
    echoes.splice(0, echoes.length - MAX_PENDING_INK_SUBMIT_ECHOES);
  }
}

/**
 * Slash commands safe to run concurrently with an active instruction turn:
 * inspections, goal controls bound to the submitted turn, and self-contained actions.
 */
function shouldDispatchLiveCommand(host: AgentUIRuntimeHost, text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return false;
  const [command, ...args] = trimmed.split(/\s+/);
  if (liveGoalCommand(command, args)) return hasInteractiveTurnWork(host);
  if (!host.isInstructionActive && !host.admittedInstruction) return false;
  return /^\/deep-(?:research|search)\s+status\s*$/i.test(trimmed)
    || /^\/(?:agents|squad)\s+view\s*$/i.test(trimmed)
    || /^\/ps\s*$/i.test(trimmed)
    || /^\/lanes\s*$/i.test(trimmed)
    || /^\/lane(?:\s+\S+)?\s*$/i.test(trimmed)
    || /^\/stop(?:\s+\S+)?\s*$/i.test(trimmed)
    || /^\/swarm\s+(?:view|hide|status|board(?:\s+\d+)?|diff(?:\s+\S+)?|plan|budget(?:\s+.*)?)\s*$/i.test(trimmed)
    || /^\/dream(?:\s+(?:status|list|on|off|now|review|prune|keep\s+\S+|dismiss\s+\S+|interval(?:\s+\S+)?))?\s*$/i.test(trimmed);
}

function shouldSuppressDuplicateNotification(host: AgentUIRuntimeHost, message: string): boolean {
  const now = Date.now();
  const recentNotifications: Map<string, number> =
    host.recentUserNotifications instanceof Map
      ? host.recentUserNotifications
      : new Map<string, number>();

  host.recentUserNotifications = recentNotifications;

  const previousAt = recentNotifications.get(message);
  if (previousAt !== undefined && now - previousAt < USER_NOTIFICATION_DEDUPE_WINDOW_MS) {
    return true;
  }

  recentNotifications.set(message, now);

  for (const [content, shownAt] of recentNotifications) {
    if (now - shownAt >= USER_NOTIFICATION_DEDUPE_WINDOW_MS) {
      recentNotifications.delete(content);
    }
  }

  return false;
}

function getDisplayTurnUsage(host: AgentUIRuntimeHost) {
  if (host.currentTurnActualUsage) {
    return host.currentTurnActualUsage;
  }
  if (typeof host.totalTokensUsed === 'number' && host.totalTokensUsed > 0) {
    return {
      kind: 'actual' as const,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: host.totalTokensUsed,
    };
  }
  return undefined;
}

export interface ImmediateShellRouteOptions {
  persistentInputActiveTurn: boolean;
  terminalRegionsDisabled: boolean;
  writeAbove: (text: string) => void;
}

export interface ShellCommandResult {
  success: boolean;
  output?: string;
  error?: string;
}

export function getAgentAnnouncementLine(host: AgentUIRuntimeHost): AnnouncementLineState | undefined {
  // An Autohand AI usage warning is about this account right now, so it takes the
  // line ahead of a product announcement until it is dismissed or no longer true.
  const usageNotice = host.usageNotice as UsageNotice | undefined;
  if (usageNotice) {
    return {
      id: usageNotice.id,
      text: usageNotice.text,
      hint: t('announcements.lineHint'),
      visible: true,
      tone: usageNotice.tone,
    };
  }
  const announcement = host.announcementManager?.getTop?.();
  if (!announcement) {
    return undefined;
  }
  return {
    id: announcement.id,
    text: `◆ ${announcement.headline}${announcement.bodyLines[0] ? ` — ${announcement.bodyLines[0]}` : ''}`,
    hint: t('announcements.lineHint'),
    visible: true,
  };
}

export function syncAgentAnnouncementLine(host: AgentUIRuntimeHost): void {
  if (!host.inkRenderer) {
    return;
  }
  const activeAnnouncement = host.announcementManager?.getTop?.();
  const announcement = getAgentAnnouncementLine(host);
  host.inkRenderer.setAnnouncement?.(announcement);
  if (announcement && activeAnnouncement && announcement.id === activeAnnouncement.id && host.inkRenderer.isRunning?.()) {
    void host.announcementManager?.markSeen?.(
      announcement.id,
      activeAnnouncement.lineLastStep,
    );
  }
}

export function syncCombinedLanes(host: AgentUIRuntimeHost): void {
  const snapshot = host.swarmManager?.getSnapshot?.() as SwarmSnapshot | undefined;
  const merged = [
    ...(host.laneRuntime?.list?.() ?? []),
    ...swarmSnapshotToLanes(snapshot),
  ];
  host.inkRenderer?.setLanes?.(merged);

  if (!snapshot?.active) {
    if (host.viewedSwarmWorkerName) {
      host.viewedSwarmWorkerName = null;
      if (!host.laneRuntime?.viewing?.()) {
        host.inkRenderer?.setLaneView?.(null);
      }
    }
    return;
  }

  if (host.viewedSwarmWorkerName) {
    const view = swarmWorkerToLaneView(snapshot, host.viewedSwarmWorkerName);
    if (!view) {
      host.viewedSwarmWorkerName = null;
    }
    host.inkRenderer?.setLaneView?.(view);
  }
}

export async function handleSelectionContextAction(
  host: AgentUIRuntimeHost,
  action: SelectionContextAction,
): Promise<void> {
  const snippet = action.text.trim();
  if (!snippet) return;

  try {
    if (action.type === 'open-lane') {
      const question = action.question?.trim() || 'Explain and discuss this excerpt from our session:';
      const prompt = `${question}\n\n\`\`\`\n${snippet}\n\`\`\``;
      const laneName = `discuss-${Date.now().toString(36).slice(-4)}`;
      const laneRequest = {
        agent_name: 'researcher',
        task: prompt,
        lane_name: laneName,
        lane_description: question.slice(0, 80),
        research_only: true,
      };

      if (host.laneRuntime?.accepts?.(laneRequest)) {
        const outcome = host.laneRuntime.open(laneRequest);
        if (outcome?.success) {
          host.viewedSwarmWorkerName = null;
          host.laneRuntime.view(laneName);
          syncCombinedLanes(host);
          host.inkRenderer?.addNotification?.(`Opened lane "${laneName}" on selection`, { placement: 'transcript' });
          return;
        }
      }

      if (host.swarmManager) {
        if (!host.swarmManager.isActive?.()) {
          host.swarmManager.start('Selection discussion');
          if (host.toolManager) {
            syncSwarmTools(host.toolManager, true);
          }
        }
        const result = await host.swarmManager.executeAction(
          { action: 'add', name: laneName, brief: prompt, workspace: 'inherit' },
          'coordinator',
        );
        if (result?.ok) {
          host.viewedSwarmWorkerName = laneName;
          host.laneRuntime?.view?.(null);
          syncCombinedLanes(host);
          host.inkRenderer?.addNotification?.(`Opened discussion lane "${laneName}" on selection`, { placement: 'transcript' });
          return;
        }
        host.inkRenderer?.addNotification?.(result?.summary ?? 'Could not open discussion lane');
        return;
      }

      host.inkRenderer?.addNotification?.('Lanes are not available in this session');
      return;
    }

    if (action.type === 'spawn-swarm') {
      if (!host.swarmManager) {
        host.inkRenderer?.addNotification?.('Swarm is not available in this session');
        return;
      }
      if (!host.swarmManager.isActive?.()) {
        host.swarmManager.start('Selection task');
        if (host.toolManager) {
          syncSwarmTools(host.toolManager, true);
        }
      }
      const workerName = `sel-${Date.now().toString(36).slice(-4)}`;
      const brief = `Investigate and work on the following excerpt selected by the user:\n\n\`\`\`\n${snippet}\n\`\`\``;
      const result = await host.swarmManager.executeAction(
        { action: 'add', name: workerName, brief, workspace: 'inherit' },
        'coordinator',
      );
      syncCombinedLanes(host);
      host.inkRenderer?.addNotification?.(
        result?.ok ? `Spawned Swarm worker @${workerName} on selection` : (result?.summary ?? 'Failed to spawn Swarm worker'),
        { placement: 'transcript' },
      );
      return;
    }

    if (action.type === 'parallel-session') {
      const workspaceRoot = host.runtime?.workspaceRoot ?? process.cwd();
      const result = await launchParallelAutohandSession({
        workspaceRoot,
        selectedText: snippet,
      });
      host.inkRenderer?.addNotification?.(result.summary, { placement: 'transcript' });
      return;
    }

    if (action.type === 'save-memory') {
      if (!host.memoryManager?.store) {
        host.inkRenderer?.addNotification?.('Memory manager is not available');
        return;
      }
      await host.memoryManager.store(snippet, 'project', ['selection'], 'selection');
      host.inkRenderer?.addNotification?.('Saved selected excerpt to project memory', { placement: 'transcript' });
      return;
    }

    if (action.type === 'extension') {
      const extAction = extensionRuntimeHost
        .getSelectionActions()
        .find((item) => item.extensionId === action.extensionId && item.id === action.actionId);
      if (!extAction) {
        host.inkRenderer?.addNotification?.(`Extension action "${action.actionId}" is unavailable.`);
        return;
      }
      const result = await extAction.execute({
        text: snippet,
        workspaceRoot: host.runtime?.workspaceRoot ?? process.cwd(),
      });
      if (typeof result === 'string' && result.trim()) {
        host.inkRenderer?.addNotification?.(result.trim(), { placement: 'transcript' });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    host.inkRenderer?.addNotification?.(`Selection action failed: ${message}`);
  }
}

export function buildReplInspectorSnapshot(host: AgentUIRuntimeHost): ReplInspectorSnapshot {
  const profile = host.runtime?.config?.ui?.keybindings ?? 'autohand';
  const keybindings = resolveKeybindings(
    profile,
    loadExternalKeybindingOverrides(profile),
  );
  const fullScreen = Boolean(
    host.inkRenderer?.isRunning?.()
    && shouldUseFullScreen(
      host.runtime?.config?.ui?.fullScreen,
      process.stdin.isTTY,
      process.stdout.isTTY,
      process.env.TERM,
    ),
  );
  const renderer: ReplInspectorSnapshot['renderer'] = fullScreen
    ? 'full-screen-ink'
    : host.inkRenderer?.isRunning?.()
      ? 'ink'
      : 'plain';

  const builtinTriggers: ReplInspectorSnapshot['triggers'] = [
    { prefix: '/', label: 'Slash commands', source: 'builtin' },
    { prefix: '!', label: 'Immediate local shell command', source: 'builtin' },
    { prefix: '@', label: 'File mention autocomplete', source: 'builtin' },
    { prefix: '@@', label: 'Peer session mention', source: 'builtin' },
    { prefix: '$', label: 'Skill mention autocomplete', source: 'builtin' },
    { prefix: ':', label: 'Direct lane / swarm / peer message', source: 'builtin' },
    { prefix: '~axo', label: 'Axo companion overlay', source: 'builtin' },
  ];
  const extTriggers: ReplInspectorSnapshot['triggers'] = extensionRuntimeHost
    .getMentionProviders()
    .map((provider) => ({
      prefix: provider.prefix,
      label: provider.description,
      source: provider.extensionId,
    }));

  const commands = extensionRuntimeHost.getCommands();
  const views = extensionRuntimeHost.getViews();
  const extKeybindings = extensionRuntimeHost.getKeybindings();
  const hooks = extensionRuntimeHost.getHooks();
  const providers = extensionRuntimeHost.getProviders();
  const selectionActions = extensionRuntimeHost.getSelectionActions();
  const mentionProviders = extensionRuntimeHost.getMentionProviders();
  const inputTransforms = extensionRuntimeHost.getInputTransforms();

  const extIds = new Set<string>([
    ...commands.map((c) => c.extensionId),
    ...views.map((v) => v.extensionId),
    ...extKeybindings.map((k) => k.extensionId),
    ...hooks.map((h) => h.extensionId),
    ...providers.map((p) => p.extensionId),
    ...selectionActions.map((a) => a.extensionId),
    ...mentionProviders.map((m) => m.extensionId),
    ...inputTransforms.map((t) => t.extensionId),
  ]);

  const extensions: ReplInspectorSnapshot['extensions'] = [...extIds].sort().map((id) => ({
    id,
    version: 'runtime',
    scope: 'active',
    trusted: true,
    commands: commands.filter((c) => c.extensionId === id).map((c) => c.command),
    views: views.filter((v) => v.extensionId === id).map((v) => v.id),
    keybindings: extKeybindings.filter((k) => k.extensionId === id).length,
    hooks: hooks.filter((h) => h.extensionId === id).length,
    providers: providers.filter((p) => p.extensionId === id).map((p) => p.name),
    selectionActions: selectionActions.filter((a) => a.extensionId === id).length,
    mentionProviders: mentionProviders.filter((m) => m.extensionId === id).length,
    inputTransforms: inputTransforms.filter((t) => t.extensionId === id).length,
  }));

  return {
    renderer,
    terminalColumns: process.stdout.columns ?? 80,
    terminalRows: process.stdout.rows ?? 24,
    mouseEnabled: resolveMouseComposerCursor(host.runtime?.config),
    osc8Links: supportsTerminalHyperlinks(),
    keybindingProfile: keybindings.profile,
    keybindings: keybindings.helpRows(),
    triggers: [...builtinTriggers, ...extTriggers],
    extensions,
    diagnostics: [],
  };
}

export function initializeAgentUIManager(host: AgentUIRuntimeHost): void {
    if (host.ui) {
      return; // Already initialized
    }

    // Read on every render so toggling ui.renderMarkdown in /settings applies immediately.
    setTerminalMarkdownPreference(() => host.runtime.config.ui?.renderMarkdown !== false);
    const isTTY = process.stdout.isTTY && process.stdin.isTTY;

    if (host.useInkRenderer && isTTY) {
      // Create Ink UIManager
      const inkUIManager = createInkUIManager({
        fullScreenMode: host.runtime?.config?.features?.fullScreenMode !== false,
        onInstruction: (text, metadata) => { void handleAgentInkSubmittedInstruction(host, text, metadata); },
        onSteer: (text: string) => { void steerAgentActiveInstruction(host, text); },
        onSteerQueuedMessage: (text: string) => trySteerAgentActiveInstruction(host, text),
        onWorkingSpinnerFrame: (frame: number) => {
          host.terminalTitle?.setFrame(frame);
          const state = host.inkRenderer?.getState();
          if (host.taskStartedAt == null || !state?.isWorking) return;
          const elapsed = formatElapsedTime(host.taskStartedAt);
          if (elapsed !== state.elapsed) host.inkRenderer.setElapsed(elapsed);
        },
        ...(isPeerCommunicationAvailable(host.runtime?.config?.sessions?.communication) ? {
          peerScopes: allowedPeerScopes(host.runtime?.config?.sessions?.communication?.scope ?? 'workspace'),
          peersProvider: scope => composerPeerTargets(host.peerMessaging, scope ?? 'workspace'),
          onPeersRefresh: scope => host.peerMessaging?.list({ scope }) ?? Promise.resolve(),
          onPeerMessage: (input: { to: string; content: string; replyTo?: string }) => host.peerMessaging.send(input),
        } : {}),
        onEscape: () => {
          const ctrl = host.currentInkAbortController;
          if (ctrl && !ctrl.signal.aborted) {
            ctrl.abort();
            host.currentInkOnCancel?.();
          }
        },
        onCtrlC: () => {
          handleAgentCtrlCExitRequest(host);
        },
        onDismissAnnouncement: (id: string) => {
          if (host.usageNotice?.id === id) {
            host.usageNotice = undefined;
            syncAgentAnnouncementLine(host);
            return;
          }
          void host.announcementManager?.dismiss?.(id);
        },
        onFeedbackSurveyAnswer: (id: string, key: string) => {
          host.feedbackSurvey?.answer(id, key);
        },
        enableQueueInput: true,
        enterWhileWorking: host.runtime?.config?.ui?.enterWhileWorking ?? 'select',
        getAttachedImage: (id: number) => host.imageManager.get(id)?.data,
        onImageDetected: (data: Buffer, mimeType: string, filename?: string) =>
          host.imageManager.add(data, mimeType, filename),
        filesProvider: () => host.workspaceFileCollector.getCachedFiles(),
        slashCommands: host.runtime?.options?.bare ? [] : [
          ...SLASH_COMMANDS,
          ...extensionRuntimeHost.getCommands().map((command) => ({
            command: command.command,
            description: command.description,
            implemented: true,
          })),
        ],
        extensionKeybindings: host.runtime?.options?.bare
          ? []
          : extensionRuntimeHost.getKeybindings(),
        runtimeLineExtensions: host.runtime?.options?.bare
          ? undefined
          : extensionRuntimeHost.getLineExtensions(),
        workspaceRoot: host.runtime?.workspaceRoot,
        resolveShellSuggestion: (input) =>
          typeof host.resolveLlmShellSuggestion === 'function'
            ? host.resolveLlmShellSuggestion(input)
            : Promise.resolve(null),
        askAxo: (question: string, signal: AbortSignal) =>
          host.axoResponder?.ask(question, signal) ?? Promise.resolve(null),
        suggestionProvider: () => host.suggestionEngine?.getNextPromptSuggestion() ?? undefined,
        // Read ui.showTips on every draw so toggling it in /settings applies at the next rotation.
        tipProvider: host.runtime?.options?.bare
          ? undefined
          : (accept) => host.runtime?.config?.ui?.showTips === false
            ? undefined
            : host.activityIndicator?.nextTipFitting?.(accept),
        getInteractionMode: () => host.getInteractionMode(),
        onCycleInteractionMode: () => host.cycleInteractionMode(),
        mouseComposerCursor: resolveMouseComposerCursor(
          host.runtime?.config?.ui?.mouseComposerCursor,
          process.env,
          shouldUseFullScreen(
            host.runtime?.config?.features?.fullScreenMode,
            process.stdin.isTTY,
            process.stdout.isTTY,
            process.env.TERM,
          ),
        ),
        keybindings: resolveKeybindings(
          host.runtime?.config?.ui?.keybindingProfile,
          loadExternalKeybindingOverrides(host.runtime?.config?.ui?.keybindingProfile ?? 'autohand'),
        ),
        taskListPositionProvider: () =>
          host.runtime?.config?.ui?.taskListPosition ?? 'above-composer',
        onEditGoalObjective: async (request) => {
          const manager = host.goalActivityManager ?? new GoalManager(host.runtime.workspaceRoot, {
            sessionId: host.sessionManager?.getCurrentSession?.()?.metadata?.sessionId,
          });
          const result = await manager.editGoalObjective(request.id, request.objective);
          if (!result.ok) {
            host.notifyUser(result.message ?? 'Goal edit failed.');
          }
        },
        onCancelAgentRun: (id) => host.agentRunStore?.requestCancel(id),
        onMessageAgentRun: (id, text) => host.agentRunStore?.sendMessage(id, text) ?? Promise.resolve(false),
        onSelectLane: (id: string | null) => {
          if (id === null) {
            host.viewedSwarmWorkerName = null;
            host.laneRuntime?.view(null);
            host.inkRenderer?.setLaneView?.(null);
            return;
          }
          if (isSwarmLaneId(id)) {
            const workerName = swarmWorkerNameFromLaneId(id);
            host.viewedSwarmWorkerName = workerName;
            host.laneRuntime?.view(null);
            const snapshot = host.swarmManager?.getSnapshot?.() as SwarmSnapshot | undefined;
            const view = workerName && snapshot ? swarmWorkerToLaneView(snapshot, workerName) : null;
            if (!view) {
              host.viewedSwarmWorkerName = null;
            }
            host.inkRenderer?.setLaneView?.(view);
            return;
          }
          host.viewedSwarmWorkerName = null;
          host.laneRuntime?.view(id);
        },
        onCancelLane: (id: string) => {
          if (isSwarmLaneId(id)) {
            const name = swarmWorkerNameFromLaneId(id);
            if (name) {
              void host.swarmManager?.executeAction({ action: 'kill', name }, 'coordinator')
                .then((result: { ok: boolean; summary: string } | undefined) => {
                  if (result && !result.ok) host.inkRenderer?.addNotification?.(result.summary);
                })
                .catch((error: unknown) => {
                  const message = error instanceof Error ? error.message : String(error);
                  host.inkRenderer?.addNotification?.(`Swarm cancel error: ${message}`);
                });
            }
            return;
          }
          void host.laneRuntime?.cancel(id).then((delivery: { ok: boolean; receipt: string } | undefined) => {
            if (delivery && !delivery.ok) host.inkRenderer?.addNotification?.(delivery.receipt);
          });
        },
        onToggleSwarmPanel: () => {
          host.inkRenderer?.toggleSwarmPanel?.();
        },
        onSwarmCommand: (cmd: string) => {
          const { command, args } = host.parseSlashCommand(cmd);
          void handleAgentSlashCommand(host, command, args)
            .then((result) => {
              if (result) {
                renderAgentSlashCommandResult(host, command, result);
              }
            })
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              host.inkRenderer?.addNotification?.(`Swarm command error: ${message}`);
            });
        },
        onDreamReviewAct: (entry) => {
          host.inkRenderer?.closeDreamReview?.();
          void (async () => {
            try {
              await (host.dreamEngine?.actOnDream?.(entry.id) ?? host.dreamEngine?.keepDream?.(entry.id));
              const digest = await host.dreamEngine?.getUnreviewedDigest?.();
              host.inkRenderer?.setDreamDigestCount?.(digest?.count ?? 0);
            } catch {
              // Non-fatal: still execute the instruction
            }
          })();
          void handleAgentInkSubmittedInstruction(host, entry.content);
        },
        onDreamReviewKeep: (entry) => {
          void (async () => {
            try {
              await host.dreamEngine?.keepDream?.(entry.id);
              const remaining = await host.dreamEngine?.listReviewableDreams?.({ includeStale: false, autoExpire: false }) ?? [];
              host.inkRenderer?.setDreamReviewEntries?.(remaining);
              host.inkRenderer?.setDreamDigestCount?.(remaining.length);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              host.inkRenderer?.addNotification?.(`Dream keep error: ${message}`);
            }
          })();
        },
        onDreamReviewDismiss: (entry) => {
          void (async () => {
            try {
              await host.dreamEngine?.dismissDream?.(entry.id);
              const remaining = await host.dreamEngine?.listReviewableDreams?.({ includeStale: false, autoExpire: false }) ?? [];
              host.inkRenderer?.setDreamReviewEntries?.(remaining);
              host.inkRenderer?.setDreamDigestCount?.(remaining.length);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              host.inkRenderer?.addNotification?.(`Dream dismiss error: ${message}`);
            }
          })();
        },
        onCloseDreamReview: () => {
          host.inkRenderer?.closeDreamReview?.();
        },
        onDreamDialogReview: () => {
          host.inkRenderer?.closeDreamDialog?.();
          void (async () => {
            try {
              const entries = await host.dreamEngine?.listReviewableDreams?.({ includeStale: false, autoExpire: true }) ?? [];
              if (entries.length > 0) {
                host.inkRenderer?.openDreamReview?.(entries);
              } else {
                host.inkRenderer?.addNotification?.('No dream insights awaiting review yet.');
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              host.inkRenderer?.addNotification?.(`Dream review error: ${message}`);
            }
          })();
        },
        onDreamDialogRunAgain: () => {
          void host.dreamEngine?.triggerNow?.().catch(() => {});
        },
        onCloseDreamDialog: () => {
          host.inkRenderer?.closeDreamDialog?.();
          if (host.dreamEngine?.getSnapshot?.().isDreaming) {
            void host.dreamEngine.interrupt().catch(() => {});
          }
        },
        onCloseReplInspector: () => {
          host.inkRenderer?.closeReplInspector?.();
        },
        onOpenEditor: (currentText: string, onApply: (editedText: string) => void) => {
          void (async () => {
            const run = async () => openInExternalEditor(currentText);
            const result = host.ui?.runWithPausedSurface
              ? await host.ui.runWithPausedSurface(run)
              : await run();
            if (result.ok) {
              if (result.changed) {
                onApply(result.text);
              }
            } else {
              host.inkRenderer?.addNotification?.(result.error ?? `External editor "${result.editor}" failed.`);
            }
          })();
        },
        onSelectionAction: (action: SelectionContextAction) => {
          void handleSelectionContextAction(host, action);
        },
        onUserActivity: () => {
          host.dreamEngine?.recordUserActivity?.();
        },
        messageTargetsProvider: () => listAgentMessageTargets(host),
        skillsProvider: () =>
          host.skillsRegistry.listSkills().map((skill: { name: string; description?: string; isActive: boolean; source: string }) => ({
            name: skill.name,
            description: skill.description ?? '',
            isActive: skill.isActive,
            source: skill.source,
          })),
      });
      host.ui = inkUIManager;
      extensionRuntimeHost.setNotifier((message) => {
        host.inkRenderer?.addNotification?.(message, { placement: 'transcript' });
      });
    } else {
      // Create Plain UIManager
      const disableTerminalRegions = process.env.AUTOHAND_TERMINAL_REGIONS === '0';
      host.ui = createPlainUIManager({
        workspaceRoot: host.runtime.workspaceRoot,
        silentMode: disableTerminalRegions,
        resolveShellSuggestion: (input) => host.resolveLlmShellSuggestion(input),
        suggestionProvider: () => host.suggestionEngine?.getNextPromptSuggestion() ?? undefined,
        onCycleInteractionMode: () => host.cycleInteractionMode(),
      });
    }
  }

export async function initializeAgentUI(host: AgentUIRuntimeHost, abortController?: AbortController, onCancel?: () => void, suppressSpinner = false): Promise<void> {
    writeAutohandDebugLine(
      `[DEBUG] initializeUI: useInkRenderer=${host.useInkRenderer}, stdout.isTTY=${process.stdout.isTTY}, stdin.isTTY=${process.stdin.isTTY}`,
      host.writeDebugLine?.bind(host)
    );
    if (host.useInkRenderer && process.stdout.isTTY && process.stdin.isTTY) {
      try {
        // Update the shared abort controller reference so Ink's onEscape
        // always targets the current turn (even when reusing Ink across turns).
        host.currentInkAbortController = abortController ?? null;
        host.currentInkOnCancel = onCancel ?? null;

        host.syncProviderModelStatusLine();
        await host.ui?.start();
        host.inkRenderer = host.ui?.getInkRenderer?.() ?? host.inkRenderer;
        host.syncProviderModelStatusLine();
        // Only a cancellable turn shows the gathering status. The interactive
        // loop mounts Ink before any instruction exists, and a working state
        // there makes the composer treat text typed during startup as a
        // finished turn's draft, hiding the caret until the next keystroke.
        if (abortController) {
          host.ui?.setWorking(true, 'Gathering context...');
          host.terminalTitle?.setState('working');
        }
        host.runtime.inkRenderer = host.inkRenderer;
        host.workspaceFilesUnsubscribe?.();
        host.workspaceFilesUnsubscribe = host.workspaceFileCollector?.subscribe?.(() => {
          host.inkRenderer?.refreshWorkspaceFiles?.();
        }) ?? null;
        syncAgentAnnouncementLine(host);
        if (host.teamActivitySnapshot) {
          host.inkRenderer?.setTeamActivity?.(host.teamActivitySnapshot);
        }
        if (host.swarmManager?.isActive?.()) {
          host.inkRenderer?.setSwarmActivity?.(host.swarmManager.getSnapshot());
        }
        syncCombinedLanes(host);
        if (host.dreamEngine) {
          const dreamSnap = host.dreamEngine.getSnapshot();
          host.inkRenderer?.setDreamActive?.(
            dreamSnap.isDreaming,
            dreamSnap.activeLenses,
            host.runtime.config.dream?.screensaver !== false,
          );
          if (dreamSnap.unreviewedCount > 0) {
            host.inkRenderer?.setDreamDigestCount?.(dreamSnap.unreviewedCount);
          }
        }
        if (host.agentRunStore) {
          host.inkRenderer?.setAgentRuns?.(host.agentRunStore.getSnapshot());
        }
        if (host.goalActivityManager) {
          host.goalActivitySnapshot = await host.goalActivityManager.getSessionSnapshot();
        }
        if (host.goalActivitySnapshot) {
          host.inkRenderer?.setGoalActivity?.(host.goalActivitySnapshot);
        }
        
        // Ensure fallback spinner is NOT initialized when Ink is active
        if (host.runtime?.spinner) {
          host.runtime.spinner.stop();
          host.runtime.spinner = undefined;
        }
      } catch (err) {
        // Fall back to ora spinner if ink can't be loaded (e.g., standalone binary)
        writeAutohandDebugLine(
          `[DEBUG] InkRenderer initialization failed: ${err instanceof Error ? err.message : String(err)}`,
          host.writeDebugLine?.bind(host)
        );
        host.useInkRenderer = false;
        if (!suppressSpinner) {
          host.initFallbackSpinner();
        }
      }
    } else if (!suppressSpinner) {
      // Only initialize fallback spinner if Ink is not being used
      host.initFallbackSpinner();
    }
    // In non-TTY mode (RPC), skip spinner entirely
  }

export function initAgentFallbackSpinner(host: AgentUIRuntimeHost): void {
    // Only initialize fallback spinner if Ink is not active
    if (host.inkRenderer) {
      return;
    }
    if (process.stdout.isTTY) {
      const spinner = ora({
        text: 'Gathering context...',
        spinner: 'dots'
      }).start();
      host.runtime.spinner = spinner;
    }
  }

export function setAgentUIStatus(host: AgentUIRuntimeHost, status: string): void {
    if (host.inkRenderer) {
      host.inkRenderer.setStatus(status);
    } else if (host.runtime.spinner) {
      // setSpinnerStatus already handles terminal regions internally
      host.setSpinnerStatus(status);
    } else if (host.isUsingTerminalRegionsForActiveTurn()) {
      // No spinner (suppressed when persistent input is used) — route directly
      host.setPersistentInputActivityLine(status);
    }
  }

function statusSurface(host: AgentUIRuntimeHost) {
  const renderer = host.inkRenderer;
  if (renderer) return {
    target: renderer,
    read: (): string => renderer.getState().status,
    restore: (value: string) => renderer.setStatus(value),
  };
  const input = host.persistentInput;
  if (host.isUsingTerminalRegionsForActiveTurn()) return {
    target: input,
    read: (): string => input.getActivityLine(),
    restore: (value: string) => input.setActivityLine(value),
  };
  const spinner = host.runtime.spinner;
  if (spinner) return {
    target: spinner,
    read: (): string => spinner.text,
    restore: (value: string) => { spinner.text = value; },
  };
}

export function createSpecialistStatus(host: AgentUIRuntimeHost) {
  const active = new WeakMap<object, { previous: string; displayed: string }[]>();
  return (message: string): (() => void) => {
    const surface = statusSurface(host);
    const previous = surface?.read();
    host.setUIStatus(message);
    if (!surface || previous === undefined) return () => {};

    const scopes = active.get(surface.target) ?? [];
    const scope = { previous, displayed: surface.read() };
    scopes.push(scope);
    active.set(surface.target, scopes);
    return () => {
      const index = scopes.indexOf(scope);
      if (index < 0) return;
      scopes.splice(index, 1);
      // An overlapping call still on screen inherits the underlying activity.
      const next = scopes[index];
      if (next) {
        if (next.previous === scope.displayed) next.previous = scope.previous;
      } else if (surface.read() === scope.displayed) {
        surface.restore(scope.previous);
      }
      if (scopes.length === 0) active.delete(surface.target);
    };
  };
}

export function setAgentComposerIdle(host: AgentUIRuntimeHost): void {
    if (host.inkRenderer?.isRunning()) {
      host.inkRenderer.setWorking(false);
    }
    host.ui?.setWorking(false);
    host.terminalTitle?.setState('idle');
  }

/**
 * Shows a turn as working as soon as it is taken on. Its hooks, permission checks and environment
 * setup run before the turn's UI start, and until then an idle composer reads as "nothing happened".
 */
export function showAgentTurnStarting(host: AgentUIRuntimeHost): () => void {
    if (!host.inkRenderer?.isRunning?.()) {
      return () => {};
    }
    host.inkRenderer.setElapsed(formatElapsedTime(host.taskStartedAt ?? Date.now()));
    host.inkRenderer.setWorking(true, 'Starting...');
    host.terminalTitle?.setState('working');
    return () => setAgentComposerIdle(host);
  }

export function clearAgentActivityForCompletedTurn(host: AgentUIRuntimeHost): void {
    host.inkRenderer?.clearActivityItems?.();
  }

export function clearAgentComposerInput(host: AgentUIRuntimeHost): void {
    host.inkRenderer?.clearInput();
    host.ui?.clearInput();
  }

export function setAgentComposerFinalResponse(host: AgentUIRuntimeHost, response: string): void {
    host.inkRenderer?.setFinalResponse(response);
    host.ui?.setFinalResponse(response);
  }

export interface StopAgentUIOptions {
  /** The user stopped the turn. It is reported as interrupted, never as failed. */
  interrupted?: boolean;
  /** The answer was delivered but its checkpoint review is unresolved. Reported as needing review, never as failed. */
  needsReview?: boolean;
}

export function stopAgentUI(host: AgentUIRuntimeHost, failed = false, message?: string, options: StopAgentUIOptions = {}): void {
    const interrupted = options.interrupted === true;
    const needsReview = !interrupted && options.needsReview === true;
    failed = failed && !interrupted && !needsReview;
    host.terminalTitle?.setState(failed ? 'failed' : 'idle');
    if (host.inkRenderer) {
      host.inkRenderer.setElapsed(formatElapsedTime(host.taskStartedAt ?? host.sessionStartedAt));
      const stopTokens = buildHostTokenUsageStatus(
        host,
        Boolean(host.sessionTokenUsageUnavailable || host.currentTurnHadUnavailableUsage)
      ) ?? formatTurnUsage(getDisplayTurnUsage(host));
      host.inkRenderer.setTokens(stopTokens);
      host.inkRenderer.setWorking(false, message ?? '', interrupted ? { succeeded: false, interrupted: true }
        : needsReview ? { succeeded: false, needsReview: true } : { succeeded: !failed });
      if (message) {
        host.inkRenderer.setFinalResponse(message);
      }
      // Don't stop InkRenderer here - let it stay for final response display
    } else if (host.runtime.spinner) {
      if (failed && message) {
        host.runtime.spinner.fail(message);
      } else {
        host.runtime.spinner.stop();
      }
    }
  }

export async function cleanupAgentUI(host: AgentUIRuntimeHost, keepInkAlive = false): Promise<void> {
    let inkStop: Promise<void> | undefined;
    writeAutohandDebugLine(
      `[DEBUG] cleanupUI called: keepInkAlive=${keepInkAlive}, inkRenderer exists=${!!host.inkRenderer}`,
      host.writeDebugLine?.bind(host)
    );
    if (host.inkRenderer) {
      if (keepInkAlive) {
        // Transition to idle state instead of destroying Ink.
        // Queued instructions stay in Ink so runInteractiveLoop can dequeue
        // directly on the next iteration without a full unmount/remount cycle.
        host.inkRenderer.setWorking(false);
        writeAutohandDebugLine('[DEBUG] cleanupUI: set working to false', host.writeDebugLine?.bind(host));
      } else {
        // Preserve queued instructions before stopping
        while (host.inkRenderer.hasQueuedInstructions()) {
          const queued = host.inkRenderer.dequeueQueuedInstruction?.();
          if (queued) {
            host.pendingInkInstructions.push(queued);
            continue;
          }
          const instruction = host.inkRenderer.dequeueInstruction();
          if (instruction) {
            host.pendingInkInstructions.push(createQueuedAgentInstruction({ text: instruction }));
          }
        }
        writeAutohandDebugLine('[DEBUG] cleanupUI: stopping inkRenderer', host.writeDebugLine?.bind(host));
        host.terminalTitle?.restore();
        host.workspaceFilesUnsubscribe?.();
        host.workspaceFilesUnsubscribe = null;
        const renderer = host.inkRenderer;
        host.inkRenderer = null;
        host.runtime.inkRenderer = undefined;
        inkStop = renderer.stop();
        // Clear any pending resolver so the idle-wait promise doesn't hang
        host.inkInstructionResolver = null;
      }
    }
    if (host.runtime.spinner) {
      host.runtime.spinner.stop();
      host.runtime.spinner = undefined;
    }
    await inkStop;
  }

export function printAgentCompletionSummary(host: AgentUIRuntimeHost, regionsStillActive: boolean, succeeded = true): void {
    if (!host.taskStartedAt) return;
    const elapsed = formatElapsedTime(host.taskStartedAt);
    const tokens = formatTurnUsage(getDisplayTurnUsage(host));
    const queueCount = host.pendingInkInstructions.length +
      (host.inkRenderer?.getQueueCount() ?? 0) +
      host.persistentInput.getQueueLength();
    const queueStatus = queueCount > 0 ? ` · ${queueCount} queued` : '';
    const statusLabel = succeeded ? 'Completed' : 'Failed';
    const message = chalk.gray(`${statusLabel} in ${elapsed} · ${tokens} used${queueStatus}`);

    if (regionsStillActive) {
      host.persistentInput.writeAbove(message + '\n');
    } else {
      console.log(message);
    }
  }

export function notifyAgentUser(host: AgentUIRuntimeHost, message: string): void {
    const content = message.trim();
    if (!content || shouldSuppressDuplicateNotification(host, content)) {
      return;
    }

    if (host.inkRenderer?.isRunning()) {
      host.inkRenderer.addNotification(content);
      return;
    }

    if (
      host.persistentInputActiveTurn &&
      process.env.AUTOHAND_TERMINAL_REGIONS !== '0'
    ) {
      host.persistentInput.writeAbove(`${chalk.yellow(content)}\n`);
      return;
    }

    promptNotify(chalk.yellow(content));
  }

export function addAgentUIToolOutput(host: AgentUIRuntimeHost, tool: string, success: boolean, output: string): void {
    if (host.inkRenderer) {
      host.inkRenderer.addToolOutput(tool, success, output);
    }
    // For ora mode, we use console.log (handled separately)
  }

export function addAgentUIToolOutputs(host: AgentUIRuntimeHost, outputs: Array<{ tool: string; success: boolean; output: string; thought?: string }>): void {
    if (host.inkRenderer) {
      host.inkRenderer.addToolOutputs(outputs);
    }
    // For ora mode, we use console.log (handled separately)
  }

/**
 * Sends a message into the running turn. Outside a turn it is an ordinary
 * submission, so the chord never loses text.
 */
export async function steerAgentActiveInstruction(host: AgentUIRuntimeHost, text: string): Promise<boolean> {
    const content = text.trim();
    if (!content) return false;
    if (!host.isInstructionActive || !host.steering || !canSteerComposerInput(content)) {
      await host.handleInkSubmittedInstruction(content);
      return false;
    }
    return trySteerAgentActiveInstruction(host, content);
}

function trySteerAgentActiveInstruction(host: AgentUIRuntimeHost, text: string): boolean {
    const content = text.trim();
    if (!content || !host.isInstructionActive || !host.steering || !canSteerComposerInput(content)) return false;
    if (!host.steering.push(content)) {
      host.inkRenderer?.addNotification?.('Could not steer this message. Shorten it or wait for the running turn to read its queue.');
      return false;
    }
    host.inkRenderer?.addUserMessage?.(content);
    return true;
}

/** Input that keeps its main-conversation meaning while a lane is in view. */
function isMainOnlyLaneInput(text: string): boolean {
    const trimmed = text.trim();
    return trimmed.startsWith('/') || isShellCommand(trimmed) || isLeadingTargetInput(trimmed);
}

export async function handleAgentInkSubmittedInstruction(host: AgentUIRuntimeHost, text: string, metadata?: PeerInstructionMetadata): Promise<void> {
    host.dreamEngine?.recordUserActivity?.();
    const trimmed = text.trim();
    if (
      trimmed.length > 0
      && trimmed.length <= MAX_DREAM_USER_SIGNAL_LENGTH
      && !trimmed.startsWith('/')
      && !isAxoInput(trimmed)
      && !isShellCommand(trimmed)
      && DREAM_USER_SIGNAL_PATTERN.test(trimmed)
    ) {
      host.dreamEngine?.recordUserSignal?.(trimmed);
    }
    // `~axo` is the composer's easter egg; the UI handles it, and it never reaches the model.
    if (isAxoInput(text)) return;
    if (shouldDispatchLiveCommand(host, text)) {
      const normalized = text.trim();
      const { command, args } = host.parseSlashCommand(normalized);
      host.inkRenderer?.addUserMessage?.(normalized);
      try {
        const result = await host.handleSlashCommand(command, args);
        if (result) {
          renderAgentSlashCommandResult(host, command, result);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        host.inkRenderer?.addAssistantMessage?.(`Command error: ${message}`);
      }
      return;
    }

    // While a swarm worker lane is in view, route plain input directly to that worker.
    if (host.viewedSwarmWorkerName && host.swarmManager?.isActive?.() && !isMainOnlyLaneInput(text)) {
      host.swarmManager.post('user', `@${host.viewedSwarmWorkerName} ${text.trim()}`, 'post');
      return;
    }

    // While a lane is in view the composer talks to that lane; commands, `!` and `:alias` keep their meaning.
    const viewedLane = host.laneRuntime?.viewing?.();
    if (viewedLane && !isMainOnlyLaneInput(text)) {
      const delivery = await host.laneRuntime.message(viewedLane.id, text);
      if (!delivery.ok) host.inkRenderer?.addNotification?.(delivery.receipt);
      return;
    }
    // ":alias message" goes straight to that agent, even mid-turn, and never
    // to the model. Local runs and teammates resolve first; any other alias
    // falls through to the peer service.
    const delivery = await deliverAgentTargetMessage(host, text);
    if (delivery) {
      host.inkRenderer?.addUserMessage?.(text.trim());
      host.inkRenderer?.addNotification?.(delivery.receipt);
      return;
    }
    const peerInput = parsePeerInput(text);
    const messaging: PeerClient | undefined = host.peerMessaging;
    if (peerInput.kind === 'direct' && messaging?.policy.enabled) {
      const receipt = await messaging.send({ to: peerInput.alias, content: peerInput.content });
      host.inkRenderer?.addAssistantMessage?.(`To :${peerInput.alias} · ${receipt.state}`);
      return;
    }
    if (isShellCommand(text)) {
      await host.executeImmediateShellCommand(parseShellCommand(text));
      return;
    }

    // The renderer drops an identical submission from the same input burst.
    // Echoing it would show a command that never runs.
    if (host.inkRenderer?.isDuplicateQueuedInstruction?.(text)) return;
    if (!text.trim().startsWith('/')) {
      preemptPendingStartupSuggestion(host);
    }
    echoInkSubmittedInstructionImmediately(host, text);
    if (metadata?.peerReferences.length) host.inkRenderer?.addQueuedInstruction(text, metadata);
    else host.inkRenderer?.addQueuedInstruction(text);

    // If the interactive loop is idle-waiting for the next Composer input,
    // resolve the promise so it can dequeue and process host instruction.
    if (host.inkInstructionResolver) {
      host.inkInstructionResolver();
      host.inkInstructionResolver = null;
    }
  }

export function shouldAgentPreferPtyForImmediateShellCommands(_host: AgentUIRuntimeHost): boolean {
    return false;
  }

export async function executeAgentImmediateShellCommand(host: AgentUIRuntimeHost, shellCmd: string, routeOpts?: ImmediateShellRouteOptions): Promise<ShellCommandResult> {
    const execute = () => host.inkRenderer ? host.executeImmediateShellCommandForInk(shellCmd)
      : host.executeImmediateShellCommandForComposer(shellCmd, routeOpts);
    try {
      return await (host.resourceCoordinator ? withCommandCoordination({ coordinator: host.resourceCoordinator,
        waitTimeoutMs: host.runtime.config.sessions?.communication?.resourceWaitTimeoutMs,
        onWaiting: activity => host.notifyUser?.(`Waiting for resource ${activity.resource} · ${activity.requestId}`),
      }, execute) : execute());
    } finally {
      invalidateSharedGitStatus(host.runtime, host.runtime?.workspaceRoot);
    }
  }

export async function executeAgentImmediateShellCommandForComposer(host: AgentUIRuntimeHost, shellCmd: string, routeOpts?: ImmediateShellRouteOptions): Promise<ShellCommandResult> {
    if (routeOpts) {
      const writer = createImmediateShellCommandBlockWriter(shellCmd, routeOpts);
      const result = await executeShellCommandAsync(shellCmd, host.runtime.workspaceRoot, undefined, {
        onStdout: (chunk) => writer.pushStdout(chunk),
        onStderr: (chunk) => writer.pushStderr(chunk),
      });
      writer.flush();
      return result;
    }

    console.log(chalk.cyan(formatImmediateShellCommandHeader(shellCmd)));
    const result = await executeShellCommandAsync(shellCmd, host.runtime.workspaceRoot, undefined, {
      onStdout: (chunk) => process.stdout.write(chunk),
      onStderr: (chunk) => process.stderr.write(chunk),
    });
    if (!result.success) {
      console.log(chalk.red(result.error || 'Command failed'));
    }
    console.log();
    return result;
  }

export async function executeAgentImmediateShellCommandForInk(host: AgentUIRuntimeHost, shellCmd: string): Promise<ShellCommandResult> {
    if (!host.inkRenderer) {
      return { success: false, error: 'Ink renderer is unavailable' };
    }

    const commandId = host.inkRenderer.startLiveCommand(`! ${shellCmd}`);
    writeAutohandDebugLine(
      `[DEBUG] executeImmediateShellCommandForInk: started ${shellCmd}, commandId=${commandId}`,
      host.writeDebugLine?.bind(host)
    );
    const result = await executeStreamingShellCommand(shellCmd, host.runtime.workspaceRoot, {
      onStdout: (chunk) => {
        writeAutohandDebugLine(`[DEBUG] onStdout chunk: ${JSON.stringify(chunk)}`, host.writeDebugLine?.bind(host));
        host.inkRenderer?.appendLiveCommandOutput(commandId, 'stdout', chunk);
      },
      onStderr: (chunk) => {
        writeAutohandDebugLine(`[DEBUG] onStderr chunk: ${JSON.stringify(chunk)}`, host.writeDebugLine?.bind(host));
        host.inkRenderer?.appendLiveCommandOutput(commandId, 'stderr', chunk);
      },
      preferPty: host.shouldPreferPtyForImmediateShellCommands(),
      columns: process.stdout.columns,
      rows: process.stdout.rows,
    });
    writeAutohandDebugLine(
      `[DEBUG] executeImmediateShellCommandForInk: finished, result=${JSON.stringify(result)}`,
      host.writeDebugLine?.bind(host)
    );
    host.inkRenderer.finishLiveCommand(commandId, result.success, result.error, 'user');
    return result;
  }

export function updateAgentInputLine(host: AgentUIRuntimeHost): void {
    // Just trigger a render - the render function will use current queueInput
    host.forceRenderSpinner();
  }

export function forceRenderAgentSpinner(host: AgentUIRuntimeHost): void {
    if (!host.taskStartedAt) return;

    const elapsed = formatElapsedTime(host.taskStartedAt);
    const currentActual = host.currentTurnActualUsage?.kind === 'actual'
      ? host.currentTurnActualUsage.totalTokens
      : (host.currentTurnActualUsage ? 0 : (host.totalTokensUsed ?? 0));
    const sessionStatus = host.sessionTokenUsageUnavailable || host.currentTurnHadUnavailableUsage
      ? 'unavailable'
      : 'actual';
    const sessionTotal = (host.sessionActualTokensUsed ?? host.sessionTokensUsed ?? 0) + currentActual;
    const tokens = buildHostTokenUsageStatus(host, sessionStatus === 'unavailable')
      ?? formatSessionActualTokens(sessionTotal, sessionStatus);
    const queueCount = host.inkRenderer?.getQueueCount() ?? host.persistentInput.getQueueLength();
    const queueHint = queueCount > 0 ? ` [${queueCount} queued]` : '';
    const verb = host.activityIndicator?.getVerb?.() ?? 'Working';
    const statusLine = `${verb}... (esc to interrupt · ${elapsed} · ${tokens}${queueHint})`;
    const footerLine = host.formatStatusLine();
    host.persistentInput.setStatusLine(footerLine);
    const statusLineSettings = getConfigStatusLineSettings(host.runtime.config);
    host.inkRenderer?.setConfiguredLineExtensions?.(withPeerLineExtension(buildStatusBarExtensions(host.runtime.config, {
      workspaceRoot: host.runtime.workspaceRoot,
      homeDir: os.homedir(),
      gitLabel: resolveStatusLineGitLabel(host),
      sessionDiffStats: host.sessionDiffStatsTracker?.getStats?.(),
      sessionHasFileChanges: host.filesModifiedThisSession === true,
      ...(host.runtime.config?.ui?.statusBar !== undefined ? {
        ...buildStatusBarActivityData(host.inkRenderer?.getState?.(), host.mcpManager?.getServers?.()),
        interactionMode: host.getInteractionMode?.(),
        model: host.runtime.options.model ?? 'unconfigured',
        providerLabel: host.activeProvider ?? host.runtime.config.provider ?? 'openrouter',
        planLabel: host.accountPlan?.label,
        contextPercentLeft: host.contextPercentLeft,
        sessionTokensUsed: sessionTotal,
        sessionTokenUsageUnavailable: sessionStatus === 'unavailable',
        commandHint: t('ui.commandHint'),
      } : {}),
    }), host.peerAwareness?.getPeers?.().length ?? 0));
    host.inkRenderer?.setShowModeLabel?.(statusLineSettings.showModeLabel);
    const usingTerminalRegions = host.isUsingTerminalRegionsForActiveTurn();

    if (host.inkRenderer) {
      // InkRenderer handles its own state updates
      host.inkRenderer.setStatus(`${verb}...`);
      host.inkRenderer.setTokens(tokens);
      return;
    }

    const promptWidth = getPromptBlockWidth(process.stdout.columns);
    const footerText = host.formatSpinnerFooter(footerLine);
    const cacheKey = `${statusLine}|${footerText}|${promptWidth}|${usingTerminalRegions ? 'regions' : 'spinner'}`;

    // Only update if something actually changed
    if (cacheKey === host.lastRenderedStatus) return;
    host.lastRenderedStatus = cacheKey;

    if (usingTerminalRegions) {
      if (host.runtime.spinner?.isSpinning) {
        host.runtime.spinner.stop();
      }
      host.setPersistentInputActivityLine(statusLine);
      return;
    }

    if (!host.runtime.spinner) return;

    const fullText = host.buildSpinnerStatusText(statusLine, footerText);
    host.runtime.spinner.text = fullText;
  }

export function formatAgentSpinnerFooter(_host: AgentUIRuntimeHost, footer: { left: string; right?: string }): string {
    return footer.left + (footer.right ? ` · ${footer.right}` : '');
  }

export function buildAgentSpinnerStatusText(host: AgentUIRuntimeHost, statusLine: string, footerLine?: string): string {
    const promptWidth = getPromptBlockWidth(process.stdout.columns);
    // Ora prefixes the first line with the spinner glyph and a space.
    // Reserve 2 columns so wrapped status lines do not corrupt redraw.
    const statusWidth = Math.max(10, promptWidth - 2);
    const combined = footerLine ? `${statusLine} · ${footerLine}` : statusLine;
    return host.fitSpinnerLine(combined, statusWidth);
  }

export function fitAgentSpinnerLine(_host: AgentUIRuntimeHost, value: string, width: number): string {
    const plain = value.replace(/\u001b\[[0-9;]*m/g, '').replace(/[\x00-\x1F\x7F]/g, '');
    if (width <= 0) {
      return '';
    }
    if (plain.length <= width) {
      return plain;
    }
    if (width === 1) {
      return '…';
    }
    return `${plain.slice(0, width - 1)}…`;
  }

export function setAgentSpinnerStatus(host: AgentUIRuntimeHost, status: string): void {
    const footerLine = host.formatStatusLine();
    host.persistentInput.setStatusLine(footerLine);

    if (host.isUsingTerminalRegionsForActiveTurn()) {
      if (host.runtime.spinner?.isSpinning) {
        host.runtime.spinner.stop();
      }
      host.setPersistentInputActivityLine(status);
      return;
    }

    if (!host.runtime.spinner) {
      return;
    }

    const footerText = footerLine.left + (footerLine.right ? ` · ${footerLine.right}` : '');
    host.runtime.spinner.text = host.buildSpinnerStatusText(status, footerText);
  }

export function startAgentStatusUpdates(host: AgentUIRuntimeHost): void {
    if (host.statusInterval) {
      clearInterval(host.statusInterval);
    }

    // Reset tracking state
    host.lastRenderedStatus = '';

    // Pick a fresh verb for host working session; tips only rotate while idle.
    host.activityIndicator?.next?.();

    // Immediate initial render
    host.forceRenderSpinner();

    // Update every second for elapsed time, but forceRenderSpinner
    // handles deduplication so frequent calls are fine.
    host.statusInterval = setInterval(() => {
      host.forceRenderSpinner();
    }, STATUS_TICK_MS);

    if (process.stdout.isTTY && !host.resizeHandler) {
      host.resizeHandler = () => {
        host.lastRenderedStatus = '';
        if (host.runtime.spinner?.isSpinning) {
          host.runtime.spinner.stop();
          if (!host.isUsingTerminalRegionsForActiveTurn()) {
            host.runtime.spinner.start();
          }
        }
        host.forceRenderSpinner();
      };
      process.stdout.on('resize', host.resizeHandler);
    }
  }

export function stopAgentStatusUpdates(host: AgentUIRuntimeHost): void {
    if (host.statusInterval) {
      clearInterval(host.statusInterval);
      host.statusInterval = null;
    }
    if (host.resizeHandler) {
      process.stdout.off('resize', host.resizeHandler);
      host.resizeHandler = null;
    }
    if (host.isUsingTerminalRegionsForActiveTurn()) {
      host.setPersistentInputActivityLine('');
    }
  }

export function isAgentUsingTerminalRegionsForActiveTurn(host: AgentUIRuntimeHost): boolean {
    return host.persistentInputActiveTurn &&
      process.env.AUTOHAND_TERMINAL_REGIONS !== '0' &&
      !host.useInkRenderer;
  }

export function setAgentPersistentInputActivityLine(host: AgentUIRuntimeHost, activity: string): void {
    const persistentInputWithActivity = host.persistentInput as {
      setActivityLine?: (value: string) => void;
    } | undefined;
    persistentInputWithActivity?.setActivityLine?.(activity);
  }

export function ensureAgentSpinnerRunning(host: AgentUIRuntimeHost): void {
    if (!host.runtime.spinner) {
      return;
    }
    if (host.isUsingTerminalRegionsForActiveTurn()) {
      if (host.runtime.spinner.isSpinning) {
        host.runtime.spinner.stop();
      }
      return;
    }
    if (!host.runtime.spinner.isSpinning) {
      host.runtime.spinner.start();
    }
  }

export function resumeAgentSpinnerAfterModalPause(host: AgentUIRuntimeHost): void {
    if (!host.runtime.spinner) {
      return;
    }
    if (host.isUsingTerminalRegionsForActiveTurn()) {
      return;
    }
    host.runtime.spinner.start();
  }

export async function withAgentModalPause<T>(host: AgentUIRuntimeHost, fn: () => Promise<T>): Promise<T> {
    host.stopStatusUpdates();

    const spinnerWasSpinning = host.runtime.spinner?.isSpinning;
    if (spinnerWasSpinning) {
      host.runtime.spinner?.stop();
    }

    host.persistentInput.pause();
    const renderer = host.inkRenderer;
    let rendererPaused = false;

    try {
      if (renderer) {
        renderer.pause();
        rendererPaused = true;
      }
      return await fn();
    } finally {
      try {
        if (rendererPaused) await renderer?.resume();
      } finally {
        host.persistentInput.resume();

        if (spinnerWasSpinning && host.runtime.spinner) {
          host.resumeSpinnerAfterModalPause();
        }

        host.startStatusUpdates();
      }
    }
  }
