# Entry.ERP Horizontal Module Expansion Plan (V2)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.erp
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 2-4 / Layer 4 (Horizontal Expansion — Treasury, Payables, Tax, Assets, Projects & Investments Stage 1 MVP mounted)
> **Linked Issues:** #68, #69
> **Supersedes:** [2026-12-10-entry_erp_horizontal_module_expansion_plan.md](2026-12-10-entry_erp_horizontal_module_expansion_plan.md)

> **Scope & Principles:** This plan defines the horizontal, non-industry-specific modules required for **Entry.ERP** to reach enterprise completeness comparable to SAP or Oracle while keeping **Entry.Books** as the single financial source of truth and supporting both `BUSINESS` and `PERSONAL` UI profiles (`STANDARD` and `ACCOUNTANT` modes) over a unified backend.

---

## 1. Master Module & Dual-UI Inventory

Every horizontal module in **Entry.ERP** shares canonical backend models, outbox event contracts (`Idempotency-Key`, `X-Request-Id`), and audit/governance rules while mapping to domain-appropriate `BUSINESS` and `PERSONAL` interfaces (with raw GL codes and full accounting views available via the **Show Accounting Details / Accountant Mode** toggle).

| Module | Status / Origin | Core Backend Capabilities | `BUSINESS` UI Lens | `PERSONAL` UI Lens |
| :--- | :--- | :--- | :--- | :--- |
| **Entry.ERP Administration** | Existing Core | Users, roles, module grants, global settings, book profile (`BUSINESS` / `PERSONAL`), audit logs | Multi-user RBAC/SoD, Sole Trader self-attestation, system/admin controls | `BOOK_OWNER` personal preferences, privacy/security, Show Accounting Details toggle |
| **Entry.Books** | Existing Core | Double-entry general ledger, Chart of Accounts, posting rules, fiscal period locks, financial reports | General Ledger, Trial Balance, P&L, Balance Sheet, BAS/GST clearing, Posting Rules | Net Worth & Cash Flow dashboard, All Transactions, Spending by Category, Smart Rules |
| **Entry.Lease** | Consolidating `erp.leasing` | Commercial/equipment leases, novated car leases, amortization/ROU schedules, residuals, compliance ticklers | Commercial Master Leases, AASB 16 / ASC 842 schedules, Lessor/Lessee billing, PPSR/UCC-1 | My Car & Leases: Novated Lease tracker, Packaging Pool balance, Residual Progress, Rego/Insurance alerts |
| **Entry.Loan** | Existing Core | Loan facilities, amortization schedules, extra repayments, rate changes, offset/daily interest tracking | Commercial loans, equipment finance, interest expense schedules | Mortgage, Car Loans & Credit Cards: Payoff simulator, Snowball/Avalanche, Offset tracking |
| **Entry.Stock** | Existing Core (Expanded) | Perpetual inventory, FIFO/weighted-average costing, stocktakes, low-stock & expiry alerts, **Consumables & Supplies** | Inventory valuation, COGS/stocktakes, commercial/shop consumables, low-stock & expiry alerts | Pantry, Groceries, Household & IT Consumables: What am I running low on, What's expiring soon |
| **Entry.Pay** | Existing Core | Payroll register, deductions, pay runs, salary packaging, superannuation & tax obligations | Employer pay runs, STP/Super obligations, Novated Employer clearing | Paycheck & Income Planner: Payslip breakdown (gross, tax, super, novated pre/post-tax splits) |
| **Entry.Assets** | Dedicated Subledger | Fixed asset register, capitalization thresholds, depreciation/amortization, disposals, revaluations/impairment | Fixed Asset Register, depreciation runs, disposals/trade-ins, impairment | Household Asset, Vehicle & Warranty Register: Valuations, receipts, warranties, insurance |
| **Entry.Payables** | Dedicated Subledger | Supplier/vendor bills, 2/3-way matching, approval/payment runs, supplier credits, vendor aging | Vendor Bills, PO matching, batch payment runs, AP aging | Bills, Subscriptions & Upcoming Renewals: Bill calendar, subscription tracker, renewal alerts |
| **Entry.Receivables** | Dedicated Subledger | Customer invoicing, credit limits, payment allocation, debtor aging, statements, dunning, write-offs | Customer Invoices, Debtor aging, credit control, dunning, write-offs | Hidden by default or Reimbursements & Money Owed to Me (work claims, split bills) |
| **Entry.Treasury** | Dedicated Subledger | Multi-account bank reconciliation, statement/feed import, cash-flow forecasting, petty cash, liquidity/offset | Bank reconciliations, cash-flow forecasts, petty cash, liquidity & working-capital balances | Bank & Savings Overview, Cash-Flow Calendar, Offset & Savings Goals |
| **Entry.Budget** | Dedicated Subledger | Budget vs. actual tracking, cost centers/departments/projects, spending caps, variance alerts | Departmental/cost-center/project budgets, variance reports, spend controls | Household Budgets & Savings Goals: Monthly category targets, progress bars, overspend alerts |
| **Entry.Tax** | Dedicated Subledger | GST/VAT/BAS return preparation, tax codes/jurisdictions, withholding/FBT tracking, statutory filing packs | GST/BAS workpapers, FBT & withholding schedules, statutory tax packs | Personal Tax-Time Summary: Deductible expenses, novated/car & work-from-home tax notes |
| **Entry.Procure** | Commercial Flow | Purchase requisitions, purchase orders (POs), vendor catalogs, goods receipts, supplier tracking | Requisitions, POs, goods receipts, supplier performance | Guided purchases & vendor/merchant history (streamlined in standard personal mode) |
| **Entry.Sales** | Commercial Flow | Quotes/proposals, sales orders, customer pricing/discounts, fulfillment handoffs, credit notes | Quotes, sales orders, pricing/discounts, fulfillment, credit notes | Not applicable as a sales desk; personal sales/hand-me-downs handled via assets/transactions |
| **Entry.Catalog & Entry.CRM** | Master Data & Relationships | Centralized item/SKU/household/consumable catalog with `BUSINESS` vs. `PERSONAL` handling, contacts/parties | SKU/item catalog, GL/tax mappings, lease/stock presets, customer/vendor directory | Household/consumable/bill item templates, merchants, insurers, service providers |
| **Entry.Projects** | Execution & Costing | Project budgets, milestones, time/expense allocation, WIP/billing | Client/internal projects, budgets, milestones, time/expense & WIP billing | Life Projects: Renovations, holidays, major life events with budgets & checklists |
| **Entry.Docs** | Vault & Renewals | Contracts, receipts, warranties, insurance policies, licences, compliance certificates & expiry ticklers | Contract/policy/compliance vault, filing & licence renewal alerts | Life Admin Vault: Rego, insurance, licences, passports, warranties & expiry reminders |
| **Entry.Insights & Entry.Automate** | Analytics & Automation | Cross-module dashboards, scheduled exports, custom report builder, rule/event automations | Executive/financial KPIs, scheduled exports, automated alerts & rules | Personal spending insights, low-stock/expiry/renewal alerts, automated categorisation rules |

---

## 2. Case for Dedicated Financial Subledgers

* **Entry.Assets (Fixed Assets):** Capitalization rules, useful life, depreciation schedules (straight-line, diminishing value/MACRS, ROU amortization), revaluations, impairments, and disposals belong in a dedicated fixed-asset subledger rather than **Entry.Stock** (which tracks fungible/consumable/resale stock) or ad-hoc **Entry.Books** journals.
* **Entry.Payables (Accounts Payable):** Supplier bills, purchase-order/receipt matching, payment runs, supplier credits, and vendor aging warrant a dedicated operational subledger that posts cleanly to **Entry.Books** and **Entry.Treasury**.
* **Entry.Receivables (Debtor Management):** Customer invoicing, credit limits, payment allocation, debtor aging, statements, dunning, and bad-debt/write-off workflows give **BUSINESS** books complete commercial revenue/debtor control while staying out of the way in **PERSONAL** books.
* **Entry.Treasury:** Multi-account bank reconciliation, statement imports, cash-flow forecasting, petty cash, and offset/savings visibility bridge operational cash movements with **Entry.Books** general ledger balances.

---

## 3. Rollout Priorities & Guardrails

1. **Unify Entry.Books Authority:** Every module emits idempotent outbox events/commands to **Entry.Books** rather than mutating GL balances directly.
2. **Prioritize Core Subledgers First:** Roll out **Entry.Assets**, **Entry.Payables**, **Entry.Receivables**, and **Entry.Treasury** ahead of secondary commercial/project/automation modules.
3. **Preserve Zero-Loss Access:** Keep **PERSONAL** interfaces clean and jargon-free by default while exposing raw GL entries, account codes, and full module views whenever **Show Accounting Details / Accountant Mode** is enabled.
