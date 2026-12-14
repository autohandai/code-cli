/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
// Assembly owns factory validation and provisioning. Code only selects the launcher.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { killAfter } from '../utils/processTimeout.js';

/** Schema versions this CLI knows how to hand to an Assembly launcher. */
const SUPPORTED_SCHEMA_VERSIONS = new Set(['assembly/v1']);

/** How long a launcher may ignore a forwarded shutdown signal before SIGKILL. */
const LAUNCHER_SHUTDOWN_GRACE_MS = 10_000;

const LAUNCHER_MISSING_MESSAGE =
  'Install an Assembly distribution with YAML factory support, or set ASSEMBLY_WEB_ROOT to its apps/web directory.';

/**
 * Root options that never configure an agent session, so a factory handoff can
 * ignore them. Anything outside this set is agent-scoped and cannot be honored
 * by the launcher, so it is rejected instead of silently dropped.
 */
const FACTORY_SAFE_OPTIONS = new Set([
  'config',
  'debug',
  'yes',
  'y',
  'dryRun',
  'unrestricted',
  'restricted',
  'offline',
  'bare',
  'daemon',
  'help',
  'version',
]);

export interface FactoryCliOption {
  /** Commander attribute name, e.g. `model`. */
  name: string;
  /** Commander flag string, e.g. `--model <model>`. */
  flags: string;
}

export interface FactoryLaunchRequest {
  positionalPrompt?: string;
  cliOptions?: readonly FactoryCliOption[];
}

export type FactoryLaunchOutcome =
  | { kind: 'not-a-factory' }
  | { kind: 'rejected'; message: string }
  | { kind: 'launched'; exitCode: number };

/**
 * Read the Assembly schema version from a YAML manifest.
 *
 * Returns `undefined` when the document is not an Assembly manifest, so the
 * caller can fall through to the Code config path. A document that does declare
 * an Assembly schema is validated strictly: malformed YAML and unsupported
 * versions raise instead of being silently treated as Code configuration.
 */
export function factoryConfigVersion(source: string): string | undefined {
  const doc = parseDocument(source, { prettyErrors: false });
  const declared = doc.get('schemaVersion');
  const version = typeof declared === 'string' ? declared : undefined;
  const declaresAssembly = version !== undefined
    ? version.startsWith('assembly/')
    : /^\s*schemaVersion:\s*['"]?assembly\//mu.test(source);
  if (!declaresAssembly) return undefined;

  if (doc.errors.length > 0) {
    throw new Error('Invalid Assembly YAML: ' + doc.errors[0].message);
  }
  if (version === undefined) {
    throw new Error('Invalid Assembly YAML: schemaVersion must be a string.');
  }
  if (!SUPPORTED_SCHEMA_VERSIONS.has(version)) {
    throw new Error(
      `Unsupported Assembly schema version "${version}". This CLI supports ${[...SUPPORTED_SCHEMA_VERSIONS].join(', ')}.`,
    );
  }
  return version;
}

/** Flag strings for CLI options a factory handoff cannot apply. */
export function unsupportedFactoryOptions(options: readonly FactoryCliOption[]): string[] {
  return options
    .filter((option) => !FACTORY_SAFE_OPTIONS.has(option.name))
    .map((option) => option.flags);
}

function resolveLauncherPath(): string {
  const web = process.env.ASSEMBLY_WEB_ROOT
    || join(process.env.ASSEMBLY_INSTALL_DIR || join(homedir(), '.autohand', 'assembly'), 'apps', 'web');
  return resolve(web, 'scripts', 'factory', 'launch.mjs');
}

function exitCodeFor(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal === 'SIGINT') return 130;
  if (signal === 'SIGTERM') return 143;
  return 1;
}

/**
 * Run the Assembly launcher and report its exit status to the caller.
 *
 * Every path releases the forwarded-signal listeners and the shutdown watchdog:
 * a spawn failure, a normal close, and a signal all settle through `finish`.
 */
async function runLauncher(launcher: string, manifest: string): Promise<FactoryLaunchOutcome> {
  return await new Promise<FactoryLaunchOutcome>((settle) => {
    const child = spawn('node', [launcher, manifest], { stdio: 'inherit' });
    let settled = false;
    let shuttingDown = false;

    const forward = (signal: NodeJS.Signals): void => {
      if (!shuttingDown) {
        shuttingDown = true;
        killAfter(child, LAUNCHER_SHUTDOWN_GRACE_MS, () => child.kill('SIGKILL'));
      }
      child.kill(signal);
    };
    const finish = (outcome: FactoryLaunchOutcome): void => {
      if (settled) return;
      settled = true;
      process.off('SIGTERM', forward);
      process.off('SIGINT', forward);
      settle(outcome);
    };

    process.on('SIGTERM', forward);
    process.on('SIGINT', forward);

    child.once('error', (error: Error) => {
      finish({ kind: 'rejected', message: `Failed to start the Assembly factory launcher: ${error.message}` });
    });
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      finish({ kind: 'launched', exitCode: exitCodeFor(code, signal) });
    });
  });
}

/**
 * Hand a YAML manifest to Assembly when it is a supported factory manifest.
 *
 * Returns `not-a-factory` for anything the Code config path should keep
 * handling, `rejected` with a user-facing message when the manifest is a
 * factory this CLI cannot launch, and `launched` with the launcher exit status.
 */
export async function launchFactoryConfig(
  config: string | undefined,
  request: FactoryLaunchRequest = {},
): Promise<FactoryLaunchOutcome> {
  if (!config || !/\.ya?ml$/i.test(config)) return { kind: 'not-a-factory' };

  const manifest = resolve(config);
  if (!existsSync(manifest)) return { kind: 'not-a-factory' };

  let version: string | undefined;
  try {
    version = factoryConfigVersion(readFileSync(manifest, 'utf8'));
  } catch (error) {
    return { kind: 'rejected', message: error instanceof Error ? error.message : String(error) };
  }
  if (version === undefined) return { kind: 'not-a-factory' };

  const rejected = [
    ...(request.positionalPrompt === undefined ? [] : ['[prompt]']),
    ...unsupportedFactoryOptions(request.cliOptions ?? []),
  ];
  if (rejected.length > 0) {
    return {
      kind: 'rejected',
      message: 'Launch an Assembly factory with autohand --config <manifest.yml>. '
        + `These agent arguments cannot be applied to a factory: ${rejected.join(', ')}.`,
    };
  }

  const launcher = resolveLauncherPath();
  if (!existsSync(launcher)) return { kind: 'rejected', message: LAUNCHER_MISSING_MESSAGE };

  return await runLauncher(launcher, manifest);
}
