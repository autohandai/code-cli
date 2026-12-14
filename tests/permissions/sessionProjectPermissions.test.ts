/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import {
  addToSessionAllowList,
  addToSessionDenyList,
  getSessionPermissionsPath,
  loadSessionProjectPermissions,
  saveSessionProjectPermissions,
} from '../../src/permissions/sessionProjectPermissions.js';

describe('sessionProjectPermissions', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-session-perms-'));
  });

  afterEach(async () => {
    await fs.remove(workspaceRoot);
  });

  it('resolves .autohand/session-permissions.json inside workspaceRoot', () => {
    expect(getSessionPermissionsPath(workspaceRoot)).toBe(
      path.join(workspaceRoot, '.autohand', 'session-permissions.json'),
    );
  });

  it('returns null when no session permissions file exists', async () => {
    expect(await loadSessionProjectPermissions(workspaceRoot)).toBeNull();
  });

  it('persists and reloads session permissions with version 1', async () => {
    await saveSessionProjectPermissions(workspaceRoot, {
      allowList: ['write_file:src/app.ts'],
      denyList: ['delete_path:*'],
    });

    const loaded = await loadSessionProjectPermissions(workspaceRoot);
    expect(loaded).toEqual({
      version: 1,
      allowList: ['write_file:src/app.ts'],
      denyList: ['delete_path:*'],
    });
  });

  it('deduplicates allowList and denyList entries while preserving the sibling list', async () => {
    await addToSessionAllowList(workspaceRoot, 'run_command:npm test');
    await addToSessionAllowList(workspaceRoot, 'run_command:npm test');
    await addToSessionDenyList(workspaceRoot, 'run_command:git push');
    await addToSessionDenyList(workspaceRoot, 'run_command:git push');

    const loaded = await loadSessionProjectPermissions(workspaceRoot);
    expect(loaded).toEqual({
      version: 1,
      allowList: ['run_command:npm test'],
      denyList: ['run_command:git push'],
    });
  });
});
