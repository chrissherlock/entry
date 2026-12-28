# Express Module and Service Boundaries

This document records the repository directory map, allowed dependency direction, HTTP layering contract (`#920`), and cohesion-driven module boundaries across Entry's Express services (`#922`, `#923`).

## Directory and Dependency Map (`#920` AC-01.1)

| Directory | Role | Allowed dependencies | Owning issues |
|---|---|---|---|
| `src/` | Core Entry.Books and ERP shell (`controllers/`, `models/`, `middleware/`, `app.js`). | `src/`, `packages/*`. | `#161`–`#163`, `#159` |
| `apps/*` | First-party satellite apps (`payroll`, `projects`, `loans`, `leasing`, `receivables`, `payables`, `stock`, `assets`, `investments`, `treasury`). | Own `apps/<module>/`, `packages/*`, and approved core facades. | `#920`, `#922`, `#923` |
| `packages/*` | Shared runtime libraries (`shared-config`, `shared-identity`, `shared-outbox`). | `packages/*` only (reverse imports into `src/` are tracked by `#918`). | `#918`, `#808` |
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
