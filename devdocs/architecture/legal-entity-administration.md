# Legal-Entity Administration Contract

**Status:** `#625` implementation contract. Accepted identity semantics remain owned by `#623` and `#627`–`#630`.
**Owner:** `#625` — governed legal-entity and Books-ledger assignment administration.
**Updated:** 2026-12-27.

## 1. Ownership boundaries

- `accounting_entities`, legal-basis relationships, lifecycle/lineage records, and the singleton Bookkeeping System owner projection remain owned by `#624`.
- `#625` owns only the administration workflow and its adjunct append-only records. It does not change `#624` canonical entity identity or owner projection schema.
- Descriptive metadata is non-identity operator metadata: `display_label` and `description`. It is not a legal name, trading name, identifier, claim, evidence, or verification decision.
- Legal identity, legal form, authority, capacity, identifier rules, and verification semantics remain owned by `#623` and `#627`–`#630`.
- All Books ledgers in the Bookkeeping System inherit one owner from the `#624` singleton projection. `#625` creates no per-ledger owner relation or history.

## 2. Additive `#625` administration schema

The `legal-entity-admin-v1` migration adds:

- `accounting_entity_descriptive_metadata`: append-only, versioned label and description events with actor, reason, and supersession reference. A current view returns the unsuperseded event.
- `bookkeeping_system_owner_proposals`: immutable maker-authored proposal containing the target entity, expected owner version, effective time, exact opaque claim/decision references, reason, and request ID.
- `bookkeeping_system_owner_proposal_decisions`: one immutable independent checker decision per proposal. A database trigger rejects maker and checker identity equality.
- `accounting_entity_lifecycle_proposals` and `accounting_entity_lifecycle_proposal_decisions`: immutable maker/checker workflows for `ARCHIVED`, `REACTIVATED`, and `SUPERSEDED` transitions. Supersession appends a typed predecessor/successor lineage relationship.
- Archiving or superseding the current owner appends a `REVOCATION` owner-history event and removes the singleton projection in the same transaction. A later assignment must extend that chain and keep monotonic versions.
- `legacy_ownership_review_records`: append-only, immutable legacy review dispositions recorded under `#626` mapping constraints.

The migration is additive and non-populating. It does not create entities, ownership events, proposals, or metadata for existing records. It refuses unknown or partial migration history instead of repairing it automatically.

## 3. Authority and separation of duties

The API and service layer require an active tenant human principal, an exact ERP system identity match, an operational-duty session, and the required permission:

| Operation | Permission | Predefined role |
|---|---|---|
| Read entity metadata, proposals, and legacy reviews | `legal_entity.view` | Owner, Controller |
| Create entity / update descriptive metadata | `legal_entity.manage` | Owner |
| Propose system-level ownership or lifecycle change | `legal_entity.owner.propose` | Owner |
| Approve or reject a proposal / record legacy review | `legal_entity.owner.approve` | Controller |
| Resolve `#1000` current verification decision | `identity.verification.resolve` | Explicit grant |

Admin role and Admin Duty are rejected by the route guard. A general ERP administrator flag, book membership, or service principal does not grant governance permissions. Maker and checker must be distinct human principals. The proposal binds the exact entity, expected owner version, claim reference, and verification-decision reference.

## 4. Transaction and audit guarantees

Entity creation, metadata append, proposal creation, checker decision, legacy review, owner-history append, and projection updates share one ERP SQLite transaction with the ERP audit write. If the audit writer fails, the complete mutation rolls back. Metadata, proposals, decisions, and legacy reviews are append-only. Optimistic versions prevent stale metadata updates and stale owner proposals.

## 5. Claim and verification resolution

The accepted `#630` document is a design contract, not a runtime implementation. The Core Evidence Vault stores book-scoped document metadata, not system-scoped identity claims or decisions.

Ownership approval requires a resolver that confirms the exact claim and decision references are current and `SUPPORTED`, returning verified `#627`/`#628` basis and evidence references. The service checks that returned entity, claim, and decision references match the immutable proposal. If the resolver is absent or returns an incomplete or unsupported result, approval fails closed and writes no history or projection row.

The tenant ERP store wires `resolveIdentityVerification` lazily to the child `#1000` runtime without auto-installing the optional `#1000` schema. If the optional schema or owning `#627`/`#629` adapters are absent, approval fails closed with `VERIFICATION_RUNTIME_UNAVAILABLE` or `IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE`. No claim, evidence, or decision record is fabricated from Core document metadata, caller-supplied values, or a hash.

## 6. Posted-history and future-effective boundaries

An ordinary owner change is not allowed after posted accounting history. The ERP store checks for any journal entry in the system Books database across all ledgers. Voided entries still count as posted history. If the Books database or query is unavailable, approval fails closed.

Correcting an existing owner after postings requires a separately accepted exceptional-correction authority. Archiving or superseding the current owner also requires a definitive no-posted-history result before revocation. A future-effective proposal may be recorded, but it cannot update the current-owner projection before its effective time. Effective-time activation remains a separately tracked integration requirement.

## 7. Legacy ownership review workflow

Authorized reviewers with `legal_entity.owner.approve` record append-only legacy review decisions in `legacy_ownership_review_records` under `#626` mapping constraints. Unassigned, conflicting, ambiguous, duplicate-looking, missing-evidence, and rejected legacy scopes must fail closed and cannot be marked `READY_FOR_OWNER_PROPOSAL`. Placeholder values such as `default` or the system GUID are rejected.

Marking a candidate `READY_FOR_OWNER_PROPOSAL` requires an active candidate entity, opaque `claimRef`, `verificationDecisionRef`, and `mappingDecisionRef`, and a live `SUPPORTED` decision from the `#1000` resolver. Recording a legacy review never mutates `bookkeeping_system_owner_history` directly. An approved maker-checker owner proposal is still required to assign system ownership.

## 8. API surface

- `GET /api/v1/legal-entities`
- `POST /api/v1/legal-entities`
- `PATCH /api/v1/legal-entities/:entityRef/metadata` (requires `expectedVersion`)
- `GET /api/v1/legal-entities/owner-proposals`
- `POST /api/v1/legal-entities/owner-proposals`
- `POST /api/v1/legal-entities/owner-proposals/:proposalRef/decision`
- `GET /api/v1/legal-entities/lifecycle-proposals`
- `POST /api/v1/legal-entities/:entityRef/lifecycle-proposals`
- `POST /api/v1/legal-entities/lifecycle-proposals/:proposalRef/decision`
- `GET /api/v1/legal-entities/legacy-reviews`
- `POST /api/v1/legal-entities/legacy-reviews`
- `GET /api/v1/legal-entities/ownership-diagnostics`

Ownership diagnostics report non-sensitive missing, conflicting, expired, future-dated, inactive, and pending-review states using opaque references only. Responses never return protected values, evidence payloads, storage locations, reusable comparison tokens, or raw claim values.

## 9. Authoritative active-ledger owner resolver (`#620` handoff to `#617`)

Modules such as Payroll call `erpStore.resolveAuthoritativeLedgerOwner({ ledgerId, bookkeepingSystemRef, expectedOwnerVersion, now })` to resolve the single canonical `accountingEntityRef` for an active Books ledger. The resolver derives ownership from the Bookkeeping System singleton projection and fails closed for unassigned, conflicting, inactive, expired, future-dated, cross-system, or stale-session states. It never falls back to `default`, tenant GUID, slug, or caller-supplied values.

## 10. Explicit exclusions

No production migration, production-data inspection, real entity assignment, legacy backfill, protected-value access, identifier enablement, journal-history rewrite, or destructive operation is authorised by `#625`.
