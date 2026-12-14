import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthClient } from '../../src/auth/AuthClient.js';
import { selectedAccountId } from '../../src/auth/accountSelection.js';
import type { LoadedConfig } from '../../src/types.js';

const config = (accountId?: string) => ({ api: accountId ? { accountId } : undefined }) as unknown as LoadedConfig;

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AUTOHAND_ACCOUNT_ID;
});

describe('selectedAccountId', () => {
  it('prefers the environment over the saved choice and ignores blanks', () => {
    expect(selectedAccountId(config())).toBeUndefined();
    expect(selectedAccountId(config('team_1'))).toBe('team_1');
    process.env.AUTOHAND_ACCOUNT_ID = ' team_env ';
    expect(selectedAccountId(config('team_1'))).toBe('team_env');
    process.env.AUTOHAND_ACCOUNT_ID = '   ';
    expect(selectedAccountId(config(' '))).toBeUndefined();
  });
});

describe('AuthClient accounts', () => {
  const client = new AuthClient({ baseUrl: 'https://api.test/v1/auth' });

  it('reads reset credits only for the selected account and does not retain extra billing data', async () => {
    const summary = {
      scope: 'account', accountName: 'Studio', accountId: 'team_9', balance: 600,
      resetsRemaining: 6, creditsPerReset: 100, eligible: true,
    };
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true, ...summary, grants: ['private'] }));
    vi.stubGlobal('fetch', request);
    expect(await client.fetchResetCredits('device', 'team_9')).toEqual(summary);
    expect(request).toHaveBeenCalledExactlyOnceWith('https://api.test/v1/accounts/reset-credits', expect.objectContaining({
      method: 'GET', redirect: 'error', signal: expect.any(AbortSignal),
    }));
    const headers = new Headers(request.mock.calls[0]![1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer device');
    expect(headers.get('X-Autohand-Account-Id')).toBe('team_9');
  });

  it.each([
    { creditsPerReset: 0 }, { balance: '500' }, { resetsRemaining: -1 }, { resetsRemaining: 1.5 },
    { resetsRemaining: 2 }, { accountName: '\x1b[Hfake' }, { accountId: 'other' }, { eligible: null }, { success: false },
  ])('treats invalid or mismatched account credit data as unavailable %j', async override => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      success: true, accountName: 'Studio', accountId: 'team_9', scope: 'account',
      creditsPerReset: 100, balance: 500, resetsRemaining: 5, eligible: true, ...override,
    })));
    expect(await client.fetchResetCredits('device', 'team_9')).toBeNull();
  });

  it('releases error bodies and honors cancellation', async () => {
    const response = new Response('internal', { status: 503 });
    const cancel = vi.spyOn(response.body!, 'cancel');
    const request = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal('fetch', request);
    expect(await client.fetchResetCredits('device')).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(new Headers(request.mock.calls[0]![1]?.headers).has('X-Autohand-Account-Id')).toBe(false);
    const controller = new AbortController();
    controller.abort();
    await expect(client.fetchResetCredits('device', undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('lists accounts with the API default and sends the chosen account on every call', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/accounts')) {
        return Response.json({
          success: true,
          activeAccountId: 'team_9',
          accounts: [
            { account: { id: 'personal_1', name: 'Ada', type: 'personal' }, role: 'owner', permissions: [] },
            { account: { id: 'team_9', name: 'Acme', type: 'team' }, role: 'contributor', permissions: [] },
            { account: { id: 'ent', name: 'Nope', type: 'enterprise' }, role: 'admin', permissions: [] },
          ],
        });
      }
      return Response.json({ user: { id: 'u' }, entitlement: { tier: 'team' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await client.listAccounts('tok', 'team_9')).toEqual({
      activeAccountId: 'team_9',
      accounts: [
        { id: 'personal_1', name: 'Ada', type: 'personal', role: 'owner' },
        { id: 'team_9', name: 'Acme', type: 'team', role: 'contributor' },
      ],
    });
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get('X-Autohand-Account-Id')).toBe('team_9');

    const entitlement = await client.fetchEntitlement('tok', 'team_9');
    expect(entitlement).toMatchObject({ tier: 'team', accountName: 'Acme' });
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get('X-Autohand-Account-Id')).toBe('team_9');
    expect(new Headers(fetchMock.mock.calls[2][1].headers).get('X-Autohand-Account-Id')).toBe('team_9');
  });

  it('sends no account header when nothing is chosen', async () => {
    const fetchMock = vi.fn(async () => Response.json({ user: { id: 'u' }, entitlement: { tier: 'free', freeRemaining: 20 } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await client.fetchEntitlement('tok')).toMatchObject({ tier: 'free' });
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has('X-Autohand-Account-Id')).toBe(false);
  });
});
