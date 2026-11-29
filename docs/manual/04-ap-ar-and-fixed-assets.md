# Part VI: Growing the Business — Suppliers (AP), Customers (AR) & Fixed Assets

*(Chapters 13–15 — Moving beyond cash-only into real commercial operations.)*

---

## Chapter 13: Managing Suppliers — Accounts Payable (AP)

When you buy from wholesalers (bakery, butcher, packaging supplier), you rarely pay cash on the spot — they give you **14 or 30 days to pay** (`Net 14` / `Net 30`). That unpaid balance is **Accounts Payable (AP)** — a short-term Liability.

Open the **Payables (AP)** tab. It has five clean sub-tabs:

### 13.1 Vendors
Add each supplier with their **Payment Terms** (e.g., `14` days = `Net 14`, `30` days = `Net 30`), email, phone, and **ABN / Tax ID**.

### 13.2 Purchase Orders (Optional Pre-Bill Step)
Before placing a big order, create a **Purchase Order** (`PO-0001`). POs do not affect your accounting yet (no goods received, no money owed). Once the goods and invoice arrive, click **`Convert to Bill`** — Entry copies the lines into a Vendor Bill automatically.

### 13.3 Entering a Vendor Bill
When a supplier invoice arrives, enter it under **Bills & Pay Bills → + Enter Vendor Bill**:
- Entry auto-calculates the **Due Date** from the vendor's terms.
- Behind the scenes, Entry posts the value flow:

```mermaid
flowchart LR
    AP["SOURCE (Credit)\n2100 Accounts Payable\n(Owed to Bakery)"] -->|"AUD 350"| Exp["DESTINATION (Debit)\n5101 Buns & Bakery\n(Expense recognized today)"]
```

### 13.4 Paying Bills & The Check/Payment Register
When it's time to pay:
1. Check one or more open bills from the same vendor.
2. Leave the full amount or type a **partial payment** amount.
3. Choose the **Paid From (Cash/Bank)** account, payment method (`Bank Transfer`, `Check`, `Card`, `Cash`), and reference number, then click **`Pay Selected Bills`**.
4. Entry posts `Dr Accounts Payable / Cr Checking Account`, marks each bill `partial` or `paid`, and logs the payment in the **Payment Register**.

### 13.5 AP Aging Report
Click **AP Aging** to see every dollar you owe bucketed by overdue age: **`Current`**, **`1–30 Days`**, **`31–60 Days`**, **`61–90 Days`**, and **`90+ Days`**. Notice the green reconciliation check at the top proving `Total AP Aging === GL 2100 Accounts Payable`.

---

## Chapter 14: Managing Customers — Accounts Receivable (AR)

When a local school or football club hires Sam's Burger Van for a `AUD 1,500` catering job and asks for an invoice to pay next week, that unpaid balance is **Accounts Receivable (AR)** — a Current Asset (money owed *to* you!).

Open the **Receivables (AR)** tab:

### 14.1 Customers & Issuing Invoices
1. Add the customer under **Customers** with their payment terms (`Net 14`, `Net 30`, etc.).
2. Under **Invoices & Receive Payment → + Issue Customer Invoice**, enter the invoice lines and click **Issue Invoice**.
3. Entry auto-provisions `1150 Accounts Receivable` if needed, numbers the invoice (`INV-0001`), and posts:

```mermaid
flowchart LR
    Rev["SOURCE (Credit)\n4000 Catering Revenue\n(Earned today!)"] -->|"AUD 1,500"| AR["DESTINATION (Debit)\n1150 Accounts Receivable\n(Customer owes us)"]
```

### 14.2 Receiving Customer Payments
When the school transfers the money into your bank:
1. Check the open invoice(s) (supporting partial or multi-invoice payments).
2. Choose **Deposit Into (Cash/Bank)**, method, and reference, then click **`Receive Payment`**.
3. Entry posts `Dr Checking Account / Cr Accounts Receivable` and updates the invoice status to `partial` or `paid`.

### 14.3 Credit Memos
If you give a customer a `AUD 100` discount or refund for a missing tray of fries, issue a **Credit Memo** (`CM-0001`) under **Credit Memos** (optionally linked directly to their open invoice). Entry posts `Dr Sales Returns & Allowances / Cr Accounts Receivable` and reduces their balance due.

### 14.4 AR Aging, Bad Debt Allowance & Printable Customer Statements
- **AR Aging & Bad Debt:** Buckets unpaid customer invoices (`Current`, `1–30`, `31–60`, `61–90`, `90+`), proves `Total AR Aging === GL 1150 Accounts Receivable`, and calculates an **Estimated Allowance for Doubtful Accounts** (`1% / 3% / 10% / 25% / 50%`) with a one-click **`Post Allowance Adjustment`** button.
- **Customer Statement:** Pick any customer and date range, click **Generate** to see Opening Balance → chronological invoices/payments/credits → Running Balance → Closing Balance Due, and click **Print** to save or print a clean customer statement.

---

## Chapter 15: Fixed Assets, Depreciation & Prepaid/Deferred Schedules

Open **Operations → Fixed Assets & Schedules**.

### 15.1 Why Equipment Is an Asset (Not an Instant Expense)
Suppose you buy a `AUD 3,600` commercial flat-top grill that will last **3 years (36 months)** with a `AUD 0` salvage value.
- **Wrong way:** Expensing `AUD 3,600` all in July makes July look like a massive loss and the next 35 months look artificially profitable!
- **Right way (Depreciation):** Record the grill as a **Fixed Asset** (`1500 Kitchen Equipment`), then spread its cost evenly across its useful life: `AUD 3,600 ÷ 36 months = AUD 100/month`.

```mermaid
flowchart LR
    Accum["SOURCE (Credit)\n1590 Accumulated Depreciation\n(Contra-Asset: reduces Net Grill value)"] -->|"AUD 100/mo"| Depr["DESTINATION (Debit)\n5400 Depreciation Expense\n(Monthly wear-and-tear)"]
```

- **Important GAAP Rule — Land Is NEVER Depreciated:** Buildings and grills wear out; land does not. When registering Land in Entry, check **`Land (never depreciated under GAAP)`** — Entry locks its monthly depreciation to `AUD 0` automatically.
- **Posting Monthly Depreciation:** Pick the month (`YYYY-MM`) and click **`Post Monthly Depreciation`**. Entry posts balanced `adjusting` entries, caps cumulative depreciation strictly at `Cost − Salvage Value`, and is 100% idempotent if clicked twice.

### 15.2 Selling or Scrapping Equipment (Asset Disposal)
When you sell your old grill:
- `Book Value = Historical Cost − Accumulated Depreciation`
- `Gain or Loss = Sale Proceeds − Book Value`
- Click **`Dispose`** on the asset, enter the disposal date and sale proceeds, pick your Cash account and Gain/Loss account, check the live Gain/Loss preview, and click **Confirm Disposal**. Entry automatically clears the Asset and Accumulated Depreciation accounts, debits Cash received, and books the exact **Gain** or **Loss on Disposal**!

### 15.3 Prepaid Expense & Deferred Revenue Schedules
Switch to **Prepaid & Deferred Schedules**:
- **Prepaid Expense:** Paid `AUD 1,200` upfront for 12 months of food-truck insurance (`Dr Prepaid Insurance / Cr Checking`). Create a 12-month schedule and click **Post Monthly Amortization** each month to automatically post `Dr Insurance Expense AUD 100 / Cr Prepaid Insurance AUD 100`.
- **Deferred Revenue:** Collected `AUD 600` upfront for a 6-month weekly lunch subscription (`Dr Checking / Cr Deferred Revenue`). Each month's amortization automatically posts `Dr Deferred Revenue AUD 100 / Cr Sales Revenue AUD 100`.

---

### Try It in Entry (Chapter 13–15 Lab)
1. In **Payables (AP)**, add vendor `Local Bakery` (`Net 14`), enter a `AUD 140.00` bill, then check **AP Aging** and confirm it shows `✓ Reconciled to GL Accounts Payable (AUD 140.00)`.
2. In **Receivables (AR)**, add customer `Oakridge High School` (`Net 30`), issue a `AUD 500.00` invoice, receive a `AUD 200.00` partial payment, and generate a **Customer Statement** confirming `Closing Balance Due: AUD 300.00`.

---

**Previous:** [← Parts IV–V: Reports, Budgets & Month-End](03-reports-budgets-and-month-end.md) | **Next:** [Part VII: Year-End Close, Teams, Inventory & Payroll →](05-year-end-controls-inventory-and-payroll.md)
