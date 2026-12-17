import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeOutboundMessages, normalizeToolCallHistory } from '../../src/providers/messagePayload.js';
import { CustomOpenAICompatibleProvider } from '../../src/providers/CustomOpenAICompatibleProvider.js';
import { ProviderFactory } from '../../src/providers/ProviderFactory.js';
import type { LLMToolCall, MultimodalMessage } from '../../src/types.js';

afterEach(() => { vi.restoreAllMocks(); });

function call(id: string, args: string): LLMToolCall {
  return { id, type: 'function', function: { name: 'read_file', arguments: args } };
}

function damagedHistory(args: string): MultimodalMessage[] {
  return [
    { role: 'user', content: 'Inspect the files' },
    { role: 'assistant', content: '', tool_calls: [call('damaged-call', args)] },
    { role: 'tool', tool_call_id: 'damaged-call', content: 'The tool arguments were invalid; no action ran.' },
    { role: 'user', content: 'Continue using the valid observations' },
  ];
}

describe('malformed native tool history', () => {
  it('preserves opaque reasoning blocks and does not reserialize valid arguments', () => {
    const valid: MultimodalMessage = {
      role: 'assistant', content: '', tool_calls: [call('valid', '{ "path": "package.json" }')],
      reasoningBlocks: [{ type: 'reasoning', id: 'opaque-reasoning', encrypted_content: 'opaque-payload' }],
    };
    expect(normalizeToolCallHistory([valid])[0]).toBe(valid);
    const invalid: MultimodalMessage = { ...valid, tool_calls: [call('invalid', '{"path":"unfinished')] };
    const normalized = normalizeToolCallHistory([invalid]);
    expect(normalized[0]?.reasoningBlocks).toBe(valid.reasoningBlocks);
    expect(normalized[0]?.tool_calls).toBeUndefined();
    expect(normalizeToolCallHistory(normalized)).toEqual(normalized);
  });

  it.each(['{"path":"unfinished', '', 'null', '[]', '"string"'])(
    'does not replay %j as a native function call or invent executable arguments', args => {
      const history = damagedHistory(args);
      const before = structuredClone(history);
      const payload = normalizeOutboundMessages(history);
      expect(payload.some(message => message.tool_calls !== undefined)).toBe(false);
      expect(payload.some(message => message.role === 'tool')).toBe(false);
      expect(JSON.stringify(payload)).toContain('invalid');
      expect(JSON.stringify(payload)).toContain('no action ran');
      expect(history).toEqual(before);
    },
  );

  it('keeps valid call arguments exactly and places recovered observations after native results', () => {
    const validArguments = '{ "path": "package.json" }';
    const history: MultimodalMessage[] = [
      { role: 'user', content: 'Inspect the files' },
      { role: 'assistant', content: 'Inspecting', tool_calls: [
        call('valid-call', validArguments), call('invalid-call', '{"path":"unfinished'),
      ] },
      { role: 'tool', tool_call_id: 'invalid-call', content: 'Invalid arguments were rejected.' },
      { role: 'tool', tool_call_id: 'valid-call', content: 'Existing package information' },
      { role: 'user', content: 'Continue' },
    ];
    const payload = normalizeOutboundMessages(history);
    expect(payload.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'user', 'user']);
    expect(payload[1]?.tool_calls).toEqual([call('valid-call', validArguments)]);
    expect(payload[2]).toMatchObject({ role: 'tool', tool_call_id: 'valid-call' });
    expect(payload[3]?.content).toContain('Invalid arguments were rejected.');
  });

  it('repairs invalid argument history at the actual custom-provider request boundary', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: 'Recovered' }, finish_reason: 'stop' }],
    })));
    const provider = new CustomOpenAICompatibleProvider({
      id: 'history-fixture', displayName: 'History Fixture', apiFormat: 'openai-compatible',
      baseUrl: 'https://fixture.invalid/v1', model: 'fixture-model', apiKeyRequired: false,
    }, { maxRetries: 0 });
    await provider.complete({ messages: damagedHistory('{"path":"unterminated') });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { messages: Array<Record<string, unknown>> };
    expect(payload.messages.some(message => message.tool_calls !== undefined)).toBe(false);
    expect(JSON.stringify(payload.messages)).toContain('no action ran');
  });
});

describe('custom provider reasoning effort', () => {
  it('forwards the selected model and provider defaults while honoring request overrides', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    })));
    const provider = ProviderFactory.create({
      provider: 'custom:fixture',
      customProviders: { fixture: {
        id: 'fixture', displayName: 'Fixture', apiFormat: 'openai-compatible',
        baseUrl: 'https://fixture.invalid/v1', apiKeyRequired: false, model: 'model-a', reasoningEffort: 'low',
        models: [{ id: 'model-a', reasoningEffort: 'none' }, { id: 'model-b', reasoningEffort: 'high' }, { id: 'model-c' }],
      } },
      network: { maxRetries: 0 },
    });
    const send = async (request: Parameters<typeof provider.complete>[0]) => {
      await provider.complete(request);
      return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as Record<string, unknown>;
    };
    const messages = [{ role: 'user' as const, content: 'hello' }];
    expect(await send({ messages })).toMatchObject({ model: 'model-a', reasoning_effort: 'none' });
    provider.setModel('model-b');
    expect(await send({ messages })).toMatchObject({ model: 'model-b', reasoning_effort: 'high' });
    expect(await send({ messages, model: 'model-c' })).toMatchObject({ model: 'model-c', reasoning_effort: 'low' });
    expect(await send({ messages, model: 'model-a', reasoningEffort: 'xhigh' })).toMatchObject({ model: 'model-a', reasoning_effort: 'xhigh' });
    expect(await send({ messages })).toMatchObject({ model: 'model-b', reasoning_effort: 'high' });
  });

  it('omits the effort when none was configured', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    })));
    const provider = new CustomOpenAICompatibleProvider({
      id: 'fixture', displayName: 'Fixture', apiFormat: 'openai-compatible',
      baseUrl: 'https://fixture.invalid/v1', apiKeyRequired: false, model: 'model-a',
    }, { maxRetries: 0 });
    await provider.complete({ messages: [{ role: 'user', content: 'hello' }] });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(payload).not.toHaveProperty('reasoning_effort');
  });

  it('sends the provider-level none value without model metadata', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    })));
    const provider = new CustomOpenAICompatibleProvider({
      id: 'fixture', displayName: 'Fixture', apiFormat: 'openai-compatible',
      baseUrl: 'https://fixture.invalid/v1', apiKeyRequired: false, model: 'model-a', reasoningEffort: 'none',
    }, { maxRetries: 0 });
    await provider.complete({ messages: [{ role: 'user', content: 'hello' }] });
    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(payload.reasoning_effort).toBe('none');
  });
});

describe('reasoning_content preservation across tool calls (#781)', () => {
  it('preserves reasoning_content on current-turn assistant messages even with trailing runtime context', () => {
    const history: MultimodalMessage[] = [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Earlier question' },
      {
        role: 'assistant',
        content: 'Earlier answer',
        reasoningBlocks: [{ type: 'reasoning_content', reasoning_content: 'old turn thinking' }],
      },
      { role: 'user', content: 'Read package.json' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [call('tc-1', '{"path":"package.json"}')],
        reasoningBlocks: [{ type: 'reasoning_content', reasoning_content: 'Need to inspect package.json first.' }],
      },
      { role: 'tool', tool_call_id: 'tc-1', content: '{"name":"autohand"}' },
      { role: 'system', runtimeContextKey: 'todo', content: 'Active todos: 1' },
    ];

    const payload = normalizeOutboundMessages(history);
    const assistants = payload.filter((message) => message.role === 'assistant');
    expect(assistants).toHaveLength(2);
    // Earlier turn reasoning is dropped.
    expect(assistants[0]).not.toHaveProperty('reasoning_content');
    // Current turn reasoning is preserved alongside tool_calls and null content.
    expect(assistants[1]).toMatchObject({
      role: 'assistant',
      content: null,
      reasoning_content: 'Need to inspect package.json first.',
      tool_calls: [call('tc-1', '{"path":"package.json"}')],
    });
  });

  it('ignores non-reasoning_content provider blocks and honors preserveReasoningContent: false', () => {
    const history: MultimodalMessage[] = [
      { role: 'user', content: 'Inspect' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [call('tc-1', '{"path":"a.ts"}')],
        reasoningBlocks: [
          { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque' },
          { type: 'thinking', thinking: 'anthropic thinking', signature: 'sig' },
        ],
      },
      { role: 'tool', tool_call_id: 'tc-1', content: 'ok' },
    ];
    expect(normalizeOutboundMessages(history)[1]).not.toHaveProperty('reasoning_content');

    const withReasoning: MultimodalMessage[] = [
      { role: 'user', content: 'Inspect' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [call('tc-1', '{"path":"a.ts"}')],
        reasoningBlocks: [{ type: 'reasoning_content', reasoning_content: 'step 1' }],
      },
      { role: 'tool', tool_call_id: 'tc-1', content: 'ok' },
    ];
    expect(normalizeOutboundMessages(withReasoning, { preserveReasoningContent: false })[1])
      .not.toHaveProperty('reasoning_content');
  });

  it('round-trips reasoning_content through CustomOpenAICompatibleProvider across buffered and streamed tool turns', async () => {
    const sseBody = [
      `data: ${JSON.stringify({ id: 's1', choices: [{ delta: { reasoning_content: 'Think step 1. ' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 's1', choices: [{ delta: { reasoning_content: 'Call read_file.' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 's1', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');

    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(sseBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: 'Done', reasoning_content: 'Final check.' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const provider = new CustomOpenAICompatibleProvider({
      id: 'exo', displayName: 'EXO', apiFormat: 'openai-compatible',
      baseUrl: 'http://localhost:52415/v1', apiKeyRequired: false, model: 'qwen3.6',
    }, { maxRetries: 0 });

    const firstReply = await provider.complete({
      messages: [{ role: 'user', content: 'Summarize README' }],
      stream: true,
    });
    expect(firstReply.reasoning).toBe('Think step 1. Call read_file.');
    expect(firstReply.reasoningBlocks).toEqual([
      { type: 'reasoning_content', reasoning_content: 'Think step 1. Call read_file.' },
    ]);

    const secondReply = await provider.complete({
      messages: [
        { role: 'user', content: 'Summarize README' },
        {
          role: 'assistant',
          content: firstReply.content,
          tool_calls: firstReply.toolCalls,
          reasoningBlocks: firstReply.reasoningBlocks,
        },
        { role: 'tool', tool_call_id: 'call_1', content: '# Autohand' },
      ],
      stream: false,
    });
    expect(secondReply.reasoningBlocks).toEqual([
      { type: 'reasoning_content', reasoning_content: 'Final check.' },
    ]);

    const secondPayload = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(secondPayload.messages[1]).toMatchObject({
      role: 'assistant',
      content: null,
      reasoning_content: 'Think step 1. Call read_file.',
    });
  });
});
