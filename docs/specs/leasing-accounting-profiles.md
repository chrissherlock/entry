# Entry.Lease — Supported Accounting Scope and Profiles

> **Status:** Normative scope policy; implementation status is verified separately
> **Owner:** Entry.Lease
> **Related:** [Leasing Domain Model](leasing-domain-model.md), #230, #512

This document defines which lease accounting capabilities Entry.Lease may use. It deliberately separates accounting scope from commercial/legal arrangement types, product profiles and tax treatments.

A profile is a supported configuration of a defined accounting workflow. It is not proof that the underlying contract meets the relevant accounting definition. Classification must be supported by the agreement's actual rights and obligations, the applicable reporting entity, framework, jurisdiction and effective date.

## 1. Classification dimensions

Do not use one enum to represent all of the following:

| Dimension | Examples | Meaning |
|---|---|---|
| Commercial/legal wrapper | Equipment lease, full novation, split-full novation, partial novation, reimbursement, head lease, sublease | Contractual rights, obligations and parties |
| Accounting role | Lessee, lessor, intermediate lessor, conduit employer | Reporting entity's relationship |
| Accounting standard | AASB 16/IFRS 16, ASC 842, other explicitly supported standard | Recognition and measurement rules |
| Accounting classification | Lessee ROU model, finance lease, operating lease, sales-type, direct-financing, exempt short-term/low-value where applicable | Accounting treatment within the standard |
| Employee-vehicle accounting mode | `CONDUIT_PAYROLL_ONLY`, `EMPLOYER_LESSEE`, `HEAD_LEASE_AND_SUBLEASE` | Employer accounting boundary for employee-vehicle arrangements |
| Tax treatment | GST, FBT, RFBA, ECM, PAYG and other jurisdictional rules | Statutory tax and payroll outcomes |
| Operational product profile | Commercial equipment, vehicle packaging, other supported product | Workflow and data capture defaults |

A commercial wrapper or product profile must never silently select an accounting classification or tax outcome.

## 2. Supported accounting capabilities

The following matrix is the policy target. A capability is enabled for posting only when its event contracts, Books handlers, producer workflows and tests are verified. See the posting register for implementation status.

| Capability | Framework / role | Scope |
|---|---|---|
| Australian commercial lessee | AASB 16 / IFRS 16 | Initial ROU asset and lease liability recognition, subsequent interest and liability reduction, ROU depreciation, reassessment/modification and required disclosures |
| Other lessee frameworks | Explicitly configured and verified standard/jurisdiction | Only the classifications and measurement rules individually specified and tested |
| Lessor accounting | Applicable lessor standard and role | Separate finance/operating lessor recognition, income and derecognition; deferred until its own specification and event contracts are approved |
| Employee-vehicle conduit | `CONDUIT_PAYROLL_ONLY` | Payroll/benefit/packaging operational records and independently supported employer tax accounting; no employer vehicle ROU/liability solely from the novation |
| Employee-vehicle employer lessee | Applicable supported lessee framework | Employer lessee accounting plus separately modelled employee payroll/benefit facts |
| Head lease and sublease | Applicable supported head-lease and intermediate-lessor rules | Two linked agreements and separate measurement/accounting streams; no single blended lease balance |

The current implementation contains an Australian commercial lessee profile and an Australian Novated packaging workflow. The latter is an operational/tax product profile, not a conclusion that the employer is the lessee under AASB 16. The employee-vehicle accounting mode is separately assessed under #512.

## 3. Employee-vehicle modes

### 3.1 `CONDUIT_PAYROLL_ONLY`

Use only where an evidenced assessment concludes that the employer does not obtain the right to control use of the vehicle as lessee.

- Do not recognise an employer ROU asset or lease liability solely because the employer processes deductions or pays the packaging provider/financier.
- Keep vehicle payout, residual, insurer and financier facts as external settlement facts.
- Books postings may still arise from actual payroll, employer benefit, clearing, GST or FBT transactions where the relevant accounting and tax basis is established.
- A non-zero packaging clearing/pool balance is not automatically a payable/receivable and is not forcibly zeroed at closure.

### 3.2 `EMPLOYER_LESSEE`

Use where the employer controls the right to use the identified asset under the applicable standard. Apply the supported lessee recognition and subsequent measurement rules. Employee benefit/payroll arrangements remain separate.

### 3.3 `HEAD_LEASE_AND_SUBLEASE`

Use where the employer is lessee under a head lease and grants a separate sublease. Maintain linked but distinct contracts and accounting schedules. Assess sublease classification independently. Employee return does not automatically terminate the head lease.

### 3.4 Classification governance

An accounting mode is an approved, effective-dated assessment, not a convenience field. Preserve evidence, framework, rationale, assessor, independent approver and immutable assessment history. Material changes require reassessment and, where appropriate, a successor agreement with explicit carrying-value and event continuity.

## 4. Residual concepts

The following values are not interchangeable:

1. **Contractual residual** — binding legal amount under the signed agreement.
2. **ATO or other regulatory estimate** — advisory calculation with source/version/date and explicit estimate status.
3. **Early payout quote** — time-bound amount quoted by the financier for a stated date and conditions.
4. **Accounting residual assumption** — measurement input under the applicable accounting standard.
5. **Residual savings balance** — operational/subledger amount accumulated or attributed to an employee/vehicle under the packaging arrangement.

Do not let an estimate overwrite a contractual fact. Do not equate residual savings with an ROU asset, lease receivable, balloon obligation or packaging-pool balance. The account role and posting treatment for residual savings must be explicitly configured and approved.

## 5. Tax and statutory calculation scope

FBT/GST/payroll tax calculations are separate from lease accounting profiles. Their rules must be:
- jurisdiction- and effective-date-specific;
- versioned by tax period/year;
- backed by authoritative source references and calculation provenance;
- explicit about required evidence and eligibility;
- reproducible from retained inputs and rule versions;
- tested independently from journal posting.

For Australian employee vehicles, the detailed tax model must distinguish actual FBT taxable value, notional taxable value for RFBA, employee-level RFBA aggregation, ECM/recipient contributions, GST treatment and payroll treatment. Do not infer FBT exemption from propulsion type alone; record eligibility facts and evidence.

Proposed law or announced future policy is not an active rule until enacted and effective. Unsupported tax treatment blocks finalisation rather than falling back to a convenient default.

## 6. Measurement and monetary invariants

- Persist money as integer minor units in the transaction currency.
- Preserve source amounts, rates, dates, rounding method and calculation version.
- Use exact decimal/rational or fixed-point arithmetic where the measurement requires it; do not use binary floating point as the authoritative monetary representation.
- Define day-count, period-boundary, compounding, payment timing, residual and rounding conventions per standard and contract.
- Preserve immutable measurement snapshots and link adjustments/reversals to the original event.
- A schedule is a calculation projection; actual payment/settlement is a separately evidenced transaction.

## 7. Unsupported/deferred capabilities

The following must not be enabled merely because a generic contract or table exists:
- full lessor accounting without event-specific recognition, income, impairment and derecognition contracts;
- leveraged, synthetic or securitised lease accounting without dedicated standards and control models;
- unsupported jurisdiction/standard combinations;
- cross-border multi-currency lease accounting without a defined FX measurement and disclosure specification;
- unassessed employee-vehicle accounting classifications;
- tax calculations whose eligibility facts or evidence are missing.

Return an explicit unsupported/needs-assessment result. Never silently approximate a deferred profile.

## 8. Implementation evidence

The source of truth for what is currently implemented is:
- [Accounting Posting Rules Register](accounting-posting-rules-register.md) for producer/handler status;
- [Entry.Lease module specification](modules/entry-lease.md) for module boundaries;
- tests and source for calculation/transition behaviour;
- the linked issue/PR for delivery status.

A supported policy description does not mean the corresponding producer, Books handler, UI or end-to-end workflow is complete.
