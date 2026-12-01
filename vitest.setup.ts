/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * Global test setup:
 * - Ensures i18n is initialized before any module-level t() calls
 * - Mocks node:sqlite for CursorImporter tests
 * - Keeps the developer's Axo state file out of tests
 */
import { vi } from 'vitest';
process.env.AUTOHAND_DISABLE_SQUAD = '1';
// Startup and protocol modes check GitHub for a newer release; tests that exercise the check opt back in.
process.env.AUTOHAND_SKIP_UPDATE_CHECK ??= '1';

// Mock node:sqlite globally to avoid test isolation issues
// CursorImporter uses dynamic import which can conflict with per-file mocks
vi.mock('node:sqlite', () => ({
  DatabaseSync: vi.fn().mockImplementation(() => ({
    prepare: vi.fn(),
    close: vi.fn(),
  })),
  default: {
    DatabaseSync: vi.fn().mockImplementation(() => ({
      prepare: vi.fn(),
      close: vi.fn(),
    })),
  },
}));

// Axo is a per-user easter egg: tests must neither pick up nor overwrite the
// developer's ~/.autohand/axo.json. Its own tests import the real module.
vi.mock('./src/ui/axo/axoStateFile.js', () => ({
  readAxoEnabled: () => false,
  writeAxoEnabled: async () => {},
}));

import { initI18n } from './src/i18n/index.js';

await initI18n('en');
