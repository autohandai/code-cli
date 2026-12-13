import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('publishes one complete device ID to concurrent CLI processes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'autohand-device-id-'));
  const file = path.join(dir, 'identity');
  const module = new URL('../../src/utils/deviceId.ts', import.meta.url).href;
  const invoke = promisify(execFile);
  try {
    const results = await Promise.all(['getOrCreateDeviceId', 'getOrCreateDeviceIdSync', 'getOrCreateDeviceId'].map(name =>
      invoke(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
        `import { ${name} } from ${JSON.stringify(module)}; console.log(await ${name}(process.argv[1], 'uuid'))`, file])));
    const id = await readFile(file, 'utf8');
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(results.map(result => result.stdout.trim())).toEqual([id, id, id]);
    expect(await readdir(dir)).toEqual(['identity']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
