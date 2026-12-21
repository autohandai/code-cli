/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { hasPendingGoalContinuation } from './PostTurnActionCoordinator.js';
import { liveGoalCommand, type RunningGoalCommand } from '../../commands/goal.js';
import { getAutohandAIModel, getProviderDefaultModel, validModelEffort, resolveModelEffort } from '../../providers/modelCatalog.js';
import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'node:path';
import { getContextWindow } from '../context/tokenizer.js';
import { resolveProviderContextWindow } from '../context/contextWindowResolver.js';
import type { AgentAction, ToolActionOutcome } from '../../types.js';
import type { McpServerConfig } from '../../mcp/types.js';
import { GitIgnoreParser } from '../../utils/gitIgnore.js';
import { prepareCoordinatedSessionWorktree } from '../../utils/sessionWorktree.js';
import { WorktreeManager } from '../../actions/worktree.js';
import { getPlanModeManager } from '../../commands/plan.js';
import { showDirectoryAccessModal } from '../../ui/directoryAccessModal.js';
import { showPlanAcceptModal } from '../../ui/planAcceptModal.js';
import { showQuestionModal } from '../../ui/questionModal.js';
import { confirm as unifiedConfirm, isExternalCallbackEnabled } from '../../ui/promptCallback.js';
import { safeSetRawMode } from '../../ui/rawMode.js';
import { isToolAllowedByYolo, normalizeYoloInput, parseYoloPattern } from '../../permissions/yoloMode.js';
import { isAllowedPermissionPrompt, normalizePermissionPromptResponse, type PermissionPromptResult } from '../../permissions/types.js';
import type { Plan } from '../../modes/planMode/types.js';
import { PlanFileStorage } from '../../modes/planMode/PlanFileStorage.js';
import { applyPlanEdits } from '../../modes/planMode/PlanParser.js';
import { openPlanFile } from '../../modes/planMode/openPlanFile.js';
import { renderTerminalMarkdown } from '../immediateCommandRouter.js';
import { formatAssistantMarkdown } from '../../ui/terminalMarkdown.js';
import { writeAutohandDebugLine } from '../../utils/debugLog.js';
import { BARE_SLASH_COMMANDS_DISABLED_MESSAGE } from '../../runtime/bareMode.js';
import { NO_DAEMON_MESSAGE } from '../../runtime/noDaemon.js';
import { buildCommandUseData } from '../../telemetry/commandUsage.js';
import type { CommandUseSurface } from '../../telemetry/types.js';
import type { ThreadLease } from '../agents/SessionThreadBudget.js';
import { withProgramStatusWait } from './AgentProgramStatus.js';
import type { AgentProgramStatus } from './AgentProgramStatus.js';
import { isAdaptiveSkillsEnabled } from '../../skills/feature.js';
import { isWorkflowDiscoveryShortcut } from '../../discovery/preview.js';
import { parseMobileSlashCommand } from '../../mobile/MobileCommand.js';
import { invalidateSharedGitStatus } from './SharedGitStatus.js';

export interface AdmittedInstruction {
  controller: AbortController;
  goalId?: string;
}

export interface AgentCommandRuntimeHost {
  [key: string]: any;
}

export interface CancellableCommandHost {
  programStatus?: Pick<AgentProgramStatus, 'cancel'>;
  activeAbortController: AbortController | null;
  currentInkAbortController: AbortController | null;
  currentInkOnCancel: (() => void) | null;
  runtimeResourceShutdownController: AbortController;
  inkRenderer?: { isRunning(): boolean } | null;
  setupEscListener(controller: AbortController, onCancel: () => void, ctrlCInterrupt?: boolean): () => void;
}

export async function runCancellableAgentCommand<T>(
  host: CancellableCommandHost,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const previous = {
    active: host.activeAbortController,
    ink: host.currentInkAbortController,
    onCancel: host.currentInkOnCancel,
  };
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    host.runtimeResourceShutdownController.signal,
    ...(previous.active ? [previous.active.signal] : []),
  ]);
  signal.throwIfAborted();
  const cancel = () => controller.abort();
  const forwardAbort = () => controller.abort(signal.reason);
  let cleanup = () => {};
  host.activeAbortController = controller;
  host.currentInkAbortController = controller;
  host.currentInkOnCancel = cancel;
  try {
    signal.addEventListener('abort', forwardAbort, { once: true });
    if (!host.inkRenderer?.isRunning()) cleanup = host.setupEscListener(controller, cancel, true);
    return await operation(signal);
  } finally {
    signal.removeEventListener('abort', forwardAbort);
    if (signal.aborted) host.programStatus?.cancel();
    cleanup();
    if (host.activeAbortController === controller) host.activeAbortController = previous.active;
    if (host.currentInkAbortController === controller) host.currentInkAbortController = previous.ink;
    if (host.currentInkOnCancel === cancel) host.currentInkOnCancel = previous.onCancel;
  }
}

interface SkillSummary {
  name: string;
  description?: string;
  source: string;
  path?: string;
  isActive: boolean;
  'allowed-tools'?: unknown;
}

interface SimilarSkillMatch {
  skill: {
    name: string;
  };
}

const INTERACTIVE_SLASH_COMMANDS = new Set([
  '/browser', '/chrome', '/hooks', '/feedback', '/permissions', '/login', '/logout', '/account',
  '/agents-new', '/agents new', '/resume', '/theme', '/language',
  '/model', '/skills', '/skills install', '/skills-install',
  '/skills new', '/skills-new', '/mcp', '/mcp install', '/mcp-install',
  '/squad', '/peers', '/whatityped', '/status', '/sync',
  '/cloud', '/handoff', '/handoff cloud', '/open',
]);

/** Operational command results that belong with the fixed composer controls. */
const FIXED_COMPOSER_RESULT_COMMANDS = new Set(['/tasks', '/team', '/teams', '/squad', '/swarm', '/dream']);
const MARKDOWN_REPORT_COMMANDS = new Set(['/pr-review', '/deslop', '/tester', '/changelog']);
const DISCOVERY_SCAN_NOTICE = 'Scanning this workspace for workflows… Esc to cancel.';

export function shouldRenderSlashCommandResultInComposer(command: string): boolean {
  return FIXED_COMPOSER_RESULT_COMMANDS.has(command);
}

/** Whether a command's result is a markdown document rather than preformatted rows. */
function isMarkdownSlashCommandResult(command: string, result: string): boolean {
  return MARKDOWN_REPORT_COMMANDS.has(command) && !result.startsWith('Usage:');
}

/** A slash command result as printed to stdout when no Ink renderer is running to show it. */
export function formatAgentSlashCommandResultForStdout(command: string, result: string): string {
  return isMarkdownSlashCommandResult(command, result)
    ? formatAssistantMarkdown(result)
    : renderTerminalMarkdown(result);
}

/**
 * Route selected operational results into the fixed bottom UI without changing
 * the transcript behavior of every other slash command.
 */
export function renderAgentSlashCommandResult(
  host: AgentCommandRuntimeHost,
  command: string,
  result: string,
): boolean {
  const collapsedSummary: string | undefined = host.collapsedCommandResultSummary;
  host.collapsedCommandResultSummary = undefined;
  if (!host.inkRenderer?.isRunning?.()) {
    return false;
  }
  if (collapsedSummary && host.inkRenderer.addToolOutput) {
    // A tool result is the transcript's one expandable entry: the summary is its row, the result its details.
    host.inkRenderer.addToolOutput(collapsedSummary, true, '', undefined, result);
  } else if (shouldRenderSlashCommandResultInComposer(command)) {
    host.inkRenderer.setCommandResult?.(command, result);
  } else {
    host.inkRenderer.addAssistantMessage?.(result, isMarkdownSlashCommandResult(command, result));
  }
  return true;
}

export function applyAgentAcpMode(host: AgentCommandRuntimeHost, modeId: string): void {
    const unrestricted = modeId === 'unrestricted' || modeId === 'full-access' || modeId === 'auto-mode';
    const restricted = modeId === 'restricted' || modeId === 'dry-run';

    host.runtime.options.yes = unrestricted;
    host.runtime.options.unrestricted = unrestricted;
    host.runtime.options.restricted = modeId === 'restricted';
    host.runtime.options.dryRun = modeId === 'dry-run';

    if (restricted) {
      host.permissionManager.setMode('restricted');
      return;
    }
    if (unrestricted) {
      host.permissionManager.setMode('unrestricted');
      return;
    }
    host.permissionManager.setMode('interactive');
  }

export function applyAgentAcpModel(host: AgentCommandRuntimeHost, modelId: string): void {
    host.runtime.options.model = modelId;

    const provider = host.activeProvider ?? host.runtime.config.provider ?? 'openrouter';
    const config = host.runtime.config;
    if (provider === 'autohandai' && config.autohandai?.plan !== 'local') {
      const reasoningEffort = resolveModelEffort(getAutohandAIModel(modelId), config.autohandai?.reasoningEffort);
      host.runtime.config = { ...config, autohandai: { ...config.autohandai, model: modelId, reasoningEffort } };
      host.llm.setReasoningEffort?.(reasoningEffort);
    }
    const providerConfig = host.runtime.config[provider] as { model?: string; contextWindow?: number } | undefined;
    if (providerConfig) {
      providerConfig.model = modelId;
    }

    writeAutohandDebugLine(`[DEBUG] Model changed via ACP: provider=${provider}, model=${modelId}`, host.writeDebugLine?.bind(host));

    host.llm.setModel(modelId);
    host.contextWindow = getContextWindow(
      modelId,
      resolveProviderContextWindow(host.runtime.config, provider, modelId),
    );
    host.contextOrchestrator.setModel(modelId);
    host.contextOrchestrator.setContextWindow?.(host.contextWindow);
    host.contextPercentLeft = 100;
    host.syncProviderModelStatusLine(provider);
    host.emitStatus();
  }

export function applyAgentAcpConfigOption(host: AgentCommandRuntimeHost, configId: string, value: string): void {
    if (configId === 'reasoning_effort') {
      const config = host.runtime.config;
      if ((host.activeProvider ?? config.provider) === 'autohandai' && config.autohandai?.plan !== 'local') {
        const model = host.runtime.options?.model ?? config.autohandai?.model ?? getProviderDefaultModel('autohandai');
        const effort = validModelEffort(getAutohandAIModel(model), value);
        if (!effort) return;
        host.runtime.config = {
          ...config,
          autohandai: { ...config.autohandai, reasoningEffort: effort },
        };
        host.llm.setReasoningEffort?.(effort);
      }
      return;
    }

    if (configId === 'thinking_level') {
      if (value === 'none' || value === 'normal' || value === 'extended') {
        host.runtime.options.thinking = value;
      }
      return;
    }

    if (configId === 'auto_commit') {
      host.runtime.options.autoCommit = value === 'on';
      return;
    }

    if (configId === 'context_compact') {
      host.contextOrchestrator.applyAcpConfig(configId, value);
    }
  }

export async function connectAgentAcpMcpServers(host: AgentCommandRuntimeHost, configs: McpServerConfig[]): Promise<void> {
    if (configs.length > 0 && host.runtime.options.daemon === false) throw new Error(NO_DAEMON_MESSAGE);
    if (configs.length === 0) {
      return;
    }
    await host.mcpManager.connectAll(configs);
    host.syncMcpTools();
  }

export async function runAgentSlashCommandWithInput(host: AgentCommandRuntimeHost, command: string, args: string[]): Promise<string | null> {
    if (host.runtime.options.bare) {
      return BARE_SLASH_COMMANDS_DISABLED_MESSAGE;
    }

    const queueEnabled = host.runtime.config.agent?.enableRequestQueue !== false;
    const isInteractive = INTERACTIVE_SLASH_COMMANDS.has(command);
    const canUsePersistentInput =
      process.stdout.isTTY && process.stdin.isTTY && queueEnabled && !host.inkRenderer && !isInteractive;

    let cleanupConsoleBridge: () => void = () => {};

    if (canUsePersistentInput) {
      host.persistentInput.start();
      host.persistentInputActiveTurn = true;
      // Install console bridge so console.log output from slash commands
      // (e.g. /learn progress messages) routes through writeAbove() into
      // the scroll region instead of landing on the fixed-region status line.
      cleanupConsoleBridge = host.installPersistentConsoleBridge();
    }

    try {
      // The collector is a silent child process that takes seconds on a real
      // repository; without this line the session looks as if nothing happened.
      if (command === '/discovery' && args.length === 0 && host.inkRenderer?.isRunning?.()) {
        host.inkRenderer.addNotification?.(DISCOVERY_SCAN_NOTICE, { placement: 'transcript' });
      }
      if (command === '/clear' || command === '/discovery') {
        return await runCancellableAgentCommand(host as CancellableCommandHost, () => host.handleSlashCommand(command, args));
      }
      const result = await host.handleSlashCommand(command, args);
      return result;
    } finally {
      if (host.persistentInputActiveTurn) {
        // Preserve any text the user typed while the slash command ran.
        // Prefer current input; if empty, take the first queued item as seed
        // so the user can review before submitting. Do NOT auto-process
        // queued items from a slash command context.
        const typed = host.persistentInput.getCurrentInput();
        if (typed.trim()) {
          host.promptSeedInput = typed;
        } else if (host.persistentInput.hasQueued()) {
          const first = host.persistentInput.dequeue();
          if (first) {
            host.promptSeedInput = first.text;
          }
        }
        // Drain remaining queued items — they should not be auto-processed
        while (host.persistentInput.hasQueued()) {
          host.persistentInput.dequeue();
        }
        host.persistentInput.stop();
        host.persistentInputActiveTurn = false;
      }
      cleanupConsoleBridge();
    }
  }

export function hasInteractiveTurnWork(host: AgentCommandRuntimeHost): boolean {
  return Boolean(host.isInstructionActive || host.admittedInstruction || host.processingInteractiveTurn
    || host.pendingGoalControl || hasPendingGoalContinuation(host.pendingInkInstructions));
}

export async function handleAgentSlashCommand(
  host: AgentCommandRuntimeHost,
  command: string,
  args: string[] = [],
  surface: CommandUseSurface = 'interactive',
): Promise<string | null> {
    const admitted: AdmittedInstruction | undefined = host.admittedInstruction;
    const liveControl = surface === 'interactive' && liveGoalCommand(command, args) === 'control' && hasInteractiveTurnWork(host);
    const target = liveControl ? {
      goalId: host.goalActivitySnapshot?.goal?.goalId,
      interrupt: (stoppedGoalId: string) => {
        if (admitted?.goalId === stoppedGoalId) admitted.controller.abort();
      },
    } : undefined;
    const execute = () => handleStableAgentSlashCommand(host, command, args, surface, target);
    const dispatch = () => host.extensionReloadController
      ? host.extensionReloadController.withStableExtensions(execute) : execute();
    if (!target) return dispatch();

    // Serialize rapid controls in submit order, retaining each command's original target.
    const result: Promise<string | null> = host.pendingGoalControl ? host.pendingGoalControl.then(dispatch) : dispatch();
    const settled = result.then(() => {}, () => {});
    host.pendingGoalControl = settled;
    try {
      return await result;
    } finally {
      if (host.pendingGoalControl === settled) host.pendingGoalControl = undefined;
    }
}

async function handleStableAgentSlashCommand(
  host: AgentCommandRuntimeHost,
  command: string,
  args: string[],
  surface: CommandUseSurface,
  target?: RunningGoalCommand,
): Promise<string | null> {
    if (host.runtime.options.daemon === false && ['/browser', '/chrome', '/mcp', '/mcp install', '/mcp-install', '/squad', '/traces', '/hooks', '/repeat'].includes(command)) {
      return NO_DAEMON_MESSAGE;
    }
    if (host.runtime.options.bare) {
      return BARE_SLASH_COMMANDS_DISABLED_MESSAGE;
    }

    const tracking = host.telemetryManager?.trackCommand(buildCommandUseData({
      command,
      args,
      knownSubcommands: host.slashHandler.getKnownSubcommands(command),
      surface,
    })).catch(() => {});

    if (!target) await tracking;

    // /mcp depends on background startup state (notably MCP auto-connect).
    // Ensure startup init is settled before rendering server status/actions.
    if (command === '/mcp' || command === '/mcp install') {
      await host.ensureInitComplete();
      host.flushMcpStartupSummaryIfPending();
    }

    // A summary belongs to the command that set it; one whose result was never rendered must not outlive it.
    host.collapsedCommandResultSummary = undefined;
    const result = target ? await host.slashHandler.handle(command, args, target) : await host.slashHandler.handle(command, args);
    if (command === '/mcp' || command === '/mcp install') {
      host.syncMcpTools();
    }
    return result;
  }

export function isAgentSlashCommand(host: AgentCommandRuntimeHost, input: string): boolean {
    return input.trim().startsWith('/') || isWorkflowDiscoveryShortcut(input, host.skillsRegistry, host.runtime?.options?.bare);
  }

export function isAgentSlashCommandSupported(host: AgentCommandRuntimeHost, command: string): boolean {
    if (host.runtime.options.bare) {
      return false;
    }

    return host.slashHandler.isCommandSupported(command);
  }

export function parseAgentSlashCommand(host: AgentCommandRuntimeHost, input: string): { command: string; args: string[] } {
    if (isWorkflowDiscoveryShortcut(input, host.skillsRegistry, host.runtime?.options?.bare)) return { command: '/discovery', args: [] };
    const mobile = parseMobileSlashCommand(input);
    if (mobile) return mobile;
    const trimmed = input.trim();
    const parts = trimmed.split(/\s+/);

    if (parts[0] === '/autoresearch') {
      // Evaluator commands can be quoted shell snippets; the objective is ordinary prose.
      const tokens = /(--(?:measure|checks)(?:-command)?)(?:=|\s+)(?:"((?:[^"\\]|\\.)*)"|'([^']*)')(?=\s|$)|\S+/gs;
      const args = Array.from(trimmed.slice(parts[0].length).matchAll(tokens), ([word, flag, doubleQuoted, singleQuoted]) => {
        if (!flag) return word;
        const command = singleQuoted ?? doubleQuoted.replace(/\\(["\\])/g, '$1');
        return `${flag}=${command}`;
      });
      return { command: parts[0], args };
    }

    // Check for two-word commands like "/skills install", "/mcp install"
    const twoWordCommands = ['/skills install', '/skills new', '/skills use', '/agents new', '/mcp install', '/handoff session', '/handoff web', '/handoff cloud'];
    const potentialTwoWord = parts.slice(0, 2).join(' ');

    if (twoWordCommands.includes(potentialTwoWord)) {
      return {
        command: potentialTwoWord,
        args: parts.slice(2),
      };
    }

    return {
      command: parts[0],
      args: parts.slice(1),
    };
  }

export async function confirmAgentDangerousAction(host: AgentCommandRuntimeHost, message: string, context?: { tool?: string; path?: string; command?: string }): Promise<PermissionPromptResult> {
    const forcePrompt = context?.tool
      ? host.permissionManager?.hasPlanPermissionPolicy?.({ ...context, tool: context.tool }) === true
      : false;
    const normalizedYolo = normalizeYoloInput(host.runtime.options.yolo as string | boolean | undefined);
    if (!forcePrompt && normalizedYolo && context?.tool) {
      try {
        const pattern = parseYoloPattern(normalizedYolo);
        if (isToolAllowedByYolo(context.tool, pattern)) {
          return { decision: 'allow_once' };
        }
      } catch {
        // Ignore malformed runtime YOLO values here; CLI validation handles normal entrypoints.
      }
    }

    if (!forcePrompt && (host.runtime.options.yes || host.runtime.options.unrestricted || host.runtime.config.ui?.autoConfirm)) {
      return { decision: 'allow_once' };
    }

    const promptContext = context?.tool
      ? { tool: context.tool, path: context.path, command: context.command }
      : undefined;
    let decision: PermissionPromptResult;

    // Use confirmation callback if set (e.g., RPC mode)
    if (host.confirmationCallback) {
      decision = normalizePermissionPromptResponse(await withProgramStatusWait('permission', message, () => host.confirmationCallback(message, context)));
    } else if (isExternalCallbackEnabled()) {
      decision = normalizePermissionPromptResponse(await withProgramStatusWait('permission', message, () => unifiedConfirm(message, promptContext, { forcePrompt, nonInteractive: host.runtime.isCommandMode === true || Boolean(host.runtime.options.prompt) || !process.stdin.isTTY })));
    } else {
      host.notificationService.notify(
        { body: message, reason: 'confirmation' },
        host.getNotificationGuards()
      ).catch(() => {});

      decision = await withProgramStatusWait('permission', message, () => host.withModalPause(async () => {
        // Reset stdin to cooked mode for Modal prompts
        const wasRaw = process.stdin.isTTY && (process.stdin as any).isRaw;
        if (wasRaw) {
          safeSetRawMode(process.stdin as NodeJS.ReadStream, false);
        }
        return unifiedConfirm(message, promptContext, { forcePrompt, nonInteractive: host.runtime.isCommandMode === true || Boolean(host.runtime.options.prompt) || !process.stdin.isTTY });
      }));
    }

    if (context?.tool) {
      await host.permissionManager.applyPromptDecision(
        {
          tool: context.tool,
          path: context.path,
          command: context.command,
        },
        decision
      );
      if (!isAllowedPermissionPrompt(decision)) {
        await host.hookManager.executeHooks('permission-denied', {
          tool: context.tool,
          path: context.path,
          command: context.command,
          permissionType: decision.decision,
        });
      }
    }

    return decision;
  }

export function setAgentDirectoryAccessCallback(host: AgentCommandRuntimeHost, callback: (path: string, reason?: string) => Promise<string | undefined>): void {
    host.directoryAccessCallback = callback;
  }

export async function requestAgentDirectoryAccess(host: AgentCommandRuntimeHost, dirPath: string, reason?: string): Promise<string | undefined> {
    // In yolo/yes/unrestricted mode, auto-grant
    const normalizedYolo = normalizeYoloInput(host.runtime.options.yolo as string | boolean | undefined);
    if (normalizedYolo || host.runtime.options.yes || host.runtime.options.unrestricted) {
      return dirPath;
    }

    // Use callback if set (e.g., RPC mode)
    if (host.directoryAccessCallback) {
      return withProgramStatusWait('permission', reason ?? 'Directory access requested', () => host.directoryAccessCallback(dirPath, reason));
    }

    // Interactive mode - show modal prompt via Ink
    if (host.useInkRenderer && host.inkRenderer) {
      return withProgramStatusWait('permission', reason ?? 'Directory access requested', () => host.withModalPause(async () => {
        const result = await showDirectoryAccessModal({ path: dirPath, reason });
        return result ? dirPath : undefined;
      }));
    }

    // Fallback - no callback and no Ink renderer
    return undefined;
  }

function cancelFollowupQuestion(host: AgentCommandRuntimeHost): string {
  host.consecutiveCancellations++;
  console.log(chalk.yellow('\n  (Question cancelled)\n'));
  return '<answer>User cancelled this question. Do NOT call ask_followup_question again. Continue with your best judgment or provide a final response.</answer>';
}

export async function executeAgentAskFollowupQuestion(host: AgentCommandRuntimeHost, question: string, suggestedAnswers?: string[]): Promise<string> {
    if (host.followupQuestionCallback) {
      try {
        const answer = await withProgramStatusWait('question', question, () => host.followupQuestionCallback(question, suggestedAnswers));
        if (answer === null) {
          return cancelFollowupQuestion(host);
        }
        if (typeof answer === 'string' && answer.trim()) {
          host.consecutiveCancellations = 0;
          console.log(chalk.green(`\n✓ Answer: ${answer}\n`));
          return `<answer>${answer}</answer>`;
        }
      } catch {
        // An unavailable remote channel can still fall back to a local interactive prompt.
      }
    }

    const ci = process.env.CI?.toLowerCase();
    const interactive = process.stdin.isTTY === true
      && process.stdout.isTTY === true
      && ci !== '1' && ci !== 'true'
      && process.env.AUTOHAND_NON_INTERACTIVE !== '1'
      && host.runtime.isRpcMode !== true
      && host.runtime.isCommandMode !== true
      && !host.runtime.options.prompt;
    if (!interactive) {
      console.log(chalk.yellow(`\n❓ ${question}`));
      console.log(chalk.gray('  (Question unanswered: no response channel is available)\n'));
      return '<unanswered>No user answer was collected because no interactive input or response channel is available. This is not user consent or approval. Do NOT call ask_followup_question again. Continue using existing instructions when possible; if the missing information is essential, report the blocker instead of inventing an answer.</unanswered>';
    }

    host.notificationService.notify(
      { body: `Question: ${question.slice(0, 100)}`, reason: 'question' },
      host.getNotificationGuards()
    ).catch(() => {});

    return withProgramStatusWait('question', question, () => host.withModalPause(async () => {
      const answer = await showQuestionModal({
        question,
        suggestedAnswers
      });

      if (answer === null) {
        return cancelFollowupQuestion(host);
      }

      host.consecutiveCancellations = 0;
      console.log(chalk.green(`\n✓ Answer: ${answer}\n`));
      return `<answer>${answer}</answer>`;
    }));
  }

/** Shows a plan the way its author wrote it: goal, steps, detail and risks, not a flattened list. */
function printPlan(plan: Plan, filePath: string): void {
  const rule = chalk.cyan('─'.repeat(60));
  console.log(`\n${rule}`);
  console.log(chalk.cyan.bold('📋 Plan'));
  console.log(rule);
  console.log(renderTerminalMarkdown(plan.rawText.trim()));
  console.log(rule);
  console.log(chalk.gray(`  Saved to: ${filePath}`));
  console.log(`${rule}\n`);
}

export async function handleAgentPlanCreated(_host: AgentCommandRuntimeHost, plan: Plan, filePath: string): Promise<string> {
    const planManager = getPlanModeManager();
    printPlan(plan, filePath);

    // Guard: if plan mode is not enabled, just save the plan without
    // interacting with the manager. This prevents state corruption when
    // the LLM calls `plan` outside plan mode (which should no longer
    // happen since the tool is gated, but we keep this as a safety net).
    if (!planManager.isEnabled()) {
      return `Plan saved to ${filePath}. Plan mode is not active — enable it with /plan to use the acceptance flow.`;
    }

    planManager.setPlan(plan);

    return `Plan saved to ${filePath} (${plan.steps.length} step(s)).\n\nCall \`exit_plan_mode\` when you are ready to present the plan to the user for approval.`;
  }

/**
 * Picks up what the user changed in the saved plan file while the review
 * prompt was open. A file that cannot be read back leaves the plan as presented.
 */
async function adoptPlanFileEdits(plan: Plan): Promise<{ plan: Plan; edited: boolean }> {
  try {
    const saved = await new PlanFileStorage().loadPlan(plan.id);
    const edited = saved ? applyPlanEdits(plan, saved) : null;
    if (edited) {
      getPlanModeManager().setPlan(edited);
      return { plan: edited, edited: true };
    }
  } catch {
    // Fall through to the plan as presented.
  }
  return { plan, edited: false };
}

function describeAcceptedPlan(plan: Plan, edited: boolean): string {
  const steps = `Steps:\n${plan.steps.map(s => `${s.number}. ${s.description}`).join('\n')}`;
  return edited
    ? `The user edited the plan before accepting it. Follow the edited plan, not the one you wrote.\n\n${steps}\n\nFull plan:\n${plan.rawText}`
    : steps;
}

export async function handleAgentExitPlanMode(
  host: AgentCommandRuntimeHost,
  _summary?: string,
): Promise<ToolActionOutcome> {
    const planManager = getPlanModeManager();

    // Guard: must be in plan mode
    if (!planManager.isEnabled()) {
      const error = 'Plan mode is not active. You can only call `exit_plan_mode` when plan mode is enabled.';
      return { success: false, kind: 'validation', error };
    }

    const plan = planManager.getPlan();
    if (!plan) {
      const error = 'No plan has been created yet. Call the `plan` tool first to create a plan before calling `exit_plan_mode`.';
      return { success: false, kind: 'validation', error };
    }
    if (planManager.getPhase() !== 'planning') {
      const error = `Plan ${plan.id} is already executing. Continue the accepted plan instead of calling \`exit_plan_mode\` again.`;
      return { success: false, kind: 'validation', error };
    }

    const nonInteractive = Boolean(host.runtime.options.prompt)
      || !process.stdin.isTTY
      || process.env.CI === '1'
      || process.env.CI === 'true'
      || process.env.AUTOHAND_NON_INTERACTIVE === '1';
    if (host.runtime.options.plan && nonInteractive) {
      const output = 'Plan ready for review. Staying in planning mode. Do not execute the plan; summarize it for the user and stop.';
      host.conversation.addSystemNote(output);
      return { success: true, output };
    }

    // Explicit startup planning always requires a user decision before execution.
    if (!host.runtime.options.plan && (host.runtime.options.yes || host.runtime.options.unrestricted || process.env.CI === '1' || process.env.AUTOHAND_NON_INTERACTIVE === '1')) {
      const config = planManager.acceptPlan('auto_accept');
      console.log(chalk.yellow('  (Auto-accepted in non-interactive mode)\n'));
      host.conversation.addSystemNote(
        `Plan accepted with option: ${config.option}. You may now proceed to execution.`
      );
      return {
        success: true,
        output: `Plan accepted with option: ${config.option}. Starting execution...`,
      };
    }

    // Get acceptance options from PlanModeManager
    const acceptOptions = planManager.getAcceptOptions();
    const filePath = path.join(new PlanFileStorage().getPlansDirectory(), `${plan.id}.md`);

    return withProgramStatusWait('permission', 'Review and approve the plan', () => host.withModalPause(async () => {
      const result = await showPlanAcceptModal({
        planFilePath: filePath,
        options: acceptOptions.map(opt => ({
          id: opt.id,
          label: opt.label,
          shortcut: opt.shortcut
        })),
        onOpenPlan: () => openPlanFile(filePath),
      });

      // Handle result
      if (result.type === 'cancel') {
        console.log(chalk.yellow('\n  Plan not accepted. You can revise and try again.\n'));
        host.conversation.addSystemNote(
          'The user has reviewed the plan and did not accept it yet. ' +
          'Do NOT call the `plan` tool again automatically. ' +
          'Instead, ask the user what changes they would like, or provide your response summarizing the current plan.'
        );
        return {
          success: true,
          output: 'Plan not accepted. Staying in planning mode for revisions.',
        } satisfies ToolActionOutcome;
      }

      if (result.type === 'custom' && result.customText) {
        console.log(chalk.yellow(`\n  Feedback received: ${result.customText}\n`));
        host.conversation.addSystemNote(
          'The user has reviewed the plan and provided feedback. ' +
          'Do NOT call the `plan` tool again automatically. ' +
          'Revise the plan based on the user feedback and present the updated plan.'
        );
        return {
          success: true,
          output: `User feedback on plan: ${result.customText}. Please revise the plan accordingly.`,
        } satisfies ToolActionOutcome;
      }

      if (result.type === 'option' && result.optionId) {
        const selectedOption = acceptOptions.find(opt => opt.id === result.optionId);
        if (selectedOption) {
          const accepted = await adoptPlanFileEdits(plan);
          const config = planManager.acceptPlan(selectedOption.id);
          host.permissionManager?.setPlanEditApproval(config.autoAcceptEdits ? 'auto' : 'manual');

          console.log(chalk.green(`\n✓ Plan accepted: ${selectedOption.label}`));
          if (accepted.edited) {
            console.log(chalk.gray('  Using the plan as you edited it in the file.'));
          }
          if (config.clearContext) {
            console.log(chalk.gray('  Context will be cleared for fresh execution.'));
            await host.resetConversationContext();
            console.log(chalk.gray('  Context cleared for fresh execution.'));
          }
          if (config.autoAcceptEdits) {
            console.log(chalk.gray('  Edits will be auto-accepted.'));
          }
          console.log();

          host.conversation.addSystemNote(
            `Plan accepted with option: ${config.option}. You may now proceed to execution.`
          );
          return {
            success: true,
            output: `Plan accepted with option: ${config.option}. Ready for execution.\n\n${describeAcceptedPlan(accepted.plan, accepted.edited)}`,
          } satisfies ToolActionOutcome;
        }
      }

      // Default: accept with manual approve if result wasn't recognized
      const accepted = await adoptPlanFileEdits(plan);
      planManager.acceptPlan('manual_approve');
      host.permissionManager?.setPlanEditApproval('manual');
      console.log(chalk.green('\n✓ Plan accepted with manual approval for edits.\n'));
      host.conversation.addSystemNote(
        'Plan accepted with option: manual_approve. You may now proceed to execution.'
      );

      return {
        success: true,
        output: `Plan accepted. Starting execution with manual edit approval.\n\n${describeAcceptedPlan(accepted.plan, accepted.edited)}`,
      } satisfies ToolActionOutcome;
    }));
  }

export function resolveAgentWorkspacePath(host: AgentCommandRuntimeHost, relativePath: string): string {
    const resolved = path.isAbsolute(relativePath)
      ? path.resolve(relativePath)
      : path.resolve(host.runtime.workspaceRoot, relativePath);
    const allowedRoots = host.files.getAllowedDirectories?.()
      ?? [host.runtime.workspaceRoot, ...(host.runtime.additionalDirs ?? [])];

    let probe = resolved;
    let realPath = resolved;

    while (true) {
      try {
        const realProbe = fs.realpathSync(probe);
        realPath = probe === resolved
          ? realProbe
          : path.join(realProbe, path.relative(probe, resolved));
        break;
      } catch {
        const parent = path.dirname(probe);
        if (parent === probe) {
          break;
        }
        probe = parent;
      }
    }

    for (const allowedRoot of allowedRoots) {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(allowedRoot);
      } catch {
        realRoot = path.resolve(allowedRoot);
      }

      const rootWithSep = realRoot.endsWith(path.sep)
        ? realRoot
        : `${realRoot}${path.sep}`;

      if (realPath === realRoot || realPath.startsWith(rootWithSep)) {
        return resolved;
      }
    }

    const allowedDirsList = allowedRoots.join(', ');
    throw new Error(
      `Path ${relativePath} escapes the allowed directories: ${allowedDirsList}. ` +
      'Tell the user to grant access with /add-dir <path> for this session or restart with --add-dir <path>.'
    );
  }

export async function switchAgentWorkspaceContext(host: AgentCommandRuntimeHost, workspaceRoot: string): Promise<void> {
    const previousWorkspaceRoot = host.runtime.workspaceRoot;
    const workspaceChange: ThreadLease | undefined = workspaceRoot !== previousWorkspaceRoot
      ? host.sessionThreadBudget?.beginWorkspaceChange()
      : undefined;
    try {
      invalidateSharedGitStatus(host.runtime, previousWorkspaceRoot);
      invalidateSharedGitStatus(host.runtime, workspaceRoot);
      host.runtime.workspaceRoot = workspaceRoot;
      host.memoryManager.setWorkspace(workspaceRoot);
      host.hookManager.setWorkspaceRoot(workspaceRoot);
      host.files.setWorkspaceRoot(workspaceRoot);
      host.persistentInput.setWorkspaceRoot(workspaceRoot);
      host.ignoreFilter = new GitIgnoreParser(workspaceRoot, []);
      host.workspaceFileCollector.setWorkspace(workspaceRoot, host.ignoreFilter);
      if (host.inkRenderer?.isRunning?.()) {
        void host.workspaceFileCollector.collectWorkspaceFiles().catch(() => {});
      }
      await host.skillsRegistry.setWorkspace(workspaceRoot);
    } finally {
      await workspaceChange?.release();
    }
  }

export async function enterAgentSessionWorktree(host: AgentCommandRuntimeHost, name?: string): Promise<string> {
    if (host.sessionWorktreeState) {
      return `Already inside worktree ${host.sessionWorktreeState.worktreePath} (${host.sessionWorktreeState.branchName}). Exit it first with exit_worktree.`;
    }

    const workspaceChange: ThreadLease | undefined = host.sessionThreadBudget?.beginWorkspaceChange();
    try {
      const originalWorkspaceRoot = host.runtime.workspaceRoot;
      const info = await prepareCoordinatedSessionWorktree({
        cwd: originalWorkspaceRoot,
        worktree: name ?? true,
        mode: 'cli',
      });

      host.sessionWorktreeState = {
        ...info,
        originalWorkspaceRoot,
      };

      await host.switchWorkspaceContext(info.worktreePath);

      return [
        `Entered worktree ${info.worktreePath}.`,
        `Branch: ${info.branchName}${info.createdBranch ? ' (new)' : ''}`,
        `Original workspace: ${originalWorkspaceRoot}`,
      ].join('\n');
    } finally {
      await workspaceChange?.release();
    }
  }

export function handleAgentSkillTool(
  host: AgentCommandRuntimeHost,
  action: Extract<AgentAction, { type: 'skill' }>,
): ToolActionOutcome {
    if (action.command === 'search') {
      const query = action.name?.trim();
      if (!query) throw new Error('skill search requires a query in the "name" argument.');
      const matches = host.skillsRegistry.getSkillRuntime().search(query);
      return { success: true, output: JSON.stringify(matches.map(({ entry, score }: import('../../skills/SkillRuntime.js').SkillSearchMatch) => ({
        name: entry.name, description: entry.description, reference: entry.reference, source: entry.source, scope: entry.scope, quality: entry.quality, automatic: entry.automatic, score,
      })), null, 2) };
    }
    if (action.command === 'list') {
      if (host.runtime?.config && isAdaptiveSkillsEnabled(host.runtime.config)) {
        return { success: true, output: JSON.stringify(host.skillsRegistry.getSkillRuntime().list().map((entry: import('../../skills/SkillRuntime.js').SkillCatalogEntry) => ({
          name: entry.name, description: entry.description, reference: entry.reference, source: entry.source, scope: entry.scope, quality: entry.quality, automatic: entry.automatic,
        })), null, 2) };
      }
      const skills = host.skillsRegistry.listSkills().map((skill: SkillSummary) => ({
        name: skill.name,
        description: skill.description,
        source: skill.source,
        active: skill.isActive,
      }));
      return { success: true, output: JSON.stringify(skills, null, 2) };
    }

    if (!action.name?.trim()) {
      throw new Error(`skill ${action.command} requires a "name" argument.`);
    }

    const name = action.name.trim();
    const skill = host.skillsRegistry.getSkill(name);
    if (!skill) {
      const similar = host.skillsRegistry.findSimilar(name, 0.2)
        .slice(0, 3)
        .map((match: SimilarSkillMatch) => match.skill.name);
      const suggestion = similar.length > 0
        ? `\nDid you mean: ${similar.join(', ')}`
        : '';
      const error = `Skill "${name}" not found.${suggestion}`;
      return { success: false, kind: 'validation', error };
    }

    if (action.command === 'info') {
      return {
        success: true,
        output: JSON.stringify({
          name: skill.name,
          description: skill.description,
          source: skill.source,
          path: skill.path,
          active: skill.isActive,
          reference: host.skillsRegistry.getSkillReference?.(skill),
          allowedTools: skill['allowed-tools'] ?? null,
        }, null, 2),
      };
    }

    if (action.command === 'activate') {
      if (skill.isActive) {
        return { success: true, output: `Skill "${name}" is already active.` };
      }
      const success = host.skillsRegistry.activateSkill(name, 'agent');
      return success
        ? { success: true, output: `Activated skill: ${name}\n${skill.description}` }
        : {
            success: false,
            kind: 'operational',
            error: `Failed to activate skill: ${name}`,
          };
    }

    if (action.command === 'deactivate') {
      if (!skill.isActive) {
        return { success: true, output: `Skill "${name}" is not active.` };
      }
      const success = host.skillsRegistry.deactivateSkill(name);
      return success
        ? { success: true, output: `Deactivated skill: ${name}` }
        : {
            success: false,
            kind: 'operational',
            error: `Failed to deactivate skill: ${name}`,
          };
    }

    throw new Error(`Unsupported skill command: ${action.command}`);
  }

export async function executeAgentSleepTool(host: AgentCommandRuntimeHost, seconds: number, reason?: string): Promise<string> {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error('sleep requires a non-negative "seconds" argument.');
    }
    if (seconds > 300) {
      throw new Error('sleep cannot exceed 300 seconds.');
    }

    await host.sleep(seconds * 1000);
    const units = seconds === 1 ? 'second' : 'seconds';
    return reason
      ? `Slept for ${seconds} ${units}.\nReason: ${reason}`
      : `Slept for ${seconds} ${units}.`;
  }

export async function exitAgentSessionWorktree(host: AgentCommandRuntimeHost, keep = false, discardChanges = false): Promise<string> {
    const state = host.sessionWorktreeState;
    if (!state) {
      return 'No active session worktree.';
    }

    const workspaceChange: ThreadLease | undefined = host.sessionThreadBudget?.beginWorkspaceChange();
    try {
      let removal: string | undefined;
      if (!keep) {
        const manager = new WorktreeManager(state.repoRoot);
        removal = await manager.remove(state.worktreePath, {
          baseRef: state.baseRef,
          discardChanges,
          deleteBranch: state.createdBranch,
        });
      }

      await host.switchWorkspaceContext(state.originalWorkspaceRoot);
      host.sessionWorktreeState = null;

      return keep
        ? `Exited worktree ${state.worktreePath} and returned to ${state.originalWorkspaceRoot}. Worktree kept on disk.`
        : `${removal}\nExited worktree ${state.worktreePath} and returned to ${state.originalWorkspaceRoot}.`;
    } finally {
      await workspaceChange?.release();
    }
  }

export function isAgentDestructiveCommand(_host: AgentCommandRuntimeHost, command: string): boolean {
    const lowered = command.toLowerCase();
    return lowered.includes('rm ') || lowered.includes('sudo ') || lowered.includes('dd ');
  }
