/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentPart } from "../../src/types.js";
import {
  AUTOHAND_AI_CLOUD_MODELS,
  AUTOHAND_AI_DEFAULT_BASE_URL,
  AutohandAIProvider,
  getAutohandAIAvailableModelOptions,
} from "../../src/providers/AutohandAIProvider.js";

describe("Autohand outage guidance", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it.each([[503, true], [401, false]] as const)(
    "includes status guidance only for service failures (HTTP %s)",
    async (status, includesStatus) => {
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json({ error: { message: "fixture failure" } }, { status })) as typeof globalThis.fetch;
      const provider = new AutohandAIProvider({ plan: "cloud", authMode: "api-key", apiKey: "test-key", model: "fantail" }, { maxRetries: 0 });
      const error = await provider.complete({ messages: [{ role: "user", content: "hi" }] }).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message.includes("https://status.autohand.ai")).toBe(includesStatus);
    },
  );
});

describe("AutohandAIProvider", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("names Autohand AI and the recovery action when a hosted model is not found", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      error: { message: "Fixture model is not available" },
    }, { status: 404 }));
    globalThis.fetch = fetchMock;
    const provider = new AutohandAIProvider({
      plan: "cloud", authMode: "api-key", apiKey: "test-key", model: "fantail",
    }, { maxRetries: 0 });

    await expect(provider.complete({ messages: [{ role: "user", content: "hi" }] }))
      .rejects.toMatchObject({
        code: "model_not_found", httpStatus: 404, retryable: false,
        message: expect.stringContaining("Autohand AI could not find the requested model. Use /model to select a different one."),
        rawDetail: "Fixture model is not available",
      });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the authenticated plan catalog and excludes non-chat models", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [
      { id: "fantail" }, { id: "auto" }, { id: "gpt-6-sol" }, { id: "weka" }, { id: "flux-2" },
    ] }));
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    const provider = new AutohandAIProvider({ plan: "cloud", authMode: "account", accountToken: "test-account", model: "fantail" });
    await expect(provider.listModels()).resolves.toEqual(["fantail", "auto", "gpt-6-sol"]);
    expect(fetchMock).toHaveBeenCalledWith(`${AUTOHAND_AI_DEFAULT_BASE_URL}/models`, expect.objectContaining({
      headers: { Authorization: "Bearer test-account" },
    }));
    expect(AUTOHAND_AI_CLOUD_MODELS).toEqual(expect.arrayContaining(["gpt-5.6-luna", "deepseek-v4-flash", "gpt-6-sol", "grok-4.7", "qwen3.8-27b"]));
  });

  it("applies an ACP effort change to the next Moa completion without mutating the source settings", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      id:"response",choices:[{message:{content:"Done"},finish_reason:"stop"}],
    }));
    globalThis.fetch=fetchMock as typeof globalThis.fetch;
    const settings={plan:"cloud" as const,authMode:"api-key" as const,apiKey:"test-key",model:"moa",reasoningEffort:"high" as const};
    const provider=new AutohandAIProvider(settings);
    provider.setReasoningEffort("xhigh");
    await provider.complete({messages:[{role:"user",content:"Test"}]});
    const body=JSON.parse(String(fetchMock.mock.calls[0]?.[1].body));
    expect(body.reasoning_effort).toBe("xhigh");
    expect(body.extra_body.chat_template_kwargs.reasoning_effort).toBe("xhigh");
    expect(settings.reasoningEffort).toBe("high");
  });

  it.each([
    ["gpt-6-sol", undefined, "low"], ["gpt-6-sol", "xhigh", "xhigh"],
    ["fantail", "low", undefined], ["gpt-6-sol", "max", undefined],
    ["deepseek-v4-flash", "none", "none"], ["muse-wonder-1.0", "max", "max"],
    ["moa", "low", undefined],
  ] as const)("validates effort for request model %s and override %s", async (model, reasoningEffort, expected) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
    }));
    globalThis.fetch = fetchMock;
    const provider = new AutohandAIProvider({ plan: "cloud", model: "auto", apiKey: "test", reasoningEffort: "low" });
    await provider.complete({ model, reasoningEffort, messages: [{ role: "user", content: "Test" }],
      chatTemplateKwargs: { enable_thinking: true, reasoning_effort: "medium" } });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe(expected);
    expect(body.extra_body.chat_template_kwargs).toEqual({ enable_thinking: true });
  });

  it("does not offer paid models when discovery fails or the account has no allowed models", async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: [] })) as typeof globalThis.fetch;
    const settings = { plan: "cloud" as const, apiKey: "test-key" };
    await expect(getAutohandAIAvailableModelOptions(settings)).rejects.toThrow("401");
    await expect(getAutohandAIAvailableModelOptions(settings)).resolves.toEqual([]);
  });

  it("offers Gemini 4 with effort, and Neon only once the service will run it", async () => {
    const settings = { plan: "cloud", authMode: "api-key", apiKey: "test-key" } as const;
    const list = async (neon: object) => {
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json({ data: [
        { id: "gemini-4-carbon" }, { id: "gemini-4-hydrogen" }, { id: "gemini-4-neon", ...neon },
      ] })) as typeof globalThis.fetch;
      return getAutohandAIAvailableModelOptions(settings);
    };
    const pending = await list({ runnable: false, availability: "pending" });
    expect(pending.map((model) => model.id).sort()).toEqual(["gemini-4-carbon", "gemini-4-hydrogen"]);
    const ready = await list({});
    expect(ready.map((model) => model.id)).toContain("gemini-4-neon");
    expect(ready.every((model) => model.reasoningEfforts?.join() === "low,medium,high")).toBe(true);
  });

  it.each(["weka", "autohand/weka", "autohandai/weka"])(
    "rejects the non-chat %s model instead of silently running Fantail",
    (model) => {
      expect(() => new AutohandAIProvider({
        plan: "cloud",
        authMode: "api-key",
        apiKey: "test-autohand-key",
        model,
      })).toThrow(
        "Weka cannot run as the main coding model. Eligible Autohand AI Cloud decision features may use Weka. Pick another model with /model or --model.",
      );
    },
  );

  it("rejects a Weka request override before sending a chat completion", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof globalThis.fetch;
    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "fantail",
    });

    await expect(provider.complete({
      model: "weka",
      messages: [{ role: "user", content: "Decide" }],
    })).rejects.toThrow(
      "Weka cannot run as the main coding model. Eligible Autohand AI Cloud decision features may use Weka. Pick another model with /model or --model.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['auto', 'autohand/auto'])("sends the singular %s model to the Autohand gateway", async (model) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        id: "autohand-response",
        created: 123,
        choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model,
    });

    await provider.complete({ messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      model?: string;
    };
    expect(body.model).toBe("auto");
  });

  it.each([
    ['https://api.autohand.ai/v1', 'https://inference.autohand.ai/v1'],
    ['https://api.autohand.ai/v1/', 'https://inference.autohand.ai/v1'],
    ['http://127.0.0.1:8787/v1', 'http://127.0.0.1:8787/v1'],
    ['https://custom.example/v1', 'https://custom.example/v1'],
  ])('resolves %s without changing custom endpoints', async (baseUrl, expected) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })));
    globalThis.fetch = fetchMock;
    const provider = new AutohandAIProvider({ plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', baseUrl, model: 'fantail' });
    await provider.complete({ messages: [] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${expected}/chat/completions`);
  });

  it('updates the tool limit when switching between Grok and other hosted models', () => {
    const provider = new AutohandAIProvider({ plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'grok-4.7' });
    expect(provider.getCapabilities().maxTools).toBe(128);
    provider.setModel('moa');
    expect(provider.getCapabilities().maxTools).toBeUndefined();
    provider.setModel('grok-4.7');
    expect(provider.getCapabilities().maxTools).toBe(128);
  });

  it("advertises native tool calling for Moa", () => {
    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "moa",
    });

    expect(provider.getCapabilities()).toEqual({ nativeToolCalling: true, streaming: true });
  });

  it.each([undefined, 5_000, 30_000, 600_000])('keeps the provider header floor with configured timeout %s', async (timeout) => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'Inspected response' }, finish_reason: 'stop' }],
    }), { headers: { 'content-type': 'application/json' } }));
    const provider = new AutohandAIProvider({
      plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'fantail',
    }, timeout === undefined ? undefined : { timeout });
    await provider.complete({ messages: [], stream: true });
    expect(timer).toHaveBeenCalledWith(expect.any(Function), Math.max(timeout ?? 300_000, 300_000));
  });

  it('accepts Moa headers after forty seconds with the legacy thirty-second setting', async () => {
    vi.useFakeTimers();
    try {
      globalThis.fetch = vi.fn((_url, init) => new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json({ choices: [{ message: { content: 'Long reasoning completed' }, finish_reason: 'stop' }] })), 40_000);
        init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      })) as typeof fetch;
      const provider = new AutohandAIProvider({ plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa' }, { timeout: 30_000 });
      const completion = expect(provider.complete({ messages: [{ role: 'user', content: 'Reason carefully' }], stream: true })).resolves.toMatchObject({ content: 'Long reasoning completed' });
      await vi.advanceTimersByTimeAsync(40_000);
      await completion;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([undefined, false])('does not replay a buffered completion after an ambiguous 300-second timeout with stream=%s', async (stream) => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn<typeof fetch>()
        .mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        }))
        .mockResolvedValueOnce(Response.json({
          choices: [{ message: { content: 'Recovered answer' }, finish_reason: 'stop' }],
        }));
      globalThis.fetch = fetchMock;
      const onRetry = vi.fn();
      const provider = new AutohandAIProvider({
        plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa',
      }, { maxRetries: 1, retryDelay: 1 });
      const result = provider.complete({
        messages: [{ role: 'user', content: 'Continue the task' }], stream, onRetry,
      }).then(response => ({ response }), (error: unknown) => ({ error }));

      await vi.advanceTimersByTimeAsync(300_001);

      expect(await result).toMatchObject({ error: { code: 'timeout', retryable: false } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows a Moa completion to exceed 300 seconds while reasoning continues to arrive', async () => {
    vi.useFakeTimers();
    try {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      }));
      globalThis.fetch = fetchMock;
      const provider = new AutohandAIProvider({
        plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa',
      });
      const result = provider.complete({ messages: [], stream: true });
      const send = (delta: object, finish_reason?: string) => controller.enqueue(new TextEncoder().encode(
        `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`,
      ));
      send({ reasoning_content: 'Working through the request. ' });
      await vi.advanceTimersByTimeAsync(200_000);
      send({ reasoning_content: 'Checking the result.' });
      await vi.advanceTimersByTimeAsync(200_000);
      send({ content: 'Completed the task.' }, 'stop');
      controller.close();

      await expect(result).resolves.toMatchObject({
        content: 'Completed the task.',
        reasoning: 'Working through the request. Checking the result.',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("migrates a retired cloud model name to Fantail before sending a request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        id: "autohand-response",
        created: 123,
        choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "sonnet",
    });

    await provider.complete({ messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as { model?: string };
    expect(body.model).toBe("fantail");
  });

  it("uses the Autohand AI cloud chat completions endpoint with API key auth and temperature 0.1", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id: "autohand-response",
          created: 123,
          choices: [
            {
              message: { content: "hello" },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 3,
            completion_tokens: 2,
            total_tokens: 5,
          },
        }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "fantail",
    });

    const response = await provider.complete({
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 32,
    });

    expect(response.content).toBe("hello");
    expect(fetchMock).toHaveBeenCalledWith(
      `${AUTOHAND_AI_DEFAULT_BASE_URL}/chat/completions`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer test-autohand-key",
          "Content-Type": "application/json",
          "x-source": "Autohand Code CLI",
        }),
      }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      model: string;
      temperature: number;
      max_tokens: number;
    };
    expect(body.model).toBe("fantail");
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(32);
  });

  describe("prompt cache affinity", () => {
    function mockCompletionFetch() {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          id: "autohand-response",
          created: 1,
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        }),
      });
      globalThis.fetch = fetchMock as typeof globalThis.fetch;
      return fetchMock;
    }

    it("forwards the session cache key as prompt_cache_key to the cloud gateway", async () => {
      const fetchMock = mockCompletionFetch();
      const provider = new AutohandAIProvider({
        plan: "cloud",
        authMode: "api-key",
        apiKey: "test-autohand-key",
        model: "fantail",
      });

      await provider.complete({
        messages: [{ role: "user", content: "hi" }],
        promptCache: { key: "ahpc_session-key" },
      });

      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
      expect(body.prompt_cache_key).toBe("ahpc_session-key");
    });

    it("omits prompt_cache_key when the request carries no cache directive", async () => {
      const fetchMock = mockCompletionFetch();
      const provider = new AutohandAIProvider({
        plan: "cloud",
        authMode: "api-key",
        apiKey: "test-autohand-key",
        model: "fantail",
      });

      await provider.complete({ messages: [{ role: "user", content: "hi" }] });

      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
      expect(body).not.toHaveProperty("prompt_cache_key");
    });
  });

  it("preserves screenshot content parts for the Autohand cloud gateway", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        id: "autohand-response",
        created: 123,
        choices: [{ message: { content: "The button is disabled." }, finish_reason: "stop" }],
      }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "moa",
    });
    const parts: ContentPart[] = [
      { type: "text", text: "What is wrong in this screenshot?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
    ];

    await provider.complete({
      messages: [{ role: "user", content: parts }],
    });

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[0]?.content).toEqual(parts);
  });

  it("uses the logged-in account token for cloud account auth", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id: "autohand-response",
          created: 123,
          choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
        }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "account",
      accountToken: "account-session-token",
      model: "moa",
    });

    await provider.complete({
      messages: [{ role: "user", content: "hi" }],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer account-session-token",
        }),
      }),
    );
  });

  it("sends Moa thinking effort through the OpenAI-compatible request body", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id: "autohand-response",
          created: 123,
          choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
        }),
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "test-autohand-key",
      model: "moa",
      reasoningEffort: "xhigh",
    });

    await provider.complete({
      messages: [{ role: "user", content: "think" }],
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      extra_body?: { chat_template_kwargs?: { reasoning_effort?: string } };
    };
    expect(body.extra_body?.chat_template_kwargs?.reasoning_effort).toBe("xhigh");
  });

  it("requires an API key when SDK mode uses cloud API-key auth", async () => {
    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "api-key",
      apiKey: "",
      model: "fantail",
    });

    await expect(
      provider.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow(/Autohand AI API key is required/);
  });

  describe("per-model max_tokens output caps", () => {
    function okFetchMock() {
      return vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            id: "autohand-response",
            created: 123,
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          }),
      });
    }

    function sentMaxTokens(fetchMock: ReturnType<typeof okFetchMock>): number | undefined {
      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as { max_tokens?: number };
      return body.max_tokens;
    }

    function cloudProvider(model: string) {
      return new AutohandAIProvider({
        plan: "cloud",
        authMode: "api-key",
        apiKey: "test-autohand-key",
        model,
      });
    }

    it("accepts the Fantail 16000 output cap from the model catalog", async () => {
      const fetchMock = okFetchMock();
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      await cloudProvider("fantail").complete({
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16_000,
      });

      expect(sentMaxTokens(fetchMock)).toBe(16_000);
    });

    it("defaults Fantail to its 16000 output cap when the caller omits max_tokens", async () => {
      const fetchMock = okFetchMock();
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      await cloudProvider("fantail").complete({
        messages: [{ role: "user", content: "hi" }],
      });

      expect(sentMaxTokens(fetchMock)).toBe(16_000);
    });

    it("preserves a below-cap fantail request unchanged", async () => {
      const fetchMock = okFetchMock();
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      await cloudProvider("fantail").complete({
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 512,
      });

      expect(sentMaxTokens(fetchMock)).toBe(512);
    });

    it("leaves a moa request below its large output cap untouched", async () => {
      const fetchMock = okFetchMock();
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      await cloudProvider("moa").complete({
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16_000,
      });

      expect(sentMaxTokens(fetchMock)).toBe(16_000);
    });

    it("clamps a moa request above the 262144 output cap down to 262144", async () => {
      const fetchMock = okFetchMock();
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      await cloudProvider("moa").complete({
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 300_000,
      });

      expect(sentMaxTokens(fetchMock)).toBe(262_144);
    });
  });

  it("includes the console upgrade URL when Moa is unavailable on the current tier", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: {
        type: "model_not_available",
        message: "This model requires a higher tier than free.",
        scope: "tier_models",
        upgradeUrl: "https://console.autohand.ai/upgrade/?from=cli&tier=pro",
      },
    }), {
      status: 403,
      headers: { "content-type": "application/json" },
    })) as typeof globalThis.fetch;

    const provider = new AutohandAIProvider({
      plan: "cloud",
      authMode: "account",
      accountToken: "account-session-token",
      model: "moa",
    });

    await expect(provider.complete({
      messages: [{ role: "user", content: "think" }],
    })).rejects.toThrow(
      "Access denied. This model requires a higher tier than free.\n" +
      "Please upgrade your plan: https://console.autohand.ai/upgrade/?from=cli&tier=pro",
    );
  });
});
