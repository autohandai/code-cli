/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { getCurrentLocale, injectLocaleIntoPrompt } from '../../i18n/index.js';
import type { LLMMessage } from '../../types.js';

export interface SimpleChatTurnHost {
  runtime?: {
    isCommandMode?: boolean;
    isRpcMode?: boolean;
    options?: {
      prompt?: string;
      sysPrompt?: string;
      appendSysPrompt?: string;
    };
  };
  getImageManager?(): { getAll(): readonly unknown[] } | undefined;
}

export interface SimpleChatTurnOptions {
  intent?: unknown;
  mobileTurn?: unknown;
  echoInTranscript?: boolean;
  mentionedFiles?: readonly unknown[];
  peerReferences?: readonly unknown[];
}

export function isSimpleChatInstruction(instruction: string): boolean {
  const normalized = instruction.trim().toLowerCase();
  if (normalized.length === 0) return false;

  const casualPatterns = [
    /^(?:(?:hello|hi|hey)(?: there)?|yo|howdy|sup|what'?s up)[!?. ]*$/,
    /^(good\s+(morning|afternoon|evening|night))[!?. ]*$/,
    /^(thanks|thank you|thx|ty)[!?. ]*$/,
    /^(bye|goodbye|see you|later)[!?. ]*$/,
    /^(how are you|how'?s it going)[!?. ]*$/,
    /^(?:please )?tell me a (?:good |funny )?joke[!?. ]*$/,
    /^(?:cool|great|nice|awesome) (?:stuff|work)(?: (?:you|oyu|you've) (?:built|build|made)(?: here)?)?[!?. ]*$/,
  ];

  return casualPatterns.some((pattern) => pattern.test(normalized));
}

export function isSimpleChatTurn(
  host: SimpleChatTurnHost,
  instruction: string,
  options: SimpleChatTurnOptions = {},
): boolean {
  return !host.runtime?.isCommandMode
    && !host.runtime?.isRpcMode
    && !host.runtime?.options?.prompt
    && !host.runtime?.options?.sysPrompt
    && !host.runtime?.options?.appendSysPrompt
    && !options.intent
    && !options.mobileTurn
    && options.echoInTranscript !== false
    && !options.mentionedFiles?.length
    && !options.peerReferences?.length
    && isSimpleChatInstruction(instruction)
    && !host.getImageManager?.()?.getAll().length;
}

export function simpleChatMessages(instruction: string): LLMMessage[] {
  const prompt = 'Reply briefly and naturally to this standalone message. Give just the conversational reply. Omit reasoning, project status, summaries and memory reports. No tools are available.';
  return [
    { role: 'system', content: injectLocaleIntoPrompt(prompt, getCurrentLocale()) },
    { role: 'user', content: instruction },
  ];
}

export function cleanSimpleChatReply(reply: string): string {
  const footer = reply.search(/\n[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?recap(?:\*\*)?(?::(?:\*\*)?\s|[ \t]*\r?\n)/i);
  return footer > 0 ? reply.slice(0, footer).trimEnd() : reply;
}
