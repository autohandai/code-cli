/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import {
  DreamReviewPanel,
  normalizeDreamReviewAction,
  type DreamReviewPanelProps,
} from '../../../src/ui/ink/DreamReviewPanel.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import type { DreamReviewEntry } from '../../../src/core/dream/types.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*[a-zA-Z]/g, '');
}

function createEntries(): DreamReviewEntry[] {
  return [
    {
      id: 'dream-1',
      content: 'Cache git status calls during rapid refresh ticks to avoid redundant spawns.',
      tags: ['dream', 'perf'],
      anchors: [{ file: 'src/core/gitStatus.ts', line: 42 }],
      commitSha: 'abc1234deadbeef',
      confidence: 'high',
      stale: false,
      createdAt: '2026-12-16T09:00:00.000Z',
      updatedAt: '2026-12-16T09:00:00.000Z',
    },
    {
      id: 'dream-2',
      content: 'Add retry backoff around flaky registry fetch calls when offline.',
      tags: ['dream', 'resilience'],
      anchors: [
        { file: 'src/network/registry.ts', line: 108 },
        { file: 'src/network/retry.ts' },
      ],
      commitSha: '9876543210fedcba',
      confidence: 'medium',
      stale: false,
      createdAt: '2026-12-16T09:15:00.000Z',
      updatedAt: '2026-12-16T09:15:00.000Z',
    },
  ];
}

function renderPanel(props: Partial<DreamReviewPanelProps> = {}) {
  const onAct = props.onAct ?? vi.fn();
  const onKeep = props.onKeep ?? vi.fn();
  const onDismiss = props.onDismiss ?? vi.fn();
  const onClose = props.onClose ?? vi.fn();
  const onCtrlC = props.onCtrlC ?? vi.fn();
  const entries = props.entries ?? createEntries();

  const instance = render(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(DreamReviewPanel, {
        entries,
        onAct,
        onKeep,
        onDismiss,
        onClose,
        onCtrlC,
        terminalRows: 24,
        terminalColumns: 100,
        ...props,
      }),
    ),
  );

  return { ...instance, onAct, onKeep, onDismiss, onClose, onCtrlC, entries };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('DreamReviewPanel', () => {
  it('renders framed header, styled action footer, confidence indicators, evidence, short commitSha, and filtered tags', () => {
    const { lastFrame } = renderPanel();
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('✦ Dream Review');
    expect(output).toContain('2 ideas awaiting review');
    expect(output).toContain('1/2');
    expect(output).toContain('[Enter/a] Act now · [k] Keep in memory · [d] Dismiss · [↑/↓] Select · [q/Esc] Close');

    expect(output).toContain('●');
    expect(output).toContain('◐');
    expect(output).toContain('gitStatus.ts');
    expect(output).toContain('registry.ts +1');

    expect(output).toContain('Selected Insight');
    expect(output).toContain('[high]');
    expect(output).toContain('commit abc1234');
    expect(output).toContain('ID: dream-1');
    expect(output).toContain('Evidence');
    expect(output).toContain('@ src/core/gitStatus.ts:42');
    expect(output).toContain('#perf');
    expect(output).not.toContain('#dream');
    const unwrapped = output.replace(/[│]/g, ' ').replace(/\s+/g, ' ');
    expect(unwrapped).toContain('Cache git status calls during rapid refresh ticks to avoid redundant spawns.');
  });

  it('navigates entries with Up/Down arrows and invokes onAct, onKeep, onDismiss on selected entry', async () => {
    const { lastFrame, stdin, onAct, onKeep, onDismiss, entries } = renderPanel();
    await wait(20);

    // Act on first entry
    stdin.write('a');
    await wait(20);
    expect(onAct).toHaveBeenCalledTimes(1);
    expect(onAct).toHaveBeenCalledWith(entries[0]);

    // Move down to second entry
    stdin.write('\u001B[B');
    await wait(20);
    const secondFrame = stripAnsi(lastFrame() ?? '');
    expect(secondFrame).toContain('2/2');
    expect(secondFrame).toContain('[medium]');
    expect(secondFrame).toContain('ID: dream-2');
    expect(secondFrame).toContain('commit 9876543');
    expect(secondFrame).toContain('Evidence');
    expect(secondFrame).toContain('@ src/network/registry.ts:108');
    expect(secondFrame).toContain('@ src/network/retry.ts');
    expect(secondFrame).toContain('#resilience');
    expect(secondFrame).not.toContain('#dream');

    // Keep second entry
    stdin.write('k');
    await wait(20);
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onKeep).toHaveBeenCalledWith(entries[1]);

    // Dismiss second entry
    stdin.write('d');
    await wait(20);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(entries[1]);

    // Move back up to first entry
    stdin.write('\u001B[A');
    await wait(20);
    expect(stripAnsi(lastFrame() ?? '')).toContain('ID: dream-1');
  });

  it('closes panel on Esc and forwards Ctrl+C', async () => {
    const { stdin, onClose, onCtrlC } = renderPanel();
    await wait(20);

    stdin.write('\u001B');
    await wait(20);
    expect(onClose).toHaveBeenCalledTimes(1);

    stdin.write('\u0003');
    await wait(20);
    expect(onCtrlC).toHaveBeenCalledTimes(1);
  });

  it('renders empty state when all insights are reviewed and closes on Esc', async () => {
    const { lastFrame, stdin, onAct, onKeep, onDismiss, onClose } = renderPanel({
      entries: [],
    });
    await wait(20);

    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('✦ Dream Review');
    expect(output).toContain('0 ideas awaiting review');
    expect(output).toContain('All dream insights reviewed. Press Esc to close.');

    stdin.write('a');
    stdin.write('k');
    stdin.write('d');
    await wait(20);
    expect(onAct).not.toHaveBeenCalled();
    expect(onKeep).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();

    stdin.write('\u001B');
    await wait(20);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders side-by-side split-pane with separate Evidence rows on wide terminals (>= 100 cols)', () => {
    const entries = createEntries();
    const { lastFrame } = renderPanel({
      entries: [entries[1], entries[0]],
      terminalColumns: 120,
    });
    const output = stripAnsi(lastFrame() ?? '');
    const lines = output.split('\n');

    // Outer rounded frame and split-pane Queue + Detail side by side
    expect(lines.some((line) => line.startsWith('╭') && line.endsWith('╮'))).toBe(true);
    expect(lines.some((line) => line.includes('Queue') && line.includes('╭'))).toBe(true);

    // Evidence block lists each anchor on its own row
    const evidenceIdx = lines.findIndex((line) => line.includes('Evidence'));
    expect(evidenceIdx).toBeGreaterThan(-1);
    expect(lines[evidenceIdx + 1]).toContain('@ src/network/registry.ts:108');
    expect(lines[evidenceIdx + 2]).toContain('@ src/network/retry.ts');
  });

  it('renders stacked cards cleanly on narrow terminals (< 100 cols)', () => {
    const { lastFrame } = renderPanel({ terminalColumns: 80 });
    const output = stripAnsi(lastFrame() ?? '');
    const lines = output.split('\n');

    // No side-by-side Queue header in stacked mode
    expect(lines.some((line) => line.includes('Queue') && line.includes('╭'))).toBe(false);
    expect(output).toContain('✦ Dream Review');
    expect(output).toContain('Selected Insight');
    expect(output).toContain('Evidence');
    expect(output).toContain('@ src/core/gitStatus.ts:42');
    expect(output).toContain('[Enter/a] Act now');
  });

  it('normalizes Kitty CSI-u, SS3 arrows, raw ESC, Enter, and q shortcuts across terminals', () => {
    const emptyKey = {
      upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
      pageDown: false, pageUp: false, home: false, end: false,
      return: false, escape: false, ctrl: false, shift: false, tab: false,
      backspace: false, delete: false, meta: false, super: false, hyper: false,
      capsLock: false, numLock: false,
    };
    expect(normalizeDreamReviewAction('\x1b[97u', emptyKey)).toBe('act');
    expect(normalizeDreamReviewAction('\x1b[107u', emptyKey)).toBe('keep');
    expect(normalizeDreamReviewAction('\x1b[100u', emptyKey)).toBe('dismiss');
    expect(normalizeDreamReviewAction('\x1b[113u', emptyKey)).toBe('close');
    expect(normalizeDreamReviewAction('\x1b[27u', emptyKey)).toBe('close');
    expect(normalizeDreamReviewAction('\x1b[13u', emptyKey)).toBe('act');
    expect(normalizeDreamReviewAction('\x1b[97;1:3u', emptyKey)).toBeNull();
    expect(normalizeDreamReviewAction('\x1bOA', emptyKey)).toBe('prev');
    expect(normalizeDreamReviewAction('\x1bOB', emptyKey)).toBe('next');
    expect(normalizeDreamReviewAction('\x1b', emptyKey)).toBe('close');
    expect(normalizeDreamReviewAction('\x03', emptyKey)).toBe('ctrl-c');
    expect(normalizeDreamReviewAction('q', emptyKey)).toBe('close');
    expect(normalizeDreamReviewAction('\r', emptyKey)).toBe('act');
  });
});
