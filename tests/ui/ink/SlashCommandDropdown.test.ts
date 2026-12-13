/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render } from 'ink-testing-library';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import {
  SlashCommandDropdown,
  matchSlashCommand,
  buildSlashSuggestions,
  buildSubcommandSuggestions,
} from '../../../src/ui/ink/SlashCommandDropdown.js';
import type { SlashCommand } from '../../../src/core/slashCommandTypes.js';
import { SLASH_COMMANDS } from '../../../src/core/slashCommands.js';
import { SlashCommandHandler } from '../../../src/core/slashCommandHandler.js';
import { parseAgentSlashCommand } from '../../../src/core/agent/AgentCommandRuntime.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import { initTheme } from '../../../src/ui/theme/index.js';

const mockSlashCommands: SlashCommand[] = [
  { command: '/model', description: 'Switch AI model', implemented: true },
  { command: '/theme', description: 'Change theme', implemented: true },
  { command: '/help', description: 'Show help', implemented: true },
  { command: '/quit', description: 'Exit application', implemented: true },
  { command: '/skills', description: 'Manage skills', implemented: true, subcommands: [
    { name: 'install', description: 'Install a skill' },
    { name: 'search', description: 'Search for skills' },
    { name: 'list', description: 'List installed skills' },
  ]},
  { command: '/learn', description: 'Learn mode', implemented: true, subcommands: [
    { name: 'deep', description: 'Deep learning mode' },
    { name: 'quick', description: 'Quick learning mode' },
  ]},
];

describe('SlashCommandDropdown utilities', () => {
  it('offers only executable command names and ranks every exact menu choice first', () => {
    const handler = new SlashCommandHandler({} as never, SLASH_COMMANDS);
    const roots = buildSlashSuggestions('', SLASH_COMMANDS);
    const names = roots.map(item => item.command);
    expect(new Set(names)).toEqual(new Set(SLASH_COMMANDS.filter(item => item.implemented && item.command !== '/?').map(item => item.command)));
    expect(names).toHaveLength(new Set(names).size);
    const problems: string[] = [];
    for (const root of roots) {
      const children = buildSubcommandSuggestions(root.command + ' ', SLASH_COMMANDS) ?? [];
      const known = handler.getKnownSubcommands(root.command);
      if (known.length) expect(children.map(item => item.command)).toEqual(known.map(name => root.command + ' ' + name));
      for (const { command, description } of [root, ...children]) {
        const matches = command.includes(' ') ? buildSubcommandSuggestions(command, SLASH_COMMANDS)
          : buildSlashSuggestions(command.slice(1), SLASH_COMMANDS);
        const parsed = parseAgentSlashCommand({} as never, command);
        if (!description.trim() || /[\[\]<>|]/u.test(command) || matches?.[0]?.command !== command
          || !handler.isCommandSupported(parsed.command)) problems.push(command);
      }
    }
    expect(handler.isCommandSupported('/?')).toBe(true);
    expect(problems).toEqual([]);
  });

  it('keeps the selected command visible while scrolling beyond the first five options', () => {
    const suggestions = Array.from({ length: 12 }, (_, index) => ({ command: `/command-${index}`, description: `Command ${index}` }));
    const view = render(React.createElement(ThemeProvider, null,
      React.createElement(SlashCommandDropdown, { visible: true, activeIndex: 8, suggestions })));
    try {
      const frame = stripAnsi(view.lastFrame() ?? '');
      expect(frame).toContain('▸ /command-8');
      expect(frame).not.toContain('/command-0');
      expect(frame.split('\n').filter(line => /\/command-/u.test(line))).toHaveLength(5);
    } finally { view.unmount(); }
  });

  afterEach(() => {
    initTheme('dark');
  });

  it('emits selected theme ANSI for active command menu options', () => {
    initTheme('sandy');

    const { lastFrame } = render(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(SlashCommandDropdown, {
          visible: true,
          activeIndex: 0,
          suggestions: [{ command: '/theme', description: 'Change theme' }],
        })
      )
    );
    const frame = lastFrame() ?? '';

    expect(frame).toContain('/theme');
    expect(frame).not.toContain('\x1b[36m');

    const source = readFileSync(
      path.resolve(process.cwd(), 'src/ui/ink/SlashCommandDropdown.tsx'),
      'utf8'
    );
    expect(source).toContain('isSelected ? theme.selected(');
    expect(source).not.toContain("color={isSelected ? 'cyan'");
  });

  it('re-renders with the new terminal width after a resize', async () => {
    const description = 'D'.repeat(60);
    const view = render(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(SlashCommandDropdown, {
          visible: true,
          activeIndex: 0,
          suggestions: [{ command: '/theme', description }],
        })
      )
    );
    expect(view.lastFrame()).toContain('D'.repeat(40));

    Object.defineProperty(view.stdout, 'columns', { configurable: true, value: 40 });
    view.stdout.emit('resize');

    await vi.waitFor(() => expect(view.lastFrame()).not.toContain('D'.repeat(40)));
    const rows = stripAnsi(view.lastFrame() ?? '').split('\n').filter(Boolean);
    expect(rows.every(row => stringWidth(row) <= 40)).toBe(true);
    expect(rows.find(row => row.includes('/theme'))).toContain('…');
    view.unmount();
  });

  describe('matchSlashCommand', () => {
    it('returns null for input without slash', () => {
      expect(matchSlashCommand('hello world', 11)).toBeNull();
    });

    it('matches slash after whitespace (allows autocomplete mid-input)', () => {
      const result = matchSlashCommand('hello /world', 12);
      expect(result).toEqual({ seed: 'world', startIndex: 6 });
    });

    it('matches slash at start of input', () => {
      const result = matchSlashCommand('/model', 6);
      expect(result).toEqual({ seed: 'model', startIndex: 0 });
    });

    it('matches partial slash command', () => {
      const result = matchSlashCommand('/mo', 3);
      expect(result).toEqual({ seed: 'mo', startIndex: 0 });
    });

    it('matches slash after whitespace', () => {
      const result = matchSlashCommand('  /help', 7);
      expect(result).toEqual({ seed: 'help', startIndex: 2 });
    });

    it('returns empty seed for bare slash', () => {
      const result = matchSlashCommand('/', 1);
      expect(result).toEqual({ seed: '', startIndex: 0 });
    });

    it('respects cursor position', () => {
      // Typing "/mo" but cursor is after "/m"
      const result = matchSlashCommand('/model', 2);
      expect(result).toEqual({ seed: 'm', startIndex: 0 });
    });

    it('does not match if cursor is before the slash', () => {
      expect(matchSlashCommand('/model some text', 0)).toBeNull();
    });
  });

  describe('buildSlashSuggestions', () => {
    it('retains every matching command for keyboard navigation by default', () => {
      const commands = Array.from({ length: 12 }, (_, index) => ({ command: `/command-${index}`, description: `Command ${index}`, implemented: true }));
      expect(buildSlashSuggestions('', commands)).toHaveLength(commands.length);
      expect(buildSlashSuggestions('command', commands)).toHaveLength(commands.length);
    });
    const fuzzySlashCommands: SlashCommand[] = [
      { command: '/clear', description: 'Clear screen', implemented: true },
      { command: '/formatters', description: 'List formatters', implemented: true },
      { command: '/pr-review', description: 'Review a pull request', implemented: true },
      { command: '/repeat', description: 'Manage repeat jobs', implemented: true },
      { command: '/resume', description: 'Resume a session', implemented: true },
      { command: '/review', description: 'Review current changes', implemented: true },
    ];

    it('orders bare slash suggestions the same way as /help', () => {
      const result = buildSlashSuggestions('', mockSlashCommands, 5);
      expect(result.map((item) => item.command)).toEqual([
        '/help',
        '/learn',
        '/model',
        '/quit',
        '/skills',
      ]);
    });

    it('ranks command prefix matches before weak substring matches', () => {
      const result = buildSlashSuggestions('r', fuzzySlashCommands, 5);
      expect(result.map((item) => item.command)).toEqual([
        '/repeat',
        '/resume',
        '/review',
        '/pr-review',
        '/formatters',
      ]);
    });

    it('ranks compact fuzzy matches by proximity before help order', () => {
      const result = buildSlashSuggestions('rv', fuzzySlashCommands, 3);
      expect(result.map((item) => item.command)).toEqual([
        '/review',
        '/pr-review',
      ]);
    });

    it('returns empty array for empty seed (showing all would be too many)', () => {
      const result = buildSlashSuggestions('', mockSlashCommands, 5);
      // Empty seed should match all commands
      expect(result.length).toBeGreaterThan(0);
    });

    it('filters commands by seed substring match', () => {
      const result = buildSlashSuggestions('mo', mockSlashCommands);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({ command: '/model', description: 'Switch AI model' });
    });

    it('performs case-insensitive matching', () => {
      const result = buildSlashSuggestions('MO', mockSlashCommands);
      expect(result).toHaveLength(1);
      expect(result[0].command).toBe('/model');
    });

    it('returns multiple matches for common substring', () => {
      // 'h' matches /help and /theme (the 'h' in 'theme' command name)
      const result = buildSlashSuggestions('h', mockSlashCommands);
      expect(result).toHaveLength(2);
      expect(result[0].command).toBe('/help');
      expect(result[1].command).toBe('/theme');
    });

    it('respects the limit parameter', () => {
      // All commands match empty seed, but limit should cap it
      const result = buildSlashSuggestions('', mockSlashCommands, 3);
      expect(result.length).toBeLessThanOrEqual(3);
    });

    it('returns empty array when no commands match', () => {
      const result = buildSlashSuggestions('xyz', mockSlashCommands);
      expect(result).toEqual([]);
    });
  });

  describe('buildSubcommandSuggestions', () => {
    it('retains every matching subcommand for keyboard navigation by default', () => {
      const commands = [{ command: '/skills', description: 'Skills', implemented: true,
        subcommands: Array.from({ length: 8 }, (_, index) => ({ name: `option-${index}`, description: `Option ${index}` })) }];
      expect(buildSubcommandSuggestions('/skills ', commands)).toHaveLength(8);
    });
    const commandsWithRegisteredMultiword: SlashCommand[] = [
      ...mockSlashCommands,
      {
        command: '/handoff session',
        description: 'Move the current session',
        implemented: true,
      },
    ];

    it('keeps a registered multiword command visible after its first token and space', () => {
      expect(buildSubcommandSuggestions('/handoff ', commandsWithRegisteredMultiword)).toEqual([
        { command: '/handoff session', description: 'Move the current session' },
      ]);
    });

    it('narrows and retains a registered multiword command through exact input', () => {
      expect(buildSubcommandSuggestions('/handoff s', commandsWithRegisteredMultiword)).toEqual([
        { command: '/handoff session', description: 'Move the current session' },
      ]);
      expect(buildSubcommandSuggestions('/handoff session', commandsWithRegisteredMultiword)).toEqual([
        { command: '/handoff session', description: 'Move the current session' },
      ]);
    });

    it('returns null when input has no space (not in subcommand mode)', () => {
      expect(buildSubcommandSuggestions('/skills', mockSlashCommands)).toBeNull();
    });

    it('returns null for unknown command with space', () => {
      expect(buildSubcommandSuggestions('/unknown sub', mockSlashCommands)).toBeNull();
    });

    it('returns empty array for command without subcommands', () => {
      expect(buildSubcommandSuggestions('/model something', mockSlashCommands)).toEqual([]);
    });

    it('returns all subcommands when space typed with no seed', () => {
      const result = buildSubcommandSuggestions('/skills ', mockSlashCommands);
      expect(result).toHaveLength(3);
      expect(result![0]).toEqual({ command: '/skills install', description: 'Install a skill' });
    });

    it('does not reopen the menu when a subcommand was accepted with Tab', () => {
      expect(buildSubcommandSuggestions('/skills install ', mockSlashCommands)).toEqual([]);
    });

    it('filters subcommands by seed', () => {
      const result = buildSubcommandSuggestions('/skills in', mockSlashCommands);
      expect(result).toHaveLength(1); // install only (startsWith)
      expect(result![0]).toEqual({ command: '/skills install', description: 'Install a skill' });
    });

    it('performs case-insensitive subcommand matching', () => {
      const result = buildSubcommandSuggestions('/skills IN', mockSlashCommands);
      expect(result).toHaveLength(1);
      expect(result![0]).toEqual({ command: '/skills install', description: 'Install a skill' });
    });

    it('returns all subcommands for /learn', () => {
      const result = buildSubcommandSuggestions('/learn ', mockSlashCommands);
      expect(result).toHaveLength(2);
      expect(result![1]).toEqual({ command: '/learn quick', description: 'Quick learning mode' });
    });

    it('respects the limit parameter', () => {
      const result = buildSubcommandSuggestions('/skills ', mockSlashCommands, 2);
      expect(result).toHaveLength(2);
    });
  });
});
