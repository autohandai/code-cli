/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { FullScreenTranscript, type FullScreenMessage } from '../../../src/ui/ink/fullScreenTranscript.js';
import { initTheme } from '../../../src/ui/theme/index.js';

function makeTranscript(lineCount: number, viewportHeight = 8): FullScreenTranscript {
  const transcript = new FullScreenTranscript();
  const messages: FullScreenMessage[] = Array.from({ length: lineCount }, (_, index) => ({
    id: `m-${index}`,
    role: 'assistant',
    content: `Line ${String(index + 1).padStart(2, '0')} payload`,
  }));
  transcript.update(messages, 80, initTheme('dark'));
  transcript.view(viewportHeight);
  return transcript;
}

describe('FullScreenTranscript drag auto-scroll and selection', () => {
  it('computes edgeScrollStep for inside, above top, and below bottom rows', () => {
    const transcript = makeTranscript(30, 10);
    expect(transcript.edgeScrollStep(0)).toBe(0);
    expect(transcript.edgeScrollStep(5)).toBe(0);
    expect(transcript.edgeScrollStep(9)).toBe(0);

    expect(transcript.edgeScrollStep(-1)).toBe(-1);
    expect(transcript.edgeScrollStep(-4)).toBe(-2);
    expect(transcript.edgeScrollStep(-20)).toBe(-6);

    expect(transcript.edgeScrollStep(10)).toBe(1);
    expect(transcript.edgeScrollStep(13)).toBe(2);
    expect(transcript.edgeScrollStep(30)).toBe(6);
  });

  it('extends selection continuously while scrolling upward across off-screen history', () => {
    const transcript = makeTranscript(30, 6);
    // Start at bottom of history and begin selection on the last visible row
    transcript.beginSelection(5, 16);
    expect(transcript.scrollAndExtendSelection(-3, 0, 0)).toBe(true);
    expect(transcript.scrollAndExtendSelection(-3, 0, 0)).toBe(true);

    const selected = transcript.getSelectedText();
    expect(selected).not.toBeNull();
    const lines = selected!.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(transcript.hasSelection).toBe(true);
  });

  it('extends selection downward when wheeling or dragging past the bottom edge', () => {
    const transcript = makeTranscript(30, 6);
    transcript.scroll(-100);
    transcript.view(6);

    transcript.beginSelection(0, 0);
    expect(transcript.scrollAndExtendSelection(4, 5, 20)).toBe(true);
    expect(transcript.scrollAndExtendSelection(4, 5, 20)).toBe(true);

    const selected = transcript.endSelection();
    expect(selected).not.toBeNull();
    expect(selected).toContain('Line 01 payload');
    // Highlight remains active after release so right-click can act on it
    expect(transcript.hasSelection).toBe(true);
    expect(transcript.copiedSelection).toBe(true);
    expect(transcript.getSelectedText()).toBe(selected);
  });

  it('clears highlight cleanly when clearSelection is called', () => {
    const transcript = makeTranscript(12, 6);
    transcript.beginSelection(0, 0);
    transcript.extendSelection(2, 10);
    expect(transcript.endSelection()).not.toBeNull();
    expect(transcript.hasSelection).toBe(true);

    transcript.clearSelection();
    expect(transcript.hasSelection).toBe(false);
    expect(transcript.copiedSelection).toBe(false);
    expect(transcript.getSelectedText()).toBeNull();
  });
});
