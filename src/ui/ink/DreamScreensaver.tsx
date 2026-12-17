/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { AUTOHAND_LOGO_FRAME_COUNT } from '../../utils/autohandLogoData.js';
import { renderAutohandLogo } from '../../utils/asciiArt.js';
import type { DreamLiveInsight, DreamState } from '../../core/dream/types.js';
import { isEscapeInput } from './components/Modal.js';
import { parseCursorPositionReport, parseSgrMouseInput } from './mouseInput.js';
import { shouldAnimateBrand } from '../brand.js';
import { useTheme } from '../theme/ThemeContext.js';

export interface DreamScreensaverProps {
  activeLenses?: readonly string[];
  savedCount?: number;
  terminalColumns?: number;
  terminalRows?: number;
  animate?: boolean;
  /** Render full-height centered viewport (used for full-screen dream mode). */
  fullScreen?: boolean;
  /** Explicit /dream now interactive dialog mode (stays open on completion with review/rerun actions). */
  dialogMode?: boolean;
  /** Current DreamEngine state (gathering, reflecting, saving, cooldown, armed, etc.). */
  dreamState?: DreamState;
  /** True while a dream reflection cycle is actively running. */
  isDreaming?: boolean;
  /** Step-by-step live activity lines from DreamEngine. */
  activityLog?: readonly string[];
  /** Insights discovered during the current or most recent dream cycle. */
  liveInsights?: readonly DreamLiveInsight[];
  onReview?: () => void;
  onDreamAgain?: () => void;
  onClose?: () => void;
  onCtrlC?: () => void;
}

export const DREAM_FRAME_INTERVAL_MS = 120;

export const DREAM_SKY_FRAMES = [
  {
    stars: '✦   ·   ✧   ·   ✦',
    bubbles: 'z   Z   z',
  },
  {
    stars: '·   ✧   ·   ✦   ·',
    bubbles: '  z   Z   Z',
  },
  {
    stars: '✧   ·   ✦   ·   ✧',
    bubbles: '·   z   Z  ',
  },
  {
    stars: '·   ✦   ·   ✧   ·',
    bubbles: '✧  z   Z   z',
  },
] as const;

const LENS_LABELS: Readonly<Record<string, string>> = {
  change: 'Change',
  'user-learning': 'User Learning',
  health: 'Repo Health',
  'repo-health': 'Repo Health',
  instructions: 'Instructions & Memory',
};

const PHASE_LABELS: Readonly<Record<DreamState, string>> = {
  disabled: 'Dream disabled',
  armed: 'Dream ready',
  gathering: 'Gathering repository context…',
  reflecting: 'Reflecting on patterns & code…',
  saving: 'Saving insights to memory…',
  cooldown: 'Dream reflection complete',
};

function formatLensLabel(lens: string): string {
  const normalized = lens.trim().toLowerCase();
  if (!normalized) {
    return '';
  }
  const known = LENS_LABELS[normalized];
  if (known) {
    return known;
  }
  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function resolveAnimationEnabled(animate: boolean | undefined): boolean {
  if (process.env.AUTOHAND_REDUCED_MOTION === '1' || process.env.TERM === 'dumb') {
    return false;
  }
  if (animate !== undefined) {
    return animate;
  }
  return shouldAnimateBrand(Boolean(process.stdout.isTTY), 'truecolor', true);
}

function decodeKittyKey(raw: string): string {
  const match = raw.match(/^(?:\x1b)?\[(\d+)(?:;(\d+))?u$/);
  if (!match) return raw;
  const code = Number(match[1]);
  if (code === 27) return '\x1b';
  if (code === 13) return '\r';
  if (code >= 32 && code <= 126) return String.fromCharCode(code);
  return raw;
}

function truncateLine(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export const DreamScreensaver = memo(({
  activeLenses,
  savedCount = 0,
  terminalColumns,
  terminalRows,
  animate,
  fullScreen = false,
  dialogMode = false,
  dreamState,
  isDreaming = true,
  activityLog,
  liveInsights,
  onReview,
  onDreamAgain,
  onClose,
  onCtrlC,
}: DreamScreensaverProps) => {
  const { colors } = useTheme();
  const safeColumns =
    typeof terminalColumns === 'number' && Number.isFinite(terminalColumns)
      ? Math.max(1, Math.floor(terminalColumns))
      : 80;
  const safeRows =
    typeof terminalRows === 'number' && Number.isFinite(terminalRows)
      ? Math.max(1, Math.floor(terminalRows))
      : 24;

  const isAnimated = resolveAnimationEnabled(animate);
  const [frame, setFrame] = useState(0);

  const handlersRef = useRef({ isDreaming, savedCount, onReview, onDreamAgain, onClose, onCtrlC });
  handlersRef.current = { isDreaming, savedCount, onReview, onDreamAgain, onClose, onCtrlC };

  useEffect(() => {
    if (!isAnimated) {
      setFrame(0);
      return;
    }
    const timer = setInterval(() => {
      setFrame((prev) => (prev + 1) % AUTOHAND_LOGO_FRAME_COUNT);
    }, DREAM_FRAME_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [isAnimated]);

  useInput((input: string, key: Key) => {
    if (parseSgrMouseInput(input) || parseCursorPositionReport(input)) {
      return;
    }
    const cur = handlersRef.current;
    const effective = decodeKittyKey(input);
    if ((key.ctrl && effective.toLowerCase() === 'c') || effective === '\x03') {
      cur.onCtrlC?.();
      return;
    }
    if (isEscapeInput(input, key) || effective === '\x1b') {
      cur.onClose?.();
      return;
    }
    const lower = effective.trim().toLowerCase();
    if (lower === 'r' && cur.savedCount > 0) {
      cur.onReview?.();
      return;
    }
    if (lower === 'd' && !cur.isDreaming) {
      cur.onDreamAgain?.();
      return;
    }
    if (!cur.isDreaming && (key.return || effective === '\r' || effective === '\n' || lower === 'q')) {
      cur.onClose?.();
    }
  }, { isActive: dialogMode });

  const bombePhase = isAnimated && isDreaming
    ? (frame * 3) % AUTOHAND_LOGO_FRAME_COUNT
    : 0;

  const logo = useMemo(
    () =>
      renderAutohandLogo({
        columns: Math.min(safeColumns, 68),
        rows: Math.max(8, safeRows - 8),
        includeWordmark: false,
        frame: bombePhase,
      }),
    [safeColumns, safeRows, bombePhase],
  );

  const lensLine = useMemo(() => {
    if (!activeLenses || activeLenses.length === 0) {
      return '';
    }
    return activeLenses.map(formatLensLabel).filter(Boolean).join(' · ');
  }, [activeLenses]);

  const savedLabel =
    savedCount > 0
      ? `${savedCount} ${savedCount === 1 ? 'insight' : 'insights'} saved so far`
      : '';

  const sky = DREAM_SKY_FRAMES[frame % DREAM_SKY_FRAMES.length];
  const showDialogCard = dialogMode || (activityLog && activityLog.length > 0) || (liveInsights && liveInsights.length > 0);
  const compact = showDialogCard && safeRows < 36;
  const dialogWidth = Math.max(38, Math.min(safeColumns - 6, 86));
  const innerWidth = Math.max(32, dialogWidth - 4);
  const visibleLogs = (activityLog ?? []).slice(-(compact ? 3 : 4));
  const visibleInsights = (liveInsights ?? []).slice(-(compact ? 2 : 3));
  const phaseLabel = dreamState ? PHASE_LABELS[dreamState] : (isDreaming ? 'Reflecting…' : 'Dream reflection complete');

  return (
    <Box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      width={safeColumns}
      minHeight={fullScreen ? Math.max(12, safeRows - 1) : undefined}
      paddingY={fullScreen ? 0 : 1}
    >
      <Box flexDirection="column" alignItems="center" flexShrink={0}>
        <Text color={colors.muted}>{sky.stars}</Text>
        <Text color={colors.accent} dimColor>{sky.bubbles}</Text>
      </Box>
      <Box marginTop={compact ? 0 : 1} marginBottom={compact ? 0 : 1} flexShrink={0}>
        <Text color={colors.accent}>{logo}</Text>
      </Box>
      <Box flexDirection="column" alignItems="center" flexShrink={0}>
        <Text color={isDreaming ? colors.accent : colors.success} bold={!isDreaming} dimColor={isDreaming}>
          {isDreaming ? 'autohand code is dreaming…' : '✦ autohand code finished dreaming'}
        </Text>
        {lensLine ? (
          <Box marginTop={compact ? 0 : 1}>
            <Text color={colors.muted}>{lensLine}</Text>
          </Box>
        ) : null}
        {savedLabel ? (
          <Text color={colors.success}>{savedLabel}</Text>
        ) : null}
      </Box>

      {showDialogCard ? (
        <Box
          flexDirection="column"
          flexShrink={0}
          width={dialogWidth}
          borderStyle="round"
          borderColor={isDreaming ? colors.accent : colors.success}
          paddingX={1}
          marginTop={1}
        >
          <Box justifyContent="space-between" width={innerWidth} flexShrink={0}>
            <Text bold color={isDreaming ? colors.accent : colors.success}>
              {isDreaming ? `✦ ${phaseLabel}` : `✓ ${phaseLabel}`}
            </Text>
            <Text color={colors.muted}>
              {savedCount > 0 ? `${savedCount} saved` : 'live'}
            </Text>
          </Box>

          {visibleLogs.length > 0 ? (
            <Box flexDirection="column" marginTop={1} flexShrink={0}>
              {visibleLogs.map((line, idx) => {
                const isLatest = idx === visibleLogs.length - 1;
                return (
                  <Text
                    key={`${idx}-${line.slice(0, 16)}`}
                    color={isLatest ? colors.text : colors.muted}
                    dimColor={!isLatest}
                    wrap="truncate"
                  >
                    {`${isLatest && isDreaming ? '▸' : '·'} ${truncateLine(line, innerWidth - 2)}`}
                  </Text>
                );
              })}
            </Box>
          ) : (
            <Box marginTop={1} flexShrink={0}>
              <Text color={colors.muted} dimColor>
                ▸ Initializing dream reflection…
              </Text>
            </Box>
          )}

          {visibleInsights.length > 0 ? (
            <Box flexDirection="column" marginTop={1} flexShrink={0}>
              <Text bold color={colors.text}>Discovered Insights:</Text>
              {visibleInsights.map((insight, idx) => {
                const badge = insight.confidence ? `[${insight.confidence}] ` : '';
                const anchor = insight.anchors?.[0]
                  ? ` (${insight.anchors[0].file}${insight.anchors[0].line ? `:${insight.anchors[0].line}` : ''})`
                  : '';
                return (
                  <Text key={`insight-${idx}`} color={colors.success} wrap="truncate">
                    {`  • ${badge}${truncateLine(insight.content + anchor, innerWidth - 6)}`}
                  </Text>
                );
              })}
            </Box>
          ) : null}
        </Box>
      ) : null}

      <Box marginTop={1} flexShrink={0}>
        <Text color={colors.muted} dimColor>
          {dialogMode
            ? isDreaming
              ? savedCount > 0
                ? '[r] Review saved · [Esc] Stop & save progress'
                : '[Esc] Stop & save progress'
              : savedCount > 0
                ? '[r] Review insights · [d] Dream again · [Esc / Enter] Close'
                : '[d] Dream again · [Esc / Enter] Close'
            : 'Start typing or press any key to wake · /dream off to disable'}
        </Text>
      </Box>
    </Box>
  );
});

DreamScreensaver.displayName = 'DreamScreensaver';
