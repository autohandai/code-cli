/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import path from 'node:path';
import { statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildAutohandChildProcessEnv } from './childProcessEnv.js';
import type { ShellSettings } from '../types.js';

type ShellDialect = NonNullable<ShellSettings['dialect']> | 'unknown';
type ShellProfileSettings = Pick<ShellSettings, 'executable' | 'dialect'>;

export interface ShellExecutionContext {
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  settings?: ShellProfileSettings;
}

let configured: ShellProfileSettings | undefined;
let gitBashPath: { key: string; executable: string } | undefined;

export function configureShellExecution(settings: ShellProfileSettings | undefined): void {
  configured = settings?.executable ? { executable: settings.executable, dialect: settings.dialect } : undefined;
  gitBashPath = undefined;
}

function inferDialect(executable: string): ShellDialect {
  const name = path.win32.basename(executable.replaceAll('/', '\\')).replace(/\.exe$/iu, '').toLowerCase();
  if (name === 'cmd') return 'cmd';
  if (name === 'pwsh' || name === 'powershell') return 'powershell';
  if (name === 'fish') return 'fish';
  if (['sh', 'ash', 'bash', 'dash', 'ksh', 'mksh', 'zsh'].includes(name)) return 'posix';
  return 'unknown';
}

function nativeGitBashPath(environment: NodeJS.ProcessEnv): string {
  const shell = environment.SHELL || '/bin/bash';
  if (/^[a-z]:[\\/]/iu.test(shell)) return shell;
  const key = `${shell}\n${environment.PATH ?? environment.Path ?? ''}`;
  if (gitBashPath?.key === key) return gitBashPath.executable;
  try {
    const executable = execFileSync('cygpath.exe', ['-w', shell], {
      env: environment, encoding: 'utf8', timeout: 1500, windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!/^[a-z]:[\\/]/iu.test(executable)) throw new Error('Expected a Windows shell path');
    gitBashPath = { key, executable };
    return executable;
  } catch {
    throw new Error('Git Bash was detected but its shell path could not be resolved. Set shell.executable to the full Windows path of bash.exe.');
  }
}

export function getShellExecutionProfile(context: ShellExecutionContext = {}): { executable: string; dialect: ShellDialect } {
  const environment = context.environment ?? process.env;
  const platform = context.platform ?? process.platform;
  const settings = context.settings ?? configured;
  const executable = settings?.executable ?? (platform === 'win32'
    ? environment.MSYSTEM ? nativeGitBashPath(environment) : environment.ComSpec || environment.COMSPEC || 'cmd.exe'
    : environment.SHELL || '/bin/sh');
  return { executable, dialect: settings?.dialect ?? inferDialect(executable) };
}

class UnsupportedShellArgument extends Error {
  constructor(reason: string) {
    super(reason + '. Pass a single command string using the target shell syntax.');
  }
}

function isWindowsBatchTarget(command: string, cwd?: string, environment?: NodeJS.ProcessEnv): boolean {
  // The command field can contain arbitrary shell source. Only a single target
  // can be resolved before cmd runs it.
  const token = /^(?:"([^"]+)"|([^\s"&|<>^%!]+))$/u.exec(command.trim());
  if (!token) return true;
  const target = (token[1] ?? token[2]).replace(/[. ]+$/u, '');
  if (/[%!]/u.test(target)) return true;
  if (/\.(?:cmd|bat)$/iu.test(target)) return true;
  if (/\.(?:exe|com)$/iu.test(target)) return false;
  if (/^(?:npm|npx|yarn|yarnpkg|pnpm|pnpx|corepack)$/iu.test(path.win32.basename(target))) return true;

  // Only launch sites know the child working directory and PATH. Previews
  // still reject explicit batch targets and known shims above.
  if (!cwd) return false;
  const env = environment ?? buildAutohandChildProcessEnv();
  // Node passes the first lexically sorted spelling of a Windows environment key.
  const keys = Object.keys(env).sort();
  const readEnv = (name: string) => env[keys.find(key => key.toUpperCase() === name) ?? name];
  const directories = /[\\/]/u.test(target) ? [cwd] : [cwd, ...(readEnv('PATH') ?? '').split(';')];
  const extensions = (readEnv('PATHEXT') || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';');
  for (const directory of directories) {
    const base = path.resolve(cwd, directory.replace(/^"|"$/gu, ''), target);
    for (const extension of extensions) {
      if (statSync(base + extension, { throwIfNoEntry: false })?.isFile()) {
        return extension === '.cmd' || extension === '.bat';
      }
    }
  }
  return false;
}

function quoteShellArgument(value: string, dialect: ShellDialect): string {
  if (dialect === 'unknown') {
    if (value && !/[^\w./-]/u.test(value)) return value;
    throw new UnsupportedShellArgument('Unrecognised shell cannot quote this argument');
  }
  if (dialect === 'powershell' && (value === '' || value.includes('"'))) {
    throw new UnsupportedShellArgument('PowerShell cannot reliably pass empty arguments or embedded double quotes to native programs');
  }
  if (dialect === 'cmd' && /[\r\n]/u.test(value)) {
    throw new UnsupportedShellArgument('cmd.exe cannot pass an argument containing a newline');
  }
  const bareWord = dialect === 'posix' ? /^[\w./:,+@%-][\w./:=,+@%-]*$/u : /^[\w./:+-][\w./:=+-]*$/u;
  if (bareWord.test(value)) return value;
  if (dialect === 'fish') return "'" + value.replace(/[\\']/gu, '\\$&') + "'";
  if (dialect === 'powershell') return `'${value.replace(/['\u2018-\u201b]/gu, "'$&")}'`;
  if (dialect === 'posix') return `'${value.replaceAll("'", "'\\''")}'`;

  // Windows argv parsing doubles backslashes before a quote or the closing delimiter.
  const escaped = value.replace(/\\+|"/gu, (match: string, offset: number) => {
    if (match === '"') return '\\"';
    const next = value[offset + match.length];
    return next === undefined || next === '"' ? match + match : match;
  });
  const quoted = `"${escaped}"`;
  // Embedded quotes toggle cmd's parser independently of the child's argv parser.
  // In that case protect every cmd metacharacter outside of cmd quote mode.
  return /["%!]/u.test(value) ? quoted.replace(/[\s"%!^&|<>()]/gu, '^$&') : quoted;
}

/** The command field is shell source. Each separate argument is literal data. */
export function formatShellCommand(
  command: string, args: readonly string[] = [], cwd?: string, env?: NodeJS.ProcessEnv,
): string {
  if (!args.length) return command;
  const { dialect } = getShellExecutionProfile();
  if (dialect === 'cmd' && args.some(arg => /["%^&|<>!\r\n]/u.test(arg)) && isWindowsBatchTarget(command, cwd, env)) {
    throw new UnsupportedShellArgument('Windows batch commands cannot safely pass this argument');
  }
  return [command, ...args.map(arg => quoteShellArgument(arg, dialect))].join(' ');
}

/** A rejected call still needs a label in the transcript and loop bookkeeping. */
export function describeShellCommand(command: string, args: readonly string[] = []): string {
  try {
    return formatShellCommand(command, args);
  } catch (error) {
    if (!(error instanceof UnsupportedShellArgument)) throw error;
    return JSON.stringify([command, ...args]);
  }
}

export function resolveShellExecution(command: string, context: ShellExecutionContext = {}): { file: string; args: string[]; dialect: ShellDialect; windowsVerbatimArguments?: boolean } {
  const profile = getShellExecutionProfile(context);
  const args = profile.dialect === 'cmd' ? ['/d', '/s', '/c', `"${command}"`]
    : profile.dialect === 'powershell' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command]
      : ['-lc', command];
  return { file: profile.executable, args, dialect: profile.dialect,
    ...(profile.dialect === 'cmd' ? { windowsVerbatimArguments: true } : {}) };
}
