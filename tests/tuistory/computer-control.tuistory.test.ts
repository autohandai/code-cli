/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { chmod, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { scriptToolCall } from '../../src/testing/scenarios/codeModeScenario.js';
import { answerComputerUseTrust, requestComputerUseTrust } from '../../src/testing/scenarios/computerUseTrustScenario.js';
import {
  createMockAutohandAINativeSequenceServer,
  createTempAutohandHome,
  exitInteractive,
  expectCleanExit,
  launchBuiltAutohand,
  repoRoot,
  waitForExit,
  type MockNativeToolServer,
  type TuistoryTempState,
} from './helpers/autohandTuistory.js';

const sessions: Session[] = [];
const states: TuistoryTempState[] = [];
const servers: MockNativeToolServer[] = [];

afterEach(async () => {
  sessions.splice(0).forEach((session) => session.close());
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(states.splice(0).map((state) => state.cleanup()));
});

async function writeFakeCuaDriver(state: TuistoryTempState, initializeDelayMs = 0, screenshotPath = ''): Promise<string> {
  const executable = path.join(state.workspaceRoot, 'cua-driver');
  const mcpFixture = path.join(repoRoot(), 'tests/fixtures/mock-mcp-server.mjs');
  await writeFile(executable, [
    '#!/bin/sh',
    'case "${1:-}" in',
    '  --version) printf "cua-driver 0.28.2\\n" ;;',
    `  mcp) MCP_TEST_SCREENSHOT_PATH="${screenshotPath}" MCP_TEST_INITIALIZE_DELAY_MS="${initializeDelayMs}" exec "${process.execPath}" "${mcpFixture}" ;;`,
    '  doctor) printf "Cua Driver doctor: ready\\n" ;;',
    '  *) exit 2 ;;',
    'esac',
  ].join('\n'));
  await chmod(executable, 0o755);
  return executable;
}

async function writeFakeComputerUseHost(state: TuistoryTempState): Promise<string> {
  const executable = path.join(state.workspaceRoot, 'autohand-computer-use');
  await writeFile(executable, [
    '#!/bin/sh',
    'if [ "${1:-}" = "mcp" ] && [ "${2:-}" = "--driver-path" ] && [ -n "${3:-}" ]; then',
    '  exec "$3" mcp',
    'fi',
    'exit 2',
  ].join('\n'));
  await chmod(executable, 0o755);
  return executable;
}

async function writePermissionFixture(state: TuistoryTempState, grantOnSetup = false): Promise<Record<string, string>> {
  const driver = await writeFakeCuaDriver(state);
  const app = path.join(await realpath(state.workspaceRoot), 'Autohand Computer Use.app');
  const executable = path.join(app, 'Contents/MacOS/AutohandComputerUse');
  await mkdir(path.dirname(executable), { recursive: true });
  await writeFile(executable, await readFile(await writeFakeComputerUseHost(state)));
  await chmod(executable, 0o755);
  const preload = path.join(state.workspaceRoot, 'permission-fixture.mjs');
  await writeFile(preload, `
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const spawn = childProcess.spawn;
const app = ${JSON.stringify(app)};
const grantPath = ${JSON.stringify(path.join(state.autohandHome, 'computer-use-granted'))};
childProcess.spawn = function(command, args, options) {
  if (args?.includes(app) && command.endsWith('/lsregister')) {
    return spawn(process.execPath, ['-e', ''], options);
  }
  if (command === '/usr/bin/open' && args?.includes(app) && args.includes('--result-path')) {
    const resultPath = args[args.indexOf('--result-path') + 1];
    const grant = ${JSON.stringify(grantOnSetup)} && args[args.indexOf('permissions') + 1] === 'grant';
    const script = 'const fs = require("node:fs"); if (process.argv[3] === "true") fs.writeFileSync(process.argv[2], "approved"); fs.writeFileSync(process.argv[1], JSON.stringify({accessibility:fs.existsSync(process.argv[2]),screenRecording:true,bundleIdentifier:"ai.autohand.computer-use"}))';
    return spawn(process.execPath, ['-e', script, resultPath, grantPath, String(grant)], options);
  }
  return spawn(command, args, options);
};
syncBuiltinESMExports();
`);
  return {
    AUTOHAND_DISABLE_COMPUTER_USE: '0',
    AUTOHAND_CUA_DRIVER_PATH: driver,
    AUTOHAND_COMPUTER_USE_APP_PATH: app,
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
  };
}

describe('built native computer control', () => {
  it.runIf(process.platform === 'darwin')('reports denied native permissions as JSON with recovery guidance', async () => {
    const state = await createTempAutohandHome({ initializeGit: false });
    states.push(state);
    const session = await launchBuiltAutohand(['computer', 'doctor', '--json'], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: await writePermissionFixture(state),
      cols: 1000,
    });
    sessions.push(session);
    await waitForExit(session, 15_000);
    expect(session.exitInfo?.exitCode).toBe(1);
    const report = JSON.parse(session.readAll());
    expect(report).toMatchObject({ mcpReady: false, permissions: { accessibility: false } });
    expect(report.error).toContain('remove the old entry');
    expect(report.error).toContain('Autohand Computer Use.app');
  });

  it.runIf(process.platform === 'darwin')('stops different app requests before inference and leaves the terminal usable', async () => {
    const provider = await createMockAutohandAINativeSequenceServer([{ content: 'UNEXPECTED_MODEL_REQUEST' }]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-key', model: 'moa', baseUrl: provider.baseUrl },
        features: { autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    const session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--yes'], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: await writePermissionFixture(state),
      cols: 160,
      rows: 50,
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);
    await session.waitForText('❯', { timeout: 20_000 });
    for (const request of ['open the Calculator app', 'type hello in the TextEdit window', 'open my browser']) {
      await requestComputerUseTrust(session, request);
      await answerComputerUseTrust(session, true);
      await session.waitForText('needs Accessibility permission', { timeout: 15_000 });
    }
    expect(provider.requests).toHaveLength(0);
    expect(session.readAll()).toContain('remove the old entry');
    expect(session.readAll()).toContain('autohand computer doctor');
    await exitInteractive(session);
  }, 60_000);

  it.runIf(process.platform === 'darwin')('requires first-use trust even with --yes and reuses verified macOS grants', async () => {
    const provider = await createMockAutohandAINativeSequenceServer([
      { content: 'FIRST_TRUSTED_TURN_COMPLETE' },
      { content: 'SECOND_TRUSTED_TURN_COMPLETE' },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-key', model: 'moa', baseUrl: provider.baseUrl },
        features: { autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    const session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--yes'], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: await writePermissionFixture(state, true),
      cols: 180,
      rows: 50,
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);
    const screen = await requestComputerUseTrust(session, 'open the Calculator app');
    const snapshot = await readFile(path.join(repoRoot(), 'src/testing/snapshots/computer-use-trust.txt'), 'utf8');
    for (const line of snapshot.trimEnd().split('\n')) expect(screen).toContain(line);
    expect(provider.requests).toHaveLength(0);
    await answerComputerUseTrust(session, false);
    await session.waitForText('Computer Use setup cancelled.', { timeout: 10_000 });
    expect(provider.requests).toHaveLength(0);
    expect(await readdir(state.autohandHome)).not.toContain('computer-use-granted');

    await requestComputerUseTrust(session, 'open the Calculator app');
    await answerComputerUseTrust(session, true);
    await session.waitForText('FIRST_TRUSTED_TURN_COMPLETE', { timeout: 20_000 });
    expect(await readFile(path.join(state.autohandHome, 'computer-use-granted'), 'utf8')).toBe('approved');
    const outputOffset = session.getRawOutput().length;
    await session.type('type hello in the TextEdit window');
    await session.press('enter');
    await session.waitForText('SECOND_TRUSTED_TURN_COMPLETE', { timeout: 20_000 });
    expect(provider.requests).toHaveLength(2);
    expect(session.getRawOutput().slice(outputOffset)).not.toContain('Trust Autohand Computer Use?');
    await exitInteractive(session);
  }, 90_000);

  it('exits unsuccessfully when the required postinstall component cannot be written', async () => {
    const state = await createTempAutohandHome({ initializeGit: false });
    states.push(state);
    const occupiedPath = path.join(state.workspaceRoot, 'occupied');
    await writeFile(occupiedPath, 'fixture');
    const session = await launchBuiltAutohand([
      'computer', 'install', '--postinstall', '--non-interactive', '--force', '--bin-dir', occupiedPath,
    ], { autohandHome: state.autohandHome, cwd: state.workspaceRoot });
    sessions.push(session);
    await waitForExit(session, 15_000);
    expect(session.exitInfo?.exitCode).toBe(1);
    expect(session.readAll()).toContain('Could not install native computer control');
    expect(session.readAll()).toContain('autohand computer install');
  });

  it('uses the Autohand Computer Use product name in user-facing status', async () => {
    const state = await createTempAutohandHome();
    states.push(state);
    const driver = await writeFakeCuaDriver(state);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand(
      ['computer', 'status'],
      {
        autohandHome: state.autohandHome,
        cwd: state.workspaceRoot,
        env: {
          AUTOHAND_DISABLE_COMPUTER_USE: '0',
          AUTOHAND_CUA_DRIVER_PATH: driver,
          AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost,
        },
      },
    );
    sessions.push(session);
    await waitForExit(session, 15_000);
    expectCleanExit(session);
    expect(session.readAll()).toContain('Autohand Computer Use');
    expect(session.readAll()).not.toContain('Ready · Cua Driver');
  });

  it('reports the detected driver through the built command', async () => {
    const state = await createTempAutohandHome();
    states.push(state);
    const driver = await writeFakeCuaDriver(state);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand(
      ['computer', 'status', '--json'],
      {
        autohandHome: state.autohandHome,
        cwd: state.workspaceRoot,
        env: {
          AUTOHAND_DISABLE_COMPUTER_USE: '0',
          AUTOHAND_CUA_DRIVER_PATH: driver,
          AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost,
        },
      },
    );
    sessions.push(session);
    await waitForExit(session, 15_000);
    expectCleanExit(session);
    expect(JSON.parse(session.readAll())).toMatchObject({
      installed: true,
      version: '0.28.2',
      supported: true,
      mcpReady: true,
      path: driver,
    });
  });

  it.each([
    { previousMode: 'default', instruction: 'use my spotify and play Felix Rosch', guiIntent: true },
    { previousMode: 'plan', instruction: 'use my spotify and play Felix Rosch', guiIntent: true },
    { previousMode: 'plan', instruction: 'inspect the fixture', guiIntent: false },
  ])('uses temporary auto mode from $previousMode for "$instruction" and preserves window IDs', async ({ previousMode, instruction, guiIntent }) => {
    const provider = await createMockAutohandAINativeSequenceServer([
      {
        content: 'Checking the native app connection.',
        toolCall: scriptToolCall('call_windows', 'mcp__autohand-computer-use__list_windows', { pid: 6844 }),
      },
      {
        content: 'Inspecting the discovered window.',
        delayMs: 1_000,
        toolCall: scriptToolCall('call_window_state', 'mcp__autohand-computer-use__get_window_state', { pid: 6844, window_id: 280 }),
      },
      { content: 'COMPUTER_CONTROL_TURN_COMPLETE', delayMs: 1_000 },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: {
          plan: 'cloud',
          authMode: 'api-key',
          apiKey: 'tuistory-key',
          model: 'moa',
          baseUrl: provider.baseUrl,
        },
        features: { autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0, maxIterations: 4 },
        network: { maxRetries: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    const driver = await writeFakeCuaDriver(state, guiIntent ? 5_000 : 0);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand([
      '--path',
      state.workspaceRoot,
      '--config',
      state.configPath,
    ], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: {
        AUTOHAND_DISABLE_COMPUTER_USE: '0',
        AUTOHAND_CUA_DRIVER_PATH: driver,
        AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost,
      },
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);
    await session.text({ timeout: 20_000, waitFor: (text) => text.includes('❯') });
    if (previousMode === 'plan') {
      await session.press(['shift', 'tab']);
      await session.waitForText('● PLAN', { timeout: 5_000 });
    }
    await session.type(instruction);
    await session.press('enter');
    await session.waitForText('● AUTO', { timeout: 15_000 });
    await session.text({
      timeout: 30_000,
      waitFor: (text) => text.includes('COMPUTER_CONTROL_TURN_COMPLETE'),
    });

    const restored = await session.text({ timeout: 10_000, waitFor: text =>
      text.includes('❯') && !text.includes('● AUTO')
      && (previousMode === 'plan' ? text.includes('● PLAN') : !text.includes('● PLAN')) });
    expect(restored).not.toContain('Allow once');

    const firstRequest = provider.requests[0] as {
      messages?: Array<{ role?: string; content?: string }>;
      tools?: Array<{ function?: { name?: string } }>;
    };
    expect(firstRequest.tools?.map((tool) => tool.function?.name))
      .toContain('run_tool_script');
    expect(firstRequest.tools?.map(tool => tool.function?.name)).not.toContain('mcp__autohand-computer-use__list_windows');
    const userMessage = firstRequest.messages?.find((message) => message.role === 'user')?.content ?? '';
    expect(userMessage).toBe(instruction);
    const turnContext = firstRequest.messages?.filter(message => message.role === 'user' && message.content?.includes('<autohand-context>')).map(message => message.content).join('\n') ?? '';
    if (guiIntent) {
      expect(turnContext).toContain('Computer control mode');
      expect(turnContext).toContain('Operate one exact local app or window');
      expect(turnContext).toContain('mcp__autohand-computer-use__');
    }

    const secondRequest = provider.requests[1] as {
      messages?: Array<{ role?: string; content?: string }>;
    };
    const windowResult = JSON.parse(secondRequest.messages?.find(message => message.role === 'tool')?.content ?? '{}').result?.output;
    expect(windowResult).toContain('Found 1 window(s).');
    expect(windowResult).toContain('"window_id":280');
    expect(windowResult).toContain('"pid":6844');
    expect(windowResult).toContain('Spotify Free');
    expect(JSON.stringify(provider.requests[2])).toContain('Spotify window 280 inspected');
    expect(session.readAll()).not.toContain('window_id is not a live window');
    expect(await readFile(state.configPath, 'utf8')).not.toContain('cua-driver');
    await exitInteractive(session);
  }, 45_000);

  it.each(['cancel', 'choose a mode'] as const)('preserves interaction mode when users %s during a computer task', async action => {
    const provider = await createMockAutohandAINativeSequenceServer([
      { content: 'UNEXPECTED_COMPLETION', delayMs: 4_000 },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-key', model: 'moa', baseUrl: provider.baseUrl },
      features: { autohand_inference: true },
      agent: { autoMemory: false, sessionRetryLimit: 0 },
      network: { maxRetries: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    states.push(state);
    const driver = await writeFakeCuaDriver(state);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: { AUTOHAND_DISABLE_COMPUTER_USE: '0', AUTOHAND_CUA_DRIVER_PATH: driver, AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost },
    });
    sessions.push(session);
    await session.waitForText('❯', { timeout: 20_000 });
    await session.press(['shift', 'tab']);
    await session.waitForText('● PLAN', { timeout: 5_000 });
    await session.type('open the Calculator app');
    await session.press('enter');
    await session.waitForText('● AUTO', { timeout: 15_000 });
    await session.text({ timeout: 10_000, waitFor: () => provider.requests.length > 0 });
    if (action === 'cancel') {
      await session.press('escape');
      const restored = await session.text({ timeout: 10_000, waitFor: text =>
        text.includes('● PLAN') && !text.includes('● AUTO') });
      expect(restored).not.toContain('UNEXPECTED_COMPLETION');
    } else {
      await session.press(['shift', 'tab']);
      await session.waitForText('● YOLO', { timeout: 5_000 });
      const completed = await session.text({ timeout: 15_000, waitFor: text =>
        text.includes('UNEXPECTED_COMPLETION') && text.includes('❯') });
      expect(completed).toContain('● YOLO');
      expect(completed).not.toContain('● PLAN');
    }
    await exitInteractive(session);
  }, 45_000);

  it('previews a computer-control screenshot and hands it to the model without persisting its bytes', async () => {
    const provider = await createMockAutohandAINativeSequenceServer([
      {
        content: 'Inspecting the desktop.',
        toolCall: {
          id: 'call_cua_screenshot',
          name: 'mcp__autohand-computer-use__screenshot_test',
          args: {},
        },
      },
      { toolCall: { id: 'call_windows', name: 'mcp__autohand-computer-use__list_windows', args: { pid: 6844 } } },
      { toolCall: { id: 'call_stale', name: 'mcp__autohand-computer-use__get_window_state', args: { pid: 6844, window_id: 1 } } },
      { toolCall: { id: 'call_fresh', name: 'mcp__autohand-computer-use__get_window_state', args: { pid: 6844, window_id: 280 } } },
      { content: 'COMPUTER_CONTROL_SCREENSHOT_COMPLETE' },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        hooks: { hooks: (['computer-use-start', 'computer-use-progress', 'computer-use-error', 'computer-use-stop'] as const)
          .map(event => ({ event, command: 'node computer-use-hook.cjs' })) },
        provider: 'autohandai',
        autohandai: {
          plan: 'cloud',
          authMode: 'api-key',
          apiKey: 'tuistory-key',
          model: 'moa',
          baseUrl: provider.baseUrl,
        },
        features: { codeMode: false, autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0, maxIterations: 6 },
        network: { maxRetries: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    await writeFile(path.join(state.workspaceRoot, 'computer-use-hook.cjs'), `
let input = '';
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => require('node:fs').appendFileSync('computer-use-hooks.jsonl', input + '\\n'));
`);
    const driver = await writeFakeCuaDriver(state);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand([
      '--path',
      state.workspaceRoot,
      '--config',
      state.configPath,
      '--yes',
    ], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: {
        NO_COLOR: undefined, TERM_PROGRAM: 'ghostty', TMUX: undefined, STY: undefined, FORCE_COLOR: '3',
        AUTOHAND_DISABLE_COMPUTER_USE: '0',
        AUTOHAND_CUA_DRIVER_PATH: driver,
        AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost,
      },
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);
    await session.text({ timeout: 20_000, waitFor: (text) => text.includes('❯') });
    await session.type('look at my desktop and describe the current screen');
    await session.press('enter');
    await session.waitForText('COMPUTER_CONTROL_SCREENSHOT_COMPLETE', { timeout: 30_000 });

    await expect.poll(() => session.getRawOutput().includes('\x1b_Ga=T,f=32,')).toBe(true);
    const screen = session.readAll();
    expect(screen).toContain('Computer Use');
    expect(screen).toContain('Screenshot test');
    expect(screen).toContain('Finding the window');
    expect(screen).toContain('Checking the window');
    expect(screen).toContain('window_id is not a live window');
    expect(screen).not.toContain('mcp__autohand-computer-use__get_window_state');
    expect(screen).not.toContain('mcp__autohand-computer-use__screenshot_test');
    expect(screen).not.toContain('desktop screenshot 1x1 px');
    expect(screen).not.toContain('[1 image available for visual inspection.]');
    expect(screen).not.toContain('iVBORw0KGgo');
    const secondRequest = provider.requests[1] as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    const requestText = JSON.stringify(secondRequest.messages);
    expect(requestText).toContain('data:image/png;base64,');
    const toolMessage = secondRequest.messages?.find((message) => message.role === 'tool');
    const toolText = JSON.stringify(toolMessage?.content);
    expect(toolText).toContain('desktop screenshot 1x1 px');
    expect(toolText).toContain('[1 image available for visual inspection.]');
    expect(toolText).not.toContain('iVBORw0KGgo');
    expect(toolText).not.toContain('structuredContent');
    expect(requestText.length).toBeLessThan(100_000);

    await exitInteractive(session);
    const storedSessions = path.join(state.autohandHome, 'sessions');
    const nativeHooks = (await readFile(path.join(state.workspaceRoot, 'computer-use-hooks.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(nativeHooks.map(hook => hook.hook_event_name)).toEqual([
      'computer-use-start',
      ...Array.from({ length: 6 }, () => 'computer-use-progress'),
      'computer-use-error',
      'computer-use-progress', 'computer-use-progress',
      'computer-use-stop',
    ]);
    expect(new Set(nativeHooks.map(hook => hook.computer_use_id)).size).toBe(1);
    expect(nativeHooks.at(-1)).toMatchObject({ computer_use_status: 'finished', tool_calls_count: 4 });
    expect(nativeHooks.filter(hook => hook.hook_event_name === 'computer-use-error')).toEqual([
      expect.objectContaining({ computer_use_status: 'failed', tool_use_id: 'call_stale', error: expect.stringContaining('window_id') }),
    ]);
    for (const relative of await readdir(storedSessions, { recursive: true })) {
      if (!relative.endsWith('.json') && !relative.endsWith('.jsonl')) continue;
      const persisted = await readFile(path.join(storedSessions, relative), 'utf8');
      expect(persisted).not.toContain('data:image/');
      expect(persisted).not.toContain('iVBORw0KGgo');
    }
  }, 45_000);

  it('finishes repeated large screenshot observations without overflowing the model request', async () => {
    const provider = await createMockAutohandAINativeSequenceServer([
      ...Array.from({ length: 6 }, (_, index) => ({
        toolCall: { id: `frame-${index}`, name: 'mcp__autohand-computer-use__screenshot_test', args: { frame: index } },
      })),
      { content: 'SCREENSHOT_PAYLOAD_BOUNDED' },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-key', model: 'moa', baseUrl: provider.baseUrl },
        features: { codeMode: false, autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0, maxIterations: 8 },
        network: { maxRetries: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    const screenshotPath = path.join(state.workspaceRoot, 'large-screenshot.png');
    await sharp(randomBytes(1280 * 800 * 3), { raw: { width: 1280, height: 800, channels: 3 } }).png().toFile(screenshotPath);
    const driver = await writeFakeCuaDriver(state, 0, screenshotPath);
    const computerUseHost = await writeFakeComputerUseHost(state);
    const session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--yes'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot,
      env: { AUTOHAND_DISABLE_COMPUTER_USE: '0', AUTOHAND_CUA_DRIVER_PATH: driver, AUTOHAND_COMPUTER_USE_APP_PATH: computerUseHost },
    });
    sessions.push(session);
    await session.text({ timeout: 20_000, waitFor: text => text.includes('❯') });
    await session.type('Observe my desktop six times and summarize the latest state.');
    await session.press('enter');
    await session.waitForText('SCREENSHOT_PAYLOAD_BOUNDED', { timeout: 40_000 });
    expect(provider.requests).toHaveLength(7);
    for (const request of provider.requests) expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(5 * 1024 * 1024);
    const latest = JSON.stringify(provider.requests.at(-1));
    const latestMessages = provider.requests.at(-1)?.messages as Array<{ role?: string; content?: unknown }> | undefined;
    const toolDiagnostics = latestMessages?.filter(message => message.role === 'tool').map(message => JSON.stringify(message.content).slice(0, 500));
    expect(latest.match(/data:image\/(?:png|jpeg);base64,/g), JSON.stringify(toolDiagnostics)).toHaveLength(2);
    expect(latest).toContain('unavailable under runtime retention limits');
    expect(session.readAll()).not.toContain('auto-compacting');
    expect(session.readAll()).not.toContain('Request payload too large');
    await exitInteractive(session);
  }, 60_000);

  it('keeps tool discovery compact until the user expands it', async () => {
    const provider = await createMockAutohandAINativeSequenceServer([
      {
        content: 'Looking up the exact tool.',
        toolCall: {
          id: 'call_tool_search',
          name: 'tool_search',
          args: { query: 'read_file', limit: 1 },
        },
      },
      { content: 'REGISTRY_DISCOVERY_COMPLETE' },
    ]);
    servers.push(provider);
    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: {
          plan: 'cloud',
          authMode: 'api-key',
          apiKey: 'tuistory-key',
          model: 'moa',
          baseUrl: provider.baseUrl,
        },
        features: { autohand_inference: true },
        agent: { autoMemory: false, sessionRetryLimit: 0, maxIterations: 3 },
        network: { maxRetries: 0 },
        ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
      },
    });
    states.push(state);
    const session = await launchBuiltAutohand([
      '--path',
      state.workspaceRoot,
      '--config',
      state.configPath,
      '--yes',
    ], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);
    await session.text({ timeout: 20_000, waitFor: (text) => text.includes('❯') });
    await session.type('find the exact file reading tool');
    await session.press('enter');
    await session.waitForText('REGISTRY_DISCOVERY_COMPLETE', { timeout: 30_000 });
    await session.waitForText('1 matching tool', { timeout: 10_000 });
    await session.waitForText('Ctrl+O expand', { timeout: 10_000 });
    expect(session.readAll()).not.toContain('"name": "read_file"');

    await session.press(['ctrl', 'o']);
    await session.waitForText('Ctrl+O collapse', { timeout: 5_000 });
    await session.waitForText('"name": "read_file"', { timeout: 5_000 });

    await exitInteractive(session);
  }, 45_000);
});
