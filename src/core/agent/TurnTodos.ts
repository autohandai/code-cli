import chalk from 'chalk';

export const TODO_ACTIVITY_STATE_PATH = '.autohand/agents/tasks/todos.json';
export const TODO_LIST_CLEARED_OUTPUT = 'Task list cleared (0 tasks)';

export type TodoPlanPriority = 'high' | 'medium' | 'low';
export type TodoPlanStatus = 'pending' | 'in_progress' | 'completed';

export interface TodoPlanEntry {
  content: string;
  priority: TodoPlanPriority;
  status: TodoPlanStatus;
}

export interface ActivityTodo {
  id: string;
  content: string;
  title: string;
  status: string;
  activeForm: string;
  priority?: TodoPlanPriority;
  [key: string]: unknown;
}

function isTodoPlanPriority(value: unknown): value is TodoPlanPriority {
  return value === 'high' || value === 'medium' || value === 'low';
}

function normalizeTodoPlanStatus(value: unknown): TodoPlanStatus {
  if (value === 'completed' || value === 'in_progress' || value === 'pending') {
    return value;
  }
  return 'pending';
}

export function toTodoPlanEntries(todos: readonly ActivityTodo[]): TodoPlanEntry[] {
  const entries: TodoPlanEntry[] = [];
  for (const todo of todos) {
    const content = (todo.content || todo.title).trim();
    if (!content) continue;
    entries.push({
      content,
      priority: isTodoPlanPriority(todo.priority) ? todo.priority : 'medium',
      status: normalizeTodoPlanStatus(todo.status),
    });
  }
  return entries;
}

export function parseTodoWritePlanEntries(output: string | undefined): TodoPlanEntry[] | null {
  if (typeof output !== 'string') {
    return null;
  }
  if (output === TODO_LIST_CLEARED_OUTPUT) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const tasks = (parsed as { tasks?: unknown }).tasks;
  if (!Array.isArray(tasks)) {
    return null;
  }
  const entries: TodoPlanEntry[] = [];
  for (const item of tasks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const content = typeof record.content === 'string' && record.content.trim()
      ? record.content.trim()
      : typeof record.title === 'string' && record.title.trim()
        ? record.title.trim()
        : '';
    if (!content) continue;
    entries.push({
      content,
      priority: isTodoPlanPriority(record.priority) ? record.priority : 'medium',
      status: normalizeTodoPlanStatus(record.status),
    });
  }
  return entries;
}

function normalizeTasks(tasks: unknown[]): ActivityTodo[] {
  const normalized: ActivityTodo[] = [];
  for (const item of tasks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const task: Record<string, unknown> = { ...item };
    const title = task.content || task.title;
    if (typeof title !== 'string' || !title.trim()) continue;
    normalized.push({
      ...task, title, content: title,
      id: typeof task.id === 'string' && task.id ? task.id : `task-${Date.now()}-${normalized.length}`,
      status: typeof task.status === 'string' && task.status ? task.status : 'pending',
      activeForm: typeof task.activeForm === 'string' && task.activeForm ? task.activeForm : title,
    });
  }
  return normalized;
}

function describeTasks(allTodos: ActivityTodo[], activitySurfaceHandled: boolean): string {
  // Display summary with progress bar
  const total = allTodos.length;

  if (total === 0) {
    if (!activitySurfaceHandled) {
      console.log(chalk.dim('\n📋 Task list cleared'));
      console.log();
    }
    return TODO_LIST_CLEARED_OUTPUT;
  }

  const completedTasks = allTodos.filter((t) => t.status === 'completed');
  const inProgress = allTodos.filter((t) => t.status === 'in_progress');
  const pendingTasks = allTodos.filter((t) => t.status === 'pending');
  const completed = completedTasks.length;
  const pending = pendingTasks.length;

  const percent = Math.round((completed / total) * 100);
  const barWidth = 20;
  const filled = Math.round((barWidth * percent) / 100);
  const bar = '█'.repeat(filled) + '░'.repeat(barWidth - filled);

  const outputLines = [
    chalk.cyan('\n📋 Task Progress:'),
    `  ${chalk.green(bar)} ${percent}%`,
    chalk.gray(`  ${completed} done · ${inProgress.length} in progress · ${pending} pending`)
  ];

  if (completedTasks.length > 0) {
    outputLines.push('', chalk.green('  ✅ Completed Tasks:'));
    for (const task of completedTasks) {
      outputLines.push(chalk.green(`    ✓ ${task.title}`));
    }
  }

  if (inProgress.length > 0) {
    outputLines.push('', chalk.yellow('  🔄 Active Tasks:'));
    for (const task of inProgress) {
      outputLines.push(chalk.yellow(`    • ${task.title}`));
    }
  }

  if (pendingTasks.length > 0) {
    outputLines.push('', chalk.cyan('  ⏳ Pending Tasks:'));
    for (const task of pendingTasks) {
      outputLines.push(chalk.dim(`    ○ ${task.title}`));
    }
  }

  if (!activitySurfaceHandled) {
    console.log(`${outputLines.join('\n')}\n`);
  }

  // Structured payload lets the Ink TUI render a real task panel
  // instead of treating this like plain tool output text.
  const summary = `Updated task list: ${percent}% complete (${completed}/${total})`;
  return JSON.stringify({
    tasks: allTodos.map((task) => ({
      title: task.title,
      status: typeof task.status === 'string' ? task.status : 'pending',
      ...(isTodoPlanPriority(task.priority) ? { priority: task.priority } : {}),
    })),
    summary,
  });
}

export class TurnTodos {
  private turn = { pending: [] as string[], resolved: new Set<string>() };
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly persist: (contents: string) => Promise<unknown>,
    private readonly onUpdate?: (todos: ActivityTodo[]) => boolean | void,
  ) {}

  beginTurn(): void {
    this.turn = { pending: [], resolved: new Set() };
  }

  pendingTitles(): string[] {
    return [...this.turn.pending];
  }

  resolvedTitles(): string[] {
    return [...this.turn.resolved];
  }

  replace(tasks: unknown): Promise<string> {
    if (!Array.isArray(tasks)) {
      console.log(chalk.yellow('⚠️ todo_write received invalid tasks (not an array), skipping'));
      return Promise.resolve('todo_write skipped: tasks must be an array');
    }
    const todos = normalizeTasks(tasks);
    const owner = this.turn;
    const replace = this.writes.then(async () => {
      if (owner !== this.turn) return 'Task list superseded by a new turn';
      await this.persist(JSON.stringify(todos, null, 2));
      if (owner !== this.turn) return 'Task list superseded by a new turn';
      const pending = new Set(owner.pending);
      for (const todo of todos) {
        if (todo.status === 'completed' && pending.has(todo.title)) owner.resolved.add(todo.title);
      }
      owner.pending = todos.filter(todo => todo.status === 'pending' || todo.status === 'in_progress').map(todo => todo.title);
      return describeTasks(todos, this.onUpdate?.(todos) === true);
    });
    this.writes = replace.then(() => {}, () => {});
    return replace;
  }
}
