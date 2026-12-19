# Improvement Plan: Novated Lease UI & Mid-Term Onboarding (`erp.leasing`)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.lease
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 2 (Novated Onboarding UX)
> **Linked Issues:** #66

> **Objective:** Resolve the usability, data-model, and ledger-integration gaps in the Novated Lease vehicle form (`Edit Vehicle` / `Vehicles & Residual Progress`) so learners and personal-finance users can cleanly distinguish fixed end-of-term residuals from moving payout quotes, estimate unknown residuals using ATO minimums, and onboard existing mid-term leases with accurate opening balances into `Entry.Books`.
>
> **Architectural Alignment:** Designed for the unified **`erp.leasing`** module (merging `10. Entry.Lease (Novated)` into `erp.leasing` under the `NOVATED_PACKAGING` profile) while keeping **`Entry.Books`** (`books.db` v3 / `books-api 1.2`) as the authoritative, immutable General Ledger.

---

## 1. Problem Statement & Current Gaps

When onboarding an existing novated lease (for example, a vehicle leased in `2024` that is added to Entry.ERP well after inception), the current **Edit Vehicle** form breaks down in three ways:

1. **Conflation of Fixed Contractual Residual vs. Moving Balances:**
   * The contractual **End-of-Term Residual (Balloon) Value** is fixed at lease inception (per ATO minimum residual tables) and does not change month to month.
   * What changes over time are the **Residual Savings Balance** (accumulated in the linked savings GL account, e.g., `1260 · Car Residue Account`) and the financier's **Early Payout / Termination Quote**.
   * Presenting two bare `0` inputs (`Residual Ex-GST ($)` and `Residual Inc-GST ($)`) with no guidance or auto-calculation leaves users thinking the residual itself is a moving target—or forces them to enter `0` when the original contract isn't handy, which breaks "Residual Progress" tracking.
2. **No "Unknown / Estimate" Path for Contractual Residual:**
   * The form already captures **Lease Start**, **Lease End**, and **FBT Base Cost ($)**—everything needed to compute the ATO minimum residual percentage—yet requires the user to manually calculate and type both Ex-GST and Inc-GST residual figures.
3. **No Mid-Term / Existing Lease Opening-Balance Workflow:**
   * Users adding an active lease mid-term already have accumulated balances in their Residual Savings account (`1260`) and Packaging Pool (`1310 · SmartSalary Packaging Pool`). Currently, the form only lets them *select* those GL accounts without providing an **As-Of Date** and **Opening Balances** workflow to bring those subledger/GL balances up to date.

---

## 2. Proposed UI Redesign (`Edit Vehicle` Form)

Restructure the **Add / Edit Vehicle** panel into three clear, logically separated sections:

### Section A: Contract Terms (Fixed at Inception)
* **Vehicle Label**, **Financier**, **Status** (`Active`, `Paid Out`, `Refinanced`, `Transferred`), **Lease Start**, **Lease End**, **FBT Base Cost ($)**, and **FBT Treatment** (e.g., `Statutory Fraction (20% ECM)`, `EV FBT Exempt`).
* **Contractual End-of-Term Residual (Balloon):**
  * Replace the two disconnected `0` inputs with a **single linked residual input** paired with an **Ex-GST / Inc-GST** toggle (automatically calculating and displaying the paired figure at 10% GST using integer-cent math).
  * Add an inline helper button: **"Estimate from ATO Minimum"** — computes the standard ATO minimum residual percentage from the lease term (`Lease Start` → `Lease End`) and `FBT Base Cost ($)` (e.g., 1 yr: `65.63%`, 2 yrs: `56.25%`, 3 yrs: `46.88%`, 4 yrs: `37.50%`, 5 yrs: `28.13%`), populates the field, and flags the value with an **`Estimated`** badge until the user confirms the exact figure from their financier contract.
  * Include concise helper text: *"Fixed lump-sum balloon payable at lease end (does not change month to month)."*

### Section B: Linked General Ledger Accounts
* **Residual Savings GL (optional):** e.g., `1260 · Car Residue Account`
* **Packaging Pool GL (optional):** e.g., `1310 · SmartSalary Packaging Pool`
* Display the current live GL balance next to each selected account so the user immediately sees what `Entry.Books` currently holds.

### Section C: Existing Lease Opening Balances (Mid-Term Onboarding)
* Collapsible toggle / checkbox: **"This lease started before I began tracking in Entry.ERP"** (auto-expanded when `Lease Start` is more than 30 days in the past and no opening balance has been recorded yet).
* **Opening Balance As-Of Date:** Date picker defaulting to today (or the start of the active fiscal period).
* **Residual Savings Opening Balance ($):** Current amount already set aside toward the balloon as of that date.
* **Packaging Pool Opening Balance ($):** Current unspent salary-packaging funds held by the provider (e.g., SmartSalary) as of that date.
* **Post Opening Balances to Entry.Books (checkbox, default ON when balances > $0):** Emits an idempotent `novated.opening_balance_recorded` event (or linked opening-balance journal) so `1260` and `1310` reflect true starting balances without manual journal hacks.
* **Latest Early Payout Quote (Optional Snapshot):**
  * Separate, clearly labeled informational field (**Payout Quote ($)** + **Quote Date**) stored on the vehicle record for personal reference/net-equity tracking, explicitly separated from the fixed contractual residual so the two are never confused.

---

## 3. Data Model & Schema Updates (`erp.leasing`)

Extend the novated vehicle schema (`src/models/finance/novated-lease-schema.js` / `erp.leasing` migrations) with forward-only, backward-compatible columns:

| Column | Type | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `residual_ex_gst_cents` | `INTEGER` | `0` | Canonical integer-cent Ex-GST contractual balloon |
| `residual_inc_gst_cents` | `INTEGER` | `0` | Canonical integer-cent Inc-GST contractual balloon |
| `residual_is_estimated` | `INTEGER` | `0` | `1` if populated via ATO minimum estimator, `0` if confirmed |
| `ato_minimum_residual_bps` | `INTEGER` | `NULL` | Basis points used when estimated (e.g., `2813` = `28.13%`) |
| `midterm_as_of_date` | `TEXT` | `NULL` | ISO date (`YYYY-MM-DD`) of mid-term onboarding snapshot |
| `opening_residual_savings_cents` | `INTEGER` | `0` | Opening balance recorded for Residual Savings GL |
| `opening_packaging_pool_cents` | `INTEGER` | `0` | Opening balance recorded for Packaging Pool GL |
| `opening_journal_entry_id` | `INTEGER` | `NULL` | Reference to the posted `Entry.Books` opening journal (idempotency guard) |
| `latest_payout_quote_cents` | `INTEGER` | `NULL` | Informational early-payout quote snapshot (non-GL) |
| `latest_payout_quote_date` | `TEXT` | `NULL` | Date the early-payout quote was obtained |

### ATO Minimum Residual Helper (`src/models/finance/ato-residual.js`)
* Pure deterministic helper calculating term years from `leaseStart` and `leaseEnd` and returning the standard ATO minimum residual percentage in basis points (`6563`, `5625`, `4688`, `3750`, `2813`) along with integer-cent Ex-GST and Inc-GST estimates.

---

## 4. `Entry.Books` Integration & Control Account Alignment

1. **Idempotent Opening-Balance Posting:**
   * When a user saves mid-term opening balances with **Post Opening Balances to Entry.Books** enabled, `erp.leasing` emits a deterministic ledger event (`novated.opening_balance_recorded`) with an idempotency key (`novated-opening:<vehicleId>:<asOfDate>`) to `POST /api/v1/ledger-events`.
   * Respects `Entry.Books` **Control Account Enforcement** (`owner_module_key = 'erp.leasing'`) and **Configurable Posting Rules Engine** (`books.db` v3), offsetting against the user's configured Opening Balance Equity / Retained Earnings account.
   * Stores `opening_journal_entry_id` on the vehicle record; if the user later edits opening balances, `erp.leasing` triggers a linked reversal of the prior opening journal before posting the updated opening balance (preserving journal immutability).
2. **Residual Progress Bar Calculation:**
   * Update the **Vehicles & Residual Progress** summary card to compute progress as:
     $$\text{Progress \%} = \frac{\text{Current GL Balance of Residual Savings Account}}{\text{Contractual Residual (Ex-GST or Inc-GST per tax setting)}} \times 100$$
   * Display an **`Estimated Residual`** pill if `residual_is_estimated === 1`, and show the optional **Latest Payout Quote** separately in a secondary metadata line (`Payout quote: $X as of YYYY-MM-DD`) so it never distorts the balloon progress bar.

---

## 5. Antigravity Execution Checklist

When executing this plan in Antigravity:

- [ ] **Consolidation Check:** Confirm `10. Entry.Lease (Novated)` is merged under `erp.leasing` (`NOVATED_PACKAGING` profile) before modifying routes/views so no duplicate legacy files remain.
- [ ] **ATO Residual Helper:** Add `src/models/finance/ato-residual.js` with unit tests covering 1–5 year lease terms and integer-cent Ex-GST / Inc-GST conversions.
- [ ] **Schema Migration:** Add forward-only migration columns for `residual_is_estimated`, `ato_minimum_residual_bps`, `midterm_as_of_date`, `opening_*_cents`, `opening_journal_entry_id`, and `latest_payout_quote_*`.
- [ ] **UI Overhaul (`Edit Vehicle` & `Vehicles & Residual Progress`):**
  - [ ] Link Ex-GST and Inc-GST residual inputs with automatic 10% GST calculation.
  - [ ] Add the **"Estimate from ATO Minimum"** button and **`Estimated`** badge.
  - [ ] Add the **Existing Lease Opening Balances** section (As-Of Date, Residual Savings Opening Balance, Packaging Pool Opening Balance, and Post to `Entry.Books` toggle).
  - [ ] Add the optional **Latest Early Payout Quote** snapshot field, clearly separated from the contractual residual.
- [ ] **`Entry.Books` Event & Reversal Wiring:** Wire `novated.opening_balance_recorded` through `/api/v1/ledger-events` (with idempotency and linked reversal on edit) and verify `GET /api/v1/reports/control-account-tie-out` reconciles cleanly.
- [ ] **Tests & Manual Update:** Add E2E tests covering mid-term vehicle onboarding, ATO residual estimation, opening-balance posting/editing, and update the `erp.leasing` User Manual section.