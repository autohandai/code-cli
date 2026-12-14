/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { shrinkImage } from '../../src/utils/imageShrink.js';

async function createSolidPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 64, g: 128, b: 192, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe('shrinkImage', () => {
  it('resizes an oversized image to fit within maxSide as PNG when maxBytes is omitted', async () => {
    const input = await createSolidPng(400, 200);
    const result = await shrinkImage(input, { maxSide: 100 });

    expect(result.mimeType).toBe('image/png');
    const meta = await sharp(result.data).metadata();
    expect(meta.width).toBe(100);
    expect(meta.height).toBe(50);
  });

  it('does not enlarge images already smaller than maxSide', async () => {
    const input = await createSolidPng(40, 20);
    const result = await shrinkImage(input, { maxSide: 200 });

    expect(result.mimeType).toBe('image/png');
    const meta = await sharp(result.data).metadata();
    expect(meta.width).toBe(40);
    expect(meta.height).toBe(20);
  });

  it('encodes as JPEG within maxBytes when a byte budget is specified', async () => {
    const input = await createSolidPng(300, 300);
    const result = await shrinkImage(input, { maxSide: 150, maxBytes: 10_000 });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.data.length).toBeLessThanOrEqual(10_000);
  });

  it('throws when the image cannot fit within an impossibly small byte budget', async () => {
    const input = await createSolidPng(100, 100);
    await expect(shrinkImage(input, { maxSide: 100, maxBytes: 10 })).rejects.toThrow(
      'Image cannot be encoded within 10 bytes.',
    );
  });

  it('rejects immediately when passed an already-aborted AbortSignal', async () => {
    const input = await createSolidPng(64, 64);
    const controller = new AbortController();
    controller.abort(new Error('cancelled-by-test'));

    await expect(
      shrinkImage(input, { maxSide: 32, signal: controller.signal }),
    ).rejects.toThrow('cancelled-by-test');
  });
});
