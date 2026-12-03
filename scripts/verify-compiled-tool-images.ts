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
import { createRequire } from 'node:module';
import sharp from 'sharp';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const storeModule = path.join(repoRoot, 'src', 'core', 'ToolImageStore.ts');

const imageManagerModule = path.join(repoRoot, 'src', 'core', 'ImageManager.ts');
const sharpEntry = createRequire(import.meta.url).resolve('sharp');

const harness = `
import fs from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { ToolImageStore } from ${JSON.stringify(storeModule)};
import { ImageManager } from ${JSON.stringify(imageManagerModule)};

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width, height, level = 6) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((1 + width * 3) * height, 0x40);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    if (y >= height / 2) raw.fill(0xb0, row + 1, row + 1 + width * 3);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

const workspace = process.argv[2];
const dir = path.join(workspace, '.autohand', 'test-evidence', 'run-compiled');
await fs.mkdir(dir, { recursive: true });
await fs.writeFile(path.join(dir, 'frame-001.png'), png(1280, 800));
await fs.writeFile(path.join(dir, 'frame-002.png'), png(2560, 1600));
let sharpLoads = true;
try { await import(${JSON.stringify(sharpEntry)}); } catch { sharpLoads = false; }
const store = new ToolImageStore(workspace);
const message = { role: 'tool', name: 'browser_screenshot', tool_call_id: 'call-1', content: 'saved' };
const single = await store.attach(message, [path.join(dir, 'frame-001.png')]);
const mixed = await store.attach({ ...message, tool_call_id: 'call-2' }, [path.join(dir, 'frame-001.png'), path.join(dir, 'frame-002.png')]);
// Desktop browser tools also deliver inline MCP image content.
const frame = await fs.readFile(path.join(dir, 'frame-002.png'));
const registered = await store.register([{ mimeType: 'image/png', data: frame.toString('base64') }]);
if (registered.error) throw new Error(registered.error);
const inline = { ...message, tool_call_id: 'inline' };
const attached = await store.attachRegistered(inline, registered.refs);
if (attached.attached !== 1) throw new Error(attached.error || 'Inline screenshot missing');
const prepared = store.prepare([inline]);
const imagePart = prepared.flatMap(item => Array.isArray(item.content) ? item.content : [])
  .find(part => part.type === 'image_url');
const url = imagePart?.image_url.url;
if (!url?.startsWith('data:image/')) throw new Error('No model-visible inline image');
await fs.writeFile(path.join(workspace, 'model-image'), Buffer.from(url.split(',')[1], 'base64'));
// RPC prompt attachments take a separate path through ImageManager.
const manager = new ImageManager();
const promptFrame = png(1600, 1000, 0);
manager.add(promptFrame, 'image/png', 'browser-proof.png');
const [promptPart] = await manager.toOpenAIFormat();
if (promptPart?.type !== 'image_url') throw new Error('Oversized RPC attachment was dropped');
const [promptType, encoded] = promptPart.image_url.url.split(',');
const promptBytes = Buffer.from(encoded, 'base64');
if (promptType !== 'data:image/jpeg;base64' || promptBytes.length > 3.75 * 1024 * 1024) {
  throw new Error('Incorrect MIME type or size for resized RPC attachment');
}
await fs.writeFile(path.join(workspace, 'prompt-image'), promptBytes);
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
    const run = spawnSync(binary, [await fs.realpath(workspace)], { cwd: workspace, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8' });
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
    // Decode outside the standalone runtime so an encoder bug cannot validate itself.
    for (const filename of ['model-image', 'prompt-image']) {
      const { data, info } = await sharp(path.join(workspace, filename)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.width !== 1600 || info.height !== 1000 || info.channels !== 3) {
        throw new Error(`Unexpected model-visible screenshot dimensions: ${JSON.stringify(info)}`);
      }
      for (const [y, expected] of [[250, 0x40], [750, 0xb0]]) {
        const offset = (y * info.width + 800) * info.channels;
        if (data.subarray(offset, offset + 3).some(channel => Math.abs(channel - expected) > 2)) {
          throw new Error(`Model-visible screenshot has incorrect pixel values at row ${y}`);
        }
      }
    }
    console.log(`OK: compiled binary attaches screenshots (sharp ${report.sharpLoads ? 'loaded' : 'unavailable'}).`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

await main();
