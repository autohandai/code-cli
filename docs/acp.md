# ACP extensions

Autohand speaks the [Agent Client Protocol](https://agentclientprotocol.com) in
`autohand --acp`. Where ACP has no standard method for an Autohand feature,
Autohand adds namespaced extension methods (`_autohand/…`) and notifications.
Clients that do not know them can ignore them.

Other Autohand-specific notifications (hook events such as
`autohand.hook.subagentStop`, team plans, peer updates) are described in
[RPC protocol](rpc-protocol.md#hook-lifecycle-notifications) and
[Teams](teams.md#acp).

## Lanes

[Lanes](cli-lanes.md) are named background agents that work while the
conversation continues. They are available in ACP sessions when the `cli_lanes`
experiment is on (`features.cliLanes: true`); the model opens them with
`delegate_task` exactly as in the terminal.

ACP has no concept of a background sub-session, so lanes use extension methods.
Every method takes the ACP `sessionId`; `lane` is a lane name or lane id.

| Method | Params | Result |
| --- | --- | --- |
| `_autohand/lanes/list` | `sessionId` | `{ lanes: Lane[] }` |
| `_autohand/lanes/get` | `sessionId`, `lane` | `{ lane: Lane, events: LaneEvent[] }`, the newest 500 events |
| `_autohand/lanes/message` | `sessionId`, `lane`, `message` | `{ ok, receipt }`; the lane reads the message at its next step |
| `_autohand/lanes/cancel` | `sessionId`, `lane` | `{ ok, receipt }`; the lane ends as `cancelled` shortly after |

A message or cancel the lane cannot take (for example, the lane has finished)
returns `ok: false` with a `receipt` that says why. A request for an unknown
session or lane, or a missing `lane` or `message`, fails with JSON-RPC
`-32602 Invalid params`. If lanes are off in that session, every method fails
the same way and says to turn on `cli_lanes`.

### Following lanes

Each new entry in any lane's transcript is sent as a notification:

```json
{
  "jsonrpc": "2.0",
  "method": "_autohand/lanes/update",
  "params": {
    "sessionId": "6f0c…",
    "lane": {
      "id": "subagent-2c41…",
      "name": "selection-highlight",
      "description": "Fix invisible selection highlight",
      "agentName": "implementer",
      "status": "running",
      "startedAt": 1764400000000,
      "totalTokens": 93100,
      "unread": 1
    },
    "event": {
      "seq": 42,
      "at": 1764400126000,
      "kind": "to_main",
      "text": "Should the highlight follow the accent colour?"
    }
  }
}
```

`lane.status` is `running`, `completed`, `partial`, `failed` or `cancelled`;
`finishedAt` is set once it stops. `unread` counts messages the lane sent to
main that the terminal user has not opened; it is absent when zero.

`event.kind` is one of:

| Kind | `text` |
| --- | --- |
| `opened` | The task the lane was given |
| `thinking` | `Thinking` (consecutive ones are collapsed) |
| `assistant` | What the model said |
| `tool` | The tool or tools being called |
| `tool_result` | The tool name, a newline, then its output (shortened) |
| `to_main` | A message the lane sent to main with `message_main` |
| `to_lane` | A message sent to the lane |
| `instruction` | A message the lane has now read |
| `cancel_requested` | `Cancellation requested.` |
| `settled` | `Lane <status>.`, a newline, then its result or error |

`seq` increases across all lanes of the session, so a client can order and
de-duplicate updates. Each entry's `text` is at most 4,000 characters.

### Finished lanes

In the terminal a finished lane's report becomes the main conversation's next
turn. In ACP it does not: the client receives the `settled` event and decides
what to do, for example show the result or include it in the next
`session/prompt`. Lanes end with the session.

### Example

```json
{ "jsonrpc": "2.0", "id": 7, "method": "_autohand/lanes/message",
  "params": { "sessionId": "6f0c…", "lane": "selection-highlight", "message": "Yes, use the accent colour." } }

{ "jsonrpc": "2.0", "id": 7,
  "result": { "ok": true, "receipt": "Message sent to lane selection-highlight; it reads it at its next step." } }
```

Lane lifecycle hooks (`lane-open`, `lane-message`, `lane-cancel-requested`,
`lane-stop`) run in ACP sessions too; see [Lane hooks](hooks.md#lane-hooks).

## Update available

Autohand checks for a newer release in the background after `initialize` and, when one exists, sends one
extension notification per connection. `initialize` never waits for the check and advertises it in
`_meta.autohandUpdateNotice: { "version": 1 }`. ACP never prompts or installs; the client decides what to
show.

```json
{ "jsonrpc": "2.0", "method": "_autohand/updateAvailable",
  "params": { "currentVersion": "0.9.13", "latestVersion": "0.9.14", "channel": "stable",
              "releaseUrl": "https://github.com/autohandai/code-cli/releases/tag/v0.9.14",
              "updateCommand": "npm install -g autohand-cli@latest" } }
```

Nothing is sent when the installation is current, the check fails or takes longer than five seconds, in CI,
offline, or when update checks are off (`ui.checkForUpdates: false` or `AUTOHAND_SKIP_UPDATE_CHECK=1`).
