import { PROVIDER_TIMEOUT_DEFAULTS } from '../utils/networkTimeout.js';
import { configureSearchFromAccount } from '../actions/web.js';
import { SEARCH_PROVIDERS } from '../search/providers.js';
/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import { resolveMouseComposerCursor } from '../ui/mouseReporting.js';
import { KEYBINDING_PROFILE_IDS } from '../keybindings/profiles.js';
import { DEFAULT_TOOL_OUTPUT_MODE, TOOL_OUTPUT_MODES } from '../ui/toolOutput.js';
import { INTERACTION_MODE_SEQUENCE } from '../core/agent/InteractionModeController.js';
import { DEFAULT_STARTUP_INTERACTION_MODE, resolveStartupInteractionMode } from '../startup/modeRouter.js';
import { getCurrentLocale, t } from '../i18n/index.js';
import { getTheme, initTheme, isThemeInitialized, listAvailableThemes, themedFgIfSet } from '../ui/theme/index.js';
import { getDefaultThemeName } from '../ui/theme/themes.js';
import { showModal, showInput, showConfirm, showPassword, type ModalOption } from '../ui/ink/components/Modal.js';
import { saveConfig } from '../config.js';
import { BUILT_IN_PROVIDER_NAMES, type BuiltInProviderName, type LoadedConfig } from '../types.js';
import { DEFAULT_MAX_CONCURRENT_THREADS_PER_SESSION, MAX_CONCURRENT_THREADS_PER_SESSION, isValidSessionThreadLimit } from '../core/agents/SessionThreadBudget.js';
import { TRACE_CONSENT_VERSION } from '../integrations/ahtraces/consent.js';
import { DEFAULT_SUBAGENT_MAX_ITERATIONS, MAX_SUBAGENT_ITERATIONS, isValidSubagentIterationLimit } from '../core/agents/subagentIterations.js';

// ── Types ──────────────────────────────────────────────────────────────

export type SettingType = 'boolean' | 'string' | 'number' | 'enum' | 'password';

export type SettingCategory = 'ui' | 'agent' | 'sessions' | 'permissions' | 'network' | 'telemetry' | 'traces' | 'automode' | 'teams' | 'search';

export interface SettingDef {
  key: string;
  labelKey: string;
  descriptionKey?: string;
  category: SettingCategory;
  type: SettingType;
  enumValues?: string[];
  /** Enum choices that are only known at runtime (installed themes, for example). */
  enumValuesProvider?: () => string[];
  validate?: (v: string) => boolean | string;
  defaultValue?: unknown;
  /** The value in effect when the config key is unset, when it differs from `defaultValue`. */
  resolveCurrent?: (config: LoadedConfig) => unknown;
  /** Applies a saved value to the running process so the change shows without a restart. */
  apply?: (value: unknown) => void;
  redirect?: string;
}

export function resolveSettingEnumValues(setting: SettingDef): string[] {
  return setting.enumValuesProvider?.() ?? setting.enumValues ?? [];
}

/** The value a row shows when the config key is unset. */
export function resolveSettingFallback(setting: SettingDef, config: LoadedConfig): unknown {
  return setting.resolveCurrent?.(config) ?? setting.defaultValue;
}

export interface CategoryDef {
  id: SettingCategory;
  labelKey: string;
}

export interface SettingsCommandContext {
  config: LoadedConfig;
  onSettingChanged?: (change: SettingsChange) => void | Promise<void>;
}

export interface SettingsChange {
  key: string;
  previousValue: unknown;
  value: unknown;
}

const SETTING_KEY_ALIASES: Record<string, string> = {
  max_agents: 'features.multi_agent_v2.max_concurrent_threads_per_session',
  silent_tool_output: 'ui.silentToolOutput',
  render_markdown: 'ui.renderMarkdown',
  markdown_rendering: 'ui.renderMarkdown',
  tool_output_silent: 'ui.silentToolOutput',
  ui_silent_tool_output: 'ui.silentToolOutput',
  'task_list position': 'ui.taskListPosition',
  'task list position': 'ui.taskListPosition',
  task_list_position: 'ui.taskListPosition',
  taskListPosition: 'ui.taskListPosition',
  ui_task_list_position: 'ui.taskListPosition',
  sitrep: 'ui.completionReportEnabled',
  ui_sitrep: 'ui.completionReportEnabled',
  completion_report: 'ui.completionReportEnabled',
  completion_reports: 'ui.completionReportEnabled',
  completionReportEnabled: 'ui.completionReportEnabled',
  completion_report_enabled: 'ui.completionReportEnabled',
  ui_completion_report: 'ui.completionReportEnabled',
  ui_completion_reports: 'ui.completionReportEnabled',
  ui_completion_report_enabled: 'ui.completionReportEnabled',
  'verbs activity': 'ui.activityVerbsEnabled',
  'activity verbs': 'ui.activityVerbsEnabled',
  activity_verbs: 'ui.activityVerbsEnabled',
  verbs_activity: 'ui.activityVerbsEnabled',
  ui_activity_verbs: 'ui.activityVerbsEnabled',
  ui_verbs_activity: 'ui.activityVerbsEnabled',
};

const CONFIG_PROVIDER_NAMES = BUILT_IN_PROVIDER_NAMES.filter(provider => provider !== 'autohandai');

const PROVIDER_CONFIG_FIELD_ALIASES: Record<string, 'apiKey' | 'baseUrl' | 'model'> = {
  apiKey: 'apiKey',
  api_key: 'apiKey',
  apikey: 'apiKey',
  baseUrl: 'baseUrl',
  base_url: 'baseUrl',
  model: 'model',
};

// ── Category Definitions ───────────────────────────────────────────────

export const SETTING_CATEGORIES: CategoryDef[] = [
  { id: 'ui', labelKey: 'commands.settings.categories.ui' },
  { id: 'agent', labelKey: 'commands.settings.categories.agent' },
  { id: 'sessions', labelKey: 'commands.settings.categories.sessions' },
  { id: 'permissions', labelKey: 'commands.settings.categories.permissions' },
  { id: 'network', labelKey: 'commands.settings.categories.network' },
  { id: 'telemetry', labelKey: 'commands.settings.categories.telemetry' },
  { id: 'traces', labelKey: 'commands.settings.categories.traces' },
  { id: 'automode', labelKey: 'commands.settings.categories.automode' },
  { id: 'teams', labelKey: 'commands.settings.categories.teams' },
  { id: 'search', labelKey: 'commands.settings.categories.search' },
];

// ── Settings Registry ──────────────────────────────────────────────────

export const SETTINGS_REGISTRY: SettingDef[] = [
  // UI & Display
  {
    key: 'ui.theme',
    labelKey: 'commands.settings.ui.theme',
    category: 'ui',
    type: 'enum',
    enumValuesProvider: listAvailableThemes,
    defaultValue: getDefaultThemeName(),
    resolveCurrent: () => (isThemeInitialized() ? getTheme().name : undefined),
    apply: (value) => { initTheme(String(value)); },
  },
  { key: 'ui.locale', labelKey: 'commands.settings.ui.locale', category: 'ui', type: 'string', resolveCurrent: () => getCurrentLocale(), redirect: '/language' },
  { key: 'ui.autoConfirm', labelKey: 'commands.settings.ui.autoConfirm', descriptionKey: 'commands.settings.ui.autoConfirmDesc', category: 'ui', type: 'boolean', defaultValue: false },
  { key: 'ui.silentToolOutput', labelKey: 'commands.settings.ui.silentToolOutput', descriptionKey: 'commands.settings.ui.silentToolOutputDesc', category: 'ui', type: 'boolean', defaultValue: false },
  { key: 'ui.taskListPosition', labelKey: 'commands.settings.ui.taskListPosition', descriptionKey: 'commands.settings.ui.taskListPositionDesc', category: 'ui', type: 'enum', enumValues: ['up', 'above-composer'], defaultValue: 'above-composer' },
  { key: 'ui.showThinking', labelKey: 'commands.settings.ui.showThinking', descriptionKey: 'commands.settings.ui.showThinkingDesc', category: 'ui', type: 'boolean', defaultValue: false },
  { key: 'ui.renderMarkdown', labelKey: 'commands.settings.ui.renderMarkdown', descriptionKey: 'commands.settings.ui.renderMarkdownDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.terminalBell', labelKey: 'commands.settings.ui.terminalBell', descriptionKey: 'commands.settings.ui.terminalBellDesc', category: 'ui', type: 'boolean', defaultValue: false },
  { key: 'ui.checkForUpdates', labelKey: 'commands.settings.ui.checkForUpdates', descriptionKey: 'commands.settings.ui.checkForUpdatesDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.showCompletionNotification', labelKey: 'commands.settings.ui.showCompletionNotification', descriptionKey: 'commands.settings.ui.showCompletionNotificationDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.completionReportEnabled', labelKey: 'commands.settings.ui.completionReportEnabled', descriptionKey: 'commands.settings.ui.completionReportEnabledDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.promptSuggestions', labelKey: 'commands.settings.ui.promptSuggestions', descriptionKey: 'commands.settings.ui.promptSuggestionsDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.mouseComposerCursor', labelKey: 'commands.settings.ui.mouseComposerCursor', descriptionKey: 'commands.settings.ui.mouseComposerCursorDesc', category: 'ui', type: 'boolean', defaultValue: resolveMouseComposerCursor(undefined) },
  { key: 'ui.keybindingProfile', labelKey: 'commands.settings.ui.keybindingProfile', descriptionKey: 'commands.settings.ui.keybindingProfileDesc', category: 'ui', type: 'enum', enumValues: [...KEYBINDING_PROFILE_IDS], defaultValue: 'autohand' },
  { key: 'ui.activityVerbsEnabled', labelKey: 'commands.settings.ui.activityVerbsEnabled', descriptionKey: 'commands.settings.ui.activityVerbsEnabledDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.activitySymbol', labelKey: 'commands.settings.ui.activitySymbol', descriptionKey: 'commands.settings.ui.activitySymbolDesc', category: 'ui', type: 'string', defaultValue: '\u2733' },
  { key: 'ui.showTips', labelKey: 'commands.settings.ui.showTips', descriptionKey: 'commands.settings.ui.showTipsDesc', category: 'ui', type: 'boolean', defaultValue: true },
  { key: 'ui.statusLine', labelKey: 'commands.settings.ui.statusLine', descriptionKey: 'commands.settings.ui.statusLineDesc', category: 'ui', type: 'string', redirect: '/statusline' },
  { key: 'ui.statusBar', labelKey: 'commands.settings.ui.statusBar', descriptionKey: 'commands.settings.ui.statusBarDesc', category: 'ui', type: 'string', redirect: '/statusbar' },
  { key: 'ui.updateCheckInterval', labelKey: 'commands.settings.ui.updateCheckInterval', descriptionKey: 'commands.settings.ui.updateCheckIntervalDesc', category: 'ui', type: 'number', defaultValue: 24 },
  // New UI settings go last: the numbered shortcuts of the entries above are muscle memory.
  { key: 'ui.toolOutput', labelKey: 'commands.settings.ui.toolOutput', descriptionKey: 'commands.settings.ui.toolOutputDesc', category: 'ui', type: 'enum', enumValues: [...TOOL_OUTPUT_MODES], defaultValue: DEFAULT_TOOL_OUTPUT_MODE },
  {
    key: 'ui.defaultInteractionMode', labelKey: 'commands.settings.ui.defaultInteractionMode',
    descriptionKey: 'commands.settings.ui.defaultInteractionModeDesc', category: 'ui', type: 'enum',
    enumValues: [...INTERACTION_MODE_SEQUENCE], defaultValue: DEFAULT_STARTUP_INTERACTION_MODE,
    resolveCurrent: config => resolveStartupInteractionMode({
      options: {},
      fullScreenMode: config.features?.fullScreenMode,
      permissionMode: config.permissions?.mode,
      isInteractiveTerminal: true,
    }),
  },

  // Agent Behavior
  { key: 'agent.maxIterations', labelKey: 'commands.settings.agent.maxIterations', descriptionKey: 'commands.settings.agent.maxIterationsDesc', category: 'agent', type: 'number', defaultValue: 100 },
  { key: 'agent.enableRequestQueue', labelKey: 'commands.settings.agent.enableRequestQueue', descriptionKey: 'commands.settings.agent.enableRequestQueueDesc', category: 'agent', type: 'boolean', defaultValue: true },
  { key: 'agent.idleLogoutEnabled', labelKey: 'commands.settings.agent.idleLogoutEnabled', descriptionKey: 'commands.settings.agent.idleLogoutEnabledDesc', category: 'agent', type: 'boolean', defaultValue: true },
  { key: 'agent.sessionRetryLimit', labelKey: 'commands.settings.agent.sessionRetryLimit', descriptionKey: 'commands.settings.agent.sessionRetryLimitDesc', category: 'agent', type: 'number', defaultValue: 3 },
  { key: 'agent.sessionRetryDelay', labelKey: 'commands.settings.agent.sessionRetryDelay', descriptionKey: 'commands.settings.agent.sessionRetryDelayDesc', category: 'agent', type: 'number', defaultValue: 1000 },
  { key: 'agent.debug', labelKey: 'commands.settings.agent.debug', descriptionKey: 'commands.settings.agent.debugDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'features.adaptiveSkills', labelKey: 'commands.settings.agent.adaptiveSkills', descriptionKey: 'commands.settings.agent.adaptiveSkillsDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.learning.enabled', labelKey: 'commands.settings.agent.skillLearning', descriptionKey: 'commands.settings.agent.skillLearningDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.learning.scope', labelKey: 'commands.settings.agent.skillLearningScope', descriptionKey: 'commands.settings.agent.skillLearningScopeDesc', category: 'agent', type: 'enum', enumValues: ['project', 'user'], defaultValue: 'project' },
  {
    key: 'skills.maxInstructionTokens', labelKey: 'commands.settings.agent.skillInstructionBudget',
    descriptionKey: 'commands.settings.agent.skillInstructionBudgetDesc', category: 'agent', type: 'number',
    validate: value => Number.isSafeInteger(Number(value)) && Number(value) > 0 || 'Skill instruction budget must be a positive integer.',
  },
  { key: 'skills.decisions.enabled', labelKey: 'commands.settings.agent.skillDecisions', descriptionKey: 'commands.settings.agent.skillDecisionsDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.decisions.provider', labelKey: 'commands.settings.agent.skillDecisionProvider', descriptionKey: 'commands.settings.agent.skillDecisionProviderDesc', category: 'agent', type: 'string' },
  { key: 'skills.decisions.model', labelKey: 'commands.settings.agent.skillDecisionModel', descriptionKey: 'commands.settings.agent.skillDecisionModelDesc', category: 'agent', type: 'string' },
  { key: 'skills.decisions.selection', labelKey: 'commands.settings.agent.skillSelectionDecision', descriptionKey: 'commands.settings.agent.skillSelectionDecisionDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.decisions.preview', labelKey: 'commands.settings.agent.skillPreviewDecision', descriptionKey: 'commands.settings.agent.skillPreviewDecisionDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.decisions.remotePreview', labelKey: 'commands.settings.agent.skillRemotePreview', descriptionKey: 'commands.settings.agent.skillRemotePreviewDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.decisions.learning', labelKey: 'commands.settings.agent.skillLearningDecision', descriptionKey: 'commands.settings.agent.skillLearningDecisionDesc', category: 'agent', type: 'boolean', defaultValue: false },
  { key: 'skills.decisions.compaction', labelKey: 'commands.settings.agent.skillCompactionDecision', descriptionKey: 'commands.settings.agent.skillCompactionDecisionDesc', category: 'agent', type: 'boolean', defaultValue: false },
  {
    key: 'skills.decisions.timeoutMs', labelKey: 'commands.settings.agent.skillDecisionTimeout',
    descriptionKey: 'commands.settings.agent.skillDecisionTimeoutDesc', category: 'agent', type: 'number',
    validate: value => Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 10_000
      || 'Decision timeout must be an integer between 1 and 10000 milliseconds.',
  },

  {
    key: 'agent.subagentMaxIterations', labelKey: 'commands.settings.agent.subagentMaxIterations',
    descriptionKey: 'commands.settings.agent.subagentMaxIterationsDesc', category: 'agent', type: 'number',
    defaultValue: DEFAULT_SUBAGENT_MAX_ITERATIONS,
    validate: value => isValidSubagentIterationLimit(Number(value)) || `Sub-agent iteration limit must be an integer between 1 and ${MAX_SUBAGENT_ITERATIONS}.`,
  },

  // Concurrent Sessions
  { key: 'sessions.awareness', labelKey: 'commands.settings.sessions.awareness', descriptionKey: 'commands.settings.sessions.awarenessDesc', category: 'sessions', type: 'enum', enumValues: ['passive', 'warn', 'coordinate'], defaultValue: 'warn' },

  // Permissions
  { key: 'permissions.mode', labelKey: 'commands.settings.permissions.mode', descriptionKey: 'commands.settings.permissions.modeDesc', category: 'permissions', type: 'enum', enumValues: ['interactive', 'unrestricted', 'restricted'], defaultValue: 'interactive' },
  { key: 'permissions.rememberSession', labelKey: 'commands.settings.permissions.rememberSession', descriptionKey: 'commands.settings.permissions.rememberSessionDesc', category: 'permissions', type: 'boolean', defaultValue: true },

  // Network
  { key: 'network.maxRetries', labelKey: 'commands.settings.network.maxRetries', descriptionKey: 'commands.settings.network.maxRetriesDesc', category: 'network', type: 'number', defaultValue: 3 },
  { key: 'network.timeout', labelKey: 'commands.settings.network.timeout', descriptionKey: 'commands.settings.network.timeoutDesc', category: 'network', type: 'number', resolveCurrent: () => PROVIDER_TIMEOUT_DEFAULTS, validate: value => value.trim() === '' || (Number.isInteger(Number(value)) && Number(value) >= 5000 && Number(value) <= 600000) || 'Enter 5000-600000 milliseconds, or leave blank for the provider default' },
  { key: 'network.retryDelay', labelKey: 'commands.settings.network.retryDelay', descriptionKey: 'commands.settings.network.retryDelayDesc', category: 'network', type: 'number', defaultValue: 1000 },

  // Telemetry & Reporting
  { key: 'telemetry.enabled', labelKey: 'commands.settings.telemetry.enabled', descriptionKey: 'commands.settings.telemetry.enabledDesc', category: 'telemetry', type: 'boolean', defaultValue: false },
  { key: 'telemetry.enableSessionSync', labelKey: 'commands.settings.telemetry.enableSessionSync', descriptionKey: 'commands.settings.telemetry.enableSessionSyncDesc', category: 'telemetry', type: 'boolean', defaultValue: false },
  { key: 'autoReport.enabled', labelKey: 'commands.settings.telemetry.autoReportEnabled', descriptionKey: 'commands.settings.telemetry.autoReportEnabledDesc', category: 'telemetry', type: 'boolean', defaultValue: true },

  // Agent traces and local Work Map
  { key: 'traces.enabled', labelKey: 'commands.settings.traces.enabled', descriptionKey: 'commands.settings.traces.enabledDesc', category: 'traces', type: 'boolean', defaultValue: false },
  { key: 'traces.cloudSync', labelKey: 'commands.settings.traces.cloudSync', descriptionKey: 'commands.settings.traces.cloudSyncDesc', category: 'traces', type: 'boolean', defaultValue: false },
  { key: 'traces.contentMode', labelKey: 'commands.settings.traces.contentMode', descriptionKey: 'commands.settings.traces.contentModeDesc', category: 'traces', type: 'enum', enumValues: ['metadata', 'full'], defaultValue: 'metadata' },
  { key: 'traces.discoveryMap', labelKey: 'commands.settings.traces.discoveryMap', descriptionKey: 'commands.settings.traces.discoveryMapDesc', category: 'traces', type: 'boolean', defaultValue: true },

  // Auto-mode
  { key: 'automode.maxIterations', labelKey: 'commands.settings.automode.maxIterations', descriptionKey: 'commands.settings.automode.maxIterationsDesc', category: 'automode', type: 'number', defaultValue: 50 },
  { key: 'automode.maxRuntime', labelKey: 'commands.settings.automode.maxRuntime', descriptionKey: 'commands.settings.automode.maxRuntimeDesc', category: 'automode', type: 'number', defaultValue: 120 },
  { key: 'automode.checkpointInterval', labelKey: 'commands.settings.automode.checkpointInterval', descriptionKey: 'commands.settings.automode.checkpointIntervalDesc', category: 'automode', type: 'number', defaultValue: 5 },
  { key: 'automode.useWorktree', labelKey: 'commands.settings.automode.useWorktree', descriptionKey: 'commands.settings.automode.useWorktreeDesc', category: 'automode', type: 'boolean', defaultValue: true },

  // Teams
  {
    key: 'features.multi_agent_v2.max_concurrent_threads_per_session',
    labelKey: 'commands.settings.teams.sessionThreadLimit',
    descriptionKey: 'commands.settings.teams.sessionThreadLimitDesc',
    category: 'teams',
    type: 'number',
    defaultValue: DEFAULT_MAX_CONCURRENT_THREADS_PER_SESSION,
    validate: value => isValidSessionThreadLimit(Number(value))
      || `Session thread limit must be an integer between 1 and ${MAX_CONCURRENT_THREADS_PER_SESSION} (main agent included).`,
  },
  { key: 'teams.enabled', labelKey: 'commands.settings.teams.enabled', descriptionKey: 'commands.settings.teams.enabledDesc', category: 'teams', type: 'boolean', defaultValue: true },
  { key: 'teams.teammateMode', labelKey: 'commands.settings.teams.teammateMode', descriptionKey: 'commands.settings.teams.teammateModeDesc', category: 'teams', type: 'enum', enumValues: ['auto', 'in-process', 'tmux'], defaultValue: 'auto' },
  { key: 'teams.maxTeammates', labelKey: 'commands.settings.teams.maxTeammates', descriptionKey: 'commands.settings.teams.maxTeammatesDesc', category: 'teams', type: 'number', defaultValue: 5 },

  // Search
  { key: 'search.provider', labelKey: 'commands.settings.search.provider', descriptionKey: 'commands.settings.search.providerDesc', category: 'search', type: 'enum', enumValues: [...SEARCH_PROVIDERS], defaultValue: 'browser-profile' },
  { key: 'search.braveApiKey', labelKey: 'commands.settings.search.braveApiKey', descriptionKey: 'commands.settings.search.braveApiKeyDesc', category: 'search', type: 'password' },
  { key: 'search.parallelApiKey', labelKey: 'commands.settings.search.parallelApiKey', descriptionKey: 'commands.settings.search.parallelApiKeyDesc', category: 'search', type: 'password' },
  { key: 'search.keenableApiKey', labelKey: 'commands.settings.search.keenableApiKey', descriptionKey: 'commands.settings.search.keenableApiKeyDesc', category: 'search', type: 'password' },
  { key: 'search.exaApiKey', labelKey: 'commands.settings.search.exaApiKey', descriptionKey: 'commands.settings.search.exaApiKeyDesc', category: 'search', type: 'password' },
];

// ── Utility Functions ──────────────────────────────────────────────────

export function getNestedValue(obj: Record<string, any>, path: string): unknown {
  const parts = path.split('.');
  let current: any = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

export function setNestedValue(obj: Record<string, any>, path: string, value: unknown): void {
  const parts = path.split('.');
  let current: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (current[parts[i]] == null || typeof current[parts[i]] !== 'object') {
      current[parts[i]] = {};
    }
    current = current[parts[i]];
  }
  current[parts[parts.length - 1]] = value;
}

export function normalizeSettingKey(input: string): string {
  const trimmed = input.trim();
  if (SETTING_KEY_ALIASES[trimmed]) {
    return SETTING_KEY_ALIASES[trimmed];
  }
  if (trimmed.startsWith('ui.') && SETTING_KEY_ALIASES[trimmed.replace(/\./g, '_')]) {
    return SETTING_KEY_ALIASES[trimmed.replace(/\./g, '_')];
  }
  return trimmed;
}

function normalizeProviderName(input: string): BuiltInProviderName | null {
  const normalized = input.trim().toLowerCase();
  if (normalized === 'vertex') {
    return 'vertexai';
  }
  return CONFIG_PROVIDER_NAMES.find(provider => provider === normalized) ?? null;
}

function normalizeProviderConfigKey(input: string): { provider: BuiltInProviderName; field: 'apiKey' | 'baseUrl' | 'model' } | null {
  const [providerInput, fieldInput, ...extra] = input.trim().replace(/\s+/g, '.').split('.');
  if (providerInput && fieldInput && extra.length === 0) {
    const provider = normalizeProviderName(providerInput);
    const field = PROVIDER_CONFIG_FIELD_ALIASES[fieldInput];
    if (provider && field) {
      return { provider, field };
    }
  }

  const underscoreInput = input.trim();
  for (const providerName of CONFIG_PROVIDER_NAMES) {
    const prefix = `${providerName}_`;
    if (!underscoreInput.startsWith(prefix)) {
      continue;
    }

    const field = PROVIDER_CONFIG_FIELD_ALIASES[underscoreInput.slice(prefix.length)];
    if (field) {
      return { provider: providerName, field };
    }
  }

  return null;
}

function parseBooleanSetting(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'n', 'off'].includes(normalized)) {
    return false;
  }
  throw new Error(`Expected a boolean value, got "${value}". Use true or false.`);
}

export function parseSettingValue(setting: SettingDef, rawValue: string): unknown {
  if (setting.key === 'network.timeout' && rawValue.trim() === '') return undefined;
  const validation = setting.validate?.(rawValue);
  if (validation !== undefined && validation !== true) {
    throw new Error(typeof validation === 'string' ? validation : `Invalid value for ${setting.key}.`);
  }
  switch (setting.type) {
    case 'boolean':
      return parseBooleanSetting(rawValue);
    case 'number': {
      const value = Number(rawValue);
      if (!Number.isFinite(value)) {
        throw new Error(`Expected a number for ${setting.key}, got "${rawValue}".`);
      }
      return value;
    }
    case 'enum': {
      const choices = resolveSettingEnumValues(setting);
      if (!choices.includes(rawValue)) {
        throw new Error(`Expected one of ${choices.length > 0 ? choices.join(', ') : '(none)'} for ${setting.key}.`);
      }
      return rawValue;
    }
    case 'password':
    case 'string':
      return rawValue;
    default:
      return rawValue;
  }
}

export function setConfigSetting(config: LoadedConfig, keyInput: string, rawValue: string): { key: string; value: unknown } {
  const key = normalizeSettingKey(keyInput);
  if (key === 'provider') {
    const provider = normalizeProviderName(rawValue);
    if (!provider) {
      throw new Error(`Unknown provider "${rawValue}". Use /settings to browse provider setup.`);
    }
    config.provider = provider;
    return { key: 'provider', value: provider };
  }

  if (key === 'tools.maxCommandOutputChars') {
    const value = Number(rawValue);
    if (!Number.isSafeInteger(value) || value < 1024) throw new Error('tools.maxCommandOutputChars must be an integer of at least 1024.');
    config.tools = { ...config.tools, maxCommandOutputChars: value };
    return { key, value };
  }

  const providerConfigKey = normalizeProviderConfigKey(key);
  if (providerConfigKey) {
    const current = config[providerConfigKey.provider];
    const providerConfig = current && typeof current === 'object' ? current : {};
    setNestedValue(providerConfig as Record<string, unknown>, providerConfigKey.field, rawValue);
    setNestedValue(config as unknown as Record<string, unknown>, providerConfigKey.provider, providerConfig);
    return {
      key: `${providerConfigKey.provider}.${providerConfigKey.field}`,
      value: rawValue,
    };
  }

  const setting = SETTINGS_REGISTRY.find(s => s.key === key);
  if (!setting) {
    throw new Error(`Unknown setting "${keyInput}". Use /settings to browse configurable settings.`);
  }
  if (setting.redirect) {
    throw new Error(`Setting "${setting.key}" is managed by ${setting.redirect}.`);
  }

  const value = parseSettingValue(setting, rawValue);
  setNestedValue(config, setting.key, value);
  recordTraceConsent(config, setting.key);
  return { key: setting.key, value };
}

function recordTraceConsent(config: LoadedConfig, settingKey: string): void {
  if (!settingKey.startsWith('traces.')) return;
  config.traces ??= {};
  config.traces.consentVersion = TRACE_CONSENT_VERSION;
}

export function parseConfigSetArgs(parts: string[]): { key: string; value: string } {
  if (parts.length < 2) {
    throw new Error('Usage: autohand config set <key> <value>');
  }
  const value = parts[parts.length - 1];
  const key = parts.slice(0, -1).join(' ');
  return { key, value };
}

export function formatConfigSetResult(result: { key: string; value: unknown }): string {
  const displayValue = result.key.toLowerCase().endsWith('apikey') ? '****' : String(result.value);
  return `Set ${result.key} = ${displayValue}`;
}

export function getSettingsForCategory(category: SettingCategory): SettingDef[] {
  return SETTINGS_REGISTRY.filter(s => s.category === category);
}

export function formatSettingValue(value: unknown, type: SettingType, fallback?: unknown): string {
  if (value == null || value === undefined) {
    if (type === 'password') return chalk.gray('(not set)');
    if (fallback == null) return chalk.gray('(default)');
    return `${formatSettingValue(fallback, type)} ${chalk.gray('(default)')}`;
  }

  switch (type) {
    case 'boolean':
      return value ? chalk.green(t('commands.settings.on')) : chalk.red(t('commands.settings.off'));
    case 'password':
      return typeof value === 'string' && value.length > 0 ? chalk.gray('****') : chalk.gray('(not set)');
    case 'number':
      return themedFgIfSet('commandAccent', String(value), chalk.cyan);
    case 'enum':
    case 'string':
      return themedFgIfSet('commandAccent', String(value), chalk.cyan);
    default:
      return String(value);
  }
}

// ── Command Logic ──────────────────────────────────────────────────────

export async function editSetting(setting: SettingDef, config: LoadedConfig): Promise<boolean> {
  const currentValue = getNestedValue(config, setting.key);

  switch (setting.type) {
    case 'boolean': {
      const current = currentValue ?? setting.defaultValue ?? false;
      const newValue = await showConfirm({
        title: t(setting.labelKey),
        defaultValue: current as boolean,
      });
      if (newValue !== current) {
        setNestedValue(config, setting.key, newValue);
        return true;
      }
      return false;
    }

    case 'enum': {
      const choices = resolveSettingEnumValues(setting);
      const effective = String(currentValue ?? resolveSettingFallback(setting, config) ?? '');
      // The effective value is current even when it comes from the default.
      const options: ModalOption[] = choices.map(v => ({
        label: v === effective ? `${v} (current)` : v,
        value: v,
      }));
      const result = await showModal({
        title: t(setting.labelKey),
        options,
        initialIndex: Math.max(0, choices.indexOf(effective)),
      });
      if (result && result.value !== String(currentValue)) {
        setNestedValue(config, setting.key, result.value);
        return true;
      }
      return false;
    }

    case 'string': {
      const result = await showInput({
        title: t(setting.labelKey),
        defaultValue: String(currentValue ?? setting.defaultValue ?? ''),
      });
      if (result !== null && result !== String(currentValue)) {
        setNestedValue(config, setting.key, result);
        return true;
      }
      return false;
    }

    case 'number': {
      const result = await showInput({
        title: t(setting.labelKey),
        defaultValue: String(currentValue ?? setting.defaultValue ?? ''),
        validate: (v: string) => {
          try {
            parseSettingValue(setting, v);
            return true;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        },
      });
      if (result !== null) {
        const numValue = parseSettingValue(setting, result);
        if (numValue !== currentValue) {
          setNestedValue(config, setting.key, numValue);
          return true;
        }
      }
      return false;
    }

    case 'password': {
      const result = await showPassword({
        title: t(setting.labelKey),
      });
      if (result !== null && result !== String(currentValue ?? '')) {
        setNestedValue(config, setting.key, result);
        return true;
      }
      return false;
    }

    default:
      return false;
  }
}

async function applyPersistedSettingChange(
  ctx: SettingsCommandContext,
  change: SettingsChange,
): Promise<string | undefined> {
  try {
    if (change.key.startsWith('search.')) await configureSearchFromAccount(ctx.config);
    SETTINGS_REGISTRY.find((setting) => setting.key === change.key)?.apply?.(change.value);
    await ctx.onSettingChanged?.(change);
    return undefined;
  } catch (error) {
    return `Setting saved, but runtime update failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function showCategorySettings(category: SettingCategory, ctx: SettingsCommandContext): Promise<void> {
  const { config } = ctx;
  while (true) {
    const settings = getSettingsForCategory(category);

    const options: ModalOption[] = settings.map(s => {
      const value = getNestedValue(config, s.key);
      const display = formatSettingValue(value, s.type, resolveSettingFallback(s, config));
      const label = s.redirect
        ? `${t(s.labelKey)}: ${display} (${s.redirect})`
        : `${t(s.labelKey)}: ${display}`;
      return {
        label,
        value: s.key,
        description: s.descriptionKey ? t(s.descriptionKey) : undefined,
      };
    });

    // Add back option
    options.push({ label: t('commands.settings.back'), value: '__back__' });

    const result = await showModal({
      title: t('commands.settings.selectSetting'),
      options,
    });

    if (!result || result.value === '__back__') return;

    const setting = SETTINGS_REGISTRY.find(s => s.key === result.value);
    if (!setting) return;

    if (setting.redirect) {
      console.log(chalk.gray(`\n${t('commands.settings.redirect', { command: themedFgIfSet('commandAccent', setting.redirect, chalk.cyan) })}\n`));
      continue;
    }

    const updated = structuredClone(config);
    const previousValue = getNestedValue(config, setting.key);
    const changed = await editSetting(setting, updated);
    if (changed) {
      recordTraceConsent(updated, setting.key);
      await saveConfig(updated);
      const value = getNestedValue(updated, setting.key);
      setNestedValue(config, setting.key, value);
      recordTraceConsent(config, setting.key);
      const runtimeWarning = await applyPersistedSettingChange(ctx, {
        key: setting.key,
        previousValue,
        value,
      });
      console.log(chalk.green(`\n${t('commands.settings.saved')}\n`));
      if (runtimeWarning) console.log(chalk.yellow(`${runtimeWarning}\n`));
    }
  }
}

async function configureTaskListPosition(ctx: SettingsCommandContext, args: string[]): Promise<string | null> {
  const { config } = ctx;
  const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.taskListPosition');
  const keyLength = args.findIndex((_, index) =>
    normalizeSettingKey(args.slice(0, index + 1).join(' ')) === 'ui.taskListPosition',
  ) + 1;
  if (!setting || keyLength === 0) {
    return 'Usage: /settings task_list position [up|above-composer]';
  }

  const previousValue = config.ui?.taskListPosition;
  const candidate = { ...config, ui: { ...config.ui } };
  const rawValue = args.slice(keyLength).join(' ');
  if (rawValue) {
    setConfigSetting(candidate, setting.key, rawValue === 'above composer' ? 'above-composer' : rawValue);
  } else if (!await editSetting(setting, candidate)) {
    return null;
  }

  await saveConfig(candidate);
  config.ui ??= {};
  config.ui.taskListPosition = candidate.ui.taskListPosition;
  const runtimeWarning = await applyPersistedSettingChange(ctx, {
    key: setting.key,
    previousValue,
    value: config.ui.taskListPosition,
  });
  return [
    `${t(setting.labelKey)}: ${config.ui.taskListPosition}`,
    runtimeWarning,
  ].filter(Boolean).join('\n');
}

export async function settings(ctx: SettingsCommandContext, args: string[] = []): Promise<string | null> {
  if (args.length > 0) {
    if (args[0] === 'task_list' || args.some((_, index) =>
      normalizeSettingKey(args.slice(0, index + 1).join(' ')) === 'ui.taskListPosition',
    )) {
      return configureTaskListPosition(ctx, args);
    }
    if (args[0] === 'help' || args[0] === '--help') {
      return [
        'Usage: /settings [<key> <value>]',
        '/settings task_list position [up|above-composer]',
        'Open /settings → Teams to configure the session thread limit (main agent included).',
        '/settings features.multi_agent_v2.max_concurrent_threads_per_session 4',
        `Use an integer from 1 to ${MAX_CONCURRENT_THREADS_PER_SESSION}; 1 disables delegation. Default: ${DEFAULT_MAX_CONCURRENT_THREADS_PER_SESSION}.`,
      ].join('\n');
    }
    try {
      if (args.length < 2) return 'Usage: /settings <key> <value>. Use /settings help for examples.';
      const { key, value } = parseConfigSetArgs(args);
      const normalizedKey = normalizeSettingKey(key);
      const previousValue = getNestedValue(ctx.config, normalizedKey);
      const updated = structuredClone(ctx.config);
      const result = setConfigSetting(updated, key, value);
      await saveConfig(updated);
      setNestedValue(ctx.config, result.key, result.value);
      recordTraceConsent(ctx.config, result.key);
      const runtimeWarning = await applyPersistedSettingChange(ctx, {
        key: result.key,
        previousValue,
        value: result.value,
      });
      return [formatConfigSetResult(result), runtimeWarning].filter(Boolean).join('\n');
    } catch (error) {
      return `Settings not saved: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  console.log(themedFgIfSet('commandAccent', `\n${t('commands.settings.title')}\n`, chalk.cyan));

  while (true) {
    const options: ModalOption[] = SETTING_CATEGORIES.map(cat => ({
      label: t(cat.labelKey),
      value: cat.id,
    }));

    const result = await showModal({
      title: t('commands.settings.selectCategory'),
      options,
    });

    if (!result) return null;

    await showCategorySettings(result.value as SettingCategory, ctx);
  }
}

export const metadata = {
  command: '/settings',
  description: 'configure autohand settings',
  implemented: true,
};
