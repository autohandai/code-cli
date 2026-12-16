/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import { TextBuffer } from '../../../src/ui/textBuffer.js';
import { AgentUI, createInitialUIState } from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function renderComposer(options: {
  files?: string[];
  onInstruction?: (text: string) => void;
  onInputChange?: (value: string) => void;
} = {}) {
  const onInstruction = options.onInstruction ?? vi.fn();
  const onInputChange = options.onInputChange ?? vi.fn();
  const files = options.files ?? ['src/app.ts', 'src/index.ts', 'docs/readme.md'];

  const instance = render(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AgentUI, {
          state: createInitialUIState(),
          onInstruction,
          onEscape: vi.fn(),
          onCtrlC: vi.fn(),
          onInputChange,
          filesProvider: () => files,
          skillsProvider: () => [
            { name: 'review', description: 'Review changes', isActive: false },
          ],
          messageTargetsProvider: () => [
            { alias: 'lead', label: 'Lead agent', description: 'Team lead' },
          ],
          slashCommands: [
            { command: '/help', description: 'Show help', implemented: true },
            { command: '/model', description: 'Switch model', implemented: true },
          ],
        }),
      ),
    ),
  );

  return { ...instance, onInstruction, onInputChange };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('AgentUI syncInputFromBuffer reuse in immediate mention detection', () => {
  it('performs only one post-edit buffer join and one cursor conversion per keystroke', async () => {
    const { stdin } = renderComposer();
    await wait(30);

    let postInsertGetTextCalls = 0;
    let postInsertGetCursorOffsetCalls = 0;
    let postInsertGetLinesCalls = 0;
    let trackingPostInsert = false;

    const origInsert = TextBuffer.prototype.insert;
    const origGetText = TextBuffer.prototype.getText;
    const origGetCursorOffset = TextBuffer.prototype.getCursorOffset;
    const origGetLines = TextBuffer.prototype.getLines;

    vi.spyOn(TextBuffer.prototype, 'insert').mockImplementation(function (this: TextBuffer, text: string) {
      const res = origInsert.call(this, text);
      trackingPostInsert = true;
      return res;
    });

    vi.spyOn(TextBuffer.prototype, 'getText').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) {
        postInsertGetTextCalls += 1;
      }
      return origGetText.call(this);
    });

    vi.spyOn(TextBuffer.prototype, 'getCursorOffset').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) {
        postInsertGetCursorOffsetCalls += 1;
      }
      return origGetCursorOffset.call(this);
    });

    vi.spyOn(TextBuffer.prototype, 'getLines').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) {
        postInsertGetLinesCalls += 1;
      }
      return origGetLines.call(this);
    });

    // Single character edit triggering immediate mention detection
    stdin.write('@');
    expect(postInsertGetTextCalls).toBe(1);
    expect(postInsertGetCursorOffsetCalls).toBe(1);
    expect(postInsertGetLinesCalls).toBe(0);

    // Second character edit continuing the mention query
    trackingPostInsert = false;
    postInsertGetTextCalls = 0;
    postInsertGetCursorOffsetCalls = 0;
    postInsertGetLinesCalls = 0;

    stdin.write('a');
    expect(postInsertGetTextCalls).toBe(1);
    expect(postInsertGetCursorOffsetCalls).toBe(1);
    expect(postInsertGetLinesCalls).toBe(0);
  });

  it('reuses exact UTF-16 offset after emoji for immediate mention detection and Tab acceptance', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    stdin.write('🚀 @app');
    stdin.write('\t');
    await wait(30);
    stdin.write('\r');
    await wait(30);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('🚀 @src/app.ts');
  });

  it('reuses exact offset after combining marks for immediate mention detection and Tab acceptance', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    stdin.write('cafe\u0301 @app');
    stdin.write('\t');
    await wait(30);
    stdin.write('\r');
    await wait(30);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('cafe\u0301 @src/app.ts');
  });

  it('handles multiline edits with one post-edit join/conversion and accurate mention acceptance', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    stdin.write('first line');
    // Alt+Enter inserts a newline in TextBuffer
    stdin.write('\x1b\r');
    await wait(20);

    let postInsertGetTextCalls = 0;
    let postInsertGetCursorOffsetCalls = 0;
    let postInsertGetLinesCalls = 0;
    let trackingPostInsert = false;

    const origInsert = TextBuffer.prototype.insert;
    const origGetText = TextBuffer.prototype.getText;
    const origGetCursorOffset = TextBuffer.prototype.getCursorOffset;
    const origGetLines = TextBuffer.prototype.getLines;

    vi.spyOn(TextBuffer.prototype, 'insert').mockImplementation(function (this: TextBuffer, text: string) {
      const res = origInsert.call(this, text);
      trackingPostInsert = true;
      return res;
    });
    vi.spyOn(TextBuffer.prototype, 'getText').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) postInsertGetTextCalls += 1;
      return origGetText.call(this);
    });
    vi.spyOn(TextBuffer.prototype, 'getCursorOffset').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) postInsertGetCursorOffsetCalls += 1;
      return origGetCursorOffset.call(this);
    });
    vi.spyOn(TextBuffer.prototype, 'getLines').mockImplementation(function (this: TextBuffer) {
      if (trackingPostInsert) postInsertGetLinesCalls += 1;
      return origGetLines.call(this);
    });

    stdin.write('@ind');
    expect(postInsertGetTextCalls).toBe(1);
    expect(postInsertGetCursorOffsetCalls).toBe(1);
    expect(postInsertGetLinesCalls).toBe(0);

    vi.restoreAllMocks();

    stdin.write('\t');
    await wait(30);
    stdin.write('\r');
    await wait(30);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('first line\n@src/index.ts');
  });

  it('accepts an immediate mention when text and Tab arrive synchronously before React effects flush', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    // Synchronous text + Tab in the same tick before React effects run
    stdin.write('@app');
    stdin.write('\t');
    await wait(30);
    stdin.write('\r');
    await wait(30);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('@src/app.ts');
  });

  it('accepts immediate slash, skill, and target mentions when text and Tab arrive synchronously', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    stdin.write('$rev');
    stdin.write('\t');
    await wait(20);
    stdin.write('\r');
    await wait(20);

    stdin.write('/he');
    stdin.write('\t');
    await wait(20);
    stdin.write('\r');
    await wait(20);

    stdin.write(':le');
    stdin.write('\t');
    await wait(20);
    stdin.write('\r');
    await wait(20);

    expect(onInstruction).toHaveBeenNthCalledWith(1, '$review');
    expect(onInstruction).toHaveBeenNthCalledWith(2, '/help');
    expect(onInstruction).toHaveBeenNthCalledWith(3, ':lead');
  });

  it('preserves trailing lines when accepting a mention on an earlier line of a multiline draft', async () => {
    const onInstruction = vi.fn();
    const { stdin } = renderComposer({ onInstruction });
    await wait(30);

    stdin.write('check ');
    stdin.write('\x1b\r');
    stdin.write('second line');
    // Move up to line 1 (end of "check ")
    stdin.write('\x1b[A');
    await wait(20);

    stdin.write('@read');
    stdin.write('\t');
    await wait(30);
    stdin.write('\r');
    await wait(30);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('check @docs/readme.md \nsecond line');
  });
});
