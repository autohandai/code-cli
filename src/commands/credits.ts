/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { getAuthClient, selectedAccountId } from '../auth/index.js';
import type { ResetCreditInfo, ResetReceipt } from '../auth/AuthClient.js';
import { resetAttempt } from '../billing/resetAttempt.js';
import type { ShowModalOptions } from '../ui/ink/components/Modal.js';
import { CONSOLE_ORIGIN } from '../billing/planSummary.js';
import type { SlashCommandContext } from '../core/slashCommandTypes.js';
import { getIntlLocale, t } from '../i18n/index.js';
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
  url.searchParams.set('billingTab', 'credits');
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
    t('commands.credits.permanent'),
    ...formatWindows(info),
    info.eligible ? t('commands.credits.limits') : theme.warning(t('commands.credits.ineligible')),
  );
  if (info.scope === 'account') lines.push(theme.link(billingUrl(info.accountId)));
  return lines.join('\n');
}

type CreditsContext = Pick<SlashCommandContext,
  'config' | 'runCancellableOperation' | 'commandSignal' | 'isNonInteractive' | 'onBeforeModal' | 'onAfterModal'>;

type ActiveCredits = Exclude<ResetCreditInfo, { scope: 'disabled' }>;

function formatWindows(info: ActiveCredits): string[] {
  const times = info.windowResets;
  if (!times) return [t('commands.credits.unavailableTimes')];
  const local = new Intl.DateTimeFormat(getIntlLocale(), {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const format = (value: string | null) => value ? local.format(new Date(value)) : t('commands.credits.unscheduled');
  return [
    t('commands.credits.fiveHour') + '  ' + format(times.window5h),
    t('commands.credits.daily') + '  ' + format(times.window24h),
    t('commands.credits.weekly') + '  ' + format(times.week),
  ];
}

export function resetConfirmation(info: ActiveCredits, retry: boolean): ShowModalOptions {
  return {
    title: t(retry ? 'commands.credits.retryTitle' : 'commands.credits.spend', {
      cost: info.creditsPerReset, account: info.accountName,
    }),
    initialIndex: 0,
    options: [
      { label: t('confirmation.cancel'), value: 'cancel' },
      { label: t('commands.credits.confirm'), value: 'apply', description: t('commands.credits.limits') },
    ],
  };
}

async function confirmReset(ctx: CreditsContext, info: ActiveCredits, retry: boolean): Promise<boolean> {
  await ctx.onBeforeModal?.();
  try {
    const { showModal } = await import('../ui/ink/components/Modal.js');
    return (await showModal(resetConfirmation(info, retry)))?.value === 'apply';
  } finally {
    await ctx.onAfterModal?.();
  }
}

function run<T>(ctx: CreditsContext, operation: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  return ctx.runCancellableOperation ? ctx.runCancellableOperation(operation) : operation(ctx.commandSignal);
}

function receiptMessage(receipt: ResetReceipt): string {
  switch (receipt.status) {
    case 'applied':
      return t('commands.credits.applied') + '\n' + t('commands.credits.remaining') + '  ' + receipt.resetsRemaining;
    case 'signed-out': return t('commands.credits.signIn');
    case 'rejected': return t('commands.credits.rejected');
    case 'denied': return t('commands.credits.denied');
    case 'unknown': return t('commands.credits.unknown');
  }
}

export async function credits(ctx: CreditsContext, args: string[] = []): Promise<string | null> {
  const apply = args.length === 1 && args[0] === 'apply';
  if (args.length && !apply) return t('commands.credits.usage');
  if (apply && ctx.isNonInteractive) return t('commands.credits.interactive');
  const cloud = ctx.config?.autohandai;
  const token = ctx.config?.auth?.token?.trim()
    || (cloud?.authMode === 'account' ? cloud.accountToken?.trim() : undefined);
  if (!token) return t('commands.credits.signIn');
  const accountId = selectedAccountId(ctx.config);
  const client = getAuthClient();
  try {
    const info = await run(ctx, signal => client.fetchResetCredits(token, accountId, signal, true));
    if (ctx.commandSignal?.aborted) return null;
    if (info === 'signed-out') return t('commands.credits.signIn');
    if (!info) return t('commands.credits.unavailable') + '\n' + billingUrl(accountId);
    if (info.scope === 'disabled' || !info.eligible) return formatBalance(info);
    if (info.pendingKey === undefined) {
      return formatBalance(info) + (apply ? '\n' + t('commands.credits.denied') : '');
    }
    const attempt = resetAttempt(token, info.accountId);
    const pending = await attempt.read().catch(() => undefined);
    if (pending === undefined) return formatBalance(info) + '\n' + t('commands.credits.storage');
    const retryKey = pending ?? info.pendingKey;
    if (!retryKey && info.resetsRemaining === 0) return formatBalance(info);
    if (!apply) {
      return formatBalance(info) + '\n' + t(retryKey ? 'commands.credits.retry' : 'commands.credits.apply');
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) return t('commands.credits.interactive');
    if (!await confirmReset(ctx, info, Boolean(retryKey))) return t('commands.credits.cancelled');
    return await run(ctx, async signal => {
      const receipt = await attempt.submit(pending, retryKey, key => client.applyResetCredit(token, info.accountId, key, signal));
      return receipt ? receiptMessage(receipt) : t('commands.credits.storage');
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return null;
    throw error;
  }
}
