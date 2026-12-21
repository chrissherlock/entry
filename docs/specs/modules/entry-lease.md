# Module Specification: `Entry.Lease` (`entry.lease`)

> **Document Level:** Level 4 — Canonical Module Specification
> **Status:** Normative module boundary; implementation status is source-verified separately
> **Canonical Module Key:** `entry.lease` (registry key `leases`)
> **Codebase:** `apps/leasing/`
> **Canonical UI/API mount:** `/leasing` and `/leasing/api/v1/*`
> **Compatibility:** `/leases` remains a deprecated compatibility adapter under ADR-0011
> **Governing ADRs:** ADR-0006, ADR-0008, ADR-0010, ADR-0011, ADR-0012
> **Domain specification:** [Leasing Domain Model and Accounting Boundaries](../leasing-domain-model.md)

This document defines the module contract and its relationship to the rest of Entry. It is not a claim that every listed capability or endpoint is implemented. For verified event producers and Books handlers, consult the [Accounting Posting Rules Register](../accounting-posting-rules-register.md).

## 1. Purpose and bounded context

Entry.Lease manages legal/commercial lease relationships and associated operational subledgers. Its supported product scope includes commercial/equipment leasing and employee-vehicle/novated packaging arrangements.

The module must preserve the distinction between:
1. the legal/commercial agreement and its parties;
2. the reporting entity's accounting role and classification;
3. tax treatment and statutory reporting;
4. operational product/profile and workflow.

A "novated lease" label is not an accounting conclusion. Employee-vehicle accounting classification is evidence-based and effective-dated under the domain specification and issue #512.

## 2. Ownership and integration

### 2.1 Entry.Lease owns

- Lease contracts, legal terms, parties and linked asset facts.
- Contractual payment schedules and lease-specific operational schedules.
- Lease accounting classification assessments and measurement schedules within supported scope.
- Commercial lease lifecycle, modification, remeasurement, compliance and approval evidence.
- Employee-vehicle agreements, novated deeds, packaging profiles, deduction instructions and packaging-pool operational transactions.
- Vehicle/deed residual and payout facts, settlement facts and lifecycle audit.
- Lease-originated transactional outbox events and subledger reconciliation projections.

### 2.2 Other module ownership

| Module | Authority |
|---|---|
| Entry.Books | Chart of accounts, account-role configuration, journal derivation/posting, accounting periods, authoritative GL, GST/FBT ledger and financial statements |
| Entry.Pay | Payroll runs, actual deductions, gross-to-net, PAYG, super and payroll payment outcomes |
| Entry.Assets | Fixed-asset register and asset lifecycle where applicable |
| Entry.Tax | Tax workpapers and reporting workflows within its defined scope |

Leasing must not write directly to Books tables or author arbitrary journal lines. Payroll instructions are not proof of payroll execution. Operational pool entries are not proof of a Books journal.

### 2.3 Integration identity

Cross-module references use stable IDs, not cross-database foreign keys. For posted events, retain separately:
- source Leasing outbox ID;
- Books ledger-event/inbox ID;
- Books journal-entry ID.

A linked Books reversal uses the original Books event ID when that is the contract's required reference. See ADR-0010 and the domain specification.

## 3. Product and accounting scope

Commercial leasing and employee-vehicle packaging are distinct product areas sharing infrastructure where appropriate.

### 3.1 Commercial and equipment leases

The module supports lessee and lessor operational relationships. Accounting treatment is selected by applicable standard, jurisdiction, role and evidence. A generic `LESSEE`/`LESSOR` role is not a substitute for classification under AASB 16/IFRS 16, ASC 842 or another supported framework.

### 3.2 Employee-vehicle arrangements

The legal wrapper (full novation, split-full novation, partial novation, reimbursement or other arrangement) is separate from employer accounting classification.

Employee-vehicle accounting modes:
- `CONDUIT_PAYROLL_ONLY`
- `EMPLOYER_LESSEE`
- `HEAD_LEASE_AND_SUBLEASE`

Classification requires documented facts, rationale, framework, effective date, assessor and independent approval. Active classification is not mutated in place; material changes use an approved successor/reclassification process.

### 3.3 Tax

GST, FBT, RFBA, ECM, PAYG and SG/OTE are distinct tax/payroll concepts. Tax results are evidence-driven and effective-dated. This module may maintain operational facts and calculation inputs, but Books owns GL postings and statutory ledger truth; Payroll owns pay-run execution. The detailed tax calculation specification is maintained separately from lease accounting classification.

## 4. Core aggregate boundaries

| Aggregate | Scope and invariant |
|---|---|
| Lease contract | One legally distinct contractual relationship or lease component; entity/ledger scoped |
| Lease parties | Stable party identity and effective-dated roles |
| Lease asset | Operational asset facts; not automatically an ROU or fixed asset |
| Contractual schedule | Amounts/dates under contract; not actual payments |
| Lease accounting schedule | Measurement under the selected standard; not a cash schedule |
| Employee-vehicle agreement/deed | Legal and operational employee-vehicle arrangement |
| Packaging profile | Employee/employer/provider account; may contain multiple deeds |
| Deduction schedule | Profile-owned, with optional deed attribution; instructions, not executed payroll |
| Packaging-pool transaction | Profile-owned actual operational transaction, with optional deed attribution |
| Classification assessment | Evidence-backed accounting conclusion, effective-dated and immutable after approval |
| Outbox event | Immutable source event and delivery state; not the Books journal |

Profile-level deductions and pool movements must be recorded once, not copied to every vehicle deed. Vehicle-specific residual and settlement facts remain deed-attributed.

## 5. Lifecycle requirements

The module must distinguish legal state, operational state and accounting posting state. Draft, accepted, active, suspended, modified, termination-initiated, reverted, expired, terminated and casualty/write-off are not interchangeable.

Every transition must define:
- permitted prior states and resulting state;
- actor capability and approval requirements;
- legal/effective date and date convention;
- affected contract, deed, asset, schedule and profile records;
- financial facts and whether a Books event is required;
- idempotency, retry, acknowledgement and reversal behaviour;
- audit evidence and reconciliation consequences.

Termination accounting is classification- and fact-specific. There is no universal wash-up journal. Clearing balances are reconciled, not forcibly zeroed. See the domain specification and #230/#508.

## 6. Storage and persistence

Canonical tenant-scoped storage is under `data/apps/leasing/<slug>.db`. The module database is isolated from Books and Payroll databases.

Current schema inventory includes the following families (physical names may evolve through forward migrations):
- contracts, assets, schedules, loss schedules, parties, payment lines and options;
- classifications, accounting schedules, compliance, credit reviews and approvals;
- packaging profiles, Novated deeds, deduction schedules and pool transactions;
- transactional outbox and local configuration.

Schema evolution must use forward-only, tested migrations, preserve tenant/entity/ledger scope and enforce aggregate ownership. Do not introduce cross-database foreign keys. The conceptual aggregate boundaries in the domain specification take precedence over accidental historical table layout.

## 7. API contract and capability map

The canonical API is mounted at `/leasing/api/v1`. The route inventory must be maintained against actual routes and OpenAPI; a planned endpoint must never be presented as implemented.

| Capability | Resource family | Contract requirement |
|---|---|---|
| Contract administration | `/contracts` | Create/read/update contracts; controlled lifecycle transitions |
| Assets and parties | Contract assets/parties | Validate ownership and relationship scope |
| Contractual schedules | Contract schedules/payment lines | Keep contractual obligations distinct from actual payments |
| Classification and measurement | Contract classification/accounting schedules | Evidence, standard, effective date, approvals and reproducible measurement |
| Commercial operations | CPI/modification, compliance, credit, collections, securitisation | Explicit permissions and auditable decisions |
| Novated profiles | `/novated-packaging-profiles` | Profile CRUD and multi-deed ownership |
| Novated deeds | `/novated-deeds` | Deed facts, lifecycle, residual/payout/settlement and audit |
| Payroll instructions | Profile/deed schedules | Effective-dated pre-tax/post-tax components; Payroll confirms execution |
| Packaging pool | Profile pool transactions | Profile-level ledger with optional deed attribution and auditable corrections |
| Opening balances | Profile-scoped opening workflow | Explicit account roles, one profile event, version/idempotency and linked reversal |
| Outbox/recovery | `/outbox` | Retry, correction, replay and exact acknowledgement identity |
| Reconciliation | `/reconciliation/control-balances` | As-of subledger-to-Books tie-out including pending/rejected events |

All endpoints enforce entity/ledger ownership and capabilities at the service boundary. UI visibility is not authorization.

## 8. Accounting event contract requirements

For employer-lessee and head-lease/sublease accounting events, #230 defines the versioned producer-to-Books contract. For employee-vehicle conduit payroll/remittance, tax/clearing, packaging-pool and external-settlement events, #512 owns the corresponding contract. Each applicable contract must cover:
- producer and event type/version;
- aggregate and idempotency scope;
- immutable payload schema and calculation provenance;
- effective date and period rules;
- currency and integer minor-unit precision;
- account roles and dimensions (no fixed chart codes);
- tax evidence and treatment;
- Books validation and journal derivation;
- acknowledgement IDs;
- duplicate/retry/lost-response/rejection/correction/reversal;
- subledger reconciliation invariant.

Books owns the journal. A generic payload-account-driven fallback is not sufficient for complex recognition, remeasurement, derecognition, tax or multi-line settlement events.

## 9. Security, SoD and audit

Use the canonical capability and permission model. Enforce entity, ledger, profile, deed and contract scope on every operation. Classification approval, material modifications, write-off, settlement, manual correction and outbox recovery must follow applicable segregation-of-duties rules. Record actor, role, timestamp, reason, before/after facts, evidence references and linked event identities.

## 10. Unsupported and blocked states

If a legal structure, accounting classification, tax treatment, evidence or event contract is unsupported or ambiguous, Entry.Lease must fail closed for accounting posting and irreversible transitions. It may preserve a safe draft and explain missing information. It must not silently approximate, fabricate settlement evidence or post a balancing entry to make a workflow appear complete.

## 11. Related normative documents

- [Leasing Domain Model and Accounting Boundaries](../leasing-domain-model.md) — domain concepts, classification and lifecycle invariants.
- [Leasing Accounting Profiles](../leasing-accounting-profiles.md) — supported accounting scope and deferred capabilities.
- [Australian Employee-Vehicle Tax, FBT and RFBA](../australian-employee-vehicle-fbt-rfba.md) — FBT, RFBA, operating-cost/logbook and ECM forecast requirements.
- [Accounting Posting Rules Register](../accounting-posting-rules-register.md) — source-verified producers and Books handlers.
- [ADR-0011](../../adr/0011-canonical-lease-module-consolidation.md) — canonical module and compatibility path.
- [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) — outbox delivery contract.
- [#230](https://github.com/chrissherlock/entry/issues/230) — Lease-to-Books lifecycle posting contracts.
- [#402](https://github.com/chrissherlock/entry/issues/402) — canonical Novated packaging profile and service parity.
- [#508](https://github.com/chrissherlock/entry/issues/508) — current alpha Novated closure/write-off lifecycle.
- [#512](https://github.com/chrissherlock/entry/issues/512) — employee-vehicle agreement, evidence-backed accounting classification, and conduit payroll/remittance, tax/clearing, packaging-pool and external-settlement event contracts.
