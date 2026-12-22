/** @license Apache-2.0 */
import { expect, vi } from 'vitest';
import type { DreamEngine } from '../../../src/core/dream/DreamEngine.js';

export async function advanceIdleCycle(engine: DreamEngine, elapsedMs: number): Promise<void> {
  expect(engine.getSnapshot().state).toBe('armed');
  await vi.advanceTimersByTimeAsync(elapsedMs);
  // The fake clock fires the timer, but gathering project memory still awaits filesystem I/O.
  expect(engine.getSnapshot().state).not.toBe('armed');
  await vi.waitFor(() => expect(engine.getSnapshot().state).toBe('cooldown'));
}
