/** @license Apache-2.0 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('FFF search', () => {
  it.each(['node', 'bun'])('uses the native index for filename and content search under %s', async runtime => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'autohand-fff-'));
    try {
      await writeFile(path.join(workspace, 'cobalt-mountain.ts'), 'export const marker = 42;\n');
      const script = `
        import { FFFSearchProvider } from './src/search/fffSearchProvider.ts';
        const search = await FFFSearchProvider.create(process.argv[1]);
        try {
          console.log(await search.fileSearch({ query: 'cbtmnt' }));
          console.log(await search.grep({ query: 'marker' }));
        } finally {
          search.destroy();
        }
      `;
      const args = runtime === 'node' ? ['--import', 'tsx', '--input-type=module'] : [];
      const output = execFileSync(runtime, [...args, '-e', script, workspace], { encoding: 'utf8', timeout: 20_000 });
      // The fallback requires a substring match. Only FFF matches these nonconsecutive letters.
      expect(output.split('\n')[0]).toBe('cobalt-mountain.ts');
      expect(output).toContain('cobalt-mountain.ts:1: export const marker = 42;');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
