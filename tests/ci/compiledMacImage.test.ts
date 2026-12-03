/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'darwin')('attaches screenshot pixels from the standalone macOS runtime', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const directory = mkdtempSync(path.join(tmpdir(), 'autohand-compiled-image-'));
  try {
    const image = path.join(directory, 'browser-proof.png');
    await sharp({ create: { width: 2400, height: 900, channels: 3, background: '#2850a0' } }).png().toFile(image);
    const entrypoint = path.join(directory, 'probe.ts');
    writeFileSync(entrypoint, `
      import { readFileSync, writeFileSync } from 'node:fs';
      import { ToolImageStore } from ${JSON.stringify(path.join(root, 'src/core/ToolImageStore.ts'))};
      const store = new ToolImageStore(process.cwd());
      const { refs, error } = await store.register([{
        mimeType: 'image/png', data: readFileSync('browser-proof.png').toString('base64')
      }]);
      if (error) throw new Error(error);
      const tool = { role: 'tool', name: 'browser_screenshot', tool_call_id: 'browser-1', content: 'Captured' };
      const result = await store.attachRegistered(tool, refs);
      if (result.attached !== 1) throw new Error(result.error || 'Missing screenshot');
      const assistant = { role: 'assistant', content: '', tool_calls: [{ id: 'browser-1' }] };
      const parts = store.prepare([assistant, tool]).at(-1).content;
      const url = parts.find(part => part.type === 'image_url').image_url.url;
      writeFileSync('model-visible.png', Buffer.from(url.split(',')[1], 'base64'));
    `);
    const executable = path.join(directory, 'probe');
    execFileSync('bun', ['scripts/compile-cli.mjs', 'native', executable, entrypoint], { cwd: root, timeout: 45_000 });
    execFileSync(executable, [], { cwd: directory, env: { PATH: '/usr/bin:/bin', TMPDIR: directory }, timeout: 15_000 });
    const output = readFileSync(path.join(directory, 'model-visible.png'));
    expect(await sharp(output).metadata()).toMatchObject({ format: 'png', width: 1600, height: 600 });
    const pixels = await sharp(output).raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([40, 80, 160]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 75_000);
