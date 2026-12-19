# ADR-0017: Shared CSV Parsing and Outbox Delivery Infrastructure

- **Status:** Accepted & Implementing
- **Date:** 2026-12-19
- **Tracks:** Treasury/Receivables settlement implementation in [PR #196](https://github.com/chrissherlock/entry/pull/196)
- **Related:** [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md)

## Context

Treasury introduced its own CSV parser and outbox dispatcher while Entry already had a shared outbox package and Books already parsed bank-reconciliation CSV. These parallel implementations duplicate correctness- and security-sensitive infrastructure. They will drift in retry semantics, claim fencing, tracing, producer authentication, CSV quoting, multiline fields, malformed-input handling and diagnostics.

The Books parser split input into physical lines before parsing each row. That is not a valid CSV record model: quoted fields may contain line breaks. Treasury's parser handles embedded newlines, but its grammar and diagnostics are separately maintained.

## Decision

### 1. One shared CSV tokenizer

`packages/shared-csv/` owns generic CSV grammar and structural safeguards: quoted fields, escaped quotes, delimiters, CR/LF handling, embedded newlines with logical record and physical line boundaries, BOM handling, NUL rejection, configurable byte limits, malformed-quote diagnostics and consistent column-count validation. It returns neutral records and raw field values with structured error codes and record/line details.

The tokenizer does not know about bank statements, amounts, dates, tax, accounts, receipts or other domain concepts. Each importing domain owns its header schema, normalization, domain validation, evidence persistence, hashing policy and financial interpretation. Treasury and Books must use the shared tokenizer; other importers should reuse it rather than implement CSV grammar again.

### 2. One shared outbox delivery engine

`packages/shared-outbox/` owns atomic claims and expiring leases, claim-token-fenced acknowledgement/failure, retries/backoff/dead-lettering, idempotency, producer authentication, tracing and consistent diagnostics/results.

A satellite may provide table/column mappings, producer identity, retry policy and callbacks for domain state. It must not implement a second delivery loop or independent claim/acknowledgement algorithm. Domain callbacks such as Treasury's settlement acknowledgement execute in the same local transaction as outbox acknowledgement, preventing half-updated projections after a successful Books response.

### 3. Schema compatibility is explicit

The shared dispatcher may accept validated identifier mappings for legacy column names, but new outbox schemas should use the shared lease vocabulary (`lease_token`, `lease_expires_at`). Existing tables are not silently reinterpreted. Any migration must preserve active claims or run under a controlled migration window.

### 4. No generic import or accounting framework

This decision shares parsing mechanics and event delivery mechanics only. It does not introduce a generic import lifecycle, universal bank-statement model or generic accounting-event abstraction. Domain boundaries and accounting authority remain defined by existing ADRs.

## Consequences

- CSV grammar and malformed-input behavior have one implementation and one contract test suite.
- Books correctly parses quoted multiline narration instead of fragmenting physical lines.
- Treasury retains immutable statement evidence and domain-specific validations while delegating tokenization.
- Treasury retains settlement-specific post-acknowledgement projection through a callback while delegating delivery mechanics.
- New satellite modules are expected to reuse these packages; exceptions require an ADR explaining why reuse is unsuitable.
