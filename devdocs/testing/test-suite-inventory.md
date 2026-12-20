# Entry test-suite inventory — baseline review

> **Status:** Initial inventory and architectural review; not yet a final redundancy determination.  
> **Baseline:** `main` after PR #242 (20 December 2026).  
> **Tracking:** [#243 — Review and consolidate the Entry test-suite architecture](https://github.com/chrissherlock/entry/issues/243).

## 1. Scope and baseline

The repository contains **138 Node.js test files** matching `test/*.test.js` and **4 Playwright browser files** under `tests/browser/`. This is a file inventory, not a count of individual test cases.

The CI workflow currently:
1. runs `test/shared-outbox-and-stock-dispatch.test.js` in isolation;
2. runs `test/receivables-module.test.js` in isolation;
3. runs every Node test file independently through `scripts/ci-diagnose-test-files.sh` (up to four concurrent files, 90-second per-file timeout);
4. runs the complete Node suite with `npm test`;
5. runs the Playwright browser acceptance suite in a separate job.

The focused outbox and Receivables files are therefore executed again during the individual-file diagnostic stage and again in the complete suite. This is intentional diagnostic redundancy in the current workflow, but its runtime and value should be measured before changing it.

## 2. Provisional file inventory

The categories below are **filename-derived navigation groups**, not verified ownership or test-layer assignments. A file can exercise more than one domain. The detailed review must inspect its test cases and fixtures before assigning a final owner or deciding whether coverage overlaps.

### Accounting, Books and ledger (21)

- `accounting-commands.test.js`
- `accounting-correctness-suite.test.js`
- `accounting-integrity.test.js`
- `accounting-math-and-immutability.test.js`
- `books-period-lock-code.test.js`
- `books-reporting-extensions.test.js`
- `commercial-rbac-and-accounting.test.js`
- `control-account-enforcement.test.js`
- `gaap-reporting-spec.test.js`
- `journal-line-transaction-currency.test.js`
- `leasing-accounting-profiles.test.js`
- `ledger-event-context-tracing.test.js`
- `ledger-event-idempotency-tracing.test.js`
- `ledger-immutability-control-guards.test.js`
- `ledger.test.js`
- `period-lock-reversal-commands.test.js`
- `posting-rule-presets.test.js`
- `posting-rules-engine.test.js`
- `receivables-books-reconciliation-tenant.test.js`
- `receivables-ledger-events.test.js`
- `tieout-and-investments-accounting.test.js`

### Authorization, identity and SoD (17)

- `api-v1-hardening.test.js`
- `auth-hardening.test.js`
- `csp-hardening.test.js`
- `discovery-onboarding-wizard-rbac.test.js`
- `erp-guid-and-sod-architecture.test.js`
- `file-parser-hardening.test.js`
- `per-module-rbac-sod.test.js`
- `phase0-hardening.test.js`
- `request-tracing-auth.test.js`
- `satellite-roles-and-core-rbac.test.js`
- `security-issue-71-module-access-and-sod.test.js`
- `sod-and-rbac-hardening.test.js`
- `ssrf-url-hardening.test.js`
- `tutorial-account-lockout.test.js`
- `tutorial-admin-password-confirm.test.js`
- `wave1-auth-hardening.test.js`
- `wave3-security-hardening.test.js`

### Outbox, events and integration contracts (16)

- `catalog-audit-events.test.js`
- `command-vs-event-boundary.test.js`
- `contracts-manifests-transactions.test.js`
- `core-api-integration.test.js`
- `integration-observability.test.js`
- `integrations.test.js`
- `layer1-dual-ui-onboarding-integration.test.js`
- `layer2-treasury-loan-lease-integration.test.js`
- `layer3-commercial-payroll-stock-tax-integration.test.js`
- `layer4-projects-investments-assets-integration.test.js`
- `loan-outbox-reconciliation.test.js`
- `openapi-contract.test.js`
- `outbox-rejection-replay.test.js`
- `outbox-webhooks.test.js`
- `shared-outbox-and-stock-dispatch.test.js`
- `treasury-outbox-forecast.test.js`

### Request tracing and diagnostics (4)

- `api-client-tracing.test.js`
- `request-trace-store.test.js`
- `request-tracing-ui.test.js`
- `request-tracing.test.js`

### Core, catalog and module architecture (19)

- `catalog-database-inventory.test.js`
- `compatibility-matrix-drift.test.js`
- `core-audit.test.js`
- `core-db-schema.test.js`
- `core-governance.test.js`
- `core-idempotency.test.js`
- `core-onboarding-cutover.test.js`
- `core-onboarding-discovery.test.js`
- `core-onboarding-sufficiency.test.js`
- `core-parties.test.js`
- `core-reference-data.test.js`
- `domain-ownership-boundaries.test.js`
- `legacy-retirement-readiness.test.js`
- `module-architecture.test.js`
- `module-lifecycle-governance.test.js`
- `module-registry.test.js`
- `readiness.test.js`
- `runtime.test.js`
- `versioning-compatibility.test.js`

### Receivables and Payables (8)

- `payables-p2p-matching.test.js`
- `receivables-adjustments-workbench.test.js`
- `receivables-http.test.js`
- `receivables-migration.test.js`
- `receivables-module.test.js`
- `receivables-tenant-lifecycle.test.js`
- `receivables-ui.test.js`
- `statement-parsers-and-fingerprinting.test.js`

### Lease and Loan (14)

- `canonical-lease-consolidation.test.js`
- `commercial-leasing-workflow.test.js`
- `entry-erp-leases.test.js`
- `entry-leasing-module.test.js`
- `leasing-remediation-phase6-kestrel.test.js`
- `leasing-remediation-tier1.test.js`
- `leasing-remediation-tier2.test.js`
- `loan-audit.test.js`
- `loan-interest-audit-engine.test.js`
- `loan-remediation-tier1.test.js`
- `loan-remediation-tier2-kestrel.test.js`
- `novated-lease.test.js`
- `novated-midterm-onboarding.test.js`
- `novated-schedule-fixes.test.js`

### Treasury and banking (6)

- `bank-rules-and-transfers.test.js`
- `bas-snapshots-and-cash-gst.test.js`
- `cash-gst-and-bas-adjustments.test.js`
- `treasury-app-context.test.js`
- `treasury-balances.test.js`
- `treasury-statement-import.test.js`

### Payroll, Stock and Tax (6)

- `payroll-gross-to-net.test.js`
- `shared-csv.test.js`
- `stock-consumables-engine.test.js`
- `tax-deductible-giving.test.js`
- `tax-presets-vectors.test.js`
- `tax-redraw-workpaper.test.js`

### Assets, Projects and Investments (9)

- `assets-register-depreciation.test.js`
- `expense-business-metadata.test.js`
- `fx-phase1.test.js`
- `fx-revaluation-and-consolidation.test.js`
- `investment-precision-boundary.test.js`
- `investments-stage1-mvp.test.js`
- `issue-29-projects-profitability-forecast.test.js`
- `projects-wbs-job-costing.test.js`
- `shared-dimensions.test.js`

### Onboarding, migration and legacy (6)

- `cutover-controls.test.js`
- `issue-27-commercial-lifecycle.test.js`
- `issue-28-multi-location-inventory.test.js`
- `legacy-operational-retirement-stage4.test.js`
- `legacy-operational-retirement.test.js`
- `master-plan-unification.test.js`

### UI, browser and tutorials (8)

- `book-context-vs-ui-profile.test.js`
- `dual-ui-profile.test.js`
- `frontend-shell-workbenches-a11y.test.js`
- `system-ui-and-entity-conversion.test.js`
- `tutorial-copy-and-flow.test.js`
- `tutorial-scroll-stability.test.js`
- `tutorial-spotlight-selectors.test.js`
- `ui-responsive-and-layout.test.js`

### Other (4)

- `audit-chain-and-export.test.js`
- `docs-lifecycle-governance.test.js`
- `entry-erp-satellite-apps.test.js`
- `multidb-lifecycle-backup-cleanup.test.js`


### Browser tests (4)

- `tests/browser/entry-fixtures.spec.js`
- `tests/browser/entry-smoke.spec.js`
- `tests/browser/fixtures/entry-environment.js`
- `tests/browser/global-teardown.js`

## 3. Initial content-level observations

These observations come from inspecting representative test files in the main risk clusters. They are hypotheses for the full review, not grounds for deleting tests.

### Authorization and SoD
Reviewed `per-module-rbac-sod.test.js`, `sod-and-rbac-hardening.test.js` and `satellite-roles-and-core-rbac.test.js`. The larger per-module suite exercises specialist-role compatibility, cross-module SoD conflicts, waiver constraints and HTTP integration. The smaller hardening suites cover narrower fail-closed and satellite/core guard regressions. These are adjacent but not obviously duplicates. Map assertions to permission layers before consolidation.

### Request tracing
Reviewed `request-tracing.test.js`, `request-tracing-auth.test.js` and `request-tracing-ui.test.js`. The core suite exercises async correlation, tenant-scoped search, retention, propagation, redaction and storage failure behaviour. The auth suite covers access isolation and trace export permissions. The UI suite is a small source/markup integration check. These appear to represent distinct layers (engine, authorization/API, UI), although source-level coupling in the UI test should be assessed.

### Lease and Loan
Reviewed `leasing-remediation-tier1.test.js`, `leasing-remediation-tier2.test.js` and `canonical-lease-consolidation.test.js`. Tier 1 and Tier 2 cover materially different accounting and operational behaviours (initial recognition/reclassification/modification/disclosures versus asset routing, subleases and FX/IBR). The canonical consolidation suite covers identity, compatibility and migration. The phase/tier filenames are historical, but the tests are not demonstrated duplicates.

### Cross-module integration
Reviewed `layer2-treasury-loan-lease-integration.test.js`, `layer3-commercial-payroll-stock-tax-integration.test.js` and `layer4-projects-investments-assets-integration.test.js`. These are broad cross-module scenarios. Their purpose is not interchangeable with module unit tests. Issue #135 specifically records missing assertions for some intermediate business transitions. That is a test-strengthening gap, not proof that the Layer suites should be merged or removed.

### Accounting and outbox
Reviewed `accounting-commands.test.js`, `accounting-integrity.test.js`, `accounting-math-and-immutability.test.js`, `shared-outbox-and-stock-dispatch.test.js`, `outbox-rejection-replay.test.js` and `outbox-webhooks.test.js`. These suites cover related but different boundaries: command validation/atomicity, ledger integrity and immutability, exact calculation regressions, shared dispatch/retry/acknowledgement, rejection/replay and transactional webhook delivery. Compare individual invariants and fixtures rather than treating common vocabulary as duplication.

### Lifecycle and architecture tests
`module-lifecycle-governance.test.js` deliberately inspects registry/spec/runtime source relationships and the generated shell catalogue. Source-level checks are appropriate for repository architecture invariants when they fail on meaningful drift. They should not be replaced wholesale with HTTP tests, but should avoid depending on incidental formatting or exact source fragments.

## 4. Preliminary consolidation risks and opportunities

| Area | Initial finding | Next action |
|---|---|---|
| CI execution | Two focused tests are repeated in the per-file diagnostic pass and full suite. | Measure elapsed time and failure-detection value before reducing duplicate execution. |
| RBAC/SoD | Several suites touch permissions, but reviewed cases cover distinct layers and regressions. | Build assertion-to-invariant map; preserve distinct HTTP and model-level checks. |
| Request tracing | Core engine, authorization and UI suites are separated. | Map propagation across API client, middleware, ledger events and UI; inspect source-coupled assertions. |
| Lease/Loan | Historical tier/phase naming obscures current domain ownership. | Consider descriptive names or domain grouping after mapping unique invariants. |
| Integration layers | Broad scenarios contain gaps already captured by #135. | Strengthen transition assertions in #135; do not consolidate away cross-module scenarios. |
| Fixtures | Reviewed DB-backed suites generally create and clean up isolated state, but patterns differ. | Inventory fixture helpers, temp DB setup, cleanup guarantees, clocks and IDs across all files. |
| Coverage | No explicit coverage command or coverage thresholds are present in `package.json` or current CI workflow. | Establish baseline and evaluate critical-path coverage; avoid arbitrary global thresholds. |

## 5. Target classification to apply in the next pass

Each test file should ultimately record:
- primary domain owner and collaborating modules;
- test layer: pure unit, component/service, database integration, HTTP/API, cross-module integration, contract, browser/E2E, or architecture/governance;
- invariant or user/business workflow proved;
- fixtures and resources (SQLite, filesystem, HTTP server, browser, timers, external process);
- isolation and cleanup strategy;
- CI execution group and expected runtime;
- whether assertions are unique, overlapping, weak, or missing;
- links to relevant acceptance issues (#129, #135, #140, #154) without duplicating their scope.

## 6. Guardrails

1. Do not delete or merge a test based only on similar filenames, titles or imports.
2. Preserve distinct regression cases, negative paths, accounting assertions and failure-recovery evidence.
3. Keep unit, integration and browser coverage distinct when they prove different boundaries.
4. Prefer behavioural assertions for runtime behaviour; retain source-level tests for deliberate architecture constraints.
5. Change CI grouping only after measuring runtime and verifying that diagnostic signal is preserved.
6. Update `devdocs/developer-quality-and-diagnostics.md` in the same change when diagnostic tooling or active CI behaviour changes.

## 7. Next review steps

1. Complete content-level classification of all files, including fixtures and resource cleanup.
2. Compare assertions within highest-overlap clusters (RBAC/SoD, tracing, accounting/ledger, outbox, Lease/Loan and module governance).
3. Measure per-file and whole-suite runtime; identify flaky/order-dependent tests from actual CI evidence.
4. Produce the invariant-to-test matrix and explicit gap list.
5. Agree target conventions, then consolidate in small domain-specific PRs.


## 8. Deeper content review — accounting, outbox and Receivables

A second pass inspected the complete test titles and assertion structure in the main accounting/outbox/Receivables cluster, plus the relevant CI script. The findings below are stronger than filename-based grouping but still do not justify deleting tests.

### 8.1 Receivables: distinct service, API, migration and tenant boundaries

| File | Observed scope | Review conclusion |
|---|---|---|
| `receivables-module.test.js` | 25 tests / 299 assertion calls; customer and invoice validation, integer-cent totals, tax classification, historical balances/aging, audit, credit limits and group exposure, credit holds/disputes, pending reservations, credit/debit memos, concurrent dispatch, receipt application, write-offs/bad debt and Books acknowledgement/rejection. | Main service and lifecycle regression suite. Its size alone is not a reason to split or remove it. |
| `receivables-books-reconciliation-tenant.test.js` | 1 test / 132 assertion calls; resolves each tenant's Receivables database and module GUID and verifies Books AR tie-out. | Separate cross-database/tenant reconciliation boundary. |
| `receivables-adjustments-workbench.test.js` | 3 tests / 35 assertion calls; source-level/workbench, API capability and role-gated write checks. | UI/workbench contract, not a duplicate of service accounting tests. |
| `receivables-http.test.js` | 2 tests / 71 assertion calls; HTTP role gates, Books queueing and audit attribution. | HTTP/API boundary. |
| `receivables-ledger-events.test.js` | 1 test / 4 assertion calls; first-party producer namespace trust. | Narrow Books authorization boundary. |
| `receivables-migration.test.js` | 4 tests / 87 assertion calls; dry-run/idempotent legacy migration, destination-ledger scope, deriving balances from posted movements and rehearsal/rollback. | Migration safety; keep separate. |
| `receivables-tenant-lifecycle.test.js` | 1 test / 33 assertion calls; tenant isolation, module enable/disable, deletion/recreation and per-tenant outboxes. | Tenant lifecycle; keep separate. |

**Potential overlap requiring careful treatment:** `ledger.test.js` still contains a broad historical Phase 9 workflow for customer invoices, payments, credit memos, AR aging and GL reconciliation. Those business concepts overlap with the modern Receivables tests, but the legacy scenario is wired through the older ledger-integrated Receivables model while the newer suites exercise `apps/receivables` and its tenant-aware service/API lifecycle. This is not demonstrated duplicate execution of the same implementation. It is a migration/compatibility question: establish whether the legacy path is still supported and intentionally tested before retiring or relocating that scenario. Do not simply delete Phase 9 because the newer module has similarly named tests.

### 8.2 Accounting and posting rules: layered coverage, with one oversized historical suite

| File | Observed scope | Review conclusion |
|---|---|---|
| `accounting-commands.test.js` | 2 tests / 22 assertion calls; command validation, arbitrary-line rejection, tax/period/permission rejection, atomicity, HTTP contracts and idempotent replay. | Command boundary and HTTP contract. |
| `accounting-integrity.test.js` | 3 tests / 18 assertion calls; balanced integer-cent lines, immutable journal mutation rules, and detection of injected ledger corruption. | Integrity helper and persisted-ledger verification. |
| `accounting-math-and-immutability.test.js` | 5 tests / 18 assertion calls; focused loan, investment, tax, payroll precision regressions and SQLite journal immutability triggers. | Cross-module precision regression collection; title is broader than its actual contents. |
| `accounting-correctness-suite.test.js` | 5 tests / 25 assertion calls; declared accounting vectors, AU GST splits, AASB 16 schedule conservation, reversal/period-lock/settlement and a 50-value integer-cent property loop. | Scenario/vector correctness suite. |
| `posting-rules-engine.test.js` | 2 tests / 164 assertion calls; migration, CRUD/RBAC, control-account ownership, specificity, tax split, preview and real ledger-event posting/rejection. | Broad posting-rules API and integration boundary. |
| `posting-rule-presets.test.js` | 17 assertion calls; module posting-rule preset seeding. | Narrow provisioning/defaults boundary. |
| `ledger-immutability-control-guards.test.js` | 1 test / 9 assertion calls; opening-balance reversal and control-account guards. | Focused regression for a distinct ledger operation. |

The large `ledger.test.js` is a significant architectural outlier: approximately 249 KB, 1,167 assertion calls and 50-plus top-level tests. It spans foundational ledger behavior, authentication and settings, reporting, OCR/files, bank reconciliation, budgeting, fixed assets, AP/AR, inventory, payroll, tutorials, multi-database catalog and deployment controls. It also contains the historical Phase 8/9/10 end-to-end scenarios. This is a strong candidate for **incremental extraction by domain and test layer**, not wholesale consolidation or deletion. Its broad coverage is valuable, but its size makes ownership, failure localization and targeted execution harder.

### 8.3 Outbox: distinguish dispatch mechanics from business replay and webhook guarantees

| File | Observed scope | Review conclusion |
|---|---|---|
| `shared-outbox-and-stock-dispatch.test.js` | 8 tests / 48 assertion calls; malformed payloads, retry exhaustion, lease dead-lettering, exclusive claims, stale failure fencing, acknowledgement validation, reserved headers and aggregate ordering. | Shared dispatcher mechanics and concurrency safety. |
| `outbox-rejection-replay.test.js` | 4 tests / 41 assertion calls; timeout-after-commit replay, permanent rejection and controlled replay, locked-period correction, expired lease reclaim. | Business recovery and financial idempotency across failure. |
| `outbox-webhooks.test.js` | 1 test / 20 assertion calls; transactional outbox atomicity, signed webhook delivery, transient retries, dead-letter and replay. | Webhook-specific transactional contract. |
| `treasury-outbox-forecast.test.js` | 4 tests / 24 assertion calls; forecast behavior and Treasury-specific outbox claim/failure handling. | Domain-specific integration with the shared outbox; compare helper reuse, but do not assume duplicate semantics. |

There is some vocabulary overlap around retry, dead-lettering, lease expiry and stale worker state. The assertions are aimed at different layers: generic shared dispatcher invariants, Books financial replay/recovery, webhook delivery, and Treasury's domain integration. Consolidation should remove repeated setup where practical, not erase these boundary-specific proofs.

### 8.4 CI diagnostics: repeated work and missing measurements

The current CI workflow runs the outbox and Receivables files three times: focused, in the isolated per-file pass, and in the full `npm test` run. The diagnostic script uses four-way parallelism and a 90-second timeout per file, but it does not emit per-file duration data on success. It stores logs in a temporary directory and removes that directory on exit; successful per-file logs are not retained as artifacts.

Consequences:
- There is no current per-file runtime baseline in the diagnostic output.
- The focused runs may be useful for early, clearly labelled failure signals, but their incremental value and time cost are not quantified.
- The per-file stage can identify a file that hangs or fails in isolation, but it cannot by itself diagnose cross-file shared-state/order failures.
- The final full-suite pass remains necessary to detect interactions that isolated processes cannot expose.

**Recommendation:** add timing and a concise machine-readable summary to the diagnostic script before changing CI grouping. Preserve failure logs as artifacts (or print bounded excerpts) and record the exact failing file and exit classification. Then compare CI duration and diagnostic usefulness over several runs. Do not remove focused checks until this evidence exists.

## 9. Confirmed next actions

1. Continue the file-by-file content review beyond these clusters; the inventory is not yet a complete assertion-level audit of all 138 Node files.
2. Treat the historical Phase 8/9/10 scenarios in `ledger.test.js` as migration/legacy-path questions, not proven duplicates. Trace their imports and supported status before changing them.
3. Design a staged extraction plan for `ledger.test.js`, beginning with clear domain boundaries and preserving all existing assertions.
4. Add runtime reporting to `ci-diagnose-test-files.sh` and retain useful failure evidence; measure before modifying repeated CI execution.
5. Build the invariant-to-test matrix before proposing any deletion or merge. In particular, keep the separate Receivables tenant, migration, Books tie-out and HTTP proofs visible.


## 10. Deeper content review — RBAC/SoD and request tracing

### 10.1 RBAC and SoD: broad architecture coverage plus focused hardening regressions

The reviewed files contain several tests that mention the same broad topics (module grants, actor permissions, SoD, tenant guards), but the test titles and assertions show different boundaries and historical regression targets.

| File | Observed scope | Review conclusion |
|---|---|---|
| `per-module-rbac-sod.test.js` | 12 tests / 85 assertion calls; job-role templates, specialist-role tier compatibility, inactive grants, conflict detection, owner-tier protection, legacy-role mapping, waiver validation/lifecycle and HTTP preview/enforcement. | Main policy/SoD model and HTTP suite. |
| `sod-and-rbac-hardening.test.js` | 2 tests / 7 assertion calls; null/undefined actor fail-closed behavior and prevention of user API bypass of SoD enforcement. | Focused fail-closed regression checks. |
| `satellite-roles-and-core-rbac.test.js` | 1 test / 11 assertion calls; satellite operational/domain role enforcement and Core actor/RBAC/tenant guards. | Satellite/Core boundary. |
| `security-issue-71-module-access-and-sod.test.js` | 1 test / 19 assertion calls; disabled-module and ungranted-user denial across newer routers, actor spoofing and server-side Treasury governance mode. | Cross-router module-access boundary. |
| `wave1-auth-hardening.test.js` | 1 test / 15 assertion calls; grouped authentication hardening regressions. | Historical issue bundle; inspect its exact assertions before considering extraction. |
| `wave3-security-hardening.test.js` | 1 test / 8 assertion calls; satellite CSRF, diagnostics RBAC, accounting-command RBAC and posting-rule admin scoping. | Cross-cutting endpoint security regression bundle. |
| `erp-guid-and-sod-architecture.test.js` | 1 test / 55 assertion calls; ERP identity, module registry/database migration, request ERP context and three-tier dual-duty SoD. | Foundational architecture and tenant/ERP isolation. |

**Potential consolidation concern:** the one-test historical wave bundles and broad issue-specific security tests make it difficult to see which invariant each assertion protects. They should be decomposed only where an assertion has a clear independent owner and the extracted test can retain the same setup and negative-path coverage. The current evidence does not establish duplicate tests: similar terms are used at different layers (permission model, router authorization, satellite boundary, ERP identity and historical regression). A future matrix should map each test to a precise invariant and source enforcement point before any movement.

### 10.2 Request tracing: propagation, persistence, authorization and UI are separate layers

| File | Observed scope | Review conclusion |
|---|---|---|
| `request-tracing.test.js` | 10 tests / 54 assertion calls; async correlation, tenant-scoped search, retention, ID validation, W3C parent correlation, redaction, storage failure, worker-backed visibility and span restoration. | Middleware/runtime behavior. |
| `request-trace-store.test.js` | 8 tests / 36 assertion calls; persistence across store instances, pruning, event caps, retention, bounded worker queue, downstream lookup, correlation retention and schema migration. | Persistence and storage lifecycle. |
| `request-tracing-auth.test.js` | 8 tests / 28 assertion calls; catalog-admin versus tenant isolation, unauthenticated access, sanitized export and audit permission. | API authorization and tenant isolation. |
| `api-client-tracing.test.js` | 5 tests / 29 assertion calls; browser client correlation ID, server trace/request IDs, network-only errors and concurrent request correlation. | Browser-to-server correlation boundary. |
| `request-tracing-ui.test.js` | 1 test / 8 assertion calls; diagnostics UI filters, timeline and protected API integration. | UI wiring and source/markup contract. |
| `ledger-event-context-tracing.test.js` | 3 tests / 14 assertion calls; request-bound ledger/database identity and trace-context continuity through account update/read-back/posting. | Ledger-event controller integration. |
| `ledger-event-idempotency-tracing.test.js` | 2 tests / 20 assertion calls; idempotent replay versus payload conflict and signed first-party event enforcement. | Ledger-event trust/idempotency boundary, not a general trace-store test. |

These suites form a plausible end-to-end trace chain, but each protects a different failure boundary. They should be cross-linked in the invariant matrix rather than combined into a single large test file. The UI test is source-coupled; assess whether it verifies meaningful rendered behavior or only implementation strings before changing it.

### 10.3 Revised findings

- No exact duplicate test has been demonstrated in the RBAC/SoD or tracing clusters reviewed here.
- Historical issue/wave bundles may be candidates for decomposition and clearer test naming, but moving tests is not itself a consolidation win.
- The tracing cluster has a useful layered shape (client → middleware/runtime → storage → authorization/UI → ledger-event integration). Preserve that separation while making the end-to-end invariant links explicit.
- The RBAC cluster should be mapped by enforcement layer and actor context, not grouped solely by shared words such as `role`, `permission` or `SoD`.


## 11. Deeper content review — Lease and Loan

### 11.1 Lease suites: separate accounting tiers, with a repeated migration setup

The reviewed Lease/novated-lease tests cover different concerns:

- `leasing-remediation-tier1.test.js` (5 tests / 46 assertion calls): AASB 16 initial right-of-use recognition, persisted schedule classification/versioning, current/non-current reclassification, contract modification and statutory disclosures.
- `leasing-remediation-tier2.test.js` (3 / 26): ROU asset capitalization/retirement, finance and operating subleases, FX remeasurement, IBR curve, simulation and critical-date alerts.
- `commercial-leasing-workflow.test.js` (1 / 29): commercial contract lifecycle and actual Books journal posting/reversal.
- `entry-leasing-module.test.js` (4 / 70): module RBAC/SoD, accounting and operational guardrails, novated packaging lifecycle, legacy migration and spoofing/entity-boundary protection.
- `entry-erp-leases.test.js` (1 / 18): ERP shell extraction, isolated database, migration and Entry DB write isolation.
- `novated-lease.test.js` (6 / 52): legacy novated-lease engine calculations, schedules, tax, GST/pool reconciliation, service persistence and audit diffs.
- `novated-midterm-onboarding.test.js` (2 / 15): mid-term onboarding residual calculations and Books opening-balance/reversal behavior.
- `canonical-lease-consolidation.test.js` (3 / 26): canonical module registration/compatibility and legacy novated database migration.

### 11.2 Shared novated migrator, distinct legacy database origins

Both `canonical-lease-consolidation.test.js` and `entry-leasing-module.test.js` import and call the same `migrateLegacyNovatedToLeasing` helper from `apps/leasing/migrate-novated.js`, but their source databases are different. The canonical consolidation test uses `openLeaseDatabase()` from `apps/leases/db.js` (the old dedicated Lease module database); the module test uses `createDatabase()` from `src/models/ledger/db.js` (the original Books database, which installs the legacy novated schema through `ensureNovatedLeaseSchema`). Both legacy origins contain the old novated tables, but they represent separate real migration entry points. The repeated idempotence checks are therefore not sufficient evidence of duplicate coverage.

However, the assertions are not wholly interchangeable:
- The canonical consolidation test proves module registration/compatibility and a basic legacy-to-canonical database migration.
- The module test verifies the richer NOVATED arrangement mapping, including schedule/transaction counts and migrated deed details.

**Decision: retain both migration tests.** They exercise the same migrator from two different legacy database origins. The module test additionally verifies schedules, transactions, residual value and pool-balance mapping; the canonical test verifies the separate legacy app database path, role and migration marker. Do not consolidate their fixtures or remove either idempotence check unless a future migration architecture explicitly retires one source database.

The older `novated-lease.test.js` uses the legacy `src/models/finance/novated-lease.js` engine, while the newer module tests exercise `apps/leasing`. Similar novated business terms therefore span different implementations and should be treated as legacy compatibility coverage until the retirement boundary is confirmed.

### 11.3 Loan suites

- `loan-remediation-tier1.test.js` (4 / 39): revolving facility headroom, syndicate splits, commitment fees, current/non-current reclassification, covenant breach, modification/extinguishment and disclosure.
- `loan-remediation-tier2-kestrel.test.js` (2 / 25): covenants, hedge sensitivity, collateral, FX/intercompany elimination and operational refinance/reset/period-end tools.
- `loan-interest-audit-engine.test.js` (3 / 14): micro-cent daily accrual, statement variance classification and counterfactual repayment simulation.
- `loan-outbox-reconciliation.test.js` (2 / 16): loan interest event dispatch, producer ownership rejection, dead-letter/retry and control reconciliation.

The loan tests span calculations, facility accounting, operational tools and Books integration. There is no demonstrated duplicate suite in this sample. The interest-accrual edge case in `accounting-math-and-immutability.test.js` is a focused cross-module precision regression, not a replacement for the Loan engine/audit scenarios.

### 11.4 Action

Retain the two novated migration tests because they cover separate legacy source database origins, despite sharing the migrator. Do not combine Tier 1/Tier 2 or Lease/Loan suites merely because they share accounting standards or historical remediation naming.


## 12. Deeper content review — Core, onboarding, integrations and retirement

### 12.1 Core bounded-domain tests

The Core suites are mostly intentionally split by service boundary:

| File | Observed scope | Review conclusion |
|---|---|---|
| `core-api-integration.test.js` | 1 test / 25 assertions; six Core specification acceptance paths over the HTTP API. | Core HTTP integration. |
| `core-db-schema.test.js` | 1 / 4; bounded-domain schema, user_version and append-only audit triggers. | Schema contract. |
| `core-governance.test.js` | 1 / 8; multi-user SoD, sole-trader self-attestation and personal-book governance. | Governance service. |
| `core-idempotency.test.js` | 1 / 7; replay matching payloads, reject mismatches. | Idempotency service. |
| `core-parties.test.js` | 1 / 8; one canonical party with multiple roles and verified payment rail. | Party master. |
| `core-reference-data.test.js` | 1 / 13; evidence provenance, exact FX conversion and research-to-verified lifecycle. | Reference/evidence service. |
| `core-audit.test.js` | 1 / 5; SHA-256 audit chain append and verification. | Core audit service. |
| `core-onboarding-discovery.test.js` | 3 / 24; frequency normalization, sinking-fund reserve math, dual-profile question packs and discovery state transitions. | Onboarding discovery service. |
| `core-onboarding-sufficiency.test.js` | 2 / 21; staging ingestion, calibration, sufficiency gate and business owner-drawings. | Onboarding readiness service. |
| `core-onboarding-cutover.test.js` | 1 / 19; atomic cutover, known-gaps override, opening journal, refinement queue and linked true-up. | Onboarding cutover service. |

The Core tests share the same database/service family but assert different bounded-domain invariants. Their separation is a useful architecture signal, not needless fragmentation.

### 12.2 Onboarding overlap: same lifecycle, different enforcement layer

Three tests touch cutover:

- `core-onboarding-cutover.test.js` tests the Core onboarding service's atomic cutover and linked Books true-up.
- `cutover-controls.test.js` tests Books cutover authority: verified opening balances, provisional loan/lease treatment, explicit override permission, reason and audit.
- `layer1-dual-ui-onboarding-integration.test.js` exercises the HTTP journey from UI preferences through discovery, staging, cutover and a real Books journal.

They overlap in lifecycle vocabulary but not in the same implementation boundary. Keep all three. The invariant matrix should link their shared lifecycle while naming the different guarantees.

### 12.3 Cross-module integration tests

The four `layerN-*-integration.test.js` files are each one deliberately broad end-to-end scenario:

- Layer 1: dual UI, Core onboarding and Books opening/true-up.
- Layer 2: Treasury offset feed, Loan interest audit and Books outbox/control reconciliation.
- Layer 3: Payables, Books, Payroll, Stock and Tax.
- Layer 4: Projects, Investments, Assets and Books.

These are cross-module acceptance paths. They should not replace module-local tests. Issue #135 remains the place to strengthen missing intermediate business-transition assertions inside these paths; consolidation must not reduce their end-to-end assertions.

The separate `integrations.test.js` covers service-token identities, scopes, revocation, expiry and audit attribution. `integration-observability.test.js` covers cross-service correlation, external-reference reconciliation and operational metrics. These are platform integration contracts, not duplicates of the four business-domain journeys.

### 12.4 Legacy operational retirement: same lifecycle, different stage guarantees

- `legacy-operational-retirement.test.js` tests RFC 8594 deprecation headers and write-freeze behavior for legacy route prefixes.
- `legacy-operational-retirement-stage4.test.js` tests SHA-256 archive export, drop preconditions, dry-run, transactional table removal and the final `disableRoutes` 410 guard.
- `legacy-retirement-readiness.test.js` tests the parity inspector's readiness decision with empty and non-empty legacy tables.

The Stage 4 test invokes the same guard factory but configures the final route-disable mode and expects the final retirement response; the earlier test covers deprecation and write-freeze modes. This is not an exact duplicate. Keep the stages separate because they represent separate operational safety gates.

### 12.5 Tax, BAS and FX: conceptual overlap versus implementation overlap

The tax/BAS tests share concepts but use different engines and persistence models:

- `bas-snapshots-and-cash-gst.test.js` exercises the ledger-backed `bas-snapshots.js` worksheet/persistence adapter, which calls the shared `cash-gst-engine.js` calculation and snapshot primitives; it tests worksheet generation, immutable SHA-256 lodged snapshots and append-only persisted adjustments.
- `cash-gst-and-bas-adjustments.test.js` uses `cash-gst-engine.js` to test payment-date allocation across periods, partial-payment cent conservation, mixed taxable/GST-free allocations, refunds/bad debt and post-lodgement adjustments.
- `tax-presets-vectors.test.js` tests jurisdiction presets, effective-date vectors, rounding and reversal.
- `tax-redraw-workpaper.test.js` tests loan redraw classification and locked-period workpaper behavior.
- `tax-deductible-giving.test.js` tests DGR donations, refunds, receipts and reporting.

The BAS tests share the same underlying `cash-gst-engine.js` primitives, but exercise different layers: the focused test validates pure calculation/allocation and snapshot primitives, while the ledger-backed test validates the Books worksheet/persistence adapter and durable adjustment records. This is a real assertion-overlap candidate at the snapshot/hash/adjustment primitive level, but the wrapper test must retain proof of persisted ledger-facing behavior. Compare exact assertions before deciding whether any primitive-level assertion can be removed; do not merge the suites wholesale.

FX is similarly layered: `fx-phase1.test.js` covers money parsing, BigInt rounding, rate service and HTTP/RBAC; `fx-revaluation-and-consolidation.test.js` covers realized/unrealized FX and multi-entity eliminations; `journal-line-transaction-currency.test.js` covers persisted transaction-currency provenance. These are complementary layers.

### 12.6 Other reviewed boundaries

- Treasury: statement import and immutable evidence, value-dated balances/virtual savings buckets, outbox dispatch and service-token attribution are separate.
- Security: API token/idempotency, authentication/password policy, CSP, parser/path safety, SSRF and initial setup are distinct threat surfaces. The historical phase bundles are candidates for clearer names and invariant links, not presumed duplicates.
- UI: workbench/a11y shell checks, UI-profile authorization separation, responsive layout and tutorial behavior cover different surfaces. Several are source/markup assertions; they should be identified as such in the matrix and complemented by browser behavior where meaningful.
- Commercial lifecycle, posting-rule presets, control-account enforcement and command/event boundaries are distinct accounting/authorization invariants, even where they all reject invalid postings.

## 13. Consolidation decisions after this pass

| Candidate | Evidence | Decision |
|---|---|---|
| Novated Lease migration setup | Two suites call the same migrator, but one reads the legacy `apps/leases` database and the other reads the legacy Books database with the same old novated schema installed by `ensureNovatedLeaseSchema`. | **Keep both tests.** They prove two supported migration origins, not duplicate fixtures. |
| `ledger.test.js` | Very large cross-domain legacy suite. | **Plan staged extraction**, not deletion. First map test bodies to current module ownership and legacy support status. |
| BAS snapshot behavior | Similar lodged-snapshot immutability/adjustment concepts but different legacy/new tax engines. | **Do not merge yet.** Resolve engine ownership/migration first. |
| Core onboarding/cutover | Same lifecycle but Core service, Books control and full HTTP journey boundaries. | **Keep separate.** Cross-link in invariant matrix. |
| Layer 1–4 integration | Broad end-to-end business journeys plus module-local suites. | **Keep separate.** Use to identify cross-module transition gaps (#135). |
| Legacy retirement | Deprecation, write-freeze, archive/drop, final route retirement and readiness checks. | **Keep separate.** Different irreversible lifecycle gates. |
| RBAC and tracing clusters | Similar terms but different enforcement/storage/client layers. | **Keep separate.** Improve naming and invariant mapping. |

No test or assertion has been removed, moved or weakened in this review.

## 14. Remaining review work

This is still not a complete assertion-level audit of all 138 Node files. The next pass should cover the remaining domain and platform suites, then validate every row of the invariant matrix against the actual source enforcement point. Only after that should we implement the small novated migration fixture consolidation and begin staged `ledger.test.js` extraction.


## 15. Invariant matrix

The first working invariant-to-test map is now maintained separately at `devdocs/testing/test-invariant-matrix.md`. It maps reviewed accounting, security, Core/onboarding, integration, specialist-module, UI and diagnostics invariants to their current test evidence and enforcement boundaries.

The matrix is explicitly provisional. Rows distinguish reviewed test evidence from source-level enforcement verification still required. It is not a coverage percentage claim and must be completed against all 138 test files before any broad test removal or global coverage gate is considered.


## 16. Deeper content review — platform contracts, parsers, reporting and specialist modules

### 16.1 Platform and architecture contracts

| File | Observed scope | Review conclusion |
|---|---|---|
| `audit-chain-and-export.test.js` | 2 tests / 11 assertion calls; ledger audit-chain sealing/tamper detection and auditor export bundle/hash. | Ledger audit/reporting path; distinct from Core and Catalog audit stores. |
| `catalog-audit-events.test.js` | 5 tests / 24; append-only hash chain, request context/redaction, cursor search, tamper detection and transaction participation. | Catalog audit store. |
| `catalog-database-inventory.test.js` | 12 tests / 108; scoped read tokens, transactional audit rollback, enabled/provisioned state, inventory filters, HTTP authorization, archive/tutorial representation, audit export and migration. | Catalog inventory/admin API and structured audit integration. |
| `readiness.test.js` | 1 / 23; multi-database ready/degraded/unready states, system targeting and safe diagnostics. | Runtime readiness API. |
| `runtime.test.js` | 8 / 63; production config validation, readiness, graceful shutdown, health endpoints and cleanup timeouts. | Runtime lifecycle/config. |
| `openapi-contract.test.js` | 1 / 20; OpenAPI 3.1 schema and served contract plus API integration. | API contract. |
| `module-registry.test.js` | 3 / 23; canonical aliases, rejection of unknown/ambiguous IDs and third-party integration identities. | Registry identity contract. |
| `module-architecture.test.js` | 1 / 9; external module registration, sample POS posting and preservation of history on disable. | Extension lifecycle integration. |
| `domain-ownership-boundaries.test.js` | 5 / 42; canonical owner, read/write authority and Books/satellite placement criteria. | Architecture/source-level contract. |
| `docs-lifecycle-governance.test.js` | 3 / 14; authoritative roadmap links and plan metadata/supersession validity. | Repository documentation governance, not product runtime. |
| `compatibility-matrix-drift.test.js` | 1 / 10; compatibility matrix, OpenAPI, Books docs and live schema version drift. | Cross-artifact compatibility contract. |
| `versioning-compatibility.test.js` | 2 / 24; multi-database forward migration, pre-migration backup, dry run and version guards. | Schema lifecycle/restore boundary. |

These audit suites have a shared hash-chain concept but different authoritative stores and transaction owners (ledger, Core and Catalog). Do not combine their test fixtures or infer that one chain implementation proves the others. A future shared hash primitive could be considered only after the production storage contracts and failure semantics are compared.

### 16.2 CSV and bank statement parsing

- `shared-csv.test.js` tests the reusable `packages/shared-csv` tokenizer: quoted delimiters, escaped quotes, embedded newlines and physical line ranges, BOM/CRLF, malformed quotes, NUL bytes and input-size limits.
- `statement-parsers-and-fingerprinting.test.js` tests QIF and SWIFT MT940 parsing, deterministic overlap fingerprints and a Books reconciliation CSV with quoted multiline narration.
- `treasury-statement-import.test.js` tests the Treasury-specific CSV import and reconciliation/evidence lifecycle.

These are layered parser responsibilities, but a potential migration/convergence opportunity exists: confirm whether the Books reconciliation CSV parser uses the shared tokenizer or retains its own CSV parsing logic. If it duplicates tokenization, route it through the shared package while retaining Books-specific parsing/fingerprinting assertions. Do not remove the QIF/MT940 or Treasury evidence tests.

### 16.3 Reporting and shared dimensions

- `gaap-reporting-spec.test.js` uses independently calculated fixture totals to verify trial balance, income statement and reporting across accruals, reversals and period boundaries.
- `books-reporting-extensions.test.js` covers dimensional P&L/balance-sheet filtering, direct cash-flow reconciliation and multi-scenario budgets.
- `shared-dimensions.test.js` exercises project/location/external references through the HTTP API, dimensional reporting and historical interpretability after archival.
- `expense-business-metadata.test.js` covers optional merchant/business normalization, suggestions and aggregation.

These overlap in reporting outputs only at a broad level. GAAP fixture correctness, dimensional filtering and shared-dimension lifecycle are separate guarantees.

### 16.4 Specialist modules and legacy accounting paths

- Investments: `investment-precision-boundary.test.js` tests BigInt parsing/rounding, fractional-share FX posting, multi-lot proceeds and portfolio tie-out; `investments-stage1-mvp.test.js` tests the module-local FIFO buy/partial-sell flow; `tieout-and-investments-accounting.test.js` exercises the older ledger-integrated investments path. Similar FIFO and cost-basis terms span different code paths; verify supported legacy status before consolidation.
- Commercial: `issue-27-commercial-lifecycle.test.js` covers Sales and Purchase lifecycles through partial delivery/receipt, GL invoice, credit note and three-way match; `commercial-rbac-and-accounting.test.js` covers endpoint role gates and delivered-quantity invoice/credit-note accounting. These are service lifecycle versus security/accounting checks.
- Stock: `issue-28-multi-location-inventory.test.js` covers UoM, inter-location transfer, landed cost, adjustments and reorder alerts; `stock-consumables-engine.test.js` covers consumable micro-cent conversion and alerts; `contracts-manifests-transactions.test.js` adds negative stock value and largest-remainder landed-cost assertions. There is domain overlap around landed-cost allocation; compare implementations and ensure the test remains attached to the authoritative Stock engine.
- Projects: `issue-29-projects-profitability-forecast.test.js` covers quotes, billable time, WIP and profitability HTTP reports; `projects-wbs-job-costing.test.js` covers CapEx/OpEx gates, WIP and EVM calculations. These are workflow/report API versus project-accounting engine tests.
- Assets: `assets-register-depreciation.test.js` covers exact-cent depreciation and disposal; `contracts-manifests-transactions.test.js` checks atomic ASSET_DISPOSED event emission. Both are needed for module calculation and event integration.
- Payroll/Payables: `payroll-gross-to-net.test.js` covers payroll calculations/state gates; `payables-p2p-matching.test.js` covers supplier normalization, duplicate invoice prevention, discount math, three-way match and payment SoD. No duplicate suite established.
- Novated schedules: `novated-schedule-fixes.test.js` covers audited schedule create/edit/delete and UI representation. Keep distinct from the migration and accounting engine tests.

### 16.5 Review caution

The remaining specialist tests include some older issue-numbered and phase-numbered suites. Their names describe when they were introduced, not necessarily their current architectural owner. Any future file move should follow the imported implementation and runtime path, not the historical issue title.


## 17. Final platform and specialist checks from this pass

Additional files reviewed after the preceding section:

- `leasing-accounting-profiles.test.js` (3 tests / 18 assertion calls): supported/deferred lease structures, estimated residual safeguards and jurisdiction/effective-date exemption thresholds.
- `leasing-remediation-phase6-kestrel.test.js` (2 / 23): Kestrel lease scenario, deferred tax, batch period-end and operational tools. Complements Tier 1/Tier 2 accounting tests.
- `loan-audit.test.js` (7 / 48): offset ratio, cap behavior, effective-date rates, leap-year day count, business-day cutoff, variance classification and persisted loan schedule/service. The later interest-audit engine suite covers a different engine/API generation; check supported status before consolidation.
- `receivables-ui.test.js` (3 / 34): invoice/credit memo composer contracts and browser client idempotency-key retention. Separate from workbench markup and service lifecycle tests.
- Tutorial tests for account lockout, Admin Duty password confirmation and spotlight selectors each cover a distinct tutorial control/security/selector behavior.
- `entry-erp-satellite-apps.test.js` (3 / 70): isolated satellite databases, lossless migration, financial authority, app entitlements and Catalog Admin module governance.
- `entry-erp-leases.test.js` (1 / 18): Leasing shell extraction, isolated database, lossless migration and Entry DB write isolation. It overlaps migration vocabulary with the canonical migration tests but exercises ERP shell/database isolation.
- `issue-28-multi-location-inventory.test.js` (1 / 16): Stock UoM, value-neutral transfers, landed cost, reasoned adjustments and reorder alerts.

### Confirmed parser integration

The Books reconciliation CSV path already imports and uses `packages/shared-csv/index.js` (`parseCsvRecords`). The statement-parser suite's line-based parsing is for QIF/MT940; it is not a duplicate CSV tokenizer. Therefore no parser consolidation is currently indicated here. Retain both the shared tokenizer unit tests and the Books reconciliation parser/fingerprinting tests.

### Updated BAS overlap conclusion

The BAS implementation review corrected an earlier provisional assumption: `bas-snapshots.js` imports `computeGstTaxPoints`, `createLodgedBasSnapshot` and `recordPostLodgementAdjustment` from `cash-gst-engine.js`. The two BAS test files therefore share the same underlying primitives. Their distinction is pure engine behavior versus the ledger-backed worksheet and persistence adapter. This is a more precise consolidation target than a legacy-versus-new-engine migration: retain adapter-level persistence assertions and compare repeated primitive assertions individually.



## 18. CI diagnostic improvement submitted

The per-file diagnostic script and CI workflow now include a proposed measurement improvement in PR #245:

- Each isolated test file records elapsed milliseconds, status and exit code.
- A machine-readable `summary.tsv` and a longest-first `summary-sorted.tsv` are produced.
- Logs are removed after a completely successful isolated run, but retained when any test fails or times out.
- CI uploads the summary and retained logs as `isolated-test-diagnostics` for 14 days.
- `devdocs/developer-quality-and-diagnostics.md` is updated in the same PR.

The existing focused outbox/Receivables runs, per-file isolation stage and full `npm test` run are unchanged. No execution group has been removed. We will use several successful CI runs to establish per-file runtime distributions and then decide whether the focused duplicate executions provide enough early diagnostic value to justify their cost.


## 19. Staged extraction plan for `ledger.test.js`

A full title/import scan confirms that `ledger.test.js` contains **56 top-level tests across 6,689 lines**. It imports the ledger, auth/audit, Express app, reports, reconciliation, budgets, recurring entries, periods, Assets, Payables, Receivables, approvals, Inventory, Payroll, Tax, tutorials, Catalog, OCR and time helpers. This is not one cohesive test suite.

The extraction should preserve test bodies and assertions verbatim initially. The following is a proposed sequence based on current top-level test line ranges (line numbers are from the reviewed main revision and will shift as earlier tests move):

| Slice | Current test range | Proposed destination | Reason / guardrail |
|---|---|---|---|
| A. Ledger core and database lifecycle | Lines 64–663; tests 1–9 | `ledger-core-and-database.test.js` | Money parsing, opening balances, account lifecycle, journal balance/void, multi-system isolation and v1 migration. Keep database migration coverage explicit. |
| B. Authentication, users and preferences | Lines 664–1690; tests 10–20 | `ledger-auth-and-user-settings.test.js` (or two files if setup differs) | Authentication, admin user management, timezone, regional settings, inherited preferences, self-service and audit. Preserve password redaction and actor attribution. |
| C. Periods and legacy RBAC | Lines 1691–2110; tests 21–22 | `ledger-periods-and-legacy-rbac.test.js` | Period close and older role/SoD implementation. Keep separate from current ERP module RBAC suites because they exercise the legacy Books auth model. |
| D. Account registers, expenses, attachments and OCR | Lines 2111–2821; tests 23–28 | `ledger-register-expenses-and-receipts.test.js` | Account register, itemized expenses, hierarchy, attachment safety and OCR. Preserve real PDF OCR test and its system dependency. |
| E. Legacy operational phases | Lines 2822–4994; tests 29–38 | Several domain suites: `legacy-ledger-taxonomy.test.js`, `legacy-ledger-reporting.test.js`, `legacy-ledger-reconciliation.test.js`, `legacy-ledger-budgets-periods-assets.test.js`, `legacy-ledger-payables-receivables.test.js`, `legacy-ledger-inventory-payroll.test.js` | The Phase 1–10 scenarios exercise `src/models/operations/*` and the older ledger-integrated model. Do not delete because newer `apps/*` modules have similar business names; first establish the supported legacy read/migration boundary and retirement acceptance. |
| F. User system access and tutorial flows | Lines 4995–5221; tests 39–40 | `legacy-system-access.test.js` and `tutorial-curriculum.test.js` | Keep user/system selection distinct from tutorial curriculum. |
| G. Catalog migration, backup, restore and deployment | Lines 5222–5325 and 5644–5722 and 6177–6674; tests 41, 43, 49, 52–55 | `catalog-lifecycle-and-deployment.test.js` | Database-per-system migration, Catalog admin, backup/restore, tutorial reset, environments, signed change packages and provisioning pipeline. Preserve rollback, archive and real-system safety checks. |
| H. Legacy tax engine and reporting | Lines 5326–5643; test 42 | `legacy-tax-engine.test.js` | Australian GST/BAS, UK VAT, US sales tax and settlement in the old ledger model. Compare with modern tax module tests without assuming same implementation. |
| I. Tutorial DSL, theme and accessibility | Lines 5723–6176 and 6320–6366 and 6675–end; tests 44–48, 50–51, 56 | `tutorial-dsl-and-ui.test.js`, `legacy-ui-accessibility.test.js`, `catalog-audit-attribution.test.js` | Keep tutorial DSL, UI preferences/accessibility, dual-duty audit and multi-tutorial discovery in focused suites. Avoid coupling browser/source checks to ledger model tests. |

### Extraction controls

1. Before moving any block, record the exact test title, source imports, fixture setup/teardown, environment assumptions and all assertions.
2. Extract one slice per PR. Initially move test bodies unchanged; only adjust imports and shared fixture wiring.
3. Run the extracted file independently and the full suite. Compare assertion counts and test names before/after.
4. If fixture duplication becomes obvious, extract a helper only after the test bodies are independently runnable. Do not build a large generic test harness.
5. Preserve historical/legacy tests until the associated API/database retirement criteria are satisfied and migration paths are covered.
6. Keep browser acceptance separate from source/markup tests and Node service tests.
7. Update this inventory and the invariant matrix in each extraction PR.

**Extraction status:** no slice is approved for extraction yet. The earlier Slice F suggestion was premature: test 39 is the legacy multi-ledger Books access model, while test 40 is one service-level tutorial journey among several tutorial test layers. PR #246 is parked as a draft candidate only. Complete the target architecture and assertion/fixture comparison before selecting the first extraction.


## 20. First measured CI runtime baseline

The first completed run with the timing instrumentation is [CI run 50562238770](https://github.com/chrissherlock/entry/actions/runs/50562238770). It completed successfully:

- 138/138 isolated Node test files passed.
- The complete `npm test` suite passed.
- Playwright browser acceptance passed.
- The `isolated-test-diagnostics` artifact uploaded successfully.

**Per-file wall-clock measurements from the four-way isolated stage:**

| Measure | Result |
|---|---:|
| Median | 486.5 ms |
| Mean | 1,218.6 ms |
| 95th percentile (linear interpolation) | 3,479 ms |
| Slowest file | `ledger.test.js` — 27,250 ms |

The next slowest files were `request-tracing-auth.test.js` (8,975 ms), `receivables-http.test.js` (5,635 ms), `receivables-tenant-lifecycle.test.js` (4,910 ms) and `catalog-database-inventory.test.js` (4,527 ms).

These are single-run timings under concurrent CI load and include Node process startup. They are a first baseline, not stable performance budgets. Repeat the measurement across several CI runs before changing test execution groups. The focused outbox/Receivables checks and the final full-suite run remain unchanged.


## 21. Complete first-pass source-to-invariant mapping

The companion [test-invariant-matrix.md](test-invariant-matrix.md) now references **all 138 Node test files** and the four Playwright/browser support files. It includes source-to-test mappings and overlap/gap notes across:
- Books/accounting, tax, BAS, FX, reporting, audit and transaction currency;
- Payables, Receivables, Payroll, Stock, Projects, Assets, Treasury, Investments, Loans and Leasing;
- RBAC/SoD, service identity, request tracing, shared outbox and command/event authority;
- Core, Catalog, multi-DB lifecycle, module registry/ownership, compatibility and legacy retirement;
- UI profile, tutorial, frontend source contracts and Playwright acceptance.

This is a complete filename-to-invariant first pass, not a completed assertion-level audit. The next pass is to compare exact repeated assertions and fixtures, verify all high-risk invariants against the production guard they are intended to protect, and standardize test ownership/execution metadata. No test has been moved or deleted as part of this audit.

### Findings recorded so far

- PR #246 remains parked. The two proposed test moves are byte-for-byte preserved, but the split is not approved.
- Ten test files contain substantially repeated ephemeral HTTP server startup helpers with two common implementation variants. This is a genuine fixture-consolidation candidate; standardize the helper contract before migrating them.
- Legacy Books Phase 7 fixed-asset tests assert same-period depreciation replay is a no-op. The extracted Assets module appears to create a second run and outbox event on an identical request. This is tracked as [#247](https://github.com/chrissherlock/entry/issues/247).
- Similar business workflows across legacy Books and satellite modules are not assumed to be duplicates: their persistence, authority, event and migration boundaries differ.
- The first CI run with timing diagnostics completed in 119 seconds overall. This is not enough evidence to justify test-suite splitting for performance; prioritize ownership and failure localization.

- Loan's public generic outbox enqueue route appears to allow ordinary module operators to create caller-selected trusted events; this is tracked as [#248](https://github.com/chrissherlock/entry/issues/248). The related Payables/Loan producer conformance and Payroll lifecycle gaps are cross-referenced to #129 and #131 rather than duplicated.

## 22. File-level ownership and execution registry

The table below assigns a provisional primary owner and layer to every Node test file. Detailed invariant and production-source mapping is in the referenced matrix section. “Mixed” is deliberate where a file spans multiple layers; do not infer a single test type from its filename.

| File | Primary owner | Primary layer | Purpose / detailed mapping | Execution group |
|---|---|---|---|---|
| `accounting-commands.test.js` | Books core | Mixed service / DB integration | accounting commands; see matrix §1 | Node PR: isolated + full npm test |
| `accounting-correctness-suite.test.js` | Books core | Mixed service / DB integration | accounting correctness suite; see matrix §1 | Node PR: isolated + full npm test |
| `accounting-integrity.test.js` | Books core | Mixed service / DB integration | accounting integrity; see matrix §1 | Node PR: isolated + full npm test |
| `accounting-math-and-immutability.test.js` | Books core | Mixed service / DB integration | accounting math and immutability; see matrix §1 | Node PR: isolated + full npm test |
| `api-client-tracing.test.js` | Shared diagnostics | Tracing middleware / client / DB | api client tracing; see matrix §6 | Node PR: isolated + full npm test |
| `api-v1-hardening.test.js` | Shared security / ERP | HTTP security / policy | api v1 hardening; see matrix §2 | Node PR: isolated + full npm test |
| `assets-register-depreciation.test.js` | Entry.Assets | Module service / DB | assets register depreciation; see matrix §5 | Node PR: isolated + full npm test |
| `audit-chain-and-export.test.js` | Books core | Mixed service / DB integration | audit chain and export; see matrix §14 | Node PR: isolated + full npm test |
| `auth-hardening.test.js` | Shared security / ERP | HTTP security / policy | auth hardening; see matrix §2 | Node PR: isolated + full npm test |
| `bank-rules-and-transfers.test.js` | Books core | Mixed service / DB integration | bank rules and transfers; see matrix §9 | Node PR: isolated + full npm test |
| `bas-snapshots-and-cash-gst.test.js` | Books Finance / Tax | Mixed service / DB integration | bas snapshots and cash gst; see matrix §5 | Node PR: isolated + full npm test |
| `book-context-vs-ui-profile.test.js` | UI / tutorials | UI source / VM contract | book context vs ui profile; see matrix §6 | Node PR: isolated + full npm test |
| `books-period-lock-code.test.js` | Books core | Mixed service / DB integration | books period lock code; see matrix §14 | Node PR: isolated + full npm test |
| `books-reporting-extensions.test.js` | Books core | Mixed service / DB integration | books reporting extensions; see matrix §1 | Node PR: isolated + full npm test |
| `canonical-lease-consolidation.test.js` | Entry.Lease | Mixed service / DB integration | canonical lease consolidation; see matrix §4 | Node PR: isolated + full npm test |
| `cash-gst-and-bas-adjustments.test.js` | Books Finance / Tax | Unit / service calculation | cash gst and bas adjustments; see matrix §5 | Node PR: isolated + full npm test |
| `catalog-audit-events.test.js` | Catalog | Mixed service / DB integration | catalog audit events; see matrix §2 | Node PR: isolated + full npm test |
| `catalog-database-inventory.test.js` | Catalog | HTTP / API integration | catalog database inventory; see matrix §2 | Node PR: isolated + full npm test |
| `command-vs-event-boundary.test.js` | Shared platform / mixed | Mixed service / DB integration | command vs event boundary; see matrix §1 | Node PR: isolated + full npm test |
| `commercial-leasing-workflow.test.js` | Entry.Lease | Module service / DB | commercial leasing workflow; see matrix §5 | Node PR: isolated + full npm test |
| `commercial-rbac-and-accounting.test.js` | Books Commercial | Mixed service / DB integration | commercial rbac and accounting; see matrix §2 | Node PR: isolated + full npm test |
| `compatibility-matrix-drift.test.js` | Shared architecture / contracts | Architecture / contract | compatibility matrix drift; see matrix §12 | Node PR: isolated + full npm test |
| `contracts-manifests-transactions.test.js` | Shared architecture / contracts | Architecture / contract | contracts manifests transactions; see matrix §12 | Node PR: isolated + full npm test |
| `control-account-enforcement.test.js` | Books core | Mixed service / DB integration | control account enforcement; see matrix §1 | Node PR: isolated + full npm test |
| `core-api-integration.test.js` | Entry.Core | HTTP / API integration | core api integration; see matrix §13 | Node PR: isolated + full npm test |
| `core-audit.test.js` | Entry.Core | Core service / DB | core audit; see matrix §2 | Node PR: isolated + full npm test |
| `core-db-schema.test.js` | Entry.Core | Core service / DB | core db schema; see matrix §3 | Node PR: isolated + full npm test |
| `core-governance.test.js` | Entry.Core | Core service / DB | core governance; see matrix §13 | Node PR: isolated + full npm test |
| `core-idempotency.test.js` | Entry.Core | Core service / DB | core idempotency; see matrix §3 | Node PR: isolated + full npm test |
| `core-onboarding-cutover.test.js` | Entry.Core | Core service / DB | core onboarding cutover; see matrix §3 | Node PR: isolated + full npm test |
| `core-onboarding-discovery.test.js` | Entry.Core | Core service / DB | core onboarding discovery; see matrix §3 | Node PR: isolated + full npm test |
| `core-onboarding-sufficiency.test.js` | Entry.Core | Core service / DB | core onboarding sufficiency; see matrix §3 | Node PR: isolated + full npm test |
| `core-parties.test.js` | Entry.Core | Core service / DB | core parties; see matrix §3 | Node PR: isolated + full npm test |
| `core-reference-data.test.js` | Entry.Core | Core service / DB | core reference data; see matrix §3 | Node PR: isolated + full npm test |
| `csp-hardening.test.js` | Shared security / ERP | HTTP security / policy | csp hardening; see matrix §2 | Node PR: isolated + full npm test |
| `cutover-controls.test.js` | Entry.Core | Mixed service / DB integration | cutover controls; see matrix §3 | Node PR: isolated + full npm test |
| `discovery-onboarding-wizard-rbac.test.js` | Entry.Core / ERP | HTTP security / policy | discovery onboarding wizard rbac; see matrix §12 | Node PR: isolated + full npm test |
| `docs-lifecycle-governance.test.js` | Shared architecture / contracts | Architecture / contract | docs lifecycle governance; see matrix §13 | Node PR: isolated + full npm test |
| `domain-ownership-boundaries.test.js` | Shared architecture / contracts | Architecture / contract | domain ownership boundaries; see matrix §13 | Node PR: isolated + full npm test |
| `dual-ui-profile.test.js` | UI / tutorials | UI source / VM contract | dual ui profile; see matrix §6 | Node PR: isolated + full npm test |
| `entry-erp-leases.test.js` | Catalog + Entry.Lease | Multi-DB / HTTP integration | entry erp leases; see matrix §14 | Node PR: isolated + full npm test |
| `entry-erp-satellite-apps.test.js` | Catalog + satellite modules | Multi-DB / HTTP integration | entry erp satellite apps; see matrix §9 | Node PR: isolated + full npm test |
| `entry-leasing-module.test.js` | Entry.Lease | Mixed service / DB integration | entry leasing module; see matrix §4 | Node PR: isolated + full npm test |
| `erp-guid-and-sod-architecture.test.js` | Shared security / ERP | HTTP security / policy | erp guid and sod architecture; see matrix §2 | Node PR: isolated + full npm test |
| `expense-business-metadata.test.js` | Shared platform / mixed | HTTP / API integration | expense business metadata; see matrix §10 | Node PR: isolated + full npm test |
| `file-parser-hardening.test.js` | Shared parser / security | Architecture / contract | file parser hardening; see matrix §2 | Node PR: isolated + full npm test |
| `frontend-shell-workbenches-a11y.test.js` | UI / tutorials | UI source / VM contract | frontend shell workbenches a11y; see matrix §6 | Node PR: isolated + full npm test |
| `fx-phase1.test.js` | Books Finance / FX | Unit / service calculation | fx phase1; see matrix §1 | Node PR: isolated + full npm test |
| `fx-revaluation-and-consolidation.test.js` | Books Finance / FX | Mixed service / DB integration | fx revaluation and consolidation; see matrix §5 | Node PR: isolated + full npm test |
| `gaap-reporting-spec.test.js` | Books core | Mixed service / DB integration | gaap reporting spec; see matrix §10 | Node PR: isolated + full npm test |
| `integration-observability.test.js` | Shared diagnostics | Tracing middleware / client / DB | integration observability; see matrix §4 | Node PR: isolated + full npm test |
| `integrations.test.js` | Shared architecture / contracts | Mixed service / DB integration | integrations; see matrix §2 | Node PR: isolated + full npm test |
| `investment-precision-boundary.test.js` | Entry.Investments + Books | Unit / service calculation | investment precision boundary; see matrix §10 | Node PR: isolated + full npm test |
| `investments-stage1-mvp.test.js` | Entry.Investments + Books | Module service / DB | investments stage1 mvp; see matrix §5 | Node PR: isolated + full npm test |
| `issue-27-commercial-lifecycle.test.js` | Books Commercial | Mixed service / DB integration | issue 27 commercial lifecycle; see matrix §14 | Node PR: isolated + full npm test |
| `issue-28-multi-location-inventory.test.js` | Entry.Stock | Mixed service / DB integration | issue 28 multi location inventory; see matrix §9 | Node PR: isolated + full npm test |
| `issue-29-projects-profitability-forecast.test.js` | Entry.Projects + Books | Mixed service / DB integration | issue 29 projects profitability forecast; see matrix §9 | Node PR: isolated + full npm test |
| `journal-line-transaction-currency.test.js` | Books core | Mixed service / DB integration | journal line transaction currency; see matrix §1 | Node PR: isolated + full npm test |
| `layer1-dual-ui-onboarding-integration.test.js` | Cross-module | Cross-module HTTP / outbox integration | layer1 dual ui onboarding integration; see matrix §3 | Node PR: isolated + full npm test |
| `layer2-treasury-loan-lease-integration.test.js` | Cross-module | Cross-module HTTP / outbox integration | layer2 treasury loan lease integration; see matrix §4 | Node PR: isolated + full npm test |
| `layer3-commercial-payroll-stock-tax-integration.test.js` | Cross-module | Cross-module HTTP / outbox integration | layer3 commercial payroll stock tax integration; see matrix §4 | Node PR: isolated + full npm test |
| `layer4-projects-investments-assets-integration.test.js` | Cross-module | Cross-module HTTP / outbox integration | layer4 projects investments assets integration; see matrix §4 | Node PR: isolated + full npm test |
| `leasing-accounting-profiles.test.js` | Entry.Lease | Mixed service / DB integration | leasing accounting profiles; see matrix §14 | Node PR: isolated + full npm test |
| `leasing-remediation-phase6-kestrel.test.js` | Entry.Lease | Module service / DB | leasing remediation phase6 kestrel; see matrix §14 | Node PR: isolated + full npm test |
| `leasing-remediation-tier1.test.js` | Entry.Lease | Module service / DB | leasing remediation tier1; see matrix §5 | Node PR: isolated + full npm test |
| `leasing-remediation-tier2.test.js` | Entry.Lease | Module service / DB | leasing remediation tier2; see matrix §5 | Node PR: isolated + full npm test |
| `ledger-event-context-tracing.test.js` | Books event ingress + shared diagnostics | Mixed service / DB integration | ledger event context tracing; see matrix §4 | Node PR: isolated + full npm test |
| `ledger-event-idempotency-tracing.test.js` | Books event ingress + shared diagnostics | Mixed service / DB integration | ledger event idempotency tracing; see matrix §1 | Node PR: isolated + full npm test |
| `ledger-immutability-control-guards.test.js` | Books core | Mixed service / DB integration | ledger immutability control guards; see matrix §1 | Node PR: isolated + full npm test |
| `ledger.test.js` | Legacy Books + Catalog/tutorial (mixed) | Mixed Books service, DB, HTTP, migration | ledger; see matrix §8 | Node PR: isolated + full npm test |
| `legacy-operational-retirement-stage4.test.js` | Legacy / platform lifecycle | Migration / filesystem / DB | legacy operational retirement stage4; see matrix §6 | Node PR: isolated + full npm test |
| `legacy-operational-retirement.test.js` | Legacy / platform lifecycle | Migration / filesystem / DB | legacy operational retirement; see matrix §6 | Node PR: isolated + full npm test |
| `legacy-retirement-readiness.test.js` | Legacy / platform lifecycle | Mixed service / DB integration | legacy retirement readiness; see matrix §6 | Node PR: isolated + full npm test |
| `loan-audit.test.js` | Entry.Loan | Mixed service / DB integration | loan audit; see matrix §14 | Node PR: isolated + full npm test |
| `loan-interest-audit-engine.test.js` | Entry.Loan | Mixed service / DB integration | loan interest audit engine; see matrix §5 | Node PR: isolated + full npm test |
| `loan-outbox-reconciliation.test.js` | Entry.Loan | Outbox / dispatch integration | loan outbox reconciliation; see matrix §14 | Node PR: isolated + full npm test |
| `loan-remediation-tier1.test.js` | Entry.Loan | Module service / DB | loan remediation tier1; see matrix §5 | Node PR: isolated + full npm test |
| `loan-remediation-tier2-kestrel.test.js` | Entry.Loan | Module service / DB | loan remediation tier2 kestrel; see matrix §5 | Node PR: isolated + full npm test |
| `master-plan-unification.test.js` | Shared architecture / contracts | Multi-DB / HTTP integration | master plan unification; see matrix §13 | Node PR: isolated + full npm test |
| `module-architecture.test.js` | Shared architecture / contracts | Architecture / contract | module architecture; see matrix §13 | Node PR: isolated + full npm test |
| `module-lifecycle-governance.test.js` | Shared architecture / contracts | Architecture / contract | module lifecycle governance; see matrix §13 | Node PR: isolated + full npm test |
| `module-registry.test.js` | Shared architecture / contracts | Architecture / contract | module registry; see matrix §13 | Node PR: isolated + full npm test |
| `multidb-lifecycle-backup-cleanup.test.js` | Legacy / platform lifecycle | Migration / filesystem / DB | multidb lifecycle backup cleanup; see matrix §3 | Node PR: isolated + full npm test |
| `novated-lease.test.js` | Entry.Lease | Module service / DB | novated lease; see matrix §14 | Node PR: isolated + full npm test |
| `novated-midterm-onboarding.test.js` | Entry.Lease | Mixed service / DB integration | novated midterm onboarding; see matrix §14 | Node PR: isolated + full npm test |
| `novated-schedule-fixes.test.js` | Entry.Lease | Mixed service / DB integration | novated schedule fixes; see matrix §14 | Node PR: isolated + full npm test |
| `openapi-contract.test.js` | Shared architecture / contracts | Architecture / contract | openapi contract; see matrix §12 | Node PR: isolated + full npm test |
| `outbox-rejection-replay.test.js` | Entry.Lease outbox | Outbox / dispatch integration | outbox rejection replay; see matrix §1 | Node PR: isolated + full npm test |
| `outbox-webhooks.test.js` | Books transactional outbox | Outbox / dispatch integration | outbox webhooks; see matrix §4 | Node PR: isolated + full npm test |
| `payables-p2p-matching.test.js` | Entry.Payables | Module service / DB | payables p2p matching; see matrix §9 | Node PR: isolated + full npm test |
| `payroll-gross-to-net.test.js` | Entry.Pay | Unit / service calculation | payroll gross to net; see matrix §5 | Node PR: isolated + full npm test |
| `per-module-rbac-sod.test.js` | Shared security / ERP | HTTP security / policy | per module rbac sod; see matrix §2 | Node PR: isolated + full npm test |
| `period-lock-reversal-commands.test.js` | Books core | Mixed service / DB integration | period lock reversal commands; see matrix §1 | Node PR: isolated + full npm test |
| `phase0-hardening.test.js` | Shared security / ERP | Mixed service / DB integration | phase0 hardening; see matrix §2 | Node PR: isolated + full npm test |
| `posting-rule-presets.test.js` | Books core | Mixed service / DB integration | posting rule presets; see matrix §1 | Node PR: isolated + full npm test |
| `posting-rules-engine.test.js` | Books core | Mixed service / DB integration | posting rules engine; see matrix §1 | Node PR: isolated + full npm test |
| `projects-wbs-job-costing.test.js` | Entry.Projects | Module service / DB | projects wbs job costing; see matrix §5 | Node PR: isolated + full npm test |
| `readiness.test.js` | Platform runtime | Mixed service / DB integration | readiness; see matrix §6 | Node PR: isolated + full npm test |
| `receivables-adjustments-workbench.test.js` | Entry.Receivables | Mixed service / DB integration | receivables adjustments workbench; see matrix §14 | Node PR: isolated + full npm test |
| `receivables-books-reconciliation-tenant.test.js` | Entry.Receivables + Books | Module service / DB | receivables books reconciliation tenant; see matrix §14 | Node PR: isolated + full npm test |
| `receivables-http.test.js` | Entry.Receivables | HTTP / API integration | receivables http; see matrix §14 | Node PR: isolated + full npm test |
| `receivables-ledger-events.test.js` | Entry.Receivables + Books | Mixed service / DB integration | receivables ledger events; see matrix §1 | Node PR: isolated + full npm test |
| `receivables-migration.test.js` | Entry.Receivables | Migration / DB | receivables migration; see matrix §14 | Node PR: isolated + full npm test |
| `receivables-module.test.js` | Entry.Receivables | Module service / DB | receivables module; see matrix §14 | Node PR: focused + isolated + full npm test |
| `receivables-tenant-lifecycle.test.js` | Entry.Receivables | Mixed service / DB integration | receivables tenant lifecycle; see matrix §3 | Node PR: isolated + full npm test |
| `receivables-ui.test.js` | Entry.Receivables | UI source / VM contract | receivables ui; see matrix §14 | Node PR: isolated + full npm test |
| `request-trace-store.test.js` | Shared platform / mixed | Mixed service / DB integration | request trace store; see matrix §6 | Node PR: isolated + full npm test |
| `request-tracing-auth.test.js` | Shared diagnostics | HTTP security / policy | request tracing auth; see matrix §6 | Node PR: isolated + full npm test |
| `request-tracing-ui.test.js` | Shared diagnostics | Tracing middleware / client / DB | request tracing ui; see matrix §12 | Node PR: isolated + full npm test |
| `request-tracing.test.js` | Shared diagnostics | Tracing middleware / client / DB | request tracing; see matrix §4 | Node PR: isolated + full npm test |
| `runtime.test.js` | Platform runtime | Mixed service / DB integration | runtime; see matrix §14 | Node PR: isolated + full npm test |
| `satellite-roles-and-core-rbac.test.js` | Shared security / ERP | HTTP security / policy | satellite roles and core rbac; see matrix §2 | Node PR: isolated + full npm test |
| `security-issue-71-module-access-and-sod.test.js` | Shared security / ERP | HTTP security / policy | security issue 71 module access and sod; see matrix §2 | Node PR: isolated + full npm test |
| `shared-csv.test.js` | Shared parser / security | Mixed service / DB integration | shared csv; see matrix §14 | Node PR: isolated + full npm test |
| `shared-dimensions.test.js` | Books core | Mixed service / DB integration | shared dimensions; see matrix §14 | Node PR: isolated + full npm test |
| `shared-outbox-and-stock-dispatch.test.js` | Shared outbox + module adapters | Outbox / dispatch integration | shared outbox and stock dispatch; see matrix §4 | Node PR: isolated + full npm test |
| `sod-and-rbac-hardening.test.js` | Shared security / ERP | HTTP security / policy | sod and rbac hardening; see matrix §2 | Node PR: isolated + full npm test |
| `ssrf-url-hardening.test.js` | Shared security / ERP | HTTP security / policy | ssrf url hardening; see matrix §2 | Node PR: isolated + full npm test |
| `statement-parsers-and-fingerprinting.test.js` | Books core | Mixed service / DB integration | statement parsers and fingerprinting; see matrix §9 | Node PR: isolated + full npm test |
| `stock-consumables-engine.test.js` | Entry.Stock | Module service / DB | stock consumables engine; see matrix §5 | Node PR: isolated + full npm test |
| `system-ui-and-entity-conversion.test.js` | UI / tutorials | UI source / VM contract | system ui and entity conversion; see matrix §6 | Node PR: isolated + full npm test |
| `tax-deductible-giving.test.js` | Books Finance / Tax | HTTP / API integration | tax deductible giving; see matrix §10 | Node PR: isolated + full npm test |
| `tax-presets-vectors.test.js` | Books Finance / Tax | Unit / service calculation | tax presets vectors; see matrix §5 | Node PR: isolated + full npm test |
| `tax-redraw-workpaper.test.js` | Entry.Tax | Mixed service / DB integration | tax redraw workpaper; see matrix §9 | Node PR: isolated + full npm test |
| `tieout-and-investments-accounting.test.js` | Entry.Investments + Books | Mixed service / DB integration | tieout and investments accounting; see matrix §10 | Node PR: isolated + full npm test |
| `treasury-app-context.test.js` | Entry.Treasury | HTTP / API integration | treasury app context; see matrix §2 | Node PR: isolated + full npm test |
| `treasury-balances.test.js` | Entry.Treasury | Module service / DB | treasury balances; see matrix §9 | Node PR: isolated + full npm test |
| `treasury-outbox-forecast.test.js` | Entry.Treasury | Outbox / dispatch integration | treasury outbox forecast; see matrix §9 | Node PR: isolated + full npm test |
| `treasury-statement-import.test.js` | Entry.Treasury | Module service / DB | treasury statement import; see matrix §4 | Node PR: isolated + full npm test |
| `tutorial-account-lockout.test.js` | UI / tutorials | Mixed service / DB integration | tutorial account lockout; see matrix §6 | Node PR: isolated + full npm test |
| `tutorial-admin-password-confirm.test.js` | UI / tutorials | Mixed service / DB integration | tutorial admin password confirm; see matrix §6 | Node PR: isolated + full npm test |
| `tutorial-copy-and-flow.test.js` | UI / tutorials | UI source / VM contract | tutorial copy and flow; see matrix §6 | Node PR: isolated + full npm test |
| `tutorial-scroll-stability.test.js` | UI / tutorials | UI source / VM contract | tutorial scroll stability; see matrix §6 | Node PR: isolated + full npm test |
| `tutorial-spotlight-selectors.test.js` | UI / tutorials | UI source / VM contract | tutorial spotlight selectors; see matrix §6 | Node PR: isolated + full npm test |
| `ui-responsive-and-layout.test.js` | UI / tutorials | UI source / VM contract | ui responsive and layout; see matrix §6 | Node PR: isolated + full npm test |
| `versioning-compatibility.test.js` | Legacy / platform lifecycle | Migration / filesystem / DB | versioning compatibility; see matrix §14 | Node PR: isolated + full npm test |
| `wave1-auth-hardening.test.js` | Shared security / ERP | HTTP security / policy | wave1 auth hardening; see matrix §12 | Node PR: isolated + full npm test |
| `wave3-security-hardening.test.js` | Shared security / ERP | HTTP security / policy | wave3 security hardening; see matrix §14 | Node PR: isolated + full npm test |

The two Playwright spec files run in the separate Playwright PR job; the fixture and global teardown files are Playwright support, not standalone test suites:
- `tests/browser/entry-fixtures.spec.js` — Catalog read-token and Receivables workbench browser acceptance; owner: browser acceptance / Catalog + Receivables; layer: browser E2E; execution: Playwright PR job.
- `tests/browser/entry-smoke.spec.js` — app readiness, navigation, title and skip-link smoke; owner: browser acceptance; layer: browser smoke; execution: Playwright PR job.
- `tests/browser/fixtures/entry-environment.js` — isolated app/system/principal provisioning; owner: browser test infrastructure; layer: fixture; execution: Playwright fixture.
- `tests/browser/global-teardown.js` — validated temp-data cleanup; owner: browser test infrastructure; layer: teardown; execution: Playwright teardown.

This registry is a first-pass ownership map, not a declaration that the current directory layout is approved. Update owner/layer/execution when a source audit changes the classification.
