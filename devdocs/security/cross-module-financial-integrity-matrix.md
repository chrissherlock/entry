# Cross-module financial integrity and assurance matrix

**Status:** AC-01 through AC-07 VERIFIED as a source-grounded audit and issue-reconciliation deliverable; implementation and targeted adversarial verification remain assigned to linked issues  
**Audit issue:** [#935 — Build a cross-module financial integrity and assurance matrix](https://github.com/chrissherlock/entry/issues/935)  
**Parent programme:** [#796 — Establish application-wide security hardening and assurance](https://github.com/chrissherlock/entry/issues/796)  
**Repository ref inspected:** `main`  
**Inventory review date:** 2026-12-26

> This document is an evidence register, not a certification. Repository structure and entrypoint presence do not prove that a workflow is implemented correctly, that every caller is covered, or that a control has been executed successfully. Uninspected workflows remain **NOT YET AUDITED**.

## 1. Audit method and evidence states

For each material financial invariant, record the domain statement, owning workflow, authoritative records, enforcement boundary, bypass/failure cases, tests and exact execution evidence.

Classify assurance independently:

- **Preventive:** prevents invalid state/effects from being committed.
- **Detective:** identifies an existing or emerging inconsistency.
- **Recovery:** safely reconciles or recovers after interruption, duplicate delivery or uncertain outcomes.

Use these evidence states:

| State | Meaning |
|---|---|
| VERIFIED | Source and required adversarial/positive tests have been inspected and the required execution evidence is recorded for the defined boundary. |
| PARTIALLY VERIFIED | Some enforcement/evidence exists, but material paths, boundaries or scenarios remain unproven. |
| NOT ENFORCED | Source inspection establishes that the required invariant is not enforced at the relevant boundary. |
| NOT TESTED | A control may exist, but adequate tests/evidence have not been found or executed. |
| NOT YET AUDITED | The relevant workflow or control has not yet been inspected sufficiently. |
| NOT APPLICABLE | The invariant does not apply to the workflow, with a recorded rationale. |

A test definition is not execution evidence. A service check is not database enforcement. A verifier does not prevent invalid writes. A transaction in one database does not establish recovery across independent systems.

## 2. Repository component inventory

The initial structure review of the default branch identified these first-party application modules:

| Module | Primary entrypoint / implementation files observed | Initial financial workflow relevance | Audit status |
|---|---|---|---|
| Assets | `apps/assets/app.js`, `db.js`, `service.js` | Asset lifecycle, depreciation and disposal | MAPPED — control effectiveness varies |
| Investments | `apps/investments/app.js`, `db.js`, `service.js` | Trades, holdings, tax lots and realised gains | MAPPED — control effectiveness varies |
| Leases | `apps/leases/app.js`, `db.js`, `migrate.js` | Lease accounting and liability/asset schedules | MAPPED — control effectiveness varies |
| Leasing | `apps/leasing/app.js`, `db.js`, `service.js`, `accounting-engine.js`, `outbox-dispatcher.js` | Novated/operating lease lifecycle, payroll interfaces and accounting events | MAPPED — control effectiveness varies |
| Loans | `apps/loans/app.js`, `db.js`, `corporate-debt-service.js`, `interest-engine.js`, `outbox-dispatcher.js` | Loan balances, interest, debt schedules and accounting events | MAPPED — control effectiveness varies |
| Payables | `apps/payables/app.js`, `db.js`, `service.js` | Suppliers, purchase orders, receipts, invoices, matching and liabilities | MAPPED — control effectiveness varies |
| Payroll | `apps/payroll/app.js`, `db.js`, `payroll-service.js`, `gross-to-net.js`, `acknowledgement-dispatcher.js` | Gross-to-net, deductions, employer liabilities and payroll posting | MAPPED — control effectiveness varies |
| Projects | `apps/projects/app.js`, `db.js`, `service.js`, `job-costing.js` | Project/job costing, budgets and cost allocation | MAPPED — control effectiveness varies |
| Receivables | `apps/receivables/app.js`, `db.js`, `service.js` | Customers, invoices, receipts, credits, allocations and AR balances | MAPPED — control effectiveness varies |
| Stock | `apps/stock/app.js`, `db.js`, `inventory-service.js`, `warehouse-engine.js` | Inventory quantities, movements, valuation and warehouse operations | MAPPED — control effectiveness varies |
| Tax | `apps/tax/app.js`, `db.js`, `service.js` | Tax calculations, liabilities, reporting and lodgement support | MAPPED — control effectiveness varies |
| Treasury | `apps/treasury/app.js`, `db.js`, `service.js`, `outbox-dispatcher.js` | Bank/cash movements, payment execution, statements and reconciliation | MAPPED — control effectiveness varies |

Additional shared/platform areas in the repository:

| Area | Observed paths | Audit relevance | Audit status |
|---|---|---|---|
| Application shell | `apps/shell`, `src/app.js`, `src/runtime.js` | Module mounting, shared request context, transaction orchestration and access boundaries | MAPPED — control effectiveness varies |
| Shared identity | `packages/shared-identity` | Principal/tenant context and ownership propagation | MAPPED — control effectiveness varies |
| Shared outbox | `packages/shared-outbox/index.js`, `recovery.js`, `src/models/integrations/outbox.js` | Durable event lifecycle, idempotency, retry and recovery | MAPPED — control effectiveness varies |
| Accounting command/event layer | `src/models/accounting` | Posting commands, ledger events, posting rules and dimensions | MAPPED — control effectiveness varies |
| Ledger/Books | `src/models/ledger` | Journals, accounts, periods, reconciliation, money and integrity verification | MAPPED — control effectiveness varies |
| Commercial lifecycle | `src/models/commercial/lifecycle.js` | Shared commercial state transitions | MAPPED — control effectiveness varies |
| Finance models | `src/models/finance` | Tax, FX, budgets, cash GST, loans and novated lease schemas/models | MAPPED — control effectiveness varies |
| Integration models | `src/models/integrations` | Integration identity, modules, observability and outbox | MAPPED — control effectiveness varies |

## 3. Test architecture inventory

The repository currently has these principal test areas:

- `test/unit`
- `test/integration`
- `test/contracts`
- `test/architecture`
- `test/migrations`
- `test/legacy`
- `test/helpers`
- `tests/browser`

This is a directory-level inventory plus a source/test mapping. The audit has opened representative tests for all 12 financial modules and mapped their named assertions to the invariants in AC-02 through AC-06. Test definitions and the successful suite-level CI run are recorded separately from targeted negative/concurrency/failure tests, which remain absent or unexecuted where noted.

## 4. Financial invariant taxonomy

The audit will classify material invariants under these categories, adding domain-specific entries where necessary:

1. **Transaction atomicity:** related business records, journals, allocations and outbox events commit or roll back together at their authoritative transaction boundary.
2. **Ownership and isolation:** every record, relationship, query and mutation remains within the correct tenant/system/book/legal entity/ledger.
3. **Monetary conservation:** debits/credits, invoice totals, tax, payment allocations, balances, payroll totals and other amounts reconcile under documented precision/rounding rules.
4. **Quantity conservation:** inventory receipts/issues/transfers, investment units, asset quantities and other countable resources cannot be created, consumed or allocated inconsistently.
5. **Lifecycle integrity:** only permitted transitions occur; approvals, posting, settlement, reversal, cancellation and period close are enforced consistently.
6. **Concurrency and uniqueness:** simultaneous operations cannot double-consume, double-allocate, overwrite newer state or bypass uniqueness/idempotency guarantees.
7. **Event delivery and replay:** durable operations have stable identity; duplicate, delayed, replayed, rejected and out-of-order events are safely handled.
8. **Failure recovery and reconciliation:** partial failure, restart and uncertain commit outcomes have safe, auditable recovery paths and detectable residual differences.
9. **Auditability and attribution:** financial changes and recovery actions retain authoritative actor, source, correlation and evidence without trusting caller-controlled identity.

## 5. Existing work to reuse, not duplicate

- [#129](https://github.com/chrissherlock/entry/issues/129) — shared cross-module command/event/outbox contract conformance and executable suite.
- [#130](https://github.com/chrissherlock/entry/issues/130) — production-readiness verification gate.
- [#243](https://github.com/chrissherlock/entry/issues/243) and [#250](https://github.com/chrissherlock/entry/issues/250) — test architecture and organisation.
- [#924](https://github.com/chrissherlock/entry/issues/924) — Books journal balance, ledger ownership and posted-history persistence integrity.
- [#927](https://github.com/chrissherlock/entry/issues/927) — validated Books journal posting path.
- [#933](https://github.com/chrissherlock/entry/issues/933) — Investments FIFO lot concurrency.
- [#934](https://github.com/chrissherlock/entry/issues/934) — Payables supplier/PO/receipt/invoice ownership.

Existing issue descriptions are inputs to the map, not independent verification of current source or test state.

## 6. Current coverage and limitations

- AC-01 through AC-06 are VERIFIED as source/test mapping gates across all 12 financial modules and shared accounting/ledger/identity/outbox areas.
- AC-01 records module route/workflow entrypoints, representative services/engines, persistence schemas and candidate test files.
- AC-02 records producer/consumer transaction coupling, shared and module-specific outbox paths, direct-ledger/command paths, recovery mechanisms and candidate test coverage.
- AC-03 records book/entity/ledger ownership dimensions, route argument sources, service predicates, positive scoping patterns and candidate object-level bypasses.
- AC-04 records monetary/quantity invariants, precision/rounding boundaries, persistence totals and representative tests.
- AC-05 records state machines, transaction placement, concurrency preconditions, retries/replay/correction and missing failure/race tests.
- AC-06 classifies preventive, detective and recovery controls separately, including detective population/scope limits and residual evidence states.
- CI run [#51926024250](https://github.com/chrissherlock/entry/actions/runs/51926024250) passed all four Node.js test shards and release gates on source commit `c9b0582`. Later commits in this audit sequence changed only documentation.
- No targeted direct-SQL bypass, cross-book attack, two-connection race, process-kill, uncertain-commit or cross-database partial-commit reproduction was executed by this audit.
- AC-07 is VERIFIED: existing owners were reconciled, two independently actionable issues (#936 and #937) were created, and the final priority/dependency register is linked to #796 and the global security programme.
- The audit is not an implementation project. No application source, runtime database or production data was changed. No claim is made that identified controls are all effective or fixed.

## 7. Update log

- 2026-12-26 — Initial repository structure inventory created from GitHub default-branch directory listings. Enumerated 12 financial modules, shell/shared platform areas, central accounting/ledger/finance/integration model areas and principal test directories. This is structural inventory evidence only; AC-01 remains in progress pending workflow-level validation.

## 8. Workflow, route, service and persistence inventory (AC-01 evidence)

The following entrypoints and representative operations were inspected on `main`. This inventory identifies where subsequent invariant tracing should begin; it is not a finding that the operations are correct.

| Module | Route/workflow entrypoints observed | Service/model operations observed | Persistence structures observed |
|---|---|---|---|
| Assets | `apps/assets/app.js`: asset list/create, monthly depreciation, disposal, control balances and outbox dispatch | `apps/assets/service.js`: `createAssetsService`, `capitalizeAsset`, `runMonthlyDepreciation`, `disposeAsset`, `dispatchAssetsOutbox` | `apps/assets/db.js`: `fixed_assets`, `asset_depreciation_runs`, `asset_events_outbox` |
| Investments | `apps/investments/app.js`: securities, buy/sell trades, control balances and outbox dispatch | `apps/investments/service.js`: `createSecurity`, `recordBuyTrade`, `recordSellTrade`, `getControlBalances`, `dispatchInvestmentsOutbox` | `apps/investments/db.js`: securities, trades, tax lots, disposals and events outbox |
| Leases | `apps/leases/app.js`: accounts, vehicles, lease/account updates, tax report and ATO residual estimate; standard module endpoints also mounted | `apps/leases/app.js` imports shared `createNovatedLease`; `src/models/finance/novated-lease.js` and `apps/leasing/ato-residual.js` are direct domain dependencies | `apps/leases/db.js`: packaging accounts, novated leases, deduction schedules and lease ledger events |
| Leasing | `apps/leasing/app.js`: contracts, assets, schedules, events, event reversal, approvals, classifications, payment lines, outbox replay/correction/dispatch and payroll-deduction event ingress | `apps/leasing/service.js`: contract create/update, event transition and outbox; `enterprise-service.js`: credit reviews, classification, deed, packaging schedule/pool, accounting assessment, settlement and reconciliation | `apps/leasing/db.js`: contracts, assets, schedules, loss schedules, outbox, parties, payment lines, classifications, accounting schedules, options, compliance, reviews and novated deed/profile records |
| Loans | `apps/loans/app.js`: facilities, rates, offsets, statements, interest audit, outbox, master facilities, tranches, repayments, modifications, reclassification and covenant workflows | `apps/loans/corporate-debt-service.js`: facility creation, tranche draw/repayment, commitment fee, liability reclassification and modification; `interest-engine.js` and loan audit services also present | `apps/loans/db.js`: facilities, rates, offsets, statements, daily schedules, event outbox, master facilities, lenders, tranches, schedules, reclassifications and modifications |
| Payables | `apps/payables/app.js`: suppliers, purchase orders, receipts, invoices, payment batches/items, submit/approve/void and outbox dispatch | `apps/payables/service.js`: supplier, PO, receipt, invoice matching, payment batch creation/items, submit, approve, void and outbox dispatch | `apps/payables/db.js`: suppliers, POs, receipts, invoices, payment batches/items, batch events and outbox; payment total, identity, append-only and status triggers |
| Payroll | `apps/payroll/app.js`: account mappings, runs, CSV parsing, calculations, posting, gross-to-net, transition validation and acknowledgement outbox dispatch | `apps/payroll/payroll-service.js`: payroll runs, run-from-calculation-batch, calculation batches and account mappings; `gross-to-net.js` supplies calculation and transition validation | `apps/payroll/db.js`: posting operations, account mappings, runs/lines, calculation batches/lines/deductions, acknowledgement outbox and immutable run/calculation link triggers |
| Projects | `apps/projects/app.js`: projects, WBS, capex approval, cost entries, EVM/POC, quote, time entries, billable expenses, WIP billing, profitability and outbox | `apps/projects/service.js`: project/WBS creation, capex gate, cost entry, EVM/POC and outbox; `job-costing.js` provides costing operations | `apps/projects/db.js`: projects, WBS elements, cost entries and events outbox |
| Receivables | `apps/receivables/app.js`: customers, credit policies/exceptions, invoices, credit/debit memos, adjustments, approvals, receipts/applications, disputes, payment plans, write-offs, aging and collections | `apps/receivables/service.js`: invoice/credit/adjustment/receipt/application lifecycle, credit limits, approvals, write-offs, bad-debt provisions and control balances | `apps/receivables/db.js`: customers, invoices/lines, receipts/applications, disputes, collection activities, payment plans/installments, bad-debt provisions, write-offs and events outbox |
| Stock | `apps/stock/app.js`: items, purchase/sale/count, consumables, locations, receive, transfers, adjustments, landed costs, reorder alerts and outbox | `apps/stock/inventory-service.js`: item create, purchase, sale and physical count; `warehouse-engine.js`: location/UOM, receive, transfer dispatch/receipt, adjustment and landed-cost allocation | `apps/stock/db.js`: inventory items/movements, consumables/batches/movements and outbox; warehouse schema is also ensured by `warehouse-engine.js` |
| Tax | `apps/tax/app.js`: tax periods/status, loan-interest ingest, employee-vehicle GST/FBT assessments and decisions, workpapers and review packs | `apps/tax/service.js`: tax period lifecycle, loan-interest summaries, writable-period checks, GST/FBT assessment and decisions, review pack generation | `apps/tax/db.js`: tax periods, loan-interest summaries, CGT parcels, FBT records, GST/FBT assessments/decisions and review packs; assessment/decision immutability triggers |
| Treasury | `apps/treasury/app.js`: accounts, transactions, statement import/matching, reconciliation, AR receipt settlement, daily balances, buckets, payments/approval, forecast and outbox | `apps/treasury/service.js`: account and balance operations, transactions, statement import/match/unmatch/exclude, reconciliation completion, AR receipt settlement, payment initiation/approval and forecast | `apps/treasury/db.js`: institutions, accounts, transactions, daily balances, buckets, payments, events outbox, statement imports/lines/matches, reconciliations/items |

### Shared and cross-module entrypoints inspected

- `src/app.js`, `src/runtime.js` and `apps/shell` are the central application/runtime areas; their full request-to-service responsibility split remains for the later architecture and isolation gates.
- `packages/shared-identity` is the shared identity package.
- `packages/shared-outbox/index.js` and `packages/shared-outbox/recovery.js`, together with `src/models/integrations/outbox.js`, are shared outbox/recovery entrypoints.
- `src/models/accounting` contains commands, ledger events, posting rules/presets and dimensions.
- `src/models/ledger` contains ledger persistence and lifecycle, account scoping, money, periods, reconciliation, reporting and `accounting-integrity.js`.
- `src/models/finance` contains tax, FX, budgets, cash GST, loan and novated lease models/schemas.
- `src/models/commercial/lifecycle.js` is a shared lifecycle boundary.
- `src/models/integrations` contains integration identities, modules, observability and outbox model entrypoints.

### Existing test inventory discovered

The recursive `main` tree contains **318** JavaScript test/spec files matching `*.test.js` or `*.spec.js`: 56 under `test/unit`, 198 under `test/integration`, 3 under `test/contracts`, 9 under `test/architecture`, 16 under `test/migrations`, 7 under `test/legacy`, 2 under `tests/browser`, and 27 under `test/scripts`.

A filename keyword scan matched **87** potentially relevant test files. This is a candidate inventory, not a claim that 87 files prove the listed invariants. Representative module/cross-module test files include:

- Assets: `test/integration/modules/assets/assets-register-depreciation.test.js`, `asset-disposal-outbox.test.js`.
- Investments: `test/integration/modules/investments/investments-stage1-mvp.test.js`, `test/integration/cross-module/investments-posting.test.js`, `test/unit/modules/investments/investment-precision-boundary.test.js`.
- Leases/Leasing: `test/integration/cross-module/entry-erp-leases-extraction.test.js`, `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js`, `outbox-recovery.test.js`, `test/unit/modules/leasing/leasing-accounting.test.js`, `novated-lease-engine.test.js`.
- Loans: `test/integration/modules/loans/loan-audit-service.test.js`, `loan-outbox-reconciliation.test.js`, `loan-remediation-tier1.test.js`, `loan-remediation-tier2-kestrel.test.js`, `test/unit/modules/loans/loan-audit-engine.test.js`, `loan-interest-audit-engine.test.js`.
- Payables: `test/integration/modules/payables/p2p-matching.test.js`, `test/unit/modules/payables/supplier-normalization.test.js`.
- Payroll: `test/integration/payroll/payroll-calculation-posting.test.js`, `payroll-posting-recovery.test.js`, `payroll-acknowledgement-dispatch.test.js`, `payroll-accounting-mappings.test.js`, `test/unit/modules/payroll/payroll-gross-to-net.test.js`.
- Projects: `test/integration/modules/projects/job-costing-time-entry.test.js`, `projects-wbs-job-costing.test.js`, `projects-profitability-service.test.js`, `projects-profitability-http.test.js`.
- Receivables: `test/integration/modules/receivables/receivables-module.test.js`, `receivables-http.test.js`, `receivables-adjustments-workbench.test.js`, `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js`.
- Stock: `test/integration/modules/stock/multi-location-warehouse-workflow.test.js`, `stock-consumables-engine.test.js`, `stock-valuation-vectors.test.js`, `warehouse-landed-cost.test.js`.
- Tax: `test/integration/modules/tax/employee-vehicle-tax-assessments.test.js`, `tax-redraw-workpaper.test.js`, `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`.
- Treasury: `test/integration/modules/treasury/statement-import-reconciliation.test.js`, `treasury-balances.test.js`, `treasury-outbox-forecast.test.js`, `treasury-app-context.test.js`, `test/unit/modules/treasury/statement-csv.test.js`.
- Shared/cross-module: `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`, `test/unit/shared/shared-outbox-recovery.test.js`, `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`, `layer3-commercial-payroll-stock-tax-integration.test.js`, `layer4-projects-investments-assets-integration.test.js`, `tieout-and-investments-accounting.test.js`.
- Books: `test/integration/books/ledger-integrity.test.js`, `ledger-immutability-triggers.test.js`, `ledger-event-idempotency-replay.test.js`, `accounting-correctness-suite.test.js`, `test/unit/books/accounting-integrity-primitives.test.js`.

### AC-01 conclusion and boundary

AC-01 is complete as an **inventory and taxonomy gate**: all 12 financial module entrypoints and their representative routes, domain services/engines, principal persistence structures and candidate tests have been enumerated; shared accounting/ledger/identity/outbox areas and test architecture have also been identified.

This does **not** mark any financial invariant as VERIFIED. No test file was opened or executed as part of this inventory scan. The later gates must inspect the relevant implementation and tests, establish whether the candidate tests exercise the invariant and bypass scenarios, and record actual execution/CI evidence. The architecture split, tenant/book scoping and control effectiveness remain NOT YET AUDITED.

## 9. Transaction, event and outbox integrity map (AC-02 in progress)

### 9.1 Shared outbox mechanisms

**Books-facing shared dispatcher — `packages/shared-outbox/index.js`:**

- `createSqliteOutboxPersistenceAdapter` provides SQLite candidate selection, aggregate-order checks, lease claims and conditional updates. Claims and acknowledgement-state updates use `withTransaction` (around lines 130–208).
- `dispatchSharedOutboxInContext` (around lines 236 onward) snapshots eligible candidates, claims each event with a lease/fencing token, then performs network delivery outside the database transaction.
- The event's persisted idempotency key is sent to the destination; the Books adapter also signs the module dispatch header (around lines 69–112 and 327–374).
- Successful responses pass adapter-specific acknowledgement validation before a conditional lease-token update records `posted`, response evidence, Books event/journal IDs and timestamp (around lines 387–408).
- Retry handling distinguishes permanent rejection, policy failure and exhausted attempts; retry scheduling uses backoff, while terminal failures become dead letters (around lines 420 onward). Malformed payloads are dead-lettered.
- `onPosted` and `onDeadLetter` callbacks are invoked by the persistence update path. The module-specific callback can project Books acknowledgement data into its operational records in the same local acknowledgement transaction.
- This shared machinery does not prove producer atomicity: each business operation must persist its own outbox row in the same transaction as the originating durable operation.

**Core webhook outbox — `src/models/integrations/outbox.js`:**

- Its documented contract requires `createOutbox.emit` to be called inside the caller's active `runInTransaction(db, ...)`; the event and queued webhook deliveries are inserted together (around lines 231–293).
- Webhook delivery is a separate asynchronous path with pending/retrying/dead-letter states and audited replay (around lines 340–481).
- This is a separate outbox surface from the satellite-to-Books dispatcher. Its existence must not be counted as proof that a module's Books event is delivered.

**Leasing-specific lifecycle — `apps/leasing/outbox-dispatcher.js`:**

- Adapts the shared dispatcher with a module-specific persistence adapter, lease tokens and contract-level ordering.
- Implements rejected-event replay with the original immutable payload and idempotency key, correction as a new linked event, and recovery summaries.
- The source comments and implementation distinguish already-posted, superseded and locked-period events; do not treat replay/correction as arbitrary payload editing.

### 9.2 Producer and consumer map

| Module / workflow | Durable producer and transaction evidence | Delivery / consumer evidence | Current AC-02 assessment |
|---|---|---|---|
| Assets | `apps/assets/service.js`: `capitalizeAsset`, `runMonthlyDepreciation` and `disposeAsset` use `withTransaction` and insert `asset_events_outbox` inside the transaction (e.g. lines 71–114, 139–169, 180–221). | `dispatchAssetsOutbox` delegates to shared dispatcher using `asset_events_outbox`. | PARTIALLY VERIFIED — producer/dispatcher path located; retry/rejection/duplicate/ack tests not independently inspected or executed. |
| Investments | `recordBuyTrade` and `recordSellTrade` use `withTransaction` for trade/lot/disposal and outbox inserts (lines 92 onward and 253 onward). | `dispatchInvestmentsOutbox` delegates to shared dispatcher using `investment_events_outbox`. | PARTIALLY VERIFIED — atomic local write observed; both buy and sell keys currently include random suffixes after newly allocated trade IDs, so retry identity needs reconciliation with #134. |
| Leases (novated lease module) | `apps/leases/db.js` has `lease_ledger_events`, not a Books outbox table. `src/models/finance/novated-lease.js` calls `ledger.createJournalEntry` in opening-balance flows and separately writes local lease records/events. | No module Books-outbox dispatcher route was found in `apps/leases/app.js`; direct ledger connection ownership and failure/recovery semantics need tracing. | NOT YET VERIFIED — this is a distinct direct-ledger path, not proven to be an outbox producer. Inspect cross-database transaction boundary and recovery in AC-02. |
| Leasing | `apps/leasing/service.js` `transitionAndEmitEvent` wraps contract status update and `outbox_events` insert in `withTransaction` (lines 453–492). | `apps/leasing/outbox-dispatcher.js` uses shared delivery with a custom persistence adapter; replay/correction/recovery functions exist. | PARTIALLY VERIFIED — transactional producer and lifecycle found; test execution and all event-producing operations remain to be mapped. |
| Loans | `apps/loans/corporate-debt-service.js` drawdown and repayment operations wrap tranche state/schedule and outbox insertion in `withTransaction`; business operations pass stable explicit keys. | `dispatchLoanOutbox` delegates to shared dispatcher. | PARTIALLY VERIFIED — business path is transactionally coupled, but `enqueueLoanOutboxEvent` itself accepts caller fields and generates a random key when omitted; public enqueue/dispatch routes are a separate trust-boundary gap tracked by #248. |
| Payables | `captureAndMatchInvoice` inserts invoice and, for matched invoices, `payables_events_outbox` inside `withTransaction` (lines 262–324). | `dispatchPayablesOutbox` delegates to shared dispatcher; its `onPosted` callback validates Books event/journal IDs and updates invoice posting projection. | PARTIALLY VERIFIED — atomic matched-invoice path found; #129 records missing Payables-specific rejection, correction/replay, timeout-after-commit and acknowledgement-projection tests. Payment-batch lifecycle is separate and needs tracing. |
| Payroll | `payroll_acknowledgement_outbox` has immutable payload and no-delete triggers; `apps/payroll/acknowledgement-dispatcher.js` uses the shared dispatcher to deliver signed acknowledgements to Leasing. Payroll-to-Books posting in `apps/payroll/payroll-service.js` is a separate command flow: persist `PENDING_BOOKS` operation, call Books accounting command, then persist the run/result. A legacy/direct path can call `ledger.createJournalEntry` inside a Payroll DB transaction. | Acknowledgement dispatcher targets Leasing, not Books. Books posting relies on the accounting command's idempotent external reference and the local posting-operation record; it is not a Books outbox delivery. | PARTIALLY VERIFIED — distinguish the two paths. #131 owns complete Payroll statutory/posting lifecycle and recovery. Current `createPayrollRun` command path has a `crypto.randomUUID()` fallback when no key is supplied; the calculation-batch path explicitly requires a stable key. Verify route enforcement and uncertain-commit recovery. |
| Projects | `recordCostEntry` wraps cost row and `project_events_outbox` insert in `withTransaction` (lines 187–241). | `dispatchProjectsOutbox` delegates to shared dispatcher. | PARTIALLY VERIFIED — atomic local write found; generated key includes random suffix after the new cost-entry ID, requiring reconciliation with #134. |
| Receivables | Invoice/credit/receipt/application posting paths use `withTransaction` and insert `ar_events_outbox` rows with the business state; `recordReceipt` and audit insertion are in the same transaction (lines 2430–2462). | `dispatchReceivablesOutbox` uses shared dispatcher; route set exposes outbox status/dispatch and recovery. | PARTIALLY VERIFIED — atomic local write observed; several keys are derived from newly allocated record IDs and HTTP request idempotency enforcement is already called out by #134. |
| Stock | `apps/stock/consumables.js` purchase and consumption/waste paths wrap batch/quantity/movement and `stock_outbox` inserts in `withTransaction` (lines 104–160 and 169–220). | `apps/stock/app.js` dispatches `stock_outbox` through shared dispatcher. Inventory purchase/sale/count paths in `inventory-service.js` are a separate ledger workflow and are not proven by consumables outbox tests. | PARTIALLY VERIFIED — consumables atomicity observed; keys include random suffixes after new movement IDs, and full stock inventory-to-ledger path remains to trace. |
| Tax | Tax periods, loan-interest summaries and employee-vehicle GST/FBT assessments have local idempotency/persistence. No Books outbox table or dispatch route was identified in the inspected Tax DB/service/app files. | No Tax Books outbox consumer/dispatcher observed. | NOT APPLICABLE to the inspected assessment/workpaper workflows pending confirmation of whether any tax workflow should originate a journal command. |
| Treasury | `recordTransaction` wraps transaction row, balance projection and optional outbox event in `withTransaction`; statement matching/creation also couples match state and event creation in transactions. | `dispatchTreasuryOutbox` delegates to shared dispatcher; `onPosted` projects journal IDs and settlement status into Treasury records inside the acknowledgement update path. | PARTIALLY VERIFIED — transaction/outbox coupling and acknowledgement projection found; statement import, settlement and payment lifecycle coverage remains to map. |

### 9.3 Concrete source-to-issue reconciliation candidates

1. **Random/non-replay-stable producer keys remain visible in current source.** Investments buy/sell use `inv_buy_<tradeId>_<random>` / `inv_sell_<tradeId>_<random>`; Projects cost entries use `prj_cost_<projectId>_<entryId>_<random>`; Stock consumables use movement IDs plus random suffixes. These are generated after allocating a new business row, so an HTTP retry that creates another row will also create another key. This source observation needs reconciliation against closed #134 before any new issue is proposed; it is not yet a runtime reproduction.
2. **Payables adapter test coverage is explicitly incomplete.** #129's existing audit evidence says current P2P tests prove enqueue and a cross-module test proves one successful dispatch, but Payables-specific permanent rejection, correction/replay, timeout-after-commit and acknowledgement-projection scenarios were not found. Reuse #129 rather than creating a duplicate conformance-suite issue.
3. **Loan outbox trust boundary is separately tracked.** #248 records that public enqueue/dispatch endpoints accept operationally supplied event/payload and later sign delivery as trusted `entry.loan`; direct helper tests do not prove lower-privilege HTTP denial.
4. **Payroll has two distinct delivery models.** The acknowledgement outbox sends to Leasing; Books posting is a command flow with a durable local posting-operation intent and a remote Books commit. #131 owns the broader lifecycle, but its older source-to-test note refers to `src/models/operations/payroll.js`, whereas the current module app imports `apps/payroll/payroll-service.js`. Reconcile the issue's source references and verify the actual current flow, including crash after Books commit but before local completion.
5. **Leases has a direct ledger path.** The novated-lease model creates opening-balance journals through `ledger.createJournalEntry` and stores `opening_journal_entry_id` locally; the inspected function does not show a shared Books outbox. Verify whether the ledger and lease database are the same connection and how a journal committed before a failed local insert is recovered.
6. **Core webhook outbox and satellite Books outboxes are separate systems.** Keep their guarantees and test evidence distinct in every matrix row.

### 9.4 Candidate tests and existing ownership

- Shared dispatcher/recovery candidates: `test/integration/shared/shared-outbox-and-stock-dispatch.test.js`, `test/unit/shared/shared-outbox-recovery.test.js`, `test/integration/modules/leasing/outbox-recovery.test.js`.
- Module candidates: `test/integration/modules/assets/asset-disposal-outbox.test.js`, `test/integration/modules/loans/loan-outbox-reconciliation.test.js`, `test/integration/modules/treasury/treasury-outbox-forecast.test.js`, `test/integration/payroll/payroll-acknowledgement-dispatch.test.js`, `test/integration/payroll/payroll-posting-recovery.test.js`, `test/integration/modules/payables/p2p-matching.test.js`.
- Cross-module candidates: `test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js`, `layer3-commercial-payroll-stock-tax-integration.test.js`, `layer4-projects-investments-assets-integration.test.js`, `receivables-books-reconciliation-tenant.test.js`, `test/integration/books/ledger-event-idempotency-replay.test.js`.
- Existing issue ownership: #129 shared contract conformance; #131 Payroll lifecycle; #134 cross-module stable idempotency; #248 Loan outbox trust boundary. #183 is closed and owns Receivables posting-rule account-role validation, not delivery semantics.

No test files were executed and no CI workflow was run during this source map. Candidate test names are not proof of coverage. AC-02 remains IN PROGRESS pending a full producer/consumer registry, inspection of the candidate tests' assertions, and reconciliation of the key/Payroll/Leases/Loan gaps with existing work.

### 9.5 Candidate test assertion inspection (static only)

The following test files were opened and their named test cases inspected. This confirms that scenarios are present in test source; it does not establish that the tests pass on the current commit because none were executed.

| Test file | Scenarios explicitly named in source | Limits / missing evidence |
|---|---|---|
| `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` | Malformed payload and 4xx dead-lettering; exhausted attempts; expired Leasing leases; detached dispatch; exclusive claims; stale worker protection; malformed Books acknowledgements; reserved-header protection; aggregate ordering; timeout-after-commit replay preserving both Books IDs; destination-neutral adapter; retry-policy persistence and safe failure. | Shared-mechanism tests do not prove every module adapter invokes the shared mechanism correctly or that each producer's operation is atomically coupled to its outbox row. |
| `test/unit/shared/shared-outbox-recovery.test.js` | Recovery projection preserves distinct source outbox, Books event and journal IDs; pre-acknowledgement IDs remain null. | Pure projection tests only. |
| `test/integration/modules/leasing/outbox-recovery.test.js` | Timeout-after-commit and duplicate delivery; permanent rejection followed by rule fix and controlled replay; locked-period rejection and linked correction; expired lease reclaim; authoritative Books event ID; per-attempt request ID with stable idempotency key; malformed acknowledgement; stale-worker fencing. | Strong module lifecycle coverage by test definition; execution still required. |
| `test/integration/modules/loans/loan-outbox-reconciliation.test.js` | Interest event dispatch, owner-mismatch dead-letter, malformed payload, attempt cap, malformed success acknowledgement, concurrent worker fencing and per-facility order. | Named tests do not cover timeout-after-commit replay or public HTTP enqueue/dispatch authorization; #248 owns the latter. |
| `test/integration/payroll/payroll-acknowledgement-dispatch.test.js` | Signed scoped delivery, acknowledgement-only posted state, timeout-after-commit replay, lease reclaim, permanent rejection, immutable delivery/response evidence and exhausted-attempt recovery. | These are Payroll-to-Leasing acknowledgement tests, not Payroll-to-Books posting tests. |
| `test/integration/payroll/payroll-posting-recovery.test.js` | Resumes a persisted posting intent when Books committed but the response was lost. | One named scenario; does not establish the full statutory/pay-run workflow or all concurrent duplicate cases. #131 owns broader lifecycle. |
| `test/integration/modules/payables/p2p-matching.test.js` | Three-way PO/receipt matching, duplicate invoice blocking, segregation-of-duties payment-batch approvals, and persistence of both Books acknowledgement identities. | #129 records no Payables-specific permanent rejection, correction/replay, timeout-after-commit or full acknowledgement-projection test in the reviewed suite. |
| `test/integration/modules/treasury/treasury-outbox-forecast.test.js` | Posted-event dispatch, non-retryable dead-letter, atomic claim against concurrent dispatchers and stale-failure protection. | Does not by itself cover all Treasury statement settlement/replay workflows. |

The candidate inventory therefore has real shared and module-specific recovery coverage, but it is uneven. In particular, Leasing has the broadest explicitly named lifecycle matrix among the inspected modules; Loans and Payables have narrower module-specific cases; Payroll's acknowledgement path is better covered than its separate Books posting lifecycle.

### 9.6 AC-02 status and next source checks

AC-02 source and candidate-test mapping is now **VERIFIED as an audit map**. The following findings remain open for remediation/ownership reconciliation in later gates; their presence does not invalidate completion of the mapping gate:

1. Reconcile every outbox-producing route and operation against the API-wide idempotency requirement and #134's closed implementation, especially current Investments, Projects and Stock random-suffix keys, record-ID-derived Receivables/Payables keys, and the Payroll UUID fallback.
2. Confirm the exact Books command/transaction ownership and crash-recovery boundary for Payroll and the direct-ledger Novated Lease opening-balance flow; update #131's stale source references as part of issue reconciliation, not by assuming its prose is current.
3. Inspect the remaining module adapter and cross-module tests for Assets, Investments, Projects and Receivables; establish which test cases exercise producer atomicity, actual delivery, acknowledgement projection and recovery.
4. Reconcile the Loans HTTP outbox route to #248 and ensure helper-level tests are not counted as HTTP trust-boundary evidence.
5. Record which workflows are genuinely non-producers (e.g. Tax assessments/workpapers) and which direct-ledger paths are intentionally outside the outbox contract, with explicit rationale.

No implementation or new issue has been created from these candidate observations. Any new follow-up must wait until the existing issue ownership and current main-branch source have been reconciled.

### 9.7 Additional module-test inspection and CI evidence

Additional test files opened for AC-02:

- `test/integration/modules/assets/asset-disposal-outbox.test.js` explicitly tests event identity/payload and rollback when outbox insertion fails. This is useful producer-atomicity evidence for disposal, not proof of all Assets operations or delivery recovery.
- `test/integration/modules/investments/investments-stage1-mvp.test.js` and `test/integration/cross-module/investments-posting.test.js` cover FIFO/cost-basis conservation and posting outcomes. The inspected cases do not establish the Investments adapter's full timeout/rejection/replay lifecycle.
- `test/integration/modules/projects/projects-wbs-job-costing.test.js` and `job-costing-time-entry.test.js` cover costing/capitalisation and exact-value calculations. The inspected cases do not establish the Projects outbox's full delivery/recovery lifecycle.
- `test/integration/modules/receivables/receivables-module.test.js` includes atomic invoice/outbox creation, durable Books acknowledgement identity, concurrent dispatcher protection, ledger-scoped dispatch, dead-letter reservation release, acknowledgement-dependent credit/write-off effects, and audit/idempotency scenarios. `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js` adds tenant database/module identity tie-out.
- `test/integration/cross-module/layer3-commercial-payroll-stock-tax-integration.test.js` covers one integrated Payables/Payroll/Stock/Tax scenario; it is not a substitute for each adapter's rejection and recovery tests.

**CI evidence:** workflow run [#51926024250](https://github.com/chrissherlock/entry/actions/runs/51926024250) completed successfully on source commit `c9b058286e4ba305fc0f1851764d785109deeb3f`. The four Node.js test-suite shards all succeeded; the accounting correctness, compatibility contract and ERP tenant identity gates also succeeded, as did the browser acceptance and remaining CI jobs. The later commits in this audit sequence (`ab180c0` and `04c9e80`) changed only audit documentation, not application/test source. This CI run is evidence for the source tree at `c9b0582`; it is not proof that every candidate test independently covers every invariant.

**AC-02 completion boundary:** The producer/consumer inventory, local transaction coupling, shared dispatch lifecycle, separate direct-ledger and webhook paths, module-specific recovery behaviour, candidate tests, known gaps and existing issue ownership have been mapped. The gate is VERIFIED as a mapping/evidence-inventory deliverable. The matrix continues to mark individual control effectiveness as PARTIALLY VERIFIED, NOT TESTED or NOT YET AUDITED where the source/test evidence does not establish the invariant.

## 10. Tenant, book, entity and ledger isolation map (AC-03 in progress)

### 10.1 Positive patterns and established ownership

- **Receivables** consistently carries `ledger_id` through customer, invoice, receipt, application, credit/adjustment, audit and outbox queries. Examples include `getCustomer(ledgerId, customerId)`, invoice source checks using `WHERE ledger_id = ? AND id = ?`, receipt ownership checks and ledger-scoped outbox dispatch. Its integration tests explicitly cover customer/ancestor isolation, ledger ownership and dispatch scoped to the authorised ledger.
- **Payroll** resolves an active ledger and scopes calculation batches and posting operations by `ledger_id`; the calculated-batch posting path checks the batch against the active ledger before processing. Some child-row lookups use batch ID after that parent ownership check; retain this parent-to-child trust chain in the test map. #617 remains the broader authoritative ledger/entity/currency contract.
- **Stock's core inventory service** resolves an active ledger and lists/finds inventory items from `inventory_items WHERE ledger_id = ?`; the API resolves the active ledger from request context and passes it into the service. This is stronger than the separate consumables submodule.
- **Novated Lease profile operations** have `assertProfileScope` checks for entity and ledger, and the legacy `createNovatedLease` model's `getPackagingAccount` path resolves by ledger ID. The satellite app derives the ledger from `getLedgerId(req)` and passes a read-only ledger adapter.
- **Payables** has explicit ledger checks in payment-batch item/submit/approve/void operations, but its supplier/PO/receipt/invoice relationship gaps are separately tracked in #934.

### 10.2 Candidate ownership gaps requiring adversarial verification

The following are source-grounded risk candidates, not yet runtime reproductions. Several module databases are per ERP system, but their schemas explicitly support multiple `book_id`, `entity_id` or `ledger_id` values; system isolation alone does not prove object-level book/ledger isolation.

| Module / boundary | Source observation | Risk to verify | Existing ownership / test evidence |
|---|---|---|---|
| Assets | `apps/assets/db.js` stores `fixed_assets.book_id`; `apps/assets/service.js:getAsset(id)` selects by `id` only. Depreciation/disposal re-read and update by asset ID; `apps/assets/app.js` passes request body directly to `capitalizeAsset` and does not inject a trusted book ID in the inspected route. | A caller with module access may select or mutate an asset from another book in the same system DB, or supply a different book ID on creation. Verify list filtering and authoritative book derivation. | No specific cross-book asset test found in the inspected candidates; asset outbox rollback test is not an ownership test. |
| Investments | `investment_securities`, `investment_trades` and lots carry `book_id`. `recordBuyTrade` / `recordSellTrade` look up the security using `WHERE id = ?` without comparing its `book_id` to the request's `bookId`; app passes the request body to the service. | A trade may reference a security owned by a different book while writing the trade/lot under the caller-supplied book. Verify sell-lot scoping and list/get endpoints as well. | #933 is FIFO concurrency, not book ownership. No cross-book trade negative test was identified in the inspected candidate files. |
| Projects | `projects.book_id` exists. `getProject(id)` and `getWbsElement(id)` load by ID only; cost recording validates that WBS belongs to the selected project but has no active book parameter. Project creation accepts `bookId`; app passes request body to create routes. | A project/WBS ID may be operated on without binding it to the authenticated active book. Verify route context, project list filtering and cost/WBS relationship constraints. | Existing project tests focus on costing, capitalization and EVM/POC, not cross-book denial. |
| Treasury | `treasury_accounts.book_id` exists. `getAccount(accountId)` loads by ID only; `listAccounts` applies a book filter only when supplied. The accounts GET route passes caller-controlled `req.query.bookId`; transaction and statement operations resolve account IDs through `getAccount`. Account creation uses the system slug as book ID, which is a different authority source and needs a documented mapping. | Caller-selected book filters and ID-only account operations may bypass active-book scoping. Verify all account/statement/reconciliation/payment routes derive book identity from trusted context and enforce same-book relationships. | `treasury-app-context.test.js` exists, but its assertions were not inspected in detail; current Treasury tests primarily cover balances, reconciliation and outbox. |
| Stock consumables | `stock_consumable_items.book_id` exists, but `createConsumablesService.getItem(id)` and purchase/consume paths load/update by item ID only. The API passes `req.body` into item creation and accepts `req.query.bookId` for alerts. In contrast, core `inventory_items` are filtered by active `ledger_id`. | Consumables may not enforce the same book boundary as core inventory; verify caller cannot create/select/consume another book's consumable and batch. | Warehouse and consumables tests cover workflows/valuation, but no cross-book consumables negative test was identified in the inspected names. |
| Loans — corporate debt | `loan_master_facilities` stores `entity_id` and `ledger_id`; `getMasterFacility(id)` loads by ID only. Corporate facility/tranche routes call `createCorporateLoanService` without passing active ledger/entity context; the master-facility GET and mutations are authenticated but do not visibly compare the record's ledger/entity with the active context. The older `loan_facilities` API does resolve an active ledger. | Corporate-debt routes may bypass the ledger scoping applied to the older loan-audit service. Verify every route and service operation against active entity/ledger context. | #248 is outbox trust, not corporate facility ownership. #133 covers cross-module object-level authorization generally; no dedicated corporate facility cross-ledger test was found in the inspected candidate set. |
| Tax | `tax_periods.book_id` exists. `createTaxPeriod` accepts `bookId` from input; `getTaxPeriod` and `setTaxPeriodStatus` use the period ID without a book predicate; the period list route returns all periods in the module DB. Assessment rows also carry `book_id`. | A caller may choose a book ID on create or read/change another book's period by ID. Verify trusted book context, period/assessment ownership and cross-book foreign-key relationships. | Existing tax tests focus on assessment evidence, calculations and workpapers; no cross-book period access test was identified in inspected names. |
| Leasing | `lease_contracts` stores `entity_id` and `ledger_id`. `listContracts` supports entity/ledger filters, but the HTTP route passes `req.query.entityId` and `req.query.ledgerId` directly; `getContract` / `updateContract` use ID-only lookup/update. Contract creation allows body `entityId` / `ledgerId` to override header/context values. Some enterprise profile operations have explicit RBAC/scope checks, but the base contract routes do not visibly apply them. | Base contract CRUD may allow caller-selected entity/ledger or ID-only access across books in the same system DB. Verify exact actor-to-entity/ledger authority and all nested record routes. | Existing Leasing RBAC and outbox tests cover selected roles/lifecycle; no comprehensive cross-entity/ledger contract CRUD matrix was found in inspected candidates. |
| Payables | Supplier, PO, receipt and invoice records store book/ledger identity with independent relationships. Service creation/matching paths use caller-provided book IDs and ID-only PO lookup. | Existing concrete supplier/PO/receipt/invoice cross-owner mismatch. | Already tracked by #934; do not duplicate. |
| Leases | Satellite app resolves system slug for its DB and uses trusted `getLedgerId(req)` for account/lease operations; model account lookup is ledger-scoped. | Confirm account/lease child queries preserve the ledger predicate throughout; no concrete mismatch established in this pass. | Structural/source evidence positive; no new issue proposed. |
| Receivables | Main service consistently predicates financial records by ledger ID and checks source invoice/customer/receipt ownership before cross-record operations. | Continue verifying every query and background/worker path, but current evidence is materially stronger than the other candidates. | Existing extensive ledger-scoping, customer hierarchy and dispatch-scope tests. |
| Payroll | Calculation batches/posting operations are ledger-scoped; entity/currency authority remains separately unresolved. | Verify request entity and ledger tuple cannot diverge and that all payroll child rows are reached only through a validated parent. | #617 owns authoritative Payroll ledger/entity/currency identity. |

### 10.3 Shared issue boundaries and duplicate control

- [#133](https://github.com/chrissherlock/entry/issues/133) is the existing cross-module capability/object-level authorization matrix. Its scope explicitly includes tenant, book, ledger, account and operational-record negative tests. Reuse it for route/capability policy and do not create a duplicate general authorization issue.
- [#635](https://github.com/chrissherlock/entry/issues/635) is specifically Core party/evidence exact-book authorization; it does not itself close satellite-module data scoping gaps.
- [#617](https://github.com/chrissherlock/entry/issues/617) owns Payroll ledger/entity/currency identity.
- [#934](https://github.com/chrissherlock/entry/issues/934) owns Payables supplier/PO/receipt/invoice relationship ownership.
- #796/#935 remains the audit/evidence owner. Do not implement or create satellite remediation issues until AC-07 duplicate/ownership reconciliation.

### 10.4 AC-03 status and required follow-up

AC-03 is **IN PROGRESS**. The first pass has identified positive patterns and multiple source-level candidate bypasses. Before marking the gate verified:

1. Trace each candidate from authenticated request context through route arguments and service lookup to DB predicates/constraints.
2. Confirm whether each module DB can contain multiple books/entities/ledgers concurrently and how the active book is authoritatively derived.
3. Inspect direct SQL, joins, nested child lookups, outbox recovery endpoints, reports and background workers for the same scope.
4. Inspect existing negative tests and add no implementation in this audit. Record exact test files and evidence states.
5. Reconcile candidate work with #133, #617, #635, #934 and any newly discovered existing issues.

No cross-book/ledger runtime attack or negative test was executed in this pass. Do not treat the source patterns as a reproduced exploit until the route/context preconditions are tested.

### 10.5 Ownership test-source inspection

The following test files were opened to determine whether existing tests actually assert book/entity/ledger boundaries:

- `test/integration/modules/receivables/receivables-module.test.js` contains explicit ledger ownership, customer isolation, authorized-ledger outbox dispatch and ledger-scoped credit-exception review tests. This is positive evidence for Receivables.
- `test/integration/cross-module/receivables-books-reconciliation-tenant.test.js` verifies tenant-specific Receivables database/module-GUID resolution. It is a tenant-resolution test, not proof of every book-level predicate.
- `test/integration/accounting/account-access-tier-scoping.test.js` covers Books chart-of-account access tiers and journal masking. It does not establish satellite record ownership.
- `test/integration/modules/treasury/treasury-app-context.test.js` covers service-token actor attribution on statement routes; its named test does not establish cross-book account isolation.
- `test/integration/modules/stock/multi-location-warehouse-workflow.test.js` covers warehouse/UOM/transfer/landed-cost workflow, not book-scope denial.
- `test/integration/modules/loans/loan-audit-service.test.js` covers facility/schedule persistence and reconciliation; its named test does not establish cross-ledger corporate-facility denial.
- `test/integration/modules/tax/employee-vehicle-tax-assessments.test.js` covers assessment evidence and independent approval, not cross-book tax-period isolation.
- `test/integration/modules/projects/projects-wbs-job-costing.test.js` covers capitalization and costing calculations, not cross-book project/WBS access.
- `test/integration/modules/investments/investments-stage1-mvp.test.js` covers FIFO and value conservation, not cross-book security/trade ownership.
- `test/integration/modules/assets/assets-register-depreciation.test.js` covers depreciation/disposal calculations, not cross-book asset access.
- `test/integration/modules/leasing/employee-vehicle-payroll-events.test.js` covers signed, immutable and scoped payroll acknowledgements; it does not prove every base contract CRUD route is entity/ledger scoped.
- `test/integration/modules/payables/p2p-matching.test.js` covers three-way matching, duplicate invoice blocking, SoD approvals and Books acknowledgement provenance; it does not close the cross-owner relationship issue #934.

This confirms a material test-coverage asymmetry: Receivables has explicit ledger-scoping tests, and selected shared identity/acknowledgement paths have scoped tests, while the candidate satellite book/entity/ledger gaps above are not covered by the inspected module test names.

### 10.6 AC-03 completion conclusion

AC-03 is complete as a **source and test-coverage map**. The map traces the ownership-bearing schema dimensions, representative route argument sources, service lookups/mutations, positive scoping patterns, ID-only access paths and existing test evidence across all 12 financial modules. It identifies concrete candidates for follow-up while preserving uncertainty where a two-book runtime reproduction has not been performed.

AC-03 VERIFIED does not mean the candidate gaps are fixed or that an exploit has been reproduced. Those findings remain open, explicitly unverified and assigned for duplicate/ownership reconciliation in AC-07. The successful full CI run recorded under AC-02 is the available suite-level execution evidence; no targeted cross-book negative test was added or run by this audit.

## 11. Monetary and quantity conservation map (AC-04 in progress)

### 11.1 Shared accounting arithmetic and precision boundary

- `src/models/ledger/accounting-integrity.js:12–58` enforces positive, one-sided debit/credit lines, safe-integer cents, safe aggregate totals and equal debits/credits at the service boundary. `accounting-integrity.js:103–180` provides detective entry/trial-balance/accounting-equation checks.
- `src/models/ledger/money.js:30–116` resolves currency minor units, parses decimal strings into scaled BigInt, rejects excess decimal places and rejects results outside JavaScript safe-integer bounds. Its current supported numeric minor-unit set is explicitly `[0, 2, 3]`; this remains within the wider unresolved normative model in #126, which also calls out legacy two-decimal assumptions and inconsistent module scales.
- The detective integrity scan is not a substitute for preventive posting constraints; Books persistence-level journal balance/ledger ownership remains assigned to #924 and validated posting-path work #927.

### 11.2 Module conservation map

| Module / workflow | Invariant and source evidence | Existing test evidence | Current assessment / issue ownership |
|---|---|---|---|
| Books | Journal line amounts are non-negative safe integer cents, each line is one-sided and aggregate debits equal credits (`src/models/ledger/accounting-integrity.js:12–58`). Currency-aware money parser uses BigInt (`src/models/ledger/money.js:30–116`). | `test/unit/books/accounting-integrity-primitives.test.js`; `test/integration/books/accounting-correctness-suite.test.js`. | PARTIALLY VERIFIED at service layer; DB-level enforcement and deletion history remain #924/#927. Global currency precision remains #126. |
| Assets | Straight-line and diminishing-value depreciation use BigInt half-up division and cap at remaining depreciable amount (`apps/assets/service.js:118–169)); disposal gain/loss is proceeds less net book value. | `test/integration/modules/assets/assets-register-depreciation.test.js` has straight-line/diminishing value and independent rounding vectors. | PARTIALLY VERIFIED. Same-period repeat/idempotency is an existing #247 owner; current `asset_depreciation_runs` schema has no unique `(asset_id, period_date)` constraint and `runMonthlyDepreciation` inserts a new row each call. Do not duplicate #247. |
| Investments | `src/models/investments/precision-boundary.js:27–180` parses 8dp units/6dp prices and FX using BigInt, converts once to functional-currency cents, and uses largest-remainder allocation to conserve proceeds. `apps/investments/service.js:218–255` allocates FIFO cost basis/proceeds. | `test/unit/modules/investments/investment-precision-boundary.test.js`; `test/integration/modules/investments/investments-stage1-mvp.test.js`; `test/integration/cross-module/investments-posting.test.js`. | PARTIALLY VERIFIED for arithmetic vectors; #933 owns concurrent lot consumption. #126 owns global currency/precision consistency. |
| Leases / Leasing | `apps/leasing/accounting-engine.js:284–350` calculates present values and AASB 16 measurement with JS Number/`Math.pow` and rounds to integer cents at function boundaries. `apps/leasing/novated-lease-engine.js:54–57` uses `Math.round((num + Number.EPSILON) * 100) / 100` for decimal-dollar schedule/pool calculations. | `test/unit/modules/leasing/leasing-accounting.test.js` includes Day-1 balanced journal and schedule conservation to $0.00; `novated-lease-engine.test.js` covers overlapping schedules and pool reconciliation. | PARTIALLY VERIFIED. The two engines use distinct decimal-dollar and integer-cent conventions; document which outputs are estimates versus posting amounts and reconcile under #126. |
| Loans | `apps/loans/interest-engine.js:171–208` uses BigInt micro-cent daily accrual with explicit statement/daily-subcent/daily-cent rounding modes. The separate `apps/loans/corporate-debt-service.js:85–137` amortization schedule uses Number/Math.pow and per-period `Math.round`; syndicate split uses BigInt largest remainder (`:58–80`). | `test/unit/modules/loans/loan-interest-audit-engine.test.js` tests micro-cent daily accrual, offsets, redraw buffer and statement variance. | PARTIALLY VERIFIED. Exact daily engine is tested; corporate-debt amortization/EIR schedule lacks an equivalent named conservation test in the inspected file. #126 owns cross-module precision policy. |
| Payables | Invoice capture requires integer-cent subtotal/tax, validates tax treatment and computes total as subtotal + tax (`apps/payables/service.js:193–231`). PO variance and three-way receipt sum are calculated from persisted cents (`:239–255`). Payment batch total is derived from immutable items and must equal the full invoice allocation (`:497–560`). | `test/integration/modules/payables/p2p-matching.test.js` tests three-way matching, duplicate invoice blocking, payment-batch SoD and Books acknowledgement IDs. | PARTIALLY VERIFIED. Supplier/PO/receipt relationship scope affects the validity of the receipt sum and is #934. Payment settlement beyond the batch state is #229. |
| Payroll | `apps/payroll/gross-to-net.js:74–218` computes statutory deductions, super, leave and journal synthesis using integer cents/BigInt rates; it calculates debit and credit totals from the synthesized lines. | `test/unit/modules/payroll/payroll-gross-to-net.test.js` tests ATO PAYG rounding, SG, garnishment priority, balanced lines and independent exact-cent vectors. | PARTIALLY VERIFIED for calculation vectors. The control-balance/obligation-to-settlement proof is not supplied by gross-to-net; #613/#615 own genuine Payroll reconciliation and obligation evidence. |
| Projects | `apps/projects/job-costing.js:77–82` converts fractional hours to integer micro-hours and uses BigInt for cost/bill calculations. Project cost entries are persisted as positive integer cents (`apps/projects/service.js:180–241`). | `test/integration/modules/projects/job-costing-time-entry.test.js`; `projects-wbs-job-costing.test.js`. | PARTIALLY VERIFIED for time/cost calculation vectors; no complete cross-module CIP/WIP/Books roll-forward test was found in the inspected candidate files. #126 applies to monetary boundaries. |
| Receivables | `apps/receivables/service.js:52–97` requires safe integer cents and uses BigInt for quantity-milli × unit-price line totals with explicit rounding/overflow checks. Invoice, credit, receipt and application flows preserve balances and use Books acknowledgement before reducing some open balances. | `test/integration/modules/receivables/receivables-module.test.js` has extensive invoice, tax, credit reservation, application, write-off, historical aging and control reconciliation scenarios. | PARTIALLY VERIFIED with broad domain coverage. Continue to confirm every aggregate remains within safe integer bounds and the source data is complete. |
| Stock | `apps/stock/inventory-service.js:170–203` uses JS Number quantities and value/weighted-average calculations; FIFO layers are JSON numeric quantities. Sale uses an epsilon tolerance (`:235–278`) and rounds per-layer COGS. The separate warehouse engine uses integer base UOM quantities and BigInt largest-remainder landed-cost allocation (`apps/stock/warehouse-engine.js:249–304`). | `test/integration/modules/stock/stock-valuation-vectors.test.js`, `warehouse-landed-cost.test.js`, `multi-location-warehouse-workflow.test.js`. | PARTIALLY VERIFIED. Core inventory fractional quantity and rounding policy differs from warehouse integer-UOM policy; define allowed quantity scales and test long sequences, partial FIFO depletion and round-trip reconciliation. |
| Tax | `apps/tax/service.js:39–98` allocates loan interest using BigInt proportional apportionment and explicit unclassified remainder; GST/FBT assessments enforce integer-cent bounds and evidence-based limits. | `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`; `test/integration/modules/tax/employee-vehicle-tax-assessments.test.js`. | PARTIALLY VERIFIED for calculation vectors and GST allocation; broader tax return aggregation and cross-period reconciliation remain to map. |
| Treasury | `apps/treasury/service.js:126–185` recomputes ledger/cleared/float and daily balances by summing SQLite integer cents into JS Number without an explicit safe-integer aggregate check. Statement CSV import does check safe-integer amounts, sign/type and currency (`:314–332`). | `test/integration/modules/treasury/treasury-balances.test.js`; `statement-import-reconciliation.test.js`; `treasury-outbox-forecast.test.js`. | PARTIALLY VERIFIED. Statement input has useful checks; aggregate overflow and long-running daily-balance conservation need explicit bounds/property tests. |

### 11.3 Cross-module conservation observations

1. **Precision is not one uniform model yet.** Books `money.js` has a currency-aware BigInt boundary; Investments has its own 8dp/6dp operational precision; Loans daily interest uses micro-cents; Leasing/Novated Lease uses decimal-dollar floating point; Stock core inventory uses Number quantities and epsilon comparisons. These differences need to be classified as intentional domain precision versus inconsistent posting-boundary rules under #126.
2. **Exact calculation does not guarantee lifecycle conservation.** Investments' arithmetic allocation vectors do not prevent concurrent stale FIFO consumption (#933). Assets' exact depreciation formula does not prevent repeated same-period depreciation (#247). Payables' exact integer-cent matching does not ensure receipt evidence belongs to the same supplier/book (#934).
3. **Payroll arithmetic is not Payroll reconciliation.** Gross-to-net can synthesize balanced journal lines, but genuine control balances require role-level obligations linked to Books journal lines and settlement evidence (#613/#615).
4. **Stock has two quantity models.** Core inventory persists REAL quantities and JSON FIFO layers; warehouse operations use integer base UOM quantities. Their conversion, transfer and valuation boundaries need an explicit conservation contract.
5. **Treasury aggregate arithmetic has a potential numeric ceiling.** Individual CSV rows are safe-integer checked, but accumulated account/daily totals are Number sums without a matching overflow guard in the inspected recomputation path.
6. **Outbox acknowledgement is not a conservation proof.** A posted Books journal ID confirms a posting response; it does not alone prove that source quantities, tax allocations, subledger totals and all reversals reconcile.

### 11.4 Existing issue ownership and duplicate control

- [#126](https://github.com/chrissherlock/entry/issues/126) — normative currency-aware fixed-point precision model across all modules.
- [#247](https://github.com/chrissherlock/entry/issues/247) — Assets monthly depreciation idempotency.
- [#70](https://github.com/chrissherlock/entry/issues/70) — closed Investments precision-boundary planning; current implementation/test vectors are still relevant evidence, but #126 owns the global precision standard.
- [#933](https://github.com/chrissherlock/entry/issues/933) — Investments FIFO concurrency.
- [#934](https://github.com/chrissherlock/entry/issues/934) — Payables supplier/PO/receipt ownership.
- [#924](https://github.com/chrissherlock/entry/issues/924) and [#927](https://github.com/chrissherlock/entry/issues/927) — Books journal integrity and validated posting path.
- [#613](https://github.com/chrissherlock/entry/issues/613) and [#615](https://github.com/chrissherlock/entry/issues/615) — Payroll control-balance reconciliation and durable obligation/settlement evidence.
- [#229](https://github.com/chrissherlock/entry/issues/229) — Payables payment and settlement lifecycle.

### 11.5 AC-04 status and remaining work

AC-04 source/test mapping is complete. The following residual workflow checks remain assigned to the later assurance/gap-reconciliation work; they are not silently treated as verified controls:

1. Trace each module's principal financial/quantity total from source inputs through persisted subledger records, Books postings and reconciliation projections.
2. Inspect the full tests for property vectors, zero/large/negative/partial cases, residual handling, rounding order and multi-step sequence conservation; identify missing tests without adding them in this audit.
3. Check aggregate safe-integer bounds and any Number/BigInt/SQLite conversion boundary.
4. Separate quantity-scale conservation from monetary-cent conservation, especially Stock, Investments and project time costing.
5. Reconcile all findings with #126, #247, #613, #615, #924, #927, #933 and #934 before proposing new work.

The successful CI run from AC-02 is suite-level evidence for source commit `c9b0582`; no targeted property/sequence test was separately run during AC-04 source mapping. Do not claim that each invariant is verified solely because the suite passed.

### 9.8 Stock core inventory: separate Books and module database transactions

A further direct-ledger path was confirmed in the Stock application:

- **Historical source finding (before PR #1199):** `apps/stock/app.js:getStockContext` created and cached `stockDb`, separately resolved the Books `sourceEntryDb` and `entryLedger`, and passed those Books handles to `createInventory`. Purchase, sale and count invoked `ledger.createJournalEntry(...)` while separately updating Stock persistence. The two database commits were independent, creating the orphan-journal failure window described above. The old service also queried Books account metadata through `findActiveAccount(entryDb, ...)`.
- **Current main implementation (merged PR #1199):** `createInventory` receives no Books service or Books DB handle. Each core operation commits the Stock movement/value projection, initiating-principal provenance and immutable ledger-scoped `stock_inventory_outbox` intent in one Stock transaction. `apps/stock/app.js` dispatches signed events to Books `POST /api/v1/ledger-events`; Books verifies provenance, stores initiating and dispatcher actors separately, validates accounts and constructs journals. The legacy Books DB handle remains only for the bounded first-open migration path, not normal Stock request handling.
- Consumables remain on their separate `stock_outbox` and event family; they are not the core perpetual-inventory recovery mechanism.
- Dedicated Stock outbox tests now cover purchase retry after an uncertain acknowledgement, conflicting command idempotency keys, outbox-insert rollback, ledger-scoped dispatch and physical-count shrinkage/overage command replay. The satellite-app migration integration test also exercises the Books API posting path. Full CI and the remaining fault-injection/reconciliation matrix are still required.

This was a static transaction-boundary finding, not a runtime fault-injection reproduction. PR #1199 merged the replacement into main and its 22-job CI plus real-HTTP provenance/replay tests passed. #1110 retains AC-04.1 acceptance for correction/reversal disposition and full control-balance reconciliation.

### 11.6 Source-level precision and conservation residuals

The following residuals are recorded for AC-07 reconciliation, not treated as independently authorised implementation work:

- **Safe-integer boundary inconsistency:** Books money parsing and Receivables line calculation explicitly reject values outside safe integer bounds. Several other paths use `Math.round(Number(...))` without an equivalent local safe-integer check before persistence or BigInt conversion, including Assets creation (`apps/assets/service.js:64–66`), Projects cost entry (`apps/projects/service.js:180`), Treasury transaction amount (`apps/treasury/service.js:211`), corporate Loan principal/fee (`apps/loans/corporate-debt-service.js:292–295`), Payables PO/receipt amounts (`apps/payables/service.js:123–124,169`) and Tax loan-interest apportionment inputs (`apps/tax/service.js:43,52`). The normative model and cross-module remediation owner is #126.
- **Stock value/quantity boundary:** core inventory multiplies JS Number quantity by integer-cent unit cost, rounds per operation/layer and uses a 1e-9 comparison tolerance. This requires a documented quantity scale and sequence-conservation property tests, not just single-vector tests.
- **Treasury aggregate boundary:** each imported row is safe-integer checked, but `recomputeAccountBalances` accumulates account and daily balances using Number without checking each intermediate sum against `Number.MAX_SAFE_INTEGER`.
- **Corporate Loans schedule boundary:** daily interest engine has BigInt micro-cent calculations, but the separate corporate debt amortization schedule and effective-interest-rate solver use floating-point Number/`Math.pow`. No equivalent schedule-level conservation test was found in the inspected loan interest test file.
- **Leasing schedule boundary:** AASB 16 PV/interest calculations use floating-point Number and round to cents at defined function steps; Novated Lease pool/tax calculations use decimal-dollar rounding. The accounting/posting boundary and rounding schedule must be explicit under #126.
- **Assets period uniqueness:** exact arithmetic does not prevent repeat depreciation for the same asset/period; #247 already owns this idempotency defect.
- **Payroll evidence boundary:** `gross-to-net` returns a balanced flag; `payroll-service.js` independently revalidates each worker's synthesis and safe-integer line amounts before posting. This is calculation/posting validation, not durable obligation-to-settlement reconciliation (#613/#615).

### 11.7 AC-04 completion conclusion

AC-04 is complete as a **source and test-coverage map**. It records the monetary/quantity invariant categories, representative formulas and authoritative records, precision/rounding boundaries, module test evidence, existing issue ownership and residual gaps across all 12 modules. It distinguishes exact arithmetic from lifecycle conservation and records workflows whose reconciliation evidence is not yet established.

AC-04 VERIFIED does not certify that every amount/quantity is correct or that all residuals are fixed. Candidate gaps remain PARTIALLY VERIFIED, NOT TESTED or NOT YET AUDITED and proceed to AC-07 reconciliation. The available suite-level CI evidence is the successful run recorded under AC-02 on source commit `c9b0582`; no targeted property/sequence test was separately run during this gate.

## 12. Lifecycle, concurrency and recovery map (AC-05 in progress)

### 12.1 Lifecycle and state-transition controls

| Module / workflow | State and enforcement observed | Residual risk / coverage |
|---|---|---|
| Books | Posted journal immutability and reversal constraints are enforced in application and SQLite triggers; #924 records missing delete protection and same-ledger persistence constraints. | DB deletion and direct-SQL bypass protection remain #924/#927. |
| Assets | Depreciation/disposal require asset status ACTIVE; disposal writes DISPOSED. However, asset is read before entering the transaction and the update is by ID without a conditional prior-status predicate. Period depreciation inserts a new run each call. | Concurrent disposal/depreciation and repeated-period execution remain candidates; #247 owns same-period depreciation idempotency. No compare-and-set or unique (asset_id, period_date) observed. |
| Investments | FIFO sale consumes OPEN tax lots and closes a lot when remaining units reach zero. The lot snapshot and FIFO allocations are read/calculated before the write transaction. | Concurrent stale lot consumption is #933. Transaction entry after stale reads does not serialize the original calculation. |
| Leases | Legacy novated-lease records and lease_ledger_events persist operational state and settlement/termination evidence. | No unified lifecycle transition map or shared Books outbox state machine was identified in the satellite app; opening-balance posting is guarded by an optional ledger writer that the app's read-only adapter does not implement. Further lifecycle/authority review remains open. |
| Leasing | HTTP event route maps a small set of event types to statuses, but passes unknown event types with nextStatus=null. transitionAndEmitEvent loads the contract before transaction, then updates status by ID without checking an allowed prior→next transition or affected-row count. Event and status update are locally atomic. | Local atomicity is positive, but transition validity and concurrent event ordering are not fully enforced by this service function. Reversal route checks reversedByOutboxId before creating a new event; concurrent duplicate reversal needs a conditional reservation/unique constraint test. |
| Loans | Drawdown and repayment are transactional; repayment checks ACTIVE status and rejects principal above outstanding balance, then moves tranche to REPAID at zero. Modification versions supersede future schedule rows and retain history. | Corporate facility/tranche authorization and ledger ownership are mapped under AC-03. Test concurrency around competing repayments and modifications; no exact concurrent repayment test was identified in the inspected suite. |
| Payables | Payment batch transitions use transactional conditional status updates: DRAFT→PENDING_APPROVAL→APPROVED, with actor separation, full-invoice allocation checks and controlled void before Treasury hand-off. | captureAndMatchInvoice computes PO variance and three-way receipt total before its write transaction. Receipt evidence is summed by PO without reservation/consumption by an invoice, so concurrent or sequential invoices may reuse the same receipt total. #934 owns supplier/PO/receipt relationship validation; #229 owns the downstream settlement lifecycle. |
| Payroll | validatePayRunTransition defines CALCULATED→DRAFT/PENDING_APPROVAL, PENDING_APPROVAL→DRAFT/LOCKED, LOCKED→POSTED, POSTED→REVERSED; LOCKED requires SoD and statutory/bank compliance. Calculation batches are immutable and posting operations persist PENDING_BOOKS before the Books command, then COMPLETED after response. | This is a positive state/recovery pattern. #131 owns the wider Payroll statutory/posting lifecycle; #613/#615 own durable obligations and settlement reconciliation. |
| Projects | Capitalization gate records CAPEX approval and cost treatment; abnormal rework is immediately expensed. Cost entries are inserted transactionally with outbox. | The inspected cost-entry path does not visibly enforce a project/WBS closed-period or terminal project-state restriction; trace project status/period policy and test it. |
| Receivables | Invoice, credit memo, adjustment, cash application, write-off and bad-debt states are tied to Books acknowledgement; pending credits/applications reserve invoice/receipt balances; dead-lettered applications release reservations. Concurrent exception execution serializes competing worker connections. | Strong state/reservation coverage in the inspected test suite; continue verifying all lifecycle operations and reversals. |
| Stock | Warehouse transfer is represented as IN_TRANSIT then RECEIVED; receive runs in a transaction and rejects any state other than IN_TRANSIT. Negative source stock is checked before dispatch. | dispatchTransfer reads source quantity and validates sufficiency before entering withTransaction; the subsequent decrement has no qty_base >= requested predicate or affected-row check. Concurrent transfers can both pass the stale check and overdraw. No two-connection transfer race test was found. Core inventory/Books split-transaction recovery is recorded in §9.8. |
| Tax | Loan-interest ingestion rejects LOCKED periods; GST/FBT assessments require evidence, immutable decisions and independent approver. | setTaxPeriodStatus accepts OPEN/REVIEW/LODGED/LOCKED and updates by period ID without a transition graph or guard against LOCKED→OPEN/REVIEW. The HTTP status route is authenticated but no separate approval/period-reopen workflow was observed. No locked-period re-open negative test was found in the inspected tax tests. |
| Treasury | Statement evidence and reconciliation decisions are append-only. Unmatch is blocked after a journal/outbox effect or completed reconciliation; completion requires all lines matched/excluded and uses conditional OPEN→COMPLETED update. Payments derive maker/checker identity from server context. | Positive controls and test evidence are substantial. Recheck concurrent unmatch/complete and payment approval/release races; no targeted two-connection test was found for every route. |

### 12.2 Concurrency and failure-recovery candidates

1. Assets repeat/concurrent depreciation and disposal: asset state is loaded before the transaction; run uniqueness is absent. #247 already owns same-period depreciation idempotency.
2. Investments FIFO stale reads: already assigned to #933.
3. Payables three-way match reuse/staleness: matching totals are calculated before invoice transaction; receipts are not visibly reserved against a matched invoice. #934 owns relationship correctness; check its acceptance criteria before deciding whether this is included or requires a distinct child.
4. Stock warehouse transfer race: source balance is checked before transaction, then decremented without a conditional sufficient-quantity predicate. Two independent dispatchers can plausibly overdraw the same source location. No runtime race reproduction was performed.
5. Stock core inventory/Books atomicity: see §9.8; Stock DB transaction and Books journal transaction are separate, without an outbox/saga recovery record in the inspected core inventory service.
6. Tax period reopening: a locked period is protected from loan-interest overwrite, but the status setter itself permits status changes back to OPEN/REVIEW. Confirm intended correction policy and route authority.
7. Leasing transition/reversal races: contract status transition is not guarded by an explicit transition graph in the service; duplicate reversal reservation is checked before the write. Confirm allowed transitions and concurrent duplicate reversal behaviour.
8. Payroll uncertain Books outcome: durable PENDING_BOOKS operation and idempotent command retry have a recovery test; confirm all legacy and calculated-batch paths converge on this model.
9. Loans repayment/modification races: business logic is inside SQLite transactions, but test independent connections for competing repayments, schedule changes and fee accrual.
10. Treasury statement/reconciliation races: several state changes use conditional updates and transactions; inspect and test concurrent complete/unmatch/settle attempts as a full state-machine matrix.

### 12.3 Existing test evidence and limitations

- Assets: assets-register-depreciation.test.js covers straight-line/diminishing-value and disposal arithmetic; it does not assert same-period idempotency or concurrent disposal. #247 owns the former.
- Investments: FIFO and precision tests cover sequential multi-lot arithmetic; #933 acceptance adds two-connection concurrency evidence.
- Leasing: outbox-recovery.test.js covers timeout/replay, permanent rejection, correction, locked-period rejection and lease fencing; employee-vehicle-payroll-events.test.js covers signed scoped acknowledgements. These do not prove the base contract status graph or duplicate reversal race.
- Loans: loan-audit-service.test.js, loan-interest-audit-engine.test.js and loan-outbox-reconciliation.test.js cover schedules, accrual, dispatch and worker fencing; no competing repayment race test was identified.
- Payables: p2p-matching.test.js covers three-way matching, duplicate invoice blocking and payment-batch SoD. It does not prove receipt evidence cannot be reused by multiple invoices or that matching snapshots are protected against concurrent receipt changes.
- Payroll: payroll-gross-to-net.test.js covers transition rules and SoD; payroll-posting-recovery.test.js covers lost Books response; acknowledgement dispatch tests cover retry/replay. #131/#613/#615 retain lifecycle/reconciliation scope.
- Projects: job-costing and WBS tests cover costing, capitalization and PoC/EVM; no closed-project or closed-period cost-posting test was identified.
- Receivables: receivables-module.test.js includes reservations, concurrency serialization, dead-letter release, approval, Books acknowledgement and state-dependent balances.
- Stock: warehouse tests cover sequential IN_TRANSIT→RECEIVED, negative stock/value and landed-cost conservation; no two-connection transfer race or core inventory/Books partial-failure test was found.
- Tax: GST/FBT tests cover evidence, decision and approval requirements; no tax-period reopen transition test was identified.
- Treasury: statement import/reconciliation tests cover conflict rollback, append-only decisions, bank evidence and unmatch rules; no complete two-connection reconciliation/payment state race matrix was identified.
- Books: journal integrity tests cover balance and update immutability; #924 retains direct SQL deletion and ledger ownership gaps.

### 12.4 Existing issue boundaries

- #247 — Assets monthly depreciation idempotency.
- #933 — Investments FIFO concurrency.
- #934 — Payables supplier/PO/receipt/invoice ownership; inspect whether receipt reservation/reuse belongs in its bounded scope.
- #229 — Payables payment and settlement lifecycle.
- #131, #613, #615, #617 — Payroll lifecycle, actual control balances, durable obligations/settlement and authoritative ledger/entity/currency.
- #924/#927 — Books journal immutability and posting integrity.
- #129/#134/#248 — shared event/outbox conformance, idempotency and Loan outbox trust boundary.
- #133 — cross-module operation capability and object-level authorization.

### 12.5 AC-05 status

AC-05 source and test-coverage mapping is complete. The following candidate residuals proceed to AC-07 reconciliation:

1. Complete route-to-state-machine tracing for the candidate Leasing, Tax, Projects, Payables and Stock operations.
2. Confirm transaction semantics for each competing operation, including which reads occur before the transaction and whether writes use compare-and-set/affected-row checks.
3. Inspect existing issue acceptance criteria and test sources for each candidate; record overlaps and unresolved ownership.
4. Identify process interruption points and safe recovery/reconciliation for Stock core inventory, Payroll, Leasing, Loans and Treasury.
5. Record explicit expected transitions and forbidden transitions for every material state machine.

No concurrent race, process-kill, uncertain-commit or period-reopen reproduction was executed in this pass. The CI run under AC-02 is suite-level evidence only.

## 13. Preventive, detective and recovery assurance classification (AC-06 in progress)

The classification below is based on inspected source and test definitions. It describes controls observed, not a blanket assurance certification.

| Module | Preventive controls observed | Detective controls observed | Recovery controls observed | Residual assurance gap |
|---|---|---|---|---|
| Books | Service-level balanced-line/safe-integer validation; posted-entry update immutability triggers; some period/account rules. | Accounting integrity verifier checks entry balance, trial balance and accounting equation. | Reversal journals and controlled correction workflows; tutorial reset is a separate controlled exception. | DB aggregate balance and delete protection remain #924; verifier cannot prevent invalid writes. |
| Assets | Positive cost/residual checks, ACTIVE-only depreciation/disposal and transactional asset/outbox writes. | NBV control-balance endpoint and pending outbox count. | Shared outbox retry/dead-letter; no demonstrated repair for duplicate depreciation. | Period uniqueness missing (#247); NBV endpoint is not a proven GL reconciliation and aggregates without exact book/ledger scoping. |
| Investments | BigInt precision boundary, FIFO lot status/available-unit validation and transactional trade/lot/outbox writes. | Portfolio control-balance comparison separates pending outbox and timing differences. | Shared outbox retry/dead-letter and pending-event projection. | FIFO pre-read race #933; random-suffix event keys remain in source against closed #134; no inspected module-specific full delivery/replay test. |
| Leases | Ledger-scoped packaging account lookup and local lease lifecycle checks. | Local lease ledger-event records and tax/lease reports. | No shared Books outbox recovery path observed in the satellite app; read-only ledger adapter does not expose opening-balance posting. | Direct-ledger/operational posting boundary and recovery ownership remain unclear. |
| Leasing | Local transaction couples contract status update and event insertion; RBAC/profile-scope checks exist for enterprise workflows. | Recovery summary, event status/attempt evidence and posted Books event/journal IDs. | Shared dispatcher retry/dead-letter, expired-lease reclaim, original-payload replay and linked correction events. | Base contract status graph is not enforced by transitionAndEmitEvent; duplicate reversal race remains untested. |
| Loans | Repayment checks ACTIVE state and overpayment; drawdown checks facility state/available commitment; transaction couples tranche/schedule/outbox. | Loan audit engine classifies exact match, rounding tolerance and unexplained interest overcharge; covenant and debt reports. | Shared outbox retry/dead-letter and operational remediation tools. | Corporate debt access scope and concurrent repayment tests incomplete; monthly schedule uses Number precision. |
| Payables | Invoice integer-cent/tax validation; match/approval status; payment batch maker/checker and full-invoice allocation; conditional batch transitions. | PO/receipt three-way match, exception hold, AP summary and Books acknowledgement IDs. | Shared outbox retry/dead-letter; batch void releases reserved items before Treasury hand-off. | #934 ownership gaps contaminate match evidence; receipt reuse/stale match not excluded; AP summary is not yet proven as outstanding GL control balance; payment settlement remains #229. |
| Payroll | Gross-to-net and balanced journal synthesis validation; pay-run state graph and SoD; immutable calculation batches; stable idempotency for calculated-batch posting. | Calculation totals, posting-operation status, acknowledgement evidence and reconciliation endpoint. | Durable PENDING_BOOKS intent, idempotent Books command retry, acknowledgement outbox retry/replay. | #613/#615: current control-balance projection is not an obligation/settlement reconciliation; legacy run path and entity/currency authority remain #131/#617. |
| Projects | WBS capitalization gate, abnormal rework immediate-expense rule, transactional cost/outbox insert. | EVM/PoC, profitability and cost summaries. | Shared outbox retry/dead-letter and recovery endpoint scoped by ledger. | Project/WBS lifecycle and closed-period posting gates need explicit verification; random-suffix keys remain in source against #134. |
| Receivables | Safe-cent invoice lines, functional-currency checks, credit limits, approval workflows, pending balance reservations and state-dependent Books acknowledgement. | Ledger-scoped control balances, historical aging, credit exposure, audit trail and pending reservation views. | Shared outbox retry/dead-letter; reservations released on dead-letter; controlled credit/debit memo and write-off correction. | Strongest combined controls in this pass, but verify all aggregates' safe-integer limits and all correction paths. |
| Stock | Core inventory ledger-account validation and ledger-scoped item lookup; no-negative-stock checks; integer-UOM warehouse transfer and landed-cost allocation. | Inventory valuation, warehouse location balances, reorder alerts and outbox status. | Consumables shared outbox retry; warehouse transfer IN_TRANSIT→RECEIVED; no observed saga for core inventory/Books two-DB transaction. | Transfer race can overdraw source; core inventory journal/stock write lacks cross-DB recovery; quantity model differs between core inventory and warehouse. |
| Tax | GST/FBT evidence validation, independent immutable decisions, locked-period guard on interest ingestion. | Tax review packs, BAS/cash-GST calculations and assessment evidence. | Period-adjustment policy is referenced for locked periods, but a complete recovery/adjustment lifecycle was not established in this pass. | Status setter can reopen locked period; no Books event/outbox for the assessed workflows; cross-period reconciliation not complete. |
| Treasury | Bank evidence required for clearing/settlement, statement row currency/sign checks, maker/checker payment governance, conditional reconciliation completion. | Ledger/cleared/float balances, value-dated daily balances, statement reconciliation and append-only decisions. | Unmatch only before accounting effects; correcting reconciliation after completion; shared outbox retry/dead-letter for posted bank events. | Aggregate safe-integer bound missing; two-connection state races not fully tested; Treasury balance is not by itself Books GL reconciliation. |

### 13.1 Assurance interpretation

- A control is **preventive** only when the invalid state is rejected at the authoritative write boundary. A service guard can be bypassed by direct SQL unless the DB or every writer boundary enforces the same invariant.
- A control is **detective** only for the population and time window it actually scans. A current balance endpoint is not a historical reconciliation unless it reconstructs the as-of state from authoritative events.
- A control is **recovery** only when it has a safe, repeatable, auditable path after partial commit, timeout, duplicate delivery or uncertain external outcome. A retry button without stable operation identity and idempotent downstream behaviour is not sufficient.
- A successful CI run proves the tests that ran passed; it does not establish that missing negative, concurrency or fault-injection tests exist.
- An outbox's successful acknowledgement proves the downstream accepted an event; it does not prove source-to-Books amount/quantity conservation or later settlement.

### 13.2 AC-06 status

AC-06 classification is complete for all 12 modules. The following residual evidence and implementation gaps proceed to AC-07 reconciliation:

1. Confirm the exact population and boundary of each detective scan/reconciliation.
2. Confirm that preventive controls exist at the database or authoritative service boundary, including direct SQL/migration/background writers.
3. Confirm recovery path for each partial/uncertain transaction and whether replay is idempotent.
4. Attach the exact source/test/CI evidence to each control row and leave gaps explicitly NOT TESTED or NOT ENFORCED.
5. Reconcile all residuals against existing issues and avoid treating a neighbouring control as proof.

No targeted fault-injection, process-kill, direct-SQL bypass or cross-database recovery test was executed during this classification pass.

### 12.6 AC-05 completion conclusion

AC-05 is complete as a **lifecycle/concurrency/recovery source and test-coverage map**. It records the state transitions and enforcement boundaries found in each module, identifies reads performed before versus inside transactions, notes conditional-update/affected-row protections, maps existing retry/replay/correction/settlement mechanisms and lists missing race/fault-injection cases.

AC-05 VERIFIED does not mean the candidate races or invalid transitions are fixed or reproduced. The Stock transfer, Tax period, Leasing status/reversal, Payables receipt reuse, Assets depreciation, Investments FIFO and Stock core cross-database findings remain explicit residuals for AC-07. The available CI run is suite-level evidence only; no new concurrent, process-kill or uncertain-commit reproduction was performed.

### 13.3 Detective-control population and scope checks

A deeper inspection of the control-balance/reconciliation endpoints shows that some summaries are not safe to treat as per-book detective controls:

- **Assets:** GET reconciliation/control-balances sums all ACTIVE fixed_assets with acquisition_date <= asOfDate and counts all pending outbox events. It does not filter by book_id or ledger_id. It is an all-module snapshot, not an authorised per-book tie-out.
- **Investments:** getControlBalances reconstructs acquired/disposed/open tax-lot cost basis and pending event net across the whole Investments DB; the route passes asOfDate/moduleGuid only, not an active book/ledger. The arithmetic may be correct for a system-wide portfolio, but it is not a per-book control balance where multiple books share the DB.
- **Payables:** GET reconciliation/control-balances sums total_cents for every invoice not REVERSED and before the as-of date; it does not filter book_id/ledger_id and does not subtract payments, credit allocations or outstanding balance. It is not a true AP open-liability control balance.
- **Leasing:** getDelinquencyAging scans all BILLED/OVERDUE lease_payment_lines without an entity_id/ledger_id filter. It is a system-wide delinquency report, not a per-entity/ledger report.
- **Stock warehouse:** getTotalValuationSummary sums every location balance and in-transit transfer in the module DB. It is a system-wide Stock valuation; no ledger/book dimension is persisted in the warehouse balance table. Confirm whether Stock is intentionally one system-wide inventory book or whether multiple books must be supported. The Stock control-balance endpoint does not use this summary. It returns `503 STOCK_CONTROL_BALANCE_SCOPE_UNAVAILABLE` when the unscoped summary is non-zero. The authoritative rules are in `docs/specs/modules/entry-stock.md` section 5.1 (#1036 AC-07.1).
- **Receivables:** getAging and its underlying movement CTE explicitly filter invoices, receipts, applications and write-offs by ledger_id, providing stronger as-of population scoping. It remains necessary to validate safe aggregate bounds and all adjustment/reversal paths.
- **Payroll:** listPayrollRuns filters payroll_runs by active ledger_id; line rows are loaded by the run ID after the parent has been selected from that ledger. This is a sound parent-scope pattern, though #613/#615 still challenge the accounting meaning and completeness of its control totals.
- **Tax:** getPeriodWorkpaper resolves a tax period and then filters employee-vehicle assessments by the period's bookId and taxPeriodId; loan-interest summaries are filtered by taxPeriodId. Verify the period ID itself is book-bound at every read/update route.
- **Treasury:** account/daily-balance views are account-ID scoped, but account ownership and route ID authorization remain AC-03 candidates; account-level totals are not equivalent to Books GL reconciliation.

These observations extend the AC-03 detective-scope map and AC-06 classification. They do not change AC-03's completed status as a map; they make the limitations of several existing detective controls explicit.

### 13.4 AC-06 completion conclusion

AC-06 is complete as a **preventive/detective/recovery assurance map**. Each of the 12 module rows now distinguishes the controls observed in each class and records residual gaps where the control is missing, has the wrong population, exists only at service level, or lacks recovery evidence. The matrix also records exact source/test references and the suite-level CI evidence boundary.

AC-06 VERIFIED does not certify the controls themselves. The classification deliberately leaves unproven controls as PARTIALLY VERIFIED, NOT TESTED, NOT ENFORCED or NOT YET AUDITED. No direct-SQL bypass, process-kill, cross-database partial-commit or two-connection fault-injection test was executed by this audit. Those are explicit gaps for the prioritised register in AC-07.
## 14. Prioritised gap register and existing-issue reconciliation (AC-07 in progress)

### 14.1 New focused issues created

| Issue | Priority | Finding owned | Why it is separate |
|---|---|---|---|
| [#936 — Enforce controlled Tax period transitions and locked-period integrity](https://github.com/chrissherlock/entry/issues/936) | P1 | Generic status setter permits LOCKED→OPEN/REVIEW; no explicit transition graph or audited exceptional reopen path. | No existing issue specifically owns Tax period lifecycle/locked-period reopening; #133 owns general capability policy, not this domain state machine. |
| [#937 — Prevent Payables invoices from reusing the same receipt evidence](https://github.com/chrissherlock/entry/issues/937) | P1 | Three-way match has no durable receipt allocation/consumption and reads PO/receipt totals before the invoice transaction; receipt evidence may be reused. | #934 explicitly excludes additional PO/receipt allocation models; #229 owns payment settlement, not receipt evidence allocation. #937 depends on #934. |

Both issues use the full repository issue standard, have the mandatory documentation-impact section and six-point acceptance-criteria structure, and are children of #796. The #796 child checklist has been updated. #934 now links #937 and explicitly preserves the boundary between referential ownership and allocation.

### 14.2 Existing issues retained as implementation owners

| Priority | Existing issue(s) | Audit findings assigned to the existing owner |
|---|---|---|
| P1 | [#924](https://github.com/chrissherlock/entry/issues/924), [#927](https://github.com/chrissherlock/entry/issues/927) | Books DB-level journal balance, same-ledger account ownership, posted-history deletion and validated posting path. |
| P1 | [#133](https://github.com/chrissherlock/entry/issues/133) | Cross-module capability and object-level tenant/book/entity/ledger isolation candidates in Assets, Investments, Projects, Treasury, Stock consumables, corporate Loans, Tax and Leasing. Positive patterns in Receivables, Payroll and core Stock inventory are recorded too. |
| P1 | [#247](https://github.com/chrissherlock/entry/issues/247), [#228](https://github.com/chrissherlock/entry/issues/228) | Assets same-period depreciation idempotency and complete disposal accounting. |
| P1 | [#933](https://github.com/chrissherlock/entry/issues/933), [#233](https://github.com/chrissherlock/entry/issues/233) | Investments stale FIFO lot concurrency and complete disposal/dividend/corporate-action posting lifecycle. |
| P1 | [#934](https://github.com/chrissherlock/entry/issues/934), [#937](https://github.com/chrissherlock/entry/issues/937), [#229](https://github.com/chrissherlock/entry/issues/229) | Payables relationship ownership, receipt allocation/no-reuse, and downstream supplier payment/settlement lifecycle. These are separate layers. |
| P1 | [#141](https://github.com/chrissherlock/entry/issues/141) | Stock core inventory/Books independent-database transaction and recovery gap; warehouse transfer stale precheck/conditional decrement race; valuation/quantity-to-Books reconciliation. Evidence appended to the existing issue. |
| P1 | [#230](https://github.com/chrissherlock/entry/issues/230) | Leasing allowed contract transitions, event-type allowlisting, concurrent reversal uniqueness and lifecycle-to-Books reconciliation. Evidence appended to the existing issue. |
| P1 | [#231](https://github.com/chrissherlock/entry/issues/231), [#248](https://github.com/chrissherlock/entry/issues/248) | Loans lifecycle accounting and the public generic outbox enqueue/dispatch trust boundary. |
| P1 | [#232](https://github.com/chrissherlock/entry/issues/232) | Projects WIP/capitalisation lifecycle and source-to-Assets hand-off; current random-suffix keys and lack of full delivery evidence remain in the #129/#134 conformance map. |
| P1 | [#126](https://github.com/chrissherlock/entry/issues/126) | Cross-module fixed-point/currency precision, safe-integer boundaries and Number/BigInt/SQLite conversion policy. |
| P1 | [#613](https://github.com/chrissherlock/entry/issues/613), [#615](https://github.com/chrissherlock/entry/issues/615), [#617](https://github.com/chrissherlock/entry/issues/617), [#131](https://github.com/chrissherlock/entry/issues/131) | Payroll control-balance reconciliation, durable obligation/settlement evidence, authoritative ledger/entity/currency and full posting lifecycle. |
| P1 | [#132](https://github.com/chrissherlock/entry/issues/132) | Treasury bank-feed/payment execution/settlement, statement provenance and reconciliation; audit population and safe aggregate bounds recorded. |
| P1 | [#129](https://github.com/chrissherlock/entry/issues/129), [#134](https://github.com/chrissherlock/entry/issues/134) | Cross-module command/event/outbox conformance, producer idempotency, control-balance reporting and module adapter test coverage. #134 is closed but its comments explicitly describe partial implementation; remaining module work is owned by #141/#232/#233 and this conformance map, not a duplicate new issue. |
| P2 | [#130](https://github.com/chrissherlock/entry/issues/130), [#243](https://github.com/chrissherlock/entry/issues/243), [#250](https://github.com/chrissherlock/entry/issues/250) | Production-readiness evidence gate and test architecture/organisation. They verify programme completeness; they do not replace domain implementation issues. |

### 14.3 Source findings deliberately not duplicated

- **Cross-book/entity/ledger isolation:** no new umbrella issue created because #133 already explicitly owns object-level scoping and cross-book negative tests. Specific module candidates are now appended to #133.
- **Stock core cross-database posting and warehouse transfer race:** no new Stock issue created because #141 already owns the supported inventory accounting scope, traceability to Books, transfer/cut-off and reconciliation. Source evidence was appended to #141.
- **Leasing status graph and reversal race:** no new Lease issue created because #230 owns lifecycle-to-Books contracts, reversal/replay and reconciliation. Source evidence was appended to #230.
- **Payables AP control-balance population:** no new issue created because #229 owns supplier subledger, Treasury and Books settlement reconciliation; the incorrect current endpoint formula was appended to #229.
- **Shared outbox and detective control semantics:** no new issue created because #129 expressly owns module producer/consumer conformance, atomicity, idempotency, recovery, control-account reporting and as-of semantics. Evidence was appended to #129.
- **Payroll reconciliation:** retained under #131/#613/#615/#617 rather than creating another Payroll umbrella.
- **Assets depreciation and Investments FIFO:** retained under #247 and #933 respectively.

### 14.4 Final audit status and limitations

AC-07 is **VERIFIED**. The matrix, global programme document, parent #796 child checklist, new issues #936/#937 and updated existing issue owners have been cross-checked. The gap register is source-grounded and duplicate-checked against the existing issues listed above. The two new issues were created only where the existing owner explicitly excluded the independent invariant or no owner existed.

The audit has not implemented fixes. It has not run targeted new tests, reproduced a race or partial commit, or changed application code/data. CI run #51926024250 is suite-level evidence on source commit `c9b0582`; it does not prove the newly identified negative/concurrency/failure scenarios. All residuals remain open in their named implementation issues.

## 15. Audit completion record

**Audit workstream:** [#935](https://github.com/chrissherlock/entry/issues/935)  
**Parent:** [#796](https://github.com/chrissherlock/entry/issues/796)  
**Status:** 7 / 7 acceptance gates VERIFIED (100%) as an audit/mapping deliverable.

### Completed outputs

- Inventory and source/test maps for all 12 financial modules and shared accounting, ledger, identity and outbox boundaries.
- Transaction/event/outbox producer and consumer map, including direct-ledger/command paths and recovery distinctions.
- Tenant/book/entity/ledger isolation map with positive patterns and candidate bypasses.
- Monetary and quantity conservation map with precision, rounding, safe-integer and aggregate-boundary differences.
- Lifecycle, concurrency and recovery map with state transitions, transaction placement, race preconditions and missing tests.
- Preventive/detective/recovery classification, including detective population limits and controls that exist only at service level.
- Duplicate-checked priority/dependency register with existing owners updated and two new focused children created.
- Global security hardening programme and parent child checklist updated.

### CI and execution evidence

CI run [#51926024250](https://github.com/chrissherlock/entry/actions/runs/51926024250) passed all four Node.js test shards and release gates on source commit `c9b0582`. The subsequent commits in this audit sequence changed documentation only.

No targeted direct-SQL bypass, cross-book attack, two-connection race, process-kill, uncertain-commit or cross-database partial-commit reproduction was executed. The successful general CI run is not evidence that these missing adversarial scenarios have been tested.

### Implementation hand-off

The audit did not change application source or runtime data. Implementation remains in the linked issues, prioritised in section 14. In particular:
- Books journal persistence integrity: #924/#927.
- Cross-module object-level book/entity/ledger isolation: #133.
- Investments FIFO concurrency: #933.
- Payables ownership and receipt allocation: #934/#937.
- Tax locked-period lifecycle: #936.
- Stock inventory accounting and warehouse transfer integrity: #141.
- Leasing lifecycle-to-Books contract: #230.
- Payroll, Loans, Treasury, precision and other module work remains with the existing owners listed in section 14.

**Completion meaning:** AC-01–AC-07 verify the audit inventory, mapping, evidence classification and issue reconciliation. They do not assert that the identified implementation gaps have been fixed or that Entry has passed every adversarial financial-integrity test.
