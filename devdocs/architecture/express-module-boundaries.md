# Express Module and Service Boundaries

This document records the repository directory map, allowed dependency direction, HTTP layering contract (`#920`), and cohesion-driven module boundaries across Entry's Express services (`#922`, `#923`).

## Directory and Dependency Map (`#920` AC-01.1)

| Directory | Role | Allowed dependencies | Owning issues |
|---|---|---|---|
| `src/` | Core Entry.Books and ERP shell (`controllers/`, `models/`, `middleware/`, `app.js`). | `src/`, `packages/*`. | `#161`–`#163`, `#159` |
| `apps/*` | First-party satellite apps (`payroll`, `projects`, `loans`, `leasing`, `receivables`, `payables`, `stock`, `assets`, `investments`, `treasury`). | Own `apps/<module>/`, `packages/*`, and approved core facades. | `#920`, `#922`, `#923` |
| `packages/*` | Shared runtime libraries (`shared-runtime`, `shared-config`, `shared-identity`, `shared-outbox`, `shared-csv`, `shared-ui`). | `packages/*` only (`#918` completed; mechanically enforced). | `#918`, `#808` |
| `public/`, `apps/*/public/` | Static frontend assets mounted narrowly per app. | None (browser assets only). | `#808` |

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

## Platform Core, Catalog, ERP and shared middleware dependencies

The shared schema migration runner (`src/models/shared/migrations.js`) must import generic timestamp primitives directly from `packages/shared-runtime/index.js`; it must not import the Books ledger database. Books, Core and diagnostics consume the shared migration runner, not vice versa.

Core, Catalog and ERP platform services, controllers and shared middleware must import generic transaction and timestamp primitives from `packages/shared-runtime/index.js`. They must not import `utcNowIso` or `withTransaction` from the Books-owned `src/models/ledger/db.js` facade.

The Core controller must use `formatMinorUnits(cents, 2)` from shared-runtime for fixed two-decimal integer-cent output. It must not import `formatCentsToDecimal` from Books accounting helpers.

This rule does not move Core database ownership, CoreError, audit/governance policy, identity policy or business behaviour into Books or shared-runtime. The Books DB module retains its database/schema/domain responsibilities and consumes shared-runtime internally, but it no longer re-exports generic transaction/time primitives. Central request-tracing composition continues to register the shared-runtime tracing bridge.

## Books and application shared-runtime adoption — #1193

All remaining generic transaction/time consumers in `src/models/**` and Books-facing satellite migration scripts now import `runInTransaction`, `withTransaction` and/or `utcNowIso` directly from `packages/shared-runtime/index.js`. This includes 34 `src/models` consumers across Accounting, Auth, Catalog, Commercial, ERP, Finance, Integrations, Ledger, Operations, Tutorials and shared infrastructure, plus five satellite migration/legacy scripts under `apps/loans`, `apps/stock`, `apps/leases`, `apps/payroll` and `apps/receivables`, and three integration tests that exercise the generic primitives.

`src/models/ledger/db.js` continues to import shared-runtime primitives for its own Books database implementation, but it no longer exports them. No production source, app, script or test consumer may import or re-export these generic primitives through the Books DB module. The regression scan resolves static import/export specifiers against the actual Books DB path across `src/`, `apps/`, `scripts/` and `test/`.

Books-specific database/domain helpers remain with Books, including `normalizeUtcTimestamp`, `formatLocalTimestampWithOffset`, `defaultNormalBalanceForType`, `inferDefaultAccountTaxonomy`, `resolveBooksSystemCurrency`, Books database construction and schema/migration APIs. The five satellite migration scripts now use shared-runtime only for generic transaction/time mechanics; their Books database/domain migration responsibilities are unchanged. The shared migration runner's import was corrected separately under #1134.

The complete no-facade invariant is enforced by #1193 assertions in `test/unit/shared/satellite-module-boundaries.test.js`; it checks both direct imports for the 42 migrated consumers and the absence of generic imports/exports from the Books DB facade repository-wide.

The fifteen-consumer invariant is enforced by the #1135 assertions in `test/unit/shared/satellite-module-boundaries.test.js`. The separate Books migration-runner cycle is tracked by #1134, and non-Books Books-error compatibility is tracked by #1136.
