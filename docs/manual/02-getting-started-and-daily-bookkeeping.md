# Parts II & III: Getting Started & Daily Bookkeeping

*(Chapters 4–7 — Setting up your books in Entry and mastering everyday transactions.)*

---

## Chapter 4: A Tour of Entry

### 4.1 Signing In & Changing Your Password
1. Open Entry in your browser (by default `http://localhost:3000`).
2. On a brand-new installation, the initial administrator account is `admin` with password `admin`.
3. Immediately click **Change Password** on the red security banner (or click your name in the top bar → **My Settings** → **Change Password**) and set a strong password (at least 8 characters).

### 4.2 Navigating the Workspace
Entry is intentionally streamlined so everyday screens stay calm and uncluttered:

- **Top Bar:**
  - **Left:** The **Entry** brand mark.
  - **Right:** Your user profile & timezone, the **Settings** gear (`⚙`, for Admins/Controllers), **Sign Out**, and on the far right the **System Dropdown** (e.g., `Default (AUD)`) to switch between separate bookkeeping systems.
- **KPI Strip (4 Cards):** Live totals for **Assets**, **Liabilities**, **Equity**, and **Net Income**, always showing the 3-letter currency code (`AUD 0.00`).
- **Main Tabs:**
  1. **Transactions** — Everyday expenses, income, transfers, journal entries, adjusting entries, and recurring templates.
  2. **Chart of Accounts** — Your list of accounts, live balances, Opening Balances, and inline Bank Reconciliation.
  3. **Journal Ledger** — Chronological search and history of every posted entry.
  4. **Reports** — Financial statements, Trial Balance, and 12-Month Budgets.
  5. **Payables (AP)** — Suppliers, Purchase Orders, Vendor Bills, Bill Payments, and AP Aging.
  6. **Receivables (AR)** — Customers, Invoices, Payments, Credit Memos, AR Aging, and Statements.
  7. **Operations** — Monthly Fiscal Periods & Close, Fixed Assets & Schedules, and optional business modules (4-Eyes Controls, Inventory/COGS, Payroll).

### 4.3 Creating a Practice Business System (Admin Settings)
If you want a separate sandbox for **Sam's Burger & Shake Van**:
1. Click the **Settings** gear (`⚙`) in the top bar → **System** tab.
2. Scroll to **Bookkeeping Systems** and click **`+ New System`**.
3. Follow the Setup Wizard:
   - **Name:** `Sam's Burger & Shake Van`
   - **Currency:** `AUD` (default)
   - **Fiscal Year:** `1 July – 30 June` (Australian default)
   - **Accounting Method:** `Accrual` (recommended for learning real business accounting)
4. Click **Create System** — it immediately appears in the top-right System Dropdown.

> **Tip on Roles:** If your dad is the `System Administrator`, he can create a user account for you with the **`Business Owner`** role (**Settings → Users**). That gives you full control of the business books without exposing IT user/role administration settings.

---

## Chapter 5: Chart of Accounts, Sub-Accounts, Tags & Opening Balances

Open the **Chart of Accounts** tab to see all five buckets organized by code:
- **`1000–1999`** Assets (e.g., `1000 Cash`, `1100 Checking Account`, `1150 Accounts Receivable`)
- **`2000–2999`** Liabilities (e.g., `2000 Credit Card`, `2100 Accounts Payable`)
- **`3000–3999`** Equity (e.g., `3000 Owner's Equity`, `3200 Retained Earnings`)
- **`4000–4999`** Income (e.g., `4000 Sales / Income`)
- **`5000–5999`** Expenses (e.g., `5000 General Expenses`)

### 5.1 Adding Sub-Accounts (Hierarchical Categories)
Want to know whether **Buns**, **Meat Patties**, or **Packaging** costs the most?
1. Scroll to **Add Account** at the bottom of the Chart of Accounts tab.
2. Create a parent expense account like `5100 Food & Supplies` (`Operating Expense` or `COGS`).
3. Create child accounts under it by choosing `5100 Food & Supplies` as the **Parent Account**:
   - `5101 Buns & Bakery`
   - `5102 Meat & Produce`
   - `5103 Drinks & Cups`
4. Entry automatically rolls child balances up into the parent without ever double-counting your totals!

### 5.2 Contra Accounts & Cash-Flow Buckets
When adding or editing an account, you'll see three important accounting attributes:
- **Subtype:** Tells the financial statements where the account belongs (e.g., `Current Asset`, `PP&E`, `COGS`, `Operating Expense`).
- **Contra Account:** Check this for accounts that *reduce* a normal bucket — like `Accumulated Depreciation` (reduces Equipment), `Sales Returns` (reduces Sales), or `Owner Draws` (reduces Equity).
- **Cash-Flow Bucket:** `Cash`, `Operating`, `Investing`, or `Financing` — powers the automatic Cash Flow Statement in Chapter 8.

### 5.3 Cost Centers / Tags
Click **Manage Tags** (or assign a tag on any transaction line) to slice your profit by location or channel — for example: `Saturday Market` vs. `School Events` vs. `Online Pre-Orders`. Later, you can filter your Income Statement by tag to see which event actually makes the most money!

### 5.4 Setting Opening Balances (Inline)
If your business already had cash or equipment before you started using Entry:
1. On **Chart of Accounts**, click **`Opening Balances`** in the segmented toggle at the top of the card.
2. Choose your start date (e.g., `1 July`) and enter your starting balances (for example, `AUD 500.00` in `1100 Checking Account`).
3. Watch the **Auto-Offset Preview**: Entry automatically balances your starting balances against **`3900 Opening Balance Equity`** so your books stay 100% balanced from second one.
4. Click **Save Opening Balances**.

### 5.5 Archiving vs. Deleting Accounts
- If an account has **never** been used, you can delete it.
- Once an account has posted transactions, Entry protects your history by letting you **Archive** it instead — it disappears from everyday dropdowns while keeping past financial reports intact.

---

## Chapter 6: Recording Everyday Transactions

Open the **Transactions** tab. The top segmented control gives you six clean inline modes:
`Expense` · `Income` · `Transfer` · `Journal` · `Adjusting` · `Recurring`

### 6.1 Everyday Modes (Expense, Income, Transfer)
- **Expense:** Pick the **Expense Account (Debit — Destination)** and **Paid From (Credit — Source)**, enter the date, amount, merchant, and description.
- **Income:** Pick the **Deposited Into (Debit — Destination)** account and **Income Account (Credit — Source)**.
- **Transfer:** Move money between two accounts (e.g., `1000 Cash` → `1100 Checking Account` when you bank Saturday's till takings, or `1100 Checking` → `2000 Credit Card` when paying off a card).

> **Always Check the Live Double-Entry Preview!**
> At the bottom of the form, Entry previews the exact **Debit** and **Credit** lines before you click Save. Reading that 2-line preview every time is the fastest way to build rock-solid accounting instincts.

### 6.2 Multi-Line Custom Journal Entries (`Journal` Mode)
Use **Journal** mode whenever a transaction splits across more than two accounts — for example, banking `AUD 500` where `AUD 350` was Burger Sales and `AUD 150` was Shake Sales (`Dr Checking 500 / Cr Burger Sales 350 / Cr Shake Sales 150`). Entry won't let you post until `Total Debits === Total Credits`.

### 6.3 Itemized Receipts & Local Receipt OCR
Bought a mixed trolley at the supermarket (`AUD 40` buns, `AUD 55` beef mince, `AUD 15` napkins)?
1. Check **`Itemize receipt`** on the Expense form.
2. Click **`Scan Receipt (OCR)`** and select a photo (`.jpg`, `.png`, `.webp`) or `.pdf` of the receipt. Entry runs **100% local OCR** on your computer — extracting the merchant, date, receipt number, and line items, and even remembering which sub-account you picked last time!
3. Click **`+ Attach Receipt`** to store the original image/PDF safely alongside the journal entry (`data/attachments/`) for audit and tax time.

---

## Chapter 7: Journal Ledger, Account Drill-Down & Fixing Mistakes

### 7.1 Inspecting Your History
- **Journal Ledger tab:** View every entry chronologically, filter by **Search text**, **Account**, **Entry Type** (`Standard`, `Adjusting`, `Reversal`, `Opening`, `Closing`), **Tag**, or **Date Range**, and click the paperclip icon to view attached receipts.
- **Account Drill-Down:** On **Chart of Accounts**, click any account name (e.g., `1100 Checking Account`) to open its chronological register showing every debit, credit, counterparty, and running balance.

### 7.2 Fixing a Mistake (Void / Reverse)
Made a typo on a posted transaction?
1. Find the entry in **Journal Ledger** and click **Void**.
2. Enter a brief reason (e.g., *"Entered $120 instead of $210"*) and confirm.
3. Entry posts an equal-and-opposite **Reversal** entry and marks the original as **Voided**.
4. Now re-enter the corrected transaction cleanly.

---

### Try It in Entry (Chapter 4–7 Lab)
1. Create a new system called `Sam's Burger Van` (`AUD`, `1 July – 30 June`).
2. Set an Opening Balance of **`AUD 500.00`** in `1100 Checking Account` on `1 July`.
3. Record an **Expense** of **`AUD 120.00`** paid from `1100 Checking Account` to `5000 General Expenses` (*"Market buns & beef"*).
4. Record **Income** of **`AUD 250.00`** deposited into `1000 Cash` from `4000 Sales / Income` (*"Saturday burger sales"*).
5. Check your top KPI cards:
   - **Assets:** `AUD 630.00` (`500 - 120 + 250`)
   - **Liabilities:** `AUD 0.00`
   - **Equity:** `AUD 500.00`
   - **Net Income:** `AUD 130.00` (`250 - 120`)
   - Notice: `Assets (630) == Liabilities (0) + Equity (500) + Net Income (130)`!

---

**Previous:** [← Part I: Accountancy & Flows of Value](01-accountancy-and-flows-of-value.md) | **Next:** [Parts IV–V: Reports, Budgets & Month-End →](03-reports-budgets-and-month-end.md)
