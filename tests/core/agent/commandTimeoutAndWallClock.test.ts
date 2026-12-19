/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOL_DEFINITIONS } from '../../../src/core/toolManager.js';
import { runCommand } from '../../../src/actions/command.js';
import { runCodeModeScript, type CodeModeToolHost } from '../../../src/core/agent/CodeModeRunner.js';

describe('Issue #804: command timeouts, process-group isolation, and script wall-clock deadline', () => {
  it('exposes timeout parameter on both run_command and shell schemas', () => {
    const runCmd = DEFAULT_TOOL_DEFINITIONS.find((t) => t.name === 'run_command');
    const shell = DEFAULT_TOOL_DEFINITIONS.find((t) => t.name === 'shell');
    expect(runCmd?.parameters?.properties?.timeout).toMatchObject({ type: 'number' });
    expect(shell?.parameters?.properties?.timeout).toMatchObject({ type: 'number' });
  });

  it('kills a hanging piped command and its process group when timeout fires', async () => {
    const started = Date.now();
    const result = await runCommand(
      'sleep 10 | cat',
      [],
      process.cwd(),
      { shell: true, timeout: 150 },
    );
    const elapsed = Date.now() - started;
    expect(result.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(3_000);
  });

  it('aborts a stalled nested tool call when run_tool_script exceeds its wall-clock deadline', async () => {
    let observedAbort = false;
    const toolHost: CodeModeToolHost = {
      listToolNames: () => ['run_command'],
      execute: async (_calls, _onProgress, context) => {
        await new Promise<void>((resolve) => {
          const signal = context?.signal;
          if (!signal || signal.aborted) {
            observedAbort = Boolean(signal?.aborted);
            resolve();
            return;
          }
          signal.addEventListener('abort', () => {
            observedAbort = true;
            resolve();
          }, { once: true });
        });
        return [{ tool: 'run_command', success: false, kind: 'aborted', error: 'aborted' }];
      },
    };

    const started = Date.now();
    const outcome = await runCodeModeScript(toolHost, {
      toolCallId: 'tc-804',
      script: 'return await tools.run_command({ command: "sleep 30" });',
      timeoutMs: 120,
    });
    const elapsed = Date.now() - started;

    expect(observedAbort).toBe(true);
    expect(outcome.success).toBe(false);
    expect(outcome.error).toContain('wall-clock timeout');
    expect(elapsed).toBeLessThan(3_000);
  });
});
