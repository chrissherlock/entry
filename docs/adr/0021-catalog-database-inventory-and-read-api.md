# ADR-0021: Catalog Database Inventory and Read-Only API Credentials

- **Status:** Accepted & Implementing
- **Date:** 2026-12-20
- **Tracks:** Issue [#211](https://github.com/chrissherlock/entry/issues/211)
- **Related:** ADR-0005 (identity separation), ADR-0020 (browser acceptance testing)

## Context

Entry's multi-database deployment has a central catalog that owns the registry of ERP systems and their associated Books, ERP Governance and operational-module databases. Catalog Administrators already manage systems through the Catalog Administration workspace, but infrastructure inventory also needs a stable, queryable API for monitoring and administration tooling.

This is a privileged cross-system view. A tenant ERP administrator, Admin Duty user, module role or tenant-local integration identity must not gain catalog-wide visibility merely because it has broad permissions within one ERP system. Existing `ent_<systemSlug>_...` service tokens are tenant-bound and must not be repurposed as global catalog credentials.

## Decision

### Authoritative inventory

- The catalog `systems` registry remains the sole authoritative source of which ERP systems exist.
- Inventory is derived from the catalog registry and the existing module-database inspection logic; the implementation must not discover databases by scanning arbitrary files.
- The inventory is read-only and reports one database record for Entry.Books, ERP Governance and each registered module database, including whether the database is enabled, whether it is provisioned, and its size. Enabled state and provisioning state are separate: an enabled module may not yet have a database file.
- Public inventory responses contain stable catalog identifiers and operational metadata only. They must not disclose database filenames, absolute paths, attachment paths, credentials, token hashes or connection details.
- Inventory supports search by system name/slug and filters for environment and archive state.

### Authentication boundary

`GET /api/v1/catalog/database-inventory` accepts exactly two forms of authority:

1. A valid Catalog Administrator session.
2. A catalog-owned bearer credential with the single fixed scope `catalog.systems.read`.

A tenant ERP session, ERP Admin Duty, module permission or ordinary `ent_...` integration token is insufficient. Catalog read credentials are stored in the catalog database, not a tenant database. They are not general-purpose catalog administrator credentials.

### Catalog read credential lifecycle

- Raw credentials use the `catinv_<id>_<secret>` format and are generated from cryptographically secure random bytes.
- Only a SHA-256 token hash is persisted. Raw secrets are returned once at creation and are never included in list/detail responses or logs.
- The scope is fixed to `catalog.systems.read`; callers cannot request broader scopes.
- Credentials have a bounded expiry (1–365 days), support immediate revocation, and record last use.
- Credential creation and revocation, and inventory reads/denials, are recorded in the catalog audit log. Credential state changes and their audit events commit atomically.
- Only a Catalog Administrator session may create, list or revoke these credentials.
- Bearer credentials are accepted only on the inventory GET endpoint; they do not authenticate any other catalog route.

### User interface

The Catalog Administration workspace includes a database inventory view showing each ERP system's Books, ERP Governance and module database records, provisioned state and size. It also provides the read-only API credential lifecycle controls. The existing ERP Systems management view remains the place for lifecycle operations such as create, archive, backup and restore.

## Security and failure behaviour

- Authentication and authorization are enforced server-side; hiding UI controls is not a security boundary.
- Missing or invalid credentials are denied. A tenant bearer token cannot cross the catalog boundary.
- Catalog bearer requests are rate-limited before credential lookup, in addition to the existing versioned API read limiter; the endpoint sends `Cache-Control: no-store`.
- The API response is deliberately smaller than the Catalog Administrator systems-management response and omits physical storage identifiers.
- Token verification compares hashes using a timing-safe comparison and does not disclose whether an ID, secret, expiry or revocation check failed.

## Consequences

- External monitoring can enumerate registered databases without receiving mutation rights.
- Catalog credentials are independently revocable and have a smaller blast radius than tenant integration identities.
- The catalog schema gains a credential table and associated audit events.
- Future catalog-wide actions (backup, archive, restore, delete, provisioning) require separate scopes and separate authorization decisions; they must not be added to this read-only credential.
- Browser acceptance must verify Catalog Administrator access, scoped bearer access, tenant-session denial, token expiry/revocation and the absence of storage-path leakage.
- Inventory exposes module enablement separately from physical database provisioning so operators can distinguish disabled modules from enabled modules awaiting provisioning.

## Inventory response shape

```json
{
  "systems": [
    {
      "id": 12,
      "slug": "northwind",
      "name": "Northwind",
      "environment": "prod",
      "isArchived": false,
      "isTutorial": false,
      "isDefault": true,
      "enabledModules": ["receivables"],
      "currency": "AUD",
      "accountingMethod": "accrual",
      "createdAt": "2026-12-20T00:00:00.000Z",
      "databases": [
        {
          "kind": "books",
          "name": "Entry.Books",
          "enabled": true,
          "status": "provisioned",
          "sizeBytes": 123456,
          "authoritative": true
        }
      ]
    }
  ],
  "totalSystems": 1,
  "totalDatabases": 1,
  "generatedAt": "2026-12-20T00:00:00.000Z"
}
```

## Request flow

```mermaid
sequenceDiagram
    actor Client
    participant HTTP as Catalog API
    participant Auth as Catalog Credential Store
    participant Registry as Catalog Registry
    Client->>HTTP: GET /catalog/database-inventory
    alt Catalog Administrator session
        HTTP->>Auth: Validate catalog session
    else catalog.systems.read bearer
        HTTP->>Auth: Hash and validate scoped credential
        Auth-->>HTTP: Valid, unexpired, not revoked
    end
    HTTP->>Registry: Read registered systems and database states
    Registry-->>HTTP: Sanitised inventory
    HTTP-->>Client: 200 inventory (no storage paths)
```

## Scope boundary

```mermaid
flowchart TD
    A[Catalog database inventory] --> B{Credential}
    B -->|Catalog Admin session| C[Allow inventory read]
    B -->|Catalog read token| D{Exact scope and valid lifecycle?}
    D -->|Yes| C
    D -->|No| E[401 or 403]
    B -->|ERP session or tenant token| E
    C --> F[Sanitised registry projection]
    F --> G[No filesystem paths or mutation operations]
```
