# Catalog Restore Failure and Recovery Protocol

**Status:** Draft — core rollback, durable journaling and fail-closed startup quarantine are implemented and locally verified; full protocol conformance remains in progress.
**Owner:** Catalog architecture
**Related work:** [#645 — Define explicit ERP clone, backup and restore identity modes](https://github.com/chrissherlock/entry/issues/645); [#862 — Publish Catalog restores with verified recovery and generation fencing](https://github.com/chrissherlock/entry/issues/862); [PR #860](https://github.com/chrissherlock/entry/pull/860).

> This document is the engineering contract for failure handling and recovery of Catalog restore operations. A requirement in this document is not evidence that the corresponding control is implemented. Completion requires source review, deterministic tests, and recorded execution evidence.

## 1. Purpose

A restore changes a coordinated set of Catalog-owned resources: Books, ERP and module databases, SQLite sidecars, attachments, Catalog metadata, identity bindings and generation state. These resources do not share one atomic transaction. The restore implementation must therefore provide explicit ownership, publication boundaries, recovery evidence and safe failure dispositions.

The protocol has two goals:

1. A failed restore must not leave a partially published or ambiguously identified system available for normal use.
2. Recovery and cleanup must never destroy resources that the failed operation did not create or does not own.

The protocol applies to both supported restore modes:

- **Restore-as-new:** provision a new identity and namespace, publish all restored resources, then activate the generation.
- **Same-tenant overwrite:** preserve the existing tenant identity while replacing its restored data under a fenced mutation claim, with a verified pre-restore recovery snapshot.

This document does not authorise extending #862 into unrelated provisioning, clone, delete or general Catalog lifecycle work. Those operations may adopt this protocol through separately scoped work.

## 2. Normative language and invariants

The words **MUST**, **MUST NOT**, **SHOULD** and **MAY** are requirements terms.

The implementation MUST maintain these invariants:

1. **Explicit operation identity:** every restore has a unique operation ID, an explicit mode, a source archive digest, and an immutable target plan.
2. **Complete inventory:** every target, SQLite sidecar, attachment root/file, metadata record and generation claim is included in the plan before mutation.
3. **Ownership before mutation:** a restore-as-new operation MUST hold the exact provisioning generation and its complete claim inventory before creating target resources.
4. **No implicit adoption:** an existing destination MUST NOT be silently adopted, overwritten or deleted by restore-as-new.
5. **Fence every mutation:** every target mutation and publication transition MUST be guarded by the current generation/claim or mutation-claim authority.
6. **Recover before release:** claims MUST NOT be released or a generation retired until cleanup or rollback has been verified against every owned claim.
7. **Preserve unowned resources:** cleanup MUST remove only resources proven to have been created by the operation. A non-empty operation-created directory containing unowned content MUST be preserved and fenced for manual repair.
8. **Fail closed:** missing, corrupt or unverifiable recovery evidence MUST prevent automatic rollback and normal activation.
9. **No false success:** acknowledgement MUST follow successful publication/activation and verification of the resulting state.
10. **Evidence:** each injected failure MUST have a test that verifies both filesystem state and Catalog/generation state.

### 2.1 Backup, clone and restore operation identity

The three identity-bearing operations are distinct and MUST NOT be inferred from archive contents:

- **Backup snapshot:** a backup archive is evidence of a source snapshot, not authority to select a later operation. The canonical v3 manifest records `identityOperation: "backup_snapshot"`, `identitySnapshotVersion: 1`, the source ERP GUID, the complete unique module identity map, and the sorted SHA-256 integrity inventory. The backup marker is not a restore mode.
- **Clone-as-new:** cloning is a separate Catalog operation (`clone_as_new`) with its own endpoint, identity allocation and credential-disposition contract. It is not accepted as a restore request mode.
- **Restore:** the operator MUST explicitly select exactly one supported mode: `restore_as_new` or `overwrite_same_tenant`. Restore mode and target binding are supplied by the authenticated request; manifest provenance cannot grant overwrite authority, choose a target, or turn a backup into a clone.

Legacy v2 archives without the required identity map, unknown/future archive format markers, unsupported identity snapshot versions and manifests carrying restore/clone/overwrite operation markers are rejected before target publication. Both restore modes apply the same provenance rejection rules. These boundaries are covered by `test/integration/catalog/restore-books-identity-references.test.js`.

## 3. Operation lifecycle

The logical lifecycle is:

`planned → reserved → staged → preflight_verified → publishing → published → activated → acknowledged`

The states are conceptual protocol states. The implementation may map them to existing generation states and a durable operation journal, but it MUST preserve their ordering and distinguish incomplete publication from completed activation.

| Lifecycle phase | Required condition | Failure disposition |
|---|---|---|
| Planned | Immutable plan and complete target inventory validated | No target mutation; reject operation |
| Reserved | Exact generation/claim inventory or overwrite mutation claim acquired | Release only reservations proven to belong to this attempt |
| Staged | Archive contents transformed and validated in private staging | Remove private staging owned by this attempt |
| Preflight verified | Storage trust, destination absence/ownership, identities and recovery evidence verified | Do not begin publication |
| Publishing | Each target mutation is individually fenced and recorded | Roll back or quarantine; never acknowledge |
| Published | All intended data and metadata are written and verified, but final activation/acknowledgement may remain | Reconcile against durable operation state |
| Activated | The exact intended generation is active, or the existing tenant remains active with the intended overwrite committed | Do not repeat publication blindly |
| Acknowledged | Operation result is durably recorded and safe to return/replay | Idempotent replay returns the same completed result |

The implementation MUST define a durable, restart-readable record of the last committed phase and the operation's identity, target inventory, recovery location and outcome. In-memory progress and a directory existing on disk are not sufficient crash-recovery records.

### 3.1 Persisted journal phase vocabulary

The eight lifecycle states above are the **conceptual protocol lifecycle**. They are not the names or count of the persisted journal phases. The current durable journal has exactly eleven allowlisted phase values: eight non-terminal progress phases and three mutually exclusive terminal outcomes. The journal is created at `prepared` only after restore staging and preflight have completed and the required recovery evidence is available; planning, reservation and private staging are not separate persisted journal phases.

| Persisted journal phase | Restore mode | Meaning and boundary | Public status |
|---|---|---|---|
| `prepared` | Both | Durable operation record created after preflight; publication has not yet begun. | `staged` |
| `publishing` | Both | Publication is starting; the next target mutation is subject to the operation's generation or overwrite fence. | `publishing` |
| `books_published` | Both | Books database publication completed and its journal boundary was recorded. | `publishing` |
| `attachments_published` | Both | Attachment publication completed and its journal boundary was recorded. | `publishing` |
| `databases_published` | Both | ERP and enabled-module database publication completed. All data targets have been written before final Catalog completion. | `publishing` |
| `registered` | Restore-as-new only | The restored system has been registered in Catalog but is not yet activated. | `publishing` |
| `activated` | Restore-as-new only | The exact provisioning generation has crossed the activation boundary. Final result verification and acknowledgement remain. | `publishing` |
| `verified` | Both | Resulting tenant/system state and identity have been verified; durable terminal acknowledgement has not yet been recorded. | `verified` |
| `succeeded` | Both | Terminal success: publication and resulting state are verified. | `published` |
| `rolled_back` | Both | Terminal rollback: prior state or operation-owned target cleanup has been verified. | `rolled_back` |
| `manual_repair` | Both | Terminal fail-closed disposition: safe rollback/cleanup could not be established, or startup reconciliation quarantined an interrupted operation. The relevant generation/claims remain fenced. | `manual_repair_required` |

The normal restore-as-new sequence is `prepared → publishing → books_published → attachments_published → databases_published → registered → activated → verified → succeeded`. The same-tenant-overwrite sequence omits `registered` and `activated`: `prepared → publishing → books_published → attachments_published → databases_published → verified → succeeded`. A verified rollback or manual-repair disposition may instead terminate an operation from an applicable non-terminal phase. The terminal values are alternatives, not sequential steps.

On startup, an incomplete journal operation is reconciled fail-closed to `manual_repair` unless the narrow restore-as-new cleanup window has complete verified retirement proof; that specific case is closed as `rolled_back`. Startup does not automatically resume, adopt or roll back filesystem targets. The public status is a projection of these persisted values, not an additional journal state.

Keep this table aligned with `STATUS_BY_PHASE`, `PHASES`, the journal schema constraint and the status-projection tests in `src/models/catalog/restore-operation-journal.js`. Any change to the vocabulary or mapping must update this contract and the API/operator documentation in the same change.

### 3.2 Sequence diagram

### 3.1 Sequence diagram

The following is the required logical interaction. It shows the two restore modes separately because their recovery authority differs: restore-as-new is rolled back by exact resource ownership, while same-tenant overwrite is rolled back from a verified snapshot. The journal and startup-recovery interactions are normative requirements; their presence in this diagram does not imply they are implemented.

```mermaid
sequenceDiagram
    autonumber
    actor Caller
    participant Catalog
    participant Fence as Generation / Mutation Fence
    participant Journal as Durable Operation Journal
    participant Stage as Private Staging
    participant Snapshot as Recovery Snapshot
    participant Store as Catalog Storage
    participant Startup as Startup Reconciler

    Caller->>Catalog: Request restore
    Catalog->>Catalog: Build immutable plan and complete inventory
    Catalog->>Fence: Acquire exact generation claims or overwrite claim
    Fence-->>Catalog: Reservation and fencing authority
    Catalog->>Journal: Persist operation intent, mode, plan digest and claims
    Catalog->>Stage: Stage and validate archive
    Stage-->>Catalog: Verified staged payload
    Catalog->>Catalog: Preflight trust, destinations and identities

    alt Restore-as-new
        loop Each target mutation
            Catalog->>Fence: Revalidate generation and complete claims
            Fence-->>Catalog: Current fencing authority
            Catalog->>Store: Publish only operation-owned target
            Store-->>Catalog: Mutation result
            Catalog->>Journal: Persist completed boundary and inventory evidence
        end
        Catalog->>Store: Register system as non-operational
        Catalog->>Journal: Persist registration boundary
        Catalog->>Fence: Validate exact generation for activation
        Fence-->>Catalog: Generation still current
        Catalog->>Store: Activate generation (final publication boundary)
        Store-->>Catalog: Activation confirmed
    else Same-tenant overwrite
        Catalog->>Store: Close context and checkpoint SQLite
        Catalog->>Snapshot: Create snapshot of all targets and metadata
        Snapshot->>Snapshot: Verify manifest, digests and inventories
        Snapshot-->>Catalog: Verified recovery snapshot
        Catalog->>Journal: Persist snapshot location and manifest digest
        loop Each target mutation
            Catalog->>Fence: Revalidate overwrite mutation claim
            Fence-->>Catalog: Current fencing authority
            Catalog->>Store: Replace target under fence
            Store-->>Catalog: Mutation result
            Catalog->>Journal: Persist completed boundary and inventory evidence
        end
        Catalog->>Store: Commit intended metadata and audit state
        Store-->>Catalog: Overwrite state committed
    end

    Catalog->>Store: Verify complete resulting state and identity
    Catalog->>Journal: Persist terminal success / acknowledgement
    Catalog-->>Caller: Return acknowledged result

    alt Exception during publication or rollback
        Catalog->>Fence: Revalidate recovery authority and stop publication
        alt Restore-as-new
            Catalog->>Store: Remove only proven operation-owned resources
            Catalog->>Store: Preserve unowned content; verify all claims
            alt Cleanup completely verified
                Catalog->>Journal: Persist rolled-back / retired outcome
                Catalog->>Fence: Release claims
            else Cleanup incomplete or unowned content remains
                Catalog->>Journal: Persist manual-repair disposition
                Catalog->>Fence: Retain manual-repair fence
            end
        else Same-tenant overwrite
            Catalog->>Snapshot: Re-verify recovery snapshot
            alt Snapshot valid and rollback succeeds
                Catalog->>Store: Restore prior targets and metadata under fence
                Store->>Store: Verify exact prior inventory and state
                Catalog->>Journal: Persist rolled-back outcome
                Catalog->>Fence: Release mutation claim
            else Snapshot invalid or rollback fails
                Catalog->>Journal: Persist manual-repair disposition
                Catalog->>Fence: Retain manual-repair fence
            end
        end
        Catalog-->>Caller: Return original error and recovery disposition
    end

    opt Process termination / machine restart
        Startup->>Journal: Enumerate incomplete operations
        Startup->>Fence: Acquire recovery fence for exact operation
        Startup->>Journal: Verify operation identity and last durable phase
        Startup->>Snapshot: Verify snapshot when overwrite recovery requires it
        Startup->>Store: Reconcile actual targets against journal and plan
        Startup->>Journal: Persist manual-repair disposition
        Startup->>Fence: Fence every generation claim as manual_repair
        Startup->>Store: Leave target files and recovery evidence untouched
        Note over Startup,Store: No automatic filesystem rollback is attempted at startup
    end
```

**Reading the diagram:** every target mutation is fenced and followed by durable boundary evidence; success is acknowledged only after resulting-state verification; recovery claims are released only after verified rollback/cleanup. The current restart path durably journals publication phases and conservatively quarantines every incomplete operation at startup by fencing its complete generation claim set as manual_repair. It deliberately does not attempt automatic filesystem rollback. The journal/reconciler hard-termination matrix and a real Catalog restart/context-denial test have passed on macOS. These tests establish startup quarantine, not automatic filesystem recovery or hard termination inside every real restore writer.

## 4. Immutable plan and preflight

Before the first target mutation, the implementation MUST build and freeze a complete restore plan containing at least:

- operation ID and mode;
- source archive digest and source ERP/module identities;
- target tenant/system identity and target generation ID;
- all Books, ERP and module database destinations;
- each database's WAL, SHM and journal sidecar destinations;
- attachment root and every attachment destination;
- complete path-claim inventory and ownership mapping;
- complete storage-trust target inventory, including optional targets;
- intended Catalog metadata and pre-operation metadata where overwrite applies;
- recovery snapshot destinations and rollback targets;
- idempotency/request fingerprint where applicable.

Preflight MUST reject path collisions, symlinks, special filesystem objects, unsafe roots, incomplete claims, stale generations, existing restore-as-new destinations and incomplete trust evidence. It MUST NOT mutate any restore target.

A plan is an inventory and authority boundary, not merely a convenience data structure. The implementation MUST NOT add targets after preflight without rebuilding and re-verifying the complete plan.

## 5. Recovery evidence and snapshots

### 5.1 Same-tenant overwrite

Before the first overwrite target mutation, the implementation MUST create and verify a private, operation-owned recovery snapshot covering:

- Books, ERP and every module database;
- all corresponding SQLite sidecars;
- the complete attachment tree, including pre-existing operator-owned files;
- the pre-restore Catalog metadata required to restore the prior tenant state;
- explicit records for optional targets that were absent.

The snapshot MUST have a versioned manifest, deterministic inventory, file sizes, cryptographic digests and the original POSIX permission bits (`mode & 0o7777`) for every file and directory, including the root of each snapshotted directory. The manifest itself MUST be integrity checked. Snapshot creation MUST reject symlinks and non-regular filesystem objects and MUST refuse to adopt an existing recovery root. Rollback MUST restore and verify those permission bits. ACLs, extended attributes, ownership and other platform-specific metadata are explicitly outside the #862 acceptance contract.

SQLite contexts MUST be closed/checkpointed before the snapshot baseline is captured. The recovery point is the stable on-disk state after that lifecycle boundary, not an in-memory or partially checkpointed database image.

The snapshot MUST be verified before the first target write and verified again before it is used for rollback. A rollback MUST restore both presence and absence states, then verify every restored file, directory inventory, POSIX permission bit and metadata value before the prior system is returned to normal service. Rollback MUST NOT recursively remove a live directory tree: it restores known snapshot entries in place, preserves unknown entries, and fails closed to manual repair if the resulting inventory is not exact. An originally absent directory may be removed only with an empty-directory operation; non-empty content is preserved and fenced.

### 5.2 Restore-as-new

Restore-as-new MUST NOT overwrite an existing destination. Its recovery mechanism is ownership-based rollback rather than replacement from a prior tenant snapshot.

The operation MUST track each file and directory it actually creates. Cleanup MUST be constrained to that exact created-resource inventory and the exact provisioning generation. It MUST NOT recursively delete a directory merely because the path appears in the plan or claim inventory.

An operation-created directory may be removed only when it is empty after removal of operation-owned files. If unowned content is present, preserve it, retain the generation fence and require manual repair.

### 5.3 Snapshot retention

Recovery material MUST remain available until the operation reaches a verified terminal outcome. It MUST NOT be deleted merely because publication returned or a response was sent. For this release, successful-operation recovery snapshots are retained indefinitely; there is no automatic expiry or garbage collection. This intentionally favours recoverability over storage reclamation. Any future deletion mechanism must be separately authorised, audit the terminal journal state and snapshot identity, enforce a documented retention period, and be safe to retry. Manual deletion of recovery roots is not part of the supported restore workflow.

## 6. Publication and generation fencing

### 6.1 Restore-as-new

Every filesystem mutation MUST execute under a Catalog transaction that revalidates the exact provisioning generation and complete claim inventory. A stale owner MUST be unable to write after the generation has transitioned to another state.

All restored data MUST be written and verified before Catalog registration is made operational. Catalog registration and activation are separate protocol boundaries. Activation MUST be the final authoritative publication transition and MUST succeed only for the exact still-current generation with the complete expected claims.

The operation MUST NOT report success before activation and durable acknowledgement.

### 6.2 Same-tenant overwrite

The operation MUST acquire the existing tenant's `restore_overwrite` mutation claim and use its fencing token for every target mutation, context close/reopen and Catalog metadata/audit commit.

The existing tenant identity MUST remain bound to the same tenant. A restore MUST NOT create a second tenant identity or silently rebind the existing tenant to the archive's source identity.

The prior context MUST not be exposed as healthy until rollback has been verified or the intended new state has been fully committed and verified.

## 7. Failure matrix

Every publication boundary MUST have deterministic fault injection and an asserted disposition.

| Failure point | Restore-as-new disposition | Same-tenant overwrite disposition |
|---|---|---|
| Before reservation | Reject; no targets changed | Reject; no targets changed |
| After reservation, before staging completes | Remove private staging; verify reservation cleanup | Release unused mutation claim |
| After staging, before first target write | Remove staging; verify all target paths remain absent | Keep prior tenant unchanged; remove unused recovery material safely |
| After first database write | Remove only created files/directories; verify all claims | Restore verified snapshot under current mutation fence |
| After attachments publication | Remove only created targets; preserve unowned content | Restore database and complete attachment tree from snapshot |
| After all database/module writes | Remove only created targets; verify no operational Catalog row remains | Restore all prior database, sidecar, attachment and metadata state |
| After Catalog registration, before activation | Remove partial Catalog registration and owned targets; verify generation disposition | Not applicable as a new-generation registration boundary |
| After publication, before activation/acknowledgement | Reconcile durable phase; do not blindly replay | Reconcile durable phase and snapshot; do not blindly replay |
| During rollback/cleanup | Preserve unresolved resources; retain manual-repair fencing | Retain manual-repair fencing and recovery evidence |
| During process termination/restart | Startup reconciliation from durable operation journal | Startup reconciliation from durable operation journal and verified snapshot |

The test suite MUST include failures at each applicable boundary, including rollback itself failing. Tests MUST assert the exact prior/new bytes or inventories, metadata, Catalog rows, generation state, claim states, context availability and preservation of unowned sentinels.

## 8. Rollback and cleanup algorithm

A failure handler MUST:

1. Preserve the original operation error and collect cleanup/rollback errors without losing either.
2. Stop further publication and prevent normal use of a partially restored target.
3. Re-read and validate the exact operation, generation and claim ownership.
4. Close affected database contexts safely.
5. Perform only fenced, operation-owned rollback/cleanup mutations.
6. Verify the resulting filesystem state against the complete inventory.
7. Verify Catalog registration, identity bindings, generation state and every claim.
8. Release claims/retire the generation only when complete cleanup proof exists for every claim.
9. Otherwise transition or retain the generation in `manual_repair`, preserve unresolved evidence and make the target unavailable for ordinary use.
10. Record the final disposition and return the original failure with recovery details.

Best-effort unlink/rmdir calls are not proof of cleanup. A cleanup function returning without throwing is not proof either. The final decision MUST be based on a fresh inspection of every claimed path and an exact claim-level cleanup proof.

## 9. Crash and restart recovery

A JavaScript exception handler cannot recover from process termination, machine restart or power loss. Restart recovery therefore requires durable operation intent and phase records, not just in-process `catch` blocks.

Before restart recovery is considered implemented, the system MUST:

1. Persist an operation record before the first target mutation, bound to the operation ID, mode, generation/claim inventory and source digest.
2. Persist phase transitions in an order that allows startup to distinguish a mutation that did not begin from one that may have partially completed.
3. Persist the recovery snapshot location and manifest digest before overwrite publication begins.
4. On startup, enumerate incomplete operations and acquire the appropriate recovery fence before inspecting or mutating their targets.
5. Verify the operation record, generation, claims, snapshot manifest and every snapshot object before automatic recovery.
6. Reconcile actual target state against the recorded phase and complete inventory.
7. Roll back only when ownership and recovery evidence are complete and valid; otherwise quarantine/fence for manual repair.
8. Make recovery idempotent: interruption during recovery must be safe to retry.
9. Record a durable terminal outcome before removing recovery material or allowing an idempotent replay to report success.
10. Test hard process termination at each durable phase boundary and restart using a fresh Catalog process against the same data directory.

If the journal, snapshot or ownership proof is missing, inconsistent or corrupt, startup MUST NOT guess, delete targets or activate the system. It MUST preserve evidence and keep the affected generation unavailable pending manual repair.

The implementation MUST make startup reconciliation idempotent. It must distinguish a generation already safely retired by verified cleanup from a missing or inconsistent generation; it must not treat every retired generation as an unexplained failure. In particular, restore-as-new cleanup may durably retire a generation immediately before the restore journal records `rolled_back`. Startup may close this narrow crash window as `rolled_back` only when the generation carries a valid `provisioningRollback` proof with outcome `removed`, a valid timestamp, and an exact match between the proof's verified claim IDs and every released claim. A retired generation without that complete proof, or a retired generation for overwrite mode, remains a startup-blocking inconsistency.

**Current assurance status (2026-12-26):** the restore-specific journal and fail-closed startup quarantine are implemented on the #862 branch and the user has confirmed the focused macOS tests passed. The tests cover hard termination at seven durable journal phases for both restore modes, followed by reconciliation; they assert generation and claim fencing and preservation of any partially published fixture target. A separate subprocess test creates a real Catalog system, persists an incomplete restore journal, hard-terminates the process, restarts through the test Catalog factory (including required identity migration setup), and confirms startup fences the generation and every claim before `getSystemContext` can open the tenant. Startup leaves target files and recovery snapshots untouched; it does not automatically roll back or resume an interrupted operation. This is a safe manual-repair disposition, not automatic crash recovery. Exact aggregate test totals were not supplied, so none are asserted.

## 10. Idempotency and acknowledgement

The same idempotency key and request fingerprint MUST identify the same logical restore operation. Reuse with a different request fingerprint MUST be rejected. A replay of a completed operation MUST verify that the resulting system still has the expected identity and active state before returning the completed result.

A failed or interrupted operation MUST NOT be reported as completed merely because a matching reservation record exists. Acknowledgement MUST be based on the durable terminal operation outcome and verified generation/system state.

## 11. Security, privacy and operational controls

Recovery directories and manifests contain business data and MUST be private to the Entry service identity. They MUST be excluded from ordinary browsing, serving, indexing and backup export paths unless explicitly designed for that purpose. Logs MUST NOT contain database contents, attachment contents, credentials, password hashes, bearer tokens or other secrets.

Recovery material MUST have a documented retention and secure deletion policy. Manual-repair records MUST provide enough non-sensitive evidence for an operator to identify the affected operation, generation, paths/claim roles and reason for quarantine.

The protocol does not claim protection against the trusted Entry process UID, root or privileged administrators modifying the data directory outside the application's fencing model.

## 12. Verification and acceptance evidence

The protocol is complete only when evidence demonstrates:

- immutable complete planning and preflight rejection without mutation;
- snapshot integrity and exact restoration of present and absent targets;
- fencing at every target mutation and activation boundary;
- restore-as-new cleanup of every owned resource and preservation of unowned resources;
- same-tenant rollback and verified manual-repair disposition when rollback fails;
- Catalog metadata, identity, generation and claim-state correctness;
- idempotent acknowledgement and replay;
- hard process termination and fresh-process restart recovery at each durable boundary;
- platform-specific filesystem and SQLite lifecycle behaviour on supported operating systems.

Each verification record SHOULD identify commit SHA, exact command, platform/runtime, test names, pass/fail/skip totals and any limitations. A CI pass does not replace platform-specific tests where behaviour depends on SQLite, filesystem semantics, permissions or process lifecycle.

## 13. Implementation status and known gaps

The integrated `main` branch includes these building blocks:

- immutable restore plans and explicit target/claim inventories in `src/models/catalog/restore-plan.js`;
- private overwrite recovery snapshots, versioned manifests and digest/inventory verification in `src/models/catalog/restore-recovery.js`;
- generation-bound path claims and mutation fencing in `src/models/catalog/path-reservations.js`;
- overwrite rollback and restore-as-new owned-path cleanup in `src/models/catalog/catalog.js`;
- deterministic fault-injection tests in `test/integration/catalog/catalog-backup-restore.test.js`.

These are implementation components supported by the following focused macOS verification, which the user confirmed passed:

- Same-tenant overwrite rollback at four actual writer boundaries: after Books publication, after attachments publication, after database publication, and immediately before acknowledgement.
- Restore-as-new cleanup at five actual writer boundaries, including cleanup of operation-owned targets and preservation/fencing when unowned content is present.
- Overwrite rollback of file bytes, metadata, directory inventories and original POSIX permission bits (`mode & 0o7777`).
- An overwrite rollback test in which unowned content appears after the snapshot; the content remains untouched and the generation is fenced for manual repair.
- Durable journal/reconciler hard termination at seven journal phases for both restore modes, plus a real Catalog restart test that denies tenant-context access after startup quarantine.
- Journal reconciliation of the narrow restore-as-new cleanup-proof / `rolled_back` journal-update crash window, including negative proof cases.

The review of the actual restore writer ordering confirms each publication fault hook runs after its corresponding filesystem boundary and before the journal advances to the next phase. A process interruption in that interval therefore leaves a durable earlier phase; startup reconciliation conservatively quarantines the generation and all claims before tenant contexts can open. The hard-kill matrix exercises journal phases directly, not SIGKILL inside each individual filesystem writer. This is an explicit assurance limit, not a claim of automatic rollback.

Accepted retention policy:
1. Successful overwrite recovery snapshots are retained indefinitely. No automatic garbage collection or expiry is implemented. The user explicitly approved this policy. Any future reclamation requires a separate, explicitly authorised design and verification; see [#875](https://github.com/chrissherlock/entry/issues/875).

Automatic rollback/resume after restart remains intentionally unimplemented; the accepted safe disposition for interrupted publication is durable manual-repair quarantine.

### 13.1 Read-only restore status and audit inspection

The operator-facing inspection surfaces are:

- `GET /api/v1/catalog/restore-operations?limit=1..100` — Catalog-admin-only, read-only, `Cache-Control: no-store`. Returns the operation ID, restore mode, generation ID, ERP GUID, allowlisted lifecycle status/phase, safe disposition, terminal flag, interrupted flag and timestamps. The projection deliberately excludes plan JSON, absolute target/recovery paths, archive digests and recovery-manifest digests.
- `GET /api/v1/catalog/audit-events` — Catalog-admin-only append-only audit inspection. Restore audit events correlate actor, operator reason, operation ID/type, target system/generation identity and outcome. Rejected preflight attempts are recorded with audit outcome `denied`; they do not create a restore journal row because no prepared publication with verified recovery material exists.
- `GET /api/v1/catalog/audit-events/integrity` — verifies the append-only audit hash chain.

A reconciled interrupted operation is exposed as `status: manual_repair_required` with `interrupted: true` and a safe allowlisted disposition. This is visibility only. No automatic repair, stage adoption, resume, rollback or manual-repair mutation endpoint is exposed. Any repair must be separately authorised and evidence-driven; operator inspection must not mutate the target, generation claims, recovery snapshot or journal.

The status endpoint returns only the bounded most-recent journal projection. Operators requiring deeper forensic evidence must use the separately authorised local recovery procedure; raw plans and filesystem paths are not returned over the status API.

Issue #862 is complete and closed after its implementation, evidence and dependent PR stack were integrated. This protocol remains the authoritative restore contract; broader adoption by other Catalog lifecycle operations requires separately scoped work.

### 13.2 Cross-gate verification record — 26 December 2026

The restore identity, HTTP authority/status, collision/concurrency and failure-injection suites are reconciled in [the test-suite inventory](../testing/test-suite-inventory.md) and [the invariant matrix](../testing/test-invariant-matrix.md). Exact-head GitHub Actions CI for the completed implementation passed all eight required jobs on the merged restore stack: [AC-08.01 PR #881 / run #51886345121](https://github.com/chrissherlock/entry/actions/runs/51886345121), [AC-08.03 PR #883 / run #51887710493](https://github.com/chrissherlock/entry/actions/runs/51887710493), and [AC-08.04 PR #884 / run #51888345089](https://github.com/chrissherlock/entry/actions/runs/51888345089). AC-08.02 HTTP authority evidence is recorded in [#645](https://github.com/chrissherlock/entry/issues/645). The AC-08.04 exact PR-head commit was `e80a4083aa59b530e93b4e8de5d6dab497d6c6a3`; merge commit `67a406014ad85907be89d4fa108fef1b53d8fed8`. CI used `ubuntu-24.04` and pinned Node.js `v26.13.1`. Run summaries did not expose aggregate test-case totals; none are inferred. No local macOS run is claimed for this cross-gate record.

These CI runs establish the listed test and workflow results, not exhaustive process termination inside every filesystem writer. The explicit limitation and separately scoped follow-up [#805](https://github.com/chrissherlock/entry/issues/805) remain.

## 14. Change control

Changes to this protocol MUST be reviewed alongside the restore plan, generation/claim model, recovery snapshot format, mutation fences, fault-injection tests and issue acceptance criteria. A material change to recovery guarantees requires updating this document and the corresponding tests in the same change set.

Related implementation issues and PRs should link to this document and identify the exact sections they implement. This document must distinguish implemented controls, tested controls, and unverified requirements rather than silently promoting planned behaviour to fact.
