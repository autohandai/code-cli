/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import { renderAutohandLogo } from '../../utils/asciiArt.js';
import { shouldAnimateBrand } from '../brand.js';
import { useTheme } from '../theme/ThemeContext.js';

export interface DreamScreensaverProps {
  activeLenses?: readonly string[];
  savedCount?: number;
  terminalColumns?: number;
  terminalRows?: number;
  animate?: boolean;
}

export const DREAM_FRAME_INTERVAL_MS = 450;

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

export const DreamScreensaver = memo(({
  activeLenses,
  savedCount = 0,
  terminalColumns,
  terminalRows,
  animate,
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

  useEffect(() => {
    if (!isAnimated) {
      setFrame(0);
      return;
    }
    const timer = setInterval(() => {
      setFrame((prev) => (prev + 1) % DREAM_SKY_FRAMES.length);
    }, DREAM_FRAME_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [isAnimated]);

  const logo = useMemo(
    () =>
      renderAutohandLogo({
        columns: Math.min(safeColumns, 68),
        rows: Math.max(8, safeRows - 8),
        includeWordmark: false,
        frame: 0,
      }),
    [safeColumns, safeRows],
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

  return (
    <Box
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      width={safeColumns}
      paddingY={1}
    >
      <Text color={colors.muted}>{sky.stars}</Text>
      <Text color={colors.accent} dimColor>{sky.bubbles}</Text>
      <Box marginTop={1} marginBottom={1}>
        <Text color={colors.accent}>{logo}</Text>
      </Box>
      <Text color={colors.accent} dimColor>autohand is dreaming…</Text>
      {lensLine ? (
        <Box marginTop={1}>
          <Text color={colors.muted}>{lensLine}</Text>
        </Box>
      ) : null}
      {savedLabel ? (
        <Text color={colors.success}>{savedLabel}</Text>
      ) : null}
      <Box marginTop={1}>
        <Text color={colors.muted} dimColor>
          Start typing or press any key to wake · /dream off to disable
        </Text>
      </Box>
    </Box>
  );
});

DreamScreensaver.displayName = 'DreamScreensaver';
