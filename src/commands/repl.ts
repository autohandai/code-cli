/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SlashCommand } from '../core/slashCommandTypes.js';
import type {
  ReplInspectorExtensionSummary,
  ReplInspectorSnapshot,
} from '../ui/ink/ReplInspectorPanel.js';

export const metadata: SlashCommand = {
  command: '/repl',
  description: 'Inspect interactive REPL state, keybindings, extensions, and input triggers',
  implemented: true,
  subcommands: [
    { name: 'text', description: 'Print a plain-text REPL inspection summary' },
  ],
};

export interface ReplCommandContext {
  getSnapshot: () => ReplInspectorSnapshot;
  onOpenReplInspector?: (snapshot: ReplInspectorSnapshot) => void;
  isNonInteractive?: boolean;
}

const TEXT_MODE_ARGS = new Set(['text', 'plain', '--text', '--plain']);

function formatExtensionContributions(ext: ReplInspectorExtensionSummary): string {
  const parts: string[] = [];
  if (ext.commands.length > 0) parts.push(`commands=${ext.commands.join(',')}`);
  if (ext.views.length > 0) parts.push(`views=${ext.views.join(',')}`);
  if (ext.providers.length > 0) parts.push(`providers=${ext.providers.join(',')}`);
  if (ext.keybindings > 0) parts.push(`keybindings=${ext.keybindings}`);
  if (ext.hooks > 0) parts.push(`hooks=${ext.hooks}`);
  if (ext.selectionActions > 0) parts.push(`selectionActions=${ext.selectionActions}`);
  if (ext.mentionProviders > 0) parts.push(`mentionProviders=${ext.mentionProviders}`);
  if (ext.inputTransforms > 0) parts.push(`inputTransforms=${ext.inputTransforms}`);
  return parts.length > 0 ? parts.join(' · ') : 'none';
}

export function formatReplSnapshot(snapshot: ReplInspectorSnapshot): string {
  const lines: string[] = [
    'REPL Inspector',
    `  Renderer: ${snapshot.renderer}`,
    `  Terminal: ${snapshot.terminalColumns}x${snapshot.terminalRows}`,
    `  Mouse: ${snapshot.mouseEnabled ? 'enabled' : 'disabled'}`,
    `  OSC 8 links: ${snapshot.osc8Links ? 'enabled' : 'disabled'}`,
    `  Keybinding profile: ${snapshot.keybindingProfile}`,
    '',
    `Keybindings (${snapshot.keybindings.length}):`,
  ];

  if (snapshot.keybindings.length === 0) {
    lines.push('  (none)');
  } else {
    const leftWidth = Math.min(
      26,
      Math.max(12, ...snapshot.keybindings.map((kb) => kb.left.length + 2)),
    );
    for (const kb of snapshot.keybindings) {
      lines.push(`  ${kb.left.padEnd(leftWidth)}${kb.right}`);
    }
  }

  lines.push('', `Extensions (${snapshot.extensions.length}):`);
  if (snapshot.extensions.length === 0) {
    lines.push('  (none)');
  } else {
    for (const ext of snapshot.extensions) {
      const trust = ext.trusted ? 'trusted' : 'untrusted';
      lines.push(`  ${ext.id}@${ext.version} [${ext.scope}, ${trust}]`);
      lines.push(`    contributions: ${formatExtensionContributions(ext)}`);
    }
  }

  lines.push('', `Triggers (${snapshot.triggers.length}):`);
  if (snapshot.triggers.length === 0) {
    lines.push('  (none)');
  } else {
    for (const trigger of snapshot.triggers) {
      lines.push(`  ${trigger.prefix}  ${trigger.label} [${trigger.source}]`);
    }
  }

  lines.push('', `Diagnostics (${snapshot.diagnostics.length}):`);
  if (snapshot.diagnostics.length === 0) {
    lines.push('  (none)');
  } else {
    for (const diag of snapshot.diagnostics) {
      const prefix = diag.extensionId ? `[${diag.extensionId}] ` : '';
      lines.push(`  - ${prefix}${diag.message}`);
    }
  }

  return lines.join('\n');
}

export async function handler(
  ctx: ReplCommandContext,
  args: string[] = [],
): Promise<string | null> {
  const snapshot = ctx.getSnapshot();
  const wantsText = args.some((arg) => TEXT_MODE_ARGS.has(arg.trim().toLowerCase()));

  if (!ctx.isNonInteractive && ctx.onOpenReplInspector && !wantsText) {
    ctx.onOpenReplInspector(snapshot);
    return null;
  }

  return formatReplSnapshot(snapshot);
}
