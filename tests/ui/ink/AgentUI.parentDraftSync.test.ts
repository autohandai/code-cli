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
  arePeerMetadataEqual,
  createInitialUIState,
  type AgentUIProps,
  type AgentUIState,
} from '../../../src/ui/ink/AgentUI.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import type { PeerDescriptor, PeerScope } from '../../../src/session/peers/PeerProtocol.js';
import type { PeerInstructionMetadata } from '../../../src/ui/peerMention.js';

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

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('arePeerMetadataEqual', () => {
  it('compares undefined, scope, replyTo, and reference fields structurally', () => {
    const base: PeerInstructionMetadata = {
      peerScope: 'workspace',
      peerReplyTo: 'msg-1',
      peerReferences: [
        {
          peerId: 'peer-1',
          instanceId: 'inst-1',
          runId: 'run-1',
          alias: 'alice',
          start: 0,
          end: 6,
        },
      ],
    };

    expect(arePeerMetadataEqual(undefined, undefined)).toBe(true);
    expect(arePeerMetadataEqual(base, undefined)).toBe(false);
    expect(arePeerMetadataEqual(undefined, base)).toBe(false);
    expect(arePeerMetadataEqual(base, structuredClone(base))).toBe(true);
    expect(arePeerMetadataEqual(base, { ...base, peerScope: 'machine' })).toBe(false);
    expect(arePeerMetadataEqual(base, { ...base, peerReplyTo: 'msg-2' })).toBe(false);
    expect(arePeerMetadataEqual(base, { ...base, peerReferences: [] })).toBe(false);
    expect(
      arePeerMetadataEqual(base, {
        ...base,
        peerReferences: [{ ...base.peerReferences[0]!, runId: 'run-2' }],
      }),
    ).toBe(false);
    expect(
      arePeerMetadataEqual(base, {
        ...base,
        peerReferences: [{ ...base.peerReferences[0]!, start: 1, end: 7 }],
      }),
    ).toBe(false);
  });
});

describe('AgentUI parent draft notification deduplication', () => {
  it('notifies once on mount, once per typed key, 0 on cursor moves, and once on Enter submit', async () => {
    const onInputChange = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();
    const onInstruction = vi.fn();
    const { stdin } = render(buildElement({ onInputChange, onInstruction }));
    await wait(30);

    expect(onInputChange).toHaveBeenCalledTimes(1);
    expect(onInputChange.mock.calls[0]).toEqual(['']);

    stdin.write('a');
    await wait(20);
    expect(onInputChange).toHaveBeenCalledTimes(2);
    expect(onInputChange.mock.calls[1]).toEqual(['a']);

    stdin.write('b');
    await wait(20);
    expect(onInputChange).toHaveBeenCalledTimes(3);
    expect(onInputChange.mock.calls[2]).toEqual(['ab']);

    stdin.write('c');
    await wait(20);
    expect(onInputChange).toHaveBeenCalledTimes(4);
    expect(onInputChange.mock.calls[3]).toEqual(['abc']);

    // Cursor-only moves must not notify parent
    stdin.write('\x1b[D'); // Left arrow
    await wait(20);
    stdin.write('\x1b[C'); // Right arrow
    await wait(20);
    expect(onInputChange).toHaveBeenCalledTimes(4);

    // Submit clears composer and notifies once with ''
    stdin.write('\r');
    await wait(30);
    expect(onInstruction).toHaveBeenCalledTimes(1);
    expect(onInstruction).toHaveBeenCalledWith('abc');
    expect(onInputChange).toHaveBeenCalledTimes(5);
    expect(onInputChange.mock.calls[4]).toEqual(['']);
  });

  it('delivers current draft and metadata once when onInputChange callback identity changes', async () => {
    const alice = makePeer();
    const peersProvider = () => [alice];
    const firstCallback = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();
    const secondCallback = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();
    const state = createInitialUIState();

    const instance = render(
      buildElement({
        state,
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange: firstCallback,
      }),
    );
    await wait(30);

    instance.stdin.write(':al');
    await wait(30);
    instance.stdin.write('\t');
    await wait(30);

    const firstCallsBeforeRerender = firstCallback.mock.calls.length;
    const lastDelivered = firstCallback.mock.calls.at(-1);
    expect(lastDelivered?.[0]).toBe(':alice ');
    expect(lastDelivered?.[1]?.peerReferences).toEqual([
      {
        peerId: 'peer-alice',
        instanceId: 'inst-alice',
        alias: 'alice',
        start: 0,
        end: 6,
      },
    ]);

    instance.rerender(
      buildElement({
        state,
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange: secondCallback,
      }),
    );
    await wait(30);

    expect(firstCallback).toHaveBeenCalledTimes(firstCallsBeforeRerender);
    expect(secondCallback).toHaveBeenCalledTimes(1);
    expect(secondCallback.mock.calls[0]).toEqual(lastDelivered);
  });

  it('tracks peer mention acceptance, scope cycling, and metadata clearing without duplicates', async () => {
    const workspacePeer = makePeer();
    const machinePeer = makePeer({
      peerId: 'peer-bob',
      instanceId: 'inst-bob',
      sessionId: 'sess-bob',
      alias: 'bob',
    });
    const peersProvider = (scope?: PeerScope) =>
      scope === 'machine' ? [workspacePeer, machinePeer] : [workspacePeer];
    const onInputChange = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();

    const { stdin } = render(
      buildElement({
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange,
      }),
    );
    await wait(30);

    // Initial mount with peersProvider delivers 2 args: ('', undefined)
    expect(onInputChange).toHaveBeenCalledTimes(1);
    expect(onInputChange.mock.calls[0]).toEqual(['', undefined]);

    // Typing ':' opens peer dropdown and notifies once with workspace scope
    stdin.write(':');
    await wait(30);
    expect(onInputChange).toHaveBeenCalledTimes(2);
    expect(onInputChange.mock.calls[1]).toEqual([
      ':',
      { peerReferences: [], peerScope: 'workspace' },
    ]);

    // Shift+Tab cycles peer scope to 'machine' and notifies once
    stdin.write('\x1b[Z');
    await wait(30);
    expect(onInputChange).toHaveBeenCalledTimes(3);
    expect(onInputChange.mock.calls[2]).toEqual([
      ':',
      { peerReferences: [], peerScope: 'machine' },
    ]);

    // Tab accepts the first peer mention and updates peerReferences once
    stdin.write('\t');
    await wait(30);
    expect(onInputChange).toHaveBeenCalledTimes(4);
    expect(onInputChange.mock.calls[3]).toEqual([
      ':alice ',
      {
        peerReferences: [
          {
            peerId: 'peer-alice',
            instanceId: 'inst-alice',
            alias: 'alice',
            start: 0,
            end: 6,
          },
        ],
        peerScope: 'machine',
      },
    ]);

    // Clearing text via Backspace notifies once per deletion and clears metadata at ''
    for (let i = 0; i < ':alice '.length; i++) {
      stdin.write('\x7f');
      await wait(10);
    }
    await wait(30);
    expect(onInputChange).toHaveBeenCalledTimes(4 + ':alice '.length);
    expect(onInputChange.mock.calls.at(-1)).toEqual(['', undefined]);
  });

  it('delivers resumed draft once across modal pause/resume and once on external state.currentInput update', async () => {
    const alice = makePeer();
    const peersProvider = () => [alice];
    const preservedMetadata: PeerInstructionMetadata = {
      peerScope: 'machine',
      peerReferences: [
        {
          peerId: 'peer-alice',
          instanceId: 'inst-alice',
          alias: 'alice',
          start: 0,
          end: 6,
        },
      ],
    };

    const firstOnInputChange = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();
    const first = render(
      buildElement({
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange: firstOnInputChange,
      }),
    );
    await wait(30);

    // Pause (unmount) while a modal takes over
    first.unmount();

    // Resume (remount) with preserved draft and peer metadata in state
    const resumedState: AgentUIState = {
      ...createInitialUIState(),
      currentInput: ':alice resume draft',
      peerInputMetadata: preservedMetadata,
    };
    const resumedOnInputChange = vi.fn<(input: string, metadata?: PeerInstructionMetadata) => void>();
    const resumed = render(
      buildElement({
        state: resumedState,
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange: resumedOnInputChange,
      }),
    );
    await wait(30);

    expect(resumedOnInputChange).toHaveBeenCalledTimes(1);
    expect(resumedOnInputChange.mock.calls[0]).toEqual([
      ':alice resume draft',
      preservedMetadata,
    ]);

    // External state.currentInput update notifies once
    const updatedState: AgentUIState = {
      ...resumedState,
      currentInput: 'external update',
    };
    resumed.rerender(
      buildElement({
        state: updatedState,
        peersProvider,
        peerScopes: ['workspace', 'machine'],
        onInputChange: resumedOnInputChange,
      }),
    );
    await wait(30);

    expect(resumedOnInputChange).toHaveBeenCalledTimes(2);
    expect(resumedOnInputChange.mock.calls[1]).toEqual([
      'external update',
      preservedMetadata,
    ]);
  });
});
