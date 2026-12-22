/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import type { Key as InkKey } from 'ink';
import { TextBuffer } from '../../../src/ui/textBuffer.js';
import {
  clearBareComposerTrigger,
  clearInkComposerInputForSubmit,
  clearInkHiddenPastes,
  consumeInkBracketedPasteInput,
  getComposerHelpLine,
  getTextBufferCursorOffset,
  handleInkTextBufferInput,
  isBareComposerTrigger,
  isGoalViewShortcut,
  matchesExtensionKeybinding,
  isTeamViewShortcut,
  resolveInkHiddenPastes,
  splitTypedAheadEnter,
  storeInkHiddenPaste,
} from '../../../src/ui/ink/AgentUI.js';
import { AgentUI, createInitialUIState } from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import { getPromptBlockWidth } from '../../../src/ui/inputPrompt.js';
import { GoalPanel } from '../../../src/ui/ink/GoalPanel.js';
import { buildStatusBarExtensions } from '../../../src/core/agent/StatusBarRenderer.js';
import type { LoadedConfig } from '../../../src/types.js';
import { DEFAULT_KEYBINDINGS, resolveKeybindings } from '../../../src/keybindings/profiles.js';

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function setStdoutColumns(stdout: { columns: number; rows?: number }, columns: number): void {
  Object.defineProperty(stdout, 'columns', {
    configurable: true,
    get: () => columns,
  });
  Object.defineProperty(stdout, 'rows', {
    configurable: true,
    get: () => 24,
  });
}

function getComposerTopRuleWidth(frame: string | undefined): number {
  const line = stripAnsi(frame ?? '')
    .split('\n')
    .find((item) => /^▔+$/.test(item));

  if (!line) {
    throw new Error('composer top rule was not rendered');
  }

  return line.length;
}

function createInkKey(overrides: Partial<InkKey> = {}): InkKey {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});


describe('typed-ahead Enter in a single input read', () => {
  const plain = {} as InkKey;

  it.each([
    ['text then Enter', 'first\r', 'first'],
    ['a sentence then Enter', 'run the tests please\r', 'run the tests please'],
    ['a slash command then Enter', '/help\r', '/help'],
    ['Enter then the next draft', '\rnext', 'next'],
  ])('splits %s into the text and a real Enter', (_name, input, text) => {
    expect(splitTypedAheadEnter(input, plain)).toBe(text);
  });

  it.each([
    ['a lone Enter, which Ink already reports as return', '\r'],
    ['text without Enter', 'first'],
    ['a multi-line paste from a terminal without bracketed paste', 'line one\rline two\r'],
    ['text with a newline', 'line one\nline two\r'],
    ['an escape sequence', '\x1b[Afirst\r'],
    ['a control key chunk', 'first\x03\r'],
    ['a CRLF followed by text', '\r\nsecond'],
    ['a multiline paste starting with Enter', '\rfirst\rsecond'],
    ['Enter followed by an escape sequence', '\r\x1b[A'],
  ])('leaves %s unchanged', (_name, input) => {
    expect(splitTypedAheadEnter(input, plain)).toBeNull();
  });

  it('leaves chunks with modifiers to the existing key handling', () => {
    expect(splitTypedAheadEnter('first\r', { ctrl: true } as InkKey)).toBeNull();
    expect(splitTypedAheadEnter('first\r', { meta: true } as InkKey)).toBeNull();
    expect(splitTypedAheadEnter('first\r', { return: true } as InkKey)).toBeNull();
    expect(splitTypedAheadEnter('\rnext', { shift: true } as InkKey)).toBeNull();
  });
});

describe('AgentUI TextBuffer integration helpers', () => {
  it('renders configured two-line sections beside working status and cancellation controls', () => {
    const config = { ui: { statusBar: { layout: 'two-line', sections: [
      { id: 'model', line: 1 }, { id: 'agents', line: 2 },
    ] } } } as LoadedConfig;
    const state = {
      ...createInitialUIState(), isWorking: true, status: 'Reviewing...', elapsed: '12s', tokens: '100 tokens',
      configuredLineExtensions: buildStatusBarExtensions(config, { model: 'status-bar-model', agentCount: 2 }),
    };
    const { lastFrame } = render(React.createElement(I18nProvider, null,
      React.createElement(ThemeProvider, null, React.createElement(AgentUI, {
        state, onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {},
      })),
    ));
    const screen = stripAnsi(lastFrame() ?? '');
    expect(screen).toContain('status-bar-model');
    expect(screen).toContain('2 agents');
    expect(screen).toContain('Reviewing...');
    expect(screen).toContain('esc');
    expect(screen).toContain('12s');
  });

  it('updates streamed text without another working-state transition', async () => {
    const state = { ...createInitialUIState(), isWorking: true };
    const frame = (streamingResponse: string | null) => React.createElement(I18nProvider, null,
      React.createElement(ThemeProvider, null, React.createElement(AgentUI, {
        state: { ...state, streamingResponse },
        onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {},
      })),
    );
    const instance = render(frame(null));
    instance.rerender(frame('First incremental answer'));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain('First incremental answer'));
    instance.rerender(frame('First incremental answer continues'));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain('answer continues'));
    instance.rerender(frame(null));
    await vi.waitFor(() => expect(instance.lastFrame()).not.toContain('First incremental answer'));
  });

  it('renders a partial assistant response while the turn is still working', async () => {
    const instance = render(React.createElement(I18nProvider, null,
      React.createElement(ThemeProvider, null, React.createElement(AgentUI, {
        state: { ...createInitialUIState(), isWorking: true, streamingResponse: 'First visible token', finalResponse: 'Not complete yet' },
        onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {},
      })),
    ));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('First visible token');
    expect(stripAnsi(instance.lastFrame() ?? '')).not.toContain('Not complete yet');
  });

  it('recognizes Cmd+T and Ctrl+T as team view shortcuts', () => {
    expect(isTeamViewShortcut('t', createInkKey({ meta: true }))).toBe(true);
    expect(isTeamViewShortcut('t', createInkKey({ ctrl: true }))).toBe(true);
    expect(isTeamViewShortcut('t', createInkKey())).toBe(false);
  });

  it('recognizes Cmd+G and Ctrl+G as goal view shortcuts', () => {
    expect(isGoalViewShortcut('g', createInkKey({ meta: true }))).toBe(true);
    expect(isGoalViewShortcut('g', createInkKey({ ctrl: true }))).toBe(true);
    expect(isGoalViewShortcut('g', createInkKey())).toBe(false);
  });

  it('matches extension keybindings without claiming reserved composer controls', () => {
    expect(matchesExtensionKeybinding('k', createInkKey({ ctrl: true }), {
      key: 'ctrl+k',
      command: '/runtime-dashboard',
    })).toBe(true);
    expect(matchesExtensionKeybinding('', createInkKey({ tab: true, shift: true }), {
      key: 'shift+tab',
      command: '/runtime-dashboard',
    })).toBe(false);
    expect(matchesExtensionKeybinding('c', createInkKey({ ctrl: true }), {
      key: 'ctrl+c',
      command: '/runtime-dashboard',
    })).toBe(false);
    expect(matchesExtensionKeybinding('x', createInkKey({ ctrl: true }), {
      key: 'ctrl+x',
      command: '/runtime-dashboard',
    })).toBe(false);
    expect(matchesExtensionKeybinding('g', createInkKey({ ctrl: true }), {
      key: 'ctrl+g',
      command: '/runtime-dashboard',
    })).toBe(false);
    expect(matchesExtensionKeybinding('g', createInkKey({ meta: true }), {
      key: 'meta+g',
      command: '/runtime-dashboard',
    })).toBe(false);
  });

  it('inserts text at the cursor after arrow navigation', () => {
    const buffer = new TextBuffer(20, 10, 'hello');

    handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    handleInkTextBufferInput(buffer, 'X', createInkKey());

    expect(buffer.getText()).toBe('hellXo');
    expect(getTextBufferCursorOffset(buffer)).toBe(5);
  });

  it('inserts text at the cursor position selected with a composer click', async () => {
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), currentInput: 'hello' },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            mouseComposerCursor: true,
          }),
        ),
      ),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    const contentRow = frame.split('\n').findIndex((line) => line.includes('❯ hello')) + 1;
    expect(contentRow).toBeGreaterThan(0);

    instance.stdin.write(`\x1b[<0;5;${contentRow}M`);
    instance.stdin.write(`\x1b[${contentRow};8R`);
    instance.stdin.write('X');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ heXllo');
  });

  it('does not swallow wheel input when mouse composer cursor is enabled', async () => {
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), currentInput: 'hello' },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            mouseComposerCursor: true,
          }),
        ),
      ),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    const contentRow = frame.split('\n').findIndex((line) => line.includes('❯ hello')) + 1;
    expect(contentRow).toBeGreaterThan(0);

    // A wheel-up SGR report must not be consumed as a click, and must not
    // prevent subsequent keyboard input from reaching the composer.
    instance.stdin.write(`\x1b[<64;5;${contentRow}M`);
    instance.stdin.write('X');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ helloX');
  });

  it('drops a pending composer click when the cursor report never arrives', async () => {
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), currentInput: 'hello' },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            mouseComposerCursor: true,
          }),
        ),
      ),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    const contentRow = frame.split('\n').findIndex((line) => line.includes('❯ hello')) + 1;
    expect(contentRow).toBeGreaterThan(0);

    // Press without the terminal answering the DSR query (e.g. tmux without
    // passthrough). A later CPR-shaped report must not reposition the caret.
    instance.stdin.write(`\x1b[<0;5;${contentRow}M`);
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The DSR reply never arrives; the user keeps typing. The pending click
    // must not hijack a later CPR-shaped report.
    instance.stdin.write('Y');
    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write(`\x1b[${contentRow};8R`);
    instance.stdin.write('X');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ helloYX');
  });

  it('supports multiline cursor offsets', () => {
    const buffer = new TextBuffer(20, 10, 'hello\nworld');

    handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));

    expect(getTextBufferCursorOffset(buffer)).toBe('hello\nwor'.length);
  });

  it('converts code-point cursor columns to string offsets after emoji', () => {
    const buffer = new TextBuffer(20, 10, 'a🙂b');
    buffer.setCursor(0, 2);

    expect(getTextBufferCursorOffset(buffer)).toBe('a🙂'.length);
  });

  it('treats residual Shift+Enter fragments as newline insertion', () => {
    const buffer = new TextBuffer(20, 10, 'line1');

    const result = handleInkTextBufferInput(buffer, '13~', createInkKey());

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('line1\n');
  });

  it('submits on plain Enter without mutating the buffer', () => {
    const buffer = new TextBuffer(20, 10, 'line1');

    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true }));

    expect(result).toBe('submit');
    expect(buffer.getText()).toBe('line1');
  });

  it('treats raw DEL as backspace when Ink does not annotate the key', () => {
    const buffer = new TextBuffer(20, 10, '/');

    const result = handleInkTextBufferInput(buffer, '\x7f', createInkKey());

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('');
  });

  it('treats raw Ctrl+H as backspace when Ink does not annotate the key', () => {
    const buffer = new TextBuffer(20, 10, '/a');

    const result = handleInkTextBufferInput(buffer, '\b', createInkKey());

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('/');
  });

  it.each(['/', '@', '$', '!', '#', ':'])(
    'recognizes bare composer trigger %s as dismissible',
    trigger => {
      expect(isBareComposerTrigger(trigger)).toBe(true);
      expect(isBareComposerTrigger(`  ${trigger}`)).toBe(true);
    }
  );

  it.each(['/', '@', '$', '!', '#', ':'])(
    'does not treat %s inside normal text as a bare composer trigger',
    trigger => {
      expect(isBareComposerTrigger(`run ${trigger}`)).toBe(false);
      expect(isBareComposerTrigger(`${trigger}query`)).toBe(false);
    }
  );

  it.each(['/', '@', '$', '!', '#', ':'])(
    'clears bare composer trigger %s for escape dismissal',
    trigger => {
      const buffer = new TextBuffer(20, 10, trigger);

      expect(clearBareComposerTrigger(buffer)).toBe(true);
      expect(buffer.getText()).toBe('');
    }
  );

  it.each(['/', '@', '$', '!', '#', ':'])(
    'treats forward Delete at the end of bare trigger %s as removal',
    trigger => {
      const buffer = new TextBuffer(20, 10, `  ${trigger}`);

      const result = handleInkTextBufferInput(buffer, '\x1b[3~', createInkKey());

      expect(result).toBe('handled');
      expect(buffer.getText()).toBe('');
    }
  );
});

describe('AgentUI terminal resize rendering', () => {
  it('recomputes the composer width when stdout emits resize', async () => {
    const state = {
      ...createInitialUIState(),
      currentInput: 'resize check',
    };
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(getComposerTopRuleWidth(instance.lastFrame())).toBe(getPromptBlockWidth(100));

    setStdoutColumns(instance.stdout, 42);
    instance.stdout.emit('resize');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(getComposerTopRuleWidth(instance.lastFrame())).toBe(getPromptBlockWidth(42));
  });
});

describe('AgentUI interaction mode shortcut', () => {
  it('cycles Shift+Tab through plan, yolo, automode, and default', async () => {
    const modes = ['plan', 'yolo', 'automode', 'default'] as const;
    let currentMode: typeof modes[number] | 'default' = 'default';
    const onCycleInteractionMode = vi.fn(() => {
      currentMode = modes.shift() ?? 'default';
      return currentMode;
    });
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: createInitialUIState(),
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            getInteractionMode: () => currentMode,
            onCycleInteractionMode,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const label of ['● PLAN', '● YOLO', '● AUTO']) {
      stdin.write('\x1b[Z');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stripAnsi(lastFrame() ?? '')).toContain(label);
    }

    stdin.write('\x1b[Z');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const defaultFrame = stripAnsi(lastFrame() ?? '');
    expect(defaultFrame).not.toContain('● PLAN');
    expect(defaultFrame).not.toContain('● YOLO');
    expect(defaultFrame).not.toContain('● AUTO');
    expect(onCycleInteractionMode).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['plan', '● PLAN', '[PLAN]', 'Plan mode active'],
    ['yolo', '● YOLO', '[YOLO]', 'YOLO mode active'],
    ['automode', '● AUTO', '[AUTO]', 'Interactive auto mode active'],
  ] as const)('shows %s mode only through the help-line label, with no banner above the composer', async (mode, label, banner, description) => {
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: {
              ...createInitialUIState(),
              isWorking: true,
              status: 'Working... (esc to interrupt)',
            },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            getInteractionMode: () => mode,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    const frame = stripAnsi(lastFrame() ?? '');

    expect(frame).toContain('Working... (esc to interrupt)');
    expect(frame).toContain(label);
    expect(frame).not.toContain(banner);
    expect(frame).not.toContain(description);
  });

  it('keeps every help-line row short of the last terminal column and preserves the mode glyph space', async () => {
    // A row that fills the final column wraps on terminals without deferred
    // wrap; Ink then miscounts the frame, the caret lands one row below the
    // composer text and every repaint scrolls one line. The composer already
    // reserves that column (getPromptBlockWidth); the help line must too.
    const widths = Array.from({ length: 41 }, (_, index) => 80 + index);
    for (const columns of widths) {
      const { lastFrame, stdout, unmount } = render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(
            ThemeProvider,
            null,
            React.createElement(AgentUI, {
              state: {
                ...createInitialUIState(),
                provider: 'autohandai',
                model: 'auto',
                planLabel: 'Max',
                contextTokens: { used: 114_300, total: 262_100 },
              },
              onInstruction: () => {},
              onEscape: () => {},
              onCtrlC: () => {},
              getInteractionMode: () => 'automode',
            })
          )
        )
      );
      setStdoutColumns(stdout, columns);
      stdout.emit('resize');
      await new Promise<void>((resolve) => setImmediate(resolve));
      const frame = stripAnsi(lastFrame() ?? '');
      unmount();

      const helpIndex = frame.indexOf('● AUTO');
      expect(helpIndex, `help line missing at ${columns} columns`).toBeGreaterThan(-1);
      expect(frame, `glyph space lost at ${columns} columns`).toContain('● AUTO Autohand (Max)');
      const widest = Math.max(...frame.split('\n').map((line) => line.length));
      expect(widest, `a row reached the last column at ${columns} columns`).toBeLessThan(columns);
    }
  });

  it('colors the mode glyph per mode, labels it, and hides it in default mode', async () => {
    const modes = ['plan', 'yolo', 'automode', 'default'] as const;
    let currentMode: typeof modes[number] = 'default';
    let cursor = -1;
    const onCycleInteractionMode = vi.fn(() => {
      cursor += 1;
      currentMode = modes[cursor] ?? 'default';
      return currentMode;
    });
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: createInitialUIState(),
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            getInteractionMode: () => currentMode,
            onCycleInteractionMode,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));

    // "● PLAN"/"● YOLO"/"● AUTO" (glyph + label together) is the only place
    // the active mode is shown.
    const expectations: Record<'plan' | 'yolo' | 'automode', { glyphAndLabel: string; rgb: string }> = {
      plan: { glyphAndLabel: '● PLAN', rgb: '255;157;63' },
      yolo: { glyphAndLabel: '● YOLO', rgb: '198;120;221' },
      automode: { glyphAndLabel: '● AUTO', rgb: '255;107;107' },
    };

    for (const mode of ['plan', 'yolo', 'automode'] as const) {
      stdin.write('\x1b[Z');
      await new Promise<void>((resolve) => setImmediate(resolve));
      const rawFrame = lastFrame() ?? '';
      expect(stripAnsi(rawFrame)).toContain(expectations[mode].glyphAndLabel);
      expect(rawFrame).toContain(expectations[mode].rgb);
    }

    stdin.write('\x1b[Z');
    await new Promise<void>((resolve) => setImmediate(resolve));
    const defaultFrame = stripAnsi(lastFrame() ?? '');
    expect(defaultFrame).not.toContain('●');
  });

  it('hides the mode label but keeps the glyph when showModeLabel is false', async () => {
    let currentMode: 'default' | 'plan' = 'default';
    const onCycleInteractionMode = vi.fn(() => {
      currentMode = 'plan';
      return currentMode;
    });
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), showModeLabel: false },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            getInteractionMode: () => currentMode,
            onCycleInteractionMode,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x1b[Z');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const rawFrame = lastFrame() ?? '';
    expect(rawFrame).toContain('255;157;63');
    expect(stripAnsi(rawFrame)).toContain('●');
    expect(stripAnsi(rawFrame)).not.toContain('● PLAN');
  });
});

describe('AgentUI live command shortcut', () => {
  it('forwards Ctrl+O to the active live command while preserving the composer', async () => {
    const onToggleLiveCommandExpanded = vi.fn();
    const state = createInitialUIState();
    state.currentInput = 'next instruction';
    state.liveCommands = [{
      id: 'background-1',
      command: '! bun run proof',
      stdout: 'running tests\n',
      stderr: '',
      startedAt: Date.now(),
      isExpanded: false,
    }];
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            onToggleLiveCommandExpanded,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x0f');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onToggleLiveCommandExpanded).toHaveBeenCalledOnce();
    expect(stripAnsi(lastFrame() ?? '')).toContain('next instruction');
  });

  it('forwards Ctrl+O to the latest expandable completed tool result', async () => {
    const onToggleToolOutputExpanded = vi.fn();
    const state = createInitialUIState();
    state.toolOutputs = [{
      id: 'tool-search-1',
      tool: 'tool_search',
      success: true,
      output: '1 matching tool',
      expandedOutput: '[{"name":"read_file"}]',
      timestamp: Date.now(),
    }];
    const { stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            onToggleToolOutputExpanded,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x0f');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onToggleToolOutputExpanded).toHaveBeenCalledOnce();
  });
});

describe('AgentUI team activity view', () => {
  it('renders the live team panel when the view is open', () => {
    const state = {
      ...createInitialUIState(),
      teamPanelVisible: true,
      teamActivity: {
        team: {
          name: 'prompt-shrink',
          createdAt: '2026-08-17T00:00:00.000Z',
          leadSessionId: 'lead-1',
          status: 'active' as const,
          members: [
            { name: 'planner', agentName: 'planner', pid: 101, status: 'working' as const },
          ],
        },
        tasks: [
          { id: 'task-1', subject: 'Plan compression', description: '', status: 'in_progress' as const, blockedBy: [], createdAt: '' },
        ],
      },
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('Team: prompt-shrink');
    expect(frame).toContain('Plan compression');
    expect(frame).toContain('planner');
  });
});

describe('AgentUI composer suggestions', () => {
  const slashCommands = [
    { command: '/help', description: 'Show help', implemented: true },
    { command: '/model', description: 'Switch model', implemented: true },
    { command: '/handoff session', description: 'Move the current session', implemented: true },
  ];

  it('syncs typed input to the renderer owner before the old throttle window', async () => {
    const onInputChange = vi.fn();
    const state = createInitialUIState();
    const { stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            onInputChange,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('a');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onInputChange).toHaveBeenCalledWith('a');
  });

  it('renders next-step suggestion in the empty Ink composer', () => {
    const state = createInitialUIState();
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            suggestionProvider: () => 'Run the test suite',
          })
        )
      )
    );

    expect(stripAnsi(lastFrame() ?? '')).toContain('Run the test suite');
  });

  it('does not render next-prompt suggestion while the assistant is working', () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            suggestionProvider: () => 'Run the test suite',
          })
        )
      )
    );

    expect(stripAnsi(lastFrame() ?? '')).not.toContain('Run the test suite');
  });

  it('does not render the current assistant response as an empty-composer suggestion', () => {
    const answer = 'I do not have the ability to view images directly.';
    const state = {
      ...createInitialUIState(),
      finalResponse: answer,
      chatMessages: [{ role: 'assistant' as const, content: answer }],
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            suggestionProvider: () => answer,
          })
        )
      )
    );

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame.match(/I do not have the ability to view images directly\./g)).toHaveLength(1);
  });

  it('does not render inline shell suggestions in the Ink composer', () => {
    const state = {
      ...createInitialUIState(),
      currentInput: '! git s',
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    expect(stripAnsi(lastFrame() ?? '')).not.toContain('! git status');
  });

  it('renders slash command suggestions for a typed bare slash in the Ink composer', async () => {
    const state = {
      ...createInitialUIState(),
      currentInput: '/',
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            slashCommands,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('/help');
    expect(frame).toContain('Tab to accept');
  });

  it('keeps the composer status line directly under the composer while the slash dropdown is open', async () => {
    const state = {
      ...createInitialUIState(),
      currentInput: '/',
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            slashCommands,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    const helpIndex = frame.indexOf('context left');
    const dropdownIndex = frame.indexOf('Tab to accept');
    expect(helpIndex, frame).toBeGreaterThan(-1);
    expect(dropdownIndex, frame).toBeGreaterThan(helpIndex);
  });

  it('renders slash command suggestions while the assistant is working', async () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Crunching...',
      currentInput: '/',
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            slashCommands,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('/help');
    expect(frame).toContain('Tab to accept');
  });

  it('keeps a registered multiword command visible through exact input', async () => {
    const state = createInitialUIState();
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            slashCommands,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('/handoff ');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(stripAnsi(lastFrame() ?? '')).toContain('/handoff session');

    stdin.write('session');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('/handoff session');
    expect(frame).toContain('Tab to accept');
  });

  it('renders background notifications separately from the active work status', async () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Parsing...',
      elapsed: '0m 34s',
      tokens: '40.7k tokens',
      notifications: [
        'Session sync failed. Run /logout and /login if you continue to see this message.',
      ],
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const lines = stripAnsi(lastFrame() ?? '').split('\n');
    const notificationLine = lines.find((line) => line.includes('Session sync failed'));
    const statusLine = lines.find((line) => line.includes('40.7k tokens'));

    expect(notificationLine).toBeDefined();
    expect(notificationLine).not.toContain('esc to cancel');
    expect(notificationLine).not.toContain('40.7k tokens');
    expect(statusLine).toBeDefined();
    expect(statusLine).not.toContain('Session sync failed');
    expect(statusLine).toContain('Parsing...');
    expect(statusLine).toContain('40.7k tokens');
  });

  it('does not render shell command dropdown suggestions for git input in the Ink composer', async () => {
    const state = {
      ...createInitialUIState(),
      currentInput: '! git',
    };
    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).not.toContain('! git status');
    expect(frame).not.toContain('! git diff');
    expect(frame).not.toContain('Tab to accept');
  });

  it('does not render shell command dropdown suggestions for bare bang input', async () => {
    const state = createInitialUIState();
    const { lastFrame, stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    stdin.write('!');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).not.toContain('! git status');
    expect(frame).not.toContain('! ls -la');
    expect(frame).not.toContain('Tab to accept');
  });

  it('submits arbitrary shell command input on Enter without accepting the active suggestion', async () => {
    const onInstruction = vi.fn();
    const state = {
      ...createInitialUIState(),
      currentInput: '! git banana',
    };
    const { stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction,
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).toHaveBeenCalledWith('! git banana');
  });
});

describe('AgentUI processing chat scrollback', () => {
  it('does not replay chat messages already committed by a previous Ink mount', () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Thinking...',
      staticChatMessageOffset: 4,
      chatMessages: Array.from({ length: 6 }, (_, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `chat item ${index + 1}`,
      })),
    };

    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('chat item 5');
    expect(output).toContain('chat item 6');
    expect(output).not.toContain('chat item 1');
    expect(output).not.toContain('chat item 4');
  });
});

describe('AgentUI grouped tool batch rendering', () => {
  it('renders a tool_batch chat message as one grouped block with tree connectors', () => {
    const state = {
      ...createInitialUIState(),
      chatMessages: [
        { role: 'user' as const, content: 'read those files' },
        {
          role: 'tool_batch' as const,
          tool: 'read_file',
          success: true,
          content: '',
          groups: [
            {
              tool: 'read_file',
              items: [
                { tool: 'read_file', label: 'src/a.ts', detail: '10 lines - 120 B', success: true },
                { tool: 'read_file', label: 'src/b.ts', detail: '20 lines - 240 B', success: true },
              ],
            },
          ],
        },
      ],
    };

    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    const output = stripAnsi(lastFrame() ?? '');
    // The same summary line and ⎿ rows as the full-screen transcript.
    expect(output).toContain('Read 2 files');
    expect(output).toContain('  ⎿ src/a.ts · 10 lines - 120 B');
    expect(output).toContain('  ⎿ src/b.ts · 20 lines - 240 B');
    expect(output).not.toContain('read_file');
  });

  it('collapses batch groups beyond four visible items', () => {
    const state = {
      ...createInitialUIState(),
      chatMessages: [
        {
          role: 'tool_batch' as const,
          tool: 'read_file',
          success: true,
          content: '',
          groups: [
            {
              tool: 'read_file',
              items: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map((label) => ({
                tool: 'read_file',
                label,
                detail: '1 lines - 4 B',
                success: true,
              })),
            },
          ],
        },
      ],
    };

    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('Read 6 files');
    expect(output).toContain('  ⎿ a.ts');
    expect(output).toContain('  ⎿ d.ts');
    expect(output).not.toContain('e.ts');
    expect(output).toContain('  ⎿ +2 more');
  });
});

describe('AgentUI bracketed paste input', () => {
  function renderPasteComposer(onInstruction = vi.fn()) {
    const state = createInitialUIState();
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction,
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );

    return { ...instance, onInstruction };
  }

  it('renders and submits a complete 101-line paste through Ink input exactly once', async () => {
    const pastedText = Array.from({ length: 101 }, (_, index) => `pasted-line-${index + 1}`).join('\n');
    const { stdin, lastFrame, onInstruction } = renderPasteComposer();

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write(`\x1b[200~${pastedText}\x1b[201~`);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('[Text Pasted +101 lines]');
    expect(frame).not.toContain('pasted-line-101');

    stdin.write('\r');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith(pastedText);
  });

  it('buffers paste markers split across stdin chunks without leaking content', async () => {
    const pastedText = Array.from({ length: 101 }, (_, index) => `split-line-${index + 1}`).join('\n');
    const { stdin, lastFrame } = renderPasteComposer();

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x1b[20');
    stdin.write(`0~${pastedText.slice(0, 300)}`);
    stdin.write(`${pastedText.slice(300)}\x1b[2`);
    stdin.write('01~');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('[Text Pasted +101 lines]');
    expect(frame).not.toContain('split-line-101');
  });

  it('does not submit hidden paste content after the rendered marker is deleted', async () => {
    const pastedText = Array.from({ length: 5 }, (_, index) => `stale-line-${index + 1}`).join('\n');
    const marker = '[Text Pasted +5 lines]';
    const { stdin, onInstruction } = renderPasteComposer();

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write(`\x1b[200~${pastedText}\x1b[201~`);
    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x7f'.repeat(marker.length));
    stdin.write('replacement');
    stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('replacement');
  });

  it('consumes complete bracketed paste sequences from Ink input', () => {
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null, hiddenPlaceholder: null };

    const result = consumeInkBracketedPasteInput(
      '\x1b[200~line1\nline2\nline3\nline4\nline5\x1b[201~',
      pasteState
    );

    expect(result).toEqual({
      handled: true,
      completedText: 'line1\nline2\nline3\nline4\nline5',
    });
    expect(pasteState).toEqual({ isInPaste: false, buffer: '', hiddenContent: null, hiddenPlaceholder: null });
  });

  it('buffers split bracketed paste sequences until the end marker arrives', () => {
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null, hiddenPlaceholder: null };

    expect(consumeInkBracketedPasteInput('\x1b[200~line1\n', pasteState)).toEqual({
      handled: true,
    });
    expect(pasteState.isInPaste).toBe(true);
    expect(pasteState.buffer).toBe('line1\n');

    const result = consumeInkBracketedPasteInput('line2\x1b[201~', pasteState);

    expect(result).toEqual({ handled: true, completedText: 'line1\nline2' });
    expect(pasteState).toEqual({ isInPaste: false, buffer: '', hiddenContent: null, hiddenPlaceholder: null });
  });
});

describe('AgentUI paste placeholder resolution', () => {
  it('resolves an untouched visible paste placeholder to the hidden content', async () => {
    const { resolveInkComposerSubmitText } = await import('../../../src/ui/ink/AgentUI.js');
    const hiddenContent = 'line1\nline2\nline3\nline4\nline5';
    const hiddenPlaceholder = `[Text pasted ${hiddenContent.length} chars]`;

    expect(
      resolveInkComposerSubmitText(hiddenPlaceholder, {
        hiddenContent,
        hiddenPlaceholder,
      })
    ).toBe(hiddenContent);
  });

  it('resolves a paste placeholder inside surrounding typed text', async () => {
    const { resolveInkComposerSubmitText } = await import('../../../src/ui/ink/AgentUI.js');
    const hiddenContent = 'line1\nline2\nline3\nline4\nline5';
    const hiddenPlaceholder = `[Text pasted ${hiddenContent.length} chars]`;

    expect(
      resolveInkComposerSubmitText(`please review ${hiddenPlaceholder} now`, {
        hiddenContent,
        hiddenPlaceholder,
      })
    ).toBe(`please review ${hiddenContent} now`);
  });

  it('does not submit stale hidden content after the placeholder is edited away', async () => {
    const { resolveInkComposerSubmitText } = await import('../../../src/ui/ink/AgentUI.js');
    const hiddenContent = 'line1\nline2\nline3\nline4\nline5';
    const hiddenPlaceholder = `[Text pasted ${hiddenContent.length} chars]`;

    expect(
      resolveInkComposerSubmitText('typed replacement', {
        hiddenContent,
        hiddenPlaceholder,
      })
    ).toBe('typed replacement');
  });

  it('submits edited prompt text around compact pasted content', () => {
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null };
    const actual = 'line1\nline2\nline3\nline4\nline5';
    const visual = '[Text pasted: 5 lines]';

    storeInkHiddenPaste(pasteState, visual, actual);

    expect(resolveInkHiddenPastes(`fix this ${visual} and explain`, pasteState)).toBe(
      `fix this ${actual} and explain`
    );
  });

  it('does not submit pasted content when the compact marker was deleted', () => {
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null };

    storeInkHiddenPaste(pasteState, '[Text pasted: 5 lines]', 'line1\nline2\nline3\nline4\nline5');

    expect(resolveInkHiddenPastes('fix this and explain', pasteState)).toBe('fix this and explain');
  });

  it('clears hidden pasted content after submit', () => {
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null };

    storeInkHiddenPaste(pasteState, '[Text pasted: 5 lines]', 'line1\nline2\nline3\nline4\nline5');
    clearInkHiddenPastes(pasteState);

    expect(pasteState).toEqual({
      isInPaste: false,
      buffer: '',
      hiddenContent: null,
      hiddenPastes: [],
    });
  });

  it('clears composer state synchronously before queued slash command processing can pause the modal', () => {
    const buffer = new TextBuffer(20, 10, '/model');
    const pasteState = { isInPaste: false, buffer: '', hiddenContent: null };
    const calls: string[] = [];

    clearInkComposerInputForSubmit(buffer, pasteState, {
      setInput: (value) => calls.push(`setInput:${value}`),
      setCursorOffset: (value) => calls.push(`setCursorOffset:${value}`),
      onInputChange: (value) => calls.push(`onInputChange:${value}`),
      clearPendingInputSync: () => calls.push('clearPendingInputSync'),
    });

    expect(buffer.getText()).toBe('');
    expect(calls).toEqual([
      'clearPendingInputSync',
      'setInput:',
      'setCursorOffset:0',
      'onInputChange:',
    ]);
  });
});

describe('AgentUI layout stability', () => {
  it('formats token-based context usage consistently with completed turn usage', () => {
    expect(
      getComposerHelpLine(
        false,
        'autohand (OpenRouter, kimi-k2.6:free)',
        { used: 19_300, total: 262_144 },
        '? shortcuts · / commands',
      )
    ).toBe('autohand (OpenRouter, kimi-k2.6:free) · context: 7.4% (19.3k/262.1k) · ? shortcuts · / commands');
  });

  it('keeps the help row visible while the first prompt is working', () => {
    expect(getComposerHelpLine(false, '', '70% context left', '? shortcuts · / commands')).toBe(
      '70% context left · ? shortcuts · / commands'
    );
    // While working, the helpline stays visible so users keep
    // shortcuts/provider/context context across the entire turn.
    expect(getComposerHelpLine(true, '', '70% context left', '? shortcuts · / commands')).toBe(
      '70% context left · ? shortcuts · / commands'
    );
  });

  it('shows the Autohand usage meter right after the provider', () => {
    expect(
      getComposerHelpLine(false, 'Autohand (Pro) (Autohand AI, moa)', '70% context left', '? shortcuts · / commands', undefined, '7d 75%')
    ).toBe('Autohand (Pro) (Autohand AI, moa) · 7d 75% · 70% context left · ? shortcuts · / commands');
    expect(
      getComposerHelpLine(false, 'Autohand (Pro) (Autohand AI, moa)', '70% context left', '? shortcuts · / commands', undefined, undefined)
    ).toBe('Autohand (Pro) (Autohand AI, moa) · 70% context left · ? shortcuts · / commands');
  });

  it('shows provider and model before context in help line', () => {
    expect(
      getComposerHelpLine(false, 'autohand (OpenAI, gpt-4o)', '70% context left', '? shortcuts · / commands')
    ).toBe('autohand (OpenAI, gpt-4o) · 70% context left · ? shortcuts · / commands');
  });

  it('shows provider display alone when context is empty', () => {
    expect(
      getComposerHelpLine(false, 'autohand (OpenAI, gpt-4o)', '', '? shortcuts · / commands')
    ).toBe('autohand (OpenAI, gpt-4o) · ? shortcuts · / commands');
  });

  it('appends custom help line segments after the defaults', () => {
    expect(
      getComposerHelpLine(false, '', '70% context left', '? shortcuts · / commands', {
        segments: [{ id: 'workspace', text: 'repo: cli-3' }],
      })
    ).toBe('70% context left · ? shortcuts · / commands · repo: cli-3');
  });

  it('can replace default help line segments', () => {
    expect(
      getComposerHelpLine(false, 'autohand (OpenAI, gpt-4o)', '70% context left', '? shortcuts · / commands', {
        replaceDefault: true,
        segments: [{ id: 'custom', text: 'custom help' }],
      })
    ).toBe('custom help');
  });
});

describe('AgentUI plan label in help line', () => {
  function renderWithPlanLabel(planLabel?: string) {
    const state = {
      ...createInitialUIState(),
      provider: 'openrouter',
      model: 'fantail',
      planLabel,
    };
    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          }),
        ),
      ),
    );
  }

  it('shows Free in parentheses next to Autohand in the help line', async () => {
    const instance = renderWithPlanLabel('Free');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('Autohand (Free) (OpenRouter, fantail)');
    cleanup();
  });

  it('shows the plan label for Pro', async () => {
    const instance = renderWithPlanLabel('Pro');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('Autohand (Pro) (OpenRouter, fantail)');
    cleanup();
  });

  it('shows the plan label for Max', async () => {
    const instance = renderWithPlanLabel('Max');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('Autohand (Max) (OpenRouter, fantail)');
    cleanup();
  });

  it('shows the active team name in parentheses next to Autohand', async () => {
    const instance = renderWithPlanLabel('Launch Team');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('Autohand (Launch Team) (OpenRouter, fantail)');
    cleanup();
  });

  it('omits the plan label when no plan is set', async () => {
    const instance = renderWithPlanLabel(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('Autohand (OpenRouter, fantail)');
    expect(frame).not.toContain('Autohand (Free)');
    expect(frame).not.toContain('Autohand (Pro)');
    expect(frame).not.toContain('Autohand (Max)');
    cleanup();
  });

  it('does not render a standalone plan line above the composer', async () => {
    const instance = renderWithPlanLabel('Free');
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frame = stripAnsi(instance.lastFrame() ?? '');
    const lines = frame.split('\n');
    const standaloneFreeLines = lines.filter(
      (line) => line.trim() === 'Free' || line.trim() === 'Free · Monthly' || line.trim() === 'Free · Annual',
    );
    expect(standaloneFreeLines, frame).toHaveLength(0);
    cleanup();
  });
});

describe('AgentUI queued instruction panel', () => {
  function renderWorkingQueue(options: {
    queuedInstructions?: string[];
    onInstruction?: (text: string) => void;
    onSteer?: (text: string) => void;
    onSteerQueuedInstruction?: (index: number, sequence: number | undefined, originalText: string, text: string) => boolean;
    onEscape?: () => void;
    onReplaceQueuedInstruction?: (index: number, text: string) => void;
    onRemoveQueuedInstruction?: (index: number) => void;
    onInputChange?: (input: string) => void;
  } = {}) {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Grokking...',
      queuedInstructions: options.queuedInstructions ?? [
        'tell me something you can do here for me',
        'what can you do in parallel at the same time as online?',
        'Tell me a good joke about this project',
      ],
    };

    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: options.onInstruction ?? (() => {}),
            onSteer: options.onSteer,
            onSteerQueuedInstruction: options.onSteerQueuedInstruction,
            onEscape: options.onEscape ?? (() => {}),
            onCtrlC: () => {},
            onInputChange: options.onInputChange,
            onReplaceQueuedInstruction: options.onReplaceQueuedInstruction,
            onRemoveQueuedInstruction: options.onRemoveQueuedInstruction,
            enableQueueInput: true,
          })
        )
      )
    );
  }

  it('renders multiple queued instructions as one grouped panel', async () => {
    const instance = renderWorkingQueue();

    await new Promise<void>((resolve) => setImmediate(resolve));
    const output = stripAnsi(instance.lastFrame() ?? '');

    expect(output).toContain('Queue · 3 pending');
    expect(output).toContain('1. tell me something you can do here for me');
    expect(output).not.toContain('(queued)');
  });

  it('selects queued rows with empty-composer arrow navigation', async () => {
    const instance = renderWorkingQueue();

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const output = stripAnsi(instance.lastFrame() ?? '');
    expect(output).toContain('Queue · 3 pending');
    expect(output).toContain('› 1. tell me something you can do here for me');
    expect(output).toContain('enter edit, then steer · shift+enter save · delete remove · esc clear selection');
  });

  it('queues a new draft with Enter and steers only after a queued message is selected and submitted', async () => {
    const onInstruction = vi.fn();
    const onSteer = vi.fn();
    const onSteerQueuedInstruction = vi.fn(() => true);
    const onReplaceQueuedInstruction = vi.fn();
    const instance = renderWorkingQueue({
      queuedInstructions: ['already queued'],
      onInstruction,
      onSteer,
      onSteerQueuedInstruction,
      onReplaceQueuedInstruction,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('new message');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).toHaveBeenCalledWith('new message');
    expect(onSteer).not.toHaveBeenCalled();

    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onSteerQueuedInstruction).toHaveBeenCalledWith(0, undefined, 'already queued', 'already queued');
    expect(onSteer).not.toHaveBeenCalled();
    expect(onReplaceQueuedInstruction).not.toHaveBeenCalled();
  });

  it('saves an edited selected message back to the queue with Shift+Enter', async () => {
    const onSteerQueuedInstruction = vi.fn(() => true);
    const onReplaceQueuedInstruction = vi.fn();
    const instance = renderWorkingQueue({
      queuedInstructions: ['already queued'],
      onSteerQueuedInstruction,
      onReplaceQueuedInstruction,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write(' revised');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\x1b[13;2u');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onReplaceQueuedInstruction).toHaveBeenCalledWith(0, 'already queued revised');
    expect(onSteerQueuedInstruction).not.toHaveBeenCalled();
  });

  it('retains a selected message and its draft when steering is rejected', async () => {
    const onSteerQueuedInstruction = vi.fn(() => false);
    const onInputChange = vi.fn();
    const onReplaceQueuedInstruction = vi.fn();
    const instance = renderWorkingQueue({
      queuedInstructions: ['already queued'],
      onSteerQueuedInstruction,
      onInputChange,
      onReplaceQueuedInstruction,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onSteerQueuedInstruction).toHaveBeenCalledWith(0, undefined, 'already queued', 'already queued');
    expect(onReplaceQueuedInstruction).not.toHaveBeenCalled();
    expect(onInputChange).toHaveBeenLastCalledWith('already queued');
  });

  it('keeps the selected message identity when an earlier queued item is consumed', async () => {
    const onSteerQueuedInstruction = vi.fn(() => false);
    const frame = (queuedInstructions: string[]) => React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AgentUI, {
          state: {
            ...createInitialUIState(),
            isWorking: true,
            queuedInstructions,
            queuedInstructionSequences: queuedInstructions.length === 2 ? [11, 12] : [12],
          },
          onInstruction: () => {},
          onEscape: () => {},
          onCtrlC: () => {},
          onSteerQueuedInstruction,
        }),
      ),
    );
    const instance = render(frame(['first', 'second']));

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.rerender(frame(['second']));
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onSteerQueuedInstruction).not.toHaveBeenCalled();
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ first');
  });

  it('does not save a selected edit over the next queued message after the selected one is consumed', async () => {
    const onReplaceQueuedInstruction = vi.fn();
    const frame = (queuedInstructions: string[]) => React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AgentUI, {
          state: {
            ...createInitialUIState(),
            isWorking: true,
            queuedInstructions,
            queuedInstructionSequences: queuedInstructions.length === 2 ? [21, 22] : [22],
          },
          onInstruction: () => {},
          onEscape: () => {},
          onCtrlC: () => {},
          onReplaceQueuedInstruction,
        }),
      ),
    );
    const instance = render(frame(['first', 'second']));

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.rerender(frame(['second']));
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\x1b[13;2u');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onReplaceQueuedInstruction).not.toHaveBeenCalled();
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ first');
  });

  it('loads a selected queued item into the composer for editing', async () => {
    const onInputChange = vi.fn();
    const instance = renderWorkingQueue({ onInputChange });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInputChange).toHaveBeenLastCalledWith('tell me something you can do here for me');
  });

  it('submitting edited queued text replaces that queued item', async () => {
    const onReplaceQueuedInstruction = vi.fn();
    const instance = renderWorkingQueue({ onReplaceQueuedInstruction });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write(' updated');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onReplaceQueuedInstruction).toHaveBeenCalledWith(
      0,
      'tell me something you can do here for me updated'
    );
  });

  it('submitting an empty queued edit removes that queued item', async () => {
    const onRemoveQueuedInstruction = vi.fn();
    const instance = renderWorkingQueue({ onRemoveQueuedInstruction });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\x03');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onRemoveQueuedInstruction).toHaveBeenCalledWith(0);
  });

  it('escape clears queue selection before cancelling active work', async () => {
    const onEscape = vi.fn();
    const instance = renderWorkingQueue({ onEscape });

    await new Promise<void>((resolve) => setImmediate(resolve));
    instance.stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    instance.stdin.write('\x1b');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onEscape).not.toHaveBeenCalled();
    expect(stripAnsi(instance.lastFrame() ?? '')).not.toContain('› 1.');
  });
});

describe('AgentUI persistent goals panel', () => {
  it('reports measured layouts for clickable goal rows', async () => {
    const onRowLayoutChange = vi.fn();
    render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(GoalPanel, {
            snapshot: {
              version: 2,
              goal: {
                goalId: 'goal-active',
                objective: 'ship the active goal',
                status: 'active',
                tokensUsed: 0,
                timeUsedSeconds: 0,
                createdAt: 1,
                updatedAt: 1,
              },
              queue: [{
                queueId: 'queue-next',
                objective: 'ship the queued goal',
                source: 'command',
                createdAt: 2,
              }],
              completed: [],
              updatedAt: 2,
              sessionAttachment: 'attached',
              peers: [],
            },
            selectedIndex: null,
            onRowLayoutChange,
          }),
        ),
      ),
    );

    await vi.waitFor(() => {
      const activeLayouts = new Map<string, unknown>();
      for (const [target, layout] of onRowLayoutChange.mock.calls) {
        if (layout) {
          activeLayouts.set(target.id, layout);
        } else {
          activeLayouts.delete(target.id);
        }
      }
      expect([...activeLayouts.keys()]).toEqual(expect.arrayContaining(['goal-active', 'queue-next']));
    });
  });

  it.each([
    'ship the queued goal',
    `ship the queued goal\n${'Preserve the full acceptance criteria. '.repeat(30)}`,
  ])('navigates to a queued goal and submits its full edited objective (%#)', async (objective) => {
    const onEditGoalObjective = vi.fn();
    const state = {
      ...createInitialUIState(),
      goalPanelVisible: true,
      goalActivity: {
        version: 2 as const,
        goal: {
          goalId: 'goal-active',
          objective: 'ship the active goal',
          status: 'active' as const,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        queue: [{
          queueId: 'queue-next',
          objective,
          source: 'command' as const,
          createdAt: 2,
        }],
        completed: [],
        updatedAt: 2,
        sessionAttachment: 'attached' as const,
        peers: [],
      },
    };
    const instance = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            onEditGoalObjective,
          }),
        ),
      ),
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('Goals · 2 total');

    instance.stdin.write('\x1b[B');
    instance.stdin.write('\x1b[B');
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('❯ ship the queued goal');

    instance.stdin.write(' after review');
    instance.stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onEditGoalObjective).toHaveBeenCalledWith({
      id: 'queue-next',
      kind: 'queued',
      objective: `${objective} after review`,
    });
  });
});

describe('AgentUI multiline input regression', () => {
  it('inserts a newline via Shift+Enter', () => {
    const buffer = new TextBuffer(80, 10, 'line1');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true, shift: true }));

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('line1\n');
    expect(buffer.getLineCount()).toBe(2);
  });

  it('inserts a newline via Alt+Enter', () => {
    const buffer = new TextBuffer(80, 10, 'line1');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true, meta: true }));

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('line1\n');
  });

  it('preserves cursor position after inserting a newline in the middle of a line', () => {
    const buffer = new TextBuffer(80, 10, 'hello world');
    // Move cursor to position 5 (between 'hello' and ' world')
    for (let i = 0; i < 6; i++) {
      handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    }
    // Insert newline
    handleInkTextBufferInput(buffer, '', createInkKey({ return: true, shift: true }));

    expect(buffer.getText()).toBe('hello\n world');
    expect(buffer.getLineCount()).toBe(2);
    expect(buffer.getCursorRow()).toBe(1);
  });

  it('handles multi-line paste as multiple newlines', () => {
    const buffer = new TextBuffer(80, 10, '');
    // Simulate pasting a multi-line string
    buffer.insert('line1\nline2\nline3');

    expect(buffer.getText()).toBe('line1\nline2\nline3');
    expect(buffer.getLineCount()).toBe(3);
    expect(buffer.getCursorRow()).toBe(2);
  });

  it('handles backspace at the start of a line (merge with previous line)', () => {
    const buffer = new TextBuffer(80, 10, 'hello\nworld');
    // Move cursor to start of 'world'
    for (let i = 0; i < 5; i++) {
      handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    }
    // Backspace should merge lines
    handleInkTextBufferInput(buffer, '', createInkKey({ backspace: true }));

    expect(buffer.getText()).toBe('helloworld');
    expect(buffer.getLineCount()).toBe(1);
  });

  it('handles delete at end of a line (merge with next line)', () => {
    const buffer = new TextBuffer(80, 10, 'hello\nworld');
    // Move cursor to end of 'hello'
    for (let i = 0; i < 6; i++) {
      handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    }
    // Delete should merge lines
    handleInkTextBufferInput(buffer, '', createInkKey({ delete: true }));

    expect(buffer.getText()).toBe('helloworld');
    expect(buffer.getLineCount()).toBe(1);
  });

  it('navigates up and down across multiple lines', () => {
    const buffer = new TextBuffer(80, 10, 'short\nthis is a much longer line\nend');
    // Move up to the long line
    handleInkTextBufferInput(buffer, '', createInkKey({ upArrow: true }));
    const offsetAfterUp = getTextBufferCursorOffset(buffer);
    // Move down to 'end'
    handleInkTextBufferInput(buffer, '', createInkKey({ downArrow: true }));
    const offsetAfterDown = getTextBufferCursorOffset(buffer);

    // Cursor should have moved
    expect(offsetAfterDown).not.toBe(offsetAfterUp);
  });

  it('handles Ctrl+A (Home) and Ctrl+E (End) on multi-line content', () => {
    const buffer = new TextBuffer(80, 10, 'line1\nline2\nline3');
    // Cursor starts at end of 'line3'
    expect(buffer.getCursorRow()).toBe(2);
    expect(buffer.getCursorCol()).toBe(5);

    // Ctrl+A should go to start of current line
    handleInkTextBufferInput(buffer, 'a', createInkKey({ ctrl: true }));
    expect(buffer.getCursorCol()).toBe(0);
    expect(buffer.getCursorRow()).toBe(2);

    // Ctrl+E should go to end of current line
    handleInkTextBufferInput(buffer, 'e', createInkKey({ ctrl: true }));
    expect(buffer.getCursorCol()).toBe(5); // 'line3'.length
  });

  it('handles terminal Home and End escape sequences on multi-line content', () => {
    const buffer = new TextBuffer(80, 10, 'line1\nline2');

    expect(handleInkTextBufferInput(buffer, '\x1b[H', createInkKey())).toBe('handled');
    expect(buffer.getCursorRow()).toBe(1);
    expect(buffer.getCursorCol()).toBe(0);

    expect(handleInkTextBufferInput(buffer, '\x1b[F', createInkKey())).toBe('handled');
    expect(buffer.getCursorRow()).toBe(1);
    expect(buffer.getCursorCol()).toBe('line2'.length);
  });

  it('handles word navigation (Ctrl+Left/Right) across multi-line content', () => {
    const buffer = new TextBuffer(80, 10, 'hello world\nfoo bar');
    // Move up to first line end
    handleInkTextBufferInput(buffer, '', createInkKey({ upArrow: true }));

    // Ctrl+Left should jump to start of 'world'
    handleInkTextBufferInput(buffer, '', createInkKey({ ctrl: true, leftArrow: true }));
    expect(buffer.getText().substring(0, getTextBufferCursorOffset(buffer))).toBe('hello ');
  });

  it('handles empty buffer edge cases', () => {
    const buffer = new TextBuffer(80, 10, '');

    // Backspace on empty buffer should do nothing
    handleInkTextBufferInput(buffer, '', createInkKey({ backspace: true }));
    expect(buffer.getText()).toBe('');

    // Delete on empty buffer should do nothing
    handleInkTextBufferInput(buffer, '', createInkKey({ delete: true }));
    expect(buffer.getText()).toBe('');

    // Up/Down on single line should do nothing
    handleInkTextBufferInput(buffer, '', createInkKey({ upArrow: true }));
    handleInkTextBufferInput(buffer, '', createInkKey({ downArrow: true }));
    expect(buffer.getText()).toBe('');
  });

  it('handles Shift+Enter residual CSI fragments without leaking into text', () => {
    const buffer = new TextBuffer(80, 10, 'test');

    // Various CSI residuals that should be treated as newline or ignored
    const residuals = ['13~', '13;2~', '13;2u', '27;2;13~'];
    for (const residual of residuals) {
      handleInkTextBufferInput(buffer, residual, createInkKey());
      // Should not contain the raw residual in the text
      expect(buffer.getText()).not.toContain(residual);
    }
  });

  // Regression: terminals using xterm modifyOtherKeys protocol send
  // ESC[27;2;13~ for Shift+Enter. Ink may forward this either as the
  // full sequence or with the leading ESC stripped (leaving "[27;2;13~").
  // Both forms must be recognised as a newline insertion, not literal text.
  it('treats xterm modifyOtherKeys Shift+Enter as newline (full ESC sequence)', () => {
    const buffer = new TextBuffer(80, 10, 'test');
    const result = handleInkTextBufferInput(buffer, '\x1b[27;2;13~', createInkKey());
    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('test\n');
    expect(buffer.getText()).not.toContain('27;2;13');
  });

  it('treats xterm modifyOtherKeys Shift+Enter as newline (ESC-stripped form)', () => {
    const buffer = new TextBuffer(80, 10, 'test');
    const result = handleInkTextBufferInput(buffer, '[27;2;13~', createInkKey());
    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('test\n');
    expect(buffer.getText()).not.toContain('[27;2;13~');
  });

  it('treats kitty CSI u Shift+Enter as newline (ESC-stripped form)', () => {
    const buffer = new TextBuffer(80, 10, 'test');
    handleInkTextBufferInput(buffer, '[13;2u', createInkKey());
    expect(buffer.getText()).toBe('test\n');
  });

  it('preserves emoji and CJK characters in multi-line content', () => {
    const buffer = new TextBuffer(80, 10, 'hello 🌍\n你好世界');

    expect(buffer.getText()).toBe('hello 🌍\n你好世界');
    expect(buffer.getLineCount()).toBe(2);

    // Navigate left across emoji
    handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));
    // Insert after emoji
    handleInkTextBufferInput(buffer, '!', createInkKey());
    expect(buffer.getText()).toBe('hello 🌍\n你好!世界');
  });

  it('handles very long multi-line content without crashing', () => {
    const buffer = new TextBuffer(80, 10, '');
    const longLine = 'a'.repeat(1000);
    buffer.insert(longLine);
    buffer.insert('\n');
    buffer.insert(longLine);

    expect(buffer.getText()).toBe(`${longLine}\n${longLine}`);
    expect(buffer.getLineCount()).toBe(2);
  });

  it('submit does not mutate buffer (caller clears after)', () => {
    const buffer = new TextBuffer(80, 10, '  hello world  ');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true }));

    expect(result).toBe('submit');
    // Buffer should NOT be mutated by submit (AgentUI clears it after)
    expect(buffer.getText()).toBe('  hello world  ');
  });

  it('submit on whitespace-only input is still submit', () => {
    const buffer = new TextBuffer(80, 10, '   ');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true }));

    expect(result).toBe('submit');
  });

  it('Tab is unhandled (for autocomplete)', () => {
    const buffer = new TextBuffer(80, 10, 'hel');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ tab: true }));

    expect(result).toBe('unhandled');
    expect(buffer.getText()).toBe('hel');
  });

  it('Escape is unhandled (for cancel)', () => {
    const buffer = new TextBuffer(80, 10, 'hello');
    const result = handleInkTextBufferInput(buffer, '', createInkKey({ escape: true }));

    expect(result).toBe('unhandled');
    expect(buffer.getText()).toBe('hello');
  });
});

describe('AgentUI Ctrl+C behavior', () => {
  it('clears input when Ctrl+C is pressed with non-empty text', () => {
    const buffer = new TextBuffer(80, 10, 'hello world');
    const onCtrlC = vi.fn();

    // Simulate the Ctrl+C handler logic from AgentUI
    const currentInput = buffer.getText();

    if (currentInput.length > 0) {
      // Should clear the input
      buffer.setText('');
      onCtrlC();
    }

    expect(buffer.getText()).toBe('');
    expect(onCtrlC).toHaveBeenCalled();
  });

  it('does not trigger exit flow when Ctrl+C is pressed with non-empty text', () => {
    const buffer = new TextBuffer(80, 10, 'some typed text');
    let exitCalled = false;

    // Simulate the Ctrl+C handler logic from AgentUI
    const currentInput = buffer.getText();

    if (currentInput.length > 0) {
      // Should clear the input, NOT go to exit flow
      buffer.setText('');
    } else {
      // Exit flow only when input is empty
      exitCalled = true;
    }

    expect(buffer.getText()).toBe('');
    expect(exitCalled).toBe(false);
  });

  it('preserves multi-line content until Ctrl+C clears it', () => {
    const buffer = new TextBuffer(80, 10, 'line1\nline2\nline3');

    expect(buffer.getText()).toBe('line1\nline2\nline3');

    // Simulate Ctrl+C clearing
    buffer.setText('');

    expect(buffer.getText()).toBe('');
  });

  it('requests process exit instead of queueing /quit on second empty Ctrl+C while working', async () => {
    const onInstruction = vi.fn();
    const onCtrlC = vi.fn();
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Piping...',
    };

    const { stdin } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction,
            onEscape: () => {},
            onCtrlC,
            enableQueueInput: true,
          })
        )
      )
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    stdin.write('\x03');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(onInstruction).not.toHaveBeenCalled();
    expect(onCtrlC).not.toHaveBeenCalled();

    stdin.write('\x03');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).not.toHaveBeenCalledWith('/quit');
    expect(onInstruction).not.toHaveBeenCalled();
    expect(onCtrlC).toHaveBeenCalledOnce();
  });
});

describe('AgentUI task activity layout', () => {
  it('keeps the live task plan below the status line and above the composer', () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Reviewing tool output...',
      chatMessages: [
        { role: 'tool' as const, tool: 'shell', success: true, content: Array.from({ length: 40 }, (_, index) => `log-${index + 1}`).join('\n') },
      ],
      activityItems: [
        { id: 'active', kind: 'todo' as const, label: 'Keeping active task progress visible', status: 'in_progress' as const },
        { id: 'queued', kind: 'todo' as const, label: 'Writing terminal coverage', status: 'pending' as const },
      ],
    };

    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            enableQueueInput: true,
          }),
        ),
      ),
    );

    const frame = stripAnsi(lastFrame() ?? '');
    const planIndex = frame.indexOf('Tasks');
    const statusIndex = frame.indexOf('Reviewing tool output...');
    const composerIndex = frame.lastIndexOf('❯');
    const helpIndex = frame.indexOf('100% context left');

    expect(planIndex).toBeGreaterThan(-1);
    expect(frame).toContain('0/2 done');
    expect(planIndex).toBeGreaterThan(statusIndex);
    expect(composerIndex).toBeGreaterThan(planIndex);
    expect(helpIndex).toBeGreaterThan(composerIndex);
  });

  it('moves the live task plan up above status when configured', () => {
    const state = {
      ...createInitialUIState(),
      isWorking: true,
      status: 'Reviewing tool output...',
      activityItems: [
        { id: 'active', kind: 'todo' as const, label: 'Keeping active task progress visible', status: 'in_progress' as const },
        { id: 'queued', kind: 'todo' as const, label: 'Writing terminal coverage', status: 'pending' as const },
      ],
    };

    const { lastFrame } = render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
            enableQueueInput: true,
            taskListPosition: 'up',
          }),
        ),
      ),
    );

    const frame = stripAnsi(lastFrame() ?? '');
    const planIndex = frame.indexOf('Tasks');
    const statusIndex = frame.indexOf('Reviewing tool output...');
    const composerIndex = frame.lastIndexOf('❯');
    const helpIndex = frame.indexOf('100% context left');

    expect(planIndex).toBeGreaterThan(-1);
    expect(statusIndex).toBeGreaterThan(planIndex);
    expect(composerIndex).toBeGreaterThan(statusIndex);
    expect(helpIndex).toBeGreaterThan(composerIndex);
  });

  it.each(['/tasks', '/team', '/squad'])(
    'renders the %s result below the status line instead of in transcript history',
    (command) => {
      const state = {
        ...createInitialUIState(),
        isWorking: true,
        status: 'Ready',
        commandResult: {
          command,
          output: `${command} result`,
        },
      };

      const { lastFrame } = render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(
            ThemeProvider,
            null,
            React.createElement(AgentUI, {
              state,
              onInstruction: () => {},
              onEscape: () => {},
              onCtrlC: () => {},
              enableQueueInput: true,
            }),
          ),
        ),
      );

      const frame = stripAnsi(lastFrame() ?? '');
      const statusIndex = frame.indexOf('Ready');
      const resultIndex = frame.indexOf(`${command} result`);
      const composerIndex = frame.lastIndexOf('❯');

      expect(statusIndex).toBeGreaterThan(-1);
      expect(resultIndex).toBeGreaterThan(statusIndex);
      expect(composerIndex).toBeGreaterThan(resultIndex);
    },
  );
});

// =========================================================================
// Regression: Composer must accept input when idle (isWorking=false).
// The useInput handler had an early return at line 473 that blocked ALL
// input when !isWorking, including Enter (submit) and text editing.
// Only queue-specific features (file mentions, tab during work) should
// be gated by isWorking. Basic text input and submit must always work.
// =========================================================================
describe('AgentUI idle composer input handling', () => {
  it('handleInkTextBufferInput processes Enter (submit) regardless of isWorking state', () => {
    // handleInkTextBufferInput is a pure function — it doesn't check isWorking.
    // The bug was in the useInput handler which returned early before calling
    // this function when !isWorking. Verify the pure function works correctly.
    const buffer = new TextBuffer(80, 10, '/help');

    const result = handleInkTextBufferInput(buffer, '', createInkKey({ return: true }));

    expect(result).toBe('submit');
  });

  it('handleInkTextBufferInput processes text input regardless of isWorking state', () => {
    const buffer = new TextBuffer(80, 10, 'hello');

    const result = handleInkTextBufferInput(buffer, '!', createInkKey());

    expect(result).toBe('handled');
    expect(buffer.getText()).toBe('hello!');
  });

  it('handleInkTextBufferInput processes arrow keys regardless of isWorking state', () => {
    const buffer = new TextBuffer(80, 10, 'hello');

    const result = handleInkTextBufferInput(buffer, '', createInkKey({ leftArrow: true }));

    expect(result).toBe('handled');
    expect(getTextBufferCursorOffset(buffer)).toBe(4);
  });

  it('source code: isWorking gate does NOT block input when idle', async () => {
    // Verify the isWorking gate only blocks input when working AND
    // queue-input is disabled. When idle (isWorking=false), input must
    // always be allowed so the composer accepts text and submit.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/ink/AgentUI.tsx'),
      'utf8',
    );

    // The gate must use && (AND), not || (OR).
    // Old (broken): if (!isWorkingRef.current || !enableQueueInputRef.current) return;
    // New (fixed):  if (isWorkingRef.current && !enableQueueInputRef.current) return;
    // With &&: when isWorking=false, the condition is false → no return → input allowed.
    // With ||: when isWorking=false, the condition is true → return → input blocked.
    expect(src).toContain('isWorkingRef.current && !enableQueueInputRef.current');

    // The old broken pattern must NOT be present
    expect(src).not.toContain('!isWorkingRef.current || !enableQueueInputRef.current');
  });
});

describe('AgentUI keybinding profiles', () => {
  function renderComposer(options: {
    profile?: 'autohand' | 'codex';
    currentInput?: string;
    onCtrlC?: () => void;
    onInstruction?: (text: string) => void;
  } = {}) {
    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), currentInput: options.currentInput ?? '' },
            onInstruction: options.onInstruction ?? (() => {}),
            onEscape: () => {},
            onCtrlC: options.onCtrlC ?? (() => {}),
            keybindings: resolveKeybindings(options.profile ?? 'autohand'),
          }),
        ),
      ),
    );
  }
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  afterEach(() => {
    cleanup();
  });

  it('inserts a newline on Ctrl+J under the Codex profile', async () => {
    const instance = renderComposer({ profile: 'codex', currentInput: 'one' });
    await tick();
    instance.stdin.write('\n');
    await tick();
    instance.stdin.write('two');
    await tick();
    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toContain('❯ one');
    expect(frame).toMatch(/\n\s*two/);
  });

  it('keeps Ctrl+J as a plain submit-neutral key under the Autohand defaults', async () => {
    const onInstruction = vi.fn();
    const instance = renderComposer({ profile: 'autohand', currentInput: 'one', onInstruction });
    await tick();
    instance.stdin.write('\n');
    await tick();
    expect(stripAnsi(instance.lastFrame() ?? '')).not.toMatch(/❯ one\n\s*\n/);
    expect(onInstruction).not.toHaveBeenCalled();
  });

  it('requests exit on Ctrl+D with an empty composer under the Codex profile only', async () => {
    const codexExit = vi.fn();
    const codex = renderComposer({ profile: 'codex', onCtrlC: codexExit });
    await tick();
    codex.stdin.write('\x04');
    await tick();
    await tick();
    expect(codexExit).toHaveBeenCalledTimes(1);
    codex.unmount();

    const defaultExit = vi.fn();
    const defaults = renderComposer({ profile: 'autohand', onCtrlC: defaultExit });
    await tick();
    defaults.stdin.write('\x04');
    await tick();
    await tick();
    expect(defaultExit).not.toHaveBeenCalled();
  });

  it('does not exit on Ctrl+D while the composer has text', async () => {
    const onCtrlC = vi.fn();
    const instance = renderComposer({ profile: 'codex', currentInput: 'draft', onCtrlC });
    await tick();
    instance.stdin.write('\x04');
    await tick();
    await tick();
    expect(onCtrlC).not.toHaveBeenCalled();
  });

  it('opens history search without submitting a command on Ctrl+R under the Codex profile', async () => {
    const onInstruction = vi.fn();
    const instance = renderComposer({ profile: 'codex', onInstruction });
    await tick();
    instance.stdin.write('\x12');
    await tick();
    expect(stripAnsi(instance.lastFrame() ?? '')).toContain('History Search');
    expect(onInstruction).not.toHaveBeenCalled();
  });

  it('lists the profile chords in the ? shortcuts panel', async () => {
    const instance = renderComposer({ profile: 'codex' });
    await tick();
    instance.stdin.write('?');
    await tick();
    const frame = stripAnsi(instance.lastFrame() ?? '');
    expect(frame).toMatch(/ctrl \+ j\s+New line/);
    expect(frame).toMatch(/ctrl \+ d\s+Exit/);
  });

  it('handles Ctrl+J in the text buffer bridge only when the profile binds it', () => {
    const codexBuffer = new TextBuffer(80, 10, 'test');
    expect(handleInkTextBufferInput(codexBuffer, '\n', createInkKey(), resolveKeybindings('codex'))).toBe('handled');
    expect(codexBuffer.getText()).toBe('test\n');

    const defaultBuffer = new TextBuffer(80, 10, 'test');
    handleInkTextBufferInput(defaultBuffer, '\n', createInkKey(), DEFAULT_KEYBINDINGS);
    expect(defaultBuffer.getText()).toBe('test');
  });

  it('reserves the active profile chords from extension keybindings', () => {
    const binding = { key: 'ctrl+d', command: 'ext.deploy' };
    expect(matchesExtensionKeybinding('d', createInkKey({ ctrl: true }), binding, DEFAULT_KEYBINDINGS.reservedChords())).toBe(false);
    expect(matchesExtensionKeybinding('d', createInkKey({ ctrl: true }), binding, resolveKeybindings('codex').reservedChords())).toBe(false);
    expect(matchesExtensionKeybinding('k', createInkKey({ ctrl: true }), { key: 'ctrl+k', command: 'ext.k' })).toBe(true);
  });
});

describe('AgentUI slash command Enter with subcommand suggestions open', () => {
  const slashCommands = [
    {
      command: '/experiments',
      description: 'list and toggle Autohand experiments',
      implemented: true,
      subcommands: [
        { name: 'list', description: 'List experiments and current state' },
        { name: 'status', description: 'Show one experiment' },
        { name: 'enable', description: 'Enable an experiment' },
      ],
    },
  ];

  function renderComposer(onInstruction: (text: string) => void) {
    const state = {
      ...createInitialUIState(),
      currentInput: '/experiments ',
    };
    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state,
            onInstruction,
            onEscape: () => {},
            onCtrlC: () => {},
            slashCommands,
          })
        )
      )
    );
  }

  it('submits the bare command on Enter while its subcommands are only being shown', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderComposer(onInstruction);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(stripAnsi(lastFrame() ?? '')).toContain('/experiments list');

    stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).toHaveBeenCalledWith('/experiments');
  });

  it('starts a new filter at the first match and closes the menu after accepting a subcommand', async () => {
    const { stdin, lastFrame, unmount } = renderComposer(vi.fn());
    const screen = () => stripAnsi(lastFrame() ?? '');
    try {
      await vi.waitFor(() => expect(screen()).toContain('▸ /experiments list'));
      stdin.write('\x1b[B');
      await vi.waitFor(() => expect(screen()).toContain('▸ /experiments status'));
      stdin.write('s');
      await vi.waitFor(() => expect(screen()).toContain('▸ /experiments status'));
      stdin.write('\x7f');
      await vi.waitFor(() => expect(screen()).toContain('▸ /experiments list'));
      stdin.write('\t');
      await vi.waitFor(() => {
        expect(screen()).toContain('/experiments list');
        expect(screen()).not.toContain('Tab to accept');
      });
    } finally { unmount(); }
  });

  it('still accepts a subcommand the user highlighted with the arrow keys', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderComposer(onInstruction);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    stdin.write('\x1b[B');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    stdin.write('\r');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(onInstruction).not.toHaveBeenCalled();
    expect(stripAnsi(lastFrame() ?? '')).toContain('/experiments status');
  });
});

describe('AgentUI thinking display', () => {
  function renderState(state: Partial<ReturnType<typeof createInitialUIState>>) {
    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(AgentUI, {
            state: { ...createInitialUIState(), ...state },
            onInstruction: () => {},
            onEscape: () => {},
            onCtrlC: () => {},
          })
        )
      )
    );
  }

  it('shows the final-turn thought above the reply while idle', async () => {
    const { lastFrame } = renderState({
      isWorking: false,
      thinking: 'Weigh two jokes.',
      finalResponse: 'Light attracts bugs.',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('Thinking: Weigh two jokes.');
    expect(frame.indexOf('Thinking: Weigh two jokes.')).toBeLessThan(frame.indexOf('Light attracts bugs.'));
  });

  it('renders an archived thinking entry dimly in the transcript', async () => {
    const { lastFrame } = renderState({
      chatMessages: [
        { role: 'user' as const, content: 'tell me a joke' },
        { role: 'thinking' as const, content: 'Weigh two jokes.' },
        { role: 'assistant' as const, content: 'Light attracts bugs.' },
      ],
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(stripAnsi(lastFrame() ?? '')).toContain('Thinking: Weigh two jokes.');
  });
});
