/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'vitest';

describe('prompt hot tips', () => {
  const files = [
    'src/index.ts',
    'docs/config-reference.md',
    'tests/ui/inputPrompt.test.ts',
  ];
  it('keeps exact subcommand matches first in hints and Tab completion', async () => {
    const commands = [{ command: '/skills', description: 'Skills', implemented: true, subcommands: [
      { name: 'learning', description: 'Manage learning' },
      { name: 'learn', description: 'Create a draft' },
    ] }];
    const { getPrimaryHotTipSuggestion, buildPromptHotTips, buildSlashSuggestionLines } = await import('../../src/ui/inputPrompt.js');
    expect(getPrimaryHotTipSuggestion('/skills learn', files, commands)?.line).toBe('/skills learn ');
    expect(buildPromptHotTips('/skills learn', files, commands)[0]?.label).toContain('Create a draft');
    expect(buildSlashSuggestionLines('/skills learn', 80, commands)[0]).toContain('Create a draft');
    expect(getPrimaryHotTipSuggestion('/skills le', files, commands)?.line).toBe('/skills learning ');
  });
});
