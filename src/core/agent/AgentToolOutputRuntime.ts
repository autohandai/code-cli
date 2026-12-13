import type { SessionMessage } from '../../session/types.js';
import type { ToolExecutionResult, ToolOutputChunk } from '../../types.js';

export interface AgentToolOutputRuntimeHost {
  sessionManager: {
    getCurrentSession(): {
      append(message: SessionMessage): Promise<void>;
      appendTransient(message: SessionMessage): Promise<void>;
    } | null;
  };
  toolOutputQueue: Promise<void>;
  queueToolMessageChunk(
    name: string,
    content: string,
    toolCallId: string,
    stream?: 'stdout' | 'stderr'
  ): void;
}

export function handleAgentToolOutput(
  host: AgentToolOutputRuntimeHost,
  chunk: ToolOutputChunk
): void {
  if (process.env.AUTOHAND_STREAM_TOOL_OUTPUT !== '1') {
    return;
  }
  // Commands supply one bounded final observation; live chunks remain terminal-only.
  if (chunk.tool === 'run_command' || chunk.tool === 'shell') return;
  if (!chunk.toolCallId || !chunk.data) {
    return;
  }
  host.queueToolMessageChunk(chunk.tool, chunk.data, chunk.toolCallId, chunk.stream);
}

export function queueAgentToolMessageChunk(
  host: AgentToolOutputRuntimeHost,
  name: string,
  content: string,
  toolCallId: string,
  stream?: 'stdout' | 'stderr'
): void {
  if (name === 'run_command' || name === 'shell') return;
  const session = host.sessionManager.getCurrentSession();
  if (!session) return;

  const message: SessionMessage = {
    role: 'tool',
    content,
    name,
    timestamp: new Date().toISOString(),
    tool_call_id: toolCallId,
    _meta: stream ? { stream } : undefined,
  };

  host.toolOutputQueue = host.toolOutputQueue
    .catch(() => undefined)
    .then(() => session.appendTransient(message));
}

export async function saveAgentToolMessage(
  host: AgentToolOutputRuntimeHost,
  name: string,
  content: string,
  toolCallId?: string
): Promise<void> {
  const session = host.sessionManager.getCurrentSession();
  if (!session) return;

  await host.toolOutputQueue.catch(() => undefined);

  const message: SessionMessage = {
    role: 'tool',
    content,
    name,
    timestamp: new Date().toISOString(),
    tool_call_id: toolCallId,
  };
  await session.append(message);
}

// Terminal styling is for the person watching, never for the model. An edit's
// diff preview wraps nearly every token in truecolor escapes and pads each
// line to the terminal width, so 42-46% of a tool result's characters were
// escapes the model had to read past (issue #784).
const ANSI_ESCAPE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;

export function stripTerminalStyling(text: string): string {
  if (!text.includes('\u001B[')) {
    return text;
  }
  return text
    .replace(ANSI_ESCAPE, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
}

export function formatToolObservation(result: ToolExecutionResult): string {
  let text: string;
  if (result.modelOutput !== undefined) {
    text = result.modelOutput;
  } else if (result.success) {
    text = result.output ?? '(no output)';
  } else if (!result.output) {
    text = result.error ?? 'Tool failed without error message';
  } else if (!result.error || result.output.includes(result.error)) {
    text = result.output;
  } else {
    text = `${result.error}\n${result.output}`;
  }
  return stripTerminalStyling(text);
}
