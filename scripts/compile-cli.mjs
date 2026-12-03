/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
// Compile from source so Desktop and standalone installations use the same runtime.
import { basename, dirname, join } from 'node:path';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const [requestedTarget, outfile, entrypoint = './src/index.ts'] = process.argv.slice(2);
const nativePlatform = process.platform === 'win32' ? 'windows' : process.platform;
const target = requestedTarget === 'native' ? `${nativePlatform}-${process.arch}` : requestedTarget;
if (!target || !outfile) throw new Error('Usage: bun scripts/compile-cli.mjs TARGET OUTFILE [ENTRYPOINT]');

const plugins = [];
if (target.startsWith('darwin-')) {
  const require = createRequire(import.meta.url);
  const addonDir = join(dirname(require.resolve(`@img/sharp-${target}/package`)), 'lib');
  const addons = readdirSync(addonDir).filter(name => name.endsWith('.node'));
  if (addons.length !== 1) throw new Error(`Expected one Sharp native addon in ${addonDir}`);
  const addon = join(addonDir, addons[0]);
  const vips = require.resolve(`@img/sharp-libvips-${target}/binary`);
  plugins.push({
    name: 'standalone-macos-sharp',
    setup(build) {
      build.onLoad({ filter: /[\\/]sharp[\\/]dist[\\/]sharp\.(mjs|cjs)$/ }, ({ path }) => ({
        loader: 'js',
        contents: `
          import addon from ${JSON.stringify(addon)} with { type: 'file' };
          import vips from ${JSON.stringify(vips)} with { type: 'file' };
          import { loadMacSharp } from ${JSON.stringify(require.resolve('./load-mac-sharp.cjs'))};
          ${path.endsWith('.mjs') ? 'export default' : 'module.exports ='} loadMacSharp(addon, vips, ${JSON.stringify(basename(vips))});
        `,
      }));
    },
  });
}

await Bun.build({
  entrypoints: [entrypoint],
  compile: { target: `bun-${target}`, outfile },
  external: ['node-llama-cpp'],
  env: 'AUTOHAND_BUILD_*',
  plugins,
});
