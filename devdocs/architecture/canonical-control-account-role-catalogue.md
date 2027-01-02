# Canonical Control-Account Role Catalogue

- **Status:** Version 1 authoritative catalogue (ready for `#598` acceptance and `#610` registry implementation).
- **Owner:** `#608` — define the complete canonical control-account role catalogue and cardinality.
- **Parent:** `#598` — define canonical control-account role registry and ledger assignments.
- **Accepted inputs:** `#601` (Novated accounting semantics) and `#612` ([role taxonomy boundary](./control-account-role-taxonomy-boundary.md), `0e7299b8`).
- **Downstream consumers:** `#610` (registry metadata and read-only assignment authority), `#609` (governance audit envelope), and `#611` (governed assignment mutations).

## 1. Authority and identity rules (`AC-02.1`)

Every canonical control-account role is governed by `entry.books` and identified by a stable namespaced `roleId`.

- **No name or code inference:** Runtime code must never infer a canonical role from `MODULE_CONTROL_ACCOUNT_PATTERNS`, account codes, or account names.
- **Canonical owner IDs:** Every owner must be a registered ID in `CANONICAL_MODULE_REGISTRY`, never a UI label or satellite alias.
- **Mapping and label separation:** Module posting-mapping keys and operational reporting metrics are distinct from canonical Books control-account roles per `#612`.

## 2. Admitted canonical control-account roles (`AC-02.2`)

| Canonical `roleId` | Canonical owner | Account class | Contra | Instance GUID required | Scope | Cardinality |
|---|---|---|---|---|---|---|
| `books.ap.accounts_payable_control` | `entry.books.ap` | `liability` | No | No | `ledger` | `1` |
| `books.ar.accounts_receivable_control` | `entry.books.ar` | `asset` | No | No | `ledger` | `1` |
| `treasury.cash_at_bank_control` | `entry.treasury` | `asset` | No | No | `ledger` | `1..N` |
| `payroll.net_pay_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `payroll.payg_withholding_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `payroll.superannuation_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `payroll.payroll_tax_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `payroll.pretax_packaging_clearing_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `payroll.posttax_packaging_clearing_liability` | `entry.pay` | `liability` | No | No | `ledger, entity` | `1` |
| `leasing.novated_packaging_pool_asset` | `entry.lease` | `asset` | No | No | `ledger, entity` | `1` |
| `leasing.novated_residual_asset` | `entry.lease` | `asset` | No | No | `ledger, deed` | `1..N` |
| `leasing.right_of_use_asset` | `entry.lease` | `asset` | No | No | `ledger` | `1..N` |
| `leasing.lease_liability` | `entry.lease` | `liability` | No | No | `ledger` | `1..N` |
| `leasing.lease_liability_current` | `entry.lease` | `liability` | No | No | `ledger` | `1..N` |
| `leasing.lease_liability_non_current` | `entry.lease` | `liability` | No | No | `ledger` | `1..N` |
| `loan.borrowings_current` | `entry.loan` | `liability` | No | No | `ledger, entity` | `1` |
| `loan.borrowings_non_current` | `entry.loan` | `liability` | No | No | `ledger, entity` | `1` |

**Effective-dated assignment rule:** Every admitted role supports effective-dated assignment intervals (`effectiveFrom`, nullable `effectiveTo`). Single-cardinality roles (`1`) allow at most one active assignment per scope at any effective date. Multi-cardinality roles (`1..N`) require explicit unique scope keys (such as bank account ID or deed reference) so assignments never overlap silently.

### 2.1 Loan control-role contract and cardinality decision (#1298, accepted by #598)

**Admitted candidates.** The two admitted roles split the Loan-owned carrying borrowing liability by AASB 101 maturity. Both are liabilities with positive carrying magnitude, no contra treatment, no instance GUID, `ledger, entity` scope and cardinality `1`.

- `loan.borrowings_current`: Current portion of carrying borrowing liability due within 12 months of the as-of date. The full carrying amount is current when an unresolved covenant breach has no waiver on or before that date.
- `loan.borrowings_non_current`: Remaining carrying borrowing liability after the current portion is deducted.

**Candidate disposition matrix.**

| Candidate | Disposition | Rationale |
|---|---|---|
| `loan.borrowings_current` | Admitted | Matches AASB 101 current borrowing presentation and the Loan reclassification payload `currentCents` fact. |
| `loan.borrowings_non_current` | Admitted | Carries the remaining borrowing liability and receives the offsetting side of current/non-current reclassification. |
| Single combined `loan.principal_payable` role | Excluded as canonical role | Retained only as a legacy module posting-mapping key. It resolves to the two admitted maturity roles. Never admit it as a canonical role ID or alias. |
| Producer labels `BORROWINGS_CURRENT` and `BORROWINGS_NON_CURRENT` | Excluded as authority | Business labels inside producer `journalLinesSpec`. Books derives role assignments from typed facts and ignores caller line instructions. |
| `loan.interest_expense`, `loan.establishment_fee_expense` and `loan.extinguishment_gain_loss` | Excluded | Income-statement posting mappings, not balance-sheet control-account roles. |
| Standalone loan interest-payable role | Excluded | The Loan source capitalises accrued interest into carrying principal; no separate accrued interest liability balance exists. |
| Per-facility or per-tranche control roles | Excluded | Facility and tranche identifiers remain Loan operational labels. Books control-account scope is `ledger, entity` with cardinality `1` for each maturity role. |

**Authoritative source balances.** The master-facility path uses `loan_master_facilities`, `loan_tranches` and `loan_tranche_schedules`. Carrying principal equals active schedule closing principal less unamortised establishment fees. Use opening principal before the first period and floor the result at zero. The legacy `loan_facilities` and `loan_daily_schedules.closing_loan_balance` path remains a facility-level source. Include both paths only when facility identity is disjoint. Duplicate identity fails closed.

**Reconciliation invariants.** For ledger `L`, entity `E` and effective date `D`:

- `books.loan.borrowings_current(L,E,D)` equals the sum of current carrying cents for active Loan obligations in that scope at `D`.
- `books.loan.borrowings_non_current(L,E,D)` equals the sum of non-current carrying cents for those obligations at `D`.
- The sum of both role balances equals Loan total carrying borrowing liability `totalCarryingCents(D)`. Pending delivery rows from `loan_events_outbox` adjust timing only. Unexplained variance fails tie-out.
- Values are positive integer cents in the ledger functional currency. Mixed or unmapped currency fails closed. Aggregate by ledger and entity. Never aggregate by chart code, account name or producer line specification.

**Lifecycle coverage.** Opening and drawdown increase non-current carrying unless the obligation is current by maturity or covenant breach. Interest capitalisation increases carrying principal. Principal and partial early repayments reduce carrying in maturity order. Current/non-current reclassification transfers value between the two roles and preserves total carrying liability. An auto-reverse date reverses it on the next day.

**Modification and closure coverage.** Modifications below 10% adjust carrying and recognised gain or loss. Substantial modifications derecognise old carrying into the maturity roles and recognise new carrying with gain or loss. Full settlement, extinguishment and closure bring both role balances to zero. Corrections, reversals and late events preserve effective-date lineage. Books period-lock and fail-closed controls apply.

**Fail-closed exceptions.** Missing, ambiguous or identical current and non-current assignments reject posting. Mismatched ledger or entity scope rejects posting. Negative or overflowing carrying amounts reject posting. A sum mismatch between the two roles and carrying liability rejects posting.

**Other fail-closed exceptions.** Currency mismatch, duplicate facility identity or unresolved late-event mapping reject posting. Surface a reconciliation exception for each rejection. Books never infers a role from account code, name or producer `journalLinesSpec`.

## 3. Explicit exclusion register (`AC-02.3`)

| Excluded item | Reason for exclusion | Future admission threshold |
|---|---|---|
| `MODULE_CONTROL_ACCOUNT_PATTERNS` regexes | Infers roles from account codes and names across unrelated accounting concepts. | Never admitted. Retire regex fallback in `#600`/`#610`. |
| `PAYROLL_CLEARING` | Operational projection label, not a single GL control invariant. | Never admitted or aliased to `payroll.pretax_packaging_clearing_liability`. |
| Payroll expense keys (`GROSS_WAGES_EXPENSE`, `EMPLOYER_SUPER_EXPENSE`, `PAYROLL_TAX_EXPENSE`, `LEAVE_EXPENSE`) | Ordinary income-statement posting mappings, not balance-sheet control accounts. | Never admitted as control-account roles. |
| `lease.novated_payroll_clearing`, `lease.novated_pool_clearing` | Deprecated stale labels contradicting `#601`. | Never admitted or aliased. |
| Operational Novated profile pools | Operational tracking rows owned by `entry.lease`, not GL accounts. | Never admitted without a separate Books accounting contract. |
| Stock inventory, consumable and shrinkage control role candidates | Stock uses explicit Books posting rules and module-owned account mappings. No additional canonical control-account role contract was accepted. | Exclude until a dedicated Stock reconciliation and cardinality contract is approved by `#598`. |
| Investments trade, tax-lot and dividend control role candidates | Investments posts through explicit Books handlers and module posting mappings. Brokerage clearing and tax-lot accounts are not admitted canonical control roles. | Exclude until a dedicated Investments reconciliation and cardinality contract is approved by `#598`. |
| Projects cost, WIP and contract-liability control role candidates | Projects uses explicit source-linked Books posting rules and control-balance reconciliation. No separate canonical control-account role contract was accepted. | Exclude until a dedicated Projects reconciliation and cardinality contract is approved by `#598`. |
| Assets PPE, accumulated-depreciation and disposal control role candidates | Assets posting rules use explicit Books mappings. The former Assets discrepancy does not establish a canonical role contract. | Exclude until a dedicated Assets reconciliation and cardinality contract is approved by `#598`. |
| Tax workpaper and statutory control role candidates | Tax workpapers are not GL control accounts. No Tax module GL control role exists. | Require a dedicated Tax accounting contract approved by `#598` before admission. |
| Chart account codes (`1200`, `1260`, `2000`, `2120`, `2260`) | Illustrative chart examples only. | Never used as canonical role ID or universal assignment default. |

## 4. Registry implementation readiness (`AC-03.1`, `AC-03.2`)

### 4.1 `#610` implementation constraints

1. **Code-owned catalogue:** Store admitted role definitions from Section 2 as immutable code-owned metadata in Books.
2. **Persisted ledger-scoped assignments:** Store assignments keyed by `(ledgerId, roleId, scopeKey, accountId, effectiveFrom)` with append-only history.
3. **Read-only validation API:** Check `roleId` membership, canonical owner ID, account existence, account class, contra flag, `is_control_account = 1`, scope keys, and cardinality without mutating accounts.
4. **Deferred `#612` code findings:** `src/app.js` Books tie-out `entry.pay` dispatch and `src/models/accounting/posting-rule-presets.js` legacy presets remain tracked separately under `#600`/`#598`.

### 4.2 Required negative inference tests for `#610`

| Test ID | Scenario | Expected outcome |
|---|---|---|
| `REG-01` | Account named "Payroll Clearing" with code `2260` has no explicit assignment | Resolver returns unassigned (`null`). Zero regex or code fallback. |
| `REG-02` | Caller passes `PAYROLL_CLEARING` or `lease.novated_payroll_clearing` | Rejected as unknown `roleId`. Zero aliasing. |
| `REG-03` | Expense account assigned to `payroll.payg_withholding_liability` | Rejected for account-class mismatch (`expense` != `liability`). |
| `REG-04` | Second active account assigned to single-cardinality role in same ledger and entity scope | Rejected for cardinality conflict (`1`). |
| `REG-05` | Multi-cardinality `leasing.novated_residual_asset` assigned with missing deed scope key | Rejected for missing required scope key. |
| `REG-06` | Satellite display name (`Entry.Pay`) passed as owner instead of canonical `entry.pay` | Rejected unless normalized through strict `CANONICAL_MODULE_REGISTRY` check. |
