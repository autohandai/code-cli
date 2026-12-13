import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { reportCliCommand } from '../../src/telemetry/commandUsage.js';

const { tempRoot } = await vi.hoisted(async () => {
  const [{ mkdtempSync }, os, path] = await Promise.all([
    import('node:fs'),
    import('node:os'),
    import('node:path'),
  ]);
  return {
    tempRoot: mkdtempSync(path.join(os.tmpdir(), 'autohand-cli-command-usage-')),
  };
});

vi.mock('../../src/constants.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/constants.js')>(),
  AUTOHAND_PATHS: { telemetry: `${tempRoot}/telemetry` },
  AUTOHAND_FILES: {
    telemetryQueue: `${tempRoot}/telemetry/queue.json`,
    sessionSyncQueue: `${tempRoot}/telemetry/session-sync-queue.json`,
    deviceId: `${tempRoot}/device-id`,
  },
}));

/**
 * A top-level command such as `autohand web --no-open` prints and is done. Its usage
 * report must not hold the process open on the network: a slow telemetry endpoint
 * kept the command alive for seconds after its output.
 */
describe('top-level command reporting and process exit', () => {
  const network = vi.fn(async () => new Response('ok', { status: 200 }));
  const enabled = async () => ({ telemetry: { enabled: true, apiBaseUrl: 'https://telemetry.invalid' } });

  beforeEach(async () => {
    await fs.remove(tempRoot);
    network.mockClear();
    vi.stubGlobal('fetch', network);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.remove(tempRoot);
  });

  it('queues the report for a later upload instead of sending it while the command exits', async () => {
    const pending = Array.from({ length: 19 }, (_, index) => ({
      id: `pending-${index}`, eventType: 'session_start', deviceId: 'device', sessionId: 'earlier',
      timestamp: new Date(0).toISOString(), clientType: 'cli', clientVersion: '0.9.13',
      cliVersion: '0.9.13', platform: 'darwin',
    }));
    await fs.outputJson(`${tempRoot}/telemetry/queue.json`, pending);

    await reportCliCommand({ commandPath: ['web'], loadConfig: enabled, clientVersion: '0.9.14' });
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(network).not.toHaveBeenCalled();
    const queued = await fs.readJson(`${tempRoot}/telemetry/queue.json`) as Array<{ eventType: string; eventData?: { command?: string } }>;
    expect(queued).toHaveLength(20);
    expect(queued.at(-1)).toMatchObject({ eventType: 'command_use', eventData: { command: 'web' } });
  });
});
