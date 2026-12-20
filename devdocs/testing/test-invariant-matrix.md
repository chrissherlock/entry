# Test invariant matrix

**Status:** Initial working matrix for issue #243  
**Baseline:** `main` at the test-suite inventory review; 138 Node test files  
**Purpose:** Map important system invariants to the test(s) that currently demonstrate them, the enforcement boundary, and remaining verification work.

This is a living map, not a coverage percentage report. A listed test name is evidence that a scenario is asserted; it does not by itself prove that every relevant branch or failure mode is covered. Rows marked **verify** require a direct source-to-test trace before the matrix is treated as complete.

## 1. Accounting and Books

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Journal commands reject arbitrary caller-supplied posting lines and validate tax, period and permissions before mutation. | Books accounting command/API | `accounting-commands.test.js`; `test/integration/books/command-vs-event-boundary.test.js`; `test/unit/shared/trusted-event-producer-boundary.test.js` | Service + HTTP/integration | Reviewed. Preserve the distinction between user commands and trusted module events. |
| Journal entries remain balanced in integer cents and invalid persisted ledger state is detectable. | Ledger integrity and persistence | `test/unit/books/accounting-integrity-primitives.test.js`; `test/integration/books/ledger-integrity.test.js`; `test/integration/books/ledger-core-lifecycle.test.js`; `accounting-correctness-suite.test.js` | Unit/integration | Includes legacy opening-balance and journal-command balance/reversal coverage. |
| Journal mutation is prevented after posting; reversals are explicit. | Books DB triggers and reversal commands | `test/unit/books/accounting-integrity-primitives.test.js`; `test/integration/books/ledger-integrity.test.js`; `test/integration/books/ledger-immutability-triggers.test.js`; `test/integration/books/period-lock-reversal-commands.test.js` | DB + service | Reviewed. Compare trigger and service-level guarantees; both may be necessary. |
| Posting rules enforce module ownership, specificity, control-account constraints and deterministic preview/posting. | Posting-rules engine and Books event consumer | `test/unit/books/posting-rule-tax-split.test.js`; `test/integration/cross-module/posting-rules-engine.test.js`; `test/integration/books/posting-rule-presets-database.test.js`; `test/integration/catalog/posting-rule-presets-provisioning.test.js`; `control-account-enforcement.test.js` | Unit + API + integration | Pure exact BigInt tax-split calculation is tested separately from persisted CRUD, authorization and posting. |
| Legacy single-ledger v1 databases migrate to the current multi-ledger schema without losing existing accounts/journals, and a new system can be created afterward. | Books database migration runner | `test/migrations/books/legacy-single-ledger-v1-upgrade.test.js` | Migration | Keeps the v1 single-ledger origin distinct from the v2→v3 posting-rules migration. |
| Books posting-rule schema upgrades from v2 to v3 with a pre-v3 backup and durable migration record. | Books migration runner + posting-rules migration | `test/migrations/books/posting-rules-v2-v3-forward-migration.test.js` | Migration | Preserves forward-only schema upgrade, backup creation and applied-migration evidence. |
| Module manifests enumerate supported Layer 2–4 modules and document the ledger-events API/idempotency contract. | Canonical module manifest registry + OpenAPI contract | `test/contracts/manifests/module-manifest-openapi-events.test.js` | Contract | Static manifest coverage and documented event API are separate from runtime event acceptance. |
| Asset disposal state changes and ASSET_DISPOSED outbox event are committed atomically. | Assets disposal service + module outbox table | `test/integration/modules/assets/asset-disposal-outbox.test.js` | Module database integration | Verifies disposed state, event identity/type and proceeds/gain-loss payload. |
| Money input is converted to integer cents without floating-point drift; unsupported precision and invalid input are rejected. | Books amount parser | `test/unit/books/amount-parsing.test.js` | Unit | Pure parser contract; service/database behavior remains covered separately. |
| Opening balances create a balanced journal with Opening Balance Equity, and replacement/clearing reverses prior openings immutably. | Books ledger opening-balance service | `test/integration/books/ledger-core-lifecycle.test.js`; `test/integration/books/legacy-accounting-context-and-permissions.test.js` | Database/service integration | Preserves positive, negative, replacement, clear-to-zero and administrator-only permission cases. |
| Accounts cannot be deleted when system-owned or historically referenced; unused non-system accounts can be removed. | Books chart-of-accounts service | `test/integration/books/ledger-core-lifecycle.test.js` | Database/service integration | Includes duplicate-code and historical journal-line guards. |
| Multiple bookkeeping systems remain isolated; cross-system account posting is rejected and deletion does not affect the default system. | Legacy Books ledger-system service | `test/integration/books/ledger-core-lifecycle.test.js` | Database integration | Distinct from Catalog database-per-system tenant lifecycle. |
| Books HTTP state, accounts, opening-balance and ledger-system endpoints enforce session authentication and return correct state transitions. | Legacy Books Express API | `test/integration/books/ledger-http-api.test.js`; `test/integration/books/legacy-auth-user-api.test.js` | HTTP/API integration | Covers login/logout, scrypt password hashes, shared-book access, admin user management, unauthenticated access and session-cookie flags. |
| Period locks prevent mutation and rejected posting is durable/recoverable. | Books period-lock and outbox paths | `accounting-commands.test.js`; `test/integration/books/period-lock-reversal-commands.test.js`; `outbox-rejection-replay.test.js` | Service + integration | Reviewed. Map exact non-retryable rejection semantics next. |
| Trusted module-posting authority cannot be spoofed by the initiating actor or another module. | Trusted producer identity and ledger-event ingress | `test/unit/shared/trusted-event-producer-boundary.test.js`; `test/integration/books/command-vs-event-boundary.test.js`; `ledger-event-idempotency-tracing.test.js`; `receivables-ledger-events.test.js` | Security + integration | Reviewed. Preserve negative cross-module and unknown-source cases. |
| Control accounts have canonical module owners and overrides require dual-duty/authority controls. | Books control-account policy and SoD | `control-account-enforcement.test.js`; `test/integration/books/ledger-immutability-control-guards.test.js` | DB + service | Reviewed. Source-to-test trace pending. |
| Functional-currency balances retain transaction-currency and FX provenance. | Books journal-line schema/API | `journal-line-transaction-currency.test.js`; `fx-phase1.test.js` | Persistence + service | Reviewed. |
| Reporting dimensions and cash-flow statements reconcile to ledger balances. | Books reporting/dimensions | `books-reporting-extensions.test.js` | Service | Filename/content reviewed; detailed branch audit pending. |

## 2. Security, identity and governance

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Unknown, missing or inactive actors fail closed; module grants do not silently widen. | Permission resolution / RBAC | `per-module-rbac-sod.test.js`; `sod-and-rbac-hardening.test.js`; `satellite-roles-and-core-rbac.test.js` | Policy + HTTP | Reviewed. Keep policy, router and satellite boundary proofs distinct. |
| SoD conflicts, dual-duty rules and waivers are validated and audited. | SoD policy and module authorization | `per-module-rbac-sod.test.js`; `erp-guid-and-sod-architecture.test.js`; `commercial-rbac-and-accounting.test.js`; `test/integration/books/legacy-dual-duty-auth-and-sod.test.js` | Policy + integration | Keep current ERP module SoD policy distinct from the legacy Books dual-duty auth implementation. |
| Disabled modules and ungranted users cannot reach protected module APIs; client actor spoofing is rejected. | Module router and actor context | `security-issue-71-module-access-and-sod.test.js`; `satellite-roles-and-core-rbac.test.js` | HTTP | Reviewed. |
| Service tokens are scoped, expiring, revocable and attributed to their principal. | Auth middleware and service-token store | `integrations.test.js`; `api-v1-hardening.test.js`; `treasury-app-context.test.js` | HTTP + integration | Reviewed. Verify coverage across every satellite route group. |
| Users can access only their assigned legacy Books systems, and login selection respects system grants. | Legacy Books user/system permission service | `test/integration/core/system-access-permissions.test.js` | Service + database integration | Preserves the historical Books auth model separately from current ERP module RBAC. |
| Legacy Books authentication and user administration enforce scrypt password hashing, session isolation, role guards and safe disable/enable behavior. | Legacy Books auth service and Express routes | `test/integration/books/legacy-auth-user-api.test.js` | HTTP + service integration | Preserve this historical auth surface separately from current ERP module RBAC and Core identity. |
| Books user settings preserve regional defaults/overrides, inherited system settings, self-service profile/password rules and auditable redacted changes. | Legacy Books auth/user settings service | `test/integration/books/legacy-user-settings-and-time-context.test.js` | Database/service integration | Includes system inheritance and user-specific overrides; audit diffs must not expose passwords. |
| Accounting mutations are atomic and attributed to the acting user; the ledger-system wizard creates metadata, chart of accounts and opening balances atomically. | Legacy Books transaction and ledger-system services | `test/integration/books/legacy-accounting-context-and-permissions.test.js` | Database/service integration | Includes failure rollback, actor attribution, wizard validation and administrator-only opening balances. |
| Date-only input and transaction timestamps preserve UTC instants, user-local dates/times, timezone names and daylight-saving offsets. | Books date validation, regional settings and transaction timestamp services | `test/integration/books/legacy-user-settings-and-time-context.test.js` | Database/service + unit boundary | Keep UTC storage separate from local presentation and immutable actor-time metadata. |
| Password policy, lockout and first-run setup prevent default/insecure administrative access. | Auth service and initial setup middleware | `auth-hardening.test.js`; `phase0-hardening.test.js` | Service + HTTP | Reviewed. |
| CSP and response headers constrain script execution and embedding. | Security headers middleware and frontend asset policy | `csp-hardening.test.js`; `api-v1-hardening.test.js` | Middleware + source checks | Reviewed. Browser-level CSP behavior should be checked. |
| File paths, archive entries, filenames and CSV cells cannot trigger traversal or injection. | File/parser boundary | `test/unit/shared/file-parser-hardening.test.js` | Unit | Reviewed. |
| Server-to-server destinations cannot be supplied or overridden by untrusted clients. | Trusted service URL resolver and satellite dispatchers | `ssrf-url-hardening.test.js` | Unit + HTTP | Reviewed. |
| Audit records are append-only, tamper-evident, redacted and transactionally coupled to sensitive mutations. | Core/catalog audit stores and mutation transactions | `test/integration/core/core-audit.test.js`; `test/integration/catalog/audit-events.test.js`; `test/integration/catalog/database-inventory.test.js`; `test/integration/catalog/http-inventory-and-audit.test.js`; `test/integration/books/legacy-dual-duty-auth-and-sod.test.js` | DB + service + HTTP | Distinguish Core/Catalog audit streams from legacy Books actor-duty/actor-role attribution. |

| Canonical module identifiers accept only documented aliases and reject unknown/ambiguous identities. | Shared module registry and normalization adapters | `test/architecture/module-registry/module-registry.test.js` | Architecture/policy | Reviewed; registry identity is a cross-domain invariant, distinct from router authorization. |
| Each operational domain has one authoritative writer, with Books retaining accounting ownership and documented placement rules. | Domain ownership matrix and write-authority policy | `test/architecture/domain-ownership/domain-ownership-boundaries.test.js` | Architecture/governance | Reviewed; preserves both policy behavior and ADR/specification alignment assertions. |
| Planning documents identify the authoritative roadmap and conform to lifecycle metadata and valid supersession links. | Repository documentation governance | `test/architecture/docs-governance/docs-lifecycle-governance.test.js` | Architecture/governance | Reviewed; repository governance rather than runtime product behavior. |

## 3. Core, onboarding and tenant lifecycle

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Core schema is bounded and versioned; audit triggers are append-only. | Core database schema | `test/integration/core/core-db-schema.test.js` | Database integration | Reviewed. |
| One party can hold multiple roles without duplicate identity records. | Core party service | `test/integration/core/core-parties.test.js` | Database/service integration | Reviewed. |
| Evidence provenance and research-to-verified state are preserved. | Core reference-data/evidence service | `test/integration/core/core-reference-data.test.js` | Database/service integration | Reviewed. |
| Idempotent requests replay only when payload identity matches. | Core idempotency service and API middleware | `test/integration/core/core-idempotency.test.js`; `api-v1-hardening.test.js` | Database/service + HTTP | Reviewed. Shared concept, separate Core/API boundaries. |
| Onboarding discovery and readiness gates preserve normalized amounts and explicit confidence states. | Core onboarding service | `test/integration/core/core-onboarding-discovery.test.js`; `test/integration/core/core-onboarding-sufficiency.test.js`; `test/unit/shared/core-onboarding-frequency-normalization.test.js` | Database/service + unit | Reviewed. |
| The Mazo Resells tutorial provisions its dedicated ledger, validates curriculum steps and quizzes, supports replay, and completes year-end close. | Legacy Books tutorial service + tutorial curriculum definition | `test/integration/core/tutorial-curriculum.test.js` | Database/service integration | Keep the full curriculum and accounting checks distinct from tutorial UI copy/selector tests. |
| Cutover is atomic, posts opening balances and linked true-ups, and records known gaps/refinement work. | Core onboarding cutover + Books integration | `test/integration/core/core-onboarding-cutover.test.js`; `test/integration/cross-module/layer1-dual-ui-onboarding-integration.test.js` | Service + end-to-end | Reviewed. |
| A readiness score cannot substitute for verified opening balances; overrides require explicit permission, reason and audit. | Books cutover controls | `cutover-controls.test.js` | Service | Reviewed. Do not collapse into Core onboarding test. |
| Tenant databases, module enablement and deletion/recreation do not leak state across tenants. | Catalog and module database lifecycle | `receivables-tenant-lifecycle.test.js`; `test/integration/catalog/system-cleanup.test.js`; `test/integration/catalog/database-inventory.test.js`; `test/integration/catalog/http-inventory-and-audit.test.js`; `test/integration/catalog/catalog-lifecycle-deployment.test.js` | Integration | Includes isolated system databases, archive/delete behavior and migration from the legacy single-database layout. |
| DEV/TEST/PROD provisioning and promotion enforce environment boundaries, verification, tamper detection, automatic backup and production-entry preservation. | Catalog environment cloning + signed change-package promotion pipeline | `test/integration/catalog/catalog-lifecycle-deployment.test.js` | Catalog integration | Includes de-identification vs structure-only cloning, master system admin duties and tutorial-only cleanup safeguards. |
| System backups and restores preserve the primary ERP database and enabled satellite databases, including their data. | Catalog backup/restore archive and satellite DB restore pipeline | `test/migrations/backup-restore/system-multidb-backup-restore.test.js`; `test/integration/catalog/catalog-lifecycle-deployment.test.js` | Migration/recovery integration | Covers both multi-database ERP restore and Catalog-level `.zip` backup/restore with attachments. |
| Graceful shutdown closes application resources and Catalog storage before reporting successful termination. | Runtime shutdown coordinator + application close hooks | `test/integration/runtime/graceful-shutdown.test.js`; `runtime.test.js` | Runtime integration | Reviewed; real app/Catalog close hook is distinct from runtime unit/mocked timeout coverage. |

## 4. Module posting and cross-module integration

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| A module emits a valid business event and Books independently validates the resulting journal. | Module outbox producer + Books consumer | `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`; `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js`; `test/integration/cross-module/layer4-projects-investments-assets-integration.test.js`; `test/integration/cross-module/investments-posting.test.js`; `test/integration/books/ledger-event-idempotency-replay.test.js`; `test/integration/books/command-vs-event-boundary.test.js` | Cross-module + Books service integration | Includes the investment negative-net-settlement/capital-loss posting path; preserve producer authority and balanced Books journal assertions. Issue #135 covers strengthening intermediate transitions. |
| Layer 1 onboarding produces a real Books opening journal and true-up. | Core + Books APIs | `test/integration/cross-module/layer1-dual-ui-onboarding-integration.test.js` | End-to-end | Reviewed. |
| Shared outbox claims are exclusive, stale workers are fenced and retry/dead-letter state is consistent. | Shared outbox dispatcher | `shared-outbox-and-stock-dispatch.test.js` | Concurrency/integration | Reviewed. |
| Financial replay after timeout cannot duplicate a posting; permanent rejection has controlled recovery. | Books outbox and posting idempotency | `outbox-rejection-replay.test.js` | Integration | Reviewed. |
| Webhook event publication is transactionally coupled to source mutation and delivery can be retried safely. | Webhook outbox | `outbox-webhooks.test.js` | Integration | Reviewed. |
| Treasury bank statement evidence is immutable; matches/unmatches are append-only decisions. | Treasury statement import/reconciliation | `treasury-statement-import.test.js` | Service + DB | Reviewed. |
| Lease migration is idempotent and maps legacy novated data without losing schedule/deed details. | Canonical Leasing migration | `canonical-lease-consolidation.test.js`; `entry-leasing-module.test.js` | Migration | Same migrator is exercised from two legacy source DB origins (old Lease app DB and Books DB); keep both migration paths. |
| Cross-module trace context and external references remain correlated through asynchronous processing. | Request tracing and module integration | `integration-observability.test.js`; `request-tracing.test.js`; `ledger-event-context-tracing.test.js` | Integration | Reviewed. |

### API contract and documented workflow

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| The published OpenAPI 3.1 specification is valid, matches the live endpoint, and its documented authentication/accounting workflow is executable. | Checked-in OpenAPI document + live `/api/v1/openapi.json` + Books accounting-command API | `test/contracts/api/openapi-spec.test.js`; `test/integration/books/openapi-contract-workflow.test.js` | Contract + HTTP/API integration | Static schema validation is separate from live contract parity and authenticated command posting. |

## API and manifest contracts

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Module manifests, OpenAPI documentation, Books API docs and the live Books schema version do not drift from authoritative compatibility versions. | Module manifest registry + API documentation + initialized Books database | `test/contracts/manifests/compatibility-matrix-drift.test.js` | Contract (static + runtime schema check) | Preserves both cross-artifact version assertions and the live `PRAGMA user_version` check. |

## 5. Tax, FX and specialist accounting

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| Cash-basis GST follows payment allocations across periods without losing cents; accrual basis follows document dates. | Tax/BAS calculation engine | `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`; `test/integration/books/bas-snapshots-and-cash-gst.test.js` | Calculation + persistence | Shared `cash-gst-engine.js` primitives tested directly and through ledger-backed `bas-snapshots.js` adapter; preserve both layers. |
| Lodged BAS snapshots remain immutable and post-lodgement adjustments are separately recorded. | BAS snapshot/adjustment persistence | `test/integration/books/bas-snapshots-and-cash-gst.test.js`; `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js` | Persistence | Same snapshot/adjustment primitives, but pure-engine and durable adapter assertions; compare exact repeated primitive assertions only. |
| Tax jurisdiction rates are dated, rounded deterministically and reversible; AU GST/BAS, UK VAT, US sales tax and custom codes produce balanced Books journals and settlement. | Catalog-backed Books tax engine and jurisdiction presets | `test/integration/books/tax-engine-jurisdictions.test.js`; `test/integration/books/tax-presets-vectors.test.js` | Books service/database integration | `src/models/finance/tax.js` is still wired by Catalog; keep this separate from the satellite `apps/tax` service. |
| FX conversions use exact integer/BigInt rounding; realized/unrealized FX and consolidation journals balance. | FX engine and Books ledger | `fx-phase1.test.js`; `fx-revaluation-and-consolidation.test.js`; `journal-line-transaction-currency.test.js` | Calculation + integration | Reviewed. |
| Australian DGR donation defaults, refunds, receipts and tax reporting respect financial-year boundaries. | Legacy Books donation and reporting workflow | `test/integration/books/tax-deductible-giving.test.js` | Books HTTP/database integration | Distinct from tax-jurisdiction presets and the satellite tax module. |
| Loan redraw deductibility classification and review packs preserve evidence and locked-period behavior. | Satellite Tax service and redraw workpaper | `test/unit/modules/tax/loan-redraw-deductibility.test.js`; `test/integration/modules/tax/tax-redraw-workpaper.test.js` | Unit + module database integration | Keep pure deductibility rules separate from persisted workpaper and period-lock behavior. |
| Loan interest accrual, facility headroom and remeasurement remain exact and auditable. | Loan engine and Books integration | `test/unit/modules/loans/loan-interest-audit-engine.test.js`; `loan-remediation-tier1.test.js`; `loan-remediation-tier2-kestrel.test.js` | Calculation + integration | Reviewed. |
| Lease accounting preserves schedule conservation, classification, modifications and sublease/FX treatment. | Leasing accounting engine | `leasing-remediation-tier1.test.js`; `leasing-remediation-tier2.test.js`; `commercial-leasing-workflow.test.js` | Calculation + integration | Reviewed. |
| Payroll, Stock, Projects, Investments and Assets use exact values and enforce their domain posting constraints. | Specialist module services | `test/unit/modules/payroll/payroll-gross-to-net.test.js`; `stock-consumables-engine.test.js`; `test/integration/modules/stock/warehouse-landed-cost.test.js`; `projects-wbs-job-costing.test.js`; `test/integration/modules/projects/job-costing-time-entry.test.js`; `investments-stage1-mvp.test.js`; `assets-register-depreciation.test.js`; `test/integration/modules/assets/asset-disposal-outbox.test.js` | Unit + module database integration | Initial review; broaden source-level mapping. |

## 6. UI, browser and developer diagnostics

| Invariant | Enforcement boundary | Current test evidence | Layer | Review status / notes |
|---|---|---|---|---|
| UI presentation preferences never grant permissions or unlock unsupported workflows. | UI profile and capability boundary | `book-context-vs-ui-profile.test.js`; `dual-ui-profile.test.js`; `system-ui-and-entity-conversion.test.js`; `test/integration/core/user-theme-preferences.test.js` | Service + source/UI | User theme preference persistence is a Core auth service concern; it does not grant permissions. |
| Workbench shell exposes accessible navigation and responsive controls. | Shared shell and satellite pages | `frontend-shell-workbenches-a11y.test.js`; `ui-responsive-and-layout.test.js`; `test/architecture/accessibility/wcag-aaa-contract.test.js` | Source/UI + layout | Static WCAG token/landmark checks are architecture evidence, not a substitute for browser acceptance. Issue #154 is the broader browser accessibility scope. |
| Browser request IDs correlate with server trace/request IDs without masking network failures. | API client and request tracing middleware | `api-client-tracing.test.js`; `request-tracing.test.js` | Client + middleware | Reviewed. |
| Diagnostics access is tenant-scoped and exported traces are sanitized. | Trace search/export API | `request-tracing-auth.test.js`; `request-trace-store.test.js` | API + persistence | Reviewed. |
| Tutorial DSL parsing and discovery preserve compile-time accounting validation, spotlight targets and round-trip serialization. | Tutorial DSL parser and built-in tutorial registry | `test/unit/shared/tutorial-dsl-and-discovery.test.js` | Unit | Keeps DSL validity/discovery separate from rendered tutorial UI acceptance. |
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
| Legacy Books ledger remains balanced, atomic and immutable while migration/retirement is in progress. | `src/models/ledger/ledger.js` and legacy Books database | `ledger.test.js` (foundational and journal tests); `test/unit/books/accounting-integrity-primitives.test.js`; `test/integration/books/ledger-integrity.test.js`; `test/integration/books/period-lock-reversal-commands.test.js` | Legacy service + DB | `ledger.test.js` extraction planned. Preserve legacy-path tests until retirement criteria are met. |
| Legacy AP/AR, inventory, payroll and asset workflows remain behaviorally stable during migration to canonical modules. | `src/models/operations/*` legacy services | `ledger.test.js` Phase 7–10 scenarios; newer `apps/payables`, `apps/receivables`, `apps/stock`, `apps/payroll` module suites | Legacy integration + module tests | Similar business capabilities do not establish duplicate implementation coverage. Confirm legacy read/write support and retirement stage before removing. |
| Legacy routes are deprecated/write-frozen and legacy tables are archived/dropped only after parity and safety checks. | Legacy route guard, parity inspector and table retirement service | `legacy-operational-retirement.test.js`; `legacy-operational-retirement-stage4.test.js`; `legacy-retirement-readiness.test.js` | Middleware + DB lifecycle | Reviewed. |


## 9. Hybrid layout migration notes

The approved layout is implemented incrementally. The following invariant evidence now resides in the unit layer:

- Investment decimal precision, settlement rounding, lot proceeds allocation and portfolio-control arithmetic: `test/unit/modules/investments/investment-precision-boundary.test.js`.
- Payroll gross-to-net arithmetic, SoD transition policy and pre-lock compliance policy: `test/unit/modules/payroll/payroll-gross-to-net.test.js`.
- Loan daily accrual, interest audit classification, transfer-correction impact and payoff simulation: `test/unit/modules/loans/loan-interest-audit-engine.test.js`.
- Lease profile support policy, ATO residual estimates and effective-dated low-value exemption thresholds: `test/unit/modules/leasing/leasing-accounting-profiles.test.js`.
- File path/archive/filename/CSV injection guards and bounded text input: `test/unit/shared/file-parser-hardening.test.js`.
- Shared CSV tokenization, quoting, line ranges, malformed-input rejection and size limits: `test/unit/shared/shared-csv.test.js`.

These remain unit tests because they exercise deterministic functions/policies without opening a database or HTTP server. Their related service, persistence and cross-module tests remain in their respective layers.
