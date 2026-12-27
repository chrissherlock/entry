# Canonical legal-entity registry and Books-ledger ownership schema

**Status:** Implementation in progress under [#624](https://github.com/chrissherlock/entry/issues/624). The schema migration is additive and non-populating. It does not assign an existing Bookkeeping System or ledger to an accounting entity.

**Owner:** #624 owns this ERP-database schema and migration. #623 owns the domain contract; #627–#630 own jurisdiction, subject, identifier and evidence semantics; #625 owns governed administration and assignment operations; #626 owns legacy inventory and compatibility constraints.

## 1. Storage boundary

The schema is installed in the ERP database owned by one Bookkeeping System. It stores the canonical accounting-entity registry, legal-basis references, lifecycle/lineage records and the system-level accounting-entity owner binding.

The Bookkeeping System has one owner binding. Every Books ledger in that system inherits the same owner. There is deliberately no ledger-level owner table, independent ledger assignment, or per-ledger ownership history. This preserves ADR-0002 and the accepted #623 rule that a system cannot mix accounting-entity owners.

A newly migrated or upgraded database remains unassigned until a separately authorised #625 workflow establishes a verified owner. The migration never derives an owner from ERP GUID, system slug, display name, default, Books ledger ID, Core party ID, caller context or legacy entity ID.

## 2. Schema objects

| Object | Purpose and invariants |
|---|---|
| accounting_entities | Canonical records with opaque database-generated ae_ references. The reference is the immutable identity; no legal name, jurisdiction, identifier or tenant value is embedded in it. Update/delete triggers prohibit identity mutation or reuse. |
| accounting_entity_basis_relationships | Append-only, effective-dated typed relationships from an accounting entity to a legal person or legal arrangement. Stores exact #627 profile/legal-form/authority/channel/verifier references and versions, #629 identifier-assignment/type references, and #630 claim/decision references. |
| accounting_entity_basis_evidence_refs | Opaque #630 evidence-document and evidence-role references associated with a legal-basis relationship. It stores no evidence payload, storage URI or credential. |
| accounting_entity_lifecycle_events | Append-only, independently approved archive/reactivation/supersession events with effective and recorded times, actor, approver, reason and optional claim/decision references. |
| accounting_entity_lineage | Append-only predecessor-to-successor relationships. Both endpoints are canonical accounting entities; self-links and cycles are rejected. A lineage link does not itself transfer ownership or prove legal continuity. |
| bookkeeping_system_owner_history | Append-only assignment/revocation events with effective/recorded times, distinct maker/checker principals, reason, claim/verification-decision references and optional supersession link. Assignment requires a matching effective legal-basis relationship. |
| bookkeeping_system_accounting_entity | Optional singleton current-owner projection (id = 1) for this Bookkeeping System. It is written only with a matching approved history event; updates require the next version and a superseding event; deletion requires a matching revocation event. |
| bookkeeping_system_accounting_entity_owner | Read-only view of the singleton system owner. Ledger consumers resolve the same system owner; they do not select an independent owner. |
| erp_legal_entity_schema_migrations | Versioned migration register for this additive schema package. |

## 2A. Relationship diagram

```mermaid
erDiagram
  ACCOUNTING_ENTITIES ||--o{ ACCOUNTING_ENTITY_BASIS_RELATIONSHIPS : supports
  ACCOUNTING_ENTITY_BASIS_RELATIONSHIPS ||--o{ ACCOUNTING_ENTITY_BASIS_EVIDENCE_REFS : cites
  ACCOUNTING_ENTITIES ||--o{ ACCOUNTING_ENTITY_LIFECYCLE_EVENTS : lifecycle
  ACCOUNTING_ENTITIES ||--o{ ACCOUNTING_ENTITY_LINEAGE : predecessor
  ACCOUNTING_ENTITIES ||--o{ ACCOUNTING_ENTITY_LINEAGE : successor
  ACCOUNTING_ENTITIES ||--o{ BOOKKEEPING_SYSTEM_OWNER_HISTORY : assigned_owner
  BOOKKEEPING_SYSTEM_OWNER_HISTORY ||--o| BOOKKEEPING_SYSTEM_ACCOUNTING_ENTITY : current_projection
```

## 2B. Key data dictionary

| Table / column | Meaning and constraint |
|---|---|
| accounting_entities.accounting_entity_ref | Database-generated opaque ae_ reference; primary key; immutable and never reused. |
| accounting_entities.created_at | UTC recorded creation time; the entity row carries no mutable legal name or inferred identity attributes. |
| accounting_entity_basis_relationships.subject_kind / subject_ref | Typed legal-person or legal-arrangement endpoint; never a bare party ID or tenant/system/ledger ID. |
| accounting_entity_basis_relationships.jurisdiction_profile_ref / profile_version | Exact #627 jurisdiction profile and immutable version. |
| accounting_entity_basis_relationships.legal_form_ref / legal_form_version | Profile-qualified legal-form reference and immutable version. |
| accounting_entity_basis_relationships.authority_ref / authority_version | Exact issuing/competent authority and version. |
| accounting_entity_basis_relationships.verification_channel_ref / channel_version | Permitted source channel and version. |
| accounting_entity_basis_relationships.verifier_eligibility_rule_ref / rule_version | Applicable verifier-eligibility rule and version. |
| accounting_entity_basis_relationships.identifier_assignment_ref / identifier_type_ref / identifier_type_version | Optional all-or-none opaque #629 references; no raw or protected value. |
| accounting_entity_basis_relationships.claim_ref / claim_version / verification_decision_ref | Exact #630 claim version and decision used for the legal-basis assertion. |
| accounting_entity_basis_relationships.valid_from / valid_to / recorded_at | Legal-effective interval and separate UTC system-recorded time. |
| accounting_entity_basis_relationships.actor_principal_ref / reason / supersedes_relationship_ref | Attributable append-only assertion and correction chain. |
| accounting_entity_basis_evidence_refs.evidence_document_ref / evidence_role_ref / evidence_role_version | Opaque #630 evidence and role references; no payload or storage locator. |
| accounting_entity_lifecycle_events.event_type / effective_at / recorded_at | Append-only archive, reactivation or supersession event with separate effective and recorded times. |
| accounting_entity_lineage.predecessor_accounting_entity_ref / successor_accounting_entity_ref | Typed internal entity-to-entity lineage endpoints; cycle-checked and non-transferable by implication. |
| bookkeeping_system_owner_history.event_type / accounting_entity_ref | Assignment, correction or revocation in the single Bookkeeping System owner event chain. |
| bookkeeping_system_owner_history.actor_principal_ref / approver_principal_ref | Distinct maker/checker references; self-approval is rejected. |
| bookkeeping_system_owner_history.claim_ref / verification_decision_ref | Exact evidence-backed claim and decision required for assignment. |
| bookkeeping_system_owner_history.supersedes_event_ref / effective_at / recorded_at | Single chronological event chain with append-only correction and distinct business/system time. |
| bookkeeping_system_accounting_entity.version / owner_event_ref | Singleton current projection, guarded by a matching event and optimistic version increment. |

Local foreign keys enforce relationships among registry/history rows. References owned by #627–#630 are deliberately stored as typed opaque references rather than duplicated as local tables; #625 must resolve and revalidate them through their owning contracts before any assignment.

## 3. Sensitive-data and domain boundaries

The registry stores references, not the records owned by other domains:

- #627 owns jurisdiction profiles, legal-form classifications, authority, channel and verifier-eligibility catalogues. Each reference is paired with its immutable version.
- #628 owns the typed subject boundary. The schema distinguishes LEGAL_PERSON and LEGAL_ARRANGEMENT endpoints and does not elevate a book-local party profile into a canonical entity.
- #629 owns identifier types, assignments, protected values, normalisation and uniqueness. The schema stores only identifier_assignment_ref, identifier_type_ref and its version. It does not store raw values, protected-value references or reusable comparison tokens.
- #630 owns claims, evidence, verification decisions and their history. The schema stores claim/decision and evidence-document references only; it does not store evidence payloads or storage locations.
- Capacity, representative, participant and book-local profile relationships remain with their owning contracts. They do not independently select the Books owner.

The database schema can prove that required references are present and that their recorded versions are preserved. The #625 service must still resolve the referenced records and verify that the decision is current, permitted for the purpose and effective at the requested business time before assignment.

## 4. Temporal history and ownership enforcement

Legal-effective time and system-recorded time are stored separately. Corrections append a new row linked to the prior row; historical rows are never updated or deleted.

An ownership assignment records the canonical entity, exact claim and verification decision, effective time, recorded time, actor, independent approver and reason. The schema rejects self-approval, missing matching legal-basis references, duplicate unsuperseded events at the same effective instant, direct current-owner changes without a superseding event, and owner removal without a revocation event.

The singleton current-owner row is versioned. A writer must update from the version it read and supply the next version plus a matching superseding event. SQLite's write transaction serialises competing writers; a stale version or mismatched event fails closed. The #625 service must use a transaction for the history event and current-owner projection together and must revalidate authority and evidence in that transaction.

No schema-level operation changes a Books ledger or journal. #625 must prohibit ordinary reassignment once posted history exists and use the accepted correction/compensating-record path for exceptional cases.

## 5. Migration and recovery

Migration v1 creates the registry/history tables, indexes, views and integrity triggers in one BEGIN IMMEDIATE transaction. It writes the version marker only after the complete schema is installed and verified.

- Fresh and supported upgraded ERP databases converge on the same schema.
- Existing erp_metadata, settings, sessions and grant records are not rewritten.
- No entity or owner row is inserted by migration; the new tables begin empty.
- A partial or unknown migration state fails closed. The migrator does not guess which DDL ran or silently repair a partial schema.
- Any failure before commit rolls back the tables, indexes, view, triggers and marker created by that attempt.
- Migration tests use disposable SQLite databases and synthetic values only.

A real ERP/Catalog migration, ledger assignment, production-data inspection, backfill or destructive operation is not part of #624 and remains separately unauthorised.

## 6. Verification

The focused regression suite is test/integration/catalog/erp-legal-entity-registry-schema.test.js. It covers additive/idempotent migration, preservation of existing metadata/grants, empty initial state, opaque IDs, append-only entity/basis/evidence/history/lineage records, typed references without protected payload fields, one system-level owner, independent approval, owner-event matching, lineage-cycle rejection and transactional rollback.

Implementation and verification status is maintained in [#624](https://github.com/chrissherlock/entry/issues/624). Authored tests are not treated as executed evidence; the issue is not complete until exact-head CI and the required migration/schema verification pass.
