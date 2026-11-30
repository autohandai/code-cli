/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { outputViewport } from '../../src/testing/scenarios/compactOutputScenario.js';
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
      { content: 'Cleaning up.', toolCall: { id: 'blocked-rm', name: 'run_tool_script', args: { script: BLOCKED_SCRIPT } } },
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

    const screen = outputViewport(session);
    // Rows sit behind the full-screen gutter; the tree indent is relative to the result's name.
    expect(screen).toMatch(/( *)✓ Ran script · no tool calls · \d+ms\n\1 {2}⎿ 1 message\n\1 {4}from cli-3-cb: Hello from the other session/u);
    expect(screen).toMatch(/( *)× Ran script\n\1 {2}⎿ Tool 'run_command' was denied by the permission policy\./u);
    expect(screen).not.toContain('\\"');
    expect(session.readAll()).not.toContain('\\"');
    await exitInteractive(session);
  }, 120_000);
});
