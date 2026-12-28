# First-Party Control-Account Role Consumer Migration Register

- **Owner:** `#600` — migrate first-party posting contracts from account heuristics to canonical roles.
- **Parent:** `#489` — make control-account roles independent of chart account codes.
- **Implementation:** `src/models/ledger/control-account-role-resolver.js`, `src/models/ledger/control-accounts.js`, `src/models/accounting/ledger-events.js`, verified in `test/integration/books/control-account-role-resolver.test.js`.

## 1. Current-main consumer audit (`AC-01.1`)

`rg -n "MODULE_CONTROL_ACCOUNT_PATTERNS|inferControlAccountRole" src/ apps/` identified two runtime consumers across the repository:

| Location | Legacy use | Migration status |
|---|---|---|
| `src/models/ledger/control-accounts.js` (`computeControlAccountTieOut`) | Inferred tie-out role from account code and name. | Upgraded to call `resolveCanonicalTieOutRole(db, ledgerId, row.id)` first, preserving legacy fallback only for unmigrated ledgers. |
| `src/models/accounting/ledger-events.js` (`requireNovatedControlAccount`) | Checked Novated opening control accounts via `inferControlAccountRole`. | Upgraded to check `resolveCanonicalTieOutRole(db, resolvedLedger.id, account.id)` first while keeping explicit validated `#402` account selection for unmigrated ledgers. |
| `src/models/ledger/control-accounts.js` (`MODULE_CONTROL_ACCOUNT_PATTERNS`) | Default chart seed templates. | Retained strictly as non-authoritative onboarding templates, never runtime posting identity. |

## 2. First-party module to canonical role mapping (`AC-01.2`)

| Module family | Canonical `#608` role ID | Canonical owner | Boundary note |
|---|---|---|---|
| AP supplier settlement | `books.ap.accounts_payable_control` | `entry.books.ap` | Paired with Treasury bank role for supplier payment settlement. |
| Treasury bank / cash | `treasury.cash_at_bank_control` | `entry.treasury` | Does not widen Treasury generic `SUBLEDGER_API` authority. |
| AR settlement | `books.ar.accounts_receivable_control` | `entry.books.ar` | Preserves ADR-0016 AR settlement behavior unchanged. |
| Payroll pre-tax packaging | `payroll.pretax_packaging_clearing_liability` | `entry.pay` | Distinct Payroll liability, never aliased to Leasing operational profile pools. |
| Novated residual savings | `leasing.novated_residual_asset` | `entry.lease` | Deed-scoped (`scopeKey`), requires verified `ownerModuleGuid`. |
| Novated opening pool | `leasing.novated_packaging_pool_asset` | `entry.lease` | Preserves `#601` distinction from Payroll clearing liability. |

## 3. Posting-time resolution invariants (`AC-02`, `AC-04`)

`resolvePostingControlAccount(db, { ledgerId, roleId, scopeKey, asOfDate, callerModuleKey, callerModuleGuid })` enforces these fail-closed rules:

1. **Zero heuristic fallback:** Missing canonical assignments always fail with `422 CONTROL_ACCOUNT_ROLE_UNASSIGNED`, even when an account carries a familiar code or name.
2. **Canonical owner enforcement:** Callers cannot declare or spoof role ownership (`403 ROLE_OWNER_MISMATCH`).
3. **Module-instance GUID verification:** Roles or assignments with `ownerModuleGuid` reject missing or mismatched caller GUIDs (`403 OWNER_MODULE_GUID_MISMATCH`).
4. **Ledger and account state checks:** Cross-ledger, inactive (`422 ACCOUNT_INACTIVE`), non-control, or wrong-type accounts fail closed before journal commit.
