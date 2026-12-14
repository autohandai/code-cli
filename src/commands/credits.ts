/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { getAuthClient, selectedAccountId } from '../auth/index.js';
import type { ResetCreditInfo } from '../auth/AuthClient.js';
import { CONSOLE_ORIGIN } from '../billing/planSummary.js';
import type { SlashCommandContext } from '../core/slashCommandTypes.js';
import { t } from '../i18n/index.js';
import { createCommandTheme } from './commandTheme.js';

export const metadata = {
  command: '/credits',
  description: 'Show your reset credit balance',
  implemented: true,
};

export const aliasMetadata = {
  command: '/resets',
  description: 'Show resets remaining on your Autohand account',
  implemented: true,
};

function billingUrl(accountId?: string): string {
  const url = new URL('/billing', CONSOLE_ORIGIN);
  if (accountId) url.searchParams.set('account', accountId);
  return url.toString();
}

function formatBalance(info: ResetCreditInfo): string {
  const theme = createCommandTheme();
  const lines = [theme.heading(t('commands.credits.title')) + ' · ' + info.accountName];
  if (info.scope === 'disabled') {
    return [...lines, t('commands.credits.disabled')].join('\n');
  }
  if (info.scope === 'account') {
    lines.push(t('commands.credits.balance') + '  ' + theme.bold(String(info.balance)));
  }
  lines.push(
    t('commands.credits.remaining') + '  ' + theme.bold(String(info.resetsRemaining)),
    theme.muted(t('commands.credits.cost', { cost: info.creditsPerReset })),
    info.eligible ? t('commands.credits.limits') : theme.warning(t('commands.credits.ineligible')),
  );
  if (info.scope === 'account') lines.push(theme.link(billingUrl(info.accountId)));
  return lines.join('\n');
}

type CreditsContext = Pick<SlashCommandContext, 'config' | 'runCancellableOperation' | 'commandSignal'>;

export async function credits(ctx: CreditsContext, args: string[] = []): Promise<string | null> {
  if (args.length) return t('commands.credits.usage');
  const cloud = ctx.config?.autohandai;
  const token = ctx.config?.auth?.token?.trim()
    || (cloud?.authMode === 'account' ? cloud.accountToken?.trim() : undefined);
  if (!token) return t('commands.credits.signIn');
  const accountId = selectedAccountId(ctx.config);
  const load = async (signal?: AbortSignal) => {
    const result = await getAuthClient().fetchResetCredits(token, accountId, signal);
    if (signal?.aborted) return null;
    if (result === 'signed-out') return t('commands.credits.signIn');
    if (!result) return t('commands.credits.unavailable') + '\n' + billingUrl(accountId);
    return formatBalance(result);
  };
  try {
    return await (ctx.runCancellableOperation ? ctx.runCancellableOperation(load) : load(ctx.commandSignal));
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return null;
    throw error;
  }
}
