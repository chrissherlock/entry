# Receivables synthetic legacy migration rehearsal

- **Date:** 2026-12-18
- **Status:** Completed — synthetic rehearsal only
- **Repository branch:** `feature/receivables-satellite-165`
- **Observed branch head during documentation:** `9d12e09512f88655dda673ab30e88823643f8c85`
- **Related work:** [PR #166](https://github.com/chrissherlock/entry/pull/166), [issue #168](https://github.com/chrissherlock/entry/issues/168)
- **Environment:** GitHub Codespaces, Node.js v26.13.0, built-in `node:sqlite`
- **Dataset:** Generated synthetic legacy Books SQLite fixture; no production or customer data

## 1. Purpose and scope

This rehearsal exercised the guarded legacy Books-to-Receivables migration CLI against a file-backed synthetic legacy database. It covered source isolation, dry-run preview, confirmed migration, persisted target inspection, repeat invocation, backup creation and restoration.

This is **not** the operator-run tenant rehearsal required by issue #168. The fixture is synthetic and cannot establish parity against a representative, backed-up non-production tenant database. Issue #168 remains open, and this report is supplemental evidence only.

## 2. Inputs and locations

| Item | Codespaces path / value |
|---|---|
| Synthetic legacy source | `data/rehearsal/books-source-sanitised.db` |
| Source ledger | `1` |
| Disposable target | `/tmp/tmp.i6r3dIa7QU/receivables-target.db` |
| Pre-migration backup | `/tmp/tmp.i6r3dIa7QU/receivables-target.before-migration.db` |
| Migration key | `legacy-receivables-v1:1` |

The source fixture contained these legacy tables: `accounts`, `contacts`, `credit_memos`, `invoice_lines`, `invoice_payment_allocations`, `invoice_payments`, and `invoices`.

The fixture represents two customers and six invoices spanning partial, paid, void, draft, rejected, and partially-paid/credited cases. It also includes receipts and allocations, two credit memos, duplicate invoice numbers, historical journal/account references, creator identities and timestamps, and an allocation referencing a nonexistent invoice (999).

The source database passed SQLite `PRAGMA integrity_check` with result `ok`. It was opened read-only by the migration CLI. The fixture file was staged into the Codespace for this run and was not added to the repository.

## 3. Dry-run

Command:

```bash
REHEARSAL_DIR="$(mktemp -d)"

node scripts/migrate-legacy-receivables.mjs \
  --source-db data/rehearsal/books-source-sanitised.db \
  --target-db "$REHEARSAL_DIR/receivables-target.db" \
  --ledger-id 1 \
  --dry-run
```

Observed preview:

| Measure | Result |
|---|---:|
| Customers | 2 |
| Invoices | 6 |
| Receipts | 3 |
| Credit memos | 2 |
| Source AR balance | 14,000 cents |
| Preview target AR balance | 14,000 cents |
| Historical invoices left unposted | 2 |
| Historical receipts left unposted | 2 |

Warning reviewed:

> Receipt 23: skipped allocation to unmigrated invoice 999; amount remains unapplied cash.

The warning was expected for this fixture. The invalid allocation was not materialised as a receipt application; the receipt amount remained unapplied cash.

## 4. Pre-migration backup

The dry-run-created target schema was checkpointed with:

```sql
PRAGMA wal_checkpoint(TRUNCATE);
```

The checkpoint returned `busy = 0`. A standalone backup was then created using SQLite `VACUUM INTO` at:

`/tmp/tmp.i6r3dIa7QU/receivables-target.before-migration.db`

The backup passed `PRAGMA integrity_check` with result `ok`. It contained the Receivables schema and zero migrated business records.

## 5. Confirmed migration

Command:

```bash
node scripts/migrate-legacy-receivables.mjs \
  --source-db data/rehearsal/books-source-sanitised.db \
  --target-db /tmp/tmp.i6r3dIa7QU/receivables-target.db \
  --ledger-id 1 \
  --confirm
```

The CLI returned `alreadyMigrated: false`, `dryRun: false`, and:

| Measure | Result |
|---|---:|
| Customers migrated | 2 |
| Invoices migrated | 6 |
| Receipts migrated | 3 |
| Credit memos migrated | 2 |
| Source AR balance | 14,000 cents |
| Target AR balance | 14,000 cents |
| Historical invoices left unposted | 2 |
| Historical receipts left unposted | 2 |

The same receipt-23 warning was emitted. The source database was not modified by the migration CLI's read-only source connection.

## 6. Independent persisted-target inspection

The migrated target was reopened read-only. `PRAGMA integrity_check` returned `ok`.

Observed table counts:

| Target table | Rows |
|---|---:|
| `ar_customers` | 2 |
| `ar_invoices` | 8 |
| `ar_invoice_lines` | 8 |
| `ar_receipts` | 3 |
| `ar_receipt_applications` | 2 |
| `ar_migration_log` | 1 |
| `ar_bad_debt_provisions` | 0 |
| `ar_collection_activities` | 0 |
| `ar_disputes` | 0 |
| `ar_events_outbox` | 0 |
| `ar_payment_plan_installments` | 0 |
| `ar_payment_plans` | 0 |
| `ar_write_offs` | 0 |

The eight target invoice rows comprise six migrated invoices and two credit memos represented as `CREDIT_MEMO` invoice records.

The single migration-log row had key `legacy-receivables-v1:1`, status `COMPLETED`, and recorded source and target AR balances of 14,000 cents.

Receipt/application inspection confirmed:

- Receipt 1: 2,000 cents fully applied; status `APPLIED`.
- Receipt 2: 1,000 cents total, 500 applied and 500 unapplied; status `PARTIAL`.
- Receipt 3: 300 cents total, 300 unapplied; status `UNAPPLIED`.
- Exactly two receipt applications existed. No application was created for the missing invoice 999.
- The two unposted historical invoices and two unposted historical receipts remained unposted/failed as represented by the fixture and migration result.
- The migrated invoice records retained their displayed legacy source IDs, creator identities, journal references, and lifecycle/posting statuses.

The persisted inspection corroborates the CLI summary and fixture expectations. The aggregate balance comparison was performed by the migration CLI; this operator-run synthetic inspection did not independently recompute the source and target balances from every underlying accounting row. This limitation should not be confused with the more comprehensive automated migration tests.

## 7. Repeat invocation / idempotency

The same confirmed migration command was run again against the same source and target.

The CLI returned:

- `alreadyMigrated: true`
- Existing migration key `legacy-receivables-v1:1`
- Existing status `COMPLETED`
- The original migration timestamp, unchanged

A separate read-only assertion then verified these counts remained unchanged:

- `ar_customers`: 2
- `ar_invoices`: 8
- `ar_invoice_lines`: 8
- `ar_receipts`: 3
- `ar_receipt_applications`: 2
- `ar_migration_log`: 1

The migration key and `COMPLETED` status were also asserted. The check printed `IDEMPOTENCY CHECK PASSED`.

## 8. Rollback / restoration

Before restoration, the target directory contained the target database, a 32 KiB `-shm` sidecar, and a zero-byte `-wal` sidecar. `lsof` produced no open-handle output for the target.

The pre-migration backup was copied over the target database. The restored database was reopened read-only. Its `PRAGMA integrity_check = 'ok'` assertion passed, and the following counts were each asserted to be zero:

- `ar_customers`
- `ar_invoices`
- `ar_receipts`
- `ar_receipt_applications`
- `ar_migration_log`

The script printed `ROLLBACK VERIFICATION PASSED`.

This demonstrates restoration of the disposable rehearsal target to its pre-migration empty-schema state. For a production or tenant rehearsal, use the application's approved backup/restore procedure, ensure all database connections are closed, and account for SQLite WAL/SHM sidecars rather than treating this temporary-file copy as a general production restore procedure.

## 9. Outcome and limitations

**Synthetic rehearsal outcome: passed** for the exercised CLI flow:

- Source database integrity and read-only source opening.
- Dry-run preview and warning review.
- Confirmed migration and reported cent-level aggregate balance parity.
- Independent target integrity, row counts, lifecycle/posting status and unapplied-cash inspection.
- Repeat invocation without duplicate rows.
- Backup creation and restoration of the disposable target.

The rehearsal did not use a representative non-production tenant dataset and did not provide tenant-specific sign-off. It therefore does not satisfy issue #168's operational acceptance criteria, including real tenant record/source-reference parity, account/deposit/journal reference review, and tenant-specific warning disposition.

### Required follow-up for issue #168

1. Select a representative, backed-up **non-production** legacy tenant dataset. Do not use production data.
2. Record a non-sensitive dataset identifier, backup provenance, environment and operator.
3. Run dry-run and review every warning, skipped reference and unposted historical record.
4. Run the confirmed migration against a disposable tenant target.
5. Compare customer, invoice, credit memo, receipt and allocation counts and source references.
6. Verify account, deposit and journal references; creator/audit timestamps; statuses; and unapplied cash.
7. Reconcile source and target AR balances to the cent, with lifecycle cases accounted for.
8. Prove the approved backup/restore procedure and repeat-invocation behaviour.
9. Record operator review and sign-off. Keep production migration as a separately approved tenant-by-tenant operation.

**Issue #168 remains open. PR #166 remains draft; this report is not a merge approval.**
