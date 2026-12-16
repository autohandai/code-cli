/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import {
  AgentUI,
  createInitialUIState,
  type AgentUIProps,
} from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import type { PeerDescriptor } from '../../../src/session/peers/PeerProtocol.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePeer(overrides: Partial<PeerDescriptor> = {}): PeerDescriptor {
  return {
    peerId: 'peer-alice',
    instanceId: 'inst-alice',
    sessionId: 'sess-alice',
    alias: 'alice',
    project: 'cli',
    kind: 'root',
    activity: 'idle',
    availability: 'available',
    capabilities: ['message.receive', 'message.send'],
    ...overrides,
  };
}

function renderProfiledComposer(
  props: Partial<AgentUIProps> = {},
  onRender?: React.ProfilerOnRenderCallback,
) {
  const onInstruction = props.onInstruction ?? vi.fn();
  const onInputChange = props.onInputChange ?? vi.fn();

  const agentNode = React.createElement(AgentUI, {
    state: createInitialUIState(),
    onInstruction,
    onEscape: vi.fn(),
    onCtrlC: vi.fn(),
    onInputChange,
    filesProvider: () => ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts'],
    slashCommands: [
      { command: '/alpha', description: 'Alpha command', implemented: true },
      { command: '/beta', description: 'Beta command', implemented: true },
    ],
    skillsProvider: () => [
      { name: 'alpha-skill', description: 'Alpha skill', isActive: false },
      { name: 'beta-skill', description: 'Beta skill', isActive: false },
    ],
    messageTargetsProvider: () => [
      { alias: 'alpha', label: 'Alpha', description: 'First target' },
      { alias: 'beta', label: 'Beta', description: 'Second target' },
    ],
    ...props,
  });

  const profiled = onRender
    ? React.createElement(React.Profiler, { id: 'agent-ui', onRender }, agentNode)
    : agentNode;

  const instance = render(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ThemeProvider, null, profiled),
    ),
  );

  return { ...instance, onInstruction, onInputChange };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('AgentUI suggestion menu stability', () => {
  it('avoids extra post-effect commits when typing plain text with all suggestion providers active', async () => {
    const text = 'hello world';
    const measurePlainTextCommits = async (props: Partial<AgentUIProps>): Promise<number> => {
      let commitCount = 0;
      const onRender: React.ProfilerOnRenderCallback = () => {
        commitCount += 1;
      };

      const { stdin, unmount } = renderProfiledComposer(props, onRender);
      await wait(40);

      // Clear initial mount/settle commits so we only measure plain-text typing.
      commitCount = 0;

      for (const ch of text) {
        stdin.write(ch);
        await wait(15);
      }

      unmount();
      return commitCount;
    };

    const baselineCommits = await measurePlainTextCommits({
      filesProvider: undefined,
      slashCommands: undefined,
      skillsProvider: undefined,
      messageTargetsProvider: undefined,
      peersProvider: undefined,
      peerScopes: undefined,
    });

    const withProvidersCommits = await measurePlainTextCommits({
      peersProvider: () => [makePeer()],
      peerScopes: ['workspace'],
    });

    const withMultiScopePeerCommits = await measurePlainTextCommits({
      peersProvider: () => [makePeer()],
      peerScopes: ['workspace', 'machine'],
    });

    // Before avoiding empty suggestion array allocations, every plain-text keystroke
    // triggered a post-effect commit (>= 2 * text.length commits).
    expect(withProvidersCommits).toBe(baselineCommits);
    expect(withMultiScopePeerCommits).toBeLessThanOrEqual(baselineCommits);
    expect(withProvidersCommits).toBeLessThan(text.length * 2);
    expect(withMultiScopePeerCommits).toBeLessThan(text.length * 2);
  });

  it('clears @ file mention menu, selection index, and startIndex when trigger disappears via backspace, space, or Escape', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderProfiledComposer({ onInstruction });
    await wait(30);

    // 1. Trigger @, move down to beta, remove trigger via Backspace
    stdin.write('@');
    await wait(25);
    expect(lastFrame()).toContain('alpha.ts');
    expect(lastFrame()).toContain('beta.ts');

    stdin.write('\x1b[B'); // Down arrow -> index 1 (beta.ts)
    await wait(20);
    stdin.write('\x7f'); // Backspace -> removes '@'
    await wait(25);
    expect(lastFrame()).not.toContain('beta.ts');

    // Reopen at a new startIndex and accept immediately: must pick index 0 at the new offset
    stdin.write('open @');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('open @src/alpha.ts');

    // 2. Trigger @, move down, dismiss via Space
    stdin.write('@');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write(' ');
    await wait(25);
    expect(lastFrame()).not.toContain('beta.ts');

    stdin.write('@');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('@ @src/alpha.ts');

    // 3. Trigger @, move down, dismiss via Escape
    stdin.write('@');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write('\x1b');
    await wait(25);
    expect(lastFrame()).not.toContain('beta.ts');

    stdin.write(' @');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('@src/alpha.ts');
  });

  it('clears / slash command menu, selection index, and internal refs when trigger disappears via backspace, space, or Escape', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderProfiledComposer({ onInstruction });
    await wait(30);

    // 1. Trigger /, move down to /beta, remove via Backspace
    stdin.write('/');
    await wait(25);
    expect(lastFrame()).toContain('/alpha');
    expect(lastFrame()).toContain('/beta');

    stdin.write('\x1b[B'); // Down arrow -> index 1 (/beta), slashNavigatedRef = true
    await wait(20);
    stdin.write('\x7f'); // Backspace -> clears '/'
    await wait(25);
    expect(lastFrame()).not.toContain('/beta');

    // Reopen / and press Tab -> must accept index 0 (/alpha), not /beta
    stdin.write('/');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('/alpha');

    // 2. Trigger /, move down, dismiss via Escape
    stdin.write('/');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write('\x1b');
    await wait(25);
    expect(lastFrame()).not.toContain('/beta');

    // Clear '/' and reopen with leading space so startIndex changes
    stdin.write('\x7f');
    await wait(20);
    stdin.write(' /');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('/alpha');

    // 3. Trigger /al, move down or dismiss via Space (unmatched command with space)
    stdin.write('/al');
    await wait(25);
    stdin.write(' ');
    await wait(25);
    expect(lastFrame()).not.toContain('/beta');
  });

  it('clears $ skill mention menu, selection index, and startIndex when trigger disappears via backspace, space, or Escape', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderProfiledComposer({ onInstruction });
    await wait(30);

    // 1. Trigger $, move down to beta-skill, remove via Backspace
    stdin.write('$');
    await wait(25);
    expect(lastFrame()).toContain('alpha-skill');
    expect(lastFrame()).toContain('beta-skill');

    stdin.write('\x1b[B'); // Down arrow -> index 1 (beta-skill)
    await wait(20);
    stdin.write('\x7f'); // Backspace
    await wait(25);
    expect(lastFrame()).not.toContain('beta-skill');

    // Reopen at new offset and accept -> must pick index 0 (alpha-skill)
    stdin.write('run $');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('run $alpha-skill');

    // 2. Trigger $, move down, dismiss via Space
    stdin.write('$');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write(' ');
    await wait(25);
    expect(lastFrame()).not.toContain('beta-skill');

    stdin.write('$');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('$ $alpha-skill');

    // 3. Trigger $, move down, dismiss via Escape
    stdin.write('$');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write('\x1b');
    await wait(25);
    expect(lastFrame()).not.toContain('beta-skill');

    stdin.write(' $');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('$alpha-skill');
  });

  it('clears : message target menu, selection index, and startIndex when trigger disappears via backspace, space, or Escape', async () => {
    const onInstruction = vi.fn();
    const { stdin, lastFrame } = renderProfiledComposer({ onInstruction });
    await wait(30);

    // 1. Trigger :, move down to beta, remove via Backspace
    stdin.write(':');
    await wait(25);
    expect(lastFrame()).toContain(':alpha');
    expect(lastFrame()).toContain(':beta');

    stdin.write('\x1b[B'); // Down arrow -> index 1 (beta)
    await wait(20);
    stdin.write('\x7f'); // Backspace
    await wait(25);
    expect(lastFrame()).not.toContain(':beta');

    // Reopen at new offset and accept -> must pick index 0 (alpha)
    stdin.write('tell :');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith('tell :alpha');

    // 2. Trigger :, move down, dismiss via Space
    stdin.write(':');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write(' ');
    await wait(25);
    expect(lastFrame()).not.toContain(':beta');

    stdin.write(':');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith(': :alpha');

    // 3. Trigger :, move down, dismiss via Escape
    stdin.write(':');
    await wait(25);
    stdin.write('\x1b[B');
    await wait(20);
    stdin.write('\x1b');
    await wait(25);
    expect(lastFrame()).not.toContain(':beta');

    stdin.write(' :');
    await wait(25);
    stdin.write('\t');
    await wait(25);
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenLastCalledWith(':alpha');
  });
});
