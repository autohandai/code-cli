/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import {
  createSequencedQueuedWork,
  nextQueuedWorkSequence,
} from '../../src/utils/queuedWorkSequence.js';

describe('queuedWorkSequence', () => {
  it('returns strictly increasing positive integers on each call', () => {
    const first = nextQueuedWorkSequence();
    const second = nextQueuedWorkSequence();
    const third = nextQueuedWorkSequence();

    expect(first).toBeGreaterThanOrEqual(1);
    expect(second).toBe(first + 1);
    expect(third).toBe(second + 1);
  });

  it('wraps text with monotonic FIFO sequence numbers', () => {
    const a = createSequencedQueuedWork('first instruction');
    const b = createSequencedQueuedWork('second instruction');

    expect(a.text).toBe('first instruction');
    expect(b.text).toBe('second instruction');
    expect(b.sequence).toBe(a.sequence + 1);
  });
});
