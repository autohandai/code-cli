/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  SpecialistExecutionMode,
  SpecialistRequest,
  SpecialistRequestSource,
} from './SpecialistOrchestrator.js';
import { splitGoalContinuation } from '../../goals/goalContinuation.js';
import type { ProjectProfile, SignalType } from '../teams/types.js';

/**
 * Capability taxonomy for task-aware sub-agent discovery.
 *
 * Each capability maps task-language triggers and repository affinity signals
 * to a specialist role. SpecialistOrchestrator consumes this same taxonomy
 * so inferred and explicitly requested roles resolve consistently.
 */
export interface CapabilityRepoAffinity {
  signals?: SignalType[];
  structure?: { hasDocs?: boolean; hasTests?: boolean; hasCI?: boolean };
  languages?: string[];
  frameworks?: string[];
}

export interface CapabilityDefinition {
  id: string;
  label: string;
  aliases: string[];
  triggers: RegExp[];
  repoAffinity: CapabilityRepoAffinity;
  preferredAgents: string[];
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: 'testing',
    label: 'Testing',
    aliases: ['tester', 'testing', 'test'],
    triggers: [
      /\b(write|add|create|run)\s+tests?\b/i,
      /\bfix\s+tests?\b(?!\s+(?:files?|failures?)\b)/i,
      /\btest\s+coverage\b/i,
    ],
    repoAffinity: { signals: ['missing-tests'] },
    preferredAgents: ['tester'],
  },
  {
    id: 'security',
    label: 'Security',
    aliases: ['security', 'security audit', 'threat model'],
    triggers: [
      /\b(harden(?:ing)?|auth(?:entication|orization)?|vulnerab\w*|threat\w*|exploit\w*|penetration|security)\b/i,
    ],
    repoAffinity: { signals: ['security-concern'] },
    preferredAgents: ['security-auditor'],
  },
  {
    id: 'docs-writer',
    label: 'Documentation',
    aliases: ['docs writer', 'documentation', 'docs'],
    triggers: [
      /\b(document(?:ation)?|docs?|readme)\b/i,
    ],
    repoAffinity: { signals: ['missing-docs'] },
    preferredAgents: ['docs-writer'],
  },
  {
    id: 'code-cleaner',
    label: 'Code cleanup',
    aliases: ['code cleaner', 'cleanup', 'clean up', 'deslop'],
    triggers: [
      /\b(refactor\w*|clean\s+up|deslop|dead\s+code|unused\s+\w+|redundant\w*|duplicate\w*)\b/i,
    ],
    repoAffinity: { signals: ['dead-code', 'lint-issues'] },
    preferredAgents: ['code-cleaner'],
  },
  {
    id: 'planner',
    label: 'Planning',
    aliases: ['planner', 'planning', 'architecture'],
    triggers: [
      /\b(plan(?:ning)?|sequence\w*|architecture\w*|roadmap|break\s+down)\b/i,
    ],
    repoAffinity: {},
    preferredAgents: ['planner'],
  },
  {
    id: 'debugger',
    label: 'Debugging',
    aliases: ['debugger', 'debugging', 'diagnosis'],
    triggers: [
      /\b(reproduce\w*|diagnos\w*|debug\w*|stack\s+trace|crash\w*|segfault|hang\w*)\b/i,
    ],
    repoAffinity: {},
    preferredAgents: ['debugger'],
  },
  {
    id: 'review',
    label: 'Review',
    aliases: ['reviewer', 'review'],
    triggers: [
      /\b(review\w*|audit\w*|code\s+review|pr\s+review)\b/i,
    ],
    repoAffinity: {},
    preferredAgents: ['autohand-review', 'reviewer'],
  },
  {
    id: 'research',
    label: 'Research',
    aliases: ['researcher', 'research'],
    triggers: [
      /\b(research\w*|investigate\w*|explore\w*|deep\s+dive|literature)\b/i,
    ],
    repoAffinity: {},
    preferredAgents: ['researcher'],
  },
  {
    id: 'release-readiness',
    label: 'Release readiness',
    aliases: ['release readiness', 'release', 'packaging'],
    triggers: [
      /\b(release\w*|package\w*|ship\w*|version\w*|changelog|publish\w*|deploy\w*)\b/i,
    ],
    repoAffinity: { signals: ['stale-deps'], structure: { hasCI: false } },
    preferredAgents: ['release-readiness'],
  },
  {
    id: 'todo-resolver',
    label: 'Todo resolution',
    aliases: ['todo resolver', 'todo'],
    triggers: [
      /\b(todo\w*|fixme|hack|unfinished|leftover)\b/i,
    ],
    repoAffinity: { signals: ['todo'] },
    preferredAgents: ['todo-resolver'],
  },
  {
    id: 'ui',
    label: 'UI',
    aliases: ['ui', 'user interface', 'interface design'],
    triggers: [
      /\b(ui|user\s+interface|interface\s+design|frontend|front-end)\b/i,
    ],
    repoAffinity: { frameworks: ['react', 'vue', 'angular', 'next', 'ink', 'swiftui', 'flutter'] },
    preferredAgents: ['ui-designer', 'frontend-designer'],
  },
  {
    id: 'ux',
    label: 'UX',
    aliases: ['ux', 'user experience', 'experience design'],
    triggers: [
      /\b(ux|user\s+experience|experience\s+design)\b/i,
    ],
    repoAffinity: { frameworks: ['react', 'vue', 'angular', 'next'] },
    preferredAgents: ['ux-researcher', 'ux-designer'],
  },
  {
    id: 'requirements-translator',
    label: 'Requirements translation',
    aliases: ['requirements translator', 'requirements-translator', 'requirements', 'acceptance criteria'],
    triggers: [/\b(requirements|acceptance\s+criteria|user\s+journey|product\s+intent)\b/i],
    repoAffinity: {},
    preferredAgents: ['requirements-translator'],
  },
  {
    id: 'software-architect',
    label: 'Software architecture',
    aliases: ['software architect', 'software-architect', 'system design', 'cto'],
    triggers: [/\b(software\s+architect|system\s+design|cto|trust\s+boundaries|architecture\s+decision)\b/i],
    repoAffinity: {},
    preferredAgents: ['software-architect', 'planner'],
  },
  {
    id: 'implementer',
    label: 'Implementation',
    aliases: ['implementer', 'implementation', 'software developer'],
    triggers: [/\b(implement(?:ation)?|implementer|build|develop)\b/i],
    repoAffinity: {},
    preferredAgents: ['implementer'],
  },
  {
    id: 'product-interviewer',
    label: 'Product interview',
    aliases: ['product interviewer', 'product interview', 'requirements interviewer'],
    triggers: [
      /\b(interview\w*|requirements\s+gathering|product\s+discovery)\b/i,
    ],
    repoAffinity: {},
    preferredAgents: ['product-interviewer'],
  },
] as const;

const EXPLICIT_ORCHESTRATION = /\b(bring|assemble|form|create|use|run|ask|have|need|spin\s+up)\b/i;
const ORCHESTRATION_NOUN = /\b(teams?|specialists?|agents?)\b/i;
const MUTATING_OBJECTIVE = /\b(implement|fix|change|modify|edit|write|create|delete|remove|refactor|migrate|upgrade|install)\b/i;

const DIRECT_TESTER_REQUEST = /\b(?:ask|have|use|bring|need)\s+(?:(?:a|the)\s+)?(?:ui\s+)?tester\b/i;
const AGENTS_COMMAND = /(?:^|[^\w./-])\/agents\b(?![/-])/i;
const LAUNCH_AGENTS = /\b(?:start|spawn|launch|spin\s+up|dispatch)\s+(?:[\w-]+\s+){0,4}(?:sub[- ]?)?agents?\b/i;
const GENERIC_AGENTS = /\b(?:use|run|ask|have|create)\s+(?:(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|several|multiple|an?|the)\s+(?:[\w-]+\s+){0,2})?(?:sub[- ]?)?agents?\b/i;

function aliasPattern(alias: string): string {
  return alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
}

const ROLE_ALIAS = `(?:${CAPABILITY_DEFINITIONS.flatMap(role => role.aliases.map(aliasPattern)).join('|')})`;
const NAMED_AGENT = new RegExp(`\\b${ROLE_ALIAS}\\s+(?:sub[- ]?)?agents?\\b`, 'i');
// A role may modify the noun directly or share it, as in "testing and security agents".
const ROLE_NOUN_SUFFIX = `(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${ROLE_ALIAS})*\\s+(?:sub[- ]?)?(?:agents?|specialists?)\\b`;

// An empty roster reserves the launch for the lead. An absent match leaves
// other explicit forms (such as "bring a team of ...") to normal detection.
function agentLaunchRoles(objective: string): string[] | undefined {
  if (AGENTS_COMMAND.test(objective)) return [];
  const launch = LAUNCH_AGENTS.exec(objective) ?? GENERIC_AGENTS.exec(objective);
  if (!launch) return undefined;
  return NAMED_AGENT.test(launch[0]) ? extractExplicitRoles(objective, { namedOnly: true }) : [];
}

export function requestsLeadDelegation(objective: string): boolean {
  return agentLaunchRoles(objective)?.length === 0;
}

const HOST_CONTEXT_BLOCK = /<((?:autohand_[a-z0-9_]+)|(?:[a-z0-9_]+_context))>[\s\S]*?<\/\1>/gi;

function desktopUserMessage(input: string): string {
  // A checkpoint can quote a marked message inside the host's own wrapper.
  let depth = 0;
  let start = 0;
  for (const tag of input.matchAll(/<(\/?)latest_user_message>/gi)) {
    if (!tag[1]) {
      if (depth++ === 0) start = tag.index + tag[0].length;
    } else if (depth > 0 && --depth === 0) {
      return input.slice(start, tag.index).trim();
    }
  }
  return input.replace(HOST_CONTEXT_BLOCK, '').trim();
}

function instructionParts(instruction: string): { objective: string; intent: string } {
  const outer = splitGoalContinuation(instruction.trim());
  const message = desktopUserMessage(outer.objective);
  return {
    objective: outer.prefix + message + outer.guidance,
    intent: splitGoalContinuation(message).objective.trim(),
  };
}

export function userAuthoredInstruction(instruction: string): string {
  return instructionParts(instruction).intent;
}

function aliasMatchIndex(input: string, alias: string, namedOnly: boolean): number {
  const suffix = namedOnly || alias === 'test' || alias === 'testing' ? ROLE_NOUN_SUFFIX : '(?:$|[^a-z0-9])';
  return input.search(new RegExp(`(?:^|[^a-z0-9])${aliasPattern(alias)}${suffix}`, 'i'));
}

function extractExplicitRoles(instruction: string, { namedOnly = false, includeUnknownRoles = false } = {}): string[] {
  const candidates: Array<{ role: string; index: number }> = [];
  for (const capability of CAPABILITY_DEFINITIONS) {
    const index = Math.min(
      ...capability.aliases.map((alias) => aliasMatchIndex(instruction, alias, namedOnly)).filter((i) => i >= 0),
    );
    if (Number.isFinite(index)) candidates.push({ role: capability.id, index });
  }

  if (includeUnknownRoles && EXPLICIT_ORCHESTRATION.test(instruction) && ORCHESTRATION_NOUN.test(instruction)) {
    for (const match of instruction.matchAll(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/gi)) {
      const role = match[0].toLowerCase();
      if (role === 'sub-agent' || role === 'sub-agents') continue;
      if (!candidates.some((candidate) => candidate.role === role)) {
        candidates.push({ role, index: match.index ?? 0 });
      }
    }
  }

  return candidates.sort((left, right) => left.index - right.index).map((candidate) => candidate.role);
}

/** Infer capabilities whose task-language triggers appear in the instruction, ordered by first match. */
function inferCapabilities(instruction: string): string[] {
  const matches: Array<{ id: string; index: number }> = [];
  for (const capability of CAPABILITY_DEFINITIONS) {
    let firstIndex = -1;
    for (const trigger of capability.triggers) {
      const match = trigger.exec(instruction);
      if (match && (firstIndex === -1 || match.index < firstIndex)) {
        firstIndex = match.index;
      }
    }
    if (firstIndex >= 0) matches.push({ id: capability.id, index: firstIndex });
  }
  return matches.sort((left, right) => left.index - right.index).map((match) => match.id);
}

/** Infer capabilities whose repo affinity matches the active project profile. */
function inferRepoAffinity(profile: ProjectProfile): string[] {
  const signalTypes = new Set(profile.signals.map((signal) => signal.type));
  const languages = new Set(profile.languages);
  const frameworks = new Set(profile.frameworks);
  const boosted: string[] = [];

  for (const capability of CAPABILITY_DEFINITIONS) {
    const affinity = capability.repoAffinity;
    const signalMatch = affinity.signals?.some((signal) => signalTypes.has(signal)) ?? false;
    const languageMatch = affinity.languages?.some((language) => languages.has(language)) ?? false;
    const frameworkMatch = affinity.frameworks?.some((framework) => frameworks.has(framework)) ?? false;
    const structureMatch = affinity.structure
      ? (affinity.structure.hasDocs !== undefined && affinity.structure.hasDocs === profile.structure.hasDocs)
        || (affinity.structure.hasTests !== undefined && affinity.structure.hasTests === profile.structure.hasTests)
        || (affinity.structure.hasCI !== undefined && affinity.structure.hasCI === profile.structure.hasCI)
      : false;
    if (signalMatch || languageMatch || frameworkMatch || structureMatch) {
      boosted.push(capability.id);
    }
  }
  return boosted;
}

export function executionModeFor(objective: string, roles: string[]): SpecialistExecutionMode {
  if (roles.length === 1 && roles[0] === 'product-interviewer') return 'interview';
  if (roles.length > 1 && !MUTATING_OBJECTIVE.test(objective)) return 'parallel';
  return 'serial';
}

export function detectSpecialistRequest(
  instruction: string,
  source: SpecialistRequestSource = 'intent',
): SpecialistRequest | null {
  const { objective, intent } = instructionParts(instruction);
  const launch = agentLaunchRoles(intent);
  if (!launch && !EXPLICIT_ORCHESTRATION.test(intent)) return null;

  const namedRoster = ORCHESTRATION_NOUN.test(intent);
  if (!namedRoster && !DIRECT_TESTER_REQUEST.test(intent)) return null;
  const requestedRoles = launch ?? (namedRoster ? extractExplicitRoles(intent) : ['testing']);
  if (requestedRoles.length === 0) return null;

  return {
    objective,
    requestedRoles,
    source,
    executionMode: executionModeFor(intent, requestedRoles),
  };
}

/**
 * Analyze a task instruction into a SpecialistRequest by unioning explicit
 * role names with trigger-inferred capabilities and repo-affinity boosts.
 * Deduped and order-preserving: explicit roles first, then inferred
 * capabilities by first trigger position, then repo-affinity boosts.
 */
export function analyzeTask(
  instruction: string,
  profile?: ProjectProfile,
): SpecialistRequest {
  const { objective, intent } = instructionParts(instruction);
  const explicit = extractExplicitRoles(intent, { includeUnknownRoles: true });
  const inferred = inferCapabilities(intent);
  const boosted = profile ? inferRepoAffinity(profile) : [];
  const roles = [...new Set([...explicit, ...inferred, ...boosted])];

  return {
    objective,
    requestedRoles: roles,
    source: 'intent',
    executionMode: executionModeFor(intent, roles),
  };
}
