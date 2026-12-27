# Books-to-Catalog Administrator Identity and Credential Mapping

**Status:** Active `#710` security contract and decision record.
**Owner:** `#710` — define Books-to-Catalog administrator identity and credential mapping (parent of `#711`, child of `#694`).
**Updated:** 2026-12-27.

## 1. Identity and credential source inventory (`AC-01.1`)

| Source field | Location | Domain meaning | Mapped to `catalog_users`? |
|---|---|---|---|
| `users.role` | Legacy Books DB | Primary operational role (`'admin'`, `'owner'`, etc.) | Eligibility gate only (`role = 'admin'`, per `#711`) |
| `users.is_disabled` | Legacy Books DB | Account active state (`0` active, `1` disabled) | Eligibility gate only (`is_disabled = 0`, per `#711`) |
| `users.admin_role` | Legacy Books DB | Books-scoped Admin Duty (SoD) | **Never** (per `#711`) |
| `users.password_hash` | Legacy Books DB | Primary account password hash | **Yes** — copied to `catalog_users.password_hash` for eligible accounts |
| `users.has_default_password` | Legacy Books DB | Default-password rotation flag | **Yes** — preserved on `catalog_users.has_default_password` |
| `users.admin_password_hash` | Legacy Books DB | Books-scoped Admin Duty password | **Never** — confined strictly to Books SoD |

## 2. Approved mapping policy (`AC-01.2`)

1. **Eligibility (`#711`):** Only enabled legacy Books accounts with primary operational `role = 'admin'` (`is_disabled = 0`) qualify via `selectEligibleLegacyCatalogAdmins(legacyDb)`.
2. **Credential source:** Eligible accounts carry over only their primary `users.password_hash` and `has_default_password` into independent `catalog_users` rows via `seedCatalogAdminFromHash()`.
3. **Strict Admin Duty isolation:** `users.admin_password_hash` is never copied into `catalog_users` and is never accepted by `loginCatalogAdmin()`, even for dual-role (`role = 'admin' + admin_role = 'admin'`) accounts.
4. **Fail-closed seeding:** `seedCatalogAdminFromHash()` rejects blank or missing `username` or `passwordHash` (`CATALOG_ADMIN_CREDENTIAL_REQUIRED`).
5. **Duplicate protection:** Case-insensitive username collisions (`COLLATE NOCASE`) keep the earliest `id ASC` record and never overwrite an existing `catalog_users` identity.
6. **Zero eligible admins:** When zero enabled `role = 'admin'` users exist, migration seeds zero rows and delegates initial setup to `ensureDefaultCatalogAdmin()` (environment credentials or first-run setup token).
7. **Post-migration independence:** Once seeded, `catalog_users` has its own sessions, disabled state, and password lifecycle independent of Books `users`.

## 3. Verification matrix (`AC-01.3`)

Regression coverage in `test/integration/catalog/migrate-to-catalog-admin-eligibility.test.js` proves:

- Dedicated enabled `role = 'admin'` authenticates via `loginCatalogAdmin()` with their primary password and receives `role = 'catalog_admin'`.
- Dual-role `role = 'admin' + admin_role = 'admin'` with a distinct `admin_password_hash` authenticates with their primary password, while `loginCatalogAdmin()` rejects the separate Books Admin Duty password.
- Books Admin Duty-only accounts (`role != 'admin', admin_role = 'admin'`) and disabled admins (`is_disabled = 1`) are absent from `catalog_users` and rejected by `loginCatalogAdmin()`.
- Blank `passwordHash` fails closed (`CATALOG_ADMIN_CREDENTIAL_REQUIRED`), and case-insensitive duplicate usernames never overwrite the first seeded Catalog administrator.
