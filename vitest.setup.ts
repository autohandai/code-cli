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

// Unit tests never reach real hosts: a live response landing in another test's fake-timer
// window leaves undici timers on the fake clock, and tests must not touch production.
// Local servers still work, and a test can stub fetch for its own scenario.
// Reserved names (RFC 2606/6761) never resolve to a real host, so proxy and DNS tests may use them.
// AUTOHAND_LIVE_TESTS=1 opts a deliberate live run back in; it is never set by proof or CI.
const realFetch = globalThis.fetch;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const RESERVED_SUFFIXES = ['.invalid', '.test', '.example', '.localhost'];
if (process.env.AUTOHAND_LIVE_TESTS !== '1') {
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const offline = url.protocol === 'data:' || url.protocol === 'file:' || LOCAL_HOSTS.has(url.hostname)
      || RESERVED_SUFFIXES.some(suffix => url.hostname.endsWith(suffix));
    if (offline) return realFetch(input, init);
    return Promise.reject(new Error(`Real network access is disabled in tests: ${url.host}. Stub fetch for this scenario.`));
  };
}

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
