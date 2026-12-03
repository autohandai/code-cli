/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildMobileProjectsPayload,
  isScratchOrTemporaryPath,
  MAX_MOBILE_PROJECT_SESSIONS,
  type MobileProjectsPayload,
} from '../../src/mobile/MobileProjects.js';
import { startMobileRelay, stopMobileRelay } from '../../src/mobile/MobileRelay.js';
import {
  MobileHandoffRequestError,
  type MobileHandoffClientLike,
  type PublishMobileEventPayload,
} from '../../src/mobile/MobileHandoffClient.js';
import type { SessionMetadata } from '../../src/session/types.js';

function session(id: string, projectPath: string, lastActiveAt: string, extra: Partial<SessionMetadata> = {}): SessionMetadata {
  return {
    sessionId: id,
    createdAt: lastActiveAt,
    lastActiveAt,
    projectPath,
    projectName: projectPath.split('/').pop() ?? projectPath,
    model: 'model',
    messageCount: 4,
    status: 'completed',
    ...extra,
  } as SessionMetadata;
}

const branches = async (folder: string) => (folder.endsWith('api') ? 'main' : null);

describe('buildMobileProjectsPayload', () => {
  it('groups sessions by folder, current folder first, then newest', async () => {
    const payload = await buildMobileProjectsPayload([
      session('a1', '/Users/me/api', '2026-12-01T10:00:00.000Z', { title: 'Fix login' }),
      session('w1', '/Users/me/web', '2026-12-02T10:00:00.000Z', { summary: 'Add\nlibrary  page' }),
      session('a2', '/Users/me/api', '2026-12-03T10:00:00.000Z', { messageCount: 0 }),
    ], '/Users/me/cli', branches);

    expect(payload.schemaVersion).toBe(1);
    expect(payload.revision).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(payload.projects.map((project) => [project.name, project.path, project.current])).toEqual([
      ['cli', '/Users/me/cli', true],
      ['api', '/Users/me/api', false],
      ['web', '/Users/me/web', false],
    ]);
    const api = payload.projects[1]!;
    expect(api.branch).toBe('main');
    expect(api.lastActiveAt).toBe('2026-12-03T10:00:00.000Z');
    // A session without messages counts toward activity but is not a chat to open.
    expect(api.sessions).toEqual([{ id: 'a1', title: 'Fix login', lastActiveAt: '2026-12-01T10:00:00.000Z', messageCount: 4 }]);
    expect(payload.projects[2]!.sessions[0]!.title).toBe('Add library page');
    expect(payload.projects[2]!.branch).toBeNull();
  });

  it('leaves out scratch, temporary and relative folders, and caps sessions', async () => {
    const many = Array.from({ length: 8 }, (_, index) => session(`s${index}`, '/Users/me/app', `2026-12-0${index + 1}T00:00:00.000Z`));
    const payload = await buildMobileProjectsPayload([
      ...many,
      session('t', '/private/tmp/x', '2026-12-09T00:00:00.000Z'),
      session('c', '/Users/me/Library/autohand-codex-workspaces/abc', '2026-12-09T00:00:00.000Z'),
      session('r', 'relative/path', '2026-12-09T00:00:00.000Z'),
    ], undefined, async () => null);
    expect(payload.projects.map((project) => project.path)).toEqual(['/Users/me/app']);
    expect(payload.projects[0]!.sessions).toHaveLength(MAX_MOBILE_PROJECT_SESSIONS);
    expect(payload.projects[0]!.sessions[0]!.id).toBe('s7');
    expect(isScratchOrTemporaryPath('/var/folders/ab/T/x')).toBe(true);
  });

  it('keeps a stable revision for the same projects', async () => {
    const input = [session('a', '/Users/me/api', '2026-12-01T00:00:00.000Z')];
    const first = await buildMobileProjectsPayload(input, undefined, branches);
    const second = await buildMobileProjectsPayload(input, undefined, branches);
    expect(first.revision).toBe(second.revision);
  });
});

describe('relay workspace_projects', () => {
  afterEach(() => {
    stopMobileRelay();
    vi.useRealTimers();
  });

  function harness(publish?: () => Promise<void>) {
    const payload: MobileProjectsPayload = { schemaVersion: 1, revision: 'sha256:x', projects: [] };
    const projects = vi.fn(async () => payload);
    const published: PublishMobileEventPayload[] = [];
    const publishMobileEvent = vi.fn(async (_token: string, event: PublishMobileEventPayload) => {
      if (event.eventType === 'workspace_projects' && publish) await publish();
      published.push(event);
    });
    const client: MobileHandoffClientLike = {
      getDeviceId: vi.fn().mockResolvedValue('device-1'),
      registerDevice: vi.fn().mockResolvedValue(undefined),
      createPairing: vi.fn(),
      sendRelayHeartbeat: vi.fn().mockResolvedValue({ pairingClaimed: true, pairingStatus: 'claimed' }),
      claimWork: vi.fn().mockResolvedValue(null),
      publishMobileEvent: publishMobileEvent as MobileHandoffClientLike['publishMobileEvent'],
      pollMobileActions: vi.fn().mockResolvedValue({ actions: [], nextCursor: 0 }),
    };
    startMobileRelay({
      client,
      token: 'token',
      deviceId: 'device-1',
      sessionId: 'session-1',
      pairingId: 'pairing-1',
      mode: 'steer',
      pollIntervalMs: 1_000,
      enqueueInstruction: vi.fn(),
      projects,
      onError: vi.fn(),
    });
    return {
      projects,
      sent: () => published.filter((event) => event.eventType === 'workspace_projects'),
      attempts: () => publishMobileEvent.mock.calls.filter(([, event]) => event.eventType === 'workspace_projects').length,
    };
  }

  it('sends the project list once after the phone claims the pairing', async () => {
    vi.useFakeTimers();
    const h = harness();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.sent()).toHaveLength(1);
    expect(h.sent()[0]!.payload).toMatchObject({ schemaVersion: 1, projects: [] });
    expect(h.projects).toHaveBeenCalledTimes(1);
  });

  it('stops asking an API that refuses the event type', async () => {
    vi.useFakeTimers();
    const h = harness(async () => { throw new MobileHandoffRequestError(400); });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.attempts()).toBe(1);
  });

  it('tries again on a later poll after a passing failure', async () => {
    vi.useFakeTimers();
    let failures = 1;
    const h = harness(async () => { if (failures-- > 0) throw new MobileHandoffRequestError(503); });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.attempts()).toBe(2);
    expect(h.sent()).toHaveLength(1);
  });
});
