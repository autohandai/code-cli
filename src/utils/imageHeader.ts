/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];
export type ImageHeaderMimeType = ImageMimeType;

export interface ImageHeader {
  mimeType: ImageHeaderMimeType;
  width: number;
  height: number;
}

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_IEND_CHUNK = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
export const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_START_OF_FRAME = JPEG_SOF_MARKERS;
const JPEG_START_OF_SCAN = 0xda;
const JPEG_END_OF_IMAGE = Buffer.from([0xff, 0xd9]);

/**
 * Identifies a PNG, JPEG, GIF or WebP image from its bytes and reads its pixel dimensions
 * without decoding it. Returns null for any other format, and for data that is truncated or
 * whose header is corrupt, so a caller can trust the bytes are a complete image of that size.
 */
export function readImageHeader(input: Buffer): ImageHeader | null {
  const header = readPng(input) ?? readJpeg(input) ?? readGif(input) ?? readWebp(input);
  return header && header.width > 0 && header.height > 0 ? header : null;
}

function readPng(input: Buffer): ImageHeader | null {
  if (input.length < 8 + 25 + PNG_IEND_CHUNK.length || !input.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (input.readUInt32BE(8) !== 13 || input.toString('ascii', 12, 16) !== 'IHDR') return null;
  if (!input.subarray(input.length - PNG_IEND_CHUNK.length).equals(PNG_IEND_CHUNK)) return null;
  return { mimeType: 'image/png', width: input.readUInt32BE(16), height: input.readUInt32BE(20) };
}

function readJpeg(input: Buffer): ImageHeader | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8 || input[2] !== 0xff) return null;
  let offset = 2;
  while (offset + 4 <= input.length) {
    if (input[offset] !== 0xff) return null;
    const marker = input[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === JPEG_START_OF_SCAN || marker === 0xd9) return null;
    const length = input.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (JPEG_START_OF_FRAME.has(marker)) {
      if (length < 8 || offset + 9 > input.length) return null;
      if (input.lastIndexOf(JPEG_END_OF_IMAGE) < offset + 2 + length) return null;
      return { mimeType: 'image/jpeg', width: input.readUInt16BE(offset + 7), height: input.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

function readGif(input: Buffer): ImageHeader | null {
  const signature = input.toString('ascii', 0, 6);
  if (signature !== 'GIF87a' && signature !== 'GIF89a') return null;
  if (input.length < 14 || input[input.length - 1] !== 0x3b) return null;
  return { mimeType: 'image/gif', width: input.readUInt16LE(6), height: input.readUInt16LE(8) };
}

function readWebp(input: Buffer): ImageHeader | null {
  if (input.length < 30 || input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WEBP') return null;
  if (input.readUInt32LE(4) + 8 > input.length) return null;
  const chunk = input.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    if (input[23] !== 0x9d || input[24] !== 0x01 || input[25] !== 0x2a) return null;
    return { mimeType: 'image/webp', width: input.readUInt16LE(26) & 0x3fff, height: input.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (input[20] !== 0x2f) return null;
    const bits = input.readUInt32LE(21);
    return { mimeType: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { mimeType: 'image/webp', width: input.readUIntLE(24, 3) + 1, height: input.readUIntLE(27, 3) + 1 };
  }
  return null;
}
