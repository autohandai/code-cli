/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { CheckpointAdvisor, checkpointForCalls } from '../../../src/core/agent/CheckpointAdvisor.js';

describe('CheckpointAdvisor (#773)', () => {
  it('does not trigger commit checkpoint on bare git_add or bare git add shell command', () => {
    expect(checkpointForCalls([{ id: '1', tool: 'git_add', args: { paths: ['src/app.ts'] } }])).toBeUndefined();
    expect(checkpointForCalls([
      { id: '2', tool: 'run_command', args: { command: 'git', args: ['add', 'src/app.ts'] } },
    ])).toBeUndefined();
    expect(checkpointForCalls([
      { id: '3', tool: 'shell', args: { command: 'git -C /repo add -A' } },
    ])).toBeUndefined();
  });

  it('triggers commit checkpoint on git_commit, git commit, and combined stage+commit', () => {
    expect(checkpointForCalls([{ id: '1', tool: 'git_commit', args: { message: 'fix: bug' } }])).toBe('commit');
    expect(checkpointForCalls([
      { id: '2', tool: 'git_add', args: { paths: ['src/app.ts'] } },
      { id: '3', tool: 'git_commit', args: { message: 'fix: bug' } },
    ])).toBe('commit');
    expect(checkpointForCalls([
      { id: '4', tool: 'run_command', args: { command: 'git add src/app.ts && git commit -m "fix: bug"' } },
    ])).toBe('commit');
    expect(checkpointForCalls([
      { id: '5', tool: 'shell', args: { command: 'git -C /repo commit -m "fix: bug"' } },
    ])).toBe('commit');
  });

  it('instructs the advisor that commit is a pre-execution gate and not to demand post-commit evidence', async () => {
    const complete = vi.fn(async () => ({
      content: JSON.stringify({ verdict: 'approved', feedback: 'Proposed diff and commit scope look good.' }),
      finishReason: 'stop',
    }));
    const advisor = new CheckpointAdvisor({
      provider: { complete },
      recordUsage: vi.fn(),
    });

    const review = await advisor.review('commit', {
      history: [{ role: 'user', content: 'Commit the fix' }],
      context: 'Proposed commit diff',
      signal: new AbortController().signal,
    });

    expect(review).toEqual({ verdict: 'approved', feedback: 'Proposed diff and commit scope look good.' });
    expect(complete).toHaveBeenCalledOnce();
    const request = complete.mock.calls[0]?.[0] as { messages: Array<{ role: string; content: string }> };
    const systemPrompt = request.messages.find((m) => m.role === 'system')?.content ?? '';
    expect(systemPrompt).toContain('pre-execution gate');
    expect(systemPrompt).toMatch(/commit hash/i);
    expect(systemPrompt).toMatch(/git add output/i);
    expect(systemPrompt).toContain('completion');
  });
});
