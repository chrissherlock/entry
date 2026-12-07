# Plan: Entry User Manual & Practical Accountancy Training Guide

- **Date:** 2026-11-30
- **Target Audience:** A teenager / first-time business learner with **zero prior accountancy knowledge**, learning both *how business finances actually work* and *how to operate every feature of Entry*.
- **Pedagogical Core:** Explain **double-entry bookkeeping as flows of value through a system** (conservation of value — money/value never appears from nowhere or disappears into thin air; it always flows from a *Source* to a *Destination*).
- **Default Context:** Australian Dollars (`AUD`) and the Australian Financial Year (`1 July – 30 June`), using the `Business Owner` role.

---

## 1. Guiding Principles

1. **Concept First, Buttons Second:** Every chapter opens with *why* a business needs the concept (using a relatable scenario), shows the **value-flow diagram**, and only then walks through the exact screen in Entry.
2. **One Running Story Across the Whole Book:** Follow a single relatable teen-friendly business from Day 1 to Year-End Close — e.g., **Alex's Backyard Coffee & Snacks Cart** (or **Alex's Custom Print & Design**) starting with `$500` of savings, buying equipment, selling to customers, invoicing a local school event, reconciling a bank statement, hiring a friend for a weekend shift, and closing the first financial year.
3. **Visual Flows of Value (Mermaid Diagrams):** Use clear flowcharts showing value moving between buckets (`Sources → Destinations`) so Debits and Credits stop feeling like arbitrary memorization and start making intuitive, mechanical sense.
4. **Progressive Complexity:** Mirror Entry's own streamlined UI — start with the 4 everyday screens (**Transactions**, **Chart of Accounts**, **Journal Ledger**, **Reports**), then layer in **Payables**, **Receivables**, and **Operations** only when the business outgrows cash-only basics.
5. **Hands-On "Try It in Entry" Labs:** Every chapter ends with a 5-minute guided exercise in a sandbox ledger inside Entry, with expected numbers so the learner can verify their own work.

---

## 2. Proposed Structure of the Manual

### Front Matter
- **Welcome & How to Use This Book:** How to read it alongside Entry; setting up a practice bookkeeping system (`Alex's Practice Business`, `AUD`, `1 Jul – 30 Jun`).
- **The Big Picture Map:** A one-page visual map showing how every tab in Entry connects to the real world.

---

### Part I — The Mental Model (Accountancy From Scratch)
*Goal: Build rock-solid intuition before clicking a single accounting button.*

1. **Chapter 1: Why Every Business Keeps Books**
   - The three questions every business owner must answer: *What do I own? What do I owe? Did I actually make money?*
   - **Profit vs. Cash** — why a busy, profitable business can still run out of money in its bank account.
   - Why spreadsheets break down as soon as you have loans, unpaid bills, or equipment.

2. **Chapter 2: The Five Buckets & The Accounting Equation**
   - Plain-English explanation of the 5 account types: **Assets**, **Liabilities**, **Equity**, **Income (Revenue)**, and **Expenses**.
   - The Accounting Equation as a physical balance scale:
     $$\text{Assets} = \text{Liabilities} + \text{Equity}$$
   - How Income and Expenses temporarily feed into Equity (and why Entry's 4 top KPI cards show Assets, Liabilities, Equity, and Net Income).

3. **Chapter 3: Double-Entry Bookkeeping as Flows of Value** *(Core Chapter)*
   - **Conservation of Value:** Value is never created out of thin air or destroyed — every financial event is a **pipe** moving value from a **Source** to a **Destination**.
   - **Credits = Where value came FROM (Sources)**; **Debits = Where value went TO (Destinations)**.
   - Visual flow diagrams (Mermaid) for 6 everyday business events:
     1. Investing your own `$500` savings (`Owner's Equity ──$500──▶ Checking Account`)
     2. Taking a `$300` loan from Dad (`Loan Payable ──$300──▶ Checking Account`)
     3. Buying `$120` of supplies with cash (`Checking Account ──$120──▶ Supplies Expense`)
     4. Making a `$250` cash sale (`Sales Income ──$250──▶ Checking Account`)
     5. Buying a `$400` machine on credit (`Accounts Payable ──$400──▶ Equipment Asset`)
     6. Paying off that `$400` bill (`Checking Account ──$400──▶ Accounts Payable`)
   - Why **Total Debits always equal Total Credits** (every pipe's outflow equals its inflow) and why Entry guarantees balanced books automatically.
   - Why accountants **never erase mistakes** (immutable audit trail + reversing/void entries).

---

### Part II — Getting Started With Entry
*Goal: Navigate the software confidently and set up a real business ledger.*

4. **Chapter 4: A Tour of Entry**
   - Signing in, changing the default password, and personal regional settings (`Australia/Sydney`, `AUD`).
   - Understanding the clean topbar (user menu, Settings gear, and the right-hand **System Switcher** dropdown).
   - Understanding roles — why a founder uses **`Business Owner`** while an admin manages users and systems.
   - Creating a new bookkeeping system in **Settings → System → Bookkeeping Systems → + New System** (currency, accounting method: Cash vs. Accrual, Australian fiscal year `1 July – 30 June`).

5. **Chapter 5: Your Chart of Accounts & Opening Balances**
   - How account codes work (`1xxx` Assets, `2xxx` Liabilities, `3xxx` Equity, `4xxx` Income, `5xxx` Expenses).
   - Sub-accounts (hierarchical trees like `Groceries › Fruit & Veg` or `Marketing › Social Ads`) and **Contra Accounts** (e.g., `Accumulated Depreciation`, `Owner Draws`).
   - Tags / Cost Centers (e.g., `Weekend Market` vs. `Online Store`) to see which part of the business is most profitable.
   - Entering **Opening Balances** inline (and what `3900 Opening Balance Equity` does automatically).
   - Archiving unused accounts safely without losing history.

---

### Part III — Everyday Bookkeeping
*Goal: Master daily money-in / money-out workflows.*

6. **Chapter 6: Recording Everyday Transactions**
   - Using the **Transactions** tab inline modes: **Expense**, **Income**, **Transfer**, and multi-line **Journal**.
   - Reading the live **Double-Entry Preview** before clicking save — turning every transaction into a mini-lesson in value flow.
   - **Itemized Receipts & Receipt OCR:** Uploading a photo or PDF of a receipt, letting local OCR extract line items and categorize them into sub-accounts, and storing receipt attachments for tax time.

7. **Chapter 7: The Journal Ledger, Account Drill-Down & Fixing Mistakes**
   - Searching and filtering the **Journal Ledger** by date, account, entry type, or tag.
   - Clicking any account in the Chart of Accounts to inspect its chronological running balance (**Account Ledger**).
   - **Voiding an Entry:** Why Entry posts an equal-and-opposite reversing entry instead of deleting history, and how to re-enter the corrected transaction cleanly.

---

### Part IV — Reading Your Scoreboard (Reports & Budgeting)
*Goal: Turn raw transactions into business decisions.*

8. **Chapter 8: Financial Statements Explained Simply**
   - **Income Statement (Profit & Loss):** Single-Step vs. Multi-Step (Revenue → Gross Profit → Operating Income → Net Income) and filtering by Cost Center/Tag.
   - **Classified Balance Sheet:** Current vs. Long-Term Assets & Liabilities, Working Capital, Current Ratio, and how Net Income flows into Equity dynamically.
   - **Cash Flow Statement (Indirect Method):** Operating, Investing, and Financing cash flows — proving how Net Income reconciles to actual cash in the bank.
   - **Statement of Owner's Equity** & **As-Of Trial Balance** (Unadjusted, Adjusted, Post-Closing).
   - Exporting CSVs and printing PDFs.

9. **Chapter 9: Planning Ahead With Budgets & Variance Analysis**
   - Setting monthly targets in the inline **12-Month Budget Editor** (including `Fill →` and seeding from prior-year actuals).
   - Reading **Budget vs. Actual**: Favorable vs. Unfavorable variances and utilization bars.

---

### Part V — Month-End Discipline & Accrual Accounting
*Goal: Learn the real-world controls that separate amateurs from pros.*

10. **Chapter 10: Bank & Credit Card Reconciliation**
    - Why your bank statement and your books temporarily disagree (Deposits in Transit, Outstanding Payments, Bank Fees, Interest).
    - Step-by-step inline **Bank Reconciliation**, importing bank CSV/OFX statements, quick-posting missing bank fees, and reaching the `$0.00` difference gate.

11. **Chapter 11: Recurring Entries, Adjusting Entries & Auto-Reversing Accruals**
    - **Accrual vs. Cash Accounting:** Matching revenue and expenses to the month they were *earned/used*, not just when cash moved.
    - **Recurring Templates:** Fixed schedules (monthly rent/subscriptions) and Formula templates (e.g., Bad Debts = `0.2% × Monthly Sales`).
    - **Adjusting Entries** (inline in Transactions): The 5 GAAP categories and the **Zero-Cash Rule** (why adjusting entries never touch Cash).
    - **Auto-Reversing Accruals:** How Day-1 automatic reversals prevent double-counting when the real bill arrives next month (worked example).

12. **Chapter 12: Monthly Fiscal Periods & The Closing Checklist**
    - Using **Operations → Fiscal Periods & Close**: The 12-month grid (`OPEN → SOFT CLOSED → CLOSED`), why Soft Close blocks routine entries while allowing controller adjustments, and working through the 7-step closing checklist (`Close + 2` through `Close + 6`).

---

### Part VI — Growing the Business (Suppliers, Customers & Long-Term Assets)
*Goal: Graduate from cash-only to real B2B/commercial operations.*

13. **Chapter 13: Managing Suppliers — Accounts Payable (AP)**
    - Adding Vendors with payment terms (`Net 15`, `Net 30`) and ABN/Tax ID.
    - Purchase Orders → converting a PO to a **Vendor Bill** (`Dr Expense / Cr Accounts Payable`).
    - Partial & multi-bill **Pay Bills** runs, the Check/Payment Register, and reading **AP Aging** (reconciled to GL `2100 Accounts Payable`).

14. **Chapter 14: Managing Customers — Accounts Receivable (AR)**
    - Adding Customers, issuing **Invoices** (`Dr Accounts Receivable / Cr Revenue`), and receiving partial/multi-invoice payments (`Dr Cash / Cr AR`).
    - Issuing **Credit Memos** for returns/discounts (`Dr Sales Returns / Cr AR`).
    - **AR Aging**, estimating **Bad Debt Allowance**, and generating printable **Customer Statements**.

15. **Chapter 15: Fixed Assets, Depreciation & Prepaid/Deferred Schedules**
    - Why buying a `$2,000` piece of equipment is an **Asset** (not an immediate expense) and how **Straight-Line Depreciation** spreads its cost over its useful life.
    - Why **Land is never depreciated**.
    - Recording an **Asset Disposal** (Book Value vs. Sale Proceeds → Gain or Loss on Disposal).
    - **Prepaid Expense** (e.g., 12-month insurance) and **Deferred Revenue** (e.g., upfront annual subscription) amortization schedules.

---

### Part VII — Running a Real Company (Year-End, Teams & Controls)
*Goal: Complete the annual accounting cycle and introduce enterprise modules.*

16. **Chapter 16: Year-End Close (30 June)**
    - Permanent accounts (Balance Sheet) vs. Temporary accounts (Income, Expenses, Owner Draws).
    - Previewing and running **Year-End Close**: zeroing temporary accounts into `3200 Retained Earnings`, locking all 12 periods, rolling into the new Australian fiscal year, and auto-posting Day-1 reversals.

17. **Chapter 17: Working With a Team — Roles, Segregation of Duties & 4-Eyes Approvals**
    - Understanding the 8 predefined roles (`admin`, `owner`, `controller`, `accountant`, `bookkeeper`, `clerk`, `auditor`, `viewer`) and Custom Roles.
    - **Segregation of Duties (SoD):** Why the person who receives cash shouldn't be the same person reconciling the bank account, and why Payroll is restricted by `payroll.manage`.
    - Turning on **4-Eyes Approval Controls** (`created_by != approved_by`) in **Operations → Controls, Inventory & Payroll** and using the Audit Trail.

18. **Chapter 18: Optional Business Modules — Inventory/COGS & Payroll**
    - **Perpetual Inventory & COGS:** Weighted-Average vs. FIFO costing (with a visual stack diagram!), automatic `Dr COGS / Cr Inventory` on sales, and Physical Inventory Count shrinkage adjustments.
    - **Payroll Register & CSV Import:** Gross pay, PAYG tax withheld, employer taxes, and superannuation — how one balanced entry records wages, cash paid, and tax/super liabilities.

---

### Appendices (Quick References)
- **Appendix A: The Flow-of-Value Cheat Sheet** — A 1-page lookup table of the 20 most common business transactions showing *Source (Credit)* → *Destination (Debit)*.
- **Appendix B: Plain-English Accountancy Glossary** — Every term (Accrual, Contra Account, COGS, Depreciation, Equity, FIFO, Reconciliation, Retained Earnings, Variance, Working Capital, etc.) explained in 1–2 jargon-free sentences.
- **Appendix C: Full-Year Capstone Practice Lab** — A complete 12-step guided simulation ("Alex's First Financial Year: 1 July – 30 June") taking the learner from startup deposit to reconciled bank statement, invoiced customer, depreciated equipment, and final Year-End Close.
- **Appendix D: Setup, Startup Scripts & Backup Guide** — Running Entry on macOS/Linux (`scripts/start-entry.sh`, `launchd`/`systemd`) and backing up `data/ledger.db` and `data/attachments/`.

---

## 3. Deliverable Format & Execution Plan

| Step | Deliverable | Target Location |
| :---: | --- | --- |
| **1** | Create modular manual directory + Table of Contents (`README.md`) | `docs/manual/README.md` |
| **2** | Write **Part I** (Mental Model & Double-Entry Flows of Value + Mermaid diagrams) | `docs/manual/01-accountancy-and-flows-of-value.md` |
| **3** | Write **Part II & III** (Getting Started, Chart of Accounts, Everyday Transactions, OCR, Voiding) | `docs/manual/02-getting-started-and-daily-bookkeeping.md` |
| **4** | Write **Part IV & V** (Financial Statements, Budgets, Reconciliation, Accruals, Monthly Close) | `docs/manual/03-reports-budgets-and-month-end.md` |
| **5** | Write **Part VI** (Payables/AP, Receivables/AR, Fixed Assets & Amortization Schedules) | `docs/manual/04-ap-ar-and-fixed-assets.md` |
| **6** | Write **Part VII** (Year-End Close, Roles & 4-Eyes Controls, Inventory/COGS, Payroll) | `docs/manual/05-year-end-controls-inventory-and-payroll.md` |
| **7** | Write **Appendices A–D** (Cheat Sheet, Glossary, Capstone Practice Lab, Hosting/Backup) | `docs/manual/06-appendices-and-practice-lab.md` |
| **8** | Review against live Entry UI (verify every tab name, button label, and default `AUD` / `1 Jul–30 Jun` example matches the app 100%) | All `docs/manual/*.md` |

---

## 4. Open Questions Before Writing

1. **Running Business Example:** Would you prefer a specific business theme for your son's running example (e.g., lawn/garden service, coffee/snacks stand, 3D printing / custom merch, tutoring/coding freelance, or something tailored to his actual interests)?
2. **Format Preference:** Multi-chapter Markdown under `docs/manual/` (easy to read on GitHub and print chapter-by-chapter) or a single combined handbook file (e.g., `docs/Entry-Manual.md`)?
