# Entry Architecture

Entry is an **API-first accounting platform designed to serve as the financial system of record at the centre of an extensible Enterprise Resource Planning (ERP) ecosystem**, built with Node.js (ESM), Express, SQLite, and a zero-build vanilla JavaScript frontend.

## 0. Architectural Charter (Financial System of Record)

> **Foundational Doctrine & Architecture Decision Records (ADRs):**
> - **[Entry as Financial Authority](devdocs/architecture/entry-financial-authority.md)** *(Core Principle, Operational vs. Financial Boundaries & Non-Negotiable Integration Rules)*
> - [ADR-0001: Financial System of Record & API-First ERP Architecture](docs/adr/0001-financial-system-of-record-architecture.md) (`#17`)
> - [ADR-0002: Accounting Entity, Ledger & Multi-Entity Boundaries](docs/adr/0002-accounting-entity-and-ledger-boundaries.md) (`#24`)
> - [ADR-0003: Hybrid Module & External Application Architecture](docs/adr/0003-hybrid-module-and-external-app-architecture.md) (`#23`)
> - [ADR-0004: Entry.ERP Single-Origin Express Shell & App Extraction](docs/adr/0004-entry-erp-shell-and-app-extraction.md)
> - [ADR-0005: ERP GUID, Per-ERP Identity DB & 3-Tier SoD](docs/adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)
> - [ADR-0006: Control Account Enforcement & Subledger Tie-Out](docs/adr/0006-control-account-enforcement-and-subledger-tie-out.md)
> - [ADR-0007: Canonical Module Registry & Stable Module Identity Scheme](docs/adr/0007-canonical-module-registry-and-identity.md)
> - [ADR-0008: Cross-Module Domain Ownership Matrix](docs/adr/0008-cross-module-domain-ownership-matrix.md) ([11-Domain ERP Ownership Matrix](docs/specs/erp-module-ownership-matrix.md), `#68`; [All 11 Canonical Module Specs](docs/specs/modules/README.md); [Investment Staged Delivery & Precision Boundary](docs/specs/investment-management-staged-delivery.md), `#70`)
> - [ADR-0009: Separate Entity/Book Accounting Context from UI Profile](docs/adr/0009-entity-book-type-vs-ui-profile.md) ([UI & Entity Conversion Spec](docs/specs/system-ui-and-entity-conversion.md))
> - [ADR-0010: Transactional Outbox & Financial Event Delivery Lifecycle](docs/adr/0010-transactional-outbox-and-event-delivery-lifecycle.md) ([Developer Guide](devdocs/architecture/transactional-outbox-guide.md), [Commands vs. Trusted Events Boundary](docs/specs/commands-vs-trusted-events-boundary.md))
> - [ADR-0011: Canonical Lease Module Consolidation](docs/adr/0011-canonical-lease-module-consolidation.md) (`#66`)
> - [ADR-0012: Per-Module RBAC & Cross-Module SoD Conflict Matrix](docs/adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md) ([Discovery & Onboarding Wizard UI Spec](docs/specs/discovery-onboarding-wizard-ui.md), [Entry UX Architecture Spec](docs/specs/entry-ux-architecture-spec.md), [Permission Graph & Capabilities Guide](docs/guides/permission-graph-and-capabilities.md))
> - [ADR-0026: Supported SQLite Persistence Profile, Limits and Import Boundary](docs/adr/0026-sqlite-persistence-profile-and-boundary.md) (`#926`, [Benchmark & Guard Guide](devdocs/testing/sqlite-persistence-benchmark-and-guard.md), [Deployment, Database & Identity Topology](docs/architecture/deployment-database-and-identity-topology.md) `#128`)
> - **[Master ERP Roadmap](devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md)** *(Single Authoritative Delivery Sequence — governed by [devdocs/README.md](devdocs/README.md), `#69`)*
> - **[Master Plan: Unifying `erp.books`, Satellite Services, Identity & Configuration](devdocs/architecture/master-plan-unifying-erp-books.md)** *(Implemented & Verified)*

- **Financial Authority:** Entry owns the accounting domain: financial transactions, double-entry posting, sub-ledgers, tax treatment, financial periods, accounting controls, and financial reporting.
- **Canonical Boundaries:**
  1. **Entry Platform:** Application runtime, versioned `/api/v1/` contracts, authentication/RBAC, integration infrastructure, accounting engine, and shared services.
  2. **Accounting Entity / Bookkeeping System:** Isolated financial boundary with its own SQLite database, Chart of Accounts, currencies, periods, tax configuration, and financial statements.
  3. **Operational Modules & External Business Systems (Hybrid Model):** Entry supports both first-party modules and independently deployed external applications (sales, inventory, payroll, projects, specialist industry apps). Both integrate through documented, versioned APIs and transactional event contracts — external applications never share Entry's SQLite files directly and never circumvent Entry's accounting rules.
- **No Shared Accounts:** Every bookkeeping system user represents a single named individual with strict Operational Duty vs. Administrative Duty separation (see `AGENTS.md`).

## 1. System Overview

| Layer | Responsibility | Key Paths |
|---|---|---|
| **HTTP & Middleware** | Proxy hygiene, security headers, rate limiting, auth/token resolution, idempotency | `src/app.js`, `src/middleware/` |
| **Shared Identity & Config** | Dedicated `<dataDir>/identity.db` SSO store with HMAC-SHA256 signed `erp2.*` tenant-bound typed-principal context tokens, per-app entitlements (`user_app_access`), standardized `/health` & `/api/v1/config` | `packages/shared-identity/`, `packages/shared-config/`, `src/models/auth/auth.js` |
| **Satellite Operational Apps** | Isolated per-app SQLite DBs (`data/apps/<app>/<slug>.db` or `data/leasing.sqlite`), transactional outbox -> `POST /api/v1/ledger-events`, unified topbar & Workspace Hub sidebar | `apps/shell/`, `apps/leases/`, `apps/loans/`, `apps/stock/`, `apps/payroll/`, `apps/leasing/`, `packages/shared-ui/erp-shell.js` |
| **Domain Routers** | RESTful `/api/v1/` endpoints, OpenAPI 3.1 (`/api/v1/openapi.json`), canonical commands, authoritative ledger-events inbox (`POST /api/v1/ledger-events`), identity context, provisioning & central diagnostics | `src/controllers/*.js`, `src/models/accounting/ledger-events.js`, `docs/openapi/v1.json` |
| **Core Accounting & Auth** | Double-entry ledger engine, control account enforcement & tie-out reconciliation, canonical command boundary, RBAC, dual-duty SoD, integration identities, transactional outbox, observability, audit trail | `src/models/ledger/ledger.js`, `src/models/ledger/control-accounts.js`, `src/models/accounting/commands.js`, `src/models/integrations/`, `src/models/auth/auth.js` |
| **Persistence & Catalog** | SQLite schema/migrations, multi-DB catalog, DEV/TEST/PROD pipelines, zip backups | `src/models/ledger/db.js`, `src/models/catalog/catalog.js` |
| **Frontend UI** | Accessible SPA (WCAG 2.2 AAA contrast/target design targets; see `docs/specs/accessibility-audit.md`), API client wrapper, domain dialogs, Tutorial DSL | `public/app.js`, `public/api-client.js`, `public/*.js` |
| **Tests** | Native `node:test` integration, accounting invariant, and hardening suites | `test/*.test.js` |

## 2. Database Modes: Single-DB vs. Multi-DB Catalog

Entry supports two runtime storage topologies behind a unified context middleware in `src/app.js`:

1. **Single-DB Mode:** `createApp(db, options)` binds directly to one SQLite database instance (used by standalone deployments and unit/integration tests).
2. **Database-Per-System Catalog Mode:** `createApp(catalog, options)` isolates each bookkeeping system into its own SQLite file and attachment directory. The catalog manages system lifecycle, DEV/TEST/PROD environments, signed change packages, and `.zip` backup/restore round-trips.

### Liveness & Multi-DB Readiness (`/livez`, `/readyz`)
- `GET /livez` returns HTTP `200` (`status: "live"`) to verify the Node.js process is responsive without probing storage.
- `GET /readyz` verifies SQLite availability (`SELECT 1`). In multi-DB catalog mode, if the catalog DB is unavailable it returns `503` (`status: "unready"`). If an isolated system DB is unavailable while the catalog is healthy, `/readyz` returns `200` (`status: "degraded"`) with `checks.systems.degradedSlugs` (bounded to 25 active systems, never leaking filesystem paths) so one damaged tenant does not take unrelated healthy systems offline. Probing a specific tenant via `GET /readyz?system=<slug>` returns `503` if that system is unavailable.

### Savepoint-Aware Transactions
All multi-step database mutations use the shared `runInTransaction(db, fn)` helper backed by `db._txDepth`. Top-level calls open a SQLite transaction; nested calls automatically use `SAVEPOINT` / `RELEASE` / `ROLLBACK TO` so idempotency persistence and domain writes compose atomically without conflicting `BEGIN` statements.

## 3. HTTP Request Pipeline (`src/app.js`)

Requests to `/api/v1/` pass through the middleware stack in strict order:

1. **Proxy Hygiene:** `x-powered-by` is disabled and `trust proxy` defaults to `false` (configurable only via `options.trustProxy` or `ENTRY_TRUST_PROXY`). `isHttpsRequest(req)` derives transport security from `req.secure`.
2. **Security Headers (`src/middleware/security-headers.js`):** Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, Content Security Policy, and `Strict-Transport-Security` (only when `req.secure` is true).
3. **Sliding-Window Rate Limiting (`src/middleware/rate-limit.js`):** Enforces tiered limits for authentication routes, `/api/v1` reads, and `/api/v1` writes, emitting `RateLimit-*` and `Retry-After` headers.
4. **Authentication & Context Resolution:** Accepts either an HTTP-only session cookie (with `X-Requested-With` CSRF protection) or an `Authorization: Bearer <token>` service token verified with `crypto.timingSafeEqual`.
5. **Idempotency (`src/middleware/idempotency.js`):** Implements `draft-ietf-httpapi-idempotency-key-header` for mutating requests. Replays identical `(actor, method, path, key, bodyHash)` requests with `Idempotent-Replayed: true`, rejects payload mismatches with `422`, rejects malformed/overlong keys with `400`, and never caches `5xx` responses.
6. **Domain Routers (`src/controllers/index.js`):** Dispatches to domain-specific Express routers (`ledger`, `reports`, `budgets`, `periods`, `reconciliations`, `assets`, `payables`, `receivables`, `approvals`, `inventory`, `payroll`, `tax`, `fx`, `loan-audit`, `novated-lease`, `accounting-commands`, `integrations`, `tokens`, `settings`, `catalog`, `tutorials`, `auth`) plus live `GET /api/v1/openapi.json` and `GET /api/v1/diagnostics`.

## 4. API-First Response Contract

* **Compact by Default:** Mutating `/api/v1/` endpoints return only the directly affected resource(s) (e.g., `{ entry }`, `{ account }`, `{ ledger }`).
* **Opt-In Full State:** Clients that need a refreshed ledger snapshot pass `?include=state` or `X-Entry-Include: state`.
* **Consistent Nested Envelope:** Full ledger state is always nested under a top-level `state` key (`{ ...resource, state: buildStatePayload(...) }`) rather than spread onto the root object.

## 5. Accounting & Security Invariants

* **Integer Cents:** All monetary amounts are stored and calculated as integer cents; floating-point arithmetic is never used for balances or journal lines.
* **Immutable Posted Entries:** Posted journal entries cannot be hard-deleted or silently edited. Corrections are recorded via immutable reversing entries (`voidJournalEntry`).
* **Period Locks & Fiscal Close:** Backdated mutations into locked or closed periods are rejected at the domain layer.
* **RBAC & Dual-Duty Separation of Duties:** Administrative duties (user/system administration) and operational duties (posting entries, managing ledgers) are separated. Dual-duty accounts hold distinct passwords and duty-scoped sessions, and the audit trail permanently records `actorDuty` and `actorRole`.
* **Control Account Enforcement & Subledger Ownership (`ADR-0006`):** Control accounts in `books.db` (schema v2) declare `is_control_account`, `owner_module_key`, `owner_module_guid`, and `allow_manual_override`, enforced by SQLite triggers (`is_control_account = 0 OR owner_module_key IS NOT NULL`). `Entry.Books` rejects casual `MANUAL_UI` / `IMPORT` postings to control accounts (`403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN`), rejects cross-module `SUBLEDGER_API` writes (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`, dead-lettered by outbox dispatchers), and blocks direct manual voids of subledger-originated control-account entries (`403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`). Authorized users holding `books:control_account_override` may post audited manual overrides (`OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`) when `allow_manual_override = 1`.
* **Scoped Service Tokens:** Tokens are stored as one-way hashes, bound to an explicit subset of the minting user's permissions, and can be revoked immediately.

## 6. Frontend Architecture (`public/`)

* **`public/api-client.js`:** Wraps `window.fetch` to attach CSRF headers (`X-Requested-With`), `X-Entry-Include: state` for UI mutations, and automatic `Idempotency-Key` headers.
* **`public/app.js`:** Coordinates global UI state via `applyStateFromResponse(data)` (`data?.state ?? data`) and delegates domain workflows to modular controllers (`budgets.js`, `reconcile.js`, `recurring.js`, `assets.js`, `payables.js`, `receivables.js`, `enterprise.js`, `tax.js`, `loan-audit.js`, `novated-lease.js`, `tokens-ui.js`, `settings.js`, etc.).
* **Accessibility:** UI components are engineered to WCAG 2.2 Level AAA contrast (`>= 7:1` in Light and Dark themes) and `44px` minimum interactive targets, with keyboard navigation and skip links (verified scope and caveats documented in `docs/specs/accessibility-audit.md`).

---

## 7. Entry.ERP 3-Tier Foundation (`ADR-0005`)

Every **ERP System** is a self-contained group of related modules linked by an immutable **`erp_guid` (UUIDv4)** revolving around **Entry.Books** as the sole financial authority:

* **Tier 1 — Catalog Admin (`/systems`, `catalog.db`):** Platform plane owned by Catalog Admins. Registers ERP Systems (`erp_guid`, `erp_db_filename`) and attached modules (`erp_modules` table keyed by `module_guid` → `erp_guid`), manages DEV ↔ TEST ↔ PROD pipelines, and controls global `debugLogging` and platform diagnostics (`GET /api/v1/catalog/diagnostics`).
* **Tier 2 — Entry.ERP Control Plane (`/erp` & `/erp/settings`, `data/erps/<erp_guid>/erp.db`):** Implemented in `src/models/erp/erp-db.js`. Owns per-ERP global settings (`erp_settings`), ERP Admin grants (`user_erp_grants`), granular per-module grants (`user_module_grants`: `operational_role` + `is_module_admin`), and the ERP governance audit trail (`erp_audit_logs`), with automatic lossless startup migration from legacy `Entry.Books` databases.
* **Tier 3 — Isolated Modules (`books`, `leases`, `loans`, `stock`, `payroll`):** Each module owns its own isolated SQLite database and communicates across strict versioned `/api/v1/*` boundaries carrying `X-ERP-Id: <erp_guid>`, `X-Module-Guid`, `X-Request-Id`, and `Idempotency-Key`.

## 8. Control Account Enforcement, Posting Rules & Schema Evolution (`books.db` v7 / `ADR-0006`, `ADR-0015`)

To guarantee that General Ledger control balances (e.g., Lease Liability, Right-of-Use Asset, Novated Packaging Pool) stay reconciled with their owning subledger modules while keeping alpha database evolution proportionate:

* **Canonical Books schema:** Fresh databases are created directly with control-account metadata, journal provenance/override fields, the Posting Rules Engine, transaction-currency provenance, tax-line snapshots, effective-dated tax-code history, and the Bookkeeping System currency anchor with ledger-currency guards. These are schema definitions, not a sequence of historical upgrades.
* **Forward currency-anchor upgrade:** Existing multi-ledger alpha Books databases move to schema v7. The additive upgrade creates an `UNBOUND` system-currency anchor for existing files; it does not infer currency from current settings, defaults or ledger rows, and does not relabel or backfill financial data. New Catalog provisioning binds the anchor from the canonical Core system-book currency before primary-ledger creation.
* **Legacy boundary:** The former v1–v5 migration chain and pre-multi-ledger single-ledger table-rebuild converter are removed. Existing multi-ledger alpha files are supported by the v7 transition; unbound existing files cannot create additional ledgers until a separately governed binding/reset. Pre-multi-ledger files must be backed up and recreated.
* **Shared migration mechanism:** `src/models/shared/migrations.js` remains available for genuine schema evolution and continues to serve request-trace storage. Core, Catalog, ERP and Leasing no longer create empty baseline migration histories.
* **Compatibility Contracts (`src/models/shared/compatibility.js`):** `Entry.Books` declares `dbSchemaVersion: 7`, `books-api: 1.2`, and `ledger-events: 1.1`. Core, Catalog, ERP and Leasing retain their manifest contract versions and initialise their schema idempotently. Verified in CI via `npm run check:compatibility`.
## 9. `entry.core` Platform Foundation (`core.db` v1 / `/api/v1/core/*`)

Implemented in `src/models/core/` and exposed at `/api/v1/core/*` (`src/controllers/core.js`), `entry.core` provides five strictly bounded cross-cutting platform domains (with zero subledger business state or accounting rule execution):

* **Domain A — Book Tenancy & SoD Governance (`governance.js`):** `books`, `book_memberships`, `sod_policies`, and `POST /api/v1/core/context/authorize` (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`).
* **Domain B — Scoped Idempotency Registry (`idempotency.js`):** `idempotency_records` with canonical SHA-256 request hashing and `422 IDEMPOTENCY_PAYLOAD_MISMATCH` guards.
* **Domain C — Universal Party Master (`parties.js`):** Multi-role `parties`, `party_roles`, and verified `party_payment_rails` (`POST/GET /api/v1/core/parties`).
* **Domain D — Evidence Vault, Scaled-Integer FX & Baselines (`reference-data.js`):** SHA-256 `evidence_documents`, BigInt half-up `fx_rates` conversion, and `NEEDS_RESEARCH` → `VERIFIED` `baseline_items`.
* **Domain E — Tamper-Evident Audit Trail (`audit.js`):** Append-only SQLite-trigger-protected `audit_log_entries` with cryptographic SHA-256 `prev_hash` → `row_hash` chaining (`GET /api/v1/core/audit-log/verify`).


## Service-account principal boundary

Generic API service tokens are credentials, not durable actors. A future service account is a tenant-scoped typed principal `{ tenantErpGuid, principalType: "service_account", principalId }`, with an immutable tenant-local record ID separate from one or more independently revocable credentials. Existing integration principals remain a distinct type. A service-account identity does not itself grant Core access: each operation requires active exact-book Core membership and the required capability. No Books ledger permission, broad administrator role, creator/owner relationship or credential scope implicitly grants Core membership. Generic service tokens remain denied at the Core boundary until the separately approved #639 implementation and receiver work are complete. See [Service-account principal and credential contract](devdocs/security/service-account-principal-contract.md) and [#639](https://github.com/chrissherlock/entry/issues/639).


## Core book-membership governance

Core book access is based on an explicit grant to a canonical typed tenant principal in one exact book. Membership lifecycle, role-to-capability mapping, maker-checker, owner succession, immediate revocation and append-only audit are specified in [the Core book-membership governance contract](devdocs/security/core-book-membership-governance-contract.md) and tracked by [#641](https://github.com/chrissherlock/entry/issues/641). Books ledger permissions, broad administrator roles and service-account ownership do not imply Core membership. The PERSONAL_BOOK profile still requires an active exact-book OWNER membership; profile mode is not an authorisation bypass. The contract is design-only until separately approved implementation is completed.
