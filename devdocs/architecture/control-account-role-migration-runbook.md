# Control-Account Role Inventory and Safe Migration Runbook

- **Owner:** `#599` — inventory and safely migrate existing control-account role and owner identities.
- **Parent:** `#489` — make control-account roles independent of chart account codes.
- **Implementation:** `src/models/ledger/control-account-role-migration.js`, verified in `test/integration/books/control-account-role-migration.test.js`.

## 1. Non-negotiable safety rules

- Never infer a canonical role or owner module GUID from account codes, account names, or text patterns.
- Never flip an account type, recode an account, move balances, or rewrite posted journal lines during migration.
- Every migration run must keep `beforeChecksum === afterChecksum` from `computeLedgerAccountingChecksum(db, ledgerId)`.
- Never run a live production apply without separate operator approval and a verified `VACUUM INTO` backup.

## 2. Read-only inventory and exception classes

Run `inventoryLedgerControlAccounts(db, { ledgerId, attachedModules })` first. It reads `ledgers`, `accounts`, `journal_lines`, and `control_account_role_assignments` with zero writes and flags these deterministic exception classes:

| Exception class | Meaning and required disposition |
|---|---|
| `MISSING_ROLE_ASSIGNMENT` | Control account has no active canonical role assignment. Requires explicit Admin-Duty approval. |
| `DUPLICATE_CANDIDATE` | Multiple unassigned control accounts match one single-cardinality role. Remains unresolved until operator review. |
| `AMBIGUOUS_CANDIDATE` | Multiple canonical roles match the account owner and type. Remains unresolved until operator review. |
| `WRONG_ACCOUNT_TYPE` | Account type or contra flag conflicts with the candidate role. Never flip account type automatically. |
| `INACTIVE_CONTROL_ACCOUNT` | Control account is inactive and cannot hold an active canonical role. |
| `CONFLICTING_OWNER_MODULE` | Owner module key is missing or absent from `CANONICAL_MODULE_REGISTRY`. |
| `MISSING_OR_UNPROVEN_OWNER_GUID` | Role requires `ownerModuleGuid`, but attached module proof failed (`NO_ATTACHED_INSTANCE`, `AMBIGUOUS_MULTIPLE_INSTANCES`, or detached). |
| `NOVATED_CODE_1260_DISPOSITION_REQUIRED` | Legacy code `1260` / `NOVATED_PACKAGING_POOL` detected. Reconcile against `#601` without changing account class or balances. |
| `DEED_SCOPED_MANUAL_SELECTION_REQUIRED` | Deed-scoped Novated residual asset requires explicit deed `scopeKey` selection per `#601`. |

## 3. Owner module-instance GUID proof

`proveOwnerModuleGuid({ ownerModuleKey, attachedModules })` approves backfill only when `attachedModules` contains **exactly one** `ACTIVE` instance for `ownerModuleKey` with a valid UUID. Zero, multiple, or detached instances fail closed and remain unresolved.

## 4. Operator dry-run, backup, apply, and rollback procedure

1. Run `inventoryLedgerControlAccounts(db, { ledgerId, attachedModules })` and review every unresolved exception.
2. Prepare explicit `approvedMappings` with `roleId`, `accountId`, `scopeKey`, `effectiveFrom`, `evidence`, and (for non-zero balances) `confirmNonZeroBalance: true` plus independent `reconciliationAttestation` (`attestedBy !== actor.username`).
3. Run `applyControlAccountRoleMigration(db, { ..., dryRun: true })` and inspect `applied`, `alreadyAssigned`, `skippedUnprovenGuid`, and `rejected`.
4. Run `applyControlAccountRoleMigration(db, { ..., dryRun: false, backupPath })`. The runner creates a `VACUUM INTO` backup, routes every approved mapping through `#611` (`assignRole`) inside a single Books transaction, verifies `beforeChecksum === afterChecksum`, and commits atomic `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` audit intents.
5. Re-running with the same inputs is idempotent (`alreadyAssigned` with zero duplicate rows). Any failure inside the apply transaction rolls back all changes cleanly.
