/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { resolveCustomModelContextWindow } from '../../src/providers/customProviders.js';

describe('resolveCustomModelContextWindow', () => {
  it('returns undefined when settings are missing', () => {
    expect(resolveCustomModelContextWindow(undefined, 'qwen3-32b')).toBeUndefined();
    expect(resolveCustomModelContextWindow(null, 'qwen3-32b')).toBeUndefined();
  });

  it('returns undefined when no models and no provider-level window are configured', () => {
    expect(resolveCustomModelContextWindow({ models: [] }, 'qwen3-32b')).toBeUndefined();
    expect(resolveCustomModelContextWindow({}, 'qwen3-32b')).toBeUndefined();
  });

  it('returns the matching model entry window', () => {
    const settings = { models: [{ id: 'qwen3-32b', contextWindow: 262144 }] };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(262144);
  });

  it('matches model ids exactly', () => {
    const settings = { models: [{ id: 'qwen3-32b', contextWindow: 262144 }] };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b-instruct')).toBeUndefined();
    expect(resolveCustomModelContextWindow(settings, 'QWEN3-32B')).toBeUndefined();
  });

  it('prefers the model entry over the provider-level window', () => {
    const settings = {
      contextWindow: 8192,
      models: [{ id: 'qwen3-32b', contextWindow: 262144 }],
    };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(262144);
  });

  it('falls back to the provider-level window when the model has no entry', () => {
    const settings = {
      contextWindow: 8192,
      models: [{ id: 'other-model', contextWindow: 262144 }],
    };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(8192);
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'treats an invalid model entry (%s) as absent and uses the provider-level window',
    (invalid) => {
      const settings = {
        contextWindow: 8192,
        models: [{ id: 'qwen3-32b', contextWindow: invalid }],
      };
      expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(8192);
    },
  );

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'treats an invalid provider-level window (%s) as absent',
    (invalid) => {
      expect(resolveCustomModelContextWindow({ contextWindow: invalid }, 'qwen3-32b')).toBeUndefined();
    },
  );

  it('treats a non-number model entry as absent', () => {
    const settings = {
      contextWindow: 8192,
      models: [{ id: 'qwen3-32b', contextWindow: '262144' as unknown as number }],
    };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(8192);
  });

  it('floors a fractional model window', () => {
    const settings = { models: [{ id: 'qwen3-32b', contextWindow: 262144.9 }] };
    expect(resolveCustomModelContextWindow(settings, 'qwen3-32b')).toBe(262144);
  });

  it('floors a fractional provider-level window', () => {
    expect(resolveCustomModelContextWindow({ contextWindow: 8192.7 }, 'qwen3-32b')).toBe(8192);
  });
});
