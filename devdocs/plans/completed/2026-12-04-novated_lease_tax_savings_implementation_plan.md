# Salary-Packaged Novated Lease & Tax Savings — Implementation Plan

## 1. Objective & Problem Statement

Salary-packaged novated leases (administered through salary packaging providers such as SmartSalary, SmartFleet, Maxxia, RemServ, or similar) combine pre-tax salary sacrifice deductions, post-tax Employee Contribution Method (ECM) deductions, employer GST input tax credit pass-throughs, and running-cost budget pools.

Because payroll deductions occur per pay cycle (weekly, fortnightly, or monthly), provider disbursements occur on separate schedules (typically monthly or on-claim), and leases can start, refinance, terminate early, or end due to an insurance write-off, standard personal expense tracking often obscures:

1. **How much tax the lease actually saves** compared to buying and running the vehicle(s) out of after-tax income,
2. **How much unspent running-cost pool credit or liability** sits with the packaging provider at any point in time, and
3. **How mid-term lifecycle changes** (new vehicles phasing in, existing leases ending, or total-loss write-off settlements) affect ongoing pay deductions and residual obligations.

This plan outlines a generic, non-destructive extension for `entry` to track one or more salary-packaged novated leases, reconcile payroll deductions against provider statements, and calculate true net tax and GST savings.

---

## 2. Core Design Principles

1. **Generic & Provider-Agnostic:** Supports any salary packaging provider, employer pay frequency (`weekly`, `fortnightly`, `monthly`), and single- or multi-vehicle household setup without hardcoding specific employers, plate numbers, or vendors.
2. **Lifecycle & Effective-Date Driven:** Vehicles transition cleanly across states (`quoted`, `active`, `terminating`, `written_off`, `closed`), and deduction schedules are effective-dated so historical pay runs remain intact when leases start or end.
3. **Separate Pool Funding from Actual Outlays:** Distinguishes scheduled payroll deductions (money transferred into the packaging pool) from actual financier lease payments, insurance/rego/fuel disbursements, and employee reimbursements.
4. **Transparent Counterfactual Tax Savings:** Measures actual tax benefit by comparing **Baseline (Non-Packaged Out-of-Pocket)** against **Packaged (Pre-Tax + Post-Tax ECM + Residual + GST Credits)** using the employee's marginal tax bracket, Medicare levy, and any Reportable Fringe Benefits Amount (RFBA) impact.

---

## 3. Data Model & Schema Design (Per-System SQLite)

All new tables are additive and initialized idempotently alongside existing ledger tables.

### 3.1 Packaging Accounts (`packaging_accounts`)
Represents an employee's salary packaging arrangement with an employer and administrator:
* `id` (PK)
* `employee_name` (TEXT)
* `employer_name` (TEXT, nullable)
* `provider_name` (TEXT — e.g., SmartSalary, Maxxia, RemServ)
* `account_ref` (TEXT, nullable)
* `pay_frequency` (TEXT — `weekly` | `fortnightly` | `monthly`)
* `account_admin_fee_pretax` (NUMERIC, default `0`)
* `notes` (TEXT, nullable)

### 3.2 Novated Lease Vehicles (`novated_leases`)
Supports one or multiple vehicles under a packaging account:
* `id` (PK)
* `packaging_account_id` (FK -> `packaging_accounts.id`)
* `vehicle_label` (TEXT — e.g., year/make/model or registration identifier)
* `financier_name` (TEXT, nullable)
* `contract_ref` (TEXT, nullable)
* `status` (TEXT — `quoted` | `active` | `terminating` | `written_off` | `closed`)
* `lease_start_date` (DATE)
* `lease_end_date` (DATE)
* `termination_date` (DATE, nullable — populated on early payout or write-off)
* `fbt_base_cost` (NUMERIC)
* `fbt_treatment` (TEXT — `statutory_fraction` | `operating_cost` | `ev_exempt`)
* `statutory_rate` (NUMERIC — e.g., `0.20` for 20% statutory method, `0.00` for FBT-exempt EVs)
* `annual_ecm_target` (NUMERIC — post-tax contribution required to reduce FBT liability to `$0`)
* `monthly_lease_net` (NUMERIC — ex-GST finance payment)
* `monthly_lease_gst` (NUMERIC — GST component handled via employer/package)
* `residual_value_ex_gst` (NUMERIC)
* `residual_value_inc_gst` (NUMERIC)
* `residual_asset_account_id` (FK -> `accounts.id`, nullable — links to a dedicated residual savings bucket)
* `pool_liability_account_id` (FK -> `accounts.id`, nullable — optional link to a lease pool clearing/liability account)

### 3.3 Effective-Dated Deduction Schedules (`lease_deduction_schedules`)
Captures itemized pay-cycle deductions per vehicle (or account-level fee) over a date window so step-changes when vehicles start or finish are modeled accurately:
* `id` (PK)
* `packaging_account_id` (FK -> `packaging_accounts.id`)
* `novated_lease_id` (FK -> `novated_leases.id`, nullable for account-wide admin fees)
* `effective_from` (DATE)
* `effective_to` (DATE, nullable)
* `component_type` (TEXT — `lease_finance` | `fuel` | `maintenance` | `rego_ctp` | `tyres` | `insurance` | `roadside` | `vmp_fee` | `contribution_gst` | `admin_fee` | `other`)
* `tax_type` (TEXT — `pre_tax` | `post_tax`)
* `amount_per_pay` (NUMERIC)

### 3.4 Pay-Cycle Deductions & Provider Activity (`lease_ledger_events`)
Records actual payroll deductions, provider disbursements, reimbursements, and termination/write-off settlements:
* `id` (PK)
* `packaging_account_id` (FK -> `packaging_accounts.id`)
* `novated_lease_id` (FK -> `novated_leases.id`, nullable)
* `journal_entry_id` (FK -> `journal_entries.id`, nullable — links to posted double-entry record)
* `event_date` (DATE)
* `event_type` (TEXT — `payroll_deduction` | `financier_payment` | `running_cost_disbursement` | `employee_reimbursement` | `write_off_settlement` | `pool_adjustment`)
* `pre_tax_amount` (NUMERIC, default `0`)
* `post_tax_amount` (NUMERIC, default `0`)
* `gst_credit_amount` (NUMERIC, default `0`)
* `memo` (TEXT, nullable)

---

## 4. Ledger Integration & Lifecycle Accounting

1. **Standard Pay-Cycle Entry:**
   * When recording net pay (`4000 Salary & Wages` / `1100 Checking & Offset`), the user can either record net cash received directly (with lease deductions tracked in the shadow lease schedule) or post gross-to-net lines against a lease pool clearing account (`2300 Novated Lease Pool / Liability`) so unspent package funds are visible on the Balance Sheet.
2. **Residual / Balloon Accumulation:**
   * Transfers into a dedicated residual savings bucket (e.g., `1260 Car Residue Account`) remain pure asset-to-asset transfers (`DR 1260` / `CR 1100`) and track progress toward `residual_value_inc_gst` at lease end.
3. **Early Termination & Total-Loss Write-Off Workflow:**
   * Setting a lease status to `written_off` or `closed` with a `termination_date` immediately stops forward projections for that vehicle.
   * A dedicated **Settlement Summary** records:
     * Insurer payout received by financier,
     * Contract payout/termination figure,
     * Net shortfall paid or surplus refunded, and
     * Unused running-cost pool credit refunded or transferred to remaining active leases.

---

## 5. Actual Tax & GST Savings Calculation Engine

To answer *"How much tax is this actually saving us?"*, the reporting engine compares **Baseline (After-Tax Ownership)** vs. **Novated Lease Package** over any selected Australian Financial Year (`1 July – 30 June`), FBT Year (`1 April – 31 March`), or full lease term:

### 5.1 Income Tax + Medicare Levy Saved
$$\text{Income Tax Saved} = \text{Tax}(Y_{\text{gross}}) - \text{Tax}(Y_{\text{gross}} - D_{\text{pre-tax}})$$
* Evaluates progressive Australian resident income tax brackets plus the 2% Medicare levy across the exact pre-tax salary sacrifice amount ($D_{\text{pre-tax}}$) deducted during the period.
* Optionally models **Adjusted Taxable Income (ATI)** effects where a non-exempt vehicle generates a Reportable Fringe Benefits Amount (RFBA) or impacts HELP/HECS repayment thresholds.
* Post-tax ECM deductions ($D_{\text{post-tax}}$) are excluded from the taxable-income reduction (since they come from after-tax pay) and instead credited against the vehicle's FBT taxable value to keep FBT liability at `$0`.

### 5.2 GST Input Tax Credit Savings
$$\text{GST Saved} = \text{GST}_{\text{finance}} + \text{GST}_{\text{running\_costs}} - \text{GST}_{\text{contribution}}$$
* Captures the GST component saved on monthly finance payments and eligible running-cost disbursements where the employer claims the input tax credit and passes the ex-GST cost through the package.

### 5.3 Net Cash & Total Benefit Comparison
$$\text{Net Package Cash Outflow} = \left(D_{\text{pre-tax}} - \text{Income Tax Saved}\right) + D_{\text{post-tax}} + \text{Net Residual / Settlement Cost} - \text{Reimbursements}$$
$$\text{Actual Net Benefit} = \text{Counterfactual After-Tax Vehicle Cost} - \text{Net Package Cash Outflow}$$

---

## 6. User Interface & Reporting Views

1. **Novated Lease Overview & Fleet Cards:**
   * Displays active vs. closed/written-off vehicles, lease end countdowns, monthly finance commitments, and residual savings progress.
   * Shows combined current pay-cycle deductions (`Pre-Tax`, `Post-Tax ECM`, and `Total Package Deduction`) derived from active effective-dated schedules.
2. **Schedule & Statement Importer / Editor:**
   * Structured form (with optional text/PDF confirmation-report parser) to load or update itemized deduction schedules when a new vehicle starts or an existing lease ends.
3. **Pool & Statement Reconciliation Tab:**
   * Compares cumulative payroll deductions collected against actual financier payments, insurance/VMP/roadside disbursements, and reimbursements to highlight current package pool balance.
4. **Actual Tax Savings Report:**
   * Side-by-side breakdown by Australian Financial Year (`1 Jul – 30 Jun`) showing:
     * Total Pre-Tax Sacrifice vs. Post-Tax ECM Paid,
     * Estimated Income Tax & Medicare Levy Saved (at configurable marginal rate or full progressive tax table),
     * Net GST Credits Captured, and
     * True Net Cost vs. Out-of-Pocket Ownership.

---

## 7. Phased Implementation Roadmap

### Phase 1: Schema & Core Schedule Engine
* Add `packaging_accounts`, `novated_leases`, `lease_deduction_schedules`, and `lease_ledger_events` tables via idempotent SQLite migrations.
* Implement effective-date schedule resolution and vehicle status transitions (`active`, `written_off`, `closed`).

### Phase 2: Tax & GST Savings Calculator
* Build the progressive Australian tax + Medicare levy differential calculator and GST net-credit aggregator.
* Support Australian Financial Year (`1 Jul – 30 Jun`) and FBT Year (`1 Apr – 31 Mar`) filtering.

### Phase 3: UI Views, Reconciliation & Report Import
* Add the Novated Lease dashboard, schedule editor, write-off/termination settlement modal, and optional confirmation report parser.
* Link residual tracking and optional pool clearing balances to existing ledger accounts.

### Phase 4: Verification & Testing
* Add automated tests covering multi-vehicle overlapping schedules, effective-date step changes, write-off termination cutoffs, and tax/GST savings calculations across marginal tax brackets.