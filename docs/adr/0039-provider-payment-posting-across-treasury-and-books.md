# ADR-0039: Provider Payment Posting Across Treasury and Books

- **Status:** Accepted
- **Date:** 2027-01-02
- **Issue:** #1133

## Context

Treasury provider payments are released for a specific agreement allocation and settled only after cleared bank statement evidence. Provider remittance acknowledgements sent to Entry.Lease are operational evidence. They are not Books journals and must not create duplicate journals.

The existing Treasury cash-posting events cover bank fees, interest, transfers, AR receipts and supplier AP settlement. Provider `PAYMENT` transactions have different accounting semantics. Reusing internal transfer or supplier AP settlement events would misstate the counterparty account and ownership.

## Decision

1. Add the immutable Books event `TREASURY_PROVIDER_PAYMENT_POSTED`.
2. Produce it from supported statement-backed paths. The cleared negative `PAYMENT` transaction must uniquely match a released Treasury payment with fully allocated provider components. The paths are manual statement-line match, statement import auto-match and create transaction from an imported statement line.
3. Require complete matched statement evidence in the event. This includes the statement import, file and parsed-record hashes, line number, external reference, signed and positive amount, currency, value and posted dates, and counterparty.
4. Books requires a per-ledger posting rule for `TREASURY_PROVIDER_PAYMENT_POSTED` to select the debit account. The rule must use `NONE` tax treatment and zero tax rate.
5. The debit account must be active, non-contra and one of asset, expense or liability. If it is a control account, it must be an Entry.Pay-owned novated packing clearing liability.
6. The credit account must be the active Treasury-owned bank control account mapped by `bankGlAccountId`, with matching Treasury module GUID where set.
7. Books owns the fixed handler. It validates the signed `entry.treasury` producer, schema, evidence, account ownership, currency and settlement identities. It derives `Dr debit account / Cr bank control account`.
8. Books records an immutable `treasury_provider_payment_postings` row with uniqueness by payment, transaction and statement line. Duplicate delivery with the same idempotency key replays the acknowledgement. A new key or a conflicting identity fails with `409`.
9. Treasury persists the returned Books event and journal identifiers in `treasury_transactions`. `settleProviderRemittance()` continues to require `reconciliation_status = 'POSTED'` and real identifiers. Provider remittance acknowledgement to Leasing carries those same identifiers and never posts a second journal.
10. A transient delivery failure after Books commit leaves the queued delivery failed. Retry replays the same Books idempotency key and returns the original event and journal. Permanent validation rejection dead-letters.

## Consequences

- Provider PAYMENT posting is production-reachable through the supported statement paths. Tests no longer seed initial provider PAYMENT Books identifiers.
- Provider return bank receipts remain a separate `RECEIPT` cash-posting contract and are not covered by this provider PAYMENT event.
- Configurable posting rules select only the approved debit account. Books still enforces account ownership and fixed journal direction.
- The provider remittance operational event remains separate from the Books cash posting, preserving Leasing ownership and avoiding duplicate journals.
