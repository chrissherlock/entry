# Entry.ERP & Entry.Books — Complete Feature Guide

**Entry.ERP** is a self-hosted, local-first personal and business ERP suite anchored by **Entry.Books** (`/`), a double-entry bookkeeping platform and financial system of record built with Node.js, Express 5, and built-in SQLite (`node:sqlite`). It combines approachable everyday bookkeeping, **Dual-UI Lenses** (Household / Personal vs. Full ERP), a guided **Discovery & Baseline Calibration Wizard**, and interactive split-screen accountancy courses with **11 isolated domain modules** (**Entry.Books**, **Entry.Lease**, **Entry.Loan**, **Entry.Treasury**, **Entry.Payables**, **Entry.Stock**, **Entry.Pay**, **Entry.Tax**, **Entry.Assets**, **Entry.Projects**, and **Entry.Investments**), per-module RBAC with cross-module Segregation of Duties (`ADR-0012`), enterprise-grade internal controls, international tax compliance, and ERP-style **DEV → TEST → PROD** change management.

---

## Table of Contents

1. [Operational Duty Workspace, Dual-UI Lenses & Daily Bookkeeping](#1-operational-duty-workspace-dual-ui-lenses--daily-bookkeeping)
2. [Sign-In, Dual-Duty Security, Per-Module RBAC & Cross-Module SoD](#2-sign-in-dual-duty-security-per-module-rbac--cross-module-sod)
3. [Discovery & Baseline Calibration Wizard (`/onboarding`)](#3-discovery--baseline-calibration-wizard-onboarding)
4. [GAAP Financial Statements, Tax / BAS, Forecasting & Budgeting](#4-gaap-financial-statements-tax--bas-forecasting--budgeting)
5. [Database-Per-System Catalog & Backup / Restore](#5-database-per-system-catalog--backup--restore)
6. [DEV → TEST → PROD Pipelines, Signed Releases & De-Identified Cloning](#6-dev--test--prod-pipelines-signed-releases--de-identified-cloning)
7. [Entry.ERP 11-Module Suite & Enterprise Controls](#7-entryerp-11-module-suite--enterprise-controls)
8. [Interactive Tutorials Hub & Declarative Tutorial DSL](#8-interactive-tutorials-hub--declarative-tutorial-dsl)
9. [Accessibility (WCAG 2.2 Level AAA), Themes & Regionalization](#9-accessibility-wcag-22-level-aaa-themes--regionalization)
10. [API-First ERP Integration Platform, Posting Rules & Operational Hardening](#10-api-first-erp-integration-platform-posting-rules--operational-hardening)

---

## 1. Operational Duty Workspace, Dual-UI Lenses & Daily Bookkeeping

![Entry Operational Duty Dashboard](docs/screenshots/02-operational-dashboard.png)

- **Dual-UI Lenses (`Household / Personal` vs. `Full ERP`) & Entity Conversion:**
  - Switch seamlessly between a simplified **Household / Personal** terminology & navigation lens and the **Full ERP** workspace from the topbar switcher, persisted per user in `erp.db`.
  - Under **Admin Duty**, convert a system's **Entity Type**, **Governance Mode** (`SINGLE_OWNER` vs. `ENTERPRISE_SOD`), and **Default UI Profile** via **Settings → System** without recreating databases or losing ledger history (see [System UI Profile Switching & Entity Conversion Spec](docs/specs/system-ui-and-entity-conversion.md)).
- **Real-Time Balance Header:** Live **Assets**, **Liabilities**, **Equity**, and **Net Income** KPI cards stay synchronized with the General Ledger after every posting.
- **Six Transaction Entry Modes:**
  - **Expense**, **Income**, and **Transfer** quick forms with live debit/credit flow preview.
  - **General Journal** multi-line split entries with real-time balance verification and integer-cent math (zero floating-point drift).
  - **Adjusting Entries** with zero-cash guardrails and **Auto-Reversing Accruals** for period-end accruals.
  - **Recurring & Formula Templates** for automated rent, depreciation, subscriptions, and percentage-based allocations.
- **Itemized Receipts & Offline OCR:** Attach receipt images or PDFs (magic-byte validated, SHA-256 hashed, stored in each system's isolated `attachments/` folder) and run local offline OCR to extract merchant, date, receipt number, and itemized line items.
- **Hierarchical Chart of Accounts:** Group accounts across `Assets`, `Liabilities`, `Equity`, `Income`, and `Expenses` with parent/sub-account roll-ups, contra-account flags, cash-flow buckets, non-cash flags, archiving, Cost Center / Department tags, and Admin-Duty **Control Account** ownership badges.
- **Optional Business / Merchant Metadata & Tax-Deductible Giving:** Attach optional `merchant_name`, `merchant_category`, and `receipt_ref` metadata to journal lines with autocomplete suggestions (`GET /api/v1/merchants`) and **Expenses by Business** aggregation (`GET /api/v1/reports/expenses-by-business`), plus **Tax-Deductible Giving** flags (`is_tax_deductible`, `gift_receipt_ref`, `gift_notes`, automatic DGR default on `5720`) and an Australian Financial Year (`1 Jul – 30 Jun`) **Giving Report** (`GET /api/v1/reports/giving`).
- **Industry-Neutral Commercial Lifecycle (O2C & P2P APIs):** End-to-end Order-to-Cash (**Quotes → Sales Orders → Deliveries → Invoices / Credit Notes**) and Procure-to-Pay (**Purchase Requests → Approvals → Purchase Orders → Goods Receipts → 3-Way Match**) workflows backed by `/api/v1/commercial/*`.
- **Immutable Auditability:** Posted journal entries are never silently deleted — mistakes are corrected with **Void / Reversing Entries** linked directly in the Journal Ledger and Account Registers.

---

## 2. Sign-In, Dual-Duty Security, Per-Module RBAC & Cross-Module SoD

![Entry Sign-In Screen](docs/screenshots/01-signin.png)

- **3-Tier Architecture (`ADR-0005`):**
  - **Tier 1 — Catalog Administrators** (`data/catalog.db`, `/systems`) manage ERP Systems (each with an immutable `erp_guid`), attach & provision isolated module databases (`erp_modules` keyed by `module_guid`), run DEV ↔ TEST ↔ PROD pipelines, and monitor the **Version & Compatibility Matrix** and **Debugging & Diagnostics** — completely separate from ERP users.
  - **Tier 2 — Entry.ERP Control Plane** (`data/erps/<erp_guid>/erp.db`, `/erp/settings`) owns per-ERP Global Settings, Entity/Governance configuration, Users, Roles, granular **11-Module Grants** (`is_erp_admin`, per-module `operational_role`, specialist `domain_role`, and `is_module_admin`), **SoD Conflict Waivers**, and the ERP Governance Audit Trail.
  - **Tier 3 — 11 Isolated Domain Modules** (`Entry.Books`, `Entry.Lease`, `Entry.Loan`, `Entry.Treasury`, `Entry.Payables`, `Entry.Stock`, `Entry.Pay`, `Entry.Tax`, `Entry.Assets`, `Entry.Projects`, `Entry.Investments`) each own their own SQLite database with idempotent schema initialisation; the shared `PRAGMA user_version` + `schema_migrations` runner is retained for databases that need genuine forward migrations (including Books and request-trace storage).
- **Dual-Duty Authentication & Strict Separation of Duties:**
  - A single user account can hold an **Operational Duty** role (e.g., `Business Owner`, `Controller`, `Bookkeeper`) and an **Admin Duty** role (e.g., `System Administrator`, `IT Administrator`, `Security Administrator`) with **two distinct passwords**.
  - Signing in under **Admin Duty** strips all operational permissions and routes strictly to `/settings`; signing in under **Operational Duty** strips all administrative permissions (`users.manage`, `roles.manage`, `settings.system`, etc.).
- **Per-Module RBAC, Job Role Templates & Cross-Module SoD Conflict Matrix (`ADR-0012`):**
  - Assign per-module operational tiers (`none`, `viewer`, `operator`, `approver`, `owner`), specialist domain roles (e.g., `ap_clerk` vs. `ap_approver`, `cash_handler` vs. `bank_reconciler`, `payroll_officer`), and per-module `Module Admin` flags across all 11 modules.
  - Apply one-click **Job Role Templates** (e.g., *Business Owner / Sole Director*, *AP Specialist*, *Financial Controller*, *External Auditor*) and inspect conflicts live via the **Cross-Module SoD Conflict Inspector** (`SOD-CRIT-01` Admin Self-Escalation and `SOD-CRIT-02` Same-Module Admin & Approver hard-blocked in `ENTERPRISE_SOD` mode; `HIGH`/`MEDIUM` conflicts support documented, auditable waivers in `erp.db`).
  - **Azure-Style Users Directory & Detail Blades:** Streamlined Entry.ERP Administration view separating the searchable Users Directory from dedicated **View / Edit User** and **+ New User** detail blades.
- **15 Predefined Accounting-Industry Roles + 25 Granular Permissions + Custom Roles:**
  - *Administration:* `admin` (Super Administrator), `it_admin`, `security_admin` (includes `tokens.manage`), `compliance_officer`.
  - *Operations:* `owner` (Business Owner), `controller`, `accountant`, `treasurer` (includes `fx.rates.manage` & `loan_audit.manage`), `ap_specialist`, `ar_specialist`, `payroll_admin` (includes `novated_leases.manage`), `bookkeeper`, `clerk`.
  - *Oversight:* `auditor`, `viewer` (Executive Read-Only).
  - *Permission Groups:* Ledger & Transactions, Internal Controls (SoD, including `books:control_account_override`), Chart of Accounts, Period Controls, Bookkeeping Systems, Audit & Compliance, Administration (`tokens.manage`), **Multi-Currency & FX** (`fx.rates.manage`, `fx.revalue`), and **Personal Finance & Shadow Audit** (`loan_audit.manage`, `novated_leases.manage`).
- **Scoped API Service Tokens & Public `/api/v1/` API:** Mint hashed bearer tokens (`tokens.manage`) grouped by permission domain — including operational scopes even when signed in as Super Administrator under Admin Duty — with optional expiry, instant revocation, `Idempotency-Key` support, and sliding-window rate limiting.
- **Mandatory Catalog Password Reset & Empty-Catalog Guard:** Fresh installs require changing the default Catalog Admin password before unlocking the catalog; when 0 bookkeeping systems exist, the Sign-In card guides straight to Catalog Admin.
- **Duty-Tagged Audit Trail:** Every audit log entry permanently records UTC + actor-local timestamps, timezone/DST state, actor role, active duty (`Admin Duty`, `Operator`, or `System`), and human-readable before/after diffs (including theme, admin role, and app access changes).
- **Colour-Coded Sign-In Dropdown & Default System:** Groups systems into **Production**, **Testing (UAT)**, **Development**, and **Tutorial** optgroups with distinct WCAG AAA colours and automatically pre-selects the Catalog Admin's pinned **★ Default** system.

---

## 3. Discovery & Baseline Calibration Wizard (`/onboarding`)

- **Guided Dual-Profile Setup:** Structured onboarding wizard tailored to either **Household / Personal** or **Business ERP** profiles, backed by `Entry.Core` (`core.db`) and `/api/v1/core/onboarding/*` (see [Discovery & Onboarding Wizard Spec](docs/specs/discovery-onboarding-wizard-ui.md)).
- **Shadow Observation & Frequency Normalizer:** Detects recurring cash-flow patterns and normalizes weekly, fortnightly, monthly, quarterly, and annual commitments into clean baseline schedules.
- **4-Pillar Sufficiency & Readiness Gate:** Validates completeness across Cash & Banking, Assets & Liabilities, Recurring Commitments, and Tax / Governance before allowing cutover.
- **Atomic Starter Cutover & Post-Cutover Refinement Queue:** Commits opening balances atomically into `Entry.Books` and tracks any follow-up adjustments as linked true-up items.
- **Per-Module RBAC Filtering & Smart Prompts:** Filters discovery steps to modules the signed-in user is authorized to manage, with dismissible auto-prompt banners for new systems and post-cutover module calibration banners when new modules are enabled later.

---

## 4. GAAP Financial Statements, Tax / BAS, Forecasting & Budgeting

![Entry Financial Statements & Reports](docs/screenshots/03-financial-reports.png)

- **Complete Financial Reporting Suite:**
  - **Income Statement (P&L)**, classified **Balance Sheet**, **Indirect Cash Flow Statement**, **Statement of Changes in Equity**, **As-Of Trial Balance**, **Tax / BAS Return**, and **Control Account Tie-Out**.
  - **Dimensional Profitability (`GET /api/v1/reports/dimensional-profitability`):** Slice P&L performance across **Projects**, **Locations**, and **Departments**, preserving historical interpretability even after dimensions are archived.
  - **Rolling Cash-Flow Forecast (`GET /api/v1/reports/cash-flow-forecast`):** Multi-horizon cash projection combining current cash balances, scheduled receivables/payables, and recurring commitments.
  - Click any account line to drill down into its chronological **Account Ledger Register** with running balances, counterparties, carry-forward totals, and void links.
  - Export any report to **CSV** or **Print / Save as PDF**.
- **International Indirect Tax Engine:**
  - Built-in presets for **Australia (10% GST + ATO BAS boxes `G1`/`G10`/`G11`/`1A`/`1B`/`W1`/`W2`/`NET`)**, **New Zealand (15% GST)**, **United Kingdom (VAT + HMRC Boxes 1–7)**, **European Union (VAT)**, **Canada (GST/HST)**, **United States (Sales Tax)**, and **Custom** tax codes.
  - Supports Tax-Inclusive and Tax-Exclusive entry with exact integer-cent math and one-click **Tax / BAS Settlement** postings.
- **12-Month Budgets & Variance Analysis:** Hierarchical sub-account roll-ups, actual vs. budget variance tracking, and copy-from-prior-year initialization.
- **Multi-Currency & FX Engine (Phase 1):** Seeded ISO-4217 currency registry (0-, 2-, and 3-decimal minor units), integer nanounit (`10⁹`) exchange rate store (`spot`, `period_end`, `average`) with CSV import, prior-date/inverse lookups, and `BigInt` banker's half-to-even conversion (`/api/v1/currencies`, `/api/v1/fx/rates`).

---

## 5. Database-Per-System Catalog & Backup / Restore

![Catalog Admin Systems Table](docs/screenshots/04-catalog-systems.png)

- **Isolated SQLite Databases:** Every bookkeeping system lives in its own SQLite WAL-mode database (`data/systems/<slug>.db`) with its own `attachments/` folder, paired with its ERP governance DB (`data/erps/<erp_guid>/erp.db`) and per-module SQLite databases (`data/apps/<module>/<slug>.db`).
- **Streamlined Catalog Admin (`/systems`):** Clean 4-column table with environment pills (`PROD` / `TEST` / `DEV` / `TUTORIAL`), `★ Default` badge, Pipeline tags, compact fiscal year display, **ERP Module Databases** provisioning dialog (covering all 11 modules), one-click **Backup (`.zip`)**, and an accessible **`Manage ▾`** menu.
- **One-Click `.zip` Backup & Restore:** Zero-dependency PKZIP 2.0 archive bundling the SQLite database, receipt/PDF attachments, and a verified `manifest.json` — restorable as a brand-new system or over an existing database.
- **Guided New System Wizard (`/systems/new`):** Configure system metadata, environment tier, Master System Administrator (Admin Duties), custom Chart of Accounts, and Opening Balances atomically.

---

## 6. DEV → TEST → PROD Pipelines, Signed Releases & De-Identified Cloning

![DEV to TEST to PROD Pipelines & Signed Releases](docs/screenshots/05-pipelines-and-releases.png)

- **One-Click Pipeline Provisioning (`+ Set Up Pipeline`):**
  - **From Existing System (`DEV`, `TEST`, or `PROD`):** Start from any environment — Entry automatically creates the other two missing environments using De-Identified or Structure-Only clones and wires all three into one governed pipeline.
  - **New from Scratch:** Spins up fresh **DEV**, **TEST**, and **PROD** databases linked into a single governed pipeline.
  - **Link Existing:** Connects standalone databases into a pipeline.
- **PII De-Identified Cloning (`src/models/catalog/deidentify.js`):**
  - Deterministically pseudonymises Contacts (`Vendor 001` / `Customer 001`), Payroll Employees (`Employee 001`), and copied Users (unique non-identifying usernames, `.invalid` email addresses and `Sandbox User 001` display names). It also pseudonymises copied creator/approver/actor attribution fields, wipes active sessions, disables copied user accounts and discards both password hashes, provisions a separate fresh bootstrap administrator, redacts emails/phones/names in free text, and strips all binary receipt/PDF attachments — while preserving **100% of double-entry balance invariants**.
  - Also supports **Structure-Only Cloning** (configuration only, zero transactions).
- **Signed Change Packages & Staged Governance (`src/models/catalog/change-packages.js`):**
  - Snapshots portable configuration only (Chart of Accounts, Tax Settings & Codes, Roles, Regional Settings, Departments, Recurring Templates) — **never overwrites Production transactions**.
  - Fingerprinted with canonical **SHA-256** and **HMAC-SHA256** signatures; exportable/importable as `.entrypkg.json` with tamper rejection.
  - **3-Step Progress Tracker (`1. DEV ✓ → 2. Verified in TEST ✓ → 3. Live in PROD ✓`):** Enforces **Dry-Run Diff Preview**, **automatic pre-promotion `.zip` backups**, and mandatory **TEST Verification Sign-Off** before Production promotion unlocks.
- **Consolidated Migration Audit Trail:** Every promotion writes **one unified `Migration Promotion` audit entry** (filterable via the **`Migrations`** pill in Settings → Audit Trail) with an expandable full report showing provenance, TEST sign-off, backup filename, and every exact `before → after` field change.
- **Unmistakable In-App Environment Banners:** Persistent WCAG AAA top ribbons on **DEV** (Blue/Cyan), **TEST** (Amber/Gold), and **Tutorial** (Purple), while keeping **PROD** clean with a subtle emerald `PROD` pill.

---

## 7. Entry.ERP 11-Module Suite & Enterprise Controls

Unified single-origin Express navigation shell (`⊞ Entry.ERP`, `/erp`) with a persistent **Workspace Hub Sidebar** launching **Entry.Books** alongside **10 isolated operational subledger modules** — each running on its own SQLite database with centralized per-app entitlements and strict adherence to **Entry.Books as Financial Authority** (see [ADR-0004](docs/adr/0004-entry-erp-shell-and-app-extraction.md) and the [11 Canonical Module Specifications](docs/specs/modules/README.md)):

### Core Financial Authority
- **Entry.Books (`/`):** Double-entry General Ledger, Fiscal Periods (`OPEN` / `SOFT_CLOSED` / `CLOSED`) & Year-End Close, AP/AR subledgers, Bank & Credit Card Reconciliation (CSV / OFX), 4-Eyes Approvals, Control Account Enforcement & Tie-Out (`ADR-0006`), Configurable Posting Rules Engine, and Commercial Lifecycle (O2C / P2P).

### Layer 2 — Capital, Cash, Debt & Leasing
- **Entry.Treasury (`/treasury`):** Value-dated three-tier balance engine (`Ledger`, `Available`, `Cleared`), cash buckets & sinking funds, SoD payment initiation/approval workflows, cash-forecast verification, live offset-account feed into `Entry.Loan`, and transactional outbox (`TREASURY_*` events).
- **Entry.Loan (`/loans`):** Exact `BigInt` micro-cent daily interest engine, 100% multi-offset account shadow audit (with live Treasury feed, `offset_ratio`, `cap_at_loan` vs. `allow_negative_net`), mid-period rate changes, day-count conventions (`365` / `366` / `actual_365_366`), statement variance classification (`Matched` vs. `Variance Flagged`), interactive **What-If** payoff simulator, transactional outbox, and `control-reconciliation 1.1` tie-out.
- **Entry.Lease (`/leasing`, canonicalized from `/leases` or standalone `node apps/leasing/server.js`):**
  - **Commercial & Equipment Leasing:** Generic **LESSOR**, **LESSEE**, and **NOVATING_EMPLOYER** single & master leases, **AASB 16 / IFRS 16** (single model, short-term & low-value exemptions, CPI remeasurement) & **ASC 842** (Finance vs. Operating straight-line plug) engines, **Lease-vs.-Borrow-to-Buy NPV/ADR** & **Lessor IRR / SLV / TV** calculators, **US Rev. Proc. 75-21 & IRC §467** tax guardrails, **10-role Leasing RBAC & 5 SoD guardrails**, **UCC-1 / PPSR & 30-day Insurance suspense alerts**, **Delinquency Aging (`0–30` to `180+`, `90+` non-accrual)**, **Securitization Pools**, transactional outbox, and `control-reconciliation 1.1`.
  - **Novated Lease Workbench (`NOVATED_PACKAGING`):** Packaging accounts, multi-vehicle fleet editing with diff-based auditing, Deeds of Novation, effective-dated pre-tax/post-tax (ECM) schedules, running-cost packaging pool transactions, Australian FY/FBT tax & GST savings reports, and audited **Deed Reversion** with successor accounting deferred pending a defined Books event contract.

### Layer 3 — Commercial Operations, Payroll, Inventory & Tax
- **Entry.Payables (`/payables`):** Procure-to-Pay supplier bill ledger, 3-way matching, duplicate invoice prevention, early-payment discount APR analyzer, and SoD payment batches with transactional outbox.
- **Entry.Stock (`/stock`):** Perpetual inventory (Weighted-Average & FIFO COGS), multi-location warehouses, Unit-of-Measure (UoM) conversions, value-neutral inter-warehouse transfers, landed-cost allocations, reorder alerts, physical count shrinkage adjustments, and **Consumables & Supplies** pack-to-unit tracking with **Running Low** and **Expiring Soon** alerts.
- **Entry.Pay (`/payroll`):** 7-step gross-to-net payroll engine (gross wages, PAYG tax withholding, employer superannuation, novated pre/post-tax deductions), SoD pay-run state machine, CSV paste & parse, dynamic employee pay lines with live totals, and balanced multi-line GL postings.
- **Entry.Tax (`/tax`):** Loan redraw deductibility tracing engine (mixed-purpose personal/investment loans), locked tax periods, supporting tax workpapers, and SHA-256 tamper-evident accountant review packs.

### Layer 4 — Fixed Assets, Projects & Investments
- **Entry.Assets (`/assets`):** Dedicated fixed-asset register, automated depreciation schedules (straight-line / diminishing value; Land never depreciated), gain/loss asset disposals, and transactional outbox.
- **Entry.Projects (`/projects`):** Work Breakdown Structure (WBS), **AASB 138** capitalization gate, abnormal-rework override, Earned Value Management (EVM) / Percentage-of-Completion (PoC) WIP engine, and **Job Costing** with billable time & expense tracking.
- **Entry.Investments (`/investments`):** Stage 1 MVP — `BigInt` precision tax-lot tracking, FIFO disposal & realized capital gain/loss calculation, transactional outbox, and `control-reconciliation 1.1` tie-out.

### Enterprise Controls
- **Control Account Enforcement & Subledger Tie-Out (`ADR-0006`):** Chart of Accounts control accounts (`is_control_account`, `owner_module_key`, `owner_module_guid`, `allow_manual_override`) are managed strictly under **Admin Duty** with non-zero balance confirmation. Manual journal entries and casual voids touching control accounts are blocked by default (`403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` / `CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`), cross-module `SUBLEDGER_API` writes are rejected (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`, dead-lettered by outbox dispatchers), and authorized Approvers/Owners/Controllers/Accountants (`books:control_account_override`) may record audited overrides (`OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`). Reconcile GL vs. subledger balances and drill into manual overrides via **Reports → Control Account Tie-Out**.
- **Tamper-Evident Audit Hash Chaining & Auditor Export Package:** Cryptographic SHA-256 `prev_hash` → `row_hash` chaining on `audit_logs` (`GET /api/v1/reports/audit-chain/verify`) detects out-of-band SQLite tampering, paired with a SHA-256 signed one-click **Auditor Export Package** (`GET /api/v1/reports/auditor-export`).
- **Bank Categorization Rules, Auto-Transfer Pairing & Extended Statement Formats:** Priority-ordered narration rules (`/api/v1/reconciliations/rules/*`), automatic inter-account transfer pairing (±3 days across bank/credit-card/offset accounts), **QIF** & **SWIFT MT940** parsing alongside CSV/OFX, and deterministic SHA-256 overlap fingerprinting.
- **Cash-Basis GST, Immutable Lodged BAS Snapshots & Advanced Reporting:** ATO Div 29 Cash vs. Accrual BAS worksheet, SQLite-trigger-protected immutable SHA-256 lodged BAS snapshots with post-lodgement adjustments (`/api/v1/tax/bas-snapshots*` and **Operations → Tax / BAS** UI), Project/Location dimensional statements, Direct-Method Cash Flow, Multi-Scenario Budgets (Original vs. Reforecast), FX Phase 2 realized/unrealized revaluation (`/api/v1/fx/revalue`), Multi-Entity Consolidation (`/api/v1/reports/consolidated`).
- **Entry.Lease Tier 1 & Tier 2 Remediation + UI-Mode Split:** 6-tab Commercial Leasing (`/leasing/`) workbench covering AASB 16.24 Initial RoU Valuation, Current/Non-Current Reclassification, 4-type Bi-Temporal Modifications & Batch CPI Escalation, AASB 16 Statutory Disclosures, What-If Simulator, Critical-Date Pipeline, `Entry.Assets` RoU Sync, Subleases, AASB 121 FX Remeasurement, and IBR Curve; plus redesigned Personal Novated Leasing (`/leases/`) with ATO minimum residual estimator and mid-term onboarding, automatically split by UI profile (`FULL_ACCOUNTING` → `/leasing/`, `SIMPLIFIED_PERSONAL` → `/leases/`).
- **Entry.Loan Tier 1 Corporate Debt Remediation:** Master Facilities, multi-tranche revolving drawdowns, Effective Interest Rate (EIR) solver, syndicate splits, Current/Non-Current debt reclassification (with AASB 101.74 covenant breach rule), AASB 9.3.3.2 10% modification test, and AASB 7 / 107.44A statutory disclosures.
- **Process Control CLI (`scripts/entry-ctl.sh`):** Start, stop, restart, inspect health status, and tail logs (`npm run app:{start,stop,restart,status,logs}`) across macOS `launchd` and standalone PID modes.
- **4-Eyes Approvals:** Database-enforced `created_by_user_id != approved_by_user_id` approval queue above configurable dollar thresholds.

---

## 8. Interactive Tutorials Hub & Declarative Tutorial DSL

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

## 9. Accessibility (WCAG 2.2 Level AAA), Themes & Regionalization

- **Light, Dark & Auto (Day / Night) Themes:** Defaults to Light Mode, supports Dark Mode and timezone-aware Auto Day/Night switching (`06:00–18:59` Light, `19:00–05:59` Dark) persisted per user.
- **WCAG 2.2 Level AAA Design Targets:** Contrast verification (≥ 7:1 in both Light and Dark modes), 44×44px target sizes, 3px high-visibility focus rings, skip-to-main-content links, ARIA live regions, roving tablist keyboard navigation, keyboard-operable split-pane resizer, `prefers-reduced-motion`, and `forced-colors` support.
- **UTC Storage & Per-User Timezones:** All timestamps are stored strictly in UTC alongside immutable actor-local snapshots; every user can inherit system regional defaults or configure personal country, timezone, locale, date/time format, and currency overrides.
- **Built-In Offline User Manual (`/manual`):** Full 6-chapter + Appendix A accountancy & software guide accessible offline from Entry's `?` help button (including the Sign-In screen).

---

## 10. API-First ERP Integration Platform, Posting Rules & Operational Hardening

- **Versioned OpenAPI 3.1 Contract:** Machine-readable specification checked in at `docs/openapi/v1.json` and served live at `GET /api/v1/openapi.json`, paired with human-readable API guides in `docs/api/` and 11 Level 4 module specifications in `docs/specs/modules/`.
- **Configurable Posting Rules Engine & Recommended Defaults Preset Engine (`/api/v1/posting-rules`):** Maps `(source_module, event_type, tax_treatment)` business intents from satellite modules to each book's specific GL accounts without hardcoding Chart of Accounts codes in subledgers. Includes automatic seeding of recommended default rules when systems or modules are provisioned plus a one-click **Load Recommended Default Posting Rules** button in **Settings → Posting Rules**.
- **Canonical Accounting Command & Posting Boundary:** External apps and first-party modules submit business events (`invoice.issue`, `receipt.record`, `bill.record`, `bill.pay`, `journal.post_external`, `journal.reverse`) via `POST /api/v1/accounting/commands` and trusted module events via `POST /api/v1/ledger-events` without duplicating accounting rules.
- **Managed Integration Identities:** Distinct `int:<slug>` integration principals (`/api/v1/integrations`) with capability tiers, ledger scoping, credential rotation, revocation without record deletion, and `X-External-Actor` + `X-Request-Id` audit attribution.
- **Transactional Event Outbox & Signed Webhooks:** Committed commands emit outbox events atomically with HMAC-SHA256 signatures, secret rotation, exponential-backoff retries, dead-letter tracking, and audited operator replay (`/api/v1/webhooks/*`, `/api/v1/outbox/*`).
- **Integration Observability & Reconciliation:** End-to-end correlation tracing (`GET /api/v1/integrations/trace`), external-reference reconciliation (`POST /api/v1/integrations/reconcile`), and operational queue metrics (`GET /api/v1/integrations/metrics`).
- **Admin Diagnostics & Secure First-Run Setup:** In-app **System Diagnostics & Error Logs** (`GET /api/v1/diagnostics`), global `role="alert"` UI error banner with `requestId` and **Copy Error Details**, `/livez` & multi-DB `/readyz` readiness probes, and secure first-run setup replacing `admin/admin`.
- **v2.0 Daintree Shell, Effective Access Explorer & Native Tenant Diagnostics:**
  - **Ergonomic Shell:** `Entry.ERP` branded top bar with collapsible left sidebar toggle (`⌘\` / `Ctrl+\`), resizable sidebar, and top-bar **`?` Help** button opening the User Manual.
  - **Interactive Permission & SoD Tree (`Settings → People & Access → Effective Access`):** Plain-English ARIA tree showing every user's Direct vs. Auto-Included permissions, exact screens/tabs/buttons unlocked, **Dependency Chart** (Cross-Workspace Overview, Action-Level Drill-Down & `settings:dag:read` Full System DAG), **Screen Map** (UX Navigation Flow), and **Export HTML / Print PDF** audit reports with embedded vector SVGs, SoD conflicts table, and tailored resolution advice.
  - **Live Pre-Save Roles & Grants Preview:** Real-time "What-If" preview (`POST /api/v1/erp/permission-tree/preview`) showing auto-included dropdown lookups and SoD warnings before saving role changes.
  - **System Overview & Full World Map (`Settings → Tenant Diagnostics → System Overview & Blueprint`, `settings:dag:read`):** Side-by-side **Role Access Matrix** with 1-click Role Lens, interactive **Inspect Any Permission** panel, clickable **Permission → Screen World Map** (with Tab and Form/Button Inspector), **12-Module Architecture Map**, and HTML/PDF blueprint export.
  - **Native v2 Request Traces & Audit Trail:** Built directly into **Settings → Tenant Diagnostics** with Request/Trace ID search, inline trace event timelines, JSON trace bundle export, and searchable Audit Trail CSV export.
- **Hybrid Module Registry & Sample External App:** Register, enable, and disable built-in first-party modules or external ERP apps (`/api/v1/modules`) without ever affecting posted financial history (`ADR-0003`, `examples/sample-pos-module.mjs`).
- **Shared Business Dimensions & External References:** Manage canonical **Projects**, **Locations** (branches/warehouses/stores/tanks), and external-system ID mappings (`/api/v1/dimensions/*`) with dimensional P&L reporting that preserves historical interpretability after archival.
