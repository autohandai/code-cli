/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import type { ThemeDefinition, ThemeColors, ColorValue, ResolvedColors, ColorToken, DerivedColorToken } from './types.js';
import { ALL_COLOR_TOKENS, COLOR_TOKENS, DERIVED_COLOR_TOKENS, isHexColor, is256ColorIndex } from './types.js';
import { Theme, setTheme, detectColorMode } from './Theme.js';
import { builtInThemes, darkTheme, getBuiltInTheme, getDefaultThemeName, isBuiltInTheme } from './themes.js';
import { loadGhosttyTheme, detectGhosttyTheme } from './ghosttyLoader.js';

/**
 * Custom themes directory.
 */
export const CUSTOM_THEMES_DIR = join(homedir(), '.autohand', 'themes');

export interface ThemeSourceConfig {
  inlineThemes?: Record<string, Partial<ThemeDefinition>>;
}

const configThemes = new Map<string, ThemeDefinition>();

export function configureThemeSources(sources?: ThemeSourceConfig): void {
  configThemes.clear();

  if (!sources?.inlineThemes) {
    return;
  }

  for (const [themeName, partialTheme] of Object.entries(sources.inlineThemes)) {
    const normalizedName = themeName.trim();
    if (!normalizedName) {
      throw new ThemeLoadError('Config theme names must be non-empty', themeName);
    }

    const themeDefinition = validateAndMergeTheme(
      { ...partialTheme, name: partialTheme.name || normalizedName },
      normalizedName
    );
    configThemes.set(normalizedName, themeDefinition);
  }
}

/**
 * Errors that can occur during theme loading.
 */
export class ThemeLoadError extends Error {
  constructor(
    message: string,
    public readonly themeName: string,
    public readonly cause?: Error
  ) {
    super(message);
    this.name = 'ThemeLoadError';
  }
}

/**
 * Load and initialize a theme by name.
 * Searches built-in themes first, then config themes, then custom theme files.
 */
export function loadTheme(themeName: string): Theme {
  const definition = getThemeDefinition(themeName);
  const resolvedColors = resolveThemeColors(definition);
  return new Theme(definition.name, resolvedColors, detectColorMode(), {
    neutralGreys256: definition.neutralGreys256 === true,
  });
}

/**
 * Initialize the global theme from config.
 * Falls back to the default theme if specified theme is not found.
 */
export function initTheme(themeName?: string): Theme {
  const name = themeName || getDefaultThemeName();

  try {
    const theme = loadTheme(name);
    setTheme(theme);
    return theme;
  } catch (error) {
    const defaultName = getDefaultThemeName();
    console.warn(`Failed to load theme "${name}", falling back to ${defaultName} theme:`, error instanceof Error ? error.message : error);
    const theme = loadTheme(defaultName);
    setTheme(theme);
    return theme;
  }
}

/**
 * Get theme definition by name.
 * Checks built-in themes first, then config themes, custom themes, and Ghostty themes.
 */
export function getThemeDefinition(themeName: string): ThemeDefinition {
  // Check built-in themes
  const builtInTheme = getBuiltInTheme(themeName);
  if (builtInTheme) {
    return builtInTheme;
  }

  const configTheme = configThemes.get(themeName);
  if (configTheme) {
    return configTheme;
  }

  // Check custom themes
  const customThemePath = join(CUSTOM_THEMES_DIR, `${themeName}.json`);
  if (existsSync(customThemePath)) {
    return loadCustomTheme(customThemePath, themeName);
  }

  // Check Ghostty themes
  const ghosttyTheme = loadGhosttyTheme(themeName);
  if (ghosttyTheme) {
    return ghosttyTheme;
  }

  throw new ThemeLoadError(`Theme "${themeName}" not found`, themeName);
}

/**
 * Load a custom theme from a JSON file.
 */
export function loadCustomTheme(filePath: string, themeName: string): ThemeDefinition {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content) as Partial<ThemeDefinition>;

    // Validate and merge with defaults
    return validateAndMergeTheme(parsed, themeName);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ThemeLoadError(`Invalid JSON in theme file: ${filePath}`, themeName, error);
    }
    if (error instanceof ThemeLoadError) {
      throw error;
    }
    throw new ThemeLoadError(
      `Failed to load theme file: ${filePath}`,
      themeName,
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

/**
 * Validate a custom theme and merge with the base dark theme.
 */
export function validateAndMergeTheme(partial: Partial<ThemeDefinition>, themeName: string): ThemeDefinition {
  // Ensure name is set
  const name = partial.name || themeName;

  // Validate vars if present
  if (partial.vars) {
    for (const [key, value] of Object.entries(partial.vars)) {
      if (!isValidColorValue(value)) {
        throw new ThemeLoadError(`Invalid color value for variable "${key}": ${value}`, name);
      }
    }
  }

  // Validate colors if present
  if (partial.colors) {
    for (const [key, value] of Object.entries(partial.colors)) {
      if (!ALL_COLOR_TOKENS.includes(key as ColorToken)) {
        // Allow unknown keys (just ignore them)
        continue;
      }
      if (!isValidColorValue(value)) {
        throw new ThemeLoadError(`Invalid color value for token "${key}": ${value}`, name);
      }
    }
  }

  // Merge with dark theme as base
  return {
    name,
    vars: { ...darkTheme.vars, ...partial.vars },
    colors: {
      ...Object.fromEntries(COLOR_TOKENS.map(token => [token, darkTheme.colors[token]])),
      ...partial.colors,
    } as ThemeColors,
  };
}

/**
 * Check if a value is valid for use in a theme.
 */
function isValidColorValue(value: unknown): boolean {
  if (value === '') return true; // Terminal default
  if (typeof value === 'string') {
    if (isHexColor(value)) return true;
    if (value.length > 0) return true; // Variable reference
  }
  if (is256ColorIndex(value)) return true;
  return false;
}

/**
 * Resolve all color values in a theme definition.
 * Handles variable references and validates final values.
 */
export function resolveThemeColors(definition: ThemeDefinition): ResolvedColors {
  const vars = definition.vars || {};
  const colors = definition.colors;
  const resolved: Partial<ResolvedColors> = {};

  // Resolve each color token
  for (const token of COLOR_TOKENS) {
    const value = colors[token];
    if (value === undefined) {
      throw new ThemeLoadError(`Missing required color token: ${token}`, definition.name);
    }
    resolved[token] = resolveColorValue(value, vars, definition.name, new Set());
  }

  // Optional tokens resolve only when the theme sets them; Theme falls back to
  // the core token they inherit, so other themes resolve exactly as before.
  for (const token of Object.keys(DERIVED_COLOR_TOKENS) as DerivedColorToken[]) {
    const value = colors[token];
    if (value !== undefined) {
      resolved[token] = resolveColorValue(value, vars, definition.name, new Set());
    }
  }

  return resolved as ResolvedColors;
}

/**
 * Resolve a single color value, following variable references.
 */
export function resolveColorValue(
  value: ColorValue,
  vars: Record<string, ColorValue>,
  themeName: string,
  visited: Set<string>
): string {
  // Empty string = terminal default
  if (value === '') return '';

  // Number = 256-color index
  if (typeof value === 'number') {
    if (!is256ColorIndex(value)) {
      throw new ThemeLoadError(`Invalid 256-color index: ${value}`, themeName);
    }
    return String(value);
  }

  // Hex color = use directly
  if (isHexColor(value)) {
    return value;
  }

  // Must be a variable reference
  if (typeof value === 'string') {
    // Check for circular reference
    if (visited.has(value)) {
      throw new ThemeLoadError(`Circular variable reference detected: ${value}`, themeName);
    }

    // Look up variable
    const varValue = vars[value];
    if (varValue === undefined) {
      throw new ThemeLoadError(`Unknown variable reference: ${value}`, themeName);
    }

    // Recursively resolve
    visited.add(value);
    return resolveColorValue(varValue, vars, themeName, visited);
  }

  throw new ThemeLoadError(`Invalid color value: ${value}`, themeName);
}

/**
 * Curated popular Ghostty themes shown in the theme selector.
 * Users can still use ANY Ghostty theme by name in their config file.
 */
export const CURATED_GHOSTTY_THEMES = [
  'Atom One Dark',
  'Ayu Mirage',
  'Catppuccin Frappe',
  'Catppuccin Latte',
  'Catppuccin Macchiato',
  'Catppuccin Mocha',
  'Everforest Dark Hard',
  'Gruvbox Dark',
  'Gruvbox Light',
  'Kanagawa Wave',
  'Monokai Pro',
  'Nord',
  'One Half Dark',
  'Rose Pine',
  'Rose Pine Dawn',
  'Rose Pine Moon',
  'Solarized Osaka Night',
  'TokyoNight',
  'TokyoNight Storm',
];

/**
 * List all available themes (built-in first, then config, curated Ghostty, then custom).
 * Only shows curated Ghostty themes in the selector — not the full 400+.
 * Users can still use any Ghostty theme by setting it in their config.
 */
export function listAvailableThemes(): string[] {
  // Built-in themes first (sorted)
  const builtIn = Object.keys(builtInThemes).sort();

  const config = Array.from(configThemes.keys())
    .filter((name) => !builtIn.includes(name))
    .sort();

  // Curated Ghostty themes (only if installed, sorted)
  const ghostty: string[] = [];
  for (const name of CURATED_GHOSTTY_THEMES) {
    if (loadGhosttyTheme(name)) {
      ghostty.push(name);
    }
  }
  ghostty.sort();

  // Custom themes last (sorted)
  const custom: string[] = [];
  if (existsSync(CUSTOM_THEMES_DIR)) {
    try {
      const files = readdirSync(CUSTOM_THEMES_DIR);
      for (const file of files) {
        if (file.endsWith('.json')) {
          const name = file.slice(0, -5);
          if (!builtIn.includes(name) && !config.includes(name)) {
            custom.push(name);
          }
        }
      }
    } catch {
      // Ignore errors reading custom themes dir
    }
  }
  custom.sort();

  return [...builtIn, ...config, ...ghostty, ...custom];
}

/**
 * Check if a theme exists.
 */
export function themeExists(themeName: string): boolean {
  if (isBuiltInTheme(themeName)) return true;
  if (configThemes.has(themeName)) return true;
  const customPath = join(CUSTOM_THEMES_DIR, `${themeName}.json`);
  if (existsSync(customPath)) return true;
  return loadGhosttyTheme(themeName) !== null;
}

/**
 * Detect terminal background (dark or light).
 * Returns 'dark' as default if detection fails.
 */
export function detectTerminalBackground(): 'dark' | 'light' {
  // Check COLORFGBG environment variable (used by some terminals)
  const colorFgBg = process.env.COLORFGBG;
  if (colorFgBg) {
    const parts = colorFgBg.split(';');
    if (parts.length >= 2) {
      const bg = parseInt(parts[parts.length - 1], 10);
      // Light backgrounds typically use indices 7, 15, or high values
      if (bg === 7 || bg === 15 || bg > 8) {
        return 'light';
      }
    }
  }

  // Check terminal-specific environment variables
  if (process.env.TERMINAL_EMULATOR?.includes('JetBrains')) {
    // JetBrains IDEs often have light themes
    return 'light';
  }

  // Default to dark (most common)
  return 'dark';
}

/**
 * Auto-detect and initialize theme.
 *
 * Priority:
 * 1. User's explicit theme from config
 * 2. Ghostty terminal theme (auto-detected from ~/.config/ghostty/config)
 * 3. Light theme for detected light backgrounds, otherwise the default theme
 */
export function autoInitTheme(themeName?: string): Theme {
  if (themeName) {
    return initTheme(themeName);
  }

  // Try auto-detecting Ghostty's theme
  const ghosttyThemeName = detectGhosttyTheme();
  if (ghosttyThemeName) {
    try {
      return initTheme(ghosttyThemeName);
    } catch {
      // Ghostty theme not loadable, fall through
    }
  }

  const background = detectTerminalBackground();
  return initTheme(background === 'light' ? 'light' : getDefaultThemeName());
}
