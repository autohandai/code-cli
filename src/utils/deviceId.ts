/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { getErrorCode } from './errors.js';

export type DeviceIdFormat = 'anon' | 'uuid';

function generateDeviceId(format: DeviceIdFormat): string {
  if (format === 'anon') {
    return `anon_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  return crypto.randomUUID();
}

export async function getOrCreateDeviceId(filePath: string, format: DeviceIdFormat = 'anon'): Promise<string> {
  try {
    return (await fs.promises.readFile(filePath, 'utf8')).trim();
  } catch {
    return getOrCreateDeviceIdSync(filePath, format);
  }
}

export function getOrCreateDeviceIdSync(filePath: string, format: DeviceIdFormat = 'uuid'): string {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') return generateDeviceId(format);
  }
  const id = generateDeviceId(format);
  const candidate = filePath + '.' + crypto.randomUUID();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
      fs.writeFileSync(candidate, id, { flag: 'wx', mode: 0o600 });
      // Publish complete contents only if no other process already won.
      fs.linkSync(candidate, filePath);
    } catch (error) {
      if (getErrorCode(error) !== 'EEXIST') throw error;
      return fs.readFileSync(filePath, 'utf8').trim();
    } finally {
      try { fs.unlinkSync(candidate); } catch { /* Best effort on a read-only or disappearing volume. */ }
    }
  } catch {
    // Telemetry and feedback can still operate with a process-local identity.
  }
  return id;
}
