/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { McpStartupCoordinator } from '../../../src/core/agent/McpStartupCoordinator.js';

describe('McpStartupCoordinator', () => {
  it.each(['ollama', 'llamacpp', 'lmstudio', 'mlx', 'custom:local-demo'])(
    'skips eager MCP startup noise for local/custom provider %s when only built-in servers are present',
    (provider) => {
      const lines: string[] = [];
      const coordinator = new McpStartupCoordinator({
        isEnabled: () => true,
        getProvider: () => provider,
        getConfiguredServers: () => [
          { name: 'autohand-squad', autoConnect: true },
          { name: 'autohand-computer-use', autoConnect: true },
        ],
        getRuntimeServers: () => [],
        writeLine: (line) => lines.push(line),
      });

      expect(coordinator.shouldSkipEagerStartup()).toBe(true);

      coordinator.prepareForInteractiveStartup();
      expect(lines).toEqual([]);
      expect(coordinator.describePendingConnections()).toBeNull();

      coordinator.markConnectStarted();
      coordinator.markSummaryPending();
      coordinator.flushSummaryIfPending();
      expect(lines).toEqual([]);
    },
  );

  it('skips eager MCP startup noise for local providers when getExplicitlyConfiguredServers is empty', () => {
    const lines: string[] = [];
    const coordinator = new McpStartupCoordinator({
      isEnabled: () => true,
      getProvider: () => 'ollama',
      getExplicitlyConfiguredServers: () => [],
      getConfiguredServers: () => [{ name: 'github', autoConnect: true }],
      getRuntimeServers: () => [],
      writeLine: (line) => lines.push(line),
    });

    expect(coordinator.shouldSkipEagerStartup()).toBe(true);
    coordinator.prepareForInteractiveStartup();
    expect(lines).toEqual([]);
    expect(coordinator.describePendingConnections()).toBeNull();
  });

  it('preserves full MCP startup behavior for local providers when MCP servers are explicitly configured', () => {
    const lines: string[] = [];
    let connected = false;
    const coordinator = new McpStartupCoordinator({
      isEnabled: () => true,
      getProvider: () => 'custom:local-vllm',
      getExplicitlyConfiguredServers: () => [{ name: 'github', autoConnect: true }],
      getConfiguredServers: () => [{ name: 'github', autoConnect: true }],
      getRuntimeServers: () => (connected ? [{ name: 'github', status: 'connected', toolCount: 2 }] : []),
      writeLine: (line) => lines.push(line),
    });

    expect(coordinator.shouldSkipEagerStartup()).toBe(false);

    coordinator.prepareForInteractiveStartup();
    expect(lines.some((line) => line.includes('MCP startup: connecting 1 server'))).toBe(true);
    expect(coordinator.describePendingConnections()).toBe('Connecting MCP servers (github)...');

    connected = true;
    coordinator.markConnectStarted();
    coordinator.markSummaryPending();
    coordinator.flushSummaryIfPending();

    expect(lines.some((line) => line.includes('MCP startup') && !line.includes('connecting'))).toBe(true);
    expect(lines.some((line) => line.includes('github connected (2 tools)'))).toBe(true);
  });

  it('preserves full MCP startup behavior for cloud providers', () => {
    const lines: string[] = [];
    const coordinator = new McpStartupCoordinator({
      isEnabled: () => true,
      getProvider: () => 'openrouter',
      getConfiguredServers: () => [{ name: 'autohand-squad', autoConnect: true }],
      getRuntimeServers: () => [],
      writeLine: (line) => lines.push(line),
    });

    expect(coordinator.shouldSkipEagerStartup()).toBe(false);
    coordinator.prepareForInteractiveStartup();
    expect(lines.some((line) => line.includes('MCP startup: connecting 1 server'))).toBe(true);
    expect(coordinator.describePendingConnections()).toBe('Connecting MCP servers (autohand-squad)...');
  });
});
