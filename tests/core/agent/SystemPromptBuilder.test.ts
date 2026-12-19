/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import {
  isLocalOrCustomProvider,
  SystemPromptBuilder,
} from '../../../src/core/agent/SystemPromptBuilder.js';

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

  it('identifies local and custom providers', () => {
    for (const provider of ['ollama', 'llamacpp', 'lmstudio', 'mlx', 'custom:local-demo', 'CUSTOM:VLLM']) {
      expect(isLocalOrCustomProvider(provider)).toBe(true);
    }
    for (const provider of ['openrouter', 'anthropic', 'openai', undefined, '']) {
      expect(isLocalOrCustomProvider(provider)).toBe(false);
    }
  });

  it.each(['ollama', 'llamacpp', 'lmstudio', 'mlx', 'custom:local-demo'] as const)(
    'uses a compact on-demand skills index for local/custom provider %s even when compactSkillIndex is false',
    async (provider) => {
      const prompt = await createBuilder({
        compactSkillIndex: false,
        runtime: {
          options: {},
          workspaceRoot: process.cwd(),
          config: {
            provider: provider as never,
          },
        },
        listSkills: () => [
          {
            name: 'zebra-skill',
            description: 'Very long verbose description that should not be dumped for local models',
          },
          {
            name: 'alpha-skill',
            description: 'Another verbose description that wastes local context tokens',
            isActive: true,
          },
        ],
      }).build();

      expect(prompt).toContain('## Available Skills');
      expect(prompt).toContain('loaded on demand when invoked or activated');
      expect(prompt).toContain('alpha-skill [ACTIVE], zebra-skill');
      expect(prompt).not.toContain('Very long verbose description that should not be dumped for local models');
      expect(prompt).not.toContain('Another verbose description that wastes local context tokens');
    },
  );

  it('preserves verbose skills descriptions for cloud providers when compactSkillIndex is false', async () => {
    const prompt = await createBuilder({
      compactSkillIndex: false,
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {
          provider: 'openrouter',
        },
      },
      listSkills: () => [
        {
          name: 'alpha-skill',
          description: 'Detailed cloud skill description',
        },
      ],
    }).build();

    expect(prompt).toContain('- **alpha-skill**: Detailed cloud skill description');
  });

  it('omits unused/unconnected MCP server instructions and MCP bridge guidance for local providers when no MCP servers are explicitly enabled', async () => {
    const prompt = await createBuilder({
      supportsNativeToolCalling: false,
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {
          provider: 'ollama',
          features: { codeMode: true },
        },
      },
      getMcpServers: () => [
        {
          name: 'unused-server',
          status: 'disconnected',
          instructions: 'Unused server prompt instructions that should be omitted.',
        },
        {
          name: 'errored-server',
          status: 'error',
          instructions: 'Errored server prompt instructions that should be omitted.',
        },
      ],
    }).build();

    expect(prompt).not.toContain('## MCP Server Instructions');
    expect(prompt).not.toContain('Unused server prompt instructions');
    expect(prompt).not.toContain('Errored server prompt instructions');
    expect(prompt).toContain('Browser and desktop tools use the script bridge');
    expect(prompt).not.toContain('Browser, desktop, and MCP tools use the script bridge');
  });

  it('preserves MCP guidance and connected MCP server instructions for local providers when MCP servers are explicitly configured or connected', async () => {
    const prompt = await createBuilder({
      supportsNativeToolCalling: false,
      runtime: {
        options: {},
        workspaceRoot: process.cwd(),
        config: {
          provider: 'llamacpp',
          features: { codeMode: true },
          mcp: {
            enabled: true,
            servers: [
              { name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
            ],
          },
        },
      },
      getMcpServers: () => [
        {
          name: 'github',
          status: 'connected',
          instructions: 'Use github MCP tools to query pull requests.',
        },
      ],
    }).build();

    expect(prompt).toContain('## MCP Server Instructions');
    expect(prompt).toContain('### github');
    expect(prompt).toContain('Use github MCP tools to query pull requests.');
    expect(prompt).toContain('Browser, desktop, and MCP tools use the script bridge');
  });

  it('includes a sorted Custom Tools section in the system prompt when custom meta-tools exist', async () => {
    const prompt = await createBuilder({
      runtime: {
        workspaceRoot: '/repo',
        options: {},
        config: {
          provider: 'autohandai',
          features: { codeMode: true },
        },
      },
      listCustomTools: () => [
        { name: 'z_lookup', description: 'Lookup records by key' },
        { name: 'search_people', description: 'Search for people by name or handle in the team directory' },
      ],
    }).build();

    expect(prompt).toContain('## Custom Tools');
    expect(prompt).toContain('await tools.<name>(...)');
    expect(prompt).toContain('- **search_people**: Search for people by name or handle in the team directory');
    expect(prompt).toContain('- **z_lookup**: Lookup records by key');
    expect(prompt.indexOf('search_people')).toBeLessThan(prompt.indexOf('z_lookup'));
  });

  it('omits Custom Tools section when no custom tools are registered', async () => {
    const prompt = await createBuilder({
      listCustomTools: () => [],
    }).build();

    expect(prompt).not.toContain('## Custom Tools');
  });
});
