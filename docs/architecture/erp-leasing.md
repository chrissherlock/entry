# `entry.lease` — Architecture and Integration Specification

> **Status:** Normative architecture boundary; current implementation is source-verified separately
> **Canonical code:** `apps/leasing/`
> **Canonical module key:** `entry.lease`
> **Canonical mount:** `/leasing`
> **Database:** `data/apps/leasing/<slug>.db`
> **Domain contract:** [Leasing Domain Model and Accounting Boundaries](../specs/leasing-domain-model.md)
> **Module contract:** [Entry.Lease Module Specification](../specs/modules/entry-lease.md)

This document describes the service topology, persistence boundaries and cross-module contracts. It does not claim that all target capabilities or event producers are implemented. Use the [Accounting Posting Rules Register](../specs/accounting-posting-rules-register.md) for source-verified implementation status.

## 1. System topology and authority

Entry.Lease is an isolated operational subledger. It manages legal/commercial lease records and employee-vehicle packaging operations. It does not own the general ledger.

| Component | Owns | Integration with Leasing |
|---|---|---|
| Entry.Lease | Lease contracts, parties, assets/vehicle facts, contractual schedules, lease measurements, employee-vehicle agreements/deeds, packaging profiles, deduction instructions, pool transactions, classification evidence, operational lifecycle | Emits versioned outbox events for financial effects; exposes operational facts and reconciliation |
| Entry.Pay | Payroll runs, actual deductions, gross-to-net, PAYG, super and payroll payment results | Receives effective-dated deduction instructions; returns actual run/deduction outcomes |
| Entry.Books | Chart of accounts, account-role configuration, journals, ledger-event inbox, accounting periods, GST/FBT ledger, GL reports | Receives business events; validates and derives journals; returns authoritative acknowledgement identities |
| Entry.Assets | Fixed-asset register and fixed-asset lifecycle | Links to lease/vehicle assets only where the asset is recognised/managed in that domain |
| Entry.Tax | Tax workpapers and statutory reporting workflows within its scope | Consumes approved tax facts and Books balances; does not independently recreate GL truth |

**Books is the only financial system of record.** Leasing must never mutate Books database tables directly or send arbitrary journal lines as a substitute for Books accounting rules. Payroll schedules are instructions, not proof of deduction. Packaging pool transactions are operational records, not proof of a Books journal.

## 2. Separate domain dimensions

A legal wrapper, accounting classification, tax treatment and product profile are separate facts.

- **Commercial/legal wrapper:** for example full/split-full/partial novation, reimbursement, equipment lease, head lease or sublease.
- **Accounting role/classification:** assessed for the reporting entity, framework, jurisdiction and effective period.
- **Tax treatment:** GST, FBT, RFBA, ECM, PAYG and SG/OTE conclusions, each with its own evidence and effective rules.
- **Operational product/profile:** workflow defaults and data capture; never proof of accounting or tax treatment.

Employee-vehicle accounting modes are:
- `CONDUIT_PAYROLL_ONLY` — no employer vehicle ROU/liability recognition merely from payroll administration or payment facilitation; employer tax/payroll responsibilities may still exist.
- `EMPLOYER_LESSEE` — employer controls the right to use the vehicle and applies the supported lessee accounting framework.
- `HEAD_LEASE_AND_SUBLEASE` — linked but separate head-lease and sublease relationships and accounting streams.

These modes require an evidenced, approved, effective-dated classification. They are not selected automatically from a deed label or jurisdiction. See issue #512 and the domain specification.

## 3. Persistence and aggregate ownership

The canonical tenant database is isolated at `data/apps/leasing/<slug>.db`. No cross-database foreign keys are assumed.

Conceptual aggregates:
- **Lease contract:** one legally distinct contractual relationship or lease component.
- **Lease parties:** stable identities and roles under the agreement.
- **Lease/vehicle assets:** operational facts; not automatically ROU or fixed assets.
- **Contractual schedule:** contractual amounts and due dates.
- **Lease accounting schedule:** standard-specific measurement of liability, interest, ROU carrying amount and depreciation/amortisation.
- **Employee-vehicle agreement/deed:** legal and operational relationship, linked to relevant vehicle/contract facts.
- **Packaging profile:** employee/employer/provider account; may own multiple deeds.
- **Deduction schedule:** profile-owned instruction with optional deed attribution; actual execution belongs to Payroll.
- **Packaging pool transaction:** profile-owned operational movement with optional deed attribution.
- **Classification assessment:** immutable approved conclusion with evidence, rationale and effective date.
- **Outbox event:** source event and delivery state, not the Books journal.

Profile-level deductions, opening pool amounts and pool movements are recorded once. They must not be duplicated per vehicle. Residual savings, payout quotes and vehicle-specific settlement facts are deed-attributed. The physical schema may evolve, but must preserve these aggregate boundaries, tenant/entity/ledger scope and transaction invariants.

## 4. Outbox and Books acknowledgement contract

1. A financially significant Leasing operation writes its operational state and source outbox event atomically.
2. Each event has a stable idempotency key scoped to its business aggregate and operation, a request/correlation ID, explicit event type/version, effective date and immutable payload.
3. The dispatcher sends the event to Books through the trusted ledger-event API with the required module/system identity and request/idempotency headers.
4. Books validates the event, configured account roles, account ownership, tax treatment, period and balancing rules; Books constructs and posts the journal.
5. A successful acknowledgement returns the Books ledger-event/inbox ID and journal-entry ID. Leasing persists both independently from the source outbox ID.
6. The source event's posted state and both Books IDs must be persisted atomically with any source-side post-acknowledgement projection.
7. A timeout or invalid acknowledgement must not be treated as success. Retry the original immutable payload with the original idempotency key.
8. Permanent rejection, correction, replay and reversal follow ADR-0010 and the shared outbox delivery contract.

The three identities are never interchangeable:

| Identity | Meaning |
|---|---|
| Source outbox ID | Leasing's immutable event row |
| Books ledger-event ID | Books' authoritative inbox/event record |
| Books journal-entry ID | Journal created by Books for that event |

A linked reversal that requires the original Books event must reference the Books ledger-event ID, not the source outbox ID or journal-entry ID.

## 5. Event-specific accounting contract

Issue #230 owns employer-lessee and head-lease/sublease accounting event contracts. Issue #512 owns employee-vehicle payroll/remittance, tax/clearing, packaging-pool and external-settlement event contracts. Each applicable contract must specify:
- producer call site and event schema/version;
- aggregate/idempotency scope and ordering;
- effective date and accounting-period semantics;
- source facts, calculation version and provenance;
- currency and integer minor-unit amounts;
- account roles and dimensions, never fixed chart codes;
- tax treatment and evidence;
- Books validation and journal-line derivation;
- acknowledgement, retry, rejection, correction and reversal;
- subledger-to-Books reconciliation invariant;
- independent producer-to-Books tests.

A generic payload-account-driven two-line fallback is not adequate for complex lease commencement, remeasurement, modification, termination, derecognition, tax or multi-component settlement. The existence of a Books handler does not prove a Leasing producer exists.

## 6. Employee-vehicle payroll and tax integration

### 6.1 Payroll

Leasing owns effective-dated deduction instructions and agreement facts. Payroll owns pay-run execution and actual deduction outcomes. The integration must distinguish:
- scheduled deduction;
- included-in-pay-run instruction;
- actual deducted amount;
- failed/partial deduction;
- actual pay date and payment result;
- correction/reversal.

Only an actual qualifying contribution can enter a completed tax assessment. Forecast deductions remain forecasts.

### 6.2 Packaging pool

The packaging pool is a profile-level operational subledger. Each movement preserves its source, date, direction, amount components, GST provenance, document/reference, optional deed attribution and Books linkage. Non-zero balances caused by timing or unresolved evidence remain visible and reconcilable; they are not forced to zero to close a deed.

### 6.3 GST, FBT and RFBA

Tax calculations are independent of lease accounting classification. GST credit entitlement is transaction/component-specific. FBT actual taxable value, exempt-benefit notional taxable value, employer FBT and employee RFBA are distinct. RFBA is a reporting output, not a GL posting.

Leasing supplies assessed car-benefit facts and provenance; it cannot calculate an employee's final RFBA in isolation because the employee-level threshold and gross-up aggregate all relevant reportable benefits across the employer. The designated employer-level FBT/RFBA aggregation service and the owner of the STP submission/correction workflow must be assigned explicitly across Entry.Tax and Entry.Pay before implementation. Books separately owns the employer's FBT GL accrual and liability posting contract.

Rules and evidence are maintained in the [Australian Employee-Vehicle Tax, FBT and RFBA Specification](../specs/australian-employee-vehicle-fbt-rfba.md).

## 7. Reconciliation

Reconciliation is performed for an explicit as-of date and correct aggregate/dimension. It must include:
- measured lease liabilities and ROU balances versus Books control roles;
- packaging profile transactions versus configured Books account roles;
- deed-level residual savings versus the configured residual asset role where applicable;
- actual Payroll deductions versus instructions and Books acknowledgements;
- pending, leased, failed and dead-letter outbox events;
- any manual Books adjustments and documented reconciliation differences.

A zero variance is an outcome of correctly reconciled transactions, not a prerequisite to be manufactured. A closure workflow must not clear unrelated balances or create unsupported journals.

## 8. Security, approvals and audit

- Enforce tenant/entity/ledger and aggregate ownership at service boundaries.
- Apply capabilities and RBAC to every API operation; UI visibility is not authorization.
- Use maker/checker controls for classification, material modifications, settlement, write-off and manual correction as required by SoD policy.
- Record actor, role, timestamp, reason, before/after values, evidence references and all cross-module event identities.
- Do not let Leasing operators override Books account ownership, accounting periods, tax controls or journal validation.

## 9. Lifecycle and termination

Legal state, operational state and accounting posting state are separate. Deed reversion, employee resignation, ordinary expiry, early termination, casualty/write-off and head-lease termination are distinct events.

There is no universal wash-up journal. The treatment depends on the legal event, approved accounting mode, applicable standard, measured balances, contractual fees and tax evidence:
- conduit mode does not derecognise employer ROU/liability balances that were never recognised;
- employer-lessee termination applies the relevant lease measurement and derecognition requirements;
- head lease and sublease are separate legs; employee return does not itself prove head-lease termination;
- break fees and employee recoveries are separate contractual/tax facts;
- unresolved clearing balances remain exceptions until supported reconciliation is complete.

The alpha application has no historical production dataset. Do not build historical settlement reconstruction or manufacture historical accounting evidence. Current lifecycle requirements are tracked in #402/#508.

## 10. Related specifications and decisions

- [Leasing Domain Model and Accounting Boundaries](../specs/leasing-domain-model.md)
- [Entry.Lease Module Specification](../specs/modules/entry-lease.md)
- [Leasing Accounting Profiles](../specs/leasing-accounting-profiles.md)
- [Australian Employee-Vehicle Tax, FBT and RFBA](../specs/australian-employee-vehicle-fbt-rfba.md)
- [Accounting Posting Rules Register](../specs/accounting-posting-rules-register.md)
- [ADR-0010 — Transactional Outbox](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md)
- [ADR-0011 — Canonical Lease Module](../adr/0011-canonical-lease-module-consolidation.md)
- [#230 — Employer-lessee/head-lease Lease-to-Books posting contracts](https://github.com/chrissherlock/entry/issues/230)
- [#402 — Novated packaging profiles](https://github.com/chrissherlock/entry/issues/402)
- [#508 — Alpha Novated closure/write-off](https://github.com/chrissherlock/entry/issues/508)
- [#512 — Employee-vehicle agreement, evidence-backed classification and conduit payroll/remittance/tax/clearing/settlement event contracts](https://github.com/chrissherlock/entry/issues/512)
