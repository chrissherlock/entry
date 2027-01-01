# Identity, security and environment rules

Load this file for identity, access control, user administration, environment configuration, cloning, backup, restore or migration work.

## 1. No Shared Accounts in Bookkeeping Systems (Strict Rule)
- **Never design, create, suggest, or pre-fill shared accounts** inside any bookkeeping system. Every bookkeeping system user MUST represent a single, named individual (e.g., `chris`, `alex.smith`) so every journal entry, approval, reconciliation, and administrative action in the Audit Trail is strictly attributable to one real person.
- **No generic shared usernames or shared passwords:** Do not pre-fill generic usernames like `admin` or shared passwords like `dev-sandbox-pass` in user-facing forms or wizards. Each individual user and each environment (`DEV`, `TEST`, `PROD`) must have its own distinct credentials.
- **Disable, never delete:** User accounts in bookkeeping systems must be disabled (never deleted) so historical foreign keys and audit logs remain permanently intact.
- **Personal details vs. credentials:** Keep personal details (all structured name fields visible, plus a separately stored `email` address), appearance (`theme`), and account credentials/roles (`username`, Operational Duty, Administrative Duty) visually and structurally separated.

## 2. Separation of Duties (Operational Duty vs. Administrative Duty)
- Bookkeeping systems have **no "Master Admin" in operations**. Every account uses explicit **Operational Duty** (day-to-day bookkeeping) and/or **Administrative Duty** (system settings, users, roles, audit trail) with separate passwords and duty-scoped sessions.
- **Password changes:** Never use inline "leave blank to keep" password fields in Edit User forms. Always prompt for password changes in an explicit modal dialog that clearly displays the **User**, **Duty**, and **Role** being updated.

## 3. Environment & Migration Governance (`DEV`, `TEST`, `PROD`)
- **Allowed configuration migrations:** `DEV ↔ TEST`, `TEST ↔ PROD` (gated by explicit `Verify in TEST ✓` sign-off), and `PROD → DEV`. Direct `DEV → PROD` without TEST verification is strictly forbidden.
- **Unmasked data cloning:** Cloning without de-identification (`full_unmasked`) must never be the default, must require an explicit confirmation modal in the UI and `confirmUnmaskedData: true` on the API, and must be permanently audited across Catalog, Source, and Target audit logs.
- **Clone/restore credential boundary:** Restore-as-new and clone-as-new must never retain copied password hashes. Preserve copied accounts only as disabled records with both password-hash fields blank; require operator-entered, fresh bootstrap administrator credentials before activation. Never offer preserve-password or shared temporary-password migration modes.
