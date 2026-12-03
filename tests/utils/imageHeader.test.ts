/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { readImageHeader } from '../../src/utils/imageHeader.js';

function solid(width: number, height: number): sharp.Sharp {
  return sharp({ create: { width, height, channels: 3, background: '#3366ff' } });
}

describe('readImageHeader', () => {
  it('reads PNG dimensions from the IHDR chunk', async () => {
    const png = await solid(1280, 800).png().toBuffer();
    expect(readImageHeader(png)).toEqual({ mimeType: 'image/png', width: 1280, height: 800 });
  });

  it('reads baseline and progressive JPEG dimensions from the frame header', async () => {
    expect(readImageHeader(await solid(321, 123).jpeg().toBuffer()))
      .toEqual({ mimeType: 'image/jpeg', width: 321, height: 123 });
    expect(readImageHeader(await solid(64, 2048).jpeg({ progressive: true }).toBuffer()))
      .toEqual({ mimeType: 'image/jpeg', width: 64, height: 2048 });
  });

  it('skips JPEG metadata segments that precede the frame header', async () => {
    const jpeg = await solid(40, 30).withMetadata({ exif: { IFD0: { Copyright: 'Autohand' } } }).jpeg().toBuffer();
    expect(readImageHeader(jpeg)).toEqual({ mimeType: 'image/jpeg', width: 40, height: 30 });
  });

  it('reads GIF logical screen dimensions', async () => {
    expect(readImageHeader(await solid(17, 9).gif().toBuffer()))
      .toEqual({ mimeType: 'image/gif', width: 17, height: 9 });
  });

  it('reads lossy (VP8), lossless (VP8L), and extended (VP8X) WebP dimensions', async () => {
    const lossy = await solid(301, 203).webp({ lossless: false }).toBuffer();
    const lossless = await solid(301, 203).webp({ lossless: true }).toBuffer();
    const extended = await sharp({ create: { width: 2560, height: 1600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } })
      .webp({ lossless: false }).toBuffer();
    expect(lossy.subarray(12, 16).toString('ascii')).toBe('VP8 ');
    expect(lossless.subarray(12, 16).toString('ascii')).toBe('VP8L');
    expect(extended.subarray(12, 16).toString('ascii')).toBe('VP8X');
    expect(readImageHeader(lossy)).toEqual({ mimeType: 'image/webp', width: 301, height: 203 });
    expect(readImageHeader(lossless)).toEqual({ mimeType: 'image/webp', width: 301, height: 203 });
    expect(readImageHeader(extended)).toEqual({ mimeType: 'image/webp', width: 2560, height: 1600 });
  });

  it('identifies the format from magic bytes regardless of the file extension or declared type', async () => {
    // A JPEG saved as screenshot.png: callers compare this result with what they expected.
    const jpegNamedPng = await solid(10, 10).jpeg().toBuffer();
    expect(readImageHeader(jpegNamedPng)?.mimeType).toBe('image/jpeg');
  });

  it('returns null for empty input and non-image bytes', () => {
    expect(readImageHeader(Buffer.alloc(0))).toBeNull();
    expect(readImageHeader(Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj'))).toBeNull();
    expect(readImageHeader(Buffer.from('not an image at all, just some text'))).toBeNull();
    expect(readImageHeader(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'))).toBeNull();
  });

  it.each([
    ['PNG', () => solid(1280, 800).png().toBuffer()],
    ['JPEG', () => solid(1280, 800).jpeg().toBuffer()],
    ['GIF', () => solid(64, 64).gif().toBuffer()],
    ['WebP (VP8)', () => solid(64, 64).webp().toBuffer()],
    ['WebP (VP8L)', () => solid(64, 64).webp({ lossless: true }).toBuffer()],
  ])('returns null for a truncated %s', async (_format, encode) => {
    const image = await encode();
    for (const length of [1, 4, 8, 12, 16, 24, 30, Math.floor(image.length / 2), image.length - 1]) {
      expect(readImageHeader(image.subarray(0, length)), `truncated to ${length} of ${image.length} bytes`).toBeNull();
    }
  });

  it('returns null for corrupt headers behind a valid signature', async () => {
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(readImageHeader(Buffer.concat([pngSignature, Buffer.alloc(64)]))).toBeNull();

    const png = await solid(8, 8).png().toBuffer();
    const zeroWidth = Buffer.from(png);
    zeroWidth.writeUInt32BE(0, 16);
    expect(readImageHeader(zeroWidth)).toBeNull();

    expect(readImageHeader(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]))).toBeNull();
    expect(readImageHeader(Buffer.from('GIF89a\x00\x00\x00\x00\x00\x00\x00;', 'latin1'))).toBeNull();
  });
});
