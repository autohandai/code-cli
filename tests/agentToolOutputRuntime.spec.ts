/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { formatToolObservation } from '../src/core/agent/AgentToolOutputRuntime.js';

describe('formatToolObservation (#784)', () => {
  it('strips ANSI truecolor escape codes and trailing terminal-width padding spaces', () => {
    const paddedColoredDiff = [
      '\x1b[38;2;148;163;184m  Added 1 line, removed 1 line                                        \x1b[39m',
      '\x1b[48;2;60;24;24m\x1b[38;2;248;113;113m   1 -  const a = 1;                                                  \x1b[39m\x1b[49m',
      '\x1b[48;2;20;56;32m\x1b[38;2;134;239;172m   1 +  const a = 2;                                                  \x1b[39m\x1b[49m',
    ].join('\n');

    const observation = formatToolObservation({
      tool: 'git_diff',
      success: true,
      output: paddedColoredDiff,
    });

    expect(observation).not.toContain('\x1b[');
    expect(observation).toBe([
      '  Added 1 line, removed 1 line',
      '   1 -  const a = 1;',
      '   1 +  const a = 2;',
    ].join('\n'));
  });

  it('strips ANSI codes from modelOutput and error fields as well', () => {
    expect(formatToolObservation({
      tool: 'run_command',
      success: true,
      output: '\x1b[31mraw\x1b[0m',
      modelOutput: '\x1b[32mbounded   \x1b[0m\n\x1b[33mline2   \x1b[0m',
    })).toBe('bounded\nline2');

    expect(formatToolObservation({
      tool: 'run_command',
      success: false,
      error: '\x1b[31mCommand failed  \x1b[0m',
      output: '\x1b[31mCommand failed  \x1b[0m\n\x1b[90mdetails   \x1b[0m',
    })).toBe('Command failed\ndetails');
  });

  it('preserves plain text outputs verbatim including intentional trailing spaces', () => {
    const plain = 'line with two trailing spaces  \nnext line';
    const observation = formatToolObservation({
      tool: 'read_file',
      success: true,
      output: plain,
    });

    expect(observation).toBe(plain);
  });
});
