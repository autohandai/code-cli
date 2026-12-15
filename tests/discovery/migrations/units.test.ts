/** @license Apache-2.0 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverUnits, MAX_UNITS } from '../../../src/discovery/migrations/units.js';
import { cleanupFixtures, materialiseMonorepo, temporaryDirectory } from './fixture.js';

afterEach(cleanupFixtures);

describe('discoverUnits', () => {
  it('finds the root, workspace packages and a nested repository, and keeps each unit out of its parent', async () => {
    const root = await materialiseMonorepo();
    const { units, notAssessed } = await discoverUnits(root);

    expect(units.map(unit => [unit.id, unit.kind, unit.path])).toEqual([
      ['root', 'root', '.'],
      ['packages-api', 'workspace-package', 'packages/api'],
      ['packages-web', 'workspace-package', 'packages/web'],
      ['tools-legacy', 'nested-repository', 'tools/legacy'],
    ]);
    expect(units[0]!.name).toBe('shop');
    expect(units[0]!.excludes).toEqual(['packages/api', 'packages/web', 'tools/legacy']);
    expect(units[1]!.evidence).toEqual([{ path: 'package.json', note: 'workspace pattern "packages/*"' }]);
    expect(notAssessed).toEqual([]);
  });

  it('treats an empty directory with no git metadata as a single root unit', async () => {
    const root = await temporaryDirectory();
    const { units } = await discoverUnits(root);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ id: 'root', kind: 'root', path: '.', excludes: [] });
  });

  it('reads submodules, reports those not checked out, and never leaves the workspace', async () => {
    const root = await temporaryDirectory();
    await mkdir(path.join(root, 'vendor-lib'));
    await writeFile(path.join(root, '.gitmodules'), [
      '[submodule "lib"]', '\tpath = vendor-lib', '\turl = https://example.invalid/lib.git',
      '[submodule "missing"]', '\tpath = not-cloned', '[submodule "escape"]', '\tpath = ../outside',
    ].join('\n'));
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ workspaces: ['../elsewhere', '/etc', 'apps/**'] }));

    const { units, notAssessed } = await discoverUnits(root);
    expect(units.map(unit => [unit.kind, unit.path])).toEqual([['root', '.'], ['submodule', 'vendor-lib']]);
    expect(units[1]!.evidence).toEqual([{ path: '.gitmodules', line: 2 }]);
    expect(notAssessed).toEqual([
      { what: 'submodule not-cloned', reason: 'declared in .gitmodules but not checked out' },
      { what: 'submodule ../outside', reason: 'declared in .gitmodules but not checked out' },
      { what: 'workspace pattern "apps/**" in package.json', reason: 'only literal paths and "dir/*" patterns are expanded' },
    ]);
  });

  it('reads pnpm, Cargo and Go workspaces and survives a manifest that cannot be parsed', async () => {
    const root = await temporaryDirectory();
    for (const directory of ['apps/a', 'crates/core', 'services/api']) await mkdir(path.join(root, directory), { recursive: true });
    await writeFile(path.join(root, 'package.json'), '{ not json');
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n');
    await writeFile(path.join(root, 'Cargo.toml'), '[workspace]\nmembers = ["crates/core"]\n');
    await writeFile(path.join(root, 'go.work'), 'go 1.26\n\nuse (\n\t./services/api\n)\n');

    const { units, notAssessed } = await discoverUnits(root);
    expect(units.map(unit => unit.path)).toEqual(['.', 'apps/a', 'crates/core', 'services/api']);
    expect(notAssessed).toEqual([{ what: 'workspace packages declared in package.json', reason: 'the file could not be parsed' }]);
  });

  it('caps the number of units and says how many were left out', async () => {
    const root = await temporaryDirectory();
    for (let index = 0; index < MAX_UNITS + 5; index++) await mkdir(path.join(root, 'packages', `p${String(index).padStart(3, '0')}`), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }));

    const { units, notAssessed } = await discoverUnits(root);
    expect(units).toHaveLength(MAX_UNITS);
    expect(notAssessed).toEqual([{ what: '6 further units', reason: `at most ${MAX_UNITS} units are assessed per run` }]);
  });
});
