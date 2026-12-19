/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import * as model from '../commands/model.js';
import * as cc from '../commands/cc.js';
import * as search from '../commands/search.js';
import * as init from '../commands/init.js';
import * as quit from '../commands/quit.js';
import * as help from '../commands/help.js';
import * as resume from '../commands/resume.js';
import * as sessions from '../commands/sessions.js';
import * as session from '../commands/session.js';
import * as agents from '../commands/agents.js';
import * as feedback from '../commands/feedback.js';
import * as bugCmd from '../commands/bug.js';
import * as agentsNew from '../commands/agents-new.js';
import * as undo from '../commands/undo.js';
import * as newCmd from '../commands/new.js';
import * as clearCmd from '../commands/clear.js';
import * as settingsCmd from '../commands/settings.js';
import * as statusbarCmd from '../commands/statusbar.js';
import * as statuslineCmd from '../commands/statusline.js';
import * as memory from '../commands/memory.js';
import * as memories from '../commands/memories.js';
import * as formatters from '../commands/formatters.js';
import * as lint from '../commands/lint.js';
import * as completion from '../commands/completion.js';
import * as exportCmd from '../commands/export.js';
import * as status from '../commands/status.js';
import * as usage from '../commands/usage.js';
import * as credits from '../commands/credits.js';
import * as upgrade from '../commands/upgrade.js';
import * as login from '../commands/login.js';
import * as account from '../commands/account.js';
import * as logout from '../commands/logout.js';
import * as permissions from '../commands/permissions.js';
import * as hooks from '../commands/hooks.js';
import * as skills from '../commands/skills.js';
import * as skillsNew from '../commands/skills-new.js';
import * as learn from '../commands/learn.js';
import * as theme from '../commands/theme.js';
import * as automode from '../commands/automode.js';
import * as share from '../commands/share.js';
import * as goCmd from '../commands/go.js';
import * as devicesCmd from '../commands/devices.js';
import * as lanesCmd from '../commands/lanes.js';
import * as handoffWebCmd from '../commands/handoff-web.js';
import * as cloudCmd from '../commands/cloud.js';
import * as sync from '../commands/sync.js';
import * as addDir from '../commands/add-dir.js';
import * as language from '../commands/language.js';
import * as plan from '../commands/plan.js';
import * as psCmd from '../commands/ps.js';
import * as stopCmd from '../commands/stop.js';
import * as about from '../commands/about.js';
import * as ide from '../commands/ide.js';
import * as history from '../commands/history.js';
import * as whatityped from '../commands/whatityped.js';
import * as mcpCmd from '../commands/mcp.js';
import * as teamCmd from '../commands/team.js';
import * as tasksCmd from '../commands/tasks.js';
import * as peersCmd from '../commands/peers.js';
import * as messageCmd from '../commands/message.js';
import * as importCmd from '../commands/import.js';
import * as repeatCmd from '../commands/repeat.js';
import * as browserCmd from '../commands/chrome.js';
import * as reviewCmd from '../commands/review.js';
import * as deepResearchCmd from '../commands/deep-research.js';
import * as publishResearchCmd from '../commands/publish-research.js';
import * as autoresearchCmd from '../commands/autoresearch.js';
import * as prReviewCmd from '../commands/pr-review.js';
import * as deslopCmd from '../commands/deslop.js';
import * as testerCmd from '../commands/tester.js';
import * as setupCmd from '../commands/setup.js';
import * as yoloCmd from '../commands/yolo.js';
import * as toolsCmd from '../commands/tools.js';
import * as extensionsCmd from '../commands/extensions.js';
import * as featuresCmd from '../commands/features.js';
import * as goalCmd from '../commands/goal.js';
import * as squadCmd from '../commands/squad.js';
import * as sessionBranchingCmd from '../commands/sessionBranching.js';
import * as renameCmd from '../commands/rename.js';
import * as whatsnewCmd from '../commands/whatsnew.js';
import * as changelogCmd from '../commands/changelog.js';
import * as readinessCmd from '../commands/readiness.js';
import * as discoveryCmd from '../commands/discovery.js';
import { metadata as swarmMetadata } from '../commands/swarm.js';
import { metadata as dreamMetadata } from '../commands/dream.js';
import { metadata as replMetadata } from '../commands/repl.js';

const editMetadata: SlashCommand = {
  command: '/edit',
  description: 'Compose or edit the current prompt in your external $EDITOR',
  implemented: true,
};

import type { SlashCommand } from './slashCommandTypes.js';
import { t } from '../i18n/index.js';
export type { SlashCommand } from './slashCommandTypes.js';

/** i18n key holding the user-facing description of a slash command, e.g. `slashCommands.login`. */
export function slashCommandDescriptionKey(command: string): string {
  return `slashCommands.${command.replace(/^\//, '')}`;
}

const LOCALIZED_DESCRIPTION = Symbol.for('autohand.slashCommand.localizedDescription');

/**
 * Command metadata is evaluated at import time, before the display language is
 * known, so descriptions are resolved lazily on read. The metadata object keeps
 * its identity; the registered English text stays the fallback when a key is
 * missing from every locale.
 */
function localizeDescription(cmd: SlashCommand): SlashCommand {
  const target = cmd as SlashCommand & { [LOCALIZED_DESCRIPTION]?: true };
  if (target[LOCALIZED_DESCRIPTION] || Object.isFrozen(cmd)) return cmd;
  let fallback = cmd.description;
  const key = slashCommandDescriptionKey(cmd.command);
  Object.defineProperty(cmd, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      const value = t(key);
      return value === key ? fallback : value;
    },
    set(next: string) {
      fallback = next;
    },
  });
  Object.defineProperty(cmd, LOCALIZED_DESCRIPTION, { value: true, enumerable: false });
  return cmd;
}

export const SLASH_COMMANDS: SlashCommand[] = ([
  quit.metadata,
  quit.exitMetadata,
  model.metadata,
  cc.metadata,
  search.metadata,
  init.metadata,
  help.metadata,
  help.aliasMetadata,
  resume.metadata,
  sessions.metadata,
  session.metadata,
  agents.metadata,
  agentsNew.metadata,
  feedback.metadata,
  bugCmd.metadata,
  bugCmd.aliasMetadata,
  undo.metadata,
  newCmd.metadata,
  clearCmd.metadata,
  settingsCmd.metadata,
  statusbarCmd.metadata,
  statuslineCmd.metadata,
  memory.metadata,
  memories.metadata,
  formatters.metadata,
  lint.metadata,
  completion.metadata,
  exportCmd.metadata,
  status.metadata,
  usage.metadata,
  credits.metadata,
  credits.aliasMetadata,
  upgrade.metadata,
  login.metadata,
  account.metadata,
  logout.metadata,
  permissions.metadata,
  hooks.metadata,
  skills.metadata,
  discoveryCmd.metadata,
  skills.useMetadata,
  skills.installMetadata,
  skills.searchMetadata,
  skills.trendingMetadata,
  skills.removeMetadata,
  skillsNew.metadata,
  skillsNew.aliasMetadata,
  learn.metadata,
  theme.metadata,
  automode.metadata,
  share.metadata,
  goCmd.metadata,
  goCmd.mobileMetadata,
  goCmd.iosMetadata,
  goCmd.androidMetadata,
  devicesCmd.metadata,
  lanesCmd.metadata,
  lanesCmd.laneMetadata,
  handoffWebCmd.handoffMetadata,
  cloudCmd.metadata,
  cloudCmd.handoffMetadata,
  cloudCmd.openMetadata,
  goCmd.handoffSessionMetadata,
  handoffWebCmd.metadata,
  sync.metadata,
  addDir.metadata,
  language.metadata,
  plan.metadata,
  psCmd.metadata,
  stopCmd.metadata,
  about.metadata,
  ide.metadata,
  history.metadata,
  whatityped.metadata,
  mcpCmd.metadata,
  mcpCmd.installMetadata,
  teamCmd.metadata,
  tasksCmd.metadata,
  peersCmd.metadata,
  messageCmd.metadata,
  importCmd.metadata,
  repeatCmd.metadata,
  browserCmd.metadata,
  reviewCmd.metadata,
  deepResearchCmd.metadata,
  deepResearchCmd.aliasMetadata,
  publishResearchCmd.metadata,
  autoresearchCmd.metadata,
  prReviewCmd.metadata,
  deslopCmd.metadata,
  testerCmd.metadata,
  setupCmd.metadata,
  yoloCmd.metadata,
  toolsCmd.metadata,
  extensionsCmd.metadata,
  featuresCmd.metadata,
  goalCmd.metadata,
  goalCmd.goalsMetadata,
  squadCmd.metadata,
  sessionBranchingCmd.forkMetadata,
  sessionBranchingCmd.cloneMetadata,
  sessionBranchingCmd.treeMetadata,
  renameCmd.metadata,
  whatsnewCmd.metadata,
  changelogCmd.metadata,
  readinessCmd.metadata,
  swarmMetadata,
  dreamMetadata,
  replMetadata,
  editMetadata,
] as (SlashCommand | undefined)[])
  .filter((cmd): cmd is SlashCommand => cmd != null && typeof cmd.command === 'string')
  .map(localizeDescription);
