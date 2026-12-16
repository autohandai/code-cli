import { constants, realpathSync } from 'node:fs';
import { access, chmod, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveNodePtyRoot(packageRoot) {
  try {
    const require = createRequire(
      packageRoot ? join(packageRoot, 'package.json') : import.meta.url,
    );
    return dirname(require.resolve('node-pty/package.json'));
  } catch {
    return null;
  }
}

export async function ensureNodePtyHelperPermissions(options = {}) {
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  if (platform === 'win32') {
    return { status: 'skipped-windows', repairedPaths: [] };
  }

  const nodePtyRoot = options.nodePtyRoot !== undefined
    ? options.nodePtyRoot
    : resolveNodePtyRoot(options.packageRoot);
  if (nodePtyRoot === null) {
    return { status: 'skipped-missing', repairedPaths: [] };
  }

  const nativeDirectories = [
    join('build', 'Release'),
    join('build', 'Debug'),
    join('prebuilds', `${platform}-${architecture}`),
  ];
  const repairedPaths = [];

  for (const nativeDirectory of nativeDirectories) {
    const directory = join(nodePtyRoot, nativeDirectory);
    const nativeModulePath = join(directory, 'pty.node');
    const helperPath = join(directory, 'spawn-helper');

    try {
      const [nativeModule, helper] = await Promise.all([
        stat(nativeModulePath),
        stat(helperPath),
      ]);

      if (!nativeModule.isFile() || !helper.isFile()) {
        continue;
      }

      try {
        await access(helperPath, constants.X_OK);
      } catch {
        await chmod(helperPath, (helper.mode & 0o7777) | 0o111);
        await access(helperPath, constants.X_OK);
        repairedPaths.push(helperPath);
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue;
      }

      break;
    }
  }

  return {
    status: repairedPaths.length > 0 ? 'repaired' : 'unchanged',
    repairedPaths,
  };
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const candidates = [resolve(entry)];
  try {
    candidates.push(realpathSync(entry));
  } catch {
    // Ignore if entry cannot be realpath-resolved.
  }
  return candidates.some((candidate) => import.meta.url === pathToFileURL(candidate).href);
}

if (isMainModule()) {
  await ensureNodePtyHelperPermissions({
    nodePtyRoot: process.argv[2],
    platform: process.argv[3],
    architecture: process.argv[4],
  });
}
