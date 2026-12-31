# Entry.Books API & Database Compatibility / Migration Matrix

> **Status:** Authoritative Policy & Compatibility Reference (Issue `#63`)
> **Machine-Readable Source of Truth:** [`src/models/shared/compatibility.js`](../../src/models/shared/compatibility.js) & [`docs/openapi/v1.json`](../openapi/v1.json)

API compatibility versions and SQLite database migration versions are **related but independently versioned**. A database schema bump (e.g., `books.db` v2 → v3) does not break `/api/v1/*` clients, and an additive API minor bump (`books-api 1.1` → `1.2`) does not require breaking changes to existing modules.

---

## 1. Authoritative Current Version Inventory

| Surface | Authoritative Current Version | Versioning Scheme | Source of Truth |
| :--- | :---: | :--- | :--- |
| **Books REST API (`books-api`)** | `1.2` | Semver (`major.minor`, served at `/api/v1/*`) | `MODULE_MANIFESTS.books.provides['books-api']` |
| **OpenAPI 3.1 Specification** | `1.2.0` | Semver (`major.minor.patch`) | `docs/openapi/v1.json` (`info.version`) |
| **Ledger Events Contract (`ledger-events`)** | `1.2` (only live payload `eventVersion: 1`; additive Stock compensation event) | Capability semver plus per-event-type integer payload version; security envelope `contractVersion: 2` is independent | `MODULE_MANIFESTS.books.provides['ledger-events']`, `SUPPORTED_LEDGER_EVENT_VERSIONS`; strict version typing merged in PR #1268; explicit immutable pair registry follow-up #1269 |
| **Books SQLite Schema (`books.db`)** | `v9` (v7 currency anchor + v8 supplier-payment settlement/return registers + v9 same-ledger & no-delete journal integrity triggers) | Monotonic integer `PRAGMA user_version` | `MODULE_MANIFESTS.books.dbSchemaVersion`, `src/models/ledger/db.js` |
| **Catalog SQLite Schema (`catalog.db`)** | `v1` | Idempotent schema initialisation; no empty migration ledger | `MODULE_MANIFESTS.catalog.dbSchemaVersion` |
| **ERP Governance Schema (`erp.db`)** | `v1` | Idempotent schema initialisation; no empty migration ledger | `MODULE_MANIFESTS.erp.dbSchemaVersion` |
| **Core Foundation Schema (`core.db`)** | `v2` (`minSupported: v1`) | Monotonic `PRAGMA user_version` + `schema_migrations`; preflight rejection of newer schemas; timestamped backups before v1 and v2 upgrades; transactional membership and currency-binding migrations | `MODULE_MANIFESTS.core.dbSchemaVersion`, `src/models/core/db.js`, `test/integration/core/core-membership-schema-migration.test.js` |
| **Core Foundation REST API (`core-api`)** | `1.0` | Semver (`major.minor`, served at `/api/v1/core/*`) | `MODULE_MANIFESTS.core.provides['core-api']` |
| **Leasing SQLite Schema (`leasing.sqlite`)** | `v1` (`minSupported: v1`) | Monotonic integer `PRAGMA user_version` | `MODULE_MANIFESTS.leases.dbSchemaVersion` |
| **Leases REST API (`leases-api`)** | `1.1` | Semver (`major.minor`) | `MODULE_MANIFESTS.leases.provides['leases-api']` |
| **Control Reconciliation Contract** | `1.1` | Semver (`major.minor`) | `MODULE_MANIFESTS.leases.provides['control-reconciliation']` |
| **Backup Archive Format** | `v2` | Monotonic integer | `ARCHIVE_FORMAT_VERSION` |
| **Signed Change Package Format** | `v1` | Monotonic integer | `CHANGE_PACKAGE_FORMAT_VERSION` |
| **UI/UX Release Registry (`UI_RELEASES`)** | `v1.0` (`Kosciuszko`), `v2.0` (`Daintree`) | Semver (`major.minor`) + Australian Landmarks product codename | `UI_RELEASES`, `CURRENT_UI_RELEASE`; active selection stored per-user in `user_ui_preferences.ui_version` |

### UI/UX Release Naming Series (Australian Landmarks & Regions)

Major Entry UI/UX generations carry an Australian landmark/region product name alongside their semver `uiVersion`. The Compatibility Matrix reports the platform's supported UI release registry; active UI selection is a **per-user preference** (`user_ui_preferences.ui_version` via `GET`/`PUT /api/v1/erp/ui-preferences` and `GET /api/v1/me/capabilities`), so individual users on the same system can switch between `v1.0 Kosciuszko` and `v2.0 Daintree` independently:

| UI Version | Product Name | Scope |
| :---: | :--- | :--- |
| **`v1.0`** | **Kosciuszko** | Classic multi-page Entry.ERP workspace |
| **`v2.0`** | **Daintree** | Consolidated 16-screen Role-First Workbench, Unauthenticated Auth Shell & AAA Light/Dark Design System |
| *`v3.0` (Planned)* | *Kimberley* | Next major UI/UX generation |
| *`v4.0` (Planned)* | *Freycinet* | Future major UI/UX generation |

---

## 2. Backward-Compatibility & Deprecation Rules

1. **Additive Minor Releases (`1.x`):**
   - Adding new endpoints (e.g., `/api/v1/posting-rules`), optional request fields, additive response properties, or new event types is backward-compatible within `/api/v1/*`.
   - Clients must ignore unknown JSON response fields.
2. **Breaking Changes (`/api/v2/*`):**
   - Removing or renaming required fields, changing monetary representations, or altering error semantics requires a new major path prefix (`/api/v2/*`) or new `eventVersion`.
3. **Deprecation Policy:**
   - Deprecated endpoints emit standard `Deprecation: true`, `Sunset: <HTTP-date>`, and `X-Canonical-Module` headers for a minimum **90-day** deprecation window (or one full minor release cycle) before removal.
   - Deprecated operational write paths inside `Entry.Books` may be placed in read-only mode via `ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1` before final removal.
4. **Minimum Supported Clients:**
   - All first-party modules and external integrations (`int:*`, `ext:*`) must target `books-api ^1.0` and `ledger-events ^1.0` (`eventVersion: 1`).
   - Clients targeting control-account tie-out must implement `control-reconciliation ^1.1`.
   - Clients targeting posting-rules intent resolution without hardcoded account IDs require `books-api >=1.2`.

### 2.1 Cross-module ledger-event and security-envelope versions (ADR-0037)

The general Books API semver and endpoint deprecation rules above do not replace the independent cross-module version contract:

- **Books API version:** `books-api 1.2` and the `/api/v1/*` route describe the REST surface.
- **Business-event version:** `eventVersion` is a positive integer scoped to one `eventType`; the business contract is identified by `(eventType, eventVersion)`. Only version `1` is currently supported for live Books ledger events.
- **Security-envelope version:** logical `contractVersion` is independent of event version. The current signed wire form `v2.<payload>.<signature>` and signed payload member `v: 2` encode logical `contractVersion: 2`; the two markers must agree.
- The current Books v1 route defaults an omitted `eventVersion` to `1`. Omission means v1 only, never the latest supported version. A producer using any future event version must send it explicitly.
- Receivers must declare support for the exact envelope version and each `(eventType, eventVersion)` pair independently. Roll out receiver validation before producers emit a new version. The controller rejects malformed or unsupported eventVersion values without coercion; omission defaults exactly to v1. The schema builder receives the exact pair, but still synthesises a generic v1 schema for event types without dedicated schemas. This is a documented deviation from the approved no-generic-fallback policy and is tracked by #1269; do not enable new event versions until the explicit registry is complete.
- A breaking change to an event's meaning or structural contract requires a new version of that event type. A new business fact requires a new event type. Published versions remain immutable. The precise extension, schema-selection and retirement rules are in [ADR-0037](../adr/0037-independent-business-event-and-security-envelope-versioning.md).
- The 90-day endpoint deprecation window above applies to deprecated HTTP/API endpoints. It is not an automatic 90-day expiry for durable event-version acceptance. Event-version retirement depends on producer inventory and whether queued, retryable, replayable or correction-dependent events still require the version.

**Illustrative receiver compatibility matrix**

Here `E` denotes one registered event type. The matrix is evaluated independently at both version layers; acceptance requires both checks to pass.

| Receiver declares support | Producer sends | Result | Reason |
|---|---|---|---|
| Envelope `[2]`; `E: [1]` | Envelope `2`; `E: 1` | ACCEPT | Both exact versions are supported. This is the current live combination. |
| Envelope `[2]`; `E: [1]` | Envelope `2`; `E: 2` | REJECT | Event version unsupported even though the envelope is valid. |
| Envelope `[2]`; `E: [1]` | Envelope `3`; `E: 1` | REJECT | Envelope version unsupported even though the business event is valid. |
| Envelope `[2, 3]`; `E: [1]` | Envelope `3`; `E: 1` | ACCEPT | Envelope-only evolution; event meaning/schema remains v1. |
| Envelope `[2]`; `E: [1, 2]` | Envelope `2`; `E: 2` | ACCEPT | Event-only evolution; security envelope remains v2. |
| Envelope `[2, 3]`; `E: [1, 2]` | Envelope `3`; `E: 2` | ACCEPT | Both layers have independently deployed support. |
| Envelope `[2, 3]`; `E: [1]` | Envelope `3`; `E: 2` | REJECT | Event version is not supported; no fallback to v1. |
| Envelope `[2]`; `E: [1, 2]` | Envelope `3`; `E: 2` | REJECT | Envelope version is not supported; no fallback to v2. |

The v3 combinations above are illustrative future states, not currently implemented or enabled versions.

**Producer/receiver rollout and rollback cases**

| Producer / receiver state | Required outcome |
|---|---|
| Old producer emits envelope 2 / event v1; new receiver supports both old and new versions | Accept old producer traffic while new support is deployed. |
| New producer emits envelope 2 / event v2; old receiver supports only event v1 | Reject before side effects. Deploy receiver support first; do not downgrade the event. |
| New producer emits envelope 3 / event v1; old receiver supports envelope 2 only | Reject before side effects. Deploy envelope receiver support first. |
| New receiver supports envelope 2 and 3 plus event v1 and v2; producer is rolled back to envelope 2 / event v1 | Accept, provided that pair remains explicitly supported. |
| New receiver has removed envelope 2 or event v1; old producer is rolled back | Reject. Restore receiver compatibility before rolling back the producer. |
| A v2 event contains a business fact that cannot be represented faithfully as v1 | Do not roll back by relabelling or rewriting the event. Use a separately authorised correction/compensation path. |

PR #1268 implements strict raw eventVersion validation, preserves the omitted-field v1 default, passes the version unchanged to the validator, and tests independent event/envelope evolution. The remaining implementation gap is schema registration: the builder still synthesises a generic v1 schema for event types without dedicated schemas. [#1269](https://github.com/chrissherlock/entry/issues/1269) owns the explicit immutable pair registry, removal of generic fallback, and receiver integration tests. Do not treat the approved target policy as proof that this remaining runtime gap is already closed.

---

## 3. Module & External Integration Compatibility Matrix

| Module / Client | Canonical ID | Provides | Requires | DB Schema |
| :--- | :--- | :--- | :--- | :---: |
| **Catalog Admin** | `catalog` | `catalog-api 1.0` | — | `v1` |
| **Entry.ERP Control Plane** | `erp` | `erp-identity 1.0`, `erp-grants 1.0` | — | `v1` |
| **Entry.Core Foundation** | `entry.core` | `core-api 1.0` | `erp-identity ^1.0` | `v1` |
| **Entry.Books** | `entry.books` | `books-api 1.2`, `ledger-events 1.2` | `erp-identity ^1.0` | `v9` |
| **Entry.Lease** | `entry.lease` | `leases-api 1.1`, `control-reconciliation 1.1` | `erp-identity ^1.0`, `books-api ^1.0`, `ledger-events ^1.0` | `v1` |
| **Entry.Loan** | `entry.loan` | `loans-api 1.0` | `erp-identity ^1.0`, `books-api ^1.0` | `v1` |
| **Entry.Stock** | `entry.stock` | `stock-api 1.0` | `erp-identity ^1.0`, `books-api ^1.0`, `ledger-events ^1.0` | `v1` |
| **Entry.Pay** | `entry.pay` | `payroll-api 1.0` | `erp-identity ^1.0`, `books-api ^1.0`, `ledger-events ^1.0` | `v1` |
| **External Integrations** | `int:<slug>` / `ext:<slug>` | — | `books-api ^1.0` (or `>=1.2` for posting rules) | N/A |

---

## 4. Upgrade Sequencing, Migration & Rollback Expectations

1. **Upgrade Order:**
   1. Upgrade **Catalog Admin** & **Entry.ERP Control Plane** (`catalog.db`, `erp.db`).
   2. Upgrade **Entry.Books** (`books.db` forward-only migrations v1 → v2 → v3 → v4 → v5 → v6 → v7 → v8 → v9).
   3. Upgrade Tier 3 operational modules (**Entry.Lease**, **Entry.Loan**, **Entry.Stock**, **Entry.Pay**) and external clients.
2. **Forward-Only Migrations & Automatic Backups:**
   - Every schema bump runs inside a savepoint-safe transaction (`withTransaction`) after writing an automatic pre-migration disk backup (`<db>.pre-v<N>.bak`) and records its SHA-256 checksum in `schema_migrations`.
   - Downgrading the application binary against a newer database is blocked immediately with `SCHEMA_NEWER_THAN_APP`.
   - Opening a database older than `minSupportedDbSchemaVersion` is blocked with `SCHEMA_TOO_OLD`.
3. **Rollback Procedure:**
   - Because SQLite schema migrations are forward-only, rolling back an upgrade requires restoring the pre-migration `.pre-v<N>.bak` file (or `.zip` backup archive) alongside the matching previous application binary.

---

## 5. Automated Drift Detection (CI Gate)

Run `npm run check:compatibility` (backed by `test/compatibility-matrix-drift.test.js`) in CI and before release to fail builds on any undocumented drift across:
- `src/models/shared/compatibility.js`
- `docs/openapi/v1.json`
- `docs/api/books-v1.md`
- `docs/specs/books-api-and-db-compatibility-matrix.md`
- Live `PRAGMA user_version` produced by `initDb()`
