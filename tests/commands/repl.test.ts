/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import {
  formatReplSnapshot,
  handler,
  metadata,
  type ReplCommandContext,
} from '../../src/commands/repl.js';
import type { ReplInspectorSnapshot } from '../../src/ui/ink/ReplInspectorPanel.js';

function createSnapshot(overrides: Partial<ReplInspectorSnapshot> = {}): ReplInspectorSnapshot {
  return {
    renderer: 'full-screen-ink',
    terminalColumns: 120,
    terminalRows: 40,
    mouseEnabled: true,
    osc8Links: true,
    keybindingProfile: 'default',
    keybindings: [
      { left: 'ctrl+l', right: 'Clear screen' },
      { left: 'shift+tab', right: 'Cycle interaction mode' },
    ],
    triggers: [
      { prefix: '/', label: 'Slash commands', source: 'builtin' },
      { prefix: '@', label: 'File mentions', source: 'builtin' },
      { prefix: '#', label: 'Issue references', source: 'acme.tracker' },
    ],
    extensions: [
      {
        id: 'acme.tracker',
        version: '1.2.0',
        scope: 'workspace',
        trusted: true,
        commands: ['/issues'],
        views: ['issue-board'],
        keybindings: 2,
        hooks: 1,
        providers: ['linear'],
        selectionActions: 1,
        mentionProviders: 1,
        inputTransforms: 0,
      },
      {
        id: 'community.sandbox',
        version: '0.1.0',
        scope: 'user',
        trusted: false,
        commands: [],
        views: [],
        keybindings: 0,
        hooks: 0,
        providers: [],
        selectionActions: 0,
        mentionProviders: 0,
        inputTransforms: 0,
      },
    ],
    diagnostics: [
      { extensionId: 'community.sandbox', message: 'Extension is untrusted; hooks disabled.' },
      { message: 'OSC 8 hyperlink capability inferred from TERM_PROGRAM.' },
    ],
    ...overrides,
  };
}

describe('/repl command', () => {
  it('exports expected slash command metadata', () => {
    expect(metadata.command).toBe('/repl');
    expect(metadata.description).toBe(
      'Inspect interactive REPL state, keybindings, extensions, and input triggers',
    );
    expect(metadata.implemented).toBe(true);
  });

  it('opens the interactive inspector panel and returns null when interactive', async () => {
    const snapshot = createSnapshot();
    const onOpenReplInspector = vi.fn();
    const ctx: ReplCommandContext = {
      getSnapshot: () => snapshot,
      onOpenReplInspector,
      isNonInteractive: false,
    };

    const result = await handler(ctx);

    expect(result).toBeNull();
    expect(onOpenReplInspector).toHaveBeenCalledTimes(1);
    expect(onOpenReplInspector).toHaveBeenCalledWith(snapshot);
  });

  it.each([
    [['text']],
    [['plain']],
    [['TEXT']],
    [['  plain  ']],
    [['--text']],
    [['--plain']],
  ])('returns plain-text summary instead of opening panel when args=%j', async (args) => {
    const snapshot = createSnapshot();
    const onOpenReplInspector = vi.fn();
    const ctx: ReplCommandContext = {
      getSnapshot: () => snapshot,
      onOpenReplInspector,
      isNonInteractive: false,
    };

    const result = await handler(ctx, args);

    expect(onOpenReplInspector).not.toHaveBeenCalled();
    expect(result).toBe(formatReplSnapshot(snapshot));
  });

  it('returns plain-text summary in non-interactive mode even when onOpenReplInspector exists', async () => {
    const snapshot = createSnapshot();
    const onOpenReplInspector = vi.fn();
    const ctx: ReplCommandContext = {
      getSnapshot: () => snapshot,
      onOpenReplInspector,
      isNonInteractive: true,
    };

    const result = await handler(ctx);

    expect(onOpenReplInspector).not.toHaveBeenCalled();
    expect(result).toBe(formatReplSnapshot(snapshot));
  });

  it('returns plain-text summary when onOpenReplInspector is not provided', async () => {
    const snapshot = createSnapshot();
    const ctx: ReplCommandContext = {
      getSnapshot: () => snapshot,
    };

    const result = await handler(ctx);

    expect(result).toBe(formatReplSnapshot(snapshot));
  });

  it('formats full snapshot details in formatReplSnapshot', () => {
    const output = formatReplSnapshot(createSnapshot());

    expect(output).toContain('REPL Inspector');
    expect(output).toContain('Renderer: full-screen-ink');
    expect(output).toContain('Terminal: 120x40');
    expect(output).toContain('Mouse: enabled');
    expect(output).toContain('OSC 8 links: enabled');
    expect(output).toContain('Keybinding profile: default');
    expect(output).toContain('Keybindings (2):');
    expect(output).toContain('ctrl+l');
    expect(output).toContain('Clear screen');
    expect(output).toContain('Extensions (2):');
    expect(output).toContain('acme.tracker@1.2.0 [workspace, trusted]');
    expect(output).toContain('commands=/issues');
    expect(output).toContain('views=issue-board');
    expect(output).toContain('providers=linear');
    expect(output).toContain('community.sandbox@0.1.0 [user, untrusted]');
    expect(output).toContain('contributions: none');
    expect(output).toContain('Triggers (3):');
    expect(output).toContain('/  Slash commands [builtin]');
    expect(output).toContain('#  Issue references [acme.tracker]');
    expect(output).toContain('Diagnostics (2):');
    expect(output).toContain('[community.sandbox] Extension is untrusted; hooks disabled.');
    expect(output).toContain('- OSC 8 hyperlink capability inferred from TERM_PROGRAM.');
  });

  it('formats empty collections and disabled capabilities cleanly', () => {
    const output = formatReplSnapshot(createSnapshot({
      renderer: 'plain',
      mouseEnabled: false,
      osc8Links: false,
      keybindings: [],
      extensions: [],
      triggers: [],
      diagnostics: [],
    }));

    expect(output).toContain('Renderer: plain');
    expect(output).toContain('Mouse: disabled');
    expect(output).toContain('OSC 8 links: disabled');
    expect(output).toContain('Keybindings (0):\n  (none)');
    expect(output).toContain('Extensions (0):\n  (none)');
    expect(output).toContain('Triggers (0):\n  (none)');
    expect(output).toContain('Diagnostics (0):\n  (none)');
  });
});
