# Books-to-Catalog Administrator Eligibility Policy

**Status:** Active `#711` security policy and decision record.
**Owner:** `#711` — define whether Books Admin Duty assignments qualify for Catalog administration (child of `#710`).
**Updated:** 2026-12-27.

## 1. Side-by-side authorization models (`AC-01.1`)

Books and Catalog enforce separate authorization boundaries with different scopes and session lifecycles:

| Dimension | Books operational `role = 'admin'` | Books Admin Duty (`admin_role = 'admin'`) | Catalog Administrator (`catalog_users`) |
|---|---|---|---|
| Source of truth | `users.role` (`src/models/auth/auth.js`) | `users.admin_role` (`src/models/auth/auth.js`) | `catalog_users` (`src/models/catalog/catalog.js`) |
| Scope | Single legacy Books database | Books-scoped SoD secondary duty | System-wide Catalog plane across all ERP systems |
| Authentication | Standard Books login | Separate Admin Duty switch (`admin_password_hash`) | Independent `loginCatalogAdmin()` session |
| Cross-tenant authority | None | None | Create, clone, archive, and configure ERP systems |

## 2. Explicit policy decision (`AC-01.2`)

**Decision:** Books Admin Duty (`users.admin_role`) does **not** convey eligibility for system-wide Catalog Administrator migration.

- **Approved rule:** Legacy Books-to-Catalog migration (`selectEligibleLegacyCatalogAdmins` in `src/models/catalog/migrate-to-catalog.js`) selects only **enabled** legacy Books users whose primary operational role is `role = 'admin'` (`is_disabled = 0`), ordered deterministically by `id ASC`.
- **Rejected alternative:** Expanding the migration query to `role = 'admin' OR admin_role = 'admin'` is rejected. It would silently escalate Books-scoped Separation-of-Duties accounts into platform-wide Catalog Administrators across all ERP tenants.
- **Credential boundary:** Password-hash carry-over, forced rotation, and identity reconciliation for eligible accounts remain owned by parent `#710`.

## 3. Complete eligibility matrix

| Legacy Books account state | Eligible for `catalog_users` | Reason code |
|---|---|---|
| `role = 'admin'`, `admin_role = NULL`, `is_disabled = 0` | **Yes** | Eligible dedicated legacy administrator |
| `role = 'admin'`, `admin_role = 'admin'`, `is_disabled = 0` | **Yes** | Eligible via operational `role = 'admin'` |
| `role != 'admin'`, `admin_role = 'admin'`, `is_disabled = 0` | **No** | `BOOKS_ADMIN_DUTY_NOT_CATALOG_ELIGIBLE` |
| `role = 'admin'`, `is_disabled = 1` | **No** | `DISABLED_ACCOUNT` |
| `role != 'admin'`, `admin_role = NULL`, `is_disabled = 0` | **No** | `NON_ADMIN_OPERATIONAL_ROLE` |
| Multiple enabled `role = 'admin'` accounts | **Yes (all)** | Ordered deterministically by `id ASC` |
| Case-insensitive duplicate `username` among eligible rows | **First `id ASC` only** | Later row excluded as `DUPLICATE_USERNAME_IGNORED` |
| Zero enabled `role = 'admin'` accounts (even with Admin Duty users) | **None (0)** | Never falls back to `admin_role` |

## 4. Enforceable test coverage (`AC-01.3`)

Regression tests live in `test/integration/catalog/migrate-to-catalog-admin-eligibility.test.js`. They cover every row of the eligibility matrix in both unit selection and full `migrateToCatalog(...)` execution, proving no Admin Duty-only or disabled user ever receives `catalog_users` access.
