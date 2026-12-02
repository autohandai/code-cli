/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { configureShellExecution } from '../../../src/utils/shellExecution.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildToolLoopCallSignature,
  buildToolLoopResultSignature,
  getToolCallLabel,
  truncateToolLoopSignature,
} from '../../../src/core/agent/ToolLoopSignature.js';

describe('ToolLoopSignature', () => {
  beforeEach(() => configureShellExecution({ executable: 'sh' }));
  afterEach(() => configureShellExecution(undefined));

  it('can label and track a rejected invocation so the model can correct it', () => {
    configureShellExecution({ executable: 'powershell.exe' });
    const call = { tool: 'shell' as const, args: { command: 'node', args: [''] } };
    expect(getToolCallLabel(call)).toBe('["node",""]');
    expect(buildToolLoopCallSignature([call])).toContain('shell:');
  });

  it('builds stable call signatures independent of call and object key ordering', () => {
    const first = buildToolLoopCallSignature([
      { id: '1', tool: 'git_log', args: { max_count: 1, oneline: true } },
      { id: '2', tool: 'find_grep', args: { query: 'TODO', path: 'src' } },
    ]);
    const second = buildToolLoopCallSignature([
      { id: '2', tool: 'find_grep', args: { path: 'src', query: 'TODO' } },
      { id: '1', tool: 'git_log', args: { oneline: true, max_count: 1 } },
    ]);

    expect(first).toBe(second);
  });

  it('uses the executed command in the loop signature and keeps the working directory', () => {
    const signature = (command: string, args: string[], directory = 'src') =>
      buildToolLoopCallSignature([{ tool: 'run_command', args: { command, args, directory } }]);
    expect(signature('bash', ['-lc', 'a | b'])).toBe(`run_command:{"command":"bash -lc 'a | b'","directory":"src"}`);
    expect(signature('bash', ['-lc', 'a | b'])).not.toBe(signature('bash', ['-lc', 'a', '|', 'b']));
    expect(signature('bash', ['-lc', 'a | b'])).not.toBe(signature('bash', ['-lc', 'a | b'], 'tests'));
  });

  it('normalizes result output for repeated tool-loop detection', () => {
    const signature = buildToolLoopResultSignature([
      {
        tool: 'run_command',
        success: true,
        output: '\u001b[32mhello\u001b[0m\n\nworld',
      },
      {
        tool: 'read_file',
        success: false,
        error: 'missing\n file',
      },
    ]);

    expect(signature).toBe('read_file:err:missing file|run_command:ok:hello world');
  });

  it('extracts useful display labels from tool calls', () => {
    expect(getToolCallLabel({ tool: 'read_file', args: { path: 'src/index.ts' } })).toBe('src/index.ts');
    expect(getToolCallLabel({ tool: 'run_command', args: { command: 'bun', args: ['test'] } })).toBe('bun test');
    expect(getToolCallLabel({ tool: 'run_command', args: { command: 'bash', args: ['-lc', 'a | b'] } })).toBe("bash -lc 'a | b'");
    expect(getToolCallLabel({ tool: 'find_grep', args: { query: 'TODO' } })).toBe('TODO');
  });

  it('truncates long signatures with an ellipsis', () => {
    expect(truncateToolLoopSignature('abcdef', 5)).toBe('ab...');
    expect(truncateToolLoopSignature('abc', 5)).toBe('abc');
  });
});
