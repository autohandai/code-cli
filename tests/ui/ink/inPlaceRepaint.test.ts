/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Ink repaints its live region by erasing every row and then writing the new
 * frame. A terminal that does not apply DEC 2026 synchronized output (or a
 * reader that samples the screen mid-write) shows the erased rows, so the
 * composer, footer and lanes list flicker on every spinner tick. These tests
 * replay Ink's paint sequences through a real terminal emulator one code point
 * at a time and require that no intermediate screen loses the bottom rows.
 */
import { readFileSync } from 'node:fs';
import { PersistentTerminal } from 'ghostty-opentui';
import { afterEach, describe, expect, it } from 'vitest';
import { repaintInPlace } from '../../../src/ui/ink/inPlaceRepaint.js';

const COLUMNS = 60;
const ROWS = 14;
const LANE_ROW = '○ tidy-readme  Tidy the README headings';
const terminals: PersistentTerminal[] = [];

afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.destroy();
});

/** Ink's ansi-escapes eraseLines(count): erase a row, move up, repeat, then column 1. */
function eraseLines(count: number): string {
  let clear = '';
  for (let index = 0; index < count; index++) clear += `\x1b[2K${index < count - 1 ? '\x1b[1A' : ''}`;
  return count ? `${clear}\x1b[G` : clear;
}

/** Ink's inline frame: the rows plus the trailing newline log-update counts as one more line. */
function frame(rows: readonly string[]): string {
  return `${rows.join('\n')}\n`;
}

function rowCount(paint: string): number {
  return paint.split('\n').length;
}

function liveRegion(options: { spinner?: string | null; elapsed?: string; footer?: string } = {}): string[] {
  const spinner = options.spinner === undefined ? '⠋ Paging... · (0m 01s · 54 tokens) · esc to cancel' : options.spinner;
  return [
    '',
    'Opening a lane.',
    ...(spinner === null ? [] : [spinner]),
    '▔'.repeat(COLUMNS),
    '❯ Plan, search, build anything',
    '▁'.repeat(COLUMNS),
    options.footer ?? '● AUTO Autohand (Autohand AI, moa) · context: 0.0%',
    '● main',
    `${LANE_ROW}  ${options.elapsed ?? '0s'}`,
    '',
    '',
  ];
}

function terminalWith(initial: string): PersistentTerminal {
  const terminal = new PersistentTerminal({ cols: COLUMNS, rows: ROWS });
  terminals.push(terminal);
  terminal.feed(initial.replaceAll('\n', '\r\n'));
  return terminal;
}

function screenRows(terminal: PersistentTerminal): string[] {
  return terminal.getText().split('\n').map(row => row.trimEnd());
}

/** The rows a lanes list user sees: `● main`, then the lane, exactly once. */
function lanesListIntact(rows: readonly string[]): boolean {
  const main = rows.flatMap((row, index) => row.trim() === '● main' ? [index] : []);
  return main.length === 1 && (rows[main[0]! + 1] ?? '').includes(LANE_ROW);
}

/**
 * Feeds `paint` one code point at a time and returns every screen on which the
 * lanes list was not intact, plus the final screen.
 */
function replay(initial: string, paint: string): { broken: string[][]; final: string[] } {
  const terminal = terminalWith(initial);
  const broken: string[][] = [];
  for (const character of paint.replaceAll('\n', '\r\n')) {
    terminal.feed(character);
    const rows = screenRows(terminal);
    if (!lanesListIntact(rows)) broken.push(rows);
  }
  return { broken, final: screenRows(terminal) };
}

function finalScreen(initial: string, paint: string): string[] {
  const terminal = terminalWith(initial);
  terminal.feed(paint.replaceAll('\n', '\r\n'));
  return screenRows(terminal);
}

interface PaintCase {
  name: string;
  transcript: string[];
  previous: string;
  paint: string;
}

const shortTranscript = ['> Autohand', 'open a new lane and tidy the README headings'];
const fullTranscript = Array.from({ length: 20 }, (_, index) => `transcript line ${index + 1}`);
const ticking = frame(liveRegion());

const cases: PaintCase[] = [
  {
    name: 'a spinner tick that changes rows in place',
    transcript: shortTranscript,
    previous: ticking,
    paint: eraseLines(rowCount(ticking)) + frame(liveRegion({ spinner: '⠙ Paging... · (0m 01s · 54 tokens) · esc to cancel', elapsed: '1s' })),
  },
  {
    name: 'console output inserted above the frame (Ink patchConsole)',
    transcript: shortTranscript,
    previous: ticking,
    paint: eraseLines(rowCount(ticking)) + "\nSub-agent 'implementer' starting task... (depth 1/3)\n" + ticking,
  },
  {
    name: 'console output inserted while the frame sits on the bottom row of a full screen',
    transcript: fullTranscript,
    previous: ticking,
    paint: eraseLines(rowCount(ticking)) + "\nSub-agent 'implementer' starting task... (depth 1/3)\n" + ticking,
  },
  {
    name: 'a row added above the lanes list',
    transcript: shortTranscript,
    previous: frame(liveRegion({ spinner: null })),
    paint: eraseLines(rowCount(frame(liveRegion({ spinner: null })))) + ticking,
  },
  {
    name: 'a row removed above the lanes list',
    transcript: fullTranscript,
    previous: ticking,
    paint: eraseLines(rowCount(ticking)) + frame(liveRegion({ spinner: null })),
  },
  {
    name: 'a styled footer that grows to two rows',
    transcript: shortTranscript,
    previous: ticking,
    paint: eraseLines(rowCount(ticking)) + frame(liveRegion({
      footer: '\x1b[38;2;255;107;107m● AUTO \x1b[39mAutohand (Autohand AI, moa) · context: 0.0%\n       : message agents',
    })),
  },
];

describe('repaintInPlace', () => {
  it.each(cases)('Ink\'s erase-then-write paint blanks the lanes list mid-write: $name', ({ transcript, previous, paint }) => {
    expect(replay(frame(transcript) + previous, paint).broken.length).toBeGreaterThan(0);
  });

  it.each(cases)('keeps the lanes list on every intermediate screen: $name', ({ transcript, previous, paint }) => {
    const initial = frame(transcript) + previous;
    const { broken, final } = replay(initial, repaintInPlace(paint, COLUMNS, ROWS));
    expect(broken).toEqual([]);
    expect(final).toEqual(finalScreen(initial, paint));
  });

  it('leaves the old composer nowhere when /help prints more rows than the screen holds (captured CLI bytes)', () => {
    const fixture = JSON.parse(readFileSync(new URL('../../fixtures/terminal/help-command-paint.json', import.meta.url), 'utf8')) as {
      columns: number; rows: number; before: string; paint: string;
    };
    const paintOn = (paint: string): string[] => {
      const terminal = new PersistentTerminal({ cols: fixture.columns, rows: fixture.rows });
      terminals.push(terminal);
      terminal.feed(fixture.before);
      terminal.feed(paint.replaceAll('\n', '\r\n'));
      return terminal.getText().split('\n').map(row => row.trimEnd());
    };
    const repainted = paintOn(repaintInPlace(fixture.paint, fixture.columns, fixture.rows));
    expect(repainted.filter(row => row.includes('❯'))).toHaveLength(1);
    expect(repainted).toEqual(paintOn(fixture.paint));
  });

  it('keeps the last column of full-width rows instead of erasing it in the pending-wrap state', () => {
    const initial = frame(shortTranscript) + ticking;
    const paint = eraseLines(rowCount(ticking)) + ticking;
    const final = finalScreen(initial, repaintInPlace(paint, COLUMNS, ROWS));
    expect(final).toContain('▔'.repeat(COLUMNS));
    expect(final).toEqual(finalScreen(initial, paint));
  });

  it.each(cases)('never erases the display, which iTerm2 archives into scrollback: $name', ({ paint }) => {
    expect(repaintInPlace(paint, COLUMNS, ROWS)).not.toMatch(/\x1b\[(?:[0-3])?J/u);
  });

  it('keeps Ink\'s cursor prefix and suffix around the rewritten rows', () => {
    const prefix = '\x1b[?25l\x1b[3B\x1b[1G';
    const suffix = '\x1b[9A\x1b[3G\x1b[?25h';
    const paint = `${prefix}${eraseLines(rowCount(ticking))}${ticking}${suffix}`;
    const repainted = repaintInPlace(paint, COLUMNS, ROWS);
    expect(repainted.startsWith(prefix)).toBe(true);
    expect(repainted.endsWith(suffix)).toBe(true);
    expect(repainted).not.toContain('\x1b[2K');
  });

  it.each([
    ['a first paint with nothing to erase', frame(liveRegion())],
    ['a full clear Ink uses for overflowing frames', `\x1b[2J\x1b[3J\x1b[H${ticking}`],
    ['rows with tab stops', `${eraseLines(3)}a\tb\n`],
    ['rows with carriage returns', `${eraseLines(3)}progress 10%\rprogress 20%\n`],
    ['rows that move the cursor', `${eraseLines(3)}row\x1b[2Aagain\n`],
    ['a second erase inside the frame', `${eraseLines(3)}row\n${eraseLines(2)}row\n`],
    ['unexpected output before the erase', `text${eraseLines(3)}row\n`],
    ['a paint taller than the screen', `${eraseLines(3)}${'row\n'.repeat(ROWS)}`],
    ['an erase of a region taller than the screen', `${eraseLines(ROWS + 1)}row\n`],
  ])('leaves %s untouched', (_name, paint) => {
    expect(repaintInPlace(paint, COLUMNS, ROWS)).toBe(paint);
  });
});
