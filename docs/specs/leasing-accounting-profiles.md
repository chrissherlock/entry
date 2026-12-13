# Leasing Roadmap: Deliverable Accounting Profiles & Policy Boundaries

> **Status:** Authoritative Scope & Policy Specification (Issue `#62`)
> **Implementation:** [`apps/leasing/accounting-profiles.js`](../../apps/leasing/accounting-profiles.js)

---

## 1. Independently Deliverable Profiles

### Supported in Current Release
1. **`AU_COMMERCIAL_LESSEE_AASB16`** — Australian Commercial Equipment Lessee under **AASB 16 / IFRS 16** (`AUD`, 10% GST): initial PV lease liability, ROU asset recognition, effective-interest split, straight-line ROU amortization, and GL control-account tie-out.
2. **`AU_NOVATED_PACKAGING`** — Australian Novated Lease Salary Packaging (`AUD`, ECM / FBT): vehicle & deed tracking, effective-dated pre-tax / post-tax deduction schedules, packaging pool ledger, and residual savings progress.

### Explicitly Deferred to Approved Future Phases
- `LESSOR_FINANCE_OPERATING` → Phase 2 (Lessor Accounting)
- `LEVERAGED_LEASE`, `SYNTHETIC_LEASE`, `SECURITISATION_DISCOUNTING` → Phase 3 (Structured Finance)
- `CROSS_BORDER_MULTI_CURRENCY` → Phase 4 (Multi-Currency & Cross-Border)

**Unsupported / Ambiguous Structure Policy:** `assertSupportedLeaseProfile()` rejects unknown or deferred profiles with `422 UNSUPPORTED_LEASE_PROFILE` / `422 DEFERRED_LEASE_PROFILE` rather than silently approximating accounting outcomes.

---

## 2. Separation of Contractual Facts, Estimates & Tax Rules

`buildResidualMeasurementRecord()` keeps four distinct values structurally separate:
1. `contractualResidualCents` — binding legal figure from the signed lease agreement.
2. `atoEstimatedResidual` — indicative ATO TD 93/142 minimum residual estimate, **always** marked `isEstimate: true` with an explicit disclaimer; it **never** overwrites `contractualResidualCents`.
3. `earlyPayoutQuoteCents` — time-bound financier payout quote.
4. `accountingResidualAssumptionCents` — accounting residual value guarantee assumption used in AASB 16 measurement.

---

## 3. Configurable Exemption Thresholds

`resolveLowValueExemptionThreshold({ standard, jurisdiction, effectiveDate, customPolicies })` resolves low-value thresholds by accounting standard, jurisdiction, and effective date (e.g., `AASB16_IFRS16` / `AU` → `AUD $7,500`; `ASC842` / `US` → `$0` / no explicit low-value exemption) rather than hardcoding a universal USD constant.
