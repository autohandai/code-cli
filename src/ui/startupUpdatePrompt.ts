/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { t } from '../i18n/index.js';
import type { StartupUpdateChoice, UpdateNotice } from '../startup/startupUpdate.js';
import { showModal } from './ink/components/Modal.js';

const CHOICES: readonly StartupUpdateChoice[] = ['update', 'skip', 'skip-version'];

/** Asks whether to update before the session loads. Null means the person left without choosing. */
export async function promptForStartupUpdate(notice: UpdateNotice): Promise<StartupUpdateChoice | null> {
  try {
    const selected = await showModal({
      title: t('startup.update.title', { latest: notice.latestVersion, current: notice.currentVersion }),
      options: [
        { label: t('startup.update.now'), value: 'update', description: t('startup.update.nowDescription', { command: notice.updateCommand }) },
        { label: t('startup.update.skip'), value: 'skip', description: t('startup.update.skipDescription') },
        { label: t('startup.update.skipVersion'), value: 'skip-version', description: t('startup.update.skipVersionDescription', { version: notice.latestVersion }) },
      ],
    });
    const value = selected?.value;
    return CHOICES.find(choice => choice === value) ?? null;
  } catch {
    return null;
  }
}
