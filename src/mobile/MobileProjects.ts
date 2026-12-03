/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SessionMetadata } from '../session/types.js';

/**
 * The projects this computer worked in, as the paired phone lists them under
 * Projects (event `workspace_projects`).
 *
 * The server only learns a CLI project from a pairing or from opt-in session
 * sync, so without this the phone shows a paired CLI with no projects. Each
 * project is a folder the local session index already holds: its name, path,
 * git branch and a few recent sessions (id, title, last activity, message
 * count). Message text never leaves the computer here.
 */
export const MOBILE_PROJECTS_SCHEMA_VERSION = 1;
export const MAX_MOBILE_PROJECTS = 30;
export const MAX_MOBILE_PROJECT_SESSIONS = 5;
export const MAX_MOBILE_PROJECT_TITLE = 120;

export interface MobileProjectSession {
  id: string;
  title: string | null;
  lastActiveAt: string;
  messageCount: number;
}

export interface MobileProject {
  name: string;
  path: string;
  /** The checked-out branch; null outside git or when git could not answer. */
  branch: string | null;
  lastActiveAt: string;
  /** The folder this paired session runs in. */
  current: boolean;
  sessions: MobileProjectSession[];
}

export interface MobileProjectsPayload {
  schemaVersion: typeof MOBILE_PROJECTS_SCHEMA_VERSION;
  revision: string;
  projects: MobileProject[];
}

export type MobileBranchResolver = (workspaceRoot: string) => Promise<string | null>;

const TEMPORARY_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/var/tmp', '/private/var/tmp'];

/** A per-chat scratch folder or a system temporary folder is not a project. */
export function isScratchOrTemporaryPath(raw: string): boolean {
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.includes('/autohand-codex-workspaces/') || normalized.endsWith('/autohand-codex-workspaces')) return true;
  return TEMPORARY_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

function oneLine(raw: string | undefined, limit: number): string | null {
  if (!raw) return null;
  const text = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const characters = [...text];
  return characters.length > limit ? characters.slice(0, limit).join('').trim() : text;
}

function activity(metadata: SessionMetadata): string {
  const active = Date.parse(metadata.lastActiveAt);
  if (Number.isFinite(active)) return new Date(active).toISOString();
  const created = Date.parse(metadata.createdAt);
  return Number.isFinite(created) ? new Date(created).toISOString() : new Date(0).toISOString();
}

/** `git rev-parse --abbrev-ref HEAD`, bounded to two seconds. */
export const gitBranch: MobileBranchResolver = (workspaceRoot) => new Promise((resolve) => {
  execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: workspaceRoot, timeout: 2_000 }, (error, stdout) => {
    const branch = error ? '' : String(stdout).trim();
    resolve(branch || null);
  });
});

/**
 * Groups the local sessions by folder, newest first, with the current folder
 * always listed. Sessions without messages count toward a folder's activity
 * but are not offered as chats to open.
 */
export async function buildMobileProjectsPayload(
  sessions: readonly SessionMetadata[],
  currentWorkspace: string | undefined,
  resolveBranch: MobileBranchResolver = gitBranch,
): Promise<MobileProjectsPayload> {
  const groups = new Map<string, { name: string; lastActiveAt: string; sessions: SessionMetadata[] }>();
  const add = (rawPath: string | undefined, name: string | undefined, at: string, session?: SessionMetadata) => {
    if (!rawPath || !path.isAbsolute(rawPath) || isScratchOrTemporaryPath(rawPath)) return;
    const folder = path.resolve(rawPath);
    const group = groups.get(folder) ?? {
      name: oneLine(name, MAX_MOBILE_PROJECT_TITLE) ?? (path.basename(folder) || folder),
      lastActiveAt: at,
      sessions: [],
    };
    if (at > group.lastActiveAt) group.lastActiveAt = at;
    if (session) group.sessions.push(session);
    groups.set(folder, group);
  };
  for (const session of sessions) add(session.projectPath, session.projectName, activity(session), session);
  const current = currentWorkspace ? path.resolve(currentWorkspace) : undefined;
  if (current) add(current, undefined, new Date().toISOString());

  const ordered = [...groups.entries()]
    .sort(([leftPath, left], [rightPath, right]) => {
      if (leftPath === current) return -1;
      if (rightPath === current) return 1;
      return right.lastActiveAt.localeCompare(left.lastActiveAt) || leftPath.localeCompare(rightPath);
    })
    .slice(0, MAX_MOBILE_PROJECTS);

  const projects = await Promise.all(ordered.map(async ([folder, group]): Promise<MobileProject> => ({
    name: group.name,
    path: folder,
    branch: oneLine((await resolveBranch(folder).catch(() => null)) ?? undefined, 200),
    lastActiveAt: group.lastActiveAt,
    current: folder === current,
    sessions: group.sessions
      .filter((session) => session.messageCount > 0)
      .sort((left, right) => activity(right).localeCompare(activity(left)))
      .slice(0, MAX_MOBILE_PROJECT_SESSIONS)
      .map((session) => ({
        id: session.sessionId,
        title: oneLine(session.title ?? session.summary, MAX_MOBILE_PROJECT_TITLE),
        lastActiveAt: activity(session),
        messageCount: Math.max(0, Math.trunc(session.messageCount)),
      })),
  })));
  return {
    schemaVersion: MOBILE_PROJECTS_SCHEMA_VERSION,
    revision: `sha256:${createHash('sha256').update(JSON.stringify(projects)).digest('hex')}`,
    projects,
  };
}
