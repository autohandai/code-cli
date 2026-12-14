import { describe, expect, it } from 'vitest';
import { isPlainToolObject, matchesToolParameter } from '../../src/core/toolParameterValidation.js';

describe('tool argument schemas', () => {
  const calls = {
    type: 'array',
    items: {
      type: 'object',
      required: ['count'],
      properties: {
        count: { type: 'integer', description: 'Number of calls' },
        mode: { type: 'string', enum: ['once'], description: 'Run mode' },
      },
    },
  };

  it('checks object items, required fields, finite integers and enums in both execution paths', () => {
    for (const guard of [undefined, isPlainToolObject]) {
      expect(matchesToolParameter([{ count: 1, mode: 'once' }], calls, guard)).toBe(true);
      for (const value of [[{}], [{ count: null }], [{ count: Infinity }], [{ count: 1.5 }], [{ count: 1, mode: 'twice' }], [null]]) {
        expect(matchesToolParameter(value, calls, guard)).toBe(false);
      }
    }
  });

  it('accepts class instances only for direct execution and accepts null-prototype records through hooks', () => {
    class Counter { count = 1; }
    expect(matchesToolParameter([new Counter()], calls)).toBe(true);
    expect(matchesToolParameter([new Counter()], calls, isPlainToolObject)).toBe(false);
    expect(matchesToolParameter([Object.assign(Object.create(null), { count: 1 })], calls, isPlainToolObject)).toBe(true);
  });
});
