/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { runApplyPatchDiffScenario } from '../../src/testing/scenarios/applyPatchDiffScenario.js';
import {
  createMockAutohandAINativeSequenceServer,
  createTempAutohandHome,
  exitInteractive,
  launchBuiltAutohand,
  type MockNativeAssistantTurn,
  type MockNativeToolServer,
  type TuistoryTempState,
} from './helpers/autohandTuistory.js';

const sessions: Session[] = [];
const states: TuistoryTempState[] = [];
const servers: MockNativeToolServer[] = [];
const longLine = '// ' + 'lengthy configuration value '.repeat(8) + 'EXPANDED_PATCH_TAIL';
const patchCases: Array<{ format: string; patch: string; changes: boolean; inferPath?: boolean; fullScreen?: boolean; theme?: string }> = [
  { format: 'numbered', patch: '@@ -1 +1 @@\n-const oldValue = true;\n+const newValue = true;', changes: true },
  { format: 'full-screen light', patch: '@@ -1 +1,2 @@\n-const oldValue = true;\n+const newValue = true;\n+' + longLine, changes: true, fullScreen: true, theme: 'light' },
  { format: 'anchored', patch: '@@\n-const oldValue = true;\n+const newValue = true;', changes: true },
  { format: 'enveloped', patch: '*** Begin Patch\n*** Update File: patch-target.ts\n@@\n-const oldValue = true;\n+const newValue = true;\n*** End Patch', changes: true },
  { format: 'inferred-path envelope', patch: '*** Begin Patch\n*** Update File: patch-target.ts\n@@\n-const oldValue = true;\n+const newValue = true;\n*** End Patch', changes: true, inferPath: true },
  { format: 'invalid zero-hunk', patch: '*** Begin Patch\n*** Update File: patch-target.ts\n*** End Patch', changes: false },
];

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.close();
    await session.waitForExit();
  }
  for (const server of servers.splice(0)) {
    await server.close();
  }
  for (const state of states.splice(0)) {
    await state.cleanup();
  }
});

describe('apply_patch diff Tuistory', () => {
  it.each(patchCases)('reports the $format patch outcome and renders actual changes', async ({ patch, changes, inferPath, fullScreen = false, theme = 'aurora' }) => {
    const target = 'patch-target.ts';
    const completionMarker = 'PATCH_DIFF_RENDERED';
    const turns: MockNativeAssistantTurn[] = [];
    const server = await createMockAutohandAINativeSequenceServer(turns);
    servers.push(server);

    const state = await createTempAutohandHome({
      config: {
        provider: 'autohandai',
        autohandai: {
          plan: 'cloud',
          authMode: 'api-key',
          apiKey: 'tuistory-autohand-api-key',
          model: 'moa',
          baseUrl: server.baseUrl,
        },
        features: { codeMode: false, fullScreenMode: fullScreen, autohand_inference: true, automaticSpecialists: false },
        agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 },
        network: { maxRetries: 0, retryDelay: 0 },
        ui: {
          theme,
          promptSuggestions: false,
          showCompletionNotification: false,
          terminalBell: false,
        },
      },
    });
    states.push(state);
    const absoluteTarget = path.join(state.workspaceRoot, target);
    await fs.writeFile(absoluteTarget, 'const oldValue = true;\n');
    turns.push(
      {
        content: 'Reading the file before changing it.',
        toolCall: {
          id: 'call_read_patch_target',
          name: 'read_file',
          args: { path: absoluteTarget },
        },
      },
      {
        content: 'The read result confirms the first line uses oldValue, so I can safely apply the exact one-line replacement.',
        toolCall: {
          id: 'call_apply_patch_target',
          name: 'apply_patch',
          args: inferPath ? { patch } : { path: absoluteTarget, patch },
        },
      },
      { content: completionMarker },
    );

    const session = await launchBuiltAutohand([
      '--path', state.workspaceRoot,
      '--config', state.configPath,
      '--yes',
    ], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      env: {
        NO_COLOR: undefined,
        FORCE_COLOR: '3',
        COLORTERM: 'truecolor',
        TERM: 'xterm-256color',
      },
      waitForDataTimeout: 15_000,
    });
    sessions.push(session);

    const { output, rawOutput } = await runApplyPatchDiffScenario(session, {
      instruction: 'Change oldValue to newValue using apply_patch.',
      completionMarker,
    });

    expect(server.requests).toHaveLength(3);
    const expected = changes ? 'const newValue = true;\n' + (fullScreen ? longLine + '\n' : '') : 'const oldValue = true;\n';
    await expect(fs.readFile(absoluteTarget, 'utf8')).resolves.toBe(expected);
    if (changes) {
      expect(output).toContain(`Edited patch-target.ts (+${fullScreen ? 2 : 1} -1)`);
      expect(output).not.toContain('Added 1 line, removed 1 line');
      expect(output).not.toContain('"version":1');
      expect(output).toContain('1 -  const oldValue = true;');
      expect(output).toContain('1 +  const newValue = true;');
      const [removed, added] = theme === 'light' ? ['249;224;224', '220;239;226'] : ['64;35;45', '29;53;45'];
      for (const [rgb, content] of [[removed, 'oldValue'], [added, 'newValue']]) {
        const runs = rawOutput.split('\x1b[48;2;' + rgb + 'm').slice(1);
        expect(runs.some(run => run.split(/\x1b\[(?:49|0)m/u)[0]!.includes(content))).toBe(true);
      }
    } else {
      expect(output).toContain('no hunks found');
      expect(output).not.toContain('✔ apply_patch');
    }
    if (fullScreen) {
      expect(output).not.toContain('EXPANDED_PATCH_TAIL');
      await session.waitForText('Completed in');
      await session.press(['ctrl', 'o']);
      await session.waitForText('EXPANDED_PATCH_TAIL');
    }
    await exitInteractive(session);
    sessions.splice(sessions.indexOf(session), 1);
  }, 60_000);
});
