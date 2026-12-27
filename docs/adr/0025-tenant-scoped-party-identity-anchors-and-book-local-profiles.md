# ADR-0025: Tenant-Scoped Party Identity Anchors and Book-Local Profiles

- **Status:** Accepted — architecture only; not implemented. #631 approved the decision and #628 explicitly accepted the identity architecture and six safeguards on 2026-12-27.
- **Date:** 2026-12-27
- **Tracks:** [Issue #631](https://github.com/chrissherlock/entry/issues/631)
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0002](0002-accounting-entity-and-ledger-boundaries.md), [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0008](0008-cross-module-domain-ownership-matrix.md)
- **Related:** [#628 — Separate legal-entity identity from the book-scoped Universal Party Master](https://github.com/chrissherlock/entry/issues/628); [#633 — Cross-book party identity discovery, disclosure and access policy](https://github.com/chrissherlock/entry/issues/633); [#634 — Governed party identity relationship lifecycle](https://github.com/chrissherlock/entry/issues/634); [#635 — Server-side book authorization](https://github.com/chrissherlock/entry/issues/635); [#623](https://github.com/chrissherlock/entry/issues/623); [#627](https://github.com/chrissherlock/entry/issues/627); [#629](https://github.com/chrissherlock/entry/issues/629); [#630](https://github.com/chrissherlock/entry/issues/630)

## Context

Core's current party records are book-local. A party profile carries operational and commercial information used inside its book: party identifiers, roles, contact and payment details, evidence associations and references from business records. Recasting those records as a single ERP-wide party master would collapse an important privacy and data-ownership boundary. It could disclose counterparties, contacts, payment rails, identifiers or evidence across books and could disturb historical references.

Keeping every book-local party permanently unrelated is also insufficient. The same person or organisation may legitimately participate in more than one book, and a tenant may need governed identity provenance across those profiles. The architecture therefore needs to represent a shared identity relationship without turning that relationship into a shared profile or an access grant.

The decision is cross-cutting. It affects Core party ownership, tenant identity, relationship lifecycle, disclosure controls, evidence and legal-capacity boundaries, audit history and future schema/API design. The design was developed through #631 and its direct design children #633 and #634. #633 accepted the sibling interface with #634; #634's lifecycle contract was explicitly accepted by #631 and closed. On 2026-12-27, #631 explicitly approved the architecture and safeguards in its [decision record](https://github.com/chrissherlock/entry/issues/631#issuecomment-8106787086), and #628 explicitly accepted that identity architecture and its six safeguards in [parent acceptance comment 8107031947](https://github.com/chrissherlock/entry/issues/628#issuecomment-8107031947). The ADR is therefore Accepted as an architecture decision. #628's broader legal-entity/party boundary remains open for integration with #627/#623; that wider work does not leave this specific identity architecture decision Proposed.

This ADR records the approved identity architecture. It does not settle policy parameters owned by #633 or legal-entity, identifier and evidence domains owned by #623, #627, #629 and #630.

## Decision

### 1. Separate the tenant identity subject from every book-local party profile

Entry adopts three distinct concepts:

1. **Tenant identity subject:** A minimal, tenant-bounded identity/provenance anchor used to represent a governed identity assertion across local profiles. It is not a global directory, contact record, shared party profile, membership principal, legal entity, permission or source of authority.
2. **Book-local party profile:** The existing Core party record remains owned by exactly one Core book. Its `party_id`, `book_id`, commercial attributes, contacts, payment rails, roles, evidence associations and operational references remain local to that book.
3. **Governed identity relationship:** A separately attributable and reviewable assertion connecting a local profile to a tenant identity subject. It is not implicit in matching values and does not itself authorise disclosure.

The identity subject namespace is confined to one ERP tenant. There is no cross-tenant identity matching, lookup or relationship.

### 2. Preserve local profiles and historical references

- Do not aggregate local party data into the identity subject.
- Do not merge or rewrite book-local party profiles merely because they are believed to represent the same person or organisation.
- Preserve existing party IDs, book ownership, transaction references, payment-rail references, evidence associations and audit history.
- Each profile may have zero or one active identity-subject relationship at a time.
- One identity subject may relate to multiple local profiles, including multiple profiles in the same book where distinct operational relationships or capacities justify them.
- An unlinked profile remains a valid, usable book-local party. Lack of a cross-book identity relationship must not impair ordinary same-book activity.

### 3. Identity matching is candidate generation, not proof or authority

- Name, identifier or other matching produces a candidate only. It must not silently create or activate a relationship.
- A relationship requires relevant evidence, attributable review and independent approval under the separately governed authority model.
- A match, subject identifier, approved relationship or shared identity does not prove legal capacity, representative authority, ledger ownership or any other legal conclusion.
- Commercial party roles remain distinct from legal-person, legal-entity, legal-arrangement and jurisdiction-specific capacity models.

### 4. Relationship lifecycle is governed and non-destructive

The lifecycle contract is owned by #634 and accepted by #631. Its key invariants are:

- Proposal and review are distinct from an active relationship. Only an independently authorised approval can activate a link.
- Link, unlink, merge, split, supersession, alias and correction are distinct operations with attributable decisions and immutable history.
- Merge means governed identity-subject supersession; it does not consolidate or delete local party profiles.
- Unlink, split, false-positive correction, subject reassignment and reinstatement use compensating events. Historical decisions remain reconstructable.
- Disputes or invalidated evidence suspend reliance on affected relationships and disclosure grants as defined by the lifecycle/grant interface; they do not automatically disable valid same-book party activity.
- Concurrency, idempotency and recovery controls must prevent competing or retried decisions from silently changing relationship state.

The complete lifecycle state machine, operation semantics, evidence/reviewer controls, provenance, effective dating, correction, concurrency and regression contract are maintained in [#634](https://github.com/chrissherlock/entry/issues/634), not duplicated here.

### 5. Identity relationships never grant cross-book access

- Cross-book discovery and disclosure are default-deny.
- A tenant identity subject or relationship must not create a global directory, unrestricted search, browse, autocomplete, count, duplicate scan or existence oracle.
- Any future discovery or disclosure requires a separate, explicit, narrow, purpose-bound and revocable grant, bound to the relevant source and recipient books, subject, operations and permitted claims/resources.
- Discovery output must not reveal source-book identifiers or local profile data by default. A discovery match is not proof of identity and does not create a relationship.
- Grant permissions are distinct for discovery, claim disclosure, verification-attestation disclosure and evidence operations.
- Grants do not transfer, widen or reactivate because of link approval, merge or supersession. Unlink, split, correction, dispute or evidence invalidation suspends affected grants pending a fresh explicit decision.
- Denials must not disclose whether an inaccessible subject or profile exists.
- Exact-book server-side authorisation is a prerequisite for all book-owned party and evidence operations. The accepted server-side boundary is tracked in #635.

The discovery, disclosure and grant-policy contract is owned by #633. Its architecture is accepted in principle, but reserved policy parameters remain unresolved and are not approved by this ADR.

### 6. Preserve domain ownership

This ADR does not absorb neighbouring domain decisions:

- **#623 and #627:** legal-entity identity, ledger ownership, legal arrangements, jurisdiction-specific legal forms and capacity/representative relationships.
- **#629:** registration-identifier sensitivity, storage and verification policy.
- **#630:** evidence provenance, verification and assurance policy.
- **#633:** cross-book discovery/disclosure, grant scope, purpose, expiry, revocation, consent/legal basis and exceptional disclosure policy.
- **#628:** overarching legal-entity versus book-scoped Universal Party Master boundary; it has explicitly accepted this ADR's identity-anchor/book-local-profile architecture, while its broader legal-entity integration remains in progress.

Commercial roles must not be used as substitutes for these legal or authority domains.

### 7. Explicitly unresolved policy decisions

The architecture does not invent or settle:

- the approved disclosure-purpose catalogue;
- numeric maximum grant lifetime and renewal interval;
- exact disclosure-authority role/capability catalogue;
- consent and legal-basis rules by subject and claim class;
- claim allowlists and verification freshness by jurisdiction;
- retention periods and exceptional evidence/legal-capacity disclosure;
- detailed retention/effective-time rules where the responsible domain owner has not decided them.

These decisions remain with #633 and the relevant domain owners. They must be resolved and documented before the corresponding cross-book capabilities are implemented.

### 8. Implementation authority is separate

This ADR approves an architecture only. It does not authorise source implementation, schema changes, migrations, identity matching, linking or merging real records, cross-book search, disclosure endpoints, grant issuance, permission expansion or production data operations. Such work requires separately scoped issues, acceptance criteria, verification and explicit implementation authorisation.

## Consequences

### Positive

- Book-local party privacy and ownership remain intact while governed cross-book identity provenance becomes representable.
- Existing party identifiers and historical business references remain stable.
- Multiple commercial relationships and capacities can be represented without conflating commercial roles with legal identity or authority.
- Identity matching cannot silently create links or grant access.
- Cross-book disclosure remains an independent, revocable security decision rather than a side effect of identity equality.
- Corrections and supersession preserve historical decisions and business records.

### Trade-offs and limitations

- A separate identity subject and relationship lifecycle add domain concepts and governance work compared with a single shared party table.
- Cross-book discovery is intentionally unavailable by default; useful discovery requires the separately governed #633 grant policy and implementation.
- Evidence, reviewer authority, legal capacity, identifier assurance and retention depend on other domain owners and cannot be inferred from this ADR.
- The accepted design is not implemented. Existing Core records remain book-local, and no schema or runtime capability is implied.
- #628's broader legal-entity/party integration with #627/#623 remains in progress. The specific identity architecture in this ADR has been accepted by #631 and #628; any later change to that architecture requires a superseding ADR rather than silently rewriting this decision.

## References

- [#631 — Approved architecture decision comment](https://github.com/chrissherlock/entry/issues/631#issuecomment-8106787086)
- [#633 — Cross-book discovery, disclosure and access policy](https://github.com/chrissherlock/entry/issues/633)
- [#634 — Governed identity relationship lifecycle](https://github.com/chrissherlock/entry/issues/634)
- [#635 — Server-side book authorization](https://github.com/chrissherlock/entry/issues/635)
- [#628 — Legal-entity identity and book-scoped Universal Party Master boundary](https://github.com/chrissherlock/entry/issues/628) — identity architecture accepted 2026-12-27.
