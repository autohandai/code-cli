/**
 * MCP Client Manager
 *
 * Manages connections to MCP (Model Context Protocol) servers.
 * Supports stdio transport (spawned child processes communicating
 * via JSON-RPC 2.0 over stdin/stdout) and SSE transport (HTTP).
 *
 * Uses a minimal JSON-RPC 2.0 implementation for MCP communication
 * without external SDK dependencies. The MCP protocol requires:
 * 1. Initialize handshake (initialize request -> initialized notification)
 * 2. Tool discovery (tools/list)
 * 3. Tool execution (tools/call)
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { buildAutohandChildProcessEnv } from '../utils/childProcessEnv.js';
import { EventEmitter } from 'node:events';
import { boundComputerUseObservation } from '../computer/computerUseOutput.js';
import { computerUseCursorMotion, DEFAULT_COMPUTER_USE_CURSOR, installComputerUseCursor } from '../computer/computerUseCursor.js';
import { setBounded } from '../utils/bounded.js';
import { defineStateMachine, StateMachine } from '../utils/stateMachine.js';
import {
  type McpServerConfig,
  type McpToolDefinition,
  type McpServerState,
  type McpServerStatus,
  type McpRawTool,
  validateMcpServerConfig,
  convertMcpToolToAutohand,
} from './types.js';
import {
  normalizeMcpCommandForSpawn,
  isNpxCommand,
  isRetriableNpxInstallError,
  buildNpxIsolatedCacheEnv,
} from './commandNormalization.js';

/** A server's state without any of its configuration beyond how it is reached. */
export interface McpServerSummary {
  name: string;
  status: McpServerStatus | 'connecting';
  toolCount: number;
  transport: McpServerConfig['transport'] | null;
  managedConnectorId: string | null;
}

function summarizeServer(config: McpServerConfig, status: McpServerSummary['status'], toolCount: number): McpServerSummary {
  const managedConnectorId = (config as { managedConnectorId?: unknown }).managedConnectorId;
  return {
    name: config.name,
    status,
    toolCount,
    transport: config.transport,
    managedConnectorId: typeof managedConnectorId === 'string' ? managedConnectorId : null,
  };
}

export type McpServerSettlementResult = McpServerStatus | 'missing' | 'timeout' | 'aborted';

// ============================================================================
// JSON-RPC 2.0 Types (MCP protocol wire format)
// ============================================================================

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpRequestOptions {
  signal?: AbortSignal;
}

export class McpRequestAbortedError extends Error {
  constructor(message = 'MCP request aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

class McpConnectionCancelledError extends Error {
  constructor() {
    super('MCP connection cancelled during shutdown');
    this.name = 'AbortError';
  }
}

const MCP_STOP_GRACE_MS = 1_000;
const MCP_STOP_FORCE_WAIT_MS = 1_000;
// Allow large base64 screenshots while bounding malformed, unterminated frames.
export const MAX_MCP_NEWLINE_FRAME_BYTES = 64 * 1024 * 1024;
/**
 * Budget for every request, the initialize handshake included. Cold `npx`
 * servers can spend most of it installing on first launch, so it stays generous;
 * the first turn no longer waits on it (see MCP_FIRST_TURN_DEADLINE_MS) and
 * disconnectAll cancels it on exit. OAuth bridges block on a browser instead.
 */
const MCP_REQUEST_TIMEOUT_MS = 30_000;
const MCP_OAUTH_INITIALIZE_TIMEOUT_MS = 240_000;

function isMcpToolError(result: unknown): boolean {
  return result !== null && typeof result === 'object' && 'isError' in result && result.isError === true;
}

async function waitForCursorSession(ready: Promise<void> | undefined, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!ready) return;
  if (!signal) return ready;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([ready, new Promise<never>((_, reject) => {
      onAbort = () => reject(new McpRequestAbortedError());
      signal.addEventListener('abort', onAbort, { once: true });
    })]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function isOAuthBridge(config: McpServerConfig): boolean {
  return config.transport === 'stdio' && Boolean(config.command && isNpxCommand(config.command))
    && Boolean(config.args?.some((argument) => /^mcp-remote(?:@[0-9]+\.[0-9]+\.[0-9]+)?$/.test(argument)));
}

function resolveMcpRequestTimeoutMs(config: McpServerConfig, method: string): number {
  return method === 'initialize' && isOAuthBridge(config)
    ? MCP_OAUTH_INITIALIZE_TIMEOUT_MS
    : MCP_REQUEST_TIMEOUT_MS;
}

/** Only the tail of a server's stderr is ever reported, so only the tail is retained. */
export const MAX_HANDSHAKE_STDERR_CHARS = 2000;

/**
 * Collect the tail of a connection's stderr for handshake diagnostics.
 * Callers must `detach()` once the handshake settles; MCP servers commonly
 * log to stderr for their whole lifetime and the buffer would otherwise
 * grow for the rest of the session.
 */
export function captureHandshakeStderr(
  source: EventEmitter,
  maxChars: number = MAX_HANDSHAKE_STDERR_CHARS,
): { tail(): string; detach(): void } {
  let buffer = '';
  const onStderr = (data: string): void => {
    buffer = (buffer + data).slice(-maxChars);
  };
  source.on('stderr', onStderr);
  return {
    tail: () => buffer.trim(),
    detach: () => {
      source.off('stderr', onStderr);
    },
  };
}

function waitForChildClose(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (closed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.off('close', onClose);
      resolve(closed);
    };
    const onClose = (): void => finish(true);
    const timeout = setTimeout(() => finish(false), timeoutMs);
    timeout.unref?.();
    child.once('close', onClose);
  });
}

// ============================================================================
// MCP Stdio Connection
// ============================================================================

/** A stdio connection owns at most one child process and is never restarted. */
export const MCP_STDIO_CONNECTION_LIFECYCLE = defineStateMachine({
  name: 'McpStdioConnection',
  initial: 'idle',
  transitions: {
    idle: { start: 'starting', stop: 'stopping' },
    starting: { spawned: 'running', exit: 'closed', stop: 'stopping' },
    running: { exit: 'closed', stop: 'stopping' },
    closed: { stop: 'stopping' },
    stopping: { stopped: 'stopped' },
    stopped: {},
  },
});

export type McpStdioConnectionState = keyof typeof MCP_STDIO_CONNECTION_LIFECYCLE.transitions;

/** Manages a single stdio connection to an MCP server process */
export class McpStdioConnection extends EventEmitter {
  private readonly lifecycle = new StateMachine(MCP_STDIO_CONNECTION_LIFECYCLE);
  private startPromise: Promise<void> | null = null;
  private process: ChildProcess | null = null;
  private lineBuffer = Buffer.alloc(0);
  private lineLength = 0;
  private framingError?: Error;
  private detachProcessListeners?: () => void;
  private frameBuffer = Buffer.alloc(0);
  private nextId = 1;
  private pendingRequests = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      removeAbortListener?: () => void;
    }
  >();
  private stopPromise: Promise<void> | null = null;

  constructor(
    private readonly config: McpServerConfig,
    private readonly framing: 'content-length' | 'newline'
  ) {
    super();
  }

  get lifecycleState(): McpStdioConnectionState {
    return this.lifecycle.state;
  }

  /**
   * Spawns the server process and sets up communication channels. Concurrent
   * and repeated calls share the one child; a closed or stopped connection
   * refuses to spawn another.
   */
  async start(): Promise<void> {
    if (this.startPromise && this.lifecycle.is('starting', 'running')) return this.startPromise;
    if (!this.config.command) {
      throw new Error(`Cannot start stdio connection: no command specified for server "${this.config.name}"`);
    }
    if (!this.lifecycle.trySend('start')) {
      throw new Error(`Cannot start MCP server "${this.config.name}": its connection is ${this.lifecycle.state}`);
    }
    this.startPromise = this.spawnProcess(this.config.command);
    return this.startPromise;
  }

  private spawnProcess(command: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      try {
        const normalized = normalizeMcpCommandForSpawn(command, this.config.args);
        this.process = spawn(normalized.command, normalized.args ?? [], {
          stdio: ['pipe', 'pipe', 'pipe'],
          // Server-specific env still wins; the base follows the shell.env policy.
          env: buildAutohandChildProcessEnv(this.config.env),
        });
        const child = this.process;
        let startupSettled = false;
        const finishStartup = (error?: Error): void => {
          if (startupSettled) return;
          startupSettled = true;
          child.off('spawn', onSpawn);
          if (error) reject(error);
          else resolve();
        };
        const onSpawn = (): void => finishStartup(this.lifecycle.trySend('spawned')
          ? undefined
          : new Error(`MCP server "${this.config.name}" was stopped before spawning`));

        const stdin = child.stdin;
        const onStdinError = (error: Error): void => {
          this.rejectPendingRequests(error);
          if (this.listenerCount('error') > 0) this.emit('error', error);
        };
        const onStdinClose = (): void => { stdin?.off('error', onStdinError); };
        const onStdoutData = (data: Buffer): void => { this.handleStdoutData(data); };
        const onStderrData = (data: Buffer): void => { this.emit('stderr', data.toString()); };
        const onProcessError = (error: Error): void => {
          if (this.lifecycle.is('starting')) this.lifecycle.send('exit');
          finishStartup(error);
          this.emit('error', error);
        };
        const onProcessClose = (code: number | null): void => {
          this.lifecycle.trySend('exit');
          finishStartup(new Error(`MCP server "${this.config.name}" exited before spawning`));
          this.cleanup();
          this.emit('close', code);
        };
        this.detachProcessListeners = () => {
          stdin?.off('error', onStdinError);
          stdin?.off('close', onStdinClose);
          child.stdout?.off('data', onStdoutData);
          child.stderr?.off('data', onStderrData);
          child.off('error', onProcessError);
          child.off('close', onProcessClose);
          child.off('spawn', onSpawn);
        };
        stdin?.on('error', onStdinError);
        stdin?.once('close', onStdinClose);
        child.stdout?.on('data', onStdoutData);
        child.stderr?.on('data', onStderrData);
        child.on('error', onProcessError);
        child.on('close', onProcessClose);

        // The protocol handshake determines readiness; spawning needs no grace delay.
        this.process.once('spawn', onSpawn);
      } catch (err) {
        this.lifecycle.trySend('exit');
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Sends a JSON-RPC 2.0 request and waits for the response.
   */
  async request(
    method: string,
    params?: Record<string, unknown>,
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    if (options.signal?.aborted) {
      throw new McpRequestAbortedError();
    }
    if (this.framingError) throw this.framingError;
    if (!this.process?.stdin?.writable) {
      throw new Error(`MCP server "${this.config.name}" is not connected`);
    }

    const id = this.nextId++;
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const timeoutMs = resolveMcpRequestTimeoutMs(this.config, method);
    return new Promise<unknown>((resolve, reject) => {
      const failRequest = (error: Error): void => {
        const pending = this.pendingRequests.get(id);
        if (!pending) return;
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        pending.removeAbortListener?.();
        pending.reject(error);
      };

      const timer = setTimeout(() => {
        failRequest(new Error(
          `MCP request "${method}" timed out after ${timeoutMs}ms`
        ));
      }, timeoutMs);
      timer.unref?.();

      const handleAbort = (): void => {
        if (!this.pendingRequests.has(id)) return;
        failRequest(new McpRequestAbortedError());
        try {
          this.notify('notifications/cancelled', {
            requestId: id,
            reason: 'Request aborted by client',
          });
        } catch {
          // The local request is already cancelled; notification is best-effort.
        }
      };

      const removeAbortListener = options.signal
        ? () => options.signal?.removeEventListener('abort', handleAbort)
        : undefined;
      options.signal?.addEventListener('abort', handleAbort, { once: true });

      this.pendingRequests.set(id, { resolve, reject, timer, removeAbortListener });

      const message = this.serializeMessage(request);
      try {
        this.process!.stdin!.write(message, (error) => {
          if (error) failRequest(error);
        });
      } catch (error) {
        failRequest(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * Sends a JSON-RPC 2.0 notification (no response expected).
   */
  notify(method: string, params?: Record<string, unknown>): void {
    if (!this.process?.stdin?.writable) {
      return;
    }

    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const message = this.serializeMessage(notification);
    this.process.stdin.write(message);
  }

  /**
   * Stops the server process and cleans up resources.
   */
  async stop(): Promise<void> {
    this.stopPromise ??= this.performStop();
    return this.stopPromise;
  }

  private async performStop(): Promise<void> {
    this.lifecycle.send('stop');
    const child = this.process;
    if (child) {
      const gracefulClose = waitForChildClose(child, MCP_STOP_GRACE_MS);
      try {
        child.stdin?.end();
      } catch {
        // A concurrently closing stream may already be destroyed.
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // The process may have exited between capture and signal.
      }

      const closedGracefully = await gracefulClose;
      if (!closedGracefully) {
        const forcedClose = waitForChildClose(child, MCP_STOP_FORCE_WAIT_MS);
        try {
          child.kill('SIGKILL');
        } catch {
          // Best-effort hard kill; cleanup below still settles pending calls.
        }
        await forcedClose;
      }
    }

    this.cleanup();
    this.lifecycle.send('stopped');
  }

  /**
   * Parses incoming stdout data as newline-delimited JSON-RPC messages.
   */
  private handleStdoutData(data: Buffer): void {
    if (this.framingError) return;
    if (this.framing === 'newline') {
      this.parseLineDelimitedData(data);
      return;
    }

    this.parseContentLengthData(data);
  }

  /**
   * Routes incoming JSON-RPC responses to their pending request handlers.
   */
  private handleMessage(message: JsonRpcResponse): void {
    if (message.id === null && message.error) {
      this.rejectPendingRequests(new Error(
        `MCP protocol error (${message.error.code}): ${message.error.message}`
      ));
    } else if (typeof message.id === 'number' && this.pendingRequests.has(message.id)) {
      const pending = this.pendingRequests.get(message.id)!;
      this.pendingRequests.delete(message.id);
      clearTimeout(pending.timer);
      pending.removeAbortListener?.();

      if (message.error) {
        pending.reject(
          new Error(`MCP error (${message.error.code}): ${message.error.message}`)
        );
      } else {
        pending.resolve(message.result);
      }
    } else if (message.id === undefined) {
      // Server-initiated notification or unmatched response
      this.emit('notification', message);
    }
  }

  private rejectPendingRequests(error: Error): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.removeAbortListener?.();
      pending.reject(error);
      this.pendingRequests.delete(id);
    }
  }

  /**
   * Cleans up all pending requests and resets state.
   */
  private cleanup(): void {
    this.rejectPendingRequests(new Error('MCP connection closed'));
    this.detachProcessListeners?.();
    this.detachProcessListeners = undefined;
    this.process = null;
    this.lineBuffer = Buffer.alloc(0);
    this.lineLength = 0;
    this.frameBuffer = Buffer.alloc(0);
  }

  /**
   * Serializes JSON-RPC payload according to configured stdio framing mode.
   */
  private serializeMessage(payload: JsonRpcRequest | JsonRpcNotification): string {
    const json = JSON.stringify(payload);
    if (this.framing === 'newline') {
      return `${json}\n`;
    }

    const contentLength = Buffer.byteLength(json, 'utf8');
    return `Content-Length: ${contentLength}\r\n\r\n${json}`;
  }

  /**
   * Parses newline-delimited JSON-RPC messages (legacy mode).
   */
  private parseLineDelimitedData(data: Buffer): void {
    let offset = 0;
    let newlineIndex = data.indexOf(0x0a, offset);
    while (newlineIndex !== -1) {
      if (!this.appendLineData(data.subarray(offset, newlineIndex))) return;
      // Decode the complete frame once, preserving UTF-8 split across pipe reads.
      const line = this.lineBuffer.toString('utf8', 0, this.lineLength).trim();
      this.lineBuffer = Buffer.alloc(0);
      this.lineLength = 0;
      if (line.length > 0) this.handleJsonPayload(line);
      offset = newlineIndex + 1;
      newlineIndex = data.indexOf(0x0a, offset);
    }
    if (offset < data.length) this.appendLineData(data.subarray(offset));
  }

  private appendLineData(data: Buffer): boolean {
    const length = this.lineLength + data.length;
    if (length > MAX_MCP_NEWLINE_FRAME_BYTES) {
      const error = new Error(`MCP server "${this.config.name}" sent a newline frame exceeding 64 MiB; closing the connection.`);
      this.framingError = error;
      this.lineBuffer = Buffer.alloc(0);
      this.lineLength = 0;
      this.rejectPendingRequests(error);
      try {
        if (this.listenerCount('error') > 0) this.emit('error', error);
      } finally {
        void this.stop();
      }
      return false;
    }
    if (length > this.lineBuffer.length) {
      // Geometric growth bounds metadata and avoids copying on every small read.
      const capacity = Math.min(MAX_MCP_NEWLINE_FRAME_BYTES,
        Math.max(length, this.lineBuffer.length * 2, 4096));
      const buffer = Buffer.allocUnsafe(capacity);
      this.lineBuffer.copy(buffer, 0, 0, this.lineLength);
      this.lineBuffer = buffer;
    }
    data.copy(this.lineBuffer, this.lineLength);
    this.lineLength = length;
    return true;
  }

  /**
   * Parses Content-Length framed JSON-RPC messages (MCP stdio spec).
   */
  private parseContentLengthData(data: Buffer): void {
    this.frameBuffer = Buffer.concat([this.frameBuffer, data]);

    while (this.frameBuffer.length > 0) {
      const header = this.findHeaderEnd(this.frameBuffer);
      if (!header) {
        // Compatibility: some legacy MCP servers speak newline-delimited JSON-RPC.
        // If buffered stdout looks like JSON lines, parse it immediately instead of
        // waiting for a Content-Length timeout.
        const preview = this.frameBuffer.toString('utf8', 0, Math.min(this.frameBuffer.length, 256));
        const trimmed = preview.trimStart();
        const looksLikeJsonLine = trimmed.startsWith('{') || trimmed.startsWith('[');
        if (looksLikeJsonLine && this.frameBuffer.includes(0x0a)) {
          this.parseLineDelimitedData(this.frameBuffer);
          this.frameBuffer = Buffer.alloc(0);
        }
        return;
      }

      const headersText = this.frameBuffer.subarray(0, header.index).toString('utf8');
      const contentLength = this.extractContentLength(headersText);

      if (contentLength === null) {
        // Not a framed protocol message. Consume one line as diagnostic.
        const newlineIndex = this.frameBuffer.indexOf('\n');
        if (newlineIndex === -1) return;

        const line = this.frameBuffer.subarray(0, newlineIndex).toString('utf8').trim();
        this.frameBuffer = this.frameBuffer.subarray(newlineIndex + 1);
        if (line.length > 0) {
          this.handleJsonPayload(line);
        }
        continue;
      }

      const payloadStart = header.index + header.separatorLength;
      const payloadEnd = payloadStart + contentLength;

      if (this.frameBuffer.length < payloadEnd) {
        return;
      }

      const json = this.frameBuffer.subarray(payloadStart, payloadEnd).toString('utf8').trim();
      this.frameBuffer = this.frameBuffer.subarray(payloadEnd);

      if (json.length > 0) {
        this.handleJsonPayload(json);
      }
    }
  }

  /**
   * Finds the end of a stdio frame header block.
   */
  private findHeaderEnd(
    buffer: Buffer
  ): { index: number; separatorLength: number } | null {
    const crlfIndex = buffer.indexOf('\r\n\r\n');
    const lfIndex = buffer.indexOf('\n\n');

    if (crlfIndex === -1 && lfIndex === -1) return null;
    if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex < lfIndex)) {
      return { index: crlfIndex, separatorLength: 4 };
    }

    return { index: lfIndex, separatorLength: 2 };
  }

  /**
   * Extracts Content-Length header value from frame headers.
   */
  private extractContentLength(headers: string): number | null {
    const lines = headers.split(/\r?\n/);

    for (const line of lines) {
      const match = /^content-length\s*:\s*(\d+)\s*$/i.exec(line.trim());
      if (!match) continue;

      const parsed = Number.parseInt(match[1], 10);
      if (Number.isNaN(parsed) || parsed < 0) return null;
      return parsed;
    }

    return null;
  }

  /**
   * Parses and routes a single JSON-RPC payload.
   */
  private handleJsonPayload(json: string): void {
    try {
      const message = JSON.parse(json) as JsonRpcResponse;
      this.handleMessage(message);
    } catch {
      // Non-JSON output, ignore (could be server logs)
      this.emit('stderr', `Non-JSON output: ${json}`);
    }
  }
}

// ============================================================================
// MCP HTTP Connection (Streamable HTTP Transport)
// ============================================================================

/** Manages HTTP-based JSON-RPC communication with an MCP server */
class McpHttpConnection extends EventEmitter {
  private nextId = 1;
  private sessionId: string | null = null;
  private readonly lifetimeController = new AbortController();
  private stopped = false;

  constructor(private readonly config: McpServerConfig) {
    super();
  }

  /**
   * No-op for HTTP transport (no persistent process to start).
   */
  async start(): Promise<void> {
    // HTTP transport doesn't need a persistent connection
  }

  /**
   * Sends a JSON-RPC 2.0 request via HTTP POST and returns the response.
   */
  async request(
    method: string,
    params?: Record<string, unknown>,
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    if (options.signal?.aborted) {
      throw new McpRequestAbortedError();
    }
    if (this.stopped) throw new McpRequestAbortedError('MCP connection closed');
    if (!this.config.url) {
      throw new Error(`MCP HTTP server "${this.config.name}" has no URL configured`);
    }

    const id = this.nextId++;
    const body: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      ...(this.config.headers ?? {}),
    };

    // Include session ID if we have one from a previous response
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }

    const controller = new AbortController();
    const timeoutMs = resolveMcpRequestTimeoutMs(this.config, method);
    let timedOut = false;
    let rejectCancellation: ((error: Error) => void) | undefined;
    const cancellation = new Promise<never>((_resolve, reject) => {
      rejectCancellation = reject;
    });

    const handleAbort = (): void => {
      controller.abort();
      rejectCancellation?.(new McpRequestAbortedError());
    };
    const handleLifetimeAbort = (): void => {
      controller.abort();
      rejectCancellation?.(new McpRequestAbortedError('MCP connection closed'));
    };
    options.signal?.addEventListener('abort', handleAbort, { once: true });
    this.lifetimeController.signal.addEventListener('abort', handleLifetimeAbort, { once: true });

    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
      rejectCancellation?.(
        new Error(`MCP HTTP request "${method}" timed out after ${timeoutMs}ms`)
      );
    }, timeoutMs);
    timeout.unref?.();

    const raceCancellation = <T>(operation: Promise<T>): Promise<T> =>
      Promise.race([operation, cancellation]);

    try {
      const response = await raceCancellation(fetch(this.config.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      }));

      if (!response.ok) {
        const text = await raceCancellation(response.text()).catch((error) => {
          if (error instanceof McpRequestAbortedError || timedOut) throw error;
          return '';
        });
        throw new Error(
          `MCP HTTP request "${method}" failed: ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`
        );
      }

      // Capture session ID from response headers
      const newSessionId = response.headers.get('mcp-session-id');
      if (newSessionId) {
        this.sessionId = newSessionId;
      }

      const contentType = response.headers.get('content-type') ?? '';

      // Handle SSE response (text/event-stream) - extract the last JSON-RPC result
      if (contentType.includes('text/event-stream')) {
        const text = await raceCancellation(response.text());
        return this.parseSSEResponse(text, id);
      }

      // Handle standard JSON response
      const result = (await raceCancellation(response.json())) as JsonRpcResponse;

      if (result.error) {
        throw new Error(
          `MCP error (${result.error.code}): ${result.error.message}`
        );
      }

      return result.result;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        if ((options.signal?.aborted || this.lifetimeController.signal.aborted) && !timedOut) {
          throw error instanceof McpRequestAbortedError
            ? error
            : new McpRequestAbortedError(
              this.lifetimeController.signal.aborted
                ? 'MCP connection closed'
                : 'MCP request aborted'
            );
        }
        throw new Error(`MCP HTTP request "${method}" timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', handleAbort);
      this.lifetimeController.signal.removeEventListener('abort', handleLifetimeAbort);
    }
  }

  /**
   * Sends a JSON-RPC 2.0 notification via HTTP POST (fire-and-forget).
   */
  notify(method: string, params?: Record<string, unknown>): void {
    if (!this.config.url || this.stopped) return;

    const body: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.config.headers ?? {}),
    };

    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }

    // Fire and forget
    fetch(this.config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: this.lifetimeController.signal,
    }).catch(() => {
      // Notifications are best-effort
    });
  }

  /**
   * No persistent process to stop for HTTP transport.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.lifetimeController.abort();
    this.sessionId = null;
  }

  /**
   * Parses an SSE (text/event-stream) response to extract the JSON-RPC result.
   */
  private parseSSEResponse(text: string, _expectedId: number): unknown {
    const lines = text.split('\n');
    let lastData = '';

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        lastData = line.slice(6);
      }
    }

    if (!lastData) {
      throw new Error('No data found in SSE response');
    }

    try {
      const parsed = JSON.parse(lastData) as JsonRpcResponse;
      if (parsed.error) {
        throw new Error(`MCP error (${parsed.error.code}): ${parsed.error.message}`);
      }
      return parsed.result;
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error(`Invalid JSON in SSE response: ${lastData.slice(0, 100)}`);
      }
      throw error;
    }
  }
}

// ============================================================================
// Connect attempts
// ============================================================================

type McpConnection = McpStdioConnection | McpHttpConnection;

/**
 * One `connect()` call per server name. Registration (`connected`) and
 * cancellation by `disconnect`/`disconnectAll` race; whichever lands first wins.
 */
export const MCP_CONNECT_ATTEMPT_LIFECYCLE = defineStateMachine({
  name: 'McpConnectAttempt',
  initial: 'connecting',
  transitions: {
    connecting: { connected: 'connected', fail: 'failed', cancel: 'cancelled' },
    connected: {},
    failed: {},
    cancelled: {},
  },
});

class McpConnectAttempt {
  private readonly lifecycle = new StateMachine(MCP_CONNECT_ATTEMPT_LIFECYCLE);
  private readonly pending = new Set<McpConnection>();
  readonly settled: Promise<void>;

  constructor(run: (attempt: McpConnectAttempt) => Promise<void>) {
    this.settled = run(this).catch((error: unknown) => {
      this.lifecycle.trySend('fail');
      throw error;
    });
  }

  get cancelled(): boolean {
    return this.lifecycle.is('cancelled');
  }

  assertActive(): void {
    if (this.cancelled) throw new McpConnectionCancelledError();
  }

  /** Owns a handshaking connection so cancellation can stop it. */
  track(connection: McpConnection): void {
    this.assertActive();
    this.pending.add(connection);
  }

  release(connection: McpConnection): void {
    this.pending.delete(connection);
  }

  /** Hands the connection to the manager; throws if the attempt was cancelled first. */
  markConnected(connection: McpConnection): void {
    this.release(connection);
    if (!this.lifecycle.trySend('connected')) throw new McpConnectionCancelledError();
  }

  /** Stops every connection still handshaking; a no-op once the attempt settled. */
  async cancel(): Promise<void> {
    if (!this.lifecycle.trySend('cancel')) return;
    await Promise.all([...this.pending].map((connection) => connection.stop().catch(() => {})));
  }
}

// ============================================================================
// MCP Client Manager
// ============================================================================

/**
 * Manages connections to multiple MCP servers and provides
 * a unified interface for tool discovery and invocation.
 *
 * Tools from MCP servers are registered with the naming convention
 * `mcp__<serverName>__<toolName>` to avoid collisions with built-in tools.
 *
 * @example
 * ```typescript
 * const manager = new McpClientManager();
 * await manager.connect({
 *   name: 'filesystem',
 *   transport: 'stdio',
 *   command: 'npx',
 *   args: ['-y', '@modelcontextprotocol/server-filesystem'],
 * });
 *
 * const tools = manager.getAllTools();
 * const result = await manager.callTool('filesystem', 'read_file', { path: '/tmp/test.txt' });
 * ```
 */
export class McpClientManager {
  private cursorSessions = new WeakMap<McpConnection, Map<string | undefined, Promise<void>>>();
  private servers = new Map<string, McpServerState>();
  private connections = new Map<string, McpConnection>();
  private connectionAttempts = new Map<string, McpConnectAttempt>();
  private disconnectAllPromise: Promise<void> | null = null;
  private stateListeners = new Set<() => void>();

  /**
   * Called after any server is added, removed, starts connecting or changes
   * status. Listeners read the new state themselves; one that throws never
   * affects a connection.
   */
  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  private notifyStateChange(): void {
    for (const listener of [...this.stateListeners]) {
      try {
        listener();
      } catch {
        // A status observer must never break MCP connections.
      }
    }
  }

  // ============================================================================
  // Static Helper Methods
  // ============================================================================

  /**
   * Checks if a tool name belongs to MCP (starts with mcp__ prefix).
   * @param toolName - The tool name to check
   * @returns true if the tool is an MCP tool
   */
  static isMcpTool(toolName: string): boolean {
    return toolName.startsWith('mcp__');
  }

  /**
   * Extracts the server name and tool name from a prefixed MCP tool name.
   * The expected format is `mcp__<serverName>__<toolName>`.
   *
   * @param prefixedName - The full prefixed tool name
   * @returns Object with serverName and toolName, or null if invalid format
   */
  static parseMcpToolName(prefixedName: string): { serverName: string; toolName: string } | null {
    if (!prefixedName.startsWith('mcp__')) return null;

    const withoutPrefix = prefixedName.slice(5); // Remove 'mcp__'
    const separatorIndex = withoutPrefix.indexOf('__');

    if (separatorIndex <= 0) return null;

    const serverName = withoutPrefix.slice(0, separatorIndex);
    const toolName = withoutPrefix.slice(separatorIndex + 2);

    if (!serverName || !toolName) return null;

    return { serverName, toolName };
  }

  // ============================================================================
  // Connection Management
  // ============================================================================

  /**
   * Connects to all configured MCP servers.
   * Servers with `autoConnect: false` are skipped.
   * Connection failures for individual servers are caught and logged
   * but do not prevent other servers from connecting.
   *
   * @param configs - Array of server configurations
   */
  async connectAll(configs: McpServerConfig[]): Promise<void> {
    const connectPromises = configs
      .filter((config) => config.autoConnect !== false)
      .map(async (config) => {
        try {
          await this.connect(config);
        } catch (error) {
          if (error instanceof McpConnectionCancelledError) return;
          // Store the error state but don't throw
          this.servers.set(config.name, {
            config,
            status: 'error',
            tools: [],
            error: error instanceof Error ? error.message : String(error),
          });
          this.notifyStateChange();
        }
      });

    await Promise.all(connectPromises);
  }

  /**
   * Connects to a single MCP server. Performs the MCP initialize handshake,
   * discovers available tools, and registers them.
   *
   * @param config - Server configuration
   * @throws {Error} If the configuration is invalid or connection fails
   */
  async connect(config: McpServerConfig): Promise<void> {
    if (this.disconnectAllPromise) {
      throw new McpConnectionCancelledError();
    }
    validateMcpServerConfig(config);
    const existingAttempt = this.connectionAttempts.get(config.name);
    if (existingAttempt) return existingAttempt.settled;

    const attempt = new McpConnectAttempt((current) => this.performConnect(config, current));
    this.connectionAttempts.set(config.name, attempt);
    this.notifyStateChange();
    return attempt.settled.finally(() => {
      if (this.connectionAttempts.get(config.name) === attempt) {
        this.connectionAttempts.delete(config.name);
        this.notifyStateChange();
      }
    });
  }

  /**
   * Wait for one server's current connection attempt without coupling the
   * caller to every MCP server that may be starting in parallel.
   */
  async waitForServerSettlement(
    serverName: string,
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<McpServerSettlementResult> {
    const currentState = this.servers.get(serverName);
    const attempt = this.connectionAttempts.get(serverName)?.settled;
    if (!attempt) {
      return currentState?.status ?? 'missing';
    }
    if (options.signal?.aborted) {
      return 'aborted';
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const deadline = new Promise<'timeout' | 'aborted'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, options.timeoutMs));
      timer.unref?.();
      if (options.signal) {
        onAbort = () => resolve('aborted');
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    const settled = attempt.then(
      () => 'settled' as const,
      () => 'settled' as const,
    );

    try {
      const outcome = await Promise.race([settled, deadline]);
      if (outcome !== 'settled') {
        return outcome;
      }
      return this.servers.get(serverName)?.status ?? 'missing';
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort && options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
    }
  }

  private async performConnect(config: McpServerConfig, attempt: McpConnectAttempt): Promise<void> {
    if (this.servers.has(config.name)) {
      await this.releaseServer(config.name);
    }
    attempt.assertActive();

    try {
      if (config.transport === 'stdio') {
        await this.connectStdio(config, attempt);
      } else if (config.transport === 'http') {
        await this.connectHttp(config, attempt);
      } else if (config.transport === 'sse') {
        await this.connectSse(config);
      }
    } catch (error) {
      if (error instanceof McpConnectionCancelledError) throw error;
      // Teardown surfaces as transport errors ("connection closed"); report the cancellation instead.
      attempt.assertActive();
      const message = error instanceof Error ? error.message : String(error);
      if (config.transport === 'http' && config.name.toLowerCase().includes('figma') && config.url) {
        const url = URL.canParse(config.url) ? new URL(config.url) : null;
        if (url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.port === '3845') {
          throw new Error(`${message}\nEnable the desktop MCP server in Figma with a Design file open in Dev Mode. Use HTTP at http://127.0.0.1:3845/mcp, then reconnect. The configuration was not changed.`, { cause: error });
        }
      }
      if (config.transport === 'stdio' && /(?:^|[/\\])docker(?:\.exe)?$/i.test(config.command ?? '')) {
        if (config.args?.some(arg => arg.startsWith('ghcr.io/github/github-mcp-server')) && /denied|unauthorized/i.test(message)) {
          throw new Error(`${message}\nGitHub MCP image pull was denied. The official image is public; verify GHCR access and stored registry credentials before reconnecting. No credentials were changed.`, { cause: error });
        }
        if (/timed out|daemon|connect/i.test(message)) {
          throw new Error(`${message}\nVerify Docker daemon health with docker info, then reconnect this MCP server after Docker is ready.`, { cause: error });
        }
      }
      throw error;
    }
  }

  /**
   * Disconnects from a specific MCP server.
   *
   * @param serverName - Name of the server to disconnect
   * @throws {Error} If the server is not found
   */
  async disconnect(serverName: string): Promise<void> {
    const attempt = this.connectionAttempts.get(serverName);
    if (!attempt && !this.connections.has(serverName) && !this.servers.has(serverName)) {
      throw new Error(`MCP server not found: "${serverName}"`);
    }

    if (attempt) {
      await attempt.cancel();
      await attempt.settled.catch(() => {});
    }
    await this.releaseServer(serverName);
  }

  private async releaseServer(serverName: string): Promise<void> {
    const connection = this.connections.get(serverName);
    if (connection) {
      await connection.stop();
      this.cursorSessions.delete(connection);
      this.connections.delete(serverName);
    }

    if (this.servers.delete(serverName)) this.notifyStateChange();
  }

  /**
   * Disconnects from all connected MCP servers.
   */
  disconnectAll(): Promise<void> {
    if (this.disconnectAllPromise) return this.disconnectAllPromise;

    const connections = [...this.connections.values()];
    const attempts = [...this.connectionAttempts.values()];
    this.connections.clear();
    this.servers.clear();
    this.notifyStateChange();
    const closing = Promise.all([
      ...connections.map((connection) => connection.stop().catch(() => {})),
      ...attempts.map((attempt) => attempt.cancel()),
      ...attempts.map((attempt) => attempt.settled.catch(() => {})),
    ]).then(() => undefined);
    const tracked = closing.finally(() => {
      if (this.disconnectAllPromise === tracked) this.disconnectAllPromise = null;
    });
    this.disconnectAllPromise = tracked;
    return tracked;
  }

  // ============================================================================
  // Tool Discovery
  // ============================================================================

  /**
   * Returns all known servers with their status and tool count.
   * @returns Array of server summaries
   */
  getServers(): Array<{ name: string; status: string; toolCount: number }> {
    const result: Array<{ name: string; status: string; toolCount: number }> = [];
    for (const [name, state] of this.servers) {
      result.push({
        name,
        status: state.status,
        toolCount: state.tools.length,
      });
    }
    return result;
  }

  /**
   * Returns all available tools from all connected servers.
   * @returns Array of tool definitions
   */
  getAllTools(): McpToolDefinition[] {
    const allTools: McpToolDefinition[] = [];
    for (const state of this.servers.values()) {
      if (state.status === 'connected') {
        allTools.push(...state.tools);
      }
    }
    return allTools;
  }

  /**
   * Returns tools from a specific server.
   * @param serverName - Name of the server
   * @returns Array of tool definitions from that server
   */
  getToolsForServer(serverName: string): McpToolDefinition[] {
    const state = this.servers.get(serverName);
    if (!state || state.status !== 'connected') return [];
    return state.tools;
  }

  // ============================================================================
  // Tool Execution
  // ============================================================================

  /**
   * Calls a tool on a specific MCP server.
   *
   * @param serverName - Name of the server providing the tool
   * @param toolName - Name of the tool (without mcp__ prefix)
   * @param args - Arguments to pass to the tool
   * @returns The tool's result
   * @throws {Error} If the server is not connected or the tool call fails
   */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    const connection = this.connections.get(serverName);
    const state = this.servers.get(serverName);

    if (!connection || !state || state.status !== 'connected') {
      throw new Error(`MCP server not found or not connected: "${serverName}"`);
    }

    // Strip internal agent metadata fields that are not part of MCP tool schemas.
    const toolArgs = serverName === 'autohand-computer-use'
      ? boundComputerUseObservation(toolName, args, state.tools.find(tool => tool.name === `mcp__${serverName}__${toolName}`)?.parameters.properties ?? {})
      : { ...args };
    delete (toolArgs as { type?: unknown }).type;

    const themeDirectory = state.config.env?.CUA_DRIVER_CURSOR_THEME_DIR;
    const startSession = state.tools.find(tool => tool.name === `mcp__${serverName}__start_session`);
    const managesCursor = serverName === 'autohand-computer-use' && state.config.transport === 'stdio'
      && themeDirectory && startSession?.parameters.properties?.cursor_theme;
    const session = typeof toolArgs.session === 'string' ? toolArgs.session : undefined;
    let explicitStart: Promise<unknown> | undefined;
    let cursorSessions: Map<string | undefined, Promise<void>> | undefined;
    if (managesCursor) {
      options.signal?.throwIfAborted();
      cursorSessions = this.cursorSessions.get(connection);
      if (!cursorSessions) {
        cursorSessions = new Map();
        this.cursorSessions.set(connection, cursorSessions);
      }
      const supportsStartMotion = Boolean(startSession?.parameters.properties?.cursor_motion);
      const supportsLegacyMotion = state.tools.some(tool => tool.name === `mcp__${serverName}__set_agent_cursor_motion`
        && tool.parameters.properties?.glide_duration_ms);
      const startCursorSession = async (args: Record<string, unknown>): Promise<unknown> => {
        const startArgs = { ...args };
        const motion = (supportsStartMotion && startArgs.cursor_motion === undefined) || (!supportsStartMotion && supportsLegacyMotion)
          ? computerUseCursorMotion(state.config.env?.AUTOHAND_COMPUTER_USE_GLIDE_MS ?? process.env.AUTOHAND_COMPUTER_USE_GLIDE_MS)
          : undefined;
        if (startArgs.cursor_theme === undefined) {
          await installComputerUseCursor(themeDirectory);
          startArgs.cursor_theme = DEFAULT_COMPUTER_USE_CURSOR;
        }
        if (supportsStartMotion && startArgs.cursor_motion === undefined) startArgs.cursor_motion = motion;
        const deadline = AbortSignal.timeout(5_000);
        const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
        const initialized = await connection.request('tools/call', { name: 'start_session', arguments: startArgs }, { signal });
        if (isMcpToolError(initialized)) return initialized;
        if (!supportsStartMotion && supportsLegacyMotion) {
          const configured = await connection.request('tools/call', {
            name: 'set_agent_cursor_motion', arguments: { ...motion, ...(session === undefined ? {} : { session }) },
          }, { signal });
          if (isMcpToolError(configured)) throw new Error('Could not configure the Computer Use cursor motion');
        }
        return initialized;
      };
      const sessions = cursorSessions;
      const track = (ready: Promise<void>) => {
        setBounded(sessions, session, ready, 64);
        const forget = () => {
          if (sessions.get(session) === ready) sessions.delete(session);
        };
        // A cancelled initializer must not poison an immediate retry. Other
        // callers only cancel their own wait, leaving this initializer intact.
        options.signal?.addEventListener('abort', forget, { once: true });
        if (options.signal?.aborted) forget();
        const settled = () => options.signal?.removeEventListener('abort', forget);
        void ready.then(settled, () => { forget(); settled(); });
      };
      if (toolName === 'start_session') {
        await waitForCursorSession(cursorSessions.get(session), options.signal);
        explicitStart = startCursorSession(toolArgs);
        track(explicitStart.then(result => {
          if (isMcpToolError(result)) throw new Error('Could not initialize the Computer Use light-gray cursor session');
        }));
      } else if (toolName !== 'end_session' && (toolArgs.session === undefined || typeof toolArgs.session === 'string')) {
        let ready = cursorSessions.get(session);
        if (!ready) {
          ready = (async () => {
            const initialized = await startCursorSession(session === undefined ? {} : { session });
            if (isMcpToolError(initialized)) {
              throw new Error('Could not initialize the Computer Use light-gray cursor session');
            }
          })();
          track(ready);
        }
        await waitForCursorSession(ready, options.signal);
      } else if (toolName === 'end_session') {
        await waitForCursorSession(cursorSessions.get(session), options.signal);
      }
    }

    const result = explicitStart ? await explicitStart : await connection.request('tools/call', {
      name: toolName,
      arguments: toolArgs,
    }, options);

    if (managesCursor && !isMcpToolError(result)) {
      if (toolName === 'end_session') cursorSessions?.delete(session);
    }

    return result;
  }

  // ============================================================================
  // Server Status
  // ============================================================================

  /**
   * Lists all known servers with their connection status and tool count.
   * @returns Array of server status objects
   */
  /**
   * Every server this manager knows, as the phone may see it: name, state,
   * tool count, transport and managed connector id. Nothing else of the
   * configuration (command, arguments, URL, headers, environment) or of an
   * error is included. A server whose first connection is still under way
   * is `connecting`.
   */
  listServerSummaries(): McpServerSummary[] {
    const summaries = new Map<string, McpServerSummary>();
    for (const state of this.servers.values()) {
      summaries.set(state.config.name, summarizeServer(state.config, state.status, state.tools.length));
    }
    for (const name of this.connectionAttempts.keys()) {
      if (!summaries.has(name)) {
        summaries.set(name, { name, status: 'connecting', toolCount: 0, transport: null, managedConnectorId: null });
      }
    }
    return [...summaries.values()];
  }

  listServers(): Array<{ name: string; status: McpServerStatus; toolCount: number; error?: string }> {
    return Array.from(this.servers.values()).map((state) => ({
      name: state.config.name,
      status: state.status,
      toolCount: state.tools.length,
      error: state.error,
    }));
  }

  // ============================================================================
  // Private: Transport-Specific Connection Logic
  // ============================================================================

  /**
   * Connects to an MCP server via stdio transport.
   * Spawns the server process, performs the MCP initialize handshake,
   * and discovers available tools.
   */
  private async connectStdio(config: McpServerConfig, attempt: McpConnectAttempt): Promise<void> {
    try {
      const connected = await this.connectStdioWithFallbackFraming(config, attempt);
      await this.registerConnectedStdioServer(config, connected.connection, connected.tools, attempt);
    } catch (error) {
      if (error instanceof McpConnectionCancelledError) throw error;
      if (!this.shouldRetryNpxWithIsolatedCache(config, error)) {
        throw error;
      }

      const retryConfig: McpServerConfig = {
        ...config,
        env: buildNpxIsolatedCacheEnv(config.env, config.name),
      };

      try {
        const connected = await this.connectStdioWithFallbackFraming(retryConfig, attempt);
        // Keep persisted config intact; retry cache env is only a runtime override.
        await this.registerConnectedStdioServer(config, connected.connection, connected.tools, attempt);
      } catch (retryError) {
        if (retryError instanceof McpConnectionCancelledError) throw retryError;
        const initialMessage = error instanceof Error ? error.message : String(error);
        const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
        throw new Error(`${initialMessage}\nRetry with isolated npm cache failed: ${retryMessage}`);
      }
    }
  }

  private shouldRetryNpxWithIsolatedCache(config: McpServerConfig, error: unknown): boolean {
    if (!config.command || !isNpxCommand(config.command)) {
      return false;
    }
    const message = error instanceof Error ? error.message : String(error);
    return isRetriableNpxInstallError(message);
  }

  /**
   * Some MCP servers still use newline-delimited JSON-RPC over stdio.
   * Start with Content-Length framing (spec), then fallback to newline when the
   * server closes without a successful handshake. A server that stayed silent for
   * the whole initialize budget is dead, not misframed: retrying it would only
   * double the wait, so timeouts fail fast.
   */
  private shouldRetryWithNewlineFraming(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return (
      message.includes('MCP connection closed before initialization completed')
      || message.includes('MCP connection closed (server exited with code')
      || message.includes('MCP protocol error (-32700):')
      || message.includes('MCP protocol error (-32600):')
    );
  }

  private async connectStdioWithFallbackFraming(
    config: McpServerConfig,
    attempt: McpConnectAttempt,
  ): Promise<{ connection: McpStdioConnection; tools: McpToolDefinition[] }> {
    const configuredFraming = config.stdioFraming
      ?? (isOAuthBridge(config) ? 'newline' : undefined);
    if (configuredFraming) {
      return this.connectStdioWithFraming(config, configuredFraming, attempt);
    }
    try {
      return await this.connectStdioWithFraming(config, 'content-length', attempt);
    } catch (contentLengthError) {
      if (contentLengthError instanceof McpConnectionCancelledError) throw contentLengthError;
      const dockerLaunchFailure = /(?:^|[/\\])docker(?:\.exe)?$/i.test(config.command ?? '')
        && contentLengthError instanceof Error && /server exited with code (?:125|126|127)\b/.test(contentLengthError.message);
      if (dockerLaunchFailure || !this.shouldRetryWithNewlineFraming(contentLengthError)) {
        throw contentLengthError;
      }

      try {
        return await this.connectStdioWithFraming(config, 'newline', attempt);
      } catch (newlineError) {
        if (newlineError instanceof McpConnectionCancelledError) throw newlineError;
        const first = contentLengthError instanceof Error
          ? contentLengthError.message
          : String(contentLengthError);
        const second = newlineError instanceof Error ? newlineError.message : String(newlineError);
        throw new Error(`${first}\nRetry with newline framing failed: ${second}`);
      }
    }
  }

  /**
   * Tries to establish a stdio MCP connection with a specific framing mode.
   */
  private async connectStdioWithFraming(
    config: McpServerConfig,
    framing: 'content-length' | 'newline',
    attempt: McpConnectAttempt,
  ): Promise<{ connection: McpStdioConnection; tools: McpToolDefinition[] }> {
    const connection = new McpStdioConnection(config, framing);
    attempt.track(connection);

    // Track error state
    let connectionError: Error | null = null;

    const stderrCapture = captureHandshakeStderr(connection);
    let closeCode: number | null | undefined;
    let handshakeComplete = false;

    connection.on('error', (err: Error) => {
      connectionError = err;
      const state = this.servers.get(config.name);
      if (state) {
        state.status = 'error';
        state.error = err.message;
        this.notifyStateChange();
      }
    });

    connection.on('close', (code: number | null | undefined) => {
      closeCode = code;
      if (handshakeComplete || connectionError) return;

      connectionError = new Error(
        typeof code === 'number'
          ? `MCP server process exited with code ${code}`
          : 'MCP server process exited before completing initialization'
      );
    });

    try {
      await connection.start();
      attempt.assertActive();

      if (connectionError) {
        throw connectionError;
      }

      // MCP Initialize handshake
      await connection.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        clientInfo: {
          name: 'autohand',
          version: '1.0.0',
        },
      });
      attempt.assertActive();

      // Send initialized notification to complete handshake
      connection.notify('notifications/initialized');

      // Discover available tools
      const toolsResult = (await connection.request('tools/list', {})) as {
        tools?: McpRawTool[];
      };
      attempt.assertActive();

      const tools: McpToolDefinition[] = (toolsResult?.tools ?? []).map((rawTool) =>
        convertMcpToolToAutohand(rawTool, config.name)
      );

      handshakeComplete = true;
      return { connection, tools };
    } catch (error) {
      // Clean up on failure
      await connection.stop().catch(() => {});
      if (error instanceof McpConnectionCancelledError) throw error;

      let errMsg = error instanceof Error ? error.message : String(error);
      if (errMsg === 'MCP connection closed') {
        errMsg = typeof closeCode === 'number'
          ? `MCP connection closed (server exited with code ${closeCode})`
          : 'MCP connection closed before initialization completed';
      } else if (error instanceof Error && 'code' in error && error.code === 'EPIPE' && typeof closeCode === 'number') {
        errMsg = `${errMsg} (server exited with code ${closeCode})`;
      }

      // Enrich error with stderr output for diagnostics
      const detail = stderrCapture.tail();
      if (detail) {
        const stderrSnippet = detail.length > 500 ? detail.slice(-500) : detail;
        throw new Error(`${errMsg}\n  Server stderr (tail): ${stderrSnippet}`);
      }

      throw new Error(errMsg);
    } finally {
      stderrCapture.detach();
      if (!handshakeComplete) attempt.release(connection);
    }
  }

  /**
   * Stores connected server state and attaches lifecycle listeners.
   */
  private async registerConnectedStdioServer(
    config: McpServerConfig,
    connection: McpStdioConnection,
    tools: McpToolDefinition[],
    attempt: McpConnectAttempt,
  ): Promise<void> {
    try {
      attempt.markConnected(connection);
    } catch (error) {
      await connection.stop().catch(() => {});
      throw error;
    }
    connection.on('close', (code: number | null | undefined) => {
      const state = this.servers.get(config.name);
      // Only mutate state if currently connected.
      // Preserve existing error state from handshake failures.
      if (state && state.status === 'connected') {
        state.status = 'error';
        state.error = typeof code === 'number'
          ? `MCP server process exited with code ${code}`
          : 'MCP server disconnected unexpectedly';
        this.notifyStateChange();
      }
    });

    // Store server state
    this.servers.set(config.name, {
      config,
      status: 'connected',
      tools,
    });

    this.connections.set(config.name, connection);
  }

  /**
   * Connects to an MCP server via HTTP (Streamable HTTP) transport.
   * Sends JSON-RPC requests as HTTP POST to the configured URL.
   */
  private async connectHttp(config: McpServerConfig, attempt: McpConnectAttempt): Promise<void> {
    const connection = new McpHttpConnection(config);
    attempt.track(connection);

    try {
      await connection.start();
      attempt.assertActive();

      // MCP Initialize handshake
      await connection.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        clientInfo: {
          name: 'autohand',
          version: '1.0.0',
        },
      });
      attempt.assertActive();

      // Send initialized notification to complete handshake
      connection.notify('notifications/initialized');

      // Discover available tools
      const toolsResult = (await connection.request('tools/list', {})) as {
        tools?: McpRawTool[];
      };
      attempt.assertActive();

      const tools: McpToolDefinition[] = (toolsResult?.tools ?? []).map((rawTool) =>
        convertMcpToolToAutohand(rawTool, config.name)
      );
      attempt.markConnected(connection);

      // Store server state
      this.servers.set(config.name, {
        config,
        status: 'connected',
        tools,
      });

      this.connections.set(config.name, connection);
    } catch (error) {
      await connection.stop().catch(() => {});
      throw error;
    } finally {
      attempt.release(connection);
    }
  }

  /**
   * Connects to an MCP server via SSE transport.
   * Currently a placeholder -- SSE transport requires an HTTP client
   * with SSE support which will be added in a future iteration.
   */
  private async connectSse(config: McpServerConfig): Promise<void> {
    // SSE transport is not yet fully implemented.
    // For now, store the config as disconnected with a note.
    this.servers.set(config.name, {
      config,
      status: 'error',
      tools: [],
      error: 'SSE transport is not yet implemented. Use stdio or http transport instead.',
    });

    throw new Error(
      `SSE transport for MCP server "${config.name}" is not yet implemented. Use stdio or http transport instead.`
    );
  }
}
