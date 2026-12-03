/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Proves issue #772 in a real `bun build --compile` binary, where sharp's native module cannot
 * load: a 1280×800 PNG screenshot must attach unchanged, and a 2560×1600 one must be resized by
 * the embedded WebAssembly codec and attach too.
 *
 *   bun scripts/verify-compiled-tool-images.ts
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const storeModule = path.join(repoRoot, 'src', 'core', 'ToolImageStore.ts');

const harness = `
import fs from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { ToolImageStore } from ${JSON.stringify(storeModule)};

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((1 + width * 3) * height, 0x40);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const workspace = process.argv[2];
const dir = path.join(workspace, '.autohand', 'test-evidence', 'run-compiled');
await fs.mkdir(dir, { recursive: true });
await fs.writeFile(path.join(dir, 'frame-001.png'), png(1280, 800));
await fs.writeFile(path.join(dir, 'frame-002.png'), png(2560, 1600));
let sharpLoads = true;
try { await import('sharp'); } catch { sharpLoads = false; }
const store = new ToolImageStore(workspace);
const message = { role: 'tool', name: 'browser_screenshot', tool_call_id: 'call-1', content: 'saved' };
const single = await store.attach(message, [path.join(dir, 'frame-001.png')]);
const mixed = await store.attach({ ...message, tool_call_id: 'call-2' }, [path.join(dir, 'frame-001.png'), path.join(dir, 'frame-002.png')]);
console.log(JSON.stringify({ sharpLoads, single, mixed }));
`;

async function main(): Promise<void> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-compiled-images-'));
  try {
    const entry = path.join(work, 'harness.ts');
    const binary = path.join(work, process.platform === 'win32' ? 'harness.exe' : 'harness');
    await fs.writeFile(entry, harness);
    const build = spawnSync('bun', ['build', entry, '--compile', '--outfile', binary], { cwd: repoRoot, encoding: 'utf8' });
    if (build.status !== 0) throw new Error(`bun build --compile failed:\n${build.stderr || build.stdout}`);
    if (process.platform === 'darwin') {
      // Recent macOS kills freshly compiled bun binaries until they carry a valid ad-hoc signature.
      const sign = spawnSync('codesign', ['--force', '--sign', '-', binary], { encoding: 'utf8' });
      if (sign.status !== 0) throw new Error(`codesign failed:\n${sign.stderr}`);
    }

    const workspace = path.join(work, 'workspace');
    await fs.mkdir(workspace);
    const run = spawnSync(binary, [await fs.realpath(workspace)], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`Compiled harness exited ${run.status}:\n${run.stderr}`);
    const report = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as {
      sharpLoads: boolean;
      single: { attached: number; error?: string };
      mixed: { attached: number; error?: string };
    };
    console.log(JSON.stringify(report, null, 2));

    const failures = [
      report.single.attached === 1 && report.single.error === undefined ? '' : 'the 1280×800 screenshot did not attach',
      report.mixed.attached === 2 && report.mixed.error === undefined ? '' : 'the 2560×1600 screenshot was not resized and attached alongside the 1280×800 one',
      report.sharpLoads ? 'sharp loaded, so this run did not exercise the compiled-binary path' : '',
    ].filter(Boolean);
    if (failures.length > 0) throw new Error(failures.join('; '));
    console.log(`OK: compiled binary attaches screenshots (sharp ${report.sharpLoads ? 'loaded' : 'unavailable'}).`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

await main();
