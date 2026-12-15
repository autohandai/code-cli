/** @license Apache-2.0 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTOHAND_LOGO_SVG } from '../../../src/discovery/migrations/report/brand.js';
import { escapeHtml } from '../../../src/discovery/migrations/report/html.js';
import { runMigrationAssessment } from '../../../src/discovery/migrations/runner.js';
import { cleanupFixtures, materialiseMonorepo } from './fixture.js';

afterEach(cleanupFixtures);

const repository = path.resolve(import.meta.dirname, '..', '..', '..');

async function report(options: { fontPath?: string | null } = {}): Promise<{ html: string; markdown: string; directory: string }> {
  const workspace = await materialiseMonorepo();
  const result = await runMigrationAssessment({ workspace, mode: 'migrations', now: () => new Date('2026-11-19T22:32:00Z'), ...options });
  return {
    html: await readFile(path.join(result.runDirectory, 'report.html'), 'utf8'),
    markdown: await readFile(path.join(result.runDirectory, 'summary.md'), 'utf8'),
    directory: result.runDirectory,
  };
}

describe('brand assets', () => {
  it('inlines the wordmark exactly as it is in assets/autohand-logo.svg, recoloured to currentColor', async () => {
    const asset = (await readFile(path.join(repository, 'assets', 'autohand-logo.svg'), 'utf8')).trim();
    const expected = asset.replace(/ xmlns="[^"]*"/, '').replace(/"white"/g, '"currentColor"').replace(/^<svg /, '<svg class="logo" role="img" aria-label="Autohand" ');
    expect(AUTOHAND_LOGO_SVG).toBe(expected);
    expect(AUTOHAND_LOGO_SVG.match(/<circle /g)).toHaveLength(16);
  });
});

describe('HTML report', () => {
  it('is one self-contained file: no scripts, no external requests, the logo inline and the font embedded', async () => {
    const { html, directory } = await report();

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).not.toMatch(/<script|<link|<iframe|<img|@import|javascript:/i);
    expect(html).not.toMatch(/(?:src|href|action)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?(?!data:)/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain(AUTOHAND_LOGO_SVG);
    expect(html).toMatch(/@font-face\{font-family:"Autohand Sans";src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]{1000,}\) format\("woff2"\)/);
    expect(html).toContain('SIL Open Font License, Version 1.1');
    expect(await readFile(path.join(directory, 'licenses', 'OFL-Autohand-Sans.txt'), 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');

    const font = await readFile(path.join(repository, 'assets', 'review', 'fonts', 'AutohandSans-Regular.woff2'));
    expect(html).toContain(font.toString('base64'));
  });

  it('falls back to the named family with system fonts when the font file is unavailable', async () => {
    const { html } = await report({ fontPath: null });
    expect(html).not.toContain('@font-face');
    expect(html).not.toContain('Open Font License');
    expect(html).toContain('font-family:"Autohand Sans",ui-sans-serif,system-ui');
  });

  it('has every section in order, one article per unit, and links back to evidence and source', async () => {
    const { html } = await report({ fontPath: null });

    expect([...html.matchAll(/<section id="([a-z]+)">\s*<h2>([^<]+)<\/h2>/g)].map(match => `${match[1]}: ${match[2]}`)).toEqual([
      'summary: Summary', 'inventory: Inventory', 'strategy: Strategy', 'units: Findings by unit', 'documentation: Documentation', 'risks: Risks',
      'databases: Databases', 'timeline: Timeline', 'estimate: Effort and price', 'gaps: Gaps in this assessment', 'next: Next steps',
    ]);
    expect([...html.matchAll(/<article class="unit" id="unit-([a-z-]+)">/g)].map(match => match[1])).toEqual(['root', 'packages-api', 'packages-web', 'tools-legacy']);
    expect([...html.matchAll(/<nav class="contents">.*?<\/nav>/gs)][0]![0].match(/href="#/g)).toHaveLength(11);

    expect(html).toContain('<a href="evidence/units/packages-api/datastores.json">datastores.json</a>');
    expect(html).toContain('<a href="../../../../packages/api/db/migrations/001_init.sql"><code>packages/api/db/migrations/001_init.sql:2</code></a>');
    expect(html).toContain('<a href="../../../../packages/api/Dockerfile"><code>packages/api/Dockerfile:1</code></a>');
    expect(html).toContain('Declares node 18, which is past end of life.');
    expect(html).toContain('Price at $20/h');
    expect(html).toContain('Prove behaviour is unchanged after a move: there are no automated tests.');
    expect(html).toContain('No README: nothing states what this unit is or how to run it.');
    expect(html).toContain('dependency age, end of life, vulnerabilities and licences: needs a package registry');
    expect(html).toContain('Every planned step completed.');
    expect(html).toContain('Summary generated from the evidence without a model.');
    expect(html).toContain('uncalibrated defaults');
  });

  it('writes a Markdown summary with the same numbers', async () => {
    const { markdown } = await report({ fontPath: null });
    expect(markdown.replace(/\d{8}T\d{6}Z-[0-9a-f]{6}/, 'RUN')).toMatchInlineSnapshot(`
      "# Migration assessment: shop

      Run \`RUN\` · 2026-11-19T22:32:00.000Z · completed

      shop holds 4 migratable units and about 18 lines of source. The baseline recommendation is: 1 retain, 1 replatform, 1 rehost, 1 retire. Estimated effort is 68 h (48 h to 102 h), which at USD 20 per hour is $1,360 ($960 to $2,040) and about 2.5 weeks for 1 engineer. Every planned step of the assessment completed.

      | Unit | Path | Strategy | Source | Confidence | Likely hours | Likely price |
      | --- | --- | --- | --- | --- | --- | --- |
      | shop | . | Retain | baseline | high | 2 h | $40 |
      | packages/api | packages/api | Replatform | baseline | high | 44 h | $880 |
      | packages/web | packages/web | Rehost | baseline | high | 18 h | $360 |
      | tools/legacy | tools/legacy | Retire | baseline | high | 4 h | $80 |

      ## Assumptions

      - Price is engineering hours × USD 20 per hour. Nothing else is in the price.
      - Calendar time assumes 1 engineer at 30 productive hours a week, with units worked one after another.
      - Hours come from fixed coefficients per strategy (a base, plus hours per thousand source lines, per table and per CI pipeline). They are uncalibrated defaults, not measurements from past migrations.
      - Source lines exclude tests, generated and vendored files, SQL, and files over 1 MB.
      - Tables are counted from schema files in the repository, or from a live catalog when one was read with --db.
      - Low is likely × 0.7. High is likely × 1.5, 1.8 or 2.2 for high, medium or low confidence in the evidence.
      - Units with no tests cost × 1.25 when the strategy changes code; units with no README or docs cost × 1.15.
      - Not included: data volume and transfer time, traffic and performance work, compliance and security review, cut-over rehearsals, licences, cloud spend, and anyone outside engineering.

      ## Gaps

      None.

      ## Next steps

      1. Add characterisation tests to packages/web before moving it.
      2. Upgrade the end-of-life runtime in packages/api.
      3. Confirm with their owners that tools/legacy can be switched off.
      4. Read the live database catalog with --db to confirm tables, sizes and row counts; the estimate currently rests on schema files alone.
      5. Have an agent or an engineer review each recommendation against the code and record their judgment in agent/assessment.json, then re-render with --report-only.
      6. Confirm the hourly rate, team size and the items excluded from the estimate with whoever owns the budget.
      "
    `);
  });

  it('escapes every HTML-significant character', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
    expect(escapeHtml(12)).toBe('12');
  });
});
