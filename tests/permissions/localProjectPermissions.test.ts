/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import {
  addToLocalAllowList,
  addToLocalDenyList,
  getLocalSettingsPath,
  loadLocalProjectSettings,
  mergePermissions,
  saveLocalProjectSettings,
} from '../../src/permissions/localProjectPermissions.js';
import type { PermissionSettings } from '../../src/permissions/types.js';

describe('localProjectPermissions', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-local-perms-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(workspaceRoot);
  });

  it('resolves .autohand/settings.local.json inside workspaceRoot', () => {
    expect(getLocalSettingsPath(workspaceRoot)).toBe(
      path.join(workspaceRoot, '.autohand', 'settings.local.json'),
    );
  });

  it('returns null when local settings do not exist', async () => {
    expect(await loadLocalProjectSettings(workspaceRoot)).toBeNull();
  });

  it('saves and reloads local settings with version 1', async () => {
    await saveLocalProjectSettings(workspaceRoot, {
      provider: 'openai',
      model: 'gpt-5',
      permissions: { mode: 'interactive', allowList: ['run_command:npm test'] },
    });

    const loaded = await loadLocalProjectSettings(workspaceRoot);
    expect(loaded).toMatchObject({
      version: 1,
      provider: 'openai',
      model: 'gpt-5',
      permissions: {
        mode: 'interactive',
        allowList: ['run_command:npm test'],
        denyList: [],
      },
    });
  });

  it('normalizes legacy whitelist and blacklist keys on load', async () => {
    const filePath = getLocalSettingsPath(workspaceRoot);
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeJson(filePath, {
      permissions: {
        whitelist: ['run_command:git status'],
        blacklist: ['run_command:rm -rf *'],
      },
    });

    const loaded = await loadLocalProjectSettings(workspaceRoot);
    expect(loaded?.permissions?.allowList).toEqual(['run_command:git status']);
    expect(loaded?.permissions?.denyList).toEqual(['run_command:rm -rf *']);
    expect(loaded?.permissions?.whitelist).toBeUndefined();
    expect(loaded?.permissions?.blacklist).toBeUndefined();
  });

  it('returns null and logs a warning on malformed JSON', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const filePath = getLocalSettingsPath(workspaceRoot);
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, '{not-valid-json', 'utf8');

    expect(await loadLocalProjectSettings(workspaceRoot)).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse local settings'),
      expect.any(String),
    );
  });

  it('adds unique patterns to local allowList and denyList without clobbering sibling fields', async () => {
    await saveLocalProjectSettings(workspaceRoot, { model: 'claude-sonnet-4' });

    await addToLocalAllowList(workspaceRoot, 'run_command:bun test');
    await addToLocalAllowList(workspaceRoot, 'run_command:bun test');
    await addToLocalDenyList(workspaceRoot, 'run_command:rm *');
    await addToLocalDenyList(workspaceRoot, 'run_command:rm *');

    const loaded = await loadLocalProjectSettings(workspaceRoot);
    expect(loaded?.model).toBe('claude-sonnet-4');
    expect(loaded?.permissions?.allowList).toEqual(['run_command:bun test']);
    expect(loaded?.permissions?.denyList).toEqual(['run_command:rm *']);
  });

  describe('mergePermissions', () => {
    it('returns normalized global settings when local settings are undefined', () => {
      const merged = mergePermissions(
        { mode: 'interactive', whitelist: ['a'], blacklist: ['b'] },
        undefined,
      );
      expect(merged.mode).toBe('interactive');
      expect(merged.allowList).toEqual(['a']);
      expect(merged.denyList).toEqual(['b']);
      expect(merged.whitelist).toBeUndefined();
    });

    it('merges lists with deduplication, puts local rules first, and lets local flags override global', () => {
      const globalSettings: PermissionSettings = {
        mode: 'interactive',
        allowList: ['cmd:a', 'cmd:shared'],
        denyList: ['cmd:bad'],
        rememberSession: true,
        allPathsAllowed: false,
        allUrlsAllowed: true,
        rules: [{ tool: 'read_file', action: 'allow' }],
      };
      const localSettings: PermissionSettings = {
        mode: 'restricted',
        allowList: ['cmd:shared', 'cmd:local'],
        denyList: ['cmd:bad', 'cmd:local-bad'],
        rememberSession: false,
        allPathsAllowed: true,
        rules: [{ tool: 'write_file', action: 'deny' }],
      };

      const merged = mergePermissions(globalSettings, localSettings);
      expect(merged.mode).toBe('restricted');
      expect(merged.allowList).toEqual(['cmd:a', 'cmd:shared', 'cmd:local']);
      expect(merged.denyList).toEqual(['cmd:bad', 'cmd:local-bad']);
      expect(merged.rememberSession).toBe(false);
      expect(merged.allPathsAllowed).toBe(true);
      expect(merged.allUrlsAllowed).toBe(true);
      expect(merged.rules).toEqual([
        { tool: 'write_file', action: 'deny' },
        { tool: 'read_file', action: 'allow' },
      ]);
    });
  });
});
