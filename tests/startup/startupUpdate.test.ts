import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VersionCheckResult } from '../../src/utils/versionCheck.js';
import {
  commandModeUpdateLine,
  createUpdatePromptStore,
  offerStartupUpdate,
  parseVersionOutput,
  relaunchCommand,
  resolveBackgroundUpdateNotice,
  runStartupUpdate,
  shouldOfferStartupUpdate,
  shouldPromptFor,
  toUpdateNotice,
  withTimeout,
  type StartupUpdateDeps,
  type UpdateNotice,
} from '../../src/startup/startupUpdate.js';

const NOW = new Date('2026-12-01T10:00:00Z');

function result(overrides: Partial<VersionCheckResult> = {}): VersionCheckResult {
  return {
    currentVersion: '0.9.12',
    latestVersion: '0.9.13',
    isUpToDate: false,
    updateAvailable: true,
    channel: 'stable',
    releaseUrl: 'https://github.com/autohandai/code-cli/releases/tag/v0.9.13',
    ...overrides,
  };
}

const notice: UpdateNotice = {
  currentVersion: '0.9.12',
  latestVersion: '0.9.13',
  channel: 'stable',
  releaseUrl: 'https://github.com/autohandai/code-cli/releases/tag/v0.9.13',
  updateCommand: 'npm install -g autohand-cli@latest',
};

describe('shouldOfferStartupUpdate', () => {
  const base = {
    launchMode: 'interactive' as const,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    env: {} as NodeJS.ProcessEnv,
  };

  it('offers in an interactive terminal session', () => {
    expect(shouldOfferStartupUpdate(base)).toBe(true);
    expect(shouldOfferStartupUpdate({ ...base, launchMode: 'resume' })).toBe(true);
  });

  it('never prompts for a one-shot --prompt run, piped input or a non-terminal output', () => {
    expect(shouldOfferStartupUpdate({ ...base, launchMode: 'command' })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, stdinIsTTY: false })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, stdoutIsTTY: false })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, structuredOutput: true })).toBe(false);
  });

  it('stays quiet in CI, offline, bare mode and when switched off', () => {
    expect(shouldOfferStartupUpdate({ ...base, env: { CI: 'true' } })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, env: { CI: 'false' } })).toBe(true);
    expect(shouldOfferStartupUpdate({ ...base, offline: true })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, env: { AUTOHAND_OFFLINE: '1' } })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, env: { AUTOHAND_OFFLINE: 'false' } })).toBe(true);
    expect(shouldOfferStartupUpdate({ ...base, bare: true })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, env: { AUTOHAND_SKIP_UPDATE_CHECK: '1' } })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, env: { AUTOHAND_SKIP_UPDATE_PROMPT: '1' } })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, checkForUpdates: false })).toBe(false);
    expect(shouldOfferStartupUpdate({ ...base, promptForUpdates: false })).toBe(false);
  });
});

describe('toUpdateNotice', () => {
  const hint = () => 'npm install -g autohand-cli@latest';

  it('describes an available update with the command for this install', () => {
    expect(toUpdateNotice(result(), hint)).toEqual(notice);
  });

  it('returns nothing when up to date, unknown or failed', () => {
    expect(toUpdateNotice(null, hint)).toBeNull();
    expect(toUpdateNotice(result({ updateAvailable: false, isUpToDate: true }), hint)).toBeNull();
    expect(toUpdateNotice(result({ latestVersion: null }), hint)).toBeNull();
    expect(toUpdateNotice(result({ error: 'offline' }), hint)).toBeNull();
  });

  it('treats a newer alpha build as an update on the alpha channel', () => {
    const alpha = toUpdateNotice(result({
      currentVersion: '0.9.13-alpha.9219b3f', latestVersion: '0.9.13-alpha.ceae6a4', channel: 'alpha',
    }), () => 'npm install -g autohand-cli@alpha');
    expect(alpha).toMatchObject({ latestVersion: '0.9.13-alpha.ceae6a4', channel: 'alpha', updateCommand: 'npm install -g autohand-cli@alpha' });
  });
});

describe('withTimeout', () => {
  it('returns the value when it settles in time and null when it does not', async () => {
    await expect(withTimeout(Promise.resolve(3), 50)).resolves.toBe(3);
    await expect(withTimeout(new Promise(() => {}), 10)).resolves.toBeNull();
  });

  it('returns null instead of throwing', async () => {
    await expect(withTimeout(Promise.reject(new Error('network down')), 50)).resolves.toBeNull();
  });
});

describe('shouldPromptFor', () => {
  it('asks about a version once a day and never about a skipped one', () => {
    expect(shouldPromptFor(notice, {}, NOW)).toBe(true);
    expect(shouldPromptFor(notice, { skippedVersion: '0.9.13' }, NOW)).toBe(false);
    expect(shouldPromptFor(notice, { skippedVersion: '0.9.12' }, NOW)).toBe(true);
    const askedAnHourAgo = { lastPrompt: { version: '0.9.13', at: '2026-12-01T09:00:00Z' } };
    expect(shouldPromptFor(notice, askedAnHourAgo, NOW)).toBe(false);
    const askedYesterday = { lastPrompt: { version: '0.9.13', at: '2026-11-30T09:00:00Z' } };
    expect(shouldPromptFor(notice, askedYesterday, NOW)).toBe(true);
    const askedAboutAnOlderRelease = { lastPrompt: { version: '0.9.12', at: '2026-12-01T09:59:00Z' } };
    expect(shouldPromptFor(notice, askedAboutAnOlderRelease, NOW)).toBe(true);
  });

  it('asks again when the stored time cannot be read', () => {
    expect(shouldPromptFor(notice, { lastPrompt: { version: '0.9.13', at: 'not a date' } }, NOW)).toBe(true);
  });
});

describe('createUpdatePromptStore', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'update-prompt-')); });
  afterEach(async () => { await fs.remove(dir); });

  it('round-trips the prompt state', async () => {
    const store = createUpdatePromptStore(path.join(dir, 'update-prompt.json'));
    await expect(store.read()).resolves.toEqual({});
    await store.write({ skippedVersion: '0.9.13' });
    await expect(store.read()).resolves.toEqual({ skippedVersion: '0.9.13' });
  });

  it('reads a corrupt or malformed file as empty and never throws on write failure', async () => {
    const file = path.join(dir, 'update-prompt.json');
    await fs.writeFile(file, '{not json');
    const store = createUpdatePromptStore(file);
    await expect(store.read()).resolves.toEqual({});
    await fs.writeJson(file, { skippedVersion: 7, lastPrompt: 'yesterday' });
    await expect(store.read()).resolves.toEqual({});
    const unwritable = createUpdatePromptStore(path.join(file, 'nested', 'state.json'));
    await expect(unwritable.write({ skippedVersion: '1.0.0' })).resolves.toBeUndefined();
  });
});

describe('offerStartupUpdate', () => {
  function deps(overrides: Partial<StartupUpdateDeps> = {}) {
    let state = {};
    const events: string[] = [];
    const value: StartupUpdateDeps = {
      notice,
      now: () => NOW,
      store: {
        read: vi.fn(async () => state),
        write: vi.fn(async (next) => { state = next; }),
      },
      prompt: vi.fn(async () => 'skip' as const),
      install: vi.fn(async () => 0),
      installedVersion: vi.fn(async () => '0.9.13'),
      relaunch: vi.fn(async () => 0),
      report: vi.fn((event) => { events.push(event.type); }),
      ...overrides,
    };
    return { value, events, state: () => state };
  }

  it('Skip continues loading without installing and records the prompt', async () => {
    const { value, state } = deps();
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'skipped' });
    expect(value.install).not.toHaveBeenCalled();
    expect(state()).toEqual({ lastPrompt: { version: '0.9.13', at: NOW.toISOString() } });
  });

  it('a dismissed prompt counts as Skip', async () => {
    const { value } = deps({ prompt: vi.fn(async () => null) });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'skipped' });
  });

  it('Skip this version stops asking about that version', async () => {
    const { value, state } = deps({ prompt: vi.fn(async () => 'skip-version' as const) });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'skipped-version' });
    expect(state()).toMatchObject({ skippedVersion: '0.9.13' });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'none' });
    expect(value.prompt).toHaveBeenCalledTimes(1);
  });

  it('does not prompt again the same day', async () => {
    const { value } = deps();
    await offerStartupUpdate(value);
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'none' });
    expect(value.prompt).toHaveBeenCalledTimes(1);
  });

  it('Update now installs, checks the installed version and starts the new one', async () => {
    const { value, events } = deps({ prompt: vi.fn(async () => 'update' as const), relaunch: vi.fn(async () => 3) });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'updated', version: '0.9.13', relaunchExitCode: 3 });
    expect(value.install).toHaveBeenCalledTimes(1);
    expect(value.relaunch).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['installing', 'updated']);
  });

  it('asks for a restart instead of relaunching when the new version cannot be confirmed', async () => {
    const { value, events } = deps({
      prompt: vi.fn(async () => 'update' as const),
      installedVersion: vi.fn(async () => '0.9.12'),
    });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'updated', version: '0.9.13' });
    expect(value.relaunch).not.toHaveBeenCalled();
    expect(events).toEqual(['installing', 'restart-required']);
  });

  it('a failed install continues on the current version', async () => {
    const { value, events } = deps({ prompt: vi.fn(async () => 'update' as const), install: vi.fn(async () => 1) });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'update-failed', exitCode: 1 });
    expect(value.relaunch).not.toHaveBeenCalled();
    expect(events).toEqual(['installing', 'install-failed']);
  });

  it('an installer that throws counts as a failed install', async () => {
    const { value } = deps({ prompt: vi.fn(async () => 'update' as const), install: vi.fn(async () => { throw new Error('spawn ENOENT'); }) });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'update-failed', exitCode: 1 });
  });

  it('still offers the update when the state file cannot be read', async () => {
    const { value } = deps({ store: { read: vi.fn(async () => { throw new Error('EACCES'); }), write: vi.fn(async () => {}) } });
    await expect(offerStartupUpdate(value)).resolves.toEqual({ kind: 'skipped' });
    expect(value.prompt).toHaveBeenCalledTimes(1);
  });
});

describe('parseVersionOutput', () => {
  it('reads stable and alpha versions from autohand --version', () => {
    expect(parseVersionOutput('0.9.13 (ceae6a4)\n')).toBe('0.9.13');
    expect(parseVersionOutput('0.9.13-alpha.ceae6a4 (ceae6a4)')).toBe('0.9.13-alpha.ceae6a4');
    expect(parseVersionOutput('v1.0.0')).toBe('1.0.0');
    expect(parseVersionOutput('')).toBeNull();
    expect(parseVersionOutput('command not found')).toBeNull();
  });
});

describe('relaunchCommand', () => {
  it('re-runs a compiled binary with the same arguments', () => {
    expect(relaunchCommand({ execPath: '/usr/local/bin/autohand', execArgv: [], argv: ['/usr/local/bin/autohand', '/$bunfs/root/autohand', '--resume', 'abc'] }))
      .toEqual({ command: '/usr/local/bin/autohand', args: ['--resume', 'abc'] });
    expect(relaunchCommand({ execPath: 'C:\\Users\\me\\autohand.exe', execArgv: [], argv: ['C:\\Users\\me\\autohand.exe', 'B:\\~BUN\\root\\autohand.exe'] }))
      .toEqual({ command: 'C:\\Users\\me\\autohand.exe', args: [] });
  });

  it('re-runs a Node script with its runtime flags and arguments', () => {
    expect(relaunchCommand({ execPath: '/usr/bin/node', execArgv: ['--enable-source-maps'], argv: ['/usr/bin/node', '/lib/node_modules/autohand-cli/dist/index.js', '-p', 'hi'] }))
      .toEqual({ command: '/usr/bin/node', args: ['--enable-source-maps', '/lib/node_modules/autohand-cli/dist/index.js', '-p', 'hi'] });
  });
});

describe('runStartupUpdate', () => {
  const context = { launchMode: 'interactive' as const, stdinIsTTY: true, stdoutIsTTY: true, env: {} as NodeJS.ProcessEnv };
  const memoryStore = () => {
    let state = {};
    return { read: async () => state, write: async (next: object) => { state = next; } };
  };

  it('does not even check when this start cannot ask', async () => {
    const check = vi.fn(async () => result());
    const prompt = vi.fn();
    await expect(runStartupUpdate({ currentVersion: '0.9.12', context: { ...context, launchMode: 'command' }, check, prompt, log: vi.fn() }))
      .resolves.toEqual({ kind: 'none' });
    expect(check).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  it('carries on without asking when the check is slower than the start-up budget', async () => {
    const prompt = vi.fn();
    await expect(runStartupUpdate({
      currentVersion: '0.9.12', context, check: () => new Promise(() => {}), prompt, log: vi.fn(), timeoutMs: 10, store: memoryStore(),
    })).resolves.toEqual({ kind: 'none' });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('asks when an update is available and reports a failed install in plain words', async () => {
    const log = vi.fn();
    const outcome = await runStartupUpdate({
      currentVersion: '0.9.12', context, check: async () => result(), prompt: async () => 'update', log,
      hint: () => 'npm install -g autohand-cli@latest', store: memoryStore(), install: async () => 2,
      installedVersion: async () => null, relaunch: async () => 0,
    });
    expect(outcome).toEqual({ kind: 'update-failed', exitCode: 2 });
    const lines = log.mock.calls.map(([line]) => String(line)).join('\n');
    expect(lines).toContain('npm install -g autohand-cli@latest');
    expect(lines).toContain('Continuing with 0.9.12');
  });

  it('passes the configured interval to the version check', async () => {
    const check = vi.fn(async () => result({ updateAvailable: false, isUpToDate: true }));
    await runStartupUpdate({ currentVersion: '0.9.12', context, check, prompt: vi.fn(), log: vi.fn(), checkIntervalHours: 6, store: memoryStore() });
    expect(check).toHaveBeenCalledWith('0.9.12', { checkIntervalHours: 6 });
  });
});

describe('commandModeUpdateLine', () => {
  const hint = () => 'npm install -g autohand-cli@latest';

  it('names the new version and the command for a person reading stderr', () => {
    expect(commandModeUpdateLine(result(), { stderrIsTTY: true, env: {}, hint }))
      .toBe('Autohand 0.9.13 is available (you have 0.9.12). Update: npm install -g autohand-cli@latest');
  });

  it('stays silent for scripts, structured output, CI and when nothing is newer', () => {
    expect(commandModeUpdateLine(result(), { stderrIsTTY: false, env: {}, hint })).toBeNull();
    expect(commandModeUpdateLine(result(), { stderrIsTTY: true, structuredOutput: true, env: {}, hint })).toBeNull();
    expect(commandModeUpdateLine(result(), { stderrIsTTY: true, env: { CI: 'true' }, hint })).toBeNull();
    expect(commandModeUpdateLine(null, { stderrIsTTY: true, env: {}, hint })).toBeNull();
    expect(commandModeUpdateLine(result({ updateAvailable: false }), { stderrIsTTY: true, env: {}, hint })).toBeNull();
  });
});

describe('resolveBackgroundUpdateNotice', () => {
  const hint = () => 'brew upgrade autohandai/code/autohand-code';

  it('reports an available update for protocol clients', async () => {
    const check = vi.fn(async () => result());
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: {}, check, hint }))
      .resolves.toMatchObject({ latestVersion: '0.9.13', updateCommand: 'brew upgrade autohandai/code/autohand-code' });
  });

  it('does not check when switched off, offline or in CI', async () => {
    const check = vi.fn(async () => result());
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: { AUTOHAND_SKIP_UPDATE_CHECK: '1' }, check, hint })).resolves.toBeNull();
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: { CI: '1' }, check, hint })).resolves.toBeNull();
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: {}, offline: true, check, hint })).resolves.toBeNull();
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: { AUTOHAND_OFFLINE: 'true' }, check, hint })).resolves.toBeNull();
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: {}, checkForUpdates: false, check, hint })).resolves.toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it('gives up quietly when the check fails or is slow', async () => {
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: {}, check: async () => { throw new Error('down'); }, hint })).resolves.toBeNull();
    await expect(resolveBackgroundUpdateNotice('0.9.12', { env: {}, check: () => new Promise(() => {}), hint, timeoutMs: 10 })).resolves.toBeNull();
  });
});
