/** @license Apache-2.0 */
import { renderAutohandLogo } from '../../src/utils/asciiArt.js';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from 'tuistory';
import { isTerminalMouseTrackingEnabled } from '../../src/testing/scenarios/mouseScrollbackScenario.js';
import { composerCaretLine } from '../../src/testing/assertions/composerCaret.js';
import { FULL_SCREEN_GUTTER } from '../../src/ui/ink/FullScreenFrame.js';
import { clickFullScreenComposer, clickFullScreenTranscript, trackTranscriptRowDuringTurn, cycleFullScreenStartupModes, dragFullScreenTranscript, lastClipboardWrite, findHistoryDuringWork, inspectFullScreenStatusBar, requestFullScreenStartupWrite, seedFullScreenHistory, startFullScreenHeaderProbe, typeMultilineDraft, runFullScreenLiveOutputScenario } from '../../src/testing/scenarios/fullScreenScenario.js';
import { expectCleanExit, launchTuistorySession, waitForExit } from '../../src/testing/drivers/tuistory-driver.js';
import { outputViewport, LONG_OUTPUT_COMMAND, runLongOutputTurn } from '../../src/testing/scenarios/compactOutputScenario.js';
import { createMockAuthServer, type MockAuthServer, createMockAutohandAINativeSequenceServer, type MockNativeToolServer, createTempAutohandHome, launchBuiltAutohand, exitInteractive, type TuistoryTempState } from './helpers/autohandTuistory.js';
let server: MockNativeToolServer | undefined;
let auth: MockAuthServer | undefined;
let state: TuistoryTempState | undefined;
let session: Session | undefined;
/** Blank columns the full-screen frame keeps between the window edge and its header and chat history. */
const gutter = ' '.repeat(FULL_SCREEN_GUTTER);
afterEach(async () => { session?.close(); await server?.close(); await auth?.close(); auth = undefined; server = undefined; await state?.cleanup(); session = undefined; state = undefined; });

describe('full-screen terminal', () => {
  it.each([false, true])('keeps selected status items at the bottom with shortcuts enabled=%s', async hintsEnabled => {
    state = await createTempAutohandHome({ config: {
      features: { fullScreenMode: true },
      ui: { promptSuggestions: false, statusBar: { layout: 'classic', sections: [
        { id: 'model', enabled: true },
        { id: 'context', enabled: true },
        { id: 'hints', enabled: hintsEnabled },
      ] } },
    } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 180, rows: 30,
    });
    await session.text({ timeout: 15_000, waitFor: () => /█[░█]{9}/u.test(outputViewport(session!)) });
    const screens = await inspectFullScreenStatusBar(session);
    for (const screen of Object.values(screens)) {
      const footer = screen.trimEnd().split('\n').at(-1);
      expect(footer).toContain('openai/gpt-4o-mini');
      expect(footer).toMatch(/[░█]{10}/u);
      expect(footer?.includes('? shortcuts')).toBe(hintsEnabled);
      expect(screen).not.toContain('Full screen');
    }
    const findingRows = screens.finding.split('\n');
    expect(screens.finding).toContain('Find: missing footer probe');
    expect(findingRows.findIndex(line => line.includes('Find:'))).toBeLessThan(findingRows.findIndex(line => line.includes('❯')));
    expect(screens.restored).not.toContain('Find:');
    await exitInteractive(session);
    expect(session.getRawOutput()).toContain('\x1b[?1049l');
    expect(session.exitInfo?.exitCode).toBe(0);
  });

  it.each([undefined, true])('starts in auto mode with fullScreenMode=%s and keeps mode switching available', async fullScreenMode => {
    state = await createTempAutohandHome({ config: {
      features: { fullScreenMode },
      ui: { defaultInteractionMode: undefined, promptSuggestions: false },
    } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 30,
    });
    await session.waitForText('❯', { timeout: 15_000 });
    await session.waitIdle();
    expect(session.getRawOutput()).toContain('\x1b[?1049h');
    expect(outputViewport(session)).toContain('● AUTO');
    const modes = await cycleFullScreenStartupModes(session);
    await expect(`${modes.join('\n')}\n`).toMatchFileSnapshot(path.resolve(
      'src/testing/snapshots/full-screen-startup-modes.txt',
    ));
    await exitInteractive(session);
    expect(session.getRawOutput()).toContain('\x1b[?1049l');
    expect(session.exitInfo?.exitCode).toBe(0);
  });

  it('executes the first requested write in auto mode without an approval prompt', async () => {
    server = await createMockAutohandAINativeSequenceServer([
      { toolCall: { id: 'startup-write', name: 'write_file', args: { path: 'startup-check.txt', contents: 'auto startup verified' } } },
      { content: 'AUTO_STARTUP_COMPLETE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      permissions: { mode: 'interactive' },
      agent: { autoMemory: false, maxIterations: 3, sessionRetryLimit: 0 },
      network: { maxRetries: 0 },
      ui: { defaultInteractionMode: undefined, promptSuggestions: false, terminalBell: false, showCompletionNotification: false },
    } });
    session = await launchBuiltAutohand(['--config', state.configPath], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 30,
    });
    await requestFullScreenStartupWrite(session);
    expect(await readFile(path.join(state.workspaceRoot, 'startup-check.txt'), 'utf8')).toBe('auto startup verified');
    expect(outputViewport(session)).toContain('● AUTO');
    await exitInteractive(session);
  });

  it.each([
    { args: ['--plan'], configuredMode: undefined, label: '● PLAN' },
    { args: [], configuredMode: 'default', label: null },
    { args: ['--restricted'], configuredMode: undefined, label: null },
  ] as const)('honours the explicit startup choice $args / $configuredMode in full screen', async ({ args, configuredMode, label }) => {
    state = await createTempAutohandHome({ config: {
      features: { fullScreenMode: true },
      ui: { defaultInteractionMode: configuredMode, promptSuggestions: false },
    } });
    session = await launchBuiltAutohand([...args, '--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 30,
    });
    await session.waitForText('❯', { timeout: 15_000 });
    if (label) await session.waitForText(label, { timeout: 15_000 });
    await session.waitIdle();
    expect(session.getRawOutput()).toContain('\x1b[?1049h');
    expect(outputViewport(session)).not.toContain('● AUTO');
    await exitInteractive(session);
  });

  it('finds history while a provider request is running without submitting the query or cancelling work', async () => {
    server = await createMockAutohandAINativeSequenceServer([{ content: 'FIND_WORK_DONE', delayMs: 15_000 }]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', baseUrl: server.baseUrl },
      features: { fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 },
      network: { maxRetries: 0 },
      ui: { promptSuggestions: false, terminalBell: false, showCompletionNotification: false },
    } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--yes'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 160, rows: 30,
    });
    await session.waitForText('History item 79');
    const found = await findHistoryDuringWork(session);
    expect(found).toContain('History item 20 — preserved transcript');
    expect(found).toContain('esc to cancel');
    expect(found).toContain('❯ preserved draft');
    expect(found).not.toContain('No match');
    expect(outputViewport(session)).toContain('❯ preserved draft');
    expect(outputViewport(session)).toContain('esc to cancel');
    await expect.poll(() => server?.requests.length).toBe(1);
    await session.write('\x1b[1;5F');
    await session.waitForText('FIND_WORK_DONE', { timeout: 20_000 });
    expect(outputViewport(session)).toContain('❯ preserved draft');
    expect(server.requests).toHaveLength(1);
    await exitInteractive(session);
    expect(session.getRawOutput()).toContain('\x1b[?1049l');
  });

  it('expands live output from history and retains user-message highlighting through resize', async () => {
    state = await createTempAutohandHome();
    session = await launchTuistorySession({
      command: process.execPath,
      args: ['--import', 'tsx', path.resolve('src/testing/scenarios/fullScreenLiveOutputPtyScenario.tsx')],
      cwd: process.cwd(),
      cols: 80, rows: 30, waitForDataTimeout: 15_000,
      env: { ...process.env, AUTOHAND_HOME: state.autohandHome, CI: 'false', TERM: 'xterm-256color', FORCE_COLOR: '3', NO_COLOR: undefined },
    });
    const screens = await runFullScreenLiveOutputScenario(session);
    expect(screens.highlightedBefore).toContain('❯ thanks');
    expect(screens.highlightedBefore).not.toContain('fixture-history-50');
    expect(screens.expanded).toContain('live-row-1\n');
    expect(screens.expanded).toContain('Ctrl+O collapse');
    expect(screens.paged).not.toContain('live-row-1\n');
    expect(screens.resized).toContain('preserved draft');
    expect(session.getRawOutput().indexOf('\x1b[?7l')).toBeGreaterThan(session.getRawOutput().indexOf('\x1b[?1049h'));
    const clearedAt = screens.resizeOutput.indexOf('\x1b[1;1H\x1b[2K');
    expect(clearedAt).toBeGreaterThanOrEqual(0);
    expect(screens.resizeOutput).not.toMatch(/\x1b\[(?:[023])?J/u);
    expect(screens.resizeOutput.indexOf('Autohand Code', clearedAt)).toBeGreaterThan(clearedAt);
    const resizedRows = screens.resized.split('\n');
    expect(resizedRows[0]).toContain('Autohand Code');
    expect(resizedRows.filter(row => row.includes('Back to bottom · Ctrl+End'))).toHaveLength(1);
    expect(resizedRows.filter(row => row.includes('❯ preserved draft'))).toHaveLength(1);
    expect(resizedRows.every(row => row.length <= 48)).toBe(true);
    expect(screens.collapsed).toContain('Ctrl+O expand');
    expect(screens.collapsed).toContain('live-row-60');
    expect(screens.highlightedAfter).toContain('❯ thanks');
    await exitInteractive(session);
    expect(session.getRawOutput()).toContain('FULL_SCREEN_PTY_EXIT');
    expect(session.getRawOutput().lastIndexOf('\x1b[?7h')).toBeLessThan(session.getRawOutput().lastIndexOf('\x1b[?1049l'));
  });

  it('keeps the slash menu intact and within a narrower terminal after resize', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 140, rows: 30,
    });
    await session.waitForText('❯');
    await session.type('/');
    await session.waitForText('Tab to accept');
    await session.waitIdle();
    const menuRows = (screen: string) => screen.split('\n').filter(row => /^[▸ ] \//u.test(row));
    const wide = outputViewport(session);
    expect(menuRows(wide).length).toBeGreaterThan(0);
    const resizeOffset = session.getRawOutput().length;
    await session.resize({ cols: 60, rows: 30 });
    await session.text({ timeout: 5_000, waitFor: screen => screen.split('\n').every(row => row.length <= 60) && screen.includes('Tab to accept') });
    await session.waitIdle();
    const narrow = outputViewport(session);
    const narrowRows = narrow.split('\n');
    const resizePaint = session.getRawOutput().slice(resizeOffset);
    expect(resizePaint).toContain('\x1b[1;1H\x1b[2K');
    expect(resizePaint).not.toMatch(/\x1b\[(?:[023])?J/u);
    expect(narrowRows[0]).toContain('Autohand Code');
    expect(menuRows(narrow).map(row => row.split(/ {2}/u)[0])).toEqual(menuRows(wide).map(row => row.split(/ {2}/u)[0]));
    expect(narrowRows.filter(row => row.includes('Tab to accept'))).toHaveLength(1);
    expect(narrowRows.find(row => row.includes('Tab to accept'))?.trimEnd()).toBe('  Tab to accept · ↑↓ to navigate');
    expect(narrowRows.findIndex(row => row.includes('Tab to accept'))).toBeLessThan(narrowRows.findIndex(row => row.includes('❯ /')));
    expect(narrowRows.every(row => row.length <= 60)).toBe(true);
    await session.press('esc');
    await exitInteractive(session);
  });

  it('shows product identity at the top and the configured status below the composer', async () => {
    server = await createMockAutohandAINativeSequenceServer([{ content: 'HEADER_WORK_DONE', delayMs: 1500 }]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', baseUrl: server.baseUrl },
      features: { fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 },
      network: { maxRetries: 0 },
      ui: { promptSuggestions: false, terminalBell: false, showCompletionNotification: false },
    } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--path', state.workspaceRoot, '--yes'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 180, rows: 40,
    });
    await session.waitForText('❯'); await session.waitIdle();
    const lines = outputViewport(session).split('\n');
    expect(lines[0]).toMatch(/Autohand Code \(v\d+\.\d+\.\d+/);
    expect(lines[1]).toContain(state.workspaceRoot);
    const composerRow = lines.findLastIndex(line => line.includes('❯'));
    const statusRow = lines.findIndex(line => line.includes('context left'));
    expect(statusRow).toBeGreaterThan(composerRow);
    expect(statusRow).toBeGreaterThanOrEqual(37);
    expect(lines[statusRow]).toContain('? shortcuts');
    expect(lines.join('\n')).not.toContain('Full screen');
    await startFullScreenHeaderProbe(session);
    const workingLines = outputViewport(session).split('\n');
    expect(workingLines[2]).not.toContain('esc to cancel');
    expect(workingLines.findIndex(line => line.includes('esc to cancel'))).toBeGreaterThan(2);
    expect(workingLines.filter(line => line.includes('esc to cancel'))).toHaveLength(1);
    expect(workingLines.findLastIndex(line => line.includes('❯'))).toBe(composerRow);
    await session.waitForText('HEADER_WORK_DONE', { timeout: 15_000 });
    await exitInteractive(session);
    expect(session.getRawOutput()).toContain('\x1b[?1049l');
  });
  it('places the hardware caret inside the composer on a tall empty screen and after resize', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: undefined }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000,
      cols: 180, rows: 58, env: { TERM_PROGRAM: 'ghostty' },
    });
    await session.waitForText('❯');
    await session.type('aka'); await session.waitForText('❯ aka');
    expect(composerCaretLine(session)).toBe('❯ aka|');
    await session.resize({ cols: 80, rows: 24 });
    await expect.poll(() => composerCaretLine(session)).toBe('❯ aka|');
    await session.press('left'); await session.type('X'); await session.waitForText('❯ akXa');
    expect(composerCaretLine(session)).toBe('❯ akX|a');
    await exitInteractive(session);
  });

  it.each([140, 80, 48])('opens shortcut help above an anchored composer at %i columns', async (columns) => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: columns, rows: 40,
    });
    await session.waitForText('❯');
    const composerRow = () => outputViewport(session!).split('\n').findIndex(line => line.includes('❯'));
    await session.waitIdle();
    const baseline = composerRow();
    await session.type('?');
    await session.waitForText('Keyboard shortcuts');
    await session.waitIdle();
    await vi.waitFor(() => {
      expect(composerRow()).toBe(baseline);
      const screen = outputViewport(session!).split('\n');
      expect(screen.findIndex(line => line.includes('Keyboard shortcuts'))).toBeLessThan(baseline);
      if (columns >= 110) {
        expect(screen.find(line => line.includes('Compose'))).toContain('Session');
        expect(screen.find(line => line.includes('Compose'))).toContain('Transcript');
        expect(screen.find(line => line.includes('/whatityped'))).toMatch(/\/whatityped\s+Typed history/);
      }
      expect(composerCaretLine(session!)).toMatch(/^❯ \|/);
    }, { timeout: 5_000, interval: 20 });
    await session.type('?');
    await session.type('still editable');
    await session.waitForText('❯ still editable');
    expect(composerRow()).toBe(baseline);
    expect(composerCaretLine(session)).toBe('❯ still editable|');
    await exitInteractive(session);
  });

  it('opens the slash menu above the composer and keeps the status bar at the bottom', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
    });
    await session.waitForText('❯'); await session.waitIdle();
    const lines = () => outputViewport(session!).split('\n');
    const baseline = lines().findIndex(line => line.includes('❯'));
    await session.type('/'); await session.waitForText('/about'); await session.waitIdle();
    expect(lines().findIndex(line => line.includes('❯ /'))).toBe(baseline);
    expect(lines().findIndex(line => line.includes('/about'))).toBeLessThan(baseline);
    await session.press('esc'); await session.press('backspace'); await session.type('menu closed');
    await session.waitForText('❯ menu closed');
    await expect.poll(() => composerCaretLine(session)).toBe('❯ menu closed|');
    await exitInteractive(session);
  });

  it('supports mouse editing and wheel scrolling without losing the draft', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false, keybindingProfile: 'codex' } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30, env: { TERM_PROGRAM: 'ghostty' },
    });
    await session.waitForText('History item 79');
    await session.type('hello'); await session.waitIdle();
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    const lines = outputViewport(session).split('\n');
    const row = lines.findIndex(line => line.includes('❯ hello'));
    await clickFullScreenComposer(session, 4, row);
    await session.type('X');
    await session.waitForText('❯ heXllo');
    await session.scrollUp(3, 5, 3); await session.waitIdle();
    expect(outputViewport(session)).toContain('Back to bottom · Ctrl+End');
    expect(outputViewport(session)).toContain('heXllo');
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    await session.press(['ctrl', 'c']);
    await typeMultilineDraft(session, Array.from({ length: 10 }, (_, index) => `line-${index}`));
    await session.waitForText('line-9'); await session.waitIdle();
    const targetRow = outputViewport(session).split('\n').findIndex(line => line.includes('line-8'));
    await clickFullScreenComposer(session, 4, targetRow);
    await session.type('X');
    await session.waitForText('liXne-8');
    await exitInteractive(session);
  });

  it.each(['ghostty', 'iTerm.app'])('scrolls the transcript with the wheel while a request is running on %s', async termProgram => {
    server = await createMockAutohandAINativeSequenceServer([{ content: 'WHEEL_WORK_DONE', delayMs: 15_000 }]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', baseUrl: server.baseUrl },
      features: { fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 },
      network: { maxRetries: 0 },
      ui: { promptSuggestions: false, terminalBell: false, showCompletionNotification: false },
    } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--yes'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 160, rows: 30,
      env: { TERM_PROGRAM: termProgram, LC_TERMINAL: undefined },
    });
    await session.waitForText('History item 79');
    await session.type('Keep investigating the repository'); await session.press('enter');
    await session.waitForText('esc to cancel'); await session.waitIdle();
    // Without mouse reporting the alternate screen turns the wheel into arrow keys, which walk the prompt history.
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    await session.scrollUp(3, 5, 3);
    await session.waitForText('Back to bottom · Ctrl+End');
    expect(outputViewport(session)).not.toContain('❯ Keep investigating the repository|');
    expect(composerCaretLine(session)).not.toContain('Keep investigating');
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    await session.write('\x1b[1;5F');
    await session.waitForText('WHEEL_WORK_DONE', { timeout: 20_000 });
    await session.waitIdle();
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    await exitInteractive(session);
    expect(isTerminalMouseTrackingEnabled(session)).toBe(false);
  }, 60_000);

  it('keeps streamed narration before its tool call during execution and after the answer', async () => {
    const narration = 'STREAMED_AHEAD of the tool call.';
    server = await createMockAutohandAINativeSequenceServer([
      { content: narration, toolCallDelayMs: 300, toolCall: { id: 'streamed-ahead', name: 'run_command', args: { command: 'sleep', args: ['2'] } } },
      { content: 'STREAMED_AHEAD_ANSWER' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 6, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--yes', '--path', state.workspaceRoot, '--config', state.configPath], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 40,
    });
    await session.waitForText('❯', { timeout: 20_000 });
    await session.type('go'); await session.press('enter');
    await session.waitForText(narration, { timeout: 15_000 });
    // It used to vanish the moment the reply ended and nothing of it came back until the final answer.
    await session.waitForText('sleep 2', { timeout: 15_000 });
    expect(outputViewport(session)).toMatch(/STREAMED_AHEAD of the tool call\.[\s\S]*sleep 2/u);
    await session.waitForText('STREAMED_AHEAD_ANSWER', { timeout: 20_000 });
    await session.text({ timeout: 10_000, waitFor: () => !outputViewport(session!).includes('esc to cancel') });
    await session.waitIdle();
    const finished = outputViewport(session);
    expect(finished).toMatch(/STREAMED_AHEAD of the tool call\.[\s\S]*sleep 2[\s\S]*STREAMED_AHEAD_ANSWER/u);
    expect(finished.split(narration)).toHaveLength(2);
    await exitInteractive(session);
  }, 60_000);

  it('copies dragged transcript text and leaves plain clicks inert', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
      // SSH keeps the copy on OSC 52 so the test never touches the developer's macOS clipboard.
      env: { TERM_PROGRAM: 'ghostty', SSH_CONNECTION: 'tuistory 0 localhost 22' },
    });
    await session.waitForText('History item 79'); await session.waitIdle();
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    const lines = outputViewport(session).split('\n');
    const row = lines.findIndex(line => line.includes('History item 78'));
    const column = lines[row]!.indexOf('History item 78');

    await dragFullScreenTranscript(session, { column, row }, { column: column + 14, row });
    await session.waitForText('Copied selection');
    expect(lastClipboardWrite(session)).toBe('History item 78');
    // The launcher disables colour (NO_COLOR, FORCE_COLOR=0); the selection must still be visible.
    expect(session.getRawOutput()).toContain('\x1b[7mHistory item 78\x1b[27m');

    const before = outputViewport(session);
    await clickFullScreenComposer(session, column + 1, row);
    expect(lastClipboardWrite(session)).toBe('History item 78');
    expect(outputViewport(session)).not.toContain('Ctrl+O collapse');
    expect(outputViewport(session).split('\n').slice(0, row + 1)).toEqual(before.split('\n').slice(0, row + 1));
    await session.type('still editable');
    await session.waitForText('❯ still editable');
    await exitInteractive(session);
  });

  it('selects and copies transcript text above and below the viewport', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 100, rows: 30,
      env: { TERM_PROGRAM: 'ghostty', SSH_CONNECTION: 'tuistory 0 localhost 22' },
    });
    await session.waitForText('History item 79');
    await session.type('draft');
    await session.press('pageup');
    await session.waitForText('Back to bottom');
    await session.press(['ctrl', 'a']);
    await session.waitForText('Ctrl+C to copy', { timeout: 5_000 });
    await session.press(['ctrl', 'c']);
    await session.waitForText('Copied selection');
    const copied = lastClipboardWrite(session);
    expect(copied?.match(/History item \d+ — preserved transcript/g)).toEqual(
      Array.from({ length: 80 }, (_, index) => `History item ${index} — preserved transcript`),
    );
    expect(copied).not.toContain('Back to bottom');
    await session.press('escape');
    await session.press(['ctrl', 'a']);
    await session.type('my ');
    await session.waitForText('my draft');
    await exitInteractive(session);
  });

  it('holds history still through a tool turn, opens the clicked result and replays the turn once on resume', async () => {
    const narration = 'Reading the build pipeline before implementing.';
    const nextStep = 'Checking the other output.';
    const history = Array.from({ length: 40 }, (_, index) => `History line ${index}`).join('\n\n');
    server = await createMockAutohandAINativeSequenceServer([
      { content: history },
      { content: narration, toolCallDelayMs: 400, toolCall: { id: 'tail-first', name: 'run_command', args: LONG_OUTPUT_COMMAND } },
      { content: nextStep, toolCallDelayMs: 400, toolCall: { id: 'tail-second', name: 'run_command', args: { command: 'seq', args: ['-f', 'other-%g', '1', '40'] } } },
      { content: 'STABLE_TAIL_DONE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 6, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    const launch = (args: string[]) => launchBuiltAutohand(args, {
      autohandHome: state!.autohandHome, cwd: state!.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 40,
      // SSH keeps the copy on OSC 52 so the test never touches the developer's macOS clipboard.
      env: { TERM_PROGRAM: 'ghostty', SSH_CONNECTION: 'tuistory 0 localhost 22' },
    });
    session = await launch(['--yes', '--path', state.workspaceRoot, '--config', state.configPath]);
    await session.waitForText('❯', { timeout: 20_000 });
    await session.type('first request'); await session.press('enter');
    await session.waitForText('History line 39', { timeout: 30_000 });
    await session.text({ timeout: 10_000, waitFor: () => !outputViewport(session!).includes('esc to cancel') });

    const anchorRows = await trackTranscriptRowDuringTurn(session, 'second request', 'History line 39', 'STABLE_TAIL_DONE');
    expect(anchorRows.length).toBeGreaterThan(3);
    expect(anchorRows).toEqual([...anchorRows].sort((above, below) => below - above));
    // The spacer line printed after each turn used to paint the whole frame one row lower.
    expect(session.getRawOutput()).not.toMatch(/\x1b\[1E(?:\x1b\[[0-9;]*m)*>_ /u);
    await session.waitIdle();
    const rowOf = (text: string) => outputViewport(session!).split('\n').findIndex(line => line.includes(text));
    // Details open in the place of their result and closing them puts every row back where it was.
    const resultRow = rowOf('$ seq -f row-%g 1 40');
    const doneRow = rowOf('STABLE_TAIL_DONE');
    expect(rowOf(narration)).toBeGreaterThanOrEqual(0);
    expect(rowOf(narration)).toBeLessThan(resultRow);
    expect(resultRow).toBeLessThan(rowOf(nextStep));
    expect(rowOf(nextStep)).toBeLessThan(rowOf('$ seq -f other-%g 1 40'));
    expect(outputViewport(session)).toContain('Click to expand');
    expect(outputViewport(session)).toContain('Click or Ctrl+O to expand');
    await clickFullScreenTranscript(session, 2, resultRow);
    await session.waitForText('Ctrl+O to collapse');
    expect(outputViewport(session)).toContain('row-10');
    expect(outputViewport(session)).not.toContain('other-10');
    expect(rowOf('$ seq -f row-%g 1 40')).toBeLessThanOrEqual(resultRow);
    expect(rowOf('Ctrl+O to collapse')).toBe(rowOf('$ seq -f row-%g 1 40') - 1);
    await clickFullScreenTranscript(session, 2, rowOf('Ctrl+O to collapse'));
    await session.text({ timeout: 5_000, waitFor: () => !outputViewport(session!).includes('Ctrl+O to collapse') });
    expect(rowOf('$ seq -f row-%g 1 40')).toBe(resultRow);
    expect(rowOf('STABLE_TAIL_DONE')).toBe(doneRow);
    await clickFullScreenTranscript(session, 2, rowOf('$ seq -f other-%g 1 40'));
    await session.waitForText('other-10');
    await session.press(['ctrl', 'o']);
    await session.text({ timeout: 5_000, waitFor: () => !outputViewport(session!).includes('Ctrl+O to collapse') });
    expect(rowOf('STABLE_TAIL_DONE')).toBe(doneRow);

    const row = rowOf('STABLE_TAIL_DONE');
    const column = outputViewport(session).split('\n')[row]!.indexOf('STABLE_TAIL_DONE');
    await dragFullScreenTranscript(session, { column, row }, { column: column + 15, row });
    await session.waitForText('Copied selection');
    expect(lastClipboardWrite(session)).toBe('STABLE_TAIL_DONE');
    await exitInteractive(session);

    const [sessionId] = (await readdir(path.join(state.autohandHome, 'sessions'))).filter(name => !name.endsWith('.json'));
    // Replaying a stored session needs no model: the same home, offline, signed in as the fixture user
    // (the cloud run drops the fixture token it could not verify).
    const offlineConfig = path.join(state.autohandHome, 'resume-config.json');
    await writeFile(offlineConfig, JSON.stringify({
      provider: 'openrouter',
      openrouter: { apiKey: 'tuistory-test-api-key', model: 'openai/gpt-4o-mini' },
      auth: { token: 'tuistory-test-token', expiresAt: '2099-01-01T00:00:00.000Z', user: { id: 'tuistory-test-user', email: 'tuistory@example.com', name: 'Tuistory Test' } },
      features: { fullScreenMode: true },
      autoReport: { enabled: false },
      sync: { enabled: false },
      traces: { consentVersion: 1 },
      ui: { checkForUpdates: false, showTips: false, repositoryReadiness: false, promptSuggestions: false },
    }));
    session = await launch(['resume', sessionId!, '--config', offlineConfig, '--offline']);
    await session.waitForText('STABLE_TAIL_DONE', { timeout: 20_000 });
    await session.waitIdle();
    const resumed = outputViewport(session);
    expect(resumed).toContain('❯ second request');
    expect(resumed).not.toContain(narration);
    expect(resumed.split('STABLE_TAIL_DONE')).toHaveLength(2);
    await exitInteractive(session);
  }, 120_000);

  it('reports a turn stopped with Escape as interrupted, not failed', async () => {
    let release: () => void = () => {};
    server = await createMockAutohandAINativeSequenceServer([
      { content: 'never delivered', responseGate: new Promise<void>(resolve => { release = resolve; }) },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 3, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--yes', '--config', state.configPath, '--path', state.workspaceRoot], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
    });
    await session.waitForText('❯', { timeout: 20_000 });
    // Under load the text and Enter can arrive as one chunk, which the composer treats as a paste.
    await session.type('start something long'); await session.waitForText('start something long'); await session.waitIdle();
    await session.press('enter');
    await session.waitForText('esc to cancel', { timeout: 20_000 });
    await session.press('esc');
    await session.waitForText('Interrupted in', { timeout: 10_000 });
    await session.waitIdle();
    expect(outputViewport(session)).not.toContain('Failed in');
    expect(outputViewport(session)).not.toContain('Session failed');
    release();
    await session.type('still usable'); await session.waitForText('❯ still usable');
    await exitInteractive(session);
  }, 90_000);

  it('shows a command stopped with Escape as interrupted, not as a failed tool', async () => {
    server = await createMockAutohandAINativeSequenceServer([
      { content: 'Running.', toolCall: { id: 'long-command', name: 'run_command', args: { command: 'sleep', args: ['30'] } } },
      { content: 'never reached' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 3, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--yes', '--config', state.configPath, '--path', state.workspaceRoot], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
    });
    await session.waitForText('❯', { timeout: 20_000 });
    // Under load the text and Enter can arrive as one chunk, which the composer treats as a paste.
    await session.type('run something long'); await session.waitForText('run something long'); await session.waitIdle();
    await session.press('enter');
    await session.waitForText('run_command sleep 30', { timeout: 20_000 });
    await session.press('esc');
    await session.waitForText('Interrupted in', { timeout: 10_000 });
    await session.waitIdle();
    const screen = outputViewport(session);
    expect(screen).toContain('⊘ run_command');
    expect(screen).not.toContain('× run_command');
    expect(screen).not.toContain('Tool execution aborted');
    expect(screen).not.toContain('Failed in');
    expect(server.requests).toHaveLength(1);
    await exitInteractive(session);
    const sessions = path.join(state.autohandHome, 'sessions');
    const [id] = (await readdir(sessions, { withFileTypes: true })).filter(entry => entry.isDirectory());
    const log = await readFile(path.join(sessions, id.name, 'conversation.jsonl'), 'utf8');
    const rows = log.trim().split('\n').map(line => JSON.parse(line));
    const results = rows.filter(row => row.role === 'tool' && row.tool_call_id === 'long-command' && !row._meta?.stream);
    expect(results).toHaveLength(1);
    expect(results[0].content).toMatch(/aborted/i);
  }, 90_000);

  it('returns from status when Ghostty sends protocol-encoded Escape', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000,
      cols: 120, rows: 40, env: { TERM_PROGRAM: 'ghostty' },
    });
    await session.waitForText('❯');
    await session.type('/status'); await session.press('enter');
    await session.waitForText('(tab to cycle)');
    session.writeRaw('\x1b[27u');
    await session.waitForText('? shortcuts', { timeout: 2_000 });
    await session.waitIdle();
    await session.type('after enhanced escape');
    await session.waitForText('❯ after enhanced escape');
    await expect.poll(() => composerCaretLine(session)).toBe('❯ after enhanced escape|');
    await exitInteractive(session);
  });

  it('preserves the about logo and returns from status to an editable composer', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await session.waitForText('❯');
    await session.type('/about'); await session.press('enter');
    await session.waitForText('docs.autohand.ai');
    const visibleRows = (text: string) => text.split('\n').map(line => line.trimEnd()).filter(line => line.trim()).join('\n');
    const withoutGutter = (text: string) => text.split('\n').map(line => line.startsWith(gutter) ? line.slice(gutter.length) : line).join('\n');
    expect(visibleRows(withoutGutter(outputViewport(session)))).toContain(visibleRows(renderAutohandLogo({ columns: 120 })));
    await session.type('/status'); await session.press('enter');
    await session.waitForText('(tab to cycle)', { timeout: 15_000 });
    await session.press('tab'); await session.waitForText('Autohand preferences');
    await session.press('esc'); await session.waitForText('? shortcuts');
    await session.type('after status'); await session.waitForText('❯ after status');
    await expect.poll(() => composerCaretLine(session)).toBe('❯ after status|');
    await exitInteractive(session);
  }, 40_000);

  it('pages, searches, resizes and returns from usage without losing the composer or history', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true, cliUsageV2: true }, ui: { promptSuggestions: false, terminalBell: false, showCompletionNotification: false } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--offline'], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30 });
    await session.waitForText('History item 79', { timeout: 30_000 });
    const snapshot = await readFile(new URL('../../src/testing/snapshots/full-screen.txt', import.meta.url), 'utf8');
    for (const line of snapshot.trimEnd().split('\n')) expect(outputViewport(session)).toContain(line);
    await session.type('preserved draft'); await session.waitForText('❯ preserved draft');
    await session.write('\x1b[1;5H'); await session.waitForText('History item 0');
    await session.waitForText('Back to bottom');
    await session.press('esc'); await session.waitForText('History item 79');
    expect(outputViewport(session)).toContain('preserved draft');
    await session.press('pageup'); await session.waitForText('Back to bottom');
    expect(outputViewport(session)).not.toContain('History item 79');
    await session.press(['ctrl', 'f']); await session.type('History item 20'); await session.press('enter');
    await session.waitForText('History item 20'); await session.press('esc');
    expect(outputViewport(session)).toContain('preserved draft');
    await session.resize({ cols: 60, rows: 20 }); await session.text();
    expect(outputViewport(session)).toContain('preserved draft');
    await expect.poll(() => outputViewport(session!)).toContain('History item 20');
    await session.write('\x1b[1;5F'); await session.waitForText('History item 79');
    for (let i = 0; i < 'preserved draft'.length; i++) await session.press('backspace');
    await session.type('/usage'); await session.press('enter'); await session.waitForText('Activity overview');
    await session.press('esc'); await session.waitForText('? shortcuts');
    expect(outputViewport(session)).toContain('History item 79');
    await session.type('draft after modal'); await session.waitForText('❯ draft after modal');
    expect(isTerminalMouseTrackingEnabled(session)).toBe(true);
    await exitInteractive(session);
  }, 90_000);

  it('keeps the composer usable while working and paging through expanded output', async () => {
    server = await createMockAutohandAINativeSequenceServer([
      { content: 'Listing rows.', toolCall: { id: 'full-screen-output', name: 'run_command', args: LONG_OUTPUT_COMMAND } },
      { content: 'FULL_SCREEN_DONE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--yes', '--config', state.configPath, '--path', state.workspaceRoot], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 80, rows: 24,
    });
    await runLongOutputTurn(session, 'FULL_SCREEN_DONE');
    expect(outputViewport(session)).toContain('❯');
    expect(outputViewport(session)).not.toContain('row-40');
    await session.press(['ctrl', 'o']); await session.waitForText('Ctrl+O to collapse');
    expect(outputViewport(session)).toContain('row-1');
    await session.type('draft remains editable'); await session.waitForText('❯ draft remains editable');
    await session.press('pagedown'); await session.text();
    expect(outputViewport(session)).not.toContain('Ctrl+O to collapse');
    expect(outputViewport(session)).toContain('draft remains editable');
    await session.write('\x1b[1;5F'); await session.waitForText('row-40');
    await session.press(['ctrl', 'o']); await session.waitForText('FULL_SCREEN_DONE');
    expect(outputViewport(session)).toContain('draft remains editable');
    expect(JSON.stringify(server.requests)).toContain('row-40');
    await exitInteractive(session);
  }, 90_000);

  it('retains formatted help in scrollable history after redraw', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await session.waitForText('❯');
    await session.type('/help'); await session.press('enter');
    await session.waitIdle();
    await session.type('help stays visible');
    await session.waitForText('❯ help stays visible');
    await session.waitForText('docs.autohand.ai');
    await session.write('\x1b[1;5H');
    await session.waitForText('/about');
    expect(outputViewport(session)).toContain('help stays visible');
    await exitInteractive(session);
  });

  it('shows the permissions report in the transcript and keeps it after a redraw', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await session.waitForText('❯');
    await session.type('/permissions'); await session.press('enter');
    await session.waitForText('Permission Settings');
    await session.type('permissions stay visible');
    await session.waitForText('❯ permissions stay visible');
    const viewport = outputViewport(session);
    expect(viewport).toContain('Permission Settings');
    expect(viewport).toContain('Effective');
    expect(viewport).toContain('No AllowList entries');
    await exitInteractive(session);
  });

  it('lists saved sessions with /sessions and shows the current one with /session', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    const metadataPath = path.join(state.autohandHome, 'sessions', 'full-screen-history', 'metadata.json');
    await writeFile(metadataPath, JSON.stringify({ ...JSON.parse(await readFile(metadataPath, 'utf8')), title: 'Seeded sessions listing' }));
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await session.waitForText('❯');
    await session.type('/sessions'); await session.press('enter');
    await session.waitForText('Seeded sessions listing', { timeout: 10_000 });
    let viewport = outputViewport(session);
    expect(viewport).toContain('full-screen-history');
    expect(viewport).toContain('/resume <id>');

    await session.type('/session'); await session.press('enter');
    await session.waitForText('Current session', { timeout: 10_000 });
    viewport = outputViewport(session);
    expect(viewport).toMatch(/Messages:\s*\d+/);
    await exitInteractive(session);

    // The `autohand sessions` subcommand prints the same list and exits.
    session = await launchBuiltAutohand(['sessions'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await waitForExit(session, 15_000);
    expectCleanExit(session);
    expect(session.readAll()).toContain('Seeded sessions listing');
  });

  it('marks command activity while reading history and returns to it without moving the draft', async () => {
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, ui: { promptSuggestions: false } } });
    await seedFullScreenHistory(state.autohandHome, state.workspaceRoot);
    session = await launchBuiltAutohand(['resume', 'full-screen-history', '--config', state.configPath, '--offline'], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 120, rows: 40,
    });
    await session.waitForText('History item 79');
    await session.write('\x1b[1;5H'); await session.waitForText('History item 0');
    await session.type('/missing-full-screen-command'); await session.press('enter');
    await session.waitForText('New activity · ↓ Back to bottom');
    expect(outputViewport(session)).toContain('History item 0');
    await session.type('preserved draft');
    await session.waitForText('❯ preserved draft');
    const beforeRow = outputViewport(session).split('\n').findIndex(line => line.includes('❯ preserved draft'));
    await session.press('esc');
    await session.waitForText('Command /missing-full-screen-command is not supported.');
    expect(outputViewport(session)).not.toContain('New activity');
    expect(outputViewport(session).split('\n').findIndex(line => line.includes('❯ preserved draft'))).toBe(beforeRow);
    await expect.poll(() => composerCaretLine(session)).toBe('❯ preserved draft|');
    await exitInteractive(session);
  });

  it('defaults to full screen and persists opt-out across restarts', async () => {
    auth = await createMockAuthServer();
    const env = { AUTOHAND_API_URL: auth.baseUrl, AUTOHAND_AUTH_URL: auth.baseUrl, AUTOHAND_AUTH_API_URL: `${auth.baseUrl}/api/auth` };
    state = await createTempAutohandHome({ config: { features: { fullScreenMode: undefined }, ui: { promptSuggestions: false } } });
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, env });
    await session.waitForText('❯');
    expect(session.getRawOutput()).toContain('\x1b[?1049h');
    expect(outputViewport(session)).toContain('? shortcuts');
    await session.type('/experiments disable full_screen_mode'); await session.press('enter');
    await session.waitForText('Restart');
    const config = JSON.parse(await readFile(state.configPath, 'utf8'));
    expect(config.features.fullScreenMode).toBe(false);
    expect(outputViewport(session)).toContain('? shortcuts');
    await exitInteractive(session);
    session.close();
    session = await launchBuiltAutohand(['--config', state.configPath, '--offline'], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, env });
    await session.waitForText('❯');
    expect(session.getRawOutput()).not.toContain('\x1b[?1049h');
    await session.type('inline opt-out works'); await session.waitForText('❯ inline opt-out works');
    await exitInteractive(session);
  });
});
