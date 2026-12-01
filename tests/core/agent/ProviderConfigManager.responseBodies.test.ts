/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const modal = vi.hoisted(() => ({
  showModal: vi.fn(async () => null),
  showInput: vi.fn(async () => null),
  showPassword: vi.fn(async () => null),
  showConfirm: vi.fn(async () => false),
}));

vi.mock('../../../src/ui/ink/components/Modal.js', () => modal);

import { ProviderConfigManager } from '../../../src/core/agent/ProviderConfigManager.js';

type Dependencies = ConstructorParameters<typeof ProviderConfigManager>;

interface ProviderProbes {
  configureOllama(): Promise<void>;
  configureMLX(): Promise<void>;
  changeProviderModel(provider: 'ollama'): Promise<void>;
  verifyCustomProvider(provider: { baseUrl: string; model: string }): Promise<{ valid: boolean }>;
  validateApiKey(provider: 'openai', apiKey: string): Promise<{ valid: boolean }>;
}

function unreadResponse(status: number) {
  const cancel = vi.fn();
  return { cancel, response: new Response(new ReadableStream({ cancel }), { status }) };
}

function createProbes(): ProviderProbes {
  const runtime = {
    workspaceRoot: '/repo',
    config: {
      configPath: '/tmp/config.json',
      provider: 'ollama',
      ollama: { model: 'llama3.2:latest', baseUrl: 'http://localhost:11434' },
    },
    options: { model: 'llama3.2:latest' },
  };
  const dependencies = [
    runtime, () => ({ setModel: vi.fn(), getName: () => 'ollama' }), vi.fn(), () => 'ollama', vi.fn(),
    () => undefined, vi.fn(), { trackModelSwitch: vi.fn() }, {}, vi.fn(), vi.fn(), vi.fn(),
  ];
  return new ProviderConfigManager(...(dependencies as unknown as Dependencies)) as unknown as ProviderProbes;
}

describe('ProviderConfigManager releases response bodies it does not read', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['the Ollama setup probe fails', 503, (probes: ProviderProbes) => probes.configureOllama()],
    ['the MLX setup probe fails', 503, (probes: ProviderProbes) => probes.configureMLX()],
    ['the Ollama model list fails', 503, (probes: ProviderProbes) => probes.changeProviderModel('ollama')],
    ['custom provider verification fails', 401, (probes: ProviderProbes) =>
      probes.verifyCustomProvider({ baseUrl: 'http://localhost:9', model: 'm' })],
    ['an API key is accepted', 200, (probes: ProviderProbes) => probes.validateApiKey('openai', 'sk-test')],
  ])('when %s', async (_name, status, run) => {
    const { cancel, response } = unreadResponse(status);
    const request = vi.fn(async () => response);
    vi.stubGlobal('fetch', request);

    await run(createProbes());

    expect(request).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
