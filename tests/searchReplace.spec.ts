/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import type { AgentRuntime } from '../src/types.js';
import type { FileActionManager } from '../src/actions/filesystem.js';
import { ActionExecutor } from '../src/core/actionExecutor.js';

function createRuntime(): AgentRuntime {
  return {
    config: { configPath: '', openrouter: { apiKey: 'test', model: 'model' } },
    workspaceRoot: '/repo',
    options: {}
  } as AgentRuntime;
}

function createFiles(overrides: Partial<FileActionManager> = {}): Partial<FileActionManager> {
  return {
    root: '/repo',
    inspectPath: vi.fn().mockResolvedValue({ kind: 'missing' }),
    readFile: vi.fn().mockResolvedValue('hello world'),
    writeFile: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as Partial<FileActionManager>;
}

function createExecutor(files: Partial<FileActionManager>) {
  return new ActionExecutor({
    runtime: createRuntime(),
    files: files as FileActionManager,
    resolveWorkspacePath: (rel) => `/repo/${rel}`,
    confirmDangerousAction: vi.fn().mockResolvedValue(true)
  });
}

describe('search_replace', () => {
  it('applies single SEARCH/REPLACE block', async () => {
    const files = createFiles({ readFile: vi.fn().mockResolvedValue('hello world') });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
hello
=======
goodbye
>>>>>>> REPLACE`;

    const result = await executor.execute({ type: 'search_replace', path: 'test.txt', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.txt', 'goodbye world');
    expect(result).toContain('Added');
    expect(result).toContain('removed');
  });

  it('applies multiple blocks in sequence', async () => {
    const files = createFiles({ readFile: vi.fn().mockResolvedValue('hello world') });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
hello
=======
goodbye
>>>>>>> REPLACE

<<<<<<< SEARCH
world
=======
universe
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.txt', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.txt', 'goodbye universe');
  });

  it('preserves whitespace and indentation exactly', async () => {
    const content = `function foo() {
  if (true) {
    console.log("hello");
  }
}`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
    console.log("hello");
=======
    console.log("goodbye");
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.ts', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.ts', `function foo() {
  if (true) {
    console.log("goodbye");
  }
}`);
  });

  it('throws on unmatched search text', async () => {
    const files = createFiles({ readFile: vi.fn().mockResolvedValue('hello world') });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
nonexistent
=======
replacement
>>>>>>> REPLACE`;

    await expect(
      executor.execute({ type: 'search_replace', path: 'test.txt', blocks })
    ).rejects.toThrow('SEARCH text not found');
  });

  it('throws on malformed block (missing divider)', async () => {
    const files = createFiles();
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
hello
>>>>>>> REPLACE`;

    await expect(
      executor.execute({ type: 'search_replace', path: 'test.txt', blocks })
    ).rejects.toThrow('Malformed SEARCH/REPLACE block');
  });

  it('throws on malformed block (missing replace marker)', async () => {
    const files = createFiles();
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
hello
=======
goodbye`;

    await expect(
      executor.execute({ type: 'search_replace', path: 'test.txt', blocks })
    ).rejects.toThrow('Malformed SEARCH/REPLACE block');
  });

  it('does not write when content unchanged', async () => {
    const files = createFiles({ readFile: vi.fn().mockResolvedValue('unchanged') });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
unchanged
=======
unchanged
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.txt', blocks });

    expect(files.writeFile).not.toHaveBeenCalled();
  });

  it('handles empty replacement (deletion)', async () => {
    const files = createFiles({ readFile: vi.fn().mockResolvedValue('hello world') });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
hello
=======
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.txt', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.txt', ' world');
  });

  it('handles multiline search and replace', async () => {
    const content = `line1
line2
line3`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
line1
line2
=======
newline1
newline2
newline3
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.txt', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.txt', `newline1
newline2
newline3
line3`);
  });

  it('resolves git merge conflict markers inside SEARCH without mangling the file (#791)', async () => {
    const content = `before
<<<<<<< HEAD
const version = 1;
=======
const version = 2;
>>>>>>> feature
after`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
<<<<<<< HEAD
const version = 1;
=======
const version = 2;
>>>>>>> feature
=======
const version = 3;
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'conflict.ts', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('conflict.ts', `before
const version = 3;
after`);
  });

  it('resolves diff3 git merge conflict markers inside SEARCH (#791)', async () => {
    const content = `<<<<<<< HEAD
ours
||||||| base
original
=======
theirs
>>>>>>> branch`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
<<<<<<< HEAD
ours
||||||| base
original
=======
theirs
>>>>>>> branch
=======
resolved
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'conflict.ts', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('conflict.ts', 'resolved');
  });

  it('only treats ======= on its own line as a divider (#791)', async () => {
    const content = `// ======= section =======
========
old value`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
// ======= section =======
========
old value
=======
// ======= section =======
========
new value
>>>>>>> REPLACE`;

    await executor.execute({ type: 'search_replace', path: 'test.ts', blocks });

    expect(files.writeFile).toHaveBeenCalledWith('test.ts', `// ======= section =======
========
new value`);
  });

  it('rejects ambiguous blocks with multiple top-level ======= dividers without writing (#791)', async () => {
    const content = `Title
=======
old body`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
Title
=======
old body
=======
Title
=======
new body
>>>>>>> REPLACE`;

    await expect(
      executor.execute({ type: 'search_replace', path: 'doc.md', blocks })
    ).rejects.toThrow(/write_file/);
    expect(files.writeFile).not.toHaveBeenCalled();
  });

  it('rejects unclosed git conflict markers inside SEARCH without writing (#791)', async () => {
    const content = `<<<<<<< HEAD
foo
=======
bar`;
    const files = createFiles({ readFile: vi.fn().mockResolvedValue(content) });
    const executor = createExecutor(files);

    const blocks = `<<<<<<< SEARCH
<<<<<<< HEAD
foo
=======
bar
=======
baz
>>>>>>> REPLACE`;

    await expect(
      executor.execute({ type: 'search_replace', path: 'conflict.ts', blocks })
    ).rejects.toThrow(/write_file/);
    expect(files.writeFile).not.toHaveBeenCalled();
  });
});
