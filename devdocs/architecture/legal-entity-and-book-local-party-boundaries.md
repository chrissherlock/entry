# Legal-Entity Identity and Book-Local Party Boundaries

> **Status:** `Proposed — design draft; not an accepted domain contract`
> **Owner:** Cross-cutting identity and Books domain; decisions remain with the owning issues identified below
> **Updated:** `2026-12-27`
> **Linked Issues:** [#628](https://github.com/chrissherlock/entry/issues/628), [#623](https://github.com/chrissherlock/entry/issues/623), [#627](https://github.com/chrissherlock/entry/issues/627), [#629](https://github.com/chrissherlock/entry/issues/629), [#630](https://github.com/chrissherlock/entry/issues/630), [#626](https://github.com/chrissherlock/entry/issues/626)
> **Accepted related architecture:** [ADR-0002 — Accounting Entity and Ledger Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md); [ADR-0025 — Tenant-Scoped Party Identity Anchors and Book-Local Profiles](../../docs/adr/0025-tenant-scoped-party-identity-anchors-and-book-local-profiles.md)

> **Authority warning:** This document consolidates the current #628 design proposal and accepted neighbouring architecture for review. It does not create or approve legal-form policy, jurisdictional classifications, identifier catalogues, evidence/verification policy, accounting-entity ownership rules or implementation authority. Statements marked **Proposed** remain subject to explicit acceptance by the owning issue. If this document conflicts with an accepted ADR or an accepted owner contract, the accepted decision takes precedence and this draft must be reconciled.

## 1. Purpose

Entry needs to distinguish the identity of people and legal/accounting entities from the operational party profiles used by individual Books. The current Core Universal Party Master is book-scoped. It is useful as a local operational relationship record, but it is not a canonical legal-entity registry and must not be treated as one.

This document establishes a reviewable conceptual boundary among:

- tenant-scoped identity subjects and their independently governed identity relationships;
- legal persons, legal arrangements and canonical accounting entities;
- representatives, capacities, branches and trading names;
- book-local Core party profiles and their commercial roles;
- registration-identifier assignments and protected values;
- evidence, identity claims and verification decisions; and
- the separate assignment of accounting-entity ownership to a Bookkeeping System and its ledgers.

The goal is to prevent accidental equivalence, unsafe inference, destructive consolidation and premature ledger-owner assignment. It is not a schema or API design.

## 2. Status and decision authority

### 2.1 Accepted inputs

The following are accepted design inputs, within their stated limits:

1. **ADR-0002:** one Bookkeeping System represents one legal/accounting-entity boundary; secondary ledgers within that system share that boundary. This draft does not supersede or relax that invariant.
2. **ADR-0025:** a tenant-bounded identity subject is separate from book-local party profiles. Profiles remain independently owned and preserved. Candidate matching is not an identity link; governed relationships require evidence, attributable approval and history. Identity equality does not establish legal capacity, accounting-entity identity, ledger ownership or disclosure permission.
3. **#632:** existing Core party IDs and historical references retain their current meaning. Core `pty_...` identifiers remain book-local; module-specific and opaque references are not coerced into Core party IDs.
4. **#634:** the identity-link lifecycle is governed and non-destructive, as accepted by #631.

These inputs do not authorise schema changes, migration, matching, linking, profile merging, cross-book disclosure or production data operations.

### 2.2 Domain decision owners

| Decision area | Owner | Boundary consumed here |
|---|---|---|
| Canonical legal/accounting entity, legal-person lifecycle and Books-ledger ownership | #623 | Typed accounting-entity subject and owner relationship; ADR-0002 compatibility |
| Jurisdiction-specific legal forms, trusts, arrangements, branches and authority | #627 | Versioned jurisdiction/profile and authority references |
| Registration-identifier types, sensitivity, protected values and assignment lifecycle | #629 | Opaque typed assignment and non-sensitive type/version references |
| Evidence provenance, identity claims and verification decisions | #630 | Separate claim, evidence and decision references |
| Legacy entity-scope source inventory and mapping/compatibility design | #626 | Typed disposition and preservation of historical routing context |
| Tenant identity-anchor/profile architecture and identity-link lifecycle | #631 / #634 | Accepted ADR-0025 subject and relationship constraints |
| Existing party-ID consumer inventory and compatibility | #632 | Accepted preservation contract |

An interface review by #628 is not acceptance of another issue's contract. No issue is accepted by implication, silence or the presence of a draft in its body.

## 3. Domain concepts that must remain distinct

| Concept | Meaning in this design | Must not be treated as |
|---|---|---|
| ERP tenant | Security and tenancy boundary for a tenant's systems and identity context | Legal person, accounting entity or Books ledger |
| Tenant identity subject | Minimal tenant-bounded identity/provenance anchor under ADR-0025 | Legal person, arrangement, accounting entity, party profile, ledger owner or authority grant |
| Legal person | A person or organisation recognised as having legal personality under applicable law | Automatically an accounting entity, party profile or ledger owner |
| Legal arrangement | A legally relevant arrangement (for example, a trust or partnership) whose personality, participants and effects depend on jurisdiction and governing instrument | Automatically a separate legal person |
| Accounting entity | The canonical entity boundary for accounting/reporting and Books ownership, as to be finalised by #623 | Automatically identical to one underlying legal person, arrangement or party profile |
| Bookkeeping System | The Books system boundary governed by ADR-0002 | ERP tenant, module instance or an arbitrary collection of ledgers |
| Ledger | A ledger within a Bookkeeping System, subject to the system's accounting-entity boundary | Independent evidence of a different legal owner |
| Core party profile | A book-local operational record used for counterparties and other commercial relationships | Canonical legal-entity record or cross-book identity anchor |
| Capacity/representative relationship | A sourced and time-bounded relationship describing the capacity in which a person acts | A commercial party role or an identity match |
| Branch/establishment | A jurisdiction-qualified establishment or operating location related to another subject | A separate legal person or accounting entity by default |
| Trading name | A name under which a person/entity/arrangement operates | A legal person or stable identity key |
| Registration identifier assignment | A typed, jurisdiction/authority-qualified assignment of an identifier to a supported subject | The identifier's raw value or proof of identity by itself |
| Evidence document | A source item with provenance and controlled access | An identity claim or verification decision |
| Verification decision | An attributable assessment of a specific claim and evidence set | A document upload, hash, syntax check or uniqueness result |

The exact legal meaning of a legal person, arrangement, branch, capacity or registration identifier is jurisdiction-dependent and belongs to #627/#629/#630 as applicable.

## 4. Relationship model and cardinality boundaries

### 4.1 Tenant identity subject to book-local profile

**Accepted by ADR-0025:** identity subjects and book-local profiles are separate. A profile may have no active identity-subject relationship; a subject may relate to multiple profiles where the governed process and evidence support it. A profile must not be simultaneously assigned to two different active identity subjects. Correction or reassignment must preserve supersession/history. The accepted lifecycle is owned by #634.

These constraints apply only to the identity-subject/profile relationship. They do not determine the cardinality of legal-arrangement/profile or accounting-entity/profile relationships.

### 4.2 Legal person, arrangement and accounting entity

**Proposed; requires #623 and #627 acceptance:**

- A legal person may participate in, administer, represent or be associated with one or more legal arrangements, subject to jurisdiction and instrument.
- An arrangement may have multiple participants, trustees, partners, beneficiaries, appointors or other capacities. Their permitted types, cardinality, authority and legal effect are not globally fixed.
- An accounting entity may have one or more legally supported basis relationships to a legal person or arrangement. The basis relationship must not silently redefine the accounting entity's canonical identity.
- A legal person or arrangement is not automatically a distinct accounting entity.
- The same legal person may be relevant to multiple accounting entities; that does not imply the accounting entities are identical.
- A book-local profile may represent a natural/legal person, an arrangement or an accounting entity only through an explicit typed relationship. The cardinality and permitted relationship classes remain for #623/#627 to accept.
- A branch or trading name does not become a separate legal person or accounting entity solely because it has a profile, address, identifier or commercial role.

No final cardinality for arrangement-to-profile or accounting-entity-to-profile relationships is asserted here.

### 4.3 Capacity and representative relationships

**Proposed:** relationships such as trustee, partner, director, member, appointor, agent, employee, authorised representative, guardian or signatory require explicit relationship type, typed endpoints, applicable jurisdiction/profile or instrument context, authority basis, effective interval and provenance.

A person may hold more than one capacity and a capacity may change over time. Appointment, scope change, suspension, removal, expiry, dispute, correction and succession must not rewrite historical transactions or prior decisions. #627 owns jurisdictional/legal effect; #630 owns evidence and verification; #623 owns accounting and ledger consequences.

Core `party_roles` are commercial/operational classifications. They do not establish these legal capacities.

## 5. Book-local Core party profile boundary

The current Core party model remains a book-scoped operational profile. Its existing identifier and references are preserved under #632.

The current fields must not be elevated into canonical legal identity:

| Existing field or relationship | Current interpretation | Prohibited inference |
|---|---|---|
| `party_id` (`pty_...`) | Book-local Core party identifier | Global identity or canonical entity key |
| `book_id` | Owning book scope | Legal ownership or permission to access another book |
| `party_type` | Operational party classification | Legal form or legal-personality determination |
| `legal_name`, `display_name` | Mutable profile labels | Immutable identity or proof of legal name |
| `tax_identifier_type`, `tax_identifier_value` | Existing nullable/free-text profile fields | Approved identifier type, verified identity or canonical entity key |
| `country_code` | Profile context hint | Jurisdictional legal-form determination |
| `party_roles` | Commercial/operational roles | Trustee, partner, director, agent or other legal authority |
| Payment rails and their `is_verified` state | Book-local payment-instrument verification | Legal-identity verification or authority to act |
| Evidence Vault document metadata/hash | Book-scoped evidence metadata/integrity | Identity claim, legal relationship or verification decision |

No current Core field is a substitute for the typed references owned by #627/#629/#630 or the canonical accounting-entity/ledger-owner contract owned by #623.

## 6. Registration identifiers and evidence interfaces

### 6.1 Identifier interface — #629

**Proposed consumer boundary:**

- Identifier type definition, identifier assignment and protected identifier value are distinct concepts.
- Consumers use an opaque typed `identifier_assignment_ref` and non-sensitive `identifier_type_ref` plus immutable type version and jurisdiction/authority context.
- `protected_value_ref`, raw identifier values and reusable comparison tokens are not exposed through ordinary party, claim, registry, issue, log or generic audit projections.
- A reference does not grant permission to dereference protected data.
- Syntax/normalisation, uniqueness and authoritative identity verification are separate outcomes.
- Permitted subject kinds are explicit for the identifier type/version and constrained by #627's jurisdiction/profile rules.

#629 owns the catalogue, sensitivity, value protection, access audit, uniqueness scope and assignment lifecycle. This draft does not define a universal identifier allow-list.

### 6.2 Evidence and claim interface — #630

**Proposed consumer boundary:**

- Evidence documents, identity claims and verification decisions are distinct records with distinct opaque references.
- A claim subject is a typed legal/accounting/capacity subject. For `HAS_REGISTRATION_IDENTIFIER`, #629's `identifier_assignment_ref` is the typed claim value/target, not a second claim subject.
- A verification decision binds to the exact claim version and exact evidence set and records the actual source/authority, channel, verifier/eligibility rule, method, finding, rationale, effective interval and provenance.
- Claim origin, claim lifecycle, dispute overlay, assessment method/assurance, decision finding and current decision validity are separate dimensions.
- Historical findings remain reconstructable. Expiry, revocation, dispute, supersession and reassessment affect current reliance only under explicit owner-defined rules.
- A document upload, hash, customer assertion, syntax result or uniqueness result is not independently a verification decision.
- Opaque references do not confer access to evidence payloads or protected identifier values.

#630 owns claim/evidence/decision semantics, evidence provenance, verification and decision-history policy. #627 owns jurisdictional authority and verifier eligibility. #629 owns identifier assignment and protected-value controls.

## 7. Accounting entity and Books ledger ownership

ADR-0002 is accepted and binds every ledger in one Bookkeeping System to the same legal/accounting-entity boundary. This draft does not permit different accounting entities to own separate ledgers inside one Bookkeeping System under the current ADR.

**Open #623 decision:** the #628/#620 review recommendation is that the Bookkeeping System hold one canonical `accounting_entity_ref` and each ledger derive its owner from that reference. A ledger-level reference may be materialised only if a demonstrated need exists and it is constrained to equal the system-level owner, with no independent write path. #623 must explicitly accept or reject this representation and decide stored-versus-derived ownership.

If the product requirement is multiple accounting entities inside one Bookkeeping System, ADR-0002 must be explicitly superseded and the affected architecture, issue hierarchy and implementation design re-reviewed before schema work. This draft does not make that change.

The final #623 contract must also define owner assignment authority, approval, effective dating, correction, historical immutability after postings, and how the accounting entity's legal basis is represented. #624 remains blocked until the required domain contracts are accepted.

## 8. Legacy entity-scope and reference preservation

#626 owns the source inventory and mapping/compatibility design. The source-level inventory has found that similarly named `entity_id` fields may represent different things, including tenant/system/session routing, book/module scope, placeholders/defaults, ledger/event routing, typed target-object references, party/capacity references or historical/planned legal-entity fields.

A field name or value shape does not establish canonical entity ownership. No generic coercion of legacy `entity_id`/ `entityId` into a canonical accounting-entity reference is permitted.

Any future mapping register must preserve, at minimum:

- source module, table/field, producer and consumer;
- original scope kind and source value semantics;
- tenant, Bookkeeping System, book and ledger context where present;
- typed target-object or party/capacity relationship, if established;
- evidence/provenance and approval decision;
- accepted #623 ownership-binding contract/version;
- mapping state, effective time, correction lineage and historical disposition.

Unknown, overloaded, placeholder or ambiguous fields remain explicitly unmapped. Persisted outbox/inbox, idempotency, signature, acknowledgement and audit context must remain replayable and historically intact. A correction to future events is a compensating/new event, not a rewrite of an already persisted envelope. No actual legacy values have been mapped or production values inspected under this design.

## 9. Prohibited inference and mutation rules

The following are not sufficient, individually or in combination, to establish legal identity, legal capacity, accounting-entity identity, ledger ownership or cross-book access:

- Core party ID, party type, commercial role, mutable legal/display name or country hint;
- presence, syntax, format or apparent uniqueness of a tax/registration identifier;
- contact details, payment rail or payment-rail verification state;
- evidence upload, document hash or generic evidence metadata;
- tenant identity subject or a candidate identity match;
- book membership, ledger ID, module slug, caller-supplied entity context or default/placeholder value;
- branch/trading name, trustee/partner/director/agent label without a supported relationship and evidence;
- a field name such as `entity_id` or `legal_entity_id` without an accepted typed source contract.

No automatic profile merge, data inheritance, payment/evidence transfer, commercial-role propagation, authority grant, ledger-owner assignment or cross-book disclosure follows from a proposed relationship. Profile and identity-link corrections must preserve the original local records and historical references.

## 10. Lifecycle, provenance and reliance

Every proposed or active relationship must be attributable and reconstructable. The final owner contracts must define typed endpoints, relationship semantics, assertion source, evidence and verification decision references, actor/approver, recorded and effective times, jurisdiction/profile/instrument context where relevant, status and limitation, supersession/correction lineage, and historical reliance rules.

A relationship's current operational status is not the same as its historical assertion or verification finding. New reliance must fail closed when the applicable profile, authority, evidence, decision or relationship validity is unresolved, expired, disputed or revoked under the accepted owner rules. Historical postings and decisions retain the exact references and versions on which they were made.

## 11. Review scenarios required before acceptance

The integrated contract must be checked against at least these cases:

1. One natural person participates in multiple books with distinct operational profiles.
2. Multiple book-local profiles refer to the same person but serve different commercial roles or capacities.
3. A legal person acts as trustee or partner for one or more arrangements.
4. Multiple trustees/partners hold concurrent or time-bounded authority.
5. A representative is replaced, limited, suspended or disputed.
6. An arrangement succeeds another arrangement or changes participants.
7. A branch or trading name changes without a change in the underlying legal person.
8. A profile is unlinked, disputed or later corrected after historical transactions.
9. A registration identifier is syntactically valid but not authoritatively verified, expired, revoked or disputed.
10. Evidence is uploaded but does not support the claim, or multiple evidence items conflict.
11. An accounting entity has more than one supported legal-person/arrangement basis relationship.
12. A Bookkeeping System has multiple ledgers and the owner boundary is enforced consistently with ADR-0002.
13. A legacy `entity_id` is a book, project, routing or placeholder value rather than a legal entity.
14. A book closes while historical profile, identity and ledger-owner references must remain reconstructable.

The scenario matrix is conceptual. #627 must validate jurisdictional effects; #623 must resolve accounting-entity and ledger-owner semantics; #629/#630 must accept identifier/evidence controls; #626 must complete the mapping contract.

## 12. Outstanding owner decisions and acceptance gates

| Owner | Required decision before #628 acceptance |
|---|---|
| #627 | Validate legal-personality, legal-form, arrangement, branch/establishment and capacity/authority scenarios; identify jurisdiction/profile-dependent exceptions and permitted relationship classes/cardinality. |
| #623 | Define the canonical accounting entity and its legal basis; accept accounting-entity/profile cardinality; resolve ADR-0002-compatible system-level ownership and stored-versus-derived representation; define owner authority, effective time and posting immutability. |
| #629 | Accept the typed identifier assignment interface, permitted subject kinds, sensitivity/protected-value controls, lifecycle and non-sensitive consumer projection. |
| #630 | Accept typed claim subjects/values, evidence and decision references, exact claim/evidence binding, provenance, decision lifecycle and current-reliance semantics. |
| #626 | Complete the typed legacy mapping/compatibility design, with unresolved fields explicitly unmapped and historical event/idempotency/signature context preserved. |
| #627 (immediate parent) | Explicitly accept the consolidated #628 boundary after the above owner contracts are reconciled. |
| #623 (higher-level integrator) | Accept the returned consolidated contract and reconcile it with the broader legal-entity and Books-ledger ownership model. |

Until these decisions are recorded, AC-03.1–AC-03.5 and AC-04 remain open in #628. The current issue dashboard is authoritative for verified-gate progress; this draft does not increase it.

## 13. Explicit non-goals and implementation gate

This document does not specify or authorise:

- database tables, columns, indexes, constraints or migrations;
- APIs, event schemas, UI workflows, matching algorithms or cross-book discovery;
- automatic or manual identity linking, profile merging or data inheritance;
- legal-form, identifier or evidence catalogues beyond the interfaces described;
- assignment or reassignment of a real Books ledger owner;
- migration, backfill, reset, production-data inspection or rewrite;
- changes to ADR-0002 or ADR-0025.

Any implementation descendant must provide its own schema/API design, migration and compatibility plan, tests, rollback/recovery strategy and explicit implementation authority. No implementation begins merely because this design draft or a parent issue is closed.
