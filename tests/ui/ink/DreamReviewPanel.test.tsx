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
  it('renders header, shortcut hints, confidence badges, file:line anchors, short commitSha, and preview', () => {
    const { lastFrame } = renderPanel();
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('✦ Dream Review');
    expect(output).toContain('2 ideas awaiting review');
    expect(output).toContain('[↑/↓] select · [a] act · [k] keep · [d] dismiss · [Esc] close');

    expect(output).toContain('[high]');
    expect(output).toContain('[medium]');
    expect(output).toContain('@ src/core/gitStatus.ts:42');
    expect(output).toContain('@ src/network/registry.ts:108, src/network/retry.ts');
    expect(output).toContain('abc1234');
    expect(output).toContain('9876543');

    expect(output).toContain('Selected Insight');
    expect(output).toContain('ID: dream-1');
    expect(output).toContain('Cache git status calls during rapid refresh ticks to avoid redundant spawns.');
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
    expect(secondFrame).toContain('ID: dream-2');
    expect(secondFrame).toContain('commit 9876543');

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
});
