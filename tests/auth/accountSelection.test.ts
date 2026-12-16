import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthClient } from '../../src/auth/AuthClient.js';

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AUTOHAND_ACCOUNT_ID;
});

describe('AuthClient accounts', () => {
  const client = new AuthClient({ baseUrl: 'https://api.test/v1/auth' });

  it('pins a confirmed reset to the previewed account and sends only one request with the retry key', async () => {
    const receipt = { success: true, accountId: 'team_9', status: 'applied', resetId: 'reset-id', creditsPerReset: 100, resetsRemaining: 3 };
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...receipt, balance: 300, grants: ['private'] }));
    vi.stubGlobal('fetch', request);
    expect(await client.applyResetCredit('device', 'team_9', 'operation-123')).toEqual({ status: 'applied', resetsRemaining: 3 });
    expect(request).toHaveBeenCalledExactlyOnceWith('https://api.test/v1/accounts/reset-credits/apply', expect.objectContaining({
      method: 'POST', redirect: 'error', signal: expect.any(AbortSignal), body: '{}',
    }));
    const headers = new Headers(request.mock.calls[0]![1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer device');
    expect(headers.get('Idempotency-Key')).toBe('operation-123');
    expect(headers.get('X-Autohand-Account-Id')).toBe('team_9');
  });

  it('distinguishes a rejected reservation from ambiguous delivery and refuses mismatched receipts', async () => {
    const request = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(Response.json({ success: true, status: 'applied', accountId: 'other', resetsRemaining: 1 }))
      .mockResolvedValueOnce(new Response('private', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ success: false, status: 'rejected', accountId: 'team_9' }, { status: 409 }))
      .mockResolvedValueOnce(new Response('private', { status: 403 }));
    vi.stubGlobal('fetch', request);
    const apply = () => client.applyResetCredit('device', 'team_9', 'operation-123');
    for (let i = 0; i < 3; i++) expect(await apply()).toEqual({ status: 'unknown' });
    expect(await apply()).toEqual({ status: 'rejected' });
    expect(await apply()).toEqual({ status: 'denied' });
    expect(request).toHaveBeenCalledTimes(5);
  });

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
});
