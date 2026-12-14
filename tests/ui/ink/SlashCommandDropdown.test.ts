/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { buildSlashSuggestions, buildSubcommandSuggestions } from '../../../src/ui/ink/SlashCommandDropdown.js';
import type { SlashCommand } from '../../../src/core/slashCommandTypes.js';
import { SLASH_COMMANDS } from '../../../src/core/slashCommands.js';
import { SlashCommandHandler } from '../../../src/core/slashCommandHandler.js';
import { parseAgentSlashCommand } from '../../../src/core/agent/AgentCommandRuntime.js';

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

  it('does not reopen the menu when a subcommand was accepted with Tab', () => {
    expect(buildSubcommandSuggestions('/skills install ', mockSlashCommands)).toEqual([]);
  });
});
