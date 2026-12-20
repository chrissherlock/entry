# Specialist calculation reference

> **Status:** Living implementation reference  
> **Owner:** Specialist modules and Books accounting  
> **Updated:** 2026-12-21  
> **Purpose:** Explain the specialist calculation contracts currently implemented in Entry, their rounding/allocation rules, worked examples and the tests that independently verify them.

This describes **implemented behaviour**, not a claim that every domain feature or statutory calculation is complete. It complements:
- the [test invariant matrix](test-invariant-matrix.md), which records what must remain true and where it is enforced;
- the [test-suite inventory](test-suite-inventory.md), which maps tests and their roles;
- owning module specifications and source code, which remain authoritative for configuration, supported inputs and workflows.

Amounts below are integer minor units (normally cents). Currency-aware code must respect each currency's configured precision. Rates in basis points use 10,000 bps = 100%. Rounding location is part of the contract: do not move it earlier or later without changing the worked vectors. Pure calculation evidence does not by itself prove persistence, authorization, posting or cross-module delivery.

## 1. Tax and GST

### Inclusive and exclusive tax

For an exclusive price:
- net = supplied amount;
- tax = round-half-up(net × rate / 10,000);
- gross = net + tax.

For an inclusive price:
- gross = supplied amount;
- tax = round-half-up(gross × rate / (10,000 + rate));
- net = gross − tax.

The implementation's integer-cent behaviour, including half-cent and sub-half-cent boundaries, is asserted in `test/integration/books/tax-engine-jurisdictions.test.js`. That test also exercises jurisdiction presets, taxed transaction creation, BAS reporting and settlement. A configured jurisdiction preset does not prove every jurisdiction-specific statutory edge case.

### Cash-basis GST attribution

For a document with total (D) minor units and GST (G), let (A) be the cumulative allocated payment value and (R) the GST already recognised. The next partial-payment GST attribution is:

[
operatorname{round}left(rac{A 	imes G}{D}ight)-R
]

When the allocation completes settlement, the final attribution is the exact remainder (G-R). This cumulative method prevents partial-payment rounding from losing or creating cents. Cash-basis tax points use payment dates; accrual-basis tax points use document dates.

**Worked micro-example:** A 7-cent document contains 3 cents GST. Four payments of 1, 1, 1 and 4 cents produce cumulative GST targets of 0, 1, 1 and 3 cents. Individual attributions are therefore 0, 1, 0 and 2 cents. If the first two payments fall in one BAS quarter and the latter two in the next, the quarters report 1 and 2 cents respectively: exactly 3 cents in total.

Evidence: `test/unit/modules/tax/cash-gst-and-bas-adjustments.test.js`, `test/integration/books/bas-snapshots-and-cash-gst.test.js` and `test/integration/books/tax-engine-jurisdictions.test.js`.

## 2. Payroll gross-to-net

The pure calculator is `calculateEmployeePayLine` in `apps/payroll/gross-to-net.js`. Its seven conceptual steps are:

1. **Earnings:** ordinary earnings, casual loading, overtime and allowances. Casual loading is round-half-up(ordinary earnings × loading bps / 10,000). OTE excludes overtime; this implementation includes ordinary earnings, casual loading and allowances in OTE.
2. **Pre-tax deductions:** subtract salary packaging/pre-tax deductions from gross earnings to obtain taxable gross. Deductions exceeding gross are rejected.
3. **Withholding:** PAYG is either supplied explicitly or calculated using the supplied simplified basis-point rate. Calculated PAYG is rounded to the nearest whole dollar (100 cents); HELP/VSL is added separately.
4. **Post-tax deductions:** apply in ascending `priorityRank`. Each deduction is capped so net pay cannot fall below the configured protected floor. Requested, applied and shortfall amounts are returned.
5. **Employer on-costs:** super is calculated on OTE, not overtime-inclusive gross. Employer payroll tax uses the configured rate and the calculator's payroll-tax base.
6. **Leave:** accrual is represented in milli-hours; liability delta is calculated from accrued milli-hours and hourly rate with integer rounding.
7. **Journal synthesis:** wages, employer costs, leave, net pay, withholding, packaging and deductions become role-labelled lines. Debit and credit totals must agree exactly.

**Worked example from the independent Wave 0.5 vector:**
- Ordinary earnings 10,001 cents; 25% casual loading 2,500 cents; overtime 1,000 cents; allowances 333 cents.
- Gross = 10,001 + 2,500 + 1,000 + 333 = **13,834 cents**.
- OTE = 10,001 + 2,500 + 333 = **12,834 cents**.
- Pre-tax packaging 1,000 cents; taxable gross = 13,834 − 1,000 = **12,834 cents**.
- PAYG raw = round(12,834 × 15%) = 1,925 cents; nearest whole dollar = **1,900 cents**. HELP is 100 cents.
- Disposable after statutory withholding = 12,834 − 2,000 = 10,834 cents. Child support takes 5,000 cents first; union deduction is capped at 2,834 cents to preserve the 3,000-cent net floor.
- Super = round(12,834 × 12%) = **1,540 cents**. Payroll tax = round((13,834 + 1,540) × 5%) = **769 cents**.
- Leave accrual = 2,922 milli-hours; at 3,333 cents/hour, liability delta = **9,739 cents**.
- The test asserts every journal line and equal debit/credit totals of 25,882 cents.

**Important limitation:** the simplified PAYG basis-point input is not an ATO tax-table engine. It does not derive progressive withholding from tax scales, offsets, residency, pay frequency or year-to-date circumstances. A caller may supply an externally calculated PAYG amount. Remittance persistence and Books posting are separate boundaries.

Evidence: `test/unit/modules/payroll/payroll-gross-to-net.test.js`. Pay-run state transitions and SoD checks are separate from the pure calculation.

## 3. Stock landed cost and warehouse value

The current warehouse balance engine stores quantity and total value by SKU/location. The calculation evidence covers:

- landed-cost allocation proportional to existing value;
- landed-cost allocation proportional to quantity;
- deterministic largest-remainder allocation so shares sum to the exact source cost;
- partial transfers, including value moved and value remaining;
- symmetric half-away-from-zero rounding for the tested negative quantity-adjustment path;
- FEFO batch depletion, including micro-cent residual conservation.

**Worked allocation:** existing values 900:100:300 and a 101-cent landed cost produce 70:8:23 cents by value. Quantities 1:3:2 produce 17:50:34 cents by quantity. Both allocations sum to 101 cents.

Evidence: `test/integration/modules/stock/stock-valuation-vectors.test.js`, `test/integration/modules/stock/warehouse-landed-cost.test.js` and `test/integration/modules/stock/stock-consumables-engine.test.js`.

**Not implemented by the current warehouse balance model:** FIFO or weighted-average inventory cost layers, cost-of-sales valuation from those layers, and lower-of-cost-and-net-realisable-value write-down calculations. These are capability gaps, not merely missing tests.

## 4. Asset depreciation and disposal

The audited Assets evidence covers straight-line and diminishing-value schedules, residual-value floors and final-period caps. A schedule must not depreciate an asset below its residual value; the final period is capped at the remaining depreciable amount so accumulated depreciation cannot exceed cost less residual value.

For straight-line depreciation, the conceptual depreciable base is:

[
	ext{cost}-	ext{residual value}
]

Periodic depreciation allocates that base over the configured useful life, subject to the residual floor and final-period cap. Diminishing-value depreciation applies the configured diminishing-value policy to the remaining depreciable carrying amount, with the same floor/cap constraints. The exact rate, period convention and rounding are defined by the Assets implementation and its test vectors; do not substitute a generic tax depreciation rate.

At disposal:

[
	ext{gain or loss}=	ext{proceeds}-	ext{carrying amount at disposal}
]

The disposal workflow must persist the disposed state and its `ASSET_DISPOSED` outbox event atomically, with proceeds and gain/loss represented in the event payload.

Evidence: `assets-register-depreciation.test.js` (schedule calculations) and `test/integration/modules/assets/asset-disposal-outbox.test.js` (persisted disposal/outbox evidence).

**Not established by this audit:** impairment, revaluation, partial-period conventions beyond those asserted by the schedule tests, or useful-life/residual-value revisions after initial setup.

## 5. Project earned value, completion and job cost

The Projects evidence covers WBS-level and rolled-up earned value, percentage completion, CPI/SPI, CPI-derived estimate at completion, earned revenue, under/overbilling, onerous-contract loss and fractional-hour job-cost rounding.

The standard earned-value relationships used by the tested calculations are:

[
mathrm{CPI}=rac{mathrm{EV}}{mathrm{AC}},qquad
mathrm{SPI}=rac{mathrm{EV}}{mathrm{PV}}
]

where EV is earned value, AC actual cost and PV planned value. CPI-derived estimate at completion is:

[
mathrm{EAC}=rac{mathrm{BAC}}{mathrm{CPI}}
]

where BAC is budget at completion. Percentage completion and earned revenue depend on the project's configured measurement method and contract/budget inputs. Billing position compares earned revenue with invoiced value; retain the owning service's sign convention when describing under/overbilling. The onerous-contract calculation follows the expected remaining contract loss under the implemented project policy.

Do not round each WBS component prematurely and then sum rounded display values. The multi-WBS vectors check aggregation and rounding boundaries.

Evidence: `projects-wbs-job-costing.test.js` and `test/integration/modules/projects/job-costing-time-entry.test.js`. This is not a claim that every revenue-recognition framework or contract accounting policy is implemented.

## 6. Investment FIFO and foreign-currency settlement

The Stage 1 Investments service evidence covers FIFO lot selection for disposals, including partial lots, fee-inclusive cost basis, proceeds allocation, residual cents and realised gain/loss:

[
	ext{realised gain or loss}
=	ext{net disposal proceeds}-	ext{disposed cost basis}
]

For a partial disposal, cost basis is allocated from the oldest eligible acquisition lot(s). Fees and fractional units must be allocated without losing minor units; remaining basis stays attached to unsold units/lots. The tests check multi-lot selection and partial-lot residuals, not merely a final portfolio total.

Foreign-currency buy/sell settlement also tests fractional units, settlement conversion and remaining basis. Keep transaction currency, functional currency, exchange-rate direction and rounding point explicit. Do not conflate realised FX on settlement with unrealised portfolio revaluation.

Evidence: `investments-stage1-mvp.test.js` and `test/integration/cross-module/investments-posting.test.js` for the separate Books posting boundary.

**Not implemented by the audited Stage 1 service:** distributions, corporate actions and unrealised valuation.

## 7. Changing a calculation safely

For any calculation change:

1. Identify the owning service and input/output contract.
2. Derive expected values independently before changing implementation.
3. State unit, currency precision, rate convention, sign convention and rounding mode.
4. Identify the rounding boundary: line, allocation, payment, period, lot or final aggregate.
5. Assert intermediate values, residuals and complete journal/event payloads where relevant—not only a final total or `debits === credits`.
6. Add negative, zero, boundary, partial and multi-step cases where applicable.
7. Keep pure calculation tests distinct from persistence, permissions, API, outbox and Books posting evidence.
8. Update this reference, the [invariant matrix](test-invariant-matrix.md) and [test inventory](test-suite-inventory.md) in the same change. Update the module specification when supported behaviour or its contract changes.

A plausible passing example is not enough: expected values must be independently derived and the important intermediate values and conservation/posting constraints must be asserted.
