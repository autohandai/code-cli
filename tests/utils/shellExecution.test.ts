import { afterEach, describe, expect, it } from 'vitest';
import { configureShellExecution, formatShellCommand, resolveShellExecution } from '../../src/utils/shellExecution.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from '../../src/actions/command.js';
import { executeShellCommandAsync, executeStreamingShellCommand } from '../../src/ui/shellCommand.js';
import { withCommandCoordination } from '../../src/session/peers/CommandCoordinationGate.js';
import type { ResourceCommand, ResourceCoordinatorClient } from '../../src/session/peers/ResourceCoordinator.js';

afterEach(() => configureShellExecution(undefined));

describe('shell execution profiles', () => {
  it.skipIf(process.platform === 'win32')('uses the selected shell for command tools and foreground execution', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'autohand-shell-profile-'));
    try {
      const executable = path.join(directory, 'chosen shell');
      await writeFile(executable, '#!/bin/sh\nprintf "PROFILE_SELECTED\\n"\nexec /bin/sh "$@"\n', { mode: 0o755 });
      configureShellExecution({ executable, dialect: 'posix' });
      const command = await runCommand('printf hello', [], directory, { shell: true });
      expect(command.stdout).toContain('PROFILE_SELECTED');
      expect(command.stdout).toContain('hello');
      const foreground = await executeShellCommandAsync('printf hello', directory);
      expect(foreground.output).toContain('PROFILE_SELECTED');
      const streaming = await executeStreamingShellCommand('printf hello', directory, { preferPty: false });
      expect(streaming.output).toContain('PROFILE_SELECTED');
      const checked: ResourceCommand[] = [];
      const coordinator = {
        commandRequirements: async (command: ResourceCommand) => { checked.push(command); return []; },
        beginLaunch: async () => {}, publishLaunch: async () => {}, finishLaunch: async () => {},
      } as ResourceCoordinatorClient;
      await withCommandCoordination({ coordinator }, () => executeShellCommandAsync('printf hello', directory));
      expect(checked[0]).toEqual({ file: 'printf hello', args: [], cwd: directory });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each([
    { dialect: 'posix', executable: 'sh', expected: String.raw`node 'two words' 'it'\''s $HOME' ''` },
    { dialect: 'cmd', executable: 'cmd.exe', expected: 'node "two words" "it\'s $HOME" ""' },
  ] as const)('renders literal arguments for $dialect', ({ dialect, executable, expected }) => {
    configureShellExecution({ executable, dialect });
    expect(formatShellCommand('node', ['two words', "it's $HOME", ''])).toBe(expected);
  });

  it('infers fish and preserves adjacent backslashes and apostrophes', () => {
    configureShellExecution({ executable: '/opt/bin/fish' });
    expect(resolveShellExecution('true').dialect).toBe('fish');
    expect(formatShellCommand('tool', ["a\\'b c", ''])).toBe("tool 'a\\\\\\'b c' ''");
  });

  it('only appends plain words to an unrecognised shell', () => {
    configureShellExecution({ executable: '/opt/bin/nu' });
    expect(formatShellCommand('tool', ['--version'])).toBe('tool --version');
    expect(formatShellCommand('tool | other')).toBe('tool | other');
    for (const arg of ['two words', '', '$value', 'x|y', "a'b", 'x\n']) {
      expect(() => formatShellCommand('tool', [arg])).toThrow(/single command string/i);
    }
  });

  it.each(['worker.CmD', '"C:\\Program Files\\worker.BAT"', 'npm', 'NPX', 'yarn', 'pnpm'])(
    'rejects arguments that a Windows batch target %s could reinterpret', target => {
      configureShellExecution({ executable: 'cmd.exe' });
      expect(formatShellCommand(target, ['two words'])).toBe(target + ' "two words"');
      for (const char of ['"', '%', '^', '&', '|', '<', '>', '\r', '\n']) {
        expect(() => formatShellCommand(target, ['a' + char + 'b'])).toThrow(/single command string/i);
      }
    });

  it('checks extensionless batch targets in the child working directory', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'batch-target-'));
    try {
      await writeFile(path.join(directory, 'local-tool.cmd'), '@echo off');
      configureShellExecution({ executable: 'cmd.exe' });
      await expect(runCommand('local-tool', ['a&b'], directory, { shell: true })).rejects.toThrow(/batch.*single command string/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('resolves extensionless targets using the child PATH and PATHEXT order', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'batch-path-'));
    try {
      await writeFile(path.join(directory, 'local-tool.cmd'), '');
      await writeFile(path.join(directory, 'local-tool.exe'), '');
      configureShellExecution({ executable: 'cmd.exe' });
      const render = (PATHEXT: string) => formatShellCommand('local-tool', ['a&b'], process.cwd(), { Path: directory, PATHEXT });
      expect(render('.EXE;.CMD')).toBe('local-tool "a&b"');
      expect(() => render('.CMD;.EXE')).toThrow(/batch.*single command string/i);
      expect(() => formatShellCommand('local-tool', ['a&b'], process.cwd(), {
        path: directory, PathExt: '.CMD;.EXE',
      })).toThrow(/batch.*single command string/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['\n', '\r', '\r\n'])('rejects embedded line breaks for native cmd targets', newline => {
    configureShellExecution({ executable: 'cmd.exe' });
    expect(() => formatShellCommand('node.exe', ['a' + newline + 'b'])).toThrow(/newline.*single command string/i);
  });

  it.each(['powershell.exe', 'pwsh'])('rejects lossy native arguments under %s', executable => {
    configureShellExecution({ executable });
    for (const arg of ['', 'a"b']) {
      expect(() => formatShellCommand('node', [arg])).toThrow(/PowerShell.*single command string/i);
    }
  });

  it('quotes native Windows argv and protects cmd operators around embedded quotes', () => {
    configureShellExecution({ executable: 'cmd.exe' });
    expect(formatShellCommand('node', ['has space\\', 'a"&b', '%PATH%']))
      .toBe(String.raw`node "has space\\" ^"a\^"^&b^" ^"^%PATH^%^"`);
  });

  it('preserves PowerShell string literals including typographic apostrophes', () => {
    configureShellExecution({ executable: 'pwsh' });
    expect(formatShellCommand('Write-Output', ['that’s $HOME | it']))
      .toBe("Write-Output 'that'’s $HOME | it'");
  });

  it.skipIf(process.platform !== 'win32')('round-trips cmd arguments through a native Node executable', async () => {
    configureShellExecution({ executable: 'cmd.exe' });
    const values = ['has space\\', 'a"&b', '%PATH%', "it's", '', '!literal!'];
    const result = await runCommand('node', ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...values], process.cwd(), {
      shell: true, timeout: 3_000,
    });
    expect(result.stdout.trim()).toBe(JSON.stringify(values));
  });

  it.skipIf(process.platform !== 'win32')('round-trips PowerShell literals through the Windows shell', async () => {
    configureShellExecution({ executable: 'powershell.exe' });
    const values = ['two words', "it's $HOME", 'a&b'];
    const result = await runCommand('node', ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...values], process.cwd(), {
      shell: true, timeout: 3_000,
    });
    expect(result.stdout.trim()).toBe(JSON.stringify(values));
  });

  it.skipIf(process.platform === 'win32')('preserves shell source with an escaped trailing space', async () => {
    configureShellExecution({ executable: '/bin/sh' });
    const source = 'printf %s word\\ ';
    expect(formatShellCommand(source, [])).toBe(source);
    const result = await executeStreamingShellCommand(source, process.cwd(), { preferPty: false });
    expect(result.output).toBe('word ');
  });

  it('keeps a native Windows command in CMD when Git Bash is not selected', () => {
    expect(resolveShellExecution('echo hello', { platform: 'win32', environment: { ComSpec: 'C:\\Windows\\cmd.exe' } }))
      .toEqual({ file: 'C:\\Windows\\cmd.exe', args: ['/d', '/s', '/c', '"echo hello"'], dialect: 'cmd', windowsVerbatimArguments: true });
  });

  it('uses a Git Bash native executable rather than CMD', () => {
    expect(resolveShellExecution('printf "%s" "$VALUE"', { platform: 'win32', environment: {
      MSYSTEM: 'MINGW64', SHELL: 'C:\\Program Files\\Git\\bin\\bash.exe',
    } })).toEqual({ file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-lc', 'printf "%s" "$VALUE"'], dialect: 'posix' });
  });

  it('preserves spaces and quoting when PowerShell is explicitly selected', () => {
    configureShellExecution({ executable: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' });
    expect(resolveShellExecution('Write-Output "hello world"', { platform: 'win32', environment: {} }))
      .toEqual({ file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Write-Output "hello world"'], dialect: 'powershell' });
  });

  it('honors an explicitly configured POSIX shell on Unix', () => {
    configureShellExecution({ executable: '/bin/sh' });
    expect(resolveShellExecution('printf ok', { platform: 'linux', environment: { SHELL: '/bin/zsh' } }))
      .toEqual({ file: '/bin/sh', args: ['-lc', 'printf ok'], dialect: 'posix' });
  });
});
