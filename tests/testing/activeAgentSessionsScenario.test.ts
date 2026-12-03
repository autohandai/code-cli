import { describe, expect, it } from 'vitest';
import { isSessionCenterReady } from '../../src/testing/scenarios/activeAgentSessionsScenario.js';

// The exact screen from a proof run where the scenario read the list too early.
const loading = [
  'Agent sessions · grouped by directory',
  'All 0   Needs you 0   Working 0   Ready 0   Inactive 0',
  '',
  '    Session                                     Status     Updated  │ Details',
  'Loading sessions…',
  '',
  'esc back · ↑/↓ move · tab filter · enter open',
].join('\n');

const loaded = [
  'Agent sessions · grouped by directory',
  'All 2   Needs you 0   Working 0   Ready 0   Inactive 2',
  '',
  '    Session                                     Status     Updated  │ Details',
  '  ❯ Beta parser port                            Inactive   5m       │ elsewhere',
  '    Alpha login fix (this session)              Inactive   1h       │ cli-3',
  '',
  'esc back · ↑/↓ move · tab filter · enter open',
].join('\n');

describe('session command center readiness', () => {
  it('is not ready while the header shows zero counts and the list is still loading', () => {
    expect(isSessionCenterReady(loading)).toBe(false);
  });

  it('is ready once the rows are listed', () => {
    expect(isSessionCenterReady(loaded)).toBe(true);
  });

  it('is not ready before the command center opens', () => {
    expect(isSessionCenterReady('❯ /agents')).toBe(false);
  });
});
