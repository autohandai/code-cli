/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import stringWidth from 'string-width';

/** ansi-escapes `eraseLines(n)`: erase a row and move up, n times, then column 1. */
const ERASE_LINES = /(?:\x1b\[2K\x1b\[1A)*\x1b\[2K\x1b\[G/;
/** log-update's return-to-bottom prefix: hide the caret, move down to the last row, column 1. */
const RETURN_TO_BOTTOM = /^(?:\x1b\[\?25l)?(?:\x1b\[\d+B)?(?:\x1b\[\d*G)?$/;
/** log-update's caret suffix: move up to the caret row and column, then show it. */
const CARET_SUFFIX = /(?:\x1b\[\d+A)?\x1b\[\d*G\x1b\[\?25h$/;
/** Text that only advances the cursor: printable runs, SGR styles, OSC strings (links, titles) and newlines. */
const PLAIN_TEXT = /^(?:[^\x00-\x1f\x7f-\x9f]|\n|\x1b\[[0-9;:]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))*$/;
const ZERO_WIDTH = /\x1b\[[0-9;:]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

const cursorUp = (rows: number): string => rows > 0 ? `\x1b[${rows}A` : '';
const insertRows = (rows: number): string => `\x1b[${rows}L`;
const deleteRows = (rows: number): string => `\x1b[${rows}M`;
const COLUMN_ONE = '\x1b[G';
const ERASE_TO_END_OF_ROW = '\x1b[K';

/**
 * A row that exactly fills the terminal leaves the cursor in the pending-wrap
 * state on its last cell, where erase-to-end-of-row would remove that cell.
 */
function leavesCursorBeforeRowEnd(row: string, columns: number): boolean {
  const width = stringWidth(row.replace(ZERO_WIDTH, ''));
  return width === 0 || width % columns !== 0;
}

/**
 * Rewrites one of Ink's live-region paints so the terminal never shows an
 * erased row. log-update erases every row of the previous frame and then
 * writes the next one (with any console or <Static> output above it). A
 * terminal that does not apply DEC 2026 synchronized output, or that is read
 * mid-write, shows the region blank until the write completes: the composer,
 * footer and lanes list flicker on every spinner tick.
 *
 * The rewrite moves to the top of the region instead, inserts or deletes rows
 * there so rows anchored to the bottom (composer, footer, lanes) keep their
 * screen position, and overwrites each row in place before clearing its tail.
 * Rows freed by a shorter frame are already blank after the row deletion, so
 * the display is never erased (iTerm2 archives erase-display into scrollback).
 * The final screen is the one Ink's paint produces. Paints that are not a
 * plain erase-then-write, or whose old or new region is taller than the
 * screen, are returned unchanged.
 */
export function repaintInPlace(paint: string, columns: number, screenRows: number): string {
  const erase = ERASE_LINES.exec(paint);
  if (!erase) return paint;
  const prefix = paint.slice(0, erase.index);
  if (!RETURN_TO_BOTTOM.test(prefix)) return paint;
  const written = paint.slice(erase.index + erase[0].length);
  const suffix = CARET_SUFFIX.exec(written)?.[0] ?? '';
  const body = written.slice(0, written.length - suffix.length);
  if (!PLAIN_TEXT.test(body)) return paint;

  const previousRows = erase[0].split('\x1b[2K').length - 1;
  const rows = body.split('\n');
  // Moving to the region's top and shifting rows there is only exact while both
  // regions fit on screen; a taller paint (a long command output) scrolls past it.
  if (previousRows > screenRows || rows.length > screenRows) return paint;
  const delta = rows.length - previousRows;
  const top = delta > 0
    ? `${'\n'.repeat(delta)}${cursorUp(previousRows - 1 + delta)}${COLUMN_ONE}${insertRows(delta)}`
    : `${cursorUp(previousRows - 1)}${COLUMN_ONE}${delta < 0 ? deleteRows(-delta) : ''}`;
  const rewritten = rows
    .map(row => leavesCursorBeforeRowEnd(row, columns) ? row + ERASE_TO_END_OF_ROW : row)
    .join('\n');
  return prefix + top + rewritten + suffix;
}
