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
  const maxResults = limit <= 0 || Number.isNaN(limit) ? 0 : Math.floor(limit);
  const trimmedSeed = seed.trim();
  if (!trimmedSeed) {
    if (cachedFileMentionIndex !== null && cachedFileMentionIndex.filesRef.deref() !== files) {
      cachedFileMentionIndex = null;
    }
    return maxResults === 0 ? [] : files.slice(0, maxResults);
  }

  if (maxResults === 0) {
    if (cachedFileMentionIndex !== null && cachedFileMentionIndex.filesRef.deref() !== files) {
      cachedFileMentionIndex = null;
    }
    return [];
  }

  const normalizedSeed = trimmedSeed.toLowerCase().replace(/\\/g, '/');
  const wantsPathPrefix = normalizedSeed.includes('/');
  const entries = getNormalizedFileEntries(files);

  const rank0: string[] = [];
  const rank1: string[] = [];
  const rank2: string[] = [];
  const rank3: string[] = [];

  for (let index = 0; index < entries.length; index++) {
    const { file, normalizedPath, filenameLower } = entries[index];

    if (!normalizedPath.includes(normalizedSeed)) {
      continue;
    }

    if (wantsPathPrefix) {
      if (normalizedPath.startsWith(normalizedSeed)) {
        rank2.push(file);
        if (rank2.length === maxResults) {
          break;
        }
      } else if (rank2.length + rank3.length < maxResults) {
        rank3.push(file);
      }
      continue;
    }

    if (filenameLower === normalizedSeed) {
      rank0.push(file);
      if (rank0.length === maxResults) {
        break;
      }
    } else if (filenameLower.includes(normalizedSeed)) {
      if (rank0.length + rank1.length < maxResults) {
        rank1.push(file);
      }
    } else if (normalizedPath.startsWith(normalizedSeed)) {
      if (rank0.length + rank1.length + rank2.length < maxResults) {
        rank2.push(file);
      }
    } else if (rank0.length + rank1.length + rank2.length + rank3.length < maxResults) {
      rank3.push(file);
    }
  }

  const result: string[] = [];
  for (const bucket of [rank0, rank1, rank2, rank3]) {
    for (let i = 0; i < bucket.length && result.length < maxResults; i++) {
      result.push(bucket[i]);
    }
    if (result.length >= maxResults) {
      break;
    }
  }

  return result;
}

interface CachedSkillEntrySnapshot {
  readonly name: string;
  readonly description: string;
  readonly isActive: boolean;
  readonly source: string;
}

interface CachedEmptySkillSuggestions {
  readonly locale: string;
  readonly snapshot: readonly CachedSkillEntrySnapshot[];
  readonly sortedNames: readonly string[];
}

let cachedEmptySkillSuggestions: CachedEmptySkillSuggestions | null = null;

function resolveSkillSortLocale(locale?: string): string {
  return locale ?? Intl.DateTimeFormat().resolvedOptions().locale;
}

function isSkillCatalogUnchanged(
  snapshot: readonly CachedSkillEntrySnapshot[],
  skills: readonly SkillMentionInfo[]
): boolean {
  if (snapshot.length !== skills.length) {
    return false;
  }

  for (let i = 0; i < snapshot.length; i++) {
    const prev = snapshot[i];
    const curr = skills[i];
    if (
      prev.name !== curr.name ||
      prev.isActive !== curr.isActive ||
      prev.description !== curr.description ||
      prev.source !== curr.source
    ) {
      return false;
    }
  }

  return true;
}

function getSortedSkillNames(
  skills: readonly SkillMentionInfo[],
  locale?: string
): readonly string[] {
  const resolvedLocale = resolveSkillSortLocale(locale);
  if (
    cachedEmptySkillSuggestions !== null &&
    cachedEmptySkillSuggestions.locale === resolvedLocale &&
    isSkillCatalogUnchanged(cachedEmptySkillSuggestions.snapshot, skills)
  ) {
    return cachedEmptySkillSuggestions.sortedNames;
  }

  const snapshot: CachedSkillEntrySnapshot[] = skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    isActive: skill.isActive,
    source: skill.source,
  }));

  const sortedNames = [...skills]
    .sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return locale !== undefined
        ? a.name.localeCompare(b.name, locale)
        : a.name.localeCompare(b.name);
    })
    .map((skill) => skill.name);

  cachedEmptySkillSuggestions = {
    locale: resolvedLocale,
    snapshot,
    sortedNames,
  };

  return sortedNames;
}

export function buildSkillMentionSuggestions(
  skills: readonly SkillMentionInfo[],
  seed: string,
  limit = MENTION_SUGGESTION_LIMIT,
  locale?: string
): string[] {
  const maxResults = limit <= 0 || Number.isNaN(limit) ? 0 : Math.floor(limit);
  const trimmedSeed = seed.trim();
  if (!trimmedSeed) {
    if (skills.length === 0) {
      cachedEmptySkillSuggestions = null;
      return [];
    }
    if (maxResults === 0) {
      return [];
    }
    return getSortedSkillNames(skills, locale).slice(0, maxResults);
  }

  if (maxResults === 0) {
    return [];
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
    .slice(0, maxResults)
    .map((entry) => entry.name);
}
