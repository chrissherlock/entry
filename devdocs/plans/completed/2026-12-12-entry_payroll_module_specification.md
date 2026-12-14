# `Entry.Payroll` Module Specification (`devdocs/specs/entry-payroll-spec.md`)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.pay
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 3 / Layer 3 (Payroll Expansion — Implemented in `apps/payroll/gross-to-net.js` & `apps/payroll/app.js`)
> **Linked Issues:** #68, #69

## 1. Purpose, Boundary & Architectural Position

`Entry.Payroll` is the **operational payroll subledger, entitlement accrual engine, and statutory compliance orchestrator** for `Entry`. It models worker engagement lifecycles, earnings and time-event ingestion, deterministic gross-to-net calculation, leave and on-cost liability tracking, pay-run governance, and statutory reporting payloads—while keeping **General Ledger posting in `Entry.Books`** and **cash disbursement in `Entry.Treasury`**.

### System Ownership Boundaries

* **`Entry.Payroll` owns:** Worker employment profiles, engagement classifications (`EMPLOYEE` vs. `CONTRACTOR` boundary guardrails), pay schedules, earnings/deduction/benefit/garnishment rules, leave accrual balances, pay-run state machines, payslip artifacts, statutory reporting payloads (e.g., STP Phase 2, HMRC RTI FPS/EPS, IRS Form 941/W-2), and jurisdiction-specific tax/super/social-security rule packs.

* **`Entry.Books` owns:** Chart of Accounts, General Ledger journal validation and persistence, fiscal period lock enforcement, and financial statement reporting. `Entry.Payroll` never writes raw ledger entries directly; it emits balanced, idempotent `PayrollJournalRequested` / `LeaveAccrualJournalRequested` domain events.

* **`Entry.Treasury` owns:** Bank account selection, ABA/BECS/ACH/Faster Payments file generation, payment execution, clearing-house settlement tracking, and bank statement reconciliation.

* **`Entry.Payables` owns:** Independent contractors (`CONTRACTOR` engagements outside payroll withholding/SG rules) and non-payroll supplier invoices. *(Where a jurisdiction's payroll tax or superannuation law deems specific contractors—such as Australian SGAA s 12(3) or state payroll tax contractor provisions—to be included, `Entry.Payroll` tags the liability/reporting metadata without turning the contractor's invoice into an employee payslip.)*

### Design Principles Derived from Reference Sources

1. **Minimize Pay Codes & Deduction Proliferation (Bragg, *Accounting Best Practices* 18-3, 18-10; *Payroll Management* Ch. 1, 6):** Enforce a concise, strongly typed canonical pay-element taxonomy (`EARNING`, `PRE_TAX_DEDUCTION`, `STATUTORY_WITHHOLDING`, `POST_TAX_DEDUCTION`, `EMPLOYER_ONCOST`, `LEAVE_ACCRUAL`, `REIMBURSEMENT`) rather than unrestricted free-form pay codes.

2. **Isolate Job/Project Costing from the Core Pay-Run Engine (Bragg, *Accounting Best Practices* 18-6; *Payroll Management* Ch. 3):** Keep the core gross-to-net pipeline focused on employee compensation, statutory deductions, and department/cost-center allocation; ingest job-costing splits only as an optional downstream cost-allocation overlay so complex project tracking never blocks or destabilizes pay-run locking.

3. **Exception-Based Time & Single Consolidated Pay Cadence Where Possible (Bragg, *Payroll Management* Ch. 1, 3):** Support salaried exception reporting (standard hours assumed unless leave/overtime is recorded) alongside hourly/roster timesheet capture, and discourage fragmented pay cycles.

4. **Strict Worker Classification & Instrument Hierarchy (Bragg *Payroll Management* Ch. 2; *Australian Master Fair Work Guide* Ch. 2–4; *Australian Master HR Guide* Ch. 5–7):** Model the statutory hierarchy explicitly—e.g., in Australia: `NES` floor $\rightarrow$ `Modern Award` / `Enterprise Agreement` $\rightarrow$ `Common Law Employment Contract` (with Individual Flexibility Arrangements and High-Income Guarantees tracked as explicit instrument overrides).

5. **Immutable Pay Runs & Linked Reversals:** Once a pay run reaches `LOCKED` / `POSTED`, line items cannot be mutated in place; corrections occur via linked **Adjustment Runs** or **Full Reversal + Re-run** events.

## 2. Universal Core Domain Model

All monetary values use `Entry`'s fixed-point `Money` type (integer minor units + ISO-4217 currency code) with explicit per-jurisdiction rounding policies (e.g., ATO whole-dollar rounding on PAYG withholding).

### 2.1 Core Entities

| Entity | Key Attributes | Invariants & Notes | 
| ----- | ----- | ----- | 
| **`Worker`** | `worker_id`, `party_id`, `legal_name`, `date_of_birth`, `residency_status`, `jurisdiction_code`, `tax_id_status` (`QUOTED`, `EXEMPT`, `PENDING_28_DAY`, `NOT_QUOTED`), encrypted `tax_id_ref` | Separates identity/tax status from specific employment engagements; supports multi-engagement or re-hire history. | 
| **`EmploymentEngagement`** | `engagement_id`, `worker_id`, `legal_entity_id`, `engagement_type` (`FULL_TIME`, `PART_TIME`, `CASUAL`, `FIXED_TERM`, `APPRENTICE_TRAINEE`, `DIRECTOR`, `DEEMED_CONTRACTOR`), `industrial_instrument_ref`, `classification_level`, `ordinary_hours_per_week`, `pay_basis` (`SALARY`, `HOURLY`, `PIECE_RATE`), `base_rate`, `casual_loading_pct`, `super_inclusive` (bool), `start_date`, `termination_date`, `termination_reason`, `cost_center_id`, `workers_comp_class` | Tracks continuous service date (critical for LSL, redundancy, unfair dismissal qualifying periods, and FMLA/statutory leave eligibility). | 
| **`PaySchedule`** | `schedule_id`, `legal_entity_id`, `frequency` (`WEEKLY`, `FORTNIGHTLY`, `SEMI_MONTHLY`, `MONTHLY`), `work_week_start_dow`, `period_anchor_date`, `pay_day_offset_days`, `is_active` | Enforces deterministic period boundaries and detects 27-fortnight / 53-week years for withholding adjustments. | 
| **`PayElementDefinition`** | `element_code`, `name`, `category` (`EARNING`, `PRE_TAX_DEDUCTION`, `POST_TAX_DEDUCTION`, `STATUTORY_TAX`, `EMPLOYER_ONCOST`, `REIMBURSEMENT`), `jurisdiction_tax_flags` (JSON/typed map: `taxable_income`, `ote_qualifying_earnings`, `payroll_tax_wages`, `workers_comp_wages`, `fbt_reportable`, `stp_disaggregation_code`), `gl_account_role` | Eliminates ad-hoc pay codes; maps every dollar to taxability, pensionability, statutory reporting, and GL account roles. | 
| **`Deduction & Garnishment Order`** | `order_id`, `engagement_id`, `order_type` (`BENEFIT_PRETAX`, `SALARY_SACRIFICE`, `CHILD_SUPPORT`, `TAX_LEVY`, `STUDENT_LOAN_ORDER`, `VOLUNTARY_POSTTAX`), `priority_rank`, `formula` (`FIXED`, `PCT_DISPOSABLE`, `PROTECTED_EARNINGS_TABLE`), `goal_amount`, `cumulative_deducted`, `effective_from`, `effective_to`, `payee_party_id` | Enforces statutory garnishment priority hierarchies (e.g., child support ahead of tax levies/creditor garnishments) and protected net-pay floors. | 
| **`LeaveAccount` & `LeaveLedgerEntry`** | `leave_account_id`, `engagement_id`, `leave_type` (`ANNUAL`, `PERSONAL_CARER`, `LONG_SERVICE`, `PARENTAL`, `COMMUNITY_SERVICE`, `PTO`), `accrual_method` (`HOURS_WORKED`, `PERIODIC_PRO_RATA`, `ANNIVERSARY_GRANT`), `balance_hours`, `accrued_liability_amount`, `leave_loading_pct` | Append-only ledger (`ACCRUAL`, `TAKEN`, `CASH_OUT`, `RATE_REVALUATION`, `TERMINATION_PAYOUT`, `FORFEITURE_IF_LEGAL`); revalues dollar liability on base-rate changes. | 
| **`PayRun`** | `pay_run_id`, `legal_entity_id`, `schedule_id`, `run_type` (`REGULAR`, `OFF_CYCLE`, `TERMINATION`, `ADJUSTMENT`, `REVERSAL`), `period_start`, `period_end`, `payment_date`, `status`, `rule_pack_version`, `prepared_by`, `approved_by`, `locked_at` | Deterministic, reproducible snapshot; stores the exact `rule_pack_version` used so historical re-calculations match byte-for-byte. | 
| **`PayRunLine` & `Payslip`** | `line_id`, `pay_run_id`, `engagement_id`, `element_code`, `units`, `rate`, `amount`, `tax_withheld`, `super_pension_amount`, `cost_center_id`, `statutory_reporting_tag` | Itemized gross-to-net audit trail; feeds employee payslip rendering, Treasury payment instructions, and Books journal lines. | 

## 3. Universal Gross-to-Net Pipeline & Pay-Run State Machine

### 3.1 Deterministic 7-Step Calculation Pipeline

For each `EmploymentEngagement` included in a `PayRun`, the engine executes a pure, side-effect-free calculation pipeline:

1. **Earnings & Leave Resolution:**

   * Apply industrial instrument / contract rules to convert approved timesheets, rosters, salaried defaults, allowances, bonuses, commissions, and leave-taken entries into `EARNING` lines (including casual loadings, overtime tiers, and shift penalties).

2. **Pre-Tax Deductions & Salary Packaging:**

   * Deduct authorized pre-tax items (e.g., AU salary-sacrificed super or novated lease pre-tax component; US Section 125 FSA/HSA/medical or traditional 401(k); UK salary-sacrifice pension/EV) up to available gross pay.

   * Derive **Taxable Gross** and **Pensionable / Qualifying Earnings**.

3. **Statutory Withholding Calculation (Jurisdiction Rule Pack):**

   * Compute income tax withholding, employee social security / National Insurance / Medicare levy, and income-contingent student loan repayments (`HELP`/`VSL` in AU, `Plan 1/2/4/5/PGL` in UK).

4. **Post-Tax Deductions & Garnishments:**

   * Apply statutory garnishments in strict priority order subject to protected-earnings thresholds, followed by post-tax employee contributions (e.g., FBT Employee Contribution Method / ECM novated lease offsets, union dues, ESPP).

   * Derive **Net Pay** ($\ge 0$; negative net pay halts calculation with an actionable validation error).

5. **Employer On-Costs & Statutory Contributions:**

   * Compute employer pension/superannuation contributions, employer social security / NICs, state/federal payroll/unemployment taxes (`FUTA`/`SUTA`, AU State Payroll Tax), and workers' compensation accruals.

6. **Leave Entitlement Accrual & Liability Revaluation:**

   * Accrue periodic leave hours based on ordinary hours worked; revalue existing leave liability balances if base pay changed during the period.

7. **Disbursement Split & GL Journal Synthesis:**

   * Split employee `Net Pay` across bank disbursement instructions (primary + secondary fixed/percentage splits) and aggregate third-party liabilities (tax authority, super clearing house, pension provider, garnishment payees).

### 3.2 Pay-Run Lifecycle State Machine

```
DRAFT ──(calculate)──> CALCULATED ──(submit_for_review)──> PENDING_APPROVAL
  ▲                        │                                      │
  └───(recalculate/edit)───┘                                      ├──(reject)──> DRAFT
                                                                  │
                                                             (approve)
                                                                  ▼
  REVERSED <──(reverse_run)── POSTED <──(books_ack & treasury_ack)── LOCKED

```

* **Segregation of Duties (SoD) Gate:** `approved_by` MUST NOT equal `prepared_by` (configurable single-owner override mode for sole-director entities with audit log warning).

* **Pre-Lock Compliance Gate:** Blocks transition to `LOCKED` if any included worker lacks mandatory statutory identifiers (e.g., missing Superannuation fund USI/ABN or invalid bank BSB/account in AU; invalid NI category/tax code in UK; missing SSN/TIN for W-2 employee in US).

## 4. Integration Contracts (`Entry.Books` & `Entry.Treasury`)

### 4.1 General Ledger Mapping (`Entry.Books` Integration)

When a `PayRun` transitions to `LOCKED`, `Entry.Payroll` publishes an idempotent `PayrollJournalRequested` event (`idempotency_key = "payroll:{pay_run_id}:v{version}"`):

| Journal Line Role | Debit / Credit | Account Type | Notes | 
| ----- | ----- | ----- | ----- | 
| Gross Wages, Overtime, Allowances & Paid Leave Taken | **Debit** | Expense (`5xxx`) | Segmented by `cost_center_id`; paid annual/LSL taken debits the Leave Provision (`2xxx`) instead of direct wage expense if accrued. | 
| Employer Superannuation / Pension Expense | **Debit** | Expense (`5xxx`) | Employer statutory + matching contributions. | 
| Employer Payroll Taxes / NIC / FUTA / SUTA | **Debit** | Expense (`5xxx`) | Employer-borne statutory taxes. | 
| Leave Provision Accrual Expense (Net Movement) | **Debit / Credit** | Expense (`5xxx`) / Liability (`2xxx`) | Tracks net increase/decrease in Annual Leave & LSL obligations. | 
| Salaries & Wages Payable (Net Pay Clearing) | **Credit** | Liability (`2xxx`) | Cleared when `Entry.Treasury` settles the employee EFT/ACH batch. | 
| PAYG / PAYE / Federal & State Tax Withholding Payable | **Credit** | Liability (`2xxx`) | Cleared upon tax authority remittance. | 
| Superannuation / Pension Payable | **Credit** | Liability (`2xxx`) | Cleared upon SuperStream / pension provider settlement. | 
| Garnishments & Third-Party Deductions Payable | **Credit** | Liability (`2xxx`) | Cleared upon disbursement to child support / union / benefit payee. | 
| Accrued Employer Payroll Tax / Workers' Comp Payable | **Credit** | Liability (`2xxx`) | Cleared upon periodic state/federal return payment. | 

### 4.2 Cash Disbursement & Clearing (`Entry.Treasury` Integration)

* `Entry.Payroll` emits a `DisbursementBatchRequested` command containing:

  1. **Employee Net-Pay Batch** (settled on `payment_date`, e.g., Australian ABA / NPP batch, UK BACS / Faster Payments, US NACHA ACH).

  2. **Statutory & Third-Party Remittance Batches** (each tagged with its statutory due date—e.g., AU Payday Super within 7 business days of payday, US EFTPS semiweekly/monthly deposit schedule, UK HMRC PAYE/NIC by 22nd of the following tax month).

* `Entry.Treasury` executes the payment rail and emits `DisbursementSettled`, allowing `Entry.Payroll` to mark statutory obligations as `REMITTED` and close the reconciliation loop.

## 5. Pluggable Jurisdiction Rule Pack Interface

Every jurisdiction implements a versioned, date-effective `JurisdictionRulePack` interface:

```
export interface JurisdictionRulePack {
  readonly jurisdictionCode: 'AU' | 'UK' | 'US';
  readonly taxYear: string;               // e.g., '2026-27' (AU), '2026-27' (UK), '2026' (US)
  readonly effectiveFrom: ISODate;
  readonly effectiveTo: ISODate;

  validateWorkerProfile(worker: Worker, engagement: EmploymentEngagement): ValidationIssue[];
  interpretIndustrialInstrument(
    engagement: EmploymentEngagement,
    timeEvents: TimeEvent[]
  ): InterpretedEarningLine[];
  calculateWithholdings(
    ctx: CalculationContext,
    taxableGross: Money,
    preTaxDeductions: PayRunLine[]
  ): WithholdingLine[];
  calculateEmployerContributions(
    ctx: CalculationContext,
    earnings: PayRunLine[],
    ytdBalances: YtdAccumulator
  ): EmployerContributionLine[];
  calculateLeaveAccruals(
    engagement: EmploymentEngagement,
    workedHours: Hours,
    leaveTaken: LeaveEvent[]
  ): LeaveAccrualDelta[];
  buildStatutoryFilingPayload(
    payRun: PayRun,
    filingType: StatutoryFilingType
  ): StatutoryPayloadArtifact;
}

```

## 6. Detailed Jurisdiction Pack Specifications

### 6.1 Australia Pack (`AU_ATO_FWO` — 2026–27 ATO & Fair Work Rules)

Grounded in the *Australian Master Fair Work Guide*, *Australian Master Human Resources Guide*, *Australian Master Tax Guide (76th Ed)*, and 2026–27 ATO statutory rules (including Payday Super from 1 July 2026).

#### 6.1.1 Industrial Instrument & Modern Award Interpretation Engine (`Fair Work Act 2009`)

The Award Interpretation Engine evaluates raw `TimeEvent` records (clock-ins, breaks, rosters, higher-duties tags, location tags) through a 6-stage deterministic rule pipeline:

1. **Instrument Hierarchy Resolution:**

   * Resolves applicable terms in strict statutory order:

     1. **National Employment Standards (NES)** statutory floor (cannot be displaced).

     2. **Enterprise Agreement (EA)** (if approved and in operation; overrides Modern Award).

     3. **Modern Award** (identified via `MA000xxx` code, e.g., `MA000002` Clerks—Private Sector, `MA000004` General Retail Industry, `MA000009` Hospitality Industry) + classification level (`Level 1`–`Level 8`, adult/junior/apprentice/trainee age-and-competency rate tables).

     4. **Individual Flexibility Arrangement (IFA)** or **Annualised Wage Arrangement** (tracks hours worked against outer-limit thresholds and runs periodic reconciliation to prevent underpayment/BOOT breach).

     5. **Common Law Contract / High-Income Guarantee** (above statutory high-income threshold).

2. **Shift Segmentation & Minimum Engagement:**

   * Splits continuous shifts across midnight boundaries, public holiday calendars (by state/territory), and span-of-hours windows (e.g., ordinary span `07:00–19:00` Monday–Friday).

   * Pads short shifts to Award minimum engagement periods (e.g., 3 hours for casual retail/clerks; 2 hours for school students).

3. **Break Enforcement & Meal-Break Penalty Triggers:**

   * Validates unpaid meal breaks (e.g., 30–60 minutes after 5 hours continuous work) and paid rest pauses (10 minutes per 4 hours).

   * Automatically triggers a **Missed Meal Break Penalty Rate** (typically $1.5\times$ or $2.0\times$ ordinary rate until a meal break is taken) when a shift exceeds the maximum continuous work window without a logged break.

4. **Overtime Waterfall (Daily, Weekly & Span-of-Hours Triggers):**

   * Evaluates overtime triggers in priority order without double-counting:

     * Work outside ordinary span of hours.

     * Daily maximum hours exceeded (e.g., $> 7.6\text{h}$ or $> 8\text{h}$ depending on roster pattern).

     * Weekly/cycle ordinary hours exceeded (e.g., $> 38\text{h}$/week or $> 76\text{h}$/fortnight).

     * Part-time agreed hours exceeded without prior mutual variation.

   * Applies tiered overtime multipliers (typically **First 2 or 3 hours @** $1.5\times$, **Thereafter @** $2.0\times$, **Sunday OT @** $2.0\times$, **Public Holiday OT @** $2.5\times$).

5. **Penalty Rates & Casual Loading Interaction Rules:**

   * Applies evening, night, Saturday, Sunday, and Public Holiday penalty multipliers.

   * Enforces award-specific **Casual Loading Interaction** mode:

     * **Additive Mode** (e.g., Casual 25% + Sunday 50% = 175% of base rate, common in Retail/Hospitality).

     * **Compounding / All-Purpose Mode** (penalty multiplier applied to loaded casual rate).

     * **Substitution Mode** (overtime rate replaces casual loading where specified by the award).

6. **Allowance & Higher-Duties Evaluation:**

   * Triggers expense/wage allowances from shift attributes: **First Aid Allowance** (per shift/week), **Leading Hand / Supervisor Allowance** (tiered by headcount supervised), **Meal Allowance on Overtime** (when OT exceeds 1.5–2 hours without prior-day notice), **Motor Vehicle / Cents-per-km (`CD`)**, **Uniform / Laundry (`LD`)**, and **Higher Duties** (paying the higher classification rate for part-shift or full-shift above threshold).

##### Award Rule Definition Schema (`AwardRuleSet`)

```
{
  "awardCode": "MA000002",
  "awardName": "Clerks—Private Sector Award 2020",
  "effectiveFrom": "2026-07-01",
  "ordinaryWeeklyHours": 38.0,
  "casualLoadingPct": 0.25,
  "casualPenaltyInteraction": "ADDITIVE",
  "spanOfHours": {
    "MON_FRI": { "start": "07:00", "end": "19:00" },
    "SAT": { "start": "07:00", "end": "12:30" }
  },
  "overtimeTiers": [
    { "dayScope": "MON_SAT", "upToHours": 2.0, "multiplier": 1.50, "isOte": false },
    { "dayScope": "MON_SAT", "upToHours": null, "multiplier": 2.00, "isOte": false },
    { "dayScope": "SUN", "upToHours": null, "multiplier": 2.00, "isOte": false },
    { "dayScope": "PUBLIC_HOLIDAY", "upToHours": null, "multiplier": 2.50, "isOte": false }
  ],
  "penalties": [
    { "code": "PEN_SAT", "window": "SAT_ORDINARY", "multiplier": 1.25, "isOte": true },
    { "code": "PEN_SUN", "window": "SUN_ALL", "multiplier": 2.00, "isOte": true },
    { "code": "PEN_PH", "window": "PUBLIC_HOLIDAY", "multiplier": 2.50, "isOte": true }
  ],
  "allowances": [
    {
      "code": "ALL_OVERTIME_MEAL",
      "stpAllowanceType": "MD",
      "trigger": "UNNOTIFIED_OT_GT_1_5H",
      "rateMinorUnits": 1995,
      "taxable": false,
      "isOte": false
    },
    {
      "code": "ALL_FIRST_AID",
      "stpAllowanceType": "QN",
      "trigger": "SHIFT_FIRST_AID_OFFICER",
      "rateMinorUnits": 412,
      "taxable": true,
      "isOte": true
    }
  ]
}

```

#### 6.1.2 PAYG Withholding, Study Loans & Termination Tax (`TAA 1953` Sch 1)

* **ATO Coefficient Formulas (NAT 1004):**

  * Normalizes periodic earnings to a weekly equivalent $x = \lfloor \text{weekly\_gross} \rfloor + 0.99$, applies coefficient pairs $(a, b)$ based on TFN declaration scale (`Scale 1`: no tax-free threshold; `Scale 2`: tax-free threshold claimed; `Scale 3`: foreign resident; `Scale 4`: no TFN quoted—47% resident / 45% foreign resident after 28-day grace period; `Scale 5/6`: seniors/pensioners), adds `HELP`/`VSL`/`FS`/`SSL`/`AASL` study-loan component, adjusts for Medicare levy exemptions/variations, and scales back to fortnightly/monthly with whole-dollar rounding.

  * Supports **Working Holiday Maker (Schedule 15)** progressive rates (15% up to \$45,000 for registered WHM employers; foreign resident rates if unregistered) and **27-fortnight / 53-week** optional extra withholding.

* **Termination Lump Sums & ETPs:**

  * **Unused Annual Leave & Long Service Leave:** Separates pre-18 Aug 1978, 18 Aug 1978–17 Aug 1993, and post-17 Aug 1993 accruals, applying concessional 30% + Medicare levy cap for genuine redundancy / invalidity / early retirement vs. marginal rates for normal resignation (`Lump Sum A` vs. `Lump Sum B`).

  * **Genuine Redundancy Tax-Free Limit (`Lump Sum D`):** Calculates statutory base + service-year tax-free amount; excess flows into **Employment Termination Payment (ETP)** subject to the lower of the **ETP Cap** and **Whole-of-Income Cap** (code `O` vs. `R`).

#### 6.1.3 Superannuation Guarantee & Payday Super (`SGAA 1992` — Effective 1 July 2026)

* **12% SG on Qualifying Earnings (QE):** Computes 12.0% SG on Qualifying Earnings (OTE + commissions + salary-sacrificed super + extended contractor labour payments under s 12(3)), capped quarterly/per-payday at the Maximum Super Contribution Base.

* **Payday Super 7-Business-Day SLA Engine:**

  * Every `LOCKED` pay run creates a `SuperRemittanceObligation` with `due_date = addBusinessDays(payment_date, 7, stateHolidayCalendar)`.

  * Validates fund `USI`, `ABN`, and member number via SuperStream pre-validation; tracks `DISBURSED` $\rightarrow$ `RECEIVED_BY_FUND` timestamps and flags any late contribution for automated ATO Superannuation Guarantee Charge (SGC) statement preparation.

#### 6.1.4 STP Phase 2 JSON Payload Schema (ATO SBR / DSP Specification)

`Entry.Payroll` serializes each `LOCKED` pay run into an STP Phase 2 `Submit` (Pay Event) or `Update` payload conforming to ATO disaggregation rules:

```
{
  "$schema": "https://entry.internal/schemas/au/stp-phase2-pay-event-v1.json",
  "submissionMetadata": {
    "submissionId": "8f3c9b12-4a1d-4e92-9c10-771b2a9d0041",
    "eventType": "PAYEVNT",
    "payerAbn": "51824753556",
    "branchCode": "001",
    "bmsId": "ENTRY-PAYROLL-AU-001",
    "payrollId": "PR-2026-07-FN02",
    "paymentDate": "2026-07-24",
    "periodStartDate": "2026-07-06",
    "periodEndDate": "2026-07-19",
    "employeeCount": 42,
    "runDateTimeUtc": "2026-07-23T04:15:00Z",
    "declaration": {
      "declarantIdentifier": "jane.doe@acme.com.au",
      "declarationAccepted": true,
      "declarationDate": "2026-07-23"
    }
  },
  "payerTotals": {
    "totalGrossPayments": 168450.00,
    "totalPaygWithheld": 38920.00,
    "totalQualifyingEarnings": 154200.00,
    "totalSuperLiability": 18504.00
  },
  "employeePayEvents": [
    {
      "employeeId": "EMP-00104",
      "taxFileNumber": "123456782",
      "tfnExemptionCode": null,
      "familyName": "Nguyen",
      "givenName": "Minh",
      "dateOfBirth": "1991-04-18",
      "employmentBasisCode": "F",
      "taxTreatmentCode": "RTSXXX",
      "cessationDate": null,
      "cessationTypeCode": null,
      "incomeStreams": [
        {
          "incomeStreamTypeCode": "SAW",
          "countryCode": null,
          "ytdGross": 8240.00,
          "ytdPaygWithheld": 1894.00,
          "ytdExemptForeignIncome": 0.00,
          "paidLeave": [
            { "leaveTypeCode": "O", "ytdAmount": 620.00 }
          ],
          "allowances": [
            { "allowanceTypeCode": "QN", "otherAllowanceDescription": "First Aid", "ytdAmount": 41.20 }
          ],
          "ytdOvertime": 485.50,
          "ytdBonusesAndCommissions": 0.00,
          "ytdDirectorsFees": 0.00,
          "lumpSums": [],
          "etps": []
        }
      ],
      "salarySacrifice": [
        { "salarySacrificeTypeCode": "S", "ytdAmount": 400.00 }
      ],
      "superannuation": {
        "ytdQualifyingEarnings": 7754.50,
        "ytdSuperLiability": 930.54,
        "ytdResc": 400.00
      },
      "reportableFringeBenefits": {
        "rfbaExemptAmount": 0.00,
        "rfbaNonExemptAmount": 0.00
      }
    }
  ]
}

```

### 6.2 United Kingdom Pack (`UK_HMRC` — 2026–27 RTI, NIC & Auto-Enrolment)

#### 6.2.1 PAYE Income Tax Engine (Cumulative vs. Non-Cumulative `W1`/`M1`)

* **Tax Code Parser & Evaluator:**

  * Parses prefix (`S` = Scottish rates/bands; `C` = Welsh rates/bands; none = England/NI), numeric allowance (multiplied by 10 + £9 top-up), suffix (`L`, `M`, `N`, `T`), or special codes (`BR`, `D0`, `D1`, `D2`, `0T`, `NT`, `K` codes).

  * **Cumulative Calculation (Default):**
    

    $$
    \text{TaxablePay}_{\text{YTD}} = \max\left(0,\ \text{GrossTaxable}_{\text{YTD}} - \text{FreePay}_{\text{YTD}}\right)
    $$

    $$
    \text{TaxDue}_{\text{Period}} = \text{CalcAnnualBands}(\text{TaxablePay}_{\text{YTD}}, \text{periodNumber}) - \text{TaxPaid}_{\text{PriorYTD}}
    $$

  * **Non-Cumulative (`Week 1` / `Month 1`):** Treats the current period as Period 1 with zero prior YTD carry-forward.

  * **50% Overriding Regulatory Limit:** Ensures PAYE deducted in any single pay period never exceeds 50% of gross taxable pay (critical when applying `K` codes or large tax-code reductions).

* **Student & Postgraduate Loans:**

  * Evaluates `Plan 1`, `Plan 2`, `Plan 4` (Scotland), and `Plan 5` (9% above respective per-period thresholds) concurrently with `Postgraduate Loan (PGL)` (6% above PGL threshold), rounding each loan deduction **down** to the nearest whole pound (`£1`).

#### 6.2.2 Class 1 National Insurance & Directors' Annual Earnings Period

* **Standard Employees (Per-Period Non-Cumulative):**

  * Evaluates earnings against `LEL`, `PT`, `ST`, `UST` (under-21), `AUST` (apprentice under-25), `VUST` (veteran first 12 months), `FUST` (Freeport/Investment Zone), and `UEL` according to NI Category (`A`, `B`, `C`, `H`, `J`, `M`, `V`, `Z`).

* **Company Directors (`Annual Earnings Period`):**

  * Supports both:

    1. **Standard Annual Method:** Applies full annual NI thresholds from the start of directorship (pro-rated if appointed mid-tax-year).

    2. **Alternative Method:** Deducts per-period NICs throughout the year and automatically runs a **cumulative annual recalculation in Month 12** (or on directorship cessation) so final annual NICs match the Standard Annual Method to the penny.

* **Statutory Payments & EPS Recovery:**

  * Computes **SSP** (from qualifying day 4, checking Average Weekly Earnings $\ge$ LEL), **SMP/SAP/SPP/ShPP/SPBP** (first 6 weeks at 90% AWE, remaining weeks at lower of statutory flat rate or 90% AWE), and calculates **92% recovery** (or **100% + Small Employers' Relief compensation** where prior-year Class 1 NICs $\le £45,000$).

#### 6.2.3 Workplace Pension Auto-Enrolment State Machine (`Pensions Act 2008`)

* Evaluates every worker on each pay reference period (`PRP`) against age (16–74) and earnings triggers (`Lower Qualifying Limit`, `Auto-Enrolment Trigger`, `Upper Qualifying Limit`):

  * `ELIGIBLE_JOBHOLDER` (age 22 to State Pension Age, earnings $>$ AE trigger) $\rightarrow$ auto-enrols unless postponed (up to 3 months) or opted out.

  * `NON_ELIGIBLE_JOBHOLDER` $\rightarrow$ tracks opt-in right with mandatory employer contribution.

  * `ENTITLED_WORKER` $\rightarrow$ tracks right to join without mandatory employer contribution.

* Supports **Net Pay Arrangement** (deducted from gross before PAYE tax) and **Relief at Source** (deducted from net pay at 80% so the pension provider claims 20% basic-rate tax relief from HMRC).

#### 6.2.4 HMRC RTI Full Payment Submission (FPS) XML Schema

```
<?xml version="1.0" encoding="UTF-8"?>
<IRenvelope xmlns="http://www.govtalk.gov.uk/taxation/PAYE/RTI/FullPaymentSubmission/26-27/1">
  <IRheader>
    <Keys>
      <Key Type="TaxOfficeNumber">120</Key>
      <Key Type="TaxOfficeReference">AB45678</Key>
    </Keys>
    <PeriodEnd>2027-04-05</PeriodEnd>
    <Sender>Employer</Sender>
  </IRheader>
  <FullPaymentSubmission>
    <EmpRefs>
      <OfficeNo>120</OfficeNo>
      <PayeRef>AB45678</PayeRef>
      <AORef>120PA00123456</AORef>
    </EmpRefs>
    <Employee>
      <EmployeeDetails>
        <NINO>QQ123456C</NINO>
        <Name>
          <Ttl>Ms</Ttl>
          <Fore>Claire</Fore>
          <Sur>Bennett</Sur>
        </Name>
        <BirthDate>1988-09-12</BirthDate>
        <Gender>F</Gender>
      </EmployeeDetails>
      <Employment>
        <PayId>EMP-UK-019</PayId>
        <FiguresToDate>
          <TaxablePay>14250.00</TaxablePay>
          <TotalTax>1845.20</TotalTax>
          <StudentLoansTD>312.00</StudentLoansTD>
        </FiguresToDate>
        <Payment>
          <PayFreq>M1</PayFreq>
          <PmtDate>2026-07-31</PmtDate>
          <MonthNo>4</MonthNo>
          <PeriodsCovered>1</PeriodsCovered>
          <HoursWorked>C</HoursWorked>
          <TaxCode>1257L</TaxCode>
          <TaxablePay>3562.50</TaxablePay>
          <PayAfterStatDedns>3298.15</PayAfterStatDedns>
          <StudentLoanRecovered>
            <PlanType>02</PlanType>
            <Amount>78.00</Amount>
          </StudentLoanRecovered>
          <TaxDeductedOrRefunded>461.30</TaxDeductedOrRefunded>
        </Payment>
        <NIlettersAndValues>
          <NIletter>A</NIletter>
          <GrossEarningsForNICsInPd>3562.50</GrossEarningsForNICsInPd>
          <GrossEarningsForNICsYTD>14250.00</GrossEarningsForNICsYTD>
          <AtLELYTD>2168.00</AtLELYTD>
          <LELtoPTYTD>2024.00</LELtoPTYTD>
          <PTtoUELYTD>10058.00</PTtoUELYTD>
          <TotalEmpNICInPd>347.25</TotalEmpNICInPd>
          <TotalEmpNICYTD>1389.00</TotalEmpNICYTD>
          <EmpeeContribnsInPd>201.16</EmpeeContribnsInPd>
          <EmpeeContribnsYTD>804.64</EmpeeContribnsYTD>
        </NIlettersAndValues>
      </Employment>
    </Employee>
  </FullPaymentSubmission>
</IRenvelope>

```

### 6.3 United States Pack (`US_IRS_FLSA` — 2026 Federal, State & Local Rules)

#### 6.3.1 FLSA Regular Rate of Pay & Multi-State Overtime Engine

* **Weighted Regular Rate Calculation (29 CFR § 778.115 & § 778.209):**

  * When a non-exempt employee works at two or more hourly rates or receives a non-discretionary production/attendance bonus or shift differential during a workweek:
    

    $$
    \text{RegularRate} = \frac{\sum (\text{Hours}_i \times \text{Rate}_i) + \text{NonDiscretionaryBonus} + \text{ShiftDifferentials}}{\text{TotalHoursWorked}}
    $$

    $$
    \text{OvertimePremium} = 0.5 \times \text{RegularRate} \times \text{OvertimeHours}
    $$

  * Allocates retroactive multi-week non-discretionary bonuses across the workweeks in the bonus period to recompute true overtime premiums.

* **State-Specific Daily & Weekly Overtime Rules:**

  * Pluggable state overtime profiles: e.g., **California** ($1.5\times$ over 8h/day, over 40h/week, and first 8h on 7th consecutive workday; $2.0\times$ over 12h/day and over 8h on 7th consecutive workday), **Colorado** ($1.5\times$ over 12h/day or 40h/week), **Nevada** ($1.5\times$ over 8h/day if earning $< 1.5\times$ state minimum wage).

#### 6.3.2 IRS Publication 15-T Withholding & Multi-Jurisdiction Tax Engine

* **Form W-4 (2020+ Design) Percentage Method:**

  1. Compute `AdjustedAnnualWage` = $(\text{PeriodTaxableWage} \times \text{PayPeriods}) + \text{Step4a\_OtherIncome} - \text{Step4b\_Deductions} - \text{StandardDeductionAdjustment}$ (based on Filing Status `Single/MFS`, `MFJ`, `HoH` and `Step2` higher-withholding checkbox).

  2. Apply IRS Pub 15-T progressive tax brackets to derive tentative annual tax.

  3. Divide by `PayPeriods`, subtract $(\text{Step3\_DependentCredits} / \text{PayPeriods})$ (floored at $\$0$), and add `Step4c_ExtraWithholding`.

  4. Apply Nonresident Alien (NRA) phantom wage add-back per Pub 15-T when `residency_status = NRA`.

* **Supplemental Wage Withholding:**

  * Supports **Optional Flat Rate (22%)** when regular wages had tax withheld in the current or preceding calendar year, **Mandatory 37%** on cumulative supplemental wages exceeding $\$1,000,000$ in the calendar year, and **Aggregate Method** when regular wages had no tax withheld.

* **Multi-State & Local Sourcing:**

  * Splits workweek earnings by physical work location (`work_state_code`, `locality_code`), applies state **Reciprocity Agreements** (e.g., PA/NJ, MD/VA/DC, IL/WI) so resident-state tax is withheld instead of work-state tax where a valid certificate is on file, and evaluates local municipal/school-district/LST taxes (e.g., NYC, Yonkers, Ohio RITA/CCA, Pennsylvania Act 32 EIT/LST).

#### 6.3.3 FICA Cap Crossover, Section 125 & CCPA Garnishment Waterfall

* **Mid-Period Social Security Cap Crossover:**

  * Tracks cumulative OASDI taxable wages per EIN; when an employee crosses the annual cap ($\$184,500$ in 2026) mid-pay-period, only the portion up to the cap is taxed at 6.2%, while 100% of Medicare wages remain subject to 1.45% (and 2.35% employee rate above $\$200,000$ YTD).

* **Taxability Matrix (`FIT`, `FICA`, `FUTA`):**

| Element / Benefit | Federal Income Tax (FIT) | Social Security & Medicare (FICA) | FUTA | 
| ----- | ----- | ----- | ----- | 
| Regular / Overtime / Bonus Wages | Taxable | Taxable | Taxable | 
| Section 125 Medical / Dental / Vision / FSA / HSA | **Exempt** | **Exempt** | **Exempt** | 
| Traditional 401(k) / 403(b) Elective Deferral | **Exempt** | **Taxable** | **Taxable** | 
| Roth 401(k) Elective Deferral | Taxable | Taxable | Taxable | 
| Group-Term Life Insurance ($> \$50,000$ Table I) | **Imputed (Taxable)** | **Imputed (Taxable)** | **Exempt** | 
| Qualified Moving Expense (Non-Military) | Taxable | Taxable | Taxable | 

* **Garnishment Priority & CCPA Disposable Earnings Waterfall:**

  1. Compute **Disposable Earnings** = $\text{GrossPay} - (\text{FIT} + \text{FICA} + \text{SIT} + \text{LocalTax} + \text{MandatoryStateDisability})$.

  2. Enforce priority sequence:

     * **Rank 1 — Child Support / Spousal Support (IWO):** Capped at **50%** (if supporting another spouse/child) or **60%** (if not), plus **+5%** (to 55%/65%) if arrears exceed 12 weeks.

     * **Rank 2 — IRS Federal Tax Levy (Form 668-W):** Deducts all non-exempt pay above the IRS **Publication 1494** exempt-amount table (based on filing status and number of dependents).

     * **Rank 3 — Administrative Wage Garnishment / Federal Student Loan:** Capped at **15%** of disposable earnings (and aggregate 25% CCPA ceiling across non-support orders).

     * **Rank 4 — Ordinary Creditor Garnishment:** Capped at $\min(25\% \times \text{DisposableEarnings},\ \text{DisposableEarnings} - 30 \times \text{FederalMinimumWage})$ (or stricter state floor, e.g., CA/NY).

#### 6.3.4 IRS Quarterly Form 941 & Annual Form W-2 JSON Payload Schema

```
{
  "$schema": "https://entry.internal/schemas/us/irs-941-w2-bundle-v1.json",
  "employer": {
    "ein": "94-3829104",
    "legalName": "Acme Logistics Corp",
    "depositSchedule": "SEMIWEEKLY",
    "quarter": "2026-Q3"
  },
  "form941Summary": {
    "line1_employeeCount": 118,
    "line2_wagesTipsOtherComp": 2418500.00,
    "line3_federalIncomeTaxWithheld": 412340.50,
    "line5a_taxableSocialSecurityWages": 2290000.00,
    "line5a_col2_socialSecurityTax": 283960.00,
    "line5c_taxableMedicareWages": 2365000.00,
    "line5c_col2_medicareTax": 68585.00,
    "line5d_taxableWagesSubjectToAddlMedicare": 145000.00,
    "line5d_col2_addlMedicareTax": 1305.00,
    "line6_totalTaxesBeforeAdjustments": 766190.50,
    "line12_totalTaxesAfterAdjustments": 766190.50,
    "line13_totalQuarterDeposits": 766190.50,
    "line14_balanceDue": 0.00
  },
  "w2EmployeeRecords": [
    {
      "employeeId": "EMP-US-044",
      "ssn": "900-45-6789",
      "firstName": "Marcus",
      "lastName": "Vance",
      "box1_wagesTipsOtherComp": 198400.00,
      "box2_federalIncomeTaxWithheld": 38910.00,
      "box3_socialSecurityWages": 184500.00,
      "box4_socialSecurityTaxWithheld": 11439.00,
      "box5_medicareWagesAndTips": 216400.00,
      "box6_medicareTaxWithheld": 3285.40,
      "box10_dependentCareBenefits": 5000.00,
      "box12_codes": [
        { "code": "D", "amount": 18000.00 },
        { "code": "DD", "amount": 14250.00 },
        { "code": "W", "amount": 4300.00 }
      ],
      "box13_flags": {
        "statutoryEmployee": false,
        "retirementPlan": true,
        "thirdPartySickPay": false
      },
      "stateLocalLines": [
        {
          "box15_state": "CA",
          "box15_employerStateId": "801-4429-1",
          "box16_stateWages": 198400.00,
          "box17_stateIncomeTax": 14820.00,
          "box18_localWages": 198400.00,
          "box19_localIncomeTax": 2380.80,
          "box20_localityName": "CA-SDI"
        }
      ]
    }
  ]
}

```

## 7. Audit Controls, Security & Acceptance Gates

### 7.1 Mandatory Controls (Bragg, *Payroll Management* Ch. 1, 13, 15)

* **PII & Tax ID Encryption:** TFN, SSN, NI Number, and bank account details are encrypted at rest with field-level KMS keys, masked in standard UI/API responses (`***-***-789`), and logged on every read/write access.

* **Ghost-Employee & Terminated-Worker Prevention:** Pay runs automatically exclude engagements where `termination_date < period_start` (unless `run_type = TERMINATION` or `ADJUSTMENT`), and require active linkage to a verified `Worker` identity.

* **Variance Anomaly Detection:** Before transitioning `CALCULATED` $\rightarrow$ `PENDING_APPROVAL`, the engine flags variance warnings (e.g., net pay $> \pm 25\%$ vs. trailing 3-run average, hours $> 60$/week, duplicate bank account shared across distinct workers).

* **Year-End & Period Roll-Forward Checklist:** Automated pre-close verification reconciling cumulative `PayRunLine` totals against `Entry.Books` payroll clearing accounts and `Entry.Treasury` settled disbursements prior to STP Finalisation / P60 / W-2 issuance.

### 7.2 Module Acceptance Gates

1. **Ledger Conservation Gate:** Every locked pay run emits a balanced `PayrollJournalRequested` payload ($\sum \text{Debits} == \sum \text{Credits}$), and cumulative clearing liabilities reconcile to zero once `Entry.Treasury` settles all employee and statutory remittance batches.

2. **Idempotency & Replay Determinism Gate:** Re-running a pay calculation against an immutable `rule_pack_version` and identical input snapshot produces bit-identical minor-unit amounts.

3. **Cross-Jurisdiction Isolation Gate:** Adding or updating tax/super/NIC/FICA tables in `AU_ATO_FWO`, `UK_HMRC`, or `US_IRS_FLSA` requires zero schema or state-machine changes to the universal core engine.

4. **Statutory Golden-Fixture Gate:** Each jurisdiction pack passes golden test suites covering edge cases:

   * **Australia:** 27-fortnight year, HELP + tax-free threshold, Modern Award overtime/break/casual-loading interactions, Payday Super 7-business-day SLA tracking, ETP/unused leave termination, and STP Phase 2 disaggregation.

   * **United Kingdom:** Cumulative vs. `W1`/`M1` tax codes, 50% `K`-code cap, director annual NICs (Standard vs. Alternative Month 12 reconciliation), Auto-Enrolment postponement, and SMP recovery on EPS.

   * **United States:** Weighted FLSA regular rate with multi-rate + non-discretionary bonus, CA daily/7th-day overtime, Social Security wage-cap crossover mid-pay-period, \$200k Additional Medicare threshold, supplemental flat-rate tax, and multi-garnishment CCPA priority waterfall.