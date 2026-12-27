# Payroll Functional-Currency Contract

- **Status:** Proposed — pending Books/Core owner acceptance
- **Owner:** Books/Core owns ledger currency provisioning and lifecycle; Payroll owns enforcement and provenance within Payroll.
- **Tracking:** [#622 — Enforce Payroll currency against Books ledger functional currency](https://github.com/chrissherlock/entry/issues/622), under [#617 — Define authoritative Payroll ledger, entity and currency identity](https://github.com/chrissherlock/entry/issues/617)
- **Related architecture:** [ADR-0002 — Accounting Entity, Ledger & Multi-Entity Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md)

> This document records the recommended contract endorsed by the project owner. It is deliberately **provisional** until Books/Core confirms the actual ledger-creation path and accepts ownership of the Books-side invariant. It does not authorise schema changes, migrations, production-data inspection, backfills or relabelling.

## 1. Purpose

Define one authoritative functional currency for Payroll calculations and postings, prevent caller-selected or stale currency from diverging from the Books ledger, and preserve historical currency provenance without inference.

## 2. Proposed Books contract

1. `books.base_currency` is the source of truth used when a ledger is created.
2. A newly created ledger inherits that value into its persisted `ledgers.currency` field.
3. `ledgers.currency` is the ledger's functional currency and is immutable after ledger creation.
4. A legitimate need for a different functional currency is met by a separately governed ledger/accounting environment, not by changing the currency of an existing ledger in place.
5. Books/Core must enforce the invariant at the authoritative creation and update boundaries. Payroll must not attempt to repair or override Books ledger currency.
6. If the Books/Core implementation currently permits caller-supplied currency or otherwise does not guarantee inheritance and immutability, this contract remains unaccepted until that discrepancy is resolved and verified.

A correction to a Bookkeeping System's base currency after ledger creation must not silently rewrite existing ledger currencies. Any exceptional correction is a separately governed accounting change requiring explicit impact analysis, approval and audit evidence; it is not an ordinary currency update.

## 3. Payroll enforcement contract

1. Payroll resolves the active Books ledger through the server-authoritative ledger context.
2. The resolved ledger's `ledgers.currency` is authoritative. A request parameter, client default, Payroll-local default or stale cached value is not authority.
3. A Payroll calculation batch may be created only when its currency exactly equals the resolved ledger currency.
4. Posting, retry and idempotent replay must revalidate the batch's currency against the authoritative ledger contract. A stale or mismatched batch is rejected; it is not silently relabelled.
5. Payroll persists the exact currency used as immutable provenance on the calculation batch and Payroll run. Posting intent, acknowledgements, retries, reversals and settlement evidence must retain or reference the same currency.
6. Currency mismatch, missing authoritative currency, unsupported currency or unresolved ledger context fails closed.
7. No implicit FX conversion, netting, rounding-based currency substitution or currency relabelling is permitted by this contract. Any FX workflow requires a separate explicit accounting contract.

## 4. Historical and legacy records

- Existing records with missing, defaulted or independently unverified currency remain unverified and are classified as `UNKNOWN` for decision-making.
- Do not infer historical currency from today's `books.base_currency`, today's ledger currency, a schema migration default, tenant/system defaults or caller input.
- Do not automatically backfill, relabel, rewrite or promote historical records.
- Any future remediation requires independent source evidence, a separately approved plan and an auditable record of the decision.

## 5. Ownership and boundaries

| Concern | Owner | Required responsibility |
|---|---|---|
| Base currency and ledger creation | Books/Core | Propagate `books.base_currency` into `ledgers.currency` |
| Ledger currency lifecycle | Books/Core | Enforce immutability and govern exceptional corrections |
| Ledger currency resolution | Books/Core | Expose the authoritative currency with the resolved ledger |
| Calculation and posting validation | Payroll | Enforce exact equality at calculation and posting/retry |
| Payroll currency provenance | Payroll | Persist the exact currency used without rewriting history |
| Settlement and reversal currency checks | Payroll with settlement owner | Preserve exact originating currency and reject mismatches |

## 6. Required failure cases

| Scenario | Required result |
|---|---|
| Caller omits currency | Resolve from the authoritative Books ledger; do not use a Payroll default |
| Caller supplies matching currency | Accept, subject to all other validations |
| Caller supplies a different currency | Reject before calculation/posting |
| Ledger currency cannot be resolved | Reject |
| Calculation batch currency differs at posting/retry | Reject; preserve the original batch unchanged |
| Ledger currency appears to have changed after batch creation | Treat as an invariant violation/stale batch; reject and escalate to Books/Core |
| Legacy record has no independently verified currency | Classify as `UNKNOWN`; do not infer or backfill |
| Settlement, acknowledgement or reversal currency differs | Reject the cross-currency operation |

## 7. Acceptance and implementation gates

This proposal becomes the accepted cross-module contract only after Books/Core:

1. Confirms the actual `books.base_currency` to `ledgers.currency` provisioning path.
2. Confirms that persisted ledger functional currency is immutable after creation, including all update/admin paths.
3. Identifies and resolves any discrepancy between the documented ADR and current implementation.
4. Accepts ownership of the Books-side invariant, with source and test evidence recorded in #617/#622.

After that acceptance, #622 may finalise its contract criterion and proceed with Payroll implementation, tests and documentation. Payroll-side schema/API work and any migration remain subject to their own acceptance criteria and explicit scope. This proposal alone is not implementation or migration approval.

## 8. Related source and decisions

- [ADR-0002](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md) currently describes ledger currency as inherited from the Bookkeeping System base currency; this document adds the proposed lifecycle rule but does not silently amend the accepted ADR.
- [#617](https://github.com/chrissherlock/entry/issues/617) tracks the cross-module identity contract and Books/Core owner decision.
- [#622](https://github.com/chrissherlock/entry/issues/622) tracks Payroll currency equality, immutable provenance, legacy handling and verification.
