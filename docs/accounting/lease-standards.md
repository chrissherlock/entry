# Lease Accounting Standards Guide (`AASB 16 / IFRS 16` vs. `ASC 842`)

Implemented in `apps/leasing/accounting-engine.js`.

## 1. Initial Measurement (Lessee)
- **Lease Liability:** Present value of fixed/in-substance fixed lease payments plus reasonably certain purchase option or residual value guarantee discounted at the implicit rate or IBR.
- **ROU Asset:** `Lease Liability + Prepayments + Initial Direct Costs + Restoration Provision - Lease Incentives`.

## 2. AASB 16 / IFRS 16 vs. ASC 842 Comparison

| Feature | AASB 16 / IFRS 16 | ASC 842 |
| :--- | :--- | :--- |
| **Lessee Model** | Single model (`ROU_SINGLE`): front-loaded Interest + straight-line ROU Depreciation | Dual model: `FINANCE` (front-loaded) vs. `OPERATING` (single straight-line expense with ROU amortization plug) |
| **Exemptions** | Short-term (`<= 12` months) AND Low-value (`<= USD $5,000` new) | Short-term (`<= 12` months) |
| **CPI / Index Resets** | Remeasures remaining Lease Liability and ROU Asset (`LEASE_MODIFIED_OR_REMEASURED`) | Does not remeasure; posts delta as variable lease expense |
| **Lessor Model** | `FINANCE` vs. `OPERATING` | `SALES_TYPE`, `DIRECT_FINANCING`, vs. `OPERATING` |

## 3. US Tax Guardrails (`evaluateUsTrueLeaseGuardrails`)
Checks Rev. Proc. 75-21/75-28/76-30/79-48 (>=20% lessor equity, >=20% projected residual, >=20% & >=1 year remaining useful life, no bargain option/put/lessee debt guarantee/limited-use property) and IRC §467 uneven rent (90%–110% band).
