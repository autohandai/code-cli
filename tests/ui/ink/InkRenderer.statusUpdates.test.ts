/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Regression tests for InkRenderer status update deduplication.
 * Verifies identical status updates skip state copies and wrapper notifications
 * while keeping elapsed time, tokens, queue, spinner, Escape, and resize independent.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ink', () => ({
  render: vi.fn(() => ({
    unmount: vi.fn(),
    rerender: vi.fn(),
    clear: vi.fn(),
    waitUntilExit: vi.fn(),
  })),
  Box: (() => null) as unknown,
  Text: (() => null) as unknown,
  useInput: vi.fn(),
  useApp: vi.fn(() => ({ exit: vi.fn() })),
  useStdin: vi.fn(() => ({ isStdin: true, isStdout: true })),
  Newline: (() => null) as unknown,
  Static: (() => null) as unknown,
  Transform: (() => null) as unknown,
  measureElement: vi.fn(),
}));

vi.mock('../../../src/ui/rawMode.js', () => ({
  safeSetRawMode: () => false,
}));

import { render as renderInk } from 'ink';
import { InkRenderer, type AgentUIWrapperHandle } from '../../../src/ui/ink/InkRenderer.js';
import type { AgentUIState } from '../../../src/ui/ink/AgentUI.js';

interface MountedWrapperProps {
  onEscape: () => void;
  onWorkingSpinnerFrame?: (frame: number) => void;
  onInputChange: (input: string) => void;
}

function attachWrapperSpy(renderer: InkRenderer): {
  updateState: ReturnType<typeof vi.fn<(partial: Partial<AgentUIState>) => void>>;
} {
  const updateState = vi.fn<(partial: Partial<AgentUIState>) => void>();
  const handle: AgentUIWrapperHandle = {
    updateState,
    getState: () => renderer.getState() as AgentUIState,
  };
  (renderer as unknown as { wrapperRef: { current: AgentUIWrapperHandle | null } }).wrapperRef.current = handle;
  return { updateState };
}

function getMountedWrapperProps(): MountedWrapperProps {
  const root = vi.mocked(renderInk).mock.calls.at(-1)?.[0] as React.ReactElement<{
    children: React.ReactElement<{
      children: React.ReactElement<MountedWrapperProps>;
    }>;
  }>;
  return root.props.children.props.children.props;
}

describe('InkRenderer status update deduplication', () => {
  let writeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(renderInk).mockClear();
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as typeof process.stdout.write);
  });

  afterEach(() => {
    writeSpy.mockRestore();
  });

  it('keeps slash menu selection stable across identical extension reloads and publishes changed subcommands', async () => {
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });
    const command = { command: '/example', description: 'Example', implemented: true };
    const submenu = { name: 'list', description: 'List items' };
    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);
      renderer.setRuntimeSlashCommands([{ ...command, subcommands: [submenu] }]);
      const first = renderer.getState().runtimeSlashCommands;
      renderer.setRuntimeSlashCommands([{ ...command, subcommands: [{ ...submenu }] }]);
      expect(renderer.getState().runtimeSlashCommands).toBe(first);
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      const changed = [{ ...command, subcommands: [{ ...submenu, name: 'show' }] }];
      renderer.setRuntimeSlashCommands(changed);
      expect(renderer.getState().runtimeSlashCommands).toEqual(changed);
      expect(wrapper.updateState).toHaveBeenCalledTimes(2);
    } finally {
      await renderer.stop();
    }
  });

  it('skips identical setStatus calls without copying state or notifying the wrapper', async () => {
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);

      renderer.setStatus('Thinking...');
      const stateAfterFirst = renderer.getState();
      expect(stateAfterFirst.status).toBe('Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 20; i++) {
        renderer.setStatus('Thinking...');
      }

      expect(renderer.getState()).toBe(stateAfterFirst);
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      renderer.setStatus('Running tool...');
      expect(renderer.getState()).not.toBe(stateAfterFirst);
      expect(renderer.getState().status).toBe('Running tool...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(2);
    } finally {
      await renderer.stop();
    }
  });

  it('counts only changed state updates during a long request across status, counters, and metadata', async () => {
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);

      // 1: enter working state
      renderer.setWorking(true, 'Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      // 2..5: first distinct values for elapsed, tokens, contextPercent, contextTokens
      renderer.setElapsed('1s');
      renderer.setTokens('120 tokens');
      renderer.setContextPercent(92);
      renderer.setContextTokens({ used: 800, total: 10000 });
      expect(wrapper.updateState).toHaveBeenCalledTimes(5);

      const snapshotBeforeRepeats = renderer.getState();

      // Simulate 50 polling ticks during a long request with identical values
      for (let tick = 0; tick < 50; tick++) {
        renderer.setStatus('Thinking...');
        renderer.setElapsed('1s');
        renderer.setTokens('120 tokens');
        renderer.setContextPercent(92);
        renderer.setContextTokens({ used: 800, total: 10000 });
        renderer.setInteractionMode('default');
        renderer.setWorking(true, 'Thinking...');
      }

      expect(renderer.getState()).toBe(snapshotBeforeRepeats);
      expect(wrapper.updateState).toHaveBeenCalledTimes(5);

      // Distinct changes still propagate immediately
      renderer.setElapsed('2s');
      renderer.setTokens('180 tokens');
      renderer.setContextTokens({ used: 860, total: 10000 });
      renderer.setProviderModel('openai', 'gpt-5');
      renderer.setProviderModel('openai', 'gpt-5');
      renderer.setPlanLabel('Pro');
      renderer.setPlanLabel('Pro');
      renderer.setUsageLabel('12%');
      renderer.setUsageLabel('12%');

      expect(wrapper.updateState).toHaveBeenCalledTimes(11);
      expect(renderer.getState().elapsed).toBe('2s');
      expect(renderer.getState().tokens).toBe('180 tokens');
      expect(renderer.getState().contextTokens).toEqual({ used: 860, total: 10000 });
      expect(renderer.getState().provider).toBe('openai');
      expect(renderer.getState().model).toBe('gpt-5');
      expect(renderer.getState().planLabel).toBe('Pro');
      expect(renderer.getState().usageLabel).toBe('12%');
    } finally {
      await renderer.stop();
    }
  });

  it('keeps elapsed, tokens, queue, spinner, and Escape updates independent of skipped status updates', async () => {
    const onEscape = vi.fn();
    const spinnerFrames: number[] = [];
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape,
      onCtrlC: () => {},
      onWorkingSpinnerFrame: (frame) => {
        spinnerFrames.push(frame);
      },
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);
      const mountedProps = getMountedWrapperProps();

      renderer.setWorking(true, 'Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      // Identical status update is skipped
      renderer.setStatus('Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      // Elapsed updates independently
      renderer.setElapsed('3s');
      expect(renderer.getState().elapsed).toBe('3s');
      expect(wrapper.updateState).toHaveBeenCalledTimes(2);

      // Tokens update independently
      renderer.setTokens('250 tokens');
      expect(renderer.getState().tokens).toBe('250 tokens');
      expect(wrapper.updateState).toHaveBeenCalledTimes(3);

      // Queue updates independently
      renderer.addQueuedInstruction('follow-up task');
      expect(renderer.getState().queuedInstructions).toEqual(['follow-up task']);
      expect(wrapper.updateState).toHaveBeenCalledTimes(4);

      // Spinner callback runs independently without touching renderer state
      mountedProps.onWorkingSpinnerFrame?.(1);
      mountedProps.onWorkingSpinnerFrame?.(2);
      expect(spinnerFrames).toEqual([1, 2]);
      expect(wrapper.updateState).toHaveBeenCalledTimes(4);

      // Escape callback runs independently
      mountedProps.onEscape();
      expect(onEscape).toHaveBeenCalledTimes(1);

      // Repeated status still skipped while queue/elapsed/tokens stay intact
      renderer.setStatus('Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(4);
      expect(renderer.getState().elapsed).toBe('3s');
      expect(renderer.getState().tokens).toBe('250 tokens');
      expect(renderer.getState().queuedInstructions).toEqual(['follow-up task']);

      // Dequeueing still updates state independently
      expect(renderer.dequeueInstruction()).toBe('follow-up task');
      expect(renderer.getState().queuedInstructions).toEqual([]);
      expect(wrapper.updateState).toHaveBeenCalledTimes(5);
    } finally {
      await renderer.stop();
    }
  });

  it('still records completion stats when a fast follow-up turn reuses identical elapsed and token strings', async () => {
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);

      // First fast turn
      renderer.setWorking(true, 'Starting...');
      renderer.setElapsed('0s');
      renderer.setTokens('0 tokens');
      renderer.setWorking(false);
      expect(renderer.getState().completionStats).toEqual({
        elapsed: '0s',
        tokens: '0 tokens',
      });

      const updatesBeforeSecondTurn = wrapper.updateState.mock.calls.length;

      // Second fast turn sets the exact same '0s' and '0 tokens' strings
      renderer.setWorking(true, 'Starting...');
      renderer.setElapsed('0s');
      renderer.setTokens('0 tokens');
      // Only setWorking(true) copied state; identical elapsed/tokens skipped state updates
      expect(wrapper.updateState).toHaveBeenCalledTimes(updatesBeforeSecondTurn + 1);

      // Ending the turn without explicit options still records completionStats
      renderer.setWorking(false);
      expect(renderer.getState().completionStats).toEqual({
        elapsed: '0s',
        tokens: '0 tokens',
      });
    } finally {
      await renderer.stop();
    }
  });

  it('preserves typing draft and full-screen resize painting while identical status updates are skipped', async () => {
    const saved = (['isTTY', 'columns', 'rows'] as const).map(
      name => [name, Object.getOwnPropertyDescriptor(process.stdout, name)] as const,
    );
    const inputDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const term = process.env.TERM;
    const writes: string[] = [];

    writeSpy.mockRestore();
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 120 });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 40 });
    process.env.TERM = 'xterm-256color';

    const renderer = new InkRenderer({
      fullScreenMode: true,
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      await Promise.resolve();
      const wrapper = attachWrapperSpy(renderer);
      const mountedProps = getMountedWrapperProps();

      renderer.setWorking(true, 'Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      // User types while request is active
      mountedProps.onInputChange('hello world');
      expect(renderer.getState().currentInput).toBe('hello world');

      // Repeated status updates do not disturb draft or trigger wrapper updates
      renderer.setStatus('Thinking...');
      renderer.setStatus('Thinking...');
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);
      expect(renderer.getState().currentInput).toBe('hello world');

      // Terminal resizes while typing
      writes.length = 0;
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 90 });
      Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 28 });
      process.stdout.emit('resize');

      process.stdout.write('\x1b[?2026h');
      process.stdout.write('resized composer frame');
      process.stdout.write('\x1b[?2026l');
      await Promise.resolve();

      const painted = writes.join('');
      expect(painted).toContain('\x1b[1;1H\x1b[2K');
      expect(painted).toContain('\x1b[Hresized composer frame');
      expect(renderer.getState().currentInput).toBe('hello world');
    } finally {
      await renderer.stop();
      if (inputDescriptor) Object.defineProperty(process.stdin, 'isTTY', inputDescriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(process.stdout, name, descriptor);
        else Reflect.deleteProperty(process.stdout, name);
      }
      if (term === undefined) delete process.env.TERM;
      else process.env.TERM = term;
    }
  });

  it('updates dream active, lenses, and screensaver state while deduplicating identical calls', async () => {
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      loadAxoEnabled: () => false,
    });

    try {
      renderer.start();
      const wrapper = attachWrapperSpy(renderer);

      // Backward-compatible 1-arg call
      renderer.setDreamActive(true);
      expect(renderer.getState().dreamActive).toBe(true);
      expect(renderer.getState().dreamLenses).toEqual([]);
      expect(renderer.getState().dreamScreensaverEnabled).toBe(true);
      expect(wrapper.updateState).toHaveBeenCalledTimes(1);

      // 3-arg call sets lenses and screensaverEnabled
      renderer.setDreamActive(true, ['change', 'health'], false);
      expect(renderer.getState().dreamActive).toBe(true);
      expect(renderer.getState().dreamLenses).toEqual(['change', 'health']);
      expect(renderer.getState().dreamScreensaverEnabled).toBe(false);
      expect(wrapper.updateState).toHaveBeenCalledTimes(2);

      // Identical repeat is deduplicated without copying state
      const stateBeforeRepeat = renderer.getState();
      renderer.setDreamActive(true, ['change', 'health'], false);
      expect(renderer.getState()).toBe(stateBeforeRepeat);
      expect(wrapper.updateState).toHaveBeenCalledTimes(2);

      // 1-arg deactivation clears active lenses
      renderer.setDreamActive(false);
      expect(renderer.getState().dreamActive).toBe(false);
      expect(renderer.getState().dreamLenses).toEqual([]);
      expect(wrapper.updateState).toHaveBeenCalledTimes(3);
    } finally {
      await renderer.stop();
    }
  });
});
