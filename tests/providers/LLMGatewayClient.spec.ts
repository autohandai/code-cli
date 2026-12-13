/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LLMGatewayClient } from '../../src/providers/LLMGatewayClient.js';
import type { LLMGatewaySettings, LLMMessage, NetworkSettings } from '../../src/types.js';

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

  describe('constructor', () => {
    it.each([429, 503])('waits for a custom provider Retry-After on HTTP %i', async (status) => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn()
          .mockResolvedValueOnce({ ok: false, status, headers: new Headers({ 'Retry-After': '3' }), json: async () => ({ error: { message: 'Temporarily busy' } }) })
          .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'retry', choices: [{ message: { content: 'ok' } }] }) });
        global.fetch = fetchMock;
        const client = new LLMGatewayClient({ apiKey: 'fixture', model: 'qwen', baseUrl: 'https://fixture.invalid/v1' }, { maxRetries: 1, retryDelay: 10 });
        const pending = client.complete({ messages: [{ role: 'user', content: 'hello' }] });
        await vi.advanceTimersByTimeAsync(2999);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(pending).resolves.toMatchObject({ content: 'ok' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps runtime notes in place and sends only one leading system message', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'roles', choices: [{ message: { content: 'ok' } }] }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient({ apiKey: 'fixture', model: 'qwen', baseUrl: 'https://fixture.invalid/v1' });
      await client.complete({ messages: [
        { role: 'system', content: 'Stable policy' },
        { role: 'system', content: 'Stable environment' },
        { role: 'assistant', content: 'Earlier session context' },
        { role: 'user', content: 'Continue the goal' },
        { role: 'system', content: 'Project Knowledge: fresh evidence' },
      ] });
      const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(payload.messages.filter((message: LLMMessage) => message.role === 'system')).toEqual([
        { role: 'system', content: 'Stable policy\n\nStable environment' },
      ]);
      expect(payload.messages[1].role).toBe('user');
      expect(payload.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('Project Knowledge: fresh evidence') });
      expect(payload.messages[0].content).not.toContain('fresh evidence');
    });

    it('should use default base URL when not provided', () => {
      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);
      expect(client).toBeDefined();
    });

    it('should use custom base URL when provided', () => {
      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o',
        baseUrl: 'https://custom.llmgateway.io/v1'
      };
      const client = new LLMGatewayClient(settings);
      expect(client).toBeDefined();
    });

    it('should apply network settings with limits', () => {
      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const networkSettings: NetworkSettings = {
        maxRetries: 10, // Should be capped at 5
        retryDelay: 2000,
        timeout: 60000
      };
      const client = new LLMGatewayClient(settings, networkSettings);
      expect(client).toBeDefined();
    });
  });

  /**
   * Regression, 2026-08-26: Autohand AI sessions failed with `Request timed out` and no
   * output. The abort budget guards time to response headers, and a non-streaming
   * completion sends none until it has generated the whole answer — which a reasoning
   * model does not do in the 30s `network.timeout` allows.
   */
  describe('request timeout budget', () => {
    const settings: LLMGatewaySettings = {
      apiKey: 'test-key',
      model: 'moa',
      baseUrl: 'https://api.autohand.ai/v1'
    };
    const networkSettings: NetworkSettings = {
      maxRetries: 0,
      retryDelay: 1,
      timeout: 30000
    };

    const budgetFor = async (stream: boolean): Promise<number> => {
      const delays: number[] = [];
      const realSetTimeout = globalThis.setTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(
        ((fn: () => void, ms?: number) => {
          if (typeof ms === 'number') delays.push(ms);
          return realSetTimeout(fn, ms);
        }) as unknown as typeof globalThis.setTimeout
      );

      const sse = [
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ].join('');
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          }
        }),
        json: () => Promise.resolve({
          id: 'test-id',
          created: Date.now(),
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
        })
      });

      const client = new LLMGatewayClient(settings, networkSettings);
      await client.complete({ messages: [{ role: 'user', content: 'Hello' }], stream });
      return Math.max(...delays);
    };

    it('gives a non-streaming completion the generation budget, not network.timeout', async () => {
      expect(await budgetFor(false)).toBe(300_000);
    });

    it('leaves a streaming request on network.timeout, which only guards time to headers', async () => {
      expect(await budgetFor(true)).toBe(30000);
    });
  });

  describe('timeout retries', () => {
    const settings: LLMGatewaySettings = {
      apiKey: 'test-key',
      model: 'moa',
      baseUrl: 'https://api.autohand.ai/v1'
    };

    const attemptsUntilTimeout = async (stream: boolean): Promise<number> => {
      const fetchMock = vi.fn().mockRejectedValue(
        Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      );
      global.fetch = fetchMock;

      const client = new LLMGatewayClient(settings, {
        maxRetries: 2,
        retryDelay: 1,
        timeout: 30000
      });
      await expect(
        client.complete({ messages: [{ role: 'user', content: 'Hello' }], stream })
      ).rejects.toThrow(/timed out|did not arrive/);
      return fetchMock.mock.calls.length;
    };

    it('retries a non-streaming timeout within the configured attempt limit', async () => {
      expect(await attemptsUntilTimeout(false)).toBe(3);
    });

    it('still retries a streaming timeout, where nothing arrived at all', async () => {
      expect(await attemptsUntilTimeout(true)).toBe(3);
    });

    it('does not replay an ambiguous Autohand AI timeout and gives support a request ID', async () => {
      const fetchMock = vi.fn().mockRejectedValue(
        Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      );
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(settings, {
        maxRetries: 3,
        retryDelay: 1,
        timeout: 60000
      }, {
        serviceName: 'Autohand AI',
        credentialName: 'Autohand AI API key',
        accountName: 'Autohand AI account',
      }, 'autohandai');

      const failure = await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      }).then(() => undefined, (error: unknown) => error as Error & { retryable?: boolean });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const requestId = fetchMock.mock.calls[0]?.[1]?.headers?.['x-autohand-client-request-id'];
      expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(failure).toMatchObject({ retryable: false });
      expect(failure?.message).toContain(`Request ID: ${requestId}`);
      expect(failure?.message).toContain('Check /usage before retrying');
    });
  });

  it('identifies a stalled Autohand AI stream without replaying it or leaking its timer', async () => {
    vi.useFakeTimers();
    try {
      const baseline = vi.getTimerCount();
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const fetchMock = vi.fn().mockResolvedValue(new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      }));
      global.fetch = fetchMock;
      const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'fantail' }, {
        maxRetries: 2, timeout: 1000, retryDelay: 1,
      }, {
        serviceName: 'Autohand AI', credentialName: 'Autohand AI API key', accountName: 'Autohand AI account',
      }, 'autohandai');
      const failure = client.complete({ messages: [{ role: 'user', content: 'Inspect Spotify' }], stream: true })
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1000);
      const error = await failure;
      const requestId = fetchMock.mock.calls[0]?.[1]?.headers?.['x-autohand-client-request-id'];
      expect(error).toMatchObject({ retryable: false, message: expect.stringContaining('Inference stream stalled') });
      expect(error).toMatchObject({ message: expect.stringContaining(`Request ID: ${requestId}`) });
      expect(error).toMatchObject({ message: expect.stringContaining('Check /usage before retrying') });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(baseline);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('setDefaultModel', () => {
    it('should update the default model', () => {
      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);
      client.setDefaultModel('claude-3-5-sonnet-20241022');
      expect(client).toBeDefined();
    });
  });

  describe('complete', () => {
    it('should make a successful request', async () => {
      const mockResponse = {
        id: 'test-id',
        created: Date.now(),
        choices: [{
          message: {
            role: 'assistant',
            content: 'Hello, I am an AI assistant.'
          },
          finish_reason: 'stop'
        }],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 20,
          total_tokens: 30
        }
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse)
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      const response = await client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      });

      expect(response.content).toBe('Hello, I am an AI assistant.');
      expect(response.finishReason).toBe('stop');
      expect(response.usage?.promptTokens).toBe(10);
      expect(response.usage?.completionTokens).toBe(20);
      expect(response.usage?.totalTokens).toBe(30);
    });

    it('should handle tool calls in response', async () => {
      const mockResponse = {
        id: 'test-id',
        created: Date.now(),
        choices: [{
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: 'call_123',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: '{"path": "/test.txt"}'
              }
            }]
          },
          finish_reason: 'tool_calls'
        }]
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse)
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      const response = await client.complete({
        messages: [{ role: 'user', content: 'Read the file' }],
        tools: [{
          name: 'read_file',
          description: 'Read a file',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' }
            }
          }
        }]
      });

      expect(response.toolCalls).toBeDefined();
      expect(response.toolCalls).toHaveLength(1);
      expect(response.toolCalls![0].function.name).toBe('read_file');
      expect(response.toolCalls![0].function.arguments).toBe('{"path": "/test.txt"}');
    });

    it('should include Authorization header when API key is provided', async () => {
      const mockResponse = {
        id: 'test-id',
        created: Date.now(),
        choices: [{
          message: { role: 'assistant', content: 'Test' },
          finish_reason: 'stop'
        }]
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse)
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'my-secret-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      });

      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            'Authorization': 'Bearer my-secret-key',
            'Content-Type': 'application/json',
            'x-source': 'autohand.ai'
          })
        })
      );
    });

    it('sends external gateways a source tag they accept (#757, #763)', async () => {
      // LLM Gateway rejects the request unless x-source holds only letters, digits, hyphens, dots and slashes.
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({
        id: 'test-id', created: 1, model: 'gpt-4o', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      }) });
      global.fetch = fetchMock;
      await new LLMGatewayClient({ apiKey: 'key', model: 'gpt-4o' }).complete({ messages: [{ role: 'user', content: 'Hello' }] });
      const source = (fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers['x-source'];
      expect(source).toMatch(/^[A-Za-z0-9./-]+$/u);
    });

    it('repairs turn shapes that upstream Claude models reject', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test-id',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const client = new LLMGatewayClient({
        apiKey: 'test-key',
        model: 'anthropic/claude-haiku-4.5'
      });

      await client.complete({
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: '   ' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{}' } },
              { id: 'call_b', type: 'function', function: { name: 'list_tree', arguments: '{}' } }
            ]
          },
          { role: 'tool', tool_call_id: 'call_a', content: '' }
        ]
      });

      const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
        messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>;
      };
      expect(payload.messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'tool',
      ]);
      expect(payload.messages[1]?.content).toBeNull();
      expect(payload.messages[2]).toEqual(expect.objectContaining({
        tool_call_id: 'call_a',
        content: '(no output)',
      }));
      expect(payload.messages[3]).toEqual(expect.objectContaining({ tool_call_id: 'call_b' }));
      expect(payload.messages[3]?.content).toBeTruthy();
    });

    it('preserves orphaned tool observations as user context without adding a system message', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test-id',
          choices: [{
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop'
          }]
        })
      });
      global.fetch = fetchMock;

      const client = new LLMGatewayClient({
        apiKey: 'test-key',
        model: 'deepseek-v4-flash'
      });

      await client.complete({
        messages: [
          { role: 'user', content: 'Continue' },
          {
            role: 'tool',
            content: 'orphan result',
            name: 'read_file',
            tool_call_id: 'missing_call'
          }
        ]
      });

      const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
        messages: Array<{ role: string; tool_call_id?: string }>;
      };
      expect(payload.messages).toEqual([
        { role: 'user', content: 'Continue' },
        {
          role: 'user',
          content: '[Recovered Tool Result: read_file]\norphan result',
        },
      ]);
    });

    it('serializes multimodal history to text for the text-only Autohand AI gateway', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test-id',
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const client = new LLMGatewayClient({
        apiKey: 'test-key',
        model: 'fantail',
      });
      const messages = [{
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'Describe this image.' },
          { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA==' } },
        ],
      }] as unknown as LLMMessage[];

      await client.complete({ messages });

      const payload = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
        messages: Array<{ content: unknown }>;
      };
      expect(payload.messages[0]?.content).toEqual(expect.any(String));
      expect(payload.messages[0]?.content).toContain('Describe this image.');
      expect(payload.messages[0]?.content).toContain('Image input omitted');
    });

    it('should throw friendly error on 401 authentication failure', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ error: { message: 'Invalid API key' } })
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'invalid-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.toThrow(/Authentication failed/);
    });

    it('does not classify low-information 400 responses as context overflow', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: true })
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings, { maxRetries: 0 });

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.toThrow(/request was malformed/i);
      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.not.toThrow(/context is too long|true/i);
    });

    it('should support provider-specific authentication wording for LLM Gateway-compatible APIs', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ error: { message: 'token expired or incorrect' } })
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'invalid-key',
        model: 'glm-4.5'
      };
      const client = new LLMGatewayClient(settings, { maxRetries: 0 }, {
        serviceName: 'Z.ai',
        credentialName: 'Z.ai API key',
        accountName: 'Z.ai account',
      });

      try {
        await client.complete({
          messages: [{ role: 'user', content: 'Hello' }]
        });
        expect.fail('Should have thrown');
      } catch (error) {
        expect((error as Error).message).toContain('Z.ai API key');
        expect((error as Error).message).not.toContain('LLM Gateway');
      }
    });

    it('should throw ApiError on 429 rate limit', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({ error: { message: 'Rate limit exceeded' } })
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      // Disable retries for this test
      const client = new LLMGatewayClient(settings, { maxRetries: 0 });

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.toMatchObject({ code: 'rate_limited' });
    });

    it('retries an Autohand AI upstream provider failure reported as code 2005', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          headers: new Headers(),
          json: () => Promise.resolve([{ code: 2005, message: 'Failed to get response from provider' }]),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            id: 'retry-success',
            choices: [{ message: { role: 'assistant', content: 'Recovered.' }, finish_reason: 'stop' }],
          }),
        });
      global.fetch = fetchMock;

      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 1, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).resolves.toMatchObject({ content: 'Recovered.' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('recommends a paid plan when Autohand AI quota is exhausted', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-14T00:00:00.000Z'));
      const originalTimeZone = process.env.TZ;
      process.env.TZ = 'Pacific/Auckland';
      const resetAt = Math.floor(Date.now() / 1000) + 2 * 60 * 60 + 30 * 60;
      // Rendered in the configured zone, so a UTC fallback would be 12 hours off.
      const expectedResetTime = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Pacific/Auckland',
      }).format(new Date(resetAt * 1000));
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: "You've used all your requests in this 5-hour window.",
            scope: 'window_5h',
            resetAt,
            upgradeUrl: 'https://console.autohand.ai/upgrade/?from=cli&tier=pro',
          },
        }),
      });

      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      try {
        await expect(client.complete({
          messages: [{ role: 'user', content: 'Hello' }],
        })).rejects.toMatchObject({
          code: 'rate_limited',
          retryable: false,
          message: [
            'Autohand AI 5-hour request quota reached.',
            "You've used all your requests in this 5-hour window.",
            `Resets ${expectedResetTime} (Pacific/Auckland) \u00b7 in 2h 30m.`,
            'Upgrade your Autohand Code plan for more usage: https://console.autohand.ai/upgrade/?from=cli&tier=pro',
          ].join('\n'),
        });
        expect(global.fetch).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
        if (originalTimeZone === undefined) {
          delete process.env.TZ;
        } else {
          process.env.TZ = originalTimeZone;
        }
      }
    });

    it('reports the Free monthly hard stop with its reset time and never retries', async () => {
      const resetAt = Math.floor(Date.now() / 1000) + 86400;
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: "You've used all 200 requests in this monthly window.",
            scope: 'window_month',
            resetAt,
            upgradeUrl: 'https://console.autohand.ai/upgrade/?from=cli&tier=pro',
          },
        }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).rejects.toMatchObject({
        code: 'rate_limited',
        retryable: false,
        message: expect.stringMatching(/Autohand AI monthly request quota reached\.[\s\S]*200 requests[\s\S]*Resets [^\n]+[\s\S]*Upgrade your Autohand Code plan/),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('falls back to the runtime time zone when TZ is not a usable zone', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-14T00:00:00.000Z'));
      const originalTimeZone = process.env.TZ;
      process.env.TZ = 'Definitely/NotAZone';
      const resetAt = Math.floor(Date.now() / 1000) + 45 * 60;
      const fallbackFormatter = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      const expectedZone = fallbackFormatter.resolvedOptions().timeZone;
      const expectedResetTime = fallbackFormatter.format(new Date(resetAt * 1000));
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: "You've used all your requests in this 5-hour window.",
            scope: 'window_5h',
            resetAt,
          },
        }),
      });

      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      try {
        const failure = await client
          .complete({ messages: [{ role: 'user', content: 'Hello' }] })
          .then(() => undefined, (error: unknown) => error as Error);

        expect(failure).toBeInstanceOf(Error);
        const message = failure?.message ?? '';
        expect(message).toContain(`Resets ${expectedResetTime} (${expectedZone ?? 'local time'})`);
        expect(message).toContain('\u00b7 in 45m.');
        expect(message).not.toContain('Definitely/NotAZone');
        expect(message).not.toContain('undefined');
      } finally {
        vi.useRealTimers();
        if (originalTimeZone === undefined) {
          delete process.env.TZ;
        } else {
          process.env.TZ = originalTimeZone;
        }
      }
    });

    it('reports a weekly quota reset safely when the timestamp is unavailable', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: "You've used all your requests for this week.",
            scope: 'window_week',
            resetAt: 'not-a-timestamp',
            upgradeUrl: 'https://console.autohand.ai/upgrade/?from=cli&tier=max',
          },
        }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).rejects.toMatchObject({
        code: 'rate_limited',
        retryable: false,
        message: expect.stringMatching(
          /weekly request quota reached\.[\s\S]*Reset time is temporarily unavailable\. Run \/usage to refresh your quota\./,
        ),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('identifies a 24-hour quota as terminal without calling it a generic rate limit', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '3600' }),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: "You've used all your requests in this 24-hour window.",
            scope: 'window_24h',
            resetAt: Math.floor(Date.now() / 1000) + 3600,
          },
        }),
      });
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).rejects.toMatchObject({
        code: 'rate_limited',
        message: expect.stringContaining('Autohand AI 24-hour request quota reached.'),
        retryable: false,
      });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it.each(['input_tpm', 'output_tpm'])(
      'retries an Autohand AI %s throttle after the server delay instead of aborting the turn',
      async (scope) => {
        vi.useFakeTimers();
        const fetchMock = vi.fn()
          .mockResolvedValueOnce({
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': '3' }),
            json: () => Promise.resolve({
              error: {
                type: 'rate_limited',
                message: 'Your uncached input-token throughput is exhausted for this minute.',
                scope,
                upgradeUrl: 'https://console.autohand.ai/upgrade/?from=cli&tier=max',
              },
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve({
              id: 'retry-success',
              created: Date.now(),
              choices: [{
                message: { role: 'assistant', content: 'Recovered after the bucket refilled.' },
                finish_reason: 'stop',
              }],
            }),
          });
        global.fetch = fetchMock;
        const client = new LLMGatewayClient(
          { apiKey: 'test-key', model: 'fantail' },
          { maxRetries: 1, retryDelay: 10 },
          {
            serviceName: 'Autohand AI',
            credentialName: 'Autohand AI API key',
            accountName: 'Autohand AI account',
          }, 'autohandai',
        );

        try {
          const completion = client.complete({
            messages: [{ role: 'user', content: 'Hello' }],
          });
          await vi.advanceTimersByTimeAsync(2_999);
          expect(fetchMock).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(1);
          await expect(completion).resolves.toMatchObject({
            content: 'Recovered after the bucket refilled.',
          });
          expect(fetchMock).toHaveBeenCalledTimes(2);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('reports each wait and retry to the caller so the UI can show a countdown', async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '3' }),
          json: () => Promise.resolve({
            error: {
              type: 'rate_limited',
              message: 'Your uncached input-token throughput is exhausted for this minute.',
              scope: 'input_tpm',
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            id: 'retry-success',
            created: Date.now(),
            choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          }),
        });
      global.fetch = fetchMock;
      const onRetry = vi.fn();
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 2, retryDelay: 10 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      try {
        const completion = client.complete({
          messages: [{ role: 'user', content: 'Hello' }],
          onRetry,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(onRetry).toHaveBeenLastCalledWith({
          phase: 'waiting',
          delayMs: 3_000,
          attempt: 1,
          maxAttempts: 2,
          reason: 'Autohand AI uncached input-token throughput',
        });
        await vi.advanceTimersByTimeAsync(3_000);
        await completion;
        expect(onRetry).toHaveBeenCalledTimes(2);
        expect(onRetry).toHaveBeenLastCalledWith({ phase: 'retrying', attempt: 1, maxAttempts: 2 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the throughput message and upgrade link when the throttle outlasts every retry', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '0' }),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: 'Your uncached input-token throughput is exhausted for this minute.',
            scope: 'input_tpm',
            upgradeUrl: 'https://console.autohand.ai/upgrade/?from=cli&tier=max',
          },
        }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 2, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).rejects.toMatchObject({
        code: 'rate_limited',
        retryable: true,
        scope: 'input_tpm',
        message: expect.stringMatching(
          /uncached input-token throughput reached[\s\S]*Upgrade your Autohand Code plan/,
        ),
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('retries a transient Autohand AI RPM throttle after the server delay', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-14T00:00:00.000Z'));
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '2' }),
          json: () => Promise.resolve({
            error: {
              type: 'rate_limited',
              message: 'Too many requests. Slow down and try again shortly.',
              scope: 'rpm',
            },
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            id: 'retry-success',
            created: Date.now(),
            choices: [{
              message: { role: 'assistant', content: 'Recovered after throttling.' },
              finish_reason: 'stop',
            }],
          }),
        });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 1, retryDelay: 10 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      try {
        const completion = client.complete({
          messages: [{ role: 'user', content: 'Hello' }],
        });
        await vi.advanceTimersByTimeAsync(1_999);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(completion).resolves.toMatchObject({
          content: 'Recovered after throttling.',
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not retry an Autohand AI rate limit with an unknown scope', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '1' }),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: 'Unknown rate-limit policy.',
            scope: 'unexpected_scope',
          },
        }),
      });
      global.fetch = fetchMock;
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 3, retryDelay: 0 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
      })).rejects.toMatchObject({ code: 'rate_limited' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('cancels while waiting to retry an Autohand AI RPM throttle', async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '60' }),
        json: () => Promise.resolve({
          error: {
            type: 'rate_limited',
            message: 'Too many requests. Slow down and try again shortly.',
            scope: 'rpm',
          },
        }),
      });
      const client = new LLMGatewayClient(
        { apiKey: 'test-key', model: 'fantail' },
        { maxRetries: 1, retryDelay: 10 },
        {
          serviceName: 'Autohand AI',
          credentialName: 'Autohand AI API key',
          accountName: 'Autohand AI account',
        }, 'autohandai',
      );
      let settled = false;
      const outcome = client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        signal: controller.signal,
      }).then(
        () => ({ error: null }),
        (error: unknown) => ({ error }),
      ).finally(() => {
        settled = true;
      });

      try {
        await vi.advanceTimersByTimeAsync(0);
        controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(true);
        await expect(outcome).resolves.toMatchObject({
          error: expect.objectContaining({ code: 'cancelled' }),
        });
        expect(global.fetch).toHaveBeenCalledTimes(1);
      } finally {
        await vi.runAllTimersAsync();
        await outcome;
        vi.useRealTimers();
      }
    });

    it('classifies provider token-per-minute request-size failures as non-retryable context overflow', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: () => Promise.resolve({
          error: {
            message: 'Request too large for model `llama-3.1-8b-instant` on tokens per minute (TPM): Limit 6000, Requested 36114, please reduce your message size and try again.'
          }
        })
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'llama-3.1-8b-instant'
      };
      const client = new LLMGatewayClient(settings, { maxRetries: 3, retryDelay: 1 });

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.toMatchObject({ code: 'context_overflow', retryable: false });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('should throw error for payload too large', async () => {
      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      // Create a message that exceeds the inference gateway's 6 MiB limit.
      const largeContent = 'x'.repeat(7 * 1024 * 1024);

      await expect(client.complete({
        messages: [{ role: 'user', content: largeContent }]
      })).rejects.toThrow(/Request payload too large/);
    });

    it('should handle request cancellation', async () => {
      const controller = new AbortController();

      global.fetch = vi.fn().mockImplementation(() => {
        return new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => {
            const error = new Error('Aborted');
            error.name = 'AbortError';
            reject(error);
          });
        });
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      const promise = client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        signal: controller.signal
      });

      controller.abort();

      await expect(promise).rejects.toThrow(/cancelled/i);
    });

    it('should handle network errors with friendly message', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('Network error'));

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings, { maxRetries: 0 });

      await expect(client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      })).rejects.toThrow(/Unable to connect/);
    });

    it('should use default values for temperature and max_tokens', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test',
          created: Date.now(),
          choices: [{ message: { content: 'Test' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      });

      const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(callBody.temperature).toBe(0.2);
      expect(callBody.max_tokens).toBe(16000);
    });

    it('should send tool_choice when provided', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test',
          created: Date.now(),
          choices: [{ message: { content: 'Test' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [{
          name: 'test_tool',
          description: 'A test tool',
          parameters: { type: 'object', properties: {} }
        }],
        toolChoice: 'auto'
      });

      const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(callBody.tool_choice).toBe('auto');
    });

    it('should include chat_template_kwargs in extra_body for NVIDIA reasoning models', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test',
          created: Date.now(),
          choices: [{ message: { content: 'Test response' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'deepseek-ai/deepseek-v4-pro'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        chatTemplateKwargs: {
          thinking: true,
          reasoning_effort: 'high'
        }
      });

      const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(callBody.extra_body).toBeDefined();
      expect(callBody.extra_body.chat_template_kwargs).toEqual({
        thinking: true,
        reasoning_effort: 'high'
      });
    });

    it('should include configured reasoning_effort for OpenAI-compatible providers', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test',
          created: Date.now(),
          choices: [{ message: { content: 'Test response' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'acme-code-1',
        baseUrl: 'https://api.acme.example/v1',
        reasoningEffort: 'high'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }]
      });

      const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(callBody.reasoning_effort).toBe('high');
      await client.complete({ messages: [], reasoningEffort: 'low' });
      await client.complete({ messages: [] });
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).reasoning_effort).toBe('low');
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).reasoning_effort).toBe('high');
    });

    it('should support Z.ai GLM chat_template_kwargs', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: 'test',
          created: Date.now(),
          choices: [{ message: { content: 'Test response' }, finish_reason: 'stop' }]
        })
      });
      global.fetch = fetchMock;

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'z-ai/glm-5.1'
      };
      const client = new LLMGatewayClient(settings);

      await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        chatTemplateKwargs: {
          enable_thinking: true,
          clear_thinking: false
        }
      });

      const callBody = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(callBody.extra_body.chat_template_kwargs).toEqual({
        enable_thinking: true,
        clear_thinking: false
      });
    });

    it('should handle streaming responses with reasoning content', async () => {
      // Create a mock stream with SSE data containing reasoning
      const encoder = new TextEncoder();
      const streamData = [
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"reasoning":"Let me think"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"reasoning_content":" about this"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"!"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ];

      const mockStream = new ReadableStream({
        start(controller) {
          streamData.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
          controller.close();
        }
      });

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        body: mockStream
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'deepseek-ai/deepseek-v4-pro'
      };
      const client = new LLMGatewayClient(settings);

      const response = await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true
      });

      expect(response.content).toBe('Hello!');
      expect(response.reasoning).toBe('Let me think about this');
      expect(response.finishReason).toBe('stop');
    });

    it('moves inline <think> blocks streamed inside content into reasoning', async () => {
      const encoder = new TextEncoder();
      const streamData = [
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"<think>\\nDraft the joke"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":" first.\\n</think>"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"\\n\\nWhy do programmers prefer dark mode?"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ];

      const mockStream = new ReadableStream({
        start(controller) {
          streamData.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
          controller.close();
        }
      });

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        body: mockStream
      });

      const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'moa' });
      const response = await client.complete({
        messages: [{ role: 'user', content: 'Tell me a joke' }],
        stream: true
      });

      expect(response.content).toBe('Why do programmers prefer dark mode?');
      expect(response.reasoning).toBe('Draft the joke first.');
    });

    it('keeps an unterminated <think> block out of the visible content', async () => {
      const encoder = new TextEncoder();
      const streamData = [
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"<think>Still reasoning when the budget ran out"},"finish_reason":"length"}]}\n\n',
        'data: [DONE]\n\n'
      ];
      const mockStream = new ReadableStream({
        start(controller) {
          streamData.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
          controller.close();
        }
      });
      global.fetch = vi.fn().mockResolvedValue({ ok: true, body: mockStream });

      const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'moa' });
      const response = await client.complete({
        messages: [{ role: 'user', content: 'Tell me a joke' }],
        stream: true
      });

      expect(response.content).toBe('');
      expect(response.reasoning).toBe('Still reasoning when the budget ran out');
      expect(response.finishReason).toBe('length');
    });

    it('moves inline <think> blocks out of a non-streaming completion', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'resp-1',
          created: 1234567890,
          choices: [{
            message: { role: 'assistant', content: '<think>Weigh two answers.</think>\n\nLight attracts bugs.' },
            finish_reason: 'stop'
          }]
        })
      });

      const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'moa' });
      const response = await client.complete({
        messages: [{ role: 'user', content: 'Tell me a joke' }],
        stream: false
      });

      expect(response.content).toBe('Light attracts bugs.');
      expect(response.reasoning).toBe('Weigh two answers.');
    });

    it('leaves content without think tags untouched and reports no reasoning', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'resp-2',
          created: 1234567890,
          choices: [{ message: { role: 'assistant', content: 'Plain answer <b>with</b> markup' }, finish_reason: 'stop' }]
        })
      });

      const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'moa' });
      const response = await client.complete({
        messages: [{ role: 'user', content: 'Hi' }],
        stream: false
      });

      expect(response.content).toBe('Plain answer <b>with</b> markup');
      expect(response.reasoning).toBeUndefined();
    });

    it('should handle streaming without reasoning content', async () => {
      const encoder = new TextEncoder();
      const streamData = [
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":"Just content"},"finish_reason":null}]}\n\n',
        'data: {"id":"stream-test","created":1234567890,"choices":[{"delta":{"content":" here"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ];

      const mockStream = new ReadableStream({
        start(controller) {
          streamData.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
          controller.close();
        }
      });

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        body: mockStream
      });

      const settings: LLMGatewaySettings = {
        apiKey: 'test-key',
        model: 'gpt-4o'
      };
      const client = new LLMGatewayClient(settings);

      const response = await client.complete({
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true
      });

      expect(response.content).toBe('Just content here');
      expect(response.finishReason).toBe('stop');
    });
  });


  describe('finish reason normalization', () => {
    const client = () => new LLMGatewayClient({ apiKey: 'test-key', model: 'gpt-4o' });
    const mockJson = (body: unknown) => {
      global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(body) });
    };

    it('maps a vendor max_tokens finish reason to length', async () => {
      mockJson({ id: 'r-1', created: 1, choices: [{ message: { role: 'assistant', content: '', }, finish_reason: 'max_tokens' }] });
      const response = await client().complete({ messages: [{ role: 'user', content: 'hi' }] });
      expect(response.finishReason).toBe('length');
    });

    it('keeps tool_calls as tool_calls', async () => {
      mockJson({ id: 'r-1', created: 1, choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      const response = await client().complete({ messages: [{ role: 'user', content: 'hi' }] });
      expect(response.finishReason).toBe('tool_calls');
    });
  });
});


describe('Autohand reset-credit guidance', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(['window_5h', 'window_24h', 'window_week'])('renders a trusted billing reset link for %s', async scope => {
    const resetUrl = 'https://console.autohand.ai/billing?account=team_1&from=cli-limit';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { type: 'rate_limited', scope, message: 'Window exhausted', resetAt: 1900000000, resetUrl } }, { status: 429 })));
    const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'fantail' }, { maxRetries: 0 }, { serviceName: 'Autohand AI', credentialName: 'API key', accountName: 'account' }, 'autohandai');
    await expect(client.complete({ messages: [{ role: 'user', content: 'hello' }] })).rejects.toThrow(`Skip the wait: use 100 reset credits to reset this window now. Packs start at US$10: ${resetUrl}`);
  });
  it.each(['https://evil.test/billing', 'http://console.autohand.ai/billing', 'https://console.autohand.ai/upgrade/'])('does not render an untrusted reset destination %s', async resetUrl => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { type: 'rate_limited', scope: 'window_5h', resetUrl } }, { status: 429 })));
    const client = new LLMGatewayClient({ apiKey: 'test-key', model: 'fantail' }, { maxRetries: 0 }, { serviceName: 'Autohand AI', credentialName: 'API key', accountName: 'account' }, 'autohandai');
    await expect(client.complete({ messages: [{ role: 'user', content: 'hello' }] })).rejects.not.toThrow('Skip the wait:');
  });
});
