# Module Specification: `Entry.Projects` (`entry.projects`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.projects` (`projects`)
> **Codebase Path:** `apps/projects/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Project headers, Work Breakdown Structure (WBS) elements, **CapEx Gate approval workflow** (governing whether project costs expense to P&L or capitalize to Construction-in-Progress / CIP for handoff to `Entry.Assets`), project cost entries, and Earned Value Management / Percentage-of-Completion (EVM/PoC) revenue recognition.
- **Financial Authority Boundary:** Emits project cost allocations and revenue milestones via `project_events_outbox` → `POST /api/v1/ledger-events` in `Entry.Books`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/projects/<slug>.db`
- **Tables:** `projects`, `wbs_elements`, `project_cost_entries`, `project_events_outbox`.

---

## 3. REST API Surface (`/projects/api/v1/*`)
- **Health:** `GET /health`
- **Projects, WBS & Costing:** `POST /api/v1/projects`, `POST /api/v1/projects/:id/wbs`, `POST /api/v1/wbs/:id/approve-capex-gate`, `POST /api/v1/projects/:id/costs`, `POST /api/v1/projects/:id/evm-poc`.
- **Outbox Dispatch:** `POST /api/v1/outbox/dispatch`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | GST Variant (`gstRegistered = true`) |
| :--- | :---: | :--- | :--- | :--- |
| `project.cost_allocated` | `*` | `5700` Project Direct Costs | `2000` Accounts Payable | — |
| `project.revenue_recognized` | `*` | `1200` Accounts Receivable | `4000` Operating Revenue | `TAX_INCLUSIVE` 10% → `2100` GST Collected |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **SoD Rules:**
  - `SOD-HIGH-03`: Projects Operator + Books Control Override
  - `SOD-MED-03`: Projects Manager (`operator`/`owner`) + Payables Approver (`approver`/`ap_approver`/`owner`)
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `projects`
- **UI & Onboarding:** Mounted at `/projects`; supports post-cutover calibration at `/onboarding?module=projects`.
