# ADR-0019: Supplier Payment Ownership Across Payables, Treasury and Books

- **Status:** Proposed — implementation must not begin until the accounting and control-account decisions below are reviewed.
- **Date:** 2026-12-22
- **Tracks:** [#229](https://github.com/chrissherlock/entry/issues/229), [#132](https://github.com/chrissherlock/entry/issues/132)
- **Related:** [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)

## 1. Context and source audit

The current source has four disconnected or incomplete pieces:

- Payables owns supplier invoices and a batch header in `payables_payment_batches`. The batch has a caller-supplied total and maker/checker fields, but there is no immutable payment-item/allocation table linking it to posted supplier invoices. The current service creates and approves the header only.
- Treasury owns `treasury_payments` with its own beneficiary, amount and approval state. It has no durable source Payables payment-item identity, external provider instruction reference, or implemented bank transmission/acceptance lifecycle.
- Books has a `PAYABLES_PAYMENT_DISPATCHED` fallback handler that debits AP and credits a cash/bank asset. No current Payables producer emits it. That handler does not represent statement-backed settlement evidence and must not be wired to an internal Payables-to-Treasury hand-off.
- The existing `PAYABLES_INVOICE_POSTED` path builds a generic two-line expense/asset-to-liability journal using caller-selected or fallback accounts. The Payables producer sends only `invoiceId`, `supplierId` and gross `amountCents`; it does not send subtotal, tax amount, tax code/rate or tax-account role. The Books handler at `src/models/accounting/ledger-events.js:833-840` posts the full gross amount as one debit and one AP liability credit, with no GST/input-tax line. It does not establish the fixed, Books-validated AP control-account ownership and source-journal contract that ADR-0016 establishes for AR receipts. Persisting invoice event/journal IDs (merged PR #561) is necessary provenance, but not proof that the source journal credits a valid AP-owned control account or correctly represents tax. A fixed Payables invoice-posting contract must define and validate net subtotal, tax treatment, gross total, AP control liability and exact source journal lines; settlement must reject invoices whose original journal does not satisfy it.

For the first supported invoice-posting slice, Books should use its existing configured posting-rule mechanism rather than introduce another account-selection mechanism. The Books rule must be keyed to the trusted `entry.books.ap` producer and `PAYABLES_INVOICE_POSTED`, with an explicit debit-side expense/asset account and an active, non-contra liability control account owned by `entry.books.ap` on the credit side. No regex/name fallback is acceptable for this event.

The initial aggregate invoice contract is deliberately limited to one configured tax rate and one input-tax account per invoice:
- Payables supplies integer-cent `subtotalCents`, `taxCents`, and `amountCents` (gross), with `subtotalCents + taxCents === amountCents`; Books independently validates every value and the equality.
- A non-tax invoice must use an explicit non-tax posting rule and have `taxCents === 0`.
- A taxable invoice must use a Books `TAX_EXCLUSIVE` rule with a positive configured rate and an active debit-normal asset tax account. Books calculates expected tax from the net subtotal using the defined integer-cent rounding rule and rejects any mismatch; it does not trust Payables' tax calculation.
- The resulting journal is Dr expense/asset net subtotal, Dr input-tax asset tax amount, Cr AP control liability gross total. For a non-tax invoice it is Dr expense/asset gross total and Cr AP control liability gross total.
- Mixed tax rates, multiple tax codes, non-recoverable GST, GST-free/exempt classification and line-level allocations remain unsupported until Payables captures invoice lines and Books validates versioned tax-code provenance. They must not be approximated by a single aggregate rate.

This is a bounded first step, not a general tax engine replacement. It preserves the existing posting-rules authority and makes unsupported invoice tax classifications fail closed.

Existing status labels such as `RELEASED` or `SETTLED` are not, by themselves, proof of external bank acceptance or statement-backed settlement. A handler is not evidence of a producer. A batch header is not a payment instruction. A Treasury approval is not proof of bank acceptance or settlement. The current Treasury payment schema also does not establish a live banking connector.

## 2. Ownership decision proposed

| Capability / record | Authoritative owner | Notes |
|---|---|---|
| Supplier, invoice, invoice open balance, payment batch, payment item and invoice allocation | `entry.books.ap` (Payables) | One payment item identifies one payable settlement instruction. Payables owns maker/checker and supplier remittance allocation. |
| External payment instruction, rail/provider reference, bank acceptance/rejection/uncertain state, bank statement provenance and match | `entry.treasury` | Treasury executes and evidences the bank movement. It stores the source Payables payment-item identity as an immutable external reference, not as a second payable. |
| Account roles, posting policy, journals, periods, control-account balances and GL reconciliation | `entry.books` | Books alone constructs and posts journals. |
| Provider remittance acknowledgement to Leasing | Treasury operational event after Books confirms bank settlement | It references the Payables payment-item identity and the Books event/journal returned for settlement. It is not a second accounting event. |

The Treasury payment record is retained as an execution/evidence record, not promoted to the authoritative supplier payment or invoice allocation. A Treasury payment must reference exactly one Payables payment item in the initial vertical slice. If a bank rail later supports one bank instruction for several supplier items, an explicit immutable allocation model is required; it must not be inferred from a batch total or free-text remittance.

The control-account design should follow the narrow precedent in ADR-0016: the normal `SUBLEDGER_API` ownership rule remains strict, while Books exposes a fixed internal settlement contract that validates both sides and permits only the exact bridge journal. This is a precedent for the enforcement shape, not an automatic decision that AP clearing has already been approved.

## 3. Proposed lifecycle and accounting points

The lifecycle states are separate and must not be collapsed:

1. **Prepared (Payables):** a payment batch contains immutable payment items. Each item references a posted, unreversed supplier invoice and a positive allocation not exceeding its currently unpaid balance. The item must retain the source invoice's Books inbox event ID and journal ID so Books can validate the original AP obligation. Payables now persists both identifiers for newly acknowledged invoice postings (merged PR #561); older rows retain a NULL event ID because historical provenance is not reconstructed. Payment-item eligibility must fail closed when either required source reference is absent. The available balance must be calculated from the posted invoice obligation less prior accepted allocations and linked reversals/credit adjustments, under a transaction that prevents concurrent over-allocation. It must not be inferred from the batch header or a stale UI value. The batch total is derived from its items; callers cannot set it independently.
2. **Approved (Payables):** maker/checker approval is persisted. The preparer cannot approve. Approval authorizes release, but is not bank dispatch, acceptance, settlement or a journal.
3. **Handed to Treasury (Payables → Treasury):** Payables sends an immutable, signed, idempotent instruction. Treasury creates/returns its execution identity and acknowledges durable receipt. This is an operational hand-off only; no journal is posted at this point.
4. **Submitted / accepted / rejected / uncertain (Treasury):** Treasury records the external provider/bank submission and immutable external reference. A timeout after submission is **uncertain**, not rejected and not safe to resubmit with a new identity. Bank acceptance is not bank settlement. A rail without an authoritative acceptance/status-query contract cannot use the two-stage acceptance posting below.
5. **Accepted for payment (Treasury → Payables → Books):** only after authenticated bank/provider acceptance, Treasury returns an acceptance fact tied to the Payables payment item. Payables records the state and emits a Payables-owned, immutable Books event. The proposed posting is **Dr Accounts Payable / Cr AP Payment Clearing**. This moves the supplier obligation into an in-transit clearing liability; it does not claim cash has left the bank. The clearing account must be an explicitly configured Books control account with a formally agreed owner and role. No account is inferred by name or code.
6. **Settled (Treasury → Books):** only after an imported statement line (or authenticated bank-feed item) with immutable provenance is explicitly matched to the exact Treasury execution and Payables payment item. Treasury emits a dedicated `TREASURY_PAYMENT_SETTLED` event. Books validates the accepted payment event/journal, item identity, amount, currency, entity/ledger, Treasury bank-account ownership and AP payment-clearing account ownership, then posts **Dr AP Payment Clearing / Cr Treasury Bank Control**. This requires a narrow fixed cross-module settlement contract; it must not weaken general `SUBLEDGER_API` ownership checks. Treasury records the Books event and journal IDs only after acknowledgement.
7. **Rejected before acceptance:** no AP or clearing journal. The item remains payable and is returned to a Payables exception state.
8. **Failed, cancelled or returned after acceptance:** do not rewrite the accepted event or its journal. A provider cancellation before bank debit, a bank return after debit, and a payment reversal are distinct external facts and must carry their own immutable evidence. Each requires a linked compensating Books event/journal that restores the supplier obligation and reverses the relevant clearing/bank effects exactly once. If the rail cannot provide enough evidence to distinguish these outcomes, retain an exception/uncertain state for operator resolution; do not infer a reversal.
9. **Reconciled:** Treasury owns the bank evidence/match; Payables owns invoice-to-payment allocation and remaining supplier balance; Books owns GL journals, control-account balances and final GL reconciliation. These are distinct reconciliation views.

### Important accounting gate

The existing `PAYABLES_PAYMENT_DISPATCHED` handler currently posts Dr AP / Cr cash/bank. It is not suitable for the proposed two-stage lifecycle. It must not be used for the internal Treasury hand-off or bank acceptance without being replaced by a fixed, validated payment-acceptance contract. The proposed clearing-account role and ownership must be approved before implementing either posting event.

### Initial alpha recommendation: statement-backed, one-stage settlement

The current source audit does not identify an implemented bank/provider acceptance acknowledgement or status-query contract. Therefore the recommended first alpha slice is **one-stage, statement-backed settlement**: keep the supplier obligation open in Payables through batch preparation, approval, and Treasury hand-off; do not post an acceptance journal or use an AP Payment Clearing account; post the supplier-payment journal only after Treasury has matched an imported statement line to the exact payment execution and Payables item. The fixed Books settlement contract would then validate and post the direct AP-to-Treasury-bank-control settlement, with the exact permitted journal shape and account ownership enforced in Books. This is the conservative default until a real rail proves it can reliably distinguish accepted, rejected, and uncertain submissions.

A later two-stage rail may add an accepted/in-transit state and AP Payment Clearing only after its external acceptance and status-query semantics are implemented and approved. That later capability must not be simulated by treating Treasury approval, a local status, or a manually entered provider reference as bank acceptance.

This recommendation removes the need to decide the AP Payment Clearing account for the initial alpha slice; it does **not** waive the need to approve the fixed Books settlement contract, Treasury bank-control ownership validation, initial rail/manual execution boundary, or return/reversal evidence model.

It also does not make existing invoice journals eligible for settlement automatically. Before the payment-item/settlement path is enabled, Books must enforce a fixed Payables invoice-posting contract (including a validated AP-owned control liability account and the required expense/tax treatment) and the settlement validator must confirm that the referenced source invoice journal satisfies that contract. The generic `PAYABLES_INVOICE_POSTED` fallback is not an acceptable substitute.

## 4. Stable identities and delivery

- Payables creates a durable payment-item ID and operation idempotency key once, inside the transaction that persists the item and its invoice allocation. It persists immutable source invoice Books inbox-event and journal references, plus append-only allocation/adjustment links sufficient to derive the remaining payable without reconstructing history.
- The Payables-to-Treasury command carries the Payables item ID, entity, ledger, currency, amount, supplier/remittance reference, effective date and immutable payload digest. Treasury persists the same source identity under a unique constraint scoped by trusted tenant/entity/ledger and producer identity.
- Treasury creates one durable execution ID and provider/bank idempotency reference. Retries reuse both; a timeout never creates a second payment. Where a rail offers status inquiry, an uncertain submission must be queried using the original provider identity before any further submission is considered.
- Books events use stable identities derived from the payment item and lifecycle transition, not from delivery attempts. Acceptance, settlement and each correction/reversal are distinct linked operations.
- Treasury's settlement event includes the exact Payables payment-item ID, Treasury execution ID, source acceptance event/journal IDs, matched statement import/line IDs, external bank reference, amount and currency. Raw statement rows remain in Treasury.
- Leasing's `PROVIDER_REMITTANCE_ACKNOWLEDGED` is emitted only after the settlement Books event/journal is acknowledged. It carries the same Payables payment-item identity plus the existing agreement/profile/deed/component identity and Books event/journal IDs. It creates no journal and does not alter a packaging-pool balance.

## 5. Initial implementation slice

The first production-capable vertical slice should deliberately support:

- one posted supplier invoice → one Payables payment item → one Treasury execution → one imported/matched statement line;
- exact full settlement amount in the ledger functional currency;
- one payment item per Treasury execution and one statement line per execution;
- required maker/checker and server-side permission checks;
- deterministic caller idempotency, transactional outboxes, authenticated producer identity and safe timeout/retry;
- for the initial one-stage alpha slice, one settlement journal only after statement-backed bank evidence is matched, using an explicitly configured and validated Books AP and Treasury bank-control contract; a separate acceptance journal and AP Payment Clearing account are deferred to a future rail with a tested external acceptance/status-query contract;
- rejection before acceptance and a linked, evidence-backed return/reversal after acceptance;
- Payables, Treasury and Books reconciliation references and end-to-end tests.

Multi-invoice/netted bank batches, partial payments, partial settlement, fees, FX, split/combined statement lines, payment returns with fees, and multi-beneficiary provider files are excluded from the first slice. They require explicit allocation and accounting contracts before implementation; do not approximate them with a batch total.

## 6. Decisions required before implementation

1. Confirm whether the intermediate AP Payment Clearing control account is owned by `entry.books.ap` and whether Books will expose a narrowly scoped Treasury settlement channel to clear that account against a Treasury-owned bank control account. The exact account role and permitted journal shape must be fixed in Books, following ADR-0016's validation pattern.
2. Confirm the exact external event that constitutes bank/provider acceptance and is sufficient to transfer the supplier liability from AP to AP Payment Clearing. If no reliable acceptance acknowledgement and status-query mechanism exists for a rail, keep AP open until statement-backed settlement and use a separately approved one-stage model for that rail.
3. Confirm the supported initial payment rail and its idempotent external submission/status-query semantics. Do not claim a live banking connector until one exists.
4. Confirm the evidence and accounting treatment for cancellation before debit, return after debit, bank reversal, and any associated fee or short payment. These must not be collapsed into one generic "returned" state.
5. Confirm the initial one-item/one-statement-line scope before adding multi-invoice netting or partial allocation.

## 7. Non-goals and safeguards

- No direct writes across Payables, Treasury or Books databases.
- No use of `TREASURY_TRANSFER_SETTLED` for supplier payments.
- No arbitrary caller-supplied GL account IDs, fallback account-name guessing, generic operational event, or posting-rule override for these fixed contracts.
- No journal on batch preparation, approval, or internal hand-off.
- No assertion that `RELEASED`, `ACCEPTED`, or a manually entered reference proves bank settlement.
- No reconstruction of missing historical payments or migration of user database records.
- No coupling to the new UI shell; implementation remains on the existing UI until the separate UI-v2 migration is ready.

## 8. Consequences

This proposal keeps one authoritative owner for each record family and transition. Payables remains the supplier subledger, Treasury remains the bank execution/evidence system, and Books remains the sole accounting authority. It also gives Leasing a stable supplier payment identity and the exact Books evidence it needs without inventing a parallel Treasury/Leasing payment journal.

The proposal intentionally does not close #229 or #132. Implementation and acceptance require the decisions in §6 and the matching producer/consumer conformance evidence under #129.
