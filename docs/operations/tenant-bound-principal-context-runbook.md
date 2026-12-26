# Tenant-bound principal context — operator runbook

**Status:** Current operator guidance for the merged #643 tenant-bound identity controls. The documented bootstrap is an explicit database write and has not been run against a live database; its preconditions and test evidence do not authorise production execution.
**Owner:** Entry application operator.
**Related issues:** [#642 — Canonical tenant identity integrity](https://github.com/chrissherlock/entry/issues/642); [#643 — Propagate verified ERP tenant identity and typed principals through authentication context](https://github.com/chrissherlock/entry/issues/643); [#639 — Durable service-account identity](https://github.com/chrissherlock/entry/issues/639); [#645 — Clone/restore credential isolation](https://github.com/chrissherlock/entry/issues/645); [#939 — Remove all legacy shared-identity tokens and compatibility paths](https://github.com/chrissherlock/entry/issues/939).
**Authority contract:** Catalog/multi-database mode uses Catalog systems.erp_guid as canonical tenant identity and verifies the tenant database erp_metadata.erp_guid mirror. Single-database mode uses the immutable, audited erp_metadata.erp_guid row in the same Books SQLite database. Both modes produce the same typed tenantErpGuid/principalType/principalId envelope.

## 1. Purpose and safety boundary

Single-database mode has no Catalog systems row from which to resolve tenant identity. It therefore uses a singleton erp_metadata row stored in the same SQLite database as Books data.

The application may create the local identity table, audit table and immutability triggers as schema-only setup. It never creates the identity row automatically. A missing, malformed, ambiguous or audit-conflicting row prevents an authenticated request from receiving a trusted identity context.

This runbook describes an explicit operator bootstrap. The command generates the UUID itself and atomically records the operator and reason. It does not accept a caller-supplied GUID.

**Do not run this command against a Catalog-managed Books database, an ERP governance database, a production database, or any database whose ownership is uncertain.** The command rejects known Catalog databases, Books databases located under systems/ or erps/, and Books files registered in an ancestor Catalog. It also requires a recognisable Books schema.

No live database bootstrap was executed while implementing #643.

## 2. Tenant and principal authority

- **Catalog mode:** systems.erp_guid is the tenant authority. The tenant-local erp_metadata.erp_guid value is a mirror and must match; it must never override the Catalog value.
- **Single-database mode:** the validated singleton erp_metadata.erp_guid and matching bootstrap-audit row in the same Books database are authoritative. Normal startup may create schema-only guards but never generates or repairs the identity row.
- **Human:** supported as principalType human, with principalId from the authenticated tenant-local users.id.
- **Managed integration:** supported as principalType integration, with principalId from the authenticated tenant-local integrations.id; the API credential/token ID is not the principal ID.
- **Generic service token:** not a supported typed principal. It has no principalId; identity-context issuance is denied with TYPED_PRINCIPAL_REQUIRED, and Core membership is denied with CORE_PRINCIPAL_REQUIRED. Durable service-account identity remains owned by #639. Do not convert token ID, name or owner metadata into a principal.
- **Catalog Admin:** a separate platform authority. It is not a tenant ERP/Core principal and is rejected at those boundaries with CATALOG_ADMIN_NOT_TENANT_PRINCIPAL; use its dedicated Catalog Admin routes for platform administration.
- X-External-Actor is attribution metadata only. It never replaces or enters the trusted identity envelope.

## 3. Preconditions

Before running the command:

1. Confirm the target is the intended single-database Books SQLite file and is not managed by a Catalog.
2. Confirm the application is stopped and take a normal, independently verified backup using the approved operational backup procedure.
3. Confirm the target is an existing regular file and that no component of its absolute path traverses a symlink.
4. Confirm it contains the Books accounts, journal_entries and users tables.
5. Confirm there is no existing local identity row or conflicting erp_metadata schema. Do not manually edit or remove an existing identity to make the command succeed.
6. Identify the operator name to record and write a concise reason for the bootstrap.

If the file is not clearly eligible, stop. Do not copy a GUID from another database, infer identity from a slug/name/path/filename, or use this command as a repair tool.

## 4. Explicit one-time bootstrap

Run from the repository root, substituting the absolute path and operator details:

```sh
npm run identity:bootstrap-local -- --database "/absolute/path/to/books.db" --actor "operator identifier" --reason "Explicit initialisation of this single-database installation" --confirm
```

The --confirm flag is mandatory. --database, --actor and --reason are mandatory. The database path must be absolute. The command rejects unknown or repeated arguments, in-memory databases, missing/non-regular files, Catalog databases, Catalog-managed Books paths, and databases without the required Books tables.

The command:

- opens the existing database for read-only eligibility inspection before opening it writable;
- checks that the database file identity has not changed between inspection and the write;
- creates only the local identity/audit schema if both are absent;
- generates one UUIDv4 internally;
- inserts singleton erp_metadata(id=1, erp_guid, created_at, updated_at);
- inserts singleton erp_identity_bootstrap_audit(id=1, event_type, erp_guid, actor, reason, created_at);
- commits the identity and audit rows in one BEGIN IMMEDIATE transaction; and
- prints the generated GUID after successful commit.

The command does not create a missing database file, does not initialise a Books schema, does not change a Catalog record, and does not repair or replace an existing identity.

## 5. Durable audit and immutability

The bootstrap audit event is LOCAL_ERP_IDENTITY_BOOTSTRAPPED. It records the generated GUID, operator attribution, reason and timestamp. Both singleton rows are protected by database triggers against UPDATE and DELETE.

At request time, the resolver validates:

- the expected singleton table/column shape and id = 1 constraint;
- the presence of all identity and audit immutability triggers;
- exactly one identity row with id = 1;
- a canonical UUIDv4 value; and
- exactly one bootstrap audit row whose event and GUID match the identity row and whose operator/reason/timestamp are present.

The audit row is an independent consistency check. If an identity GUID is changed outside the normal application path, the resolver detects a mismatch and fails closed. Do not drop triggers or alter either row.

## 6. Repeat, interruption and failure behaviour

- **Repeat invocation:** Refused with ERP_IDENTITY_ALREADY_INITIALIZED; the existing GUID and audit record are not replaced.
- **Conflicting partial state:** Refused with ERP_IDENTITY_CONFLICT; no attempt is made to infer which value is correct.
- **Missing/malformed schema or missing guards:** Refused with an ERP_IDENTITY_* error; no automatic repair is attempted.
- **Failure during row/audit insertion:** The transaction rolls back both rows. The schema may remain because schema creation is a separate inert step; an empty identity/audit pair can be bootstrapped again after the failure is understood.
- **Unexpected file change during preflight:** Refused before bootstrap.
- **Application startup/request with no identity row:** Schema-only setup may occur, but authenticated requests fail with ERP_IDENTITY_MISSING. Startup does not generate or repair the GUID.

Do not delete an audit record, manually insert a replacement GUID, or retry after an unexplained partial state. Preserve the database and escalate through the identity-integrity review process.

## 7. Clone and restore boundary

Catalog clone-as-new and restore-as-new allocate fresh ERP and module GUIDs. A signed source-tenant erp2 token is rejected by the new target receiver with TENANT_IDENTITY_MISMATCH. Source Books sessions and service/API bearer tokens are not transferred as usable credentials: copied sessions/API tokens are cleared, copied accounts are disabled and password hashes discarded, copied integration principals are disabled, and webhook subscriptions are deactivated with signing secrets cleared. These controls are covered by the #645 clone/restore integration suites and the #643 AC-04.4 source-token replay regression.

Same-tenant recovery is distinct from clone/restore-as-new. It is permitted only for the exact active target and exact path generation with matching ERP/module identity maps; those identities and the path-generation ID remain unchanged. Tombstoned identities are terminal and cannot be overwritten or reactivated. See the canonical security contract, section 10, and its implementation evidence in section 3.

This runbook does not provide or authorise a single-database clone/restore command, Catalog migration, production clone/restore, overwrite, identity repair or tenant mutation. All #643/#645 verification described here used disposable fixtures; no live clone, restore or overwrite was performed.

## 8. Shared context-token cutover

The #939 cutover is complete and merged in PR #940. The only supported shared context token is erp2 with tokenVersion 2, signed using HMAC-SHA256 and carrying the canonical tenantErpGuid, principalType (human or integration) and positive decimal-string principalId, together with integer iat and exp claims.

- The verifier checks the exact token prefix/version, canonical compact/base64url encoding, signature, payload shape, tenant UUID, supported principal type/ID and issue/expiry times.
- Legacy erp1 tokens are rejected; they are not translated, upgraded or accepted through a compatibility path. Invalid, malformed, unsupported, expired or tampered tokens are rejected before authorisation.
- Leasing validates Bearer and X-Entry-Identity transports with the same verifier and independently resolves its receiving tenant before constructing an actor. A tenant mismatch returns TENANT_IDENTITY_MISMATCH.
- After a legacy/invalid-token rejection, authenticate again using the supported human-session or managed-integration flow and obtain a fresh erp2 token. Do not copy legacy claims, edit token contents or use a token issued for another tenant.

No token migration command exists or is needed: these context tokens are ephemeral bearer values, not durable database records. Never paste bearer tokens into tickets, logs or support messages.

## 9. Diagnose tenant and principal context failures

Use the returned error code to identify the failed trust boundary. Do not work around an identity failure by editing a database GUID, changing a token, attaching a request actor or substituting caller-supplied identity fields.

| Error code | Meaning / boundary | Safe operator response |
|---|---|---|
| ERP_IDENTITY_MISSING | Required Catalog mirror or local identity row/schema is absent. | Stop authenticated use. For a clearly eligible single-database legacy Books file only, follow the explicit bootstrap preconditions in sections 3–6. Do not bootstrap a Catalog-managed database or infer an identity. |
| ERP_IDENTITY_MALFORMED, ERP_IDENTITY_CONFLICT, ERP_IDENTITY_MISMATCH | Identity metadata, singleton/audit state or Catalog-to-ERP mirror is invalid or inconsistent. | Preserve the database and logs; do not edit rows, drop guards, copy a GUID or retry as a repair. Escalate through the identity-integrity review process. |
| ERP_IDENTITY_ALREADY_INITIALIZED | The one-time local bootstrap has already been completed. | Do not rerun or replace the existing identity. Verify the audit record and stop if the target was unexpected. |
| RECEIVER_TENANT_UNAVAILABLE | Leasing cannot independently resolve a valid receiving tenant identity. | Check the receiver trusted resolver configuration and tenant availability. Do not accept the token without receiver-side resolution or supply a guessed GUID. |
| TENANT_IDENTITY_MISMATCH | The signed token tenant differs from the independently resolved receiver tenant. | Treat as a cross-tenant credential/context rejection. Authenticate to the intended tenant and request a fresh token; never replay the source token against another tenant. |
| INVALID_IDENTITY_TOKEN | Token is malformed, unsupported, expired, incorrectly signed or legacy. | Authenticate again and obtain a fresh erp2 token. Do not edit or translate the token. |
| TYPED_PRINCIPAL_REQUIRED | The identity-context issuer has no supported human or managed-integration principal. | Use an authenticated human session or managed-integration bearer where authorised. Generic service tokens are not eligible. |
| CORE_PRINCIPAL_REQUIRED | A generic service token attempted Core membership/authorisation. | Stop; token ID/name/owner metadata cannot create Core identity. Durable service-account support is owned by #639. |
| CATALOG_ADMIN_NOT_TENANT_PRINCIPAL | A Catalog Admin session attempted a tenant ERP/Core identity path. | Use a tenant human session for tenant work; use dedicated Catalog Admin routes for platform administration. |
| PRINCIPAL_CONTEXT_MISMATCH | The authenticated actor does not match the trusted typed principal envelope. | Reauthenticate as the intended tenant-local human or managed integration. Do not attach or substitute an actor manually. |

Safe diagnostics must not disclose bearer tokens, token signatures or credential secrets. Record the error code, request/correlation ID, operating mode and non-secret operational context only.

## 10. Verification and implementation evidence

The single-database implementation and bootstrap command were merged in PR #938 as ac27e4bbc10f2a16e21ae5d5c5fe3bf7645fae4a; exact-head required CI #51930944839 and full-suite profiling #51930944835 passed. The suite covers schema-only startup, missing-row request denial, malformed schema/metadata rejection, explicit bootstrap, human and managed-integration binding, caller-supplied identity rejection, immutable identity/audit rows, unexpected GUID change detection, atomic rollback and process-kill interruption, CLI confirmation, ineligible database refusal, repeat refusal, Catalog-managed path refusal and symlinked-path refusal.

The shared erp2 cutover was merged in PR #940 (CI #51933414352); receiver tenant binding, trusted-envelope enforcement and clone/restore replay boundaries were verified in PRs #941, #944 and #945. AC-05.1–AC-05.3 are verified in PRs #946, #949 and #950. The canonical contract and test evidence are linked from issue #643.

A passing test suite does not authorise running the bootstrap command against an operational database. No live database bootstrap, clone, restore, overwrite or identity repair was performed.