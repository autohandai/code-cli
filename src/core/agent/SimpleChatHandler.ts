/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import { getCurrentLocale, injectLocaleIntoPrompt } from '../../i18n/index.js';
import type { LLMMessage, LLMUsage, TurnUsage } from '../../types.js';
import type { LLMProvider } from '../../providers/LLMProvider.js';
import { getSessionPromptCacheDirective } from './PromptCache.js';
import type { ReactionParser } from './ReactionParser.js';
import { StreamingResponsePreview } from './StreamingResponsePreview.js';
import { resolveTurnActivity, type TurnActivity } from './TurnActivity.js';

interface SimpleChatConversation {
  addMessage(message: LLMMessage): void;
  history(): LLMMessage[];
}

export interface SimpleChatAgent {
  isInstructionActive: boolean;
  turnActivity?: TurnActivity;
  conversation: SimpleChatConversation;
  llm: LLMProvider;
  inkRenderer?: { setStreamingResponse?(response: string | null): void } | null;
  runBudget?: { assertRequestAllowed(): void; recordRequest(): void; recordUsage(usage: LLMUsage | undefined): void };
  totalTokensUsed: number;
  currentTurnActualUsage: TurnUsage;
  currentTurnHadUnavailableUsage: boolean;
  lastAssistantResponseForNotification: string;
  saveUserMessage(content: string): Promise<void>;
  saveAssistantMessage(content: string): Promise<void>;
  getReactionParser(): ReactionParser;
  cleanupModelResponse(content: string): string;
  updateContextUsage(messages: LLMMessage[]): void;
  isPromptCachingEnabled?(): boolean;
  getSessionManager(): {
    getCurrentSession(): { metadata: { sessionId: string } } | null;
  };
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

export class SimpleChatHandler {
  constructor(private readonly agent: SimpleChatAgent) {}

  isSimpleChat(instruction: string): boolean {
    return isSimpleChatInstruction(instruction);
  }

  async handle(instruction: string): Promise<boolean> {
    const supportsStreaming = this.agent.llm.getCapabilities?.().streaming === true;
    const preview = supportsStreaming && this.agent.inkRenderer?.setStreamingResponse
      ? new StreamingResponsePreview((text) => this.agent.inkRenderer?.setStreamingResponse?.(text))
      : undefined;
    const turn = resolveTurnActivity(this.agent);
    turn.admit();
    try {
      this.agent.conversation.addMessage({ role: 'user', content: instruction });
      await this.agent.saveUserMessage(instruction);

      const sessionId = this.agent.getSessionManager().getCurrentSession()?.metadata.sessionId;
      const promptCache = this.agent.isPromptCachingEnabled?.() === true
        ? getSessionPromptCacheDirective(sessionId)
        : undefined;
      this.agent.runBudget?.assertRequestAllowed();
      this.agent.runBudget?.recordRequest();
      const completion = await this.agent.llm.complete({
        messages: simpleChatMessages(instruction),
        tools: [],
        maxTokens: 1000,
        temperature: 0.7,
        ...(sessionId ? { sessionId } : {}),
        ...(promptCache ? { promptCache } : {}),
        ...(supportsStreaming ? { stream: true, onDelta: preview?.onDelta } : {}),
      });

      this.agent.runBudget?.recordUsage(completion.usage);
      const payload = this.agent.getReactionParser().parseAssistantResponse(completion);
      const rawContent = (payload.finalResponse ?? payload.response ?? completion.content).trim();
      const content = cleanSimpleChatReply(this.agent.cleanupModelResponse(rawContent));
      this.agent.lastAssistantResponseForNotification = content;
      console.log(content);

      this.agent.conversation.addMessage({ role: 'assistant', content });
      await this.agent.saveAssistantMessage(content);

      if (completion.usage) {
        this.agent.totalTokensUsed = completion.usage.totalTokens;
        this.agent.currentTurnActualUsage = {
          kind: 'actual',
          promptTokens: completion.usage.promptTokens,
          completionTokens: completion.usage.completionTokens,
          totalTokens: completion.usage.totalTokens,
          ...(completion.usage.cacheReadTokens === undefined
            ? {}
            : { cacheReadTokens: completion.usage.cacheReadTokens }),
          ...(completion.usage.cacheWriteTokens === undefined
            ? {}
            : { cacheWriteTokens: completion.usage.cacheWriteTokens }),
        };
      } else {
        this.agent.currentTurnHadUnavailableUsage = true;
        this.agent.currentTurnActualUsage = {
          kind: 'unavailable',
          reason: 'not_reported',
        };
      }

      this.agent.updateContextUsage(this.agent.conversation.history());
      return true;
    } catch (error) {
      if (error instanceof Error) {
        console.error(chalk.red(error.message));
      }
      return false;
    } finally {
      preview?.dispose();
      turn.settle();
    }
  }
}
