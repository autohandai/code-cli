/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { t } from '../i18n/index.js';
import { getAutohandAIModel, resolveModelEffort, validModelEffort } from '../providers/modelCatalog.js';
import type { ReasoningEffort } from '../types.js';
import { showModal } from './ink/components/Modal.js';

export async function promptAutohandAIReasoningEffort(modelId: string, selected?: ReasoningEffort): Promise<ReasoningEffort | undefined> {
  const model = getAutohandAIModel(modelId);
  const initial = resolveModelEffort(model, selected);
  if (!model?.reasoningEfforts || !initial) return undefined;

  const result = await showModal({
    title: t('providers.config.selectReasoningEffort'),
    options: model.reasoningEfforts.map(value => ({ label: value, value })),
    initialIndex: model.reasoningEfforts.indexOf(initial),
  });
  return validModelEffort(model, result?.value);
}
