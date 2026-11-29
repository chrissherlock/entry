# Part VII: Running a Real Company — Year-End Close, Teams, Inventory & Payroll

*(Chapters 16–18 — Completing the annual accounting cycle and unlocking enterprise modules as your business grows.)*

---

## Chapter 16: Year-End Close (30 June)

At the end of the Australian Financial Year (**30 June**), something special happens in accounting:

- **Permanent Accounts (Balance Sheet — Assets, Liabilities, Equity)** **keep** their balances going into 1 July. Your cash in the bank and your grill don't vanish at midnight on 30 June!
- **Temporary Accounts (Income, Expenses, and Owner Draws)** **reset to `AUD 0.00`** so you start the new financial year (`1 July`) with a clean profit scoreboard.

Where does last year's profit go? It flows permanently into **`3200 Retained Earnings`** (Equity)!

```mermaid
flowchart LR
    Rev["4xxx Income Accounts\n(Reset to AUD 0)"] --> RE["3200 Retained Earnings\n(+Net Income − Owner Draws)"]
    Exp["5xxx Expense Accounts\n(Reset to AUD 0)"] --> RE
    Draws["3xxx Owner Draws\n(Reset to AUD 0)"] --> RE
```

### Running Year-End Close in Entry
1. Open **Operations → Fiscal Periods & Close** and scroll to **3. Year-End Close**.
2. Inspect the live **Closing Entry Preview** — it shows every Income, Expense, and `dividends_draws` account being zeroed out and the exact net transfer into `3200 Retained Earnings`.
3. Leave **"Automatically post Day-1 auto-reversing accruals for the new fiscal year"** checked so any 30 June accruals automatically reverse on 1 July.
4. Click **`Close Fiscal Year & Lock Period`**. Entry atomically:
   - Posts the balanced `closing` entry on `30 June`
   - Marks all 12 monthly periods of the finished financial year as permanently **`CLOSED`**
   - Advances the active fiscal year to the next `1 July – 30 June`
   - Posts any due 1 July auto-reversals!

*(Your historical Income Statement for the closed year still reports the full year's profit because Entry automatically excludes `closing` entries when generating P&L reports!)*

---

## Chapter 17: Working With a Team — Roles, Segregation of Duties & 4-Eyes Approvals

When a business grows from one person to a team, **trust is good — internal controls are better.**

### 17.1 The 8 Built-In Roles (`Settings → Roles`)

| Role | Best For | Key Capabilities |
| --- | --- | --- |
| **System Administrator** (`admin`) | IT / Parent / Owner-Admin | Unrestricted access including users, roles, and global system settings |
| **Business Owner** (`owner`) | Founder / Teen running the business | Full end-to-end control of the books (transactions, cash, AP/AR, bank rec, budgets, assets, inventory, payroll, year-end close) without IT admin clutter |
| **Financial Controller** (`controller`) | Senior finance lead | Full accounting oversight, approvals (`journal.approve`, `ap.approve`), bank rec, payroll (`payroll.manage`), period close, audit trail (segregated from `cash.receive`) |
| **Senior Accountant** (`accountant`) | External CPA / bookkeeper lead | Posting, voiding, Chart of Accounts, period locks, bank rec, `journal.approve` (no year-end close or payroll) |
| **Bookkeeper** (`bookkeeper`) | Day-to-day ops | Post & void entries, receive customer cash (`cash.receive`), post AR invoices (segregated from bank rec, payroll, and approvals) |
| **Accounting Clerk** (`clerk`) | Junior data entry | Post transactions and receive cash; cannot void, reconcile, view payroll, or approve |
| **Auditor** (`auditor`) | Accountant / Tax Agent | Read-only access to all books + full Audit Trail |
| **Executive Viewer** (`viewer`) | Silent partner / Investor | Read-only financial visibility |

### 17.2 Segregation of Duties (SoD) & 4-Eyes Approvals
Why shouldn't the same employee both **take cash from customers** (`cash.receive`) and **reconcile the bank statement** (`bank.reconcile`)? Because if one person controls both, they could pocket cash and hide the missing deposit during reconciliation!

In **Operations → Controls, Inventory & Payroll → 4-Eyes Approvals & Controls**:
1. Toggle **`Enable 4-Eyes Approvals`** and set a dollar threshold (e.g., `AUD 500.00`).
2. High-value submissions enter the **4-Eyes Approval Queue**.
3. Entry enforces **`created_by_user_id != approved_by_user_id`** at both the application layer *and* the SQLite database constraint — meaning **nobody can ever approve their own submission**; a second authorized user must click **Approve** before it posts to the General Ledger!

---

## Chapter 18: Optional Business Modules — Inventory/COGS & Payroll

Open **Operations → Controls, Inventory & Payroll**.

### 18.1 Perpetual Inventory & COGS (`Inventory & COGS` Tab)
In fast food, you buy stock in bulk (boxes of frozen patties, cartons of cups) and use it up as you sell burgers.

- **Purchase (`+ Stock`):** Buying 100 patties at `AUD 2.00` each does **not** immediately hit Expenses — value flows into an **Asset** (`Dr Merchandise Inventory AUD 200 / Cr Checking AUD 200`).
- **Sale (`Sell (COGS)`):** When you sell 40 burgers, value flows **out** of Inventory and **into** Cost of Goods Sold (`Dr COGS AUD 80 / Cr Merchandise Inventory AUD 80`).
- **FIFO vs. Weighted-Average Costing:**
  - **FIFO (First-In, First-Out):** Assumes the *oldest* stock is sold first — just like rotating burger buns in the kitchen so old stock doesn't go stale! If you bought 10 units at `AUD 10` and 10 units at `AUD 20`, selling 12 units uses `10 × $10 + 2 × $20 = AUD 140` COGS.
  - **Weighted-Average:** Blends all units on hand into a single average cost (`$300 ÷ 20 = AUD 15/unit`), so selling 12 units uses `12 × $15 = AUD 180` COGS.
- **Physical Count (`Count`):** At month-end you count the fridge and find 2 fewer boxes than the computer says (spoilage or waste). Enter the actual counted quantity — Entry automatically posts an adjusting entry (`Dr Inventory Shrinkage / Cr Inventory`) so your books match reality!

### 18.2 Payroll Register & CSV Import (`Payroll Register` Tab)
*(Requires the **`payroll.manage`** permission — available to `owner`, `controller`, and `admin`.)*

When you hire a friend for a busy weekend shift, payroll is more than just net cash paid into their bank account:
- **Gross Wages:** What the employee earned before tax (e.g., `AUD 500.00`).
- **PAYG Tax Withheld:** Tax you hold back from their pay to send to the ATO (e.g., `AUD 75.00`) — this is a **Liability** (`Payroll Tax Payable`) until paid to the government!
- **Net Pay:** What actually leaves your bank account (`500 − 75 = AUD 425.00`).
- **Superannuation / Employer Taxes:** Extra employer cost on top of gross wages (e.g., `11.5%` Super = `AUD 57.50`), recorded as an Expense *and* a Liability (`Super Payable`) until paid to their super fund.

```mermaid
flowchart LR
    Cash["SOURCE (Credit)\n1100 Checking Account\nAUD 425.00 Net Pay"] --> Wages["DESTINATION (Debit)\n5200 Wages Expense\nAUD 500.00"]
    Tax["SOURCE (Credit)\n2200 Tax Payable\nAUD 75.00"] --> Wages
    Super["SOURCE (Credit)\n2210 Super Payable\nAUD 57.50"] --> SuperExp["DESTINATION (Debit)\n5210 Super Expense\nAUD 57.50"]
```

Paste a CSV from Xero, MYOB, Employment Hero, or a spreadsheet (`Employee, Gross, Employer Tax, Tax Withheld, Super`) and click **`+ Post Payroll Run`** — Entry posts the entire balanced multi-line payroll entry in one click!

---

**Previous:** [← Part VI: Suppliers (AP), Customers (AR) & Fixed Assets](04-ap-ar-and-fixed-assets.md) | **Next:** [Appendices & Full-Year Practice Lab →](06-appendices-and-practice-lab.md)
