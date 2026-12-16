# Composer responsiveness

## What blocked typing

On the first instruction, the CLI ran Git and fingerprinted each tracked and untracked file synchronously. In a checkout containing cloud-backed files, a timer scheduled for 15 ms fired after 25,909 ms. With asynchronous Git and two concurrent file reads it fired after 16 ms while capture continued for about 37.6 seconds. Both captures detected a file changing during the read and disabled automatic commits. These are individual event-loop measurements on a changing checkout. They do not measure model speed or establish a speedup for the scan itself.

The [session snapshot](../src/actions/gitSessionSnapshot.ts) now runs once across overlapping requests. The [instruction runner](../src/core/agent/InstructionRunner.ts) allows a standalone greeting to get a reply during capture. A coding task or [steering into tools](../src/core/agent/ReactLoopRunner.ts) still waits. A failed capture cannot authorize an automatic commit.

Separately, when the terminal delivered Enter and the next letter in a single read, the composer could turn `hey`, Enter, `joke` into `heyoke`. The [input handler](../src/ui/ink/AgentUI.tsx) now processes a single leading or trailing Enter in order, outside the bracketed paste channel.

## 20 further opportunities

These are candidates for measurement, in priority order within each group. Start with **1**, **2** and **8** for the first conversation. Keep the immediate input path synchronous so Enter, Tab and Escape always act on the latest draft.

### Time to the first reply

| # | Candidate | Check before shipping |
|---|---|---|
| 1 | Move the [workspace file scan](../src/core/agent/AgentLifecycleRunner.ts#L828) out of the shared manager wait. Await it at the first operation that needs the list. | With a stalled `git ls-files`, a greeting can complete. An early `@` refreshes when results arrive, and file-dependent requests see the correct workspace. |
| 2 | Apply the [MCP first-turn wait](../src/core/agent/AgentLifecycleRunner.ts#L995) to the first tool-capable request. A tool-free greeting can run while servers connect. | Test silent, instant and late servers. Session hooks still run once, startup messages keep their order and steering sees the same tools. |
| 3 | Share a running `git status -sb` between [startup suggestions](../src/core/agent/AgentLifecycleRunner.ts#L603) and [context assembly](../src/core/agent/AgentContextRuntime.ts#L383) when workspace, options and revision match. | Count child processes. Discard the result after settlement or an intervening write. Keep the porcelain snapshot separate. |
| 4 | Give the submitted prompt priority over the [startup suggestion request](../src/core/agent/AgentLifecycleRunner.ts#L598) if the two contend for a provider slot. | Hold the suggestion response open, submit, then release it. A stale suggestion must neither overwrite the draft nor suppress future suggestions. |
| 5 | Load the [extension registry](../src/index.ts#L3300) concurrently with the imports for reserved capabilities. | Compare empty, populated and invalid registries. Resolve collisions and register all custom flags before argument parsing. |
| 6 | Read each [instruction file](../src/core/agent/AgentContextRuntime.ts#L411) once, avoiding a separate existence check before the read. | Compare missing files, permissions, project and profile precedence, provider instructions and bare mode. Preserve error handling. |
| 7 | Measure the individual [development postinstall scripts](../package.json#L52) and overlap independent checks for optional helpers. Keep the frozen install and required patches. | Compare clean, unchanged and partially installed dependencies. Verify Ink cursor intent, PTY permissions, failure reporting and source-checkout opt-ins. |

### Keystrokes and suggestions

| # | Candidate | Check before shipping |
|---|---|---|
| 8 | Have [`syncInputFromBuffer`](../src/ui/ink/AgentUI.tsx#L1169) return the text and offset it just computed. Reuse both in immediate mention detection. | Count joins and cursor conversions per edit. Check emoji, combining marks, multiline edits and Tab in the same read. |
| 9 | Avoid the second [parent draft notification](../src/ui/ink/AgentUI.tsx#L1375) when the immediate callback already delivered the same text and peer metadata. | Count updates per key. Check initial input, changed callback identity, peer recipients, modal pause and resume. |
| 10 | Replace repeated [line copies and prefix scans](../src/ui/ink/AgentUI.tsx#L598) with a cursor offset maintained by [TextBuffer](../src/ui/textBuffer.ts#L84) or cached for one buffer revision. | Compare offsets with the existing calculation after paste, undo, cursor moves, history recall and edits inside long Unicode lines. |
| 11 | Reuse the [immediate autocomplete result](../src/ui/ink/AgentUI.tsx#L2577) in the React effects for an unchanged buffer and provider revision. | Test rapid Tab and Enter, background file or skill loading, directory updates, history navigation and dropdown dismissal. |
| 12 | Avoid allocating new empty arrays when [suggestion menus](../src/ui/ink/AgentUI.tsx#L1507) are already closed and empty. | Count React commits for plain text. Clear visible menus, selection indices and internal references when a trigger disappears. |
| 13 | Normalize paths and basenames once per [file list](../src/ui/mentionFilter.ts#L16) instead of lowercasing and splitting every filename for each letter. | Compare mixed case, Windows separators and workspace switches. Release the old index when the list changes. |
| 14 | Replace the [full sort of matching paths](../src/ui/mentionFilter.ts#L32) with four bounded rank buckets that retain the first matches in input order. | Compare exact ordered results against the current implementation on large lists, ties, empty seeds and varying limits. |
| 15 | Reuse a [sorted skill list](../src/ui/mentionFilter.ts#L65) for an empty `$` query until the catalog, activation state or locale changes. | Test late skill discovery, enable and disable actions, ordering and immediate acceptance. |

### Workspace I/O and rendering during a turn

| # | Candidate | Check before shipping |
|---|---|---|
| 16 | Share simultaneous [workspace collection](../src/core/agent/WorkspaceFileCollector.ts#L160) calls for one root, ignore filter and refresh generation. | Count invocations. A forced refresh must see new files and an old scan must never publish after a workspace switch. |
| 17 | Parse [Git file-list output](../src/core/agent/WorkspaceFileCollector.ts#L297) incrementally in bounded batches to reduce the final split, map and filter burst. | Split UTF-8 and line endings across chunks. Preserve ordering, filtering and complete-line behavior on timeout and failure. |
| 18 | Use directory entries with types in the [fallback walk](../src/core/agent/WorkspaceFileCollector.ts#L350) to avoid one extra metadata call per ordinary file. | Compare ignored directories, symlinks, unknown types, disappearing files and partial results at the scan deadline. Recheck directories before descent. |
| 19 | Skip identical [status updates](../src/ui/ink/InkRenderer.tsx#L927) before copying renderer state. Keep elapsed time, tokens, queue and spinner updates independent. | Count state updates during a long request. Verify live counters, Escape, caret position and resize while typing. |
| 20 | Separate stable history and expanded-output lookup from the streaming tail in [`fullScreenMessages`](../src/ui/ink/AgentUI.tsx#L2914). | Compare frame cost on long sessions. Check duplicate tool output, Ctrl+O, scrolling, live commands, final answers and notifications in order. |

## How to compare changes

Use a local scripted provider and the same workspace in each comparison. Record the time from launch to composer, key to visible character, Enter to provider request, and request to first reply separately. Run cold and warm starts in both inline and full-screen modes. Compare median and 95th percentile over repeated runs and require exact draft text and submission order.

The [startup terminal test](../tests/tuistory/mcp-startup.tuistory.test.ts) deliberately holds Git open while the user types. The [input history test](../tests/ui/ink/AgentUI.input-history.pty.test.ts) delivers Enter and the next letter together. Use both alongside [Git isolation](../tests/gitAutoCommit.isolation.test.ts), [steering](../tests/core/agent/ReactLoopRunnerStatus.test.ts) and [interruption](../tests/core/agent/InstructionRunner.command-mode.test.ts) checks.
