import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { markdownImageFiles } from '../../src/ui/terminalMarkdown.js';
import { readWorkspaceImage } from '../../src/ui/terminalImagePreview.js';
import { readOpenAIEventStream } from '../../src/providers/openAIEventStream.js';

describe('terminal image sources', () => {
  it('extracts real Markdown images and references without treating code examples as files', () => {
    expect(markdownImageFiles('![direct](<some file.png>)\n\n![alias][out]\n\n[out]: result.webp\n\n`![no](secret.png)`'))
      .toEqual(['some file.png', 'result.webp']);
  });

  it('finds saved image paths in replies and ignores fenced command examples', () => {
    const file = '.artifacts/eagle-new-zealand.png';
    expect(markdownImageFiles([
      'File: `' + file + '` — 1344×768 PNG',
      'Output: .artifacts/second image.webp — saved',
      '![same](' + file + ')',
      '```sh\nFile: example.png\n```',
    ].join('\n\n'))).toEqual([file, '.artifacts/second image.webp']);
  });

  it('reads a workspace file and refuses remote links, traversal and symlinks leaving the workspace', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'preview-scope-'));
    try {
      const root = path.join(home, 'project');
      await mkdir(root);
      await writeFile(path.join(root, 'some file.png'), 'inside');
      await writeFile(path.join(home, 'outside.png'), 'outside');
      expect((await readWorkspaceImage(root, 'some%20file.png'))?.toString()).toBe('inside');
      expect(await readWorkspaceImage(root, '../outside.png')).toBeUndefined();
      expect(await readWorkspaceImage(root, 'https://example.test/pic.png')).toBeUndefined();
      await symlink(home, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      expect(await readWorkspaceImage(root, 'linked/outside.png')).toBeUndefined();
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('collects completed streamed image outputs once without putting their bytes in text', async () => {
    const url = 'data:image/png;base64,YWJj';
    const part = { type: 'image_url', image_url: { url } };
    const event = { choices: [{ delta: { images: [part, part] }, finish_reason: 'stop' }] };
    const result = await readOpenAIEventStream(new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n'), undefined, undefined, 1000);
    expect(result).toMatchObject({ content: '[Generated image]', imageUrls: [url], finishReason: 'stop' });
  });
});
