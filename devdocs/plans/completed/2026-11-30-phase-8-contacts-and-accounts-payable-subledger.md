# Phase 8 Implementation: Contacts & Accounts Payable (AP) Sub-Ledger

- **Date:** 2026-11-30
- **Commit:** `60640ba` (`Implement Phase 8: contacts, purchase orders, vendor bills, payment register, and GL-reconciled AP aging`)
- **Scope:** Shared Contacts directory (`vendor | customer | both`), Purchase Orders, Vendor Bills, partial/multi-bill Payment & Check Register, and point-in-time **AP Aging** automatically synchronized and reconciled with the General Ledger (AccountingCoach Sections 2 & 10).

---

## 1. Overview

Phase 8 introduces a full **Accounts Payable (AP) Sub-Ledger** (`src/payables.js`) and shared `contacts` foundation (ready for Phase 9 AR). Entering a Vendor Bill automatically posts `Dr Expense/Asset / Cr Accounts Payable` with `contact_id` stamped on `journal_lines`, paying one or multiple bills automatically posts `Dr Accounts Payable / Cr Cash/Bank`, and the **AP Aging** report buckets unpaid vendor balances across `Current`, `1–30`, `31–60`, `61–90`, and `90+` days while verifying `Total AP Aging == GL Accounts Payable`.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensurePhase8ContactsAndAPSchema(db)`:

| Table / Change | Columns & Purpose |
| --- | --- |
| `contacts` | `id`, `ledger_id`, `contact_type` (`'vendor' \| 'customer' \| 'both'`), `name` (`UNIQUE (ledger_id, name)`), `email`, `phone`, `payment_terms_days` (`0..365`, e.g. `Net 15`, `Net 30`), `tax_id` (ABN/EIN), `address`, `notes`, `is_active`, `created_at` |
| `journal_lines.contact_id` | Nullable `INTEGER REFERENCES contacts(id) ON DELETE SET NULL` + index `idx_journal_lines_contact` for sub-ledger traceability |
| `purchase_orders` | `id`, `ledger_id`, `po_number` (auto-numbered `PO-0001`…), `vendor_id`, `po_date`, `expected_date`, `description`, `total_cents`, `lines_json`, `status` (`'draft' \| 'open' \| 'billed' \| 'cancelled'`), `converted_bill_id` |
| `bills` & `bill_lines` | `vendor_id`, `ap_account_id`, `bill_number`, `bill_date`, `due_date`, `total_cents`, `paid_cents`, `status` (`'open' \| 'partial' \| 'paid' \| 'void'`), `journal_entry_id`, `po_id`; per-line `account_id`, `description`, `amount_cents`, `department_id` |
| `bill_payments` & `bill_payment_allocations` | `vendor_id`, `payment_date`, `payment_account_id`, `payment_method` (`bank_transfer`, `check`, `card`, `cash`, `other`), `reference_number` (Check # / Ref), `total_cents`, `journal_entry_id`; per-bill allocation rows (`bill_id`, `amount_cents`) supporting partial & multi-bill payments |

---

## 3. Contacts & AP Engine (`src/payables.js`)

Exported via `createPayables(db, ledger)`:

- **Contacts (`listContacts`, `createContact`, `updateContact`, `deleteContact`)**: Case-insensitive unique names per ledger (`409` on duplicate), soft-archiving when a vendor already has bills or POs.
- **Purchase Orders (`createPurchaseOrder`, `convertPurchaseOrderToBill`, `cancelPurchaseOrder`)**: Optional pre-bill workflow; converting a PO atomically creates a Vendor Bill + GL journal entry and links `converted_bill_id`.
- **Vendor Bills (`createBill`, `voidBill`)**:
  - Defaults `apAccountId` to `2100 Accounts Payable` and auto-calculates `dueDate = billDate + vendor.paymentTermsDays` when omitted.
  - Posts balanced `standard` GL entry (`Dr Expense/Asset lines / Cr Accounts Payable`) and stamps `contact_id = vendorId` on `journal_lines`.
  - `voidBill` blocks voiding if payments are already applied (`409 Conflict`); otherwise voids the underlying GL entry and sets `status = 'void'`.
- **Bill Payments / Check Register (`payBills`, `listBillPayments`)**:
  - Supports paying one or multiple bills for the same vendor with partial or full amounts per bill, posting a single balanced `standard` GL entry (`Dr Accounts Payable / Cr Cash/Bank`) and updating each bill to `partial` or `paid`.
- **Point-in-Time AP Aging (`getApAging`)**:
  - Calculates each open/partial bill's balance as of `asOf` (subtracting only payment allocations dated `<= asOf`), buckets by `daysPastDue` (`Current`, `1–30`, `31–60`, `61–90`, `90+`), and reconciles `totals.totalCents` against `glApBalanceCents` (`reconcilesToGl`).

---

## 4. API Endpoints (`src/app.js`)

Added 14 RBAC-protected endpoints honoring `?ledgerId=`:

- `GET / POST /api/contacts`, `PATCH / DELETE /api/contacts/:id`
- `GET / POST /api/purchase-orders`, `POST /api/purchase-orders/:id/convert`, `POST /api/purchase-orders/:id/cancel`
- `GET / POST /api/bills` (`ap.bill_create` audit), `POST /api/bills/:id/void` (`ap.bill_void` audit)
- `GET / POST /api/bill-payments` (`ap.payment_create` audit)
- `GET /api/reports/ap-aging?asOf=YYYY-MM-DD`

---

## 5. Frontend UI (`public/index.html`, `public/payables.js`, `public/app.js`, `public/settings.js`)

- Added a top-level **`Payables (AP)`** tab (`#panel-payables`) with a 4-card KPI strip (`Total Payable`, `Open / Partial Bills`, `Open Purchase Orders`, `Active Vendors`) and 5 sub-tabs:
  1. **Bills & Pay Bills**: Multi-select Pay Bills checklist with partial/full pay inputs, payment method & Check/Ref bar, Void action, and `+ Enter Vendor Bill` form.
  2. **Vendors**: Vendor directory and `+ Add Vendor` form.
  3. **Purchase Orders**: PO table with one-click `Convert to Bill` / `Cancel` actions and `+ Create Purchase Order` form.
  4. **Payment Register**: Check & Bill Payment Register with allocated bills and linked GL entry IDs.
  5. **AP Aging**: As-Of date selector, live **GL Accounts Payable Reconciliation** check, and 5-bucket vendor aging table.
- Added Audit Trail badges in `public/settings.js` for `ap.bill_create`, `ap.bill_void`, and `ap.payment_create`.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 8 contacts, purchase orders, vendor bills, partial/multi-bill payments, and AP Aging reconciled to GL work end-to-end` — all **32/32** unit tests pass (`0` failures), verifying:
  - Vendor creation, `Net 30` terms calculation, and duplicate-name `409` guard.
  - Purchase Order → Bill conversion, balanced GL posting, and `journal_lines.contact_id` stamping.
  - Multi-bill partial + full check payment (`CHK-1001`) and `409` block on voiding partially paid bills.
  - Voiding an unpaid bill reversing its GL entry.
  - All 5 AP Aging buckets (`Current`, `1–30`, `31–60`, `61–90`, `90+`) reconciling exactly (`$1,600.00 == $1,600.00`, `reconcilesToGl: true`) to GL `2100 Accounts Payable`.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified the **Payables (AP)** tab, KPI strip, and all 5 sub-tabs (including live `✓ Reconciled to GL Accounts Payable`) with zero failed network requests.
