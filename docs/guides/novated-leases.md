# Novated Leases — User and Operational Guide

> **Scope:** Operational guidance for employee-vehicle packaging in Entry.Lease. This guide is not an accounting or tax determination. Use the [Leasing Domain Model](../specs/leasing-domain-model.md), [Accounting Profiles](../specs/leasing-accounting-profiles.md) and [Australian FBT/RFBA Specification](../specs/australian-employee-vehicle-fbt-rfba.md) for the normative design boundaries.
>
> **Implementation status:** Endpoint behaviour is described in the [Leasing API reference](../api/leasing-v1.md). A workflow or Books handler being present does not mean every end-to-end accounting consequence is implemented.

## 1. Start with the reporting entity and legal arrangement

Before creating records, identify:

- the reporting entity whose books are being maintained (employee/household, employer or another entity);
- the actual parties to the finance lease, deed of novation and packaging agreement;
- whether the arrangement is full, split-full, partial novation or another legal structure;
- who holds each right and obligation, including lease payments, residual/balloon obligations, guarantees, insurance and termination rights;
- the effective dates and source documents.

Do not infer the employer's accounting treatment from the phrase “novated lease”. Record the legal wrapper separately from the employer's evidence-backed accounting classification.

## 2. Employer accounting classification

For an employee-vehicle agreement, the employer's accounting role must be assessed and approved under issue [#512](https://github.com/chrissherlock/entry/issues/512). The target modes are:

- `CONDUIT_PAYROLL_ONLY` — the employer administers packaging/payroll and may have payroll, GST or FBT obligations, but does not recognise vehicle ROU assets or lease liabilities solely because it facilitates payments.
- `EMPLOYER_LESSEE` — the employer controls the right to use the vehicle and applies the supported lessee accounting requirements.
- `HEAD_LEASE_AND_SUBLEASE` — the employer has a head lease and grants a separate sublease; each contract and measurement stream is assessed separately.

The classification requires facts, evidence, framework, effective date, rationale, assessor and independent approval. It is not selected automatically from a product profile or deed label. A material change during an active arrangement requires reassessment and an approved successor/reclassification process; do not mutate the classification in place.

## 3. Personal / household book

An employee or household may maintain a separate Entry book for its own contractual and financial position. If that reporting entity is the lessee under the actual finance contract, record that lease in the personal/household book using the supported accounting treatment for that reporting entity.

A deed of novation records the legal transfer or assumption of specified rights and obligations. It does not, by itself, prove that the employer is the lessee for accounting purposes, nor does a later deed reversion automatically prove that the employee has become the direct lessee again. The underlying financier contract and executed novation/reversion documents determine the legal position.

## 4. Packaging profile, deed and payroll instructions

A packaging profile represents the employee/employer/provider packaging account and may contain multiple vehicle deeds. A deed represents one vehicle-specific legal arrangement.

Create the profile and deed using the current canonical API resources documented in [Leasing API v1](../api/leasing-v1.md). Keep profile-level and deed-specific facts distinct.

Payroll schedules are instructions, not completed payroll transactions. Keep separate:

- pre-tax salary-sacrifice instructions;
- post-tax recipient-contribution/ECM instructions;
- actual deductions returned by Entry.Pay;
- pay-run ID, actual pay date and payment outcome;
- failed, partial, corrected or reversed deductions.

A scheduled deduction is not proof that money was withheld or that it qualifies as an FBT recipient contribution. The FBT valuation method/election belongs to the vehicle's FBT-year assessment and evidence, not merely to a pay-cycle schedule. Do not use a generic “ECM” label to infer GST, FBT or SG/OTE treatment.

## 5. Packaging pool transactions

The packaging pool is profile-level. Record each actual inflow, disbursement, adjustment or refund once, with optional deed attribution where the underlying transaction is vehicle-specific. Do not duplicate a profile-level deduction or movement across every deed.

Each transaction should retain its source, amount components, GST treatment/provenance, effective and payment dates, supporting document, correction/reversal link and any Books acknowledgement.

A Leasing outbox event is not proof that Books has posted a journal. Retain separately:
- the Leasing source outbox event ID;
- the Books ledger-event/inbox ID;
- the Books journal-entry ID.

Only show a financial posting as acknowledged after Books has returned and Leasing has persisted the acknowledgement. See the [Accounting Posting Rules Register](../specs/accounting-posting-rules-register.md).

## 6. Employee departure and deed reversion

A job change or resignation is not, by itself, proof that a deed has legally reverted or that the employee has become the direct lessee.

Before using the deed reversion workflow:

1. Confirm the executed deed and financier documents establish the reversion and its effective date.
2. Determine which employer obligations cease, which employee obligations resume and whether the financier contract continues or is replaced.
3. Stop or amend future payroll instructions from the correct effective date; reconcile actual deductions already made.
4. Preserve any outstanding packaging-pool, supplier, employee or employer balances with their evidence.
5. Reassess the employer accounting classification only if the underlying rights/obligations materially change; use the approved successor/reclassification process where required.

Do not automatically classify the employee's continuing arrangement as a direct finance lease or post an employer ROU/liability derecognition journal. In `CONDUIT_PAYROLL_ONLY`, there are no employer vehicle ROU/liability balances to derecognise solely because the deed reverts.

## 7. Early termination and write-off

The current alpha settlement workflow records deed settlement facts (including insurer proceeds, contract payout and the reported pool-refund amount), calculates a reconciliation difference and records the associated operational lifecycle changes. The difference is not a profile-pool movement and does not create a pool transaction or Books outbox event. It does not, by itself, prove that each gross insurer/financier settlement leg has been separately accounted for or that every possible tax and accounting consequence has been posted.

- The insurer, financier and reported pool-refund amounts remain separate facts. Their net difference is reconciliation only; it must not be booked as a synthetic refund or administration-fee movement.
- The Books posting status must be read from the persisted acknowledgement, not inferred from the Leasing outbox row.
- Conduit external settlement facts do not create employer vehicle derecognition journals.
- Employer-lessee and head-lease/sublease termination require their own approved measurement and Books event contracts; there is no universal wash-up journal.
- Employee recoveries, break fees and tax treatment require separate contractual, legal and tax evidence.
- Clearing balances are reconciled, not forcibly zeroed to make a deed appear closed.

See issues [#402](https://github.com/chrissherlock/entry/issues/402), [#508](https://github.com/chrissherlock/entry/issues/508) and [#230](https://github.com/chrissherlock/entry/issues/230). Entry is alpha and has no historical production dataset; do not reconstruct historical settlement evidence or manufacture opening/closing journals.

## 8. Opening balances and migration

The opening packaging-pool balance belongs to the packaging profile and is recorded once. Vehicle residual-savings balances remain deed-specific. If legacy deed-level pool values are ambiguous across multiple deeds, preserve and flag them for review; do not sum them or post a synthetic opening balance.

The current implemented Books opening event has an explicit account contract, including a configured pool asset account role and Opening Balance Equity account. This is a specific opening-balance workflow contract, not a universal conclusion that every packaging pool is an asset or that every future pool movement uses the same accounts. Resolve account roles through Books configuration; do not hardcode chart codes or create one GL account per deed.

See the [Novated opening-balance contract](../api/leasing-v1.md#books-owned-novated-opening-event-contract) and [Accounting Posting Rules Register](../specs/accounting-posting-rules-register.md).

## 9. Related documentation

- [Leasing Domain Model and Accounting Boundaries](../specs/leasing-domain-model.md)
- [Leasing Accounting Profiles](../specs/leasing-accounting-profiles.md)
- [Australian Employee-Vehicle Tax, FBT and RFBA](../specs/australian-employee-vehicle-fbt-rfba.md)
- [Entry.Lease Module Specification](../specs/modules/entry-lease.md)
- [Leasing API v1](../api/leasing-v1.md)
