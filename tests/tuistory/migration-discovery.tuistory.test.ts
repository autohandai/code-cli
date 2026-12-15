/** @license Apache-2.0 */
import { cp, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import {
  createTempAutohandHome,
  launchBuiltAutohand,
  repoRoot,
  waitForExit,
  type TuistoryTempState,
} from './helpers/autohandTuistory.js';

const states: TuistoryTempState[] = [];
const sessions: Session[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  for (const state of states.splice(0)) await state.cleanup();
});

async function workspace(): Promise<TuistoryTempState> {
  const state = await createTempAutohandHome({ config: { auth: undefined } });
  states.push(state);
  await cp(path.join(repoRoot(), 'tests/fixtures/migrations/monorepo'), state.workspaceRoot, { recursive: true });
  return state;
}

async function run(state: TuistoryTempState, args: string[]): Promise<{ output: string; exitCode: number | undefined }> {
  const session = await launchBuiltAutohand(['--path', state.workspaceRoot, ...args], {
    autohandHome: state.autohandHome,
    cwd: state.workspaceRoot,
    env: { AUTOHAND_API_KEY: '', AUTOHAND_CONFIG: '', AUTOHAND_DISCOVERY_CHILD: '' },
    cols: 140,
    rows: 50,
    waitForDataTimeout: 15_000,
  });
  sessions.push(session);
  await waitForExit(session, 30_000);
  return { output: session.readAll(), exitCode: session.exitInfo?.exitCode };
}

async function latestRun(state: TuistoryTempState): Promise<string> {
  const runs = path.join(state.workspaceRoot, '.autohand', 'migrations', 'runs');
  return path.join(runs, (await readdir(runs)).sort().at(-1)!);
}

describe('built migration discovery commands', () => {
  it('discovery migrations assesses the workspace in a terminal and leaves an offline report behind', async () => {
    const state = await workspace();
    const { output, exitCode } = await run(state, ['discovery', 'migrations']);

    expect(exitCode, output).toBe(0);
    expect(output).toContain('Migration discovery completed.');
    expect(output).toMatch(/Replatform\s+packages\/api\s+44 h\s+\$880/);
    expect(output).toMatch(/Price\s+\$1,280 likely \(\$900 to \$1,920\) at \$20\/h, engineering hours only/);
    expect(output).toContain('report.html');

    const directory = await latestRun(state);
    const html = await readFile(path.join(directory, 'report.html'), 'utf8');
    expect(html).toContain('aria-label="Autohand"');
    expect(html).toContain('@font-face{font-family:"Autohand Sans";src:url(data:font/woff2;base64,');
    expect(html).not.toMatch(/https?:\/\/|<script|<link/i);
    expect(html).not.toContain('hunter2-fixture-secret');
    expect((await readFile(path.join(state.workspaceRoot, '.autohand', 'migrations', '.gitignore'), 'utf8')).trim().endsWith('*')).toBe(true);
  });

  it('readiness full adds the readiness review, honours the rate, and re-renders without collecting again', async () => {
    const state = await workspace();
    const first = await run(state, ['readiness', 'full', '--rate', '35']);
    expect(first.exitCode, first.output).toBe(0);
    expect(first.output).toContain('Readiness, full completed.');
    expect(first.output).toMatch(/at \$35\/h/);
    const directory = await latestRun(state);
    expect(await readFile(path.join(directory, 'report.html'), 'utf8')).toContain('Repository readiness');

    const again = await run(state, ['readiness', 'full', '--report-only', '--json']);
    expect(again.exitCode, again.output).toBe(0);
    expect(again.output).toContain('"mode": "readiness-full"');
    expect(again.output).toContain('"state": "completed"');
    expect(again.output).toContain('agentAssessmentPath');
    expect(await latestRun(state)).toBe(directory);
  });

  it('explains itself: help lists the flags, and readiness without an action points at readiness full', async () => {
    const state = await workspace();
    const help = await run(state, ['readiness', '--help']);
    expect(help.exitCode, help.output).toBe(0);
    expect(help.output).toContain('autohand readiness full');
    expect(help.output).toContain('--db <reference>');
    expect(help.output).toContain('Ctrl+C stops it and saves progress');

    const bare = await run(state, ['readiness']);
    expect(bare.exitCode).toBe(1);
    expect(bare.output).toContain('Use "autohand readiness full" for the complete assessment');

    const discoveryHelp = await run(state, ['discovery', '--help']);
    expect(discoveryHelp.output).toContain('autohand discovery migrations');

    const invalid = await run(state, ['discovery', 'migrations', '--rate', 'free']);
    expect(invalid.exitCode).toBe(1);
    expect(invalid.output).toContain('--rate must be a number greater than zero.');
  });
});
