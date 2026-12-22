# Module Specification: `Entry.Payables` (`entry.payables`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Producer / Ownership Key:** `entry.books.ap` (`entry.payables` is a compatibility alias)
> **Codebase Path:** `apps/payables/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Procure-to-Pay (P2P) lifecycle — supplier master records, Purchase Orders (POs), Goods Received Notes (GRNs), supplier invoices with automated **3-Way Match** (`PO ↔ Receipt ↔ Invoice`), and 4-eyes AP payment batch approval.
- **Financial Authority Boundary:** Payables supplies matched supplier invoice facts to Books via `payables_events_outbox` → `POST /api/v1/ledger-events`. Books owns the posting rule, AP control account and resulting journal. Payment batch preparation/approval is operational only; no supplier payment is dispatched to a bank or settled by this module yet.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/payables/<slug>.db`
- **Tables:** `payables_suppliers`, `payables_purchase_orders`, `payables_receipts`, `payables_invoices`, `payables_payment_batches`, `payables_payment_items`, `payables_payment_batch_events`, `payables_events_outbox`.
- **Payment allocation integrity:** Payment items are immutable invoice-linked allocations. A partial unique index prevents an invoice from having more than one active payment allocation. Batch totals are maintained from active item amounts by database triggers, not supplied by clients. Batch and invoice records retain ledger scope; payment item creation checks entity, ledger and currency.

---

## 3. REST API Surface (`/payables/api/v1/*`)
- **Health:** `GET /health`
- **P2P Lifecycle:** `POST /api/v1/suppliers`, `POST /api/v1/purchase-orders`, `POST /api/v1/receipts`, `POST /api/v1/invoices`.
- **Payment preparation:** `POST /api/v1/payment-batches`, `POST /api/v1/payment-batches/:id/items`, `GET /api/v1/payment-batches/:id/items`, `POST /api/v1/payment-batches/:id/submit`, `POST /api/v1/payment-batches/:id/approve`, `POST /api/v1/payment-batches/:id/void`.
- Invoice and payment-batch read/write APIs require an authorized ledger context; the API derives ledger identity from the authenticated request, not the client body.
- **Outbox Dispatch:** `POST /api/v1/outbox/dispatch`.

---

## 4. Payment Item Preparation & Approval (Initial Slice)

1. A batch is created in `DRAFT` with zero total.
2. An item may be added only for a supplier invoice that is `MATCHED`, `APPROVED` and `POSTED` in Books, with both the original Books inbox-event ID and journal ID retained.
3. The initial slice supports exactly one invoice item per batch and full outstanding balance only. Payables calculates the amount; the caller cannot submit an arbitrary amount. Partial payments and multi-invoice batches are not supported.
4. The active allocation is reserved transactionally. A unique active-invoice index and the database write transaction prevent concurrent batches from allocating the same invoice.
5. Batch total is derived from active item rows. A caller-supplied `totalCents` is rejected.
6. The preparer submits the batch for approval. A different actor must approve it. Approval revalidates the source invoice and allocation. A batch may be voided before Treasury hand-off, with a reason; voiding releases its allocation.
7. `APPROVED` means only that the internal payment instruction is approved. It does not mean handed to Treasury, accepted by a bank, settled, or journalled.

**Explicitly not implemented:** Treasury hand-off, provider/bank submission, external idempotency/status queries, bank acceptance/rejection/uncertain states, statement-backed settlement, AP payment journal, returns, fees, FX, partial payments, and multi-invoice netting. Those remain governed by ADR-0019 and issues #229/#132.

## 5. Trusted Outbox Events & Books Posting Contract



**Implementation status:** `PAYABLES_INVOICE_POSTED` is the current verified producer event. Books requires an explicit `entry.books.ap` posting rule; heuristic account fallback is forbidden. The initial aggregate invoice contract validates net subtotal, tax and gross total, with one configured tax rate and one input-tax asset per invoice. Mixed rates and line-level tax allocations remain unsupported. For current source-verified event names and journal derivation, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). The legacy Books `PAYABLES_PAYMENT_DISPATCHED` handler is not a payment producer or a settlement contract.

| Event Type | Current producer | Books-owned journal contract | Status |
| :--- | :--- | :--- | :--- |
| `PAYABLES_INVOICE_POSTED` | Payables, after invoice match | Configured rule: Dr expense/asset net; Dr input-tax asset when `TAX_EXCLUSIVE`; Cr AP-owned liability control gross. Books validates the configured rate and exact integer-cent tax. Account IDs are configured in Books; no fixed account codes or name-based fallback. | Implemented for one aggregate tax rate and one input-tax account per invoice. |
| `PAYABLES_PAYMENT_DISPATCHED` | No current Payables producer verified | Legacy Books handler describes Dr AP / Cr cash-bank, but it is not a Treasury hand-off or bank settlement contract. | Unsupported for production payment flow; do not emit or rely on it. |

---

## 6. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Specialist Domain Roles (`payables`):**
  - `ap_clerk` (Create Vendors & Enter Bills)
  - `ap_approver` (Approve Payment Runs & POs)
- **SoD Rules:**
  - `SOD-HIGH-01`: Payables Creator + Treasury Cash/Reconciliation
  - `SOD-HIGH-03`: Payables Operator + Books Control Override
  - `SOD-HIGH-05`: Payables Creator + Payables Approver (intra-module 4-eyes bypass)
  - `SOD-MED-01`: Stock Custodian + Payables Creator
  - `SOD-MED-03`: Projects Manager + Payables Approver
- **UI & Onboarding:** Mounted at `/payables`; supports post-cutover calibration at `/onboarding?module=payables`.
