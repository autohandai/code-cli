# Commands Directory

This directory contains all slash commands organized as individual modules for better maintainability and testability.

## Structure

Each command is a separate TypeScript file that exports:
- A command function (e.g., `listFiles`, `diff`, etc.)
- A `metadata` object with command information

## Available Commands

| Command | File | Description |
|---------|------|-------------|
| `/undo` | `undo.ts` | Undo the last recorded agent file mutation |
| `/model` | `model.ts` | Choose AI model |
| `/new` | `new.ts` | Start new conversation |
| `/clear` | `clear.ts` | Compact context into a resumable handoff using Weka decisions when configured |
| `/init` | `init.ts` | Create AGENTS.md file |
| `/quit` | `quit.ts` | Exit Autohand |
| `/exit` | `quit.ts` | Exit Autohand |
| `/help` | `help.ts` | Show available commands |
| `/peers` | `peers.ts` | Scoped discovery, colon recipients, direct messages, inbox, correlated replies and delivery status |
| `/sessions` | `sessions.ts` | List saved sessions |
| `/rename` | `rename.ts` | Name the current session for /sessions and /resume |
| `/resume` | `resume.ts` | Resume a previous session |
| `/mobile [ios\|android]` | `go.ts`, `mobile/MobileCommand.ts` | Pair the current session with Autohand mobile; `/mobile(ios)`, `/mobile(android)`, `/ios`, and `/android` use the same flow. `/go` remains compatible. The native iOS app is available first; Android uses the shared protocol entry point. |
| `/handoff web` | `handoff-web.ts` | Continue this conversation in Web; `--workspace` includes repository changes, `--new` starts a new Web conversation instead of resuming the one this session was imported from, and `--no-open` prints the link |
| `/memory` | `memory.ts` | List memory or inspect, zoom, forget derived summaries, rebuild projections, and delete entries |
| `/feedback` | `feedback.ts` | Send feedback with the session transcript; without a message, opens the survey line |
| `/bug`, `/bug-report` | `bug.ts` | File a GitHub issue with environment, transcript and GitHub username |
| `/agents` | `agents.ts` | Show active Autohand CLI instances |
| `/agents view` | `agents.ts` | Inspect live worker activity, results, and usage; message or cancel a selected run |
| `/agents definitions` | `agents.ts` | List configured sub-agents |
| `/agents orchestration [on\|off]` | `agents.ts` | Show or switch Autohand AI research workers and Moa checkpoint reviews |
| `/agents provider [agent]` | `agents.ts` | Choose the default worker provider/model or an agent-specific override |
| `/pr-review` | `pr-review.ts` | Review the current diff, staged changes, or an explicit pull request without publishing a review |
| `/deslop` | `deslop.ts` | Simplify scoped changes with behavior-preserving tests |
| `/tester` | `tester.ts` | Verify acceptance criteria, run declared project tests, and capture browser evidence |
| `/tools` | `tools.ts` | Manage persisted meta-tools |
| `/experiments` | `features.ts` | List and toggle experiments |
| `/goal` | `goal.ts` | Manage session-attached persistent goals, budgets, templates, and queued work; bare `/goal` recovers a stranded queue only when no live peer owns it. Enabled by default from 0.9.9; explicit `slash_goal` settings are preserved. |
| `/goals` | `goal.ts` | Open the live goal queue with keyboard and mouse editing. Accepts `/goal` subcommands and returns the queue as text without an interactive panel. Shares `slash_goal`; `/experiments enable slash_goals` enables the same local feature. |
| `/squad` | `squad.ts`, `squadConnection.ts` | Select an agent in the running Squad app; `/squad agents`, `select`, `history`, `queue`, and `clear` manage the desktop recipient. `/squad app` opens or installs the app. |
| `/message` | `message.ts` | Send text to the selected Squad agent, `/message squad <agent-id> <text>` to an explicit agent, or `/message team <name> <text>` to a local CLI teammate. Without a desktop selection, existing `/message <name> <text>` team behavior remains. |
| `/squad view` | `squad.ts` | Inspect recorded independent Squad sessions for the current workspace |
| `/squad server` | `squad.ts` | Start the Squad web server through the installed runtime (installs it first if needed); `server-status` and `server-stop` check and stop it. Forwarded as the runtime's `serve`, `serve-status` and `serve-stop`. |
| `/usage` | `usage.ts` | Show Autohand plan limits and project token activity |
| `/credits`, `/resets` | `credits.ts` | Check the selected account’s reset credit balance, cost per reset and remaining resets without spending credits |
| `/statusline` | `statusline.ts` | Configure composer status-line fields |
| `/whatsnew` | `whatsnew.ts` | View and dismiss active CLI announcements |
| `/changelog` | `changelog.ts` | View recent GitHub release notes |

## Adding a New Command

1. Create a new file `yourcommand.ts`:
```typescript
/**
 * YourCommand - description
 */
export async function yourCommand(ctx: Context): Promise<string | null> {
  // Implementation
  return null;
}

export const metadata = {
  command: '/yourcommand',
  description: 'Your command description',
  implemented: true
};
```

2. Add the import to `slashCommands.ts`:
```typescript
import * as yourCommand from '../commands/yourcommand.js';
```

3. Add to the `SLASH_COMMANDS` array:
```typescript
export const SLASH_COMMANDS: SlashCommand[] = [
  // ...
  yourCommand.metadata
];
```

4. Add the case to `slashCommandHandler.ts`:
```typescript
case '/yourcommand': {
  const { yourCommand } = await import('../commands/yourcommand.js');
  return yourCommand(this.ctx);
}
```

## Benefits of This Structure

- **Modularity**: Each command is self-contained
- **Testability**: Easy to unit test individual commands
- **Maintainability**: Clear separation of concerns
- **Discoverability**: Easy to find and understand commands
- **Lazy Loading**: Commands are dynamically imported only when used

### Lifecycle hooks

`/hooks` opens the lifecycle event browser. Select an event and describe the desired
script in plain English, then review and save it. `/hooks list` prints the event
table; `/hooks manage` retains manual add, toggle, test, remove, and global controls.
See [Lifecycle hooks](../../docs/hooks.md) for plugin ownership, generated scripts,
and the Autohand AI hook tools.

`/discovery` previews useful workflows from the current workspace locally, without model calls, history collection, saved drafts or uploads. A standalone bundled `$workflow-discovery` uses this same preview; `autohand discovery --analyze` retains its separate bounded ranking stage.
