import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SLASH_COMMANDS } from '../../src/core/slashCommands.js';

/**
 * The README slash-command tables are generated from SLASH_COMMANDS. These checks
 * fail when a command is registered without being documented, so the tables
 * cannot silently drift away from what /help actually offers.
 *
 * Two registry descriptions are stale and contradict the code, so the README
 * documents the real behavior instead. They are listed here so the divergence is
 * explicit and cannot grow silently:
 *   - /plan says "plan and break down a complex task", but the command toggles
 *     plan mode (read-only exploration) with on|off|status subcommands.
 *   - /review says "history", but REVIEW_KINDS has "forensics" and no "history".
 */
const DESCRIPTION_OVERRIDES: Record<string, string> = {
  '/plan': 'Toggle plan mode for read-only exploration before execution',
  '/review':
    'Run the Autohand review workflow against changes, code, architecture, security, performance, or forensics',
};

async function readReadme(): Promise<string> {
  return readFile(join(process.cwd(), 'README.md'), 'utf8');
}

function slashCommandSection(readme: string): string {
  const lines = readme.split('\n');
  const heading = lines.findIndex((line) => line.trim() === '## Slash Commands');
  expect(heading, 'README must keep a "## Slash Commands" section').toBeGreaterThanOrEqual(0);

  let end = heading + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end += 1;
  return lines.slice(heading, end).join('\n');
}

function tableRows(section: string, header: string): string[][] {
  const lines = section.split('\n');
  const start = lines.findIndex((line) => line.startsWith(header));
  if (start < 0) return [];

  const rows: string[][] = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith('|'); i += 1) {
    rows.push(lines[i].split('|').slice(1, -1).map((cell) => cell.trim()));
  }
  return rows;
}

function stripTicks(cell: string): string {
  return cell.replace(/`/g, '');
}

function capitalize(value: string): string {
  const trimmed = value.trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function documentedCommands(section: string): string[] {
  return tableRows(section, '| Command | Description |').map(([command]) => stripTicks(command));
}

function documentedSubcommands(section: string): Map<string, Map<string, string>> {
  const rows = new Map<string, Map<string, string>>();
  for (const [command, subcommand, description] of tableRows(
    section,
    '| Command | Subcommand | Description |',
  )) {
    const key = stripTicks(command);
    const existing = rows.get(key) ?? new Map<string, string>();
    existing.set(stripTicks(subcommand), description);
    rows.set(key, existing);
  }
  return rows;
}

describe('README slash command documentation', () => {
  it('documents every registered slash command', async () => {
    const documented = new Set(documentedCommands(slashCommandSection(await readReadme())));

    const missing = SLASH_COMMANDS
      .map((command) => command.command)
      .filter((command) => !documented.has(command));

    expect(missing, 'registered commands missing from the README table').toEqual([]);
  });

  it('documents no command that is not registered', async () => {
    const registered = new Set(SLASH_COMMANDS.map((command) => command.command));
    const unknown = documentedCommands(slashCommandSection(await readReadme()))
      .filter((command) => !registered.has(command));

    expect(unknown, 'README rows that no longer match a registered command').toEqual([]);
  });

  it('keeps every command description in sync with the registry', async () => {
    const section = slashCommandSection(await readReadme());
    const documented = new Map(
      tableRows(section, '| Command | Description |')
        .map(([command, description]) => [stripTicks(command), description]),
    );

    const drifted: string[] = [];
    for (const command of SLASH_COMMANDS) {
      const expected = capitalize(DESCRIPTION_OVERRIDES[command.command] ?? command.description);
      const actual = documented.get(command.command);
      if (actual !== expected) {
        drifted.push(`${command.command}: expected "${expected}", found "${actual}"`);
      }
    }

    expect(drifted, 'README descriptions that drifted from the registry').toEqual([]);
  });

  it('lists every subcommand with its description', async () => {
    const documented = documentedSubcommands(slashCommandSection(await readReadme()));

    const missing: string[] = [];
    const undescribed: string[] = [];
    for (const command of SLASH_COMMANDS) {
      const expected = command.subcommands ?? [];
      if (expected.length === 0) continue;

      const rows = documented.get(command.command);
      if (rows === undefined) {
        missing.push(`${command.command}: no subcommand rows`);
        continue;
      }

      for (const subcommand of expected) {
        const description = rows.get(subcommand.name);
        if (description === undefined) {
          missing.push(`${command.command} ${subcommand.name}`);
          continue;
        }
        if (description.length === 0) undescribed.push(`${command.command} ${subcommand.name}`);
      }
    }

    expect(missing, 'subcommands missing from the README subcommand table').toEqual([]);
    expect(undescribed, 'subcommands documented without a description').toEqual([]);
  });

  it('documents no subcommand that is not registered', async () => {
    const documented = documentedSubcommands(slashCommandSection(await readReadme()));
    const registered = new Map(
      SLASH_COMMANDS.map((command) => [
        command.command,
        new Set((command.subcommands ?? []).map((subcommand) => subcommand.name)),
      ]),
    );

    const unknown: string[] = [];
    for (const [command, rows] of documented) {
      const allowed = registered.get(command);
      if (allowed === undefined) {
        unknown.push(`${command}: not a registered command`);
        continue;
      }
      for (const subcommand of rows.keys()) {
        if (!allowed.has(subcommand)) unknown.push(`${command} ${subcommand}`);
      }
    }

    expect(unknown, 'README subcommand rows that no longer match the registry').toEqual([]);
  });

  it('keeps the command table sorted so new commands land in a predictable place', async () => {
    const documented = documentedCommands(slashCommandSection(await readReadme()));

    expect(documented).toEqual([...documented].sort((a, b) => a.localeCompare(b)));
  });

  it('never mentions a slash command that is not registered', async () => {
    const section = slashCommandSection(await readReadme());
    const registered = new Set(SLASH_COMMANDS.map((command) => command.command));

    // Prose, alias lines, and syntax blocks all name commands. A token that is
    // not registered would send readers to a command the CLI rejects.
    const unknown = new Set<string>();
    for (const line of section.split('\n')) {
      for (const match of line.matchAll(/`(\/[^`\s]*)`/g)) {
        const token = match[1];
        if (registered.has(token)) continue;
        if (registered.has(token.split(/\s+/)[0])) continue;
        unknown.add(token);
      }
    }

    expect([...unknown], 'README mentions commands the CLI does not register').toEqual([]);
  });
});
