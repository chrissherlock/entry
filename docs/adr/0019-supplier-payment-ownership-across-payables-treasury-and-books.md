# ADR-0019: Supplier Payment Ownership Across Payables, Treasury and Books

- **Status:** Proposed — alpha execution and evidence boundary approved; fixed Books settlement contract and exception accounting remain implementation gates.
- **Date:** 2026-12-22
- **Tracks:** [#229](https://github.com/chrissherlock/entry/issues/229), [#132](https://github.com/chrissherlock/entry/issues/132)
- **Related:** [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)

## 1. Context and source audit

The current source has four disconnected or incomplete pieces:

- Payables now owns supplier invoices, immutable payment items and append-only payment-batch audit events. Merged PR #563 adds one full-outstanding-balance invoice item per batch, derives the batch total from that item, requires a matched/approved/Books-posted invoice with Books event and journal provenance, and enforces maker/checker plus ledger scope. This is preparation only: no Payables-to-Treasury hand-off or external payment execution exists.
- Treasury owns `treasury_payments` with its own beneficiary, amount and approval state. It has no durable source Payables payment-item identity, external provider instruction reference, or implemented bank transmission/acceptance lifecycle. The current service exposes payment initiation and maker/checker approval, but no release/submission transition or durable external-execution record; the schema's `RELEASED` status is therefore not evidence of an implemented release workflow.
- Books has a `PAYABLES_PAYMENT_DISPATCHED` fallback handler that debits AP and credits a cash/bank asset. No current Payables producer emits it. That handler does not represent statement-backed settlement evidence and must not be wired to an internal Payables-to-Treasury hand-off.
- The fixed Payables invoice-posting prerequisite is now implemented in merged PR #562: Books requires an explicit trusted `entry.books.ap / PAYABLES_INVOICE_POSTED` rule, validates the AP-owned liability control account, independently validates integer-cent net/tax/gross values, and posts the configured net expense/asset, input-tax asset and gross AP liability lines. The first slice is limited to one configured tax rate and one input-tax asset per invoice; mixed rates and line-level tax allocations remain unsupported. Payables retains the acknowledged Books event and journal IDs (PR #561). This makes newly posted invoices conform to the implemented contract; historical invoices with missing event provenance remain ineligible. Settlement must still validate the referenced source journal against the fixed contract rather than trusting a status flag.

For the first supported invoice-posting slice, Books should use its existing configured posting-rule mechanism rather than introduce another account-selection mechanism. The Books rule must be keyed to the trusted `entry.books.ap` producer and `PAYABLES_INVOICE_POSTED`, with an explicit debit-side expense/asset account and an active, non-contra liability control account owned by `entry.books.ap` on the credit side. No regex/name fallback is acceptable for this event.

The initial aggregate invoice contract is deliberately limited to one configured tax rate and one input-tax account per invoice:
- Payables supplies integer-cent `subtotalCents`, `taxCents`, and `amountCents` (gross), with `subtotalCents + taxCents === amountCents`; Books independently validates every value and the equality.
- A non-tax invoice must use an explicit non-tax posting rule and have `taxCents === 0`.
- A taxable invoice must use a Books `TAX_EXCLUSIVE` rule with a positive configured rate and an active debit-normal asset tax account. Books calculates expected tax from the net subtotal using the defined integer-cent rounding rule and rejects any mismatch; it does not trust Payables' tax calculation.
- The resulting journal is Dr expense/asset net subtotal, Dr input-tax asset tax amount, Cr AP control liability gross total. For a non-tax invoice it is Dr expense/asset gross total and Cr AP control liability gross total.
- Mixed tax rates, multiple tax codes, non-recoverable GST, GST-free/exempt classification and line-level allocations remain unsupported until Payables captures invoice lines and Books validates versioned tax-code provenance. They must not be approximated by a single aggregate rate.

This is a bounded first step, not a general tax engine replacement. It preserves the existing posting-rules authority and makes unsupported invoice tax classifications fail closed.

Existing status labels such as `RELEASED` or `SETTLED` are not, by themselves, proof of external bank acceptance or statement-backed settlement. A handler is not evidence of a producer. A batch header is not a payment instruction. A Treasury approval is not proof of bank acceptance or settlement. The current Treasury payment schema also does not establish a live banking connector. The existing statement CSV path stores immutable uploaded-file and parsed-line provenance, but its operational guide explicitly says it does not verify that the CSV was downloaded directly from the bank; the operator is responsible for obtaining and uploading it. The current unmatched-line workflow also records a manual match decision by one actor, not a distinct second-person settlement approval. Accordingly, this path provides traceable operator-supplied evidence, not cryptographic bank-source attestation or independent approval of the match.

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

1. **Prepared (Payables) — implemented for the initial preparation slice:** a payment batch contains an immutable payment item referencing a matched, approved and Books-posted supplier invoice. PR #563 deliberately limits the first slice to exactly one item per batch and the full invoice balance; partial allocation is rejected. The invoice row retains the Books inbox event and journal IDs from its posting acknowledgement (PR #561), and item creation fails closed if either is absent. A unique active-invoice index and transaction prevent duplicate active allocation. Batch totals are database-derived. The later settlement implementation must extend the payable-balance calculation to include linked settlement, credit-adjustment and return/reversal records; those lifecycle records are not yet implemented.
2. **Approved (Payables) — implemented for preparation:** maker/checker approval is persisted, the preparer cannot approve, and the invoice/allocation is revalidated at approval. Approval authorizes a future hand-off only; it is not bank dispatch, acceptance, settlement or a journal.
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

- Payables now creates a durable payment-item ID and stable item idempotency key inside the transaction that persists the invoice allocation. The source invoice's Books inbox-event and journal references remain on the invoice row and are required for item eligibility. A Treasury hand-off command, Treasury-side unique source identity, and append-only settlement/adjustment links remain future work; do not describe them as implemented.
- The Payables-to-Treasury command carries the Payables item ID, entity, ledger, currency, amount, supplier/remittance reference, effective date and immutable payload digest. Treasury persists the same source identity under a unique constraint scoped by trusted tenant/entity/ledger and producer identity.
- Treasury creates one durable execution ID and provider/bank idempotency reference. Retries reuse both; a timeout never creates a second payment. Where a rail offers status inquiry, an uncertain submission must be queried using the original provider identity before any further submission is considered.
- Books events use stable identities derived from the payment item and lifecycle transition, not from delivery attempts. Acceptance, settlement and each correction/reversal are distinct linked operations.
- Treasury's settlement event includes the exact Payables payment-item ID, Treasury execution ID, source acceptance event/journal IDs, matched statement import/line IDs, external bank reference, amount and currency. Raw statement rows remain in Treasury.
- Leasing's `PROVIDER_REMITTANCE_ACKNOWLEDGED` is emitted only after the settlement Books event/journal is acknowledged. It carries the same Payables payment-item identity plus the existing agreement/profile/deed/component identity and Books event/journal IDs. It creates no journal and does not alter a packaging-pool balance.

## 5. Initial implementation slice and implementation status

The Payables preparation foundation and fixed Books invoice-posting contract are merged. The end-to-end Treasury/settlement slice is not yet implemented. Once the remaining decisions are approved, the first production-capable vertical slice should deliberately support:

- one posted supplier invoice → one Payables payment item → one Treasury execution → one imported/matched statement line;
- exact full settlement amount in the ledger functional currency;
- one payment item per Treasury execution and one statement line per execution;
- required maker/checker and server-side permission checks;
- deterministic caller idempotency, transactional outboxes, authenticated producer identity and safe timeout/retry;
- for the initial one-stage alpha slice, one settlement journal only after statement-backed bank evidence is matched, using an explicitly configured and validated Books AP and Treasury bank-control contract; a separate acceptance journal and AP Payment Clearing account are deferred to a future rail with a tested external acceptance/status-query contract;
- rejection before acceptance and a linked, evidence-backed return/reversal after acceptance;
- Payables, Treasury and Books reconciliation references and end-to-end tests.

Multi-invoice/netted bank batches, partial payments, partial settlement, fees, FX, split/combined statement lines, payment returns with fees, and multi-beneficiary provider files are excluded from the first slice. They require explicit allocation and accounting contracts before implementation; do not approximate them with a batch total.

## 6. Decisions required before Treasury/settlement implementation

The approved alpha boundary is manual external bank execution plus operator-uploaded statement evidence and independent approval of the statement match. The model remains one-stage and statement-backed. The two-stage AP Payment Clearing and provider-acceptance decisions are explicitly deferred. The fixed Books settlement contract and exception accounting below remain implementation gates.

1. **Approve the fixed one-stage Books settlement contract:** the only permitted initial journal is Dr the validated AP-owned liability control account / Cr the validated Treasury-owned bank control account, for the exact full payment-item amount and currency. Books must validate the source invoice event/journal against the fixed PR #562 invoice-posting contract, the Payables item identity and allocation, entity/ledger scope, and the Treasury bank-account/control-account ownership. The settlement entry must be a narrow Books-owned internal contract, not a generic SUBLEDGER_API ownership exception.
2. **Execution boundary — approved:** alpha uses an externally initiated/manual bank transfer recorded in Treasury. Entry does not transmit funds or claim automated bank/provider connectivity. Treasury records the operator's execution declaration and reference as operational metadata only; it does not treat that declaration as settlement evidence. Keep the boundary adapter-ready so a future named connector can be added without changing Payables ownership or the Books settlement contract.
3. **Statement evidence and independent approval — approved for alpha:** an operator-uploaded bank statement CSV is acceptable as the initial evidence source, provided the original uploaded file and parsed-line provenance are retained. It is not represented as bank-authenticated. A statement line must be matched to exactly one Treasury execution and one Payables item by an authorized operator, then independently approved by a different authorized actor before Treasury emits the Books settlement event. The execution declaration, typed bank reference, or matcher's decision alone must never trigger settlement. Enforce maker/checker at the service and database layers; preserve append-only match and approval decisions, and fail closed on changed evidence, duplicate links, amount/currency/scope mismatch, or self-approval.
4. **Confirm exception treatment:** cancellation before debit, return after debit, bank reversal, bank fees and short payments require distinct evidence and linked compensating records. The first slice may fail closed into an exception state where the evidence or accounting treatment is not yet supported.
5. **Confirm the already implemented first-slice boundary:** one full-balance invoice item, one Treasury execution, one statement line, in the ledger functional currency. Multi-invoice netting, partial payments/settlement, FX and split/combined statement lines remain excluded.
6. **Defer the two-stage rail decisions:** only if a future rail supplies authoritative acceptance and status-query semantics should we decide the owner/role of AP Payment Clearing and the exact acceptance journal Dr AP / Cr AP Payment Clearing. Treasury approval, local ACCEPTED state or a manually entered reference is not sufficient evidence.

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
