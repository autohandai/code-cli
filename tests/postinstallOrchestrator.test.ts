/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runPostinstall } from '../scripts/postinstall.mjs';

const roots: string[] = [];

const cursorState = `
const getActiveCursor = () => (cursorDirty ? cursorPosition : undefined);
const activeCursor = cursorDirty ? cursorPosition : undefined;
`;
const originalLogUpdateSource = `function standard() {${cursorState}}\nfunction incremental() {${cursorState}}\n`;
const originalInkSource = `class Ink {
    resized = () => {
        const currentWidth = getWindowSize(this.options.stdout).columns;
        if (currentWidth < this.lastTerminalWidth) {
            // We clear the screen when decreasing terminal width to prevent duplicate overlapping re-renders.
            this.log.clear();
            this.lastOutput = '';
            this.lastOutputToRender = '';
        }
        this.calculateLayout();
        dom.emitLayoutListeners(this.rootNode);
        this.onRender();
        this.lastTerminalWidth = currentWidth;
    };
    onRender = () => {
        this.hasPendingThrottledRender = false;
        if (this.isUnmounted) {
            return;
        }
        if (this.isSuspended) {
            if (this.nextRenderCommit) {
                this.nextRenderCommit.resolve();
                this.nextRenderCommit = undefined;
            }
            return;
        }
        this.events.push('render');
        this.throttledLog('frame');
    };
    beginSuspend() {
        this.isSuspended = true;
        this.events.push('suspend');
    }
    unmount(error) {
        if (this.isUnmounted || this.isUnmounting) {
            return;
        }
        this.isUnmounting = true;
    }
    renderInteractiveFrame(output, outputHeight, staticOutput) {
        const hasStaticOutput = staticOutput !== '';
        const shouldClearTerminal = shouldClearTerminalForFrame({ isTty });
        if (shouldClearTerminal) {
            const sync = this.shouldSync();
        }
    }
}
`;

interface FixtureOptions {
  sourceCheckout?: boolean;
  includeNodePty?: boolean;
  helperMode?: number;
  inkVersion?: string;
  logUpdateSource?: string;
  inkSource?: string;
  withBuiltDist?: boolean;
}

function createInstallFixture(options: FixtureOptions = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'autohand-postinstall-')));
  roots.push(root);
  const packageRoot = path.join(root, 'node_modules', 'autohand-cli');
  const inkRoot = path.join(root, 'node_modules', 'ink');
  const nodePtyRoot = path.join(root, 'node_modules', 'node-pty');

  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({
    name: 'autohand-cli',
    version: '1.2.3',
    type: 'module',
  }));

  if (options.sourceCheckout !== false) {
    mkdirSync(path.join(packageRoot, '.git'));
  }

  if (options.withBuiltDist) {
    mkdirSync(path.join(packageRoot, 'dist'), { recursive: true });
    writeFileSync(path.join(packageRoot, 'dist', 'index.js'), [
      "if (process.argv[2] === '--help') { console.log('Commands:\\n  computer  Computer control'); process.exit(0); }",
      'process.exit(0);',
    ].join('\n'));
  }

  const logUpdate = path.join(inkRoot, 'build', 'log-update.js');
  const inkFile = path.join(inkRoot, 'build', 'ink.js');
  mkdirSync(path.dirname(logUpdate), { recursive: true });
  writeFileSync(path.join(inkRoot, 'package.json'), JSON.stringify({
    name: 'ink',
    version: options.inkVersion ?? '7.1.1',
    main: 'build/index.js',
  }));
  writeFileSync(path.join(inkRoot, 'build', 'index.js'), '');
  writeFileSync(logUpdate, options.logUpdateSource ?? originalLogUpdateSource);
  writeFileSync(inkFile, options.inkSource ?? originalInkSource);

  let helperPath: string | null = null;
  if (options.includeNodePty !== false) {
    const prebuildDir = path.join(nodePtyRoot, 'prebuilds', `${process.platform}-${process.arch}`);
    mkdirSync(prebuildDir, { recursive: true });
    writeFileSync(path.join(nodePtyRoot, 'package.json'), JSON.stringify({
      name: 'node-pty',
      version: '1.1.0',
    }));
    writeFileSync(path.join(prebuildDir, 'pty.node'), 'native placeholder');
    helperPath = path.join(prebuildDir, 'spawn-helper');
    writeFileSync(helperPath, '#!/bin/sh\nexit 0\n');
    if (process.platform !== 'win32') {
      chmodSync(helperPath, options.helperMode ?? 0o644);
    }
  }

  return { root, packageRoot, inkRoot, nodePtyRoot, logUpdate, inkFile, helperPath };
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('postinstall orchestrator', () => {
  it('keeps frozen predev installs and wires package.json postinstall to scripts/postinstall.mjs', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      files: string[];
      scripts: Record<string, string>;
    };
    expect(manifest.scripts.predev).toBe('bun install --frozen-lockfile');
    expect(manifest.scripts.postinstall).toBe('node scripts/postinstall.mjs');
    expect(manifest.files).toContain('scripts/postinstall.mjs');
  });

  it('repairs clean dependencies once and is idempotent on unchanged dependencies', async () => {
    const fixture = createInstallFixture({ sourceCheckout: true, helperMode: 0o644 });
    const cachedLogUpdate = path.join(fixture.root, 'cached-log-update.js');
    linkSync(fixture.logUpdate, cachedLogUpdate);

    const logs: string[] = [];
    const warns: string[] = [];
    const errors: string[] = [];

    const first = await runPostinstall({
      packageRoot: fixture.packageRoot,
      environment: {},
      log: (line: string) => logs.push(line),
      warn: (line: string) => warns.push(line),
      error: (line: string) => errors.push(line),
    });

    expect(first.ok).toBe(true);
    expect(first.phase).toBe('complete');
    expect(errors).toEqual([]);
    expect(warns).toEqual([]);
    expect(first.required.ink.result).toEqual({
      status: 'patched',
      patchedFiles: [fixture.inkFile, fixture.logUpdate],
    });
    if (process.platform !== 'win32') {
      expect(first.required.nodePty.result).toEqual({
        status: 'repaired',
        repairedPaths: [fixture.helperPath],
      });
      expect(statSync(fixture.helperPath!).mode & 0o777).toBe(0o755);
    }
    expect(first.optional.zit?.result).toEqual({ status: 'skipped-development' });
    expect(first.optional.ahtraces?.result).toEqual({ status: 'skipped-development' });
    expect(first.optional.computerUse?.result).toEqual({ status: 'skipped-development' });
    expect(logs.some((line) => line.includes('AUTOHAND_INSTALL_COMPUTER_USE=1'))).toBe(true);
    expect(readFileSync(cachedLogUpdate, 'utf8')).toBe(originalLogUpdateSource);
    expect(readFileSync(fixture.logUpdate, 'utf8')).not.toContain('cursorDirty ? cursorPosition : undefined');

    const inkStatAfterFirst = statSync(fixture.inkFile);
    const logUpdateStatAfterFirst = statSync(fixture.logUpdate);

    const second = await runPostinstall({
      packageRoot: fixture.packageRoot,
      environment: {},
      log: () => {},
      warn: () => {},
      error: () => {},
    });

    expect(second.ok).toBe(true);
    expect(second.required.ink.result).toEqual({ status: 'unchanged', patchedFiles: [] });
    if (process.platform !== 'win32') {
      expect(second.required.nodePty.result).toEqual({ status: 'unchanged', repairedPaths: [] });
    }
    expect(statSync(fixture.inkFile).ino).toBe(inkStatAfterFirst.ino);
    expect(statSync(fixture.logUpdate).ino).toBe(logUpdateStatAfterFirst.ino);
  });

  it('handles partially installed dependencies cleanly (missing node-pty or only one patch needed)', async () => {
    const missingPty = createInstallFixture({ includeNodePty: false, sourceCheckout: true });
    const missingPtyResult = await runPostinstall({
      packageRoot: missingPty.packageRoot,
      environment: {},
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(missingPtyResult.ok).toBe(true);
    if (process.platform !== 'win32') {
      expect(missingPtyResult.required.nodePty.result).toEqual({
        status: 'skipped-missing',
        repairedPaths: [],
      });
    }
    expect(missingPtyResult.required.ink.result?.status).toBe('patched');

    const preExecutablePty = createInstallFixture({ helperMode: 0o755, sourceCheckout: true });
    const partialResult = await runPostinstall({
      packageRoot: preExecutablePty.packageRoot,
      environment: {},
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(partialResult.ok).toBe(true);
    if (process.platform !== 'win32') {
      expect(partialResult.required.nodePty.result).toEqual({
        status: 'unchanged',
        repairedPaths: [],
      });
    }
    expect(partialResult.required.ink.result?.status).toBe('patched');
  });

  it('overlaps independent required patches and overlaps all three optional helper checks concurrently', async () => {
    const events: string[] = [];
    const nodePtyGate = createDeferred();
    const inkGate = createDeferred();
    const zitGate = createDeferred<{ status: string }>();
    const ahtracesGate = createDeferred<{ status: string }>();
    const computerGate = createDeferred<{ status: string }>();

    const runPromise = runPostinstall({
      packageRoot: process.cwd(),
      environment: {},
      log: () => {},
      warn: () => {},
      error: () => {},
      tasks: {
        nodePty: async () => {
          events.push('start:node-pty');
          await nodePtyGate.promise;
          events.push('end:node-pty');
          return { status: 'unchanged', repairedPaths: [] };
        },
        ink: async () => {
          events.push('start:ink');
          await inkGate.promise;
          events.push('end:ink');
          return { status: 'unchanged', patchedFiles: [] };
        },
        zit: async () => {
          events.push('start:zit');
          return zitGate.promise;
        },
        ahtraces: async () => {
          events.push('start:ahtraces');
          return ahtracesGate.promise;
        },
        computerUse: async () => {
          events.push('start:computer-use');
          return computerGate.promise;
        },
      },
    });

    await vi.waitFor(() => {
      expect(events).toEqual(['start:node-pty', 'start:ink']);
    });

    nodePtyGate.resolve();
    inkGate.resolve();

    await vi.waitFor(() => {
      expect(events).toContain('start:zit');
      expect(events).toContain('start:ahtraces');
      expect(events).toContain('start:computer-use');
    });

    zitGate.resolve({ status: 'skipped-development' });
    ahtracesGate.resolve({ status: 'skipped-development' });
    computerGate.resolve({ status: 'skipped-development' });

    const summary = await runPromise;
    expect(summary.ok).toBe(true);
    expect(summary.phase).toBe('complete');
  });

  it('aborts before optional helpers when a required patch fails and reports the failure clearly', async () => {
    const fixture = createInstallFixture({ inkVersion: '8.0.0', sourceCheckout: true });
    const optionalRan = vi.fn();
    const errors: string[] = [];

    const summary = await runPostinstall({
      packageRoot: fixture.packageRoot,
      environment: {},
      log: () => {},
      warn: () => {},
      error: (line: string) => errors.push(line),
      tasks: {
        zit: optionalRan,
        ahtraces: optionalRan,
        computerUse: optionalRan,
      },
    });

    expect(summary.ok).toBe(false);
    expect(summary.phase).toBe('required');
    expect(optionalRan).not.toHaveBeenCalled();
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].step).toBe('ink');
    expect(errors[0]).toContain('Could not repair Ink cursor intent');
    expect(errors[0]).toContain('requires 7.1.1; found 8.0.0');
  });

  it('reports every optional helper failure in deterministic order after all concurrent helpers settle', async () => {
    const errors: string[] = [];
    const summary = await runPostinstall({
      packageRoot: process.cwd(),
      environment: {},
      log: () => {},
      warn: () => {},
      error: (line: string) => errors.push(line),
      tasks: {
        nodePty: async () => ({ status: 'unchanged', repairedPaths: [] }),
        ink: async () => ({ status: 'unchanged', patchedFiles: [] }),
        zit: async () => {
          throw new Error('zit network failure');
        },
        ahtraces: async () => {
          throw new Error('ahtraces checksum mismatch');
        },
        computerUse: async () => ({ status: 'failed-optional' }),
      },
    });

    expect(summary.ok).toBe(false);
    expect(summary.phase).toBe('optional');
    expect(summary.failures.map((failure) => failure.step)).toEqual(['zit', 'ahtraces']);
    expect(errors).toEqual([
      'Could not prepare Zit: zit network failure',
      'Could not install ahtraces: ahtraces checksum mismatch',
    ]);
  });

  it('respects source-checkout opt-ins and published opt-out environment variables', async () => {
    const unbuiltCheckout = createInstallFixture({ sourceCheckout: true, withBuiltDist: false });
    const unbuiltErrors: string[] = [];
    const unbuiltSummary = await runPostinstall({
      packageRoot: unbuiltCheckout.packageRoot,
      environment: { AUTOHAND_INSTALL_COMPUTER_USE: '1' },
      log: () => {},
      warn: () => {},
      error: (line: string) => unbuiltErrors.push(line),
    });
    expect(unbuiltSummary.ok).toBe(false);
    expect(unbuiltSummary.failures.map((failure) => failure.step)).toEqual(['computer-use']);
    expect(unbuiltErrors[0]).toContain('Build Autohand before forcing the computer-use postinstall');

    const builtCheckout = createInstallFixture({ sourceCheckout: true, withBuiltDist: true });
    const runComputerUseCli = vi.fn(async () => ({ status: 'completed' }));
    const optInSummary = await runPostinstall({
      packageRoot: builtCheckout.packageRoot,
      environment: { AUTOHAND_INSTALL_CUA_DRIVER: '1' },
      runComputerUseCli,
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(optInSummary.ok).toBe(true);
    expect(runComputerUseCli).toHaveBeenCalledOnce();
    expect(optInSummary.optional.zit?.result).toEqual({ status: 'skipped-development' });
    expect(optInSummary.optional.ahtraces?.result).toEqual({ status: 'skipped-development' });

    const published = createInstallFixture({ sourceCheckout: false, withBuiltDist: false });
    const optOutSummary = await runPostinstall({
      packageRoot: published.packageRoot,
      environment: {
        AUTOHAND_SKIP_ZIT_INSTALL: '1',
        AUTOHAND_SKIP_AHTRACES_INSTALL: '1',
        AUTOHAND_SKIP_COMPUTER_CONTROL_INSTALL: '1',
      },
      log: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(optOutSummary.ok).toBe(true);
    expect(optOutSummary.optional.zit?.result).toEqual({ status: 'skipped' });
    expect(optOutSummary.optional.ahtraces?.result).toEqual({ status: 'skipped' });
    expect(optOutSummary.optional.computerUse?.result).toEqual({ status: 'skipped-disabled' });
  });

  it('runs end-to-end via node scripts/postinstall.mjs and exits non-zero on required failure', () => {
    const workspaceOutput = execFileSync(process.execPath, ['scripts/postinstall.mjs'], {
      encoding: 'utf8',
      env: { ...process.env, AUTOHAND_POSTINSTALL_TIMING: '1' },
    });
    expect(workspaceOutput).toContain('Postinstall completed in');

    const broken = createInstallFixture({ inkVersion: '8.0.0', sourceCheckout: true });
    const scriptsDir = path.join(broken.packageRoot, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    for (const filename of [
      'postinstall.mjs',
      'ensure-node-pty-helper-permissions.mjs',
      'ensure-ink-cursor-intent.mjs',
      'install-zit.mjs',
      'install-ahtraces.mjs',
      'install-computer-use.mjs',
    ]) {
      copyFileSync(path.resolve('scripts', filename), path.join(scriptsDir, filename));
    }

    const failed = spawnSync(process.execPath, [path.join(scriptsDir, 'postinstall.mjs')], {
      cwd: broken.packageRoot,
      encoding: 'utf8',
    });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('Could not repair Ink cursor intent');
  });
});
