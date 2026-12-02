/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { GoalCheckpoint } from './types.js';

const GOAL_PREFIX = 'Active goal: ';
const CONTINUATION_GUIDANCE = [
  'Continue working toward this persistent goal until it is complete, blocked, waiting, paused, cleared, or budget-limited.',
  'Use get_goal or update_goal when you need to inspect or modify the goal state.',
].join('\n');

export function buildGoalContinuationInstruction(objective: string, checkpoint?: GoalCheckpoint): string {
  return [
    `${GOAL_PREFIX}${objective}`,
    CONTINUATION_GUIDANCE,
    ...(checkpoint ? [`Approved checkpoint: ${JSON.stringify(checkpoint)}`, 'Do not repeat external effects observed as completed. Continue from the recorded observations.'] : []),
  ].join('\n');
}

export function splitGoalContinuation(instruction: string) {
  const end = instruction.startsWith(GOAL_PREFIX) ? instruction.indexOf(`\n${CONTINUATION_GUIDANCE}`) : -1;
  if (end < 0) return { prefix: '', objective: instruction, guidance: '' };
  return { prefix: GOAL_PREFIX, objective: instruction.slice(GOAL_PREFIX.length, end), guidance: instruction.slice(end) };
}
