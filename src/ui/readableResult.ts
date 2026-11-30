/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Turns structured tool results into lines a person reads: sentences for the
 * shapes the transcript knows (tool outcomes, peer messages, receipts) and
 * `key: value` lines for everything else. Text values are written as text, so
 * the transcript never shows JSON quoting or escapes.
 */

const MAX_DEPTH = 4;
const MAX_LIST_ITEMS = 200;
const MAX_RECORD_FIELDS = 6;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON text for an object or a list, parsed; anything else is not structured. */
function parseStructured(text: string): unknown {
  const trimmed = text.trim();
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}')) && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/u, 1)[0] ?? '';
}

/** `{ ok, output }` or `{ ok: false, error }`: what a script sees from each tool it calls. */
function isToolOutcome(value: Json): boolean {
  if (typeof value['ok'] !== 'boolean') return false;
  const known = new Set(['ok', 'output', 'error', 'kind', 'status', 'reason', 'images', 'result', 'logs', 'calls', 'durationMs']);
  return Object.keys(value).every(key => known.has(key)) && ('output' in value || 'error' in value);
}

function outcomeLines(value: Json, depth: number): string[] {
  if (value['ok'] === false) {
    const kind = typeof value['kind'] === 'string' ? ` (${value['kind']})` : '';
    const reason = typeof value['error'] === 'string' && value['error'] ? value['error'] : 'The call failed.';
    const detail = value['output'] === undefined || value['output'] === reason ? [] : lines(value['output'], depth);
    return [`Failed${kind}: ${reason}`, ...detail.filter(line => line !== '(no output)')];
  }
  const output = value['output'];
  if (output === undefined || output === null || output === '') return ['(no output)'];
  return lines(output, depth);
}

interface PeerMessageLike {
  from: string;
  senderAlias?: string;
  content: string;
}

function isPeerMessage(value: unknown): value is PeerMessageLike {
  return isRecord(value) && typeof value['from'] === 'string' && typeof value['content'] === 'string' && typeof value['messageId'] === 'string';
}

function isPeerMessages(value: Json): value is Json & { messages: PeerMessageLike[] } {
  return Array.isArray(value['messages']) && value['messages'].every(isPeerMessage) && 'cursor' in value;
}

function peerMessageLines(messages: PeerMessageLike[]): string[] {
  if (messages.length === 0) return ['No new messages'];
  return [
    `${messages.length} ${messages.length === 1 ? 'message' : 'messages'}`,
    ...messages.map(message => `from ${message.senderAlias || message.from}: ${firstLine(message.content)}`),
  ];
}

function isReceipt(value: Json): boolean {
  return typeof value['messageId'] === 'string' && typeof value['to'] === 'string' && typeof value['state'] === 'string' && !('content' in value);
}

function scalar(value: unknown): string | undefined {
  if (value === null || value === undefined) return '(nothing)';
  if (typeof value === 'string') return value.includes('\n') ? undefined : value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '(empty list)';
    if (value.length <= 20 && value.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item) && !String(item).includes('\n'))) {
      return value.map(item => String(item)).join(', ');
    }
    return undefined;
  }
  if (isRecord(value) && Object.keys(value).length === 0) return '(empty)';
  return undefined;
}

/** A record shown on one line, for lists of similar records. */
function recordLine(value: Json): string | undefined {
  const fields = Object.entries(value).flatMap(([key, field]) => {
    const text = scalar(field);
    return text === undefined ? [] : [`${key}: ${text}`];
  });
  if (fields.length === 0) return undefined;
  const shown = fields.slice(0, MAX_RECORD_FIELDS);
  return fields.length > shown.length ? `${shown.join(' · ')} · …` : shown.join(' · ');
}

function indent(block: string[]): string[] {
  return block.map(line => `  ${line}`);
}

function lines(value: unknown, depth: number): string[] {
  if (typeof value === 'string') {
    const structured = parseStructured(value);
    if (structured !== undefined) return lines(structured, depth);
    return value.trim() ? value.replace(/\s+$/u, '').split(/\r?\n/u) : ['(no output)'];
  }
  const simple = scalar(value);
  if (simple !== undefined) return [simple];
  if (depth >= MAX_DEPTH) return ['…'];

  if (Array.isArray(value)) {
    const shown = value.slice(0, MAX_LIST_ITEMS).flatMap((item) => {
      if (isRecord(item)) {
        const line = recordLine(item);
        if (line !== undefined) return [line];
      }
      const itemLines = lines(item, depth + 1);
      return itemLines.length === 1 ? itemLines : [`-`, ...indent(itemLines)];
    });
    return value.length > MAX_LIST_ITEMS ? [...shown, `… ${value.length - MAX_LIST_ITEMS} more`] : shown;
  }

  if (isRecord(value)) {
    if (isToolOutcome(value)) return outcomeLines(value, depth);
    if (isPeerMessages(value)) return peerMessageLines(value.messages);
    if (isReceipt(value)) return [`Message ${String(value['state'])} · to ${String(value['to'])}`];
    return Object.entries(value).flatMap(([key, field]) => {
      const text = scalar(field);
      if (text !== undefined) return [`${key}: ${text}`];
      const nested = lines(field, depth + 1);
      return [`${key}:`, ...indent(nested)];
    });
  }

  return [String(value)];
}

/** Any structured value as readable lines. */
export function readableResult(value: unknown): string {
  return lines(value, 0).join('\n');
}

/**
 * Tool output that is a JSON object or list, as readable lines. Returns null
 * for anything else, so text output is left exactly as the tool wrote it.
 */
export function readableContent(content: string): string | null {
  const structured = parseStructured(content);
  return structured === undefined ? null : readableResult(structured);
}
