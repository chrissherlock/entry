# Treasury bank statement CSV import

**Status:** Alpha interchange format, first supported bank-evidence path  
**Related:** [ADR-0016](../adr/0016-receivables-cash-settlement-across-treasury-and-books.md), [ADR-0017](../adr/0017-shared-csv-parsing.md), [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md), [Issue #197](https://github.com/chrissherlock/entry/issues/197), [Issue #132](https://github.com/chrissherlock/entry/issues/132)

## Purpose and evidence boundary

This import records bank-sourced statement lines in Treasury with immutable file and row provenance. A caller-created Treasury transaction or a caller-supplied `clearingStatus: "CLEARED"` is not bank evidence. An imported statement line is the evidence record; the line is linked to a Treasury transaction only after the account, bank reference, amount, type and dates agree.

The importer supports one Treasury account per CSV file. It does not connect to a bank, retrieve credentials, or prove that the CSV itself was downloaded directly from a bank. The operator is responsible for obtaining the statement from the institution and selecting the correct Treasury account.

CSV grammar and structural parsing are provided by the shared tokenizer in [ADR-0017](../adr/0017-shared-csv-parsing.md); this guide defines the Treasury-specific statement schema and validation rules.

## CSV format

UTF-8 CSV, optional UTF-8 BOM, maximum 5 MiB. Quoted commas, escaped quotes (`""`) and embedded newlines are supported. Header names are case-insensitive; no unknown or duplicate columns are allowed.

Required columns:

| Column | Meaning |
| --- | --- |
| `external_ref` | Stable bank transaction reference, unique per Treasury account |
| `posted_date` | Bank posting date, `YYYY-MM-DD` |
| `value_date` | Bank value date, `YYYY-MM-DD` |
| `amount_cents` | Non-zero signed integer cents; never decimal dollars |
| `currency` | ISO-style three-letter currency; must equal the Treasury account currency |
| `txn_type` | `RECEIPT`, `PAYMENT`, `TRANSFER_IN`, `TRANSFER_OUT`, `SWEEP`, `FEE`, `INTEREST_CREDIT`, `INTEREST_DEBIT`, or `FX_SETTLEMENT` |

Optional columns: `counterparty_name`, `description`.

Sign rules: receipts, transfer-ins and interest credits are positive; payments, transfer-outs, fees and interest debits are negative. Sweep and FX settlement rows may be either sign. Zero amounts are rejected.

Example:

```csv
external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description
BANK-2026-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"Example Customer","Invoice payment"
BANK-2026-002,2026-12-02,2026-12-02,-1500,AUD,FEE,"Example Bank","Monthly account fee"
```

## Provenance and reconciliation model

Treasury deliberately separates source evidence from operator decisions:

- treasury_statement_imports stores the original UTF-8 file content, file SHA-256, original filename, source format (CSV), parser version, importing actor/time and row count. The import record cannot be updated or deleted.
- treasury_statement_lines stores each bank line's normalized values, raw parsed field values, source line number and digest. The source/evidence columns cannot be updated or deleted. The transaction link and settlement state are operational projections.
- treasury_statement_matches stores append-only MATCH, UNMATCH and EXCLUDE decisions with actor, method, timestamp and reason. A correction appends a new decision; it does not erase prior decisions.
- treasury_reconciliations groups the lines from one imported statement into a dated operator work session. treasury_reconciliation_items provides the current per-line resolution projection.

A reconciliation session can be completed only when every statement line is matched or explicitly excluded with a reason. This means every imported line has a recorded Treasury disposition. It does **not** mean the Books GL bank reconciliation is complete or that a statement closing-balance tie-out has been performed. Books remains the owner of GL bank reconciliation and locked financial snapshots.

## API

All routes require the authenticated Treasury session and tenant context.

### Opening balances

The public Treasury account-creation API rejects non-zero `openingBalanceCents`. Opening balances must not be used as a shortcut to create cleared funds or bypass statement evidence. A controlled, statement-backed or migration-approved opening-balance workflow remains part of #132.

### Record an operational transaction

`POST /treasury/api/v1/transactions` records an operational transaction but cannot assert bank clearance or request a Books posting. The API defaults new transactions to `PENDING`; a caller-supplied `clearingStatus: "CLEARED"` is rejected with `BANK_EVIDENCE_REQUIRED`. The API does not accept caller-supplied `emitOutboxEvent` or posting-account overrides.

Only a matched imported statement line can move a transaction to `CLEARED`. Trusted internal opening-balance setup is a separate system-owned path.

### Import a statement

`POST /treasury/api/v1/statements/import-csv`

JSON body:

```json
{
  "accountId": 12,
  "fileName": "december-2026.csv",
  "csvText": "external_ref,posted_date,value_date,amount_cents,currency,txn_type\n..."
}
```

The actor is taken from the authenticated session, not the request body. The import retains the original CSV content and stores its SHA-256, filename, source format, parser version, actor, import time, row count and each row's raw parsed field values, normalized values, digest and line number. It creates a reconciliation session and one item per statement line.

For each row, Treasury:
- links to one existing operational transaction with the same account/reference only when type, signed amount and both dates agree; or
- stores the line as `UNMATCHED` without creating a transaction or changing Treasury balances when no exact existing transaction is found.

Ambiguous references, conflicting operational transactions, duplicate references within a file, overlapping previously imported references, unsupported types, invalid dates, currency mismatch and malformed CSV reject the entire batch. Unmatched rows are retained as evidence but do not affect balances until an operator explicitly resolves them. Re-importing the same file for the same account returns `DUPLICATE_STATEMENT_IMPORT`; importing an overlapping line returns `DUPLICATE_STATEMENT_LINE`. No partial batch is committed.

### Inspect imports and lines

- `GET /treasury/api/v1/statements/imports?accountId=12`
- `GET /treasury/api/v1/statements/imports/{importId}/lines?accountId=12`

Each imported line is either linked to exactly one Treasury transaction or remains `UNMATCHED`. An unmatched line is evidence only and has no balance effect. The transaction is bank-evidenced and marked cleared only through the import/match path.

### Review and complete the statement reconciliation session

- GET /treasury/api/v1/reconciliations?accountId=12
- GET /treasury/api/v1/reconciliations/{reconciliationId}
- POST /treasury/api/v1/statements/lines/{statementLineId}/exclude with {"reason":"..."} records an explicit operator exclusion.
- POST /treasury/api/v1/statements/lines/{statementLineId}/unmatch with a reason appends a correction decision. It is rejected if an accounting event or journal has already been emitted, or if the reconciliation session is complete.
- POST /treasury/api/v1/reconciliations/{reconciliationId}/complete completes a session only after every line is matched or excluded.

### Resolve an unmatched statement line

- `POST /treasury/api/v1/statements/lines/{statementLineId}/match` with `{"transactionId": 34}` links the line to an existing transaction after exact account, reference (or blank reference), type, amount and date checks.
- `POST /treasury/api/v1/statements/lines/{statementLineId}/create-transaction` deliberately creates a Treasury transaction from the imported bank line.

Both commands persist the authenticated actor and timestamp. Only a `MATCHED` line can be used for AR settlement.

### Settle an AR receipt

`POST /treasury/api/v1/statements/lines/{statementLineId}/settle-ar-receipt`

JSON body:

```json
{
  "sourceArReceiptEventId": 45
}
```

The command requires a positive `RECEIPT` line, a matched imported statement record, a mapped Treasury bank GL control account and an existing posted AR receipt event in the same entity and ledger. The requesting actor and timestamp are persisted from the authenticated session; the client cannot supply the actor. It creates the dedicated `TREASURY_AR_RECEIPT_SETTLED` outbox event. Books independently validates the source AR receipt journal, both control-account owners, amount and functional currency before posting the settlement journal.

Treasury marks the statement line `SETTLED` and the transaction `POSTED` only after Books acknowledges the journal. Transient delivery failures remain retryable through the outbox. A non-retryable Books rejection is visible in the outbox and does not change the statement line to settled.

### Outbox concurrency and recovery

Treasury delegates delivery and claim/lease management to the shared engine specified in [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md). The callback that updates Treasury settlement projections remains Treasury-owned.

Treasury claims each eligible outbox event immediately before delivery using a five-minute lease (bounded to 15 minutes). The claim token fences both acknowledgement and failure updates: a worker whose lease has expired cannot overwrite a newer worker's result. An abandoned claim becomes eligible again after expiry, and every retry reuses the event's original Books idempotency key. Books therefore returns the original journal for an already-committed event rather than creating a duplicate. A `claim_lost` dispatcher result means this worker no longer owns the event because another worker claimed or completed a later attempt; it is not itself a posting failure.

## Initial limitations

- One statement file covers one Treasury account.
- One statement line maps to at most one Treasury transaction; unresolved lines remain unmatched and do not affect balances.
- The first AR settlement path is one statement line to one posted AR receipt for the exact full amount in the ledger functional currency.
- Multi-receipt deposits, partial settlements, merchant fees netted from receipts, returns, FX, bank API feeds and automated credential management are not implemented by this CSV path.
- This is not the Books GL bank reconciliation workflow. Treasury owns bank statement evidence; Books owns GL reconciliation and final reconciliation snapshots.


### Shared outbox guarantees and troubleshooting (Issues #198–#204)

The Treasury adapter uses the common engine; it does not implement a separate delivery policy.

- **Acknowledgement:** Treasury only marks a settlement `SETTLED` when Books returns a valid positive `journalEntryId`. An HTTP 2xx response without that identifier is not an acknowledgement. The local Treasury settlement projection and shared outbox acknowledgement commit together.
- **Retry identity:** Every attempt uses the original outbox idempotency key. If Books committed but the response was lost, retry returns the original Books journal; do not create a replacement event or key.
- **Ordering:** Events are serialized per aggregate. A failed or dead-lettered predecessor blocks later events for that aggregate until it is safely replayed or explicitly superseded by a linked correction.
- **Leases:** The worker claims one event immediately before sending it. A five-minute Treasury lease is bounded by the shared engine's HTTP timeout and acknowledgement margin. A stale worker cannot overwrite a newer claim because all result updates require its exact claim token.
- **Attempts:** The attempt count increments when delivery starts durably. A worker crash after dispatch may have reached Books, so that attempt remains consumed; recovery retries with the same key.
- **Retries:** Transient and unknown outcomes use bounded exponential backoff with jitter. Permanent Books accounting rejections are dead-lettered and require authorized remediation.
- **Context and headers:** Entity and positive ledger context must be present and validated. Supplemental headers cannot override the idempotency, entity, ledger, trace or producer-authentication headers.

The source-side persisted status does not need a literal `leased` value. A `pending` or `failed` row with a valid claim token and future expiry is actively owned; expired claim metadata is eligible for fenced recovery. See [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0018](../adr/0018-shared-outbox-delivery-infrastructure.md) and the [developer outbox guide](../../devdocs/architecture/transactional-outbox-guide.md) for the full lifecycle diagrams and invariants.
