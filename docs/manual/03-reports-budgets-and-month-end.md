# Parts IV & V: Reports, Budgets & Month-End Discipline

*(Chapters 8–12 — Turning raw transactions into business decisions and keeping your books airtight.)*

---

## Chapter 8: Reading Your Financial Statements

Every business in the world — from a weekend burger van to McDonald's — measures itself using **four standard financial statements**. Open the **Reports** tab to generate all four (plus the Trial Balance) for any date range, compare against a prior period, export to CSV, or print to PDF.

### 8.1 Income Statement (Profit & Loss)
**Question it answers:** *"Did I make a profit over this period?"*

- **Single-Step format:** `Total Revenues − Total Expenses = Net Income`.
- **Multi-Step format:** Breaks profit into layers so you can diagnose *where* money is made or lost:
  1. **Net Revenue** (`Sales − Sales Returns & Discounts`)
  2. Minus **Cost of Goods Sold (COGS)** (the buns, patties, and cups that directly went into sold burgers) = **Gross Profit**
  3. Minus **Operating Expenses** (rent, electricity, wages, marketing) = **Operating Income**
  4. Plus/Minus **Non-Operating Items** (bank interest, gain/loss on selling old equipment) = **Net Income**
- **Tip:** Use the **Cost Center / Tag** filter to run a separate Profit & Loss for `Saturday Market` vs. `School Events`!

### 8.2 Classified Balance Sheet
**Question it answers:** *"What is my business worth on this exact date?"*

Unlike the Income Statement (which covers a *time period*), a Balance Sheet is a **snapshot on a single day** (e.g., `30 June`):
- **Assets:** Grouped into Current Assets (Cash, Receivables, Inventory) and Long-Term Assets (Equipment/PP&E minus Accumulated Depreciation).
- **Liabilities:** Grouped into Current Liabilities (Credit Card, Accounts Payable, Tax Payable) and Long-Term Liabilities (Loans).
- **Equity:** Owner's Equity + Retained Earnings + **Current Year Net Income** (automatically calculated for interim dates before Year-End Close!) − Owner Draws.
- **Key Health Ratios** shown automatically at the top:
  - **Working Capital** = `Current Assets − Current Liabilities` (your short-term safety cushion).
  - **Current Ratio** = `Current Assets ÷ Current Liabilities` (above `1.5×` is healthy; below `1.0×` means bills due soon exceed cash/short-term assets!).

### 8.3 Cash Flow Statement (Indirect Method)
**Question it answers:** *"If I made `AUD 2,000` in profit, why did my bank balance only go up by `AUD 400`?"*

Entry automatically reconciles Net Income to actual cash change across three sections:
1. **Operating Activities:** Starts with Net Income, adds back non-cash expenses (like Depreciation), and adjusts for changes in Receivables, Inventory, and Payables.
2. **Investing Activities:** Cash spent buying (or received from selling) long-term equipment.
3. **Financing Activities:** Cash from owner investments, loans taken/repaid, and owner draws.
- **Built-in Proof:** `Operating + Investing + Financing Cash Flow === Ending Cash − Beginning Cash`.

### 8.4 Statement of Equity & As-Of Trial Balance
- **Statement of Equity:** Shows how Owner's Equity and Retained Earnings rolled forward from the start of the period to the end.
- **As-Of Trial Balance:** Lists every account's debit and credit totals on any historical date in three modes: **Unadjusted** (before adjusting entries), **Adjusted** (after adjusting entries), and **Post-Closing** (after Year-End Close).

---

## Chapter 9: Budgeting & Variance Analysis

A budget is simply your financial game plan for the year.

### 9.1 Creating a 12-Month Budget (Inline)
1. Go to **Reports → Budget vs. Actual** and click **`Manage Budgets`**.
2. The full-width **12-Month Budget Editor** opens inline.
3. Give your budget a name (e.g., `FY 2027 Burger Van Budget`), choose the year, and optionally **Seed from Prior Year Actuals** so you don't have to start from scratch.
4. Enter monthly targets for any Income or Expense account (including leaf sub-accounts like `Buns & Bakery` or `Meat & Produce`). Click **`Fill →`** to copy January across all 12 months in one click, then click **Save Targets**.

### 9.2 Reading Budget vs. Actual
Switch back to **Budget vs. Actual**:
- **Favorable Variance (Green):** Earned *more* income than budgeted, or spent *less* than budgeted.
- **Unfavorable Variance (Red):** Earned *less* income than budgeted, or spent *more* than budgeted.
- **Utilization Bars:** Show at a glance how close each expense category is to its limit (green `≤ 85%`, amber `85–100%`, red `> 100%`).

---

## Chapter 10: Bank & Credit Card Reconciliation

Even careful business owners miss a `AUD 5` monthly bank fee, forget to record a tap-and-go fuel stop, or accidentally enter a receipt twice. **Bank Reconciliation** is the #1 real-world control to catch every single one.

### Why Your Books and Bank Statement Differ Temporarily
- **Deposits in Transit:** Cash/EFTPOS sales you recorded on Saturday that the bank won't clear until Monday.
- **Outstanding Payments:** A transfer or cheque you recorded that hasn't left the bank yet.
- **Unrecorded Bank Items:** Bank account fees or interest earned that only appear when you read your bank statement.

### Step-by-Step Inline Reconciliation
1. Go to **Chart of Accounts** and click **`Reconcile`** next to any Cash, Bank, or Credit Card account.
2. Enter your bank statement's **Statement Date** and **Statement Ending Balance**, then click **Start Reconciliation**.
3. Check off each ledger transaction that appears on your bank statement — or click **Import Statement (CSV / OFX / QFX)** to upload your bank download and let Entry auto-match rows for you!
4. Spot a missing `AUD 10` bank fee or `AUD 3.50` interest? Use the inline **Quick-Post Bank Fee / Interest** form right inside the reconciliation workspace.
5. Watch the live summary bar: once **`Difference === AUD 0.00`**, click **Finish Reconciliation**. Reconciled lines are locked against accidental voiding.

---

## Chapter 11: Recurring Templates, Adjusting Entries & Auto-Reversing Accruals

### 11.1 Recurring & Formula Templates (`Transactions → Recurring`)
For bills that repeat every week or month (market stall fees, insurance, subscriptions):
- **Fixed Template:** Same accounts and dollar amount on a schedule (`weekly`, `fortnightly`, `monthly`, `quarterly`, `annual`).
- **Formula Template:** Dynamic amount calculated as a percentage of another account's activity (e.g., `Bad Debt Estimate = 0.2% × Monthly Sales`).
- Click **Post Due Templates** — Entry tracks every run in `recurring_runs` so clicking twice will never create duplicate entries.

### 11.2 Adjusting Entries & The Zero-Cash Rule (`Transactions → Adjusting`)
Under **Accrual Accounting**, you record expenses in the month you *used* them and revenue in the month you *earned* them — even if cash hasn't moved yet.

At month-end, you post **Adjusting Entries** across five GAAP categories:
1. **Accrued Expense** *(used it this month, bill arrives next month — e.g., December grill repair)*
2. **Accrued Revenue** *(catered an event this month, invoicing next month)*
3. **Deferred / Prepaid Expense** *(using up 1 month of prepaid annual insurance)*
4. **Deferred / Unearned Revenue** *(earning a customer deposit you collected earlier)*
5. **Depreciation / Amortization** *(monthly wear-and-tear on equipment)*

> **The Universal Zero-Cash Rule:**
> An Adjusting Entry **ALWAYS** touches at least one Balance Sheet account and at least one Income Statement account, and **NEVER** touches Cash or Bank accounts. Entry enforces this automatically and filters Cash/Bank accounts out of the Adjusting Entry pickers!

### 11.3 Auto-Reversing Accruals (No Double-Counting!)
Suppose a technician fixes your fryer on **31 December** for `AUD 600`, and says *"I'll email the invoice next week."*
1. On **31 December**, you post an Adjusting Entry (`Accrued Expense`) with **"Auto-reverse on 1st of next month"** checked:
   - `Dr Repairs Expense AUD 600 / Cr Accrued Expenses Payable AUD 600` (December's Profit & Loss correctly includes the `AUD 600` repair!).
2. On **1 January**, click **Post Due Reversals** in `Transactions → Recurring`:
   - Entry automatically posts the exact opposite entry (`Dr Accrued Expenses Payable AUD 600 / Cr Repairs Expense AUD 600`).
3. On **5 January**, the real `AUD 600` invoice arrives and you record it normally (`Dr Repairs Expense AUD 600 / Cr Accounts Payable AUD 600`).
4. Look at January's Repairs Expense: `-AUD 600 + AUD 600 = AUD 0.00`! Zero double-counting!

---

## Chapter 12: Monthly Fiscal Periods & Closing Checklist

Open **Operations → Fiscal Periods & Close**.

Instead of leaving old months wide open to accidental backdated typos, Entry gives you a **12-Month Fiscal Period Grid** (`Jul` through `Jun` for Australia) with three states:

| Status | Meaning | Who Can Post? |
| --- | --- | --- |
| **`OPEN`** | Normal active month | Any user with `journal.create` |
| **`SOFT CLOSED`** | Under month-end review | Routine entries blocked (`423`); **only** `adjusting` and `closing` entries by Owner / Controller / Accountant (`period.lock` / `period.close_year`) |
| **`CLOSED`** | Permanently locked | **Nobody** — fully immutable (`423`) |

Click any month card to open its **7-Step Standard Closing Checklist** (`Close + 2` through `Close + 6`), complete with prerequisite dependencies (you can't check off "Review Trial Balance" before "Adjusting Entries" is done!) and one-click jump buttons to Bank Rec, Recurring, Adjusting Entries, and Trial Balance.

---

### Try It in Entry (Chapter 8–12 Lab)
1. Go to **Reports → Income Statement** and toggle between **Single-Step** and **Multi-Step** — confirm Net Income is identical in both.
2. Go to **Reports → Budget vs. Actual → Manage Budgets**, create a budget for the current year, set `5000 General Expenses` to `AUD 200` for the current month, save, and check your variance bar.
3. Go to **Operations → Fiscal Periods & Close**, click the first month card, check off Task 1 (*Reconcile Bank & Credit Card Accounts*), and notice how it unlocks Task 4!

---

**Previous:** [← Parts II–III: Getting Started & Daily Bookkeeping](02-getting-started-and-daily-bookkeeping.md) | **Next:** [Part VI: Suppliers (AP), Customers (AR) & Fixed Assets →](04-ap-ar-and-fixed-assets.md)
