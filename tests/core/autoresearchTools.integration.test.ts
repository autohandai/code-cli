import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileActionManager } from '../../src/actions/filesystem.js';
import { ActionExecutor } from '../../src/core/actionExecutor.js';
import type { AgentRuntime } from '../../src/types.js';

describe('auto-research tool dispatch', () => {
  it('replays a baseline and reverts and logs a non-improving candidate with ordered hooks', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'autohand-experiment-tools-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd });
      const candidate = path.join(cwd, 'candidate.txt');
      await writeFile(candidate, 'original');
      execFileSync('git', ['add', 'candidate.txt'], { cwd });
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'baseline'], { cwd });
      const events: string[] = [];
      let decidedAttempt: string | undefined;
      const executor = new ActionExecutor({
        runtime: { workspaceRoot: cwd, config: {}, options: {} } as AgentRuntime,
        files: new FileActionManager(cwd),
        resolveWorkspacePath: relative => path.resolve(cwd, relative),
        confirmDangerousAction: async () => true,
        onAutoresearchHook: async (event, details) => {
          events.push(event);
          if (event === 'autoresearch:decision') decidedAttempt = details.attemptId;
        },
      });
      const context = { approvalHandled: true };
      const init = await executor.executeForTool({
        type: 'init_experiment', name: 'throughput', metricName: 'elapsed', metricUnit: 'ms',
        direction: 'lower', measureScript: '#!/bin/sh\necho METRIC elapsed=42\n',
      }, context);
      expect(init).toMatchObject({ success: true });
      const history = await executor.executeForTool({ type: 'analyze_experiments', operation: 'history' }, context);
      const { attempts } = JSON.parse(history.output ?? '');
      expect(attempts).toEqual([expect.objectContaining({
        materialization: 'baseline',
        latestEvaluation: expect.objectContaining({ aggregates: { elapsed: expect.objectContaining({ median: 42 }) } }),
      })]);
      const replay = await executor.executeForTool({ type: 'replay_experiment', attemptId: attempts[0].attemptId }, context);
      expect(replay).toMatchObject({ success: true });
      expect(JSON.parse(replay.output ?? '')).toMatchObject({ success: true });
      await writeFile(candidate, 'changed');
      const run = await executor.executeForTool({ type: 'run_experiment', description: 'same benchmark result' }, context);
      expect(run).toMatchObject({ success: true });
      expect(await readFile(candidate, 'utf8')).toBe('original');
      expect(decidedAttempt).toBeTruthy();
      const log = await executor.executeForTool({ type: 'log_experiment', attemptId: decidedAttempt, description: 'no gain' }, context);
      expect(log).toMatchObject({ success: true });
      expect(events).toEqual([
        'autoresearch:init', 'autoresearch:before', 'autoresearch:replay', 'autoresearch:after',
        'autoresearch:before', 'autoresearch:run', 'autoresearch:after', 'autoresearch:decision', 'autoresearch:log',
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
