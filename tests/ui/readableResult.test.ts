/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { readableContent, readableResult } from '../../src/ui/readableResult.js';

const peerMessages = {
  messages: [
    {
      version: 1,
      messageId: 'c8dc4ab7-989c-4abd-bfed-6d8eb0dd4442',
      from: 'peer-09f0ce2dc0b399c40fc29b62e2eb95a5',
      senderInstanceId: 'instance-1',
      senderAlias: 'cli-3-cb',
      to: 'peer-me',
      recipientInstanceId: 'instance-2',
      content: 'Are these uncommitted changes yours?\nThe user asked me to commit.',
      createdAt: '2026-11-26T01:00:00.000Z',
      expiresAt: '2026-11-27T01:00:00.000Z',
      sequence: 4,
    },
  ],
  events: [],
  cursor: 'cursor-9',
};

describe('readableResult', () => {
  it('unwraps a script tool outcome whose output is a JSON string, never showing escaped JSON', () => {
    const text = readableResult({ ok: true, output: JSON.stringify(peerMessages) });

    expect(text.split('\n')).toEqual([
      '1 message',
      'from cli-3-cb: Are these uncommitted changes yours?',
    ]);
    expect(text).not.toContain('\\"');
    expect(text).not.toContain('{');
  });

  it('names a peer by its id when it has no alias, and says when no message arrived', () => {
    const anonymous: Record<string, unknown> = { ...peerMessages.messages[0] };
    delete anonymous['senderAlias'];
    expect(readableResult({ messages: [anonymous, anonymous], cursor: 'c' }).split('\n')).toEqual([
      '2 messages',
      'from peer-09f0ce2dc0b399c40fc29b62e2eb95a5: Are these uncommitted changes yours?',
      'from peer-09f0ce2dc0b399c40fc29b62e2eb95a5: Are these uncommitted changes yours?',
    ]);
    expect(readableResult({ messages: [], events: [], cursor: 'c' })).toBe('No new messages');
  });

  it('describes a delivery receipt in a sentence', () => {
    expect(readableResult({ messageId: 'm-1', to: 'peer-abc', state: 'accepted', cursor: 'c' })).toBe('Message accepted · to peer-abc');
  });

  it('shows a failed outcome with its reason and kind', () => {
    expect(readableResult({ ok: false, kind: 'authorization', error: 'Denied by auto mode: [Destructive or Unwanted Actions]' }))
      .toBe('Failed (authorization): Denied by auto mode: [Destructive or Unwanted Actions]');
  });

  it('says when a successful outcome returned nothing', () => {
    expect(readableResult({ ok: true, output: '' })).toBe('(no output)');
  });

  it('lays out other objects as key: value lines, nesting by indentation', () => {
    expect(readableResult({ scanned: 200, withTodo: ['src/a.ts', 'src/b.ts'], owner: { name: 'Ana', active: true } }).split('\n')).toEqual([
      'scanned: 200',
      'withTodo: src/a.ts, src/b.ts',
      'owner:',
      '  name: Ana',
      '  active: true',
    ]);
  });

  it('shows a list of records one per line', () => {
    expect(readableResult([{ path: 'a.ts', lines: 3 }, { path: 'b.ts', lines: 9 }]).split('\n')).toEqual([
      'path: a.ts · lines: 3',
      'path: b.ts · lines: 9',
    ]);
  });

  it('keeps multi-line text values readable under their key', () => {
    expect(readableResult({ summary: 'first\nsecond' }).split('\n')).toEqual(['summary:', '  first', '  second']);
  });

  it('names empty values instead of printing brackets', () => {
    expect(readableResult({})).toBe('(empty)');
    expect(readableResult([])).toBe('(empty list)');
    expect(readableResult(null)).toBe('(nothing)');
    expect(readableResult({ items: [], extra: null })).toBe('items: (empty list)\nextra: (nothing)');
  });

  it('stops descending into deeply nested data', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let level = 0; level < 10; level += 1) deep = { child: deep };
    const text = readableResult(deep);
    expect(text).toContain('…');
    expect(text).not.toContain('leaf');
  });

  it('keeps a huge list bounded', () => {
    const text = readableResult(Array.from({ length: 1000 }, (_, index) => ({ index })));
    expect(text.split('\n').length).toBeLessThanOrEqual(201);
    expect(text).toContain('… 800 more');
  });

  it('keeps terminal colours in text values as real escape codes, not escaped text', () => {
    const text = readableResult({ ok: true, output: JSON.stringify({ log: '\u001B[31mred\u001B[39m' }) });
    expect(text).toBe('log: \u001B[31mred\u001B[39m');
    expect(text).not.toContain('\\u001b');
  });
});

describe('readableContent', () => {
  it('turns JSON text into readable lines', () => {
    expect(readableContent('{"messageId":"m","to":"p","state":"consumed"}')).toBe('Message consumed · to p');
  });

  it('leaves text that is not a JSON object or list alone', () => {
    expect(readableContent('plain words')).toBeNull();
    expect(readableContent('{"broken')).toBeNull();
    expect(readableContent('42')).toBeNull();
    expect(readableContent('')).toBeNull();
  });
});
