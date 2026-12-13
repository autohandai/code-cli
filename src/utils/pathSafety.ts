/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import os from 'node:os';
import path from 'node:path';

export const WINDOWS_RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)(?:\..*)?$/i;

export interface ContainedPathOptions {
  /** Whether `candidatePath === parentPath` is considered contained. Defaults to `true`. */
  allowEqual?: boolean;
}

/**
 * Return true when `candidatePath` is equal to or nested inside `parentPath`.
 * Rejects `..` traversal, sibling prefix collisions (e.g. `..foo`), and cross-root paths.
 */
export function isContainedPath(
  parentPath: string,
  candidatePath: string,
  options: ContainedPathOptions = {},
): boolean {
  const relative = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  if (relative === '') {
    return options.allowEqual !== false;
  }
  return relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

/**
 * Expand a leading `~`, `~/`, or `~\` segment to the user's home directory.
 */
export function expandHomePath(target: string, homeDir: string = os.homedir()): string {
  if (target === '~') {
    return homeDir;
  }
  if (target.startsWith('~/') || target.startsWith('~\\')) {
    return path.join(homeDir, target.slice(2));
  }
  return target;
}
