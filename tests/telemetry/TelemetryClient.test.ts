import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { TelemetryClient } from '../../src/telemetry/TelemetryClient.js';

const { tempRoot } = vi.hoisted(() => ({
  tempRoot: `/tmp/autohand-telemetry-client-${process.pid}`,
}));

async function removeTempRoot(): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await fs.remove(tempRoot);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' || attempt === 9) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

vi.mock('../../src/constants.js', () => ({
  AUTOHAND_PATHS: {
    telemetry: `${tempRoot}/telemetry`,
  },
  AUTOHAND_FILES: {
    telemetryQueue: `${tempRoot}/telemetry/queue.json`,
    sessionSyncQueue: `${tempRoot}/telemetry/session-sync-queue.json`,
    deviceId: `${tempRoot}/device-id`,
  },
}));

describe('TelemetryClient session sync', () => {
  let clients: TelemetryClient[];

  beforeEach(async () => {
    await removeTempRoot();
    clients = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return new Response('ok', { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'history-1' }), { status: 200 });
    }));
  });

  afterEach(async () => {
    for (const client of clients) {
      client.stopFlushTimer();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await removeTempRoot();
  });

  function createClient(config: ConstructorParameters<typeof TelemetryClient>[0]): TelemetryClient {
    const client = new TelemetryClient(config);
    clients.push(client);
    return client;
  }

  const event = {
    eventType: 'command_use' as const,
    eventData: { command: '/help' },
    sessionId: 'session-1',
    cliVersion: '0.8.2',
    platform: 'test',
  };

  function createEnabledClient(
    overrides: NonNullable<ConstructorParameters<typeof TelemetryClient>[0]> = {}
  ): TelemetryClient {
    return createClient({
      enabled: true,
      apiBaseUrl: 'https://api.example.test',
      batchSize: 20,
      maxRetries: 3,
      flushIntervalMs: 60_000,
      ...overrides,
    });
  }

  it.each(['slack', 'chrome', 'desktop', 'mobile'])('retains the original %s surface on queued sessions', async (surface) => {
    const queuePath = `${tempRoot}/telemetry/queue.json`;
    vi.stubEnv('AUTOHAND_CLIENT_NAME', surface);
    try {
      const initial = createEnabledClient();
      await initial.track({ ...event, eventType: 'session_start' }, { upload: false });
      initial.stopFlushTimer();
      vi.stubEnv('AUTOHAND_CLIENT_NAME', 'unrecognized-client-name');
      const resumed = createEnabledClient();
      await resumed.track({ ...event, sessionId: 'session-2', eventType: 'session_start' }, { upload: false });
      expect(await fs.readJson(queuePath)).toMatchObject([
        { clientType: surface, sessionId: 'session-1' },
        { clientType: 'cli', sessionId: 'session-2' },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
