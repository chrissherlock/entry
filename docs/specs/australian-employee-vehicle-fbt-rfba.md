# Australian Employee-Vehicle Tax, FBT and RFBA Specification

> **Status:** Proposed domain specification — statutory rules must be maintained from current ATO authority
> **Owner:** Entry.Pay / Entry.Lease / Entry.Books, with Entry.Tax reporting integration
> **Related:** [Leasing Domain Model](leasing-domain-model.md), [Entry.Lease module specification](modules/entry-lease.md), #512
> **Scope:** Australian employee car benefits arising from employer-provided and novated vehicle arrangements

This document specifies the information Entry must capture and the calculation/reporting boundaries for Australian vehicle FBT. It is not a substitute for the FBTAA 1986, ATO public rulings, a tax agent's advice or a case-specific legal assessment. Rules are effective-dated and source-versioned. ATO guidance and enacted law take precedence over examples in this document.

## 1. Core design principles

1. **FBT is not lease accounting.** A `CONDUIT_PAYROLL_ONLY` arrangement can still create employer FBT and RFBA obligations. Conversely, an employer-lessee accounting classification does not, by itself, settle the FBT valuation method.
2. **Actual FBT and RFBA are separate outputs.** An exempt benefit may have no employer FBT liability but still have a notional taxable value for RFBA.
3. **Taxable value, grossed-up value, FBT payable and RFBA are distinct amounts.** Do not store them in one generic "FBT amount".
4. **Tax rules are versioned by effective date and FBT year.** Do not hardcode current rates or assume proposed law is enacted.
5. **Evidence is part of the calculation.** Preserve vehicle eligibility, usage, logbook, odometer, cost, recipient contribution, invoice and election evidence.
6. **Payroll instructions are not payroll results.** Only actual deductions/contributions with qualifying date and evidence count in an assessment.
7. **RFBA is not a GL journal.** It is employee reporting data; employer FBT liability is a separate Books accounting outcome.
8. **Do not invent missing evidence or force a result.** Missing or contradictory evidence produces an exception or blocked finalisation, not a fabricated logbook, recipient payment or tax adjustment.

## 2. FBT and reporting periods

- FBT year: 1 April through 31 March.
- Income year for the corresponding employee income statement/STP reporting: 1 July through 30 June.
- An FBT assessment must identify its FBT year and the corresponding income-year reporting destination separately.
- A benefit provided in an FBT year is associated with the corresponding income year for RFBA reporting, even if the employee leaves before the income-year end. Employment end date does not erase an accrued reporting obligation.
- Preserve date of availability/private use, benefit provision date, payroll pay date, contribution receipt date, invoice date, accounting effective date and payment date separately where relevant.

## 3. Vehicle and benefit eligibility evidence

A vehicle FBT profile is evidence about a specific vehicle and benefit period, not a single manually maintained exemption boolean.

Capture, as applicable:
- vehicle identity, make/model, registration and propulsion type;
- car classification for FBT purposes;
- first-held date and first-used date (not collapsed into one date);
- provider/holder and relevant associate relationships;
- employee and associate recipients and private-use availability periods;
- cost/leased-car value inputs and included/excluded components;
- LCT facts, including whether LCT has ever been payable where relevant;
- PHEV status and any grandfathering facts;
- salary packaging and novation documents;
- pooled/shared vehicle facts and evidence;
- home charging, commercial charging and associated expense facts.

### 3.1 Eligible electric cars

The exemption must be assessed against the law applicable to the benefit and the vehicle facts. The ATO's current guidance requires, among other things, a qualifying zero/low-emissions car, first held and used on or after 1 July 2022, use by a current employee or associate, and no LCT ever payable on importation or sale.

Do not infer exemption solely from `BEV`, `FCEV` or another propulsion label. Record each criterion, its evidence and the rule version. A PHEV is not generally eligible for new benefits from 1 April 2025; any grandfathered treatment requires separate evidence and reassessment when the relevant commitment/employer/lease facts change.

The electric-car exemption can apply to benefits provided under salary packaging. The private-use car benefit and qualifying associated car expenses may be exempt from FBT while the car benefit remains reportable for RFBA purposes. Associated car expense benefits are not automatically included in the car benefit's RFBA calculation. A home charging station/wallbox is a separate benefit and is not automatically an exempt associated car expense.

For the EV home-charging shortcut, apply the applicable cents-per-kilometre rate only to kilometres attributable to home charging, not automatically to all annual vehicle kilometres. Where home and commercial charging are mixed, retain evidence of the home-charging proportion; do not use the shortcut to estimate commercial charging costs unless the charging split can be accurately determined. Actual electricity costs may be used where the relevant evidence and method permit. The choice of shortcut or actual-cost method is made per vehicle for the relevant year and must be retained with the calculation.

A pooled/shared-car exclusion must be applied only where the specific statutory/ATO conditions for that exclusion are met. Do not exclude all vehicles merely because an operator labels them "pool" or "shared".

## 4. Versioned statutory parameter catalogue

Store effective-dated parameter sets, with source URL, publication/retrieval date, authority type, effective interval, reviewer and supersession history.

At minimum, version:
- FBT rate;
- Type 1 and Type 2 gross-up rates;
- RFBA threshold and gross-up rule;
- statutory formula percentage and any transitional rates;
- LCT thresholds and relevant vehicle limits;
- EV exemption criteria and PHEV transitional/grandfathering rules;
- EV home-charging PCG rate and methodology;
- any other statutory rates, caps or thresholds used by the calculation.

### 4.1 Verified current parameter example

For the FBT year ending 31 March 2027, ATO guidance currently states:
- FBT rate: 47%;
- Type 1 gross-up: 2.0802 where the benefit provider is entitled to a GST credit in respect of provision of the benefit;
- Type 2 gross-up: 1.8868 where the provider is not entitled to claim the relevant GST credit;
- RFBA threshold: combined taxable value of relevant reportable fringe benefits must exceed $2,000;
- RFBA uses the lower Type 2 gross-up rate regardless of whether Type 1 is used for FBT;
- EV home-charging rate: 5.47 cents/km for the FBT year beginning 1 April 2026. The 4.20-cent rate applies to earlier specified years.
- LCT thresholds for the 2026–27 financial year: $91,661 for fuel-efficient vehicles and $80,809 for other vehicles. These thresholds are relevant to the relevant importation/supply/sale facts and must be looked up for the actual transaction date; they are not a substitute for the vehicle's historical LCT evidence when assessing the electric-car exemption.

These are examples of versioned data, not constants to embed in application code. Type 1 is not the default for every vehicle: entitlement to a GST credit is a fact to be assessed for the relevant benefit.

## 5. Car fringe benefit valuation

The engine must support both statutory formula and operating cost methods. It must preserve gross taxable value before employee contributions, recipient contributions, final taxable value and the method used.

### 5.1 Statutory formula method

The general calculation is based on:
- the applicable base value / leased-car value;
- the statutory percentage;
- days the car was used or available for private use during the FBT year;
- days in the FBT year;
- eligible employee/recipient contributions.

Conceptually:

`gross statutory value = base value × statutory percentage × private-use availability days ÷ days in FBT year`

`taxable value = max(0, gross statutory value − eligible recipient contributions)`

The base value must be constructed under the statutory definition for the relevant ownership/lease facts. It is not necessarily the deed's financed amount, the employee's salary package value or a residual value. Record the included/excluded cost components and provenance.

Do not apply an arbitrary day count based solely on deed start/end dates if the statutory "used or available for private use" period differs.

### 5.2 Operating cost method

The calculation requires:
1. operating costs within the statutory definition and the period the car was held to provide the benefit;
2. the business/private-use apportionment that the available evidence supports;
3. eligible recipient payments/contributions made in relation to that benefit and period;
4. any applicable statutory adjustments and supporting evidence.

A logbook is the normal evidence for a business-use reduction, but absence of a logbook does not invariably make the operating-cost method unavailable. The ATO's employer guide describes use of the operating-cost method without a logbook under FBTAA s 10(2), but no reduction is then available for business journeys: the calculation must treat the operating costs as wholly private. The method/election and any comparison with the statutory formula must still be handled under the applicable rules. Do not silently substitute a guessed business-use percentage.

Conceptually:

`gross operating-cost value = eligible operating costs × private-use percentage`

`taxable value = max(0, gross operating-cost value − eligible recipient payments)`

For a novated lease where the employer is regarded as lessee, ATO guidance says lease repayments are included in operating costs; deemed depreciation and deemed interest are not included on that basis. A hire-purchase arrangement may be treated differently because the employer is regarded as owner. The legal/FBT holding facts must therefore be captured; do not select cost categories from the commercial label alone.

The operating-cost calculation must not assume every invoice component is an eligible operating cost. Each cost item needs:
- category and statutory treatment;
- gross amount and GST component;
- incurred date and period;
- who incurred/paid it;
- supplier/document evidence;
- whether it is within the relevant holding period;
- whether it is excluded, reimbursed, recipient-paid or otherwise adjusted.

Do not double count an employee-paid expense as both an employer operating cost and a recipient contribution unless the applicable rule and facts specifically require both treatments. The tax rule for each payment category must define this explicitly.

### 5.3 Logbook and odometer evidence

Support:
- a continuous, representative logbook period of at least 12 weeks where required;
- journey-level records with date, purpose, destination, start/end odometer and distance;
- opening and closing odometer for the logbook period;
- total distance and business-use calculation;
- annual opening/closing odometer records in subsequent years when relying on an existing valid logbook;
- logbook validity period (generally up to five years) and invalidation where usage circumstances change so it is no longer representative;
- evidence retention and reviewer/employee declaration.

A single stored `business_use_ratio` without journey evidence is not adequate substantiation. The annual FBT assessment must identify which logbook and odometer readings support it.

If the logbook or annual odometer evidence is missing or invalid, do not apply a business-use reduction unsupported by records. Where the employer elects to use the operating-cost method without a valid logbook, calculate without a business-use reduction (100% private use) if that treatment is available under the current ATO rules; otherwise use the statutory-formula fallback or block for review. A missing annual odometer reading may also prevent reliance on a prior logbook percentage. Never fabricate odometer readings or treat a logbook as valid merely because its five-year date window has not expired.

### 5.4 Method election and comparison

The operating cost method requires an election for the relevant FBT year and vehicle, and the necessary records. The statutory formula method is the default unless the employer elects the operating cost method.

The system may calculate both methods to support the employer's decision. It must not silently elect or change the method based only on a lower computed result. Preserve:
- the election and date;
- vehicle and FBT year;
- method initially elected;
- calculation under each method where supported;
- final method used and rationale;
- any valid decision to set aside the operating-cost election and rely on the lower statutory-formula result;
- approver and evidence.

## 6. ECM and recipient contributions

"ECM" is a common operational label, not a complete tax classification. Keep at least these cashflows distinct:

- **Pre-tax salary sacrifice:** an employee's agreed reduction in future salary/wages in exchange for benefits. It is not, merely because it is allocated to a vehicle packaging pool, an after-tax recipient contribution that reduces the car fringe benefit's taxable value under ECM.
- **Post-tax recipient contribution / ECM:** an actual employee payment towards the particular car fringe benefit. ATO guidance generally requires the contribution to be made from after-tax income. The GST-inclusive amount reduces taxable value where the contribution is legally attributable to that benefit; GST treatment must be assessed separately.
- **Employee-paid third-party operating cost:** may qualify as a recipient payment for a car benefit in the circumstances allowed by the FBT rules, but is not automatically a payment to the employer and must not be duplicated as an employer-incurred cost and recipient contribution.
- **Unspent packaging-pool cash:** a pool/clearing balance, not automatically salary, a recipient contribution, a refund entitlement or an employee receivable. Its treatment depends on the benefit supplied, legal arrangement and actual settlement.

An excess recipient contribution for one benefit cannot be used to reduce the taxable value of another benefit. ATO guidance allows an excess contribution to be refunded or, by agreement, deferred to the following FBT year and applied to the same benefit. Preserve that decision and its evidence; do not silently carry it across benefits or years.

Record contribution facts with:
- agreement/deed and employee;
- contribution type and purpose;
- pre-tax or post-tax payroll treatment;
- amount and currency;
- pay-run ID and actual pay date, or direct receipt/payment reference;
- GST-inclusive amount and GST treatment where relevant;
- whether it qualifies as a recipient contribution for the particular benefit/method;
- period to which it relates and date received;
- supporting declaration/invoice/receipt;
- reversal/correction linkage.

A scheduled or forecast payroll deduction is not a contribution. A pay-period end date is not the same as the pay date. A direct EFT is not automatically a valid ECM contribution merely because it is deposited into the employer's bank account.

Do not hard-code a universal 31 March receipt cutoff without checking the legal basis for the particular recipient payment. ATO Class Ruling CR 2024/59 accepts, for the specific scheme described in that ruling, certain after-tax recipient payments made after 31 March but before the FBT return is lodged where the employee's intention and obligation to make the payments existed when the car benefit was provided. That private ruling is not a blanket safe harbour for all employers or deeds. The assessment must retain the original agreement/intention evidence, actual payment date, return-lodgment date, applicable authority and reviewer approval before including a post-year-end payment.

For the statutory formula method, use the legally relevant recipient contribution amount and timing. For the operating-cost method, apply the method-specific recipient payment rules. Do not assume the GST-exclusive 10/11 amount credited to a packaging pool is the correct amount for FBT valuation; retain the actual GST-inclusive contribution and its substantiation separately.

## 7. Actual FBT liability versus notional RFBA

The assessment must produce distinct results.

### 7.1 Actual taxable value and employer FBT

For a non-exempt car benefit, calculate actual taxable value using the valid valuation method and eligible recipient contributions.

Employer FBT is calculated using the applicable gross-up type and FBT rate, plus relevant employer-specific concessions/rebates and adjustments. The gross-up type depends on GST-credit entitlement for the provision of the benefit; it is not chosen from the vehicle's propulsion type. A vehicle-level estimate is not the employer's final FBT liability: the employer return aggregates the employer's Type 1 and Type 2 benefit values across all relevant employees/benefit categories before applying the statutory FBT calculation and any concessions.

An eligible EV exemption may reduce actual employer FBT to zero, but it does not necessarily eliminate the RFBA calculation.

### 7.2 Notional taxable value for exempt EVs

For an eligible exempt electric-car benefit, calculate the notional taxable value as if the exemption did not apply, using the relevant car valuation method and facts. The exemption is disregarded for this RFBA calculation.

The notional taxable value of the car benefit is reportable subject to the employee-level threshold. Do not add qualifying associated car-expense benefits (for example, exempt registration, insurance, repairs/maintenance or electricity benefits) to the EV car benefit's RFBA value where ATO rules exclude them. A home charging station is a separate benefit and requires its own classification.

The assessment therefore needs separate fields for:
- actual taxable value;
- notional taxable value;
- actual employer FBT liability;
- reportable taxable value before gross-up;
- employee-level RFBA result.

For a non-exempt benefit, the notional amount may equal actual taxable value, but retain the distinction in the model so exemptions and reporting rules are explicit.

### 7.3 Employee-level aggregation

The $2,000 threshold is tested against the employee's combined taxable value of relevant reportable fringe benefits for the FBT year, not per vehicle or per agreement.

Aggregate eligible reportable taxable values across:
- all relevant vehicles;
- other reportable benefit categories integrated into the employee's FBT reporting;
- benefits provided to the employee's associates where required;
- the employee's attributable share of shared benefits.

If the aggregate exceeds $2,000, calculate RFBA using the Type 2 gross-up rate, regardless of the gross-up type used for employer FBT. If the aggregate does not exceed the threshold, no RFBA is reported for that aggregate.

Pooled/shared-car exclusions apply only when the relevant statutory/ATO definition and evidence are met. Do not use a blanket exclusion flag to bypass employee-level aggregation.

### 7.4 Reporting snapshot

RFBA is an employee reporting output, not a journal. Persist a finalised snapshot with:
- employee and income-year destination;
- source FBT year;
- included benefit assessments and exclusions;
- aggregate reportable taxable value;
- threshold result;
- Type 2 rate/version;
- grossed-up RFBA;
- STP/reporting status and correction history.

The snapshot must be reproducible and correctable through a versioned adjustment process. Do not rewrite a lodged snapshot in place.

## 8. FBT accounting and Books boundary

Entry.Lease/Pay/Tax may supply approved tax facts and calculations. Entry.Books owns the journal and posting controls.

- RFBA never creates a GL journal by itself.
- Employer FBT expense/liability is recognised through a Books-owned posting contract at the reporting-entity scope. The applicable accounting policy may require periodic estimates/accruals before the FBT return is lodged; the posting contract must distinguish an approved estimate/provision, year-end true-up, assessed return liability, payment and later amendment.
- The calculation for the employer's FBT liability aggregates the employer's Type 1 and Type 2 benefit values across relevant employees and benefit categories, applies the correct gross-up and statutory rate, and considers employer-specific concessions/rebates and adjustments. Do not calculate final employer FBT by independently grossing up each vehicle assessment and summing those amounts.
- Do not post an FBT accrual simply because an individual vehicle assessment exists; aggregate and account for the employer's liability at the proper legal entity and reporting scope.
- Account roles are resolved from Books configuration. No fixed chart codes or per-deed GL accounts.
- Employee recovery of FBT is a separate transaction. It requires a valid legal/deed basis, actual deduction/receipt and appropriate GST/payroll treatment. Do not automatically credit FBT expense merely because a deed permits recovery.
- Posting contracts must define tax period, effective date, calculation snapshot, liability account role, expense/recovery roles, idempotency and reversal/correction.
- Do not use a generic two-line posting fallback where the tax treatment or recipient contribution requires a more specific calculation.

## 9. 1 March ECM shortfall forecast

The 1 March control is a forecast and exception report, not a statutory election, payroll instruction or journal generator.

For each relevant agreement/vehicle:
1. Determine the valid valuation method/election and projected full-year gross taxable value using current evidence.
2. Include only actual qualifying recipient contributions already made by the cutoff date.
3. Show scheduled future payroll contributions separately as forecast inputs; do not treat them as received.
4. Project future contributions only where an identified pay run, employee eligibility and expected payment date support the forecast.
5. Calculate projected taxable-value shortfall and indicative FBT exposure using the applicable gross-up classification and rate.
6. Show remaining eligible pay dates before 31 March and the indicative additional per-run contribution if payroll can lawfully and practically collect it.
7. Distinguish no-pay-run, leave-without-pay, terminated, disputed, invalid-logbook, missing-invoice and exemption-review cases.
8. Present a review/approval action; do not create payroll deductions, direct debits, employee receivables or Books journals automatically.

The report must:
- count distinct future payroll runs, not deduction rows;
- use the actual pay date for FBT-year inclusion;
- avoid linear annualisation of operating costs where known commitments or seasonal costs make it unreliable;
- state forecast assumptions and confidence;
- avoid presenting an "avoidable FBT liability" as guaranteed savings;
- allow payroll/tax staff to accept, amend or reject the recommendation with an audit reason.

A direct employee payment may be considered only if it is legally and tax-qualifying as a recipient contribution and is actually received by the relevant cutoff. It is not a default substitute for a missing payroll run.

## 10. Required conceptual data model

These are logical entities and required information, not a mandate to create tables with these exact names.

| Entity | Required content |
|---|---|
| FBT rule set | FBT year, effective interval, rates, thresholds, statutory percentages, EV/home-charging rules, source authority, version and approval |
| Vehicle FBT profile | Vehicle facts, holder/provider, recipients, base/leased-car value components, propulsion, LCT and exemption evidence |
| Benefit period | Employee, vehicle, provider, availability/private-use days and FBT-year scope |
| Valuation election | Vehicle, FBT year, method elected, election date, approver, evidence and later valid change |
| Logbook | Continuous period, trips, opening/closing odometer, business-use percentage, validity and supporting declarations |
| Annual odometer record | Vehicle, FBT year, opening/closing readings and source |
| Operating-cost item | Category, amount, GST, incurred date, payer, holding-period inclusion, document and recipient-payment treatment |
| Recipient contribution | Actual amount/date, payroll run or receipt, GST basis, benefit attribution and qualification |
| FBT assessment | Immutable calculation snapshot, method/rule versions, gross/actual/notional values, contributions, FBT and RFBA inputs |
| Employee RFBA aggregation | Employee, FBT year, included assessments, exclusions, aggregate threshold and Type 2 gross-up result |
| STP reporting snapshot | Employee income year, RFBA amount, submission/correction status and source assessment IDs |
| FBT posting record | Books event identity, journal identity, tax period, liability/expense/recovery outcome and reversal/correction link |

## 11. Monetary, precision and audit rules

- Store money as integer minor units; store rates as exact scaled integers or rational numerator/denominator, not binary floating-point values.
- Define rounding at each statutory calculation boundary and retain unrounded intermediate values where legally required.
- Preserve source invoice amounts, GST components, contribution amounts, day counts, odometer evidence, rule version and calculation engine version.
- Assessments are immutable snapshots. Recalculation creates a new version linked to the prior one with reason and actor.
- Preserve source-document references and employee declarations.
- Separate estimate, forecast, assessed, approved, lodged and corrected states.
- Never create synthetic contributions, costs, logbooks, odometer readings or tax adjustments to eliminate a shortfall.

## 12. Required acceptance scenarios

At minimum, tests must cover:
- eligible exempt EV with zero actual FBT but non-zero notional taxable value and RFBA;
- exempt EV with a qualifying pooled/shared-car exclusion and one without it;
- exempt associated car expenses excluded from the car-benefit RFBA calculation, with home charging station handled separately;
- ICE statutory formula with full qualifying ECM, partial ECM and no ECM;
- operating-cost method for a novated lease where employer is lessee: lease repayments included, no deemed depreciation/interest;
- hire-purchase/ownership fact pattern where applicable deemed costs differ;
- invalid/missing logbook, expired/non-representative logbook and valid non-logbook-year odometer evidence;
- method election, method comparison and valid setting aside of operating-cost election;
- GST Type 1 versus Type 2 gross-up eligibility;
- employee-level RFBA aggregation across multiple cars and other reportable benefits around the $2,000 threshold;
- actual pay date on 31 March versus 1 April;
- scheduled but unexecuted ECM excluded from actual assessment and shown only in forecast;
- 1 March forecast with multiple deduction components in one pay run, no pay runs remaining, LWOP and terminated employee;
- direct payment with and without qualifying evidence;
- correction/reversal after finalisation or STP reporting;
- integer-cent rounding and independent expected calculations.

## 13. Authoritative sources and rule maintenance

The implementation must verify the current version and effective date of each source before adopting a rule. Starting authoritative references:

- [ATO — FBT rates and thresholds](https://www.ato.gov.au/tax-rates-and-codes/fringe-benefits-tax-rates-and-thresholds): FBT rate, Type 1/Type 2 gross-up rates, RFBA threshold and EV home-charging rate.
- [ATO — Electric cars exemption](https://www.ato.gov.au/businesses-and-organisations/hiring-and-paying-your-workers/fringe-benefits-tax/types-of-fringe-benefits/fbt-on-cars-other-vehicles-parking-and-tolls/electric-cars-exemption): eligibility, salary packaging, exempt associated expenses, reportability and PHEV treatment.
- [ATO — Car fringe benefit taxable value](https://www.ato.gov.au/businesses-and-organisations/hiring-and-paying-your-workers/fringe-benefits-tax/types-of-fringe-benefits/fbt-on-cars-other-vehicles-parking-and-tolls/cars-and-fbt/taxable-value-of-a-car-fringe-benefit): statutory formula and operating-cost calculation.
- [ATO — Fringe benefits tax guide for employers, §7.9.9 Novated leases](https://www.ato.gov.au/law/view/document?DocNum=0210000087&FullDocument=true): different operating-cost treatment for hire-purchase versus novated lease where employer is lessee.
- [ATO — Reportable fringe benefits](https://www.ato.gov.au/business/fringe-benefits-tax/fbt-registration%2C-lodgment%2C-payment-and-reporting/reportable-fringe-benefits/): employee-level aggregation, threshold and Type 2 gross-up.
- [ATO — What's new in FBT](https://www.ato.gov.au/forms-and-instructions/fringe-benefits-tax-return-2026-instructions/whats-new-in-fbt): EV home-charging methodology updates and EV RFBA treatment.
- [ATO — PCG 2024/2](https://www.ato.gov.au/law/view/document?DocID=COG%2FPCG20242%2FNAT%2FATO%2F00001): EV home-charging practical compliance methodology and effective rates.
- [ATO — CR 2024/59](https://www.ato.gov.au/law/view/print?DocID=CLR%2FCR202459%2FNAT%2FATO%2F00001): a scheme-specific ruling about certain after-tax recipient contributions made after 31 March and before FBT return lodgment; not a general rule for every novated lease.
- [ATO — FBT guide for employers, effective salary sacrifice arrangements](https://www.ato.gov.au/law/view/document?DocNum=0210000087&FullDocument=true): where a fringe benefit has not been provided and an amount is cashed out at the end of a salary-sacrifice arrangement period, the amount is salary subject to ordinary PAYG and super guarantee rules.

Source references must be reviewed annually and whenever ATO guidance, legislation, rates or a binding ruling changes. Store the exact source/version used by each finalised assessment.


## 14. Implementation status — evidence snapshot tranche

Entry.Tax now has an initial persistence/API tranche for employee-vehicle GST component assessments and per-agreement FBT assessment snapshots. The schema and service keep the tax facts separate from the legal wrapper and accounting classification:

- GST assessments are per invoice component and capture arrangement form, supplier/employer claimant GST registration, recipient identity, taxable-supply status, tax-invoice or waiver evidence, creditable-purpose and input-taxed-activity percentages, gross/GST amounts, any applicable car-limit cap, an explicit assessed ITC outcome/amount, source evidence and rule version.
- A positive ITC cannot be recorded when the supplier or recipient is not GST registered, the supply is not taxable/mixed, the tax-invoice evidence is missing/disputed, the employer is not the recipient (unless a documented purchase-on-behalf-of-employer case applies), creditable purpose is zero, or a partial novation lacks a taxable supply to the employer.
- FBT snapshots separately retain gross taxable value, taxable value, employee contribution, pre-tax sacrifice, post-tax recipient contribution, FBT payable and the pre-gross-up taxable-value input for later employee RFBA aggregation. Exempt EV cases can have zero FBT payable and a non-zero RFBA input.
- Assessment rows are immutable and idempotent. A separate immutable decision requires an independent approver. Periods that are lodged or locked reject new assessments.

This tranche records an assessor-supplied calculation result and its inputs/outputs; it does **not** yet implement the statutory-formula/operating-cost calculation engine, automated GST entitlement computation, employer-level RFBA aggregation, STP submission/correction, or Books FBT posting. Those must be delivered as separate reviewed contracts rather than inferred from a Novated label or payroll deduction.

Current ATO source references to maintain with effective dates include:
- [GST and vehicles purchased under novated leases](https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/in-detail/your-industry/motor-vehicle-and-transport/gst-and-vehicles-purchased-under-novated-leases) — full/split-full novation, partial novation, recipient and tax-invoice differences, and reimbursement cases.
- [Taxable value of a car fringe benefit](https://www.ato.gov.au/businesses-and-organisations/hiring-and-paying-your-workers/fringe-benefits-tax/types-of-fringe-benefits/fbt-on-cars-other-vehicles-parking-and-tolls/cars-and-fbt/taxable-value-of-a-car-fringe-benefit) — statutory formula and operating-cost methods.
- [FBT rates and thresholds](https://www.ato.gov.au/tax-rates-and-codes/fringe-benefits-tax-rates-and-thresholds) — effective-dated FBT and gross-up rates and RFBA threshold.
- [Salary sacrificing](https://www.ato.gov.au/Business/Fringe-benefits-tax/Salary-sacrificing/) — effective arrangement and benefit treatment.

