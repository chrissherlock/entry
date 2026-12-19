# Module Specification: `Entry.Payables` (`entry.payables`)

> **Document Level:** Level 4 (Canonical Module Specification)
 > **Canonical Producer / Ownership Key:** `entry.books.ap` (`entry.payables` is a compatibility alias)
> **Codebase Path:** `apps/payables/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Procure-to-Pay (P2P) lifecycle — supplier master records, Purchase Orders (POs), Goods Received Notes (GRNs), supplier invoices with automated **3-Way Match** (`PO ↔ Receipt ↔ Invoice`), and 4-eyes AP payment batch approval.
- **Financial Authority Boundary:** Posts matched bills and approved payment runs to `Entry.Books` via `payables_events_outbox` → `POST /api/v1/ledger-events`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/payables/<slug>.db`
- **Tables:** `payables_suppliers`, `payables_purchase_orders`, `payables_receipts`, `payables_invoices`, `payables_payment_batches`, `payables_events_outbox`.

---

## 3. REST API Surface (`/payables/api/v1/*`)
- **Health:** `GET /health`
- **P2P Lifecycle:** `POST /api/v1/suppliers`, `POST /api/v1/purchase-orders`, `POST /api/v1/receipts`, `POST /api/v1/invoices`, `POST /api/v1/payment-batches`, `POST /api/v1/payment-batches/:id/approve`.
- **Outbox Dispatch:** `POST /api/v1/outbox/dispatch`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | GST Variant (`gstRegistered = true`) |
| :--- | :---: | :--- | :--- | :--- |
| `payables.bill_posted` | `*` | `5100` Operating Expenses | `2000` Accounts Payable | `TAX_INCLUSIVE` 10% → `2110` GST Paid |
| `payables.bill_paid` | `*` | `2000` Accounts Payable | `1000` Cash at Bank | — |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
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
