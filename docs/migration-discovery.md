# Migration discovery

`autohand discovery migrations` assesses a repository, and every repository or package nested inside it, for migration. It inventories what is there, recommends a strategy for each unit using the "7 Rs", estimates effort, time and price, and writes the evidence and an offline HTML report to `.autohand/migrations/` in the project.

`autohand readiness full` runs the same assessment plus a repository-readiness review, and keeps going until every step has either finished or been recorded as a gap.

Everything in this document describes what the first version does. The section "Limits of this version" lists what it does not do.

## Commands

```sh
autohand discovery migrations                 # assess the current directory
autohand discovery migrations --workspace ../shop --rate 35
autohand discovery migrations --db sqlite:./data/app.db
autohand discovery migrations --db env:DATABASE_URL
autohand discovery migrations --report-only   # re-render the latest run, picking up an agent assessment
autohand discovery migrations --json          # one JSON summary on stdout, no progress UI
autohand readiness full                       # readiness review + migration discovery + report
```

Inside a session, `/discovery migrations` and `/readiness full` run the same assessment for the session workspace and print the summary and the report path. They take no flags and never connect to a database.

| Flag | Meaning |
| --- | --- |
| `--workspace <path>` | Root to assess. Defaults to `--path` or the current directory. Scanning never leaves this root. |
| `--db <reference>` | Opt in to reading one live database catalog. Repeatable. See "Database access". |
| `--rate <usd>` | Hourly rate for the price estimate. Default `20`. |
| `--hours-per-week <n>` | Productive hours per engineer per week, used for the timeline. Default `30`. |
| `--engineers <n>` | Engineers working in parallel, used for the timeline. Default `1`. |
| `--fresh` | Start a new run even when an unfinished one could be resumed. |
| `--run <id>` | Operate on a specific run instead of the latest one. |
| `--report-only` | Skip collection. Recompute strategy, estimate and reports from stored evidence. |
| `--step-timeout <seconds>` | Per-step time limit. Default `60`. |
| `--json` | Print a machine-readable summary on stdout. Progress is suppressed. |

Progress is drawn with Ink on stderr when stdin and stderr are terminals: the phase list, the current step, completed/total steps, gaps so far and elapsed time. Otherwise one plain line per step is written to stderr. `--json` writes nothing but the final summary.

Exit codes: `0` completed, including completed with gaps; `130` interrupted with Ctrl+C; `1` when the run could not start (for example an invalid `--rate`) or `autohand readiness` was given no action.

## What is assessed

A **unit** is one thing that could be migrated on its own:

- the workspace root;
- git submodules listed in `.gitmodules`;
- nested repositories (a directory below the root that has its own `.git`);
- workspace packages declared in `package.json` `workspaces`, `pnpm-workspace.yaml`, a Cargo `[workspace]` or `go.work`.

Files that belong to a nested unit are counted for that unit only. At most 50 units are assessed; the rest are listed as a gap.

Six collectors run for each unit. Each writes one evidence file.

| Collector | What it records |
| --- | --- |
| `stack` | Languages by file count and lines, manifests, frameworks and their declared versions, declared runtime versions and whether the runtime is past end of life, build tooling. |
| `dependencies` | Direct dependency counts per manifest, lockfiles, unpinned ranges. Dependency age is **not assessed** (it needs a package registry). |
| `delivery` | CI pipelines, Dockerfiles, compose files, Kubernetes and Helm, Terraform, CloudFormation, serverless and platform configuration. |
| `documentation` | README, docs directory, ADRs, API specifications, agent instructions, changelog, runbooks, and the gaps among them. |
| `tests` | Test files, test-to-source ratio, test frameworks, coverage configuration. Measured coverage is **not assessed** (tests are never executed). |
| `datastores` | Static schema: SQL `CREATE TABLE` statements, Prisma models, Rails `schema.rb`, and table names from Drizzle, TypeORM and Django models; database services in compose files; the names (never the values) of connection settings in `.env` files; database client libraries. |

Scanning rules: `.gitignore` files are honoured at every level; `node_modules`, `vendor`, `dist`, `build`, `coverage`, `.git`, `.autohand` and similar directories are always skipped; symbolic links are never followed; at most 20,000 files per unit and 12 directory levels are visited; files larger than 1 MB are counted but not read. Every cap that is hit is written to the evidence as a gap.

## Evidence layout

```
.autohand/migrations/
  .gitignore                      # "*": evidence is ignored by git unless you remove this file
  latest.json                     # { "runId": "..." }
  runs/<run-id>/                  # run id: 20261119T223200Z-a1b2c3 (UTC, sortable)
    manifest.json                 # index: options, units, every evidence file, final state, gaps
    checkpoint.json               # per-step status and attempts; what resume reads
    evidence/
      units.json
      units/<unit-id>/stack.json
      units/<unit-id>/dependencies.json
      units/<unit-id>/delivery.json
      units/<unit-id>/documentation.json
      units/<unit-id>/tests.json
      units/<unit-id>/datastores.json
      database/<name>.json        # one per --db reference
      readiness.json              # readiness full only
    assessment/strategy.json
    assessment/estimate.json
    agent/assessment.json         # optional, written by an agent or a person
    report.html
    report.json
    summary.md
```

Every evidence file has the same envelope: `schemaVersion`, `collector`, `unit`, `status` (`assessed`, `partial` or `not_assessed`), `notAssessed` (what and why), `data`, and `evidence` (repository-relative `path`, optional `line`, and a note). Nothing is silently skipped: a collector that fails, times out or is not implemented for an input still writes its file, with `status: "not_assessed"` and the reason.

**Git.** The directory ignores itself: `.autohand/migrations/.gitignore` contains `*`. Evidence describes your schema, infrastructure and configuration key names, and a report carries a price, so it should not be committed by accident. Your own `.gitignore` is never edited. Delete or edit the inner `.gitignore` to track reports; an existing one is never rewritten.

## The 7 Rs

Each unit gets a score for each strategy from the signals below. The highest score is the baseline recommendation; all scores, the reasons and the evidence behind each are kept in `assessment/strategy.json` and shown in the report.

| Strategy | Meaning | Signals that raise it |
| --- | --- | --- |
| Retire | Switch it off. | No source code; README says deprecated, archived or unmaintained. |
| Retain | Leave it where it is for now. | A workspace root that only holds other units; a library, tooling or documentation with nothing to deploy; or 2,000+ lines with no tests and no README. |
| Rehost | Lift and shift. | Deployable, not containerised, no infrastructure as code, few or no tests. |
| Relocate | Move the platform, not the application. | Already containerised and orchestrated (Kubernetes or Helm). |
| Repurchase | Replace with a product. | Never recommended automatically: it depends on what the business needs, which code cannot show. Always listed as "cannot be determined from the repository". |
| Replatform | Lift, tinker and shift. | Containerised or compose-based, self-managed database service, tests present. |
| Refactor | Re-architect. | On a deployable unit: a declared runtime past end of life (weighted higher when tests exist), no lockfile, 20 or more tables with tests, a test-to-source file ratio of 0.3 or more. |

A unit counts as deployable when it has a web framework, a `start` script, a UI framework with a `build` script, a Dockerfile, a Procfile or similar platform file, or a Go `cmd/*/main.go`. "Past end of life" comes from a fixed table dated November 2026 (Node below 22, Python below 3.11, Ruby below 3.3, Go below 1.26, PHP below 8.3); it will age and must be updated with the CLI.

Confidence is `high`, `medium` or `low`, from how much of the evidence was assessed. The baseline is a heuristic and is labelled as one. It is the starting point for judgment, not a substitute for it.

## Estimate

Hours per unit:

```
likely = (base[strategy] + perKloc[strategy] × thousands of source lines
          + perTable[strategy] × tables + perPipeline[strategy] × CI pipelines)
         × 1.25 if there are no tests and the strategy changes code (replatform, refactor)
         × 1.15 if there is neither a README nor a docs directory
         rounded to whole hours, minimum 1
low    = likely × 0.7
high   = likely × 1.5 (high confidence), 1.8 (medium) or 2.2 (low)
```

| Strategy | base | per 1,000 lines | per table | per pipeline |
| --- | --- | --- | --- | --- |
| Retire | 4 | 0 | 0.5 | 1 |
| Retain | 2 | 0 | 0 | 0 |
| Rehost | 16 | 0.5 | 1 | 2 |
| Relocate | 12 | 0.25 | 1 | 2 |
| Repurchase | 24 | 0 | 3 | 1 |
| Replatform | 32 | 2 | 2 | 3 |
| Refactor | 60 | 10 | 4 | 3 |

Price is hours × rate, default **USD 20 per hour**. Calendar time is hours ÷ (hours per week × engineers), with units worked one after another.

Assumptions, all written into `assessment/estimate.json` and the report: the coefficients are uncalibrated defaults, not measurements from past migrations; source lines exclude tests, generated and vendored files and files over 1 MB; tables are counted from static schema, or from the live catalog when one was read; data volume, traffic, compliance, cut-over rehearsal, licensing, cloud spend and people outside engineering are not in the number. The price covers engineering effort only.

## Agent-first

Collectors are deterministic and need no model, so the baseline report works offline. Judgment is layered on top:

1. Run `autohand discovery migrations --json`. The summary gives the run directory and every evidence file.
2. An agent reads the evidence and the code it points to, and writes `agent/assessment.json` in the run directory: per unit an optional `strategy`, `rationale`, `effortHours` (`low`, `likely`, `high`), `canDo`, `cannotDo` and `risks`, plus an optional `executiveSummary` and `nextSteps`.
3. Run `autohand discovery migrations --report-only`. The agent's assessment replaces the baseline where given, and the report marks which judgments came from the agent and which from the baseline. An invalid assessment file is reported as a gap and the baseline is kept.

The built-in `migration-discovery` skill carries these instructions, so "assess this repository for migration" is one instruction to an Autohand session. Text from the assessment file is treated as untrusted data and escaped in the report.

No model is called by `autohand discovery migrations` or `autohand readiness full` themselves.

## Database access

Static schema discovery reads files only and always runs. Reading a live catalog happens only when you pass `--db`.

| Reference | Result |
| --- | --- |
| `sqlite:<path>` or a path ending `.db`, `.sqlite`, `.sqlite3` | Read with the runtime's built-in `node:sqlite`. |
| `postgres://…`, `postgresql://…` | Recorded as **not assessed**: no PostgreSQL driver is bundled. The read-only catalog reader exists and is tested against a fake connection. |
| `mysql://…` and anything else | Recorded as **not assessed**. |
| `env:NAME` | The reference is read from that environment variable, so the secret never appears on the command line. |

Rules, enforced in code and tested:

- **Opt-in.** No `--db`, no connection. Connection settings found in `.env` files are reported by key name only and never used.
- **Read-only.** SQLite files are opened read-only with `PRAGMA query_only`. The PostgreSQL reader sets `default_transaction_read_only` and `statement_timeout` before anything else. Every statement passes an allowlist that accepts catalog `SELECT`s and read-only `PRAGMA`s and rejects everything else.
- **No row data.** Tables, columns, types, indexes, foreign keys, row counts and sizes. No rows are selected and there is no sampling flag in this version.
- **Bounded.** At most 500 tables per database. SQLite row counts are skipped for files over 256 MB.
- **No credentials at rest.** Evidence, reports, the manifest, progress output and error messages carry the engine, host and database name only. Errors from a driver are scrubbed of the connection string before being recorded.

## Readiness full: finishing, resuming and stopping

`autohand readiness full` adds a readiness step (guidance files, how stale they are against changed source, uncommitted work) to the migration assessment. It does not call a model; the interactive `/readiness` review remains the model-backed one.

Each step is checkpointed. The rules:

- A step gets a time limit (default 60 s) and two attempts. If both fail, the failure is written as evidence with the reason and the run **continues**.
- The run ends in exactly one state: `completed`, or `completed_with_gaps` with every gap listed in the manifest, the summary and the report.
- Ctrl+C stops the run at once, saves the checkpoint as `interrupted`, and exits 130. It is never ignored.
- Running the same command again resumes the unfinished run for that workspace: finished steps are not repeated, failed and unfinished ones are tried again. `--fresh` starts over. A finished run is never resumed; the next invocation starts a new one.
- A run changes options when resumed only for the rate and timeline flags; `--db` references must be passed again, because they are never stored.
- No permission prompt is bypassed. The assessment only reads the workspace and writes under `.autohand/migrations/`.
- Nothing loops: the number of steps is fixed once units are known, and each step runs at most twice per invocation.

## Report

`report.html` is one self-contained file: inline CSS, the Autohand logo as inline SVG, and Autohand Sans embedded as a data URI. It makes no network requests and has no scripts. Sections: executive summary, inventory, strategy per unit, findings per unit with evidence links, what can and cannot be done with the existing code, documentation gaps, risks, databases, timeline, effort and price with assumptions, gaps in this assessment, next steps.

Brand assets come from this repository: `assets/autohand-logo.svg` and `assets/review/fonts/AutohandSans-Regular.woff2` (SIL Open Font License 1.1, derived from Instrument Sans; the licence notice is included in the report). If the font file cannot be found at run time, the report names the family and falls back to system fonts.

## Limits of this version

- No PostgreSQL or MySQL live reading (no driver bundled).
- No dependency age, vulnerability or licence analysis (needs a registry).
- No measured test coverage, no build or test execution.
- No commit-history or usage analysis, so "Retire" rests on static signals only.
- Column-level detail only for SQL, Prisma and Rails schemas; other ORMs give table names.
- Workspace globs are expanded for literal paths and `dir/*` only.
- The in-session commands print their result when finished; they do not draw live progress.
- Repositories nested inside a nested repository are not split out; they are skipped with their parent's walk.
- `readiness full` needs git for its readiness step; outside a git repository that step is recorded as a gap.
- Two assessments of the same workspace at the same time are not locked against each other.
- `node:sqlite` prints an experimental-feature warning on some Node versions, and is absent from Bun-compiled binaries, where `--db sqlite:` is recorded as not assessed. A compiled binary may also lack the font file and fall back to system fonts.
- The estimate coefficients are uncalibrated.
