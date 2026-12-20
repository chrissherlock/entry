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
