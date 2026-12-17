import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamingResponsePreview } from '../../../src/core/agent/StreamingResponsePreview.js';

describe('StreamingResponsePreview', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams inline <think> reasoning live and transitions to prose after </think>', () => {
    vi.useFakeTimers();
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    preview.onDelta({ type: 'content', text: '  <' });
    preview.onDelta({ type: 'content', text: 'thi' });
    preview.onDelta({ type: 'content', text: 'nk>Checking ' });
    expect(frames).toEqual(['Thinking: Checking ']);

    preview.onDelta({ type: 'content', text: 'files...' });
    vi.advanceTimersByTime(80);
    expect(frames.at(-1)).toBe('Thinking: Checking files...');

    // Partial closing tag must not leak into reasoning preview
    preview.onDelta({ type: 'content', text: ' done</thi' });
    vi.advanceTimersByTime(80);
    expect(frames.at(-1)).toBe('Thinking: Checking files... done');

    preview.onDelta({ type: 'content', text: 'nk>\n\nHere is the answer.' });
    vi.advanceTimersByTime(80);
    expect(frames.at(-1)).toBe('Here is the answer.');

    preview.settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('streams <thinking> blocks and preserves literal < inside reasoning', () => {
    vi.useFakeTimers();
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    preview.onDelta({ type: 'content', text: '<thinking>Check a <' });
    expect(frames).toEqual(['Thinking: Check a ']);

    preview.onDelta({ type: 'content', text: ' b</thinking>Result: true' });
    preview.settle();
    expect(frames.at(-1)).toBe('Result: true');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('streams explicit reasoning deltas live and switches to prose when content arrives', () => {
    vi.useFakeTimers();
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    preview.onDelta({ type: 'reasoning', text: 'Inspecting state' });
    expect(frames).toEqual(['Thinking: Inspecting state']);

    preview.onDelta({ type: 'reasoning', text: ' and config.' });
    vi.advanceTimersByTime(80);
    expect(frames.at(-1)).toBe('Thinking: Inspecting state and config.');

    preview.onDelta({ type: 'content', text: 'All checks passed.' });
    vi.advanceTimersByTime(80);
    expect(frames.at(-1)).toBe('All checks passed.');

    preview.dispose();
    expect(frames.at(-1)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps raw XML tool-call tags and JSON protocol payloads hidden', () => {
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    preview.onDelta({ type: 'content', text: '<tool_call>{"name":"read_file"}</tool_call>' });
    preview.settle();
    expect(frames).toEqual([]);

    const frames2: Array<string | null> = [];
    const preview2 = new StreamingResponsePreview((text) => frames2.push(text));
    preview2.onDelta({ type: 'content', text: '<function_calls><invoke name="read_file"/></function_calls>' });
    preview2.settle();
    expect(frames2).toEqual([]);

    const frames3: Array<string | null> = [];
    const preview3 = new StreamingResponsePreview((text) => frames3.push(text));
    preview3.onDelta({ type: 'content', text: '{"thought":"secret","toolCalls":[]}' });
    preview3.settle();
    expect(frames3).toEqual([]);
  });

  it('hides XML tool calls that follow a </think> block without erasing the reasoning preview', () => {
    vi.useFakeTimers();
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    preview.onDelta({ type: 'content', text: '<think>Need to read adapter.ts</think>\n' });
    expect(frames).toEqual(['Thinking: Need to read adapter.ts']);

    preview.onDelta({ type: 'content', text: '<tool_call>{"name":"read_file","arguments":{"path":"adapter.ts"}}</tool_call>' });
    vi.advanceTimersByTime(80);
    preview.settle();

    expect(frames).toEqual(['Thinking: Need to read adapter.ts']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('strips ANSI control sequences and keeps the Thinking prefix across >12 lines', () => {
    vi.useFakeTimers();
    const frames: Array<string | null> = [];
    const preview = new StreamingResponsePreview((text) => frames.push(text));

    const lines = Array.from({ length: 15 }, (_, i) => `\u001b[31mstep ${i + 1}\u001b[0m`).join('\n');
    preview.onDelta({ type: 'reasoning', text: lines });
    preview.settle();

    expect(frames).toHaveLength(1);
    const outputLines = frames[0]!.split('\n');
    expect(outputLines).toHaveLength(12);
    expect(outputLines[0]).toBe('Thinking: step 4');
    expect(outputLines[11]).toBe('step 15');
    expect(vi.getTimerCount()).toBe(0);
  });
});
