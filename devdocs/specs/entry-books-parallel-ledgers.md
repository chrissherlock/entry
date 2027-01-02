# Entry.Books — Parallel Ledgers and Multiple Accounting Bases

- **Document type:** Functional, accounting and technical feature specification
- **Status:** Proposed — design baseline for review; not implementation authority
- **Owner:** Entry.Books (entry.books)
- **Last updated:** 2027-01-03
- **Standards review:** IFRS Accounting Standards and Australian Accounting Standards review completed 2027-01-03; see Sections 3.5, 4.4, 6.6–6.7 and 14.3–14.5.
- **Related implementation plan:** [Parallel Ledgers implementation plan](../plans/2026-12-21-entry-books-parallel-ledgers-plan.md)
- **Related ADRs:** [ADR-0002 — Accounting Entity, Ledger and Multi-Entity Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md), [ADR-0006 — Control Account Enforcement and Subledger Tie-Out](../../docs/adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010 — Transactional Outbox and Event Delivery Lifecycle](../../docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012 — Per-Module RBAC and Cross-Module SoD](../../docs/adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Related issues:** [#927 — Validated journal-write boundary](https://github.com/chrissherlock/entry/issues/927), [#1014 — Books functional-currency inheritance and immutability](https://github.com/chrissherlock/entry/issues/1014), [#126 — Monetary model](https://github.com/chrissherlock/entry/issues/126), [#129 — Command/event conformance](https://github.com/chrissherlock/entry/issues/129), [#929 — Multi-entity consolidation](https://github.com/chrissherlock/entry/issues/929)

> **Status warning:** This is a detailed proposed specification. It is a design baseline, not proof that the feature exists, that every design decision is accepted, or that implementation has been authorised. Binding architecture requires a reviewed and accepted ADR. Delivery requires separately scoped issues and verification evidence.

---

## 1. Executive summary

Entry.Books should support **parallel accounting ledgers**: multiple complete, independently balanced sets of books for the same legal/accounting entity, related through a governed Ledger Group and representing different accounting bases or reporting purposes.

A business has one set of economic activities, but may need several valid accounting representations because recognition, measurement, classification or presentation policies differ. It should not duplicate operational records or rely on disconnected spreadsheets to produce each accounting view.

The intended model is:

- One Bookkeeping System represents one legal/accounting entity and owns one authoritative functional currency.
- A Ledger Group relates ledgers belonging to that one Bookkeeping System.
- Each ledger remains a complete accounting book with its own chart of accounts, journals, periods, balances, controls and audit trail.
- One designated leading ledger is the ordinary posting entry point for shared operational events.
- Parallel ledgers receive corresponding accounting representations through Books-controlled posting orchestration.
- Where accounting treatment is identical, Books may create a mapped mirror.
- Where treatment differs, Books must apply an explicit, versioned transformation or a separately authorised ledger-specific adjustment. A blind copy is not accounting transformation.
- A successful grouped posting is atomic across all required ledgers.
- Every difference between ledgers must be attributable, explainable and auditable.

The feature is owned by **Entry.Books**. Operational modules remain owners of their operational records and calculations. Catalog/Core owns Bookkeeping System identity and tenant lifecycle. Multi-entity consolidation remains separate.

### 1.1 The core rule

**One operational business event; one trusted accounting command; multiple governed accounting representations; every difference explainable and auditable.**

### 1.2 What this is not

Parallel ledgers are not:
- Multiple legal entities inside one Bookkeeping System.
- Multi-currency books within one Ledger Group.
- A consolidation engine.
- A second general-ledger implementation inside each satellite module.
- A way to duplicate every operational record.
- A label or setting that makes an ordinary ledger tax-basis, cash-basis or IFRS-compliant.
- A universal journal replacing Entry's per-ledger journal model.

---

## 2. Where the feature sits

The feature belongs to Entry.Books because it governs accounting representation of events, ledger membership, journals, mappings, ledger balances, period controls and financial reporting.

![Entry.Books parallel-ledger architecture](assets/parallel-ledgers-architecture.svg)

1. **Catalog/Core** establishes the isolated Bookkeeping System and its legal/accounting entity identity.
2. **Bookkeeping System** owns the entity's authoritative functional currency and Books database boundary.
3. **Entry.Books** owns the Ledger Group, member ledgers, posting orchestration, mappings, journals, controls and reports.
4. **Operational modules** own source business records and domain calculations, and submit trusted accounting events or commands to Books.
5. **Consolidation** consumes entity-level financial information from separate Bookkeeping Systems; it does not turn those entities into members of one Ledger Group.

### 2.1 One entity versus multiple entities

| Situation | Correct Entry representation |
|---|---|
| One company needs statutory accounts and a tax computation | One Bookkeeping System; statutory accounting records plus tax-basis schedules and current/deferred tax accounting; a separate tax ledger only if separately justified |
| One company needs statutory and management reporting | One Bookkeeping System; use reporting views where recognition/measurement is the same; use a Ledger Group only where distinct accounting records and balances are genuinely required |
| One Australian company and one US subsidiary | Two Bookkeeping Systems; separate functional currencies |
| One company wants USD presentation of AUD-functional accounts | One AUD-functional Books System; presentation-currency translation in reporting |
| A group needs consolidated statements | Consolidation across separate Bookkeeping Systems |

A Ledger Group must never cross Bookkeeping System boundaries. A different functional currency requires a separately governed Bookkeeping System. This extends ADR-0002 and the functional-currency work tracked by #1014.

---

## 3. Accounting primer: what, why and how

### 3.1 One economic reality can have several accounting answers

A business buys a vehicle for $60,000. It is one purchase, one vehicle, one supplier invoice and one payment. Yet the amount recognised as depreciation in a particular period may differ by accounting basis.

For illustration:

| Accounting view | Useful life / treatment | Year-one amount |
|---|---|---:|
| Statutory accounting | Five-year straight-line depreciation | $12,000 |
| Tax computation | Tax depreciation deduction under applicable tax law | $20,000 |
| Management accounting | Six-year straight-line depreciation | $10,000 |

The business has not bought three vehicles. The operational asset record remains singular. Statutory and management accounting may require distinct depreciation schedules and journals if their policies differ. The tax deduction is a tax-basis amount, not automatically a second financial-reporting ledger; the difference between accounting carrying amount and tax base must feed the applicable current/deferred tax accounting.

Parallel ledgers preserve this distinction:
- The **operational fact** is singular.
- The **accounting policy** is basis-specific.
- The **journal and balance** are ledger-specific.

### 3.2 Why separate ledgers are preferable to one mixed ledger

A single ledger that mixes statutory, tax and management adjustments makes it difficult to identify which balances belong in which financial statements. Separate systems duplicate operational records and introduce reconciliation problems. External spreadsheets weaken auditability and make results difficult to reproduce.

Parallel ledgers provide separate, independently balanced accounting books while retaining a governed relationship between them.

### 3.3 Accounting basis is not merely a label

The following are different concepts and must not be treated as synonyms:

- **Accounting framework:** for example, a jurisdiction's adopted financial reporting standards.
- **Accounting basis or purpose:** statutory, tax, management, local GAAP or special purpose.
- **Recognition policy:** when an asset, liability, income or expense is recognised.
- **Measurement policy:** how an amount is measured, such as cost, fair value or amortised cost.
- **Accounting method:** accrual or cash recognition, where genuinely implemented.
- **Presentation:** how recognised balances are classified and displayed.

An existing field such as accounting_method = cash is not proof of a working cash-basis ledger. Cash accounting requires settlement-driven recognition rules, allocation behaviour, cut-off rules and appropriate treatment of prepayments, accruals and other timing items. A cash-basis management view must not be presented as IFRS/AASB general-purpose financial statements, which use accrual accounting except for cash-flow information. A label alone must never imply compliance.

### 3.4 Four distinct posting outcomes

1. **Mirror:** the same accounting treatment is represented in another ledger, using that ledger's account and dimension mappings.
2. **Transform:** the same source business event produces a different accounting result because a versioned accounting rule applies.
3. **Ledger-specific adjustment:** an authorised journal records a difference that is not generated as part of the ordinary source event.
4. **No posting:** a source event is not applicable to a particular basis, and the reason is explicit and auditable.

A transformation may produce additional, fewer or differently valued journal lines. It must not be modelled as a blind copy. A no-posting outcome must not silently omit an event: the applicable rule and outcome must be recorded so completeness can be verified.

### 3.5 Accounting standards do not prescribe a ledger topology

IFRS Accounting Standards and Australian Accounting Standards prescribe recognition, measurement, presentation and disclosure outcomes. They do not require an entity to maintain one general ledger for every framework, reporting tier, tax computation or management view. A Ledger Group is an Entry product architecture for maintaining distinct accounting records where useful; it is not itself an accounting-standard compliance mechanism.

Before creating a parallel ledger, determine whether the requirement is a different recognition or measurement basis; a tax computation or tax-basis schedule; a presentation, classification or disclosure profile over the same recognised balances; a management reporting view; or a genuinely separate reporting entity or foreign operation with its own functional currency.

Do not create a parallel ledger merely because two reporting outputs have different layouts, disclosure tiers, labels or currency presentation. Conversely, do not collapse genuinely different recognition and measurement outcomes into a report filter.

A statutory compliance claim requires the complete applicable framework, including recognition, measurement, presentation, disclosure, comparative information, transition, elections, estimates, judgements and entity-specific applicability. A ledger name, purpose code, mapping set or successful posting test is not evidence of compliance.

---

## 4. Goals, non-goals and design principles

### 4.1 Goals

The feature must:
- Maintain multiple independently balanced books for one entity.
- Relate books through a Ledger Group with exactly one leading ledger.
- Preserve one authoritative operational record per business event.
- Route shared accounting events to all required group members.
- Support mapped mirrors and basis-specific transformations.
- Permit controlled ledger-specific adjustments.
- Preserve per-ledger charts, journals, periods, reports and access boundaries.
- Enforce atomicity, idempotency, reversals and period controls.
- Explain differences through provenance and reconciliation.
- Support group activation, cut-over, suspension, retirement, backup and restore.
- Make the selected ledger and accounting purpose clear in the user experience.

### 4.2 Non-goals for the initial release

The initial feature does not implement:
- Multi-entity consolidation or intercompany elimination.
- Different functional currencies inside one group.
- Different fiscal calendars inside one group.
- A universal journal or shared journal-line table.
- Independent satellite-module general ledgers.
- Automatic historical backfill or journal relabelling.
- A universal tax engine or jurisdiction-wide compliance guarantee.
- Unreviewed automatic accounting-policy selection.
- Every possible valuation difference for assets, leases, loans and inventory.

### 4.3 Governing principles

1. **Books owns accounting authority.** No satellite module writes journals directly into parallel ledgers.
2. **Operational facts are not duplicated.** Basis-specific accounting data references the same underlying source identity.
3. **Each ledger is complete.** A parallel ledger is not merely a report filter or disposable copy.
4. **Currency is inherited.** Every group member has the Bookkeeping System's functional currency.
5. **Mappings are explicit.** Similar account names or codes are not proof of semantic equivalence.
6. **Transformations are versioned.** The system can reproduce why a journal was generated.
7. **Atomicity is mandatory.** A required posting cannot succeed in only some group members.
8. **Posted history is immutable.** Corrections use reversals or governed compensating entries.
9. **Differences are explainable.** Reconciliation must account for every permitted variance.
10. **Configuration is not implementation.** A purpose label cannot claim an accounting treatment that has not been built and verified.
11. **Framework compliance is end-to-end.** Ledger balances alone cannot establish compliance; presentation, disclosures, comparative information, transition requirements and entity-specific elections must also be supported or explicitly declared out of scope.
12. **Tax accounting is not tax bookkeeping.** A tax-basis schedule or tax-purpose ledger does not replace current-tax and deferred-tax accounting required by the applicable framework.
13. **Disclosure tiers are not measurement bases.** A reduced-disclosure framework must not be modelled as a different ledger unless there is a separately justified recognition or measurement difference.

### 4.4 Reporting-framework and accounting-basis profiles

The implementation must distinguish these dimensions; they must not be collapsed into the existing purpose field:

| Dimension | Examples | What it controls | Ledger implication |
|---|---|---|---|
| Jurisdiction and authoritative framework | IFRS Accounting Standards; Australian Accounting Standards (AASB); another jurisdiction's adopted GAAP | Applicable requirements, local modifications, effective dates and authoritative text | Does not automatically require a separate ledger |
| Reporting-entity classification | For-profit; not-for-profit; public sector; superannuation; regulated entity | Entity-specific scope, recognition/presentation requirements and additional paragraphs | Separate ledger only where accounting records genuinely differ |
| Reporting tier / disclosure regime | AASB Tier 1; AASB Tier 2 Simplified Disclosures under AASB 1053/AASB 1060 | Disclosure requirements and eligibility | Normally a reporting/disclosure profile, not a separate recognition/measurement ledger |
| Accounting policy and elections | Cost/revaluation model; permitted recognition and measurement elections; estimates and judgements | Recognition, measurement, classification and timing | May require a distinct ledger where balances differ |
| Tax computation | Taxable profit, tax bases, temporary differences, current/deferred tax | Tax return calculations and income-tax accounting | Tax schedules/subledger and tax journals; not automatically a full tax-purpose ledger |
| Presentation and disclosure | IFRS 18 / AASB 18 presentation; note disclosures; comparative periods | Statement structure, categories, subtotals, disaggregation and disclosures | Usually a reporting layer over ledger data |
| Management reporting | Budget, adjusted EBITDA, cash view, operational KPIs | Internal decision-useful reporting | Separate ledger only if governed accounting records are genuinely required |

For Australian entities, AASB 1060 is a simplified-disclosure standard for eligible Tier 2 entities. It retains Australian Accounting Standards recognition and measurement requirements; it changes disclosure requirements (and specified presentation requirements), not the underlying measurement basis. Model Tier 2 eligibility and disclosure selection separately from ledger membership.

The framework profile must be effective-dated and versioned by reporting period. It must identify the authoritative framework and edition, amendments adopted, commencement and transition provisions, early-adoption choices, reporting-entity type, reporting tier, material accounting-policy elections and relevant jurisdictional additions. Do not infer that IFRS and AASB are interchangeable merely because many requirements are substantially aligned.

**Standards baseline for this specification (not an exhaustive compliance checklist):**

| Topic | IFRS reference | Australian reference | Design consequence |
|---|---|---|---|
| Conceptual foundations and recognition | Conceptual Framework | AASB Conceptual Framework | Store policy rationale and recognition/measurement provenance |
| Financial-statement presentation | IAS 1, transitioning to IFRS 18 | AASB 101, transitioning to AASB 18 | Reporting engine must support applicable presentation regime and transition |
| Accounting policies, estimates and errors | IAS 8 | AASB 108 | Version policy choices; distinguish policy changes, estimate changes and prior-period errors |
| Financial instruments and impairment | IFRS 9; IFRS 7 | AASB 9; AASB 7 | Classification, measurement, expected-credit-loss and disclosure rules are not generic journal mappings |
| Revenue | IFRS 15 | AASB 15 | Contract/performance-obligation recognition and contract balances need source facts |
| Inventory | IAS 2 | AASB 102 | Cost formulas, net realisable value and write-down/reversal evidence |
| Property, plant and equipment | IAS 16 | AASB 116 | Component accounting, depreciation, revaluation and derecognition |
| Impairment | IAS 36 | AASB 136 | Recoverable amount, CGUs and impairment/reversal logic |
| Provisions and contingencies | IAS 37 | AASB 137 | Recognition thresholds, best estimate and disclosures |
| Income taxes | IAS 12 | AASB 112 | Current/deferred tax, tax bases and temporary differences |
| Foreign currency | IAS 21 | AASB 121 | Functional-currency determination, foreign operations, exchange differences and translation |
| Leases | IFRS 16 | AASB 16 | Lessee/lessor recognition and measurement; domain schedules required |
| Cash flows | IAS 7 | AASB 107 | Cash-flow statement classification and reconciliation |
| Events after reporting period | IAS 10 | AASB 110 | Adjusting/non-adjusting events and disclosure cut-off |
| Employee benefits | IAS 19 | AASB 119 | Measurement and actuarial/obligation data where applicable |
| Borrowing costs | IAS 23 | AASB 123 | Qualifying assets and capitalisation periods |
| Related parties | IAS 24 | AASB 124 | Relationship and transaction disclosures |
| Fair value | IFRS 13 | AASB 13 | Valuation inputs, hierarchy and disclosures |
| Investment property | IAS 40 | AASB 140 | Classification and measurement model |
| Consolidated/separate statements | IFRS 10 / IAS 27 | AASB 10 / AASB 127 | Reporting-entity boundary and consolidation remain distinct from Ledger Groups |
| Australian reporting tiers | — | AASB 1053 and AASB 1060 | Eligibility and disclosure profile; not a second measurement basis |

The standards matrix is a scoping aid. Each supported framework pack must maintain a complete, period-specific standards inventory, including amendments, interpretations, effective dates, transition rules and entity-specific applicability. This feature alone does not deliver those accounting engines.

**Selected authoritative references (always use the compilation/version applicable to the reporting period):**
- [IFRS 18 — Presentation and Disclosure in Financial Statements](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-18-presentation-and-disclosure-in-financial-statements/)
- [IAS 8 — Basis of Preparation of Financial Statements](https://www.ifrs.org/issued-standards/list-of-standards/ias-8-basis-of-preparation-of-financial-statements/)
- [IFRS 9 — Financial Instruments](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-9-financial-instruments/)
- [IFRS Conceptual Framework](https://www.ifrs.org/issued-standards/list-of-standards/conceptual-framework/)
- [AASB 18 — Presentation and Disclosure in Financial Statements](https://www.aasb.gov.au/admin/file/content105/c9/AASB18_06-24.pdf)
- [AASB 1060 — 2026 compiled Tier 2 Simplified Disclosures](https://standards.aasb.gov.au/aasb-1060-aug-2025)
- [AASB 112 — Income Taxes](https://standards.aasb.gov.au/aasb-112-sep-2023)
- [AASB official standards register](https://standards.aasb.gov.au/accounting-standards)

---

## 5. Domain terminology

| Term | Meaning |
|---|---|
| Bookkeeping System | The isolated accounting environment for one legal/accounting entity. |
| Ledger | A complete double-entry set of books within a Bookkeeping System. |
| Ledger Group | A governed relationship between one leading ledger and one or more parallel ledgers. |
| Leading ledger | The designated ordinary posting entry point and default accounting basis for shared events. |
| Parallel ledger | A complete member ledger representing another accounting basis or reporting purpose. |
| Source event | The immutable identity of an operational business event submitted for accounting. |
| Accounting command | A trusted request to Books to construct and post accounting representations for a source event. |
| Posting batch | The durable logical grouping of all ledger-specific posting outcomes for one source event. |
| Mirror | A mapped corresponding journal whose accounting treatment is equivalent to the source representation. |
| Transformation | A deterministic, versioned accounting rule deriving a basis-specific representation from source facts. |
| Ledger-specific adjustment | An independently authorised journal recording a basis-specific difference. |
| No-posting outcome | An explicit, rule-backed determination that a source event does not create a journal in a particular ledger. |
| Mapping set | Effective-dated account, tax-code and dimension mappings used for a group member. |
| Policy version | Immutable identifier for the accounting rules used to derive a posting. |
| Functional currency | Currency of the entity's primary economic environment; authoritative at Bookkeeping System level. |
| Presentation currency | Currency used to display financial statements; it does not change functional currency. |
| Reporting-framework profile | Effective-dated selection of the authoritative framework, jurisdictional requirements, entity type, reporting tier and applicable edition. |
| Disclosure profile | Effective-dated presentation/disclosure requirements applied to reporting outputs; it does not itself create a new measurement basis. |
| Tax base | Amount attributed to an asset or liability for tax purposes under the applicable tax law. |
| Temporary difference | Difference between the carrying amount of an asset or liability and its tax base, subject to the applicable income-tax standard. |
| Tax-basis schedule | Supporting record of tax values and movements used for taxable-profit and tax-base calculations; not necessarily a general ledger. |
| Cut-over date | Date from which the group becomes responsible for complete parallel accounting. |

---

## 6. Ledger Group model

### 6.1 Membership

A group has:
- One Bookkeeping System identity.
- Exactly one leading ledger.
- One or more parallel ledgers once active.
- A stable group identity.
- A defined purpose and accounting basis for every member.
- An effective date and cut-over date.
- A lifecycle state.
- Versioned mappings and policies.
- A complete audit history.

A ledger may belong to at most one active Ledger Group. A group cannot contain a ledger from another Bookkeeping System. A standalone ledger continues to behave as it does today.

### 6.2 Leading ledger semantics

The leading ledger is the default accounting entry point for ordinary shared operational events. It provides the default basis and a familiar starting point for existing Books integrations.

It is **not** a claim that its accounting values are universally correct for every other basis. It is not a substitute for source operational facts or basis-specific calculations.

Books must use the source event plus selected policy and mapping versions to derive each member's representation. The leading-ledger journal may be the default representation, but a parallel ledger result must not be assumed identical where the basis differs.

### 6.3 Parallel ledger semantics

Each parallel ledger:
- Has its own immutable ledger identity.
- Has its own chart of accounts and account IDs.
- Has its own journal entries and lines.
- Has its own balances and reports.
- Has its own period locks and fiscal-period records.
- Uses the Bookkeeping System's functional currency.
- Is assigned an explicit accounting purpose and basis.
- Receives required shared postings through Books orchestration.
- May receive authorised ledger-specific adjustments.
- Retains its own audit and access controls.

### 6.4 Initial bounded group size

The existing implementation plan proposes a leading ledger plus up to three parallel ledgers. This is a capacity guard, not an accounting principle. The limit must be confirmed through performance tests and operational UX review before acceptance. It must be governed product configuration, not caller-controlled payload data.

### 6.5 Purpose taxonomy

Proposed initial purpose values:
- STATUTORY
- TAX
- MANAGEMENT
- LOCAL_GAAP
- OTHER

Purpose is descriptive and drives workflow defaults only. It does not establish legal compliance or select a complete accounting policy by itself.

Each member must additionally identify its accounting framework/basis, policy package and effective version. Free-text purpose alone is insufficient for posting decisions.

### 6.6 Disclosure tiers and presentation profiles

A reporting-tier or disclosure-profile change must not automatically create a new ledger. In particular, an eligible Australian Tier 2 entity continues to apply Australian Accounting Standards recognition and measurement requirements; AASB 1060 supplies its simplified disclosure requirements. The reporting layer must select the correct profile and apply all required disclosures, including additional disclosure where necessary for fair presentation.

IFRS 18 and AASB 18 introduce new presentation and disclosure requirements, including defined profit-or-loss subtotals and disclosures for management-defined performance measures. The profile must be selected by reporting framework, entity type and reporting period, and must support retrospective transition and comparative information where required. For most relevant entities the commencement date is annual periods beginning on or after 1 January 2027; AASB 18 has a later 1 January 2028 commencement for specified not-for-profit private/public sector entities and superannuation entities. Do not apply one global effective date to every Australian entity.

A management-defined performance measure is a presentation/disclosure concept, not a new accounting basis or ledger. The reporting engine must preserve reconciliation to the most directly comparable IFRS/AASB subtotal and the required explanatory disclosures when the relevant standard applies.

### 6.7 Foreign operations and functional-currency boundary

The one-functional-currency-per-Bookkeeping-System rule is an Entry product boundary, not a claim that every operation within one legal entity must have the same functional currency. IAS 21/AASB 121 determine functional currency by the primary economic environment and contain specific requirements for foreign operations, including operations whose functional currency differs from that of the reporting entity.

The current Ledger Group proposal does not support multiple functional currencies within one Bookkeeping System. It must state this as an explicit scope limitation and must not classify a foreign branch as a separate legal entity merely to fit the data model. The 2027 Australian reporting profile must also capture AASB 2025-4 amendments to AASB 121/AASB 129 addressing lack of exchangeability, effective for annual reporting periods beginning on or after 1 January 2027. Before claiming support for an entity with a foreign operation, Entry needs a separately designed and tested foreign-operation accounting/translation contract (including applicable exchange-difference treatment and net-investment considerations). Presentation-currency translation alone is not a substitute for foreign-operation accounting.

---

## 7. Accounting event and posting architecture

### 7.1 Source of truth

The operational module remains authoritative for the business fact:
- Receivables owns invoice and receipt records.
- Payables owns supplier bills and payment workflow.
- Payroll owns payroll calculations and payroll runs.
- Assets owns asset records and operational asset lifecycle.
- Stock owns inventory movements and valuation facts.
- Lease and Loan own their respective contracts and schedules.

Books owns the accounting interpretation and persisted general-ledger results.

A source event must carry a stable event identity, tenant/system identity, source module, event type, effective accounting date, source record reference, idempotency identity and sufficient validated facts to evaluate applicable policies.

### 7.2 Posting flow

![Parallel-ledger posting flow](assets/parallel-ledgers-posting-flow.svg)

1. The source module records and validates its operational event.
2. The module submits one trusted accounting command to Books.
3. Books resolves the Bookkeeping System, active Ledger Group and required member ledgers.
4. Books resolves effective-dated mapping and policy versions.
5. Books derives one posting outcome for each required member: mirror, transform or explicit no-posting.
6. Books validates accounts, dimensions, tax provenance, period state, balance, control-account ownership, permissions and approval state.
7. Books persists the posting batch and all required journals atomically.
8. Books returns the batch identity and ledger-specific journal identities.
9. The source module retains the canonical Books reference for reconciliation.

### 7.3 Posting batch

A posting batch is the logical accounting result of one source event across a Ledger Group.

It must retain:
- Posting batch ID.
- Bookkeeping System ID.
- Ledger Group ID and group configuration version.
- Source module and source event ID.
- Source record reference.
- Command/idempotency identity.
- Accounting date and relevant effective date.
- Actor or trusted service identity.
- Policy version per member.
- Mapping version per member.
- Outcome per member.
- Journal entry ID where a journal was produced.
- No-posting reason where no journal was produced.
- Correlation ID and audit references.
- Creation and finalisation timestamps.

The posting batch is not a replacement for per-ledger journals. It is the durable relationship between them.

### 7.4 Per-member posting outcomes

For every required group member, the batch must record exactly one outcome:
- POSTED_MIRROR
- POSTED_TRANSFORMED
- NO_POSTING_APPLICABLE
- REJECTED (only before the batch commits; rejected outcomes are diagnostic, not a successful batch state)

A successful batch cannot have a required member left unresolved.

### 7.5 Mirror versus transform

A mirror is valid only if accounting meaning and measurement are equivalent after permitted account/dimension mapping.

A transformation is required when the basis changes recognition, measurement, classification or timing.

Examples:
- A common supplier invoice may mirror into statutory and management ledgers when both use the same expense recognition.
- Depreciation may transform into distinct statutory and tax amounts.
- A cash-basis or special-purpose view may recognise a receipt on settlement rather than mirror the accrual invoice journal.
- A tax adjustment may be a separate ledger-specific adjustment rather than a transformed copy of the original invoice.

A transformation must be deterministic, testable and versioned. It must use source facts and approved policy inputs, not infer required facts from an already-posted journal.

### 7.6 No-posting outcome

Some events are not applicable to every basis. Books must record an explicit no-posting outcome with:
- Applicable rule and version.
- Target ledger.
- Reason code and explanation.
- Effective date.
- Source event identity.
- Actor/system identity.

A silent omission is not acceptable. Completeness checks must distinguish legitimate no-posting from a missing journal.

### 7.7 Atomicity

All required member outcomes for a posting batch must commit or roll back together.

If any member fails due to a closed period, missing mapping, inactive account, invalid tax provenance, unbalanced journal, failed transformation, permission failure or persistence error, the batch must not leave a partial set of committed journals.

The implementation should use the existing single Books database transaction boundary because member ledgers reside within the same Bookkeeping System database. It must not split group posting into asynchronous best-effort writes.

The outbox may publish the committed batch after commit. It must not be used to make ledgers eventually consistent.

### 7.8 Idempotency

The source event identity and command idempotency key identify the posting batch, not each mirror independently.

A retry of the same command must return the original completed result or a stable in-progress/rejected result. It must never create a second journal in any member.

Persistence constraints must prevent duplicate member outcomes and duplicate journals for a batch/member pair. Application-level pre-checks alone are insufficient.

### 7.9 Reversals

A leading/source-event reversal must reverse all linked member journals in one atomic operation, subject to period and authorisation rules.

A mirror cannot be independently reversed by an ordinary user. A transformed journal is reversed through its batch relationship and policy provenance.

Ledger-specific adjustments may be reversed independently within their own ledger if the adjustment is not part of a shared source-event batch.

No posted journal is silently edited or deleted.

---

## 8. Accounting mappings and transformation policy

### 8.1 Account mappings

A leading account ID cannot be assumed to exist or mean the same thing in another ledger.

Each parallel member requires an effective-dated mapping from the source accounting concept to its target account. Matching account codes may be suggested as a default, but code equality is not proof of semantic equivalence.

A mapping record should identify:
- Ledger Group and member ledger.
- Source account or accounting concept.
- Target account.
- Effective-from and effective-to dates.
- Mapping status.
- Mapping version.
- Mapping rationale.
- Creator, approver and audit references.

Activation must fail where required mappings are absent, ambiguous, inactive or invalid.

### 8.2 Dimension and tax mappings

The same discipline applies to:
- Tax codes and tax-code versions.
- Departments.
- Cost centres.
- Locations.
- Projects.
- Tracking categories.
- Other accounting dimensions.
- Control-account roles and ownership metadata.

Tax provenance must retain the effective tax-code version used for each posting. Mapping a tax code by display name is insufficient.

### 8.3 Mapping version immutability

A posted batch must retain the exact mapping version used. Changing a mapping later must not alter historical journals.

Mapping changes must be effective-dated, audited and approved. Retroactive changes require a separately governed correction process.

### 8.4 Transformation rules

A transformation rule must define:
- Source event types and applicable source facts.
- Target member ledger and accounting basis.
- Recognition and measurement logic.
- Account and dimension mapping dependencies.
- Rounding and precision policy.
- Effective dates.
- Policy version.
- Preconditions and rejection behaviour.
- Test vectors and expected results.
- Approval and change history.

The rule must be deterministic for the same source facts and policy version.

The system must not allow arbitrary user-supplied scripts or executable expressions to run as accounting transformations. The rule model must use governed, typed policy definitions and application-owned calculation functions.

### 8.5 Ledger-specific adjustments

A ledger-specific adjustment is not an ordinary mirror. It must identify:
- Target ledger.
- Accounting reason and adjustment type.
- Relevant source event or underlying balance.
- Policy reference, where applicable.
- Effective accounting date.
- Actor and approval.
- Reversal relationship.
- Evidence or supporting reference.

The initial release should forbid ledger-specific adjustments to satellite-owned control accounts unless a separately accepted contract explicitly authorises them.

### 8.6 Opening balances and cut-over

A new parallel ledger must not begin receiving current postings without a valid opening position.

The cut-over procedure must:
1. Define group membership and effective date.
2. Complete mappings and policy configuration.
3. Validate the leading ledger trial balance at cut-over.
4. Determine opening balances for each parallel basis.
5. Record approved basis-specific opening differences.
6. Validate each member's trial balance independently.
7. Reconcile the opening position and document all differences.
8. Establish the historical posting boundary.
9. Prevent unapproved backdated postings across the boundary.
10. Activate the group and record approval evidence.

Opening balances need not be identical where the accounting basis requires a different carrying value. Every difference must have a documented basis and provenance.

Automatic historical replay/backfill is out of scope for the initial release.

---

## 9. Periods, controls and close

### 9.1 Period eligibility

Every member outcome must be valid for the accounting date in its target ledger.

If one required member is locked, the complete posting batch fails. The error must identify the affected ledger and period.

### 9.2 Group close

Group close is coordinated but does not erase per-ledger close controls.

Before a group is reported closed, Books must:
- Confirm no incomplete posting batches.
- Confirm every required source event has a terminal outcome in every member.
- Confirm all mirrors/transforms are complete.
- Confirm ledger-specific adjustments are posted or explicitly outstanding.
- Confirm control-account tie-outs are within accepted tolerance (normally zero).
- Confirm all member ledgers meet their individual close prerequisites.
- Produce a group consistency report.

Year-end closing journals remain ledger-local system entries. Group close verifies the complete set of books; it does not force all member journals to be identical.

### 9.3 Suspension

Suspending a group stops new shared posting batches from being committed under the group. It does not delete or detach historical journals.

The system must define whether operational events are rejected or queued for explicit controlled recovery. The default safe behaviour is to reject with a stable error and retain the source event for retry after authorised reactivation.

### 9.4 Concurrency

Concurrent posting, mapping changes, period close, group suspension and membership changes must be serialised or protected by version checks so a posting cannot validate against one configuration and commit against another.

A posting batch must capture the group, mapping and policy versions it used. A configuration version change during processing must cause retry or rejection, not a mixed-version batch.

---

## 10. Control accounts and operational modules

### 10.1 Control-account ownership

Existing control-account ownership and subledger tie-out rules remain in force in every member ledger.

Mirrors and transformations must preserve source module identity, source event, posting channel, control-account role and original actor attribution.

A parallel ledger cannot be used to bypass the owner module's validation.

The initial release should reject direct satellite postings addressed to parallel ledgers. Satellites submit one event to Books; Books orchestrates member outcomes.

### 10.2 Basis-specific operational calculations

Some transformations require more than source journal lines. For example, tax depreciation requires the asset's tax basis and tax depreciation policy; statutory depreciation requires its own useful life and residual value.

The owning operational domain must provide or own those facts and calculations under a documented contract. Books owns the accounting result, mapping, journal, ledger and audit record.

A domain may provide a basis-specific calculation result, but it must not write the resulting journal directly into a parallel ledger.

### 10.3 Reconciliation layers

Two distinct reconciliations are required:

1. **Operational-to-Books reconciliation:** did each operational event produce the correct accounting result in Books?
2. **Leading-to-parallel reconciliation:** did each required group member receive the correct mirror, transformation or explicit no-posting outcome?

A third control-account tie-out reconciles satellite subledger balances to the relevant control accounts in each ledger.

These controls must remain separately identifiable.

---

## 11. Persistence and API design direction

This section is a design direction, not a final schema contract. Exact columns, constraints and migration sequence belong in the accepted ADR and implementation issues.

### 11.1 Preserve the existing per-ledger journal model

Keep journal_entries.ledger_id and the existing per-ledger journal-line model. Do not add a universal ledger_id to journal lines or replace all ledger-specific queries with a universal-journal architecture as part of this feature.

The existing model is already deeply used by reports, subledger tie-outs, periods and access controls. A group relationship should be additive.

### 11.2 Candidate persistence concepts

- ledger_groups: identity, Bookkeeping System ownership, status, leading ledger, cut-over date, version and lifecycle audit.
- ledger_group_members: membership, ledger, role, purpose, accounting basis and effective dates.
- ledger_group_mapping_sets: immutable mapping-set identity/version and approval state.
- ledger_account_mappings: source-to-target account mapping.
- Equivalent typed mapping structures for tax codes and dimensions.
- ledger_group_policy_sets: policy package/version references.
- ledger_posting_batches: source event, idempotency, group version and final batch status.
- ledger_posting_outcomes: one row per required member with outcome, policy/mapping versions and journal reference or no-posting reason.
- Journal provenance fields or a related immutable journal provenance table identifying batch, posting scope and mirror/transformation relationship.

Avoid a generic untyped key/value mapping table for financial policy. Prefer typed relationships with enforceable foreign keys and uniqueness constraints.

### 11.3 Required integrity constraints

The final schema must enforce, as far as SQLite supports:
- One leading ledger per group.
- One group membership per ledger.
- A ledger's membership is within one Bookkeeping System.
- No duplicate outcome for a batch/member.
- No duplicate journal for a batch/member.
- A mirror references a valid source journal or posting batch.
- Posting provenance is immutable after posting.
- Mapping versions used by posted batches remain addressable.
- Functional currency and fiscal-year eligibility are checked at activation and posting.
- Historical journals are not rewritten by group configuration changes.

### 11.4 API capabilities

The API will need to:
- Create and inspect groups.
- Add/remove eligible members through governed lifecycle operations.
- Configure and validate mapping sets.
- Configure policy-set references.
- Preview group activation and cut-over.
- Activate, suspend and retire a group.
- Submit and inspect posting batches.
- Reverse a source posting batch.
- Post ledger-specific adjustments.
- Run group consistency checks.
- Compare member ledgers.
- Review mapping and posting exceptions.

The existing canonical Books posting boundary remains the entry point. A caller must not choose privileged posting scope in an untrusted payload. Books derives the outcome from the target group, member role and approved policy.

### 11.5 API versioning and contracts

The existing implementation plan proposes additive Books API and ledger-event contract increments. Exact version numbers must be checked against the compatibility manifest at implementation time rather than copied blindly from an older plan.

The contract must return:
- Posting batch ID.
- Leading journal ID, where applicable.
- Member outcome summaries.
- Member journal IDs.
- Explicit no-posting reasons.
- Correlation and idempotency references.

### 11.6 Outbox semantics

Publish one canonical event for the completed posting batch, containing per-ledger outcomes and journal references. Do not publish indistinguishable business events for every mirror; downstream consumers could count the same economic event multiple times.

A ledger-specific adjustment may have its own explicit adjustment event.

Outbox publication occurs only after the database transaction commits.

---

## 12. Permissions, approvals and audit

### 12.1 Separation of duties

Proposed permissions (names to be reconciled with the canonical permission registry and ADR-0012 before implementation):
- ledger_groups.manage — configure membership, mapping, policy and lifecycle.
- ledger_groups.activate — approve and execute cut-over.
- journal.post_ledger_specific — create authorised parallel-ledger adjustments.
- ledger_groups.reconcile — run and resolve group reconciliation workflows.
- Existing ledger read/post permissions continue to control access to each ledger.

Configuration and posting duties should not be conflated. A user who can maintain mappings should not automatically be able to approve all financial adjustments.

### 12.2 Mirroring identity

A human authorised to post to the leading ledger need not be granted direct user access to every parallel ledger merely so Books can create required mirrors. The system service performs the group operation under constrained authority.

The audit record retains:
- Original human or trusted service actor.
- Authorised command.
- Source event.
- System execution identity.
- Member journals.
- Approvals and policy versions.

### 12.3 Maker-checker

Where the leading posting requires approval, the resulting member postings inherit that approval decision. A mirror cannot be approved independently from the originating business event.

Ledger-specific adjustments have their own maker-checker requirements according to risk and the existing SoD matrix.

---

## 13. User experience

### 13.1 Ledger identity must be visible

At all times, the user must be able to see:
- Current Bookkeeping System/entity.
- Selected ledger.
- Ledger purpose and accounting basis.
- Leading or parallel role.
- Functional currency.
- Group status.
- Whether the ledger is eligible for statutory or tax reporting.
- Outstanding reconciliation or mapping warnings.

Users must not mistake a management ledger for the statutory ledger.

### 13.2 Group setup workflow

A guided workflow should:
1. Explain what parallel ledgers do and do not do.
2. Select an existing eligible leading ledger.
3. Select or create parallel ledgers.
4. Assign a purpose and accounting basis to each.
5. Validate common Bookkeeping System and functional currency.
6. Configure mapping and policy sets.
7. Preview mapping gaps and accounting consequences.
8. Choose a cut-over date.
9. Preview opening balances and basis differences.
10. Require authorised review and activation.
11. Display activation evidence and group health.

The UI must explain that a ledger labelled TAX does not automatically implement tax accounting.

### 13.3 Ledger comparison

Provide a comparison view with:
- Opening balances.
- Period movements.
- Closing balances.
- Account-by-account differences.
- Mirrors and transformed entries.
- Ledger-specific adjustments.
- No-posting outcomes.
- Unmapped and rejected events.
- Reconciliation state.

Every material difference should navigate to its explanation and source.

### 13.4 Posting exceptions

A group exception queue should distinguish:
- Source event rejected before posting.
- Mapping missing.
- Transformation failed.
- Period locked.
- Approval missing.
- Explicit no-posting.
- Incomplete historical cut-over.
- Reconciliation difference.

The queue must not offer a generic force-through action that bypasses accounting controls.

---

## 14. Reporting and tax

### 14.1 Per-ledger reports remain authoritative

Existing financial reports remain scoped to one ledger. A report must always identify its ledger and accounting basis. Reports must not silently aggregate balances from different ledgers.

### 14.2 Comparison reports

Comparison reports are analytical views over separate ledgers. They do not create a new ledger balance or change journal authority.

A comparison must distinguish:
- Differences due to account mapping.
- Differences due to measurement.
- Differences due to recognition timing.
- Ledger-specific adjustments.
- Explicit non-applicable events.
- Missing or failed postings.

### 14.3 Tax reporting and tax-basis records

A designated tax-reporting ledger, if provided, is an optional product design, not an IFRS/AASB requirement and not a substitute for compliant income-tax accounting.

For Australian entities applying AASB 112 (and IFRS entities applying IAS 12), Books and the tax capability must distinguish accounting profit from taxable profit; accounting carrying amounts from tax bases; current tax payable/receivable and expense/income; taxable and deductible temporary differences; deferred tax liabilities and assets (including applicable recognition exceptions and recoverability requirements); tax consequences recognised in profit or loss, other comprehensive income or equity consistently with the underlying transaction; and applicable tax-rate, enacted/substantively-enacted law, offsetting and disclosure requirements.

Different tax depreciation is not, by itself, a complete tax accounting treatment. Accelerated tax depreciation may create a temporary difference between an asset's accounting carrying amount and tax base and therefore a deferred tax balance. A tax ledger containing only the tax depreciation journal does not demonstrate that the related deferred tax has been calculated or recognised.

The architecture must support tax-basis schedules and tax calculations linked to accounting carrying values, with traceable tax-base movements and deferred-tax calculations. A dedicated tax ledger may be used where product and jurisdiction requirements justify it, but it must reconcile to the statutory accounting ledger and must not be represented as satisfying IAS 12/AASB 112 merely because it contains tax-valued balances.

A TAX purpose label does not automatically authorise BAS/GST, income-tax return or other statutory lodgement. Each reporting obligation needs its own effective-dated authority, data contract, calculation rules, approval and immutable lodgement snapshot. Exactly one authorised source must be selected for a given obligation and period to prevent duplicate lodgement. BAS/GST indirect-tax reporting must not be conflated with income-tax accounting under AASB 112/IAS 12.

### 14.4 Presentation currency

Presentation-currency translation is a reporting/consolidation concern. It must not mutate the functional currency of any member ledger. For a foreign operation, the applicable IAS 21/AASB 121 translation requirements must be applied before the resulting information is incorporated into the reporting entity's financial statements.

### 14.5 Financial-statement presentation and disclosure

The Books reporting architecture must not assume that a balanced trial balance plus the existing Balance Sheet, P&L and cash-flow reports constitutes a complete IFRS/AASB reporting solution.

For reporting periods in which IFRS 18/AASB 18 applies, the reporting layer must support, as applicable, the required operating, investing and financing categories in the statement of profit or loss; the defined operating-profit and profit-before-financing-and-income-tax subtotals; classification requirements for entities with specified main business activities; aggregation and disaggregation principles and appropriate labels; management-defined performance measures, including reconciliation to the most directly comparable IFRS/AASB subtotal and required disclosures; the required relationship between primary financial statements and notes; and retrospective transition and comparative-period requirements.

The reporting framework profile must also select the applicable complete set of statements, comparative information, accounting-policy disclosures, judgements/estimation uncertainty, going-concern disclosures and standard-specific notes. A disclosure profile is not a substitute for underlying recognition and measurement rules. The reporting engine must fail or clearly mark a report as incomplete when required source data or disclosures are unavailable; it must not imply compliance from a partial report pack.

---

## 15. Lifecycle

### 15.1 Proposed states

- DRAFT
- VALIDATING
- ACTIVE
- SUSPENDED
- RETIRING
- CLOSED

Every transition must have preconditions, permissions, audit records and failure behaviour.

### 15.2 Add a parallel ledger

Adding a member to an active group requires controlled onboarding and an effective date. It cannot simply begin receiving current mirrors while its opening balances remain undefined.

Required:
- Currency and Bookkeeping System eligibility.
- Accounting basis and policy.
- Complete mappings.
- Opening-balance method and evidence.
- Period alignment.
- Access and permissions.
- Cut-over boundary.
- Reconciliation evidence.
- Approval.

### 15.3 Retire a parallel ledger

A ledger cannot be detached in a way that erases its history or obscures posting relationships.

Retirement requires:
- Effective date.
- Final reconciliation.
- Appropriate period close.
- No unresolved posting batches.
- Preserved membership and journal provenance.
- Audit record and approval.

### 15.4 Backup, restore, clone and promotion

Group definitions, membership, mappings, policy references, posting batches and provenance must be included in the relevant Books backup/restore contract.

Cloning must preserve or deliberately rebind tenant identity without crossing Bookkeeping System boundaries.

Promotion DEV → TEST → PROD must move approved configuration and policy artifacts, not financial journal history. Environment-specific IDs must be resolved safely. The release process must not silently activate a group in production merely because it was active in a lower environment.

---

## 16. Failure, recovery and operational safety

The system must detect:
- Missing member outcome.
- Missing mirror or transformed journal.
- Duplicate member journal.
- Unbalanced journal.
- Missing or stale mapping.
- Invalid tax-code version.
- Policy version unavailable.
- Period mismatch.
- Control-account mismatch.
- Configuration version race.
- Incomplete cut-over.
- Inconsistent restored group.

Recovery must be explicit, repeatable and audited. It must not silently rewrite posted journals or change historical mappings.

A repair operation must identify affected source events, ledgers and periods, calculate the proposed correction, show its accounting impact and require appropriate approval. If no safe governed repair exists, the system must fail closed and require compensating entries or a separately approved migration.

---

## 17. Acceptance invariants

The feature is not complete unless all applicable invariants are proven with persisted integration evidence.

| ID | Invariant |
|---|---|
| PL-01 | A Ledger Group belongs to exactly one Bookkeeping System. |
| PL-02 | An active group has exactly one leading ledger and at least one parallel ledger. |
| PL-03 | A ledger belongs to at most one group. |
| PL-04 | Every member belongs to the group's Bookkeeping System. |
| PL-05 | Every member inherits the Bookkeeping System functional currency. |
| PL-06 | Every member uses the supported common fiscal-calendar contract for the initial release. |
| PL-07 | Every source event has exactly one posting batch per idempotency identity. |
| PL-08 | Every required member has exactly one terminal outcome in a successful batch. |
| PL-09 | A successful outcome is a mirror, transformation or explicit no-posting outcome. |
| PL-10 | Mirrors are used only where accounting meaning and measurement are equivalent after mapping. |
| PL-11 | Transformations are deterministic and retain immutable policy and mapping versions. |
| PL-12 | All required member journals commit atomically or none commit. |
| PL-13 | A retry cannot create duplicate batches, outcomes or journals. |
| PL-14 | Reversing a shared source posting reverses all linked member journals atomically. |
| PL-15 | A mirror cannot be independently reversed through an ordinary user action. |
| PL-16 | Ledger-specific adjustments are authorised, distinguishable and auditable. |
| PL-17 | Control-account ownership and subledger tie-out remain valid in every member. |
| PL-18 | A posting fails if any required member period is closed. |
| PL-19 | Group close proves completeness and reconciliation across members. |
| PL-20 | Every material inter-ledger difference is explainable by policy, mapping, adjustment or explicit no-posting. |
| PL-21 | Existing standalone ledgers retain their current behaviour. |
| PL-22 | Access to a parallel ledger remains governed by ledger-level authorisation. |
| PL-23 | Group configuration changes cannot rewrite historical posting results. |
| PL-24 | Backup/restore and promotion preserve group identity and posting provenance safely. |
| PL-25 | Every ledger/reporting output is associated with an effective-dated framework profile, entity classification and applicable reporting tier; the profile is not inferred from the ledger purpose label. |
| PL-26 | AASB Tier 2/AASB 1060 is represented as a disclosure regime and retains applicable Australian Accounting Standards recognition and measurement requirements; it is not automatically modelled as a separate measurement ledger. |
| PL-27 | Framework editions, amendments, effective dates, early-adoption choices and transition requirements are versioned by reporting period; comparative and retrospective transition requirements are testable. |
| PL-28 | IFRS 18/AASB 18 presentation requirements are applied only to reporting entities and periods for which they are effective (or validly early adopted), including Australian entity-type commencement differences. |
| PL-29 | A TAX purpose or tax ledger cannot be reported as IAS 12/AASB 112 compliant unless current tax, tax bases, temporary differences and applicable deferred-tax accounting are supported and reconciled. |
| PL-30 | Tax-basis schedules and statutory indirect-tax lodgements are distinguishable from income-tax accounting and each lodgement obligation has one authorised source per period. |
| PL-31 | A cash-basis management view is not represented as IFRS/AASB general-purpose financial statements; the reporting framework's accrual requirements are respected. |
| PL-32 | A foreign operation with a different functional currency is not misrepresented as a separate legal entity; the current one-functional-currency-per-System limitation is disclosed and foreign-operation accounting is separately scoped. |
| PL-33 | Financial-statement presentation/disclosure completeness is not inferred from balanced journals or trial-balance reports; required statements, notes, MPM disclosures and transition evidence are validated. |

---

## 18. Verification plan

### 18.1 Characterisation before refactoring

Before introducing mirroring, inventory and test every journal-write path. The existing implementation plan identifies multiple direct journal insertions in addition to the common createJournalEntry path. Every path must be accounted for, including opening balances, itemised expenses, reversals, recurring entries, year-end close and change-package operations.

### 18.2 Required integration scenarios

- Standalone ledger behaviour unchanged.
- One leading plus one parallel ledger.
- One leading plus multiple parallel ledgers.
- Same-basis mirror with account mapping.
- Different-basis transformed posting.
- Explicit no-posting outcome.
- Missing mapping.
- Invalid/inactive account.
- Tax-code version mapping.
- Dimension mapping.
- Failed transformation.
- Period locked in one member.
- Failure after a leading journal is prepared but before all member journals persist.
- Idempotent command retry.
- Duplicate source event.
- Leading reversal and mirror reversal symmetry.
- Direct mirror reversal rejection.
- Ledger-specific adjustment and reversal.
- Control-account restriction.
- User with leading access but no direct parallel access.
- Group activation and opening-balance differences.
- Add and retire a parallel ledger.
- Suspension and reactivation.
- Concurrent posting and mapping change.
- Concurrent posting and period close.
- Backup/restore and clone.
- DEV → TEST → PROD promotion.
- Group comparison and reconciliation.

### 18.3 Accounting test data

Tests must include deliberately different outcomes, not only identical mirror cases. At minimum:
- A common expense mirrored unchanged.
- A fixed-asset depreciation event producing different statutory and tax amounts.
- A settlement event with an explicit cash-basis recognition rule.
- A tax-only adjustment.
- An event not applicable to one member.
- A mapping change that must not rewrite historical journals.

Tests must assert persisted journals, batch outcomes, balances, audit provenance, idempotency and rollback. Constructing balanced objects in memory is insufficient.

### 18.4 Failure injection

Inject failures at every persistence boundary:
- Before leading journal insert.
- After leading journal insert but before first mirror.
- Between parallel member inserts.
- After all journals but before batch finalisation.
- During outbox enqueue.
- During reversal.
- During concurrent group version change.

The database must never expose a partial committed batch.

---

## 19. Delivery sequence and dependencies

The feature is too broad to implement as one issue. The following sequence is a proposed decomposition; individual issues must be created or updated only after duplicate checks and canonical issue-standard review.

### Phase 0 — Accounting and architecture decisions

- Review this specification with the existing 21 December implementation plan.
- Resolve open accounting and product decisions.
- Write and accept a dedicated parallel-ledger ADR.
- Reconcile ADR-0012 permissions.
- Characterise all journal-write paths and single-ledger assumptions.
- Confirm the initial group-size limit and fiscal-calendar rule.

**Exit:** accepted ADR, complete write-path inventory, characterisation tests on main.

### Phase 1 — Validated posting boundary

- Complete #927.
- Route every journal-write path through a validated internal posting mechanism.
- Preserve existing accounting behaviour.
- Add tests proving no uncontrolled journal insertion bypass remains.

**Exit:** all journal creation paths are enumerated and covered; accounting test gates remain green.

### Phase 2 — Group foundations

- Add group/member persistence and lifecycle.
- Add mapping and policy version concepts.
- Add permissions, audit and configuration APIs.
- No production mirroring yet.

**Exit:** schema, migration, restore, RBAC and API contract tests pass.

### Phase 3 — Posting batch and mirror engine

- Add posting batches and per-member outcomes.
- Implement atomic mirror generation.
- Implement mapping resolution, idempotency and reversal.
- Enforce period and control-account constraints.
- Keep transformations limited to explicitly approved, tested cases.

**Exit:** atomicity, idempotency, reversal and access invariants pass.

### Phase 4 — Transformation and adjustment framework

- Define typed transformation contracts.
- Add versioned policy packages.
- Add ledger-specific adjustments and approvals.
- Add explicit no-posting outcomes.
- Implement opening-balance and cut-over controls.

**Exit:** basis-specific differences are deterministic, auditable and reconcilable.

### Phase 5 — Close, reconciliation, reporting and UX

- Group consistency service.
- Coordinated period close.
- Ledger comparison reports.
- Group setup and exception workflows.
- Tax-reporting-ledger selection under its own contract.

**Exit:** report results reconcile to persisted batch and ledger data; browser workflows pass.

### Phase 6 — Lifecycle and deployment

- Backup/restore and clone.
- Promotion and configuration packaging.
- Compatibility and API contract updates.
- Operational recovery runbooks.

**Exit:** tested lifecycle and promotion across supported environments.

### Phase 7 — Domain valuation capabilities

Separate domain work is required for:
- Asset depreciation areas.
- Lease measurement differences.
- Loan amortised-cost and interest differences.
- Inventory valuation differences.
- Deferred tax and timing differences.
- More advanced cash-basis recognition.

This phase depends on monetary precision (#126), command/event conformance (#129), and relevant operational-domain contracts. It must not be treated as delivered merely because the Ledger Group framework exists.

### 19.1 Dependency map

![Parallel-ledger delivery dependencies](assets/parallel-ledgers-delivery-dependencies.svg)

The current currency implementation #1014 must settle Bookkeeping System currency inheritance and ledger immutability before group membership is implemented. The parallel-ledger schema must be sequenced after the currency migration; the older implementation plan's v6 → v7 proposal must not collide with #1014's own v6 → v7 migration. The group migration must use the next available schema version after the currency work is merged and the migration chain is re-audited.

#929 is a separate multi-entity consolidation workstream. It may consume outputs from multiple Books Systems but is not a prerequisite for parallel ledgers within one entity.

---

## 20. Decisions still requiring explicit review

The following are deliberately not silently treated as settled:

1. **Leading ledger semantics:** confirm that it is the ordinary posting/default basis, not the accounting truth for all bases.
2. **Group-size limit:** confirm the proposed maximum of three parallel members using performance and UX evidence.
3. **Fiscal calendar:** confirm whether common fiscal-year start is sufficient for v1 or whether exact period boundaries must match.
4. **Accounting basis taxonomy:** define controlled framework and policy identifiers beyond descriptive purpose labels.
5. **Transformation execution model:** choose typed policy definitions and application-owned functions; define how policy packages are versioned and tested.
6. **No-posting semantics:** confirm which event classes may legitimately be absent from a member ledger and the required evidence.
7. **Opening-balance differences:** define acceptable conversion evidence and approval thresholds.
8. **Tax reporting:** define how one ledger is selected for each tax obligation and reporting period.
9. **Permission names:** reconcile proposed duties with the actual permission registry and SoD matrix.
10. **Group close:** define whether close is strictly all-member or permits a controlled member exception.
11. **Cash basis:** determine whether it belongs in the initial release or a later accounting-policy capability.
12. **Promotion:** define exactly which group configuration is portable and which identities are environment-specific.
13. **Statutory versus management accounting:** determine which initial accounting frameworks and policy packages Entry will actually claim to support, and the evidence required before any framework-compliance claim.
14. **Tax architecture:** decide whether the first release includes tax-basis schedules, current/deferred tax calculations and reconciliation, or explicitly excludes them; a TAX ledger alone is not an acceptable substitute.
15. **Reporting/disclosure profiles:** define the profile model for AASB Tier 1, eligible Tier 2/AASB 1060 and IFRS reporting, including entity-type eligibility and IFRS 18/AASB 18 transition.
16. **Foreign operations:** decide whether the one-functional-currency-per-Bookkeeping-System limitation is acceptable for the target market and document the separate foreign-operation accounting/translation capability needed before claiming support.
17. **Cash-basis use:** explicitly limit cash basis to management/special-purpose use unless a separately identified reporting framework and its requirements are supported; do not claim IFRS/AASB GPFS compliance.

A decision is not accepted merely because it appears in this document. Each item must be resolved through the ADR or a separately governed design decision.

---

## 21. Glossary and worked examples

### Example A — Same accounting treatment

A supplier invoice creates a $1,000 expense and $1,000 payable.

- Payables owns the supplier invoice and approval.
- Books receives one accounting event.
- The statutory and management policies both require the same recognition.
- If no recognition or measurement difference exists, one ledger plus distinct reporting views may be sufficient; duplicate ledgers are not required merely to produce different reports.
- If separate ledgers are retained for a documented operational reason, Books maps the same accounting outcome into each.
- The two ledgers remain separately balanced.

### Example B — Different depreciation

A $60,000 asset is depreciated differently in statutory and tax books.

- Assets owns the asset and its operational facts.
- The applicable depreciation policies produce different basis-specific amounts.
- Books receives validated accounting facts/results through a defined contract.
- Books posts a statutory representation to the statutory ledger.
- The tax capability records the tax depreciation deduction and resulting tax base.
- The applicable tax-accounting process determines and records current/deferred tax consequences in the statutory accounts.
- A separate tax-purpose ledger is optional and does not replace the tax-base and deferred-tax calculations.
- The accounting/tax difference is explainable through policy version, tax schedule and temporary-difference provenance.

### Example C — Separate entities and currencies

An Australian parent has an AUD functional currency and a US subsidiary has a USD functional currency.

- Each entity has a separate Bookkeeping System.
- Each may have its own Ledger Group and parallel ledgers.
- No Ledger Group crosses the entity boundary.
- Consolidation translates and combines entity financial statements under its own rules.
- Intercompany balances and eliminations belong to consolidation/intercompany capabilities.

### Example D — Presentation currency

An AUD-functional entity wants a USD management report.

- The source ledgers remain AUD-functional.
- The reporting process translates the financial information to USD.
- No USD-functional ledger is created merely to display a USD report.
- Translation rates, methods and provenance belong to the presentation/consolidation reporting contract.

---

## 22. Definition of done

Parallel-ledger support is ready for production only when an entity can maintain multiple independently balanced accounting books for distinct, explicitly configured accounting bases; submit each operational event once; obtain the correct mirror, transformation or explicit no-posting outcome in every required member; explain all differences; reverse and reconcile the results; and preserve complete audit, period, access and lifecycle controls.

A Ledger Group that merely creates additional ledgers, copies journals without accounting-basis rules, or produces side-by-side reports without completeness controls is **not** parallel-ledger support.
