/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { AgentOutputEvent, LLMRequest, LLMRetryEvent } from '../../types.js';
import { stripAnsiCodes } from '../../ui/displayUtils.js';

type DeltaHandler = NonNullable<LLMRequest['onDelta']>;

/**
 * Decides whether streamed content is prose meant for the user or a structured
 * protocol payload (legacy JSON tool calls, XML tool tags) that must never be
 * shown as text. Leading whitespace is held back until the first visible
 * character settles the question.
 */
class StreamedContentGate {
  private pending = '';
  private mode: 'pending' | 'text' | 'protocol' = 'pending';

  /** Returns the text that may be exposed for this delta; '' while undecided or in protocol mode. */
  accept(text: string): string {
    if (this.mode === 'protocol') return '';
    if (this.mode === 'text') return text;
    this.pending += text;
    const first = this.pending.trimStart()[0];
    if (!first) return '';
    this.mode = '{[<'.includes(first) ? 'protocol' : 'text';
    const exposed = this.mode === 'text' ? this.pending : '';
    this.pending = '';
    return exposed;
  }
}

function safePreviewText(text: string): string {
  return stripAnsiCodes(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

/** Public prose accompanying a tool call follows the same gate as its streamed preview. */
export function toolCallCommentary(content: string): string {
  return safePreviewText(new StreamedContentGate().accept(content)).trim();
}

/**
 * Text delivered to a consumer across request attempts. A provider retry
 * re-streams the reply from the start, so only the part beyond what the
 * interrupted attempt already delivered is handed out again.
 */
class DeliveredText {
  private attempt = '';
  private delivered = '';

  push(text: string): string {
    this.attempt += text;
    const fresh = this.attempt.slice(this.delivered.length);
    this.delivered += fresh;
    return fresh;
  }

  restart(): void {
    this.attempt = '';
  }

  covers(text: string): boolean {
    return this.delivered.length > 0 && this.delivered.trim() === text.trim();
  }
}

/** Runs every present delta handler in order; undefined when there is nothing to run. */
export function combineDeltaHandlers(...handlers: Array<DeltaHandler | undefined>): DeltaHandler | undefined {
  const present = handlers.filter((handler): handler is DeltaHandler => handler !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return (delta) => {
    for (const handler of present) handler(delta);
  };
}

/**
 * Forwards streamed model output to the agent's output listener as
 * `message_delta` / `thought_delta` events so protocol hosts (ACP, RPC) can
 * show the reply while it is still being generated. Structured protocol
 * payloads never leave as message text.
 */
export class StreamedOutputRelay {
  private gate = new StreamedContentGate();
  private readonly content = new DeliveredText();
  private readonly thought = new DeliveredText();

  constructor(private readonly emit: (event: AgentOutputEvent) => void) {}

  readonly onDelta: DeltaHandler = (delta) => {
    if (delta.type === 'reasoning') {
      const thought = this.thought.push(delta.text);
      if (thought) this.emit({ type: 'thought_delta', thought });
      return;
    }
    const content = this.content.push(this.gate.accept(delta.text));
    if (content) this.emit({ type: 'message_delta', content });
  };

  readonly onRetry = (event: LLMRetryEvent): void => {
    if (event.phase !== 'retrying') return;
    this.gate = new StreamedContentGate();
    this.content.restart();
    this.thought.restart();
  };

  /** Whether the final reply text reached listeners in full through deltas. */
  hasStreamedContent(response: string): boolean {
    return this.content.covers(response);
  }

  /** Whether the final thought text reached listeners in full through deltas. */
  hasStreamedThought(thought: string): boolean {
    return this.thought.covers(thought);
  }
}

const THINK_OPEN_TAGS = ['<think>', '<thinking>'] as const;
type ThinkOpenTag = (typeof THINK_OPEN_TAGS)[number];

interface ParsedPreviewDelta {
  reasoning?: string;
  content?: string;
}

/**
 * Splits streamed content into live reasoning (`<think>` / `<thinking>` blocks)
 * and user-facing prose while keeping structured protocol payloads (JSON tool
 * envelopes, `[TOOL_CALL]`, `<tool_call>`, `<function_calls>`, etc.) hidden.
 */
class PreviewContentParser {
  private pending = '';
  private closePending = '';
  private closeTag = '';
  private hadThinking = false;
  private mode: 'leading' | 'thinking' | 'text' | 'protocol' = 'leading';

  accept(text: string): ParsedPreviewDelta {
    if (!text || this.mode === 'protocol') return {};
    if (this.mode === 'text') return { content: text };
    if (this.mode === 'thinking') return this.acceptThinking(text);
    return this.acceptLeading(text);
  }

  flushPending(): ParsedPreviewDelta {
    if (this.mode !== 'thinking' || !this.closePending) return {};
    const remaining = this.closePending;
    this.closePending = '';
    return { reasoning: remaining };
  }

  private acceptLeading(text: string): ParsedPreviewDelta {
    this.pending += text;
    const trimmed = this.pending.trimStart();
    if (!trimmed) return {};

    const first = trimmed[0];
    if (first === '{' || first === '[') {
      this.mode = 'protocol';
      this.pending = '';
      return {};
    }

    if (first === '<') {
      const lower = trimmed.toLowerCase();
      const matchedOpen = THINK_OPEN_TAGS.find((tag) => lower.startsWith(tag));
      if (matchedOpen) {
        this.mode = 'thinking';
        this.closeTag = this.closingTagFor(matchedOpen);
        const rest = trimmed.slice(matchedOpen.length);
        this.pending = '';
        return rest ? this.acceptThinking(rest) : {};
      }
      if (THINK_OPEN_TAGS.some((tag) => tag.startsWith(lower))) {
        return {};
      }
      this.mode = 'protocol';
      this.pending = '';
      return {};
    }

    this.mode = 'text';
    const exposed = this.hadThinking ? trimmed : this.pending;
    this.pending = '';
    return { content: exposed };
  }

  private acceptThinking(text: string): ParsedPreviewDelta {
    const combined = this.closePending + text;
    this.closePending = '';

    const lower = combined.toLowerCase();
    const closeIdx = lower.indexOf(this.closeTag);
    if (closeIdx !== -1) {
      const thoughtPart = combined.slice(0, closeIdx);
      const afterClose = combined.slice(closeIdx + this.closeTag.length);
      this.mode = 'leading';
      this.hadThinking = true;
      this.closeTag = '';
      const after = afterClose ? this.acceptLeading(afterClose) : {};
      return {
        ...(thoughtPart || after.reasoning ? { reasoning: `${thoughtPart}${after.reasoning ?? ''}` } : {}),
        ...(after.content ? { content: after.content } : {}),
      };
    }

    const maxTail = Math.min(combined.length, this.closeTag.length - 1);
    let tailLen = 0;
    for (let len = maxTail; len >= 1; len--) {
      if (this.closeTag.startsWith(lower.slice(-len))) {
        tailLen = len;
        break;
      }
    }
    this.closePending = tailLen > 0 ? combined.slice(-tailLen) : '';
    const thoughtPart = tailLen > 0 ? combined.slice(0, -tailLen) : combined;
    return thoughtPart ? { reasoning: thoughtPart } : {};
  }

  private closingTagFor(openTag: ThinkOpenTag): string {
    return openTag === '<think>' ? '</think>' : '</thinking>';
  }
}

/**
 * A transient, bounded view; the completed response remains the sole history entry. A reply that
 * arrived whole is left on screen for the turn to replace (the next streamed reply, a draft, the
 * final answer, the end of the turn): clearing it at once left nothing of it visible while its
 * tool calls and the completion review ran.
 */
export class StreamingResponsePreview {
  private readonly parser = new PreviewContentParser();
  private text = '';
  private reasoning = '';
  private rendered = false;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly render: (text: string | null) => void) {}

  readonly onDelta: DeltaHandler = (delta) => {
    if (this.disposed) return;

    let updated = false;
    if (delta.type === 'reasoning') {
      if (delta.text) {
        this.reasoning = (this.reasoning + delta.text).slice(-4096);
        updated = true;
      }
    } else if (delta.type === 'content') {
      const parsed = this.parser.accept(delta.text);
      if (parsed.reasoning) {
        this.reasoning = (this.reasoning + parsed.reasoning).slice(-4096);
        updated = true;
      }
      if (parsed.content) {
        this.text = (this.text + parsed.content).slice(-4096);
        updated = true;
      }
    }

    if (!updated || !this.formatPreview()) return;
    if (!this.rendered) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 80);
  };

  private formatPreview(): string {
    if (this.text) {
      // Do not let model output execute terminal control sequences in a live frame.
      return safePreviewText(this.text).split('\n').slice(-12).join('\n');
    }
    const safeReasoning = safePreviewText(this.reasoning).trimStart();
    if (!safeReasoning) return '';
    const lines = safeReasoning.split('\n').slice(-12);
    lines[0] = `Thinking: ${lines[0]}`;
    return lines.join('\n');
  }

  private flush(): void {
    this.timer = undefined;
    const output = this.formatPreview();
    if (!output) return;
    this.rendered = true;
    this.render(output);
  }

  /** The reply arrived whole: show its last text now and stop updating, without clearing it. */
  settle(): void {
    if (this.disposed) return;
    const pending = this.parser.flushPending();
    if (pending.reasoning) {
      this.reasoning = (this.reasoning + pending.reasoning).slice(-4096);
    }
    if (this.timer || (pending.reasoning && this.formatPreview())) {
      clearTimeout(this.timer);
      this.flush();
    }
    this.disposed = true;
  }

  /** Stop and clear the view, unless a finished reply was settled and left for the turn to replace. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.text = '';
    this.reasoning = '';
    this.render(null);
  }
}
