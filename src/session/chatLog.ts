/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { SessionMessage } from './types.js';

export interface ChatToolBatchItem {
  tool: string;
  label: string;
  detail?: string;
  success: boolean;
}

export interface ChatToolBatchGroup {
  tool: string;
  items: ChatToolBatchItem[];
}

export interface ChatImagePreview {
  id: number;
  lines: string[];
}

export interface ChatLogMessage {
  role: 'user' | 'assistant' | 'thinking' | 'tool' | 'tool_call' | 'tool_batch' | 'completion' | 'notification' | 'image';
  content: string;
  renderMarkdown?: boolean;
  /** Renderer-owned rows, never serialized into session or provider messages. */
  preview?: ChatImagePreview;
  tool?: string;
  toolOrigin?: 'user' | 'agent';
  success?: boolean;
  /** The user stopped the tool mid-run. It did not succeed, and it did not fail either. */
  interrupted?: boolean;
  groups?: ChatToolBatchGroup[];
  /** Bounded tool detail shown only after an explicit expand gesture. */
  expandedOutput?: string;
}

function decodeJsonStringLiteral(value: string): string {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value;
  }
}

function extractJsonStringField(raw: string, field: string): string | null {
  const match = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 's'));
  return match?.[1] ? decodeJsonStringLiteral(match[1]) : null;
}

export function getAssistantChatLogContent(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const field of ['finalResponse', 'response', 'content', 'message']) {
      const value = parsed[field];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }

    return null;
  } catch {
    const finalResponse = extractJsonStringField(trimmed, 'finalResponse') ??
      extractJsonStringField(trimmed, 'response');
    if (finalResponse?.trim()) {
      return finalResponse.trim();
    }

    if (trimmed.startsWith('{') || trimmed.includes('"thought"')) {
      return null;
    }

    return trimmed;
  }
}

export function buildSessionChatLog(messages: SessionMessage[]): ChatLogMessage[] {
  const chatMessages: ChatLogMessage[] = [];

  for (const message of messages) {
    if (message.role === 'user') {
      const content = message.content.trim();
      if (content) {
        chatMessages.push({ role: 'user', content });
      }
      continue;
    }

    if (message.role === 'assistant') {
      // Text sent alongside tool calls is the live turn's transient preview, never a
      // transcript entry. Replaying it repeats every step's preamble with no tool rows between.
      if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
        continue;
      }
      const content = getAssistantChatLogContent(message.content);
      if (content) {
        chatMessages.push({ role: 'assistant', content });
      }
    }
  }

  return chatMessages;
}

export function formatChatLogPreview(content: string, maxLength = 100): string {
  const singleLine = content
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength)}...`
    : singleLine;
}
