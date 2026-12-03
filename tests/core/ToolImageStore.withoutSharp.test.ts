/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentPart, LLMMessage, MultimodalMessage } from '../../src/types.js';

// Issue #772: release binaries are built with `bun build --compile`, which cannot load
// sharp's native module. Every import of sharp in this file fails exactly like it does there.
const sharpState = vi.hoisted(() => ({ imports: 0 }));
vi.mock('sharp', () => {
  sharpState.imports++;
  throw new Error('Could not load the "sharp" module using the darwin-arm64 runtime');
});

const { ToolImageStore } = await import('../../src/core/ToolImageStore.js');
const { readImageHeader } = await import('../../src/utils/imageHeader.js');

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encodes an RGB PNG without sharp, the way a browser screenshot arrives on disk. */
function encodePng(width: number, height: number, pixels: 'gradient' | 'noise' = 'gradient'): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rowLength = 1 + width * 3;
  const raw = pixels === 'noise' ? randomBytes(rowLength * height) : Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowLength] = 0;
    if (pixels === 'gradient') {
      for (let x = 0; x < width; x++) raw.set([x % 256, y % 256, 128], y * rowLength + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: pixels === 'noise' ? 0 : 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function images(messages: readonly MultimodalMessage[]): string[] {
  return messages
    .flatMap(message => typeof message.content === 'string' ? [] : message.content)
    .flatMap((part: ContentPart) => part.type === 'image_url' ? [part.image_url.url] : []);
}

function toolResult(id = 'browser-screenshot', name = 'mcp__autohand__browser_screenshot'): LLMMessage {
  return { role: 'tool', name, tool_call_id: id, content: 'Saved screenshot.' };
}

describe('ToolImageStore when sharp cannot load (issue #772)', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    sharpState.imports = 0;
    workspaceRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-tool-images-nosharp-')));
  });

  afterEach(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  async function frame(index: number, bytes: Buffer): Promise<string> {
    const file = path.join(workspaceRoot, '.autohand', 'test-evidence', 'run-nosharp', `frame-${String(index).padStart(3, '0')}.png`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
    return file;
  }

  it('attaches a real 1280×800 PNG screenshot byte for byte without loading sharp', async () => {
    const screenshot = encodePng(1280, 800);
    const store = new ToolImageStore(workspaceRoot);
    const result = toolResult();

    expect(await store.attach(result, [await frame(1, screenshot)])).toEqual({ attached: 1 });

    expect(images(store.prepare([result]))).toEqual([`data:image/png;base64,${screenshot.toString('base64')}`]);
    expect(sharpState.imports).toBe(0);
  });

  it('registers inline screenshots in their original format without loading sharp', async () => {
    const png = encodePng(1280, 800);
    const store = new ToolImageStore(workspaceRoot);
    const registration = await store.register([{ data: png.toString('base64'), mimeType: 'image/png', label: 'Browser screenshot' }]);
    const result = toolResult();

    expect(registration.error).toBeUndefined();
    expect(await store.attachRegistered(result, registration.refs)).toEqual({ attached: 1 });
    expect(images(store.prepare([result]))).toEqual([`data:image/png;base64,${png.toString('base64')}`]);
    expect(sharpState.imports).toBe(0);
  });

  it('resizes a Retina screenshot with the embedded codec when sharp cannot load', async () => {
    const store = new ToolImageStore(workspaceRoot);
    const result = toolResult();
    const small = await frame(1, encodePng(1280, 800));
    const large = await frame(2, encodePng(2560, 1600));

    const outcome = await store.attach(result, [small, large]);

    expect(outcome).toEqual({ attached: 2 });
    const [original, resized] = images(store.prepare([result]));
    expect(original).toBe(`data:image/png;base64,${encodePng(1280, 800).toString('base64')}`);
    const header = readImageHeader(Buffer.from(resized!.slice(resized!.indexOf(',') + 1), 'base64'));
    expect(header).toEqual({ mimeType: 'image/jpeg', width: 1600, height: 1000 });
    expect(resized!.startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('registers an oversized inline image resized by the embedded codec', async () => {
    const store = new ToolImageStore(workspaceRoot);
    const registration = await store.register([
      { data: encodePng(2560, 1600).toString('base64'), mimeType: 'image/png', label: 'Full page' },
      { data: encodePng(800, 600).toString('base64'), mimeType: 'image/png', label: 'Viewport' },
    ]);

    expect(registration.error).toBeUndefined();
    expect(registration.refs).toHaveLength(2);
  });

  it('reduces a Computer Use screenshot to its payload budget with the embedded codec', async () => {
    const store = new ToolImageStore(workspaceRoot);
    const noisy = encodePng(1280, 800, 'noise');
    const registration = await store.register([{ data: noisy.toString('base64'), mimeType: 'image/png', label: 'Window' }]);
    expect(registration.refs).toHaveLength(1);
    const result = toolResult('cu-1', 'mcp__autohand-computer-use__get_window_state');

    const outcome = await store.attachRegistered(result, registration.refs);

    expect(outcome).toEqual({ attached: 1 });
    const [url] = images(store.prepare([result]));
    expect(url!.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(Buffer.byteLength(url!, 'utf8')).toBeLessThanOrEqual(512 * 1024);
  });

  it('rejects a truncated screenshot as unreadable instead of sending broken bytes', async () => {
    const store = new ToolImageStore(workspaceRoot);
    const screenshot = encodePng(1280, 800);

    const outcome = await store.attach(toolResult(), [await frame(1, screenshot.subarray(0, screenshot.length - 20))]);

    expect(outcome).toMatchObject({ attached: 0, error: expect.stringContaining('not a readable PNG') });
    expect(sharpState.imports).toBe(0);
  });
});

describe('ToolImageStore image shrink seam', () => {
  let workspaceRoot: string;

  beforeEach(async () => {
    workspaceRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-tool-images-seam-')));
  });

  afterEach(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  it('routes every resize through the injected shrinker and attaches its validated output', async () => {
    const shrunk = encodePng(1600, 1000);
    const shrinkImage = vi.fn(async () => ({ data: shrunk, mimeType: 'image/png' as const }));
    const store = new ToolImageStore(workspaceRoot, { shrinkImage });
    const registration = await store.register([{ data: encodePng(2560, 1600).toString('base64'), mimeType: 'image/png' }]);
    const result = toolResult();

    expect(registration.error).toBeUndefined();
    expect(shrinkImage).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ maxSide: 1600 }));
    expect(await store.attachRegistered(result, registration.refs)).toEqual({ attached: 1 });
    expect(images(store.prepare([result]))).toEqual([`data:image/png;base64,${shrunk.toString('base64')}`]);
  });

  it('refuses shrinker output that is still too large or is not a readable image', async () => {
    for (const data of [encodePng(2000, 1000), Buffer.from('not an image')]) {
      const store = new ToolImageStore(workspaceRoot, { shrinkImage: async () => ({ data, mimeType: 'image/png' }) });
      const registration = await store.register([{ data: encodePng(2560, 1600).toString('base64'), mimeType: 'image/png', label: 'Wide' }]);
      expect(registration).toEqual({
        refs: [],
        error: 'Image Wide is 2560×1600; it could not be resized to 1600px in this build, so it was not attached.',
      });
    }
  });

  it('keeps any shrinker failure a tool-level note so it can never fail the turn', async () => {
    const failures: Array<() => Promise<never>> = [
      async () => { throw new Error('Could not load the "sharp" module using the darwin-arm64 runtime'); },
      // A codec may throw anything, not only Error instances.
      async () => { throw 'wasm trap'; },
      () => new Promise<never>((_resolve, reject) => queueMicrotask(() => reject(undefined))),
    ];
    for (const failure of failures) {
      const store = new ToolImageStore(workspaceRoot, { shrinkImage: failure });
      const file = path.join(workspaceRoot, '.autohand', 'test-evidence', 'run-seam', 'frame-001.png');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, encodePng(1700, 900));

      await expect(store.attach(toolResult(), [file])).resolves.toEqual({
        attached: 0,
        error: 'Image .autohand/test-evidence/run-seam/frame-001.png is 1700×900; it could not be resized to 1600px in this build, so it was not attached.',
      });
      await expect(store.register([{ data: encodePng(1700, 900).toString('base64'), mimeType: 'image/png', label: 'Inline' }]))
        .resolves.toMatchObject({ refs: [], error: expect.stringContaining('Image Inline is 1700×900') });
    }
  });

  it('reports cancellation rather than a resize note when the shrinker is aborted', async () => {
    const controller = new AbortController();
    const store = new ToolImageStore(workspaceRoot, {
      shrinkImage: async (_input, { signal }) => {
        controller.abort();
        signal?.throwIfAborted();
        throw new Error('unreachable');
      },
    });

    await expect(store.register([{ data: encodePng(1700, 900).toString('base64'), mimeType: 'image/png' }], controller.signal))
      .resolves.toEqual({ refs: [], error: 'Tool image registration was cancelled.' });
  });
});
