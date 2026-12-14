# Entry.Lease (`entry.lease`) — Unified Implementation & Remediation Plan

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.lease
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 1 (Canonical Lease Consolidation — ADR-0011)
> **Linked Issues:** #66

> **Architectural Scope & Disclaimer:** This plan unifies the existing `erp.leasing` commercial scaffolding and `Entry.Lease` (Novated) into a **single authoritative leasing module (`entry.lease`)** inside Entry.ERP. It merges the full equipment-leasing lifecycle from Nevitt & Fabozzi (*Equipment Leasing*, 4th ed.) and Contino (*The Complete Equipment-Leasing Handbook* and *Equipment Leasing and Financing: A Product Sales and Business Profit Strategy*, 2019) with modern **AASB 16 / IFRS 16** and **ASC 842** accounting engines, the Australian **Novated Lease (`NOVATED_PACKAGING`)** profile, immediate remediation of current UI and General Ledger defects, Role-Based Access Control (RBAC) with Segregation of Duties (and compensating sole-trader controls), and synchronized **Mazo** and **Personal Finances** tutorial rollouts.
>
> **Financial Authority Boundary:** `entry.lease` owns operational contracts, schedules, pricing/valuation models, compliance artifacts, and subledger amortization. **`Entry.Books` (`erp.books`)** remains the sole authoritative General Ledger—owning accounts, double-entry postings, period locks, control-account enforcement (`owner_module_key = 'entry.lease'`), and financial statements.

## 1. Module Consolidation & Immediate Defect Remediation (Wave 0 / Foundation)

Before building new domain features, `entry.lease` must resolve the structural flaws currently blocking real-world usability and ledger accuracy:

1. **Unify `erp.leasing` into `Entry.Lease` (`entry.lease`):**
   * Consolidate routes, UI tabs, database migrations, and `sourceSystem` / `moduleKey` identifiers under **`entry.lease`** so there is no split between `10. Entry.Lease (Novated)` and `11. erp.leasing`, and no `403 CONTROL_ACCOUNT_OWNER_MISMATCH` when posting to `entry.lease`-owned control accounts in `Entry.Books`.
   * Keep `NOVATED_PACKAGING` as a clean profile/extension (`arrangement_type = 'NOVATED'`) within `entry.lease` rather than a separate module.

2. **Eliminate Commercial Contract Stubs & Silent Outbox Failures:**
   * Remove the hardcoded **`Post Rent ($1,000)`** placeholder button and prevent migrated novated contracts (`NOV-MIG-*`) from appearing as commercial rent-posting targets.
   * Expand **New / Edit Lease Contract** to capture real financial terms (periodic payment amount, frequency, advance/arrears timing, discount/interest rate, initial ROU asset/liability principal, tax/GST treatment) and explicit GL account bindings / Posting Rules Engine resolution.
   * Replace optimistic success banners (*"Rent recorded — syncing automatically to Entry.Books"*) with verified `POST /api/v1/ledger-events` confirmation (`journalEntryId` returned) or explicit error/dead-letter surfacing (`422 UNMAPPED_EVENT_TYPE`, period lock, or control-account mismatch).

3. **Contract Ledger History & One-Click Linked Reversals:**
   * Provide **Edit Contract** support (audited, respecting locked/posted schedule lines) and a **Posted Ledger History** view on every contract/vehicle with direct journal links and a **Reverse Posting** action emitting `LEASE_PAYMENT_REVERSED` / `journal.reverse` to preserve `Entry.Books` journal immutability.

4. **Novated Lease UX, Residual Estimator & Mid-Term Onboarding:**
   * Replace the 3-column vehicle card grid in **Vehicles & Residual Progress** with a full-width **table/row layout** showing aligned dates, FBT base, contractual residual, savings progress bar, status, and actions.
   * Link Ex-GST and Inc-GST contractual residual inputs (10% GST integer-cent calculation), add an **"Estimate from ATO Minimum"** helper (`65.63%` 1 yr down to `28.13%` 5 yrs) with an `Estimated` badge, separate fixed contractual balloon values from informational **Early Payout Quotes**, and add a **Mid-Term Opening Balances** workflow (`As-Of Date`, `Residual Savings GL` opening balance, `Packaging Pool GL` opening balance, and idempotent `LEASE_NOVATED_OPENING_RECORDED` posting).
   * Fix **Deduction Schedules** to render human-readable component names (instead of raw `lease_finance` slugs), enforce `Amount / Pay > $0.00` validation with a `0.00` placeholder, format dates consistently with system locale, display pay-cycle totals (`Pre-Tax`, `Post-Tax ECM`, `Total`), and record full **before/after field diffs** in the audit log on every create, edit, and delete.

## 2. Architectural Principles & System Boundary

* **Separation of Concerns:**
  * **`entry.lease` owns:** RFQs/proposals, credit underwriting, master agreements, schedules, asset/delivery/acceptance state, payment & adjustment schedules, Stipulated Loss Value (SLV) & Termination Value (TV) tables, compliance artifacts (PPSR / UCC-1 filings, insurance, waivers), AASB 16 / IFRS 16 & ASC 842 measurement schedules, novated deeds & packaging pools, captive/vendor program funding & receivables discounting, end-of-term/remarketing workflows, pricing/valuation analytics, and lease-level approval/SoD enforcement.
  * **`erp.payroll` owns (for Novated Employer books):** Executing pre-tax and post-tax (ECM) salary-packaging deductions on each pay run and reporting actual amounts deducted.
  * **`Entry.Stock` & `Entry.Catalog` own (for Bundled / Fee-Per-Use Contracts):** Tracking metered supplies, consumables/disposables, and unit usage counters linked to `FEE_PER_USE` and `MANAGED_SERVICES` agreements.
  * **`Entry.Books` (`erp.books`) owns:** General ledger accounts, Configurable Posting Rules Engine (`books-api 1.2`), double-entry journal postings, fiscal period locks, statutory/tax depreciation books, GST/FBT reporting accounts, and financial statements.

* **Event-Driven Financial Integration:**
  * Every financially significant lifecycle transition in `entry.lease` writes to `lease_events_outbox` and dispatches structured events to `POST /api/v1/ledger-events` with mandatory `Idempotency-Key` and `X-Request-Id` headers.
  * `entry.lease` never mutates GL balances directly.

* **Configurable Multi-Standard Accounting:**
  * Each book/entity configures its governing lease accounting standard (`AASB16_IFRS16`, `ASC842`, or legacy `FAS13` for historical comparison).
  * `entry.lease` stores raw contract economics (term, economic life, FMV, implicit/incremental borrowing rates, fixed/variable/index-linked payments, executory costs, residual value guarantees, initial direct costs, lease incentives) and computes standard-specific Right-of-Use (ROU) asset, lease liability, and lessor net-investment schedules.

## 3. Supported Lease Structures & Counterparty Role Model

### 3.1 Lease & Product Financing Structures

1. **Tax-Oriented True Leases (Guideline Leases):** Single-investor (direct) leases and leveraged leases with FMV purchase/renewal options.
2. **Non-Tax-Oriented / Conditional Sale Leases:** Leases intended as security, hire-purchase, installment software licenses, and money-over-money leases (nominal/$1 bargain purchase options or automatic title transfer).
3. **Operating Leases (Short-Term / Non-Payout):** Service or wet leases where the lessor retains substantial residual/remarketing risk and may bundle maintenance, insurance, or taxes.
4. **TRAC Leases:** Open-end motor vehicle leases with Terminal Rental Adjustment Clauses and lessee business-use certifications.
5. **Novated Leases (`NOVATED_PACKAGING` Extension Profile):** Three-party Australian motor vehicle leases (Employee, Employer, Financier/Packaging Provider) layered over the open-end vehicle lease engine via a Deed of Novation and an operational running-cost packaging pool.
6. **Managed Services & Fee-Per-Use Agreements (Contino Ch. 1, 9, 14):** Bundled equipment + maintenance + consumables/disposables contracts priced either as a bundled periodic fee (`MANAGED_SERVICES`) or metered per-use / per-supply-unit (`FEE_PER_USE`) with guaranteed minimum periodic usage floors, remote meter/telemetry intake, embedded-lease separation checks (AASB 16 / ASC 842), and vendor performance/termination-for-convenience recourse tracking.
7. **Synthetic Leases:** Off-balance-sheet/operating structures for accounting (where applicable) while treated as a loan/ownership for tax, including multi-tranche (A/B/C) funding structures.
8. **Master Leases & Schedules:** Reusable boilerplate master agreement with multiple independent schedules (each acting as a distinct lease/collateral unit).
9. **Specialized & Captive Vendor Programs:** Sale-and-leasebacks, captive in-house vendor finance programs (self-funded, line-of-credit, non-recourse receivables discounting vs. outright contract sale), multi-funder private-label vendor programs, facility leases (with construction/interim financing and support agreements), and cross-border leases.

### 3.2 Multi-Party Role Model

A single lease or schedule links to multiple counterparties via `lease_parties`:

* **Core Roles:** `LESSEE`, `LESSOR`, `VENDOR` (Manufacturer/Dealer), `GUARANTOR` (Corporate/Individual/Vendor, full or partial cap), `BROKER_ADVISER` (Packager/Underwriter).
* **Novated Lease Roles:** `NOVATING_EMPLOYER`, `PACKAGING_PROVIDER` (Salary Packaging Administrator).
* **Structured / Leveraged / Vendor-Finance Roles:** `EQUITY_PARTICIPANT`, `DEBT_PARTICIPANT` (Lender), `ASSIGNEE_PURCHASER` (Third-Party Funder buying contract/receivables), `OWNER_TRUSTEE`, `INDENTURE_TRUSTEE`, `SERVICER`, `BACKUP_SERVICER`, `LOCKBOX_AGENT`.

## 4. End-to-End Functional Modules

### 4.1 Origination, Bidding & Underwriting

* **Lessee & Vendor RFQ / Proposal Management (Contino Ch. 2, 6, 9):**
  * Generate standardized Request-for-Quote (RFQ) / Deal Sheets and vendor financing proposals specifying equipment (hard + soft costs), cost leeway ($\pm\%$), terms, payment modes (advance/arrears), desired options, and required SLV/TV tables.
  * Track proposal acceptance deadlines (e.g., 14–21 day validity windows), **pre-delivery index/prime-rate escalation clauses** (when delivery exceeds 60–90 days), competing **Proposal Letters** (Direct vs. Underwritten; Firm vs. Best-Efforts), and side-by-side Proposal Evaluation Worksheets.

* **Multi-Funder Vendor Program Routing (Contino Ch. 3):**
  * For product vendors operating private-label third-party programs across multiple funders ($\ge 3$ financing sources), track uniform-document pre-checks, funder rate/credit hurdle matrices, submission routing, and turn-down reasons so deals can be re-routed without re-executing customer contracts.

* **Lessor Credit & Risk Grading (Nevitt Ch. 8, Contino Ch. 6):**
  * Capture online credit applications, bank/trade references (filtering out COD-only references), credit bureau pulls (PayNet, D&B, Experian), financial statements (above deal-size thresholds), and credit committee approvals (with formal sign-off audit trails).
  * Assign and periodically review internal **Credit Grades**: `EXCELLENT`, `GOOD`, `SPECIAL_MENTION`, `SUBSTANDARD`, `DOUBTFUL`, feeding a quarterly **Credit-Watch List** and single-obligor portfolio concentration caps.

### 4.2 Pricing, Valuation & Analytics Engine

* **Lessee Lease-vs.-Borrow-to-Buy Engine (Nevitt Ch. 6, Contino Ch. 7):**
  * Compute **Net Present Value (NPV)** of direct after-tax cash flows from leasing vs. outright purchase vs. borrowing to buy using the adjusted discount rate:

    $$
    \text{ADR} = \left(1 - \text{Marginal Tax Rate} \times \text{Debt Displacement Rate}\right) \times \text{Borrowing Rate}
    $$

  * Support the **Equivalent Loan** comparison, **After-Tax Interest Rate** comparison, **Sensitivity Analysis** (varying discount rates, debt displacement, and residual values), and the **Generalized Tax-Holiday / NOL Model** (Franks & Hodges) for lessees in non-taxpaying positions.

* **Lessor Pricing, Spread & Yield Engine (Nevitt Ch. 18, Contino Ch. 2, 4, 7):**
  * Model lessor cost-of-funds + administrative overhead spread (including vendor product-margin subsidies for promotional/0% financing offers), pre-tax and after-tax **IRR** for single-investor leases, and **Standard Sinking Fund Method (SSFM)** / **Multiple Investment Sinking Fund (MISF)** yields for leveraged leases.
  * Compute **Receivables Discounting / Non-Recourse Debt Proceeds** (present value of rent stream discounted at lender debt rate while retaining lessor title and end-of-term residual upside).
  * Generate **Stipulated Loss Value (SLV / Casualty Value)** and **Termination Value (TV)** percentage schedules by payment period, accounting for unrecovered investment, debt payoff, tax recapture/gross-up, and booked/expected residual.

### 4.3 Procurement, Closing & Documentation Lifecycle

* **Pre-Commencement Workflow:**
  * Track **Purchase Agreement Assignments** (lessee assigns purchase rights only, retaining vendor performance obligations) + Vendor Consents, or Lessor **Requests to Purchase / Purchase Orders**.
  * Track **Closing Checklist ("Pay" Documents):** Corporate Resolutions, Incumbency Certificates, Legal Opinions (Lessee/Lessor/Guarantor/Vendor), Warranty Bills of Sale (including blanket inter-company bills of sale for captive leasing subsidiaries), Landlord/Mortgagee Waivers, Security Deposits, Proof of Insurance, and (for novated leases) executed Deeds of Novation.

* **Delivery & Acceptance:**
  * Enforce **Availability / Cut-Off Dates** and **Maximum Purchase Price** caps (including **percentage-of-cost rent factors** that automatically incorporate final freight, installation, and taxes into rent without requiring an amendment).
  * Execute **Acceptance Supplements / Certificates of Acceptance** capturing exact serial numbers/VINs, delivery/placed-in-service dates, and capitalized soft costs.
  * Track **Chattel Paper Counterparts** (flagging the sole original `"Lessor's Copy"` / Counterpart #1 for assignment or securitization).

### 4.4 Accounting Standards Engine (`AASB 16 / IFRS 16` & `ASC 842`) & Tax Guardrails

#### A. Accounting Standards Support

| Dimension | AASB 16 / IFRS 16 (Australia & International) | ASC 842 (US GAAP) |
| :--- | :--- | :--- |
| **Lessee Model** | **Single Model:** All in-scope leases recognize an **ROU Asset** and **Lease Liability** on the balance sheet. Expense is front-loaded (ROU Depreciation + Interest Expense). | **Dual Model:** Both **Finance** and **Operating** leases recognize an **ROU Asset** and **Lease Liability** on the balance sheet. Finance leases have front-loaded expense (Amortization + Interest); Operating leases recognize a single **straight-line lease expense** (plugging ROU amortization). |
| **Recognition Exemptions** | **Short-Term Leases** ($\le 12$ months, no purchase option) AND **Low-Value Assets** (e.g., $\le \text{USD } \$5,000$ new, assessed asset-by-asset) may be expensed straight-line. | **Short-Term Leases** ($\le 12$ months, no purchase option reasonably certain of exercise) may be expensed straight-line. No explicit low-value asset exemption (handled via entity materiality policy). |
| **Non-Lease & Bundled Components** | Separate lease vs. non-lease (maintenance, insurance, consumables) components by default (including embedded leases in `MANAGED_SERVICES` / `FEE_PER_USE`), with practical expedient by asset class to combine. | Separate lease vs. non-lease (maintenance, insurance, consumables) components by default (including embedded leases in `MANAGED_SERVICES` / `FEE_PER_USE`), with practical expedient by asset class to combine. |
| **Variable / Index-Linked Rents (CPI)** | **Remeasure** Lease Liability & ROU Asset whenever a change in cash flows takes effect due to a CPI/index or market-rate reset. | **Do not remeasure** solely for CPI/index changes; recognize incremental index changes as variable lease expense in the period incurred (remeasure only on modification or reassessment of term/option). |
| **Lessor Model** | **Dual Model:** `FINANCE` (derecognize asset, recognize Net Investment in Lease) vs. `OPERATING` (keep asset on books, depreciate, recognize straight-line rental income). | **Triple Model:** `SALES_TYPE`, `DIRECT_FINANCING`, and `OPERATING` (leveraged lease accounting grandfathered for pre-ASC 842 leases). |
| **Sale-and-Leaseback & Recourse** | Seller-lessee recognizes gain/loss only for the portion of rights transferred to the buyer-lessor; vendor recourse/buyback indemnities on assigned contracts defer upfront revenue recognition where required. | Full gain/loss recognition if the transfer qualifies as a sale under ASC 606; otherwise accounted for as a failed sale (financing); vendor recourse/buyback indemnities evaluated under ASC 606 / ASC 842. |

* **Initial Measurement Formula (Lessee):**

  $$
  \text{Lease Liability}_0 = \sum_{t=1}^{n} \frac{\text{Lease Payment}_t}{(1 + r)^t} + \frac{\text{Purchase Option / RVG}_n}{(1 + r)^n}
  $$

  $$
  \text{ROU Asset}_0 = \text{Lease Liability}_0 + \text{Prepayments} + \text{Initial Direct Costs} + \text{Restoration Provision} - \text{Lease Incentives}
  $$

  *(where* $r$ *is the rate implicit in the lease if readily determinable, otherwise the lessee's incremental borrowing rate, or—for US private companies under ASC 842—the risk-free rate election).*

#### B. Tax Guardrails (US & Australian Context)

* **US True-Lease Checklist (Rev. Proc. 2001-28 / 2001-29, superseding 75-21 / 75-28 / 76-30 / 79-48, plus Rev. Rul. 55-540):** Automated pre-closing validation flags for $\ge 20\%$ unconditional lessor at-risk equity throughout and at end of term, $\ge 20\%$ projected residual value, $\ge 20\%$ (and $\ge 1$ year) remaining useful life, no bargain purchase option or lessor put/abandonment/forced-renewal right, no lessee investment/debt/debt-guarantee, non-limited-use property verification, severable vs. non-severable improvement rules, and **IRC §467** uneven rent ($90\%\text{–}110\%$) check.
* **Australian Tax & Statutory Flags:** Track GST treatment (GST on lease rentals vs. GST on upfront asset acquisition, luxury car limit caps), ATO effective life / depreciation flags, ATO minimum residual percentage estimator (`src/models/finance/ato-residual.js`), and FBT/ECM treatment for novated vehicles.
* **Tax Indemnities:** Track All-Events vs. Acts-and-Omissions indemnities, tax rate change triggers, gross-up formulas, and contest rights.

### 4.5 Billing, Servicing, Compliance & Collections

* **Flexible Rent, Usage & Fee Schedules:**
  * Support **Supplemental / Predelivery Rent**, **Interim Rent** (daily stub period), and **Base Rent** (level, stepped/sawtooth, seasonal, percentage-of-cost, floating/indexed to Prime/LIBOR/BBSW/CPI, in advance or in arrears).
  * Support **Metered / Fee-Per-Use Billing** (ingesting usage/consumable counts from `Entry.Stock` or telemetry against periodic minimum floors) and **Bundled Managed Services Billing**.
  * Support **Hell-or-High-Water** unconditional billing flags, **First-Payment Verification Check** (Contino Ch. 6: mandatory confirmation of first-invoice routing/payer setup to prevent administrative delinquency), **Commitment Fees**, **Nonutilization Fees**, **Documentation/Filing Fees**, **Late Payment Charges**, **Excess Use Charges**, and **Upgrade Financing** riders.

* **Asset, Alterations, Insurance & Security Compliance:**
  * Track **Equipment Locations** (enforcing 30–45 day move-notice workflows), **Ownership Markings**, **Alterations & Improvements** (classifying severable vs. non-severable additions and title/FMV purchase rules), **Maintenance Agreements**, and **Periodic Inspections**.
  * Track **Insurance Policies** (Physical Damage $\ge$ SLV, Public Liability, Aircraft/Marine endorsements) and **Lessor Force-Placed / Marked-Up Insurance** (billing pass-through + admin markup when lessee coverage lapses, auto-canceling upon valid proof): verify `Additional Insured`, `Loss Payee`, `Breach of Warranty`, `Primary/Non-Contributory`, and `10–30 Day Cancellation Notice` clauses, with automated 30-day expiration suspense alerts.
  * Track **Security Interest Filings:** **PPSR** (Australian Personal Property Securities Register) and **UCC-1** (US—both mandatory Article 9 filings for conditional sales/loans and precautionary information-only filings for Article 2A true leases) registrations, fixture filings, CASA/FAA/STB registrations, and continuation/renewal deadlines.

* **Collections, Default & Insolvency/Bankruptcy:**
  * Delinquency buckets: `0–30`, `31–60`, `61–90`, `90+` (auto-flag for non-accrual), and `180+` (write-down review).
  * Automated dunning workflow (First-Payment verification alert, 2-day call alert, Initial/Follow-up Nonpayment, Intent to Repossess, Cost-Benefit Legal/Agency Escalation check, Lawsuit notice).
  * **Default & Insolvency State Machine:** Track grace/cure periods, liquidated damages (PV of remaining rents minus FMV/fair rental offset, or SLV minus recovery), on-site free storage / redelivery obligations, repossession/remarketing offsets, **Australian Voluntary Administration / Ipso Facto** stay flags, and **US Bankruptcy Code** (§362 Automatic Stay, §365 60-day Assume/Reject, §1110/§1168 special assets, and unperfected security-interest cramdown risk if a purported lease is recharacterized as a secured loan).

### 4.6 End-of-Term, Casualty & Residual Disposition

* **Option Notice Tickler:** Automated alerts for Lessee option windows (e.g., 60–270 days prior to maturity) and automatic month-to-month / evergreen renewal triggers (with default-forfeiture rules).
* **End-of-Term Executions:** Purchase Option (FMV with 3-appraiser arbitration, Fixed Price / Call, Capped Price, ROFR), Lessor Put / Abandonment / Forced Renewal tracking (with true-lease warning flags), Renewal Option (FMV, Fixed-Rate, Evergreen, Wintergreen), Early Termination (Obsolescence bids + makeup payment $\max(0, \text{TV} - \text{Net Sale Proceeds})$), and Casualty Occurrence (SLV + unpaid rent, insurance/salvage offsets).
* **Residual Remarketing & Aftermarket Protection (Contino Ch. 1, 2, 5):** Transition returned/repossessed units to `HELD_FOR_SALE_OR_LEASE` inventory, track preliminary appraisals (Retail, Wholesale, Quick-Sale), reconditioning/refurbishment costs, vendor remarketing profit-share splits, dealer commissions, and final gain/loss on disposition.

### 4.7 Leveraged Leases, Vendor Programs & Securitization

* **Leveraged Lease & Receivables-Discounting Waterfall:** Track Indenture Trustee / non-recourse lender cash routing (Lessee Rent $\rightarrow$ Debt Service $\rightarrow$ Trustee Fees $\rightarrow$ Owner Trustee $\rightarrow$ Equity Participants), non-disclosed vs. disclosed assignment flags, and Equity Cure Rights.
* **Vendor / Dealer Programs (Contino Ch. 3, 5, 14):** Track Program Agreements (Captive vs. Third-Party Private-Label), Recourse types (Full, Limited First-Loss %, Non-Recourse, Vendor Service/Consumable Buyback Indemnities), Holdbacks/Reserve Accounts, Substitution rights, and Remarketing Agreements.
* **Securitization Readiness & Pooling (Nevitt Ch. 19):** Export standardized pool tapes, maintain **Static Pool Loss** and **Delinquency** history tables, enforce concentration limits (obligor, state, equipment class), and track SPC/Trust assignments, lockbox routing, and senior/subordinate payment waterfalls.

### 4.8 Novated Lease & Salary Packaging Extension (`NOVATED_PACKAGING`)

Activated when `lease_contracts.arrangement_type = 'NOVATED'`, layering Australian salary-packaging mechanics onto the core open-end vehicle lease engine:

* **Deed of Novation Lifecycle:** Links the base vehicle finance lease to the `NOVATING_EMPLOYER` and `PACKAGING_PROVIDER`. If employment ends, the deed transitions to `REVERTED` while the underlying `lease_contracts` record continues uninterrupted as a direct `LESSEE` finance lease.
* **Effective-Dated Pay-Cycle Schedules:** Stores weekly, fortnightly, or monthly salary deductions split into **pre-tax** and **post-tax (Employee Contribution Method / ECM)** components, with human-readable component labels, `$0.00` validation, FBT treatment flags (`ECM_STATUTORY`, `EV_FBT_EXEMPT`, `OPERATING_COST`), GST input tax credit flags, and **full before/after audit diffs** on every create/edit/delete.
* **Operational Packaging Pool & Mid-Term Onboarding:** Tracks budgeted running-cost inflows from pay-cycle deductions against actual disbursements (finance repayments, fuel/charging, registration, insurance, tyres, servicing, management fees), supports mid-term opening balances (`As-Of Date`, `Residual Savings GL` `1260`, `Packaging Pool GL` `1310`) with idempotent `Entry.Books` posting, and maintains real-time pool and residual progress balances.
* **Residual & Settlement Tracking:** Tracks linked Ex-GST/Inc-GST contractual balloon (`residual_ex_gst_cents`, `residual_inc_gst_cents`), ATO minimum residual estimates (`residual_is_estimated`, `ato_minimum_residual_bps`), separate informational `latest_payout_quote_cents`, refinance rollovers, trade-ins, and total-loss insurance write-offs.

## 5. Roles, Permissions & Segregation of Duties (RBAC)

### 5.1 Core Leasing Roles

| Role Key | Target Persona | Scope & Primary Responsibilities |
| :--- | :--- | :--- |
| `LEASING_ADMIN` | System / Module Administrator | Configures entity accounting standard (`AASB16_IFRS16` / `ASC842`), book governance mode (`MULTI_USER_SOD`, `SOLE_TRADER`, or `PERSONAL_BOOK`), approval dollar thresholds, credit grade policies, and role assignments. |
| `LEASING_ORIGINATOR` | Sales / Procurement / Deal Maker | Creates RFQs, logs proposals, runs Lease-vs.-Buy or Yield pricing models, and drafts contracts/schedules. **Cannot approve credit or release funding.** |
| `CREDIT_UNDERWRITER` | Credit Analyst | Reviews lessee financials, bank/trade references, assigns preliminary credit grades, and prepares Credit Committee packages. |
| `CREDIT_COMMITTEE_APPROVER` | Credit Officer / Executive | Approves or rejects credit applications up to their configured **dollar authority limit**, approves policy exceptions, and approves charge-offs/write-downs. |
| `LEASE_ADMINISTRATOR` | Operations / Contract Admin | Verifies "Pay" documents (resolutions, insurance, waivers, PPSR/UCC-1), executes Acceptance Supplements, manages billing, first-payment verification, asset locations, and end-of-term notices. |
| `LEASE_ACCOUNTANT` | Financial Controller / Lease Accountant | Approves AASB 16 / ASC 842 classifications, discount rates, CPI remeasurements, modifications, and authorizes outbox event dispatch to `Entry.Books`. |
| `COLLECTIONS_SPECIALIST` | Collections / Workout Officer | Manages delinquent accounts (`0–30` to `180+`), sends dunning notices, tracks insolvency/bankruptcy stays, and recommends non-accrual or repossession. |
| `NOVATED_PACKAGING_ADMIN` | HR / Payroll / Packaging Admin | Scoped strictly to `arrangement_type = 'NOVATED'` records: manages Deeds of Novation, effective-dated pre-tax/post-tax schedules, pool disbursements, and reversions. |
| `LEASING_AUDITOR` | Independent Internal / External Auditor | **Strictly Read-Only** across all contracts, credit files, compliance docs, approval logs, and outbox events. Can record independent audit risk grades (Nevitt Ch. 8) and external **Accountant / BAS Reviewed** sign-offs without mutating operational records. |
| `SOLE_TRADER_OPERATOR` | Single-Operator Business Owner | Operates end-to-end commercial & vehicle leases in a single-operator business book (`governance_mode = 'SOLE_TRADER'`) under compensating self-attestation, soft dollar-threshold warnings, and detective reconciliation controls. |
| `LEASING_VIEWER` / `BOOK_OWNER` | Department Manager / Personal User | Read-only access to assigned schedules (`LEASING_VIEWER`), or full self-service for a Personal/Household book owner (`BOOK_OWNER`, `governance_mode = 'PERSONAL_BOOK'`). |

### 5.2 Permission Matrix

| Capability / Action | Originator | Credit Underwriter | Credit Approver | Lease Admin | Lease Accountant | Collections | Novated Admin | Sole Trader / Book Owner | Auditor |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Create / Edit RFQs, Proposals & Draft Contracts | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ | 🔸*(Novated)* | ✅ | 👁️ |
| Run Pricing / Lease-vs.-Buy / SLV Calculators | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | 🔸*(Novated)* | ✅ | 👁️ |
| Submit Credit Package & Preliminary Grade | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ✅*(Attested)* | 👁️ |
| **Approve Credit / Policy Exception / Write-off** | ❌ | ❌ | ✅*(Limit)* | ❌ | ❌ | ❌ | ❌ | ⚠️*(Self-Attest)* | 👁️ |
| Verify "Pay" Docs, PPSR/UCC-1, Insurance & Acceptance | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | 🔸*(Deeds)* | ✅ | 👁️ |
| **Approve AASB 16 / ASC 842 Classification & Remeasurement** | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ⚠️*(Self-Attest)* | 👁️ |
| Trigger Billing Runs, Payments & End-of-Term Execution | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | 🔸*(Novated)* | ✅ | 👁️ |
| Manage Delinquencies, Dunning & Insolvency Stays | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ | 👁️ |
| Manage Novated Deeds, Pay-Cycle Splits & Pool Claims | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | 👁️ |
| Dispatch / Reverse / Replay `Entry.Books` Ledger Events | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ⚠️*(Self-Attest)* | 👁️ |
| Log Independent Audit Review / BAS Sign-Off | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |

*(Legend: ✅ Full Permission | ⚠️ Allowed with explicit Self-Attestation & Audit Tagging | 🔸 Scoped to Novated Leases only | 👁️ Read-Only | ❌ Denied)*

### 5.3 Mandatory Segregation of Duties (SoD) & Sole-Trader Compensating Controls

1. **Multi-User Preventive SoD (`governance_mode = 'MULTI_USER_SOD'`, Default):**
   * **Origination vs. Credit Approval:** The user who drafts a lease contract or proposal (`created_by`) is programmatically blocked from approving its credit package (`CREDIT_COMMITTEE_APPROVER`), regardless of dual-role assignment.
   * **Tiered Dollar Authority:** Credit approvals and early-termination/write-off approvals enforce configurable dollar limits per approver (e.g., Officer up to $\$250\text{k}$, Credit Committee up to $\$5\text{M}$, Board ratification above $\$5\text{M}$).
   * **Operations vs. Accounting Authority:** `LEASE_ADMINISTRATOR` can execute operational milestones (Acceptance Supplements, CPI index updates, End-of-Term notices), but `LEASE_ACCOUNTANT` approval is required before `LEASE_COMMENCED`, `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_PAYMENT_REVERSED`, or `LEASE_CREDIT_ADJUSTMENT` events are released to `Entry.Books`.
   * **Independent Audit Function:** Per Nevitt & Fabozzi Ch. 8, `LEASING_AUDITOR` must remain strictly separate from `LEASE_ADMINISTRATOR` and `LEASING_ORIGINATOR` and cannot hold write permissions on operational lease tables.

2. **Sole-Trader / Single-Operator Control Policy (`governance_mode = 'SOLE_TRADER'`):**
   * In a single-operator business, two-person preventive gates cannot be satisfied without forcing users to create fake secondary accounts. `SOLE_TRADER` mode may only be enabled when explicitly configured on the business book (and automatically escalates back to `MULTI_USER_SOD` if a second active operator/approver is added to the book).
   * **Explicit Self-Attestation & Audit Attribution:** When the sole operator approves a contract, accounting classification, write-off, or outbox dispatch they originated, the UI requires an explicit self-attestation confirmation and records `self_attested = 1` and `governance_mode = 'SOLE_TRADER'` in `lease_approval_logs` and the `Entry.Books` audit trail so any reviewer or tax agent can immediately distinguish self-approved entries.
   * **Soft Self-Review Thresholds (Warning, Not Hard Block):** Above configurable dollar thresholds (e.g., contract value $> \$50\text{k}$, residual adjustment, or write-off), `SOLE_TRADER` mode displays a structured **Self-Review Verification Prompt** (requiring confirmation of payment terms, GST treatment, and residual/SLV figures) rather than hard-blocking execution.
   * **Unbreakable Ledger Immutability & Period Locks:** Single-operator mode never bypasses `Entry.Books` fiscal period locks, idempotency keys, or immutable journal rules. Mistakes must be corrected via linked **Reverse Posting** (`LEASE_PAYMENT_REVERSED`) or adjustment events with a mandatory reason code—never by mutating posted history.
   * **Detective Period-End Reconciliations & External Accountant / BAS Review:** Sole-trader books include a guided **Period-End & BAS Reconciliation Checklist** (reconciling active lease liabilities, ROU assets, GST input credits, and packaging pools against `Entry.Books` trial balances before period close) and an optional **`Accountant / BAS Reviewed`** sign-off state for an external bookkeeper or registered tax agent (`LEASING_AUDITOR` read-only role).

3. **Personal / Household Book Mode (`governance_mode = 'PERSONAL_BOOK'`):**
   * For individuals tracking personal/household finances (such as a personal novated car lease), `BOOK_OWNER` bypasses commercial credit-committee and dollar-threshold prompts while preserving full audit-log attribution, immutable reversals, and period locks.

## 6. Core Data Model (SQLite / Relational Blueprint, Integer Cents)

All monetary columns store **integer cents** (`*_cents`) for deterministic rounding and 1:1 parity with `Entry.Books`.

### 6.1 Core Leasing Tables

| Table | Key Columns & Purpose |
| :--- | :--- |
| `lease_book_settings` | `book_id`, `accounting_standard` (`AASB16_IFRS16` \| `ASC842` \| `FAS13`), `governance_mode` (`MULTI_USER_SOD` \| `SOLE_TRADER` \| `PERSONAL_BOOK`), `self_review_threshold_cents`, `require_bas_signoff_before_close`, `updated_by`, `updated_at`. |
| `lease_contracts` | `id`, `contract_number`, `title`, `role` (`LESSEE` \| `LESSOR` \| `NOVATING_EMPLOYER`), `structure_type` (`TRUE_DIRECT`, `LEVERAGED`, `CONDITIONAL_SALE`, `OPERATING`, `TRAC`, `SYNTHETIC`, `MANAGED_SERVICES`, `FEE_PER_USE`), `arrangement_type` (`STANDARD` \| `NOVATED`), `funding_mode` (`SELF_FUNDED`, `LINE_OF_CREDIT`, `NONRECOURSE_DISCOUNTED`, `SOLD_TO_FUNDER`, `THIRD_PARTY_VENDOR_PROGRAM`), `is_master`, `governing_law`, `hell_or_high_water`, `status`, `chattel_paper_counterpart_id`, `created_by`. |
| `lease_schedules` | `id`, `contract_id`, `schedule_number`, `proposal_valid_until`, `pre_delivery_index_clause`, `availability_date`, `max_purchase_price_cents`, `interim_start_date`, `scheduling_date`, `base_term_months`, `payment_amount_cents`, `rent_factor_bps`, `payment_frequency`, `payment_timing` (`ADVANCE` \| `ARREARS`), `rate_type` (`FIXED` \| `FLOATING` \| `CPI_INDEXED` \| `FEE_PER_USE`), `index_name`, `spread_bps`, `min_usage_units`, `unit_rate_cents`, `tax_treatment`, `status`. |
| `lease_assets` | `id`, `schedule_id`, `description`, `manufacturer`, `model`, `serial_number`, `vin_or_rego`, `condition` (`NEW` \| `USED`), `invoice_cost_cents`, `capitalized_soft_costs_cents`, `total_lessor_cost_cents`, `residual_ex_gst_cents`, `residual_inc_gst_cents`, `residual_is_estimated`, `ato_minimum_residual_bps`, `latest_payout_quote_cents`, `latest_payout_quote_date`, `delivery_date`, `acceptance_date`, `placed_in_service_date`, `location_address`, `location_jurisdiction`, `asset_status` (`ORDERED`, `ACTIVE`, `CASUALTY`, `RETURNED`, `HELD_FOR_SALE`, `DISPOSED`). |
| `lease_parties` | `id`, `contract_id`, `schedule_id`, `party_entity_id`, `role` (`LESSOR`, `LESSEE`, `NOVATING_EMPLOYER`, `PACKAGING_PROVIDER`, `VENDOR`, `GUARANTOR`, `ASSIGNEE_PURCHASER`, `OWNER_TRUSTEE`, `INDENTURE_TRUSTEE`, `LENDER`, `BROKER`), `share_bps`, `guaranty_type`, `guaranty_cap_cents`. |
| `lease_payment_lines` | `id`, `schedule_id`, `period_no`, `rent_type` (`SUPPLEMENTAL`, `INTERIM`, `BASE`, `RENEWAL`, `CONTINGENT`, `USAGE_OVERAGE`, `FEE`), `due_date`, `amount_due_cents`, `principal_portion_cents`, `interest_portion_cents`, `executory_cost_portion_cents`, `tax_portion_cents`, `first_payment_verified`, `journal_entry_id`, `reversal_journal_entry_id`, `status` (`SCHEDULED`, `BILLED`, `PAID`, `REVERSED`, `OVERDUE`, `WRITTEN_OFF`), `paid_date`. |
| `lease_accounting_schedules` | `id`, `schedule_id`, `accounting_standard` (`AASB16_IFRS16` \| `ASC842` \| `FAS13`), `period_no`, `period_date`, `opening_liability_cents`, `interest_expense_cents`, `lease_payment_cents`, `closing_liability_cents`, `opening_rou_asset_cents`, `rou_amortization_cents`, `closing_rou_asset_cents`, `straight_line_expense_cents`, `lessor_unearned_income_amort_cents`. |
| `lease_classifications` | `id`, `schedule_id`, `accounting_standard` (`AASB16_IFRS16` \| `ASC842` \| `FAS13`), `classification` (`ROU_SINGLE`, `FINANCE`, `OPERATING`, `SALES_TYPE`, `DIRECT_FINANCING`, `EXEMPT_SHORT_TERM`, `EXEMPT_LOW_VALUE`, `EMBEDDED_LEASE_SPLIT`), `economic_life_months`, `fair_market_value_cents`, `discount_rate_bps`, `discount_rate_type` (`IMPLICIT` \| `IBR` \| `RISK_FREE`), `pv_mlp_cents`, `initial_direct_costs_cents`, `lease_incentives_cents`, `booked_residual_value_cents`, `unguaranteed_residual_value_cents`, `tax_true_lease_pass`, `irc_467_flag`, `macrs_or_ato_class`, `approved_by`, `self_attested`, `approved_at`. |
| `lease_valuation_tables` | `id`, `schedule_id`, `period_no`, `effective_date`, `slv_bps`, `termination_value_bps`, `trac_projected_residual_bps`. |
| `lease_options` | `id`, `schedule_id`, `option_type` (`PURCHASE_FMV`, `PURCHASE_FIXED`, `RENEWAL_FMV`, `RENEWAL_FIXED`, `EARLY_TERMINATION`, `ROFR`, `UPGRADE`, `PUT`, `ABANDONMENT`, `FORCED_RENEWAL`), `reasonably_certain_flag`, `notice_start_days`, `notice_end_days`, `exercise_price_cents`, `exercise_pct_bps`, `status`. |
| `lease_compliance_docs` | `id`, `contract_id`, `schedule_id`, `doc_type` (`PPSR`, `UCC1`, `UCC1_PRECAUTIONARY`, `INSURANCE_PD`, `INSURANCE_LIAB`, `INSURANCE_FORCE_PLACED`, `LANDLORD_WAIVER`, `ACCEPTANCE_CERT`, `DEED_OF_NOVATION`, `RESOLUTION`, `LEGAL_OPINION`, `TRAC_CERT`), `reference_no`, `jurisdiction`, `effective_date`, `expiry_date`, `status`. |
| `lease_credit_reviews` | `id`, `contract_id`, `lessee_entity_id`, `review_date`, `credit_grade`, `audit_grade`, `bas_reviewed_by`, `bas_reviewed_at`, `watch_list_flag`, `committee_approved_by`, `self_attested`, `notes`. |
| `lease_approval_logs` | `id`, `aggregate_type`, `aggregate_id`, `action` (`CREDIT_APPROVE`, `CLASSIFICATION_APPROVE`, `FUNDING_RELEASE`, `WRITE_OFF_APPROVE`, `OUTBOX_DISPATCH`, `PAYMENT_REVERSE`, `BAS_SIGN_OFF`), `actor_user_id`, `actor_role`, `governance_mode`, `self_attested`, `approval_amount_cents`, `decision` (`APPROVED` \| `REJECTED`), `diff_json`, `reason`, `created_at`. |
| `lease_role_assignments` | `id`, `book_id`, `user_id`, `role_key`, `approval_limit_cents`, `granted_by`, `granted_at`, `revoked_at`. |
| `lease_securitization_pools` | `id`, `pool_code`, `spc_entity_id`, `pool_type` (`TERM`, `CONDUIT`, `FORWARD_FUNDED`), `cutoff_date`, `subordination_bps`, `status`. |
| `lease_events_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. |

### 6.2 Novated Lease Extension Tables (`NOVATED_PACKAGING`)

| Table | Key Columns & Purpose |
| :--- | :--- |
| `novated_deeds` | `id`, `contract_id`, `employer_entity_id`, `packaging_provider_entity_id`, `residual_savings_account_id`, `packaging_pool_account_id`, `midterm_as_of_date`, `opening_residual_savings_cents`, `opening_packaging_pool_cents`, `opening_journal_entry_id`, `employee_ref`, `deed_start_date`, `deed_end_date`, `reversion_date`, `status` (`ACTIVE`, `REVERTED`, `TERMINATED`). |
| `packaging_deduction_schedules` | `id`, `deed_id`, `vehicle_asset_id`, `component_code`, `effective_from`, `effective_to`, `pay_frequency` (`WEEKLY` \| `FORTNIGHTLY` \| `MONTHLY`), `pre_tax_cents`, `post_tax_ecm_cents`, `fbt_method` (`ECM_STATUTORY` \| `EV_FBT_EXEMPT` \| `OPERATING_COST`), `gst_credit_eligible`. |
| `packaging_pool_transactions` | `id`, `deed_id`, `tx_date`, `tx_type` (`OPENING_BALANCE`, `DEDUCTION_INFLOW`, `FINANCE_PAYMENT`, `FUEL`, `REGO`, `INSURANCE`, `SERVICING`, `TYRES`, `ADMIN_FEE`, `REFUND`), `gross_cents`, `gst_cents`, `net_cents`, `running_pool_balance_cents`, `journal_entry_id`, `external_ref`. |

## 7. Integration Contract with `Entry.Books` (`erp.books`), `erp.payroll` & `Entry.Stock`

All financial events emitted from `lease_events_outbox` to `POST /api/v1/ledger-events` carry `Idempotency-Key` and `X-Request-Id` headers, `moduleKey: 'entry.lease'`, and an immutable payload referencing `contractId`, `scheduleId`, `accountingStandard`, `governanceMode`, `selfAttested`, `currency`, `effectiveDate`, and tax/GST metadata. **The UI must never report a posting as synced until `books_ack_status === 'POSTED'` and a valid `journalEntryId` is returned.**

| Event Type | Trigger in `entry.lease` | Accounting Responsibility in `Entry.Books` |
| :--- | :--- | :--- |
| `LEASE_COMMENCED` | Acceptance Supplement signed & funding released | **Lessee (`AASB16_IFRS16` / `ASC842`):** Recognize ROU Asset & Lease Liability (unless exempt). **Lessor:** Recognize Net Investment in Lease (Finance / Sales-Type / Direct Financing) or Leased Asset (Operating), Unearned Income, Initial Direct Costs, and Vendor Payable/Cash. |
| `LEASE_RENT_BILLED` | Scheduled billing run (Interim/Base/Renewal/Fee/Usage) | Post AR/AP invoice (separating lease vs. bundled service/consumable components), GST/sales tax liability, and Lessor unearned income amortization or straight-line operating rental income. |
| `LEASE_PERIOD_ACCRUAL` | Month-end / period-end schedule run | **Lessee (`AASB16_IFRS16` / `ASC842` Finance):** Post Interest Expense on Lease Liability + ROU Asset Depreciation. **Lessee (`ASC842` Operating):** Post single straight-line Lease Expense, Interest Accretion, and plug ROU Amortization. |
| `LEASE_PAYMENT_SETTLED` | Schedule-driven **Record Payment** modal confirmed | Clear AR/AP, split Principal vs. Interest (Finance) or Rent Expense + GST (Operating), flag `first_payment_verified` on period 1, and update `journal_entry_id` on `lease_payment_lines`. |
| `LEASE_PAYMENT_REVERSED` | User triggers **Reverse Posting** on a mistaken payment | Emit linked reversal (`journal.reverse`) in `Entry.Books`, restoring the `lease_payment_lines` row to `SCHEDULED` / `BILLED` and logging `PAYMENT_REVERSE` in `lease_approval_logs`. |
| `LEASE_RECEIVABLES_ASSIGNED` | Captive lessor discounts receivables (non-recourse debt) or sells contract to third-party funder | Record cash proceeds, non-recourse debt liability (retaining residual asset) or contract derecognition gain/loss, and any recourse/holdback reserve liability. |
| `LEASE_MODIFIED_OR_REMEASURED` | Renewal exercised, upgrade financed, or CPI/index reset (AASB 16) | Remeasure ROU Asset & Lease Liability (or Lessor Net Investment); post modification gain/loss if scope reduced. |
| `LEASE_CASUALTY_OR_TERMINATED` | Casualty SLV, Early Termination, or Balloon Buyout settled | Derecognize ROU Asset / Lease Liability / Net Investment, apply insurance/sale proceeds, and post gain/loss + tax indemnity. |
| `LEASE_RESIDUAL_DISPOSED` | Returned/repossessed unit sold or re-leased | Reclassify to `Held for Sale`, record remarketing/refurbishment costs and vendor profit-share splits, clear residual carrying value, and post disposition gain/loss. |
| `LEASE_CREDIT_ADJUSTMENT` | 90+ day non-accrual, 180+ day write-down, or reserve update | Halt income accrual, adjust Allowance for Doubtful Lease Receivables, or post charge-off. |
| `LEASE_NOVATED_OPENING_RECORDED` | Mid-term existing novated lease onboarded with opening balances | Post idempotent opening balances into linked `Residual Savings GL` (`1260`) and `Packaging Pool GL` (`1310`) against Opening Balance Equity (with linked reversal if edited). |
| `LEASE_NOVATED_DEDUCTION_POSTED` | Pay-cycle deduction confirmed (via `erp.payroll` or payslip import) | Post pre-tax and post-tax (ECM) split into payroll clearing, salary-packaging expense/liability, and packaging pool accounts. |
| `LEASE_PACKAGING_POOL_DISBURSED` | Finance repayment or running-cost claim paid from pool | Debit running-cost expense or lease liability, post GST input tax credits, and credit packaging pool clearing account. |
| `LEASE_NOVATION_REVERTED` | Employee departs; Deed of Novation terminates | Close employer salary-packaging clearing obligations; transition subsequent payments to direct lessee postings without losing vehicle/residual history. |

## 8. Documentation & Tutorial Rollout Plan

1. **Technical & User Documentation Deliverables:**
   * `docs/architecture/entry-lease.md` — Unified `entry.lease` boundary, outbox idempotency flow, SQLite ERD, and `NOVATED_PACKAGING` profile.
   * `docs/api/leasing-v1.md` & `docs/openapi/v1.json` — REST endpoints for contracts, schedules, assets, compliance docs, calculators, novated deeds/pools, and all 14 `Entry.Books` ledger events.
   * `docs/accounting/lease-standards.md` — Side-by-side worked examples of **AASB 16 / IFRS 16** vs. **ASC 842** and Posting Rules Engine mappings.
   * `docs/security/leasing-rbac.md` — Role matrix, tiered dollar authority, multi-user SoD rules, `SOLE_TRADER` compensating controls (self-attestation, soft thresholds, BAS sign-off), and `BOOK_OWNER` personal-book mode.
   * `docs/guides/novated-leases.md` & `docs/operations/leasing-servicing.md` — Mid-term onboarding, ATO minimum residual estimation, PPSR/UCC-1 compliance, delinquency aging, and remarketing.

2. **Mazo Tutorial Updates (Business / Enterprise Leasing):**
   * *Module 1:* Standard selection (`AASB16_IFRS16` vs. `ASC842`) and RBAC/SoD enforcement demo (contrasting `MULTI_USER_SOD` with `SOLE_TRADER` self-attestation).
   * *Module 2:* Commercial Equipment Lease origination (Lease-vs.-Buy NPV calculator, Master Lease + Schedule, PPSR/Insurance "Pay" docs, Acceptance Supplement, and verified `LEASE_COMMENCED` / `LEASE_PERIOD_ACCRUAL` postings in `Entry.Books`, plus a payment + linked reversal walkthrough).
   * *Module 3:* CPI Remeasurement (`AASB 16` vs. `ASC 842`) and End-of-Term FMV Purchase / Early Termination.
   * *Module 4:* Employer Novated Lease administration (`NOVATING_EMPLOYER`), `erp.payroll` deduction handoff, and Deed Reversion.
   * *Module 5:* Independent `LEASING_AUDITOR` review of `lease_approval_logs` (`self_attested` flags), `lease_events_outbox`, BAS sign-off, and 30-day insurance suspense alerts.

3. **Personal Finances Tutorial Updates (Novated Car Leases):**
   * *Step 1:* Onboarding an existing mid-term vehicle in `BOOK_OWNER` mode using the **ATO Minimum Residual Estimator** (`Estimated` badge) and **Existing Lease Opening Balances** (`1260` Car Residue & `1310` Packaging Pool).
   * *Step 2:* Configuring the Deed of Novation (`ECM_STATUTORY` / `EV_FBT_EXEMPT`) and effective-dated fortnightly pre-tax/post-tax deduction schedules with audited edits.
   * *Step 3:* Reconciling pay-cycle deduction inflows against running-cost disbursements and viewing the live progress bar in the **Vehicles & Residual Progress** table.
   * *Step 4:* Simulating a job-change Deed Reversion and an End-of-Term residual buyout / trade-in / total-loss settlement.

## 9. Phased Execution Roadmap (Aligned with Antigravity Waves)

### Phase 1: Consolidation, Defect Remediation & Core Accounting Foundation (Waves 1–2)
* Merge `erp.leasing` and `Entry.Lease` into unified module **`entry.lease`** (`owner_module_key = 'entry.lease'`).
* Seed default `entry.lease` rules in the `Entry.Books` Posting Rules Engine and enforce verified `journalEntryId` acknowledgments on outbox dispatch.
* Overhaul Commercial Contracts: add payment amount, frequency, interest/discount rate, ROU/liability principal, schedule generation, **Edit Contract**, schedule-driven **Record Payment** modal (removing the `$1,000` stub and hiding `NOV-MIG-*` from commercial rent buttons), first-payment verification check, and one-click **Reverse Posting**.
* Implement core schema (`lease_book_settings`, `lease_contracts`, `lease_schedules`, `lease_assets`, `lease_parties`, `lease_payment_lines`, `lease_accounting_schedules`, `lease_classifications`, `lease_role_assignments`, `lease_approval_logs`, `lease_events_outbox`), RBAC/SoD middleware (`MULTI_USER_SOD`, `SOLE_TRADER` self-attestation + soft thresholds + BAS sign-off, and `PERSONAL_BOOK` `BOOK_OWNER` mode), and **AASB 16 / IFRS 16** + **ASC 842** schedule engines.
* **Docs & Tutorial:** Publish `docs/architecture/entry-lease.md`, `docs/security/leasing-rbac.md`, `docs/accounting/lease-standards.md`, and **Mazo Tutorial Modules 1–2**.

### Phase 2: Novated Lease Overhaul, Servicing & Compliance (Wave 3)
* Implement `NOVATED_PACKAGING` tables (`novated_deeds`, `packaging_deduction_schedules`, `packaging_pool_transactions`) and `NOVATED_PACKAGING_ADMIN` scoping.
* Ship the Novated Lease UI overhaul: replace the 3-column card grid with the **Vehicles & Residual Progress** table, add linked Ex-GST/Inc-GST residual inputs + **ATO Minimum Residual Estimator** (`src/models/finance/ato-residual.js`), separate **Early Payout Quote** snapshots, and wire **Mid-Term Opening Balances** (`LEASE_NOVATED_OPENING_RECORDED`).
* Fix **Deduction Schedules**: human-readable component names, `> $0.00` validation, consistent date formatting, pay-cycle totals, row editing, and **before/after field-diff audit logging**.
* Add `lease_compliance_docs` (Australian **PPSR** & US **UCC-1** / precautionary filings, Insurance verification, force-placed insurance tracking & 30-day suspense alerts, Landlord Waivers), End-of-Term option ticklers, Residual Disposition inventory, and Delinquency aging (`0–30` to `180+`) + Insolvency stay tracking.
* **Docs & Tutorials:** Publish `docs/guides/novated-leases.md`, `docs/operations/leasing-servicing.md`, **Mazo Tutorial Modules 3–5**, and the **Personal Finances Tutorial (Steps 1–4)**.

### Phase 3: Analytics, Pricing, Bundled Agreements & Tax Guardrails (Wave 4A)
* Implement Lessee Lease-vs.-Borrow-to-Buy NPV & Sensitivity calculator (including NOL/Tax-Holiday mode).
* Implement Lessor Yield calculator (IRR, SSFM, MISF), receivables-discounting present-value calculator, and automated SLV / Termination Value table generator.
* Add `MANAGED_SERVICES` and `FEE_PER_USE` contract workflows (linking metered supplies/consumables from `Entry.Stock` with minimum periodic usage floors and embedded-lease component splitting).
* Add Australian GST/FBT metadata validation and US True-Lease Tax Guardrails (Rev. Proc. 2001-28/2001-29 & Rev. Rul. 55-540 checks, severable/non-severable improvement rules, IRC §467 test, TRAC certification).

### Phase 4: Structured Finance, Captive Vendor Programs & Securitization (Wave 4B)
* Add Leveraged Lease & Non-Recourse Receivables Discounting multi-party workflows (Owner/Indenture Trustees, nonrecourse debt amortization, cash waterfalls, `LEASE_RECEIVABLES_ASSIGNED` postings).
* Implement Captive & Third-Party Private-Label Vendor/Dealer Program management (multi-funder routing, uniform document templates, recourse/first-loss caps, reserve accounts/holdbacks, substitutions, and remarketing profit-share agreements).
* Build Securitization Pool management, Static Pool Loss & Delinquency reporting, and concentration-limit checks.
* Finalize `docs/api/leasing-v1.md`, `docs/openapi/v1.json`, `CHANGELOG.md`, and end-to-end tutorial verification.

## 10. Verification & Acceptance Criteria

* **Module Unification & GL Sync:** Zero split routes between `erp.leasing` and `Entry.Lease`; every lease commencement, scheduled payment, opening balance, receivables assignment, and linked reversal reconciles 1:1 with `Entry.Books` trial balances and `GET /api/v1/reports/control-account-tie-out`.
* **No Stubs or Silent Failures:** No hardcoded `$1,000` rent buttons remain; any rejected ledger event surfaces an actionable error banner and dead-letter status rather than a false success toast.
* **RBAC, Segregation of Duties & Sole-Trader Controls:** Automated tests verify (1) `LEASING_ORIGINATOR` cannot self-approve credit in `MULTI_USER_SOD`, (2) `CREDIT_COMMITTEE_APPROVER` is blocked above dollar limits, (3) `LEASE_ADMINISTRATOR` cannot dispatch or reverse accounting events without `LEASE_ACCOUNTANT` approval, (4) `SOLE_TRADER_OPERATOR` requires explicit self-attestation (recorded with `self_attested = 1` in `lease_approval_logs` and `Entry.Books` audit entries), triggers soft review warnings above `self_review_threshold_cents`, cannot mutate closed periods or bypass linked reversals, and supports `Accountant / BAS Reviewed` sign-off, and (5) `LEASING_AUDITOR` is strictly read-only on operational tables.
* **Multi-Standard Accounting Accuracy:** Unit and integration tests verify **AASB 16 / IFRS 16** (single ROU model, short-term/low-value exemptions, CPI remeasurement) and **ASC 842** (Finance vs. Operating straight-line plug, non-remeasurement on CPI), plus embedded-lease component splitting for `MANAGED_SERVICES` / `FEE_PER_USE` agreements.
* **Novated UX & Auditability:** E2E tests verify ATO minimum residual estimation, mid-term opening-balance onboarding (`1260`/`1310`), table rendering of residual progress, `$0.00` deduction rejection, and before/after audit diffs on deduction schedule edits.
* **Documentation & Tutorials:** All documentation artifacts are synchronized with the shipped schema/API, and fresh runs of all 5 **Mazo Tutorial** modules and all 4 **Personal Finances (Novated Car Lease)** tutorial steps pass end-to-end.
