# Entry.Receivables — Accounts Receivable Module & Implementation Plan

> **Status:** `Implemented — bounded exceptions deferred` (#1031 reconciled 2027-01-03)
> **Owner:** entry.receivables
> **Updated:** `2027-01-03`
> **Roadmap Stage:** [Wave 4 / Layer 4 — Receivables Satellite Module](2026-12-10-entry_erp_unified_roadmap.md)
> **Linked Issues:** [#165](https://github.com/chrissherlock/entry/issues/165), [#174](https://github.com/chrissherlock/entry/issues/174), [#184](https://github.com/chrissherlock/entry/issues/184), [#185](https://github.com/chrissherlock/entry/issues/185)
> **Related ADR:** [ADR-0013 — Line-Level Tax Classification for Receivables Posting](../../docs/adr/0013-line-level-tax-classification-for-receivables.md)

## 1. Executive Summary & Architectural Fit

### Current State

Entry.Books currently contains an in-core operational receivables slice (`src/models/operations/receivables.js` and `src/controllers/receivables.js`), while peer operational domains (`payables`, `assets`, `payroll`, `stock`, `tax`, `treasury`, `loans`, `leasing`, `projects`, `investments`) have been promoted to isolated satellite ERP modules under `apps/<module>/` with dedicated per-tenant SQLite databases (`src/data/apps/<module>/<slug>.db`).

### Target State

Promote Accounts Receivable into a first-class, isolated satellite application—**Entry.Receivables** (`apps/receivables/`, mounted at `/receivables`, canonical module ID `entry.books.ar`, with `entry.receivables` retained as an alias)—that owns the operational **Order-to-Cash (O2C)** receivables lifecycle while posting authoritative double-entry accounting events to `Entry.Books` via `POST /api/v1/ledger-events`.

## Implementation status (2027-01-03 reconciliation)

The status below reconciles the original #169 closure evidence against current source and tests under #1031. PR merge and CI evidence do not constitute production deployment or production-tenant migration sign-off. Confirmed missing workflows (receipt/application reversals and reapplication, dunning delivery/escalation, statements, payment-plan execution/adjustment, management metrics and published Books metadata APIs) are now implemented and covered by `receivables-lifecycle-completion.test.js` and `receivables-books-metadata-api.test.js`. Projects→Receivables billing remains #1117, foreign-currency AR remains #126, external email/PDF provider transport remains an extension, and production migration cutover remains deferred.

Credit-limit enforcement for [#184](https://github.com/chrissherlock/entry/issues/184) was merged in [PR #193](https://github.com/chrissherlock/entry/pull/193): invoice commitment checks the configured customer and ancestor-group limits inside the tenant's `BEGIN IMMEDIATE` transaction. Exposure includes pending and disputed invoice balances; unapplied cash and unposted credits/applications/write-offs do not reduce it. The alpha policy is hard-stop only; warning/override workflows remain explicitly deferred. Durable operational actor attribution is being implemented in PR #194 against [#185](https://github.com/chrissherlock/entry/issues/185).

The initial satellite implementation is tracked by [Issue #165](https://github.com/chrissherlock/entry/issues/165) and merged [PR #166](https://github.com/chrissherlock/entry/pull/166). The line-level mixed-tax contract is tracked by [Issue #174](https://github.com/chrissherlock/entry/issues/174) and was implemented in [PR #175](https://github.com/chrissherlock/entry/pull/175), merged on 2026-12-19. GitHub Actions passed on the PR head before merge; the merged implementation includes end-to-end tests consuming Receivables invoice and credit-memo outbox events in Books, checking balanced journals and BAS tax-code buckets. The merge is implementation evidence, not production migration or deployment sign-off.

| Plan phase | Implementation status |
|---|---|
| 1. Satellite, customer/credit master, invoicing and Books posting | Satellite database, customer/credit, invoice and credit-memo services, outbox, Books handlers, RBAC/SoD and initial workbench are implemented. Books posting/reconciliation integration and tenant lifecycle/isolation verification are recorded as complete by #167 and #171. Line-level mixed-tax posting and BAS tax-code traceability were implemented and merged in PR #175; ADR-0013 records the accepted contract. |
| 2. Aging, cash application and reconciliation | IMPLEMENTED under #1031: aging, receipt capture, unapplied cash, exact-reference allocation, receipt/application reversal with compensating Books events, reapplication and control-balance tie-out verified. |
| 3. Deductions, disputes and collections | IMPLEMENTED under #1031: dispute/deduction records, resolution gates, collections queue, dunning schedules, reminders/escalation, delivery evidence and dispute communication evidence verified; v2 workbench exposes the communications view. |
| 4. Collections and reserves | IMPLEMENTED under #1031: payment-plan preparation/approval, installment payment/missed/default handling, independent adjustment, write-off approval, bad-debt provisions and ageing/DSO/BQI/CEI/collection metrics verified. |
| 5. Migration and deprecation | Guarded, idempotent migration tooling has passed alpha-stage synthetic, file-backed migration and backup/restore verification recorded under closed #168. This is not production migration evidence. Real-tenant cutover and legacy-route retirement remain deferred until production tenants exist and deployment-specific parity/sign-off is completed. |

**Verification issue status:**

- [#167](https://github.com/chrissherlock/entry/issues/167) — **Closed.** Books posting integration, configured control-account identity, historical movement calculations, failure/retry and tenant GL/subledger tie-out have automated verification.
- [#168](https://github.com/chrissherlock/entry/issues/168) — **Closed for alpha acceptance.** Representative synthetic file-backed migration, record/reference preservation, balance parity, idempotency and backup/restore were tested. This does not authorise production migration or legacy-route retirement.
- [#169](https://github.com/chrissherlock/entry/issues/169) — **Closed; closure claims reconciled under #1031.** The previously missing O2C workflows (reversals/reapplication, statements, delivered dunning, payment-plan installment execution and management metrics) are implemented and tested under #1031.
- [#170](https://github.com/chrissherlock/entry/issues/170) — **Closed.** Maker-checker approval for credit memos and write-offs is implemented and covered by regression tests.
- [#171](https://github.com/chrissherlock/entry/issues/171) — **Closed.** Tenant isolation, provisioning/deletion lifecycle, backup/restore, concurrent writes and tenant-specific reconciliation callback selection are covered by integration tests.

Issue [#165](https://github.com/chrissherlock/entry/issues/165) remains open because the full phased Order-to-Cash scope is not complete. The dedicated credit-memo composer was delivered in [PR #179](https://github.com/chrissherlock/entry/pull/179); the current UI remains intentionally narrower than the service/API foundation. Alpha test evidence must not be described as production readiness.

**Canonical identity note:** The existing module registry already reserves `entry.books.ar` as the immutable canonical ID and maps `entry.receivables` / `Entry.Receivables` to it. The satellite is therefore mounted at `/receivables` and uses `entry.books.ar` for trusted producer identity, while `entry.receivables` remains a supported alias. This avoids creating a second identity for the same control-account owner.

This plan synthesizes operational and accounting best practices from:

* **Steven M. Bragg**, *Accounting Best Practices (7th Ed.)* (Billing, Cash Management, Collections, Credit) and *The Interpretation of Financial Statements* (Receivables & Allowance Accounting)
* **John G. Salek**, *Accounts Receivable Management Best Practices* (Receivables Antecedents, Portfolio Strategy, Auto-Cash, Deductions/Disputes, Account Maintenance)
* **Mary S. Schaeffer**, *Essentials of Credit, Collections, and Accounts Receivable* (Credit Evaluation, DSO/BPDSO/CEI Metrics, Bad-Debt Reserves, Security Interests, Legal/Bankruptcy)

---

## 2. Domain Scope & Best-Practice Capabilities

### 2.1 Credit Controls & Risk Management

* **Customer Credit Master:** Legal entity name, tax ID, billing/shipping addresses, parent/child corporate hierarchy (to aggregate total group exposure and prevent blind spots across subsidiaries), payment terms, credit limit, risk rating/score, and mandatory **credit limit expiration/review date** (automated 60-day expiry alerts).
* **Standardized Credit Scoring:** Configurable rules-based scoring model combining external bureau ratings, financial ratios (quick ratio, debt-to-tangible-net-worth, cash burn rate), and internal payment history.
* **Hard Credit Holds with Tolerances:** System-enforced order/shipment holds triggered when a customer exceeds credit limit (e.g., $> 5\%$ over limit) or delinquency thresholds (e.g., $> \$1{,}000$ and $> 15\text{--}30$ days past due).
  * **Hold Computation Rule:** Include open receivables, pending orders, and custom inventory; **exclude** disputed invoices, late payment fees, and unearned prompt-payment discounts (unless historically collected $> 90\%$).
  * **Locked Access:** Only authorized credit roles can place or release a credit hold; all overrides require documented approval.
* **Risk Mitigation & Security Instruments:** Track deposits/CIA/COD terms, personal/intercorporate guarantees, Letters of Credit (standby/revolving/expiry tracking), security interests (PPSR/UCC-1 filings), and credit insurance coverage limits.

### 2.2 Billing & Invoicing Accuracy

* **Accuracy Over Speed:** Enforce pre-billing validation (required PO number, valid SKU/pricing, tax rate, bill-to contact, and layman-readable line descriptions).
* **Clear Payment Expectations:** Invoices must explicitly print the **calculated due date** (not just "Net 30"), bolded total due, early-payment discount amount and exact cutoff date, remittance/electronic payment details, and direct billing-dispute contact info.
* **Flexible Billing Modes:**
  * Electronic invoicing (email/PDF/XML) with delivery tracking.
  * Early billing of recurring/subscription invoices (with future accounting-period dating to prevent premature revenue recognition).
  * Option for summarized period invoices (high-volume/low-dollar) or separate per-line-item invoices (high-dollar, preventing one disputed line from holding up the entire invoice).
  * Unbilled receivables register (delivered goods/services not yet invoiced).
  * **Customer Satisfaction Assurance (CSA) Workflow:** Special pre-due-date confirmation checklist for large/strategic invoices.

### 2.3 Payment Processing & Auto-Cash

* **Same-Day Cash Application:** Support bank feeds, lockbox files, ACH/direct debit, EFT, and card receipts.
* **Auto-Cash Matching Engine:** Configurable matching rules:
  1. Exact single-invoice match (invoice number + amount).
  2. Multi-invoice combination match (bounded to due/overdue invoices).
  3. Parent/child payer matching (parent entity paying subsidiary invoices).
  4. Short-payment matching: clear the invoice and automatically open a linked **Deduction** item.
  5. Automatic small-balance write-off (configurable threshold, e.g., $\$25\text{--}\$250$, with retrospective audit sampling to catch repeat abusers).
* **Strict Remittance Compliance:** Never apply cash unilaterally against oldest invoices without customer remittance instructions; route unclear remittances to an **Unapplied / Unidentified Cash** queue reviewed daily.
* **Easy Reversal & Audit Trail:** Full support for reversing and reapplying misapplied payments with reason codes.

### 2.4 Deductions & Dispute Management

* **Standardized Reason Codes:** Short, controlled list (e.g., `PRICE_VAR`, `QTY_SHORT`, `DAMAGED`, `UNEARNED_DISC`, `PROMO_ALLOW`, `TAX_VAR`, `MISSING_POD`).
* **Automated Routing & SLAs:** Route each dispute/deduction to the originating owner (Pricing, Warehouse/Logistics, Sales, Marketing) with a fixed resolution SLA (e.g., 5–10 business days) and escalation timers.
* **Prioritization by Recovery Probability:** High-recovery-probability deductions (e.g., duplicate credit memo, unearned prompt-payment discount) use low write-off thresholds; low-recovery items (e.g., concealed shortages) use higher thresholds.
* **Unearned Discounts & Late Fees:** Automated calculation with configurable confidential grace periods (5–8 days). Book to a **suspense account** rather than revenue unless historical collection exceeds $90\%$.
* **Closed-Loop Resolution:** A dispute is not closed until cleared from the AR ledger via cash receipt, credit memo, or authorized write-off.

### 2.5 Portfolio Strategy & Collections Workbench

* **Aging by Due Date (Not Invoice Date):** Accurate aging buckets (`Current`, `1–30`, `31–60`, `61–90`, `91+` days past due) calculated from each invoice's actual due date.
* **Portfolio Segmentation & Collection Intensity Matrix:**
  * **Segment A (Cash Flow / Key Accounts):** Top \~10–20% of accounts representing \~80% of AR value. Proactive pre-due-date calls, dedicated account maintenance, face-to-face/reconciliation packs.
  * **Segment B (Midrange):** Balanced calling + automated reminders.
  * **Segment C (Bad-Debt Avoidance / Small Accounts):** Automated dunning letter/email series + automatic credit hold.
  * **Segment D (Credit Balances):** Administrative cleanup, refund, or offset (with unclaimed-property/escheat tracking).
* **Collection Execution Tools:**
  * Prioritized daily call queue (stratified by dollar value, broken promises, and customer time zone).
  * Account- and invoice-level collection notes, promise-to-pay dates, and automated diary follow-ups.
  * Periodic payment plans (with manager approval above threshold and automated installment reminders).
  * **Reconciliation & Recovery Packs:** One-click export of aged/cluttered items with supporting invoices/credit memos for accounts $> 90$ days past due.
  * **Customer Bankruptcy Action Plan Checklist:** Freeze shipments, halt AP offsets, demand reclamation, file Proof of Claim, and separate pre-petition vs. post-petition accounts.

### 2.6 Account Maintenance & Bad-Debt Accounting

* **Clutter Management:** Track and systematically clear non-whole-invoice items (short pays, unapplied cash, open credit memos, chargebacks, late fees) via automated matching and age-based purge policies.
* **Allowance for Doubtful Accounts (Accrual Method):**
  * Reject direct-write-off-only accounting.
  * Support **Risk-Class Forecasting** (assign historical loss % by customer risk tier) + **Line-by-Line Specific Reserves** (for top accounts and high-risk/bankrupt customers).
  * Separate **Trade Receivables** from **Other Receivables** (employee advances, tax refunds, insurance claims) for accurate balance sheet presentation.

---

## 3. Technical Architecture (Entry.ERP Satellite Pattern)

### 3.1 Directory & Module Structure

```text
apps/receivables/
├── app.js                     # Express router factory: createReceivablesApp(erpAppOpts)
├── db.js                      # Per-tenant SQLite opener: openReceivablesDatabase(dbPath)
├── models/
│   ├── credit.js              # Customer credit profiles, scoring, parent/child exposure, holds
│   ├── billing.js             # Invoices, credit/debit memos, recurring schedules, unbilled AR
│   ├── cash-app.js            # Receipts, auto-cash engine, unapplied cash, small-balance write-offs
│   ├── disputes.js            # Deductions, disputes, SLA routing, reason codes
│   ├── collections.js         # Segmentation, dunning timelines, call logs, promises, payment plans
│   ├── reserves.js            # Allowance for doubtful accounts, bad-debt write-offs, aging engine
│   └── enterprise.js          # Control-account balances & GL event emitter
├── controllers/               # Sub-routers mounted under /receivables/api/v1/*
└── public/                    # AR Workbench UI (Aging, Collections Queue, Cash App, Disputes)
```

### 3.2 Database & Multi-Tenant Isolation

* **Storage path:** `src/data/apps/receivables/<systemSlug>.db` (or `:memory:` when `erpInMemory` is true).
* **Core Tables:**
  * `ar_customers` (id, external_party_id, parent_customer_id, legal_name, tax_id, payment_terms_days, discount_pct, discount_days, credit_limit_cents, credit_score, risk_class, credit_review_due_date, credit_hold_flag, hold_reason, segment)
  * `ar_invoices` (id, ledger_id, customer_id, invoice_number, invoice_type \[`INVOICE`|`CREDIT_MEMO`|`DEBIT_MEMO`|`LATE_FEE`\], issue_date, due_date, discount_due_date, subtotal_cents, tax_cents, total_cents, balance_cents, status, po_number, is_disputed, gl_event_id)
  * `ar_invoice_lines` (id, invoice_id, sku, description, qty, unit_price_cents, tax_code, line_total_cents, revenue_account_code)
  * `ar_receipts` (id, ledger_id, customer_id, receipt_date, method \[`ACH`|`EFT`|`CHECK`|`CARD`|`WIRE`\], reference, total_cents, unapplied_cents, status, gl_event_id)
  * `ar_receipt_applications` (id, receipt_id, invoice_id, applied_cents, discount_taken_cents, write_off_cents, created_at, reversed_at)
  * `ar_disputes` (id, customer_id, invoice_id, receipt_id, dispute_type \[`DISPUTE`|`DEDUCTION`\], reason_code, amount_cents, assigned_dept, sla_due_date, status, resolution_type, resolved_at)
  * `ar_collection_activities` (id, customer_id, invoice_id, activity_type \[`CALL`|`EMAIL`|`DUNNING`|`VISIT`|`PROMISE`\], notes, promise_amount_cents, promise_date, next_action_date, actor_id)
  * `ar_payment_plans` & `ar_payment_plan_installments`
  * `ar_bad_debt_provisions` (period, risk_class, specific_customer_id, reserve_cents, gl_event_id)

### 3.3 Integration with `Entry.Books` & `src/app.js`

1. **Authoritative GL Posting:** Emit idempotent events to `POST /api/v1/ledger-events`:
   * `AR_INVOICE_POSTED`: Dr Accounts Receivable (Control) / Cr Revenue, Cr Sales Tax Payable
   * `AR_CREDIT_MEMO_POSTED`: Dr Sales Returns & Allowances, Dr Sales Tax Payable / Cr Accounts Receivable
   * `AR_CASH_APPLIED`: Dr Cash / Bank, Dr Sales Discounts (if earned) / Cr Accounts Receivable (or Cr Unapplied Cash)
   * `AR_BAD_DEBT_PROVISION`: Dr Bad Debt Expense / Cr Allowance for Doubtful Accounts
   * `AR_WRITE_OFF`: Dr Allowance for Doubtful Accounts / Cr Accounts Receivable
2. **Subledger Control Reconciliation:** Expose `getControlBalancesForSlug(slug, { asOfDate, ledgerId, moduleGuid })` and register `entry.receivables` in `fetchSubledgerBalances` inside `src/app.js` so `Entry.Books` can verify that the AR subledger total equals the GL Accounts Receivable control account.
3. **RBAC & Separation of Duties (SoD):**
   * Mount `/receivables` in `src/app.js` (and `SATELLITE_API_PREFIXES` for CSRF + rate limiting) guarded by `requireAppAccess('receivables', 'Entry.Receivables')`.
   * Add `receivables` domain roles to `src/models/erp/sod-conflict-matrix.js`:
     * `ar_billing_clerk` (create/issue invoices)
     * `ar_cash_applier` (post & apply cash receipts)
     * `credit_analyst` (set credit limits, manage credit holds)
     * `collections_specialist` (dunning, calls, payment plans)
     * `ar_approver` (approve credit memos, bad-debt write-offs, large payment plans)
   * **Enforced SoD Conflicts:**
     * `ar_cash_applier` **cannot** hold `ar_approver` (prevents lapping/hiding stolen cash via unauthorized credit memos or write-offs).
     * `credit_hold` flag changes restricted to `credit_analyst` / `ar_approver`.

---

### 3.4 Invoice tax classification and Books posting contract (Issue #174)

The AR invoice and credit-memo posting contract is governed by [ADR-0013](../../docs/adr/0013-line-level-tax-classification-for-receivables.md).

- Every invoice line must persist an explicit tax-code identifier before issue. No unclassified invoice lines are permitted. The Receivables invoice composer retrieves active sales tax codes from Books and supports mixed-tax multi-line entry.
- Receivables emits a non-empty line breakdown for every AR_INVOICE_POSTED and AR_CREDIT_MEMO_POSTED event. Each line includes an integer-cent amount and its tax code.
- Books validates each code against the active ledger configuration, including existence, active status and sales applicability. Books—not Receivables—derives the taxable subtotal from configured tax-code rates.
- Books verifies that the line amounts reconcile exactly to the event subtotal, validates the tax amount against the matched posting rule, posts balanced integer-cent journals split by tax-code identity, and stamps journal-line tax metadata used by BAS/tax-return reporting.
- Credit memo allocations identify original persisted invoice lines. Receivables inherits their tax codes, rejects unclassified source lines, and prevents cumulative credits above each original line's amount.
- No invoice-wide legacy event path or implicit fallback is supported. Alpha fixtures and callers must use the new explicit contract.
- Tax-code identities remain distinct even where rates are both zero (for example GST_FREE, INPUT_TAXED and BAS_EXCL).

**Issue #174 acceptance gate:** mixed taxable/GST-free invoice and partial credit-memo events must be consumed by Books end-to-end; assert correct tax and revenue split, exact AR gross, balanced journals, persisted tax-code metadata and BAS by-code totals, invalid/missing tax-code rejection, missing-breakdown rejection, and cumulative over-credit rejection. The event payload and examples are documented in [the Books API reference](../../docs/api/books-v1.md#receivables-tax-posting-contract).

## 4. Key Metrics & Analytics

All AR dashboards and reports will compute the following standard metrics:

* **Days Sales Outstanding (DSO):**

  $$
  \text{DSO} = \frac{\text{Average Accounts Receivable}}{\text{Annual Credit Sales} / 365}
  $$
* **Best Possible DSO (BPDSO):**

  $$
  \text{BPDSO} = \frac{\text{Current Receivables} \times \text{Days in Period}}{\text{Credit Sales in Period}}
  $$
* **Collection Effectiveness Index (CEI):**

  $$
  \text{CEI} = \frac{\text{Beginning AR} + (\text{Credit Sales} / N) - \text{Ending Total AR}}{\text{Beginning AR} + (\text{Credit Sales} / N) - \text{Ending Current AR}} \times 100
  $$
* **Billing Quality Index (BQI)** (Target: $< 3\%$):

  $$
  \text{BQI} = \frac{\text{Error-Based Credit Memos in Period}}{\text{Total Invoices Issued in Period}} \times 100
  $$
* **Bad Debt Percentage:**

  $$
  \text{Bad Debt \%} = \frac{\text{Bad Debt Write-Offs}}{\text{Credit Sales}} \times 100
  $$
* **Annualized Cost of Early-Payment Discount** (for evaluating terms such as $2/10\text{ net }30$):

  $$
  \text{Effective Rate} = \frac{\text{Discount \%}}{1 - \text{Discount \%}} \times \frac{360}{\text{Net Days} - \text{Discount Days}}
  $$
* **Operational Activity Plans (Weekly):**
  * **Collections:** Outbound calls vs. target, Promises to Pay ($\$$), Disputes identified/resolved, Cash collected vs. target, AR $> 90$ days.
  * **Cash Application:** Auto-Cash hit rate ($\%$), Unapplied cash backlog ($\$$ and age $> 15$ days), Reapply error count.
  * **Deductions/Disputes:** Days of Deductions Outstanding (DDO), average cycle time to clear, $\%$ of invalid deductions recovered in cash.

---

## 5. Phased Implementation Roadmap

### Phase 1: Satellite Scaffold, Credit Master & Invoicing (MVP)

* \[ \] Scaffold `apps/receivables/` (`app.js`, `db.js`, health endpoint `/receivables/health`) and wire into `src/app.js`, `/api/v1/erp/provision`, and `/api/v1/erp/diagnostics`.
* [x] Implement `ar_customers` (including parent/child hierarchy, credit limits, expiry dates, and hard credit-hold checks); concurrency-safe invoice credit-limit enforcement is being completed in PR #193.
* \[ \] Implement `ar_invoices` & `ar_invoice_lines` with pre-billing validation, explicit due-date calculation, credit memos, and `POST /api/v1/ledger-events` posting.
* \[ \] Add `receivables` module and SoD rules to `src/models/erp/sod-conflict-matrix.js`.

### Phase 2: Aging by Due Date, Cash Application & Control Reconciliation

* \[ \] Build due-date-based aging engine (`Current`, `1–30`, `31–60`, `61–90`, `91+`).
* \[ \] Implement `ar_receipts` & `ar_receipt_applications` with Auto-Cash matching rules, short-pay deduction spawning, small-balance write-off thresholds, and Unapplied Cash queue.
* \[ \] Implement `getControlBalancesForSlug` and connect to `Entry.Books` subledger reconciliation.

### Phase 3: Deductions, Disputes & Account Maintenance

* \[ \] Build `ar_disputes` workflow with standardized reason codes, department routing, SLA timers, and document attachments.
* \[ \] Add automated unearned-discount and late-fee assessment (with grace period and suspense-account posting).
* \[ \] Build Account Maintenance tools: clutter summary view, automated credit-memo-to-invoice matching, and aged credit-balance (unclaimed property) review report.

### Phase 4: Portfolio Strategy, Collections Workbench & Reserves

* \[ \] Implement Pareto concentration analysis and A/B/C/D portfolio segmentation.
* \[ \] Build Collections Workbench: prioritized call queue, collection notes, promise-to-pay diary, automated dunning notices, payment plans, and Reconciliation & Recovery pack generator.
* \[ \] Implement Allowance for Doubtful Accounts (risk-class + specific-reserve models) and bad-debt write-off approval workflow.
* \[ \] Build AR Analytics Dashboard (DSO, BPDSO, CEI, BQI, weekly Activity Plans).

### Phase 5: Legacy Core Migration & Deprecation

* \[ \] Provide migration script to move existing data from in-core `src/models/operations/receivables.js` into `apps/receivables`.
* \[ \] Apply `src/middleware/legacy-operational-deprecation.js` headers to legacy `/api/v1/receivables/*` routes pointing to `/receivables`.

---

## 6. Verification & Acceptance Criteria

* **Accounting Integrity:** Subledger open AR balance reconciles to the penny with the `Entry.Books` GL Accounts Receivable control account across invoices, credit memos, receipts, discounts, and write-offs.
* **Tenant Isolation:** Per-slug SQLite databases (`src/data/apps/receivables/<slug>.db`) with zero cross-tenant data leakage.
* **Security & SoD:** All `/receivables/api/v1/*` routes enforce CSRF, rate limits, `requireAppAccess`, and SoD rules (e.g., cash applier blocked from approving credit memos/write-offs; viewer role blocked from mutations).
* **Automated Test Suite:** Unit and integration tests covering credit holds, due-date aging, Auto-Cash matching/reversals, dispute SLAs, bad-debt reserves, DSO/CEI/BQI calculations, GL event idempotency, and the Issue #174 invoice/credit-memo line-level tax contract.
* **Documentation Gate:** Module specifications, ADR, Books event API reference, active implementation plan and relevant user-manual guidance must agree with the implemented event contract before the work is considered complete.
