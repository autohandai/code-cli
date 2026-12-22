import { describe, expect, it, vi } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { scriptToolCall } from '../../src/testing/scenarios/codeModeScenario.js';
import { submitPromptAndWait } from '../../src/testing/scenarios/markdownRenderingScenario.js';
import { startReviewedReply, configureExaSearch, changeSearchInSettings, configureRouterPolicy } from '../../src/testing/scenarios/finalReplyScenario.js';
import { createMockAutohandAINativeSequenceServer, createTempAutohandHome, exitInteractive, launchBuiltAutohand } from './helpers/autohandTuistory.js';

const ui = { promptSuggestions: false, showCompletionNotification: false, terminalBell: false };
describe('final reply visibility and search setup', () => {
  it('keeps greetings, compliments and jokes separate from project work in the same session', async () => {
    const prompts = ['hey', 'cool stuff oyu build here', 'tell me a good joke'];
    const server = await createMockAutohandAINativeSequenceServer([
      { content: 'EARLIER_PROJECT_DETAIL' },
      ...prompts.map((_, index) => ({
        content: '<think>PRIVATE_THOUGHT</think>\n\nCHAT_REPLY_' + index
          + (index ? '\n\n**Recap**\n- Request: conversation.\n- ' : '\n\nRecap: ') + 'No memory write was confirmed.',
      })),
      { content: 'BACK_TO_WORK' },
    ]);
    const state = await createTempAutohandHome({ config: {
      provider: 'autohandai', autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', orchestration: true, baseUrl: server.baseUrl },
      features: { autohand_inference: true, automaticSpecialists: false },
      agent: { autoMemory: false, maxIterations: 4, sessionRetryLimit: 0 }, network: { maxRetries: 0, retryDelay: 0 },
      ui: { ...ui, showThinking: true }, search: { provider: 'exa', exaApiKey: 'fixture' },
    } });
    let session: Awaited<ReturnType<typeof launchBuiltAutohand>> | undefined;
    try {
      session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--yes'], {
        autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 50,
      });
      await session.waitForText('❯', { timeout: 20_000 });
      await submitPromptAndWait(session, 'Explain this repository', 'EARLIER_PROJECT_DETAIL');
      for (const [index, prompt] of prompts.entries()) {
        await submitPromptAndWait(session, prompt, 'CHAT_REPLY_' + index);
        const request = server.requests[index + 1];
        expect(request.tools ?? []).toEqual([]);
        expect(JSON.stringify(request.messages)).not.toMatch(/EARLIER_PROJECT_DETAIL|End every final answer|working tree/i);
        expect(session.getRawOutput()).not.toMatch(/PRIVATE_THOUGHT|Recap:|No memory write was confirmed/);
      }
      expect(await readdir(state.workspaceRoot)).not.toContain('package-lock.json');
      await submitPromptAndWait(session, 'hey, read package.json', 'BACK_TO_WORK');
      expect(server.requests).toHaveLength(5);
      expect(server.requests[4].tools).toBeTruthy();
      expect(JSON.stringify(server.requests[4].messages)).toContain('EARLIER_PROJECT_DETAIL');
      expect(JSON.stringify(server.requests[4].messages)).not.toContain('No memory write was confirmed');
      await exitInteractive(session);
      expect(session.exitInfo?.exitCode).toBe(0);
    } finally {
      session?.close();
      await session?.waitForExit(5000);
      await server.close(); await state.cleanup();
    }
  }, 90_000);

  it.each(['approve', 'cancel', 'steer'])('holds the candidate through review and handles %s before delivery', async action => {
    const cancel = action === 'cancel';
    const changesReview = Promise.withResolvers<void>();
    const approvalReview = Promise.withResolvers<void>();
    const server = await createMockAutohandAINativeSequenceServer([
      { content: 'Reading facts.', toolCall: scriptToolCall('read', 'read_file', { path: 'package.json' }) },
      { content: 'REVIEW_PENDING_ANSWER: package facts checked.' },
      { content: '{"verdict":"changes_requested","feedback":"Verify the version too."}', responseGate: changesReview.promise },
      { content: 'REVIEW_REVISED_ANSWER: package and version checked.' },
      { content: '{"verdict":"approved","feedback":"Verified."}', responseGate: approvalReview.promise },
      { content: 'STEERED_ANSWER: updated package facts.' },
      { content: '{"verdict":"approved","feedback":"Verified new facts."}' },
    ]);
    const state = await createTempAutohandHome({ config: {
      provider: 'autohandai', autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', orchestration: true, baseUrl: server.baseUrl },
      features: { autohand_inference: true, automaticSpecialists: false },
      agent: { autoMemory: false, maxIterations: 6, sessionRetryLimit: 0 }, network: { maxRetries: 0, retryDelay: 0 }, ui,
      search: { provider: 'exa', exaApiKey: 'fixture' },
    } });
    let session: Awaited<ReturnType<typeof launchBuiltAutohand>> | undefined;
    try {
      session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--yes'], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 50 });
      await startReviewedReply(session, () => vi.waitFor(() => expect(server.requests).toHaveLength(3), { timeout: 20_000 }));
      expect(JSON.stringify(server.requests[2])).toContain('independent Moa advisor');
      expect(session.getRawOutput()).not.toContain('REVIEW_PENDING_ANSWER');
      expect(session.getRawOutput()).not.toContain('REVIEW_REVISED_ANSWER');
      expect(session.getRawOutput()).not.toContain('Completed in');
      if (cancel) {
        await session.press('escape');
        await session.waitForText('completion review was interrupted', { timeout: 15_000 });
        expect(session.getRawOutput()).not.toContain('Completed in');
        expect(session.getRawOutput()).not.toContain('REVIEW_REVISED_ANSWER');
        expect(server.requests).toHaveLength(3);
      } else {
        changesReview.resolve();
        await session.waitForText('completion review requested changes');
        await vi.waitFor(() => expect(server.requests).toHaveLength(5), { timeout: 20_000 });
        expect(session.getRawOutput()).toContain('Draft — completion is not confirmed');
        expect(session.getRawOutput()).toContain('REVIEW_PENDING_ANSWER');
        expect(session.getRawOutput()).not.toContain('REVIEW_REVISED_ANSWER');
        expect(session.getRawOutput()).not.toContain('Completed in');
        if (action === 'steer') {
          await session.type('Include the package scripts as well.');
          await session.press('enter');
          await session.waitForText('Queue · 1 pending');
          session.writeRaw('\x13');
          await session.text({ timeout: 5_000, waitFor: screen => !screen.includes('Queue · 1 pending') });
        }
        approvalReview.resolve();
        await session.waitForText('REVIEW_REVISED_ANSWER', { timeout: 20_000 });
        await session.waitForText('Completed in', { timeout: 20_000 });
        if (action === 'steer') {
          expect(session.getRawOutput()).toContain('STEERED_ANSWER');
          expect(server.requests).toHaveLength(7);
          expect(server.requests[5]?.messages).toContainEqual(expect.objectContaining({ role: 'user', content: 'Include the package scripts as well.' }));
        }
        expect(session.getRawOutput()).toContain('completion review requested changes');
      }
      expect(session.getRawOutput()).toContain('REVIEW_PENDING_ANSWER');
      expect(session.getRawOutput()).toContain('Draft — completion is not confirmed');
      await exitInteractive(session);
      expect(session.exitInfo?.exitCode).toBe(0);
      const sessionsRoot = path.join(state.autohandHome, 'sessions');
      const dirs = (await readdir(sessionsRoot, { withFileTypes: true })).filter(entry => entry.isDirectory());
      const histories = await Promise.all(dirs.map(entry => readFile(path.join(sessionsRoot, entry.name, 'conversation.jsonl'), 'utf8')));
      expect(histories.join('\n')).toContain('REVIEW_PENDING_ANSWER');
      expect(histories.join('\n')).toContain(cancel ? 'completion review was interrupted' : 'completion review requested changes');
      if (cancel) expect(histories.join('\n')).not.toContain('REVIEW_REVISED_ANSWER');
      else expect(histories.join('\n')).toContain('REVIEW_REVISED_ANSWER');
    } finally {
      changesReview.resolve();
      approvalReview.resolve();
      session?.close();
      await session?.waitForExit(5000);
      await server.close(); await state.cleanup();
    }
  });
  it('navigates search providers, saves Exa credentials, and exits cleanly', async () => {
    const state = await createTempAutohandHome({ config: { search: { provider: 'browser-profile' }, auth: {}, ui, agent: { autoMemory: false } } });
    let session: Awaited<ReturnType<typeof launchBuiltAutohand>> | undefined;
    try {
      session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 40 });
      await configureExaSearch(session);
      const config = JSON.parse(await readFile(state.configPath, 'utf8'));
      expect(config.search).toMatchObject({ provider: 'exa', exaApiKey: 'exa-terminal-fixture' });
      await changeSearchInSettings(session);
      await exitInteractive(session);
    } finally { session?.close(); await session?.waitForExit(5000); await state.cleanup(); }
  });
  it('saves a confirmed router policy absent from /models through the terminal', async () => {
    const server = await createMockAutohandAINativeSequenceServer([], { models: ['qwen3-coder'] });
    const state = await createTempAutohandHome({ config: { search: { provider: 'exa', exaApiKey: 'fixture' }, ui, agent: { autoMemory: false } } });
    let session: Awaited<ReturnType<typeof launchBuiltAutohand>> | undefined;
    try {
      session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath], { autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 120, rows: 40 });
      await configureRouterPolicy(session, server.baseUrl);
      const config = JSON.parse(await readFile(state.configPath, 'utf8'));
      expect(config.provider).toBe('custom:routes');
      expect(config.customProviders.routes.model).toBe('router-balanced');
      await exitInteractive(session);
    } finally { session?.close(); await session?.waitForExit(5000); await server.close(); await state.cleanup(); }
  });
});
