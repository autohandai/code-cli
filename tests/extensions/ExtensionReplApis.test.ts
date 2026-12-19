/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtensionRuntimeHost } from '../../src/extensions/ExtensionRuntimeHost.js';
import { ExtensionRegistry } from '../../src/extensions/ExtensionRegistry.js';
import { ExtensionService } from '../../src/extensions/ExtensionService.js';

describe('ExtensionRuntimeHost REPL Extension APIs', () => {
  const tempRoots: string[] = [];
  const hosts: ExtensionRuntimeHost[] = [];

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.deactivateAll()));
    await Promise.all(tempRoots.splice(0).map((root) => fs.remove(root)));
  });

  async function installExtensions(
    definitions: Array<{ id: string; source: string }>,
  ): Promise<{ host: ExtensionRuntimeHost; diagnostics: Awaited<ReturnType<ExtensionRuntimeHost['sync']>> }> {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-repl-ext-'));
    tempRoots.push(tempRoot);
    const userRoot = path.join(tempRoot, 'user-extensions');
    const service = new ExtensionService({ userRoot });

    for (const def of definitions) {
      const packageRoot = path.join(tempRoot, def.id);
      await fs.ensureDir(path.join(packageRoot, 'dist'));
      await fs.writeJson(path.join(packageRoot, 'autohand.extension.json'), {
        schemaVersion: 1,
        extensionApi: 1,
        id: def.id,
        name: def.id,
        version: '1.0.0',
        description: `Fixture for ${def.id}`,
        contributes: { runtime: ['dist/extension.mjs'] },
      });
      await fs.writeFile(path.join(packageRoot, 'dist', 'extension.mjs'), def.source);
      await service.install(packageRoot, { trust: true });
    }

    const snapshot = await new ExtensionRegistry({ userRoot }).load();
    const host = new ExtensionRuntimeHost();
    hosts.push(host);
    const diagnostics = await host.sync(snapshot);
    return { host, diagnostics };
  }

  it('registers and executes selection actions, mention providers, input transforms, and ui.notify on API v1', async () => {
    const notifications: Array<{ message: string; tone?: string }> = [];
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-repl-ext-all-'));
    tempRoots.push(tempRoot);
    const userRoot = path.join(tempRoot, 'user-extensions');
    const packageRoot = path.join(tempRoot, 'autohand.repl-all');
    await fs.ensureDir(path.join(packageRoot, 'dist'));
    await fs.writeJson(path.join(packageRoot, 'autohand.extension.json'), {
      schemaVersion: 1,
      extensionApi: 1,
      id: 'autohand.repl-all',
      name: 'REPL All',
      version: '1.0.0',
      description: 'Exercises all REPL extension APIs',
      contributes: { runtime: ['dist/extension.mjs'] },
    });
    await fs.writeFile(
      path.join(packageRoot, 'dist', 'extension.mjs'),
      `
export function activate(api) {
  if (api.version !== 1) {
    throw new Error('Expected api.version === 1');
  }
  api.ui.notify('Activated REPL extension', 'success');
  api.ui.registerSelectionAction({
    id: 'explain-selection',
    label: 'Explain Selection',
    hint: 'Ask for a concise explanation',
    shortcut: 'X',
    async execute(context) {
      api.ui.notify('Running selection action', 'info');
      return 'Explain (' + context.workspaceRoot + '): ' + context.text;
    },
  });
  api.composer.registerMentionProvider({
    prefix: '#',
    description: 'Reference issue numbers',
    async complete(query, context) {
      return [
        { value: '#42', description: 'Fix bug in ' + context.workspaceRoot + ' (' + query + ')' },
      ];
    },
  });
  api.composer.registerInputTransform({
    id: 'trim-and-tag',
    transform(input, context) {
      return input.trim() + ' [' + context.workspaceRoot + ']';
    },
  });
}
`,
    );

    const service = new ExtensionService({ userRoot });
    await service.install(packageRoot, { trust: true });
    const snapshot = await new ExtensionRegistry({ userRoot }).load();
    const host = new ExtensionRuntimeHost();
    hosts.push(host);
    host.setNotifier((message, tone) => {
      notifications.push({ message, tone });
    });

    const diagnostics = await host.sync(snapshot);
    expect(diagnostics).toEqual([]);
    expect(notifications).toEqual([
      { message: 'Activated REPL extension', tone: 'success' },
    ]);

    const actions = host.getSelectionActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: 'explain-selection',
      label: 'Explain Selection',
      hint: 'Ask for a concise explanation',
      shortcut: 'x',
      extensionId: 'autohand.repl-all',
    });
    const actionResult = await actions[0].execute({
      text: 'const x = 1;',
      workspaceRoot: '/repo',
    });
    expect(actionResult).toBe('Explain (/repo): const x = 1;');
    expect(notifications).toEqual([
      { message: 'Activated REPL extension', tone: 'success' },
      { message: 'Running selection action', tone: 'info' },
    ]);

    const providers = host.getMentionProviders();
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      prefix: '#',
      description: 'Reference issue numbers',
      extensionId: 'autohand.repl-all',
    });
    await expect(providers[0].complete('bug', { workspaceRoot: '/repo' })).resolves.toEqual([
      { value: '#42', description: 'Fix bug in /repo (bug)' },
    ]);

    const transforms = host.getInputTransforms();
    expect(transforms).toHaveLength(1);
    expect(transforms[0]).toMatchObject({
      id: 'trim-and-tag',
      extensionId: 'autohand.repl-all',
    });
    await expect(host.applyInputTransforms('  hello world  ', '/repo')).resolves.toBe(
      'hello world [/repo]',
    );
  });

  it('allows extensions that register only a selection action, only a mention provider, or only an input transform', async () => {
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.only-selection',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'only-action',
    label: 'Only Action',
    execute: () => {},
  });
}
`,
      },
      {
        id: 'autohand.only-mention',
        source: `
export function activate(api) {
  api.composer.registerMentionProvider({
    prefix: '%',
    description: 'Percent provider',
    complete: () => [],
  });
}
`,
      },
      {
        id: 'autohand.only-transform',
        source: `
export function activate(api) {
  api.composer.registerInputTransform({
    id: 'only-transform',
    transform: (input) => input,
  });
}
`,
      },
    ]);

    expect(diagnostics).toEqual([]);
    expect(host.getSelectionActions().map((a) => a.id)).toEqual(['only-action']);
    expect(host.getMentionProviders().map((p) => p.prefix)).toEqual(['%']);
    expect(host.getInputTransforms().map((t) => t.id)).toEqual(['only-transform']);
  });

  it.each(['l', 'q', 's', 'p', 'm', 'c', 'L', 'C'])(
    'rejects selection action shortcut "%s" that shadows a built-in shortcut',
    async (shortcut) => {
      const { host, diagnostics } = await installExtensions([
        {
          id: 'autohand.bad-shortcut',
          source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'shadow-action',
    label: 'Shadow',
    shortcut: ${JSON.stringify(shortcut)},
    execute: () => {},
  });
}
`,
        },
      ]);

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0].code).toBe('runtime_activation_failed');
      expect(diagnostics[0].message).toMatch(/built-in shortcut/i);
      expect(host.getSelectionActions()).toEqual([]);
    },
  );

  it('rejects duplicate selection action shortcuts and duplicate selection action IDs across extensions', async () => {
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.ext-a',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'shared-action',
    label: 'Action A',
    shortcut: 'k',
    execute: () => 'a',
  });
}
`,
      },
      {
        id: 'autohand.ext-b',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'different-action',
    label: 'Action B',
    shortcut: 'K',
    execute: () => 'b',
  });
}
`,
      },
      {
        id: 'autohand.ext-c',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'shared-action',
    label: 'Action C',
    shortcut: 'z',
    execute: () => 'c',
  });
}
`,
      },
    ]);

    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.map((d) => d.extensionId)).toEqual(['autohand.ext-b', 'autohand.ext-c']);
    expect(diagnostics[0].message).toMatch(/shortcut/i);
    expect(diagnostics[1].message).toMatch(/conflicts with an existing selection action/i);
    expect(host.getSelectionActions().map((a) => a.extensionId)).toEqual(['autohand.ext-a']);
  });

  it.each(['/', '!', '@', '$', ':', '~'])(
    'rejects mention provider prefix "%s" that shadows a built-in trigger',
    async (prefix) => {
      const { host, diagnostics } = await installExtensions([
        {
          id: 'autohand.reserved-prefix',
          source: `
export function activate(api) {
  api.composer.registerMentionProvider({
    prefix: ${JSON.stringify(prefix)},
    description: 'Reserved trigger',
    complete: () => [],
  });
}
`,
        },
      ]);

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0].code).toBe('runtime_activation_failed');
      expect(diagnostics[0].message).toMatch(/built-in trigger/i);
      expect(host.getMentionProviders()).toEqual([]);
    },
  );

  it.each(['', ' ', '\t', 'a', 'Z', '5', '##', '#a'])(
    'rejects invalid mention provider prefix "%s" that is not a single non-whitespace punctuation char',
    async (prefix) => {
      const { host, diagnostics } = await installExtensions([
        {
          id: 'autohand.invalid-prefix',
          source: `
export function activate(api) {
  api.composer.registerMentionProvider({
    prefix: ${JSON.stringify(prefix)},
    description: 'Invalid trigger',
    complete: () => [],
  });
}
`,
        },
      ]);

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0].code).toBe('runtime_activation_failed');
      expect(diagnostics[0].message).toMatch(/single non-whitespace punctuation/i);
      expect(host.getMentionProviders()).toEqual([]);
    },
  );

  it('rejects colliding mention provider prefixes and duplicate input transform IDs across extensions', async () => {
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.first',
        source: `
export function activate(api) {
  api.composer.registerMentionProvider({
    prefix: '#',
    description: 'First hash provider',
    complete: () => [],
  });
  api.composer.registerInputTransform({
    id: 'normalize-input',
    transform: (input) => input,
  });
}
`,
      },
      {
        id: 'autohand.second-mention',
        source: `
export function activate(api) {
  api.composer.registerMentionProvider({
    prefix: '#',
    description: 'Colliding hash provider',
    complete: () => [],
  });
}
`,
      },
      {
        id: 'autohand.second-transform',
        source: `
export function activate(api) {
  api.composer.registerInputTransform({
    id: 'normalize-input',
    transform: (input) => input,
  });
}
`,
      },
    ]);

    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.map((d) => d.extensionId)).toEqual([
      'autohand.second-mention',
      'autohand.second-transform',
    ]);
    expect(diagnostics[0].message).toMatch(/conflicts with an existing mention provider/i);
    expect(diagnostics[1].message).toMatch(/conflicts with an existing input transform/i);
    expect(host.getMentionProviders().map((p) => p.extensionId)).toEqual(['autohand.first']);
    expect(host.getInputTransforms().map((t) => t.extensionId)).toEqual(['autohand.first']);
  });

  it('chains input transforms sequentially and isolates sync/async throwing transforms', async () => {
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.chain',
        source: `
export function activate(api) {
  api.composer.registerInputTransform({
    id: 'step-1-upper',
    transform(input) {
      return input.toUpperCase();
    },
  });
  api.composer.registerInputTransform({
    id: 'step-2-sync-throw',
    transform() {
      throw new Error('sync boom');
    },
  });
  api.composer.registerInputTransform({
    id: 'step-3-async-reject',
    async transform() {
      throw new Error('async boom');
    },
  });
  api.composer.registerInputTransform({
    id: 'step-4-non-string',
    transform() {
      return undefined;
    },
  });
  api.composer.registerInputTransform({
    id: 'step-5-suffix',
    async transform(input, context) {
      return input + '::' + context.workspaceRoot;
    },
  });
}
`,
      },
    ]);

    expect(diagnostics).toEqual([]);
    await expect(host.applyInputTransforms('hello', '/ws')).resolves.toBe('HELLO::/ws');
  });

  it('routes ui.notify to the configured notifier and safely no-ops when cleared or unset', async () => {
    const notifier = vi.fn();
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.notify-ext',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'notify-action',
    label: 'Notify',
    execute() {
      api.ui.notify('Warning message', 'warning');
      api.ui.notify('Default tone message');
    },
  });
}
`,
      },
    ]);

    expect(diagnostics).toEqual([]);
    const [action] = host.getSelectionActions();

    // No notifier set yet -> safe no-op
    expect(() => action.execute({ text: 'hi', workspaceRoot: '/ws' })).not.toThrow();

    host.setNotifier(notifier);
    action.execute({ text: 'hi', workspaceRoot: '/ws' });
    expect(notifier).toHaveBeenNthCalledWith(1, 'Warning message', 'warning');
    expect(notifier).toHaveBeenNthCalledWith(2, 'Default tone message', undefined);

    host.setNotifier(null);
    action.execute({ text: 'hi', workspaceRoot: '/ws' });
    expect(notifier).toHaveBeenCalledTimes(2);
  });

  it('clears all REPL collections and resets notifier cleanly on deactivateAll()', async () => {
    const notifier = vi.fn();
    const { host, diagnostics } = await installExtensions([
      {
        id: 'autohand.cleanup-ext',
        source: `
export function activate(api) {
  api.ui.registerSelectionAction({
    id: 'cleanup-action',
    label: 'Cleanup',
    shortcut: 'y',
    execute() {
      api.ui.notify('after deactivate', 'error');
    },
  });
  api.composer.registerMentionProvider({
    prefix: '&',
    description: 'Ampersand provider',
    complete: () => [{ value: '&1' }],
  });
  api.composer.registerInputTransform({
    id: 'cleanup-transform',
    transform: (input) => input + '!',
  });
}
`,
      },
    ]);

    expect(diagnostics).toEqual([]);
    host.setNotifier(notifier);
    const [savedAction] = host.getSelectionActions();

    expect(host.getSelectionActions()).toHaveLength(1);
    expect(host.getMentionProviders()).toHaveLength(1);
    expect(host.getInputTransforms()).toHaveLength(1);
    await expect(host.applyInputTransforms('ping', '/ws')).resolves.toBe('ping!');

    await host.deactivateAll();

    expect(host.getSelectionActions()).toEqual([]);
    expect(host.getMentionProviders()).toEqual([]);
    expect(host.getInputTransforms()).toEqual([]);
    await expect(host.applyInputTransforms('ping', '/ws')).resolves.toBe('ping');

    // Notifier was cleared on deactivateAll(), so invoking a stale action reference does not call it
    savedAction.execute({ text: 'stale', workspaceRoot: '/ws' });
    expect(notifier).not.toHaveBeenCalled();
  });
});
