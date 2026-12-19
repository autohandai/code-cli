/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { classifyReplInput, type ReplInputRouterOptions } from '../../../src/core/agent/ReplInputRouter.js';
import type { MessageTarget } from '../../../src/ui/messageTargets.js';

function parseSlashCommand(input: string): { command: string; args: string[] } {
  const parts = input.trim().split(/\s+/);
  return {
    command: parts[0] ?? '',
    args: parts.slice(1),
  };
}

const KNOWN_COMMANDS = new Set(['/help', '/diff', '/mcp', '/custom/cmd']);

const DEFAULT_OPTIONS: ReplInputRouterOptions = {
  parseSlashCommand,
  isKnownSlashCommand: (cmd) => KNOWN_COMMANDS.has(cmd),
};

const TARGETS: readonly MessageTarget[] = [
  {
    kind: 'run',
    id: 'run-1',
    alias: 'worker',
    label: 'worker',
    detail: 'subagent · running',
    messageable: true,
  },
];

describe('classifyReplInput', () => {
  it('routes empty and whitespace-only input to empty', () => {
    expect(classifyReplInput('', DEFAULT_OPTIONS)).toEqual({ kind: 'empty' });
    expect(classifyReplInput('   \t\n  ', DEFAULT_OPTIONS)).toEqual({ kind: 'empty' });
  });

  it('routes ~axo inputs to axo', () => {
    expect(classifyReplInput('~axo', DEFAULT_OPTIONS)).toEqual({
      kind: 'axo',
      raw: '~axo',
    });
    expect(classifyReplInput('  ~axo feed  ', DEFAULT_OPTIONS)).toEqual({
      kind: 'axo',
      raw: '~axo feed',
    });
  });

  it('routes ! shell commands to shell and bare ! to instruction', () => {
    expect(classifyReplInput('!git status', DEFAULT_OPTIONS)).toEqual({
      kind: 'shell',
      command: 'git status',
    });
    expect(classifyReplInput('  !  ls -la  ', DEFAULT_OPTIONS)).toEqual({
      kind: 'shell',
      command: 'ls -la',
    });
    expect(classifyReplInput('!', DEFAULT_OPTIONS)).toEqual({
      kind: 'instruction',
      text: '!',
    });
  });

  it('routes known slash commands and unknown non-path /commands to slash', () => {
    expect(classifyReplInput('/help', DEFAULT_OPTIONS)).toEqual({
      kind: 'slash',
      command: '/help',
      args: [],
      raw: '/help',
    });
    expect(classifyReplInput('/mcp install @playwright/mcp@latest', DEFAULT_OPTIONS)).toEqual({
      kind: 'slash',
      command: '/mcp',
      args: ['install', '@playwright/mcp@latest'],
      raw: '/mcp install @playwright/mcp@latest',
    });
    expect(classifyReplInput('/unknown arg1 arg2', DEFAULT_OPTIONS)).toEqual({
      kind: 'slash',
      command: '/unknown',
      args: ['arg1', 'arg2'],
      raw: '/unknown arg1 arg2',
    });
    expect(classifyReplInput('/custom/cmd flag', DEFAULT_OPTIONS)).toEqual({
      kind: 'slash',
      command: '/custom/cmd',
      args: ['flag'],
      raw: '/custom/cmd flag',
    });
  });

  it('routes file paths starting with / that are not known slash commands to instruction', () => {
    expect(classifyReplInput('/usr/local/bin', DEFAULT_OPTIONS)).toEqual({
      kind: 'instruction',
      text: '/usr/local/bin',
    });
    expect(classifyReplInput('/Users/dev/project/index.ts explain this', DEFAULT_OPTIONS)).toEqual({
      kind: 'instruction',
      text: '/Users/dev/project/index.ts explain this',
    });
    expect(classifyReplInput('/notes.txt', DEFAULT_OPTIONS)).toEqual({
      kind: 'instruction',
      text: '/notes.txt',
    });
  });

  it('respects bare mode for slash commands, file paths, and workflow shortcuts', () => {
    const bareOptions: ReplInputRouterOptions = {
      ...DEFAULT_OPTIONS,
      bare: true,
      isWorkflowShortcut: (raw) => raw === 'review',
    };

    expect(classifyReplInput('/help', bareOptions)).toEqual({
      kind: 'slash',
      command: '/help',
      args: [],
      raw: '/help',
    });
    expect(classifyReplInput('/usr/local/bin', bareOptions)).toEqual({
      kind: 'instruction',
      text: '/usr/local/bin',
    });
    expect(classifyReplInput('review', bareOptions)).toEqual({
      kind: 'instruction',
      text: 'review',
    });
  });

  it('routes workflow shortcuts to slash when not in bare mode', () => {
    const options: ReplInputRouterOptions = {
      ...DEFAULT_OPTIONS,
      isWorkflowShortcut: (raw) => raw.startsWith('review'),
    };

    expect(classifyReplInput('review src/index.ts', options)).toEqual({
      kind: 'slash',
      command: 'review',
      args: ['src/index.ts'],
      raw: 'review src/index.ts',
    });
  });

  it('routes leading :alias messages for known targets to target and unknown aliases to instruction', () => {
    const options: ReplInputRouterOptions = {
      ...DEFAULT_OPTIONS,
      targets: TARGETS,
    };

    expect(classifyReplInput(':worker check the tests', options)).toEqual({
      kind: 'target',
      target: 'worker',
      body: 'check the tests',
      raw: ':worker check the tests',
    });
    expect(classifyReplInput(':nobody check the tests', options)).toEqual({
      kind: 'instruction',
      text: ':nobody check the tests',
    });
  });

  it('bypasses local REPL routing when mobileTurn is true', () => {
    const mobileOptions: ReplInputRouterOptions = {
      ...DEFAULT_OPTIONS,
      mobileTurn: true,
      targets: TARGETS,
      isWorkflowShortcut: () => true,
    };

    expect(classifyReplInput('~axo feed', mobileOptions)).toEqual({
      kind: 'instruction',
      text: '~axo feed',
    });
    expect(classifyReplInput('!ls', mobileOptions)).toEqual({
      kind: 'instruction',
      text: '!ls',
    });
    expect(classifyReplInput('/help', mobileOptions)).toEqual({
      kind: 'instruction',
      text: '/help',
    });
    expect(classifyReplInput(':worker hi', mobileOptions)).toEqual({
      kind: 'instruction',
      text: ':worker hi',
    });
  });

  it('routes ordinary prompts to instruction', () => {
    expect(classifyReplInput('  fix the failing test  ', DEFAULT_OPTIONS)).toEqual({
      kind: 'instruction',
      text: 'fix the failing test',
    });
  });
});
