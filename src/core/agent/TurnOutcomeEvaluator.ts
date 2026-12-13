/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  AssistantReactPayload,
  LLMResponse,
  ToolCallRequest,
} from '../../types.js';

export type TurnRepairReason =
  | 'empty_no_tool_response'
  | 'malformed_tool_call'
  | 'truncated_response';

export type TurnOutcome =
  | {
      type: 'continue_with_tools';
      toolCalls: ToolCallRequest[];
      thought?: string;
      saveAssistantMessage: true;
    }
  | {
      type: 'repair';
      reason: TurnRepairReason;
      instruction: string;
      saveAssistantMessage: false;
      partialResponse?: string;
    }
  | { type: 'refused'; response?: string }
  | {
      type: 'finish';
      response: string;
      saveAssistantMessage: true;
    };

export interface TurnOutcomeInput {
  completion: LLMResponse;
  payload: AssistantReactPayload;
}

const EMPTY_NO_TOOL_INSTRUCTION =
  '[System] ERROR: Your previous assistant turn emitted no usable finalResponse and no tool calls. ' +
  'Either emit the required tool call now, or explain why no tool is needed and answer directly in finalResponse. ' +
  'Do not return another empty, JSON-only, or progress-only assistant message.';

const TRUNCATED_RESPONSE_INSTRUCTION =
  '[System] Your previous response was truncated due to output length limits. ' +
  'Any public fragment is preserved in the conversation. ' +
  'Produce a concise, complete replacement answer rather than only the missing suffix. ' +
  'If an intended tool call was cut off, emit the complete tool call again.';

export function evaluateAssistantTurn(input: TurnOutcomeInput): TurnOutcome {
  const { completion, payload } = input;
  const toolCalls = payload.toolCalls ?? [];
  const response = (payload.finalResponse ?? payload.response ?? '').trim();

  if (completion.finishReason === 'length') {
    return {
      type: 'repair',
      reason: 'truncated_response',
      partialResponse: !toolCalls.length && !payload.malformedToolCall ? response || undefined : undefined,
      instruction: TRUNCATED_RESPONSE_INSTRUCTION,
      saveAssistantMessage: false,
    };
  }

  if (completion.finishReason === 'content_filter') {
    return { type: 'refused', response: response || undefined };
  }

  if ((completion.finishReason === 'tool_calls' && !toolCalls.length)
    || payload.malformedToolCall) {
    return {
      type: 'repair', reason: 'malformed_tool_call', saveAssistantMessage: false,
      instruction: 'The provider returned an incomplete tool call. Send a complete call with valid JSON object arguments.',
    };
  }

  if (toolCalls.length > 0) {
    return {
      type: 'continue_with_tools',
      toolCalls,
      thought: payload.thought,
      saveAssistantMessage: true,
    };
  }

  if (!response) {
    return {
      type: 'repair',
      reason: 'empty_no_tool_response',
      instruction: EMPTY_NO_TOOL_INSTRUCTION,
      saveAssistantMessage: false,
    };
  }

  return {
    type: 'finish',
    response,
    saveAssistantMessage: true,
  };
}
