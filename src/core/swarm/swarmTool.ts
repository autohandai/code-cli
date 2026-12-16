/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ToolDefinition } from '../toolManager.js';

export const SWARM_TOOL_NAMES = ['swarm', 'swarm_post'] as const;

export type SwarmToolName = (typeof SWARM_TOOL_NAMES)[number];

export const SWARM_TOOL_DEFINITION: ToolDefinition = {
  name: 'swarm' as unknown as ToolDefinition['name'],
  description:
    'Coordinate a multi-agent message-board swarm. Actions: status (list roster & board count), models (list selectable models), add (spawn one worker, n homogeneous copies, or sharded tasks with optional model/fork/workspace including inherit/share/branch/zit and public @mention brief), model (switch waiting/stopped worker, <name>-<k> group, all managed workers, or self while preserving history), kill (permanently end a worker and remove its isolated worktree or zit workspace), title (set swarm title, coordinator only), plan (set structured swarm plan with goal, tasks, and threads, coordinator only), shutdown (cleanly end the swarm and clean up all workers and isolated workspaces once verified results are synthesized, coordinator only).',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['status', 'models', 'add', 'model', 'kill', 'title', 'plan', 'shutdown'],
        description: 'Swarm action to perform.',
      },
      name: {
        type: 'string',
        description:
          'Worker name (lowercase a-z, 0-9, -, _, max 24 chars), group base name, "all", or "coordinator".',
      },
      brief: {
        type: 'string',
        description: 'Public initial brief posted to the board as an @mention when adding worker(s).',
      },
      model: {
        type: 'string',
        description: 'Model ID, provider/model, or display name for add or model actions.',
      },
      n: {
        type: 'number',
        description: 'Number of homogeneous copies to spawn as <name>-1..n for add.',
      },
      tasks: {
        type: 'array',
        items: { type: 'string' },
        description: 'Sharded per-worker tasks spawned as <name>-1..len(tasks) for add.',
      },
      fork: {
        type: 'string',
        description: 'Member name or "coordinator" whose conversation history to clone on add.',
      },
      workspace: {
        type: 'string',
        enum: ['inherit', 'share', 'branch', 'zit'],
        description: 'Workspace isolation mode for add (default: inherit).',
      },
      all: {
        type: 'boolean',
        description: 'For models action, list all runnable catalog models across providers.',
      },
      title: {
        type: 'string',
        description: 'New swarm title for title action (coordinator only).',
      },
      plan: {
        type: 'object',
        description:
          'Structured swarm plan ({ goal: { title, line }, tasks: Record<string, string>, threads: [{ id, title, goal, tasks }] }) for plan action (coordinator only).',
      },
    },
    required: ['action'],
  },
};

export const SWARM_POST_TOOL_DEFINITION: ToolDefinition = {
  name: 'swarm_post' as unknown as ToolDefinition['name'],
  description:
    'Post a public message on the shared swarm message board. Mention @<worker>, @coordinator, or @all to wake waiting or stopped members.',
  parameters: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        description: 'Public board message. Include @<name>, @coordinator, or @all to notify members.',
      },
    },
    required: ['message'],
  },
};

export interface SwarmToolRegistry {
  register(definition: ToolDefinition): void;
  unregister(name: ToolDefinition['name']): boolean;
}

/** Registers or unregisters the swarm tools on the active ToolManager. */
export function syncSwarmTools(toolManager: SwarmToolRegistry, active: boolean): void {
  if (active) {
    toolManager.register(SWARM_TOOL_DEFINITION);
    toolManager.register(SWARM_POST_TOOL_DEFINITION);
  } else {
    toolManager.unregister(SWARM_TOOL_DEFINITION.name);
    toolManager.unregister(SWARM_POST_TOOL_DEFINITION.name);
  }
}
