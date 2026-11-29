/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { getAgentAnnouncementLine, syncAgentAnnouncementLine } from '../../../src/core/agent/AgentUIRuntime.js';
import type { UsageNotice } from '../../../src/billing/usageNotice.js';

const notice: UsageNotice = {
  id: 'usage:week:2026-11-28T09:00:00.000Z:75',
  text: "You've used 75% of your weekly limit · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage",
  tone: 'warning',
  threshold: 75,
  windowKey: 'week',
  resetAt: '2026-11-28T09:00:00.000Z',
};

function serverAnnouncements() {
  return {
    getTop: () => ({ id: 'voice', headline: 'Voice dictation is here', bodyLines: [], lineLastStep: null }),
    markSeen: vi.fn(async () => {}),
  };
}

describe('usage notices on the announcement line', () => {
  it('shows a usage notice ahead of a server announcement, in its tone', () => {
    const line = getAgentAnnouncementLine({ usageNotice: notice, announcementManager: serverAnnouncements() });
    expect(line).toMatchObject({ id: notice.id, text: notice.text, tone: 'warning', visible: true });
    expect(line?.hint).toBeTruthy();
  });

  it('falls back to the server announcement when there is no usage notice', () => {
    const line = getAgentAnnouncementLine({ announcementManager: serverAnnouncements() });
    expect(line).toMatchObject({ id: 'voice', visible: true });
    expect(line?.tone).toBeUndefined();
  });

  it('does not mark a hidden server announcement as seen', () => {
    const manager = serverAnnouncements();
    const setAnnouncement = vi.fn();
    syncAgentAnnouncementLine({
      usageNotice: notice,
      announcementManager: manager,
      inkRenderer: { setAnnouncement, isRunning: () => true },
    });
    expect(setAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ id: notice.id }));
    expect(manager.markSeen).not.toHaveBeenCalled();
  });
});
