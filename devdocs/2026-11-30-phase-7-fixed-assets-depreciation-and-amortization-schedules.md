# Phase 7 Implementation: Fixed Asset Register, Depreciation & Prepaid/Deferred Schedules

- **Date:** 2026-11-30
- **Commit:** `f66bc32` (`Implement Phase 7: fixed asset register, monthly depreciation, asset disposals, and prepaid/deferred amortization schedules`)
- **Scope:** Fixed Asset Register with straight-line monthly depreciation (strictly excluding Land), automated Gain/Loss on Asset Disposal, and Prepaid Expense & Deferred Revenue amortization schedules from the prioritized accountancy roadmap (AccountingCoach Sections 7 & 12).

---

## 1. Overview

Phase 7 adds a dedicated Fixed Asset & Amortization Schedule engine (`src/assets.js`), SQLite schema (`src/db.js`), 9 REST endpoints (`src/app.js`), and an interactive **Assets & Schedules** modal (`public/assets.js`) accessible from the **Chart of Accounts** tab. All monthly depreciation and amortization runs post balanced `adjusting` journal entries through `ledger.createJournalEntry` — inheriting the Section 12 zero-cash adjusting guardrail, Phase 6 monthly fiscal period locks, and full auditability.

---

## 2. Database Schema & Migrations (`src/db.js`)

Added via idempotent migration `ensurePhase7FixedAssetsAndSchedulesSchema(db)`:

### 2.1 `fixed_assets` & `fixed_asset_depreciation_runs`

| Table / Column | Constraints & Purpose |
| --- | --- |
| `fixed_assets` | `id`, `ledger_id`, `asset_code`, `name`, `asset_account_id`, `accum_depr_account_id` (nullable for Land), `depr_expense_account_id` (nullable for Land), `purchase_date` (`YYYY-MM-DD`), `cost_cents > 0`, `salvage_value_cents >= 0`, `useful_life_months >= 0`, `method` (`'straight_line'`), `is_land` (`0 \| 1`), `accumulated_depreciation_cents`, `last_depreciated_month`, `status` (`'active' \| 'fully_depreciated' \| 'disposed'`), `disposal_date`, `disposal_proceeds_cents`, `disposal_entry_id`, `disposal_gain_loss_cents`, `notes`, audit columns |
| `fixed_asset_depreciation_runs` | `id`, `asset_id`, `ledger_id`, `period_month` (`YYYY-MM`), `entry_date` (month-end `YYYY-MM-DD`), `amount_cents`, `journal_entry_id`, `created_at`, `UNIQUE (asset_id, period_month)` for 100% idempotency |

### 2.2 `amortization_schedules` & `amortization_runs`

| Table / Column | Constraints & Purpose |
| --- | --- |
| `amortization_schedules` | `id`, `ledger_id`, `name`, `schedule_type` (`'prepaid_expense' \| 'deferred_revenue'`), `balance_sheet_account_id`, `income_statement_account_id`, `start_date`, `total_amount_cents > 0`, `total_months >= 1`, `recognized_cents`, `months_recognized`, `status` (`'active' \| 'completed' \| 'cancelled'`), `notes`, audit columns |
| `amortization_runs` | `id`, `schedule_id`, `ledger_id`, `period_month` (`YYYY-MM`), `entry_date`, `amount_cents`, `journal_entry_id`, `created_at`, `UNIQUE (schedule_id, period_month)` for 100% idempotency |

---

## 3. Fixed Assets & Amortization Engine (`src/assets.js`)

Exported via `createAssets(db, ledger)`:

### 3.1 Fixed Assets & Monthly Depreciation

- **Land Guardrail (`isLand = true`)**: Land is **never depreciated** under GAAP (`depreciableBaseCents = 0`, `monthlyDepreciationCents = 0`, `accumDeprAccountId = null`, `deprExpenseAccountId = null`); `postMonthlyDepreciation` always skips Land assets.
- **Straight-Line Depreciation & Strict Cap (`postMonthlyDepreciation`)**:
  - Computes `Math.round((cost - salvage) / useful_life_months)` and strictly caps each posting at `remaining = depreciableBase - accumulated` (reconciling any rounding remainder on the final scheduled month so cumulative depreciation never exceeds `cost - salvage`).
  - Posts an `adjusting` entry (`adjustingCategory: 'depreciation'`) dated on the last calendar day of `periodMonth`: `Dr Depreciation Expense / Cr Accumulated Depreciation`.
  - Records `fixed_asset_depreciation_runs` (`UNIQUE (asset_id, period_month)`) so re-running the same month is completely idempotent, and transitions `status` to `'fully_depreciated'` once `accumulated >= cost - salvage`.

### 3.2 Asset Disposal (`disposeFixedAsset`)

- Computes `Book Value = Cost − Accumulated Depreciation` and `Gain / Loss = Proceeds − Book Value`.
- Posts a single balanced `standard` journal entry dated `disposalDate`:
  - `Dr Cash / Proceeds Account` (if `proceeds > 0`)
  - `Dr Accumulated Depreciation` (if `accumulated > 0`)
  - `Dr Loss on Disposal` (if `gainLoss < 0`)
  - `Cr Asset Account` (full historical `cost`)
  - `Cr Gain on Disposal` (if `gainLoss > 0`)
- Transitions the asset to `status = 'disposed'` and stores disposal date, proceeds, gain/loss, and linked `disposal_entry_id`.

### 3.3 Prepaid Expense & Deferred Revenue Schedules (`postMonthlyAmortization`)

- Validates account types by schedule kind (`prepaid_expense`: non-cash Asset + Expense; `deferred_revenue`: Liability + Income).
- Splits `total_amount_cents` across `total_months` with exact final-month penny reconciliation (e.g., `$1,000.00 / 3` posts `$333.33`, `$333.33`, `$333.34`).
- Posts balanced `adjusting` entries (`Dr Expense / Cr Prepaid Asset` with `adjustingCategory: 'deferred_expense'`, or `Dr Deferred Revenue / Cr Revenue` with `adjustingCategory: 'deferred_revenue'`), idempotent via `amortization_runs`, and marks `status = 'completed'` once fully recognized.

---

## 4. API Endpoints (`src/app.js`)

Added 9 endpoints honoring `?ledgerId=` and RBAC:

- `GET /api/fixed-assets` (`ledger.view`)
- `POST /api/fixed-assets` (`journal.create`)
- `DELETE /api/fixed-assets/:id` (`accounts.manage`)
- `POST /api/fixed-assets/depreciate` (`journal.create`, audited as `fixed_asset.depreciate`)
- `POST /api/fixed-assets/:id/dispose` (`journal.create`, audited as `fixed_asset.dispose`)
- `GET /api/amortization-schedules` (`ledger.view`)
- `POST /api/amortization-schedules` (`journal.create`)
- `DELETE /api/amortization-schedules/:id` (`accounts.manage`)
- `POST /api/amortization-schedules/recognize` (`journal.create`, audited as `schedule.amortize`)

---

## 5. Frontend UI (`public/index.html`, `public/assets.js`, `public/app.js`, `public/settings.js`)

- Added **`Assets & Schedules`** button (`#open-assets-btn`) in the Chart of Accounts header opening `#assets-dialog` with a 2-tab switcher:
  - **Fixed Asset Register**: 4-card KPI strip (`Total Cost`, `Accumulated Depr.`, `Net Book Value`, `Active Assets`), month selector + **`Post Monthly Depreciation`** button, asset table with `Dispose` / Delete actions, inline **Record Asset Disposal** panel with live Gain/Loss preview, and **`+ Register Fixed Asset`** form with a **`Land (never depreciated under GAAP)`** toggle that hides depreciation fields when checked.
  - **Prepaid & Deferred Schedules**: Month selector + **`Post Monthly Amortization`** button, schedules table showing progress (`monthsRecognized / totalMonths`), and **`+ New Prepaid / Deferred Schedule`** form that dynamically adapts account labels and pickers for Prepaid Expense vs. Deferred Revenue.
- Added Audit Trail badges in `public/settings.js` for `fixed_asset.depreciate`, `fixed_asset.dispose`, and `schedule.amortize`.

---

## 6. Verification

- **Unit Tests (`test/ledger.test.js`)**: Added `Phase 7 fixed assets (land never depreciated, straight-line cap, gain/loss disposal) and prepaid/deferred amortization schedules work end-to-end` — all **31/31** unit tests pass (`0` failures), verifying:
  - Land (`$100,000`, `isLand: true`) is never depreciated.
  - Delivery Van (`$10,000` cost, `$1,000` salvage, 3 months) posts `$3,000/mo`, is idempotent on repeat runs, caps strictly at `$9,000` (`fully_depreciated`), and posts `$0` in month 4.
  - Disposal with Gain (`$2,500` proceeds vs `$1,000` NBV = `+$1,500` Gain) and Disposal with Loss (`$1,200` proceeds vs `$2,000` NBV = `-$800` Loss) clear asset & accumulated depreciation accounts and post exact balanced entries.
  - Prepaid Insurance (`$1,000 / 3` months) reconciles to the exact cent (`$333.33 + $333.33 + $333.34 = $1,000.00`) and Deferred Revenue (`$600 / 2` months) completes cleanly with idempotency.
- **Live Browser Verification (`http://localhost:3000/`)**: Verified `#assets-dialog` on both tabs (KPI cards, Land checkbox toggling `#fa-depr-fields`, Schedule type switcher updating account labels) with zero console errors and zero failed network requests.
