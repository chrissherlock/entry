# ERP Tenant Identity Repair Evidence Policy

**Status:** Normative evidence and authority policy; isolated alpha repair-service implementation and mechanism verification are complete. Real-world evidence-source qualification remains deferred until after release; no production repair is enabled or authorised.
**Owner:** ERP / Catalog identity architecture
**Tracking:** [#646 — Verify ERP database tenant identity before opening or updating metadata](https://github.com/chrissherlock/entry/issues/646), under [#642 — Enforce canonical ERP tenant identity integrity across Catalog, ERP metadata and clone/restore](https://github.com/chrissherlock/entry/issues/642).
**Related contract:** [#645 — Define explicit ERP clone, backup and restore identity modes](https://github.com/chrissherlock/entry/issues/645).
**Global security programme:** [Entry application-wide security hardening programme](security-hardening-program.md).
**Architecture decisions:** [ADR-0023 — ERP Tenant Identity Verification and Exceptional Repair](../../docs/adr/0023-erp-tenant-identity-verification-and-exceptional-repair.md); [ADR-0024 — Catalog ERP Identity Repair Operator Interfaces](../../docs/adr/0024-catalog-erp-identity-repair-operator-interfaces.md).
**Operator guidance:** [ERP Tenant Identity Repair Operator Runbook](../../docs/operations/erp-tenant-identity-repair-runbook.md).

> This document defines the evidence and authority policy for exceptional repair of an ERP database's tenant identity, together with the current implementation boundary. The alpha repair service and synthetic-fixture mechanism tests exist, but no qualifying real-world evidence source or production verifier is configured. This does not authorise a production repair.

## 1. Purpose and scope

An ERP database may contain an absent, corrupt or conflicting tenant identity. Replacing that identity is a privileged, security-sensitive operation: assigning the wrong Catalog identity can cause one tenant's data to be treated as another tenant's data.

Ordinary ERP open, provisioning, clone and restore operations MUST NOT repair, adopt or overwrite an existing database identity. This policy applies only to a distinct, explicitly invoked Catalog Admin repair operation, authenticated by a Catalog Administrator session and governed by the separate authority contract in #646.

The server MUST independently establish that the actual database being repaired belongs to the exact intended Catalog tenant. The disputed database field, operator assertion, path or archive metadata is not sufficient proof.

## 2. Normative principles

The terms **MUST**, **MUST NOT**, **SHOULD** and **MAY** are requirements terms.

1. **No implicit repair:** ordinary open, provisioning, clone and restore flows MUST NOT repair or adopt an existing identity.
2. **Explicit authority:** repair MUST be a distinct Catalog Admin operation, authenticated and authorised independently of ordinary ERP access.
3. **Tiered assurance:** a digital signature and external trust anchor are preferred, but are not universally mandatory. Evidence MUST be classified as Level A, B or C under §3.
4. **No false equivalence:** Level B is weaker than Level A and MUST NOT be called cryptographically attested or represented as equivalent assurance.
5. **Exact subject and current contents:** every admissible Level A or B package MUST bind the exact intended Catalog tenant and the actual current ERP database contents. A content hash alone proves content equality to a reference; it does not prove tenant ownership.
6. **Independent corroboration:** Level B MUST use multiple genuinely independent sources. Repeated copies or derivatives of the same untrusted archive, database or operator assertion do not become independent evidence.
7. **Fail closed:** conflicts, gaps, ambiguity, unverifiable source origin, stale content or lifecycle mismatch MUST result in rejection without writable open or mutation.
8. **No resurrection:** only the exact same ACTIVE Catalog tenant and identity generation may be considered. TOMBSTONED, missing, superseded or ambiguous identities are ineligible.
9. **Auditable decision:** every attempt, including rejection, MUST be recorded in the append-only Catalog audit stream with the assurance level, evidence references, limitations, actor, reason and outcome.
10. **Separate production approval:** this policy and its design acceptance do not authorise a live repair, Catalog migration, tombstone reactivation, restore overwrite or other destructive/production data operation.

## 3. Evidence assurance levels

### 3.1 Level A — Independently attested

**Highest assurance; preferred.**

A server-controlled or otherwise independently trusted provenance authority issues a digitally signed attestation. The signing key/trust anchor is held outside the ERP database and evidence artifact. The verifier validates issuer, signature, key identity, validity and applicable revocation/rotation status.

The attestation binds:
- immutable Catalog system record ID;
- canonical ERP GUID;
- non-reusable identity/path generation or equivalent lifecycle epoch;
- tenant lifecycle state at issuance;
- source operation and immutable provenance reference; and
- a cryptographic digest of a transactionally consistent database image, or the head of a complete signed state chain.

The trusted signing process MUST have established tenant identity through a trusted creation or identity-verification boundary. It MUST NOT merely sign an operator's assertion.

### 3.2 Level B — Independently corroborated

**Weaker assurance; conditionally admissible. A digital signature from an external trust anchor is not mandatory.**

The evidence package MUST contain multiple genuinely independent, contemporaneous or historically reliable sources that corroborate the same immutable Catalog system ID and canonical ERP GUID as the original tenant identity, and establish a defensible provenance chain from that identity to the database being repaired.

- At least one source MUST be external to both the disputed ERP database and the evidence archive.
- Each source MUST have a demonstrable origin and integrity appropriate to its nature.
- Sources MUST NOT be copied from, generated by, or merely repeat the same unsigned archive/database/operator assertion.
- The current database contents MUST still be bound to the evidence by a fresh transactionally consistent digest/snapshot or a complete, explainable chain of state changes from a corroborated known-good snapshot.
- The package MUST identify gaps, assumptions, source dependencies and residual uncertainty.

Level B is not cryptographic attestation. The UI, API, audit event and documentation MUST explicitly identify it as weaker assurance.

**Additional Level B controls:**
- Repair MUST require an explicit Catalog Admin acknowledgement that the evidence is weaker.
- A separately recorded elevated approval under the repair policy MUST be required.
- The operator MUST provide a reason and identify the evidence sources.
- The server MUST independently retrieve or validate sources where possible.
- The audit record MUST include source provenance, integrity checks, limitations, conflicts checked, assurance level, acknowledgement and approving actor.
- If independent corroboration cannot establish the intended tenant with defensible confidence, the package is Level C and MUST be rejected.

### 3.3 Level C — Unsubstantiated

**Inadmissible for identity repair.**

Level C includes evidence consisting only of:
- operator assertion or free-form evidence reference;
- disputed/current database `erp_guid` or another database-local token;
- filesystem path, slug, display name, inode, ACL or owner metadata;
- screenshot, email or manually prepared export without independent provenance;
- unsigned manifest or archive hash supplied alongside the same untrusted archive; or
- conflicting, incomplete, unverifiable or materially ambiguous material.

Such material MAY assist investigation but MUST NOT authorise identity repair.

## 4. Mandatory binding and validation rules for Levels A and B

### 4.1 Exact tenant subject

Evidence MUST identify the immutable Catalog system record ID, canonical ERP GUID and applicable identity/path generation or equivalent non-reusable lifecycle epoch. The server independently resolves the intended target from Catalog and requires an exact match.

Mutable slug, display name, path, inode, caller-provided tenant ID and the disputed ERP metadata value are never tenant authority. If older evidence cannot record the immutable system ID or generation, Level B MUST explain and independently corroborate the historical mapping; unresolved ambiguity means rejection.

### 4.2 Actual current database contents

Evidence MUST identify the ERP database instance and bind the actual contents being repaired. Use a transactionally consistent image of the complete relevant ERP database state, including committed SQLite WAL content where applicable, with a documented canonical snapshot/digest format. Alternatively, provide a complete, verifiable chain from a corroborated known-good snapshot to the exact current state.

A stale snapshot, metadata-row-only digest, unexplained change interval or digest not checked against the current database is insufficient. A digest establishes content equality to the referenced snapshot; it does not by itself establish tenant ownership.

### 4.3 Provenance and operation semantics

Record evidence schema/version, source/issuer identity, source creation time, operation, immutable provenance reference, database identity, content digest or state-chain head, and Catalog tenant identity/generation.

Evidence MUST predate the disputed identity failure or be created by a separately trusted/corroborated process that does not rely on the disputed field. `backup_snapshot` may preserve source provenance; `restore_as_new` and `clone_as_new` attest source provenance only and cannot prove that the resulting new target is the source tenant.

### 4.4 Current lifecycle

The verifier MUST prove that the evidence digest matches a fresh consistent read-only snapshot, or that a complete evidenced state chain terminates at that snapshot. The intended Catalog record MUST still be the same ACTIVE tenant and generation. TOMBSTONED, missing, superseded, ambiguous or generation-mismatched targets are ineligible. Repair MUST NOT reactivate or resurrect them.

## 5. Existing evidence assessment

### #645 v3 backup manifest

The v3 manifest records `identitySnapshotVersion`, `sourceErpGuid`, the canonical module identity map, `identityOperation: backup_snapshot`, schema versions and per-entry SHA-256 payload integrity.

These are useful provenance descriptors and tamper-detection inputs. The manifest alone is not Level A and does not establish Level B: its origin and tenant ownership are not independently corroborated, and its payload digest is not necessarily a digest of the exact current live database.

It MAY be one component of a Level B package only when independent external records corroborate its origin and tenant mapping and the current database content is bound to it under §4.2.

### Catalog audit stream

The existing hash-chained Catalog audit stream records events and supports accountability. It is not, by itself, a database-content attestation or independent corroboration of an operator assertion. It may record the evidence references, validation, approval and outcome.

### Current disposition

The current source assessment has not established either:
- a Level A signer/attestation binding the exact current ERP database contents to the immutable Catalog identity and generation; or
- a concrete Level B package of genuinely independent external records corroborating the same tenant identity and a defensible provenance chain to the exact current database contents.

Therefore no qualifying real-world evidence package is currently established. This blocks enabling or performing repair against real ERP databases, but does not block implementation or isolated mechanism testing with synthetic test-only fixtures. Such fixtures must be technically excluded from production trust configuration and cannot establish real tenant ownership.

## 5.5 Clone, restore and legacy compatibility boundary (AC-06)

This section defines the ERP-side identity contract consumed by #645. Clone/restore is not an exceptional repair path: each operation has an explicit identity mode, and the ERP verifier remains the final guard before an ERP database is opened or attached to a tenant context.

### Clone-as-new

- Catalog validates that the source ERP and complete module identity set are ACTIVE and internally consistent.
- Catalog reserves a new immutable target system identity, path generation and fresh ERP/module GUIDs before target ERP initialisation.
- The target ERP database is exclusively created as a new empty file with a one-use creation capability bound to its resolved path and filesystem object.
- The shared attachment boundary passes that capability only for this proven new file. `openErpDatabase()` inserts the fresh target ERP GUID exactly once; it does not copy or adopt the source ERP metadata row.
- Ordinary opens and any later reattachment omit the capability and must verify the stored target GUID against Catalog.
- A missing, reused, modified or non-empty reserved target is rejected; the source identity is never used as a fallback.

### Restore-as-new

- A v3 backup manifest is mandatory and is treated as source provenance/integrity input, not authority to adopt its identity.
- The restore operation reserves a fresh target ERP GUID, generation and module identity map before publication.
- In the private operation-owned staging area, the ERP payload is opened through `openErpDatabase(stagePath, { erpGuid: sourceErpGuid })`. This verifies the embedded source identity before staged transformation; missing, malformed or mismatched identity rejects the restore.
- Only the explicit `restore_as_new` staging transformation may compare-and-swap the staged `erp_metadata.erp_guid` from the verified source GUID to the reserved target GUID. Module references are rebound against the complete source/target module maps.
- The transformed staged ERP database is reopened and verified against the target GUID before any final target publication. The final Catalog context is then opened without a creation capability and verifies the same target GUID again.
- This bounded staging rebind is not repair/adoption of an existing live database: it operates only on the private restore copy, under the explicit restore-as-new operation and immutable plan. The source archive and any existing tenant database are not rewritten.

### Same-tenant disaster recovery / overwrite

- The requested operation must explicitly be `overwrite_same_tenant` and identify an existing target.
- The target ERP identity and every module identity must be ACTIVE in the permanent Catalog identity registry; the target path generation must be the exact ACTIVE generation.
- The source manifest ERP GUID and complete module map must exactly match the target Catalog ERP/module identities before recovery snapshot, context close or target replacement.
- Staging verifies the embedded ERP identity against the target GUID and performs no ERP GUID rebind. After publication, the normal Catalog attachment path verifies the same target GUID.
- The mutation claim serializes overwrite against competing lifecycle/identity operations. A second active owner, tombstoned identity, stale generation or any source/target mismatch is rejected; overwrite never creates a second owner or resurrects an identity.

### Legacy ERP databases and archives without identity

- An existing ERP database without the required `erp_metadata` table/row or with malformed identity is not a new store. Normal open returns the stable `ERP_IDENTITY_MISSING` or `ERP_IDENTITY_MALFORMED` failure and leaves the database unchanged.
- A legacy archive without the required v3 identity manifest is rejected with `BACKUP_IDENTITY_MANIFEST_REQUIRED`; inconsistent source identity or module maps are rejected before target writes.
- No generic compatibility/adoption path is provided. A one-off local/tutorial conversion, if ever needed, must be a separately approved migration with a documented source/target inventory, independent provenance linking the exact database to the intended Catalog tenant, read-only preflight, disposable-copy rehearsal, explicit backup and rollback plan, and post-conversion identity verification. It must not be folded into normal open, clone or restore.
- If defensible provenance is absent, the legacy database remains quarantined/unopened. A path, slug, display name, operator assertion, unsigned manifest or database-local GUID is not sufficient to adopt it.

### Shared call contract and failure semantics returned to #645

The only normal ERP attachment contract is:

`attachErpStoreToContext(ctx, sys, { creationCapability? })` → `openErpDatabase(erpDbPath, { erpGuid: sys.erpGuid, systemSlug: sys.slug, systemName: sys.name, creationCapability })` → `createErpStore(db, { erpGuid: sys.erpGuid, ... })`.

The optional capability is one-use and may be supplied only by a Catalog operation that has exclusively created and reserved a new empty ERP database (system creation or clone-as-new). Restore-as-new does not use it for the copied ERP payload: it verifies and rebinds that payload in private staging, then final attachment uses the ordinary no-capability verification path. Same-tenant overwrite likewise uses the no-capability verification path.

Required failure outcomes:
- `ERP_IDENTITY_MISSING`, `ERP_IDENTITY_MALFORMED`, `ERP_IDENTITY_MISMATCH`, `ERP_IDENTITY_EXPECTED_INVALID` or `ERP_IDENTITY_INSPECTION_FAILED`: reject before writable open/DDL or metadata update; preserve existing database bytes.
- `ERP_NEW_STORE_PROVENANCE_INVALID`: reject invalid/reused/modified creation capability or non-empty reserved target; do not adopt it.
- `BACKUP_IDENTITY_MANIFEST_REQUIRED`, `BACKUP_IDENTITY_MANIFEST_INVALID`, `BACKUP_MODULE_IDENTITY_MAP_INVALID`, `RESTORE_IDENTITY_REFERENCE_MISMATCH`, `RESTORE_ERP_IDENTITY_REBIND_FAILED` or `RESTORE_IDENTITY_MISMATCH`: reject restore before final target publication; preserve source and existing target.
- `RESTORE_TARGET_NOT_ACTIVE`, `RESTORE_TARGET_IDENTITY_MAP_INVALID`, `RESTORE_IDENTITY_REGISTRY_UNAVAILABLE` or stale-generation/fencing failures: reject same-tenant overwrite without a second active owner or tombstone resurrection.
- Any failure after restore publication begins is governed by #645's operation journal, recovery snapshot, generation fencing and verified rollback/manual-repair disposition; it must not fall back to identity repair.

This contract is implemented by the current shared ERP open/attachment boundary and #645 clone/restore implementation. It is not an authorisation for a live restore, overwrite, legacy conversion or Catalog migration.

## 6. Authority, mutation and audit contract

The separately invoked repair operation MUST:
1. authenticate a Catalog Administrator session and independently authorise the repair capability;
2. resolve the intended Catalog target and verify that it is the exact ACTIVE identity/generation;
3. retrieve and validate the evidence package and classify it as Level A, B or C;
4. for Level B, obtain and record explicit weaker-assurance acknowledgement and elevated approval;
5. establish a fresh read-only current-content binding before any writable database open;
6. reject Level C, conflicts, gaps or any failed validation without changing any byte;
7. perform a successful repair transactionally, with before/after identity values and outcome recorded; and
8. append an audit event for every attempt, recording actor identity, reason, evidence references, assurance level, source limitations, validation result, before/after identity values and outcome.

The audit stream is append-only. A successful repair is separately audited. Failed attempts MUST leave the ERP database byte-for-byte unchanged.

### 6.1 Privileged invocation entry point (AC-05.2)

The future mutating entry point is:

`POST /api/v1/catalog/systems/:id/erp-identity/repair`

This route is a dedicated Catalog Admin command, not an ERP-open or initialisation option. It is separate from normal tenant context attachment/opening, system creation/provisioning, clone, restore, startup, health checks and background reconciliation.

**Authentication boundary**
- The route MUST be mounted in the Catalog Admin router and guarded by the Catalog Administrator session boundary (`requireCatalogAuth`).
- It MUST require `req.catalogUser`; anonymous callers, tenant sessions and tenant service tokens are denied.
- It MUST NOT use the inventory-read guard (`requireCatalogInventoryAuth`). The inventory-only `catalog.systems.read` bearer credential MUST NOT authorise repair.
- The `:id` path parameter is the Catalog system record ID. The server resolves the immutable tenant identity and current generation from Catalog. Caller-supplied path, slug, name or ERP GUID MUST NOT select or establish the target.

**Explicit invocation**
- Only an intentional POST by an authenticated Catalog Administrator may request repair.
- The request MUST include an explicit repair intent/confirmation and the reason/evidence references required by AC-05.3.
- A mismatch encountered during ordinary open MUST only fail closed; it MUST NOT invoke, enqueue, retry or offer an automatic repair fallback.
- No GET/status/diagnostic endpoint, startup handler, provisioning path, clone or restore path may trigger the repair command.

**Dedicated service and ordering**
The route delegates to a dedicated repair service/command with a separate input contract. It MUST NOT call the ordinary tenant attachment path or reuse an initialisation helper that writes identity metadata as a side effect.

The service MUST:
1. Resolve the Catalog system record ID and independently confirm the exact ACTIVE tenant and non-reusable generation.
2. Inspect the ERP database read-only and establish a transactionally consistent snapshot of the actual current contents.
3. Validate Level A or fully admissible Level B evidence against that exact content, Catalog identity and generation.
4. Reject Level C, conflicts, stale evidence, lifecycle/generation changes or incomplete verification before any writable ERP open.
5. Acquire the applicable Catalog path/generation mutation fence, then re-check the target and content assumptions before writing.
6. Perform only the narrowly authorised identity repair in a transaction; it MUST NOT alter business data or unrelated metadata.
7. Record the attempt and outcome under the append-only Catalog audit contract.

The detailed actor/reason/evidence/approval fields, audit transaction semantics and rollback proof are specified in AC-05.3–AC-05.5. The internal Catalog-owned service and its isolated mechanism tests are implemented and AC-05.5 is accepted; all 14 repair-specific tests passed with exact-head and post-merge CI. The HTTP route remains a proposed contract and is not implemented; external invocation work is tracked in #903.

**Failure and response boundary**
Authentication failure, inactive or changed target, evidence rejection, source conflict, stale content, generation change or unavailable verification MUST fail closed. A rejected request MUST leave the ERP database byte-for-byte unchanged and MUST NOT create a writable tenant context as a side effect.

Responses MUST use stable, non-disclosing error categories and safe Catalog-local references. They MUST NOT return raw conflicting GUIDs, database paths, evidence contents or secrets to an unauthorised caller. The endpoint is not a general recovery interface for restore journals, tombstones, path claims or unrelated tenant data.

**Current implementation assessment**
Catalog Administrator routes use `requireCatalogAuth`, which requires `req.catalogUser`; the separate inventory guard can accept the narrow `catalog.systems.read` credential and is unsuitable for repair. The dedicated internal repair service is implemented in `src/models/catalog/erp-identity-repair.js` and is invoked through the Catalog model API. It derives the actor from a live Catalog Administrator session, resolves the immutable Catalog target/generation/path server-side, requires a server-side evidence resolver, applies the `erp_identity_repair` mutation fence, performs a narrow ERP identity compare-and-swap, consumes a separately pre-provisioned immutable receipt schema, and links the committed receipt to the append-only Catalog audit stream. It supports receipt-based reconciliation after an interrupted/unknown commit, including a fresh Catalog service instance and expired-fence takeover.

The repair service is **internal-only**: no HTTP repair route or CLI is implemented. The production evidence resolver is not configured, and test-only synthetic issuers/fault injection are rejected outside `NODE_ENV=test`; consequently real-database repair remains disabled and fail-closed. The receipt schema is a separate prerequisite and is neither created nor migrated by the repair service. The `erp_identity_repair` Catalog mutation-claim migration was tested only against disposable Catalog databases. No production repair, live ERP metadata mutation, receipt-schema provisioning or live Catalog migration is claimed or authorised.

### 6.2 Audit event contract and access controls (AC-05.3)

Every repair attempt MUST produce durable, append-only audit evidence, including authentication/authorisation denials, evidence rejection, preflight failure, approval rejection, transactional failure and success. The audit event is an accountability record, not ownership evidence; it MUST NOT upgrade Level C material or substitute for Level A/B validation.

#### Required event fields

The event schema MUST be versioned. Values are captured by the server from authenticated and verified state; the caller cannot choose or overwrite authoritative audit fields.

| Field | Required semantics |
|---|---|
| `event_id`, `event_schema_version`, `event_type` | Unique immutable event identity, schema version and lifecycle stage (requested, denied, rejected, approved, failed, succeeded). Related events share a server-generated `repair_attempt_id`. |
| `occurred_at` | Server-generated UTC timestamp; never trust a client timestamp. |
| `actor` | Immutable Catalog Administrator principal ID and principal type from the authenticated Catalog session. Record a safe session/credential identifier or fingerprint for traceability, never a reusable secret or bearer token. Never accept actor ID, role or session identity from request JSON. |
| `target` | Immutable Catalog system record ID, canonical ERP GUID, non-reusable identity/path generation and lifecycle state resolved by the server at each decision point. |
| `reason` | Mandatory, non-empty operator-supplied reason with bounded length and control-character handling. Treat as untrusted explanatory text; it cannot influence target resolution or evidence validation. |
| `evidence` | Server-resolved immutable evidence references, assurance level (A/B/C), issuer/source identities, content digest or state-chain reference, validation result, provenance dependencies and source limitations. A raw caller string is only a locator hint until independently resolved and verified. |
| `before` | Exact pre-repair identity state observed read-only: stored ERP GUID (including missing/malformed representation), Catalog GUID, system record ID and generation. Preserve invalid states without normalising away the discrepancy. Include the canonical digest/snapshot reference for the inspected database state. |
| `after` | Exact post-operation identity state and resulting database snapshot/digest reference. For rejected/failed attempts, record that no identity change occurred and reference verified unchanged state; do not fabricate a post-state if it could not safely be observed. |
| `approval` | For Level B: approver principal, decision/time, policy/reason, exact evidence package/version and explicit weaker-assurance acknowledgement. For Level A, record that Level B approval was not applicable. |
| `outcome` | Stable result code, stage, validation/transaction result, failure category and whether byte-for-byte non-mutation was verified. Never include secrets or raw evidence contents. |
| `correlation` | Server-generated request/trace reference linking request, approval, execution and outcome events. |

The event MUST preserve both the originally observed before-state and final after-state, including conflicting/missing/malformed values needed for accountability, while restricting access to those details. Audit serialization MUST be canonical and bounded. Arbitrary evidence blobs, credentials, secrets and unrestricted filesystem paths MUST NOT be embedded.

#### Access control and approval

- **Invoker:** only an authenticated Catalog Administrator session may submit the repair command. Actor identity is derived from the verified session principal, never request fields. Session expiry, revocation or privilege loss before execution causes rejection.
- **Authorisation re-check:** re-evaluate Catalog Admin authority and target ACTIVE lifecycle/generation immediately before the mutation fence and at the execution boundary. A stale session or changed target cannot proceed.
- **Reason/evidence required:** missing reason, unresolved evidence references or an attempt to supply/override actor, target identity, assurance level, before/after values or outcome is rejected before any writable ERP open.
- **Level A:** Catalog Admin invocation may proceed only after all Level A evidence and target/content checks pass. Actor and checks are audited.
- **Level B maker/checker:** require a separate elevated approver who is a different Catalog Administrator principal from the invoker. The approver reviews the exact immutable evidence package/version, target system ID/generation, reason, source limitations and explicit weaker-assurance warning. Approval is bound to those values and expires if any change. Self-approval is prohibited; revoked/expired approval or changed evidence requires new approval.
- **Level C/conflict:** no override or approval can authorise Level C, conflicting, incomplete, stale or unverifiable evidence. Privilege does not convert insufficient evidence into proof.
- **Read access:** audit-event read access is separately authorised and least-privilege. Ordinary tenant users and inventory-read credentials cannot read repair audit details. Responses redact secrets and prevent cross-tenant disclosure; detailed before/after identity values are restricted to authorised Catalog security/audit administrators.
- **Append-only integrity:** repair invocation roles MUST NOT update or delete audit events. Audit append failure MUST prevent a successful repair from being reported; the durable success record must be transactionally coupled to the repair outcome or linked through a recoverable integrity-protected state machine. If durable audit recording is unavailable, the operation fails closed before mutation.

#### Event sequence and non-mutation

1. Append a request event with authenticated actor, reason, target and server-generated attempt ID.
2. Record authorisation, evidence validation, assurance classification and (for Level B) separate approval as linked immutable events.
3. Capture the read-only before-state and current-content binding before mutation.
4. On rejection/failure before mutation, append the outcome with unchanged-state evidence where safely obtainable.
5. On success, append the execution result with exact before/after identity values and resulting content reference. A committed repair cannot be reported as successful without a durable, integrity-protected audit outcome.
6. Never overwrite earlier events to represent a later state; corrections are new linked events with actor, reason and correction reference.

AC-05.3 defines the normative audit contract. The alpha implementation appends linked `requested`, `prepared`, `failed`/`rejected`, `aborted` and `completed` Catalog events through the Catalog audit service. The successful completion event binds the operation ID, generation and fencing sequence, prepare event ID/hash, immutable ERP receipt ID/digest, assurance level, before/after identity and content digests, and plan digest. Tests verify the audit hash chain and reject UPDATE/DELETE attempts against both the receipt and Catalog audit event. Audit field `fencingSequence` intentionally avoids the generic sanitizer's credential-key redaction of names containing `token`; the immutable ERP receipt retains its `fencing_token` column.

### 6.3 Transactional repair and durable audit coupling (AC-05.4)

The repair command MUST behave as one logically indivisible, idempotent operation from the caller's perspective. The ERP database and Catalog audit stream are separate SQLite persistence boundaries; the design MUST NOT claim a single cross-database ACID transaction unless the implementation proves that guarantee under the actual journal modes, filesystem and crash conditions. Use a durable prepare/commit/reconcile protocol with an operation receipt inside the ERP transaction.

#### Preconditions and immutable operation plan

Before any writable ERP database open, the service MUST:

1. Authenticate and authorise the Catalog Administrator session and resolve the immutable Catalog system ID, canonical ERP GUID and non-archived ACTIVE Catalog system. The existing path generation may be `active` or `manual_repair` (the expected quarantine after an identity-open rejection), but MUST NOT be tombstoned, retired or reassigned.
2. Resolve every evidence reference to immutable, versioned source material. Validate the exact assurance tier, provenance chain, source independence, content digests, tenant/generation binding, freshness and any Level B maker/checker approval.
3. Reject the evidence set if any material is missing, malformed, duplicated in a way that creates ambiguity, internally inconsistent, stale, conflicting, unverifiable or not independently tied to the exact current database contents. The service MUST NOT select a preferred source, silently discard a conflict, infer a missing value, downgrade assurance, or let an operator override these conditions.
4. Inspect the ERP database read-only and establish a transactionally consistent logical snapshot. SQLite WAL state MUST be included through SQLite-consistent snapshot/backup semantics; hashing only the main `erp.db` file while ignoring committed WAL content is insufficient. A path, inode, file hash or manifest inventory alone is not proof of tenant ownership.
5. Construct and freeze a canonical operation plan containing the server-generated operation ID, exact Catalog target/generation, exact before-state (including malformed/missing identity), exact intended after-state, evidence package/version and digests, assurance level, reason, invoker, Level B approval (if applicable), snapshot/content digest and a bounded list of permitted identity fields to change. The caller MUST NOT be able to modify this plan after approval.

If any precondition cannot be established unambiguously, reject before a writable ERP open and append the corresponding denied/rejected audit event under AC-05.3. No database repair, schema migration, WAL activation, business-data update or fallback is permitted on this path.

#### Mutation fence and in-transaction revalidation

- Acquire a durable, cross-process Catalog mutation fence for the immutable system ID and generation. The fence MUST serialize repair against lifecycle changes, path reassignment, clone/restore, deletion and other identity operations. It MUST carry a monotonic fencing token so a stale worker cannot commit after losing its lease. An in-process mutex alone is insufficient. The Catalog system itself MUST remain ACTIVE and unarchived. Its path generation may be `active` or `manual_repair`: the latter is the expected quarantine state after a normal ERP open rejects an identity mismatch. Only the distinct `erp_identity_repair` fence may operate on that quarantined generation; cleanup/restore claims cannot substitute. A successful repair may return that same generation and its claims to `active` only after the ERP receipt is committed and the linked Catalog completion event is durably appended and verified. This is not tombstone reactivation, generation replacement or tenant adoption.
- Recheck the Catalog target, ACTIVE state, generation, actor authority, approval validity and evidence-package version after acquiring the fence.
- Open the existing ERP database without running normal-open migrations or initialisation. Begin a write transaction using an immediate write lock (or an equivalent mechanism that excludes competing writers).
- Inside that same ERP transaction, re-read and validate the complete identity row and recompute/verify the transactionally consistent logical content binding. Compare it with the frozen plan. Recheck the file/database identity and fencing token. Any difference, lock loss, generation change, stale evidence or unexpected writer MUST abort.
- Revalidate that exactly one expected identity record exists and that the only permitted mutation is the narrowly defined canonical ERP identity value (and explicitly approved identity-repair bookkeeping fields). Slug, display name, business data, module data, user records, schema version and unrelated metadata MUST remain untouched.
- The repair MUST NOT create or migrate its receipt schema during execution. A versioned repair-receipt table/schema MUST already be present as a separately provisioned prerequisite. If absent, unsupported or malformed, reject without mutation; schema provisioning/migration is outside this command and separately gated.

#### Atomic ERP commit and operation receipt

Within one ERP SQLite transaction, the implementation MUST:

1. Recheck the exact before-state, target/generation binding and current content digest against the frozen plan.
2. Update only the approved identity field(s), with a compare-and-swap predicate over the expected before-state and identity row key. Exactly one row MUST be affected; zero or multiple rows abort.
3. Read the identity back inside the transaction and verify it equals the exact planned after-state.
4. Insert one immutable operation receipt into the pre-provisioned receipt table. The receipt MUST include the unique operation ID, Catalog system ID and generation, fencing token, actor ID and nullable `approver_id` (NULL for Level A; the distinct Catalog Administrator approver ID for Level B), assurance level, evidence package/version and digest, before/after identity values, before/after logical content digests (excluding the receipt's own row), and the prepared Catalog audit event reference/hash. Level B approval verification MUST establish that the approver is a different enabled Catalog Administrator and that the approval is bound to the exact immutable package version. A unique constraint on operation ID MUST make retries idempotent and prevent a second application.
5. Commit the identity change and receipt together. If any statement, constraint, read-back, receipt write or commit fails, roll back the whole ERP transaction. The service MUST NOT report success based only on a successful UPDATE call.

The receipt is not a substitute for the append-only Catalog audit event. It is the transaction-local proof that the identity change and its operation linkage committed together. It MUST be immutable to the repair caller and readable only by the privileged recovery/reconciliation path.

#### Durable prepare/commit/reconcile protocol across databases

Because the Catalog audit stream and ERP database cannot be presumed to share one atomic commit, use this explicit state machine:

| State | Durable evidence | Permitted next action |
|---|---|---|
| `requested` | AC-05.3 request event with operation ID and server-derived actor/target | Validate evidence and prepare |
| `prepared` | Append-only Catalog prepare event containing the frozen plan digest, before-state, intended after-state, evidence references and approval; event commit confirmed before ERP mutation | Execute the one ERP transaction |
| `committed` | ERP transaction atomically contains the identity update and unique operation receipt | Append Catalog committed outcome referencing receipt and prepare event |
| `completed` | Catalog append-only committed outcome is durable and verifies against the ERP receipt | Return success |
| `aborted` | ERP transaction rolled back or no matching receipt exists; Catalog outcome event records the failure and non-mutation evidence where obtainable | Return failure |
| `commit_unknown` | Commit result or connection outcome is uncertain | Read-only receipt reconciliation; never blindly retry |
| `committed_audit_pending` | ERP receipt proves commit, but the Catalog completion event could not be durably appended | Return a non-success pending result; quarantine the operation from re-execution and reconcile the missing event |

The prepare event MUST be durably appended and its hash/reference confirmed before beginning the ERP write transaction. On success, the current repair fence MUST atomically record the completion proof and clear the `manual_repair` quarantine by restoring the existing path generation/claims to `active`; this Catalog transition is permitted only after the committed ERP receipt and durable completion event have both been verified. If that append fails, do not open the ERP database writable. The ERP receipt MUST reference the prepare event/hash. The Catalog completion event MUST reference both the prepare event and ERP receipt and record the verified after-state digest. Return success only after that completion event is durable.

If the process stops after ERP commit but before the completion event, recovery MUST use the unique ERP receipt and prepare event to append the missing completion event exactly once. If the transaction did not commit and no receipt exists, recovery records an aborted outcome. If the commit result is ambiguous, inspect the receipt read-only before any retry. A receipt with a mismatched plan, target, generation, fencing token or audit reference is a conflict and MUST be quarantined for privileged investigation; it MUST NOT be overwritten or guessed through.

Audit unavailability before prepare prevents mutation. Audit unavailability after ERP commit cannot honestly be represented as rollback: the operation remains `committed_audit_pending`, must not be reported as successful, and must be reconciled from its durable prepare event and ERP receipt. This is the explicit crash-recovery boundary, not permission to continue normal use as if the audit were complete. No second repair attempt may reuse the operation ID or reapply the update.

#### Rejection and failure rules

- Conflicting or incomplete evidence, a failed assurance check, a changed snapshot, stale approval, target/generation drift, lock/fence loss, a non-singleton identity row, unexpected schema, compare-and-swap miss, receipt collision or any unexpected write MUST abort before commit.
- Before-commit failures MUST roll back the ERP transaction in full and append a failure outcome where the Catalog audit store is available. The operation receipt MUST not exist for a rolled-back operation.
- If rollback itself cannot be confirmed, classify the result as indeterminate, retain the prepare event, prevent retries and require read-only reconciliation. Do not claim non-mutation; AC-05.5 supplies the required proof.
- Do not retry automatically after any uncertain commit, lock loss or audit failure. Retries require receipt inspection and the same immutable operation plan; a changed plan requires a new operation ID and fresh evidence/approval.
- The caller receives only a stable outcome and safe operation reference. Raw conflicting identities, paths, evidence contents and secrets remain restricted under AC-05.3.

The service implements the AC-05.4 prepare/commit/reconcile protocol and AC-05.5 failure/recovery proof. It uses a separately pre-provisioned ERP receipt schema; the command rejects safely when that schema is absent and never creates or migrates it. ERP identity and receipt commit in one ERP transaction. Because ERP and Catalog are separate SQLite stores, a committed receipt without a durable Catalog completion event is reported as `committed_audit_pending`, blocks re-execution, and is reconciled from the immutable receipt. The implementation does not claim cross-database ACID atomicity.

## 7. Implementation and verification gates

The policy is normative. The alpha repair mechanism is implemented and verified using isolated disposable databases and test-only synthetic evidence. Real-world evidence availability/qualification remains a separate post-release enablement prerequisite.

### 7.1 Test implementation may proceed with synthetic fixtures

#646 may implement and verify the repair mechanism using isolated disposable databases and synthetic, explicitly test-only evidence fixtures. These fixtures exercise the verifier and workflow; they do not prove that any real ERP database belongs to a particular tenant.

The durable Catalog path-generation mutation fence has a separate mutation-claim schema migration ledger, independent of the shared path-schema version sequence consumed by sibling Catalog modules. Its constrained mutation-kind vocabulary includes a distinct `erp_identity_repair` value; this is not aliased to `restore_overwrite` or `cleanup`. Repair claims are valid only for an ACTIVE generation and use the same exclusive owner, lease and monotonically increasing fencing-token checks as other mutation claims. The additive migration rebuilds the constrained mutation-claims table inside the existing Catalog startup transaction and preserves every existing claim row and its owner, mutation kind, fencing token, lease and timestamps. Migration tests MUST use disposable Catalog databases; no production or developer Catalog database is to be migrated as part of acceptance verification.

The test suite MUST include:
- synthetic Level A fixtures signed by a test-only issuer/key held exclusively by the test harness, with exact Catalog system ID, generation and current logical database-content binding;
- synthetic Level B fixtures from multiple separately modelled provenance sources, with explicit source-independence assertions, content binding, recorded limitations, weaker-assurance acknowledgement and distinct-principal approval;
- Level C fixtures for operator assertion, database-local identity, path/slug/name, unsigned manifest alone, dependent/copy-derived sources, stale or incomplete evidence, conflicts, forged signatures and content mismatch;
- positive tests for the intended Level A and Level B verifier paths, and negative tests proving Level C and invalid variants are rejected before any writable ERP open;
- end-to-end transaction, receipt, audit, rollback, crash-recovery, idempotency, concurrency, access-control and non-disclosure tests specified by AC-05.5;
- repair from the existing `manual_repair` path-generation quarantine, with no ordinary-open bypass, and reactivation of that same generation only after receipt/audit completion proof.

### 7.2 Production isolation is mandatory

Test-only evidence MUST be unambiguously distinguishable from production evidence. Test private keys, issuers, fixture identifiers and trust configuration MUST exist only in test scope. Production builds and runtime configuration MUST NOT load or trust test issuers/keys, accept fixture references, expose a test-mode bypass, or allow caller-controlled assurance downgrades. Tests MUST prove these boundaries, including attempts to pass test fixtures through production evidence resolution. A synthetic Level A signature is only a test of cryptographic verification mechanics; it is not an independently trusted production attestation. Synthetic Level B sources are only a test of corroboration logic; they do not establish actual source independence or real-world provenance.

### 7.3 Post-release qualification of real-world evidence (deferred)

Selection and qualification of real-world Level A/Level B evidence sources is explicitly deferred until after release. It is not a blocker to alpha implementation or synthetic-fixture verification. Before any repair can be enabled or performed against a real ERP database after release, #646 (or its designated post-release follow-up) MUST identify and independently verify a concrete real-world Level A or Level B evidence source/package and demonstrate:
- exact immutable tenant/generation binding;
- current database-content binding, including SQLite WAL consistency where applicable;
- independent source provenance and conflict detection;
- ACTIVE lifecycle enforcement;
- Level B acknowledgement and elevated approval, where applicable;
- explicit Level C rejection;
- byte-for-byte non-mutation on every rejected attempt;
- transactional success and append-only audit evidence; and
- no ordinary open/provision/clone/restore path can invoke or fall back to repair.

Until the post-release evidence qualification is complete, any real-database repair path MUST remain disabled and fail-closed. No production ERP database repair, Catalog migration, tombstone reactivation or live restore/overwrite is authorised by this policy. Passing synthetic-fixture tests MUST NOT be represented as satisfaction of the deferred real-world evidence prerequisite.

## 8. Change history

- **2026-12-26:** Completed the alpha internal repair-service implementation and AC-05.5 mechanism verification. Exact-head CI [#51907191121](https://github.com/chrissherlock/entry/actions/runs/51907191121) and post-merge `main` CI [#51907282406](https://github.com/chrissherlock/entry/actions/runs/51907282406) passed all nine jobs. The repair-specific integration suite passed its 14 tests covering Level A/B/C, production isolation, rollback, audit append failures, immutable receipts/events, and same-process/process-restart reconciliation. This is synthetic test-only mechanism proof, not qualification of real-world tenant evidence or authorisation for production repair.
- **2026-12-26:** Clarified that synthetic Level A/B/C fixtures may be used only in isolated test environments to implement and verify the repair mechanism. Test fixtures cannot establish real tenant ownership or be trusted by production configuration. Per user decision, selection and qualification of real-world Level A/B evidence sources is deferred until after release; it is not an alpha implementation blocker. Any real-database repair remains disabled and fail-closed until the post-release evidence gate is completed.

- **2026-12-26:** The alpha service contract now consumes the pre-provisioned receipt schema without creating or migrating it. The receipt contract explicitly stores `approver_id` (NULL for Level A; the distinct Catalog Administrator principal for Level B).
- **2026-12-26:** Clarified the quarantine/recovery boundary discovered during implementation: ordinary identity rejection places the existing path generation in `manual_repair`; the distinct repair fence must be permitted to operate on that state while the Catalog system remains ACTIVE. Only a receipt-backed, durably audited repair may reactivate the same generation and claims. Tombstoned generations remain ineligible.
- **2026-12-26:** Defined AC-05.4 transactional repair and cross-database audit coupling: frozen evidence-bound plan, durable mutation fence, read-only snapshot including WAL, in-transaction revalidation, narrow compare-and-swap update, pre-provisioned immutable ERP operation receipt, and Catalog prepare/commit/reconcile state machine. Explicitly handles crash/unknown-commit and audit-outage windows without falsely claiming cross-database atomicity. Design only; no endpoint, receipt schema, migration or repair implementation is claimed.
- **2026-12-26:** Defined AC-05.3 audit event schema and access controls: server-derived immutable actor identity; mandatory reason and resolved evidence references; exact before/after identity and content references; Level B distinct-principal maker/checker approval; least-privilege audit reads; append-only integrity and fail-closed audit availability. Design only; no repair endpoint or audit implementation is claimed.
- **2026-12-26:** Established the tiered assurance policy in response to #646 AC-05.1 review: Level A independently attested; Level B independently corroborated without mandatory digital signature but with explicit weaker-assurance acknowledgement and elevated approval; Level C unsubstantiated and rejected. Exact tenant and current-content binding remain mandatory for both admissible levels. No qualifying Level A or Level B source package is yet established.
