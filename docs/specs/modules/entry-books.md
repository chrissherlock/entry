# Module Specification: `Entry.Books` (`entry.books`)

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 4 (Canonical Module Specification — Gold-Standard Exemplar) |
| **Spec Standard** | [Module Specification Standard](../module-specification-standard.md) |
| **Canonical Module Key** | `entry.books` (aliases: `books`, `entry`) |
| **Layer / Category** | Core — Mandatory Financial System of Record (Tier 3) |
| **Codebase Paths** | Backend `src/models/ledger/`, `src/models/accounting/`, `src/controllers/ledger.js`, `src/controllers/ledger-events.js`, `src/controllers/accounting-commands.js`, `src/controllers/posting-rules.js`, `src/controllers/periods.js`, `src/controllers/reports.js`, `src/controllers/tax.js`, `src/controllers/approvals.js` · v2 UI `apps/shell/public/v2/workbenches/books-workbench.js`, `apps/shell/public/v2/workbenches/record-transaction-drawer.js` · Legacy UI `public/index.html`, `public/app.js` |
| **Database File** | `data/systems/<slug>.db` (`books.db`, SQLite schema `v7`) · Companion ERP Governance DB `data/erps/<erp_guid>/erp.db` (`v1`) |
| **Governing ADRs** | [ADR-0001](../../adr/0001-financial-system-of-record-architecture.md), [ADR-0002](../../adr/0002-accounting-entity-and-ledger-boundaries.md), [ADR-0005](../../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0009](../../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0013](../../adr/0013-line-level-tax-classification-for-receivables.md), [ADR-0014](../../adr/0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0015](../../adr/0015-effective-dated-tax-code-provenance.md) |
| **Provenance Sources** | GitHub Issues/PRs `#29`, `#49`, `#55`, `#61`, `#63`, `#67`, `#76`, `#77`, `#78`, `#79`, `#90`, `#91`, `#93`, `#159`, `#172`, `#177`, `#182`, `#190`, `#196`, `#220`, `#290`, `#295`, `#409`, `#498`, `#552`, `#553`, `#562` · Related Docs: [`docs/api/books-v1.md`](../../api/books-v1.md), [`docs/specs/accounting-posting-rules-register.md`](../accounting-posting-rules-register.md), [`docs/specs/books-api-and-db-compatibility-matrix.md`](../books-api-and-db-compatibility-matrix.md), [`docs/specs/canonical-accounting-commands.md`](../canonical-accounting-commands.md), [`docs/specs/entry-ux-architecture-spec.md`](../entry-ux-architecture-spec.md), [`docs/specs/accounting-reporting-spec.md`](../accounting-reporting-spec.md), [`docs/guides/permission-graph-and-capabilities.md`](../../guides/permission-graph-and-capabilities.md) |
| **Last Source Audit** | `2026-12-28` against the currency architecture and multi-ledger documentation on this branch |
| **Last IFRS / AASB Standards Review** | `2027-01-03`; scope and claims reconciled against the current IFRS/AASB conformance baseline and relevant AASB/IFRS presentation, tax and currency requirements |

---

## 1. Domain Primer & Plain-English Overview

### 1.1 What Problem `Entry.Books` Solves
Every financial activity in a business or household — paying for groceries, issuing a customer invoice, depreciating a laptop, running payroll, or repaying a home loan — must eventually answer three simple questions:
1. **What do we own and owe right now?** (*Balance Sheet*: Assets, Liabilities, Equity)
2. **Did we make or lose money over a period?** (*Income Statement / Profit & Loss*: Income minus Expenses)
3. **Where did our actual cash go?** (*Cash Flow Statement*)

**`Entry.Books`** is the **General Ledger (GL)** — the single, authoritative, tamper-evident financial book of record for an Entry system. Every other module in Entry (`Payables`, `Receivables`, `Treasury`, `Pay`, `Lease`, `Loan`, `Assets`, `Stock`, `Projects`, `Investments`, `Tax`) manages specialised day-to-day operations, and then sends its financial consequences into `Entry.Books` as balanced accounting entries.

### 1.2 Why Double-Entry Accounting Exists (Problems Solved & ERP Benefits)

A programmer's first instinct when building financial software is **single-entry bookkeeping** — storing a list of transactions (`-$1,200 laptop`, `+$5,000 invoice paid`) and updating a `balance` column on an account, much like a personal spreadsheet or checkbook. That approach breaks down almost immediately in real business and household finance.

#### Problems Single-Entry Cannot Solve
1. **No Conservation of Value (Silent Money Creation or Loss):** If a transfer crashes halfway through deducting \$500 from Account A before adding \$500 to Account B, or if a bug updates a balance column directly, \$500 vanishes with no mathematical invariant to prove the ledger is broken.
2. **Cannot Distinguish Cash Movement from Wealth or Profit:** Spending \$1,200 on electricity makes you \$1,200 poorer (an *Expense*). Spending \$1,200 on a laptop swaps one asset (Cash) for another asset (Equipment) — your net worth did *not* drop by \$1,200. Receiving \$50,000 from a bank loan increases your bank balance, yet it is *not* income — you owe \$50,000 back (a *Liability*). Single-entry conflates all three into "+/- cash".
3. **No Self-Checking Error Detection:** Omitted records, transposed digits, or one-sided adjustments blend silently into a running total until an external bank statement or tax audit exposes the discrepancy months later.
4. **Weak Auditability & Fraud Exposure:** Overwriting a mutable balance column erases *why* a number changed and makes it trivial to hide errors or unauthorized adjustments.

#### Benefits Double-Entry Brings to Entry.ERP
- **Built-In Mathematical Checksum:** Every economic event records both its *source* (`Cr`) and its *destination* (`Dr`). `Entry.Books` enforces `SUM(debit_cents) === SUM(credit_cents)` on every journal entry and across the entire ledger, making silent half-written transfers or unbalanced edits structurally impossible.
- **Double-entry arithmetic is necessary, not sufficient:** Balanced journals establish the debit/credit invariant and support trial-balance integrity. They do **not** prove that transactions are complete, correctly recognised or measured, correctly classified, or that the Balance Sheet, P&L, OCI, cash-flow statement and disclosures comply with a reporting framework. Cash-flow classification and statement reconciliation require their own tested logic.
- **Cross-Module Integrity via Control & Clearing Accounts:** Across Entry.ERP's 12 modules, double-entry lets satellites track obligations *before* cash moves and reconcile automatically when cash settles. For example, posting a pay run in `Entry.Pay` credits `2200 Payroll Clearing`, and paying employees in `Entry.Treasury` debits `2200` back to **\$0.00** — any non-zero residual immediately flags an unremitted wage, tax, or super obligation.
- **Traceability for supported, linked transactions:** Immutable journal-line controls, reversal history and the SHA-256 audit chain provide useful integrity and provenance controls. They do not, by themselves, prove source completeness, statutory retention compliance, or end-to-end lineage for every statement/BAS amount. Each reporting line needs verified source-to-report lineage, and hash-chain integrity must not be described as proof that an external regulator accepted a lodgement.

### 1.3 Understanding Debits and Credits (History & Programmer's Mental Model)

If you have never studied accounting, **Debit (`Dr`)** and **Credit (`Cr`)** are almost certainly the most confusing words in the entire domain — mostly because everyday banking uses them backwards from how your own books work. Here is where they came from and how to reason about them with zero memorisation.

#### A Brief History: Why We Don't Just Use `+` and `-`
Double-entry bookkeeping was forged by merchants in 13th–15th century northern Italy (Venice, Genoa, and Florence) and codified in **1494** by Franciscan friar and mathematician **Luca Pacioli** in *Summa de arithmetica* — the "Venetian method".

In 1494, **negative numbers were not yet accepted in European mathematics or commerce** (mathematicians called them *numeri absurdi* — "absurd numbers"). Because a merchant could not write `-$50` in a bound paper ledger without inviting arithmetic errors and fraud, they ruled **two side-by-side columns** on every page (a **"T-account"**) using only positive numbers:
- **Left column — Debit (`Dr`):** from Latin *debere* / *debitum* ("he owes" — originally tracking what a customer owed *to* the merchant, or value held on the left side of the ledger).
- **Right column — Credit (`Cr`):** from Latin *credere* / *creditum* ("he trusts" — originally tracking what the merchant owed to a supplier or lender who *trusted* them, on the right side of the ledger).

Because every transaction was recorded **twice** — once on the left side of one account and once on the right side of another — a clerk could sum all Left columns and all Right columns at the end of the week (a **Trial Balance**). If `Total Debits ≠ Total Credits`, a copying or addition mistake had definitely occurred. That 530-year-old checksum is still enforced in `Entry.Books` today as a hard database and API invariant (`SUM(debit_cents) === SUM(credit_cents)`).

#### The Algebra Behind Debits and Credits
Forget trying to remember whether Debit means "good" or "up". **Debit simply means Left, and Credit simply means Right** of the expanded accounting equation.

Start with the fundamental balance-sheet identity:
> `Assets = Liabilities + Equity`

Equity grows when you earn **Income** and shrinks when you incur **Expenses**:
> `Assets = Liabilities + Equity + Income − Expenses`

Now eliminate the minus sign (just like Pacioli's merchants did) by moving `Expenses` to the left side:
> **`Assets + Expenses  =  Liabilities + Equity + Income`**

From that single positive equation, every rule follows automatically:
- Accounts on the **Left** (`Assets`, `Expenses`) **increase with a Debit (Left)** and decrease with a Credit (Right).
- Accounts on the **Right** (`Liabilities`, `Equity`, `Income`) **increase with a Credit (Right)** and decrease with a Debit (Left).

| Account Type | Side of Equation | Normal Balance | Increases With | Decreases With |
| :--- | :--- | :--- | :--- | :--- |
| **Asset** (Bank, Equipment, AR) | Left | Debit (`Dr`) | **Debit (`Dr`)** | Credit (`Cr`) |
| **Expense** (Rent, Wages, Groceries) | Left | Debit (`Dr`) | **Debit (`Dr`)** | Credit (`Cr`) |
| **Liability** (Loan, AP, GST Payable) | Right | Credit (`Cr`) | **Credit (`Cr`)** | Debit (`Dr`) |
| **Equity** (Owner's Capital, Retained Earnings) | Right | Credit (`Cr`) | **Credit (`Cr`)** | Debit (`Dr`) |
| **Income / Revenue** (Sales, Salary, Interest) | Right | Credit (`Cr`) | **Credit (`Cr`)** | Debit (`Dr`) |

*(Note: A **Contra Account** — such as `1550 Accumulated Depreciation` — deliberately carries the opposite normal balance to its parent type so it subtracts cleanly without using negative numbers.)*

#### Why Your Bank Statement Seems Backwards!
Programmers are often tripped up because when you deposit \$100 into your bank account, your bank sends a notice saying: *"Your account has been **credited** \$100."* Yet in `Entry.Books`, depositing \$100 into `1000 Cash at Bank` is a **Debit**!

Both are right — they are simply written from **opposite sides of the counter**:
- To **the bank**, your \$100 deposit is a **Liability** (money the bank owes *you* on demand). Liabilities sit on the Right side of the equation, so the bank **Credits** your account.
- In **your books** (`Entry.Books`), that same \$100 is an **Asset** (cash *you* own). Assets sit on the Left side of the equation, so you **Debit** `1000 Cash at Bank`.

#### Programmer's Shortcut: Source (`Cr`) → Destination (`Dr`)
When reading or writing any posting rule in Entry.ERP, think of money as a conserved quantity flowing from a **Source** to a **Destination**:
- **Credit (`Cr`) = Source** — where the value came *from* (e.g., cash leaving your bank account, revenue you earned, or a supplier/lender extending you credit).
- **Debit (`Dr`) = Destination** — where the value went *to* (e.g., cash arriving in your bank, an expense consumed, or an asset acquired).

**Worked Example:** Buying a \$1,200 laptop with cash from the business bank account:
- **Debit (`Dr`)** `1500 Equipment (Asset)` — **\$1,200.00** *(Destination: you now own a laptop)*
- **Credit (`Cr`)** `1000 Cash at Bank (Asset)` — **\$1,200.00** *(Source: paid out of your bank account)*
- Result: Total Assets are unchanged (`+$1,200 − $1,200 = $0`), `SUM(Dr) === SUM(Cr) === 120000 cents`, and every cent is accounted for.

### 1.4 Plain-English Accounting Glossary (For Developers New to Bookkeeping)
- **Double-Entry Bookkeeping:** Every financial event moves value *from* somewhere *to* somewhere. Therefore, every journal entry has at least two lines, and the sum of **Debits (`Dr`)** MUST always equal the sum of **Credits (`Cr`)** down to the exact cent.
- **Chart of Accounts (CoA):** The structured list of buckets (`accounts`) that money is categorised into, grouped into five types:
  - **Assets** (what you own — e.g., Bank Account, Accounts Receivable, Equipment) — *increases with a Debit*.
  - **Liabilities** (what you owe — e.g., Credit Card, Accounts Payable, GST Collected, Home Loan) — *increases with a Credit*.
  - **Equity** (owner's net stake — Assets minus Liabilities) — *increases with a Credit*.
  - **Income / Revenue** (money earned — e.g., Sales, Salary, Interest) — *increases with a Credit*.
  - **Expenses** (money spent to operate — e.g., Rent, Groceries, Wages) — *increases with a Debit*.
- **Contra Account (`is_contra = 1`):** An account that offsets a sibling account (e.g., *Accumulated Depreciation* is a contra-asset that reduces Fixed Assets; *Allowance for Doubtful Accounts* offsets Accounts Receivable).
- **Control Account (`is_control_account = 1`):** A special GL account (e.g., *Accounts Payable Control*, *Accounts Receivable Control*) whose balance is owned by a specialist satellite module. Humans cannot casually post arbitrary manual journals into a locked control account without an audited override — otherwise the General Ledger would drift out of sync with the subledger!
- **Tie-Out (Subledger Tie-Out / Reconciliation):** An audit check proving that two independent records of the same balance match to the exact cent (difference = `0 cents`). For example, if `Entry.Payables` lists 12 unpaid supplier bills totalling **\$14,500.00**, then the `2000 Accounts Payable Control` account in `Entry.Books` MUST also equal **\$14,500.00**. When `GL Control Balance − Subledger Open Balance === 0`, the books "tie out"; any non-zero variance immediately flags a pending/dead-lettered outbox event, an unposted transaction, or an unauthorized manual adjustment.
- **Immutable Reversal (Entry control):** Entry adopts append-only posted journals and reversal/adjustment workflows to preserve an audit trail. This is a product control, not a claim that every accounting standard prescribes this exact database mechanism. Corrections must follow the applicable framework, period status, materiality and prior-period error requirements; never silently overwrite or delete posted history.
- **Accrual vs. Cash methods:** Accrual accounting recognises items when they meet the applicable recognition criteria, not simply on invoice date. Cash-basis views may be useful for management, personal finance or a separately authorised tax method. They must not be presented as IFRS/AASB general-purpose financial statements, which use accrual accounting except for cash-flow information. Cash-basis GST reporting is a distinct ATO indirect-tax method with eligibility and timing rules.
- **Posting Rule:** A deterministic translation template (`Business Event → Balanced Journal Entry`) stored in `Entry.Books` that maps an operational event (such as *"supplier bill approved"* or *"loan interest accrued"*) to the exact Debit accounts, Credit accounts, and GST/VAT tax split for a tenant's Chart of Accounts.

### 1.5 Module Scope, Domain Ownership & Boundaries (`ADR-0008`)
- **In Scope (Module Perimeter):** Core double-entry general ledger accounting, Chart of Accounts management, control-account protection, fiscal periods and year-end closing, configurable intent-to-GL posting rules, authoritative satellite event ingestion, effective-dated indirect-tax/GST/BAS support, 4-eyes journal approvals, core ledger reports, transaction-currency capture and FX provenance, and financial audit controls. Full statutory financial-statement presentation/disclosure, current/deferred income-tax accounting, foreign-operation accounting, and multi-entity consolidation are separately governed capabilities and must not be represented as complete Books functionality until their conformance gates pass.
- **Out of Scope (Owned Elsewhere):** Operational subledger lifecycles (supplier 3-way matching, customer credit/collections, bank feed ingestion & virtual buckets, AASB 16 & novated lease servicing, daily offset loan schedules, payroll gross-to-net payslips, FIFO stock lots, fixed-asset depreciation schedules, project time/WIP, investment 8dp tax lots, and cross-tenant Catalog Administration).
- **Owns:**
  - Multi-ledger General Ledger engine (`ledgers`, `accounts`, `journal_entries`, `journal_lines`).
  - Control Account enforcement (`is_control_account`, `owner_module_key`) and subledger tie-out verification.
  - Fiscal Periods (`fiscal_periods`), period locking (`lock_through_date`), closing tasks, and Year-End Close (`fiscal_year_closes`).
  - Configurable Posting Rules Engine (`posting_rules`: `Event Intent → Balanced Journal`).
  - Authoritative Ledger-Events Inbox (`ledger_events_inbox`, `ledger_events_rejections`) & Canonical Accounting Commands (`/api/v1/accounting/commands`).
  - Effective-dated indirect-tax codes (`tax_settings`, `tax_codes`, `tax_code_versions`), jurisdiction/eligibility-controlled GST/BAS calculation and immutable BAS snapshot evidence. A snapshot hash does not itself prove successful regulator lodgement. Income-tax and deferred-tax accounting must be separately specified and verified.
  - 4-Eyes Journal Approval workflow (`approval_requests`), tamper-evident SHA-256 Audit Chain (`audit_logs`), Attachments & Tesseract OCR pipeline.
  - Core ledger reports (Trial Balance, Balance Sheet, Income Statement, cash-flow reports, Equity, Account Ledger and Dimensional Profitability), plus ledger-level budget/reporting integrations. These are not a complete IFRS/AASB GPFS statement-and-disclosure package. Multi-entity consolidation is a separately governed capability; foreign-operation translation and full IAS 21/AASB 121 accounting are not established merely by the transaction-currency fields.
- **Does Not Own:**
  - Operational subledger records: bank statement imports/buckets (`Entry.Treasury`), supplier 3-way match (`Entry.Payables`), customer credit holds/collections (`Entry.Receivables`), AASB 16 & novated schedules (`Entry.Lease`), daily offset loan calculations (`Entry.Loan`), gross-to-net payslips (`Entry.Pay`), FIFO stock lots (`Entry.Stock`), fixed asset depreciation schedules (`Entry.Assets`), WBS/time tracking (`Entry.Projects`), 8dp investment tax lots (`Entry.Investments`), and tax workpapers/return preparation (`Entry.Tax`). Books remains the GL posting authority for tax journals, but that does not imply Entry.Tax currently implements IAS 12/AASB 112 deferred tax.

### 1.6 System-of-Record Architecture Diagram

```mermaid
flowchart LR
    UI["v2.0 Daintree UI & Legacy UI\n(Manual Expense / Income / Transfer /\nJournals / Reports)"] -->|"REST /api/v1/*"| BooksAPI["Entry.Books API\n(Auth + RBAC + CSRF +\nIdempotency + Tracing)"]
    Sat["11 Satellite Modules\n(Payables, Receivables, Treasury,\nLease, Loan, Pay, Stock, Assets,\nProjects, Investments, Tax)"] -->|"Signed HMAC\nPOST /api/v1/ledger-events"| Inbox["Authoritative Ledger-Events Inbox\n(ledger_events_inbox)"]
    BooksAPI --> Rules["Posting Rules Engine &\nValidation Guards\n(Period Lock, Control Accounts,\nDr === Cr, Tax Provenance)"]
    Inbox --> Rules
    Rules --> GL[("Entry.Books SQLite DB\nbooks.db v7\n(journal_entries + journal_lines)")]
    GL --> Reports["Financial Statements &\nBAS / GST Engine\n(TB, BS, P&L, Cash Flow,\nAccess-Tier Scoped Views)"]
    GL --> Audit["Tamper-Evident SHA-256\nAudit Chain & Trace Store"]
```

---

## 2. Historical Decisions, Account Decisions & Module Domain Decisions

### 2.1 Historical & Architectural Decisions (From ADRs, Issues & PRs)
| Decision | Source / Issue / PR | Why It Was Made |
| :--- | :--- | :--- |
| **Financial System of Record** | `ADR-0001`, `ADR-0008` | Prevents split-brain accounting by making `Entry.Books` the sole journal authority; satellites own operations and submit intents. |
| **Database-per-System + Companion `erp.db`** | `ADR-0002`, `ADR-0005` | Strict tenant isolation: each ERP system has its own `books.db` and `erp.db` (identity/grants/UI preferences) while Catalog Admin stays in `catalog.db`. |
| **Books Schema Consolidated to `v7`** | `#63`, `#290`, `#409`, `46fcba6c` | Consolidated alpha `v1–v5` migrations into a fast transacted baseline + forward-only `v5 → v6` upgrade, followed by the additive v7 currency anchor. Existing files remain UNBOUND; no historical currency inference, relabelling or backfill occurs. Automatic `.pre-v<N>.bak` disk backups apply. |
| **Retired Legacy In-Books Operational Writes** | `#159`, `#553`, `35f1fb3b` | Old monolithic AP/AR/Stock/Payroll/Novated tables inside `books.db` are retired; satellites own operational workflows. |
| **HMAC Producer Trust Boundary** | `#67`, `#76`, `#219`, `#220` | Separated *module producer authority* (HMAC-signed `source_system`) from *human user journal permissions* so spoofed callers cannot inject arbitrary journal lines. |
| **Immutability Triggers & No Hard Deletes** | `#77`, `#90`, `#91`, `#93`, `a77c1489` | Replaced hard deletes with reversing journals (`journal.reverse`), added SQLite immutability triggers on `journal_lines` and `tax_code_versions`, and fixed UTC midnight period-lock edge cases. |
| **Deterministic `423 PERIOD_LOCKED`** | `dbbda082` | Locked periods return HTTP `423` with `nonRetryable: true` so satellite outbox dispatchers dead-letter cleanly instead of retrying forever. |
| **Transaction-Currency & FX Provenance** | `#61`, `cb49960a`, `cf94647d` | Added `tx_currency`, `tx_amount_cents`, `fx_rate`, `fx_rate_date`, `fx_rate_source`, and `fx_rounding_cents` to `journal_lines` plus Phase 2 realized/unrealized FX revaluation. |
| **Effective-Dated Tax Code Provenance** | `ADR-0013`, `ADR-0015`, `#182`, `#190` | Immutable `tax_code_versions` ensure credit memos always reverse the exact tax rate/classification that applied on the original invoice date. |
| **Tamper-Evident Audit Chain** | `5ba7491b`, `#49` | SHA-256 hash chaining on `audit_logs` plus an Auditor Export Package so post-hoc tampering is cryptographically detectable. |
| **Account Confidentiality Tiers (`access_tier`)** | `UX Stage 4.4`, `9576cee6` | Protects sensitive accounts (e.g., `payroll`, `banking`, `executive`) by projecting balanced masked contra lines so restricted users still see `Dr === Cr`. |

### 2.2 Chart of Accounts & Control Account Decisions (`ADR-0006`)
- **Control Account Protection:** Any account with `is_control_account = 1` and `owner_module_key` set (e.g., `entry.books.ap`, `entry.books.ar`, `entry.lease`) rejects direct manual postings unless the actor holds `control_overrider` authority AND supplies explicit `override_category` + `override_reason` (logged to `audit_logs` and stamped on `journal_entries`).
- **Confidentiality Tiers:** Every row in `accounts` carries `access_tier IN ('general', 'payroll', 'banking', 'executive')` (default `'general'`). Implemented in `src/models/ledger/account-scoping.js`:
  - Full CoA access: actor holds all required tiers.
  - Partially scoped access: lines touching restricted accounts are replaced in API projections with a single balanced masked contra line (`"Restricted Account (Confidential)"`) preserving exact `SUM(debit_cents) === SUM(credit_cents)`.
  - Empty CoA access: gracefully returns empty scoped set without 500 errors.

### 2.3 Module-Specific Domain Decisions
- **Exact Integer-Cent Storage (`#295`):** All monetary columns store signed/unsigned integer cents (`*_cents`). Floating-point arithmetic is forbidden for ledger balances; `BigInt` is used for tax split calculations (`a77c1489`) to avoid IEEE-754 drift.
- **Single-Sided Journal Lines:** A SQLite `CHECK` constraint on `journal_lines` enforces `(debit_cents > 0 AND credit_cents = 0) OR (credit_cents > 0 AND debit_cents = 0)` — a single line can never carry both a debit and a credit or zero on both sides.
- **Per-User UI Version & Book Type Separation (`ADR-0009`):** `bookType` (`PERSONAL` vs. `BUSINESS`) is a system-level accounting property in `erp.db`, whereas `uiProfile` (`SIMPLIFIED_PERSONAL` = *Regular View*, `FULL_ACCOUNTING` = *Accountant View*) and `uiVersion` (`1.0 Kosciuszko` vs. `2.0 Daintree`) are per-user presentation preferences.

### 2.4 Design Decisions Grounded in Completed & Active Devdocs Plans
- **Control Account Enforcement Blueprint** ([control_account_enforcement_implementation_plan.md](../../../devdocs/plans/completed/2026-11-08-control_account_enforcement_implementation_plan.md)): Established the server-side `is_control_account` / `owner_module_key` guards, deterministic `403 CONTROL_ACCOUNT_LOCKED` contract, audited override metadata on `journal_entries`, and standardized `/reconciliation/control-tie-out` verification.
- **Parallel Ledgers / Multiple Accounting Bases** ([2026-12-21-entry-books-parallel-ledgers-plan.md](../../../devdocs/plans/2026-12-21-entry-books-parallel-ledgers-plan.md)): Defines the additive `books.db` v7 → v8 ledger-group architecture and mirroring engine so a single entity can maintain parallel statutory/tax/management accounting bases without duplicating operational subledgers.

---

## 3. Jurisdictional & Legal Compliance Rules

### 3.1 Legal & Statutory Framework
- **Record integrity and retention controls:** Immutable journal lines, reversal history, SHA-256 audit-chain records and versioned BAS snapshots support integrity and auditability. They do not by themselves establish compliance with statutory record-retention periods. Retention, legal holds, disposal, export and evidence availability must be governed by jurisdiction, record type and applicable law; the system must not claim a universal 5–7 year period.
- **Accounting standards boundary:** Books provides double-entry journals, core ledger reports, tax-code provenance and FX data structures. Those capabilities do not establish IFRS/AASB compliance. Financial-reporting accrual basis, cash-flow classification, foreign-currency recognition/translation, complete statements and disclosures must be implemented and verified against the applicable framework and reporting period. See Section 3.3 and the linked IFRS/AASB Conformance Specification.

### 3.2 Per-Jurisdiction Behaviour Matrix

The fiscal-year values below are defaults only, not a determination of the reporting entity's statutory reporting period. The GST/VAT tax period, financial reporting period and income-tax year are distinct concepts and must not be conflated. BAS labels and reporting methods are selected from an effective-dated jurisdictional profile, not a fixed universal template.

| Jurisdiction | Fiscal Year Default | Tax System & Codes | Reporting & Statutory Specifics |
| :--- | :--- | :--- | :--- |
| **Australia (`AU`)** *(Primary Baseline)* | Common default `1 Jul – 30 Jun`; actual entity reporting year is configurable and may require a substituted accounting period | `GST` (`1000 bps` = 10%), `GST_FREE` (0%), `INPUT_TAXED` (0%), `BAS_EXCL` (0%), `CAP` (Capital Acquisitions) | BAS reporting profile must select the applicable Simpler BAS, full reporting or instalment method and period. Simpler BAS generally uses G1, 1A and 1B; full reporting has additional labels such as G2, G3, G10 and G11. Cash/non-cash GST basis is a separate, eligibility-controlled ATO setting. A hashed BAS snapshot proves snapshot integrity, not ATO lodgement/acceptance. `AUD` formatting (`en-AU`). |
| **New Zealand (`NZ`)** | `1 Apr – 31 Mar` (`fiscal_year_start_month = 4`) | `GST` (`1500 bps` = 15%), Zero-rated, Exempt | Parameterised via `tax_settings.jurisdiction = 'NZ'` and GST return summary periods. |
| **United Kingdom (`UK`)** | `6 Apr – 5 Apr` / `1 Apr – 31 Mar` | `VAT` (`2000 bps` = 20%, Reduced 5%, Zero, Exempt) | Parameterised via `tax_settings.jurisdiction = 'UK'`, `tax_label = 'VAT'`, Making Tax Digital (MTD) box mapping. |
| **United States (`US`)** | `1 Jan – 31 Dec` (`fiscal_year_start_month = 1`) | Configurable Sales Tax (`rate_bps`), `default_price_mode = 'exclusive'` | Non-recoverable sales tax (`is_recoverable = 0`) supported in `tax_codes`; state/county nexus codes. |
| **European Union (`EU`) / Generic** | Configurable (`1–12`) | Custom `tax_codes` + `tax_code_versions` | Standard/reduced/zero/reverse-charge VAT rates, intrastat/SAF-T export compatibility. |

### 3.3 IFRS / AASB compliance status and non-claims

**Entry.Books must not be represented as IFRS- or AASB-compliant general-purpose financial reporting at the current audited baseline.** The authoritative [IFRS & AASB Conformance Specification](../ifrs-and-aasb-conformance.md) records zero standards fully conformant at its audited baseline and tracks live defects, partial implementations, non-conformant standards and explicit scope decisions. That document, not this module overview, is the standard-by-standard source of truth. The remediation programme is tracked by [#1337](https://github.com/chrissherlock/entry/issues/1337).

The following boundaries are mandatory:

- **Accrual basis:** IFRS/AASB general-purpose financial statements are prepared on the accrual basis except for cash-flow information. The ledger-level accounting_method cash setting must not be treated as a statutory reporting-framework selector or as evidence of IFRS/AASB compliance.
- **Cash-basis GST:** The ATO permits eligible entities to account for GST on a cash basis, subject to current eligibility and method rules. This determines the GST reporting period for sales/purchases; it is not permission to prepare IFRS/AASB general-purpose financial statements on a cash basis. Eligibility and thresholds must be effective-dated and configurable from authoritative tax rules, not hardcoded as permanent constants. See the [ATO GST accounting-method guidance](https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/accounting-for-gst-in-your-business/choosing-an-accounting-method).
- **AASB Tier 2:** Eligible Tier 2 reporting under AASB 1053/AASB 1060 is a simplified-disclosure regime. It retains applicable Australian Accounting Standards recognition and measurement requirements; it is not a separate cash or tax measurement basis and does not automatically require a parallel ledger. The exact [AASB 1060 compilation](https://standards.aasb.gov.au/aasb-1060-aug-2025) and entity eligibility must be selected for the reporting period.
- **IFRS 18 / AASB 18:** The reporting layer must support the applicable presentation categories, defined profit-or-loss subtotals, management-defined performance measure disclosures, aggregation/disaggregation and transition/comparative requirements. See [IFRS 18](https://www.ifrs.org/issued-standards/list-of-standards/ifrs-18-presentation-and-disclosure-in-financial-statements/) and [AASB 18](https://www.aasb.gov.au/admin/file/content105/c9/AASB18_06-24.pdf). IFRS 18 and AASB 18 generally apply for annual periods beginning on or after 1 January 2027; AASB 18 has a later 1 January 2028 commencement for specified not-for-profit private/public sector entities and superannuation entities. These requirements are not satisfied by the current basic P&L report or static account cash-flow buckets.
- **Accounting policies, estimates and prior-period errors:** [IAS 8](https://www.ifrs.org/issued-standards/list-of-standards/ias-8-basis-of-preparation-of-financial-statements/) / AASB 108 distinguish changes in accounting policies, changes in accounting estimates and prior-period errors, with different transition and retrospective/prospective treatments. An ordinary reversing journal is not a substitute for the required classification, retrospective restatement or transition disclosures where applicable.
- **Income tax:** [IAS 12](https://www.ifrs.org/issued-standards/list-of-standards/ias-12-income-taxes/) / [AASB 112](https://standards.aasb.gov.au/aasb-112-sep-2023) require current and deferred tax accounting based on taxable profit, tax bases and temporary differences, subject to the standards' recognition rules. A BAS worksheet, tax-code table or tax-purpose ledger does not implement deferred tax. Ownership and contracts between Books and Entry.Tax must be explicit; until verified, Books must report this capability as unsupported.
- **Foreign currency:** [IAS 21](https://www.ifrs.org/issued-standards/list-of-standards/ias-21-the-effects-of-changes-in-foreign-exchange-rates/) / [AASB 121](https://standards.aasb.gov.au/aasb-121-oct-2023) require more than storing transaction currency and an FX rate. The applicable framework governs initial recognition at the transaction-date rate; subsequent remeasurement of monetary items at the closing rate; historical or measurement-date rates for non-monetary items; exchange differences and their required profit-or-loss/OCI treatment; and foreign-operation translation and net-investment treatment. The 2027 Australian reporting profile must also capture the [AASB 2025-4 amendments](https://standards.aasb.gov.au/sites/default/files/2025-12/AASB2025-4_12-25_0.pdf) to AASB 121/AASB 129 addressing lack of exchangeability, effective for annual reporting periods beginning on or after 1 January 2027. The one-functional-currency-per-Bookkeeping-System rule is an Entry product boundary, not a universal accounting principle; a foreign operation may have a different functional currency without being a separate legal entity. This limitation must remain explicit until a supported foreign-operation contract exists.
- **Cash flows and full statements:** [IAS 7](https://www.ifrs.org/issued-standards/list-of-standards/ias-7-statement-of-cash-flows/) / AASB 107 and IFRS 18/AASB 18 impose classification, reconciliation, presentation and disclosure requirements beyond balancing journals or assigning an account to an operating/investing/financing bucket. A complete reporting package also requires applicable OCI, changes in equity, comparative information and notes. The current report set is a core operational reporting capability, not proof of a complete GPFS package.
- **Record retention and BAS:** Hash-chain integrity and a stored BAS snapshot do not prove statutory retention compliance, successful electronic lodgement or regulator acceptance. Those require separate retention policies, complete source lineage, lodgement authority and acknowledgement evidence.

Do not use the words “compliant”, “statutory financial statements”, “lodged”, or “audit-ready” as a product claim unless the relevant standard/obligation has passed the promotion gates in the Conformance Specification.

---

## 4. Inputs, Outputs, Business Logic & State Machines

### 4.1 Inputs & Outputs
| Direction | Channel | Payload / Artefact |
| :--- | :--- | :--- |
| **Input** | Manual UI (`/v2/#books`) | Expense, Income, Transfer, Multi-line Manual/Adjusting Journal, Recurring Templates, Opening Balances, Period Close |
| **Input** | Trusted Satellite Modules | Signed `POST /api/v1/ledger-events` (with `Idempotency-Key` + HMAC), including fixed Stock movement compensation events that reverse only the exact original Books journal |
| **Input** | Canonical Commands | `POST /api/v1/accounting/commands` (`journal.post_external`, `journal.reverse`, etc.) |
| **Input** | Bank / Receipt Files | CSV / QIF / MT940 statements (`ADR-0017`), PDF/Image receipts via Tesseract OCR |
| **Output** | Authoritative GL | Balanced `journal_entries` + `journal_lines` in `books.db` |
| **Output** | Core Ledger Reports (not a complete GPFS package) | Trial Balance, Balance Sheet, Income Statement, cash-flow reports, Equity, Account Ledger and Dimensional Profitability; statutory presentation/disclosure completeness is governed by Section 3.3 and the Conformance Specification |
| **Output** | Statutory & Audit Artefacts | Lodged BAS Snapshot (SHA-256), Tamper-Evident Audit Chain Export, Signed Webhooks |

#### 4.1.1 Stock historical-cost revaluation contract (#1205 AC-03.1)

Books recognises the versioned `STOCK_INVENTORY_COST_REVALUED` contract in the canonical live ledger-event envelope (`eventVersion: 1`), but does not yet post it. Until the dedicated receiver and compensation logic are delivered, Books rejects it with non-retryable `422 STOCK_COST_REVALUATION_NOT_IMPLEMENTED`; it must never fall through to configurable generic Posting Rules.

Each event represents one affected posted issue movement. Its payload carries two distinct original posting pairs:
- `correctedMovementBooksEventId` / `correctedMovementJournalEntryId`: the original Books inbox event and journal for the Stock movement being corrected.
- `affectedIssueBooksEventId` / `affectedIssueJournalEntryId`: the original Books inbox event and journal for the affected sale/count-issue movement being revalued.

The event also binds the correction ID, replay UUID, item, both Stock movement IDs, both original event types, costing method, recorded/recalculated integer-cent issue cost and signed delta. All cost cents use the resolved ledger's functional currency, which Books derives from authenticated ledger context rather than a caller-supplied payload field. The delta must equal recalculated minus recorded; positive increases issue cost, negative decreases it, and zero is forbidden. The envelope idempotency key binds correction ID, replay UUID and affected issue movement ID. Entity, ledger and Stock module-instance scope are established from authenticated Books request context and signed producer proof, never caller-supplied payload fields. Books independently validates both original event/journal pairs and the proposed delta before any future compensation journal can be constructed.


### 4.2 Process Workflow & Lifecycle State Machines

#### End-to-End Journal Posting Activity Workflow (UML Activity)
```mermaid
flowchart TD
    Start(["Actor Submits Entry\n(UI Form or Satellite Event)"]) --> Auth{"Authenticated &\nOperational Duty?"}
    Auth -- "No / Admin Duty" --> Reject403["403 Forbidden\n(Three-Tier SoD)"]
    Auth -- "Yes" --> Period{"entry_date >\nlock_through_date?"}
    Period -- "No (Closed)" --> Reject423["423 PERIOD_LOCKED\n(nonRetryable: true)"]
    Period -- "Yes" --> Balance{"SUM(Dr) === SUM(Cr)\n& >= 2 lines?"}
    Balance -- "No" --> Reject400["400 UNBALANCED_JOURNAL"]
    Balance -- "Yes" --> Ctrl{"Touches Locked\nControl Account?"}
    Ctrl -- "Yes, no override" --> RejectCtrl["403 CONTROL_ACCOUNT_LOCKED"]
    Ctrl -- "No / Trusted Producer /\nAudited Override" --> Gov{"4-Eyes Approval\nRequired?"}
    Gov -- "Yes (Maker Handoff)" --> Pending["Create approval_requests\n(Status: Pending Approval)"]
    Pending --> Approve{"Independent Checker\n(maker differs from checker)"}
    Approve -- "Approved" --> Commit["Atomic SQLite Transaction:\nINSERT journal_entries + journal_lines\n+ SHA-256 audit_logs"]
    Approve -- "Rejected" --> Rejected["Marked Rejected\n(No GL Impact)"]
    Gov -- "No (Single Owner /\nTrusted Event)" --> Commit
    Commit --> Done(["201 Created\n{ journalEntryId }"])
```

#### Journal Entry Lifecycle
```mermaid
stateDiagram-v2
    [*] --> PendingApproval : 4-Eyes required (approval_requests)
    [*] --> Posted : Direct post, trusted event, or Single Owner
    PendingApproval --> Posted : Independent approver signs off
    PendingApproval --> Rejected : Approver rejects
    Rejected --> [*]
    Posted --> Reversed : Void via inverse reversal entry
    Posted --> Locked : Fiscal period closed
    Reversed --> Locked : Fiscal period closed
    Locked --> [*]
```
- **Forbidden Transitions:** Posted journals can NEVER be hard-deleted (`DELETE /api/v1/journal-entries/:id` is blocked/replaced by reversal) or have their `journal_lines` mutated in place (enforced by SQLite triggers). Reversing an already-reversed entry is rejected (`assertReversalOrigin`).

#### Fiscal Period Lifecycle
```mermaid
stateDiagram-v2
    [*] --> Open : Period created
    Open --> SoftClosed : Closing checklist complete
    SoftClosed --> HardClosed : Period lock or Year-End Close
    HardClosed --> [*] : Immutable (423 PERIOD_LOCKED)
```

### 4.3 Numeric Precision, Currency & Rounding Rules
- **Money:** Integer cents (`INTEGER`, e.g., `AUD 12.50` = `1250`). Aggregate journal-cent bounds enforced (`#295`).
- **Tax Rates:** Integer basis points (`rate_bps`, `0..10000`, where `1000` = `10.00%`).
- **Tax Split Math (`src/models/accounting/posting-rules.js` & `BigInt`):**
  - *Tax-Inclusive:* `taxCents = roundHalfUp(grossCents * rateBps / (10000 + rateBps))`; `netCents = grossCents - taxCents`.
  - *Tax-Exclusive:* `taxCents = roundHalfUp(netCents * rateBps / 10000)`; `grossCents = netCents + taxCents`.
- **Multi-Currency / FX (`#61`):** Functional currency stored in `debit_cents`/`credit_cents`; original transaction currency preserved in `tx_currency`, `tx_amount_cents`, `fx_rate`, `fx_rate_date`, `fx_rate_source`, and `fx_rounding_cents`. These fields are provenance inputs, not proof of full IAS 21/AASB 121 compliance. The applicable framework determines transaction-date recognition, closing-rate remeasurement of monetary items, historical/measurement-date treatment of non-monetary items, exchange-difference recognition and foreign-operation translation.
- **Zero-Drift Invariant:** Every transaction commits inside SQLite `runInTransaction` only if `SUM(debit_cents) === SUM(credit_cents)` and `COUNT(lines) >= 2`.

### 4.3.1 Ledger Functional Currency & Multi-Ledger Boundaries

- **Authoritative scope:** `books.base_currency` belongs to the Bookkeeping System, which represents one legal/accounting entity. It is the authoritative functional-currency source for ledgers created within that system.
- **Canonical identity:** The Catalog system/tenant Books database is the Bookkeeping System and legal/accounting-entity boundary; Core `book_id` is a governance scope, not a separate legal entity or ledger owner. The canonical system-level Core `books` row is keyed by the Catalog system slug and bound to its immutable ERP GUID. Its `base_currency` governs every ledger in that Books database. Additional Core book scopes within the same Catalog system must not establish a divergent currency. Catalog `systems.currency` is a mirror of Core `books.base_currency`, not a separate authority. Each tenant Books database needs a local immutable identity/currency snapshot derived from the canonical system-level Core book so database constraints can enforce ledger currency equality without cross-database reads. A missing or inconsistent Core/Catalog/Books identity fails closed; do not use caller-supplied currency or an AUD fallback.
- **Provisioning and first-ledger reservation:** The trusted Catalog system-creation request establishes the canonical system-level Core book row (keyed by the Catalog system slug) and its initial currency before the primary ledger is created. A dedicated Core currency-change service may change that currency only while the binding is `PROVISIONING` and before a durable first-ledger reservation exists; it updates the Core binding and canonical `books.base_currency` in one Core transaction. Catalog then acquires a durable `FIRST_LEDGER_PROVISIONING` reservation in `core_system_currency_operations` before it creates, copies or restores a tenant Books database. The reservation is bound to the system slug, ERP GUID, path-generation ID and currency, is idempotent for the same identity, and blocks both service and direct-SQL currency changes until/after first-ledger completion. Core sets `first_ledger_created` only after the Books ledger write and identity/currency checks succeed; activation requires the matching reservation. The reservation is retained as durable evidence. Primary, secondary and tutorial ledgers inherit the same persisted functional currency. A different currency requires a separate Bookkeeping System. The cross-database sequence is coordinated by Catalog's path-generation ID, ERP GUID and request-fingerprint-bound idempotency operation. The generation remains unpublished until Core, the local Books identity snapshot, primary ledger and Catalog metadata agree. Failure uses existing ownership-aware cleanup and manual-repair fencing; no cross-database ACID transaction is claimed. Existing mismatches fail closed and are never silently reconciled by overwriting currency.
- **Cross-database provisioning/recovery:** Catalog, Core and tenant Books are separate SQLite databases; no distributed ACID transaction is assumed. Catalog's path-generation ID is the durable outer operation identity and must be bound idempotently to the canonical Core system book (system slug + immutable ERP GUID). The generation remains unpublished until Core `books.base_currency`, a Books-local immutable system identity/currency snapshot, the primary ledger currency and Catalog `systems.currency` agree. The Books-local snapshot lets same-database SQLite triggers enforce ledger equality without cross-file reads. Catalog currency is a mirror copied only after Core and Books agree.
- **Failure and restart:** Persist each provisioning stage against the same generation and request fingerprint. If Core state has been written, do not run ordinary path cleanup that retires the Catalog generation while leaving an orphan Core binding. Resume the same generation or fence it for `manual_repair`; retire only after cleanup evidence covers both Core state and all Catalog path claims. A durable per-system currency-operation reservation serializes first-ledger creation with permitted pre-first-ledger currency changes; pending operations block competing writes, and the first-ledger lock is committed only after the Books ledger write is confirmed. Ambiguous or mismatched state fails closed.
- **Creation snapshot:** Each new ledger snapshots the Bookkeeping System's base currency into `ledgers.currency`. That persisted value is the ledger's functional currency and is immutable after creation.
- **Persistence enforcement:** Every ledger insert must match the Books-local functional-currency anchor. Any update that changes `ledgers.currency` is rejected by the database trigger, including direct SQL and administrative writes; unrelated ledger metadata updates remain available. The v6-to-v7 migration installs the guards but leaves historical Books currency `UNBOUND` rather than inferring or relabelling it from a setting or default. Clone/restore may rebind the target system identity through the dedicated helper, but that operation does not change functional currency or remove the ledger-currency guard. The current product supports no in-place functional-currency correction, including privileged, administrative, migration or restore paths. A discrepancy discovered after the first-ledger boundary must be resolved through a separately governed Bookkeeping System and an auditable opening/transition treatment; existing ledgers are never relabelled. Any future in-place correction capability requires a separate approved design, explicit impact analysis, authorization and audit contract.
- **Authoritative ledger resolution:** `resolveLedger` and `listLedgers` return the persisted `ledgers.currency` only after validating it against the Books-local functional-currency anchor. They never substitute `DEFAULT_CURRENCY`, Catalog defaults or current settings for a missing value. Missing/unbound authority, invalid persisted currency or disagreement with the anchor fails closed with a stable resolver error.
- **Same-system multi-ledger rule:** All ledgers within one Bookkeeping System share the same functional currency. Parallel ledgers may represent different accounting bases (for example statutory, management or tax books), but they do not provide different functional currencies.
- **Multiple entities and currencies:** A separately governed legal/accounting entity with a different functional currency is represented by a separate Bookkeeping System, with its own base currency and ledgers. This is the current product boundary, not a universal IAS 21/AASB 121 rule: a foreign operation (including a branch) may have a functional currency different from the reporting entity without being a separate legal entity. Such cases remain unsupported until a foreign-operation accounting and translation contract is designed and verified.
- **Foreign-currency transactions:** A ledger may record transactions denominated in currencies other than its functional currency. The transaction currency and FX-rate provenance are retained, while journal amounts are measured in the ledger's functional currency. Full IAS 21/AASB 121 compliance additionally requires initial recognition at the transaction-date rate; closing-rate retranslation of monetary items; historical/measurement-date rates for non-monetary items as applicable; recognition of exchange differences in the required location; and foreign-operation translation/OCI treatment. The stored FX fields alone do not prove these rules are implemented.
- **Consolidation:** Group reporting may translate each Bookkeeping System's financial statements into a presentation currency and recognise applicable translation differences. This does not convert or relabel the source ledgers.
- **Base-currency freeze:** `books.base_currency` may change only through the dedicated Core service before the first-ledger provisioning reservation is acquired. Once Catalog reserves first-ledger provisioning—or once the first ledger exists—ordinary changes are rejected. This early reservation closes the cross-database interval in which the Books database is being created/copied/restored but Core has not yet committed `first_ledger_created`. A different functional currency requires a separately governed Bookkeeping System.
- **Ledger immutability:** Each persisted `ledgers.currency` value remains immutable after creation. No base-currency change rewrites or relabels an existing ledger.
- **Payroll:** Payroll resolves functional currency from the specific active Books ledger. It must not use a company-wide presentation currency, a different entity's currency or a client-supplied default.

This is the boundary defined by [ADR-0002](../../adr/0002-accounting-entity-and-ledger-boundaries.md) and the [Payroll functional-currency contract](../../../devdocs/architecture/payroll-functional-currency-contract.md).

### 4.4 Period Locking, Concurrency & Cutover Calibration
- **Period Lock (`423 PERIOD_LOCKED`):** Any posting with `entry_date <= ledgers.lock_through_date` (evaluated in date-only `YYYY-MM-DD`, never vulnerable to UTC midnight drift `#90`) or inside a closed `fiscal_periods` range is rejected with HTTP `423` (`code: 'PERIOD_LOCKED'`, `nonRetryable: true`).
- **Concurrency:** SQLite WAL mode + savepoint-safe `runInTransaction` + unique `idempotency_key` constraints prevent double-posting on retries or concurrent requests.
- **Cutover & Onboarding (`/onboarding`):** `POST /api/v1/opening-balances` posts a single balanced `entry_type = 'opening'` entry against *Opening Balance Equity* while enforcing control-account guards (`#77`).

---

## 5. Accounting Processes & Posting Rules

> **Authoritative Cross-Module Register:** For all 12 modules' producer status and event contracts, see [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

### 5.1 What Are Posting Rules? (Plain-English Primer)

A **Posting Rule** is a deterministic **translation template** (`Business Event → Balanced Double-Entry Journal`) that tells `Entry.Books` *which* accounts to Debit (`Dr`), *which* accounts to Credit (`Cr`), and *how* to split tax (such as GST or VAT) whenever a real-world business event occurs.

#### Why Posting Rules Exist (Decoupling Operations from the Chart of Accounts)
Operational modules (like `Entry.Payables`, `Entry.Loan`, or `Entry.Stock`) know *what happened in the real world* — for example, *"a \$110.00 office-supplies bill was approved"* or *"the bank accrued \$2,742.18 of mortgage interest"*. They should **not** hardcode chart-of-account numbers like `"debit 5100, credit 2000"`, because:
1. **Every organisation customises its Chart of Accounts:** Company A might book office supplies to `5100 Office Supplies`, while Company B uses `6240 General Admin`.
2. **Tax rules vary by registration and jurisdiction:** A GST-registered Australian business splits a \$110.00 bill into \$100.00 Expense + \$10.00 GST Paid (`2110`), whereas a non-GST-registered sole trader or personal household expenses the full \$110.00.
3. **Single Financial Authority (`ADR-0001`):** Keeping account resolution inside `Entry.Books` guarantees that no satellite can bypass control-account guards, period locks, or `SUM(Dr) === SUM(Cr)` validation.

Instead, a satellite emits a **semantic event** (e.g., `event_type = 'loan.interest_accrued'`, `amount_cents = 274218`), and `Entry.Books` applies the matching **Posting Rule** to derive the exact balanced `journal_lines`.

#### Anatomy of a Posting Rule
Every configurable rule in `posting_rules` specifies four things:
- **Trigger (`event_type` + `role_scope`):** Which business event activates this rule (for example, `loan.interest_accrued` or `stock.shrinkage`).
- **Debit & Credit Account Targets (`debit_account_id`, `credit_account_id`):** Which actual accounts in this tenant's Chart of Accounts receive the Left (`Dr`) and Right (`Cr`) lines.
- **Tax Treatment (`tax_mode`, `tax_rate_bps`, `tax_account_id`):** Whether the event carries `NONE`, `TAX_INCLUSIVE`, or `TAX_EXCLUSIVE` tax, and which tax account (`2100 GST Collected` or `2110 GST Paid`) receives the computed tax line.
- **Reversal & Audit Provenance:** How the entry unwinds if voided, plus an immutable link from the resulting `journal_entries` row back to the originating `ledger_events_inbox` event.

> **Configurable Rules vs. Complex Event Handlers:** Straightforward 2-line and 3-line events (such as loan accruals, stock adjustments, or standard expenses) are driven by configurable rows in `posting_rules`. Complex multi-line events (such as mixed GST/GST-free Receivables invoices, exact partial credit-memo tax reversals, or AASB 16 lease derecognition) use dedicated **versioned Books event handlers** that still resolve semantic account roles without hardcoding chart numbers.

### 5.2 Native `Entry.Books` Posting Rules

| Workflow / Event | Debit Account Role(s) | Credit Account Role(s) | GST Variant (`gstRegistered = true`) | Reversal / Void |
| :--- | :--- | :--- | :--- | :--- |
| **Quick Expense** (`POST /api/v1/journal-entries`) | Expense Category (`expense`) | Bank / Cash / Credit Card (`asset` or `liability`) | Optional tax code splits net Expense + `Dr GST Paid (Input Credit)` | Inverse reversal entry (`entry_type = 'reversal'`) |
| **Quick Income** (`POST /api/v1/journal-entries`) | Bank / Cash (`asset`) | Income Category (`income`) | Optional tax code splits net Income + `Cr GST Collected` | Inverse reversal entry |
| **Inter-Account Transfer** (`POST /api/v1/journal-entries`) | Destination Account (`asset` or `liability`) | Source Account (`asset` or `liability`) | `BAS_EXCL` / No GST | Inverse reversal entry |
| **Multi-Line Manual / Adjusting Journal** (`POST /api/v1/journal-entries`) | Explicit line debits (`SUM(Dr) === SUM(Cr)`) | Explicit line credits (`SUM(Dr) === SUM(Cr)`) | Per-line `tax_code_id` splits net + GST automatically | Inverse reversal entry (supports `auto_reverse` on next period start) |
| **Opening Balances** (`POST /api/v1/opening-balances`) | Opening Assets (`asset`) + balancing Equity if Liabilities > Assets | Opening Liabilities (`liability`) + Opening Balance Equity (`equity`) | None (`opening`) | Adjusting / reversal entry |
| **Year-End Close** (`POST /api/v1/fiscal-years/close`) | All Income accounts (zeroed out); Retained Earnings if net loss | All Expense accounts (zeroed out); Retained Earnings if net profit | None (`closing`, tagged `SYSTEM_CLOSE`) | Audited reversing close |
| **Configurable Posting Rules** (`posting_rules` → `POST /api/v1/ledger-events`) | Resolved `debit_account_id` (plus `tax_account_id` if purchase GST) | Resolved `credit_account_id` (plus `tax_account_id` if sales GST) | `TAX_INCLUSIVE` or `TAX_EXCLUSIVE` via `tax_rate_bps` | Event-specific reversal contract |

### 5.3 Worked Numerical Examples

#### Example A — Business Expense with 10% GST Inclusive (`AUD 110.00` Office Supplies paid from Business Bank)
- `grossCents = 11000`, `rateBps = 1000` (10%) → `taxCents = round(11000 * 1000 / 11000) = 1000` (`$10.00`), `netCents = 10000` (`$100.00`).

| Account | Type | Debit | Credit |
| :--- | :--- | :---: | :---: |
| `5100` Office Supplies | Expense | `$100.00` | — |
| `2110` GST Paid (Input Credit) | Asset / Contra-Liab | `$10.00` | — |
| `1000` Business Bank Account | Asset | — | `$110.00` |
| **Total (Balanced)** | | **`$110.00`** | **`$110.00`** |

#### Example B — Reversing an Erroneous `$250.00` Rent Entry
- Original Entry `#42`: `Dr Rent Expense $250.00` / `Cr Bank $250.00`.
- Reversal Entry `#43` (`entry_type = 'reversal'`, `reverses_entry_id = 42`; Entry `#42` updated with `voided_by_entry_id = 43`):
  - `Dr Bank $250.00` / `Cr Rent Expense $250.00`. Net impact = `$0.00`, full audit trail preserved.

### 5.4 Control Account Tie-Out Formula
For every module-owned control account (e.g., `ACCOUNTS_PAYABLE`, `ACCOUNTS_RECEIVABLE`, `NOVATED_PACKAGING_POOL` — the fixed Novated opening-pool asset role):
$$\text{GL Control Balance (Books)} - \text{Subledger Open Balance (Satellite)} = 0 \text{ cents}$$
Verified via `GET /api/v1/reconciliation/control-tie-out` (`ADR-0006`, `#78`, `#79`, `#1119`). `NOVATED_PACKAGING_POOL` is a fixed opening-balance asset control role, not the operational Leasing profile-pool balance; operational pool rows do not enter this GL tie-out unless a separate accepted accounting contract establishes a corresponding subledger balance.

- **API-only subledger bridge (`#1119`):** Books queries all 10 supported control-account subledgers (`entry.lease`, `entry.books.ar`, `entry.loan`, `entry.treasury`, `entry.investments`, `entry.assets`, `entry.books.ap`, `entry.pay`, `entry.projects`, and `entry.stock`) exclusively over HTTP (`GET /api/v1/reconciliation/control-balances`) via `src/models/ledger/subledger-balance-client.js`. Direct in-process `app.erpApps.*` calls are prohibited. `entry.tax` is explicitly excluded (`UNSUPPORTED_MODULE`) because Tax owns no reconcilable subledger control-balance endpoint.
- **Fail-closed tie-out & ownership integrity (`#1119`):** `computeControlAccountTieOut` validates returned `moduleKey`, `ledgerId`, `moduleGuid`, `asOfDate`, and finite integer cents, and never fabricates zero for missing or failed adapters. `summary.overallStatus` fails closed (`OUT_OF_BALANCE` > `INVALID_OWNERSHIP` > `SCOPE_MISMATCH` > `SUBLEDGER_UNAVAILABLE` > `STALE_DATA` > `UNLINKED` > `TIMING_DIFFERENCE` > `IN_BALANCE`). `resolvePostingControlAccount` rejects drifted `accounts.owner_module_key` / `owner_module_guid`, and `diagnoseControlAccountOwnershipIntegrity` reports orphaned, drifted, or inactive control-account mappings while classifying manual non-control accounts separately.
- **Stock historical correction tie-out (`#1205 AC-04.7`):** The final Books `INVENTORY_ASSET` control-account balance must equal the Stock `entry.stock` HTTP subledger balance to the cent after the corrected source movement contribution and all affected-issue compensation journals are posted. The correction's conservation proof is `Σ downstream issue cost deltas + ending inventory value delta = corrected source movement cost contribution`; equivalently, Books' Inventory Asset movement (`source contribution − Σ issue cost deltas`) must equal Stock's ending-inventory value delta. FIFO and moving weighted-average cases are verified separately. A matching GL/subledger number is not sufficient if the correction operation is still pending, rejected or dead-lettered. `OUT_OF_BALANCE`, `SUBLEDGER_UNAVAILABLE`, `STALE_DATA`, `SCOPE_MISMATCH`, `UNLINKED` and `INVALID_OWNERSHIP` remain non-success outcomes.

---

## 6. Database Schema & Persistence Architecture

### 6.1 Database Topology
- **File:** `data/systems/<slug>.db` (`PRAGMA user_version = 7`, `journal_mode = WAL`, `foreign_keys = ON`).
- **Migrations:** Forward-only in `src/models/ledger/db.js`; writes `<db>.pre-v<N>.bak` before upgrading (`3e206f77`). Downgrading binary against newer schema fails fast with `SCHEMA_NEWER_THAN_APP`.

### 6.2 Core Entity-Relationship Diagram

```mermaid
erDiagram
    ledgers ||--o{ accounts : "contains"
    ledgers ||--o{ journal_entries : "contains"
    ledgers ||--o{ posting_rules : "configures"
    ledgers ||--o{ tax_codes : "defines"
    ledgers ||--o{ fiscal_periods : "tracks"
    accounts ||--o{ journal_lines : "debited_or_credited"
    journal_entries ||--|{ journal_lines : "composed_of"
    journal_entries ||--o| ledger_events_inbox : "originated_from"
    tax_codes ||--o{ tax_code_versions : "effective_dated"
    tax_codes ||--o{ journal_lines : "classifies"
```

### 6.3 Column-Level Schema Tables (Core Financial Tables)

#### `ledgers`
| Column | SQL Type | Nullable / Default | Constraints / FK | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | PK `AUTOINCREMENT` | Primary Key | Ledger identifier (default `1`) |
| `name` | `TEXT` | `NOT NULL` | `UNIQUE COLLATE NOCASE` | Human ledger name |
| `currency` | `TEXT` | `NOT NULL DEFAULT 'AUD'` | ISO-4217 code | Functional reporting currency |
| `fiscal_year_start_month` | `INTEGER` | `NOT NULL DEFAULT 7` | `CHECK (1..12)` | Start month of financial year (7 = July AU) |
| `accounting_method` | `TEXT` | `NOT NULL DEFAULT 'accrual'` | `CHECK ('accrual','cash')` | Legacy cash/accrual behaviour setting only; not the authoritative reporting-framework or statutory compliance profile |
| `lock_through_date` | `TEXT` | `NOT NULL DEFAULT ''` | `YYYY-MM-DD` | Rejects postings on/before this date (`423`) |
| `is_archived` | `INTEGER` | `NOT NULL DEFAULT 0` | `CHECK (0,1)` | Archive flag |
| `created_at` | `TEXT` | `NOT NULL` | UTC ISO-8601 | Creation timestamp |

**Reporting-framework profile gap:** The current ledger schema has no authoritative, effective-dated reporting-framework/disclosure profile. The legacy accounting_method field cannot identify IFRS versus AASB, reporting entity type, Tier 1 versus Tier 2 eligibility, the applicable standards edition, early adoption, transition requirements or accounting-policy elections. These must be designed and persisted before Books can select a statutory reporting package or make a framework-compliance claim.

#### `accounts`
| Column | SQL Type | Nullable / Default | Constraints / FK | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | PK `AUTOINCREMENT` | Primary Key | Account ID |
| `ledger_id` | `INTEGER` | `NOT NULL` | `FK -> ledgers(id) CASCADE` | Owning ledger |
| `code` | `TEXT` | `NOT NULL` | `UNIQUE(ledger_id, code)` | Account code (e.g. `1000`, `5100`) |
| `name` | `TEXT` | `NOT NULL` | — | Display name |
| `type` | `TEXT` | `NOT NULL` | `CHECK ('asset','liability','equity','income','expense')` | Five-class account type |
| `parent_account_id` | `INTEGER` | `NULL` | `FK -> accounts(id) SET NULL` | Hierarchical CoA parent |
| `subtype` | `TEXT` | `NOT NULL DEFAULT ''` | — | Sub-classification (e.g. `bank`, `current_asset`) |
| `is_contra` | `INTEGER` | `NOT NULL DEFAULT 0` | `CHECK (0,1)` | Contra account flag |
| `normal_balance` | `TEXT` | `NOT NULL DEFAULT ''` | `CHECK ('','debit','credit')` | Explicit normal side |
| `cash_flow_bucket` | `TEXT` | `NOT NULL DEFAULT ''` | `CHECK ('','cash','operating','investing','financing','none')` | Reporting hint only; not sufficient by itself to satisfy IAS 7/AASB 107 classification, reconciliation or disclosure requirements |
| `is_non_cash` | `INTEGER` | `NOT NULL DEFAULT 0` | `CHECK (0,1)` | Non-cash adjustment flag (e.g. depreciation) |
| `is_active` | `INTEGER` | `NOT NULL DEFAULT 1` | `CHECK (0,1)` | Soft-deactivation flag |
| `is_control_account` | `INTEGER` | `NOT NULL DEFAULT 0` | `CHECK (0,1)` | Control account lock (`ADR-0006`) |
| `owner_module_key` | `TEXT` | `NULL` | Indexed | Owning canonical module (e.g. `entry.books.ap`) |
| `owner_module_guid` | `TEXT` | `NULL` | — | Owning module instance GUID |
| `allow_manual_override` | `INTEGER` | `NOT NULL DEFAULT 1` | `CHECK (0,1)` | Whether audited override is permitted |
| `is_system` | `INTEGER` | `NOT NULL DEFAULT 0` | `CHECK (0,1)` | Protected system account |
| `access_tier` | `TEXT` | `NOT NULL DEFAULT 'general'` | `CHECK ('general','payroll','banking','executive')` | Confidentiality scoping tier (`UX Stage 4.4`) |

#### `journal_entries` (Append-Only Financial Header)
| Column | SQL Type | Nullable / Default | Constraints / FK | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | PK `AUTOINCREMENT` | Primary Key | Journal Entry ID (`journalEntryId`) |
| `ledger_id` | `INTEGER` | `NOT NULL` | `FK -> ledgers(id) CASCADE` | Owning ledger |
| `entry_date` | `TEXT` | `NOT NULL` | `YYYY-MM-DD` | Effective accounting date |
| `description` | `TEXT` | `NOT NULL` | — | Narration / memo |
| `entry_type` | `TEXT` | `NOT NULL DEFAULT 'standard'` | `CHECK ('opening','standard','adjusting','reversal','closing')` | Accounting entry class |
| `reverses_entry_id` | `INTEGER` | `NULL` | `FK -> journal_entries(id)` | Original entry reversed by this entry |
| `voided_by_entry_id` | `INTEGER` | `NULL` | `FK -> journal_entries(id)` | Reversal entry that voided this entry |
| `void_reason` | `TEXT` | `NOT NULL DEFAULT ''` | — | Reason for reversal |
| `source_channel` | `TEXT` | `NOT NULL DEFAULT 'MANUAL_UI'` | — | Origin (`MANUAL_UI`, `LEDGER_EVENT`, `SYSTEM_CLOSE`, etc.) |
| `source_module_key` | `TEXT` | `NULL` | — | Originating canonical module key |
| `override_category` / `override_reason` / `override_authorized_by` | `TEXT` | `NULL` | — | Control-account override provenance |
| `created_by_user_id` / `created_by_username` | `INTEGER` / `TEXT` | `NULL` / `''` | `FK -> users(id) SET NULL` | Posting actor attribution |
| `created_at` | `TEXT` | `NOT NULL` | UTC ISO-8601 | Immutable creation timestamp |

#### `journal_lines` (Immutable Financial Lines — Trigger-Protected)
| Column | SQL Type | Nullable / Default | Constraints / FK | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | PK `AUTOINCREMENT` | Primary Key | Line ID |
| `entry_id` | `INTEGER` | `NOT NULL` | `FK -> journal_entries(id) CASCADE` | Parent journal |
| `account_id` | `INTEGER` | `NOT NULL` | `FK -> accounts(id) RESTRICT` | Target GL account |
| `debit_cents` | `INTEGER` | `NOT NULL DEFAULT 0` | `>= 0` + XOR `CHECK` with `credit_cents` | Debit in functional integer cents |
| `credit_cents` | `INTEGER` | `NOT NULL DEFAULT 0` | `>= 0` + XOR `CHECK` with `debit_cents` | Credit in functional integer cents |
| `memo` | `TEXT` | `NOT NULL DEFAULT ''` | — | Line-level narration |
| `department_id` | `INTEGER` | `NULL` | `FK -> departments(id)` | Dimensional tag |
| `tx_currency` / `tx_amount_cents` / `fx_rate` / `fx_rate_date` / `fx_rate_source` / `fx_rounding_cents` | `TEXT` / `INTEGER` / `REAL` | `NULL` | `books.db v4+` (`#61`) | Original transaction currency & FX audit provenance |
| `tax_code_id` / `tax_code_version_id` / `tax_rate_bps` / `net_amount_cents` / `tax_amount_cents` | `INTEGER` | `NULL` / `0` | `FK -> tax_codes(id)` (`ADR-0015`) | Frozen effective-dated tax provenance |

#### `posting_rules`, `ledger_events_inbox`, `ledger_events_rejections`, `tax_codes`, `tax_code_versions`
- **`posting_rules`:** `(id, ledger_id, module_key, event_type, role_scope, tax_treatment, debit_account_id, credit_account_id, tax_account_id, tax_rate_bps, description_template, is_active, priority, created_by, updated_by, created_at, updated_at)` with `UNIQUE(ledger_id, module_key, event_type, role_scope, tax_treatment)`.
- **`ledger_events_inbox`:** `(id, idempotency_key UNIQUE, event_type, source_system, entity_id, ledger_id, external_ref, request_id, payload_hash, journal_entry_id FK RESTRICT, created_at)`.
- **`ledger_events_rejections`:** Durable dead-letter audit of rejected inbound events `(id, idempotency_key, event_type, source_system, error_code, error_message, http_status, created_at)`.
- **`tax_code_versions`:** Append-only effective-dated tax definitions protected by `BEFORE UPDATE` and `BEFORE DELETE` abort triggers (`ADR-0015`).

> **Retired Legacy Tables Notice (`#159`, `#553`):** `books.db` still contains legacy tables from pre-satellite alpha versions (`bills`, `invoices`, `inventory_items`, `payroll_runs`, `contacts`, `purchase_orders`) for backward read/migration compatibility only. **Never write new operational features to these tables** — use the dedicated satellite modules instead.

---

## 7. Outbox, Inter-Module Flows & Event Contracts

`Entry.Books` is the **Authoritative Consumer (Inbox)** of trusted module events rather than a satellite outbox producer.

### 7.1 Satellite-to-Books Event Sequence (`ADR-0010`, `ADR-0018`)

```mermaid
sequenceDiagram
    participant Sat as Satellite Module<br/>(e.g. Entry.Payables)
    participant Out as Satellite Outbox<br/>(transactional)
    participant Books as Entry.Books<br/>POST /api/v1/ledger-events
    participant Rules as Posting Rules Engine &<br/>Control Guards
    participant GL as books.db<br/>(inbox + journal)

    Sat->>Out: Commit domain state + outbox row atomically
    Out->>Books: Dispatch signed HMAC payload + Idempotency-Key
    Books->>Books: Verify HMAC producer identity & idempotency_key
    alt Duplicate Idempotency-Key (same payload_hash)
        Books-->>Out: 200 OK { eventId, journalEntryId, idempotentReplay: true }
    else Period Locked / Invalid Tax / Control Violation
        Books->>GL: Record in ledger_events_rejections
        Books-->>Out: 400/409/423 { error, code, nonRetryable: true }
    else Valid New Event
        Books->>Rules: Resolve Posting Rule / Fixed Handler
        Rules->>GL: Atomic INSERT ledger_events_inbox + journal_entries + journal_lines
        Books-->>Out: 201 Created { eventId, journalEntryId }
    end
```

### 7.2 Authoritative 3-Identifier Reconciliation Contract
Every cross-module journal maintains **three distinct IDs** (never conflated):
1. `sourceOutboxId` (owned by satellite)
2. `eventId` / `ledgerEventId` (`ledger_events_inbox.id` in `Entry.Books`)
3. `journalEntryId` (`journal_entries.id` in `Entry.Books`)

### Projects-to-Books receiver contract (#1181 AC-03/AC-04.2)

- **`PROJECT_COST_ALLOCATED` v2:** validates project/WBS/cost-entry identity, currency, source module/record/Books-event identity, allocation identity/revision and optional correction linkage. Books locates the accepted source event/journal in the same ledger, allows cumulative signed split allocations up to recognised gross supplier cost (source expense plus related input-tax debit for Payables invoices), and reclassifies to the Projects-owned CIP/WIP control account or project cost expense by crediting the source expense and related input-tax lines without posting a second cash/AP/inventory/payroll credit. Payables-originated costs (#1115) use the accepted `PAYABLES_INVOICE_POSTED` source; reversal corrections swap the original journal directions. v1 is compatibility-only.
- **`PROJECT_BILLABLE_WIP_ACCUMULATED`:** eligible `ACCUMULATE_CLIENT_WIP` cost fact; Books debits the Projects-owned WIP/contract-asset control account and credits the source cost account.
- **`PROJECT_BILLABLE_WIP_RELEASED`:** validates accumulation reference and release <= accumulated; Books debits cost of sales/expense and credits Projects-owned WIP control account.
- **`PROJECT_POC_REVALUED`:** validates `valuationPeriod`/`asOfDate`, COST_TO_COST measurement, revision and mutually exclusive contract asset/liability; Books posts contract asset or contract liability against project contract revenue.
- **Fail-closed receiver checks:** unregistered schema/version pair, wrong producer namespace, invalid currency/schema, source posting not found/amount mismatch, invalid PoC period/position, excess release, retired `PROJECT_WIP_RECOGNIZED`, duplicate idempotency-key conflict and correction-target validation. Durable accepted responses provide `ledger_event_id` + `journal_entry_id` acknowledgements.
- **Control-balance reconciliation:** Books queries Projects `GET /api/v1/reconciliation/control-balances` over the #1119 API-only HTTP bridge for ledger/entity-scoped `PROJECT_WIP` and `PROJECT_CONTRACT_LIABILITY` balances. Pending/failed outbox facts are carried in `pendingOutboxNetCents`; dead-letter rejects are excluded. `test/integration/cross-module/projects-books-control-balance-reconciliation.test.js` verifies normal, pending, rejected, corrected, reversed and stale/scope/unavailable cases.

### Assets-to-Books receiver contract (#1180)

- **Events:** `ASSET_CAPITALIZED`, `ASSET_DEPRECIATION_POSTED`, `ASSET_IMPAIRED`, `ASSET_DISPOSED`, each with optional correction/reversal linkage (`originalEventId`, `reversalOfLedgerEventId`, `correctionSequence`).
- **Journal treatment:** when an Assets-owned active control asset account matching `FIXED_ASSETS_NBV` exists, capitalization debits it, depreciation credits it, impairment credits it, and disposal credits net book value (with proceeds/loss/gain/disposal-cost lines) so one control account tracks net book value. Legacy fallback accounts remain when no owned control exists.
- **Reversal:** a reversal event references `reversalOfLedgerEventId`; Books locates the original accepted event/journal in the same ledger and swaps every original debit/credit line exactly. Missing or invalid target fails closed; duplicate keys remain idempotent.
- **Reconciliation:** Books queries Assets `GET /assets/api/v1/reconciliation/control-balances` via the #1119 API-only bridge for ledger/entity-scoped `FIXED_ASSETS_NBV`, including pending outbox net for capitalization/depreciation/impairment/disposal and reversal signs. Mounted evidence: `test/integration/cross-module/assets-books-lifecycle-boundary.test.js` (lifecycle, acknowledgements, idempotency, reversal, pending timing difference, dead-letter OUT_OF_BALANCE, stale/scope/unavailable).

### Leasing-to-Books receiver contract (#1178)

- **Producer identity and schema:** Books requires the signed `entry.lease` module producer and selects the exact active `(eventType, eventVersion)` immutable schema. Caller-supplied journal lines, trust flags or unknown fields fail closed. The signed producer is verified before any inbox or journal mutation.
- **`LEASE_MODIFIED_OR_REMEASURED`:** fixed Books-owned handler covering modification, CPI and AASB 121 FX variants. Modification lines derive from `liabilityAdjustmentCents`, `rouAdjustmentCents` and `pnlGainLossCents` against Entry.Lease-owned ROU and lease liability control accounts plus a Books-selected gain/loss account. CPI derives the same ROU/liability movement from `liabilityAdjustmentCents` and rejects zero-effect events. FX remeasurement adjusts the lease liability and Books-selected FX gain/loss account using `unrealizedFxGainLossCents`. Configurable posting rules cannot override the handler.
- **`LEASE_LIABILITY_RECLASSIFIED`:** fixed handler posting the current portion from the non-current lease liability control account to the current lease liability control account. Books resolves both accounts from its own Entry.Lease control-account mapping and ignores `journalLinesSpec` for account selection. Missing, ambiguous or identical current/non-current accounts fail closed.
- **`LEASE_CASUALTY_OR_TERMINATED`:** fixed early-termination handler that debits the lease liability, credits the ROU asset, recognises the net gain or loss, and credits a Books-selected settlement clearing/cash account for any implied termination penalty. Negative penalty or increasing adjustments fail closed.
- **Legacy `lease.*` events:** Books continues to use the role-sensitive deterministic legacy handler with control-account ownership checks. Legacy route reversal posts an exact swapped journal linked to the original event.
- **Fail-closed codes:** inconsistent payload facts return `422` with `LEASE_REMEASUREMENT_PAYLOAD_INVALID`, `LEASE_RECLASSIFICATION_PAYLOAD_INVALID` or `LEASE_TERMINATION_PAYLOAD_INVALID`; missing/ambiguous control accounts return `LEASE_*_CONTROL_ACCOUNT_REQUIRED` / `_AMBIGUOUS`; untrusted producers return `403 UNTRUSTED_EVENT_PRODUCER`.
- **Reconciliation:** Books queries Leasing `GET /api/v1/reconciliation/control-balances` through the reconciliation bridge for `LEASE_LIABILITY`, optional split `LEASE_LIABILITY_CURRENT`/`LEASE_LIABILITY_NON_CURRENT`, `ROU_ASSET` and `NOVATED_PACKAGING_POOL`, with per-role pending outbox net. Pending compatible events produce `TIMING_DIFFERENCE` with zero unexplained variance; rejected dead-letters produce `OUT_OF_BALANCE`.
- **Evidence:** `test/integration/books/leasing-enterprise-ledger-events.test.js` and `test/integration/cross-module/leasing-books-posting-contract-e2e.test.js`.

### Loan-to-Books control-role contract (#1298)

- **Admitted roles:** Books resolves `loan.borrowings_current` and `loan.borrowings_non_current`, both owned by `entry.loan`, liability class, non-contra, scope `ledger, entity`, cardinality `1` per scope with effective-dated assignments (#1298, accepted by #598).
- **Producer authority boundary:** `LOAN_LIABILITY_RECLASSIFIED` and `LOAN_MODIFIED_OR_EXTINGUISHED` facts drive Books-owned journal derivation. Books resolves role assignments and ignores producer `journalLinesSpec` instructions. The modification contract uses immutable version 3 business facts with current and non-current maturity splits. Version 2 remains legacy compatibility only. Version 1 modification events are rejected with `LOAN_MODIFICATION_V2_REQUIRED`.
- **Reconciliation:** Books tie-out compares the two role balances with Loan `GET /api/v1/reconciliation/control-balances`; `loan.borrowings_current + loan.borrowings_non_current` must equal total carrying borrowing liability with pending outbox timing adjustment. Missing, ambiguous or identical current/non-current assignments fail closed.
- **Status:** Role admission is complete under #1298. Books handler branches for both Loan events are implemented under #1112. Reclassification uses the two admitted roles and Books auto-reversal. Modification v3 journals derecognise and recognise the current and non-current liability carrying amounts, settlement consideration and gain or loss. Producer idempotency uses operation keys and canonical payload fingerprints. Material modifications require a distinct checker approval.

---

## 8. Permissions, Permission Sets & Capability Graph

### 8.1 `Entry.Books` Capability Registry (`src/models/auth/permission-graph.js`)

| Capability Key | Kind | Control Role | Implicit Prerequisites (`G_dep`) | Data Scope | UI Slots |
| :--- | :---: | :---: | :--- | :---: | :--- |
| `books:account:lookup` | `lookup` | `observer` | — | — | *(backend-only)* |
| `books:account:read` | `read` | `observer` | `books:account:lookup` | `account_tier` | `books.tab.accounts` |
| `books:account:manage` | `admin` | `custodian` | `books:account:read` | `account_tier` | `books.action.manage_coa` |
| `books:tax_code:lookup` | `lookup` | `observer` | — | — | *(backend-only)* |
| `books:journal:lookup` | `lookup` | `observer` | — | — | *(backend-only)* |
| `books:journal:read` | `read` | `observer` | `books:journal:lookup` | `account_tier` | `books.tab.transactions`, `books.tab.reports` |
| `books:journal:create` | `write` | `maker` | `books:journal:read`, `books:account:lookup`, `books:tax_code:lookup` | — | `books.action.new_transaction` |
| `books:journal:approve` | `approve` | `checker` | `books:journal:read` | — | `books.action.approve_journal` |
| `books:journal:void` | `write` | `checker` | `books:journal:read` | — | `books.action.void_journal` |
| `books:period:manage` | `admin` | `checker` | `books:journal:read` | — | `books.tab.period_close` |

### 8.2 Transitive Closure Diagram (`G_dep`)
```mermaid
flowchart LR
    JC["books:journal:create\n(maker)"] --> JR["books:journal:read\n(observer)"]
    JC --> AL["books:account:lookup"]
    JC --> TL["books:tax_code:lookup"]
    JA["books:journal:approve\n(checker)"] --> JR
    JV["books:journal:void\n(checker)"] --> JR
    PM["books:period:manage\n(checker)"] --> JR
    JR --> JL["books:journal:lookup"]
    AM["books:account:manage\n(custodian)"] --> AR["books:account:read"]
    AR --> AL
```

### 8.3 Actor & Use-Case Interaction Diagram (UML Use-Case)

```mermaid
flowchart LR
    subgraph Actors["Human & System Actors"]
        Solo["Solo Owner\n(Personal / Single-Owner)"]
        Maker["Operator / Bookkeeper\n(Maker)"]
        Checker["Finance Manager\n(Checker / Approver)"]
        Viewer["External Auditor\n(Viewer)"]
        Admin["Tenant Admin Duty\n(IAM & Config Only)"]
        Sat["11 Satellite Modules\n(HMAC Signed Producers)"]
    end

    subgraph UseCases["Entry.Books Workflows"]
        UC1["Record Expense / Income /\nTransfer / Manual Journal"]
        UC2["Approve / Reject / Void\n(Reversing Entry)"]
        UC3["Close Fiscal Period &\nYear-End Close"]
        UC4["View Financial Statements &\nScoped Account Ledger"]
        UC5["Configure Posting Rules &\nManage CoA / Tax Codes"]
        UC6["Post Trusted Subledger\nLedger Events (Inbox)"]
    end

    Solo --> UC1
    Solo --> UC2
    Solo --> UC4
    Maker --> UC1
    Maker --> UC4
    Checker --> UC2
    Checker --> UC3
    Checker --> UC4
    Viewer --> UC4
    Admin --> UC5
    Admin -. "BLOCKED (Three-Tier SoD)" .-> UC1
    Sat --> UC6
```

### 8.4 Operational Tiers & Specialist Domain Roles (`sod-conflict-matrix.js`)
- **Standard Tiers:** `none` → zero access · `viewer` → `:read` only · `operator` → `:read` + `maker` writes (`books:journal:create`) · `approver` → `:read` + `checker` (`books:journal:approve`, `books:journal:void`, `books:period:manage`) · `owner` → all `books:*` capabilities.
- **Specialist Domain Roles:** `journal_preparer` (Maker), `journal_approver` (4-Eyes Checker), `control_overrider` (Audited Control-Account Override).

---

## 9. Segregation of Controls, Roles & Duties (SoD) — And How It Drives UI/UX

### 9.1 Three-Tier Duty Isolation (`ADR-0005`)
- **Platform Catalog Admin:** Zero access to tenant `Entry.Books` ledger data.
- **Tenant Admin Duty (`activeDuty === 'admin'`):** Strictly isolated to IAM, Settings, Posting Rules configuration, and Diagnostics. `resolveActorCapabilities()` returns **zero** `books:*` capabilities and hides `Entry.Books` from the `/v2/` sidebar (`3b8547b3`). Attempting to call `/api/v1/accounts` or `/api/v1/journal-entries` returns `403`.
- **Tenant Operational Duty (`activeDuty === 'operator'`):** Executes day-to-day bookkeeping and reporting according to module grants.

### 9.2 Governance Mode Behaviour Matrix

| Governance Mode | Maker + Checker Role Overlap | Journal Posting Handoff (`handoffMode`) | Self-Approval Allowed? |
| :--- | :--- | :--- | :---: |
| **`SINGLE_OWNER`** *(1 user / Solo)* | Allowed (`INFORMATIONAL` notice) | `direct_post` (posts immediately) | Yes |
| **`TWO_PARTY_FOUR_EYES`** *(2 co-owners)* | Allowed (`INFORMATIONAL` notice) | `checker_or_releaser` (4-Eyes at transaction level) | **No** (`created_by !== approved_by`) |
| **`DUAL_DUTY_MAKER_CHECKER`** *(3+ team)* | **Blocked** (`BLOCKING` SoD conflict) | `maker_handoff` for Operators / `checker_or_releaser` for Approvers | **No** (static + dynamic separation) |

### 9.3 Key SoD Rules (`G_sod`) & How They Drive UI/UX
- **Intra-Module (`books:journal:create` conflicts with `books:journal:approve` / `books:journal:void`):**
  - *Operator (Maker only):* Sees `+ Expense`, `+ Income`, `+ Transfer`; submits entries for approval when 4-Eyes is active; never sees `Approve` or `Void` buttons.
  - *Approver (Checker only):* Sees pending approvals and `Approve` / `Void` actions; `+ Expense / + Income / + Transfer` CTAs are hidden.
  - *Viewer:* Read-only tables and reports; all mutation buttons omitted.
- **Cross-Module (`SOD-HIGH-03`):** Payables Operator + Books `control_overrider` is blocked under strict governance so an AP clerk cannot override the AP control account.
- **Data-Scope Masking (`accounts.access_tier`):** Users without `payroll` or `executive` tier clearance see restricted journal lines replaced with a balanced masked contra line in the ledger and Trial Balance.

---

## 10. REST API Surface & Functional Mapping

All endpoints live under `/api/v1/*`, require session/token authentication, enforce `X-Requested-With: fetch` on mutations, and emit `X-Request-Id` trace correlation (`ADR-0014`).

| Method & Path | Functional Purpose | Auth / Permission | Idempotency | Request / Response Summary | Key Errors |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `GET /api/v1/ledgers` | List active ledgers | `ledger.view` | — | `200 { ledgers }` | `401`, `403` |
| `GET /api/v1/accounts` | List Chart of Accounts (`access_tier` scoped) | `ledger.view` | — | `200 { accounts }` | `401`, `403` |
| `POST /api/v1/accounts` | Create GL account | `accounts.manage` or Admin Duty | — | `{ code, name, type, parentAccountId, accessTier }` → `201` | `400`, `409` |
| `GET /api/v1/accounts/:id/ledger` | Account register & running balance | `ledger.view` | — | `200 { account, lines, openingBalanceCents, closingBalanceCents }` | `403`, `404` |
| `GET /api/v1/journal-entries` | List journals (`access_tier` masked) | `ledger.view` | — | Query: `ledgerId`, `limit`, `from`, `to` → `200 { entries }` | `401`, `403` |
| `POST /api/v1/journal-entries` | Post balanced double-entry journal | `journal.create` | Optional `Idempotency-Key` | `{ entryDate, description, lines: [{ accountId, debitCents, creditCents }] }` → `201` | `400`, `403`, `422`, `423` |
| `POST /api/v1/journal-entries/:id/reverse` | Void via immutable reversing journal | `journal.void` | Optional | `{ reason, reverseDate }` → `201 { reversalEntry }` | `403`, `409`, `423` |
| `POST /api/v1/opening-balances` | Post balanced cutover opening entry | `journal.create` | Optional | `{ asOfDate, lines }` → `201` | `400`, `403`, `423` |
| `GET /api/v1/fiscal-periods` | List fiscal periods & lock state | `ledger.view` | — | `200 { periods }` | `401`, `403` |
| `POST /api/v1/fiscal-years/close` | Execute Year-End Close (`SYSTEM_CLOSE`) | `period.manage` | Yes | `{ fiscalYearEnd, retainedEarningsAccountId }` → `201` | `400`, `409`, `423` |
| `GET /api/v1/posting-rules` | List configured intent-to-GL rules | `ledger.view` or Admin Duty | — | `200 { rules }` | `401`, `403` |
| `POST /api/v1/posting-rules/seed-defaults` | Seed recommended default rules | `accounts.manage` or Admin Duty | Idempotent | `201 { seededCount }` | `403` |
| `POST /api/v1/ledger-events` | Authoritative trusted satellite event inbox | Authenticated + HMAC producer | **Required** `Idempotency-Key` | `{ eventType, sourceSystem, effectiveDate, payload }` → `201 { eventId, journalEntryId }` | `400`, `403`, `409`, `423` |
| `POST /api/v1/module-metadata/resolve` | Published Books ledger/tax metadata query for Receivables (#1031 AC-08.1) | Authenticated + Receivables HMAC + v2 security envelope (`books:metadata:read`) | **Required** `Idempotency-Key` | `{ ledgerId, entityId, effectiveDate, taxCodes }` → `200 { ledgerId, entityId, effectiveDate, functionalCurrency, taxVersions }` | `400`, `403`, `404`, `503` |
| `POST /api/v1/accounting/commands` | Execute canonical accounting command | Command-scoped RBAC | **Required** | `{ commandType, payload }` → `200/201` | `400`, `403`, `423` |
| `GET /api/v1/reports/trial-balance` | Trial Balance (as-of date) | `ledger.view` | — | `200 { rows, totalDebitCents, totalCreditCents, isBalanced }` | `401`, `403` |
| `GET /api/v1/reports/balance-sheet` | Balance Sheet (`Assets = Liab + Equity`) | `ledger.view` | — | `200 { assets, liabilities, equity, isBalanced }` | `401`, `403` |
| `GET /api/v1/reports/income-statement` | Profit & Loss (date range) | `ledger.view` | — | `200 { income, expenses, netIncomeCents }` | `401`, `403` |
| `GET /api/v1/reports/cash-flow` / `cash-flow-direct` | Indirect & Direct Cash Flow | `ledger.view` | — | `200 { operating, investing, financing, netChangeCents }` | `401`, `403` |
| `GET /api/v1/tax/bas-worksheet` & `POST /api/v1/tax/bas-snapshots` | Cash/Accrual BAS & immutable SHA-256 lodge | `ledger.view` / `tax.manage` | Yes on lodge | `200` / `201 { snapshot, sha256 }` | `400`, `403`, `409` |

---

## 11. Common Platform Functionality & Shared Infrastructure

- **Money & Precision:** Integer-cent helpers (`src/models/shared/`), `BigInt` tax split arithmetic.
- **CSV & Bank Parsers:** Shared RFC-4180 CSV tokenizer (`ADR-0017`), QIF and MT940 parsers (`18f524d3`).
- **Audit & Observability:** SHA-256 hash-chained `audit_logs`, `requestTracing` correlated spans (`ADR-0014`), redacted structured logging (`#7`).
- **Design System & Theming:** Shared `tokens.css` (AAA 7:1 Light & Dark, zero `#000000`), `palettes.js` (8 user colour schemes with independent Light/Dark preferences), `theme.js` (live OS `prefers-color-scheme` Auto mode).
- **Extensibility:** Scoped Service Principals, one-way `ext.*` capability registration, HMAC-SHA256 signed webhooks (`src/models/integrations/extensibility.js`).

---

## 12. UI/UX Architecture, Wireframes & Role-to-UI Mapping

![Entry.Books v2.0 Daintree Workbench Wireframe](wireframes/entry-books/workbench.svg)

> **Wireframe Callouts:** **①** Role-gated primary CTAs (open full-page inline forms, never cramped modals) · **②** Concise 3-KPI headline strip · **③** Governance & Segregation of Duties control banner.

### 12.1 Canonical Route & Shell Placement
- **Route:** `/v2/#books` (Sidebar group: **Money**; icon: Ledger Book; label: **Everyday Ledger** in Personal / Regular View, **Entry.Books** in Business / Accountant View).
- **Legacy Fallback:** `/` (`public/index.html`) available only when the user switches their personal UI preference to `v1.0 Kosciuszko`.

### 12.2 Primary Workbench Wireframe (Full-Featured Target)

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Entry.Books   [v2.0 Daintree]     [+ Expense] [+ Income] [+ Transfer] [+ Journal Entry]│
│ Authoritative double-entry ledger, Chart of Accounts, financial reports & period close │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────┐ ┌──────────────────────┐ ┌──────────────────────┐             │
│ │ TOTAL ASSETS         │ │ TOTAL LIABILITIES    │ │ NET POSITION         │             │
│ │ $142,500.00          │ │ $38,200.00           │ │ $104,300.00          │             │
│ └──────────────────────┘ └──────────────────────┘ └──────────────────────┘             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Everyday Transactions   Chart of Accounts   Financial Reports   Accounting Operations  │
│ ─────────────────────                                                                  │
│ [ Filter by description, merchant, or reference...           ] [Date Range] [Status]   │
│ DATE        DESCRIPTION                   TYPE        STATUS       AMOUNT              │
│ 2026-12-21  Office Supplies (INV-44)      Standard    [Posted]     $110.00             │
│ 2026-12-20  Client Retainer Payment       Standard    [Posted]   $2,200.00             │
│ 2026-12-19  Month-End Accrual             Adjusting   [Awaiting] $1,500.00             │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 12.3 Split-Pane Chart of Accounts & Full-Page Inline Views

1. **Split-Pane Chart of Accounts (`Chart of Accounts` tab):**
```text
┌─────────────────────────────────────┬────────────────────────────────────────┐
│ ACCOUNT                  BALANCE    │ Selected: 1000 · Business Bank Account │
│ ▸ 1000 Business Bank    $48,200.00  │ Type: Asset · Tier: General            │
│   1200 Accounts Rec.    $12,400.00  │ Control Owner: Entry.Treasury          │
│   2000 Accounts Pay.     $8,150.00  │ [+ New Account] [Edit] [View Register] │
│   5100 Office Supplies   $1,420.00  │ [Recent movements with running balance]│
└─────────────────────────────────────┴────────────────────────────────────────┘
```
2. **Full-Page Inline Multi-Line Journal & Adjusting Entry Composer (`+ Journal Entry`):**
   - Renders full-width inline with `← Back to Entry.Books`, supporting unlimited Dr/Cr lines, per-line Tax Code (`GST`, `GST_FREE`, `INPUT_TAXED`, `BAS_EXCL`), optional Department/Project dimension tags, `entry_type` (`standard` / `adjusting` / `opening`), `auto_reverse` toggle + `reverse_date`, receipt attachment upload + Tesseract OCR autofill, and live `Dr === Cr` balance indicator (submit disabled until balanced).
3. **Interactive Financial Reports Tab (`Financial Reports` tab):**
   - Sub-selector for **Trial Balance**, **Balance Sheet**, **Income Statement (P&L)**, **Cash Flow (Direct & Indirect)**, **Statement of Changes in Equity**, **Dimensional Profitability**, and **Multi-Scenario Budget Variance**, with date-range / as-of-date pickers, comparison period toggle, account drill-down to Account Ledger, and CSV/PDF export.
4. **Accounting Operations Tab (`Accounting Operations` tab):**
   - **Fiscal Periods & Year-End Close:** Period status table (`Open` / `Soft-Closed` / `Hard-Closed`), closing checklist tasks, one-click Period Lock, and guided Year-End Close wizard (`SYSTEM_CLOSE`).
   - **4-Eyes Approval Queue:** Pending journals awaiting independent Checker approval (`Approve` / `Reject` with reason; self-approval disabled with clear explanation).
   - **Posting Rules & Subledger Tie-Out:** Live GL vs. Subledger tie-out status strip + inline Posting Rules editor and `Seed Recommended Defaults` action.
   - **Recurring Templates:** Schedule recurring entries (rent, subscriptions, loan repayments) with preview and run history.

### 12.4 Role-to-UI Mapping Matrix

| Role / Duty | Sidebar Visible? | Visible Tabs | Enabled CTAs | Notes |
| :--- | :---: | :--- | :--- | :--- |
| **Viewer** | Yes | Transactions, CoA, Financial Reports | Export CSV/PDF | Read-only; masked contra lines if `access_tier` restricted. |
| **Operator (Maker)** | Yes | Transactions, CoA, Financial Reports | `+ Expense`, `+ Income`, `+ Transfer`, `+ Journal Entry` | Submits for approval under 4-Eyes; cannot void or close periods. |
| **Approver (Checker)** | Yes | All 4 tabs | Approve / Reject / Void (Reverse) / Period Close | Maker CTAs hidden if no Maker capability. |
| **Owner** | Yes | All 4 tabs | All CTAs | Direct post in `SINGLE_OWNER`; 4-Eyes in `TWO_PARTY_FOUR_EYES`. |
| **Admin Duty** | **No** | Redirects to Administration | None | Strict Three-Tier SoD (`3b8547b3`). |

### 12.5 Personal vs. Business & Regular vs. Accountant View Differences
- **Business System (`bookType = 'BUSINESS'`):** Always uses Accountant View (view-switcher pill hidden in top bar). Shows `Entry.Books`, `Chart of Accounts`, `Financial Reports`, and `Accounting Operations`.
- **Personal System (`bookType = 'PERSONAL'`):** Exposes `Regular View ⇄` / `Accountant View ⇄` pill in top bar. In **Regular View**, renames `Chart of Accounts` → `Categories & Accounts`, simplifies reports to *Spending & Net Worth Summary*, hides `Accounting Operations` (Period Close) and `+ Journal Entry` to reduce cognitive load.

### 12.6 Field-by-Field Form Contracts

#### A. Quick Transaction Drawer (`+ Expense` / `+ Income` / `+ Transfer`)

| Field Label | Input Type | Validation | Default | API Field Mapping (`POST /api/v1/journal-entries`) | Precision |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Mode** | Segmented (`Expense` / `Income` / `Transfer`) | Required | Triggered CTA (`expense`/`income`/`transfer`) | Derives Dr/Cr direction of `lines[0]` & `lines[1]` | — |
| **Date** | `<input type="date">` | Required, `YYYY-MM-DD`, > `lock_through_date` | Today (local) | `entryDate` | Date-only |
| **Description** | `<input type="text">` | Required, trimmed, non-empty | `""` | `description` | UTF-8 |
| **Amount** | `<input type="number" step="0.01" min="0.01">` | Required, `> 0`, finite | `""` | `Math.round(amount * 100)` → `debitCents` / `creditCents` | Exact integer cents |
| **Primary Account** | `<select>` | Required, active account filtered by mode type | First matching account | Expense: Dr `accountId`; Income: Cr `accountId`; Transfer: Dr `accountId` | Integer FK |
| **Secondary Account** | `<select>` | Required, must differ from Primary Account | First matching bank/asset | Expense: Cr `accountId`; Income: Dr `accountId`; Transfer: Cr `accountId` | Integer FK |

#### B. Multi-Line Manual / Adjusting Journal Form (`+ Journal Entry` — Full-Page Inline)

| Field Label | Input Type | Validation | Default | API Field Mapping (`POST /api/v1/journal-entries`) | Precision |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Entry Type** | `<select>` (`standard`, `adjusting`, `opening`) | Required | `standard` | `entryType` | Enum |
| **Entry Date** | `<input type="date">` | Required, > `lock_through_date` | Today (local) | `entryDate` | Date-only |
| **Description / Narration** | `<input type="text">` | Required, non-empty | `""` | `description` | UTF-8 |
| **Auto-Reverse Toggle & Date** | Checkbox + `<input type="date">` | If checked, `reverseDate > entryDate` | Unchecked | `autoReverse`, `reverseDate` | Boolean / Date |
| **Line Account** *(repeatable)* | `<select>` | Required, active non-locked account (or override) | — | `lines[i].accountId` | Integer FK |
| **Line Debit / Credit** *(repeatable)* | `<input type="number" step="0.01" min="0">` | Exactly one side `> 0` per line; `SUM(Dr) === SUM(Cr)` | `0.00` | `lines[i].debitCents`, `lines[i].creditCents` | Exact integer cents |
| **Line Tax Code** *(optional)* | `<select>` | Active tax code as of `entryDate` | None | `lines[i].taxCodeId` | Integer FK |
| **Line Department / Memo** *(optional)* | `<select>` + `<input type="text">` | Optional | `""` | `lines[i].departmentId`, `lines[i].memo` | FK / UTF-8 |
| **Receipt Attachment** *(optional)* | File upload (PDF/PNG/JPG) | Size/MIME validated; optional Tesseract OCR extract | None | `POST /api/v1/journal-entries/:id/attachments` | Binary / OCR |

### 12.7 Empty, Error & Accessibility States
- **Empty State:** *"No transactions recorded yet. Use + Expense, + Income, or + Transfer above to add your first entry."* (Never stuck on `Loading…`).
- **Accessibility & CSP:** `>= 7:1` AAA contrast across all 8 colour schemes (Light & Dark), `>= 44×44px` hit targets, `tabular-nums` on all currency columns, Escape-to-close + focus return on drawers, zero inline `onclick=`.

---

## 13. Failure Modes, Error Catalogue & Operational Diagnostics

| HTTP | Error Code | Root Cause | User-Facing Recovery Guidance |
| :---: | :--- | :--- | :--- |
| `400` | `UNBALANCED_JOURNAL` | `SUM(debit_cents) !== SUM(credit_cents)` or `< 2` lines | *"Debits and credits must match before posting."* |
| `403` | `CONTROL_ACCOUNT_LOCKED` | Manual write to a module-owned control account without override | *"This account is managed automatically by `<Module>`. Record the transaction there, or use an authorised override."* |
| `403` | `ADMIN_DUTY_OPERATIONAL_FORBIDDEN` | Operational ledger endpoint called under Admin Duty | *"Switch to Operational Duty in the top bar to view or record ledger transactions."* |
| `409` | `IDEMPOTENCY_PAYLOAD_MISMATCH` | Reused `Idempotency-Key` with different payload hash | *"A different transaction was already submitted with this reference. Refresh and retry with a new key."* |
| `409` | `ALREADY_REVERSED` | Attempt to reverse a journal that already has `voided_by_entry_id` | *"This entry has already been reversed."* |
| `423` | `PERIOD_LOCKED` | `entry_date <= lock_through_date` or closed fiscal period (`nonRetryable: true`) | *"This accounting period is closed. Choose an open date or record an adjusting entry in the current period."* |

- **Diagnostics:** `GET /api/v1/erp/diagnostics` reports `Entry.Books` health (`ok`), schema `v7`, and links to Tenant Request Traces (`/request-traces.html`) filtered by `module=entry.books`.

---

## 14. Test & Verification Matrix

The tests below prove the specific technical invariants described in each row. They do not establish compliance with an IFRS/AASB standard or a complete general-purpose financial-statement package. Standard-level conformance is governed by the [IFRS & AASB Conformance Specification](../ifrs-and-aasb-conformance.md), including its live defect ledger and promotion gates.

| Suite | File Path | What It Proves |
| :--- | :--- | :--- |
| **Core Ledger & Integrity** | `test/integration/books/ledger-core-lifecycle.test.js`, `ledger-integrity.test.js` | Double-entry balancing, account balances, opening balances |
| **Immutability & Period Lock** | `test/integration/books/ledger-immutability-triggers.test.js`, `books-period-lock-code.test.js`, `period-lock-reversal-commands.test.js` | SQLite immutability triggers, `423 PERIOD_LOCKED`, UTC midnight lock boundary, reversal origin |
| **Control Accounts & Tie-Out** | `test/integration/cross-module/control-account-enforcement.test.js`, `test/integration/books/control-account-schema.test.js` | `ADR-0006` control account locks, override auditing, subledger tie-out |
| **Ledger Events & Posting Rules** | `test/integration/books/ledger-events-http-authority.test.js`, `ledger-event-idempotency-replay.test.js`, `test/integration/cross-module/posting-rules-engine.test.js` | HMAC producer trust, idempotent replay, `BigInt` GST split, rule resolution |
| **Tax, BAS & Jurisdictions** | `test/integration/books/bas-snapshots-and-cash-gst.test.js`, `tax-engine-jurisdictions.test.js` | Selected indirect-tax presets, effective-dated tax-code versions and BAS snapshot hash integrity; not proof of statutory lodgement/acceptance or IAS 12/AASB 112 compliance |
| **Access-Tier Scoping & SoD** | `test/integration/accounting/account-access-tier-scoping.test.js`, `test/unit/auth/permission-graph.test.js` | Masked contra lines (`Dr === Cr`), Admin Duty SoD isolation |
| **v2 UI & Migrations** | `test/unit/ui/ux-stage3-4-books-treasury-v2.test.js`, `test/migrations/books/v5-to-v6-current-schema-upgrade.test.js` | `/v2/#books` CSP safety, schema `v5 → v7` upgrade |

```bash
# Fast Books verification command
node --test test/unit/books/*.test.js test/unit/ui/ux-stage3-4-books-treasury-v2.test.js test/integration/accounting/account-access-tier-scoping.test.js
```

---

## 15. Non-Goals, Boundaries & Future Extension Points

- **Explicit Non-Goals (Owned Elsewhere):**
  - Operational supplier bills, POs, and 3-way matching belong to **`Entry.Payables`**.
  - Customer master records, credit holds, invoicing, and collections belong to **`Entry.Receivables`**.
  - Bank feeds, virtual sinking-fund buckets, and bank-side settlement belong to **`Entry.Treasury`**.
  - Gross-to-net payslips and STP belong to **`Entry.Pay`**; AASB 16 & novated schedules belong to **`Entry.Lease`**; daily offset interest belongs to **`Entry.Loan`**.
  - Platform-wide Catalog Administration and cross-tenant provisioning belong to **`Catalog Admin`** (`/systems`).
- **Extension Points:**
  - **Custom Dimensions (`departments`, `projects`, `locations`):** Extensible tagging on `journal_lines` powering dimensional profitability without schema churn.
  - **Jurisdiction Packs:** New country tax presets and statutory return mappings plug into `tax_settings`, `tax_codes`, and `tax_code_versions`.
  - **Third-Party Integrations (`ext.*` / `int.*`):** Scoped Service Principals, one-way `ext.*` capability registration, and HMAC-SHA256 signed webhooks for external accounting/BI tools.

---

## 16. Document History

| Version | Date | Summary of Changes | Reference |
| :--- | :--- | :--- | :--- |
| `0.1` | `2026-12-14` | Initial canonical Level 4 module specification for Entry.Books. | `7f824254` |
| `0.2` | `2026-12-19` | Added mixed taxable/GST-free Receivables line rules, exact partial-credit tax reversal, and effective-dated tax provenance. | `#174`, `#181`, `#182` |
| `0.3` | `2026-12-21` | Audited cross-module posting rules and documented Books SQLite schema v6. | `#227`, `070ec595` |
| `1.0` | `2026-12-22` | Upgraded to the Entry.ERP Module Specification Standard exemplar (16-section target contract, 6-diagram UML suite, metadata table, and Document History). | `75f4eff5`, `b35d4ef9`, `318babf7` |
| `1.1` | `2026-12-22` | Added Section 1.2 explaining Debits and Credits with Venetian/Pacioli history, algebraic derivation, bank-statement perspective, and Source → Destination mental model. | `51747fc5` |
| `1.2` | `2026-12-22` | Added Section 1.2 explaining why double-entry accounting is necessary, the failure modes of single-entry bookkeeping, and the concrete benefits it brings to Entry.ERP. | `d7b4539d` |
| `1.3` | `2026-12-22` | Added Section 5.1 plain-English primer explaining what Posting Rules are, why they decouple operations from the Chart of Accounts, and configurable rules vs. complex event handlers. | `bc1806fe` |
| `1.4` | `2026-12-22` | Added plain-English definition and concrete example of a Tie-Out (Subledger / Control Account Tie-Out) to Section 1.4 Glossary. | `main` |
| `1.5` | `2026-12-22` | Embedded Daintree v2 SVG wireframe in Section 12 and enriched Section 2.4 with design decisions from completed/active `devdocs/plans/` blueprints. | `main` |
| `1.6` | `2026-12-28` | Defined Bookkeeping System base-currency authority, immutable per-ledger functional-currency snapshots, same-system multi-ledger currency boundaries, and separate-entity multi-currency consolidation. | `#1013`, `#1014`, ADR-0002 |
| `1.7` | `2026-12-28` | Locked Bookkeeping System base currency after its first ledger to prevent mixed-functional-currency parallel ledgers; different functional currencies require separate Bookkeeping Systems. | `#1014`, ADR-0002 |
| `1.8` | `2026-12-28` | Specified database-enforced ledger functional-currency immutability, fail-closed v6-to-v7 migration, unchanged-currency restore rebinding and the prohibition on ordinary in-place correction. | `#1014`, ADR-0002 |
| `1.9` | `2026-12-28` | Defined the pre-first-ledger Core currency-change service and durable first-ledger provisioning reservation across create, clone and restore. | `#1014`, ADR-0002 |
| `2.0` | `2026-12-28` | Explicitly prohibited in-place functional-currency correction through privileged, administrative, migration and restore paths; different currency requires a separately governed Bookkeeping System. | `#1014`, ADR-0002 |
| `2.1` | `2026-12-28` | Required ledger resolvers to return the persisted functional currency only when it matches the Books authority, and to fail closed rather than substitute a default. | `#1014`, ADR-0002 |
