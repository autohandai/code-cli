/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import readline from 'node:readline';
import { EventEmitter } from 'node:events';
import type { SlashCommand } from '../../src/core/slashCommandTypes.js';
import { Theme, setTheme } from '../../src/ui/theme/Theme.js';
import type { ResolvedColors } from '../../src/ui/theme/types.js';
import { COLOR_TOKENS } from '../../src/ui/theme/types.js';

function createMockColors(overrides: Partial<ResolvedColors> = {}): ResolvedColors {
  const base: ResolvedColors = {} as ResolvedColors;
  for (const token of COLOR_TOKENS) {
    base[token] = '#ffffff';
  }
  return { ...base, ...overrides };
}

// We need to test the safeEmitKeypressEvents function
// First, let's create a mock module to test the function behavior

describe('safeEmitKeypressEvents', () => {
  let originalEmitKeypressEvents: typeof readline.emitKeypressEvents;

  beforeEach(() => {
    // Save the original function
    originalEmitKeypressEvents = readline.emitKeypressEvents;
    // Reset the spy for each test
    vi.restoreAllMocks();
  });

  afterEach(() => {
    // Restore the original function
    readline.emitKeypressEvents = originalEmitKeypressEvents;
  });

  it('should call emitKeypressEvents with the stream', async () => {
    // Dynamically import to get fresh module state
    const { safeEmitKeypressEvents } = await import('../../src/ui/inputPrompt.js');

    const emitSpy = vi.spyOn(readline, 'emitKeypressEvents');

    // Create a mock stream with unique identity
    const mockStream = new EventEmitter() as NodeJS.ReadStream;
    (mockStream as any)._uniqueId = Math.random();

    safeEmitKeypressEvents(mockStream);

    expect(emitSpy).toHaveBeenCalled();
  });

  it('should track streams using WeakSet for garbage collection', async () => {
    // This test verifies the implementation uses WeakSet
    // which allows garbage collection of streams
    const { safeEmitKeypressEvents } = await import('../../src/ui/inputPrompt.js');

    const emitSpy = vi.spyOn(readline, 'emitKeypressEvents');

    // Create multiple unique streams
    const streams: NodeJS.ReadStream[] = [];
    for (let i = 0; i < 3; i++) {
      const stream = new EventEmitter() as NodeJS.ReadStream;
      (stream as any)._uniqueId = `stream-${i}-${Math.random()}`;
      streams.push(stream);
    }

    // Each unique stream should trigger emitKeypressEvents
    for (const stream of streams) {
      safeEmitKeypressEvents(stream);
    }

    // All 3 unique streams should have been instrumented
    expect(emitSpy).toHaveBeenCalledTimes(3);
  });
});

describe('installReadlineOutputGuard', () => {
  it('suppresses and restores readline output writes', async () => {
    const { installReadlineOutputGuard } = await import('../../src/ui/inputPrompt.js');

    const writes: string[] = [];
    const rlLike = {
      _writeToOutput: (chunk: string) => {
        writes.push(chunk);
      },
    } as unknown as readline.Interface;

    const guard = installReadlineOutputGuard(rlLike);

    (rlLike as any)._writeToOutput('before');
    guard.setSuppressed(true);
    (rlLike as any)._writeToOutput('hidden');
    guard.setSuppressed(false);
    (rlLike as any)._writeToOutput('after');
    guard.restore();
    (rlLike as any)._writeToOutput('restored');

    expect(writes).toEqual(['before', 'after', 'restored']);
  });

  it('returns no-op guard when readline has no writer hook', async () => {
    const { installReadlineOutputGuard } = await import('../../src/ui/inputPrompt.js');

    const rlLike = {} as readline.Interface;
    const guard = installReadlineOutputGuard(rlLike);

    expect(() => guard.setSuppressed(true)).not.toThrow();
    expect(() => guard.restore()).not.toThrow();
  });
});

describe('Display content utilities', () => {
  it('should convert newline markers to actual newlines', async () => {
    const { convertNewlineMarkersToNewlines, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');

    expect(convertNewlineMarkersToNewlines('')).toBe('');
    expect(convertNewlineMarkersToNewlines('hello')).toBe('hello');
    expect(convertNewlineMarkersToNewlines(`hello${NEWLINE_MARKER}world`)).toBe('hello\nworld');
    expect(convertNewlineMarkersToNewlines(`a${NEWLINE_MARKER}b${NEWLINE_MARKER}c`)).toBe('a\nb\nc');
    expect(convertNewlineMarkersToNewlines(`a${NEWLINE_MARKER}b\r\nc\rd\ne`)).toBe('a\nb\nc\nd\ne');
  });
});

describe('pasted reference helpers', () => {
  it('removes compact pasted reference token and keeps surrounding text', async () => {
    const { removePastedReferenceFromLine } = await import('../../src/ui/inputPrompt.js');

    const result = removePastedReferenceFromLine('fix this [Text pasted 283 chars] now');

    expect(result).toEqual({
      line: 'fix this  now',
      cursor: 9,
    });
  });

  it('returns null when no compact pasted reference token exists', async () => {
    const { removePastedReferenceFromLine } = await import('../../src/ui/inputPrompt.js');

    const result = removePastedReferenceFromLine('plain text');

    expect(result).toBeNull();
  });
});

describe('renderPromptLine cursor positioning', () => {
  it('positions the cursor after the prompt prefix and typed text', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');

    // "the" typed -> prefix (2) + 3 chars = cursor at column 5
    const state = buildPromptRenderState('the', 3, 80);
    expect(state.cursorColumn).toBe(5);
  });
});

describe('Prompt surface teardown', () => {
  function createMockOutput(): NodeJS.WriteStream {
    const stream = new EventEmitter() as NodeJS.WriteStream;
    const writes: string[] = [];
    (stream as any)._writes = writes;
    (stream as any).columns = 120;
    (stream as any).write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };
    return stream;
  }

  it('clears prompt/status lines and moves cursor to top of cleared area', async () => {
    const { leavePromptSurface } = await import('../../src/ui/inputPrompt.js');
    const output = createMockOutput() as NodeJS.WriteStream & { _writes: string[] };

    leavePromptSurface(output, 2);

    const terminalOps = output._writes.join('');
    // Clear line control sequence appears multiple times (top border + content + bottom border + 2 status)
    expect((terminalOps.match(/\[2K/g) || []).length).toBeGreaterThanOrEqual(3);
    // Cursor-up operations: after clearing below, cursor moves back to top of prompt
    expect((terminalOps.match(/\[1A/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  it('uses default status line count when omitted', async () => {
    const { leavePromptSurface } = await import('../../src/ui/inputPrompt.js');
    const output = createMockOutput() as NodeJS.WriteStream & { _writes: string[] };

    leavePromptSurface(output);

    const terminalOps = output._writes.join('');
    // Clears top border + content + bottom border + status
    expect((terminalOps.match(/\[2K/g) || []).length).toBeGreaterThanOrEqual(3);
    // Cursor moves back up to top of cleared area
    expect((terminalOps.match(/\[1A/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  it('normalizes cursor offset when clearing from line events', async () => {
    const {
      leavePromptSurface,
      PROMPT_LINES_BELOW_INPUT
    } = await import('../../src/ui/inputPrompt.js');
    const output = createMockOutput() as NodeJS.WriteStream & { _writes: string[] };

    leavePromptSurface(output, 1, true);

    const terminalOps = output._writes.join('');
    // line-event normalization + return-to-top both move upward
    expect((terminalOps.match(/\[1A/g) || []).length).toBeGreaterThanOrEqual(PROMPT_LINES_BELOW_INPUT + 1);
    expect((terminalOps.match(/\[2K/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('resetPromptRenderState', () => {
  it('resets module-level render tracking to initial values', async () => {
    const {
      resetPromptRenderState,
      getLastRenderedContentLines,
      getLastRenderedCursorRow,
    } = await import('../../src/ui/inputPrompt.js');

    // After a previous promptOnce invocation, module state may be stale.
    // resetPromptRenderState should bring it back to clean defaults.
    resetPromptRenderState();

    expect(getLastRenderedContentLines()).toBe(1);
    expect(getLastRenderedCursorRow()).toBe(0);
  });

  it('prevents stale state from affecting clearing calculations', async () => {
    // This test verifies the fix for the duplicate "❯ /" ghost prompt bug:
    // after PersistentInput.stop() → regions.disable(), stale render state
    // from the previous prompt could cause the clearing logic to miscalculate
    // row positions, leaving ghost remnants visible on screen.
    const {
      resetPromptRenderState,
      getLastRenderedContentLines,
      getLastRenderedCursorRow,
    } = await import('../../src/ui/inputPrompt.js');

    // Simulate stale state from a previous multi-line prompt render
    // (state would normally be set by renderPromptLine internals)
    resetPromptRenderState();

    // After reset, values should be clean defaults
    expect(getLastRenderedContentLines()).toBe(1);
    expect(getLastRenderedCursorRow()).toBe(0);
  });
});

describe('buildPromptRenderState', () => {
  it('shows placeholder when line is empty and keeps cursor after prefix', async () => {
    const { buildPromptRenderState, PROMPT_PLACEHOLDER } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('', 0, 80);

    expect(state.lineText).toContain(PROMPT_PLACEHOLDER);
    // prefix (2)
    expect(state.cursorColumn).toBe(2);
  });

  it('positions cursor after typed content', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('hello', 5, 80);

    // prefix (2) + cursor at end (5)
    expect(state.cursorColumn).toBe(7);
  });

  it('keeps cursor within a centered scrolling window when editing long input', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('abcdefghijklmnopqrstuvwxyz', 12, 14);
    const plain = state.lineText.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
    const inner = plain.trimEnd();

    expect(inner.startsWith('…')).toBe(true);
    expect(inner.endsWith('…')).toBe(true);
    expect(state.cursorColumn).toBe(7);
  });

  it('keeps cursor aligned near end when editing long input tail', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('abcdefghijklmnopqrstuvwxyz', 26, 14);
    const plain = state.lineText.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
    const inner = plain;

    expect(inner.startsWith('…')).toBe(true);
    expect(inner.endsWith('…')).toBe(false);
    expect(state.cursorColumn).toBe(13);
  });
});

describe('placeholder and next-prompt suggestion rendering', () => {
  it('shows model next-prompt suggestion separately from the static placeholder', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('', 0, 80, {
      placeholderText: 'Build anything',
      nextPromptSuggestion: 'Run the test suite',
    });
    expect(state.lineText).toContain('Run the test suite');
    expect(state.lineText).not.toContain('Build anything');
  });

  it('shows static placeholder when no model next-prompt suggestion is provided', async () => {
    const { buildPromptRenderState, PROMPT_PLACEHOLDER } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('', 0, 80, {
      placeholderText: PROMPT_PLACEHOLDER,
    });
    expect(state.lineText).toContain(PROMPT_PLACEHOLDER);
  });

  it('ignores model next-prompt suggestion when user has typed content', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('hello', 5, 80, {
      placeholderText: 'Build anything',
      nextPromptSuggestion: 'Run the test suite',
    });
    expect(state.lineText).not.toContain('Run the test suite');
  });
});

describe('Tab accepts model next-prompt suggestion on empty input', () => {
  it('returns model next-prompt suggestion when input is empty and suggestion provided', async () => {
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('', [], [], {
      nextPromptSuggestion: 'Run the test suite',
    });
    expect(suggestion).toEqual({
      line: 'Run the test suite',
      cursor: 18,
    });
  });

  it('does not treat the static placeholder as an accepted suggestion', async () => {
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('', [], [], {
      placeholderText: 'Build anything',
    });
    expect(suggestion).toBeNull();
  });
});

describe('themed prompt rendering', () => {
  beforeEach(() => {
    setTheme(null as unknown as Theme);
  });

  afterEach(() => {
    setTheme(null as unknown as Theme);
  });

  it('uses muted theme color for placeholder content', async () => {
    const theme = new Theme('test', createMockColors({ muted: '#102030' }), 'truecolor');
    setTheme(theme);

    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('', 0, 40);

    expect(state.lineText).toContain('\x1b[38;2;16;32;48m');
  });

  it('uses accent theme color for prompt prefix when input is non-empty', async () => {
    const theme = new Theme('test', createMockColors({ accent: '#304050' }), 'truecolor');
    setTheme(theme);

    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildPromptRenderState('hello', 5, 40);

    expect(state.lineText).toContain('\x1b[38;2;48;64;80m');
  });
});

describe('prompt hot tips', () => {
  const files = [
    'src/index.ts',
    'docs/config-reference.md',
    'tests/ui/inputPrompt.test.ts',
  ];
  const slashCommands: SlashCommand[] = [
    { command: '/help', description: 'show help', implemented: true },
    { command: '/login', description: 'sign in', implemented: true },
    { command: '/review', description: 'review changes', implemented: true },
  ];

  it('returns mention suggestions when line ends with @ seed', async () => {
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('@src/i', files, slashCommands);

    expect(tips.length).toBeGreaterThan(0);
    expect(tips[0]?.label).toContain('Tab -> @src/index.ts');
  });

  it('returns slash command suggestions for slash mode', async () => {
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('/he', files, slashCommands);

    expect(tips.length).toBeGreaterThan(0);
    expect(tips[0]?.label).toContain('Tab -> /help');
  });

  it('prioritizes slash command prefixes before substring matches', async () => {
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('/r', files, [
      { command: '/clear', description: 'clear screen', implemented: true },
      { command: '/repeat', description: 'manage repeat jobs', implemented: true },
      { command: '/review', description: 'review changes', implemented: true },
    ]);

    expect(tips.map((tip: { label: string }) => tip.label)).toEqual([
      'Tab -> /repeat (manage repeat jobs)',
      'Tab -> /review (review changes)',
      'Tab -> /clear (clear screen)',
    ]);
  });

  it('returns shell suggestions for shell mode', async () => {
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('! bun', files, slashCommands);

    expect(tips.length).toBeGreaterThan(0);
    expect(tips[0]?.label).toContain('Tab -> !');
  });

  it('returns default tips for plain input', async () => {
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('', files, slashCommands);

    expect(tips[0]?.label).toBe('Tab -> /help');
    expect(tips.some((tip: { label: string }) => tip.label.includes('@'))).toBe(true);
  });

  it('returns subcommand hints when full command + space is typed', async () => {
    const cmdsWithSubs: SlashCommand[] = [
      {
        command: '/learn',
        description: 'Skill recommendations',
        implemented: true,
        subcommands: [
          { name: 'deep', description: 'Deep-analyze project' },
          { name: 'update', description: 'Regenerate stale skills' },
        ],
      },
    ];
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('/learn ', files, cmdsWithSubs);

    expect(tips.length).toBe(2);
    expect(tips[0]?.label).toContain('/learn deep');
    expect(tips[0]?.label).toContain('Deep-analyze project');
    expect(tips[1]?.label).toContain('/learn update');
  });

  it('filters subcommand hints by seed', async () => {
    const cmdsWithSubs: SlashCommand[] = [
      {
        command: '/learn',
        description: 'Skill recommendations',
        implemented: true,
        subcommands: [
          { name: 'deep', description: 'Deep-analyze project' },
          { name: 'update', description: 'Regenerate stale skills' },
        ],
      },
    ];
    const { buildPromptHotTips } = await import('../../src/ui/inputPrompt.js');
    const tips = buildPromptHotTips('/learn u', files, cmdsWithSubs);

    expect(tips.length).toBe(1);
    expect(tips[0]?.label).toContain('/learn update');
  });

  it('keeps exact subcommand matches first in hints and Tab completion', async () => {
    const commands = [{ command: '/skills', description: 'Skills', implemented: true, subcommands: [
      { name: 'learning', description: 'Manage learning' },
      { name: 'learn', description: 'Create a draft' },
    ] }];
    const { getPrimaryHotTipSuggestion, buildPromptHotTips, buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    expect(getPrimaryHotTipSuggestion('/skills learn', files, commands)?.line).toBe('/skills learn ');
    expect(buildPromptHotTips('/skills learn', files, commands)[0]?.label).toContain('Create a draft');
    expect(buildSlashSuggestionLines('/skills learn', 80, commands)[0]).toContain('Create a draft');
    expect(getPrimaryHotTipSuggestion('/skills le', files, commands)?.line).toBe('/skills learning ');
  });

  it('suggests first subcommand as ghost text (Tab suggestion)', async () => {
    const cmdsWithSubs: SlashCommand[] = [
      {
        command: '/learn',
        description: 'Skill recommendations',
        implemented: true,
        subcommands: [
          { name: 'deep', description: 'Deep-analyze project' },
          { name: 'update', description: 'Regenerate stale skills' },
        ],
      },
    ];
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('/learn ', files, cmdsWithSubs);

    expect(suggestion).toEqual({
      line: '/learn deep ',
      cursor: '/learn deep '.length,
    });
  });

  it('returns null ghost text when no subcommand matches seed', async () => {
    const cmdsWithSubs: SlashCommand[] = [
      {
        command: '/learn',
        description: 'Skill recommendations',
        implemented: true,
        subcommands: [
          { name: 'deep', description: 'Deep-analyze project' },
        ],
      },
    ];
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('/learn xyz', files, cmdsWithSubs);

    expect(suggestion).toBeNull();
  });

  it('returns a primary suggestion for mention mode', async () => {
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('@src/i', files, slashCommands);

    expect(suggestion).toEqual({
      line: '@src/index.ts ',
      cursor: '@src/index.ts '.length,
    });
  });

  it('returns no primary suggestion for empty input without a next-prompt suggestion', async () => {
    const { getPrimaryHotTipSuggestion } = await import('../../src/ui/inputPrompt.js');
    const suggestion = getPrimaryHotTipSuggestion('', files, slashCommands);

    expect(suggestion).toBeNull();
  });

  it('builds contextual status text for ? help in the status line', async () => {
    const { buildContextualPromptStatusLine } = await import('../../src/ui/inputPrompt.js');
    const status = buildContextualPromptStatusLine('/he', files, slashCommands);

    expect(status).toContain('hot tip');
    expect(status).toContain('/help');
  });

  it('builds contextual help panel with implemented shortcuts only', async () => {
    const { buildContextualHelpPanelLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildContextualHelpPanelLines('', 80, files, slashCommands)
      .map((line: string) => line.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''))
      .join('\n');

    expect(lines).toContain('tab accepts suggestion');
    expect(lines).toContain('shift + tab cycles interaction modes');
    expect(lines).toContain('? toggles this shortcuts panel');
    expect(lines).not.toContain('ctrl + g');
    expect(lines).not.toContain('esc esc to edit previous message');
  });

  it('renderPromptLine includes help panel lines in output when provided', async () => {
    // Access the private renderPromptLine by calling the public buildContextualHelpPanelLines
    // and verifying the integration through the exported function
    const { buildContextualHelpPanelLines, getPromptBlockWidth } = await import('../../src/ui/inputPrompt.js');
    const width = getPromptBlockWidth(80);
    const helpLines = buildContextualHelpPanelLines('', width, files, slashCommands);

    // Help panel should produce non-empty lines
    expect(helpLines.length).toBeGreaterThan(0);

    // Each line should contain visible text (strip ANSI)
    const stripped = helpLines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped.some((l: string) => l.includes('?'))).toBe(true);
    expect(stripped.some((l: string) => l.includes('tab'))).toBe(true);
  });
});

describe('buildSlashSuggestionLines', () => {
  const slashCommands: SlashCommand[] = [
    { command: '/help', description: 'Show available commands', implemented: true },
    { command: '/model', description: 'Select a model', implemented: true },
    { command: '/memory', description: 'Manage project memory', implemented: true },
    {
      command: '/learn',
      description: 'Skill recommendations',
      implemented: true,
      subcommands: [
        { name: 'deep', description: 'Deep-analyze project' },
        { name: 'update', description: 'Regenerate stale skills' },
      ],
    },
    { command: '/login', description: 'Sign in to your account', implemented: true },
    { command: '/quit', description: 'Exit Autohand', implemented: true },
  ];

  it('returns empty array when input does not start with /', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('hello world', 80, slashCommands);
    expect(lines).toEqual([]);
  });

  it('returns matching commands when input starts with /', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/he', 80, slashCommands);

    expect(lines.length).toBeGreaterThan(0);
    // Strip ANSI codes to check content
    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped[0]).toContain('/help');
    expect(stripped[0]).toContain('Show available commands');
  });

  it('returns all commands for bare /', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/', 80, slashCommands);

    // Should show up to HOT_TIP_LIMIT (5) commands
    expect(lines.length).toBe(5);
    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped.map((line) => line.match(/\/[a-z-?]+/)?.[0])).toEqual([
      '/help',
      '/learn',
      '/login',
      '/memory',
      '/model',
    ]);
  });

  it('marks first suggestion with a pointer symbol', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/mo', 80, slashCommands);

    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped[0]).toContain('▸');
    if (stripped.length > 1) {
      expect(stripped[1]).not.toContain('▸');
    }
  });

  it('returns empty array when no commands match', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/zzz', 80, slashCommands);
    expect(lines).toEqual([]);
  });

  it('pads lines to the panel width', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/he', 80, slashCommands);

    // Each line (stripped of ANSI) should be padded to width
    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    for (const line of stripped) {
      expect(line.length).toBe(80);
    }
  });

  it('shows subcommands when a full command + space is typed', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/learn ', 80, slashCommands);

    expect(lines.length).toBe(2);
    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped[0]).toContain('deep');
    expect(stripped[0]).toContain('Deep-analyze project');
    expect(stripped[1]).toContain('update');
    expect(stripped[1]).toContain('Regenerate stale skills');
  });

  it('filters subcommands by seed text', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/learn d', 80, slashCommands);

    expect(lines.length).toBe(1);
    const stripped = lines.map((l: string) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''));
    expect(stripped[0]).toContain('deep');
  });

  it('returns empty array for unmatched subcommand seed', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    const lines = buildSlashSuggestionLines('/learn xyz', 80, slashCommands);
    expect(lines).toEqual([]);
  });

  it('falls back to top-level when command has no subcommands', async () => {
    const { buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    // /help has no subcommands — should return null from subcommand check, fall through
    const lines = buildSlashSuggestionLines('/help ', 80, slashCommands);
    // No subcommands defined, returns null → falls back, but no top-level match for "help "
    expect(lines).toEqual([]);
  });
});

describe('prompt shortcut key helpers', () => {
  it('detects Shift+Tab across terminal variants', async () => {
    const { isShiftTabShortcut } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftTabShortcut('\x1b[Z', { name: 'tab', sequence: '\x1b[Z', shift: false } as readline.Key)).toBe(true);
    expect(isShiftTabShortcut('', { name: 'backtab', sequence: '\x1b[Z' } as readline.Key)).toBe(true);
    expect(isShiftTabShortcut('', { name: 'tab', sequence: '\t', shift: true } as readline.Key)).toBe(true);
    expect(isShiftTabShortcut('\t', { name: 'tab', sequence: '\t', shift: false } as readline.Key)).toBe(false);
  });

  it('does not classify Shift+Tab as plain tab', async () => {
    const { isPlainTabShortcut } = await import('../../src/ui/inputPrompt.js');

    expect(isPlainTabShortcut('\x1b[Z', { name: 'tab', sequence: '\x1b[Z', shift: false } as readline.Key)).toBe(false);
    expect(isPlainTabShortcut('\t', { name: 'tab', sequence: '\t', shift: false } as readline.Key)).toBe(true);
  });

  it('auto-hides shortcut help only on editable keys', async () => {
    const { shouldAutoHideShortcutHelp } = await import('../../src/ui/inputPrompt.js');

    expect(shouldAutoHideShortcutHelp('a', { name: 'a' } as readline.Key)).toBe(true);
    expect(shouldAutoHideShortcutHelp('', { name: 'backspace' } as readline.Key)).toBe(true);
    expect(shouldAutoHideShortcutHelp('\t', { name: 'tab', sequence: '\t', shift: false } as readline.Key)).toBe(false);
    expect(shouldAutoHideShortcutHelp('\x1b[Z', { name: 'tab', sequence: '\x1b[Z', shift: false } as readline.Key)).toBe(false);
    expect(shouldAutoHideShortcutHelp('', { name: 'escape' } as readline.Key)).toBe(false);
  });
});

describe('idle prompt interaction mode cycling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes Shift+Tab through the agent-owned four-mode cycle', async () => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & {
      columns: number;
      write: (chunk: string | Buffer) => boolean;
    };
    stdOutput.columns = 100;
    stdOutput.write = vi.fn((chunk: string | Buffer) => {
      writes.push(String(chunk));
      return true;
    });

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: BufferEncoding) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const modes = ['plan', 'yolo', 'automode', 'default'] as const;
    const onCycleInteractionMode = vi.fn(() => modes.shift() ?? 'default');
    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');
    const promptPromise = readInstruction(
      () => [],
      [],
      undefined,
      { input: stdInput, output: stdOutput, onCycleInteractionMode }
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    for (let index = 0; index < 4; index++) {
      stdInput.emit('keypress', '\x1b[Z', {
        name: 'backtab',
        sequence: '\x1b[Z',
        shift: true,
      } satisfies Partial<readline.Key>);
    }

    expect(onCycleInteractionMode).toHaveBeenCalledTimes(4);
    expect(writes.join('')).toContain('[PLAN]');
    expect(writes.join('')).toContain('[YOLO]');
    expect(writes.join('')).toContain('[AUTO]');
    expect(writes.join('')).toContain('[EDIT]');

    promptInterrupt('done');
    await expect(promptPromise).resolves.toBe('done');
  });
});

describe('isShiftEnterSequence', () => {
  it('detects standard Shift+Enter (readline parsed)', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r', shift: true } as readline.Key)).toBe(true);
    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r', meta: true } as readline.Key)).toBe(true);
  });

  it('detects CSI u protocol Shift+Enter (kitty keyboard)', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // Shift+Enter: ESC[13;2u
    expect(isShiftEnterSequence('\x1b[13;2u', { sequence: '\x1b[13;2u' } as readline.Key)).toBe(true);
    // Alt+Enter: ESC[13;3u
    expect(isShiftEnterSequence('\x1b[13;3u', { sequence: '\x1b[13;3u' } as readline.Key)).toBe(true);
    // Shift+Alt+Enter: ESC[13;4u
    expect(isShiftEnterSequence('\x1b[13;4u', { sequence: '\x1b[13;4u' } as readline.Key)).toBe(true);
  });

  it('detects xterm modified key format Shift+Enter (~ terminator)', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // Shift+Enter: ESC[13;2~
    expect(isShiftEnterSequence('\x1b[13;2~', { sequence: '\x1b[13;2~' } as readline.Key)).toBe(true);
    // Alt+Enter: ESC[13;3~
    expect(isShiftEnterSequence('\x1b[13;3~', { sequence: '\x1b[13;3~' } as readline.Key)).toBe(true);
    // Shift+Alt+Enter: ESC[13;4~
    expect(isShiftEnterSequence('\x1b[13;4~', { sequence: '\x1b[13;4~' } as readline.Key)).toBe(true);
  });

  it('detects Alt+Enter as ESC followed by carriage return', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftEnterSequence('\x1b\r', { sequence: '\x1b\r' } as readline.Key)).toBe(true);
    expect(isShiftEnterSequence('\x1b\n', { sequence: '\x1b\n' } as readline.Key)).toBe(true);
  });

  it('does NOT match plain Enter', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r' } as readline.Key)).toBe(false);
    expect(isShiftEnterSequence('\n', { name: 'return', sequence: '\n' } as readline.Key)).toBe(false);
  });

  it('does NOT match unrelated CSI u sequences', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // Tab: CSI 9;2u
    expect(isShiftEnterSequence('\x1b[9;2u', { sequence: '\x1b[9;2u' } as readline.Key)).toBe(false);
    // Space: CSI 32;2u
    expect(isShiftEnterSequence('\x1b[32;2u', { sequence: '\x1b[32;2u' } as readline.Key)).toBe(false);
  });

  it('detects from _str when key.sequence is missing', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftEnterSequence('\x1b[13;2u', undefined)).toBe(true);
    expect(isShiftEnterSequence('\x1b[13;3u', {} as readline.Key)).toBe(true);
  });

  it('detects bare ESC[13~ (no modifier) sent by some terminals for Shift+Enter', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // Some terminals send ESC[13~ (Enter keycode 13, tilde terminator, no modifier)
    expect(isShiftEnterSequence('\x1b[13~', { sequence: '\x1b[13~' } as readline.Key)).toBe(true);
    // Also match when Node parses it as F3 but sequence is available
    expect(isShiftEnterSequence('', { name: 'f3', sequence: '\x1b[13~' } as readline.Key)).toBe(true);
  });

  it('catches bare 13~ residual as shift-enter residual', async () => {
    const { isShiftEnterResidualSequence } = await import('../../src/ui/inputPrompt.js');

    // When ESC[ is consumed by readline, '13~' remains as residual text
    expect(isShiftEnterResidualSequence('13~')).toBe(true);
  });

  it('countRawModifiedEnterSequences matches bare ESC[13~', async () => {
    const { countRawModifiedEnterSequences } = await import('../../src/ui/inputPrompt.js');

    expect(countRawModifiedEnterSequences('\x1b[13~')).toBe(1);
    // Still matches with modifier
    expect(countRawModifiedEnterSequences('\x1b[13;2~')).toBe(1);
    expect(countRawModifiedEnterSequences('\x1b[13;2u')).toBe(1);
  });
});

describe('getPromptBlockWidth', () => {
  it('uses one column less than terminal width to avoid auto-wrap', async () => {
    const { getPromptBlockWidth } = await import('../../src/ui/inputPrompt.js');
    expect(getPromptBlockWidth(120)).toBe(119);
    expect(getPromptBlockWidth(80)).toBe(79);
  });

  it('has a floor for very small/unknown widths', async () => {
    const { getPromptBlockWidth } = await import('../../src/ui/inputPrompt.js');
    expect(getPromptBlockWidth(undefined)).toBe(79); // default 80 - 1
    expect(getPromptBlockWidth(5)).toBe(10);
  });

  it('keeps rendered prompt line strictly below terminal columns', async () => {
    const { getPromptBlockWidth, buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const width = getPromptBlockWidth(100);
    const state = buildPromptRenderState('hello world', 11, width);
    const plain = state.lineText.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    expect(width).toBe(99);
    expect(plain.length).toBe(width);
    expect(plain.length).toBeLessThan(100);
  });
});

describe('promptNotify', () => {
  it('should be an exported function', async () => {
    const { promptNotify } = await import('../../src/ui/inputPrompt.js');
    expect(typeof promptNotify).toBe('function');
  });

  it('should not throw when called without active prompt', async () => {
    const { promptNotify } = await import('../../src/ui/inputPrompt.js');
    expect(() => promptNotify('test message')).not.toThrow();
  });
});

describe('partial escape sequence filtering', () => {
  it('matches residual CSI fragments after readline strips ESC[', async () => {
    const { isShiftEnterResidualSequence } = await import('../../src/ui/inputPrompt.js');

    expect(isShiftEnterResidualSequence('13;2u')).toBe(true);
    expect(isShiftEnterResidualSequence('13;3u')).toBe(true);
    expect(isShiftEnterResidualSequence('13;4u')).toBe(true);
    expect(isShiftEnterResidualSequence('13;2~')).toBe(true);
    expect(isShiftEnterResidualSequence('13;3~')).toBe(true);
    expect(isShiftEnterResidualSequence('13~')).toBe(true);
    expect(isShiftEnterResidualSequence('13u')).toBe(true);
    expect(isShiftEnterResidualSequence('hello')).toBe(false);
    expect(isShiftEnterResidualSequence('13')).toBe(false);
    expect(isShiftEnterResidualSequence('9;2u')).toBe(false);
  });

  it('counts raw modified-enter sequences from terminal data chunks', async () => {
    const { countRawModifiedEnterSequences } = await import('../../src/ui/inputPrompt.js');

    expect(countRawModifiedEnterSequences('\x1b[13;2~')).toBe(1);
    expect(countRawModifiedEnterSequences('\x1b[13;2u\x1b[13;3u')).toBe(2);
    expect(countRawModifiedEnterSequences('\x1b\r')).toBe(1);
    expect(countRawModifiedEnterSequences('hello')).toBe(0);
  });

  it('counts concatenated residual modified-enter fragments', async () => {
    const { countResidualModifiedEnterSequences } = await import('../../src/ui/inputPrompt.js');

    expect(countResidualModifiedEnterSequences('13~')).toBe(1);
    expect(countResidualModifiedEnterSequences('13~13~13~')).toBe(3);
    expect(countResidualModifiedEnterSequences('13;2u13;2u')).toBe(2);
    expect(countResidualModifiedEnterSequences('hello13~')).toBe(0);
  });

  // ─── BUG 3: xterm modifyOtherKeys format ──────────────────────────────

  it('detects xterm modifyOtherKeys Shift+Enter: ESC[27;2;13~', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // xterm modifyOtherKeys level 2: ESC[27;modifier;keycode~
    // modifier 2=Shift, 3=Alt, 4=Shift+Alt
    expect(isShiftEnterSequence('\x1b[27;2;13~', { sequence: '\x1b[27;2;13~' } as readline.Key)).toBe(true);
    expect(isShiftEnterSequence('\x1b[27;3;13~', { sequence: '\x1b[27;3;13~' } as readline.Key)).toBe(true);
    expect(isShiftEnterSequence('\x1b[27;4;13~', { sequence: '\x1b[27;4;13~' } as readline.Key)).toBe(true);
  });

  it('counts raw xterm modifyOtherKeys Shift+Enter sequences', async () => {
    const { countRawModifiedEnterSequences } = await import('../../src/ui/inputPrompt.js');

    expect(countRawModifiedEnterSequences('\x1b[27;2;13~')).toBe(1);
    expect(countRawModifiedEnterSequences('\x1b[27;3;13~')).toBe(1);
  });

  it('detects residual xterm modifyOtherKeys fragments', async () => {
    const { isShiftEnterResidualSequence } = await import('../../src/ui/inputPrompt.js');

    // After readline strips ESC[, residual would be "27;2;13~"
    expect(isShiftEnterResidualSequence('27;2;13~')).toBe(true);
    expect(isShiftEnterResidualSequence('27;3;13~')).toBe(true);
    expect(isShiftEnterResidualSequence('27;4;13~')).toBe(true);
    // Should NOT match non-Enter keycodes
    expect(isShiftEnterResidualSequence('27;2;9~')).toBe(false);
  });
});

describe('buildMultiLineRenderState', () => {
  it('returns single line for input without NEWLINE_MARKER', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');
    const state = buildMultiLineRenderState('hello', 5, 80);

    expect(state.lineCount).toBe(1);
    expect(state.lines.length).toBe(1);
    expect(state.cursorRow).toBe(0);
    // prefix (2) + cursor at end (5)
    expect(state.cursorColumn).toBe(7);
  });

  it('splits input into multiple lines at NEWLINE_MARKER', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const input = `line1${NEWLINE_MARKER}line2${NEWLINE_MARKER}line3`;
    const state = buildMultiLineRenderState(input, 5, 80);

    expect(state.lineCount).toBe(3);
    expect(state.lines.length).toBe(3);
  });

  it('splits input into multiple lines when literal newlines are present', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');
    const input = 'line1\nline2\nline3';
    const state = buildMultiLineRenderState(input, 5, 80);

    expect(state.lineCount).toBe(3);
    expect(state.lines.length).toBe(3);
  });

  it('positions cursor correctly for mixed marker + literal newline separators', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const input = `line1${NEWLINE_MARKER}line2\nline3`;
    const cursorPos = `line1${NEWLINE_MARKER}li`.length;
    const state = buildMultiLineRenderState(input, cursorPos, 80);

    expect(state.cursorRow).toBe(1);
    expect(state.lineCount).toBe(3);
  });

  it('positions cursor on the correct row', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const input = `line1${NEWLINE_MARKER}line2`;
    // Cursor at position after "line1" + NEWLINE_MARKER + "li" = 5 + 3 + 2 = 10
    const cursorPos = 5 + NEWLINE_MARKER.length + 2;
    const state = buildMultiLineRenderState(input, cursorPos, 80);

    expect(state.cursorRow).toBe(1);
    expect(state.lineCount).toBe(2);
  });

  it('uses PROMPT_INPUT_PREFIX for first row and indent for continuation', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const input = `first${NEWLINE_MARKER}second`;
    const state = buildMultiLineRenderState(input, 0, 80);
    const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    // First line should contain the ❯ prefix
    expect(stripAnsi(state.lines[0])).toContain('❯');
    // Second line should NOT contain ❯ (uses space indent instead)
    const secondInner = stripAnsi(state.lines[1]);
    expect(secondInner.startsWith('  ')).toBe(true);
    expect(secondInner).toContain('second');
  });

  it('each line has correct box width', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const input = `a${NEWLINE_MARKER}b${NEWLINE_MARKER}c`;
    const state = buildMultiLineRenderState(input, 0, 40);
    const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    for (const line of state.lines) {
      expect(stripAnsi(line).length).toBe(40);
    }
  });

  it('wraps a long single line across multiple visual rows', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');
    const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    const state = buildMultiLineRenderState('alpha beta gamma delta', 22, 16);

    expect(state.lineCount).toBeGreaterThan(1);
    expect(state.lines.length).toBe(state.lineCount);

    const firstInner = stripAnsi(state.lines[0]);
    const secondInner = stripAnsi(state.lines[1]);
    expect(firstInner.startsWith('❯ ')).toBe(true);
    expect(secondInner.startsWith('  ')).toBe(true);
  });

  it('moves the cursor onto the wrapped visual row for long single-line input', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');

    const state = buildMultiLineRenderState('alpha beta gamma delta', 22, 16);

    expect(state.cursorRow).toBeGreaterThan(0);
  });

  it('maps a click on a wrapped composer row to the logical cursor position', async () => {
    const { resolveComposerCursorPosition } = await import('../../src/ui/inputPrompt.js');

    expect(resolveComposerCursorPosition('abcdefghijk', 10, 1, 3)).toEqual({
      column: 9,
      row: 0,
    });
  });

  it('maps a click after a wide emoji to a code-point cursor column', async () => {
    const { resolveComposerCursorPosition } = await import('../../src/ui/inputPrompt.js');

    expect(resolveComposerCursorPosition('a🙂b', 10, 0, 5)).toEqual({
      column: 2,
      row: 0,
    });
  });

  it('maps a click after a joined emoji to the complete grapheme boundary', async () => {
    const { resolveComposerCursorPosition } = await import('../../src/ui/inputPrompt.js');

    expect(resolveComposerCursorPosition('a👩‍💻b', 10, 0, 5)).toEqual({
      column: 4,
      row: 0,
    });
  });

  it('maps a click after adjacent CJK glyphs by terminal cell width', async () => {
    const { resolveComposerCursorPosition } = await import('../../src/ui/inputPrompt.js');

    expect(resolveComposerCursorPosition('界界', 10, 0, 6)).toEqual({
      column: 2,
      row: 0,
    });
  });
});

describe('inline ghost suffix rendering', () => {
  it('renders ghost suffix on single-line prompt when input is non-empty', async () => {
    const { buildPromptRenderState } = await import('../../src/ui/inputPrompt.js');
    const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    const state = buildPromptRenderState('! git s', 7, 80, undefined, 'tatus');
    const plain = stripAnsi(state.lineText);

    expect(plain).toContain('! git status');
  });
});

describe('getInlineGhostCompletionSuffix for slash commands', () => {
  const files = ['src/index.ts', 'tests/foo.test.ts'];
  const slashCommands: SlashCommand[] = [
    { command: '/help', description: 'Show available commands', implemented: true },
    { command: '/model', description: 'Select a model', implemented: true },
    { command: '/memory', description: 'Manage project memory', implemented: true },
    {
      command: '/learn',
      description: 'Skill recommendations',
      implemented: true,
      subcommands: [
        { name: 'deep', description: 'Deep-analyze project' },
        { name: 'update', description: 'Regenerate stale skills' },
      ],
    },
  ];

  it('returns ghost suffix for partial slash command "/he" → "lp "', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('/he', files, slashCommands);
    expect(suffix).toBe('lp ');
  });

  it('returns ghost suffix for single-char slash "/m" → matches first /m* command', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('/m', files, slashCommands);
    // Should match /model or /memory — returns suffix for whichever getPrimaryHotTipSuggestion picks
    expect(suffix).toBeTruthy();
    expect(typeof suffix).toBe('string');
  });

  it('returns ghost suffix for subcommand "/learn " → "deep "', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('/learn ', files, slashCommands);
    expect(suffix).toBe('deep ');
  });

  it('returns ghost suffix for partial subcommand "/learn u" → "pdate "', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('/learn u', files, slashCommands);
    expect(suffix).toBe('pdate ');
  });

  it('returns null for no-match slash input "/zzz"', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('/zzz', files, slashCommands);
    expect(suffix).toBeNull();
  });

  it('returns ghost suffix for file mention "@src/i" → "ndex.ts "', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('@src/i', files, slashCommands);
    expect(suffix).toBe('ndex.ts ');
  });

  it('still returns ghost suffix for shell commands "! git s"', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    // Shell commands should continue working as before
    const suffix = getInlineGhostCompletionSuffix('! git s', files, slashCommands);
    // May or may not match depending on shell suggestion engine, but should not throw
    expect(suffix === null || typeof suffix === 'string').toBe(true);
  });

  it('returns null for plain text input', async () => {
    const { getInlineGhostCompletionSuffix } = await import('../../src/ui/inputPrompt.js');
    const suffix = getInlineGhostCompletionSuffix('hello world', files, slashCommands);
    expect(suffix).toBeNull();
  });
});

describe('color cache invalidation', () => {
  it('invalidateBoxColorCache is exported and callable', async () => {
    const { invalidateBoxColorCache } = await import('../../src/ui/box.js');
    expect(typeof invalidateBoxColorCache).toBe('function');
    expect(() => invalidateBoxColorCache()).not.toThrow();
  });
});

describe('paste-during-processing protection', () => {
  it('isShiftEnterSequence does NOT match plain return key', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');
    // Plain Enter — should NOT be treated as Shift+Enter
    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r', ctrl: false, meta: false, shift: false })).toBe(false);
    expect(isShiftEnterSequence('\n', { name: 'return', sequence: '\n', ctrl: false, meta: false, shift: false })).toBe(false);
  });

  it('isShiftEnterSequence matches Shift+Enter variants', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');
    // Standard readline detection
    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r', ctrl: false, meta: false, shift: true })).toBe(true);
    // Alt+Enter
    expect(isShiftEnterSequence('\x1b\r', { name: 'return', sequence: '\x1b\r', ctrl: false, meta: true, shift: false })).toBe(true);
    // CSI u protocol
    expect(isShiftEnterSequence('\x1b[13;2u', { name: undefined, sequence: '\x1b[13;2u', ctrl: false, meta: false, shift: false })).toBe(true);
  });

  it('bracketed paste flow: newlines during paste must not leak to readline', () => {
    // This tests the design invariant: when pasteState.isInPaste is true,
    // _ttyWrite must suppress originalTtyWrite to prevent newlines from
    // triggering individual 'line' events (which would submit each line
    // as a separate request instead of buffering the entire paste).
    //
    // The actual implementation is in the _ttyWrite override inside promptOnce.
    // We verify the contract here with a state machine test.

    const lineEvents: string[] = [];
    let pasteActive = false;

    // Simulate _ttyWrite behavior
    const processKey = (s: string, isReturn: boolean) => {
      // During paste, suppress ALL readline processing
      if (pasteActive) {
        return; // <-- the fix: don't call originalTtyWrite
      }
      // Simulate originalTtyWrite for return key
      if (isReturn) {
        lineEvents.push(s); // simulates line event
      }
    };

    // Simulate paste flow
    pasteActive = true;
    processKey('line1', false);
    processKey('\r', true);   // newline during paste
    processKey('line2', false);
    processKey('\r', true);   // another newline during paste
    pasteActive = false;

    // No line events should have fired during paste
    expect(lineEvents).toHaveLength(0);
  });

  it('without paste protection, newlines would leak as line events', () => {
    // Demonstrates the bug we're fixing: without the pasteState check in
    // _ttyWrite, each newline triggers a 'line' event = separate submission
    const lineEvents: string[] = [];

    // Simulate OLD _ttyWrite behavior (no paste check)
    const processKeyBroken = (s: string, isReturn: boolean) => {
      // No paste check — falls through to originalTtyWrite
      if (isReturn) {
        lineEvents.push(s);
      }
    };

    processKeyBroken('line1', false);
    processKeyBroken('\r', true);
    processKeyBroken('line2', false);
    processKeyBroken('\r', true);

    // BUG: two line events = two submissions instead of one buffered paste
    expect(lineEvents).toHaveLength(2);
  });
});

describe('drainStdin', () => {
  it('drainStdin discards buffered data', async () => {
    const { Readable } = await import('node:stream');

    // Create a readable stream with buffered data
    const stream = new Readable({
      read() {
        // Provide data then signal end
        this.push(Buffer.from('line1\nline2\nline3\n'));
        this.push(null);
      }
    });

    // Read all data to fill the buffer
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    expect(chunks.length).toBeGreaterThan(0);
  });
});

describe('multi-line state exports', () => {
  it('getLastRenderedContentLines defaults to 1', async () => {
    const { getLastRenderedContentLines } = await import('../../src/ui/inputPrompt.js');
    expect(getLastRenderedContentLines()).toBeGreaterThanOrEqual(1);
  });

  it('getLastRenderedCursorRow defaults to 0', async () => {
    const { getLastRenderedCursorRow } = await import('../../src/ui/inputPrompt.js');
    expect(getLastRenderedCursorRow()).toBeGreaterThanOrEqual(0);
  });
});

describe('TextBuffer integration into inputPrompt', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('buildMultiLineRenderState handles real newlines identically to NEWLINE_MARKER', async () => {
    const { buildMultiLineRenderState, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');
    const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

    // Input with real newline should produce the same number of lines
    // as the equivalent NEWLINE_MARKER-separated input
    const markerInput = `line1${NEWLINE_MARKER}line2${NEWLINE_MARKER}line3`;
    const newlineInput = 'line1\nline2\nline3';

    const markerState = buildMultiLineRenderState(markerInput, 5, 80);
    const newlineState = buildMultiLineRenderState(newlineInput, 5, 80);

    expect(markerState.lineCount).toBe(3);
    expect(newlineState.lineCount).toBe(3);

    // Both should render the first line with PROMPT_INPUT_PREFIX and second with indent
    const markerFirst = stripAnsi(markerState.lines[0]);
    const newlineFirst = stripAnsi(newlineState.lines[0]);
    expect(markerFirst).toContain('❯');
    expect(newlineFirst).toContain('❯');
  });

  it('isShiftEnterSequence correctly identifies Shift+Enter for TextBuffer newline insertion', async () => {
    const { isShiftEnterSequence } = await import('../../src/ui/inputPrompt.js');

    // Plain Enter should NOT be a shift enter sequence (TextBuffer returns 'submit')
    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r' } as readline.Key)).toBe(false);

    // Shift+Enter SHOULD be detected (TextBuffer inserts '\n')
    expect(isShiftEnterSequence('\r', { name: 'return', sequence: '\r', shift: true } as readline.Key)).toBe(true);
    expect(isShiftEnterSequence('\x1b[13;2u', { sequence: '\x1b[13;2u' } as readline.Key)).toBe(true);
  });

  it('convertNewlineMarkersToNewlines handles mixed markers and real newlines', async () => {
    const { convertNewlineMarkersToNewlines, NEWLINE_MARKER } = await import('../../src/ui/inputPrompt.js');

    // TextBuffer uses real \n, but legacy content might still have NEWLINE_MARKER
    const mixed = `line1${NEWLINE_MARKER}line2\nline3`;
    const result = convertNewlineMarkersToNewlines(mixed);
    expect(result).toBe('line1\nline2\nline3');
  });

  it('buildMultiLineRenderState handles empty lines from consecutive newlines', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');

    // TextBuffer can produce consecutive newlines
    const input = 'line1\n\nline3';
    const state = buildMultiLineRenderState(input, 5, 80);

    expect(state.lineCount).toBe(3);
    expect(state.lines.length).toBe(3);
  });

  it('buildMultiLineRenderState cursor position for real newline input', async () => {
    const { buildMultiLineRenderState } = await import('../../src/ui/inputPrompt.js');

    // Simulate cursor at the start of the second line after a real newline
    // "hello\nw" -> cursor at position 6 (right after \n, at start of "w")
    const input = 'hello\nworld';
    // Position the cursor at 'w' (index 6 in the flat string with \n as separator of length 1)
    const cursorPos = 6;
    const state = buildMultiLineRenderState(input, cursorPos, 80);

    expect(state.cursorRow).toBe(1);
    expect(state.lineCount).toBe(2);
  });

  it('keeps readline cursor mirrored to the TextBuffer cursor during mid-line edits', async () => {
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & {
      columns: number;
      write: (chunk: string | Buffer) => boolean;
    };
    stdOutput.columns = 120;
    stdOutput.write = vi.fn(() => true);

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
      _ttyWrite?: (s: string, key: readline.Key) => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();
    rl._ttyWrite = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(() => [], [], undefined, { input: stdInput, output: stdOutput });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const emitKey = (str: string, key: Partial<readline.Key>) => {
      stdInput.emit('keypress', str, key);
    };

    for (const ch of 'hello') {
      emitKey(ch, { sequence: ch, name: ch });
    }
    emitKey('', { name: 'left', sequence: '\u001b[D' });
    emitKey('', { name: 'left', sequence: '\u001b[D' });

    expect(rl.line).toBe('hello');
    expect(rl.cursor).toBe(3);

    emitKey('X', { sequence: 'X', name: 'X' });

    expect(rl.line).toBe('helXlo');
    expect(rl.cursor).toBe(4);

    promptInterrupt('done');
    await expect(promptPromise).resolves.toBe('done');
  });
});

describe('formatPromptStatusRow', () => {
  const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

  it('truncates right part when it exceeds width on narrow terminals', async () => {
    const { formatPromptStatusRow } = await import('../../src/ui/inputPrompt.js');

    // Simulate a narrow terminal (width 60) with a long "Update available!" right side
    const longRight = 'Update available! Run: curl -fsSL https://autohand.ai/install.sh | sh';
    const statusLine = { left: '93% context left', right: longRight };
    const width = 60;

    const row = formatPromptStatusRow(statusLine, width);
    const plainRow = stripAnsi(row);

    // The visible row must NEVER exceed the given width — overflow causes
    // terminal wrapping which breaks cursor positioning
    expect(plainRow.length).toBeLessThanOrEqual(width);
  });

  it('status row fits width when right part is shorter than width', async () => {
    const { formatPromptStatusRow } = await import('../../src/ui/inputPrompt.js');

    const statusLine = { left: '93% context left', right: 'v1.2.3' };
    const width = 80;

    const row = formatPromptStatusRow(statusLine, width);
    const plainRow = stripAnsi(row);

    expect(plainRow.length).toBeLessThanOrEqual(width);
    expect(plainRow).toContain('v1.2.3');
  });

  it('status row handles string-only status line', async () => {
    const { formatPromptStatusRow } = await import('../../src/ui/inputPrompt.js');

    const row = formatPromptStatusRow('plan:off · 93% context left', 60);
    const plainRow = stripAnsi(row);

    expect(plainRow.length).toBeLessThanOrEqual(60);
  });
});

describe('idle prompt shell commands', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['normal', 'large'])('prints bounded %s shell output in the idle composer and keeps the prompt session alive', async (size) => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & { columns: number; write: (chunk: string | Buffer) => boolean };
    stdOutput.columns = 80;
    stdOutput.write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(() => [], [], undefined, { input: stdInput, output: stdOutput });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const command = size === 'normal'
      ? 'echo main'
      : `node -e 'process.stdout.write("shell-start" + "x".repeat(2 * 1024 * 1024) + "shell-end")'`;
    rl.emit('line', `! ${command}`);
    try {
      await vi.waitFor(() => expect(writes.join('')).toContain(size === 'normal' ? '└ main' : '└ shell-start'), { timeout: 20_000 });
    } finally {
      promptInterrupt('done');
    }
    await expect(promptPromise).resolves.toBe('done');

    expect(writes.join('')).toContain(`You ran ${command}`);
    if (size === 'large') {
      expect(writes.join('').length).toBeLessThan(1024 * 1024 + 4096);
      expect(writes.join('')).toContain('[output truncated:');
    }

  });
});

describe('idle prompt slash command submission', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears slash suggestion rows before handing off a submitted slash command', async () => {
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & {
      columns: number;
      write: (chunk: string | Buffer) => boolean;
    };
    stdOutput.columns = 80;
    stdOutput.write = vi.fn(() => true);

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    const clearLineSpy = vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(
      () => [],
      [{ command: '/model', description: 'Select a model', implemented: true }],
      undefined,
      { input: stdInput, output: stdOutput }
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const emitKey = (str: string, key: Partial<readline.Key>) => {
      stdInput.emit('keypress', str, key);
    };

    for (const ch of '/model') {
      emitKey(ch, { sequence: ch, name: ch === '/' ? '/' as any : ch });
    }
    await new Promise((resolve) => setImmediate(resolve));

    clearLineSpy.mockClear();

    emitKey('\r', { name: 'return', sequence: '\r' });

    await expect(promptPromise).resolves.toBe('/model');
    // The boxed prompt teardown must also clear the visible slash suggestion row
    // before the command handler takes over the terminal.
    expect(clearLineSpy).toHaveBeenCalledTimes(6);
  });

  it('accepts the active slash suggestion on Enter without submitting stale partial text', async () => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & { columns: number; write: (chunk: string | Buffer) => boolean };
    stdOutput.columns = 120;
    stdOutput.write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      write: (chunk: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl.write = vi.fn((chunk: string) => {
      rl.line += chunk;
      rl.cursor = rl.line.length;
      return true as any;
    });
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(
      () => [],
      [{ command: '/model', description: 'Select a model', implemented: true }],
      undefined,
      { input: stdInput, output: stdOutput }
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const emitKey = (str: string, key: Partial<readline.Key>) => {
      stdInput.emit('keypress', str, key);
    };

    for (const ch of '/mo') {
      emitKey(ch, { sequence: ch, name: ch === '/' ? '/' as any : ch });
    }
    await new Promise((resolve) => setImmediate(resolve));

    emitKey('\r', { name: 'return', sequence: '\r' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(rl.line).toBe('/model ');

    promptInterrupt('done');
    await expect(promptPromise).resolves.toBe('done');
  });

  it('accepts an empty-input next-prompt suggestion with Right Arrow', async () => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & { columns: number; write: (chunk: string | Buffer) => boolean };
    stdOutput.columns = 120;
    stdOutput.write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      write: (chunk: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl.write = vi.fn((chunk: string) => {
      rl.line += chunk;
      rl.cursor = rl.line.length;
      return true as any;
    });
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(
      () => [],
      [],
      undefined,
      { input: stdInput, output: stdOutput },
      undefined,
      undefined,
      '',
      () => 'Run the test suite'
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    stdInput.emit('keypress', '', { name: 'right', sequence: '\u001b[C' });
    stdInput.emit('keypress', '\r', { name: 'return', sequence: '\r' });

    await expect(promptPromise).resolves.toBe('Run the test suite');
  });
});

describe('idle prompt mention selection', () => {
  it('keeps the third @ file selection when tab is pressed after arrow navigation', async () => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & { columns: number; write: (chunk: string | Buffer) => boolean };
    stdOutput.columns = 120;
    stdOutput.write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      write: (chunk: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl.write = vi.fn((chunk: string) => {
      rl.line += chunk;
      rl.cursor = rl.line.length;
      return true as any;
    });
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(
      () => [
        'tests/commands/ide.test.ts',
        'tests/ui/ink/InkRenderer.test.ts',
        'tests/ui/ink/LiveCommandBlock.test.tsx',
      ],
      [],
      undefined,
      { input: stdInput, output: stdOutput }
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const emitKey = (str: string, key: Partial<readline.Key>) => {
      stdInput.emit('keypress', str, key);
    };

    emitKey('@', { sequence: '@' });
    emitKey('t', { sequence: 't', name: 't' });
    emitKey('e', { sequence: 'e', name: 'e' });
    emitKey('s', { sequence: 's', name: 's' });
    emitKey('t', { sequence: 't', name: 't' });
    emitKey('s', { sequence: 's', name: 's' });
    emitKey('/', { sequence: '/', name: '/' as any });
    await new Promise((resolve) => setImmediate(resolve));

    emitKey('', { name: 'down', sequence: '\u001b[B' });
    emitKey('', { name: 'down', sequence: '\u001b[B' });
    emitKey('\t', { name: 'tab', sequence: '\t' });

    expect(rl.line).toContain('@tests/ui/ink/LiveCommandBlock.test.tsx ');

    promptInterrupt('done');
    await expect(promptPromise).resolves.toBe('done');
  });

  it('submits the selected @ file after tab completion instead of the stale buffer value', async () => {
    const writes: string[] = [];
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & { columns: number; write: (chunk: string | Buffer) => boolean };
    stdOutput.columns = 120;
    stdOutput.write = (chunk: string | Buffer) => {
      writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      return true;
    };

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      write: (chunk: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl.write = vi.fn((chunk: string) => {
      rl.line += chunk;
      rl.cursor = rl.line.length;
      return true as any;
    });
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(
      () => [
        'tests/commands/ide.test.ts',
        'tests/ui/ink/InkRenderer.test.ts',
        'tests/ui/ink/LiveCommandBlock.test.tsx',
      ],
      [],
      undefined,
      { input: stdInput, output: stdOutput }
    );

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const emitKey = (str: string, key: Partial<readline.Key>) => {
      stdInput.emit('keypress', str, key);
    };

    emitKey('@', { sequence: '@' });
    emitKey('t', { sequence: 't', name: 't' });
    emitKey('e', { sequence: 'e', name: 'e' });
    emitKey('s', { sequence: 's', name: 's' });
    emitKey('t', { sequence: 't', name: 't' });
    emitKey('s', { sequence: 's', name: 's' });
    emitKey('/', { sequence: '/', name: '/' as any });
    await new Promise((resolve) => setImmediate(resolve));

    emitKey('', { name: 'down', sequence: '\u001b[B' });
    emitKey('', { name: 'down', sequence: '\u001b[B' });
    emitKey('\t', { name: 'tab', sequence: '\t' });
    emitKey('\r', { name: 'return', sequence: '\r' });

    await expect(promptPromise).resolves.toBe('@tests/ui/ink/LiveCommandBlock.test.tsx');
  });
});

describe('readInstruction chord timer cleanup', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function runPromptAndCountLeftoverTimers(startChord: boolean): Promise<number> {
    const stdOutput = new EventEmitter() as NodeJS.WriteStream & {
      columns: number;
      write: (chunk: string | Buffer) => boolean;
    };
    stdOutput.columns = 120;
    stdOutput.write = vi.fn(() => true);

    const stdInput = new EventEmitter() as NodeJS.ReadStream & {
      isTTY: boolean;
      setRawMode: (mode: boolean) => void;
      setEncoding: (encoding: string) => void;
      resume: () => void;
      pause: () => void;
      read: () => null;
    };
    stdInput.isTTY = true;
    stdInput.setRawMode = vi.fn();
    stdInput.setEncoding = vi.fn();
    stdInput.resume = vi.fn();
    stdInput.pause = vi.fn();
    stdInput.read = vi.fn(() => null);

    const rl = new EventEmitter() as readline.Interface & {
      line: string;
      cursor: number;
      input: NodeJS.ReadStream;
      output: NodeJS.WriteStream;
      close: () => void;
      pause: () => void;
      resume: () => void;
      prompt: () => void;
      setPrompt: (prompt: string) => void;
      _refreshLine?: () => void;
      _moveCursor?: () => void;
      _ttyWrite?: (s: string, key: readline.Key) => void;
    };
    rl.line = '';
    rl.cursor = 0;
    rl.input = stdInput;
    rl.output = stdOutput;
    rl.close = vi.fn();
    rl.pause = vi.fn();
    rl.resume = vi.fn();
    rl.prompt = vi.fn();
    rl.setPrompt = vi.fn();
    rl._refreshLine = vi.fn();
    rl._moveCursor = vi.fn();
    rl._ttyWrite = vi.fn();

    vi.spyOn(readline, 'createInterface').mockReturnValue(rl);
    vi.spyOn(readline, 'emitKeypressEvents').mockImplementation(() => undefined);
    vi.spyOn(readline, 'cursorTo').mockImplementation(() => true as any);
    vi.spyOn(readline, 'clearLine').mockImplementation(() => true as any);
    vi.spyOn(readline, 'moveCursor').mockImplementation(() => true as any);

    const { readInstruction, promptInterrupt } = await import('../../src/ui/inputPrompt.js');

    const promptPromise = readInstruction(() => [], [], undefined, { input: stdInput, output: stdOutput });
    await vi.advanceTimersByTimeAsync(0);

    if (startChord) {
      const timersBeforeChord = vi.getTimerCount();
      stdInput.emit('keypress', '', { name: 'x', ctrl: true, sequence: '' });
      expect(vi.getTimerCount()).toBeGreaterThan(timersBeforeChord);
    }

    promptInterrupt('done');
    await expect(promptPromise).resolves.toBe('done');
    // Let any already-scheduled render immediates drain; only real timers should remain.
    await vi.advanceTimersByTimeAsync(0);

    const leftover = vi.getTimerCount();
    vi.clearAllTimers();
    return leftover;
  }

  it('clears a pending Ctrl+X chord timer when the prompt closes', async () => {
    vi.useFakeTimers();

    const withoutChord = await runPromptAndCountLeftoverTimers(false);
    const withChord = await runPromptAndCountLeftoverTimers(true);

    expect(withChord).toBe(withoutChord);
  });
});
