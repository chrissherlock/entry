# Entry — User Manual & Practical Accountancy Training Guide

Welcome to **Entry**! This manual is designed to do two things at once:

1. **Teach you how business accountancy actually works from scratch** — no prior knowledge, no accounting jargon walls, and no dry textbook theory.
2. **Show you how to operate every feature of Entry** — from logging your first burger-van supply run to reconciling bank statements, running financial reports, managing suppliers and customers, and closing a financial year.

Throughout this guide, we follow one relatable Australian business story from Day 1 to 30 June: **Sam's Burger & Shake Van**, operating in **Australian Dollars (`AUD`)** on the **Australian Financial Year (`1 July – 30 June`)**. If you have ever worked a shift in a fast-food store — handling tills, counting stock, seeing delivery trucks drop off buns and patties, or getting paid a casual wage with tax and super — you already understand more about business than you think!

---

## The Big Picture: How Entry Maps to a Real Business

```mermaid
flowchart LR
    Daily["Transactions Tab\nEveryday money in & out,\nreceipts, adjusting & recurring"] --> GL["General Ledger\n(Journal Ledger &\nChart of Accounts)"]
    AP["Payables (AP) Tab\nSuppliers, POs, Bills,\nPayments & AP Aging"] --> GL
    AR["Receivables (AR) Tab\nCustomers, Invoices,\nReceipts & AR Aging"] --> GL
    Ops["Operations Tab\nMonthly Periods, Fixed Assets,\nInventory/COGS, Payroll & 4-Eyes"] --> GL
    GL --> Reports["Reports Tab\nIncome Statement, Balance Sheet,\nCash Flow, Equity, Trial Balance & Budgets"]
```

Every action you take in Entry flows into one single, balanced **General Ledger**, which automatically keeps your top dashboard (**Assets**, **Liabilities**, **Equity**, **Net Income**) and all your financial reports up to date in real time.

---

## Table of Contents

| Chapter File | What You Will Learn |
| --- | --- |
| [**1. Accountancy & Flows of Value**](01-accountancy-and-flows-of-value.md) | **Part I (Chapters 1–3):** Why businesses keep books, Profit vs. Cash, the 5 account buckets, the Accounting Equation, and **Double-Entry Bookkeeping as Flows of Value** (with visual pipe diagrams). |
| [**2. Getting Started & Daily Bookkeeping**](02-getting-started-and-daily-bookkeeping.md) | **Parts II–III (Chapters 4–7):** Touring Entry, your `Business Owner` role, creating a practice ledger, Chart of Accounts, sub-accounts, Tags/Cost Centers, Opening Balances, recording everyday transactions, Receipt OCR, Journal Ledger, and Voiding mistakes. |
| [**3. Reports, Budgets & Month-End Discipline**](03-reports-budgets-and-month-end.md) | **Parts IV–V (Chapters 8–12):** Reading the 4 Financial Statements & Trial Balance, 12-Month Budgets & Variance Analysis, Bank & Credit Card Reconciliation (+ CSV/OFX import), Recurring & Formula Templates, Adjusting Entries & Auto-Reversing Accruals, and Monthly Fiscal Periods. |
| [**4. Suppliers (AP), Customers (AR) & Fixed Assets**](04-ap-ar-and-fixed-assets.md) | **Part VI (Chapters 13–15):** Accounts Payable (Vendors, POs, Bills, Pay Bills, AP Aging), Accounts Receivable (Customers, Invoices, Payments, Credit Memos, AR Aging, Bad Debt, Customer Statements), Fixed Assets & Straight-Line Depreciation (never Land!), Disposals, and Prepaid/Deferred Schedules. |
| [**5. Year-End Close, Teams, Inventory & Payroll**](05-year-end-controls-inventory-and-payroll.md) | **Part VII (Chapters 16–18):** Running Year-End Close (`30 June`), Roles & Segregation of Duties, 4-Eyes Approvals, Perpetual Inventory & COGS (FIFO vs. Weighted-Average + Physical Count Shrinkage), and Payroll Register & CSV Import. |
| [**6. Appendices & Full-Year Practice Lab**](06-appendices-and-practice-lab.md) | **Appendices A–D:** Flow-of-Value Cheat Sheet (20 common events), Plain-English Glossary, a 12-Step Full-Year Capstone Lab in Entry, and macOS/Linux Startup & Backup Guide. |

---

## How to Use This Manual

- **Read Chapter 1 first**, even if you are eager to start clicking buttons. Once you see double-entry bookkeeping as *flows of value through pipes*, the entire rest of the software becomes obvious.
- **Create a practice system** in Entry (e.g., `Sam's Burger Van (Practice)` in **Settings → System → Bookkeeping Systems → + New System**) so you can complete the **"Try It in Entry"** labs at the end of each section without worrying about messing up real books.
- **Start simple:** You don't need every tab on Day 1. Begin with **Transactions**, **Chart of Accounts**, and **Reports** — then unlock **Payables**, **Receivables**, and **Operations** as your business grows.
