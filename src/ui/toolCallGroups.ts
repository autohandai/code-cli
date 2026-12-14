/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { isDiffOutput } from './diffPresentation.js';
import type { FullScreenMessage } from './ink/fullScreenTranscript.js';

/** One call, as the summary line counts it. */
export interface ToolCallSummaryItem {
  tool: string;
  success: boolean;
  /** The call never ran: a permission rule, the user, auto mode or a hook stopped it. */
  blocked: boolean;
}

interface Verb {
  /** The phrase with its count, lower case; the summary capitalises the first one. */
  phrase: (count: number) => string;
  /** The same phrase after another, for tools without a verb of their own. */
  other?: (count: number) => string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const SHELL: Verb = { phrase: count => `ran ${plural(count, 'shell command', 'shell commands')}` };
const READ: Verb = { phrase: count => `read ${plural(count, 'file', 'files')}` };
const EDIT: Verb = { phrase: count => `edited ${plural(count, 'file', 'files')}` };
const SEARCH: Verb = { phrase: count => `searched for ${plural(count, 'pattern', 'patterns')}` };
const SCRIPT: Verb = { phrase: count => `ran ${plural(count, 'script', 'scripts')}` };
const OTHER: Verb = {
  phrase: count => `called ${plural(count, 'tool', 'tools')}`,
  other: count => `called ${plural(count, 'other tool', 'other tools')}`,
};

const VERBS: Readonly<Record<string, Verb>> = {
  run_command: SHELL, shell: SHELL,
  read_file: READ, read: READ,
  write_file: EDIT, apply_patch: EDIT, git_apply_patch: EDIT, search_replace: EDIT, replace: EDIT, multi_file_edit: EDIT, notebook_edit: EDIT,
  find_grep: SEARCH, fff_find: SEARCH, find: SEARCH, glob: SEARCH, search: SEARCH,
  run_tool_script: SCRIPT,
};

/** "Ran 3 shell commands, read 1 file, did not run 1 other call": what a run of calls did, counting only calls that ran. */
export function summarizeToolCalls(calls: readonly ToolCallSummaryItem[]): string {
  const counts = new Map<Verb, number>();
  for (const call of calls) {
    if (call.blocked) continue;
    const verb = VERBS[call.tool] ?? OTHER;
    counts.set(verb, (counts.get(verb) ?? 0) + 1);
  }
  const blocked = calls.filter(call => call.blocked).length;
  const phrases = [...counts].map(([verb, count]) => (verb === OTHER && counts.size > 1 && verb.other ? verb.other(count) : verb.phrase(count)));
  if (blocked > 0) {
    phrases.push(phrases.length > 0 ? `did not run ${plural(blocked, 'other call', 'other calls')}` : `did not run ${plural(blocked, 'call', 'calls')}`);
  }
  const text = phrases.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const BLOCKED = /\b(?:denied|declined|blocked|not allowed|rejected by|was not run)\b/iu;

/** A failure whose message says the call was stopped before it ran, rather than run and failed. */
export function isBlockedResult(message: FullScreenMessage): boolean {
  return message.role === 'tool' && message.success === false && !message.interrupted && BLOCKED.test(message.content.split('\n', 1)[0] ?? '');
}

function isGroupable(message: FullScreenMessage): boolean {
  return message.role === 'tool' && message.toolOrigin !== 'user' && message.tool !== 'computer_use'
    && message.tool !== 'workspace_changes' && !isDiffOutput(message.tool, message.content) && message.calls === undefined;
}

/**
 * Consecutive finished calls shown as one group under a summary line. The group is derived from
 * the messages at render time; the stored transcript keeps one message per call. A call's running
 * row is dropped once its result follows it. A run of a single call is left as it is.
 */
export function groupToolRuns(
  messages: readonly FullScreenMessage[],
  cache: Map<string, FullScreenMessage> = new Map(),
): FullScreenMessage[] {
  const output: FullScreenMessage[] = [];
  let index = 0;
  while (index < messages.length) {
    const start = index;
    const calls: FullScreenMessage[] = [];
    let cursor = index;
    while (cursor < messages.length) {
      const message = messages[cursor]!;
      if (message.role === 'tool_call' && messages[cursor + 1] && isGroupable(messages[cursor + 1]!)) { cursor += 1; continue; }
      if (!isGroupable(message)) break;
      calls.push(message);
      cursor += 1;
    }
    if (calls.length < 2) {
      output.push(messages[index]!);
      index += 1;
      continue;
    }
    const groupId = `group:${start}`;
    const known = cache.get(groupId);
    if (known?.calls?.length === calls.length && known.calls.every((call, slot) => call === calls[slot])) {
      output.push(known);
    } else {
      const group: FullScreenMessage = {
        role: 'tool_batch',
        content: summarizeToolCalls(calls.map(call => ({ tool: call.tool ?? '', success: call.success !== false, blocked: isBlockedResult(call) }))),
        success: calls.every(call => call.success !== false),
        calls,
        groupId,
      };
      cache.set(groupId, group);
      output.push(group);
    }
    index = cursor;
  }
  return output;
}
