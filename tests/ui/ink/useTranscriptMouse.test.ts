/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useTranscriptMouse,
  type TranscriptMouseTarget,
  type UseTranscriptMouseOptions,
  type UseTranscriptMouseResult,
} from '../../../src/ui/ink/hooks/useTranscriptMouse.js';
import { FULL_SCREEN_GUTTER, FULL_SCREEN_HEADER_ROWS } from '../../../src/ui/ink/FullScreenFrame.js';
import { FullScreenTranscript, type FullScreenMessage } from '../../../src/ui/ink/fullScreenTranscript.js';
import type { SgrMouseInput } from '../../../src/ui/ink/mouseInput.js';
import { initTheme } from '../../../src/ui/theme/index.js';

function makeTranscript(lineCount = 30, viewportHeight = 6): FullScreenTranscript {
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

function makeMouse(
  overrides: Partial<SgrMouseInput> & Pick<SgrMouseInput, 'action' | 'button'>,
): SgrMouseInput {
  return {
    row: FULL_SCREEN_HEADER_ROWS + 1,
    column: FULL_SCREEN_GUTTER + 1,
    ...overrides,
  };
}

function renderTranscriptMouseHook(options: UseTranscriptMouseOptions) {
  let latest: UseTranscriptMouseResult | null = null;

  function Harness({ opts }: { opts: UseTranscriptMouseOptions }) {
    latest = useTranscriptMouse(opts);
    return React.createElement(Text, null, 'ok');
  }

  const instance = render(React.createElement(Harness, { opts: options }));
  const getResult = (): UseTranscriptMouseResult => {
    if (!latest) {
      throw new Error('Hook did not render');
    }
    return latest;
  };

  return {
    getResult,
    rerender: (nextOpts: UseTranscriptMouseOptions) =>
      instance.rerender(React.createElement(Harness, { opts: nextOpts })),
    unmount: () => {
      instance.unmount();
      vi.advanceTimersByTime(0);
    },
  };
}

describe('useTranscriptMouse', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('starts auto-scroll interval when dragging past edge and cleans up on release with 0 leaked timers', () => {
    const transcript = makeTranscript(30, 6);
    const onRedraw = vi.fn();
    const onOpenSelectionMenu = vi.fn();
    const onCopySelection = vi.fn();

    expect(vi.getTimerCount()).toBe(0);

    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: transcript,
      onRedraw,
      onOpenSelectionMenu,
      onCopySelection,
    });

    const hook = getResult();

    // Press inside body row 5
    expect(hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 5,
      column: FULL_SCREEN_GUTTER + 1 + 10,
    }))).toBe(true);
    expect(hook.isDraggingRef.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // Drag above top edge (viewRow = -2) -> starts auto-scroll timer
    expect(hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS - 1,
      column: FULL_SCREEN_GUTTER + 1,
    }))).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(180);
    expect(onRedraw).toHaveBeenCalled();

    // Release -> stops interval, copies selected text, resets dragging state
    expect(hook.handlePointer(makeMouse({
      action: 'release',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1,
      column: FULL_SCREEN_GUTTER + 1,
    }))).toBe(true);

    expect(hook.isDraggingRef.current).toBe(false);
    expect(onCopySelection).toHaveBeenCalledTimes(1);
    expect(onCopySelection.mock.calls[0]?.[0]).toContain('Line');
    expect(vi.getTimerCount()).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops auto-scroll interval when dragging back inside body rows', () => {
    const transcript = makeTranscript(30, 6);
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: transcript,
      onRedraw: vi.fn(),
      onOpenSelectionMenu: vi.fn(),
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 4,
    }));
    hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS - 1,
    }));
    expect(vi.getTimerCount()).toBe(1);

    // Drag back inside body (viewRow = 2)
    hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 2,
    }));
    expect(hook.isDraggingRef.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears auto-scroll interval on right-click and opens selection menu when text is selected', () => {
    const transcript = makeTranscript(30, 6);
    const onOpenSelectionMenu = vi.fn();
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: transcript,
      onRedraw: vi.fn(),
      onOpenSelectionMenu,
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 4,
      column: FULL_SCREEN_GUTTER + 1 + 10,
    }));
    hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS - 1,
      column: FULL_SCREEN_GUTTER + 1,
    }));
    expect(vi.getTimerCount()).toBe(1);

    expect(hook.handlePointer(makeMouse({
      action: 'press',
      button: 'right',
    }))).toBe(true);

    expect(vi.getTimerCount()).toBe(0);
    expect(hook.isDraggingRef.current).toBe(false);
    expect(onOpenSelectionMenu).toHaveBeenCalledTimes(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears auto-scroll interval on right-click even when no text is selected', () => {
    const mockTranscript: TranscriptMouseTarget = {
      getSelectedText: vi.fn(() => null),
      isBodyRow: vi.fn(() => true),
      beginSelection: vi.fn(),
      extendSelection: vi.fn(),
      edgeScrollStep: vi.fn(() => -1),
      scrollAndExtendSelection: vi.fn(() => true),
      endSelection: vi.fn(() => null),
      toggleGroupAt: vi.fn(() => false),
      detailsAt: vi.fn(() => null),
      scroll: vi.fn(),
    };

    const onOpenSelectionMenu = vi.fn();
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: mockTranscript,
      onRedraw: vi.fn(),
      onOpenSelectionMenu,
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({ action: 'press', button: 'left' }));
    hook.handlePointer(makeMouse({ action: 'drag', button: 'left', row: 1 }));
    expect(vi.getTimerCount()).toBe(1);

    expect(hook.handlePointer(makeMouse({ action: 'press', button: 'right' }))).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(hook.isDraggingRef.current).toBe(false);
    expect(onOpenSelectionMenu).not.toHaveBeenCalled();

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears auto-scroll interval when stopDragAutoScroll is called explicitly', () => {
    const transcript = makeTranscript(30, 6);
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: transcript,
      onRedraw: vi.fn(),
      onOpenSelectionMenu: vi.fn(),
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 4,
    }));
    hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS - 1,
    }));
    expect(vi.getTimerCount()).toBe(1);

    hook.stopDragAutoScroll();
    expect(vi.getTimerCount()).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears auto-scroll interval on unmount with 0 leaked timers', () => {
    const transcript = makeTranscript(30, 6);
    const onRedraw = vi.fn();
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: transcript,
      onRedraw,
      onOpenSelectionMenu: vi.fn(),
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 4,
    }));
    hook.handlePointer(makeMouse({
      action: 'drag',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS - 1,
    }));
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(300);
    expect(onRedraw).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles wheel events both while idle and while dragging', () => {
    const scroll = vi.fn();
    const scrollAndExtendSelection = vi.fn(() => true);
    const mockTranscript: TranscriptMouseTarget = {
      getSelectedText: vi.fn(() => null),
      isBodyRow: vi.fn(() => true),
      beginSelection: vi.fn(),
      extendSelection: vi.fn(),
      edgeScrollStep: vi.fn(() => 0),
      scrollAndExtendSelection,
      endSelection: vi.fn(() => null),
      toggleGroupAt: vi.fn(() => false),
      detailsAt: vi.fn(() => null),
      scroll,
    };

    const onRedraw = vi.fn();
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: mockTranscript,
      onRedraw,
      onOpenSelectionMenu: vi.fn(),
    });

    const hook = getResult();

    // Non-wheel action returns false
    expect(hook.handleWheel(makeMouse({ action: 'press', button: 'left' }))).toBe(false);

    // Wheel up while idle scrolls by -3
    expect(hook.handleWheel(makeMouse({ action: 'wheel', button: 'wheel-up' }))).toBe(true);
    expect(scroll).toHaveBeenCalledWith(-3);
    expect(onRedraw).toHaveBeenCalledTimes(1);

    // Start dragging, then wheel down -> scrollAndExtendSelection by +3
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 2,
      column: FULL_SCREEN_GUTTER + 1 + 4,
    }));
    expect(hook.handleWheel(makeMouse({ action: 'wheel', button: 'wheel-down' }))).toBe(true);
    expect(scrollAndExtendSelection).toHaveBeenCalledWith(3, 2, 4);
    expect(onRedraw).toHaveBeenCalledTimes(2);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('toggles groups or details on simple click release without selection', () => {
    const toggleGroupAt = vi.fn(() => false);
    const detailsAt = vi.fn(() => 'tool-42');
    const mockTranscript: TranscriptMouseTarget = {
      getSelectedText: vi.fn(() => null),
      isBodyRow: vi.fn(() => true),
      beginSelection: vi.fn(),
      extendSelection: vi.fn(),
      edgeScrollStep: vi.fn(() => 0),
      scrollAndExtendSelection: vi.fn(() => false),
      endSelection: vi.fn(() => null),
      toggleGroupAt,
      detailsAt,
      scroll: vi.fn(),
    };

    const onRedraw = vi.fn();
    const onToggleDetails = vi.fn();
    const { getResult, unmount } = renderTranscriptMouseHook({
      fullScreenTranscript: mockTranscript,
      onRedraw,
      onOpenSelectionMenu: vi.fn(),
      onToggleDetails,
    });

    const hook = getResult();
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 1,
    }));
    hook.handlePointer(makeMouse({
      action: 'release',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 1,
    }));

    expect(toggleGroupAt).toHaveBeenCalledWith(1);
    expect(detailsAt).toHaveBeenCalledWith(1);
    expect(onToggleDetails).toHaveBeenCalledWith('tool-42');

    // When toggleGroupAt returns true, it redraws and does not call detailsAt
    toggleGroupAt.mockReturnValueOnce(true);
    hook.handlePointer(makeMouse({
      action: 'press',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 2,
    }));
    hook.handlePointer(makeMouse({
      action: 'release',
      button: 'left',
      row: FULL_SCREEN_HEADER_ROWS + 1 + 2,
    }));
    expect(onRedraw).toHaveBeenCalledTimes(1);
    expect(onToggleDetails).toHaveBeenCalledTimes(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
