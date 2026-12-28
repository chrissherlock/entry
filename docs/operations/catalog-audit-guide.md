# Catalog audit operations

## Purpose and trust boundary

The Catalog database inventory is a privileged cross-system view. Catalog audit events provide a durable record of Catalog administration, authentication and authorization outcomes, inventory access, and audit-record access. The audit store lives in the Catalog database and is separate from tenant accounting audit data.

Only a Catalog Administrator session may search, verify, or export the audit trail. The catalog.systems.read bearer credential remains inventory-only and cannot access audit endpoints.

## Event contents

Each event records:

- monotonically assigned event ID and UTC timestamp;
- actor identifier and display principal (or an explicit anonymous/unverified principal);
- authentication method;
- action, target type and target identifier;
- success, denial, or failure outcome and a stable reason code;
- request/correlation ID, source IP and user-agent;
- sanitised structured details;
- previous-event hash and current SHA-256 event hash.

Credential secrets, bearer values, cookies, password values, token hashes and connection strings must never be recorded. Sensitive fields are recursively redacted before persistence. Avoid placing personal or business-sensitive payloads in event details.

## API

All routes are under /api/v1/catalog and require a Catalog Administrator session:

| Method | Path | Purpose |
|---|---|---|
| GET | /audit-events | Search events; supports actor, action, outcome, from, to, limit and cursor filters |
| GET | /audit-events/export | Stream the complete matching event set as NDJSON, in bounded pages |
| GET | /audit-events/integrity | Verify the complete hash chain |

Responses are marked Cache-Control: no-store. Page size is capped at 500. Export streams pages until exhausted rather than silently truncating at the first page. Event search and export access are themselves recorded after the response completes, so the access event appears in the next query/export.

## Package-promotion event data boundary

Catalog-wide `package.promote_*` events are metadata-only. They may record package ID/version, stage transition, backup filename, aggregate/per-section counts, and fixed changed-field labels. They must not include package titles or notes, raw configuration diffs, before/after values, item labels, descriptions, recurring journal-line memos, line objects, or free-form warning text. A package title is tenant-supplied text and must not be copied into the event target label.

The detailed diff remains available in the target tenant's migration audit and in the result of the authorised package promotion workflow. Catalog audit search and NDJSON export must expose the same metadata-only event; sanitisation is not a substitute for constructing the event from an explicit allowlist.

## Integrity and immutability

SQLite triggers reject ordinary UPDATE and DELETE operations against catalog_audit_events. Each event hash includes the previous event hash and a canonical representation of the event fields. The integrity endpoint recomputes the chain and reports the first mismatch.

This is tamper-evidence, not protection against a database owner who can replace the database, drop triggers, or rewrite the entire chain. For stronger assurance, export NDJSON regularly to independently controlled, access-restricted, immutable/WORM storage and retain the export's integrity result and head hash separately from the Catalog host.

## Security-sensitive event coverage

The current Catalog model emits structured events for:

- authentication: Catalog Admin password failure, disabled-account attempt, successful login, logout, and session expiry/disablement;
- authorization: Catalog Admin and inventory-scope denials, including invalid/expired/revoked Catalog inventory bearer credentials;
- credentials and administrators: read-token creation/revocation, administrator creation/update/enable/disable, and password changes;
- Catalog configuration and registry: global settings, default system, module enablement, archive/tutorial/environment/pipeline state, pipeline creation/deletion, and TEST verification;
- operational API access: inventory, audit search/export/integrity, and Catalog API request outcomes;
- lifecycle workflows: system create/clone/delete/restore, package import/promotion, backup and tutorial reset events where their workflow reaches the event append;
- tutorial factory-reset request outcomes: a dedicated request-level event distinguishes tutorial self-service, Catalog Administrator single-target and Catalog Administrator batch attempts; successful operations also retain target-specific lifecycle events. Denied self-service requests record only the server-resolved active tutorial target, never a caller-supplied cross-system target; denied administrator requests record no unverified target IDs.

Low-risk read-only Catalog lookups that do not expose privileged cross-system inventory or audit data are not individually model-audited; route-level request instrumentation remains the coarse access record.

## Transaction and failure semantics

- Event append operations acquire a SQLite write transaction before reading the current chain head, serialising concurrent appends.
- Existing Catalog mutations append only a structured event. On startup, any rows in the former alpha `catalog_audit_logs` table are converted in ID order, preserving their timestamps and metadata, then that table is dropped.
- Read-token creation and revocation remain atomic with their audit records.
- Catalog-owned metadata mutations wrapped by the model's `atomicCatalogMutations` contract commit their Catalog database changes and structured event in one transaction. If the event insert fails, the mutation rolls back.
- Catalog Admin login creates the session and success event in one transaction. Logout and observed session expiry/disablement delete the session and append the corresponding event in one transaction. Failed password attempts append a denial event before returning the authentication error.
- Authentication and authorization denials rejected before controller execution are recorded by the authentication/authorization boundary where possible.
- Tutorial reset denials reached by the route are recorded as `catalog.tutorial_factory_reset_attempt` with the authenticated actor, authority class, operation type, target scope, outcome, reason code and request correlation. For a denied tutorial-user cross-system attempt, the event identifies only the user's authenticated active tutorial system; it never stores the requested foreign system ID or label. Administrator target IDs are added only after the model has resolved and committed an authorised target set.
- Audit write failures must be surfaced for covered security-sensitive mutations; the transaction must roll back the Catalog state change.
- **Cross-resource limitation:** system provisioning, cloning, package promotion/application, backup/restore, and tutorial reset can modify filesystem or non-Catalog databases. SQLite cannot atomically commit those effects with the Catalog event. These workflows currently emit structured events, but crash consistency across all resources is not guaranteed. A durable intent/outbox plus restart reconciliation is required before claiming atomicity for them.
- Post-response request instrumentation is best-effort and must not corrupt an already completed HTTP response.

## Retention and archival policy

Catalog audit events are retained indefinitely in the live Catalog database by default. There is no application/API purge operation; UPDATE and DELETE are blocked. This avoids silently expiring security evidence while Entry's regulatory and customer-specific retention obligations are still being established.

Operators should export the complete event stream regularly and place it in independently controlled immutable storage with a documented retention period, access controls, encryption, backup and restoration tests. A future configurable retention policy must be introduced through a separate ADR after jurisdictional, contractual and legal requirements are known; it must not add an in-place delete path that breaks the event chain.

## Operational procedures

1. Open Catalog Admin → Security Audit.
2. Filter by actor, action or outcome; load older events for earlier history.
3. Run Verify integrity after an incident, restore, or archive operation.
4. Export NDJSON for incident response or off-host archival.
5. Preserve the export, event count, chain head hash, integrity result, export timestamp, and operator identity together.
6. Restrict access to exported archives at least as strongly as access to the live Catalog database.

## Event-flow diagram

```mermaid
flowchart TD
  A[Catalog API request] --> B{Authentication}
  B -->|Invalid| C[Append denial event]
  B -->|Authenticated| D{Authorization}
  D -->|Denied| E[Append denial event]
  D -->|Allowed| F[Catalog operation]
  F --> G[Append success or failure event]
  C --> H[(Append-only audit event store)]
  E --> H
  G --> H
  H --> I[Search / integrity verify / NDJSON export]
  I --> J[Independently controlled immutable archive]
```

## Hash-chain diagram

```mermaid
flowchart LR
  A[Genesis hash] --> B[Event 1 + previous hash]
  B --> C[Event 2 + previous hash]
  C --> D[Event N + previous hash]
  D --> E[Integrity verifier]
  E -->|Valid| F[Verified head hash]
  E -->|Mismatch| G[First failing event ID]
```

## Event versions, action wildcards, and break-glass recovery (`#712`, `#722`, `#729`, `#740`)

- **Hash-chain event versions:** New events are written at `event_version = 2` (binding the sequential event `id` into the SHA-256 hash payload alongside `previous_hash`). Legacy `event_version = 1` events remain verifiable; unsupported event versions fail integrity verification with `unsupported-event-version`.
- **Action wildcard filtering:** `GET /api/v1/catalog/audit-events?action=catalog.*` supports `*` wildcards (escaped `LIKE`), while exact strings match literally.
- **Backup completeness & unmasked clone source audit (`#742`, `#743`):** `system.backup` records `completeness` (`complete` or `partial`) and `failedComponents`. `system.clone_unmasked` surfaces `sourceAuditRecorded` and appends `system.clone_unmasked_source_audit_failed` if the source tenant DB audit write fails.
- **Offline break-glass Catalog Administrator lockout recovery (`#712`):** Never exposed over HTTP and never triggered during ordinary startup. Stop the Entry service, back up `<data-dir>/catalog.db`, and run `ENTRY_BREAK_GLASS_NEW_PASSWORD="..." node scripts/recover-catalog-admin.js --data-dir <dir> --username <admin> --reason "<reason>" --confirm-offline`. The command re-enables and rotates the existing administrator atomically, revokes prior sessions, records `catalog.admin_break_glass_recovery` without secret material, and requires interactive credential rotation and `/api/v1/catalog/audit-events/integrity` verification afterward.
