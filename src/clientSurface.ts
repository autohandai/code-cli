/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/** Integrations that launch the CLI and have a corresponding API surface. */
export const CLIENT_SURFACES = ['chrome', 'slack', 'desktop', 'mobile', 'vscode', 'zed'] as const;
export type ClientSurface = typeof CLIENT_SURFACES[number];

export function callingSurface(): ClientSurface | undefined {
  const client = process.env.AUTOHAND_CLIENT_NAME?.trim().toLowerCase();
  return CLIENT_SURFACES.find(surface => surface === client);
}
