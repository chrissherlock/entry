# Entry — Local Double-Entry Bookkeeping

[![Node.js tests](https://img.shields.io/github/actions/workflow/status/chrissherlock/entry/ci.yml?branch=main&job=Node.js%20test%20suite&label=Node.js%20tests)](https://github.com/chrissherlock/entry/actions/workflows/ci.yml)
[![Playwright](https://img.shields.io/github/actions/workflow/status/chrissherlock/entry/ci.yml?branch=main&job=Playwright%20browser%20acceptance%20smoke%20tests&label=Playwright)](https://github.com/chrissherlock/entry/actions/workflows/ci.yml)
[![Alpha](https://img.shields.io/badge/status-alpha-orange)](https://github.com/chrissherlock/entry)
[![License](https://img.shields.io/github/license/chrissherlock/entry)](https://github.com/chrissherlock/entry/blob/main/LICENSE.md)
[![Open issues](https://img.shields.io/github/issues/chrissherlock/entry)](https://github.com/chrissherlock/entry/issues)
[![Pull requests](https://img.shields.io/github/issues-pr/chrissherlock/entry)](https://github.com/chrissherlock/entry/pulls)

**Entry** is a calm, self-hosted, **API-first double-entry bookkeeping platform and financial system of record** built with Node.js, Express 5, and built-in SQLite (`node:sqlite`). It is approachable enough for someone learning personal or small-business accountancy from scratch while providing fixture-verified double-entry financial reporting, Dual-Duty internal controls, ERP-style **DEV → TEST → PROD** change management, and an OpenAPI 3.1 integration platform.

![Entry Operational Duty Dashboard](docs/screenshots/02-operational-dashboard.png)

> For a full walkthrough of every module with screenshots, see **[FEATURES.md](FEATURES.md)**.

---

## Highlights

- **Operational Duty Workspace:** Quick **Expense**, **Income**, and **Transfer** entry plus multi-line **General Journal**, **Adjusting Entries**, **Auto-Reversing Accruals**, **Recurring Templates**, **Receipt Attachments + Offline OCR**, and hierarchical **Chart of Accounts** with integer-cent precision.
- **Financial Statements, Tax / BAS & Budgeting:** Classified **Balance Sheet**, **Income Statement (P&L)**, **Indirect Cash Flow**, **Statement of Equity**, **Trial Balance**, **12-Month Budgets**, and **International Tax Engine** (verified Australian 10% GST & ATO BAS boxes, UK VAT, US Sales Tax, plus configurable custom codes — see [Reporting Spec](docs/specs/accounting-reporting-spec.md) & [Tax Presets Spec](docs/specs/tax-jurisdictions-spec.md)).
- **API-First ERP Integration Platform (`/api/v1`):** Versioned **OpenAPI 3.1 contract** (`/api/v1/openapi.json`), **Canonical Accounting Commands** (`/api/v1/accounting/commands`), **Managed Integration Identities** with capability tiers & credential rotation (`/api/v1/integrations`), **Transactional Event Outbox & HMAC-SHA256 Signed Webhooks** with exponential backoff & operator replay (`/api/v1/outbox/*`, `/api/v1/webhooks/*`), and **Integration Observability & External-Reference Reconciliation** (`/api/v1/integrations/trace`, `/reconcile`, `/metrics`).
- **Secure First-Run Setup & Operational Resilience:** Fresh installations never seed `admin/admin` (using a `0600` one-time setup token or `ENTRY_INITIAL_ADMIN_*` env vars), `X-Request-Id` correlation across API responses & logs, in-app **System Diagnostics & Error Logs**, and `/livez` + multi-DB `/readyz` probes.
- **Database-Per-System Isolation & Catalog Admin (`/systems`):** Each bookkeeping system lives in its own isolated SQLite database (`data/systems/<slug>.db`) with its own users, roles, audit trail, and attachments, plus one-click `.zip` Backup & Restore and configurable Default Sign-In system.
- **DEV → TEST → PROD Lifecycle & De-Identified Cloning:** One-click pipeline provisioning (**From Existing DEV/TEST/PROD** or **New from Scratch**), PII-scrubbed **De-Identified Cloning**, **SHA-256 + HMAC Signed Releases** (`.entrypkg.json`), **Dry-Run Diff Previews**, **TEST Sign-Off Gate**, automatic pre-promotion `.zip` backups, colour-coded environment banners, and **Consolidated Migration Audit Trail** entries.
- **Dual-Duty Security & 15 Specialized Roles (25 Permissions):** Separate **Admin Duty** vs. **Operational Duty** passwords and session scopes on a single account, 15 accounting-industry RBAC roles + custom roles, scoped Bearer API service tokens (`tokens.manage`), **Control Account Enforcement & Audited Override Governance** (`books:control_account_override`, Admin Duty CoA control-account locks, and **Control Account Tie-Out** subledger reconciliation), duty-tagged Audit Trail, and database-enforced **4-Eyes Approvals**.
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

### First-Run Setup & One-Time Setup Token

On a fresh installation (or after a full database reset), Entry never seeds default `admin/admin` credentials:

- **Production / default mode:** Entry generates a random **One-Time Setup Token**, stores only its SHA-256 hash in the database, and writes the raw token to `<dataDir>/.first-run-setup-token` (by default `src/data/.first-run-setup-token`, owner-only `0600` permissions). Open `http://localhost:3000`, read the token via `cat src/data/.first-run-setup-token`, and submit the **First-Run Administrator Setup** form to create your named administrator account. The token file is automatically deleted once setup completes.
- **Automated / headless bootstrap:** Set `ENTRY_SETUP_TOKEN` or `ENTRY_INITIAL_ADMIN_*` environment variables before first startup.
- **Local development mode (`npm run mode:dev` / `NODE_ENV=development`):** Strictly when running in `development` mode, Entry skips the setup-token prompt and relaxes password length/complexity checks so you can reset and spin up local sandboxes quickly. Production and test modes always enforce the full setup token and password policy.

For manual installation, LAN configuration, custom data directories, service management, and backups, see **[INSTALL.md](INSTALL.md)**.

---

## Documentation

- **[FEATURES.md](FEATURES.md)** — Complete feature tour with screenshots
- **[INSTALL.md](INSTALL.md)** — Installation, service management, and configuration
- **[Supported Platforms & Component Compatibility](docs/supported-platforms.md)** — Runtime, operating-system, browser, database, and optional-tool compatibility status
* **[ARCHITECTURE.md](ARCHITECTURE.md)** — System architecture, storage modes, `/api/v1/` middleware pipeline, and frontend module layout.
* **[SECURITY.md](SECURITY.md)** — Authentication, dual-duty Separation of Duties, RBAC, scoped service tokens, rate limiting, and HTTP security controls.
* **[CONTRIBUTING.md](CONTRIBUTING.md)** - How to contribute to the project.
* **[AGENTS.md](AGENTS.md)** — Persistent engineering, accounting-invariant, and security rules for contributors and coding agents.
* **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)** — Diagnosing errors with `X-Request-Id`, in-app System Diagnostics, `/livez` & `/readyz`, and macOS `launchd` logs.
* **[Runtime Mode](devdocs/runtime-mode.md)** — switch the local checkout between development and non-development modes.
* **[Alpha Development Database Reset](devdocs/alpha-development-database-reset.md)** — guarded one-command reset of the local alpha data directory, including DEV/TEST/PROD-stage databases.
* **[Developer Quality & Diagnostics Handbook](devdocs/developer-quality-and-diagnostics.md)** — Regression root-cause workflow, existing test/CI/tracing tools, verification practices and evidence-based tooling gaps.
* **[OpenAPI 3.1 Contract (`docs/openapi/v1.json`)](docs/openapi/v1.json)** — Machine-readable `/api/v1/*` specification (also served live at `/api/v1/openapi.json`).
* **[Entry as Financial Authority (`devdocs/architecture/entry-financial-authority.md`)](devdocs/architecture/entry-financial-authority.md)** — Core ecosystem doctrine, operational vs. financial ownership boundaries, and non-negotiable integration rules.
* **[Master ERP Roadmap (`devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md`)](devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md)** — Single authoritative dependency-ordered ERP delivery roadmap (governed by [devdocs/README.md](devdocs/README.md), `#69`).
* **[Architecture Decision Records (`docs/adr/`)](docs/adr/README.md)** — Full ADR guide and sequential index through ADR-0026, including the supported SQLite persistence profile and import boundary (ADR-0026).
* **[Deployment, Database & Identity Topology (`docs/architecture/deployment-database-and-identity-topology.md`)](docs/architecture/deployment-database-and-identity-topology.md)** — Authoritative 3-plane topology, 7-store ownership matrix, deployment profiles, and non-2PC cross-database recovery semantics (`#128`).
* **[ERP Tenant Identity Repair Operator Runbook](docs/operations/erp-tenant-identity-repair-runbook.md)** — Safe response to identity mismatches, evidence assurance levels, current implementation limits, and the future controlled repair workflow.
* **[API Reference (`docs/api/`)](docs/api/books-v1.md)** — Human-readable REST guides for **Entry.Books (`books-api 1.2`, `books.db` v7)**, **Entry.Core (`core-api 1.0`, `/api/v1/core/*`)**, and **Entry.Lease (`leases-api 1.1` / `control-reconciliation 1.1`)**.
* **[Entry.ERP Portal (`/erp`) & Satellite Apps](docs/adr/0004-entry-erp-shell-and-app-extraction.md)** — Unified single-origin navigation shell (`apps/shell`, `packages/shared-ui`) with isolated operational apps: **Entry.Lease** (`/leases`), **Entry.Loan** (`/loans`), **Entry.Stock** (`/stock`), and **Entry.Pay** (`/payroll`).
* **[Technical Specifications (`docs/specs/`)](docs/specs/canonical-accounting-commands.md)** — Canonical Accounting Commands, Event Outbox & Webhooks, Shared Business Dimensions, Operations UX IA, Reporting Spec, Tax Presets, CSP Policy, and Accessibility Audit Record.
* **[Competitive Analysis (`docs/competitive-analysis/`)](docs/competitive-analysis/README.md)** — Evidence-based comparisons of Entry against SAP, Oracle NetSuite and other ERP platforms, including the [source-backed Entry capability audit](docs/competitive-analysis/entry-capability-audit.md), capability coverage, test evidence and product disposition.
- **[User Manual (`docs/manual/`)](docs/manual/index.html)** — Offline accountancy training guide & Tutorial DSL reference (also served live at `/manual`)
- **[Architecture Docs (`dev-docs/`)](dev-docs/environment-lifecycle-and-promotion.md)** — DEV → TEST → PROD lifecycle & promotion design

---

## Tech Stack

- **Runtime:** Node.js with built-in `node:sqlite`; the repository's previous ≥22.5 claim is under review because Catalog migration uses a newer SQLite API. See [Supported Platforms & Component Compatibility](docs/supported-platforms.md) for the provisional floor and tested default.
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
