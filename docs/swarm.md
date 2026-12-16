# `/swarm` — Coordinated Multi-Agent Message-Board Swarms

## Overview

`/swarm` brings `agy` CLI's shared-message-board multi-agent swarm model natively into Autohand CLI, built directly on Autohand's existing primitives:

- **Execution & steering**: `SubAgent` (`src/core/agents/SubAgent.ts`), `AgentRunStore`, and `SessionThreadBudget`
- **Model selection & live switching**: `TeamModelPolicy` (`resolveTeamModelAssignment`, `createTeamMemberProvider`) and `modelCatalog`
- **Workspace isolation**: `WorktreeManager` (`src/actions/worktree.ts`) and `prepareCoordinatedSessionWorktree` (`src/utils/sessionWorktree.ts`)
- **TUI**: In-place bottom takeover panel (`SwarmPanel.tsx`, mirroring `TeamPanel.tsx` and `AgentRunsPanel.tsx`) + live `StatusLine` segment + `:alias` local target steering

---

## Core Concepts

### 1. Shared Message Board
All members (`coordinator`, `user`, and named workers) communicate on a single bounded message board (`MAX_SWARM_BOARD_POSTS = 500`).
- Posts may contain `@<name>`, `@coordinator`, or `@all` mentions.
- Mentioning a `waiting` or `stopped` worker wakes it up immediately with the unread mentions.
- Mentioning a `working` worker queues the post so it is delivered as soon as the current turn completes.
- Mentioning `@coordinator` or `@all` from a worker delivers a summary notification back to the lead session (via the same unechoed queued-instruction mechanism used by `LaneManager`).

### 2. Roster & Member States
Worker names must be lowercase, start with a letter or digit, be 1–24 characters of `[a-z0-9_-]` (including any `-<k>` suffix), and must not be `all`, `coordinator`, or `coordinator-*`.

| State | Meaning |
|---|---|
| `waiting` | Asleep on the board, costing nothing until `@mention`ed |
| `working` | Actively running a turn |
| `stopped` | Unloaded/paused; an `@mention` revives it |
| `killed` | Permanently terminated and its isolated workspace deleted; cannot be revived |

### 3. Workspace Modes
| Mode | Behavior |
|---|---|
| `inherit` (default) | Shares the caller's workspace (ideal for readers, reviewers, verifiers) |
| `share` | Dedicated git worktree of the repository via `prepareCoordinatedSessionWorktree` (or Zit workspace when `--zit` is enabled) |
| `branch` | Isolated git worktree on a dedicated branch `swarm/<name>-<id>` (or Zit workspace when `--zit` is enabled) |
| `zit` | Dedicated Zit workspace via `prepareSessionZit` (`zit materialise`) with `buildZitSessionInstructions`; landed via `finishSessionZit` (`zit record --dispose`) |

`kill` permanently deletes `share`, `branch`, and `zit` isolated workspaces and never touches `inherit` workspaces.

---

## v2 Upgrades

1. **Persistent Swarms & Crash/Restart Revival (`SwarmStore`)**: Persists `roster.json`, `board.jsonl`, `plan.json`, and `workers/<name>.history.json` under `~/.autohand/sessions/<id>/swarm/`. On restart, previously live workers restore as `stopped` and revive on `@<worker>` with their conversation memory and existing worktree/Zit workspace intact.
2. **One-Command Worktree & Zit Landing (`/swarm diff`, `/swarm merge <worker>`)**: Inspects per-worker diffs and lands `share`/`branch` worktrees via `CommandCoordinationGate` (or records `zit` workspaces via `finishSessionZit`) with an optional test gate before `kill`, posting conflict details to the board on failure.
3. **Zero-LLM Stall Watchdog & Quota/429 Auto-Fallback**: Lightweight timer detects stalled `working` workers or silent deadlocks and nudges the exact stuck member; on HTTP 429 / quota errors, automatically switches the worker to the configured `fallbackModel` via `swarm model` (keeping conversation history) and retries.
4. **Live Streaming Worker Inspection + `swarm plan` Tool**: `Enter` on a `working` worker in `SwarmPanel` streams live tool calls, file edits, and thinking events; `Ctrl+S` toggles `SwarmPanel`; `swarm` supports `action: 'plan'` for live Plan tab updates.
5. **Token & Cost Budgets**: Enforces swarm-wide and per-worker `maxTokens` / `maxCostUsd` guardrails with live burn rate in `SwarmPanel` and `StatusLine`.

### 4. Ownership & Helper Workers
- Workers may call `swarm` (`status`, `models`, `add`) to spawn helpers for their own work.
- A worker may `model` or `kill` **only** itself (`model`) or the helpers it added (`addedBy === caller`).
- Killing a worker does **not** kill its helpers.
- The `coordinator` may `model` or `kill` any worker, and `title` is coordinator-only.

---

## Tool Surface

When a swarm is active, two tools are registered in `ToolManager`:

1. **`swarm`** — actions:
   - `status`: lists every member, owner, model, workspace mode, and state.
   - `models`: lists selectable models (`all: true` lists all runnable catalog models).
   - `add`: spawns a single worker (`name`), `n` homogeneous copies (`<name>-1..n`), or a sharded group (`tasks: string[]`), pinned to `model` (defaults to caller's model), optional `fork: "<member>" | "coordinator"`, `workspace: "inherit" | "share" | "branch"`, and posts `brief` publicly as an `@mention`.
   - `model`: switches a `waiting` or `stopped` worker, a `<name>-<k>` group by base name, `all` managed live workers, or self to another model while preserving conversation history.
   - `kill`: permanently ends a worker and removes its `share`/`branch` worktree.
   - `title`: sets the swarm title for the UI (coordinator only).
2. **`swarm_post`** — `{ message: string }` posts publicly on the shared message board and wakes any `@mention`ed members.

---

## Slash Command (`/swarm`)

| Command | Behavior |
|---|---|
| `/swarm <goal>` | Starts a swarm (if not active), activates `swarm`/`swarm_post` tools, opens the live status badge, and submits the goal to the coordinator |
| `/swarm` | Opens `SwarmPanel` if a swarm is active, otherwise prints concise usage |
| `/swarm view` / `/swarm hide` | Toggles the interactive `SwarmPanel` bottom takeover |
| `/swarm status` | Prints roster status table and board count |
| `/swarm board [limit]` | Prints recent shared board posts |
| `/swarm post <message>` | Posts directly to the board as `user`, waking any `@mention`ed workers |
| `/swarm models [--all]` | Lists available models for workers |
| `/swarm model <target\|all> <model>` | Switches model for a worker, `<name>-<k>` group, `all`, or `coordinator` |
| `/swarm kill <name>` | Permanently terminates a worker and deletes its worktree |
| `/swarm title <title>` | Sets the swarm title |
| `/swarm shutdown` | Shuts down the active swarm and cleans up all worktrees |

---

## TUI Integration

- **`SwarmPanel.tsx`**: In-place bottom takeover panel (same input-isolation pattern as `TeamPanel` and `AgentRunsPanel`) with tabs for **Roster** (`1`), **Board** (`2`), and **Plan** (`3`), `↑/↓` navigation, `Enter` detail inspection, `m` inline `@worker` message composer, `k` kill confirmation, `s` shutdown confirmation, and `Esc` close.
- **`StatusLine.tsx`**: Compact live badge `swarm: <title> · N working · M waiting · /swarm view`.
- **`:alias` & `/agents view`**: Every active swarm worker is mirrored in `AgentRunStore`, making it visible in `/agents view` and directly steerable via `:worker-name <message>`.
