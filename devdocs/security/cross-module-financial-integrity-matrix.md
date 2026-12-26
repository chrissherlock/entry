# Cross-module financial integrity and assurance matrix

**Status:** Initial repository inventory recorded; invariant-to-control audit not yet complete  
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
| Assets | `apps/assets/app.js`, `db.js`, `service.js` | Asset lifecycle, depreciation and disposal | NOT YET AUDITED |
| Investments | `apps/investments/app.js`, `db.js`, `service.js` | Trades, holdings, tax lots and realised gains | NOT YET AUDITED |
| Leases | `apps/leases/app.js`, `db.js`, `migrate.js` | Lease accounting and liability/asset schedules | NOT YET AUDITED |
| Leasing | `apps/leasing/app.js`, `db.js`, `service.js`, `accounting-engine.js`, `outbox-dispatcher.js` | Novated/operating lease lifecycle, payroll interfaces and accounting events | NOT YET AUDITED |
| Loans | `apps/loans/app.js`, `db.js`, `corporate-debt-service.js`, `interest-engine.js`, `outbox-dispatcher.js` | Loan balances, interest, debt schedules and accounting events | NOT YET AUDITED |
| Payables | `apps/payables/app.js`, `db.js`, `service.js` | Suppliers, purchase orders, receipts, invoices, matching and liabilities | NOT YET AUDITED |
| Payroll | `apps/payroll/app.js`, `db.js`, `payroll-service.js`, `gross-to-net.js`, `acknowledgement-dispatcher.js` | Gross-to-net, deductions, employer liabilities and payroll posting | NOT YET AUDITED |
| Projects | `apps/projects/app.js`, `db.js`, `service.js`, `job-costing.js` | Project/job costing, budgets and cost allocation | NOT YET AUDITED |
| Receivables | `apps/receivables/app.js`, `db.js`, `service.js` | Customers, invoices, receipts, credits, allocations and AR balances | NOT YET AUDITED |
| Stock | `apps/stock/app.js`, `db.js`, `inventory-service.js`, `warehouse-engine.js` | Inventory quantities, movements, valuation and warehouse operations | NOT YET AUDITED |
| Tax | `apps/tax/app.js`, `db.js`, `service.js` | Tax calculations, liabilities, reporting and lodgement support | NOT YET AUDITED |
| Treasury | `apps/treasury/app.js`, `db.js`, `service.js`, `outbox-dispatcher.js` | Bank/cash movements, payment execution, statements and reconciliation | NOT YET AUDITED |

Additional shared/platform areas in the repository:

| Area | Observed paths | Audit relevance | Audit status |
|---|---|---|---|
| Application shell | `apps/shell`, `src/app.js`, `src/runtime.js` | Module mounting, shared request context, transaction orchestration and access boundaries | NOT YET AUDITED |
| Shared identity | `packages/shared-identity` | Principal/tenant context and ownership propagation | NOT YET AUDITED |
| Shared outbox | `packages/shared-outbox/index.js`, `recovery.js`, `src/models/integrations/outbox.js` | Durable event lifecycle, idempotency, retry and recovery | NOT YET AUDITED |
| Accounting command/event layer | `src/models/accounting` | Posting commands, ledger events, posting rules and dimensions | NOT YET AUDITED |
| Ledger/Books | `src/models/ledger` | Journals, accounts, periods, reconciliation, money and integrity verification | NOT YET AUDITED |
| Commercial lifecycle | `src/models/commercial/lifecycle.js` | Shared commercial state transitions | NOT YET AUDITED |
| Finance models | `src/models/finance` | Tax, FX, budgets, cash GST, loans and novated lease schemas/models | NOT YET AUDITED |
| Integration models | `src/models/integrations` | Integration identity, modules, observability and outbox | NOT YET AUDITED |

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

This is a directory-level inventory only. It does not establish which financial invariants are covered, whether negative/concurrency/failure scenarios exist, or whether relevant suites ran successfully. AC-02 through AC-06 must map actual tests to invariants and capture exact execution evidence.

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

- AC-01 inventory work has started from the default-branch repository structure.
- Module and shared-area directories and principal entrypoint filenames have been enumerated.
- Test architecture directories have been enumerated.
- Individual workflows, route-to-service-to-database call paths, invariants, bypasses and test execution have not yet been mapped.
- No runtime tests or CI workflows were executed for this inventory.
- Do not infer that all module functionality is covered merely because an `app.js`, `db.js` or `service.js` exists.
- Continue with AC-01 by validating the workflow inventory against actual route registrations, exported service operations, persistence schemas and existing issue/test coverage; only then mark AC-01 VERIFIED.

## 7. Update log

- 2026-12-26 — Initial repository structure inventory created from GitHub default-branch directory listings. Enumerated 12 financial modules, shell/shared platform areas, central accounting/ledger/finance/integration model areas and principal test directories. This is structural inventory evidence only; AC-01 remains in progress pending workflow-level validation.
