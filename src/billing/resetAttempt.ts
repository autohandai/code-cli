/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ResetReceipt } from '../auth/AuthClient.js';
import { resolveAutohandHome } from '../constants.js';
import { atomicRemoveFile, atomicWriteJson, withFileLock } from '../utils/atomicFile.js';
import { getErrorCode } from '../utils/errors.js';

// A lost reply can leave the server showing an already-applied reset. Keep the
// original key across restarts until this device receives a definitive result.
export function resetAttempt(token: string, accountId: string) {
  const scope = createHash('sha256').update(token).update('\0').update(accountId).digest('hex');
  const file = path.join(resolveAutohandHome(), 'reset-attempts', scope + '.json');

  async function read(): Promise<string | null> {
    try {
      const key: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (typeof key === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(key)) return key;
      throw new Error('Invalid reset attempt');
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') return null;
      throw error;
    }
  }

  async function submit(previous: string | null, retryKey: string | null, send: (key: string) => Promise<ResetReceipt>) {
    try {
      return await withFileLock(file + '.lock', async () => {
        if (await read() !== previous) return null;
        const key = retryKey ?? randomUUID();
        await atomicWriteJson(file, key);
        const result = await send(key);
        if (result.status !== 'unknown') await atomicRemoveFile(file).catch(() => {});
        return result;
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      return null;
    }
  }

  return { read, submit };
}
