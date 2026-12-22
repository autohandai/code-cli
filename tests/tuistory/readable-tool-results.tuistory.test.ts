/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { outputViewport } from '../../src/testing/scenarios/compactOutputScenario.js';
import { clickFullScreenTranscript } from '../../src/testing/scenarios/fullScreenScenario.js';
import { createMockAutohandAINativeSequenceServer, createTempAutohandHome, exitInteractive, launchBuiltAutohand, type MockNativeToolServer, type TuistoryTempState } from './helpers/autohandTuistory.js';

const PEER_OUTCOME_SCRIPT = `return { ok: true, output: JSON.stringify({ messages: [{ version: 1, messageId: "m1", from: "peer-09f0ce2d", senderAlias: "cli-3-cb", content: "Hello from the other session\\nsecond line", sequence: 1 }], cursor: "c1" }) };`;
const BLOCKED_SCRIPT = 'return await tools.run_command({ command: "rm", args: ["-rf", "scratch"] });';

describe('readable tool results in full-screen mode', () => {
  let server: MockNativeToolServer | undefined;
  let state: TuistoryTempState | undefined;
  let session: Session | undefined;

  afterEach(async () => {
    session?.close();
    await server?.close();
    await state?.cleanup();
    session = undefined; server = undefined; state = undefined;
  });

  it('hangs a script result under ⎿ as sentences and shows why a blocked call did not run', async () => {
    server = await createMockAutohandAINativeSequenceServer([
      { content: 'Reading peer messages.', toolCall: { id: 'peer-read', name: 'run_tool_script', args: { script: PEER_OUTCOME_SCRIPT } } },
      { content: '', toolCall: { id: 'blocked-rm', name: 'run_tool_script', args: { script: BLOCKED_SCRIPT } } },
      { content: 'READABLE_RESULTS_DONE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { fullScreenMode: true, autohand_inference: true },
      permissions: { denyList: ['run_command:rm*'] },
      agent: { autoMemory: false, maxIterations: 6, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--yes', '--config', state.configPath, '--path', state.workspaceRoot], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
    });
    await session.waitForText('❯');
    await session.type('Check messages from the other session, then clean up.');
    await session.press('enter');
    await session.waitForText('READABLE_RESULTS_DONE', { timeout: 60_000 });

    // The two scripts ran back to back, so they share a summary line; each is one ⎿ row until opened.
    const summary = 'Ran 1 script, did not run 1 other call';
    const closed = outputViewport(session);
    expect(closed).toMatch(/( *)Ran 1 script, did not run 1 other call\n\1 {2}⎿ Ran script · no tool calls · \d+ms\n\1 {2}⎿ × Tool 'run_command' was denied by the permission policy\./u);

    const lines = closed.split('\n');
    const row = lines.findIndex(line => line.includes(summary));
    await clickFullScreenTranscript(session, lines[row]!.indexOf(summary) + 2, row);
    await session.waitForText('from cli-3-cb', { timeout: 15_000 });
    // Rows sit behind the full-screen gutter; the tree indent is relative to the summary line.
    const screen = outputViewport(session);
    expect(screen).toMatch(/( *)⎿ Ran script · no tool calls · \d+ms\n\1 {2}1 message\n\1 {2}from cli-3-cb: Hello from the other session/u);
    expect(screen).not.toContain('\\"');
    expect(session.readAll()).not.toContain('\\"');
    await exitInteractive(session);
  }, 120_000);

  it('sums up consecutive calls on one line and opens the group with a click', async () => {
    server = await createMockAutohandAINativeSequenceServer([
      { content: '', toolCall: { id: 'echo-one', name: 'run_command', args: { command: 'echo', args: ['first-run'] } } },
      { content: '', toolCall: { id: 'echo-two', name: 'run_command', args: { command: 'echo', args: ['second-run'] } } },
      { content: '', toolCall: { id: 'list', name: 'run_command', args: { command: 'ls' } } },
      { content: '', toolCall: { id: 'read-notes', name: 'read_file', args: { path: 'notes.txt' } } },
      { content: '', toolCall: { id: 'blocked-rm', name: 'run_command', args: { command: 'rm', args: ['-rf', 'scratch'] } } },
      { content: 'GROUPED_CALLS_DONE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl },
      features: { codeMode: false, fullScreenMode: true, autohand_inference: true },
      permissions: { denyList: ['run_command:rm*'] },
      agent: { autoMemory: false, maxIterations: 10, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    await writeFile(path.join(state.workspaceRoot, 'notes.txt'), 'line one\nline two\n');
    session = await launchBuiltAutohand(['--yes', '--config', state.configPath, '--path', state.workspaceRoot], {
      autohandHome: state.autohandHome, cwd: state.workspaceRoot, waitForDataTimeout: 15_000, cols: 100, rows: 30,
    });
    await session.waitForText('❯');
    await session.type('Look around the workspace.');
    await session.press('enter');
    await session.waitForText('GROUPED_CALLS_DONE', { timeout: 60_000 });

    const summary = 'Ran 3 shell commands, read 1 file, did not run 1 other call';
    const closed = outputViewport(session);
    expect(closed).toMatch(new RegExp(`( *)${summary}\\n\\1 {2}⎿ \\$ echo first-run\\n\\1 {2}⎿ \\$ echo second-run\\n\\1 {2}⎿ \\$ ls\\n\\1 {2}⎿ notes\\.txt\\n\\1 {2}⎿ × [^\\n]*denied`, 'u'));
    expect(closed).not.toContain('    first-run');

    const lines = closed.split('\n');
    const row = lines.findIndex(line => line.includes(summary));
    const column = lines[row]!.indexOf(summary) + 2;
    await clickFullScreenTranscript(session, column, row);
    await session.waitForText('    first-run', { timeout: 15_000 });
    expect(outputViewport(session)).toMatch(/⎿ \$ echo first-run\n *first-run\n/u);
    expect(outputViewport(session)).toMatch(/⎿ notes\.txt\n *2 lines - \d+ B\n/u);

    // The view follows the newest output, so the taller open group can move the summary line up.
    const openRow = outputViewport(session).split('\n').findIndex(line => line.includes(summary));
    await clickFullScreenTranscript(session, column, openRow);
    await expect.poll(() => outputViewport(session!), { timeout: 15_000 }).not.toContain('    first-run');
    await exitInteractive(session);
  }, 120_000);
});
