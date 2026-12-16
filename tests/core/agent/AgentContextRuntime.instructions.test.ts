/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadAgentInstructionFiles,
  type AgentContextRuntimeHost,
} from '../../../src/core/agent/AgentContextRuntime.js';
import type { ProviderName } from '../../../src/types.js';

function createInstructionHost(overrides: {
  workspaceRoot: string;
  activeProvider?: ProviderName;
  bare?: boolean;
  parallelism?: number;
}): AgentContextRuntimeHost {
  return {
    activeProvider: overrides.activeProvider ?? 'openai',
    contextPercentLeft: 100,
    contextWindow: 128_000,
    conversation: {
      addSystemNote: vi.fn(),
      history: () => [],
      reset: vi.fn(),
    },
    ignoreFilter: { isIgnored: () => false },
    inkRenderer: null,
    memoryManager: {
      getContextMemories: vi.fn(async () => ''),
    },
    mentionResolver: {
      clear: vi.fn(),
      flush: () => null,
    },
    persistentInput: { getQueueLength: () => 0 },
    projectManager: {
      getKnowledge: vi.fn(async () => null),
    },
    runtime: {
      config: { configPath: path.join(overrides.workspaceRoot, 'config.json') },
      workspaceRoot: overrides.workspaceRoot,
      options: {
        bare: overrides.bare,
      },
    },
    skillsRegistry: {
      getActiveSkills: () => [],
    },
    buildSystemPrompt: vi.fn(async () => ''),
    emitStatus: vi.fn(),
    generateSessionBootstrap: vi.fn(async () => ''),
    getParallelismLimit: () => overrides.parallelism ?? 4,
    recordExploration: vi.fn(),
    updateContextUsage: vi.fn(),
  };
}

describe('loadAgentInstructionFiles', () => {
  let tempRoot: string;
  let workspaceRoot: string;
  let profileRoot: string;
  let originalAutohandHome: string | undefined;

  beforeEach(async () => {
    originalAutohandHome = process.env.AUTOHAND_HOME;
    delete process.env.AUTOHAND_HOME;

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autohand-instructions-test-'));
    workspaceRoot = path.join(tempRoot, 'workspace');
    profileRoot = path.join(tempRoot, 'profile');
    await fs.ensureDir(workspaceRoot);
    await fs.ensureDir(profileRoot);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalAutohandHome === undefined) {
      delete process.env.AUTOHAND_HOME;
    } else {
      process.env.AUTOHAND_HOME = originalAutohandHome;
    }
    await fs.remove(tempRoot);
  });

  it('reads each candidate instruction file once without a separate existence check', async () => {
    process.env.AUTOHAND_HOME = profileRoot;
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Project rules', 'utf-8');
    await fs.writeFile(path.join(profileRoot, 'AGENTS.md'), 'Profile rules', 'utf-8');
    await fs.writeFile(path.join(workspaceRoot, 'CLAUDE.md'), 'Claude rules', 'utf-8');

    const pathExistsSpy = vi.spyOn(fs, 'pathExists');
    const existsSyncSpy = vi.spyOn(fs, 'existsSync');
    const accessSpy = vi.spyOn(fs, 'access');
    const readFileSpy = vi.spyOn(fs, 'readFile');

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'anthropic' });
    const result = await loadAgentInstructionFiles(host);

    expect(pathExistsSpy).not.toHaveBeenCalled();
    expect(existsSyncSpy).not.toHaveBeenCalled();
    expect(accessSpy).not.toHaveBeenCalled();
    expect(readFileSpy).toHaveBeenCalledTimes(3);
    expect(result).toEqual([
      '## Project Instructions (AGENTS.md)\nProject rules',
      '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile rules',
      '## Provider Instructions (CLAUDE.md)\nClaude rules',
    ]);
  });

  it('returns an empty list when instruction files are missing (ENOENT) without existence checks', async () => {
    process.env.AUTOHAND_HOME = profileRoot;

    const pathExistsSpy = vi.spyOn(fs, 'pathExists');
    const readFileSpy = vi.spyOn(fs, 'readFile');

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'openrouter' });
    const result = await loadAgentInstructionFiles(host);

    expect(pathExistsSpy).not.toHaveBeenCalled();
    expect(readFileSpy).toHaveBeenCalledTimes(3);
    expect(result).toEqual([]);
  });

  it('ignores ENOTDIR when AUTOHAND_HOME points to a regular file instead of a directory', async () => {
    const regularFile = path.join(tempRoot, 'not-a-dir');
    await fs.writeFile(regularFile, 'plain file', 'utf-8');
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Project rules', 'utf-8');
    process.env.AUTOHAND_HOME = regularFile;

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'openai' });
    const result = await loadAgentInstructionFiles(host);

    expect(result).toEqual([
      '## Project Instructions (AGENTS.md)\nProject rules',
    ]);
  });

  it('preserves EISDIR errors when an instruction path is a directory', async () => {
    await fs.ensureDir(path.join(workspaceRoot, 'AGENTS.md'));

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'openai' });

    await expect(loadAgentInstructionFiles(host)).rejects.toMatchObject({
      code: 'EISDIR',
    });
  });

  it('preserves EACCES permission errors on unreadable instruction files', async () => {
    const agentsPath = path.join(workspaceRoot, 'AGENTS.md');
    await fs.writeFile(agentsPath, 'Secret project rules', 'utf-8');

    const permissionError = Object.assign(new Error(`EACCES: permission denied, open '${agentsPath}'`), {
      code: 'EACCES',
    });
    const originalReadFile = fs.readFile.bind(fs);
    vi.spyOn(fs, 'readFile').mockImplementation(((filePath: Parameters<typeof fs.readFile>[0], options?: unknown) => {
      if (String(filePath) === agentsPath) {
        return Promise.reject(permissionError);
      }
      return originalReadFile(filePath, options as BufferEncoding);
    }) as typeof fs.readFile);

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'openai' });

    await expect(loadAgentInstructionFiles(host)).rejects.toMatchObject({
      code: 'EACCES',
    });
  });

  it('preserves real filesystem EACCES errors on unreadable files when non-root', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return;
    }

    const agentsPath = path.join(workspaceRoot, 'AGENTS.md');
    await fs.writeFile(agentsPath, 'Unreadable rules', 'utf-8');
    await fs.chmod(agentsPath, 0o000);

    try {
      const host = createInstructionHost({ workspaceRoot, activeProvider: 'openai' });
      await expect(loadAgentInstructionFiles(host)).rejects.toMatchObject({
        code: 'EACCES',
      });
    } finally {
      await fs.chmod(agentsPath, 0o600);
    }
  });

  it('preserves EPERM errors on provider instruction files', async () => {
    const claudePath = path.join(workspaceRoot, 'CLAUDE.md');
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Project rules', 'utf-8');

    const permError = Object.assign(new Error(`EPERM: operation not permitted, open '${claudePath}'`), {
      code: 'EPERM',
    });
    const originalReadFile = fs.readFile.bind(fs);
    vi.spyOn(fs, 'readFile').mockImplementation(((filePath: Parameters<typeof fs.readFile>[0], options?: unknown) => {
      if (String(filePath) === claudePath) {
        return Promise.reject(permError);
      }
      return originalReadFile(filePath, options as BufferEncoding);
    }) as typeof fs.readFile);

    const host = createInstructionHost({ workspaceRoot, activeProvider: 'anthropic' });

    await expect(loadAgentInstructionFiles(host)).rejects.toMatchObject({
      code: 'EPERM',
    });
  });

  it('deduplicates profile instructions when AUTOHAND_HOME matches workspaceRoot', async () => {
    process.env.AUTOHAND_HOME = workspaceRoot;
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Shared rules', 'utf-8');

    const readFileSpy = vi.spyOn(fs, 'readFile');
    const host = createInstructionHost({ workspaceRoot, activeProvider: 'openai' });
    const result = await loadAgentInstructionFiles(host);

    expect(readFileSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      '## Project Instructions (AGENTS.md)\nShared rules',
    ]);
  });

  it('loads project before profile and provider instructions across anthropic, openrouter, google, and other providers', async () => {
    process.env.AUTOHAND_HOME = profileRoot;
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Project', 'utf-8');
    await fs.writeFile(path.join(profileRoot, 'AGENTS.md'), 'Profile', 'utf-8');
    await fs.writeFile(path.join(workspaceRoot, 'CLAUDE.md'), 'Claude', 'utf-8');
    await fs.writeFile(path.join(workspaceRoot, 'GEMINI.md'), 'Gemini', 'utf-8');

    const openrouterResult = await loadAgentInstructionFiles(
      createInstructionHost({ workspaceRoot, activeProvider: 'openrouter' }),
    );
    expect(openrouterResult).toEqual([
      '## Project Instructions (AGENTS.md)\nProject',
      '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile',
      '## Provider Instructions (CLAUDE.md)\nClaude',
    ]);

    const googleResult = await loadAgentInstructionFiles(
      createInstructionHost({ workspaceRoot, activeProvider: 'custom:google' }),
    );
    expect(googleResult).toEqual([
      '## Project Instructions (AGENTS.md)\nProject',
      '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile',
      '## Provider Instructions (GEMINI.md)\nGemini',
    ]);

    const openaiResult = await loadAgentInstructionFiles(
      createInstructionHost({ workspaceRoot, activeProvider: 'openai' }),
    );
    expect(openaiResult).toEqual([
      '## Project Instructions (AGENTS.md)\nProject',
      '## Agent Profile Instructions ($AUTOHAND_HOME/AGENTS.md)\nProfile',
    ]);
  });

  it('returns an empty list and skips all reads in bare mode', async () => {
    process.env.AUTOHAND_HOME = profileRoot;
    await fs.writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Project', 'utf-8');
    await fs.writeFile(path.join(profileRoot, 'AGENTS.md'), 'Profile', 'utf-8');
    await fs.writeFile(path.join(workspaceRoot, 'CLAUDE.md'), 'Claude', 'utf-8');

    const readFileSpy = vi.spyOn(fs, 'readFile');
    const pathExistsSpy = vi.spyOn(fs, 'pathExists');

    const host = createInstructionHost({
      workspaceRoot,
      activeProvider: 'anthropic',
      bare: true,
    });
    const result = await loadAgentInstructionFiles(host);

    expect(result).toEqual([]);
    expect(readFileSpy).not.toHaveBeenCalled();
    expect(pathExistsSpy).not.toHaveBeenCalled();
  });
});
