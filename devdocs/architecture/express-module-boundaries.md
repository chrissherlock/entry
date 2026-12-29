# Express Module and Service Boundaries

This document records the repository directory map, allowed dependency direction, HTTP layering contract (`#920`), and cohesion-driven module boundaries across Entry's Express services (`#922`, `#923`).

## Directory and Dependency Map (`#920` AC-01.1)

| Directory | Role | Allowed dependencies | Owning issues |
|---|---|---|---|
| `src/` | Core application composition, Books ledger, ERP platform services and middleware (`controllers/`, `models/`, `middleware/`, `app.js`). | `src/`, `packages/*`, subject to the domain boundary below: platform Core services must not import Books ledger persistence for generic runtime primitives or private state. | `#161`–`#163`, `#159`, `#1109`, `#1134`, `#1135` |
| `apps/*` | First-party satellite apps (`payroll`, `projects`, `loans`, `leasing`, `receivables`, `payables`, `stock`, `assets`, `investments`, `treasury`). | Own `apps/<module>/`, `packages/*`, and approved core facades. | `#920`, `#922`, `#923` |
| `packages/*` | Shared runtime libraries (`shared-runtime`, `shared-config`, `shared-identity`, `shared-outbox`, `shared-csv`, `shared-ui`). | `packages/*` only (`#918` completed; mechanically enforced). | `#918`, `#808` |
| `public/`, `apps/*/public/` | Static frontend assets mounted narrowly per app. | None (browser assets only). | `#808` |

## Platform Core and Books Ledger Dependency Boundary (#1109, #1134, #1135)

The `src/` tree contains more than one authority. Platform-owned Core services (`src/models/core/**`), Catalog de-identification, ERP identity-schema services and Books ledger services share a process and composition root, but they do not share ownership of one another's persistence internals.

- **Platform-owned Core services** own Core database state and platform capabilities such as governance, membership, idempotency, parties, reference data, onboarding and system-currency provisioning. Catalog de-identification and ERP identity-schema migration are also platform-owned operations with their own persistence contexts. These services may consume neutral primitives from `packages/shared-runtime` and explicit published Books capabilities, but MUST NOT import `src/models/ledger/db.js` merely to obtain generic transaction/time helpers or access Books-private state.
- **Books ledger services** own Books schema, ledger state, accounting policy and Books-specific helpers. The Books DB facade may retain compatibility re-exports of neutral shared-runtime functions for Books callers; that does not make the facade the canonical owner of those primitives.
- **Shared schema migration infrastructure** is consumed by Books, Core and diagnostics and MUST depend only on neutral primitives, not back on Books DB. The source-level migration-runner cycle is tracked by [#1134](https://github.com/chrissherlock/entry/issues/1134).
- **Core, Catalog de-identification and ERP identity-schema imports** of generic `utcNowIso` and `withTransaction` from Books DB are tracked by [#1135](https://github.com/chrissherlock/entry/issues/1135). The source inventory identified eight Core model-service files, `src/controllers/core.js`, shared logger/idempotency middleware, Catalog de-identification, ERP database and ERP identity-verification/schema consumers. The Core controller also uses the Books accounting formatter `formatCentsToDecimal` where shared-runtime `formatMinorUnits(cents, 2)` is the neutral equivalent; migration and regression evidence remain outstanding.
- **Composition root exception:** `src/app.js` may construct and inject Books and Core services into their respective routes. That wiring does not authorise Core, Catalog or ERP identity domain modules to import Books database internals directly. Cross-domain business work must use explicit service/API contracts.

This is a source-layer boundary within `src/`; the package and satellite rules in #918/#920 remain separate and unchanged.

**Residual error-type dependency for review:** `src/models/erp/erp-db.js` currently imports `LedgerError` from `src/models/ledger/ledger.js` to provide status/code-bearing errors for ERP store failures. This is not part of the generic transaction/time helper migration in #1135. Its intended status as a legacy application-wide error contract versus an ERP-owned/neutral error type remains unverified; do not infer that this one import authorises broader Books domain dependencies.

## HTTP, Validation, Service, and Persistence Layering (`#920` AC-02.1, AC-02.2)

- **HTTP routes (`apps/*/app.js`):** Import Express, parse and validate `body`, `params`, and `query` via route-boundary schemas (for example `apps/projects/request-schemas.js`), invoke domain services, and translate typed domain errors to HTTP status codes. Routes must not execute raw SQL directly.
- **Validation schemas (`apps/*/request-schemas.js`):** Reject malformed dates, invalid UUIDs, negative amounts, and mass-assignment unknown keys with `400` before domain services or SQLite persistence run.
- **Domain services (`apps/*/service.js`):** Framework-agnostic business workflows owning SQLite transactions (`withTransaction` / `runInTransaction`), typed domain errors, and parameterized SQL queries.

### Migrated Projects Endpoints (`#920`)

- `GET /api/v1/projects` delegates to `service.listProjects()` (zero SQL in `apps/projects/app.js`).
- `GET /api/v1/reconciliation/control-balances` validates `asOf` and `moduleGuid` via `parseReconciliationControlBalancesQuery()` and delegates to `service.getControlBalanceReconciliation()`.
- `POST /api/v1/projects` validates `body` via `parseCreateProjectBody()` (rejecting mass-assignment unknown keys) and delegates to `service.createProject()`.
- `GET /api/v1/reconciliation/control-balances` in `apps/payroll/app.js` already delegates to `payroll.reconcilePayrollObligations()` (`#613`).

## Payroll Service Boundaries (`#923`)

`apps/payroll/payroll-service.js` serves as the stable public facade for `createPayroll(db, ledger, options)` and `parsePayrollCsv(csvText)` while delegating to cohesive workflow owners:

| Module | Public contract | Owned tables and transaction boundaries | Primary callers |
|---|---|---|---|
| `apps/payroll/csv-parser.js` | `parsePayrollCsv(csvText)` | None (pure RFC-4180 parser, zero DB access). | `apps/payroll/payroll-service.js`, `apps/payroll/app.js`, unit tests. |
| `apps/payroll/calculation-batch-service.js` | `createPayrollCalculationBatch`, `getPayrollCalculationBatch` | `payroll_calculation_batches`, `payroll_calculation_lines`, `payroll_calculation_deductions` (single SQLite transaction with idempotency hash checks). | `apps/payroll/payroll-service.js`, `apps/payroll/run-lifecycle-service.js`. |
| `apps/payroll/run-lifecycle-service.js` | `listPayrollRuns`, `createPayrollRun`, `createPayrollRunFromCalculationBatch` | `payroll_runs`, `payroll_run_items`, `payroll_run_calculation_links`, `payroll_posting_operations`, `payroll_acknowledgement_outbox`, Books journal posting, and `#615` obligation correlation. | `apps/payroll/payroll-service.js`. |
| `apps/payroll/accounting-configuration.js` | `listPayrollAccountRoleMappingHistory`, `savePayrollAccountRoleMappings`, `resolvePayrollAccountRoleMappings` | `payroll_account_mappings` (effective-dated account role mappings). | `apps/payroll/payroll-service.js`, `apps/payroll/run-lifecycle-service.js`. |
| `apps/payroll/obligation-subledger.js` | `correlateAndPersistObligations`, `listPayrollObligations`, `recordPayrollSettlementEvent`, `confirmPayrollSettlementBooksCommit`, `reconcilePayrollObligations` | `payroll_obligations`, `payroll_obligation_settlements` (immutable obligation subledger). | `apps/payroll/payroll-service.js`, `apps/payroll/run-lifecycle-service.js`. |

All existing Payroll routes (`apps/payroll/app.js`) and integration tests keep importing `createPayroll` and `parsePayrollCsv` from `apps/payroll/payroll-service.js` with unchanged calculation, posting, SoD, idempotency, audit, and delivery behavior.

## Loan Treasury Tooling Boundaries (`#922`)

`apps/loans/treasury-remediation-tools.js` serves as the stable public facade for `apps/loans/app.js` and tests while delegating domain logic and schema ownership to five cohesive modules:

| Module | Exported contract | Owned tables |
|---|---|---|
| `apps/loans/covenant-engine.js` | `ensureLoanCovenantSchema`, `addCovenantRule`, `evaluateFacilityCovenants` | `loan_covenant_rules`, `loan_covenant_checks`. |
| `apps/loans/hedge-and-collateral.js` | `ensureLoanHedgeCollateralSchema`, `linkTrancheToHedge`, `getFixedVsFloatingExposure`, `registerCollateralLink`, `listCollateralLinks` | `loan_hedge_links`, `loan_collateral_links`. |
| `apps/loans/valuation-and-tax-tools.js` | `remeasureForeignCurrencyTranche`, `computeBorrowingCostTaxWorkpaper`, `computeIntercompanyLoanElimination`, `simulateLoanRefinance` | None (pure and read-only analytics). |
| `apps/loans/benchmark-and-period-batch.js` | `ensureLoanBenchmarkSchema`, `upsertBenchmarkRate`, `lookupBenchmarkRate`, `runFloatingRateResetBatch`, `runLoanPeriodEndBatch`, `getLoanCriticalDateAlerts` | `loan_benchmark_rates`. |
| `apps/loans/facility-document-vault.js` | `ensureLoanDocumentSchema`, `attachLoanDocument`, `listLoanDocuments` | `loan_documents`. |

`ensureLoanTier2Schema(db)` in `apps/loans/treasury-remediation-tools.js` invokes each owning schema initializer idempotently without changing any Loan financial, tax, or rounding behavior.

## Satellite Dependency Direction and Approved Exception Register (`#920` AC-03.1)

Satellite services must import generic transaction and timestamp primitives (`withTransaction`, `runInTransaction`, `utcNowIso`) from `packages/shared-runtime/index.js` instead of `src/models/ledger/db.js`.

| File | Previous deep import | Current status / disposition |
|---|---|---|
| `apps/projects/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrated to `packages/shared-runtime/index.js`. |
| `apps/leasing/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js`; `LedgerError` from `src/models/ledger/ledger.js` | Transaction/time migrated to `packages/shared-runtime/index.js`; `LedgerError` retained as approved financial-authority error contract (`#159`). |
| `apps/stock/inventory-service.js` | `runInTransaction`, `utcNowIso`, `normalizeUtcTimestamp` from `src/models/ledger/db.js`; ledger/auth helpers from `src/models/` | `runInTransaction` and `utcNowIso` migrated to `packages/shared-runtime/index.js`; `LedgerError`, `validateDate`, `accounting-helpers.js`, `normalizeUtcTimestamp`, and `actorHasPermission` retained as transitional financial-authority exceptions (`#159`). |
| `apps/payroll/payroll-service.js` | `runInTransaction` from `src/models/ledger/db.js`; `LedgerError`, `actorHasPermission` | `runInTransaction` migrated to `packages/shared-runtime/index.js`; `LedgerError` and `actorHasPermission` retained as approved financial-authority exceptions (`#159`). |
| `apps/payroll/app.js` | `actorHasPermission` from `src/models/auth/permissions.js` | Approved ERP RBAC authority exception until centralized auth adapter retirement (`#159`, `#808`). |
| `apps/receivables/app.js` | Request middleware and permission-graph helpers from `src/` | Approved ERP middleware/RBAC exception until core composition retirement (`#159`, `#808`). |

## Public Service Factory Contracts (`#920` AC-04.1)

The five satellite service factories below publish JSDoc contracts with `@param`, `@returns`, and `@throws` without adding boilerplate to private helpers:

- `createProjectsService` (`apps/projects/service.js`)
- `createLeasingService` (`apps/leasing/service.js`)
- `createInventory` (`apps/stock/inventory-service.js`)
- `createReceivablesService` (`apps/receivables/service.js`)
- `createPayroll` (`apps/payroll/payroll-service.js`)

Boundary compliance is verified by `test/unit/shared/satellite-module-boundaries.test.js` and `test/integration/modules/projects-http-boundaries.test.js`.


## Residual generic runtime/tracing imports — 2026-12-29 (#1121)

The accepted #920 exception table records the initial migration tranche, not the complete current import graph. A subsequent source review found generic transaction/time imports in Receivables, Payables, Assets, Investments and Treasury services, plus generic transaction/time/tracing imports in the Leasing outbox dispatcher and trace-context access in Receivables app. These are not domain-specific financial-authority helpers. [#1121](https://github.com/chrissherlock/entry/issues/1121) owns the remaining migration and architecture-test enforcement.

Do not conflate these imports with the documented domain-specific exceptions: Books `LedgerError`, account validation, accounting helpers, permission policy and Stock's `normalizeUtcTimestamp` require separate ownership/semantic review.


## Residual generic runtime/tracing imports — #1121 implementation update

The first source search found seven call sites; the repository-wide search expanded the inventory to 18 runtime/service consumers. The current implementation migrates the generic transaction/time/tracing imports to `packages/shared-runtime` and consolidates the Books DB compatibility facade. See [#1121](https://github.com/chrissherlock/entry/issues/1121) for the exact file list, migration-only dispositions and architecture test.

Two domain-specific `normalizeUtcTimestamp` imports remain deliberately local in `apps/stock/inventory-service.js` and `apps/payroll/run-lifecycle-service.js`. Five migration/legacy scripts remain explicitly dispositioned rather than automatically changed. This preserves the distinction between generic runtime infrastructure and Books-owned ledger/date semantics.
