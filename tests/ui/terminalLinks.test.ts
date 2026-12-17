/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import {
  formatTerminalLink,
  linkifyTerminalUrls,
  supportsTerminalHyperlinks,
} from '../../src/ui/terminalLinks.js';

describe('terminalLinks (OSC 8 Cmd+Click / Ctrl+Click hyperlinks)', () => {
  it('detects hyperlink support across Ghostty, iTerm2, Kitty, WezTerm, VS Code, Windows Terminal, and overrides', () => {
    expect(supportsTerminalHyperlinks({ FORCE_HYPERLINK: '1' }, false)).toBe(true);
    expect(supportsTerminalHyperlinks({ FORCE_HYPERLINK: '0', TERM_PROGRAM: 'ghostty' }, true)).toBe(false);
    expect(supportsTerminalHyperlinks({ TERM: 'dumb', TERM_PROGRAM: 'ghostty' }, true)).toBe(false);
    expect(supportsTerminalHyperlinks({ TERM_PROGRAM: 'ghostty' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ GHOSTTY_RESOURCES_DIR: '/Applications/Ghostty.app' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ KITTY_WINDOW_ID: '1' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ TERM_PROGRAM: 'iTerm.app' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ TERM_PROGRAM: 'WezTerm' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ WT_SESSION: 'guid' }, true)).toBe(true);
    expect(supportsTerminalHyperlinks({ TERM_PROGRAM: 'ghostty' }, false)).toBe(false);
  });

  it('wraps bare URLs including query parameters in OSC 8 hyperlinks', () => {
    const input = 'Upgrade your Autohand Code plan for more usage: https://console.autohand.ai/upgrade/?from=cli&tier=lite';
    const linked = linkifyTerminalUrls(input, { enabled: true });
    expect(linked).toBe(
      'Upgrade your Autohand Code plan for more usage: '
      + '\x1b]8;;https://console.autohand.ai/upgrade/?from=cli&tier=lite\x1b\\'
      + 'https://console.autohand.ai/upgrade/?from=cli&tier=lite'
      + '\x1b]8;;\x1b\\',
    );
  });

  it('strips trailing sentence punctuation and unbalanced closing parens while keeping balanced parens inside URLs', () => {
    const sentence = 'See (https://docs.autohand.ai/guide), and https://en.wikipedia.org/wiki/Rust_(programming_language).';
    const linked = linkifyTerminalUrls(sentence, { enabled: true });
    expect(linked).toContain(
      '(\x1b]8;;https://docs.autohand.ai/guide\x1b\\https://docs.autohand.ai/guide\x1b]8;;\x1b\\),',
    );
    expect(linked).toContain(
      '\x1b]8;;https://en.wikipedia.org/wiki/Rust_(programming_language)\x1b\\https://en.wikipedia.org/wiki/Rust_(programming_language)\x1b]8;;\x1b\\.',
    );
  });

  it('is idempotent on text that already contains OSC 8 hyperlinks', () => {
    const alreadyLinked = `Visit ${formatTerminalLink('https://autohand.ai', 'Autohand', true)} or https://docs.autohand.ai`;
    const once = linkifyTerminalUrls(alreadyLinked, { enabled: true });
    const twice = linkifyTerminalUrls(once, { enabled: true });
    expect(twice).toBe(once);
    expect(once).toContain('\x1b]8;;https://autohand.ai\x1b\\Autohand\x1b]8;;\x1b\\');
    expect(once).toContain('\x1b]8;;https://docs.autohand.ai\x1b\\https://docs.autohand.ai\x1b]8;;\x1b\\');
  });

  it('returns plain text untouched when disabled or no URL is present', () => {
    const input = 'Visit https://autohand.ai';
    expect(linkifyTerminalUrls(input, { enabled: false })).toBe(input);
    expect(formatTerminalLink('https://autohand.ai', 'Autohand', false)).toBe('Autohand');
    expect(linkifyTerminalUrls('No links here', { enabled: true })).toBe('No links here');
  });
});
