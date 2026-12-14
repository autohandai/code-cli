/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { SystemPromptBuilder } from '../../../src/core/agent/SystemPromptBuilder.js';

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
});
