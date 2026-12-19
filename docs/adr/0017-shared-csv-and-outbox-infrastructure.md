# ADR-0017: Shared CSV Parsing

- **Status:** Accepted & Implementing
- **Date:** 2026-12-19
- **Tracks:** Treasury/Receivables settlement implementation in [PR #196](https://github.com/chrissherlock/entry/pull/196)
- **Related:** [ADR-0016](0016-receivables-cash-settlement-across-treasury-and-books.md)

## Context

Treasury and Books both ingest CSV data. Maintaining separate parsers duplicates grammar and input-safety logic and creates inconsistent behaviour for quoting, embedded newlines, malformed records and diagnostics. The Books parser previously split input into physical lines before parsing rows, incorrectly fragmenting valid quoted fields containing line breaks.

## Decision

`packages/shared-csv/` is the common CSV tokenizer and structural-validation layer.

It owns:
- CSV quoting, escaped quotes, delimiters and CR/LF handling;
- quoted fields containing embedded newlines, with logical record numbers and physical line boundaries;
- UTF-8 BOM handling, NUL rejection and configurable input-size limits;
- malformed-quote and inconsistent-column diagnostics with stable error codes and record/line context.

It returns neutral records and raw field values. It does not interpret bank statements, amounts, dates, tax, accounts, receipts or any other domain concept.

Each importing domain remains responsible for its own header schema, field normalization, domain validation, evidence persistence, hashing policy and financial interpretation. Treasury and Books must use the shared tokenizer. Other importers should reuse it rather than implement CSV grammar independently. An exception requires a documented architectural reason.

This ADR deliberately does not establish a generic import lifecycle, universal import evidence model or accounting abstraction.

## Consequences

- CSV grammar and structural safeguards have one implementation and a shared contract test suite.
- Books treats quoted multiline narration as one logical field/record.
- Treasury retains immutable statement evidence and all statement-specific validation while delegating CSV mechanics.
- Domain modules remain responsible for the meaning and persistence of imported data.
