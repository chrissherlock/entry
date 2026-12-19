# Comprehensive Accounting Program Roadmap (`TODO.md`)

Entry is an **API-first accounting platform and financial system of record** at the centre of an extensible ERP ecosystem.

## Phased ERP Execution Roadmap (live status is maintained in the [GitHub issue tracker](https://github.com/chrissherlock/entry/issues))

- **Phase 0 — Bugs, Concurrency Safety & Operational Hygiene (Complete):**
  - [x] Fix P0–P2 bugs (`96ea877`): `#6` (novated lease schedule 500), `#8` & `#9` (atomic approval/rejection), `#26` (inventory concurrency), `#1` & `#2` (immutable actor timezone on audit & journal entries), `#3` (Audit Trail Migrations filter), `#5` (edit novated lease vehicles + diff-based audit logging in `39bdb9f`), `#10` (MIT license metadata).
  - [x] `#7` Application logging, savepoint-aware transaction safety, `X-Request-Id` correlation, Admin Diagnostics panel, and global UI error banner (`b42312a`).
  - [x] `#11` Replaced default `admin/admin` installer credentials with secure one-time setup token & automated env-var first-run setup (`b42312a`).
- **Phase 1 — Financial Authority & Compliance Hardening (Complete):**
  - [x] `#17` ADR-0001 Financial System of Record charter (`fedcd50`), `#24` ADR-0002 Entity/ledger/multi-entity boundaries (`186ccae`), `#18` Canonical accounting command & posting boundary (`abeac66`).
  - [x] `#14` Accounting-basis & GAAP reporting specification + fixture tests (`2b763b8`), `#15` Jurisdiction tax preset test vectors + BAS void-reversal fix (`a101ce2`), `#13` Multi-DB `/livez` & `/readyz` readiness semantics (`3b868db`), `#12` CSP inline-style audit & tests (`9dc14c8`), `#16` WCAG 2.2 AAA audit scope & qualified claims (`3c676e9`).
- **Phase 2 — API-First Integration Platform (Complete):**
  - [x] `#19` Versioned OpenAPI 3.1 contract at `docs/openapi/v1.json` & `/api/v1/openapi.json` (`d42a6c2`), `#20` Managed integration identities & resource-scoped permissions (`68aad03`), `#21` Transactional event outbox & HMAC-signed webhooks with retries/replay (`f6f751e`), `#25` Integration observability, correlation tracing & external-reference reconciliation (`9d66d19`).
- **Phase 3 — Shared ERP Foundations & Module Architecture (Complete):**
  - [x] `#23` Hybrid first-party & external module integration architecture (`ADR-0003`, module registry `/api/v1/modules`, `examples/sample-pos-module.mjs`, `2c57353`).
  - [x] `#22` Shared business dimensions & master-data references (`projects`, `locations`, `external_references`, dimensional P&L `/api/v1/dimensions/*`, `c95cd70`).
  - [x] `#4` Operations tab UX redesign into cohesive domain groups (**Period & Governance**, **Business Modules**, **Personal & Household**) with persistent context filter (`d4a6363`).
- **Entry.ERP Shell, Satellite Extraction & Master Plan Unification (`ADR-0004` & `devdocs/architecture/master-plan-unifying-erp-books.md` — Complete):**
  - [x] `Entry.ERP` Workspace Hub (`/erp`) with persistent sidebar, unified topbar (`packages/shared-ui/erp-shell.js`), entity context switcher, provisioning hook (`POST /api/v1/erp/provision`), per-module local config (`GET/PUT /<app>/api/v1/config`), and Central Diagnostics (`GET /api/v1/erp/diagnostics`).
  - [x] Centralized **Shared Identity & Per-App Entitlements** (`packages/shared-identity/`, `<dataDir>/identity.db`, `GET/POST /api/v1/identity/context`, `user_app_access`, `403 APP_ACCESS_DENIED` enforcement, Settings → Users App Access UI).
  - [x] Full interactive standalone apps for **`Entry.Lease` (`/leases`)**, **`Entry.Loan` (`/loans`)**, **`Entry.Stock` (`/stock`)**, and **`Entry.Pay` (`/payroll`)** with isolated SQLite DBs, lossless migration, and removal of duplicate panels from `Entry.Books → Operations`.
  - [x] Standalone Express leasing service **`erp.leasing`** (`apps/leasing/`, runnable via `node apps/leasing/server.js` on `data/leasing.sqlite` and mounted at `/leasing`) with generic `LESSOR`/`LESSEE` contracts, assets, schedules, casualty/loss schedules, and local `outbox_events` dispatcher posting exclusively over HTTP to `POST /api/v1/ledger-events`.
- **Phase 4 — Industry-Neutral Operational Modules:**
  - [ ] `#27` Complete commercial lifecycle (Quotes → Sales Orders → Fulfilment / PO → Goods Received → 3-Way Match).
  - [ ] `#28` General-purpose inventory engine (multi-location, UoM, transfers, landed costs, batch/lot tracking).
  - [ ] `#29` Projects, job costing, dimensional profitability, and cash-flow forecasting.
- **Phase 5 — Ecosystem & Specialist Modules:**
  - [ ] External & specialist applications integrating strictly via Entry's OpenAPI & Outbox contracts, plus multi-entity consolidation & importers.

---

## 1. Multi-Currency & Foreign Exchange (FX)

> **Progress:** Phase 1 (Currency Registry, `Money` minor-unit helpers & `BigInt` FX Rate Engine) implemented (`src/models/finance/fx.js`, `src/models/ledger/money.js`, `src/controllers/fx.js`).

- [ ] **Foreign Currency Accounts & Transactions**
  - [ ] Support per-account currency overrides (e.g., USD, EUR, GBP, NZD bank accounts, AR, and AP) alongside the ledger's base functional currency.
  - [ ] Store both transaction-currency amounts (`txn_debit_minor` / `txn_credit_minor`, `currency_code`, `fx_rate_nanos`) and base-currency equivalents (`base_debit_minor` / `base_credit_minor`) on journal lines.
- [ ] **Exchange Rate Management**
  - [x] Add an `exchange_rates` table storing historical daily spot rates, period-end closing rates, and period-average rates.
  - [ ] Support manual rate overrides per invoice, bill, or journal entry, plus optional automated rate sync.
- [ ] **Realized & Unrealized FX Gains/Losses**
  - [ ] Automatically calculate and post **Realized FX Gain/Loss** when an invoice or bill is settled at a different rate than when it was booked.
  - [ ] Add a period-end **Unrealized FX Revaluation** run for open foreign-currency bank balances, AR, and AP, with automatic next-period reversal.
- [ ] **Multi-Currency Reporting**
  - [ ] Support currency translation (CTA — Cumulative Translation Adjustment in Equity) for foreign subsidiaries.

---

## 2. Multi-Entity Consolidation & Intercompany Accounting

- [ ] **Group & Entity Hierarchy**
  - [ ] Define parent/subsidiary ownership structures and ownership percentages (including non-controlling / minority interest) across systems in the catalog.
- [ ] **Intercompany Transactions**
  - [ ] Automatically generate mirrored "Due To / Due From" journal entries across two entities when recording intercompany loans, management fees, or shared expenses.
  - [ ] Enforce intercompany balance matching before group period close.
- [ ] **Consolidated Financial Statements**
  - [ ] Roll up Trial Balance, Balance Sheet, Income Statement, and Cash Flow across multiple system databases into a single consolidated report.
  - [ ] Support configurable **Elimination Rules** (eliminating intercompany revenue/expenses, intercompany AR/AP, and unrealized profit in inventory).

---

## 3. Full Payroll, Leave & Statutory Compliance

- [ ] **Employee Master & Pay Structures**
  - [ ] Add employee profiles (tax file/ID numbers, pay frequency, base salary/hourly rates, bank split details, super/pension fund details).
  - [ ] Support earnings types (ordinary hours, overtime multipliers, allowances, bonuses, commissions) and pre-tax/post-tax deductions.
- [ ] **Statutory Tax & Super/Benefits Calculation Engine**
  - [ ] Implement versioned tax tables (e.g., Australian PAYG withholding, US Federal/State/FICA, UK PAYE/NI) effective by fiscal year.
  - [ ] Automatically calculate employer superannuation / 401(k) / pension contributions and payroll tax thresholds.
- [ ] **Leave & Entitlement Accruals**
  - [ ] Track Annual Leave, Personal/Sick Leave, and Long Service Leave balances per pay run.
  - [ ] Automatically post **Leave Provision** accrual journal entries to liability accounts and draw them down when leave is taken.
- [ ] **Payslips, Payment Files & Statutory Filings**
  - [ ] Generate PDF payslips and employee self-service summaries.
  - [ ] Export bank batch payment files (ABA for Australia, ACH/NACHA for US, SEPA for EU, BACS for UK).
  - [ ] Add statutory reporting exports (e.g., Australian STP Phase 2, US W-2/941, UK RTI).

---

## 4. Advanced Fixed Assets, Leases & Depreciation

- [ ] **Multiple Depreciation Methods**
  - [ ] Add **Diminishing Value / Declining Balance** (150% and 200% DB) alongside Straight-Line.
  - [ ] Add **Units of Production** depreciation based on logged usage/hours/mileage.
  - [ ] Support **Immediate Write-Off / Low-Value Pooling** and partial-month / exact-day proration.
- [ ] **Dual Book vs. Tax Depreciation**
  - [ ] Maintain parallel Accounting (Book) and Tax depreciation schedules per asset to track temporary timing differences for deferred tax calculations.
- [ ] **Asset Lifecycle Events**
  - [ ] Support asset revaluations (revaluation surplus in Equity), impairment write-downs, partial disposals, and capital improvements/additions.
- [x] **Initial Lease Accounting (IFRS 16 / ASC 842)** — lease schedules and posting foundations exist in the canonical `apps/leasing/` module.
  - [ ] Complete remaining lifecycle contracts, modifications, remeasurements and end-to-end posting/reconciliation acceptance tracked in [issue #230](https://github.com/chrissherlock/entry/issues/230).

---

## 5. Advanced Inventory, Warehousing & Manufacturing

- [ ] **Multi-Warehouse & Location Tracking**
  - [ ] Track stock quantities and valuations per warehouse, store, or bin location.
  - [ ] Support inter-warehouse stock transfers with in-transit tracking.
- [ ] **Lot, Batch & Serial Number Tracking**
  - [ ] Track specific serial numbers for high-value items and batch/expiry dates for perishables (FEFO — First Expired, First Out).
- [ ] **Landed Costs**
  - [ ] Allocate freight, customs duties, insurance, and brokerage bills across received inventory layers (by value, weight, or quantity) to capitalize true unit cost.
- [ ] **Bills of Materials (BOM) & Light Manufacturing**
  - [ ] Define component recipes (BOMs) for assembled/manufactured goods.
  - [ ] Support **Work-in-Progress (WIP)** accounting: issue raw materials to WIP, absorb direct labor/overhead, and receive finished goods into inventory.
- [ ] **Inventory Valuation & Lower of Cost or NRV**
  - [ ] Add **Specific Identification** and **Standard Costing** (with purchase price variance tracking) alongside FIFO and Weighted Average.
  - [ ] Support period-end inventory write-downs (Lower of Cost or Net Realizable Value).

---

## 6. Accounts Receivable, Billing & Revenue Recognition

- [ ] **Quotes, Estimates & Sales Orders**
  - [ ] Add Quote/Estimate creation with customer acceptance and one-click conversion to Sales Order or Invoice.
  - [ ] Support partial fulfillment and backorders on Sales Orders.
- [ ] **Recurring Billing & Subscriptions**
  - [ ] Schedule recurring customer invoices (weekly, monthly, annual) with optional automatic sending.
  - [ ] Support metered/usage-based billing and proration on mid-cycle upgrades/downgrades.
- [ ] **Revenue Recognition (IFRS 15 / ASC 606)**
  - [ ] Support multi-element contracts and milestone/percentage-of-completion revenue recognition schedules that automatically release Deferred Revenue into Income.
- [ ] **Collections & Customer Experience**
  - [ ] Add automated dunning/overdue reminder schedules and configurable late-fee/interest calculation.
  - [ ] Support online payment links (Stripe/PayPal/bank transfer) with automatic payment allocation and merchant fee splitting.
  - [ ] Track customer retainers / unearned deposits applied against future invoices.

---

## 7. Accounts Payable, Procurement & Expense Management

- [ ] **Three-Way Matching**
  - [ ] Match **Purchase Order ↔ Goods Receipt Note (GRN) ↔ Vendor Bill** with configurable quantity/price tolerance thresholds before approving payment.
- [ ] **Vendor Credits & Batch Payments**
  - [ ] Add Vendor Credit Notes / Debit Memos that can be applied against open bills or refunded.
  - [ ] Support batch bill payment runs with remittance advice generation and bank payment file export (ABA/ACH/SEPA).
- [ ] **Employee Expense Claims & Corporate Cards**
  - [ ] Allow employees to submit reimbursable expense claims (with OCR receipt attachments) through an approval workflow into AP/payroll reimbursement.
  - [ ] Add mileage/per-diem claim calculators.
- [ ] **Vendor Compliance**
  - [ ] Track vendor tax IDs (ABN/W-9/VAT), withholding tax flags, and annual contractor payment summaries (e.g., Australian TPAR, US 1099-NEC).

---

## 8. Banking, Treasury & Live Feeds

- [ ] **Live Bank Feeds**
  - [ ] Integrate Open Banking (CDR in Australia, Plaid/Yodlee in US/CA, TrueLayer/GoCardless in UK/EU) for automated daily transaction sync.
- [ ] **Smart Bank Rules & Auto-Categorization**
  - [ ] Allow users to define rule-based matching (payee regex, amount range, memo keywords) to auto-suggest or auto-post recurring bank transactions, transfers, and split lines.
- [ ] **Cash Flow Forecasting**
  - [ ] Project 30/60/90-day cash position by combining current bank balances, open AR due dates, open AP due dates, recurring schedules, and budget lines.
- [ ] **Petty Cash & Undeposited Funds**
  - [ ] Add an Undeposited Funds clearing workflow so multiple customer payments can be grouped into a single bank deposit matching the bank statement line.

---

## 9. Tax, Statutory Filings & E-Invoicing

- [ ] **Advanced Indirect Tax**
  - [ ] Support compound taxes (tax-on-tax), multi-jurisdiction sales tax (state/county/city nexus), reverse-charge VAT/GST for cross-border services, and partial input-tax exemptions.
  - [ ] Support **Cash-Basis Tax Reporting** (recognizing GST/VAT on payment date rather than invoice date) alongside Accrual-Basis tax reporting.
- [ ] **Income Tax Provisioning**
  - [ ] Track permanent vs. temporary book-to-tax differences and calculate current and deferred income tax liabilities/assets.
- [ ] **Direct Statutory Lodgment & E-Invoicing**
  - [ ] Add PEPPOL e-Invoicing (UBL XML) send/receive support.
  - [ ] Add structured export formats for tax authorities (e.g., ATO BAS/SBR, HMRC Making Tax Digital, SAF-T for EU).

---

## 10. Project, Job Costing & Time Tracking

- [ ] **Projects & Jobs**
  - [ ] Track budgets, estimates, committed POs, actual costs, and billed revenue per project/job (extending existing cost centers/departments).
- [ ] **Time & Expense Billing**
  - [ ] Log billable vs. non-billable staff time against projects with configurable billing rates and internal cost rates.
  - [ ] Convert unbilled time and billable expenses directly into customer invoices and track WIP unbilled revenue.
- [ ] **Project Profitability Reporting**
  - [ ] Generate real-time gross margin, budget-vs-actual, and utilization reports per project and client.

---

## 11. Financial Reporting, Budgeting & FP&A

- [ ] **Custom Report Builder & Comparative Views**
  - [ ] Support side-by-side multi-period comparisons (Month-over-Month, Quarter-over-Quarter, Year-over-Year, Trailing 12 Months) with `$` and `%` variance columns.
  - [ ] Support dimensional filtering and column breakdowns by Cost Center, Department, Project, and Location across all financial statements.
- [ ] **Direct-Method Cash Flow Statement**
  - [ ] Add Direct-Method Cash Flow reporting alongside the existing Indirect-Method statement.
- [ ] **Multi-Scenario Budgeting & Rolling Forecasts**
  - [x] Support multiple named budget versions per fiscal year (e.g., Original Budget, Q2 Reforecast, Best Case, Worst Case) via `GET/POST /api/v1/reports/budget-scenarios` and `/compare`.
- [ ] **Financial Ratios & Management KPIs**
  - [ ] Compute standard ratios automatically: Current Ratio, Quick Ratio, Debt-to-Equity, Gross/Operating/Net Margin, AR Days (DSO), AP Days (DPO), Inventory Turnover, and Cash Conversion Cycle.
- [ ] **Export & Distribution**
  - [ ] Add native PDF report rendering (board packs) and formatted Excel (`.xlsx`) exports with formulas alongside CSV.

---

## 12. Audit, Compliance & Enterprise Governance

- [x] **Control Account Enforcement & Subledger Tie-Out (`ADR-0006`)**
  - [x] Forward-only `books.db` v2 migration with control account metadata (`is_control_account`, `owner_module_key`, `owner_module_guid`, `allow_manual_override`), journal provenance & override attribution, Admin Duty CoA locks, `books:control_account_override` RBAC, dead-lettered cross-module outbox rejection, and `GET /api/v1/reports/control-account-tie-out`.
- [x] **Tamper-Evident Audit Log**
  - [x] Add cryptographic hash chaining (`prev_hash` + `row_hash`) to `audit_logs` (`src/models/ledger/audit-chain.js`, `GET /api/v1/reports/audit-chain/verify`) so any out-of-band SQLite tampering is mathematically detectable.
- [ ] **Document Retention & Compliance**
  - [ ] Enforce configurable statutory retention policies (e.g., 5–7 years) preventing premature deletion of attachments or closed fiscal years.
  - [x] Add an **Auditor Export Package** (`GET /api/v1/reports/auditor-export` returning SHA-256 signed Trial Balance, Balance Sheet, Income Statement, Chart of Accounts, GL entries, and verified Audit Log chain).
- [ ] **Authentication & Enterprise Security**
  - [ ] Add TOTP Multi-Factor Authentication (MFA / 2FA) and recovery codes for all users.
  - [ ] Support SSO (OIDC / SAML 2.0) and scoped OAuth2 / webhook signing for external integrations.
  - [ ] Add IP allowlisting and field-level encryption at rest for sensitive PII (tax IDs, bank account numbers).

---

## 13. Platform Scalability, Integrations & Ecosystem

- [ ] **Database Engine Abstraction (PostgreSQL Support)**
  - [ ] Keep `node:sqlite` as the zero-config default for single-node/SMB deployments, while introducing a repository/driver adapter for PostgreSQL to support high-concurrency multi-user teams.
- [x] **Transactional Event Outbox & Signed Webhook Foundation** — implemented under issue #21.
- [ ] **Expanded Event Catalogue & Consumer Coverage**
  - [ ] Extend and verify domain event coverage, delivery guarantees, retries/replay and consumer acceptance beyond the initial #21 foundation.
- [x] **Versioned OpenAPI 3.1 Contract Foundation** — `docs/openapi/v1.json` and `/api/v1/openapi.json` delivered under issue #19.
- [ ] **Complete OpenAPI Coverage & SDKs**
  - [ ] Close remaining endpoint/schema coverage gaps and publish maintained client SDKs; this is broader than the initial #19 contract.
- [ ] **Background Job Queue**
  - [ ] Move long-running tasks (bulk OCR, large report PDFs, recurring billing runs, bank feed syncs, and backup exports) to a durable background job runner with progress tracking.
- [ ] **Data Import & Migration Wizards**
  - [ ] Add guided CSV/JSON importers for migrating Chart of Accounts, opening balances, contacts, open invoices/bills, and historical transactions from Xero, QuickBooks, and MYOB.

---

## 14. Personal Finance, Household & Shadow Audit Extensions

- [x] **Home Loan & Offset Account Shadow Audit** (`devdocs/plans/completed/2026-12-04-home-loan-offset-daily-interest-audit-module-plan.md`) — *Implemented in `src/models/finance/loan-audit-*.js`, `src/controllers/loan-audit.js`, `public/loan-audit.js`, and `test/loan-audit.test.js`.*
  - [x] Model home loan principal, linked offset account(s) with configurable `offset_ratio`, variable/fixed interest rate history, day-count basis (`365` / `366` / `actual_365_366`), cutoff mode (`same_day` / `next_business_day`), offset cap mode, and daily interest accrual (`Net Principal * Rate / DayDivisor`).
  - [x] Reconcile shadow-calculated daily accrued interest against monthly bank statements with variance tolerance classification, day-by-day formula & ledger-entry inspection, and non-destructive What-If assumption comparison.
- [ ] **Optional Expense Business / Merchant Metadata** (`devdocs/plans/2026-12-04-optional-business-metadata-for-expenses-implementation-plan.md`)
  - [ ] Add optional, nullable `merchant_name` and `receipt_ref` metadata on journal entry lines to track vendors, stores, and receipts without bloating the Chart of Accounts.
  - [ ] Support merchant autocomplete suggestions and spend-by-merchant filtering/reporting.
- [ ] **Tax-Deductible Giving & Donations** (`devdocs/plans/2026-12-04-tax-deductible-giving-implementation-plan.md`)
  - [ ] Add opt-in deductibility flags (`is_tax_deductible`), receipt references, and gift notes to cleanly separate endorsed DGR donations from non-deductible church giving and personal gifts.
  - [ ] Generate Australian Financial Year (`1 Jul – 30 Jun`) tax-deductible giving summaries grouped by recipient and receipt status.
- [x] **Salary-Packaged Novated Leases & Tax Savings** (`devdocs/plans/completed/2026-12-04-novated_lease_tax_savings_implementation_plan.md`) — *Implemented in `src/models/finance/novated-lease-*.js`, `src/controllers/novated-lease.js`, `public/novated-lease.js`, and `test/novated-lease.test.js`.*
  - [x] Support provider-agnostic, multi-vehicle salary packaging accounts with effective-dated pre-tax and post-tax (ECM) deduction schedules and full vehicle lifecycle states (`quoted`, `active`, `terminating`, `written_off`, `closed`).
  - [x] Reconcile payroll deductions against provider disbursements, running-cost pools, residual savings buckets, and early-termination/write-off settlements.
  - [x] Compute actual net tax and GST savings comparing counterfactual after-tax ownership against the packaged lease using progressive tax brackets, Medicare levy, and GST input tax credits.
