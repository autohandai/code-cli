/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useRef, useState } from 'react';
import type { Key as InkKey } from 'ink';
import type { Lane } from '../../core/lanes/LaneManager.js';
import { MAIN_LANE_ROW } from './LanesList.js';
import type { OutputLayout } from './mouseInput.js';

export interface LaneNavigationOptions {
  lanes: readonly Lane[] | undefined;
  /** The lane shown in place of main, if any. */
  viewing: Lane | undefined;
  onSelectLane?: (id: string | null) => void;
  onCancelLane?: (id: string) => void;
}

export interface LaneKeyContext {
  /** The composer is empty and no menu, picker or editor is open. */
  composerIdle: boolean;
  /** No goal or queue list currently claims the arrow keys. */
  arrowsFree: boolean;
}

export interface LaneNavigation {
  /** 0 is `main`, n the nth lane; null while the list does not have focus. */
  focusedIndex: number | null;
  cancelArmed: boolean;
  /** Returns true when the key was a lane action and must not reach the composer. */
  handleKey: (char: string, key: InkKey, context: LaneKeyContext) => boolean;
  onRowLayoutChange: (rowId: string, layout: OutputLayout | null) => void;
  /** Selects the clicked row, if `hits` matches one; true when it did. */
  handleClick: (hits: (layout: OutputLayout) => boolean) => boolean;
}

/**
 * Keyboard and mouse selection for the lanes list, and the keys that act on a viewed lane:
 * ↓ from an idle composer enters the list, ↑/↓ move, Enter opens, Esc leaves; while a lane
 * is in view, Esc returns to main and Ctrl+C twice cancels the lane instead of exiting.
 */
export function useLaneNavigation(options: LaneNavigationOptions): LaneNavigation {
  const [focusedIndex, setFocusedIndexState] = useState<number | null>(null);
  const [cancelArmed, setCancelArmedState] = useState(false);
  const focusRef = useRef<number | null>(null);
  const armedRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const layoutsRef = useRef(new Map<string, OutputLayout>());

  const setFocus = useCallback((index: number | null) => {
    focusRef.current = index;
    setFocusedIndexState(index);
  }, []);
  const setArmed = useCallback((armed: boolean) => {
    if (armedRef.current === armed) return;
    armedRef.current = armed;
    setCancelArmedState(armed);
  }, []);
  const select = useCallback((id: string | null) => {
    setArmed(false);
    optionsRef.current.onSelectLane?.(id);
  }, [setArmed]);

  const handleKey = useCallback((char: string, key: InkKey, context: LaneKeyContext): boolean => {
    const { lanes = [], viewing, onSelectLane, onCancelLane } = optionsRef.current;
    if (!onSelectLane) return false;
    const focus = focusRef.current;
    if (focus !== null) {
      if (key.upArrow) { setFocus(focus === 0 ? null : focus - 1); return true; }
      if (key.downArrow) { setFocus(Math.min(lanes.length, focus + 1)); return true; }
      if (key.return) {
        setFocus(null);
        select(focus === 0 ? null : lanes[focus - 1]?.id ?? null);
        return true;
      }
      setFocus(null);
      if (key.escape) return true;
    }

    const ctrlC = key.ctrl && char === 'c';
    if (!ctrlC) setArmed(false);
    if (viewing && context.composerIdle) {
      if (key.escape) { select(null); return true; }
      if (ctrlC && viewing.status === 'running' && onCancelLane) {
        if (armedRef.current) {
          setArmed(false);
          onCancelLane(viewing.id);
        } else {
          setArmed(true);
        }
        return true;
      }
    }

    if (key.downArrow && context.composerIdle && context.arrowsFree && lanes.length > 0) {
      setFocus(viewing ? 0 : 1);
      return true;
    }
    return false;
  }, [select, setArmed, setFocus]);

  const onRowLayoutChange = useCallback((rowId: string, layout: OutputLayout | null) => {
    if (layout) layoutsRef.current.set(rowId, layout);
    else layoutsRef.current.delete(rowId);
  }, []);

  const handleClick = useCallback((hits: (layout: OutputLayout) => boolean): boolean => {
    if (!optionsRef.current.onSelectLane) return false;
    const clicked = [...layoutsRef.current.entries()].find(([, layout]) => hits(layout))?.[0];
    if (clicked === undefined) return false;
    setFocus(null);
    select(clicked === MAIN_LANE_ROW ? null : clicked);
    return true;
  }, [select, setFocus]);

  return { focusedIndex, cancelArmed, handleKey, onRowLayoutChange, handleClick };
}
