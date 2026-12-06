# Entry — Local Double-Entry Bookkeeping

**Entry** is a calm, self-hosted, double-entry bookkeeping web application built with Node.js, Express 5, and built-in SQLite (`node:sqlite`). It is approachable enough for someone learning personal or small-business accountancy from scratch while providing GAAP-compliant reporting, Dual-Duty internal controls, and ERP-style **DEV → TEST → PROD** change management.

![Entry Operational Duty Dashboard](docs/screenshots/02-operational-dashboard.png)

> For a full walkthrough of every module with screenshots, see **[FEATURES.md](FEATURES.md)**.

---

## Highlights

- **Operational Duty Workspace:** Quick **Expense**, **Income**, and **Transfer** entry plus multi-line **General Journal**, **Adjusting Entries**, **Auto-Reversing Accruals**, **Recurring Templates**, **Receipt Attachments + Offline OCR**, and hierarchical **Chart of Accounts** with integer-cent precision.
- **GAAP Financial Statements, Tax / BAS & Budgeting:** Classified **Balance Sheet**, **Income Statement (P&L)**, **Indirect Cash Flow**, **Statement of Equity**, **Trial Balance**, **12-Month Budgets**, and **International Tax Engine** (Australian 10% GST & ATO BAS boxes, NZ GST, UK VAT, EU VAT, Canada GST/HST, US Sales Tax, and Custom codes).
- **Database-Per-System Isolation & Catalog Admin (`/systems`):** Each bookkeeping system lives in its own isolated SQLite database (`data/systems/<slug>.db`) with its own users, roles, audit trail, and attachments, plus one-click `.zip` Backup & Restore and configurable Default Sign-In system.
- **DEV → TEST → PROD Lifecycle & De-Identified Cloning:** One-click pipeline provisioning (**From Existing DEV/TEST/PROD** or **New from Scratch**), PII-scrubbed **De-Identified Cloning**, **SHA-256 + HMAC Signed Releases** (`.entrypkg.json`), **Dry-Run Diff Previews**, **TEST Sign-Off Gate**, automatic pre-promotion `.zip` backups, colour-coded environment banners, and **Consolidated Migration Audit Trail** entries.
- **Dual-Duty Security & 15 Specialized Roles (24 Permissions):** Separate **Admin Duty** vs. **Operational Duty** passwords and session scopes on a single account, 15 accounting-industry RBAC roles + custom roles, scoped Bearer API service tokens (`tokens.manage`), duty-tagged Audit Trail, and database-enforced **4-Eyes Approvals**.
- **Month-End, Sub-Ledgers & Operations:** Bank/Credit Card Reconciliation (CSV/OFX), Monthly Fiscal Periods & Year-End Close, Accounts Payable (AP), Accounts Receivable (AR), Fixed Assets & Depreciation, Perpetual Inventory & COGS (FIFO / Weighted-Average), Payroll Register & CSV import, **Home Loan & Offset Daily Interest Audit**, and **Salary-Packaged Novated Leases & Tax Savings**.
- **Interactive Tutorials Hub (`/tutorials`) & Offline Manual (`/manual`):** Split-screen guided courses — including **Mazo Resells (Small Business)** and **Personal Finances (Year 1)**, each running in its own isolated tutorial SQLite database — with a gliding red spotlight guide, visual auto-fill demonstrations, Try-It-Yourself validation, quarterly quizzes, and a declarative `.tutorial` DSL.
- **Accessibility & Themes:** Light, Dark, and timezone-aware Auto (Day / Night) themes engineered to WCAG 2.2 Level AAA contrast (`>= 7:1`) and `44px` target-size design targets with keyboard navigation (see [Accessibility Audit Record](docs/specs/accessibility-audit.md)).

---

## Quick Start

Install and start Entry as a local background service on macOS or Linux in one command:

```bash
curl -fsSL https://raw.githubusercontent.com/chrissherlock/entry/main/scripts/install-entry.sh | bash
```

Then open **`http://localhost:3000`** in your browser (or **`http://localhost:3000/tutorials`** to jump straight into an interactive tutorial).

For manual installation, LAN configuration, custom data directories, service management, and backups, see **[INSTALL.md](INSTALL.md)**.

---

## Documentation

- **[FEATURES.md](FEATURES.md)** — Complete feature tour with screenshots
- **[INSTALL.md](INSTALL.md)** — Installation, service management, and configuration
* **[ARCHITECTURE.md](ARCHITECTURE.md)** — System architecture, storage modes, `/api/v1/` middleware pipeline, and frontend module layout.
* **[SECURITY.md](SECURITY.md)** — Authentication, dual-duty Separation of Duties, RBAC, scoped service tokens, rate limiting, and HTTP security controls.
* **[CONTRIBUTING.md](CONTRIBUTING.md)** - How to contribute to the project.
* **[AGENTS.md](AGENTS.md)** — Persistent engineering, accounting-invariant, and security rules for contributors and coding agents.
- **[User Manual (`docs/manual/`)](docs/manual/index.html)** — Offline accountancy training guide & Tutorial DSL reference (also served live at `/manual`)
- **[Architecture Docs (`dev-docs/`)](dev-docs/environment-lifecycle-and-promotion.md)** — DEV → TEST → PROD lifecycle & promotion design

---

## Tech Stack

- **Runtime:** Node.js ≥ 22.5 (built-in `node:sqlite`, zero native compilation)
- **Server:** Express 5
- **Frontend:** Vanilla HTML5, CSS3, and ES Modules (100% offline-capable, zero frontend build step)
- **Storage:** SQLite in WAL mode (`data/catalog.db` + `data/systems/<slug>.db`)

---

## Running Tests

```bash
npm test
```

---

## Multi-Currency & FX (Phase 1)

- **ISO-4217 Currency Registry:** Seeded `currencies` table supporting 0-, 2-, and 3-decimal minor units (`src/models/finance/fx-schema.js`).
- **Currency-Aware Money Helpers:** Strict `Money` parsing, formatting, and same-currency arithmetic without floating-point drift (`src/models/ledger/money.js`, re-exported via `src/models/ledger/accounting-helpers.js`).
- **Deterministic FX Rate Engine:** Integer nanounit (`10^9`) exchange rates (`spot`, `period_end`, `average`), CSV import, prior-date/inverse lookups, and `BigInt` banker's half-to-even conversion math (`src/models/finance/fx.js`, `src/controllers/fx.js`).

## License

Licensed under the **MIT License** — see [LICENSE.md](LICENSE.md).
