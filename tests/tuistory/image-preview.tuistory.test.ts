import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Session } from 'tuistory';
import { createMockOpenRouterSequenceServer, createTempAutohandHome, exitInteractive, launchBuiltAutohand } from './helpers/autohandTuistory.js';

const userPng = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAOElEQVR4nO3OMREAMAgEMEQw419eJdQFz5C7CEi9nlMqPhASEhJKD4SEhITSAyEhIaH0QEhIaNkHWo/MW/TK6wEAAAAASUVORK5CYII=';
const generatedPng = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAN0lEQVR4nO3OQQ0AMAgEMEQgEf+ZhLngeDSpgFbPO6XiAyEhIaH0QEhISCg9EBISEkoPhISEln1lCnB5Vd8LyQAAAABJRU5ErkJggg==';

describe('inline images in the built CLI', () => {
  it.each(['ghostty', 'other'])('renders a submitted image and a linked output on %s', async terminal => {
    const server = await createMockOpenRouterSequenceServer(['Here is the generated image. ![Result](result.png)']);
    const state = await createTempAutohandHome({ config: { features: { fullScreenMode: terminal === 'ghostty' }, openrouter: { baseUrl: server.baseUrl } } });
    let session: Session | undefined;
    try {
      await writeFile(path.join(state.workspaceRoot, 'result.png'), Buffer.from(generatedPng, 'base64'));
      session = await launchBuiltAutohand(['--config', state.configPath, '--path', state.workspaceRoot], {
        cwd: state.workspaceRoot, autohandHome: state.autohandHome,
        env: { TERM: 'xterm-256color', TERM_PROGRAM: terminal, KITTY_WINDOW_ID: undefined, TMUX: undefined,
          STY: undefined, NO_COLOR: undefined, FORCE_COLOR: '3' }, cols: 110, rows: 36,
      });
      await session.waitForText('❯');
      session.writeRaw('\x1b[200~data:image/png;base64,' + userPng + '\x1b[201~');
      await session.waitForText('[Image #1]');
      await session.press('enter');
      await session.waitForText('Here is the generated image', { timeout: 25_000 });
      const raw = () => session!.getRawOutput();
      if (terminal === 'ghostty') {
        const uploads = () => [...raw().matchAll(/\x1b_Ga=T,f=32,([^;]+);([A-Za-z0-9+/=]+)\x1b\\/g)];
        await expect.poll(() => uploads().length, { timeout: 10_000 }).toBe(2);
        const colors = uploads().map(([, command, payload]) => {
          expect(command).toContain('U=1');
          const pixels = inflateSync(Buffer.from(payload!, 'base64'));
          expect(pixels.length).toBe(48 * 32 * 4);
          return [...pixels.subarray(0, 4)];
        });
        expect(colors).toEqual([[240, 20, 30, 255], [20, 100, 240, 255]]);
        expect(raw()).toContain('\u{10eeee}');
      } else {
        await expect.poll(() => raw().includes('20;100;240'), { timeout: 10_000 }).toBe(true);
        expect(raw()).toContain('240;20;30');
        expect(raw()).toContain('▀');
        expect(raw()).not.toContain('\x1b_G');
      }
      expect(JSON.stringify(server.requests)).toContain('data:image/png;base64,');
      await exitInteractive(session);
    } finally {
      session?.close();
      await server.close();
      await state.cleanup();
    }
  });

  it('previews the generated workspace image named in the final reply without an upload', async () => {
    const file = '.artifacts/eagle-new-zealand.png';
    const reply = 'Done — the image is generated and saved.\n\nFile: `' + file + '` — PNG';
    const server = await createMockOpenRouterSequenceServer([reply]);
    const state = await createTempAutohandHome({ config: { features: { fullScreenMode: true }, openrouter: { baseUrl: server.baseUrl } } });
    let session: Session | undefined;
    try {
      await mkdir(path.join(state.workspaceRoot, '.artifacts'), { recursive: true });
      await writeFile(path.join(state.workspaceRoot, file), Buffer.from(generatedPng, 'base64'));
      session = await launchBuiltAutohand(['--config', state.configPath, '--path', state.workspaceRoot], {
        cwd: state.workspaceRoot, autohandHome: state.autohandHome,
        env: { TERM_PROGRAM: 'ghostty', NO_COLOR: undefined, TMUX: undefined, STY: undefined, FORCE_COLOR: '3' },
      });
      await session.waitForText('❯');
      await session.type('Generate an image of an eagle flying in New Zealand');
      await session.press('enter');
      await session.waitForText(file);
      const upload = () => session!.getRawOutput().match(/\x1b_Ga=T,f=32,[^;]+;([A-Za-z0-9+/=]+)\x1b\\/);
      await expect.poll(() => Boolean(upload())).toBe(true);
      expect([...inflateSync(Buffer.from(upload()![1]!, 'base64')).subarray(0, 4)]).toEqual([20, 100, 240, 255]);
      await expect.poll(() => session!.getRawOutput().includes('\u{10eeee}')).toBe(true);
      await exitInteractive(session);
    } finally {
      session?.close();
      await server.close();
      await state.cleanup();
    }
  });

  it.each(['Draw a blue rectangle', 'hey'])('displays an image-only provider reply to “%s” and finishes the turn', async prompt => {
    const url = 'data:image/png;base64,' + generatedPng;
    const server = await createMockOpenRouterSequenceServer([''], 0, { images: [{ type: 'image_url', image_url: { url } }] });
    const state = await createTempAutohandHome({ config: { openrouter: { baseUrl: server.baseUrl } } });
    let session: Session | undefined;
    try {
      session = await launchBuiltAutohand(['--config', state.configPath, '--path', state.workspaceRoot], {
        cwd: state.workspaceRoot, autohandHome: state.autohandHome,
        env: { TERM_PROGRAM: 'ghostty', NO_COLOR: undefined, TMUX: undefined, STY: undefined, FORCE_COLOR: '3' },
      });
      await session.waitForText('❯');
      await session.type(prompt);
      await session.press('enter');
      await session.waitForText('[Generated image]', { timeout: 20_000 });
      await expect.poll(() => session!.getRawOutput().includes('\x1b_Ga=T,f=32,')).toBe(true);
      expect(session.readAll()).not.toContain(generatedPng);
      const replyRequests = server.requests.filter(request => prompt === 'hey'
        ? Array.isArray(request.messages) && request.messages.some(message =>
            message.role === 'system' && typeof message.content === 'string' && message.content.includes('standalone message'))
        : Array.isArray(request.tools));
      expect(replyRequests).toHaveLength(1);
      await exitInteractive(session);
    } finally {
      session?.close();
      await server.close();
      await state.cleanup();
    }
  });
});
