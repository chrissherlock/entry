# Entry.Receivables — Level 4 Module Specification

- **Canonical identity:** `entry.books.ar` (legacy/public alias: `entry.receivables`)
- **Application:** `apps/receivables/`, mounted at `/receivables`
- **Operational database:** `data/apps/receivables/<system-slug>.db`
- **Accounting authority:** Entry.Books (`entry.books`)
- **Control account owner identity:** `entry.books.ar`
- **Status:** Initial satellite implementation; phased lifecycle delivery tracked by [Issue #165](https://github.com/chrissherlock/entry/issues/165). AR tax contract tracked by [Issue #174](https://github.com/chrissherlock/entry/issues/174) and [ADR-0013](../../adr/0013-line-level-tax-classification-for-receivables.md).

## 1. Ownership boundary

Entry.Receivables owns customer master data, customer hierarchies, credit policy state, invoices, credit memos, receipts, receipt allocations, disputes, collections activity, payment plans, bad-debt provision records and write-off workflow state.

Entry.Books remains authoritative for the chart of accounts, posting rules, fiscal periods, immutable journal entries, control-account balances and statutory financial reports.

**Currency boundary:** Receivables currently accepts invoices only in the ledger's functional currency. Foreign-currency invoices are rejected by the server until transaction-currency amounts, functional-currency carrying values, FX rates and realised/unrealised FX treatment are implemented under [#126](https://github.com/chrissherlock/entry/issues/126). A three-letter ISO currency code alone does not constitute FX support.
 Receivables does not open or mutate Books tables. It emits structured, authenticated, idempotent events through `POST /api/v1/ledger-events`.

Treasury owns bank accounts, bank statement ingestion and bank reconciliation. Receivables therefore records incoming cash first against an AR-owned cash-clearing asset and unapplied-customer-cash liability. Treasury records the actual bank movement. Receipt allocation then debits unapplied cash and credits the Accounts Receivable control account.

## 2. Operational schema

The tenant-scoped SQLite schema is created by `apps/receivables/db.js`:

- `ar_customers`: customer codes, legal/normalized names, parent group, addresses, terms, early-payment discount, credit limit, risk class, review date, credit hold and segment.
- `ar_invoices` / `ar_invoice_lines`: invoices, credit memos, debit memos and late-fee adjustment documents. Debit memos and late fees require a same-ledger, same-customer posted source invoice and have a permanent zero document balance; their amounts are projected onto the source invoice only after Books acknowledgement.
- `ar_late_fee_policies`: immutable versioned late-fee policy definitions, including recurrence, overdue threshold, fixed/rate calculation, cap and tax code. Each late-fee assessment snapshots the policy version and calculation basis.
- `ar_receipts` / `ar_receipt_applications`: customer receipts, unapplied balances, allocations and Books posting acknowledgements.
- `ar_disputes`: dispute/deduction reason, assignment, SLA and resolution lifecycle.
- `ar_collection_activities`: calls, emails, dunning, promises and next actions.
- `ar_payment_plans` / `ar_payment_plan_installments`: installment schedules and separate preparer/approver identities.
- `ar_bad_debt_provisions` / `ar_write_offs`: reserve and write-off lifecycle with GL event references.
- `ar_events_outbox`: transactional outbox with stable idempotency key, retry/dead-letter state and Books journal reference.

All financial amounts are integer cents. Invoice quantities are represented in thousandths; line extensions use integer arithmetic and deterministic half-up rounding.

## 3. API surface

All operational routes are under `/receivables/api/v1` and require authenticated module access:

- `GET/POST /customers`
- `GET /customers/:id/credit-exposure`
- `POST /customers/:id/credit-hold`
- `GET/POST /invoices`
- `POST /invoices/:id/credit-memos`
- `POST /invoices/:id/debit-memos`
- `GET /workbench/capabilities` (server-derived preparation, policy and approval capabilities)
- `GET /invoices/:id/adjustment-source` (ledger-scoped source invoice and persisted tax-classified lines)
- `GET /adjustments` (filterable by source invoice, document type and status)
- `GET /adjustments/:id` (document, source invoice and tax-classified lines)
- `GET/POST /late-fee-policies` (policy creation appends a new version; prior versions remain available)
- `POST /invoices/:id/late-fees/assess`
- `POST /adjustments/:id/approve`
- `POST /adjustments/:id/reject`
- `POST /invoices/:id/write-offs`
- `GET /aging`
- `GET/POST /receipts`
- `GET /receipts/unapplied`
- `POST /receipts/:id/applications`
- `GET/POST /disputes`
- `POST /disputes/:id/resolve`
- `GET /collections/queue`
- `POST /collections/activities`
- `POST /payment-plans`
- `POST /payment-plans/:id/approve`
- `POST /bad-debt-provisions`
- `GET /reconciliation/control-balances`
- `GET /outbox`, `POST /outbox/dispatch`

A newly issued invoice is `PENDING_POSTING` until Books acknowledges its event. Credit memos, receipt allocations and write-offs only change the operational AR balance after their corresponding Books event is acknowledged.

> **Accounting rationale:** See the [Receivables–Books Posting Rules specification](../receivables-books-posting-rules.md) for the accounting purpose of each event, why cash receipt and application are separate, the distinct AR control/clearing/allowance accounts, worked journals, outbox acknowledgement lifecycle and GL reconciliation rules.

## 4. Books event contract

Trusted producer identity is `entry.books.ar`; the `entry.receivables` alias resolves to that same immutable identity. Supported event types:

- `AR_INVOICE_POSTED`: Dr Accounts Receivable; Cr Revenue; Cr Sales Tax Payable.
- `AR_CREDIT_MEMO_POSTED`: Dr Sales Returns & Allowances and applicable Sales Tax Payable; Cr Accounts Receivable.
- `AR_DEBIT_MEMO_POSTED`: Dr Accounts Receivable; Cr Revenue; Cr applicable Sales Tax Payable.
- `AR_LATE_FEE_POSTED`: Dr Accounts Receivable; Cr Late-fee Revenue; Cr applicable Sales Tax Payable.
- `AR_CASH_RECEIVED`: Dr AR Cash Clearing; Cr Unapplied Customer Cash.
- `AR_CASH_APPLIED`: Dr Unapplied Customer Cash; Cr Accounts Receivable.
- `AR_BAD_DEBT_PROVISION`: Dr Bad Debt Expense; Cr Allowance for Doubtful Accounts.
- `AR_WRITE_OFF`: Dr Allowance for Doubtful Accounts; Cr Accounts Receivable.

Posting Rules take precedence where configured. Receivables never supplies arbitrary debit/credit journal lines. Books validates the semantic role of **both sides** of each resolved AR posting rule before journal creation; a balanced rule is not sufficient if an account is the wrong kind or belongs to another module.

| Event | Debit account role | Credit account role |
|---|---|---|
| `AR_INVOICE_POSTED` | Active, non-contra AR-owned Accounts Receivable control asset | Active, non-contra revenue/income account |
| `AR_CREDIT_MEMO_POSTED` | Active sales-returns/allowance expense or contra-income account | Active, non-contra AR-owned Accounts Receivable control asset |
| `AR_DEBIT_MEMO_POSTED` / `AR_LATE_FEE_POSTED` | Active, non-contra AR-owned Accounts Receivable control asset | Active, non-contra revenue/income account |
| `AR_CASH_RECEIVED` | Active AR-owned cash-clearing control asset | Active AR-owned unapplied-customer-cash control liability |
| `AR_CASH_APPLIED` | Active AR-owned unapplied-customer-cash control liability | Active, non-contra AR-owned Accounts Receivable control asset |
| `AR_BAD_DEBT_PROVISION` | Active, non-contra bad-debt expense account | Active AR-owned contra-asset allowance control account |
| `AR_WRITE_OFF` | Active AR-owned contra-asset allowance control account | Active, non-contra AR-owned Accounts Receivable control asset |

For invoice, credit-memo, debit-memo and late-fee rules, a configured tax account must be an active, non-contra output-tax liability. AR-owned control/clearing accounts must be in the target ledger and carry the `entry.books.ar` owner identity. Books rejects invalid mappings with non-retryable `AR_POSTING_ACCOUNT_ROLE_INVALID` diagnostics that identify the event, rule, side and expected role; the existing dedicated AR control-account and cash-clearing errors remain for those control boundaries. Treasury continues to own bank accounts and bank movements. Account selection must pass Books ownership and fiscal-period enforcement.

### 4.1 Invoice and credit-memo tax contract (ADR-0013)

Every invoice line must persist an explicit, non-empty Books tax-code identifier before the invoice can be issued. The Receivables workbench obtains active sales-applicable codes from Books tax configuration (GET /api/v1/tax/config); Books remains the code authority and Receivables does not maintain a competing tax-code catalogue. The invoice composer supports multiple lines and calculates the displayed tax from the selected line codes. The Receivables database stores the classification with the source line; the event is not allowed to substitute an invoice-wide rate or caller-supplied taxable subtotal.

Invoice and adjustment posting events identify their document with `invoiceId` and include a non-empty lines array. Debit-memo and late-fee events also carry `relatedInvoiceId`, which must identify the posted source invoice; credit-memo events carry `originalInvoiceId`. Each line contains its stable Receivables `sourceLineId`, line number, quantity in thousandths, integer-cent unit price, integer-cent extended amount and taxCode. Books validates the extended amount and tax classification; quantity/unit-price fields are retained as document detail. Credit memo events also identify `originalInvoiceId` and use the original source-line IDs. Books validates line identity and amounts, resolves each tax code in the target ledger, requires the code to be active and applicable to sales, and verifies that line amounts sum exactly to `subtotalCents`. Books derives the taxable subtotal from its own configured tax-code rates and validates `taxCents` against the applicable Books posting rule. Missing or invalid breakdowns are rejected; there is no legacy invoice-wide fallback.

Tax-code identity must be preserved even where multiple codes have a zero rate. GST_FREE, INPUT_TAXED and BAS_EXCL are distinct reporting classifications and must not be collapsed into a generic zero-rated category.

Credit memo lines are allocations against persisted original invoice lines. After Books posts an invoice, it returns the authoritative tax-code ID, rate snapshot, net amount and allocated tax for each source line; Receivables persists these values with the source line. The credit-memo composer previews each partial credit using the delta in rounded cumulative source-line tax, not a fresh tax calculation on each memo. Receivables loads and copies the original tax code rather than accepting a caller override, and Books independently recalculates and validates the tax delta against its own source allocation. Cumulative allocations cannot exceed the original line amount. Only one unposted credit memo may reserve a given source line at a time, preventing competing pending credits from using the same cumulative-tax baseline. A missing original Books allocation or mismatched historical rate blocks credit posting; effective-dated tax-code history is tracked separately in issue #182.

The event subtotal is a reconciliation total only. It is not an authority for tax classification, and a separately supplied taxable subtotal is not trusted. All amounts and tax calculations use integer cents. See [ADR-0013](../../adr/0013-line-level-tax-classification-for-receivables.md) and the [Books event API contract](../../api/books-v1.md#receivables-tax-posting-contract).
### 4.2 Debit memos and late fees: one source-invoice balance (ADR-0019)

A debit memo or late fee is a separately numbered, auditable adjustment document, not a separate open receivable. Each must reference exactly one posted `INVOICE` in the same ledger and customer account. Database triggers reject missing/invalid source links and any non-zero adjustment `balance_cents`; service validation rejects adjustment-to-adjustment chains and non-adjustable source invoices.

The source invoice's `balance_cents` remains the sole operational balance. A pending or rejected adjustment has no effect on it. After Books posts the adjustment, the shared-outbox acknowledgement callback atomically marks the adjustment document posted with `balance_cents = 0` and increases the source invoice balance once. The callback is fenced by the adjustment's pending state, so a duplicate acknowledgement cannot apply it twice. The adjustment document's own `total_cents`, journal reference and tax provenance remain available for audit and invoice detail.

Aging and control-balance reconstruction add posted debit-memo and late-fee movements to the source invoice ID. They never create a separate aging row or synthetic receivable bucket for the adjustment. Both adjustment types inherit the source invoice due date, so the full aggregate is aged in the source invoice's bucket; adjustment document dates remain visible in the audit/detail history. Credit exposure counts the source invoice's operational balance once and adds only approved, pending-posting adjustment commitments; after Books acknowledgement the pending reservation disappears as the source invoice balance increases, avoiding double counting. Unapplied cash remains a separate liability and is not a reduction of invoice exposure.

Debit memos use `POST /invoices/:id/debit-memos` and require line descriptions, positive quantities in thousandths, integer-cent unit prices, Books tax codes, a reason and a unique document number. The extended line amount is calculated as `(quantityMilli × unitPriceCents) / 1000` using deterministic integer half-up rounding; the service persists quantity, unit price and extension. They follow the maker/checker and financial idempotency contract and post through `AR_DEBIT_MEMO_POSTED`.

Late-fee policy definitions are versioned by `POST /late-fee-policies`. A policy specifies `ONCE` or `MONTHLY` recurrence, overdue-day threshold, `FIXED` or `RATE` calculation, optional cap and tax code. Creating a new version deactivates the prior version without rewriting it. `POST /invoices/:id/late-fees/assess` calculates the fee server-side from the source invoice's current posted balance and overdue days, applies the effective tax-code version, and persists policy version, basis, overdue days and assessment period. The same invoice/policy/period cannot be assessed twice. A stale balance or changed policy causes the assessment to fail and require a fresh calculation. The fee then follows the same approval and Books posting lifecycle using `AR_LATE_FEE_POSTED`.

The dedicated Receivables workbench provides source-invoice selection and debit-memo composition, versioned late-fee policy administration, policy-based assessment, adjustment detail and maker/checker approval/rejection. The main Entry Receivables module links to this workbench. `GET /workbench/capabilities` supplies role-derived UI affordances; API middleware remains authoritative for every operation. Billing clerks may prepare debit memos and assess fees; AR Approvers manage policy versions and approve/reject adjustments. Rejection requires a reason and preparers cannot approve or reject their own adjustments. Automated service/API tests cover role gates and the combined source-invoice balance contract. Playwright browser acceptance now exercises debit-memo composition, maker/checker approval, late-fee policy and assessment, duplicate prevention, late-fee approval and Books acknowledgement, rejection and read-only denial. A tenant-isolated Books integration test verifies actual invoice, debit-memo, late-fee and credit-memo journals and reconciles the source-invoice AR projection against the GL control account. The combined service scenario and Books event contract tests additionally cover partial/full credits, cash applications and write-offs. Issue #187 remains open until every acceptance criterion is reconciled against this evidence; a passing browser journey alone is not proof of accounting correctness.

## 5. RBAC and SoD

Module tiers are `none`, `viewer`, `operator`, `approver`, `owner`. Named domain roles:

- `ar_billing_clerk`
- `ar_cash_applier`
- `credit_analyst`
- `collections_specialist`
- `ar_approver`

Credit holds require Credit Analyst or AR Approver authority. Credit memos, debit memos, late-fee policy configuration, adjustment decisions, write-offs, bad-debt provisions and payment-plan approvals require AR Approver authority for approval/configuration; adjustment preparation requires AR Billing Clerk authority. Payment-plan preparer cannot approve their own plan. SoD rule `SOD-HIGH-07` detects combined cash-application and approval authority; Books control override plus Receivables operational access is covered by `SOD-HIGH-03`.

## 6. Migration and delivery status

The service/API foundation includes tenant provisioning, customer/credit master, invoices, credit memos, aging, receipts, exact-reference cash application, disputes, collection activities, payment plans, write-offs, reserve records, a transactional outbox and Books event handlers. The current user interface exposes customer and invoice workbenches, a dedicated credit-memo composer, and a source-linked adjustment workbench for debit memos and late fees. Debit-memo lines use the same thousandths quantity and integer-cent unit-price model as invoice lines: users select a posted open/partial source invoice, allocate amounts against persisted original lines, review inherited tax classifications and submit through the existing maker-checker workflow. Receipt capture/application, aging, reconciliation, disputes/collections, payment plans and write-offs remain outside the current UI and are tracked as follow-on work under [Issue #169](https://github.com/chrissherlock/entry/issues/169).

A guarded, idempotent migration utility is provided at `apps/receivables/migrate-legacy.js` with CLI `scripts/migrate-legacy-receivables.mjs`. It preserves historical Books journal references, source IDs and receipt allocations, performs a dry-run preview by default, and refuses to commit unless the source and target AR balance totals match. Issue [#168](https://github.com/chrissherlock/entry/issues/168) records successful synthetic, file-backed alpha rehearsal, including dry-run, parity, idempotency and backup/restore checks. Entry has no live production tenants, so this is alpha verification—not production migration evidence, production readiness, or approval to cut over. A real-tenant rehearsal and deployment-specific sign-off are required when representative non-production tenant data exists. Legacy routes must not be removed until tenant-by-tenant parity and migration verification are complete.


### Credit-memo composer API

- `GET /invoices/:id/credit-memo-source` returns the ledger-scoped source invoice, persisted lines, prior line credits, pending reservations, available balance and eligibility explanation. It does not create or reserve a credit memo.
- `POST /invoices/:id/credit-memos` submits source-line allocations through the existing service and maker-checker workflow. The client sends original line IDs and integer-cent amounts only; the service derives descriptions and tax codes from persisted source lines.


## Effective-dated tax-code provenance

Tax-code rates and classifications are versioned in Books by effective date. Changes append a new version and cannot be backdated; invoice preparation captures the version effective on the invoice date, and Books revalidates that version when the outbox event is dispatched. The invoice composer requests tax configuration for the selected invoice date, so its preview and selectable classifications use the same effective policy as server-side validation. Credit memos use the original posted invoice-line allocation even if the current tax-code rate or active state has since changed. Existing codes without history receive an explicitly marked `legacy_baseline_unknown` version effective from migration time. Transactions dated before that baseline fail closed unless independently evidenced historical policy is supplied; this is not evidence of historical rates. See [ADR-0015](../adr/0015-effective-dated-tax-code-provenance.md).


## Financial request idempotency

Financial mutation endpoints require an `Idempotency-Key` header: invoice creation, credit-memo submission and decisions, receipt capture and application, credit-hold changes, payment-plan creation and approval, write-off creation and decisions, and bad-debt provision creation. Keys are printable ASCII and limited to 255 characters.

Receivables persists the request hash and exact JSON response in the same tenant-isolated SQLite database as its operational records. The request transaction encloses the business mutation, outbox insert and idempotency response record; a lost HTTP acknowledgement can therefore be retried without creating a second operation. Scope is authenticated actor, tenant database, ledger, HTTP method, route and caller key. The effective entity selection is included in the request fingerprint, not used as a caller-controlled idempotency namespace. Reusing a key with a different request body or entity context returns HTTP 422. The same key and body replays the original status and response, including the original operation identifiers. The response body is cached for 24 hours; after that the response body is scrubbed, but the key and request-hash tombstone is retained indefinitely. A matching retry after response expiry returns HTTP 409 (`IDEMPOTENCY_RESULT_EXPIRED`) and is never executed again. A different payload using that key continues to return HTTP 422. This retention rule is mandatory for financial operations: response-cache expiry must never make a previously executed operation executable again.

The browser client stores a pending key against a SHA-256 fingerprint of the route and request body (not the business payload itself), retains it across page reloads after a failed/lost acknowledgement, and clears it only after a confirmed response. API and integration clients must persist and reuse their own key across retries and process restarts; they must not generate a fresh key for a retry. A genuinely new business operation must use a new key, even when its payload is identical. This Receivables implementation is one producer conformance step under [Issue #134](https://github.com/chrissherlock/entry/issues/134); other module producers remain in scope.


## Customer credit-limit enforcement (#184)

A configured credit limit is a hard stop at invoice commitment. A limit of zero means no limit is configured; it does not mean zero available credit. Each configured limit applies to the customer's entire descendant group. When an invoice is raised for a child account, the service checks the child's limit and every configured ancestor/group limit.

Exposure is the sum of the current outstanding balances of all invoice documents of type `INVOICE` in the customer subtree whose operational status is `PENDING_POSTING`, `OPEN` or `PARTIAL`. Pending invoices count immediately, before Books acknowledgement, so concurrent invoice submissions cannot use the posting delay to exceed a limit. Disputed invoices remain in exposure: a dispute does not extinguish the receivable. Posted cash applications, credit memos and write-offs reduce exposure only when their Books acknowledgement has updated the invoice balance. Unapplied receipts, pending applications, pending credit memos and pending write-offs do not reduce exposure.

The authoritative check runs inside the same `BEGIN IMMEDIATE` tenant-database transaction as invoice and outbox creation. It re-reads customer status and hold state, walks the full parent chain, calculates each applicable subtree exposure and rejects a projected breach with HTTP 409 `CREDIT_LIMIT_EXCEEDED`. The response identifies each breached customer/group limit and its current, proposed and projected amounts. The UI's displayed exposure is informational; it is never trusted for enforcement.

The current alpha policy is hard-stop only. Warning-only behaviour, approval overrides and their required permission/audit workflow are not silently implied; they require a separately specified policy and durable audit contract before being enabled.

## Durable operational audit attribution (#185)

Receipt capture, each cash-application allocation, and credit-hold placement/release append an operational audit record in the same tenant-database transaction as the corresponding mutation and outbox write. Records capture the authenticated principal type (human, scoped service token, integration, or explicit internal system actor), stable principal identifier, role/duty, entity, ledger, request and trace correlation, action, affected subject/customer, reason, and bounded before/after state. The HTTP layer derives actor identity from the authenticated server context; request-body actor fields are ignored.

The `ar_operational_audit` store is append-only: database triggers reject ordinary UPDATE and DELETE attempts. Failed mutations do not create success records. The authorised `GET /api/v1/audit` endpoint is restricted to Credit Analyst, AR Approver, or AR Cash Applier module roles and supports ledger-scoped customer/subject filters. Audit history remains tenant-isolated with the Receivables database. See [Issue #185](https://github.com/chrissherlock/entry/issues/185).


See also the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md) for the full cross-module event inventory and implementation-status distinctions.