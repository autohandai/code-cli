import { describe, expect, it } from 'vitest';
import {
  formatToolObservation,
  stripTerminalStyling,
} from '../../src/core/agent/AgentToolOutputRuntime.js';

const ESC = '\u001B[';

describe('tool observations sent to the model', () => {
  it('strips truecolor escapes and terminal padding from a diff preview', () => {
    const styled = [
      `${ESC}38;2;120;120;120m  Added 2 lines, removed 1 line${ESC}39m`,
      `${ESC}48;2;30;50;30m${ESC}30m  14 + ${ESC}39m${ESC}49m${ESC}48;2;30;50;30m const total = a + b;                                  ${ESC}49m`,
      `${ESC}48;2;60;30;30m${ESC}37m  14 - ${ESC}39m${ESC}49m${ESC}48;2;60;30;30m const total = a;                                       ${ESC}49m`,
    ].join('\n');

    const observation = formatToolObservation({ success: true, output: styled } as never);

    expect(observation).not.toContain(ESC);
    expect(observation).toContain('Added 2 lines, removed 1 line');
    expect(observation).toContain('14 +  const total = a + b;');
    expect(observation.split('\n').every((line) => line === line.trimEnd())).toBe(true);
  });

  it('leaves plain text, including indentation and blank lines, alone', () => {
    const plain = 'function foo() {\n    return 1;\n}\n';
    expect(formatToolObservation({ success: true, output: plain } as never)).toBe(plain);
  });

  it('strips styling from a failure observation but keeps the error first', () => {
    const observation = formatToolObservation({
      success: false,
      error: 'SEARCH text not found',
      output: `${ESC}31mSEARCH text not found${ESC}39m\n${ESC}2mthe file has 3 lines${ESC}22m`,
    } as never);

    expect(observation.startsWith('SEARCH text not found')).toBe(true);
    expect(observation).not.toContain(ESC);
  });

  it('strips styling from a model-specific observation too', () => {
    const observation = formatToolObservation({
      success: true,
      output: 'terminal log',
      modelOutput: `${ESC}32mmodel${ESC}39m log`,
    } as never);
    expect(observation).toBe('model log');
  });

  it('stripTerminalStyling returns text with no escapes untouched', () => {
    const text = 'a  b\n  c';
    expect(stripTerminalStyling(text)).toBe(text);
  });
});
