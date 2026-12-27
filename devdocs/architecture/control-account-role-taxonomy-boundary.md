# Control-Account Role Taxonomy and Module Mapping Boundary

- **Status:** Version 1 consolidated handoff for `#608` canonical catalogue acceptance.
- **Owner:** `#612` — separate canonical Books control-account roles from Payroll and module posting-mapping keys and operational labels.
- **Parent:** `#608` — define the complete canonical control-account role catalogue and cardinality.
- **Accepted inputs:** `#601` (Novated accounting semantics), `#613` (`d6634326`, Payroll reconciliation), `#615` (`595030a7`, Payroll obligation register), `#617`–`#619` (`d1f3eab2`/`b19724eb`/`3c735a6c`), `#614` (`31b0ce79`/`99002cf9`, Leasing and ADR reconciliation), and `#980` (`0f2d2a7b`, shared domain ownership matrix).

## 1. Three-way role taxonomy (`AC-01.1`)

Entry separates three distinct concepts that must never be treated as interchangeable:

| Concept | Authority | Purpose | Example |
|---|---|---|---|
| Canonical Books control-account role | `entry.books` (`#608`) | Governs a ledger balance-sheet control invariant, permitted account class, scope, and cardinality. | `NOVATED_PACKAGING_POOL` (asset), `PAYG_WITHHOLDING_LIABILITY` (liability). |
| Module posting-mapping key | Owning operational module (for example `entry.pay`) | Selects a target Books account for a module journal line at effective date. | `GROSS_WAGES_EXPENSE`, `PRETAX_PACKAGING_CLEARING`. |
| Operational label or metric | Module reporting layer | Describes operational counts, gross payroll, or notification queues. Never a GL control balance. | `payrollRunCount`, `verifiedSameCurrencyGrossCents`. |

**Chart-code rule (`AC-03.2`):** Chart account codes (such as `1260`, `2120`, or `2260`) are illustrative examples only. They never establish canonical role identity or universal default assignment authority.

## 2. Payroll posting-mapping classification (`AC-01.2`, `AC-01.3`, `AC-02`)

Payroll defines eleven posting-mapping keys in `docs/specs/modules/entry-pay.md` (`PR #982`, `b64ccb87`). Mapping keys are never bulk-imported into the Books control-account registry.

| Payroll mapping key | Allowed Books class | Classification | Canonical catalogue disposition |
|---|---|---|---|
| `GROSS_WAGES_EXPENSE` | Expense | Ordinary P&L mapping | Excluded from control-account roles. |
| `EMPLOYER_SUPER_EXPENSE` | Expense | Ordinary P&L mapping | Excluded from control-account roles. |
| `PAYROLL_TAX_EXPENSE` | Expense | Ordinary P&L mapping | Excluded from control-account roles. |
| `LEAVE_EXPENSE` | Expense | Ordinary P&L mapping | Excluded from control-account roles. |
| `NET_PAY_CLEARING` | Liability | Liability control candidate | Candidate `NET_PAY_LIABILITY` for `#608` review. |
| `PAYG_WITHHOLDING_PAYABLE` | Liability | Liability control candidate | Candidate `PAYG_WITHHOLDING_LIABILITY` for `#608` review. |
| `HELP_WITHHOLDING_PAYABLE` | Liability | Liability control candidate | Candidate `HELP_WITHHOLDING_LIABILITY` (or combined statutory) for `#608` review. |
| `SUPER_PAYABLE` | Liability | Liability control candidate | Candidate `SUPERANNUATION_LIABILITY` for `#608` review. |
| `PAYROLL_TAX_PAYABLE` | Liability | Liability control candidate | Candidate `PAYROLL_TAX_LIABILITY` for `#608` review. |
| `PRETAX_PACKAGING_CLEARING` | Liability | Payroll liability mapping | Distinct Payroll liability. Never aliased to `PAYROLL_CLEARING` or `NOVATED_PACKAGING_POOL`. |
| `POSTTAX_PACKAGING_CLEARING` | Liability | Payroll liability mapping | Distinct Payroll liability. Never aliased to `PAYROLL_CLEARING` or `NOVATED_PACKAGING_POOL`. |

**Non-alias prohibition:** `PAYROLL_CLEARING` is excluded from the canonical catalogue. It must never be registered as a canonical role or aliased to `PRETAX_PACKAGING_CLEARING`.

**Reconciliation boundary (`#613` / `#615`):** `GET /api/v1/reconciliation/control-balances` (`d6634326`) never emits `PAYROLL_CLEARING` or cumulative gross payroll as a GL balance. It derives balances strictly from immutable `payroll_obligations` tied to committed Books `journal_lines` and confirmed settlement allocations (`595030a7`), reporting `UNAVAILABLE` or `PENDING` when evidence is incomplete.

## 3. Leasing and Novated role boundary (`AC-01.4`, `AC-01.5`, `AC-03`)

All Leasing specifications, ADR-0006/ADR-0008 addenda, domain models, posting rules, and `src/models/shared/domain-ownership.js` (`#614` PRs `#981`/`#983` and `#980` `0f2d2a7b`) align with accepted `#601` semantics:

| Concept | Owner | Books account class | Boundary |
|---|---|---|---|
| `NOVATED_PACKAGING_POOL` | `entry.books` / `entry.lease` | Asset | Fixed opening-balance asset control role (`LEASE_NOVATED_OPENING_RECORDED`). |
| `NOVATED_RESIDUAL_ASSET` | `entry.books` / `entry.lease` | Asset | Fixed opening-balance deed residual asset control role. |
| Operational profile pool | `entry.lease` | None (operational) | Operational tracking rows only. Never treated as an automatic GL balance. |
| `PRETAX_PACKAGING_CLEARING` | `entry.pay` (ops), `entry.books` (GL) | Liability | Payroll-owned deduction liability. `PAYROLL_DEDUCTION_ACKNOWLEDGED` is operational only. |
| Employer-lessee ROU and Lease Liability | `entry.lease` (ops), `entry.books` (GL) | Asset / Liability | Genuine balance-sheet control candidates for `#608`. Ordinary lease P&L mappings stay excluded. |
| `lease.novated_payroll_clearing`, `lease.novated_pool_clearing` | None (deprecated) | None | Explicitly deprecated in `entry-lease.md`. Never aliased to Payroll or asset roles. |

## 4. Deferred items handed to `#608` (`AC-04`)

Two verified code findings outside `#612`/`#613`/`#614` scope are recorded explicitly for `#608` disposition:

1. **Books tie-out consumer gap (`#613` finding):** `src/app.js` `fetchSubledgerBalances` has no `entry.pay` branch, and `src/models/ledger/control-accounts.js` retains a legacy `PAYROLL_CLEARING` heuristic pattern and marks `UNLINKED` modules `IN_BALANCE`.
2. **Legacy posting-rule presets (`#614` finding):** `src/models/accounting/posting-rule-presets.js` retains admin-seedable `leases.novated.deduction` and `payroll.payroll.net_disbursed` rules with no current producers.
