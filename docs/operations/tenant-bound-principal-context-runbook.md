# Tenant-bound principal context — single-database bootstrap runbook

**Status:** Implemented on the #643 single-database identity branch; verify against the merged release before using against an operational database.
**Owner:** Entry application operator.
**Related issues:** [#643 — Propagate verified ERP tenant identity and typed principals through authentication context](https://github.com/chrissherlock/entry/issues/643); [#939 — Remove all legacy shared-identity tokens and compatibility paths](https://github.com/chrissherlock/entry/issues/939).
**Authority contract:** The single-database erp_metadata.erp_guid row is the immutable identity of that local installation. It is not a Catalog tenant record and is not used as authority in Catalog/multi-database mode.

## 1. Purpose and safety boundary

Single-database mode has no Catalog systems row from which to resolve tenant identity. It therefore uses a singleton erp_metadata row stored in the same SQLite database as Books data.

The application may create the local identity table, audit table and immutability triggers as schema-only setup. It never creates the identity row automatically. A missing, malformed, ambiguous or audit-conflicting row prevents an authenticated request from receiving a trusted identity context.

This runbook describes an explicit operator bootstrap. The command generates the UUID itself and atomically records the operator and reason. It does not accept a caller-supplied GUID.

**Do not run this command against a Catalog-managed Books database, an ERP governance database, a production database, or any database whose ownership is uncertain.** The command rejects known Catalog databases, Books databases located under systems/ or erps/, and Books files registered in an ancestor Catalog. It also requires a recognisable Books schema.

No live database bootstrap was executed while implementing #643.

## 2. Preconditions

Before running the command:

1. Confirm the target is the intended single-database Books SQLite file and is not managed by a Catalog.
2. Confirm the application is stopped and take a normal, independently verified backup using the approved operational backup procedure.
3. Confirm the target is an existing regular file and that no component of its absolute path traverses a symlink.
4. Confirm it contains the Books accounts, journal_entries and users tables.
5. Confirm there is no existing local identity row or conflicting erp_metadata schema. Do not manually edit or remove an existing identity to make the command succeed.
6. Identify the operator name to record and write a concise reason for the bootstrap.

If the file is not clearly eligible, stop. Do not copy a GUID from another database, infer identity from a slug/name/path/filename, or use this command as a repair tool.

## 3. Explicit one-time bootstrap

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

## 4. Durable audit and immutability

The bootstrap audit event is LOCAL_ERP_IDENTITY_BOOTSTRAPPED. It records the generated GUID, operator attribution, reason and timestamp. Both singleton rows are protected by database triggers against UPDATE and DELETE.

At request time, the resolver validates:

- the expected singleton table/column shape and id = 1 constraint;
- the presence of all identity and audit immutability triggers;
- exactly one identity row with id = 1;
- a canonical UUIDv4 value; and
- exactly one bootstrap audit row whose event and GUID match the identity row and whose operator/reason/timestamp are present.

The audit row is an independent consistency check. If an identity GUID is changed outside the normal application path, the resolver detects a mismatch and fails closed. Do not drop triggers or alter either row.

## 5. Repeat, interruption and failure behaviour

- **Repeat invocation:** Refused with ERP_IDENTITY_ALREADY_INITIALIZED; the existing GUID and audit record are not replaced.
- **Conflicting partial state:** Refused with ERP_IDENTITY_CONFLICT; no attempt is made to infer which value is correct.
- **Missing/malformed schema or missing guards:** Refused with an ERP_IDENTITY_* error; no automatic repair is attempted.
- **Failure during row/audit insertion:** The transaction rolls back both rows. The schema may remain because schema creation is a separate inert step; an empty identity/audit pair can be bootstrapped again after the failure is understood.
- **Unexpected file change during preflight:** Refused before bootstrap.
- **Application startup/request with no identity row:** Schema-only setup may occur, but authenticated requests fail with ERP_IDENTITY_MISSING. Startup does not generate or repair the GUID.

Do not delete an audit record, manually insert a replacement GUID, or retry after an unexplained partial state. Preserve the database and escalate through the identity-integrity review process.

## 6. Clone and restore boundary

Any future single-database clone-as-new or restore-as-new workflow must receive a fresh local tenant GUID and must not import usable source credentials, sessions or bearer tokens. Same-tenant recovery is permitted only under the exact identity/generation checks defined by the accepted #642 contract. Tombstoned identities are never reactivated.

This runbook does not authorise a clone, restore, overwrite, Catalog migration, production mutation or identity repair.

## 7. Shared context-token cutover

The supported signed shared-identity context token is the tenant-bound typed-principal format defined in `devdocs/security/tenant-bound-principal-context.md`. A token is issued only after fresh authentication has resolved the tenant GUID and principal ID from trusted server-side records.

During the #939 cutover:
- Existing legacy context bearer tokens are rejected; they are not translated or upgraded.
- A stale-token rejection requires the caller to authenticate again through the supported human-session or integration flow and request a fresh context token.
- The token's tenant GUID and typed principal claims are signed. A receiver must validate the signature, version, expiry and claims before constructing an actor, then compare the tenant claim with its independently resolved tenant.
- Bearer and `X-Entry-Identity` transports have identical validation requirements. No prefix-based compatibility dispatch is supported.
- Do not copy legacy descriptive claims into a new token, manually edit token contents, or treat a successful signature check as proof of tenant authorisation.

The #939 implementation is in progress. Until its exact-head verification and parent acceptance are recorded, treat the cutover as not yet released. This runbook does not provide a token migration command because these context tokens are ephemeral bearer values rather than durable database records.

## 8. Verification and implementation evidence

The implementation is covered by test/integration/books/local-erp-identity.test.js and included in npm run test:erp-identity. The suite covers schema-only startup, missing-row request denial, malformed-schema startup rejection, malformed/duplicate metadata rejection, explicit bootstrap, human principal binding, caller-supplied header/query identity rejection, immutable identity/audit rows, unexpected GUID change detection, atomic rollback and process-kill interruption, CLI confirmation, ineligible database refusal, repeat refusal, Catalog-managed path refusal and symlinked-path refusal.

Use the exact-head CI evidence linked from issue #643 before treating the implementation as released. A passing test suite does not authorise running this command against a live database.