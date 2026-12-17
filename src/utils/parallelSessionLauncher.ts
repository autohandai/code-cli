/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ParallelSessionLaunchOptions {
  workspaceRoot: string;
  selectedText: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  argv?: readonly string[];
  execPath?: string;
}

export interface ParallelSessionLaunchResult {
  ok: boolean;
  summary: string;
  contextFilePath: string;
  launcher?: 'tmux' | 'iterm2' | 'terminal' | 'ghostty' | 'fallback';
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildParallelAutohandCommand(
  workspaceRoot: string,
  execPath = process.execPath,
  argv: readonly string[] = process.argv,
): string {
  const entry = argv[1];
  const parts = entry
    ? [shellQuote(execPath), shellQuote(entry), '--path', shellQuote(workspaceRoot)]
    : ['autohand', '--path', shellQuote(workspaceRoot)];
  return `cd ${shellQuote(workspaceRoot)} && ${parts.join(' ')}`;
}

export function writeSelectionContextFile(selectedText: string, workspaceRoot: string): string {
  const dir = path.join(os.tmpdir(), 'autohand-selections');
  fs.mkdirSync(dir, { recursive: true });
  const filename = `selection-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`;
  const filePath = path.join(dir, filename);
  const content = [
    '# Selected Transcript Excerpt',
    '',
    `Workspace: ${workspaceRoot}`,
    `Captured: ${new Date().toISOString()}`,
    '',
    '```',
    selectedText,
    '```',
    '',
  ].join('\n');
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

export async function launchParallelAutohandSession(
  options: ParallelSessionLaunchOptions,
): Promise<ParallelSessionLaunchResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const contextFilePath = writeSelectionContextFile(options.selectedText, options.workspaceRoot);
  const launchCmd = buildParallelAutohandCommand(
    options.workspaceRoot,
    options.execPath,
    options.argv,
  );

  if (env.TMUX) {
    try {
      await execFileAsync(
        'tmux',
        ['new-window', '-c', options.workspaceRoot, '-n', 'autohand', launchCmd],
        { timeout: 5_000 },
      );
      return {
        ok: true,
        launcher: 'tmux',
        contextFilePath,
        summary: `Opened parallel Autohand session in new tmux window · excerpt saved to ${contextFilePath}`,
      };
    } catch {
      // Fall through to terminal app launcher
    }
  }

  if (platform === 'darwin') {
    const termProgram = (env.TERM_PROGRAM ?? '').toLowerCase();
    const escapedCmd = escapeAppleScriptString(launchCmd);

    if (termProgram.includes('iterm')) {
      try {
        const script = [
          'tell application "iTerm"',
          '  tell current window',
          '    create tab with default profile',
          `    tell current session to write text "${escapedCmd}"`,
          '  end tell',
          'end tell',
        ].join('\n');
        await execFileAsync('osascript', ['-e', script], { timeout: 5_000 });
        return {
          ok: true,
          launcher: 'iterm2',
          contextFilePath,
          summary: `Opened parallel Autohand session in iTerm2 tab · excerpt saved to ${contextFilePath}`,
        };
      } catch {
        // Fall through
      }
    }

    if (termProgram.includes('ghostty')) {
      try {
        await execFileAsync(
          'open',
          ['-na', 'Ghostty', '--args', `-e`, 'sh', '-lc', launchCmd],
          { timeout: 5_000 },
        );
        return {
          ok: true,
          launcher: 'ghostty',
          contextFilePath,
          summary: `Opened parallel Autohand session in Ghostty · excerpt saved to ${contextFilePath}`,
        };
      } catch {
        // Fall through to Terminal.app
      }
    }

    try {
      const script = [
        'tell application "Terminal"',
        `  do script "${escapedCmd}"`,
        '  activate',
        'end tell',
      ].join('\n');
      await execFileAsync('osascript', ['-e', script], { timeout: 5_000 });
      return {
        ok: true,
        launcher: 'terminal',
        contextFilePath,
        summary: `Opened parallel Autohand session in Terminal · excerpt saved to ${contextFilePath}`,
      };
    } catch {
      // Fall through to fallback
    }
  }

  return {
    ok: false,
    launcher: 'fallback',
    contextFilePath,
    summary: `Excerpt saved to ${contextFilePath} · run: autohand --path ${shellQuote(options.workspaceRoot)}`,
  };
}
