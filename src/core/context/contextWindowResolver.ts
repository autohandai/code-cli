/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { getProviderConfig } from '../../config.js';
import { getCustomProviderConfig, resolveCustomModelContextWindow } from '../../providers/customProviders.js';
import { parseContextWindowOverride } from './tokenizer.js';
import type { AutohandConfig, ProviderName } from '../../types.js';

/**
 * Resolve the configured context window for a provider/model pair.
 *
 * Custom providers may declare a window per model in `models[]`; that entry
 * wins over the provider-level value so startup matches what `/model` resolves.
 * Invalid values are treated as absent. Returns `undefined` when nothing is
 * configured, letting callers fall through to model-name inference.
 */
export function resolveProviderContextWindow(
  config: AutohandConfig | undefined,
  provider: ProviderName | undefined,
  model: string,
): number | undefined {
  if (!config) return undefined;

  const effectiveProvider = provider ?? config.provider ?? 'openrouter';
  const custom = getCustomProviderConfig(config, effectiveProvider);
  const fromCustom = resolveCustomModelContextWindow(custom, model);
  if (fromCustom !== undefined) return fromCustom;

  return parseContextWindowOverride(getProviderConfig(config, effectiveProvider)?.contextWindow);
}
