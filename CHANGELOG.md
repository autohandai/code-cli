# Changelog

## 0.9.16 - 2026-12-21

### Added

- **`/swarm` multi-agent orchestration**: Message-board multi-agent swarms with persistent sessions & crash revival, isolated worktree/`--zit` landing (`/swarm diff`, `/swarm merge`), zero-LLM stall watchdog & automatic 429 model fallback, token/USD budgets, smart auto-stop, Lanes strip integration with `:worker` direct messaging, ACP/JSON-RPC support, and a full-screen interactive **`/swarm board`** TUI (`Overview`, `Roster`, `Posts`, and `Message` inspector).
- **`/dream` idle reflection & memory consolidation**: Async idle repository reflection (`--dream on/off`, configurable idle timeout and daily cap) with NDJSON streaming for zero-loss interruption, 4 parallel signal-gated specialist lenses (`Change`, `Perf & Quality`, `User Learning`, `Instructions & Memory`), full `MemoryManager` + `AGENTS.md` integration, evidence anchors with auto-expiry, a full-screen animated **Turing Bombe** live Dream dialog (`/dream now`), and a polished interactive **`/dream review`** panel with cross-terminal shortcuts.
- **Full-screen transcript selection & actions**: Smooth edge auto-scrolling and wheel-while-dragging across transcript history, plus a right-click **`SelectionContextMenu`** to open a dedicated Lane with an inline question, quote into composer, spawn a Swarm worker, open a parallel Autohand terminal session, save to Memory, or run extension-registered selection actions.
- **Clickable OSC 8 terminal links**: Rendered URLs in assistant replies and UI outputs are wrapped in OSC 8 hyperlinks for `Cmd+Click` / `Ctrl+Click` across supported terminals.
- **REPL upgrades & Extension API v2**:
  - **`Ctrl+R`** interactive fuzzy history search (`HistorySearchPanel`).
  - **`Alt+E`** / **`/edit`** external `$EDITOR` prompt editing.
  - **`/repl`** interactive 4-tab inspector (`Overview`, `Keybindings`, `Extensions`, `Triggers`).
  - Additive Extension Runtime API surfaces (`ui.registerSelectionAction`, `ui.notify`, `composer.registerMentionProvider`, `composer.registerInputTransform`) and native flicker-free `FullScreenInset` extension views.
- **Custom Tools system prompt catalog**: User/project meta-tools created via `create_meta_tool` are automatically summarized in `## Custom Tools` so the agent remembers and prefers them across future sessions.
- **ACP plan updates & live reasoning preview**: `todo_write` updates emit ACP `session/update` `plan` events for Desktop's task checklist (#787), and `StreamingResponsePreview` streams `<think>`/`<thinking>` blocks and reasoning deltas live (#777).
- **Local & custom provider improvements**: Streaming with split first-token/idle timeouts (#776), cache-stable fixed tool sets (#775), `reasoning_content` round-tripping across tool calls (#781), `reasoningEffort` forwarding (#779), and compact on-demand skills/MCP trimming for local providers (#778).

### Performance

- 20 composer responsiveness & startup optimizations: separated stable full-screen transcript history from streaming tail, deferred workspace scans out of startup wait, cached `TextBuffer` cursor offsets per revision, four-bucket file mention ranking, deduplicated concurrent git/workspace scans, and memoized Swarm/Dream panels.

### Fixed

- Wired `timeout` through `run_command` and `shell` schemas/executors, enabled process-group isolation on signal/timeout, and added a wall-clock deadline abort controller in `CodeModeRunner` so nested commands inside `run_tool_script` cannot hang indefinitely (#804).
- Honored `AUTOHAND_CONTEXT_WINDOW` consistently across `/model` switches (#801) and read custom models' per-model `models[].contextWindow` at startup (#785).
- Fixed `search_replace` (`applySearchReplaceBlocks`) to parse exact standalone marker lines and handle nested git merge conflict markers without mangling files (#791).
- Stripped ANSI escape codes and terminal-width padding from tool observations sent to the model (#784).
- Rejected direct code-mode calls to unoffered tools with actionable schema + `run_tool_script`/`tool_search` guidance (#783).
- Moved `[Session Bootstrap]` runtime context before conversation history instead of after tool results (#782).
- Recorded the agent's own successful edits (including newly created files) in `ReadSessionLedger` (#780).
- Framed commit checkpoint review as a pre-execution gate, skipped bare `git add`, and excluded checkpoint refusals from the Tool Failure Guard counter (#773).
- Updated `docs/config-reference.md` to document `auto` and all current Autohand AI Cloud models (#786).
- Fixed embedded WebAssembly image codec fallback when `sharp` cannot load (#772), loop-guard retry handling (#771), Windows skill package permission verification (#770), and OpenRouter response body timeouts (#691).

## Unreleased (prior)

### Added

- `autohand squad server` starts the Squad web server, installing the Squad runtime first if needed; `autohand squad server-status` and `autohand squad server-stop` check and stop it. `serve`, `serve-status` and `serve-stop` work too. Before, `autohand squad serve` did not start the server.

### Fixed

- `/goals pause`, `clear`, `complete` and `resume` act on the goal shown when you typed them, even while a turn is running. Pausing stops the running goal and keeps later goals queued.
- `/goals`, `/goals view` and `/goals queue` open while the agent is working.
- Auto mode keeps working on the active or next queued goal after failed project checks, and blocks it after three retries with the same failures and no new checkpoint progress.
- A goal waits up to two minutes for the lanes it opened before checking its work. A timeout lists the unfinished lanes and leaves the goal waiting for `/goals resume`. Reports that arrive later appear without starting another turn.
- Code mode shows the evidence fields, allowed statuses and exact criterion wording needed to complete a goal, and completion errors show the expected format and the approved criteria.
- File-writing hints show `path` and `contents`, and tool errors name a misspelled argument.
- Code mode hides examples for tools blocked during planning.
- The lead handles `/agents` and generic fan-out requests itself; naming a specialist still routes to that role. Specialists keep the approved checkpoint when a goal resumes.
- The status line names running specialists, restores the previous activity when they finish, and shows elapsed time from the start of the turn.
- Shell tools keep each argument intact in nested commands such as `bash -lc "…"`, in approval prompts and in output, including fish.
- Shell tools ask for a single command string when the shell or a Windows batch file cannot pass a separate argument safely.
- Non-interactive commands get end-of-input immediately, so a command that reads standard input no longer hangs the session. Live shell output keeps terminal colours.
- Imported Claude permissions recognise commands such as a Git commit whose message has spaces.
- Moving a session from YOLO or Auto back to Edit or Plan over ACP asks for approval again. It used to stay unrestricted.

## 0.9.16 - 2026-12-18

### Fixed

- `/mobile` uses a smaller terminal QR code for the same single-use pairing link. The four-module border remains intact so phones and tablets can scan it.

## 0.9.13 - 2026-12-02

### Added

- Autohand AI Cloud exposes each model’s supported reasoning efforts in ACP and `/model`, and sends the selected effort on subsequent requests.
- Gemini 4 Hydrogen, Carbon and Neon are recognized with low, medium and high effort and are available on Pro+, Max, Team and Enterprise.
- An interactive start offers a newer release before the session loads: Update now (installs it the way Autohand was installed, then starts it), Skip, or Skip this version. ACP and JSON-RPC (and so the SDK) receive an `updateAvailable` notification instead and are never blocked; `--prompt` prints one line on stderr. `ui.promptForUpdates`, `AUTOHAND_SKIP_UPDATE_PROMPT`, `AUTOHAND_UPDATE_COMMAND` and `AUTOHAND_RELEASES_API_URL` control it.
- Paired phones see the MCP servers the session runs: name, state, tool count and transport. Commands, URLs, headers, environment values and error text are never sent.
- Lanes: select a lane to watch it live and message it, with lane hooks and ACP methods. Code-mode models can open lanes through `run_tool_script`.
- Peer messaging is on by default, and arriving peer messages are acted on.
- `/sessions` and `/session` show their output in full-screen mode.
- Consecutive tool calls are grouped under one summary line, and tool and script results read as text under a tree branch.
- Autohand AI users are warned at 75, 90 and 95 percent of a usage window and at the limit.
- `/devices` shows the phone paired with the session and `/devices unpair` disconnects it. A connected phone is shown under the full-screen header instead of as a note above the composer.
- Kazakh (`kk`) display language, and complete pt-BR, es, ko, ja and ru translations (#758).
- A new `/goal` is confirmed in one line that expands to its details, instead of printing the whole goal record.
- Results with details say so: a hint row under the result shows that a click or Ctrl+O opens it.
- Script runs read "Running script" and "Ran script" in every supported language instead of `run_tool_script`.

### Fixed

- Keep the turn going when an attached image cannot be compressed.
- Treat a loop-guard stop during a session retry as a deliberate stop.
- Verify skill resource packages on Windows without POSIX permission bits.
- Release unread provider probe responses.
- Scroll the full-screen transcript with the mouse wheel while a turn is running, and on iTerm2; the wheel used to walk the prompt history.
- Open a result's details in place and return the view to where it was when they close, instead of jumping to the end of the transcript.
- Keep text the model streams ahead of a tool call on screen until the answer replaces it.
- Show a turn as working as soon as it is accepted, before its hooks and environment setup run.
- Place the feedback question directly above the completion summary.
- Close the open result with Ctrl+O before opening the latest one.
- Render `/changelog` release notes as markdown, showing only what changed: the greeting, compare link and install instructions are left out.
- Tell the phone which branch a paired session is on, so it stops waiting with "has not reported its current branch yet".
- Say how to turn peer messaging on when another session cannot receive a `:` message, instead of "cannot receive messages yet".
- Never offer a provider's safety verdict or reasoning tags as the next-prompt suggestion.
- Apply the reasoning effort chosen on the phone when it switches to an Autohand AI model (#769).
- Report the plan of the account that Autohand Cloud inference bills after a fresh sign-in.
- Deliver the startup update notice when the version check finishes before the agent is ready.
- Summarize a script result instead of printing its JSON payload.

## 0.9.12 - 2026-11-20

### Added

- `/agents` is a session command center with project grouping, filters, a details pane and session switching by keyboard or mouse. The previous live view is `/agents --live`.
- Experimental lanes: named background agents listed under the composer, behind the `cli_lanes` experiment.
- `/memories` settings screen, and `agent.useMemories` to keep stored memories out of the model context.
- `/usage` charts are selectable with the mouse and list the skills that were used.
- Stop hooks, RPC and ACP report `interrupted` and `needs_review` turn outcomes separately from `failed`.
- Pair the session with the native mobile app using `/mobile`, `/mobile(ios)`, `/mobile(android)`, `/ios` or `/android`.

### Fixed

- Replay a resumed session once, as it was shown live, instead of repeating tool narration.
- Keep the full-screen transcript still while a turn runs and when a message is sent.
- Select and copy transcript text with a visible highlight, and expand or collapse a tool result by clicking it.
- Inset the chat history two columns from the window edge while keeping the composer and footer on the edge.
- Report a turn stopped with Esc as interrupted, including its tool row.
- Report a delivered answer with an unresolved Moa review as needing review, not as a failed turn.
- Review a turn that changed no files even when earlier uncommitted work exceeds the review diff limit.
- Show `/permissions`, `/memory` and `/discovery` output in the full-screen transcript, with a reason when `/discovery` fails.
- Tell a tool script which tools exist and how to run a program when it calls an unknown tool.
- Update the status line after `/model` and show the same account plan as `/status`.
- Send LLM Gateway a source tag it accepts; requests were rejected with "Invalid x-source header" (#757, #763).
- Stop filing runs that reached their own `agent.budget` or `--max-*` limit as bugs (#767, #768).
- Keep replies in the configured `ui.locale`, English included, and never save a reply-language preference as a memory.

See [the 0.9.12 release notes](docs/changelog/whats-new-0.9.12.md) for details.

## 0.9.11 - 2026-11-12

### Added

- Configure delegated-agent request limits with `agent.subagentMaxIterations`; exhausted work returns partial findings and an explicit completion status.
- Answer ACP follow-up questions through capability-gated form elicitation, with cancellation and session-retirement cleanup.
- Choose Keenable in `/search`, onboarding or settings with your own API key. Search results use the selected provider, and keys remain masked in the terminal.
- Squad MCP now also manages agent profiles, abilities, extra project folders, skills, group chats, channel membership and scheduled routines.
- Squad is built in as an MCP connection. Select an agent in the running app with `/squad`, send it direct messages with `/message`, and read conversation history and delivery receipts. The connection also reads Squad artifacts and memories.

### Fixed

- Retain answer-only runtime commit identities when repository refs are packed, including worktree common-directory refs.
- Continue required completion review with disclosed session evidence when a large workspace diff exceeds its capture time budget.
- Apply supported anchored and numbered single-file patches, reject ambiguous or no-op changes, and authorize rewritten targets before editing.
- Preserve per-agent model, reasoning and explicit research-only scope; forward Code Mode image evidence once while retaining compact script-visible hints.
- Use compatible OpenAI endpoints, token limits, reasoning and sampling parameters; preserve configured reasoning on custom endpoints and bound token-parameter recovery to one resend.
- Keep malformed historical tool calls as readable context and enforce OpenRouter deadlines through complete response body reads.
- Use authoritative running llama.cpp context capacity without blocking composer startup or overriding explicit user limits.
- Send the Autohand identity and opaque per-conversation routing on official OpenCode Go endpoints, and avoid whole-turn replay after Managed Identity authentication failure.
- Stop automatic replay after storage-capacity failures, report unsaved-state risk, and recover valid project-history rows without rewriting original logs.
- Resolve built-in skills from encoded filesystem paths and preserve complete project associations for new Cursor imports containing spaces, percent signs or Unicode.
- Enforce bare all-tool denials for advertised and fabricated tools and automatic specialist preparation; ACP reports whether deny-all scope was activated.
- OpenAI-compatible fine-tuned and proxy models can recover once when their API requires a different completion-token parameter.
- Start chat and file work in ordinary folders without initializing Git or creating an ignore file. Existing repositories still show their branch; initialize Git only when you choose to use it.
- Keep the composer editable while restoring saved conversations, preserve drafts and early submissions, and wait for restored history before executing queued work.
- Prevent full-screen resize frames from accumulating in iTerm2 scrollback, preserve drafts and cursor edits, and relaunch compiled executables correctly inside tmux. Plain `--tmux` uses the current folder; `--worktree` and `--zit` request isolation explicitly.
- Restore the previous interaction mode after a Computer Use task while preserving manual mode changes, explicit permission denials, hooks, and restricted mode. MCP startup waits for the child process and decodes fragmented UTF-8 responses correctly.
- Continue the latest nonempty conversation in the current project, and keep background sync disabled until explicitly enabled. Disabling sync cancels queued and active work immediately.
- Bound command output sent to the model while retaining complete oversized output in private session artifacts. Configure the limit with `tools.maxCommandOutputChars` or `AUTOHAND_MAX_COMMAND_OUTPUT_CHARS`.
- Discover installed skills through a compact name index and load descriptions on demand. Keep approved completions to one confirmed reply instead of displaying the candidate before its required review.
- Require notarization checks for transported macOS CLI and trace binaries, and protect the existing CLI option contract with a committed snapshot.
- Preserve the active provider and model when removing another custom provider, and clear remembered local transport settings when restoring the cloud account.
- Bound OpenAI-family tool requests to 128 definitions, including delegated agents, and use compatible completion parameters for Azure reasoning models.

### Testing

- Exercise resize behavior through real tmux and native iTerm2, Ghostty, cmux, and VS Code windows in GitHub Actions, with the iTerm2 Python API disabled.

See [the 0.9.11 release notes](docs/changelog/whats-new-0.9.11.md) for details.

## 0.9.10 - 2026-11-04

### Added

- Opt-in adaptive skills load complete pinned instructions for the current task, display loading receipts, and retain skill references in paused goals. Registry discovery and local authoring remain available. Local learning and decision models have separate controls and remain off by default.
- Translate supported Claude Code permission rules during import, offer a dry-run preview, and discover default-profile skills in place with their resources.
- Unattended turns exit with status 77 at the first missing tool approval, including nested agents and specialist dispatch.

### Fixed

- Restore resumed-session input readiness and connect MCP in the background without resetting saved history. Paint the composer before background startup work finishes.
- Reduce resize flicker, preserve drafts and cursor placement, restore the composer after dialogs, and keep `/status` and `/sync` panels visible.
- Browse the complete slash-command menu with Up/Down. Steer queued input with Ctrl+S where Ctrl+Enter cannot be distinguished.
- Preserve newer settings and credentials when startup authentication finishes late. Serialize atomic configuration writes and preserve symlinked profiles.
- Reject stale observed-file edits, safely migrate legacy provider timeouts, and keep account quota handling scoped to first-party inference.
- Retain incomplete remote session history during sync and give actionable web-handoff errors without losing local conversations.
- Keep npm installation successful when optional Computer Use setup fails. Authenticate alpha release discovery when a GitHub token is available and retain API errors.

### Changed

- Reuse specialist pre-run results within a turn and keep programmatic tool contracts stable during long tasks.
- Describe `--bare` startup behavior explicitly in command help.
- Offer a useful folder orientation prompt after installation.

See [the 0.9.10 release notes](docs/changelog/whats-new-0.9.10.md) for details.

## 0.9.9

### Changed

- Persistent goals (`/goal`, `/goals` and `--goal`) are enabled by default. Existing explicit settings are preserved; `/experiments disable slash_goal` turns them off.

### Breaking

- `-c` means `--continue`. Use `--auto-commit` for auto-commit.
