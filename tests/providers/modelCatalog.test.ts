/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };

async function importCatalog() {
  vi.resetModules();
  return import("../../src/providers/modelCatalog.js");
}

describe("modelCatalog", () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it("loads bundled provider models from src/providers/models.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-bundled-models-"));
    process.env.AUTOHAND_HOME = dir;
    const {
      getBundledModelCatalogPath,
      getProviderDefaultModel,
      getProviderModelIds,
      getProviderModelOptions,
      getProviderRunnableModelIds,
    } = await importCatalog();

    expect(getBundledModelCatalogPath()).toMatch(/src\/providers\/models\.json$/);
    expect(getProviderDefaultModel("nvidia")).toBe("z-ai/glm-5.1");
    expect(getProviderModelIds("nvidia")).toContain("microsoft/phi-4-mini-instruct");
    expect(getProviderModelIds("nvidia")).not.toContain("mistralai/mistral-small-4-119b-2603");
    expect(getProviderModelIds("openai")).toEqual(expect.arrayContaining([
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.4",
    ]));
    for (const id of ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-astra', 'gpt-6.1-sol']) {
      expect(getProviderModelOptions('openai')).toContainEqual(expect.objectContaining({ id, contextWindow: 272_000 }));
    }
    expect(getProviderDefaultModel('openai')).toBe('gpt-5.4');
    expect(getProviderDefaultModel("xai")).toBe("grok-4.5");
    expect(getProviderModelIds("xai")).toEqual(expect.arrayContaining([
      "grok-4.5",
      "grok-4.5-latest",
      "grok-4.3",
      "grok-4.20-reasoning",
    ]));
    expect(getProviderDefaultModel("autohandai")).toBe("moa");
    expect(getProviderDefaultModel("anthropic")).toBe("claude-sonnet-5-5");
    expect(getProviderModelIds("anthropic")).toEqual(expect.arrayContaining([
      "claude-sonnet-5-5",
      "claude-opus-5",
      "claude-fable-5",
      "claude-opus-4-8",
      "claude-haiku-4-5",
    ]));
    expect(getProviderDefaultModel("openrouter")).toBe("anthropic/claude-sonnet-5-5");
    expect(getProviderModelIds("openrouter")).toEqual(expect.arrayContaining([
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-opus-5",
      "anthropic/claude-fable-5",
      "anthropic/claude-opus-4.8",
      "anthropic/claude-haiku-4.5",
    ]));
    expect(getProviderModelIds("openrouter")).not.toContain("anthropic/claude-5-sonnet");
    expect(getProviderModelIds("openrouter")).not.toContain("anthropic/claude-5-opus");
    expect(getProviderModelOptions("autohandai")).toEqual([
      expect.objectContaining({ id: "fantail", contextWindow: 262_144, maxTokens: 16_000 }),
      expect.objectContaining({ id: "moa", contextWindow: 1_000_000, maxTokens: 262_144 }),
      expect.objectContaining({ id: "auto", contextWindow: 262_144, maxTokens: 16_000 }),
      expect.objectContaining({ id: "gpt-5.6-luna", maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "deepseek-v4-flash", maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "gpt-6-sol", maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "grok-4.7", maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "qwen3.8-27b", maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "muse-wonder-1.0", contextWindow: 262_144, maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "qwen3.8-max", contextWindow: 262_144, maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "gemini-4-argon", contextWindow: 1_048_576, maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "gemini-4-hydrogen", contextWindow: 1_048_576, maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "gemini-4-carbon", contextWindow: 1_048_576, maxTokens: 16_000, toolCalls: true }),
      expect.objectContaining({ id: "gemini-4-neon", contextWindow: 1_048_576, maxTokens: 16_000, toolCalls: true }),
    ]);
    expect(Object.fromEntries(getProviderModelOptions("autohandai").map(model => [model.id, model.reasoningEfforts ?? []]))).toEqual({
      moa: ["medium", "high", "xhigh"], auto: ["medium", "high", "xhigh"],
      "gpt-6-sol": ["low", "medium", "high", "xhigh"], "grok-4.7": ["low", "medium", "high", "xhigh"],
      "gemini-4-argon": ["low", "medium", "high"], "gemini-4-hydrogen": ["low", "medium", "high"], "gemini-4-carbon": ["low", "medium", "high"], "gemini-4-neon": ["low", "medium", "high"],
      "muse-wonder-1.0": ["low", "medium", "high", "xhigh", "max"],
      "deepseek-v4-flash": ["none", "low", "high", "max"],
      fantail: [], "gpt-5.6-luna": [], "qwen3.8-27b": [], "qwen3.8-max": [],
    });
    expect(getProviderRunnableModelIds("autohandai")).toEqual(["fantail", "moa", "auto", "gpt-5.6-luna", "deepseek-v4-flash", "gpt-6-sol", "grok-4.7", "qwen3.8-27b", "muse-wonder-1.0", "qwen3.8-max", "gemini-4-argon", "gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-neon"]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps runtime defaults separate from user-facing defaults when needed", async () => {
    const { getProviderDefaultModel, getProviderRuntimeDefaultModel } = await importCatalog();

    expect(getProviderDefaultModel("mlx")).toBe("mlx-community/Llama-3.2-3B-Instruct-4bit");
    expect(getProviderRuntimeDefaultModel("mlx")).toBe("mlx-model");
  });

  it("keeps bundled catalog entries for every built-in provider", async () => {
    const { getProviderDefaultModel, getProviderModelIds } = await importCatalog();
    const providers = [
      "openrouter",
      "anthropic",
      "ollama",
      "llamacpp",
      "openai",
      "mlx",
      "llmgateway",
      "azure",
      "zai",
      "sakana",
      "vertexai",
      "xai",
      "cerebras",
      "nvidia",
      "deepseek",
      "bedrock",
      "autohandai",
    ] as const;

    for (const provider of providers) {
      expect(getProviderDefaultModel(provider), provider).not.toBe("");
      expect(getProviderModelIds(provider).length, provider).toBeGreaterThan(0);
    }
  });

  it("merges AUTOHAND_MODELS_CATALOG overrides ahead of bundled models", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-models-"));
    const overridePath = join(dir, "models.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
        providers: {
          nvidia: {
            defaultModel: "nvidia/new-catalog-model",
            models: [
              { id: "nvidia/new-catalog-model", displayName: "New Catalog Model" },
              "microsoft/phi-4-mini-instruct",
            ],
          },
        },
      }),
    );

    process.env.AUTOHAND_MODELS_CATALOG = overridePath;

    try {
      const {
        getProviderDefaultModel,
        getProviderModelIds,
        getProviderModelOptions,
      } = await importCatalog();

      expect(getProviderDefaultModel("nvidia")).toBe("nvidia/new-catalog-model");
      expect(getProviderModelIds("nvidia")[0]).toBe("nvidia/new-catalog-model");
      expect(getProviderModelIds("nvidia")).toContain("z-ai/glm-5.1");
      expect(getProviderModelOptions("nvidia")[0]).toEqual({
        id: "nvidia/new-catalog-model",
        displayName: "New Catalog Model",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("normalizes invalid Claude 5 aliases from an older downloaded catalog", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-models-"));
    const overridePath = join(dir, "models.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
        providers: {
          openrouter: {
            defaultModel: "anthropic/claude-5-sonnet",
            models: [
              "anthropic/claude-5-sonnet",
              "anthropic/claude-5-opus",
            ],
          },
        },
      }),
    );
    process.env.AUTOHAND_MODELS_CATALOG = overridePath;

    try {
      const { getProviderDefaultModel, getProviderModelIds } = await importCatalog();

      expect(getProviderDefaultModel("openrouter")).toBe("anthropic/claude-sonnet-5");
      expect(getProviderModelIds("openrouter")).toEqual(expect.arrayContaining([
        "anthropic/claude-sonnet-5",
        "anthropic/claude-opus-5",
      ]));
      expect(getProviderModelIds("openrouter")).not.toContain("anthropic/claude-5-sonnet");
      expect(getProviderModelIds("openrouter")).not.toContain("anthropic/claude-5-opus");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("inherits bundled metadata for incomplete model overrides", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-models-"));
    const overridePath = join(dir, "models.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
        providers: {
          autohandai: {
            models: [{ id: "fantail", displayName: "Custom Fantail" }],
          },
        },
      }),
    );
    process.env.AUTOHAND_MODELS_CATALOG = overridePath;

    try {
      const { getProviderModelOptions } = await importCatalog();

      expect(getProviderModelOptions("autohandai")[0]).toEqual(expect.objectContaining({
        id: "fantail",
        displayName: "Custom Fantail",
        contextWindow: 262_144,
        maxTokens: 16_000,
        toolCalls: true,
      }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses ~/.autohand/models.json as the default override path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-home-"));
    process.env.AUTOHAND_HOME = dir;

    try {
      const { getUserModelCatalogPath } = await importCatalog();

      expect(getUserModelCatalogPath()).toBe(join(dir, "models.json"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("overlays a cached Pi-compatible catalog without replacing the user override", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autohand-remote-models-"));
    process.env.AUTOHAND_HOME = dir;
    const remotePath = join(dir, "model-catalog", "models.json");
    mkdirSync(join(dir, "model-catalog"), { recursive: true });
    writeFileSync(remotePath, JSON.stringify({
      nvidia: {
        "nvidia/remote-model": {
          id: "nvidia/remote-model",
          name: "Remote Model",
          api: "openai-completions",
          provider: "nvidia",
          baseUrl: "https://integrate.api.nvidia.com/v1",
          reasoning: true,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 262144,
          maxTokens: 32768,
        },
      },
    }));
    writeFileSync(join(dir, "models.json"), JSON.stringify({
      providers: {
        nvidia: {
          defaultModel: "nvidia/local-model",
          models: ["nvidia/local-model"],
        },
      },
    }));

    try {
      const {
        getProviderDefaultModel,
        getProviderModelOptions,
        getRemoteModelCatalogPath,
      } = await importCatalog();

      expect(getRemoteModelCatalogPath()).toBe(remotePath);
      expect(getProviderDefaultModel("nvidia")).toBe("nvidia/local-model");
      expect(getProviderModelOptions("nvidia")).toEqual(expect.arrayContaining([
        { id: "nvidia/local-model" },
        {
          id: "nvidia/remote-model",
          displayName: "Remote Model",
          contextWindow: 262144,
          maxTokens: 32768,
          reasoningEffort: "high",
        },
      ]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
