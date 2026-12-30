# Trusted cross-module initiating-principal provenance inventory

**Status:** Current-state source inventory for [#1102](https://github.com/chrissherlock/entry/issues/1102), reviewed against `main` on 2026-12-29. This document records observed implementation and gaps; it does not claim the provenance contract is implemented.

## 1. Scope and producer landscape

The canonical module registry in `src/models/shared/cross-module-contracts.js` classifies Books as the receiving consumer; Receivables, Payables, Leasing, Loans, Treasury, Assets, Projects and Investments as trusted-event producers; Stock and Payroll as hybrid producers; and Tax as non-producing/read-only for this integration. The same classification is described in `docs/specs/cross-module-contract-conformance.md`.

The event namespace allowlist in `src/models/accounting/ledger-events.js` covers these first-party producer families:

| Producer | Event namespace prefixes | Current source / delivery path |
|---|---|---|
| Receivables | `receivables.`, `RECEIVABLES_`, `AR_` | `apps/receivables/service.js` → `ar_events_outbox` → shared Books adapter |
| Payables | `payables.`, `PAYABLES_` | `apps/payables/service.js` → `payables_events_outbox` → shared Books adapter |
| Leasing | `lease.`, `LEASE_` | `apps/leasing/service.js` → `outbox_events` → `apps/leasing/outbox-dispatcher.js` |
| Loans | `loan.`, `LOAN_` | `apps/loans/outbox-dispatcher.js` → `loan_events_outbox` → shared Books adapter |
| Treasury | `treasury.`, `TREASURY_` | `apps/treasury/service.js` → `treasury_events_outbox` → `apps/treasury/outbox-dispatcher.js` |
| Assets | `asset.`, `ASSET_` | `apps/assets/service.js` → `asset_events_outbox` → shared Books adapter |
| Projects | `project.`, `PROJECT_` | `apps/projects/service.js` → `project_events_outbox` → shared Books adapter |
| Investments | `investment.`, `INVESTMENT_` | `apps/investments/service.js` → `investment_events_outbox` → shared Books adapter |
| Stock | `stock.`, `STOCK_` | Hybrid: direct Books journal path in `apps/stock/inventory-service.js`; consumables events in `stock_outbox` via `apps/stock/app.js` |
| Payroll | `payroll.`, `PAYROLL_` | Hybrid: durable Books posting command in `apps/payroll/run-lifecycle-service.js`; separate `payroll_acknowledgement_outbox` to Leasing |
| Books | `operational.`, `books.`, `BOOKS_` | Internal namespace; `resolveEventNamespaceOwner()` deliberately excludes `entry.books` as a trusted external producer |
| Tax | None | Read-only statutory workpapers; no producer outbox or trusted posting dispatcher in the registry |

The supported Books event allowlist is `SUPPORTED_LEDGER_EVENT_TYPES` in `src/models/accounting/ledger-events.js`. The producer namespace map and the registry must be reconciled against current module code when event types or paths change.

## 2. Source-side actor capture and persistence

| Module / workflow | Observed initiating-actor handling | Durable event provenance status |
|---|---|---|
| Receivables invoices, receipts, credit/debit adjustments and related AR operations | `apps/receivables/app.js` derives an actor from authenticated `req.user` using `auditActorFor(req)`. `apps/receivables/service.js` writes actor type/ID/label/role/duty to `ar_operational_audit`, with an `outbox_id` link where supplied. | Strongest existing source audit, but the actor is in a separate audit row rather than a dedicated immutable field in the outbox envelope. The shared dispatcher later forwards the credentials of the dispatch request; it does not load the linked audit actor as the event initiator. |
| Payables invoice posting and payment-batch lifecycle | `payables_payment_batch_events` stores `actor_id` for selected batch actions. The invoice-posting outbox insert in `apps/payables/service.js` writes business/event fields and `payload_json`, not an initiating principal. | Actor evidence exists for some separate batch actions; it is not bound to the Books posting event. |
| Leasing contract lifecycle | `apps/leasing/service.js` creates `outbox_events` with event, contract, entity, ledger, payload, request ID and timestamp. The enqueue function has no initiating-principal argument or actor fields. | No initiating principal is persisted with the Books outbox event. |
| Loans facility/tranche and accounting events | `enqueueLoanOutboxEvent()` in `apps/loans/outbox-dispatcher.js` writes the event and payload but has no initiating-principal argument or actor fields. The enqueue route is privilege-guarded but does not pass the authenticated user into the outbox record. | No initiating principal is persisted with the Books outbox event. |
| Treasury bank/clearing and payment workflows | `apps/treasury/app.js` derives actors from `req.user`; `apps/treasury/service.js` records actors in selected operational/reconciliation records and accepts actor values for several workflows. The Books event outbox and separate provider-remittance outbox schemas do not contain initiating-principal fields. | Actor capture is fragmented across operational records and is not durably bound to the Books or Leasing delivery event. |
| Assets capitalization, depreciation and disposal | `apps/assets/service.js` creates `asset_events_outbox` records for these accounting events. The relevant service operations do not accept an initiating-principal argument. | No initiating principal is persisted with the Books outbox event; scheduled depreciation also needs an explicit system principal/reason. |
| Projects cost allocation / WIP | `recordCostEntry()` in `apps/projects/service.js` creates the project cost and outbox row in one transaction, but the operation signature and outbox row contain no initiating-principal field. | No initiating principal is persisted with the Books outbox event. |
| Investments trades | Buy/sell workflows in `apps/investments/service.js` create `investment_events_outbox` rows containing trade/event data, not an initiating principal. | No initiating principal is persisted with the Books outbox event. |
| Stock inventory and consumables | The direct inventory service accepts an actor and passes it to Books journal creation. Consumables in `apps/stock/consumables.js` create `stock_outbox` rows without actor data; the dispatch route forwards the current request credentials. | The direct path has request-time actor attribution; the consumables outbox path does not bind the original actor to its durable event. |
| Payroll run posting and Leasing acknowledgements | `apps/payroll/run-lifecycle-service.js` receives an actor and passes it to Books posting; `payroll_runs` records creator ID/username. The durable `payroll_posting_operations` intent row has no separate actor columns. The acknowledgement outbox is a distinct Payroll-to-Leasing operational event and has no actor field in its schema. | The initial Books command can use the current request actor, but the durable posting-operation record does not independently preserve the initiator for retry/replay. The Leasing acknowledgement also lacks initiating-principal provenance. |
| Tax | No cross-module posting producer is declared. | Not applicable to the current trusted-posting producer inventory. |

## 3. Delivery and receiving-boundary findings

1. `packages/shared-outbox/index.js` builds the Books request from the persisted outbox row. The adapter sends the module HMAC, event type, source system, entity/ledger, idempotency key and payload. It does not derive or retrieve the original initiating principal from the outbox row.
2. The shared adapter forwards `authHeaders` supplied by each module's dispatch request. The inspected dispatch routes in Payables, Leasing, Loans, Treasury, Assets, Projects, Investments and Stock populate those headers from the current dispatch request's Cookie or Authorization header (or a configured service token in Leasing). That identity is therefore the dispatcher/request identity, not a durable source-action identity.
3. `signModuleDispatchHeader()` / `verifyModuleDispatchHeader()` bind the HMAC to the canonical module key, module GUID and idempotency key. The trusted-posting specification explicitly states that the proof does not bind the event payload or actor.
4. `validateEventEnvelope()` in `src/models/shared/cross-module-contracts.js` validates schema version, event type, source system, idempotency key, ledger, effective date and payload. It does not define or validate an initiating-principal envelope.
5. `src/controllers/ledger-events.js` passes the authenticated request actor to `processLedgerEvent()`. `src/models/accounting/ledger-events.js` uses that request actor in journal creation, but the Books inbox does not currently persist the original source-action principal as a distinct immutable attribute. Delayed dispatch, retry and background dispatch can therefore attribute the posting to the dispatcher identity.
6. Producer identity, initiating principal and Books posting authority are distinct trust concepts. A valid producer HMAC proves which first-party module delivered the event; it does not prove who initiated the business operation.

## 4. Current source-level conclusion

The architecture already distinguishes the three identities conceptually, and several modules have partial actor audit or request-time actor propagation. The end-to-end invariant is not implemented: the original principal is not consistently captured at the source action, atomically bound to every applicable durable event, authenticated as part of that event's provenance, preserved through retries/replay, and persisted separately by Books.

The source-level review is not runtime/test evidence. No implementation or test execution is claimed by this inventory.

## 5. Relevant existing verification suites

These suites are the starting points for the implementation and verification work; their presence is not evidence that initiating-principal preservation already passes:

- `test/contracts/events/cross-module-conformance.test.js` — Payables outbox atomicity, acknowledgement, rejection and retry lifecycle.
- `test/integration/books/ledger-events-http-authority.test.js` — Books event ingress and trusted producer authority.
- `test/integration/books/ledger-event-idempotency-tracing.test.js` — Books ledger-event idempotency and tracing.
- `test/integration/shared/shared-outbox-and-stock-dispatch.test.js` — shared outbox delivery and Stock dispatch.
- `test/integration/modules/receivables/receivables-http.test.js` — Receivables HTTP and actor/audit behaviour.
- `test/integration/modules/leasing/outbox-recovery.test.js` — Leasing outbox recovery.
- `test/integration/modules/loans/loan-outbox-reconciliation.test.js` — Loans outbox delivery/reconciliation.
- `test/integration/modules/treasury/treasury-outbox-forecast.test.js` — Treasury outbox and reconciliation behaviour.

## 6. Inventory drift to reconcile

The registry and implementation currently disagree on at least two outbox table names: `src/models/shared/cross-module-contracts.js` declares `lease_events_outbox`, while the live Leasing database creates `outbox_events`; it declares `stock_events_outbox`, while the live Stock database creates `stock_outbox`. The current source/schema names above take precedence for this inventory. Reconcile the registry as part of the contract work where the issue's acceptance requires it.

## References

- `docs/specs/trusted-module-posting-authority.md`
- `docs/specs/cross-module-contract-conformance.md`
- `src/models/shared/cross-module-contracts.js`
- `src/models/accounting/ledger-events.js`
- `src/controllers/ledger-events.js`
- `packages/shared-outbox/index.js`
