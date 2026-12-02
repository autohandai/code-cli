/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  analyzeTask,
  CAPABILITY_DEFINITIONS,
} from '../../../src/core/agents/TaskAnalyzer.js';
import { buildGoalContinuationInstruction } from '../../../src/goals/GoalManager.js';
import { detectSpecialistRequest, createSpecialistRequest } from '../../../src/core/agents/SpecialistOrchestrator.js';
import type { ProjectProfile } from '../../../src/core/teams/types.js';

function profile(overrides: Partial<ProjectProfile> = {}): ProjectProfile {
  return {
    repoRoot: '/repo',
    languages: ['typescript'],
    frameworks: ['ink'],
    structure: { hasDocs: true, hasTests: true, hasCI: true },
    signals: [],
    generatedAgents: [],
    analyzedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('CAPABILITY_DEFINITIONS', () => {
  it('covers the built-in specialist roles with triggers and repo affinity', () => {
    const ids = CAPABILITY_DEFINITIONS.map((c) => c.id);
    expect(ids).toContain('testing');
    expect(ids).toContain('security');
    expect(ids).toContain('docs-writer');
    expect(ids).toContain('code-cleaner');
    expect(ids).toContain('planner');
    expect(ids).toContain('debugger');
    expect(ids).toContain('review');
    expect(ids).toContain('research');
    expect(ids).toContain('release-readiness');
    expect(ids).toContain('todo-resolver');
  });

  it('defines triggers and repoAffinity for every capability', () => {
    for (const capability of CAPABILITY_DEFINITIONS) {
      expect(capability.triggers.length).toBeGreaterThan(0);
      expect(capability.repoAffinity).toBeDefined();
    }
  });

  it('routes review work to the Autohand Review specialist first', () => {
    const review = CAPABILITY_DEFINITIONS.find((capability) => capability.id === 'review');

    expect(review?.preferredAgents[0]).toBe('autohand-review');
  });
});

describe('analyzeTask', () => {
  const goal = 'Use /agents: start three sub-agents in parallel, one for each failing test file (cart, slug, dates). Wait for all of them, then run npm test and confirm 3 of 3 pass. Only edit files in src.';
  it.each([
    goal,
    buildGoalContinuationInstruction(goal),
    'Use three agents to fix the cart, then run npm test.',
    'Spin up two subagents to review and fix the security module.',
    'Start 3 agents to implement the fixes and run the tests.',
    'Have the agents start testing the login flow.',
    'Use /agents to start two security agents to review auth.',
    'Launch a pair of sub-agents to review the changes and run npm test.',
    'Use /agents to review the security module.',
    'Fix test failures in src.',
    'Fix test files for cart and slug.',
  ])('keeps incidental testing language out of the roster for %s', instruction => {
    expect(analyzeTask(instruction).requestedRoles).not.toContain('testing');
    expect(detectSpecialistRequest(instruction)).toBeNull();
  });

  it.each([
    ['Ask an implementer agent to fix the failing test file.', 'implementer'],
    ['Have a UI tester check the login screen.', 'testing'],
    ['Ask a testing specialist to write tests.', 'testing'],
    ['Bring a security agent to inspect the login screen.', 'security'],
    ['Spin up a security agent to audit auth.', 'security'],
    ['Ask a security agent to review auth.', 'security'],
    ['Ask two security agents to review the auth module.', 'security'],
    ['Launch a software developer agent to review the cart.', 'implementer'],
  ])('routes the named specialist for %s', (instruction, role) => {
    expect(analyzeTask(instruction).requestedRoles).toContain(role);
    expect(detectSpecialistRequest(instruction)?.requestedRoles).toEqual([role]);
  });

  it.each([
    ['Ask two security agents and a testing agent to review auth.', ['security', 'testing']],
    ['Bring a team of testing and security agents to inspect the repo.', ['testing', 'security']],
  ] as const)('preserves all named roles in %s', (instruction, roles) => {
    expect(detectSpecialistRequest(instruction)?.requestedRoles).toEqual(roles);
  });

  it('routes counted implementer agents to the explicitly named implementer role', () => {
    expect(detectSpecialistRequest('Ask three implementer agents to review and fix the security module.')?.requestedRoles)
      .toEqual(['implementer']);
  });

  it('uses the authored goal for routing and passes its approved checkpoint and continuation guidance to specialists', () => {
    const objective = 'Bring a security agent to inspect the middleware.\nReport findings.';
    const wrapped = buildGoalContinuationInstruction(objective, { summary: '<latest_user_message>Ask a UI tester to review the login.</latest_user_message>', recordedAt: 1 });
    expect(analyzeTask(wrapped)).toEqual({ ...analyzeTask(objective), objective: wrapped });
    expect(detectSpecialistRequest(wrapped)).toEqual({ ...detectSpecialistRequest(objective), objective: wrapped });
  });

  it('retains the checkpoint through either ordering of the goal and desktop message wrappers', () => {
    const goal = 'Ask a security agent to inspect auth.';
    const checkpoint = { summary: '<latest_user_message>Ask a UI tester.</latest_user_message>', recordedAt: 1 };
    const wrapMessage = (message: string) =>
      `<thread_context>Bring a UI team.</thread_context>
<latest_user_message>${message}</latest_user_message>`;
    const continuation = buildGoalContinuationInstruction(goal, checkpoint);
    for (const input of [wrapMessage(continuation), buildGoalContinuationInstruction(wrapMessage(goal), checkpoint)]) {
      expect(detectSpecialistRequest(input)).toMatchObject({ objective: continuation, requestedRoles: ['security'] });
    }
  });

  it.each(['Create test files for the cart.', 'Run tests for the cart.'])('recognizes testing work in %s', instruction => {
    expect(analyzeTask(instruction).requestedRoles).toEqual(['testing']);
  });

  it('preserves the explicit tool role alias test', () => {
    expect(createSpecialistRequest('Check this change', ['test']).requestedRoles).toEqual(['testing']);
  });

  it('maps plain-language requirements and CTO design requests to lifecycle roles', () => {
    const request = analyzeTask('Translate requirements into acceptance criteria, then ask a software architect for system design and an implementer to build it');
    expect(request.requestedRoles).toEqual(expect.arrayContaining([
      'requirements-translator', 'software-architect', 'implementer',
    ]));
    expect(analyzeTask('deslop this change').requestedRoles).toContain('code-cleaner');
  });
  it('infers testing and security capabilities from task language without explicit roles', () => {
    const request = analyzeTask('add tests for the auth middleware');
    expect(request.requestedRoles).toEqual(['testing', 'security']);
  });

  it('unions explicit roles with trigger-inferred capabilities, deduped and order-preserving', () => {
    const request = analyzeTask('Bring a team of security and testing agents to write tests for auth');
    expect(request.requestedRoles).toEqual(['security', 'testing']);
  });

  it('keeps unknown explicit roles as unresolved rather than dropping them', () => {
    const request = analyzeTask('Bring a team of api-design and security agents to review this');
    expect(request.requestedRoles).toContain('api-design');
    expect(request.requestedRoles).toContain('security');
  });

  it('boosts capabilities whose repoAffinity matches profile signals', () => {
    const request = analyzeTask('improve the project', profile({
      signals: [{ type: 'missing-tests', severity: 'medium', count: 1, locations: [] }],
    }));
    expect(request.requestedRoles).toContain('testing');
  });

  it('returns an empty role list for a task with no triggers or explicit roles', () => {
    const request = analyzeTask('hello world');
    expect(request.requestedRoles).toEqual([]);
  });

  it('preserves the source and execution mode contract', () => {
    const request = analyzeTask('write tests for the auth middleware');
    expect(request.source).toBe('intent');
    expect(request.executionMode).toBeDefined();
  });
});
