/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import terminalLink from 'terminal-link';

const OSC8_START = '\x1b]8;;';
const OSC8_ST = '\x1b\\';

const KNOWN_HYPERLINK_TERM_PROGRAMS = new Set([
  'ghostty',
  'iterm.app',
  'wezterm',
  'vscode',
  'hyper',
  'tabby',
  'warpterminal',
  'rio',
  'alacritty',
  'contour',
  'apple_terminal',
]);

// Matches existing OSC 8 hyperlink spans (ST or BEL terminated) so linkification is idempotent.
const EXISTING_OSC8_RE = /\x1b\]8;[^;\x07\x1b]*;[^\x07\x1b]*(?:\x1b\\|\x07)[\s\S]*?\x1b\]8;;(?:\x1b\\|\x07)/g;

const BARE_URL_RE = /https?:\/\/[^\s<>"'`\x00-\x1f\x7f]+/gi;

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?']);

export interface LinkifyOptions {
  enabled?: boolean;
  style?: (url: string) => string;
}

export function supportsTerminalHyperlinks(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout?.isTTY),
): boolean {
  const forced = env.FORCE_HYPERLINK?.trim();
  if (forced === '1' || forced === 'true') return true;
  if (forced === '0' || forced === 'false') return false;
  if (!isTTY || env.TERM === 'dumb') return false;
  if (terminalLink.isSupported) return true;

  const termProgram = env.TERM_PROGRAM?.trim().toLowerCase();
  if (termProgram && KNOWN_HYPERLINK_TERM_PROGRAMS.has(termProgram)) return true;

  return Boolean(
    env.GHOSTTY_RESOURCES_DIR
    || env.KITTY_WINDOW_ID
    || env.WT_SESSION
    || env.KONSOLE_VERSION
    || env.VTE_VERSION,
  );
}

/** Wraps `label` (defaulting to `url`) in an OSC 8 terminal hyperlink (Cmd+Click / Ctrl+Click). */
export function formatTerminalLink(
  url: string,
  label: string = url,
  enabled: boolean = supportsTerminalHyperlinks(),
): string {
  if (!enabled || !url) return label;
  return `${OSC8_START}${url}${OSC8_ST}${label}${OSC8_START}${OSC8_ST}`;
}

function splitTrailingUrlPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < end; i++) {
        if (raw[i] === open) opens += 1;
        else if (raw[i] === ch) closes += 1;
      }
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function linkifyPlainSegment(segment: string, style?: (url: string) => string): string {
  if (!segment.includes('://')) return segment;
  return segment.replace(BARE_URL_RE, (match) => {
    const { url, trailing } = splitTrailingUrlPunctuation(match);
    if (!url) return match;
    const display = style ? style(url) : url;
    return `${OSC8_START}${url}${OSC8_ST}${display}${OSC8_START}${OSC8_ST}${trailing}`;
  });
}

/**
 * Wraps bare http(s) URLs in OSC 8 hyperlinks so users can Cmd+Click (macOS) or
 * Ctrl+Click (Linux/Windows) directly in Ghostty, iTerm2, Kitty, WezTerm, VS Code,
 * and other modern terminals without copying. Idempotent on already-linked text.
 */
export function linkifyTerminalUrls(text: string, options: LinkifyOptions = {}): string {
  const enabled = options.enabled ?? supportsTerminalHyperlinks();
  if (!enabled || !text || !text.includes('://')) return text;

  EXISTING_OSC8_RE.lastIndex = 0;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null = EXISTING_OSC8_RE.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      result += linkifyPlainSegment(text.slice(lastIndex, match.index), options.style);
    }
    result += match[0];
    lastIndex = match.index + match[0].length;
    match = EXISTING_OSC8_RE.exec(text);
  }
  if (lastIndex === 0) {
    return linkifyPlainSegment(text, options.style);
  }
  if (lastIndex < text.length) {
    result += linkifyPlainSegment(text.slice(lastIndex), options.style);
  }
  return result;
}
