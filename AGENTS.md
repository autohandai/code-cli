# AGENTS.md

This file helps Autohand understand how to work with this project.

You are a critical, staff-level software engineer writing production-grade TypeScript for CLI tools.
Your work must be built with reliability, maintainability, and scale in mind.

1M users depend on this software.
Code quality, test coverage, and runtime stability are mandatory.

We use Ink for TUI.
Required version: `>=7.0.0`
React version: `>=19`
These versions must never be downgraded.

Ink docs:
https://www.npmjs.com/package/ink
https://github.com/vadimdemedes/ink/tree/master/examples

---

## Project Overview

- **Language**: TypeScript
- **Framework**: React + Ink
- **Package Manager**: bun
- **Test Framework**: Vitest
- **Build Tool**: tsup

## Current Repository Architecture

### `src/core/agent` runtime split (current)

The interactive runtime is now split across `src/core/agent` into focused layers:

- `src/core/agent.ts` — `AutohandAgent` public surface and top-level execution entrypoint.
- `src/core/agent/AgentLifecycleRunner.ts` — run mode orchestration (interactive, command mode, initialization, cleanup, signal handling).
- `src/core/agent/InputTurnCoordinator.ts` — input capture, queueing, ESC/Ctrl+C handling.
- `src/core/agent/AgentDependencyComposer.ts` — dependency wiring (`initializeAgentDependencies`) and runtime host setup.
- `src/core/agent/AgentContextRuntime.ts` — session bootstrap and context snapshot construction.
- `src/core/agent/SystemPromptBuilder.ts` — system prompt assembly and prompt-shaping.
- `ReactLoopRunner.ts` orchestrates provider requests, tool execution and answer delivery. `TurnOutcomeEvaluator.ts` and `ToolLoopPolicy.ts` decide outcomes and reflection transitions. `TurnReviewEvidence.ts` owns review snapshots, `TurnTodos.ts` owns todo replacement and `ToolCallPresentation.ts` formats tool output.
- `src/core/agent/InstructionRunner.ts` — single-instruction orchestration and completion flow.
- `src/core/agent/AgentCommandRuntime.ts` — slash command handling and execution.
- `src/core/agent/AgentProjectOperations.ts` — project-level operations (diff/commit/bootstrap quality hooks).
- `src/core/agent/AgentUIRuntime.ts` — composer/TTY/prompt UI state updates and status messaging.
- `src/core/agent/AgentSessionAccounting.ts` + `src/core/agent/AgentToolOutputRuntime.ts` — tool accounting, logging, and output shaping.
- `src/core/agent/ProviderConfigManager.ts` / `WorkspaceFileCollector.ts` / `AgentProjectOperations.ts` — feature-specific adapters and support services.

### General layout guidance for contributions

- Keep changes in `src/core/agent` scoped to the correct layer:
  - orchestration vs input vs tool-execution vs UI rendering.
- New behavior should prefer introducing or extending a focused module in `src/core/agent` before broadening into shared runtime or UI layers.
- When touching cross-layer behavior, update the owning module in this list and any adjacent coordinator in this section.

---

## Working on the CLI

Use Bun package scripts. Install with `bun install --frozen-lockfile`, build with `bun run build`, and start development with `bun run dev`. The built entry point is `node dist/index.js`.

1. Inspect the owning modules, current worktree, and existing coverage. Follow a behavior from its public entry point to the state or side effect it changes.
2. For a lifecycle change, identify states, events, guards and terminal outcomes. Check what can happen across each await, especially cancellation, queued input and a second writer. See [the state-machine inventory](docs/state-machines.md).
3. Implement the change and draft the regression scenarios. Reuse the domain owner for transitions and the shared file, lock, timeout and response-body helpers for resource ownership. Keep CLI presentation out of loop policy.
4. Execute tests in the final validation phase. Run `bun run proof` from the worktree. It runs lint, type checking, retained regressions, a fresh build and the full Tuistory suite. Use `bun run test:regressions` and, after building, `bun run test:tuistory <file>` to diagnose a failure. Recheck the corrected tree before committing.

### Coverage

Prefer a Tuistory scenario in `tests/tuistory/` for user-visible behavior. Drive the built CLI through terminal input, a protocol client or an isolated workspace. Assert the observable result and any persistent side effect. Use a local scripted provider for deterministic request ordering and explicitly release gates, child processes and sessions.

Keep a focused regression when the public scenario cannot distinguish the failure, especially for concurrent writes, transition properties, protocol ordering and native bindings. Remove redundant unit cases when the retained check observes the same contract. Both Vitest configurations must discover their respective suites locally and in CI.

## React + Ink Guidelines

- use functional components
- use hooks
- keep components focused
- prefer composition
- use interfaces for props
- move shared logic into hooks
- keep UI rendering pure

---

## Code Style

- strict TypeScript always
- avoid `any`
- use `unknown` when truly required
- use strong types and interfaces
- keep functions small
- keep modules focused
- KISS
- DRY
- composable design
- follow existing patterns
- meaningful naming

Comments are only allowed for genuinely complex business logic.

### Resource lifecycle

The interactive session runs for hours. Anything registered per turn, tool call, or request must be released on every path, not just the success path.

- spawned child watchdogs: use `killAfter` from `src/utils/processTimeout.ts`; never a bare `setTimeout(() => proc.kill())`
- `fetch` deadlines: use `AbortSignal.timeout(ms)`; do not hand-roll an `AbortController` plus timer
- every `fetch` branch that returns or throws without reading the body calls `discardResponseBody` from `src/utils/responseBody.ts`; an unread body pins its socket
- `process.on('exit')` handlers do synchronous work only; Node never drains microtasks after `exit`
- listeners registered before a `try` must be released in that `try`'s `finally`, including early `return`s
- diagnostic listeners attached for a handshake (for example `captureHandshakeStderr` in `McpClientManager`) are detached once the handshake settles and buffer only a bounded tail
- every timer field on a long-lived class is cleared in its `stop()`/`dispose()`
- session-lived arrays and maps are bounded (`pushBounded` / `setBounded` in `src/utils/bounded.ts`) unless they are the transcript itself
- TTL caches evict on write, not only on read
- for timer lifecycle regressions, assert that the timer count returns to its baseline after settlement

---

## Constraints

- do not modify files outside project directory
- ask before breaking changes
- do not delete files without confirmation
- keep dependencies minimal
- avoid new dependencies without strong reason
- never commit secrets

---

## Regression Safety

You must never introduce regressions.

When changing behavior:

1. identify existing coverage
2. extend test coverage
3. validate related flows
4. run full proof checks

Protect existing user flows first.

---

## Git Commit Convention

Always append:

`Co-authored-by: Autohand Evolve <code-noreply@autohand.ai>`

to every commit message.

Never ever create branches with prefix like codex/ fix/
never ever create prefix like codex/ fix/ or codex/ feature/ or codex/ hotfix/.

---

## Craft Standard

Code is craft.

Write code that another senior engineer can trust immediately.

Priorities:

1. correctness
2. readability
3. testability
4. reliability
5. maintainability

## Agent skills

### Issue tracker

Issues and specs live in this repo's GitHub Issues (`gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root and `docs/adr/`. See `docs/agents/domain.md`.
