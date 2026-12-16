/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import {
  AgentUI,
  assembleFullScreenMessages,
  buildFullScreenDetailsIds,
  buildFullScreenHistory,
  buildFullScreenTail,
  createInitialUIState,
  type ChatHistoryItem,
  type FullScreenTailInput,
} from '../../../src/ui/ink/AgentUI.js';
import { FullScreenTranscript, type FullScreenMessage } from '../../../src/ui/ink/fullScreenTranscript.js';
import { getLiveCommandViews, type LiveCommandEntry, type ToolOutputItem } from '../../../src/ui/ink/ToolOutput.js';
import { I18nProvider } from '../../../src/ui/i18n/index.js';
import { ThemeProvider } from '../../../src/ui/theme/ThemeContext.js';
import type { ChatLogMessage } from '../../../src/session/chatLog.js';
import type { ComputerUseStep } from '../../../src/computer/computerUseOutput.js';

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/**
 * Exact reference copy of the original monolithic `fullScreenMessages` computation
 * to guarantee 1:1 behavioral equivalence.
 */
function buildOriginalFullScreenMessages(params: {
  chatHistoryItems: readonly ChatHistoryItem[];
  chatIncludesToolOutput: boolean;
  toolOutputItems: readonly ToolOutputItem[];
  liveCommandItems: readonly LiveCommandEntry[];
  thinking: string | null;
  isWorking: boolean;
  streamingResponse: string | null;
  chatIncludesFinalResponse: boolean;
  finalResponse: string | null;
  computerUseSteps?: readonly ComputerUseStep[];
  notifications: readonly string[];
  expandedDetailsMessage: FullScreenMessage | undefined;
  expandableChatMessages: WeakMap<ChatLogMessage, FullScreenMessage>;
}): FullScreenMessage[] {
  const detailsIds = new Map<string, string>();
  for (const item of params.toolOutputItems) {
    if (item.type !== 'batch' && item.expandedOutput) {
      detailsIds.set(`${item.tool}\u0000${item.expandedOutput}`, item.id);
    }
  }
  const messages: FullScreenMessage[] = params.chatHistoryItems.map(({ message }) => {
    const detailsId = message.role === 'tool' && message.expandedOutput
      ? detailsIds.get(`${message.tool}\u0000${message.expandedOutput}`)
      : undefined;
    if (!detailsId) return message;
    const known = params.expandableChatMessages.get(message);
    if (known?.detailsId === detailsId) return known;
    const expandable = { ...message, detailsId };
    params.expandableChatMessages.set(message, expandable);
    return expandable;
  });
  if (!params.chatIncludesToolOutput) {
    for (const item of params.toolOutputItems) {
      messages.push(item.type === 'batch'
        ? { role: 'tool_batch', content: '', groups: item.groups, success: item.allSuccess }
        : {
            role: 'tool',
            tool: item.tool,
            content: item.output,
            success: item.success,
            ...(item.interrupted ? { interrupted: true } : {}),
            ...(item.expandedOutput ? { detailsId: item.id } : {}),
          });
    }
  }
  for (const item of params.liveCommandItems) {
    const { stdoutView, stderrView } = getLiveCommandViews(item);
    const output = [...stdoutView.lines, ...(stderrView.lines.length > 0 ? ['stderr', ...stderrView.lines] : [])];
    const hint = item.isExpanded ? 'Ctrl+O collapse' : 'Ctrl+O expand';
    messages.push({
      role: 'tool_call',
      tool: `Running ${item.command}`,
      detailsId: item.id,
      content: [hint, ...(output.length > 0 ? output : ['No output yet'])].join('\n'),
    });
  }
  if (params.thinking) messages.push({ role: 'thinking', content: params.thinking });
  if (params.isWorking && params.streamingResponse) messages.push({ role: 'assistant', content: params.streamingResponse });
  if (!params.chatIncludesFinalResponse && !params.isWorking && params.finalResponse) messages.push({ role: 'assistant', content: params.finalResponse });
  if (params.computerUseSteps?.length) messages.push({ role: 'tool', tool: 'computer_use', content: JSON.stringify(params.computerUseSteps) });
  for (const notification of params.notifications) messages.push({ role: 'notification', content: notification });
  if (params.expandedDetailsMessage) {
    const index = messages.map((message) => message.detailsId).lastIndexOf(params.expandedDetailsMessage.detailsId);
    if (index >= 0) messages[index] = params.expandedDetailsMessage;
    else messages.push(params.expandedDetailsMessage);
  }
  return messages;
}

function toChatHistoryItems(messages: ChatLogMessage[], epoch = 0): ChatHistoryItem[] {
  return messages.map((message, index) => ({
    index,
    key: `${epoch}:${index}`,
    message,
  }));
}

function runLayeredPipeline(params: {
  chatHistoryItems: readonly ChatHistoryItem[];
  chatIncludesToolOutput: boolean;
  toolOutputItems: readonly ToolOutputItem[];
  tailInput: FullScreenTailInput;
  expandedDetailsMessage: FullScreenMessage | undefined;
  expandableChatMessages: WeakMap<ChatLogMessage, FullScreenMessage>;
}): FullScreenMessage[] {
  const detailsIds = buildFullScreenDetailsIds(params.toolOutputItems);
  const history = buildFullScreenHistory({
    chatHistoryItems: params.chatHistoryItems,
    chatIncludesToolOutput: params.chatIncludesToolOutput,
    toolOutputItems: params.toolOutputItems,
    detailsIds,
    expandableChatMessages: params.expandableChatMessages,
  });
  const tail = buildFullScreenTail(params.tailInput);
  return assembleFullScreenMessages(history, tail, params.expandedDetailsMessage);
}

afterEach(() => {
  cleanup();
});

describe('fullScreenMessages layered helpers', () => {
  it('matches original monolithic ordering across history, fallback tool outputs, live commands, thinking, streaming, final answer, computer use, and notifications', () => {
    const toolOutputItems: ToolOutputItem[] = [
      {
        id: 'tool-1',
        tool: 'run_command',
        success: true,
        output: 'ok summary',
        expandedOutput: 'full stdout line 1\nfull stdout line 2',
        timestamp: 1,
      },
      {
        id: 'tool-2',
        tool: 'run_command',
        success: false,
        interrupted: true,
        output: 'interrupted',
        timestamp: 2,
      },
      {
        id: 'batch-1',
        type: 'batch',
        groups: [{ tool: 'read_file', count: 2, targets: ['a.ts', 'b.ts'] }],
        allSuccess: true,
        timestamp: 3,
      },
    ];
    const liveCommandItems: LiveCommandEntry[] = [
      {
        id: 'live-1',
        command: 'bun test',
        stdout: 'pass 1\npass 2',
        stderr: 'warn 1',
        startedAt: 10,
        isExpanded: false,
      },
      {
        id: 'live-2',
        command: 'bun build',
        stdout: '',
        stderr: '',
        startedAt: 11,
        isExpanded: true,
      },
    ];
    const computerUseSteps: ComputerUseStep[] = [
      { id: 'step-1', label: 'Opening browser', status: 'done' },
      { id: 'step-2', label: 'Clicking submit', status: 'running' },
    ];
    const notifications = ['Background sync finished', 'New update available'];

    const scenarios: Array<{
      name: string;
      chatMessages: ChatLogMessage[];
      chatIncludesToolOutput: boolean;
      isWorking: boolean;
      streamingResponse: string | null;
      chatIncludesFinalResponse: boolean;
      finalResponse: string | null;
      thinking: string | null;
      expandedDetailsMessage?: FullScreenMessage;
    }> = [
      {
        name: 'active turn with chat tool outputs, live commands, thinking, streaming, computer use, and notifications',
        chatMessages: [
          { role: 'user', content: 'Run tests' },
          {
            role: 'tool',
            tool: 'run_command',
            content: 'ok summary',
            success: true,
            expandedOutput: 'full stdout line 1\nfull stdout line 2',
          },
        ],
        chatIncludesToolOutput: true,
        isWorking: true,
        streamingResponse: 'Partial streaming answer...',
        chatIncludesFinalResponse: false,
        finalResponse: 'Ignored while working',
        thinking: 'Checking test results',
      },
      {
        name: 'completed turn with !chatIncludesToolOutput fallback and finalResponse not in chat',
        chatMessages: [{ role: 'user', content: 'Build project' }],
        chatIncludesToolOutput: false,
        isWorking: false,
        streamingResponse: 'Ignored when not working',
        chatIncludesFinalResponse: false,
        finalResponse: 'Final standalone answer',
        thinking: null,
      },
      {
        name: 'completed turn with finalResponse already included in chat',
        chatMessages: [
          { role: 'user', content: 'Build project' },
          { role: 'assistant', content: 'Final answer already in chat' },
        ],
        chatIncludesToolOutput: false,
        isWorking: false,
        streamingResponse: null,
        chatIncludesFinalResponse: true,
        finalResponse: 'Final answer already in chat',
        thinking: null,
      },
    ];

    for (const scenario of scenarios) {
      const chatHistoryItems = toChatHistoryItems(scenario.chatMessages);
      const original = buildOriginalFullScreenMessages({
        chatHistoryItems,
        chatIncludesToolOutput: scenario.chatIncludesToolOutput,
        toolOutputItems,
        liveCommandItems,
        thinking: scenario.thinking,
        isWorking: scenario.isWorking,
        streamingResponse: scenario.streamingResponse,
        chatIncludesFinalResponse: scenario.chatIncludesFinalResponse,
        finalResponse: scenario.finalResponse,
        computerUseSteps,
        notifications,
        expandedDetailsMessage: scenario.expandedDetailsMessage,
        expandableChatMessages: new WeakMap(),
      });
      const layered = runLayeredPipeline({
        chatHistoryItems,
        chatIncludesToolOutput: scenario.chatIncludesToolOutput,
        toolOutputItems,
        tailInput: {
          liveCommandItems,
          thinking: scenario.thinking,
          isWorking: scenario.isWorking,
          streamingResponse: scenario.streamingResponse,
          chatIncludesFinalResponse: scenario.chatIncludesFinalResponse,
          finalResponse: scenario.finalResponse,
          computerUseSteps,
          notifications,
        },
        expandedDetailsMessage: scenario.expandedDetailsMessage,
        expandableChatMessages: new WeakMap(),
      });

      expect(layered, scenario.name).toEqual(original);
    }
  });

  it('resolves duplicate tool output (tool, expandedOutput) to later id and replaces LAST matching entry in-place on expand', () => {
    const sharedExpandedOutput = 'identical full output\nline 2';
    const toolOutputItems: ToolOutputItem[] = [
      {
        id: 'dup-1',
        tool: 'run_command',
        success: true,
        output: 'first run summary',
        expandedOutput: sharedExpandedOutput,
        timestamp: 1,
      },
      {
        id: 'dup-2',
        tool: 'run_command',
        success: true,
        output: 'second run summary',
        expandedOutput: sharedExpandedOutput,
        timestamp: 2,
      },
    ];

    const detailsIds = buildFullScreenDetailsIds(toolOutputItems);
    expect(detailsIds.get(`run_command\u0000${sharedExpandedOutput}`)).toBe('dup-2');

    const chatMessages: ChatLogMessage[] = [
      { role: 'user', content: 'first' },
      {
        role: 'tool',
        tool: 'run_command',
        content: 'first run summary',
        success: true,
        expandedOutput: sharedExpandedOutput,
      },
      { role: 'assistant', content: 'between runs' },
      {
        role: 'tool',
        tool: 'run_command',
        content: 'second run summary',
        success: true,
        expandedOutput: sharedExpandedOutput,
      },
      { role: 'assistant', content: 'after second run' },
    ];
    const chatHistoryItems = toChatHistoryItems(chatMessages);
    const cache = new WeakMap<ChatLogMessage, FullScreenMessage>();

    const history = buildFullScreenHistory({
      chatHistoryItems,
      chatIncludesToolOutput: true,
      toolOutputItems,
      detailsIds,
      expandableChatMessages: cache,
    });

    // Both chat tool entries resolve to the later id 'dup-2', and detailsIndexById points to the LAST index (3).
    expect(history.messages[1]?.detailsId).toBe('dup-2');
    expect(history.messages[3]?.detailsId).toBe('dup-2');
    expect(history.detailsIndexById.get('dup-2')).toBe(3);

    const expandedDetailsMessage: FullScreenMessage = {
      role: 'tool',
      tool: 'run_command',
      success: true,
      detailsId: 'dup-2',
      expanded: true,
      content: sharedExpandedOutput,
    };

    const assembled = assembleFullScreenMessages(history, [], expandedDetailsMessage);
    expect(assembled).toHaveLength(5);
    expect(assembled[0]).toBe(history.messages[0]);
    expect(assembled[1]).toBe(history.messages[1]);
    expect(assembled[2]).toBe(history.messages[2]);
    expect(assembled[3]).toBe(expandedDetailsMessage);
    expect(assembled[4]).toBe(history.messages[4]);

    // Falls back to appending when detailsId is not present in history or tail.
    const orphanExpanded: FullScreenMessage = {
      role: 'tool',
      tool: 'run_command',
      success: true,
      detailsId: 'missing-id',
      expanded: true,
      content: 'orphan details',
    };
    const assembledOrphan = assembleFullScreenMessages(history, [], orphanExpanded);
    expect(assembledOrphan).toHaveLength(6);
    expect(assembledOrphan[5]).toBe(orphanExpanded);

    // If tail also contains a matching detailsId, replacing scans tail backwards first (matching lastIndexOf).
    const tailWithSameId: FullScreenMessage[] = [
      { role: 'tool_call', tool: 'Running cmd', detailsId: 'dup-2', content: 'Ctrl+O expand\nline' },
      { role: 'notification', content: 'after live' },
    ];
    const assembledTailMatch = assembleFullScreenMessages(history, tailWithSameId, expandedDetailsMessage);
    expect(assembledTailMatch).toHaveLength(7);
    expect(assembledTailMatch[3]).toBe(history.messages[3]);
    expect(assembledTailMatch[5]).toBe(expandedDetailsMessage);
    expect(assembledTailMatch[6]).toBe(tailWithSameId[1]);
  });

  it('preserves history reference identity across streaming updates on a 1,000-message session and returns history directly when idle', () => {
    const chatMessages: ChatLogMessage[] = [];
    for (let i = 0; i < 1000; i++) {
      if (i % 3 === 0) {
        chatMessages.push({ role: 'user', content: `Prompt ${i}` });
      } else if (i % 3 === 1) {
        chatMessages.push({
          role: 'tool',
          tool: 'read_file',
          content: `Read file ${i}`,
          success: true,
          expandedOutput: `expanded content ${i}`,
        });
      } else {
        chatMessages.push({ role: 'assistant', content: `Response ${i}` });
      }
    }
    const toolOutputItems: ToolOutputItem[] = [
      {
        id: 'tool-last',
        tool: 'read_file',
        success: true,
        output: 'Read file 997',
        expandedOutput: 'expanded content 997',
        timestamp: 997,
      },
    ];
    const chatHistoryItems = toChatHistoryItems(chatMessages);
    const cache = new WeakMap<ChatLogMessage, FullScreenMessage>();
    const detailsIds = buildFullScreenDetailsIds(toolOutputItems);
    const history = buildFullScreenHistory({
      chatHistoryItems,
      chatIncludesToolOutput: true,
      toolOutputItems,
      detailsIds,
      expandableChatMessages: cache,
    });

    // Idle frame: zero copy — returns history.messages directly.
    const idleMessages = assembleFullScreenMessages(history, [], undefined);
    expect(idleMessages).toBe(history.messages);

    // Simulate 50 streaming frames changing thinking, streamingResponse, and liveCommandItems
    // while history stays untouched.
    for (let frame = 0; frame < 50; frame++) {
      const tail = buildFullScreenTail({
        liveCommandItems: [
          {
            id: 'live-stream',
            command: 'vitest run',
            stdout: `running test ${frame}`,
            stderr: '',
            startedAt: 1000,
            isExpanded: false,
          },
        ],
        thinking: `Thinking step ${frame}`,
        isWorking: true,
        streamingResponse: `Streaming token chunk ${frame}`,
        chatIncludesFinalResponse: false,
        finalResponse: null,
        notifications: [],
      });
      const assembled = assembleFullScreenMessages(history, tail, undefined);
      expect(assembled).toHaveLength(1003);
      // Every history message preserves exact object identity (keeping transcript format cache warm).
      for (let i = 0; i < history.messages.length; i++) {
        expect(assembled[i]).toBe(history.messages[i]);
      }
      expect(assembled[1000]?.role).toBe('tool_call');
      expect(assembled[1001]).toEqual({ role: 'thinking', content: `Thinking step ${frame}` });
      expect(assembled[1002]).toEqual({ role: 'assistant', content: `Streaming token chunk ${frame}` });
    }
  });
});

describe('AgentUI full-screen interactive Ctrl+O and scrolling', () => {
  it('toggles Ctrl+O expanded tool details in-place and preserves scroll navigation in full-screen transcript', async () => {
    const transcript = new FullScreenTranscript();
    const onToggleToolOutputExpanded = vi.fn();

    const chatMessages: ChatLogMessage[] = [];
    for (let i = 1; i <= 20; i++) {
      chatMessages.push({ role: 'user', content: `History prompt ${i}` });
      chatMessages.push({ role: 'assistant', content: `History reply ${i}` });
    }
    const expandedBody = 'DETAILED_EXPANDED_MARKER_LINE_1\nDETAILED_EXPANDED_MARKER_LINE_2';
    chatMessages.push({
      role: 'tool',
      tool: 'run_command',
      content: 'SUMMARY_MARKER_LINE',
      success: true,
      expandedOutput: expandedBody,
    });
    chatMessages.push({ role: 'assistant', content: 'AFTER_TOOL_MARKER' });

    const baseState = {
      ...createInitialUIState(),
      chatMessages,
      toolOutputs: [
        {
          id: 'cmd-expand-1',
          tool: 'run_command',
          success: true,
          output: 'SUMMARY_MARKER_LINE',
          expandedOutput: expandedBody,
          timestamp: 100,
        },
      ],
      notifications: ['NOTIFICATION_MARKER'],
    };

    const renderElement = (expandedToolOutputId?: string) => React.createElement(
      I18nProvider,
      null,
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(AgentUI, {
          state: { ...baseState, expandedToolOutputId },
          fullScreenTranscript: transcript,
          onToggleToolOutputExpanded,
          onInstruction: () => {},
          onEscape: () => {},
          onCtrlC: () => {},
        }),
      ),
    );

    const { lastFrame, stdin, rerender } = render(renderElement(undefined));
    const initialScreen = stripAnsi(lastFrame() ?? '');
    expect(initialScreen).toContain('SUMMARY_MARKER_LINE');
    expect(initialScreen).toContain('AFTER_TOOL_MARKER');
    expect(initialScreen).toContain('NOTIFICATION_MARKER');
    expect(initialScreen).not.toContain('DETAILED_EXPANDED_MARKER_LINE_1');

    // Press Ctrl+O to trigger expansion callback.
    stdin.write('\x0f');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(onToggleToolOutputExpanded).toHaveBeenCalledTimes(1);

    // Re-render with expandedToolOutputId set: details replace the summary in-place,
    // keeping AFTER_TOOL_MARKER and NOTIFICATION_MARKER in order below it.
    rerender(renderElement('cmd-expand-1'));
    const expandedScreen = stripAnsi(lastFrame() ?? '');
    expect(expandedScreen).toContain('DETAILED_EXPANDED_MARKER_LINE_1');
    expect(expandedScreen).toContain('AFTER_TOOL_MARKER');
    expect(expandedScreen).toContain('NOTIFICATION_MARKER');
    expect(expandedScreen.indexOf('DETAILED_EXPANDED_MARKER_LINE_1'))
      .toBeLessThan(expandedScreen.indexOf('AFTER_TOOL_MARKER'));
    expect(expandedScreen.indexOf('AFTER_TOOL_MARKER'))
      .toBeLessThan(expandedScreen.indexOf('NOTIFICATION_MARKER'));

    // Scroll up into history via PageUp key and verify reading-history state.
    stdin.write('\x1b[5~');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(transcript.isReadingHistory).toBe(true);

    // Collapse back to summary while still scrolled/idle.
    rerender(renderElement(undefined));
    const collapsedScreen = stripAnsi(lastFrame() ?? '');
    expect(collapsedScreen).not.toContain('DETAILED_EXPANDED_MARKER_LINE_1');
  });
});
