/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Session } from 'tuistory';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONVERSATION_LANE, CONVERSATION_PROMPT, LANE_DONE_WITH_MESSAGE, LANE_QUESTION, LANE_WORKING, MAIN_ACK,
  USER_TO_LANE, isLaneRequest, laneConversationRouter,
} from '../../src/testing/scenarios/laneConversationScenario.js';
import {
  createMockAutohandAINativeSequenceServer, createTempAutohandHome, exitInteractive,
  launchBuiltAutohand, type MockNativeToolServer, type TuistoryTempState,
} from './helpers/autohandTuistory.js';

const sessions: Session[] = [];
const states: TuistoryTempState[] = [];
const servers: MockNativeToolServer[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  for (const server of servers.splice(0)) await server.close();
  for (const state of states.splice(0)) await state.cleanup();
});

const screen = async (session: Session) => session.text({ immediate: true, trimEnd: true });

describe('talking to a lane', () => {
  it('selects a lane, watches it, messages it and hears back, then returns to main intact', async () => {
    let answer: () => void = () => {};
    const answered = new Promise<void>(resolve => { answer = resolve; });
    const server = await createMockAutohandAINativeSequenceServer([], { route: laneConversationRouter(answered) });
    servers.push(server);
    const state = await createTempAutohandHome({ config: {
      provider: 'autohandai',
      autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'tuistory-test-key', model: 'moa', baseUrl: server.baseUrl, backgroundCalls: false, maxConcurrentThreads: 4 },
      features: { autohand_inference: true, codeMode: true, cliLanes: true },
      agent: { autoMemory: false, maxIterations: 6, sessionRetryLimit: 0 },
      network: { maxRetries: 0, retryDelay: 0 },
      ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
    } });
    states.push(state);
    const session = await launchBuiltAutohand(
      ['--config', state.configPath, '--path', state.workspaceRoot],
      { autohandHome: state.autohandHome, cwd: state.workspaceRoot, rows: 44, cols: 120, waitForDataTimeout: 15_000 },
    );
    sessions.push(session);

    await session.waitForText('❯', { timeout: 20_000 });
    await session.type(CONVERSATION_PROMPT);
    await session.press('enter');

    // The lane asks main a question: it shows in main, tagged with the lane, and the row counts it.
    await session.waitForText(`Lane ${CONVERSATION_LANE}: ${LANE_QUESTION}`, { timeout: 40_000 });
    await session.waitForText(MAIN_ACK, { timeout: 30_000 });
    await session.waitForText('1 new', { timeout: 10_000 });

    // Select it from the list under the composer.
    await session.press('down');
    await session.waitForText('Enter to view', { timeout: 10_000 });
    expect(await screen(session)).toMatch(new RegExp(`› ○ ${CONVERSATION_LANE}`));
    await session.press('enter');

    // Its live transcript replaces nothing in main and the composer now talks to the lane.
    await session.waitForText(`Lane ${CONVERSATION_LANE}`, { timeout: 10_000 });
    await session.waitForText(LANE_WORKING, { timeout: 10_000 });
    await session.waitForText(`→ main: ${LANE_QUESTION}`, { timeout: 10_000 });
    await session.waitForText(`→ ${CONVERSATION_LANE}`, { timeout: 10_000 });
    expect(await screen(session)).not.toContain('1 new');

    await session.type(USER_TO_LANE);
    await session.press('enter');
    await session.waitForText(`you → lane: ${USER_TO_LANE}`, { timeout: 10_000 });
    answer();

    // The lane reads the message at its next step and finishes saying so.
    await session.waitForText(LANE_DONE_WITH_MESSAGE, { timeout: 40_000 });
    const laneRequests = server.requests.filter(isLaneRequest);
    expect(JSON.stringify(laneRequests.at(-1))).toContain(USER_TO_LANE);
    // The message went to the lane, never to the main model.
    expect(server.requests.filter(body => !isLaneRequest(body)).some(body => JSON.stringify(body).includes(USER_TO_LANE))).toBe(false);

    // Esc returns to main, which still shows what it showed before.
    await session.press('escape');
    await session.waitForText('Plan, search, build anything', { timeout: 10_000 }).catch(() => undefined);
    const main = await screen(session);
    expect(main).not.toContain('you → lane:');
    expect(main).toContain(`Lane ${CONVERSATION_LANE}: ${LANE_QUESTION}`);
    expect(main).toContain('● main');

    await exitInteractive(session);
  }, 180_000);
});
