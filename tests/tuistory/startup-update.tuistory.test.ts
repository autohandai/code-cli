/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { createTempAutohandHome, exitInteractive, launchBuiltAutohand, waitForExit, type TuistoryTempState } from './helpers/autohandTuistory.js';

const sessions: Session[] = [];
const states: TuistoryTempState[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    if (!session.isDead) {
      session.killProcess();
      await session.waitForExit(5_000);
    }
    session.close();
  }
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
  await Promise.all(states.splice(0).map((state) => state.cleanup()));
});

/** A GitHub-compatible releases API that always has a newer Autohand. */
async function startReleasesServer(): Promise<string> {
  const release = { tag_name: 'v99.0.0', html_url: 'https://example.test/releases/v99.0.0', prerelease: false, published_at: '2026-12-01T00:00:00Z' };
  const server = createServer((request, response) => {
    if (request.url === '/repos/autohandai/code-cli/releases/latest') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(release));
      return;
    }
    if (request.url?.startsWith('/repos/autohandai/code-cli/releases')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{ ...release, tag_name: 'v99.0.0-alpha.newer', prerelease: true }]));
      return;
    }
    response.writeHead(404).end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function launchWithUpdate(extraEnv: Record<string, string> = {}): Promise<{ session: Session; state: TuistoryTempState }> {
  const releases = await startReleasesServer();
  const state = await createTempAutohandHome({ config: { ui: { checkForUpdates: true } } });
  states.push(state);
  const session = await launchBuiltAutohand(['--path', state.workspaceRoot], {
    autohandHome: state.autohandHome,
    cwd: state.workspaceRoot,
    env: {
      AUTOHAND_SKIP_UPDATE_CHECK: undefined,
      AUTOHAND_OFFLINE: undefined,
      AUTOHAND_RELEASES_API_URL: releases,
      AUTOHAND_MODELS_URL: `${releases}/models.json`,
      ...extraEnv,
    },
  } as Parameters<typeof launchBuiltAutohand>[1]);
  sessions.push(session);
  return { session, state };
}

describe('update offer at start-up', () => {
  it('offers the newer version and Skip carries on into the session', async () => {
    const { session, state } = await launchWithUpdate();

    const offer = await session.text({ timeout: 30_000, waitFor: (text) => text.includes('Skip this version') });
    expect(offer).toContain('is available');
    expect(offer).toContain('99.0.0');
    expect(offer).toContain('Update now');

    await session.press('down');
    await session.press('enter');
    // The answered question leaves the screen; the session starts on the current version.
    const composer = await session.text({ timeout: 30_000, waitFor: (text) => text.includes('Plan, search, build anything') && !text.includes('Skip this version') });
    expect(composer).not.toContain('Updating Autohand');
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(composer).toContain(`v${manifest.version}`);

    const saved = JSON.parse(await readFile(path.join(state.autohandHome, 'update-prompt.json'), 'utf8')) as { lastPrompt?: { version: string } };
    expect(saved.lastPrompt?.version).toMatch(/^99\.0\.0/);
    await exitInteractive(session);
  }, 120_000);

  it('Update now runs the updater for this installation and asks for a restart when the new version cannot be confirmed', async () => {
    const { session } = await launchWithUpdate({ AUTOHAND_UPDATE_COMMAND: 'echo FAKE_UPDATER_RAN' });

    await session.text({ timeout: 30_000, waitFor: (text) => text.includes('Skip this version') });
    await session.press('enter');
    const output = await session.text({ timeout: 30_000, waitFor: (text) => text.includes('Start Autohand again') });
    expect(output).toContain('Updating Autohand: echo FAKE_UPDATER_RAN');
    expect(output).toContain('FAKE_UPDATER_RAN');
    await waitForExit(session, 30_000);
    expect(session.exitInfo?.exitCode).toBe(0);
  }, 120_000);
});
