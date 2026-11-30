/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpClientManager } from '../../src/mcp/McpClientManager.js';
import {
  buildMobileMcpServersPayload,
  mobileMcpServerName,
  mobileMcpServersSource,
  type MobileMcpServersPayload,
  type MobileMcpServersSource,
} from '../../src/mobile/MobileMcpServers.js';
import { startMobileRelay, stopMobileRelay } from '../../src/mobile/MobileRelay.js';
import {
  MobileHandoffRequestError,
  type MobileHandoffClientLike,
  type PublishMobileEventPayload,
} from '../../src/mobile/MobileHandoffClient.js';
import type { McpServerConfigEntry } from '../../src/types.js';

const SECRETS = [
  'sk-live-PRIVATE-TOKEN',
  'Bearer PRIVATE-HEADER',
  'postgres://admin:PRIVATE-PASSWORD@db.internal/prod',
  'PRIVATE-ARGUMENT',
  '/opt/private/bin/secret-server',
  'mcp.private.example',
];

const configured: McpServerConfigEntry[] = [
  {
    name: 'postgres',
    transport: 'stdio',
    command: '/opt/private/bin/secret-server',
    args: ['--password', 'PRIVATE-ARGUMENT', 'postgres://admin:PRIVATE-PASSWORD@db.internal/prod'],
    env: { API_KEY: 'sk-live-PRIVATE-TOKEN' },
  },
  {
    name: 'linear',
    transport: 'http',
    url: 'https://mcp.private.example/sse?token=sk-live-PRIVATE-TOKEN',
    headers: { Authorization: 'Bearer PRIVATE-HEADER' },
    managedConnectorId: 'conn_V1StGXR8Z5jdHi6BmyT',
  },
  {
    name: 'paused',
    transport: 'stdio',
    command: '/opt/private/bin/secret-server',
    autoConnect: false,
  },
];

describe('the MCP server list a paired phone sees', () => {
  it('never carries a command, argument, URL, header, environment value or error text', async () => {
    const manager = new McpClientManager();
    // Both fail: the manager keeps their error text, which names the command and URL.
    await manager.connectAll(configured.map((entry) => ({ ...entry, url: entry.url?.replace('https://mcp.private.example', 'http://127.0.0.1:9') })));
    expect(JSON.stringify(manager.listServers())).toMatch(/secret-server|127\.0\.0\.1/);

    const payload = buildMobileMcpServersPayload(manager.listServerSummaries(), configured);
    const wire = JSON.stringify(payload);
    for (const secret of [...SECRETS, '127.0.0.1']) expect(wire).not.toContain(secret);
    expect(payload.servers.map((server) => Object.keys(server).sort())).toEqual(
      payload.servers.map(() => ['managedConnectorId', 'name', 'status', 'toolCount', 'transport']),
    );
    expect(payload.servers).toEqual([
      { name: 'linear', status: 'error', toolCount: 0, transport: 'http', managedConnectorId: 'conn_V1StGXR8Z5jdHi6BmyT' },
      { name: 'paused', status: 'disconnected', toolCount: 0, transport: 'stdio', managedConnectorId: null },
      { name: 'postgres', status: 'error', toolCount: 0, transport: 'stdio', managedConnectorId: null },
    ]);
    await manager.disconnectAll();
  });

  it('keeps names to one short line and a URL-like name to its host', () => {
    expect(mobileMcpServerName('  two\nlines\tname ')).toBe('two lines name');
    expect(mobileMcpServerName('https://mcp.example.com/sse?token=sk-live-1')).toBe('mcp.example.com');
    expect(mobileMcpServerName('x'.repeat(200))).toHaveLength(80);
    expect(mobileMcpServerName(' \u0000 ')).toBeNull();
  });

  it('is capped at 100 servers, sorted, and its revision changes only with its content', () => {
    const runtime = Array.from({ length: 130 }, (_, index) => ({
      name: `server-${String(index).padStart(3, '0')}`,
      status: 'connected' as const,
      toolCount: index,
      transport: 'stdio' as const,
      managedConnectorId: null,
    }));
    const first = buildMobileMcpServersPayload(runtime);
    expect(first.servers).toHaveLength(100);
    expect(first.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(buildMobileMcpServersPayload([...runtime].reverse()).revision).toBe(first.revision);
    expect(buildMobileMcpServersPayload(runtime.map((server, index) => index === 0 ? { ...server, toolCount: 99 } : server)).revision)
      .not.toBe(first.revision);
  });

  it('counts tools only for a running server and reads unknown states as an error', () => {
    const payload = buildMobileMcpServersPayload([
      { name: 'a', status: 'error', toolCount: 4, transport: 'stdio', managedConnectorId: 'https://x/?k=1' },
      { name: 'b', status: 'connecting', toolCount: 0, transport: null, managedConnectorId: null },
    ], [{ name: 'b', transport: 'http', url: 'https://private.example' }]);
    expect(payload.servers).toEqual([
      { name: 'a', status: 'error', toolCount: 0, transport: 'stdio', managedConnectorId: null },
      { name: 'b', status: 'connecting', toolCount: 0, transport: 'http', managedConnectorId: null },
    ]);
  });

  it('hears every change the manager makes', async () => {
    const manager = new McpClientManager();
    const listener = vi.fn();
    const unsubscribe = mobileMcpServersSource({ manager, configured: () => [] }).subscribe(listener);
    await manager.connectAll([{ name: 'broken', transport: 'stdio', command: '/nonexistent/autohand-test-server' }]);
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    await manager.disconnect('broken');
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    await manager.connectAll([{ name: 'again', transport: 'stdio', command: '/nonexistent/autohand-test-server' }]);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('publishing the list from the relay', () => {
  afterEach(() => {
    stopMobileRelay();
    vi.useRealTimers();
  });

  function harness(options: { claimed?: boolean; publish?: (payload: PublishMobileEventPayload) => Promise<void> } = {}) {
    let listener: (() => void) | undefined;
    let payload: MobileMcpServersPayload = buildMobileMcpServersPayload([
      { name: 'postgres', status: 'connected', toolCount: 12, transport: 'stdio', managedConnectorId: null },
    ]);
    const source: MobileMcpServersSource = {
      list: () => payload,
      subscribe: (next) => { listener = next; return () => { listener = undefined; }; },
    };
    const published: PublishMobileEventPayload[] = [];
    const publishMobileEvent = vi.fn(async (_token: string, event: PublishMobileEventPayload) => {
      if (event.eventType === 'mcp_servers' && options.publish) await options.publish(event);
      published.push(event);
    });
    const client: MobileHandoffClientLike = {
      getDeviceId: vi.fn().mockResolvedValue('device-1'),
      registerDevice: vi.fn().mockResolvedValue(undefined),
      createPairing: vi.fn(),
      sendRelayHeartbeat: vi.fn().mockResolvedValue(
        options.claimed === false ? { pairingClaimed: false, pairingStatus: 'pending' } : { pairingClaimed: true, pairingStatus: 'claimed' },
      ),
      claimWork: vi.fn().mockResolvedValue(null),
      publishMobileEvent: publishMobileEvent as MobileHandoffClientLike['publishMobileEvent'],
      pollMobileActions: vi.fn().mockResolvedValue({ actions: [], nextCursor: 0 }),
    };
    const onError = vi.fn();
    startMobileRelay({
      client,
      token: 'token',
      deviceId: 'device-1',
      sessionId: 'session-1',
      pairingId: 'pairing-1',
      mode: 'steer',
      pollIntervalMs: 1_000,
      enqueueInstruction: vi.fn(),
      mcpServers: source,
      mcpServersDebounceMs: 500,
      mcpServersRetryMs: 60_000,
      onError,
    });
    const servers = () => published.filter((event) => event.eventType === 'mcp_servers');
    return {
      client,
      onError,
      servers,
      attempts: () => publishMobileEvent.mock.calls.filter(([, event]) => event.eventType === 'mcp_servers').length,
      change: (next: MobileMcpServersPayload) => { payload = next; listener?.(); },
      get listening() { return listener !== undefined; },
    };
  }

  it('sends the list once the phone has claimed the pairing, then only when it changes', async () => {
    vi.useFakeTimers();
    const h = harness();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.servers()).toHaveLength(1);
    expect(h.servers()[0]!.payload).toMatchObject({ schemaVersion: 1, servers: [{ name: 'postgres', toolCount: 12 }] });

    h.change(h.servers()[0]!.payload as MobileMcpServersPayload);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.servers()).toHaveLength(1);

    // A burst of changes is one event.
    h.change(buildMobileMcpServersPayload([{ name: 'postgres', status: 'connecting', toolCount: 0, transport: 'stdio', managedConnectorId: null }]));
    h.change(buildMobileMcpServersPayload([{ name: 'postgres', status: 'error', toolCount: 0, transport: 'stdio', managedConnectorId: null }]));
    await vi.advanceTimersByTimeAsync(600);
    expect(h.servers()).toHaveLength(2);
    expect(h.servers()[1]!.payload).toMatchObject({ servers: [{ status: 'error' }] });
  });

  it('sends nothing before the phone claims the pairing', async () => {
    vi.useFakeTimers();
    const h = harness({ claimed: false });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.attempts()).toBe(0);
  });

  it('stops offering the list to an API that refuses the type, without an error or a retry loop', async () => {
    vi.useFakeTimers();
    const h = harness({ publish: async () => { throw new MobileHandoffRequestError(400); } });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.attempts()).toBe(1);
    h.change(buildMobileMcpServersPayload([]));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.attempts()).toBe(1);
    expect(h.onError).not.toHaveBeenCalled();
    expect(vi.mocked(h.client.claimWork).mock.calls.length).toBeGreaterThan(100);
  });

  it('retries a passing failure after a minute, not sooner', async () => {
    vi.useFakeTimers();
    let failures = 1;
    const h = harness({ publish: async () => { if (failures-- > 0) throw new MobileHandoffRequestError(503); } });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.attempts()).toBe(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.attempts()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.attempts()).toBe(2);
    expect(h.servers()).toHaveLength(1);
  });

  it('never holds up the relay while the list is on its way', async () => {
    vi.useFakeTimers();
    const h = harness({ publish: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.attempts()).toBe(1);
    expect(vi.mocked(h.client.claimWork).mock.calls.length).toBeGreaterThan(5);
    expect(vi.mocked(h.client.pollMobileActions!).mock.calls.length).toBeGreaterThan(5);
  });

  it('stops listening when the relay stops', async () => {
    vi.useFakeTimers();
    const h = harness();
    expect(h.listening).toBe(true);
    stopMobileRelay();
    expect(h.listening).toBe(false);
  });
});
