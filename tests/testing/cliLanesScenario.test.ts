import { describe, expect, it } from 'vitest';
import { isLanesListPainted, parseLanesListRows } from '../../src/testing/scenarios/cliLanesScenario.js';

const complete = [
  '❯ ',
  '',
  '● main',
  '○ docs-audit  Audit the docs folder                 3s',
].join('\n');

// A read that lands mid-repaint: the running lane's timer redraws its row every second.
const halfPainted = [
  '❯ ',
  '',
  '',
  '○ docs-audit  Audit the docs folder                 3s',
].join('\n');

describe('lanes list screen reading', () => {
  it('lists the rows from main down in a complete frame', () => {
    expect(parseLanesListRows(complete)).toEqual(['● main', '○ docs-audit  Audit the docs folder                 3s']);
    expect(isLanesListPainted(complete, '○ docs-audit')).toBe(true);
  });

  it('does not treat a half-painted frame as the lanes list', () => {
    expect(isLanesListPainted(halfPainted, '○ docs-audit')).toBe(false);
  });

  it('needs the named lane directly under main', () => {
    expect(isLanesListPainted(complete, '✓ docs-audit')).toBe(false);
    expect(isLanesListPainted('● main', '○ docs-audit')).toBe(false);
  });
});
