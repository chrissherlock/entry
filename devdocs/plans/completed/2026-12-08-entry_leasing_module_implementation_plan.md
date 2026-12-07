# Entry Leasing Module (`erp.leasing`) — Comprehensive Implementation Plan

> **Architectural Scope & Disclaimer:** This plan translates the equipment leasing domain mechanics from Nevitt & Fabozzi (*Equipment Leasing*, 4th ed.) and Contino (*The Complete Equipment-Leasing Handbook*) into a modular ERP subledger design for **Entry**, extended with modern **AASB 16 / IFRS 16** and **ASC 842** lease accounting engines, an optional **Australian Novated Lease (`NOVATED_PACKAGING`)** extension profile, a **Role-Based Access Control (RBAC) & Segregation of Duties** model, and a full **Documentation, Mazo & Personal Finances Tutorial** rollout. It is an engineering and domain-architecture blueprint—not legal, tax, FBT, or accounting advice. Authoritative accounting postings, period locks, tax rules, and financial statements remain owned by `erp.books`.

## 1. Architectural Principles & System Boundary

`erp.leasing` operates as a **standalone operational and contract-lifecycle subledger** that supports **Lessee**, **Lessor**, and **Novating Employer** roles within a unified domain model.

* **Separation of Concerns:**

  * **`erp.leasing` owns:** RFQs/proposals, credit underwriting, master agreements, schedules, asset/delivery/acceptance state, payment & adjustment schedules, Stipulated Loss Value (SLV) & Termination Value (TV) tables, compliance artifacts (UCC-1 / PPSR filings, insurance, waivers), AASB 16 / IFRS 16 & ASC 842 measurement schedules, novated deeds & packaging pools, end-of-term/remarketing workflows, pricing/valuation analytics, and lease-level approval/SoD enforcement.

  * **`erp.payroll` owns (for Novated Employer books):** Executing pre-tax and post-tax (ECM) salary-packaging deductions on each pay run and reporting actual amounts deducted.

  * **`erp.books` owns:** General ledger accounts, double-entry journal postings, fiscal period locks, statutory/tax depreciation books, GST/FBT reporting accounts, financial statements, and consolidated reporting.

* **Event-Driven Financial Integration:**

  * Every financially significant lifecycle transition in `erp.leasing` writes to a transactional outbox and emits structured events to `erp.books` with mandatory `Idempotency-Key` and `X-Request-Id` headers.

  * `erp.leasing` never mutates GL balances directly.

* **Configurable Multi-Standard Accounting:**

  * Each book/entity configures its governing lease accounting standard (`AASB16_IFRS16`, `ASC842`, or legacy `FAS13` for historical reference/comparison).

  * `erp.leasing` stores the raw contract economics (term, economic life, FMV, implicit/incremental borrowing rates, fixed/variable/index-linked payments, executory costs, residual value guarantees, initial direct costs, lease incentives) and computes standard-specific Right-of-Use (ROU) asset, lease liability, and lessor net-investment schedules.

## 2. Supported Lease Structures & Counterparty Model

### 2.1 Lease Structures

The module supports a unified contract/schedule hierarchy capable of representing:

1. **Tax-Oriented True Leases (Guideline Leases):** Single-investor (direct) leases and leveraged leases with FMV purchase/renewal options.

2. **Non-Tax-Oriented / Conditional Sale Leases:** Leases intended as security, hire-purchase, and money-over-money leases (nominal/bargain purchase options or automatic title transfer).

3. **Operating Leases (Short-Term / Non-Payout):** Service or wet leases where the lessor retains substantial residual/remarketing risk and may bundle maintenance, insurance, or taxes.

4. **TRAC Leases:** Open-end motor vehicle leases with Terminal Rental Adjustment Clauses and lessee business-use certifications.

5. **Novated Leases (`NOVATED_PACKAGING` Extension Profile):** Three-party Australian motor vehicle leases (Employee, Employer, Financier/Packaging Provider) layered over the open-end vehicle lease engine via a Deed of Novation and an operational running-cost packaging pool.

6. **Synthetic Leases:** Off-balance-sheet/operating structures for accounting (where applicable) while treated as a loan/ownership for tax, including multi-tranche (A/B/C) funding structures.

7. **Master Leases & Schedules:** Reusable boilerplate master agreement with multiple independent schedules (each acting as a distinct lease/collateral unit).

8. **Specialized Programs:** Sale-and-leasebacks, vendor/dealer programs, facility leases (with construction/interim financing and support agreements), and cross-border leases.

### 2.2 Multi-Party Role Model

A single lease or schedule links to multiple counterparties via a role-based join table:

* **Core Roles:** `LESSEE`, `LESSOR`, `VENDOR` (Manufacturer/Dealer), `GUARANTOR` (Corporate/Individual/Vendor), `BROKER_ADVISER` (Packager/Underwriter).

* **Novated Lease Roles:** `NOVATING_EMPLOYER`, `PACKAGING_PROVIDER` (Salary Packaging Administrator).

* **Structured/Leveraged Roles:** `EQUITY_PARTICIPANT`, `DEBT_PARTICIPANT` (Lender), `OWNER_TRUSTEE`, `INDENTURE_TRUSTEE`, `SERVICER`, `BACKUP_SERVICER`, `LOCKBOX_AGENT`.

## 3. End-to-End Functional Modules

### 3.1 Origination, Bidding & Underwriting

* **Lessee RFQ & Bid Management (Contino Ch. 2):**

  * Generate standardized Request-for-Quote (RFQ) / Deal Sheets specifying equipment, cost leeway ($\pm\%$), terms, payment modes (advance/arrears), desired options, and required SLV/TV tables.

  * Track competing **Proposal Letters** (Direct vs. Underwritten; Firm vs. Best-Efforts), commitment cut-off dates, and side-by-side Proposal Evaluation Worksheets.

* **Lessor Credit & Risk Grading (Nevitt Ch. 8, Contino Ch. 11):**

  * Capture credit applications, bank/trade references, financial statements, and credit committee approvals (with formal sign-off audit trails).

  * Assign and periodically review internal **Credit Grades**: `EXCELLENT`, `GOOD`, `SPECIAL_MENTION`, `SUBSTANDARD`, `DOUBTFUL`, feeding a quarterly **Credit-Watch List**.

### 3.2 Pricing, Valuation & Analytics Engine

* **Lessee Lease-vs.-Borrow-to-Buy Engine (Nevitt Ch. 6, Contino Ch. 9):**

  * Compute **Net Present Value (NPV)** of direct cash flows from leasing vs. borrowing to buy using the adjusted discount rate:

    $$
    \text{ADR} = \left(1 - \text{Marginal Tax Rate} \times \text{Debt Displacement Rate}\right) \times \text{Borrowing Rate}
    $$

  * Support the **Equivalent Loan** comparison, **After-Tax Interest Rate** comparison, **Sensitivity Analysis** (varying discount rates, debt displacement, and residual values), and the **Generalized Tax-Holiday / NOL Model** (Franks & Hodges) for lessees in non-taxpaying positions.

* **Lessor Pricing & Yield Engine (Nevitt Ch. 18, Contino Ch. 9):**

  * Compute pre-tax and after-tax **IRR** for single-investor leases.

  * Implement **Standard Sinking Fund Method (SSFM)** and **Multiple Investment Sinking Fund (MISF)** yield calculations for leveraged leases with mixed cash flows.

  * Generate **Stipulated Loss Value (SLV / Casualty Value)** and **Termination Value (TV)** percentage schedules by payment period, accounting for unrecovered investment, debt payoff, tax recapture/gross-up, and booked/expected residual.

### 3.3 Procurement, Closing & Documentation Lifecycle

* **Pre-Commencement Workflow:**

  * Track **Purchase Agreement Assignments** (lessee assigns purchase rights only, retaining vendor performance obligations) + Vendor Consents, or Lessor **Requests to Purchase / Purchase Orders**.

  * Track **Closing Checklist ("Pay" Documents):** Corporate Resolutions, Incumbency Certificates, Legal Opinions (Lessee/Lessor/Guarantor), Bills of Sale, Landlord/Mortgagee Waivers, Security Deposits, Proof of Insurance, and (for novated leases) executed Deeds of Novation.

* **Delivery & Acceptance:**

  * Enforce **Availability / Cut-Off Dates** and **Maximum Purchase Price** caps.

  * Execute **Acceptance Supplements / Certificates of Acceptance** capturing exact serial numbers/VINs, delivery/placed-in-service dates, and capitalized soft costs (freight, installation, upfront sales tax/stamp duty).

  * Track **Chattel Paper Counterparts** (flagging the sole original `"Lessor's Copy"` / Counterpart #1 for assignment or securitization).

### 3.4 Accounting Standards Engine (`AASB 16 / IFRS 16` & `ASC 842`) & Tax Guardrails

The module separates **Accounting Classification & Measurement** from **Tax Characterization**:

#### A. Accounting Standards Support

| Dimension | AASB 16 / IFRS 16 (Australia & International) | ASC 842 (US GAAP) | 
| ----- | ----- | ----- | 
| **Lessee Model** | **Single Model:** All in-scope leases recognize an **ROU Asset** and **Lease Liability** on the balance sheet. Expense is front-loaded (ROU Depreciation + Interest Expense). | **Dual Model:** Both **Finance** and **Operating** leases recognize an **ROU Asset** and **Lease Liability** on the balance sheet. Finance leases have front-loaded expense (Amortization + Interest); Operating leases recognize a single **straight-line lease expense** (plugging ROU amortization). | 
| **Recognition Exemptions** | **Short-Term Leases** ($\le 12$ months, no purchase option) AND **Low-Value Assets** (e.g., $\le \text{USD } \$5,000$ new, assessed asset-by-asset) may be expensed straight-line. | **Short-Term Leases** ($\le 12$ months, no purchase option reasonably certain of exercise) may be expensed straight-line. No explicit low-value asset exemption (handled via entity materiality policy). | 
| **Non-Lease Components** | Separate lease vs. non-lease (maintenance, insurance) components by default, with practical expedient by asset class to combine. | Separate lease vs. non-lease (maintenance, insurance) components by default, with practical expedient by asset class to combine. | 
| **Variable / Index-Linked Rents (CPI)** | **Remeasure** Lease Liability & ROU Asset whenever a change in cash flows takes effect due to a CPI/index or market-rate reset. | **Do not remeasure** solely for CPI/index changes; recognize incremental index changes as variable lease expense in the period incurred (remeasure only on modification or reassessment of term/option). | 
| **Lessor Model** | **Dual Model:** `FINANCE` (derecognize asset, recognize Net Investment in Lease) vs. `OPERATING` (keep asset on books, depreciate, recognize straight-line rental income). | **Triple Model:** `SALES_TYPE`, `DIRECT_FINANCING`, and `OPERATING` (leveraged lease accounting grandfathered for pre-ASC 842 leases). | 
| **Sale-and-Leaseback** | Seller-lessee recognizes gain/loss only for the portion of rights transferred to the buyer-lessor. | Full gain/loss recognition if the transfer qualifies as a sale under ASC 606; otherwise accounted for as a failed sale (financing). | 

* **Initial Measurement Formula (Lessee):**

  $$
  \text{Lease Liability}_0 = \sum_{t=1}^{n} \frac{\text{Lease Payment}_t}{(1 + r)^t} + \frac{\text{Purchase Option / RVG}_n}{(1 + r)^n}
  $$

  $$
  \text{ROU Asset}_0 = \text{Lease Liability}_0 + \text{Prepayments} + \text{Initial Direct Costs} + \text{Restoration Provision} - \text{Lease Incentives}
  $$

  *(where* $r$ *is the rate implicit in the lease if readily determinable, otherwise the lessee's incremental borrowing rate, or—for US private companies under ASC 842—the risk-free rate election).*

#### B. Tax Guardrails (US & Australian Context)

* **US True-Lease Checklist (Rev. Proc. 75-21 / 75-28 / 76-30 / 79-48):** Automated pre-closing validation flags for $\ge 20\%$ lessor at-risk equity, $\ge 20\%$ projected residual value, $\ge 20\%$ (and $\ge 1$ year) remaining useful life, no bargain purchase option or lessor put, no lessee investment/debt/debt-guarantee, non-limited-use property verification, and **IRC §467** uneven rent ($90\%\text{–}110\%$) check.

* **Australian Tax & Statutory Flags:** Track GST treatment (GST on lease rentals vs. GST on upfront asset acquisition, luxury car limit caps), ATO effective life / depreciation flags, and FBT/ECM treatment for novated vehicles.

* **Tax Indemnities:** Track All-Events vs. Acts-and-Omissions indemnities, tax rate change triggers, gross-up formulas, and contest rights.

### 3.5 Billing, Servicing, Compliance & Collections

* **Flexible Rent & Fee Schedules:**

  * Support **Supplemental / Predelivery Rent**, **Interim Rent** (daily stub period), and **Base Rent** (level, stepped/sawtooth, seasonal, floating/indexed to Prime/LIBOR/BBSW/CPI, in advance or in arrears).

  * Support **Hell-or-High-Water** unconditional billing flags, **Commitment Fees**, **Nonutilization Fees**, **Late Payment Charges**, **Excess Use Charges**, and **Upgrade Financing** riders.

* **Asset, Insurance & Security Compliance:**

  * Track **Equipment Locations** (enforcing 30–45 day move-notice workflows), **Ownership Markings**, **Maintenance Agreements**, and **Periodic Inspections**.

  * Track **Insurance Policies** (Physical Damage $\ge$ SLV, Public Liability, Aircraft/Marine endorsements): verify `Additional Insured`, `Loss Payee`, `Breach of Warranty`, `Primary/Non-Contributory`, and `10–30 Day Cancellation Notice` clauses, with automated 30-day expiration suspense alerts.

  * Track **Security Interest Filings:** **UCC-1** (US) and **PPSR** (Australian Personal Property Securities Register) registrations, fixture filings, FAA/CASA/STB registrations, and continuation/renewal deadlines.

* **Collections, Default & Insolvency/Bankruptcy:**

  * Delinquency buckets: `0–30`, `31–60`, `61–90`, `90+` (auto-flag for non-accrual), and `180+` (write-down review).

  * Automated dunning workflow (2-day call alert, Initial/Follow-up Nonpayment, Intent to Repossess, Lawsuit notice).

  * **Default & Insolvency State Machine:** Track grace/cure periods, liquidated damages, repossession/remarketing offsets, **US Bankruptcy Code** (§362 Automatic Stay, §365 60-day Assume/Reject, §1110/§1168 special assets), and **Australian Voluntary Administration / Ipso Facto** stay flags.

### 3.6 End-of-Term, Casualty & Residual Disposition

* **Option Notice Tickler:** Automated alerts for Lessee option windows (e.g., 6–9 months prior to maturity) and automatic renewal triggers.

* **End-of-Term Executions:** Purchase Option (FMV with 3-appraiser arbitration, Fixed Price, Capped Price, ROFR), Renewal Option (FMV, Fixed-Rate, Evergreen, Wintergreen), Early Termination (Obsolescence bids + makeup payment $\max(0, \text{TV} - \text{Net Sale Proceeds})$), and Casualty Occurrence (SLV + unpaid rent, insurance/salvage offsets).

* **Residual Remarketing & Inventory:** Transition returned/repossessed units to `HELD_FOR_SALE_OR_LEASE` inventory, track preliminary appraisals (Retail, Wholesale, Quick-Sale), reconditioning costs, dealer commissions, and final gain/loss on disposition.

### 3.7 Leveraged Leases, Vendor Programs & Securitization

* **Leveraged Lease Waterfall:** Track Indenture Trustee cash routing (Lessee Rent $\rightarrow$ Debt Service $\rightarrow$ Trustee Fees $\rightarrow$ Owner Trustee $\rightarrow$ Equity Participants) and Equity Cure Rights.

* **Vendor / Dealer Programs:** Track Program Agreements, Recourse types (Full, Limited First-Loss %, Non-Recourse), Holdbacks/Reserve Accounts, Substitution rights, and Remarketing Agreements.

* **Securitization Readiness & Pooling (Nevitt Ch. 19):** Export standardized pool tapes, maintain **Static Pool Loss** and **Delinquency** history tables, enforce concentration limits (obligor, state, equipment class), and track SPC/Trust assignments, lockbox routing, and senior/subordinate payment waterfalls.

### 3.8 Novated Lease & Salary Packaging Extension (`NOVATED_PACKAGING`)

Activated only when `lease_contracts.arrangement_type = 'NOVATED'`, this profile layers Australian salary-packaging mechanics onto the core open-end vehicle lease engine without polluting non-novated leases:

* **Deed of Novation Lifecycle:** Links the base vehicle finance lease to the `NOVATING_EMPLOYER` and `PACKAGING_PROVIDER`. If employment ends, the deed transitions to `REVERTED` while the underlying `lease_contracts` record continues uninterrupted as a direct `LESSEE` finance lease.

* **Effective-Dated Pay-Cycle Schedules:** Stores weekly, fortnightly, or monthly salary deductions split into **pre-tax** and **post-tax (Employee Contribution Method / ECM)** components, with FBT treatment flags (`ECM_STATUTORY`, `EV_FBT_EXEMPT`, `OPERATING_COST`) and GST input tax credit flags.

* **Operational Packaging Pool:** Tracks budgeted running-cost inflows from pay-cycle deductions against actual disbursements (finance repayments, fuel/charging, registration, insurance, tyres, servicing, management fees) and maintains the real-time packaging pool balance.

* **Residual & Settlement Tracking:** Tracks editable `residual_value_inc_gst` (permitting `0` at draft stage), statutory residual progress, refinance rollovers, trade-ins, and total-loss insurance write-offs.

* **Migration Path:** Existing Entry `novated-lease.js` functionality migrates cleanly out of `erp.books` into this extension profile.

## 4. Roles, Permissions & Segregation of Duties (RBAC)

Grounded in Nevitt & Fabozzi (Ch. 8: *Credit Controls, Lease Portfolio Administration, and Audit & Review Function*) and Contino (Ch. 2–4: *Proposal, Documentation, and Closing Sign-Offs*), `erp.leasing` enforces granular Role-Based Access Control (RBAC) and **Segregation of Duties (SoD)** across all workflows.

### 4.1 Core Leasing Roles

| Role Key | Target Persona | Scope & Primary Responsibilities | 
| ----- | ----- | ----- | 
| `LEASING_ADMIN` | System / Module Administrator | Configures entity accounting standard (`AASB16_IFRS16` / `ASC842`), approval dollar thresholds, credit grade policies, and role assignments. | 
| `LEASING_ORIGINATOR` | Sales / Procurement / Deal Maker | Creates RFQs, logs proposals, runs Lease-vs.-Buy or Yield pricing models, and drafts contracts/schedules. **Cannot approve credit or release funding.** | 
| `CREDIT_UNDERWRITER` | Credit Analyst | Reviews lessee financials, bank/trade references, assigns preliminary credit grades, and prepares Credit Committee packages. | 
| `CREDIT_COMMITTEE_APPROVER` | Credit Officer / Executive | Approves or rejects credit applications up to their configured **dollar authority limit**, approves policy exceptions, and approves charge-offs/write-downs. | 
| `LEASE_ADMINISTRATOR` | Operations / Contract Admin | Verifies "Pay" documents (resolutions, insurance, waivers, UCC-1/PPSR), executes Acceptance Supplements, manages billing, asset locations, and end-of-term notices. | 
| `LEASE_ACCOUNTANT` | Financial Controller / Lease Accountant | Approves AASB 16 / ASC 842 classifications, discount rates, CPI remeasurements, modifications, and authorizes outbox event dispatch to `erp.books`. | 
| `COLLECTIONS_SPECIALIST` | Collections / Workout Officer | Manages delinquent accounts (`0–30` to `180+`), sends dunning notices, tracks bankruptcy/insolvency stays, and recommends non-accrual or repossession. | 
| `NOVATED_PACKAGING_ADMIN` | HR / Payroll / Packaging Admin | Scoped strictly to `arrangement_type = 'NOVATED'` records: manages Deeds of Novation, effective-dated pre-tax/post-tax schedules, pool disbursements, and reversions. | 
| `LEASING_AUDITOR` | Independent Internal / External Auditor | **Strictly Read-Only** across all contracts, credit files, compliance docs, approval logs, and outbox events. Can record independent audit risk grades (Nevitt Ch. 8) without mutating operational records. | 
| `LEASING_VIEWER` | Department Manager / Personal User | Read-only access to assigned schedules, payment calendars, and asset details (or full self-service for a Personal/Household book owner). | 

### 4.2 Permission Matrix

| Capability / Action | Originator | Credit Underwriter | Credit Approver | Lease Admin | Lease Accountant | Collections | Novated Admin | Auditor | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| Create / Edit RFQs, Proposals & Draft Contracts | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ | 🔸*(Novated)* | 👁️ | 
| Run Pricing / Lease-vs.-Buy / SLV Calculators | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | 🔸*(Novated)* | 👁️ | 
| Submit Credit Package & Preliminary Grade | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | 👁️ | 
| **Approve Credit / Policy Exception / Write-off** | ❌ | ❌ | ✅*(Limit)* | ❌ | ❌ | ❌ | ❌ | 👁️ | 
| Verify "Pay" Docs, UCC-1/PPSR, Insurance & Acceptance | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | 🔸*(Deeds)* | 👁️ | 
| **Approve AASB 16 / ASC 842 Classification & Remeasurement** | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | 👁️ | 
| Trigger Billing Runs & End-of-Term Option Execution | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | 🔸*(Novated)* | 👁️ | 
| Manage Delinquencies, Dunning & Insolvency Stays | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | 👁️ | 
| Manage Novated Deeds, Pay-Cycle Splits & Pool Claims | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | 👁️ | 
| Dispatch / Replay `erp.books` Ledger Events | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | 👁️ | 
| Log Independent Audit Review & Risk Grade | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | 

*(Legend: ✅ Full Permission | 🔸 Scoped to Novated Leases only | 👁️ Read-Only | ❌ Denied)*

### 4.3 Mandatory Segregation of Duties (SoD) Guardrails

1. **Origination vs. Credit Approval:** The user who drafts a lease contract or proposal (`created_by`) is programmatically blocked from approving its credit package (`CREDIT_COMMITTEE_APPROVER`), regardless of dual-role assignment.

2. **Tiered Dollar Authority:** Credit approvals and early-termination/write-off approvals enforce configurable dollar limits per approver (e.g., Officer up to $\$250\text{k}$, Credit Committee up to $\$5\text{M}$, Board ratification above $\$5\text{M}$).

3. **Operations vs. Accounting Authority:** `LEASE_ADMINISTRATOR` can execute operational milestones (Acceptance Supplements, CPI index updates, End-of-Term notices), but `LEASE_ACCOUNTANT` approval is required before `LEASE_COMMENCED`, `LEASE_MODIFIED_OR_REMEASURED`, or `LEASE_CREDIT_ADJUSTMENT` events are released to `erp.books`.

4. **Independent Audit Function:** Per Nevitt & Fabozzi Ch. 8, `LEASING_AUDITOR` must remain strictly separate from `LEASE_ADMINISTRATOR` and `LEASING_ORIGINATOR` and cannot hold write permissions on operational lease tables.

5. **Personal / Small-Book Mode:** For single-user personal/household books (such as an individual tracking their own novated lease), a `BOOK_OWNER` profile may bypass multi-user SoD gates while still recording full audit-log attribution.

## 5. Core Data Model (SQLite / Relational Blueprint)

### 5.1 Core Leasing Tables

| Table | Key Columns & Purpose | 
| ----- | ----- | 
| `lease_contracts` | `id`, `contract_number`, `role` (`LESSEE` | `LESSOR` | `NOVATING_EMPLOYER`), `structure_type` (`TRUE_DIRECT`, `LEVERAGED`, `CONDITIONAL_SALE`, `OPERATING`, `TRAC`, `SYNTHETIC`), `arrangement_type` (`STANDARD` | `NOVATED`), `is_master`, `governing_law`, `hell_or_high_water`, `status`, `chattel_paper_counterpart_id`, `created_by`. | 
| `lease_schedules` | `id`, `contract_id`, `schedule_number`, `availability_date`, `max_purchase_price`, `interim_start_date`, `scheduling_date`, `base_term_months`, `payment_frequency`, `payment_timing` (`ADVANCE` | `ARREARS`), `rate_type` (`FIXED` | `FLOATING` | `CPI_INDEXED`), `index_name`, `spread_bps`, `status`. | 
| `lease_assets` | `id`, `schedule_id`, `description`, `manufacturer`, `model`, `serial_number`, `vin_or_rego`, `condition` (`NEW` | `USED`), `invoice_cost`, `capitalized_soft_costs`, `total_lessor_cost`, `residual_value_inc_gst`, `delivery_date`, `acceptance_date`, `placed_in_service_date`, `location_address`, `location_jurisdiction`, `asset_status` (`ORDERED`, `ACTIVE`, `CASUALTY`, `RETURNED`, `HELD_FOR_SALE`, `DISPOSED`). | 
| `lease_parties` | `id`, `contract_id`, `schedule_id`, `party_entity_id`, `role` (`LESSOR`, `LESSEE`, `NOVATING_EMPLOYER`, `PACKAGING_PROVIDER`, `VENDOR`, `GUARANTOR`, `OWNER_TRUSTEE`, `INDENTURE_TRUSTEE`, `LENDER`, `BROKER`), `share_pct`, `guaranty_type`, `guaranty_cap`. | 
| `lease_payment_lines` | `id`, `schedule_id`, `period_no`, `rent_type` (`SUPPLEMENTAL`, `INTERIM`, `BASE`, `RENEWAL`, `CONTINGENT`, `FEE`), `due_date`, `amount_due`, `executory_cost_portion`, `tax_portion`, `status` (`SCHEDULED`, `BILLED`, `PAID`, `OVERDUE`, `WRITTEN_OFF`), `paid_date`. | 
| `lease_accounting_schedules` | `id`, `schedule_id`, `accounting_standard` (`AASB16_IFRS16` | `ASC842` | `FAS13`), `period_no`, `period_date`, `opening_liability`, `interest_expense`, `lease_payment`, `closing_liability`, `opening_rou_asset`, `rou_amortization`, `closing_rou_asset`, `straight_line_expense`, `lessor_unearned_income_amort`. | 
| `lease_classifications` | `id`, `schedule_id`, `accounting_standard` (`AASB16_IFRS16` | `ASC842` | `FAS13`), `classification` (`ROU_SINGLE`, `FINANCE`, `OPERATING`, `SALES_TYPE`, `DIRECT_FINANCING`, `EXEMPT_SHORT_TERM`, `EXEMPT_LOW_VALUE`), `economic_life_months`, `fair_market_value`, `discount_rate`, `discount_rate_type` (`IMPLICIT` | `IBR` | `RISK_FREE`), `pv_mlp`, `initial_direct_costs`, `lease_incentives`, `booked_residual_value`, `unguaranteed_residual_value`, `tax_true_lease_pass`, `irc_467_flag`, `macrs_or_ato_class`, `approved_by`, `approved_at`. | 
| `lease_valuation_tables` | `id`, `schedule_id`, `period_no`, `effective_date`, `slv_pct`, `termination_value_pct`, `trac_projected_residual_pct`. | 
| `lease_options` | `id`, `schedule_id`, `option_type` (`PURCHASE_FMV`, `PURCHASE_FIXED`, `RENEWAL_FMV`, `RENEWAL_FIXED`, `EARLY_TERMINATION`, `ROFR`, `UPGRADE`, `PUT`), `reasonably_certain_flag`, `notice_start_days`, `notice_end_days`, `exercise_price_or_pct`, `status`. | 
| `lease_compliance_docs` | `id`, `contract_id`, `schedule_id`, `doc_type` (`UCC1`, `PPSR`, `INSURANCE_PD`, `INSURANCE_LIAB`, `LANDLORD_WAIVER`, `ACCEPTANCE_CERT`, `DEED_OF_NOVATION`, `RESOLUTION`, `LEGAL_OPINION`, `TRAC_CERT`), `reference_no`, `jurisdiction`, `effective_date`, `expiry_date`, `status`. | 
| `lease_credit_reviews` | `id`, `contract_id`, `lessee_entity_id`, `review_date`, `credit_grade`, `audit_grade`, `watch_list_flag`, `committee_approved_by`, `notes`. | 
| `lease_approval_logs` | `id`, `aggregate_type`, `aggregate_id`, `action` (`CREDIT_APPROVE`, `CLASSIFICATION_APPROVE`, `FUNDING_RELEASE`, `WRITE_OFF_APPROVE`, `OUTBOX_DISPATCH`), `actor_user_id`, `actor_role`, `approval_amount`, `decision` (`APPROVED` | `REJECTED`), `reason`, `created_at`. | 
| `lease_role_assignments` | `id`, `book_id`, `user_id`, `role_key`, `approval_limit_amount`, `granted_by`, `granted_at`, `revoked_at`. | 
| `lease_securitization_pools` | `id`, `pool_code`, `spc_entity_id`, `pool_type` (`TERM`, `CONDUIT`, `FORWARD_FUNDED`), `cutoff_date`, `subordination_pct`, `status`. | 
| `lease_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `books_ack_status`. | 

### 5.2 Novated Lease Extension Tables (`NOVATED_PACKAGING`)

| Table | Key Columns & Purpose | 
| ----- | ----- | 
| `novated_deeds` | `id`, `contract_id`, `employer_entity_id`, `packaging_provider_entity_id`, `employee_ref`, `deed_start_date`, `deed_end_date`, `reversion_date`, `status` (`ACTIVE`, `REVERTED`, `TERMINATED`). | 
| `packaging_deduction_schedules` | `id`, `deed_id`, `effective_from`, `effective_to`, `pay_frequency` (`WEEKLY` | `FORTNIGHTLY` | `MONTHLY`), `pre_tax_amount`, `post_tax_ecm_amount`, `fbt_method` (`ECM_STATUTORY` | `EV_FBT_EXEMPT` | `OPERATING_COST`), `gst_credit_eligible`. | 
| `packaging_pool_transactions` | `id`, `deed_id`, `tx_date`, `tx_type` (`DEDUCTION_INFLOW`, `FINANCE_PAYMENT`, `FUEL`, `REGO`, `INSURANCE`, `SERVICING`, `TYRES`, `ADMIN_FEE`, `REFUND`), `gross_amount`, `gst_amount`, `net_amount`, `running_pool_balance`, `external_ref`. | 

## 6. Integration Contract with `erp.books` (and `erp.payroll`)

All financial events emitted from `lease_events_outbox` to `erp.books` (`POST /api/v1/ledger-events`) carry `Idempotency-Key` and `X-Request-Id` headers and an immutable payload referencing `contract_id`, `schedule_id`, `accounting_standard`, `currency`, `effective_date`, and tax/GST metadata:

| Event Type | Trigger in `erp.leasing` | Accounting Responsibility in `erp.books` | 
| ----- | ----- | ----- | 
| `LEASE_COMMENCED` | Acceptance Supplement signed & funding released | **Lessee (`AASB16_IFRS16` / `ASC842`):** Recognize ROU Asset & Lease Liability (unless exempt). **Lessor:** Recognize Net Investment in Lease (Finance / Sales-Type / Direct Financing) or Leased Asset (Operating), Unearned Income, Initial Direct Costs, and Vendor Payable/Cash. | 
| `LEASE_RENT_BILLED` | Scheduled billing run (Interim/Base/Renewal/Fee) | Post AR/AP invoice, GST/sales tax liability, and Lessor unearned income amortization or straight-line operating rental income. | 
| `LEASE_PERIOD_ACCRUAL` | Month-end / period-end schedule run | **Lessee (`AASB16_IFRS16` / `ASC842` Finance):** Post Interest Expense on Lease Liability + ROU Asset Depreciation. **Lessee (`ASC842` Operating):** Post single straight-line Lease Expense, Interest Accretion, and plug ROU Amortization. | 
| `LEASE_PAYMENT_SETTLED` | Cash receipt (Lessor) or disbursement (Lessee) | Clear AR/AP, reduce Lease Liability / Lease Receivable, and post late charges if applicable. | 
| `LEASE_MODIFIED_OR_REMEASURED` | Renewal exercised, upgrade financed, or CPI/index reset (AASB 16) | Remeasure ROU Asset & Lease Liability (or Lessor Net Investment); post modification gain/loss if scope reduced. | 
| `LEASE_CASUALTY_OR_TERMINATED` | Casualty SLV, Early Termination, or Balloon Buyout settled | Derecognize ROU Asset / Lease Liability / Net Investment, apply insurance/sale proceeds, and post gain/loss + tax indemnity. | 
| `LEASE_RESIDUAL_DISPOSED` | Returned/repossessed unit sold or re-leased | Reclassify to `Held for Sale`, record remarketing costs, clear residual carrying value, and post disposition gain/loss. | 
| `LEASE_CREDIT_ADJUSTMENT` | 90+ day non-accrual, 180+ day write-down, or reserve update | Halt income accrual, adjust Allowance for Doubtful Lease Receivables, or post charge-off. | 
| `LEASE_NOVATED_DEDUCTION_POSTED` | Pay-cycle deduction confirmed (via `erp.payroll` or payslip import) | Post pre-tax and post-tax (ECM) split into payroll clearing, salary-packaging expense/liability, and packaging pool accounts. | 
| `LEASE_PACKAGING_POOL_DISBURSED` | Finance repayment or running-cost claim paid from pool | Debit running-cost expense or lease liability, post GST input tax credits, and credit packaging pool clearing account. | 
| `LEASE_NOVATION_REVERTED` | Employee departs; Deed of Novation terminates | Close employer salary-packaging clearing obligations; transition subsequent payments to direct lessee postings without losing vehicle/residual history. | 

## 7. Full Documentation & Tutorial Update Plan

To ensure `erp.leasing` is immediately adoptable by developers, accountants, business operators, and personal-finance users, every implementation phase must ship synchronized **product/technical documentation** and updates to both the **Mazo (Business/Enterprise)** and **Personal Finances (Individual/Novated Car Lease)** tutorials.

### 7.1 Technical & User Documentation Deliverables

| Documentation Artifact | Location / Target | Scope & Required Updates | 
| ----- | ----- | ----- | 
| **Architecture & Domain Spec** | `docs/architecture/erp-leasing.md` | System boundary between `erp.leasing`, `erp.payroll`, and `erp.books`; outbox idempotency flow; SQLite schema ERD; and `NOVATED_PACKAGING` extension architecture. | 
| **API & Ledger Event Reference** | `docs/api/leasing-v1.md` & OpenAPI spec | Full REST endpoints for contracts, schedules, assets, compliance docs, pricing calculators, novated deeds/pools, and exact JSON schemas for all 11 `erp.books` ledger events. | 
| **Accounting Standards Guide** | `docs/accounting/lease-standards.md` | Side-by-side worked examples of **AASB 16 / IFRS 16** (single model, low-value/short-term exemptions, CPI remeasurement) vs. **ASC 842** (dual model, straight-line operating plug, non-remeasurement) and GL journal mappings in `erp.books`. | 
| **RBAC & Segregation of Duties Guide** | `docs/security/leasing-rbac.md` | Role definitions, permission matrix, tiered dollar authority setup, SoD enforcement rules, and `BOOK_OWNER` personal-book mode configuration. | 
| **Novated Lease User & Migration Guide** | `docs/guides/novated-leases.md` | Step-by-step guide for Australian Personal (`LESSEE`) and Employer (`NOVATING_EMPLOYER`) books—covering Deeds of Novation, pre-tax/post-tax ECM splits, packaging pool reconciliation, reversion, and migrating legacy `novated-lease.js` data. | 
| **Operations & Compliance Runbook** | `docs/operations/leasing-servicing.md` | UCC-1 / PPSR registration tracking, 30-day insurance suspense alerts, delinquency aging (`0–30` to `180+`), bankruptcy/insolvency stays, and end-of-term remarketing workflows. | 
| **Changelog & Release Notes** | `CHANGELOG.md` / `README.md` | Module overview, setup instructions, migration notes, and feature flags. | 

### 7.2 Mazo Tutorial Update Plan (Business / Enterprise Leasing)

Update the **Mazo** end-to-end business tutorial to include a dedicated **Leasing Module Walkthrough** using realistic commercial sample data:

1. **Module 1 — Setup, Standard Selection & RBAC:**

   * Configure the Mazo demo entity's lease accounting standard (demonstrating toggling between **AASB 16 / IFRS 16** and **ASC 842**).

   * Assign sample users to `LEASING_ORIGINATOR`, `CREDIT_COMMITTEE_APPROVER`, `LEASE_ADMINISTRATOR`, `LEASE_ACCOUNTANT`, and `LEASING_AUDITOR` roles, and walk through an intentional **SoD block** (originator attempting to self-approve credit).

2. **Module 2 — Commercial Equipment Lease (Lessee & Lessor):**

   * Run the **Lease-vs.-Borrow-to-Buy NPV** calculator on a sample piece of equipment.

   * Create a Master Lease + Equipment Schedule, upload "Pay" documents (insurance certificate, PPSR/UCC-1 filing), execute the **Acceptance Supplement**, and approve the **AASB 16 / ASC 842** classification.

   * Dispatch `LEASE_COMMENCED` and `LEASE_PERIOD_ACCRUAL` to `erp.books` and verify the resulting ROU Asset, Lease Liability, Interest, and Depreciation postings in the General Ledger.

3. **Module 3 — CPI Remeasurement & End-of-Term:**

   * Trigger a CPI index reset on the commercial lease and show the difference between **AASB 16** (remeasurement) and **ASC 842** (variable expense).

   * Walk through an End-of-Term **FMV Purchase Option** or **Early Termination** and verify derecognition in `erp.books`.

4. **Module 4 — Employer Novated Lease Administration (`NOVATING_EMPLOYER`):**

   * Log in as `NOVATED_PACKAGING_ADMIN` to onboard an employee's **Deed of Novation**, link it to `erp.payroll` for fortnightly pre-tax/post-tax (ECM) deductions, remit payments to the packaging provider, and execute a **Deed Reversion** (`LEASE_NOVATION_REVERTED`) when the employee departs.

5. **Module 5 — Audit & Compliance Review:**

   * Log in as `LEASING_AUDITOR` to inspect the immutable `lease_approval_logs`, `lease_events_outbox` reconciliation, and compliance ticklers (30-day insurance expiry alert).

### 7.3 Personal Finances Tutorial Update Plan (Novated Car Leases)

Update the **Personal Finances** tutorial to add a hands-on **Novated Car Lease Walkthrough** tailored for individual/household books (`role = LESSEE`, `BOOK_OWNER` mode):

1. **Step 1 — Enabling `NOVATED_PACKAGING` in a Personal Book:**

   * Create a personal vehicle lease (`arrangement_type = 'NOVATED'`) in `BOOK_OWNER` mode (showing how single-user books bypass multi-user SoD while retaining full audit history).

   * Enter the car details (make, model, rego/VIN, purchase price) and set the editable **`residual_value_inc_gst`** (demonstrating starting at `$0` at draft time and updating once the financier's final schedule arrives).

2. **Step 2 — Deed of Novation & Pay-Cycle Schedule:**

   * Link the employer (`NOVATING_EMPLOYER`) and salary packaging provider (`PACKAGING_PROVIDER`), select the FBT method (`ECM_STATUTORY` or `EV_FBT_EXEMPT`), and enter effective-dated fortnightly/monthly **pre-tax** and **post-tax (ECM)** payslip deductions.

3. **Step 3 — Running-Cost Packaging Pool & Payslip Reconciliation:**

   * Record pay-cycle deduction inflows (`LEASE_NOVATED_DEDUCTION_POSTED`) alongside actual vehicle running-cost disbursements (`LEASE_PACKAGING_POOL_DISBURSED` for finance repayments, fuel/charging, rego, insurance, tyres, servicing, and admin fees).

   * Inspect the real-time **packaging pool balance**, statutory residual progress, and the resulting personal net-worth and cash-flow postings in `erp.books`.

4. **Step 4 — Life Events & End-of-Term Settlements:**

   * Simulate a **job change / Deed Reversion** (`LEASE_NOVATION_REVERTED`), showing how the car lease continues seamlessly as a direct personal lease without losing history.

   * Walk through an **End-of-Term Residual Buyout / Trade-In** or **Total-Loss Insurance Write-Off** (`LEASE_CASUALTY_OR_TERMINATED`), verifying the net surplus/shortfall against the residual target in `erp.books`.

## 8. Phased Implementation Roadmap

### Phase 1: Core Subledger, RBAC, Accounting Engine & `erp.books` Foundation (Weeks 1–4)

* Implement core schema (`lease_contracts`, `lease_schedules`, `lease_assets`, `lease_parties`, `lease_payment_lines`, `lease_accounting_schedules`, `lease_classifications`, `lease_role_assignments`, `lease_approval_logs`, `lease_events_outbox`).

* Implement RBAC middleware, tiered dollar approval limits, and Segregation of Duties (SoD) guards (with `BOOK_OWNER` bypass for single-user personal books).

* Build Master Lease + Schedule creation, Acceptance Supplement workflow, and payment schedule generator.

* Implement **AASB 16 / IFRS 16** (single lessee model, short-term & low-value exemptions, CPI remeasurement) and **ASC 842** (dual lessee model, Finance vs. Operating straight-line plug) schedule engines.

* Wire outbox integration with `erp.books` (`LEASE_COMMENCED`, `LEASE_RENT_BILLED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_MODIFIED_OR_REMEASURED`).

* **Docs & Tutorial:** Publish `docs/architecture/erp-leasing.md`, `docs/security/leasing-rbac.md`, `docs/accounting/lease-standards.md`, and **Mazo Tutorial Modules 1–2**.

### Phase 2: Novated Lease Extension, Servicing & Compliance (Weeks 5–8)

* Implement `NOVATED_PACKAGING` extension tables (`novated_deeds`, `packaging_deduction_schedules`, `packaging_pool_transactions`) and `NOVATED_PACKAGING_ADMIN` role scoping, migrating existing Entry `novated-lease.js` workflows into `erp.leasing`.

* Add `lease_compliance_docs` (UCC-1 & Australian **PPSR** tracking, Insurance certificate verification & 30-day suspense alerts, Landlord Waivers, Deeds of Novation).

* Build End-of-Term option ticklers, Purchase/Renewal/Early Termination/Casualty workflows, and Residual Disposition inventory.

* Implement Delinquency aging (`0–30`, `31–60`, `61–90`, `90+` non-accrual), dunning workflows, and Bankruptcy/Insolvency stay tracking.

* **Docs & Tutorials:** Publish `docs/guides/novated-leases.md`, `docs/operations/leasing-servicing.md`, **Mazo Tutorial Modules 3–5**, and the **Personal Finances Tutorial (Novated Car Leases, Steps 1–4)**.

### Phase 3: Analytics, Pricing & Tax Guardrails (Weeks 9–12)

* Implement Lessee Lease-vs.-Borrow-to-Buy NPV & Sensitivity calculator (including NOL/Tax-Holiday mode).

* Implement Lessor Yield calculator (IRR, SSFM, MISF) and automated SLV / Termination Value table generator.

* Add US True-Lease Tax Guardrails (Rev. Proc. 75-21/75-28/76-30/79-48 checks, IRC §467 test, TRAC certification) and Australian GST/FBT metadata validation.

* **Docs & Tutorial:** Update `docs/api/leasing-v1.md` and add pricing/valuation walkthroughs to the Mazo tutorial.

### Phase 4: Structured Finance, Vendor Programs & Securitization (Weeks 13–16)

* Add Leveraged Lease multi-party workflows (Owner/Indenture Trustees, nonrecourse debt amortization, cash waterfalls).

* Implement Vendor/Dealer Program management (recourse/first-loss caps, reserve accounts/holdbacks, substitutions).

* Build Securitization Pool management, Static Pool Loss & Delinquency reporting, and concentration-limit checks.

* **Docs & Tutorial:** Finalize full OpenAPI spec, `CHANGELOG.md`, `README.md`, and end-to-end Mazo & Personal Finances tutorial verification passes.

## 9. Verification & Acceptance Criteria

* **Financial Reconciliation:** Every `lease_payment_lines`, `lease_accounting_schedules`, and `packaging_pool_transactions` state change reconciles 1:1 with `erp.books` trial balances via idempotent event replay.

* **RBAC & Segregation of Duties:** Automated tests verifying (1) `LEASING_ORIGINATOR` cannot self-approve credit, (2) `CREDIT_COMMITTEE_APPROVER` is blocked above their configured dollar limit, (3) `LEASE_ADMINISTRATOR` cannot dispatch accounting events without `LEASE_ACCOUNTANT` approval, (4) `NOVATED_PACKAGING_ADMIN` cannot access non-novated commercial leases, and (5) `LEASING_AUDITOR` is strictly read-only on operational tables.

* **Multi-Standard Accounting Accuracy:**

  * **AASB 16 / IFRS 16:** Verify ROU Asset & Lease Liability initialization, front-loaded expense profile, low-value ($\le \text{USD } \$5,000$) and short-term exemptions, and CPI-index remeasurement recalculations.

  * **ASC 842:** Verify Operating Lease straight-line single expense (with ROU amortization plug) vs. Finance Lease front-loaded expense, and verify that CPI changes post as variable lease expense without remeasurement.

* **Novated Lease Lifecycle:** End-to-end tests covering (1) Personal/Lessee book with pre-tax/post-tax ECM deductions, running-cost pool disbursements, and residual buyout/write-off, and (2) Employer book with `erp.payroll` deduction handoff and clean Deed of Novation reversion upon employee departure.

* **Commercial & Structured Lifecycle:** Full simulation of (1) Single-investor Lessee lease, (2) Lessor Direct Financing lease with early termination, (3) TRAC vehicle lease, and (4) Leveraged lease with casualty loss and insurance offset.

* **Documentation & Tutorial Sign-Off:** All 7 documentation artifacts are published and up to date with the final schema/API, and fresh runs of all 5 **Mazo Tutorial** modules and all 4 **Personal Finances (Novated Car Lease)** tutorial steps complete end-to-end without errors or manual DB fixes.