/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';

// Compiled release binaries cannot load sharp's native module (#772). Attached
// images must still reach the model when they fit, and an image that cannot be
// shrunk must be left out with a note instead of failing the whole turn.
vi.mock('sharp', () => {
  throw new Error('Could not load the "sharp" module using the darwin-arm64 runtime');
});

const { ImageManager } = await import('../../src/core/ImageManager.js');

describe('ImageManager without sharp', () => {
  it('sends an image that already fits the token budget unchanged', async () => {
    const manager = new ImageManager();
    const png = Buffer.from('PNG-DATA');
    manager.add(png, 'image/png', 'small.png');

    await expect(manager.toOpenAIFormat(100_000)).resolves.toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
    ]);
  });

  it('leaves out an oversized image with a note instead of throwing', async () => {
    const manager = new ImageManager();
    manager.add(Buffer.alloc(5 * 1024 * 1024, 1), 'image/png', 'large.png');
    manager.add(Buffer.from('PNG-DATA'), 'image/png', 'small.png');

    const parts = await manager.toOpenAIFormat();

    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({
      type: 'text',
      text: expect.stringMatching(/^\[Image #1 large\.png \(5\.0 MB\) was not sent: .*could not be reduced.*smaller image/),
    });
    expect(parts[1]).toMatchObject({ type: 'image_url' });
    expect(JSON.stringify(parts)).not.toContain('sharp');
  });

  it('leaves out an image over the token budget when it cannot be compressed', async () => {
    const manager = new ImageManager();
    manager.add(Buffer.alloc(200_000, 1), 'image/jpeg');

    const parts = await manager.toOpenAIFormat(10_000);

    expect(parts).toEqual([{ type: 'text', text: expect.stringMatching(/^\[Image #1 \(195 KB\) was not sent: /) }]);
  });
});
