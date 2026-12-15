/** @license Apache-2.0 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectDatastores, collectDelivery, collectDependencies, collectDocumentation, collectStack, collectTests, isPastEndOfLife, isTestFile,
} from '../../../src/discovery/migrations/collectors.js';
import type { MigrationUnit } from '../../../src/discovery/migrations/types.js';
import { walkUnit } from '../../../src/discovery/migrations/walker.js';
import { cleanupFixtures, FIXTURE_SECRET, materialiseMonorepo, temporaryDirectory } from './fixture.js';

afterEach(cleanupFixtures);

const unit = (unitPath: string, kind: MigrationUnit['kind'] = 'workspace-package'): MigrationUnit =>
  ({ id: unitPath.replace(/\W+/g, '-'), name: unitPath, kind, path: unitPath, excludes: [], evidence: [] });

async function context(root: string, unitPath: string, kind?: MigrationUnit['kind'], excludes: string[] = []) {
  return { unit: unit(unitPath, kind), files: await walkUnit({ root: path.join(root, unitPath), prefix: unitPath, excludes }) };
}

describe('collectors on the api package', () => {
  it('stack: languages, frameworks with versions and evidence lines, an end-of-life runtime, deployable', async () => {
    const { data, partial } = await collectStack(await context(await materialiseMonorepo(), 'packages/api'));

    expect(data.languages).toEqual([
      { language: 'SQL', files: 1, lines: 14 },
      { language: 'TypeScript', files: 2, lines: 12 },
    ]);
    expect(data).toMatchObject({ sourceFiles: 1, sourceLines: 7, deployable: true, deprecated: false, manifests: ['packages/api/package.json'] });
    expect(data.frameworks).toEqual([
      { name: 'Express', version: '^4.18.2', kind: 'web', evidence: { path: 'packages/api/package.json', line: 6 } },
      { name: 'Prisma', version: '5.10.0', kind: 'data', evidence: { path: 'packages/api/package.json', line: 7 } },
      { name: 'node-postgres', version: '~8.11.0', kind: 'data', evidence: { path: 'packages/api/package.json', line: 8 } },
      { name: 'Vitest', version: '^1.0.0', kind: 'test', evidence: { path: 'packages/api/package.json', line: 10 } },
    ]);
    expect(data.runtimes).toEqual([{ runtime: 'node', declared: '18', endOfLife: true, evidence: { path: 'packages/api/Dockerfile', line: 1, note: 'base image' } }]);
    expect(partial).toBe(false);
  });

  it('dependencies: counts, unpinned ranges, and states what it cannot know offline', async () => {
    const root = await materialiseMonorepo();
    const result = await collectDependencies(await context(root, 'packages/api'));
    expect(result.data).toEqual({
      manifests: [{ manifest: 'packages/api/package.json', ecosystem: 'npm', direct: 3, development: 2, unpinned: 3 }],
      lockfiles: [], totalDirect: 5, missingLockfile: false,
    });
    expect(result.notAssessed).toEqual([{ what: 'dependency age, end of life, vulnerabilities and licences', reason: 'needs a package registry; this assessment makes no network requests' }]);

    const standalone = await collectDependencies(await context(root, 'packages/api', 'nested-repository'));
    expect(standalone.data.missingLockfile).toBe(true);
  });

  it('delivery, documentation and tests', async () => {
    const root = await materialiseMonorepo();
    const api = await context(root, 'packages/api');
    expect((await collectDelivery(api)).data).toMatchObject({
      dockerfiles: ['packages/api/Dockerfile'], compose: ['packages/api/docker-compose.yml'], ci: [], containerised: true, orchestrated: false,
    });
    expect((await collectTests(api)).data).toEqual({ testFiles: 1, sourceFiles: 1, ratio: 1, frameworks: ['Vitest'], coverageConfigured: true });
    expect((await collectDocumentation(api)).data.gaps).toEqual([
      'No README: nothing states what this unit is or how to run it.', 'No docs directory.',
      'No architecture decision records: why the system is built this way is not written down.',
      'No deployment or operations documentation.', 'No changelog.',
    ]);

    const rootContext = await context(root, '.', 'root', ['packages/api', 'packages/web']);
    expect((await collectDelivery(rootContext)).data.ci).toEqual(['.github/workflows/ci.yml']);
    expect((await collectDocumentation(rootContext)).data).toMatchObject({ readme: 'README.md', docsFiles: 2, adrs: 1, gaps: ['No changelog.'] });
  });

  it('datastores: static schema from SQL and Prisma, compose services, and setting names without their values', async () => {
    const result = await collectDatastores(await context(await materialiseMonorepo(), 'packages/api'));

    expect(result.data.tables.map(table => [table.name, table.source, table.columns.length, table.evidence])).toEqual([
      ['audit_log', 'sql', 4, { path: 'packages/api/db/migrations/001_init.sql', line: 8 }],
      ['customers', 'sql', 3, { path: 'packages/api/db/migrations/001_init.sql', line: 2 }],
      ['Order', 'prisma', 3, { path: 'packages/api/prisma/schema.prisma', line: 15 }],
    ]);
    expect(result.data.services.map(service => [service.engine, service.image, service.evidence.line])).toEqual([['postgresql', 'postgres:15', 5], ['redis', 'redis:7', 7]]);
    expect(result.data.connectionSettings).toEqual([
      { key: 'DATABASE_URL', evidence: { path: 'packages/api/.env.example', line: 2, note: 'setting name only; the value was not recorded' } },
      { key: 'REDIS_HOST', evidence: { path: 'packages/api/.env.example', line: 3, note: 'setting name only; the value was not recorded' } },
    ]);
    expect(result.data).toMatchObject({ migrationFiles: 1, clients: ['Prisma', 'node-postgres'], engines: ['postgresql', 'redis'] });
    expect(JSON.stringify(result)).not.toContain(FIXTURE_SECRET);
    expect(JSON.stringify(result)).not.toContain('tok_fixture');
  });
});

describe('collectors at the edges', () => {
  it('report an empty unit as empty, not as a failure', async () => {
    const root = await temporaryDirectory();
    const empty = await context(root, '.', 'root');
    expect((await collectStack(empty)).data).toMatchObject({ files: 0, sourceLines: 0, languages: [], deployable: false });
    expect((await collectTests(empty)).data).toMatchObject({ testFiles: 0, ratio: 0 });
    expect((await collectDatastores(empty)).data.tables).toEqual([]);
    expect((await collectDependencies(empty)).data).toMatchObject({ totalDirect: 0, missingLockfile: false });
  });

  it('record a malformed manifest and an oversized schema file as gaps and mark the evidence partial', async () => {
    const root = await temporaryDirectory();
    await writeFile(path.join(root, 'package.json'), '{ "dependencies": ');
    await mkdir(path.join(root, 'db'));
    await writeFile(path.join(root, 'db', 'dump.sql'), `CREATE TABLE t (id int);\n${'-- padding\n'.repeat(200)}`);
    const files = await walkUnit({ root, limits: { maxReadBytes: 512 } });
    const input = { unit: unit('.', 'root'), files };

    const stack = await collectStack(input);
    expect(stack.partial).toBe(true);
    expect(stack.notAssessed).toContainEqual({ what: 'package.json', reason: 'manifest could not be parsed' });

    const datastores = await collectDatastores(input);
    expect(datastores.partial).toBe(true);
    expect(datastores.data.tables).toEqual([]);
    expect(datastores.notAssessed).toContainEqual({ what: 'db/dump.sql', reason: 'schema file is too large or unreadable' });
  });

  it('marks a deprecated unit and reads Python, Go, Ruby and Rust manifests', async () => {
    const legacy = await collectStack(await context(await materialiseMonorepo(), 'tools/legacy', 'nested-repository'));
    expect(legacy.data).toMatchObject({ deprecated: true, deployable: false, sourceLines: 8 });
    expect(legacy.data.runtimes).toEqual([{ runtime: 'python', declared: '3.8', endOfLife: true, evidence: { path: 'tools/legacy/.python-version', line: 1 } }]);

    const root = await temporaryDirectory();
    await writeFile(path.join(root, 'requirements.txt'), 'Django==4.2\npsycopg2>=2.9\n# comment\n-r other.txt\n');
    await writeFile(path.join(root, 'go.mod'), 'module example.com/app\n\ngo 1.21\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n)\n');
    await writeFile(path.join(root, 'Gemfile'), 'source "https://rubygems.org"\nruby "3.1.2"\ngem "rails", "7.1.0"\n');
    await writeFile(path.join(root, 'Cargo.toml'), '[package]\nname = "x"\n\n[dependencies]\naxum = "0.7"\nsqlx = { version = "0.8" }\n');
    const stack = await collectStack(await context(root, '.', 'root'));
    expect(stack.data.frameworks.map(framework => `${framework.name} ${framework.version}`).sort())
      .toEqual(['Axum 0.7', 'Django ==4.2', 'Gin v1.9.1', 'Ruby on Rails 7.1.0', 'SQLx 0.8', 'psycopg2 >=2.9']);
    expect(stack.data.runtimes.map(runtime => [runtime.runtime, runtime.declared, runtime.endOfLife]).sort())
      .toEqual([['go', '1.21', true], ['ruby', '3.1.2', true]]);
    expect((await collectDependencies(await context(root, '.', 'root'))).data.manifests.find(manifest => manifest.ecosystem === 'python'))
      .toMatchObject({ direct: 2, unpinned: 1 });
  });
});

describe('helpers', () => {
  it('classifies test files across ecosystems', () => {
    for (const file of ['src/a.test.ts', 'tests/unit/a.py', 'pkg/a_test.go', 'spec/models/user_spec.rb', 'src/test/java/AppTest.java', 'app/test_views.py']) expect(isTestFile(file), file).toBe(true);
    for (const file of ['src/a.ts', 'src/contest.ts', 'app/latest.py', 'cmd/main.go']) expect(isTestFile(file), file).toBe(false);
  });

  it('compares declared runtime versions against the supported floor and ignores what it cannot parse', () => {
    expect(isPastEndOfLife('node', '18')).toBe(true);
    expect(isPastEndOfLife('node', '>=20.10')).toBe(true);
    expect(isPastEndOfLife('node', '22.4.0')).toBe(false);
    expect(isPastEndOfLife('python', '3.11')).toBe(false);
    expect(isPastEndOfLife('python', '>=3.9,<4')).toBe(true);
    expect(isPastEndOfLife('node', 'lts/*')).toBe(false);
    expect(isPastEndOfLife('cobol', '85')).toBe(false);
  });
});
