/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import {
  buildChatTemplateKwargs,
  coerceErrorDetail,
  usesMaxCompletionTokens,
} from '../../src/providers/openAICompatibleShared.js';

describe('openAICompatibleShared', () => {
  describe('coerceErrorDetail', () => {
    it('returns string values verbatim', () => {
      expect(coerceErrorDetail('rate limit exceeded')).toBe('rate limit exceeded');
      expect(coerceErrorDetail('')).toBe('');
    });

    it('serializes non-null objects and arrays as JSON', () => {
      expect(coerceErrorDetail({ code: 429, message: 'slow down' })).toBe(
        '{"code":429,"message":"slow down"}',
      );
      expect(coerceErrorDetail(['a', 'b'])).toBe('["a","b"]');
    });

    it('returns empty string for null, undefined, numbers, and booleans', () => {
      expect(coerceErrorDetail(null)).toBe('');
      expect(coerceErrorDetail(undefined)).toBe('');
      expect(coerceErrorDetail(500)).toBe('');
      expect(coerceErrorDetail(false)).toBe('');
    });
  });

  describe('buildChatTemplateKwargs', () => {
    it('forwards only defined keys including explicit false values', () => {
      expect(buildChatTemplateKwargs({})).toEqual({});
      expect(buildChatTemplateKwargs({ thinking: false, clear_thinking: true })).toEqual({
        thinking: false,
        clear_thinking: true,
      });
      expect(
        buildChatTemplateKwargs({
          thinking: true,
          enable_thinking: false,
          reasoning_effort: 'high',
          clear_thinking: false,
        }),
      ).toEqual({
        thinking: true,
        enable_thinking: false,
        reasoning_effort: 'high',
        clear_thinking: false,
      });
    });
  });

  describe('usesMaxCompletionTokens', () => {
    it('returns true for GPT-5+ and o1/o3/o4 model families regardless of case', () => {
      expect(usesMaxCompletionTokens('gpt-5')).toBe(true);
      expect(usesMaxCompletionTokens('gpt-5.2-codex')).toBe(true);
      expect(usesMaxCompletionTokens('GPT-6-preview')).toBe(true);
      expect(usesMaxCompletionTokens('o1')).toBe(true);
      expect(usesMaxCompletionTokens('o3-mini')).toBe(true);
      expect(usesMaxCompletionTokens('o4-mini-high')).toBe(true);
      expect(usesMaxCompletionTokens('O3')).toBe(true);
    });

    it('returns false for GPT-4 and other model families', () => {
      expect(usesMaxCompletionTokens('gpt-4o')).toBe(false);
      expect(usesMaxCompletionTokens('gpt-4.1')).toBe(false);
      expect(usesMaxCompletionTokens('claude-sonnet-4')).toBe(false);
      expect(usesMaxCompletionTokens('o2-preview')).toBe(false);
      expect(usesMaxCompletionTokens('custom/gpt-5')).toBe(false);
    });
  });
});
