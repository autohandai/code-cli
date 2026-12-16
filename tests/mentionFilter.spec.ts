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

  describe('rank-bucket parity with full-sort oracle', () => {
    function referenceFullSortOracle(
      files: readonly string[],
      seed: string,
      limit = 8
    ): string[] {
      const maxResults = limit <= 0 || Number.isNaN(limit) ? 0 : Math.floor(limit);
      const trimmedSeed = seed.trim();
      if (!trimmedSeed) {
        return maxResults === 0 ? [] : files.slice(0, maxResults);
      }
      if (maxResults === 0) {
        return [];
      }

      const normalizedSeed = trimmedSeed.toLowerCase().replace(/\\/g, '/');
      const wantsPathPrefix = normalizedSeed.includes('/');

      type Ranked = { file: string; rank: number; index: number };
      const ranked: Ranked[] = [];

      files.forEach((file, index) => {
        const normalizedPath = file.toLowerCase().replace(/\\/g, '/');
        const filenameLower = normalizedPath.split('/').pop() ?? normalizedPath;

        const pathStartsWith = normalizedPath.startsWith(normalizedSeed);
        const pathContains = normalizedPath.includes(normalizedSeed);
        const filenameContains = filenameLower.includes(normalizedSeed);
        const exactFilename = filenameLower === normalizedSeed;

        if (wantsPathPrefix && !pathContains) {
          return;
        }
        if (!pathContains && !filenameContains) {
          return;
        }

        let rank: number;
        if (exactFilename) {
          rank = 0;
        } else if (filenameContains) {
          rank = 1;
        } else if (pathStartsWith) {
          rank = 2;
        } else {
          rank = 3;
        }

        ranked.push({ file, rank, index });
      });

      return ranked
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .slice(0, maxResults)
        .map((entry) => entry.file);
    }

    it('matches the full-sort oracle on a large list across all four ranks and varying limits', () => {
      const largeFiles: string[] = [];
      for (let i = 0; i < 600; i++) {
        // Rank 3 (path contains, not prefix, not filename)
        largeFiles.push(`packages/sub-${i}/app/module-${i}.ts`);
        // Non-matching noise
        largeFiles.push(`vendor/lib-${i}/util-${i}.js`);
        // Rank 2 (path starts with seed, not filename)
        largeFiles.push(`app/nested-${i}/entry-${i}.ts`);
        // Rank 1 (filename contains seed, not exact)
        largeFiles.push(`src/components/AppWidget${i}.tsx`);
        // Rank 0 (exact filename match, placed sparsely and mixed case)
        if (i % 100 === 50) {
          largeFiles.push(`services/svc-${i}/App`);
        }
      }

      const seeds = [
        '',
        '   ',
        'app',
        'APP',
        'app/nested-',
        'sub-12/app/',
        'appwidget',
        'nonexistent-xyz',
      ];
      const limits = [0, 1, 3, 5, 8, 12, 50, largeFiles.length, largeFiles.length + 100];

      for (const seed of seeds) {
        for (const limit of limits) {
          expect(buildFileMentionSuggestions(largeFiles, seed, limit)).toEqual(
            referenceFullSortOracle(largeFiles, seed, limit)
          );
        }
      }
    });

    it('preserves exact input order for ties when lower ranks appear before higher ranks', () => {
      const files = [
        'z/core/readme.md',       // rank 3 for "core"
        'a/core/guide.md',        // rank 3
        'core/z-init.ts',         // rank 2
        'core/a-init.ts',         // rank 2
        'lib/core-utils.ts',      // rank 1
        'lib/my-core.ts',         // rank 1
        'src/core',               // rank 0
        'packages/z/core',        // rank 0
        'packages/a/core',        // rank 0
        'lib/core-extra.ts',      // rank 1
        'core/m-init.ts',         // rank 2
        'm/core/notes.md',        // rank 3
      ];

      for (const limit of [0, 1, 2, 3, 4, 5, 6, 8, 12, 20]) {
        expect(buildFileMentionSuggestions(files, 'core', limit)).toEqual(
          referenceFullSortOracle(files, 'core', limit)
        );
      }
    });

    it('handles empty and whitespace-only seeds across edge-case limits', () => {
      const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'];

      expect(buildFileMentionSuggestions(files, '', 0)).toEqual([]);
      expect(buildFileMentionSuggestions(files, '   ', 0)).toEqual([]);
      expect(buildFileMentionSuggestions(files, '', -1)).toEqual([]);
      expect(buildFileMentionSuggestions(files, '', 1)).toEqual(['a.ts']);
      expect(buildFileMentionSuggestions(files, '  ', 2)).toEqual(['a.ts', 'b.ts']);
      expect(buildFileMentionSuggestions(files, '', 4)).toEqual(files);
      expect(buildFileMentionSuggestions(files, '', 10)).toEqual(files);
    });

    it('handles negative and zero limits on non-empty seeds', () => {
      const files = ['src/index.ts', 'index.ts'];

      expect(buildFileMentionSuggestions(files, 'index.ts', 0)).toEqual([]);
      expect(buildFileMentionSuggestions(files, 'index.ts', -5)).toEqual([]);
    });

    it('stops scanning early once rank 0 fills the limit', () => {
      const files = [
        'a/target.ts',
        'b/target.ts',
        'c/target.ts',
        'd/target.ts',
        'e/target.ts',
        'f/target.ts',
      ];
      // Warm up normalized index first
      expect(buildFileMentionSuggestions(files, 'target.ts', 2)).toEqual([
        'a/target.ts',
        'b/target.ts',
      ]);

      const includesSpy = vi.spyOn(String.prototype, 'includes');
      try {
        const result = buildFileMentionSuggestions(files, 'target.ts', 2);
        expect(result).toEqual(['a/target.ts', 'b/target.ts']);
        // 1 call for wantsPathPrefix check on seed + 2 calls for the first 2 entries
        expect(includesSpy.mock.calls.length).toBe(3);
      } finally {
        includesSpy.mockRestore();
      }
    });

    it('stops scanning early for path-prefix queries once rank 2 fills the limit', () => {
      const files = [
        'src/ui/a.ts',
        'src/ui/b.ts',
        'src/ui/c.ts',
        'docs/src/ui/d.ts',
        'src/ui/e.ts',
      ];
      // Warm up normalized index
      buildFileMentionSuggestions(files, 'src/ui/', 2);

      const includesSpy = vi.spyOn(String.prototype, 'includes');
      try {
        const result = buildFileMentionSuggestions(files, 'src/ui/', 2);
        expect(result).toEqual(['src/ui/a.ts', 'src/ui/b.ts']);
        // 1 call for wantsPathPrefix check on seed + 2 calls for the first 2 entries
        expect(includesSpy.mock.calls.length).toBe(3);
      } finally {
        includesSpy.mockRestore();
      }
    });
  });
});
