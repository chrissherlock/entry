# Entry.ERP & Entry.Books — Complete Feature Guide

**Entry.ERP** is a self-hosted, local-first business suite anchored by **Entry.Books** (`/`), a double-entry bookkeeping platform and financial system of record built with Node.js, Express 5, and built-in SQLite (`node:sqlite`). It combines approachable everyday bookkeeping and interactive split-screen accountancy courses with isolated operational apps (**Entry.Lease**, **Entry.Loan**, **Entry.Stock**, **Entry.Pay**, and standalone **`erp.leasing`**), centralized per-app user access, enterprise-grade internal controls, international tax compliance, and ERP-style **DEV → TEST → PROD** change management.

---

## Table of Contents

1. [Operational Duty Workspace & Daily Bookkeeping](#1-operational-duty-workspace--daily-bookkeeping)
2. [Sign-In, Dual-Duty Security & 15 Specialized RBAC Roles](#2-sign-in-dual-duty-security--15-specialized-rbac-roles)
3. [GAAP Financial Statements, Tax / BAS & Budgeting](#3-gaap-financial-statements-tax--bas--budgeting)
4. [Database-Per-System Catalog & Backup / Restore](#4-database-per-system-catalog--backup--restore)
5. [DEV → TEST → PROD Pipelines, Signed Releases & De-Identified Cloning](#5-dev--test--prod-pipelines-signed-releases--de-identified-cloning)
6. [Sub-Ledgers, Month-End, Fixed Assets & Enterprise Controls](#6-sub-ledgers-month-end-fixed-assets--enterprise-controls)
7. [Interactive Tutorials Hub & Declarative Tutorial DSL](#7-interactive-tutorials-hub--declarative-tutorial-dsl)
8. [Accessibility (WCAG 2.2 Level AAA), Themes & Regionalization](#8-accessibility-wcag-22-level-aaa-themes--regionalization)

---

## 1. Operational Duty Workspace & Daily Bookkeeping

![Entry Operational Duty Dashboard](docs/screenshots/02-operational-dashboard.png)

- **Real-Time Balance Header:** Live **Assets**, **Liabilities**, **Equity**, and **Net Income** KPI cards stay synchronized with the General Ledger after every posting.
- **Six Transaction Entry Modes:**
  - **Expense**, **Income**, and **Transfer** quick forms with live debit/credit flow preview.
  - **General Journal** multi-line split entries with real-time balance verification and integer-cent math (zero floating-point drift).
  - **Adjusting Entries** with zero-cash guardrails and **Auto-Reversing Accruals** for period-end accruals.
  - **Recurring & Formula Templates** for automated rent, depreciation, subscriptions, and percentage-based allocations.
- **Itemized Receipts & Offline OCR:** Attach receipt images or PDFs (magic-byte validated, SHA-256 hashed, stored in each system's isolated `attachments/` folder) and run local offline OCR to extract merchant, date, receipt number, and itemized line items.
- **Hierarchical Chart of Accounts:** Group accounts across `Assets`, `Liabilities`, `Equity`, `Income`, and `Expenses` with parent/sub-account roll-ups, contra-account flags, cash-flow buckets, non-cash flags, archiving, and Cost Center / Department tags.
- **Optional Business / Merchant Metadata & Tax-Deductible Giving:** Attach optional `merchant_name`, `merchant_category`, and `receipt_ref` metadata to journal lines with autocomplete suggestions (`GET /api/v1/merchants`) and **Expenses by Business** aggregation (`GET /api/v1/reports/expenses-by-business`), plus **Tax-Deductible Giving** flags (`is_tax_deductible`, `gift_receipt_ref`, `gift_notes`, automatic DGR default on `5720`) and an Australian Financial Year (`1 Jul – 30 Jun`) **Giving Report** (`GET /api/v1/reports/giving`).
- **Immutable Auditability:** Posted journal entries are never silently deleted — mistakes are corrected with **Void / Reversing Entries** linked directly in the Journal Ledger and Account Registers.

---

## 2. Sign-In, Dual-Duty Security & 15 Specialized RBAC Roles

![Entry Sign-In Screen](docs/screenshots/01-signin.png)

- **3-Tier Architecture (`ADR-0005`):**
  - **Catalog Administrators** (`data/catalog.db`) manage ERP Systems (each with an immutable `erp_guid`), attach & provision isolated module databases (`erp_modules` keyed by `module_guid`), run DEV ↔ TEST ↔ PROD pipelines, and monitor the **Version & Compatibility Matrix** and **Debugging & Diagnostics** — completely separate from ERP users.
  - **Entry.ERP Control Plane** (`data/erps/<erp_guid>/erp.db`, `/erp/settings`) owns per-ERP Global Settings, Users, Roles, granular **Module Grants** (`is_erp_admin` + per-module `operational_role` and `is_module_admin`), and the ERP Audit Trail.
  - **Isolated Modules** (`Entry.Books`, `Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`) each own their own SQLite database with baseline `PRAGMA user_version` + `schema_migrations` guards (`SCHEMA_NEWER_THAN_APP` / `SCHEMA_TOO_OLD` and automatic pre-migration `.bak` backups).
- **Dual-Duty Authentication & Strict Separation of Duties:**
  - A single user account can hold an **Operational Duty** role (e.g., `Business Owner`, `Controller`, `Bookkeeper`) and an **Admin Duty** role (e.g., `System Administrator`, `IT Administrator`, `Security Administrator`) with **two distinct passwords**.
  - Signing in under **Admin Duty** strips all operational permissions and routes strictly to `/settings`; signing in under **Operational Duty** strips all administrative permissions (`users.manage`, `roles.manage`, `settings.system`, etc.).
- **15 Predefined Accounting-Industry Roles + 24 Granular Permissions + Custom Roles:**
  - *Administration:* `admin` (Super Administrator), `it_admin`, `security_admin` (includes `tokens.manage`), `compliance_officer`.
  - *Operations:* `owner` (Business Owner), `controller`, `accountant`, `treasurer` (includes `fx.rates.manage` & `loan_audit.manage`), `ap_specialist`, `ar_specialist`, `payroll_admin` (includes `novated_leases.manage`), `bookkeeper`, `clerk`.
  - *Oversight:* `auditor`, `viewer` (Executive Read-Only).
  - *Permission Groups:* Ledger & Transactions, Internal Controls (SoD), Chart of Accounts, Period Controls, Bookkeeping Systems, Audit & Compliance, Administration (including `tokens.manage`), **Multi-Currency & FX** (`fx.rates.manage`, `fx.revalue`), and **Personal Finance & Shadow Audit** (`loan_audit.manage`, `novated_leases.manage`).
- **Scoped API Service Tokens & Public `/api/v1/` API:** Mint hashed bearer tokens (`tokens.manage`) grouped by permission domain — including operational scopes (`ledger.view`, `journal.create`, `fx.rates.manage`, `loan_audit.manage`, `novated_leases.manage`, etc.) even when signed in as Super Administrator under Admin Duty — with optional expiry, instant revocation, `Idempotency-Key` support, and sliding-window rate limiting.
- **Mandatory Catalog Password Reset & Empty-Catalog Guard:** Fresh installs require changing the default Catalog Admin password before unlocking the catalog; when 0 bookkeeping systems exist, the Sign-In card guides straight to Catalog Admin.
- **Duty-Tagged Audit Trail:** Every audit log entry permanently records UTC + actor-local timestamps, timezone/DST state, actor role, and active duty (`Admin Duty`, `Operator`, or `System`).
- **Colour-Coded Sign-In Dropdown & Default System:** Groups systems into **Production**, **Testing (UAT)**, **Development**, and **Tutorial** optgroups with distinct WCAG AAA colours and automatically pre-selects the Catalog Admin's pinned **★ Default** system.

---

## 3. GAAP Financial Statements, Tax / BAS & Budgeting

![Entry Financial Statements & Reports](docs/screenshots/03-financial-reports.png)

- **Complete Financial Reporting Suite:**
  - **Income Statement (P&L)**, classified **Balance Sheet**, **Indirect Cash Flow Statement**, **Statement of Changes in Equity**, **As-Of Trial Balance**, and **Tax / BAS Return**.
  - Click any account line to drill down into its chronological **Account Ledger Register** with running balances, counterparties, carry-forward totals, and void links.
  - Export any report to **CSV** or **Print / Save as PDF**.
- **International Indirect Tax Engine:**
  - Built-in presets for **Australia (10% GST + ATO BAS boxes `G1`/`G10`/`G11`/`1A`/`1B`/`W1`/`W2`/`NET`)**, **New Zealand (15% GST)**, **United Kingdom (VAT + HMRC Boxes 1–7)**, **European Union (VAT)**, **Canada (GST/HST)**, **United States (Sales Tax)**, and **Custom** tax codes.
  - Supports Tax-Inclusive and Tax-Exclusive entry with exact integer-cent math and one-click **Tax / BAS Settlement** postings.
- **12-Month Budgets & Variance Analysis:** Hierarchical sub-account roll-ups, actual vs. budget variance tracking, and copy-from-prior-year initialization.
- **Multi-Currency & FX Engine (Phase 1):** Seeded ISO-4217 currency registry (0-, 2-, and 3-decimal minor units), integer nanounit (`10⁹`) exchange rate store (`spot`, `period_end`, `average`) with CSV import, prior-date/inverse lookups, and `BigInt` banker's half-to-even conversion (`/api/v1/currencies`, `/api/v1/fx/rates`).

---

## 4. Database-Per-System Catalog & Backup / Restore

![Catalog Admin Systems Table](docs/screenshots/04-catalog-systems.png)

- **Isolated SQLite Databases:** Every bookkeeping system lives in its own SQLite WAL-mode database (`data/systems/<slug>.db`) with its own `attachments/` folder.
- **Streamlined Catalog Admin (`/systems`):** Clean 4-column table with environment pills (`PROD` / `TEST` / `DEV` / `TUTORIAL`), `★ Default` badge, Pipeline tags, compact fiscal year display, one-click **Backup (`.zip`)**, and an accessible **`Manage ▾`** menu.
- **One-Click `.zip` Backup & Restore:** Zero-dependency PKZIP 2.0 archive bundling the SQLite database, all receipt/PDF attachments, and a verified `manifest.json` — restorable as a brand-new system or over an existing database.
- **Guided New System Wizard (`/systems/new`):** Configure system metadata, environment tier, Master System Administrator (Admin Duties), custom Chart of Accounts, and Opening Balances atomically.

---

## 5. DEV → TEST → PROD Pipelines, Signed Releases & De-Identified Cloning

![DEV to TEST to PROD Pipelines & Signed Releases](docs/screenshots/05-pipelines-and-releases.png)

- **One-Click Pipeline Provisioning (`+ Set Up Pipeline`):**
  - **From Existing System (`DEV`, `TEST`, or `PROD`):** Start from any environment — Entry automatically creates the other two missing environments (e.g., starting from `DEV` creates linked `TEST` & `PROD`; starting from `PROD` creates linked `DEV` & `TEST`) using De-Identified or Structure-Only clones and wires all three into one governed pipeline.
  - **New from Scratch:** Spins up fresh **DEV**, **TEST**, and **PROD** databases linked into a single governed pipeline.
  - **Link Existing:** Connects standalone databases into a pipeline.
- **PII De-Identified Cloning (`src/models/catalog/deidentify.js`):**
  - Deterministically pseudonymises Contacts (`Vendor 001` / `Customer 001`), Payroll Employees (`Employee 001`), and Users (`Sandbox User 001`), wipes active sessions, resets credentials to a sandbox password, redacts emails/phones/names in free text, and strips all binary receipt/PDF attachments — while preserving **100% of double-entry balance invariants**.
  - Also supports **Structure-Only Cloning** (configuration only, zero transactions).
- **Signed Change Packages & Staged Governance (`src/models/catalog/change-packages.js`):**
  - Snapshots portable configuration only (Chart of Accounts, Tax Settings & Codes, Roles, Regional Settings, Departments, Recurring Templates) — **never overwrites Production transactions**.
  - Fingerprinted with canonical **SHA-256** and **HMAC-SHA256** signatures; exportable/importable as `.entrypkg.json` with tamper rejection.
  - **3-Step Progress Tracker (`1. DEV ✓ → 2. Verified in TEST ✓ → 3. Live in PROD ✓`):** Enforces **Dry-Run Diff Preview**, **automatic pre-promotion `.zip` backups**, and mandatory **TEST Verification Sign-Off** before Production promotion unlocks.
- **Consolidated Migration Audit Trail:** Every promotion writes **one unified `Migration Promotion` audit entry** (filterable via the **`Migrations`** pill in Settings → Audit Trail) with an expandable full report showing provenance, TEST sign-off, backup filename, and every exact `before → after` field change.
- **Unmistakable In-App Environment Banners:** Persistent WCAG AAA top ribbons on **DEV** (Blue/Cyan), **TEST** (Amber/Gold), and **Tutorial** (Purple), while keeping **PROD** clean with a subtle emerald `PROD` pill.

---

## 6. Sub-Ledgers, Month-End, Fixed Assets & Enterprise Controls

- **Accounts Payable (AP):** Vendors, Purchase Orders, Vendor Bills, partial/multi-bill payments, and AP Aging reconciled to the General Ledger.
- **Accounts Receivable (AR):** Customers, Invoices, Payments, Credit Memos, AR Aging reconciled to GL, Bad Debt Allowance, and Customer Statements.
- **Bank & Credit Card Reconciliation:** Statement matching with **CSV / OFX import**, bank-fee adjustments, void protection, and reopen support.
- **Monthly Fiscal Periods & Year-End Close:** `OPEN` / `SOFT_CLOSED` / `CLOSED` period states, closing checklists, global period locking, and automated Year-End Close rolling Net Income into Retained Earnings.
- **Fixed Assets & Schedules:** Straight-line depreciation (Land is never depreciated), gain/loss asset disposals, and prepaid/deferred amortization schedules.
- **Home Loan & Offset Daily Interest Audit (`Operations → Loan & Offset Audit`):** Non-destructive shadow calculation and statement reconciliation engine built on top of the authoritative General Ledger — reconstructs daily loan principal and multi-offset balances (`offset_ratio`, `cap_at_loan` vs. `allow_negative_net`), supports mid-period rate changes, `365` / `366` / `actual_365_366` day-count rules, `same_day` vs. `next_business_day` cutoffs, day-by-day formula & journal-entry inspection, bank statement variance classification (`Matched` vs. `Variance Flagged`), and interactive **What-If** assumption comparison.
- **Entry.ERP Workspace Hub (`/erp`) & Isolated Satellite Apps:** Unified single-origin Express navigation shell (`⊞ Entry.ERP`) with a persistent **Workspace Hub Sidebar** (Entity context switcher, one-click module database provisioning, per-module local configuration editor, and Central Diagnostics & Logs view) launching **Entry.Books** alongside five isolated operational apps — each running on its own SQLite database with `/health`, `/api/v1/config`, centralized per-app user entitlements, and strict adherence to Entry.Books as Financial Authority (see [ADR-0004](docs/adr/0004-entry-erp-shell-and-app-extraction.md) & [Master Plan](devdocs/architecture/master-plan-unifying-erp-books.md)):
  - **Entry.Lease (`/leases` & `/leasing`, or standalone `node apps/leasing/server.js`)** — Unified commercial, equipment, and Australian salary-packaged novated leasing workbench with a top mode switcher:
    - **Novated Lease Workbench (`/leases`) & `NOVATED_PACKAGING` Extension:** Packaging accounts, multi-vehicle fleet editing (with diff-based audit logging and live residual GL balances), Deeds of Novation, effective-dated pre-tax/post-tax (ECM) schedules, running-cost packaging pool transactions, Australian FY/FBT tax & GST savings reports, and clean **Deed Reversion** (`LEASE_NOVATION_REVERTED`).
    - **Commercial & Equipment Leasing (`/leasing`):** Generic **LESSOR**, **LESSEE**, and **NOVATING_EMPLOYER** single & master leases, multi-party roles, **AASB 16 / IFRS 16** (single model, short-term & low-value exemptions, CPI remeasurement) & **ASC 842** (Finance vs Operating straight-line plug, CPI variable expense) accounting engines, **Lease-vs.-Borrow-to-Buy NPV/ADR** & **Lessor IRR / SLV / TV** calculators, **US Rev. Proc. 75-21 & IRC §467** tax guardrails, **10-role Leasing RBAC & 5 SoD guardrails** (plus `BOOK_OWNER` personal-book mode), **UCC-1 / PPSR & 30-day Insurance suspense alerts**, **Delinquency Aging (`0–30` to `180+`, `90+` non-accrual)**, **Securitization Pools**, and an idempotent **Transactional Outbox** dispatching all 11 lifecycle events to `POST /api/v1/ledger-events`.
  - **Entry.Loan (`/loans`)** — Full interactive home loan & offset daily interest audit workbench: facilities, rate periods, linked offset accounts, daily interest audit with What-If overrides, and bank statement variance reconciliation.
  - **Entry.Stock (`/stock`)** — Full interactive perpetual inventory workbench: SKU management (Weighted-Average & FIFO), purchases, sales/COGS, physical count adjustments, and per-item movement history posting balanced entries to Entry.Books.
  - **Entry.Pay (`/payroll`)** — Full interactive payroll workbench: CSV paste & parse, dynamic employee pay lines with live totals, GL account selectors, and posted payroll history linked to Entry.Books journal entries.
- **Entry.Books Operations (`/`):** Streamlined to core bookkeeping controls only — **Fiscal Periods & Close**, **4-Eyes Approvals**, **Tax & GST / BAS**, and **Fixed Assets & Schedules** (with Payroll, Inventory, Loans, and Leases living cleanly in their dedicated apps).
- **Enterprise Controls, Inventory & Payroll:**
  - **Control Account Enforcement & Subledger Tie-Out (`ADR-0006`):** Chart of Accounts control accounts (`is_control_account`, `owner_module_key`, `owner_module_guid`, `allow_manual_override`) are managed strictly under **Admin Duty** with non-zero balance confirmation. Manual journal entries and casual voids touching control accounts are blocked by default (`403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` / `CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`), cross-module `SUBLEDGER_API` writes are rejected (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`, dead-lettered by outbox dispatchers), and authorized Approvers/Owners/Controllers/Accountants (`books:control_account_override`) may record audited overrides (`OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`). Reconcile GL vs. subledger balances and drill into manual overrides via **Reports → Control Account Tie-Out**.
  - **4-Eyes Approvals:** Database-enforced `created_by_user_id != approved_by_user_id` approval queue above configurable dollar thresholds.
  - **Perpetual Inventory & COGS:** FIFO and Weighted-Average costing plus physical count shrinkage adjustments.
  - **Payroll Register & CSV Import:** Gross wages, PAYG tax withholding, employer superannuation, and one-click balanced multi-line payroll postings.

---

## 7. Interactive Tutorials Hub & Declarative Tutorial DSL

![Interactive Tutorials Hub](docs/screenshots/06-tutorials-hub.png)

- **Dedicated Tutorials Library (`/tutorials`):** Browse and launch multiple hands-on accounting courses, each strictly isolated in its own dedicated tutorial SQLite database:
  - **Mazo Resells — Year 1 (AUD):** 12-month Australian small-business journey (44 accounts, GST/BAS, inventory, consignment, payroll, boutique expansion, Year-End Close, and 4 quizzes).
  - **Personal Finances — Year 1 (AUD):** 12-month personal double-entry mastery (21 accounts, Net Worth, credit cards without double-counting, savings transfers, car loan principal vs. interest, ETF investing, emergency fund, and Year-End Net Worth Close).

![Split-Screen Interactive Tutorial with Gliding Spotlight](docs/screenshots/07-tutorial-splitscreen.png)

- **Split-Screen Guided Experience (`/tutorial`):**
  - **Gliding & Pulsating Red Spotlight Circle:** Smoothly guides you across tabs, dropdowns, inputs, and buttons (including multi-target sub-steps) with a runtime `Spotlight: On / Off` toggle.
  - **Visual Auto-Fill Demonstration Playback:** Every automated step visually demonstrates typing, opens a visual `<select>` dropdown preview popover, displays floating `Field → Value` callout pills, and tracks every field with the spotlight circle so learners can see exactly how to do it themselves.
  - **Try It Yourself Validation & Quizzes:** Enter journal lines manually in Entry's live form and get instant, line-by-line accounting feedback plus quarterly mastery badges.
  - **Safe Isolation & Factory Reset:** Tutorial databases are colour-coded purple and can be factory-reset to Step 0.1 without ever touching real books.
- **Declarative `.tutorial` DSL:** Drop any plain-text `.tutorial` file into `tutorials/` for zero-code custom courses with compile-time balance validation (documented in the User Manual's Appendix A).

---

## 8. Accessibility (WCAG 2.2 Level AAA), Themes & Regionalization

- **Light, Dark & Auto (Day / Night) Themes:** Defaults to Light Mode, supports Dark Mode and timezone-aware Auto Day/Night switching (`06:00–18:59` Light, `19:00–05:59` Dark) persisted per user.
- **WCAG 2.2 Level AAA Compliance:** Automated contrast verification (≥ 7:1 in both Light and Dark modes), 44×44px target sizes, 3px high-visibility focus rings, skip-to-main-content links, ARIA live regions, roving tablist keyboard navigation, keyboard-operable split-pane resizer, `prefers-reduced-motion`, and `forced-colors` support.
- **UTC Storage & Per-User Timezones:** All timestamps are stored strictly in UTC alongside immutable actor-local snapshots; every user can inherit system regional defaults or configure personal country, timezone, locale, date/time format, and currency overrides.
- **Built-In Offline User Manual (`/manual`):** Full 6-chapter + Appendix A accountancy & software guide accessible offline from Entry's `?` help button (including the Sign-In screen).
- **Per-System Organisation Branding:** Upload a custom organisation logo (PNG/JPEG/WebP/GIF, magic-byte validated) per bookkeeping system in **Settings → System** to replace the default Entry mark (`⇄`) in the top header and Sign-In screen.


---

## 13. API-First ERP Integration Platform & Operational Hardening

- **Versioned OpenAPI 3.1 Contract:** Machine-readable specification checked in at `docs/openapi/v1.json` and served live at `GET /api/v1/openapi.json`.
- **Canonical Accounting Command & Posting Boundary:** External apps and first-party modules submit business events (`invoice.issue`, `receipt.record`, `bill.record`, `bill.pay`, `inventory.event`, `journal.post_external`, `journal.reverse`) via `POST /api/v1/accounting/commands` without duplicating accounting rules or supplying arbitrary posting lines.
- **Managed Integration Identities:** Distinct `int:<slug>` integration principals (`/api/v1/integrations`) with capability tiers, ledger scoping, credential rotation, revocation without record deletion, and `X-External-Actor` + `X-Request-Id` audit attribution.
- **Transactional Event Outbox & Signed Webhooks:** Committed commands emit outbox events atomically with HMAC-SHA256 signatures, secret rotation, exponential-backoff retries, dead-letter tracking, and audited operator replay (`/api/v1/webhooks/*`, `/api/v1/outbox/*`).
- **Integration Observability & Reconciliation:** End-to-end correlation tracing (`GET /api/v1/integrations/trace`), external-reference reconciliation (`POST /api/v1/integrations/reconcile`), and operational queue metrics (`GET /api/v1/integrations/metrics`).
- **Admin Diagnostics & Secure First-Run Setup:** In-app **System Diagnostics & Error Logs** (`GET /api/v1/diagnostics`), global `role="alert"` UI error banner with `requestId` and **Copy Error Details**, `/livez` & multi-DB `/readyz` readiness probes, and secure first-run setup replacing `admin/admin`.
- **Novated Lease Vehicle Editing & Diff-Based Auditing:** Edit existing vehicles in **Operations → Novated Leases** with automatic `{ from, to }` diff recording (`novated_lease.vehicle_update`) in the Audit Trail.
- **Hybrid Module Registry & Sample External App:** Register, enable, and disable built-in first-party modules or external ERP apps (`/api/v1/modules`) without ever affecting posted financial history (`ADR-0003`, `examples/sample-pos-module.mjs`).
- **Shared Business Dimensions & External References:** Manage canonical **Projects**, **Locations** (branches/warehouses/stores/tanks), and external-system ID mappings (`/api/v1/dimensions/*`) with dimensional P&L reporting that preserves historical interpretability after archival.
- **Redesigned Operations Workspace:** Cohesive domain groups (**Period & Governance**, **Business Modules**, **Personal & Household**) with separate first-class tabs for **4-Eyes Approvals**, **Inventory & COGS**, and **Payroll Register**, plus a persistent **All / Business SMB / Personal Finance** context filter.
