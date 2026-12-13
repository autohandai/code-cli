/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Session } from 'tuistory';
import { waitForTerminalScreen } from '../drivers/tuistory-driver.js';

export async function browseSlashOptions(session: Session, query: string, count: number): Promise<string[]> {
  const selected = (screen: string) => /▸ (\/.*?)(?: {2,}|$)/mu.exec(screen)?.[1];
  const options: string[] = [];
  await session.type(query);
  for (let index = 0; index < count; index++) {
    if (index) await session.press('down');
    const screen = await waitForTerminalScreen(session, {
      timeout: 5000,
      waitFor: text => text.includes('Tab to accept') && !!selected(text) && selected(text) !== options.at(-1),
    });
    options.push(selected(screen)!);
  }
  await session.press('escape');
  await session.press(['ctrl', 'c']);
  await session.waitForText('Plan, search, build anything');
  return options;
}

export async function acceptSlashOption(session: Session, query: string): Promise<string> {
  await session.type(query);
  await session.waitForText('Tab to accept');
  await session.press('tab');
  const screen = await waitForTerminalScreen(session, {
    timeout: 5000,
    waitFor: text => !text.includes('Tab to accept') && text.includes('❯ /'),
  });
  await session.press(['ctrl', 'c']);
  await session.waitForText('Plan, search, build anything');
  return screen.split('\n').find(line => line.startsWith('❯ '))?.slice(2).trim() ?? '';
}

export async function submitLifecycleCommand(session: Session, command: string, expected: string): Promise<void> {
  await session.text({ timeout: 20_000, waitFor: text => text.includes('❯') });
  await session.type(command);
  await session.text({ timeout: 10_000, waitFor: text => text.includes(command) });
  await session.press('enter');
  await session.waitForText(expected, { timeout: 20_000 });
}

export async function inspectLifecycleHelp(session: Session): Promise<string> {
  await submitLifecycleCommand(session, '/pr-review help', 'Review is read-only');
  await submitLifecycleCommand(session, '/deslop help', 'Preserves behavior and unrelated work');
  await submitLifecycleCommand(session, '/tester help', 'Capture is not visual inspection');
  return session.readAll();
}
