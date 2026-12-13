import { describe, expect, it } from 'vitest';
import path from 'node:path';
import chalk from 'chalk';
import { ActionExecutor } from '../../src/core/actionExecutor.js';
import { FileActionManager } from '../../src/actions/filesystem.js';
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

  it('strips OSC 8 hyperlinks and non-SGR CSI sequences', () => {
    const hyperlink = `\u001B]8;;https://example.com\u0007link\u001B]8;;\u0007`;
    const observation = formatToolObservation({
      success: true,
      output: [
        hyperlink,
        `${ESC}>0qhi`,
        `${ESC}38:2::255:0:0mred${ESC}0m`,
      ].join('\n'),
    } as never);

    expect(observation).toBe('link\nhi\nred');
  });

  it('trims padding before a carriage return', () => {
    expect(stripTerminalStyling(`${ESC}32mhi   \r\nbye${ESC}39m`)).toBe('hi\r\nbye');
  });
});

describe('diff previews in a colourless terminal', () => {
  it('does not pad the lines the model has to read past', () => {
    const originalLevel = chalk.level;
    chalk.level = 0;
    try {
      const actions = new ActionExecutor({
        runtime: { workspaceRoot: process.cwd(), config: { configPath: '' }, options: { yes: true } },
        files: new FileActionManager(process.cwd()),
        resolveWorkspacePath: (file: string) => path.resolve(process.cwd(), file),
        confirmDangerousAction: async () => true,
      } as never);
      const preview = (actions as unknown as {
        formatDiffPreview(oldContent: string, newContent: string, filePath?: string): string;
      }).formatDiffPreview(
        'const total = a;\nconst other = 1;\n',
        'const total = a + b;\nconst other = 1;\n',
        'example.ts'
      );

      expect(preview).not.toContain('\u001B');
      expect(preview.split('\n').every((line) => line === line.trimEnd())).toBe(true);
      expect(formatToolObservation({ success: true, output: preview } as never)).toBe(preview);
    } finally {
      chalk.level = originalLevel;
    }
  });
});
