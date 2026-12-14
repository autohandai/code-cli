import path from 'node:path';
import { extractPatchTarget } from '../../utils/patchValidator.js';
import { TODO_ACTIVITY_STATE_PATH } from './TurnTodos.js';
import type { AgentAction, ToolCallRequest, ToolExecutionResult } from '../../types.js';
import { stripAnsiCodes } from '../../ui/displayUtils.js';
import { describeShellCommand } from '../../utils/shellExecution.js';
import type { WorkspaceChangeSet } from './WorkspaceChangeCapture.js';

export function shouldDisplayToolOutput(config: { ui?: { silentToolOutput?: boolean } }): boolean {
  return config.ui?.silentToolOutput !== true;
}

function getStringArg(args: ToolCallRequest['args'] | undefined, key: string): string | undefined {
  const value = args?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function getStringArrayArg(args: ToolCallRequest['args'] | undefined, key: string): string[] {
  const value = args?.[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function truncateToolCallDetail(value: string, maxLength = 160): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
}

type ToolArgs = ToolCallRequest['args'];

function getNumberArg(args: ToolArgs | undefined, key: string): number | undefined {
  const value = args?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function joinDetailParts(parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.length > 0)).join(' · ');
}

/**
 * Per-tool argument summaries for the spinner status line. Without these, tools
 * whose arguments are neither a path, command, query, nor URL fall through to a
 * raw `JSON.stringify(args)` dump — which is how `sleep` used to render as
 * `sleep {"reason":"...","seconds":180}`.
 */
const TOOL_DETAIL_FORMATTERS: Record<string, (args: ToolArgs | undefined) => string> = {
  // A script is many lines of code; its one-line purpose is what belongs in the log.
  run_tool_script: (args) =>
    getStringArg(args, 'description')
    ?? getStringArg(args, 'script')?.split('\n').map((line) => line.trim()).find(Boolean)
    ?? '',
  sleep: (args) => {
    const seconds = getNumberArg(args, 'seconds');
    return joinDetailParts([seconds === undefined ? undefined : `${seconds}s`, getStringArg(args, 'reason')]);
  },
  task_list: (args) => joinDetailParts([getStringArg(args, 'status'), getStringArg(args, 'owner')]),
  task_get: (args) => getStringArg(args, 'task_id') ?? '',
  task_stop: (args) => getStringArg(args, 'task_id') ?? '',
  task_output: (args) => getStringArg(args, 'task_id') ?? '',
  task_update: (args) => {
    const id = getStringArg(args, 'task_id');
    const status = getStringArg(args, 'status');
    if (!id) return status ?? '';
    return status ? `${id} → ${status}` : id;
  },
  create_task: (args) => getStringArg(args, 'subject') ?? '',
  add_teammate: (args) => getStringArg(args, 'name') ?? '',
  todo_write: (args) => {
    const tasks = args?.tasks;
    if (!Array.isArray(tasks)) return '';
    return `${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
  },
};

/** Scalar-only summary. Nested objects and arrays must never reach the status line. */
function formatScalarArgs(args: NonNullable<ToolArgs>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.join(', ');
}

function formatToolCallLogDetail(call: ToolCallRequest): string {
  const args = call.args;

  const humanize = TOOL_DETAIL_FORMATTERS[call.tool];
  if (humanize) {
    return truncateToolCallDetail(humanize(args));
  }

  const path = getStringArg(args, 'path') ?? getStringArg(args, 'file') ?? getStringArg(args, 'cwd');
  if (path) {
    return truncateToolCallDetail(path);
  }

  const command = args?.command ?? args?.cmd;
  if (typeof command === 'string' && command) {
    const commandArgs = getStringArrayArg(args, 'args');
    return truncateToolCallDetail(describeShellCommand(command, commandArgs));
  }

  const query = getStringArg(args, 'query') ?? getStringArg(args, 'pattern') ?? getStringArg(args, 'search_query');
  if (query) {
    return truncateToolCallDetail(query);
  }

  const url = getStringArg(args, 'url') ?? getStringArg(args, 'uri');
  if (url) {
    return truncateToolCallDetail(url);
  }

  if (!args || Object.keys(args).length === 0) {
    return '';
  }

  return truncateToolCallDetail(formatScalarArgs(args));
}

interface ToolCallLogLine {
  tool: AgentAction['type'];
  detail: string;
}

const MAX_GROUPED_LOG_DETAILS = 2;

/**
 * Collapse runs of parallel calls to the same tool into a single log line so
 * the Ink history shows one "⠋ read_file a.ts, b.ts (+N more)" entry instead
 * of one entry per file.
 */
export function collapseToolCallLogLines(calls: ToolCallRequest[]): ToolCallLogLine[] {
  const lines: ToolCallLogLine[] = [];
  let index = 0;
  while (index < calls.length) {
    const tool = calls[index]!.tool;
    const details: string[] = [];
    let count = 0;
    while (index < calls.length && calls[index]!.tool === tool) {
      const detail = formatToolCallLogDetail(calls[index]!);
      if (detail) {
        details.push(detail);
      }
      count += 1;
      index += 1;
    }
    if (count === 1) {
      lines.push({ tool, detail: details[0] ?? '' });
      continue;
    }
    const shown = details.slice(0, MAX_GROUPED_LOG_DETAILS);
    const hidden = details.length - shown.length;
    const joined = shown.join(', ');
    lines.push({
      tool,
      detail: truncateToolCallDetail(hidden > 0 ? `${joined} (+${hidden} more)` : joined),
    });
  }
  return lines;
}

export function isFileDiffPreview(result: ToolExecutionResult): boolean {
  if (!result.success || !result.output) return false;
  if (result.tool === 'git_diff' || result.tool === 'git_diff_range') return false;
  return /^\s*Added .+, removed .+/m.test(stripAnsiCodes(result.output));
}

export function normalizeWorkspaceChangePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function excludeInternalTaskStateChanges(changeSet: WorkspaceChangeSet): WorkspaceChangeSet {
  const files = changeSet.files.filter(
    (file) => normalizeWorkspaceChangePath(file.path) !== TODO_ACTIVITY_STATE_PATH,
  );
  return files.length === changeSet.files.length ? changeSet : { ...changeSet, files };
}

export function getToolCallFilePath(call: ToolCallRequest | undefined, workspaceRoot: string): string | null {
  const pathValue = getStringArg(call?.args, 'path') ?? getStringArg(call?.args, 'file_path')
    ?? (call?.tool === 'apply_patch' && typeof call.args?.patch === 'string' ? extractPatchTarget(call.args.patch) : undefined);
  if (pathValue) return normalizeWorkspaceChangePath(path.relative(workspaceRoot, path.resolve(workspaceRoot, pathValue)));
  if (call?.tool === 'add_dependency' || call?.tool === 'remove_dependency') return 'package.json';
  return null;
}
