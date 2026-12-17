/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import chalk from 'chalk';
import { AUTOHAND_COMPUTER_USE_APP_NAME } from '../../computer/autohandComputerUse.js';
import { isComputerUseMcpServerName } from '../../computer/cuaDriver.js';
import {
  buildMcpStartupSummaryRows,
  getAutoConnectMcpServerNames,
  truncateMcpStartupError,
  type McpStartupConfiguredServer,
  type McpStartupRuntimeServer,
} from '../mcpStartupHistory.js';
import { isLocalOrCustomProvider } from './SystemPromptBuilder.js';

export interface McpStartupCoordinatorOptions {
  isEnabled: () => boolean;
  getConfiguredServers: () => McpStartupConfiguredServer[] | undefined;
  getRuntimeServers: () => McpStartupRuntimeServer[];
  getProvider?: () => string | undefined;
  getExplicitlyConfiguredServers?: () => McpStartupConfiguredServer[] | undefined;
  writeLine?: (line: string) => void;
  now?: () => number;
}

const MAX_PENDING_SERVERS_IN_STATUS = 3;

function isBuiltInMcpServerName(name: string): boolean {
  const normalized = name.trim().replace(/_/g, '-').toLowerCase();
  return isComputerUseMcpServerName(normalized) || normalized === 'autohand-squad';
}

function displayMcpServerName(name: string): string {
  return isComputerUseMcpServerName(name)
    ? AUTOHAND_COMPUTER_USE_APP_NAME
    : name;
}

export class McpStartupCoordinator {
  private autoConnectServers: string[] = [];
  private connectStartedAt: number | null = null;
  private summaryPrinted = false;
  private summaryPending = false;

  constructor(private readonly options: McpStartupCoordinatorOptions) {}

  shouldSkipEagerStartup(): boolean {
    if (!this.options.isEnabled()) {
      return true;
    }
    if (!isLocalOrCustomProvider(this.options.getProvider?.())) {
      return false;
    }
    if (this.options.getExplicitlyConfiguredServers) {
      return getAutoConnectMcpServerNames(this.options.getExplicitlyConfiguredServers()).length === 0;
    }
    const configured = getAutoConnectMcpServerNames(this.options.getConfiguredServers());
    return !configured.some((name) => !isBuiltInMcpServerName(name));
  }

  prepareForInteractiveStartup(): void {
    this.connectStartedAt = null;
    this.summaryPrinted = false;
    this.summaryPending = false;

    if (this.shouldSkipEagerStartup()) {
      this.autoConnectServers = [];
      return;
    }

    this.autoConnectServers = getAutoConnectMcpServerNames(this.options.getConfiguredServers());
    if (this.autoConnectServers.length === 0) {
      return;
    }

    const count = this.autoConnectServers.length;
    const label = count === 1 ? 'server' : 'servers';
    this.write(chalk.gray(`MCP startup: connecting ${count} ${label} in background...`));
  }

  /**
   * Names the auto-connect servers that have neither connected nor failed yet,
   * shaped for a single status line. Null when nothing is still connecting.
   */
  describePendingConnections(): string | null {
    if (this.shouldSkipEagerStartup() || this.autoConnectServers.length === 0) {
      return null;
    }
    const settled = new Set(this.options.getRuntimeServers().map((server) => server.name));
    const pending = this.autoConnectServers.filter((name) => !settled.has(name));
    if (pending.length === 0) {
      return null;
    }
    const shown = pending
      .slice(0, MAX_PENDING_SERVERS_IN_STATUS)
      .map(displayMcpServerName);
    const overflow = pending.length - shown.length;
    const names = overflow > 0 ? `${shown.join(', ')}, +${overflow}` : shown.join(', ');
    return `Connecting MCP servers (${names})...`;
  }

  markConnectStarted(): void {
    this.connectStartedAt = this.options.now?.() ?? Date.now();
  }

  markSummaryPending(): void {
    this.summaryPending = true;
  }

  flushSummaryIfPending(): void {
    if (!this.summaryPending) {
      return;
    }

    this.summaryPending = false;
    this.printSummaryIfNeeded();
  }

  printSummaryIfNeeded(): void {
    if (this.summaryPrinted) {
      return;
    }
    if (this.shouldSkipEagerStartup() || this.autoConnectServers.length === 0) {
      this.summaryPrinted = true;
      return;
    }

    this.summaryPrinted = true;

    const rows = buildMcpStartupSummaryRows(
      this.autoConnectServers,
      this.options.getRuntimeServers()
    );

    const elapsed = this.connectStartedAt
      ? formatElapsedTime(this.connectStartedAt, this.options.now?.() ?? Date.now())
      : null;

    const connected = rows.filter((row) => row.status === 'connected').length;
    const failed = rows.filter((row) => row.status === 'error').length;
    const disconnected = rows.filter((row) => row.status === 'disconnected').length;
    const summaryParts = [
      `${connected} connected`,
      failed > 0 ? `${failed} failed` : null,
      disconnected > 0 ? `${disconnected} disconnected` : null,
    ].filter(Boolean).join(', ');
    const elapsedSuffix = elapsed ? ` in ${elapsed}` : '';

    this.write(chalk.bold('\n* MCP startup'));
    this.write(chalk.gray(`  Async connection phase complete${elapsedSuffix} (${summaryParts})`));

    for (const row of rows) {
      if (row.status === 'connected') {
        const toolLabel = row.toolCount === 1 ? 'tool' : 'tools';
        this.write(`  ${chalk.green('✓')} ${displayMcpServerName(row.name)} connected (${row.toolCount} ${toolLabel})`);
        continue;
      }

      if (row.status === 'error') {
        const errorSuffix = row.error
          ? `: ${truncateMcpStartupError(row.error)}`
          : '';
        this.write(`  ${chalk.red('✖')} ${displayMcpServerName(row.name)} failed${errorSuffix}`);
        continue;
      }

      this.write(`  ${chalk.yellow('○')} ${displayMcpServerName(row.name)} not connected`);
    }

    this.write('');
  }

  private write(line: string): void {
    if (this.options.writeLine) {
      this.options.writeLine(line);
      return;
    }
    console.log(line);
  }
}

function formatElapsedTime(startedAt: number, now: number): string {
  const ms = Math.max(0, now - startedAt);
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}
