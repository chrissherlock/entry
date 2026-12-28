# Express Module and Service Boundaries

This document records cohesion-driven module boundaries across Entry's Express services.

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
