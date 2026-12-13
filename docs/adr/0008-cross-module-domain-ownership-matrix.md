# ADR-0008: Cross-Module Domain Ownership Matrix

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **Tracks:** Issue `#56`

## Context

Earlier roadmap plans assigned overlapping responsibilities across **Entry.Books**, **Entry.Treasury**, **Entry.Assets**, **Entry.Loan**, **Entry.Lease**, **Entry.Pay**, and **Entry.Tax** for bank statement ingestion & reconciliation, fixed-asset depreciation, loan bank-interest audits, and novated lease payroll/FBT workflows. Without a single authoritative write owner per domain, modules risk duplicating records or posting conflicting reconciliations.

## Decision

Enforce a single authoritative write owner per domain in [`src/models/shared/domain-ownership.js`](../../src/models/shared/domain-ownership.js):

| Domain | Authoritative Owner | Authoritative Writes | Read Consumers | Emitted Events | Correction Authority |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Bank Statements & Feeds** (`bank_statements_and_feeds`) | `entry.treasury` | Bank accounts, imported statements, transaction identity, feed provenance, cleared/value-dated balances | `entry.books`, `entry.loan`, `entry.lease` | `treasury.statement_imported`, `treasury.transaction_cleared` | `entry.treasury` |
| **GL Bank Reconciliation** (`gl_bank_reconciliation`) | `entry.books` | GL reconciliation matches to Treasury transaction IDs, locked reconciliation snapshots, clearing journals | `entry.treasury` | `books.bank_reconciliation_finalized` | `entry.books` |
| **Fixed Asset Register & Schedules** (`fixed_asset_register_and_schedules`) | `entry.assets` | Asset register, depreciation schedules, disposal schedules | `entry.books`, `entry.tax` | `asset.capitalized`, `asset.depreciation_scheduled`, `asset.disposed` | `entry.assets` |
| **Depreciation Journals & Statutory Ledger** (`depreciation_journals_and_statutory_ledger`) | `entry.books` | Posted depreciation journals, accumulated depreciation control GL, period locks | `entry.assets`, `entry.tax` | `books.depreciation_posted` | `entry.books` |
| **Loan Interest Audit** (`loan_interest_audit`) | `entry.loan` | Loan contracts, daily interest audit schedules, offset calculations *(consumes Treasury bank statements read-only — never duplicates statement ingestion)* | `entry.books` | `loan.interest_accrued`, `loan.repayment_posted` | `entry.loan` |
| **Novated Deduction Schedules** (`novated_deduction_schedules`) | `entry.lease` | Novated deeds, vehicle terms, pre/post-tax deduction schedules, packaging pool ledger | `entry.pay`, `entry.tax`, `entry.books` | `lease.novated_schedule_updated`, `lease.packaging_pool_posted` | `entry.lease` |
| **Payroll Deduction Execution** (`payroll_deduction_execution`) | `entry.pay` | Actual pay runs, withheld novated deductions, PAYG withholding, superannuation *(consumes Lease schedules read-only)* | `entry.lease`, `entry.tax`, `entry.books` | `payroll.pay_run_posted`, `payroll.novated_deduction_remitted` | `entry.pay` |
| **FBT & Statutory Tax Reporting** (`fbt_and_statutory_tax_reporting`) | `entry.tax` | FBT/ECM statutory assessments, statutory tax returns, lodgement snapshots *(consumes Lease + Payroll + Books read-only)* | `entry.books`, `entry.lease`, `entry.pay` | `tax.fbt_assessed`, `tax.return_lodged` | `entry.tax` |

## Consequences

- `Entry.Loan` audits bank interest against **Entry.Treasury** transaction IDs without ingesting duplicate bank statements.
- `Entry.Assets` owns schedules while `Entry.Books` owns posted depreciation journals and statutory ledger controls.
- `Entry.Lease`, `Entry.Pay`, and `Entry.Tax` have a crisp non-overlapping pipeline: **Schedule (`entry.lease`) → Execute (`entry.pay`) → Statutory FBT/Tax (`entry.tax`) → Financial Authority (`entry.books`)**.
