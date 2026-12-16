import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { SlashCommandHandler } from '../../src/core/slashCommandHandler.js';
import { SLASH_COMMANDS } from '../../src/core/slashCommands.js';
import type { SlashCommandContext } from '../../src/core/slashCommandTypes.js';
import { credits, resetConfirmation } from '../../src/commands/credits.js';
import { resetAttempt } from '../../src/billing/resetAttempt.js';
import { launchInk } from '../../src/testing/drivers/ink-driver.js';
import { Modal } from '../../src/ui/ink/components/Modal.js';
import { changeLanguage } from '../../src/i18n/index.js';

function handler(token?: string) {
  return new SlashCommandHandler({
    config: { auth: { token }, api: { accountId: 'saved' }, autohandai: { authMode: 'api-key', apiKey: 'provider-key' } },
  } as unknown as SlashCommandContext, SLASH_COMMANDS);
}

const identity = { success: true, accountName: 'Studio', accountId: 'team_9' };
const terms = { creditsPerReset: 100, resetsRemaining: 5, eligible: true };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('reset credit slash commands', () => {
  it('separates permanent credits from the three refresh times on the selected account', async () => {
    vi.stubEnv('AUTOHAND_ACCOUNT_ID', 'team_9');
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...identity, ...terms, scope: 'account', balance: 500, pendingKey: null,
      windowResets: { window5h: '2030-01-01T05:00:00Z', window24h: '2030-01-02T00:00:00Z', week: '2030-01-07T00:00:00Z' },
    }));
    vi.stubGlobal('fetch', request);
    const result = stripAnsi(await handler('device').handle('/credits') ?? '');
    expect(result).toContain('Reset credits never expire');
    expect(result).toMatch(/5-hour.+2030/);
    expect(result).toMatch(/Daily.+2030/);
    expect(result).toMatch(/Weekly.+2030/);
    expect(result).toContain('/credits apply');
    expect(new URL(String(request.mock.calls[0]![0])).searchParams.get('include')).toBe('windows');
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['/credits', '/resets'])('registers %s and reads the current account without invoking a model', async command => {
    vi.stubEnv('AUTOHAND_ACCOUNT_ID', 'team_9');
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...identity, ...terms, scope: 'account', balance: 500 }));
    vi.stubGlobal('fetch', request);
    const cli = handler('device');
    expect(cli.isCommandSupported(command)).toBe(true);
    const result = stripAnsi(await cli.handle(command) ?? '');
    expect(result).toContain('Reset credits · Studio');
    expect(result).toMatch(/Balance\s+500/);
    expect(result).toMatch(/Resets remaining\s+5/);
    expect(result).toContain('100 credits per reset');
    expect(result).toContain('Monthly');
    expect(result).toContain('https://console.autohand.ai/billing?account=team_9');
    expect(request).toHaveBeenCalledOnce();
    const headers = new Headers(request.mock.calls[0]![1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer device');
    expect(headers.get('X-Autohand-Account-Id')).toBe('team_9');
  });

  it('never presents a hidden team balance or an unavailable reading as zero', async () => {
    vi.stubEnv('AUTOHAND_ACCOUNT_ID', 'team_9');
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...identity, scope: 'disabled' }))
      .mockResolvedValueOnce(Response.json({ ...identity, ...terms, scope: 'member', balance: 999 }))
      .mockResolvedValueOnce(new Response('private', { status: 503 }))
      .mockResolvedValueOnce(new Response('private', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ ...identity, ...terms, scope: 'account', balance: 0, resetsRemaining: 0, eligible: false }));
    vi.stubGlobal('fetch', request);
    const cli = handler('device');
    const disabled = await cli.handle('/resets');
    expect(disabled).toContain('member resets');
    expect(disabled).not.toMatch(/Balance|Resets remaining|billing/);
    const member = stripAnsi(await cli.handle('/credits') ?? '');
    expect(member).toMatch(/Resets remaining\s+5/);
    expect(member).not.toMatch(/Balance|999|billing/);
    const unavailable = await cli.handle('/credits');
    expect(unavailable).toContain('unavailable');
    expect(unavailable).not.toMatch(/private|Balance|Resets remaining/);
    expect(await cli.handle('/credits')).toContain('/login');
    const zero = stripAnsi(await cli.handle('/resets') ?? '');
    expect(zero).toMatch(/Balance\s+0/);
    expect(zero).toContain('ineligible');
  });

  it('does not use provider keys or accept spending instructions', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    expect(await handler().handle('/credits')).toContain('/login');
    expect(await handler('device').handle('/resets', ['use'])).toContain('read-only');
    expect(request).not.toHaveBeenCalled();
  });

  it('never opens confirmation or spends from scripts, disabled members, or a zero balance', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...identity, scope: 'disabled' }))
      .mockResolvedValueOnce(Response.json({ ...identity, ...terms, scope: 'member', pendingKey: null, resetsRemaining: 0 }));
    vi.stubGlobal('fetch', request);
    const config = { auth: { token: 'device' } } as SlashCommandContext['config'];
    const onBeforeModal = vi.fn();
    expect(await credits({ config, isNonInteractive: true, onBeforeModal }, ['apply'])).toContain('interactive');
    expect(request).not.toHaveBeenCalled();
    expect(await credits({ config, onBeforeModal }, ['apply'])).toContain('member resets');
    expect(stripAnsi(await credits({ config, onBeforeModal }, ['apply']) ?? '')).toMatch(/Resets remaining\s+0/);
    expect(onBeforeModal).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not equate an unavailable meter with an unscheduled refresh or a hidden balance', async () => {
    const member = { ...identity, ...terms, scope: 'member', resetsRemaining: 0, pendingKey: 'pending-key' };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...member, windowResets: null }))
      .mockResolvedValueOnce(Response.json({ ...member, windowResets: { window5h: null, window24h: null, week: null } }));
    vi.stubGlobal('fetch', request);
    vi.stubEnv('AUTOHAND_ACCOUNT_ID', 'team_9');
    const first = await handler('device').handle('/credits');
    expect(first).toContain('Refresh times unavailable');
    expect(first).toContain('/credits apply');
    expect(first).not.toMatch(/Balance|pending-key/);
    expect(await handler('device').handle('/resets')).toContain('No refresh scheduled');
  });

  it('keeps an unconfirmed reset across restarts scoped to the account and device without storing a token', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'autohand-credit-test-'));
    vi.stubEnv('AUTOHAND_HOME', home);
    const attempt = resetAttempt('device-token', 'team_9');
    const send = vi.fn(async (_key: string) => ({ status: 'unknown' as const }));
    await attempt.submit(null, null, send);
    const key = send.mock.calls[0]![0];
    const resumed = resetAttempt('device-token', 'team_9');
    expect(await resumed.read()).toBe(key);
    expect(await resetAttempt('another-device', 'team_9').read()).toBeNull();
    expect(await resetAttempt('device-token', 'other-team').read()).toBeNull();
    const directory = path.join(home, 'reset-attempts');
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(path.join(directory, files[0]!), 'utf8'))).toBe(key);
    expect(await resumed.submit(null, null, send)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    const retry = vi.fn(async (_key: string) => ({ status: 'applied' as const, resetsRemaining: 0 }));
    await resumed.submit(key, key, retry);
    expect(retry).toHaveBeenCalledExactlyOnceWith(key);
    expect(await resumed.read()).toBeNull();
  });

  it('localizes the confirmation and cancel option for Indonesian users', async () => {
    await changeLanguage('id');
    try {
      const prompt = resetConfirmation({ ...identity, ...terms, scope: 'member' }, false);
      expect(prompt.title).toContain('100 kredit');
      expect(prompt.options[0]?.label).toBe('Batal');
    } finally {
      await changeLanguage('en');
    }
  });

  it('offers cancel first, shows the account and cost, and closes the reset picker on Ctrl+C', async () => {
    const onCancel = vi.fn();
    const onSelect = vi.fn();
    const info = { ...identity, ...terms, scope: 'member' as const };
    const modal = launchInk(React.createElement(Modal, { ...resetConfirmation(info, false), mode: 'select', onSelect, onCancel }));
    try {
      await modal.settle();
      const snapshot = stripAnsi(modal.snapshot()).replace(/\s+/gu, ' ');
      expect(snapshot).toContain('Spend 100 credits on your usage in Studio?');
      expect(snapshot.indexOf('Cancel')).toBeLessThan(snapshot.indexOf('Reset my usage windows'));
      await modal.down();
      await modal.up();
      await modal.ctrlC();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledOnce();
      expect(resetConfirmation(info, true).title).toContain('Retry');
    } finally {
      modal.unmount();
    }
  });

  it('quietly returns to the composer when a balance lookup is canceled', async () => {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('The command did not forward the cancellation');
    });
    vi.stubGlobal('fetch', request);
    const config = { autohandai: { authMode: 'account', accountToken: 'device' } } as SlashCommandContext['config'];
    expect(await credits({
      config, runCancellableOperation: operation => operation(controller.signal),
    })).toBeNull();
    expect(request).toHaveBeenCalledOnce();
    expect(new Headers(request.mock.calls[0]![1]?.headers).get('Authorization')).toBe('Bearer device');
  });
});
