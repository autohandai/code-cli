/** @license Apache-2.0 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discovery } from '../../../src/commands/discovery.js';
import { readiness } from '../../../src/commands/readiness.js';
import { formatRunSummary, migrationRunOptions, migrationsSlashCommand, runResultJson } from '../../../src/discovery/migrations/command.js';
import { formatElapsed, MigrationProgress } from '../../../src/discovery/migrations/MigrationProgress.js';
import { createMigrationProgress } from '../../../src/discovery/migrations/progress.js';
import type { RunResult } from '../../../src/discovery/migrations/runner.js';
import { cleanupFixtures, materialiseMonorepo, temporaryDirectory } from './fixture.js';

afterEach(cleanupFixtures);

const result: RunResult = {
  runId: '20261119T223200Z-a1b2c3', runDirectory: '/work/.autohand/migrations/runs/20261119T223200Z-a1b2c3', state: 'completed_with_gaps', resumed: true,
  gaps: [{ step: 'tests', what: 'api: tests', reason: 'timed out after 60 s (after 2 attempts)' }],
  reports: { html: 'report.html', json: 'report.json', markdown: 'summary.md' },
  units: [{ id: 'api', name: 'api', path: 'api', strategy: 'replatform', source: 'agent', confidence: 'medium', likelyHours: 44, likelyPriceUsd: 880 }],
  totals: { totalHours: { low: 31, likely: 44, high: 79 }, totalPrice: { low: 620, likely: 880, high: 1580 }, weeks: { low: 1, likely: 1.5, high: 2.6 }, currency: 'USD' },
  hourlyRateUsd: 20, files: ['manifest.json'],
};

describe('command output', () => {
  it('summarises strategy, effort, price with its rate, gaps and where the report is', () => {
    expect(formatRunSummary(result, 'migrations', 'autohand discovery migrations')).toBe([
      'Migration discovery completed with 1 gap (resumed).', '',
      '  Replatform  api  44 h  $880  (agent)', '',
      '  Effort  44 h likely (31 h to 79 h)',
      '  Price   $880 likely ($620 to $1,580) at $20/h, engineering hours only',
      '  Time    1.5 weeks likely', '',
      '  Not assessed:', '    api: tests: timed out after 60 s (after 2 attempts)', '',
      `  Report    ${path.join(result.runDirectory, 'report.html')}`,
      `  Evidence  ${result.runDirectory}`,
    ].join('\n'));
  });

  it('tells an interrupted user exactly how to continue', () => {
    expect(formatRunSummary({ ...result, state: 'interrupted', reports: null, units: [], totals: null, gaps: [] }, 'readiness-full', 'autohand readiness full')).toBe(
      'Readiness, full interrupted. Progress is saved in run 20261119T223200Z-a1b2c3.\nRun "autohand readiness full" again to continue from the last finished step, or add --fresh to start over.',
    );
  });

  it('gives agents absolute paths to the reports and to where their assessment goes', () => {
    expect(runResultJson(result, 'migrations')).toMatchObject({
      schemaVersion: 1, mode: 'migrations', state: 'completed_with_gaps', runId: result.runId,
      reports: { html: path.join(result.runDirectory, 'report.html') },
      agentAssessmentPath: path.join(result.runDirectory, 'agent', 'assessment.json'),
      gaps: result.gaps, units: result.units,
    });
  });

  it('defaults to twenty dollars an hour and rejects rates and limits that are not positive numbers', () => {
    expect(migrationRunOptions('migrations', { workspace: '.' })).toMatchObject({ estimate: { hourlyRateUsd: 20, hoursPerWeek: 30, engineers: 1 }, stepTimeoutMs: 60_000, databases: [] });
    expect(migrationRunOptions('migrations', { workspace: '.', rate: '35.5', stepTimeout: '5', db: ['sqlite:a.db'] })).toMatchObject({ estimate: { hourlyRateUsd: 35.5 }, stepTimeoutMs: 5_000, databases: ['sqlite:a.db'] });
    for (const rate of ['0', '-5', 'free', '']) expect(() => migrationRunOptions('migrations', { workspace: '.', rate })).toThrow('--rate must be a number greater than zero.');
    expect(() => migrationRunOptions('migrations', { workspace: '.', engineers: 'two' })).toThrow('--engineers must be');
  });
});

describe('progress', () => {
  it('writes one plain line per step when nobody is watching, and nothing at all for --json', () => {
    const written: string[] = [];
    const stream = { write: (text: string) => { written.push(text); return true; }, isTTY: false } as unknown as NodeJS.WriteStream;
    const progress = createMigrationProgress({ title: 'Migration discovery', silent: false, cancel: () => undefined, stream, now: () => 0 });
    progress.update({ kind: 'plan', runId: 'RUN', resumed: true, total: 3, phases: ['Units', 'Inventory'] });
    progress.update({ kind: 'step', id: 'units', phase: 'Units', label: 'Find repositories', status: 'running', attempt: 1, completed: 0, total: 3, gaps: 0 });
    progress.update({ kind: 'step', id: 'units', phase: 'Units', label: 'Find repositories', status: 'reused', attempt: 1, completed: 1, total: 3, gaps: 0 });
    progress.update({ kind: 'step', id: 'a', phase: 'Inventory', label: 'api: stack\u001b[2J', status: 'completed', attempt: 1, completed: 2, total: 3, gaps: 0 });
    progress.update({ kind: 'step', id: 'b', phase: 'Inventory', label: 'api: tests', status: 'failed', attempt: 2, completed: 3, total: 3, gaps: 1, error: 'boom' });
    progress.update({ kind: 'done', state: 'completed_with_gaps', gaps: 1 });
    progress.finish();
    progress.update({ kind: 'done', state: 'completed', gaps: 0 });

    expect(written).toEqual([
      'Migration discovery: run RUN (resumed)\n',
      '  [1/3] Units: Find repositories (already done)\n',
      '  [2/3] Inventory: api: stack [2J\n',
      '  [3/3] Inventory: api: tests — not assessed: boom\n',
      '  completed with gaps in 0s\n',
    ]);

    const silent: string[] = [];
    const quiet = createMigrationProgress({ title: 'x', silent: true, cancel: () => undefined, stream: { write: (text: string) => { silent.push(text); return true; }, isTTY: true } as unknown as NodeJS.WriteStream });
    quiet.update({ kind: 'plan', runId: 'RUN', resumed: false, total: 1, phases: ['Units'] });
    quiet.finish();
    expect(silent).toEqual([]);
  });

  it('draws phases, the current step, counts, gaps and elapsed time, and cancels on Ctrl+C', async () => {
    const onCancel = vi.fn();
    const view = render(<MigrationProgress onCancel={onCancel} state={{
      title: 'Readiness, full', runId: '20261119T223200Z-a1b2c3', resumed: true, phases: ['Units', 'Inventory', 'Assessment', 'Report'],
      phase: 'Inventory', label: 'packages/api: datastores', attempt: 2, completed: 7, total: 21, gaps: 1, elapsedMs: 75_000,
    }} />);
    const frame = view.lastFrame()!.split('\n').map(line => line.trim()).filter(Boolean);
    expect(frame).toEqual([
      'Readiness, full', 'Run 20261119T223200Z-a1b2c3 (resumed)', '✓  Units', '›  Inventory', 'packages/api: datastores (attempt 2)', '·  Assessment', '·  Report',
      '7/21 steps  ·  1 gap  ·  1m 15s', 'Ctrl+C stops and saves progress; run the same command to resume.',
    ]);
    await new Promise(resolve => setTimeout(resolve, 40));
    view.stdin.write('\x03');
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(onCancel).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(formatElapsed(9_400)).toBe('9s');
  });
});

describe('in-session commands', () => {
  it('/discovery migrations assesses the session workspace and never reads a database', async () => {
    const workspaceRoot = await materialiseMonorepo();
    const output = await discovery({ workspaceRoot }, ['migrations']);
    expect(output).toContain('Migration discovery completed.');
    expect(output).toMatch(/Replatform\s+packages\/api/);
    expect(output).toContain(path.join(workspaceRoot, '.autohand', 'migrations', 'runs'));

    const usage = await discovery({ workspaceRoot }, ['migrations', '--db', 'sqlite:x.db']);
    expect(usage).toContain('Usage: /discovery migrations');
    expect(usage).toContain('autohand discovery migrations');
    expect(await readdir(path.join(workspaceRoot, '.autohand', 'migrations', 'runs'))).toHaveLength(1);
  });

  it('/readiness full runs without the startup readiness service and reports a cancelled run as interrupted', async () => {
    const workspaceRoot = await temporaryDirectory();
    const output = await readiness({ workspaceRoot, repositoryReadiness: null }, ['full']);
    expect(output).toContain('Readiness, full completed with 1 gap.');
    expect(output).toContain('readiness: Repository metadata unavailable (after 2 attempts)');
    expect(await readiness({ repositoryReadiness: null }, ['full'])).toContain('this session has no workspace');

    const controller = new AbortController();
    controller.abort();
    expect(await migrationsSlashCommand('readiness-full', { workspaceRoot, commandSignal: controller.signal })).toContain('Run "/readiness full" again to continue');
  });

  it('reports a workspace that cannot be assessed as text instead of throwing into the session', async () => {
    expect(await migrationsSlashCommand('migrations', { workspaceRoot: '/definitely/not/here' })).toBe('Workspace is not a directory: /definitely/not/here');
  });
});
