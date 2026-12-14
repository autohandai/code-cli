/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LLMGatewayClient } from '../../src/providers/LLMGatewayClient.js';

describe('LLMGatewayClient', () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it.each([
    ['chrome', 'autohandai', 'chrome'],
    ['slack', 'autohandai', 'slack'],
    ['desktop', 'autohandai', 'desktop'],
    ['mobile', 'autohandai', 'mobile'],
    ['terminal', 'autohandai', undefined],
    ['private-client-name', 'autohandai', undefined],
    ['slack', 'external', undefined],
  ] as const)('reports only known surfaces for %s on %s', async (name, provider, expected) => {
    vi.stubEnv('AUTOHAND_CLIENT_NAME', name);
    try {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient({ apiKey: 'test', model: 'model' }, undefined, undefined, provider);
      await client.complete({ messages: [{ role: 'user', content: 'hello' }], stream: false });
      expect(fetchMock.mock.calls[0]?.[1].headers['x-autohand-client-type']).toBe(expected);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
