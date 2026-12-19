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
  HistorySearchPanel,
  filterHistoryEntries,
  fuzzyScoreHistoryEntry,
} from '../../../src/ui/ink/HistorySearchPanel.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

function renderPanel(props: Partial<React.ComponentProps<typeof HistorySearchPanel>> = {}) {
  const onSelect = props.onSelect ?? vi.fn();
  const onClose = props.onClose ?? vi.fn();
  const onCtrlC = props.onCtrlC ?? vi.fn();
  const instance = render(
    <ThemeProvider>
      <HistorySearchPanel
        entries={
          props.entries ?? [
            'git status',
            'npm run build',
            'fix auth middleware bug',
            'refactor history search panel',
            'git status',
          ]
        }
        initialQuery={props.initialQuery}
        interactive={props.interactive ?? true}
        terminalColumns={props.terminalColumns ?? 80}
        terminalRows={props.terminalRows ?? 24}
        onSelect={onSelect}
        onClose={onClose}
        onCtrlC={onCtrlC}
      />
    </ThemeProvider>,
  );
  return { ...instance, onSelect, onClose, onCtrlC };
}

describe('fuzzyScoreHistoryEntry', () => {
  it('ranks case-insensitive substring matches higher than subsequence matches', () => {
    const substringScore = fuzzyScoreHistoryEntry('auth', 'fix AUTH middleware');
    const subsequenceScore = fuzzyScoreHistoryEntry('auth', 'apply updates to helpers');
    expect(substringScore).toBeGreaterThan(0);
    expect(subsequenceScore).toBeGreaterThan(0);
    expect(substringScore).toBeGreaterThan(subsequenceScore);
  });

  it('returns -1 when query does not match and 0 for empty query', () => {
    expect(fuzzyScoreHistoryEntry('xyz', 'fix auth middleware')).toBe(-1);
    expect(fuzzyScoreHistoryEntry('', 'anything')).toBe(0);
    expect(fuzzyScoreHistoryEntry('   ', 'anything')).toBe(0);
  });
});

describe('filterHistoryEntries', () => {
  it('returns most recent entries first and deduplicates repeated entries', () => {
    const entries = ['first', 'second', 'third', 'first', '  ', ''];
    expect(filterHistoryEntries(entries, '')).toEqual(['first', 'third', 'second']);
  });

  it('orders matching entries by fuzzy score with recency tie-breaker', () => {
    const entries = [
      'apply updates to helpers', // subsequence for "auth"
      'fix auth middleware', // substring for "auth"
      'auth check', // prefix substring for "auth"
    ];
    expect(filterHistoryEntries(entries, 'auth')).toEqual([
      'auth check',
      'fix auth middleware',
      'apply updates to helpers',
    ]);
  });
});

describe('HistorySearchPanel', () => {
  it('renders deduplicated most-recent-first entries and selects the active item on Enter', async () => {
    const onSelect = vi.fn();
    const { lastFrame, stdin, unmount } = renderPanel({ onSelect });
    const frame = lastFrame() ?? '';

    expect(frame).toContain('History Search');
    expect(frame).toContain('1/4');
    expect(frame).toContain('git status');
    expect(frame).toContain('refactor history search panel');

    stdin.write('\r');
    await flush();
    expect(onSelect).toHaveBeenCalledWith('git status');
    unmount();
  });

  it('filters entries as user types, supports backspace, and ignores SGR mouse & cursor position reports', async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame, unmount } = renderPanel({ onSelect });

    // Mouse and cursor position reports must not pollute the query
    stdin.write('\x1b[<0;12;6M');
    stdin.write('\x1b[12;40R');
    stdin.write('auth');
    await flush();

    expect(lastFrame()).toContain('› auth');
    expect(lastFrame()).toContain('fix auth middleware bug');
    expect(lastFrame()).toContain('1/1');

    // Backspace deletes last char and still matches
    stdin.write('\x7f');
    await flush();
    expect(lastFrame()).toContain('› aut');

    stdin.write('\r');
    await flush();
    expect(onSelect).toHaveBeenCalledWith('fix auth middleware bug');
    unmount();
  });

  it('navigates with CSI and SS3 arrow keys and cycles matches with Ctrl+R', async () => {
    const onSelect = vi.fn();
    const { stdin, unmount } = renderPanel({ onSelect });
    // Deduplicated order (most recent first):
    // 0: 'git status'
    // 1: 'refactor history search panel'
    // 2: 'fix auth middleware bug'
    // 3: 'npm run build'

    stdin.write('\x1bOB'); // SS3 Down -> 1
    await flush();
    stdin.write('\x12'); // Ctrl+R -> 2
    await flush();
    stdin.write('\x1b[B'); // CSI Down -> 3
    await flush();
    stdin.write('\x1bOA'); // SS3 Up -> 2
    await flush();
    stdin.write('\r');
    await flush();

    expect(onSelect).toHaveBeenCalledWith('fix auth middleware bug');
    unmount();
  });

  it('closes on Esc and Kitty CSI-u Esc and invokes onCtrlC on Ctrl+C', async () => {
    const onClose = vi.fn();
    const onCtrlC = vi.fn();
    const { stdin, unmount } = renderPanel({ onClose, onCtrlC });

    stdin.write('\x1b');
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);

    stdin.write('\x1b[27u');
    await flush();
    expect(onClose).toHaveBeenCalledTimes(2);

    stdin.write('\x03');
    await flush();
    expect(onCtrlC).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('shows empty state when no entries match and does not call onSelect on Enter', async () => {
    const onSelect = vi.fn();
    const { stdin, lastFrame, unmount } = renderPanel({
      initialQuery: 'zzzz-no-match',
      onSelect,
    });

    expect(lastFrame()).toContain('No matching history entries');
    expect(lastFrame()).toContain('0 matches');

    stdin.write('\r');
    await flush();
    expect(onSelect).not.toHaveBeenCalled();
    unmount();
  });
});
