/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { brotliDecompressSync } from 'node:zlib';
import type { WasmImageCodecName } from '../generated/wasmImageCodecs.js';
import type { ImageShrinker } from './imageShrink.js';
import { JPEG_SOF_MARKERS, PNG_SIGNATURE } from './imageHeader.js';

/**
 * Pure WebAssembly image shrinking for runtimes that cannot load sharp's
 * native module, notably the `bun build --compile` release binaries. The
 * @jsquash codecs are embedded in `src/generated/wasmImageCodecs.ts` and
 * compiled from memory on first use, so startup never pays for them and the
 * compiled binary needs no files on disk.
 *
 * WebAssembly runs synchronously on the calling thread, so an abort takes
 * effect at the next stage boundary (load, decode, resize, encode).
 */

export const MAX_INPUT_MEGAPIXELS = 40;
const MAX_INPUT_PIXELS = MAX_INPUT_MEGAPIXELS * 1_000_000;
/** Quality steps tried in order; a byte budget takes the first that fits. */
const JPEG_QUALITIES = [85, 65, 45, 25] as const;


type SourceFormat = 'PNG' | 'JPEG' | 'WebP';

interface Dimensions {
  width: number;
  height: number;
}

/** Structural twin of the DOM ImageData the @jsquash codecs exchange. */
interface RgbaImage extends Dimensions {
  data: Uint8ClampedArray;
}

function detectFormat(input: Buffer): SourceFormat {
  if (input.length >= 24 && input.subarray(0, 8).equals(PNG_SIGNATURE)) return 'PNG';
  if (input.length >= 4 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return 'JPEG';
  if (input.length >= 30 && input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP') {
    return 'WebP';
  }
  if (input.toString('latin1', 0, 4) === 'GIF8') {
    throw new Error('GIF images cannot be resized without sharp; convert the image to PNG first.');
  }
  throw new Error('Unsupported image format; expected PNG, JPEG or WebP.');
}

function readPngDimensions(input: Buffer): Dimensions | undefined {
  if (input.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  return { width: input.readUInt32BE(16), height: input.readUInt32BE(20) };
}

function readJpegDimensions(input: Buffer): Dimensions | undefined {
  let offset = 2;
  while (offset + 9 <= input.length) {
    if (input[offset] !== 0xff) return undefined;
    const marker = input[offset + 1];
    if (marker === 0xff) {
      offset += 1;
    } else if (JPEG_SOF_MARKERS.has(marker)) {
      return { height: input.readUInt16BE(offset + 5), width: input.readUInt16BE(offset + 7) };
    } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
    } else {
      offset += 2 + input.readUInt16BE(offset + 2);
    }
  }
  return undefined;
}

function readWebpDimensions(input: Buffer): Dimensions | undefined {
  switch (input.toString('latin1', 12, 16)) {
    case 'VP8 ':
      if (input[23] !== 0x9d || input[24] !== 0x01 || input[25] !== 0x2a) return undefined;
      return { width: input.readUInt16LE(26) & 0x3fff, height: input.readUInt16LE(28) & 0x3fff };
    case 'VP8L': {
      if (input[20] !== 0x2f) return undefined;
      const bits = input.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case 'VP8X':
      return { width: input.readUIntLE(24, 3) + 1, height: input.readUIntLE(27, 3) + 1 };
    default:
      return undefined;
  }
}

const DIMENSION_READERS: Record<SourceFormat, (input: Buffer) => Dimensions | undefined> = {
  PNG: readPngDimensions,
  JPEG: readJpegDimensions,
  WebP: readWebpDimensions,
};

function assertWithinPixelLimit({ width, height }: Dimensions): void {
  const pixels = width * height;
  if (pixels > MAX_INPUT_PIXELS) {
    throw new Error(
      `Image ${width}x${height} is ${(pixels / 1_000_000).toFixed(1)} megapixels; the limit is ${MAX_INPUT_MEGAPIXELS} megapixels.`,
    );
  }
}

function readDimensions(input: Buffer, format: SourceFormat): Dimensions {
  const dimensions = DIMENSION_READERS[format](input);
  if (!dimensions || dimensions.width === 0 || dimensions.height === 0) {
    throw new Error(`Could not read the dimensions of the ${format} image.`);
  }
  assertWithinPixelLimit(dimensions);
  return dimensions;
}

function fitInside({ width, height }: Dimensions, maxSide: number): Dimensions {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  if (scale === 1) return { width, height };
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Composites the image onto white, as JPEG has no alpha channel. */
function flattenOntoWhite(image: RgbaImage): RgbaImage {
  const data = new Uint8ClampedArray(image.data.length);
  for (let index = 0; index < data.length; index += 4) {
    const alpha = image.data[index + 3]! / 255;
    for (let channel = 0; channel < 3; channel += 1) {
      data[index + channel] = Math.round(image.data[index + channel]! * alpha + 255 * (1 - alpha));
    }
    data[index + 3] = 255;
  }
  return { width: image.width, height: image.height, data };
}

function hasTransparency(image: RgbaImage): boolean {
  for (let index = 3; index < image.data.length; index += 4) {
    if (image.data[index] !== 255) return true;
  }
  return false;
}

const compiledModules = new Map<WasmImageCodecName, Promise<WebAssembly.Module>>();

function compileCodec(name: WasmImageCodecName): Promise<WebAssembly.Module> {
  let compiled = compiledModules.get(name);
  if (!compiled) {
    compiled = import('../generated/wasmImageCodecs.js').then(({ WASM_IMAGE_CODECS }) =>
      WebAssembly.compile(brotliDecompressSync(Buffer.from(WASM_IMAGE_CODECS[name].brotliBase64, 'base64'))),
    );
    compiled.catch(() => compiledModules.delete(name));
    compiledModules.set(name, compiled);
  }
  return compiled;
}

type Decoder = (input: ArrayBuffer) => Promise<RgbaImage>;
type Encoder = (image: RgbaImage) => Promise<ArrayBuffer>;

function memoize<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return () => {
    loaded ??= load().catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    return loaded;
  };
}

const loadPngCodec = memoize(async () => {
  const [module, decoder, encoder] = await Promise.all([
    compileCodec('png'),
    import('@jsquash/png/decode.js'),
    import('@jsquash/png/encode.js'),
  ]);
  await Promise.all([decoder.init(module), encoder.init(module)]);
  return {
    decode: ((input) => decoder.decode(input)) as Decoder,
    encode: ((image) => encoder.default(image)) as Encoder,
  };
});

const loadJpegDecoder = memoize(async (): Promise<Decoder> => {
  const [module, decoder] = await Promise.all([compileCodec('jpegDecoder'), import('@jsquash/jpeg/decode.js')]);
  await decoder.init(module);
  return (input) => decoder.default(input);
});

const loadJpegEncoder = memoize(async () => {
  const [module, encoder] = await Promise.all([compileCodec('jpegEncoder'), import('@jsquash/jpeg/encode.js')]);
  await encoder.init(module);
  return (image: RgbaImage, quality: number): Promise<ArrayBuffer> => encoder.default(image, { quality });
});

const loadWebpDecoder = memoize(async (): Promise<Decoder> => {
  const [module, decoder] = await Promise.all([compileCodec('webpDecoder'), import('@jsquash/webp/decode.js')]);
  await decoder.init(module);
  return (input) => decoder.default(input);
});

const loadResizer = memoize(async () => {
  const [module, resizer] = await Promise.all([compileCodec('resize'), import('@jsquash/resize')]);
  await resizer.initResize(module);
  // Lanczos3 in gamma space matches sharp's default and takes about half the
  // time of a linear-light resize on a 2560x1600 screenshot.
  return (image: RgbaImage, size: Dimensions): Promise<RgbaImage> =>
    resizer.default(image, { ...size, method: 'lanczos3', fitMethod: 'stretch', premultiply: true, linearRGB: false });
});

async function loadDecoder(format: SourceFormat): Promise<Decoder> {
  switch (format) {
    case 'PNG':
      return (await loadPngCodec()).decode;
    case 'JPEG':
      return loadJpegDecoder();
    case 'WebP':
      return loadWebpDecoder();
  }
}

async function decodeImage(input: Buffer, format: SourceFormat, signal?: AbortSignal): Promise<RgbaImage> {
  const decode = await loadDecoder(format);
  signal?.throwIfAborted();
  const bytes = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
  try {
    return await decode(bytes);
  } catch (error) {
    throw new Error(`Could not decode the ${format} image: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

export async function resizeImagePixels(input: Buffer, maxSide: number, signal?: AbortSignal): Promise<RgbaImage> {
  const format = detectFormat(input);
  readDimensions(input, format);

  let image = await decodeImage(input, format, signal);
  assertWithinPixelLimit(image);
  signal?.throwIfAborted();

  const target = fitInside(image, maxSide);
  if (target.width !== image.width || target.height !== image.height) {
    const resize = await loadResizer();
    signal?.throwIfAborted();
    image = await resize(image, target);
    signal?.throwIfAborted();
  }
  return image;
}

/**
 * Shrink an image so it fits inside `maxSide` x `maxSide`, keeping its aspect ratio and never
 * upscaling, for the {@link ImageShrinker} seam. Transparent images stay PNG; anything opaque is
 * JPEG, because the embedded PNG encoder cannot compress and a 1600px screenshot would be ~2 MB.
 * With `maxBytes`, the image is flattened onto white and JPEG quality steps down until it fits.
 */
export const shrinkImage: ImageShrinker = async (input, options) => {
  const { maxSide, maxBytes, signal } = options;
  if (!Number.isInteger(maxSide) || maxSide <= 0) {
    throw new Error(`maxSide must be a positive integer, received ${maxSide}.`);
  }
  signal?.throwIfAborted();

  const image = await resizeImagePixels(input, maxSide, signal);

  if (maxBytes === undefined && hasTransparency(image)) {
    const encoded = await (await loadPngCodec()).encode(image);
    signal?.throwIfAborted();
    return { data: Buffer.from(encoded), mimeType: 'image/png' };
  }

  const encodeJpeg = await loadJpegEncoder();
  const opaque = hasTransparency(image) ? flattenOntoWhite(image) : image;
  for (const quality of maxBytes === undefined ? JPEG_QUALITIES.slice(0, 1) : JPEG_QUALITIES) {
    signal?.throwIfAborted();
    const data = Buffer.from(await encodeJpeg(opaque, quality));
    if (maxBytes === undefined || data.length <= maxBytes) return { data, mimeType: 'image/jpeg' };
  }
  throw new Error(`Image cannot be encoded within ${maxBytes} bytes.`);
};
