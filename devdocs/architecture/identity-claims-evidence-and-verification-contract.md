# Identity Claims, Evidence and Verification Contract

**Status:** Project-owner accepted v1 design direction; detailed gates are being verified under #630. This is a design contract, not an implementation specification.
**Owner:** #630 — identity claim, evidence-document and verification-decision semantics.
**Updated:** 2026-12-27.
**Linked issues:** [#623](https://github.com/chrissherlock/entry/issues/623), [#627](https://github.com/chrissherlock/entry/issues/627), [#628](https://github.com/chrissherlock/entry/issues/628), [#629](https://github.com/chrissherlock/entry/issues/629), [#630](https://github.com/chrissherlock/entry/issues/630).
**Accepted decision:** [Project-owner v1 contract acceptance](https://github.com/chrissherlock/entry/issues/630#issuecomment-8113403507).

> **Authority and implementation boundary:** The project owner accepted the v1 separation of typed claims, separately governed evidence and attributable verification decisions. That decision establishes design direction only. It does not complete #630's granular gates, provide jurisdiction-specific authority/channel/verifier entries, authorise evidence-payload access, or approve schema/API/runtime implementation, migration, production data access or destructive operations. Where an owner contract is incomplete, preserve the typed reference boundary and fail closed; do not fabricate values or legal conclusions.

## 1. Purpose and accepted v1 contract

The current Core Evidence Vault is a book-scoped document-metadata store. It records evidence metadata and a content hash but does not create an identity claim, establish the source's authority, record a qualified verifier or make a verification decision. The contract separates three records:

1. **Evidence document** — a retained or externally referenced source item with independent custody, source, integrity and access provenance.
2. **Identity claim** — a typed proposition about one typed legal/accounting/capacity subject. An assertion does not prove itself.
3. **Verification decision** — a separately attributable assessment of one exact claim version and the exact evidence set considered, using a recorded method and applicable profile/authority/channel/verifier/identifier versions.

The project-owner-accepted rules are:

- A claim is a typed proposition about one typed subject: legal person, legal arrangement, accounting entity or capacity/relationship. It records the proposition and version; it does not prove itself.
- Evidence is separate from the claim and has independent provenance, source/issuer, acquisition method, scope, validity, integrity and access/retention controls. Upload, hash or document association alone is not verification.
- A verification decision is a distinct attributable assessment bound to the exact claim version and evidence set, applicable #627 profile/authority/channel/verifier-eligibility versions, and any #629 identifier assignment/type versions used.
- For `HAS_REGISTRATION_IDENTIFIER`, the legal/accounting/capacity subject remains the claim subject and `identifier_assignment_ref` is the typed claim value/target, not a second subject. No protected-value reference is exposed to ordinary consumers.
- Preserve original assessment results. Expiry, revocation, supersession, correction and dispute are separate lifecycle/overlay events governing current reliance without rewriting history.
- Do not infer legal identity, authority or capacity from payment-rail checks, hashes, roles, profile matches or identifier syntax.

## 2. Typed claim, evidence and decision model

### 2.1 Typed record separation and claim subjects

The following is the proposed conceptual separation. It deliberately leaves identifier catalogue semantics to #629 and jurisdiction/personality/authority classification to #627.

| Concept | Meaning | Required stable reference / relationships | Must not be treated as |
|---|---|---|---|
| **Evidence document** | A retained or externally referenced item submitted or retrieved as potential support. | `evidence_document_ref`; content hash/version; source or storage locator; document metadata; custody/provenance record. May be linked to multiple claims where justified. | A claim, a truth assertion, or a verification decision. A hash proves content identity/integrity only. |
| **Identity claim** | A typed assertion about a subject, made by an identified actor or source. | `identity_claim_ref`; typed subject reference; claim type/predicate; asserted value or protected-value reference; asserting actor/source; assertion time; status/version. Links to zero or more supporting or contradicting evidence documents. | A verified fact merely because it was entered, matched, or accompanied by a document. |
| **Verification decision** | A separately attributable assessment of a specific claim version using a recorded evidence set and method. | `verification_decision_ref`; claim ref/version; evidence refs and roles; outcome/state; decision-maker or authority ref; method; decision time; rationale/reason code; effective interval; supersedes/prior-decision ref. | A mutable flag on the document or claim, or an inferred consequence of a successful upload/hash check. |

**Typed claim subjects and claim values**

The claim subject is the legal/accounting/capacity subject about which the assertion is made. It is not the identifier value or identifier-assignment record.

Provisional subject discriminator, aligned to #628's jurisdiction-neutral boundary:

- `LEGAL_PERSON` → stable legal-person reference.
- `LEGAL_ARRANGEMENT` → stable arrangement reference; does not imply separate legal personality.
- `ACCOUNTING_ENTITY` → stable accounting/reporting-entity reference; does not imply it is itself a legal person.
- `CAPACITY_RELATIONSHIP` → stable typed relationship reference for a person acting for or in relation to another subject, with scope and effective dates.
- A branch/establishment/trading-name subject is permitted only if #628 supplies a distinct stable typed reference and #627's profile defines the relevant classification. It is not silently coerced to a legal person.

Tenant identity subjects and book-local Core party profiles are not substitutes for these legal/accounting claim subjects. A party/profile may be a consumer or local projection, but the canonical subject reference comes from #628/#623 contracts.

**Registration identifiers are claim values/targets, not claim subjects**

For an assertion that a legal person or arrangement holds a registration identifier, the subject remains that legal person/arrangement and the claim type/predicate is `HAS_REGISTRATION_IDENTIFIER`. Its typed value/target references #629's opaque `identifier_assignment_ref`, accompanied by non-sensitive `identifier_type_ref` and immutable type version. The assignment record is not duplicated as a second claim subject.

- #629 owns the identifier type catalogue, assignment record, protected-value boundary, normalization/syntax and uniqueness scope.
- #630 owns the evidence-linked verification decision for the exact claim version, including whether the identifier assignment was independently confirmed by a permitted source/authority.
- `protected_value_ref` and the protected value itself are never exposed through ordinary claim, party or registry responses; no reusable comparison token is copied into generic claim/audit records.
- An identifier assignment's syntax/normalization/uniqueness result is not a verification decision and cannot by itself make the `HAS_REGISTRATION_IDENTIFIER` claim verified.
- A separate claim about the legal validity/status of an identifier assignment would require an explicitly defined predicate and owner contract; #630 does not create such a second subject/claim implicitly.

The final reference namespaces and exact value representation remain subject to #627/#628/#629. No consumer may substitute a Core party ID, tenant subject ID, raw identifier value or legacy `entity_id` for one of these references without an explicit mapping contract.
**Relationship and integrity rules**

1. One claim has exactly one typed subject and one claim type; a subject may have multiple claims over time.
2. An evidence document may support, contradict or be irrelevant to a claim; the relationship records its role and does not imply acceptance.
3. A verification decision applies to a specific immutable claim version and an explicit set of evidence references. Adding/replacing evidence does not silently change an earlier decision.
4. A claim may exist without evidence and remains an assertion/unverified claim. A document may exist without an identity claim.
5. A verification decision may be absent, pending, positive, negative or qualified; the final state vocabulary is AC-02.3, not this model's premature commitment.
6. A consumer treats a claim as verified only when it can resolve an explicit current effective decision reference with an allowed outcome for the required claim type and jurisdiction/profile context. Identifier syntax validation, type resolution and uniqueness assessment supplied by #629 are separate results and never substitute for that decision. Missing, stale, disputed, expired, superseded or incompatible decisions fail closed.
7. A decision does not confer permission, book access, ledger ownership or authority to act. Those remain separate authorization/capacity contracts.

**Minimal relationship view**

`EvidenceDocument` 1—* `ClaimEvidenceLink` *—1 `IdentityClaim` 1—* `VerificationDecision`

The link carries evidence role and association metadata. Decisions point to the exact claim version and evidence set considered. Corrections and later decisions append new records and supersede prior decisions; they do not rewrite historical records.

**Open dependency decisions (not assumed here)**

- #629 has now proposed `identifier_type_ref` + immutable version, opaque `identifier_assignment_ref`, and restricted `protected_value_ref` boundaries, with assignment lifecycle and validation/uniqueness dimensions separated from #630 verification decisions ([#629 interface proposal](https://github.com/chrissherlock/entry/issues/630#issuecomment-8108775810)). The project owner accepted the #630 contract as written on 2026-12-27. #627/#629/#628 are now accepted design inputs; the remaining #630 work must verify the claim/evidence/decision contract against those interfaces.
- #627 must define jurisdiction-profile and authority references and identify which legal-form/capacity conclusions are supportable.
- #628 must confirm canonical legal-person, arrangement, accounting-entity and capacity-relationship reference boundaries.
- AC-02.2 must settle the required provenance fields and how a source/authority is represented; AC-02.3 must settle the authoritative state vocabulary and decision rules.

This is the detailed design representation of the accepted v1 direction. The exact reference namespace values remain owned by #627/#628/#629; this document defines the consumer semantics only. The subject/value distinction above is a provisional #630 decision for #628/#629 review; it does not change their owned reference namespaces or protected-value rules.

## 3. Provenance and verifier attribution

### 3.1 Provenance contract

Provenance must distinguish the origin of material, the person/system that submitted or retrieved it, the actor who assessed it, and any external authority whose records or confirmation were consulted. These are separate roles and must not be collapsed into one uploader/verifier field.

| Provenance element | Meaning / minimum content | Owning boundary |
|---|---|---|
| Jurisdiction/profile context | `jurisdiction_profile_ref`, immutable `profile_version`, and `legal_form_ref` where the claim concerns legal-form classification. | #627 defines profile/legal-form references and effective/supersession rules; #630 records the exact version applied. |
| Source authority | Stable `authority_ref`, authority function/scope, jurisdiction and validity at the time consulted. | #627 owns recognised authority definitions; a source name or URL alone is not an authority reference. |
| Source record | Authority/source-issued record reference, record version/issue date where available, and retrieval result reference. | Do not copy protected identifier values or raw source payload into ordinary metadata. |
| Verification channel | `verification_channel_ref` and the permitted channel's scope, limitations and validity. | #627 defines permitted channels; #630 records the channel actually used. A claimant upload is not an authority channel. |
| Acquisition method/event | Actual method (claimant upload, certified copy, official portal/API retrieval, direct authority confirmation, etc.), event timestamp/timezone, acquiring actor/system, submitter and request/correlation reference. | Method describes what occurred; preserve event time separately from system-recorded time. |
| Assessment actor/eligibility | Verifier actor reference, role/qualification/delegation basis, organisation context, and `verifier_eligibility_rule_ref` applied. | #627 defines profile/claim-type eligibility rules; #630 records the actual verifier and exact rule used. Source authority and verifier are distinct. |
| Assessment method | Method actually performed, scope/checks, channels consulted, limitations and failed checks. | Syntax check, hash check, visual review and independent authority confirmation are materially different methods. |
| Decision rationale | Controlled reason/outcome code plus concise non-sensitive explanation; record uncertainty, conflicts and limitations. | No raw identifier values, evidence contents, credentials or unnecessary personal data in rationale/logs/audit. |
| Evidence association | Stable evidence-document reference, role (supports, contradicts, contextual, superseded), and exact claim version. | Association does not imply acceptance; decision references the exact evidence set considered. |

**Role separation and decision integrity**

1. Record claimant/asserting actor, submitter/uploader, retrieving actor, source authority and verifier separately when they differ. A single actor may occupy multiple roles only when policy permits it; each role must still be explicit.
2. A decision must identify the exact claim version, evidence-document references and evidence roles considered. It must not rely on an implicit 'latest evidence' query.
3. Record both event time (when the source event occurred, if known) and system-recorded time; preserve timezone/precision and distinguish unknown from omitted.
4. An external authority reference identifies the authority/source consulted, not the individual verifier. A verifier reference identifies the decision actor, not the authority.
5. If a source cannot be independently authenticated, record the acquisition method and limitation; do not elevate the result to independently authority-verified.
6. Keep raw payloads and protected values in their separately governed storage boundary. Generic claim/decision responses expose opaque references and minimised metadata only.
7. A decision rationale must be reviewable without reproducing sensitive values or evidence payloads. Use controlled reason codes for mismatch, insufficient evidence, source unavailable, conflicting evidence, expired source, and similar outcomes.

**Synthetic provenance example (illustrative only)**

- Claim: `identity_claim_ref` C-001, version 1; subject type `LEGAL_PERSON`, subject ref LP-001; predicate `HAS_REGISTRATION_IDENTIFIER`; typed value `identifier_assignment_ref` IA-001 plus non-sensitive `identifier_type_ref` IT-001/version 3. No raw identifier or `protected_value_ref` appears in the claim projection.
- Profile/source context: `jurisdiction_profile_ref` JP-001/version 2; `authority_ref` AU-001; `verification_channel_ref` VC-001; `verifier_eligibility_rule_ref` VE-001. These are illustrative refs only; #627 owns their actual definitions and validity rules.
- Evidence: `evidence_document_ref` E-001; synthetic source-record ref SR-001; acquisition method = official authority portal retrieval; acquired by system actor A-001 at an explicit UTC timestamp; submitter/source actor recorded separately where applicable.
- Decision: `verification_decision_ref` D-001 references claim C-001/version 1 and the exact evidence set {E-001}; verifier actor V-001; method = independent authority confirmation; eligibility rule VE-001 and channel VC-001 recorded; finding = SUPPORTED; rationale code and effective interval recorded.
- The example asserts no actual registry result and contains no real identifier, personal data, protected value or reusable comparison token. The identifier's syntax/uniqueness result is separate from D-001's verification finding.

**Still unresolved**

- #627 has drafted `jurisdiction_profile_ref`/`profile_version`, `authority_ref`, `verification_channel_ref` and `verifier_eligibility_rule_ref`; these must be reviewed/accepted before AC-02.2 can be verified. #630 records the actual source, channel, verifier and eligibility rule used.
- #629 must define the protected-value reference and identifier sensitivity/retention boundaries.
- AC-02.3 must define the final decision-state vocabulary, transition rules and current-effective-decision selection.
- The exact provenance schema and actor-role permissions remain design decisions; this draft is not a schema instruction or implementation authorisation.

This defines the #630 provenance fields and consumer behaviour. Concrete jurisdiction/profile authority, channel and verifier-rule entries remain #627-owned and are not invented here.

## 4. Verification dimensions, findings and current reliance

### 4.1 Orthogonal state dimensions and decision rules

The model must not collapse claim origin, claim lifecycle, assessment method/assurance, decision finding and decision validity into one status column. They answer different questions and need separate fields or typed concepts.

| Dimension | Proposed values / semantics |
|---|---|
| Claim origin | `CUSTOMER_ASSERTED`, `THIRD_PARTY_ASSERTED`, `AUTHORITY_SOURCED`, `LEGACY_IMPORTED`, `INTERNAL_DERIVED`. Identifies who/what originated the assertion; it is not a verification result. |
| Claim lifecycle | `ACTIVE`, `WITHDRAWN`, `SUPERSEDED`, `INVALIDATED`. Describes the lifecycle of the claim/version; changes are append-only events or versions. A dispute is not a claim lifecycle value. |
| Dispute state | Derived from append-only `DISPUTE_OPENED` / `DISPUTE_RESOLVED` events, scoped to claim/decision and affected purpose. The current projection may expose an `has_open_dispute` indicator to authorised consumers. | A dispute is a challenge overlay, not a rewrite of the claim or historical decision finding. |
| Assessment method | `DOCUMENT_REVIEW`, `INDEPENDENT_AUTHORITY_CONFIRMATION`, or another explicitly defined method. Describes what the verifier actually did; method alone does not determine outcome. |
| Assurance level | Assertion-only, document-reviewed or independently authority-confirmed, derived from provenance and the assessment method. Assertion-only is not a verification decision or a positive outcome. |
| Decision finding | `SUPPORTED`, `NOT_SUPPORTED`, `INCONCLUSIVE`. Records the assessment conclusion for one exact claim version and evidence set; it does not itself express current validity. |
| Decision validity/lifecycle | Derived from effective interval and append-only events such as `DISPUTE_OPENED`, `REVOKED`, `EXPIRED` and `SUPERSEDED`. These describe whether a prior finding may still be relied upon, not what the original assessment found. Exact event vocabulary remains subject to owner review. |

**Interpretation rules**

1. `CUSTOMER_ASSERTED` and `LEGACY_IMPORTED` are provenance/origin classifications, never positive verification outcomes. A legacy value is not promoted merely because it exists or has previously been used.
2. An assertion-only claim has no verification decision. `ASSERTION_ONLY` is an assurance classification, not an assessment method or decision finding.
3. `DOCUMENT_REVIEW` means an identified reviewer assessed a specified document/evidence set. It does not mean the issuing authority confirmed the claim.
4. `INDEPENDENT_AUTHORITY_CONFIRMATION` is available only where the applicable #627 profile identifies a recognised authority/source and a permitted verification channel, and the decision records that channel and verifier basis.
5. `SUPPORTED` is meaningful only together with its assurance level, assessment method, scope, claim version, evidence set, authority/profile context where relevant, decision time and effective interval. Consumers must not interpret it as universal proof for unrelated claim types or jurisdictions.
6. `INCONCLUSIVE` and `NOT_SUPPORTED` are not interchangeable: the former means the available evidence/method cannot determine the claim; the latter records an adverse assessment under the stated method and scope.
7. A conflict between credible evidence sources opens a dispute or makes the assessment inconclusive, depending on the authorised process; it does not rewrite the original finding and no automatic last-write-wins selection is permitted.
8. Expiry is evaluated against an explicit effective interval or a source/profile validity rule. Expiry changes decision validity, not the historical finding. An expired decision is not silently revived; reverification creates a new decision.
9. Revocation and supersession are lifecycle events affecting reliance on a decision; the original finding remains immutable and visible under its access policy.

**Current-effective-decision selection**

A consumer must resolve a decision explicitly, not infer one from a document or claim row:

1. Resolve the exact typed claim reference and current claim version.
2. Resolve the explicit current-decision reference for that claim/version, if one exists.
3. Confirm the decision references the same claim version and the evidence set considered.
4. Confirm its outcome is allowed for the consumer's requested purpose and required assurance level.
5. Confirm the decision is effective at the relevant business time and has no open dispute, revocation, expiry or supersession event that prevents reliance.
6. Confirm the associated jurisdiction/profile and authority references are valid for that claim and decision time.
7. If any reference is missing, stale, ambiguous, contradictory or inaccessible, return an unverified/indeterminate result and fail closed for operations that require verification.

**Transition matrix — proposed semantics**

| Trigger | Claim lifecycle effect | Decision finding effect | Decision validity / consumer effect |
|---|---|---|---|
| Claim asserted by customer or third party | Create an active claim version with origin and actor/source provenance. | No decision is created; assertion alone is not a finding. | No verified reliance. |
| Evidence attached | Append an evidence association to the exact claim version. | No change to any existing finding. | Existing decision remains bound to its recorded evidence set; new evidence requires reassessment before it can support reliance. |
| Document review completed | Claim remains active unless a separate lifecycle event applies. | Append SUPPORTED, NOT_SUPPORTED or INCONCLUSIVE with DOCUMENT_REVIEW method and exact scope. | Reliance is limited to purposes whose profile permits document review. |
| Independent authority confirmation completed | Claim remains active unless a separate lifecycle event applies. | Append a finding only where #627 identifies a recognised authority/channel and verifier basis. | Reliance is limited to the authority, claim type, profile version and effective interval recorded. |
| Credible conflict or dispute raised | Append a dispute event scoped to affected claim/purpose; the authorised projection may expose an open-dispute indicator separately from claim lifecycle. | Preserve the historical finding; do not rewrite it to a different result. | Suspend reliance for affected purposes pending authorised resolution. |
| Dispute resolved | Append resolution and actor/basis; preserve dispute history. | Append a new decision if resolution changes the assessment or reliance basis. | Resume reliance only through an explicit valid decision and cleared dispute condition. |
| Substantive claim correction | Append a new claim version and link it to the prior version. | Prior finding remains tied to the old version; assess the new version separately. | Old-version decision cannot verify the corrected version. |
| Claim withdrawn or invalidated | Append lifecycle event by an authorised actor. | Preserve all prior findings. | No new reliance on the withdrawn/invalidated claim, except permitted historical/audit purposes. |
| Decision effective interval ends or source/profile validity expires | Claim lifecycle need not change. | Preserve the original finding. | Mark decision no longer effective; do not silently extend or reactivate it. |
| Authority/source revokes or corrects its prior response | Append source event and impact assessment references. | Preserve the original finding and evidence considered. | Suspend or revoke reliance as required by profile policy; reassessment creates a new decision. |
| New decision supersedes an earlier decision | Claim remains at its applicable version. | New decision has its own finding and provenance. | Mark prior decision superseded; retain it in history. |

This table is intentionally conditional where the jurisdiction/profile or identifier owners control the rule. In particular, it does not define which authority response is legally conclusive, which verifier qualifications are sufficient, or a universal expiry period.
**Transition constraints**

- Claim assertion creates a claim version in an asserted state; it creates no positive verification decision.
- Evidence association or replacement does not change a decision. A materially changed claim or evidence set requires a new decision.
- A dispute is a separate challenge overlay recorded by append-only events, not a claim lifecycle enum or rewrite of the decision finding. It suspends reliance on a previously positive decision for affected purposes until resolved; the prior decision remains visible in history.
- Correction, authority revocation, source correction, or changed legal/profile rules creates a new claim/decision version or superseding event; never overwrite the old record.
- Expiry and reverification are separate events. Reverification appends a new decision and does not erase the expired one; the prior finding and its validity history remain distinct.
- The exact allowed transitions, dispute-resolution authority, expiry policy and profile-version compatibility rules require #627/#629 owner input before acceptance.

**Open decisions**

- #627 must define profile/authority validity and whether an authority-confirmed result can be relied on for each relevant claim type.
- #629 must define identifier-specific verification requirements, validity/expiry and authority-qualified uniqueness semantics.
- #628 must confirm which typed subjects and capacity relationships may be claimed and what relationship evidence is required.
- #630 AC-03.1 will define the append-only event/history mechanics; this draft does not authorise implementation.

This is the design contract for orthogonal state dimensions and current-reliance decisions. Exact jurisdiction-specific authority, channel and verifier-eligibility records remain #627-owned; no enum or schema implementation is authorised.

## 5. Append-only lifecycle and historical decision integrity

### 5.1 Append-only lifecycle contract

**Append-only invariants**

1. Evidence documents, identity claims, claim versions, evidence associations and verification decisions receive stable references and are never silently overwritten or reused for a different object.
2. A correction appends a new version/event with actor, timestamp, reason code and reference to the superseded record. The previous value/decision remains historically addressable under its access policy.
3. A decision is immutable after recording. A later review, new evidence, changed authority response or changed policy creates a new decision that explicitly supersedes or qualifies the earlier one.
4. The current-effective pointer is a derived/controlled projection over append-only records, not the authoritative history itself. Its update must be atomic and auditable.
5. Concurrent reviewers must not silently overwrite one another. Decision creation requires optimistic concurrency/version checks or an equivalent single-writer control; duplicate retries must be idempotent.

**Lifecycle event model**

| Event | Required effect | Historical treatment |
|---|---|---|
| Claim asserted | Create a new claim version with origin and asserting actor/source. | Preserve the original assertion and time. |
| Evidence attached/replaced | Append an evidence association with role and claim version. | Preserve prior associations; do not mutate a past decision's evidence set. |
| Review completed | Append a decision referencing the exact claim version and evidence set. | Earlier decisions remain unchanged. |
| Claim corrected | Append a corrected claim version and correction reason; require reassessment where the correction is material. | Link old and new versions; do not rewrite the original assertion. |
| Dispute raised | Append dispute event, reason category, affected scope and actor; suspend reliance for affected purposes pending resolution. | Preserve the challenged decision and evidence. |
| Dispute resolved | Append resolution and, where needed, a new verification decision. | Preserve dispute and resolution events. |
| Evidence/source invalidated or revoked | Append source/evidence status event and identify affected claims/decisions for reassessment. | Do not delete the old source or prior decision record. |
| Decision expires | Mark it no longer effective after its defined expiry/effective interval. | Keep the historical decision and expiry basis. |
| Reverification | Append a new decision against the then-current claim version and evidence set. | Link to the prior decision; never reactivate it in place. |
| Claim withdrawn | Append withdrawal by an authorised actor; prevent new reliance except for historical/audit purposes. | Retain the claim and decisions under restricted access. |

**Dispute and correction rules**

- A dispute must identify the claim/decision and the scope affected; it must not globally invalidate unrelated claims for the same subject. The open/closed dispute projection is derived from dispute events and is kept separate from claim lifecycle and decision finding.
- A disputed claim cannot be treated as verified for affected purposes until an authorised resolution and, where required, a new decision are recorded.
- A correction must distinguish typographical/metadata correction from a substantive change to the claimed identity fact. Substantive changes require a new claim version and reassessment.
- A source authority correction, revocation or changed registry record triggers an impact assessment for dependent claims; no silent cascading rewrite is permitted.
- Expiry policy is claim-type and authority/profile dependent. No universal expiry duration is assumed by this issue.
- Reverification does not erase the gap between the old and new effective periods and does not backdate a new decision unless an authorised source explicitly establishes an earlier effective date.

**Consumer and audit invariants**

- Consumers can identify the current effective claim version and decision reference, plus why an older decision is no longer current.
- Every lifecycle event identifies actor/system, event time, recorded time, reason and correlation reference; sensitive payloads are excluded from general audit text.
- History access is separately authorised and minimised. Append-only does not mean unrestricted visibility or indefinite retention of raw evidence payloads.
- If history integrity, current-pointer consistency or concurrency cannot be established, consumers receive an indeterminate result rather than a guessed current state.

**Unresolved owner decisions**

- #627's AC-02 working draft now separates immutable profile versions, legal effective intervals, publication/operational state, supersession and withdrawal/revocation/correction, and states that historical decisions are not rewritten by profile supersession. This is a useful proposed input, not an accepted jurisdiction-owner contract. #630 must still define how the exact profile/authority version and change event affect current decision reliance, suspension, impact assessment and reassessment for each claim purpose; unresolved or ambiguous validity fails closed.
- #629 must define identifier-specific expiry/reverification requirements and restricted-value retention/deletion constraints.
- #630 AC-03.2 must define access, retention, redaction and lawful deletion/hold treatment for raw evidence versus non-sensitive audit metadata.
- This draft defines no universal retention period and does not claim that every raw document must be retained forever.

This defines the #630 lifecycle design. Retention, deletion and legal-hold requirements are coordinated with #629 and the security/privacy owners; no universal retention duration is selected.

## 6. Access, redaction, retention and sensitive-data safeguards

### 6.1 Access, redaction and sensitive-data contract

**Data classification and separation**

| Data class | Examples | Default handling |
|---|---|---|
| Public/reference metadata | Opaque refs, non-sensitive category codes, source type, timestamps, status/reason codes. | May be returned to authorised book-scoped consumers where needed; do not expose cross-book existence. |
| Sensitive identity attributes | Registration identifier values, personal identifiers, claim values that reveal protected attributes. | Store only under the separately approved #629 protected-value boundary; return opaque refs or purpose-limited masked representations. |
| Evidence metadata | Document title/category, MIME type, size, hash, source and custody references. | Minimise and book-scope; metadata can itself reveal personal or commercial facts and is not automatically public. |
| Evidence payload | Identity documents, certificates, registry extracts, correspondence and attachments. | Separate protected storage; no inclusion in ordinary API responses, generic audit records, logs, issue text or telemetry. |
| Verification/audit record | Decision refs, actor/authority refs, method, outcome, reason codes, event timestamps and supersession links. | Append-only integrity with least-privilege access; minimise free text and exclude raw values/payloads. |

**Access policy requirements**

1. Access to a claim, evidence metadata, raw evidence payload, protected identifier value and verification history is independently permissioned; access to one does not imply access to the others.
2. Enforce exact-book server-side authorization for book-local profiles and evidence associations. Cross-book identity relationships do not create a cross-book disclosure right.
3. Require a specific purpose and operation for privileged evidence/identifier access. Any exceptional reviewer access must be narrow, time-bounded, attributable and revocable.
4. Denials for inaccessible references must not disclose whether another book, tenant or subject has a matching claim, document or decision.
5. API projections return only the minimum fields needed for the caller's operation. Raw storage URIs, internal paths, storage credentials and unmasked protected values are not returned by generic list/read endpoints.
6. Bulk exports, support tooling, background jobs and administrative views must apply the same purpose, book-scope, masking and audit requirements as interactive APIs.
7. A verifier's ability to review evidence does not grant authority to alter legal identity, assign ledger ownership, approve payments or grant access.

**Redaction, logging and audit requirements**

- Logs, traces, error messages, metrics labels and ordinary audit events must not contain raw identifier values, document payloads, credentials, signed URLs or unredacted source responses.
- Use opaque references and controlled reason codes. Free-text rationale is minimised and reviewed for accidental sensitive-value capture.
- Masking must be deterministic and purpose-limited; do not use a short suffix or reversible token where it would enable enumeration or reconstruction.
- Record who accessed sensitive metadata/payload, the purpose, target reference, action, outcome and time. Do not duplicate the payload into the audit event.
- Diagnostic and test fixtures use synthetic values only. Production evidence access is excluded from this design issue.

**Retention, deletion and legal hold**

- Define separate retention classes for raw evidence payloads, evidence metadata, claim versions, decision history and access audit events; do not assume one lifetime for all.
- Apply deletion/retention requirements from applicable jurisdiction/profile and organisational policy. A legal hold may suspend deletion only for the held records and authorised purpose.
- Where a payload must be deleted, retain only the minimum non-sensitive tombstone/provenance needed to explain that evidence was removed, subject to legal requirements; do not retain a content hash if that hash itself creates an unacceptable disclosure/linkability risk.
- Expiry of a claim or decision does not automatically delete the source evidence; retention and decision validity are separate controls.
- Access revocation, retention expiry and deletion must be auditable without restoring access to deleted content.

**Threat-model checks before acceptance**

1. Ordinary party/profile read and list endpoints.
2. Evidence registration, retrieval and download paths.
3. Search, matching, duplicate detection and exports.
4. Logs, traces, exceptions, metrics, audit and support bundles.
5. Privileged reviewer access, delegated access and emergency access.
6. Cross-book/cross-tenant reference probing and non-enumerating denials.
7. Retention expiry, deletion, legal hold and backup/restore implications.

**Access decision matrix — proposed minimum contract**

| Operation / actor context | Claim and decision metadata | Evidence metadata | Evidence payload | Protected identifier value | Required control / denial behaviour |
|---|---|---|---|---|---|
| Ordinary exact-book member | Minimum purpose-required projection only | Only fields required for the operation | Deny by default | Deny by default | Exact-book authorization; no inference from tenant identity or a related profile. |
| Evidence submitter | Own submission receipt and permitted status | Own submitted item, minimised | No automatic read-back right | Deny | Submission does not confer reviewer, verifier or subject-wide access. |
| Assigned verifier | Claim/version and decision context within assigned scope | Only evidence associated with that review | Explicit per-item review grant | Separate explicit grant only if required and authorised by #629 | Verify assignment, role/qualification, purpose, scope and grant validity on every access. |
| Privileged support/operator | Redacted operational state | Redacted metadata only | Deny unless a separately approved, time-bounded emergency grant exists | Deny unless separately approved by the protected-value owner | Break-glass is attributable, justified, time-limited, revocable and independently reviewable. |
| Cross-book or cross-tenant caller | No existence disclosure absent a separate disclosure grant | No existence disclosure | Deny | Deny | Non-enumerating response; no distinguishable status, timing or error detail revealing a match. |
| Export/background process | Explicitly approved fields for a defined purpose | Explicit allow-list | Excluded unless explicitly authorised | Excluded unless explicitly authorised | Service identity, purpose, exact scope, bounded output, audit and expiry; same policy as interactive access. |

This matrix is a default-deny design baseline, not a grant of any role or permission. The responsible identity, jurisdiction and protected-value owners must define the actual role catalogue and authorisation rules.

**Threat / failure response matrix**

| Failure or abuse case | Required response |
|---|---|
| Caller guesses a valid opaque reference belonging to another book/tenant | Return a non-enumerating denial; do not reveal existence, owner, type or status. |
| Caller has claim access but not evidence access | Return the permitted claim projection only; omit evidence metadata/payload and avoid existence-revealing placeholders. |
| Reviewer assignment, qualification or privileged grant is absent, expired or revoked | Deny the review/access operation; do not fall back to submitter or ordinary member permissions. |
| Evidence URI, signed URL or storage credential would be exposed by an API/log | Suppress it; use a server-mediated, short-lived, purpose-bound retrieval path only if separately authorised. |
| Payload contains unexpected sensitive content or source response | Treat the payload as protected; do not copy it into logs, rationale, errors, search indexes or support bundles. |
| Redaction/masking cannot be applied or its policy version cannot be resolved | Fail closed for the protected field; do not return the unmasked value. |
| Audit write fails for a privileged read or decision | Fail closed for the privileged operation unless an explicitly approved durable audit mechanism guarantees equivalent evidence; never silently proceed unaudited. |
| Retention, legal-hold or deletion state is ambiguous | Suspend destructive action and privileged disclosure pending authoritative resolution; do not infer that expiry means deletion is permitted. |
| Backup/restore would resurrect deleted payloads or stale access grants | Restore under quarantine/reconciliation controls; reapply deletion, hold and grant-revocation state before serving requests. |
| Access is revoked during a session or review | Re-check authorization at the operation boundary; stop subsequent reads/downloads and invalidate outstanding retrieval capability where feasible. |

**Review scenarios required for AC-03.2 evidence**

- An exact-book member can see only the minimum claim status needed for their task and cannot retrieve a source document by guessing its reference.
- A submitter can confirm receipt but cannot self-assign as verifier or obtain a verifier-only decision history.
- A verifier can access only the assigned claim version and evidence set; a changed assignment or revoked grant blocks subsequent access.
- A cross-book relationship exists but no disclosure grant exists; the second book receives no signal that the first book has a matching identity/evidence record.
- A log, exception, metric, export or support bundle generated from a failed retrieval contains no raw identifier, payload, storage locator or credential.
- An expired decision, deleted payload, legal hold and revoked grant remain distinct states and are not collapsed into one generic "inactive" flag.

These scenarios are synthetic acceptance tests for a future implementation; they do not authorise production access or implementation under #630.

**Cross-issue data/control ownership boundary — draft**

| Data or policy domain | Owner | What #630 may consume/record | Must not duplicate or assume |
|---|---|---|---|
| Legal/accounting claim subject references | #628 with #623 canonical entity/ledger boundary | Opaque typed subject ref and exact subject type/version | Core party IDs, tenant subject IDs or ledger IDs as substitute legal subjects; legal-form conclusions owned by #627 |
| Jurisdiction/legal-form profiles and authority policy | #627 | Profile/version, legal-form, authority, verification-channel and verifier-eligibility references actually applied | Jurisdiction-specific personality, authority recognition or verifier qualifications invented by #630 |
| Identifier type/assignment/protected value | #629 | Opaque `identifier_assignment_ref`, non-sensitive `identifier_type_ref` and immutable type version; validation/uniqueness result references where relevant | Raw identifier value, `protected_value_ref`, reusable comparison token, identifier assignment storage/access policy |
| Evidence documents and payload custody | #630 | Stable evidence refs, metadata, custody/source/acquisition provenance, payload access and retention policy | Identifier protected-value storage or jurisdiction-specific evidence requirements owned by #629/#627 |
| Identity claims and verification decisions | #630 | Claim/version, typed subject, predicate/value refs, exact evidence set, verifier/source/method/finding/validity history | Treating upload/hash, identifier syntax/uniqueness or profile validity alone as a verification decision |
| Integrated permission, retention and audit controls | #623/#624 with security/privacy owners | Apply accepted cross-domain policy to claim/evidence/decision operations | Selecting legal bases, universal retention periods, crypto/KMS products or integrated permission rules unilaterally |

An opaque reference may cross these boundaries only through an explicit consumer contract. It does not grant permission to dereference the protected object or disclose its existence.

**Unresolved owner decisions**

- #629 has drafted the protected identifier-value boundary, including opaque protected-value refs, separate key/service access, masking, audit, retention/deletion/hold and backup/restore controls. #629 owns protected-value and assignment/access-audit retention; #630 owns evidence-payload and verification-decision/history retention. This cross-issue boundary remains provisional pending #627/#629/#630 and security/privacy review.
- #627 must define jurisdiction-specific evidentiary restrictions, authority access and verifier eligibility. #629's new assignment-reference proposal intentionally leaves these rules unresolved.
- #623/#624 must approve the integrated permission, retention and audit model before any implementation. #629's protected-value controls and this issue's evidence/decision controls must converge on one permission/audit model without duplicating data ownership.
- This issue does not choose cryptographic algorithms, key-management products, retention durations or legal bases without the responsible security/privacy and jurisdiction owners.

This is a policy design proposal, not an implementation specification. AC-03.2 remains unverified pending dependency-owner review and resolution of the open policy decisions.

## 7. Domain ownership and reference boundaries

### Domain ownership and reference boundaries

- **#627:** jurisdiction profile, recognised authority, permitted verification channel and verifier-eligibility rule/version.
- **#628:** typed legal-person, legal-arrangement, accounting-entity and capacity/representative claim subjects.
- **#629:** identifier type/version, assignment, protected-value boundary and sensitivity/uniqueness/validation rules.
- **#630:** claim, evidence-document and verification-decision records, provenance and lifecycle.
- **#623:** canonical accounting-entity identity and Books-ledger ownership; a verification decision does not assign a ledger.
- **#632:** existing party-ID and module consumer preservation; evidence/identity links do not merge book-local profiles.

## 8. Current Core source boundary

### Current source references

The existing Core Evidence Vault is a book-scoped document metadata store. It records category/title/storage/MIME/size/hash/date/uploader/request metadata; it does not create an identity claim or verification decision. The AC-01 source audit and exact blob references are in Evidence / verification.

## 9. Unresolved owner decisions and explicit non-goals

- #627 owns jurisdiction profile versions, recognised authorities, permitted verification channels, verifier-eligibility rules and their validity/supersession. #630 records the exact references actually used; it does not create jurisdiction-specific entries.
- #628 owns typed legal-person, legal-arrangement, accounting-entity and capacity/representative subject references. #630 does not mint substitute subjects.
- #629 owns identifier type/version, assignment references, protected-value storage/access, sensitivity, validation/uniqueness and assignment lifecycle. #630 consumes only opaque assignment/type refs and non-sensitive version context.
- #623 owns canonical accounting-entity identity and Books-ledger ownership. A verification decision does not assign a ledger.
- Security/privacy owners must approve any future evidence-payload access, legal basis, purpose model, retention durations, key management and implementation design.
- No raw identifier values, protected-value refs, evidence payloads, credentials, signed URLs or reusable comparison tokens belong in ordinary claims, decisions, logs, issues or generic audit projections.
- No evidence-payload inspection, sensitive identifier access, claim creation, verification operation, schema/API/runtime implementation, migration, backfill, production-data access or destructive operation is authorised by this document.

## 10. Verification scenarios

The design is to be assessed against synthetic cases only:

1. Customer assertion with no evidence: claim exists; no verification decision or positive reliance.
2. Uploaded document with valid hash but unauthenticated issuer: evidence integrity may be established; authority verification is not.
3. Multiple supporting and contradicting evidence items: preserve the exact evidence set and roles per decision.
4. Identifier claim: legal/accounting/capacity subject remains the claim subject; #629 assignment ref is the typed value/target.
5. Profile or authority supersession: preserve historical exact versions; current reliance is reassessed under explicit validity rules.
6. Expired or revoked source response: retain historical finding; current reliance fails closed as required by the profile.
7. Disputed relationship: open a scoped dispute overlay and suspend affected reliance without rewriting the earlier finding.
8. Claim correction: append a new claim version and decision; do not edit the prior claim or decision.
9. Inaccessible evidence reference: deny without revealing cross-book or cross-tenant existence.
10. Privileged evidence review: purpose-bound, time-limited, attributable and audited; no generic API/log disclosure.

All examples are synthetic and assert no actual registry result, identity, authority or evidence payload.


## 11. Runtime implementation appendix (#1000)

**Implementation owner:** [#1000](https://github.com/chrissherlock/entry/issues/1000), consumed by [#625](https://github.com/chrissherlock/entry/issues/625).

**Status boundary:** This appendix records the runtime implementation contract. The conceptual rules in §§1–10 remain authoritative. The schema installer is explicit and is not invoked by normal ERP database startup. Its presence in source does not authorise a production migration, evidence operation, legacy import, owner assignment or destructive action. Only synthetic fixtures are used for verification.

### 11.1 ERP system scope and schema objects

The runtime is stored in the ERP database for one Bookkeeping System. **ensureIdentityVerificationSchemaV1(db, { systemRef })** verifies the exact **erp_metadata.erp_guid**, installs schema version 1 in one transaction and rejects a partial/unknown installation rather than repairing it. It is intentionally not called by **openErpDatabase()**.

| Object | Runtime responsibility and invariant |
|---|---|
| **erp_identity_claims** | Stable claim identity and controlled current-version pointer, scoped by the exact ERP system. |
| **erp_identity_claim_versions** | Append-only typed subject, predicate/version, value-kind/reference/version, origin, asserting actor, assertion/recorded times and correction link. |
| **erp_identity_evidence_documents** | Separate evidence metadata and acquisition provenance. Stores opaque source-record, authority and channel references, actors, event/recorded times and optional digest metadata; no payload, URI or credential. |
| **erp_identity_claim_evidence_links** | Immutable association of one evidence record and role/version to one exact claim version. |
| **erp_identity_verification_decisions** | Immutable finding and assessment, exact #627 context, verifier eligibility, rationale and effective interval. |
| **erp_identity_decision_evidence** | The exact immutable evidence/role set considered by one decision; composite foreign keys enforce same-system, same-claim-version associations. |
| **erp_identity_lifecycle_events** | Append-only withdrawal, invalidation, dispute, revocation, expiry and supersession overlays, purpose-scoped with separate effective/recorded times. |
| **erp_identity_current_decisions** | Controlled current-decision projection; it advances only to a decision that explicitly supersedes the prior pointer. |
| **erp_identity_idempotency** | Immutable request digest/result reference; repeated identical requests return the original result, while key reuse with a different operation or payload is rejected. |
| **erp_identity_schema_migrations** | Immutable migration version/name/time register. |

Claim versions, evidence documents, evidence associations, decisions, decision evidence, lifecycle events, idempotency records and migration history reject update/delete. The claim and current-decision pointers are projections with guarded, monotonic transitions. All writes and the ERP audit record use the same SQLite transaction; audit failure rolls back the mutation and idempotency record.

### 11.2 Typed claim and dependency interfaces

The service exposes **createClaim** and **correctClaim**. A claim version contains exactly one #628 subject kind/reference, a #630 predicate reference/version, a typed value kind/reference/version, origin, asserting principal, assertion time and reason code. Correction appends the next version and advances the current pointer; the prior version remains immutable.

Before a claim is persisted, the service requires exact resolver results for:
- **resolveSubject({ systemRef, subjectKind, subjectRef, effectiveAt })** — #628 subject identity and validity;
- **resolveClaimPredicate({ systemRef, predicateRef, predicateVersion, subjectKind, valueKind, effectiveAt })** — permitted subject/value kinds and predicate version;
- for a **HAS_REGISTRATION_IDENTIFIER**-style predicate, **resolveIdentifierAssignment** and **resolveIdentifierType** — exact #629 opaque assignment/type/version.

Every resolver result must affirm the exact requested system and reference/version and must not be inactive or outside its effective interval. Missing adapters fail closed. This runtime does not create #627 catalogue entries, #628 subject IDs or #629 identifier assignments/types.

The claim value is a typed, non-payload value/reference. REFERENCE values must be namespaced opaque references. BOOLEAN, DATE or ENUM values are accepted only when the authoritative predicate resolver explicitly classifies storage as NON_SENSITIVE_INLINE. Raw protected identifier values, protected-value references and reusable comparison tokens are not accepted in the claim projection.

### 11.3 Evidence acquisition and exact association

**registerEvidence** records the evidence kind, opaque source-record reference, optional exact source authority/channel references, acquisition method, acquiring principal, distinct submitter principal, source/acquisition timestamps, optional source validity interval and optional SHA-256/SHA-512 digest. Independent portal/API retrieval and direct authority confirmation require the exact #627 authority and permitted channel resolvers. The service does not fetch sources or inspect payloads.

**linkEvidence** associates an evidence reference and role/version with one exact claim version. Supported role references are SUPPORTS, CONTRADICTS, CONTEXTUAL and SUPERSEDED. A hash remains an integrity datum only. The decision must explicitly name its evidence set; the service rejects unlinked, duplicate, wrong-system, wrong-claim, invalidated or out-of-interval evidence.

### 11.4 Decision creation and verifier eligibility

**createVerificationDecision** requires a non-empty exact evidence set, a finding (SUPPORTED, NOT_SUPPORTED or INCONCLUSIVE), an assessment method (DOCUMENT_REVIEW or INDEPENDENT_AUTHORITY_CONFIRMATION), exact #627 profile/authority/channel/verifier-rule references and versions, an attributable verifier and an effective interval. Assurance is derived from the method; it is not a caller-controlled status.

The service re-resolves each #627 reference at the decision effective time. Verifier eligibility is a separate authoritative result; an application role or generic administrator permission is not verifier qualification. Where the exact rule requires maker/verifier separation, the service rejects a shared principal. A SUPPORTED finding requires supporting evidence and rejects an unresolved contradicting evidence association. The decision and exact evidence set are immutable; a later decision must advance the current pointer by explicitly superseding its predecessor.

### 11.5 Lifecycle and current-reliance resolver

**recordLifecycleEvent** appends target-specific, purpose-scoped events. Claim events support withdrawal, supersession, invalidation and dispute open/resolve; evidence events support invalidation, revocation, expiry and dispute open/resolve; decision events support revocation, expiry, supersession and dispute open/resolve. The event does not rewrite the original finding.

**getCurrentDecision** resolves only the exact claim and decision references. It requires:
1. the decision's claim version to remain the current claim version and the decision to remain the current pointer;
2. a SUPPORTED finding and an effective decision interval at the requested business time;
3. no effective withdrawal, invalidation, supersession, revocation, expiry or unresolved dispute for the requested purpose;
4. source evidence validity at that time;
5. revalidation of the exact #627 profile, authority, channel and verifier-eligibility versions, plus #628 subject and #629 identifier references where applicable; and
6. a non-empty exact evidence set.

Any missing, stale, inaccessible, conflicting, disputed or out-of-interval reference fails closed. The resolver returns opaque references and minimised non-sensitive metadata only; it does not enumerate other systems or reveal inaccessible-record existence.

### 11.6 #625 internal resolver contract

**resolveForAccountingEntity({ claimRef, verificationDecisionRef, accountingEntityRef, effectiveAt, actorPrincipalRef, actor })** is the narrow internal adapter for #625. It resolves the exact current supported decision for purpose **LEGAL_ENTITY_OWNER_ASSIGNMENT**, requires a legal-person or legal-arrangement subject, and returns the exact claim/decision/entity references, a basis-relationship object containing the #627/#628/#629 references and effective interval, and the decision's exact evidence refs. The caller must bind this result to the persisted #625 proposal and independently approved maker/checker workflow; a verification decision alone does not assign a ledger or authorise an owner change.

The adapter requires an authenticated, active principal with **identity.verification.resolve** and the exact tenant ERP identity. #625 integration must pass the authenticated checker context to the adapter. There is no public generic claim/evidence search endpoint.

### 11.7 Access, audit, retention and failure behavior

Write operations require explicit **identity.claim.create**, **identity.claim.correct**, **identity.evidence.register**, **identity.evidence.link**, **identity.verification.decide** or **identity.lifecycle.manage** capabilities. Resolution requires **identity.verification.resolve**. Disabled, generic Admin, wrong-tenant and insufficient-capability actors are denied. Evidence payload and protected-value access are not implemented.

Audit records contain opaque refs, controlled codes, actors, purposes and timestamps only. Free-text reasons are bounded and reject obvious identifier/credential/URL/path material. No raw source response, payload, protected value, storage URI or credential is persisted.

No universal retention duration is selected. This implementation does not delete evidence/claim/decision history and does not add payload storage. Any future retention, legal-hold, deletion, key-management or payload-access mechanism requires a separately accepted security/privacy contract and implementation scope. Backup/restore must preserve the ERP database transactionally; a missing or inconsistent schema/current pointer is an error, not a reason to reconstruct history heuristically.

**Failure behavior:** missing owning resolver → IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE; wrong-system or mismatched reference → IDENTITY_REFERENCE_NOT_ACCEPTABLE; stale claim/decision → IDENTITY_CLAIM_VERSION_STALE / IDENTITY_DECISION_NOT_CURRENT; unsupported finding → IDENTITY_DECISION_NOT_SUPPORTED; invalid/disputed lifecycle → IDENTITY_DECISION_NOT_RELIABLE / IDENTITY_DECISION_DISPUTED; access failure → IDENTITY_GOVERNANCE_ACCESS_DENIED. #625 must preserve its fail-closed response and must not infer a positive result from an opaque caller-supplied reference.

### 11.8 Verification and explicit limitations

Column-level schema definitions are maintained in **devdocs/architecture/identity-claims-evidence-verification-data-dictionary.md**. Synthetic integration coverage is maintained in **test/integration/catalog/erp-identity-verification.test.js**. It covers system binding and explicit migration, typed subjects/predicates, correction immutability, evidence provenance/association, independent verifier eligibility, exact evidence binding, current-decision resolution, disputes/revocation, #625 basis output, access denial, idempotency and audit-failure rollback.

The #627 profile/authority/channel/verifier catalogue and #629 identifier assignment/type runtime are owning dependencies, not implemented or fabricated here. Until their authoritative adapters are connected, the relevant claim and decision operations remain unavailable. No production migration, source retrieval, evidence-payload access, raw protected-value access, legacy promotion, backfill or real ledger-owner assignment is part of #1000.
