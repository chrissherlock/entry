# Entry — Agent & Architectural Rules

These rules are mandatory for all coding, UI, API, and documentation work in this repository.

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
- **User migration onboarding:** Migrations/clones must allow choosing which individual users to migrate, support migrating their password with a forced password change on first sign-in, and support disabling migrated users until confirmed by an existing Admin in the target system.

## 4. Bug-Fix Commits & GitHub Issue Closure Hygiene
- **One commit per bug fix (when possible):** Commit each bug fix separately rather than bundling unrelated bug fixes into a single commit, so each fix can be reviewed, traced, or reverted independently.
- **Full explanation in commit messages:** Every bug-fix commit message must include a clear subject line and a descriptive body explaining:
  1. **Root cause** (what was wrong and why),
  2. **Fix** (what changed and where), and
  3. **Verification** (tests or checks run).
- **Human-readable issue closure comments:** When closing a GitHub issue, write a clear, human-readable closure comment explaining what was wrong, how it was fixed, and how it was verified, and explicitly reference the fixing commit SHA.

## 5. Entry as Financial Authority (Ecosystem & Integration Boundary Rule)
- **Single Financial Authority:** Follow [devdocs/architecture/entry-financial-authority.md](devdocs/architecture/entry-financial-authority.md) for all roadmap planning, issue triage, and module design. Operational systems (Sales, Purchasing, Inventory, Payroll, Projects, Banking, CRM, Leasing, or other specialised apps) may own their operational records, but **Entry owns all financial consequences** (double-entry posting, sub-ledgers, tax, periods, controls, and audit trails).
- **No duplicated accounting or direct DB writes:** External or satellite applications must submit business intent/events over versioned `/api/v1/*` APIs (`POST /api/v1/accounting/commands` or `POST /api/v1/ledger-events`) with `Idempotency-Key`, `X-Module-Guid`, and correlation IDs and consume committed facts from the transactional outbox—never write directly to Entry's SQLite databases or duplicate Entry's accounting/tax rules.
- **Control Account Integrity (`ADR-0006`):** Control accounts (`is_control_account = 1`, owned by a module such as `entry.lease`) must never be casually mutated via manual UI/import postings or cross-module API calls. Respect `validateControlAccountLines`, `assertReversalOrigin`, Admin Duty configuration locks, and `books:control_account_override` governance on all ledger mutations.

## GitHub Issue Workflow
- For any GitHub issue triage, wave planning, batch bug-fixing, or label cleanup task, follow `.agent/skills/github-issue-triage/SKILL.md`.
- Always classify issues by scope (`scope:module:<name>`, `scope:cross-cutting`, `scope:global`), priority (`priority:P0/P1/P2`), and dependency wave (`wave:<N>`).
- Never execute an issue whose `Depends on` issues are still open; batch co-located issues within the active wave to minimize file reads and test runs.
