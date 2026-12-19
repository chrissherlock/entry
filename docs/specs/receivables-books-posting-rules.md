# Receivables–Books Posting Rules

- **Status:** Implemented event contract; Treasury bank-settlement extension is governed separately by [ADR-0016](../adr/0016-receivables-cash-settlement-across-treasury-and-books.md).
- **Operational owner:** `entry.books.ar` (legacy alias `entry.receivables`)
- **Accounting authority:** Entry.Books (`entry.books`)
- **Primary implementation:** `apps/receivables/service.js`, `apps/receivables/outbox.js`, `src/models/accounting/ledger-events.js`, and the Books posting-rule validation path.
- **Related:** [Receivables module specification](modules/entry-receivables.md), [Books API reference](../api/books-v1.md), [ADR-0006 control-account enforcement](../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010 transactional outbox](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0016 cash settlement across Treasury and Books](../adr/0016-receivables-cash-settlement-across-treasury-and-books.md), [trusted module posting authority](trusted-module-posting-authority.md).

This document explains why the entries exist, how their accounts relate, and how the Receivables subledger and Books general ledger stay in agreement. It is the accounting rationale and implementation guide for the Receivables event contract; the module specification and API reference remain the detailed schema/API references.

## 1. Authority boundaries

Three modules have distinct responsibilities:

| Module | Owns | Does not own |
|---|---|---|
| **Receivables** (`entry.books.ar`) | Customer invoices, receipts, receipt allocations, bad-debt provision records, write-off approval and the AR operational balance | Chart of accounts, GL journals, bank accounts or bank statement evidence |
| **Books** (`entry.books`) | Chart of accounts, posting rules, journal creation, control-account ownership enforcement, period locks, journal references and GL reconciliation | Customer receipt workflow or bank statement matching |
| **Treasury** (`entry.treasury`) | Bank accounts, bank transactions, statement imports, match evidence and cleared status | Customer receipt allocation or the AR subledger |

Receivables never writes Books tables or supplies arbitrary journal lines. It emits a versioned, authenticated, idempotent ledger event. Books resolves the configured posting rule, validates account roles and ownership, and creates the journal. Receivables changes the posted financial state only after the Books acknowledgement is received.

The initiating user and the trusted module producer are separate identities. The trusted producer proof establishes that the event came from the authorised module namespace; it does not grant the initiating user permission to perform the underlying Receivables operation. User authentication, tenant/entity/ledger scope, domain-role checks, maker/checker controls and audit attribution remain independently enforced. See the trusted-authority specification linked above.

## 2. The account model

The following accounts are all relevant to AR, but they do **not** all represent the same balance.

| Account role | Typical classification | Owner | Purpose | Included in trade-AR subledger tie-out? |
|---|---|---|---|---|
| Trade Accounts Receivable control | Asset; active; non-contra control | `entry.books.ar` | Gross customer debt recognised by invoices and reduced by credits, cash applications and write-offs | **Yes** |
| AR Cash Clearing | Asset; active; non-contra control | `entry.books.ar` | Receipt recognised by Receivables but not yet cleared into the bank GL account | No |
| Unapplied Customer Cash | Liability; active control | `entry.books.ar` | Customer money received but not yet allocated to invoices | No |
| Allowance for Doubtful Accounts | Contra-asset control | `entry.books.ar` | Cumulative valuation allowance against gross trade receivables | No |
| Bad Debt Expense | Expense | Books chart of accounts | Period expense recognised when the allowance is increased | No |
| Treasury Bank control | Asset; active control | `entry.treasury` | Actual bank balance and bank-side settlement | No |

The AR control-account reconciliation compares the Receivables trade-debt balance with the **trade Accounts Receivable control account only**. Cash clearing is an AR-owned control asset, but it represents a different economic state. Counting it as trade debt would make the GL side larger than the invoice subledger. Unapplied cash is a liability, not a negative invoice. The allowance is a contra-asset valuation account, not part of the gross invoice balance.

Books therefore identifies the trade-AR control account separately from AR-owned cash-clearing accounts when resolving the Receivables subledger tie-out. The current resolver excludes recognised cash-clearing account names/codes (including AR Cash Clearing, Unapplied Cash Clearing and Undeposited Funds) from the candidate trade-AR control asset set and requires exactly one remaining qualifying AR-owned asset control account. Account naming is consequently part of the present recognition convention; preserve the semantic role and update the resolver/tests together if account-role metadata replaces these name patterns.

**Do not “fix” a reconciliation mismatch by changing ownership flags or reclassifying a clearing account as an ordinary asset.** Receipt posting and Treasury settlement depend on the clearing account retaining its AR ownership/control designation. Correct the distinction between the trade receivable control and clearing control instead.

## 3. Event-by-event accounting

All event amounts are integer cents. The examples below use dollars for readability; journals are balanced in the ledger's functional currency.

### 3.1 Invoice issued — `AR_INVOICE_POSTED`

| Debit | Credit | Why |
|---|---|---|
| Trade Accounts Receivable | Revenue and applicable output-tax liability | Recognises the enforceable customer debt and the sale/tax consequences |

Books validates the invoice line/tax contract and uses its effective-dated tax-code policy. Receivables' source invoice remains the operational debt record. The detailed line-level tax allocation and credit-note reversal rules are specified in [ADR-0013](../adr/0013-line-level-tax-classification-for-receivables.md) and the [Books API tax contract](../api/books-v1.md#receivables-tax-posting-contract).

### 3.2 Credit memo — `AR_CREDIT_MEMO_POSTED`

| Debit | Credit | Why |
|---|---|---|
| Sales Returns / Allowances and applicable output-tax liability | Trade Accounts Receivable | Reverses the relevant sale and tax and reduces the customer's debt |

A credit memo reverses the original source-line classification; it does not create cash. Cumulative source-line tax rounding is handled by Books against the original posted invoice allocation, not by re-rating the credit at today's tax rate.

### 3.3 Debit memo and late fee — `AR_DEBIT_MEMO_POSTED`, `AR_LATE_FEE_POSTED`

| Debit | Credit | Why |
|---|---|---|
| Trade Accounts Receivable | Revenue and applicable output-tax liability | Adds a charge to the customer's existing debt |

These are separately numbered documents but not separate collectible balances. After Books acknowledges the posting, Receivables projects the movement onto the linked source invoice. The source invoice remains the single aging and control-balance item. See [ADR-0019](../adr/0019-receivables-source-invoice-adjustments.md).

### 3.4 Receipt recognised — `AR_CASH_RECEIVED`

| Debit | Credit | Why |
|---|---|---|
| AR Cash Clearing | Unapplied Customer Cash | Recognises customer money received without prematurely allocating it to an invoice or claiming it has cleared the bank |

A receipt can be real and recorded even when the operator has not yet identified which invoice(s) it settles. The credit is a liability because the business has received value but has not yet discharged a specific customer receivable. The debit is a clearing asset pending the bank-side settlement process.

**This is not a debit to the bank account.** Receivables does not own bank accounts or bank evidence. Treasury's separate settlement event clears AR Cash Clearing against the Treasury bank GL account after the bank-side evidence and match requirements are met. That distinct boundary is specified in [ADR-0016](../adr/0016-receivables-cash-settlement-across-treasury-and-books.md). A Treasury settlement is not a second AR receipt and must not change Unapplied Customer Cash.

### 3.5 Receipt applied — `AR_CASH_APPLIED`

| Debit | Credit | Why |
|---|---|---|
| Unapplied Customer Cash | Trade Accounts Receivable | Uses the receipt liability to extinguish the allocated portion of customer debt |

The receipt must already have been acknowledged by Books before Receivables permits application. An application can allocate one receipt across multiple invoices, and one invoice can receive multiple applications. Each application is its own idempotent event and journal. A partial application leaves the unapplied remainder as a liability; a fully allocated receipt has no unapplied balance.

This entry does not debit the bank again. The cash-clearing asset was recognised at receipt capture and is settled by Treasury through the separate bank-side process.

### 3.6 Bad-debt provision — `AR_BAD_DEBT_PROVISION`

| Debit | Credit | Why |
|---|---|---|
| Bad Debt Expense | Allowance for Doubtful Accounts (contra-asset) | Recognises an estimate of expected credit losses while retaining the gross customer debt |

A provision is an estimate of expected non-collection. It does not itself remove an invoice, forgive the customer, or reduce the gross Receivables subledger balance. The allowance is presented as a contra-asset against gross trade receivables. The expense is recognised in the relevant period.

The Receivables provision record carries period, risk class, optional customer scope and reserve amount. It emits a Books event; it is not an invoice settlement or a cash movement.

### 3.7 Approved write-off — `AR_WRITE_OFF`

| Debit | Credit | Why |
|---|---|---|
| Allowance for Doubtful Accounts | Trade Accounts Receivable | Removes an approved uncollectible amount from gross customer debt using the allowance already recognised |

A write-off is not the same event as creating a provision. The provision recognises expected loss; the write-off removes a specific debt from the gross AR control and consumes the allowance. This is why the write-off debits the allowance rather than recording a second bad-debt expense for the same loss.

A write-off must refer to a posted, open/partially paid invoice, include a reason, fit within the invoice balance remaining after pending applications/credits/write-offs, and pass maker/checker approval. The preparer cannot approve their own write-off. The `AR_WRITE_OFF` event is emitted after approval; the invoice balance is reduced only when Books acknowledges the journal. The current service validates the write-off against the available invoice balance; it does not establish a separate per-invoice reservation link between a particular provision record and a particular write-off. Do not imply that an aggregate provision automatically authorises an individual write-off.

## 4. Worked examples

Assume a customer owes **$100.00** on one posted invoice. Ignore tax for these settlement examples.

### Example A — receipt captured, not yet allocated

Customer pays $100.00, but the remittance has not yet been matched to an invoice.

| Account | Debit | Credit |
|---|---:|---:|
| AR Cash Clearing | $100.00 | — |
| Unapplied Customer Cash | — | $100.00 |

State after acknowledgement:
- Receivables has a $100.00 unapplied receipt.
- The invoice remains open at $100.00.
- Trade AR remains $100.00.
- The bank has not been debited by this AR event.

### Example B — partial application followed by final application

Apply $40.00 to the invoice:

| Account | Debit | Credit |
|---|---:|---:|
| Unapplied Customer Cash | $40.00 | — |
| Trade Accounts Receivable | — | $40.00 |

The invoice balance becomes $60.00 and unapplied cash becomes $60.00.

Apply the remaining $60.00:

| Account | Debit | Credit |
|---|---:|---:|
| Unapplied Customer Cash | $60.00 | — |
| Trade Accounts Receivable | — | $60.00 |

The invoice is settled and the receipt is fully applied. Across the two application journals, the liability is debited by $100.00 and trade AR is credited by $100.00.

### Example C — provision, then partial and final write-off

Assume the remaining $100.00 debt is assessed as doubtful. Recognise a $100.00 provision:

| Account | Debit | Credit |
|---|---:|---:|
| Bad Debt Expense | $100.00 | — |
| Allowance for Doubtful Accounts | — | $100.00 |

After approval, write off $35.00:

| Account | Debit | Credit |
|---|---:|---:|
| Allowance for Doubtful Accounts | $35.00 | — |
| Trade Accounts Receivable | — | $35.00 |

The invoice retains $65.00 gross balance; the remaining allowance is $65.00. A final approved $65.00 write-off posts:

| Account | Debit | Credit |
|---|---:|---:|
| Allowance for Doubtful Accounts | $65.00 | — |
| Trade Accounts Receivable | — | $65.00 |

The gross invoice balance and the allowance are both reduced to zero. The original provision expense is not recorded again at write-off.

### Example D — fully cash-settled invoice

For a separate $77.77 invoice, issue the invoice first (Dr Trade AR $77.77 / Cr revenue and applicable tax). Capture a $77.77 receipt (Dr AR Cash Clearing / Cr Unapplied Customer Cash), then apply it (Dr Unapplied Customer Cash / Cr Trade AR). The invoice is settled by the application; the receipt capture and bank settlement remain separate accounting events.

## 5. Control-account and posting-rule requirements

The configured `entry.books.ar` posting rules must resolve to accounts with the semantic roles below. A balanced debit/credit pair is necessary but not sufficient.

| Event | Debit role | Credit role |
|---|---|---|
| `AR_INVOICE_POSTED` | Active, non-contra AR-owned trade-receivables control asset | Active, non-contra revenue/income |
| `AR_CREDIT_MEMO_POSTED` | Active sales-return/allowance expense or contra-income | Active, non-contra AR-owned trade-receivables control asset |
| `AR_DEBIT_MEMO_POSTED` / `AR_LATE_FEE_POSTED` | Active, non-contra AR-owned trade-receivables control asset | Active, non-contra revenue/income |
| `AR_CASH_RECEIVED` | Active AR-owned cash-clearing control asset | Active AR-owned unapplied-customer-cash control liability |
| `AR_CASH_APPLIED` | Active AR-owned unapplied-customer-cash control liability | Active, non-contra AR-owned trade-receivables control asset |
| `AR_BAD_DEBT_PROVISION` | Active bad-debt expense account | Active AR-owned allowance-for-doubtful-debts contra-asset control |
| `AR_WRITE_OFF` | Active AR-owned allowance-for-doubtful-debts contra-asset control | Active, non-contra AR-owned trade-receivables control asset |

Additional invariants:

- AR control accounts must belong to the target ledger and carry the canonical owner key `entry.books.ar`; where ownership is pinned to a module instance, the module GUID must match.
- The trade-receivables control is an asset, active, non-contra and distinct from the AR cash-clearing asset.
- The allowance is a contra-asset; do not use it as the gross trade-AR control.
- The unapplied-cash account is a liability, not revenue or a negative AR account.
- Treasury bank accounts are Treasury-owned. Receivables receipt/application rules must not post directly to a bank GL account.
- Books validates the event namespace, trusted producer, tenant/entity/ledger scope, event version, configured rule, account roles/ownership, period lock and idempotency before journal creation. Receivables cannot override these checks by sending account IDs or journal lines.
- Direct/manual event submissions remain subject to the normal initiating-principal permissions. Trusted first-party producer authority is a separate, narrowly scoped mechanism.

A configuration failure is a non-retryable accounting/configuration problem, not a transient delivery failure. Correct the account mapping or ownership configuration and then retry the outbox event through its supported lifecycle; do not bypass Books validation.

## 6. Delivery, acknowledgement and failure handling

The Receivables service writes domain state and its `ar_events_outbox` row in the same local database transaction. The dispatcher sends the event to Books with the canonical producer identity, tenant/entity/ledger context and stable idempotency key. The Books inbox and journal are authoritative for the accounting result.

The lifecycle is:

1. **Prepared/pending:** Receivables stores the receipt/application/provision/write-off state and a corresponding outbox event transactionally. Pending financial operations reserve invoice or receipt capacity where applicable, preventing concurrent operations from over-allocating.
2. **Dispatched:** the shared outbox dispatcher delivers the event. A timeout or lost acknowledgement is an uncertain outcome, not proof that Books failed to post.
3. **Books accepted:** Books validates and commits the inbox event and balanced journal atomically. A matching replay returns the original result rather than creating a duplicate journal.
4. **Acknowledged:** Receivables stores the Books journal reference and advances the relevant subledger record/balance. Acknowledgement callbacks are guarded so a repeated acknowledgement cannot apply the financial movement twice.
5. **Rejected/dead-lettered:** the operation is marked failed/rejected as appropriate and surfaced for investigation. Non-retryable mapping/role errors require configuration correction; retryable transport failures use the same idempotency identity.

The journal reference is retained on the source receipt, application, provision or write-off record. It is the link from operational evidence to the authoritative GL entry. Request/trace IDs help diagnose delivery; they are not substitutes for the idempotency key, journal reference or accounting audit record.

## 7. Reconciliation: what must tie and what must not

The gross trade-AR control account must equal the Receivables control-balance projection for the same tenant, entity, ledger and as-of date, after accounting for acknowledged events and the documented source-invoice adjustment rules.

The following balances are deliberately outside that gross trade-AR tie-out:

- AR Cash Clearing: receipts awaiting Treasury bank settlement.
- Unapplied Customer Cash: receipts not yet allocated to invoices.
- Allowance for Doubtful Accounts: valuation allowance against gross AR.
- Bad Debt Expense: period expense, not a customer balance.
- Treasury Bank: bank-side asset, owned and reconciled by Treasury/Books under its own contract.

A mismatch should be investigated by comparing:
1. the Receivables source document/application/write-off and its posting status;
2. the corresponding outbox event and idempotency key;
3. the Books inbox event and journal reference;
4. the exact account IDs and account roles used by the journal;
5. tenant/entity/ledger and module GUID ownership;
6. the as-of date and whether an event is pending, rejected or acknowledged.

Do not treat a pending outbox item as a posted journal. Do not treat an AR receipt as bank-cleared cash. Do not include unapplied cash or the allowance in the gross invoice subledger total.

## 8. Change checklist

When adding or changing a Receivables financial event:

- Define the business event and the exact point at which the operational state becomes financially effective.
- Specify the debit and credit roles, including account type, contra status, control flag and module ownership.
- Define the payload and stable idempotency identity; never accept caller-supplied journal lines.
- Add Books-side validation for event namespace, tenant/entity/ledger, module GUID, period, account roles and source-document invariants.
- Add Receivables transactional outbox creation and an acknowledgement callback that stores the journal reference and updates the subledger exactly once.
- Define pending reservation, retry, dead-letter and repair behaviour.
- Add tests for the journal's exact account-side movement, partial and full lifecycle, idempotent replay, tenant/module isolation, invalid account mapping and the final subledger-to-GL tie-out.
- Update this document, the [Receivables module specification](modules/entry-receivables.md), the [Books API reference](../api/books-v1.md) and any relevant ADR together.

## 9. Scope notes

- Receipt capture and application are distinct events by design. Neither is a bank-statement match.
- Treasury's `TREASURY_AR_RECEIPT_SETTLED` is a separate cross-module settlement contract described by ADR-0016. That ADR is marked accepted/implementing; this document does not imply that every Treasury settlement workflow is already generally available.
- Receipt/application reversals and reapplication, customer statements, delivered dunning, richer remittance matching, payment-plan installment execution and collections metrics remain tracked follow-on work (see [Issue #169](https://github.com/chrissherlock/entry/issues/169)).
- This specification describes the current alpha contract. It is not a claim of production readiness or a substitute for jurisdiction-specific accounting policy and professional review.
