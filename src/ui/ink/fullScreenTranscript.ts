/** @license Apache-2.0 */
import { formatDiffRows, formatWorkspaceChanges, isDiffOutput } from '../diffPresentation.js';
import type { Theme } from '../theme/Theme.js';
import type { Key } from 'ink';
import { isComputerUseStep } from '../../computer/computerUseOutput.js';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import type { ChatLogMessage } from '../../session/chatLog.js';
import { linkifyTerminalUrls } from '../terminalLinks.js';
import { formatAssistantMarkdown } from '../terminalMarkdown.js';
import { detailsHint, hasToolDisplayLabel, toolDisplayLabel, type DetailsHint } from '../toolLabels.js';
import { groupToolRuns, isBlockedResult, summarizeToolCalls } from '../toolCallGroups.js';

export interface FullScreenMessage extends ChatLogMessage {
  detailsId?: string;
  /** The content is the result's full details, shown in the place of its summary. */
  expanded?: boolean;
  /** A group of consecutive calls, derived at render time; `content` is its summary line. */
  calls?: FullScreenMessage[];
  groupId?: string;
}

export interface TranscriptRow {
  text: string;
  role?: ChatLogMessage['role'];
}

interface FormattedMessage {
  lines: string[];
  searchText: string;
  rowEnds: number[];
  /** What the layout depends on besides the message: its details hint, or a group's open state and hints. */
  signature: string;
  /** For a group: the details id each row opens, so a click on a call opens that call. */
  rowDetails?: (string | undefined)[];
}

interface Entry extends FormattedMessage {
  message: FullScreenMessage;
  end: number;
}

interface SearchMatch {
  index: number;
  row: number;
}

/** The footer's status, tip and completion rows come and go one or two at a time. */
const FOOTER_FLICKER_ROWS = 2;

/** A transcript cell: absolute wrapped-line index and terminal column. */
interface SelectionPoint {
  line: number;
  column: number;
}

/** Characters whose first terminal cell falls in [from, to). */
function sliceCells(text: string, from: number, to: number): string {
  let column = 0;
  let result = '';
  for (const character of text) {
    if (column >= to) break;
    if (column >= from) result += character;
    column += stringWidth(character);
  }
  return result;
}

export interface TranscriptView {
  lines: string[];
  rows: TranscriptRow[];
  following: boolean;
  newActivity: boolean;
  start: number;
  total: number;
}

const TREE_FIRST = '  ⎿ ';
const TREE_REST = '    ';

/** Lines hung under a result's name: the first behind ⎿, the rest indented to match, wrapped inside that indent. */
function treeLines(body: string[], width: number): string[] {
  const inner = Math.max(8, width - TREE_FIRST.length);
  const rows: string[] = [];
  for (const line of body) {
    for (const row of wrapAnsi(line, inner, { hard: true, trim: false }).split('\n')) {
      rows.push(`${rows.length === 0 ? TREE_FIRST : TREE_REST}${row}`);
    }
  }
  return rows;
}

/** A result's summary (completing a translated label, as in "Ran script · 2 tool calls") and the lines under it. */
function splitResult(message: FullScreenMessage): { summary: string; rest: string[] } {
  // A failure has no summary: its reason is the result.
  if (hasToolDisplayLabel(message.tool) && message.success !== false) {
    const [summary = '', ...rest] = message.content.split('\n');
    return { summary, rest };
  }
  return { summary: '', rest: message.content ? message.content.split('\n') : [] };
}

/** An open result keeps "collapse" beside its name; a closed one ends with how to open it. */
function withHint(rest: string[], hint: DetailsHint | undefined): string[] {
  const hintRow = hint ? [detailsHint(hint)] : [];
  return hint === 'collapse' ? [...hintRow, ...rest] : [...rest, ...hintRow];
}

function statusMark(message: FullScreenMessage): string {
  return message.interrupted ? '⊘' : message.success === false ? '×' : '✓';
}

/** A finished result: its status and name, then what it returned in a ⎿ tree, then how to open or close its details. */
function formatToolResult(message: FullScreenMessage, hint: DetailsHint | undefined, width: number): string[] {
  const label = toolDisplayLabel(message.tool, 'done');
  const { summary, rest } = splitResult(message);
  const header = summary ? `${statusMark(message)} ${label} · ${summary}` : `${statusMark(message)} ${label}`;
  return [...wrapAnsi(header, width, { hard: true, trim: false }).split('\n'), ...treeLines(withHint(rest, hint), width)];
}

/**
 * Consecutive calls under one summary line. Closed, each call is one ⎿ row naming what it did;
 * open, each shows what it returned. A call opened on its own shows in full either way.
 */
function formatToolGroup(group: FullScreenMessage, open: boolean, hints: readonly (DetailsHint | undefined)[], width: number): { lines: string[]; rowDetails: (string | undefined)[] } {
  const lines = wrapAnsi(group.content, width, { hard: true, trim: false }).split('\n');
  const rowDetails: (string | undefined)[] = lines.map(() => undefined);
  (group.calls ?? []).forEach((call, index) => {
    const { summary, rest } = splitResult(call);
    const [first = call.tool ?? 'Tool', ...more] = summary ? [`${toolDisplayLabel(call.tool, 'done')} · ${summary}`, ...rest] : rest;
    const mark = call.success === false || call.interrupted ? `${statusMark(call)} ` : '';
    const hint = hints[index];
    let callLines: string[];
    if (hint === 'collapse') callLines = [detailsHint(hint), `${mark}${first}`, ...more];
    else if (open) callLines = [`${mark}${first}`, ...withHint(more, hint)];
    // Closed, a call is one row; one with details says how to open them at its end.
    else callLines = [hint ? `${mark}${first}  ${detailsHint(hint)}` : `${mark}${first}`];
    const rows = treeLines(callLines, width);
    lines.push(...rows);
    rowDetails.push(...rows.map(() => call.detailsId));
  });
  return { lines: [...lines, ''], rowDetails: [...rowDetails, undefined] };
}

function formatMessage(message: FullScreenMessage, width: number, theme: Theme, hint?: DetailsHint): string[] {
  if (message.role === 'tool' && message.success !== false) {
    const diff = message.tool === 'workspace_changes' ? formatWorkspaceChanges(message.content, width, theme, Boolean(hint) && !message.expanded)
      : isDiffOutput(message.tool, message.content) ? formatDiffRows(message.content, width, theme) : null;
    if (diff) {
      const header = message.tool === 'workspace_changes' ? [] : [statusMark(message) + ' ' + toolDisplayLabel(message.tool, 'done')];
      return [...header, ...withHint(diff, hint), ''];
    }
  }
  if (message.role === 'image') return [...(message.preview?.lines ?? [message.content]), ''];
  let text = message.content;
  if (message.role === 'tool' && message.tool === 'computer_use') {
    try {
      const steps: unknown = JSON.parse(text);
      if (Array.isArray(steps) && steps.every(isComputerUseStep)) text = steps.map(step => `${step.status === 'done' ? '✓' : step.status === 'failed' ? '×' : '?'} ${step.label}${step.detail ? ` · ${step.detail}` : ''}`).join('\n');
    } catch { /* Keep the original tool error if it is not structured progress. */ }
  }
  if (message.role === 'assistant' && message.renderMarkdown !== false) text = formatAssistantMarkdown(text, { width });
  else if (message.role === 'user') text = `❯ ${text}`;
  else if (message.role === 'tool') return [...formatToolResult({ ...message, content: text }, hint, width), ''];
  else if (message.role === 'tool_call') text = hasToolDisplayLabel(message.tool)
    ? `… ${toolDisplayLabel(message.tool, 'running')} · ${text}`
    : `… ${message.tool ?? 'Tool'} ${text}`;
  else if (message.role === 'tool_batch') {
    // Parallel calls read like consecutive ones: a summary line, then each call on a ⎿ row.
    const items = (message.groups ?? []).flatMap(group => group.items);
    const summary = summarizeToolCalls(items.map(item => ({
      tool: item.tool, success: item.success,
      blocked: isBlockedResult({ role: 'tool', tool: item.tool, success: item.success, content: item.detail ?? item.label }),
    })));
    const rows = items.map(item => `${item.success ? '' : '× '}${item.label}${item.detail ? ` · ${item.detail}` : ''}`);
    return [...wrapAnsi(summary, width, { hard: true, trim: false }).split('\n'), ...items.flatMap((item, index) => item.detail && item.success && isDiffOutput(item.tool, item.detail)
      ? [...treeLines([item.label], width), ...formatDiffRows(item.detail, width, theme)]
      : treeLines([rows[index]!], width)), ''];
  }
  else if (message.role === 'thinking') text = `Thinking · ${text}`;
  if (message.role !== 'user') {
    text = linkifyTerminalUrls(text);
  }
  const lines = [...wrapAnsi(text, width, { hard: true, trim: false }).split('\n'), ''];
  return message.role === 'user' ? ['', ...lines] : lines;
}

export class FullScreenTranscript {
  searchQuery: string | null = null;
  searchMatched = true;
  private entries: Entry[] = [];
  private cache = new WeakMap<ChatLogMessage, FormattedMessage>();
  private width = 0;
  private theme?: Theme;
  private offset = 0;
  private following = true;
  private newActivity = false;
  private lastQuery = '';
  private lastMatch = -1;
  private height = 1;
  private detailsId: string | undefined;
  /** Where the reader was before details opened; closing them puts the view back. */
  private beforeDetails: { offset: number; following: boolean; tailGap: number; tailTotal: number; tailHeight: number } | null = null;
  private viewStart = 0;
  /**
   * Blank rows kept below the transcript while it follows the tail. A running turn swaps
   * transient rows for final ones (a streamed preview for its tool call, a live command block for
   * its result, the status row for the completion row) and removes them a frame before it adds
   * the replacement. A tail that tracked the shorter transcript dragged history down and back up.
   * Instead the vacated rows stay blank, and new output or a taller footer uses them up first.
   */
  private tailGap = 0;
  private tailTotal = 0;
  private tailHeight = Number.POSITIVE_INFINITY;
  private selection: { anchor: SelectionPoint; focus: SelectionPoint } | null = null;
  /** Set after a drag copied text; the frame shows it until the next selection. */
  copiedSelection = false;
  /** Groups of consecutive calls, kept so an unchanged group keeps its layout. */
  private groups = new Map<string, FullScreenMessage>();
  private openGroups = new Set<string>();
  private lastMessages: readonly FullScreenMessage[] = [];

  /** Opens or closes a group of calls when the row is its summary line. */
  toggleGroupAt(viewRow: number): boolean {
    if (viewRow < 0 || viewRow >= this.height) return false;
    const located = this.locate(this.viewStart + viewRow);
    const groupId = located?.entry.message.groupId;
    if (!located || groupId === undefined || located.row !== 0) return false;
    if (!this.openGroups.delete(groupId)) this.openGroups.add(groupId);
    if (this.theme) this.update(this.lastMessages, this.width, this.theme);
    return true;
  }

  /** The entry showing a result: its own, or the group it was gathered into. */
  private entryIndexFor(detailsId: string | undefined): number {
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const message = this.entries[index]!.message;
      if (message.detailsId === detailsId || (detailsId !== undefined && message.calls?.some(call => call.detailsId === detailsId))) return index;
    }
    return -1;
  }

  focusDetails(id: string | undefined): void {
    if (id === this.detailsId) return;
    const closedId = this.detailsId;
    this.detailsId = id;
    if (!id) {
      this.restoreViewBeforeDetails(closedId);
      return;
    }
    if (closedId === undefined) this.beforeDetails = {
      offset: this.viewStart, following: this.following,
      tailGap: this.tailGap, tailTotal: this.tailTotal, tailHeight: this.tailHeight,
    };
    this.following = false;
    let index = this.entryIndexFor(id);
    if (index < 0) index = this.entries.length - 1;
    const start = this.entries[index - 1]?.end ?? 0;
    // Every entry ends in a blank separator row, which need not be on screen.
    const end = (this.entries[index]?.end ?? 1) - 1;
    // The header stays on its row; the view moves only as far as the details need to be seen, and
    // never past their first row.
    this.offset = Math.min(start, Math.max(this.viewStart, end - this.height));
  }

  /**
   * Closing details puts the view back where it was when they opened, as long as the result is
   * on screen there. Details opened from the keyboard for a result that was out of view, or a
   * view measured at another width, return to the latest output.
   */
  private restoreViewBeforeDetails(closedId: string | undefined): void {
    const before = this.beforeDetails;
    this.beforeDetails = null;
    const index = this.entryIndexFor(closedId);
    const start = this.entries[index - 1]?.end ?? 0;
    if (!before || index < 0 || (!before.following && (start < before.offset || start >= before.offset + this.height))) {
      this.follow();
      return;
    }
    this.following = before.following;
    this.offset = before.offset;
    if (!before.following) return;
    this.newActivity = false;
    this.tailGap = before.tailGap;
    this.tailTotal = before.tailTotal;
    this.tailHeight = before.tailHeight;
  }

  invalidate(): void {
    this.width = 0;
  }

  handleKey(input: string, key: Pick<Key, 'ctrl' | 'escape' | 'return' | 'backspace' | 'delete' | 'pageUp' | 'pageDown' | 'meta' | 'end' | 'home' | 'shift'>): boolean {
    if (key.ctrl && input === 'f') {
      this.searchQuery = '';
      this.searchMatched = true;
      return true;
    }
    if (this.searchQuery !== null) {
      if (key.escape || (key.ctrl && input === 'c')) this.searchQuery = null;
      else if (key.return) this.searchMatched = this.search(this.searchQuery, this.height, key.shift ? -1 : 1);
      else if (key.backspace || key.delete) {
        this.searchQuery = Array.from(this.searchQuery).slice(0, -1).join('');
        this.refreshSearch(true);
      } else if (!key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/u.test(input)) {
        this.searchQuery = (this.searchQuery + input).slice(0, 128);
        this.refreshSearch(true);
      }
      return true;
    }
    if (key.ctrl && key.home) {
      this.following = false;
      this.offset = 0;
      return true;
    }
    if (key.escape && !this.following && !this.detailsId) {
      this.follow();
      return true;
    }
    if (key.pageUp || key.pageDown) {
      this.page(key.pageUp ? -1 : 1);
      return true;
    }
    if ((key.ctrl && key.end) || input === '\x1b[1;5F' || input === '\x1b[4;5~') {
      this.follow();
      return true;
    }
    return false;
  }

  update(messages: readonly FullScreenMessage[], width: number, theme: Theme): void {
    width = Math.max(1, width);
    const oldIndex = this.entries.findIndex(entry => entry.end > this.offset);
    const previousEnd = oldIndex > 0 ? this.entries[oldIndex - 1].end : 0;
    const oldEntry = this.entries[oldIndex];
    const characters = oldEntry?.lines.slice(0, this.offset - previousEnd).reduce((sum, line) => sum + stripAnsi(line).length, 0) ?? 0;
    const previousLast = this.entries.at(-1)?.message;
    const nextLast = messages.at(-1);
    if (!this.following && (messages.length > this.entries.length ||
      (previousLast && nextLast && previousLast.content !== nextLast.content))) this.newActivity = true;
    const first = this.entries[0]?.message;
    if (first && (!messages[0] || first.role !== messages[0].role || !messages[0].content.startsWith(first.content))) this.follow();
    if (theme !== this.theme) {
      this.cache = new WeakMap();
      this.theme = theme;
    }
    if (width !== this.width) {
      this.cache = new WeakMap();
      this.width = width;
      this.beforeDetails = null;
      this.resetTail();
    }
    let end = 0;
    // Ctrl+O opens the latest result that has details; the others open with a click only.
    const latestExpandable = messages.filter(message => message.role === 'tool' && message.detailsId !== undefined && !message.expanded).at(-1);
    const hintFor = (message: FullScreenMessage): DetailsHint | undefined => message.role !== 'tool' || message.detailsId === undefined
      ? undefined
      : message.expanded ? 'collapse' : message === latestExpandable ? 'expandLatest' : 'expand';
    this.lastMessages = messages;
    this.entries = groupToolRuns(messages, this.groups).map(message => {
      const open = message.groupId !== undefined && this.openGroups.has(message.groupId);
      const hints = message.calls?.map(hintFor);
      const hint = hintFor(message);
      const signature = hints ? `${open}|${hints.join(',')}` : hint ?? '';
      let formatted = this.cache.get(message);
      if (!formatted || formatted.signature !== signature) {
        const group = hints ? formatToolGroup(message, open, hints, width) : undefined;
        const lines = group?.lines ?? formatMessage(message, width, theme, hint);
        const plainLines = lines.map(line => stripAnsi(line).toLocaleLowerCase());
        let rowEnd = 0;
        formatted = {
          lines, searchText: plainLines.join('\n'), rowEnds: plainLines.map(line => rowEnd += line.length + 1), signature,
          ...(group ? { rowDetails: group.rowDetails } : {}),
        };
        this.cache.set(message, formatted);
      }
      end += formatted.lines.length;
      return { message, ...formatted, end };
    });
    if (!this.following && oldIndex >= 0 && this.entries[oldIndex]) {
      let row = 0;
      let consumed = 0;
      const entry = this.entries[oldIndex];
      while (row < entry.lines.length - 1 && consumed < characters) consumed += stripAnsi(entry.lines[row++]).length;
      this.offset = (oldIndex > 0 ? this.entries[oldIndex - 1].end : 0) + row;
    }
    this.refreshSearch();
  }

  private refreshSearch(reset = false): void {
    if (this.searchQuery === null) return;
    if (reset) this.lastMatch = -1;
    this.searchMatched = !this.searchQuery.trim() || this.search(this.searchQuery, this.height, 1, false);
  }

  view(height: number): TranscriptView {
    this.height = Math.max(1, height);
    const total = this.entries.at(-1)?.end ?? 0;
    const gap = this.following ? this.settleTailGap(total) : 0;
    this.tailGap = gap;
    this.tailTotal = total;
    this.tailHeight = this.height;
    const start = this.following
      ? Math.max(0, total + gap - this.height)
      : Math.min(this.offset, Math.max(0, total - this.height));
    this.offset = start;
    this.viewStart = start;
    const rows: TranscriptRow[] = [];
    for (let index = this.entryIndexAt(start); index < this.entries.length && rows.length < this.height; index++) {
      const entry = this.entries[index];
      const before = index > 0 ? this.entries[index - 1].end : 0;
      const from = Math.max(0, start - before);
      rows.push(...entry.lines.slice(from, from + this.height - rows.length).map(text => ({ text, role: entry.message.role })));
    }
    return { lines: rows.map(row => row.text), rows, following: this.following, newActivity: this.newActivity, start, total };
  }

  /** Rows removed since the last view stay blank; rows added, or taken by the footer, fill them. */
  private settleTailGap(total: number): number {
    const grown = this.height - this.tailHeight;
    // A menu closing hands back many rows and the transcript follows the composer down; a status
    // row flickering away hands back one or two, and following it would move everything twice.
    const heightChange = grown > FOOTER_FLICKER_ROWS ? 0 : grown;
    const gap = this.tailGap + (this.tailTotal - total) + heightChange;
    // Transient rows are a few lines; a larger removal is a real change and moves the view.
    return Math.max(0, Math.min(gap, Math.floor(this.height / 2)));
  }

  /** Drop any held rows: the next view starts from the true tail (a provisional layout, a resize). */
  settleTail(): void {
    this.resetTail();
  }

  private resetTail(): void {
    this.tailGap = 0;
    this.tailTotal = 0;
    this.tailHeight = Number.POSITIVE_INFINITY;
  }

  isBodyRow(viewRow: number): boolean {
    return viewRow >= 0 && viewRow < this.height;
  }

  /** Start a drag at a body-relative row and column of the last rendered view. */
  beginSelection(viewRow: number, column: number): void {
    const point = this.pointAt(viewRow, column);
    this.selection = { anchor: point, focus: point };
    this.copiedSelection = false;
  }

  extendSelection(viewRow: number, column: number): void {
    if (this.selection) this.selection.focus = this.pointAt(viewRow, column);
  }

  get isReadingHistory(): boolean {
    return !this.following;
  }

  selectAll(): boolean {
    const total = this.entries.at(-1)?.end ?? 0;
    if (!total) return false;
    this.selection = { anchor: { line: 0, column: 0 }, focus: { line: total - 1, column: Infinity } };
    this.copiedSelection = false;
    return true;
  }

  get hasSelection(): boolean {
    return this.selectionRange() !== null;
  }

  /** Returns the currently selected plain text without clearing or mutating selection state. */
  getSelectedText(): string | null {
    const range = this.selectionRange();
    if (!range) return null;
    const [start, end] = range;
    const lines: string[] = [];
    for (let line = start.line; line <= end.line; line++) {
      const from = line === start.line ? start.column : 0;
      const to = line === end.line ? end.column + 1 : Infinity;
      lines.push(sliceCells(this.plainLine(line), from, to).trimEnd());
    }
    const text = lines.join('\n').replace(/\n+$/u, '');
    return text || null;
  }

  /**
   * Computes how many rows to auto-scroll per tick when dragging past the top or bottom edge
   * of the transcript viewport. Returns 0 when inside the body.
   */
  edgeScrollStep(viewRow: number): number {
    if (this.height <= 0) return 0;
    if (viewRow < 0) {
      const overshoot = -viewRow;
      return -Math.min(6, Math.max(1, Math.ceil(overshoot / 2)));
    }
    if (viewRow >= this.height) {
      const overshoot = viewRow - this.height + 1;
      return Math.min(6, Math.max(1, Math.ceil(overshoot / 2)));
    }
    return 0;
  }

  /**
   * Scrolls the transcript by `deltaRows` and extends the active selection focus to the
   * clamped viewport coordinate, keeping anchor pinned in history. Returns true if either
   * the viewport offset or the selection focus changed.
   */
  scrollAndExtendSelection(deltaRows: number, viewRow: number, column: number): boolean {
    if (!this.selection || deltaRows === 0) return false;
    const prevOffset = this.offset;
    const prevFocus = this.selection.focus;
    this.scroll(deltaRows);
    const view = this.view(this.height);
    const clampedRow = Math.max(0, Math.min(Math.max(0, this.height - 1), viewRow));
    const total = view.total;
    const nextFocus: SelectionPoint = {
      line: total > 0 ? Math.max(0, Math.min(total - 1, view.start + clampedRow)) : 0,
      column: Math.max(0, column),
    };
    this.selection.focus = nextFocus;
    return this.offset !== prevOffset
      || nextFocus.line !== prevFocus.line
      || nextFocus.column !== prevFocus.column;
  }

  /** Finish the drag. Returns the selected plain text, or null when the pointer never moved (a click). */
  endSelection(): string | null {
    const text = this.getSelectedText();
    if (!text) {
      this.selection = null;
      return null;
    }
    this.copiedSelection = true;
    return text;
  }

  clearSelection(): void {
    this.selection = null;
    this.copiedSelection = false;
  }

  /** Highlighted [from, to) columns for a body row of the last rendered view. */
  selectionColumns(viewRow: number): [number, number] | null {
    const range = this.selectionRange();
    const line = this.viewStart + viewRow;
    if (!range || line < range[0].line || line > range[1].line) return null;
    return [line === range[0].line ? range[0].column : 0, line === range[1].line ? range[1].column + 1 : Infinity];
  }

  /** The details id when a body row belongs to an expandable entry (a command block or open details). */
  detailsAt(viewRow: number): string | undefined {
    if (viewRow < 0 || viewRow >= this.height) return undefined;
    const located = this.locate(this.viewStart + viewRow);
    if (!located?.text) return undefined;
    return located.entry.rowDetails ? located.entry.rowDetails[located.row] : located.entry.message.detailsId;
  }

  private pointAt(viewRow: number, column: number): SelectionPoint {
    const total = this.entries.at(-1)?.end ?? 0;
    const row = Math.max(0, Math.min(this.height - 1, viewRow));
    return { line: Math.max(0, Math.min(total - 1, this.viewStart + row)), column: Math.max(0, column) };
  }

  private selectionRange(): [SelectionPoint, SelectionPoint] | null {
    if (!this.selection) return null;
    const { anchor, focus } = this.selection;
    if (anchor.line === focus.line && anchor.column === focus.column) return null;
    return anchor.line < focus.line || (anchor.line === focus.line && anchor.column < focus.column)
      ? [anchor, focus]
      : [focus, anchor];
  }

  /** Index of the entry containing an absolute wrapped line (entries.length when past the end). */
  private entryIndexAt(line: number): number {
    let low = 0;
    let high = this.entries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.entries[mid].end <= line) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  private locate(line: number): { entry: Entry; text: string; row: number } | undefined {
    const index = this.entryIndexAt(line);
    const entry = this.entries[index];
    if (!entry || line < 0) return undefined;
    const before = index > 0 ? this.entries[index - 1].end : 0;
    return { entry, text: entry.lines[line - before] ?? '', row: line - before };
  }

  private plainLine(line: number): string {
    return stripAnsi(this.locate(line)?.text ?? '');
  }

  scroll(delta: number, height = this.height): void {
    const view = this.view(height);
    const max = Math.max(0, view.total - height);
    this.offset = Math.max(0, Math.min(max, view.start + delta));
    // A held tail starts below the true tail; scrolling up from it must leave follow mode.
    this.following = this.offset === max && this.offset >= view.start;
    if (this.following) this.newActivity = false;
  }

  page(direction: -1 | 1): void {
    this.scroll(direction * Math.max(1, this.height - 1));
  }

  follow(): void {
    this.following = true;
    this.resetTail();
    this.newActivity = false;
    this.lastMatch = -1;
  }

  search(query: string, height = this.height, direction: -1 | 1 = 1, advance = true): boolean {
    if (!query.trim()) return false;
    const needle = query.trim().toLocaleLowerCase();
    const pattern = new RegExp(needle.split(/\s+/u).map(word => Array.from(word, character =>
      character.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    ).join('\n?')).join('\\s+'), 'gu');
    const after = needle === this.lastQuery ? this.lastMatch : -1;
    let first: SearchMatch | undefined;
    let next: SearchMatch | undefined;
    let last: SearchMatch | undefined;
    let index = 0;
    let row = 0;
    for (const entry of this.entries) {
      let localRow = 0;
      for (const result of entry.searchText.matchAll(pattern)) {
        while (entry.rowEnds[localRow] <= result.index) localRow++;
        const match = { index: index++, row: row + localRow };
        first ??= match;
        last = match;
        if (direction === 1 ? (advance ? match.index > after : match.index >= after) && !next : match.index < after) next = match;
      }
      row += entry.lines.length;
    }
    const match = next ?? (direction === 1 ? first : last);
    this.lastQuery = needle;
    this.lastMatch = match?.index ?? -1;
    if (!match) return false;
    this.following = false;
    this.offset = Math.min(match.row, Math.max(0, row - height));
    return true;
  }
}
