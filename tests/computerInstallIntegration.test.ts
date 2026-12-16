/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installComputerUsePostinstall } from '../scripts/install-computer-use.mjs';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe('computer control installation integration', () => {
  it('keeps npm installation successful when optional computer setup fails', async () => {
    const packageRoot = await mkdtemp(path.join(tmpdir(), 'autohand-computer-postinstall-'));
    temporaryDirectories.push(packageRoot);
    await mkdir(path.join(packageRoot, 'dist'));
    await writeFile(path.join(packageRoot, 'dist/index.js'), '');
    const warn = vi.fn();
    await expect(installComputerUsePostinstall({ packageRoot, warn,
      runCli: () => { throw new Error('fixture setup failure'); },
    })).resolves.toEqual({ status: 'failed-optional' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fixture setup failure'));
  });
  async function runComputerInstall(binaryLines: string[]) {
    const script = await readFile('install.sh', 'utf8');
    const functionSource = script.slice(script.indexOf('computer_control_supported() {'), script.indexOf('\nmain() {'));
    const directory = await mkdtemp(path.join(tmpdir(), 'autohand-computer-install-'));
    temporaryDirectories.push(directory);
    const binary = path.join(directory, 'autohand');
    await writeFile(binary, ['#!/bin/sh', ...binaryLines].join('\n'), { mode: 0o755 });
    return spawnSync('/bin/sh', ['-c', [
      'info() { echo "$*"; }', 'warn() { echo "$*"; }', 'success() { echo "$*"; }',
      functionSource, `install_computer_control '${binary}'`,
    ].join('\n')], { encoding: 'utf8', env: { ...process.env, AUTOHAND_SKIP_COMPUTER_CONTROL_INSTALL: '0' } });
  }

  it.runIf(process.platform !== 'win32')('keeps the Unix installer going when the optional component fails', async () => {
    const result = await runComputerInstall([
      '[ "${1:-}" = "--help" ] && { printf "Commands:\\n  computer [options]  Install Computer control\\n"; exit 0; }',
      'exit 7',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Optional Computer control could not be installed');
    expect(result.stdout).toContain('autohand computer install');
    expect(result.stdout).not.toContain('Autohand Computer Use is ready');
  });

  it.runIf(process.platform !== 'win32')('skips computer control when the stable release does not have the command yet', async () => {
    const result = await runComputerInstall([
      '[ "${1:-}" = "--help" ] && { printf "Commands:\\n  login    Sign in\\n  update   Check for updates\\n"; exit 0; }',
      "echo \"error: unknown option '--non-interactive'\" >&2",
      'exit 1',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Computer control arrives in the next release');
    expect(result.stdout).not.toContain('could not be installed');
    expect(result.stderr).not.toContain('--non-interactive');
  });

  it('allows an explicit headless opt-out before npm postinstall', async () => {
    const runCli = vi.fn();
    await expect(installComputerUsePostinstall({
      packageRoot: '/fixture-without-cli', environment: { AUTOHAND_SKIP_COMPUTER_CONTROL_INSTALL: '1' }, runCli,
    })).resolves.toEqual({ status: 'skipped-disabled' });
    expect(runCli).not.toHaveBeenCalled();
  });

  it('installs native computer control and the branded macOS permission host after Autohand', async () => {
    const script = await readFile('install.sh', 'utf8');
    expect(script).toContain('install_computer_control');
    expect(script).toContain('computer install --non-interactive');
    expect(script).not.toContain('computer install --non-interactive --bin-dir');
    expect(script).toContain('Computer control');
    expect(script).toContain('Autohand Computer Use.app');
    expect(script).toContain('AUTOHAND_COMPUTER_USE_APP_SOURCE');
    expect(script).toContain('Autohand Computer Use is ready');
  });

  it('installs computer use into its Autohand-owned Windows directory', async () => {
    const script = await readFile('install.ps1', 'utf8');
    const install = script.slice(script.indexOf('function Install-ComputerControl'), script.indexOf('function Install-Autohand'));
    expect(install).toContain("@('computer', 'install', '--non-interactive')");
    expect(install).toContain('& $BinaryPath @computerArguments');
    expect(install).not.toContain('--bin-dir');
    expect(install).toContain('Computer control');
  });

  it('includes computer control in published npm installation', async () => {
    const manifest = JSON.parse(await readFile('package.json', 'utf8')) as {
      files: string[];
      scripts: { postinstall: string };
    };
    const postinstall = await readFile('scripts/postinstall.mjs', 'utf8');
    expect(manifest.scripts.postinstall).toBe('node scripts/postinstall.mjs');
    expect(postinstall).toContain('./install-computer-use.mjs');
    expect(manifest.files).toContain('scripts/postinstall.mjs');
    expect(manifest.files).toContain('scripts/install-computer-use.mjs');
    expect(manifest.files).toContain('docs/computer-control.md');
    expect(manifest.files).toContain('native/macos/prebuilt');
  });

  it('skips computer control postinstall in an unbuilt source checkout', async () => {
    const packageRoot = await mkdtemp(path.join(tmpdir(), 'autohand-computer-postinstall-'));
    temporaryDirectories.push(packageRoot);
    await mkdir(path.join(packageRoot, '.git'));
    const runCli = vi.fn();

    await expect(installComputerUsePostinstall({ packageRoot, runCli })).resolves.toEqual({
      status: 'skipped-development',
    });
    expect(runCli).not.toHaveBeenCalled();
  });

  it('runs the built computer control command for a published package', async () => {
    const packageRoot = await mkdtemp(path.join(tmpdir(), 'autohand-computer-postinstall-'));
    temporaryDirectories.push(packageRoot);
    const distDirectory = path.join(packageRoot, 'dist');
    await mkdir(distDirectory);
    await writeFile(path.join(distDirectory, 'index.js'), [
      "if (process.argv[2] === '--help') { console.log('Commands:\\n  computer  Computer control'); process.exit(0); }",
      "const expected = ['computer', 'install', '--non-interactive', '--postinstall', '--bin-dir', 'vendor'];",
      'if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(2);',
    ].join('\n'));

    await expect(installComputerUsePostinstall({ packageRoot })).resolves.toEqual({
      status: 'completed',
    });
  });

  it('does not invoke computer install when packaged help lacks the command', async () => {
    const packageRoot = await mkdtemp(path.join(tmpdir(), 'autohand-computer-postinstall-'));
    temporaryDirectories.push(packageRoot);
    await mkdir(path.join(packageRoot, 'dist'));
    await writeFile(path.join(packageRoot, 'dist/index.js'), [
      "if (process.argv[2] === '--help') { console.log('Commands:\\n  login  Sign in'); process.exit(0); }",
      "throw new Error('unsupported computer install must not run');",
    ].join('\n'));
    await expect(installComputerUsePostinstall({ packageRoot })).resolves.toEqual({ status: 'skipped-unsupported' });
  });

  it('rejects a published package that is missing its built CLI', async () => {
    const packageRoot = await mkdtemp(path.join(tmpdir(), 'autohand-computer-postinstall-'));
    temporaryDirectories.push(packageRoot);

    await expect(installComputerUsePostinstall({ packageRoot })).rejects.toThrow(
      'The Autohand package is missing dist/index.js',
    );
  });
});
