# ERP Tenant Identity Repair — Operator Runbook

- **Status:** Operator safety guidance; internal alpha repair mechanism is implemented and verified, but external invocation is not implemented and real-database repair remains disabled
- **Date:** 2026-12-26
- **Applies to:** Catalog Administrators and authorised support operators
- **Governing decisions:** [ADR-0023](../adr/0023-erp-tenant-identity-verification-and-exceptional-repair.md), [ADR-0024](../adr/0024-catalog-erp-identity-repair-operator-interfaces.md)
- **Normative evidence policy:** [ERP Tenant Identity Repair Evidence Policy](../../devdocs/security/erp-tenant-identity-repair-evidence.md)
- **Tracking:** [Issue #646](https://github.com/chrissherlock/entry/issues/646)

## 1. Important current limitation

**Do not attempt a real-database identity repair.** The internal Catalog repair service and its isolated alpha mechanism verification are complete, including rollback, immutable receipt/audit linkage and process-restart reconciliation. The supported HTTP endpoint, CLI command and operator scripts do not exist. Real-world Level A/Level B evidence-source qualification is deferred until after release, and any repair against a real ERP database must remain disabled and fail closed until that qualification is complete.

This document records the safe operator workflow and the requirements for the future interface. It is not a set of executable repair instructions. Do not call internal JavaScript modules, edit SQLite files, or use ad hoc SQL to change `erp_metadata.erp_guid`.

## 2. When to use this runbook

Use this runbook when an existing ERP database fails the Catalog-to-ERP tenant identity check, including errors classified as missing, malformed or mismatched identity.

An identity error is a security/data-integrity stop condition, not a prompt to retry with a different tenant, rewrite metadata or restore over the database.

### Immediate response

1. Stop the operation that encountered the identity error. Do not repeatedly retry normal open.
2. Record the safe error code, request/trace ID, Catalog-local system record reference and time.
3. Preserve the affected files and logs. Do not rename, copy, replace, delete or edit the database as an attempted fix.
4. Do not expose the conflicting ERP GUID, database path, evidence contents, credentials or another tenant's information in a general support ticket.
5. Escalate to a Catalog Administrator for controlled investigation.
6. If a backup or snapshot is needed for investigation, use a documented SQLite/WAL-consistent procedure. A raw copy of a live WAL-mode database file is not sufficient evidence of a consistent database state.

## 3. Establish the target without changing it

The intended target is the immutable Catalog system record, not a filesystem path, slug, display name or caller-supplied ERP GUID.

The future diagnostic interface must report only the safe Catalog-local identifiers and status appropriate to the caller. A privileged Catalog security/audit administrator may have access to more detailed before/after identity evidence under ADR-0022 and the evidence policy.

Before any future repair request is considered, the operator must establish:

- the exact Catalog system record ID;
- the current canonical ERP GUID and non-reusable path/identity generation from Catalog;
- that the Catalog system is still ACTIVE and has not been tombstoned, superseded or replaced;
- the current path-generation lifecycle state, including whether the existing generation is quarantined as `manual_repair`;
- the safe identity error category and correlated trace/request ID; and
- whether another mutation, restore, clone or recovery operation is in progress.

A `manual_repair` quarantine is not permission to bypass the fence. It is only eligible for the distinct, explicitly authorised repair operation. Tombstoned or superseded generations are not eligible.

## 4. Evidence assessment

The repair evidence policy defines three levels. Operators must not reclassify evidence based on convenience.

| Level | Meaning | Operational disposition |
|---|---|---|
| **A — Independently attested** | Trusted external authority binds the exact Catalog system, generation and current database contents. | Preferred; admissible only after server-side verification. |
| **B — Independently corroborated** | Multiple genuinely independent sources corroborate tenant identity and provenance, and the current database contents are bound. | Weaker assurance; requires explicit acknowledgement and approval by a different Catalog Administrator. |
| **C — Unsubstantiated** | Assertion, path/name, database-local value, unsigned manifest alone, dependent sources, conflict, stale/incomplete material or unverifiable evidence. | Reject; never repair. |

### Required evidence properties

For Level A or Level B, the server must verify:

- immutable Catalog system ID, canonical ERP GUID and applicable generation;
- defensible provenance from the original tenant identity to the database being considered;
- a fresh transactionally consistent snapshot/digest of the actual database contents, including WAL-visible committed state, or a complete verifiable state chain;
- current ACTIVE lifecycle and generation;
- issuer/source identity, evidence version, integrity, freshness and revocation/conflict status; and
- the applicable approval and acknowledgement controls.

A database hash proves content equality to a referenced snapshot; it does not, by itself, prove tenant ownership. The existing backup manifest or Catalog audit stream is not sufficient alone. See the normative evidence policy for full rules.

**Alpha test fixtures are not operator evidence.** Synthetic Level A/B/C fixtures exist only for isolated tests. They must never be supplied to production or treated as evidence that a real database belongs to a tenant.

## 5. Approval and authority

A future repair request requires:

- an authenticated Catalog Administrator session;
- server-derived actor identity and server-side target resolution;
- an explicit operation and mandatory reason;
- immutable, server-resolved evidence references;
- Level B weaker-assurance acknowledgement and distinct-principal approval where applicable; and
- durable mutation fencing and audit.

The inventory-only `catalog.systems.read` credential, tenant sessions and tenant integration tokens cannot authorise repair. A script, local administrator shell, database owner or filesystem permission does not substitute for Catalog Admin authority.

## 6. Future invocation interfaces — not yet available

The accepted design defines one canonical HTTP command:

`POST /api/v1/catalog/systems/:id/erp-identity/repair`

The endpoint is not currently mounted. Do not send requests to it or assume it is available.

The proposed CLI shape is:

`entry catalog erp-identity repair --system-id <catalog-system-id> --evidence-ref <immutable-evidence-ref> --reason "<reason>"`

This is illustrative only; no such command is currently installed. Final syntax, evidence transport, confirmation prompts and exit codes will be documented after implementation.

Future shell/Node scripts may assist with read-only inspection, evidence-package preparation, invocation through the supported CLI/API, operation reconciliation and audit verification. They must never update SQLite directly or bypass the HTTP authority boundary.

## 7. Post-operation verification — future workflow

When the supported interface exists and all production gates are satisfied, the operator must verify:

1. the operation reached `completed`, not merely accepted, pending or indeterminate;
2. the operation ID resolves to exactly one immutable ERP receipt;
3. the receipt matches the Catalog prepare and completion events, target generation, evidence package/version/digest, assurance level and before/after identity;
4. exactly one linked completion event exists;
5. the Catalog audit hash chain verifies;
6. the path-generation is active only after successful receipt-backed audit completion;
7. no business data or unrelated metadata changed; and
8. the resulting status and evidence references are retained in the authorised operational record.

A timeout, process interruption or `committed_audit_pending` result is not proof of failure and is not permission to submit a new repair. Reconcile the existing operation by its operation/receipt ID. Never blindly retry the identity update.

## 8. Prohibited recovery shortcuts

Do not:

- update `erp_metadata.erp_guid` manually;
- run an ad hoc SQL statement or one-off script against Catalog/ERP databases;
- use `restore_overwrite`, `cleanup` or another mutation claim as a substitute for `erp_identity_repair`;
- disable triggers, audit checks, path-generation fencing or evidence validation;
- use a tenant bearer token or inventory-read credential as Catalog Admin authority;
- treat a backup hash, unsigned manifest, path, slug, name, screenshot or operator assertion as proof of ownership;
- re-enable a tombstoned or superseded generation;
- use synthetic test keys, fixtures or test resolvers outside isolated test runs; or
- perform a real-database repair before post-release evidence qualification and the applicable release/operational approval.

## 9. Implementation and readiness checklist

| Capability | Current state |
|---|---|
| Canonical evidence and assurance policy | Documented |
| Catalog Admin authority and audit contract | Documented |
| Transaction, receipt and reconciliation design | Documented |
| Internal Catalog repair service | Implemented; AC-05.5 accepted for isolated alpha mechanism verification |
| Failure/rollback and process-restart proof | Verified with synthetic test-only fixtures and disposable databases |
| HTTP endpoint and OpenAPI contract | Designed; not implemented |
| CLI command | Designed; not implemented |
| Read-only operator scripts | Proposed; not implemented |
| Real-world evidence-source qualification | Deferred until after release |
| Real-database repair | Disabled; must fail closed |

The API, CLI and helper-script implementation is follow-on work tracked separately in [#903](https://github.com/chrissherlock/entry/issues/903), under #772. The AC-05.5 mechanism prerequisite is satisfied; the external interfaces are still not implemented. Real-world evidence-source qualification remains a separate post-release prerequisite even after those interfaces exist.

## 10. Change history

- **2026-12-26:** Initial runbook. Documents safe identity-mismatch response, evidence levels, authority controls, prohibited shortcuts and the future API/CLI workflow. Explicitly records that no external invocation interface is implemented and real-database repair remains disabled.
- **2026-12-26:** Reconciled after AC-05.5 acceptance: isolated rollback, receipt/audit and process-restart mechanism verification is complete; real-world evidence qualification remains deferred and external invocation remains unimplemented.
