/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import {
  DREAM_FRAME_INTERVAL_MS,
  DREAM_SKY_FRAMES,
  DreamScreensaver,
  type DreamScreensaverProps,
} from '../../../src/ui/ink/DreamScreensaver.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import { renderAutohandLogo } from '../../../src/utils/asciiArt.js';

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*[a-zA-Z]/g, '');
}

function renderScreensaver(props: DreamScreensaverProps = {}) {
  return render(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(DreamScreensaver, {
        terminalColumns: 80,
        terminalRows: 24,
        ...props,
      }),
    ),
  );
}

const originalReducedMotion = process.env.AUTOHAND_REDUCED_MOTION;
const originalTerm = process.env.TERM;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalReducedMotion === undefined) {
    delete process.env.AUTOHAND_REDUCED_MOTION;
  } else {
    process.env.AUTOHAND_REDUCED_MOTION = originalReducedMotion;
  }
  if (originalTerm === undefined) {
    delete process.env.TERM;
  } else {
    process.env.TERM = originalTerm;
  }
});

describe('DreamScreensaver', () => {
  it('renders official Autohand ASCII logo, dreaming caption, active lens labels, saved count, and wake hint', () => {
    const { lastFrame } = renderScreensaver({
      activeLenses: ['change', 'user-learning', 'health'],
      savedCount: 3,
      animate: false,
      terminalColumns: 80,
      terminalRows: 24,
    });

    const output = stripAnsi(lastFrame() ?? '');
    const expectedLogo = renderAutohandLogo({
      columns: 68,
      rows: 16,
      includeWordmark: false,
      frame: 0,
    });

    for (const line of expectedLogo.split('\n').filter((l) => l.trim().length > 0)) {
      expect(output).toContain(line.trim());
    }

    expect(output).toContain(DREAM_SKY_FRAMES[0].stars);
    expect(output).toContain(DREAM_SKY_FRAMES[0].bubbles.trim());
    expect(output).toContain('autohand code is dreaming…');
    expect(output).toContain('Change · User Learning · Repo Health');
    expect(output).toContain('3 insights saved so far');
    expect(output).toContain('Start typing or press any key to wake · /dream off to disable');
  });

  it('uses singular label for 1 saved insight and omits saved count when 0', () => {
    const one = renderScreensaver({ savedCount: 1, animate: false });
    expect(stripAnsi(one.lastFrame() ?? '')).toContain('1 insight saved so far');
    one.unmount();

    const zero = renderScreensaver({ savedCount: 0, animate: false });
    expect(stripAnsi(zero.lastFrame() ?? '')).not.toContain('saved so far');
  });

  it('advances sky animation frames every 450ms and clears all timers on unmount', async () => {
    vi.useFakeTimers();
    delete process.env.AUTOHAND_REDUCED_MOTION;
    process.env.TERM = 'xterm-256color';

    const { lastFrame, unmount } = renderScreensaver({
      animate: true,
      terminalColumns: 80,
      terminalRows: 24,
    });

    // Flush React's initial useEffect scheduling
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[0].stars);

    await vi.advanceTimersByTimeAsync(DREAM_FRAME_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[1].stars);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[1].bubbles.trim());

    await vi.advanceTimersByTimeAsync(DREAM_FRAME_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[2].stars);

    await vi.advanceTimersByTimeAsync(DREAM_FRAME_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[3].stars);

    await vi.advanceTimersByTimeAsync(DREAM_FRAME_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(stripAnsi(lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[0].stars);

    unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('creates zero timers when animate is false', async () => {
    vi.useFakeTimers();

    const { lastFrame } = renderScreensaver({
      animate: false,
      activeLenses: ['change'],
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain(DREAM_SKY_FRAMES[0].stars);
    expect(output).toContain('autohand code is dreaming…');
  });

  it('respects AUTOHAND_REDUCED_MOTION=1 and TERM=dumb with zero timers', async () => {
    vi.useFakeTimers();

    process.env.AUTOHAND_REDUCED_MOTION = '1';
    const reduced = renderScreensaver({ animate: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(stripAnsi(reduced.lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[0].stars);
    reduced.unmount();
    await vi.advanceTimersByTimeAsync(0);

    delete process.env.AUTOHAND_REDUCED_MOTION;
    process.env.TERM = 'dumb';
    const dumb = renderScreensaver({ animate: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(stripAnsi(dumb.lastFrame() ?? '')).toContain(DREAM_SKY_FRAMES[0].stars);
    dumb.unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('animates the Turing Bombe ASCII logo across frames when dreaming', async () => {
    vi.useFakeTimers();
    delete process.env.AUTOHAND_REDUCED_MOTION;
    process.env.TERM = 'xterm-256color';

    const { lastFrame, unmount } = renderScreensaver({
      animate: true,
      isDreaming: true,
      terminalColumns: 80,
      terminalRows: 24,
    });

    await vi.advanceTimersByTimeAsync(0);
    const frame0 = stripAnsi(lastFrame() ?? '');

    await vi.advanceTimersByTimeAsync(DREAM_FRAME_INTERVAL_MS * 2);
    await vi.advanceTimersByTimeAsync(0);
    const frame2 = stripAnsi(lastFrame() ?? '');

    const expectedLogoFrame6 = renderAutohandLogo({
      columns: 68,
      rows: 16,
      includeWordmark: false,
      frame: 6,
    });
    expect(frame2).not.toBe(frame0);
    for (const line of expectedLogoFrame6.split('\n').filter((l) => l.trim().length > 0)) {
      expect(frame2).toContain(line.trim());
    }

    unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renders live activity dialog, discovered insights, and handles r/d/Esc in dialogMode', async () => {
    const onReview = vi.fn();
    const onDreamAgain = vi.fn();
    const onClose = vi.fn();

    const { stdin, lastFrame, unmount } = renderScreensaver({
      animate: false,
      fullScreen: true,
      dialogMode: true,
      isDreaming: false,
      dreamState: 'cooldown',
      savedCount: 2,
      activeLenses: ['change', 'health'],
      activityLog: [
        'Inspecting git diff, recent commits, and repo hotspots…',
        '✓ Completed · 2 insights saved',
      ],
      liveInsights: [
        {
          content: 'Consolidate duplicate panel wiring',
          confidence: 'high',
          anchors: [{ file: 'src/ui/ink/AgentUI.tsx', line: 42 }],
        },
      ],
      onReview,
      onDreamAgain,
      onClose,
      terminalColumns: 96,
      terminalRows: 32,
    });

    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('autohand code finished dreaming');
    expect(output).toContain('Inspecting git diff, recent commits, and repo hotspots');
    expect(output).toContain('Discovered Insights:');
    expect(output).toContain('[high] Consolidate duplicate panel wiring');
    expect(output).toContain('src/ui/ink/AgentUI.tsx:42');
    expect(output).toContain('[r] Review insights · [d] Dream again · [Esc / Enter] Close');

    stdin.write('r');
    await new Promise((r) => setTimeout(r, 20));
    expect(onReview).toHaveBeenCalledTimes(1);

    stdin.write('d');
    await new Promise((r) => setTimeout(r, 20));
    expect(onDreamAgain).toHaveBeenCalledTimes(1);

    stdin.write('\x1b');
    await new Promise((r) => setTimeout(r, 20));
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
  });
});
