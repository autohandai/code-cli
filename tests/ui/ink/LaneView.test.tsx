/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import type { Lane, LaneEvent } from '../../../src/core/lanes/LaneManager.js';
import { LaneView, laneViewLines } from '../../../src/ui/ink/LaneView.js';
import { LanesList } from '../../../src/ui/ink/LanesList.js';
import { AgentUI, createInitialUIState } from '../../../src/ui/ink/AgentUI.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const DOWN = '\u001B[B';
const UP = '\u001B[A';
const ESC = '\u001B';
const ENTER = '\r';

function lane(name: string, overrides: Partial<Lane> = {}): Lane {
  return { id: `id-${name}`, name, description: `Work on ${name}`, agentName: 'implementer', status: 'running', startedAt: 0, ...overrides };
}

let seq = 0;
const event = (kind: LaneEvent['kind'], text: string): LaneEvent => ({ seq: ++seq, at: 0, kind, text });

const EVENTS: LaneEvent[] = [
  event('opened', 'Fix the invisible selection highlight in the theme.'),
  event('thinking', 'Thinking'),
  event('assistant', 'Looking at the theme tokens first.'),
  event('tool', 'read_file'),
  event('tool_result', 'read_file\nexport const selection = "#000";\nline two\nline three\nline four'),
  event('to_main', 'Should the highlight follow the accent colour?'),
  event('to_lane', 'Yes, use the accent colour.'),
  event('instruction', 'Yes, use the accent colour.'),
];

describe('laneViewLines', () => {
  it('turns the lane transcript into readable rows', () => {
    const rows = laneViewLines(EVENTS, 80, 40).map(row => row.text);
    expect(rows).toContain('Task: Fix the invisible selection highlight in the theme.');
    expect(rows).toContain('Looking at the theme tokens first.');
    expect(rows).toContain('⏺ read_file');
    expect(rows).toContain('  ⎿ export const selection = "#000";');
    expect(rows.some(row => row.includes('line four'))).toBe(false);
    expect(rows).toContain('→ main: Should the highlight follow the accent colour?');
    expect(rows).toContain('you → lane: Yes, use the accent colour.');
    expect(rows).toContain('  ⎿ read by the lane');
  });

  it('wraps long text to the width and keeps only the newest rows', () => {
    const long = laneViewLines([event('assistant', 'word '.repeat(60))], 20, 40);
    expect(long.length).toBeGreaterThan(5);
    expect(long.every(row => row.text.length <= 20)).toBe(true);
    const tail = laneViewLines(Array.from({ length: 30 }, (_, index) => event('assistant', `step ${index}`)), 80, 5);
    expect(tail.map(row => row.text)).toEqual(['step 25', 'step 26', 'step 27', 'step 28', 'step 29']);
  });

  it('shows the result of a finished lane and only one "thinking" row in a row', () => {
    const rows = laneViewLines([event('thinking', 'Thinking'), event('settled', 'Lane completed.\nPatched src/theme.ts')], 80, 10);
    expect(rows.map(row => row.text)).toEqual(['… thinking', 'Lane completed.', 'Patched src/theme.ts']);
  });

  it('keeps control characters out of the view', () => {
    const rows = laneViewLines([event('assistant', 'red \u001b[31mtext\u0007')], 80, 10);
    expect(rows[0]?.text).toBe('red text');
  });
});

describe('LaneView', () => {
  it('heads the view with the lane, its state, time and tokens, and how to get back', () => {
    const view = render(<ThemeProvider><LaneView
      view={{ lane: lane('selection-highlight', { totalTokens: 93_100 }), events: EVENTS }}
      width={100} maxRows={20} cancelArmed={false} clock={() => 126_000} /></ThemeProvider>);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('Lane selection-highlight');
    expect(frame).toContain('running');
    expect(frame).toContain('2m 6s');
    expect(frame).toContain('93.1k tokens');
    expect(frame).toContain('Esc back to main');
    expect(frame).toContain('Looking at the theme tokens first.');
  });

  it('asks for a second Ctrl+C before cancelling', () => {
    const view = render(<ThemeProvider><LaneView view={{ lane: lane('fix-it'), events: [] }} width={100} maxRows={10} cancelArmed clock={() => 0} /></ThemeProvider>);
    expect(stripAnsi(view.lastFrame() ?? '')).toContain('Press Ctrl+C again to cancel lane fix-it');
  });

  it('offers no cancel for a finished lane', () => {
    const view = render(<ThemeProvider><LaneView view={{ lane: lane('fix-it', { status: 'completed', finishedAt: 5_000 }), events: [] }} width={100} maxRows={10} cancelArmed={false} clock={() => 0} /></ThemeProvider>);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('completed');
    expect(frame).not.toContain('Ctrl+C cancel');
  });
});

describe('LanesList selection', () => {
  function list(lanes: Lane[], props: Partial<React.ComponentProps<typeof LanesList>> = {}) {
    const view = render(<ThemeProvider><LanesList lanes={lanes} width={90} maxRows={6} clock={() => 126_000} {...props} /></ThemeProvider>);
    return stripAnsi(view.lastFrame() ?? '').split('\n');
  }

  it('marks the focused row and says what Enter does', () => {
    const rows = list([lane('a'), lane('b')], { focusedIndex: 2 });
    expect(rows[2]).toMatch(/^› /);
    expect(rows[2]).toContain('Enter to view');
    expect(rows[1]).not.toContain('Enter');
    expect(list([lane('a')], { focusedIndex: 0, viewingId: 'id-a' })[0]).toContain('Enter for main');
  });

  it('marks the lane in view and counts unread messages', () => {
    const rows = list([lane('a', { unread: 2 }), lane('b')], { viewingId: 'id-b' });
    expect(rows[1]).toContain('2 new');
    expect(rows[2]).toContain('viewing');
  });

  it('keeps a focused lane visible when the list overflows', () => {
    const lanes = Array.from({ length: 9 }, (_, index) => lane(`lane-${index}`, { status: 'completed', finishedAt: index }));
    const rows = list(lanes, { focusedIndex: 1 });
    expect(rows.some(row => row.includes('lane-0'))).toBe(true);
  });
});

describe('selecting and viewing a lane in AgentUI', () => {
  function ui(stateOverrides: Partial<ReturnType<typeof createInitialUIState>> = {}) {
    const onSelectLane = vi.fn();
    const onCancelLane = vi.fn();
    const onEscape = vi.fn();
    const onCtrlC = vi.fn();
    const state = { ...createInitialUIState(), lanes: [lane('alpha'), lane('beta')], ...stateOverrides };
    const view = render(<I18nProvider><ThemeProvider>
      <AgentUI state={state} onInstruction={() => {}} onEscape={onEscape} onCtrlC={onCtrlC}
        onSelectLane={onSelectLane} onCancelLane={onCancelLane} />
    </ThemeProvider></I18nProvider>);
    const frame = () => stripAnsi(view.lastFrame() ?? '');
    return { view, frame, onSelectLane, onCancelLane, onEscape, onCtrlC };
  }

  it('moves into the list with ↓ from an empty composer, steps with arrows and opens a lane with Enter', async () => {
    const h = ui();
    await vi.waitFor(() => expect(h.frame()).toContain('○ alpha'));
    h.view.stdin.write(DOWN);
    await vi.waitFor(() => expect(h.frame()).toMatch(/› ○ alpha.*Enter to view/));
    h.view.stdin.write(DOWN);
    await vi.waitFor(() => expect(h.frame()).toMatch(/› ○ beta.*Enter to view/));
    h.view.stdin.write(UP);
    await vi.waitFor(() => expect(h.frame()).toMatch(/› ○ alpha/));
    h.view.stdin.write(ENTER);
    await vi.waitFor(() => expect(h.onSelectLane).toHaveBeenCalledWith('id-alpha'));
    await vi.waitFor(() => expect(h.frame()).not.toContain('Enter to view'));
  });

  it('leaves the list with Esc without interrupting the turn', async () => {
    const h = ui();
    await vi.waitFor(() => expect(h.frame()).toContain('○ alpha'));
    h.view.stdin.write(DOWN);
    await vi.waitFor(() => expect(h.frame()).toContain('Enter to view'));
    h.view.stdin.write(ESC);
    await vi.waitFor(() => expect(h.frame()).not.toContain('Enter to view'));
    expect(h.onEscape).not.toHaveBeenCalled();
    expect(h.onSelectLane).not.toHaveBeenCalled();
  });

  it('shows the viewed lane above the composer and addresses the composer to it', async () => {
    const viewed = lane('alpha');
    const h = ui({ laneView: { lane: viewed, events: [event('assistant', 'ALPHA_IS_WORKING')] } });
    await vi.waitFor(() => expect(h.frame()).toContain('ALPHA_IS_WORKING'));
    expect(h.frame()).toContain('Lane alpha');
    expect(h.frame()).toContain('→ alpha');
  });

  it('returns to main with Esc while a lane is in view, instead of interrupting', async () => {
    const h = ui({ laneView: { lane: lane('alpha'), events: [] } });
    await vi.waitFor(() => expect(h.frame()).toContain('Lane alpha'));
    h.view.stdin.write(ESC);
    await vi.waitFor(() => expect(h.onSelectLane).toHaveBeenCalledWith(null));
    expect(h.onEscape).not.toHaveBeenCalled();
  });

  it('cancels the viewed lane on the second Ctrl+C and never exits', async () => {
    const h = ui({ laneView: { lane: lane('alpha'), events: [] } });
    await vi.waitFor(() => expect(h.frame()).toContain('Lane alpha'));
    h.view.stdin.write('\u0003');
    await vi.waitFor(() => expect(h.frame()).toContain('Press Ctrl+C again to cancel lane alpha'));
    expect(h.onCancelLane).not.toHaveBeenCalled();
    h.view.stdin.write('\u0003');
    await vi.waitFor(() => expect(h.onCancelLane).toHaveBeenCalledWith('id-alpha'));
    expect(h.onCtrlC).not.toHaveBeenCalled();
  });
});
