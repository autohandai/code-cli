/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import {
  TOOL_KIND_MAP,
  TOOL_DISPLAY_NAMES,
  DEFAULT_ACP_COMMANDS,
  DEFAULT_ACP_MODES,
  resolveToolKind,
  resolveToolDisplayName,
  buildConfigOptions,
  parseAvailableModels,
  resolveDefaultMode,
  resolveDefaultModel,
} from "../../../src/modes/acp/types.js";
import type { LoadedConfig } from "../../../src/types.js";

const originalAutohandHome = process.env.AUTOHAND_HOME;
let catalogHome = "";

beforeAll(() => {
  catalogHome = mkdtempSync(join(tmpdir(), "autohand-acp-catalog-"));
  process.env.AUTOHAND_HOME = catalogHome;
});

afterAll(() => {
  if (originalAutohandHome === undefined) delete process.env.AUTOHAND_HOME;
  else process.env.AUTOHAND_HOME = originalAutohandHome;
  rmSync(catalogHome, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<LoadedConfig> = {}): LoadedConfig {
  return {
    configPath: "/tmp/test-config.json",
    provider: "openrouter",
    openrouter: {
      apiKey: "sk-test",
      model: "your-modelcard-id-here",
    },
    ...overrides,
  } as LoadedConfig;
}

// ===========================================================================
// TOOL_KIND_MAP
// ===========================================================================

describe("TOOL_KIND_MAP", () => {
  it('contains expected read tools with ToolKind "read"', () => {
    expect(TOOL_KIND_MAP["read_file"]).toBe("read");
    expect(TOOL_KIND_MAP["list_tree"]).toBe("read");
    expect(TOOL_KIND_MAP["list_directory"]).toBe("read");
    expect(TOOL_KIND_MAP["file_stats"]).toBe("read");
    expect(TOOL_KIND_MAP["file_info"]).toBe("read");
    expect(TOOL_KIND_MAP["project_info"]).toBe("read");
    expect(TOOL_KIND_MAP["workspace_info"]).toBe("read");
    expect(TOOL_KIND_MAP["dependency_list"]).toBe("read");
  });

  it('contains expected search tools with ToolKind "search"', () => {
    expect(TOOL_KIND_MAP["find_grep"]).toBe("search");
    expect(TOOL_KIND_MAP["fff_find"]).toBe("search");
    expect(TOOL_KIND_MAP["find"]).toBe("search");
    // find remains classified for compatibility, but fff_* tools are the exposed defaults.
  });

  it('contains expected edit tools with ToolKind "edit"', () => {
    expect(TOOL_KIND_MAP["write_file"]).toBe("edit");
    expect(TOOL_KIND_MAP["apply_patch"]).toBe("edit");
    expect(TOOL_KIND_MAP["replace_in_file"]).toBe("edit");
    expect(TOOL_KIND_MAP["create_directory"]).toBe("edit");
  });

  it('contains expected execute tools with ToolKind "execute"', () => {
    expect(TOOL_KIND_MAP["run_command"]).toBe("execute");
    expect(TOOL_KIND_MAP["run_tool_script"]).toBe("execute");
    expect(TOOL_KIND_MAP["custom_command"]).toBe("execute");
    expect(TOOL_KIND_MAP["git_status"]).toBe("execute");
    expect(TOOL_KIND_MAP["git_commit"]).toBe("execute");
  });

  it("contains move and delete tool kinds", () => {
    expect(TOOL_KIND_MAP["rename_path"]).toBe("move");
    expect(TOOL_KIND_MAP["delete_path"]).toBe("delete");
  });

  it("contains fetch tool kinds for web operations", () => {
    expect(TOOL_KIND_MAP["web_search"]).toBe("fetch");
    expect(TOOL_KIND_MAP["web_repo"]).toBe("fetch");
  });

  it("contains think tool kinds", () => {
    expect(TOOL_KIND_MAP["todo_write"]).toBe("think");
    expect(TOOL_KIND_MAP["plan"]).toBe("think");
    expect(TOOL_KIND_MAP["thinking"]).toBe("think");
    expect(TOOL_KIND_MAP["smart_context_cropper"]).toBe("think");
  });

  it("contains other tool kinds", () => {
    expect(TOOL_KIND_MAP["save_memory"]).toBe("other");
    expect(TOOL_KIND_MAP["recall_memory"]).toBe("other");
    expect(TOOL_KIND_MAP["tools_registry"]).toBe("other");
  });
});

// ===========================================================================
// TOOL_DISPLAY_NAMES
// ===========================================================================

describe("TOOL_DISPLAY_NAMES", () => {
  it("has a display name for every entry in TOOL_KIND_MAP", () => {
    for (const toolName of Object.keys(TOOL_KIND_MAP)) {
      expect(TOOL_DISPLAY_NAMES).toHaveProperty(toolName);
      expect(typeof TOOL_DISPLAY_NAMES[toolName]).toBe("string");
      expect(TOOL_DISPLAY_NAMES[toolName].length).toBeGreaterThan(0);
    }
  });

  it("maps known tools to correct display names", () => {
    expect(TOOL_DISPLAY_NAMES["read_file"]).toBe("Read");
    expect(TOOL_DISPLAY_NAMES["write_file"]).toBe("Write");
    expect(TOOL_DISPLAY_NAMES["run_command"]).toBe("Run");
    expect(TOOL_DISPLAY_NAMES["git_status"]).toBe("Git Status");
    expect(TOOL_DISPLAY_NAMES["delete_path"]).toBe("Delete");
    expect(TOOL_DISPLAY_NAMES["apply_patch"]).toBe("Patch");
    expect(TOOL_DISPLAY_NAMES["dependency_add"]).toBe("Add Dep");
  });
});

// ===========================================================================
// DEFAULT_ACP_COMMANDS
// ===========================================================================

describe("DEFAULT_ACP_COMMANDS", () => {
  it("has exactly 37 commands", () => {
    expect(DEFAULT_ACP_COMMANDS).toHaveLength(37);
  });

  it("each command has name and description strings", () => {
    for (const cmd of DEFAULT_ACP_COMMANDS) {
      expect(typeof cmd.name).toBe("string");
      expect(cmd.name.length).toBeGreaterThan(0);
      expect(typeof cmd.description).toBe("string");
      expect(cmd.description.length).toBeGreaterThan(0);
    }
  });

  it("includes well-known commands", () => {
    const names = DEFAULT_ACP_COMMANDS.map((c) => c.name);
    expect(names).toContain("help");
    expect(names).toContain("new");
    expect(names).toContain("model");
    expect(names).toContain("undo");
    expect(names).toContain("resume");
    expect(names).toContain("sessions");
    expect(names).toContain("memory");
    expect(names).toContain("feedback");
    expect(names).toContain("agents");
    expect(names).toContain("automode");
    expect(names).toContain("autoresearch");
    expect(names).toContain("lint");
    expect(names).toContain("mcp");
    expect(names).toContain("mcp install");
    expect(names).toContain("sync");
    expect(names).toContain("history");
    expect(names).toContain("login");
    expect(names).toContain("logout");
    expect(names).toContain("learn");
    expect(names).toContain("goal");
    expect(names).toContain("skills search");
    expect(names).toContain("skills trending");
    expect(names).toContain("skills remove");
  });
});

// ===========================================================================
// DEFAULT_ACP_MODES
// ===========================================================================

describe("DEFAULT_ACP_MODES", () => {
  it("exposes Autohand's four interaction modes in order", () => {
    expect(DEFAULT_ACP_MODES).toEqual([
      expect.objectContaining({ id: "default", name: "Ask" }),
      expect.objectContaining({ id: "plan", name: "Plan" }),
      expect.objectContaining({ id: "yolo", name: "YOLO" }),
      expect.objectContaining({ id: "automode", name: "Auto" }),
    ]);
  });

  it("each mode has id, name, and description strings", () => {
    for (const mode of DEFAULT_ACP_MODES) {
      expect(typeof mode.id).toBe("string");
      expect(mode.id.length).toBeGreaterThan(0);
      expect(typeof mode.name).toBe("string");
      expect(mode.name.length).toBeGreaterThan(0);
      expect(typeof mode.description).toBe("string");
      expect(mode.description.length).toBeGreaterThan(0);
    }
  });
});

// ===========================================================================
// resolveToolKind()
// ===========================================================================

describe("resolveToolKind()", () => {
  it("returns correct kind for known tools", () => {
    expect(resolveToolKind("read_file")).toBe("read");
    expect(resolveToolKind("find_grep")).toBe("search");
    expect(resolveToolKind("fff_find")).toBe("search");
    expect(resolveToolKind("find")).toBe("search");
    // Legacy search tools remain classified for old transcripts.
    expect(resolveToolKind("write_file")).toBe("edit");
    expect(resolveToolKind("rename_path")).toBe("move");
    expect(resolveToolKind("delete_path")).toBe("delete");
    expect(resolveToolKind("run_command")).toBe("execute");
    expect(resolveToolKind("thinking")).toBe("think");
    expect(resolveToolKind("save_memory")).toBe("other");
    expect(resolveToolKind("web_search")).toBe("fetch");
  });

  it('returns "execute" for mcp__ prefixed tools', () => {
    expect(resolveToolKind("mcp__my_server__my_tool")).toBe("execute");
    expect(resolveToolKind("mcp__fs__readFile")).toBe("execute");
    expect(resolveToolKind("mcp__context7__query-docs")).toBe("execute");
  });

  it('returns "other" for unknown tools', () => {
    expect(resolveToolKind("totally_unknown_tool")).toBe("other");
    expect(resolveToolKind("foo_bar_baz")).toBe("other");
    expect(resolveToolKind("")).toBe("other");
  });
});

// ===========================================================================
// resolveToolDisplayName()
// ===========================================================================

describe("resolveToolDisplayName()", () => {
  it("returns correct name for known tools", () => {
    expect(resolveToolDisplayName("read_file")).toBe("Read");
    expect(resolveToolDisplayName("write_file")).toBe("Write");
    expect(resolveToolDisplayName("git_status")).toBe("Git Status");
    expect(resolveToolDisplayName("dependency_add")).toBe("Add Dep");
    expect(resolveToolDisplayName("plan")).toBe("Plan");
  });

  it("returns formatted MCP name for mcp__ prefixed tools", () => {
    expect(resolveToolDisplayName("mcp__my_server__my_tool")).toBe(
      "MCP: my_server/my_tool",
    );
    expect(resolveToolDisplayName("mcp__context7__query-docs")).toBe(
      "MCP: context7/query-docs",
    );
  });

  it("handles MCP tools with multiple double-underscore segments", () => {
    expect(resolveToolDisplayName("mcp__srv__a__b")).toBe("MCP: srv/a/b");
  });

  it("returns Title Case for unknown snake_case tools", () => {
    expect(resolveToolDisplayName("some_unknown_tool")).toBe(
      "Some Unknown Tool",
    );
    expect(resolveToolDisplayName("foo_bar")).toBe("Foo Bar");
  });

  it("handles single-word unknown tools", () => {
    expect(resolveToolDisplayName("magic")).toBe("Magic");
  });
});

// ===========================================================================
// buildConfigOptions()
// ===========================================================================

describe("buildConfigOptions()", () => {
  it("returns an array of SessionConfigOption objects", () => {
    const config = makeConfig();
    const options = buildConfigOptions(config);

    expect(Array.isArray(options)).toBe(true);
    expect(options.length).toBe(4);
  });

  it("includes the current model as a standard ACP model config option", () => {
    const options = buildConfigOptions(makeConfig());
    const model = options.find((option) => option.id === "model");

    expect(model).toMatchObject({
      type: "select",
      category: "model",
      name: "Model",
      currentValue: "your-modelcard-id-here",
    });
    expect(model).toHaveProperty(
      "options",
      expect.arrayContaining([
        expect.objectContaining({ value: "your-modelcard-id-here" }),
      ]),
    );
  });

  it("includes thinking_level option", () => {
    const options = buildConfigOptions(makeConfig());
    const thinking = options.find((o) => o.id === "thinking_level");

    expect(thinking).toBeDefined();
    expect(thinking!.type).toBe("select");
    expect(thinking!.name).toBe("Thinking Level");
    expect(thinking!.currentValue).toBe("normal");
  });

  it("includes auto_commit option", () => {
    const options = buildConfigOptions(makeConfig());
    const autoCommit = options.find((o) => o.id === "auto_commit");

    expect(autoCommit).toBeDefined();
    expect(autoCommit!.type).toBe("select");
    expect(autoCommit!.name).toBe("Auto Commit");
    expect(autoCommit!.currentValue).toBe("off");
  });

  it("includes context_compact option", () => {
    const options = buildConfigOptions(makeConfig());
    const compact = options.find((o) => o.id === "context_compact");

    expect(compact).toBeDefined();
    expect(compact!.type).toBe("select");
    expect(compact!.name).toBe("Context Compaction");
    expect(compact!.currentValue).toBe("on");
  });
});

// ===========================================================================
// parseAvailableModels()
// ===========================================================================

describe("parseAvailableModels()", () => {
  it("returns a list including popular models while autohand inference is disabled", () => {
    const config = makeConfig({ features: { autohand_inference: false } });
    const models = parseAvailableModels(config);

    expect(models).not.toContain("fantail");
    expect(models).not.toContain("moa");
    expect(models).not.toContain("auto");
    expect(models).toContain("your-modelcard-id-here");
    expect(models).toContain("your-modelcard-id-here");
    expect(models).toContain("openai/gpt-4o");
    expect(models).toContain("openai/gpt-5");
    expect(models).toContain("google/gemini-3.0-pro");
    expect(models).toContain("deepseek/deepseek-v4");
  });

  it("does not add Autohand AI models to another provider's picker", () => {
    const config = makeConfig({
      features: { autohand_inference: true },
    });
    const models = parseAvailableModels(config);

    expect(models).not.toContain("fantail");
    expect(models).not.toContain("moa");
  });

  it("returns only the Autohand AI catalog for an Autohand AI session", () => {
    const config = makeConfig({
      provider: "autohandai",
      features: { autohand_inference: true },
      autohandai: { model: "fantail" },
    });

    expect(parseAvailableModels(config, ['fantail', 'gpt-6-sol'])).toEqual(['fantail', 'gpt-6-sol']);
    expect(parseAvailableModels(config, [])).toEqual([]);
  });

  it("places the configured model first when it exists", () => {
    const config = makeConfig({
      openrouter: { apiKey: "sk-test", model: "your-modelcard-id-here" },
    });
    const models = parseAvailableModels(config);

    expect(models[0]).toBe("your-modelcard-id-here");
  });

  it("does not duplicate the configured model if it is in the popular list", () => {
    const config = makeConfig({
      openrouter: { apiKey: "sk-test", model: "your-modelcard-id-here" },
    });
    const models = parseAvailableModels(config);
    const occurrences = models.filter((m) => m === "your-modelcard-id-here");

    expect(occurrences).toHaveLength(1);
  });

  it("adds a custom configured model that is not in the popular list", () => {
    const config = makeConfig({
      openrouter: { apiKey: "sk-test", model: "custom/my-model-v1" },
    });
    const models = parseAvailableModels(config);

    expect(models[0]).toBe("custom/my-model-v1");
    expect(models.length).toBeGreaterThanOrEqual(5);
  });

  it("handles config without provider model gracefully", () => {
    const config = makeConfig({
      provider: undefined,
      openrouter: undefined,
    } as any);
    const models = parseAvailableModels(config);

    // Should still contain the popular models
    expect(models.length).toBeGreaterThanOrEqual(5);
  });

  it("returns the native Anthropic catalog for an Anthropic configuration", () => {
    const config = makeConfig({
      provider: "anthropic",
      anthropic: {
        apiKey: "sk-ant-test",
        model: "claude-sonnet-5",
      },
    });

    const models = parseAvailableModels(config);

    expect(models[0]).toBe("claude-sonnet-5");
    expect(models).toEqual(expect.arrayContaining([
      "claude-opus-5",
      "claude-fable-5",
      "claude-haiku-4-5",
    ]));
    expect(models).not.toContain("anthropic/claude-sonnet-5");
  });
});

// ===========================================================================
// resolveDefaultMode()
// ===========================================================================

describe("resolveDefaultMode()", () => {
  it('returns "default" when config is undefined', () => {
    expect(resolveDefaultMode(undefined)).toBe("default");
  });

  it('returns "default" when permissions.mode is not set', () => {
    const config = makeConfig();
    expect(resolveDefaultMode(config)).toBe("default");
  });

  it('returns "yolo" when permissions.mode is "unrestricted"', () => {
    const config = makeConfig({ permissions: { mode: "unrestricted" } });
    expect(resolveDefaultMode(config)).toBe("yolo");
  });

  it('returns "plan" when permissions.mode is "restricted"', () => {
    const config = makeConfig({ permissions: { mode: "restricted" } });
    expect(resolveDefaultMode(config)).toBe("plan");
  });

  it('returns "default" for other permission modes', () => {
    const config = makeConfig({ permissions: { mode: "interactive" } });
    expect(resolveDefaultMode(config)).toBe("default");
  });
});

// ===========================================================================
// resolveDefaultModel()
// ===========================================================================

describe("resolveDefaultModel()", () => {
  it("returns model from config provider settings", () => {
    const config = makeConfig({
      provider: "openrouter",
      openrouter: { apiKey: "sk-test", model: "your-modelcard-id-here" },
    });

    expect(resolveDefaultModel(config)).toBe("your-modelcard-id-here");
  });

  it("returns model for non-openrouter providers", () => {
    const config = makeConfig({
      provider: "ollama",
      ollama: { model: "llama3.2:latest", baseUrl: "http://localhost:11434" },
    } as any);

    expect(resolveDefaultModel(config)).toBe("llama3.2:latest");
  });

  it("falls back for autohandai provider settings while autohand_inference is disabled", () => {
    const config = makeConfig({
      provider: "autohandai",
      features: { autohand_inference: false },
      autohandai: {
        plan: "cloud",
        authMode: "api-key",
        apiKey: "ah-test-key",
        model: "moa",
      },
    } as any);

    expect(resolveDefaultModel(config)).toBe("anthropic/claude-sonnet-5-5");
  });

  it("returns model for autohandai provider settings when autohand_inference is enabled", () => {
    const config = makeConfig({
      features: { autohand_inference: true },
      provider: "autohandai",
      autohandai: {
        plan: "cloud",
        authMode: "api-key",
        apiKey: "ah-test-key",
        model: "moa",
      },
    } as any);

    expect(resolveDefaultModel(config)).toBe("moa");
  });

  it("returns fallback model when provider config has no model", () => {
    const config = makeConfig({ openrouter: undefined } as any);

    expect(resolveDefaultModel(config)).toBe("anthropic/claude-sonnet-5-5");
  });

  it("defaults to openrouter when provider is not specified", () => {
    const config = makeConfig({
      provider: undefined,
      openrouter: { apiKey: "sk-test", model: "openai/gpt-5" },
    });

    expect(resolveDefaultModel(config)).toBe("openai/gpt-5");
  });
});

describe("Autohand ACP reasoning effort", () => {
  it.each([
    ["gpt-6-sol", "low", ["low", "medium", "high", "xhigh"]],
    ["gemini-4-argon", "high", ["low", "medium", "high"]],
    ["deepseek-v4-flash", "low", ["none", "low", "high", "max"]],
  ] as const)("advertises the ladder and effective effort for %s", (model, currentValue, ladder) => {
    const options = buildConfigOptions(makeConfig({
      provider: "autohandai", features: { autohand_inference: true },
      autohandai: { plan: "cloud", model, reasoningEffort: model === "gemini-4-argon" ? "xhigh" : "low" },
    }));
    expect(options.find(option => option.id === "reasoning_effort")).toMatchObject({
      name: "Reasoning Effort", category: "reasoning", currentValue,
      options: ladder.map(value => ({ value })),
    });
    expect(options.find(option => option.id === "model")).toMatchObject({
      options: expect.arrayContaining([
        { value: "gpt-6-sol", name: "GPT-6 Sol", _meta: { autohand: {
          displayName: "GPT-6 Sol", contextWindow: 1050000, defaultReasoningEffort: "high",
          reasoningEfforts: ["low", "medium", "high", "xhigh"],
        } } },
        expect.objectContaining({ value: "fantail", _meta: { autohand: {
          reasoningEfforts: [], displayName: "Fantail", contextWindow: 262144,
        } } }),
      ]),
    });
  });
  it("omits effort for Fantail even with a stored effort", () => {
    expect(buildConfigOptions(makeConfig({ provider: "autohandai", features: { autohand_inference: true },
      autohandai: { plan: "cloud", model: "fantail", reasoningEffort: "xhigh" },
    })).find(option => option.id === "reasoning_effort")).toBeUndefined();
  });
  it("does not advertise cloud effort on local or other-provider sessions", () => {
    expect(buildConfigOptions(makeConfig()).some(option=>option.id==="reasoning_effort")).toBe(false);
    expect(buildConfigOptions(makeConfig({provider:"autohandai",autohandai:{plan:"local",model:"local"}})).some(option=>option.id==="reasoning_effort")).toBe(false);
  });
});

describe("on-device Autohand AI", () => {
  const local = (model: string) =>
    makeConfig({ provider: "autohandai", autohandai: { plan: "local", model } });

  it("lists MLX models and never hosted ones", () => {
    const models = parseAvailableModels(local("fantail"));
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => model.startsWith("mlx-community/"))).toBe(true);
    expect(resolveDefaultModel(local("fantail"))).toBe(models[0]);
  });

  it("keeps a configured local model first", () => {
    expect(parseAvailableModels(local("mlx-community/mine"))[0]).toBe("mlx-community/mine");
    expect(resolveDefaultModel(local("mlx-community/mine"))).toBe("mlx-community/mine");
  });
});
