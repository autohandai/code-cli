/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PtyDriver } from '../../../src/testing/drivers/pty-driver.js';
import { runTypedMessageHistoryPtyScenario } from '../../../src/testing/scenarios/typedMessageHistoryScenario.js';

const terminal = new PtyDriver();
afterEach(() => terminal.close());

describe('composer history in node-pty', () => {
  it('keeps tips below the summary while recalling edits, restoring a draft and exiting with Ctrl+C', async () => {
    terminal.launch(process.execPath, ['--import', 'tsx', 'src/testing/scenarios/typedMessageHistoryPtyScenario.tsx']);
    await terminal.waitFor(/Completed in 0m 02s[^\r\n]*\r?\nTip: Type \/review security/u);
    await runTypedMessageHistoryPtyScenario(terminal);
    expect(terminal.snapshot()).toContain('SUBMITTED 4: unfinished restored');
  });

  // Typing ahead while the CLI is busy, SSH, tmux send-keys and dictation tools deliver
  // the text and its Enter in one read. The Enter must still submit.
  it('submits a message whose Enter arrives in the same read as its text', async () => {
    terminal.launch(process.execPath, ['--import', 'tsx', 'src/testing/scenarios/typedMessageHistoryPtyScenario.tsx']);
    await terminal.waitFor('SUBMITTED 0:', 20_000);
    terminal.type('first\r');
    await terminal.waitFor('SUBMITTED 1: first');
    terminal.type('second\r');
    await terminal.waitFor('SUBMITTED 2: second');
  });

  it('keeps the first letter of the next draft when it arrives together with Enter', async () => {
    terminal.launch(process.execPath, ['--import', 'tsx', 'src/testing/scenarios/typedMessageHistoryPtyScenario.tsx']);
    await terminal.waitFor('SUBMITTED 0:', 20_000);
    terminal.type('hey');
    await terminal.waitFor('❯ hey');
    terminal.type('\rj');
    await terminal.waitFor('SUBMITTED 1: hey', 3_000);
    terminal.type('oke\r');
    await terminal.waitFor('SUBMITTED 2: joke', 3_000);
  });
});
