import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { submitCompletionPrompt } from '../../src/testing/scenarios/responseCompletionScenario.js';
import {
  createMockAutohandAINativeSequenceServer, createTempAutohandHome, exitInteractive,
  launchBuiltAutohand, type MockNativeAssistantTurn, type MockNativeToolServer, type TuistoryTempState,
} from './helpers/autohandTuistory.js';

let session: Session | undefined;
let state: TuistoryTempState | undefined;
let server: MockNativeToolServer | undefined;

afterEach(async () => {
  session?.close();
  await session?.waitForExit(5000);
  await server?.close();
  await state?.cleanup();
  session = undefined;
  server = undefined;
  state = undefined;
});

async function start(turns: MockNativeAssistantTurn[], prompt = 'Inspect the package and report the result.') {
  server = await createMockAutohandAINativeSequenceServer(turns);
  state = await createTempAutohandHome({ config: {
    provider: 'autohandai',
    autohandai: { plan: 'cloud', authMode: 'api-key', apiKey: 'fixture', model: 'moa', baseUrl: server.baseUrl, orchestration: false },
    features: { codeMode: false, autohand_inference: true, slashGoal: true }, agent: { autoMemory: false, maxIterations: 8, sessionRetryLimit: 0 },
    network: { maxRetries: 0 }, ui: { promptSuggestions: false, showCompletionNotification: false, terminalBell: false },
  } });
  session = await launchBuiltAutohand(['--path', state.workspaceRoot, '--config', state.configPath, '--y'], {
    autohandHome: state.autohandHome, cwd: state.workspaceRoot, cols: 140, rows: 45,
  });
  await submitCompletionPrompt(session, prompt);
  return { session, server, state };
}

async function savedReplies(home: string): Promise<string[]> {
  const root = path.join(home, 'sessions');
  const dirs = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory());
  const histories = await Promise.all(dirs.map(dir => readFile(path.join(root, dir.name, 'conversation.jsonl'), 'utf8')));
  return histories.flatMap(history => history.trim().split('\n').map(line => JSON.parse(line)))
    .filter(message => message.role === 'assistant').map(message => message.content);
}

describe('response completion', () => {
  const offer = "Send the logs. I'll inspect them when they arrive.";

  it('delivers a final answer after a native tool call even when it contains a next step', async () => {
    const content = 'Next: `inspect src/index.ts`.';
    const { session, server, state } = await start([
      { content: '', toolCall: { id: 'read', name: 'read_file', args: { path: 'package.json' } } },
      { content },
    ]);
    const screen = await session.text({ timeout: 20_000, waitFor: t => t.includes('Completed in') });
    expect(screen).toContain('inspect src/index.ts');
    expect(server.requests).toHaveLength(2);
    await exitInteractive(session);
    expect((await savedReplies(state.autohandHome)).filter(reply => reply.trim() === content.trim())).toHaveLength(1);
  });

  it('rejects a blind retry and restores tools after one recovery response', async () => {
    const forbidden = { name: 'write_file', args: { path: 'blind-retry.txt', content: 'unexpected' } };
    const { session, server, state } = await start([
      { content: '', toolCall: { id: 'read', name: 'read_file', args: { path: 'package.json' } } },
      { content: 'Previous tool results were unavailable.', toolCall: { id: 'blind', ...forbidden } },
      { content: '', toolCall: { id: 'disabled', ...forbidden } },
      { content: '', toolCall: { id: 'retry', name: 'read_file', args: { path: 'package.json' } } },
      { content: 'Reviewed the package after recovery.' },
    ]);
    await session.waitForText('Completed in', { timeout: 20_000 });
    expect(server.requests).toHaveLength(5);
    expect(server.requests[2]?.tools ?? []).toHaveLength(0);
    expect(JSON.stringify(server.requests[2]?.messages)).toContain('prior tool-result visibility');
    expect(JSON.stringify(server.requests[3]?.messages)).toContain('one-response integrity recovery');
    expect(server.requests[3]?.tools).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'function' })]));
    expect(await readdir(state.workspaceRoot)).not.toContain('blind-retry.txt');
  });

  it('names current-turn todos once, keeps tools available and returns the last reply', async () => {
    const { session, server } = await start([
      { content: '', toolCall: { id: 'todos', name: 'todo_write', args: {
        tasks: [{ content: 'Run the migration', activeForm: 'Running the migration', status: 'pending' }, { content: 'Verify rollback', activeForm: 'Verifying rollback', status: 'in_progress' }],
      } } }, { content: offer }, { content: offer }, { content: 'Fresh greeting' },
    ]);
    const screen = await session.text({ timeout: 20_000, waitFor: t => t.includes('Failed in') });
    expect(screen).toContain(offer);
    expect(screen).toContain('2 open todos: Run the migration, Verify rollback.');
    expect(server.requests).toHaveLength(3);
    expect(server.requests[2]?.tools).toBeDefined();
    expect(JSON.stringify(server.requests[2]?.messages)).toContain('2 open todos: Run the migration, Verify rollback.');
    await submitCompletionPrompt(session, 'Hello again');
    await session.waitForText('Fresh greeting');
    await session.waitForText('Completed in');
    expect(server.requests).toHaveLength(4);
  });

  it('stops scheduling an unchanged active goal after one nudge', async () => {
    const { session, server } = await start([
      { content: '', toolCall: { id: 'goal', name: 'create_goal', args: { objective: 'Verify rollback' } } },
      { content: offer }, { content: offer },
    ]);
    await session.waitForText('Automatic continuation stopped after one reminder', { timeout: 25_000 });
    expect(server.requests).toHaveLength(3);
    expect(await session.text({ immediate: true })).toContain(offer);
  });

  it('earns another goal turn for a newly resolved todo and stops when the same work is replayed', async () => {
    const writeTodo = (id: string, status: 'in_progress' | 'completed'): MockNativeAssistantTurn => ({
      content: '', toolCall: { id, name: 'todo_write', args: { tasks: [
        { content: 'Verify rollback', activeForm: 'Verifying rollback', status },
      ] } },
    });
    const { session, server } = await start([
      { content: '', toolCall: { id: 'goal', name: 'create_goal', args: { objective: 'Deliver the migration' } } },
      { content: offer },
      writeTodo('open', 'in_progress'), writeTodo('resolved', 'completed'), { content: offer },
      writeTodo('reopened', 'in_progress'), writeTodo('resolved-again', 'completed'), { content: offer },
    ]);
    await session.waitForText('Automatic continuation stopped after one reminder', { timeout: 30_000 });
    expect(server.requests).toHaveLength(8);
  });

  it('preserves the last public text when recovery runs out', async () => {
    const { session, server, state } = await start([
      { content: 'First partial reply', finishReason: 'length' },
      { content: 'Last public fragment', finishReason: 'length' },
      { content: '', finishReason: 'length' },
    ]);
    const screen = await session.text({ timeout: 20_000, waitFor: t => t.includes('Failed in') });
    expect(screen).toContain('Last public fragment');
    expect(screen).toContain('truncated 3 consecutive responses');
    expect(server.requests).toHaveLength(3);
    await exitInteractive(session);
    expect(await savedReplies(state.autohandHome)).toContain('Last public fragment');
  });

  it('delivers a provider refusal without retrying for a missing answer', async () => {
    const { session, server } = await start([{ content: 'Request declined.', finishReason: 'content_filter' }]);
    const screen = await session.text({ timeout: 20_000, waitFor: t => t.includes('Failed in') });
    expect(screen).toContain('Request declined.');
    expect(server.requests).toHaveLength(1);
  });

  it('rejects a malformed native call without executing the rest of the batch', async () => {
    const { session, server } = await start([
      { content: '', toolCall: { id: 'malformed', name: 'write_file', rawArguments: '{"path":' } },
      { content: offer },
    ]);
    await session.waitForText('Completed in');
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests[1]?.messages)).toContain('valid JSON object arguments');
    expect(server.requests[1]?.messages).not.toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool' })]));
  });

  it.each([
    ['XML', '<tool_call>', '</tool_call>'],
    ['bracket', '[TOOL_CALL]', '[/TOOL_CALL]'],
  ])('requests repair before executing a malformed %s batch', async (_format, open, close) => {
    const calls = [
      { name: 'read_file', arguments: { path: 'package.json' } },
      { name: 'list_tree', arguments: 'invalid arguments' },
    ];
    const content = calls.map(call => open + JSON.stringify(call) + close).join('\n');
    const { session, server } = await start([{ content }, { content: offer }]);
    await session.waitForText('Completed in');
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests[1]?.messages)).toContain('valid JSON object arguments');
    expect(server.requests[1]?.messages).not.toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool' })]));
  });

  it('executes zero calls from a truncated tool batch', async () => {
    const { session, server } = await start([
      { content: '', finishReason: 'length', toolCall: { id: 'partial', name: 'write_file', args: { path: 'never.txt', content: 'unexpected' } } },
      { content: offer },
    ]);
    await session.waitForText('Completed in');
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests[1]?.messages)).toContain('truncated');
    expect(await readdir(state!.workspaceRoot)).not.toContain('never.txt');
  });

  it.each([
    // Report #557 contains this 240-character excerpt.
    ["✓ localStorage persistence implemented in `app.js`: **What was done:** - Added `STORAGE_KEY = \"movie-wishlist\"` constant - Added `loadWishlist()` — reads localStorage, parses the JSON array of `{ movie, rating }` entries, rebuilds the Map; ", "localStorage persistence"],
    // Report #562 contains this 240-character excerpt.
    ["✓ **Act I — Search App: complete and verified.** - **Files created** (project root): `index.html`, `config.js`, `app.js`, `styles.css` - **Verification passed:** - All four files exist ✓ - `config.js` has the placeholder `const TMDB_API_KEY", "Search App"],
    // Report #565 contains this 240-character excerpt.
    ["Done. Here's the walkthrough of what I did: ## How it works Your \"Demo On\" memory was stored at **both** the `user` (global, all projects) and `project` (this workspace only) levels with identical text. I mirrored that exactly for \"Demo Off", "walkthrough"],
    ['Here is a JSON example:\n```json\n{"finalResponse":"example only"}\n```', 'example only'],
    ["Send the logs. I'll inspect them when they arrive.", "Send the logs. I'll inspect them when they arrive."],
    ['Envíame los registros y los revisaré cuando lleguen.', 'Envíame los registros'],
    ["Just point me at the issue, file, or behavior and I'll start by reading the existing implementation and tests before touching anything.", 'Just point me at the issue'],
    ["I'll look into it.", "I'll look into it."],
    ['I will provide the implementation for you:\n```ts\nexport const hello = 1;\n```', 'export const hello'],
  ])('delivers one normally finished reply to Hello: %s', async (content, visible) => {
    const { session, server, state } = await start([{ content }, { content: 'UNEXPECTED_SECOND_REQUEST' }], 'Hello');
    const screen = await session.text({ timeout: 20_000, waitFor: text => text.includes('Completed in') });
    expect(server.requests).toHaveLength(1);
    expect(screen).toContain(visible);
    expect(screen).toContain('❯');
    await exitInteractive(session);
    expect((await savedReplies(state.autohandHome)).filter(reply => reply.trim() === content.trim())).toHaveLength(1);
  });
});
