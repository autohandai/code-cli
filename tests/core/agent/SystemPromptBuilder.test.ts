/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { SystemPromptBuilder } from '../../../src/core/agent/SystemPromptBuilder.js';
import path from 'node:path';
import { CODE_MODE_TOOL_DEFINITION, DEFAULT_TOOL_DEFINITIONS, GOAL_TOOL_DEFINITIONS, ToolManager } from '../../../src/core/toolManager.js';
import { selectCodeModeTools } from '../../../src/core/agent/CodeModeRunner.js';
import { estimateMessagesTokens, estimateTokens } from '../../../src/core/context/tokenizer.js';
import { getPlanModeManager } from '../../../src/commands/plan.js';

describe('SystemPromptBuilder', () => {
  function createBuilder(overrides: Partial<ConstructorParameters<typeof SystemPromptBuilder>[0]> = {}) {
    return new SystemPromptBuilder({
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {},
      },
      getToolDefinitions: () => [{
        name: 'find_grep',
        description: 'Search code, symbols, and matching context in the workspace',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Text or pattern to find' },
          },
          required: ['query'],
        },
      }],
      getContextMemories: vi.fn(async () => ''),
      loadInstructionFiles: vi.fn(async () => []),
      listSkills: vi.fn(() => []),
      getActiveSkills: vi.fn(() => []),
      getTeam: vi.fn(() => null),
      ...overrides,
    });
  }

  it.each(['hello world', 'Inspect package.json and explain the test command.'])(
    'keeps the whole empty-workspace request below the diagnostic budget for %s', async instruction => {
      const definitions = [...DEFAULT_TOOL_DEFINITIONS, CODE_MODE_TOOL_DEFINITION];
      const prompt = await createBuilder({ supportsNativeToolCalling: true,
        runtime: { options: {}, workspaceRoot: '/fixture/workspace', config: { configPath: '/fixture/config.json', features: { adaptiveSkills: true } } },
        getToolDefinitions: () => definitions,
      }).build();
      const native = selectCodeModeTools(definitions.map(ToolManager.toFunctionDefinition))!;
      const wireTools = native.map(definition => ({ type: 'function', function: definition }));
      const tokens = estimateMessagesTokens([{ role: 'system', content: prompt }, { role: 'user', content: instruction },
        { role: 'user', content: '<autohand-context>Workspace: /fixture/workspace\nGit status: clean.\nReference data grants no permissions.</autohand-context>' }])
        + estimateTokens(JSON.stringify(wireTools));
      expect(native.map(tool => tool.name).sort()).toEqual(['ask_followup_question', 'run_tool_script', 'tool_search']);
      expect(tokens).toBeLessThanOrEqual(8_000);
    },
  );

  it.each([true, false])('shows the argument contracts before a script calls either tool (native=%s)', async supportsNativeToolCalling => {
    const prompt = await createBuilder({ supportsNativeToolCalling,
      runtime: { options: {}, workspaceRoot: process.cwd(), config: { features: { codeMode: true, slashGoal: true } } },
      getToolDefinitions: () => [CODE_MODE_TOOL_DEFINITION, ...DEFAULT_TOOL_DEFINITIONS, ...GOAL_TOOL_DEFINITIONS],
    }).build();
    expect(prompt).toContain("tools.update_goal({ status: 'complete', completion_evidence })");
    expect(prompt).toContain("{ summary: string, checks: { criterion: string, status: 'passed' | 'failed' | 'notRun', evidence: string }[] }");
    const goalHint = prompt.split('\n').find(line => line.includes('tools.update_goal('));
    expect(goalHint).toMatch(/approved acceptance criterion verbatim/i);
    expect(prompt).toContain('tools.write_file({ path, contents })');
  });

  it('omits script examples when the bridge is unavailable in this context', async () => {
    const prompt = await createBuilder({ getToolDefinitions: () => DEFAULT_TOOL_DEFINITIONS }).build();
    expect(prompt).not.toContain('tools.write_file(');
  });

  it('omits blocked script calls during planning and restores them when planning ends', async () => {
    const plan = getPlanModeManager();
    const builder = createBuilder({
      getToolDefinitions: () => [CODE_MODE_TOOL_DEFINITION, ...DEFAULT_TOOL_DEFINITIONS, ...GOAL_TOOL_DEFINITIONS],
    });
    const original = plan.getState();
    try {
      plan.enable();
      const planning = await builder.build();
      expect(planning).toContain('tool_search');
      expect(planning).not.toContain('tools.write_file(');
      expect(planning).not.toContain('{"tool": "write_file"');
      expect(planning).not.toContain('tools.update_goal(');

      plan.disable();
      const editing = await builder.build();
      expect(editing).toContain('tools.write_file(');
      expect(editing).toContain('tools.update_goal(');
    } finally {
      plan.restore(original);
    }
  });

  it('preserves the complete persistent-goal stop, ownership, and evidence contract', async () => {
    // The frozen slice ends at Response Format; the default-on peer section would otherwise sit inside it.
    const prompt = await createBuilder({ supportsNativeToolCalling: true,
      runtime: { options: {}, workspaceRoot: process.cwd(), config: { sessions: { communication: { enabled: false } } } },
    }).build();
    const start = prompt.indexOf('### Persistent Goals\n');
    const end = prompt.indexOf('### Response Format\n', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const frozen: unknown = JSON.parse(await readFile(path.join(import.meta.dirname, 'fixtures/persistent-goals.contract.json'), 'utf8'));
    expect(prompt.slice(start, end)).toEqual(frozen);
  });

  it('keeps mandatory workspace and user instructions byte-exact while compacting fixed policy', async () => {
    const instructions = `## Project rules\n${'Keep this mandatory rule.\n'.repeat(200)}END_PROJECT_RULES`;
    const memories = 'Private user preference: preserve the approved language and project scope.';
    const prompt = await createBuilder({ supportsNativeToolCalling: true,
      loadInstructionFiles: async () => [instructions], getContextMemories: async () => memories,
    }).build();
    expect(prompt.split(instructions)).toHaveLength(2);
    expect(prompt).toContain(memories);
    expect(prompt).toContain('Destructive operations (delete_path, run_command with rm/sudo/dd) require explicit user approval.');
    expect(prompt).toContain('request_directory_access');
    expect(prompt).toContain('Do not use `run_command` as a workaround for directory access');
    expect(prompt).toContain('Never speculate about code you have not opened.');
  });

  it('preserves the full plan and peer permission contracts in both dispatch modes', async () => {
    const manager = getPlanModeManager();
    const wasEnabled = manager.isEnabled();
    manager.enable();
    try {
      const prompts = await Promise.all([false, true].map(codeMode => createBuilder({
        supportsNativeToolCalling: true,
        runtime: { options: {}, workspaceRoot: process.cwd(), config: {
          features: { codeMode }, sessions: { communication: { enabled: true } },
        } },
      }).build()));
      const section = (prompt: string, start: string, end: string) => prompt.slice(prompt.indexOf(start), prompt.indexOf(end, prompt.indexOf(start)));
      const plans = prompts.map(prompt => section(prompt, '## Plan Mode\n', '\n## '));
      expect(plans[1]).toBe(plans[0]);
      expect(plans[1]).toContain('you MUST NOT make any edits');
      expect(plans[1]).toContain('Wait for the user');
      const peers = prompts.map(prompt => section(prompt, '### Local Peer Communication\n', '### Response Format\n'));
      expect(peers[1]).toBe(peers[0]);
      expect(peers[1]).toContain('Resource control requires its own delegated authority.');
      expect(peers[1]).toContain('even with --yes or YOLO');
    } finally {
      if (!wasEnabled) manager.disable();
    }
  });

  describe('local peer communication guidance', () => {
    const peerHeading = '### Local Peer Communication\n';
    const build = (config: Record<string, unknown>) => createBuilder({ supportsNativeToolCalling: true,
      runtime: { options: {}, workspaceRoot: process.cwd(), config } }).build();

    it('teaches the model to discover and message other sessions when the config leaves communication unset', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
      try {
        const prompt = await build({});
        expect(prompt).toContain(peerHeading);
        expect(prompt).toContain('list_peers');
        expect(prompt).toContain('send_peer_message');
      } finally { platform.mockRestore(); }
    });

    it('tells the model to act on arriving peer requests under the default auto policy', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
      try {
        const prompt = await build({});
        const section = prompt.slice(prompt.indexOf(peerHeading));
        expect(section).toContain('carry out the request');
        expect(section).toContain('replyTo');
      } finally { platform.mockRestore(); }
    });

    it('omits peer guidance when the session opts out', async () => {
      expect(await build({ sessions: { communication: { enabled: false } } })).not.toContain(peerHeading);
    });

    it('omits peer guidance on Windows where the transport is unavailable', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      try {
        expect(await build({})).not.toContain(peerHeading);
      } finally { platform.mockRestore(); }
    });

    it('tells a notify-only session that arrivals wait for the user', async () => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
      try {
        const prompt = await build({ sessions: { communication: { idleBehavior: 'notify' } } });
        const section = prompt.slice(prompt.indexOf(peerHeading));
        expect(section).not.toContain('carry out the request');
        expect(section).toContain('wait for the user');
      } finally { platform.mockRestore(); }
    });
  });

  it('tells the model which shell executable and dialect command tools use', async () => {
    const prompt = await createBuilder({ runtime: { options: {}, workspaceRoot: process.cwd(), config: {
      shell: { executable: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
    } } }).build();
    expect(prompt).toContain('Command shell: "C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe"');
    expect(prompt).toContain('Command dialect: powershell');
  });

  it('keeps the legacy tool catalog when code mode is explicitly disabled', async () => {
    const builder = createBuilder({ runtime: { options: {}, workspaceRoot: process.cwd(), config: { features: { codeMode: false } } } });

    const prompt = await builder.build();

    expect(prompt).toContain('Use `fff_find` for file path discovery.');
    expect(prompt).toContain('Use `find_grep` for content/code discovery.');
    expect(prompt).toContain('Use `read_file` after search identifies the exact file or region you need.');
    expect(prompt).not.toContain('Legacy find:');
    expect(prompt).toContain('### Tool Capability Catalog');
    expect(prompt).toContain('find_grep');
    expect(prompt).not.toContain('find_grep(query: string)');
    expect(prompt).not.toContain('Text or pattern to find');
    expect(prompt).toContain('Exact tool schemas are selected per request');
    expect(prompt).toContain('Reflect Before Acting');
    expect(prompt).toContain('Write code using `apply_patch`');
    expect(prompt).not.toContain('multi_file_edit');
  });

  it('uses a stable programmatic contract without enumerating the registry by default', async () => {
    const getToolDefinitions = vi.fn(() => [{ name: 'read_file', description: 'Read a file' }]);
    const builder = createBuilder({ getToolDefinitions });
    const first = await builder.build();
    getToolDefinitions.mockReturnValue([{ name: 'new_runtime_tool', description: 'A newly installed tool' }]);
    const second = await builder.build();
    expect(second).toBe(first);
    expect(first).toContain('Use `run_tool_script` as the default tool dispatch path');
    expect(first).toContain('Discovery does not add native tools');
    expect(first).not.toContain('Exact tool schemas are selected per request');
    expect(first).not.toContain('new_runtime_tool');
  });

  it('refreshes dynamic extensions before reading tools and discovered agents', async () => {
    const events: string[] = [];
    const builder = createBuilder({
      refreshRuntimeExtensions: vi.fn(async () => {
        events.push('extensions');
      }),
      getToolDefinitions: () => {
        events.push('tools');
        return [];
      },
    });

    await builder.build();

    expect(events.slice(0, 2)).toEqual(['extensions', 'tools']);
  });

  it.each([true, false])('makes lifecycle specialists and approved discovery usable with native tools=%s', async (supportsNativeToolCalling) => {
    const names = new Set(['delegate_task', 'delegate_parallel', 'find_sub_agents', 'install_sub_agent']);
    const prompt = await createBuilder({
      supportsNativeToolCalling,
      getToolDefinitions: () => DEFAULT_TOOL_DEFINITIONS.filter((definition) => names.has(definition.name)),
    }).build();

    expect(prompt).toContain('software-architect');
    expect(prompt).toContain('requirements-translator');
    expect(prompt).toContain('delegate_task');
    expect(prompt).toContain('exact installed agent name');
    expect(prompt).toContain('bounded objective and owned scope');
    expect(prompt).toContain('find_sub_agents');
    expect(prompt).toContain('explicit approval');
    expect(prompt).toContain('use the installed agent immediately');
    expect(prompt).not.toContain('These agents can be spawned as teammates using create_team + add_teammate');
  });

  it('keeps the JSON toolCalls protocol for providers without native tool calling', async () => {
    const prompt = await createBuilder({
      supportsNativeToolCalling: false,
    }).build();

    expect(prompt).toContain('Always reply with structured JSON:');
    expect(prompt).toContain('"toolCalls": [{"tool": "tool_name", "args": {...}}]');
    expect(prompt).toContain('PUT THE TOOL CALL IN toolCalls');
    expect(prompt).toContain('include ALL of them in a single toolCalls array');
    expect(prompt).toContain('Write plain JavaScript with top-level await and return.');
    expect(prompt).toContain('Each result is { ok: true, output: string } or { ok: false, error, kind }');
  });

  it('uses a native-tool prompt contract for providers with native tool calling', async () => {
    const prompt = await createBuilder({
      supportsNativeToolCalling: true,
    }).build();

    expect(prompt).toContain('### Response Format');
    expect(prompt).toContain('Use the provider-native tool calling interface whenever you need to inspect files, run commands, or make changes.');
    expect(prompt).toContain('Do not encode tool calls in JSON, XML, markdown, or prose.');
    expect(prompt).toContain('Parallel independent native tool calls are encouraged');
    expect(prompt).not.toContain('Always reply with structured JSON:');
    expect(prompt).not.toContain('"toolCalls": [{"tool": "tool_name", "args": {...}}]');
    expect(prompt).not.toContain('PUT THE TOOL CALL IN toolCalls');
  });

  it('only includes persistent goal guidance when slash_goal is enabled', async () => {
    const disabledPrompt = await createBuilder({ runtime: { options: {}, workspaceRoot: process.cwd(), config: { features: { slashGoal: false } } } }).build();
    const enabledPrompt = await createBuilder({
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {
          configPath: '/tmp/autohand-config.json',
          features: { slashGoal: true },
        },
      },
    }).build();

    expect(disabledPrompt).not.toContain('### Persistent Goals');
    expect(await createBuilder().build()).toContain('### Persistent Goals');
    expect(enabledPrompt).toContain('### Persistent Goals');
    expect(enabledPrompt).toContain('create_goal');
    expect(enabledPrompt).toContain('Persistent goal execution is session-scoped');
    expect(enabledPrompt).toContain('Spending floors are not proof');
    expect(enabledPrompt).toContain('not independent verification');
    expect(enabledPrompt).toContain('a slow command alone is not a blocker');
    expect(enabledPrompt).toContain('stop_reason and resume_when');
    expect(enabledPrompt).toContain('/goal recover <session-id>');
    expect(enabledPrompt).toContain('Never recover a live owner');
    expect(enabledPrompt).toContain('/goal resume');
  });

  it('includes completion report guidance by default', async () => {
    const prompt = await createBuilder().build();

    expect(prompt).toContain('## Final Answer');
    expect(prompt).toContain('For implementation work');
    expect(prompt).toContain('successful save_memory tool result');
    expect(prompt).toContain('Skip recaps');
    expect(prompt).not.toMatch(/End every final answer|say no memory write|say reflection is pending/i);
    expect(prompt).not.toContain('SITREP:');
    expect(prompt).not.toContain('After ANY tool failure');
    expect(prompt).not.toContain('Next: Run `npm test`');
  });

  it('omits completion report guidance when disabled in config', async () => {
    const prompt = await createBuilder({
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {
          configPath: '/tmp/autohand-config.json',
          ui: { completionReportEnabled: false },
        },
      },
    }).build();

    expect(prompt).not.toContain('## Final Answer');
    expect(prompt).not.toContain('SITREP:');
  });

  it('uses sysPrompt as a full replacement for project and agent-home instructions', async () => {
    const prompt = await createBuilder({
      runtime: {
        options: { sysPrompt: 'Custom profile replacement only' },
        workspaceRoot: process.cwd(),
        config: {},
      },
      loadInstructionFiles: vi.fn(async () => [
        '## Project Instructions (AGENTS.md)\nProject rules',
        '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile map',
      ]),
    }).build();

    expect(prompt).toBe('Custom profile replacement only');
    expect(prompt).not.toContain('Project rules');
    expect(prompt).not.toContain('Profile map');
  });

  it('appends appendSysPrompt after loaded project and agent profile instructions', async () => {
    const prompt = await createBuilder({
      runtime: {
        options: { appendSysPrompt: 'Additional launch metadata' },
        workspaceRoot: process.cwd(),
        config: {},
      },
      loadInstructionFiles: vi.fn(async () => [
        '## Project Instructions (AGENTS.md)\nProject rules',
        '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile map',
      ]),
    }).build();

    expect(prompt).toContain('Project rules');
    expect(prompt).toContain('Profile map');
    expect(prompt.endsWith('Additional launch metadata')).toBe(true);
  });

  it('appends session instructions after appendSysPrompt and after a replacement sysPrompt', async () => {
    const appended = await createBuilder({
      runtime: {
        options: { appendSysPrompt: 'Additional launch metadata', sessionInstructions: '## Zit workspace\nClaim first' },
        workspaceRoot: process.cwd(),
        config: {},
      },
    }).build();
    const replaced = await createBuilder({
      runtime: {
        options: { sysPrompt: 'Custom profile replacement only', sessionInstructions: '## Zit workspace\nClaim first' },
        workspaceRoot: process.cwd(),
        config: {},
      },
    }).build();

    expect(appended.endsWith('Additional launch metadata\n\n## Zit workspace\nClaim first')).toBe(true);
    expect(replaced).toBe('Custom profile replacement only\n\n## Zit workspace\nClaim first');
  });

  it('bare mode omits implicit memories, discovered instructions, and discovered agents from the system prompt', async () => {
    const prompt = await createBuilder({
      runtime: {
        options: { bare: true },
        workspaceRoot: process.cwd(),
        config: {},
      },
      getContextMemories: vi.fn(async () => 'Remember prior project conventions.'),
      loadInstructionFiles: vi.fn(async () => [
        '## Project Instructions (AGENTS.md)\nProject rules',
      ]),
    }).build();

    expect(prompt).not.toContain('Remember prior project conventions.');
    expect(prompt).not.toContain('Project rules');
    expect(prompt).not.toContain('## Available Agents');
  });

  it('describes canonical memory inspection, deletion, and derived-summary recovery', async () => {
    const prompt = await createBuilder().build();

    expect(prompt).toContain('inspect_memory');
    expect(prompt).toContain('delete_memory');
    expect(prompt).toContain('derived summaries');
    expect(prompt).toContain('canonical memory event history');
  });

  it('preserves an explicit request for the full skill catalog', async () => {
    const prompt = await createBuilder({
      compactSkillIndex: false,
      listSkills: vi.fn(() => [{ name: 'alpha-docs', description: 'Documentation helper' }]),
    }).build();

    expect(prompt).toContain('- **alpha-docs**: Documentation helper');
  });

  it('defaults to names-only discovery in CLI sessions while preserving active skill instructions', async () => {
    const description = 'CATALOG_DESCRIPTION '.repeat(1000);
    const prompt = await createBuilder({
      listSkills: () => [
        { name: 'zeta-review', description },
        { name: 'alpha-docs', description, isActive: true },
      ],
      getActiveSkills: () => [{ name: 'alpha-docs', description, body: 'MANDATORY_ACTIVE_SKILL_RULE' }],
    }).build();
    expect(prompt).toContain('alpha-docs [ACTIVE], zeta-review');
    expect(prompt).toContain('command `info`');
    expect(prompt).toContain('MANDATORY_ACTIVE_SKILL_RULE');
    expect(prompt).not.toContain('CATALOG_DESCRIPTION');
  });

  it('keeps adaptive discovery independent of catalog size and active skill text', async () => {
    const listSkills = vi.fn(() => Array.from({ length: 10_000 }, (_, index) => ({ name: `private-skill-${index}`, description: 'Private catalog instructions'.repeat(20) })));
    const getActiveSkills = vi.fn(() => [{ name: 'private-active', description: 'Selected', body: 'Full active instructions live in task context.' }]);
    const prompt = await createBuilder({
      runtime: { options: {}, workspaceRoot: process.cwd(), config: { features: { adaptiveSkills: true } } },
      listSkills, getActiveSkills,
    }).build();
    expect(listSkills).not.toHaveBeenCalled();
    expect(getActiveSkills).not.toHaveBeenCalled();
    expect(prompt).toContain('command `search`');
    expect(prompt).toContain('find_agent_skills');
    expect(prompt).not.toContain('private-skill-');
    expect(prompt).not.toContain('Full active instructions');
    const discovery = prompt.split('## Skill Discovery\n')[1]?.split('\n\n')[0];
    expect(discovery).toBeTruthy();
    expect(Buffer.byteLength(discovery!)).toBeLessThanOrEqual(512);
  });

  it('lists available skills by name only for ACP clients and points to the skill tool for details', async () => {
    const prompt = await createBuilder({
      compactSkillIndex: true,
      listSkills: vi.fn(() => [
        { name: 'zeta-review', description: 'A very long description that should not be inlined '.repeat(20) },
        { name: 'alpha-docs', description: 'Documentation helper', isActive: true },
      ]),
    }).build();

    expect(prompt).toContain('## Available Skills');
    expect(prompt).toContain('alpha-docs [ACTIVE], zeta-review');
    expect(prompt).toContain('command `info`');
    expect(prompt).not.toContain('A very long description that should not be inlined');
    expect(prompt).not.toContain('Documentation helper');
  });

  it('adds an Autohand override before Codex skill installer instructions', async () => {
    const codexInstallerBody = [
      'Install skills with the helper scripts.',
      'Installs into `$CODEX_HOME/skills/<skill-name>` (defaults to `~/.codex/skills`).',
      'After installing a skill, tell the user: "Restart Codex to pick up new skills."',
    ].join('\n');

    const prompt = await createBuilder({
      listSkills: vi.fn(() => [
        {
          name: 'skill-installer',
          description: 'Install Codex skills',
          source: 'codex-user',
        },
      ]),
      getActiveSkills: vi.fn(() => [
        {
          name: 'skill-installer',
          description: 'Install Codex skills',
          source: 'codex-user',
          body: codexInstallerBody,
        },
      ]),
    }).build();

    const overrideIndex = prompt.indexOf('### Autohand Skill Compatibility Override');
    const originalBodyIndex = prompt.indexOf('Installs into `$CODEX_HOME/skills/<skill-name>`');

    expect(overrideIndex).toBeGreaterThan(-1);
    expect(originalBodyIndex).toBeGreaterThan(-1);
    expect(overrideIndex).toBeLessThan(originalBodyIndex);
    expect(prompt).toContain('set `CODEX_HOME` to `$AUTOHAND_HOME`');
    expect(prompt).toContain('install user skills into `$AUTOHAND_HOME/skills`');
    expect(prompt).toContain('not `~/.codex/skills`');
    expect(prompt).toContain('Restart Autohand');
  });
});
