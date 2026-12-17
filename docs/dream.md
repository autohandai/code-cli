# `/dream` — Idle Async Repository Reflection & Memory Suggestions

## Overview

`/dream` turns idle CLI time into quiet, read-only background reflection. When an interactive session has no user or agent activity for a configurable idle threshold (default **10 minutes**), Autohand asynchronously reflects on the most recent repository changes (or broader improvement opportunities if the tree is clean) and saves actionable improvement suggestions into Autohand's existing `MemoryManager` (`source: 'dream'`, tag `'dream'`).

It **never modifies code, files, or git state**. The moment the user returns (any keystroke, draft edit, prompt submission, or slash command), dreaming stops immediately while persisting whatever complete reflection insights were already learned.

---

## Configuration

Configured under the `dream` block in Autohand's user or workspace config (`~/.autohand/config.{json,yaml,toml}` or `.autohand/config.{json,yaml,toml}`), and overridable via `--set dream.enabled=true` or `--set dream.idleTimeoutMinutes=15`:

```json
{
  "dream": {
    "enabled": true,
    "idleTimeoutMinutes": 10,
    "maxMemoriesPerDream": 3,
    "scope": "project",
    "screensaver": true
  }
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `enabled` | `boolean` | `true` | Enables automatic idle dreaming |
| `idleTimeoutMinutes` | `number` | `10` | Minutes of inactivity before starting a dream cycle (minimum `1`) |
| `maxMemoriesPerDream` | `number` | `3` | Maximum insights saved to memory per dream cycle (`1`–`10`) |
| `scope` | `'project' \| 'user'` | `'project'` | Target `MemoryManager` level for saved dream insights |
| `provider` | `string` | *(active)* | Optional dedicated provider for idle dreaming (e.g. `ollama`) |
| `model` | `string` | *(active)* | Optional dedicated fast/cheap/local model for idle dreaming |
| `maxDreamsPerDay` | `number` | `5` | Maximum automatic dream cycles per calendar day (`1`–`100`) |
| `maxTokensPerDream` | `number` | `1024` | Output token cap per dream reflection (`128`–`4096`) |
| `screensaver` | `boolean` | `true` | Shows an ambient idle screensaver above the composer while dreaming (dismissed immediately on any keypress) |

Disabled automatically under `--bare`, `--ephemeral`, or `--no-daemon`.

---

## v2 Upgrades

1. **Interactive Welcome-Back Review (`/dream review`)**: Surfaces a one-line status digest (`✦ Dreamed N ideas · /dream review`) when insights await review, and opens `DreamReviewPanel` with single-key actions: `a` (Act now as a prompt), `k` (Keep & promote to permanent project memory), `d` (Dismiss & record negative-preference fingerprint so rejected ideas are never re-suggested).
2. **NDJSON Streaming for Zero-Loss Interruption**: Streams dream insights line-by-line as NDJSON and persists each insight to `MemoryManager` immediately upon newline arrival.
3. **Richer Read-Only Evidence & Deduplication**: Gathers recent session tool/test errors, high-churn files, and `TODO`/`FIXME` lines in recently edited files alongside git diff/log, and injects existing & dismissed dream memories as *"do not repeat"* constraints.
4. **Evidence Anchors (`file:line` + `commitSha`) & Auto-Expiry**: Stores concrete `file:line` anchors and base `commitSha` with each dream insight; `/dream list`, `/dream review`, and `/dream prune` automatically detect and expire stale insights whose referenced files changed or vanished.
5. **Dedicated Cheap/Local Model & Daily Cap**: Supports `dream.provider`, `dream.model`, `dream.maxDreamsPerDay`, and `dream.maxTokensPerDream`.

---

## v3 Upgrades

1. **Ambient Dream Screensaver (`dream.screensaver`)**: While idle dreaming is active and the composer is empty, Autohand renders a subtle `<DreamScreensaver>` view above the composer showing active reflection lenses and saved insight count. Because composer input remains active, any keypress immediately stops the dream, persists streamed insights, dismisses the screensaver, and inserts the typed key with zero dropped characters.
2. **Parallel Reflection Lenses**: Splits background reflection across focused read-only lenses running in parallel so architecture, reliability, testability, and code-health observations are gathered concurrently without crowding a single prompt.
3. **Taste Learning (`.dream-taste.json` & Passive User Signals)**: Learns project preferences over time by recording `actOnDream` / `keepDream` / `dismissDream` review outcomes and passively capturing concise user preference or correction statements (e.g. `"always ..."`, `"prefer ..."`, `"don't ..."`) at zero LLM cost.
4. **Memory Consolidation**: Periodically deduplicates, merges, and prunes overlapping or stale dream memories so the project memory store stays crisp and high-signal across long sessions.

---

## Non-Interactive CLI Flags

Available in both interactive and non-interactive (`-p`, `--mode rpc`, etc.) invocations:

- `--dream` / `--dream on` — enable dreaming for this run (overrides config)
- `--dream off` / `--no-dream` — disable dreaming for this run (overrides config)

---

## State Machine & Activity Lifecycle

```
disabled ──(enable)──► armed ──(idle >= threshold)──► gathering ──► reflecting ──► saving ──► cooldown ──(activity)──► armed
                         ▲                                │              │            │
                         └───────(user activity / abort)──┴──────────────┴────────────┘
                                   (aborts LLM/git, persists any learned insights)
```

1. **Idle detection**: Any user activity (`onUserActivity` from Ink keystrokes/drafts, prompt submission, slash command, or `TurnActivity` becoming active) resets the idle timer.
2. **Read-only context gathering**: Inspects `git status -sb`, recent diff (`git diff HEAD` / `git log -n 3 --stat`), and bounded workspace context. No writes or tool side effects.
3. **Async reflection**: Calls the configured `LLMProvider` with an `AbortSignal` and a read-only reflection prompt asking for concrete, high-signal improvement suggestions (`[{ content, tags }]`).
4. **Graceful interruption**: If the user returns during `gathering`, `reflecting`, or `saving`:
   - `AbortController.abort()` fires immediately so the composer and next turn are never blocked.
   - Any complete reflection insights already parsed (or partially streamed JSON items) are persisted asynchronously to `MemoryManager` with `tags: ['dream', ...]` and `source: 'dream'` before the cycle settles.
5. **Cooldown**: After a dream completes without new user activity, the engine enters `cooldown` and will not re-dream until new user/agent activity occurs (preventing repeated idle API spend overnight).
6. **Resource cleanup**: `dispose()` clears the idle timer and aborts any in-flight dream on shutdown (`shutdownAgentRuntimeResources`).

---

## Slash Command (`/dream`)

| Command | Behavior |
|---|---|
| `/dream` / `/dream status` | Shows dream state (`armed`, `dreaming`, `cooldown`, `disabled`), idle timeout, last dream time, and saved insight count |
| `/dream on` | Enables idle dreaming for the session (and arms timer) |
| `/dream off` | Disables dreaming and stops any active dream (saving learned insights) |
| `/dream now` | Starts an async dream reflection immediately |
| `/dream list` | Lists saved dream improvement memories from `MemoryManager` |
| `/dream interval <minutes>` | Updates the idle threshold for the session |
