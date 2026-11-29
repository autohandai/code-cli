import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { sendPaymentTransitionTurn } from '../../src/testing/scenarios/paymentAccessScenario.js';
import {
  createMockAuthServer,
  createMockAutohandAINativeSequenceServer,
  createTempAutohandHome,
  exitInteractive,
  launchBuiltAutohand,
  type MockAuthServer,
  type MockNativeToolServer,
  type TuistoryTempState,
} from './helpers/autohandTuistory.js';

let session: Session | undefined;
let auth: MockAuthServer | undefined;
let server: MockNativeToolServer | undefined;
let state: TuistoryTempState | undefined;

afterEach(async () => {
  if (session && !session.exitInfo) await exitInteractive(session);
  session?.close();
  await auth?.close();
  await server?.close();
  await state?.cleanup();
  session = undefined;
  auth = undefined;
  server = undefined;
  state = undefined;
});

function quotaWithWeekUsed(used: number) {
  const in5h = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
  const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
  return {
    available: true,
    window5h: { used: 5, remaining: 245, limit: 250, resetAt: in5h },
    window24h: null,
    week: { used, remaining: Math.max(0, 1000 - used), limit: 1000, resetAt: inTwoDays },
    month: null,
  };
}

describe('Autohand AI usage notices', () => {
  it('announces 75%, then 5% left, then the limit, with the weekly meter in the footer', async () => {
    let weekUsed = 760;
    auth = await createMockAuthServer({ quota: () => quotaWithWeekUsed(weekUsed) });
    server = await createMockAutohandAINativeSequenceServer([
      { content: 'FIRST_TURN_DONE' },
      { content: 'SECOND_TURN_DONE' },
    ]);
    state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      auth: { token: 'tuistory-account-token', user: { id: 'tuistory-test-user', email: 'tuistory@example.com', name: 'Tuistory Test' } },
      autohandai: { plan: 'cloud', authMode: 'account', accountToken: 'tuistory-account-token', model: 'moa', baseUrl: server.baseUrl },
      agent: { autoMemory: false },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--y'], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      cols: 180,
      env: { AUTOHAND_AUTH_API_URL: `${auth.baseUrl}/api/auth`, TZ: 'Pacific/Auckland' },
      waitForDataTimeout: 15_000,
    });

    const seventyFive = await session.text({
      timeout: 20_000,
      waitFor: (text) => text.includes("You've used 76% of your weekly limit") && text.includes('7d 76%'),
    });
    expect(seventyFive).toContain('(Pacific/Auckland)');
    expect(seventyFive).toContain('/upgrade for more usage');

    weekUsed = 960;
    await sendPaymentTransitionTurn(session, 'Say the first marker', 'FIRST_TURN_DONE');
    await session.waitForText('Only 4% of your weekly limit left', { timeout: 20_000 });
    await session.waitForText('7d 96%', { timeout: 10_000 });

    weekUsed = 1000;
    await sendPaymentTransitionTurn(session, 'Say the second marker', 'SECOND_TURN_DONE');
    await session.waitForText("You've reached your weekly limit", { timeout: 20_000 });
    await session.waitForText('7d 100%', { timeout: 10_000 });

    // Ctrl+X dismisses it, and the same threshold is not announced again in this window.
    await session.press(['ctrl', 'x']);
    const afterDismiss = await session.text({
      timeout: 10_000,
      waitFor: (text) => !text.includes("You've reached your weekly limit"),
    });
    expect(afterDismiss).toContain('7d 100%');
    await exitInteractive(session);
  });

  it('shows no usage notice or meter on another provider', async () => {
    auth = await createMockAuthServer({ quota: () => quotaWithWeekUsed(990) });
    state = await createTempAutohandHome({ config: {
      provider: 'openrouter',
      openrouter: { apiKey: 'sk-or-test', model: 'openai/gpt-5' },
      auth: { token: 'tuistory-account-token', user: { id: 'tuistory-test-user', email: 'tuistory@example.com', name: 'Tuistory Test' } },
      agent: { autoMemory: false },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--y'], {
      autohandHome: state.autohandHome,
      cwd: state.workspaceRoot,
      cols: 180,
      env: { AUTOHAND_AUTH_API_URL: `${auth.baseUrl}/api/auth`, TZ: 'Pacific/Auckland' },
      waitForDataTimeout: 15_000,
    });
    await session.waitForText('❯', { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const screen = await session.text();
    expect(screen).not.toContain('of your weekly limit');
    expect(screen).not.toContain('7d 99%');
    await exitInteractive(session);
  });
});
