/** @license Apache-2.0 */
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'migrations');

/** The secret in the fixture's `.env.example`; it must never reach evidence, reports or output. */
export const FIXTURE_SECRET = 'hunter2-fixture-secret';

const created: string[] = [];

export async function temporaryDirectory(prefix = 'autohand-migrations-'): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  created.push(directory);
  return directory;
}

export async function cleanupFixtures(): Promise<void> {
  for (const directory of created.splice(0)) await rm(directory, { recursive: true, force: true });
}

/**
 * Copies the monorepo fixture and adds what cannot be checked in: git
 * metadata (root and a nested repository), ignored files and `node_modules`.
 */
export async function materialiseMonorepo(): Promise<string> {
  const root = path.join(await temporaryDirectory(), 'shop');
  await cp(path.join(FIXTURES, 'monorepo'), root, { recursive: true });
  await mkdir(path.join(root, '.git'));
  await writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await mkdir(path.join(root, 'tools', 'legacy', '.git'));
  await writeFile(path.join(root, 'tools', 'legacy', '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(root, '.gitignore'), 'ignored-by-root/\n*.log\n');
  await mkdir(path.join(root, 'ignored-by-root'));
  await writeFile(path.join(root, 'ignored-by-root', 'hidden.ts'), 'export const hidden = 1;\n');
  await writeFile(path.join(root, 'debug.log'), 'noise\n');
  await mkdir(path.join(root, 'packages', 'api', 'node_modules', 'leftpad'), { recursive: true });
  await writeFile(path.join(root, 'packages', 'api', 'node_modules', 'leftpad', 'index.js'), 'module.exports = () => 1;\n');
  return root;
}
