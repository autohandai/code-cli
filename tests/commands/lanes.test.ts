/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { lane, lanes, type LanesCommandContext } from '../../src/commands/lanes.js';
import type { Lane } from '../../src/core/lanes/LaneManager.js';

const running: Lane = {
  id: 'subagent-1', name: 'selection-highlight', description: 'Fix invisible selection highlight',
  agentName: 'implementer', status: 'running', startedAt: 0, totalTokens: 93_100, unread: 2,
};
const done: Lane = {
  id: 'subagent-2', name: 'usage-screen', description: 'Rebuild the usage screen',
  agentName: 'implementer', status: 'completed', startedAt: 0, finishedAt: 191_000,
};

function context(overrides: Partial<LanesCommandContext> = {}): LanesCommandContext & { view: ReturnType<typeof vi.fn> } {
  const list = [running, done];
  const view = vi.fn((reference: string | null) => (reference === null ? undefined : list.find(item => item.name === reference)));
  return {
    enabled: () => true,
    list: () => list,
    viewing: () => undefined,
    view,
    now: () => 126_000,
    ...overrides,
  } as LanesCommandContext & { view: ReturnType<typeof vi.fn> };
}

describe('/lanes', () => {
  it('lists every lane with its state, time, tokens and unread messages, and how to open one', async () => {
    const output = await lanes(context());
    expect(output).toContain('○ selection-highlight');
    expect(output).toContain('Fix invisible selection highlight');
    expect(output).toContain('2m 6s');
    expect(output).toContain('93.1k tokens');
    expect(output).toContain('2 unread');
    expect(output).toContain('✓ usage-screen');
    expect(output).toContain('3m 11s');
    expect(output).toContain('/lane <name>');
  });

  it('marks the lane in view', async () => {
    expect(await lanes(context({ viewing: () => running }))).toContain('viewing');
  });

  it('says how to turn lanes on while the experiment is off', async () => {
    expect(await lanes(context({ enabled: () => false }))).toContain('/experiments enable cli_lanes');
  });

  it('says when there are no lanes yet', async () => {
    expect(await lanes(context({ list: () => [] }))).toMatch(/No lanes yet/);
  });
});

describe('/lane', () => {
  it('opens a lane by name', async () => {
    const ctx = context();
    expect(await lane(ctx, ['selection-highlight'])).toContain('Viewing lane selection-highlight');
    expect(ctx.view).toHaveBeenCalledWith('selection-highlight');
  });

  it('returns to main', async () => {
    const ctx = context();
    expect(await lane(ctx, ['main'])).toContain('Back to main');
    expect(ctx.view).toHaveBeenCalledWith(null);
  });

  it('names the lanes there are when the name is unknown, and asks for one when missing', async () => {
    const ctx = context();
    const unknown = await lane(ctx, ['nope']);
    expect(unknown).toContain('No lane named "nope"');
    expect(unknown).toContain('selection-highlight');
    expect(await lane(ctx, [])).toContain('Usage: /lane <name>');
  });

  it('says how to turn lanes on while the experiment is off', async () => {
    expect(await lane(context({ enabled: () => false }), ['x'])).toContain('/experiments enable cli_lanes');
  });
});
