import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  createMockOpenRouterServer,
  createTempAutohandHome,
  exitInteractive,
  expectCleanExit,
  launchBuiltAutohand,
  waitForExit,
} from './helpers/autohandTuistory.js';

const sessions: Session[] = [];
const workspaces: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  for (const workspace of workspaces.splice(0)) await fs.remove(workspace);
});

describe('built CLI autoresearch', () => {
  it.each([
    '--measure "echo METRIC elapsed=42"',
    String.raw`--measure-command='printf "%s\n" "METRIC elapsed=42"' --checks="test \"x  y\" = 'x  y'"`,
  ])('records the baseline metric for the inline /autoresearch options %s', async options => {
    const server = await createMockOpenRouterServer('Baseline recorded.');
    const state = await createTempAutohandHome({
      writePackageJson: false,
      config: { openrouter: { baseUrl: server.baseUrl }, agent: { autoMemory: false } },
    });
    let session: Session | undefined;
    try {
      const cwd = state.workspaceRoot;
      await fs.writeFile(path.join(cwd, '.gitignore'), '.autohand/\n');
      await execFileAsync('git', ['add', '.gitignore'], { cwd });
      await execFileAsync('git', ['-c', 'user.name=Tests', '-c', 'user.email=tests@example.com', 'commit', '-m', 'baseline'], { cwd });

      session = await launchBuiltAutohand(['--config', state.configPath, '--path', cwd, '--yes'], {
        cwd, autohandHome: state.autohandHome, cols: 210,
      });
      await session.waitForText('❯');
      const command = `/autoresearch check throughput --metric elapsed --unit ms --direction lower ${options} --max-iterations 2`;
      await session.type(command);
      await session.waitForText(command);
      await session.press('enter');
      const screen = await session.text({ timeout: 20_000, waitFor: text =>
        text.includes('Initialized benchmark config') || text.includes('Auto-research initialization failed'),
      });
      expect(screen).toContain('Initialized benchmark config');
      const ledger = await fs.readFile(path.join(cwd, '.auto', 'ledger', 'events.jsonl'), 'utf8');
      const events = ledger.trim().split('\n').map(line => JSON.parse(line));
      expect(events.find(event => event.type === 'evaluation')).toMatchObject({
        context: { baseline: true }, aggregates: { elapsed: { median: 42 } }, execution: { outcome: 'passed' },
      });
      await exitInteractive(session);
    } finally {
      session?.close();
      await server.close();
      await state.cleanup();
    }
  }, 60_000);

  it('starts through auto-research and resumes through the autoresearch alias', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-tuistory-autoresearch-'));
    workspaces.push(workspace);
    await execFileAsync('git', ['init'], { cwd: workspace });
    await execFileAsync('git', ['config', 'user.email', 'tests@autohand.ai'], { cwd: workspace });
    await execFileAsync('git', ['config', 'user.name', 'Autohand Tests'], { cwd: workspace });
    await execFileAsync('git', ['commit', '--allow-empty', '-m', 'baseline'], { cwd: workspace });

    const start = await launchBuiltAutohand([
      'auto-research',
      'optimize',
      'test',
      'runtime',
      '--metric',
      'total_ms',
      '--unit',
      'ms',
      '--direction',
      'lower',
      '--measure',
      'echo "METRIC total_ms=42"',
      '--max-iterations',
      '4',
    ], { cwd: workspace, waitForDataTimeout: 15_000 });
    sessions.push(start);

    await start.waitForText('Auto-research session started', { timeout: 10_000 });
    await start.waitForText('Initialized benchmark config from command options.', { timeout: 10_000 });
    await waitForExit(start);
    expectCleanExit(start);

    expect(await fs.readJson(path.join(workspace, '.auto', 'state.json'))).toEqual(
      expect.objectContaining({
        active: true,
        goal: 'optimize test runtime',
        maxIterations: 4,
      })
    );

    const status = await launchBuiltAutohand(
      ['autoresearch', 'status'],
      { cwd: workspace, waitForDataTimeout: 15_000 }
    );
    sessions.push(status);

    await status.waitForText('Session: optimize test runtime', { timeout: 10_000 });
    await status.waitForText('Iterations: 0 / 4', { timeout: 10_000 });
    await waitForExit(status);
    expectCleanExit(status);

    const events = (await fs.readFile(
      path.join(workspace, '.auto', 'ledger', 'events.jsonl'),
      'utf8'
    )).trim().split('\n').map((line) => JSON.parse(line) as { type: string; attemptId: string });
    const baselineAttemptId = events.find((event) => event.type === 'candidate')?.attemptId;
    expect(baselineAttemptId).toBeTruthy();

    const history = await launchBuiltAutohand(
      ['autoresearch', 'history'],
      { cwd: workspace, waitForDataTimeout: 15_000 }
    );
    sessions.push(history);
    await history.waitForText('Auto-research history', { timeout: 10_000 });
    await history.waitForText(baselineAttemptId!, { timeout: 10_000 });
    await waitForExit(history);
    expectCleanExit(history);

    const replay = await launchBuiltAutohand(
      ['autoresearch', 'replay', baselineAttemptId!, '--evaluator', 'original'],
      { cwd: workspace, waitForDataTimeout: 15_000 }
    );
    sessions.push(replay);
    await replay.waitForText('replayed with original evaluator', { timeout: 10_000 });
    await waitForExit(replay);
    expectCleanExit(replay);
  }, 60_000);
});
