# Entry.Payables (`entry.payables`) — Module Specification

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.books.ap
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 3 / Layer 3 (Payables & Procurement — Implemented in `apps/payables/*`)
> **Linked Issues:** #27, #68

> **Architectural Scope & Authority Boundary:** This specification defines **`entry.payables`** (`Entry.Payables`) for **Entry.ERP**, synthesized from Christine H. Doxey’s *The New Accounts Payable Toolkit* (2021), Mary S. Schaeffer’s *Essentials of Accounts Payable* (2002) and *Accounts Payable Best Practices* (2004), and Fred Sollish & John Semanik’s *The Procurement and Supply Manager’s Desk Reference* (2nd ed., 2012).
>
> **`Entry.Books` (`erp.books`)** remains the sole authoritative General Ledger—owning Chart of Accounts, Posting Rules Engine mappings, immutable double-entry postings, period locks, control-account enforcement (`owner_module_key = 'entry.payables'`), and financial statements. **`Entry.Treasury` (`entry.treasury`)** owns bank/card account masters, bank-feed/statement ingestion, value-dated cleared balances, payment-file execution/release, and bank-to-book reconciliation. **`Entry.Loan`** and **`Entry.Lease`** own debt amortization/interest audits and ROU/lease schedules, while **`Entry.Inventory`**, **`Entry.Assets`**, and **`Entry.Tax`** consume/provide stock receipts, capital asset capitalization, and tax/regulatory classification.

---

## 1. Core Principles & Dual-Profile Scope

* **Single Supplier Master & Strict Controls:** Maintain a single authoritative supplier master per book—eliminating duplicate supplier records, enforcing standardized naming conventions (no leading articles like `The` unless part of a fixed standard, consistent treatment of corporate suffixes and `Mc`/`Mac`, no raw SSN/TIN strings used as vendor numbers, and consolidated remit-to addresses), and restricting master-file setup/edits from payment approval and bank reconciliation.
* **Up-Front Controls Over Back-End Fire-Fighting:** Route invoices centrally, validate tax/compliance data before first payment, enforce Delegation of Authority (DoA) and Segregation of Duties (SoD), resolve three-way/two-way/four-way match tolerances cleanly, and minimize off-cycle/rush payments and unlogged invoice copies.
* **Event-Driven Subledger Handoff:** Emit idempotent events from `payables_events_outbox` (`Idempotency-Key` and `X-Request-Id` with `moduleKey: 'entry.payables'`) to `Entry.Books` upon bill/credit posting, accrual/reversal, and settlement handoff—never mutating GL balances directly.
* **Dual-Profile UX (`BUSINESS` vs. `PERSONAL`):**
  * **`BUSINESS` profile:** Full Procure-to-Pay (P2P) and Source-to-Settle lifecycle—requisitions, RFx/quotes, contracts/SLAs, purchase orders (standard, blanket, service/SOW), receiving & inspection, 2/3/4-way matching, ERS/negative-assurance rules, e-invoicing/OCR capture, supplier portals, P-cards/T&E, short-pay/credit/debit memos, early-payment discount/DPO optimization, supplier master scrubbing, compliance/TIN/sanctions screening, and unclaimed-property (escheatment) tracking.
  * **`PERSONAL` profile:** Streamlined household bill & recurring obligation tracker—recurring utility/subscription/rates bills, receipt/invoice capture, due-date reminders, personal credit/debit card statement categorization, and linked `Entry.Books` / `Entry.Treasury` recording.

---

## 2. End-to-End Functional Capabilities

### 2.1 Supplier Master & Lifecycle Management
* **Supplier Qualification, Sourcing & Contracting:** Support supplier profiles, capability/scorecard evaluations, RFx/quote references, contract types (fixed-price, unit-price, time-and-materials, cost-reimbursable, blanket/standing agreements), and SLA/renewal tracking.
* **Pre-Payment Validation & Compliance Screening:** Require tax/business identifiers and applicable tax forms before releasing first payment; support periodic sanctions/watch-list screening (e.g., OFAC, BIS, OIG, SAM, FCPA where applicable), insurance certificate expiry tracking, and bank-account validation.
* **Deduplication, Employee Cross-Check & Dormancy Cleanup:** Run name, address, phone, and tax-ID duplicate checks on creation; cross-check supplier addresses/bank details against employee records to flag potential conflicts/fraud; and flag or block inactive suppliers (e.g., 12–18+ months without activity, while preserving open PO/audit history).
* **One-Time / Miscellaneous Payee Controls:** Isolate occasional/one-time payees under strict dollar/count caps and tax-reporting rules rather than polluting active supplier records.

### 2.2 Requisitions, Purchase Orders & Receiving Integration
* **Requisitions & DoA Routing:** Capture item/service requirements, GL/cost-center coding, required delivery dates, and estimated amounts; route via role/grade DoA rules and block PO splitting designed to evade approval limits.
* **Purchase Order Types & Revisions:** Support standard POs, blanket POs (with not-to-exceed caps, periodic limits, and expiration dates), and service/SOW orders; require formal revision approval when price or quantity increases exceed authority.
* **Goods & Service Receipt Matching:** Record physical goods receipts (with damage/shortage/return/rejection notes) or service completion sign-offs, feeding `Entry.Inventory` / `Entry.Assets` and clearing goods-received/invoice-received accruals.

### 2.3 Invoice Ingestion, Coding Standards & Matching Engine
* **Multi-Channel Capture & Normalization:** Ingest structured electronic invoices (EDI/XML/e-invoicing/PO-flip), supplier portal submissions, and scanned/OCR/PDF invoices with confidence scoring and attachment retention.
* **Deterministic Invoice-Number & Coding Rules:** Enforce consistent invoice-number normalization (stripping extraneous spaces, punctuation, leading zeros, or `INV` prefixes per policy), generate deterministic synthetic identifiers for unnumbered recurring bills/statements (e.g., account/reference + period suffix rather than bare dates or sensitive IDs), and preserve clear audit trails.
* **2-Way, 3-Way, 4-Way & ERS Matching:** Match invoice lines against PO and receipt/inspection records within configurable price, quantity, and dollar tolerances; support **Evaluated Receipt Settlement (ERS)** and **negative-assurance / assumed-receipt** thresholds for qualifying low-value or recurring items while routing exceptions to buyers/approvers.

### 2.4 Duplicate Prevention, Copies, Statements & Short-Pays
* **Multi-Layer Duplicate Detection:** Check exact and normalized/fuzzy combinations of supplier, invoice number, invoice/due date, and amount across active and related supplier records, and enforce elevated approvals plus file/payment searches before paying from copies, faxes, or aged invoices.
* **Statement Reconciliation & Open Credits:** Reconcile supplier statements to spot missing invoices or unapplied credits—never paying off a statement unless explicitly configured as a summary-billing/statement-pay arrangement, and preventing accidental "payment" of open vendor credits.
* **Short-Pays, Debit Memos & Credit Memos:** Record structured reason codes for short payments (early-pay discount, return/damaged goods, short shipment, pricing/freight/tax adjustment), link vendor credit memos or internal debit memos, and pass remittance explanations to `Entry.Treasury`.

### 2.5 Payment Scheduling, Discounts, P-Cards/T&E & Compliance
* **Due-Date Optimization & Trade Discount Calculator:** Schedule payments to meet due dates without premature cash drain; compute annualized effective interest/return rates on early-payment terms (such as $2/10\text{ net }30$) against borrowing/investment rates and enforce discount cut-off dates.
* **Payment Batch Handoff & Rush/Emergency Controls:** Generate approved payment proposals (electronic/ACH/ABA/wire/cheque) for `Entry.Treasury` execution, and require senior escalation, logged justification, and duplicate checks for off-cycle/rush payments.
* **P-Card & T&E Expense Integration:** Support cardholder limits, merchant/category controls, statement reconciliation (Level 1/2/3 data where available), employee reimbursement workflows, unused-ticket tracking, and policy-exception flagging.
* **Tax, Contractor Reporting & Unclaimed Property (Escheatment):** Tag tax treatment (e.g., GST/VAT/sales & use tax, deductible vs. non-deductible items) for `Entry.Tax`, track contractor/payee reporting eligibility, and monitor stale/uncashed payment items and dormancy timelines for escheatment compliance.

---

## 3. Roles, Segregation of Duties & Governance Modes

`entry.payables` enforces role-based access and SoD aligned with `Entry.Core` governance modes (`MULTI_USER_SOD`, `SOLE_TRADER`, `PERSONAL_BOOK`):

| Role / Mode | Key Permissions & SoD Guardrails |
| :--- | :--- |
| **`PAYABLES_ADMIN`** | Configures AP policies, match tolerances, naming/numbering rules, DoA thresholds, card/T&E policies, and `Entry.Books` account/posting mappings; cannot initiate or approve payments alone. |
| **`SUPPLIER_MASTER_STEWARD`** | Creates and updates supplier records and tax/compliance statuses after independent approval; cannot approve invoices or execute payments. |
| **`BUYER` / `REQUISITIONER`** | Creates requisitions, RFx/quotes, and POs within authority; cannot approve own high-value POs or receive/pay invoices directly. |
| **`RECEIVER` / `INSPECTOR`** | Logs goods receipts, inspections, and returns; segregated from purchasing, invoice approval, and payment release. |
| **`AP_SPECIALIST` / `PROCESSOR`** | Captures/codes invoices, resolves match exceptions with buyers/approvers, and prepares payment runs; cannot add/edit bank/supplier master details or approve final payment batches. |
| **`AP_APPROVER` / `CONTROLLER`** | Approves invoices, exceptions, rush requests, and payment batches per DoA rules; reviews supplier master change reports and exception/duplicate logs. |
| **`PAYABLES_AUDITOR`** | Read-only access across suppliers, POs, receipts, bills, credits/debits, approvals, payment batches, and outbox audit trails. |
| **`SOLE_TRADER_OPERATOR`** | Full workflow access in `SOLE_TRADER` books with `self_attested = 1` audit entries, threshold warnings on high-value/rush payments, and periodic reconciliation checklists. |
| **`BOOK_OWNER` (`PERSONAL_BOOK`)** | Self-service bill tracking, recurring payments, receipt/statement capture, and card/reimbursement categorization in plain language. |

---

## 4. Relational Data Model (Integer Cents)

All monetary amounts are stored as **integer cents** (`*_cents`), quantities/tolerances as exact scaled integers or fixed decimals, and rates/discounts in **basis points** (`*_bps`).

| Table | Core Columns & Purpose |
| :--- | :--- |
| `payables_suppliers` | `id`, `book_id`, `supplier_code`, `legal_name`, `normalized_name`, `dba_name`, `entity_type`, `tax_id_ref`, `tax_form_status`, `compliance_status`, `risk_tier`, `default_currency`, `payment_terms_code`, `discount_bps`, `discount_days`, `net_days`, `preferred_rail`, `status` (`ACTIVE`, `ON_HOLD`, `PROBATION`, `INACTIVE`, `BLOCKED`), `last_activity_date`. |
| `payables_supplier_addresses` | `id`, `supplier_id`, `address_type` (`PRIMARY`, `BILL_TO`, `REMIT_TO`, `SHIP_TO`), `line1`, `line2`, `city`, `state_region`, `postal_code`, `country_code`, `is_primary`, `verified_at`. |
| `payables_contracts` | `id`, `book_id`, `supplier_id`, `contract_number`, `title`, `contract_type` (`FIXED_PRICE`, `UNIT_PRICE`, `TIME_AND_MATERIALS`, `COST_REIMBURSABLE`, `BLANKET`), `start_date`, `end_date`, `not_to_exceed_cents`, `sla_summary`, `status`. |
| `payables_purchase_orders` | `id`, `book_id`, `supplier_id`, `contract_id`, `po_number`, `order_type` (`STANDARD`, `BLANKET`, `SERVICE_SOW`), `order_date`, `expected_delivery_date`, `currency`, `subtotal_cents`, `tax_cents`, `total_cents`, `not_to_exceed_cents`, `status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `ISSUED`, `PARTIALLY_RECEIVED`, `CLOSED`, `CANCELLED`). |
| `payables_po_lines` | `id`, `purchase_order_id`, `line_number`, `item_ref`, `description`, `quantity_milliunits`, `unit_price_cents`, `tax_code`, `gl_account_id`, `cost_center_id`, `received_milliunits`, `billed_milliunits`, `status`. |
| `payables_receipts` | `id`, `book_id`, `purchase_order_id`, `supplier_id`, `receipt_number`, `receipt_type` (`GOODS_RECEIPT`, `SERVICE_SIGN_OFF`), `received_at`, `received_by`, `inspection_status` (`PASSED`, `PARTIAL_REJECT`, `HOLD`), `notes`. |
| `payables_invoices` | `id`, `book_id`, `supplier_id`, `purchase_order_id`, `invoice_number_raw`, `invoice_number_normalized`, `is_synthetic_number`, `source_type` (`MANUAL`, `OCR_SCAN`, `E_INVOICE`, `PORTAL`, `STATEMENT_SUMMARY`), `is_copy_or_resubmission`, `invoice_date`, `received_date`, `due_date`, `discount_due_date`, `currency`, `subtotal_cents`, `tax_cents`, `total_cents`, `discount_available_cents`, `paid_cents`, `credit_applied_cents`, `match_status` (`UNMATCHED`, `MATCHED`, `EXCEPTION_HOLD`, `WAIVED`), `approval_status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`), `posting_status` (`UNPOSTED`, `POSTED`, `REVERSED`), `journal_entry_id`. |
| `payables_invoice_lines` | `id`, `invoice_id`, `po_line_id`, `line_number`, `description`, `quantity_milliunits`, `unit_price_cents`, `line_total_cents`, `tax_code`, `gl_account_id`, `cost_center_id`, `variance_cents`. |
| `payables_adjustments` | `id`, `book_id`, `supplier_id`, `invoice_id`, `adjustment_type` (`CREDIT_MEMO`, `DEBIT_MEMO`, `SHORT_PAY_DEDUCTION`, `LATE_FEE_DISPUTE`, `ESCHEAT_TRANSFER`), `reference_number`, `reason_code`, `amount_cents`, `status`, `journal_entry_id`. |
| `payables_payment_batches` | `id`, `book_id`, `batch_number`, `payment_date`, `payment_rail` (`ACH_EFT`, `WIRE_RTGS`, `CHEQUE`, `PCARD_SETTLEMENT`, `REIMBURSEMENT`), `is_off_cycle_rush`, `rush_reason`, `currency`, `total_cents`, `status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `HANDED_TO_TREASURY`, `SETTLED`, `VOIDED`), `approved_by`, `treasury_batch_ref`. |
| `payables_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. |

---

## 5. Cross-Module Integration Contract

* **`Entry.Books` (`POST /api/v1/ledger-events`):** Emits idempotent events for approved vendor bill/invoice posting (`PAYABLES_INVOICE_POSTED`), credit/debit memos and short-pay adjustments (`PAYABLES_ADJUSTMENT_POSTED`), payment batch authorization/settlement handoff (`PAYABLES_PAYMENT_DISPATCHED`), period-end unbilled receipt/expense accruals (`PAYABLES_ACCRUAL_POSTED`), and linked reversals (`PAYABLES_DOCUMENT_REVERSED`), respecting open/locked fiscal periods.
* **`Entry.Treasury` (`entry.treasury`):** Passes approved payment batches, remittance details, and discount/due-date priorities to `Entry.Treasury` for bank rail execution and reconciliation; receives bank settlement confirmations, returned/dishonored payment alerts, and stale/uncashed disbursement statuses for follow-up and escheatment tracking.
* **`Entry.Inventory` & `Entry.Assets`:** Consumes goods-receipt and inspection outcomes for stock valuation/COGS and capital equipment additions, and surfaces unit-price/landed-cost variances for review.
* **`Entry.Tax`, `Entry.Loan` & `Entry.Lease`:** Supplies tax-coded purchase/expense lines and contractor/payee records to `Entry.Tax`, while reading scheduled debt/lease obligations so cash-outflow schedules stay aligned across subledgers.

---

## 6. Phased Implementation Plan & Acceptance Criteria

### Phase 1: Supplier Master, Invoice Capture, Matching & `Entry.Books` Posting
* Implement core schema (`payables_suppliers`, `payables_supplier_addresses`, `payables_purchase_orders`, `payables_receipts`, `payables_invoices`, `payables_invoice_lines`, `payables_adjustments`, `payables_events_outbox`) and RBAC/SoD controls.
* Build invoice normalization, duplicate-payment checks, 2-way/3-way/4-way matching with tolerances, short-pay/credit/debit memo workflows, and outbox posting to `Entry.Books`.

### Phase 2: Payment Batches, Early-Pay Discounts, `Entry.Treasury` Handoff & Personal Mode
* Implement `payables_payment_batches` with due-date/discount calculations, rush-payment escalation controls, and `Entry.Treasury` settlement handoff.
* Ship `PERSONAL` bill/recurring workflows, P-card/T&E expense coding, and AP aging/discount/exception reporting.

### Phase 3: Sourcing/Contracts, Master Scrubbing, Compliance & Escheatment
* Add `payables_contracts`, supplier deduplication/dormancy workflows, compliance screening hooks, and unclaimed-property aging/escheatment tracking.

### Acceptance Criteria
* **Ledger & Idempotency Integrity:** Every posted bill, credit/debit memo, reversal, and payment handoff produces balanced `Entry.Books` journals and deduplicates retries via `Idempotency-Key`.
* **Duplicate & Match Enforcement:** Duplicate invoice/supplier combinations, unapproved copy payments, and out-of-tolerance PO/receipt mismatches are blocked or held for explicit exception resolution.
* **SoD & Profile Separation:** Conflicting roles (such as supplier setup/edit vs. payment approval or bank reconciliation) are enforced in `MULTI_USER_SOD`, `SOLE_TRADER` logs self-attestations, and `PERSONAL` hides enterprise procurement/netting/pooling complexity.