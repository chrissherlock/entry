# ADR-0023: ERP Tenant Identity Verification and Exceptional Repair

- **Status:** Accepted & Implementing
- **Date:** 2026-12-26
- **Tracks:** [Issue #646](https://github.com/chrissherlock/entry/issues/646), under parent [#642](https://github.com/chrissherlock/entry/issues/642)
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0021](0021-catalog-database-inventory-and-read-api.md), [ADR-0022](0022-durable-catalog-security-audit-events.md)
- **Related:** [ADR-0024](0024-catalog-erp-identity-repair-operator-interfaces.md), [ERP Tenant Identity Repair Evidence Policy](../../devdocs/security/erp-tenant-identity-repair-evidence.md), [operator runbook](../operations/erp-tenant-identity-repair-runbook.md)

## Context

Entry stores the canonical tenant identity in Catalog and mirrors the ERP GUID in each tenant ERP database. An existing database must not have its identity overwritten during ordinary open, initialisation, provisioning, clone or restore. A mismatch may indicate a wrong-tenant database, stale restore, copied database or other provenance failure. Automatically adopting the Catalog GUID would destroy the evidence needed to detect that condition.

Issue #646 establishes a fail-closed identity verification boundary and a narrowly controlled exceptional repair mechanism. The repair decision is unusually sensitive: a technically valid database write is not sufficient unless independent evidence establishes that the actual database belongs to the exact intended Catalog tenant. The repair also crosses separate Catalog and ERP SQLite persistence boundaries, so a single local transaction cannot honestly be described as cross-database ACID atomicity.

The evidence policy, privileged invocation, audit schema and transactional protocol were designed in AC-05.1–AC-05.4. AC-05.5 implements and verifies the runtime failure, rollback, receipt, audit and recovery behaviour. The alpha implementation uses synthetic test-only evidence fixtures because a concrete real-world Level A or Level B evidence source has not yet been qualified.

## Decision

### 1. Catalog is the identity authority; ERP identity is verified, never silently adopted

- Catalog's immutable system record, canonical ERP GUID and non-reusable path/identity generation define the intended tenant identity.
- Before an existing ERP database is trusted or any schema, table, column or descriptive metadata is changed, the application must inspect and verify the stored ERP identity against the Catalog identity.
- Existing missing, malformed, mismatched or ambiguous identity fails closed. A path, slug, display name, inode, file owner, caller assertion or database-local identifier is not tenant-ownership evidence.
- Only a positively established new-store creation path may initialise identity for the first time.
- Ordinary open, startup, health checks, provisioning, clone and restore must never repair, adopt or overwrite an established identity.

### 1.1 Explicit clone, restore and legacy identity modes (AC-06)

Clone and restore are not repair operations. Their identity behaviour is explicit and owned by #645:

- **Clone-as-new:** Catalog validates the ACTIVE source identity set, reserves a fresh target ERP GUID and generation, exclusively creates a new empty ERP database, and passes its one-use creation capability through the shared attachment boundary. The new ERP metadata row is initialised with the fresh target GUID; the source ERP identity is not copied into the new ERP database.
- **Restore-as-new:** a v3 manifest and complete source identity map are mandatory. The embedded ERP database is first verified against its source GUID in private staging. Only the explicit restore-as-new transformation may rebind that staged copy to the newly reserved target GUID. The transformed database is verified against the target GUID before publication and again through the ordinary no-capability Catalog open path. This is a bounded staged identity transformation, not repair/adoption of a live database.
- **Same-tenant disaster recovery:** the exact target ERP and module identities must remain ACTIVE in the Catalog identity registry and belong to the exact ACTIVE path generation. The archive ERP/module map must match exactly. Staging verifies the same GUID and does not rebind it. A tombstoned, stale, ambiguous or differently owned identity is rejected.
- **Legacy databases:** an existing ERP database with a missing/malformed identity row is not a new store and remains unopened. There is no implicit legacy adoption. Any one-off local/tutorial conversion requires separate approval, independent provenance for the exact database-to-tenant relationship, a disposable-copy rehearsal and a rollback plan. Without defensible provenance, the database remains quarantined.

The shared call boundary is `attachErpStoreToContext(ctx, sys, { creationCapability? })`, which opens the ERP database using the Catalog's canonical `sys.erpGuid` and then creates the ERP store only after identity verification. The one-use capability is permitted only for a Catalog-reserved new empty database (system creation/clone-as-new). Restore-as-new verifies/rebinds only its private staged copy; final attachment and same-tenant overwrite use the ordinary verification path without a creation capability. Exact error categories and byte-preservation semantics are normative in the [repair evidence policy §5.5](../../devdocs/security/erp-tenant-identity-repair-evidence.md#55-clone-restore-and-legacy-compatibility-boundary-ac-06).

### 2. Exceptional repair is a distinct Catalog-owned command

- Repair is a separately invoked operation, not a recovery side effect of normal ERP opening.
- The Catalog Administrator session is the authority boundary. The server derives the actor from the authenticated Catalog session, resolves the immutable Catalog system record and generation itself, and independently rechecks the target lifecycle before mutation.
- The service validates evidence against both the exact intended tenant and a fresh, transactionally consistent view of the actual database contents, including WAL-visible committed state.
- The evidence contract has three assurance levels:
  - **Level A — independently attested:** a trusted external signer/anchor binds the exact Catalog tenant, generation and current database content. Preferred.
  - **Level B — independently corroborated:** multiple genuinely independent sources establish the tenant and provenance chain, and current content is bound. A digital signature is not mandatory, but weaker assurance must be explicit, acknowledged and approved by a distinct Catalog Administrator.
  - **Level C — unsubstantiated:** caller assertion, database-local identity, path/name, unsigned manifest alone, dependent sources, conflict, incompleteness or unverifiable material. Rejected.
- Level B must never be described as cryptographically attested or equivalent to Level A. Neither assurance level permits ambiguous or conflicting evidence.
- The repair service performs only a narrow compare-and-swap update of the ERP identity field. It must not modify business data or unrelated metadata.

### 3. Mutation fencing, receipt and audit are mandatory

- Repair acquires a distinct durable Catalog path-generation mutation claim of kind `erp_identity_repair`; it must not alias `restore_overwrite` or `cleanup`.
- The target must be the same eligible ACTIVE Catalog system and generation. A quarantined `manual_repair` path-generation may be repaired only through this distinct fenced operation; tombstoned or superseded generations cannot be resurrected.
- A pre-provisioned immutable ERP operation receipt is committed in the same ERP transaction as the identity change. The repair command does not create or migrate that receipt schema.
- Catalog records a prepare event and a durable completion event linked to the ERP receipt. Unknown commit and audit-pending states are reconciled from the receipt; the identity update is never blindly re-executed.
- The service does not report success until durable completion audit evidence exists. If the audit store cannot durably record the outcome, the service fails closed or returns an explicit pending/indeterminate state.
- Every attempt, including denial and rejection, is auditable. Audit events are append-only and protected by the Catalog audit access boundary in ADR-0022.
- The protocol must not claim cross-database ACID atomicity. It must state and test the prepare, commit, receipt, completion and restart-reconciliation states.

### 4. Alpha test evidence is synthetic; real repair remains disabled

- Alpha mechanism development and verification may use explicitly test-only synthetic Level A, Level B and Level C fixtures and disposable Catalog/ERP databases.
- Test issuers, private keys, fixture identifiers, resolvers and bypasses must be impossible to load or trust in production configuration.
- Synthetic fixtures prove verifier and workflow mechanics only. They do not prove real tenant ownership.
- Selection and qualification of real-world Level A/Level B evidence sources is deferred until after release. This is not an alpha implementation blocker.
- Until that post-release evidence qualification is complete, any repair against a real ERP database must remain disabled and fail closed.
- The additive Catalog mutation-claim schema migration for the distinct repair claim kind is tested only against disposable Catalog databases. No live Catalog migration or production repair is authorised by this ADR.

### 5. Implementation and acceptance boundary

- AC-05.1–AC-05.4 define the evidence, authority, audit and transaction contracts.
- AC-05.5 has verified and accepted failure injection, byte-for-byte rollback/non-mutation, receipt/audit linkage, append-only integrity, access control, concurrency and process-restart recovery using isolated synthetic test-only fixtures. This proves mechanism behaviour, not real tenant ownership.
- External HTTP and CLI/operator interfaces are governed separately by ADR-0024. Following AC-05.5 acceptance, their implementation is tracked as the separately scoped follow-up in [#903](https://github.com/chrissherlock/entry/issues/903), under #772.
- The canonical normative evidence and transaction detail remains in [the repair evidence policy](../../devdocs/security/erp-tenant-identity-repair-evidence.md); this ADR records the durable architectural decisions rather than duplicating every implementation detail.

## Consequences

### Positive

- A tenant identity mismatch cannot be silently erased by ordinary application activity.
- Exceptional repair has a clear authority, evidence, fencing, transaction, receipt and audit boundary.
- Level B remains possible where a digital signature is unavailable, without pretending that weaker corroboration has Level A assurance.
- Alpha implementation can proceed with synthetic fixtures without weakening the production ownership standard.
- Future API and CLI tools have one canonical service contract and cannot invent alternate repair paths.

### Trade-offs and limitations

- Repair is intentionally unavailable for real databases until real-world evidence-source qualification is complete, even though the isolated alpha runtime mechanism has been accepted.
- The protocol is more complex than a direct metadata update because it spans two databases and must recover safely from uncertain commits.
- A pre-provisioned receipt schema is a separate deployment prerequisite; the repair operation cannot create it opportunistically.
- Hash-chained audit is tamper-evident within its stated trust boundary, not an independent external trust anchor.

### Implementation status (2026-12-26)

- The internal Catalog-owned repair service is implemented in [PR #899](https://github.com/chrissherlock/entry/pull/899); process-restart receipt/audit reconciliation is implemented in [PR #900](https://github.com/chrissherlock/entry/pull/900). Both are merged to `main`.
- The additive mutation-claim schema migration was tested against disposable Catalog databases only. The repair service consumes a separately provisioned ERP receipt schema and never creates or migrates that schema opportunistically.
- AC-05.5 is accepted: all 14 repair-specific integration tests passed, including six pre-commit failure injections, compare-and-swap rollback, prepare/completion audit failures, immutable receipt/audit checks and fresh-process reconciliation. Exact-head CI [#51907191121](https://github.com/chrissherlock/entry/actions/runs/51907191121) and post-merge `main` CI [#51907282406](https://github.com/chrissherlock/entry/actions/runs/51907282406) passed all nine jobs.
- The internal service is not exposed through an HTTP endpoint, CLI or operator scripts. Those follow-up interfaces are tracked in [#903](https://github.com/chrissherlock/entry/issues/903), under #772.
- No real-world Level A/Level B evidence source is qualified. Real-database repair remains disabled and fail-closed. No real ERP identity repair, live Catalog migration or production ERP data change has been performed.

## References

- [Issue #646](https://github.com/chrissherlock/entry/issues/646)
- [PR #891 — preserve ERP identity failures and safe diagnostics](https://github.com/chrissherlock/entry/pull/891)
- [PR #894 — specify repair audit contract](https://github.com/chrissherlock/entry/pull/894)
- [PR #895 — specify transactional repair](https://github.com/chrissherlock/entry/pull/895)
- [PR #899 — implement fenced ERP identity repair](https://github.com/chrissherlock/entry/pull/899)
- [PR #900 — prove process-restart recovery](https://github.com/chrissherlock/entry/pull/900)
- [ERP Tenant Identity Repair Evidence Policy](../../devdocs/security/erp-tenant-identity-repair-evidence.md)
- [ERP Tenant Identity Repair Operator Runbook](../operations/erp-tenant-identity-repair-runbook.md)
