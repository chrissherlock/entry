# ADR-0004: Entry.ERP Single-Origin Express Shell & Satellite App Extraction

- **Status:** Accepted
- **Date:** 2026-12-07
- **Related:** [Entry as Financial Authority](../../devdocs/architecture/entry-financial-authority.md), [ADR-0001](./0001-financial-system-of-record-architecture.md), [ADR-0002](./0002-accounting-entity-and-ledger-boundaries.md), [ADR-0003](./0003-hybrid-module-and-external-app-architecture.md)

---

## 1. Decision

**Entry.ERP** is the umbrella suite wrapping **Entry** (the authoritative financial system of record) and specialised operational apps inside a **single-origin Express portal/navigation shell** hosted in a monorepo:

| Product Name | Mount Path | SQLite Storage | Ownership |
|---|---|---|---|
| **Entry.ERP Portal** | `/erp` | None (stateless navigation shell) | App launcher, shared topbar switcher, app discovery (`/api/v1/erp/apps`). |
| **Entry** *(Core Bookkeeping)* | `/` (and `/books`) | `<dataDir>/catalog.db` + `<dataDir>/systems/<slug>.db` | **Financial Authority:** GL, CoA, AR/AP, Tax/BAS, Multi-Currency/FX, Fixed Assets, Fiscal Periods, Bank Reconciliation, 4-Eyes Approvals, Financial Statements, Cash-Flow Forecasting, Audit Trail, `/api/v1/*` & Outbox. |
| **Entry.Lease** | `/leases` | `<dataDir>/apps/leases/<slug>.db` | Salary-packaged novated lease accounts, multi-vehicle fleet, deduction schedules, settlements, and FY/FBT tax savings. |
| **Entry.Loan** *(planned extraction)* | `/loans` | `<dataDir>/apps/loans/<slug>.db` | Home loan & offset daily interest audit and statement variance tracking. |
| **Entry.Stock** *(planned extraction + Phase 4)* | `/stock` | `<dataDir>/apps/stock/<slug>.db` | Multi-location inventory, UoM, transfers, batch/lot tracking, and specialist extensions. |
| **Entry.Pay** *(planned extraction)* | `/payroll` | `<dataDir>/apps/payroll/<slug>.db` | Employee master, pay runs, deduction schedules, and payslips. |

---

## 2. Deployment & Isolation Rules

1. **Single-Origin Mounted Mode (Default for Local Installs):** One Express process (`launchd` / `systemd`) mounts Entry and each enabled Entry.ERP app under its path prefix (`/leases`, `/loans`, `/stock`, `/payroll`). Same-origin hosting eliminates CORS friction and shares session cookies and WCAG theme assets.
2. **Standalone Mode (Supported Without Rewrite):** Every app exports a `create<App>App(...)` Express factory that can run in its own standalone Node process behind a reverse proxy, communicating with Entry strictly over HTTP `/api/v1/*` using a Managed Integration Identity (`#20`).
3. **Strict Database Isolation:** Every extracted app owns its own SQLite file under `<dataDir>/apps/<appKey>/<systemSlug>.db`. Extracted apps **never** write directly to Entry's ledger tables (`journal_entries`, `journal_lines`, `accounts`); financial postings are submitted exclusively via Entry's `/api/v1/accounting/commands` boundary.
4. **Automatic Lossless Migration:** When an extracted app opens for an existing bookkeeping system whose legacy Entry DB contains rows for that domain (e.g., `novated_lease_*`), a one-time idempotent migration copies all records losslessly into the app's own SQLite DB without deleting historical ledger entries.
