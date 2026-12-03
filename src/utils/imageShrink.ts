/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type sharpDefault from 'sharp';
import type { Sharp } from 'sharp';
import type { ImageHeaderMimeType } from './imageHeader.js';

export interface ImageShrinkOptions {
  /** Neither side of the result may exceed this many pixels. Smaller images are never enlarged. */
  maxSide: number;
  /** When set, the encoded result must be at most this many bytes; the codec may pick a lossy format to get there. */
  maxBytes?: number;
  /** Aborting must reject promptly and stop any work in flight. */
  signal?: AbortSignal;
}

export interface ShrunkImage {
  data: Buffer;
  mimeType: ImageHeaderMimeType;
}

/**
 * The single seam through which tool images are resized or re-encoded.
 *
 * Callers only reach it when an image actually needs to change, validate what it returns
 * (readable header, sides within `maxSide`, size within `maxBytes`) and turn any rejection into
 * a per-image note, so an implementation may throw freely. The default uses sharp, which compiled
 * release binaries cannot load (issue #772); a WebAssembly codec can replace it without touching
 * any caller.
 */
export type ImageShrinker = (input: Buffer, options: ImageShrinkOptions) => Promise<ShrunkImage>;

const MAX_INPUT_PIXELS = 16_000_000;
const JPEG_QUALITIES = [85, 65, 45, 25] as const;

async function loadSharp(): Promise<typeof sharpDefault> {
  const mod = await import('sharp');
  return mod.default;
}

async function render(pipeline: Sharp, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const output = pipeline.toBuffer();
  if (!signal) return output;
  let interrupt: () => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt = () => {
      pipeline.destroy();
      reject(new Error('Tool image attachment was cancelled.'));
    };
    signal.addEventListener('abort', interrupt, { once: true });
    if (signal.aborted) interrupt();
  });
  try {
    return await Promise.race([output, interrupted]);
  } finally {
    signal.removeEventListener('abort', interrupt);
  }
}

export const shrinkImageWithSharp: ImageShrinker = async (input, { maxSide, maxBytes, signal }) => {
  signal?.throwIfAborted();
  return shrinkWithSharp(await loadSharp(), input, { maxSide, maxBytes, signal });
};

async function shrinkWithSharp(
  sharp: typeof sharpDefault,
  input: Buffer,
  { maxSide, maxBytes, signal }: ImageShrinkOptions,
): Promise<ShrunkImage> {
  const resized = (): Sharp => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true });
  if (maxBytes === undefined) {
    return { data: await render(resized().png({ compressionLevel: 9 }).timeout({ seconds: 5 }), signal), mimeType: 'image/png' };
  }
  for (const quality of JPEG_QUALITIES) {
    const data = await render(resized().flatten({ background: '#ffffff' }).jpeg({ quality }).timeout({ seconds: 5 }), signal);
    if (data.length <= maxBytes) return { data, mimeType: 'image/jpeg' };
  }
  throw new Error(`Image cannot be encoded within ${maxBytes} bytes.`);
}

/**
 * The default shrinker: sharp where it loads (npm installs), and otherwise the embedded
 * WebAssembly codec, which is what compiled release binaries and Autohand Desktop use (#772).
 * Only a failure to load sharp switches codecs; sharp's own decode errors still surface.
 */
export const shrinkImage: ImageShrinker = async (input, options) => {
  options.signal?.throwIfAborted();
  let sharp: typeof sharpDefault;
  try {
    sharp = await loadSharp();
  } catch {
    const { shrinkImage: shrinkWithWasm } = await import('./wasmImageCodec.js');
    return shrinkWithWasm(input, options);
  }
  return shrinkWithSharp(sharp, input, options);
};
