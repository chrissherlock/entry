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
| Payroll gross-to-net calculation preserves cents, PAYG rounding, OTE, deduction priority/net floor, super and balanced journal synthesis. | apps/payroll/gross-to-net.js calculateEmployeePayLine; apps/payroll/app.js. | payroll-gross-to-net.test.js; Layer 3 calculation API scenario; entry-erp-satellite-apps.test.js. | Pure unit + HTTP + satellite/Books integration | Focused tests prove calculation and standalone transition validation. entry-erp-satellite-apps proves a persisted Entry.Pay run and Books journal, but that run is created by the legacy src/models/operations/payroll.js service. apps/payroll/app.js routes POST /runs through createPayroll, while gross-to-net/calculate and pay-runs/validate-transition are separate endpoints. The payroll_runs schema has no pay-run state/preparer/approver fields. The new 7-step calculator and SoD state machine are therefore not demonstrated as the workflow used for persisted payroll runs. Track the complete statutory/state/outbox lifecycle under existing #131 and module acceptance evidence under #140; do not create a duplicate issue here.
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
2. Payroll workflow integration: verify whether the new 7-step gross-to-net calculator and pay-run SoD state machine are intended to govern persisted payroll runs. Current POST /runs delegates to the legacy operations payroll service; the calculator/transition endpoints are separate and the payroll_runs schema has no workflow state or approver fields. Track the complete payroll lifecycle under existing #131 and its minimum acceptance scenario under #140.
3. Payables exception/recovery: current module test covers match/hold and outbox creation; the Layer 3 test proves only successful dispatch. Module-specific rejection/correction/replay and acknowledgement projection are missing from the reviewed tests; tracked under #129/#140.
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

## 12. Source-to-test verification — security, RBAC/SoD, tracing and outbox

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / overlap |
|---|---|---|---|---|
| Permission evaluation fails closed for absent actors and maps only explicitly supported legacy roles; module operational/domain roles and SoD conflicts are validated. | src/models/auth/permissions.js; src/models/erp/sod-conflict-matrix.js; src/models/erp/erp-db.js grant preview/update methods. | per-module-rbac-sod.test.js; sod-and-rbac-hardening.test.js; erp-guid-and-sod-architecture.test.js. | Policy unit + ERP DB + HTTP integration | per-module suite covers role templates, active/inactive grants, domain roles, conflict rules, waivers and HTTP lifecycle. sod-and-rbac adds null/undefined actor and API bypass regression. ERP architecture suite checks persisted grants and tenant context. Similar SoD terms, distinct layers. |
| A user cannot access disabled/ungranted satellite modules, spoof actor identity, or self-select a weaker governance mode. | Module app-access middleware and server-side context in satellite routers; ERP grant resolution. | security-issue-71-module-access-and-sod.test.js; satellite-roles-and-core-rbac.test.js; wave1-auth-hardening.test.js. | HTTP integration | Issue 71 exercises all six newer routers and Treasury governance mode; satellite/core suite adds Core actor/tenant/IDOR and cross-app role enforcement; Wave 1 is a cross-cutting identity/provisioning regression bundle. Preserve distinct route surfaces. |
| Discovery/onboarding items and cutover operations are filtered and authorized by module grants. | Core onboarding API and ERP grant resolution. | discovery-onboarding-wizard-rbac.test.js. | Multi-tenant HTTP integration | Exercises different endpoints and post-cutover calibration; not duplicate of generic module-access middleware tests. |
| Password rules, lockout, cache-control and live security settings are enforced. | src/models/auth/password-policy.js; auth service and auth routes in src/app.js. | auth-hardening.test.js; tutorial-account-lockout.test.js; tutorial-admin-password-confirm.test.js. | Pure unit + HTTP | Auth hardening covers global password and lockout policy. Tutorial tests cover separate tutorial-account provisioning and administrative confirmation. |
| Fresh installs require a one-time setup token; nested transactions/savepoints roll back safely; logs and diagnostics redact secrets and correlate request IDs. | src/models/ledger/db.js transaction helpers; Catalog setup flow; logger/diagnostics middleware. | phase0-hardening.test.js. | DB + Catalog + HTTP integration | Broad foundation test bundle. Its grouped tests are cross-cutting but not redundant with focused idempotency/password/trace suites. |
| CSP and response headers constrain script execution and embedding; frontend avoids unsafe inline style mutation. | src/middleware/security-headers.js and public API client assets. | csp-hardening.test.js; api-v1-hardening.test.js. | Middleware + source check | Header middleware behaviour and client source contract are distinct aspects of the same policy. |
| Service tokens are scoped, expiring/revocable, attributed and cannot be used beyond their declared scopes. | Auth/service-token middleware and credential store in src/app.js/auth modules. | api-v1-hardening.test.js; integrations.test.js; treasury-app-context.test.js; browser Catalog read-token scenario. | HTTP + browser | Multiple token types and surfaces are intentionally covered separately: system API tokens, integration tokens, Treasury app context and Catalog read-only inventory tokens. |
| Idempotency keys bind canonical request payloads, serialize concurrent duplicate mutations and reject payload conflicts. | src/middleware/idempotency.js; Core idempotency store. | api-v1-hardening.test.js; core-idempotency.test.js; ledger-event-idempotency-tracing.test.js; command-vs-event-boundary.test.js. | Middleware + DB + HTTP | Same replay concept, different command/event boundaries and stores. Preserve conflict and concurrent execution checks; compare exact shared helper use before consolidation. |
| Trusted module events require signed producer identity; human actor permissions cannot authorize spoofed privileged module posting; arbitrary raw lines are rejected. | packages/shared-config/trusted-url.js dispatch signing; src/controllers/ledger-events.js; src/models/accounting/ledger-events.js and commands.js. | command-vs-event-boundary.test.js; ledger-event-idempotency-tracing.test.js; receivables-ledger-events.test.js; accounting-commands.test.js. | Security + API + Books integration | command-vs-event suite compares trusted event ingress with ordinary command ingress. ledger-event test adds HTTP replay and unsigned producer rejection. Keep producer trust separate from user RBAC. |
| Trusted service URLs cannot be supplied via untrusted Host/body fields; all satellite dispatchers reject SSRF targets. | packages/shared-config/trusted-url.js; satellite app dispatch routes. | ssrf-url-hardening.test.js. | Pure URL validation + HTTP integration | Includes all seven satellite dispatchers. This is a distinct trust-boundary suite, not a generic route authorization test. |
| Request context propagates across async work, spans restore after errors, sensitive values are redacted and in-memory traces remain bounded/searchable. | src/middleware/request-tracing.js. | request-tracing.test.js. | Unit/async context | Core tracing runtime; not duplicated by persistence or authorization tests. |
| Durable trace storage is bounded, tenant-scoped, migrated and searchable by upstream correlation. | src/models/diagnostics/trace-store.js and worker. | request-trace-store.test.js. | DB/worker integration | Persistence queue, retention/pruning, caps, tenant filters and schema migration. Separate from in-memory tracing engine. |
| Trace search/detail/export is authorized across Catalog vs tenant scopes and exports are sanitized. | Diagnostics API routes and RBAC/tenant scoping in src/app.js. | request-tracing-auth.test.js. | HTTP authorization | Distinct authorization/export boundary. |
| Browser API calls retain bounded client correlation IDs and authoritative server trace/request IDs, without fabricating server traces on network failure. | public API client tracing wrapper; request-tracing middleware. | api-client-tracing.test.js; integration-observability.test.js. | Browser JS unit + HTTP integration | Client VM tests cover fetch wrapper; integration observability checks real request-to-server trace continuity and reconciliation. |
| Ledger-event requests use a ledger bound to the exact DB handle and retain trace context across read/write/post. | src/controllers/ledger-events.js resolveRequestLedger; request-tracing context. | ledger-event-context-tracing.test.js. | Controller/service unit | Distinct from event producer trust and idempotency. |
| Diagnostics UI exposes filters/timeline and calls protected trace API. | public diagnostics UI and trace routes. | request-tracing-ui.test.js. | Static UI/API contract | Small source-level contract; browser interaction coverage remains limited. |
| Shared outbox dispatch is exclusive, ordered, fenced against stale workers, validates acknowledgements and handles retries/dead letters consistently. | packages/shared-outbox/index.js; per-module adapters. | shared-outbox-and-stock-dispatch.test.js; outbox-rejection-replay.test.js; treasury-outbox-forecast.test.js. | Concurrency + adapter integration | Shared engine tests cover generic lease/retry/ack/ordering. Books rejection/replay and Treasury/Lease/Receivables adapters prove domain-specific projection/recovery. Do not combine by common words alone. |
| Module manifests, API contracts and selected transactional regressions stay aligned with module implementations. | src/models/shared/compatibility.js; OpenAPI docs; assets/stock/projects service transaction boundaries. | contracts-manifests-transactions.test.js; openapi-contract.test.js; compatibility-matrix-drift.test.js. | Architecture/contract + focused DB regression | contracts-manifests mixes contract metadata with narrow regression tests for atomic asset disposal outbox, stock valuation/allocation and job-costing BigInt math. It has some domain overlap with module tests but protects distinct transactional edge cases. |

### 12.1 Consolidation assessment

The RBAC/SoD files are not a single repeated test suite. They exercise policy resolution, persisted grants/waivers, middleware and router enforcement, tenant boundaries, and cross-module operational workflows. The older Wave 1/Wave 3 bundles are candidates for better naming or test-case extraction only after a one-to-one assertion map; their age/issue-based names do not prove duplication.

Tracing tests form an intentional pipeline: browser correlation → request middleware/context → in-memory trace → durable store → tenant/Catalog authorization/export → UI. The integration-observability and ledger-event tracing tests verify links between these layers. Combining them would make failures harder to localize.

The outbox tests likewise separate shared dispatcher mechanics, Books command/event acceptance, and each module's acknowledgement projection. Preserve that layering.

### 12.2 Evidence gaps to verify

1. Determine whether every API hardening and service-token test covers expiry boundaries, token rotation and revocation races, not just normal expiry/revoke.
2. Review the grouped Wave 1 and Wave 3 tests assertion-by-assertion against focused tests before deciding whether any test cases should move into clearer files.
3. Verify the seven dispatcher paths in ssrf-url-hardening.test.js remain synchronized with the actual registered satellite app set (avoid a stale hard-coded list).
4. Review architecture/source checks for brittleness: assert stable contracts and forbidden behavior, not incidental formatting or exact source layout.

## 13. Source-to-test verification — Core, Catalog, lifecycle and module governance

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / overlap |
|---|---|---|---|---|
| Core database is bounded/versioned and audit rows are append-only; Core audit hash chain detects tampering. | src/models/core/db.js; src/models/core/audit.js. | core-db-schema.test.js; core-audit.test.js. | DB schema + service | Separate schema/trigger and audit-chain responsibilities. Catalog audit tests cover a different database and event stream. |
| Core governance enforces self-approval rules and distinguishes multi-user from sole-trader/personal modes. | src/models/core/governance.js. | core-governance.test.js; core-api-integration.test.js. | Service + HTTP | Unit tests prove policy; Core API integration proves endpoint wiring. |
| Core idempotency replays matching payloads without re-execution and rejects payload mismatch. | src/models/core/idempotency.js and Core router. | core-idempotency.test.js; core-api-integration.test.js. | Service + HTTP | Different from Books request middleware idempotency: separate domain store and semantics. |
| One canonical Core party supports multiple roles and verified payment rails without duplicate identity. | src/models/core/parties.js. | core-parties.test.js; core-api-integration.test.js. | Service + HTTP | Core domain identity, not Catalog or Books contact identity. |
| Core evidence/reference data retains provenance, confidence and research-to-verified lifecycle with exact conversion. | src/models/core/reference-data.js. | core-reference-data.test.js; core-api-integration.test.js. | Service + HTTP | Distinct from onboarding discovery status transitions. |
| Onboarding discovery normalizes values, seeds profile-specific question packs and transitions research/estimated/verified states. | src/models/core/onboarding.js and supporting Core services. | core-onboarding-discovery.test.js; core-onboarding-sufficiency.test.js; core-api-integration.test.js. | Service + HTTP | Discovery math/state and four-pillar sufficiency/cutover readiness are different phases. |
| Cutover requires sufficiency or an explicit known-gaps override, commits atomically, records refinement work and posts linked true-up. | src/models/core/onboarding.js and Books cutover integration. | core-onboarding-cutover.test.js; layer1-dual-ui-onboarding-integration.test.js; core-api-integration.test.js. | Service + cross-module + HTTP | Multiple layers intentionally prove Core state, real Books journal and API contract. Do not count these as exact duplicates. |
| Catalog audit events are append-only, hash chained, redacted, searchable/paginated and transactionally coupled to mutations. | src/models/catalog/audit-events.js and Catalog mutation transactions. | catalog-audit-events.test.js; catalog-database-inventory.test.js; browser Catalog audit scenario. | DB/service + HTTP + browser | Catalog-specific event stream. Browser verifies selected rendered actions; Node tests exercise tampering, rollback and pagination. |
| Catalog database inventory reports enabled/provisioned state without exposing filesystem paths; read tokens are scoped, hashed, bounded, revocable and audit-coupled. | src/models/catalog/catalog.js, Catalog read-token store/routes and inventory endpoints. | catalog-database-inventory.test.js; entry-fixtures.spec.js. | DB + HTTP + browser | Node suite includes expiry, rollback on audit failure, migration and API boundary. Browser covers UI create/revoke and secret non-disclosure. Distinct coverage layers. |
| ERP identity/grants are persisted per ERP system and survive migration from Books; module ownership and role state are explicit. | src/models/erp/erp-db.js; Catalog system context; module registry. | erp-guid-and-sod-architecture.test.js; master-plan-unification.test.js. | Multi-DB + HTTP integration | ERP identity and shared identity provisioning are cross-system invariants. |
| Module registry aliases resolve to immutable canonical IDs; unknown/ambiguous keys fail closed. | src/models/shared/module-registry.js and posting-rule module normalization. | module-registry.test.js. | Pure architecture/service | Distinct from runtime module availability/registry composition. |
| Canonical module specifications, registry entries, runtime mounts and shell catalogue agree; availability/completeness/verification are separate dimensions. | src/models/shared/module-registry.js; canonical module specs; app composition; apps/shell/index.js. | module-lifecycle-governance.test.js. | Architecture/source + runtime composition | Source-level checks are appropriate for this repository invariant. Preserve tests but prefer semantic parsing/contracts over incidental source formatting. |
| Domain ownership matrix has one authoritative operational owner and explicitly separates shared workflows (Books vs satellite modules). | src/models/shared/domain-ownership.js; canonical registry; docs/architecture records. | domain-ownership-boundaries.test.js. | Architecture/governance | Documentation/registry contract. It is not a second runtime posting test. |
| Compatibility matrix, OpenAPI, Books API docs and live database schema version do not drift. | src/models/shared/compatibility.js; OpenAPI/docs; DB migration. | compatibility-matrix-drift.test.js; contracts-manifests-transactions.test.js. | Contract + live DB | Complementary: compatibility test checks broad documentation/schema alignment; contract test checks manifest and selected payload/transaction regressions. |
| External module registration, sample POS sync and disabling a module preserve financial history. | Module registry/integration API and Books ledger. | module-architecture.test.js. | HTTP + integration | Distinct third-party integration/disable lifecycle scenario. |
| Multi-DB readiness distinguishes Catalog health from per-system degraded/unready states without leaking file paths. | src/runtime.js readiness evaluator and readiness routes. | readiness.test.js. | Runtime + HTTP | Distinct from module business readiness/verification dimensions. |
| Backup/restore, system deletion/reset and graceful shutdown preserve/clean all ERP and satellite databases. | Catalog backup/restore and deletion; runtime shutdown composition. | multidb-lifecycle-backup-cleanup.test.js. | Filesystem + multi-DB integration | Covers operational resource lifecycle; no equivalent in ordinary module service tests. |
| Legacy operational routes advertise deprecation, become write-frozen/retired only through explicit stages, and tables are archived/dropped only after parity gates. | src/middleware/legacy-operational-deprecation.js; src/models/ledger/legacy-parity.js; retirement services. | legacy-operational-retirement.test.js; legacy-operational-retirement-stage4.test.js; legacy-retirement-readiness.test.js. | Middleware + DB lifecycle | Distinct stages: deprecation/write-freeze; archival and table-drop transaction; readiness inspector. Do not consolidate into one generic test. |
| Planning docs have one authoritative roadmap and obey lifecycle metadata/path governance. | Repository docs/plans structure and metadata. | docs-lifecycle-governance.test.js. | Repository governance | Not application test coverage; keep in developer governance/architecture suite. |
| Master plan integration keeps shared identity, nested transactions, per-system configuration/provisioning/diagnostics and standalone Leasing→Books outbox working. | Catalog, shared identity package, ERP runtime, standalone Leasing app and Books event ingress. | master-plan-unification.test.js. | Broad system integration | A broad smoke/architecture integration scenario. It overlaps multiple narrow tests by design but proves the composed deployment path. Preserve until equivalent composed-path coverage exists. |

### 13.1 Core and Catalog test layering

Core unit/service tests and core-api-integration.test.js intentionally repeat the six Core acceptance domains through HTTP. The unit tests localize failures to domain rules; the API test proves route, serialization, authentication and composition. The same principle applies to Catalog: direct DB/service tests, HTTP inventory tests and the Playwright UI acceptance test are separate proof points.

Catalog audit and Core audit are not duplicates. They are separate stores, schemas and trust boundaries.

### 13.2 Legacy retirement and architecture

The three legacy-retirement tests represent staged safeguards, not three implementations of the same outcome:
- deprecation headers and write-freeze;
- readiness/parity inspection;
- archive integrity and transactional retirement/route disablement.

Similarly, module-registry alias resolution, module lifecycle composition and domain ownership are three distinct architecture contracts. Preserve their separate failure signals.

### 13.3 Broad integration scenario caution

master-plan-unification.test.js and layer1–4 integration tests exercise composed system behavior. They will naturally touch code already covered by narrow tests. Their value is the wiring and deployment topology. Avoid reducing them merely because the same domain method appears in a focused unit test.

## 14. Source-to-test verification — remaining operational, Receivables and compatibility suites

| Invariant / behaviour | Enforcement boundary | Test evidence | Layer | Verified findings / overlap |
|---|---|---|---|---|
| Books audit chain is tamper-evident and auditor export bundles include verified audit, CoA, Trial Balance and a bundle hash. | Books audit storage and finance report/export services. | audit-chain-and-export.test.js. | SQLite service + report/export | Separate from Catalog audit and Core audit: different databases, event sources and export contents. |
| Date locks produce deterministic 423 PERIOD_LOCKED metadata and fiscal-year close is tagged as a system close. | src/models/ledger/ledger.js assertDateNotLocked/closeFiscalYear and period controls. | books-period-lock-code.test.js; period-lock-reversal-commands.test.js; accounting-commands.test.js. | Pure/service + command integration | The small code-level test pins error contract; broader suites prove command and reversal effects. This is deliberate layering. |
| Entry.Lease is mounted in the ERP portal with an isolated module DB, lossless migration and no unintended writes to Entry.Books DB. | Catalog module composition, apps/leasing/app.js, apps/leasing/db.js and migration. | entry-erp-leases.test.js; canonical-lease-consolidation.test.js; entry-leasing-module.test.js. | Multi-DB HTTP + migration | entry-erp-leases tests the extracted satellite boundary; migration suites test different legacy source origins and data mappings. |
| Satellite modules (Loan, Stock, Payables) have isolated DBs, preserve financial authority in Books, and enforce per-app entitlements/module governance. | Catalog app composition, satellite app DB factories, ERP grants and module enablement. | entry-erp-satellite-apps.test.js; erp-guid-and-sod-architecture.test.js; security-issue-71-module-access-and-sod.test.js. | Multi-DB HTTP integration | Satellite extraction, user entitlement filtering and Catalog Admin enable/disable are separate assertions from generic RBAC policy tests. |
| Commercial O2C/P2P lifecycle preserves quote/order/delivery/invoice/credit note and purchase request/four-eyes/PO/partial receipt/3-way match transitions. | src/models/commercial/lifecycle.js and Books ledger posting. | issue-27-commercial-lifecycle.test.js; Layer 3 Payables integration. | SQLite service + Books integration | Legacy/general commercial lifecycle is broader than the newer Payables invoice-matching module. Similar P2P vocabulary is not duplication: one tests commercial order lifecycle, the other AP invoice processing and outbox. |
| Leasing profiles explicitly support/reject accounting structures, ATO estimates remain marked as estimates, and low-value exemption thresholds are jurisdiction/standard/effective-date aware. | Leasing accounting profile and exemption rules. | leasing-accounting-profiles.test.js; leasing-remediation-tier1.test.js. | Pure policy/calculation | Policy eligibility and accounting schedule calculations are separate. |
| Lease Kestrel scenarios preserve incentive/IDC, scope reductions, deferred tax, period-end batches and operational tooling. | apps/leasing/service.js and enterprise-service.js. | leasing-remediation-phase6-kestrel.test.js; leasing-remediation-tier1.test.js; leasing-remediation-tier2.test.js. | SQLite service + accounting scenario | Phase 6 Kestrel is a scenario bundle spanning enterprise workflows; tier suites cover targeted recognition/measurement behaviours. Historical phase naming should not drive deletion. |
| Loan audit calculates offset-adjusted principal, caps offset, applies effective-dated rates, day-count basis, business-day cutoff and statement variance; persists facility/schedule/what-if/reconciliation. | src/models/finance/loan-audit.js and loan service. | loan-audit.test.js; loan-interest-audit-engine.test.js; loan-remediation-tier1.test.js; loan-remediation-tier2-kestrel.test.js. | Pure engine + SQLite service + integration | loan-audit is the broader legacy Books loan calculator/service; loan-interest-audit-engine covers precision/accrual and counterfactual analysis; remediation tiers cover specialist lending workflows. |
| Loan events dispatch with producer identity, retry/dead-letter policy and control-reconciliation balances. | apps/loans outbox adapter over packages/shared-outbox/index.js; Books control-account service. | loan-outbox-reconciliation.test.js; shared-outbox-and-stock-dispatch.test.js. | Module adapter + shared dispatcher integration | Module-specific owner mismatch and reconciliation projection are not duplicates of generic lease/claim semantics. However, the HTTP enqueue/dispatch routes are not covered by the helper-level tests and appear to permit any module operator to manufacture trusted events; tracked as [#248](https://github.com/chrissherlock/entry/issues/248). |
| Legacy Novated Lease calculation, tax/GST, multi-vehicle schedules, settlement, pool reconciliation and audit diffs remain correct. | src/models/finance/novated-lease.js and legacy Books API. | novated-lease.test.js; novated-schedule-fixes.test.js. | Calculation + Books DB + HTTP/UI | novated-lease covers legacy calculation/service; schedule-fixes covers a newer Catalog/HTTP/UI schedule editor and audit diff. |
| Mid-term novated onboarding computes minimum residual estimates and posts/reverses opening balances in Books. | Legacy novated lease engine, apps/leases DB and Books ledger. | novated-midterm-onboarding.test.js; novated-lease.test.js. | Calculation + cross-database posting | Separate onboarding and opening-balance/reversal path from recurring deduction schedule editing. |
| Receivables core lifecycle validates customers/invoices, preserves cents/tax, reserves pending balances, handles receipts/credits/debit memos/writeoffs/disputes, and posts only after Books acknowledgement. | apps/receivables/service.js, db.js and outbox adapter. | receivables-module.test.js (25 tests / 299 assertion calls); shared outbox and Layer 3/Receivables scenarios. | SQLite service + concurrency/outbox integration | Main Receivables behavioral suite. Large by design; preserve as domain regression baseline. |
| Receivables HTTP routes enforce operational role/duty gates, audit actor attribution and Books posting queue semantics. | apps/receivables/app.js route middleware and service calls. | receivables-http.test.js (2 tests / 71 assertion calls). | HTTP integration | Separate from service invariants and from Playwright UI flows. |
| Receivables tenant tie-out resolves the correct tenant DB/module GUID and reconciles to Books by ledger. | Receivables tenant DB resolver, module registry and Books control-account tie-out. | receivables-books-reconciliation-tenant.test.js. | Multi-tenant HTTP + DB + Books integration | One large cross-tenant reconciliation test (49.6 KB); keep separate from per-tenant module calculations. |
| Legacy AR migration is dry-run safe/idempotent, scoped to destination ledger, derives balances from posted movements and can rehearse/rollback from backup. | apps/receivables/migrate-legacy.js and migration DB schema. | receivables-migration.test.js (4 tests). | Migration + DB/backup | Distinct migration safety; do not combine with runtime tenant lifecycle. |
| Receivables adjustment workbench exposes source-linked debit memo/late-fee actions and server-derived role capabilities. | apps/receivables public UI, workbench API and role-gated routes. | receivables-adjustments-workbench.test.js; receivables-ui.test.js; entry-fixtures.spec.js. | Source/VM + HTTP contract + browser E2E | Three layers: workbench model/capability contract, browser-client/UI contract and real browser maker/checker workflow. |
| Receivables invoice/credit memo UI supports multiple tax-coded lines and retains idempotency keys across POST retries. | apps/receivables public client scripts. | receivables-ui.test.js. | Source/VM syntax/contract | Client source contract; browser workbench test covers a selected live workflow but not all invoice composer states. |
| Shared CSV parser handles quoting, multiline records, BOM/CRLF and structured invalid-input/size errors. | packages/shared-csv/index.js. | shared-csv.test.js; Treasury and Books parser suites. | Pure parser unit | Parser primitive tests are intentionally separate from Treasury/Books schema-specific adapters. |
| Shared project/location dimensions, external references and historical interpretability survive archival and affect dimensional Books reports. | src/models/accounting/dimensions.js; src/models/ledger/reporting-extensions.js; dimension routes. | shared-dimensions.test.js; books-reporting-extensions.test.js. | Books HTTP + reporting service | Shared-dimensions exercises CRUD/archival/external references and posts through accounting commands; reporting extensions test calculations and filters. |
| DB schema migrations create backups, support dry-run, reject newer/too-old schema versions and enforce compatibility/restore version guards. | Catalog migration/versioning and backup restore code. | versioning-compatibility.test.js; compatibility-matrix-drift.test.js; multidb-lifecycle-backup-cleanup.test.js. | File-backed DB migration + HTTP diagnostics | Three separate boundaries: migration/version guards, documentation/schema drift and operational backup/restore across module DBs. |
| Runtime configuration, readiness/liveness, graceful shutdown and timeout fallback coordinate HTTP and DB resources safely. | src/runtime.js; src/app.js health/readiness routes. | runtime.test.js; readiness.test.js; multidb-lifecycle-backup-cleanup.test.js. | Runtime + HTTP + resource lifecycle | Related operational tests have distinct focus: runtime policy/shutdown, readiness states, and all-DB backup/delete cleanup. |
| Satellite CSRF, diagnostics RBAC, accounting-command permissions and posting-rule administration are enforced through HTTP routes. | Satellite CSRF middleware; diagnostics/accounting/posting-rule route authorization. | wave3-security-hardening.test.js; api-v1-hardening.test.js; accounting-commands.test.js; posting-rules-engine.test.js. | HTTP security integration | Wave 3 is a compact cross-cutting route regression bundle; focused suites separately prove detailed command and posting-rule semantics. |

### 14.1 Receivables and browser coverage relationship

Receivables has a layered test set, not a single oversized duplicate cluster:
- service lifecycle and accounting invariants: receivables-module.test.js;
- HTTP role/duty and audit attribution: receivables-http.test.js;
- tenant-to-Books reconciliation: receivables-books-reconciliation-tenant.test.js;
- migration and rollback: receivables-migration.test.js;
- adjustment workbench capabilities: receivables-adjustments-workbench.test.js;
- browser client contract: receivables-ui.test.js;
- rendered maker/checker workflows: entry-fixtures.spec.js.

These suites overlap in invoice/customer vocabulary, but each crosses a different trust or persistence boundary. The first comparison should be exact repeated fixtures/assertions, not deletion of whole files.

### 14.2 Remaining review status

The matrix now references all 138 Node test files by filename. This is a complete filename-to-invariant first pass, not yet complete assertion-level verification. The remaining work is to:
- compare exact repeated assertions and fixture setup in the few overlapping clusters;
- inspect test setup/teardown and CI execution for every file;
- record precise test ownership and execution layer in the inventory itself;
- validate each high-risk invariant by checking the specific production guard and whether removing it makes the test fail.

## 15. Deep review — test/ledger.test.js

The file contains **56 top-level tests, 1,167 assertion calls, 6,689 lines and 248,751 bytes**. Its imports span the ledger/auth core, audit, reports, reconciliation, budgets, periods, four legacy operational models, tax, tutorial, Catalog migration, OCR and public date helpers. It is a historical system-level regression file, not a single-domain suite.

| Slice | Test numbers / source lines | Behaviours grouped | Production boundary | Relationship to newer suites |
|---|---|---|---|---|
| Core Books and system foundations | 1–22; lines 64–2,110 | Money parsing, opening balances, account/journal invariants, multi-ledger system creation/migration, auth/users, UTC/local time, transaction atomicity/audit, system settings, RBAC and period close. | src/models/ledger/db.js; src/models/ledger/ledger.js; src/models/auth/*; src/app.js. | Overlaps with focused accounting, RBAC, period and system tests by invariant, but uses the legacy Books store and proves broad composition. |
| Books reporting, expenses, attachments and OCR | 23–28; lines 2,111–2,821 | Account register, itemized expenses, hierarchy rollups, binary attachment security, OCR parsing and real PDF extraction. | Ledger register/reporting, attachment storage, src/models/ocr/* and public/time.js. | OCR parser/engine tests and focused attachment tests should be mapped assertion-by-assertion. The real-PDF test is a distinct system dependency proof. |
| Accounting feature phases 1–6 | 29–34; lines 2,822–4,153 | Account taxonomy, financial statements, bank reconciliation/import, budgets, adjusting/recurring entries and fiscal-period close. | src/models/ledger/ledger.js; src/models/ledger/reconciliation.js; src/models/finance/reports.js and budgets; recurring/period services. | Several focused tests now cover the same invariants at narrower layers. This file proves the integrated legacy Books workflow. Preserve unique edge cases while evaluating exact duplicated assertions. |
| Legacy Books operational modules, phases 7–10 | 35–38; lines 4,154–4,994 | Fixed assets/prepaids, AP purchase orders/bills/payments/aging, AR invoices/receipts/credits/aging/bad debt, approvals/SoD/inventory/payroll. | src/models/operations/assets.js, payables.js, receivables.js, approvals.js, inventory.js and payroll.js. | These are not the newer apps/* implementations. Legacy retirement currently explicitly covers only /inventory, /payroll, /loan-audits and /novated-leases; Books API docs still describe AP/AR routes. Do not delete these scenarios based on similar newer module names. Verify route/table retirement status for each legacy model before any future retirement. |
| Legacy multi-ledger access | 39; lines 4,995–5,086 | Per-ledger user access grants, permitted-system filtering, login selection and zero-access denial. | Legacy createLedgerSystem/auth.userCanAccessLedger and the multi-ledger Books database. | Not equivalent to the newer Catalog per-system database and ERP module-grant tests. PR #246's proposed new filename is only a candidate; confirm whether this compatibility path remains supported before relocating or retiring it. |
| Tutorial curriculum | 40; lines 5,087–5,221 | Full Mazo 12-month curriculum, manual-vs-auto journal validation, quarter quiz gates, accounting scorecard, replay and reset. | src/models/tutorials/tutorial.js and tutorial-mazo.js, with ledger posting. | Unique service-level curriculum journey. Static tutorial copy/selector tests and browser smoke do not prove this workflow. Extracting only this test would create a one-test file while tutorial DSL/service tests remain elsewhere; decide tutorial suite ownership first. |
| Catalog, migration, tax and backup | 41–43; lines 5,222–5,722 | Per-system DB isolation, Catalog Admin, archive/delete, legacy migration, international tax, ZIP backup/restore with attachments. | src/models/catalog/catalog.js; migrate-to-catalog.js; finance/tax.js. | Overlaps with Catalog inventory, migration, versioning and multi-DB lifecycle tests at narrower boundaries. ZIP round-trip with attachment is a unique proof; do not remove based on backup tests that cover other DB sets or guards. |
| Tutorial DSL and UI preferences/accessibility | 44–46; lines 5,723–5,958 | Tutorial DSL compile checks, theme settings, contrast/target/keyboard/skip-link contracts. | tutorial-dsl.js; public theme and accessibility assets. | Tutorial DSL and static UI tests exist separately; exact parser assertions and accessibility contracts need comparison. WCAG AAA contrast is not equivalent to #154's broader AA browser accessibility scope. |
| SoD, dual-duty, Catalog Admin and audit | 47–50; lines 5,959–6,319 | Specialized roles, two-password duties, master system admin setup and actor duty/role audit attribution. | Auth, Catalog, ERP grants and audit models. | Overlaps with per-module RBAC/SoD, ERP architecture and Catalog tests, but legacy duty/auth workflows may remain distinct. |
| Tutorial DSL spotlight and Catalog lifecycle/change pipeline | 51–56; lines 6,320–6,689 | DSL spotlight serialization, tutorial-only reset, environment/cloning modes, signed DEV→TEST→PROD change packages, provisioning and multi-tutorial discovery. | Tutorial DSL; Catalog lifecycle; signed change package/provisioning services. | Related Catalog lifecycle and tutorial tests cover narrower API/store/UI boundaries. Compare each transition and failure case before splitting. |

### 15.1 Findings from the candidate PR #246 extraction

PR #246 moves test 39 and test 40 without changing their bodies. That is a valid mechanical preservation check, but it is not yet an architecture decision.

- Test 39 is specifically the old multi-ledger Books access model. The new Catalog/ERP model has separate DBs and grants; this test must be classified as compatibility/migration coverage or current supported Books behavior before a final home is chosen.
- Test 40 is a single end-to-end tutorial curriculum scenario. The repository has several related tutorial tests at other layers, but not all belong in one file. A coherent tutorial suite would need an explicit ownership split between DSL parsing, curriculum engine, provisioning/lockout, content/selector contracts and browser journeys.
- Moving these two tests alone creates two single-test files and does not address the remaining mixed domains in ledger.test.js.
- The extraction leaves the 1,167 assertion calls unchanged, but both extracted tests close their in-memory DB only on the success path. Any future fixture refactor should use try/finally or test cleanup hooks so failures do not skip resource cleanup.
- The existing large test file also uses explicit cleanup inconsistently across its file-backed Catalog/server cases. Cleanup consistency should be reviewed before broad extraction.

### 15.2 Recommended handling

Do not perform a wholesale split. First decide whether the long-term test architecture is organized by:
1. production domain/module ownership,
2. test layer (unit, DB integration, API, browser),
3. lifecycle/compatibility status,
or a deliberate combination.

The current best candidate is a hybrid: domain-owned files for new module behavior, separate integration/contract suites for cross-boundary workflows, and a clearly named legacy Books compatibility suite for still-supported old models/routes. The exact split of ledger.test.js should follow that decision, not drive it.

### 15.3 Cross-generation parity finding — Assets depreciation replay

A concrete behavioural difference emerged when comparing the legacy Books Assets implementation with the extracted Entry.Assets service:

- Legacy Books Phase 7 test (ledger.test.js, lines 4,277–4,284) calls postMonthlyDepreciation twice for the same period and expects the second call to post zero rows.
- Legacy implementation (src/models/operations/assets.js, around lines 344–367) checks whether an asset already has a depreciation run for the target period before inserting.
- Extracted module implementation (apps/assets/service.js, lines 118–169) calculates and inserts a new run every time. Its outbox idempotency key includes the newly generated run ID, so a second request for the same asset/date generates a different key.
- Extracted schema (apps/assets/db.js, lines 36–43) has no unique constraint on (asset_id, period_date).
- Current module test (assets-register-depreciation.test.js) invokes each depreciation method once per asset/date and therefore does not detect replay.

**Assessment:** this is more than duplicated test coverage. The old implementation has an explicit same-period idempotency invariant that the new module does not currently demonstrate and appears not to enforce. A repeated POST to /assets/:id/depreciate with the same periodDate can increment accumulated depreciation and enqueue a second ASSET_DEPRECIATION_POSTED event.

**Disposition for #243:** record as a high-priority candidate functional regression and add a test requirement to the Assets invariant map. Before raising/fixing it, confirm whether the module intentionally permits multiple depreciation adjustments within one calendar date; if not, the acceptance test should assert that a replay returns the original run/no-op result and creates no second outbox event. Do not “fix” this by merely making the outbox key collide after the accumulated NBV has already been mutated; the run record, accumulated balance and event must be idempotent atomically.

## 16. Confirmed fixture duplication — ephemeral HTTP server setup

A code-level search found ten Node test files with a locally defined startServer(app) helper:

- app.listen variant: api-v1-hardening.test.js, auth-hardening.test.js, request-tracing-auth.test.js and wave3-security-hardening.test.js.
- http.createServer(app) variant: novated-schedule-fixes.test.js, tutorial-account-lockout.test.js, commercial-leasing-workflow.test.js, tutorial-admin-password-confirm.test.js, control-account-enforcement.test.js and posting-rules-engine.test.js.

All bind to 127.0.0.1 on an ephemeral port and return a base URL. The two variants differ mainly in construction/waiting and return shape:
- some return { server, baseUrl } and close the server at the test end;
- others return { server?, baseUrl, close } and await the close callback;
- request-tracing-auth registers cleanup with t.after;
- other test files have inline server startup and custom teardown.

**Assessment:** this is genuine repeated fixture logic, unlike the business-invariant overlaps. A shared test helper could standardize startup, expose { server, baseUrl, close }, and support automatic t.after cleanup. It should not silently own app/catalog/database cleanup, because those resources differ per test. The migration should preserve each test's host binding, error handling and cleanup ordering.

**Not yet implemented:** the target test architecture should first define the location and contract of shared test helpers. Then migrate these ten tests in a dedicated mechanical PR and run each file independently plus the full Node suite. Avoid creating a broad fixture framework for the many tests whose setup is materially different.

## 17. CI execution architecture — measured evidence

The CI workflow currently has one Node job and one Playwright job.

### Node job sequence

1. Run shared outbox test file directly.
2. Run Receivables module test file directly.
3. Run all 138 top-level Node test files independently using scripts/ci-diagnose-test-files.sh, four processes in parallel, with a 90-second per-file timeout.
4. Run the complete npm test command (node --test).
5. Upload the isolated diagnostic artifact for 14 days.

The two focused files therefore execute three times on a successful PR: focused step, isolated diagnostic stage, and complete suite. This appears intentional for fast early feedback, but the value/cost has not been measured separately. Do not remove the focused steps until their failure-detection and feedback-time benefit is compared with the cost.

### Browser job

Playwright runs separately in the pinned Playwright 1.57.0 Noble container. It verifies Chromium startup, then runs the browser acceptance tests with a four-minute step timeout. Browser traces, screenshots and video are disabled for the credential-bearing fixture tests; diagnostic artifacts are uploaded for 14 days.

### Measured baseline

CI run 50562238770 completed both jobs successfully in 119 seconds overall. The isolated stage passed 138/138 files; the complete Node suite and browser suite also passed. The isolated per-file stage had a 486.5 ms median, 1.22 s mean, 3.48 s linearly interpolated p95 and 27.25 s maximum (ledger.test.js).

This means ledger.test.js is the clear isolated-file outlier, but the complete CI run is currently short. There is no evidence yet that splitting it would materially reduce total PR feedback time. The primary rationale for any future split should be ownership, discoverability, failure localization and fixture lifecycle—not an assumed CI speedup.

### Diagnostics limitations

- Isolated-file timings include process startup and four-way runner contention; they are not intrinsic test execution times.
- The full-suite step is not separately timed in the diagnostic artifact.
- If every isolated test passes but the full suite fails due to cross-file interaction, the per-file logs have already been removed; the Actions job log remains the evidence, but the artifact contains only the summary.
- The Node job has no explicit job-level timeout in the current workflow, while the browser job and individual isolated tests do.
- No coverage instrumentation or critical-module coverage thresholds are configured.

### Recommended measurement before CI changes

Collect at least three successful and three failing/retry CI runs if available, record the isolated and full-suite durations separately, and compare focused-step timing against the complete test sequence. Then decide whether to:
- keep focused fast-fail checks;
- group diagnostics by measured runtime/resource needs;
- add full-suite timing and failure-log artifact capture;
- set a justified Node job timeout;
- introduce critical-path coverage instrumentation after a baseline is collected.

No execution group has been changed in this review.

### 16.1 Additional repeated test helpers

Further code search found three additional repeated helper patterns:

- Identical createTempDb() factories in api-v1-hardening.test.js and auth-hardening.test.js create a file-backed Books DB, return a cleanup() closure, and remove the temp directory. The only material difference is the temp-directory prefix. This is a good candidate for a small createTempBooksDb({ prefix }) helper.
- closeServer(server) is repeated in api-v1-hardening.test.js and auth-hardening.test.js with identical callback wrapping; request-tracing-auth.test.js has a variant that rejects close errors. This can be covered by the same shared HTTP helper.
- dateAfter(days) is duplicated in ledger.test.js, bas-snapshots-and-cash-gst.test.js and tax-presets-vectors.test.js. All derive from the current UTC date. The BAS test calls dateAfter(0) separately for periodStart and periodEnd, creating a theoretical midnight boundary race. Prefer a fixed anchor date or an injected clock rather than centralizing a dynamic-current-date helper unchanged.

These are concrete repeated mechanics, but helper extraction should be limited to the exact shared behavior. The domain fixture (Catalog options, Books schema, app configuration and cleanup order) remains owned by each test.

## 18. Assertion-level overlap review — representative high-risk clusters

The following comparisons were made against actual test bodies/imports, not filenames alone. They are representative; the remaining matrix rows still need the same level of assertion-by-assertion inspection.

| Cluster | Actual overlap | Decision |
|---|---|---|
| Books financial statements: ledger.test.js Phase 2 vs gaap-reporting-spec.test.js vs books-reporting-extensions.test.js | All touch reporting outputs, but Phase 2 checks the broad legacy report API set; GAAP spec uses independent fixture totals across opening balances, accruals, reversals, period boundaries and close; reporting extensions check dimensions, direct cash flow and budget scenarios. | Complementary. Keep all; compare only any identical fixture rows if the suites are later refactored. |
| Books tax engine: ledger.test.js International Tax Engine vs tax-presets-vectors.test.js | Both use the legacy createTaxEngine path and overlap in AU/UK/US jurisdiction concepts. The newer vector suite adds explicit inclusive/exclusive rounding, dated rate versions, immutable effective dates and reversal/BAS vectors; the ledger scenario also covers custom codes and settlement. | Same implementation, overlapping domain, different acceptance scope. Consolidate shared fixture setup only if useful; do not delete the broad workflow. |
| Period locks: ledger.test.js Phase 6 vs books-period-lock-code.test.js vs period-lock-reversal-commands.test.js | Phase 6 proves the fiscal-period lifecycle/close checklist; code test pins deterministic 423 PERIOD_LOCKED and SYSTEM_CLOSE metadata; reversal/command suite proves timestamp boundaries, source authority and command result. | Deliberate defense-in-depth at service, error-contract and command boundaries. |
| Books legacy AP/AR vs apps/payables and apps/receivables | ledger.test.js imports src/models/operations/payables.js and receivables.js. New module tests import apps/payables and apps/receivables, each with its own DB and outbox. Books API documentation still exposes AP/AR endpoints; they are not in the four-prefix operational retirement guard. | Not duplicates. Treat old Books AP/AR as still-supported/compatibility until route and data retirement is explicitly established. |
| Books legacy inventory/payroll vs satellite Stock/Payroll | ledger.test.js imports src/models/operations/inventory.js and payroll.js. New tests use apps/stock and apps/payroll. Legacy /inventory and /payroll routes are explicitly deprecation/write-freeze candidates in the operational retirement plan. | Distinct implementations and lifecycle states. Keep old tests as compatibility/migration evidence until Stage 4 and associated table retirement are complete; do not count them as current satellite coverage. |
| Books legacy Assets vs Entry.Assets | ledger.test.js Phase 7 uses src/models/operations/assets.js and explicitly asserts same-period depreciation idempotency. assets-register-depreciation.test.js uses apps/assets/service.js and currently only runs once per period. | Different implementations. The missing satellite replay invariant is a real gap, tracked in #247. |
| BAS pure engine vs Books-backed worksheet | bas-snapshots.js imports and calls computeGstTaxPoints from cash-gst-engine.js for cash-basis attribution. It also sources ledger data, persists lodged snapshots and applies DB immutability triggers. | Shared calculation implementation, not duplicate logic. Keep pure engine vectors and DB adapter/persistence tests. |
| Investments precision vs module service | apps/investments/service.js imports parseScaledDecimal, computeTradeSettlementCents and allocateDisposalLotsToCents from precision-boundary.js. Service test covers FIFO lot behavior and oversell; Books integration test covers historical as-of and posting/tie-out. | Shared helper is intentionally reused. Keep helper-level precision tests and service/Books integration tests. |
| Cross-module Layer 3/4 tests vs module-local tests | Layer 3/4 call the module HTTP routes and dispatch outbox events to Books. Module-local tests assert domain edge cases, exact calculations and database state. | Intentional layered coverage; preserve both. |
| contracts-manifests-transactions.test.js vs Assets/Stock/Projects module tests | The contract suite's asset disposal test asserts atomic outbox event payload; warehouse test covers negative stock-value rejection and largest-remainder landed-cost allocation; job-costing test covers exact BigInt time math. Module suites cover normal workflows and other business rules. | Narrow regression assertions complement broader module tests. No whole test is shown to be redundant. |

### 18.1 Current consolidation decisions

- **No test file is currently approved for deletion.**
- The only clear mechanical consolidation candidate so far is the repeated HTTP/temporary-DB fixture code documented in section 16.
- The strongest correctness gap found so far is asset depreciation replay (#247).
- The large ledger.test.js suite should be reorganized only after legacy lifecycle and domain ownership are fully resolved. The existing Phase 7–10 tests are not equivalent to satellite modules merely because the domain labels match.

### 18.2 Outbox and trace assertion comparison

The outbox cluster has overlapping vocabulary but distinct ownership:

- shared-outbox-and-stock-dispatch.test.js has eight tests across the shared dispatcher and Stock, Lease and Receivables adapters. Its filename is now misleadingly narrow because it is not Stock-only.
- outbox-rejection-replay.test.js imports the Leasing DB/dispatcher and covers timeout-after-commit, permanent rejection and replay, locked-period correction, and worker lease reclaim. It is Lease-specific despite the generic filename.
- outbox-webhooks.test.js covers the older Books transactional webhook outbox and signature/retry lifecycle; it is not the satellite dispatcher.
- treasury-outbox-forecast.test.js covers Treasury forecast plus Treasury adapter claim/ack projection; loan-outbox-reconciliation.test.js covers Loan event ownership/reconciliation and malformed payload handling.
- The stale-worker-failure assertion appears in both the shared/Receivables adapter and Treasury adapter tests. This is intentional only if one proves shared dispatcher fencing and the other proves Treasury's projection callback cannot overwrite a newer ack. Keep both unless the exact assertions and adapter behavior can be shown equivalent.

Tracing also has a clear responsibility chain:
- request-tracing.test.js: AsyncLocalStorage and span runtime;
- request-trace-store.test.js: durable persistence, pruning and worker queue;
- request-tracing-auth.test.js: protected search/export and tenant/Catalog authorization;
- api-client-tracing.test.js: browser request correlation IDs;
- ledger-event-context-tracing.test.js: exact DB handle binding and trace continuity;
- ledger-event-idempotency-tracing.test.js: event HTTP replay/payload conflict and signed producer enforcement;
- integration-observability.test.js: composed request-to-ledger correlation and operational metrics;
- request-tracing-ui.test.js: diagnostics UI source/API contract.

The tests are complementary. The most useful future change is clearer naming/placement, not combining their assertions.

### 18.3 RBAC/SoD assertion comparison

The highest-overlap security files were compared by test names, assertion counts and exercised API/service calls:

- per-module-rbac-sod.test.js: 12 cases / 86 assertion calls; policy templates, specialist role tiers, inactive grants, conflict classification, waiver lifecycle, explicit legacy role mapping and HTTP preview/enforcement.
- sod-and-rbac-hardening.test.js: 2 cases / 7 assertions; null/undefined actor fail-closed behavior and stripping the client-supplied enforceSod:false bypass.
- security-issue-71-module-access-and-sod.test.js: one composed API scenario / 19 assertions; disabled-module and ungranted-user denial across six routers, actor spoofing and server-controlled Treasury governance mode.
- satellite-roles-and-core-rbac.test.js: one API scenario / 11 assertions; satellite operational/domain role enforcement and Core actor/tenant guards.
- wave1-auth-hardening.test.js: one broad scenario / 15 assertions; service-token lifecycle, identity and authentication hardening.
- wave3-security-hardening.test.js: one broad scenario / 8 assertions; satellite CSRF, diagnostics RBAC, accounting-command RBAC and posting-rule administration.
- erp-guid-and-sod-architecture.test.js: one foundational architecture scenario / 55 assertions; ERP identity, per-ERP DB migration/context, module grants and three-tier SoD.
- discovery-onboarding-wizard-rbac.test.js: one scenario / 18 assertions; grant-filtered discovery and protected onboarding/cutover/calibration.

The files share actors, grants and SoD concepts but do not repeat the same enforcement boundary. The broad Wave 1/Wave 3 tests are harder to localize and their issue-based names obscure ownership; that is a maintainability problem, not evidence that their assertions are disposable. Any future extraction should preserve each route/role denial and audit assertion exactly.

### 18.4 Lease/Loan assertion comparison

The Lease/Loan suites were compared by imported services and test scenarios:

- canonical-lease-consolidation.test.js proves canonical module registration, compatibility/deprecation wiring and migration from the old dedicated Entry.Lease DB.
- entry-leasing-module.test.js proves standalone module RBAC/SoD, AASB 16/ASC 842 and novated deed workflows, spoofing/entity isolation, and migration from the original Books DB. It calls the same migrateLegacyNovatedToLeasing helper but exercises a different source database and richer legacy Books mapping. The shared function does not make the source fixtures equivalent.
- entry-erp-leases.test.js proves Catalog portal mounting, isolated DB creation, automatic migration and write isolation in the composed ERP runtime. This is a third boundary, not another copy of the same migration unit test.
- leasing-remediation-tier1/2 and leasing-remediation-phase6-kestrel cover accounting measurement, classification, modifications, subleases, FX, IBR, disclosure and enterprise workflow. Their tiers represent distinct standards/invariants.
- novated-lease.test.js exercises the legacy Books novated engine/service; novated-midterm-onboarding.test.js adds residual estimate and opening-balance/reversal; novated-schedule-fixes.test.js tests the newer Catalog UI schedule editor and audit diffs. These are not interchangeable.
- Loan remediation tier1/2 cover corporate facility and Kestrel workflows; loan-interest-audit-engine covers accrual/statement/counterfactual calculations; loan-outbox-reconciliation covers producer authority, delivery and control reconciliation. loan-audit.test.js is the separate legacy Books loan audit engine.

**Decision:** preserve the suites. A future fixture helper could share the migration source-data builder only if the two legacy database schemas are kept explicit and each test retains its own migration boundary assertions. Do not combine the old Books and old Lease database migrations into one generic fixture that obscures provenance.

## 19. Satellite extraction boundary — Stock and Payroll reuse legacy operational services

Inspection of the actual app composition found an important distinction that filenames alone do not reveal:

- apps/stock/app.js imports createInventory from src/models/operations/inventory.js. The satellite Stock app uses this legacy operational service against its isolated stock database, alongside the new warehouse-engine and consumables services.
- apps/payroll/app.js imports createPayroll and parsePayrollCsv from src/models/operations/payroll.js. Entry.Pay uses that service against its isolated payroll database and delegates journals to the authoritative Books ledger.
- apps/payables and apps/receivables use their own new service implementations; they are not wired through the old Books operational services in the same way.
- apps/assets has its own new service implementation, which is why its same-period depreciation behavior can diverge from legacy Books Assets.

### What the current tests prove

- entry-erp-satellite-apps.test.js seeds legacy Books inventory/payroll rows, opens the satellite apps, verifies migration and isolated DB files, posts one Stock purchase and one Payroll run, confirms Books journal IDs and confirms the old Books operational rows are not mutated.
- ledger.test.js Phase 10 tests the legacy inventory/payroll service methods in the original Books database, including inventory purchase/sale/physical count and payroll run behavior.
- stock-consumables-engine.test.js and issue-28-multi-location-inventory.test.js cover separate new Stock domain engines (consumables and multi-location warehouse), not the satellite app's imported createInventory routes.

### Candidate acceptance gaps for #140

1. Satellite Stock app: the composed extraction test exercises the purchase endpoint, but the route surface also exposes sale and physical-count endpoints. Legacy Books service tests do not prove those operations through the isolated satellite DB, app authorization and Books posting boundary. Add the missing API scenarios if these remain supported Entry.Stock workflows.
2. Entry.Pay: the composed test proves a persisted payroll run posts to Books using createPayroll. The new gross-to-net calculator and validatePayRunTransition are separately exposed, but are not wired into POST /runs or persisted run state. Decide whether these are preview-only tools or the intended payroll workflow. If intended, #140's payroll pay-run-to-posting acceptance must trace calculation → persisted line/state → SoD approval → exactly-once Books posting.
3. Keep legacy Books tests until the associated route/data retirement is complete. A test of the same service against a different database and app context is not redundant; it proves migration and authority isolation.

These are module acceptance and ownership questions already in #140/#125. They are recorded here so the test-suite consolidation work does not mistakenly remove or misclassify the legacy/satellite boundary evidence.

## 20. Test resource lifecycle audit — HTTP fixtures

A repository-wide code search identified 28 Node test files using app.listen(0) and six using http.createServer(app). The reviewed set includes RBAC/security, module extraction, cross-module integration, Treasury/Receivables, tutorial, Lease, posting-rule and tracing suites.

- The 28 app.listen(0) files use finally cleanup, t.after cleanup, or app/runtime closeAll teardown; the two tracing/HTTP cases that do not use a local finally register t.after.
- The six http.createServer(app) files close their ephemeral server in finally and remove their temp directories.
- No fixed-port listener (for example, listen(3000)) was found in the search.
- Multi-server integration fixtures close module DB caches and Catalog resources in addition to the HTTP listener.
- The ten local startServer(app) helpers are still repeated mechanical code, but this review did not find an obvious open-server leak among those helpers.

This is a positive finding: the HTTP test suite generally uses ephemeral ports and explicit teardown. The proposed shared helper is primarily about consistency and reduced boilerplate, not a response to widespread leaked servers.

### Remaining resource-lifecycle concern

ledger.test.js creates 47 databases and closes them on the success path, with 13 try/finally blocks. Its eight file-backed temporary-directory scenarios all use finally cleanup, but many in-memory DB cases close explicitly at the end rather than registering t.after/finally. A failed assertion can therefore skip close() and any auto-created attachment-directory cleanup. Because the file is run in its own process, this is less likely to contaminate other files, but the cleanup contract is still weaker than the rest of the integration suite.

When the legacy Books suite is reorganized, add test-level cleanup hooks without changing test behavior. Do not turn this into a broad mechanical rewrite before the target architecture is agreed.


### 18.5 Loan outbox HTTP trust boundary finding

The helper-level Loan outbox tests do not exercise the public API boundary. Source inspection found that apps/loans/app.js exposes POST /api/v1/outbox/enqueue and POST /api/v1/outbox/dispatch with requireAuth only. The shared requireAppAccess middleware permits ordinary module operators to mutate; it does not authorize caller-selected event types/payloads. The enqueue helper accepts those values and the dispatcher later signs the event with trusted entry.loan producer identity.

This creates a potential privilege escalation from ordinary Loan module operation to trusted accounting-event production. The source/test gap is tracked as [#248](https://github.com/chrissherlock/entry/issues/248). This should be treated as a security finding, not merely a test consolidation opportunity.
