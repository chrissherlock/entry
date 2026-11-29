# Appendices: Cheat Sheet, Glossary, Practice Lab & Setup Guide

---

## Appendix A: The Flow-of-Value Cheat Sheet (20 Everyday Events)

Remember the rule: **Credit = Source (FROM)**, **Debit = Destination (TO)**.

| # | Real-World Business Event | Source (Credit) | Destination (Debit) |
| :-: | --- | --- | --- |
| 1 | Owner invests starting cash | `3000 Owner's Equity` | `1100 Checking Account` |
| 2 | Borrow money from a bank / family | `2200 Loan Payable` | `1100 Checking Account` |
| 3 | Cash burger sale | `4000 Sales / Income` | `1000 Cash` |
| 4 | Deposit till cash into bank | `1000 Cash` | `1100 Checking Account` |
| 5 | Buy supplies with debit card | `1100 Checking Account` | `5100 Supplies Expense` |
| 6 | Buy supplies on credit card | `2000 Credit Card` | `5100 Supplies Expense` |
| 7 | Pay off business credit card | `1100 Checking Account` | `2000 Credit Card` |
| 8 | Receive supplier bill (pay later) | `2100 Accounts Payable` | `5xxx Expense` or `1xxx Asset` |
| 9 | Pay supplier bill | `1100 Checking Account` | `2100 Accounts Payable` |
| 10 | Issue customer invoice (paid later) | `4000 Sales / Income` | `1150 Accounts Receivable` |
| 11 | Receive customer invoice payment | `1150 Accounts Receivable` | `1100 Checking Account` |
| 12 | Issue customer credit memo / refund | `1150 Accounts Receivable` | `4050 Sales Returns` |
| 13 | Buy equipment (grill/van) in cash | `1100 Checking Account` | `1500 Equipment (Asset)` |
| 14 | Monthly depreciation of equipment | `1590 Accum. Depreciation` | `5400 Depreciation Expense` |
| 15 | Pay 12 months insurance upfront | `1100 Checking Account` | `1300 Prepaid Insurance` |
| 16 | Recognize 1 month of insurance | `1300 Prepaid Insurance` | `5300 Insurance Expense` |
| 17 | Accrue unpaid month-end repair | `2150 Accrued Expenses` | `5500 Repairs Expense` |
| 18 | Buy stock for resale (Inventory) | `1100 Checking` or `2100 AP` | `1350 Inventory` |
| 19 | Sell stock (record Cost of Goods Sold) | `1350 Inventory` | `5100 Cost of Goods Sold` |
| 20 | Owner takes personal cash draw | `1100 Checking Account` | `3300 Owner Draws` |

---

## Appendix B: Plain-English Accountancy Glossary

- **Accounts Payable (AP):** Money your business owes to suppliers for unpaid bills (a Current Liability).
- **Accounts Receivable (AR):** Money customers owe your business for unpaid invoices (a Current Asset).
- **Accrual Accounting:** Recording revenue when *earned* and expenses when *used*, even if cash hasn't moved yet.
- **Adjusting Entry:** A month-end entry (never touching Cash) that aligns revenues and expenses to the right period.
- **Asset:** Something of value owned by the business (cash, equipment, stock, unpaid customer invoices).
- **Balance Sheet:** A snapshot of `Assets = Liabilities + Equity` on a single date.
- **Book Value:** Original cost of a Fixed Asset minus its Accumulated Depreciation.
- **Cash Flow Statement:** Explains how Net Income + investing + financing activities changed your actual Cash balance.
- **COGS (Cost of Goods Sold):** The direct cost of the ingredients/goods that went into the items you actually sold.
- **Contra Account:** An account whose normal balance reduces its parent bucket (e.g., `Accumulated Depreciation` reduces Equipment; `Owner Draws` reduces Equity).
- **Credit (CR):** The **Source** of value in a double-entry transaction.
- **Current Ratio:** `Current Assets ÷ Current Liabilities` — measures whether you can easily pay short-term bills.
- **Debit (DR):** The **Destination** of value in a double-entry transaction.
- **Depreciation:** Spreading the cost of long-term equipment evenly over its useful life (Land is never depreciated).
- **Equity:** The owner's net claim on the business (`Assets − Liabilities`).
- **FIFO (First-In, First-Out):** Inventory costing method assuming the oldest stock purchased is sold first.
- **Fiscal Year:** A 12-month accounting year (in Australia, **1 July – 30 June**).
- **Income Statement (Profit & Loss / P&L):** Measures `Revenue − Expenses = Net Income` over a date range.
- **Liability:** Money the business owes to others (suppliers, credit cards, lenders, ATO/tax, super funds).
- **Reconciliation:** Matching your books line-by-line against an external bank or credit card statement until the difference is `AUD 0.00`.
- **Retained Earnings:** Cumulative profits kept inside the business across past financial years.
- **Segregation of Duties (SoD):** Splitting sensitive tasks (like receiving cash vs. reconciling bank statements) across different people to prevent errors and fraud.
- **Trial Balance:** A listing of every account's total debits and credits proving `Total Debits === Total Credits`.
- **Working Capital:** `Current Assets − Current Liabilities` — your business's short-term breathing room.

---

## Appendix C: Full-Year Capstone Practice Lab (*Sam's First Financial Year*)

Create a fresh practice system in **Settings → System → Bookkeeping Systems → + New System** named `Sam's Capstone Lab` (`AUD`, `1 July 2026 – 30 June 2027`, `Accrual`) and walk through all 12 steps:

1. **1 Jul — Startup Capital:** Record an Opening Balance of `AUD 2,000.00` in `1100 Checking Account` (`Chart of Accounts → Opening Balances`).
2. **2 Jul — Buy Equipment:** Add Fixed Asset `Commercial Grill` (`AUD 1,200`, `0` salvage, `12` months useful life -> `AUD 100/mo`) and record the purchase (`Dr 1500 Equipment AUD 1,200 / Cr 1100 Checking AUD 1,200`).
3. **5 Jul — Supplier Bill:** In **Payables (AP)**, add vendor `Metro Bakery` (`Net 14`) and enter a `AUD 300.00` bill for buns.
4. **10 Jul — Cash Sales:** In **Transactions → Income**, record `AUD 950.00` of Saturday burger sales into `1000 Cash`.
5. **11 Jul — Bank the Till:** In **Transactions → Transfer**, move `AUD 950.00` from `1000 Cash` to `1100 Checking Account`.
6. **15 Jul — Pay Supplier:** In **Payables (AP) → Bills & Pay Bills**, pay `Metro Bakery`'s `AUD 300.00` bill from `1100 Checking Account`.
7. **20 Jul — School Catering Invoice:** In **Receivables (AR)**, add customer `Oakridge High` (`Net 30`) and issue an invoice for `AUD 600.00`.
8. **28 Jul — Partial Customer Payment:** Receive `AUD 400.00` from `Oakridge High` into `1100 Checking Account` (leaving `AUD 200.00` in AR Aging!).
9. **31 Jul — Monthly Depreciation:** In **Operations → Fixed Assets & Schedules**, post `2026-07` depreciation (`AUD 100.00`).
10. **31 Jul — Reconcile Bank:** In **Chart of Accounts → Reconcile** on `1100 Checking Account`, reconcile against ending balance `AUD 1,850.00` (`2000 - 1200 + 950 - 300 + 400 = 1850`).
11. **Inspect Your Scoreboard:** Open **Reports**:
    - **Income Statement:** Revenue `AUD 1,550` (`950 + 600`) − Expenses `AUD 400` (`300 + 100`) = **Net Income `AUD 1,150.00`**.
    - **Balance Sheet:** Assets `AUD 3,150` (`1,850` Cash + `200` AR + `1,100` Net Grill) = Liabilities `AUD 0` + Equity `AUD 3,150` (`2,000` Opening + `1,150` Net Income).
    - **Cash Flow Statement:** Operating (`+AUD 1,050`) + Investing (`-AUD 1,200`) = `-AUD 150` change (`2,000 → 1,850`)!
12. **30 Jun — Year-End Close:** In **Operations → Fiscal Periods & Close**, run **Year-End Close** — watch `AUD 1,150.00` roll cleanly into **`3200 Retained Earnings`** and all 12 periods lock for the new financial year!

---

## Appendix D: Running, Auto-Starting & Backing Up Entry

- **Manual Launch (macOS & Linux):**
  ```bash
  ./scripts/start-entry.sh
  ```
- **Run Automatically at Startup:**
  ```bash
  ./scripts/install-service.sh
  ```
  Installs a native `launchd` LaunchAgent on macOS or a `systemd` user service on Linux (configs live in `deploy/`).
- **Backups:** All of your financial data lives in just two paths inside the project folder:
  - `data/ledger.db` (your complete SQLite database)
  - `data/attachments/` (all uploaded receipt images and PDFs)
  Copy those two paths regularly to an external drive or encrypted cloud backup.

---

**Back to:** [Table of Contents](README.md) | **Previous:** [← Part VII: Year-End Close, Teams, Inventory & Payroll](05-year-end-controls-inventory-and-payroll.md)
