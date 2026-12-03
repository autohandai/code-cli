/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
// dyld resolves Sharp's libvips relative to the addon on the real filesystem.
// Materialize the two embedded files together for dlopen, then unlink them.
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createRequire } = require('node:module');

exports.loadMacSharp = function loadMacSharp(addon, vips, libraryName) {
  const root = mkdtempSync(join(tmpdir(), 'autohand-sharp-'));
  try {
    const addonDir = join(root, 'sharp', 'lib');
    const libDir = join(root, `sharp-libvips-darwin-${process.arch}`, 'lib');
    mkdirSync(addonDir, { recursive: true });
    mkdirSync(libDir, { recursive: true });
    const addonPath = join(addonDir, 'sharp.node');
    writeFileSync(join(libDir, libraryName), readFileSync(vips));
    writeFileSync(addonPath, readFileSync(addon));
    return createRequire(addonPath)(addonPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
