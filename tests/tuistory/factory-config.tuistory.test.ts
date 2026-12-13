import { describe, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTempAutohandHome, launchBuiltAutohand } from './helpers/autohandTuistory.js';

describe('factory YAML startup', () => {
  it('hands the absolute manifest path to Assembly before interactive agent setup', async () => {
    const state = await createTempAutohandHome();
    const web = path.join(state.workspaceRoot, 'web');
    const scripts = path.join(web, 'scripts', 'factory');
    await mkdir(scripts, { recursive: true });
    await writeFile(path.join(scripts, 'launch.mjs'), "import { resolve } from 'node:path'; if (process.argv[2] === resolve('factory.yml')) console.log('Assembly received factory.yml');");
    const file = path.join(state.workspaceRoot, 'factory.yml');
    await writeFile(file, 'schemaVersion: assembly/v1\nname: test\n');
    const session = await launchBuiltAutohand(['--config', 'factory.yml'], {
      cwd: state.workspaceRoot, autohandHome: state.autohandHome, env: { ASSEMBLY_WEB_ROOT: web },
    });
    try {
      await session.waitForText('Assembly received factory.yml', { timeout: 10000 });
    } finally {
      session.close();
      await state.cleanup();
    }
  });
});
