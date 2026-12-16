/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { Command } from 'commander';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_DIR_NAME } from '../../src/constants.js';
import * as ExtensionRegistryModule from '../../src/extensions/ExtensionRegistry.js';
import * as ExtensionRuntimeHostModule from '../../src/extensions/ExtensionRuntimeHost.js';
import { prepareRuntimeExtensionsForCli } from '../../src/index.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createTrustedRuntimeExtension(
  root: string,
  id: string,
  source: string,
): Promise<void> {
  const packageRoot = path.join(root, id);
  await fs.ensureDir(path.join(packageRoot, 'dist'));
  await fs.ensureDir(path.join(root, '.state'));
  await fs.writeJson(path.join(packageRoot, 'autohand.extension.json'), {
    schemaVersion: 1,
    extensionApi: 1,
    id,
    name: id,
    version: '1.0.0',
    description: `Fixture extension ${id}`,
    contributes: { runtime: ['dist/extension.mjs'] },
  });
  await fs.writeFile(path.join(packageRoot, 'dist', 'extension.mjs'), source);
  await fs.writeJson(path.join(root, '.state', `${id}.json`), {
    disabled: false,
    linked: false,
    trusted: true,
  });
}

function createBaseCommand(): Command {
  return new Command('autohand')
    .exitOverride()
    .option('--path <path>', 'Workspace path')
    .option('-m, --model <model>', 'Model name');
}

describe('prepareRuntimeExtensionsForCli', () => {
  const tempRoots: string[] = [];
  const hosts: ExtensionRuntimeHostModule.ExtensionRuntimeHost[] = [];

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.deactivateAll()));
    await Promise.all(tempRoots.splice(0).map((root) => fs.remove(root)));
  });

  function createIsolatedRuntimeModuleLoader(): {
    host: ExtensionRuntimeHostModule.ExtensionRuntimeHost;
    loadRuntimeModule: () => Promise<typeof ExtensionRuntimeHostModule>;
  } {
    const host = new ExtensionRuntimeHostModule.ExtensionRuntimeHost();
    hosts.push(host);
    return {
      host,
      loadRuntimeModule: async () => ({
        ...ExtensionRuntimeHostModule,
        extensionRuntimeHost: host,
      }),
    };
  }

  async function makeWorkspace(): Promise<{
    tempRoot: string;
    userRoot: string;
    workspaceRoot: string;
    projectRoot: string;
  }> {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-cli-ext-'));
    tempRoots.push(tempRoot);
    const userRoot = path.join(tempRoot, 'user-extensions');
    const workspaceRoot = path.join(tempRoot, 'workspace');
    const projectRoot = path.join(workspaceRoot, PROJECT_DIR_NAME, 'extensions');
    await fs.ensureDir(workspaceRoot);
    return { tempRoot, userRoot, workspaceRoot, projectRoot };
  }

  it('loads the extension registry concurrently with reserved-capability imports', async () => {
    const { userRoot, workspaceRoot, projectRoot } = await makeWorkspace();
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.concurrent',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--concurrent-flag <value>',
          description: 'Registered by concurrent extension',
          defaultValue: 'ready',
        });
      }`,
    );

    const events: string[] = [];
    const registryLoaded = createDeferred<void>();
    const releaseCapabilityImports = createDeferred<void>();
    const { host, loadRuntimeModule } = createIsolatedRuntimeModuleLoader();

    const setReservedSpy = vi.spyOn(host, 'setReservedCapabilities').mockImplementation((caps) => {
      events.push('setReservedCapabilities');
      ExtensionRuntimeHostModule.ExtensionRuntimeHost.prototype.setReservedCapabilities.call(host, caps);
    });
    const syncSpy = vi.spyOn(host, 'sync').mockImplementation((snapshot, opts) => {
      events.push('sync');
      return ExtensionRuntimeHostModule.ExtensionRuntimeHost.prototype.sync.call(host, snapshot, opts);
    });

    class TrackedRegistry extends ExtensionRegistryModule.ExtensionRegistry {
      override async load(loadOptions?: ExtensionRegistryModule.ExtensionLoadOptions) {
        events.push('registry.load:start');
        const snapshot = await super.load(loadOptions);
        events.push('registry.load:end');
        registryLoaded.resolve();
        return snapshot;
      }
    }

    const command = createBaseCommand();
    const argv = ['node', 'autohand', '--path', workspaceRoot, '--concurrent-flag', 'fast'];

    const preparePromise = prepareRuntimeExtensionsForCli(command, argv, {
      userRoot,
      loadRegistryModule: async () => ({
        ...ExtensionRegistryModule,
        ExtensionRegistry: TrackedRegistry,
      }),
      loadRuntimeModule: async () => {
        await releaseCapabilityImports.promise;
        events.push('import:runtime');
        return loadRuntimeModule();
      },
      loadSlashModule: async () => {
        await releaseCapabilityImports.promise;
        events.push('import:slash');
        return import('../../src/core/slashCommands.js');
      },
      loadProviderFactoryModule: async () => {
        await releaseCapabilityImports.promise;
        events.push('import:providers');
        return import('../../src/providers/ProviderFactory.js');
      },
    });

    // Registry load must complete while reserved-capability imports are still pending.
    await registryLoaded.promise;
    expect(events).toEqual(['registry.load:start', 'registry.load:end']);

    releaseCapabilityImports.resolve();
    await preparePromise;

    expect(events.indexOf('setReservedCapabilities')).toBeGreaterThan(-1);
    expect(events.indexOf('sync')).toBeGreaterThan(events.indexOf('setReservedCapabilities'));
    expect(setReservedSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);

    await command.parseAsync(argv);
    expect(command.opts().concurrentFlag).toBe('fast');
  });

  it('handles an empty registry cleanly without adding custom flags', async () => {
    const { userRoot, workspaceRoot } = await makeWorkspace();
    const { host, loadRuntimeModule } = createIsolatedRuntimeModuleLoader();
    const command = createBaseCommand();
    const initialOptionCount = command.options.length;
    const argv = ['node', 'autohand', '--path', workspaceRoot, '--model', 'gpt-test'];

    await prepareRuntimeExtensionsForCli(command, argv, {
      userRoot,
      loadRuntimeModule,
    });

    expect(command.options.length).toBe(initialOptionCount);
    expect(host.getCliFlags()).toEqual([]);

    await command.parseAsync(argv);
    expect(command.opts()).toMatchObject({
      path: workspaceRoot,
      model: 'gpt-test',
    });
  });

  it('loads populated user and project registries, applies project overrides, and registers custom flags before parsing', async () => {
    const { userRoot, workspaceRoot, projectRoot } = await makeWorkspace();

    await createTrustedRuntimeExtension(
      userRoot,
      'autohand.user-only',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '-x, --extra-flag',
          description: 'User extension boolean flag',
        });
      }`,
    );
    await createTrustedRuntimeExtension(
      userRoot,
      'autohand.shared',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--shared-scope <val>',
          description: 'From user scope',
          defaultValue: 'user',
        });
      }`,
    );
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.shared',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--shared-scope <val>',
          description: 'From project scope',
          defaultValue: 'project',
        });
      }`,
    );

    const { loadRuntimeModule } = createIsolatedRuntimeModuleLoader();
    const command = createBaseCommand();
    const argv = ['node', 'autohand', '--path', workspaceRoot, '-x'];

    await prepareRuntimeExtensionsForCli(command, argv, {
      userRoot,
      loadRuntimeModule,
    });

    await command.parseAsync(argv);
    expect(command.opts()).toMatchObject({
      path: workspaceRoot,
      extraFlag: true,
      sharedScope: 'project',
    });
  });

  it('tolerates invalid registry entries while still registering flags from valid extensions', async () => {
    const { userRoot, workspaceRoot, projectRoot } = await makeWorkspace();

    // 1. Invalid manifest JSON
    await fs.ensureDir(path.join(userRoot, 'autohand.broken-manifest'));
    await fs.writeFile(
      path.join(userRoot, 'autohand.broken-manifest', 'autohand.extension.json'),
      '{ not valid json',
    );

    // 2. Invalid extension state JSON
    await createTrustedRuntimeExtension(
      userRoot,
      'autohand.broken-state',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--broken-state-flag',
          description: 'Should not load',
        });
      }`,
    );
    await fs.writeFile(
      path.join(userRoot, '.state', 'autohand.broken-state.json'),
      '{"trusted": "yes"}',
    );

    // 3. Trusted extension that throws during activate()
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.throwing-runtime',
      `export function activate() {
        throw new Error('boom during activate');
      }`,
    );

    // 4. Valid trusted extension
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.healthy',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--healthy-flag <name>',
          description: 'Healthy extension flag',
          defaultValue: 'ok',
        });
      }`,
    );

    const { loadRuntimeModule } = createIsolatedRuntimeModuleLoader();
    const command = createBaseCommand();
    const argv = ['node', 'autohand', '--path', workspaceRoot, '--healthy-flag', 'verified'];

    await prepareRuntimeExtensionsForCli(command, argv, {
      userRoot,
      loadRuntimeModule,
    });

    expect(command.options.some((opt) => opt.long === '--broken-state-flag')).toBe(false);
    expect(command.options.some((opt) => opt.long === '--healthy-flag')).toBe(true);

    await command.parseAsync(argv);
    expect(command.opts().healthyFlag).toBe('verified');
  });

  it('resolves collisions against core flags, reserved commands, and other extensions before argument parsing', async () => {
    const { userRoot, workspaceRoot, projectRoot } = await makeWorkspace();

    // Collides with core -m / --model flag
    await createTrustedRuntimeExtension(
      userRoot,
      'autohand.core-flag-conflict',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--model <override>',
          description: 'Conflicts with core --model',
        });
        api.cli.registerFlag({
          flags: '--never-registered-core',
          description: 'Should be rolled back with conflicting extension',
        });
      }`,
    );

    // Collides with reserved slash command /chrome
    await createTrustedRuntimeExtension(
      userRoot,
      'autohand.reserved-command-conflict',
      `export function activate(api) {
        api.commands.register({
          command: '/chrome',
          description: 'Conflicts with reserved /chrome command',
          execute: () => 'nope',
        });
        api.cli.registerFlag({
          flags: '--never-registered-cmd',
          description: 'Should be rolled back with conflicting command',
        });
      }`,
    );

    // Extension-to-extension flag collision: autohand.alpha wins over autohand.beta deterministically
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.alpha',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--team-flag <owner>',
          description: 'Alpha owns this flag',
          defaultValue: 'alpha',
        });
      }`,
    );
    await createTrustedRuntimeExtension(
      projectRoot,
      'autohand.beta',
      `export function activate(api) {
        api.cli.registerFlag({
          flags: '--team-flag <owner>',
          description: 'Beta collides with Alpha',
          defaultValue: 'beta',
        });
        api.cli.registerFlag({
          flags: '--beta-only-flag',
          description: 'Rolled back because beta collided',
        });
      }`,
    );

    const { loadRuntimeModule } = createIsolatedRuntimeModuleLoader();
    const command = createBaseCommand();
    const argv = ['node', 'autohand', '--path', workspaceRoot, '--model', 'claude'];

    await prepareRuntimeExtensionsForCli(command, argv, {
      userRoot,
      loadRuntimeModule,
    });

    expect(command.options.some((opt) => opt.long === '--never-registered-core')).toBe(false);
    expect(command.options.some((opt) => opt.long === '--never-registered-cmd')).toBe(false);
    expect(command.options.some((opt) => opt.long === '--beta-only-flag')).toBe(false);
    expect(command.options.some((opt) => opt.long === '--team-flag')).toBe(true);

    await command.parseAsync(argv);
    expect(command.opts()).toMatchObject({
      model: 'claude',
      teamFlag: 'alpha',
    });
  });

  it('propagates unexpected registry load failures', async () => {
    const { userRoot, workspaceRoot } = await makeWorkspace();
    const { loadRuntimeModule } = createIsolatedRuntimeModuleLoader();
    const command = createBaseCommand();

    await expect(
      prepareRuntimeExtensionsForCli(command, ['node', 'autohand', '--path', workspaceRoot], {
        userRoot,
        loadRegistryModule: async () => {
          throw new Error('registry import failed');
        },
        loadRuntimeModule,
      }),
    ).rejects.toThrow('registry import failed');
  });

  it('skips loading extensions and reserved-capability imports for --bare and --no-daemon', async () => {
    const loadRegistryModule = vi.fn();
    const loadRuntimeModule = vi.fn();
    const loadSlashModule = vi.fn();
    const loadProviderFactoryModule = vi.fn();
    const command = createBaseCommand();

    await prepareRuntimeExtensionsForCli(command, ['node', 'autohand', '--bare'], {
      loadRegistryModule,
      loadRuntimeModule,
      loadSlashModule,
      loadProviderFactoryModule,
    });
    await prepareRuntimeExtensionsForCli(command, ['node', 'autohand', '--no-daemon'], {
      loadRegistryModule,
      loadRuntimeModule,
      loadSlashModule,
      loadProviderFactoryModule,
    });

    expect(loadRegistryModule).not.toHaveBeenCalled();
    expect(loadRuntimeModule).not.toHaveBeenCalled();
    expect(loadSlashModule).not.toHaveBeenCalled();
    expect(loadProviderFactoryModule).not.toHaveBeenCalled();
  });
});
