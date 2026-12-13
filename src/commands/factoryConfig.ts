// Assembly owns factory validation and provisioning. Code only selects the launcher.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';

function factoryConfigVersion(source: string): string | undefined {
  const doc = parseDocument(source, { prettyErrors: false });
  const version = doc.get('schemaVersion');
  if (typeof version !== 'string' || !version.startsWith('assembly/')) return undefined;
  if (doc.errors.length) throw new Error('Invalid Assembly YAML: ' + doc.errors[0].message);
  return version;
}

export async function launchFactoryConfig(config: string, hasAgentArguments = false): Promise<boolean> {
  const manifest = resolve(config);
  if (!existsSync(manifest) || !factoryConfigVersion(readFileSync(manifest, 'utf8'))) return false;
  if (hasAgentArguments) throw new Error('Launch an Assembly factory with autohand --config <manifest.yml>. Agent options cannot be applied to a factory.');
  const web = process.env.ASSEMBLY_WEB_ROOT ||
    join(process.env.ASSEMBLY_INSTALL_DIR || join(homedir(), '.autohand', 'assembly'), 'apps', 'web');
  const launcher = resolve(web, 'scripts', 'factory', 'launch.mjs');
  if (!existsSync(launcher)) {
    throw new Error('Install an Assembly distribution with YAML factory support, or set ASSEMBLY_WEB_ROOT to its apps/web directory.');
  }
  const child = spawn('node', [launcher, manifest], { stdio: 'inherit' });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    await new Promise<void>((done, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        process.exitCode = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
        done();
      });
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
  return true;
}
