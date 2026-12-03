/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  DEFAULT_SHELL_TIMEOUT_MS,
  ensureNodePtyHelperExecutable,
  executeStreamingShellCommand,
  getDirectoryEntriesCacheSizeForTests,
  getShellCommandSuggestions,
  isImmediateCommand,
  isShellCommand,
  parseShellCommand,
  setNodePtyLoaderForTests,
  supportsPtyExecution,
} from '../../src/ui/shellCommand.js';

const originalAutohandHome = process.env.AUTOHAND_HOME;
const originalCodexHome = process.env.CODEX_HOME;

async function waitForProcessId(filePath: string, timeoutMs = 10_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const pid = Number.parseInt(readFileSync(filePath, 'utf8').trim(), 10);
      if (Number.isSafeInteger(pid) && pid > 0) return pid;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for a process ID in ${filePath}`);
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForProcessExit(pid: number, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isProcessRunning(pid)) {
    if (Date.now() >= deadline) throw new Error(`Process ${pid} did not exit`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(() => {
  setNodePtyLoaderForTests();
  vi.restoreAllMocks();
  if (originalAutohandHome === undefined) {
    delete process.env.AUTOHAND_HOME;
  } else {
    process.env.AUTOHAND_HOME = originalAutohandHome;
  }

  if (originalCodexHome === undefined) {
    delete process.env.CODEX_HOME;
  } else {
    process.env.CODEX_HOME = originalCodexHome;
  }
});

describe('isImmediateCommand', () => {
  describe('shell commands', () => {
    it('should return true for shell commands starting with !', () => {
      expect(isImmediateCommand('!ls')).toBe(true);
      expect(isImmediateCommand('! git status')).toBe(true);
      expect(isImmediateCommand('  !npm test  ')).toBe(true);
    });

    it('should return false for ! alone', () => {
      expect(isImmediateCommand('!')).toBe(false);
      expect(isImmediateCommand('  !  ')).toBe(false);
    });
  });

  describe('slash commands', () => {
    it('should return true for valid slash commands', () => {
      expect(isImmediateCommand('/help')).toBe(true);
      expect(isImmediateCommand('/model')).toBe(true);
      expect(isImmediateCommand('/quit')).toBe(true);
      expect(isImmediateCommand('  /exit  ')).toBe(true);
    });

    it('should return false for / alone', () => {
      expect(isImmediateCommand('/')).toBe(false);
      expect(isImmediateCommand('  /  ')).toBe(false);
    });
  });

  describe('file paths starting with /', () => {
    it('should return false for macOS screenshot paths', () => {
      // This is the exact format macOS Terminal pastes when you take a screenshot
      expect(isImmediateCommand('/var/folders/t1/2g8dxmj56vqd9qx_f0h1xs7r0000gn/T/TemporaryItems/NSIRD_screencaptureui_tW95AB/Screenshot 2025-01-15 at 10.30.45 AM.png')).toBe(false);
    });

    it('should return false for common Unix path prefixes', () => {
      expect(isImmediateCommand('/Users/igor/test.png')).toBe(false);
      expect(isImmediateCommand('/home/user/file.txt')).toBe(false);
      expect(isImmediateCommand('/tmp/screenshot.png')).toBe(false);
      expect(isImmediateCommand('/var/log/app.log')).toBe(false);
      expect(isImmediateCommand('/opt/homebrew/bin/node')).toBe(false);
      expect(isImmediateCommand('/etc/hosts')).toBe(false);
      expect(isImmediateCommand('/usr/local/bin/bun')).toBe(false);
    });

    it('should return false for paths with file extensions', () => {
      expect(isImmediateCommand('/path/to/file.png')).toBe(false);
      expect(isImmediateCommand('/path/to/file.jpg')).toBe(false);
      expect(isImmediateCommand('/path/to/file.txt')).toBe(false);
      expect(isImmediateCommand('/path/to/file.md')).toBe(false);
    });

    it('should return false for paths with nested slashes', () => {
      expect(isImmediateCommand('/a/b/c')).toBe(false);
      expect(isImmediateCommand('/some/nested/path')).toBe(false);
    });
  });

  describe('regular text', () => {
    it('should return false for regular text', () => {
      expect(isImmediateCommand('hello world')).toBe(false);
      expect(isImmediateCommand('fix the bug')).toBe(false);
      expect(isImmediateCommand('')).toBe(false);
      expect(isImmediateCommand('   ')).toBe(false);
    });
  });
});

describe('isShellCommand', () => {
  it('should return true for shell commands', () => {
    expect(isShellCommand('!ls')).toBe(true);
    expect(isShellCommand('!git status')).toBe(true);
  });

  it('should return false for non-shell commands', () => {
    expect(isShellCommand('ls')).toBe(false);
    expect(isShellCommand('/help')).toBe(false);
    expect(isShellCommand('!')).toBe(false);
  });
});

describe('parseShellCommand', () => {
  it('should parse shell commands correctly', () => {
    expect(parseShellCommand('!ls')).toBe('ls');
    expect(parseShellCommand('!git status')).toBe('git status');
    expect(parseShellCommand('  !npm test  ')).toBe('npm test');
  });

  it('should return empty string for non-shell commands', () => {
    expect(parseShellCommand('ls')).toBe('');
    expect(parseShellCommand('/help')).toBe('');
  });
});

describe('executeStreamingShellCommand', () => {
  it('bounds newline-free shell output without suppressing live stream chunks', async () => {
    const count = 2 * 1024 * 1024;
    const script = `process.stdout.write('shell-start' + 'x'.repeat(${count}) + 'shell-end')`;
    let streamedLength = 0;
    const result = await executeStreamingShellCommand(
      `'${process.execPath.replaceAll("'", "'\\''")}' -e '${script.replaceAll("'", "'\\''")}'`,
      tmpdir(),
      { preferPty: false, onStdout: (chunk) => { streamedLength += chunk.length; } },
    );

    expect(result.success).toBe(true);
    expect(result.output?.length).toBeLessThanOrEqual(1024 * 1024 + 128);
    expect(result.output?.startsWith('shell-start')).toBe(true);
    expect(result.output?.endsWith('shell-end')).toBe(true);
    expect(result.output).toContain('[output truncated:');
    expect(streamedLength).toBe(count + 'shell-startshell-end'.length);
  });

  it('repairs the node-pty native helper before PTY execution', async () => {
    const nodePtyRoot = mkdtempSync(join(tmpdir(), 'autohand-node-pty-runtime-'));
    const nativeDirectory = join(nodePtyRoot, 'prebuilds', 'darwin-arm64');
    const helperPath = join(nativeDirectory, 'spawn-helper');

    try {
      mkdirSync(nativeDirectory, { recursive: true });
      writeFileSync(join(nativeDirectory, 'pty.node'), 'native module placeholder');
      writeFileSync(helperPath, '#!/bin/sh\nexit 0\n');
      chmodSync(helperPath, 0o644);

      await expect(ensureNodePtyHelperExecutable({
        nodePtyRoot,
        platform: 'darwin',
        architecture: 'arm64',
      })).resolves.toBe(true);
      expect(statSync(helperPath).mode & 0o777).toBe(0o755);
    } finally {
      rmSync(nodePtyRoot, { recursive: true, force: true });
    }
  });

  // node-pty builds spawn-helper only for macOS; a Linux build is pty.node on its own.
  it.each([
    ['a source build', join('build', 'Release')],
    ['a prebuild', join('prebuilds', 'linux-x64')],
  ])('enables PTY execution on Linux from %s without a spawn helper', async (_label, nativeDirectory) => {
    const nodePtyRoot = mkdtempSync(join(tmpdir(), 'autohand-node-pty-linux-'));

    try {
      mkdirSync(join(nodePtyRoot, nativeDirectory), { recursive: true });
      writeFileSync(join(nodePtyRoot, nativeDirectory, 'pty.node'), 'native module placeholder');

      await expect(ensureNodePtyHelperExecutable({
        nodePtyRoot,
        platform: 'linux',
        architecture: 'x64',
      })).resolves.toBe(true);
    } finally {
      rmSync(nodePtyRoot, { recursive: true, force: true });
    }
  });

  it('still requires the spawn helper on macOS', async () => {
    const nodePtyRoot = mkdtempSync(join(tmpdir(), 'autohand-node-pty-darwin-'));
    const nativeDirectory = join(nodePtyRoot, 'build', 'Release');

    try {
      mkdirSync(nativeDirectory, { recursive: true });
      writeFileSync(join(nativeDirectory, 'pty.node'), 'native module placeholder');

      await expect(ensureNodePtyHelperExecutable({
        nodePtyRoot,
        platform: 'darwin',
        architecture: 'arm64',
      })).resolves.toBe(false);
    } finally {
      rmSync(nodePtyRoot, { recursive: true, force: true });
    }
  });

  it('disables PTY execution when the native helper layout is unavailable', async () => {
    const nodePtyRoot = mkdtempSync(join(tmpdir(), 'autohand-node-pty-missing-'));

    try {
      await expect(ensureNodePtyHelperExecutable({
        nodePtyRoot,
        platform: 'linux',
        architecture: 'x64',
      })).resolves.toBe(false);
    } finally {
      rmSync(nodePtyRoot, { recursive: true, force: true });
    }
  });

  it('accepts an already executable native helper without changing its mode', async () => {
    const nodePtyRoot = mkdtempSync(join(tmpdir(), 'autohand-node-pty-executable-'));
    const nativeDirectory = join(nodePtyRoot, 'build', 'Release');
    const helperPath = join(nativeDirectory, 'spawn-helper');

    try {
      mkdirSync(nativeDirectory, { recursive: true });
      writeFileSync(join(nativeDirectory, 'pty.node'), 'native module placeholder');
      writeFileSync(helperPath, '#!/bin/sh\nexit 0\n');
      chmodSync(helperPath, 0o500);

      await expect(ensureNodePtyHelperExecutable({
        nodePtyRoot,
        platform: 'linux',
        architecture: 'x64',
      })).resolves.toBe(true);
      expect(statSync(helperPath).mode & 0o777).toBe(0o500);
    } finally {
      rmSync(nodePtyRoot, { recursive: true, force: true });
    }
  });

  it('does not require executable helper permissions on Windows', async () => {
    await expect(ensureNodePtyHelperExecutable({
      nodePtyRoot: join(tmpdir(), 'autohand-node-pty-windows-missing'),
      platform: 'win32',
      architecture: 'x64',
    })).resolves.toBe(true);
  });

  it('maps CODEX_HOME to AUTOHAND_HOME for live shell commands', async () => {
    const autohandHome = join(tmpdir(), `autohand-shell-home-${Date.now()}`);
    process.env.AUTOHAND_HOME = autohandHome;
    process.env.CODEX_HOME = join(tmpdir(), 'inherited-codex-home');

    const script = 'console.log((process.env.AUTOHAND_HOME ?? "") + "\\n" + (process.env.CODEX_HOME ?? ""))';
    const result = await executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify(script)}`,
      tmpdir(),
      { preferPty: false }
    );

    expect(result.success).toBe(true);
    expect(result.output?.trim().split('\n')).toEqual([autohandHome, autohandHome]);
  });

  it('does not spawn when its signal is already aborted', async () => {
    const markerPath = join(tmpdir(), `autohand-shell-aborted-${Date.now()}`);
    const controller = new AbortController();
    controller.abort();
    const script = `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'spawned')`;

    const error = await executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify(script)}`,
      tmpdir(),
      { preferPty: false, signal: controller.signal }
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(existsSync(markerPath)).toBe(false);
  });

  it('aborts a non-PTY foreground command and preserves streamed output', async () => {
    const markerPath = join(tmpdir(), `autohand-shell-pid-${Date.now()}`);
    const controller = new AbortController();
    const script = [
      `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, String(process.pid))`,
      `process.stdout.write('started\\n')`,
      'setTimeout(() => process.exit(0), 500)',
    ].join(';');
    let streamedOutput = '';
    const commandPromise = executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify(script)}`,
      tmpdir(),
      {
        preferPty: false,
        signal: controller.signal,
        onStdout: (chunk) => {
          streamedOutput += chunk;
        },
      }
    );
    const pid = await waitForProcessId(markerPath);
    await vi.waitFor(() => expect(streamedOutput).toContain('started'));

    controller.abort();
    const error = await commandPromise.catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'AbortError', output: 'started\n' });
    await waitForProcessExit(pid);
  });

  it('forces an entire non-PTY foreground process group to exit after its grace period', async () => {
    const markerPath = join(tmpdir(), `autohand-shell-force-pid-${Date.now()}`);
    const controller = new AbortController();
    const stubbornChildScript = [
      "process.on('SIGTERM', () => {})",
      `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, String(process.pid))`,
      'setTimeout(() => process.exit(0), 800)',
    ].join(';');
    const script = [
      `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stubbornChildScript)}], { stdio: 'inherit' })`,
      'child.on(\'exit\', (code) => process.exit(code ?? 0))',
    ].join(';');
    const commandPromise = executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify(script)}`,
      tmpdir(),
      { preferPty: false, signal: controller.signal, killGracePeriodMs: 30 }
    );
    const pid = await waitForProcessId(markerPath);

    const abortedAt = Date.now();
    controller.abort();
    const error = await commandPromise.catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(Date.now() - abortedAt).toBeLessThan(500);
    await waitForProcessExit(pid);
  });

  it('keeps an already-started detached shell command alive after abort', async () => {
    const controller = new AbortController();
    const result = await executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify('setTimeout(() => process.exit(0), 1000)')}`,
      tmpdir(),
      { background: true, signal: controller.signal }
    );
    const pid = result.backgroundPid!;

    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(isProcessRunning(pid)).toBe(true);
    process.kill(pid, 'SIGTERM');
    await waitForProcessExit(pid);
  });

  it('kills a PTY and disposes handlers when aborted', async () => {
    let exitHandler: ((event: { exitCode: number; signal?: number }) => void) | undefined;
    const dataDispose = vi.fn();
    const exitDispose = vi.fn();
    const kill = vi.fn();
    setNodePtyLoaderForTests(async () => ({
      spawn: () => ({
        onData: () => ({ dispose: dataDispose }),
        onExit: (handler) => {
          exitHandler = handler;
          return { dispose: exitDispose };
        },
        kill,
      }),
    }));
    const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    try {
      const controller = new AbortController();
      const commandPromise = executeStreamingShellCommand('slow command', tmpdir(), {
        preferPty: true,
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(exitHandler).toBeDefined());

      controller.abort();
      setTimeout(() => exitHandler?.({ exitCode: 0 }), 50);
      const error = await commandPromise.catch((caught: unknown) => caught);

      expect(error).toMatchObject({ name: 'AbortError' });
      expect(kill).toHaveBeenCalledTimes(1);
      expect(dataDispose).toHaveBeenCalledTimes(1);
      expect(exitDispose).toHaveBeenCalledTimes(1);
    } finally {
      if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });

  describe('PTY runtime support', () => {
    // node-pty's read loop does not work under Bun: the PTY yields no data and
    // never fires onExit, so an awaited shell command hangs forever. Measured on
    // the same command and env: node exits in ~1.5s with 882 bytes, bun produces
    // 0 bytes and never exits. The CLI runs under Bun (`bun src/index.ts`), so
    // the PTY path has to be skipped there.
    it('reports PTY support per runtime', () => {
      expect(supportsPtyExecution({ node: '22.0.0' } as NodeJS.ProcessVersions)).toBe(true);
      expect(supportsPtyExecution({ node: '22.0.0', bun: '1.2.0' } as unknown as NodeJS.ProcessVersions)).toBe(false);
    });

    it('never spawns a PTY under Bun and still runs the command', async () => {
      const spawn = vi.fn(() => {
        throw new Error('PTY must not be spawned under Bun');
      });
      setNodePtyLoaderForTests(async () => ({ spawn }));

      const bunVersions = { ...process.versions, bun: '1.2.0' } as NodeJS.ProcessVersions;
      const versionsDescriptor = Object.getOwnPropertyDescriptor(process, 'versions')!;
      Object.defineProperty(process, 'versions', { configurable: true, value: bunVersions });
      const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });

      try {
        const script = 'process.stdout.write("ran-without-pty")';
        const result = await executeStreamingShellCommand(
          `${process.execPath} -e ${JSON.stringify(script)}`,
          tmpdir(),
          { preferPty: true },
        );

        expect(spawn).not.toHaveBeenCalled();
        expect(result).toMatchObject({ success: true, output: 'ran-without-pty' });
      } finally {
        Object.defineProperty(process, 'versions', versionsDescriptor);
        if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
        if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
        else delete (process.stdout as { isTTY?: boolean }).isTTY;
      }
    });
  });

  describe('PTY lifecycle diagnostics', () => {
    // A real session had a 2-second command sit in a PTY for 25+ minutes with no
    // output and no exit, and left nothing behind to diagnose it with. These lines
    // make the next occurrence answerable: did the child ever emit a byte, and
    // what pid should be inspected while it is still alive.
    function withTty<T>(run: () => Promise<T>): Promise<T> {
      const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
      const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      return run().finally(() => {
        if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
        if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
        else delete (process.stdout as { isTTY?: boolean }).isTTY;
      });
    }

    function fakePty(capture: {
      data?: (chunk: string) => void;
      exit?: (event: { exitCode: number; signal?: number }) => void;
    }) {
      return {
        spawn: () => ({
          pid: 4242,
          onData: (handler: (chunk: string) => void) => {
            capture.data = handler;
            return { dispose: vi.fn() };
          },
          onExit: (handler: (event: { exitCode: number; signal?: number }) => void) => {
            capture.exit = handler;
            return { dispose: vi.fn() };
          },
          kill: vi.fn(),
        }),
      };
    }

    it('bounds PTY capture while preserving the first and final output and all live chunks', async () => {
      const capture: Parameters<typeof fakePty>[0] = {};
      setNodePtyLoaderForTests(async () => fakePty(capture));
      let streamedLength = 0;
      const result = await withTty(async () => {
        const pending = executeStreamingShellCommand('verbose build', tmpdir(), {
          preferPty: true,
          onStdout: (chunk) => { streamedLength += chunk.length; },
        });
        await vi.waitFor(() => expect(capture.exit).toBeDefined());
        capture.data?.('pty-start');
        for (let index = 0; index < 32; index += 1) capture.data?.('x'.repeat(64 * 1024));
        capture.data?.('pty-end');
        capture.exit?.({ exitCode: 0 });
        return pending;
      });

      expect(result.success).toBe(true);
      expect(result.output?.length).toBeLessThanOrEqual(1024 * 1024 + 128);
      expect(result.output?.startsWith('pty-start')).toBe(true);
      expect(result.output?.endsWith('pty-end')).toBe(true);
      expect(result.output).toContain('[output truncated:');
      expect(streamedLength).toBe(2 * 1024 * 1024 + 'pty-startpty-end'.length);
    });

    async function runWithDebug(debugEnabled: boolean): Promise<string[]> {
      const previous = process.env.AUTOHAND_DEBUG;
      if (debugEnabled) process.env.AUTOHAND_DEBUG = '1';
      else delete process.env.AUTOHAND_DEBUG;

      const lines: string[] = [];
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      });
      const capture: Parameters<typeof fakePty>[0] = {};
      setNodePtyLoaderForTests(async () => fakePty(capture));

      try {
        await withTty(async () => {
          const pending = executeStreamingShellCommand('slow build', tmpdir(), { preferPty: true });
          await vi.waitFor(() => expect(capture.exit).toBeDefined());
          capture.data?.('compiling\r\n');
          capture.exit?.({ exitCode: 0 });
          return pending;
        });
      } finally {
        stderrSpy.mockRestore();
        if (previous === undefined) delete process.env.AUTOHAND_DEBUG;
        else process.env.AUTOHAND_DEBUG = previous;
      }
      return lines;
    }

    it('records spawn, first output, and exit when debugging is enabled', async () => {
      const lines = (await runWithDebug(true)).join('');

      expect(lines).toMatch(/\[pty\] spawn\b/);
      expect(lines).toContain('pid=4242');
      expect(lines).toMatch(/\[pty\] first-output\b/);
      expect(lines).toMatch(/\[pty\] exit\b/);
      expect(lines).toMatch(/code=0/);
    });

    it('stays silent when debugging is disabled', async () => {
      expect((await runWithDebug(false)).join('')).not.toContain('[pty]');
    });
  });

  it('falls back to non-PTY execution when native PTY startup fails', async () => {
    setNodePtyLoaderForTests(async () => ({
      spawn: () => {
        throw new Error('posix_spawnp failed');
      },
    }));
    const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });

    try {
      const script = 'process.stdout.write("fallback-ok")';
      const result = await executeStreamingShellCommand(
        `${process.execPath} -e ${JSON.stringify(script)}`,
        tmpdir(),
        { preferPty: true },
      );

      expect(result).toMatchObject({ success: true, output: 'fallback-ok' });
    } finally {
      if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });

  it('removes its abort listener after non-PTY completion', async () => {
    const controller = new AbortController();
    const addEventListener = vi.spyOn(controller.signal, 'addEventListener');
    const removeEventListener = vi.spyOn(controller.signal, 'removeEventListener');

    await executeStreamingShellCommand(
      `${process.execPath} -e ${JSON.stringify('process.exit(0)')}`,
      tmpdir(),
      { preferPty: false, signal: controller.signal }
    );

    expect(addEventListener).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('executeStreamingShellCommand PTY watchdog', () => {
  afterEach(() => {
    vi.useRealTimers();
    setNodePtyLoaderForTests();
  });

  it('kills a PTY command that never exits once the shell timeout elapses', async () => {
    vi.useFakeTimers();
    const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });

    const kill = vi.fn();
    setNodePtyLoaderForTests(async () => ({
      spawn: () => ({
        pid: 4242,
        onData: () => ({ dispose: vi.fn() }),
        onExit: () => ({ dispose: vi.fn() }),
        kill,
      }),
    }));

    try {
      const pending = executeStreamingShellCommand('sleep 999', tmpdir(), { preferPty: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(kill).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(DEFAULT_SHELL_TIMEOUT_MS);

      expect(kill).toHaveBeenCalledOnce();
      await expect(pending).resolves.toMatchObject({ success: false, error: expect.stringMatching(/timed out/i) });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });
});

describe('shell path completion cache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops expired directory listings instead of retaining every directory ever completed', () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), 'autohand-shell-cache-'));
    try {
      mkdirSync(join(root, 'alpha'));
      mkdirSync(join(root, 'beta'));

      getShellCommandSuggestions('! ls alpha/', { cwd: root });
      expect(getDirectoryEntriesCacheSizeForTests()).toBe(1);

      vi.advanceTimersByTime(60_000);
      getShellCommandSuggestions('! ls beta/', { cwd: root });

      expect(getDirectoryEntriesCacheSizeForTests()).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
