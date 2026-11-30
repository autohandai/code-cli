import { describe, expect, it, vi } from "vitest";
import { applyAgentAcpConfigOption, applyAgentAcpModel } from "../../../src/core/agent/AgentCommandRuntime.js";

describe("Autohand ACP effort", () => {
  const config = {
    provider: "autohandai",
    autohandai: { plan: "cloud", model: "deepseek-v4-flash", reasoningEffort: "high" },
  };

  it("accepts only current-model efforts and isolates changes from the shared config", () => {
    const setReasoningEffort = vi.fn();
    const host = { runtime: { config, options: {} }, llm: { setReasoningEffort } };
    applyAgentAcpConfigOption(host, "reasoning_effort", "max");
    expect(setReasoningEffort).toHaveBeenCalledWith("max");
    expect(host.runtime.config.autohandai.reasoningEffort).toBe("max");
    expect(config.autohandai.reasoningEffort).toBe("high");
    applyAgentAcpConfigOption(host, "reasoning_effort", "medium");
    expect(setReasoningEffort).toHaveBeenCalledTimes(1);
  });

  it("clamps and clears both runtime config and the live provider on model switches", () => {
    const host = {
      runtime: { config, options: {} },
      llm: { setReasoningEffort: vi.fn(), setModel: vi.fn() },
      contextOrchestrator: { setModel: vi.fn() },
      syncProviderModelStatusLine: vi.fn(), emitStatus: vi.fn(),
    };
    applyAgentAcpConfigOption(host, "reasoning_effort", "max");
    applyAgentAcpModel(host, "gemini-4-argon");
    expect(host.runtime.config.autohandai.reasoningEffort).toBe("high");
    expect(host.llm.setReasoningEffort).toHaveBeenLastCalledWith("high");
    applyAgentAcpModel(host, "fantail");
    expect(host.runtime.config.autohandai.reasoningEffort).toBeUndefined();
    expect(host.llm.setReasoningEffort).toHaveBeenLastCalledWith(undefined);
    applyAgentAcpConfigOption(host, "reasoning_effort", "high");
    expect(host.runtime.config.autohandai.reasoningEffort).toBeUndefined();
    expect(config.autohandai.model).toBe("deepseek-v4-flash");
  });
});
