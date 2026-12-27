# ADR-0002: Accounting Entity, Ledger & Multi-Entity Boundaries for ERP Integrations

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** [#24](https://github.com/chrissherlock/entry/issues/24)
- **Related:** [ADR-0001 (Financial System of Record)](./0001-financial-system-of-record-architecture.md), `#17`, `#18`, `#20`, `#22`

---

## 1. Canonical Terminology & Hierarchy

To eliminate ambiguity across API contracts, permissions, and multi-entity workflows, Entry defines four distinct hierarchy levels:

| Concept | Definition | Storage / Identifier |
|---|---|---|
| **Platform** | A deployed Entry server instance and its Catalog control plane (`catalog.db`, auth, pipelines, diagnostics). | Host / `catalog.db` |
| **Bookkeeping System (Accounting Entity)** | A self-contained **legal or accounting entity** with its own isolated SQLite database (`systems/<slug>.db`), Chart of Accounts, base currency, tax registration, fiscal calendar, users/RBAC, and audit trail. | `system.slug` (e.g. `acme-au-prod`) |
| **Ledger (Book)** | A balanced double-entry book inside a Bookkeeping System. By default each Bookkeeping System has one primary ledger (`ledgerId = 1`), and may optionally hold secondary books (e.g., statutory vs. management/tax adjustment book) sharing the same entity boundary. | `ledgerId` (positive integer scoped to `system.slug`) |
| **Operational Dimension** | Analytical subdivisions *within* a legal entity — **Departments, Cost Centres, Branches, Locations, and Projects** (`#22`). These are **never** modeled as separate legal entities or separate SQLite databases. | `departmentId`, `projectId`, `locationId` |

---

## 2. Explicit Scope of Configuration & Financial State

| Attribute | Scoped To | Rationale |
|---|---|---|
| Base Currency | **Bookkeeping System (legal/accounting entity)** | One authoritative entity base currency is snapshotted into each ledger created within that system. |
| Functional Currency | **Ledger** (immutable snapshot of its Bookkeeping System base currency) | Every ledger has one functional currency; all ledgers within one Bookkeeping System share it. Foreign transaction currencies are handled separately through FX accounting. |
| Chart of Accounts (CoA) | **Ledger** | Ensures account codes and taxonomy are unique and consistent within a book. |
| Fiscal Calendar & Period Locks | **Ledger** | Closing a month or fiscal year locks posting cleanly per book. |
| Tax Registration & Tax Codes (GST/VAT/Sales Tax) | **Ledger / Bookkeeping System** | Tax obligations belong to a legal/taxable entity. |
| Users, RBAC, SoD & Service Tokens | **Bookkeeping System** | Strict tenant isolation: a credential or service token (`ent_<slug>_...`) is bound to one Bookkeeping System and explicit ledger/permission scopes. |
| Branches, Locations, Departments, Projects | **Dimensions within a Ledger** | Enables branch/location P&L and departmental reporting without duplicating legal-entity charts or intercompany journals. |

### 2.1 Functional-Currency Invariant Across Multiple Ledgers

1. A Bookkeeping System represents one legal/accounting entity and has one authoritative `books.base_currency`.
2. Every ledger created in that system snapshots the system base currency into `ledgers.currency`. That persisted value is the ledger's functional currency and is immutable after creation.
3. All ledgers within one Bookkeeping System share the same functional currency. Multiple ledgers in that system may represent different accounting bases (for example statutory and management books), but they do not represent different functional currencies.
4. A separate legal entity or separately governed accounting environment with a different functional currency is represented by a separate Bookkeeping System, with its own base currency and ledgers. A group of entities can therefore contain AUD-, USD- and GBP-functional Books systems.
5. Foreign-currency transactions do not change ledger functional currency. They are measured and recorded under the applicable FX rules, retaining transaction-currency and rate provenance.
6. Consolidated reporting may translate each entity's functional-currency financial statements into a group presentation currency and recognise the applicable translation differences. Translation is a reporting/consolidation operation; it never rewrites the source ledger's functional currency.
7. A Bookkeeping System's base currency may change before its first ledger exists. Once any ledger exists, ordinary base-currency changes are rejected. This prevents later ledger creation from introducing a second functional currency into the same system. A different functional currency requires a separately governed Bookkeeping System, not an ordinary update to the existing system or ledger.
8. **Canonical authority and tenant mapping:** The Catalog system/tenant Books database is the Bookkeeping System and legal/accounting-entity boundary under ADR-0002; Core `book_id` is a governance scope, not a legal owner or ledger-owner boundary. The canonical system-level Core `books` row is keyed by the Catalog system slug and bound to its immutable ERP GUID. Its `base_currency` governs every ledger in that Books database. Additional Core book scopes within the same Catalog system must not diverge from the canonical system currency. Catalog `systems.currency` is a mirror only. Each tenant Books database must hold a locally enforced snapshot of the Catalog system identity and canonical Core currency so SQLite can enforce ledger currency equality without cross-database trigger access. The mirror must match Core; missing or mismatched values fail closed.
9. **Provisioning and permitted pre-first-ledger change:** Catalog system creation establishes the canonical system-level Core book row (keyed by Catalog system slug) from the trusted initial currency before creating the first ledger. Before first-ledger provisioning is reserved, the dedicated Core `updateSystemCurrency` service may change the currency only while the binding is `PROVISIONING` and `first_ledger_created = 0`; the Core binding update and canonical `books.base_currency` synchronization occur in one Core transaction. The Books/Core database triggers reject a change after the reservation or first-ledger boundary. A caller may omit currency or supply the exact authoritative code; a conflict is rejected. An existing Core book is never silently rewritten to match Catalog or Books metadata.
10. **Recoverable provisioning:** Core, Catalog and Books remain separate SQLite databases; no cross-database ACID transaction is claimed. Canonical Core book initialization is bound to Catalog's existing path-generation ID, ERP GUID and request-fingerprint-bound idempotency operation. The generation remains unpublished until Core currency, the Books-local identity snapshot, the primary ledger and Catalog metadata agree. Existing ownership-aware rollback, cleanup-pending and manual-repair states govern failure and retry. A mismatch fails closed; no store is silently overwritten to reconcile currency.

11. **Recovery and first-ledger serialization:** Every cross-store provisioning stage is persisted and retryable against the same generation and request fingerprint. If Core state has been committed, a failed create must not release Catalog path claims while orphaning the Core binding; resume the same generation or fence it for `manual_repair`. Cleanup proof must cover Core state as well as filesystem claims before retirement. Before creating, copying or restoring the tenant Books database, Catalog inserts a durable `FIRST_LEDGER_PROVISIONING` reservation in `core_system_currency_operations`, bound to system slug, ERP GUID, path-generation ID and currency. The reservation is retained and blocks any further Core currency change, including direct SQL, while first-ledger provisioning is underway. Core marks `first_ledger_created = 1` only after the Books ledger and identity/currency checks are confirmed; activation requires the matching reservation. The reservation and first-ledger marker make the cross-store transition restart-safe and fail closed.
12. **Persistence enforcement and historical data:** A Books-local immutable currency anchor is the database authority for all ledger writes. An insert with a different currency is rejected, and any update that changes a persisted `ledgers.currency` is rejected by a SQLite trigger, including direct SQL and administrative paths. Unrelated ledger metadata updates remain supported. The v6-to-v7 upgrade installs these guards without inferring or rewriting historical currency: the new anchor remains `UNBOUND` until a governed identity/currency binding is established, and ledger creation fails closed while unbound. Clone/restore identity rebinding changes only the target identity tuple; it does not rewrite currency or bypass the currency guard. The current product provides no in-place functional-currency correction facility, including privileged, administrative, migration or restore bypasses. A discovered discrepancy after the first-ledger boundary requires a separately governed Bookkeeping System and auditable opening/transition treatment; existing ledger currency is never relabelled. Any future in-place correction facility requires a separate ADR and explicit authorization, impact and audit requirements.
13. **Authoritative resolver contract:** Books ledger resolvers return the persisted `ledgers.currency` value only after validating it against the Books-local immutable functional-currency anchor. They do not substitute `DEFAULT_CURRENCY`, Catalog defaults or current settings for missing/invalid values. An unbound anchor, invalid persisted currency or mismatch between the ledger and anchor fails closed; no consumer may infer or relabel currency during resolution.

This boundary preserves the existing `1 Bookkeeping System = 1 Legal/Accounting Entity` model while allowing a multi-entity group to operate with multiple functional currencies. It does not imply that a single Bookkeeping System can contain ledgers with different functional currencies.

---

## 3. Entity-Scoped API Context & Authorisation

1. **Every Financial Command Has an Explicit Owner:**
   - In multi-DB catalog mode, the authenticated session cookie (`sys.<slug>.<token>`) or scoped service token (`ent_<slug>_<secret>`) binds the request to exactly one **Bookkeeping System (`system.slug`)**.
   - Within that system, every financial command resolves an explicit `ledgerId` (defaulting to the entity's primary ledger `1` when omitted, and validated against the actor's `user_ledger_access` / service-token scope).
2. **No Cross-Entity Ambient Access:** A service token minted for `acme-au-prod` can never read or post to `acme-nz-prod`. Cross-entity integrations must hold explicit per-entity tokens (or future Phase 2 multi-entity service principals with explicit per-entity grants under `#20`).

---

## 4. Multi-Entity, Intercompany & Consolidation Scope

- **Supported Today (Phase 1–3):**
  - Multiple isolated Bookkeeping Systems per Entry Platform, each representing one legal/accounting entity with independent backups, DEV/TEST/PROD promotion pipelines, tax registrations, and currencies.
  - Analytical segmentation (branches, locations, departments, projects) inside one legal entity using shared dimensions (`#22`).
- **Explicitly Out of Scope for Initial Implementation (Tracked for Phase 5):**
  - Automated mirrored intercompany due-to/due-from journal posting across separate SQLite entity databases.
  - Cross-entity elimination worksheets and multi-currency consolidated financial statements (requires a dedicated read-only Consolidation service that queries each entity's `/api/v1/reports/*` endpoints and applies elimination adjustments in a consolidation ledger).

---

## 5. Assessment of Existing Database-Per-System Architecture & Migration Impact

- **Fit:** Entry's existing Database-Per-System architecture (`catalog.db` + `systems/<slug>.db`) aligns cleanly with the **1 Bookkeeping System = 1 Legal/Accounting Entity** model:
  - Strong blast-radius isolation, independent `.zip` backup/restore, independent DEV/TEST/PROD configuration promotion, and zero risk of cross-entity SQL join leaks.
- **Migration & Compatibility Implications:**
  - **Zero breaking schema changes required** for Phase 1. Existing single-DB deployments map 1:1 to a single Bookkeeping System (`ledgerId = 1`), and existing multi-DB catalogs already isolate systems by `slug`.
  - Future entity metadata (e.g., legal registration number / ABN / EIN / VAT ID) will be added additively to `system_settings` and `catalog.systems` without altering existing `ledgers` or `journal_entries` tables.
