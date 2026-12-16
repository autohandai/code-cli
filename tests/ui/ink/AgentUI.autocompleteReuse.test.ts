/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import {
  AgentUI,
  createInitialUIState,
  type AgentUIProps,
  type AgentUIState,
} from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import { TypedMessageHistory } from '../../../src/session/TypedMessageHistory.js';
import type { PeerDescriptor, PeerScope } from '../../../src/session/peers/PeerProtocol.js';
import type { SkillMentionInfo } from '../../../src/ui/mentionFilter.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePeer(overrides: Partial<PeerDescriptor> = {}): PeerDescriptor {
  return {
    peerId: 'peer-tom',
    instanceId: 'inst-tom',
    sessionId: 'sess-tom',
    alias: 'tom',
    project: 'cli',
    kind: 'root',
    activity: 'idle',
    availability: 'available',
    capabilities: ['message.receive', 'message.send'],
    ...overrides,
  };
}

function buildElement(props: Partial<AgentUIProps> = {}): React.ReactElement {
  return React.createElement(
    I18nProvider,
    null,
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(AgentUI, {
        state: createInitialUIState(),
        onInstruction: vi.fn(),
        onEscape: vi.fn(),
        onCtrlC: vi.fn(),
        ...props,
      }),
    ),
  );
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AgentUI immediate autocomplete reuse in React effects', () => {
  it('invokes filesProvider, skillsProvider, messageTargetsProvider, and peersProvider once per keystroke', async () => {
    const filesProvider = vi.fn<() => string[]>(() => ['src/alpha.ts', 'src/beta.ts']);
    const skillsProvider = vi.fn<() => SkillMentionInfo[]>(() => [
      { name: 'review', description: 'Review changes', isActive: false },
      { name: 'refactor', description: 'Refactor code', isActive: false },
    ]);
    const messageTargetsProvider = vi.fn(() => [
      { alias: 'team', label: 'Team lead', description: 'Local team target' },
    ]);
    const peersProvider = vi.fn<(scope?: PeerScope) => PeerDescriptor[]>(() => [
      makePeer({ alias: 'tom', peerId: 'peer-tom' }),
    ]);

    const { stdin, lastFrame } = render(
      buildElement({
        filesProvider,
        skillsProvider,
        messageTargetsProvider,
        peersProvider,
        peerScopes: ['workspace'],
      }),
    );
    await wait(30);

    // Clear initial mount calls so we measure keystrokes only.
    filesProvider.mockClear();
    skillsProvider.mockClear();
    messageTargetsProvider.mockClear();
    peersProvider.mockClear();

    // Typing "@a" on a single line invokes filesProvider once in handleInput and once
    // in composerInlineGhostSuffix (never a third time in the file mention useEffect).
    stdin.write('@');
    await wait(25);
    expect(filesProvider).toHaveBeenCalledTimes(2);
    stdin.write('a');
    await wait(25);
    expect(filesProvider).toHaveBeenCalledTimes(4);
    expect(lastFrame()).toContain('alpha.ts');

    // On multiline input (where inline ghost completion is inactive), typing "@a"
    // invokes filesProvider strictly once per keystroke (effect skipped).
    stdin.write('\x7f');
    await wait(20);
    stdin.write('\x7f');
    await wait(20);
    stdin.write('line1');
    await wait(20);
    stdin.write('\x1b\r'); // Alt+Enter inserts newline
    await wait(20);
    filesProvider.mockClear();

    stdin.write('@');
    await wait(25);
    expect(filesProvider).toHaveBeenCalledTimes(1);
    stdin.write('a');
    await wait(25);
    expect(filesProvider).toHaveBeenCalledTimes(2);
    expect(lastFrame()).toContain('alpha.ts');

    // Clear input back to empty.
    for (let i = 0; i < 8; i++) {
      stdin.write('\x7f');
      await wait(15);
    }

    // Typing "use $r" invokes skillsProvider once per keystroke (2 total, not 4).
    stdin.write('use ');
    await wait(20);
    skillsProvider.mockClear();

    stdin.write('$');
    await wait(25);
    expect(skillsProvider).toHaveBeenCalledTimes(1);
    stdin.write('r');
    await wait(25);
    expect(skillsProvider).toHaveBeenCalledTimes(2);
    expect(lastFrame()).toContain('review');

    // Clear input back to empty.
    for (let i = 0; i < 6; i++) {
      stdin.write('\x7f');
      await wait(15);
    }

    messageTargetsProvider.mockClear();
    peersProvider.mockClear();

    // Typing ":t" invokes messageTargetsProvider and peersProvider once per keystroke (2 each, not 4).
    stdin.write(':');
    await wait(25);
    expect(messageTargetsProvider).toHaveBeenCalledTimes(1);
    expect(peersProvider).toHaveBeenCalledTimes(1);
    stdin.write('t');
    await wait(25);
    expect(messageTargetsProvider).toHaveBeenCalledTimes(2);
    expect(peersProvider).toHaveBeenCalledTimes(2);
    expect(lastFrame()).toContain('tom');
  });

  it('accepts and submits the right suggestion on rapid @s + Tab + Enter', async () => {
    const onInstruction = vi.fn();
    const { stdin } = render(
      buildElement({
        onInstruction,
        filesProvider: () => ['src/server.ts', 'src/index.ts', 'docs/readme.md'],
      }),
    );
    await wait(30);

    // Send @, s, Tab, Enter in tight sequence without waiting between keystrokes.
    stdin.write('@');
    stdin.write('s');
    stdin.write('\t');
    stdin.write('\r');
    await wait(40);

    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('@src/server.ts');
  });

  it('re-checks pending skill mentions after background skill loading before the 250ms tick', async () => {
    let loadedSkills: SkillMentionInfo[] = [];
    const skillsProvider = vi.fn<() => SkillMentionInfo[]>(() => loadedSkills);

    const { stdin, lastFrame } = render(
      buildElement({
        skillsProvider,
      }),
    );
    await wait(30);

    stdin.write('$');
    stdin.write('r');
    stdin.write('e');
    stdin.write('v');
    await wait(40);

    // No skills loaded yet, so dropdown should not show "review".
    expect(lastFrame()).not.toContain('Review changes');

    // Populate skills before the 250ms recheck timer fires.
    loadedSkills = [
      { name: 'review', description: 'Review changes', isActive: false },
    ];

    await wait(350);
    expect(lastFrame()).toContain('review');
    expect(lastFrame()).toContain('Review changes');
  });

  it('refreshes suggestions when filesProvider prop changes or peerDirectoryVersion increments', async () => {
    let files = ['src/alpha.ts'];
    const initialFilesProvider = vi.fn(() => files);
    let peers: PeerDescriptor[] = [makePeer({ alias: 'alice', peerId: 'peer-alice' })];
    const peersProvider = vi.fn<(scope?: PeerScope) => PeerDescriptor[]>(() => peers);
    const initialState: AgentUIState = {
      ...createInitialUIState(),
      peerDirectoryVersion: 1,
    };

    const { stdin, rerender, lastFrame } = render(
      buildElement({
        state: initialState,
        filesProvider: initialFilesProvider,
        peersProvider,
        peerScopes: ['workspace'],
      }),
    );
    await wait(30);

    // Type "@z" where no file matches yet.
    stdin.write('@');
    stdin.write('z');
    await wait(30);
    expect(lastFrame()).not.toContain('zeta.ts');

    // Swap filesProvider prop (background file loading completed with new provider reference).
    files = ['src/alpha.ts', 'src/zeta.ts'];
    const updatedFilesProvider = vi.fn(() => files);
    rerender(
      buildElement({
        state: initialState,
        filesProvider: updatedFilesProvider,
        peersProvider,
        peerScopes: ['workspace'],
      }),
    );
    await wait(30);
    expect(updatedFilesProvider).toHaveBeenCalled();
    expect(lastFrame()).toContain('zeta.ts');

    // Clear input and type ":b" where no peer matches yet.
    stdin.write('\x7f');
    stdin.write('\x7f');
    await wait(20);
    stdin.write(':');
    stdin.write('b');
    await wait(30);
    expect(lastFrame()).not.toContain('bob');

    // Increment peerDirectoryVersion on state while keeping peersProvider reference stable.
    peers = [
      makePeer({ alias: 'alice', peerId: 'peer-alice' }),
      makePeer({ alias: 'bob', peerId: 'peer-bob' }),
    ];
    peersProvider.mockClear();
    rerender(
      buildElement({
        state: {
          ...initialState,
          peerDirectoryVersion: 2,
        },
        filesProvider: updatedFilesProvider,
        peersProvider,
        peerScopes: ['workspace'],
      }),
    );
    await wait(30);
    expect(peersProvider).toHaveBeenCalledTimes(1);
    expect(lastFrame()).toContain('bob');
  });

  it('suppresses autocomplete during history navigation and clears menus cleanly on Escape', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'autohand-ac-reuse-'));
    tempDirs.push(tmpDir);
    const history = new TypedMessageHistory(path.join(tmpDir, 'history.json'));
    await history.record('@src/alpha.ts', tmpDir);

    const filesProvider = vi.fn(() => ['src/alpha.ts', 'src/beta.ts']);
    const onEscape = vi.fn();

    const { stdin, lastFrame } = render(
      buildElement({
        filesProvider,
        onEscape,
        typedMessageHistory: history,
        workspaceRoot: tmpDir,
      }),
    );
    await wait(40);

    // Up arrow recalls "@src/alpha.ts" from history; autocomplete dropdown must remain suppressed.
    stdin.write('\x1b[A');
    await wait(30);
    expect(lastFrame()).toContain('@src/alpha.ts');
    expect(lastFrame()).not.toContain('beta.ts');

    // Down arrow restores empty draft.
    stdin.write('\x1b[B');
    await wait(30);

    // Typing "@" opens the dropdown; Escape dismisses it cleanly without firing onEscape.
    stdin.write('@');
    await wait(30);
    expect(lastFrame()).toContain('alpha.ts');
    expect(lastFrame()).toContain('beta.ts');

    stdin.write('\x1b');
    await wait(30);
    expect(lastFrame()).not.toContain('beta.ts');
    expect(onEscape).not.toHaveBeenCalled();
  });
});
