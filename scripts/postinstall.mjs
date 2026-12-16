#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureInkCursorIntent } from './ensure-ink-cursor-intent.mjs';
import { ensureNodePtyHelperPermissions } from './ensure-node-pty-helper-permissions.mjs';
import { installAhTraces } from './install-ahtraces.mjs';
import { installComputerUsePostinstall } from './install-computer-use.mjs';
import { installZit, ZIT_VERSION } from './install-zit.mjs';

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function runTimedTask(run) {
  const startedAt = performance.now();
  try {
    const result = await run();
    return {
      ok: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      result,
    };
  } catch (error) {
    return {
      ok: false,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      error,
    };
  }
}

export async function runPostinstall(options = {}) {
  const startedAt = performance.now();
  const packageRoot = options.packageRoot
    ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  const log = options.log ?? console.log;
  const warn = options.warn ?? console.warn;
  const reportError = options.error ?? console.error;
  const tasks = options.tasks ?? {};

  const runNodePty = tasks.nodePty ?? (() => ensureNodePtyHelperPermissions({
    packageRoot,
    nodePtyRoot: options.nodePtyRoot,
    platform,
    architecture,
  }));
  const runInk = tasks.ink ?? (() => ensureInkCursorIntent({
    packageRoot,
    inkRoot: options.inkRoot,
  }));

  const [nodePty, ink] = await Promise.all([
    runTimedTask(runNodePty),
    runTimedTask(runInk),
  ]);

  const failures = [];
  if (!nodePty.ok) {
    const message = errorMessage(nodePty.error);
    reportError(`Could not repair node-pty helper permissions: ${message}`);
    failures.push({ step: 'node-pty', message, error: nodePty.error });
  }
  if (!ink.ok) {
    const message = errorMessage(ink.error);
    reportError(`Could not repair Ink cursor intent: ${message}`);
    failures.push({ step: 'ink', message, error: ink.error });
  }

  if (failures.length > 0) {
    return {
      ok: false,
      phase: 'required',
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      required: { nodePty, ink },
      optional: {},
      failures,
    };
  }

  const runZit = tasks.zit ?? (() => installZit({
    packageRoot,
    platform,
    architecture,
    environment,
    fetchImpl: options.fetchImpl,
    releaseBaseUrl: options.zitReleaseBaseUrl,
  }));
  const runAhTraces = tasks.ahtraces ?? (() => installAhTraces({
    packageRoot,
    platform,
    architecture,
    environment,
    fetchImpl: options.fetchImpl,
    releaseBaseUrl: options.ahtracesReleaseBaseUrl,
  }));
  const runComputerUse = tasks.computerUse ?? (() => installComputerUsePostinstall({
    packageRoot,
    environment,
    warn,
    runCli: options.runComputerUseCli,
  }));

  const [zit, ahtraces, computerUse] = await Promise.all([
    runTimedTask(runZit),
    runTimedTask(runAhTraces),
    runTimedTask(runComputerUse),
  ]);

  if (zit.ok) {
    if (zit.result?.status === 'installed' || zit.result?.status === 'existing') {
      log(`Zit ${ZIT_VERSION} is available for autohand --zit.`);
    } else if (zit.result?.status === 'unsupported') {
      warn('Zit has no native binary for this platform. See https://getzit.org.');
    }
  } else {
    const message = errorMessage(zit.error);
    reportError(`Could not prepare Zit: ${message}`);
    failures.push({ step: 'zit', message, error: zit.error });
  }

  if (ahtraces.ok) {
    if (ahtraces.result?.status === 'installed') {
      log(`Installed ahtraces from the verified ${ahtraces.result.assetName} release asset.`);
    }
  } else {
    const message = errorMessage(ahtraces.error);
    reportError(`Could not install ahtraces: ${message}`);
    failures.push({ step: 'ahtraces', message, error: ahtraces.error });
  }

  if (computerUse.ok) {
    if (computerUse.result?.status === 'skipped-unsupported') {
      log('Computer control arrives in the next release');
    } else if (computerUse.result?.status === 'skipped-development') {
      log(
        'Skipping Autohand Computer Use postinstall in a source checkout. '
        + 'Set AUTOHAND_INSTALL_COMPUTER_USE=1 to install it after building.',
      );
    }
  } else {
    const message = errorMessage(computerUse.error);
    reportError(`Could not install Autohand Computer Use: ${message}`);
    failures.push({ step: 'computer-use', message, error: computerUse.error });
  }

  const durationMs = Number((performance.now() - startedAt).toFixed(2));
  if (options.timing === true || environment.AUTOHAND_POSTINSTALL_TIMING === '1') {
    log(
      `Postinstall completed in ${durationMs}ms `
      + `(node-pty=${nodePty.durationMs}ms, ink=${ink.durationMs}ms, `
      + `zit=${zit.durationMs}ms, ahtraces=${ahtraces.durationMs}ms, `
      + `computer-use=${computerUse.durationMs}ms)`,
    );
  }

  return {
    ok: failures.length === 0,
    phase: failures.length === 0 ? 'complete' : 'optional',
    durationMs,
    required: { nodePty, ink },
    optional: { zit, ahtraces, computerUse },
    failures,
  };
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const candidates = [path.resolve(entry)];
  try {
    candidates.push(realpathSync(entry));
  } catch {
    // Ignore if entry cannot be realpath-resolved.
  }
  return candidates.some((candidate) => import.meta.url === pathToFileURL(candidate).href);
}

if (isMainModule()) {
  const summary = await runPostinstall();
  if (!summary.ok) {
    process.exitCode = 1;
  }
}
