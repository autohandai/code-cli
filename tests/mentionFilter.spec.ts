/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import { buildFileMentionSuggestions } from '../src/ui/mentionFilter.js';

describe('buildFileMentionSuggestions', () => {
  it('returns recent files when seed is empty', () => {
    const files = [
      'src/index.ts',
      'src/ui/inputPrompt.ts',
      'README.md',
      'src/ui/commandPalette.tsx',
      'docs/guide.md',
      'package.json'
    ];

    expect(buildFileMentionSuggestions(files, '')).toEqual(files);
  });

  it('prioritizes exact filename matches first', () => {
    const files = [
      'docs/inputprompt.md',
      'src/ui/inputPrompt.ts',
      'scripts/input-runner.ts'
    ];

    const suggestions = buildFileMentionSuggestions(files, 'inputprompt.ts');
    expect(suggestions[0]).toBe('src/ui/inputPrompt.ts');
  });

  it('orders filename contains before path-only matches', () => {
    const files = [
      'config/runner.config.ts',
      'src/tasks/run/runner.ts',
      'docs/runner/index.md',
      'examples/runner-demo/index.ts',
      'scripts/setup.ts',
      'packages/tools/src/index.ts'
    ];

    const suggestions = buildFileMentionSuggestions(files, 'runner');

    expect(suggestions.slice(0, 2)).toEqual([
      'config/runner.config.ts',
      'src/tasks/run/runner.ts'
    ]);
    expect(suggestions[2]).toBe('docs/runner/index.md');
  });

  it('prefers path prefixes when seed includes a slash', () => {
    const files = [
      'src/index.ts',
      'src/ui/inputPrompt.ts',
      'scripts/src-helper.ts',
      'packages/src-tools/index.ts'
    ];

    const suggestions = buildFileMentionSuggestions(files, 'src/');

    expect(suggestions.slice(0, 2)).toEqual([
      'src/index.ts',
      'src/ui/inputPrompt.ts'
    ]);
  });

  it('matches mixed-case paths and seeds while preserving original casing and rank order', () => {
    const files = [
      'Docs/Guides/InputPromptGuide.MD',
      'Src/UI/InputPrompt.TS',
      'SRC/UI/inputPromptHelper.ts',
      'inputprompt/README.md',
    ];

    expect(buildFileMentionSuggestions(files, 'InputPrompt.ts')).toEqual([
      'Src/UI/InputPrompt.TS',
    ]);

    expect(buildFileMentionSuggestions(files, 'INPUTPROMPT')).toEqual([
      'Docs/Guides/InputPromptGuide.MD',
      'Src/UI/InputPrompt.TS',
      'SRC/UI/inputPromptHelper.ts',
      'inputprompt/README.md',
    ]);

    expect(buildFileMentionSuggestions(files, 'SRC/UI/')).toEqual([
      'Src/UI/InputPrompt.TS',
      'SRC/UI/inputPromptHelper.ts',
    ]);
  });

  it('normalizes Windows and mixed path separators consistently for paths and seeds', () => {
    const files = [
      'src\\ui\\InputPrompt.ts',
      'src\\ui/Button.tsx',
      'docs\\src\\ui\\notes.md',
      'scripts\\build.ts',
    ];

    expect(buildFileMentionSuggestions(files, 'inputprompt.ts')).toEqual([
      'src\\ui\\InputPrompt.ts',
    ]);

    expect(buildFileMentionSuggestions(files, 'src\\ui\\')).toEqual([
      'src\\ui\\InputPrompt.ts',
      'src\\ui/Button.tsx',
      'docs\\src\\ui\\notes.md',
    ]);

    expect(buildFileMentionSuggestions(files, 'src/ui/')).toEqual([
      'src\\ui\\InputPrompt.ts',
      'src\\ui/Button.tsx',
      'docs\\src\\ui\\notes.md',
    ]);

    expect(buildFileMentionSuggestions(files, 'button.tsx')).toEqual([
      'src\\ui/Button.tsx',
    ]);
  });

  it('reuses the normalized index across keystrokes for the same file list', () => {
    const files = [
      'src/index.ts',
      'src/ui/InputPrompt.ts',
      'src/ui/MentionFilter.ts',
      'docs/README.md',
    ];

    const toLowerCaseSpy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      const firstResult = buildFileMentionSuggestions(files, 'm');
      const firstCallCount = toLowerCaseSpy.mock.calls.length;
      // 1 call for the seed + 4 calls to normalize the file list
      expect(firstResult).toContain('src/ui/MentionFilter.ts');
      expect(firstCallCount).toBe(5);

      toLowerCaseSpy.mockClear();
      const secondResult = buildFileMentionSuggestions(files, 'me');
      const thirdResult = buildFileMentionSuggestions(files, 'men');
      const reuseCallCount = toLowerCaseSpy.mock.calls.length;
      expect(secondResult).toContain('src/ui/MentionFilter.ts');
      expect(thirdResult).toContain('src/ui/MentionFilter.ts');
      // Only the two seeds should be lowercased; file paths reuse the cached index
      expect(reuseCallCount).toBe(2);

      // Backspacing to empty seed on the same list keeps the cached index warm
      toLowerCaseSpy.mockClear();
      const emptySeedResult = buildFileMentionSuggestions(files, '');
      const afterEmptyResult = buildFileMentionSuggestions(files, 'ment');
      const afterEmptyCallCount = toLowerCaseSpy.mock.calls.length;
      expect(emptySeedResult).toEqual(files);
      expect(afterEmptyResult).toEqual(['src/ui/MentionFilter.ts']);
      expect(afterEmptyCallCount).toBe(1);
    } finally {
      toLowerCaseSpy.mockRestore();
    }
  });

  it('switches cleanly across workspaces and releases the old index when the list changes', () => {
    const workspaceA = [
      'packages/alpha/src/index.ts',
      'packages/alpha/src/App.tsx',
    ];
    const workspaceB = [
      'services/beta/main.ts',
      'services/beta/index.ts',
    ];

    const toLowerCaseSpy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      const firstA = buildFileMentionSuggestions(workspaceA, 'index');
      const firstACalls = toLowerCaseSpy.mock.calls.length;
      expect(firstA).toEqual(['packages/alpha/src/index.ts']);
      expect(firstACalls).toBe(3);

      // Switching to workspace B builds a new index and drops workspace A's index
      toLowerCaseSpy.mockClear();
      const firstB = buildFileMentionSuggestions(workspaceB, 'index');
      const firstBCalls = toLowerCaseSpy.mock.calls.length;
      expect(firstB).toEqual(['services/beta/index.ts']);
      expect(firstBCalls).toBe(3);

      // Calling with workspace A again must rebuild (proving the old index was released)
      toLowerCaseSpy.mockClear();
      const rebuiltA = buildFileMentionSuggestions(workspaceA, 'app');
      const rebuiltACalls = toLowerCaseSpy.mock.calls.length;
      expect(rebuiltA).toEqual(['packages/alpha/src/App.tsx']);
      expect(rebuiltACalls).toBe(3);

      // Switching to workspace B with an empty seed also releases workspace A's index
      toLowerCaseSpy.mockClear();
      const emptyB = buildFileMentionSuggestions(workspaceB, '');
      const emptyBCalls = toLowerCaseSpy.mock.calls.length;
      expect(emptyB).toEqual(workspaceB);
      expect(emptyBCalls).toBe(0);

      toLowerCaseSpy.mockClear();
      const rebuiltAAgain = buildFileMentionSuggestions(workspaceA, 'app');
      const rebuiltAAgainCalls = toLowerCaseSpy.mock.calls.length;
      expect(rebuiltAAgain).toEqual(['packages/alpha/src/App.tsx']);
      expect(rebuiltAAgainCalls).toBe(3);
    } finally {
      toLowerCaseSpy.mockRestore();
    }
  });

  it('rebuilds the cached index if the same array instance changes length', () => {
    const files = ['src/index.ts'];
    expect(buildFileMentionSuggestions(files, 'extra')).toEqual([]);

    files.push('src/extra.ts');
    expect(buildFileMentionSuggestions(files, 'extra')).toEqual(['src/extra.ts']);
  });
});
