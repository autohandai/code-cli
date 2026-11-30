/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { FullScreenMessage } from '../../src/ui/ink/fullScreenTranscript.js';
import { groupToolRuns, isBlockedResult, summarizeToolCalls, type ToolCallSummaryItem } from '../../src/ui/toolCallGroups.js';

const ran = (tool: string, success = true): ToolCallSummaryItem => ({ tool, success, blocked: false });
const blocked = (tool: string): ToolCallSummaryItem => ({ tool, success: false, blocked: true });

describe('summarizeToolCalls', () => {
  it.each<[string, ToolCallSummaryItem[], string]>([
    ['shell commands', [ran('run_command'), ran('shell'), ran('run_command')], 'Ran 3 shell commands'],
    ['file reads', [ran('read_file'), ran('read_file'), ran('read_file'), ran('read_file')], 'Read 4 files'],
    ['one of each', [ran('run_command'), ran('read_file')], 'Ran 1 shell command, read 1 file'],
    ['commands then a read', [ran('run_command'), ran('run_command'), ran('read_file')], 'Ran 2 shell commands, read 1 file'],
    ['edits', [ran('apply_patch'), ran('write_file'), ran('search_replace')], 'Edited 3 files'],
    ['searches', [ran('find_grep'), ran('glob')], 'Searched for 2 patterns'],
    ['scripts', [ran('run_tool_script'), ran('run_tool_script')], 'Ran 2 scripts'],
    ['other tools', [ran('web_search'), ran('todo_write')], 'Called 2 tools'],
    ['a read with other tools', [ran('read_file'), ran('todo_write')], 'Read 1 file, called 1 other tool'],
  ])('names %s', (_name, calls, expected) => {
    expect(summarizeToolCalls(calls)).toBe(expected);
  });

  it('counts only calls that ran, and reports blocked ones separately', () => {
    expect(summarizeToolCalls([ran('run_command'), ran('run_command'), ran('run_command'), ran('read_file'), blocked('run_command')]))
      .toBe('Ran 3 shell commands, read 1 file, did not run 1 other call');
  });

  it('counts a call that ran and failed as run', () => {
    expect(summarizeToolCalls([ran('run_command', false), ran('run_command')])).toBe('Ran 2 shell commands');
  });

  it('says so when nothing ran', () => {
    expect(summarizeToolCalls([blocked('run_command'), blocked('write_file')])).toBe('Did not run 2 calls');
  });
});

describe('isBlockedResult', () => {
  it.each([
    "Tool 'run_command' was denied by the permission policy.",
    'Denied by auto mode: [Destructive or Unwanted Actions]',
    'The user declined this action.',
    'Blocked by hook pre-tool: not allowed',
  ])('treats "%s" as blocked', (content) => {
    expect(isBlockedResult({ role: 'tool', tool: 'run_command', success: false, content })).toBe(true);
  });

  it('treats a failed run as run, and a success as never blocked', () => {
    expect(isBlockedResult({ role: 'tool', tool: 'run_command', success: false, content: '$ npm test\nexit code 1' })).toBe(false);
    expect(isBlockedResult({ role: 'tool', tool: 'run_command', success: true, content: 'denied' })).toBe(false);
  });
});

describe('groupToolRuns', () => {
  const said = (content: string): FullScreenMessage => ({ role: 'assistant', content, renderMarkdown: false });
  const call = (tool: string, content = ''): FullScreenMessage => ({ role: 'tool_call', tool, content });
  const result = (tool: string, content: string, extra: Partial<FullScreenMessage> = {}): FullScreenMessage => ({ role: 'tool', tool, success: true, content, ...extra });

  it('gathers consecutive finished calls into one group, dropping their running rows', () => {
    const first = result('run_command', '$ git status');
    const second = result('read_file', 'src/a.ts\n  3 lines - 40 B');
    const grouped = groupToolRuns([said('Looking.'), call('run_command', 'git status'), first, call('read_file', 'src/a.ts'), second, said('Done.')]);

    expect(grouped.map(message => message.role)).toEqual(['assistant', 'tool_batch', 'assistant']);
    expect(grouped[1].calls).toEqual([first, second]);
    expect(grouped[1].groupId).toBeDefined();
  });

  it('leaves a single call, a call still running and other results alone', () => {
    const only = result('run_command', '$ ls');
    expect(groupToolRuns([said('a'), only, said('b')])).toEqual([said('a'), only, said('b')]);

    const done = result('run_command', '$ ls');
    const running = call('run_command', 'npm test');
    expect(groupToolRuns([done, running]).map(message => message.role)).toEqual(['tool', 'tool_call']);

    const progress: FullScreenMessage = { role: 'tool', tool: 'computer_use', content: '[]' };
    expect(groupToolRuns([progress, result('read_file', 'x')]).map(message => message.role)).toEqual(['tool', 'tool']);
  });

  it('keeps the same group object while its calls are unchanged, so its layout is reused', () => {
    const messages = [result('run_command', '$ a'), result('run_command', '$ b')];
    const cache = new Map();
    const first = groupToolRuns(messages, cache)[0];
    expect(groupToolRuns(messages, cache)[0]).toBe(first);
    expect(groupToolRuns([...messages, result('run_command', '$ c')], cache)[0]).not.toBe(first);
  });
});
