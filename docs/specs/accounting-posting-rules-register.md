# Entry.ERP Accounting Posting Rules — Cross-Module Register

- **Status:** Canonical implementation audit and posting-contract index
- **Last audited:** 2026-12-20
- **Financial authority:** Entry.Books (`entry.books`)
- **Scope:** Every canonical module in `docs/specs/modules/`
- **Primary implementation:** `src/models/accounting/ledger-events.js`
- **Producer inventory:** [Trusted Module Posting Authority](trusted-module-posting-authority.md)
- **Outbox lifecycle:** [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md)

This register records the accounting behaviour that can be verified in the current source. Its producer/handler distinctions were cross-checked against the canonical interaction catalogue during AC-03.1 on 2026-12-30; this cross-check does not claim a fresh full audit of every posting rule. It is the event-by-event implementation-status cross-check for the canonical interaction catalogue in [#1109](https://github.com/chrissherlock/entry/issues/1109): an accepted Books handler, an emitted producer event, a direct Books journal workflow and a recommended or planned design remain separate statuses. It deliberately separates (1) an event type accepted by Books, (2) an event actually emitted by a module, (3) a direct Books journal workflow, and (4) a recommended or planned design. These are not interchangeable.

**Entry.Books is the only financial system of record.** A specialist module may own operational facts and subledger records, but a financial effect is authoritative only when it has been created in Books under Books' authentication, account, tax, period, idempotency, control-account and balancing rules.

## 1. Reading this register

| Status | Meaning |
|---|---|
| **Implemented — outbox** | A current production code path writes the named event to a module outbox and dispatches it to Books. |
| **Implemented — direct Books journal** | The module workflow calls the Books ledger/journal service directly; it does not use the trusted module-event outbox for that workflow. |
| **Books handler only** | Books contains a handler for the event, but this audit did not verify a current production module emitter. Do not describe it as an active module workflow. |
| **Operational only / no GL posting** | The module owns operational or reporting data and does not currently create a GL journal through a module event. |
| **Planned / unverified** | A module specification or ownership document describes a future/recommended rule, but the current source audit did not verify an implementation. |

The account descriptions below are **account roles**, not universal account numbers. Account IDs and names are ledger-specific configuration. Where Books has a fixed validation requirement (for example AR clearing/unapplied cash accounts), that requirement is called out. Do not copy sample/default account codes into a ledger without validating its chart of accounts and control-account ownership.

## 1A. Books acknowledgement and reconciliation identity

Every trusted module event that posts a journal to Books has three distinct identifiers:

| Identifier | Owner | Meaning | Source-side representation |
|---|---|---|---|
| `sourceOutboxId` | Originating module | Primary key of the immutable source outbox event | Module outbox row ID |
| `eventId` / `ledgerEventId` | Entry.Books | Primary key of the authoritative Books `ledger_events_inbox` record | `ledger_event_id`; recovery APIs expose `ledgerEventId` |
| `journalEntryId` | Entry.Books | Primary key of the journal created by the inbox event | `journal_entry_id`; recovery APIs expose `journalEntryId` |

Books must return both `eventId` and `journalEntryId` as positive safe integers for a successful journal-producing `POST /api/v1/ledger-events`. A 2xx response missing either value is an unknown/invalid acknowledgement. The source event remains retryable, neither Books ID is persisted, and no post-acknowledgement domain callback runs. The retry must use the original immutable payload and idempotency key so Books returns the original pair after a lost response.

The source's transition to `posted`, persistence of `ledger_event_id` and `journal_entry_id`, claim release and module-owned post-acknowledgement projection must commit atomically. Recovery, audit and reconciliation tooling must display all three identities independently. Never infer one ID from another or label a source outbox ID as a Books event/journal ID.

When a reversal or correction contract refers to the original Books event, use the original `eventId` / `ledgerEventId` as required by that Books contract. A journal ID may identify the journal for display or journal-specific operations, but it is not a substitute for the Books inbox event ID. A source outbox ID is never a valid Books reference.

Normative delivery semantics are defined in [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md); shared dispatcher implementation requirements are in [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md); module producers and recovery endpoints are inventoried in [Trusted First-Party Module-Posting Authority](trusted-module-posting-authority.md).

## 2. Module-by-module implementation status

| Module | Operational owner | Current financial path verified in source | Current posting events / journals | Audit conclusion |
|---|---|---|---|---|
| **Books** (`entry.books`) | General ledger, CoA, posting rules, periods, tax and financial reports | Native Books commands and journal service; authoritative ledger-event inbox for trusted module events | All supported module events listed in §3 are resolved by Books handlers and/or configured posting rules. | Books owns the journal and final posting decision; its own journals are not satellite-module outbox events. |
| **Lease** (`entry.lease`) | Lease contracts, schedules, novations and lifecycle | `outbox_events` → standalone `dispatchLeasingOutbox` | Explicit legacy handlers include `lease.accepted`, `lease.commenced`, `lease.schedule_posted`, `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired`, `lease.asset_disposed`; uppercase `LEASE_*` event family is also accepted by Books. Books now has fixed handlers for `LEASE_NOVATED_OPENING_RECORDED` and `LEASE_NOVATED_OPENING_REVERSED`. | The Novated opening handlers are fixed Books-owned contracts and have a canonical Leasing producer. The legacy deduction/disbursement event names are not supported by Books and are not emitted: profile-pool rows are operational facts, not evidence of employer GL ownership. See the employee-vehicle event contract in the Leasing domain spec. |
| **Loan** (`entry.loan`) | Facilities, balances, interest and offset audit | `loan_events_outbox` → standalone `dispatchLoanOutbox` | Current Books handlers: `LOAN_INTEREST_ACCRUED`, `LOAN_REPAYMENT_POSTED`, `LOAN_OPENING_RECORDED`, `LOAN_INTEREST_ADJUSTED`. | Outbox path exists. Books also lists `LOAN_LIABILITY_RECLASSIFIED` and `LOAN_MODIFIED_OR_EXTINGUISHED` as supported types; confirm a producer and event-specific handler before calling those implemented. |
| **Treasury** (`entry.treasury`) | Bank feeds, cash accounts, payments, virtual buckets and reconciliation | `treasury_events_outbox` → shared outbox dispatcher | Producers verified: `TREASURY_OPENING_RECORDED`, `TREASURY_BANK_FEE_POSTED`, `TREASURY_INTEREST_EARNED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED`, and `TREASURY_AP_PAYMENT_RETURNED`. Books also supports `TREASURY_DEPOSIT_PLACED` and `TREASURY_DEPOSIT_MATURED`; a current producer was not verified in this audit. | Bank fee and interest statement events are distinct from bank-side receipt and supplier-payment settlements. `TREASURY_AR_RECEIPT_SETTLED`, `TREASURY_AP_PAYMENT_SETTLED`, and `TREASURY_AP_PAYMENT_RETURNED` have fixed Books-owned contracts (`ADR-0016`, `ADR-0027`) and cannot be overridden by configurable posting rules. |
| **Payables** (`entry.books.ap`) | Supplier bills, matching and approvals | `payables_events_outbox` → shared outbox dispatcher | `PAYABLES_INVOICE_POSTED` is emitted for a matched supplier invoice with net subtotal, tax, explicit tax treatment and gross total (`#562`). Approved payment batches hand off operationally to Treasury (`PAYABLES_PAYMENT_BATCH_HANDED_OFF`, `#588`), and Payables marks returned items `RETURNED` only after Books acknowledges `TREASURY_AP_PAYMENT_RETURNED` (`#597`). Books retains a legacy `PAYABLES_PAYMENT_DISPATCHED` handler with no current producer. | Invoice posting is distinct from payment execution or bank-evidenced settlement (`ADR-0027`). Do not clear AP on approval or handoff alone. |
| **Pay** (`entry.pay`) | Payroll runs and gross-to-net calculations | Both posting paths persist a Payroll posting intent before calling Books `journal.post_external` (`entry.payroll`) and commit the Payroll run only after a durable Books journal result. The legacy run endpoint uses a stable `payroll-run:<Idempotency-Key>` reference. The calculation-batch endpoint (`POST /payroll/api/v1/calculations/:id/post`) uses a stable calculation-batch reference and an immutable, ledger-scoped calculation batch. The latter resolves every journal synthesis role through effective-dated Payroll account-role mappings validated against the active Books ledger. | Calculation-batch posting aggregates the immutable per-worker gross-to-net journal synthesis (including pre-tax and post-tax clearing, PAYG/HELP, super, payroll tax and leave accrual where present). An immutable Payroll run↔calculation-batch link and per-line links preserve distinct run, line, batch and calculation-line identities. Applied `NOVATED_PRE_TAX` and `NOVATED_ECM` deductions create immutable `PAYROLL_DEDUCTION_ACKNOWLEDGED` producer outbox envelopes in the same Payroll transaction as the completed run projection. Applied amounts only are recorded; zero-applied components and protected-net-floor shortfalls are excluded. | **Recoverable cross-database posting implemented** (#543, #544); **effective-dated Payroll account-role mapping and calculation-batch posting implemented** (#546, #547); **transactional Payroll acknowledgement outbox and signed delivery implemented** (#548, #549). The producer persists applied-deduction envelopes atomically with the posted-run projection; a leased dispatcher signs and sends them to the Leasing inbox (#541), reclaims expired leases, retries transient failures with backoff, and dead-letters permanent rejections. Delivery is acknowledged only when Leasing returns the matching event ID. The immediate post-run kick starts a per-tenant background retry poller; after a process restart, the first authenticated Payroll API request reattaches that tenant's poller. An authenticated Payroll dispatch endpoint also supports operator-triggered recovery. This is an operational fact hand-off only: it creates no Books journal or packaging-pool movement. `PAYROLL_RUN_POSTED` remains a Books handler, not evidence of a Payroll producer. |
| **Stock** (`entry.stock`) | Inventory, costing, warehouse and consumables | Core perpetual inventory: `stock_inventory_outbox` → shared Books outbox dispatcher. Consumables remain separate: `stock_outbox` → shared dispatcher. | Core producer events on the #1110 implementation branch: `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD`, `STOCK_INVENTORY_COUNT_ADJUSTED`. Consumables producers: `STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED`. Books validates account IDs/types and builds the journals. | Core movement, quantity/value projection and delivery intent commit atomically in Stock; Books delivery is idempotent and recoverable, not cross-database ACID. Pending/dead-lettered events are explicit exceptions. The core API-boundary implementation is tracked by #1110; consumables dispatch remains separate. |
| **Tax** (`entry.tax`) | Tax periods, workpapers, CGT/FBT records and review packs | Reads Books balances and tax summaries from other modules; no tax outbox producer or dispatcher found. | No current tax-module GL event verified. Books owns GST/BAS accounting and historical journals. | **Operational/reporting module** in the inspected implementation. The `tax.bas_settlement` row in the module spec is a recommendation, not a verified producer or Books event contract. |
| **Assets** (`entry.assets`) | Fixed-asset register, depreciation and disposal calculations | `asset_events_outbox` → shared outbox dispatcher | `ASSET_CAPITALIZED`: Dr fixed-asset cost / Cr cash, bank, WIP or payable. `ASSET_DEPRECIATION_POSTED`: Dr depreciation expense / Cr accumulated depreciation (contra-asset). `ASSET_DISPOSED`: current generic Books handler takes one debit and one credit for the supplied amount; it does **not** itself construct a complete multi-line derecognition of cost, accumulated depreciation, proceeds and gain/loss. | Acquisition and depreciation are supported event paths. Disposal payload contains proceeds, NBV and gain/loss, but the current generic Books handler is not a complete disposal accounting implementation; document this as a gap, not a complete posting rule. |
| **Projects** (`entry.projects`) | Projects, WBS and job-cost entries | `project_events_outbox` → shared outbox dispatcher | `PROJECT_COST_ALLOCATED` is emitted. Books handler Dr project WIP/cost (asset or expense) / Cr cash, bank, payable or clearing. `PROJECT_WIP_RECOGNIZED` and `PROJECT_ASSET_CAPITALIZED` are supported by Books but were not verified as emitted by the inspected service path. | Only cost allocation is a verified current producer in the inspected service. WIP recognition and asset commissioning need event-specific producer/contract verification. |
| **Investments** (`entry.investments`) | Trades, tax lots and portfolio calculations | `investment_events_outbox` → shared outbox dispatcher | `investment.trade_buy`: Dr investment holdings / Cr cash. `investment.trade_sell`: Dr cash / Cr investment holdings, with gain/loss branches when cost basis and realised result reconcile; negative net settlement has a separate loss path. Books also handles `investment.dividend_received`, `investment.realized_gain`, `INVESTMENT_TRADE_SETTLED`; current service emitters for dividends and corporate actions were not verified. | Buy/sell outbox paths exist. The sell handler's multi-line treatment depends on cost basis, realised gain/loss and net settlement fields; do not reduce it to a simple two-account rule. |
| **Receivables** (`entry.books.ar`, alias `entry.receivables`) | Customer invoices, receipts, applications, adjustments and collections | `ar_events_outbox` → shared outbox dispatcher | `AR_INVOICE_POSTED`, `AR_CREDIT_MEMO_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`, `AR_CASH_RECEIVED`, `AR_CASH_APPLIED`, `AR_BAD_DEBT_PROVISION`, `AR_WRITE_OFF`. | Detailed contract is in [Receivables–Books Posting Rules](receivables-books-posting-rules.md). Books validates source-line tax provenance and requires dedicated AR cash-clearing and unapplied-customer-cash accounts. Treasury separately posts bank settlement. |

## 3. Books event posting catalogue

This section describes the built-in accounting handlers in `src/models/accounting/ledger-events.js`. A configured Books Posting Rule is resolved first; the built-in handler is the fallback implementation for supported event types. The existence of a handler does **not** prove that a module currently emits that event. See §2 for producer status.

| Event type / family | Debit role | Credit role | Important accounting conditions |
|---|---|---|---|
| `lease.accepted`, `lease.commenced` | Lessee: ROU asset; lessor: lease receivable | Lessee: lease liability; lessor: leased asset/clearing | Role-sensitive; handler uses role and configured/resolved account roles. |
| `lease.schedule_posted` | Lessee: lease expense/liability; lessor: cash/receivable | Lessee: cash/payable; lessor: lease revenue | Role-sensitive. This legacy handler is not a substitute for the more granular uppercase lease event contracts. |
| `lease.modified`, `lease.rate_adjusted`, `lease.casualty_settled`, `lease.terminated_early`, `lease.expired`, `lease.asset_disposed`; `LEASE_*` family | Lease/settlement debit role | Lease/cash/asset/income credit role | The current generic fallback is two-line and payload-account driven. Event-specific recognition, remeasurement and derecognition must be specified and tested before relying on it for complex lease accounting. |
| `LEASE_NOVATED_OPENING_RECORDED` | `NOVATED_PACKAGING_POOL` profile-wide asset plus each approved deed-specific `NOVATED_RESIDUAL_ASSET` asset | Explicitly identified Opening Balance Equity account (credit for the total opening assets) | Fixed Books-owned asset-only contract. Books validates both control roles as assets, debits the pool and deed residual assets, and credits Opening Balance Equity for their sum. It does not net a pool liability against residual assets. Books stores profile/version idempotency and exact posting lines for linked reversal. The canonical Leasing producer is implemented. |
| `LEASE_NOVATED_OPENING_REVERSED` | Explicit Opening Balance Equity account (exact inverse of the original credit) | Exact inverse of the original `NOVATED_PACKAGING_POOL` and deed-specific `NOVATED_RESIDUAL_ASSET` debit lines | Fixed Books-owned reversal contract. References the original profile/version/event, records the reason, and permits only one linked reversal. The canonical Leasing reversal producer is implemented. |
| `TREASURY_BANK_FEE_POSTED` | Bank fees expense | Cash/bank asset | Statement-backed fee event. |
| `TREASURY_INTEREST_EARNED` | Cash/bank asset | Interest income | Statement-backed interest-credit event. |
| `TREASURY_OPENING_RECORDED`, `TREASURY_TRANSFER_SETTLED`, `TREASURY_DEPOSIT_PLACED`, `TREASURY_DEPOSIT_MATURED`, `operational.transfer` | Destination cash/deposit asset | Source cash/bank asset or opening equity | Generic transfer/opening shape; verify the specific business semantics and account roles. |
| `TREASURY_AP_PAYMENT_SETTLED` | Entry.Payables-owned AP liability control account (`books.ap.accounts_payable_control`) | Entry.Treasury-owned cash/bank asset control account (`treasury.cash_at_bank_control`) | Fixed Books-owned contract (`ADR-0027`, `#591`–`#593`). Requires signed `entry.treasury` producer + GUID, matched outgoing statement evidence, Books invoice provenance verification, exact full-gross integer-cent match, and immutable settlement register uniqueness. Cannot be overridden by configurable posting rules. |
| `TREASURY_AP_PAYMENT_RETURNED` | Original Entry.Treasury-owned cash/bank asset control account | Original Entry.Payables-owned AP liability control account | Fixed Books-owned compensating contract (`ADR-0027`, `#594`, `#593`). Requires signed `entry.treasury` producer + GUID, positive full-return bank statement evidence, independent match approval, and unreversed settlement register row. Never mutates the original settlement journal; posts in current open period if value date falls in a closed period. |
| `TREASURY_AR_RECEIPT_SETTLED` | Fixed Books-owned bank-side settlement contract | Fixed Books-owned bank-side settlement contract | Special fixed handler; no configurable posting-rule override. See [Receivables–Books Posting Rules](receivables-books-posting-rules.md) and ADR-0016. |
| `LOAN_INTEREST_ACCRUED` | Interest/finance expense | Loan/interest payable liability | Accrual. |
| `LOAN_REPAYMENT_POSTED` | Loan liability | Cash/bank asset | The handler is a two-line repayment; principal/interest split must be represented correctly by the producer/rule rather than assumed. |
| `LOAN_OPENING_RECORDED`, `LOAN_INTEREST_ADJUSTED` | Cash/bank/interest/expense debit role | Loan liability | Generic handler; verify event semantics and account roles. |
| `investment.trade_buy` | Investment holdings asset | Cash/bank asset | Buy cost/settlement amount. |
| `investment.trade_sell` | Cash, realised loss where applicable | Investment holdings; realised gain or loss | Cost basis, net proceeds/settlement, fee and realised result must reconcile; handler may create three lines. |
| `investment.dividend_received`, `investment.realized_gain` | Cash/bank asset | Dividend/capital-gain income | Books handler exists; active producer was not verified. |
| `INVESTMENT_TRADE_SETTLED` | Investment/cash asset | Cash/investment asset | Generic two-asset handler; active producer was not verified. |
| `ASSET_CAPITALIZED`, `PROJECT_ASSET_CAPITALIZED` | Fixed-asset cost | WIP, cash, bank or payable | Capitalisation. The project event is supported by Books but no current producer was verified. |
| `ASSET_DEPRECIATION_POSTED` | Depreciation/amortisation expense | Accumulated depreciation contra-asset | Periodic depreciation. |
| `ASSET_DISPOSED` | Disposal proceeds/loss role | Fixed asset/gain role | Current handler is a generic two-line shape. Full cost and accumulated-depreciation derecognition is not built by this branch. |
| `PAYABLES_INVOICE_POSTED` | Expense/purchases or asset (net); input-tax asset when taxable | AP-owned liability control account (gross) | PR #562 requires an explicit `entry.books.ap` posting rule and independently validates net + tax = gross plus the configured single tax rate. Taxable initial-slice journal: Dr expense/asset net, Dr input-tax asset, Cr AP control gross. Zero-tax invoices require an explicit `NONE` or `GST_FREE` rule. |
| `PAYABLES_PAYMENT_DISPATCHED` | Accounts payable liability | Cash/bank asset | Books handler exists; producer was not verified in inspected Payables service. |
| `AR_INVOICE_POSTED`, `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED` | Trade AR control (gross) | Revenue (net) and tax payable (tax) | Subtotal + tax must equal gross amount. Taxable AR requires line-level tax classification and a TAX_EXCLUSIVE Books posting rule; see ADR-0013. |
| `AR_CREDIT_MEMO_POSTED` | Sales returns/allowances and tax payable | Trade AR control (gross) | Reverses revenue/tax; cumulative tax reversal is derived from original invoice line provenance. |
| `AR_CASH_RECEIVED` | AR cash-clearing asset | Unapplied customer-cash liability | Does not debit bank. Treasury owns bank-side settlement. Dedicated AR-owned accounts are required. |
| `AR_CASH_APPLIED` | Unapplied customer-cash liability | Trade AR control | Applies an earlier receipt to an invoice. |
| `AR_BAD_DEBT_PROVISION` | Bad-debt expense | Allowance for doubtful accounts (contra-asset) | Provision only; does not remove the customer balance. |
| `AR_WRITE_OFF` | Allowance for doubtful accounts | Trade AR control | Write-off against allowance. |
| `STOCK_CONSUMABLE_PURCHASED` | Inventory/consumables asset (or expense) | Cash/bank/payable | This is the consumables outbox path, not proof of a complete perpetual-stock purchase workflow. |
| `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED` | COGS/consumables/shrinkage expense | Inventory asset | Consumables consumption/waste/adjustment. |
| `STOCK_INVENTORY_PURCHASED` | Stock inventory asset | Cash/bank or payable offset | Core perpetual-inventory purchase; Books validates the asset and offset accounts and enforces Stock control-account ownership. |
| `STOCK_INVENTORY_SOLD` | Stock COGS expense | Stock inventory asset | Core perpetual-inventory sale; amount is the Stock FIFO/WAC cost calculation. |
| `STOCK_INVENTORY_COUNT_ADJUSTED` | Decrease: shrinkage/COGS expense; increase: inventory asset | Decrease: inventory asset; increase: shrinkage/COGS expense | Direction is explicit and Books validates both account types before journal creation. |
| `PAYROLL_RUN_POSTED` | Wages expense | Payroll clearing/bank | Books event handler exists, but current Entry.Pay uses direct Books journal creation with a richer multi-line wages/tax/super/net-pay allocation. |
| `PROJECT_COST_ALLOCATED`, `PROJECT_WIP_RECOGNIZED` | Project WIP/cost (asset or expense) | Cash/bank/payable/clearing | Current producer verified only for cost allocation. |
| `operational.revenue` | Cash/bank/receivable asset | Revenue income | Generic operational event; do not use in place of a domain-specific contract. |
| `operational.expense` | Lease/expense/asset debit role | Cash/bank/lease/payable credit role | Generic operational event; use only with explicit account roles and a defined source workflow. |

### Novated payroll, remittance and pool event boundary

The former `LEASE_NOVATED_DEDUCTION_POSTED` and `LEASE_PACKAGING_POOL_DISBURSED` names were allowlisted without a fixed Books handler or a matching versioned producer payload. They have been removed from the Books supported-event allowlist. The profile-pool service no longer emits them. Do not reintroduce them as generic posting-rule events.

Schema v1 contracts now distinguish `PAYROLL_DEDUCTION_ACKNOWLEDGED` (Entry.Pay owns the payroll posting), `PROVIDER_REMITTANCE_ACKNOWLEDGED` (Entry.Treasury owns the payment posting), `PACKAGING_POOL_MOVEMENT_RECORDED` (operational Lease subledger only unless a separate accounting assessment establishes otherwise), and `EXTERNAL_SETTLEMENT_FACT_RECORDED` (non-posting for conduit agreements). The contract registry is `apps/leasing/employee-vehicle-event-contracts.js`. Validation does not authenticate a producer or establish entity/ledger ownership; those remain mandatory at the receiving module boundary. No payroll or remittance acknowledgement may create a duplicate journal in Books.

### Tax and account-selection rules

- The table is not a substitute for the Books posting-rule engine. Books resolves configured posting rules before fallback handlers and validates module namespace, event payload, account types, control-account ownership, fiscal periods, idempotency and balanced journals.
- Receivables has additional mandatory line-level tax validation, source-line allocation provenance and exact cent arithmetic. Tax is not safely represented by adding an arbitrary GST percentage to a generic event.
- The current Payables invoice handler posts the event total to expense/asset and AP. The inspected event payload contains invoice ID, supplier ID and total amount; it does not contain a validated source-line tax breakdown. Do not claim tax-inclusive invoice accounting is complete based solely on the module's recommended GST row.
- Treasury bank fees and interest use dedicated event handlers. A bank receipt is not generic operating revenue: its correct counterpart depends on the source transaction (AR receipt settlement, transfer, loan, deposit, etc.).
- Account codes shown in older module-spec tables are examples/defaults, not portable identifiers. Use ledger-configured accounts and enforce module-owned control-account roles where required.

## 4. Module gaps and documentation corrections

The following are documentation or implementation mismatches found during this audit:

1. **Payroll:** `entry-pay.md` describes three payroll outbox events. Current code creates a Books journal directly in `apps/payroll/payroll-service.js`, then stores the journal ID in the payroll run. The documentation must describe that direct workflow and its complete multi-line journal, not imply a trusted outbox dispatcher.
2. **Tax:** `entry-tax.md` lists `tax.bas_settlement` as an outbox posting. No tax outbox producer/dispatcher was found. Entry.Tax currently reads Books balances and prepares workpapers/review packs; Books remains the owner of GST/BAS accounting.
3. **Stock:** Core perpetual inventory now uses `STOCK_INVENTORY_PURCHASED`, `STOCK_INVENTORY_SOLD` and `STOCK_INVENTORY_COUNT_ADJUSTED` through `stock_inventory_outbox` and the signed Books API on PR #1199. Consumables remain separate `STOCK_CONSUMABLE_*` events through `stock_outbox`. Do not conflate the two paths; #1110 retains end-to-end acceptance.
4. **Assets:** `asset.acquired` and `asset.depreciation_run` in the module spec do not match current producer names (`ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`). Disposal is emitted, but Books' current `ASSET_DISPOSED` fallback is not a complete multi-line disposal journal.
5. **Treasury:** the module spec's `treasury.bank_receipt` and `treasury.bank_disbursement` do not match current producer names. The real events are typed by transaction semantics, and AR bank settlement is a separate fixed contract.
6. **Projects:** the current service emits `PROJECT_COST_ALLOCATED`; do not label `PROJECT_WIP_RECOGNIZED` or `PROJECT_ASSET_CAPITALIZED` as active producer events without identifying a current call site.
7. **Investments:** the current trade service emits `investment.trade_buy` and `investment.trade_sell`; dividend/corporate-action event handlers are not proof of active producer workflows.
8. **Payables:** invoice posting is emitted after matching. A Books payment handler exists, but the inspected Payables service did not establish a corresponding producer workflow.
9. **Lease and Loan:** Books supports broader event families than the minimal legacy handlers; the exact producer event catalogue, payload schema, account roles and reversal semantics must remain aligned with their engines and tests.
10. **Ownership matrix:** it is an 11-domain matrix, while the canonical module-spec directory contains 12 specs because Books is the financial core alongside the 11 operational domains. Keep that distinction explicit.

## 5. Required contract for every financial event

A module may not mark a financial event complete until its documentation and tests specify:

1. **Business trigger:** the exact state transition that makes the event financially effective, including approval and effective-date rules.
2. **Producer contract:** canonical producer key, event type/version, immutable idempotency key, payload schema, actor/entity/ledger context, and the production outbox or direct-journal call site.
3. **Journal derivation:** debit and credit account roles, normal balances, control-account ownership, contra-account treatment, dimensions, and any multi-line calculation.
4. **Tax:** tax code identity/version, applicability, recoverability, inclusive/exclusive treatment, rounding and source-line provenance. If not applicable, say why.
5. **Subledger reconciliation:** exact subledger balance to Books control-account tie-out, cadence, tolerances (if any), and pending/rejected/dead-letter treatment.
6. **Corrections:** whether to reverse, compensate, adjust prospectively, or replay; never mutate an already-posted source event or silently change its effective date.
7. **Failure and idempotency:** duplicate delivery, payload-hash conflict, permanent rejection, retry, dead-letter and safe replay behaviour.
8. **Evidence:** source paths, event-contract tests, posting-rule tests, reconciliation tests, and implementation status (implemented, partial, planned, or not applicable).

A module spec's “recommended posting rules” table is not an implementation guarantee. It must identify whether each row is a current producer, Books-only handler, direct Books journal, or planned rule.

## 6. Source of truth and maintenance

When code and prose disagree, the current enforced Books service and the producer call site determine actual behaviour; this register records the mismatch and should be corrected in the same change that alters the contract.

Key implementation references:

- Books supported event types, namespace checks and posting handlers: `src/models/accounting/ledger-events.js`.
- Trusted producer identity and dispatcher inventory: [trusted-module-posting-authority.md](trusted-module-posting-authority.md).
- Shared outbox delivery: `packages/shared-outbox/index.js`.
- Producer implementations: `apps/assets/service.js`, `apps/investments/service.js`, `apps/leasing/outbox-dispatcher.js`, `apps/loans/outbox-dispatcher.js`, `apps/payables/service.js`, `apps/projects/service.js`, `apps/receivables/service.js`, `apps/stock/consumables.js`, `apps/treasury/service.js`.
- Payroll direct journal workflow: `apps/payroll/payroll-service.js`.
- Module boundaries: [ERP module ownership matrix](erp-module-ownership-matrix.md).

Any change to a producer, Books event handler, posting-rule account role, tax treatment, control-account rule, reversal/replay behaviour or reconciliation calculation must update this register, the affected module spec, and the corresponding tests in the same PR.
