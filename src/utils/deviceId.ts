/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';

export type DeviceIdFormat = 'anon' | 'uuid';

function generateDeviceId(format: DeviceIdFormat): string {
  if (format === 'anon') {
    return `anon_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  return crypto.randomUUID();
}

/**
 * Asynchronously read or create a persistent device ID at `filePath`.
 */
export async function getOrCreateDeviceId(
  filePath: string,
  format: DeviceIdFormat = 'anon',
): Promise<string> {
  try {
    if (await fs.pathExists(filePath)) {
      return (await fs.readFile(filePath, 'utf8')).trim();
    }
  } catch {
    // Generate new ID
  }

  const deviceId = generateDeviceId(format);

  try {
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, deviceId);
  } catch {
    // Non-critical, continue with in-memory ID
  }

  return deviceId;
}

/**
 * Synchronously read or create a persistent device ID at `filePath`.
 */
export function getOrCreateDeviceIdSync(
  filePath: string,
  format: DeviceIdFormat = 'uuid',
): string {
  try {
    fs.ensureDirSync(path.dirname(filePath));
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8').trim();
    }
    const deviceId = generateDeviceId(format);
    fs.writeFileSync(filePath, deviceId);
    return deviceId;
  } catch {
    return generateDeviceId(format);
  }
}
