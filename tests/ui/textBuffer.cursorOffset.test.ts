/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import { TextBuffer } from '../../src/ui/textBuffer.js';
import { getTextBufferCursorOffset } from '../../src/ui/ink/AgentUI.js';

/**
 * Legacy reference calculation that copies all lines and converts the cursor
 * line into a code-point array on every call.
 */
function legacyCursorOffset(buffer: TextBuffer): number {
  const lines = buffer.getLines();
  const row = buffer.getCursorRow();
  const col = buffer.getCursorCol();
  let offset = 0;

  for (let i = 0; i < row; i++) {
    offset += lines[i]?.length ?? 0;
    offset += 1;
  }

  const cursorLine = lines[row] ?? '';
  return offset + Array.from(cursorLine).slice(0, col).join('').length;
}

function assertMatchesLegacy(buffer: TextBuffer): void {
  const expected = legacyCursorOffset(buffer);
  expect(buffer.getCursorOffset()).toBe(expected);
  expect(getTextBufferCursorOffset(buffer)).toBe(expected);
  // Cached repeat call must match as well
  expect(buffer.getCursorOffset()).toBe(expected);
}

describe('TextBuffer.getCursorOffset', () => {
  it('never calls buffer.getLines() when computing getTextBufferCursorOffset', () => {
    const buffer = new TextBuffer(40, 10, 'alpha\nbeta 🙂\ngamma');
    const getLinesSpy = vi.spyOn(buffer, 'getLines');

    expect(getTextBufferCursorOffset(buffer)).toBe('alpha\nbeta 🙂\ngamma'.length);
    buffer.setCursor(1, 6);
    expect(getTextBufferCursorOffset(buffer)).toBe('alpha\nbeta 🙂'.length);
    buffer.insert('!');
    expect(getTextBufferCursorOffset(buffer)).toBe('alpha\nbeta 🙂!'.length);

    expect(getLinesSpy).not.toHaveBeenCalled();
  });

  it('matches legacy offset after multi-line paste with mixed newlines and control chars', () => {
    const buffer = new TextBuffer(24, 6);
    assertMatchesLegacy(buffer);

    buffer.insert('hello');
    assertMatchesLegacy(buffer);

    // Paste multi-line payload with CRLF, standalone CR, tabs, and stripped control chars
    buffer.insert(' \x00world\r\nline\t2 🚀\rline 3 中文\x07!');
    assertMatchesLegacy(buffer);

    // Paste again in the middle of line 1
    buffer.setCursor(1, 5);
    assertMatchesLegacy(buffer);
    buffer.insert('INSERTED\nMIDDLE\n');
    assertMatchesLegacy(buffer);
  });

  it('matches legacy offset across undo and history recall via setText + setCursorPosition', () => {
    const buffer = new TextBuffer(30, 8, 'initial draft');
    assertMatchesLegacy(buffer);

    const historySnapshots = [
      { text: 'git commit -m "fix 🐛"', row: 0, col: 19 },
      { text: 'first line\nsecond line 日本語\nthird line', row: 1, col: 15 },
      { text: '', row: 0, col: 0 },
      { text: 'a\nb\nc\nd', row: 99, col: 99 }, // clamped
      { text: 'a\nb\nc\nd', row: -5, col: -5 }, // clamped
      { text: 'recalled 👨‍👩‍👧‍👦 entry\nnext', row: 0, col: 11 },
    ];

    for (const snap of historySnapshots) {
      buffer.setText(snap.text);
      assertMatchesLegacy(buffer);

      buffer.setCursorPosition(snap.row, snap.col);
      assertMatchesLegacy(buffer);

      // Also verify setCursor matches
      buffer.setCursor(snap.row, Math.max(0, snap.col - 2));
      assertMatchesLegacy(buffer);
    }
  });

  it('matches legacy offset across all cursor movement operations including wrapped lines', () => {
    const buffer = new TextBuffer(
      12,
      5,
      'hello world foo bar baz\nsecond 日本語 line\nthird 🚀✨ end',
    );
    assertMatchesLegacy(buffer);

    buffer.moveHome();
    assertMatchesLegacy(buffer);
    buffer.moveEnd();
    assertMatchesLegacy(buffer);

    // Walk left across the entire buffer one code point at a time
    while (buffer.getCursorRow() > 0 || buffer.getCursorCol() > 0) {
      buffer.moveLeft();
      assertMatchesLegacy(buffer);
    }

    // No-op moveLeft at (0, 0) keeps revision stable
    const revAtStart = buffer.getRevision();
    buffer.moveLeft();
    expect(buffer.getRevision()).toBe(revAtStart);
    assertMatchesLegacy(buffer);

    // Walk right across the entire buffer
    const endOffset = buffer.getText().length;
    while (buffer.getCursorOffset() < endOffset) {
      buffer.moveRight();
      assertMatchesLegacy(buffer);
    }

    // No-op moveRight at end keeps revision stable
    const revAtEnd = buffer.getRevision();
    buffer.moveRight();
    expect(buffer.getRevision()).toBe(revAtEnd);
    assertMatchesLegacy(buffer);

    // Visual up and down across wrapped rows
    for (let i = 0; i < 8; i++) {
      buffer.moveUp();
      assertMatchesLegacy(buffer);
    }
    for (let i = 0; i < 8; i++) {
      buffer.moveDown();
      assertMatchesLegacy(buffer);
    }

    // Word movements left and right across lines
    for (let i = 0; i < 15; i++) {
      buffer.moveWordLeft();
      assertMatchesLegacy(buffer);
    }
    for (let i = 0; i < 15; i++) {
      buffer.moveWordRight();
      assertMatchesLegacy(buffer);
    }
  });

  it('matches legacy offset across all deletion operations', () => {
    const buffer = new TextBuffer(40, 10, 'alpha beta  gamma\nsecond 🚀 line\nthird 日本語 line\nfourth');
    assertMatchesLegacy(buffer);

    // backspace mid-line and across newline
    buffer.setCursor(1, 8);
    assertMatchesLegacy(buffer);
    buffer.backspace();
    assertMatchesLegacy(buffer);

    buffer.moveHome();
    assertMatchesLegacy(buffer);
    buffer.backspace(); // merges line 1 into line 0
    assertMatchesLegacy(buffer);

    // forward delete mid-line and at EOL merge
    buffer.setCursor(0, 6);
    assertMatchesLegacy(buffer);
    buffer.delete();
    assertMatchesLegacy(buffer);

    buffer.moveEnd();
    assertMatchesLegacy(buffer);
    buffer.delete(); // merges next line
    assertMatchesLegacy(buffer);

    // deletePreviousWord with trailing spaces and Unicode
    buffer.setText('hello   世界🚀   test');
    assertMatchesLegacy(buffer);
    buffer.deletePreviousWord();
    assertMatchesLegacy(buffer);
    buffer.deletePreviousWord();
    assertMatchesLegacy(buffer);
    buffer.deletePreviousWord();
    assertMatchesLegacy(buffer);

    // deleteToEnd mid-line and at EOL
    buffer.setText('line one\nline two\nline three');
    buffer.setCursor(0, 4);
    assertMatchesLegacy(buffer);
    buffer.deleteToEnd();
    assertMatchesLegacy(buffer);
    buffer.deleteToEnd(); // at EOL -> merges line two
    assertMatchesLegacy(buffer);

    // deleteToStart mid-line and at col 0
    buffer.setCursor(0, 6);
    assertMatchesLegacy(buffer);
    buffer.deleteToStart();
    assertMatchesLegacy(buffer);
    const revAtCol0 = buffer.getRevision();
    buffer.deleteToStart();
    expect(buffer.getRevision()).toBe(revAtCol0);
    assertMatchesLegacy(buffer);
  });

  it('matches legacy offset for edits inside long Unicode lines (ZWJ emoji, combining marks, CJK, lone surrogates)', () => {
    const zwj = '👨‍👩‍👧‍👦';
    const combining = 'e\u0301a\u0300\u0323';
    const cjkAndAstral = '日本語テスト𠀀𠀁';
    const loneHighAtEnd = '\uD800';
    const loneHighBeforeAscii = '\uD800x';
    const loneHighBeforeHigh = '\uD800\uD800';
    const loneLow = '\uDC00';
    const reversedPair = '\uDC00\uD800';

    const longUnicodeLine = [
      'prefix-',
      zwj.repeat(20),
      '-',
      combining.repeat(25),
      '-',
      cjkAndAstral.repeat(25),
      '-',
      loneHighBeforeAscii,
      loneHighBeforeHigh,
      loneLow,
      reversedPair,
      '-suffix-',
      loneHighAtEnd,
    ].join('');

    const buffer = new TextBuffer(50, 10, `top\n${longUnicodeLine}\nbottom`);
    assertMatchesLegacy(buffer);

    // Sample cursor positions across the entire long Unicode line, including lone surrogates
    const totalCodePoints = Array.from(longUnicodeLine).length;
    for (let col = 0; col <= totalCodePoints; col += 7) {
      buffer.setCursor(1, col);
      assertMatchesLegacy(buffer);
    }
    // Explicitly check the tail around every lone surrogate
    for (let col = totalCodePoints - 20; col <= totalCodePoints; col++) {
      buffer.setCursor(1, col);
      assertMatchesLegacy(buffer);
    }

    // Perform edits inside the long Unicode line
    buffer.setCursor(1, 25);
    buffer.insert(`👩‍💻${combining}\uD800`);
    assertMatchesLegacy(buffer);

    buffer.backspace();
    assertMatchesLegacy(buffer);

    buffer.delete();
    assertMatchesLegacy(buffer);

    buffer.moveWordLeft();
    assertMatchesLegacy(buffer);

    buffer.moveWordRight();
    assertMatchesLegacy(buffer);

    buffer.insert('\nsplit\n');
    assertMatchesLegacy(buffer);
  });

  it('preserves revision and cached text across setViewport and cursor-only moves', () => {
    const buffer = new TextBuffer(20, 5, 'hello world\nsecond line');
    const initialRev = buffer.getRevision();
    const initialOffset = buffer.getCursorOffset();
    const initialText = buffer.getText();

    // setViewport must NOT invalidate revision or cached offset
    buffer.setViewport(8, 3);
    expect(buffer.getRevision()).toBe(initialRev);
    expect(buffer.getCursorOffset()).toBe(initialOffset);
    expect(buffer.getText()).toBe(initialText);

    // Cursor-only move bumps revision and updates offset, while text remains identical
    buffer.moveLeft();
    const movedRev = buffer.getRevision();
    expect(movedRev).toBeGreaterThan(initialRev);
    expect(buffer.getCursorOffset()).toBe(initialOffset - 1);
    expect(buffer.getText()).toBe(initialText);

    // Content mutation bumps revision and updates both text and offset
    buffer.insert('X');
    expect(buffer.getRevision()).toBeGreaterThan(movedRev);
    expect(buffer.getText()).toBe('hello world\nsecond linXe');
    assertMatchesLegacy(buffer);
  });
});
