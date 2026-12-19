# ADR-0013: Line-Level Tax Classification for Receivables Posting

- **Status:** Accepted (line classification and cumulative source-line reversal implemented; effective-dated provenance tracked by ADR-0015)
- **Date:** 2026-12-18
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md)
- **Tracks:** Issues [#174](https://github.com/chrissherlock/entry/issues/174), [#181](https://github.com/chrissherlock/entry/issues/181) and [#182](https://github.com/chrissherlock/entry/issues/182); PRs [#175](https://github.com/chrissherlock/entry/pull/175), [#189](https://github.com/chrissherlock/entry/pull/189) and [#190](https://github.com/chrissherlock/entry/pull/190)

## Context

Receivables invoices can contain supplies with different indirect-tax classifications. An invoice-wide tax rate applied to the entire subtotal incorrectly calculates tax when taxable and non-taxable lines coexist. The same problem applies to credit memos, particularly partial credits against selected original invoice lines.

Receivables and Books are separate modules with separate databases and distinct responsibilities. Receivables owns the operational invoice and credit-memo records; Books owns configured tax codes, posting rules, the general ledger and tax reporting. A caller-supplied taxable subtotal would cross that boundary without independent verification.

Entry is alpha software and has no live production users or data to preserve. Maintaining a legacy invoice-wide event path would create two contracts and perpetuate ambiguity without providing a necessary migration benefit.

## Decision

1. **Tax classification is mandatory per Receivables invoice line.** Every line must persist a non-empty tax-code identifier. An invoice cannot be issued with an unclassified line.
2. **Books is authoritative for tax-code validity.** When consuming an AR event, Books resolves each code in the target ledger and rejects codes that are missing, inactive, or not applicable to sales.
3. **The AR posting event must contain a non-empty line breakdown.** Each line carries its integer-cent amount and tax code. Books rejects missing, empty, malformed, or inconsistent breakdowns; there is no invoice-wide fallback.
4. **Books derives taxable subtotal from configured tax-code data.** It verifies that line amounts sum to the invoice subtotal, then derives the taxable base from the validated configured rates. It never trusts a caller-provided taxable aggregate.
5. **Tax is calculated and validated in integer cents.** The matched Books posting rule's configured rate is applied to the derived taxable subtotal. The resulting journal must balance exactly.
6. **Tax-code identity is preserved.** Zero-rate codes such as GST_FREE, INPUT_TAXED, and BAS_EXCL remain distinct for reporting and must not be collapsed merely because their numeric rates are zero.
7. **Books persists tax-code traceability on journal lines.** Revenue is split into tax-code-specific journal lines; the associated revenue and tax-account lines carry tax code ID, rate, net amount and tax amount metadata. This is required for tax-return/BAS reporting to preserve the classification rather than merely retaining it in the source event. Rounding allocation across positive-rate code groups must reconcile exactly to the validated event tax.
8. **Credit memos inherit original line classifications.** A credit memo allocation identifies an original persisted invoice line and amount. Receivables loads the original line's tax code; callers cannot override it. Cumulative credits cannot exceed the original line amount.
9. **The same validation applies to invoices and credit memos.** Books independently validates the complete line breakdown and tax amount for both event types.
10. **No legacy compatibility path is supported.** Missing line breakdowns and unclassified historical source lines are rejected. Any future migration requirement must be handled as an explicit, separately designed migration rather than an implicit posting fallback.
11. **Books allocates and persists tax at source-invoice-line granularity.** Every invoice event identifies the invoice and each stable source line. Books stores the source line, tax-code ID, rate snapshot, net cents and allocated tax cents, using deterministic largest-remainder allocation within each tax-code group. The allocation result is returned to Receivables and retained with the event inbox result for idempotent replay.
12. **Partial credit tax is a cumulative source-line reversal.** A credit event identifies the original invoice and source-line IDs. Books derives the tax reversal as the difference between the rounded tax on cumulative credited net before and after the new credit. It updates cumulative credited net and tax atomically with the credit journal. A series of partial credits must therefore reverse exactly the original source-line tax, independent of how the credit is split. Missing source allocations, over-crediting, duplicate credit-memo identities and mismatched source classifications are rejected. Credit memos inherit the original Books tax-code version and allocation; a later rate or active-state change does not reprice the original transaction. Effective-dated policy and migration semantics are defined by [ADR-0015](0015-effective-dated-tax-code-provenance.md) and tracked in issue #182.

## Consequences

- Receivables and Books have a single explicit contract for AR invoice and credit-memo tax classification.
- Books remains the financial authority and independently validates the tax classification supplied by the trusted subledger.
- Producers must retain line-level tax-code provenance for the life of the receivable.
- Existing test fixtures and callers must be updated to supply explicit line tax codes and line breakdowns.
- Mixed-rate positive-tax scenarios require the posting-rule model to represent the applicable tax rate unambiguously; unsupported combinations must be rejected rather than approximated.
- Tax reporting must retain tax-code identity, including distinctions between zero-rated, exempt, GST-free, input-taxed and out-of-scope classifications where configured.
- Because Entry is pre-stable alpha with no production consumers, this AR event contract changes within the current v1/eventVersion 1 envelope without a legacy fallback. Once Entry is declared stable, breaking event-contract changes must follow the documented major-version/deprecation policy.
- The initial line-classification contract was implemented in PR #175. Source-line tax allocation and cumulative partial-credit reversal were implemented in merged PR #189. Effective-dated tax-code provenance is tracked separately by ADR-0015 and PR #190. Future changes must preserve the stated accounting, replay and tax-reporting invariants.
