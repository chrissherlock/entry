# Operations Tab Information Architecture & UX Redesign (`#4`)

## Problem Solved
Previously, **Operations** mixed six loosely related views in a single flat bar — including a compound `"Controls, Inventory & Payroll"` tab that bundled governance controls, perpetual inventory, and payroll together, and placed personal-finance tools right next to SMB modules with no visual grouping.

## Redesigned Domain Structure
| Domain Group | Workflows | Context Filter Visibility |
|---|---|---|
| **Period & Governance** | Fiscal Periods & Close · 4-Eyes Approvals · Tax & GST / BAS | Always visible (`All`, `Business / SMB`, `Personal Finance`) |
| **Business Modules** | Fixed Assets & Schedules · Inventory & COGS · Payroll Register | Visible in `All` and `Business / SMB` |
| **Personal & Household** | Loan & Offset Audit · Novated Leases | Visible in `All` and `Personal Finance` |

## Key UX Improvements
1. **No Compound Grab-Bag Tabs:** `4-Eyes Approvals`, `Inventory & COGS`, and `Payroll Register` are now first-class top-level workflow tabs in their own coherent domain groups.
2. **Context Filter (`All Workflows` · `Business / SMB` · `Personal Finance`):** Persisted in `localStorage` (`entry.opsContext`), allowing SMB bookkeepers and personal-finance users to hide irrelevant modules without deleting or disabling data.
3. **Backward Compatibility:** Existing element IDs (`#open-period-btn`, `#open-assets-btn`, `#open-enterprise-btn`, `#open-tax-btn`, `#open-loan-audit-btn`, `#open-novated-leases-btn`) are preserved so all interactive tutorials and keyboard flows continue working seamlessly.
