/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { resolveBackgroundUpdateNotice } from '../../startup/startupUpdate.js';
import { writeNotification } from './protocol.js';
import { RPC_NOTIFICATIONS } from './types.js';

export interface RpcUpdateAnnouncement {
  currentVersion: string;
  checkForUpdates?: boolean;
  offline?: boolean;
  /** True once the client has gone; nothing is written after that. */
  isClosed: () => boolean;
  write?: (method: string, params: Record<string, unknown>) => void;
  resolve?: typeof resolveBackgroundUpdateNotice;
}

/**
 * Tells a JSON-RPC client (and so the SDK) that a newer Autohand exists, as an
 * `autohand.updateAvailable` notification. It runs beside the session, never prompts
 * or installs, and never writes anything but the notification to stdout.
 */
export async function announceRpcUpdate(options: RpcUpdateAnnouncement): Promise<void> {
  const resolve = options.resolve ?? resolveBackgroundUpdateNotice;
  const notice = await resolve(options.currentVersion, {
    ...(options.checkForUpdates !== undefined ? { checkForUpdates: options.checkForUpdates } : {}),
    ...(options.offline !== undefined ? { offline: options.offline } : {}),
  }).catch(() => null);
  if (!notice || options.isClosed()) return;
  (options.write ?? writeNotification)(RPC_NOTIFICATIONS.UPDATE_AVAILABLE, { ...notice });
}
