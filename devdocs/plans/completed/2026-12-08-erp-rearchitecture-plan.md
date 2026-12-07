# Entry.ERP Foundational Rearchitecture Plan

**Status:** Agreed via `/grill-me` Design Review — Ready for Implementation  
**Scope:** Underlying Architecture, Database Topology, Dual-Duty Security Model, UI/Navigation Rearchitecture, and Documentation Sync

---

## 1. Architectural Overview

Every **ERP System** is a self-contained group of related modules revolving around **Entry.Books** as its sole financial authority, linked together by an immutable **`erp_guid` (UUIDv4)**. Each module has its own immutable **`module_guid` (UUIDv4)** and its own isolated SQLite database, communicating strictly across versioned API boundaries.

```mermaid
flowchart TD
    subgraph T1["Tier 1: Catalog Admin (/systems) — Platform Plane"]
        CAT[("catalog.db<br/>Catalog Admins · ERP Registry (erp_guid)<br/>Module Registry (module_guid -> erp_guid)<br/>Pipelines · Global Platform Defaults · Debug Logging")]
    end

    subgraph T2["Tier 2: Entry.ERP (/erp & /erp/settings) — ERP Control Plane (per erp_guid)"]
        ERPDB[("erp.db (per ERP)<br/>Users · Dual-Duty Credentials · Sessions<br/>Roles & Permissions · Per-Module Grants<br/>Global ERP Settings · Integrations · ERP Audit Trail")]
    end

    subgraph T3["Tier 3: Isolated Modules — API Boundary (per module_guid)"]
        BOOKS[("books.db (Entry.Books)<br/>Mandatory Financial Authority<br/>CoA · Journals · Tax/GST · Periods · AP/AR · Assets")]
        LEASE[("leases.db (Entry.Lease)<br/>Novated & Commercial Leasing")]
        LOAN[("loans.db (Entry.Loan)<br/>Home Loans & Offset Audit")]
        STOCK[("stock.db (Entry.Stock)<br/>Perpetual Inventory & COGS")]
        PAY[("payroll.db (Entry.Pay)<br/>Payroll Register & Pay Runs")]
    end

    CAT -->|provisions & links via erp_guid| ERPDB
    CAT -->|registers via module_guid + erp_guid| T3
    ERPDB -->|verifies identity, duty & module grants| T3
    LEASE -->|versioned API: ledger-events / accounts| BOOKS
    LOAN -->|versioned API: accounts / balances| BOOKS
    STOCK -->|versioned API: ledger-events / accounts| BOOKS
    PAY -->|versioned API: ledger-events / accounts| BOOKS
```

---

## 2. Core Data & Storage Topology

### A. `catalog.db` (Platform Registry — Catalog Admins Only)
- **`erp_systems` (evolved from `systems`):**
  - `id`, `erp_guid` *(UUIDv4, immutable, unique)*, `slug`, `name`, `environment` (`PROD` / `TEST` / `DEV`), `status` (`active` / `archived`), `erp_db_filename`, `is_default`, `is_tutorial`, `erp_migrated`.
- **`erp_modules` (new first-class registry table):**
  - `id`, `module_guid` *(UUIDv4, immutable, unique)*, `erp_guid` *(FK → `erp_systems.erp_guid`)*, `module_type` (`books`, `leases`, `loans`, `stock`, `payroll`), `display_name`, `status` (`active` / `disabled`), `db_filename`, `created_at`, `updated_at`.
  - Every ERP System **must** have an active `books` module row (cannot be disabled).
  - Schema supports multiple instances of a module type per `erp_guid` in the future; UI exposes 1 instance per module type initially for clean URLs.
- **`catalog_admins` & `catalog_audit_logs`:** Strictly isolated from ERP users. A Catalog Admin cannot sign into an ERP operational session using a Catalog Admin credential.

### B. `erp.db` (Per-ERP Identity, Governance & Global Settings)
- Stored at `data/erps/<erp_guid>/erp.db` for all newly created ERPs (with legacy path support via `erp_db_filename`).
- **Owns:**
  - `users` (scoped strictly to this single ERP System — a user belongs to **one** ERP System).
  - `sessions` (carries `erpGuid`, `userId`, `duty`: `'operator'` | `'admin'`).
  - `roles` & `role_permissions` (created and managed in Entry.ERP).
  - `user_erp_grants` (`is_erp_admin` — grants access to Entry.ERP Administration in Admin Duty).
  - `user_module_grants` (`module_guid`, `operational_role_id`, `is_module_admin` — controls which modules a user can *use* in Operational Duty and which modules they can *administer* in Admin Duty).
  - `erp_settings` (Global ERP Settings: legal/entity name, base currency, timezone, locale, date/time format, branding logo, fiscal year defaults).
  - `api_tokens`, `integration_identities`, `webhook_subscriptions`.
  - `erp_audit_logs` (centralized governance, user, role, grant, and settings audit trail).

### C. Module Databases (Isolated Domain Stores)
- Stored at `data/erps/<erp_guid>/modules/<module_guid>.db` for newly created ERPs (and existing paths via `erp_modules.db_filename` for migrated ERPs).
- **Entry.Books (`books`):** Owns Chart of Accounts, Journal Entries, Sub-ledgers (AP/AR), Tax/GST rules, Fiscal Periods, 4-Eyes Approvals, Fixed Assets, and Bookkeeping-specific settings. Does **not** own ERP users, roles, or global ERP settings.
- **Operational Modules (`leases`, `loans`, `stock`, `payroll`):** Each owns its own domain tables, local module config (e.g., GL account mappings resolved via Entry.Books API), and local transactional outbox.
- **Strict API Boundary:** No module opens another module's SQLite file directly. Cross-module dependencies (e.g., `Entry.Pay` ↔ `Entry.Lease` or any module → `Entry.Books`) declare their dependency and call versioned `/api/v1/*` endpoints carrying `X-ERP-Id` (`erp_guid`), `X-Request-Id`, and `Idempotency-Key`.

---

## 3. Separation of Duties (SoD) & Authorization Matrix

| Persona / Session | Scope | What They Can Do | What Is Blocked |
| :--- | :--- | :--- | :--- |
| **Catalog Admin** (`/systems`) | Platform-wide (all ERPs) | Create/clone/backup/restore/archive ERP Systems; create/attach/disable module DBs per `erp_guid`; manage DEV↔TEST↔PROD pipelines; toggle global debug logging & inspect platform diagnostics | Cannot post financial transactions or directly administer an ERP's users/roles |
| **ERP Admin** *(Admin Duty in `erp.db`)* | One ERP System (`erp_guid`) | Manage ERP Users, Roles & Permissions, Per-Module Grants (`Operator` & `Module Admin`), Global ERP Settings, API Tokens & Integrations, and ERP Audit Trail | Cannot post operational transactions while in Admin Duty; cannot create new ERPs or access Catalog Admin |
| **Module Admin** *(Admin Duty in `erp.db`)* | Assigned Module(s) (`module_guid`) | Configure domain settings for assigned modules (e.g., CoA/Tax/Periods in Entry.Books; account mappings, fleet/rate defaults in Entry.Lease/Loan/Stock/Pay) | Cannot manage ERP Users/Roles (unless also `is_erp_admin`); cannot post operational entries while in Admin Duty |
| **Module Operator** *(Operational Duty in `erp.db`)* | Assigned Module(s) (`module_guid`) | Day-to-day operational workflows inside assigned modules (journals, invoices, leases, loans, stock movements, pay runs) according to their module operational role | Cannot edit users, roles, global settings, or module admin configuration |

> [!IMPORTANT]
> One person inside an ERP has **one user account** in `erp.db`, with **Dual-Duty sign-in** (separate Operational Duty and Admin Duty credentials/sessions). In a single session they are strictly either in **Operational Duty** or **Admin Duty** — never both at once.

---

## 4. UI & Navigation Rearchitecture

### Tier 1: Catalog Admin (`/systems`)
- **ERP Systems Tab:** Lists ERP Systems (displaying Name, Environment pill, `erp_guid` short badge with copy button, and attached module chips). Actions: **+ New ERP System**, **Manage Modules…** (create/enable/disable modules linked to `erp_guid`), **Clone ERP** (clones `erp.db` + module DBs together as one unit), **Backup/Restore `.zip`** (bundles the whole ERP unit), **Archive/Delete**.
- **Pipelines & Promotions Tab:** DEV ↔ TEST ↔ PROD promotion across linked ERPs.
- **Catalog Administrators Tab:** Manage platform Catalog Admins.
- **Global Platform Defaults Tab:** Default templates for newly provisioned ERPs.
- **Debugging & Diagnostics Tab:** Global `debugLogging` toggle, live `/health` status across all mounted modules, resolved log paths, `X-Request-Id` search, and sanitized diagnostic bundle export.

### Tier 2: Entry.ERP (`/erp` & `/erp/settings`)
- **App Launcher (`/erp`):**
  - Clean, calm landing screen showing the active ERP's enabled modules (Entry.Books + enabled operational modules).
  - In **Operational Duty:** Shows only modules the user has an operational role for (plus clear `No Access` state if needed).
  - In **Admin Duty:** Displays a clear **Admin Duty** banner, a prominent **ERP Administration (`/erp/settings`)** card (if `is_erp_admin`), and **Configure Module →** buttons on any module where the user holds `is_module_admin`.
- **Entry.ERP Administration (`/erp/settings`, with `/settings` redirecting here):**
  - Branded as **Entry.ERP Administration** (NOT Entry.Books!).
  - Tabs:
    1. **Global ERP Settings** (Entity profile, currency, timezone, locale, date/time format, branding logo, fiscal year defaults)
    2. **Users** (Create/edit users, Dual-Duty setup, `ERP Administrator` toggle, and a clean **Module Access Matrix** table: Module × `[Operational Role dropdown]` × `[Module Admin checkbox]`)
    3. **Roles & Permissions** (Manage ERP & module permission roles)
    4. **API & Integrations** (Scoped service tokens, integration identities, webhooks)
    5. **Audit Trail** (ERP governance & access history)

### Tier 3: Modules (`/`, `/leases`, `/loans`, `/stock`, `/payroll`)
- **Shared Topbar:** Shows Active Module icon & title, User Profile box (Name, `PROD/TEST/DEV`, `Operator` or `Admin Duty`, Timezone, and **Active ERP System** badge underneath), `⊞ Entry.ERP` switcher, `?` Help Manual link (pointing to the exact chapter), Theme toggle, `⚙` (opens `/erp/settings` for ERP Admins or My Account preferences), and Sign Out.
- **Entry.Books (`/`):** Contains purely bookkeeping & financial authority screens — Transactions, Chart of Accounts, Journal Ledger, Reports, AP, AR, Operations (Fiscal Periods & Close, 4-Eyes Approvals, Tax/GST/BAS, Fixed Assets), and a **Books Configuration** tab gated to `books` Module Admins (in Admin Duty).
- **Operational Modules (`/leases`, `/loans`, `/stock`, `/payroll`):** Each contains its own domain workspace plus a **Module Settings** tab gated to that module's Module Admin (in Admin Duty) for configuring GL account mappings (fetched via Entry.Books API) and local operational defaults.

---

## 5. Lossless Migration Strategy

On startup, `catalog.js` runs an idempotent, lossless migration for any existing installation:
1. **Assign GUIDs:** Generates an immutable `erp_guid` (UUIDv4) for every existing row in `systems` and creates corresponding `erp_modules` rows (`module_guid`, `erp_guid`, `module_type`, `status`, `db_filename`) for `books` and each enabled module.
2. **Extract `erp.db`:** Creates `erp.db` for each existing ERP and copies `users`, `roles`, `role_permissions`, `sessions`, `api_tokens`, `integration_identities`, `webhook_subscriptions`, `audit_logs`, and global ERP settings out of the existing `Entry.Books` SQLite DB into `erp.db`.
3. **Preserve User Grants:** Maps existing `admin` users to `is_erp_admin = 1` + `is_module_admin = 1` on their allowed modules, and maps existing operational roles + `allowedAppKeys` into `user_module_grants` so zero permissions are lost.
4. **Non-Destructive:** Marks `erp_migrated = 1` in `catalog.db` while leaving legacy tables in `Entry.Books` untouched as a read-only safety net. All *newly created* ERPs use the clean `data/erps/<erp_guid>/erp.db` + `data/erps/<erp_guid>/modules/<module_guid>.db` layout.

---

## 6. Phased Implementation & Documentation Roadmap

| Phase | Deliverables | Verification |
| :--- | :--- | :--- |
| **Phase 1: Catalog & `erp_guid` / `module_guid` Foundation** | Add `erp_guid` + `erp_modules` table to `catalog.db`; provision `data/erps/<erp_guid>/` for new ERPs; update Catalog Admin APIs (`GET/POST/PATCH` ERP systems & modules) and whole-ERP backup/clone helpers. | Unit & HTTP tests for `erp_guid` creation, module attachment, and lossless startup migration. |
| **Phase 2: Dedicated Per-ERP `erp.db` & Granular SoD** | Create `src/models/erp/erp-db.js` (users, Dual-Duty sessions, roles, `user_erp_grants`, `user_module_grants`, global ERP settings, integrations, ERP audit trail); implement automatic extraction migration from legacy `Entry.Books` DBs; update `src/app.js` middleware to authenticate against `erp.db` and enforce `is_erp_admin`, `is_module_admin`, and per-module operational roles. | Full Dual-Duty SoD test suite: Catalog Admin vs ERP Admin vs Module Admin vs Module Operator boundaries. |
| **Phase 3: UI & Navigation Rearchitecture** | Promote `/erp/settings` (with `/settings` redirect) as **Entry.ERP Administration** with the new **Module Access Matrix** in Users; separate **Books Configuration** inside Entry.Books; add **Module Settings** tabs (gated by Module Admin) to operational modules; update `/erp` Admin Duty view and Catalog Admin `/systems` ERP/Module cards (`erp_guid` badge + module management). | Browser + HTTP verification across Operator Duty, Module Admin Duty, ERP Admin Duty, and Catalog Admin. |
| **Phase 4: Strict Cross-Module API Boundary** | Ensure all operational modules read global ERP settings from `erp.db` context and financial metadata/postings strictly via Entry.Books `/api/v1/*` with `X-ERP-Id`, `X-Request-Id`, and `Idempotency-Key`. | Integration tests confirming zero cross-module DB coupling and end-to-end financial postings. |
| **Phase 5: Documentation Overhaul** | Author `ADR-0005` (ERP GUID, Per-ERP Identity DB & 3-Tier SoD); update `ARCHITECTURE.md`, `SECURITY.md`, `FEATURES.md`, `AGENTS.md`, and the 4-part Offline Manual (`docs/manual/`) to reflect the clean 3-tier model (Catalog Admin → Entry.ERP → Modules). | Link check and manual review across all chapters. |
