/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Session } from 'tuistory';
import { runSlashCommand } from '../drivers/tuistory-driver.js';

export async function runSessionBranchingScenario(session: Session): Promise<string> {
  await runSlashCommand(session, '/fork', 'Forked session', { waitForEcho: true });
  await runSlashCommand(session, '/clone', 'Cloned session', { waitForEcho: true });
  await runSlashCommand(session, '/tree', 'Session tree:', { waitForEcho: true });
  return session.readAll();
}
