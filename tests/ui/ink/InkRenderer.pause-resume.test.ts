/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Regression tests for InkRenderer pause/resume cycle.
 * Ensures the composer stays responsive after modal prompts and quality checks.
 */

import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Mock ink's render before importing InkRenderer so the module-level
// import gets the stub.  Ink's render() patches console.Console which
// doesn't exist in vitest's node environment.
vi.mock('ink', () => {
  return {
    render: vi.fn(() => ({
      unmount: vi.fn(),
      rerender: vi.fn(),
      clear: vi.fn(),
      waitUntilExit: vi.fn(),
    })),
    Box: (() => null) as any,
    Text: (() => null) as any,
    useInput: vi.fn(),
    useApp: vi.fn(() => ({ exit: vi.fn() })),
    useStdin: vi.fn(() => ({ isStdin: true, isStdout: true })),
    Newline: (() => null) as any,
    Static: (() => null) as any,
    Transform: (() => null) as any,
    measureElement: vi.fn(),
  };
});

// Mock safeSetRawMode to actually call setRawMode so our spy tracks it
vi.mock('../../../src/ui/rawMode.js', () => ({
  safeSetRawMode: (input: any, mode: boolean) => {
    if (input?.isTTY && typeof input.setRawMode === 'function') {
      try {
        input.setRawMode(mode);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  },
  RawModeInput: undefined,
}));

import { render as renderInk } from 'ink';
import { InkRenderer } from '../../../src/ui/ink/InkRenderer.js';

function lastRenderedTaskListPositionProvider(): (() => unknown) | undefined {
  const root = vi.mocked(renderInk).mock.calls.at(-1)?.[0] as React.ReactElement<{
    children: React.ReactElement<{
      children: React.ReactElement<{ taskListPositionProvider?: () => unknown }>;
    }>;
  }> | undefined;
  return root?.props.children.props.children.props.taskListPositionProvider;
}

describe('InkRenderer keyboard protocol lifecycle', () => {
  it('waits for Ink to finish unmounting before stop resolves', async () => {
    let finishExit: (() => void) | undefined;
    const exitFinished = new Promise<void>((resolve) => {
      finishExit = resolve;
    });
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
    });

    renderer.start();
    const instance = vi.mocked(renderInk).mock.results.at(-1)?.value;
    expect(instance).toBeDefined();
    vi.mocked(instance!.waitUntilExit).mockReturnValue(exitFinished);

    let stopped = false;
    const stopping = Promise.resolve(renderer.stop()).then(() => {
      stopped = true;
    });
    await Promise.resolve();

    expect(instance!.clear).toHaveBeenCalledOnce();
    expect(instance!.unmount).toHaveBeenCalledOnce();
    expect(instance!.waitUntilExit).toHaveBeenCalledOnce();
    expect(stopped).toBe(false);

    finishExit?.();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('pushes the kitty disambiguate flag when the UI starts and pops it when it stops', async () => {
    const originalIsTTY = process.stdout.isTTY;
    (process.stdout as any).isTTY = true;
    const writes: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
    });
    try {
      renderer.start();
      await Promise.resolve();
      expect(writes.join('')).toContain('\x1b[>1u');
      expect(writes.join('')).not.toContain('\x1b[<u');

      await renderer.stop();
      expect(writes.join('').lastIndexOf('\x1b[<u')).toBeGreaterThan(writes.join('').indexOf('\x1b[>1u'));
    } finally {
      await renderer.stop();
      write.mockRestore();
      (process.stdout as any).isTTY = originalIsTTY;
    }
  });

  it('leaves a non-terminal stdout alone', () => {
    const originalIsTTY = process.stdout.isTTY;
    (process.stdout as any).isTTY = false;
    const writes: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
    });
    try {
      renderer.start();
      renderer.stop();
      expect(writes.join('')).not.toContain('\x1b[>1u');
      expect(writes.join('')).not.toContain('\x1b[<u');
    } finally {
      write.mockRestore();
      (process.stdout as any).isTTY = originalIsTTY;
    }
  });
});

describe('InkRenderer pause/resume cycle', () => {
  let renderer: InkRenderer;
  let originalIsTTY: boolean | undefined;
  let readableListeners: Array<(...args: any[]) => void>;
  let rawMode: boolean;
  let refCount: number;

  beforeEach(() => {
    originalIsTTY = process.stdin.isTTY;
    (process.stdin as any).isTTY = true;
    readableListeners = [];
    rawMode = false;
    refCount = 0;

    // Ensure TTY-only methods exist so vi.spyOn can wrap them
    if (typeof process.stdin.setRawMode !== 'function') {
      (process.stdin as any).setRawMode = () => process.stdin;
    }
    if (typeof process.stdin.ref !== 'function') {
      (process.stdin as any).ref = () => process.stdin;
    }
    if (typeof process.stdin.unref !== 'function') {
      (process.stdin as any).unref = () => process.stdin;
    }

    // Mock stdin methods to track state
    vi.spyOn(process.stdin, 'setRawMode').mockImplementation((mode: boolean) => {
      rawMode = mode;
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'addListener').mockImplementation((event: string, listener: any) => {
      if (event === 'readable') {
        readableListeners.push(listener);
      }
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'removeListener').mockImplementation((event: string, listener: any) => {
      if (event === 'readable') {
        readableListeners = readableListeners.filter((l) => l !== listener);
      }
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'removeAllListeners').mockImplementation((event?: string | symbol) => {
      if (event === 'readable' || event === undefined) {
        readableListeners = [];
      }
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'ref').mockImplementation(() => {
      refCount++;
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'unref').mockImplementation(() => {
      refCount = Math.max(0, refCount - 1);
      return process.stdin as any;
    });

    vi.spyOn(process.stdin, 'resume').mockImplementation(() => {
      return process.stdin as any;
    });

    renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
    });
  });

  afterEach(() => {
    renderer?.stop();
    vi.restoreAllMocks();
    (process.stdin as any).isTTY = originalIsTTY;
  });

  it('allows reopening a modal immediately while still suppressing duplicate input bursts', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    renderer.start();
    renderer.addQueuedInstruction('/goal recover');
    renderer.addQueuedInstruction('/goal recover');
    expect(renderer.getQueueCount()).toBe(1);
    expect(renderer.dequeueInstruction()).toBe('/goal recover');
    renderer.pause();
    await renderer.resume();

    renderer.addQueuedInstruction('/goal recover');
    renderer.addQueuedInstruction('/goal recover');

    expect(renderer.getQueueCount()).toBe(1);
    expect(renderer.dequeueInstruction()).toBe('/goal recover');
  });

  it('should restore raw mode after pause/resume', async () => {
    renderer.start();
    expect(renderer.isRunning()).toBe(true);

    renderer.pause();
    expect(renderer.isRunning()).toBe(false);
    // pause() manually disables raw mode
    expect(rawMode).toBe(false);

    await renderer.resume();
    expect(renderer.isRunning()).toBe(true);
    // resume() calls safeSetRawMode(stdin, true) which calls setRawMode(true)
    expect(rawMode).toBe(true);
  });

  it('does not remove readable listeners it does not own during pause', async () => {
    const sentinelListener = vi.fn();
    process.stdin.addListener('readable', sentinelListener);

    renderer.start();
    renderer.pause();

    expect(readableListeners).toContain(sentinelListener);
    expect(process.stdin.removeAllListeners).not.toHaveBeenCalledWith('readable');

    await renderer.resume();
    expect(renderer.isRunning()).toBe(true);
  });

  it('does not throw when raw mode cannot be disabled during pause', () => {
    renderer.start();
    const setRawMode = process.stdin.setRawMode as unknown as ReturnType<typeof vi.fn>;
    setRawMode.mockImplementationOnce(() => {
      throw new Error('setRawMode failed with errno: 9');
    });

    expect(() => renderer.pause()).not.toThrow();
    expect(renderer.isRunning()).toBe(false);
  });

  it('clears the last composer frame before unmounting on stop', () => {
    renderer.start();
    const instance = (renderer as any).instance as {
      clear: ReturnType<typeof vi.fn>;
      unmount: ReturnType<typeof vi.fn>;
    };

    renderer.stop();

    expect(instance.clear).toHaveBeenCalledTimes(1);
    expect(instance.clear.mock.invocationCallOrder[0]).toBeLessThan(
      instance.unmount.mock.invocationCallOrder[0]
    );
  });

  it('clears the live composer frame before unmounting for a modal', () => {
    renderer.start();
    const instance = (renderer as any).instance as {
      clear: ReturnType<typeof vi.fn>;
      unmount: ReturnType<typeof vi.fn>;
    };

    renderer.pause();

    expect(instance.clear).toHaveBeenCalledTimes(1);
    expect(instance.clear.mock.invocationCallOrder[0]).toBeLessThan(
      instance.unmount.mock.invocationCallOrder[0]
    );
  });

  it('should accept input after a working turn completes', async () => {
    renderer.start();
    expect(renderer.isRunning()).toBe(true);

    // Simulate the start of a model turn
    renderer.setWorking(true, 'Gathering context...');
    expect(renderer.getState().isWorking).toBe(true);

    // Simulate the end of a model turn
    renderer.setWorking(false);
    expect(renderer.getState().isWorking).toBe(false);

    // After setWorking(false), the renderer should still be running
    expect(renderer.isRunning()).toBe(true);
  });

  it('should survive multiple pause/resume cycles', async () => {
    renderer.start();

    for (let i = 0; i < 3; i++) {
      renderer.pause();
      await renderer.resume();
      expect(renderer.isRunning()).toBe(true);
      expect(rawMode).toBe(true);
    }
  });

  it('resolves task list placement again when a settings modal remounts the composer', async () => {
    const placement = { current: 'above-composer' as const | 'up' };
    renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      taskListPositionProvider: () => placement.current,
    });

    renderer.start();
    expect(lastRenderedTaskListPositionProvider()?.()).toBe('above-composer');

    renderer.pause();
    placement.current = 'up';
    await renderer.resume();

    expect(lastRenderedTaskListPositionProvider()?.()).toBe('up');
  });

  it('passes a live task list placement provider without requiring a remount', () => {
    const placement = { current: 'above-composer' as const | 'up' };
    const taskListPositionProvider = () => placement.current;
    renderer = new InkRenderer({
      onInstruction: () => {},
      onEscape: () => {},
      onCtrlC: () => {},
      taskListPositionProvider,
    });

    renderer.start();
    const mountedProvider = lastRenderedTaskListPositionProvider();
    expect(mountedProvider).toBe(taskListPositionProvider);
    expect(mountedProvider?.()).toBe('above-composer');

    placement.current = 'up';

    expect(mountedProvider?.()).toBe('up');
  });

  it('replays preserved chat messages after a modal while dropping legacy duplicate arrays', async () => {
    // Regression for: every modal cycle (/theme, /model, /settings, etc.)
    // unmounts and remounts Ink. Unmounting removes the primary-screen frame,
    // so the canonical chatMessages transcript must be replayed by the fresh
    // Ink instance. Legacy userMessages/toolOutputs mirror those entries and
    // must remain empty to avoid rendering a second copy.
    //
    // resume() therefore preserves canonical history at offset zero while
    // clearing only the legacy arrays.
    renderer.start();

    renderer.addUserMessage('first prompt');
    renderer.addUserMessage('second prompt');
    renderer.addAssistantMessage('assistant response');
    renderer.addToolOutput({ tool: 'shell', success: true, output: 'ok' });

    expect(renderer.getState().userMessages).toEqual(['first prompt', 'second prompt']);
    expect(renderer.getState().toolOutputs.length).toBe(1);
    const chatMessages = renderer.getState().chatMessages;

    renderer.pause();
    await renderer.resume();

    expect(renderer.getState().chatMessages).toEqual(chatMessages);
    expect(renderer.getState().staticChatMessageOffset).toBe(0);
    expect(renderer.getState().userMessages).toEqual([]);
    expect(renderer.getState().toolOutputs).toEqual([]);

    // Subsequent updates after resume must still work — the renderer is
    // not "frozen", it just starts fresh w.r.t. Static history.
    renderer.addUserMessage('post-modal prompt');
    expect(renderer.getState().userMessages).toEqual(['post-modal prompt']);
  });

  it('preserves the renderer-owned current input when pausing during submit', () => {
    renderer.start();

    (renderer as any).state = {
      ...renderer.getState(),
      currentInput: '',
    };
    (renderer as any).wrapperRef.current = {
      updateState: vi.fn(),
      getState: () => ({
        ...renderer.getState(),
        currentInput: '/model',
      }),
    };

    renderer.pause();

    expect(renderer.getState().currentInput).toBe('');
  });

  it('preserves the renderer-owned queue when pausing after dequeue', () => {
    renderer.start();

    (renderer as any).state = {
      ...renderer.getState(),
      queuedInstructions: [],
    };
    (renderer as any).wrapperRef.current = {
      updateState: vi.fn(),
      getState: () => ({
        ...renderer.getState(),
        queuedInstructions: ['/model'],
      }),
    };

    renderer.pause();

    expect(renderer.getState().queuedInstructions).toEqual([]);
  });

  it('preserves queue identities when pausing before the Ink wrapper catches up', () => {
    renderer.start();
    renderer.addQueuedInstruction('selected message');
    const canonicalSequences = renderer.getState().queuedInstructionSequences;
    (renderer as any).wrapperRef.current = {
      updateState: vi.fn(),
      getState: () => ({
        ...renderer.getState(),
        queuedInstructionSequences: [999],
      }),
    };

    renderer.pause();

    expect(renderer.getState().queuedInstructionSequences).toEqual(canonicalSequences);
  });

});

describe('full-screen renderer lifecycle', () => {
  async function withInteractiveTerminal(run: (writes: string[]) => Promise<void>): Promise<void> {
    const saved = (['isTTY', 'columns', 'rows'] as const).map(name => [name, Object.getOwnPropertyDescriptor(process.stdout, name)] as const);
    const inputDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const term = process.env.TERM;
    const writes: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { writes.push(String(chunk)); return true; }) as typeof process.stdout.write);
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 120 });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 40 });
    process.env.TERM = 'xterm-256color';
    try {
      await run(writes);
    } finally {
      write.mockRestore();
      if (inputDescriptor) Object.defineProperty(process.stdin, 'isTTY', inputDescriptor); else Reflect.deleteProperty(process.stdin, 'isTTY');
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(process.stdout, name, descriptor); else Reflect.deleteProperty(process.stdout, name);
      }
      if (term === undefined) delete process.env.TERM; else process.env.TERM = term;
    }
  }

  const resizeTo = (columns: number, rows: number) => {
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: rows });
    process.stdout.emit('resize');
  };

  it('resets the full-screen origin inside the next synchronized paint after resize', async () => {
    await withInteractiveTerminal(async writes => {
      const renderer = new InkRenderer({ fullScreenMode: true, onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {} });
      try {
        renderer.start();
        await Promise.resolve();
        writes.length = 0;
        resizeTo(120, 40);
        expect(writes.filter(text => text.includes('\x1b[2J\x1b[H'))).toHaveLength(0);
        resizeTo(80, 40);
        resizeTo(80, 24);
        await Promise.resolve();
        expect(writes).toHaveLength(0);
        process.stdout.write('\x1b[?25l');
        await Promise.resolve();
        expect(writes.join('')).not.toContain('\x1b[2J\x1b[H');
        writes.length = 0;
        process.stdout.write('\x1b[?2026h');
        await Promise.resolve();
        process.stdout.write('\x1b[?25l');
        expect(writes.join('')).not.toContain('\x1b[2J\x1b[H');
        process.stdout.write('resized frame');
        process.stdout.write('\x1b[?2026l');
        await Promise.resolve();
        const frame = writes.join('');
        expect(frame).not.toMatch(/\x1b\[(?:[023])?J/u);
        expect(frame).toContain('\x1b[1;1H\x1b[2K');
        expect(writes).toHaveLength(1);
        // The whole synchronized frame is prepared at once, so the reset precedes Ink's hide-caret escape.
        expect(writes[0]).toContain('\x1b[H\x1b[?25lresized frame');
        expect(frame.indexOf('\x1b[?2026h')).toBeLessThan(frame.indexOf('\x1b[1;1H\x1b[2K'));
        expect(frame.indexOf('resized frame')).toBeLessThan(frame.lastIndexOf('\x1b[?2026l'));
        writes.length = 0;
        process.stdout.write('\x1b[?2026h');
        process.stdout.write('same viewport');
        process.stdout.write('\x1b[?2026l');
        await Promise.resolve();
        expect(writes.join('')).not.toContain('\x1b[2J\x1b[H');
        await renderer.stop();
        writes.length = 0;
        resizeTo(100, 30);
        expect(writes).toHaveLength(0);
      } finally {
        await renderer.stop();
      }
    });
  });

  it('leaves inline terminal resizes to Ink', async () => {
    await withInteractiveTerminal(async writes => {
      const renderer = new InkRenderer({ fullScreenMode: false, onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {} });
      try {
        renderer.start();
        writes.length = 0;
        resizeTo(80, 24);
        expect(writes.some(text => text.includes('\x1b[2J'))).toBe(false);
      } finally {
        await renderer.stop();
      }
    });
  });

  it.each(['normal', 'mount failure', 'clear failure'])('restores screen ownership on %s', async (scenario) => {
    const inputDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const outputDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    const term = process.env.TERM;
    const writes: string[] = [];
    const before = process.listenerCount('exit');
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { writes.push(String(chunk)); return true; }) as typeof process.stdout.write);
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    process.env.TERM = 'xterm-256color';
    const fakeTimers = scenario === 'mount failure';
    if (fakeTimers) vi.useFakeTimers();
    const timerBaseline = fakeTimers ? vi.getTimerCount() : undefined;
    const renderer = new InkRenderer({ fullScreenMode: true, onInstruction: () => {}, onEscape: () => {}, onCtrlC: () => {} });
    try {
      if (scenario === 'mount failure') {
        vi.mocked(renderInk).mockImplementationOnce(() => { throw new Error('mount failed'); });
        expect(() => renderer.start()).toThrow('mount failed');
        await renderer.stop();
      } else {
        renderer.start();
        const { prepareModalRender, cleanupModalRender } = await import('../../../src/ui/ink/components/Modal.js');
        renderer.pause(); prepareModalRender(); cleanupModalRender(); await renderer.resume();
        expect(writes.filter(text => text.includes('?1049h'))).toHaveLength(1);
        expect(writes.some(text => text.includes('?1049l'))).toBe(false);
        if (scenario === 'clear failure') {
          const instance = vi.mocked(renderInk).mock.results.at(-1)?.value as { clear: ReturnType<typeof vi.fn> };
          instance.clear.mockImplementationOnce(() => { throw new Error('clear failed'); });
          await expect(renderer.stop()).rejects.toThrow('clear failed');
        } else await renderer.stop();
      }
      expect(writes.filter(text => text.includes('?1049l'))).toHaveLength(1);
      expect(writes.join('').split('\x1b[>1u')).toHaveLength(2);
      expect(writes.join('').split('\x1b[<u')).toHaveLength(2);
      if (timerBaseline !== undefined) expect(vi.getTimerCount()).toBe(timerBaseline);
      expect(process.listenerCount('exit')).toBe(before);
    } finally {
      await renderer.stop(); write.mockRestore();
      if (fakeTimers) vi.useRealTimers();
      for (const [stream, descriptor] of [[process.stdin, inputDescriptor], [process.stdout, outputDescriptor]] as const) {
        if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
        else Reflect.deleteProperty(stream, 'isTTY');
      }
      if (term === undefined) delete process.env.TERM; else process.env.TERM = term;
    }
  });
});
