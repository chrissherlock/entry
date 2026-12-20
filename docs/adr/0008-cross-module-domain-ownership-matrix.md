# ADR-0008: Cross-Module Domain Ownership Matrix

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **Tracks:** Issue `#56`

## Context

Earlier roadmap plans assigned overlapping responsibilities across **Entry.Books**, **Entry.Treasury**, **Entry.Assets**, **Entry.Loan**, **Entry.Lease**, **Entry.Pay**, and **Entry.Tax** for bank statement ingestion & reconciliation, fixed-asset depreciation, loan bank-interest audits, and novated lease payroll/FBT workflows. Without a single authoritative write owner per domain, modules risk duplicating records or posting conflicting reconciliations.

## Decision

Entry uses capability ownership, not application or database boundaries, to decide where a responsibility belongs. A domain may span an operational module and Books, but each record family and state transition has one authoritative writer.

### Capability placement criteria

Apply these tests to each capability, not merely to an entire product or module:

1. **Financial authority stays in Books.** The general ledger, chart of accounts, journal construction and posting, posting rules, accounting periods and locks, control accounts, authoritative balances, financial statements, and accounting policy determining their financial consequences are Books responsibilities. A satellite may calculate operational facts or propose business intent; it may not create a competing ledger, authoritative GL balance, tax/posting engine, or direct Books-table write path.
2. **Keep accounting-native subledger functions in Books.** A capability belongs in Books when its primary purpose is accounting classifications, control-account relationships, posting policy, journal state, period controls, or financial reporting and it does not need an independently governed operational lifecycle.
3. **Use an operational satellite for independently governed operational lifecycles.** A capability may be satellite-owned when it has its own business records and state transitions, specialist permissions/SoD, operational evidence, integrations, or lifecycle/recovery needs distinct from journal posting. The satellite owns those operational facts only; Books remains financial authority.
4. **Use a shared platform service only for cross-domain technical capabilities.** Identity, module discovery, catalog, audit infrastructure and integration delivery may be platform-owned when they serve multiple domains and do not become the owner of domain-specific operational or accounting facts.
5. **Do not split a capability merely to mirror a UI, process, database, team, or deployment.** A separate screen, route, process, or database is not by itself a domain boundary. Prefer the simplest ownership arrangement that preserves independent lifecycle, least privilege, auditability, and accounting integrity.
6. **One writer per record family and transition.** Name the operational record owner, accounting-policy/journal owner, read-only consumers, posting boundary, reconciliation owner, and correction authority. For cross-owner workflows, define the hand-off event/command and its idempotency, failure, retry, rejection, and correction semantics.

### Required ownership assessment for new or changed capabilities

Every new module proposal, extraction, reintegration, or material cross-module feature must record:

- the business capability and the records/state transitions it owns;
- why it is Books-native, an operational satellite, or a shared platform service under the criteria above;
- the canonical owner ID (including compatibility aliases), database/table ownership, and permitted read consumers;
- the accounting-policy owner, relevant control accounts, journal/posting authority, and canonical command/event/API boundary;
- reconciliation responsibility, correction/reversal authority, retention and audit requirements;
- deployment and transaction boundaries, including what is deliberately not atomic across stores;
- migration/cutover, backfill, parity, rollback and legacy-retirement evidence for an extraction or reintegration.

The assessment must be reviewed with the relevant ADR and module specification. No satellite may write directly to Books tables or maintain a competing authoritative GL balance.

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

- The placement criteria are capability-level: one product may contain both satellite-owned operational workflows and Books-owned accounting functions.
- **Payables:** the Payables application owns supplier, purchase-order, receipt, invoice-matching and payment-batch workflow records; Books owns the AP control-account balance, posting rules, journals, periods and financial reporting. The producer/control-account identity is `entry.books.ap`; `entry.payables` is a compatibility alias. Neither the UI route nor database filename changes that boundary.
- **Treasury:** Treasury owns bank-account/feed/statement identity and transaction provenance; Books owns GL matching, reconciliation snapshots and resulting journals.
- **Assets:** Assets owns the asset register and operational depreciation/disposal schedules; Books owns posted depreciation/disposal journals, control accounts and statutory ledger state.
- An extraction or reintegration is not complete until operational history, financial references, idempotency, reconciliation, correction paths and rollback/cutover evidence are accounted for. Dual-write ownership is prohibited.
- `Entry.Loan` audits bank interest against **Entry.Treasury** transaction IDs without ingesting duplicate bank statements.
- `Entry.Assets` owns schedules while `Entry.Books` owns posted depreciation journals and statutory ledger controls.
- `Entry.Lease`, `Entry.Pay`, and `Entry.Tax` have a crisp non-overlapping pipeline: **Schedule (`entry.lease`) → Execute (`entry.pay`) → Statutory FBT/Tax (`entry.tax`) → Financial Authority (`entry.books`)**.
