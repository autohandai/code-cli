# Autohand CLI Features

Autohand is an autonomous LLM-powered coding agent designed to work directly in your terminal.

---

## Installation
- [x] npm: `npm install -g autohand-cli`
- [x] Homebrew: `brew install autohandai/code/autohand-code`
- [x] Standalone binaries (macOS, Linux, Windows)
- [x] Separately built `ahtraces` companion included by npm postinstall, Homebrew, installers, and release archives

## Core Intelligence
- [x] **Autonomous Agent**: ReAct (Reasoning + Acting) loop for complex coding tasks
- [x] **Multi-Model Support**: OpenRouter integration (Claude, GPT-4, Grok, etc.)
- [x] **Local Providers**: Ollama, llama.cpp, MLX support via `~/.autohand/config.json`
- [x] **Context Awareness**: Automatic project structure analysis

## Interactive Experience
- [x] Slash suggestions (type `/` for commands)
- [x] File mentions (type `@` for file autocomplete)
- [x] **Shell Commands**: Type `!` to run terminal commands without LLM (e.g., `! git status`, `! ls -la`)
- [x] **Smart Paste Detection**: Paste large content (5+ lines) without breaking the prompt
  - Shows compact indicator: `[Text pasted: N lines]`
  - Full content sent to LLM on submit
  - Press Backspace to expand and edit pasted content
  - Works in modern terminals with bracketed paste mode
- [x] Rich terminal UI with status bar, spinners, colored output
- [x] Graceful error handling (ESC cancellation, invalid inputs)
- [x] Progress indicators (spinners)
- [x] Undo for file changes (via undoStack)
- [x] Responsive layout adapting to terminal size
- [x] Theme support (dark/light in config)
- [x] Syntax-highlighted code blocks
- [x] Interactive diff viewer (accept/reject/edit)
- [x] **Interaction Modes**: Cycle edit, plan, YOLO, and auto modes with Shift+Tab
- [x] **IDE Integration**: `/ide` command to connect to VS Code, Cursor, Zed, Antigravity
- [ ] Redo for file changes
- [ ] Search history and command palette

## Updates

- An interactive start offers a newer release before the session loads: **Update now** runs the update for
  how Autohand was installed (npm, bun, Homebrew or the install script) and starts the new version, **Skip**
  carries on, **Skip this version** stops asking about it. Asked at most once a day, never in CI or offline.
- ACP, JSON-RPC and the SDK are told with a notification and never blocked; `--prompt` prints one line on
  stderr. See [Update offer at start-up](config-reference.md#update-offer-at-start-up).
- `autohand update` checks and installs on demand; `autohand update --check` only reports.

## Session Management
- [x] [Cloud sessions](cloud.md): hosted execution, reconnect, queue steering, approvals, and local/cloud handoff. Needs Pro, Pro+, Max, Team or Enterprise (Team and Enterprise from CLI 0.9.10).
- [x] Auto-save to `~/.autohand/sessions`
- [x] Resume with `/resume` or `autohand resume <id>`
- [x] History tracking (interactions, tool outputs, agent thoughts)
- [x] `/history` for paginated session browsing
- [x] Session sharing and export

## Settings Editor

The `/settings` command opens an interactive settings editor directly in the terminal.

- **Two-level category navigation** across UI, Agent, Sessions, Permissions, Network, Telemetry, Agent traces, Auto-mode, Teams, and Search
- **Typed configurable settings** editable without leaving the TUI
- **Auto-save on change** — values are written to `~/.autohand/config.json` immediately
- **Type-aware inputs**: booleans toggle on Enter, enums show a pick list, strings and numbers use inline editing, passwords are masked
- **Smart redirects**: Provider config opens `/model`, theme opens `/theme`, language opens `/language`

## Slash Commands
| Command | Description |
|---------|-------------|
| `/quit` | Exit the current session |
| `/exit` | Exit the current session |
| `/model` | Switch LLM models |
| `/session` | Show current session details |
| `/sessions` | List past sessions |
| `/resume` | Resume a previous session |
| `/new` | Start fresh conversation (with memory extraction) |
| `/clear` | Clear conversation with automatic memory extraction |
| `/undo` | Revert the last recorded agent file mutation and conversation turn |
| `/memory` | View stored memories |
| `/memories` | Turn memory use and generation on or off, or reset local memories |
| `/mobile` | Pair this session with the Autohand mobile app (`/mobile ios`, `/mobile android`; `/go` is the earlier name) |
| `/devices` | Show the phone paired with this session; `/devices unpair` disconnects it |
| `/lanes` | List background lanes with their state, time, tokens and unread messages (`cli_lanes` experiment) |
| `/lane` | Open a lane by name to watch and message it; `/lane main` returns ([Lanes](cli-lanes.md#selecting-a-lane)) |
| `/changelog` | Show what changed in recent releases |
| `/init` | Create `AGENTS.md` file |
| `/agents` | Watch active Autohand sessions |
| `/agents definitions` | List installed sub-agent definitions |
| `/agents view` | Inspect direct and team runs |
| `/agents-new` | Create new agent via wizard |
| `/feedback` | Send feedback with this session's transcript attached |
| `/bug`, `/bug-report` | File a bug report as a GitHub issue |
| `/help` | Display help |
| `/about` | Show information about Autohand |
| `/whatsnew` | View and dismiss active CLI announcements |
| `/formatters` | List available code formatters |
| `/lint` | List available code linters |
| `/completion` | Generate shell completion scripts |
| `/export` | Export session to markdown/JSON/HTML |
| `/history` | Browse session history with pagination |
| `/ide` | Detect and connect to running IDEs |
| `/plan` | Toggle plan mode |
| `/theme` | Change color theme |
| `/language` | Change display language |
| `/login` | Authenticate with Autohand API |
| `/logout` | Log out |
| `/status` | Show session status and the signed-in Autohand plan |
| `/usage` | Show project token activity and live Autohand AI 5-hour, 24-hour, weekly, and monthly quota windows when `cli_usage_v2` is enabled |
| `/statusline` | Configure composer status-line fields |
| `/permissions` | Manage tool permissions |
| `/hooks` | Manage lifecycle hooks |
| `/extensions` | Validate, install, inspect, enable, disable, and diagnose Code extensions |
| `/experiments` | Toggle experiments with an interactive checkbox list |
| `/skills` | List and manage skills |
| `/skills use` | Activate a skill |
| `/skills install` | Install community skills |
| `/skills new` | Create new skill |
| `/mcp` | Interactive MCP server manager (toggle enable/disable) |
| `/mcp install` | Browse and install compatible Official MCP Registry entries (stdio and HTTP) |
| `/share` | Share current session |
| `/sync` | Sync settings |
| `/add-dir` | Add directories to workspace |
| `/goal` | Set a session-attached persistent goal and continue successful auto-mode turns until it reaches a terminal state |
| `/goal writer` | Draft one or more well-specified goals with the built-in `$goal-writer` skill |
| `/goals`, `/goals view` | Open the live goals view with compact summaries and statuses |
| `/goal view` | Alias for `/goals view` |
| `/automode` | Start autonomous coding mode |
| `/autoresearch` | Run replayable benchmark loops with adaptive decisions, history, replay, comparison, and Pareto analysis |
| `/cc` | Context compaction |
| `/search` | Search codebase |
| `/settings` | Interactive settings editor — browse categories, edit values inline |

Persistent goal files survive between conversations, while execution and usage accounting stay attached to the session that created or resumed the goal. A new session never takes work from another live session. When only queued work remains and no live peer owns it, bare `/goal` starts the next item; `/goal resume` remains the explicit control for paused or queued work.

## Viewing and managing goals

Goals are enabled by default from 0.9.9. Existing explicit settings are preserved.
Turn goals off with `/experiments disable slash_goal`; turn them back on with
`/experiments enable slash_goal`. Open the panel with
`/goals`, `/goals view`, or `/goal view`. Opening the view does not start queued work.

`/goal <objective>` confirms a new goal in one line, “Goal set · <objective>”, and the turn shows as working at once. Click the line, or press Ctrl+O, to see the full goal record (status, id, elapsed time, tokens).
Without an interactive panel, the view command returns a read-only text snapshot.

The panel groups the current goal, queued goals, and goals from other sessions.
Each row shows a short, single-line preview and its status, keeping long objectives
and pasted logs out of the overview. Editing loads the complete objective.
Other-session rows are informational; this session's goal and shared queue are editable.

**Close the panel with `Ctrl+G` (`Cmd+G` on macOS).** The same shortcut opens it
again, and the footer displays `Ctrl+G close` beside the editing controls.
Closing the panel does not pause the goal.

| Control | Action |
|---------|--------|
| `Up` / `Down`, with an empty composer | Select this session's goal or a queued goal |
| `Enter` on a selected row, or click its row | Load the full objective into the composer |
| `Enter` while editing | Save the updated objective without changing its queue position |
| `Esc` with a goal selected or being edited | Clear the selection or cancel the unsaved edit |

`Esc` does not close the goals view. When no goal selection or edit is active,
it retains the normal composer and request-cancellation behavior.

| Command | Action |
|---------|--------|
| `/goal <objective>` | Start a goal, or queue it if this session already has an active goal |
| `/goal writer [rough objective]` | Draft goals with the built-in goal writer before creating them |
| `/goals queue` | List queued goals and their IDs |
| `/goals queue <objective>` | Add work to the queue |
| `/goals edit <id> <objective>` | Update this session's goal or a queued goal by ID |
| `/goals pause` | Pause this session's current goal |
| `/goals resume` | Resume this session's goal, or start queued work when it has no current goal |
| `/goals complete` | Complete the current goal and advance queued work when completion requirements are met |
| `/goals clear` | Clear this session's current goal while retaining the queue and other sessions' goals |
| `/goals templates` | List reusable goal templates |

The goals view and queue list open immediately during a turn. Pause, clear, complete, and resume target the goal shown when you submit the command, including between turns. Pause and clear keep later goals queued. Complete checks the goal’s completion requirements and starts its successor on success. These controls interrupt a turn only when it is working on the active goal being stopped. Repeating pause leaves the goal paused. Resume leaves an active goal running or schedules a stopped goal after the current turn finishes. If there is no unfinished current goal, use resume after the turn to start queued work.

All subcommands accept either `/goal` or `/goals`. Bare `/goals` opens the view;
bare `/goal` inspects or starts work according to the session state described above.
For example, queue a follow-up task, inspect the queue, and reopen the panel:

```text
/goals queue Review the release documentation
/goals queue
/goals view
```

Starting or resuming a goal uses the configured
[goal auto-mode behavior](config-reference.md#goals-and-auto-mode).

## Experiment Switches
- [x] `autohand experiments list` prints a Codex-style table of feature id, lifecycle stage, and enabled state
- [x] `autohand experiments status <feature>` shows one feature, its config path, default, and restart note
- [x] `autohand experiments enable <feature>` and `autohand experiments disable <feature>` persist changes to config
- [x] `autohand experiments refresh` downloads remote feature flags from the Autohand API
- [x] `/experiments` opens an interactive checkbox list for toggling experiments from the TUI
- [x] `adaptive_skills` is a default-off, restart-required opt-in for on-demand discovery and complete task-scoped skill packets; automatic learning and remote decisions remain separate opt-ins. See [Agent Skills](agent-skills.md#adaptive-skills).
- [x] `/experiments` is the interactive TUI surface for experiment changes
- [x] Remote feature flags are cached in `~/.autohand/feature-flags.json` and refreshed after their API TTL expires
- [x] `cli_usage_v2` is enabled by default and powers `/usage`, `/usage weekly`, and `/usage monthly`
- [x] Autohand AI quota warnings on the announcement line at 75%, 90%, 95% and 100% of any quota window, once per window, with the reset time in your zone and a `7d 75%` style meter in the footer from 50%
- [x] `experimental_browser_tools_v2` is disabled by default and requires a CLI restart; after an extension capability handshake it adds snapshot refs, typed waits, verified actions, and dedicated form tools
- [x] `automatic_specialists` is enabled by default and requires a CLI restart after an override; it resolves explicit specialist-team requests before the lead turn, renders the roster, aggregates catalog approval, and returns structured results for synthesis

### Experimental: automatic specialists

Disable `automatic_specialists` with `autohand experiments disable automatic_specialists`
or set `features.automaticSpecialists: false` in `~/.autohand/config.json`, then
restart the CLI. Explicit prompts that ask to bring, assemble, or run a team of
named roles are resolved host-side; incidental mentions of agents or security do
not trigger orchestration.

The experiment bundles `product-interviewer`, `planner`, `debugger`,
`security-auditor`, and `release-readiness`. Catalog-backed gaps use one
authorization request for the resolved roster and continue with local agents if
installation is denied or the catalog is unavailable. Natural-language
orchestration does not start `/squad`.

### Experimental: stateful read safety

Stateful read safety ships as three ordered, default-off experiments. All three require a CLI restart after changing them:

- `read_state_ledger` records the exact source-line coverage shown to the model in the active session without changing reads or writes.
- `read_state_dedup` implies the ledger and replaces an eligible repeated unchanged read with a one-use stub. Repeating the call again restores the full content.
- `read_before_write` implies both earlier increments and requires a complete, unchanged `read_file` view before a direct tool overwrites or removes an existing regular file. Partial, clamped, invalid-UTF-8, and stale views do not authorize a mutation.

Enable one increment with `autohand experiments enable <feature>` or `/experiments enable <feature>`. The equivalent config paths are `features.readStateLedger`, `features.readStateDedup`, and `features.readBeforeWrite` in `~/.autohand/config.json`.

If compatibility problems prevent startup or a workflow from proceeding, launch the process with `AUTOHAND_DISABLE_STATEFUL_READ=1`. This emergency switch disables all three increments without changing the saved configuration.

### Experimental: provider prompt caching

The `prompt_caching` switch (default off) adds a stable, opaque session-affinity hint to eligible provider requests so the provider can reuse unchanged prompt prefixes. It does not cache assistant responses locally and cannot move a provider's KV cache to another provider.

The initial candidate path is the ChatGPT OAuth Responses transport. Standard OpenAI Chat Completions and other providers are unchanged. Because the OAuth path targets a private backend, it remains experimental until current two-turn live evidence confirms that the field is accepted and cache usage is reported. An independent remote kill switch and a one-time exact-field fallback protect the request path.

Enable it with `/experiments enable prompt_caching`, or set `features.promptCaching: true` in `~/.autohand/config.json`. The raw session ID is not sent to the provider. Cache read/write counts are retained only when the provider explicitly reports valid metrics; Autohand does not infer hits or savings.

### Experimental: real-time token usage status

The experimental `token_usage_status` switch (default off) replaces the plain
total-tokens counter in the working status line with a live breakdown of tokens
sent up, tokens streamed down, and how full the model's context window is:

```
↑15.7k ↓3.2k · context: 6.0% (15.7k/262.1k)
```

- `↑` is the cumulative input (prompt) tokens sent this session.
- `↓` is the cumulative output (completion) tokens received this session.
- `context: N% (used/total)` shows the most recent request's prompt tokens
  against the active model's context window. The window is resolved per model and
  works across every provider (OpenRouter, OpenAI, Anthropic, Bedrock, Vertex,
  and the rest). When a provider does not report usage the line reads
  `unavailable`; when the window is unknown only the `↑`/`↓` counts are shown.

Enable it with `/experiments enable token_usage_status` (or via the `/experiments`
checkbox list), or set `features.tokenUsageStatus: true` in
`~/.autohand/config.json`. It updates in real time as the model works and takes
effect immediately — no restart required.

### Code mode (experimental)

`run_tool_script` lets the agent write one sandboxed JavaScript script that calls
its tools and returns only the answer, instead of many tool calls whose raw
output fills the context. Every nested call goes through the normal permission
checks, lifecycle hooks and RPC/ACP events. Enable it with
`/experiments enable code_mode` or `features.codeMode: true`. See
[codemode.md](./codemode.md).

### Lanes (experimental)

The `cli_lanes` switch (default off) lets you say "open a new lane and …" to
start a named background agent while the main conversation continues. Lanes are
listed underneath the composer with their state, elapsed time and tokens, and
report back to the main conversation when they finish. Enable it with
`/experiments enable cli_lanes` or `features.cliLanes: true`; disable it with
`/experiments disable cli_lanes`. No restart required. See
[cli-lanes.md](./cli-lanes.md).

## Memory System
- [x] Project memory in `.autohand/memory/`
- [x] User memory in `~/.autohand/memory/`
- [x] `#` trigger to store memories
- [x] Similarity detection (update vs duplicate)
- [x] Context injection for personalized responses
- [x] **Automatic memory extraction** on `/clear` and `/new`
  - LLM analyzes conversation history for reusable patterns
  - Classifies memories as user-level or project-level
  - Auto-saves without manual intervention
  - `pre-clear` hook event fires before extraction begins
  - View and manage extracted memories with `/memory`
- [x] **Memory settings** with `/memories`
  - **Use memories** is `agent.useMemories`: when off, stored memories are not given to the model, starting with the next turn and without a restart. They are left out of the system prompt, the session bootstrap, the per-turn shared team project snapshot and the lesson context handed to sub-agents; a memory saved in the background is not fed back into the conversation; and the `recall_memory` and `inspect_memory` tools are withheld (not advertised, and refused if called). In a running conversation the system prompt and bootstrap note are regenerated on the next turn, so memories injected earlier are dropped; turning it back on restores them the same way. Memories stay on disk and `/memory` still lists them.
  - What the switch cannot undo: memory text that already appears in the conversation itself (an earlier answer that quoted a memory, an earlier `recall_memory` result, a compaction summary) stays in that thread. Start a new conversation with `/new` for a clean one. `--bare` keeps skipping memory injection regardless of the setting.
  - The two switches are independent: with **Use memories** off and **Generate memories** on, Autohand keeps saving memories and simply does not read them back.
  - **Generate memories** is `agent.autoMemory`: when off, Autohand stops saving memories on its own after completed interactive turns, starting with the next turn. Memories you add with `#`, and ones the agent saves because you asked it to, are still stored. Space toggles, Enter saves to your config file, Esc cancels.
  - **Reset all memories** deletes memory files from this machine after a confirmation that lists each directory: the entry files, `index.json`, `events/LOG.jsonl` and `derived/` under `<workspace>/.autohand/memory/` and `~/.autohand/memory/`. Other files in those directories, conversation sessions and existing threads are not changed.
  - The reset is local only. Nothing is deleted from your Autohand account or the Console, and a team's shared project memories are never touched. While sync is enabled the user library also lives in your account, so the reset leaves `~/.autohand/memory/` alone; delete single entries with `/memory delete user <id>` or in the Console instead. If sync is off now but the library was synced earlier, turning sync back on restores the account copy.
  - Without a terminal (RPC, piped output) `/memories` prints the current values instead of opening the screen.

## Feedback System
- [x] Smart triggers (after tasks, on session end, gratitude detection)
- [x] Quick 1-5 ratings
- [x] Adaptive prompting with cooldowns
- [x] Follow-up questions based on rating
- [x] Local storage in `~/.autohand/feedback/`
- [x] Manual `/feedback` command

## Telemetry & Analytics
- [x] Opt-in telemetry collection (via `~/.autohand/config.json`)
- [x] Session tracking (start, end, duration)
- [x] Tool usage analytics (success/failure, duration)
- [x] Error tracking with sanitized stack traces
- [x] Model switch tracking
- [x] Slash command usage
- [x] Offline batching (syncs when back online)
- [x] Separately consented full-content session cloud sync (off by default)
- [x] Pseudonymous persistent device IDs and documented sensitive-field boundaries
- [x] Independent automatic diagnostic-report control

## Agent Traces & Work Map
- [x] Local-first, explicit opt-in monitoring across 19 coding-agent harnesses
- [x] Versioned normalized session/message/tool/outcome trace model
- [x] Content-free local index with opaque identities
- [x] Aggregate-only `autohand discovery map` and `inspect_work_map` agent tool
- [x] Separate cloud metadata and cloud full-content consent modes
- [x] Bounded scans, uploads, redaction, retry backoff, and persistent checkpoints
- [x] Cross-platform `ahtraces` lifecycle, packaging, and installer support

## Sub-Agent Architecture
- [x] Agent registry from `~/.autohand/agents/`
- [x] Task delegation (`delegate_task`)
- [x] Parallel execution within the session thread budget (`delegate_parallel`); eight child threads by default, shared with teams and nested agents
- [x] `/agents definitions` for installed specialists and `/agents view` for runtime inspection

## Tool System
- [x] File system: read, write, edit, create, delete, move, copy
- [x] Search: ripgrep, semantic search, symbol lookup
- [x] Git: status, diff, commit, branch, merge, rebase, cherry-pick, stash, worktree, remotes
- [x] Shell execution with output streaming
- [x] Package manager: npm add/remove with dev flag
- [x] Tool permission system for sensitive operations

## Git Integration
- [x] Status, diff, checkout, apply patch
- [x] Branch operations (create, switch, delete)
- [x] Stash operations (stash, pop, apply, drop, list)
- [x] Cherry-pick with abort/continue
- [x] Rebase with abort/continue/skip
- [x] Merge with abort
- [x] Commit, add, reset
- [x] Remote operations (fetch, pull, push)
- [x] Worktree management (list, add, remove)
- [x] Advanced worktree automation (status, cleanup, parallel commands, sync, PR review)

## Planning & Execution
- [x] Multi-step plan generation
- [x] Dry-run mode

## Composable Workflows
- [x] **Pipe Mode**: `echo 'code' | autohand 'explain'`
- [x] **JSON Output**: `--output-format stream-json` or `--json stream` for NDJSON events; `--json local` for one final result object
- [x] **Smart Stdin Detection**: Auto-detects piped input vs TTY
- [x] Verbose mode with `--verbose` (progress to stderr)

## Advanced Controls
- [x] **Extended Thinking**: `--thinking [level]` (extended/normal/none)
- [x] **Yolo Mode**: `--yolo [pattern]` for granular auto-approve
- [x] **Auto-Approve Timeout**: `--timeout <seconds>` ends `--yolo` auto-approval after the given time
- [x] **Custom System Prompt**: Override or append system prompt

## MCP Support
- [x] Connect to external MCP servers (stdio and HTTP transports)
- [x] Automatic tool discovery and namespaced registration
- [x] Server lifecycle management
- [x] **Non-blocking startup**: servers connect in background without delaying the prompt
- [x] **Interactive `/mcp` manager**: toggle servers on/off with arrow keys + space
- [x] **`/mcp install`**: browse and install validated stdio and HTTP entries from the Official MCP Registry
- [x] **Agent MCP installation**: search the catalog and request approval-gated installation by exact server ID
- [x] **`/mcp add/remove`**: manage servers from the command line
- [x] **`/mcp list`**: view all tools from connected servers

---

## Developer Tools
- [x] Code formatting integration (prettier, black, rustfmt, gofmt, clang-format, shfmt)
- [x] Code linting integration (eslint, pylint, ruff, clippy, golangci-lint, shellcheck)
- [x] Shell completion scripts generated from the live CLI command tree (bash, zsh, fish), including `autohand`, `autohand-code`, `agent`, and `ah`
- [x] Session export to markdown, JSON, and HTML

## Planned Features

### High Priority
- [ ] Streaming text output with typewriter effect

### Medium Priority
- [ ] Plan modification (user can edit plans before execution)
- [ ] Watch mode (auto-refresh on file changes)
- [ ] Checkpoint system (save state between steps)
- [ ] Rollback mechanism for failed operations
- [ ] HTTP client tool for API requests
- [ ] Redo for file changes
- [ ] Search history and command palette

### Future Considerations
- [ ] LSP integration (go-to-definition, find-references)
- [ ] Database tools (query execution, schema inspection)
- [ ] Docker tools (build, run, inspect, logs)
- [x] ~~VS Code extension~~ (implemented as IDE integration via `/ide`)
- [ ] CI/CD integration examples
- [ ] Team workspaces with shared context

---

## Platform Support
- [x] macOS
- [x] Linux
- [x] Windows

## Security & Permissions
- [x] Confirmation prompts for destructive operations
- [x] Permission system with whitelist/blacklist
- [x] Three permission modes: `interactive` (default), `unrestricted`, `restricted`
- [x] Pattern-based whitelist (e.g., `run_command:npm *`)
- [x] Pattern-based blacklist (e.g., `run_command:rm -rf *`)
- [x] CLI flags: `--unrestricted` and `--restricted`
- [x] **Local project permissions** (`.autohand/settings.local.json`)
  - Approve once, don't ask again for this project
  - Per-file and per-command whitelisting
  - Merged with global settings (local takes priority)
- [x] File operation approval prompts (edit, write, delete)
- [ ] Audit log of tool executions
- [ ] Secret redaction in outputs

## Performance & Reliability
- [x] Response streaming for immediate feedback
- [x] Automatic request retry with exponential backoff (configurable, max 5)
- [x] Request timeout configuration
- [x] User-friendly error messages (no raw provider errors exposed)
- [ ] Caching layer for repeated tool calls
- [ ] Lazy loading of tools
