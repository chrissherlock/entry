# Legal-Entity Identity and Book-Local Party Boundaries

> **Status:** `COMPLETE — #628 closed at 16/16 gates (100.0%); AC-03 accepted by #627 and the complete integrated boundary explicitly accepted by #623 under AC-04.2`
> **Owner:** Cross-cutting identity and Books domain; decisions remain with the owning issues identified below
> **Updated:** `2026-12-27`
> **Linked Issues:** [#628](https://github.com/chrissherlock/entry/issues/628), [#623](https://github.com/chrissherlock/entry/issues/623), [#627](https://github.com/chrissherlock/entry/issues/627), [#629](https://github.com/chrissherlock/entry/issues/629), [#630](https://github.com/chrissherlock/entry/issues/630), [#626](https://github.com/chrissherlock/entry/issues/626)
> **Accepted related architecture:** [ADR-0002 — Accounting Entity and Ledger Boundaries](../../docs/adr/0002-accounting-entity-and-ledger-boundaries.md); [ADR-0025 — Tenant-Scoped Party Identity Anchors and Book-Local Profiles](../../docs/adr/0025-tenant-scoped-party-identity-anchors-and-book-local-profiles.md)

> **Authority and implementation boundary:** The project owner accepted the v1 contracts in [#623](https://github.com/chrissherlock/entry/issues/623#issuecomment-8113400185), [#627](https://github.com/chrissherlock/entry/issues/627#issuecomment-8113401230), [#629](https://github.com/chrissherlock/entry/issues/629#issuecomment-8113402172) and [#630](https://github.com/chrissherlock/entry/issues/630#issuecomment-8113403507), and explicitly accepted this consolidated #628 v1 design direction in [comment 8113761136](https://github.com/chrissherlock/entry/issues/628#issuecomment-8113761136). The six-gate AC-03 package was explicitly accepted by immediate parent #627 in [comment 8115418293](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115418293). #629 is closed at 14/14 and accepted by #627 in [comment 8115682187](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115682187); #630 is closed at 8/8 and accepted by #627 in [comment 8115134524](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115134524). Finally, #623 accepted the complete integrated #628 boundary under AC-04.2 in [comment 8115918223](https://github.com/chrissherlock/entry/issues/628#issuecomment-8115918223). Those decisions accepted the design and handoff only. On 2026-12-27, the project owner separately authorised the bounded #624 ERP-database schema/migration implementation through #620 AC-03.1 and authorised the #625 administration scope after its #624 schema prerequisite is verified. This does not authorise a real migration, ledger assignment, backfill, production-data inspection, identifier enablement, protected-value access or evidence-payload access. If a subsequently accepted owner decision or ADR conflicts with this document, the accepted decision takes precedence and this document must be reconciled.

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

**Accepted project-level design direction; detailed jurisdictional and cardinality evidence remains subject to #623/#627 issue gates:**

- A legal person may participate in, administer, represent or be associated with one or more legal arrangements, subject to jurisdiction and instrument.
- An arrangement may have multiple participants, trustees, partners, beneficiaries, appointors or other capacities. Their permitted types, cardinality, authority and legal effect are not globally fixed.
- An accounting entity may have one or more legally supported basis relationships to a legal person or arrangement. The basis relationship must not silently redefine the accounting entity's canonical identity.
- A legal person or arrangement is not automatically a distinct accounting entity.
- The same legal person may be relevant to multiple accounting entities; that does not imply the accounting entities are identical.
- A book-local profile may represent a natural/legal person, an arrangement or an accounting entity only through an explicit typed relationship. The cardinality and permitted relationship classes remain for #623/#627 to accept.
- A branch or trading name does not become a separate legal person or accounting entity solely because it has a profile, address, identifier or commercial role.

No final cardinality for arrangement-to-profile or accounting-entity-to-profile relationships is asserted here.

### 4.3 Capacity and representative relationships

**Accepted project-level design direction:** relationships such as trustee, partner, director, member, appointor, agent, employee, authorised representative, guardian or signatory require explicit relationship type, typed endpoints, applicable jurisdiction/profile or instrument context, authority basis, effective interval and provenance. #627 owns jurisdictional legal effects and authority; #630's evidence/verification rules are complete and accepted. Unresolved legal effects remain fail-closed.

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

**Accepted project-level consumer boundary:**

- Identifier type definition, identifier assignment and protected identifier value are distinct concepts.
- Consumers use an opaque typed `identifier_assignment_ref` and non-sensitive `identifier_type_ref` plus immutable type version and jurisdiction/authority context.
- `protected_value_ref`, raw identifier values and reusable comparison tokens are not exposed through ordinary party, claim, registry, issue, log or generic audit projections.
- A reference does not grant permission to dereference protected data.
- Syntax/normalisation, uniqueness and authoritative identity verification are separate outcomes.
- Permitted subject kinds are explicit for the identifier type/version and constrained by #627's jurisdiction/profile rules.

#629 owns the catalogue, sensitivity, value protection, access audit, uniqueness scope and assignment lifecycle. This draft does not define a universal identifier allow-list.

### 6.2 Evidence and claim interface — #630

**Accepted project-level consumer boundary:**

- Evidence documents, identity claims and verification decisions are distinct records with distinct opaque references.
- A claim subject is a typed legal/accounting/capacity subject. For `HAS_REGISTRATION_IDENTIFIER`, #629's `identifier_assignment_ref` is the typed claim value/target, not a second claim subject. The project owner accepted this consumer mapping as part of the #628 v1 boundary.
- A verification decision binds to the exact claim version and exact evidence set and records the actual source/authority, channel, verifier/eligibility rule, method, finding, rationale, effective interval and provenance.
- Claim origin, claim lifecycle, dispute overlay, assessment method/assurance, decision finding and current decision validity are separate dimensions.
- Historical findings remain reconstructable. Expiry, revocation, dispute, supersession and reassessment affect current reliance only under explicit owner-defined rules.
- A document upload, hash, customer assertion, syntax result or uniqueness result is not independently a verification decision.
- Opaque references do not confer access to evidence payloads or protected identifier values.

#630 owns claim/evidence/decision semantics, evidence provenance, verification and decision-history policy. #627 owns jurisdictional authority and verifier eligibility. #629 owns identifier assignment and protected-value controls.


### 6.3 Exact cross-contract reference map — #627/#629/#630

The following is the consumer mapping for the now-merged #627 v1 profile/authority/channel/verifier catalogue, #629 identifier contract and #630 claim/evidence/decision contract. The owning issue remains authoritative for each reference family. A reference is a typed pointer, not an access grant, identity conclusion or substitute for the owning record.

| Consumer concept | Owning contract | Exact reference fields / examples | Consumer rule |
|---|---|---|---|
| Jurisdiction profile | #627 | `jurisdiction_profile_ref` + `profile_version`; e.g. `urn:entry:jurisdiction-profile:AU:CTH`, `...:AU:NSW`, `...:AU:VIC`, `...:AU:QLD`, `...:AU:SA`, `...:AU:WA`, `...:AU:NT`, `...:AU:TAS`, `...:AU:ACT`. | Use only the exact jurisdiction overlay and immutable profile version. Do not infer jurisdiction from address, tax preset, currency or identifier prefix. |
| Issuing/competent authority | #627 | `authority_ref` + `authority_version`; e.g. `urn:entry:authority:AU:ABR-REGISTRAR`, `...:AU:ASIC`, `...:AU:NSW-FAIR-TRADING`, `...:AU:VIC-CONSUMER-AFFAIRS`, `...:AU:QLD-OFT`, `...:AU:SA-CBS`, `...:AU:WA-CONSUMER-PROTECTION`, `...:AU:NT-ASSOCIATIONS-COMPLIANCE`, `...:AU:TAS-CONSUMER-AFFAIRS`. | The exact authority scope is defined in #627 §5A. A source document or register hit is not itself an authority record. Unsupported ACT identifier issuer cases remain unresolved. |
| Verification channel | #627 | `verification_channel_ref` + `channel_version`; e.g. `urn:entry:verification-channel:AU:ABR-PUBLIC-LOOKUP`, `...:AU:ASIC-ORG-REGISTER`, `...:AU:NSW-FAIR-TRADING-REGISTER`, `...:AU:VIC-CAV-REGISTER`, `...:AU:QLD-OFT-REGISTER`, `...:AU:SA-CBS-REGISTER`, `...:AU:WA-ASSOCIATIONSONLINE`, `...:AU:NT-ISSUER-CERTIFICATE`. | Use only a channel explicitly permitted for the exact authority/profile combination. NT does not have an inferred public-register channel; ABR non-public information is excluded. |
| Verifier eligibility | #627 and #630 | `verifier_eligibility_rule_ref` + `rule_version`; `urn:entry:verifier-eligibility:AU:PUBLIC-REGISTER-REVIEW`, `...:AU:ISSUER-DOCUMENT-REVIEW`, `...:AU:AUTHENTICATED-ISSUER-RESPONSE`, `...:AU:PRIMARY-LEGISLATION-REVIEW`, `...:AU:LEGAL-INSTRUMENT-REVIEW`, `...:AU:CONFLICT-ESCALATION`. | #627 defines the eligibility rule; #630 records the attributable verifier and exact rule version. No generic admin/developer/book role confers verifier eligibility. |
| Identifier type | #629 | `identifier_type_ref` + immutable type version; candidate refs include `AU.ABR.ABN`, `AU.ASIC.ACN`, `AU.ASIC.ARBN`, `AU.ASIC.ARSN`, `AU.NSW.FAIR_TRADING.ASSOCIATION`, `AU.VIC.CAV.ASSOCIATION`, `AU.QLD.FAIR_TRADING.ASSOCIATION`, `AU.SA.CBS.ASSOCIATION`, `AU.WA.CONSUMER_PROTECTION.ASSOCIATION`, `AU.NT.ASSOCIATIONS_COMPLIANCE.ASSOCIATION`, `AU.NSW.FAIR_TRADING.LP`, `AU.NSW.FAIR_TRADING.ILP`. | #629 owns permitted/prohibited/restricted types, subject-kind constraints, syntax, uniqueness and assignment lifecycle. Candidate status does not mean enabled. |
| Identifier assignment | #629 | Opaque `identifier_assignment_ref`; optional protected `protected_value_ref` in the separately controlled value boundary. | For `HAS_REGISTRATION_IDENTIFIER`, assignment ref is the claim value/target, never the claim subject. Raw values, protected refs and reusable comparison tokens are not exposed through ordinary party/claim projections. |
| Claim and decision | #630 | `claim_ref` + exact `claim_version`; `verification_decision_ref` + decision version; exact source authority, channel, verifier-rule and method references. | Claim subject is a typed #628 subject or relationship assertion. Decisions bind exact claim/evidence/profile/authority/channel/verifier versions; a claim is not a decision. |
| Evidence | #630 | `evidence_ref` and exact evidence version/set; provenance and source-record refs. | #628 relationship records reference evidence and decisions but do not copy payloads, hashes, provenance or decision findings. A document upload/hash is not verification. |
| Capacity/authority relationship | #627, consumed by #628 and #630 | `relationship_ref`, `relationship_type_ref` + version, `holder_subject_ref`, `represented_subject_ref`, `capacity_ref`, `authority_scope`, `authority_basis_ref`, `valid_from`, `valid_to`, `recorded_at`. | The relationship assertion is distinct from its claim, evidence and decision. Legal-effective and recorded time remain separate; correction/revocation is append-only. |
| Book-local party profile | #628/#632 | Opaque book-local `party_id` / party-profile reference, plus the existing book scope. | A Core party profile is an operational/commercial counterparty record. It is not a legal person, global identity subject, legal arrangement or authority relationship. Preserve existing IDs. |
| Accounting entity and ledger owner | #623 | Canonical accounting-entity reference and Bookkeeping System/ledger-owner relationship. | A legal person, arrangement, branch, identifier assignment, party profile or identity claim does not by itself determine ledger ownership. #623/ADR-0002 controls the one-entity-per-Bookkeeping-System boundary. |

The exact candidate-type-to-profile/authority/channel/verifier binding and source-derived effective-interval rules are maintained in #627 §5A and its source register. This section does not copy or override that catalogue. #627's current authority catalogue was merged in [PR #992](https://github.com/chrissherlock/entry/pull/992); the follow-on temporal-binding refinement is in [PR #993](https://github.com/chrissherlock/entry/pull/993) and must be merged before treating #629 AC-02.1.4 as complete.


## 7. Accounting entity and Books ledger ownership

ADR-0002 is accepted and binds every ledger in one Bookkeeping System to the same legal/accounting-entity boundary. This draft does not permit different accounting entities to own separate ledgers inside one Bookkeeping System under the current ADR.

**Accepted #623 v1 ownership contract:** the project owner accepted the ADR-0002-compatible model recorded in [#623's acceptance comment](https://github.com/chrissherlock/entry/issues/623#issuecomment-8113400185):

1. The Bookkeeping System holds exactly one authoritative canonical `accounting_entity_ref`.
2. Every ledger in that system inherits its owner from that system-level binding; an accounting entity may own multiple ledgers.
3. Ledger ownership is derived. A ledger-level owner reference may be materialised only for a demonstrated technical need; it is non-authoritative and must be atomically constrained to equal the system owner, with no independent write path.
4. No intra-system mixed ownership is permitted while ADR-0002 remains in force. Supporting it requires an explicitly accepted superseding ADR and re-review of affected architecture and issues.
5. Assignment, correction and supersession preserve actor, approval, reason, effective/recorded times and provenance. Ordinary administration cannot alter posted-history attribution; exceptional correction uses an explicitly governed compensating path.
6. No existing owner is inferred or automatically backfilled from `default`, tenant/system IDs, slugs, names, caller context, ledger IDs or overloaded `entity_id` fields.

The #623 v1 ownership contract is accepted. Its remaining granular gates still govern detailed authority, approval, effective-time, correction and legal-basis evidence. #628 consumes this accepted boundary; it does not replace #623's own verification or integrated review. #624 remains blocked until its own prerequisites and approvals are satisfied.

If multiple accounting entities within one Bookkeeping System are required, ADR-0002 must be explicitly superseded and affected architecture and issue contracts re-reviewed before schema work.

## 8. Legacy entity-scope and reference preservation

#626 owns the source inventory and mapping/compatibility design. Its source and immutable-history recheck was performed against `main` at `8ee26d876ec71e198c041c789efee3080d6a5c54` on 2026-12-27; #626 is now closed at 8/8 and its complete design handoff was explicitly accepted for #620/#623 on 2026-12-27. The inventory confirms that similarly named `entity_id` fields may represent tenant/system/session routing, book/module scope, placeholders/defaults, ledger/event routing, typed target-object references, party/capacity references or historical/planned legal-entity fields. It also traced the immutable event and idempotency bindings described below.

A field name or value shape does not establish canonical entity ownership. No generic coercion of legacy `entity_id`/ `entityId` into a canonical accounting-entity reference is permitted.

Any future mapping register must preserve, at minimum:

- source module, table/field, producer and consumer;
- original scope kind and source value semantics;
- tenant, Bookkeeping System, book and ledger context where present;
- typed target-object or party/capacity relationship, if established;
- evidence/provenance and approval decision;
- accepted #623 ownership-binding contract/version;
- mapping state, effective time, correction lineage and historical disposition.

Unknown, overloaded, placeholder or ambiguous fields remain explicitly unmapped. Persisted outbox/inbox, idempotency, signature, acknowledgement and audit context must remain replayable and historically intact. A correction to future events is a compensating/new event, not a rewrite of an already persisted envelope. A new canonical-scope event must use an explicit immutable event-contract version and a distinct idempotency identity; never reuse a legacy key after changing entity/ledger scope, envelope or payload. Receivers must distinguish versions explicitly and reject unknown versions rather than infer semantics from field shape. Rollback may stop future emission of a new version, but receiver support for already-issued events of that version must remain until they are reconciled or explicitly quarantined. Source revalidation found: Payroll acknowledgement outbox identity/envelope columns are protected by update and delete triggers (`apps/payroll/db.js:170–194`); the Payroll/Leasing signature hashes the canonical complete envelope together with entity and ledger scope (`packages/shared-config/employee-vehicle-event-signature.js:16–27`), and the dispatcher reconstructs that signature from the persisted row and sends the exact persisted `payload_json` bytes (`apps/payroll/acknowledgement-dispatcher.js:107–129`). The shared outbox lifecycle changes delivery/lease/retry/response metadata while preserving the persisted event payload and routing context (`packages/shared-outbox/index.js:203–225,332–373`). Books computes its inbox payload hash over event type, source system, entity, ledger, effective date, external reference and payload; a reused idempotency key with a different hash is rejected rather than replayed (`src/models/accounting/ledger-events.js:341,1123–1150`). Receivables request idempotency includes the resolved entity context in its request hash and retains expired-key tombstones (`src/middleware/idempotency.js:58–68,158–164`; `apps/receivables/app.js:205–214`). Synthetic integration tests cover exact persisted-envelope delivery, signature verification and timeout-after-commit replay with the same idempotency identity (`test/integration/payroll/payroll-acknowledgement-dispatch.test.js:73–116,193–240`). These controls demonstrate why a legacy scope value cannot be replaced in-place by a new canonical reference. No actual legacy values were mapped and no production values were inspected.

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

The scenario matrix is conceptual. #627 has validated its bounded jurisdictional inputs and explicitly accepted the six-gate #628 AC-03 package; unsupported legal effects remain unresolved. #623 has verified AC-02.1–AC-02.3, including the canonical accounting-entity identity, legal-basis/relationship model and exact identifier/claim/evidence/decision integration. #623 explicitly accepted the complete #628 boundary under AC-04.2 in [comment 8115918223](https://github.com/chrissherlock/entry/issues/628#issuecomment-8115918223). #629 is closed at 14/14 and accepted by #627; #630 is closed at 8/8 and accepted by #627. #626's mapping/compatibility handoff is complete and accepted; it does not map actual legacy values. Unsupported legal effects and unresolved arrangement/profile cardinalities remain explicit and fail-closed.

## 12. Owner reviews, acceptance and implementation gate

| Owner / dependency | Current verified state | Decision and remaining boundary |
|---|---|---|
| #627 — jurisdiction profiles and immediate-parent review | 19/20 gates VERIFIED (95.0%); AC-02 and AC-03 complete; AC-04.1 consolidation merged in PR #996. | #627 explicitly accepted #628's six-gate AC-03 package in [comment 8115418293](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115418293). Its separate AC-04.2 decision on the complete #627 contract remains open; that does not reopen #628. |
| #623 — canonical accounting entity and ledger ownership | 7/13 gates VERIFIED (53.8%); AC-02.1–AC-02.3 verified. | #623 explicitly accepted the complete #628 boundary under AC-04.2 in [comment 8115918223](https://github.com/chrissherlock/entry/issues/628#issuecomment-8115918223). #623's own AC-03 ledger-ownership gates and higher-level #620 acceptance remain separate. |
| #629 — identifier types, assignments and protected values | CLOSED at 14/14 VERIFIED; canonical contract merged in [PR #989](https://github.com/chrissherlock/entry/pull/989). | Explicitly accepted by #627 in [comment 8115682187](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115682187). Candidate types remain disabled unless owner-defined eligibility and separate implementation approval are met. |
| #630 — evidence, claims and verification decisions | CLOSED at 8/8 VERIFIED; canonical contract merged in [PR #990](https://github.com/chrissherlock/entry/pull/990). | Explicitly accepted by #627 in [comment 8115134524](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115134524). Evidence payload access and verification operations remain separately controlled. |
| #626 — legacy scope and compatibility handoff | CLOSED at 8/8 VERIFIED. | Complete source/persistence and producer/consumer inventory, provenance/immutable-history analysis, evidence-based mapping design and staged compatibility handoff accepted for #620/#623. No real legacy values were mapped. |
| #631/#632 — identity/profile architecture and party-ID compatibility | CLOSED and accepted by #628; #631 10/10 and #632 9/9. | ADR-0025 remains accepted architecture only. Existing Core party IDs and historical references retain their book-local meaning. |

**#628 closure:** All 16/16 granular gates are VERIFIED (100.0%). AC-01 and AC-02 child deliverables are accepted by #628; all six AC-03 design gates and the exact cross-contract map are accepted by #627; AC-04.2 is explicitly accepted by #623. The issue is CLOSED. This is acceptance of the architecture and bounded handoff, not permission to implement it.

Unresolved jurisdiction-specific legal effects and arrangement/profile cardinalities remain explicitly unresolved and fail-closed. The project-owner v1 design direction and the #627/#623 acceptance records do not authorise implementation. #624/#625 remain separately gated and blocked until their own prerequisites and explicit approvals are satisfied.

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
