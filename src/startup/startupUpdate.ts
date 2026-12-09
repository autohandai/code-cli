/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'fs-extra';
import { resolveAutohandHome } from '../constants.js';
import { t } from '../i18n/index.js';
import { getUpdateCommand } from '../utils/installMethod.js';
import { killAfter } from '../utils/processTimeout.js';
import { checkForUpdates, getInstallHint, type ReleaseChannel, type VersionCheckResult } from '../utils/versionCheck.js';

/** How long an interactive start waits for the version check before it carries on without asking. */
export const STARTUP_UPDATE_TIMEOUT_MS = 1_200;
/** How long a protocol mode lets the background check run before giving up. */
export const BACKGROUND_UPDATE_TIMEOUT_MS = 5_000;
const PROMPT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const VERSION_PROBE_TIMEOUT_MS = 15_000;

/** Set on a relaunched process so the new version never asks again in the same start. */
export const SKIP_UPDATE_PROMPT_ENV = 'AUTOHAND_SKIP_UPDATE_PROMPT';

export interface UpdateNotice {
  currentVersion: string;
  latestVersion: string;
  channel: ReleaseChannel;
  releaseUrl?: string;
  /** The command that updates this installation. */
  updateCommand: string;
}

const truthyFlag = (value: string | undefined): boolean => {
  const flag = value?.trim().toLowerCase();
  return Boolean(flag) && flag !== 'false' && flag !== '0';
};

export function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  return truthyFlag(env.CI);
}

const isOffline = (env: NodeJS.ProcessEnv, offline: boolean | undefined): boolean => offline === true || truthyFlag(env.AUTOHAND_OFFLINE);

function updateChecksDisabled(env: NodeJS.ProcessEnv, checkForUpdates: boolean | undefined): boolean {
  return env.AUTOHAND_SKIP_UPDATE_CHECK === '1' || checkForUpdates === false;
}

export interface StartupUpdateContext {
  launchMode: 'interactive' | 'resume' | 'fork' | 'command';
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  env: NodeJS.ProcessEnv;
  /** `ui.checkForUpdates`: false turns every update check off. */
  checkForUpdates?: boolean;
  /** `ui.promptForUpdates`: false keeps the check but never asks at start. */
  promptForUpdates?: boolean;
  bare?: boolean;
  offline?: boolean;
  structuredOutput?: boolean;
}

/** The start-up question is only for a person at a terminal; every other mode is told, never asked. */
export function shouldOfferStartupUpdate(context: StartupUpdateContext): boolean {
  if (context.launchMode === 'command') return false;
  if (!context.stdinIsTTY || !context.stdoutIsTTY || context.structuredOutput) return false;
  if (context.bare || isOffline(context.env, context.offline) || isCiEnvironment(context.env)) return false;
  if (context.env[SKIP_UPDATE_PROMPT_ENV] === '1' || context.promptForUpdates === false) return false;
  return !updateChecksDisabled(context.env, context.checkForUpdates);
}

/** Resolves to the value, or null when it fails or takes longer than `ms`. */
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try {
    return await Promise.race([promise.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function toUpdateNotice(
  result: VersionCheckResult | null,
  hint: (channel: ReleaseChannel) => string = getInstallHint,
): UpdateNotice | null {
  if (!result || result.error || !result.updateAvailable || !result.latestVersion) return null;
  return {
    currentVersion: result.currentVersion,
    latestVersion: result.latestVersion,
    channel: result.channel,
    ...(result.releaseUrl ? { releaseUrl: result.releaseUrl } : {}),
    updateCommand: hint(result.channel),
  };
}

export interface UpdatePromptState {
  /** A version the user chose never to be asked about again. */
  skippedVersion?: string;
  /** The last time a version was offered, so the question comes at most once a day. */
  lastPrompt?: { version: string; at: string };
}

export interface UpdatePromptStore {
  read(): Promise<UpdatePromptState>;
  write(state: UpdatePromptState): Promise<void>;
}

function parsePromptState(raw: unknown): UpdatePromptState {
  if (!raw || typeof raw !== 'object') return {};
  const value = raw as Record<string, unknown>;
  const state: UpdatePromptState = {};
  if (typeof value.skippedVersion === 'string') state.skippedVersion = value.skippedVersion;
  const last = value.lastPrompt as Record<string, unknown> | undefined;
  if (last && typeof last === 'object' && typeof last.version === 'string' && typeof last.at === 'string') {
    state.lastPrompt = { version: last.version, at: last.at };
  }
  return state;
}

export function createUpdatePromptStore(
  file: string = path.join(resolveAutohandHome(), 'update-prompt.json'),
): UpdatePromptStore {
  return {
    async read() {
      try {
        return parsePromptState(await fs.readJson(file));
      } catch {
        return {};
      }
    },
    async write(state) {
      try {
        await fs.ensureDir(path.dirname(file));
        await fs.writeJson(file, state, { spaces: 2 });
      } catch {
        // The question is a convenience; failing to remember it must never stop a start.
      }
    },
  };
}

export function shouldPromptFor(notice: UpdateNotice, state: UpdatePromptState, now: Date): boolean {
  if (state.skippedVersion === notice.latestVersion) return false;
  const last = state.lastPrompt;
  if (!last || last.version !== notice.latestVersion) return true;
  const at = Date.parse(last.at);
  return Number.isNaN(at) || now.getTime() - at >= PROMPT_INTERVAL_MS;
}

export type StartupUpdateChoice = 'update' | 'skip' | 'skip-version';

export type StartupUpdateEvent =
  | { type: 'installing'; command: string }
  | { type: 'install-failed'; command: string; exitCode: number }
  | { type: 'updated'; version: string }
  | { type: 'restart-required'; version: string };

export type StartupUpdateOutcome =
  | { kind: 'none' }
  | { kind: 'skipped' }
  | { kind: 'skipped-version' }
  | { kind: 'update-failed'; exitCode: number }
  /** The installation changed; the caller must not keep running the old code. */
  | { kind: 'updated'; version: string; relaunchExitCode?: number };

export interface StartupUpdateDeps {
  notice: UpdateNotice;
  store: UpdatePromptStore;
  now: () => Date;
  prompt: (notice: UpdateNotice) => Promise<StartupUpdateChoice | null>;
  install: () => Promise<number>;
  /** The version the updated installation reports, or null when it cannot be run. */
  installedVersion: () => Promise<string | null>;
  /** Starts the updated installation with the same arguments; resolves to its exit code. */
  relaunch: () => Promise<number>;
  report: (event: StartupUpdateEvent) => void;
}

const sameVersion = (a: string, b: string): boolean => a.replace(/^v/, '') === b.replace(/^v/, '');

export async function offerStartupUpdate(deps: StartupUpdateDeps): Promise<StartupUpdateOutcome> {
  const { notice, store } = deps;
  const state = await store.read().catch((): UpdatePromptState => ({}));
  if (!shouldPromptFor(notice, state, deps.now())) return { kind: 'none' };
  const asked: UpdatePromptState = { ...state, lastPrompt: { version: notice.latestVersion, at: deps.now().toISOString() } };
  await store.write(asked);

  const choice = await deps.prompt(notice);
  if (choice === 'skip-version') {
    await store.write({ ...asked, skippedVersion: notice.latestVersion });
    return { kind: 'skipped-version' };
  }
  if (choice !== 'update') return { kind: 'skipped' };

  deps.report({ type: 'installing', command: notice.updateCommand });
  const exitCode = await deps.install().catch(() => 1);
  if (exitCode !== 0) {
    deps.report({ type: 'install-failed', command: notice.updateCommand, exitCode });
    return { kind: 'update-failed', exitCode };
  }

  const installed = await deps.installedVersion().catch(() => null);
  if (installed === null || !sameVersion(installed, notice.latestVersion)) {
    deps.report({ type: 'restart-required', version: notice.latestVersion });
    return { kind: 'updated', version: notice.latestVersion };
  }
  deps.report({ type: 'updated', version: notice.latestVersion });
  return { kind: 'updated', version: notice.latestVersion, relaunchExitCode: await deps.relaunch() };
}

export function parseVersionOutput(output: string): string | null {
  return /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(output)?.[1] ?? null;
}

interface ProcessLaunch {
  execPath: string;
  execArgv: readonly string[];
  argv: readonly string[];
}

/**
 * The command that starts this same installation again, with the same arguments unless
 * `args` replaces them.
 */
export function relaunchCommand(
  current: ProcessLaunch = process,
  args: readonly string[] = current.argv.slice(2),
): { command: string; args: string[] } {
  const binary = path.basename(current.execPath.replaceAll('\\', '/')).toLowerCase();
  if (/^autohand(?:\.exe)?$/.test(binary)) {
    // A compiled binary: argv[1] is its embedded entry point, not something to pass on.
    return { command: current.execPath, args: [...args] };
  }
  return { command: current.execPath, args: [...current.execArgv, ...current.argv.slice(1, 2), ...args] };
}

const childEnv = (extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...process.env, ...extra });

export function runUpdateInstall(channel: ReleaseChannel): Promise<number> {
  const plan = getUpdateCommand(channel);
  return new Promise((resolve) => {
    // The installer can offer to start Autohand; a nested session must never start.
    const child = spawn(plan.command, plan.args, { stdio: 'inherit', env: childEnv({ AUTOHAND_INSTALL_FIRST_RUN: 'no' }) });
    child.on('close', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

export function readInstalledVersion(launch = relaunchCommand(process, ['--version'])): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(launch.command, launch.args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: childEnv({ AUTOHAND_SKIP_UPDATE_CHECK: '1', [SKIP_UPDATE_PROMPT_ENV]: '1' }),
    });
    let output = '';
    killAfter(child, VERSION_PROBE_TIMEOUT_MS, () => { child.kill(); resolve(null); });
    child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('error', () => { resolve(null); });
    child.on('close', (code) => { resolve(code === 0 ? parseVersionOutput(output) : null); });
  });
}

/** Runs the updated installation in this terminal and resolves to its exit code. */
export function relaunchUpdated(launch = relaunchCommand()): Promise<number> {
  return new Promise((resolve) => {
    // The terminal sends Ctrl+C to both processes; only the new one should act on it.
    const ignore = (): void => {};
    process.on('SIGINT', ignore);
    const child = spawn(launch.command, launch.args, { stdio: 'inherit', env: childEnv({ [SKIP_UPDATE_PROMPT_ENV]: '1' }) });
    const done = (code: number): void => { process.off('SIGINT', ignore); resolve(code); };
    child.on('close', (code) => done(code ?? 0));
    child.on('error', () => done(1));
  });
}

export interface StartupUpdateRun {
  currentVersion: string;
  context: StartupUpdateContext;
  prompt: StartupUpdateDeps['prompt'];
  /** Writes a line for the person; runs before the session UI takes the terminal. */
  log: (line: string) => void;
  checkIntervalHours?: number;
  timeoutMs?: number;
  check?: (currentVersion: string, options: { checkIntervalHours?: number }) => Promise<VersionCheckResult>;
  hint?: (channel: ReleaseChannel) => string;
  store?: UpdatePromptStore;
  now?: () => Date;
  install?: StartupUpdateDeps['install'];
  installedVersion?: StartupUpdateDeps['installedVersion'];
  relaunch?: StartupUpdateDeps['relaunch'];
}

/**
 * The start-up update offer for an interactive terminal: a cached or quick check, then the
 * question, then the update. Anything slow, failing or unanswered lets the session load.
 */
export async function runStartupUpdate(run: StartupUpdateRun): Promise<StartupUpdateOutcome> {
  if (!shouldOfferStartupUpdate(run.context)) return { kind: 'none' };
  const check = run.check ?? checkForUpdates;
  const checked = await withTimeout(
    Promise.resolve().then(() => check(run.currentVersion, { ...(run.checkIntervalHours !== undefined ? { checkIntervalHours: run.checkIntervalHours } : {}) })),
    run.timeoutMs ?? STARTUP_UPDATE_TIMEOUT_MS,
  );
  const notice = toUpdateNotice(checked, run.hint);
  if (!notice) return { kind: 'none' };

  return offerStartupUpdate({
    notice,
    store: run.store ?? createUpdatePromptStore(),
    now: run.now ?? (() => new Date()),
    prompt: run.prompt,
    install: run.install ?? (() => runUpdateInstall(notice.channel)),
    installedVersion: run.installedVersion ?? (() => readInstalledVersion()),
    relaunch: run.relaunch ?? (() => relaunchUpdated()),
    report: (event) => {
      if (event.type === 'installing') run.log(t('startup.update.installing', { command: event.command }));
      else if (event.type === 'install-failed') {
        run.log(t('startup.update.failed', { code: event.exitCode, current: notice.currentVersion, command: event.command }));
      } else if (event.type === 'updated') run.log(t('startup.update.updated', { version: event.version }));
      else run.log(t('startup.update.restart', { version: event.version }));
    },
  });
}

/**
 * The single line a `--prompt` run adds to stderr when it ends and a newer version exists.
 * Scripts, structured output and CI see nothing.
 */
export function commandModeUpdateLine(
  result: VersionCheckResult | null,
  options: { stderrIsTTY: boolean; structuredOutput?: boolean; env: NodeJS.ProcessEnv; hint?: (channel: ReleaseChannel) => string },
): string | null {
  if (!options.stderrIsTTY || options.structuredOutput || isCiEnvironment(options.env)) return null;
  const notice = toUpdateNotice(result, options.hint);
  return notice
    ? t('startup.update.available', { latest: notice.latestVersion, current: notice.currentVersion, command: notice.updateCommand })
    : null;
}

export interface BackgroundUpdateOptions {
  env?: NodeJS.ProcessEnv;
  checkForUpdates?: boolean;
  offline?: boolean;
  timeoutMs?: number;
  check?: (currentVersion: string) => Promise<VersionCheckResult>;
  hint?: (channel: ReleaseChannel) => string;
}

/**
 * The update check for modes that are driven by another program (ACP, JSON-RPC, the SDK,
 * `--prompt`). It never asks, never installs and never holds anything up: it resolves to a
 * notice the mode reports through its own channel, or to null.
 */
export async function resolveBackgroundUpdateNotice(
  currentVersion: string,
  options: BackgroundUpdateOptions = {},
): Promise<UpdateNotice | null> {
  const env = options.env ?? process.env;
  if (isOffline(env, options.offline) || isCiEnvironment(env) || updateChecksDisabled(env, options.checkForUpdates)) return null;
  const check = options.check ?? ((version: string) => checkForUpdates(version));
  const result = await withTimeout(Promise.resolve().then(() => check(currentVersion)), options.timeoutMs ?? BACKGROUND_UPDATE_TIMEOUT_MS);
  return toUpdateNotice(result, options.hint);
}
