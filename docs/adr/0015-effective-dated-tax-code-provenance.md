# ADR-0015: Effective-Dated Tax-Code Provenance

- **Status:** Proposed (implementation under review in PR #190)
- **Date:** 2026-12-19
- **Related:** [ADR-0013 — Line-Level Tax Classification for Receivables Posting](0013-line-level-tax-classification-for-receivables.md)
- **Tracks:** [Issue #182](https://github.com/chrissherlock/entry/issues/182), [PR #190](https://github.com/chrissherlock/entry/pull/190)

## Context

Books tax codes are ledger-owned configuration. Updating a tax code's rate or treatment in place must not silently change the tax basis of an invoice that has already been prepared, approved, or queued for asynchronous posting. Nor may a later credit memo reprice the original transaction using today's configuration.

Receivables is a separate operational satellite. It must retain enough Books-issued provenance to reproduce the original tax outcome, while Books remains the authority that validates and posts that outcome.

## Decision

1. **Tax-code identity is stable; tax policy is versioned.** Books stores append-only `tax_code_versions` rows for each tax code. A version contains the effective date, rate in basis points, sales/purchases applicability, recoverability, reporting category, active state, and provenance marker.
2. **Version dates are date-only and strictly increasing per tax code.** A new version must be later than the latest recorded version. Retroactive changes are rejected. A tax code may have at most one version for a given effective date.
3. **Version rows are immutable.** Application code appends a new version rather than editing a historical version. SQLite rejects updates and direct deletes; parent-ledger and tax-code lifecycle cascades remain available for tenant teardown.
4. **Invoice preparation captures the Books version.** Receivables resolves the tax-code version for the invoice issue date from Books and stores the version ID and policy snapshot on each invoice line and in the transactional outbox event.
5. **Books revalidates the captured version.** On `AR_INVOICE_POSTED`, Books verifies that the supplied version belongs to the target ledger and tax-code identity, is effective on the invoice date, and matches the supplied snapshot. Tax calculation and source-line allocation use that version, not the mutable current tax-code row. The resulting journal lines and source-line allocation retain the version ID and classification snapshot for tax reporting.
6. **Credit memos inherit original posted provenance.** Books loads the original invoice-line allocation and uses its version, rate, classification and allocated tax as the sole source of truth. It does not require the current tax code to remain active or retain the same rate. The cumulative source-line tax reversal from ADR-0013 remains authoritative.
7. **The invoice posting rule still governs journal accounts and tax treatment.** Effective-dated tax-code history does not replace Books posting-rule validation or the tax-account contract.
8. **Legacy migration is explicit about uncertainty.** Existing tax codes without historical versions receive a `legacy_baseline_unknown` version effective on the migration date, representing only the configuration visible at that point. Transactions dated before that baseline cannot use it; they require independently evidenced historical policy or a controlled accounting correction. This is not a claim that the rate was historically correct. Existing posted invoice allocations retain their persisted rate and tax amount; no historic rate is fabricated.

## Consequences

- Delayed outbox delivery uses the tax policy captured when the invoice was prepared, even if a newer version becomes effective before dispatch.
- Credit memos reverse the original posted tax after later tax-code rate, classification, or active-state changes.
- Receivables stores the Books tax-code version ID plus the policy fields needed for audit and reconciliation.
- The current tax configuration view resolves the version effective today; invoice composition resolves the version effective on the invoice date.
- Retroactive tax-code corrections require a separately controlled accounting correction process; editing an old version is not supported.
- Legacy tax-code history before the migration point cannot be reconstructed from the current tax-code row alone and must be disclosed as unknown.