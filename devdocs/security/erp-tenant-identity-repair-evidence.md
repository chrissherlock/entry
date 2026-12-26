# ERP Tenant Identity Repair Evidence Policy

**Status:** Normative design policy; implementation and qualifying evidence-source discovery remain open.
**Owner:** ERP / Catalog identity architecture
**Tracking:** [#646 — Verify ERP database tenant identity before opening or updating metadata](https://github.com/chrissherlock/entry/issues/646), under [#642 — Enforce canonical ERP tenant identity integrity across Catalog, ERP metadata and clone/restore](https://github.com/chrissherlock/entry/issues/642).
**Related contract:** [#645 — Define explicit ERP clone, backup and restore identity modes](https://github.com/chrissherlock/entry/issues/645).
**Global security programme:** [Entry application-wide security hardening programme](security-hardening-program.md).

> This document defines the evidence and authority policy for exceptional repair of an ERP database's tenant identity. It is a design contract, not evidence that a qualifying source, verifier or repair implementation exists. A documented policy does not authorise a production repair.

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

Therefore no qualifying evidence package is currently established. The repair implementation remains blocked pending identification and verification of Level A or Level B evidence.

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

The detailed actor/reason/evidence/approval fields, audit transaction semantics and rollback proof remain AC-05.3–AC-05.5. This route and service are a required design contract, not a claim that those controls or the endpoint already exist.

**Failure and response boundary**
Authentication failure, inactive or changed target, evidence rejection, source conflict, stale content, generation change or unavailable verification MUST fail closed. A rejected request MUST leave the ERP database byte-for-byte unchanged and MUST NOT create a writable tenant context as a side effect.

Responses MUST use stable, non-disclosing error categories and safe Catalog-local references. They MUST NOT return raw conflicting GUIDs, database paths, evidence contents or secrets to an unauthorised caller. The endpoint is not a general recovery interface for restore journals, tombstones, path claims or unrelated tenant data.

**Current implementation assessment**
Source review found Catalog Administrator routes in `src/controllers/catalog.js` guarded by `requireCatalogAuth`, and `src/app.js` defines that guard by requiring `req.catalogUser`. The separate inventory guard can accept the narrow `catalog.systems.read` credential and is unsuitable for repair. No ERP tenant-identity repair route currently exists. The existing restore protocol explicitly states that `manual_repair_required` is a quarantine/visibility state and exposes no manual-repair mutation endpoint.

The route and service above are therefore **proposed contract only**. No endpoint, verifier, production repair or metadata mutation is claimed complete.

This policy defines the proposed route contract, but does not claim an endpoint or verifier is implemented or authorise production use. The implementation issue must supply concrete positive and negative tests, including proof of no writable open/mutation on rejection.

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

AC-05.3 is a design contract. AC-05.4 owns transaction mechanics and AC-05.5 owns byte-for-byte rollback proof and immutable audit outcome verification. No endpoint or audit implementation is claimed by this specification.

## 7. Implementation and verification gates

The policy is currently a design requirement, not an implemented assurance mechanism.

Before repair implementation can be accepted, #646 MUST identify and verify a concrete Level A or Level B evidence source/package and demonstrate:
- exact immutable tenant/generation binding;
- current database-content binding, including SQLite WAL consistency where applicable;
- independent source provenance and conflict detection;
- ACTIVE lifecycle enforcement;
- Level B acknowledgement and elevated approval, where applicable;
- explicit Level C rejection;
- byte-for-byte non-mutation on every rejected attempt;
- transactional success and append-only audit evidence; and
- no ordinary open/provision/clone/restore path can invoke or fall back to repair.

No production ERP database repair, Catalog migration, tombstone reactivation or live restore/overwrite is authorised by this policy.

## 8. Change history

- **2026-12-26:** Defined AC-05.3 audit event schema and access controls: server-derived immutable actor identity; mandatory reason and resolved evidence references; exact before/after identity and content references; Level B distinct-principal maker/checker approval; least-privilege audit reads; append-only integrity and fail-closed audit availability. Design only; no repair endpoint or audit implementation is claimed.
- **2026-12-26:** Established the tiered assurance policy in response to #646 AC-05.1 review: Level A independently attested; Level B independently corroborated without mandatory digital signature but with explicit weaker-assurance acknowledgement and elevated approval; Level C unsubstantiated and rejected. Exact tenant and current-content binding remain mandatory for both admissible levels. No qualifying Level A or Level B source package is yet established.
