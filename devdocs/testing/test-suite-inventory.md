# Entry test-suite inventory — baseline review

> **Status:** Living inventory; the hybrid test-suite architecture is approved and implementation is underway.  
> **Baseline:** 138 Node.js test files on `main` before the first hybrid-layout relocation batch (20 December 2026).  
> **Tracking:** [#243 — Review and consolidate the Entry test-suite architecture](https://github.com/chrissherlock/entry/issues/243).

## 1. Scope and baseline

The [Specialist Calculation Reference](specialist-calculation-reference.md) documents the current specialist calculation contracts and worked examples. This inventory remains the evidence/navigation index, not the calculation specification.


The initial 20 December baseline contained **138 Node.js test files**. Current `main` (21 December 2026) contains **227 Node.js test files recursively under `test/`** and **4 Playwright browser files** under `tests/browser/`; there are now **zero root-level `test/*.test.js` files**. These are file counts, not individual test-case counts.

The CI workflow currently:
1. runs `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` in isolation;
2. runs `test/integration/modules/receivables/receivables-module.test.js` in isolation;
3. runs every Node test file independently through `scripts/ci-diagnose-test-files.sh` (up to four concurrent files, 90-second per-file timeout);
4. runs the complete Node suite with `npm test`;
5. runs the Playwright browser acceptance suite in a separate job.

The focused outbox and Receivables files are therefore executed again during the individual-file diagnostic stage and again in the complete suite. This is intentional diagnostic redundancy in the current workflow, but its runtime and value should be measured before changing it.

## 2. Provisional file inventory

The categories below are **filename-derived navigation groups**, not verified ownership or test-layer assignments. A file can exercise more than one domain. The detailed review must inspect its test cases and fixtures before assigning a final owner or deciding whether coverage overlaps.

### Accounting, Books and ledger (44)



- `test/unit/books/amount-parsing.test.js`
- `test/unit/books/cutover-controls.test.js` — pure opening-balance verification, provisional reconciliation and cutover-override authority rules.
- `test/unit/books/money-and-fx-precision.test.js`
- `test/unit/books/fx-revaluation-and-consolidation.test.js` — pure realized FX settlement calculation and multi-entity consolidation rollup/elimination rules; database-backed unrealized revaluation is covered separately by `test/integration/books/fx-revaluation-and-consolidation.test.js`.
- `test/integration/books/fx-schema-seeding.test.js` — SQLite-backed default currency seeding, restoration, preservation and idempotency during Books database initialisation.
- `test/integration/books/receipt-attachments.test.js`
- `test/integration/books/receipt-ocr.test.js`
- `test/integration/books/legacy-account-register-and-expense.test.js`
- `test/integration/books/legacy-period-lock-and-year-end-close.test.js`
- `test/integration/books/legacy-role-management-and-sod.test.js`
- `test/integration/books/legacy-accounting-context-and-permissions.test.js`
- `test/integration/books/legacy-auth-user-api.test.js`
- `test/integration/books/legacy-user-settings-and-time-context.test.js`
- `test/integration/books/ledger-core-lifecycle.test.js`
- `test/integration/books/ledger-http-api.test.js`
- `test/integration/books/legacy-dual-duty-auth-and-sod.test.js`
- `test/integration/books/bas-snapshots-and-cash-gst.test.js`
- `test/integration/books/tax-deductible-giving.test.js`
- `test/integration/books/tax-engine-jurisdictions.test.js` — Wave 0.5 adds exact inclusive/exclusive half-cent and small-amount GST rounding boundaries.
- `test/integration/books/tax-presets-vectors.test.js`
- `test/integration/books/accounting-commands-service.test.js`; `test/integration/books/accounting-commands-http.test.js`
- `test/integration/books/accounting-correctness-suite.test.js`
- `test/unit/books/accounting-integrity-primitives.test.js`
- `test/integration/books/ledger-integrity.test.js`
- `test/unit/books/posting-rule-tax-split.test.js`
- `test/integration/books/ledger-immutability-triggers.test.js`
- `test/integration/books/openapi-contract-workflow.test.js`
- `test/integration/books/ledger-event-idempotency-replay.test.js`
- `test/integration/books/command-vs-event-boundary.test.js`
- `test/integration/books/books-period-lock-code.test.js`
- `test/integration/books/books-reporting-extensions.test.js`
- `test/integration/books/commercial-rbac-http.test.js`; `test/legacy/books/commercial-lifecycle-accounting.test.js`
- `test/integration/cross-module/control-account-enforcement.test.js`
- `test/integration/books/gaap-reporting-spec.test.js`
- `test/integration/books/journal-line-transaction-currency.test.js`
- `test/integration/books/ledger-event-idempotency-tracing.test.js`
- `test/integration/books/control-account-schema.test.js` — Books SQLite control-account schema migration/backfill and integrity constraints.
- `test/integration/books/ledger-immutability-control-guards.test.js`
- `ledger.test.js`
- `test/integration/books/period-lock-reversal-commands.test.js`
- `test/integration/books/posting-rule-presets-database.test.js`
- `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`
- `test/integration/cross-module/tieout-and-investments-accounting.test.js`


#### Wave 2 Books Core placement review — 2026-12-21

The remaining Books-focused root suites were reviewed by execution boundary before moving anything. The only additional file under `test/unit/books/` that exercised SQLite schema/database behaviour was `fx-schema-seeding.test.js`; it has been moved to `test/integration/books/fx-schema-seeding.test.js`. It creates a Books database, inspects seeded currency rows, mutates/deletes persisted rows, re-runs the seeder and verifies preservation/restoration/idempotency. It is not a pure unit test, even though it uses an in-memory database.

Other reviewed Books candidates remain at their existing boundaries:

- `test/integration/books/accounting-commands-service.test.js`; `test/integration/books/accounting-commands-http.test.js`, `test/integration/books/fx-service.test.js`; `test/integration/books/fx-http-api.test.js`, `test/integration/books/commercial-rbac-http.test.js`; `test/legacy/books/commercial-lifecycle-accounting.test.js`, `test/integration/books/ledger-event-idempotency-tracing.test.js` and `test/integration/cross-module/control-account-enforcement.test.js` exercise database-backed services, HTTP routes, authorization, transactions, schema or module interactions; do not move them to unit suites.
- `test/integration/books/books-reporting-extensions.test.js`, `test/integration/books/bank-rules-and-transfers.test.js`, `test/integration/books/gaap-reporting-spec.test.js` and `test/integration/books/accounting-correctness-suite.test.js` exercise persisted ledger/reporting/posting-rule state and remain Books database/service integration tests. The accounting-correctness file contains four Books fixture/GST/reversal/period-lock/cent-conservation tests; it does not contain a lease-measurement test.
- `test/integration/books/journal-line-transaction-currency.test.js` verifies persisted schema/API provenance and remains database integration.
- `test/integration/cross-module/tieout-and-investments-accounting.test.js` now sits with cross-module integration: it combines Books control-account tie-out with Investments→Books ledger-event posting.
- The earlier note that an AASB 16 lease-measurement case remained inside `accounting-correctness-suite.test.js` is stale: the current four-test file contains only Books fixture provenance, GST posting-rule, reversal/period-lock and integer-cent conservation scenarios. Pure Leasing measurement remains owned by the Leasing module tests. The pure ledger-event request-context/tracing cases belong to shared controller/middleware infrastructure and are deferred to the shared-platform pass.

Together with PRs #258 and #371, this completes the current Books Core pure-test classification: pure Books calculations are in `test/unit/books/`; SQLite-backed seeding and all service/persistence/HTTP workflows remain in integration suites. This is a placement correction, not a claim of runtime improvement. The relocated test still performs the same in-memory SQLite schema work and assertions; no test coverage has been removed.

### Authorization, identity and SoD (29)

- `test/integration/core/legacy-role-provisioning.test.js`
- `test/integration/core/system-access-permissions.test.js`
- `test/integration/books/legacy-auth-user-api.test.js`
- `test/integration/books/api-v1-hardening.test.js`
- `test/unit/shared/password-policy.test.js`; `test/integration/books/auth-hardening-http.test.js`
- `test/unit/shared/csp-hardening.test.js`
- `test/integration/catalog/discovery-onboarding-wizard-rbac.test.js`
- `test/integration/cross-module/erp-guid-and-sod-architecture.test.js`
- `test/unit/shared/file-parser-hardening.test.js`
- `test/unit/shared/per-module-rbac-sod.test.js`; `test/integration/catalog/per-module-rbac-sod-http.test.js`
- `test/integration/books/transaction-savepoints.test.js`; `test/unit/shared/system-logger-redaction.test.js`; `test/integration/books/first-run-setup.test.js`; `test/integration/catalog/first-run-setup.test.js`; `test/integration/books/first-run-setup-http.test.js`
- `test/integration/catalog/request-tracing-auth.test.js`
- `test/integration/catalog/catalog-trace-store-option.test.js`
- `test/integration/cross-module/satellite-roles-and-core-rbac.test.js`
- `test/integration/cross-module/security-issue-71-module-access-and-sod.test.js`
- `test/unit/shared/actor-permission-fail-closed.test.js`; `test/integration/catalog/sod-and-rbac-http.test.js`
- `test/unit/shared/trusted-service-url.test.js`; `test/integration/cross-module/ssrf-url-hardening-http.test.js`
- `test/integration/catalog/tutorial-account-lockout.test.js`
- `test/integration/catalog/tutorial-admin-password-confirm.test.js`
- `test/integration/catalog/wave1-auth-hardening.test.js`
- `test/integration/cross-module/security-boundary-http.test.js`
- `test/integration/catalog/catalog-admin-audit-rollback.test.js` — failed structured audit append rolls back Catalog Admin creation.
- `test/integration/catalog/catalog-admin-session-audit.test.js` — failed login, successful login and logout produce structured audit events; audit chain remains valid.
- `test/integration/catalog/catalog-master-admin-duties.test.js` — Master System Administrator duty separation and operational permission denial.
- `test/integration/catalog/catalog-read-credentials-expiry.test.js` — bounded read-credential expiry and inventory filter validation.
- `test/integration/catalog/catalog-read-credentials-scope.test.js` — scoped, hashed, expiring and revocable credentials; failed inventory-read audit leaves last-used state unchanged.
- `test/integration/catalog/catalog-read-token-audit-rollback.test.js` — read-token create/revoke mutations roll back when audit append fails.
- `test/integration/catalog/catalog-read-token-structured-audit-rollback.test.js` — structured audit append failure leaves token and audit history unchanged.
- `test/integration/catalog/catalog-settings-audit-rollback.test.js` — Catalog settings mutation rolls back when audit append fails.
- `test/integration/catalog/entry-erp-satellite-app-entitlements.test.js` — per-app entitlement enforcement, 403 denial, filtered ERP app listing and audited grants.

### Outbox, events and integration contracts (16)

- `test/integration/catalog/audit-events.test.js`
- `test/integration/core/core-api-http.test.js`
- `test/integration/books/integration-observability.test.js`
- `test/integration/books/integration-identities-http.test.js`
- `test/integration/cross-module/layer1-dual-ui-onboarding-integration.test.js`
- `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`
- `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`
- `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js`
- `test/integration/cross-module/investments-posting.test.js`
- `test/integration/cross-module/posting-rules-engine.test.js`
- `test/integration/modules/loans/loan-outbox-reconciliation.test.js`
- `test/integration/modules/leasing/outbox-recovery.test.js`
- `test/integration/books/ledger-events-http-authority.test.js`
- `test/integration/books/outbox-webhooks.test.js`
- `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`
- `test/integration/modules/treasury/treasury-outbox-forecast.test.js`

### Request tracing and diagnostics (7)

- `test/unit/shared/api-client-tracing.test.js`
- `test/integration/core/request-trace-store.test.js`
- `test/integration/core/request-tracing-ui.test.js`
- `test/unit/shared/request-tracing.test.js` — in-memory request-context, trace ID, redaction, retention and span behavior.
- `test/integration/core/request-tracing-store.test.js` — worker-backed durable trace storage and detached background persistence.

### Core, catalog and module architecture (23)

- `test/integration/core/user-theme-preferences.test.js`
- `test/integration/catalog/catalog-lifecycle-deployment.test.js`
- `test/integration/catalog/catalog-lifecycle-isolation-migration.test.js` — composed Catalog database-per-system lifecycle, backup/archive/delete and legacy single-ledger migration acceptance; retained at the Catalog integration boundary because it verifies the complete lifecycle, not only the migrator.
- `test/integration/catalog/database-inventory.test.js`
- `test/integration/catalog/http-inventory-and-audit.test.js`
- `test/integration/catalog/posting-rule-presets-provisioning.test.js`
- `test/integration/core/core-audit.test.js`
- `test/integration/core/core-db-schema.test.js`
- `test/integration/core/database-schema-transactions.test.js` — real SQLite DDL commit/rollback and nested savepoint behavior across Books and satellite schemas.
- `test/integration/core/core-governance.test.js`
- `test/integration/core/core-idempotency.test.js`
- `test/integration/core/core-onboarding-cutover.test.js`
- `test/integration/core/core-onboarding-discovery.test.js`
- `test/integration/core/core-onboarding-sufficiency.test.js`
- `test/integration/core/core-parties.test.js`
- `test/integration/core/core-reference-data.test.js`
- `test/integration/catalog/module-governance-http.test.js` — Catalog Admin per-system module enable/disable, MODULE_DISABLED denial and debug diagnostics.
- `test/architecture/domain-ownership/domain-ownership-boundaries.test.js`
- `test/legacy/operational-retirement/legacy-retirement-readiness.test.js`
- `test/integration/cross-module/module-architecture.test.js`
- `test/architecture/module-registry/module-lifecycle-governance.test.js`
- `test/architecture/module-registry/module-registry.test.js`
- `test/integration/runtime/readiness-api.test.js`
- `test/unit/shared/runtime-config-health.test.js`; `test/integration/runtime/runtime-lifecycle.test.js`; `test/integration/runtime/readiness-http.test.js`
- `test/migrations/shared/schema-versioning.test.js`; `test/integration/catalog/versioning-compatibility-http.test.js`

### Receivables and Payables (9)

- `test/unit/modules/payables/supplier-normalization.test.js`
- `test/integration/modules/payables/p2p-matching.test.js`
- `test/integration/modules/receivables/receivables-adjustments-workbench.test.js`
- `test/integration/modules/receivables/receivables-http.test.js`
- `test/migrations/modules/receivables/receivables-legacy-migration.test.js`
- `test/integration/modules/receivables/receivables-module.test.js`
- `test/integration/catalog/receivables-tenant-lifecycle.test.js`
- `test/integration/modules/receivables/receivables-ui.test.js`
- `test/unit/books/statement-parsers-and-fingerprinting.test.js`

### Lease and Loan (17)

- `test/unit/shared/canonical-leasing-registration.test.js`; `test/legacy/module-compatibility/canonical-leasing-compatibility-http.test.js`; `test/migrations/modules/leasing/canonical-lease-consolidation.test.js`
- `test/integration/cross-module/commercial-leasing-workflow.test.js`
- `test/integration/cross-module/entry-erp-leases-extraction.test.js`
- `test/integration/modules/leasing/entry-leasing-module-http.test.js`; `test/migrations/modules/leasing/novated-lease-import.test.js`
- `test/integration/modules/leasing/leasing-remediation-phase6-kestrel.test.js`
- `test/integration/modules/leasing/leasing-remediation-tier1.test.js`
- `test/integration/modules/leasing/leasing-remediation-tier2.test.js` — exact finance-sublease net-investment/gain and AASB 121 lease FX remeasurement amounts added in Wave 0.5.
- `test/integration/modules/loans/loan-audit-service.test.js`
- `test/integration/modules/loans/loan-outbox-reconciliation.test.js`
- `test/unit/modules/loans/loan-audit-engine.test.js` — pure daily loan-balance timeline, interest, schedule and statement reconciliation calculations.
- `test/unit/modules/loans/loan-interest-audit-engine.test.js`
- `test/unit/modules/leasing/leasing-accounting.test.js` — pure Leasing profile, AASB 16 initial valuation, lease schedule conservation and current/non-current calculation tests.
- `test/integration/modules/loans/loan-remediation-tier1.test.js`
- `test/integration/modules/loans/loan-remediation-tier2-kestrel.test.js` — exact foreign-currency debt remeasurement amounts added in Wave 0.5.
- `test/unit/modules/leasing/novated-lease-engine.test.js`; `test/legacy/books/novated-lease-service.test.js`; `test/integration/books/novated-lease-http.test.js`
- `test/integration/cross-module/novated-midterm-onboarding.test.js`
- `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js`

### Treasury and banking (6)

- `test/integration/books/bank-rules-and-transfers.test.js`
- `test/integration/modules/treasury/treasury-app-context.test.js`
- `test/integration/modules/treasury/treasury-outbox-forecast.test.js`
- `test/integration/modules/treasury/treasury-balances.test.js`
- `test/unit/modules/treasury/statement-csv.test.js`
- `test/integration/modules/treasury/statement-import-reconciliation.test.js`

### Shared platform policy and utilities (5)

- `test/unit/shared/book-context-vs-ui-profile.test.js` — pure policy tests separating legal/accounting context from UI preferences and proving presentation choices do not grant workflow access.
- `test/unit/shared/dual-ui-profile.test.js` — pure terminology, navigation-model and starter-template presentation tests.
- `test/unit/shared/tutorial-dsl-and-discovery.test.js`
- `test/unit/shared/core-onboarding-frequency-normalization.test.js`
- `test/unit/shared/trusted-event-producer-boundary.test.js` — includes Books recognition of the Receivables event namespace and cross-module producer authorization.

### Payroll, Stock and Tax (10)

- `test/unit/modules/payroll/payroll-gross-to-net.test.js` — Wave 0.5 adds exact casual-loading/OTE, PAYG/HELP, priority garnishment, protected-floor, super, payroll-tax, leave and full journal vectors; ATO tax-table and remittance workflows remain outside this calculator. — the gross-to-net worked example now independently asserts accrued leave hours/value and every synthesized GL line (wages, PAYG, packaging, deductions, super and leave liability), not merely the balanced flag.
- `test/unit/shared/shared-csv.test.js`
- `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`
- `test/unit/modules/tax/loan-redraw-deductibility.test.js`
- `test/unit/modules/stock/consumables-conversion.test.js` — pure pack-to-unit conversion and exact micro-cent unit-cost calculation.
- `test/integration/modules/stock/stock-consumables-engine.test.js`
- `test/integration/modules/stock/multi-location-warehouse-workflow.test.js`
- `test/integration/modules/stock/warehouse-landed-cost.test.js`
- `test/integration/modules/stock/stock-valuation-vectors.test.js` — independent value/quantity landed-cost allocation, partial transfer, symmetric write-off rounding and value conservation vectors added in Wave 0.5. Current warehouse balances do not provide FIFO/weighted-average cost layers or lower-of-cost-and-NRV write-down calculations.
- `test/integration/modules/tax/tax-redraw-workpaper.test.js`

### Assets, Projects and Investments (12)

- `test/integration/modules/assets/assets-register-depreciation.test.js` — Wave 0.5 adds exact residual-value schedules, straight-line rounding/final-period cap, diminishing-value residual cap and post-depreciation disposal loss/outbox vectors.
- `test/integration/modules/assets/asset-disposal-outbox.test.js`
- `test/integration/modules/projects/job-costing-time-entry.test.js` — Wave 0.5 adds exact fractional-hour cost/billable rounding assertions.
- `test/integration/books/expense-business-metadata.test.js`
- `test/integration/books/fx-service.test.js`; `test/integration/books/fx-http-api.test.js`
- `test/integration/books/fx-revaluation-and-consolidation.test.js`
- `test/unit/modules/investments/investment-precision-boundary.test.js`
- `test/integration/modules/investments/investments-stage1-mvp.test.js` — Wave 0.5 adds exact FIFO multi-lot partial disposal, fee-inclusive cost basis, proceeds split, residual basis, fractional-unit FX settlement and realized-gain vectors.
- `test/integration/modules/projects/projects-profitability-http.test.js` — retains the HTTP report boundary.
- `test/integration/modules/projects/projects-profitability-service.test.js` — persisted project quote, time/expense, WIP billing and exact margin service case.
- `test/integration/modules/projects/projects-wbs-job-costing.test.js` — Wave 0.5 adds independent multi-WBS EVM/PoC, CPI/SPI/EAC, underbilling, overbilling and onerous-contract vectors.
- `test/integration/books/shared-dimensions.test.js`

#### Wave 2 satellite-module placement review — 2026-12-21

Reviewed the existing module unit suites and the remaining mixed/root-level specialist suites against the two-axis layer/owner model:

- **Leasing:** pure profile policy, initial ROU valuation, AASB 16 schedule measurement/conservation and current/non-current calculation now live in `test/unit/modules/leasing/leasing-accounting.test.js`. Persisted initial-condition capture, schedule versioning/reclassification, modifications, sublease, FX and operational workflows remain in database/service integration suites.
- **Loans:** `loan-audit-engine.test.js` and `loan-interest-audit-engine.test.js` are pure calculation suites owned by Loans. Facility headroom, persisted classification, AASB 9 modification, covenants, FX, outbox and Books posting remain integration evidence.
- **Payroll:** `payroll-gross-to-net.test.js` is the deterministic payroll calculation/state-policy suite; pay-run persistence, statutory remittance and Books posting are not claimed by it.
- **Stock:** `consumables-conversion.test.js` is pure pack/unit conversion. FEFO, stock balances, warehouse transfers and landed-cost vectors exercise SQLite schema/state and remain module database integration.
- **Tax:** cash-GST/BAS calculation and loan-redraw deductibility are pure unit suites; the persisted redraw workpaper remains integration. Books jurisdictional tax-engine tests are separately owned by Books, not the satellite Tax module.
- **Treasury:** CSV normalization is pure parser coverage; statement import, matching, reconciliation, balance and outbox workflows use SQLite/service state and remain integration.
- **Investments:** precision-boundary parsing, settlement and allocation are pure unit coverage; FIFO service lifecycle and Investments→Books posting remain database/cross-module integration.
- **Assets and Projects:** the reviewed depreciation/disposal and WBS/job-costing cases invoke their SQLite-backed module services; keep them at integration boundaries rather than extracting their service behavior into unit suites.

The reviewed mixed satellite root suites now have pure Payables normalization/APR coverage separated into the unit layer; the persisted Payables, Receivables, Loans, Treasury, Stock and Projects service cases are placed under their owning integration directories. Remaining legacy, migration and HTTP/API suites are intentionally retained for their distinct boundaries. This is a placement review, not a reduction of integration coverage or a claim that all specialist product capabilities exist.
 
### Legacy Books operational workflows (1)

- `test/legacy/books/phase1-10-operational-workflows.test.js` — ten end-to-end Phase 1–10 legacy Books acceptance workflows, intentionally retained intact pending module-by-module retirement mapping.

### Onboarding, migration and legacy (5)

- `test/integration/core/tutorial-curriculum.test.js`
- `test/legacy/books/commercial-transaction-lifecycle.test.js`
- `test/legacy/operational-retirement/legacy-operational-retirement-stage4.test.js`
- `test/legacy/operational-retirement/legacy-operational-retirement.test.js`
- `test/integration/cross-module/master-plan-unification.test.js`

### UI, browser and tutorials (7)

- `test/architecture/accessibility/wcag-aaa-contract.test.js`
- `test/architecture/accessibility/frontend-shell-workbenches-a11y.test.js`
- `test/integration/catalog/system-ui-preferences-and-entity-conversion.test.js`; `test/integration/catalog/system-ui-preferences-and-entity-conversion-http.test.js`
- `test/integration/catalog/tutorial-copy-and-flow.test.js`
- `test/integration/catalog/tutorial-scroll-stability.test.js`
- `test/integration/catalog/tutorial-spotlight-selectors.test.js`
- `test/architecture/accessibility/ui-responsive-and-layout.test.js`

### Other (3)

- `test/integration/books/audit-chain-and-export.test.js`
- `test/architecture/docs-governance/docs-lifecycle-governance.test.js`
- `entry-erp-satellite-apps.test.js`


### API contracts (3)

- `test/contracts/api/openapi-spec.test.js`
- `test/contracts/manifests/module-manifest-openapi-events.test.js`
- `test/contracts/manifests/compatibility-matrix-drift.test.js`

### Books schema transition (3)

- `test/migrations/books/current-schema-baseline.test.js` — proves a fresh Books database starts directly at the complete v6 schema and records only migration version 6.
- `test/migrations/books/legacy-single-ledger-v1-rejection.test.js` — actionable rejection of obsolete pre-multi-ledger files.
- `test/migrations/books/v5-to-v6-current-schema-upgrade.test.js` — consolidated v5-to-v6 upgrade against personal/tutorial-shaped fixtures.

### Catalog migration (1)

- `test/migrations/catalog/catalog-audit-legacy-migration.test.js` — migrates the alpha Catalog audit table into the structured append-only stream and verifies legacy-table retirement and chain integrity. The broader database-per-system migration remains part of the composed `test/integration/catalog/catalog-lifecycle-isolation-migration.test.js` acceptance workflow.

### Module migrations (4)

- `test/migrations/modules/receivables/receivables-legacy-migration.test.js` — Books legacy AR to Receivables import, including dry run, per-ledger scoping, balance derivation, lifecycle preservation, backup/rollback and idempotence.
- `test/migrations/modules/satellite-apps-migration.test.js` — composed Loan/Stock/Payroll extraction and Books financial-authority acceptance.
- `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` — old Lease-app database origin.
- `test/migrations/modules/leasing/novated-lease-import.test.js` — original Books database origin; keep distinct from the old Lease-app source.

### Backup and recovery (1)

- `test/migrations/backup-restore/system-multidb-backup-restore.test.js`

### Catalog lifecycle (8)

- `test/integration/catalog/system-cleanup.test.js`
- `test/integration/catalog/catalog-archived-tutorial-inventory.test.js` — archived/tutorial inventory classification and filters.
- `test/integration/catalog/catalog-backup-restore.test.js` — Catalog system ZIP backup/restore round-trip including attachments.
- `test/integration/catalog/catalog-change-package-promotion.test.js` — signed DEV→TEST→PROD change-package verification, tamper detection, automatic backup and production preservation.
- `test/integration/catalog/catalog-environment-cloning.test.js` — DEV/TEST/PROD defaults and de-identified versus structure-only cloning.
- `test/integration/catalog/catalog-inventory-provisioning-state.test.js` — distinguishes enabled modules from actual database-provisioning state.
- `test/integration/catalog/catalog-pipeline-provisioning.test.js` — creates DEV/TEST/PROD pipelines from existing PROD or scratch.
- `test/integration/catalog/catalog-tutorial-reset.test.js` — removes tutorial databases while preserving real business systems.

### Runtime lifecycle (3)

- `test/integration/runtime/graceful-shutdown.test.js`
- `test/integration/runtime/alpha-development-reset.test.js` — spawned CLI/SQLite tests for explicit alpha development mode, destructive opt-in, production-stage safeguards, approved data directories and symlink refusal.
- `test/integration/runtime/dev-reset-and-runtime-mode.test.js` — spawned CLI tests for persisted runtime mode, fail-safe status/launch behavior and refusing development reset in production.

### Browser tests (4)

- `tests/browser/entry-fixtures.spec.js`
- `tests/browser/entry-smoke.spec.js`
- `tests/browser/fixtures/entry-environment.js`
- `tests/browser/global-teardown.js`

## 3. Initial content-level observations

These observations come from inspecting representative test files in the main risk clusters. They are hypotheses for the full review, not grounds for deleting tests.

### Authorization and SoD
Assertion-level review of `test/unit/shared/per-module-rbac-sod.test.js`, `test/integration/catalog/per-module-rbac-sod-http.test.js`, `test/unit/shared/actor-permission-fail-closed.test.js`, `test/integration/catalog/sod-and-rbac-http.test.js`, `test/integration/cross-module/satellite-roles-and-core-rbac.test.js` and `test/integration/cross-module/security-issue-71-module-access-and-sod.test.js` found no repeated assertion block. The per-module unit suite owns specialist-role/tier compatibility, SoD rule evaluation, waiver validation and legacy global-role mapping; its Catalog HTTP suite proves RBAC catalogue/preview, persisted waiver lifecycle and route-level 409 hard-blocks. The small actor helper test only proves null/undefined actors fail closed. The separate `sod-and-rbac-http` suite attacks client attempts to disable server-side SoD and self-escalate via grant sync; `satellite-roles-and-core-rbac` proves viewer/specialist-role denial and Core audit/tenant guards; `security-issue-71` proves disabled-module and ungranted-user rejection across six routers plus Treasury actor/governance spoofing defenses. They use related role/SoD vocabulary but exercise different rules, routes and threat paths. Keep policy, generic actor fallback, Catalog grant administration and satellite/Core runtime enforcement separate.

### Request tracing
Assertion-level review of the tracing cluster found distinct client, in-memory, durable-storage, authorization and UI contracts rather than duplicate trace assertions. `test/unit/shared/request-tracing.test.js` owns in-memory trace/request ID generation and upstream W3C correlation, tenant/request filtering, retention, recursive redaction, storage-failure fallback, async/nested-span restoration and concurrent request isolation; it also verifies request-ledger/database binding. `test/unit/shared/api-client-tracing.test.js` separately verifies browser-generated client IDs, authoritative server IDs, error/network diagnostics and concurrent response correlation. Two similarly named Core files are separate suites and both must remain inventoried: `test/integration/core/request-trace-store.test.js` exercises the store directly across instances, tenant filtering, pruning/cascading event cleanup, per-trace event caps, retention expiry, bounded worker queue, upstream correlation, v3-to-v4 migration/backfill and case normalization; `test/integration/core/request-tracing-store.test.js` exercises middleware integration with the store, immediate live-cache visibility and detached background trace creation. `test/integration/catalog/request-tracing-auth.test.js` proves Catalog-wide versus tenant-scoped search/detail/export permissions and sanitised trace bundles. `test/integration/core/request-tracing-ui.test.js` is a source-level markup/client/route wiring check only. `test/integration/books/ledger-event-idempotency-tracing.test.js` asserts trace events around exact HTTP replay, payload conflict and unsigned producer rejection while also proving inbox/journal state; it is not a second trace-store suite. The Books `integration-observability` workflow adds operational external-reference reconciliation/metrics. No repeated assertion block was found; keep the boundaries separate.

### Lease and Loan
Assertion-level review of the Leasing cluster found no repeated golden-vector block or duplicate suite, but did identify a deliberately repeated partial-scope-reduction pathway across two broader scenarios. `leasing-remediation-tier1.test.js` proves all four AASB 16 modification types, historical-period preservation, exact derecognition/PV/P&L values, liability reclassification and statutory disclosures; its 30% scope-reduction vector checks prior/new liability and ROU values, prospective schedule rows and historical active rows. `leasing-remediation-phase6-kestrel.test.js` reuses the same modification service for a distinct 20% scope-reduction scenario after proving a full book-to-tax DTA/DTL workpaper and dry-run/committed period-end batch; it checks IBR curve selection, schedule version and revised payment. That overlap is intentional scenario integration, not duplicate assertion coverage, because the Kestrel workflow also proves the tax and period-end composition. Tier 2 covers different cross-module and operational behaviors (Assets ROU capitalization/retirement, finance/operating subleases, foreign-currency remeasurement, IBR curve, simulator and critical-date alerts). `novated-lease-engine.test.js` is a pure payroll schedule/tax/pool engine; it is not the persisted mid-term onboarding workflow, which composes the legacy `apps/leases` DB with Books opening-balance posting and reversal. Canonical Leasing registration is a unit/config test; the old `/leases` adapter is legacy module-compatibility HTTP; and canonical lease consolidation is a separate migration origin. Historical phase/tier names do not establish duplication.

### Cross-module integration
Reviewed `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`, `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js` and `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js`. These are broad cross-module scenarios. Their purpose is not interchangeable with module unit tests. Issue #135 specifically records missing assertions for some intermediate business transitions. That is a test-strengthening gap, not proof that the Layer suites should be merged or removed.

### Accounting and outbox
Assertion-level review of the accounting/ledger/outbox cluster found no repeated assertion block. `accounting-commands-service.test.js` covers service-level permission, command schema, tax/period rejection, atomicity, external-reference uniqueness and reversal; `accounting-commands-http.test.js` covers contract discovery, authenticated HTTP posting and HTTP idempotency replay. `accounting-integrity-primitives.test.js` proves pure integer-cent balance and mutation guards; `ledger-integrity.test.js` verifies persisted trial balance/accounting equation and corruption detection plus transaction rollback. `ledger-immutability-triggers.test.js` attacks posted journal rows with direct SQL, while `ledger-immutability-control-guards.test.js` proves opening-balance reversal history and module control-account write denial. `posting-rule-tax-split.test.js` tests pure tax-line arithmetic; `posting-rule-presets-database.test.js` tests persisted rule seeding, idempotency and preservation of administrator customizations. These share implementation vocabulary but do not duplicate the same enforcement contract.

The outbox tests are also boundary-specific: `shared-outbox-and-stock-dispatch.test.js` owns generic claims/fencing/retry/dead-letter/ordering; Leasing `outbox-recovery.test.js` owns module recovery; `outbox-webhooks.test.js` owns outbound webhook delivery/signing/retry; module suites own producer state; Books ledger-event suites own trusted ingress, inbox replay and journal persistence; `investments-posting.test.js` and the Layer 2–4 workflows prove selected composed producer-to-Books acceptance. No suite can replace another without losing a separate state store, protocol or authority boundary. Keep these suites separate; consolidate only demonstrably identical setup helpers, not their assertions.

### Lifecycle and architecture tests
`test/architecture/module-registry/module-lifecycle-governance.test.js` deliberately inspects registry/spec/runtime source relationships and the generated shell catalogue. Source-level checks are appropriate for repository architecture invariants when they fail on meaningful drift. They should not be replaced wholesale with HTTP tests, but should avoid depending on incidental formatting or exact source fragments.

## 4. Preliminary consolidation risks and opportunities

| Area | Initial finding | Next action |
|---|---|---|
| CI execution | Two focused tests are repeated in the per-file diagnostic pass and full suite. | Measure elapsed time and failure-detection value before reducing duplicate execution. |
| RBAC/SoD | Several suites touch permissions, but reviewed cases cover distinct layers and regressions. | Build assertion-to-invariant map; preserve distinct HTTP and model-level checks. |
| Request tracing | Core engine, authorization and UI suites are separated. | Map propagation across API client, middleware, ledger events and UI; inspect source-coupled assertions. |
| Lease/Loan | Historical tier/phase naming obscures current domain ownership. | Consider descriptive names or domain grouping after mapping unique invariants. |
| Integration layers | Broad scenarios contain gaps already captured by #135. | Strengthen transition assertions in #135; do not consolidate away cross-module scenarios. |
| Fixtures | Reviewed DB-backed suites generally create and clean up isolated state, but patterns differ. | Inventory fixture helpers, temp DB setup, cleanup guarantees, clocks and IDs across all files. |

**Wave 0.5 fixture-remediation progress (first batch):** 31 in-memory Books database fixtures across 13 integration test files now register `t.after(() => db.close())` immediately after acquisition instead of relying on a close at the successful end of the test. This covers the ledger lifecycle, legacy Books accounting/authentication/time-context suites, receipt attachment/OCR, tax jurisdiction, and Core system-access/tutorial/theme tests. The runtime graceful-shutdown test now also registers failure-path cleanup for its app, Catalog and temporary data directory. These changes preserve test assertions and isolated `:memory:` databases; they make teardown run when assertions or setup after acquisition fail. This is a partial remediation, not yet a claim that all integration fixtures have been audited. Remaining review includes file-backed DB/Catalog/HTTP resource ownership, transaction boundaries and wall-clock-derived fixture dates. The second remediation batch (PR #349) additionally moves Catalog cleanup registration ahead of Catalog initialization in ten Catalog integration test fixtures, registers HTTP/Catalog cleanup before provisioning and server startup in the Catalog HTTP tests, and protects the legacy audit-migration fixture's raw SQLite handle. It also replaces a wall-clock-relative expiry timestamp and pins the base dates in the Receivables reconciliation and Posting Rules integration fixtures; the Posting Rules fixture explicitly aligns the seeded Books tax-code version effective date with its fixed invoice date. The shared tax `dateAfter()` helper now uses a fixed base date, and `createTaxEngine` accepts an injectable `now` function (passed through Catalog `taxOptions`) so tax-code activation dates and dated fixtures share the same clock. The BAS, tax-jurisdiction, tax-preset, Receivables tenant and Posting Rules integration scenarios now use fixed dates without mutating immutable tax-version rows. The third through seventeenth remediation batches (PRs [#351](https://github.com/chrissherlock/entry/pull/351), [#352](https://github.com/chrissherlock/entry/pull/352), [#353](https://github.com/chrissherlock/entry/pull/353), [#355](https://github.com/chrissherlock/entry/pull/355), [#356](https://github.com/chrissherlock/entry/pull/356), [#357](https://github.com/chrissherlock/entry/pull/357), [#358](https://github.com/chrissherlock/entry/pull/358), [#359](https://github.com/chrissherlock/entry/pull/359), [#360](https://github.com/chrissherlock/entry/pull/360), [#361](https://github.com/chrissherlock/entry/pull/361), [#362](https://github.com/chrissherlock/entry/pull/362), [#363](https://github.com/chrissherlock/entry/pull/363), [#364](https://github.com/chrissherlock/entry/pull/364), [#365](https://github.com/chrissherlock/entry/pull/365) and [#366](https://github.com/chrissherlock/entry/pull/366)) complete the content-level 73-file fixture/resource audit. The batches make Catalog backup/restore, lifecycle/migration, system cleanup and posting-rule provisioning failure-safe; protect Books/Core/Stock/Assets/Projects/Tax/Treasury and cross-module database setup; and ensure HTTP listeners, app-owned module DBs, identity DBs, Catalogs and temporary directories are closed on both success and failure. Shared helpers register idempotent `t.after()` cleanup before service setup. The audit also confirms per-test in-memory or unique temporary DB isolation, fixed dates/clocks and IDs where required, no uncontrolled wall-clock/random fixture dependencies, and existing real-SQLite commit/rollback evidence (including Catalog audit append rollback, Books journal atomicity and Treasury statement-import rollback). PR [#354](https://github.com/chrissherlock/entry/pull/354) records the intermediate inventory progress; this update records the completed audit. All remediation batches passed the three Node.js shards, PDF receipt integration and Playwright acceptance. Profiling and concurrency benchmark workflows were skipped where expected.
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
| `test/integration/modules/receivables/receivables-module.test.js` | 25 tests / 299 assertion calls; customer and invoice validation, integer-cent totals, tax classification, historical balances/aging, audit, credit limits and group exposure, credit holds/disputes, pending reservations, credit/debit memos, concurrent dispatch, receipt application, write-offs/bad debt and Books acknowledgement/rejection. | Receivables database/service integration suite; all 25 cases remain cohesive at the tenant-aware service boundary. |
| `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js` | 1 test / 132 assertion calls; resolves each tenant's Receivables database and module GUID and verifies Books AR tie-out. | Separate cross-database/tenant reconciliation boundary. |
| `test/integration/modules/receivables/receivables-adjustments-workbench.test.js` | 3 tests / 36 assertion calls; source-level/workbench, API capability and role-gated write checks. | UI/workbench source contract, not a duplicate of service accounting tests. |
| `test/integration/modules/receivables/receivables-http.test.js` | 2 tests / 71 assertion calls; HTTP role gates, Books queueing and audit attribution. | HTTP/API boundary. |
| `test/unit/shared/trusted-event-producer-boundary.test.js` | Shared event-producer authorization policy, including canonical Receivables namespace ownership and rejection of unsigned/cross-namespace producers. | Shared platform policy boundary. |
| `test/migrations/modules/receivables/receivables-legacy-migration.test.js` | 4 tests / 87 assertion calls; dry-run/idempotent legacy migration, destination-ledger scope, deriving balances from posted movements and rehearsal/rollback. | Receivables migration boundary; kept separate from the module service, HTTP and Catalog tenant-lifecycle suites. |
| `test/integration/catalog/receivables-tenant-lifecycle.test.js` | 1 test / 33 assertion calls; tenant isolation, module enable/disable, deletion/recreation and per-tenant outboxes. | Tenant lifecycle; keep separate. |

**Potential overlap requiring careful treatment:** `ledger.test.js` still contains a broad historical Phase 9 workflow for customer invoices, payments, credit memos, AR aging and GL reconciliation. Those business concepts overlap with the modern Receivables tests, but the legacy scenario is wired through the older ledger-integrated Receivables model while the newer suites exercise `apps/receivables` and its tenant-aware service/API lifecycle. This is not demonstrated duplicate execution of the same implementation. It is a migration/compatibility question: establish whether the legacy path is still supported and intentionally tested before retiring or relocating that scenario. Do not simply delete Phase 9 because the newer module has similarly named tests.

### 8.2 Accounting and posting rules: layered coverage, with one oversized historical suite

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/integration/books/accounting-commands-service.test.js`; `test/integration/books/accounting-commands-http.test.js` | 2 tests / 22 assertion calls; command validation, arbitrary-line rejection, tax/period/permission rejection, atomicity, HTTP contracts and idempotent replay. | Command boundary and HTTP contract. |
| `test/unit/books/accounting-integrity-primitives.test.js` + `test/integration/books/ledger-integrity.test.js` | 2 pure tests / 10 assertion calls plus 1 disk-backed integration test / 8 assertion calls; balanced integer-cent lines, immutable mutation rules, and detection of injected ledger corruption. | Pure integrity primitives separated from persisted-ledger verification. |
| `test/unit/modules/loans/loan-interest-audit-engine.test.js`; `test/unit/books/posting-rule-tax-split.test.js`; `test/unit/modules/payroll/payroll-gross-to-net.test.js`; `test/integration/cross-module/investments-posting.test.js`; `test/integration/books/ledger-immutability-triggers.test.js` | 5 extracted regression cases / 18 assertion calls; 11 pure calculation assertions and 7 database/cross-module integration assertions. | Original mixed collection retired after each case was rehomed by execution boundary and domain owner. |
| `test/integration/books/accounting-correctness-suite.test.js` | 4 tests / 19 assertion calls; fixture provenance, AU GST inclusive/exclusive posting-rule splits, partial settlement/reversal/period-lock behavior, and 50-case GST integer-cent conservation using independently derived expected values. | Books database/service release-gate coverage; does not claim to prove the full Leasing measurement engine or broad posting-rule property coverage. |
| `test/migrations/books/posting-rules-v2-v3-forward-migration.test.js`; `test/integration/cross-module/posting-rules-engine.test.js` | 2 tests / 164 assertion calls; v2→v3 migration and backup (5 assertions), plus CRUD/RBAC, control-account ownership, specificity, tax split, preview and real ledger-event posting/rejection (159 assertions). | Migration proof is separate from the API and Treasury→Books integration boundary. |
| `test/integration/books/posting-rule-presets-database.test.js`; `test/integration/catalog/posting-rule-presets-provisioning.test.js` | 3 tests / 17 assertion calls; persistent Books preset seeding/idempotency and Catalog system/module provisioning plus authenticated HTTP seeding. | Direct database/service behavior is separated from tenant provisioning and HTTP acceptance. |
| `test/integration/books/ledger-immutability-control-guards.test.js` | 1 test / 9 assertion calls; opening-balance reversal and control-account guards. | Focused Books database integration regression for a distinct ledger operation. |

The large `ledger.test.js` is a significant architectural outlier: approximately 249 KB, 1,167 assertion calls and 50-plus top-level tests. It spans foundational ledger behavior, authentication and settings, reporting, OCR/files, bank reconciliation, budgeting, fixed assets, AP/AR, inventory, payroll, tutorials, multi-database catalog and deployment controls. It also contains the historical Phase 8/9/10 end-to-end scenarios. This is a strong candidate for **incremental extraction by domain and test layer**, not wholesale consolidation or deletion. Its broad coverage is valuable, but its size makes ownership, failure localization and targeted execution harder.

### 8.3 Outbox: distinguish dispatch mechanics from business replay and webhook guarantees

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` | 8 tests / 48 assertion calls; malformed payloads, retry exhaustion, lease dead-lettering, exclusive claims, stale failure fencing, acknowledgement validation, reserved headers and aggregate ordering. | Shared dispatcher mechanics and concurrency safety. |
| `test/integration/modules/leasing/outbox-recovery.test.js` | 4 tests / 41 assertion calls; timeout-after-commit idempotency-key preservation, permanent rejection and controlled replay, locked-period correction, expired lease reclaim. | Leasing dispatcher recovery state machine; Books acknowledgement is simulated, so retain separate Books inbox/idempotency integration evidence. |
| `test/integration/books/outbox-webhooks.test.js` | 1 test / 20 assertion calls; transactional outbox atomicity, signed webhook delivery, transient retries, dead-letter and replay. | Webhook-specific transactional contract. |
| `test/integration/modules/treasury/treasury-outbox-forecast.test.js` | 4 tests / 24 assertion calls; forecast behavior and Treasury-specific outbox claim/failure handling. | Treasury-owned database/service integration; retains exclusive claim and stale-worker fencing separately from generic shared-outbox tests. |

There is some vocabulary overlap around retry, dead-lettering, lease expiry and stale worker state. The assertions are aimed at different layers: generic shared dispatcher invariants, Books financial replay/recovery, webhook delivery, and Treasury's domain integration. Consolidation should remove repeated setup where practical, not erase these boundary-specific proofs.

### 8.5 Satellite service/database integration placement

The following root-level suites were moved into their owning module directories without changing their service/database test cases or assertions:

| New path | Preserved cases / assertions | Boundary |
|---|---:|---|
| `test/unit/modules/payables/supplier-normalization.test.js` | 1 / 4 | Pure supplier/invoice normalization and discount APR vectors, separated from the database-backed AP workflow. |
| `test/integration/modules/payables/p2p-matching.test.js` | 1 / 7 | Real Payables SQLite service: duplicate prevention, three-way PO/receipt match, exception hold and payment SoD. |
| `test/integration/modules/receivables/receivables-module.test.js` | 25 / 299 | Receivables service persistence, integer-cent accounting, audit, credit control, concurrency, outbox and Books acknowledgement/rejection. |
| `test/integration/modules/loans/loan-outbox-reconciliation.test.js` | 2 / 16 | Loans database/outbox dispatch, producer ownership rejection, retry/dead-letter and control reconciliation. |
| `test/integration/modules/treasury/treasury-balances.test.js` | 2 / 16 | Treasury persisted balances, value-dated cash, virtual buckets and payment SoD. |
| `test/integration/modules/treasury/treasury-outbox-forecast.test.js` | 4 / 24 | Treasury cash forecast and domain outbox delivery, exclusive claim and stale-worker fencing. |
| `test/integration/modules/stock/stock-consumables-engine.test.js` | 2 / 17 | Stock database/service alerts, FEFO micro-cent costing and purchase-to-consumption value conservation. |

The Payables source was mixed-layer: its four pure normalization/APR assertions now live in the unit layer, while its seven SQLite service assertions live in the Payables integration layer. Receivables HTTP, tenant lifecycle, migration and workbench suites remain at their distinct API, tenant/cross-module, migration and UI/workbench boundaries. Treasury route-context/authentication coverage remains an HTTP/API suite. No business assertions were removed.

### 8.4 CI diagnostics: repeated work and missing measurements

The current CI workflow runs the outbox and Receivables files three times: focused, in the isolated per-file pass, and in the full `npm test` run. The diagnostic script uses four-way parallelism and a 90-second timeout per file, but it does not emit per-file duration data on success. It stores logs in a temporary directory and removes that directory on exit; successful per-file logs are not retained as artifacts.

Consequences:
- There is no current per-file runtime baseline in the diagnostic output.
- The focused runs may be useful for early, clearly labelled failure signals, but their incremental value and time cost are not quantified.
- The per-file stage can identify a file that hangs or fails in isolation, but it cannot by itself diagnose cross-file shared-state/order failures.
- The final full-suite pass remains necessary to detect interactions that isolated processes cannot expose.

**Recommendation:** add timing and a concise machine-readable summary to the diagnostic script before changing CI grouping. Preserve failure logs as artifacts (or print bounded excerpts) and record the exact failing file and exit classification. Then compare CI duration and diagnostic usefulness over several runs. Do not remove focused checks until this evidence exists.

## 9. Confirmed next actions

1. The file/path/layer/domain/purpose register now covers all 227 Node test files. Continue assertion-level content review separately; do not infer that every production enforcement branch has been exhaustively proven from path mapping alone.
2. Treat the historical Phase 8/9/10 scenarios in `ledger.test.js` as migration/legacy-path questions, not proven duplicates. Trace their imports and supported status before changing them.
3. Design a staged extraction plan for `ledger.test.js`, beginning with clear domain boundaries and preserving all existing assertions.
4. Add runtime reporting to `ci-diagnose-test-files.sh` and retain useful failure evidence; measure before modifying repeated CI execution.
5. Build the invariant-to-test matrix before proposing any deletion or merge. In particular, keep the separate Receivables tenant, migration, Books tie-out and HTTP proofs visible.


## 10. Deeper content review — RBAC/SoD and request tracing

### 10.1 RBAC and SoD: broad architecture coverage plus focused hardening regressions

The reviewed files contain several tests that mention the same broad topics (module grants, actor permissions, SoD, tenant guards), but the test titles and assertions show different boundaries and historical regression targets.

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/unit/shared/per-module-rbac-sod.test.js` | 11 tests / 65 assertion calls; job-role templates, specialist-role tier compatibility, inactive grants, conflict detection, owner-tier protection, legacy-role mapping and waiver validation. | Pure policy/SoD model. |
| `test/integration/catalog/per-module-rbac-sod-http.test.js` | 1 test / 22 assertion calls; HTTP RBAC catalog, preview/enforcement, hard-blocks, waivers and audit lifecycle. | Catalog HTTP integration. |
| `test/unit/shared/actor-permission-fail-closed.test.js`; `test/integration/catalog/sod-and-rbac-http.test.js` | 2 tests / 7 assertion calls; null/undefined actor fail-closed behavior and prevention of user API bypass of SoD enforcement. | Focused fail-closed regression checks. |
| `test/integration/cross-module/satellite-roles-and-core-rbac.test.js` | 1 test / 11 assertion calls; satellite operational/domain role enforcement and Core actor/RBAC/tenant guards. | Satellite/Core boundary. |
| `test/integration/cross-module/security-issue-71-module-access-and-sod.test.js` | 1 test / 19 assertion calls; disabled-module and ungranted-user denial across newer routers, actor spoofing and server-side Treasury governance mode. | Cross-router module-access boundary. |
| `test/integration/catalog/wave1-auth-hardening.test.js` | 1 test / 15 assertion calls; grouped authentication hardening regressions. | Historical issue bundle; inspect its exact assertions before considering extraction. |
| `test/integration/cross-module/security-boundary-http.test.js` | 1 test / 8 assertion calls; satellite CSRF, diagnostics RBAC, accounting-command RBAC and posting-rule admin scoping. | Cross-cutting endpoint security regression bundle. |
| `test/integration/cross-module/erp-guid-and-sod-architecture.test.js` | 1 test / 55 assertion calls; ERP identity, module registry/database migration, request ERP context and three-tier dual-duty SoD. | Foundational architecture and tenant/ERP isolation. |

**Potential consolidation concern:** the one-test historical wave bundles and broad issue-specific security tests make it difficult to see which invariant each assertion protects. They should be decomposed only where an assertion has a clear independent owner and the extracted test can retain the same setup and negative-path coverage. The current evidence does not establish duplicate tests: similar terms are used at different layers (permission model, router authorization, satellite boundary, ERP identity and historical regression). A future matrix should map each test to a precise invariant and source enforcement point before any movement.

### 10.2 Request tracing: propagation, persistence, authorization and UI are separate layers

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/unit/shared/request-tracing.test.js` | 11 in-memory unit/component tests covering async correlation, tenant-scoped search, retention, ID validation, W3C parent correlation, redaction, storage-failure fallback, span restoration and Books ledger-context binding. | Shared tracing and request-context component behavior. |
| `test/integration/core/request-tracing-store.test.js` | 2 tests covering worker-backed visibility and detached background persistence. | Durable trace-store integration. |
| `test/integration/core/database-schema-transactions.test.js` | 24 tests covering real SQLite DDL commit/rollback, nested savepoints and caller-owned transaction preservation across module schemas. | Shared database integration. |
| `test/integration/core/request-trace-store.test.js` | 10 tests / 46 assertion calls; durable trace persistence across store instances, tenant filtering, pruning, event caps, retention, bounded worker queue, downstream lookup, correlation retention, v3 migration and batched worker cleanup. | Core diagnostics database/worker integration; complements the smaller worker-backed visibility/background-persistence suite. |
| `test/integration/catalog/request-tracing-auth.test.js` | 8 tests / 28 assertion calls; catalog-admin versus tenant isolation, unauthenticated access, sanitized export and audit permission. | API authorization and tenant isolation. |
| `test/integration/catalog/catalog-trace-store-option.test.js` | 1 test / 2 assertion calls; Catalog service creation with durable trace storage disabled does not create a `traces.db` file and exposes a null trace store. | Catalog database/service integration; validates the explicit no-trace-store construction option. |
| `test/unit/shared/api-client-tracing.test.js` | 5 tests / 29 assertion calls; browser client correlation ID, server trace/request IDs, network-only errors and concurrent request correlation. | Browser-to-server correlation boundary. |
| `test/integration/core/request-tracing-ui.test.js` | 1 test / 8 assertion calls; diagnostics UI filters, timeline and protected API integration. | UI wiring and source/markup contract. |

| `test/integration/books/ledger-event-idempotency-tracing.test.js` | 2 tests / 20 assertion calls; idempotent replay versus payload conflict and signed first-party event enforcement. | Ledger-event trust/idempotency boundary, not a general trace-store test. |

These suites form a plausible end-to-end trace chain, but each protects a different failure boundary. They should be cross-linked in the invariant matrix rather than combined into a single large test file. The UI test is source-coupled; assess whether it verifies meaningful rendered behavior or only implementation strings before changing it.

### 10.3 Revised findings

- No exact duplicate test has been demonstrated in the RBAC/SoD or tracing clusters reviewed here.
- Historical issue/wave bundles may be candidates for decomposition and clearer test naming, but moving tests is not itself a consolidation win.
- The tracing cluster has a useful layered shape (client → middleware/runtime → storage → authorization/UI → ledger-event integration). Preserve that separation while making the end-to-end invariant links explicit.
- The RBAC cluster should be mapped by enforcement layer and actor context, not grouped solely by shared words such as `role`, `permission` or `SoD`.


## 11. Deeper content review — Lease and Loan

### 11.1 Lease suites: separate accounting tiers, with a repeated migration setup

The reviewed Lease/novated-lease tests cover different concerns:

- `test/integration/modules/leasing/leasing-remediation-tier1.test.js` (5 tests / 46 assertion calls): AASB 16 initial right-of-use recognition, persisted schedule classification/versioning, current/non-current reclassification, contract modification and statutory disclosures. Wave 0.5 asserts exact restoration PV, day-one ROU journal lines, current/non-current reclassification, scope reduction, term extension, CPI remeasurement and early-termination outputs.
- `test/integration/modules/leasing/leasing-remediation-tier2.test.js` (3 / 26): ROU asset capitalization/retirement, finance and operating subleases, FX remeasurement, IBR curve, simulation and critical-date alerts.
- `test/integration/cross-module/commercial-leasing-workflow.test.js` (1 / 29): commercial contract lifecycle and actual Books journal posting/reversal.
- `test/integration/modules/leasing/entry-leasing-module-http.test.js` (3 / 61): module RBAC/SoD, accounting and operational route guardrails, and actor/entity spoofing protection.
- `test/migrations/modules/leasing/novated-lease-import.test.js` (1 / 9): idempotent migration of legacy novated leases into the Leasing schema from the Books database origin.
- `test/integration/cross-module/entry-erp-leases-extraction.test.js` (1 / 18): ERP shell extraction, isolated database, migration and Entry DB write isolation.
- `test/unit/modules/leasing/novated-lease-engine.test.js` (4 / 31): Entry.Lease-owned novated calculations, schedules, tax, GST/pool reconciliation and confirmation parsing.
- `test/legacy/books/novated-lease-service.test.js` (1 / 10): SQLite packaging account, linked residual/pool balances, settlement and tax report.
- `test/integration/books/novated-lease-http.test.js` (1 / 11): vehicle PATCH before/after diffs and diff-based audit log.
- `test/integration/cross-module/novated-midterm-onboarding.test.js` (2 / 15): mid-term onboarding residual calculations and Books opening-balance/reversal behavior.
- `test/unit/shared/canonical-leasing-registration.test.js` (1 / 5): canonical Entry.Lease registration points to `/leasing`.
- `test/legacy/module-compatibility/canonical-leasing-compatibility-http.test.js` (1 / 16): Catalog provisioning, diagnostics and `/leases` deprecation compatibility adapter.
- `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js` (1 / 21): old `apps/leases` schedule UI/API; non-zero amount validation and audited create/edit/delete diffs.
- `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` (1 / 5): lossless idempotent migration from the old Lease app database.

### 11.2 Shared novated migrator, distinct legacy database origins

The migration tests `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` and `test/migrations/modules/leasing/novated-lease-import.test.js` import and call the same `migrateLegacyNovatedToLeasing` helper from `apps/leasing/migrate-novated.js`, but their source databases are different. The canonical consolidation test uses `openLeaseDatabase()` from `apps/leases/db.js` (the old dedicated Lease module database); the migration test in `test/migrations/modules/leasing/novated-lease-import.test.js` uses `createDatabase()` from `src/models/ledger/db.js` (the original Books database, which installs the legacy novated schema through `ensureNovatedLeaseSchema`). Both legacy origins contain the old novated tables, but they represent separate real migration entry points. The repeated idempotence checks are therefore not sufficient evidence of duplicate coverage.

However, the assertions are not wholly interchangeable:
- The Books-origin test creates one legacy packaging account and one vehicle, then verifies the richer NOVATED mapping: one contract/deed, schedule and transaction counts, residual value, schedule amount/FBT mapping, pool balance and a second-run idempotence result.
- The old Lease-app-origin test creates one packaging account and one vehicle, then verifies one migrated contract, its `LESSEE` role, the `NOV-MIG-` marker shape and a second-run idempotence result. It does not seed or verify schedules or pool transactions, and it does not prove module registration or HTTP compatibility; those are separate test boundaries.

**Decision: retain both migration tests.** They exercise the same migrator from two different legacy database origins: the original Books database and the old `apps/leases` database. Their idempotence assertions are not duplicate coverage because each source is a distinct migration entry point. Do not consolidate their fixtures or remove either origin until the corresponding source database is explicitly retired.

**Important evidence limit — these are not migration-safety proofs.** Both fixtures contain only one packaging account and one vehicle. The Books-origin fixture seeds only vehicle-attributed schedule/event rows; neither test covers account-level rows with NULL vehicle attribution or multiple vehicles. Neither proves source-database-aware migration identity, partial-migration rollback, verified pre-migration backup, full row/key reconciliation, fresh provisioning or recovery. The current importer must not be treated as safe for personal/tutorial databases on the strength of these tests. [#159](https://github.com/chrissherlock/entry/issues/159) and its profile-level implementation slice [#402](https://github.com/chrissherlock/entry/issues/402) own the replacement data model and migration work; expand/replace these tests at that implementation boundary before enabling the importer.

The canonical Novated calculation engine now lives in `test/unit/modules/leasing/novated-lease-engine.test.js` and is owned by `apps/leasing`. The legacy Books service test remains in `test/legacy/books/novated-lease-service.test.js`, and the legacy Books HTTP PATCH test remains in `test/integration/books/novated-lease-http.test.js`; both exercise the legacy `src/models/finance/novated-lease.js` implementation. The mid-term onboarding workflow is separately classified under `test/integration/cross-module/novated-midterm-onboarding.test.js` because it composes the old Lease database with Books opening-balance posting and reversal. Similar novated business terms therefore span distinct implementations and boundaries; retain each until #159 verifies canonical Personal-profile parity and disposition.

### 11.3 Loan suites

- `test/unit/modules/loans/loan-audit-engine.test.js`: pure daily balance timeline, offset cap/weight, effective-dated rate, day-count and statement-reconciliation calculations.
- `test/integration/modules/loans/loan-audit-service.test.js`: Books/Loan SQLite-backed facility and schedule persistence, what-if isolation, statement reconciliation and proof that schedule calculation does not mutate the authoritative Books journal.
- `test/unit/modules/loans/loan-interest-audit-engine.test.js` (4 / 18): separate micro-cent daily accrual, offset carry-forward, statement variance classification, transfer correction and payoff simulation.
- `test/integration/modules/loans/loan-remediation-tier1.test.js` (4 / 39): revolving facility headroom, syndicate splits, commitment fees, current/non-current reclassification, covenant breach, modification/extinguishment and disclosure. Wave 0.5 asserts exact ACT/365 fee, loan reclassification and AASB 9 non-substantial/substantial modification PV and write-off amounts.
- `test/integration/modules/loans/loan-remediation-tier2-kestrel.test.js` (2 / 25): covenants, hedge sensitivity, collateral, FX/intercompany elimination and operational refinance/reset/period-end tools.
- `test/integration/modules/loans/loan-outbox-reconciliation.test.js` (2 / 16): loan interest event dispatch, producer ownership rejection, dead-letter/retry and control reconciliation.

Assertion-level review finds no duplicate suite or repeated golden-vector block across these six files. The two audit engines are distinct implementations: `loan-audit-engine.js` builds daily schedules from Books journal entries and is exercised directly and through the persistent `loan-audit-service.js` adapter; `interest-engine.js` is a separate micro-cent consumer-loan engine using Treasury daily balances and supports transfer correction/payoff simulation. The service integration adds persisted schedule rows, what-if non-mutation, statement reconciliation and Books journal isolation rather than repeating the pure calculation contract. Tier 1 exercises corporate-facility headroom/syndication/commitment fees, current/non-current reclassification and covenant treatment, AASB 9 modification/extinguishment and statutory disclosure. Tier 2 exercises hedge exposure/sensitivity, covenant certificates, collateral, FX/intercompany elimination and operational refinance/reset/period-end tools; the shared corporate-debt service does not make these separate workflows duplicates. The outbox suite separately proves producer ownership, Books dispatch response handling, dead-letter/retry and trace context. No test or assertion consolidation is justified. The pre-period offset carry-forward edge case complements rather than replaces the ACT/365 scenarios.

### 11.4 Action

Retain the two novated migration tests because they cover separate legacy source database origins, despite sharing the migrator. Do not combine Tier 1/Tier 2 or Lease/Loan suites merely because they share accounting standards or historical remediation naming.


## 12. Deeper content review — Core, onboarding, integrations and retirement

### 12.1 Core bounded-domain tests

The Core suites are mostly intentionally split by service boundary:

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/integration/core/core-api-http.test.js` | 1 test / 25 assertions; six Core specification acceptance paths over the HTTP API. | Core HTTP integration. |
| `test/integration/core/core-db-schema.test.js` | 1 / 4; bounded-domain schema, user_version and append-only audit triggers. | Schema contract. |
| `test/integration/core/core-governance.test.js` | 1 / 8; multi-user SoD, sole-trader self-attestation and personal-book governance. | Governance service. |
| `test/integration/core/core-idempotency.test.js` | 1 / 7; replay matching payloads, reject mismatches. | Idempotency service. |
| `test/integration/core/core-parties.test.js` | 1 / 8; one canonical party with multiple roles and verified payment rail. | Party master. |
| `test/integration/core/core-reference-data.test.js` | 1 / 13; evidence provenance, exact FX conversion and research-to-verified lifecycle. | Reference/evidence service. |
| `test/integration/core/core-audit.test.js` | 1 / 5; SHA-256 audit chain append and verification. | Core audit service. |
| `test/integration/core/core-onboarding-discovery.test.js` | 3 / 24; frequency normalization, sinking-fund reserve math, dual-profile question packs and discovery state transitions. | Onboarding discovery service. |
| `test/integration/core/core-onboarding-sufficiency.test.js` | 2 / 21; staging ingestion, calibration, sufficiency gate and business owner-drawings. | Onboarding readiness service. |
| `test/integration/core/core-onboarding-cutover.test.js` | 1 / 19; atomic cutover, known-gaps override, opening journal, refinement queue and linked true-up. | Onboarding cutover service. |

The Core tests share the same database/service family but assert different bounded-domain invariants. Their separation is a useful architecture signal, not needless fragmentation.

### 12.2 Onboarding overlap: same lifecycle, different enforcement layer

Three tests touch cutover:

- `test/integration/core/core-onboarding-cutover.test.js` tests the Core onboarding service's atomic cutover and linked Books true-up.
- `test/unit/books/cutover-controls.test.js` tests pure Books cutover authority: verified opening balances, provisional loan/lease treatment, explicit override permission, reason and audit.
- `test/integration/cross-module/layer1-dual-ui-onboarding-integration.test.js` exercises the HTTP journey from UI preferences through discovery, staging, cutover and a real Books journal.

They overlap in lifecycle vocabulary but not in the same implementation boundary. Keep all three. The invariant matrix should link their shared lifecycle while naming the different guarantees.

### 12.3 Cross-module integration tests

The four `layerN-*-integration.test.js` files are each one deliberately broad end-to-end scenario:

- Layer 1: dual UI, Core onboarding and Books opening/true-up.
- Layer 2: Treasury offset feed, Loan interest audit and Books outbox/control reconciliation.
- Layer 3: Payables, Books, Payroll, Stock and Tax.
- Layer 4: Projects, Investments, Assets and Books.

These are cross-module acceptance paths. They should not replace module-local tests. Issue #135 remains the place to strengthen missing intermediate business-transition assertions inside these paths; consolidation must not reduce their end-to-end assertions.

The separate `test/integration/books/integration-identities-http.test.js` covers service-token identities, scopes, revocation, expiry and audit attribution. `test/integration/books/integration-observability.test.js` covers cross-service correlation, external-reference reconciliation and operational metrics. These are platform integration contracts, not duplicates of the four business-domain journeys.

### 12.4 Legacy operational-retirement tests: historical coverage, not current safety authority

Three tests are now grouped under `test/legacy/operational-retirement/`. Their folder records historical implementation ownership only; it does not endorse the superseded four-stage retirement process:

- `test/legacy/operational-retirement/legacy-operational-retirement.test.js` covers the temporary legacy route guard's successor headers and write-freeze mode.
- `test/legacy/operational-retirement/legacy-operational-retirement-stage4.test.js` covers the old archive helper, its SHA-256 envelope, drop preconditions, dry-run/table removal and final route-disable mode.
- `test/legacy/operational-retirement/legacy-retirement-readiness.test.js` covers the old parity inspector's readiness calculation against its configured legacy-table list.

These tests are **not three current retirement safety gates**. Issue [#159](https://github.com/chrissherlock/entry/issues/159) supersedes the staged public sunset/write-freeze/parity-window design. The old Stage 4 helper and readiness result are explicitly non-authoritative: their Loan/Lease table inventory is stale and must not authorise destructive schema work. Keep the assertions intact while the corresponding obsolete production code remains in the repository, but treat these suites only as temporary historical implementation coverage pending #159. The move is a placement correction, not approval of the old staged process. When #159 removes the obsolete guard/parity/drop machinery, retire these tests with that code and replace them with tests for the actual one-off local-database migration: verified pre-migration backup, accurate current table inventory, row migration/classification, reconciliation, fresh provisioning, rollback/recovery and safe schema upgrade.

This classification correction does not claim those replacement migration guarantees are implemented or tested.

### 12.5 Tax, BAS and FX: conceptual overlap versus implementation overlap

The tax/BAS tests share concepts but use different engines and persistence models:

- `test/integration/books/bas-snapshots-and-cash-gst.test.js` exercises the ledger-backed `bas-snapshots.js` worksheet/persistence adapter, which calls the shared `cash-gst-engine.js` calculation and snapshot primitives; it tests worksheet generation, SQLite UPDATE/DELETE immutability triggers, snapshot hash verification, and persisted post-lodgement adjustment provenance (source transaction, deltas, actor and reason).
- `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js` uses `cash-gst-engine.js` to test payment-date allocation across periods, partial-payment cent conservation, mixed taxable/GST-free allocations, refunds/bad debt and the exact 7-cent/3-cent-GST four-payment vector. Its snapshot-helper test is now scoped to pure deterministic hashing, object freezing, invalid-input rejection and delta rounding; it no longer repeats the ledger adapter's happy-path persistence assertions.
- `test/integration/books/tax-presets-vectors.test.js` tests jurisdiction presets, effective-date vectors, rounding and reversal.
- `test/integration/modules/tax/tax-redraw-workpaper.test.js` tests loan redraw classification and locked-period workpaper behavior.
- `test/integration/books/tax-deductible-giving.test.js` tests DGR donations, refunds, receipts and reporting.

The BAS tests share the same underlying `cash-gst-engine.js` primitives, but exercise different layers: the focused test validates pure calculation/allocation and snapshot primitives, while the ledger-backed test validates the Books worksheet/persistence adapter and durable adjustment records. This is a real assertion-overlap candidate at the snapshot/hash/adjustment primitive level, but the wrapper test must retain proof of persisted ledger-facing behavior. Compare exact assertions before deciding whether any primitive-level assertion can be removed; do not merge the suites wholesale.

FX is similarly layered: `test/integration/books/fx-service.test.js`; `test/integration/books/fx-http-api.test.js` covers money parsing, BigInt rounding, rate service and HTTP/RBAC; `test/integration/books/fx-revaluation-and-consolidation.test.js` uses the real Books SQLite ledger to prove period-end unrealized revaluation posts a balanced journal, complementing the pure realized-FX/consolidation unit suite; `test/integration/books/journal-line-transaction-currency.test.js` covers persisted transaction-currency provenance. These are complementary layers.

### 12.6 Other reviewed boundaries

- Treasury: statement import and immutable evidence, value-dated balances/virtual savings buckets, outbox dispatch and service-token attribution are separate.
- Security: API token/idempotency, authentication/password policy, CSP, parser/path safety, SSRF and initial setup are distinct threat surfaces. The historical phase bundles are candidates for clearer names and invariant links, not presumed duplicates.
- Module identity and governance: `test/architecture/module-registry/module-registry.test.js` proves canonical ID/legacy-alias normalization, strict unknown/ambiguous rejection and external identity syntax; `test/architecture/domain-ownership/domain-ownership-boundaries.test.js` proves authoritative writer/read boundaries and non-overlapping operational owners; `test/architecture/module-registry/module-lifecycle-governance.test.js` checks spec-to-registry one-to-one mapping, runtime mounts, availability/completeness/verification metadata, dependency graph and shell catalogue. These share registry/ownership data but assert different contracts. `test/integration/catalog/module-governance-http.test.js` separately proves per-system enable/disable, discovery and live route denial/re-enable plus diagnostics over HTTP. `test/contracts/manifests/module-manifest-openapi-events.test.js` checks static module manifests and published event API documentation, while `test/integration/cross-module/module-architecture.test.js` exercises external module registration, scoped identity posting and preservation of financial history after disable. No assertion-level duplicate was found across these identity, ownership, metadata, runtime, contract and end-to-end boundaries.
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
| Legacy retirement | Three tests under `test/legacy/operational-retirement/` exercise the superseded deprecation/write-freeze/archive/drop/parity implementation; the Stage 4/readiness table inventory is stale and non-authoritative. | **Historical implementation coverage only, not current safety gates.** Their folder placement does not endorse the old workflow. Retain only while the old code remains; retire alongside it under #159 and replace with tests for verified local-database migration, backup, reconciliation and recovery. |
| RBAC and tracing clusters | Similar terms but different enforcement/storage/client layers. | **Keep separate.** Improve naming and invariant mapping. |

No test or assertion has been removed, moved or weakened in this review.

## 14. Remaining review work

The legacy/compatibility pass is coordinated with active retirement work rather than treating every historical test as a permanent compatibility promise. Placement/classification batches #411–#416 are complete; the remaining migration-safety implementation is owned by #159/#402.

- Keep the two novated migration suites distinct: one imports from the legacy Books database; the other imports from the old `apps/leases` database. Both use the same migrator but prove different source-database origins. Their current one-account/one-vehicle fixtures do not prove shared-profile or recovery safety; #402 must replace/extend them before the importer is enabled.
- Keep the Phase 1–10 legacy Books acceptance suite intact. Assertion-level review of Phases 7–10 confirms partial canonical overlap only: Assets covers fixed-asset depreciation/disposal but not the legacy prepaid/deferred amortization schedules; Payables covers P2P matching and SoD approval but not the legacy multi-bill payment/AP Aging-to-GL workflow; Receivables covers invoices, credits, aging and bad-debt workflows but has no customer-statement test; Stock/Payroll tests cover warehouse/consumables and gross-to-net/SoD, not the legacy Books-backed FIFO/weighted-average COGS and payroll CSV-import workflow. These are not equivalent replacements.
- Keep legacy Commercial service accounting distinct from its Books HTTP authorization test. No canonical Commercial module owner is present in the current app tree; do not retire the service test based on similar names.
- The three old operational-retirement tests now sit under `test/legacy/operational-retirement/` as temporary historical implementation coverage only. Their staged process is superseded by #159 and their table inventory is not safe as a migration authority.
- The canonical Leasing compatibility HTTP suite now sits under `test/legacy/module-compatibility/` for the old `/leases` surface. Retain it until #159 verifies Personal-profile parity in `apps/leasing` and removes the old app/adapter; the adapter is not a second canonical module.
- Preserve test bodies/assertions unless a separate implementation change replaces them with equivalent or stronger evidence.

The placement portion of Wave 5 is complete. The separate Wave 5 migration-safety acceptance remains open until #402 delivers the profile-level migration, backup, row disposition, reconciliation, fresh provisioning and recovery guarantees with tests for both supported source origins. The full assertion-level audit across all remaining test clusters is still in progress.


## 15. Invariant matrix

The first working invariant-to-test map is now maintained separately at `devdocs/testing/test-invariant-matrix.md`. It maps reviewed accounting, security, Core/onboarding, integration, specialist-module, UI and diagnostics invariants to their current test evidence and enforcement boundaries.

The matrix now has an invariant/purpose row for all 227 test files. It remains provisional about the completeness of production enforcement proof: rows distinguish reviewed test evidence from source-level verification still required. It is not a coverage percentage claim and does not authorise broad test removal or a global coverage gate.


## 16. Deeper content review — platform contracts, parsers, reporting and specialist modules

### 16.1 Platform and architecture contracts

| File | Observed scope | Review conclusion |
|---|---|---|
| `test/integration/books/audit-chain-and-export.test.js` | 2 tests / 11 assertion calls; Books SQLite audit-chain sealing/tamper detection and auditor export bundle/hash, including chart of accounts and trial balance. | Books ledger audit/reporting integration; distinct from Core request-trace and Catalog audit stores. |
| `catalog-audit-events.test.js` | 5 tests / 24; append-only hash chain, request context/redaction, cursor search, tamper detection and transaction participation. | Catalog audit store. |
| `test/migrations/catalog/catalog-audit-legacy-migration.test.js` | 1 test / 11 assertion calls; migrates alpha Catalog audit rows into the structured stream, drops the legacy table and verifies the resulting hash chain. | Catalog migration; distinct from ongoing audit-store behavior and API integration. |
| `catalog-database-inventory.test.js` | 12 tests / 108; scoped read tokens, transactional audit rollback, enabled/provisioned state, inventory filters, HTTP authorization, archive/tutorial representation, audit export and migration. | Catalog inventory/admin API and structured audit integration. |
| `test/integration/runtime/readiness-api.test.js` | 1 / 23; multi-database ready/degraded/unready states, system targeting and safe diagnostics. | Runtime readiness API. |
| `test/unit/shared/runtime-config-health.test.js` | 4 tests / 33 assertion calls; runtime config validation, liveness middleware and readiness evaluation. | Runtime policy unit tests. |
| `test/integration/runtime/runtime-lifecycle.test.js` | 3 tests / 16 assertion calls; DB/HTTP lifecycle coordination, graceful shutdown and cleanup timeouts. | Runtime lifecycle integration. |
| `test/integration/runtime/readiness-http.test.js` | 1 test / 14 assertion calls; mounted `/readyz` behavior with raw DB and Catalog plus security headers. | Runtime HTTP/API integration. |
| `test/contracts/api/openapi-spec.test.js`; `test/integration/books/openapi-contract-workflow.test.js` | 2 tests / 53 assertions; selected OpenAPI 3.1 document/schema/security/route checks (10; not a full OpenAPI validator) and live spec parity, public/protected endpoint behavior, authenticated command outcome, idempotent replay/mismatch, durable command log, exact trial-balance lines/totals and independent ledger-summary balance (43). | Static API contract proof is separate from HTTP/API integration. The live workflow now verifies the documented command contract through persistence and reporting; full OpenAPI schema validation remains a separate gap. |
| `test/architecture/module-registry/module-registry.test.js` | 3 / 23; canonical aliases, rejection of unknown/ambiguous IDs and third-party integration identities. | Registry identity contract. |
| `test/architecture/module-registry/module-lifecycle-governance.test.js` | 6 tests / 44 assertion call sites; specification-to-registry one-to-one mapping, runtime mounts, availability/completeness/verification dimensions, generated ERP shell catalogue and Payables hybrid ownership metadata. | Source-level module lifecycle and registry governance; does not replace live HTTP or route authorization integration tests. |
| `test/integration/cross-module/module-architecture.test.js` | 1 / 9; external module registration, sample POS posting and preservation of history on disable. | Extension lifecycle integration. |
| `test/architecture/domain-ownership/domain-ownership-boundaries.test.js` | 5 / 42; canonical owner, read/write authority and Books/satellite placement criteria. | Architecture/source-level contract. |
| `test/architecture/docs-governance/docs-lifecycle-governance.test.js` | 3 / 14; authoritative roadmap links and plan metadata/supersession validity. | Repository documentation governance, not product runtime. |
| `test/contracts/manifests/compatibility-matrix-drift.test.js` | 1 / 10; compatibility matrix, OpenAPI, Books docs and live schema version drift. | Cross-artifact compatibility contract, including runtime Books schema version. |
| `test/migrations/shared/schema-versioning.test.js` | 1 test / 12 assertion calls; multi-database forward migration, pre-migration backup, dry run and schema version guards. | Shared schema migration boundary. |
| `test/migrations/books/current-schema-baseline.test.js` | 1 test / 4 assertion call sites; fresh Books databases start directly at the complete current schema version 6. | Fresh-install baseline, distinct from the v5→v6 upgrade and unsupported v1 rejection paths. |
| `test/integration/catalog/versioning-compatibility-http.test.js` | 1 test / 12 assertion calls; compatibility matrix, Catalog diagnostics API and backup/restore version guards. | Catalog HTTP/API integration. |

These audit suites have a shared hash-chain concept but different authoritative stores and transaction owners (ledger, Core and Catalog). Do not combine their test fixtures or infer that one chain implementation proves the others. A future shared hash primitive could be considered only after the production storage contracts and failure semantics are compared.

### 16.2 CSV and bank statement parsing

- `test/unit/shared/shared-csv.test.js` tests the reusable `packages/shared-csv` tokenizer: quoted delimiters, escaped quotes, embedded newlines and physical line ranges, BOM/CRLF, malformed quotes, NUL bytes and input-size limits.
- `test/unit/books/statement-parsers-and-fingerprinting.test.js` tests QIF and SWIFT MT940 parsing, deterministic overlap fingerprints and Books reconciliation CSV field parsing with quoted multiline narration.
- `test/unit/modules/treasury/statement-csv.test.js` verifies Treasury CSV schema normalization over the shared tokenizer; `test/integration/modules/treasury/statement-import-reconciliation.test.js` verifies the persisted statement-import, matching, reconciliation and AR-settlement lifecycle.

The Books reconciliation CSV path already uses `packages/shared-csv/index.js` (`parseCsvRecords`). QIF/MT940 parsing and deterministic overlap fingerprinting remain Books-specific; they are not duplicate CSV tokenization. The shared tokenizer, Books parser and Treasury schema adapter have distinct responsibilities. No tokenizer migration or consolidation is indicated; retain all three unit suites and the separate persisted Treasury integration suite.

### 16.3 Reporting and shared dimensions

- `test/integration/books/gaap-reporting-spec.test.js` uses independently calculated fixture totals to verify trial balance, income statement and reporting across accruals, reversals, period boundaries and year-end close.
- `test/integration/books/books-reporting-extensions.test.js` covers dimensional P&L/balance-sheet filtering, direct cash-flow reconciliation and multi-scenario budgets.
- `test/integration/books/bank-rules-and-transfers.test.js` covers persisted bank categorization rule CRUD/priority/regex/amount bounds and equal-and-opposite transfer pairing precedence.
- `test/integration/books/accounting-correctness-suite.test.js` records standard/jurisdiction/policy-version/reviewer fixtures and verifies GST inclusive/exclusive treatment, reversal/partial-settlement/period-lock controls and integer-cent conservation.
- `test/integration/books/journal-line-transaction-currency.test.js` verifies the Books schema version and persisted transaction-currency/FX provenance alongside functional-currency journal balances.
- `test/integration/books/shared-dimensions.test.js` exercises project/location/external references through the HTTP API, dimensional reporting and historical interpretability after archival.
- `test/integration/books/expense-business-metadata.test.js` covers optional merchant/business normalization, suggestions and aggregation.

These overlap in reporting outputs only at a broad level. GAAP fixture correctness, dimensional filtering and shared-dimension lifecycle are separate guarantees.

### 16.4 Specialist modules and legacy accounting paths

- Investments: `test/unit/modules/investments/investment-precision-boundary.test.js` tests pure BigInt parsing/rounding, fractional-share settlement, multi-lot proceeds allocation and portfolio-control arithmetic using `src/models/investments/precision-boundary.js`; the same pure helpers are consumed by `apps/investments/service.js`. `test/integration/modules/investments/investments-stage1-mvp.test.js` tests persisted FIFO buy/partial-sell, multi-lot residual basis and fractional-unit FX behavior in the module database. One exact fractional-FX buy vector (3.33333333 units × USD 100.123456 × 1.525000) intentionally appears in both unit and service integration coverage: the unit case proves `computeTradeSettlementCents()` arithmetic, while the service case proves `recordBuyTrade()` persists the resulting gross/net settlement and lot cost basis before a subsequent partial sale. Keep that one shared golden vector as a cross-layer wiring check; it is not a duplicate service implementation. The integration suite's other FIFO, residual-lot and FX sale vectors are distinct. `test/integration/cross-module/tieout-and-investments-accounting.test.js` uses that same `apps/investments` service/database but adds the Books boundary: pending-outbox control-account tie-out, historical as-of balances, outbox event dispatch and balanced journal posting. It is not an older legacy Books implementation. These are distinct unit, module-persistence and cross-module consumer layers; keep them separate rather than consolidating similar FIFO/cost-basis assertions.
- Commercial: `test/legacy/books/commercial-transaction-lifecycle.test.js` covers the legacy Books service's Sales and Purchase lifecycles through partial delivery/receipt, GL invoice, credit note and three-way match; `test/integration/books/commercial-rbac-http.test.js` covers endpoint role gates, while `test/legacy/books/commercial-lifecycle-accounting.test.js` covers delivered-quantity invoice/credit-note accounting. The service workflows and HTTP authorization remain distinct boundaries; the two service suites cover different lifecycle invariants.
- Stock: `test/integration/modules/stock/multi-location-warehouse-workflow.test.js`, `test/integration/modules/stock/warehouse-landed-cost.test.js` and `test/integration/modules/stock/stock-valuation-vectors.test.js` all exercise the same authoritative `createWarehouseEngine()` in `apps/stock/warehouse-engine.js`, but prove distinct cases. `warehouse-landed-cost` protects the negative-stock-value guard and the equal-weight 100-cent 34/33/33 largest-remainder tie-break; `stock-valuation-vectors` proves uneven value-weighted 70/8/23 and quantity-weighted 17/50/34 allocations, persisted totals, partial-transfer value and adjustment rounding; `multi-location-warehouse-workflow` proves lot-scoped freight allocation across two SKUs/locations, UoM conversion, value-neutral transfer and reorder behavior. `stock-consumables-engine.test.js` separately covers FEFO micro-cent depletion and alerts. Shared algorithm does not mean duplicate assertions; keep all cases.
- Projects: `test/integration/modules/projects/projects-profitability-service.test.js` covers persisted quotes, billable time/expenses, WIP billing and exact project margin; `test/integration/modules/projects/projects-profitability-http.test.js` retains the HTTP report boundary; `test/integration/modules/projects/projects-wbs-job-costing.test.js` covers CapEx/OpEx gates, WIP and EVM calculations; `test/integration/modules/projects/job-costing-time-entry.test.js` verifies exact-cent BigInt time-entry totals. These are workflow/report API versus project-accounting engine tests.
- Assets: `test/integration/modules/assets/assets-register-depreciation.test.js` covers exact-cent depreciation, residual floors, final-period caps and disposal gain/loss/outbox payload; `test/integration/modules/assets/asset-disposal-outbox.test.js` separately proves event identity/type and, with an injected SQLite trigger failure, rollback of the asset state when outbox insertion fails. Shared `disposeAsset()` implementation does not make the calculation/payload and atomicity assertions duplicates.
- Payroll/Payables: `test/unit/modules/payroll/payroll-gross-to-net.test.js` covers payroll calculations/state gates; `test/integration/modules/payables/p2p-matching.test.js` covers supplier normalization, duplicate invoice prevention, discount math, three-way match and payment SoD. No duplicate suite established.
- Legacy Novated schedule HTTP/UI: `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js` exercises the old `apps/leases` app and `/leases/api/v1/accounts/:id/schedules` CRUD/audit/UI behavior, not Books Core or canonical `apps/leasing`. Keep as temporary legacy module-compatibility coverage until #159/#402 verifies canonical Personal-profile parity; it is distinct from the two migration-origin tests and pure accounting engine.

### 16.5 Review caution

The remaining specialist tests include some older issue-numbered and phase-numbered suites. Their names describe when they were introduced, not necessarily their current architectural owner. Any future file move should follow the imported implementation and runtime path, not the historical issue title.


## 17. Final platform and specialist checks from this pass

Additional files reviewed after the preceding section:

- `test/unit/modules/leasing/leasing-accounting.test.js` (6 tests): supported/deferred lease structures, estimated residual safeguards, jurisdiction/effective-date exemption thresholds, initial ROU valuation, AASB 16 schedule conservation and current/non-current split.
- `test/integration/modules/leasing/leasing-remediation-phase6-kestrel.test.js` (2 / 23): Kestrel lease scenario, deferred tax, batch period-end and operational tools. Complements Tier 1/Tier 2 accounting tests.
- `test/unit/modules/loans/loan-audit-engine.test.js` (6 tests / 36 assertion calls): pure daily schedule and statement-variance rules, including offset ratio/cap, effective-date rates, leap-year/day-count basis and business-day cutoff.
- `test/unit/modules/loans/loan-interest-audit-engine.test.js` (4 tests / 18 assertion calls): the separate micro-cent daily accrual and interest-audit engine, covering exact/rounding/unexplained-overcharge classification, transfer-correction impact, payoff strategy comparison and pre-period offset carry-forward.
- `test/integration/modules/loans/loan-audit-service.test.js` (1 test / 12 assertion calls): SQLite-backed facility creation, persisted daily schedule, what-if calculation and bank-statement reconciliation. `apps/loans/loan-audit-service.js` delegates schedule calculations to `loan-audit-engine.js`; this service test adds database/ledger orchestration rather than duplicating pure engine vectors.
- The corporate-debt Tier 1/Tier 2 integration suites remain separate again: facility headroom, current/non-current classification, modification PV, covenants, FX, period-end and operational tools.
- `test/integration/modules/receivables/receivables-ui.test.js` (3 / 37): invoice/credit memo composer contracts and browser client idempotency-key retention. Separate from workbench markup and service lifecycle tests.
- Tutorial tests for account lockout, Admin Duty password confirmation and spotlight selectors each cover a distinct tutorial control/security/selector behavior.
- `entry-erp-satellite-apps.test.js` (3 / 70): isolated satellite databases, lossless migration, financial authority, app entitlements and Catalog Admin module governance.
- `test/integration/cross-module/entry-erp-leases-extraction.test.js` (1 / 18): Leasing shell extraction, isolated database, lossless migration and Entry DB write isolation. It overlaps migration vocabulary with the canonical migration tests but exercises ERP shell/database isolation.
- `test/integration/modules/stock/multi-location-warehouse-workflow.test.js` (1 / 16): Stock UoM, value-neutral transfers, landed cost, reasoned adjustments and reorder alerts.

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

After nine extractions (Slices F, G, H, I, A, B, C, D and E, PRs #266, #268, #270, #271, #272, #273, #275, #277 and #278), the monolithic root `test/ledger.test.js` has been retired. All **56 original test titles and 1,167 assertion call sites** remain preserved across focused suites. Forty-six tests and 874 assertions now live in focused Core, Catalog, Books, shared-unit, accessibility and migration suites; the ten Phase 1–10 operational workflows (290 assertions) remain intact in `test/legacy/books/phase1-10-operational-workflows.test.js`. The three shared HTTP-cookie assertions live once in `test/helpers/http.js`; identical UTC date-offset helpers are centralized in `test/helpers/dates.js`.

The extraction should preserve test bodies and assertions verbatim initially. The following is a proposed sequence based on current top-level test line ranges (line numbers are from the reviewed main revision and will shift as earlier tests move):

| Slice | Current test range | Proposed destination | Reason / guardrail |
|---|---|---|---|
| A. Ledger core and database lifecycle | Pre-extraction tests 1–9 | `test/unit/books/amount-parsing.test.js`; `test/integration/books/ledger-core-lifecycle.test.js`; `test/integration/books/ledger-http-api.test.js`; `test/migrations/books/legacy-single-ledger-v1-upgrade.test.js` | **Extracted in PR #272.** Money parsing, opening balances, account lifecycle, journal balance/void, multi-system isolation, HTTP acceptance and v1 migration are separated by layer. |
| B. Authentication, users and preferences | Pre-extraction tests 10–20 | `test/integration/books/legacy-auth-user-api.test.js`; `test/integration/books/legacy-user-settings-and-time-context.test.js`; `test/integration/books/legacy-accounting-context-and-permissions.test.js` | **Extracted in PR #273.** Keep HTTP auth/admin management separate from persisted user/time preferences and accounting transaction/permission behavior. |
| C. Periods, legacy RBAC and account register | Pre-extraction tests 1–5 remaining after Slices A/B | `test/integration/books/legacy-period-lock-and-year-end-close.test.js`; `test/integration/books/legacy-role-management-and-sod.test.js`; `test/integration/books/legacy-account-register-and-expense.test.js` | **Extracted in PR #275.** Keeps period close, legacy role/SoD, account register, itemized expenses and hierarchical subaccounts in Books service integration suites; distinct from current ERP module RBAC. |
| D. Receipt attachments and OCR | Pre-extraction tests 6–8 remaining after Slices A–C | `test/integration/books/receipt-attachments.test.js`; `test/integration/books/receipt-ocr.test.js` | **Extracted in PR #277.** Separates binary attachment persistence/authorization from receipt parser and local PDF OCR integration. Preserve the real-PDF fixture and CI system OCR dependencies. |
| E. Legacy operational phases | Pre-extraction Phase 1–10 cases | `test/legacy/books/phase1-10-operational-workflows.test.js` | **Extracted intact in PR #278.** Preserves ten workflows and 290 assertion call sites. Wave 6 assertion-level review of Phases 7–10 found partial—not equivalent—canonical coverage: legacy Books prepaids/deferred amortization, AP multi-bill payments/AP Aging-to-GL, customer statements, and Books-backed FIFO/weighted-average COGS plus payroll CSV import remain distinct. Keep intact until #159 maps each source-data and financial boundary and canonical parity is proven. |
| F. User system access and tutorial flows | Lines 4995–5221 in the pre-extraction baseline; tests 39–40 | `test/integration/core/system-access-permissions.test.js` and `test/integration/core/tutorial-curriculum.test.js` | **Extracted in PR #266.** Keep legacy Books user/system selection distinct from tutorial curriculum. |
| G. Catalog migration, backup, restore and deployment | Pre-extraction tests 41, 43, 49, 52–55 | `test/integration/catalog/catalog-lifecycle-deployment.test.js` | **Extracted in PR #268.** Database-per-system migration, Catalog admin, backup/restore, tutorial reset, environments, signed change packages and provisioning pipeline. Preserve rollback, archive and real-system safety checks. |
| H. Books jurisdictional tax engine | Test 42 in the pre-extraction baseline | `test/integration/books/tax-engine-jurisdictions.test.js` | **Extracted in PR #270.** Covers Australian GST/BAS, UK VAT, US sales tax, custom codes and settlement. `src/models/finance/tax.js` remains wired by Catalog; this is active Books integration coverage, distinct from the satellite `apps/tax` service. |
| I. Tutorial DSL, theme, accessibility and dual-duty auth | Pre-extraction tests 44–48, 50–51 and 56 | `test/unit/shared/tutorial-dsl-and-discovery.test.js`; `test/integration/core/user-theme-preferences.test.js`; `test/architecture/accessibility/wcag-aaa-contract.test.js`; `test/integration/books/legacy-dual-duty-auth-and-sod.test.js` | **Extracted in PR #271.** Keep parser/discovery unit tests, Core user preferences, source-level WCAG checks and legacy Books dual-duty authorization separate by layer and owner. |

The Slice H review confirmed that `src/models/finance/tax.js` is still wired by Catalog (`createCatalog` builds a Books context with `createTaxEngine`). The jurisdiction test therefore belongs with Books integration rather than being labelled as retired code. The satellite `apps/tax/service.js` is a separate service and owns loan-redraw workpaper coverage; the pure cash-GST calculation and persisted BAS adapter are also separate layers.

### Extraction controls

1. Before moving any block, record the exact test title, source imports, fixture setup/teardown, environment assumptions and all assertions.
2. Extract one slice per PR. Initially move test bodies unchanged; only adjust imports and shared fixture wiring.
3. Run the extracted file independently and the full suite. Compare assertion counts and test names before/after.
4. If fixture duplication becomes obvious, extract a helper only after the test bodies are independently runnable. Do not build a large generic test harness.
5. Preserve historical/legacy tests until the associated API/database retirement criteria are satisfied and migration paths are covered.
6. Keep browser acceptance separate from source/markup tests and Node service tests.
7. Update this inventory and the invariant matrix in each extraction PR.

**Next extraction recommendation:** the ledger-file extraction is complete. Audit shared fixtures and helper semantics, then finish coverage/invariant mapping and final CI verification. Do not split or remove the Phase 1–10 legacy acceptance suite until each workflow has a canonical module replacement and explicit retirement criteria.


## 20. First measured CI runtime baseline

The first completed run with the timing instrumentation is [CI run 50562238770](https://github.com/chrissherlock/entry/actions/runs/50562238770). It completed successfully and is the **pre-extraction baseline**:

- 138/138 isolated Node test files passed.
- The complete `npm test` suite passed.
- Playwright browser acceptance passed.
- The `isolated-test-diagnostics` artifact uploaded successfully.

**Per-file wall-clock measurements from the four-way isolated stage:**

| Measure | Result |
|---|---:|
| Median | 486.5 ms |
| Mean | 1,218.6 ms |
| 95th percentile | 3,408 ms |
| Slowest file | `ledger.test.js` — 27,250 ms |

The next slowest files were `test/integration/catalog/request-tracing-auth.test.js` (8,975 ms), `test/integration/modules/receivables/receivables-http.test.js` (5,635 ms), `test/integration/catalog/receivables-tenant-lifecycle.test.js` (4,910 ms) and `catalog-database-inventory.test.js` (4,527 ms).

These are single-run timings under concurrent CI load and include Node process startup. They are a first baseline, not stable performance budgets. Repeat the measurement across several CI runs before changing test execution groups. The focused outbox/Receivables checks and the final full-suite run remain unchanged.


## 6. Approved hybrid layout — implementation log

The target architecture is approved. Classification uses two independent dimensions:

- **Test layer:** unit; service/component; database integration; HTTP/API integration; cross-module integration; contract; browser/end-to-end; architecture/governance; migration/legacy.
- **Domain owner:** Books Core; the relevant satellite module; shared platform; cross-module workflow; legacy compatibility; or browser acceptance.

Risk and invariant tags (for example accounting correctness, authorization/SoD, idempotency, audit, tenant isolation, recovery and regression) describe what a test protects, not its execution layer.

The approved destination is:

```text
test/
  unit/
    books/
    modules/
    shared/
  integration/
    books/
    modules/
    cross-module/
  contracts/
    api/
    events/
    manifests/
  architecture/
    module-registry/
    domain-ownership/
    security-boundaries/
    docs-governance/
  migrations/
    books/
    catalog/
    modules/
    backup-restore/
  legacy/
    books/
    operational-retirement/
    module-compatibility/
  helpers/

tests/
  browser/
    fixtures/
    *.spec.js
```

The first implementation batch is tracked in [PR #249](https://github.com/chrissherlock/entry/pull/249). It relocates six deterministic calculation/policy/parser suites without changing test bodies or assertions and makes per-file CI diagnostics recurse through the new directory hierarchy. The initial baseline was 138 Node test files; current `main` has 227 Node test files recursively under `test/`. Relocation changes directory ownership, not the total number of test files.

Further moves must follow content-level classification. Mixed-layer suites are not to be moved wholesale merely because some test cases are unit-like.


## 21. Shared test helpers

| Helper | Call sites | Contract / ownership |
|---|---|---|
| `test/helpers/http.js` — `extractCookieHeader(response)` | `test/integration/books/ledger-http-api.test.js`; `test/integration/books/legacy-auth-user-api.test.js` | Requires a `Set-Cookie` header with `HttpOnly` and `SameSite=Lax`, then returns the cookie pair. It does not create/close servers, databases or sessions. Extracted because the exact assertion behavior is shared by both suites; the three assertion call sites remain defined once. |
| `test/helpers/http.js` — `startHttpServer(app)` | `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js`; `test/integration/catalog/tutorial-account-lockout.test.js`; `test/integration/cross-module/commercial-leasing-workflow.test.js`; `test/integration/catalog/tutorial-admin-password-confirm.test.js`; `test/integration/cross-module/control-account-enforcement.test.js`; `test/integration/cross-module/posting-rules-engine.test.js` | Starts a Node HTTP server on loopback with an ephemeral port and returns `{ server, baseUrl, close }`. The calling test still owns teardown and must call `close()` in its existing `finally` path; the helper does not hide resource lifetime. |
| `test/helpers/http.js` — `reqJson(baseUrl, method, urlPath, options)` | `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js`; `test/integration/cross-module/commercial-leasing-workflow.test.js`; `test/integration/cross-module/control-account-enforcement.test.js`; `test/integration/cross-module/posting-rules-engine.test.js` | Sends JSON with `Content-Type` and `X-Requested-With`, merges caller headers, parses a JSON response (falling back to `{}`) and returns status/headers/data. It does not own authentication state or server lifecycle. |
| `test/helpers/dates.js` — `dateAfter(days)` | `test/integration/books/bas-snapshots-and-cash-gst.test.js`; `test/integration/books/tax-presets-vectors.test.js`; `test/integration/books/tax-engine-jurisdictions.test.js` | Identical pure UTC date arithmetic now shared by three Books suites; returns a date-only ISO string after applying a UTC day offset. It owns no state, timers or database lifecycle. |


**Deliberately not unified:** `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js` captures one `issueDate` and applies all relative offsets to that fixed base. `dateAfter(days)` reads the current UTC date on each call. Those semantics differ, so retain the local closure unless a base-date-aware helper is explicitly introduced.

**Other HTTP helpers remain local where their contracts differ:** `test/integration/core/core-api-http.test.js` returns a `json` property and only adds content type when a body is present; the Layer 1–4 cross-module request helpers support explicit cookie propagation and return a different shape. Several `app.listen`-based server helpers also have different startup-error and close-error semantics from `startHttpServer`. Do not unify them without an explicit contract preserving those differences.

## 22. Methodology adoption pilot — verified suite classification

The broad groups in Section 2 remain navigation aids; they are not a substitute for content-level classification. As each suite is reviewed or moved, add a verified record here using the architecture's two axes and the production enforcement point. Keep this register scoped to reviewed suites rather than assigning speculative metadata to the entire provisional inventory.

| Suite | Test layer | Domain owner | Invariant / risk tags | Production enforcement point(s) | Review status / limits |
| `test/integration/cross-module/tieout-and-investments-accounting.test.js` | Cross-module database/service integration | Books control-account reporting and Investments ledger-event producer | Pending outbox net cents; exact tie-out classification; historical as-of cost basis; BUY/SELL posting; realized gain | Books control-account tie-out and ledger-event service; Investments database/service | **Relocated in Wave 4.** Two cross-module tests and 16 assertion calls; original titles/assertions preserved. This is distinct from the shared dispatcher concurrency suite and the Books-local transactional webhook suite. |
| `test/integration/catalog/system-ui-preferences-and-entity-conversion.test.js` | Database/service integration | Catalog ERP UI preferences and entity conversion | Persisted system defaults; per-user overrides/reset; audit trail; conversion preview and confirmation | ERP store in `src/models/erp/erp-db.js`; Books ledger/entity conversion services | **Split in Wave 4.** Four database/service tests and 36 assertion calls; original titles/assertions preserved. These tests do not exercise HTTP routing. |
| `test/integration/catalog/system-ui-preferences-and-entity-conversion-http.test.js` | HTTP/API + database integration | Catalog system UI preferences and entity conversion routes | Admin-duty enforcement; per-user lens overrides; system-default preference and conversion permissions | Catalog routes and authorization middleware in `src/app.js` | **Split in Wave 4.** One real HTTP test and 30 assertion calls; original title/assertions preserved. |
| `test/unit/shared/runtime-config-health.test.js` | Unit | Shared runtime configuration and health policy | Safe runtime defaults; production flag rejection; liveness cache headers; readiness state evaluation | `validateRuntimeConfig()`, `buildLivenessMiddleware()` and `evaluateReadiness()` in `src/runtime.js` | **Split in Wave 4.** Four deterministic tests and 33 assertion calls; original titles/assertions preserved. |
| `test/integration/runtime/runtime-lifecycle.test.js` | Runtime integration | Shared runtime lifecycle and shutdown | DB/HTTP lifecycle coordination; async Catalog cleanup; shutdown close hooks; timeout fallback | `createGracefulShutdown()` and readiness middleware in `src/runtime.js` | **Split in Wave 4.** Three lifecycle tests and 16 assertion calls; original titles/assertions preserved. |
| `test/integration/runtime/readiness-http.test.js` | HTTP/API + database integration | Runtime readiness endpoints | Mounted `/readyz`; raw DB and Catalog health; security headers | `/readyz` route in `src/app.js`, Catalog migration/open and readiness evaluator | **Split in Wave 4.** One real HTTP test and 14 assertion calls; original title/assertions preserved. |
| `test/unit/modules/leasing/novated-lease-engine.test.js` | Unit | Entry.Lease novated-lease calculation engine | Effective-date schedules; termination/write-off; Australian tax; GST/pool reconciliation; confirmation parsing | Canonical engine in `apps/leasing/novated-lease-engine.js` | **Moved under #159.** Four deterministic tests and 31 assertion calls; original titles/assertions preserved. |
| `test/legacy/books/novated-lease-service.test.js` | Legacy service/database integration | Legacy Books novated-lease service | Packaging account persistence; residual/pool balances; settlement; tax report | `createNovatedLease()` in `src/models/finance/novated-lease.js` | **Split in Wave 4.** One SQLite service test and 10 assertion calls; original title/assertions preserved. |
| `test/integration/cross-module/novated-midterm-onboarding.test.js` | Cross-module integration | Legacy Lease onboarding and Books ledger | ATO residual calculation; opening-balance posting; edit-time reversal and reposting | `createNovatedLease()` in `src/models/finance/novated-lease.js`; old Lease DB; Books ledger | **Reclassified in Wave 5.** Two tests and 15 assertion calls; moved from the root test directory without changing test bodies/assertions. It composes separate Lease and Books stores. |
| `test/integration/books/novated-lease-http.test.js` | HTTP/API + database integration | Legacy Books novated-lease API | Vehicle PATCH before/after diffs; audit log records create and update actions | `/api/v1/novated-leases` routes and audit middleware in `src/app.js` | **Split in Wave 4.** One real HTTP test and 11 assertion calls; original title/assertions preserved. |
| `test/integration/books/expense-business-metadata.test.js` | HTTP/API + database integration | Books expense and merchant metadata | Optional merchant/business normalization; suggestions; aggregation; persisted metadata | Books expense routes and metadata service in `src/app.js` | **Relocated in Wave 4.** One real HTTP workflow and 30 assertion calls; original title/assertions preserved. |
| `test/integration/modules/projects/projects-profitability-http.test.js` | HTTP/API + database integration | Projects profitability reporting | HTTP report boundary for persisted project profitability and forecast outputs | Projects report routes and reporting service | **Relocated in Wave 4.** One real HTTP test and 10 assertion calls; original title/assertions preserved. The persisted profitability service test remains separately owned by Projects. |
| `test/integration/cross-module/module-architecture.test.js` | Cross-module integration | External module registration and financial authority | External module lifecycle; sample POS posting; history preservation after disable | Module registry, sample POS adapter and Books ledger | **Relocated in Wave 4.** One integration test and 9 assertion calls; original title/assertions preserved. |
| `test/integration/cross-module/master-plan-unification.test.js` | Cross-module HTTP/API + database integration | ERP shell, identity, Catalog, Leasing and Books | Per-system context; isolated identity; nested transactions; Leasing outbox to Books posting; provisioning/diagnostics | ERP shell routes, Catalog/identity stores, Leasing outbox and Books ledger-event API | **Relocated in Wave 4.** One end-to-end workflow and 41 assertion calls; original title/assertions preserved. |
| `test/migrations/shared/schema-versioning.test.js` | Migration | Shared schema versioning | Multi-database forward migration; pre-migration backup; dry run; too-new/too-old schema guards | Shared migration runner and schema-version registry | **Split in Wave 4.** One migration test and 12 assertion calls; original title/assertions preserved. |
| `test/integration/catalog/versioning-compatibility-http.test.js` | HTTP/API + database integration | Catalog compatibility and backup/restore diagnostics | Compatibility matrix; diagnostics API; backup/restore version guards | Catalog diagnostics and backup/restore routes | **Split in Wave 4.** One real HTTP test and 12 assertion calls; original title/assertions preserved. |
| `test/unit/shared/canonical-leasing-registration.test.js` | Unit | ERP shell module registration | Exactly one canonical Entry.Lease app points to `/leasing` | `DEFAULT_ERP_APPS` in `apps/shell/index.js` | **Split in Wave 4.** One deterministic test and 5 assertion calls; original title/assertions preserved. |
| `test/legacy/module-compatibility/canonical-leasing-compatibility-http.test.js` | Legacy module-compatibility HTTP/API integration | Canonical Leasing compatibility alias | Catalog provisioning normalization; diagnostics; `/leases` deprecation headers and canonical successor | Catalog module registry, diagnostics and compatibility routes | **Reclassified in Wave 5.** One real HTTP test and 16 assertion calls; original title/assertions preserved. Moved from Catalog integration because its defining contract is the temporary legacy `/leases` compatibility surface. |
| `test/legacy/operational-retirement/legacy-operational-retirement.test.js` | Temporary legacy implementation coverage | Superseded Books operational route guard | Canonical successor headers; legacy write-freeze response behavior | `src/middleware/legacy-operational-deprecation.js` | **Reclassified in Wave 5.** Two tests and 14 assertion call sites preserved. Historical middleware coverage only; not an approved retirement safety gate. Retire with the obsolete guard under #159. |
| `test/legacy/operational-retirement/legacy-operational-retirement-stage4.test.js` | Temporary legacy implementation coverage | Superseded Books operational archive/drop helper | Old archive hash envelope; drop preconditions; dry-run/table removal; final route-disable mode | `src/models/ledger/legacy-retirement.js` and `src/middleware/legacy-operational-deprecation.js` | **Reclassified in Wave 5.** Two tests and 14 assertion call sites preserved. The helper's table inventory is stale/non-authoritative; do not use it for destructive schema work. Retire with the obsolete machinery under #159. |
| `test/legacy/operational-retirement/legacy-retirement-readiness.test.js` | Temporary legacy implementation coverage | Superseded Books operational parity inspector | Readiness calculation against the configured legacy-table list | `src/models/ledger/legacy-parity.js` | **Reclassified in Wave 5.** One test and 8 assertion call sites preserved. Historical readiness behavior only; not a current safety gate. Retire with the obsolete machinery under #159. |
| `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` | Migration | Leasing import from old Lease app database | Lossless, idempotent import of legacy novated data from old Lease DB | `migrateLegacyNovatedToLeasing()` and `openLeaseDatabase()` | **Split in Wave 4.** One migration test and 5 assertion calls; distinct from the Books database migration origin. |
| `test/migrations/catalog/catalog-audit-legacy-migration.test.js` | Migration | Catalog alpha audit-stream conversion | Migrates historical audit rows, removes legacy table and verifies structured chain integrity | Catalog migration during `createCatalog()` | **Reclassified in Wave 5.** One test and 11 assertion calls preserved; moved from Catalog integration because the asserted behavior is historical schema/data conversion. |
| `test/integration/catalog/entry-erp-satellite-app-entitlements.test.js` | HTTP/API + database integration | Catalog per-app user entitlements | Restricted app access; 403 denial; filtered ERP app listing; audited grants | ERP app listing and entitlement routes in `src/app.js`; Catalog grants and app-access middleware | **Relocated in Wave 4.** One real HTTP test and 19 assertion calls; original title/assertions preserved. |
| `test/integration/catalog/discovery-onboarding-wizard-rbac.test.js` | HTTP/API + database integration | Catalog discovery and onboarding | Filter Discovery by ERP database module grants; block unauthorized module writes/cutover; allow post-cutover calibration | Discovery/onboarding routes and Catalog module-grant middleware in `src/app.js` | **Relocated in Wave 4.** One real HTTP test and 18 assertion calls; original title/assertions preserved. |
| `test/integration/cross-module/security-issue-71-module-access-and-sod.test.js` | Cross-module HTTP/API integration | Satellite module access and server-side SoD governance | Disabled-module denial; ungranted-user denial; actor spoofing rejection; Treasury governance mode enforcement | Shared `requireAppAccess` middleware, satellite routers and server-side governance checks | **Relocated in Wave 4.** One real HTTP test and 19 assertion calls; original title/assertions preserved. It covers selected router boundaries, not every permission combination. |
| `test/migrations/modules/satellite-apps-migration.test.js` | Migration + application integration | Satellite app database extraction and Entry financial authority | Isolated satellite SQLite databases; lossless legacy migration; Books/Entry financial write isolation | Catalog startup/provisioning and satellite database migration routines | **Relocated in Wave 4.** One end-to-end migration workflow and 34 assertion calls; original title/assertions preserved. Keep the composed HTTP/financial-authority checks; they prove extraction in the running application rather than only the data-copy helper. |
| `test/unit/shared/per-module-rbac-sod.test.js` | Unit | Shared module-role and SoD policy | Job-role templates; specialist tier compatibility; inactive grants; conflict detection; owner-tier protection; legacy role mapping; waiver constraints | `src/models/erp/sod-conflict-matrix.js` and predefined permission roles | **Split in Wave 4.** Eleven policy tests and 65 assertion calls; original titles/assertions preserved. No HTTP behavior is claimed. |
| `test/integration/catalog/per-module-rbac-sod-http.test.js` | HTTP/API + database integration | Catalog module RBAC and SoD administration | RBAC catalog; SoD preview; critical hard-blocks; high-risk waivers; audited waiver lifecycle | Catalog RBAC/SoD routes and authorization middleware in `src/app.js` | **Split in Wave 4.** One real HTTP test and 22 assertion calls; original title/assertions preserved. Complements the pure policy suite. |
| `test/integration/cross-module/erp-guid-and-sod-architecture.test.js` | Cross-module HTTP/API + database integration | ERP identity, Catalog and per-ERP database isolation | ERP GUID registry; per-ERP database migration; `X-ERP-Id` context; three-tier dual-duty SoD | Catalog ERP registry/migration and request context middleware in `src/app.js` | **Relocated in Wave 4.** One end-to-end workflow and 55 assertion calls; original title/assertions preserved. |
| `test/integration/books/transaction-savepoints.test.js` | Database/service integration | Books transaction, reconciliation, recurring and periods services | Nested savepoints; inner rollback; outer transaction remains usable; atomic cross-service mutations | `runInTransaction()` / `withTransaction()` in `src/models/ledger/db.js` and Books services | **Split in Wave 4.** One database integration test and 6 assertion calls; original title/assertions preserved. |
| `test/unit/shared/system-logger-redaction.test.js` | Unit | Shared system logger and diagnostics | Secret redaction; request ID preservation; cyclic-object sanitization; diagnostic bundle construction | `createSystemLogger()` in `src/middleware/logger.js` | **Split in Wave 4.** One deterministic test and 14 assertion calls; original title/assertions preserved. No database or HTTP behavior is claimed. |
| `test/integration/books/first-run-setup.test.js` | Database/service integration | Books first-run authentication and setup | No default admin; setup-required state; one-time setup token; stored token hash and file permissions | `createDatabase()` and `createAuth()` in Books setup | **Split in Wave 4.** One database integration test and 14 assertion calls; original title/assertions preserved. |
| `test/integration/catalog/first-run-setup.test.js` | Database/service integration | Catalog multi-database first-run provisioning | Catalog first-run setup; no insecure default identity; controlled `initialAdmin` provisioning | `createCatalog()` and per-system setup state | **Split in Wave 4.** One Catalog integration test and 8 assertion calls; original title/assertions preserved. |
| `test/integration/books/first-run-setup-http.test.js` | HTTP/API + database integration | Books first-run setup and diagnostics API | First-run setup enforcement; request ID response; admin diagnostics; idempotent mutations | `createApp()` first-run middleware and Books API routes | **Split in Wave 4.** One real HTTP test and 17 assertion calls; original title/assertions preserved. |
| `test/unit/shared/trusted-service-url.test.js` | Unit | Shared service URL trust policy | SSRF vector rejection; embedded credentials; Host-header independence; untrusted URL override rejection | `assertTrustedServiceUrl()` and `resolveTrustedErpBooksBaseUrl()` in `packages/shared-config/` | **Split in Wave 4.** Two deterministic policy tests and 9 assertion calls; original titles/assertions preserved. HTTP dispatcher behavior is separate. |
| `test/integration/cross-module/ssrf-url-hardening-http.test.js` | Cross-module HTTP/API integration | Trusted Books destinations across satellite dispatchers | Tie-out ignores client `leasingBaseUrl`; all satellite dispatchers reject untrusted `erpBooksBaseUrl` | Catalog/Books API and satellite dispatch adapters using shared trusted URL policy | **Split in Wave 4.** One end-to-end HTTP test and 5 assertion calls; original title/assertions preserved. |
| `test/integration/catalog/module-governance-http.test.js` | HTTP/API + database integration | Catalog module governance and diagnostics | Per-system module enable/disable; disabled module returns 403; debug logging behavior | Catalog module-governance routes and module access middleware in `src/app.js` | **Relocated in Wave 4.** One real HTTP test and 17 assertion calls; original title/assertions preserved. |
| `test/integration/cross-module/satellite-roles-and-core-rbac.test.js` | Cross-module HTTP/API integration | Satellite operational/domain roles and Entry.Core API | Operational/domain role enforcement; Core actor, RBAC and tenant guards | Catalog role grants, satellite app access middleware and Core routes in `src/app.js` | **Relocated in Wave 4.** One real HTTP test and 11 assertion calls; original title/assertions preserved. |
| `test/legacy/module-compatibility/legacy-novated-schedule-http.test.js` | Legacy module-compatibility HTTP/API + database integration | Old `apps/leases` Novated schedule workflow | Non-zero deduction validation; audited create/edit/delete diffs; human-readable labels; pay-cycle totals | Legacy `/leases/api/v1/accounts/:id/schedules` routes and UI in `apps/leases/app.js` and `apps/leases/public/` | **Reclassified in Wave 5.** One real HTTP workflow and 21 assertion calls; original title and assertions preserved. This is temporary old-app behavior, not Books Core or canonical `apps/leasing` coverage; retain until #159/#402 verifies Personal-profile parity. |
| `test/integration/cross-module/entry-erp-leases-extraction.test.js` | Cross-module HTTP/API + database integration | ERP shell, Catalog and Leasing database extraction | Portal routing; isolated Leasing database; automatic lossless migration; Books write isolation | ERP shell routes, Catalog tenant context and Leasing database extraction/migration | **Relocated in Wave 4.** One end-to-end workflow and 18 assertion calls; original title and assertions preserved. It proves the shell/extraction lifecycle, not a standalone migration-source equivalence test. |
| `test/integration/books/control-account-schema.test.js` | Database integration | Books control-account schema and ownership constraints | Legacy control-account backfill; canonical ownership; database-level integrity | `applyControlAccountMigrationV2()` and control-account schema constraints in `src/models/ledger/control-accounts.js` | **Split in Wave 4.** One schema/database test and 4 assertion calls; original title/assertions preserved. This is separate from the composed Books/Leasing HTTP workflow. |
| `test/integration/cross-module/control-account-enforcement.test.js` | Cross-module HTTP/API + database integration | Books control accounts, Leasing subledger and Catalog context | Manual-posting denial; trusted module ownership; outbox delivery; reversal guard; dual-duty override; exact subledger tie-out | Books control-account policy and ledger routes; Catalog tenant context; Leasing outbox and event producer; Books ledger-event ingress | **Split in Wave 4.** One end-to-end HTTP workflow and 70 assertion calls; original title/assertions preserved. It complements, rather than replaces, the schema-level test. |
| `test/integration/modules/leasing/entry-leasing-module-http.test.js` | HTTP/API + database integration | Leasing module routes and operational guardrails | Role/SoD enforcement; AASB 16/ASC 842 workflow guards; actor and entity spoofing rejection | `createStandaloneLeasingApp()` routes in `apps/leasing/app.js` and Leasing service | **Split in Wave 4.** Three HTTP tests and 61 assertion calls; original titles/assertions preserved. Legacy novated data migration is now a separate migration suite. |
| `test/migrations/modules/leasing/novated-lease-import.test.js` | Migration | Leasing legacy novated-lease import from Books DB | Idempotent legacy migration; preservation of novated lease records | `migrateLegacyNovatedToLeasing()` in `apps/leasing/migrate-novated.js`; legacy Books schema | **Split in Wave 4.** One migration test and 9 assertion calls; original title/assertions preserved. Keep separate from the same migrator's old Lease-app database origin. |
| `test/migrations/modules/receivables/receivables-legacy-migration.test.js` | Migration | Receivables import from legacy Books AR tables | Dry-run non-mutation; destination-ledger isolation; historical state/reference preservation; movement-derived balances; target backup/rollback; idempotence | `migrateLegacyReceivables()` in `apps/receivables/migrate-legacy.js` | **Reclassified in Wave 5.** Four tests and 87 assertion calls preserved; moved from the root test directory without changing test bodies. |
| `test/integration/books/commercial-rbac-http.test.js` | HTTP/API + database integration | Legacy Books commercial lifecycle routes | Viewer cannot invoke protected commercial mutations | Legacy commercial route authorization in `src/app.js` and Books identity/permission middleware | **Split in Wave 4.** One HTTP test and 2 assertion calls; original title/assertions preserved. The underlying legacy service accounting case remains separate. |
| `test/legacy/books/commercial-lifecycle-accounting.test.js` | Legacy service/database integration | Legacy Books commercial lifecycle service | Delivered-quantity invoicing; duplicate-invoice prevention; proportional GST reversal on credit notes | `createCommercialLifecycleService()` in `src/models/commercial/lifecycle.js` | **Split in Wave 4.** One service test and 5 assertion calls; original title/assertions preserved. It is not a current satellite-module service suite. |
| `test/legacy/books/commercial-transaction-lifecycle.test.js` | Legacy service/database integration | Legacy Books Commercial transaction service | Sales quote/order/delivery/invoice/credit-note lifecycle; Purchase request/approval/order/receipt/three-way match | `createCommercialLifecycleService()` in `src/models/commercial/lifecycle.js` and Books ledger | **Reclassified in Wave 5.** Two tests; original titles and assertions preserved. Moved from the root test directory; it is distinct from the narrower delivered-quantity/GST accounting regression and the HTTP authorization suite. |
| `test/unit/shared/password-policy.test.js` | Unit | Shared authentication policy | Password length/bounds; username reuse; common-password rejection | `validatePasswordPolicy()` in `src/models/auth/password-policy.js` | **Split in Wave 4.** One deterministic policy test and 6 assertion calls; original title/assertions preserved. Does not prove HTTP lockout or persisted system-settings enforcement. |
| `test/integration/books/auth-hardening-http.test.js` | HTTP/API + database integration | Books authentication and system settings | No-store auth responses; login lockout; persisted hardening settings; live password policy on user creation | Auth/session middleware and system-settings/user routes in `src/app.js`; Books database | **Split in Wave 4.** Two real HTTP tests and 15 assertion calls; original titles/assertions preserved. Complements the pure password-policy unit test. |
| `test/unit/shared/actor-permission-fail-closed.test.js` | Unit | Shared permission policy | Null/undefined actor fails closed | `actorHasPermission()` in `src/models/auth/permissions.js` | **Split in Wave 4.** One deterministic policy test and 3 assertion calls; original title/assertions preserved. Does not prove router enforcement. |
| `test/integration/catalog/sod-and-rbac-http.test.js` | HTTP/API + database integration | Catalog identity and cross-module SoD enforcement | Prevent user API bypass of SoD; ignore caller attempts to disable SoD enforcement | User administration routes and authorization middleware in `src/app.js` | **Split in Wave 4.** One real HTTP test and 4 assertion calls; original title/assertions preserved. |
| `test/integration/books/accounting-commands-service.test.js` | Database/service integration | Books accounting command service | Reject arbitrary posting lines; validate tax, periods and permissions; atomic rollback | Canonical accounting command service and Books transaction boundary | **Split in Wave 4.** One service/database test and 15 assertion calls; original title/assertions preserved. |
| `test/integration/books/accounting-commands-http.test.js` | HTTP/API + database integration | Books accounting command API | Command contract discovery; idempotent replay; payload conflict behavior | `/api/v1/accounting/commands` routes, authentication/idempotency middleware and Books command persistence | **Split in Wave 4.** One real HTTP test and 7 assertion calls; original title/assertions preserved. |
| `test/integration/books/fx-service.test.js` | Database/service integration | Books FX service | Currency/rate management; CSV import; lookup; default FX accounts; precision | `createFx()` in `src/models/finance/fx.js` and Books ledger/database | **Split in Wave 4.** One service/database test and 22 assertion calls; original title/assertions preserved. |
| `test/integration/books/fx-http-api.test.js` | HTTP/API + database integration | Books FX routes and authorization | Authenticated FX endpoints; audit logging; `ledger.view` read and `fx.rates.manage` write gates | Mounted FX routes in `src/app.js`; `createFxRouter()` and permission middleware | **Split in Wave 4.** Two HTTP tests and 31 assertion calls; original titles/assertions preserved. |
| `test/integration/cross-module/commercial-leasing-workflow.test.js` | Cross-module HTTP/API + database integration | Leasing operational workflow and Books accounting consumer | Contract financial/GL terms; persisted edits; event posting; journal reversal; event history | Leasing contract/event routes and outbox plus Books ledger-event ingress and journal persistence | **Relocated in Wave 4.** One real HTTP workflow and 29 assertion calls; original title and assertions preserved. The test proves the selected Leasing-to-Books workflow, not every Leasing event type or deployment topology. |
| `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js` | Cross-module HTTP/API + database integration | Catalog tenant context, Receivables subledgers and Books AR control-account reporting | Per-tenant module database resolution; module GUID isolation; exact AR control-account tie-out; reconciliation evidence | Catalog tenant/module registry; Receivables database/service resolution; Books control-account reporting API/service | **Relocated in Wave 4.** One cross-tenant workflow and 132 assertion calls; original title and assertions preserved. It is distinct from module-local Receivables service/API tests and from tenant lifecycle cleanup. |
| `test/integration/catalog/receivables-tenant-lifecycle.test.js` | HTTP/API + database integration | Catalog tenant and module lifecycle | Tenant isolation; module enable/disable; deletion/recreation; per-tenant outbox isolation | Catalog system/module lifecycle and tenant-specific Receivables database provisioning | **Relocated in Wave 4.** One real HTTP lifecycle workflow and 33 assertion calls; original title and assertions preserved. The Books AR tie-out remains a separate cross-module workflow. |
| `test/integration/books/ledger-event-idempotency-tracing.test.js` | HTTP/API + database integration | Books authoritative ledger-event ingress | Signed producer identity; rejection of human-actor spoofing; idempotent replay; payload-conflict rejection; request correlation | `createLedgerEventsRouter()` in `src/controllers/ledger-events.js`; trusted dispatch-header validation; idempotency and request-tracing middleware | **Relocated in Wave 4.** Two real HTTP tests and 20 assertion calls; original titles and assertions preserved. This proves the controller trust/idempotency boundary, not the full satellite outbox network delivery lifecycle. |
| `test/integration/books/integration-observability.test.js` | HTTP/API + database integration | Books operational integration and observability | End-to-end request correlation; external-reference reconciliation; operational metrics | API routes and request-tracing middleware in `src/app.js`; Books persistence and reconciliation services | **Relocated in Wave 4.** One end-to-end HTTP test and 22 assertion calls; original title and assertions preserved. Keep distinct from the Core trace-store persistence and Catalog trace-authorization tests. |
| `test/integration/books/shared-dimensions.test.js` | HTTP/API + database integration | Books shared business dimensions and reporting | Project/location/external-reference validation; dimensional reporting; historical interpretability after archival | Books API routes and dimensional reporting in `src/app.js` and Books reporting services | **Relocated in Wave 4.** One end-to-end HTTP test and 17 assertion calls; original title and assertions preserved. |
| `test/integration/catalog/wave1-auth-hardening.test.js` | HTTP/API + database integration | Catalog identity and authentication control plane | Authentication hardening; lockout and session controls; multi-system identity isolation | Authentication/session middleware and Catalog system context routes in `src/app.js` | **Relocated in Wave 4.** One grouped HTTP regression test and 15 assertion calls; original title and assertions preserved. Historical issue grouping is retained; this is not exhaustive role/duty coverage. |
| `test/integration/cross-module/security-boundary-http.test.js` | Cross-module HTTP/API integration | Shared security boundaries across Books, Catalog and satellite modules | Satellite CSRF; diagnostics authorization; accounting-command RBAC; posting-rule administration scoping | Shared middleware and module route adapters in `src/app.js` and satellite app routers | **Relocated in Wave 4.** One grouped HTTP regression test and 8 assertion calls; original title and assertions preserved. It is selected cross-module boundary evidence, not a route-by-route authorization matrix. |
| `test/integration/books/api-v1-hardening.test.js` | HTTP/API + database integration | Books API v1 authentication and shared middleware | Service-token scope/revocation; idempotent replay and concurrency; mutation response envelope; security headers; proxy and rate-limit behavior | `src/app.js` API v1 routes; service-token authentication/store; idempotency, security-header and rate-limit middleware | **Relocated in Wave 4.** Five real HTTP tests; original titles and assertions preserved. This proves selected shared API middleware paths, not every satellite route group or permission combination. |
| `test/integration/books/integration-identities-http.test.js` | HTTP/API + database integration | Books integration-identity lifecycle | Distinct human/service principals; scope and ledger denial; self-escalation prevention; token rotation, revocation and expiry; audit attribution | Books integration-identity routes, service-token authentication and persisted integration/token records | **Relocated in Wave 4.** One real HTTP lifecycle test; original title and assertions preserved. It complements policy/service evidence and does not prove every satellite route independently. |
| `test/integration/core/core-api-http.test.js` | HTTP/API + database integration | Entry.Core API | Core book/context authorization; parties and conflict handling; evidence; FX; baseline verification; audit verification | `createCoreRouter()` in `src/controllers/core.js`; `createEntryCoreService()` and Core persistence | **Relocated in Wave 4.** One end-to-end HTTP test covering six specification acceptance paths; original title and assertions preserved. |
| `test/integration/runtime/readiness-api.test.js` | HTTP/API + database integration | Shared runtime readiness | Multi-database ready/degraded/unready states; system targeting; safe diagnostics without file-path leakage | `evaluateReadiness()` in `src/runtime.js`; `/livez` and `/readyz` routes in `src/app.js` | **Relocated in Wave 4.** One real HTTP test; original title and assertions preserved. Runtime health is not assigned to Books or a satellite module. |
| `test/integration/catalog/request-tracing-auth.test.js` | HTTP/API + database integration | Catalog tenant diagnostics and trace access | Cross-tenant trace access; tenant isolation; authentication; audit-view authorization; sanitised export | ERP diagnostics trace routes and tenant/role middleware in `src/app.js`; trace store | **Relocated in Wave 4.** Eight real HTTP tests; original titles and assertions preserved. The suite proves the selected Catalog/ERP diagnostics authorization boundary, not all diagnostics UI behavior. |
| `test/integration/modules/receivables/receivables-http.test.js` | HTTP/API + database integration | Receivables module routes | Duty/role authorization; invoice idempotency; approval separation; adjustment/late-fee gates; audit attribution; outbox visibility | Receivables routes in `apps/receivables/app.js` and `apps/receivables/service.js` | **Relocated in Wave 4.** Two real HTTP tests; original titles and assertions preserved. This is module-local API evidence; Catalog tenant lifecycle and Books consumer acceptance remain separate. |
| `test/integration/catalog/tutorial-account-lockout.test.js` | HTTP/API + database integration | Catalog/system settings and tutorial authentication | Tutorial lockout configuration; production lockout remains enforced; per-system policy scope | Auth lockout middleware and Catalog/System Settings routes in `src/app.js` | **Relocated in Wave 4.** One real HTTP test; original title and assertions preserved. |
| `test/integration/catalog/tutorial-admin-password-confirm.test.js` | HTTP/API + database integration | Catalog tutorial provisioning and identity setup | Admin-duty password re-entry; tutorial provisioning; provisioned identity login | Tutorial provisioning route and authentication/session middleware in `src/app.js` | **Relocated in Wave 4.** One end-to-end HTTP test; original title and assertions preserved. |
|---|---|---|---|---|---|
| `test/unit/books/money-and-fx-precision.test.js` | Unit | Shared Books financial primitives | Currency minor units; strict decimal parsing/formatting; same-currency arithmetic; FX rate scaling; half-to-even rounding; sign handling | `src/models/ledger/money.js`, `src/models/ledger/accounting-helpers.js`, `src/models/finance/fx.js` | **Pilot reviewed against test methodology.** Pure calculation/parser contract with hand-derived expected values and positive/negative/tie cases. Does not prove database persistence, journal posting, or FX revaluation/consolidation workflows; retain separate integration evidence. |
| `test/unit/books/amount-parsing.test.js` | Unit | Legacy Books amount parser | Decimal parsing; fixed two-decimal conversion; invalid precision/input; negative values | `parseAmountToCents()` in `src/models/ledger/ledger.js` | **Pilot reviewed against test methodology.** This is a legacy fixed-cent parser contract, not the currency-aware minor-unit contract. Do not treat it as evidence for 0- or 3-decimal currencies. |
| `test/integration/books/legacy-auth-user-api.test.js` | HTTP/API + service integration | Legacy Books identity and user administration | Scrypt password hashing; login/logout; shared-book access; users.manage and audit.view authorization; session revocation; disabled-user rejection; last-active-admin protection; audit redaction and UTC timestamps | `src/models/auth/auth.js` (`createAuth`, `getSessionUser`, `logout`, `updateUserWithDiff`); `src/controllers/settings.js` (user and audit routes); `src/controllers/auth.js` (login/logout routes); `requireAuth` / `requirePermission` middleware in `src/app.js` | **Reviewed against invariant-first methodology.** Exercises service behavior and real HTTP enforcement. Includes authenticated non-admin denial on GET/POST/PATCH user routes and audit reads, verifies denied mutations leave user state unchanged, and checks session revocation and audit redaction. Uses an isolated in-memory SQLite database and an owned ephemeral HTTP server closed in `finally`. Does not prove current ERP shared-identity/module-grant behavior, multi-tenant isolation, browser UX or every role/duty combination; retain separate Core/ERP and browser evidence. |
| `test/integration/core/legacy-role-provisioning.test.js` | Database/service integration | Entry.ERP control plane and shared identity provisioning | Legacy-role migration; fail-closed module grants; IAM/operational separation; module-admin isolation; specialist-role scope | `createErpStore()` / `ensureUserSeededFromBooks()` and `syncUserGrantsFromAppAccess()` in `src/models/erp/erp-db.js`; `mapLegacyGlobalRoleToModuleGrants()` in `src/models/erp/sod-conflict-matrix.js`; Catalog context creation in `src/models/catalog/catalog.js` | **Reviewed against invariant-first methodology.** Provisions real Books users, exercises both initial seeding and the subsequent legacy role/app-access synchronization method, and inspects persisted ERP grants. Independently asserts IAM roles receive no module authority and specialist/oversight roles receive only explicit mapped modules, even with all-app access enabled; stale domain/module-admin state cannot survive an explicit role change. Does not prove every custom-role or cross-tenant migration scenario. |
| `test/integration/modules/leasing/outbox-recovery.test.js` | Database/service integration | Leasing operational subledger and outbox lifecycle | Timeout-after-commit; stable idempotency key; permanent rejection; controlled replay; immutable original payload; locked-period correction; expired lease reclaim | `dispatchLeasingOutbox()`; `replayRejectedOutboxEvent()`; `createCorrectedOutboxEvent()`; `getOutboxRecoverySummary()` in `apps/leasing/outbox-dispatcher.js`; Leasing `outbox_events` schema in `apps/leasing/db.js` | **Reviewed against invariant-first methodology.** Four tests and all 41 assertion calls preserved. Uses an owned in-memory Leasing database, deterministic fixture keys and `finally` cleanup. Expected journal IDs, persisted states, retry/replay counts, immutable payload/date and correction links are asserted independently. The Books HTTP response is simulated; this suite proves Leasing dispatcher recovery behaviour, not real Books inbox persistence, HTTP replay authorization or end-to-end cross-process delivery. |
| `test/unit/modules/treasury/statement-csv.test.js` | Unit | Treasury statement CSV adapter | Quoted commas; escaped quotes; schema normalization; shared tokenizer adapter | `parseTreasuryStatementCsv()` in `apps/treasury/statement-csv.js`; `parseCsvRecords()` in `packages/shared-csv/index.js` | **Reviewed against invariant-first methodology.** One pure parser test with three assertions; proves Treasury field mapping and quoted-field behavior only. Financial/date/currency validation and database persistence are intentionally covered by the integration suite. |
| `test/unit/books/statement-parsers-and-fingerprinting.test.js` | Unit | Books bank-statement parsing and overlap fingerprinting | QIF and SWIFT MT940 detection/exact cents; deterministic duplicate fingerprints; CSV quoted multiline narration | `parseBankStatement()` in `src/models/ledger/reconciliation.js`; `deduplicateStatementLines()` in `src/models/ledger/statement-parsers.js`; shared CSV tokenizer in `packages/shared-csv/index.js` | **Reclassified in Wave 6.** Three deterministic tests and 23 assertion calls; moved from root to Books unit tests. CSV grammar is delegated to the shared tokenizer; Books-specific format/date/amount/fingerprint behavior remains here. |
| `test/integration/modules/treasury/statement-import-reconciliation.test.js` | Database/service integration | Treasury bank evidence and reconciliation lifecycle | Immutable source evidence; duplicate import/line prevention; transactional rollback; exact cents/sign/date/currency validation; auto/manual matching; no duplicate transaction creation; append-only match/unmatch/exclusion decisions; balance recalculation; completion gating; AR settlement provenance/idempotency; evidence-required clearing/outbox | `parseTreasuryStatementCsv()` / `importStatementCsv()`; `matchStatementLine()`; `createTransactionFromStatementLine()`; `unmatchStatementLine()`; `excludeStatementLine()`; `completeReconciliation()`; `settleReceivablesReceipt()` in `apps/treasury/service.js`; immutable evidence and decision triggers in `apps/treasury/db.js` | **Reviewed against invariant-first methodology.** Eleven database/service tests and 108 assertion calls; each test owns an in-memory SQLite database and closes it in `finally`. Independently checks persisted source bytes/raw records, SHA-256 provenance, match history, account balances, transaction/outbox state, and rejected-operation non-mutation. The suite does not prove HTTP route authorization, Books-side event consumption/journal persistence, multi-process outbox delivery, or browser workflows; retain separate API, Books inbox and browser evidence. |

| `test/unit/books/accounting-integrity-primitives.test.js` | Unit | Books journal integrity primitives | Non-negative safe-integer cents; debit/credit exclusivity; exact aggregate precision; double-entry conservation; posted-entry immutability and reversal constraints | `assertBalancedLines()` and `assertImmutableEntryMutationAllowed()` in `src/models/ledger/accounting-integrity.js` | **Reviewed against invariant-first methodology.** Adds an independently derived boundary vector where mathematically unequal debit and credit totals collapse to the same IEEE-754 Number above `Number.MAX_SAFE_INTEGER`; aggregate totals are now rejected before an imprecise equality comparison. Does not prove persisted SQL integrity, transaction rollback, or reversal-link constraints; retain database integration evidence. |

| `test/integration/books/ledger-integrity.test.js` | Database/service integration | Books ledger persistence and integrity verification | Transaction rollback on unsafe aggregate totals; persisted journal balance; trial balance; accounting equation; corruption detection | `createJournalEntry()` and `verifyLedgerIntegrity()` in `src/models/ledger/ledger.js` / `src/models/ledger/accounting-integrity.js` | **Reviewed against invariant-first methodology.** In addition to persisted corruption detection, proves a mathematically unequal journal whose aggregate totals collapse to the same IEEE-754 Number is rejected before commit and leaves no journal entry behind. Uses an owned temporary SQLite database with `finally` cleanup. Does not replace the pure unit boundary tests for every invalid line shape. |
| `test/architecture/accessibility/wcag-aaa-contract.test.js` | Architecture/governance (static source contract) | Shared public shell and Books UI accessibility tokens | Selected light/dark token contrast target; focus and target-size CSS hooks; reduced-motion/forced-colors hooks; skip links; main landmarks; breadcrumbs; keyboard separator semantics | `public/styles.css`; `public/index.html`; `public/settings.html`; `public/systems.html`; `public/new-system.html`; `public/tutorial-shell.html` | **Reviewed against invariant-first methodology.** Computes contrast for selected design tokens and checks source-level CSS/markup hooks only. It does not prove rendered contrast, working keyboard/focus behaviour, zoom/reflow, forced-colors rendering or WCAG conformance. Test title corrected to avoid an AAA compliance claim based on static checks. Browser-level coverage remains partial; see #154. |
| `tests/browser/entry-smoke.spec.js` | Browser/end-to-end | Shared ERP shell / Home portal | Keyboard-only skip navigation; focus transfer to main landmark | `/erp` route in `apps/shell/index.js`; skip link and `#main-content` landmark in `apps/shell/public/portal.html` | **Reviewed against invariant-first methodology.** Adds a real-browser Tab/Enter interaction proving the first keyboard stop is the skip link and activation moves focus to the main landmark. This is a focused shell navigation check only; it does not establish full keyboard navigation, screen-reader announcements, zoom/reflow, forced-colors behaviour or WCAG conformance. |
| `test/integration/books/ledger-events-http-authority.test.js` | HTTP/API + database/service integration | Books authoritative ledger-event inbox | HMAC producer identity; canonical event namespace; event idempotency; durable rejection; request correlation; balanced journal | `src/controllers/ledger-events.js`; `src/models/accounting/ledger-events.js`; `packages/shared-config/trusted-url.js`; `src/models/shared/module-registry.js`; Books ledger | **Reviewed against invariant-first methodology.** One HTTP test and 36 assertions cover a signed Treasury event, HTTP cached exact replay and mismatched-request rejection, event types/list APIs, unsigned and wrong-module rejection, durable rejection records and unchanged balanced ledger totals. The generic idempotency middleware commits durable rejection evidence and the cached 4xx response atomically for this route. Domain inbox replay remains separately covered by `ledger-event-idempotency-replay.test.js`. Uses an owned in-memory Books DB and ephemeral server closed in `finally`. Does not prove satellite outbox network delivery or multi-database tenant isolation. |
| `test/integration/books/api-v1-hardening.test.js` | HTTP/API + database integration | Shared API v1 authentication and middleware | Service-token scopes/revocation; idempotency replay and concurrency; response envelope; security headers; proxy and rate-limit behavior | API v1 routes and middleware in `src/app.js`; service-token store/authentication; idempotency middleware; security-header and rate-limit middleware | **Reviewed as HTTP-boundary evidence.** Five real API tests exercise scoped token acceptance/denial and revocation, exact-payload replay, changed-payload rejection, concurrent duplicate suppression, compact mutation responses and security/rate-limit headers. The suite owns a temporary SQLite DB and HTTP server. It does not establish coverage for every satellite route group or every permission combination. |
| `test/integration/books/integration-identities-http.test.js` | HTTP/API + database integration | Books integration-identity lifecycle | Distinct human/service principals; scope and ledger denial; self-escalation prevention; token rotation, revocation and expiry; audit attribution | Integration identity routes, service-token authentication and persisted integration/token records | **Reviewed as HTTP/API evidence.** Exercises the actual Books API for integration identity lifecycle and checks persisted disabled/last-used state. It complements policy and service tests; it does not prove every satellite module route independently. |
| `test/integration/modules/treasury/treasury-app-context.test.js` | HTTP/API integration | Treasury route context and actor attribution | Service-token principal attribution; entity and ledger context propagation | `createTreasuryApp()` route adapters and injected `requireAuth` / `requireAppAccess` middleware collaborators | **Reviewed with a deliberately narrow claim.** A real HTTP request sequence proves Treasury routes attribute operations and outbox context to the supplied service-token principal. Authentication is injected by the test, so this is not evidence for token signature/expiry validation or the shared auth middleware. |
| `test/contracts/api/openapi-spec.test.js` | Contract (static document) | Published Books API contract | OpenAPI 3.1 declaration; selected schemas, security scheme and route definitions | `docs/openapi/v1.json` | **Reviewed as static contract evidence.** Asserts selected document structure and required paths/schemas. It is not a full OpenAPI 3.1 schema validator and does not prove the live server implements every declared operation. |
| `test/integration/books/openapi-contract-workflow.test.js` | HTTP/API + contract integration | Books API and accounting-command workflow | Live OpenAPI parity; unauthenticated denial; documented command outcome; idempotency replay/mismatch; durable command log; exact trial-balance result | Live `/api/v1/openapi.json`; authentication and idempotency middleware; accounting-command controller/service; Books ledger and reports | **Reviewed as live boundary evidence.** Exercises the published document and selected authenticated command/report workflow over HTTP, then independently inspects the same Books state. It is not a full route-by-route OpenAPI conformance suite. |
| `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` | Concurrency + database integration | Shared outbox dispatcher and module outbox stores | Exclusive claims; stale-worker fencing; retries and max attempts; dead-letter transitions; malformed payload/ack rejection; reserved-header protection; aggregate ordering | `packages/shared-outbox/index.js` and Stock, Leasing and Receivables outbox tables/dispatchers | **Reviewed as dispatcher/concurrency evidence.** Eight tests exercise persisted outbox state and controlled delivery responses, including overlapping workers and stale acknowledgements. Injected fetch/acknowledgement behaviour isolates dispatcher contracts; this alone is not proof of deployed cross-process network delivery or Books inbox persistence. Pair it with the cross-module and Books inbox suites below. |
| `test/integration/books/ledger-event-idempotency-replay.test.js` | Database/service integration | Books ledger-event inbox | Canonical payload hashing; sequential and concurrent same-key replay across independent SQLite connections; same-key/different-payload 409 conflict; journal identity preservation; unmapped-event rejection | `createLedgerEventsService()` and Books event inbox/journal persistence | **Reviewed as Books-side persistence evidence.** Proves the accepted event and journal identity are durable and sequential and concurrent replay do not create a second journal; concurrent conflicting payloads produce one post and one audited 409 rather than a raw SQLite constraint error. It does not test HTTP signature verification or the module-side dispatcher. |
| `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`; `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`; `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js` | Cross-module HTTP/API + database integration | Catalog, satellite modules and Books accounting consumer | Selected producer workflows; module outbox/Books acceptance; persisted module state; balanced Books journal and control-account reconciliation | Catalog-provisioned module apps, module HTTP routes/outboxes and Books ledger-event ingress/consumer | **Reviewed as selected end-to-end workflow evidence.** These suites exercise real app routes and separate module/Books persistence for representative Layer 2–4 workflows. They do not claim every module workflow, every failure permutation or every cross-process deployment topology. |

**Wave 5 producer/API/Books-consumer boundary audit — 2026-12-21:** The event path already has separate focused evidence at each boundary, so the remaining end-to-end tests are intentionally retained rather than split into duplicate fixtures:

- **Module producers and outboxes:** `test/integration/modules/receivables/receivables-module.test.js` verifies Receivables event creation, persisted outbox state, dispatcher concurrency and Books acknowledgement/rejection behavior at the module service boundary. `test/integration/modules/treasury/treasury-outbox-forecast.test.js` verifies Treasury event dispatch, non-retryable dead-lettering, exclusive claims and stale-worker fencing using controlled Books responses. The shared dispatcher contract is separately covered by `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`.
- **Books HTTP/API ingress:** `test/integration/books/ledger-events-http-authority.test.js` exercises the real `POST /api/v1/ledger-events` route, signed producer identity, event namespace matching, exact HTTP replay, payload-conflict rejection and durable unsigned/wrong-producer rejection.
- **Books consumer and persistence:** `test/integration/books/ledger-event-idempotency-replay.test.js` exercises `createLedgerEventsService()`, canonical payload hashing, durable inbox replay and journal identity preservation independently of HTTP authentication and satellite dispatch.
- **Composed end-to-end proof:** `test/integration/cross-module/posting-rules-engine.test.js` remains cross-module because its Treasury scenario imports bank evidence, creates and dispatches a signed Treasury outbox event, and verifies the Books settlement journal. Its Receivables scenarios also verify configured event-to-journal posting. This is complementary acceptance evidence, not a substitute for the focused producer, HTTP and consumer tests above.

No additional extraction is justified by the current evidence: moving the composed workflow into a module or Books directory would misstate its ownership, while copying its fixtures into separate files would duplicate setup and runtime without adding an independently enforced boundary. Preserve the 159 original assertions in the composed suite and retain its cross-module location.
| `tests/browser/entry-fixtures.spec.js` | Browser/end-to-end | Catalog administration and Receivables Workbench | Browser-visible Catalog inventory authorization; read-only bearer denial; Receivables debit-memo/late-fee workflows; maker/checker controls; keyboard interaction | Rendered Catalog and Receivables routes, frontend capability/permission controls and corresponding API endpoints | **Reviewed as rendered-browser evidence.** Three Playwright workflows use isolated provisioned environments and distinct principals. Includes keyboard operation of the Receivables detail/approval flow. It does not establish broad Home/Books/Settings accessibility conformance; issue #154 remains the broader acceptance scope. |


| `test/integration/modules/assets/assets-register-depreciation.test.js` | Database/service integration | Assets fixed-asset register | Exact-cent straight-line and diminishing-value depreciation; residual floors; final-period caps; disposal gain/loss; disposal outbox payload | `openAssetsDatabase()` and `createAssetsService()` in `apps/assets/db.js` / `apps/assets/service.js` | **Reviewed and relocated in Wave 3.** Two SQLite-backed service tests; each owns an in-memory database and closes it in `finally`. Preserves all original test titles and assertions, including independent residual/depreciation/disposal vectors. Does not replace the separate atomic outbox persistence test. |
| `test/integration/modules/assets/asset-disposal-outbox.test.js` | Database/service integration | Assets disposal/outbox transaction | `ASSET_DISPOSED` event identity/type and proceeds/gain-loss payload; injected outbox-insert failure must roll back asset disposal state and leave no outbox event | `openAssetsDatabase()` and `createAssetsService()` in `apps/assets/db.js` / `apps/assets/service.js` | **Strengthened in Wave 6.** The added SQLite trigger failure case proves transaction rollback, not merely successful event emission. Separate from the independent depreciation and disposal calculation vectors above. |
| `test/integration/modules/projects/projects-wbs-job-costing.test.js` | Database/service integration | Projects WBS and job-costing | AASB 138 capitalization gate; abnormal rework expense; persisted cost entry; WIP/PoC; EVM CPI/SPI/EAC; under/overbilling; onerous contract loss | `openProjectsDatabase()` and `createProjectsService()` in `apps/projects/db.js` / `apps/projects/service.js` | **Reviewed and relocated in Wave 3.** Three SQLite-backed service tests; each owns an in-memory database and closes it in `finally`. Preserves all titles/assertions and independent monetary vectors. Does not prove the separate HTTP/reporting workflows. |
| `test/integration/modules/investments/investments-stage1-mvp.test.js` | Database/service integration | Investments portfolio and tax-lot service | FIFO buy/sell; fee-inclusive cost basis; partial-lot rounding; exact proceeds/gain conservation; fractional-unit FX settlement; insufficient-unit rejection; remaining basis | `openInvestmentsDatabase()` and `createInvestmentsService()` in `apps/investments/db.js` / `apps/investments/service.js` | **Reviewed and relocated in Wave 3.** Three SQLite-backed service tests; each owns an in-memory database and closes it in `finally`. Preserves all titles/assertions and independent settlement/cost-basis vectors. Does not claim distribution, corporate-action or unrealized-valuation coverage. |


For every newly created or relocated suite, record its test layer, domain owner and invariant tags here, and update the invariant matrix when the suite provides evidence for a system invariant. Where a suite proves only a helper contract, state explicitly which higher-level persistence, API or cross-module behaviour it does not prove.


#### Wave 7 Catalog file-level inventory completion — 2026-12-21

The following Catalog suites were present in the live tree but absent from the verified file register. Each is a Catalog database/service integration test with an owned temporary data directory; cleanup is registered with `t.after()` or performed in `finally`.

| Suite | Test layer | Domain owner | Invariant / purpose | Production enforcement point(s) | Review status / limits |
|---|---|---|---|---|---|
| `test/integration/catalog/catalog-admin-audit-rollback.test.js` | Database/service integration | Catalog Admin lifecycle and structured audit | Failed `catalog.admin_create` audit append leaves neither admin row nor audit event | `createCatalogAdmin()` and `catalog_audit_events` transaction in `src/models/catalog/catalog.js` | 1 test / 3 assertion calls. SQLite trigger injects audit failure; verifies admin mutation rollback and no event. |
| `test/integration/catalog/catalog-admin-session-audit.test.js` | Database/service integration | Catalog Admin authentication | Failed login, successful login and logout emit correctly attributed structured audit events; chain remains valid | Catalog Admin login/session/logout services and structured audit chain | 1 / 7. Verifies invalid-credential reason code, actor attribution and audit-chain validity; does not replace HTTP auth tests. |
| `test/integration/catalog/catalog-archived-tutorial-inventory.test.js` | Database/service integration | Catalog system inventory | Archived and tutorial systems remain represented and consistently filtered in inventory queries | Catalog system registry, archive/tutorial flags and inventory service | 1 / 8. Distinct from provisioning-state reporting and tutorial database deletion. |
| `test/integration/catalog/catalog-backup-restore.test.js` | Database/service integration | Catalog backup and restore | ZIP backup/restore round-trips system DB and attachments; restore-as-new collision handling | `backupSystemDatabase()` and `restoreSystemFromZip()` | 1 / 14. Tests Catalog-level archive/attachment restore; separate from multi-database ERP recovery migration tests. |
| `test/integration/catalog/catalog-change-package-promotion.test.js` | Database/service integration | Catalog signed change-package pipeline | DEV→TEST→PROD verification, signature/tamper rejection, automatic backup and preservation of existing PROD entries | Catalog change-package export/import and promotion services | 1 / 27. Tests promotion semantics; separate from pipeline creation and environment cloning. |
| `test/integration/catalog/catalog-environment-cloning.test.js` | Database/service integration | Catalog environment and cloning | DEV/TEST/PROD defaults; de-identified versus structure-only clone; PII/session/attachment handling | Catalog system creation and clone services | 1 / 21. Verifies two distinct clone modes and default-system selection; not the signed package promotion workflow. |
| `test/integration/catalog/catalog-inventory-provisioning-state.test.js` | Database/service integration | Catalog module/database inventory | Enabled module state is distinct from whether its database has actually been provisioned | Catalog module enablement and database inventory service | 1 / 7. Explicitly checks `not-provisioned` state for enabled modules; distinct from archived/tutorial inventory filters. |
| `test/integration/catalog/catalog-master-admin-duties.test.js` | Database/service integration | Catalog Master System Administrator duties | Admin Duty is segregated from operational Duty and cannot grant bookkeeping/operational permissions | Catalog Admin duty model, authentication and permission resolution | 1 / 20. Tests strict role/duty separation and denied operational sign-in; distinct from session audit event recording. |
| `test/integration/catalog/catalog-pipeline-provisioning.test.js` | Database/service integration | Catalog environment pipeline provisioning | Creates DEV/TEST/PROD pipeline from an existing PROD system or from scratch | Catalog `provisionPipeline()` and system provisioning service | 1 / 9. Tests pipeline topology and environment assignments; does not test signed change-package promotion. |
| `test/integration/catalog/catalog-read-credentials-expiry.test.js` | Database/service integration | Catalog read-only credentials and inventory | Read-token expiry is bounded and inventory filters reject invalid environment/archive inputs | Catalog read-token issuance and inventory query validation | 1 / 14. Covers expiry limits and filter validation; credential scope/hash/revocation are separate. |
| `test/integration/catalog/catalog-read-credentials-scope.test.js` | Database/service integration | Catalog read-only credentials and inventory | Tokens are scoped, hashed, expiring and revocable; failed inventory-read audit does not update `last_used_at` | Catalog read-token authentication, access recording and audit transaction | 1 / 12. Covers token shape/scope/hash, expiry/revocation and access-audit rollback; separate from create/revoke audit-failure tests. |
| `test/integration/catalog/catalog-read-token-audit-rollback.test.js` | Database/service integration | Catalog read-token mutation | Failed create and revoke audit appends roll back token mutations; failed revoke leaves issued token usable | Catalog read-token create/revoke services and structured audit append | 1 / 4. Tests both mutation paths and token-state rollback; separate from the audit-history row-count check below. |
| `test/integration/catalog/catalog-read-token-structured-audit-rollback.test.js` | Database/service integration | Catalog read-token structured audit | Failed structured audit append leaves both token state and audit history unchanged | Catalog read-token create transaction and `catalog_audit_events` | 1 / 3 after removing one exact duplicate audit-count assertion. Keeps the distinct audit-history rollback proof; it is not a duplicate of the token-state/revoke test. |
| `test/integration/catalog/catalog-settings-audit-rollback.test.js` | Database/service integration | Catalog settings and structured audit | Failed settings audit append rolls back the settings mutation | Catalog settings update service and structured audit transaction | 1 / 2. Distinct mutation boundary from Admin and read-token rollback suites. |
| `test/integration/catalog/catalog-tutorial-reset.test.js` | Database/service integration | Catalog tutorial lifecycle | Tutorial reset deletes tutorial databases while preserving real business systems | Catalog tutorial flags and `resetTutorialSystems()` | 1 / 9. Verifies tutorial flag toggling and selective deletion; distinct from inventory classification/filtering. |
