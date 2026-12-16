/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

export const MENTION_SUGGESTION_LIMIT = 8;

export interface SkillMentionInfo {
  name: string;
  description: string;
  isActive: boolean;
  source: string;
}

interface NormalizedFileEntry {
  readonly file: string;
  readonly normalizedPath: string;
  readonly filenameLower: string;
}

interface CachedFileMentionIndex {
  readonly filesRef: WeakRef<readonly string[]>;
  readonly length: number;
  readonly entries: readonly NormalizedFileEntry[];
}

let cachedFileMentionIndex: CachedFileMentionIndex | null = null;

function normalizeFilePath(file: string): NormalizedFileEntry {
  const lower = file.toLowerCase();
  const normalizedPath = lower.includes('\\') ? lower.replace(/\\/g, '/') : lower;
  const lastSlashIndex = normalizedPath.lastIndexOf('/');
  const filenameLower = lastSlashIndex === -1 ? normalizedPath : normalizedPath.slice(lastSlashIndex + 1);
  return {
    file,
    normalizedPath,
    filenameLower,
  };
}

function getNormalizedFileEntries(files: readonly string[]): readonly NormalizedFileEntry[] {
  if (
    cachedFileMentionIndex !== null &&
    cachedFileMentionIndex.filesRef.deref() === files &&
    cachedFileMentionIndex.length === files.length
  ) {
    return cachedFileMentionIndex.entries;
  }

  const entries = files.map(normalizeFilePath);
  cachedFileMentionIndex = {
    filesRef: new WeakRef(files),
    length: files.length,
    entries,
  };
  return entries;
}

export function buildFileMentionSuggestions(
  files: readonly string[],
  seed: string,
  limit = MENTION_SUGGESTION_LIMIT
): string[] {
  const trimmedSeed = seed.trim();
  if (!trimmedSeed) {
    if (cachedFileMentionIndex !== null && cachedFileMentionIndex.filesRef.deref() !== files) {
      cachedFileMentionIndex = null;
    }
    return files.slice(0, limit);
  }

  const normalizedSeed = trimmedSeed.toLowerCase().replace(/\\/g, '/');
  const wantsPathPrefix = normalizedSeed.includes('/');
  const entries = getNormalizedFileEntries(files);

  type Ranked = { file: string; rank: number; index: number };
  const ranked: Ranked[] = [];

  for (let index = 0; index < entries.length; index++) {
    const { file, normalizedPath, filenameLower } = entries[index];

    const pathStartsWith = normalizedPath.startsWith(normalizedSeed);
    const pathContains = normalizedPath.includes(normalizedSeed);
    const filenameContains = filenameLower.includes(normalizedSeed);
    const exactFilename = filenameLower === normalizedSeed;

    if (wantsPathPrefix && !pathContains) {
      continue;
    }
    if (!pathContains && !filenameContains) {
      continue;
    }

    let rank: number;
    if (exactFilename) {
      rank = 0;
    } else if (filenameContains) {
      rank = 1;
    } else if (pathStartsWith) {
      rank = 2;
    } else {
      rank = 3;
    }

    ranked.push({ file, rank, index });
  }

  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.file);
}

export function buildSkillMentionSuggestions(
  skills: SkillMentionInfo[],
  seed: string,
  limit = MENTION_SUGGESTION_LIMIT
): string[] {
  const trimmedSeed = seed.trim();
  if (!trimmedSeed) {
    const sorted = [...skills].sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return sorted.slice(0, limit).map((skill) => skill.name);
  }

  const normalizedSeed = trimmedSeed.toLowerCase();

  type RankedSkill = { name: string; rank: number; index: number };
  const ranked: RankedSkill[] = [];

  skills.forEach((skill, index) => {
    const nameLower = skill.name.toLowerCase();
    const descLower = skill.description.toLowerCase();

    const nameStartsWith = nameLower.startsWith(normalizedSeed);
    const nameContains = nameLower.includes(normalizedSeed);
    const descContains = descLower.includes(normalizedSeed);

    if (!nameContains && !descContains) {
      return;
    }

    let rank: number;
    if (nameStartsWith) {
      rank = 0;
    } else if (nameContains) {
      rank = 1;
    } else {
      rank = 2;
    }

    // Boost active skills slightly
    if (skill.isActive) {
      rank -= 0.5;
    }

    ranked.push({ name: skill.name, rank, index });
  });

  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.name);
}
