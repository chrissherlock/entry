# ADR-0008: Cross-Module Domain Ownership Matrix

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **Tracks:** Issue `#56`

## Context

Earlier roadmap plans assigned overlapping responsibilities across **Entry.Books**, **Entry.Treasury**, **Entry.Assets**, **Entry.Loan**, **Entry.Lease**, **Entry.Pay**, and **Entry.Tax** for bank statement ingestion & reconciliation, fixed-asset depreciation, loan bank-interest audits, and novated lease payroll/FBT workflows. Without a single authoritative write owner per domain, modules risk duplicating records or posting conflicting reconciliations.

## Decision

Entry uses capability ownership, not application or database boundaries, to decide where a responsibility belongs. A domain may span an operational module and Books, but each record family and state transition has one authoritative writer.

### Mandatory module-to-module communication boundary

A business module must communicate with another business module only through the receiving module's published, versioned API endpoint or an explicitly governed API-backed event/command endpoint. This requirement applies even when both modules are mounted in the same Node.js process or share one application composition.

- No module may receive another module's service/router object through application composition and invoke its methods directly.
- No module may import another module's private service, model, repository, database helper or internal implementation to perform a business operation or read its owned business data.
- No module may open, query or mutate another module's database as a substitute for its API.
- The caller must cross the receiver's actual API boundary. The receiver authenticates the calling principal/service, validates the delegated operation and resource scope, applies its own business rules and records the decision.
- In-process calls are permitted only within one module's own implementation or to neutral shared platform primitives that do not expose or exercise another module's business authority. Shared transport clients may wrap API calls; they must not bypass the receiving endpoint.
- This is a logical module boundary, not a deployment requirement: modules may remain in one process or host. Same-process deployment does not permit same-process service invocation across module ownership boundaries.

The catalogue must identify the published endpoint, caller identity/capability, tenant/book/ledger/entity scope, request/response contract, timeout/idempotency behaviour and failure semantics for every synchronous module interaction. API-backed asynchronous delivery must enter through the receiver's published ingestion endpoint and preserve the same authority contract.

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
- **Payables:** the Payables application owns supplier, purchase-order, receipt, invoice-matching, invoice-line/project-allocation and payment-batch workflow records; Books owns the AP control-account balance, posting rules, journals, periods and financial reporting. The producer/control-account identity is `entry.books.ap`; `entry.payables` is a compatibility alias. Neither the UI route nor database filename changes that boundary. Approved Payables invoice-line allocations are attributed to WBS cost in Projects under #1115; Projects owns accepted cost attribution and emits `PROJECT_COST_ALLOCATED` to Books, which owns reclassification and the single AP liability.
- **Treasury:** Treasury owns bank-account/feed/statement identity and transaction provenance; Books owns GL matching, reconciliation snapshots and resulting journals.
- **Assets:** Assets owns the asset register and operational depreciation/disposal schedules; Books owns posted depreciation/disposal journals, control accounts and statutory ledger state.
- **Projects:** Projects owns project/WBS identity, CapEx/OpEx and revenue treatment, job-cost entries, material-request demand, accepted WBS cost attribution provenance and project profitability; Books owns the authoritative AP/Stock recognition and source-linked reclassification journals. Payables retains invoice/line/allocation authority. Stock owns physical issue/return quantity and actual FIFO/WAC cost. Projects never writes Books journals directly.
- An extraction or reintegration is not complete until operational history, financial references, idempotency, reconciliation, correction paths and rollback/cutover evidence are accounted for. Dual-write ownership is prohibited.
- `Entry.Loan` audits bank interest against **Entry.Treasury** transaction IDs without ingesting duplicate bank statements.
- `Entry.Assets` owns schedules while `Entry.Books` owns posted depreciation journals and statutory ledger controls.
- `Entry.Lease`, `Entry.Pay`, and `Entry.Tax` have a crisp non-overlapping pipeline: **Schedule (`entry.lease`) → Execute (`entry.pay`) → Statutory FBT/Tax (`entry.tax`) → Financial Authority (`entry.books`)**.

## Clarification — 2026-12-29: Current Novated event ownership and delivery status

This dated addendum preserves ADR-0008's accepted ownership boundaries and status. The Novated event names in the original matrix are historical/planned labels, not the current emitted-event contract. Use the following current-state matrix for implementation and integration decisions:

| Domain fact / transition | Authoritative owner | Current emitted/received event | Accounting / settlement effect |
|---|---|---|---|
| Novated deeds, vehicle terms, deduction schedules and operational profile-pool records | `entry.lease` | Leasing owns these records; approved opening-balance producer emits `LEASE_NOVATED_OPENING_RECORDED` and `LEASE_NOVATED_OPENING_REVERSED` to Books. | Opening events use the fixed asset-only Books contract. Operational profile-pool rows/movements do not automatically create GL assets/liabilities or journals. |
| Actual payroll deductions withheld | `entry.pay` | Payroll emits signed `PAYROLL_DEDUCTION_ACKNOWLEDGED` to Leasing; Leasing receives and persists it as an immutable operational acknowledgement. | It is not a provider remittance, does not move the Leasing profile pool, and does not create a second Books journal. Payroll remains owner of its Payroll journal. |
| Provider remittance/payment and bank evidence | `entry.treasury` | The signed schema-v1 `PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED` contract, Treasury transactional `treasury_remittance_outbox`, signed delivery adapter and Leasing inbox are implemented. | Treasury owns payment approval and bank evidence; Books owns the cash journal. The operational acknowledgement requires the separate Books event and journal IDs. **The current supported Treasury `PAYMENT` transaction path does not yet produce those Books acknowledgements**; therefore the downstream event path exists but the complete payment-to-Books-to-Leasing workflow remains PARTIAL. No duplicate journal or profile-pool movement is created. Reversals require separate bank/Books evidence and link the original Leasing event. |

The original names `lease.novated_schedule_updated`, `lease.packaging_pool_posted`, `payroll.pay_run_posted` and `payroll.novated_deduction_remitted` must not be represented as current emitted events. Repository source currently emits the uppercase Leasing opening/reversal events, Payroll `PAYROLL_DEDUCTION_ACKNOWLEDGED`, and Treasury `PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED` events described above.

Role classification is also explicit: `NOVATED_PACKAGING_POOL` and deed-selected `NOVATED_RESIDUAL_ASSET` are Books asset roles for the approved opening-balance contract; Payroll's `PRETAX_PACKAGING_CLEARING` is a separate Payroll-owned liability mapping key. The operational profile pool is not itself a universal GL role.

This addendum clarifies current implementation and event ownership without changing the original domain owners, correction authority, or accepted ADR status.
