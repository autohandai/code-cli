/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { REVIEW_INSPECTION_SCOPE } from '../../src/review/reviewToolScope.js';

describe('REVIEW_INSPECTION_SCOPE', () => {
  const allowedKinds = new Set(REVIEW_INSPECTION_SCOPE.allowed.map((entry) => entry.kind));

  it('allows read-only local inspection and git read tools', () => {
    const expectedAllowed = [
      'read_file',
      'find_grep',
      'fff_find',
      'search_with_context',
      'list_tree',
      'file_stats',
      'checksum',
      'git_status',
      'git_diff',
      'git_diff_range',
      'git_log',
      'git_stash_list',
      'git_worktree_list',
      'git_worktree_status_all',
      'tools_registry',
      'tool_search',
    ];

    expect(allowedKinds.size).toBe(expectedAllowed.length);
    for (const tool of expectedAllowed) {
      expect(allowedKinds.has(tool), `Expected ${tool} to be allowed`).toBe(true);
    }
    expect(REVIEW_INSPECTION_SCOPE.denied).toEqual([]);
  });

  it('excludes shell, write, mutation, network, and delegation tools', () => {
    const forbidden = [
      'run_command',
      'write_file',
      'apply_patch',
      'delete_path',
      'move_path',
      'git_commit',
      'git_push',
      'web_search',
      'fetch_url',
      'delegate_task',
      'plan',
    ];

    for (const tool of forbidden) {
      expect(allowedKinds.has(tool), `Expected ${tool} NOT to be in review scope`).toBe(false);
    }
  });
});
