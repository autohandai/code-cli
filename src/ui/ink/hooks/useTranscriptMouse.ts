/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { copyToClipboard } from '../../clipboard.js';
import { FULL_SCREEN_GUTTER, FULL_SCREEN_HEADER_ROWS } from '../FullScreenFrame.js';
import type { FullScreenTranscript } from '../fullScreenTranscript.js';
import type { SgrMouseInput } from '../mouseInput.js';

export type TranscriptMouseTarget = Pick<
  FullScreenTranscript,
  | 'getSelectedText'
  | 'isBodyRow'
  | 'beginSelection'
  | 'extendSelection'
  | 'edgeScrollStep'
  | 'scrollAndExtendSelection'
  | 'endSelection'
  | 'toggleGroupAt'
  | 'detailsAt'
  | 'scroll'
>;

export interface UseTranscriptMouseOptions {
  fullScreenTranscript: TranscriptMouseTarget | null | undefined;
  stdout?: { write: (data: string) => unknown };
  onRedraw: () => void;
  onOpenSelectionMenu: (selectedText: string) => void;
  onToggleDetails?: (detailsId: string) => void;
  onCopySelection?: (text: string) => void;
  headerRows?: number;
  gutter?: number;
  wheelStep?: number;
  dragScrollIntervalMs?: number;
}

export interface UseTranscriptMouseResult {
  handlePointer: (mouse: SgrMouseInput) => boolean;
  handleWheel: (mouse: SgrMouseInput) => boolean;
  stopDragAutoScroll: () => void;
  isDraggingRef: RefObject<boolean>;
}

const DEFAULT_WHEEL_STEP = 3;
const DEFAULT_DRAG_SCROLL_INTERVAL_MS = 60;

export function useTranscriptMouse(
  options: UseTranscriptMouseOptions,
): UseTranscriptMouseResult {
  const {
    fullScreenTranscript,
    stdout,
    onRedraw,
    onOpenSelectionMenu,
    onToggleDetails,
    onCopySelection,
    headerRows = FULL_SCREEN_HEADER_ROWS,
    gutter = FULL_SCREEN_GUTTER,
    wheelStep = DEFAULT_WHEEL_STEP,
    dragScrollIntervalMs = DEFAULT_DRAG_SCROLL_INTERVAL_MS,
  } = options;

  const isDraggingRef = useRef<boolean>(false);
  const lastDragPosRef = useRef<{ viewRow: number; column: number } | null>(null);
  const dragScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stdoutRef = useRef(stdout);
  stdoutRef.current = stdout;
  const onRedrawRef = useRef(onRedraw);
  onRedrawRef.current = onRedraw;
  const onOpenSelectionMenuRef = useRef(onOpenSelectionMenu);
  onOpenSelectionMenuRef.current = onOpenSelectionMenu;
  const onToggleDetailsRef = useRef(onToggleDetails);
  onToggleDetailsRef.current = onToggleDetails;
  const onCopySelectionRef = useRef(onCopySelection);
  onCopySelectionRef.current = onCopySelection;

  const stopDragAutoScroll = useCallback(() => {
    if (dragScrollTimerRef.current !== null) {
      clearInterval(dragScrollTimerRef.current);
      dragScrollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopDragAutoScroll();
    };
  }, [fullScreenTranscript, stopDragAutoScroll]);

  const handleWheel = useCallback((mouse: SgrMouseInput): boolean => {
    if (!fullScreenTranscript || mouse.action !== 'wheel') {
      return false;
    }
    const delta = mouse.button === 'wheel-up' ? -wheelStep : wheelStep;
    if (isDraggingRef.current && lastDragPosRef.current) {
      fullScreenTranscript.scrollAndExtendSelection(
        delta,
        lastDragPosRef.current.viewRow,
        lastDragPosRef.current.column,
      );
    } else {
      fullScreenTranscript.scroll(delta);
    }
    onRedrawRef.current();
    return true;
  }, [fullScreenTranscript, wheelStep]);

  const handlePointer = useCallback((mouse: SgrMouseInput): boolean => {
    if (!fullScreenTranscript || mouse.action === 'wheel') {
      return false;
    }

    if (mouse.button === 'right' && mouse.action === 'press') {
      stopDragAutoScroll();
      isDraggingRef.current = false;
      lastDragPosRef.current = null;
      const selected = fullScreenTranscript.getSelectedText();
      if (!selected) {
        return false;
      }
      onOpenSelectionMenuRef.current(selected);
      return true;
    }

    if (mouse.button !== 'left') {
      return false;
    }

    const viewRow = mouse.row - 1 - headerRows;
    const column = Math.max(0, mouse.column - 1 - gutter);

    if (mouse.action === 'press') {
      if (!fullScreenTranscript.isBodyRow(viewRow)) {
        return false;
      }
      stopDragAutoScroll();
      isDraggingRef.current = true;
      lastDragPosRef.current = { viewRow, column };
      fullScreenTranscript.beginSelection(viewRow, column);
      return true;
    }

    if (!isDraggingRef.current) {
      return false;
    }

    lastDragPosRef.current = { viewRow, column };
    fullScreenTranscript.extendSelection(viewRow, column);

    if (mouse.action === 'drag') {
      const step = fullScreenTranscript.edgeScrollStep(viewRow);
      if (step !== 0) {
        if (dragScrollTimerRef.current === null) {
          dragScrollTimerRef.current = setInterval(() => {
            const pos = lastDragPosRef.current;
            if (!pos || !isDraggingRef.current) {
              stopDragAutoScroll();
              return;
            }
            const nextStep = fullScreenTranscript.edgeScrollStep(pos.viewRow);
            if (nextStep === 0) {
              stopDragAutoScroll();
              return;
            }
            if (fullScreenTranscript.scrollAndExtendSelection(nextStep, pos.viewRow, pos.column)) {
              onRedrawRef.current();
            }
          }, dragScrollIntervalMs);
        }
      } else {
        stopDragAutoScroll();
      }
      return true;
    }

    stopDragAutoScroll();
    lastDragPosRef.current = null;
    isDraggingRef.current = false;
    const text = fullScreenTranscript.endSelection();
    if (text) {
      if (onCopySelectionRef.current) {
        onCopySelectionRef.current(text);
      } else if (stdoutRef.current) {
        const targetStdout = stdoutRef.current;
        copyToClipboard(text, {
          write: (data) => {
            targetStdout.write(data);
          },
        });
      }
      return true;
    }

    if (fullScreenTranscript.toggleGroupAt(viewRow)) {
      onRedrawRef.current();
      return true;
    }

    const detailsId = fullScreenTranscript.detailsAt(viewRow);
    if (!detailsId) {
      return true;
    }
    onToggleDetailsRef.current?.(detailsId);
    return true;
  }, [fullScreenTranscript, headerRows, gutter, dragScrollIntervalMs, stopDragAutoScroll]);

  return {
    handlePointer,
    handleWheel,
    stopDragAutoScroll,
    isDraggingRef,
  };
}
