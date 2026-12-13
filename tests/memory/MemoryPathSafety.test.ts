/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { assertSafeMemoryId, isSafeMemoryId } from '../../src/memory/MemoryPathSafety.js';

describe('MemoryPathSafety', () => {
  describe('isSafeMemoryId', () => {
    it('accepts alphanumeric identifiers with safe punctuation', () => {
      expect(isSafeMemoryId('a')).toBe(true);
      expect(isSafeMemoryId('mem-123_abc.json')).toBe(true);
      expect(isSafeMemoryId('A1.2_3-4')).toBe(true);
      expect(isSafeMemoryId('a'.repeat(128))).toBe(true);
    });

    it('rejects empty strings and identifiers exceeding 128 characters', () => {
      expect(isSafeMemoryId('')).toBe(false);
      expect(isSafeMemoryId('a'.repeat(129))).toBe(false);
    });

    it('rejects path traversal and directory separators', () => {
      expect(isSafeMemoryId('..')).toBe(false);
      expect(isSafeMemoryId('a..b')).toBe(false);
      expect(isSafeMemoryId('../secret')).toBe(false);
      expect(isSafeMemoryId('foo/bar')).toBe(false);
      expect(isSafeMemoryId('foo\\bar')).toBe(false);
    });

    it('rejects leading punctuation, whitespace, and control characters', () => {
      expect(isSafeMemoryId('.hidden')).toBe(false);
      expect(isSafeMemoryId('-leading-dash')).toBe(false);
      expect(isSafeMemoryId('_leading_underscore')).toBe(false);
      expect(isSafeMemoryId('has space')).toBe(false);
      expect(isSafeMemoryId('bad\nid')).toBe(false);
      expect(isSafeMemoryId('bad\0id')).toBe(false);
    });
  });

  describe('assertSafeMemoryId', () => {
    it('does not throw for valid identifiers', () => {
      expect(() => assertSafeMemoryId('memory_01.md')).not.toThrow();
    });

    it('throws a descriptive error for unsafe identifiers', () => {
      expect(() => assertSafeMemoryId('../etc/passwd')).toThrow('Invalid memory identifier: ../etc/passwd');
      expect(() => assertSafeMemoryId('')).toThrow('Invalid memory identifier: ');
    });
  });
});
