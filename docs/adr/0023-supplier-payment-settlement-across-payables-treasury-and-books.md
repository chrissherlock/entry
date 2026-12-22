# ADR-0023: Supplier Payment Settlement Across Payables, Treasury and Books

- **Status:** Proposed
- **Date:** 2026-12-22
- **Tracks:** [Issue #589](https://github.com/chrissherlock/entry/issues/589), [Issue #591](https://github.com/chrissherlock/entry/issues/591)
- **Related:** [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md), [ADR-0010](0010-transactional-outbox-and-financial-event-delivery-lifecycle.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md), [Issue #229](https://github.com/chrissherlock/entry/issues/229), [Issue #132](https://github.com/chrissherlock/entry/issues/132), [Issue #489](https://github.com/chrissherlock/entry/issues/489)

## Context

Entry currently has three distinct records that must not be conflated:

1. Payables' approved supplier payment batch and immutable payment item.
2. Treasury's outbound payment instruction and the later bank transaction/statement evidence.
3. Books' authoritative supplier invoice posting and eventual settlement journal.

The existing PAYABLES_PAYMENT_DISPATCHED Books handler debits an AP liability and credits a cash/bank asset, but the accounting-posting-rules register confirms that no current Payables producer for this event was verified. Its name and handler do not establish that a payment has settled.

Treasury's existing TREASURY_TRANSFER_SETTLED event is an internal asset-to-asset transfer and cannot clear a supplier liability. Treasury's TREASURY_AR_RECEIPT_SETTLED contract is a fixed bank-side Receivables settlement under ADR-0016; it is a useful precedent for evidence, idempotency and narrow cross-module posting, but it has the opposite source-accounting relationship and must remain unchanged.

The inspected implementation also exposes an operational gap: treasury_payments stores the outbound payment instruction and approval state, while treasury_transactions and treasury_statement_lines store bank transactions and statement matches. There is no current canonical relationship from a Payables payment item to a Treasury payment, outgoing Treasury transaction, imported statement line and Books settlement result. Treasury's current initiatePayment() and approvePayment() functions do not themselves prove that a bank transfer occurred.

Payables currently supports one full-balance invoice item per payment batch. It derives the reserved item amount from the invoice total and existing active allocations. The inspected Payables schema does not provide a supplier credit-note/credit-memo allocation lifecycle or a general partial-payment allocation model. Books' current Payables invoice event posts the original AP liability; the posting catalogue does not verify a current Payables payment producer or invoice-specific AP adjustment event.

## Decision

### 1. Keep the three authorities separate

- **Payables** owns supplier, invoice, approved payment batch, payment item, and the invoice-to-payment allocation identity.
- **Treasury** owns the payment instruction, external execution record, bank transaction, statement import and line evidence, match decisions, and settlement determination.
- **Books** owns the AP control account, bank control account, posting policy, ledger-event inbox, settlement register, journal and accounting-period decision.

A Payables approval or Treasury payment approval is not a cash movement. An operator's declaration that a transfer was made is not bank evidence. A matched statement line is not by itself sufficient until Treasury has verified that it is the exact outgoing payment and that all identities, amount and currency agree.

### 2. Recognise AP settlement only after bank-evidenced settlement

For the initial manual-execution workflow, Books clears the supplier AP liability only after Treasury has:

1. accepted the approved Payables payment item through the authenticated Payables-to-Treasury handoff;
2. created or linked the corresponding Treasury outbound payment instruction;
3. recorded the external execution reference as an operational fact (this declaration does not settle AP);
4. matched the resulting outgoing bank transaction to an immutable imported statement line;
5. independently approved the statement match under Treasury's segregation-of-duties policy; and
6. verified the exact payment item, invoice, supplier/beneficiary, amount, currency, entity and ledger.

The final step is a Treasury-owned settlement event to Books. Approval, handoff, release/execution declaration, statement import without a match, and an unapproved match must not post the AP settlement.

The initial workflow uses manual external bank execution. It does not transmit payment instructions to a bank, claim a live bank API, or treat operator-supplied CSV as cryptographically authenticated bank-origin evidence. The CSV's immutable source content, digest, parser provenance and append-only match decisions are evidence of what the operator imported and matched; they are not proof of the source download's authenticity.

### 3. Use a Treasury-owned event

The provisional event name is **TREASURY_AP_PAYMENT_SETTLED**, version 1.

Treasury owns the bank evidence and is the producer of the final settlement fact. The TREASURY_ prefix maps to the signed entry.treasury producer namespace. Do not emit PAYABLES_PAYMENT_DISPATCHED from Treasury: the PAYABLES_ namespace is reserved for entry.books.ap. Do not use TREASURY_TRANSFER_SETTLED, which remains an internal Treasury asset transfer.

The event is a fixed Books-owned contract, not a configurable generic two-line posting rule. The final event name/version and schema must be registered in the trusted producer inventory and Books supported event catalogue before implementation.

### 4. Required event identity and evidence

The event must carry or unambiguously reference the following immutable identities. All identifiers are scoped by canonical entity and Books ledger, and the Treasury producer identity includes its verified module GUID.

| Domain | Required identity/provenance |
|---|---|
| Payables | Payment batch ID, payment item ID, invoice ID, supplier ID, batch/item idempotency key, approved batch identity, and the authenticated Payables handoff event identity/payload digest. |
| Original Books invoice | PAYABLES_INVOICE_POSTED ledger-event ID and its journal-entry ID, separately; original Payables module GUID; invoice amount and currency. |
| Treasury payment | Treasury payment ID, source Treasury account ID, external execution reference/declaration identity, and the canonical Payables item/batch references persisted at handoff. |
| Treasury bank transaction | Treasury transaction ID, transaction type PAYMENT, exact signed amount, external reference, posting/value dates and clearing state. |
| Statement evidence | Statement import ID, source file SHA-256, source format/parser version, statement line ID, parsed-record digest, line number, signed amount, currency, external reference and value date. |
| Books settlement result | Treasury event idempotency key; Books ledger-event ID; Books journal-entry ID; Books settlement-register ID. Event ID and journal ID are distinct identifiers. |

Treasury must verify the authenticated Payables handoff before creating its canonical payment linkage. Books trusts the signed Treasury settlement event as the settlement producer, but must independently validate the referenced original Payables invoice event and journal in its own ledger. The handoff event identity and payload digest preserve the upstream provenance chain; they are not a substitute for Books verifying its own invoice posting.

Books must not query or depend on a live Payables database at settlement time. Cross-database consistency is established through the signed handoff and Treasury's immutable accepted-handoff record, with stable identifiers and payload digest carried through to the settlement event.

#### Required version-1 event payload shape

The following is the required semantic shape. The final transport envelope continues to supply the signed producer identity, idempotency key, request ID, entity and ledger context; those values must not be trusted from duplicate body fields.

```json
{
  "contractVersion": 1,
  "payables": {
    "paymentBatchId": 0,
    "paymentItemId": 0,
    "invoiceId": 0,
    "supplierId": 0,
    "paymentItemIdempotencyKey": "string",
    "handoffEventId": "string",
    "handoffPayloadSha256": "64-character lowercase SHA-256"
  },
  "booksInvoice": {
    "ledgerEventId": 0,
    "journalEntryId": 0,
    "amountCents": 0,
    "currency": "AUD"
  },
  "treasuryPayment": {
    "paymentId": 0,
    "treasuryAccountId": 0,
    "executionReference": "string",
    "executionRecordedAt": "ISO-8601 timestamp"
  },
  "treasuryTransaction": {
    "transactionId": 0,
    "amountCents": 0,
    "currency": "AUD",
    "externalReference": "string",
    "valueDate": "YYYY-MM-DD"
  },
  "statementEvidence": {
    "statementImportId": 0,
    "statementFileSha256": "64-character lowercase SHA-256",
    "sourceFormat": "CSV",
    "parserVersion": "string",
    "statementLineId": 0,
    "lineNumber": 0,
    "parsedRecordSha256": "64-character lowercase SHA-256",
    "signedAmountCents": 0,
    "currency": "AUD",
    "externalReference": "string",
    "valueDate": "YYYY-MM-DD"
  }
}
```

All numeric IDs and cent values are positive safe integers except statementEvidence.signedAmountCents, which must be negative for an outgoing bank debit; its absolute value must equal the positive Payables, Books and Treasury payment amount. Currency and value date must agree across all applicable records. String IDs such as the Payables handoff event identity must be immutable source identifiers, not display labels.

The Books invoice event ID and journal-entry ID are both required and must not be substituted for one another. The Books ledger-event inbox currently retains a payload hash rather than the full original payload. Therefore the Books implementation must persist a minimal immutable Payables invoice provenance record at invoice posting time (invoice ID, supplier ID, original event ID, journal ID, amount/currency, entity/ledger and Payables module GUID), or introduce an equivalently authoritative Books-owned source record. The settlement handler must validate the referenced invoice identity against that Books-owned provenance; it must not infer invoice identity from free text or rely solely on Treasury repeating an ID.



### 5. Initial accounting treatment and strict scope

The initial journal is exactly:

| Account | Debit | Credit |
|---|---:|---:|
| Entry.Payables-owned AP liability control account | Exact settled amount | — |
| Entry.Treasury-owned bank/cash asset control account | — | Exact settled amount |

The account IDs are resolved and validated by Books from its own governed control-account configuration and the source invoice/verified Treasury account mapping. The Treasury event must not supply arbitrary journal lines or select an arbitrary AP account.

Initial scope is deliberately limited to:

- one approved Payables batch;
- one immutable payment item;
- one supplier invoice;
- one full-balance payment;
- one Treasury payment instruction and one external execution;
- one outgoing Treasury bank transaction;
- one imported statement line;
- one functional currency matching the Books ledger;
- exact integer-cent equality at each boundary.

The amount must equal the original posted invoice's AP control credit for this initial vertical slice. Books must verify that the source invoice journal is still authoritative, is not voided/reversed, and contains exactly the expected AP control credit. A settlement must not exceed or silently differ from that source amount.

**Not supported by this first contract:** partial payments, multiple invoices in one batch, consolidated/net remittances, withholding, discounts, fees netted from the payment, foreign exchange, supplier credit notes/credit memos, invoice adjustments, or split/combined statement lines. These cases require explicit source-subledger allocation and accounting contracts. They must be rejected or held for manual resolution; do not infer a residual balance by subtracting unrelated aggregate AP control-account activity.

The current Payables implementation has no invoice-specific credit-note/adjustment lifecycle. Consequently, the first implementation must not claim to calculate a general live invoice open balance. It supports the current full-gross invoice slice only. If a credit, adjustment, prior payment or other invoice-specific balance-changing transaction exists, the item must not be settled under this contract until a separately specified allocation model exists.

### 6. Narrow cross-module control-account authority

The normal SUBLEDGER_API ownership rule remains unchanged. Treasury cannot post arbitrary entries to Payables control accounts.

Books may add one typed internal settlement contract for this exact event and exact direction:

- debit an active, non-contra, credit-normal liability control account owned by entry.books.ap;
- credit an active, non-contra, debit-normal asset control account owned by entry.treasury.

Both ownerships, module identities/GUIDs, entity, ledger, account types, control-account flags, amount and currency must be validated independently. The AP account must be the account used by the referenced invoice posting; the bank account must be the Treasury account's Books mapping verified for the signed Treasury module instance.

The internal CROSS_MODULE_SETTLEMENT channel is not selectable through an HTTP field, event payload or generic posting-rule configuration. The new typed contract must not weaken or modify the existing Treasury-to-AR contract in ADR-0016.

### 7. Idempotency, atomicity and identifiers

Books must validate the event, create the journal, insert the settlement register and persist the ledger-event inbox acknowledgement in one database transaction. A retry with the same idempotency key and identical payload returns the original Books event ID and journal-entry ID. Reuse of the key with a different payload is a conflict.

Enforce unique settlement use for each:
- Payables payment item;
- Treasury module instance + Treasury payment;
- Treasury module instance + outgoing Treasury transaction;
- Treasury module instance + statement import + statement line.

The uniqueness scope includes entity and ledger. A statement line cannot settle two payments; a payment cannot consume two statement lines; a Payables item cannot be settled twice. The Treasury outbox marks the event posted only after Books returns its durable acknowledgement. Lost acknowledgements are retried with the same key and must return the original result.

Do not overload journal_entry_id with the Books event ID, Treasury transaction ID, or any other identifier. Persist and expose each identity in its owning domain.

### 8. Returned, rejected, uncertain and reversed payments

- **Rejected before execution:** no Books settlement journal. Payables/Treasury workflow records the rejection and releases or voids the reservation through its authorised state transition.
- **Uncertain external execution:** remain in an explicit unresolved state. Do not retry an external transfer blindly and do not post AP settlement until evidence resolves the outcome.
- **Bank statement match rejected or corrected before posting:** append a Treasury match decision; do not emit a settlement event.
- **Payment returned after settlement:** preserve the original settlement and journal. Treasury records the returned bank transaction and emits a separately typed, linked return/reversal fact only after bank evidence. Books posts a linked compensating journal restoring AP and reversing the bank effect, subject to the approved period policy.
- **Correction:** never mutate or delete a posted journal or settlement register. Use linked compensating events/journals and preserve original evidence.

The exact return event name, payload, posting date/period behaviour and whether the supplier liability is reopened automatically or through a Payables exception workflow must be specified before return/reversal implementation. This is a separately tracked design dependency [#594](https://github.com/chrissherlock/entry/issues/594), nested under #591. The initial settlement contract must not be marked accepted until the return/reversal boundary and the non-settlement exception states are explicitly resolved.

### 9. Required implementation sequence

1. Complete this contract and obtain agreement on the event schema and accounting scope (#591).
2. Implement the event-specific cross-module AP settlement authority (#592, coordinated with #489).
3. Implement the Books handler and immutable settlement register (#593).
4. Implement canonical Payables payment-item handoff to Treasury (#588).
5. Link Treasury execution, statement evidence and settlement to the canonical Payables item (#590).
6. Integrate and refresh the existing bank-evidenced provider-remittance work in PR #556 only after these dependencies are satisfied.

The ordering of #588 and #590 implementation may be refined when their exact dependency graph is reviewed, but neither may bypass the signed handoff or Books settlement contract.

## Consequences

- Supplier AP remains outstanding until bank-evidenced settlement is approved by Treasury and posted by Books.
- Treasury payment approval and operator-declared execution cannot prematurely clear AP.
- The existing generic Treasury transfer and Treasury-to-AR settlement contracts retain their existing meanings.
- The initial vertical slice is auditable and deliberately narrow; unsupported payment adjustments and complex remittance patterns are held rather than guessed.
- Books remains the sole authority for the supplier settlement journal and its identifiers.

## Acceptance checklist

- [ ] Treasury-owned event name/version and payload schema are approved and registered.
- [ ] The signed Payables handoff provenance is linked to the exact Treasury payment and statement evidence.
- [ ] Accounting point is bank-evidenced settlement, not approval, handoff or operator declaration.
- [ ] Full-balance-only scope and explicit exclusions are reflected consistently in module specifications.
- [ ] Books validates the original invoice event/journal and exact AP liability line.
- [ ] Treasury bank account and Payables AP account ownership are both governed and verified.
- [ ] Event-specific cross-module authority is narrow and preserves ADR-0016.
- [ ] Event ID, journal ID and settlement-register ID remain distinct.
- [ ] Duplicate, uncertain, returned and corrected payment behaviour is specified.
- [ ] #588, #590, #592, #593 and PR #556 can implement against this contract without inventing missing semantics.
