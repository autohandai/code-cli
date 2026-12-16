/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import { SwarmPanel, type SwarmPanelProps } from '../../../src/ui/ink/SwarmPanel.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import type {
  SwarmBoardPost,
  SwarmMemberSnapshot,
  SwarmPlan,
  SwarmSnapshot,
} from '../../../src/core/swarm/types.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001B\[[0-9;]*[a-zA-Z]/g, '');
}

function createMembers(): SwarmMemberSnapshot[] {
  return [
    {
      name: 'researcher',
      addedBy: 'coordinator',
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      state: 'working',
      workspaceMode: 'inherit',
      workspacePath: '/repo',
      runId: 'run-1',
      turnsCompleted: 3,
      tokensUsed: 4200,
      costUsd: 0.04,
      pendingMentions: 1,
      liveEvents: [],
      lastActivity: 'Reading auth module',
      createdAt: '2026-12-16T10:00:00.000Z',
      updatedAt: '2026-12-16T10:05:00.000Z',
    },
    {
      name: 'helper-docs',
      addedBy: 'researcher',
      provider: 'openai',
      model: 'gpt-5-mini',
      state: 'waiting',
      workspaceMode: 'share',
      workspacePath: '/repo',
      runId: 'run-2',
      turnsCompleted: 1,
      tokensUsed: 900,
      costUsd: 0,
      pendingMentions: 0,
      liveEvents: [],
      createdAt: '2026-12-16T10:01:00.000Z',
      updatedAt: '2026-12-16T10:04:00.000Z',
    },
    {
      name: 'builder',
      addedBy: 'coordinator',
      provider: 'anthropic',
      model: 'claude-opus-4',
      state: 'stopped',
      workspaceMode: 'branch',
      workspacePath: '/repo/.worktrees/builder',
      runId: 'run-3',
      turnsCompleted: 5,
      tokensUsed: 9800,
      costUsd: 0.08,
      pendingMentions: 0,
      liveEvents: [],
      createdAt: '2026-12-16T10:02:00.000Z',
      updatedAt: '2026-12-16T10:06:00.000Z',
    },
    {
      name: 'stale-worker',
      addedBy: 'coordinator',
      provider: 'openai',
      model: 'gpt-4.1',
      state: 'killed',
      workspaceMode: 'branch',
      workspacePath: '/repo/.worktrees/stale',
      runId: 'run-4',
      turnsCompleted: 0,
      tokensUsed: 0,
      costUsd: 0,
      pendingMentions: 0,
      liveEvents: [],
      lastError: 'Terminated by coordinator',
      createdAt: '2026-12-16T10:03:00.000Z',
      updatedAt: '2026-12-16T10:07:00.000Z',
    },
  ];
}

function createBoard(): SwarmBoardPost[] {
  return [
    {
      id: 'post-1',
      seq: 1,
      author: 'coordinator',
      mentions: ['researcher'],
      body: '@researcher map the OAuth callback flow first.',
      timestamp: '2026-12-16T10:01:15.000Z',
      kind: 'brief',
    },
    {
      id: 'post-2',
      seq: 2,
      author: 'researcher',
      mentions: ['helper-docs'],
      body: '@helper-docs summarize token refresh invariants.',
      timestamp: '2026-12-16T10:02:30.000Z',
      kind: 'post',
    },
    {
      id: 'post-3',
      seq: 3,
      author: 'builder',
      mentions: ['all'],
      body: '@all branch build is green.',
      timestamp: '2026-12-16T10:03:45.000Z',
      kind: 'status',
    },
  ];
}

function createPlan(): SwarmPlan {
  return {
    goal: {
      title: 'Ship OAuth PKCE Support',
      line: 'Implement and verify PKCE flow across CLI and daemon.',
    },
    tasks: {
      researcher: 'Audit existing OAuth endpoints',
      builder: 'Implement PKCE code verifier',
    },
    threads: [
      {
        id: 'thread-1',
        title: 'Discovery',
        goal: 'Confirm protocol requirements',
        tasks: ['researcher'],
      },
      {
        id: 'thread-2',
        title: 'Implementation',
        goal: 'Build and test PKCE exchange',
        tasks: ['builder'],
      },
    ],
  };
}

function createSnapshot(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
  return {
    active: true,
    id: 'swarm-1',
    title: 'OAuth Upgrade',
    coordinatorProvider: 'anthropic',
    coordinatorModel: 'claude-sonnet-4',
    members: createMembers(),
    board: createBoard(),
    plan: createPlan(),
    totalTokensUsed: 14900,
    totalCostUsd: 0.12,
    updatedAt: Date.now(),
    ...overrides,
  };
}

function renderPanel(props: Partial<SwarmPanelProps> = {}) {
  const onClose = props.onClose ?? vi.fn();
  const onCommand = props.onCommand ?? vi.fn();
  const snapshot = props.snapshot ?? createSnapshot();

  const instance = render(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(SwarmPanel, {
        snapshot,
        onClose,
        onCommand,
        terminalRows: 24,
        terminalColumns: 100,
        ...props,
      }),
    ),
  );

  return { ...instance, onClose, onCommand };
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('SwarmPanel', () => {
  it('renders Roster tab with worker states, models, workspace modes, helper ownership, and turns', () => {
    const { lastFrame } = renderPanel();
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('Swarm: OAuth Upgrade');
    expect(output).toContain('1 working · 1 waiting · 1 stopped · 1 killed');

    // State icons
    expect(output).toContain('●');
    expect(output).toContain('○');
    expect(output).toContain('◐');
    expect(output).toContain('✗');

    // Workers, models, workspace modes, turns
    expect(output).toContain('researcher');
    expect(output).toContain('[claude-sonnet-4]');
    expect(output).toContain('(inherit)');
    expect(output).toContain('3 turns');

    expect(output).toContain('helper-docs');
    expect(output).toContain('[gpt-5-mini]');
    expect(output).toContain('(share)');
    expect(output).toContain('← researcher');
    expect(output).toContain('1 turn');

    expect(output).toContain('builder');
    expect(output).toContain('[claude-opus-4]');
    expect(output).toContain('(branch)');
    expect(output).toContain('5 turns');

    expect(output).toContain('stale-worker');
    expect(output).toContain('[gpt-4.1]');
    expect(output).toContain('0 turns');
    expect(output).not.toContain('← coordinator');
  });

  it('switches tabs via 1, 2, 3 and Tab across Roster, Board, and Plan', async () => {
    const { lastFrame, stdin } = renderPanel();
    await wait(20);

    // Switch to Board via '2'
    stdin.write('2');
    await wait(20);
    let output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('[10:01:15]');
    expect(output).toContain('coordinator');
    expect(output).toContain('@researcher map the OAuth callback flow first.');
    expect(output).toContain('@helper-docs summarize token refresh invariants.');

    // Switch to Plan via '3'
    stdin.write('3');
    await wait(20);
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('Ship OAuth PKCE Support');
    expect(output).toContain('Implement and verify PKCE flow across CLI and daemon.');
    expect(output).toContain('Discovery');
    expect(output).toContain('researcher: Audit existing OAuth endpoints');
    expect(output).toContain('Implementation');
    expect(output).toContain('builder: Implement PKCE code verifier');

    // Cycle back to Roster via Tab
    stdin.write('\t');
    await wait(20);
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('researcher');
    expect(output).toContain('[claude-sonnet-4]');

    // Cycle Roster -> Board via Tab
    stdin.write('\t');
    await wait(20);
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('[10:01:15]');

    // Jump back to Roster via '1'
    stdin.write('1');
    await wait(20);
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('helper-docs');
  });

  it('renders empty-state hint on Plan tab when snapshot.plan is not set', async () => {
    const { lastFrame, stdin } = renderPanel({
      snapshot: createSnapshot({ plan: undefined }),
    });
    await wait(20);

    stdin.write('3');
    await wait(20);
    const output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('No swarm plan set yet');
  });

  it('navigates roster with arrow keys and inspects worker details with Enter', async () => {
    const { lastFrame, stdin, onClose } = renderPanel();
    await wait(20);

    // Move selection down to helper-docs
    stdin.write('\u001B[B');
    await wait(20);

    // Open details with Enter
    stdin.write('\r');
    await wait(20);
    let output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('helper-docs · waiting');
    expect(output).toContain('← researcher');
    expect(output).toContain('Model: openai/gpt-5-mini');
    expect(output).toContain('Workspace: share · /repo');
    expect(output).toContain('Recent posts (2)');
    expect(output).toContain('@helper-docs summarize token refresh invariants.');
    expect(output).toContain('@all branch build is green.');

    // Esc returns to list without closing the panel
    stdin.write('\u001B');
    await wait(20);
    expect(onClose).not.toHaveBeenCalled();
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('[1] Roster (4)');
  });

  it('submits inline @worker board post with m + text + Enter and cancels on Esc', async () => {
    const onCommand = vi.fn();
    const { lastFrame, stdin } = renderPanel({ onCommand });
    await wait(20);

    // Move to helper-docs
    stdin.write('\u001B[B');
    await wait(20);

    // Open inline message input
    stdin.write('m');
    await wait(20);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Post to @helper-docs');

    // Cancel with Esc
    stdin.write('draft');
    await wait(20);
    stdin.write('\u001B');
    await wait(20);
    expect(onCommand).not.toHaveBeenCalled();
    expect(stripAnsi(lastFrame() ?? '')).toContain('[1] Roster (4)');

    // Open inline message input again and submit
    stdin.write('m');
    await wait(20);
    stdin.write('please check refresh tokens');
    await wait(20);
    stdin.write('\r');
    await wait(20);

    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith('/swarm post @helper-docs please check refresh tokens');
    expect(stripAnsi(lastFrame() ?? '')).toContain('[1] Roster (4)');
  });

  it('confirms worker kill with k -> y and cancels with k -> n', async () => {
    const onCommand = vi.fn();
    const { lastFrame, stdin } = renderPanel({ onCommand });
    await wait(20);

    // Press k on first worker (researcher)
    stdin.write('k');
    await wait(20);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Kill worker @researcher?');

    // Cancel with n
    stdin.write('n');
    await wait(20);
    expect(onCommand).not.toHaveBeenCalled();

    // Confirm with k -> y
    stdin.write('k');
    await wait(20);
    stdin.write('y');
    await wait(20);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith('/swarm kill researcher');
  });

  it('confirms swarm shutdown with s -> y and closes panel on Esc from list mode', async () => {
    const onCommand = vi.fn();
    const onClose = vi.fn();
    const { lastFrame, stdin } = renderPanel({ onCommand, onClose });
    await wait(20);

    // Press s for shutdown confirmation
    stdin.write('s');
    await wait(20);
    expect(stripAnsi(lastFrame() ?? '')).toContain('Shut down swarm "OAuth Upgrade"');

    // Cancel with n
    stdin.write('n');
    await wait(20);
    expect(onCommand).not.toHaveBeenCalled();

    // Confirm with s -> y
    stdin.write('s');
    await wait(20);
    stdin.write('y');
    await wait(20);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith('/swarm shutdown');

    // Esc from list mode invokes onClose
    stdin.write('\u001B');
    await wait(20);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('scrolls Board posts with arrow keys when posts exceed viewport', async () => {
    const manyPosts: SwarmBoardPost[] = Array.from({ length: 8 }, (_, index) => ({
      id: `post-${index + 1}`,
      seq: index + 1,
      author: 'coordinator',
      mentions: ['researcher'],
      body: `@researcher message number ${index + 1}`,
      timestamp: `2026-12-16T10:0${index}:00.000Z`,
      kind: 'post',
    }));

    const { lastFrame, stdin } = renderPanel({
      snapshot: createSnapshot({ board: manyPosts }),
      terminalRows: 12,
    });
    await wait(20);

    stdin.write('2');
    await wait(20);
    let output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('message number 1');
    expect(output).toContain('Showing 1–2 of 8');

    stdin.write('\u001B[B');
    await wait(20);
    output = stripAnsi(lastFrame() ?? '');
    expect(output).toContain('message number 2');
    expect(output).toContain('Showing 2–3 of 8');
  });

  it('displays token/cost burn, budget limit, and BUDGET EXCEEDED badge in header', () => {
    const { lastFrame } = renderPanel({
      snapshot: createSnapshot({
        totalTokensUsed: 12400,
        totalCostUsd: 0.08,
        budget: { maxCostUsd: 2.0 },
        budgetExceeded: true,
      }),
    });
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('12.4k tok · $0.08 / $2.00');
    expect(output).toContain('BUDGET EXCEEDED');
  });

  it('displays zit workspace badge and per-worker non-zero cost in roster rows', () => {
    const members = createMembers();
    members[0] = {
      ...members[0]!,
      workspaceMode: 'zit',
      costUsd: 0.04,
    };
    const { lastFrame } = renderPanel({
      snapshot: createSnapshot({ members }),
    });
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('(zit)');
    expect(output).toContain('$0.04');
    expect(output).toContain('$0.08');
  });

  it('streams liveEvents in Live Activity section above Recent posts in details view', async () => {
    const members = createMembers();
    members[0] = {
      ...members[0]!,
      liveEvents: [
        {
          id: 'ev-1',
          timestamp: '2026-12-16T10:04:01.000Z',
          kind: 'thinking',
          text: 'Analyzing OAuth callback state',
        },
        {
          id: 'ev-2',
          timestamp: '2026-12-16T10:04:05.000Z',
          kind: 'tool',
          text: 'read_file src/auth/oauth.ts',
        },
        {
          id: 'ev-3',
          timestamp: '2026-12-16T10:04:10.000Z',
          kind: 'edit',
          text: 'apply_patch src/auth/oauth.ts',
        },
        {
          id: 'ev-4',
          timestamp: '2026-12-16T10:04:15.000Z',
          kind: 'status',
          text: 'Running unit tests',
        },
      ],
    };

    const { lastFrame, stdin } = renderPanel({
      snapshot: createSnapshot({ members }),
      terminalRows: 28,
    });
    await wait(20);

    // Press Enter on first worker (researcher)
    stdin.write('\r');
    await wait(20);
    const output = stripAnsi(lastFrame() ?? '');

    expect(output).toContain('Live Activity (4)');
    expect(output).toContain('… [10:04:01] Analyzing OAuth callback state');
    expect(output).toContain('⚙ [10:04:05] read_file src/auth/oauth.ts');
    expect(output).toContain('✎ [10:04:10] apply_patch src/auth/oauth.ts');
    expect(output).toContain('• [10:04:15] Running unit tests');
    expect(output).toContain('Recent posts (3)');

    // Live Activity appears above Recent posts
    expect(output.indexOf('Live Activity (4)')).toBeLessThan(output.indexOf('Recent posts (3)'));
  });
});
