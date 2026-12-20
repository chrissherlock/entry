# Test invariant matrix

**Status:** Initial working matrix for issue #243  
**Baseline:** `main` at the test-suite inventory review; 138 Node test files  
**Purpose:** Map important system invariants to the test(s) that currently demonstrate them, the enforcement boundary, and remaining verification work.

This is a living map, not a coverage percentage report. A listed test name is evidence that a scenario is asserted; it does not by itself prove that every relevant branch or failure mode is covered. Rows marked **verify** require a direct source-to-test trace before the matrix is treated as complete.

## 1. Accounting and Books

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Journal commands reject arbitrary caller-supplied posting lines and validate tax, period and permissions before mutation. | Books accounting command/API | `accounting-commands.test.js`; `command-vs-event-boundary.test.js` | Service + HTTP/integration | Reviewed. Preserve the distinction between user commands and trusted module events. |
| Journal entries remain balanced in integer cents and invalid persisted ledger state is detectable. | Ledger integrity and persistence | `accounting-integrity.test.js`; `accounting-correctness-suite.test.js` | Unit/integration | Reviewed. Exact source-to-test mapping still to verify. |
| Journal mutation is prevented after posting; reversals are explicit. | Books DB triggers and reversal commands | `accounting-integrity.test.js`; `accounting-math-and-immutability.test.js`; `period-lock-reversal-commands.test.js` | DB + service | Reviewed. Compare trigger and service-level guarantees; both may be necessary. |
| Posting rules enforce module ownership, specificity, control-account constraints and deterministic preview/posting. | Posting-rules engine and Books event consumer | `posting-rules-engine.test.js`; `posting-rule-presets.test.js`; `control-account-enforcement.test.js` | API + integration | Reviewed. Preset seeding is a separate provisioning invariant. |
| Period locks prevent mutation and rejected posting is durable/recoverable. | Books period-lock and outbox paths | `accounting-commands.test.js`; `period-lock-reversal-commands.test.js`; `outbox-rejection-replay.test.js` | Service + integration | Reviewed. Map exact non-retryable rejection semantics next. |
| Trusted module-posting authority cannot be spoofed by the initiating actor or another module. | Trusted producer identity and ledger-event ingress | `command-vs-event-boundary.test.js`; `ledger-event-idempotency-tracing.test.js`; `receivables-ledger-events.test.js` | Security + integration | Reviewed. Preserve negative cross-module and unknown-source cases. |
| Control accounts have canonical module owners and overrides require dual-duty/authority controls. | Books control-account policy and SoD | `control-account-enforcement.test.js`; `ledger-immutability-control-guards.test.js` | DB + service | Reviewed. Source-to-test trace pending. |
| Functional-currency balances retain transaction-currency and FX provenance. | Books journal-line schema/API | `journal-line-transaction-currency.test.js`; `fx-phase1.test.js` | Persistence + service | Reviewed. |
| Reporting dimensions and cash-flow statements reconcile to ledger balances. | Books reporting/dimensions | `books-reporting-extensions.test.js` | Service | Filename/content reviewed; detailed branch audit pending. |

## 2. Security, identity and governance

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Unknown, missing or inactive actors fail closed; module grants do not silently widen. | Permission resolution / RBAC | `per-module-rbac-sod.test.js`; `sod-and-rbac-hardening.test.js`; `satellite-roles-and-core-rbac.test.js` | Policy + HTTP | Reviewed. Keep policy, router and satellite boundary proofs distinct. |
| SoD conflicts, dual-duty rules and waivers are validated and audited. | SoD policy and module authorization | `per-module-rbac-sod.test.js`; `erp-guid-and-sod-architecture.test.js`; `commercial-rbac-and-accounting.test.js` | Policy + integration | Reviewed. |
| Disabled modules and ungranted users cannot reach protected module APIs; client actor spoofing is rejected. | Module router and actor context | `security-issue-71-module-access-and-sod.test.js`; `satellite-roles-and-core-rbac.test.js` | HTTP | Reviewed. |
| Service tokens are scoped, expiring, revocable and attributed to their principal. | Auth middleware and service-token store | `integrations.test.js`; `api-v1-hardening.test.js`; `treasury-app-context.test.js` | HTTP + integration | Reviewed. Verify coverage across every satellite route group. |
| Password policy, lockout and first-run setup prevent default/insecure administrative access. | Auth service and initial setup middleware | `auth-hardening.test.js`; `phase0-hardening.test.js` | Service + HTTP | Reviewed. |
| CSP and response headers constrain script execution and embedding. | Security headers middleware and frontend asset policy | `csp-hardening.test.js`; `api-v1-hardening.test.js` | Middleware + source checks | Reviewed. Browser-level CSP behavior should be checked. |
| File paths, archive entries, filenames and CSV cells cannot trigger traversal or injection. | File/parser boundary | `file-parser-hardening.test.js` | Unit | Reviewed. |
| Server-to-server destinations cannot be supplied or overridden by untrusted clients. | Trusted service URL resolver and satellite dispatchers | `ssrf-url-hardening.test.js` | Unit + HTTP | Reviewed. |
| Audit records are append-only, tamper-evident, redacted and transactionally coupled to sensitive mutations. | Core/catalog audit stores and mutation transactions | `core-audit.test.js`; `catalog-audit-events.test.js`; `catalog-database-inventory.test.js` | DB + service + HTTP | Reviewed. Distinguish Core audit and Catalog audit streams. |

## 3. Core, onboarding and tenant lifecycle

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Core schema is bounded and versioned; audit triggers are append-only. | Core database schema | `core-db-schema.test.js` | DB | Reviewed. |
| One party can hold multiple roles without duplicate identity records. | Core party service | `core-parties.test.js` | Service | Reviewed. |
| Evidence provenance and research-to-verified state are preserved. | Core reference-data/evidence service | `core-reference-data.test.js` | Service | Reviewed. |
| Idempotent requests replay only when payload identity matches. | Core idempotency service and API middleware | `core-idempotency.test.js`; `api-v1-hardening.test.js` | Service + HTTP | Reviewed. Shared concept, separate Core/API boundaries. |
| Onboarding discovery and readiness gates preserve normalized amounts and explicit confidence states. | Core onboarding service | `core-onboarding-discovery.test.js`; `core-onboarding-sufficiency.test.js` | Service | Reviewed. |
| Cutover is atomic, posts opening balances and linked true-ups, and records known gaps/refinement work. | Core onboarding cutover + Books integration | `core-onboarding-cutover.test.js`; `layer1-dual-ui-onboarding-integration.test.js` | Service + end-to-end | Reviewed. |
| A readiness score cannot substitute for verified opening balances; overrides require explicit permission, reason and audit. | Books cutover controls | `cutover-controls.test.js` | Service | Reviewed. Do not collapse into Core onboarding test. |
| Tenant databases, module enablement and deletion/recreation do not leak state across tenants. | Catalog and module database lifecycle | `receivables-tenant-lifecycle.test.js`; `multidb-lifecycle-backup-cleanup.test.js`; `catalog-database-inventory.test.js` | Integration | Partially reviewed; verify tenant lifecycle coverage across all modules. |

## 4. Module posting and cross-module integration

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| A module emits a valid business event and Books independently validates the resulting journal. | Module outbox producer + Books consumer | `layer2-treasury-loan-lease-integration.test.js`; `layer3-commercial-payroll-stock-tax-integration.test.js`; `layer4-projects-investments-assets-integration.test.js` | Cross-module | Reviewed. Issue #135 covers strengthening intermediate transitions. |
| Layer 1 onboarding produces a real Books opening journal and true-up. | Core + Books APIs | `layer1-dual-ui-onboarding-integration.test.js` | End-to-end | Reviewed. |
| Shared outbox claims are exclusive, stale workers are fenced and retry/dead-letter state is consistent. | Shared outbox dispatcher | `shared-outbox-and-stock-dispatch.test.js` | Concurrency/integration | Reviewed. |
| Financial replay after timeout cannot duplicate a posting; permanent rejection has controlled recovery. | Books outbox and posting idempotency | `outbox-rejection-replay.test.js` | Integration | Reviewed. |
| Webhook event publication is transactionally coupled to source mutation and delivery can be retried safely. | Webhook outbox | `outbox-webhooks.test.js` | Integration | Reviewed. |
| Treasury bank statement evidence is immutable; matches/unmatches are append-only decisions. | Treasury statement import/reconciliation | `treasury-statement-import.test.js` | Service + DB | Reviewed. |
| Lease migration is idempotent and maps legacy novated data without losing schedule/deed details. | Canonical Leasing migration | `canonical-lease-consolidation.test.js`; `entry-leasing-module.test.js` | Migration | Same migrator is exercised from two legacy source DB origins (old Lease app DB and Books DB); keep both migration paths. |
| Cross-module trace context and external references remain correlated through asynchronous processing. | Request tracing and module integration | `integration-observability.test.js`; `request-tracing.test.js`; `ledger-event-context-tracing.test.js` | Integration | Reviewed. |

## 5. Tax, FX and specialist accounting

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Cash-basis GST follows payment allocations across periods without losing cents; accrual basis follows document dates. | Tax/BAS calculation engine | `cash-gst-and-bas-adjustments.test.js`; `bas-snapshots-and-cash-gst.test.js` | Calculation + persistence | Shared `cash-gst-engine.js` primitives tested directly and through ledger-backed `bas-snapshots.js` adapter; preserve both layers. |
| Lodged BAS snapshots remain immutable and post-lodgement adjustments are separately recorded. | BAS snapshot/adjustment persistence | `bas-snapshots-and-cash-gst.test.js`; `cash-gst-and-bas-adjustments.test.js` | Persistence | Same snapshot/adjustment primitives, but pure-engine and durable adapter assertions; compare exact repeated primitive assertions only. |
| Tax jurisdiction rates are dated, rounded deterministically and reversible. | Tax preset engine | `tax-presets-vectors.test.js` | Calculation | Reviewed. |
| FX conversions use exact integer/BigInt rounding; realized/unrealized FX and consolidation journals balance. | FX engine and Books ledger | `fx-phase1.test.js`; `fx-revaluation-and-consolidation.test.js`; `journal-line-transaction-currency.test.js` | Calculation + integration | Reviewed. |
| Loan interest accrual, facility headroom and remeasurement remain exact and auditable. | Loan engine and Books integration | `loan-interest-audit-engine.test.js`; `loan-remediation-tier1.test.js`; `loan-remediation-tier2-kestrel.test.js` | Calculation + integration | Reviewed. |
| Lease accounting preserves schedule conservation, classification, modifications and sublease/FX treatment. | Leasing accounting engine | `leasing-remediation-tier1.test.js`; `leasing-remediation-tier2.test.js`; `commercial-leasing-workflow.test.js` | Calculation + integration | Reviewed. |
| Payroll, Stock, Projects, Investments and Assets use exact values and enforce their domain posting constraints. | Specialist module services | `payroll-gross-to-net.test.js`; `stock-consumables-engine.test.js`; `projects-wbs-job-costing.test.js`; `investments-stage1-mvp.test.js`; `assets-register-depreciation.test.js` | Service | Initial review; broaden source-level mapping. |

## 6. UI, browser and developer diagnostics

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| UI presentation preferences never grant permissions or unlock unsupported workflows. | UI profile and capability boundary | `book-context-vs-ui-profile.test.js`; `dual-ui-profile.test.js`; `system-ui-and-entity-conversion.test.js` | Service + source/UI | Reviewed. Verify browser-level behavior. |
| Workbench shell exposes accessible navigation and responsive controls. | Shared shell and satellite pages | `frontend-shell-workbenches-a11y.test.js`; `ui-responsive-and-layout.test.js` | Source/UI + layout | Reviewed. Issue #154 is the broader browser accessibility acceptance scope. |
| Browser request IDs correlate with server trace/request IDs without masking network failures. | API client and request tracing middleware | `api-client-tracing.test.js`; `request-tracing.test.js` | Client + middleware | Reviewed. |
| Diagnostics access is tenant-scoped and exported traces are sanitized. | Trace search/export API | `request-tracing-auth.test.js`; `request-trace-store.test.js` | API + persistence | Reviewed. |
| Tutorial flow, scroll state and visual controls remain usable. | Tutorial UI | `tutorial-copy-and-flow.test.js`; `tutorial-scroll-stability.test.js`; `tutorial-spotlight-selectors.test.js`; `tutorial-account-lockout.test.js`; `tutorial-admin-password-confirm.test.js` | Source/UI + browser | Partially reviewed. |
| Legacy operational APIs are deprecated, write-frozen, archived and retired only after parity/readiness gates. | Legacy middleware and table-retirement services | `legacy-operational-retirement.test.js`; `legacy-operational-retirement-stage4.test.js`; `legacy-retirement-readiness.test.js` | Middleware + DB | Reviewed; stages are distinct safety gates. |

## 7. Known gaps and next verification

1. Complete the content-level review of all 138 Node test files, including assertion semantics and actual imports—not only filenames/test titles.
2. For each matrix row, identify the exact production function/router/constraint that enforces the invariant and verify the test would fail if that enforcement were removed.
3. Add links from rows to the relevant issue/acceptance criteria, especially #129 (cross-module contracts), #135 (business transitions), #140 (module acceptance), and #154 (browser accessibility).
4. Add the missing test-layer labels (unit, service integration, HTTP, browser, source/architecture) to the inventory.
5. Measure per-file CI duration and preserve diagnostic failure logs before changing test execution groups.
6. Do not set a global coverage percentage threshold until critical invariants and their test evidence are mapped and a baseline is measured.

## 8. Consolidation guardrails

- A shared business term is not proof of duplicate coverage.
- Two tests of different implementations may be intentional migration/compatibility coverage.
- Preserve negative, failure, recovery, concurrency, tenant-isolation and exact-cent assertions.
- Keep module-local tests and cross-module acceptance tests distinct.
- Extract shared fixture builders only when they reduce setup duplication without obscuring the invariant under test.
- Every removal or assertion reduction must identify the surviving test that proves the same invariant and demonstrate equivalent failure sensitivity.


### Legacy Books and operational compatibility paths

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Legacy Books ledger remains balanced, atomic and immutable while migration/retirement is in progress. | `src/models/ledger/ledger.js` and legacy Books database | `ledger.test.js` (foundational and journal tests); `accounting-integrity.test.js`; `period-lock-reversal-commands.test.js` | Legacy service + DB | `ledger.test.js` extraction planned. Preserve legacy-path tests until retirement criteria are met. |
| Legacy AP/AR, inventory, payroll and asset workflows remain behaviorally stable during migration to canonical modules. | `src/models/operations/*` legacy services | `ledger.test.js` Phase 7–10 scenarios; newer `apps/payables`, `apps/receivables`, `apps/stock`, `apps/payroll` module suites | Legacy integration + module tests | Similar business capabilities do not establish duplicate implementation coverage. Confirm legacy read/write support and retirement stage before removing. |
| Legacy routes are deprecated/write-frozen and legacy tables are archived/dropped only after parity and safety checks. | Legacy route guard, parity inspector and table retirement service | `legacy-operational-retirement.test.js`; `legacy-operational-retirement-stage4.test.js`; `legacy-retirement-readiness.test.js` | Middleware + DB lifecycle | Reviewed. |

## 9. Source-to-test verification — specialist modules and banking

This pass traced module-local tests to imported production services and compared them with the Layer 3/4 API scenarios. This is an implementation-boundary review, not a claim that every branch is covered.

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / gaps |
|---|---|---|---|---|
| Supplier/invoice normalization, duplicate blocking, exact early-payment APR, 3-way matching and exception holds. | apps/payables/service.js: normalizeSupplierName, normalizeInvoiceNumber, computeEarlyPayDiscountAprBps, createSupplier, captureAndMatchInvoice; constraints in apps/payables/db.js. | payables-p2p-matching.test.js; layer3-commercial-payroll-stock-tax-integration.test.js. | Pure unit + SQLite service + HTTP/E2E | Module test covers normalized duplicate suppliers/invoices, exact 3-way match, exception hold and payment-batch self-approval. Layer 3 exercises supplier → PO → receipt → invoice → outbox dispatch to Books and confirms a journal ID. Distinct layers. |
| Payables payment batches require independent approval in multi-user SoD mode. | apps/payables/service.js approvePaymentBatch; route in apps/payables/app.js. | payables-p2p-matching.test.js. | SQLite service | Self-approval and independent approval are asserted. HTTP authorization and status-transition edge cases need checking in the API/security pass. |
| Payroll calculation preserves cents, PAYG rounding, OTE treatment, deduction priority/net floor, super and balanced journal synthesis. | apps/payroll/gross-to-net.js calculateEmployeePayLine. | payroll-gross-to-net.test.js; Layer 3 calls POST /payroll/api/v1/gross-to-net/calculate. | Pure unit + HTTP integration | Key outputs and debit/credit equality are asserted. Layer 3 confirms API response. Neither test posts synthesized payroll lines to Books; “GL lines” means calculated synthesis, not a persisted journal. |
| Pay-run transitions enforce legal progression, independent approval and worker statutory/bank identifiers before LOCKED. | apps/payroll/gross-to-net.js validatePayRunTransition; apps/payroll/app.js route. | payroll-gross-to-net.test.js. | Pure unit; API route exists | Self-approval, missing USI and valid approval are tested. Invalid state names, disallowed transitions, missing BSB/account and non-SoD modes are not demonstrated by this file. |
| Consumable purchase/consumption preserve pack-to-unit cost precision, update batches/movements, emit outbox events and drive alerts. | apps/stock/consumables.js; apps/stock/db.js. | stock-consumables-engine.test.js; Layer 3 stock API scenario. | Pure unit + SQLite service + HTTP integration | Purchase/consume and one low-stock/expiry case are covered. Test confirms three outbox rows (two purchases plus consumption) but does not dispatch them to Books. |
| Multi-location inventory preserves quantity/value across transfers, converts UoM, allocates landed cost and records reason-coded adjustments. | apps/stock/warehouse-engine.js; stock database. | issue-28-multi-location-inventory.test.js. | SQLite service | Distinct warehouse engine from consumables. Checks in-transit value conservation, receipt, landed-cost allocation, reorder alert and damage adjustment. Historical issue-number title should eventually be supplemented with a behaviour-oriented name, not merged with consumables. |
| Project WBS controls capitalization, abnormal rework is expensed, and EVM/PoC calculates under/overbilling and onerous contract loss. | apps/projects/service.js: approveCapitalizationGate, recordCostEntry, computeProjectEvmAndPoc. | projects-wbs-job-costing.test.js; Layer 4 API scenario. | SQLite service + HTTP/E2E | Module tests exercise detailed calculations/treatment; Layer 4 verifies API path and Books outbox posting. Distinct depth. |
| Project time, billable expenses, WIP billing and profitability reporting remain correct. | apps/projects/job-costing.js; legacy Books report routes in src/app.js. | issue-29-projects-profitability-forecast.test.js. | SQLite service + Books HTTP | Separate job-costing/profitability workflow, not duplicate of newer WBS/CapEx service. Tests service calculations and report API. |
| Asset capitalization, depreciation and disposal preserve NBV/gain-loss in cents and emit accounting events. | apps/assets/service.js; apps/assets/db.js; routes in apps/assets/app.js. | assets-register-depreciation.test.js; Layer 4 API/outbox scenario. | SQLite service + HTTP/E2E | Module test covers straight-line, diminishing-value and disposal gain. Layer 4 verifies capitalization/depreciation events accepted by Books, but not detailed journal lines. Potential high-priority gap: asset_depreciation_runs has no unique constraint on (asset_id, period_date), and runMonthlyDepreciation inserts a new run/outbox event on each call. No test checks duplicate requests for the same asset and period. Confirm intended replay semantics before treating this as a defect. |
| Treasury separates ledger/cleared/float balances; virtual buckets cannot over-allocate; payment approval enforces SoD; cash forecast excludes escrow. | apps/treasury/service.js: balance recomputation, createVirtualBucket, initiatePayment, approvePayment, computeCashForecast, getControlBalances. | treasury-balances.test.js; treasury-outbox-forecast.test.js; Layer 2 integration. | SQLite service + outbox/integration | Covers pending vs cleared, value dates, aggregate bucket limit, independent payment approval, forecast variance and control-account tie-out. Separate from Books bank reconciliation. |
| Treasury statement imports preserve raw evidence, validate schema/date/currency/sign, prevent duplicate file/line imports, reconcile references and append immutable match decisions. | apps/treasury/statement-csv.js; apps/treasury/service.js import/match/reconciliation methods; triggers and unique constraints in apps/treasury/db.js. | treasury-statement-import.test.js. | Parser unit + SQLite service/DB | Broad coverage includes batch rollback, duplicate imports/lines, evidence immutability, manual match/unmatch, reconciliation completion and AR settlement provenance. Not the same subsystem as src/models/ledger/reconciliation.js. |
| Treasury outbox claims are exclusive and stale failures cannot overwrite newer acknowledgement; acknowledgements update Treasury projections. | apps/treasury/outbox-dispatcher.js adapter over packages/shared-outbox/index.js. | treasury-outbox-forecast.test.js; shared dispatcher tests. | Concurrency + integration | Treasury projection and shared dispatch-engine guarantees are separate responsibilities. Preserve both. |
| Loan redraw purpose lots exclude reversed bank errors; unclassified lots block clean sign-off; period locks and immutable review-pack hashes are enforced. | apps/tax/service.js: computeLoanRedrawDeductibility, ingestLoanInterestSummary, workpaper/review-pack services. | tax-redraw-workpaper.test.js; Layer 3 Tax API scenario. | Pure unit + SQLite service + HTTP/E2E | Pure calculation and persistence/workpaper behaviour are distinct. Layer 3 covers HTTP, idempotency header and 423 lock response. |
| Jurisdiction presets, dated tax-code versions and transaction posting preserve tax treatment and ledger effects. | src/models/finance/tax.js: calculateTaxBreakdown, applyJurisdictionPreset, createTaxedTransaction. | tax-presets-vectors.test.js; BAS/tax ledger suites. | Ledger service + DB | Legacy Books tax engine is distinct from apps/tax loan-redraw workpaper service. |
| Bank categorization rules are ordered and validated; equal/opposite transfers take precedence over categorization. | src/models/ledger/bank-rules.js: CRUD/validation, matchBankRule, detectInterAccountTransfers, categorization. | bank-rules-and-transfers.test.js. | Legacy Books service + SQLite | Separate from Treasury bank evidence/reconciliation. |
| Books statement parsers normalize QIF/MT940/CSV and deduplicate overlapping imports while preserving same-day identical purchases. | src/models/ledger/reconciliation.js; src/models/ledger/statement-parsers.js. | statement-parsers-and-fingerprinting.test.js; related reconciliation tests. | Parser unit + Books integration | Separate parser/import path from Treasury CSV importer; shared CSV tokenizer does not make their schemas, persistence or reconciliation semantics duplicates. |

### 9.1 Confirmed non-duplication across this cluster

- bank-rules-and-transfers.test.js and treasury-statement-import.test.js share a banking domain but exercise different data models and production services.
- statement-parsers-and-fingerprinting.test.js covers legacy Books parser/fingerprint behaviour; Treasury has its own schema adapter, evidence persistence and reconciliation lifecycle.
- stock-consumables-engine.test.js and issue-28-multi-location-inventory.test.js use separate stock engines and schemas.
- projects-wbs-job-costing.test.js covers WBS/capitalization/PoC; issue-29-projects-profitability-forecast.test.js covers time/expense/WIP profitability and legacy Books reporting.
- tax-presets-vectors.test.js exercises the Books tax engine; tax-redraw-workpaper.test.js exercises the Tax satellite app's loan-interest purpose-lot workflow.
- Layer 3/4 scenarios are API-to-Books integration tests. They intentionally repeat a subset of module behaviour to prove routing, authentication context and outbox-to-Books integration; they do not replace module edge-case tests.

### 9.2 Candidate coverage gaps requiring dedicated follow-up

1. Asset depreciation replay: no test proves the same asset/period cannot be depreciated twice. Current schema lacks a unique (asset_id, period_date) constraint, and service logic appears to create a new run/outbox event per call. Confirm intended semantics.
2. Payroll posting boundary: tests prove calculation and API response, but not a payroll-generated journal persisted by Books. Confirm whether Payroll is intentionally calculation-only or posting is expected elsewhere.
3. Payables exception/recovery: current module test covers match/hold and outbox creation; verify invoice correction, approval and retry/recovery in the wider app lifecycle.
4. Stock consumable valuation/recovery: focused test checks conversion, purchase/consumption value, alerts and outbox row count. Verify FIFO/batch depletion, waste/spoilage, stocktake adjustment and outbox replay coverage.
5. Projects/Assets event semantics: Layer 4 confirms dispatch counts but does not fully assert each posted journal's debit/credit roles, amount and source provenance. Compare with #129 and #135 before adding tests.

## 10. Source-to-test verification — FX, Investments, BAS, reporting and journal provenance

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / overlap |
|---|---|---|---|---|
| Currency precision, rate parsing/inversion, half-even conversion, dated rate lookup/import and permission-gated FX administration. | src/models/finance/fx.js; src/controllers/fx.js; FX routes mounted by src/app.js. | fx-phase1.test.js (6 tests, 95 assertion calls). | Pure unit + service/DB + HTTP/RBAC | The suite spans arithmetic helpers, persistence, CSV rate import, mounted routes, authentication and audit logging. It is not just a unit suite. |
| Realized settlement FX, period-end unrealized revaluation and inter-entity eliminations produce balanced ledger effects. | src/models/finance/fx-revaluation.js; src/models/ledger/consolidation.js; ledger posting. | fx-revaluation-and-consolidation.test.js (2 tests). | Ledger integration | Separate accounting consequences from FX rate CRUD/conversion covered in Phase 1. |
| Decimal shares, multi-currency trade settlement, disposal proceeds allocation and control-account variance classification retain exact precision. | src/models/investments/precision-boundary.js; control-account tie-out in src/models/ledger/control-accounts.js. | investment-precision-boundary.test.js (4 tests); tieout-and-investments-accounting.test.js. | Pure calculation + accounting service | Precision-boundary tests prove pure arithmetic; tie-out test checks timing difference vs true variance. Similar money values do not make these duplicates. |
| Investments buy/sell FIFO cost basis, realized gain, historical as-of cost basis and control balance are consistent. | apps/investments/service.js; apps/investments/db.js; Books ledger-events and control-account services. | investments-stage1-mvp.test.js; tieout-and-investments-accounting.test.js; Layer 4 API integration. | SQLite service + Books integration + HTTP/E2E | The three paths overlap on buy/partial sell at a high level, but prove different boundaries: module service FIFO; historical as-of reconstruction and Books event posting; API/outbox/control reconciliation. Preserve pending exact assertion comparison. |
| Cash/accrual GST attribution follows payment/document dates across periods; partial payments allocate GST cents correctly. | src/models/finance/cash-gst-engine.js; src/models/finance/bas-snapshots.js worksheet adapter. | cash-gst-and-bas-adjustments.test.js; bas-snapshots-and-cash-gst.test.js. | Pure calculation + ledger-backed persistence | Direct engine test exercises GST tax-point allocation and immutable snapshot/adjustment primitives. Adapter test computes worksheet from Books ledger data, persists lodged snapshot/hash and records adjustments. Shared primitives are intentional; adapter coverage is not redundant. |
| Lodged BAS snapshots remain immutable and post-lodgement changes are separately auditable. | src/models/finance/cash-gst-engine.js and src/models/finance/bas-snapshots.js. | cash-gst-and-bas-adjustments.test.js; bas-snapshots-and-cash-gst.test.js. | Pure engine + DB adapter | There is some deliberate primitive-level overlap (snapshot immutability and hash). Compare exact assertions before any consolidation; retain at least one engine contract and one durable persistence/trigger proof. |
| DGR donations follow Australian financial-year boundaries, refund handling and receipt tracking, with a protected report endpoint. | Legacy Books giving model/routes in src/app.js and ledger schema. | tax-deductible-giving.test.js. | Books HTTP integration | Single broad scenario exercises both ledger mutation and HTTP report. It is not part of the satellite loan-redraw Tax service. |
| Merchant/business metadata is normalized and suggestions/report aggregation use ledger data. | Legacy Books merchant metadata and reporting routes in src/app.js. | expense-business-metadata.test.js. | Books HTTP integration | Distinct metadata/report workflow, not duplicate of giving or generic expense entry tests. |
| Dimensional P&L/balance sheet, direct-method cash-flow reconciliation and budget scenario comparisons remain correct. | src/models/accounting/dimensions.js; src/models/ledger/reporting-extensions.js. | books-reporting-extensions.test.js. | Ledger service | Distinct reporting feature coverage. |
| Financial statements match independently computed fixture totals across opening balances, accruals, reversals, period boundaries and year-end close. | Books reporting/account balances and system context. | gaap-reporting-spec.test.js. | Ledger integration/specification | Reference-vector style specification test complements focused report-extension tests. Do not treat the overlapping report outputs as equivalent without comparing the underlying scenarios. |
| Journal lines preserve transaction currency, functional-currency amount and FX provenance through database version migration. | Books DB schema migration and journal-line persistence in src/models/ledger/ledger.js. | journal-line-transaction-currency.test.js. | File-backed DB migration + persistence | Uses a fresh on-disk database rather than in-memory DB; distinct persistence/migration boundary. |

### 10.1 Confirmed overlap that is intentional or needs exact comparison

- FX Phase 1 and Phase 2 are separate: Phase 1 covers currency/rate administration and conversion; Phase 2 covers realized/unrealized FX journals and consolidation.
- Investments precision helpers, module FIFO service, Books posting/tie-out and Layer 4 API acceptance are a layered test chain. Some buy/sell scenario facts recur, but the enforcement boundaries differ. Assertion-level redundancy remains to be checked before consolidation.
- BAS direct-engine and ledger-backed adapter tests share the same core GST/snapshot concepts. The pure-engine tests should prove deterministic calculation semantics; the adapter tests should prove correct sourcing from Books, persistence, immutable hash and audit records.
- Reporting-extension tests and the GAAP fixture specification test overlap in financial statement outputs but differ in purpose: targeted report features versus independent reference totals across accounting lifecycle events.

### 10.2 Test hygiene observations

- fx-phase1.test.js explicitly awaits server.close before closing its DB; journal-line-transaction-currency.test.js uses a file-backed temporary database and removes it in finally.
- bas-snapshots-and-cash-gst.test.js and the related pure-engine tests derive some dates from the current date. Confirm boundary assertions remain deterministic around year/quarter transitions; prefer fixed test clocks where date-relative setup is not itself the behaviour under test.
- Several filenames retain issue identifiers (#14, #57, #61, #70, #78/#79). The identifiers are useful provenance but should not be the only description of the invariant.

## 11. Source-to-test verification — UI architecture, tutorials and browser acceptance

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / overlap |
|---|---|---|---|---|
| UI profile and accounting-detail preferences affect presentation only; they never grant permissions or unlock unsupported entity workflows. | packages/shared-ui/dual-ui-profile.js; ERP preferences and entity-conversion store/routes. | dual-ui-profile.test.js; book-context-vs-ui-profile.test.js; system-ui-and-entity-conversion.test.js. | Pure model + migration/service + HTTP integration | These tests share the presentation/authorization boundary but cover distinct parts: shell navigation/template mapping, legacy profile migration and permission non-escalation, durable system defaults/user overrides, entity conversion and Admin Duty. Retain all layers. |
| ERP UI preferences and entity conversion are persisted with audit history; entity conversion requires explicit confirmation and is non-destructive. | src/models/erp/erp-db.js store methods and src/app.js API routes. | system-ui-and-entity-conversion.test.js. | File-backed ERP/Books DB + HTTP | Unit and HTTP portions share workflow but prove store semantics vs route authorization/status behavior. Test owns temp directory and closes server/catalog/databases in cleanup. |
| Satellite pages mount shared navigation using CSP-safe external scripts; UI assets parse and key settings/accessibility attributes remain present. | Satellite HTML/JS, packages/shared-ui, frontend shell assets. | frontend-shell-workbenches-a11y.test.js. | Source/architecture + syntax | Intentionally source-level. It checks script mounting, HTML escaping, accessibility attributes, JavaScript syntax and Lease UI/API wiring. These are architecture/asset checks, not substitutes for browser behaviour. |
| Responsive shell and selected tables/steppers retain expected layout constraints. | Public CSS and satellite page markup. | ui-responsive-and-layout.test.js. | Source/CSS | Static CSS/markup contract. No real viewport rendering in this file; keep distinct from future browser responsive tests. |
| Tutorial copy, selector IDs, scroll transitions and spotlight targets remain aligned with the authored tutorial UI. | public tutorial content, scripts and DOM selector IDs. | tutorial-copy-and-flow.test.js; tutorial-scroll-stability.test.js; tutorial-spotlight-selectors.test.js. | Source/content/DOM contract | Tests are mostly source/selector assertions. They catch content drift and broken selector contracts but do not prove a complete live tutorial interaction. No corresponding Playwright tutorial workflow is present in the current browser specs. |
| Tutorial account lockout can be disabled only through supported test/admin settings without weakening production lockout. | Catalog/tutorial settings and app routes. | tutorial-account-lockout.test.js; tutorial-admin-password-confirm.test.js. | HTTP/integration + source/config | Separate security/configuration behaviour from tutorial content/layout assertions. |
| A fresh isolated Entry instance can be provisioned, authenticated and served to a real browser. | Playwright fixture environment and app startup. | entry-smoke.spec.js; entry-fixtures.spec.js; tests/browser/fixtures/entry-environment.js; tests/browser/global-teardown.js. | Browser smoke + worker fixture | Smoke verifies live/ready endpoints, root navigation, title and skip link. Fixture provisions a fresh Catalog, system and role-specific principals using one-time setup token and random passwords. |
| Catalog inventory is visible only to Catalog Admin/read-token principals; read-only bearer tokens cannot mutate or read token/audit secrets; revocation is effective. | Catalog inventory/read-token API, UI and audit log. | entry-fixtures.spec.js: Catalog Admin inventory test. | Browser UI + API authorization | Strong mixed browser/API scenario: checks UI, session vs bearer access, tenant and anonymous denial, read-only token scope, secret non-disclosure, revocation and audit integrity. |
| Receivables workbench supports maker/checker debit memo and late-fee flows with distinct principals. | Receivables UI/API, module RBAC and Books posting. | entry-fixtures.spec.js: Receivables workbench test. | Browser E2E | Distinct from Node Receivables service/HTTP tests because it exercises rendered workbench interactions and browser request/response behavior. |
| Browser test credentials and data are ephemeral and not retained in test artifacts. | tests/browser/fixtures/entry-environment.js and global-teardown.js; Playwright config. | entry-fixtures.spec.js; fixture and teardown modules. | Test infrastructure/security | Per-worker fixture provisions isolated data; random passwords and one-time setup token; traces/screenshots/video disabled for credential-bearing tests; teardown only removes a validated .tmp/playwright-data-* path. Preserve these safeguards. |

### 11.1 Browser suite scope and current gaps

The current browser suite has one smoke test and three focused acceptance tests. It is not a broad browser regression suite for all modules. The substantive browser coverage is concentrated on Catalog inventory/read-token security and the Receivables debit-memo/late-fee workbench. The other module workflows remain covered at Node service/API or cross-module integration layers.

The browser fixture is deliberately careful with secrets and cleanup. Do not enable Playwright trace, screenshot or video retention for the credential-bearing fixture without a security review and explicit redaction strategy.

The static frontend tests are not redundant with Playwright: they check source contracts and broad asset syntax; Playwright checks selected rendered workflows. Conversely, static checks should not be counted as proof of keyboard navigation, screen-reader behavior, responsive rendering or complete browser workflows. Issue #154 remains the broader accessibility acceptance scope.

### 11.2 Follow-up test gaps

1. Add actual browser responsive viewport assertions only where user-critical behavior is not already covered by #154.
2. Add one complete tutorial browser journey if tutorial correctness is a release-critical workflow; source-level copy/selector tests alone do not prove interaction.
3. Broaden browser E2E coverage only after module acceptance scope (#140) identifies the highest-value user journeys. Avoid duplicating all module API tests in Playwright.
