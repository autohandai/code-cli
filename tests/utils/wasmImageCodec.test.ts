/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { WASM_IMAGE_CODECS } from '../../src/generated/wasmImageCodecs.js';
import { MAX_INPUT_MEGAPIXELS, shrinkImage } from '../../src/utils/wasmImageCodec.js';

const require = createRequire(import.meta.url);

function gradient(width: number, height: number, channels: 3 | 4): Buffer {
  const pixels = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      pixels[offset] = x & 0xff;
      pixels[offset + 1] = y & 0xff;
      pixels[offset + 2] = (x + y) & 0xff;
      if (channels === 4) pixels[offset + 3] = x < width / 2 ? 0 : 255;
    }
  }
  return pixels;
}

function rawImage(width: number, height: number, channels: 3 | 4) {
  return sharp(gradient(width, height, channels), { raw: { width, height, channels } });
}

let retinaPng: Buffer;
let retinaJpeg: Buffer;
let retinaWebp: Buffer;

beforeAll(async () => {
  retinaPng = await rawImage(2560, 1600, 4).png().toBuffer();
  retinaJpeg = await rawImage(2560, 1600, 3).jpeg({ quality: 90 }).toBuffer();
  retinaWebp = await rawImage(2560, 1600, 3).webp({ quality: 90 }).toBuffer();
});

describe('shrinkImage (WebAssembly codec)', () => {
  it('shrinks a 2560x1600 Retina PNG to fit 1600 as PNG and keeps transparency', async () => {
    const result = await shrinkImage(retinaPng, { maxSide: 1600 });

    expect(result.mimeType).toBe('image/png');
    const metadata = await sharp(result.data).metadata();
    expect(metadata.format).toBe('png');
    expect([metadata.width, metadata.height]).toEqual([1600, 1000]);
    expect(metadata.hasAlpha).toBe(true);

    const { data, info } = await sharp(result.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const alphaAt = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3];
    expect(alphaAt(10, 500)).toBe(0);
    expect(alphaAt(1590, 500)).toBe(255);
  });

  it('shrinks a 2560x1600 JPEG to fit 1600 as JPEG', async () => {
    const result = await shrinkImage(retinaJpeg, { maxSide: 1600 });

    expect(result.mimeType).toBe('image/jpeg');
    const metadata = await sharp(result.data).metadata();
    expect(metadata.format).toBe('jpeg');
    expect([metadata.width, metadata.height]).toEqual([1600, 1000]);
  });

  it('shrinks a WebP to a JPEG that fits the bound', async () => {
    const result = await shrinkImage(retinaWebp, { maxSide: 1600 });

    expect(result.mimeType).toBe('image/jpeg');
    const metadata = await sharp(result.data).metadata();
    expect(metadata.format).toBe('jpeg');
    expect([metadata.width, metadata.height]).toEqual([1600, 1000]);
  });

  it('keeps a transparent WebP as PNG so the alpha channel survives', async () => {
    const transparentWebp = await rawImage(2000, 1000, 4).webp({ lossless: true }).toBuffer();

    const result = await shrinkImage(transparentWebp, { maxSide: 1000 });

    expect(result.mimeType).toBe('image/png');
    const metadata = await sharp(result.data).metadata();
    expect([metadata.format, metadata.width, metadata.height, metadata.hasAlpha]).toEqual(['png', 1000, 500, true]);
  });

  it('encodes an opaque PNG screenshot as JPEG, because the embedded PNG encoder cannot compress', async () => {
    const screenshot = await rawImage(2560, 1600, 3).png().toBuffer();

    const result = await shrinkImage(screenshot, { maxSide: 1600 });

    expect(result.mimeType).toBe('image/jpeg');
    const metadata = await sharp(result.data).metadata();
    expect([metadata.format, metadata.width, metadata.height]).toEqual(['jpeg', 1600, 1000]);
  });

  it.each([
    ['an opaque PNG', () => rawImage(2560, 1600, 3).png().toBuffer()],
    ['a transparent PNG, flattened onto white', () => rawImage(2560, 1600, 4).png().toBuffer()],
  ])('fits %s within maxBytes as JPEG', async (_name, make) => {
    const maxBytes = 300 * 1024;

    const result = await shrinkImage(await make(), { maxSide: 1600, maxBytes });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.data.length).toBeLessThanOrEqual(maxBytes);
    const metadata = await sharp(result.data).metadata();
    expect([metadata.width, metadata.height, metadata.hasAlpha]).toEqual([1600, 1000, false]);
  });

  it('refuses a byte budget no quality step can meet', async () => {
    await expect(shrinkImage(retinaJpeg, { maxSide: 1600, maxBytes: 200 })).rejects.toThrow(/within 200 bytes/u);
  });

  it('fits portrait images by their height', async () => {
    const portrait = await rawImage(1200, 3000, 3).png().toBuffer();

    const result = await shrinkImage(portrait, { maxSide: 1500 });

    const metadata = await sharp(result.data).metadata();
    expect([metadata.width, metadata.height]).toEqual([600, 1500]);
  });

  it('never upscales an image that already fits', async () => {
    const small = await rawImage(320, 200, 4).png().toBuffer();

    const result = await shrinkImage(small, { maxSide: 1600 });

    expect(result.mimeType).toBe('image/png');
    const metadata = await sharp(result.data).metadata();
    expect([metadata.width, metadata.height]).toEqual([320, 200]);
  });

  it(`refuses inputs over ${MAX_INPUT_MEGAPIXELS} megapixels before decoding them`, async () => {
    const huge = await sharp({
      create: { width: 8000, height: 6000, channels: 3, background: '#336699' },
    }).png().toBuffer();

    await expect(shrinkImage(huge, { maxSide: 1600 })).rejects.toThrow(
      /8000x6000 is 48\.0 megapixels; the limit is 40 megapixels/,
    );
  });

  it('honours an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(shrinkImage(retinaPng, { maxSide: 1600, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stops between codec stages when the signal aborts in flight', async () => {
    const controller = new AbortController();
    const pending = shrinkImage(retinaPng, { maxSide: 1600, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects a corrupt PNG with a clear error', async () => {
    const corrupt = Buffer.concat([retinaPng.subarray(0, 33), Buffer.alloc(512, 0x5a)]);

    await expect(shrinkImage(corrupt, { maxSide: 1600 })).rejects.toThrow(/Could not decode the PNG image/);
  });

  it('rejects a truncated JPEG with a clear error', async () => {
    await expect(shrinkImage(retinaJpeg.subarray(0, 64), { maxSide: 1600 }))
      .rejects.toThrow(/Could not (decode|read the dimensions of) the JPEG image/);
  });

  it('rejects a JPEG with a valid header but corrupt scan data, and keeps decoding afterwards', async () => {
    const startOfScan = retinaJpeg.indexOf(Buffer.from([0xff, 0xda]));
    const corrupt = Buffer.concat([retinaJpeg.subarray(0, startOfScan), Buffer.from([0xff, 0xd9])]);

    await expect(shrinkImage(corrupt, { maxSide: 1600 })).rejects.toThrow(/Could not decode the JPEG image/);

    const recovered = await shrinkImage(retinaJpeg, { maxSide: 800 });
    const metadata = await sharp(recovered.data).metadata();
    expect([metadata.width, metadata.height]).toEqual([800, 500]);
  });

  it('rejects bytes that are not a supported image format', async () => {
    await expect(shrinkImage(Buffer.from('definitely not an image'), { maxSide: 1600 }))
      .rejects.toThrow(/Unsupported image format; expected PNG, JPEG or WebP/);
    await expect(shrinkImage(Buffer.from('GIF89a\x01\x00\x01\x00'), { maxSide: 1600 }))
      .rejects.toThrow(/GIF images cannot be resized/);
  });

  it('rejects a maxSide that is not a positive integer', async () => {
    for (const maxSide of [0, -5, 1.5, Number.NaN]) {
      await expect(shrinkImage(retinaPng, { maxSide })).rejects.toThrow(/maxSide must be a positive integer/);
    }
  });
});

describe('generated WebAssembly codec module', () => {
  it('embeds byte-identical copies of the pinned @jsquash wasm files', async () => {
    for (const codec of Object.values(WASM_IMAGE_CODECS)) {
      const expected = await readFile(require.resolve(codec.source));
      const embedded = brotliDecompressSync(Buffer.from(codec.brotliBase64, 'base64'));
      expect(
        embedded.equals(expected),
        `${codec.source} drifted; run \`bun run embed:wasm-codecs\``,
      ).toBe(true);
    }
  });
});
