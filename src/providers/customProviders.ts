/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AutohandConfig,
  CustomProviderId,
  CustomProviderModel,
  CustomProviderSettings,
  ProviderName,
} from "../types.js";
import { parseContextWindowOverride } from "../core/context/tokenizer.js";

const CUSTOM_PROVIDER_PREFIX = "custom:";

export function normalizeCustomProviderId(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^custom:/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function toCustomProviderName(id: string): CustomProviderId {
  return `${CUSTOM_PROVIDER_PREFIX}${normalizeCustomProviderId(id)}`;
}

export function parseCustomProviderName(provider: unknown): string | null {
  if (typeof provider !== "string" || !provider.toLowerCase().startsWith(CUSTOM_PROVIDER_PREFIX)) {
    return null;
  }

  const id = normalizeCustomProviderId(provider.slice(CUSTOM_PROVIDER_PREFIX.length));
  return id.length > 0 ? id : null;
}

export function isCustomProviderName(provider: unknown): provider is CustomProviderId {
  return parseCustomProviderName(provider) !== null;
}

export function getCustomProviderConfig(
  config: Pick<AutohandConfig, "customProviders"> | null | undefined,
  provider: ProviderName | string,
): CustomProviderSettings | undefined {
  const id = parseCustomProviderName(provider);
  if (!id) return undefined;

  const entry = config?.customProviders?.[id];
  if (!entry || entry.disabled === true) return undefined;

  return {
    ...entry,
    id,
  };
}

export function updateCustomProviderModel(
  models: readonly CustomProviderModel[] = [],
  update: CustomProviderModel,
): CustomProviderModel[] {
  const existing = models.find((entry) => entry.id === update.id);
  return [...models.filter((entry) => entry.id !== update.id), { ...existing, ...update }];
}

/**
 * Resolve the configured context window for a custom provider model.
 *
 * Precedence: the matching `models[]` entry, then the provider-level value.
 * Invalid values are treated as absent so callers fall through to model-name
 * inference, matching how `getContextWindow` treats invalid configured values.
 */
export function resolveCustomModelContextWindow(
  settings: Pick<CustomProviderSettings, "contextWindow" | "models"> | null | undefined,
  model: string,
): number | undefined {
  if (!settings) return undefined;

  const entry = settings.models?.find((candidate) => candidate.id === model);
  return parseContextWindowOverride(entry?.contextWindow)
    ?? parseContextWindowOverride(settings.contextWindow);
}
