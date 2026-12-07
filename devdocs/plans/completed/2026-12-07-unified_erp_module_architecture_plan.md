# Master Plan: Unifying `erp.books`, Satellite Services, Identity, and Configuration

**Date:** 2026-12-07  
**Status:** Proposed / Ready for Roadmap & Implementation  

> *Disclaimer: This plan covers software architecture and general bookkeeping/operational design only—not financial, tax, or legal advice.*

---

## 1. Architectural Vision & Guiding Principles

1. **Financial Authority in `erp.books` (Entry):**
   - `erp.books` is the single financial system of record at the center of the business ecosystem.
   - It owns the chart of accounts, double-entry journal postings, sub-ledger balances, tax/GST rules, accounting period locks, audit trails, and statutory financial statements.
   - Participating systems—whether standalone Express services or specialized operational modules—never write directly to `erp.books` SQLite database tables or duplicate its accounting logic.
2. **Operational Autonomy per System:**
   - Each standalone system or module (such as a separate Express leasing service, loans module, inventory, or fixed assets) manages its own operational workflows, its own SQLite database, and its own local configuration.
   - Operational systems describe *what happened* in business terms; `erp.books` determines the *financial consequences*.
3. **Decentralized Configuration, Centralized Glue:**
   - `catalog admin` continues to manage database definitions and global system state.
   - Each `erp.books` database and each satellite system owns its own local configuration schema and validation.
   - A thin integration, identity, and UI shell/sidebar layer links them into one cohesive experience.
4. **Reliability & No Silent Failures:**
   - Every API call carries a correlation ID (`X-Request-Id`).
   - Financial write endpoints require idempotency keys (`Idempotency-Key`).
   - SQLite transactions use nested-transaction guards (`withTransaction` / `SAVEPOINT`) and deterministic rollbacks.
   - UI mutations surface explicit validation and server errors with copyable diagnostic details.

---

## 2. Core System Boundaries & Responsibilities

| Layer / System | Primary Ownership | Database & State Scope | Integration & UI Role |
| :--- | :--- | :--- | :--- |
| **Shared Identity & Auth** | User accounts, authentication sessions/tokens, role/permission claims | Dedicated shared user/auth store | Issues unified session/token context (`userId`, `activeEntityId`, `activeLedgerId`, `roles`) across all systems |
| **Catalog Admin** | Database registry, global system state, system/instance descriptors | Global catalog / system-state store | Tracks available databases/systems and global state; hooks into creation/provisioning flows |
| **`erp.books` (Entry)** | General ledger, sub-ledgers, tax, periods, controls/approvals, financial statements | Per-system / per-book SQLite database + own local config | Validates business/financial events, posts double-entry journals, exposes lookup/posting APIs and logs |
| **Standalone Operational Systems** *(e.g., Express Leasing, Loans, Inventory, Fixed Assets)* | Domain workflows (`LESSOR` / `LESSEE` contracts, schedules, residuals, asset lifecycles, stock movements) | Own local SQLite database + own local config | Reads reference/financial context via API; enqueues local outbox events and posts financial events to `erp.books` |
| **Unified Shell & Sidebar** | Navigation, system/book creation & configuration entry points, log/error lookup | Stateless UI / thin routing & aggregation layer | Provides persistent sidebar to create/configure systems, switch active entity/book, and view diagnostics |

---

## 3. Shared Contracts & Cross-System Glue

### A. Common Context & Headers
* **Entity & Ledger Context:** Every cross-system request and local domain record carries `entityId` (legal/accounting entity) and `ledgerId` (target `erp.books` book) alongside `userId` / `serviceId`.
* **Request Correlation (`X-Request-Id`):** Generated at the entry boundary and propagated across requests and structured error logs so any `requestId` displayed in the UI maps directly to server logs.
* **Idempotency (`Idempotency-Key`):** Required on financial event/posting endpoints so network retries or outbox replays never double-post journal entries.

### B. Transactional Outbox $\rightarrow$ `erp.books` Financial Posting Flow
1. A satellite service (such as the standalone Express leasing app) executes its local operational write and inserts a row into its local `outbox_events` table inside **its own SQLite transaction**.
2. A background dispatcher in that service sends pending outbox events to `erp.books` (`POST /api/v1/ledger-events`) with `Idempotency-Key`, `X-Request-Id`, `entityId`, and `ledgerId`.
3. `erp.books` validates period locks, applies accounting and tax rules, writes balanced double-entry journal entries inside its own safe transaction, and returns the resulting posting reference (`journalEntryId`).
4. The satellite service records the posted status and `journalEntryId` locally and retries transient failures with exponential backoff.

### C. Per-System Configuration & Sidebar Hub
* **Local Config Ownership:** Each system (`erp.books` per-database config and each satellite Express app) defines, stores, and validates its own configuration (endpoints, credentials, operational defaults, schedule/rule settings), referencing `erp.books` accounts, tax codes, and entities via API lookups rather than hardcoding ledger logic.
* **Standardized Discovery & Health:** Each system exposes a predictable configuration interface and `/health` readiness endpoint.
* **Sidebar Creation & Management:** A persistent sidebar in the unified shell allows users to:
  1. Switch active `entityId` / `ledgerId` context across modules.
  2. **Create** a new book or satellite system workspace (updating `catalog admin` global state and triggering per-system initialization hooks).
  3. **Configure** each system directly via its own configuration interface.

---

## 4. Reference Domain Blueprint: Standalone Express Leasing Module

Designed as a completely separate, API-first Express application with its own SQLite database (`data/leasing.sqlite`) and local configuration, communicating exclusively with `erp.books` via versioned APIs:

1. **Generic Role & Contract Model:**
   - Supports both **`LESSOR`** (owning/financing assets, billing rent, tracking residual/remarketing outcomes) and **`LESSEE`** (tracking commitments, schedules, residual/balloon targets, and settlements).
   - Supports single-transaction leases and **master leases** (boilerplate terms + multiple equipment/asset schedules), across finance, operating, service, and salary-packaged/novated arrangements.
2. **Asset, Delivery & Protection Lifecycle:**
   - Tracks equipment/asset metadata, unit/aggregate costs, capitalized soft costs vs. base cost, staggered deliveries (**interim lease term** consolidating into a **primary/base lease term**), commitment/nonutilization fees, locations, ownership markings, waivers, and security/lien filings.
3. **Flexible Schedules & Adjustments:**
   - Effective-dated schedule lines supporting monthly/quarterly/semiannual/annual frequencies, advance vs. arrears, level or stepped payments, rate/tax adjustment clauses, grace periods, and late-payment rules.
   - Optional salary-packaging/novated extensions (pre-tax vs. post-tax splits, packaging pool balances, ECM/FBT tracking) layered cleanly onto the core contract model.
4. **End-of-Term, Casualty, Termination & Default Mechanics:**
   - Models purchase options (fair market value vs. fixed price), renewal options, right of first refusal, upgrade rights, sublease rights, and lessor put/termination rights.
   - Tracks time-indexed **casualty / stipulated loss value** and **termination value** schedules, insurance offsets, default triggers, and remedies.
5. **Financial Events Emitted to `erp.books`:**
   - `lease.accepted` / `lease.commenced`
   - `lease.schedule_posted` (periodic rent, billing, or packaging deduction allocation)
   - `lease.modified` / `lease.rate_adjusted`
   - `lease.casualty_settled` / `lease.terminated_early`
   - `lease.expired` / `lease.asset_disposed`

---

## 5. Phased Implementation Roadmap

### Phase 1: Core Reliability, Transaction Safety, Logging & Error Surfacing
* **SQLite Transaction Guard:** Implement a shared `withTransaction(db, fn)` helper checking `db.isTransaction` (using `SAVEPOINT` when nested and guaranteed `ROLLBACK` on error), resolving nested transaction crashes (`ERR_SQLITE_ERROR`).
* **Structured Logging & `requestId`:** Add `X-Request-Id` middleware and structured JSON error logging to `stderr` (`~/Library/Logs/entry.err.log`), returning `{ error: { code, message, requestId } }` without leaking `file:///` paths in browser responses.
* **Visible UI Error Feedback:** Route frontend mutations through a central fetch helper that preserves `requestId`, remove empty `catch {}` blocks, show inline validation errors, and render a dismissible alert banner with **Copy Error Details**.
* **Documentation:** Maintain `TROUBLESHOOTING.md` and `devdocs/` alongside implementation.

### Phase 2: Shared User Database & Unified Context Envelope
* **Central Identity Store:** Consolidate user authentication into a shared user database/service issuing unified session/token context (`userId`, `activeEntityId`, `activeLedgerId`, `roles`).
* **Consistent Scoping:** Enforce authentication and `entityId` / `ledgerId` scoping across `erp.books` and satellite APIs.

### Phase 3: `catalog admin`, Creation/Configuration Sidebar & Per-System Config
* **Sidebar Hub:** Build the persistent shell sidebar for creating new books/systems, switching active entity/book context, and opening each system's configuration screen.
* **Catalog + Local Config Coordination:** Keep global database/system state in `catalog admin`, run provisioning hooks on creation so each system initializes its own SQLite database, and preserve per-system local configuration ownership.
* **Central Diagnostics View:** Surface log locations (`~/Library/Logs/entry.err.log`, `entry.out.log`), `/health` status across registered modules, `requestId` search, and diagnostic bundle export.

### Phase 4: Standalone Express Leasing Service (`erp.leasing`) Over API
* **Standalone App & Schema:** Stand up the separate Express leasing service with its own SQLite database, local configuration, and `/health` + config endpoints.
* **API-Only Integration:** Implement `POST /api/v1/ledger-events` (with `Idempotency-Key` and `X-Request-Id`) and lookup endpoints in `erp.books`, wired to the leasing app's local `outbox_events` dispatcher.

### Phase 5: Broader Ecosystem Modularization
* **Hive Off Remaining Operational Domains:** Extract or build **Loans**, **Fixed Assets**, **Inventory/Stock**, **Purchasing**, **Sales**, and **Projects** onto the same shared user auth, sidebar/config hub, and `erp.books` financial-authority contract.

---

## 6. Verification Checklist

- [ ] Zero `ERR_SQLITE_ERROR` (`cannot start a transaction within a transaction`) failures on nested or chained database writes.
- [ ] All non-`2xx` responses return a `requestId`, log structured JSON to `~/Library/Logs/entry.err.log`, and surface a visible UI error banner with copyable details.
- [ ] Single sign-on via the shared user database propagates `userId`, `activeEntityId`, and `activeLedgerId` seamlessly across `erp.books` and satellite services.
- [ ] Creating or configuring a system from the sidebar initializes its workspace via `catalog admin` + local config without manual database stitching.
- [ ] The standalone Express leasing app operates with its own SQLite database and posts all financial consequences into `erp.books` exclusively through versioned, idempotent APIs.