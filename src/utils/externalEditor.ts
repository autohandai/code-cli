/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ExternalEditorCommand {
  command: string;
  args: string[];
}

export interface OpenInExternalEditorOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  spawnFn?: typeof spawnSync;
}

export interface ExternalEditorResult {
  ok: boolean;
  text: string;
  changed: boolean;
  editor: string;
  error?: string;
}

/**
 * Splits a VISUAL / EDITOR command string into argv tokens without invoking a shell.
 * Supports single quotes, double quotes (with `\"` and `\\`), and POSIX backslash escapes
 * outside quotes on non-Windows platforms.
 */
function tokenizeEditorCommand(raw: string, platform: NodeJS.Platform): string[] {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
          continue;
        }
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    if (ch === '\\' && platform !== 'win32' && i + 1 < raw.length) {
      current += raw[i + 1]!;
      hasToken = true;
      i += 1;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

export function resolveExternalEditor(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ExternalEditorCommand {
  const fallback = platform === 'darwin' ? 'nano' : 'vi';
  const configured = env.VISUAL?.trim() || env.EDITOR?.trim() || '';
  if (!configured) {
    return { command: fallback, args: [] };
  }

  const tokens = tokenizeEditorCommand(configured, platform);
  const [command, ...args] = tokens;
  if (!command) {
    return { command: fallback, args: [] };
  }

  return { command, args };
}

export function openInExternalEditor(
  initialText: string,
  options: OpenInExternalEditorOptions = {},
): ExternalEditorResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const spawn = options.spawnFn ?? spawnSync;
  const { command, args } = resolveExternalEditor(env, platform);
  const editor = args.length > 0 ? `${command} ${args.join(' ')}` : command;
  const tempFilePath = path.join(
    os.tmpdir(),
    `autohand-prompt-${process.pid}-${randomBytes(6).toString('hex')}.md`,
  );

  try {
    writeFileSync(tempFilePath, initialText, { encoding: 'utf8', mode: 0o600 });

    const result = spawn(command, [...args, tempFilePath], {
      stdio: 'inherit',
      env,
      shell: false,
    });

    if (result.error) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: result.error.message,
      };
    }

    if (result.signal) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: `Editor terminated by signal ${result.signal}`,
      };
    }

    if (result.status !== 0) {
      return {
        ok: false,
        text: initialText,
        changed: false,
        editor,
        error: `Editor exited with code ${result.status ?? 'unknown'}`,
      };
    }

    const editedText = readFileSync(tempFilePath, 'utf8');
    return {
      ok: true,
      text: editedText,
      changed: editedText !== initialText,
      editor,
    };
  } catch (error) {
    return {
      ok: false,
      text: initialText,
      changed: false,
      editor,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try {
      rmSync(tempFilePath, { force: true });
    } catch {
      // Best-effort cleanup of temp file
    }
  }
}
