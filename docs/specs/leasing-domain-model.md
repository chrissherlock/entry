# Entry.Lease — Domain Model and Accounting Boundaries

> **Status:** Proposed normative domain specification — documentation rework
> **Canonical module:** `entry.lease` (`apps/leasing/`, `/leasing`)
> **Financial authority:** `entry.books`
> **Related issues:** #230, #402, #508, #512
> **Governing decision:** [ADR-0011 — Canonical Lease Module Consolidation](../adr/0011-canonical-lease-module-consolidation.md)

This document defines the domain concepts, ownership boundaries, classification model and lifecycle principles for Entry.Lease. It is a target contract for design and implementation; it does not claim that every capability described here is implemented. Current implementation status must be checked against the source and the [Accounting Posting Rules Register](accounting-posting-rules-register.md).

## 1. Purpose and product scope

Entry.Lease is the operational and subledger module for lease and employee-vehicle arrangements. It must support materially different arrangements without treating every arrangement that contains the word "lease" as the same accounting object.

The module has two broad product areas:

1. **Commercial and equipment leasing** — contracts where an Entry entity acts as lessee or lessor, including supported lease accounting, asset/contract administration, schedules, modifications, compliance and lifecycle management.
2. **Employee-vehicle and salary-packaging arrangements** — legal and commercial agreements involving an employee, employer, financier and/or packaging provider. These include novated arrangements, but the legal wrapper does not by itself establish the employer's accounting treatment.

The design is jurisdiction-aware and standard-aware. It must not imply that all international lease structures or all lessor accounting models are currently supported. Unsupported structures must be identified and blocked from accounting posting rather than approximated.

### 1.1 Non-goals

Entry.Lease is not:
- the general ledger, chart of accounts, journal authoring service or statutory reporting authority;
- the payroll calculation engine or employer pay-run processor;
- the tax authority or a substitute for legal, tax or accounting judgement;
- a source of fabricated historical balances, settlement evidence or journals;
- a mechanism for creating a separate GL account for each contract, deed, employee or vehicle.

## 2. Normative ownership boundaries

| Domain | Owns | Must not own |
|---|---|---|
| Entry.Lease | Legal/commercial lease records, parties, assets, schedules, employee-vehicle agreements, classification evidence, operational lifecycle, lease subledger measurements, lease-originated outbox events | Books journal lines, payroll deductions/pay runs, authoritative GL balances, statutory FBT/BAS/STP lodgement |
| Entry.Pay | Employee payroll inputs, pay-run execution, gross-to-net calculation, payroll deductions, PAYG and super calculations, payroll payment outcomes | Lease classification, financier contract terms, vehicle settlement facts, lease ROU/liability schedules |
| Entry.Books | Chart of accounts, account-role configuration, journal construction/posting, tax ledger treatment, accounting periods, ledger-event inbox, authoritative GL and financial reports | Legal deed administration, payroll execution, vehicle operational status |
| Entry.Assets | Enterprise fixed-asset register and asset lifecycle where the asset is recognised/owned in its domain | Lease contract classification or lease liability measurement |
| Entry.Tax | Tax workpapers and reporting workflows within its defined scope | Independent re-creation of Books ledger truth or unsubstantiated tax conclusions |

A module may own a subledger projection and operational facts. A financial effect is authoritative only after Books has accepted and posted the relevant transaction under its account, tax, period, idempotency and validation controls.

### 2.1 Cross-module communication

- Module databases are isolated. Do not rely on cross-database foreign keys.
- Use stable opaque identifiers for cross-module references: agreement, profile, deed, contract, asset, payroll run, source outbox event and Books event.
- A source module records its operational change and outbox event atomically.
- Books derives and validates journal lines. Leasing never sends arbitrary debit/credit lines as the accounting authority.
- A source outbox ID, Books ledger-event/inbox ID and Books journal-entry ID are distinct identities. Persist and expose each under its own name.
- A reversal that references an original Books event must use the original Books event ID required by the Books contract, not a source outbox ID or journal ID.
- Event delivery, acknowledgement, correction, replay and reversal follow ADR-0010 and the shared outbox contract. Employer-lessee/head-lease accounting event semantics are governed by #230; employee-vehicle conduit payroll/remittance, tax/clearing, pool and external-settlement event semantics are governed by #512. The posting register records source-verified implementation status.

## 3. Domain concepts — do not conflate these dimensions

A lease-related record has several independent dimensions. They must not be collapsed into one profile enum or inferred from a product label.

### 3.1 Commercial/legal arrangement

Describes what the parties have agreed and their legal relationships. Examples include:
- bilateral equipment lease;
- vehicle finance lease;
- full novation;
- split-full novation;
- partial novation;
- reimbursement or salary-packaging arrangement;
- head lease and sublease;
- operating/service arrangement.

Persist the actual parties, legal instruments, effective dates, rights, obligations, payment responsibilities, guarantees, residual obligations, termination rights and evidence. A label such as "novated lease" is not enough to determine accounting or GST treatment.

### 3.2 Accounting role and classification

Describes the reporting entity's accounting relationship under the applicable accounting framework, jurisdiction and effective date.

For ordinary lease contracts, the relevant role may be lessee or lessor, with the applicable classification and measurement requirements under the selected standard. For employee-vehicle arrangements, use the separate classification model in §5.

Accounting classification is an assessed conclusion supported by facts and approval. It is not a user-interface preference, commercial product type or tax flag.

### 3.3 Tax treatment

Tax treatment is independent of accounting classification. Record and assess separately:
- GST/VAT recipient and supplier treatment;
- input-tax-credit entitlement and evidence;
- taxable supply and output GST on employee contributions;
- FBT valuation method, exemption status, taxable value and recipient contributions;
- PAYG and payroll withholding;
- SG/OTE or equivalent payroll earnings treatment;
- income-tax and jurisdiction-specific treatment.

Do not infer one tax result from another. In particular, an employer's contractual payment obligation does not, by itself, establish GST input-tax-credit entitlement; a payroll deduction called ECM does not, by itself, establish the GST treatment; and a salary-sacrifice label does not, by itself, establish SG/OTE treatment.

### 3.4 Operational product/profile

A product profile may select a supported bundle of workflows, defaults and validations. It must not replace the underlying legal, accounting and tax facts. Profile names must not be used as proof of accounting treatment.

## 4. Core aggregate model

The following is the target conceptual model. It is not a demand to create one table per noun. Physical schema choices must preserve these boundaries and transactional invariants.

### 4.1 Lease agreement / contract

The contract aggregate represents a legal agreement or legally distinct lease component. It contains:
- stable ID, tenant/entity and ledger scope;
- contract number and external references;
- contract type and legal wrapper;
- parties and their roles;
- commencement, effective, expiry and termination dates;
- currency and contractual payment terms;
- options, guarantees, residual terms and termination provisions;
- linked assets and schedules;
- document/evidence references;
- lifecycle state and immutable audit history.

A head lease and a sublease are separate contractual relationships. Link them through an explicit relationship; do not represent them as one lease with a single liability and receivable.

### 4.2 Parties

Parties are identified independently of display names. A party may be an employer, employee, financier/lessor, packaging provider, supplier, guarantor, broker or other defined role. Role assignments are effective-dated where the legal relationship changes. A display name is not a stable identity.

### 4.3 Assets

Assets identify the subject matter of the agreement and its operational state. Asset records do not, by themselves, establish that the reporting entity recognises an ROU asset or owns a fixed asset. Keep:
- physical/operational asset identity and status;
- legal ownership/title and custody facts;
- lease accounting ROU measurement;
- Entry.Assets fixed-asset register identity

as distinct concepts with explicit links where applicable.

### 4.4 Schedules and measurements

Keep contractual payment schedules distinct from accounting measurement schedules and operational deduction schedules.

- Contractual schedule: amounts and dates owed under the contract.
- Lease accounting schedule: opening/closing lease liability, interest, payments, ROU depreciation/amortisation and applicable remeasurement data.
- Payroll deduction schedule: employee pre-tax/post-tax deductions, pay frequency, effective dates and payroll instruction.
- Packaging-pool transactions: actual profile-level inflows/outflows and adjustments.

Never derive a posted amount solely from a forecast schedule. Preserve source facts, effective dates, calculation version and actual settlement/payment evidence.

### 4.5 Employee-vehicle packaging profile and deed

A packaging profile is an account-level aggregate for the employee/employer/provider relationship and may contain multiple vehicle deeds. Profile-level deductions and pool movements must be recorded once. Deed-attributed items carry optional deed attribution; they must not be duplicated across every vehicle.

A deed represents the specific legal novation/employee-vehicle arrangement and links to the relevant contract/vehicle facts. Residual values, payout quotes and vehicle-specific settlement facts remain deed-specific. Profile pool balance remains profile-level.

A packaging profile is not an accounting classification and is not a GL account.

### 4.6 Classification assessment

An assessment records:
- subject agreement and reporting entity;
- accounting framework/standard and jurisdiction;
- proposed and approved classification;
- effective date and assessment date;
- facts considered, including rights to direct use, economic benefits, residual and termination risk, payment obligations and reversion rights;
- evidence/document references;
- rationale and material assumptions;
- assessor and independent approver;
- approval state and immutable history.

A classification must be valid for the relevant period. A material change in facts does not silently mutate an active assessment. Use an approved reassessment and, where the legal/accounting relationship changes, an explicit successor agreement or component with effective-date and accounting-continuity treatment.

## 5. Employee-vehicle accounting classifications

The following classifications describe the employer/reporting entity's accounting relationship. They do not replace the legal wrapper or tax assessment.

### 5.1 `CONDUIT_PAYROLL_ONLY`

The employer facilitates salary packaging and employee benefits but does not obtain the right to control use of the vehicle as lessee under the applicable lease accounting framework.

Consequences:
- no employer ROU asset or lease liability is recognised merely because the employer administers deductions or pays invoices;
- financier, residual/balloon and insurer settlement amounts are external commercial facts;
- termination/reversion may stop or change payroll deductions and packaging administration;
- those external settlement facts do not create employer vehicle derecognition journals;
- Books may still need payroll, employer-benefit, clearing, GST and FBT postings where independently supported by the actual transaction and tax evidence.

This is not a blanket conclusion for every Australian novated deed. The control assessment must be made from the actual rights and obligations.

### 5.2 `EMPLOYER_LESSEE`

The employer obtains the right to control use of the vehicle and is the lessee for the applicable accounting framework.

Consequences:
- apply the supported lessee accounting standard and classification;
- recognise and subsequently measure the ROU asset and lease liability where required;
- account for interest, payments, depreciation/amortisation, reassessment, modification, impairment and termination under the applicable standard;
- track employee payroll/benefit arrangements separately from the employer's lease accounting;
- a vehicle settlement fact must not be confused with the accounting measurement or derecognition trigger.

### 5.3 `HEAD_LEASE_AND_SUBLEASE`

The employer is lessee under a head lease and lessor/intermediate lessor under a separate sublease to the employee or another party.

Consequences:
- model the head lease and sublease as distinct agreements with linked identities;
- assess sublease classification independently under the applicable standard, using the head-lease right-of-use asset as the relevant underlying asset for intermediate-lessor classification where required (not simply the physical vehicle);
- maintain head-lease ROU/liability and sublease receivable/net investment as separate measurement streams;
- account for employee return, sublease termination, head-lease continuation, vehicle retention and head-lease termination as distinct events;
- do not assume employee return automatically terminates the head lease;
- any regain, reclassification or continuation of the underlying ROU interest must follow the applicable accounting standard and documented facts.

### 5.4 Classification transition

Do not edit an active agreement's accounting classification in place. A material change requires:
1. documented trigger and reassessment;
2. independent approval;
3. effective-dated closure or amendment of the old relationship;
4. successor agreement/component where the legal/accounting relationship changes;
5. explicit treatment of existing carrying values, schedules, open balances and Books event references;
6. auditable linkage between predecessor and successor.

No transition may manufacture an asset, liability, settlement, payroll deduction or historical journal.

## 6. Lease lifecycle

The lifecycle must distinguish legal status, operational status and accounting posting status. They are related but not interchangeable.

Minimum conceptual states:
- Draft / proposed
- Approved / accepted
- Commenced / active
- Suspended (where the contract remains legally in force)
- Modification pending / modified
- Termination initiated
- Terminated / expired
- Casualty / write-off settlement
- Closed for operational administration

State names and allowed transitions must be explicit per arrangement type. A generic `closed` flag is not sufficient to represent normal expiry, early termination, casualty, deed reversion or employee departure.

### 6.1 Effective-date discipline

- Use the legally and economically effective date for each event, not the date the user entered it or the date the outbox dispatcher ran.
- Accrue/measure through the exact effective termination/modification date where required by the applicable standard and contract.
- Define inclusive/exclusive date conventions explicitly in each calculation.
- Do not post future scheduled amounts as actual transactions.
- Keep transaction, accounting and tax-period dates distinct where rules differ.

### 6.2 Termination and wash-up

There is no universal termination journal. The accounting result depends on:
- the approved accounting classification;
- the actual legal event (employee resignation, deed reversion, contract expiry, early termination, casualty/write-off);
- the reporting entity and applicable standard;
- measured balances at the effective date;
- contractual break fees, settlement invoices and tax evidence;
- employee recovery rights and actual payroll/cash transactions.

Required principles:

- There is no universal “accrue through termination date” journal. Determine the legally effective date and apply the contract, accounting framework, service/invoice evidence and relevant tax timing. A final packager invoice is recognised under the applicable accrual policy when the underlying service/cost is incurred and measurable; a forecast or expected invoice is not automatically a posted liability.
- Conduit mode does not derecognise employer ROU/liability balances that were never recognised. Financier payout, residual/balloon and insurer amounts remain external settlement facts unless a separate employer obligation or transaction is evidenced.
- Employer-lessee termination must use the applicable ROU/liability measurement and derecognition requirements at the effective date. The calculation must use current carrying amounts, not gross historical cost alone, and consider accumulated depreciation/amortisation, impairment, incentives, prepayments/accruals, modifications, provisions and settlement amounts where applicable.
- Head-lease/sublease termination must treat the two contractual legs separately. Sublease classification and carrying amounts determine the accounting for early termination; the head lease ends only when the employer's own head-lease rights/obligations legally end. Employee return does not itself terminate the head lease.
- Do not automatically recognise a new ROU asset at a quoted fair value when a sublease ends, or transfer/recreate the head-lease liability by closing one agreement and opening a successor. Determine whether the existing head lease simply continues and how the underlying ROU asset was accounted for under the applicable standard.
- A break fee is a contractual settlement component, not automatically part of the lease derecognition gain/loss. Determine whether it is already included in the lease liability/termination measurement to avoid double counting. Its GST/VAT treatment and input-tax-credit entitlement require their own supplier, tax-invoice, supply and creditability evidence; never assume the tax leg from the invoice label.
- Employee recovery is recognised only when a valid enforceable right and measurable amount exist. A contractual right to recover a cost does not itself prove a payroll deduction was made or is lawful. Payroll-floor protections, wage-deduction authority and local law must be respected. Any receivable is a separate supported claim, not an automatic plug; once established, it is handed to Entry.Receivables through its defined contract rather than being treated as a Leasing-owned AR balance.
- For conduit packaging surpluses, do not assume every unspent pre-tax amount is automatically a taxable final-pay cashout. Establish whether the fringe benefit was provided, what the salary-sacrifice agreement says, and whether the amount is being refunded/cashed out. ATO guidance says an amount cashed out as salary where the fringe benefit has not been provided is subject to ordinary salary/wage rules, including PAYG withholding and SG; that does not justify applying the treatment to every clearing surplus without examining the facts.
- Packaging-pool and clearing dimensions must match the actual subledger ownership. The packaging pool is profile-level with optional deed attribution; do not impose a per-deed zero-balance gate on a profile-level balance unless the Books posting and reconciliation design genuinely maintains a separately attributable deed balance.
- A clearing or subledger balance is not forced to zero merely to close a workflow. Timing differences and unresolved evidence remain visible exceptions until reconciled. Closure may mean operational closure with an explicitly open/reconciled exception; it must not imply that every financial balance is zero.
- No balancing journal, refund, receivable, write-off or tax adjustment may be manufactured to satisfy a closure gate.

### 6.2.1 Termination decision matrix

This matrix defines the required decision path, not prescribed journal templates. Employer-lessee/head-lease Books events remain subject to #230; employee-vehicle payroll/remittance, tax/clearing, pool and external-settlement events remain subject to #512, each with the relevant accounting/tax evidence.

| Accounting mode / event | What must be assessed | What must not be assumed |
|---|---|---|
| `CONDUIT_PAYROLL_ONLY` — employee resignation/deed reversion | Effective novation/reversion date; final actual payroll deductions; final supplier/packager services and invoices; profile pool and any deed-attributed movements; treatment of unprovided salary-sacrifice amounts; qualifying recipient contributions and FBT/GST consequences; enforceable employee/employer claims | No employer vehicle ROU/liability derecognition; no automatic financier/balloon/insurer journal; no automatic PAYG/SG treatment for every surplus; no automatic wage deduction or employee receivable; no per-deed zeroing of a profile-level clearing account |
| `EMPLOYER_LESSEE` — early termination | Lease measurement immediately before termination; legal release/settlement of the lease obligation; ROU carrying amount and related balances; consideration/termination payment; break-fee classification; tax on fee; any continuing obligations | No journal based solely on original asset cost and accumulated depreciation; no separate break-fee expense if already included in lease liability/settlement measurement; no assumed GST credit |
| `HEAD_LEASE_AND_SUBLEASE` — employee sublease ends, head lease continues | Sublease legal termination; sublease classification; net investment/receivable and loss allowance or operating-sublease balances; whether underlying head-lease ROU remains recognised; employee recovery rights; subsequent use/availability of vehicle | No automatic re-recognition of ROU at fair value; no head-lease liability derecognition; no automatic successor lease/accounting transfer merely because the employee returns the vehicle |
| `HEAD_LEASE_AND_SUBLEASE` — head lease also ends | Separate measurement and termination of head lease; sublease termination accounting; break fee and settlement evidence; interaction and sequencing of both contracts | No blended single lease balance; no assumption that employee sublease termination and head-lease termination are the same legal event |

The final posting design must identify whether closure is legal, operational, payroll, tax, subledger or GL closure. These are separate milestones and may occur on different dates. A workflow must report which milestones are complete and which evidence or reconciliation remains outstanding.

Employer-lessee/head-lease accounting event and journal contracts are specified under #230. Employee-vehicle agreement, conduit payroll/remittance, tax/clearing, packaging-pool and external-settlement event contracts are specified under #512. Current alpha Novated closure work is #508; no historical settlement reconstruction is in scope because Entry has no historical production dataset.

## 7. Australian Novated payroll, GST and FBT boundaries

This section establishes separation and evidence requirements, not a complete tax calculation specification. Detailed FBT and GST rules require a separately maintained, source-cited, effective-dated tax specification before implementation.

### 7.1 Payroll

Entry.Pay owns actual pay-run calculations and deduction execution. Entry.Lease owns the agreement instructions and effective-dated schedule facts. Books owns the resulting accounting journals.

Keep separate:
- pre-tax salary-sacrifice instruction;
- post-tax employee contribution / ECM instruction;
- actual payroll deduction result;
- PAYG withholding;
- employer superannuation and qualifying-earnings treatment;
- net pay and payment status.

A scheduled deduction is not proof that the deduction occurred. A pay-run date, pay-period end date and cash/payment date are distinct facts.

### 7.2 Packaging pool

The pool is a profile-level operational subledger of actual recorded transactions. It must preserve:
- transaction type and direction;
- gross, pre-tax and post-tax components where applicable;
- GST amount and tax treatment with provenance;
- incurred/transaction/effective/payment dates as distinct fields when needed;
- source document and external reference;
- deed attribution where applicable;
- Books event and journal acknowledgement identities;
- correction/reversal linkage.

Pool balances are derived from transaction history or maintained under a proven atomic/reconcilable invariant. A non-zero balance may be legitimate because payroll, supplier invoice, payment, GST and settlement timing differ. Reconciliation must explain differences; it must not manufacture a balancing transaction.

### 7.3 GST

GST treatment must be assessed at transaction/component level. Full, split-full and partial novation can have different recipient and credit-entitlement consequences. Require the relevant supplier/recipient, creditable-purpose, tax invoice, GST registration, mixed/input-taxed use and applicable car-limit evidence. Do not treat every packager invoice or lease payment as automatically creditable.

Employee contributions are not automatically taxable supplies merely because the payroll code says ECM. Record the underlying supply and the legal/tax basis for any output GST and adjustment.

### 7.4 FBT and RFBA

FBT taxable value, employer FBT liability and employee RFBA are separate outputs:
- actual taxable value may drive employer FBT;
- notional taxable value may be needed for RFBA where a benefit is exempt from FBT;
- RFBA is employee reporting data and does not itself create a GL journal;
- the RFBA threshold and aggregation operate at employee/income-year reporting scope, not as a per-vehicle GL rule;
- FBT year (1 April–31 March) and income year/STP reporting year (1 July–30 June) must be represented separately.

The calculation specification must version rates, thresholds, vehicle eligibility, valuation methods, recipient contributions, evidence rules and reporting treatment by effective date. Proposed legislative changes must not be treated as enacted law.

## 8. Accounting event and Books contract principles

For every financially material event, the contract must specify:
- event name and schema version;
- producer and aggregate scope;
- stable idempotency key and ordering/causality rules;
- effective date and accounting period semantics;
- currency and integer-minor-unit amounts;
- source facts and calculation provenance;
- tax treatment and evidence references;
- account roles and dimensions, never hardcoded chart codes;
- Books-side validation and journal derivation;
- acknowledgement fields and persisted identities;
- duplicate, retry, lost-response, rejection, correction and reversal behaviour;
- reconciliation invariant and independent expected-result tests.

A generic payload-driven two-line fallback is not an acceptable substitute for event-specific lease accounting where the transaction requires multiple lines, derecognition, tax, gain/loss or separate contractual components.

The module may emit business facts and accounting intent. Books owns the final journal construction and posting decision.

## 9. Reconciliation and closure invariants

Reconciliation is performed at a stated as-of date and by the correct aggregate/dimension.

Examples:
- lease accounting schedule liability to Books lease-liability control account;
- ROU carrying amount and accumulated depreciation to their configured Books control roles;
- packaging profile transaction balance to the configured Books pool role, accounting for pending/rejected/unacknowledged events;
- deed-level residual savings to the configured residual asset role where that accounting is approved;
- payroll instructions to actual payroll deductions and acknowledged Books postings;
- FBT assessments to tax workpapers and lodged/reporting snapshots.

A closure workflow must not demand that unrelated dimensions or accounts equal zero. It must instead enforce the specific conditions required by the legal and accounting event, identify unresolved items, and preserve an auditable blocked state where evidence is incomplete.

## 10. Security, approvals and audit

- Scope every record and operation to the correct tenant/entity/ledger and aggregate.
- Enforce capabilities and RBAC at service/API boundaries, not only in the UI.
- Separate maker and approver for classification, material modification, write-off, settlement and manual correction as required by SoD policy.
- Preserve immutable before/after evidence, actor, role, reason, timestamp, source document and linked event identities.
- Do not let a user with operational access override Books account ownership, posting period, tax or journal controls.
- Treat external identifiers and uploaded documents as untrusted input; validate ownership and provenance.

## 11. Unsupported structures and fail-closed behaviour

If the applicable legal structure, accounting standard, classification, tax treatment, evidence or posting contract is unsupported or ambiguous:
- allow safe draft capture where appropriate;
- identify the missing facts and required review;
- block accounting posting or irreversible lifecycle transitions;
- do not silently select a nearby profile, infer a tax result or manufacture a balancing entry.

A blocked workflow must explain what is missing and how it can be resolved.

## 12. Implementation status and source of truth

This specification defines intended domain boundaries. It does not certify current implementation.

Use:
- [Entry.Lease module specification](modules/entry-lease.md) for module/API ownership and capability map;
- [Leasing accounting profiles](leasing-accounting-profiles.md) for supported accounting scope and deferred profiles;
- [Australian Employee-Vehicle Tax, FBT and RFBA](australian-employee-vehicle-fbt-rfba.md) for the separate tax calculation and reporting domain;
- [Accounting Posting Rules Register](accounting-posting-rules-register.md) for source-verified event producer/Books handler status;
- [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) for outbox delivery semantics;
- [#230](https://github.com/chrissherlock/entry/issues/230) for event-specific Lease-to-Books accounting contracts;
- [#512](https://github.com/chrissherlock/entry/issues/512) for employee-vehicle agreement, classification evidence and conduit payroll/remittance, tax/clearing, pool and external-settlement event contracts;
- [#402](https://github.com/chrissherlock/entry/issues/402) and [#508](https://github.com/chrissherlock/entry/issues/508) for current alpha Novated operational work.

Any implementation claim must be backed by source, tests and the posting register. A specification or Books handler alone is not evidence that a producer workflow exists.

## 13. Accounting standard references and maintenance

The accounting classification and measurement rules must be applied from the standard effective for the reporting entity and reporting period. These references are starting authorities, not a substitute for the complete standard or a documented accounting assessment:

- [AASB 16 — Leases](https://standards.aasb.gov.au/aasb-16-nov-2022): lease identification and control (paragraphs 9 and B9–B31); lessee recognition and measurement (paragraphs 22–30); modifications and scope reductions (paragraphs 44–46); and intermediate-lessor sublease classification by reference to the head-lease right-of-use asset (paragraph B58).
- [IFRS 16 — Leases](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-16-leases/): international lease recognition, measurement, presentation and disclosure requirements. The applicable issued/amended text must be confirmed for the reporting period and jurisdiction.

The implementation must retain the applicable standard identifier, edition/amendment state, effective interval and calculation-rule version with each classification and measurement snapshot. Do not treat a reference to AASB 16/IFRS 16 in a contract or product profile as proof that the arrangement is a lease or that a particular entity is the lessee.

## 14. Legacy Novated migration and accounting-assessment boundary

The one-off migration of legacy Books and `apps/leases` Novated data is a **data-preservation operation**, not an accounting-classification exercise.

- A source row labelled `NOVATED`, a legacy contract role, an FBT method, a payroll deduction or the fact that an employer paid a financier does not establish that the employer is the accounting lessee.
- Do not infer `CONDUIT_PAYROLL_ONLY`, `EMPLOYER_LESSEE` or `HEAD_LEASE_AND_SUBLEASE` from the legacy wrapper or from default fields written by an earlier importer.
- Preserve the source legal/operational facts and source-origin mapping. Keep accounting classification explicitly unassessed until the rights, obligations and supporting documents are assessed under §5 and the assessment is approved.
- A migrated operational deed must not create an employer ROU asset, lease liability, lessor net investment or related lease-accounting journal solely because the importer creates or links a technical contract/vehicle record.
- Migration completeness and accounting-assessment completeness are separate measures. A complete row-for-row migration can still contain agreements awaiting accounting assessment; report that state separately rather than inventing a classification or treating missing accounting evidence as a missing source row.
- Existing alpha installations have no historical production dataset. Compatibility handling for legacy-origin rows is not a mandate to reconstruct settlement history or manufacture evidence. Any future real-data migration must be assessed against the source documents and records actually available at that time.

**Implementation gap to close:** the current legacy importer writes a technical `lease_contracts.role = 'LESSEE'` and `accounting_standard = 'AASB16_IFRS16'` for each imported Novated deed. Those values must not be treated as an approved employer accounting assessment. The canonical model must make the distinction explicit before any such record can enter an employer-lessee accounting workflow. See [#402](https://github.com/chrissherlock/entry/issues/402) and [#512](https://github.com/chrissherlock/entry/issues/512).

## 15. Transitional UI constraint — retain the existing interface

Until the separate UI-v2 foundations and migration are ready, all Leasing and Novated implementation work must continue on the **existing UI architecture**.

- Do not introduce the proposed v2 shell, Workbench layout, navigation model, component system or visual patterns into Leasing as part of this domain/specification or migration work.
- Necessary interim interface changes must use the existing UI conventions and remain compatible with the current application shell.
- Keep domain rules, validation, permissions, APIs, persistence and event contracts independent of presentation so that a later UI-v2 migration can consume them without rewriting business logic.
- Treat this as an explicit transitional constraint, not an endorsement of the existing UI as the long-term architecture. Do not build new presentation abstractions solely to anticipate v2.
- The temporary UI constraint does not relax accessibility, security, permission enforcement, auditability or workflow correctness.

This constraint applies to the Leasing specification implementation, canonical Novated migration, related workbench/service parity and follow-on issue work until the project explicitly authorises the UI-v2 migration.


## Implementation note — employee-vehicle agreement foundation

The canonical Leasing schema now stores the legal/commercial employee-vehicle agreement separately from its accounting assessment history. Agreements begin without an accounting classification. Assessment versions capture the framework, jurisdiction, control/economic-benefit/residual-risk/termination-risk/exit-obligation facts, rationale, evidence references, assessor and effective date. A separate immutable decision record enforces independent approval; assessment and decision rows cannot be updated or deleted. A changed conclusion is recorded as a new version, not an in-place edit.

The current API exposes agreement detail and assessment creation/decision endpoints. This is the first persistence and approval tranche, not completion of the full #512 workflow: accounting consequence processing, employer-lessee/#230 routing, and the payroll/tax/Books event contracts remain separate implementation work. The approved successor-agreement transition is implemented in the follow-on #527 slice.

The Novated importer now creates an unassessed agreement for each imported deed. Its technical LESSEE role and accounting-framework metadata are not an assessment conclusion and do not establish that the employer is the accounting lessee.


## Implementation note — approved successor agreements

Employee-vehicle agreement transitions are stored as immutable predecessor/successor links with an explicit transition type, effective date, rationale, evidence and accounting consequence. The successor agreement's effective date must equal the approved transition date, preventing an unexplained overlap or coverage gap. A separate immutable decision requires an independent approver. Approval is blocked until the successor agreement has its own current independently approved accounting assessment. The predecessor and successor records and their assessment histories remain intact; this workflow records the approved transition but does not itself create a journal or mutate a Lease contract. Employer-lessee and head-lease/sublease posting consequences remain subject to #230 and the separately defined Books event contracts.


## 16. Employee-vehicle event contracts and posting ownership

Schema-v1 event envelopes are defined in `apps/leasing/employee-vehicle-event-contracts.js`. They separate four facts:

- `PAYROLL_DEDUCTION_ACKNOWLEDGED`: Entry.Pay confirms an actual withheld component against a stable employee-vehicle agreement. The calculation snapshot alone is not an acknowledgement. Entry.Pay remains the owner of its payroll journal; Entry.Lease records the operational acknowledgement without posting a duplicate journal.
- `PROVIDER_REMITTANCE_ACKNOWLEDGED` / `PROVIDER_REMITTANCE_REVERSED`: The signed schema-v1 Treasury outbox, Leasing receiver, acknowledgement/reversal persistence and delivery/replay path are implemented. Entry.Treasury owns payment approval and bank evidence; Books owns the cash journal. The operational event requires the distinct Books event/journal IDs. The current supported Treasury `PAYMENT` transaction path does not yet produce those IDs; integration fixtures seed them directly. Accordingly, the downstream operational hand-off is implemented but the complete payment-to-Books-to-Leasing chain remains PARTIAL. Leasing records the operational fact without a duplicate journal or profile-pool movement.
- `PACKAGING_POOL_MOVEMENT_RECORDED`: Entry.Lease records an evidenced operational profile-pool movement with explicit direction. A pool row does not establish that the employer owns a GL asset or liability.
- `EXTERNAL_SETTLEMENT_FACT_RECORDED`: Entry.Lease records insurer proceeds, financier payout or a reported pool refund as separate source facts. These facts are non-posting for `CONDUIT_PAYROLL_ONLY`.

Every envelope has an event type, schema version, producer module, stable event ID and idempotency key. Payloads carry agreement/profile identity, effective date, amount in integer minor units, currency, source reference and structured evidence. Producer identity and entity/ledger ownership must still be authenticated by the receiving module; payload claims alone are not trust.

The old `LEASE_NOVATED_DEDUCTION_POSTED` and `LEASE_PACKAGING_POOL_DISBURSED` names were removed from the Books allowlist because no fixed Books-owned handler or valid versioned accounting payload existed. The profile-pool service no longer emits them. Pool transactions and audited corrections remain operational subledger records until an evidence-backed accounting contract is implemented. The fixed Novated opening-balance Books contract is separate and unchanged.

The Payroll actual-run acknowledgement producer, outbox dispatcher and Leasing inbox are implemented: they record an actual withheld component as an operational fact only. They do not move the profile pool, create a Books journal or prove provider remittance. The Treasury provider-remittance outbox, signed Leasing delivery/receiver and reconciliation guard are implemented, but the guard requires a Books posting acknowledgement that the supported Treasury `PAYMENT` transaction path does not yet produce. Existing integration fixtures seed the Books event/journal IDs, so they verify the downstream path rather than the complete payment-to-Books producer chain. The complete workflow remains PARTIAL. The fixed Novated opening-balance Books contract is a separate workflow. See #619 and #1109.


## 17. Actual Payroll deduction acknowledgement inbox

Entry.Lease now accepts a signed schema-v1 `PAYROLL_DEDUCTION_ACKNOWLEDGED` envelope from `entry.pay`. The receiving endpoint verifies a payload-bound HMAC over the canonical event envelope plus entity and ledger scope, idempotency identity, required agreement/profile/deed/employee linkage, effective date and tenant/ledger ownership. It stores the posted Payroll journal ID separately from the Leasing event identity in an immutable inbox table. Acknowledgement rows are operational evidence only: they do not alter the profile pool or emit a Books outbox event. The producer-side Payroll outbox and automatic dispatch are implemented. The acknowledgement remains operational evidence only: it does not credit the profile pool, alter pool transactions, create a Books outbox event or establish provider settlement.

## 18. Bank-evidenced Treasury provider remittance inbox

Entry.Lease accepts a signed schema-v1 `PROVIDER_REMITTANCE_ACKNOWLEDGED` envelope from `entry.treasury`. Treasury is the producer and posting owner; Leasing is the operational consumer. The receiver verifies the payload-bound HMAC and authenticated entity/ledger scope, then validates agreement, profile, deed, effective date and financier/provider identity before inserting an immutable inbox row.

A remittance event is component-scoped and carries the Treasury payment/allocation identities, actual amount and currency, provider/invoice/source references, bank statement import/line and Treasury transaction identities, SHA-256 bank evidence digest, and the separate Books ledger-event and journal-entry IDs. The Books IDs refer to Treasury's own bank-cash posting; Leasing does not post another journal. The Treasury outbox row ID, Leasing inbox event ID, Books ledger-event ID and Books journal-entry ID remain distinct.

The acknowledgement does not change the packaging-pool balance, create a pool transaction, or infer an employer-owned vehicle asset/liability. Partial remittances are separate payment/allocation identities and can be recorded against the same agreement/component/invoice without pretending that a payroll deduction equals a provider payment. Duplicate delivery replays the exact Leasing inbox acknowledgement; a reused identity with changed payload is rejected. A returned payment is represented by a separate signed `PROVIDER_REMITTANCE_REVERSED` event that references the original Leasing inbox event and allocation, carries a reason and its own bank/Books evidence, and is stored in an append-only reversal inbox. Partial reversals are permitted only up to the unreversed original amount. A correction is represented by a reasoned reversal plus a new payment/allocation; the original acknowledgement is never edited.

Treasury settlement eligibility requires an approved and explicitly released payment, complete component allocations equal to the payment amount, an exact matching imported bank statement line and Treasury transaction, and the persisted Books event/journal acknowledgement for that bank transaction. Approval, release, payroll deduction or a profile-pool movement alone is not settlement evidence. Historical remittances are not reconstructed in alpha.
