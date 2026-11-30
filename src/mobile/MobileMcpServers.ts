/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { createHash } from 'node:crypto';
import type { McpServerSummary } from '../mcp/McpClientManager.js';
import type { McpServerConfigEntry } from '../types.js';

/**
 * The MCP servers this session runs, as the paired phone shows them under
 * Connectors (mobile ADR 0037, "MCP servers on a paired computer").
 *
 * Only a name, the running state, a tool count, the transport and the
 * account connector id leave the computer. Commands, arguments, URLs,
 * headers, environment values, error text and tool descriptions never do:
 * they are not read here at all.
 */
export const MOBILE_MCP_SERVERS_SCHEMA_VERSION = 1;
export const MAX_MOBILE_MCP_SERVERS = 100;
export const MAX_MOBILE_MCP_SERVER_NAME = 80;

export type MobileMcpServerStatus = 'connected' | 'connecting' | 'disconnected' | 'error';
export type MobileMcpServerTransport = 'stdio' | 'http' | 'sse';

export interface MobileMcpServer {
  name: string;
  status: MobileMcpServerStatus;
  toolCount: number;
  transport: MobileMcpServerTransport | null;
  managedConnectorId: string | null;
}

export interface MobileMcpServersPayload {
  schemaVersion: typeof MOBILE_MCP_SERVERS_SCHEMA_VERSION;
  revision: string;
  servers: MobileMcpServer[];
}

/** Where a relay reads the session's servers and hears that they changed. */
export interface MobileMcpServersSource {
  list(): MobileMcpServersPayload;
  subscribe(listener: () => void): () => void;
}

const STATUSES = new Set<MobileMcpServerStatus>(['connected', 'connecting', 'disconnected', 'error']);
const TRANSPORTS = new Set<MobileMcpServerTransport>(['stdio', 'http', 'sse']);
const CONNECTOR_ID = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * A display name: one line, at most 80 characters. A name someone wrote as
 * a URL keeps only its host, so a token in its path or query stays home.
 */
export function mobileMcpServerName(raw: string): string | null {
  let name = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.includes('://')) {
    try {
      name = new URL(name).hostname;
    } catch {
      name = '';
    }
  }
  const characters = [...name];
  if (characters.length > MAX_MOBILE_MCP_SERVER_NAME) {
    name = characters.slice(0, MAX_MOBILE_MCP_SERVER_NAME).join('').trim();
  }
  return name || null;
}

/**
 * The payload for the servers the manager knows, completed by the servers the
 * session is configured with (a configured server that is not running shows
 * as disconnected, as `/mcp` lists it).
 */
export function buildMobileMcpServersPayload(
  runtime: readonly McpServerSummary[],
  configured: readonly McpServerConfigEntry[] = [],
): MobileMcpServersPayload {
  const byName = new Map<string, MobileMcpServer>();
  const configuredByName = new Map(configured.map((entry) => [entry.name, entry]));
  const add = (
    rawName: string,
    status: string,
    toolCount: number,
    transport: string | null | undefined,
    managedConnectorId: string | null | undefined,
  ) => {
    const name = mobileMcpServerName(rawName);
    if (!name || byName.has(name)) return;
    byName.set(name, {
      name,
      status: STATUSES.has(status as MobileMcpServerStatus) ? status as MobileMcpServerStatus : 'error',
      toolCount: status === 'connected' && Number.isInteger(toolCount)
        ? Math.min(Math.max(toolCount, 0), 10_000)
        : 0,
      transport: TRANSPORTS.has(transport as MobileMcpServerTransport)
        ? transport as MobileMcpServerTransport
        : null,
      managedConnectorId: typeof managedConnectorId === 'string' && CONNECTOR_ID.test(managedConnectorId)
        ? managedConnectorId
        : null,
    });
  };
  for (const server of runtime) {
    const entry = configuredByName.get(server.name);
    add(
      server.name,
      server.status,
      server.toolCount,
      server.transport ?? entry?.transport,
      server.managedConnectorId ?? entry?.managedConnectorId,
    );
  }
  for (const entry of configured) {
    add(entry.name, 'disconnected', 0, entry.transport, entry.managedConnectorId);
  }
  const servers = [...byName.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, MAX_MOBILE_MCP_SERVERS);
  return {
    schemaVersion: MOBILE_MCP_SERVERS_SCHEMA_VERSION,
    revision: `sha256:${createHash('sha256').update(JSON.stringify(servers)).digest('hex')}`,
    servers,
  };
}

/** The live session's servers, read from its MCP manager. */
export function mobileMcpServersSource(input: {
  manager: {
    listServerSummaries(): McpServerSummary[];
    onStateChange(listener: () => void): () => void;
  };
  configured: () => readonly McpServerConfigEntry[] | undefined;
}): MobileMcpServersSource {
  return {
    list: () => buildMobileMcpServersPayload(input.manager.listServerSummaries(), input.configured() ?? []),
    subscribe: (listener) => input.manager.onStateChange(listener),
  };
}
