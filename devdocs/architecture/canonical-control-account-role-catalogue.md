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

**Effective-dated assignment rule:** Every admitted role supports effective-dated assignment intervals (`effectiveFrom`, nullable `effectiveTo`). Single-cardinality roles (`1`) allow at most one active assignment per scope at any effective date. Multi-cardinality roles (`1..N`) require explicit unique scope keys (such as bank account ID or deed reference) so assignments never overlap silently.

## 3. Explicit exclusion register (`AC-02.3`)

| Excluded item | Reason for exclusion | Future admission threshold |
|---|---|---|
| `MODULE_CONTROL_ACCOUNT_PATTERNS` regexes | Infers roles from account codes and names across unrelated accounting concepts. | Never admitted. Retire regex fallback in `#600`/`#610`. |
| `PAYROLL_CLEARING` | Operational projection label, not a single GL control invariant. | Never admitted or aliased to `payroll.pretax_packaging_clearing_liability`. |
| Payroll expense keys (`GROSS_WAGES_EXPENSE`, `EMPLOYER_SUPER_EXPENSE`, `PAYROLL_TAX_EXPENSE`, `LEAVE_EXPENSE`) | Ordinary income-statement posting mappings, not balance-sheet control accounts. | Never admitted as control-account roles. |
| `lease.novated_payroll_clearing`, `lease.novated_pool_clearing` | Deprecated stale labels contradicting `#601`. | Never admitted or aliased. |
| Operational Novated profile pools | Operational tracking rows owned by `entry.lease`, not GL accounts. | Never admitted without a separate Books accounting contract. |
| Unverified Loan, Inventory, Investment, Project, and Tax control candidates | Source-backed cardinality and reconciliation contracts are not yet accepted. | Require a dedicated module reconciliation and cardinality contract approved by `#598`. |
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
