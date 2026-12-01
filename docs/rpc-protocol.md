# JSON-RPC 2.0 Protocol Reference

Autohand supports a JSON-RPC 2.0 protocol for IDE integration (VS Code, Zed, etc.). This document describes the protocol for building extensions and clients.

## Overview

Managed Computer Use publishes `autohand.hook.computerUseStart`, `autohand.hook.computerUseProgress`, `autohand.hook.computerUseError`, and `autohand.hook.computerUseStop`. They carry `runId`, `status`, and `timestamp`; action events also carry `tool`, `toolCallId`, and a human-readable `action`. Settled actions include `success` and `duration`; stop includes `toolCallsCount` and the run duration. Progress can be `unverified` even when transport delivery succeeded. These observer notifications remain available when shell hooks are disabled. See [Computer Use lifecycle hooks](computer-control.md#lifecycle-hooks) for status semantics.

Computer Use action failures emit `autohand.hook.computerUseError` after failed progress, with `runId`, `toolCallId`, `tool`, `action`, `status: "failed"`, `success: false`, `error`, `duration`, and `timestamp`. Cancellation and unverified delivery do not emit this notification. Recovery may still finish the run normally.

Communication uses newline-delimited JSON over stdio:
- **stdin**: Client sends requests to Autohand
- **stdout**: Autohand sends responses and notifications to client
- **stderr**: Debug logs (not part of protocol)

## Blueprint restricted profiles

Blueprint integrations use dedicated RPC profiles. They are not aliases for
the general agent or `--bare`.

### Answer-only launch

```bash
autohand \
  --mode rpc \
  --answer-only \
  --restricted \
  --client-context blueprint
```

All four values are required. The process constructs no agent, tool manager,
browser bridge, hooks, MCP client, memory manager, telemetry/background
worker, or persisted agent session. It accepts only
`autohand.runtimeInspect` and `autohand.answer`. Any other method, including a
permission response or normal prompt, is a terminal `profile_violation`.
Batch requests and id-less calls are disabled.

`autohand.runtimeInspect` accepts no parameters and is passive. It returns:

```typescript
{
  cliVersion: string;
  answerContractVersion: 1;
  cliIdentity: {
    invocationPath: string;
    resolvedPath: string;
    symlinkChain: Array<{ path: string; target: string }>;
    package: { name: string; version: string; commit?: string };
    artifacts: Array<{ path: string; size: number; sha256: string }>;
    identityHash: string;
  };
  providerId: string;
  model?: string;
  authentication: 'not_required' | 'configured' | 'missing' | 'unknown';
  clientContext: 'blueprint';
  answerOnly: true;
  permissionMode: 'restricted';
  toolsEnabled: false;
  hooksEnabled: false;
  mcpEnabled: false;
  memoryEnabled: false;
  sessionPersistenceEnabled: false;
  inferenceDestination:
    | { kind: 'in_process'; provider?: string }
    | { kind: 'local_subprocess'; provider: string }
    | { kind: 'local_service'; provider: string; origin: string }
    | { kind: 'hosted'; provider: string; origin?: string }
    | { kind: 'opaque' };
}
```

Inspection reads resolved local configuration and hashes executed artifacts.
It does not construct a provider, list models, probe authentication, consume
tokens, or make a network request. Endpoint provenance contains only a
normalized origin; credentials, paths, and query strings are never returned.
Custom and unknown extension providers are `opaque`.

`autohand.answer` takes the classified envelope itself as params:

```typescript
{
  contractVersion: 1;
  policyHash: string; // 64 lowercase hex characters
  artifacts: Array<{
    id: string;
    class:
      | 'code' | 'source_snippet' | 'symbol' | 'repository_path'
      | 'comment' | 'diff' | 'lineage' | 'rationale'
      | 'design_record' | 'document_chunk' | 'media_chunk'
      | 'binary_media' | 'credential';
    content: string;
  }>;
  outputSchema: {
    type: 'object';
    additionalProperties: false;
    properties: Record<string, unknown>;
    required: string[];
  };
}
```

The serialized envelope is limited to 8 KiB and 64 artifacts. Generated
output is limited to 64 KiB, must be one complete JSON value, and must match
`outputSchema` without dropped or extra fields. The success result is:

```typescript
{
  contractVersion: 1;
  result: unknown;
  providerId: string;
  model?: string;
  inferenceDestination: InferenceDestination;
}
```

Under the current evidence policy, `hosted`, `local_service`, and `opaque`
destinations are blocked before provider construction. The existing Ollama,
llama.cpp, MLX, and Autohand Local providers are loopback
`local_service` transports, not `local_subprocess` transports. A missing
eligible provider is an explicit blocked/setup outcome; it never produces
canned answer text.

The canonical schema and byte-identical vectors are:

- `schema/blueprint-answer-contract-v1.schema.json`
- `schema/blueprint-answer-contract-v1.valid.json`
- `schema/blueprint-answer-contract-v1.invalid.json`

### Setup-only launch

```bash
autohand \
  --mode rpc \
  --setup-only \
  --restricted \
  --client-context blueprint
```

`--setup-only` and `--answer-only` are mutually exclusive. Setup-only accepts
only the following scoped device-authorization calls:

- `autohand.login.begin` with
  `{ "contractVersion": 1, "trafficClass": "autohand_device_authorization" }`;
- `autohand.login.poll` with `{ "contractVersion": 1, "sessionId": "..." }`;
- `autohand.login.cancel` with the same session params.

Begin returns only `contractVersion`, an opaque 128-bit `sessionId`,
`userCode`, the API-supplied allowlisted `verificationUriComplete`,
`expiresAtUnixMs`, and `pollAfterMs`. The API device code remains in the CLI
process. Poll returns a closed `pending`, `authorized`, `expired`,
`cancelled`, or `failed` status. A failed status carries the typed safe
`problem: { code, message, retryable }`; it never contains a token, device
code, raw API body, or credential. `authorized` is returned only after the
existing Autohand config owner persists the credential successfully.

The CLI calls the canonical API routes below. New API device-auth requests use
schema version 2, whose API-returned browser challenge is exactly
`https://autohand.ai/signin?user_code=XXXX-XXXX`. The CLI also validates and
preserves legacy schema-version-1 challenges containing only signed `continue`
and matching `user_code` parameters so already-issued sessions can drain.
`autohand-cli` remains the wire-protocol client ID; Blueprint is the
presentation client type for this setup flow.

```text
POST https://api.autohand.ai/v1/auth/cli/initiate
POST https://api.autohand.ai/v1/auth/cli/poll
POST https://api.autohand.ai/v1/auth/cli/cancel
```

Canonical setup schema and vectors:

- `schema/blueprint-setup-contract-v1.schema.json`
- `schema/blueprint-setup-contract-v1.valid.json`
- `schema/blueprint-setup-contract-v1.invalid.json`

### Typed restricted-profile errors

Startup errors have JSON-RPC id `null` and structured data:

```typescript
{
  kind: 'initialization_failed' | 'authentication_required' | 'profile_violation';
  stage: 'startup';
  retryable: boolean;
  providerId?: string;
}
```

The dedicated error codes are `-32010` initialization, `-32011`
authentication, `-32012` answer contract, `-32013` output limit, `-32014`
profile violation, `-32015` blocked inference destination, and `-32016`
invalid structured output. Locally observed `authentication: "configured"`
does not guarantee a later provider request will authenticate; run-time auth
failure remains a separate typed error.

## Protocol Basics

All messages follow JSON-RPC 2.0 specification.

### Request Format
```json
{
  "jsonrpc": "2.0",
  "method": "autohand.prompt",
  "params": { "message": "..." },
  "id": 1
}
```

### Response Format
```json
{
  "jsonrpc": "2.0",
  "result": { "success": true },
  "id": 1
}
```

### Notification Format (no id, no response expected)
```json
{
  "jsonrpc": "2.0",
  "method": "autohand.toolStart",
  "params": { "toolId": "...", "toolName": "..." }
}
```

---

## Client Methods (Client -> Server)

### `autohand.prompt`
Send a user instruction to the agent.

**Parameters:**
```typescript
{
  message: string;
  context?: {
    files?: string[];
    selection?: {
      file: string;
      startLine: number;
      endLine: number;
      text: string;
    };
  };
  images?: Array<{
    data: string;      // Base64-encoded
    mimeType: string;  // image/png, image/jpeg, image/gif, image/webp
    filename?: string;
  }>;
}
```

**Result:**
```typescript
{ success: boolean }
```

### `autohand.abort`
Abort the current operation.

**Parameters:** None

**Result:**
```typescript
{ success: boolean }
```

### `autohand.reset`
Reset the conversation context.

**Parameters:** None

**Result:**
```typescript
{ sessionId: string }
```

### `autohand.getState`
Get current agent state.

**Parameters:** None

**Result:**
```typescript
{
  status: 'idle' | 'processing' | 'waiting_permission';
  sessionId: string | null;
  model: string;
  workspace: string;
  contextPercent: number;
  messageCount: number;
}
```

Autohand AI state snapshots report `model` as the active Cloud or Local model, for example `fantail`, `moa`, or `mlx-community/Qwen2.5-Coder-7B-Instruct-4bit`. Clients can infer provider `autohandai` from configured provider state, `fantail`, `moa`, and `autohandai/*` IDs.

### `autohand.getSupportedModels`
Return models that SDK and ACP clients can present for switching.

**Parameters:** None

**Result:**
```typescript
{
  models: Array<{ id: string; displayName: string }>;
}
```

The list includes Autohand AI Cloud models: `fantail` and `moa`.

### `autohand.modelSet`
Set the active model for SDK/client-driven sessions.

**Parameters:**
```typescript
{ model: string }
```

`fantail`, `moa`, and `autohandai/*` model IDs are treated as Autohand AI models. SDK Cloud clients must provide API-key-backed provider configuration through startup/apply flag settings rather than relying on CLI account auth.

### `autohand.getMessages`
Get conversation history.

**Parameters:**
```typescript
{ limit?: number }
```

**Result:**
```typescript
{
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    timestamp: string;
    toolCalls?: Array<{
      id: string;
      name: string;
      args: Record<string, unknown>;
    }>;
  }>;
}
```

### `autohand.permissionResponse`
Respond to a permission request.

**Parameters:**
```typescript
{
  requestId: string;
  allowed: boolean;
}
```

**Result:**
```typescript
{ success: boolean }
```

### `autohand.permissionAcknowledged`
Acknowledge receipt of a permission request.

**Parameters:**
```typescript
{ requestId: string }
```

**Result:**
```typescript
{ success: boolean }
```

### `autohand.changesDecision`
Accept or reject batched file changes.

**Parameters:**
```typescript
{
  batchId: string;
  action: 'accept_all' | 'reject_all' | 'accept_selected';
  selectedChangeIds?: string[];
}
```

**Result:**
```typescript
{
  success: boolean;
  appliedCount: number;
  skippedCount: number;
  errors?: Array<{ changeId: string; error: string }>;
}
```

---

## Server Notifications (Server -> Client)

### Session Lifecycle

#### `autohand.agentStart`
Session has started.

```typescript
{
  sessionId: string;
  model: string;
  workspace: string;
  timestamp: string;
  contextPercent: number;
}
```

#### `autohand.agentEnd`
Session has ended.

```typescript
{
  sessionId: string;
  reason: 'completed' | 'aborted' | 'error';
  timestamp: string;
}
```

#### `autohand.updateAvailable`
A newer Autohand release exists. Sent at most once per connection, in the background after the session
starts; nothing waits for it, and Autohand never prompts or installs in RPC mode. The SDK receives it as
an ordinary notification. Not sent when the installation is current, the check fails or takes longer than
five seconds, in CI, offline, or when update checks are off.

```typescript
{
  currentVersion: string;   // e.g. "0.9.13"
  latestVersion: string;    // e.g. "0.9.14"
  channel: 'stable' | 'alpha';
  releaseUrl?: string;
  updateCommand: string;    // the command that updates this installation
}
```

### Turn Lifecycle

#### `autohand.turnStart`
A new instruction is being processed.

```typescript
{
  turnId: string;
  sessionId: string;
  instruction: string;
  timestamp: string;
}
```

#### `autohand.turnEnd`
Instruction processing complete.

```typescript
{
  turnId: string;
  sessionId: string;
  stats: {
    tokensUsed: number;
    tokensUsageStatus?: "actual" | "unavailable";
    duration: number;
    contextPercent: number;
  };
  timestamp: string;
}
```

### Message Streaming

#### `autohand.messageStart`
LLM response started.

```typescript
{
  messageId: string;
  turnId: string;
  timestamp: string;
}
```

#### `autohand.messageUpdate`
Streaming content update.

```typescript
{
  messageId: string;
  delta: string;
  thought?: string;
  timestamp: string;
}
```

#### `autohand.messageEnd`
LLM response complete.

```typescript
{
  messageId: string;
  content: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
  }>;
  timestamp: string;
}
```

### Tool Execution

#### `autohand.toolStart`
Tool execution started.

```typescript
{
  toolId: string;
  parentToolId?: string; // set when a run_tool_script script made the call (see codemode.md)
  toolName: string;
  args: Record<string, unknown>;
  timestamp: string;
}
```

#### `autohand.toolUpdate`
Streaming tool output.

```typescript
{
  toolId: string;
  output: string;
  stream: 'stdout' | 'stderr';
  timestamp: string;
}
```

#### `autohand.toolEnd`
Tool execution complete.

```typescript
{
  toolId: string;
  parentToolId?: string; // set when a run_tool_script script made the call
  toolName: string;
  success: boolean;
  output?: string;
  error?: string;
  timestamp: string;
}
```

### Permission Requests

#### `autohand.permissionRequest`
Agent needs user approval.

```typescript
{
  requestId: string;
  tool: string;
  description: string;
  context?: {
    path?: string;
    command?: string;
    args?: Record<string, unknown>;
  };
  timestamp: string;
}
```

### Errors

#### `autohand.error`
An error occurred.

```typescript
{
  code: number;
  message: string;
  recoverable: boolean;
  timestamp: string;
}
```

### File Change Preview

#### `autohand.changesBatchStart`
Preview mode activated, changes will be batched.

```typescript
{
  batchId: string;
  turnId: string;
  timestamp: string;
}
```

#### `autohand.changesBatchUpdate`
Individual file change detected.

```typescript
{
  batchId: string;
  change: {
    id: string;
    filePath: string;
    changeType: 'create' | 'modify' | 'delete';
    originalContent: string;
    proposedContent: string;
    description: string;
    toolId: string;
    toolName: string;
  };
  timestamp: string;
}
```

#### `autohand.changesBatchEnd`
All changes ready for review.

```typescript
{
  batchId: string;
  changeCount: number;
  timestamp: string;
}
```

---

## Hook Lifecycle Notifications

Hook notifications allow clients to respond to agent lifecycle events for custom integrations.

### `autohand.hook.programStatus`

Reports runtime status independently of configured shell hooks. Both native ACP
and JSON-RPC send this notification as JSON, without OSC7501 terminal escapes.
The record id stays stable for the agent lifetime; `clear` removes that record.
ACP also includes the owning `sessionId`.

```typescript
{
  state: 'idle' | 'working' | 'blocked' | 'done' | 'error' | 'clear';
  id: string;
  app: 'autohand';
  kind?: 'permission' | 'question' | 'auth'; // blocked only
  title?: string;
  message?: string;
  timestamp: string;
}
```

See [program status lifecycle](hooks.md#program-status-and-terminal-tabs) for
input, cancellation, research, goal, and shutdown behavior.

### `autohand.hook.preTool`
Fired before a tool begins execution.

```typescript
{
  toolId: string;
  toolName: string;
  args: Record<string, unknown>;
  timestamp: string;
}
```

### `autohand.hook.postTool`
Fired after a tool completes execution.

```typescript
{
  toolId: string;
  toolName: string;
  success: boolean;
  duration: number;
  output?: string;
  timestamp: string;
}
```

### `autohand.hook.fileModified`
Fired when a file is created, modified, or deleted.

```typescript
{
  filePath: string;
  changeType: 'create' | 'modify' | 'delete';
  toolId: string;
  timestamp: string;
}
```

### `autohand.hook.prePrompt`
Fired before sending a prompt to the LLM.

```typescript
{
  instruction: string;
  mentionedFiles: string[];
  timestamp: string;
}
```

### `autohand.hook.postResponse`
Fired after receiving a response from the LLM.

```typescript
{
  tokensUsed: number;
  toolCallsCount: number;
  duration: number;
  timestamp: string;
}
```

### `autohand.hook.sessionError`
Fired when an error occurs during agent execution.

```typescript
{
  error: string;
  code?: string;
  context?: Record<string, unknown>;
  timestamp: string;
}
```

---

## Error Codes

Standard JSON-RPC 2.0 error codes:

| Code | Name | Description |
|------|------|-------------|
| -32700 | Parse Error | Invalid JSON |
| -32600 | Invalid Request | Not a valid JSON-RPC request |
| -32601 | Method Not Found | Unknown method |
| -32602 | Invalid Params | Invalid method parameters |
| -32603 | Internal Error | Internal server error |

Autohand-specific error codes:

| Code | Name | Description |
|------|------|-------------|
| -32000 | Execution Error | Tool/action execution failed |
| -32001 | Permission Denied | User denied permission |
| -32002 | Timeout | Operation timed out |
| -32003 | Agent Busy | Agent is processing another request |
| -32004 | Aborted | Operation was aborted |

---

## Example Client Implementation

### Node.js

```typescript
import { spawn } from 'child_process';
import * as readline from 'readline';

const autohand = spawn('autohand', ['--rpc'], {
  stdio: ['pipe', 'pipe', 'inherit']
});

const rl = readline.createInterface({
  input: autohand.stdout,
  crlfDelay: Infinity
});

let requestId = 0;
const pendingRequests = new Map();

// Handle responses and notifications
rl.on('line', (line) => {
  const message = JSON.parse(line);

  if ('id' in message) {
    // Response to a request
    const pending = pendingRequests.get(message.id);
    if (pending) {
      pendingRequests.delete(message.id);
      if (message.error) {
        pending.reject(message.error);
      } else {
        pending.resolve(message.result);
      }
    }
  } else {
    // Notification
    handleNotification(message.method, message.params);
  }
});

function handleNotification(method: string, params: any) {
  switch (method) {
    case 'autohand.toolStart':
      console.log(`Tool started: ${params.toolName}`);
      break;
    case 'autohand.toolEnd':
      console.log(`Tool ended: ${params.toolName} (${params.success ? 'success' : 'failed'})`);
      break;
    case 'autohand.hook.fileModified':
      console.log(`File ${params.changeType}: ${params.filePath}`);
      break;
    // Handle other notifications...
  }
}

async function sendRequest(method: string, params?: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pendingRequests.set(id, { resolve, reject });

    const request = {
      jsonrpc: '2.0',
      method,
      params,
      id
    };

    autohand.stdin.write(JSON.stringify(request) + '\n');
  });
}

// Example usage
async function main() {
  const state = await sendRequest('autohand.getState');
  console.log('Agent state:', state);

  await sendRequest('autohand.prompt', {
    message: 'Create a hello world function'
  });
}

main();
```

### VS Code Extension

```typescript
import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';

export function activate(context: vscode.ExtensionContext) {
  const client = new LanguageClient(
    'autohand',
    'Autohand',
    {
      command: 'autohand',
      args: ['--rpc']
    },
    {
      documentSelector: [{ scheme: 'file' }]
    }
  );

  // Subscribe to hook notifications
  client.onNotification('autohand.hook.preTool', (params) => {
    vscode.window.setStatusBarMessage(`Running: ${params.toolName}`, 2000);
  });

  client.onNotification('autohand.hook.fileModified', (params) => {
    // Refresh file tree
    vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer');
  });

  client.start();
  context.subscriptions.push(client);
}
```
