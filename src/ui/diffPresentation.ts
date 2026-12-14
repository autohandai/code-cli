/** @license Apache-2.0 */
import { parsePatch, type StructuredPatchHunk } from 'diff';
import stringWidth from 'string-width';
import stripAnsi from 'strip-ansi';
import wrapAnsi from 'wrap-ansi';
import { parseWorkspaceChangeSet, type WorkspaceChangeSet } from '../core/agent/WorkspaceChangeCapture.js';
import { detectLanguage, highlightLine } from './syntaxHighlight.js';
import type { Theme } from './theme/Theme.js';

const numbered = /^\s*(\d+) ([+-]) (.*)$/u;
const previewHeader = /^\s*Added (\d+ lines?), removed (\d+ lines?)\s*$/u;

export function isDiffOutput(tool: string | undefined, output: string): boolean {
  return tool === 'apply_patch' || tool === 'git_diff' || tool === 'git_diff_range'
    || previewHeader.test(stripAnsi(output.slice(0, 256).split('\n', 1)[0] ?? ''));
}

// Preserve patch delimiters and indentation while discarding terminal control characters.
function sanitizeDiff(value: string): string {
  return stripAnsi(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '');
}

function wrap(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(1, width), { hard: true, trim: false, wordWrap: false }).split('\n');
}

function changedRows(theme: Theme, width: number, sign: string, number: string, code: string, language?: string): string[] {
  const fg = sign === '+' ? 'diffAdded' : 'diffRemoved';
  const bg = sign === '+' ? 'diffAddedBg' : 'diffRemovedBg';
  const gutter = width > number.length + 6 ? ` ${number} ` : '';
  const prefix = width === 1 ? '' : gutter + sign + (width > gutter.length + 3 ? '  ' : '');
  const available = Math.max(1, width - prefix.length);
  const source = language && language !== 'text' ? highlightLine(code, language, theme) : code;
  const fill = theme.getColorMode() === 'truecolor' || theme.getColorMode() === '256';
  return wrap(source, available).map((part, index) => {
    const lead = index ? ' '.repeat(prefix.length) : theme.fg('diffContext', gutter) + theme.fg(fg, prefix.slice(gutter.length));
    const row = lead + theme.fg('text', part);
    return fill ? theme.bg(bg, row + ' '.repeat(Math.max(0, available - stringWidth(part)))) : row;
  });
}

/** Numbered tool previews and raw git output share the same change surfaces. */
export function formatDiffRows(output: string, width: number, theme: Theme, filePath?: string): string[] {
  const language = filePath ? detectLanguage(filePath) : undefined;
  return sanitizeDiff(output).trimEnd().split('\n').flatMap(line => {
    const match = numbered.exec(line);
    if (match) return changedRows(theme, width, match[2]!, match[1]!.padStart(3), match[3]!.trimEnd().replace(/^ /u, ''), language);

    const stats = previewHeader.exec(line);
    if (stats) return wrap('  Added ' + theme.fg('diffAdded', stats[1]!) + ', removed ' + theme.fg('diffRemoved', stats[2]!), width);

    if (/^[+-]/u.test(line) && !/^(?:---|\+\+\+)\s/u.test(line)) {
      return changedRows(theme, width, line[0]!, '', line.slice(1));
    }
    return wrap(theme.fg(line.startsWith('@@') ? 'accent' : 'diffContext', line.trimEnd()), width);
  });
}

const previewRowsPerFile = 8;

function gutterDigits(hunk: StructuredPatchHunk): number {
  return Math.max(3, String(hunk.oldStart + hunk.oldLines - 1).length, String(hunk.newStart + hunk.newLines - 1).length);
}

export function hasWorkspaceDiffDetails(changes: WorkspaceChangeSet, width: number): boolean {
  return changes.files.some(file => {
    let rowCount = 0;
    try {
      for (const { hunks } of parsePatch(sanitizeDiff(file.patch))) {
        for (const hunk of hunks) {
          rowCount += hunk.lines.length;
          const available = Math.max(1, width - gutterDigits(hunk) - 5);
          if (rowCount > previewRowsPerFile || hunk.lines.some(line => stringWidth(line.slice(1)) > available)) return true;
        }
      }
    } catch {
      // An incomplete patch is already shown verbatim.
    }
    return false;
  });
}

function previewCode(line: string, width: number): string {
  return stringWidth(line) <= width ? line : wrap(line, Math.max(1, width - 1))[0] + '…';
}

export function formatWorkspaceChanges(output: string, width: number, theme: Theme, compact = false): string[] | null {
  const changes = parseWorkspaceChangeSet(output);
  if (!changes) return null;
  const lines: string[] = [];
  const labels = { added: 'Added', modified: 'Edited', deleted: 'Deleted' };
  for (const file of changes.files) {
    if (lines.length) lines.push('');
    const safePath = stripAnsi(file.path).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ');
    const stats = file.binary ? ' (binary)' : ' (' + theme.fg('diffAdded', '+' + (file.additions ?? 0)) + ' ' + theme.fg('diffRemoved', '-' + (file.deletions ?? 0)) + ')';
    lines.push(...wrap(theme.bold(labels[file.kind] + ' ' + safePath) + stats, width));
    if (!file.patch) continue;
    const patch = sanitizeDiff(file.patch);
    try {
      const hunks = parsePatch(patch).flatMap(parsed => parsed.hunks);
      if (!hunks.length) { lines.push(...formatDiffRows(patch, width, theme)); continue; }
      const language = detectLanguage(safePath);
      let rowCount = 0;
      for (const [index, hunk] of hunks.entries()) {
        if (compact && rowCount >= previewRowsPerFile) break;
        if (index) lines.push(theme.fg('muted', '    ⋮'));
        let oldLine = hunk.oldStart;
        let newLine = hunk.newStart;
        const digits = gutterDigits(hunk);
        for (const line of hunk.lines) {
          if (compact && rowCount++ >= previewRowsPerFile) break;
          const code = compact ? previewCode(line.slice(1), Math.max(1, width - digits - 5)) : line.slice(1);
          const marker = line[0];
          const number = String(marker === '-' ? oldLine : newLine).padStart(digits);
          if (marker === '+' || marker === '-') lines.push(...changedRows(theme, width, marker, number, code, language));
          if (marker === ' ') lines.push(...wrap(theme.fg('diffContext', ' ' + number + '    ' + code), width));
          if (marker === '\\') lines.push(...wrap(theme.fg('diffContext', line), width));
          if (marker === '-' || marker === ' ') oldLine++;
          if (marker === '+' || marker === ' ') newLine++;
        }
      }
    } catch {
      lines.push(...formatDiffRows(patch, width, theme));
    }
  }
  if (changes.omittedFiles) lines.push(theme.fg('muted', `  +${changes.omittedFiles} more changed files`));
  return lines;
}
