/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { InvalidArgumentError, type Command } from 'commander';

interface WebCommandDependencies {
  loadAccount: (configPath?: string) => Promise<string | undefined>;
  open: (url: string) => Promise<void>;
  print: (text: string) => void;
}

const defaults: WebCommandDependencies = {
  async loadAccount(configPath) {
    const { loadConfig } = await import('../config.js');
    return (await loadConfig(configPath, process.cwd())).api?.accountId;
  },
  async open(url) { const { default: open } = await import('open'); await open(url); },
  print: (text) => console.log(text),
};

function accountId(value: string): string {
  if (!/^[A-Za-z0-9_-]{1,200}$/u.test(value)) throw new InvalidArgumentError('Use an Autohand account ID.');
  return value;
}

export function registerWebCommand(program: Command, dependencies: WebCommandDependencies = defaults): void {
  program.command('web')
    .description('Open hosted developer chat with your Autohand browser account')
    .option('--account <id>', 'Select an Autohand account', accountId)
    .option('--no-open', 'Print the hosted chat URL without opening a browser')
    .action(async (options: { account?: string; open: boolean }, command: Command) => {
      const config: unknown = command.optsWithGlobals().config;
      const selected = options.account ?? await dependencies.loadAccount(typeof config === 'string' ? config : undefined);
      const destination = new URL('https://dev.autohand.ai/new');
      if (selected) destination.searchParams.set('account', accountId(selected));
      dependencies.print(destination.href);
      if (options.open) {
        try { await dependencies.open(destination.href); }
        catch { dependencies.print('Open the link above in your browser to continue.'); }
      }
    });
}
