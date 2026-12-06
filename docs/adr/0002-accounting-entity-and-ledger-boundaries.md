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
| Base / Functional Currency | **Ledger** (default inherited from Bookkeeping System) | Every balanced journal entry posts in one functional currency (with multi-currency FX translation via `src/models/finance/fx.js`). |
| Chart of Accounts (CoA) | **Ledger** | Ensures account codes and taxonomy are unique and consistent within a book. |
| Fiscal Calendar & Period Locks | **Ledger** | Closing a month or fiscal year locks posting cleanly per book. |
| Tax Registration & Tax Codes (GST/VAT/Sales Tax) | **Ledger / Bookkeeping System** | Tax obligations belong to a legal/taxable entity. |
| Users, RBAC, SoD & Service Tokens | **Bookkeeping System** | Strict tenant isolation: a credential or service token (`ent_<slug>_...`) is bound to one Bookkeeping System and explicit ledger/permission scopes. |
| Branches, Locations, Departments, Projects | **Dimensions within a Ledger** | Enables branch/location P&L and departmental reporting without duplicating legal-entity charts or intercompany journals. |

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
