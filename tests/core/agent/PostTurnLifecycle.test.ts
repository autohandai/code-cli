/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import type { RunInstructionOptions } from '../../../src/core/agent/InstructionRunner.js';
import { GoalManager } from '../../../src/goals/GoalManager.js';
import { describe, expect, it, vi } from 'vitest';
import {
  runAgentInteractiveLoop,
  type AgentLifecycleHost,
} from '../../../src/core/agent/AgentLifecycleRunner.js';
import type { PendingPostTurnAction } from '../../../src/core/agent/PostTurnActionCoordinator.js';

function interactiveHost(): AgentLifecycleHost {
  return {
    useInkRenderer: false,
    inkRenderer: null,
    pendingInkInstructions: [],
    shouldExit: false,
    persistentInputActiveTurn: false,
    persistentInput: {
      hasQueued: () => false,
      getCurrentInput: () => '',
      stop: vi.fn(),
    },
    runtime: {
      workspaceRoot: '/workspace',
      options: {},
      config: {
        ui: {
          terminalBell: false,
          showCompletionNotification: false,
        },
      },
    },
    logQueuedProcessingMessage: vi.fn(),
    ensureInitComplete: vi.fn(async () => {}),
    flushMcpStartupSummaryIfPending: vi.fn(),
    runInstruction: vi.fn(async () => true),
    runPostTurnAction: vi.fn(),
    suggestionEngine: null,
    telemetryManager: {
      trackCommand: vi.fn(async () => {}),
      recordInteraction: vi.fn(),
    },
    feedbackManager: {
      shouldPrompt: vi.fn(() => null),
      recordInteraction: vi.fn(),
    },
    hookManager: {
      executeHooks: vi.fn(async () => {}),
    },
    sessionManager: {
      getCurrentSession: vi.fn(() => ({ metadata: { sessionId: 'session-1' } })),
    },
    getStatusSnapshot: vi.fn(() => ({
      tokensUsed: 0,
      tokensUsageStatus: 'actual',
    })),
    ensureStdinReady: vi.fn(),
    notificationService: {
      notify: vi.fn(async () => {}),
    },
    closeSession: vi.fn(),
    lastErrorMessage: null,
    consecutiveErrorCount: 0,
  } as unknown as AgentLifecycleHost;
}

describe('interactive post-turn lifecycle', () => {
  it.each(['successful turn', 'new checkpoint', 'different checks', 'no progress'] as const)(
    'uses consecutive goal quality retries after %s', async progress => {
      const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'goal-quality-streak-'));
      try {
        const manager = new GoalManager(workspaceRoot, { sessionId: 'session-1' });
        await manager.createGoal({ objective: 'Fix A' });
        await manager.enqueueGoal({ objective: 'Fix B', source: 'command' });
        await manager.enqueueGoal({ objective: 'Fix C', source: 'command' });
        await manager.updateGoal({ status: 'complete' });
        const goal = (await manager.getActiveGoalForSession())!;
        const host = interactiveHost();
        host.runtime.workspaceRoot = workspaceRoot;
        host.runtime.config.agent = { sessionRetryLimit: progress === 'no progress' ? 0 : 3 };
        host.interactiveAutomodeEnabled = true;
        host.pendingInkInstructions.push(goal.objective);
        host.promptForInstruction = async () => { host.shouldExit = true; return null; };
        const instructions: string[] = [];
        host.runInstruction = async (text, options: RunInstructionOptions) => {
          instructions.push(text);
          const turn = instructions.length;
          if (turn === 6) { host.shouldExit = true; return true; }
          if (progress === 'successful turn' && turn === 4) return true;
          if (progress === 'new checkpoint' || progress === 'no progress') {
            await manager.updateGoal({ checkpoint: { summary: progress === 'no progress' ? 'Investigating' : `Verified part ${turn}` } });
          }
          const failedChecks = progress === 'different checks' && turn >= 4 ? 'npm run lint' : 'npm test';
          options.onQualityFailure?.({ turnGoalId: goal.goalId, failedChecks });
          return false;
        };
        await runAgentInteractiveLoop(host);
        expect(instructions).toHaveLength(progress === 'no progress' ? 4 : 6);
        expect(instructions[1]).toContain('npm test');
        expect((await manager.getSessionSnapshot()).goal).toMatchObject({
          objective: 'Fix B', status: progress === 'no progress' ? 'blocked' : 'active',
        });
      } finally {
        await fs.remove(workspaceRoot);
      }
    },
  );

  it('drains three scoped goals when whole-project checks fail between them', async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'goal-quality-queue-'));
    try {
      const manager = new GoalManager(workspaceRoot, { sessionId: 'session-1' });
      const objectives = ['Fix cart', 'Fix slug', 'Fix dates'];
      await manager.createGoal({ objective: objectives[0] });
      for (const objective of objectives.slice(1)) await manager.enqueueGoal({ objective, source: 'command' });
      const host = interactiveHost();
      host.runtime.workspaceRoot = workspaceRoot;
      host.interactiveAutomodeEnabled = true;
      host.pendingInkInstructions.push(objectives[0]);
      const instructions: string[] = [];
      host.promptForInstruction = async () => { host.shouldExit = true; return null; };
      host.runInstruction = async (text: string, options: RunInstructionOptions) => {
        const goal = (await manager.getActiveGoalForSession())!;
        instructions.push(text);
        await manager.updateGoal({ status: 'complete' });
        if (goal.objective === objectives[2]) return true;
        options.onQualityFailure?.({ turnGoalId: goal.goalId, failedChecks: 'npm test' });
        return false;
      };
      await runAgentInteractiveLoop(host);
      expect(instructions).toHaveLength(3);
      for (const [index, text] of instructions.entries()) {
        expect(text).toContain(objectives[index]);
        if (index) expect(text).toContain('npm test');
      }
      expect((await manager.getSessionSnapshot()).completed.map(goal => goal.objective)).toEqual(objectives);
    } finally {
      await fs.remove(workspaceRoot);
    }
  });

  it('consumes the structured publication action once after a successful instruction', async () => {
    const action: PendingPostTurnAction = {
      kind: 'publish-research',
      runId: 'run-1',
      reportPath: '.autohand/research/topic.md',
    };
    const runPostTurnAction = vi.fn(async () => {
      host.shouldExit = true;
      return 'Research published: https://openresearch.autohand.ai/research/topic/';
    });
    const closeSession = vi.fn(async () => {});
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const host = interactiveHost();
    host.pendingInkInstructions.push({ text: 'complete the report', postTurnAction: action, echoInTranscript: false });
    host.runPostTurnAction = runPostTurnAction;
    host.closeSession = closeSession;

    try {
      await runAgentInteractiveLoop(host);

      expect(host.runInstruction).toHaveBeenCalledOnce();
      expect(host.runInstruction).toHaveBeenCalledWith('complete the report', {
        echoInTranscript: false,
      });
      expect(runPostTurnAction).toHaveBeenCalledOnce();
      expect(runPostTurnAction).toHaveBeenCalledWith(action, true);
      expect(host.pendingInkInstructions).toHaveLength(0);
      expect(closeSession).toHaveBeenCalledOnce();
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
