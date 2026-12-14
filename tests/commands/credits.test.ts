import { afterEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { SlashCommandHandler } from '../../src/core/slashCommandHandler.js';
import { SLASH_COMMANDS } from '../../src/core/slashCommands.js';
import type { SlashCommandContext } from '../../src/core/slashCommandTypes.js';
import { credits } from '../../src/commands/credits.js';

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
