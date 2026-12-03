import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Unit tests never reach real hosts. A live response can land during another test's
 * fake-timer window and leave undici timers on the fake clock, and tests must not
 * depend on, or write to, production services.
 */
describe('test suite network guard', () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  it.each([
    'https://api.autohand.ai/v1/feature-flags/evaluate',
    'https://example.com/',
    new URL('https://api.github.com/repos/autohandai/code-cli/releases'),
  ])('refuses a real host: %s', async (url) => {
    await expect(fetch(url)).rejects.toThrow(/Real network access is disabled in tests/u);
  });

  it('refuses a Request for a real host', async () => {
    await expect(fetch(new Request('https://api.autohand.ai/health'))).rejects.toThrow(/api\.autohand\.ai/u);
  });

  it.each(['http://destination.invalid', 'https://service.test', 'http://api.example'])(
    'lets reserved names that never resolve to a real host through: %s',
    async (url) => {
      const failure = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => undefined, (error: unknown) => error);
      expect(String((failure as Error | undefined)?.message ?? '')).not.toMatch(/Real network access is disabled/u);
    },
  );

  it('still reaches a local test server', async () => {
    server = createServer((_request, response) => response.end('local ok'));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(await response.text()).toBe('local ok');
    const named = await fetch(`http://localhost:${port}/`);
    expect(await named.text()).toBe('local ok');
  });
});
