# User Manual Update Plan: Introduction to Leasing (`erp.leasing`)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** docs/manual
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 1 (Leasing Documentation)
> **Linked Issues:** #66, #69

> **Objective:** Add a beginner-friendly, comprehensive explanation of **Commercial (Business) Leasing** and **Personal (Novated) Leasing** to the Entry.ERP offline User Manual, positioned at the start of the unified **`erp.leasing`** section (reflecting the merge of `Entry.Lease (Novated)` and `erp.leasing (Commercial)`).

---

## 1. Target Placement & Metadata

* **Suggested File / Section Path:** `docs/manual/leasing-introduction.md` (or as the opening chapter of the `erp.leasing` manual section, directly before operational workflows).
* **Audience:** Business owners, operators, and personal-finance users who may be completely new to leasing concepts, accounting standards, and Australian salary packaging.
* **Tone:** Plain-English, practical, and Australian-first (AUD, ATO, AASB 16, FBT/ECM), while noting international equivalents (IFRS 16, US GAAP ASC 842).
* **Cross-Links to Include:**
  * Link to `Entry.Books` **Control Accounts & Subledger Reconciliation** (explaining why Lease Liability, ROU Asset, and Novated Packaging Pool accounts are managed by `erp.leasing`).
  * Link to the `erp.leasing` operational workflow pages (Creating a Lease, Monthly Schedules, Modifications, and Novated Packaging).

---

## 2. Proposed Document Structure & Content Outline

### Section 1: What Is a Lease? (Plain-English Overview)
* Define a lease as a contract where the **lessor** (owner) grants the **lessee** (user) the right to use an asset for a fixed period in exchange for regular payments.
* Emphasize the core concept: paying for the *use* of an asset over time rather than buying it outright on day one.

### Section 2: Core Leasing Vocabulary (Glossary Table)
Include a scannable reference table covering:
* **Lessor vs. Lessee**
* **Commencement Date**
* **Lease Term** (non-cancellable period + reasonably certain renewals)
* **Residual Value (Balloon Payment)**
* **Discount Rate** (Implicit Rate vs. Incremental Borrowing Rate / IBR)
* **End-of-Term Options** (return, buyout/pay residual, refinance/rollover)

### Section 3: Business (Commercial) Leasing
* **Why businesses lease:** Cash flow preservation, avoiding upfront CapEx, operational flexibility.
* **Modern Lease Accounting (AASB 16 / IFRS 16 & ASC 842):**
  * Explain the shift from off-balance-sheet "rent expense" to on-balance-sheet recognition for leases over 12 months.
  * Define the two day-one Balance Sheet accounts:
    1. **Right-of-Use (ROU) Asset** (legal right to use the asset).
    2. **Lease Liability** (Present Value of future lease payments).
* **What happens each month on the books:**
  * **Lease Liability:** Each payment splits into **Interest Expense** (P&L) and **Principal Reduction** (Balance Sheet).
  * **ROU Asset:** Depreciated/amortized (typically straight-line) over the lease term (**Depreciation Expense** on P&L).
* **Key Exemptions & Lifecycle Events:**
  * **Short-Term ($\le 12$ months, no purchase option)** and **Low-Value** asset exemptions (expensed directly to P&L).
  * **Modifications & Remeasurements:** CPI rent increases, term extensions, and early terminations trigger schedule recalculations.

### Section 4: Personal Leasing (Australian Novated Leases)
* **What is a Novated Lease?** A three-way agreement (**Deed of Novation**) between the **employee**, **employer**, and **financier/lessor**, where lease payments and running costs are deducted via **salary packaging**.
* **Why people use them:**
  1. **Income Tax Savings** (pre-tax deductions reduce taxable income).
  2. **GST Savings** (no 10% GST on the vehicle purchase price up to the ATO car limit, nor on bundled running costs).
  3. **Bundled Running-Cost Pool** (fuel/charging, rego, insurance, servicing, tyres smoothed into regular pay deductions).
* **Fringe Benefits Tax (FBT) & the Employee Contribution Method (ECM):**
  * Explain why private use of a packaged car triggers FBT.
  * Explain how **ECM** uses a post-tax employee contribution (typically 20% of the car's base value per year) to offset the taxable value to `$0` FBT, while the remainder stays pre-tax.
* **Electric Vehicle (EV) FBT Exemption:**
  * Explain that eligible zero-emission battery electric vehicles below the Luxury Car Tax (LCT) threshold for fuel-efficient vehicles are FBT-exempt, allowing 100% pre-tax deductions without an ECM post-tax offset.
  * Include a brief note on the April 2025 plug-in hybrid (PHEV) exemption sunset (unless grandfathered) and **Reportable Fringe Benefit Amounts (RFBA)** impacting HECS/HELP, Medicare Levy Surcharge, and childcare subsidies.
* **Key Watch-Outs:**
  * Mandatory ATO minimum residual (balloon) percentages (e.g., ~46.88% at 3 years, ~28.13% at 5 years).
  * Effective interest rates and packaging admin fees.
  * Portability/job changes (the lease belongs to the employee; novation pauses if leaving an employer).

### Section 5: Business vs. Personal (Novated) Leasing at a Glance
Include a side-by-side comparison table across:
* Parties Involved
* Primary Goal
* Accounting Focus
* Tax Mechanism
* Running Costs
* End-of-Term Handling

### Section 6: How Entry.ERP Handles Leasing (`erp.leasing` + `Entry.Books`)
Connect the theory directly back to the software:
* **`erp.leasing` (Operational Subledger):** Owns contracts, payment schedules, AASB 16 / ASC 842 amortization math, modifications, and novated packaging budgets (`NOVATED_PACKAGING` profile).
* **`Entry.Books` (Financial Authority):** Holds the immutable General Ledger journals and enforces **Control Accounts** (Lease Liability, ROU Asset, Novated Packaging Pool) so subledger balances and financial statements never drift out of sync.

### Section 7: Optional Worked Mini-Examples (Callout Boxes)
* **Mini-Example A (Business):** 3-year delivery van lease showing day-one ROU Asset / Lease Liability recognition and Month 1 split (Interest vs. Principal + ROU Depreciation).
* **Mini-Example B (Personal Novated):** Fortnightly pay-slip breakdown showing pre-tax deduction, post-tax ECM contribution (or 100% pre-tax for an eligible EV), and running-cost pool contribution.

---

## 3. Antigravity Execution Checklist

When running this update in Antigravity:
- [ ] Create the new Markdown section/file in the User Manual directory following existing heading and callout conventions.
- [ ] Ensure it sits cleanly under the unified **`erp.leasing`** manual entry (confirming `10. Entry.Lease (Novated)` is merged into `erp.leasing`).
- [ ] Update the User Manual Table of Contents / sidebar navigation and any internal anchor links.
- [ ] Verify that all tables, callout boxes, and formatting render cleanly in the offline HTML/Markdown manual viewer (both light and dark themes).
- [ ] Add a brief "New to Leasing?" link from the `erp.leasing` module's in-app Help button (`?`) directly to this manual section.