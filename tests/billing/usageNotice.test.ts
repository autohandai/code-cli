/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import type { AccountQuota, AccountQuotaWindow } from '../../src/auth/AuthClient.js';
import {
  UsageNoticeTracker,
  formatUsageBadge,
  formatUsageNotice,
  formatUsageReset,
  mostUsedWindow,
  readUsage,
  usageThreshold,
} from '../../src/billing/usageNotice.js';

const NOW = Date.parse('2026-11-26T03:00:00.000Z');
const WEEK_RESET = '2026-11-28T09:00:00.000Z'; // 10pm in Pacific/Auckland (NZDT, UTC+13)

function window(used: number, limit: number | null, resetAt: string | null = WEEK_RESET): AccountQuotaWindow {
  return { used, remaining: limit === null ? null : Math.max(0, limit - used), limit, resetAt };
}

function quota(overrides: Partial<AccountQuota> = {}): AccountQuota {
  return {
    available: true,
    window5h: window(10, 250, '2026-11-26T06:00:00.000Z'),
    window24h: null,
    week: window(100, 1000),
    month: null,
    ...overrides,
  };
}

describe('readUsage', () => {
  it('reads each capped window as a whole percentage used', () => {
    const readings = readUsage(quota({ week: window(756, 1000) }));
    expect(readings).toEqual([
      { key: 'window5h', percentUsed: 4, resetAt: '2026-11-26T06:00:00.000Z' },
      { key: 'week', percentUsed: 75, resetAt: WEEK_RESET },
    ]);
  });

  it('prefers the remaining count over used when both are given, matching /usage', () => {
    const [reading] = readUsage(quota({ window5h: null, week: { used: 10, remaining: 100, limit: 1000, resetAt: WEEK_RESET } }));
    expect(reading?.percentUsed).toBe(90);
  });

  it('skips unlimited windows and caps a window used past its limit at 100%', () => {
    const readings = readUsage(quota({ window5h: window(5, null), week: window(1200, 1000) }));
    expect(readings).toEqual([{ key: 'week', percentUsed: 100, resetAt: WEEK_RESET }]);
  });

  it('reads nothing when the quota is missing, unavailable or has a zero limit', () => {
    expect(readUsage(undefined)).toEqual([]);
    expect(readUsage(null)).toEqual([]);
    expect(readUsage(quota({ available: false }))).toEqual([]);
    expect(readUsage(quota({ window5h: null, week: window(0, 0) }))).toEqual([{ key: 'week', percentUsed: 100, resetAt: WEEK_RESET }]);
  });

  it('ignores malformed numbers rather than inventing a percentage', () => {
    const broken = { used: Number.NaN, remaining: null, limit: 1000, resetAt: WEEK_RESET } as AccountQuotaWindow;
    expect(readUsage(quota({ window5h: null, week: broken }))).toEqual([]);
  });
});

describe('mostUsedWindow and usageThreshold', () => {
  it('picks the window closest to its limit', () => {
    const readings = readUsage(quota({ window5h: window(240, 250, '2026-11-26T06:00:00.000Z'), week: window(800, 1000) }));
    expect(mostUsedWindow(readings)?.key).toBe('window5h');
    expect(mostUsedWindow([])).toBeNull();
  });

  it('crosses 75, 90, 95 and 100 percent', () => {
    expect(usageThreshold(74)).toBeNull();
    expect(usageThreshold(75)).toBe(75);
    expect(usageThreshold(89)).toBe(75);
    expect(usageThreshold(90)).toBe(90);
    expect(usageThreshold(95)).toBe(95);
    expect(usageThreshold(99)).toBe(95);
    expect(usageThreshold(100)).toBe(100);
  });
});

describe('formatUsageReset', () => {
  it('shows the reset in the configured time zone with the zone named', () => {
    expect(formatUsageReset(WEEK_RESET, 'Pacific/Auckland')).toBe('resets Nov 28 at 10pm (Pacific/Auckland)');
    expect(formatUsageReset(WEEK_RESET, 'UTC')).toBe('resets Nov 28 at 9am (UTC)');
    expect(formatUsageReset('2026-11-28T09:30:00.000Z', 'UTC')).toBe('resets Nov 28 at 9:30am (UTC)');
  });

  it('says nothing for a missing or unreadable reset time', () => {
    expect(formatUsageReset(null, 'UTC')).toBeNull();
    expect(formatUsageReset('not a date', 'UTC')).toBeNull();
  });

  it('falls back to the runtime zone when the configured one is invalid', () => {
    expect(formatUsageReset(WEEK_RESET, 'Not/AZone')).toMatch(/^resets Nov 2[89] at /);
  });
});

describe('formatUsageNotice', () => {
  const options = { timeZone: 'Pacific/Auckland', managedPlan: false };

  it('matches the 75% line', () => {
    expect(formatUsageNotice({ key: 'week', percentUsed: 75, resetAt: WEEK_RESET }, 75, options))
      .toBe("You've used 75% of your weekly limit · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage");
  });

  it('counts down what is left at 90% and 95%', () => {
    expect(formatUsageNotice({ key: 'week', percentUsed: 91, resetAt: WEEK_RESET }, 90, options))
      .toBe('Only 9% of your weekly limit left · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage');
    expect(formatUsageNotice({ key: 'window5h', percentUsed: 95, resetAt: WEEK_RESET }, 95, options))
      .toBe('Only 5% of your 5-hour limit left · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage');
  });

  it('says the limit is reached at 100%', () => {
    expect(formatUsageNotice({ key: 'window24h', percentUsed: 100, resetAt: WEEK_RESET }, 100, options))
      .toBe("You've reached your 24-hour limit · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage");
  });

  it('points managed plans to /usage and leaves out an unknown reset', () => {
    expect(formatUsageNotice({ key: 'month', percentUsed: 80, resetAt: null }, 75, { timeZone: 'UTC', managedPlan: true }))
      .toBe("You've used 80% of your monthly limit · /usage for details");
  });
});

describe('formatUsageBadge', () => {
  it('shows the busiest window from half way', () => {
    expect(formatUsageBadge({ key: 'week', percentUsed: 75, resetAt: WEEK_RESET })).toBe('7d 75%');
    expect(formatUsageBadge({ key: 'window5h', percentUsed: 50, resetAt: null })).toBe('5h 50%');
    expect(formatUsageBadge({ key: 'window24h', percentUsed: 92, resetAt: null })).toBe('24h 92%');
    expect(formatUsageBadge({ key: 'month', percentUsed: 60, resetAt: null })).toBe('mo 60%');
  });

  it('stays quiet below half and without a reading', () => {
    expect(formatUsageBadge({ key: 'week', percentUsed: 49, resetAt: null })).toBeUndefined();
    expect(formatUsageBadge(null)).toBeUndefined();
  });
});

describe('UsageNoticeTracker', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-notice-'));
    file = path.join(dir, 'usage-notices.json');
  });

  afterEach(async () => {
    await fs.remove(dir);
  });

  const options = { timeZone: 'Pacific/Auckland', managedPlan: false, now: NOW };

  it('announces nothing below 75%', async () => {
    const tracker = new UsageNoticeTracker(file);
    expect(await tracker.evaluate(quota(), options)).toBeNull();
  });

  it('announces each threshold once per window and persists it across sessions', async () => {
    const tracker = new UsageNoticeTracker(file);
    const first = await tracker.evaluate(quota({ week: window(760, 1000) }), options);
    expect(first).toMatchObject({ threshold: 75, tone: 'warning', windowKey: 'week', id: `usage:week:${WEEK_RESET}:75` });
    expect(first?.text).toContain("You've used 76% of your weekly limit");

    expect(await tracker.evaluate(quota({ week: window(780, 1000) }), options)).toBeNull();
    expect(await new UsageNoticeTracker(file).evaluate(quota({ week: window(790, 1000) }), options)).toBeNull();

    const ninety = await tracker.evaluate(quota({ week: window(900, 1000) }), options);
    expect(ninety).toMatchObject({ threshold: 90, tone: 'error' });
    const ninetyFive = await tracker.evaluate(quota({ week: window(960, 1000) }), options);
    expect(ninetyFive).toMatchObject({ threshold: 95, tone: 'error' });
    const reached = await tracker.evaluate(quota({ week: window(1000, 1000) }), options);
    expect(reached).toMatchObject({ threshold: 100, tone: 'error' });
    expect(reached?.text).toContain("You've reached your weekly limit");
    expect(await tracker.evaluate(quota({ week: window(1000, 1000) }), options)).toBeNull();
  });

  it('skips straight to the highest threshold crossed', async () => {
    const tracker = new UsageNoticeTracker(file);
    expect(await tracker.evaluate(quota({ week: window(970, 1000) }), options)).toMatchObject({ threshold: 95 });
    expect(await tracker.evaluate(quota({ week: window(980, 1000) }), options)).toBeNull();
  });

  it('announces again after the window resets', async () => {
    const tracker = new UsageNoticeTracker(file);
    expect(await tracker.evaluate(quota({ week: window(800, 1000) }), options)).not.toBeNull();
    const nextWeek = '2026-12-05T09:00:00.000Z';
    const later = { ...options, now: Date.parse('2026-11-29T00:00:00.000Z') };
    expect(await tracker.evaluate(quota({ week: window(800, 1000, nextWeek) }), later))
      .toMatchObject({ threshold: 75, id: `usage:week:${nextWeek}:75` });
    const saved = await fs.readJson(file) as { announced: Record<string, unknown> };
    expect(Object.keys(saved.announced)).toEqual([`week:${nextWeek}`]);
  });

  it('starts fresh from a corrupt state file and never throws on a write failure', async () => {
    await fs.writeFile(file, '{not json');
    const tracker = new UsageNoticeTracker(file);
    expect(await tracker.evaluate(quota({ week: window(800, 1000) }), options)).not.toBeNull();

    const unwritable = new UsageNoticeTracker(path.join(dir, 'missing', 'deeper', '\0bad'));
    await expect(unwritable.evaluate(quota({ week: window(800, 1000) }), options)).resolves.not.toBeNull();
  });

  it('reports whether a shown notice still applies', async () => {
    const tracker = new UsageNoticeTracker(file);
    const notice = await tracker.evaluate(quota({ week: window(800, 1000) }), options);
    expect(notice).not.toBeNull();
    expect(UsageNoticeTracker.stillApplies(notice!, quota({ week: window(820, 1000) }))).toBe(true);
    expect(UsageNoticeTracker.stillApplies(notice!, quota({ week: window(10, 1000, '2026-12-05T09:00:00.000Z') }))).toBe(false);
    expect(UsageNoticeTracker.stillApplies(notice!, quota({ available: false }))).toBe(false);
    expect(UsageNoticeTracker.stillApplies(notice!, undefined)).toBe(false);
  });
});
