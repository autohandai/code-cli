/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { isAxoInput } from '../../ui/axo/axoCommand.js';
import { parseLeadingTargetMessage, type MessageTarget } from '../../ui/messageTargets.js';
import { isShellCommand, parseShellCommand } from '../../ui/shellCommand.js';
import { isLikelyFilePathSlashInput } from '../slashInputDetection.js';

export type ReplInputRoute =
  | { kind: 'empty' }
  | { kind: 'axo'; raw: string }
  | { kind: 'shell'; command: string }
  | { kind: 'slash'; command: string; args: string[]; raw: string }
  | { kind: 'target'; target: string; body: string; raw: string }
  | { kind: 'instruction'; text: string };

export interface ReplInputRouterOptions {
  bare?: boolean;
  mobileTurn?: boolean;
  parseSlashCommand: (input: string) => { command: string; args: string[] };
  isKnownSlashCommand: (cmd: string) => boolean;
  isWorkflowShortcut?: (raw: string) => boolean;
  targets?: readonly MessageTarget[];
}

export function classifyReplInput(
  raw: string,
  options: ReplInputRouterOptions,
): ReplInputRoute {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'empty' };
  }

  if (options.mobileTurn) {
    return { kind: 'instruction', text: trimmed };
  }

  if (isAxoInput(trimmed)) {
    return { kind: 'axo', raw: trimmed };
  }

  if (isShellCommand(trimmed)) {
    return { kind: 'shell', command: parseShellCommand(trimmed) };
  }

  const startsWithSlash = trimmed.startsWith('/');
  const matchesWorkflowShortcut = !options.bare && Boolean(options.isWorkflowShortcut?.(trimmed));

  if (startsWithSlash || matchesWorkflowShortcut) {
    const looksLikeFilePath = startsWithSlash && isLikelyFilePathSlashInput(trimmed);
    if (options.bare) {
      if (!looksLikeFilePath) {
        const { command, args } = options.parseSlashCommand(trimmed);
        return { kind: 'slash', command, args, raw: trimmed };
      }
    } else {
      const { command, args } = options.parseSlashCommand(trimmed);
      if (matchesWorkflowShortcut || options.isKnownSlashCommand(command) || !looksLikeFilePath) {
        return { kind: 'slash', command, args, raw: trimmed };
      }
    }
  }

  if (options.targets && options.targets.length > 0) {
    const leadingTarget = parseLeadingTargetMessage(trimmed, options.targets);
    if (leadingTarget) {
      return {
        kind: 'target',
        target: leadingTarget.target.alias,
        body: leadingTarget.message,
        raw: trimmed,
      };
    }
  }

  return { kind: 'instruction', text: trimmed };
}
