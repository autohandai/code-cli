/** @license Apache-2.0 */
import { describe, expect, it } from 'vitest';
import { applyAgentEffort, applyAgentStrategies, parseAgentAssessment } from '../../../src/discovery/migrations/agentAssessment.js';
import {
  DEFAULT_ESTIMATE_OPTIONS, EFFORT_COEFFICIENTS, estimateMigration, estimateUnit, HIGH_FACTORS, LOW_FACTOR, NO_DOCUMENTATION_FACTOR, NO_TESTS_FACTOR,
} from '../../../src/discovery/migrations/estimate.js';
import { envelope, notAssessedEnvelope } from '../../../src/discovery/migrations/runStore.js';
import { readSignals, recommendStrategy } from '../../../src/discovery/migrations/strategy.js';
import type {
  DatastoresData, DeliveryData, DependenciesData, DocumentationData, StackData, TestsData, UnitEvidence,
} from '../../../src/discovery/migrations/types.js';

const NOW = new Date('2026-11-19T00:00:00Z');

interface Shape {
  stack?: Partial<StackData>; delivery?: Partial<DeliveryData>; tests?: Partial<TestsData>; documentation?: Partial<DocumentationData>;
  datastores?: Partial<DatastoresData>; dependencies?: Partial<DependenciesData>;
}

function unitEvidence(id: string, shape: Shape = {}): UnitEvidence {
  const wrap = <T>(collector: string, data: T) => envelope(collector, id, { data, notAssessed: [] }, NOW);
  return {
    unit: { id, name: id, kind: 'root', path: '.', excludes: [], evidence: [] },
    stack: wrap<StackData>('stack', { files: 10, sourceFiles: 8, sourceLines: 4_000, languages: [], manifests: ['package.json'], frameworks: [], runtimes: [], buildTools: [], deployable: true, deprecated: false, ...shape.stack }),
    dependencies: wrap<DependenciesData>('dependencies', { manifests: [], lockfiles: ['package-lock.json'], totalDirect: 4, missingLockfile: false, ...shape.dependencies }),
    delivery: wrap<DeliveryData>('delivery', { ci: [], dockerfiles: [], compose: [], orchestration: [], infrastructureAsCode: [], platform: [], containerised: false, orchestrated: false, ...shape.delivery }),
    documentation: wrap<DocumentationData>('documentation', { readme: 'README.md', readmeLines: 40, docsFiles: 3, adrs: 1, apiSpecs: [], agentInstructions: [], changelog: null, runbooks: [], gaps: [], ...shape.documentation }),
    tests: wrap<TestsData>('tests', { testFiles: 4, sourceFiles: 8, ratio: 0.5, frameworks: ['Vitest'], coverageConfigured: false, ...shape.tests }),
    datastores: wrap<DatastoresData>('datastores', { tables: [], migrationFiles: 0, services: [], connectionSettings: [], clients: [], engines: [], ...shape.datastores }),
  };
}

const table = (name: string) => ({ name, source: 'sql' as const, columns: [], columnsParsed: true, evidence: { path: 'schema.sql', line: 1 } });

describe('recommendStrategy', () => {
  it('retires a unit with no source or one its README calls deprecated', () => {
    expect(recommendStrategy(unitEvidence('empty', { stack: { sourceLines: 0, sourceFiles: 0, deployable: false } })).recommended).toBe('retire');
    const deprecated = recommendStrategy(unitEvidence('old', { stack: { deprecated: true, deployable: false } }));
    expect(deprecated.recommended).toBe('retire');
    expect(deprecated.rationale).toContain('deprecated');
  });

  it('retains a workspace root that only holds other units instead of calling it retirable', () => {
    const root = unitEvidence('root', { stack: { sourceLines: 0, sourceFiles: 0, deployable: false } });
    root.unit.excludes = ['packages/api', 'packages/web'];
    const result = recommendStrategy(root);
    expect(result.recommended).toBe('retain');
    expect(result.rationale).toContain('Holds 2 nested units');
  });

  it('retains a library that is not deployed on its own', () => {
    expect(recommendStrategy(unitEvidence('lib', { stack: { deployable: false } })).recommended).toBe('retain');
  });

  it('rehosts a deployable unit with no container, no infrastructure as code and no tests', () => {
    const result = recommendStrategy(unitEvidence('vm-app', { tests: { testFiles: 0, ratio: 0 } }));
    expect(result.recommended).toBe('rehost');
    expect(result.cannotDo).toContain('Prove behaviour is unchanged after a move: there are no automated tests.');
    expect(result.risks).toContain('Regressions will go unnoticed without tests.');
  });

  it('relocates what is already containerised and orchestrated', () => {
    const result = recommendStrategy(unitEvidence('k8s', { delivery: { containerised: true, orchestrated: true, dockerfiles: ['Dockerfile'], orchestration: ['k8s/deploy.yaml'], infrastructureAsCode: ['main.tf'] } }));
    expect(result.recommended).toBe('relocate');
    expect(result.scores.find(score => score.strategy === 'relocate')!.reasons[0]!.evidence).toEqual([{ path: 'k8s/deploy.yaml' }]);
  });

  it('replatforms a tested, containerised unit that runs its own database', () => {
    const result = recommendStrategy(unitEvidence('api', {
      delivery: { containerised: true, dockerfiles: ['Dockerfile'], ci: ['.github/workflows/ci.yml'] },
      datastores: { services: [{ engine: 'postgresql', image: 'postgres:15', evidence: { path: 'docker-compose.yml', line: 5 } }] },
    }));
    expect(result.recommended).toBe('replatform');
    expect(result.canDo).toContain('Build and ship a container image from the existing Dockerfile.');
  });

  it('refactors a tested unit on an end-of-life runtime with a large schema', () => {
    const result = recommendStrategy(unitEvidence('monolith', {
      stack: { runtimes: [{ runtime: 'node', declared: '16', endOfLife: true, evidence: { path: '.nvmrc', line: 1 } }] },
      delivery: { infrastructureAsCode: ['main.tf'] },
      datastores: { tables: Array.from({ length: 25 }, (_, index) => table(`t${index}`)) },
    }));
    expect(result.recommended).toBe('refactor');
    expect(result.risks).toContain('The declared runtime no longer receives security fixes.');
  });

  it('never recommends repurchase and always says why it cannot', () => {
    for (const shape of [{}, { stack: { sourceLines: 0, deployable: false } }, { delivery: { containerised: true, orchestrated: true } }] satisfies Shape[]) {
      const result = recommendStrategy(unitEvidence('any', shape));
      expect(result.recommended).not.toBe('repurchase');
      expect(result.scores.find(score => score.strategy === 'repurchase')!.score).toBe(0);
      expect(result.cannotDo[0]).toContain('repurchase');
    }
  });

  it('lowers confidence when evidence is missing and falls back to retain when nothing could be assessed', () => {
    expect(recommendStrategy(unitEvidence('full')).confidence).toBe('high');
    const partial = unitEvidence('partial');
    partial.tests = notAssessedEnvelope('tests', 'partial', 'timed out', NOW);
    expect(recommendStrategy(partial).confidence).toBe('medium');

    const blind = unitEvidence('blind');
    for (const name of ['stack', 'dependencies', 'delivery', 'documentation', 'tests', 'datastores'] as const) Object.assign(blind, { [name]: notAssessedEnvelope(name, 'blind', 'collector failed', NOW) });
    const result = recommendStrategy(blind);
    expect(result.confidence).toBe('low');
    expect(result.recommended).toBe('retire');
    expect(result.risks).toContain('Part of the evidence could not be assessed, so this recommendation is less certain.');
  });
});

describe('estimate', () => {
  const strategy = (evidence: UnitEvidence) => recommendStrategy(evidence);

  it('adds the base, size, table and pipeline drivers and prices them at the hourly rate', () => {
    const evidence = unitEvidence('api', {
      delivery: { containerised: true, dockerfiles: ['Dockerfile'], ci: ['ci.yml', 'release.yml'] },
      datastores: { services: [{ engine: 'postgresql', image: 'postgres:15', evidence: { path: 'docker-compose.yml' } }], tables: [table('a'), table('b'), table('c')] },
    });
    const unit = estimateUnit(readSignals(evidence), strategy(evidence), DEFAULT_ESTIMATE_OPTIONS);

    const coefficients = EFFORT_COEFFICIENTS.replatform;
    const likely = coefficients.base + 4 * coefficients.perKloc + 3 * coefficients.perTable + 2 * coefficients.perPipeline;
    expect(unit.strategy).toBe('replatform');
    expect(unit.hours).toEqual({ low: Math.round(likely * LOW_FACTOR), likely, high: likely * HIGH_FACTORS.high });
    expect(likely).toBe(52);
    expect(unit.price).toEqual({ low: 720, likely: 1040, high: 1560 });
    expect(unit.drivers.map(driver => driver.hours)).toEqual([32, 8, 6, 6]);
    expect(unit.multipliers).toEqual([]);
  });

  it('charges more for missing tests only when the strategy changes code, and for missing documentation always', () => {
    const untested = unitEvidence('a', { tests: { testFiles: 0, ratio: 0 }, delivery: { containerised: true, dockerfiles: ['Dockerfile'] }, datastores: { services: [{ engine: 'mysql', image: 'mysql:8', evidence: { path: 'c.yml' } }] } });
    const replatform = estimateUnit(readSignals(untested), { ...strategy(untested), recommended: 'replatform' }, DEFAULT_ESTIMATE_OPTIONS);
    expect(replatform.multipliers).toEqual([{ label: 'no automated tests', factor: NO_TESTS_FACTOR }]);
    const rehost = estimateUnit(readSignals(untested), { ...strategy(untested), recommended: 'rehost' }, DEFAULT_ESTIMATE_OPTIONS);
    expect(rehost.multipliers).toEqual([]);

    const undocumented = unitEvidence('b', { documentation: { readme: null, docsFiles: 0 } });
    expect(estimateUnit(readSignals(undocumented), { ...strategy(undocumented), recommended: 'rehost' }, DEFAULT_ESTIMATE_OPTIONS).multipliers)
      .toEqual([{ label: 'no README or docs', factor: NO_DOCUMENTATION_FACTOR }]);
  });

  it('widens the high bound as confidence falls', () => {
    const evidence = unitEvidence('a');
    const base = strategy(evidence);
    const likely = estimateUnit(readSignals(evidence), base, DEFAULT_ESTIMATE_OPTIONS).hours.likely;
    for (const confidence of ['high', 'medium', 'low'] as const) {
      expect(estimateUnit(readSignals(evidence), { ...base, confidence }, DEFAULT_ESTIMATE_OPTIONS).hours.high).toBe(Math.round(likely * HIGH_FACTORS[confidence]));
    }
  });

  it('totals units, applies the rate and team size, and states every assumption', () => {
    const evidence = [unitEvidence('a'), unitEvidence('b', { stack: { deployable: false } })];
    const strategies = evidence.map(strategy);
    const estimate = estimateMigration(evidence, strategies, { hourlyRateUsd: 50, hoursPerWeek: 20, engineers: 2 });

    expect(estimate.totalHours.likely).toBe(estimate.units[0]!.hours.likely + estimate.units[1]!.hours.likely);
    expect(estimate.totalPrice.likely).toBe(estimate.totalHours.likely * 50);
    expect(estimate.weeks.likely).toBeCloseTo(estimate.totalHours.likely / 40, 1);
    expect(estimate.currency).toBe('USD');
    expect(estimate.assumptions).toMatchObject({ hourlyRateUsd: 50, hoursPerWeek: 20, engineers: 2 });
    expect(estimate.assumptions.statements[0]).toBe('Price is engineering hours × USD 50 per hour. Nothing else is in the price.');
    expect(estimate.assumptions.statements.join(' ')).toMatch(/uncalibrated/);
    expect(estimate.assumptions.statements.join(' ')).toMatch(/Not included: data volume/);
  });

  it('defaults to twenty dollars an hour and counts live tables for the root when the catalog knows of more', () => {
    const evidence = [unitEvidence('root', { datastores: { tables: [table('a')] } })];
    const strategies = evidence.map(strategy);
    expect(DEFAULT_ESTIMATE_OPTIONS.hourlyRateUsd).toBe(20);
    const staticOnly = estimateMigration(evidence, strategies, DEFAULT_ESTIMATE_OPTIONS);
    const withLive = estimateMigration(evidence, strategies, DEFAULT_ESTIMATE_OPTIONS, 11);
    expect(withLive.units[0]!.hours.likely - staticOnly.units[0]!.hours.likely).toBe(10 * EFFORT_COEFFICIENTS[strategies[0]!.recommended].perTable);
  });

  it('estimates an empty workspace as the small fixed cost of retiring it', () => {
    const evidence = [unitEvidence('empty', { stack: { sourceLines: 0, sourceFiles: 0, deployable: false }, documentation: { readme: null, docsFiles: 0 }, tests: { testFiles: 0 } })];
    const estimate = estimateMigration(evidence, evidence.map(strategy), DEFAULT_ESTIMATE_OPTIONS);
    expect(estimate.totalHours).toEqual({ low: 3, likely: 4, high: 6 });
    expect(estimate.totalPrice.likely).toBe(80);
  });
});

describe('agent assessment', () => {
  const evidence = [unitEvidence('api'), unitEvidence('web')];
  const baseline = evidence.map(recommendStrategy);

  it('accepts a well-formed assessment and rejects malformed, oversized or out-of-range ones with a reason', () => {
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1, units: { api: { strategy: 'refactor' } } })).ok).toBe(true);
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1 }))).toMatchObject({ ok: true, assessment: { units: {} } });
    expect(parseAgentAssessment('{ nope')).toEqual({ ok: false, reason: 'not valid JSON' });
    expect(parseAgentAssessment('')).toEqual({ ok: false, reason: 'not valid JSON' });
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 2, units: {} })).ok).toBe(false);
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1, units: { api: { strategy: 'rewrite-in-rust' } } }))).toMatchObject({ ok: false, reason: expect.stringContaining('units.api.strategy') });
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1, units: { api: { effortHours: { low: 50, likely: 10, high: 60 } } } }))).toMatchObject({ ok: false, reason: expect.stringContaining('low <= likely <= high') });
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1, units: {}, surprise: true })).ok).toBe(false);
    expect(parseAgentAssessment(JSON.stringify({ schemaVersion: 1, executiveSummary: 'x'.repeat(600_000) }))).toMatchObject({ ok: false, reason: expect.stringContaining('larger than') });
  });

  it('replaces the baseline where the agent judged, marks the source, and prices a changed strategy as that strategy', () => {
    const parsed = parseAgentAssessment(JSON.stringify({
      schemaVersion: 1,
      units: { api: { strategy: 'refactor', rationale: 'The order module is tangled with billing.', risks: ['Billing cut-over'] }, web: { effortHours: { low: 10, likely: 20, high: 30 } }, ghost: { strategy: 'retire' } },
    }));
    if (!parsed.ok) throw new Error(parsed.reason);

    const applied = applyAgentStrategies(baseline, parsed.assessment);
    expect(applied.unknownUnits).toEqual(['ghost']);
    expect(applied.strategies[0]).toMatchObject({ recommended: 'refactor', source: 'agent', rationale: 'The order module is tangled with billing.', risks: ['Billing cut-over'] });
    expect(applied.strategies[1]).toMatchObject({ recommended: baseline[1]!.recommended, source: 'baseline' });

    const estimate = applyAgentEffort(estimateMigration(evidence, applied.strategies, DEFAULT_ESTIMATE_OPTIONS), parsed.assessment, DEFAULT_ESTIMATE_OPTIONS);
    expect(estimate.units[0]).toMatchObject({ strategy: 'refactor', source: 'baseline' });
    expect(estimate.units[0]!.hours.likely).toBe(EFFORT_COEFFICIENTS.refactor.base + 4 * EFFORT_COEFFICIENTS.refactor.perKloc);
    expect(estimate.units[1]).toMatchObject({ source: 'agent', hours: { low: 10, likely: 20, high: 30 }, price: { low: 200, likely: 400, high: 600 } });
    expect(estimate.totalHours.likely).toBe(estimate.units[0]!.hours.likely + 20);
  });
});
