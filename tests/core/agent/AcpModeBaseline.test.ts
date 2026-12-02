/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * A client that moves a session from YOLO or Auto back to Edit or Plan expects
 * approval prompts to return. The permissions a mode grants must not outlive it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutohandAgent } from '../../../src/core/agent.js';
import { getPlanModeManager } from '../../../src/commands/plan.js';
import type { FileActionManager } from '../../../src/actions/filesystem.js';
import type { PermissionManager } from '../../../src/permissions/PermissionManager.js';
import type { PermissionMode } from '../../../src/permissions/types.js';
import type { AgentRuntime, LLMProvider } from '../../../src/types.js';

interface AgentInternals {
  applyAcpMode(modeId: string): void;
  cycleInteractionMode(): string;
  permissionManager: PermissionManager;
  runtime: AgentRuntime;
}

function createAgent(
  configuredMode: PermissionMode = 'interactive',
  options: AgentRuntime['options'] = {},
): AgentInternals {
  const llm = {
    generate: vi.fn(),
    generateStream: vi.fn(),
    getModel: vi.fn().mockReturnValue('test-model'),
  } as unknown as LLMProvider;
  const files = {
    setTurnProvider: vi.fn(),
    root: '/test/workspace',
    readFile: vi.fn().mockResolvedValue(''),
    writeFile: vi.fn(),
  } as unknown as FileActionManager;
  const runtime = {
    config: {
      provider: 'openrouter',
      openrouter: { model: 'test-model' },
      permissions: { mode: configuredMode },
      ui: { useInkRenderer: false },
    },
    workspaceRoot: '/test/workspace',
    options,
    isRpcMode: true,
    isAcpMode: true,
  } as unknown as AgentRuntime;
  return new AutohandAgent(llm, files, runtime) as unknown as AgentInternals;
}

function permissions(agent: AgentInternals) {
  const { yes, unrestricted, restricted, dryRun } = agent.runtime.options;
  return {
    mode: agent.permissionManager.getMode(),
    yes: yes === true,
    unrestricted: unrestricted === true,
    restricted: restricted === true,
    dryRun: dryRun === true,
  };
}

const PROMPTS = { mode: 'interactive', yes: false, unrestricted: false, restricted: false, dryRun: false };
const ALLOWS_ALL = { mode: 'unrestricted', yes: true, unrestricted: true, restricted: false, dryRun: false };

describe('ACP mode permissions', () => {
  afterEach(() => {
    getPlanModeManager().disable();
  });

  it.each([
    ['default', PROMPTS],
    ['plan', PROMPTS],
    ['automode', ALLOWS_ALL],
    ['yolo', ALLOWS_ALL],
  ])('applies the permissions of %s', (mode, expected) => {
    const agent = createAgent();
    agent.applyAcpMode(mode);
    expect(permissions(agent)).toEqual(expected);
  });

  it.each([
    [['yolo', 'default']],
    [['automode', 'default']],
    [['yolo', 'plan']],
    [['automode', 'plan']],
    [['yolo', 'automode', 'plan', 'default']],
    [['plan', 'yolo', 'default']],
  ])('asks again after %j', (sequence) => {
    const agent = createAgent();
    for (const mode of sequence) agent.applyAcpMode(mode);

    expect(permissions(agent)).toEqual(PROMPTS);
    expect(
      agent.permissionManager.checkPermission({ tool: 'run_command', command: 'touch probe-file' }),
    ).toMatchObject({ allowed: false, reason: 'default' });
  });

  it('asks again when the terminal cycles out of a mode a client selected', () => {
    const agent = createAgent();
    agent.applyAcpMode('yolo');
    expect(agent.cycleInteractionMode()).toBe('default');
    expect(permissions(agent)).toEqual(PROMPTS);
  });

  it('returns to a restricted configuration instead of loosening it', () => {
    const agent = createAgent('restricted');
    agent.applyAcpMode('yolo');
    agent.applyAcpMode('default');
    expect(permissions(agent)).toEqual({ ...PROMPTS, mode: 'restricted', restricted: true });
  });

  it('returns to a dry run instead of loosening it', () => {
    const agent = createAgent('interactive', { dryRun: true });
    agent.applyAcpMode('automode');
    agent.applyAcpMode('default');
    expect(permissions(agent)).toEqual({ ...PROMPTS, mode: 'restricted', dryRun: true });
  });

  it('keeps an unrestricted configuration unrestricted in Edit', () => {
    const agent = createAgent('unrestricted');
    agent.applyAcpMode('yolo');
    agent.applyAcpMode('default');
    expect(permissions(agent)).toEqual(ALLOWS_ALL);
  });

  it('keeps a permission profile a paired client sets explicitly', () => {
    const agent = createAgent();
    agent.applyAcpMode('restricted');
    expect(permissions(agent)).toMatchObject({ mode: 'restricted', restricted: true });
    agent.applyAcpMode('yolo');
    agent.applyAcpMode('default');
    expect(permissions(agent)).toMatchObject({ mode: 'restricted', restricted: true });
  });
});
