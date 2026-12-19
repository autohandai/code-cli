/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  openInExternalEditor,
  resolveExternalEditor,
} from '../../src/utils/externalEditor.js';

function makeSpawnResult(
  overrides: Partial<SpawnSyncReturns<Buffer>> = {},
): SpawnSyncReturns<Buffer> {
  return {
    pid: 1234,
    output: [null, null, null],
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    status: 0,
    signal: null,
    ...overrides,
  };
}

describe('resolveExternalEditor', () => {
  it('prefers VISUAL over EDITOR and splits arguments', () => {
    expect(
      resolveExternalEditor({ VISUAL: 'code --wait --reuse-window', EDITOR: 'vim' }, 'linux'),
    ).toEqual({
      command: 'code',
      args: ['--wait', '--reuse-window'],
    });
  });

  it('falls back to EDITOR when VISUAL is unset or whitespace-only', () => {
    expect(resolveExternalEditor({ VISUAL: '   ', EDITOR: 'nvim -u NONE' }, 'darwin')).toEqual({
      command: 'nvim',
      args: ['-u', 'NONE'],
    });
  });

  it('falls back to nano on darwin and vi on other platforms when neither env var is set', () => {
    expect(resolveExternalEditor({}, 'darwin')).toEqual({ command: 'nano', args: [] });
    expect(resolveExternalEditor({}, 'linux')).toEqual({ command: 'vi', args: [] });
    expect(resolveExternalEditor({}, 'win32')).toEqual({ command: 'vi', args: [] });
  });

  it('parses double-quoted, single-quoted, and backslash-escaped paths without shell interpolation', () => {
    expect(
      resolveExternalEditor(
        {
          VISUAL:
            '"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --wait --goto "file with spaces"',
        },
        'darwin',
      ),
    ).toEqual({
      command: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      args: ['--wait', '--goto', 'file with spaces'],
    });

    expect(
      resolveExternalEditor(
        { EDITOR: "'/opt/my editor/bin/edit' -f 'hello world'" },
        'linux',
      ),
    ).toEqual({
      command: '/opt/my editor/bin/edit',
      args: ['-f', 'hello world'],
    });

    expect(
      resolveExternalEditor(
        { EDITOR: '/usr/local/My\\ Editor/edit --wait' },
        'darwin',
      ),
    ).toEqual({
      command: '/usr/local/My Editor/edit',
      args: ['--wait'],
    });
  });

  it('preserves Windows path backslashes inside double quotes', () => {
    expect(
      resolveExternalEditor(
        { VISUAL: '"C:\\Program Files\\VS Code\\code.exe" --wait' },
        'win32',
      ),
    ).toEqual({
      command: 'C:\\Program Files\\VS Code\\code.exe',
      args: ['--wait'],
    });
  });
});

describe('openInExternalEditor', () => {
  it('writes initial text to a temp .md file in os.tmpdir(), reads edits back, and removes the temp file', () => {
    let observedTempFile = '';
    let observedInitialContent = '';
    const spawnFn = vi.fn((command: string, args: readonly string[], opts: unknown) => {
      expect(command).toBe('code');
      expect(args.slice(0, -1)).toEqual(['--wait']);
      observedTempFile = args.at(-1) ?? '';
      expect(path.dirname(observedTempFile)).toBe(os.tmpdir());
      expect(observedTempFile.endsWith('.md')).toBe(true);
      expect(opts).toEqual(
        expect.objectContaining({
          stdio: 'inherit',
          shell: false,
        }),
      );
      observedInitialContent = readFileSync(observedTempFile, 'utf8');
      writeFileSync(observedTempFile, 'Updated prompt\nwith second line', 'utf8');
      return makeSpawnResult({ status: 0 });
    });

    const result = openInExternalEditor('Initial draft', {
      env: { VISUAL: 'code --wait' },
      platform: 'darwin',
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawnSync,
    });

    expect(observedInitialContent).toBe('Initial draft');
    expect(result).toEqual({
      ok: true,
      text: 'Updated prompt\nwith second line',
      changed: true,
      editor: 'code --wait',
    });
    expect(existsSync(observedTempFile)).toBe(false);
  });

  it('reports changed=false when the editor exits cleanly without modifying the file', () => {
    let observedTempFile = '';
    const spawnFn = vi.fn((_command: string, args: readonly string[]) => {
      observedTempFile = args.at(-1) ?? '';
      return makeSpawnResult({ status: 0 });
    });

    const result = openInExternalEditor('Unchanged text', {
      env: { EDITOR: 'nano' },
      platform: 'darwin',
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawnSync,
    });

    expect(result).toEqual({
      ok: true,
      text: 'Unchanged text',
      changed: false,
      editor: 'nano',
    });
    expect(existsSync(observedTempFile)).toBe(false);
  });

  it('returns an error and cleans up the temp file when spawn fails or exits non-zero', () => {
    let observedTempFile = '';
    const failingSpawn = vi.fn((_command: string, args: readonly string[]) => {
      observedTempFile = args.at(-1) ?? '';
      return makeSpawnResult({ status: 1 });
    });

    const nonZero = openInExternalEditor('Keep me', {
      env: { EDITOR: 'vi' },
      platform: 'linux',
      spawnFn: failingSpawn as unknown as typeof import('node:child_process').spawnSync,
    });

    expect(nonZero.ok).toBe(false);
    expect(nonZero.text).toBe('Keep me');
    expect(nonZero.changed).toBe(false);
    expect(nonZero.error).toContain('code 1');
    expect(existsSync(observedTempFile)).toBe(false);

    let enoentTempFile = '';
    const errorSpawn = vi.fn((_command: string, args: readonly string[]) => {
      enoentTempFile = args.at(-1) ?? '';
      return makeSpawnResult({
        status: null,
        error: Object.assign(new Error('spawn nonexistent ENOENT'), { code: 'ENOENT' }),
      });
    });

    const errored = openInExternalEditor('Keep me', {
      env: { EDITOR: 'nonexistent' },
      platform: 'linux',
      spawnFn: errorSpawn as unknown as typeof import('node:child_process').spawnSync,
    });

    expect(errored.ok).toBe(false);
    expect(errored.text).toBe('Keep me');
    expect(errored.changed).toBe(false);
    expect(errored.error).toContain('ENOENT');
    expect(existsSync(enoentTempFile)).toBe(false);
  });

  it('returns an error and cleans up when the editor is terminated by a signal', () => {
    let observedTempFile = '';
    const signalSpawn = vi.fn((_command: string, args: readonly string[]) => {
      observedTempFile = args.at(-1) ?? '';
      return makeSpawnResult({ status: null, signal: 'SIGTERM' });
    });

    const result = openInExternalEditor('Draft', {
      env: { EDITOR: 'vim' },
      platform: 'linux',
      spawnFn: signalSpawn as unknown as typeof import('node:child_process').spawnSync,
    });

    expect(result.ok).toBe(false);
    expect(result.text).toBe('Draft');
    expect(result.error).toContain('SIGTERM');
    expect(existsSync(observedTempFile)).toBe(false);
  });
});
