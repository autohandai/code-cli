/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTempAutohandHome, launchBuiltAutohand } from './helpers/autohandTuistory.js';
import { waitForExit } from '../../src/testing/drivers/tuistory-driver.js';

async function installLauncher(web: string, body: string): Promise<void> {
  const scripts = path.join(web, 'scripts', 'factory');
  await mkdir(scripts, { recursive: true });
  await writeFile(path.join(scripts, 'launch.mjs'), body);
}

describe('factory YAML startup', () => {
  it('hands the absolute manifest path to Assembly and exits with the launcher status', async () => {
    const state = await createTempAutohandHome();
    const web = path.join(state.workspaceRoot, 'web');
    await installLauncher(web, [
      "import { resolve } from 'node:path';",
      "if (process.argv[2] !== resolve('factory.yml')) process.exit(9);",
      "console.log('Assembly received factory.yml');",
      'process.exit(3);',
    ].join('\n'));
    const file = path.join(state.workspaceRoot, 'factory.yml');
    await writeFile(file, 'schemaVersion: assembly/v1\nname: test\n');
    const session = await launchBuiltAutohand(['--config', 'factory.yml'], {
      cwd: state.workspaceRoot, autohandHome: state.autohandHome, env: { ASSEMBLY_WEB_ROOT: web },
    });
    try {
      await session.waitForText('Assembly received factory.yml', { timeout: 10_000 });
      await waitForExit(session, 20_000);
      expect(session.exitInfo?.exitCode).toBe(3);
      const output = session.getRawOutput();
      // The interactive agent never starts: no welcome banner, no composer hint.
      // (The OSC window title is written at module load, before dispatch, so it
      // is not evidence either way.)
      expect(output).not.toContain('To get started, describe a task');
      expect(output).not.toContain('Describe a task, or use');
      expect(output).not.toMatch(/> Autohand v\d/u);
    } finally {
      session.close();
      await state.cleanup();
    }
  });

  it('rejects agent arguments instead of launching the factory', async () => {
    const state = await createTempAutohandHome();
    const web = path.join(state.workspaceRoot, 'web');
    await installLauncher(web, "console.log('LAUNCHER SHOULD NOT RUN');\n");
    const file = path.join(state.workspaceRoot, 'factory.yml');
    await writeFile(file, 'schemaVersion: assembly/v1\nname: test\n');
    const session = await launchBuiltAutohand(['--config', 'factory.yml', '--model', 'gpt-5'], {
      cwd: state.workspaceRoot, autohandHome: state.autohandHome, env: { ASSEMBLY_WEB_ROOT: web },
    });
    try {
      await session.waitForText('cannot be applied to a factory', { timeout: 10_000 });
      await waitForExit(session, 20_000);
      expect(session.exitInfo?.exitCode).toBe(1);
      expect(session.getRawOutput()).not.toContain('LAUNCHER SHOULD NOT RUN');
    } finally {
      session.close();
      await state.cleanup();
    }
  });

  it('keeps ordinary Code YAML on the Code config path', async () => {
    const state = await createTempAutohandHome();
    const web = path.join(state.workspaceRoot, 'web');
    await installLauncher(web, "console.log('LAUNCHER SHOULD NOT RUN');\n");
    const file = path.join(state.workspaceRoot, 'code.yaml');
    await writeFile(file, 'provider: ollama\n');
    const session = await launchBuiltAutohand(['--config', 'code.yaml', '--help'], {
      cwd: state.workspaceRoot, autohandHome: state.autohandHome, env: { ASSEMBLY_WEB_ROOT: web },
    });
    try {
      await waitForExit(session, 20_000);
      expect(session.exitInfo?.exitCode).toBe(0);
      expect(session.getRawOutput()).not.toContain('LAUNCHER SHOULD NOT RUN');
    } finally {
      session.close();
      await state.cleanup();
    }
  });
});
