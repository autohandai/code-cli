import { describe, expect, it } from 'vitest';
import { parseTodoWritePlanEntries, TurnTodos } from '../../../src/core/agent/TurnTodos.js';
import { SteeringQueue, MAX_STEERING_MESSAGES } from '../../../src/core/agent/SteeringQueue.js';
import { ToolLoopGuard, ToolReflectionGuard } from '../../../src/core/agent/ToolLoopPolicy.js';

describe('tool and input transitions', () => {
  const read = { tool: 'read_file' as const, args: { path: 'a.txt' } };

  it('exhausts the forced-final budget even when each rejected batch changes', () => {
    const guard = new ToolLoopGuard({ identicalCallHardLimit: 2, forcedToolCallLimit: 2 });
    expect(guard.observeCalls([read]).type).toBe('allow');
    expect(guard.observeCalls([read]).type).toBe('force_final');
    for (const [i, path] of ['b.txt', 'c.txt'].entries()) {
      expect(guard.observeCalls([{ ...read, args: { path } }])).toMatchObject({
        type: 'reject', exhausted: i === 1, violationCount: i + 1,
      });
    }
  });

  it('uses one reminder per text-protocol observation and accepts grounded follow-ups', () => {
    const guard = new ToolReflectionGuard();
    const batch = { toolCalls: [read] };
    guard.expectReflection();
    expect(guard.evaluate(batch).type).toBe('require_reflection');
    expect(guard.evaluate(batch).type).toBe('proceed_unreflected');
    guard.expectReflection();
    expect(guard.evaluate(batch).type).toBe('require_reflection');
    expect(guard.evaluate({ ...batch, reflection: 'The file contains the requested value.' }).type).toBe('allow');
    guard.expectReflection();
    expect(guard.evaluate(batch, { requireExplicitReflection: false }).type).toBe('allow');
  });

  it('serializes todo replacements and keeps a late write out of the next turn', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writes: string[][] = [];
    const updates: string[][] = [];
    const todos = new TurnTodos(async contents => {
      writes.push(JSON.parse(contents).map((task: { title: string }) => task.title));
      if (writes.length === 1) {
        started.resolve();
        await release.promise;
      }
    }, tasks => { updates.push(tasks.map(task => task.title)); return true; });
    const oldWrite = todos.replace([{ title: 'old' }]);
    await started.promise;
    const queued = todos.replace([{ title: 'superseded' }]);
    todos.beginTurn();
    const fresh = todos.replace([{ content: 'new', status: 'in_progress' }]);
    release.resolve();
    await Promise.all([oldWrite, queued, fresh]);
    expect(writes).toEqual([['old'], ['new']]);
    expect(updates).toEqual([['new']]);
    expect(todos.pendingTitles()).toEqual(['new']);
    await todos.replace([{ content: 'new', status: 'completed' }]);
    expect(todos.resolvedTitles()).toEqual(['new']);
  });

  it('preserves the last saved todo list on write failure and accepts a retry', async () => {
    let fail = false;
    const todos = new TurnTodos(async () => { if (fail) throw new Error('disk full'); }, () => true);
    await todos.replace([{ title: 'first' }]);
    fail = true;
    await expect(todos.replace([])).rejects.toThrow('disk full');
    expect(todos.pendingTitles()).toEqual(['first']);
    fail = false;
    await todos.replace([]);
    expect(todos.pendingTitles()).toEqual([]);
  });

  it('round-trips TurnTodos output into ACP plan entries', async () => {
    const todos = new TurnTodos(async () => {}, () => true);
    const updated = await todos.replace([
      { content: 'Read adapter', status: 'completed', priority: 'high' },
      { title: 'Wire todo_write plan', status: 'in_progress' },
      { content: 'Add tests', status: 'unknown_status', priority: 'low' },
    ]);
    expect(parseTodoWritePlanEntries(updated)).toEqual([
      { content: 'Read adapter', priority: 'high', status: 'completed' },
      { content: 'Wire todo_write plan', priority: 'medium', status: 'in_progress' },
      { content: 'Add tests', priority: 'low', status: 'pending' },
    ]);

    const cleared = await todos.replace([]);
    expect(parseTodoWritePlanEntries(cleared)).toEqual([]);
    expect(parseTodoWritePlanEntries('todo_write skipped: tasks must be an array')).toBeNull();
  });

  it('preserves every accepted steering message in arrival order under backpressure', () => {
    const queue = new SteeringQueue();
    const messages = Array.from({ length: MAX_STEERING_MESSAGES }, (_, i) => String(i));
    for (const message of messages) expect(queue.push(message)).toBe(true);
    expect(queue.push('overflow')).toBe(false);
    expect(queue.drain()).toEqual(messages);
    expect(queue.push('next')).toBe(true);
  });
});
