/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SETTINGS_REGISTRY,
  SETTING_CATEGORIES,
  getNestedValue,
  setNestedValue,
  setConfigSetting,
  parseConfigSetArgs,
  parseSettingValue,
  formatConfigSetResult,
  getSettingsForCategory,
  formatSettingValue,
  resolveSettingEnumValues,
  resolveSettingFallback,
  type SettingCategory,
} from '../../src/commands/settings.js';
import stripAnsi from 'strip-ansi';
import { resolveMouseComposerCursor } from '../../src/ui/mouseReporting.js';
import { resolveAwarenessTier } from '../../src/session/peers/PeerWarnings.js';
import type { LoadedConfig } from '../../src/types.js';

describe('getNestedValue', () => {
  it('reads a top-level key', () => {
    expect(getNestedValue({ foo: 'bar' }, 'foo')).toBe('bar');
  });

  it('reads a nested key', () => {
    expect(getNestedValue({ ui: { theme: 'dark' } }, 'ui.theme')).toBe('dark');
  });

  it('returns undefined for missing path', () => {
    expect(getNestedValue({}, 'ui.theme')).toBeUndefined();
  });

  it('returns undefined for partially missing path', () => {
    expect(getNestedValue({ ui: {} }, 'ui.theme')).toBeUndefined();
  });

  it('handles deeply nested paths', () => {
    const obj = { a: { b: { c: 42 } } };
    expect(getNestedValue(obj, 'a.b.c')).toBe(42);
  });
});

describe('setNestedValue', () => {
  it('sets a top-level key', () => {
    const obj: any = {};
    setNestedValue(obj, 'foo', 'bar');
    expect(obj.foo).toBe('bar');
  });

  it('sets a nested key', () => {
    const obj: any = { ui: {} };
    setNestedValue(obj, 'ui.theme', 'light');
    expect(obj.ui.theme).toBe('light');
  });

  it('creates intermediate objects if missing', () => {
    const obj: any = {};
    setNestedValue(obj, 'ui.theme', 'dark');
    expect(obj.ui.theme).toBe('dark');
  });

  it('overwrites existing value', () => {
    const obj: any = { ui: { theme: 'dark' } };
    setNestedValue(obj, 'ui.theme', 'light');
    expect(obj.ui.theme).toBe('light');
  });

  it('handles deeply nested paths', () => {
    const obj: any = {};
    setNestedValue(obj, 'a.b.c', 99);
    expect(obj.a.b.c).toBe(99);
  });
});

describe('SETTINGS_REGISTRY', () => {
  it('keeps adaptive skills, automatic learning, and every remote decision opt-in separate and off by default', () => {
    const config: LoadedConfig = { configPath: '/tmp/config.json', skills: { decisions: { enabled: false, provider: 'openai', model: 'fixture-model' } } };
    const keys = ['features.adaptiveSkills', 'skills.learning.enabled', 'skills.decisions.enabled', 'skills.decisions.selection',
      'skills.decisions.preview', 'skills.decisions.learning', 'skills.decisions.compaction', 'skills.decisions.remotePreview'];
    for (const key of keys) expect(SETTINGS_REGISTRY.find(setting => setting.key === key)).toMatchObject({ type: 'boolean', defaultValue: false });
    expect(setConfigSetting(config, 'features.adaptiveSkills', 'true')).toEqual({ key: 'features.adaptiveSkills', value: true });
    expect(config.skills?.learning?.enabled).toBeUndefined();
    expect(config.skills?.decisions).toEqual({ enabled: false, provider: 'openai', model: 'fixture-model' });
    expect(setConfigSetting(config, 'skills.learning.enabled', 'false')).toEqual({ key: 'skills.learning.enabled', value: false });
    expect(config.skills?.decisions?.enabled).toBe(false);
  });

  it('configures decision routing and bounded budgets without enabling remote work', () => {
    const config: LoadedConfig = { configPath: '/tmp/config.json' };
    setConfigSetting(config, 'skills.decisions.provider', 'openai');
    setConfigSetting(config, 'skills.decisions.model', 'fixture-model');
    setConfigSetting(config, 'skills.decisions.timeoutMs', '1200');
    setConfigSetting(config, 'skills.maxInstructionTokens', '4096');
    setConfigSetting(config, 'skills.learning.scope', 'project');
    expect(config.skills).toEqual({ decisions: { provider: 'openai', model: 'fixture-model', timeoutMs: 1200 },
      maxInstructionTokens: 4096, learning: { scope: 'project' } });
    expect(() => setConfigSetting(config, 'skills.decisions.timeoutMs', '10001')).toThrow(/1.*10000/);
    expect(() => setConfigSetting(config, 'skills.maxInstructionTokens', '0')).toThrow(/positive integer/i);
    expect(() => setConfigSetting(config, 'skills.learning.scope', 'public')).toThrow();
    expect(config.skills?.decisions?.enabled).toBeUndefined();
  });

  it('lets timeout editing retain provider defaults and validates explicit budgets', () => {
    const setting = SETTINGS_REGISTRY.find(setting => setting.key === 'network.timeout')!;
    expect(setting.defaultValue).toBeUndefined();
    expect(parseSettingValue(setting, '')).toBeUndefined();
    expect(parseSettingValue(setting, '600000')).toBe(600000);
    expect(() => parseSettingValue(setting, '600001')).toThrow();
  });
  it('shows provider defaults for an unset network timeout', () => {
    const setting = SETTINGS_REGISTRY.find(setting => setting.key === 'network.timeout')!;
    expect(resolveSettingFallback(setting, { provider: 'autohandai', configPath: 'unused' })).toBe('provider default');
  });

  it('shows the startup mode that applies to the configured screen', () => {
    const setting = SETTINGS_REGISTRY.find(setting => setting.key === 'ui.defaultInteractionMode')!;
    const config: LoadedConfig = { provider: 'openrouter', configPath: '/tmp/config.json' };
    expect(resolveSettingFallback(setting, config)).toBe('automode');
    expect(resolveSettingFallback(setting, { ...config, features: { fullScreenMode: false } })).toBe('default');
  });

  it('keeps the numbered shortcut of the first UI settings stable and appends new ones', () => {
    const uiKeys = SETTINGS_REGISTRY.filter((setting) => setting.category === 'ui').map((setting) => setting.key);

    // /settings numbers these 1-9; scenarios and habits depend on the numbers.
    expect(uiKeys.slice(0, 9)).toEqual([
      'ui.theme', 'ui.locale', 'ui.autoConfirm', 'ui.silentToolOutput', 'ui.taskListPosition',
      'ui.showThinking', 'ui.renderMarkdown', 'ui.terminalBell', 'ui.checkForUpdates',
    ]);
    expect(uiKeys.slice(-2)).toEqual(['ui.toolOutput', 'ui.defaultInteractionMode']);
  });

  it('has entries for all categories', () => {
    const registeredCategories = new Set(SETTINGS_REGISTRY.map(s => s.category));
    for (const cat of SETTING_CATEGORIES) {
      expect(registeredCategories.has(cat.id)).toBe(true);
    }
  });

  it('every entry has required fields', () => {
    for (const setting of SETTINGS_REGISTRY) {
      expect(setting.key).toBeTruthy();
      expect(setting.labelKey).toBeTruthy();
      expect(setting.category).toBeTruthy();
      expect(setting.type).toBeTruthy();
      expect(['boolean', 'string', 'number', 'enum', 'password'].includes(setting.type)).toBe(true);
    }
  });

  it('offers every installed theme for ui.theme and applies the choice live', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.theme');
    expect(setting).toMatchObject({ category: 'ui', type: 'enum', defaultValue: 'aurora' });
    expect(setting?.redirect).toBeUndefined();
    const choices = resolveSettingEnumValues(setting!);
    expect(choices).toContain('aurora');
    expect(choices).toContain('dracula');
    expect(typeof setting?.apply).toBe('function');
  });

  it('enum settings have enumValues defined', () => {
    const enums = SETTINGS_REGISTRY.filter(s => s.type === 'enum');
    for (const setting of enums) {
      expect(resolveSettingEnumValues(setting).length).toBeGreaterThan(0);
    }
  });

  it('offers the keybinding profile as an enum over every known profile', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.keybindingProfile');
    expect(setting).toMatchObject({ category: 'ui', type: 'enum', defaultValue: 'autohand' });
    expect(setting?.enumValues).toEqual([
      'autohand', 'claude-code', 'codex', 'cursor', 'antigravity', 'devin', 'factory',
    ]);
  });

  it('redirect settings have redirect field', () => {
    const redirects = SETTINGS_REGISTRY.filter(s => s.redirect);
    expect(redirects.length).toBeGreaterThan(0);
    for (const setting of redirects) {
      expect(setting.redirect).toMatch(/^\//);
    }
  });

  it('has no duplicate keys', () => {
    const keys = SETTINGS_REGISTRY.map(s => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('exposes a nine-thread session budget in Teams settings', () => {
    expect(SETTINGS_REGISTRY.find(setting => setting.key === 'features.multi_agent_v2.max_concurrent_threads_per_session'))
      .toMatchObject({ category: 'teams', type: 'number', defaultValue: 9 });
  });

  it('exposes separate local tracing, cloud sync, content, and Work Map controls', () => {
    expect(SETTINGS_REGISTRY.filter((setting) => setting.key.startsWith('traces.'))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'traces.enabled', type: 'boolean', defaultValue: false }),
        expect.objectContaining({ key: 'traces.cloudSync', type: 'boolean', defaultValue: false }),
        expect.objectContaining({
          key: 'traces.contentMode',
          type: 'enum',
          enumValues: ['metadata', 'full'],
          defaultValue: 'metadata',
        }),
        expect.objectContaining({ key: 'traces.discoveryMap', type: 'boolean', defaultValue: true }),
      ]),
    );
  });

  it('surfaces legacy full-session history sync as a separate off-by-default consent', () => {
    expect(SETTINGS_REGISTRY.find((setting) => setting.key === 'telemetry.enableSessionSync'))
      .toMatchObject({ category: 'telemetry', type: 'boolean', defaultValue: false });
  });

  it('exposes silent tool output as an off-by-default UI setting', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.silentToolOutput');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'boolean',
      defaultValue: false,
    });
  });

  it('exposes markdown rendering as an on-by-default UI setting', () => {
    expect(SETTINGS_REGISTRY.find(s => s.key === 'ui.renderMarkdown')).toMatchObject({
      category: 'ui',
      type: 'boolean',
      defaultValue: true,
    });
  });

  it('turns markdown rendering off and on through its key or the render_markdown alias', () => {
    const config = { configPath: '/tmp/config.json' } as LoadedConfig;

    expect(setConfigSetting(config, 'ui.renderMarkdown', 'false')).toEqual({ key: 'ui.renderMarkdown', value: false });
    expect(config.ui?.renderMarkdown).toBe(false);
    expect(setConfigSetting(config, 'render_markdown', 'on')).toEqual({ key: 'ui.renderMarkdown', value: true });
    expect(config.ui?.renderMarkdown).toBe(true);
  });

  it('records current consent when a trace setting is changed directly', () => {
    const config = { configPath: '/tmp/config.json' } as LoadedConfig;

    expect(setConfigSetting(config, 'traces.enabled', 'true')).toEqual({
      key: 'traces.enabled',
      value: true,
    });
    expect(config.traces).toMatchObject({ enabled: true, consentVersion: 1 });
  });

  it('exposes activity verbs as an on-by-default UI setting', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.activityVerbsEnabled');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'boolean',
      defaultValue: true,
    });
  });

  it('exposes task list placement as an above-composer-by-default UI setting', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.taskListPosition');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'enum',
      enumValues: ['up', 'above-composer'],
      defaultValue: 'above-composer',
    });
  });

  it('exposes status line as a UI setting routed to /statusline', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.statusLine');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'string',
      redirect: '/statusline',
    });
  });

  it('exposes completion reports as an on-by-default UI setting', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.completionReportEnabled');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'boolean',
      defaultValue: true,
    });
  });

  it('exposes mouse composer cursor editing as a UI setting whose default follows the terminal', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'ui.mouseComposerCursor');
    expect(setting).toMatchObject({
      category: 'ui',
      type: 'boolean',
    });
    // The default is decided at runtime: on outside iTerm2, off inside it.
    // The terminal matrix itself is covered by tests/ui/mouseReporting.test.ts.
    expect(setting?.defaultValue).toBe(resolveMouseComposerCursor(undefined));
  });

  it('exposes idle logout as an on-by-default agent setting', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'agent.idleLogoutEnabled');
    expect(setting).toMatchObject({
      category: 'agent',
      type: 'boolean',
      defaultValue: true,
    });
  });

  it('exposes concurrent session awareness as a warn-by-default enum', () => {
    const setting = SETTINGS_REGISTRY.find(s => s.key === 'sessions.awareness');
    expect(setting).toMatchObject({
      category: 'sessions',
      type: 'enum',
      enumValues: ['passive', 'warn', 'coordinate'],
      defaultValue: 'warn',
    });
  });
});

describe('resolveAwarenessTier', () => {
  it('uses warn when the setting is absent or invalid', () => {
    expect(resolveAwarenessTier({ configPath: '/tmp/config.json' } as LoadedConfig)).toBe('warn');
    expect(resolveAwarenessTier({
      configPath: '/tmp/config.json',
      sessions: { awareness: 'invalid' },
    } as unknown as LoadedConfig)).toBe('warn');
  });
});

describe('setConfigSetting', () => {
  it.each(['features.multi_agent_v2.max_concurrent_threads_per_session', 'max_agents'])('sets the session budget using %s', (key) => {
    const config = createMockConfig();

    expect(setConfigSetting(config, key, '4')).toEqual({
      key: 'features.multi_agent_v2.max_concurrent_threads_per_session', value: 4,
    });
    expect(config.features.multi_agent_v2.max_concurrent_threads_per_session).toBe(4);
    expect(config.teams.maxTeammates).toBe(5);
  });

  it.each(['0', '-1', '65', '1.5', '', 'many'])('rejects invalid thread limit %j without mutation', (value) => {
    const config = createMockConfig();

    expect(() => setConfigSetting(config, 'max_agents', value)).toThrow('integer between 1 and 64');
    expect(config.features).toBeUndefined();
  });

  it('enables mouse composer cursor editing from its dotted config key', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'ui.mouseComposerCursor', 'true');

    expect(result).toEqual({
      key: 'ui.mouseComposerCursor',
      value: true,
    });
    expect(config.ui.mouseComposerCursor).toBe(true);
  });

  it('maps silent_tool_output to ui.silentToolOutput', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'silent_tool_output', 'true');

    expect(result).toEqual({
      key: 'ui.silentToolOutput',
      value: true,
    });
    expect(config.ui.silentToolOutput).toBe(true);
  });

  it('maps verbs activity to ui.activityVerbsEnabled', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'verbs activity', 'false');

    expect(result).toEqual({
      key: 'ui.activityVerbsEnabled',
      value: false,
    });
    expect(config.ui.activityVerbsEnabled).toBe(false);
  });

  it('maps task_list position to ui.taskListPosition', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'task_list position', 'up');

    expect(result).toEqual({
      key: 'ui.taskListPosition',
      value: 'up',
    });
    expect(config.ui.taskListPosition).toBe('up');
  });

  it('maps sitrep to ui.completionReportEnabled', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'sitrep', 'false');

    expect(result).toEqual({
      key: 'ui.completionReportEnabled',
      value: false,
    });
    expect(config.ui.completionReportEnabled).toBe(false);
  });

  it('maps completion_report to ui.completionReportEnabled', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'completion_report', 'true');

    expect(result).toEqual({
      key: 'ui.completionReportEnabled',
      value: true,
    });
    expect(config.ui.completionReportEnabled).toBe(true);
  });

  it('maps completionReportEnabled to ui.completionReportEnabled', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'completionReportEnabled', 'false');

    expect(result).toEqual({
      key: 'ui.completionReportEnabled',
      value: false,
    });
    expect(config.ui.completionReportEnabled).toBe(false);
  });

  it('sets the top-level provider from config set provider', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'provider', 'openrouter');

    expect(result).toEqual({
      key: 'provider',
      value: 'openrouter',
    });
    expect(config.provider).toBe('openrouter');
  });

  it('sets provider API keys from dotted config keys', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'openrouter.apiKey', 'sk-openrouter');

    expect(result).toEqual({
      key: 'openrouter.apiKey',
      value: 'sk-openrouter',
    });
    expect(config.openrouter.apiKey).toBe('sk-openrouter');
  });

  it('sets Anthropic provider config through the shared provider key parser', () => {
    const config = createMockConfig();

    expect(setConfigSetting(config, 'anthropic.apiKey', 'sk-ant-key')).toEqual({
      key: 'anthropic.apiKey',
      value: 'sk-ant-key',
    });
    expect(setConfigSetting(config, 'anthropic_model', 'claude-sonnet-5')).toEqual({
      key: 'anthropic.model',
      value: 'claude-sonnet-5',
    });
    expect(config.anthropic).toEqual({
      apiKey: 'sk-ant-key',
      model: 'claude-sonnet-5',
    });
  });

  it('sets provider API keys from space-separated config keys', () => {
    const config = createMockConfig();

    const result = setConfigSetting(config, 'openrouter apiKey', 'sk-openrouter');

    expect(result).toEqual({
      key: 'openrouter.apiKey',
      value: 'sk-openrouter',
    });
    expect(config.openrouter.apiKey).toBe('sk-openrouter');
  });
});

describe('parseConfigSetArgs', () => {
  it('keeps existing one-token setting keys working', () => {
    expect(parseConfigSetArgs(['silent_tool_output', 'true'])).toEqual({
      key: 'silent_tool_output',
      value: 'true',
    });
  });

  it('parses multi-word setting keys with the final token as the value', () => {
    expect(parseConfigSetArgs(['verbs', 'activity', 'false'])).toEqual({
      key: 'verbs activity',
      value: 'false',
    });
  });
});

describe('formatConfigSetResult', () => {
  it('redacts API keys in command output', () => {
    expect(formatConfigSetResult({ key: 'openrouter.apiKey', value: 'sk-openrouter' })).toBe('Set openrouter.apiKey = ****');
  });

  it('keeps non-secret values visible in command output', () => {
    expect(formatConfigSetResult({ key: 'provider', value: 'openrouter' })).toBe('Set provider = openrouter');
  });
});

describe('getSettingsForCategory', () => {
  it('returns only settings for the given category', () => {
    const uiSettings = getSettingsForCategory('ui');
    expect(uiSettings.length).toBeGreaterThan(0);
    for (const s of uiSettings) {
      expect(s.category).toBe('ui');
    }
  });

  it('offers idle tips as a UI toggle that is on by default', () => {
    const showTips = getSettingsForCategory('ui').find((setting) => setting.key === 'ui.showTips');
    expect(showTips).toMatchObject({ type: 'boolean', defaultValue: true });
  });

  it('returns empty array for unknown category', () => {
    expect(getSettingsForCategory('nonexistent' as SettingCategory)).toEqual([]);
  });
});

describe('formatSettingValue', () => {
  it('formats boolean true', () => {
    const result = formatSettingValue(true, 'boolean');
    expect(result).toContain('on');
  });

  it('formats boolean false', () => {
    const result = formatSettingValue(false, 'boolean');
    expect(result).toContain('off');
  });

  it('formats undefined as default indicator', () => {
    const result = formatSettingValue(undefined, 'boolean');
    expect(result).toBeTruthy();
  });

  it('shows the effective value with a default marker when the key is unset', () => {
    expect(formatSettingValue(undefined, 'boolean', true)).toMatch(/on.*\(default\)/);
    expect(formatSettingValue(undefined, 'enum', 'aurora')).toMatch(/aurora.*\(default\)/);
    expect(formatSettingValue(undefined, 'number', 24)).toMatch(/24.*\(default\)/);
    expect(formatSettingValue(false, 'boolean', true)).not.toContain('(default)');
  });

  it('formats string value', () => {
    const result = formatSettingValue('dark', 'string');
    expect(result).toContain('dark');
  });

  it('formats number value', () => {
    const result = formatSettingValue(100, 'number');
    expect(result).toContain('100');
  });

  it('masks password value', () => {
    const result = formatSettingValue('sk-secret-key', 'password');
    expect(result).not.toContain('sk-secret-key');
    expect(result).toContain('****');
  });

  it('shows not set for empty password', () => {
    const result = formatSettingValue(undefined, 'password');
    expect(result).toBeTruthy();
  });
});

// ── Integration Tests ──────────────────────────────────────────────────

vi.mock('../../src/ui/ink/components/Modal.js', () => ({
  showModal: vi.fn(),
  showInput: vi.fn(),
  showConfirm: vi.fn(),
  showPassword: vi.fn(),
}));

vi.mock('../../src/config.js', () => ({
  saveConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/ui/theme/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/ui/theme/index.js')>('../../src/ui/theme/index.js');
  return { ...actual, initTheme: vi.fn() };
});

// Dynamic imports to get mocked versions
const { showModal: mockShowModal, showInput: mockShowInput, showConfirm: mockShowConfirm, showPassword: mockShowPassword } = await import('../../src/ui/ink/components/Modal.js');
const { saveConfig: mockSaveConfig } = await import('../../src/config.js');
const { initTheme: mockInitTheme } = await import('../../src/ui/theme/index.js');
const { settings: settingsCmd } = await import('../../src/commands/settings.js');

function createMockConfig(): any {
  return {
    configPath: '/tmp/test/config.json',
    ui: { theme: 'dark', terminalBell: true, autoConfirm: false },
    agent: { maxIterations: 100, debug: false },
    permissions: { mode: 'interactive' },
    network: { maxRetries: 3, timeout: 30000 },
    telemetry: { enabled: false },
    automode: { maxIterations: 50 },
    teams: { enabled: true, maxTeammates: 5 },
    search: { provider: 'google' },
  };
}

describe('settings command integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(mockSaveConfig).mockResolvedValue(undefined);
  });

  it('persists a direct session thread setting without opening a modal', async () => {
    const config = createMockConfig();

    const result = await settingsCmd({ config }, ['features.multi_agent_v2.max_concurrent_threads_per_session', '4']);

    expect(result).toContain('Set features.multi_agent_v2.max_concurrent_threads_per_session = 4');
    expect(config.features.multi_agent_v2.max_concurrent_threads_per_session).toBe(4);
    expect(mockShowModal).not.toHaveBeenCalled();
    expect(mockSaveConfig).toHaveBeenCalledWith(config);
  });

  it('reports invalid direct settings without writing configuration', async () => {
    const config = createMockConfig();

    const result = await settingsCmd({ config }, ['max_agents', '0']);

    expect(result).toContain('integer between 1 and 64');
    expect(mockSaveConfig).not.toHaveBeenCalled();
    expect(mockShowModal).not.toHaveBeenCalled();
  });

  it('keeps the live configuration unchanged when saving a direct setting fails', async () => {
    const config = createMockConfig();
    const onSettingChanged = vi.fn();
    vi.mocked(mockSaveConfig).mockRejectedValueOnce(new Error('disk unavailable'));

    const result = await settingsCmd({ config, onSettingChanged }, ['max_agents', '4']);

    expect(result).toContain('Settings not saved: disk unavailable');
    expect(config.features).toBeUndefined();
    expect(onSettingChanged).not.toHaveBeenCalled();
  });

  it('notifies runtime owners only after a direct setting is persisted', async () => {
    const config = createMockConfig();
    const onSettingChanged = vi.fn();
    vi.mocked(mockSaveConfig).mockImplementationOnce(async () => {
      expect(onSettingChanged).not.toHaveBeenCalled();
    });

    const result = await settingsCmd({ config, onSettingChanged }, ['telemetry.enabled', 'true']);

    expect(result).toBe('Set telemetry.enabled = true');
    expect(config.telemetry.enabled).toBe(true);
    expect(onSettingChanged).toHaveBeenCalledWith({
      key: 'telemetry.enabled',
      previousValue: false,
      value: true,
    });
  });

  it('reports a post-save runtime failure without claiming the setting was not persisted', async () => {
    const config = createMockConfig();
    const onSettingChanged = vi.fn(async () => { throw new Error('ahtraces unavailable'); });

    const result = await settingsCmd({ config, onSettingChanged }, ['traces.enabled', 'true']);

    expect(result).toBe('Set traces.enabled = true\nSetting saved, but runtime update failed: ahtraces unavailable');
    expect(config.traces.enabled).toBe(true);
    expect(mockSaveConfig).toHaveBeenCalledOnce();
  });

  it('records current consent when traces are changed through the settings menu', async () => {
    vi.mocked(mockShowModal)
      .mockResolvedValueOnce({ label: 'Agent traces', value: 'traces' })
      .mockResolvedValueOnce({ label: 'Enable agent traces', value: 'traces.enabled' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    vi.mocked(mockShowConfirm).mockResolvedValueOnce(true);
    const config = createMockConfig();

    await settingsCmd({ config });

    expect(config.traces).toMatchObject({ enabled: true, consentVersion: 1 });
    expect(mockSaveConfig).toHaveBeenCalledWith(expect.objectContaining({
      traces: expect.objectContaining({ enabled: true, consentVersion: 1 }),
    }));
  });

  it('documents the canonical thread setting in command help', async () => {
    const result = await settingsCmd({ config: createMockConfig() }, ['help']);

    expect(result).toContain('/settings features.multi_agent_v2.max_concurrent_threads_per_session 4');
    expect(result).toContain('main agent');
    expect(mockShowModal).not.toHaveBeenCalled();
  });

  it('validates and saves the session budget through Teams settings', async () => {
    vi.mocked(mockShowModal)
      .mockResolvedValueOnce({ label: 'Teams', value: 'teams' })
      .mockResolvedValueOnce({ label: 'Session thread limit (main agent included)', value: 'features.multi_agent_v2.max_concurrent_threads_per_session' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    vi.mocked(mockShowInput).mockImplementationOnce(async (options) => {
      expect(options.defaultValue).toBe('9');
      expect(options.validate?.('1')).toBe(true);
      expect(options.validate?.('64')).toBe(true);
      expect(options.validate?.('0')).toContain('integer between 1 and 64');
      expect(options.validate?.('1.5')).toContain('integer between 1 and 64');
      expect(options.validate?.('65')).toContain('integer between 1 and 64');
      return '4';
    });
    const config = createMockConfig();

    await settingsCmd({ config });

    expect(config.features.multi_agent_v2.max_concurrent_threads_per_session).toBe(4);
    expect(mockSaveConfig).toHaveBeenCalledWith(config);
  });

  it('keeps the live thread limit unchanged when saving a Teams edit fails', async () => {
    vi.mocked(mockShowModal)
      .mockResolvedValueOnce({ label: 'Teams', value: 'teams' })
      .mockResolvedValueOnce({ label: 'Session thread limit', value: 'features.multi_agent_v2.max_concurrent_threads_per_session' });
    vi.mocked(mockShowInput).mockResolvedValueOnce('4');
    vi.mocked(mockSaveConfig).mockRejectedValueOnce(new Error('disk unavailable'));
    const config = createMockConfig();

    await expect(settingsCmd({ config })).rejects.toThrow('disk unavailable');

    expect(config.features).toBeUndefined();
  });

  it.each([
    { args: ['task_list', 'position', 'up'], expected: 'up' },
    { args: ['task_list', 'position', 'above-composer'], expected: 'above-composer' },
    { args: ['task_list', 'position', 'above', 'composer'], expected: 'above-composer' },
    { args: ['ui.taskListPosition', 'up'], expected: 'up' },
  ])('sets task list position directly with $args', async ({ args, expected }) => {
    const config = createMockConfig();
    const originalUi = config.ui;

    const result = await settingsCmd({ config }, args);

    expect(result).toBe(`Task list position: ${expected}`);
    expect(config.ui.taskListPosition).toBe(expected);
    expect(config.ui).toBe(originalUi);
    expect(config.ui.theme).toBe('dark');
    expect(mockSaveConfig).toHaveBeenCalledOnce();
    expect(mockSaveConfig).toHaveBeenCalledWith(expect.objectContaining({
      configPath: config.configPath,
      ui: expect.objectContaining({ taskListPosition: expected, theme: 'dark' }),
    }));
    expect(mockShowModal).not.toHaveBeenCalled();
  });

  it('opens only the position picker when its value is omitted', async () => {
    vi.mocked(mockShowModal).mockResolvedValueOnce({ label: 'up', value: 'up' });
    const config = createMockConfig();

    expect(await settingsCmd({ config }, ['task_list', 'position']))
      .toBe('Task list position: up');

    expect(mockShowModal).toHaveBeenCalledOnce();
    expect(mockShowModal).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Task list position',
      options: [{ label: 'up', value: 'up' }, { label: 'above-composer (current)', value: 'above-composer' }],
    }));
    expect(config.ui.taskListPosition).toBe('up');
  });

  it('creates UI settings when they were not configured', async () => {
    const config: LoadedConfig = { configPath: '/tmp/test/config.json' };

    expect(await settingsCmd({ config }, ['task_list', 'position', 'up']))
      .toBe('Task list position: up');
    expect(config.ui?.taskListPosition).toBe('up');
  });

  it('does not save or change the position when its picker is cancelled', async () => {
    vi.mocked(mockShowModal).mockResolvedValueOnce(null);
    const config = createMockConfig();

    expect(await settingsCmd({ config }, ['task_list', 'position'])).toBeNull();

    expect(config.ui.taskListPosition).toBeUndefined();
    expect(mockSaveConfig).not.toHaveBeenCalled();
  });

  it('rejects invalid positions without opening a modal or saving', async () => {
    const config = createMockConfig();

    await expect(settingsCmd({ config }, ['task_list', 'position', 'below']))
      .rejects.toThrow('Expected one of up, above-composer');

    expect(config.ui.taskListPosition).toBeUndefined();
    expect(mockSaveConfig).not.toHaveBeenCalled();
    expect(mockShowModal).not.toHaveBeenCalled();
  });

  it('returns usage for an unrecognized settings argument', async () => {
    const config = createMockConfig();

    expect(await settingsCmd({ config }, ['task_list', 'location', 'up']))
      .toContain('/settings task_list position [up|above-composer]');

    expect(mockSaveConfig).not.toHaveBeenCalled();
    expect(mockShowModal).not.toHaveBeenCalled();
  });

  it.each([['task_list', 'position', 'up'], ['task_list', 'position']])(
    'preserves the live configuration when saving fails (%s %s %s)',
    async (...args) => {
      const config = createMockConfig();
      config.ui.taskListPosition = 'above-composer';
      if (args.length === 2) {
        vi.mocked(mockShowModal).mockResolvedValueOnce({ label: 'up', value: 'up' });
      }
      vi.mocked(mockSaveConfig).mockRejectedValueOnce(new Error('disk full'));

      await expect(settingsCmd({ config }, args)).rejects.toThrow('disk full');

      expect(config.ui.taskListPosition).toBe('above-composer');
    },
  );

  it('exits when user presses ESC at category level', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(mockShowModal).toHaveBeenCalledOnce();
  });

  it('shows settings for selected category then returns on back', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(mockShowModal).toHaveBeenCalledTimes(3);
  });

  it('toggles boolean setting and saves', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Terminal bell: on', value: 'ui.terminalBell' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    (mockShowConfirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(config.ui.terminalBell).toBe(false);
    expect(mockSaveConfig).toHaveBeenCalled();
  });

  it('edits enum setting and saves', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'Permissions', value: 'permissions' })
      .mockResolvedValueOnce({ label: 'Permission mode', value: 'permissions.mode' })
      .mockResolvedValueOnce({ label: 'unrestricted', value: 'unrestricted' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(config.permissions.mode).toBe('unrestricted');
    expect(mockSaveConfig).toHaveBeenCalled();
  });

  it('edits task list position and saves it through UI settings', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Task list position', value: 'ui.taskListPosition' })
      .mockResolvedValueOnce({ label: 'up', value: 'up' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();

    await settingsCmd({ config });

    expect(config.ui.taskListPosition).toBe('up');
    expect(mockSaveConfig).toHaveBeenCalled();
  });

  it('edits number setting and saves', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'Network', value: 'network' })
      .mockResolvedValueOnce({ label: 'Timeout (ms)', value: 'network.timeout' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    (mockShowInput as ReturnType<typeof vi.fn>).mockResolvedValueOnce('60000');
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(config.network.timeout).toBe(60000);
    expect(mockSaveConfig).toHaveBeenCalled();
  });

  it('edits password setting and saves', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'Search', value: 'search' })
      .mockResolvedValueOnce({ label: 'Brave API key', value: 'search.braveApiKey' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    (mockShowPassword as ReturnType<typeof vi.fn>).mockResolvedValueOnce('sk-brave-123');
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(config.search.braveApiKey).toBe('sk-brave-123');
    expect(mockSaveConfig).toHaveBeenCalled();
  });

  it('shows redirect message for redirected settings', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Language', value: 'ui.locale' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('/language'));
    consoleSpy.mockRestore();
  });

  it('lists the UI rows with their effective values instead of a bare default marker', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();
    delete config.ui.theme;
    await settingsCmd({ config });

    const settingsMenu = (mockShowModal as ReturnType<typeof vi.fn>).mock.calls[1]?.[0];
    const labels = (settingsMenu.options as { label: string }[]).map((option) => stripAnsi(option.label));
    expect(labels[0]).toMatch(/^Theme: aurora \(default\)$/);
    expect(labels.find((label) => label.startsWith('Show LLM thinking'))).toMatch(/^Show LLM thinking: off \(default\)$/);
    expect(labels.some((label) => /: \(default\)$/.test(label))).toBe(false);
  });

  it('saves a theme chosen from the UI category and applies it to the running session', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'UI & Display', value: 'ui' })
      .mockResolvedValueOnce({ label: 'Theme', value: 'ui.theme' })
      .mockResolvedValueOnce({ label: 'dracula', value: 'dracula' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    const config = createMockConfig();
    delete config.ui.theme;
    await settingsCmd({ config });

    const themeMenu = (mockShowModal as ReturnType<typeof vi.fn>).mock.calls[2]?.[0];
    const themeOptions = themeMenu.options as { label: string; value: string }[];
    expect(themeOptions.map((option) => option.value)).toEqual(expect.arrayContaining(['aurora', 'dracula']));
    expect(themeOptions[themeMenu.initialIndex]?.label).toBe('aurora (current)');
    expect(mockSaveConfig).toHaveBeenCalledWith(expect.objectContaining({ ui: expect.objectContaining({ theme: 'dracula' }) }));
    expect(config.ui?.theme).toBe('dracula');
    expect(mockInitTheme).toHaveBeenCalledWith('dracula');
  });

  it('parses ui.theme non-interactively without applying it before persistence', () => {
    const config = createMockConfig();
    expect(setConfigSetting(config, 'ui.theme', 'dracula')).toEqual({ key: 'ui.theme', value: 'dracula' });
    expect(config.ui?.theme).toBe('dracula');
    expect(mockInitTheme).not.toHaveBeenCalled();
    expect(() => setConfigSetting(createMockConfig(), 'ui.theme', 'not-a-theme')).toThrow(/Expected one of .*aurora/);
    expect(mockInitTheme).not.toHaveBeenCalled();
  });

  it('does not save when user cancels edit', async () => {
    (mockShowModal as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ label: 'Agent Behavior', value: 'agent' })
      .mockResolvedValueOnce({ label: 'Max iterations', value: 'agent.maxIterations' })
      .mockResolvedValueOnce({ label: 'Back', value: '__back__' })
      .mockResolvedValueOnce(null);
    (mockShowInput as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const config = createMockConfig();
    await settingsCmd({ config });
    expect(mockSaveConfig).not.toHaveBeenCalled();
  });
});
