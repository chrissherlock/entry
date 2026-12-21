# Module Specification: `Entry.Treasury` (`entry.treasury`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.treasury` (`treasury`)
> **Codebase Path:** `apps/treasury/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Bank institutions, bank/offset/credit-card accounts, statement transaction ingestion, daily cleared balance snapshots (feeding `Entry.Loan` offset calculations), virtual sinking-fund buckets, outbound payment initiation/approval/release, bank-evidenced payment settlement, component-level provider remittance allocations and operational acknowledgements, and short-term cash flow forecasting.
- **Financial Authority Boundary:** Emits cleared cash movements to `Entry.Books` via `treasury_events_outbox` → `POST /api/v1/ledger-events`; never mutates `books.db` directly. Separately emits bank-evidenced provider remittance facts to the Leasing operational inbox via `treasury_remittance_outbox`; that operational delivery does not create another Books journal.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/treasury/<slug>.db`
- **Tables:** `treasury_institutions`, `treasury_accounts`, `treasury_transactions`, `treasury_daily_balances`, `treasury_virtual_buckets`, `treasury_payments`, `treasury_payment_allocations`, `treasury_payment_settlements`, `treasury_payment_reversals`, `treasury_events_outbox`, `treasury_remittance_outbox`, `treasury_remittance_outbox_replays`.

---

## 3. REST API Surface (`/treasury/api/v1/*`)
- **Health & Accounts:** `GET /health`, `GET/POST /api/v1/accounts`, `POST /api/v1/transactions`, `GET /api/v1/accounts/:id/daily-balances`.
- **Cash Management:** `POST /api/v1/buckets`, `POST /api/v1/payments`, `POST /api/v1/payments/:id/allocations`, `POST /api/v1/payments/:id/approve`, `POST /api/v1/payments/:id/release`, `POST /api/v1/payments/:id/settle-bank-evidence`, `POST /api/v1/remittance-allocations/:allocationId/reverse`, `POST /api/v1/forecast`.
- **Outbox & Reconciliation:** `POST /api/v1/outbox/dispatch` (Books cash posting), `GET/POST /api/v1/remittance-outbox`, `POST /api/v1/remittance-outbox/:id/replay` (signed operational Leasing delivery and audited dead-letter replay), `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `treasury.bank_receipt` | `*` | `1000` Cash at Bank | `4000` Operating Revenue | `NONE` |
| `treasury.bank_disbursement` | `*` | `5100` Operating Expenses | `1000` Cash at Bank | `NONE` |
| `treasury.bank_fee` | `*` | `5500` Bank & Finance Fees | `1000` Cash at Bank | `NONE` |

---


## 6. Bank-evidenced provider remittance boundary

Payment approval is a segregation-of-duties decision, not proof of payment. A payment must be explicitly released with an external bank payment reference. Its immutable component allocations must sum exactly to the payment amount and carry agreement/profile/deed, component, provider/beneficiary reference, invoice/source reference, effective date and source evidence.

A payment is eligible for provider remittance acknowledgement only after an imported bank statement line is matched to the exact Treasury payment transaction by source account, negative amount, currency, release reference and beneficiary/counterparty. The transaction must also have its distinct Books ledger-event and journal-entry acknowledgements persisted. The settlement transaction then records immutable bank evidence and creates one operational outbox event per allocation in the same Treasury transaction.

Partial remittances are separate payments and allocation identities; multiple allocations can be delivered against the same agreement/component/invoice. A bank line, transaction, payment settlement or allocation acknowledgement cannot be reused for a second payment identity. Leasing validates the agreement/profile/deed, provider name and deed financier reference before storing the immutable inbox acknowledgement. The financier reference is a distinct deed field (`novated_deeds.financier_reference`); it is not inferred from the payroll account reference or a legacy contract label.

A returned provider payment is a separate, reasoned reversal event backed by a separately imported and Books-posted bank receipt. Partial reversals are allowed only up to the unreversed amount. Corrections are represented by an explicit reversal followed by a new payment/allocation; original payment and acknowledgement evidence are never edited. Neither acknowledgement nor reversal mutates the Leasing packaging pool or emits a second Books journal. Delivery uses the shared outbox lease-token fencing, bounded retries, dead-letter recovery and exact Leasing inbox event-ID validation; the destination is resolved only from trusted server configuration or the local service origin. The Books and operational outboxes remain separate. The operational outbox stores its source event ID separately from the Leasing inbox acknowledgement ID, and manual dead-letter replay preserves both the original event ID and idempotency key while recording an append-only operator audit.

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Specialist Domain Roles (`treasury`):**
  - `cash_handler` (Receipts & Disbursements)
  - `bank_reconciler` (Statement Reconciliation Only)
- **Critical & High SoD Rules:**
  - `SOD-HIGH-01`: Payables Creator + Treasury Cash/Reconciliation
  - `SOD-HIGH-02`: Payroll Processor + Treasury Cash/Reconciliation
  - `SOD-HIGH-04`: Treasury Cash Handler + Bank Reconciler (intra-module lapping risk)
- **UI & Onboarding:** Mounted at `/treasury`; Discovery blocking anchor `primary_bank_balance` / `business_operating_bank`.
