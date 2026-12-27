# Books Administrator Recovery Policy

**Status:** Active `#709` security policy and operator runbook.
**Owner:** `#709` — prevent startup from silently promoting an existing Books user to administrator.
**Updated:** 2026-12-27.

## 1. Zero-administrator state decision (`AC-01.1`)

A Books database with existing users and zero active administrators is a valid state during ordinary startup. This state can occur after deliberate administrator demotion, administrator deletion, or database restore and import. No legacy silent-promotion cohort is retained.

## 2. Startup privilege invariant (`AC-01.2`)

`ensureAuthTables()` in `src/models/ledger/db.js` must never grant `admin` or `admin_role = 'admin'` to an existing user solely because `adminCount === 0`. Repeated startups leave all existing user roles unchanged. First-run setup tokens are provisioned only when `users` is completely empty (`userCount === 0`).

## 3. Explicit auditable recovery procedure (`AC-01.3`)

When an operator must restore administrator access to a Books database with zero active administrators, run the explicit break-glass CLI:

```bash
node scripts/recover-books-admin.mjs \
  --db /path/to/books.db \
  --username <existing-username> \
  --operator <operator-identity> \
  --reason "<approved ticket and recovery reason>"
```

The recovery helper (`recoverBooksAdministrator`) enforces these fail-closed rules inside one SQLite transaction:

- Require non-empty `targetUsername`, `operatorActor`, and `reason` (1 to 500 characters).
- Reject recovery if an active administrator already exists unless `--allow-when-admin-exists` is explicitly supplied (`BOOKS_ADMIN_ALREADY_EXISTS`).
- Reject missing, disabled, or already-administrator target accounts (`BOOKS_RECOVERY_TARGET_NOT_FOUND`, `BOOKS_RECOVERY_TARGET_DISABLED`, `BOOKS_RECOVERY_TARGET_ALREADY_ADMIN`).
- Grant `admin_role = 'admin'` without overwriting the target user's operational `role`, preserving separation of duties.
- Write a durable `audit_logs` row (`action = 'books.admin.recover'`) in the same transaction. If the audit write fails, the role change rolls back completely.
- Never reuse or create a first-run setup token.

## 4. Regression test coverage

Automated regression coverage lives in `test/integration/core/books-admin-no-silent-promotion.test.js`. It covers zero-admin startup, repeated restarts, deliberate demotion, admin deletion, imported zero-admin databases, atomic audit rollback, fail-closed guards, and CLI execution.
