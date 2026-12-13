import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

it('advertises canonical built-ins while preserving user-defined filenames', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'autohand-agent-catalog-'));
  vi.stubEnv('AUTOHAND_HOME', home);
  vi.resetModules();
  try {
    const { AgentRegistry } = await import('../../../src/core/agents/AgentRegistry.js');
    const registry = AgentRegistry.getInstance();
    const builtins = path.join(home, 'bundled');
    const user = registry.getAgentsDirectory();
    await Promise.all([mkdir(builtins), mkdir(user, { recursive: true })]);
    await Promise.all([
      writeFile(path.join(builtins, 'debugger.md'), '# Debugger'),
      writeFile(path.join(builtins, 'debugger 2.md'), '# Debugger'),
      writeFile(path.join(user, 'my assistant 2.md'), '# Personal assistant'),
    ]);
    registry.setBuiltinAgentDirectories([builtins]);
    await registry.loadAgents();
    expect(registry.getAgentsBySource('builtin').map(agent => agent.name)).toEqual(['debugger']);
    expect(registry.getAgent('my assistant 2')?.source).toBe('user');
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  }
});
