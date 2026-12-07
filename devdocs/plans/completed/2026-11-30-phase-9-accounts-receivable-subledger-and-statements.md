# Phase 9 Implementation: Accounts Receivable (AR) Sub-Ledger & Customer Statements

- **Date:** 2026-11-30
- **Commit:** `390e3cc` (`Implement Phase 9: customer invoices, payments, credit memos, AR aging with bad debt allowance, and customer statements`)
- **Scope:** Customer Invoices, partial/multi-invoice Customer Payments, Credit Memos, GL-reconciled **AR Aging & Bad Debt Allowance** estimation, and printable **Customer Statements** from the prioritized accountancy roadmap (AccountingCoach Sections 2 & 10).

---

## 1. Overview

Phase 9 builds the **Accounts Receivable (AR) Sub-Ledger** (`src/receivables.js`) on top of the shared `contacts` directory introduced in Phase 8. Issuing an invoice auto-provisions `1150 Accounts Receivable` if absent and posts `Dr Accounts Receivable / Cr Revenue`; receiving payments posts `Dr Cash/Bank / Cr Accounts Receivable`; issuing credit memos posts `Dr Sales Returns & Allowances / Cr Accounts Receivable`; and AR Aging reconciles open receivables directly against GL `Accounts Receivable` while estimating Bad Debt Allowance by aging bucket.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensurePhase9ReceivablesSchema(db)`:

| Table | Columns & Purpose |
| --- | --- |
| `invoices` & `invoice_lines` | `customer_id`, `ar_account_id`, `invoice_number` (`INV-0001`…), `invoice_date`, `due_date`, `description`, `total_cents`, `paid_cents`, `credited_cents`, `status` (`'open' \| 'partial' \| 'paid' \| 'void'`), `journal_entry_id`; per-line `account_id`, `description`, `amount_cents`, `department_id` |
| `invoice_payments` & `invoice_payment_allocations` | `customer_id`, `payment_date`, `deposit_account_id`, `payment_method`, `reference_number`, `total_cents`, `notes`, `journal_entry_id`; per-invoice allocation rows (`invoice_id`, `amount_cents`) supporting partial & multi-invoice receipts |
| `credit_memos` | `customer_id`, optional `invoice_id`, `ar_account_id`, `returns_account_id`, `memo_number` (`CM-0001`…), `memo_date`, `reason`, `amount_cents`, `journal_entry_id` |

Also updated `payables.deleteContact` to soft-archive contacts referenced by `invoices` or `credit_memos`.

---

## 3. Receivables Engine (`src/receivables.js`)

Exported via `createReceivables(db, ledger, payables)`:

- **Customer Invoices (`createInvoice`, `voidInvoice`)**: Auto-provisions `1150 Accounts Receivable` if absent, computes `dueDate = invoiceDate + customer.paymentTermsDays`, posts `Dr AR / Cr Revenue`, stamps `contact_id = customerId` on `journal_lines`, and blocks voiding if payments or credit memos are applied (`409 Conflict`).
- **Customer Payments (`receivePayment`)**: Supports partial or full payment across one or multiple open/partial invoices for the same customer, posting a single balanced `Dr Cash/Bank / Cr AR` entry and transitioning invoice statuses (`partial` / `paid`).
- **Credit Memos (`createCreditMemo`)**: Posts `Dr Sales Returns & Allowances (or Revenue) / Cr AR`; when linked to an open invoice, increments `credited_cents` and updates status cleanly.
- **Point-in-Time AR Aging & Bad Debt Allowance (`getArAging`, `postBadDebtAdjustment`)**:
  - Computes point-in-time invoice balances as of `asOf` (subtracting payments and credit memos dated `<= asOf` plus unapplied customer credits), buckets into `Current`, `1–30`, `31–60`, `61–90`, `90+`, and reconciles against GL `Accounts Receivable` (`reconcilesToGl`).
  - Estimates Allowance for Doubtful Accounts using bucket rates (`1% / 3% / 10% / 25% / 50%`); `postBadDebtAdjustment` reads the current Allowance balance and posts the exact adjusting entry (`Dr Bad Debt Expense / Cr Allowance for Doubtful Accounts`) for the delta (no-op when already at target).
- **Customer Statements (`getCustomerStatement`)**: Computes `openingBalanceCents`, chronological activity (`invoice`, `payment`, `credit_memo`) with running balance, `totalChargesCents`, `totalCreditsCents`, `closingBalanceCents`, and open invoices list.

---

## 4. API Endpoints (`src/app.js`)

Added 10 RBAC-protected endpoints honoring `?ledgerId=`:

- `GET / POST /api/invoices` (`ar.invoice_create` audit), `POST /api/invoices/:id/void` (`ar.invoice_void` audit)
- `GET / POST /api/invoice-payments` (`ar.payment_receive` audit)
- `GET / POST /api/credit-memos` (`ar.credit_memo` audit)
- `GET /api/reports/ar-aging?asOf=YYYY-MM-DD`
- `POST /api/reports/ar-aging/bad-debt-adjustment` (`ar.bad_debt_adjust` audit)
- `GET /api/customers/:id/statement?startDate=...&endDate=...`

---

## 5. Frontend UI (`public/index.html`, `public/receivables.js`, `public/app.js`, `public/settings.js`)

- Added top-level **`Receivables (AR)`** tab (`#panel-receivables`) with KPIs (`Total Receivable`, `Open / Partial Invoices`, `Credit Memos`, `Active Customers`) and 5 sub-tabs:
  1. **Invoices & Receive Payment**: Multi-select Receive Payment checklist bar, Void action, and `+ Issue Customer Invoice` form.
  2. **Customers**: Customer directory and `+ Add Customer` form.
  3. **Credit Memos**: Credit memo register and `+ Issue Credit Memo` form with dynamic per-customer open invoice selector.
  4. **AR Aging & Bad Debt**: As-Of date selector, live **GL Accounts Receivable Reconciliation** banner, 5-bucket customer aging table, and **Bad Debt Allowance Estimation Helper** with one-click `Post Allowance Adjustment`.
  5. **Customer Statement**: Customer + date-range picker with `Generate` and `Print` (`window.print()`) statement preview.
- Added Audit Trail badges in `public/settings.js` for `ar.invoice_create`, `ar.invoice_void`, `ar.payment_receive`, `ar.credit_memo`, and `ar.bad_debt_adjust`.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 9 customer invoices, payments, credit memos, AR aging reconciled to GL, bad debt allowance, and customer statements work end-to-end` — all **33/33** unit tests pass (`0` failures), verifying auto-provisioned `1150 AR`, partial payment, credit memo application & void guard, exact AR Aging GL reconciliation (`$2,000.00 == $2,000.00`), Bad Debt Allowance delta calculation (`$510.00` then `$0.00` idempotent), and Customer Statement running balances.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified the **Receivables (AR)** tab, KPIs, and all 5 sub-tabs (including live `✓ Reconciled to GL Accounts Receivable` and Bad Debt Allowance Helper) with zero console errors and zero failed network requests.
