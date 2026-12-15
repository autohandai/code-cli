/** @license Apache-2.0 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COLLECTORS } from '../../../src/discovery/migrations/collectors.js';
import { MAX_STEP_ATTEMPTS, runMigrationAssessment, type ProgressEvent, type RunOptions } from '../../../src/discovery/migrations/runner.js';
import type { EvidenceEnvelope, RunCheckpoint, RunManifest, StackData } from '../../../src/discovery/migrations/types.js';
import { cleanupFixtures, FIXTURE_SECRET, materialiseMonorepo, temporaryDirectory } from './fixture.js';

vi.unmock('node:sqlite');
afterEach(cleanupFixtures);

const json = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;

async function everyFile(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
}

function run(workspace: string, options: Partial<RunOptions> = {}) {
  return runMigrationAssessment({ workspace, mode: 'migrations', now: () => new Date('2026-11-19T22:32:00Z'), ...options });
}

describe('runMigrationAssessment', () => {
  it('assesses every unit and writes organised evidence, an index and three reports under .autohand/migrations', async () => {
    const workspace = await materialiseMonorepo();
    const result = await run(workspace);

    expect(result.runId).toMatch(/^20261119T223200Z-[0-9a-f]{6}$/);
    expect(result.runDirectory).toBe(path.join(workspace, '.autohand', 'migrations', 'runs', result.runId));
    expect(result).toMatchObject({ state: 'completed', resumed: false, gaps: [], hourlyRateUsd: 20, reports: { html: 'report.html', json: 'report.json', markdown: 'summary.md' } });
    expect(result.units.map(unit => [unit.id, unit.strategy, unit.source])).toEqual([
      ['root', 'retain', 'baseline'], ['packages-api', 'replatform', 'baseline'], ['packages-web', 'rehost', 'baseline'], ['tools-legacy', 'retire', 'baseline'],
    ]);
    expect(result.totals!.totalPrice.likely).toBe(result.totals!.totalHours.likely * 20);

    const collectors = ['datastores', 'delivery', 'dependencies', 'documentation', 'stack', 'tests'];
    expect(result.files).toEqual([
      'assessment/estimate.json', 'assessment/strategy.json', 'checkpoint.json', 'evidence/units.json',
      ...['packages-api', 'packages-web', 'root', 'tools-legacy'].flatMap(unit => collectors.map(collector => `evidence/units/${unit}/${collector}.json`)),
      'licenses/OFL-Autohand-Sans.txt', 'manifest.json', 'report.html', 'report.json', 'summary.md',
    ]);

    const manifest = await json<RunManifest>(path.join(result.runDirectory, 'manifest.json'));
    expect(manifest).toMatchObject({ state: 'completed', mode: 'migrations', options: { hourlyRateUsd: 20, hoursPerWeek: 30, engineers: 1, databases: [] } });
    expect(manifest.units).toHaveLength(4);
    expect(manifest.files).toEqual(result.files);
    expect(await json(path.join(workspace, '.autohand', 'migrations', 'latest.json'))).toEqual({ runId: result.runId });

    const stack = await json<EvidenceEnvelope<StackData>>(path.join(result.runDirectory, 'evidence/units/packages-api/stack.json'));
    expect(stack).toMatchObject({ schemaVersion: 1, collector: 'stack', unit: 'packages-api', status: 'assessed' });
    expect(stack.data!.frameworks[0]!.evidence).toEqual({ path: 'packages/api/package.json', line: 6 });
  });

  it('ignores its own output in git without touching the project .gitignore, and never rewrites an edited inner one', async () => {
    const workspace = await materialiseMonorepo();
    const projectIgnore = await readFile(path.join(workspace, '.gitignore'), 'utf8');
    await run(workspace);

    const inner = path.join(workspace, '.autohand', 'migrations', '.gitignore');
    expect((await readFile(inner, 'utf8')).trim().split('\n').at(-1)).toBe('*');
    expect(await readFile(path.join(workspace, '.gitignore'), 'utf8')).toBe(projectIgnore);

    await writeFile(inner, '# tracked on purpose\n');
    await run(workspace);
    expect(await readFile(inner, 'utf8')).toBe('# tracked on purpose\n');
  });

  it('writes no secret from the workspace anywhere in the run directory', async () => {
    const workspace = await materialiseMonorepo();
    const result = await run(workspace);
    for (const file of await everyFile(result.runDirectory)) {
      const content = await readFile(file, 'utf8');
      expect(content.includes(FIXTURE_SECRET), file).toBe(false);
      expect(content.includes('tok_fixture'), file).toBe(false);
    }
    expect(await readFile(path.join(result.runDirectory, 'report.html'), 'utf8')).toContain('DATABASE_URL');
  });

  it('assesses an empty directory with no git metadata as one unit to retire', async () => {
    const workspace = await temporaryDirectory();
    const result = await run(workspace);
    expect(result.state).toBe('completed');
    expect(result.units).toMatchObject([{ id: 'root', strategy: 'retire', likelyHours: 4, likelyPriceUsd: 80 }]);
  });

  it('records a collector that keeps throwing as a gap after two attempts and still finishes everything else', async () => {
    const workspace = await materialiseMonorepo();
    const tests = vi.fn().mockRejectedValue(new Error('boom from the tests collector'));
    const events: ProgressEvent[] = [];
    const result = await run(workspace, { collectors: { tests }, onProgress: event => events.push(event) });

    expect(result.state).toBe('completed_with_gaps');
    expect(tests).toHaveBeenCalledTimes(4 * MAX_STEP_ATTEMPTS);
    expect(result.gaps).toHaveLength(4);
    expect(result.gaps[1]).toEqual({ step: 'tests', what: 'packages/api: tests', reason: 'boom from the tests collector (after 2 attempts)' });
    expect(result.reports).not.toBeNull();

    const evidence = await json<EvidenceEnvelope<unknown>>(path.join(result.runDirectory, 'evidence/units/packages-api/tests.json'));
    expect(evidence).toMatchObject({ status: 'not_assessed', data: null, notAssessed: [{ what: 'tests', reason: 'boom from the tests collector (after 2 attempts)' }] });
    expect(await readFile(path.join(result.runDirectory, 'report.html'), 'utf8')).toContain('boom from the tests collector (after 2 attempts)');
    expect(await readFile(path.join(result.runDirectory, 'summary.md'), 'utf8')).toContain('completed with 4 gaps');
    expect(events.filter(event => event.kind === 'step' && event.status === 'failed')).toHaveLength(4);
    expect(events.at(-1)).toEqual({ kind: 'done', state: 'completed_with_gaps', gaps: 4 });
  });

  it('succeeds on the second attempt without recording a gap', async () => {
    const workspace = await temporaryDirectory();
    const stack = vi.fn().mockRejectedValueOnce(new Error('transient')).mockImplementation(COLLECTORS.stack);
    const result = await run(workspace, { collectors: { stack } });
    expect(result.state).toBe('completed');
    expect(stack).toHaveBeenCalledTimes(2);
    const checkpoint = await json<RunCheckpoint>(path.join(result.runDirectory, 'checkpoint.json'));
    expect(checkpoint.steps.find(step => step.id === 'collect:root:stack')).toMatchObject({ status: 'completed', attempts: 2 });
  });

  it('gives up on a step that exceeds its time limit, cancels it, and moves on', async () => {
    const workspace = await temporaryDirectory();
    let cancelled = 0;
    const delivery = vi.fn().mockImplementation(({ signal }: { signal?: AbortSignal }) => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => { cancelled++; reject(new Error('aborted')); });
    }));
    const result = await run(workspace, { collectors: { delivery }, stepTimeoutMs: 400 });

    expect(result.state).toBe('completed_with_gaps');
    expect(result.gaps).toEqual([{ step: 'delivery', what: `${path.basename(workspace)}: delivery`, reason: 'timed out after 0.4 s (after 2 attempts)' }]);
    expect(cancelled).toBe(2);
  });

  it('stops at once when cancelled, saves the checkpoint as interrupted, and resumes without repeating finished steps', async () => {
    const workspace = await materialiseMonorepo();
    const controller = new AbortController();
    const calls: string[] = [];
    const tracking = (name: keyof typeof COLLECTORS, interruptAt?: string) => vi.fn().mockImplementation(async (context: Parameters<typeof COLLECTORS.stack>[0]) => {
      calls.push(`${context.unit.id}:${name}`);
      if (interruptAt === context.unit.id) controller.abort();
      return COLLECTORS[name](context);
    });

    const first = await run(workspace, { signal: controller.signal, collectors: { stack: tracking('stack'), tests: tracking('tests', 'packages-api') } });
    expect(first).toMatchObject({ state: 'interrupted', reports: null, units: [] });
    expect(calls).toEqual(['root:stack', 'root:tests', 'packages-api:stack', 'packages-api:tests']);
    const interrupted = await json<RunCheckpoint>(path.join(first.runDirectory, 'checkpoint.json'));
    expect(interrupted.state).toBe('interrupted');
    expect(interrupted.steps.filter(step => step.status === 'completed').length).toBeGreaterThan(6);
    expect(interrupted.steps.find(step => step.id === 'collect:packages-api:tests')!.status).toBe('pending');

    calls.length = 0;
    const events: ProgressEvent[] = [];
    const second = await run(workspace, { collectors: { stack: tracking('stack'), tests: tracking('tests') }, onProgress: event => events.push(event), now: () => new Date('2026-11-20T08:00:00Z') });
    expect(second).toMatchObject({ runId: first.runId, resumed: true, state: 'completed' });
    expect(calls).toEqual(['packages-api:tests', 'packages-web:stack', 'packages-web:tests', 'tools-legacy:stack', 'tools-legacy:tests']);
    expect(events.filter(event => event.kind === 'step' && event.status === 'reused').length).toBe(interrupted.steps.filter(step => step.status === 'completed').length);
    expect((await readdir(path.join(workspace, '.autohand', 'migrations', 'runs')))).toEqual([first.runId]);
  });

  it('retries a step that failed in the interrupted run, starts fresh on request, and never resumes a finished run', async () => {
    const workspace = await temporaryDirectory();
    const controller = new AbortController();
    const failing = vi.fn().mockRejectedValue(new Error('disk hiccup'));
    const interrupting = vi.fn().mockImplementation(async () => { controller.abort(); return new Promise(() => undefined); });
    const first = await run(workspace, { signal: controller.signal, collectors: { stack: failing, tests: interrupting } });
    expect(first.state).toBe('interrupted');

    const resumed = await run(workspace, { now: () => new Date('2026-11-20T08:00:00Z') });
    expect(resumed).toMatchObject({ runId: first.runId, state: 'completed', gaps: [] });

    const afterFinish = await run(workspace, { now: () => new Date('2026-11-21T08:00:00Z') });
    expect(afterFinish.runId).not.toBe(first.runId);
    expect(afterFinish.resumed).toBe(false);

    controller.abort();
    const abandoned = await run(workspace, { signal: controller.signal, now: () => new Date('2026-11-22T08:00:00Z') });
    expect(abandoned.state).toBe('interrupted');
    const fresh = await run(workspace, { fresh: true, now: () => new Date('2026-11-23T08:00:00Z') });
    expect(fresh.runId).not.toBe(abandoned.runId);
    expect(fresh.state).toBe('completed');
  });

  it('never opens a database unless one is named, and records only a redacted target when one is', async () => {
    const workspace = await materialiseMonorepo();
    const readDatabase = vi.fn().mockResolvedValue({ status: 'not_assessed', data: null, notAssessed: [{ what: 'x', reason: 'unused' }] });
    await run(workspace, { readDatabase });
    expect(readDatabase).not.toHaveBeenCalled();

    const database = new DatabaseSync(path.join(workspace, 'shop.db'));
    database.exec('CREATE TABLE a (id INTEGER PRIMARY KEY); CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id)); INSERT INTO a DEFAULT VALUES;');
    database.close();
    const secret = 'postgres://admin:s3cr3t-pass@db.internal/shop';
    const result = await run(workspace, { fresh: true, databases: ['sqlite:shop.db', 'env:SHOP_DB', 'env:UNSET_DB'], environment: { SHOP_DB: secret }, now: () => new Date('2026-11-20T00:00:00Z') });

    expect(result.state).toBe('completed_with_gaps');
    expect(result.gaps.map(gap => gap.what)).toEqual(['a --db reference', 'postgresql db.internal/shop']);
    expect(result.gaps[0]!.reason).toBe('Environment variable UNSET_DB is not set, so there is no database reference to read.');
    expect(result.files).toContain('evidence/database/sqlite-shop-db.json');
    expect(result.files).toContain('evidence/database/postgresql-db-internal-shop.json');
    const manifest = await json<RunManifest>(path.join(result.runDirectory, 'manifest.json'));
    expect(manifest.options.databases).toEqual(['sqlite: shop.db', 'postgresql: db.internal/shop']);
    for (const file of await everyFile(result.runDirectory)) expect((await readFile(file, 'utf8')).match(/s3cr3t|admin:/), file).toBeNull();
    expect(await readFile(path.join(result.runDirectory, 'report.html'), 'utf8')).toContain('live catalog');
  });

  it('scrubs a connection string out of a failure before it is stored', async () => {
    const workspace = await temporaryDirectory();
    const secret = 'postgres://admin:s3cr3t-pass@db.internal/shop';
    const result = await run(workspace, { databases: [secret], readDatabase: vi.fn().mockRejectedValue(new Error(`getaddrinfo ENOTFOUND while connecting to ${secret}`)) });
    expect(result.gaps).toEqual([{ step: 'live-database', what: 'live-database', reason: 'getaddrinfo ENOTFOUND while connecting to [redacted] (after 2 attempts)' }]);
    for (const file of await everyFile(result.runDirectory)) expect((await readFile(file, 'utf8')).includes('s3cr3t'), file).toBe(false);
  });

  it('re-renders from stored evidence with an agent assessment, and keeps the baseline when the assessment is invalid', async () => {
    const workspace = await materialiseMonorepo();
    const collectors = Object.fromEntries(Object.entries(COLLECTORS).map(([name, collector]) => [name, vi.fn().mockImplementation(collector)]));
    const first = await run(workspace, { collectors });
    const calls = Object.values(collectors).reduce((sum, collector) => sum + collector.mock.calls.length, 0);

    await mkdir(path.join(first.runDirectory, 'agent'));
    await writeFile(path.join(first.runDirectory, 'agent', 'assessment.json'), JSON.stringify({
      schemaVersion: 1, author: 'Autohand agent', executiveSummary: 'Move the API first. <script>alert(1)</script>',
      nextSteps: ['Freeze the legacy importer.'],
      units: { 'packages-api': { strategy: 'refactor', rationale: 'Orders and billing share one module.', effortHours: { low: 100, likely: 150, high: 240 } } },
    }));
    const rendered = await run(workspace, { reportOnly: true, collectors, estimate: { hourlyRateUsd: 40 }, now: () => new Date('2026-11-20T09:00:00Z') });

    expect(rendered).toMatchObject({ runId: first.runId, state: 'completed', hourlyRateUsd: 40 });
    expect(Object.values(collectors).reduce((sum, collector) => sum + collector.mock.calls.length, 0)).toBe(calls);
    expect(rendered.units.find(unit => unit.id === 'packages-api')).toMatchObject({ strategy: 'refactor', source: 'agent', likelyHours: 150, likelyPriceUsd: 6000 });
    const html = await readFile(path.join(first.runDirectory, 'report.html'), 'utf8');
    expect(html).toContain('Move the API first. &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script');
    expect(html).toContain('agent assessment');
    expect(html).toContain('Freeze the legacy importer.');

    await writeFile(path.join(first.runDirectory, 'agent', 'assessment.json'), JSON.stringify({ schemaVersion: 1, units: { 'packages-api': { strategy: 'rewrite' } } }));
    const invalid = await run(workspace, { reportOnly: true });
    expect(invalid.state).toBe('completed_with_gaps');
    expect(invalid.gaps).toEqual([{ step: 'assess', what: 'agent/assessment.json', reason: expect.stringContaining('ignored, the baseline was kept: units.packages-api.strategy') }]);
    expect(invalid.units.find(unit => unit.id === 'packages-api')).toMatchObject({ strategy: 'replatform', source: 'baseline' });
  });

  it('refuses to report on a run that does not exist and rejects a workspace that is not a directory', async () => {
    const workspace = await temporaryDirectory();
    await expect(run(workspace, { reportOnly: true })).rejects.toThrow('There is no migration run to report on yet');
    await expect(run(workspace, { runId: '20260101T000000Z-abcdef' })).rejects.toThrow('was not found in this workspace');
    await expect(run(workspace, { runId: '../../etc' })).rejects.toThrow('is not a migration run id');
    await expect(run(path.join(workspace, 'missing'))).rejects.toThrow('Workspace is not a directory');
  });

  it('readiness full adds a readiness step, and a readiness failure is a gap, not a stop', async () => {
    const workspace = await materialiseMonorepo();
    const readReadiness = vi.fn().mockResolvedValue({
      trackedFiles: 18, changedPaths: ['packages/api/src/server.ts'], guidance: [],
      findings: [{ title: 'No agent guidance.', detail: 'There is no AGENTS.md.', paths: [] }],
    });
    const ready = await runMigrationAssessment({ workspace, mode: 'readiness-full', readReadiness });
    expect(ready.state).toBe('completed');
    expect(ready.files).toContain('evidence/readiness.json');
    const html = await readFile(path.join(ready.runDirectory, 'report.html'), 'utf8');
    expect(html).toContain('Repository readiness');
    expect(html).toContain('No agent guidance.');

    const migrationsOnly = await run(workspace);
    expect(migrationsOnly.runId).not.toBe(ready.runId);
    expect(migrationsOnly.files).not.toContain('evidence/readiness.json');

    const failing = await runMigrationAssessment({ workspace, mode: 'readiness-full', fresh: true, readReadiness: vi.fn().mockRejectedValue(new Error('Repository metadata unavailable')) });
    expect(failing.state).toBe('completed_with_gaps');
    expect(failing.gaps).toEqual([{ step: 'readiness', what: 'readiness', reason: 'Repository metadata unavailable (after 2 attempts)' }]);
    expect(failing.reports).not.toBeNull();
  });
});
