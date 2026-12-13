/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AgentAction } from '../types.js';
import { initExperiment, runExperiment, logExperiment } from './tools.js';
import { replayExperiment } from './replay.js';
import {
  compareExperiments,
  getAutoresearchHistory,
  getParetoExperiments,
  pinExperiment,
  pruneArtifacts,
  rescoreExperiments,
} from './analysis.js';

export type AutoresearchToolHook = (event: string, context: {
  tool?: string;
  args?: Record<string, unknown>;
  output?: string;
  success?: boolean;
  error?: string;
  attemptId?: string;
  decision?: string;
}) => Promise<void>;

export async function executeInitExperiment(
  workspaceRoot: string,
  action: Extract<AgentAction, { type: 'init_experiment' }>,
  onHook?: AutoresearchToolHook,
  signal?: AbortSignal,
): Promise<string> {
  const result = await initExperiment(workspaceRoot, {
    name: action.name,
    metricName: action.metricName,
    metricUnit: action.metricUnit,
    direction: action.direction,
    measureScript: action.measureScript,
    maxIterations: action.maxIterations,
    timeoutMs: action.timeoutMs,
    filesInScope: action.filesInScope,
    checksScript: action.checksScript,
    subagents: action.subagents,
    secondaryObjectives: action.secondaryObjectives,
    constraints: action.constraints,
    sampling: action.sampling,
    retention: action.retention,
    environmentAllowlist: action.environmentAllowlist,
  }, signal);
  await onHook?.('autoresearch:init', {
    tool: 'init_experiment',
    args: action as unknown as Record<string, unknown>,
    output: result.message,
    success: result.success,
  });
  if (!result.success) throw new Error(result.message);
  return result.message;
}

export async function executeRunExperiment(
  workspaceRoot: string,
  action: Extract<AgentAction, { type: 'run_experiment' }>,
  onHook?: AutoresearchToolHook,
  signal?: AbortSignal,
): Promise<string> {
  const args = action as unknown as Record<string, unknown>;
  await onHook?.('autoresearch:before', { tool: 'run_experiment', args });
  const result = await runExperiment(workspaceRoot, action.description, signal);
  await onHook?.('autoresearch:run', {
    tool: 'run_experiment', args, output: result.output,
    success: result.success && !result.checksFailed, error: result.error,
  });
  await onHook?.('autoresearch:after', {
    tool: 'run_experiment', args, output: result.output,
    success: result.success && !result.checksFailed, error: result.error,
  });
  if (!result.success) throw new Error(result.error ?? 'run_experiment failed');
  if (result.decision) {
    await onHook?.('autoresearch:decision', {
      tool: 'run_experiment',
      args,
      output: result.output,
      success: result.decision.outcome === 'accepted',
      attemptId: result.attemptId,
      decision: result.decision.outcome,
    });
    const nextStep = result.decision.outcome === 'accepted'
      ? `Commit the retained candidate, then call log_experiment with attemptId '${result.attemptId}' and the commit hash.`
      : `The candidate was reverted. Call log_experiment with attemptId '${result.attemptId}'; its persisted decision cannot be overridden.`;
    return `${result.output}\n\n${nextStep}`;
  }
  return `Metric: ${result.metric}\n\n${result.output}`;
}

export async function executeLogExperiment(
  workspaceRoot: string,
  action: Extract<AgentAction, { type: 'log_experiment' }>,
  onHook?: AutoresearchToolHook,
): Promise<string> {
  const result = await logExperiment(workspaceRoot, action);
  await onHook?.('autoresearch:log', {
    tool: 'log_experiment', args: action as unknown as Record<string, unknown>,
    output: result.summary, success: result.success, error: result.error,
  });
  if (!result.success) throw new Error(result.error ?? 'log_experiment failed');
  return result.summary ?? 'Experiment logged.';
}

export async function executeReplayExperiment(
  workspaceRoot: string,
  action: Extract<AgentAction, { type: 'replay_experiment' }>,
  onHook?: AutoresearchToolHook,
  signal?: AbortSignal,
): Promise<string> {
  const args = action as unknown as Record<string, unknown>;
  await onHook?.('autoresearch:before', { tool: 'replay_experiment', args });
  const result = await replayExperiment(workspaceRoot, action.attemptId, {
    evaluator: action.evaluator,
    signal,
  });
  await onHook?.('autoresearch:replay', {
    tool: 'replay_experiment',
    args,
    output: JSON.stringify(result),
    success: result.success,
    error: result.error,
    attemptId: action.attemptId,
    decision: result.decision?.outcome,
  });
  await onHook?.('autoresearch:after', {
    tool: 'replay_experiment', args, output: JSON.stringify(result), success: result.success, error: result.error,
  });
  if (!result.success) throw new Error(result.error ?? 'replay_experiment failed');
  return JSON.stringify(result, null, 2);
}

export async function executeAnalyzeExperiments(
  workspaceRoot: string,
  action: Extract<AgentAction, { type: 'analyze_experiments' }>,
  onHook?: AutoresearchToolHook,
): Promise<string> {
  let result: unknown;
  switch (action.operation) {
    case 'history':
      result = await getAutoresearchHistory(workspaceRoot);
      break;
    case 'rescore':
      result = await rescoreExperiments(workspaceRoot, {
        attemptId: action.attemptId,
        all: action.all,
      });
      await onHook?.('autoresearch:rescore', {
        tool: 'analyze_experiments', args: action as unknown as Record<string, unknown>, output: JSON.stringify(result), success: true,
      });
      break;
    case 'compare':
      if (!action.attemptId || !action.otherAttemptId) {
        throw new Error('compare requires attemptId and otherAttemptId.');
      }
      result = await compareExperiments(workspaceRoot, action.attemptId, action.otherAttemptId);
      break;
    case 'pareto':
      result = await getParetoExperiments(workspaceRoot);
      break;
    case 'pin':
    case 'unpin':
      if (!action.attemptId) throw new Error(`${action.operation} requires attemptId.`);
      result = await pinExperiment(workspaceRoot, action.attemptId, action.operation === 'pin');
      break;
    case 'prune': {
      const confirmed = action.yes === true;
      result = await pruneArtifacts(workspaceRoot, {
        dryRun: confirmed ? action.dryRun === true : true,
        includeProtected: true,
      });
      await onHook?.('autoresearch:prune', {
        tool: 'analyze_experiments', args: action as unknown as Record<string, unknown>, output: JSON.stringify(result), success: true,
      });
      break;
    }
  }
  return JSON.stringify(result, null, 2);
}
