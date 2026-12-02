/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { buildAgentTurnContext, type AgentContextRuntimeHost } from '../../../src/core/agent/AgentContextRuntime.js';
import { ConversationManager } from '../../../src/core/conversationManager.js';
import { getPlanModeManager } from '../../../src/commands/plan.js';

const ARCHITECT_MARKER = 'ARCHITECT-LENS-BODY-MARKER';

const DEBUG_MARKER = 'DEBUG_PLAYBOOK_MARKER';

describe('buildAgentTurnContext debugging auto-injection', () => {
  let workspaceRoot: string;
  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-debug-intent-'));
    getPlanModeManager().disable();
  });
  afterEach(async () => {
    getPlanModeManager().disable();
    await fs.remove(workspaceRoot);
  });
  function host(): AgentContextRuntimeHost {
    return {
      runtime: { options: {}, workspaceRoot, config: {} },
      ignoreFilter: { isIgnored: () => false },
      mentionResolver: { clear: vi.fn(), flush: vi.fn(() => null) },
      recordExploration: vi.fn(),
      skillsRegistry: {
        getActiveSkills: () => [],
        activateMentionedSkills: () => [],
        getSkill: (name: string) => name === 'systematic-debugging'
          ? { name, description: 'Find the root cause first.', body: DEBUG_MARKER }
          : name === 'brainstorm' ? { name, description: 'Design.', body: ARCHITECT_MARKER } : undefined,
      },
    } as unknown as AgentContextRuntimeHost;
  }

  it('injects the debugging playbook for a failure-shaped instruction', async () => {
    const message = await buildAgentTurnContext(host(), 'the tuistory tests are failing in CI, can you fix it');
    expect(message).toContain('Debugging mode');
    expect(message).toContain(DEBUG_MARKER);
  });

  it('stays silent for ordinary work and for feature requests that mention bugs', async () => {
    expect(await buildAgentTurnContext(host(), 'add a bug report form to the settings page')).not.toContain(DEBUG_MARKER);
    expect(await buildAgentTurnContext(host(), 'rename the session command')).not.toContain(DEBUG_MARKER);
  });

  it('prefers the brainstorm playbook when a request is design-shaped', async () => {
    const message = await buildAgentTurnContext(host(), "let's design how the retry logic should work when requests fail");
    expect(message).toContain(ARCHITECT_MARKER);
    expect(message).not.toContain(DEBUG_MARKER);
  });
});

describe('buildAgentTurnContext brainstorm auto-injection', () => {
  let workspaceRoot: string;

  function hostFor(overrides: {
    activateMentionedSkills?: () => Array<{ name: string; description: string; body: string }>;
    getSkill?: (name: string) => { name: string; description: string; body: string } | undefined;
  } = {}): AgentContextRuntimeHost {
    return {
      runtime: { options: {}, workspaceRoot, config: {} },
      ignoreFilter: { isIgnored: () => false },
      mentionResolver: { clear: vi.fn(), flush: vi.fn(() => null) },
      recordExploration: vi.fn(),
      skillsRegistry: {
        getActiveSkills: () => [],
        activateMentionedSkills: overrides.activateMentionedSkills ?? (() => []),
        getSkill:
          overrides.getSkill ??
          ((name: string) =>
            name === 'brainstorm'
              ? { name: 'brainstorm', description: 'Design with three lenses.', body: ARCHITECT_MARKER }
              : name === 'systematic-debugging'
                ? { name: 'systematic-debugging', description: 'Find the root cause first.', body: DEBUG_MARKER }
                : undefined),
      },
    } as unknown as AgentContextRuntimeHost;
  }

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-brainstorm-'));
    getPlanModeManager().disable();
  });

  afterEach(async () => {
    getPlanModeManager().disable();
    await fs.remove(workspaceRoot);
  });

  it('refreshes the running conversation’s tool guidance on entry to and exit from planning', async () => {
    const host = hostFor();
    const conversation = new ConversationManager();
    const plan = getPlanModeManager();
    host.conversation = conversation;
    host.buildSystemPrompt = vi.fn(async () => plan.isEnabled() ? 'Planning guidance' : 'Editing guidance');
    conversation.reset('Editing guidance');

    await buildAgentTurnContext(host, 'implement the change');
    plan.enable();
    await buildAgentTurnContext(host, 'plan the change');
    expect(conversation.history()[0].content).toBe('Planning guidance');

    plan.disable();
    await buildAgentTurnContext(host, 'implement the plan');
    expect(conversation.history()[0].content).toBe('Editing guidance');
    expect(host.buildSystemPrompt).toHaveBeenCalledTimes(2);
  });

  it('injects the brainstorm playbook in plan mode even for an execution-shaped instruction', async () => {
    getPlanModeManager().enable();

    const message = await buildAgentTurnContext(hostFor(), 'fix the bug in auth.ts');

    expect(message).toContain('Brainstorming mode');
    expect(message).toContain('Plan mode is active');
    expect(message).toContain(ARCHITECT_MARKER);
  });

  it('stops injecting once plan mode leaves the planning phase for execution', async () => {
    const manager = getPlanModeManager();
    manager.enable();
    manager.setPlan({ id: 'p1', steps: [], rawText: 'do the work', createdAt: Date.now() });
    manager.startExecution();
    expect(manager.getPhase()).toBe('executing');

    const message = await buildAgentTurnContext(hostFor(), 'fix the bug in auth.ts');

    expect(message).not.toContain('Brainstorming mode');
    expect(message).not.toContain(ARCHITECT_MARKER);
  });

  it('injects the brainstorm playbook in normal mode when the instruction is design-shaped', async () => {
    const message = await buildAgentTurnContext(hostFor(), "let's design the auth flow");

    expect(message).toContain('Brainstorming mode');
    expect(message).toContain(ARCHITECT_MARKER);
  });

  it('does not inject in normal mode for an ordinary instruction', async () => {
    const message = await buildAgentTurnContext(hostFor(), 'run the tests');

    expect(message).not.toContain('Brainstorming mode');
    expect(message).not.toContain(ARCHITECT_MARKER);
  });

  it('does not double-inject when the user explicitly mentions $brainstorm', async () => {
    const message = await buildAgentTurnContext(
      hostFor({
        activateMentionedSkills: () => [
          { name: 'brainstorm', description: 'Design with three lenses.', body: ARCHITECT_MARKER },
        ],
      }),
      "let's design the auth flow",
    );

    expect(message).toContain('Explicitly requested skill: brainstorm');
    expect(message).not.toContain('Brainstorming mode');
    expect(message.split(ARCHITECT_MARKER).length - 1).toBe(1);
  });
});
