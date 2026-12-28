# ADR-0022: Durable Catalog Security Audit Events

- **Status:** Accepted; coverage hardening tracked by #216
- **Date:** 2026-12-20
- **Extends:** [ADR-0021](0021-catalog-database-inventory-and-read-api.md)
- **Related:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md)
- **Tracks:** Catalog audit subsystem implementation following PRs #210 and #213.

## Context

ADR-0021 establishes a privileged Catalog database inventory and a narrowly scoped read credential. The inventory and its credential lifecycle are security-sensitive, and the pre-existing alpha audit table is being replaced outright because it lacks structured authentication and authorization outcomes, immutable event history, integrity verification, searchable audit access, and complete export.

Catalog administrators need to establish who accessed or changed Catalog resources, how they authenticated, what action was attempted, whether it succeeded, and which request it belonged to. The audit trail must not become a route for leaking bearer secrets or tenant data. Audit access itself is privileged and must also be recorded.

## Decision

### Dedicated event store

- Store structured Catalog audit events in the Catalog database, separate from tenant databases. The structured event stream is the sole Catalog audit source of truth.
- Each event contains a monotonic ID, UTC timestamp, actor identity, authentication method, action, target, outcome, reason code, request ID, source IP, user-agent, sanitised details, previous hash and event hash.
- Outcomes are success, denied or failure. Unauthenticated principals are represented explicitly; raw credentials are never actor identifiers.
- Existing Catalog audit rows are migrated into structured events on startup, preserving their actor, action, target, details and timestamp; the legacy table is then dropped. All Catalog mutation audit writes append only structured events.

### Immutability and integrity

- SQLite triggers reject UPDATE and DELETE on the structured event table through normal SQL access.
- Event hashes are SHA-256 over a canonical representation of the event and its predecessor hash.
- Appends acquire a write transaction before reading the chain head, serialising concurrent writers.
- The integrity endpoint verifies the full chain and reports the first mismatch.
- This is tamper-evidence, not cryptographic protection against an operator who controls the database file and can rewrite the database and chain. Independent immutable archival is required for stronger assurance.

### Coverage and access

- Catalog authentication failures and authorization denials are recorded at the boundary that rejects the request, including Catalog Admin password failures, disabled-account attempts, invalid Catalog inventory bearer credentials and authorization failures before controller execution.
- Successful Catalog Admin login and logout, and observed session expiry/disablement, emit session lifecycle events. Session credentials are never recorded.
- Catalog API requests record their outcome and request metadata. Inventory reads, Catalog mutations, read-token lifecycle actions, and audit search/export/integrity access are included.
- Catalog-owned metadata mutations listed in the implementation's `atomicCatalogMutations` contract commit their state change and structured event in one `BEGIN IMMEDIATE` transaction. Read-token create/revoke retain their own transaction boundary.
- Cross-resource workflows that modify Books/module databases or filesystem artifacts are not covered by a single SQLite transaction. Their event and recovery semantics must be evaluated individually; the local Catalog transaction must not be described as making those external side effects atomic.
- Audit query, export and integrity endpoints require a Catalog Administrator session. The inventory-only catalog.systems.read bearer credential must never read or export audit records.
- Search is bounded and cursor-paginated. Export streams all matching records as NDJSON in bounded pages.
- Responses containing audit data use Cache-Control: no-store.
- Sensitive detail keys are recursively redacted. Secrets, passwords, cookies, bearer values, token hashes and connection strings must not be persisted.

### Cross-system package-promotion events

Catalog-wide `package.promote_*` events are a metadata-only record of a promotion, not a copy of the tenant configuration diff. Their details may contain package ID/version, stage transition, backup filename, aggregate and per-section counts, and fixed changed-field labels. They must not contain package titles or notes, raw diff sections, before/after values, account or department labels, descriptions, recurring journal-line memos, line objects, or free-form warning text. Do not rely on generic key-based redaction to enforce this boundary.

Detailed configuration changes remain in the target tenant's migration audit and in the package diff returned to an appropriately authorised package workflow. This separation is intentional: tenant-local evidence retains the detail needed to review the migration, while the privileged Catalog stream exposes only cross-system operational metadata.

### Retention

- The live Catalog audit stream is retained indefinitely by default; there is no API purge operation.
- Operators export the complete event stream to independently controlled immutable storage and apply documented retention, access, encryption, backup and restore controls there.
- Configurable in-database retention is deferred until jurisdictional and contractual requirements are known. Any future policy must preserve verifiable chain continuity and be introduced through a new ADR.

## Explicit atomicity boundary

The Catalog SQLite transaction can guarantee atomicity only for state stored in the Catalog database. It cannot atomically commit filesystem changes or writes to Books, ERP Governance, or satellite databases. Workflows such as system provisioning, cloning, backup/restore, package application/promotion, and tutorial reset require a durable cross-resource intent/outbox and restart reconciliation before claiming all-or-nothing audit semantics. Until that protocol exists, their operational events are emitted by the workflow and API boundary, but a crash between external side effect and event append remains a recovery gap.

## Consequences

### Positive

- Catalog security events have a consistent, queryable schema and explicit outcomes.
- Token and Catalog administration activity can be investigated by actor, action, outcome and request.
- Ordinary application paths cannot edit or delete historical events.
- Hash-chain verification detects accidental or partial tampering.
- Audit reads and exports are themselves visible.

### Trade-offs and limitations

- The Catalog database grows over time because live events are not purged.
- Hash-chain appends serialise on the Catalog SQLite writer lock.
- A local hash chain alone cannot defeat a privileged database owner who can rewrite the entire file.
- Off-host immutable archival remains an operational responsibility; this ADR does not claim that Entry itself configures a customer's WORM storage.

## Event lifecycle

```mermaid
flowchart TD
  A[Catalog request] --> B{Authenticate}
  B -->|Rejected| C[Append denial]
  B -->|Accepted| D{Authorize}
  D -->|Denied| E[Append denial]
  D -->|Allowed| F[Execute operation]
  F --> G[Append success or failure]
  C --> H[(Catalog audit event store)]
  E --> H
  G --> H
  H --> I[Search / export / verify]
  I --> J[Independent immutable archive]
```

## Hash-chain integrity

```mermaid
flowchart LR
  A[Genesis] --> B[Event 1]
  B --> C[Event 2]
  C --> D[Event N]
  D --> E[Full-chain verification]
  E -->|Valid| F[Verified head hash]
  E -->|Invalid| G[First mismatching event]
```

## API contract

- `GET /api/v1/catalog/audit-events`
- `GET /api/v1/catalog/audit-events/export`
- `GET /api/v1/catalog/audit-events/integrity`

All require Catalog Administrator authentication. See [Catalog audit operations](../operations/catalog-audit-guide.md).
