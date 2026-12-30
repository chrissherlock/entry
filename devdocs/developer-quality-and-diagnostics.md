# Developer Quality & Diagnostics Handbook

<!-- lifecycle-metadata -->
> **Status:** `In Progress`
> **Owner:** Engineering
> **Updated:** 2026-12-20
> **Roadmap Stage:** Cross-cutting engineering practice
> **Linked Issues:** Regression prevention and CI diagnostics improvements; see the [GitHub issue tracker](https://github.com/chrissherlock/entry/issues).

This handbook defines how Entry developers investigate failures, select verification tools, and turn significant regressions into durable improvements. It is an inventory of repository capabilities verified on 2026-12-20, not a claim that every desirable engineering tool is already installed.

The governing principle is:

> **A significant regression should leave Entry better able to prevent, detect or diagnose that class of failure next time.**

This does not mean adding a dependency after every failed test. First use the evidence and tools already available; identify the actual gap; then choose the smallest proportionate improvement.

## 1. When to use this handbook

Apply this workflow to:

For **test design and test-layer selection**, use the normative [Entry testing methodology](testing/test-methodology.md) and the [test-suite architecture](testing/test-architecture.md). This handbook remains the companion for selecting diagnostic tools, investigating failures and improving prevention/detection; it does not replace the methodology.

- Unit, integration, accounting-correctness and browser-test failures.
- CI failures, flaky tests, timeouts and test-environment/provisioning failures.
- Runtime regressions, incorrect accounting outcomes and permission failures.
- API-contract, database migration, outbox and cross-module integration defects.
- Performance, reliability, security and accessibility regressions when a concrete failure or material risk is identified.

For every significant investigation, record:

1. **Symptom:** what failed, where and under what conditions.
2. **Root cause:** the earliest verified cause, not merely the last exception or failing assertion.
3. **Evidence:** test output, trace/log identifiers, database state, source path and reproduction.
4. **Correction:** the code, test, configuration or documentation change.
5. **Prevention/detection:** what would catch this earlier next time, or why no extra control is justified.
6. **Verification:** exact commands and actual outcomes; distinguish local results from CI results.
7. **Follow-up:** an issue for worthwhile improvements that are outside the current fix.

## 2. Existing quality and diagnostic capabilities

The following reflects the current package scripts, CI workflow and documentation inspected on 2026-12-21. Re-check the implementation before relying on a command or endpoint; the current source and workflow are authoritative.

### 2.1 Automated tests and CI

| Capability | Current implementation | Best use |
|---|---|---|
| Native Node test runner | Node's built-in `node:test`; `npm test` runs the complete Node suite with eight-way test concurrency, partitioned into four non-overlapping `--test-shard` CI jobs without Playwright devDependencies installed. It excludes only the named `PDF text-layer extraction` and `Tesseract OCR` system-tool cases, which run in dedicated Poppler/Tesseract CI jobs. | Unit, model, service and integration tests. |
| Focused test execution | `node --test test/<file>.test.js`. | Fast feedback for a specific subsystem. |
| Accounting correctness | `npm run test:accounting`. | Accounting invariants and correctness regression suite. |
| Compatibility drift | `npm run check:compatibility`. | Detect compatibility-matrix drift. |
| Per-file isolation diagnostics | `scripts/ci-diagnose-test-files.sh`. | Runs only after a Node shard fails. It discovers `*.test.js` recursively beneath `test/` using sorted null-delimited paths and runs each file in a separate Node process (up to four in parallel), with a 90-second timeout and nested result paths. It excludes both `PDF text-layer extraction` and `Tesseract OCR` tests, records per-file elapsed milliseconds and a TSV summary, prints the longest-running files, and retains logs when an isolated test fails. |
| Documentation lifecycle governance | `test/architecture/docs-governance/docs-lifecycle-governance.test.js`. | Checks planning-document status metadata, ownership/update fields, supersession links and relative Markdown document links; reports violations across all checked files in one failure. |
| Full CI test job | `.github/workflows/ci.yml`. | Runs four Node shards, a PDF text-layer integration job (`pdf-text`, Poppler `.deb` cache), a Tesseract receipt OCR integration job (`receipt-ocr-tesseract`, Tesseract + Poppler `.deb` cache), Playwright browser acceptance (`workers: 2`, `fullyParallel: false`) and a live dependency security audit. Per-file diagnostics and `isolated-test-diagnostics-shard-*` artifact uploads (14-day retention) run only after a Node shard fails. No unconditional focused outbox or Receivables jobs remain. |
| Full-suite timing and V8 profiling | `.github/workflows/profile-node-tests.yml`; `npm run test:profile:full`. | Runs automatically for relevant test/runtime/workflow changes (and supports manual dispatch). Runs the complete Node suite at eight-way concurrency, excluding only the PDF text-layer case because it has its own required Poppler-backed job. Captures per-process V8 CPU profiles, test event summaries, schema-migration timings, graphs and hotspot reports under `.artifacts/unit-test-profile/`; uploads a 14-day `node-unit-test-profile-*` artifact. Diagnostic evidence, not a replacement for required CI or a speedup claim. |
| Dependency vulnerability audit | `.github/workflows/ci.yml`, `dependency-audit` job. | Runs `npm audit --package-lock-only` against the live npm advisory API on pushes to `main`/`feature/**` and pull requests targeting `main`, in parallel with Node, PDF and Playwright jobs. This is a separate CI job so warm dependency caches do not bypass vulnerability checks. |
| Browser acceptance | Playwright 1.57.0; `npm run test:e2e`. | Browser-level workflow and UI regressions. |
| Browser failure evidence | Playwright trace, screenshot and video retained on failure; CI uploads `test-results/`, `playwright-report/` and `.artifacts/playwright/`. | Inspect action sequence, DOM state, network activity, screenshots and video. |

Useful commands:

```bash
# One focused test file
node --test test/<area>.test.js

# Accounting correctness and compatibility
npm run test:accounting
npm run check:compatibility

# Full test suite
npm test

# Full-suite timing, V8 CPU profiles and schema-migration timing report
npm run test:profile:full

# Browser acceptance
npm run test:e2e

# Browser test UI for local investigation
npm run test:e2e:ui
```

Use the Node version pinned by `.nvmrc` and install dependencies with `npm ci` when reproducing CI. Do not assume a failure is a product defect until runtime version, dependencies, environment variables, fixtures, database setup and test isolation have been checked.

**Known boundary:** `scripts/ci-diagnose-test-files.sh` recursively discovers every `*.test.js` beneath `test/`, including unit, integration, migration, legacy and architecture suites, and runs each file in its own process only after a Node shard failure. It excludes the PDF text-layer and local OCR-engine tests; PDF text extraction and Playwright browser acceptance run in separate required jobs.

**Per-file runtime evidence:** the isolation script writes `summary.tsv` under `$RUNNER_TEMP/entry-test-diagnostics` in GitHub Actions. Each row records status, exit code, elapsed milliseconds and test-file path. The summary is printed with the longest-running files first. When all isolated files pass, individual logs are removed but the summary remains; when any file fails or times out, logs are retained alongside the summary and uploaded by CI on shard failure. The per-shard artifacts are named `isolated-test-diagnostics-shard-1` through `isolated-test-diagnostics-shard-4`, each retained for 14 days. This gives us a runtime baseline without changing the full-suite or focused-test semantics.

**Initial measured baseline (20 December 2026):** CI run [50562238770](https://github.com/chrissherlock/entry/actions/runs/50562238770) completed successfully: all 138 isolated Node test files passed, the complete `npm test` suite passed, and the Playwright browser acceptance job passed. The diagnostic artifact was uploaded successfully. In the four-way isolated run, per-file durations had a 486.5 ms median, 1.22 s mean and 3.41 s 95th percentile; the slowest was `test/ledger.test.js` at 27.25 s, followed by `request-tracing-auth.test.js` at 8.98 s and `receivables-http.test.js` at 5.64 s. These are single-run wall-clock measurements under concurrent CI load, including process startup; repeat across several runs before treating them as stable budgets or changing execution groups.

### 2.2 Runtime diagnostics and request tracing

Entry already has a multi-layer diagnostic system. Use the existing facilities before adding ad-hoc logging or a competing tracing package.

| Facility | What it establishes | Where to look |
|---|---|---|
| Browser error details | Client trace ID, server trace ID, request ID and structured failure context where available. | Error banner's **Copy Error Details** action. |
| Browser Network/Console | Whether a request was sent, HTTP response, timing, client exception and network failure. | Browser developer tools. |
| HTTP request ID | Correlates request and conventional application logs. | `X-Request-Id`. |
| Server trace | Ordered execution events, spans, outcomes, durations and resolved context. | `X-Trace-Id`, Diagnostics & Logs, trace API. |
| Cross-service correlation | Links a downstream service's local trace to the upstream trace. | `upstreamTraceId`, related-trace export. |
| Operational logs | Exceptions and conventional application messages. | In-app diagnostics, configured service logs, foreground terminal. |
| Accounting audit and records | Establishes authoritative business and financial outcomes. | Source records, outbox, ledger events, journals and immutable audit trail. |

Canonical references:

- [Troubleshooting Entry](../TROUBLESHOOTING.md) — operational triage, logs, tests and CI failures.
- [Request tracing technical reference](../docs/request-tracing.md) — trace/event schema, APIs, instrumentation, persistence and retention.
- [Request tracing operations guide](../docs/operations/request-tracing-guide.md) — practical trace retrieval and investigation.
- [ADR-0014](../docs/adr/0014-correlated-request-tracing-and-execution-diagnostics.md) — architectural invariants.

#### Trace-first investigation

For a failed HTTP workflow:

1. Capture the browser's error details and Network request. Preserve the first relevant Console exception.
2. Record client trace ID, server `X-Trace-Id`, `X-Request-Id`, timestamp/timezone, endpoint, status and safe error code.
3. Retrieve the server trace. Find the earliest meaningful failed event/span; inspect its parent and preceding successful events.
4. Follow the execution into the owning service, transaction, outbox dispatcher and Books where relevant. Use downstream traces and their upstream correlation.
5. Verify the actual source record, outbox state, ledger event, journal and audit history. A trace is diagnostic evidence, not proof that a financial operation committed.
6. Reproduce the cause with a regression test at the narrowest useful layer.

For a failure with **no server trace**, first determine whether the browser sent a request. Client validation errors happen before HTTP; network errors may never reach Entry. Inspect browser diagnostics, proxy/network logs and server logs around the timestamp rather than inventing a server trace ID.

Tracing is bounded and best-effort. Queue saturation, forced termination, retention pruning or storage failure can leave gaps. Missing trace events are not proof that an operation did not occur.

### 2.3 Accounting and data-integrity verification

For accounting changes, ordinary green tests are not sufficient unless they verify the financial invariants affected by the change.

Use the relevant tests and persisted state to verify, as applicable:

- Debits equal credits for every journal.
- Monetary values use the currency's minor-unit exponent and documented fixed-point/rounding boundaries.
- Subledger balances reconcile to the appropriate Books control accounts.
- Posted journals remain immutable and corrections use valid linked reversals.
- Period locks, account ownership and control-account protections remain enforced.
- Idempotency prevents duplicate financial effects on retry.
- Source operation, outbox event, downstream acknowledgement and journal lifecycle agree.
- Tenant, ledger, actor, duty and module context remain correctly scoped.

Prefer tests that inspect persisted records and independently calculate expected balances. A mocked Books response alone does not prove that Books accepted the event or that a journal was committed.

### 2.4 Test environment and isolation

When a test fails, establish whether it is testing the intended application behavior under a valid environment.

Inspect:

- Node version and dependency lockfile; use `npm ci`.
- Required OS packages (the dedicated `pdf-text` CI job installs cached official Ubuntu Poppler packages, and the dedicated `receipt-ocr-tesseract` CI job installs cached official Ubuntu Tesseract + Poppler packages; the main Node shards do not require either).
- Environment variables, ports, working directory and filesystem permissions.
- Database mode, schema migrations, tenant/system provisioning and fixture ownership.
- Cleanup paths, leaked handles, timers, workers, servers and SQLite connections.
- Parallelism and shared mutable state. Compare isolated execution with the full suite.
- Whether the test assumes order, wall-clock timing, network availability or an undeclared external service.

Useful commands:

```bash
node --version
npm --version
npm ci
node --test test/<failing-file>.test.js
bash scripts/ci-diagnose-test-files.sh
```

Do not make a flaky test pass by adding arbitrary sleeps, widening timeouts without evidence, weakening assertions or suppressing errors. Identify the uncontrolled dependency and make it deterministic or explicitly provision it.

**Stop-work rule:** Any flaky or credibly suspected flaky test takes priority over the current task. Preserve the first failure, stop the current workstream, investigate and repair the root cause. A green rerun is not proof of reliability. If the test blocks momentum and cannot be fixed immediately, temporarily quarantine only the smallest affected scope, with the failure evidence, reason, risk, owner, restoration condition and a linked repair issue recorded; keep unaffected coverage active. Return to the repair, restore the test to required CI and verify repeatable success. Never leave a known flaky test silently skipped or permanently quarantined. Follow the mandatory [test methodology protocol](testing/test-methodology.md#mandatory-response-to-flaky-or-suspected-flaky-tests).

## 3. Root-cause workflow for regressions and CI failures

Use this sequence rather than immediately editing the line named by the final error.

### Step 1 — Classify the failure boundary

Classify it as one or more of:

- Source/code defect.
- Incorrect or incomplete test assertion.
- Missing fixture, migration or test-environment provisioning.
- Cross-test state leakage or concurrency/race.
- Dependency/runtime/platform mismatch.
- CI workflow or artifact/reporting defect.
- Genuine product/architecture gap.

A test failure can expose a real product defect, a defective test, or both. Keep those conclusions separate.

### Step 2 — Find the first causal failure

- Read the earliest relevant error in the complete log, not only the final summary.
- Separate the first failed assertion/exception from downstream cascade failures.
- Inspect the exact source, caller, setup path and cleanup path.
- Use request traces for HTTP and cross-module execution; use logs and browser evidence for failures that never reached the server.
- Confirm the state before and after the operation. For accounting, verify persisted records rather than inferring success from HTTP status.

### Step 3 — Reproduce at the narrowest layer

Start with the smallest deterministic reproduction: pure helper/unit test, then model/service integration, then HTTP/cross-module workflow, then browser acceptance. Preserve the failing conditions. If it only fails in the full suite, investigate process-level shared state and resource contention.

### Step 4 — Ask why existing controls missed it

Ask explicitly:

- Was the behavior untested, or was the test too weak?
- Did the test assert only a response instead of persisted state or accounting outcome?
- Was a relevant role, permission, tenant, currency, lifecycle state or error path omitted?
- Did a mock hide a real service boundary?
- Was setup implicit, incomplete or dependent on execution order?
- Was the failure visible only under concurrency, retry, timing or a particular platform?
- Was diagnostic context missing or not correlated across the browser, server and downstream service?
- Did documentation or architecture permit an unsafe or ambiguous behavior?

### Step 5 — Improve prevention or detection proportionately

Prefer, in order:

1. Correct the faulty behavior.
2. Add or strengthen the regression test at the correct boundary.
3. Improve fixtures, provisioning, isolation or deterministic synchronization.
4. Add a useful assertion, trace event, structured error or diagnostic artifact.
5. Add a CI guard or static check when it catches a repeatable class of defect.
6. Create a separate issue for broader tooling or architecture improvements.

### Step 6 — Verify and report accurately

Record exact commands and results. At minimum, run the focused test. Run relevant integration/accounting/browser checks and the full suite according to the change's impact. Then inspect the actual GitHub Actions run. A local pass is not a CI pass; a successful browser job does not compensate for a failed Node test job.

## 4. Tool selection matrix

Choose tools based on the failure mode. The table deliberately distinguishes installed tools from possible future additions.

| Failure mode / risk | Use now | Potential additional control (not currently confirmed as installed) |
|---|---|---|
| Pure calculation, validation, state transition | Node `node:test`; deterministic boundary and edge-case tests. | Property-based testing for complex input spaces; mutation testing to assess assertion strength. |
| Database/model behavior | Existing SQLite-backed integration tests; inspect committed rows and constraints. | Dedicated migration/property checks or broader generated schema-state tests where a gap is demonstrated. |
| Cross-module posting/outbox | Integration tests through real module boundaries; trace correlation; persisted Books journal and control-account tie-out. | More automated fault-injection tests for dispatcher restarts, partial failures and retry races. |
| API compatibility | OpenAPI contract tests and compatibility matrix test. | Generated client/consumer contract tests if external consumers require them. |
| Browser/UI behavior | Playwright acceptance; trace, screenshot, video; browser Network/Console. | Broader cross-browser and accessibility automation where supported user journeys justify it. |
| CI-only failure or hang | Preserve first-failure logs/artifacts; per-file isolation diagnostics; compare isolated/full-suite runs, shard and concurrency conditions. | Temporary, narrowly scoped quarantine only when needed to restore momentum; it must have an owned repair issue, explicit restoration condition and return-to-suite verification. |
| Security/RBAC/SoD | Existing security, authorization and permission regression suites; least-privilege tests. | Dedicated SAST, secret scanning, dependency vulnerability policy and DAST if not already supplied by repository/org settings. |
| Dependency/runtime drift | `package-lock.json`, pinned Node version, `npm ci`, Playwright version/container alignment. | Explicit scheduled dependency update and audit policy. |
| Performance or resource leak | Trace span durations, application logs, isolated reproduction and runtime profiling. | Load testing, heap/CPU profiling automation and query-plan regression checks for measured bottlenecks. |
| Documentation/configuration drift | Repository governance tests and CI. | Link checker or schema validator where it adds coverage beyond targeted repository tests. |

### Tooling status — important distinction

At the inspected revision:

- **Installed and exercised by CI:** Node test runner, Playwright, focused test commands, recursive isolated per-file diagnostics, full Node test suite, full-suite timing/V8 CPU profiling, schema-migration timing reports, live npm dependency vulnerability audit, browser acceptance, trace/screenshot/video artifact upload.
- **Implemented application diagnostics:** request tracing, structured HTTP/request correlation, browser diagnostic context, in-app diagnostics and operational troubleshooting documentation.
- **Not evidenced in the inspected package scripts or CI workflow:** ESLint/Prettier, TypeScript compiler checks, coverage thresholds, mutation testing, property-based testing framework, dedicated SAST/DAST, automated secret scanning, load-test suite.
- **Not assessed here:** GitHub organisation-level security settings, repository rules, external scanners or manually run tools. Absence from this workflow is not proof that the organisation has not enabled them elsewhere.

Do not describe a candidate tool as available until its dependency, configuration and execution path have been verified.

## 5. Regression investigation record

Use this compact structure in a PR description, issue or investigation note:

```text
Symptom:
First failing boundary:
Root cause (verified):
Evidence:
  - CI run / job / step:
  - Test and source paths:
  - Trace ID / request ID (if applicable):
  - Persisted state checked:
Why existing controls missed it:
Fix:
Regression test added or strengthened:
Prevention/detection improvement:
Commands and actual results:
Remaining limitation / follow-up issue:
```

For GitHub issues, include a clear reproduction, expected/actual behavior, impact, relevant paths and acceptance criteria. For bug-fix commits and issue closure, follow the structured root-cause, fix, tests/verification and commit requirements in [AGENTS.md](../AGENTS.md).

## 6. Accounting and security guardrails

- Never resolve a posting failure by granting an operational user broad Books journal permissions. Investigate the trusted module-posting authority, capability and service boundary.
- Never repair an accounting symptom by directly editing posted ledger data, bypassing permissions, deleting outbox rows or blindly replaying a financial operation.
- Keep diagnostic records separate from immutable accounting audit records.
- Do not include tokens, cookies, passwords, personal data or full financial payloads in logs, traces, test output or issue reports.
- Use tenant-scoped, least-privilege access when inspecting diagnostics.
- Keep tests representative of real authorization and persistence boundaries. A test-only bypass must not become production behavior.

## 7. CI failure checklist

When a workflow fails:

- [ ] Identify the exact PR head SHA and workflow run; do not inspect an obsolete run.
- [ ] Identify the failed job and first failed step.
- [ ] Read the complete relevant log, including the first causal error and preceding setup.
- [ ] Determine whether other jobs passed, failed or were skipped.
- [ ] Reproduce locally with the same Node version, dependencies and required OS packages where possible.
- [ ] Run the failing test in isolation and compare with suite execution.
- [ ] Inspect test setup, teardown, database state and resource ownership.
- [ ] For browser failures, inspect Playwright trace, screenshot, video, browser console and network evidence.
- [ ] For server workflows, correlate client/server trace IDs and verify authoritative records.
- [ ] Add a regression test and a proportionate prevention/detection improvement.
- [ ] Re-run focused tests, relevant suites and full CI; report each result separately.

### Observed CI timing baseline — 2026-12-20

The first seven rows establish the original successful-run baseline; #288 is the latest pre-change sample. Durations are seconds; the per-file diagnostic and full Node suite run sequentially.

| PR | Per-file diagnostics | Complete Node suite | Node job total | Playwright browser smoke |
|---|---:|---:|---:|---:|
| [#272](https://github.com/chrissherlock/entry/actions/runs/50572295429) | 48 | 45 | 119 | 11 |
| [#273](https://github.com/chrissherlock/entry/actions/runs/50572986309) | 41 | 37 | 101 | 10 |
| [#275](https://github.com/chrissherlock/entry/actions/runs/50573328930) | 44 | 41 | 109 | 10 |
| [#277](https://github.com/chrissherlock/entry/actions/runs/50573752044) | 37 | 31 | 91 | 11 |
| [#278](https://github.com/chrissherlock/entry/actions/runs/50574016451) | 49 | 46 | 131 | 10 |
| [#280](https://github.com/chrissherlock/entry/actions/runs/50574743923) | 46 | 44 | 121 | 10 |
| [#283](https://github.com/chrissherlock/entry/actions/runs/50575252073) | 32 | 29 | 85 | 13 |
| [#288](https://github.com/chrissherlock/entry/actions/runs/50576983381) | ~37 | 36 | — | — |

**Observed medians and ranges:**

- Per-file diagnostics: **44 s median** (32–49 s).
- Complete Node suite: **41 s median** (29–46 s).
- Node job overall: **109 s median** (85–131 s), including setup, OCR dependencies, install and other isolated checks.
- Playwright browser smoke: **10 s median** (10–13 s).

The per-file diagnostic pass costs approximately the same as the complete Node suite, but provides file-level failure isolation. This has already paid for itself:

- The first #272 attempt found a missing export from the new shared HTTP helper; 167 isolated files passed and the two importing suites failed to load. The full suite was skipped until the export was fixed.
- The first #273 attempt found a missing `LedgerError` import in the extracted login suite; 171 isolated files passed and the affected suite failed to load. The full suite was skipped until the import was fixed.

Both fixes were followed by successful Node and Playwright runs. The #288 timing capture measured 179 test files with four diagnostic workers: 149.2 seconds of aggregate per-file execution, or approximately 37.3 seconds of balanced four-worker work. The complete Node suite took 36.1 seconds (471 tests across 11 suites). A longest-processing-time balance across six workers estimated approximately 24.9 seconds of test execution, before runner overhead. However, the subsequent six-way Node test-runner CI sample completed in 37.47 seconds, so that estimate did not predict observed end-to-end suite time.

**Updated decision:** run the authoritative complete suite once on successful CI and run isolated per-file diagnostics only after a full-suite failure. The real-PDF receipt OCR test remains required but runs in its own job with Poppler/Tesseract, so the main Node job no longer installs those system packages. A controlled, same-runner sweep on PR #289 executed all 470 Node tests successfully at each setting: concurrency 2 = 57.53 s; 4 = 37.24 s; 6 = 34.97 s; 8 = 34.49 s; 12 = 34.73 s. Eight workers were marginally fastest in this single ordered pass; the difference from six and twelve is small, so this is a pragmatic setting rather than proof of a universal optimum. The 48.83 s result in the preceding 12-worker run was not reproduced (the controlled 12-worker pass took 34.73 s), demonstrating material run-to-run variability. PR #289 uses eight workers; the ordinary single-suite confirmation in [run 50579114133](https://github.com/chrissherlock/entry/actions/runs/50579114133) passed all 470 tests in 25.75 seconds. The dedicated OCR job passed in approximately 13.6 seconds, and Playwright passed in approximately 44.4 seconds. The overall workflow execution window was approximately 44.4 seconds, down from the approximately 54 seconds previously observed. The Playwright job's container initialization took approximately 16.9 seconds and is now the longest critical-path component; [issue #290](https://github.com/chrissherlock/entry/issues/290) tracks a measured comparison of alternatives without weakening browser coverage. The OCR test remains a separate required check, and no test coverage has been removed.

## 8. Gaps and incremental recommendations

These are candidates for deliberate follow-up, not claims that the tools are already configured:

1. **Dependency and security scanning policy:** verify GitHub repository/org security settings, then decide whether Dependabot updates, dependency review and secret scanning need explicit repository configuration.
2. **Static analysis baseline:** evaluate a focused ESLint configuration for high-value correctness/security rules before introducing broad formatting churn. Add CI enforcement only after the baseline is clean and rules are agreed.
3. **Coverage visibility:** consider coverage reporting and thresholds after identifying critical paths; avoid a single repository-wide percentage that rewards trivial lines over meaningful accounting and authorization assertions.
4. **Property-based and mutation testing:** pilot on fixed-point money, posting-rule resolution, idempotency and permission-DAG invariants. Keep deterministic seeds and useful failure reproduction.
5. **Fault injection for async delivery:** add controlled tests for dispatcher interruption, duplicate delivery, transient/permanent Books rejection, retry scheduling and restart recovery.
6. **Browser accessibility coverage:** extend the existing Playwright suite with focused keyboard, focus-management and semantic accessibility checks for canonical Workbench flows.
7. **Performance baselines:** instrument and measure actual hot paths before adopting load-testing infrastructure or performance gates.

Prioritise these based on real failure history and risk. Create separate issues with scope, rationale, owner, acceptance criteria and a measurable outcome. Do not bundle all candidate tooling into one large implementation.

## 9. Keeping this handbook current

When CI, test tooling, scripts, trace APIs, artifact retention or security scanning changes:

1. Update this inventory in the same PR as the tooling change where practical.
2. Include the exact command, workflow job and artifact/diagnostic location.
3. State whether a tool is installed, configured, executed in CI or merely recommended.
4. Update [TROUBLESHOOTING.md](../TROUBLESHOOTING.md) for operator-facing procedures and the [request tracing reference](../docs/request-tracing.md) for tracing contract changes.
5. Keep this handbook focused on developer quality workflows; do not duplicate the detailed API or trace schema.

The goal is a living map of what Entry can actually detect and diagnose today—and a clear, evidence-driven path for improving it.


## Continuous improvement through marginal gains

Entry applies an aggregation of marginal gains approach to the complete test feedback system. The goal is to make trustworthy evidence faster to obtain and easier to diagnose without reducing coverage or weakening required checks.

The normative practice is documented in [Aggregation of marginal gains for Entry testing](testing/aggregation-of-marginal-gains.md). In particular, material CI or test-tooling changes must record a measurable hypothesis, baseline, changed boundary, before/after timings, cache state, preserved coverage/diagnostics and the decision to retain, revise or revert. Keep failed experiments as learning records.

For CI, distinguish end-to-end workflow time, critical path, individual job/step time and test-process time. Do not add parallel job durations or infer total workflow time from a single test command. The active 40-second end-to-end target and experiment history are tracked in [#290](https://github.com/chrissherlock/entry/issues/290).


### CPU and browser performance profiling

For measured application-workflow latency that request traces and timings do not explain, follow the [Application Performance Profiling Guide](testing/performance-profiling.md). It defines separate Node.js server and Chromium CPU flamegraphs, a browser performance timeline, a correlated network waterfall, raw-profile retention and CI artifact/privacy requirements. Implementation is tracked in [#310](https://github.com/chrissherlock/entry/issues/310); this is separate from the CI wall-clock objective in [#290](https://github.com/chrissherlock/entry/issues/290).

### Design-time DAG-First UI-DSL verification (`#1047`, `#1048`)

Entry's design-time UI projection toolchain lives strictly in `devdocs/ui-dsl/` and `tools/` (zero browser runtime footprint):

- `node tools/export-dag.js` — deterministically exports `src/models/auth/permission-graph.js` and `src/models/erp/sod-conflict-matrix.js` to `devdocs/ui-dsl/policy/entry.dag` and updates `devdocs/ui-dsl/registry.json`.
- `tools/project-role-ui.js` — runs `projectRoleUi(dag, roleInput, screenSpec)` to materialize closed-world `<role>.ui` blueprints and `@omitted-proof` audit blocks.
- `npm run lint:ui-dsl` (`node tools/check-ui-dsl.js`) — runs the 17-function formal verifier covering downward closure, landing coverage, identity-aware SoD disjointness (no `SINGLE_OWNER` bypass), natural-person independence, conflict dispositions, compensating controls, risk acceptance / sole-operator acknowledgement, external reviewers, all 6 operating arrangements, all 10 workflow baselines, lookup vs. read boundary, plane isolation, `access_tier` data-scope states, SHA-256 provenance, and static banned-pattern scans.
