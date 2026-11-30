/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { scriptToolCall } from './codeModeScenario.js';

export const CONVERSATION_LANE = 'tidy-readme';
export const CONVERSATION_LANE_DESCRIPTION = 'Tidy the README headings';
export const CONVERSATION_PROMPT = 'open a new lane and tidy the README headings';
export const LANE_TASK_MARKER = 'LANE_TASK_TIDY_README';
export const LANE_WORKING = 'LANE_WORKING_ON_IT';
export const LANE_QUESTION = 'LANE_QUESTION_FOR_MAIN';
export const MAIN_ACK = 'MAIN_ACK_LANE_OPEN';
export const MAIN_SUMMARY = 'MAIN_SUMMARIZED_LANE';
export const USER_TO_LANE = 'USE_THE_ACCENT_COLOUR';
export const LANE_DONE_WITH_MESSAGE = 'LANE_DONE_WITH_ACCENT';
export const LANE_DONE_WITHOUT_MESSAGE = 'LANE_DONE_WITHOUT_ACCENT';

interface RequestMessage { role?: string; content?: unknown }
interface ScriptedTurn {
  content: string;
  delayMs?: number;
  responseGate?: Promise<void>;
  toolCall?: { id: string; name: string; args?: Record<string, unknown> };
}

function messages(body: Record<string, unknown>): RequestMessage[] {
  return Array.isArray(body.messages) ? body.messages as RequestMessage[] : [];
}

const textOf = (message: RequestMessage): string => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''));

/** The lane's requests carry its task; the lead's never do until the lane reports. */
export function isLaneRequest(body: Record<string, unknown>): boolean {
  return messages(body).some(message => message.role === 'user' && textOf(message).includes(LANE_TASK_MARKER))
    && !messages(body).some(message => message.role === 'user' && textOf(message).includes('Lane "'));
}

/**
 * Scripted replies for a lane that asks main a question, waits until the user has
 * answered it (`answered`), and finishes saying whether the answer reached it.
 */
export function laneConversationRouter(answered: Promise<void>) {
  let laneRequests = 0;
  let mainRequests = 0;
  return (body: Record<string, unknown>): ScriptedTurn => {
    if (isLaneRequest(body)) {
      laneRequests += 1;
      if (laneRequests === 1) {
        return { content: LANE_WORKING, toolCall: scriptToolCall('lane-ask', 'message_main', { message: LANE_QUESTION }) };
      }
      if (laneRequests === 2) {
        // Hold the lane until the user has replied, so the reply is read at its next step.
        return { content: 'Waiting for the answer.', responseGate: answered, toolCall: scriptToolCall('lane-wait', 'message_main', { message: 'Thanks, applying it.' }) };
      }
      const heard = messages(body).some(message => message.role === 'user' && textOf(message).includes(USER_TO_LANE));
      return { content: heard ? LANE_DONE_WITH_MESSAGE : LANE_DONE_WITHOUT_MESSAGE };
    }
    mainRequests += 1;
    if (mainRequests === 1) {
      return {
        content: 'Opening a lane.',
        toolCall: scriptToolCall('open-conversation-lane', 'delegate_task', {
          agent_name: 'implementer', task: `${LANE_TASK_MARKER}: tidy the headings in README.md.`,
          lane_name: CONVERSATION_LANE, lane_description: CONVERSATION_LANE_DESCRIPTION,
        }),
      };
    }
    const report = messages(body).some(message => message.role === 'user' && textOf(message).includes(`Lane "${CONVERSATION_LANE}"`));
    return { content: report ? MAIN_SUMMARY : MAIN_ACK };
  };
}
