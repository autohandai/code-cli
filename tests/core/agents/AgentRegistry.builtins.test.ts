/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentRegistry } from '../../../src/core/agents/AgentRegistry.js';

describe('AgentRegistry built-in agents', () => {
  const tempRoots: string[] = [];

  beforeEach(() => {
    // Reset singleton for clean test state
    (AgentRegistry as any).instance = undefined;
  });

  afterEach(async () => {
    await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  async function createTempAgentDirs(): Promise<{ root: string; userDir: string; externalDir: string }> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-agent-registry-'));
    tempRoots.push(root);
    const userDir = path.join(root, 'user-agents');
    const externalDir = path.join(root, 'external-agents');
    await fs.mkdir(userDir, { recursive: true });
    await fs.mkdir(externalDir, { recursive: true });
    return { root, userDir, externalDir };
  }

  it('ignores only byte-identical numbered copies in the packaged agent directory', async () => {
    const { root, userDir, externalDir } = await createTempAgentDirs();
    const builtin = path.join(root, 'builtin');
    await fs.mkdir(builtin);
    const agent = '---\ndescription: Reviews code\n---\nInspect the supplied files.';
    const json = JSON.stringify({ description: 'Run tests', systemPrompt: 'Verify changes.', tools: ['read_file'] });
    await Promise.all([
      fs.writeFile(path.join(builtin, 'reviewer.md'), agent),
      fs.writeFile(path.join(builtin, 'reviewer 2.md'), agent),
      fs.writeFile(path.join(builtin, 'reviewer 3.md'), agent + ' Include tests.'),
      fs.writeFile(path.join(builtin, 'inspector 2.md'), agent),
      fs.writeFile(path.join(builtin, 'tester.json'), json),
      fs.writeFile(path.join(builtin, 'tester 12.json'), json),
      fs.writeFile(path.join(userDir, 'local.md'), agent),
      fs.writeFile(path.join(userDir, 'local 2.md'), agent),
      fs.writeFile(path.join(externalDir, 'custom.md'), agent),
      fs.writeFile(path.join(externalDir, 'custom 2.md'), agent),
    ]);
    const registry = AgentRegistry.getInstance();
    Object.assign(registry, { agentsDir: userDir });
    registry.setBuiltinAgentDirectories([builtin]);
    registry.configureExternalAgents({ enabled: true, paths: [externalDir] });
    await registry.loadAgents();
    expect(registry.getAgentsBySource('builtin').map(agent => agent.name).sort()).toEqual([
      'inspector 2', 'reviewer', 'reviewer 3', 'tester',
    ]);
    expect(registry.getAgent('local 2')?.source).toBe('user');
    expect(registry.getAgent('custom 2')?.source).toBe('external');
    expect(await fs.readFile(path.join(builtin, 'reviewer 2.md'), 'utf8')).toBe(agent);
  });
});
