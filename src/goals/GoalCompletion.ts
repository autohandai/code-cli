/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { GoalCompletionCheck, GoalCompletionEvidence, GoalCompletionReceipt } from './types.js';

export const COMPLETION_CRITERION_HINT = "Copy each approved acceptance criterion verbatim into its check's criterion field.";
export const COMPLETION_EVIDENCE_SHAPE =
  "{ summary: string, checks: { criterion: string, status: 'passed' | 'failed' | 'notRun', evidence: string }[] }";

function invalidEvidence(message: string): TypeError {
  return new TypeError(`${message} Expected completion_evidence: ${COMPLETION_EVIDENCE_SHAPE}.`);
}

export function parseAcceptanceCriteria(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    throw new TypeError('acceptanceCriteria must contain between 1 and 20 criteria.');
  }
  const criteria = value.map((item: unknown) => boundedText(item, 'criterion', 2000));
  if (new Set(criteria).size !== criteria.length) throw new TypeError('acceptanceCriteria must be unique.');
  return criteria;
}

export function parseCompletionEvidence(value: unknown): GoalCompletionEvidence {
  const raw = record(value, 'completion_evidence');
  const summary = boundedText(raw.summary, 'completion_evidence.summary', 2000, invalidEvidence);
  if (!Array.isArray(raw.checks) || raw.checks.length === 0 || raw.checks.length > 20) {
    throw invalidEvidence('completion_evidence.checks must be an array of 1 to 20 checks.');
  }
  const checks = raw.checks.map((item: unknown, index: number): GoalCompletionCheck => {
    const path = `completion_evidence.checks[${index}]`;
    const check = record(item, path);
    if (check.status !== 'passed' && check.status !== 'failed' && check.status !== 'notRun') {
      throw invalidEvidence(`${path}.status must be passed, failed, or notRun.`);
    }
    return {
      criterion: boundedText(check.criterion, `${path}.criterion`, 2000, invalidEvidence),
      status: check.status,
      evidence: boundedText(check.evidence, `${path}.evidence`, 4000, invalidEvidence),
    };
  });
  if (new Set(checks.map((check) => check.criterion)).size !== checks.length) {
    throw invalidEvidence('completion_evidence.checks must use each criterion only once.');
  }
  return { summary, checks };
}

export function buildCompletionReceipt(value: unknown, criteria?: string[]): GoalCompletionReceipt | undefined {
  if (value === undefined) {
    if (criteria) throw invalidEvidence('Provide completion evidence for every approved acceptance criterion.');
    return undefined;
  }
  const evidence = parseCompletionEvidence(value);
  if (evidence.checks.some((check) => check.status !== 'passed')) {
    throw invalidEvidence('Every completion check must have passed; failed or unrun checks do not prove completion.');
  }
  if (criteria && (evidence.checks.length !== criteria.length
    || criteria.some((criterion) => !evidence.checks.some((check) => check.criterion === criterion)))) {
    const approved = JSON.stringify(criteria);
    const preview = approved.length <= 1000 ? approved : `${approved.slice(0, 1000)}… (use get_goal for the full list)`;
    throw invalidEvidence(`${COMPLETION_CRITERION_HINT} Approved criteria: ${preview}.`);
  }
  return { ...evidence, recordedAt: Date.now(), provenance: 'reported' };
}

export function parseCompletionReceipt(value: unknown, criteria?: string[]): GoalCompletionReceipt | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, 'completionReceipt');
  if (raw.provenance !== 'reported' || typeof raw.recordedAt !== 'number'
    || !Number.isFinite(raw.recordedAt) || raw.recordedAt < 0) {
    throw new TypeError('Invalid completion receipt metadata.');
  }
  const receipt = buildCompletionReceipt(raw, criteria);
  return receipt ? { ...receipt, recordedAt: raw.recordedAt } : undefined;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidEvidence(`${path} must be an object.`);
  return value as Record<string, unknown>;
}

function boundedText(value: unknown, name: string, max: number, error: (message: string) => TypeError = TypeError): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw error(`${name} must be non-empty text of at most ${max} characters.`);
  }
  return value.trim();
}
