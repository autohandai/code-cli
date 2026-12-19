/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import {
  SelectionContextMenu,
  type SelectionContextAction,
} from '../../../src/ui/ink/SelectionContextMenu.js';
import { handleSelectionContextAction } from '../../../src/core/agent/AgentUIRuntime.js';

const flush = () => new Promise(resolve => setTimeout(resolve, 25));

function renderMenu(props: Partial<React.ComponentProps<typeof SelectionContextMenu>> = {}) {
  const onAction = props.onAction ?? vi.fn();
  const onClose = props.onClose ?? vi.fn();
  const onCtrlC = props.onCtrlC ?? vi.fn();
  const instance = render(
    <ThemeProvider>
      <SelectionContextMenu
        selectedText={props.selectedText ?? 'const answer = 42;\nconsole.log(answer);'}
        extensionActions={props.extensionActions}
        interactive={props.interactive ?? true}
        terminalColumns={props.terminalColumns ?? 90}
        onAction={onAction}
        onClose={onClose}
        onCtrlC={onCtrlC}
      />
    </ThemeProvider>,
  );
  return { ...instance, onAction, onClose, onCtrlC };
}

describe('SelectionContextMenu', () => {
  it('renders snippet preview, stats, and all 6 action options', () => {
    const { lastFrame, unmount } = renderMenu();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Selection Actions');
    expect(frame).toContain('2 lines');
    expect(frame).toContain('[l] Open new Lane to discuss...');
    expect(frame).toContain('[q] Quote into composer');
    expect(frame).toContain('[s] Spawn Swarm worker');
    expect(frame).toContain('[p] Open parallel session');
    expect(frame).toContain('[m] Save to Memory');
    expect(frame).toContain('[c] Copy to clipboard');
    unmount();
  });

  it('triggers shortcut actions directly and closes on Esc', async () => {
    const actions: SelectionContextAction[] = [];
    const onClose = vi.fn();
    const { stdin, unmount } = renderMenu({
      onAction: action => actions.push(action),
      onClose,
    });

    stdin.write('q');
    await flush();
    expect(actions).toEqual([{ type: 'quote', text: 'const answer = 42;\nconsole.log(answer);' }]);

    stdin.write('m');
    await flush();
    expect(actions.at(-1)).toEqual({ type: 'save-memory', text: 'const answer = 42;\nconsole.log(answer);' });

    stdin.write('\x1b');
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('opens inline lane prompt on [l], accepts custom question, and ignores mouse sequences', async () => {
    const actions: SelectionContextAction[] = [];
    const { stdin, lastFrame, unmount } = renderMenu({
      onAction: action => actions.push(action),
    });

    stdin.write('l');
    await flush();
    expect(lastFrame()).toContain('Question about selection (Enter for general discussion):');

    // SGR mouse bytes should be ignored, not typed into the question
    stdin.write('\x1b[<0;10;5M');
    stdin.write('Why 42?');
    await flush();
    expect(lastFrame()).toContain('Why 42?');

    stdin.write('\r');
    await flush();
    expect(actions).toEqual([
      {
        type: 'open-lane',
        text: 'const answer = 42;\nconsole.log(answer);',
        question: 'Why 42?',
      },
    ]);
    unmount();
  });

  it('submits empty Enter in inline lane prompt with undefined question and supports Esc back to menu', async () => {
    const actions: SelectionContextAction[] = [];
    const onClose = vi.fn();
    const { stdin, lastFrame, unmount } = renderMenu({
      onAction: action => actions.push(action),
      onClose,
    });

    // Enter on default first item ("Open new Lane")
    stdin.write('\r');
    await flush();
    expect(lastFrame()).toContain('Open Lane on Selection');

    // Esc returns to menu instead of closing
    stdin.write('\x1b');
    await flush();
    expect(lastFrame()).toContain('Selection Actions');
    expect(onClose).not.toHaveBeenCalled();

    // Open again and press Enter immediately
    stdin.write('l');
    await flush();
    stdin.write('\r');
    await flush();
    expect(actions).toEqual([
      {
        type: 'open-lane',
        text: 'const answer = 42;\nconsole.log(answer);',
        question: undefined,
      },
    ]);
    unmount();
  });

  it('supports arrow navigation (including SS3 arrows) + Enter', async () => {
    const actions: SelectionContextAction[] = [];
    const { stdin, unmount } = renderMenu({
      onAction: action => actions.push(action),
    });

    // Move down twice: open-lane (0) -> quote (1) -> spawn-swarm (2)
    stdin.write('\x1bOB');
    await flush();
    stdin.write('\x1b[B');
    await flush();
    stdin.write('\r');
    await flush();

    expect(actions).toEqual([
      { type: 'spawn-swarm', text: 'const answer = 42;\nconsole.log(answer);' },
    ]);
    unmount();
  });

  it('renders extension-provided selection actions and dispatches extension shortcut', async () => {
    const actions: SelectionContextAction[] = [];
    const { stdin, lastFrame, unmount } = renderMenu({
      extensionActions: [
        {
          id: 'explain-ast',
          label: 'Inspect AST',
          hint: 'Parse selected snippet',
          shortcut: 'a',
          extensionId: 'ast-tools',
          execute: vi.fn(),
        },
      ],
      onAction: action => actions.push(action),
    });

    expect(lastFrame()).toContain('[a] Inspect AST');
    stdin.write('a');
    await flush();
    expect(actions).toEqual([
      {
        type: 'extension',
        extensionId: 'ast-tools',
        actionId: 'explain-ast',
        text: 'const answer = 42;\nconsole.log(answer);',
      },
    ]);
    unmount();
  });
});

describe('handleSelectionContextAction runtime wiring', () => {
  it('opens a native lane when laneRuntime accepts it', async () => {
    const open = vi.fn(() => ({ success: true, output: 'opened' }));
    const view = vi.fn();
    const addNotification = vi.fn();
    const host = {
      laneRuntime: {
        accepts: () => true,
        open,
        view,
        list: () => [],
      },
      inkRenderer: {
        setLanes: vi.fn(),
        addNotification,
      },
    };

    await handleSelectionContextAction(host, {
      type: 'open-lane',
      text: 'function foo() {}',
      question: 'Review this function',
    });

    expect(open).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenCalledTimes(1);
    expect(addNotification).toHaveBeenCalledWith(
      expect.stringContaining('Opened lane'),
      { placement: 'transcript' },
    );
  });

  it('falls back to a Swarm discussion lane when native lanes are unavailable', async () => {
    const start = vi.fn();
    const executeAction = vi.fn(async () => ({ ok: true, summary: 'added' }));
    const host = {
      swarmManager: {
        isActive: () => false,
        start,
        executeAction,
        getSnapshot: () => ({ active: true, workers: [], goal: 'Selection discussion', board: [] }),
      },
      inkRenderer: {
        setLanes: vi.fn(),
        setLaneView: vi.fn(),
        addNotification: vi.fn(),
      },
    };

    await handleSelectionContextAction(host, {
      type: 'open-lane',
      text: 'some code',
    });

    expect(start).toHaveBeenCalledWith('Selection discussion');
    expect(executeAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'add', workspace: 'inherit' }),
      'coordinator',
    );
  });

  it('stores selected excerpt in MemoryManager on save-memory', async () => {
    const store = vi.fn(async () => ({ id: 'mem-1' }));
    const addNotification = vi.fn();
    const host = {
      memoryManager: { store },
      inkRenderer: { addNotification },
    };

    await handleSelectionContextAction(host, {
      type: 'save-memory',
      text: 'Important architectural invariant',
    });

    expect(store).toHaveBeenCalledWith(
      'Important architectural invariant',
      'project',
      ['selection'],
      'selection',
    );
    expect(addNotification).toHaveBeenCalledWith(
      expect.stringContaining('Saved selected excerpt'),
      { placement: 'transcript' },
    );
  });
});
