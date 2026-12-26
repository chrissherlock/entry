# ERP Tenant Identity Evidence and Exceptional Repair Protocol

**Status:** Design contract for #646 AC-05.1 and AC-05.2. This document specifies the required trust and invocation boundaries; it does not claim that an exceptional repair endpoint or evidence verifier is implemented.

**Owner:** Catalog / ERP identity boundary  
**Related work:** [#642 — Canonical ERP tenant identity integrity](https://github.com/chrissherlock/entry/issues/642), [#645 — Clone, backup and restore identity modes](https://github.com/chrissherlock/entry/issues/645), [#646 — Verify ERP database tenant identity](https://github.com/chrissherlock/entry/issues/646).

## 1. Purpose and governing rule

An existing ERP database whose embedded identity is missing, malformed or different from the Catalog identity must remain unavailable to ordinary tenant use. The discrepancy is not permission to overwrite, adopt or initialise the database.

Exceptional same-tenant identity repair is a separate, explicitly invoked Catalog Administrator operation. It is permitted only after the server establishes that the actual current ERP database contents belong to the exact intended, active Catalog tenant and lifecycle generation. A disputed database field, caller assertion, path or archive label is not proof.

This protocol is deliberately split into:
- **Evidence admissibility (AC-05.1):** what can establish same-tenant ownership and with what assurance.
- **Privileged invocation (AC-05.2):** the only permitted entry boundary for a future repair implementation.
- **Later implementation gates (AC-05.3–AC-05.5):** actor/reason/audit controls, transactional execution, conflict rejection and rollback evidence.

No section authorises a production repair, Catalog migration, tombstone reactivation or live restore/overwrite.

## 2. Evidence assurance levels

A digital signature is preferred, but it is not universally mandatory. The assurance level must accurately describe the evidence actually available.

### Level A — Independently attested

Highest assurance and preferred. A trusted provenance authority issues a digitally signed attestation verifiable against a trust anchor held outside the ERP database and evidence artifact. The verifier checks issuer, signature, key identity, validity and applicable revocation/rotation state.

The attestation binds:
- immutable Catalog system record ID;
- canonical ERP GUID;
- non-reusable identity/path generation or equivalent lifecycle epoch;
- tenant lifecycle state at issuance and source operation; and
- a cryptographic digest of a transactionally consistent database image, including committed SQLite WAL state where applicable, or a complete signed state-chain head.

The signing process must itself establish identity through a trusted creation or identity-verification boundary. It must not merely sign an operator's assertion.

### Level B — Independently corroborated

Conditionally admissible with weaker assurance. An external digital signature is not mandatory, but multiple genuinely independent and historically reliable sources must corroborate the original immutable Catalog system ID and canonical ERP GUID and establish a defensible provenance chain to the database being repaired.

Sources are not independent when they derive from, copy or merely repeat the same untrusted database, archive or operator assertion. At least one source must be external to both the disputed ERP database and the evidence archive. Each source's origin, integrity, chronology and dependency on other sources must be assessable.

The exact current database contents must still be bound to the evidence through a fresh transactionally consistent snapshot/digest or a complete, explainable chain from a corroborated known-good snapshot to the current state. The package must state gaps, assumptions and residual uncertainty.

Level B requires:
- explicit Catalog Administrator acknowledgement that assurance is weaker;
- separately recorded elevated approval under the repair policy;
- a documented reason and identified evidence sources;
- server-side retrieval or validation of the sources where possible; and
- an audit record of assurance level, provenance, checks, limitations, conflicts considered, acknowledgement and approving actor.

Level B is **not cryptographic attestation** and must never be represented as equivalent to Level A. If independent corroboration cannot establish ownership with defensible confidence, the package is Level C and must be rejected.

### Level C — Unsubstantiated

Inadmissible for repair. This includes an operator assertion; disputed/current database `erp_guid`; path, slug, name, inode, ACL or owner metadata; database-local token; screenshot, email or free-form reference; an unsigned manifest alone; or a hash supplied alongside the same untrusted archive.

Conflicting, incomplete, unverifiable or materially ambiguous evidence is also Level C. Such material may support investigation but cannot authorise identity repair.

### Requirements common to Levels A and B

**Exact tenant subject.** Evidence identifies the immutable Catalog system record ID, canonical ERP GUID and applicable non-reusable generation/lifecycle epoch. The server resolves the intended target from Catalog and requires an exact match. Mutable slug, display name, path, inode, caller-supplied tenant ID and disputed ERP metadata are not tenant authorities. Historical evidence that lacks a system ID or generation needs independent corroboration of the mapping; unresolved ambiguity means rejection.

**Current database binding.** The verifier binds the actual database contents being repaired. A metadata-row-only digest, stale snapshot, unexplained change interval or unchecked hash is insufficient. A digest proves content equality to a referenced snapshot; it does not, by itself, prove ownership.

**Provenance and chronology.** Evidence records its schema/version, source/issuer, creation time, operation, immutable provenance reference, database identity, content digest or state-chain head, and Catalog tenant identity/generation. It must predate the disputed failure or be created by a separately trusted/corroborated process that does not rely on the disputed field.

**Lifecycle.** The Catalog target must still be the same ACTIVE tenant and generation. Missing, TOMBSTONED, superseded, ambiguous or generation-mismatched targets are ineligible. Repair never reactivates or resurrects a tenant.

**Independent validation and audit.** The server validates evidence through a server-controlled boundary where possible. The append-only Catalog audit stream records the decision and source references, but an audit event is not ownership proof unless it contains the independently verifiable attestation/corroboration and content binding itself.

### Current source assessment

The #645 v3 manifest records `identitySnapshotVersion`, `sourceErpGuid`, the canonical module identity map, `identityOperation: backup_snapshot`, schema versions and per-entry SHA-256 payload integrity. These are useful provenance and tamper-detection inputs, but the manifest alone is not Level A and does not establish Level B: its origin/tenant ownership are not independently corroborated, and its payload inventory is not necessarily a digest of the exact current live database. It may contribute to Level B only when independent external records corroborate its origin and tenant mapping and the current database contents are bound to it.

The Catalog hash-chained audit stream is valuable for accountability and tamper detection; it is not, by itself, a database-content attestation or independent corroboration of an operator assertion.

## 3. Privileged repair entry point

### 3.1 Dedicated route and authority

The future mutating entry point is:

`POST /api/v1/catalog/systems/:id/erp-identity/repair`

The route is deliberately separate from:
- normal tenant context attachment/opening;
- `openErpDatabase()` and `createErpStore()` initialisation;
- system creation/provisioning;
- clone and restore routes; and
- startup, health checks, background reconciliation or retry handlers.

The route is mounted in the Catalog Admin router and must use the Catalog Administrator session guard (`requireCatalogAuth`), not the inventory-read guard. Current source review confirms that `requireCatalogAuth` requires `req.catalogUser`; anonymous and tenant-authenticated callers are denied. The inventory-only `catalog.systems.read` bearer credential is accepted only by the separate inventory guard and must not authorise repair.

The target `:id` is the Catalog system record identifier. The server resolves its immutable identity and current generation from Catalog; callers cannot select a target by path, slug, name or an ERP-supplied GUID. The target must be ACTIVE and still match the generation used by evidence verification.

### 3.2 Explicit invocation only

The operation is an explicit, intentional POST by an authenticated Catalog Administrator. It must require an explicit repair intent/confirmation in the request and the reason/evidence references specified by AC-05.3. A request must never be inferred from opening a tenant, encountering an identity mismatch, creating a system, cloning, restoring or reading a diagnostic/status endpoint.

The route must not be exposed as a generic “fix identity” fallback from the normal open path. No ordinary open, provisioning, clone, restore, startup or health-check path may call the repair service. No automatic retry, silent downgrade from Level A to B, adoption or repair-on-open is permitted.

### 3.3 Separate service boundary and ordering

The route delegates to a dedicated repair service/command with its own input contract. It must not call the normal tenant attachment path or reuse an initialisation helper that writes metadata as a side effect.

The repair service must:
1. resolve and validate the Catalog system ID, ACTIVE state and generation;
2. inspect the ERP database read-only and establish a consistent current-content snapshot;
3. validate Level A or fully admissible Level B evidence against that exact content and Catalog identity;
4. reject Level C, conflicts, stale evidence, lifecycle/generation changes or incomplete validation before any writable ERP open;
5. acquire the applicable Catalog path/generation mutation fence and re-check the target and content assumptions before writing;
6. perform only the narrowly authorised identity repair in a transaction, without changing business data or unrelated metadata; and
7. record the attempt and outcome under the append-only Catalog audit contract.

The detailed audit fields, approval controls, transaction mechanics and rollback proof belong to AC-05.3–AC-05.5. This sequence is a required interface contract, not a claim that those controls are already implemented.

### 3.4 Failure and response boundary

Authentication failure, inactive/changed target, evidence rejection, source conflict, stale content, generation change or unavailable verification must fail closed. A rejected request must leave the ERP database byte-for-byte unchanged and must not create a writable tenant context as a side effect.

Responses must use stable, non-disclosing error categories and safe Catalog-local references. They must not return raw conflicting GUIDs, database paths, evidence contents, signing secrets or another tenant's identifying metadata to an unauthorised caller. The audit stream records the denied/failed attempt without treating the event itself as proof of ownership.

A successful HTTP response may be returned only after the repair service has completed its own verification and durable outcome recording. The endpoint is not a general recovery interface for restore journals, tombstones, path claims or unrelated tenant data.

## 4. Existing implementation boundary (source assessment)

At the time this design was reviewed:
- `src/controllers/catalog.js` contains Catalog Administrator routes guarded by `requireCatalogAuth`, including system administration and audit-event inspection. It has no ERP tenant-identity repair route.
- `src/app.js` implements `requireCatalogAuth` by requiring `req.catalogUser`; the separate inventory guard can accept the narrow `catalog.systems.read` credential and is not suitable for repair.
- `src/models/catalog/catalog.js` owns Catalog Administrator sessions and Catalog system identity/path resolution.
- `src/models/erp/erp-db.js` supplies normal ERP open/initialisation and identity verification; its normal open path is not a repair authority.
- `devdocs/architecture/catalog-restore-failure-recovery-protocol.md` explicitly states that `manual_repair_required` is a visibility/quarantine status and that no manual-repair mutation endpoint is exposed.

Accordingly, the route and dedicated service described here are **proposed contract only**. No endpoint, verifier, production repair or metadata mutation is claimed complete.

## 5. Acceptance mapping and deferred work

| #646 gate | Contract delivered here | Remaining evidence |
|---|---|---|
| AC-05.1 | Levels A/B/C, exact tenant subject, current-content binding, provenance, lifecycle and fail-closed rules | Identify and verify a concrete qualifying Level A or Level B evidence source/package |
| AC-05.2 | Dedicated Catalog Admin POST route, session-only authority, explicit invocation, separate service boundary and fail-closed ordering | Implement in later authorised gates; prove ordinary open/init cannot reach it |
| AC-05.3 | Not implemented by this document | Actor identity, reason, evidence reference, before/after values, Level B acknowledgement/approval and audit controls |
| AC-05.4 | Not implemented by this document | Transactional repair and conflict/incomplete-evidence rejection |
| AC-05.5 | Not implemented by this document | Byte-for-byte failure rollback and immutable success/failure audit evidence |

**No production operation is authorised by this design.** A qualifying evidence source must be established before repair implementation proceeds. Catalog migration, tombstone reactivation and live restore/overwrite remain separately gated.
