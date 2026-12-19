# ADR-0016: Receivables Cash Settlement Across Treasury and Books

- **Status:** Accepted & Implementing
- **Date:** 2026-12-19
- **Tracks:** Issue [#132](https://github.com/chrissherlock/entry/issues/132)
- **Related:** [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0017](0017-shared-csv-parsing.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)

## Context

Receivables recognises a customer receipt by posting:

- Debit the AR-owned **AR Cash Clearing** control account.
- Credit the AR-owned **Unapplied Customer Cash** control liability.

That entry recognises the customer's payment obligation as received by the subledger, but it does not prove that the money has reached a bank account. Treasury owns bank accounts, bank transactions, statement provenance and cleared/value-dated balances. Books owns the general ledger and GL bank reconciliation.

The current implementation leaves these records disconnected. Treasury's generic `TREASURY_TRANSFER_SETTLED` event cannot safely represent settlement of an AR receipt. Posting a Treasury-originated event directly to the AR-owned clearing account would also violate ADR-0006's control-account ownership guard. That guard must not be weakened. The first supported CSV statement-import path now persists file and row provenance, rejects duplicate/overlapping bank references, and links statement lines to Treasury transactions. It is an operator-uploaded bank statement format, not a live bank connector or cryptographic proof of source download.

## Decision

### 1. Preserve the three authorities

- **Receivables** owns the receipt, its customer allocation lifecycle and the original `AR_CASH_RECEIVED` event.
- **Treasury** owns the bank account, bank transaction, bank-side evidence, cleared status and Treasury outbox event.
- **Books** owns the settlement journal, the cross-module control-account validation, idempotency/settlement register and GL reconciliation.

A Treasury settlement is not a second AR receipt and must not change the receipt's unapplied-cash liability. It clears the AR Cash Clearing asset against the bank asset.

### 2. Use a dedicated trusted settlement event

Treasury emits `TREASURY_AR_RECEIPT_SETTLED` only for a cleared positive bank receipt explicitly linked to an already-posted AR receipt.

The event may be emitted only after Treasury has matched the bank transaction to an imported statement line (or an authenticated bank-feed item) with immutable source provenance. A caller-supplied `clearingStatus: 'CLEARED'`, free-text reference, or manually entered transaction is not sufficient evidence by itself. The CSV import and match path is specified in [the Treasury bank statement import guide](../operations/treasury-bank-statement-import.md); the settlement command requires a line persisted by that path and fails closed otherwise.

The event identifies:

- The Books `ledger_events_inbox.id` for the original `AR_CASH_RECEIVED` event.
- The Treasury transaction ID and Treasury account ID.
- The mapped Treasury bank GL account ID (read from Treasury's persisted account mapping, never accepted as an arbitrary GL account supplied by the caller).
- The exact integer-cent amount, effective date and currency.
- The Treasury module instance identity and normal tenant/entity/ledger context supplied by the signed outbox dispatch.

The Treasury producer must be verified by the existing module-dispatch signature. Generic `TREASURY_TRANSFER_SETTLED` remains reserved for actual Treasury-to-Treasury transfers; it must not be used as an AR settlement shortcut.

### 3. Books validates the source receipt and both control-account roles

Before posting, Books must verify all of the following inside the same database transaction that records the settlement:

1. The referenced Books inbox event exists, is `AR_CASH_RECEIVED`, was emitted by `entry.books.ar`, and belongs to the same entity and ledger.
2. Its journal is still the authoritative source receipt journal and contains the expected debit to an active AR-owned cash-clearing asset and credit to an active AR-owned unapplied-cash liability.
3. The settlement amount exactly equals the original receipt amount for this initial one-to-one settlement path.
4. The mapped bank GL account is an active Treasury-owned cash/bank asset control account in the same ledger. If its owner is pinned to a module instance, the signed Treasury module GUID must match.
5. The AR clearing account is derived from the source receipt journal; the Treasury caller cannot choose or substitute it.
6. The Treasury account currency and event currency match the ledger's functional currency. FX/net settlement is not inferred or silently converted.

The resulting journal is exactly:

| Account | Debit | Credit |
| :--- | ---: | ---: |
| Treasury bank GL control account | receipt amount | — |
| AR Cash Clearing control account | — | receipt amount |

### 4. Add a narrowly scoped cross-module posting channel

ADR-0006's normal `SUBLEDGER_API` rule remains unchanged: a producer may post only to its own control accounts.

Books may use a dedicated internal `CROSS_MODULE_SETTLEMENT` channel for this event only. It must accept exactly the two validated control-account lines above, with the Treasury bank account debited and the source receipt's AR Cash Clearing account credited. It must reject additional control-account lines, reversed direction, mismatched owners, mismatched module GUIDs, non-control accounts, wrong account roles, or any call without the internally constructed settlement contract.

This channel is not a general cross-module posting permission and is not selectable through an HTTP request or event payload.

### 5. Make settlement atomic and idempotent

Books records a settlement register entry and its journal in the same transaction. Enforce uniqueness for both the source AR receipt event and the Treasury transaction identity (including tenant/entity, ledger and Treasury module instance). Replays with the same idempotency key and payload return the original result; attempts to settle an already-settled receipt or reuse a Treasury transaction for another receipt fail with a stable non-retryable diagnostic.

The Treasury outbox row and transaction are marked posted only after Books acknowledges the journal. A timeout after Books commits is safe to retry through the same idempotency key.

### 6. Model statement evidence, match decisions and reconciliation separately

Treasury persists three distinct layers:

1. **Statement import evidence** (treasury_statement_imports): original UTF-8 source content, SHA-256, filename, source format, parser version, importing actor/time and row count. Import evidence is immutable.
2. **Statement line evidence** (treasury_statement_lines): source import and line number, bank reference, signed amount, dates, currency, counterparty/narration, parsed-record digest and raw parsed field values. Evidence columns are immutable. Mutable transaction/settlement columns are projections for current operational state, not replacements for the source record.
3. **Match decisions** (treasury_statement_matches): append-only MATCH, UNMATCH and EXCLUDE decisions with actor, method, timestamp and reason. Corrections append a new decision; they do not rewrite prior decisions. Unmatching is blocked after an accounting event/journal has been emitted.

Each import creates a **Treasury reconciliation session** (treasury_reconciliations) and one item per statement line (treasury_reconciliation_items). The session records the statement date range and operator lifecycle. A session can be completed only when every line has been matched or explicitly excluded with a reason. Completion means all imported lines have an accounted-for Treasury disposition; it is **not** the Books GL bank reconciliation or a statement-balance tie-out. Books continues to own GL matching and locked financial reconciliation snapshots under ADR-0008.

CSV parsing stores the original file and raw field values alongside normalized values. source_format and parser_version make the ingestion mechanism/version explicit so future OFX, QFX, MT940, camt.053 and bank-feed adapters can write to the same provenance model without pretending their source formats are CSV. The CSV grammar is provided by the shared tokenizer in ADR-0017; Treasury owns the statement schema and financial validation. Outbox delivery uses the shared engine specified by ADR-0018; Treasury retains only its domain-specific settlement callback.

### 7. Relationship model and end-to-end flow

The following model distinguishes immutable source evidence, the current operational match projection, the append-only decision history and the reconciliation work session. Foreign-key relationships are within the Treasury tenant database unless explicitly shown as a cross-module event boundary.

#### Treasury evidence and reconciliation relationships

```mermaid
erDiagram
    TREASURY_ACCOUNT ||--o{ STATEMENT_IMPORT : receives
    STATEMENT_IMPORT ||--|{ STATEMENT_LINE : contains
    STATEMENT_IMPORT ||--|| RECONCILIATION : opens
    RECONCILIATION ||--|{ RECONCILIATION_ITEM : tracks
    STATEMENT_LINE ||--|| RECONCILIATION_ITEM : disposition
    STATEMENT_LINE ||--o{ MATCH_DECISION : records
    TREASURY_TRANSACTION o|--o{ MATCH_DECISION : referenced_by
    TREASURY_ACCOUNT ||--o{ TREASURY_TRANSACTION : owns
    TREASURY_TRANSACTION o|--o| STATEMENT_LINE : current_match

    TREASURY_ACCOUNT {
        int id PK
    }
    STATEMENT_IMPORT {
        int id PK
        int account_id FK
        string file_sha256
        string source_format
        string parser_version
        string imported_by
    }
    STATEMENT_LINE {
        int id PK
        int import_id FK
        int account_id FK
        int transaction_id FK
        string raw_record_json
        string parsed_record_sha256
        string status
    }
    MATCH_DECISION {
        int id PK
        int statement_line_id FK
        int transaction_id FK
        string decision
        string match_method
        string actor
        string reason
    }
    RECONCILIATION {
        int id PK
        int account_id FK
        int import_id FK
        string status
        string period_start
        string period_end
    }
    RECONCILIATION_ITEM {
        int id PK
        int reconciliation_id FK
        int statement_line_id FK
        int transaction_id FK
        int latest_match_id FK
        string status
    }
    TREASURY_TRANSACTION {
        int id PK
        int account_id FK
        string clearing_status
        string reconciliation_status
        int journal_entry_id
    }
```

Important cardinalities and semantics:

- One Treasury account has many imports and many operational transactions.
- One import contains one or more statement lines and opens exactly one reconciliation session. Each statement line has exactly one reconciliation item in that session.
- A statement line may accumulate many match decisions over time. Its transaction_id, status and the reconciliation item's latest_match_id are current-state projections; the decision table is the durable history.
- A MATCH decision references the Treasury transaction it selected. Later UNMATCH or EXCLUDE decisions have no transaction_id, while earlier MATCH decisions remain intact.
- A line can be unmatched, matched to one Treasury transaction, or explicitly excluded. Exclusion does not delete or alter the bank evidence.
- The current line-to-transaction association is optional and one-to-one in the supported workflow. Decision history can refer to a transaction that was later safely unmatched.
- journal_entry_id on the Treasury transaction/statement line is a reference to the Books outcome, not ownership of that journal. Books remains authoritative for the journal and settlement register.

#### Settlement and accounting sequence

```mermaid
sequenceDiagram
    autonumber
    participant Bank as Bank / statement file
    participant T as Treasury
    participant R as Receivables
    participant B as Books

    Bank->>T: CSV statement source
    T->>T: Store immutable import and line evidence
    T->>T: Open reconciliation and create line items
    T->>T: Append MATCH decision and link transaction
    Note over T: Unmatched lines have no cleared-balance or posting effect

    R->>B: AR_CASH_RECEIVED (original receipt)
    B->>B: Validate and post receipt journal
    B-->>R: Receipt posting acknowledged

    T->>B: TREASURY_AR_RECEIPT_SETTLED (signed outbox event)
    B->>B: Validate source receipt, tenant/ledger, amount, currency and account ownership
    B->>B: Atomically post Dr Treasury Bank / Cr AR Cash Clearing plus settlement register
    B-->>T: Settlement journal acknowledgement
    T->>T: Mark transaction and statement line settled

    Note over T,B: Treasury reconciliation completion is separate from Books GL bank reconciliation.
```

The first diagram describes the persisted Treasury relationships, not a claim that Treasury owns the AR receipt or Books journal. The second diagram shows the authority boundary and the order in which evidence, receipt recognition and bank settlement become effective.

### 8. Keep settlement distinct from bank reconciliation

This event records the bank-side settlement of an AR receipt. It does not itself finalise a bank statement reconciliation. Treasury continues to own statement import, transaction identity and bank evidence; Books continues to own GL bank reconciliation matches and locked reconciliation snapshots as specified in ADR-0008.

### 9. Initial scope and explicit exclusions

The first vertical slice supports one imported and matched Treasury bank statement line settling one posted AR receipt for the exact full amount in the ledger's functional currency. It must persist the statement/import identity and match decision before settlement. It does not net multiple receipts into one deposit, split one receipt across multiple bank transactions, infer merchant fees, accept a manually asserted cleared flag as bank evidence, or perform FX conversion. Those cases require explicit allocation/fee/FX contracts and must fail closed rather than being approximated.

Returned deposits and corrections must use linked compensating settlement events/journals; neither module may manually edit or delete the original receipt or settlement journal.

## Consequences

- The AR cash-clearing balance falls only when Treasury has recognised a corresponding cleared bank receipt and Books has posted the settlement journal.
- The AR unapplied-cash liability remains outstanding until Receivables applies or otherwise resolves the receipt.
- Treasury cannot post arbitrary journals into AR control accounts, and AR cannot mutate Treasury bank accounts.
- Control-account tie-out can distinguish an outstanding AR receipt awaiting bank settlement from a posted Treasury settlement.
- The initial 1:1 scope is deliberately narrow; batching, partial settlement, fees, returns and FX require separately specified accounting behaviour.
