/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { setBounded } from '../../utils/bounded.js';
import { readDeepResearchRun } from '../../deepResearch/session.js';
import { buildGoalContinuationInstruction, GoalManager } from '../../goals/GoalManager.js';
import type { MobileComposerCommandExecutionOutcome } from '../../mobile/MobileHandoffClient.js';
import type { MobileComposerExecutableCommand } from '../../mobile/MobileCommandPolicy.js';
import type { MobileClaimedTurnContext } from '../../mobile/MobileRelay.js';
import type { ReviewExecutionSurface } from '../../review/reviewLifecycle.js';
import type { ReviewRequest } from '../../review/reviewRequest.js';
import { nextQueuedWorkSequence } from '../../utils/queuedWorkSequence.js';
import type { Intent } from '../IntentDetector.js';

export interface QueuedInstructionPolicy {
  goalId?: string;
  peerAutomatic?: boolean;
  environmentBootstrap?: 'skip';
  qualityPipeline?: 'agent-managed';
  intent?: Intent;
}

export interface PublishResearchPostTurnAction {
  kind: 'publish-research';
  runId: string;
  reportPath: string;
}

export interface ReviewLifecyclePostTurnAction {
  kind: 'review-lifecycle';
  request: ReviewRequest;
  surface: ReviewExecutionSurface;
}

export type PendingPostTurnAction =
  | PublishResearchPostTurnAction
  | ReviewLifecyclePostTurnAction;

export interface QueuedMobileComposerCommand {
  command: MobileComposerExecutableCommand;
  args: string[];
  completion: (outcome: MobileComposerCommandExecutionOutcome) => void | Promise<void>;
}

export interface QueuedAgentInstruction {
  peerReferences?: import('../../ui/peerMention.js').PeerReference[];
  sequence?: number;
  text?: string;
  /** Whether this internal instruction should be echoed as a user transcript entry. */
  echoInTranscript?: boolean;
  executionPolicy?: QueuedInstructionPolicy;
  postTurnAction?: PendingPostTurnAction;
  mobileTurn?: MobileClaimedTurnContext;
  mobileCommand?: QueuedMobileComposerCommand;
}

export type PendingAgentInstruction = string | QueuedAgentInstruction;
export type SequencedQueuedAgentInstruction = QueuedAgentInstruction & { sequence: number };

export function hasPendingGoalContinuation(pending: readonly PendingAgentInstruction[] = [], goalId?: string): boolean {
  return pending.some(item => {
    const id = typeof item === 'string' ? undefined : item.executionPolicy?.goalId;
    return id !== undefined && (goalId === undefined || id === goalId);
  });
}

export function createQueuedAgentInstruction(
  instruction: Omit<QueuedAgentInstruction, 'sequence'>,
): SequencedQueuedAgentInstruction {
  return {
    ...instruction,
    sequence: nextQueuedWorkSequence(),
  };
}

export interface PostTurnEnvironment {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  isCI: boolean;
  isNonInteractive: boolean;
}

export interface PostTurnActionHost {
  runtime: {
    workspaceRoot: string;
    options: {
      prompt?: string;
      yes?: boolean;
      unrestricted?: boolean;
    };
    isCommandMode?: boolean;
    isRpcMode?: boolean;
  };
  shouldExit: boolean;
  interactiveAutomodeEnabled: boolean;
  automodeManager?: {
    isActive(): boolean;
  };
  runtimeResourceShutdownController?: AbortController;
  requestResearchPublication(reportPath: string): Promise<string>;
}

export interface ActiveGoalContinuationHost {
  notifyUser?(message: string): void;
  runtime: {
    workspaceRoot: string;
  };
  sessionId?: string;
  shouldExit: boolean;
  interactiveAutomodeEnabled: boolean;
  runtimeResourceShutdownController?: AbortController;
}

export function unpackQueuedAgentInstruction(
  value: PendingAgentInstruction,
): SequencedQueuedAgentInstruction {
  if (typeof value === 'string') {
    return createQueuedAgentInstruction({ text: value });
  }
  return typeof value.sequence === 'number'
    ? value as SequencedQueuedAgentInstruction
    : createQueuedAgentInstruction(value);
}

export async function executePendingPostTurnAction(
  host: PostTurnActionHost,
  action: PendingPostTurnAction,
  turnSucceeded: boolean,
  environment: PostTurnEnvironment = currentPostTurnEnvironment(),
): Promise<string | null> {
  if (action.kind === 'review-lifecycle') {
    return null;
  }

  if (
    !turnSucceeded
    || host.shouldExit
    || host.runtimeResourceShutdownController?.signal.aborted
    || host.runtime.isCommandMode
    || host.runtime.isRpcMode
    || Boolean(host.runtime.options.prompt)
    || !environment.stdinIsTTY
    || !environment.stdoutIsTTY
    || environment.isCI
    || environment.isNonInteractive
  ) {
    return null;
  }

  const run = await readDeepResearchRun(host.runtime.workspaceRoot);
  if (
    !run
    || run.id !== action.runId
    || run.status !== 'completed'
    || run.reportPath !== action.reportPath
  ) {
    return null;
  }

  if (host.interactiveAutomodeEnabled || host.automodeManager?.isActive()) {
    // Automode means "don't interrupt with a blocking prompt" — but the user
    // still deserves to know publishing is available and how to trigger it.
    return [
      'Research saved. Skipping the interactive publish prompt while auto mode is active.',
      `Publish later with: /publish-research ${action.reportPath}`,
    ].join('\n');
  }

  return host.requestResearchPublication(action.reportPath);
}

export interface GoalQualityFailure {
  turnGoalId: string | null;
  failedChecks: string;
}

const GOAL_QUALITY_RETRY_LIMIT = 3;

interface GoalQualityRetries {
  progress?: { goalId: string; credits: Map<string, true> };
  fingerprint?: string;
  attempts: number;
}

export async function resolveActiveGoalContinuation(
  host: ActiveGoalContinuationHost,
  turnSucceeded: boolean,
  retries: GoalQualityRetries = { attempts: 0 },
  qualityFailure?: GoalQualityFailure,
  resolvedTodos: readonly string[] = [],
): Promise<QueuedAgentInstruction | null> {
  if (turnSucceeded || !qualityFailure) retries.attempts = 0;
  if (
    (!turnSucceeded && !qualityFailure)
    || !host.interactiveAutomodeEnabled
    || host.shouldExit
    || host.runtimeResourceShutdownController?.signal.aborted
  ) {
    return null;
  }

  try {
    const manager = new GoalManager(host.runtime.workspaceRoot, {
      sessionId: host.sessionId,
    });
    const goal = await manager.getActiveGoalForSession();
    if (!goal) {
      retries.progress = undefined;
      return null;
    }
    const instruction = buildGoalContinuationInstruction(goal.objective);
    const continuation = (text: string): QueuedAgentInstruction => ({
      text, echoInTranscript: false, executionPolicy: { goalId: goal.goalId },
    });
    if (turnSucceeded || !qualityFailure) {
      // A tool invocation, elapsed time or a newly generated todo ID is not evidence of progress.
      const observedEffects = goal.checkpoint?.continuity?.pendingEffects
        .filter(effect => effect.status === 'observed' && effect.observation?.evidence)
        .map(effect => `effect:${effect.id}:${effect.observation?.status}`) ?? [];
      const evidence = [...observedEffects, ...resolvedTodos.map(title => `todo:${title.trim()}`)];
      const first = retries.progress?.goalId !== goal.goalId;
      const progress = first || !retries.progress ? { goalId: goal.goalId, credits: new Map<string, true>() } : retries.progress;
      // Compare a bounded window before refreshing it so replay of a large checkpoint
      // cannot evict and immediately re-credit its own entries.
      const recent = [...new Set(evidence)].slice(-1024);
      const advanced = recent.some(key => !progress.credits.has(key));
      for (const key of recent) setBounded(progress.credits, key, true, 1024);
      retries.progress = progress;
      if (!first && !advanced) {
        host.notifyUser?.(`Goal remains open: ${goal.objective}. Automatic continuation stopped after one reminder without recorded progress.`);
        return null;
      }
      return continuation(instruction);
    }

    const { turnGoalId, failedChecks } = qualityFailure;
    const reason = `Project quality checks failed${failedChecks ? ` (${failedChecks})` : ''}.`;
    const checkpoint = goal.checkpoint;
    // Usage and checkpoint timestamps change even when the work does not.
    const fingerprint = JSON.stringify([goal.goalId, failedChecks, checkpoint?.summary, checkpoint?.nextStep, checkpoint?.artifacts]);
    if (retries.fingerprint !== fingerprint) {
      retries.fingerprint = fingerprint;
      retries.attempts = 0;
    }
    // A successor's first turn does not spend a retry on its predecessor's checks.
    if (turnGoalId === null || turnGoalId === goal.goalId) {
      if (retries.attempts >= GOAL_QUALITY_RETRY_LIMIT) {
        const stopReason = `${reason} The same checks still fail after ${GOAL_QUALITY_RETRY_LIMIT} retries without checkpoint progress.`;
        const blocked = await manager.updateGoal({
          expectedGoalId: goal.goalId, expectedStatus: 'active', status: 'blocked', stopReason,
          resumeWhen: 'Review the failed checks, then use /goals resume.',
        });
        retries.attempts = 0;
        host.notifyUser?.(blocked.ok ? `Goal blocked. ${stopReason} Use /goals resume to retry.` : blocked.message ?? stopReason);
        return null;
      }
      retries.attempts++;
    }
    return continuation(`${instruction}\n${reason} Verify the checks relevant to this objective and stay within its requested scope. Record verified progress in a goal checkpoint if more work remains.`);
  } catch (error) {
    if (qualityFailure) host.notifyUser?.(`Could not continue the goal after failed quality checks. ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function currentPostTurnEnvironment(): PostTurnEnvironment {
  const ci = process.env.CI?.toLowerCase();
  return {
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    isCI: ci === '1' || ci === 'true',
    isNonInteractive: process.env.AUTOHAND_NON_INTERACTIVE === '1',
  };
}
