/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import { z } from 'zod';
import type { AccountQuota, AccountQuotaWindow } from '../auth/AuthClient.js';
import { AUTOHAND_FILES } from '../constants.js';
import { atomicWriteJson } from '../utils/atomicFile.js';

/**
 * Usage warnings for the Autohand AI provider.
 *
 * The account's quota windows arrive with the entitlement the agent already
 * refreshes from GET /me, so this reads them rather than asking again. A
 * threshold is announced once per quota window: the window's reset time names
 * the window, so a reset starts the count over without any timer.
 */

export type QuotaWindowKey = 'window5h' | 'window24h' | 'week' | 'month';

export const USAGE_THRESHOLDS = [75, 90, 95, 100] as const;
export type UsageThreshold = (typeof USAGE_THRESHOLDS)[number];

/** Below this the footer stays quiet; a meter at 3% is noise. */
const BADGE_FROM_PERCENT = 50;

/** How long a window with no reset time keeps its announcement record. */
const UNDATED_RECORD_MS = 31 * 24 * 60 * 60 * 1000;

export interface UsageReading {
  key: QuotaWindowKey;
  /** Whole percent of the window used, 0 to 100. */
  percentUsed: number;
  resetAt: string | null;
}

export interface UsageNotice {
  id: string;
  text: string;
  tone: 'warning' | 'error';
  threshold: UsageThreshold;
  windowKey: QuotaWindowKey;
  resetAt: string | null;
}

export interface UsageNoticeTextOptions {
  timeZone?: string;
  /** Team and enterprise plans are managed in billing, so there is nothing to upgrade from the CLI. */
  managedPlan: boolean;
}

const WINDOW_ORDER: readonly QuotaWindowKey[] = ['window5h', 'window24h', 'week', 'month'];

const WINDOW_NAMES: Record<QuotaWindowKey, string> = {
  window5h: '5-hour',
  window24h: '24-hour',
  week: 'weekly',
  month: 'monthly',
};

const WINDOW_BADGES: Record<QuotaWindowKey, string> = {
  window5h: '5h',
  window24h: '24h',
  week: '7d',
  month: 'mo',
};

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function percentUsed(window: AccountQuotaWindow): number | null {
  if (!isCount(window.limit)) return null;
  if (window.limit === 0) return 100;
  const used = isCount(window.remaining) ? window.limit - window.remaining : window.used;
  if (!isCount(used)) return null;
  return Math.min(100, Math.max(0, Math.floor((used / window.limit) * 100)));
}

/** The capped windows of an available quota, as whole percentages used. */
export function readUsage(quota: AccountQuota | null | undefined): UsageReading[] {
  if (!quota?.available) return [];
  const readings: UsageReading[] = [];
  for (const key of WINDOW_ORDER) {
    const window = quota[key];
    if (!window) continue;
    const percent = percentUsed(window);
    if (percent === null) continue;
    readings.push({ key, percentUsed: percent, resetAt: window.resetAt });
  }
  return readings;
}

/** The window closest to its limit; the shorter window wins a tie, since it bites first. */
export function mostUsedWindow(readings: readonly UsageReading[]): UsageReading | null {
  let most: UsageReading | null = null;
  for (const reading of readings) {
    if (!most || reading.percentUsed > most.percentUsed) most = reading;
  }
  return most;
}

/** The highest threshold a percentage has crossed, or null below the first. */
export function usageThreshold(percent: number): UsageThreshold | null {
  let crossed: UsageThreshold | null = null;
  for (const threshold of USAGE_THRESHOLDS) {
    if (percent >= threshold) crossed = threshold;
  }
  return crossed;
}

function usableTimeZone(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The zone reset times are shown in: TZ when it is set and valid, else the system zone. */
export function configuredTimeZone(): string | undefined {
  return usableTimeZone(process.env.TZ?.trim());
}

/** "resets Nov 28 at 10pm (Pacific/Auckland)", or null when the reset time is unknown. */
export function formatUsageReset(resetAt: string | null, timeZone?: string): string | null {
  if (!resetAt) return null;
  const reset = new Date(resetAt);
  if (!Number.isFinite(reset.getTime())) return null;
  const zone = usableTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(zone ? { timeZone: zone } : {}),
  });
  const parts = Object.fromEntries(formatter.formatToParts(reset).map((part) => [part.type, part.value]));
  const minutes = parts.minute && parts.minute !== '00' ? `:${parts.minute}` : '';
  const period = (parts.dayPeriod ?? '').toLowerCase();
  return `resets ${parts.month} ${parts.day} at ${parts.hour}${minutes}${period} (${formatter.resolvedOptions().timeZone})`;
}

/** The announcement line for a window that crossed a threshold. */
export function formatUsageNotice(
  reading: UsageReading,
  threshold: UsageThreshold,
  options: UsageNoticeTextOptions,
): string {
  const name = WINDOW_NAMES[reading.key];
  const headline = threshold === 100
    ? `You've reached your ${name} limit`
    : threshold >= 90
      ? `Only ${100 - reading.percentUsed}% of your ${name} limit left`
      : `You've used ${reading.percentUsed}% of your ${name} limit`;
  const reset = formatUsageReset(reading.resetAt, options.timeZone);
  const action = options.managedPlan ? '/usage for details' : '/upgrade for more usage';
  return [headline, reset, action].filter((part): part is string => Boolean(part)).join(' · ');
}

/** The footer meter, e.g. "7d 75%", for the busiest window from half way. */
export function formatUsageBadge(reading: UsageReading | null): string | undefined {
  if (!reading || reading.percentUsed < BADGE_FROM_PERCENT) return undefined;
  return `${WINDOW_BADGES[reading.key]} ${reading.percentUsed}%`;
}

const AnnouncedSchema = z.object({
  announced: z.record(z.string(), z.object({
    threshold: z.number(),
    resetAt: z.string().nullable(),
    recordedAt: z.number(),
  })),
});

type AnnouncedState = z.infer<typeof AnnouncedSchema>;

function periodKey(reading: Pick<UsageReading, 'key' | 'resetAt'>): string {
  return `${reading.key}:${reading.resetAt ?? 'undated'}`;
}

/**
 * Remembers which thresholds each quota window has announced, in a file shared
 * by every session so a second terminal does not repeat a warning. Storage
 * failures never stop a notice; at worst it is shown again.
 */
export class UsageNoticeTracker {
  private state: AnnouncedState | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string = AUTOHAND_FILES.usageNotices) {}

  /** The notice to show now, or null when nothing new was crossed. Records it as announced. */
  async evaluate(
    quota: AccountQuota | null | undefined,
    options: UsageNoticeTextOptions & { now?: number },
  ): Promise<UsageNotice | null> {
    const now = options.now ?? Date.now();
    const state = this.load();
    const pruned = this.prune(state, now);

    let candidate: { reading: UsageReading; threshold: UsageThreshold } | null = null;
    for (const reading of readUsage(quota)) {
      const threshold = usageThreshold(reading.percentUsed);
      if (threshold === null) continue;
      const announced = state.announced[periodKey(reading)]?.threshold ?? 0;
      if (threshold <= announced) continue;
      if (!candidate || threshold > candidate.threshold
        || (threshold === candidate.threshold && reading.percentUsed > candidate.reading.percentUsed)) {
        candidate = { reading, threshold };
      }
    }
    if (!candidate) {
      if (pruned) await this.persist(state);
      return null;
    }

    const { reading, threshold } = candidate;
    state.announced[periodKey(reading)] = { threshold, resetAt: reading.resetAt, recordedAt: now };
    await this.persist(state);
    return {
      id: `usage:${periodKey(reading)}:${threshold}`,
      text: formatUsageNotice(reading, threshold, options),
      tone: threshold >= 90 ? 'error' : 'warning',
      threshold,
      windowKey: reading.key,
      resetAt: reading.resetAt,
    };
  }

  /** Whether a notice already on screen still describes the account: same window, not reset. */
  static stillApplies(notice: UsageNotice, quota: AccountQuota | null | undefined): boolean {
    const reading = readUsage(quota).find((candidate) => candidate.key === notice.windowKey);
    return Boolean(reading && reading.resetAt === notice.resetAt && (usageThreshold(reading.percentUsed) ?? 0) >= 75);
  }

  /** Read fresh each time so another session's announcement counts; memory covers an unreadable file. */
  private load(): AnnouncedState {
    let fromDisk: AnnouncedState | null = null;
    try {
      const parsed = AnnouncedSchema.safeParse(fs.readJsonSync(this.filePath));
      if (parsed.success) fromDisk = parsed.data;
    } catch {
      // Missing or unreadable: fall back to what this session knows.
    }
    this.state = {
      announced: { ...(this.state?.announced ?? {}), ...(fromDisk?.announced ?? {}) },
    };
    return this.state;
  }

  /** Drops records of windows that have reset; true when anything was dropped. */
  private prune(state: AnnouncedState, now: number): boolean {
    let pruned = false;
    for (const [key, record] of Object.entries(state.announced)) {
      const resetAt = record.resetAt ? Date.parse(record.resetAt) : Number.NaN;
      const expired = Number.isFinite(resetAt) ? resetAt <= now : now - record.recordedAt > UNDATED_RECORD_MS;
      if (expired) {
        delete state.announced[key];
        pruned = true;
      }
    }
    return pruned;
  }

  private async persist(state: AnnouncedState): Promise<void> {
    const snapshot: AnnouncedState = { announced: { ...state.announced } };
    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await atomicWriteJson(this.filePath, snapshot);
      } catch {
        // A lost record only means the warning may be shown once more.
      }
    });
    await this.writeQueue;
  }
}
