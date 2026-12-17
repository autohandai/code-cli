/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, validateConfig } from '../../../src/config.js';
import { normalizeInitialCliOptions, type RootCliOptions } from '../../../src/startup/cliOptions.js';
import type { AutohandConfig } from '../../../src/types.js';

describe('dream CLI options normalization', () => {
  it('leaves dream undefined when omitted', () => {
    const opts: RootCliOptions = {};
    const result = normalizeInitialCliOptions(opts, {});
    expect(result.invalidOption).toBeUndefined();
    expect(opts.dream).toBeUndefined();
  });

  it('parses --dream (boolean true), --dream on, and --dream true as true', () => {
    for (const input of [true, 'on', 'ON', 'true', 'True']) {
      const opts: RootCliOptions = { dream: input };
      const result = normalizeInitialCliOptions(opts, {});
      expect(result.invalidOption).toBeUndefined();
      expect(opts.dream).toBe(true);
    }
  });

  it('parses --no-dream (boolean false), --dream off, and --dream false as false', () => {
    for (const input of [false, 'off', 'OFF', 'false', 'False']) {
      const opts: RootCliOptions = { dream: input };
      const result = normalizeInitialCliOptions(opts, {});
      expect(result.invalidOption).toBeUndefined();
      expect(opts.dream).toBe(false);
    }
  });

  it('rejects invalid --dream values with a clear error message', () => {
    const opts: RootCliOptions = { dream: 'maybe' };
    const result = normalizeInitialCliOptions(opts, {});
    expect(result.invalidOption).toBe(
      'Invalid value for --dream: "maybe". Expected on/off or true/false.',
    );
    expect(opts.dream).toBeUndefined();
  });

  it('disables dream when --bare is enabled', () => {
    const env: NodeJS.ProcessEnv = {};
    const opts: RootCliOptions = { bare: true, dream: 'on' };
    const result = normalizeInitialCliOptions(opts, env);
    expect(result.invalidOption).toBeUndefined();
    expect(opts.dream).toBe(false);
  });

  it('disables dream when --ephemeral is enabled', () => {
    const opts: RootCliOptions = { ephemeral: true, dream: 'on' };
    const result = normalizeInitialCliOptions(opts, {});
    expect(result.invalidOption).toBeUndefined();
    expect(opts.dream).toBe(false);
  });

  it('disables dream when --no-daemon (daemon: false) is enabled', () => {
    const opts: RootCliOptions = { daemon: false, dream: 'on' };
    const result = normalizeInitialCliOptions(opts, {});
    expect(result.invalidOption).toBeUndefined();
    expect(opts.dream).toBe(false);
  });
});

describe('dream config validation and loading', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.remove(dir);
    }
  });

  async function createTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-dream-config-'));
    tempDirs.push(dir);
    return dir;
  }

  it('accepts valid dream settings in validateConfig', () => {
    const validConfigs: AutohandConfig[] = [
      {},
      { dream: {} },
      {
        dream: {
          enabled: true,
          idleTimeoutMinutes: 10,
          maxMemoriesPerDream: 3,
          scope: 'project',
        },
      },
      {
        dream: {
          enabled: false,
          idleTimeoutMinutes: 1,
          maxMemoriesPerDream: 10,
          scope: 'user',
        },
      },
      {
        dream: {
          idleTimeoutMinutes: 1.5,
          maxMemoriesPerDream: 1,
        },
      },
      {
        dream: {
          provider: 'ollama',
          model: 'qwen2.5-coder:7b',
          maxDreamsPerDay: 5,
          maxTokensPerDream: 1024,
        },
      },
      {
        dream: {
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          maxDreamsPerDay: 1,
          maxTokensPerDream: 128,
        },
      },
      {
        dream: {
          maxDreamsPerDay: 100,
          maxTokensPerDream: 4096,
          screensaver: true,
        },
      },
      {
        dream: {
          screensaver: false,
        },
      },
    ];

    for (const cfg of validConfigs) {
      expect(() => validateConfig(cfg, '/tmp/config.json')).not.toThrow();
    }
  });

  it('rejects non-object dream config', () => {
    const cfg = { dream: 'yes' } as unknown as AutohandConfig;
    expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(/dream must be an object/);
  });

  it('rejects non-boolean dream.enabled', () => {
    const cfg = { dream: { enabled: 'true' } } as unknown as AutohandConfig;
    expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(/dream\.enabled must be boolean/);
  });

  it('rejects invalid dream.idleTimeoutMinutes values (0, -1, NaN, Infinity)', () => {
    for (const invalidTimeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const cfg: AutohandConfig = { dream: { idleTimeoutMinutes: invalidTimeout } };
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(/dream\.idleTimeoutMinutes/);
    }
  });

  it('rejects invalid dream.maxMemoriesPerDream values (0, 11, 2.5)', () => {
    for (const invalidMax of [0, 11, 2.5, -3]) {
      const cfg: AutohandConfig = { dream: { maxMemoriesPerDream: invalidMax } };
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(/dream\.maxMemoriesPerDream/);
    }
  });

  it('rejects invalid dream.scope values', () => {
    const cfg = { dream: { scope: 'invalid' } } as unknown as AutohandConfig;
    expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(/dream\.scope/);
  });

  it('rejects invalid dream.provider values (empty, whitespace, non-string)', () => {
    for (const invalidProvider of ['', '   ', 123, true, null, {}]) {
      const cfg = { dream: { provider: invalidProvider } } as unknown as AutohandConfig;
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(
        /dream\.provider must be a non-empty string/,
      );
    }
  });

  it('rejects invalid dream.model values (empty, whitespace, non-string)', () => {
    for (const invalidModel of ['', '   ', 42, false, null, []]) {
      const cfg = { dream: { model: invalidModel } } as unknown as AutohandConfig;
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(
        /dream\.model must be a non-empty string/,
      );
    }
  });

  it('rejects invalid dream.maxDreamsPerDay values (0, 101, -1, float, NaN, Infinity, non-number)', () => {
    for (const invalidMax of [0, 101, -1, 5.5, Number.NaN, Number.POSITIVE_INFINITY, '5']) {
      const cfg = { dream: { maxDreamsPerDay: invalidMax } } as unknown as AutohandConfig;
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(
        /dream\.maxDreamsPerDay must be an integer between 1 and 100/,
      );
    }
  });

  it('rejects invalid dream.maxTokensPerDream values (127, 4097, 0, -10, float, NaN, Infinity, non-number)', () => {
    for (const invalidMax of [127, 4097, 0, -10, 512.5, Number.NaN, Number.POSITIVE_INFINITY, '1024']) {
      const cfg = { dream: { maxTokensPerDream: invalidMax } } as unknown as AutohandConfig;
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(
        /dream\.maxTokensPerDream must be an integer between 128 and 4096/,
      );
    }
  });

  it('rejects non-boolean dream.screensaver values', () => {
    for (const invalidScreensaver of ['true', 'false', 1, 0, null, {}]) {
      const cfg = { dream: { screensaver: invalidScreensaver } } as unknown as AutohandConfig;
      expect(() => validateConfig(cfg, '/tmp/config.json')).toThrow(
        /dream\.screensaver must be boolean/,
      );
    }
  });

  it('loads valid dream config and merges workspace settings.local.json overrides via loadConfig', async () => {
    const root = await createTempDir();
    const configPath = path.join(root, 'config.json');
    const workspaceRoot = path.join(root, 'workspace');
    await fs.ensureDir(path.join(workspaceRoot, '.autohand'));

    await fs.writeJson(configPath, {
      provider: 'openrouter',
      openrouter: { apiKey: 'test-key', model: 'openrouter/auto' },
      dream: {
        enabled: true,
        idleTimeoutMinutes: 10,
        maxMemoriesPerDream: 3,
        scope: 'project',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        maxDreamsPerDay: 5,
        maxTokensPerDream: 1024,
        screensaver: true,
      },
    });

    await fs.writeJson(path.join(workspaceRoot, '.autohand', 'settings.local.json'), {
      dream: {
        idleTimeoutMinutes: 20,
        scope: 'user',
        maxDreamsPerDay: 10,
        maxTokensPerDream: 2048,
        screensaver: false,
      },
    });

    const loaded = await loadConfig(configPath, workspaceRoot, {
      initializeTheme: false,
      applyRunConfigOverlay: false,
    });

    expect(loaded.dream).toEqual({
      enabled: true,
      idleTimeoutMinutes: 20,
      maxMemoriesPerDream: 3,
      scope: 'user',
      provider: 'ollama',
      model: 'qwen2.5-coder:7b',
      maxDreamsPerDay: 10,
      maxTokensPerDream: 2048,
      screensaver: false,
    });
    expect(loaded.workspaceOverlay?.fields?.dream?.values.idleTimeoutMinutes).toEqual({
      base: 10,
      applied: 20,
    });
  });

  it('fails loadConfig when dream config file contains invalid values', async () => {
    const root = await createTempDir();
    const configPath = path.join(root, 'config.json');

    await fs.writeJson(configPath, {
      provider: 'openrouter',
      openrouter: { apiKey: 'test-key', model: 'openrouter/auto' },
      dream: {
        idleTimeoutMinutes: 0,
      },
    });

    await expect(
      loadConfig(configPath, undefined, {
        initializeTheme: false,
        applyRunConfigOverlay: false,
      }),
    ).rejects.toThrow(/dream\.idleTimeoutMinutes/);

    await fs.writeJson(configPath, {
      provider: 'openrouter',
      openrouter: { apiKey: 'test-key', model: 'openrouter/auto' },
      dream: {
        scope: 'invalid',
      },
    });

    await expect(
      loadConfig(configPath, undefined, {
        initializeTheme: false,
        applyRunConfigOverlay: false,
      }),
    ).rejects.toThrow(/dream\.scope/);
  });
});
