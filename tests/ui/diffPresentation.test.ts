import { describe, expect, it } from 'vitest';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';
import { formatDiffRows } from '../../src/ui/diffPresentation.js';
import { resolveThemeColors, validateAndMergeTheme } from '../../src/ui/theme/loader.js';
import { builtInThemes } from '../../src/ui/theme/themes.js';
import { Theme } from '../../src/ui/theme/Theme.js';

function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

describe('terminal diff palettes', () => {
  it.each(Object.entries(builtInThemes))('%s keeps the code and line numbers legible on both change surfaces', (_name, definition) => {
    const colors = resolveThemeColors(definition);
    for (const background of [colors.diffAddedBg!, colors.diffRemovedBg!]) {
      for (const [token, value] of Object.entries(colors)) {
        if (token !== 'diffContext' && token !== 'text' && !token.startsWith('syntax')) continue;
        const pair = [luminance(value), luminance(background)].sort((a, b) => a - b);
        expect((pair[1]! + 0.05) / (pair[0]! + 0.05), token).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('inherits custom success and error backgrounds when a legacy theme omits the diff tokens', () => {
    const colors = { ...builtInThemes.dark!.colors, toolSuccessBg: '#203d30', toolErrorBg: '#402630' };
    delete colors.diffAddedBg;
    delete colors.diffRemovedBg;
    const definition = validateAndMergeTheme({ colors }, 'custom');
    const theme = new Theme('custom', resolveThemeColors(definition), 'truecolor');
    expect(theme.getColor('diffAddedBg')).toBe('#203d30');
    expect(theme.getColor('diffRemovedBg')).toBe('#402630');
  });

  it('wraps wide characters to terminal cells and keeps signs without colour', () => {
    const colors = resolveThemeColors(builtInThemes.aurora!);
    for (const mode of ['truecolor', 'none'] as const) {
      const rows = formatDiffRows('+文件名と説明\n-old', 12, new Theme('aurora', colors, mode));
      expect(rows.length).toBeGreaterThan(2);
      expect(rows.every(row => stringWidth(row) <= 12)).toBe(true);
      expect(stripAnsi(rows[0]!)).toContain('+');
      expect(stripAnsi(rows.at(-1)!)).toContain('-');
      if (mode === 'none') expect(rows.join('')).toBe(stripAnsi(rows.join('')));
    }
  });
});
