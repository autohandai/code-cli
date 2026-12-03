/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Ink enables raw mode in an effect that runs after the first paint. Keys typed in that
 * window are cooked by the terminal: they echo, and Enter arrives as "\n" (Ctrl+J), which
 * the composer inserts as a newline instead of submitting.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('ink', () => ({
  render: vi.fn(() => {
    calls.push('render');
    return { unmount: vi.fn(), rerender: vi.fn(), clear: vi.fn(), waitUntilExit: vi.fn(async () => undefined) };
  }),
  Box: (() => null) as unknown,
  Text: (() => null) as unknown,
  useInput: vi.fn(),
  usePaste: vi.fn(),
  useApp: vi.fn(() => ({ exit: vi.fn() })),
  useStdin: vi.fn(() => ({ isStdin: true, isStdout: true })),
  Newline: (() => null) as unknown,
  Static: (() => null) as unknown,
  Transform: (() => null) as unknown,
  measureElement: vi.fn(),
}));

vi.mock('../../../src/ui/rawMode.js', () => ({
  safeSetRawMode: (_input: unknown, mode: boolean) => { calls.push(`raw:${mode}`); return true; },
}));

import { InkRenderer } from '../../../src/ui/ink/InkRenderer.js';

describe('InkRenderer raw mode on start', () => {
  const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

  afterEach(() => {
    calls.length = 0;
    if (stdinTTY) Object.defineProperty(process.stdin, 'isTTY', stdinTTY); else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY); else Reflect.deleteProperty(process.stdout, 'isTTY');
  });

  it('puts the terminal in raw mode before the first composer paint', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
    const renderer = new InkRenderer({ onInstruction: vi.fn(), onEscape: vi.fn(), onCtrlC: vi.fn(), fullScreenMode: false });
    try {
      renderer.start();
      expect(calls.indexOf('raw:true')).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf('raw:true')).toBeLessThan(calls.indexOf('render'));
    } finally {
      await renderer.stop();
    }
  });

  it('gives the terminal back in cooked mode when the composer fails to mount', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
    const { render } = await import('ink');
    vi.mocked(render).mockImplementationOnce(() => { throw new Error('mount failed'); });
    const renderer = new InkRenderer({ onInstruction: vi.fn(), onEscape: vi.fn(), onCtrlC: vi.fn(), fullScreenMode: false });
    expect(() => renderer.start()).toThrow('mount failed');
    expect(calls.filter(call => call.startsWith('raw:'))).toEqual(['raw:true', 'raw:false']);
  });
});
