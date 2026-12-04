/** @license Apache-2.0 */
import path from 'node:path';
import type { Session as TerminalSession } from 'tuistory';
import { mkdir, writeFile } from 'node:fs/promises';
import { Session } from '../../session/SessionManager.js';
import type { PtyDriver } from '../drivers/pty-driver.js';
import { outputViewport } from './compactOutputScenario.js';
import { FULL_SCREEN_GUTTER } from '../../ui/ink/FullScreenFrame.js';

/** Blank columns the full-screen frame keeps between the window edge and its header and chat history. */
const GUTTER = ' '.repeat(FULL_SCREEN_GUTTER);

export async function cycleFullScreenStartupModes(session: TerminalSession): Promise<string[]> {
  await session.waitForText('❯', { timeout: 15_000 });
  await session.waitIdle();
  const status = () => outputViewport(session).split('\n').find(line => line.includes('context left'))?.split(' · ')[0] ?? '';
  const modes = [status()];
  for (const label of ['● YOLO', null, '● PLAN', '● AUTO']) {
    await session.press(['shift', 'tab']);
    if (label) await session.waitForText(label, { timeout: 15_000 });
    await session.waitIdle();
    modes.push(status());
  }
  return modes;
}

export async function requestFullScreenStartupWrite(session: TerminalSession): Promise<void> {
  await session.waitForText('● AUTO', { timeout: 15_000 });
  await session.type('Create the requested startup-check file.');
  await session.press('enter');
  await session.waitForText('AUTO_STARTUP_COMPLETE', { timeout: 20_000 });
  await session.text({ timeout: 5_000, waitFor: () => {
    const viewport = outputViewport(session);
    return viewport.includes('AUTO_STARTUP_COMPLETE') && viewport.includes('Completed in') && viewport.includes('● AUTO');
  } });
}

export async function startFullScreenHeaderProbe(session: TerminalSession): Promise<void> {
  await session.type('Say hello');
  await session.waitForText('❯ Say hello');
  await session.press('enter');
  await session.waitForText('esc to cancel', { timeout: 10_000 });
}

export async function inspectFullScreenStatusBar(session: TerminalSession) {
  await session.text({ timeout: 5_000, waitFor: () => /[░█]{10}/u.test(outputViewport(session)) });
  await session.waitIdle();
  const initial = outputViewport(session);
  await session.type('?');
  await session.waitForText('Keyboard shortcuts');
  await session.press('esc');
  await session.press(['ctrl', 'f']);
  await session.type('missing footer probe');
  await session.waitForText('No match');
  const finding = outputViewport(session);
  await session.press('esc');
  await session.waitIdle();
  const restored = outputViewport(session);
  session.resize({ cols: 160, rows: 24 });
  await session.text();
  return { initial, finding, restored, resized: outputViewport(session) };
}

export async function findHistoryDuringWork(session: TerminalSession): Promise<string> {
  await session.type('Keep investigating the repository');
  await session.press('enter');
  await session.waitForText('esc to cancel');
  await session.type('preserved draft');
  await session.waitForText('❯ preserved draft');
  await session.press(['ctrl', 'f']);
  await session.type('History item 20');
  await session.text({ timeout: 5_000, waitFor: () => {
    const viewport = outputViewport(session);
    return viewport.includes(GUTTER + 'History item 20 — preserved transcript') &&
      viewport.includes('❯ preserved draft') && viewport.includes('esc to cancel');
  } });
  const found = outputViewport(session);
  await session.press('enter');
  await session.press('esc');
  await session.waitForText('? shortcuts');
  return found;
}

export async function seedFullScreenHistory(home: string, project: string): Promise<void> {
  const date = new Date().toISOString();
  const metadata = { sessionId: 'full-screen-history', createdAt: date, lastActiveAt: date, projectPath: project,
    projectName: 'workspace', model: 'moa', messageCount: 80, status: 'completed' as const };
  await mkdir(path.join(home, 'sessions', metadata.sessionId), { recursive: true });
  const session = new Session(path.join(home, 'sessions', metadata.sessionId), metadata);
  for (let index = 0; index < 80; index++) await session.appendTransient({ role: 'assistant', content: `History item ${index} — preserved transcript`, timestamp: date });
  await session.save();
  await writeFile(path.join(home, 'sessions', metadata.sessionId, 'metadata.json'), JSON.stringify(metadata));
  await writeFile(path.join(home, 'sessions', 'index.json'), JSON.stringify({ sessions: [{ id: metadata.sessionId, projectPath: project, createdAt: date }], byProject: { [project]: [metadata.sessionId] } }));
}

export async function clickFullScreenComposer(session: TerminalSession, column: number, row: number): Promise<void> {
  await session.clickAt(column, row);
  const [cursorColumn, cursorRow] = session.getTerminalData().cursor;
  session.writeRaw(`\x1b[${cursorRow + 1};${cursorColumn + 1}R`);
  await session.waitIdle();
}

/** Left-button drag between two 0-based viewport cells, as a terminal reports it with SGR 1002 tracking. */
export async function dragFullScreenTranscript(
  session: TerminalSession,
  from: { column: number; row: number },
  to: { column: number; row: number },
): Promise<void> {
  session.writeRaw(`\x1b[<0;${from.column + 1};${from.row + 1}M`);
  session.writeRaw(`\x1b[<32;${to.column + 1};${to.row + 1}M`);
  session.writeRaw(`\x1b[<0;${to.column + 1};${to.row + 1}m`);
  await session.waitIdle();
}

/** A left-button press and release on one 0-based viewport cell. */
export async function clickFullScreenTranscript(session: TerminalSession, column: number, row: number): Promise<void> {
  session.writeRaw(`\x1b[<0;${column + 1};${row + 1}M`);
  session.writeRaw(`\x1b[<0;${column + 1};${row + 1}m`);
  await session.waitIdle();
}

/**
 * Submits a prompt and samples the screen until `finishedMarker` shows. Returns the viewport row of
 * `anchor` in every complete frame (one that still has the composer), in the order they were seen.
 */
export async function trackTranscriptRowDuringTurn(
  session: TerminalSession,
  prompt: string,
  anchor: string,
  finishedMarker: string,
): Promise<number[]> {
  await session.type(prompt);
  await session.press('enter');
  const rows: number[] = [];
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const lines = outputViewport(session).split('\n');
    const row = lines.findIndex(line => line.includes(anchor));
    if (row >= 0 && lines.some(line => line.startsWith('❯ Plan, search'))) rows.push(row);
    if (lines.some(line => line.includes(finishedMarker)) && !lines.some(line => line.includes('esc to cancel'))) return rows;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Turn did not finish with ${finishedMarker}`);
}

/** Text from the most recent OSC 52 clipboard write the CLI emitted. */
export function lastClipboardWrite(session: TerminalSession): string | null {
  const writes = [...session.getRawOutput().matchAll(/\x1b\]52;c;([A-Za-z0-9+/=]*)\x07/g)];
  const encoded = writes.at(-1)?.[1];
  return encoded === undefined ? null : Buffer.from(encoded, 'base64').toString('utf8');
}

export async function typeMultilineDraft(session: TerminalSession, lines: readonly string[]): Promise<void> {
  for (let index = 0; index < lines.length; index++) {
    await session.type(lines[index]!);
    if (index < lines.length - 1) {
      session.writeRaw('\n');
      await session.waitIdle();
    }
  }
}

export async function runFullScreenLiveOutputScenario(session: TerminalSession) {
  await session.waitForText('live-row-60');
  const highlightedBefore = await session.text({ only: { background: '#44475a' }, trimEnd: true });
  await session.type('preserved draft');
  await session.waitForText('❯ preserved draft');
  await session.press('pageup');
  await session.waitForText('Back to bottom');
  await session.press(['ctrl', 'o']);
  await session.waitForText('Ctrl+O collapse');
  const expanded = outputViewport(session);
  await session.press('pagedown');
  await session.text();
  const paged = outputViewport(session);
  const resizeOffset = session.getRawOutput().length;
  session.resize({ cols: 48, rows: 24 });
  await session.text({ timeout: 5_000, waitFor: screen => screen.split('\n').some(line => line.startsWith(`${GUTTER}>_ Autohand Code`)) && screen.includes('❯ preserved draft') });
  const resized = outputViewport(session);
  const resizeOutput = session.getRawOutput().slice(resizeOffset);
  await session.press(['ctrl', 'o']);
  await session.waitForText('Ctrl+O expand');
  await session.waitForText('live-row-60');
  const collapsed = outputViewport(session);
  await session.press(['ctrl', 'f']);
  await session.type('thanks');
  await session.press('enter');
  await session.press('esc');
  await session.waitForText('❯ thanks');
  const highlightedAfter = await session.text({ only: { background: '#44475a' }, trimEnd: true });
  return { expanded, paged, resized, resizeOutput, collapsed, highlightedBefore, highlightedAfter };
}

export async function runFullScreenLiveOutputPtyScenario(terminal: PtyDriver): Promise<void> {
  await terminal.waitFor('live-row-60');
  terminal.type('preserved draft');
  await terminal.waitFor('❯ preserved draft');
  let after = terminal.snapshot().length;
  terminal.type('\x06');
  await terminal.waitFor('Find:', 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('fixture-history-10');
  await terminal.waitFor(/fixture-history-9 fixture-history-10 fixture-history-11/u, 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('\x1b');
  await terminal.waitFor('? shortcuts', 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('\x1b[1;5F');
  await terminal.waitFor('live-row-60', 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('\x1b[5~');
  await terminal.waitFor('Back to bottom', 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('\x0f');
  await terminal.waitFor('Ctrl+O collapse', 10_000, after);
  await terminal.waitFor(/live-row-1\r?\n/u, 10_000, after);
  after = terminal.snapshot().length;
  terminal.type('\x0f');
  await terminal.waitFor('Ctrl+O expand', 10_000, after);
  after = terminal.snapshot().length;
  terminal.ctrlC();
  await terminal.waitFor('Plan, search, build anything', 10_000, after);
  terminal.ctrlC();
  await terminal.waitFor('Press Ctrl+C again to exit');
  terminal.ctrlC();
  await terminal.waitFor('FULL_SCREEN_PTY_EXIT');
}
