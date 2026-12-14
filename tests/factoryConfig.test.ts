/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.fn();

vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

import {
  factoryConfigVersion,
  launchFactoryConfig,
  unsupportedFactoryOptions,
} from '../src/commands/factoryConfig.js';

type FakeChild = EventEmitter & { kill: ReturnType<typeof vi.fn> };

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), { kill: vi.fn() });
}

describe('factoryConfigVersion', () => {
  it('leaves ordinary Code YAML to the Code config path', () => {
    expect(factoryConfigVersion('provider: ollama')).toBeUndefined();
    expect(factoryConfigVersion('provider: openrouter\nmodel: x\n')).toBeUndefined();
  });

  it('recognizes the supported Assembly schema version', () => {
    expect(factoryConfigVersion('schemaVersion: assembly/v1')).toBe('assembly/v1');
  });

  it('rejects an Assembly schema version this CLI cannot hand to a launcher', () => {
    expect(() => factoryConfigVersion('schemaVersion: assembly/v9')).toThrow(
      /Unsupported Assembly schema version "assembly\/v9"/,
    );
  });

  it('rejects a malformed document that declares an Assembly schema', () => {
    expect(() => factoryConfigVersion('schemaVersion: assembly/v1\nname: [unclosed\n')).toThrow(
      /Invalid Assembly YAML/,
    );
  });

  it('leaves a malformed document that is not an Assembly manifest to the Code config path', () => {
    expect(factoryConfigVersion('provider: [unclosed\n')).toBeUndefined();
  });
});

describe('unsupportedFactoryOptions', () => {
  it('allows root options that never configure the agent session', () => {
    expect(unsupportedFactoryOptions([
      { name: 'config', flags: '--config <path>' },
      { name: 'debug', flags: '-d, --debug' },
      { name: 'yes', flags: '-y, --yes' },
      { name: 'unrestricted', flags: '--unrestricted' },
      { name: 'offline', flags: '--offline' },
      { name: 'help', flags: '-h, --help' },
      { name: 'version', flags: '-v, --version' },
    ])).toEqual([]);
  });

  it('reports agent-scoped options by their flag string', () => {
    expect(unsupportedFactoryOptions([
      { name: 'model', flags: '--model <model>' },
      { name: 'plan', flags: '--plan' },
      { name: 'yolo', flags: '--yolo [pattern]' },
    ])).toEqual(['--model <model>', '--plan', '--yolo [pattern]']);
  });
});

describe('launchFactoryConfig', () => {
  let workspace: string;
  let manifest: string;
  let webRoot: string;
  let timerBaseline: number;

  beforeEach(async () => {
    vi.useFakeTimers();
    spawnMock.mockReset();
    workspace = await mkdtemp(path.join(os.tmpdir(), 'autohand-factory-'));
    manifest = path.join(workspace, 'factory.yml');
    webRoot = path.join(workspace, 'web');
    await writeFile(manifest, 'schemaVersion: assembly/v1\nname: test\n');
    vi.stubEnv('ASSEMBLY_WEB_ROOT', webRoot);
    vi.stubEnv('ASSEMBLY_INSTALL_DIR', undefined);
    timerBaseline = vi.getTimerCount();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  async function installLauncher(): Promise<void> {
    const scripts = path.join(webRoot, 'scripts', 'factory');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(scripts, { recursive: true }));
    await writeFile(path.join(scripts, 'launch.mjs'), 'process.exit(0);\n');
  }

  it('ignores a config path that is not a YAML manifest', async () => {
    await expect(launchFactoryConfig('config.json')).resolves.toEqual({ kind: 'not-a-factory' });
    await expect(launchFactoryConfig(undefined)).resolves.toEqual({ kind: 'not-a-factory' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('ignores a missing manifest', async () => {
    await expect(launchFactoryConfig(path.join(workspace, 'absent.yml')))
      .resolves.toEqual({ kind: 'not-a-factory' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('leaves an ordinary Code YAML config to the Code config path', async () => {
    const codeConfig = path.join(workspace, 'code.yaml');
    await writeFile(codeConfig, 'provider: ollama\n');
    await expect(launchFactoryConfig(codeConfig)).resolves.toEqual({ kind: 'not-a-factory' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('reports a malformed Assembly manifest instead of falling through to Code', async () => {
    await writeFile(manifest, 'schemaVersion: assembly/v1\nname: [unclosed\n');
    const outcome = await launchFactoryConfig(manifest);
    expect(outcome.kind).toBe('rejected');
    expect(outcome.kind === 'rejected' && outcome.message).toMatch(/Invalid Assembly YAML/);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('explains how to install a factory-capable Assembly distribution', async () => {
    const outcome = await launchFactoryConfig(manifest);
    expect(outcome).toEqual({
      kind: 'rejected',
      message: 'Install an Assembly distribution with YAML factory support, or set ASSEMBLY_WEB_ROOT to its apps/web directory.',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('refuses a positional prompt', async () => {
    await installLauncher();
    const outcome = await launchFactoryConfig(manifest, { positionalPrompt: 'fix the tests' });
    expect(outcome.kind).toBe('rejected');
    expect(outcome.kind === 'rejected' && outcome.message).toContain('[prompt]');
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('refuses agent-scoped options', async () => {
    await installLauncher();
    const outcome = await launchFactoryConfig(manifest, {
      cliOptions: [{ name: 'model', flags: '--model <model>' }],
    });
    expect(outcome.kind).toBe('rejected');
    expect(outcome.kind === 'rejected' && outcome.message).toContain('--model <model>');
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('propagates the launcher exit status', async () => {
    await installLauncher();
    spawnMock.mockImplementation(() => {
      const child = fakeChild();
      queueMicrotask(() => child.emit('close', 7, null));
      return child;
    });
    await expect(launchFactoryConfig(manifest)).resolves.toEqual({ kind: 'launched', exitCode: 7 });
    expect(vi.getTimerCount()).toBe(timerBaseline);
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('maps a launcher killed by %s to exit code %i', async (signal, expected) => {
    await installLauncher();
    spawnMock.mockImplementation(() => {
      const child = fakeChild();
      queueMicrotask(() => child.emit('close', null, signal));
      return child;
    });
    await expect(launchFactoryConfig(manifest)).resolves.toEqual({ kind: 'launched', exitCode: expected });
  });

  it('forwards shutdown signals and escalates to SIGKILL after the grace period', async () => {
    await installLauncher();
    let child: FakeChild | undefined;
    spawnMock.mockImplementation(() => {
      child = fakeChild();
      return child;
    });

    const pending = launchFactoryConfig(manifest);
    await vi.advanceTimersByTimeAsync(0);
    expect(child).toBeDefined();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(child!.kill).not.toHaveBeenCalled();

    const forward = process.listeners('SIGTERM').at(-1) as (signal: NodeJS.Signals) => void;
    forward('SIGTERM');
    expect(child!.kill).toHaveBeenCalledWith('SIGTERM');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(child!.kill).toHaveBeenCalledWith('SIGKILL');

    child!.emit('close', 0, null);
    await expect(pending).resolves.toEqual({ kind: 'launched', exitCode: 0 });
    expect(vi.getTimerCount()).toBe(timerBaseline);
  });

  it('releases its signal listeners when the launcher cannot spawn', async () => {
    await installLauncher();
    const baseline = {
      sigterm: process.listenerCount('SIGTERM'),
      sigint: process.listenerCount('SIGINT'),
    };
    spawnMock.mockImplementation(() => {
      const child = fakeChild();
      queueMicrotask(() => child.emit('error', new Error('spawn node ENOENT')));
      return child;
    });

    const outcome = await launchFactoryConfig(manifest);
    expect(outcome.kind).toBe('rejected');
    expect(outcome.kind === 'rejected' && outcome.message).toContain('ENOENT');
    expect(process.listenerCount('SIGTERM')).toBe(baseline.sigterm);
    expect(process.listenerCount('SIGINT')).toBe(baseline.sigint);
    expect(vi.getTimerCount()).toBe(timerBaseline);
  });

  it('releases its signal listeners once the launcher closes', async () => {
    await installLauncher();
    const baseline = {
      sigterm: process.listenerCount('SIGTERM'),
      sigint: process.listenerCount('SIGINT'),
    };
    spawnMock.mockImplementation(() => {
      const child = fakeChild();
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });

    await launchFactoryConfig(manifest);
    expect(process.listenerCount('SIGTERM')).toBe(baseline.sigterm);
    expect(process.listenerCount('SIGINT')).toBe(baseline.sigint);
  });
});
