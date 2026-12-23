/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LLMGatewayClient } from '../../src/providers/LLMGatewayClient.js';
import {
  CUSTOM_PROVIDER_FIRST_TOKEN_TIMEOUT_MS,
  CUSTOM_PROVIDER_STREAM_IDLE_TIMEOUT_MS,
  CustomOpenAICompatibleProvider,
} from '../../src/providers/CustomOpenAICompatibleProvider.js';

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

  it('does not attach or replay reasoning_content for autohandai inferenceProvider', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok', reasoning_content: 'internal thought' }, finish_reason: 'stop' }],
      }),
    });
    global.fetch = fetchMock;
    const client = new LLMGatewayClient({ apiKey: 'test', model: 'model' }, { maxRetries: 0 }, undefined, 'autohandai');
    const result = await client.complete({
      messages: [
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: 'working',
          reasoningBlocks: [{ type: 'reasoning_content', reasoning_content: 'should not replay' }],
        },
      ],
      stream: false,
    });
    expect(result.reasoningBlocks).toBeUndefined();
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(payload.messages[1]).not.toHaveProperty('reasoning_content');
  });
});

describe('CustomOpenAICompatibleProvider streaming and split timeouts (#776)', () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('advertises streaming capability and uses generous first-token / shorter inter-token defaults', () => {
    const provider = new CustomOpenAICompatibleProvider({
      id: 'local', displayName: 'Local', apiFormat: 'openai-compatible',
      baseUrl: 'http://localhost:8000/v1', apiKeyRequired: false, model: 'qwen3.6',
    });
    expect(provider.getCapabilities()).toEqual({ nativeToolCalling: true, streaming: true });
    expect(CUSTOM_PROVIDER_FIRST_TOKEN_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(CUSTOM_PROVIDER_STREAM_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(CUSTOM_PROVIDER_STREAM_IDLE_TIMEOUT_MS).toBeLessThanOrEqual(45_000);
  });

  it('enables streaming when onDelta is provided and delivers live reasoning and content deltas', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { reasoning_content: 'plan ' } }] })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'Hello ' } }] })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'world' }, finish_reason: 'stop' }] })}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }));
    global.fetch = fetchMock;

    const provider = new CustomOpenAICompatibleProvider({
      id: 'local', displayName: 'Local', apiFormat: 'openai-compatible',
      baseUrl: 'http://localhost:8000/v1', apiKeyRequired: false, model: 'qwen3.6',
    }, { maxRetries: 0 });

    const deltas: Array<{ type: 'content' | 'reasoning'; text: string }> = [];
    const result = await provider.complete({
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (delta) => deltas.push(delta),
    });

    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(payload.stream).toBe(true);
    expect(payload.stream_options).toEqual({ include_usage: true });
    expect(deltas).toEqual([
      { type: 'reasoning', text: 'plan ' },
      { type: 'content', text: 'Hello ' },
      { type: 'content', text: 'world' },
    ]);
    expect(result.content).toBe('Hello world');
    expect(result.reasoning).toBe('plan');
  });

  it('tolerates slow local-model prefill longer than inter-token idle timeout, then enforces idle timeout between tokens', async () => {
    const encoder = new TextEncoder();
    // Scenario 1: first chunk arrives after 80ms (> 40ms idle timeout, < 300ms first-token timeout),
    // second chunk arrives 10ms later -> succeeds!
    const slowPrefillStream = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'p1', choices: [{ delta: { content: 'First ' } }] })}\n\n`));
          setTimeout(() => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'p1', choices: [{ delta: { content: 'Second' }, finish_reason: 'stop' }] })}\n\n`));
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          }, 10);
        }, 80);
      },
    });

    // Scenario 2: first chunk arrives quickly, then stalls for > 40ms idle timeout -> fails!
    const stalledMidStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'p2', choices: [{ delta: { content: 'Partial' } }] })}\n\n`));
        // Never sends next chunk or closes.
      },
    });

    // Scenario 3: never sends first chunk within 80ms first-token timeout -> fails!
    const stalledPrefillStream = new ReadableStream<Uint8Array>({
      start() {
        // Never sends any chunk.
      },
    });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(slowPrefillStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(stalledMidStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(stalledPrefillStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    global.fetch = fetchMock;

    const provider = new CustomOpenAICompatibleProvider(
      {
        id: 'exo', displayName: 'EXO', apiFormat: 'openai-compatible',
        baseUrl: 'http://localhost:52415/v1', apiKeyRequired: false, model: 'qwen3.6',
      },
      { maxRetries: 0 },
      { firstTokenTimeoutMs: 300, idleTimeoutMs: 40 },
    );

    const okResult = await provider.complete({
      messages: [{ role: 'user', content: 'long prefill' }],
      stream: true,
    });
    expect(okResult.content).toBe('First Second');

    await expect(provider.complete({
      messages: [{ role: 'user', content: 'stall mid-stream' }],
      stream: true,
    })).rejects.toThrow(/stalled before completion/i);

    const shortFirstTokenProvider = new CustomOpenAICompatibleProvider(
      {
        id: 'exo', displayName: 'EXO', apiFormat: 'openai-compatible',
        baseUrl: 'http://localhost:52415/v1', apiKeyRequired: false, model: 'qwen3.6',
      },
      { maxRetries: 0 },
      { firstTokenTimeoutMs: 80, idleTimeoutMs: 40 },
    );
    await expect(shortFirstTokenProvider.complete({
      messages: [{ role: 'user', content: 'stall prefill' }],
      stream: true,
    })).rejects.toThrow(/timed out waiting for first streamed token/i);
  });
});

describe('CustomOpenAICompatibleProvider non-JSON error bodies', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const completeAgainst = (status: number, body: string) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }));
    const provider = new CustomOpenAICompatibleProvider(
      {
        id: 'local', displayName: 'Local', apiFormat: 'openai-compatible',
        baseUrl: 'http://localhost:8000/v1', apiKeyRequired: false, model: 'model',
      },
      { maxRetries: 0 },
    );
    return provider.complete({ messages: [{ role: 'user', content: 'hello' }] });
  };

  it('keeps a plain-text explanation and classifies the error from it', async () => {
    await expect(completeAgainst(400, "This model's maximum context length is 8192 tokens."))
      .rejects.toMatchObject({
        code: 'context_overflow',
        message: expect.stringContaining('maximum context length is 8192 tokens'),
      });
  });

  it('shows the text of an HTML error page without its markup', async () => {
    const page = '<html><head><style>body { color: red }</style></head>'
      + '<body><h1>413 Request Entity Too Large</h1></body></html>';
    await expect(completeAgainst(413, page)).rejects.toHaveProperty(
      'message',
      'An unexpected error occurred. Please try again.\n413 Request Entity Too Large',
    );
  });

  it('bounds a very long error body', async () => {
    await expect(completeAgainst(502, 'x'.repeat(10_000))).rejects.toHaveProperty(
      'rawDetail',
      'x'.repeat(500),
    );
  });

  it('handles a large body of unclosed tags without stalling', async () => {
    const startedAt = performance.now();
    await expect(completeAgainst(502, `<p>Bad gateway</p>${'<style '.repeat(150_000)}`))
      .rejects.toHaveProperty('rawDetail', 'Bad gateway');
    expect(performance.now() - startedAt).toBeLessThan(5_000);
  });

  it('keeps the friendly message when the error body is empty', async () => {
    await expect(completeAgainst(413, '')).rejects.toHaveProperty(
      'message',
      'An unexpected error occurred. Please try again.',
    );
  });
});
