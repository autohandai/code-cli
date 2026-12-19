/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import type { Key } from 'ink';
import {
  normalizeReplInspectorAction,
  ReplInspectorPanel,
  type ReplInspectorPanelProps,
  type ReplInspectorSnapshot,
} from '../../../src/ui/ink/ReplInspectorPanel.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*[a-zA-Z]/g, '');
}

function emptyKey(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    hyper: false,
    capsLock: false,
    numLock: false,
    ...overrides,
  };
}

function createSnapshot(overrides: Partial<ReplInspectorSnapshot> = {}): ReplInspectorSnapshot {
  return {
    renderer: 'full-screen-ink',
    terminalColumns: 100,
    terminalRows: 30,
    mouseEnabled: true,
    osc8Links: false,
    keybindingProfile: 'vim',
    keybindings: Array.from({ length: 12 }, (_, idx) => ({
      left: `ctrl+${String.fromCharCode(97 + idx)}`,
      right: `Action ${idx + 1}`,
    })),
    triggers: [
      { prefix: '/', label: 'Slash commands', source: 'builtin' },
      { prefix: '@', label: 'File mentions', source: 'builtin' },
      { prefix: '$', label: 'Skills', source: 'builtin' },
      { prefix: '#', label: 'Tracker issues', source: 'acme.tracker' },
    ],
    extensions: [
      {
        id: 'acme.tracker',
        version: '2.0.1',
        scope: 'workspace',
        trusted: true,
        commands: ['/issues', '/sprint'],
        views: ['board'],
        keybindings: 3,
        hooks: 1,
        providers: ['linear'],
        selectionActions: 2,
        mentionProviders: 1,
        inputTransforms: 1,
      },
      {
        id: 'lab.untrusted',
        version: '0.0.1',
        scope: 'user',
        trusted: false,
        commands: [],
        views: [],
        keybindings: 0,
        hooks: 0,
        providers: [],
        selectionActions: 0,
        mentionProviders: 0,
        inputTransforms: 0,
      },
    ],
    diagnostics: [
      { extensionId: 'lab.untrusted', message: 'Skipped untrusted hooks.' },
    ],
    ...overrides,
  };
}

function renderPanel(props: Partial<ReplInspectorPanelProps> = {}) {
  const snapshot = props.snapshot ?? createSnapshot();
  return render(
    <ThemeProvider>
      <ReplInspectorPanel
        snapshot={snapshot}
        terminalColumns={80}
        terminalRows={20}
        {...props}
      />
    </ThemeProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('normalizeReplInspectorAction', () => {
  it('ignores SGR mouse sequences and cursor position reports', () => {
    expect(normalizeReplInspectorAction('\x1b[<0;12;5M', emptyKey())).toBeNull();
    expect(normalizeReplInspectorAction('\x1b[<64;10;3m', emptyKey())).toBeNull();
    expect(normalizeReplInspectorAction('\x1b[12;34R', emptyKey())).toBeNull();
  });

  it('parses Kitty CSI-u key events and ignores key-release events', () => {
    expect(normalizeReplInspectorAction('\x1b[27u', emptyKey())).toEqual({ type: 'close' });
    expect(normalizeReplInspectorAction('\x1b[113u', emptyKey())).toEqual({ type: 'close' });
    expect(normalizeReplInspectorAction('\x1b[9u', emptyKey())).toEqual({ type: 'next-tab' });
    expect(normalizeReplInspectorAction('\x1b[9;2u', emptyKey())).toEqual({ type: 'prev-tab' });
    expect(normalizeReplInspectorAction('\x1b[51u', emptyKey())).toEqual({ type: 'select-tab', tab: 'extensions' });
    expect(normalizeReplInspectorAction('\x1b[99;5u', emptyKey())).toEqual({ type: 'ctrl-c' });

    // Key-release (eventType === 3) must be ignored
    expect(normalizeReplInspectorAction('\x1b[27;1:3u', emptyKey())).toBeNull();
    expect(normalizeReplInspectorAction('\x1b[113;1:3u', emptyKey())).toBeNull();
    expect(normalizeReplInspectorAction('\x1b[1;1:3B', emptyKey())).toBeNull();
  });

  it('parses SS3 and CSI arrow keys', () => {
    expect(normalizeReplInspectorAction('\x1bOA', emptyKey())).toEqual({ type: 'scroll', delta: -1 });
    expect(normalizeReplInspectorAction('\x1bOB', emptyKey())).toEqual({ type: 'scroll', delta: 1 });
    expect(normalizeReplInspectorAction('\x1b[A', emptyKey())).toEqual({ type: 'scroll', delta: -1 });
    expect(normalizeReplInspectorAction('\x1b[B', emptyKey())).toEqual({ type: 'scroll', delta: 1 });
    expect(normalizeReplInspectorAction('\x1b[1;1:1B', emptyKey())).toEqual({ type: 'scroll', delta: 1 });
  });
});

describe('ReplInspectorPanel', () => {
  it('renders the Overview tab with hairline dividers and all 4 tabs', () => {
    const { lastFrame } = renderPanel({ onClose: vi.fn(), terminalColumns: 80 });
    const frame = stripAnsi(lastFrame() ?? '');

    expect(frame).toContain('REPL Inspector');
    expect(frame).toContain('Profile: vim');
    expect(frame).toContain('[1] Overview');
    expect(frame).toContain('[2] Keybindings');
    expect(frame).toContain('[3] Extensions');
    expect(frame).toContain('[4] Triggers');
    expect(frame).toContain('─'.repeat(80));
    expect(frame).toContain('full-screen-ink');
    expect(frame).toContain('100 × 30');
    expect(frame).toContain('enabled');
    expect(frame).toContain('disabled');
    expect(frame).toContain('[lab.untrusted]');
    expect(frame).toContain('Skipped untrusted hooks.');
    expect(frame).toContain('↑/↓ scroll · Tab/1-4 tabs · Esc/q close');
  });

  it('switches tabs via number keys 1-4 and Tab cycling', async () => {
    const { stdin, lastFrame } = renderPanel({ onClose: vi.fn() });

    stdin.write('2');
    await wait(40);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Action 1');

    stdin.write('3');
    await wait(40);
    const extFrame = stripAnsi(lastFrame() ?? '');
    expect(extFrame).toContain('acme.tracker');
    expect(extFrame).toContain('v2.0.1');
    expect(extFrame).toContain('trusted');
    expect(extFrame).toContain('lab.untrusted');
    expect(extFrame).toContain('untrusted');

    stdin.write('4');
    await wait(40);
    const trigFrame = stripAnsi(lastFrame() ?? '');
    expect(trigFrame).toContain('Slash commands');
    expect(trigFrame).toContain('Tracker issues');
    expect(trigFrame).toContain('[acme.tracker]');

    // Tab wraps from Triggers back to Overview
    stdin.write('\t');
    await wait(40);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Mouse Tracking');

    // Tab moves to Keybindings
    stdin.write('\t');
    await wait(40);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Action 1');
  });

  it('scrolls long lists with CSI and SS3 arrow keys', async () => {
    const { stdin, lastFrame } = renderPanel({
      initialTab: 'keybindings',
      onClose: vi.fn(),
      terminalRows: 10, // availableRows = 4
    });

    const initial = stripAnsi(lastFrame() ?? '');
    expect(initial).toContain('Action 1');
    expect(initial).not.toContain('Action 6');

    // Scroll down with CSI down arrow
    stdin.write('\x1b[B');
    await wait(30);
    // Scroll down with SS3 down arrow
    stdin.write('\x1bOB');
    await wait(30);

    const scrolled = stripAnsi(lastFrame() ?? '');
    expect(scrolled).not.toContain('Action 1');
    expect(scrolled).toContain('Action 3');
    expect(scrolled).toContain('Action 6');

    // Scroll back up with SS3 up arrow
    stdin.write('\x1bOA');
    await wait(30);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Action 2');
  });

  it('closes on Esc, q, and Kitty CSI-u Escape, and handles Ctrl+C separately', async () => {
    const onClose = vi.fn();
    const onCtrlC = vi.fn();
    const { stdin } = renderPanel({ onClose, onCtrlC });

    stdin.write('q');
    await wait(30);
    expect(onClose).toHaveBeenCalledTimes(1);

    stdin.write('\x1b[27u');
    await wait(30);
    expect(onClose).toHaveBeenCalledTimes(2);

    // SGR mouse event must not close or trigger Ctrl+C
    stdin.write('\x1b[<0;10;4M');
    await wait(30);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onCtrlC).not.toHaveBeenCalled();

    // Ctrl+C triggers onCtrlC only
    stdin.write('\x03');
    await wait(30);
    expect(onCtrlC).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders empty states cleanly across tabs', async () => {
    const emptySnapshot = createSnapshot({
      keybindings: [],
      extensions: [],
      triggers: [],
      diagnostics: [],
    });
    const { stdin, lastFrame } = renderPanel({ snapshot: emptySnapshot, onClose: vi.fn() });

    expect(stripAnsi(lastFrame() ?? '')).toContain('No diagnostics reported.');

    stdin.write('2');
    await wait(30);
    expect(stripAnsi(lastFrame() ?? '')).toContain('No keybindings registered.');

    stdin.write('3');
    await wait(30);
    expect(stripAnsi(lastFrame() ?? '')).toContain('No extensions loaded.');

    stdin.write('4');
    await wait(30);
    expect(stripAnsi(lastFrame() ?? '')).toContain('No input triggers registered.');
  });

  it('omits interactive footer when interactive is false', () => {
    const { lastFrame } = renderPanel({ interactive: false });
    const frame = stripAnsi(lastFrame() ?? '');
    expect(frame).toContain('REPL Inspector');
    expect(frame).not.toContain('Esc/q close');
  });
});
