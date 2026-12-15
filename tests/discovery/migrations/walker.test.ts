/** @license Apache-2.0 */
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { countLines, walkUnit } from '../../../src/discovery/migrations/walker.js';
import { cleanupFixtures, materialiseMonorepo, temporaryDirectory } from './fixture.js';

afterEach(cleanupFixtures);

describe('walkUnit', () => {
  it('honours .gitignore, skips dependency directories and reports nested repositories instead of entering them', async () => {
    const root = await materialiseMonorepo();
    const walked = await walkUnit({ root });
    const paths = walked.files.map(file => file.path);

    expect(paths).toContain('packages/api/src/server.ts');
    expect(paths).not.toContain('debug.log');
    expect(paths.some(file => file.startsWith('ignored-by-root/'))).toBe(false);
    expect(paths.some(file => file.includes('node_modules'))).toBe(false);
    expect(paths.some(file => file.startsWith('.git/'))).toBe(false);
    expect(paths.some(file => file.startsWith('tools/legacy/'))).toBe(false);
    expect(walked.nestedRepositories).toEqual(['tools/legacy']);
    expect(walked.gaps).toEqual([]);
  });

  it('applies a nested .gitignore only below the directory that holds it', async () => {
    const root = await temporaryDirectory();
    await mkdir(path.join(root, 'a'));
    await mkdir(path.join(root, 'b'));
    await writeFile(path.join(root, 'a', '.gitignore'), 'secret.txt\n');
    await writeFile(path.join(root, 'a', 'secret.txt'), 'x');
    await writeFile(path.join(root, 'b', 'secret.txt'), 'x');

    const paths = (await walkUnit({ root })).files.map(file => file.path);
    expect(paths).not.toContain('a/secret.txt');
    expect(paths).toContain('b/secret.txt');
  });

  it('leaves out directories owned by nested units and prefixes evidence paths', async () => {
    const root = await materialiseMonorepo();
    const walked = await walkUnit({ root, excludes: ['packages/api', 'packages/web'] });
    expect(walked.files.some(file => file.path.startsWith('packages/'))).toBe(false);

    const api = await walkUnit({ root: path.join(root, 'packages', 'api'), prefix: 'packages/api' });
    expect(api.ref('package.json')).toBe('packages/api/package.json');
    expect(await api.readText('package.json')).toContain('"express"');
  });

  it('never follows symbolic links, so a link back to an ancestor cannot loop', async () => {
    const root = await temporaryDirectory();
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'index.ts'), 'export {};\n');
    await symlink(root, path.join(root, 'src', 'loop'));
    await symlink(path.join(root, 'src', 'index.ts'), path.join(root, 'alias.ts'));

    const walked = await walkUnit({ root });
    expect(walked.files.map(file => file.path)).toEqual(['src/index.ts']);
  });

  it('counts an enormous file but refuses to read it, and says so', async () => {
    const root = await temporaryDirectory();
    await writeFile(path.join(root, 'big.sql'), 'x'.repeat(4096));
    await writeFile(path.join(root, 'small.sql'), 'select 1;\n');

    const walked = await walkUnit({ root, limits: { maxReadBytes: 1024 } });
    expect(walked.files.map(file => file.path)).toEqual(['big.sql', 'small.sql']);
    expect(await walked.readText('big.sql')).toBeNull();
    expect(await walked.readText('small.sql')).toBe('select 1;\n');
    expect(walked.gaps).toEqual([{ what: '1 large file', reason: 'files over 1024 bytes are counted but not read' }]);
  });

  it('stops at the file cap and the depth cap and records both as gaps', async () => {
    const root = await temporaryDirectory();
    for (let index = 0; index < 6; index++) await writeFile(path.join(root, `file-${index}.ts`), '');
    await mkdir(path.join(root, 'a', 'b', 'c'), { recursive: true });
    await writeFile(path.join(root, 'a', 'b', 'c', 'deep.ts'), '');

    const capped = await walkUnit({ root, limits: { maxFiles: 3 } });
    expect(capped.files).toHaveLength(3);
    expect(capped.gaps.map(gap => gap.what)).toContain('files beyond the scan cap');

    const shallow = await walkUnit({ root, limits: { maxDepth: 1 } });
    expect(shallow.files.map(file => file.path)).not.toContain('a/b/c/deep.ts');
    expect(shallow.gaps.map(gap => gap.what)).toContain('deeply nested directories');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('records an unreadable directory as a gap and keeps going', async () => {
    const root = await temporaryDirectory();
    await mkdir(path.join(root, 'locked'));
    await writeFile(path.join(root, 'readable.ts'), '');
    await chmod(path.join(root, 'locked'), 0o000);
    try {
      const walked = await walkUnit({ root });
      expect(walked.files.map(file => file.path)).toEqual(['readable.ts']);
      expect(walked.gaps).toEqual([{ what: 'locked', reason: 'directory could not be read (EACCES)' }]);
    } finally {
      await chmod(path.join(root, 'locked'), 0o755);
    }
  });

  it('returns nothing for an empty directory and does not read binary files as text', async () => {
    const root = await temporaryDirectory();
    expect((await walkUnit({ root })).files).toEqual([]);
    await writeFile(path.join(root, 'blob.bin'), Buffer.from([0, 1, 2, 0]));
    expect(await (await walkUnit({ root })).readText('blob.bin')).toBeNull();
  });

  it('stops when cancelled', async () => {
    const root = await materialiseMonorepo();
    const controller = new AbortController();
    controller.abort();
    await expect(walkUnit({ root, signal: controller.signal })).rejects.toThrow();
  });
});

describe('countLines', () => {
  it('counts a final line with and without a trailing newline, and an empty file as zero', async () => {
    const root = await temporaryDirectory();
    await writeFile(path.join(root, 'a'), 'one\ntwo\n');
    await writeFile(path.join(root, 'b'), 'one\ntwo');
    await writeFile(path.join(root, 'c'), '');
    expect(await countLines(path.join(root, 'a'))).toBe(2);
    expect(await countLines(path.join(root, 'b'))).toBe(2);
    expect(await countLines(path.join(root, 'c'))).toBe(0);
  });
});
