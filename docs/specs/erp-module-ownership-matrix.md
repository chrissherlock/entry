# Entry.ERP Module Operational & Accounting Ownership Matrix

- **Status:** Canonical Reference
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](../adr/0001-financial-system-of-record-architecture.md), [ADR-0008](../adr/0008-cross-module-domain-ownership-matrix.md)
- **GitHub Issue:** `#68`
- **Machine-Readable Source:** `ERP_MODULE_OWNERSHIP_MATRIX` in `src/models/shared/domain-ownership.js`

---

## 1. Guiding Principle

The source-verified accounting event catalogue and current implementation status for all modules is maintained in the [Cross-Module Accounting Posting Rules Register](accounting-posting-rules-register.md). This matrix describes domain ownership; it is not itself proof that each listed event has a live producer.

In **Entry.ERP**, **Entry.Books (`entry.books`)** is the **single accounting system of record** across every domain. Operational capabilities follow a pragmatic hybrid model — not every Books-native accounting feature needs to be extracted into a separate application:

- **Books-Native (`books_native`):** Entry.Books owns the general ledger, posting rules, periods, control accounts and authoritative financial reporting. Core accounting policy remains in Books; operational AP/AR workflows may be extracted where their lifecycle requires a dedicated subledger.
- **Extracted Modules (`extracted_module`):** `Entry.Payables` (`entry.books.ap`), `Entry.Receivables` (`entry.books.ar`), `Entry.Lease` (`entry.lease`), `Entry.Loan` (`entry.loan`), `Entry.Stock` (`entry.stock`), and `Entry.Pay` (`entry.pay`) own isolated tenant-scoped operational databases and post into `Entry.Books` over versioned APIs.
- **Planned / Staged Modules (`books_native_to_planned_module` / `planned_module`):** `Entry.Assets`, `Entry.Tax`, `Entry.Treasury`, `Entry.Projects`, and `Entry.Investments` have explicit boundaries defined up front so no two modules ever claim duplicate write authority.

---

## 2. 11-Domain Ownership Matrix

| # | Domain | Deployment Model | Operational Owner | Accounting Owner | Control Account / Subledger Link | Commands & Events | Reconciliation Cadence & Exceptions | Correction, Reversal & Retention | Permissions, Audit & External Boundary |
| :---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **Payables & Procurement** | Books-Native | `entry.books.ap` | `entry.books` | Accounts Payable (`2000`) tied to open supplier bills | `bill.record`, `bill.pay` | Monthly close; Aged Payables vs GL AP tie-out | Credit notes / reversing journals; 7-year retention | `ap.approve`, `journal.create`, 4-Eyes; external via `/api/v1/accounting/commands` |
| 2 | **Receivables & Collections** | Extracted Module (`/receivables`) | `entry.books.ar` (`entry.receivables` alias) | `entry.books` | Accounts Receivable (`1200`) tied to open customer invoices in the AR subledger | `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_BAD_DEBT_PROVISION`, `AR_WRITE_OFF` | Monthly close; Aged Receivables vs GL AR tie-out; pending/rejected outbox events surfaced for resolution | Immutable issued invoices; credit notes and compensating events; 7-year retention | Receivables domain roles and SoD; trusted producer identity; external via `/api/v1/accounting/commands` |
| 3 | **Inventory / Stock** | Extracted Module | `entry.stock` | `entry.books` | Inventory Asset control account tied to FIFO/WA cost layers | `inventory.event`, `stock.purchased`, `stock.dispatched`, `stock.counted` | Monthly close; physical count shrinkage adjustments | Compensating movement events; permanent cost-lot history | Isolated `apps/stock/<slug>.db`; `Entry.Stock` module grant |
| 4 | **Fixed Assets** | Books-Native → Planned | `entry.assets` | `entry.books` | Asset Cost & Accumulated Depreciation control accounts | `asset.capitalized`, `asset.depreciation_scheduled`, `asset.disposed` | Monthly close; Register NBV vs GL control tie-out | Prospective catch-up / reversal events; 7+ yrs post-disposal | Books hosts native schedules today; `entry.assets` owns register |
| 5 | **Payroll** | Extracted Module | `entry.pay` | `entry.books` | Payroll, PAYG, Super & Novated Deduction Clearing accounts | `payroll.pay_run_posted`, `payroll.novated_deduction_remitted` | Per pay run & monthly; clearing accounts zero on remittance | Adjustment / out-of-cycle pay runs; 7-year statutory retention | Isolated `apps/payroll/<slug>.db`; reads `entry.lease` schedules read-only |
| 6 | **Tax (GST / BAS / FBT)** | Books-Native → Planned | `entry.tax` | `entry.books` | GST Collected, GST Paid, PAYG & FBT Provision accounts | `tax.fbt_assessed`, `tax.return_lodged` | Quarterly BAS & annual FBT; locked snapshots surface prior-period deltas | Versioned revision snapshots; 7-year ATO retention | Books owns GST/BAS posting; `entry.tax` owns FBT/ECM & statutory returns |
| 7 | **Treasury & Bank Feeds** | Books-Native → Planned | `entry.treasury` | `entry.books` | Cash at Bank GL accounts reconciled to imported statement lines | `treasury.statement_imported`, `treasury.transaction_cleared`, `books.bank_reconciliation_finalized` | Daily / monthly statement; closing statement balance invariant | Raw lines immutable; chargebacks arrive as new lines | `entry.treasury` owns feed identity; `entry.books` owns GL reconciliation |
| 8 | **Loans & Offset Audit** | Extracted Module | `entry.loan` | `entry.books` | Loan Principal Payable / Receivable control accounts | `loan.interest_accrued`, `loan.repayment_posted` | Monthly lender statement; shadow daily-interest variance check | Effective-dated rate/offset updates; immutable audit history | Isolated `apps/loans/<slug>.db`; `loan_audit.manage`; reads bank balances read-only |
| 9 | **Leasing (Commercial & Novated)** | Extracted Module | `entry.lease` | `entry.books` | Lease Liability, ROU Asset & Novated Packaging Pool (`ADR-0006`) | `LEASE_COMMENCED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_NOVATED_DEDUCTION_POSTED`, etc. | Monthly close via `GET /api/v1/reports/control-account-tie-out`; dead-letter on mismatch | Compensating events from `entry.lease`; manual voids blocked in Books | Canonical `apps/leasing` (`ADR-0011`); Books enforces control-account locks |
| 10 | **Projects & Job Costing** | Planned Module | `entry.projects` | `entry.books` | WIP & Deferred Revenue control accounts | `project.cost_allocated`, `project.wip_recognized`, `project.milestone_billed` | Monthly close; Project WIP subledger vs GL WIP control | Reversing allocation events; full contract audit retention | Planned Tier 3 module; uses shared Books tracking dimensions |
| 11 | **Investments & Tax Lots** | Planned Module | `entry.investments` | `entry.books` | Portfolio Cost, Realized Gain/Loss & Brokerage Cash Clearing | `investment.trade_settled`, `investment.dividend_received`, `investment.corporate_action_applied` | Monthly & year-end CGT; lot cost basis vs GL control tie-out | Immutable trade/lot ledger; 7+ yrs post-disposal CGT trail | High-precision operational subledger posting integer-cent journals to Books |
