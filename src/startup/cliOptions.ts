/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { CLIOptions, LoadedConfig, SearchProvider } from '../types.js';
import { isTmuxEnabled } from '../utils/tmux.js';
import type { DeprecatedBrowserOption } from '../browser/compatibility.js';

import { SEARCH_PROVIDERS } from '../search/providers.js';

export interface RootCliOptions extends Omit<CLIOptions, 'dream'> {
  _authConfig?: LoadedConfig;
  dir?: string;
  mode?: string;
  acp?: boolean;
  y?: boolean;
  cc?: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  skillInstall?: string | boolean;
  project?: boolean;
  settings?: boolean;
  setup?: boolean;
  about?: boolean;
  learn?: boolean;
  learnUpdate?: boolean;
  offline?: boolean;
  tracesOn?: boolean;
  tracesOff?: boolean;
  dream?: boolean | string;
}

export interface NormalizedRootCliOptions extends Omit<RootCliOptions, 'dream'> {
  dream?: boolean;
}

export interface InitialCliOptionsNormalization {
  deprecatedBrowserOption?: DeprecatedBrowserOption;
  invalidOption?: string;
}

const TRUE_WORDS = new Set(['true', '1', 'yes', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'off']);

/** Commander hands `--flag [bool]` values through as strings; map the usual spellings. */
export function parseBooleanOption(value: unknown): boolean | undefined | 'invalid' {
  if (value === undefined || typeof value === 'boolean') return value;
  if (typeof value !== 'string') return 'invalid';
  const word = value.trim().toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  return 'invalid';
}

export function normalizeInitialCliOptions(
  options: RootCliOptions,
  environment: NodeJS.ProcessEnv = process.env,
): InitialCliOptionsNormalization {
  const result: InitialCliOptionsNormalization = {};
  if (options.path === undefined && options.dir !== undefined) {
    options.path = options.dir;
  }
  delete options.dir;
  const legacyBrowserValue = options.chrome ?? (options.noChrome === true ? false : undefined);
  if (legacyBrowserValue !== undefined) {
    result.deprecatedBrowserOption = legacyBrowserValue ? '--chrome' : '--no-chrome';
    if (options.browser === undefined) {
      options.browser = legacyBrowserValue;
    }
  }
  delete options.chrome;
  delete options.noChrome;

  const prompt: unknown = options.prompt;
  if (prompt === true) {
    options.prompt = undefined;
  }
  if (typeof options.json === 'string' && !['stream', 'local'].includes(options.json.toLowerCase()) && !options.prompt) {
    options.prompt = options.json;
    options.json = true;
  }
  if (options.y === true) {
    options.yes = true;
  }
  const autoMode: unknown = options.autoMode;
  if (autoMode === true) {
    options.autoMode = undefined;
  }
  const goal: unknown = options.goal;
  if (goal === true) {
    options.goal = '';
  }
  const syncSettings = parseBooleanOption(options.syncSettings);
  if (syncSettings === 'invalid') {
    result.invalidOption = `--sync-settings expects true or false, got ${JSON.stringify(options.syncSettings)}`;
    options.syncSettings = undefined;
  } else {
    options.syncSettings = syncSettings;
  }
  const dream = parseBooleanOption(options.dream);
  if (dream === 'invalid') {
    result.invalidOption ??= `Invalid value for --dream: ${JSON.stringify(options.dream)}. Expected on/off or true/false.`;
    options.dream = undefined;
  } else {
    options.dream = dream;
  }
  if (options.systemPrompt) {
    options.sysPrompt = options.systemPrompt;
  }
  if (options.systemPromptFile) {
    options.sysPrompt = options.systemPromptFile;
  }
  if (options.appendSystemPrompt) {
    options.appendSysPrompt = options.appendSystemPrompt;
  }
  if (options.appendSystemPromptFile) {
    options.appendSysPrompt = options.appendSystemPromptFile;
  }
  if (options.bare) {
    environment.AUTOHAND_CODE_SIMPLE = '1';
    options.syncSettings = false;
    options.contextCompact = false;
    options.browser = false;
    options.dream = false;
  }
  if (options.ephemeral) {
    options.dream = false;
  }
  if (options.daemon === false) {
    options.syncSettings = false;
    options.browser = false;
    options.dream = false;
  }
  return result;
}

export function normalizePromptAndProtocolOptions(
  positionalPrompt: string | undefined,
  options: RootCliOptions,
): void {
  if (positionalPrompt && !options.prompt) {
    options.prompt = positionalPrompt;
  }
  if (options.acp) {
    options.mode = 'acp';
  }
}

export function normalizeTmuxWorktreeOption(options: RootCliOptions): string | null {
  if (!isTmuxEnabled(options.tmux)) {
    return null;
  }
  if (options.daemon === false) return '--tmux cannot be used with --no-daemon';
  return null;
}

export function validateZitOption(options: RootCliOptions): string | null {
  if (options.zit === undefined || options.zit === false) {
    return null;
  }
  if (options.worktree !== undefined && options.worktree !== false) {
    return '--zit cannot be used with --worktree; choose one isolation mode';
  }
  if (options.patch) {
    return '--zit cannot be used with --patch';
  }
  if (options.mode === 'rpc' || options.mode === 'acp') {
    return `--zit is not supported with --mode ${options.mode}`;
  }
  if (typeof options.autoMode === 'string') {
    return '--zit is not supported with a standalone --auto-mode loop';
  }
  return null;
}

export function normalizeContextCompactOption(options: RootCliOptions): void {
  if (options.cc !== undefined) {
    options.contextCompact = options.cc;
  }
}

export function normalizeSearchEngineOption(options: RootCliOptions): string | null {
  const searchEngine: unknown = options.searchEngine;
  if (typeof searchEngine !== 'string' || searchEngine.length === 0) {
    return null;
  }
  const provider = searchEngine.toLowerCase();
  if (isSearchProvider(provider)) {
    options.searchEngine = provider;
    return null;
  }
  return `Invalid search engine: ${provider}. Valid options: ${SEARCH_PROVIDERS.join(', ')}`;
}

function isSearchProvider(value: string): value is SearchProvider {
  return SEARCH_PROVIDERS.some((provider) => provider === value);
}
