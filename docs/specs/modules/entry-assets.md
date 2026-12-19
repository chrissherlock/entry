# Module Specification: `Entry.Assets` (`entry.assets`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.assets` (`assets`)
> **Codebase Path:** `apps/assets/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Fixed Asset register (PPE & intangibles), CIP commissioning from `Entry.Projects`, Straight-Line and Diminishing-Value depreciation runs (exact integer-cent schedules), and asset disposals (gain/loss on sale calculation).
- **Financial Authority Boundary:** Emits acquisition, periodic depreciation, and disposal events via `asset_events_outbox` → `POST /api/v1/ledger-events` in `Entry.Books`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/assets/<slug>.db`
- **Tables:** `fixed_assets`, `asset_depreciation_runs`, `asset_events_outbox`.

---

## 3. REST API Surface (`/assets/api/v1/*`)
- **Health:** `GET /health`
- **Asset Lifecycle:** `POST /api/v1/assets`, `POST /api/v1/assets/:id/depreciate`, `POST /api/v1/assets/:id/dispose`.
- **Outbox Dispatch:** `POST /api/v1/outbox/dispatch`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | GST Variant (`gstRegistered = true`) |
| :--- | :---: | :--- | :--- | :--- |
| `asset.acquired` | `*` | `1500` Property, Plant & Equipment | `1000` Cash at Bank | `TAX_INCLUSIVE` 10% → `2110` GST Paid |
| `asset.depreciation_run` | `*` | `5400` Depreciation & Amortization | `1550` Accumulated Depreciation | — |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Asset Accounts:** `1500` Property, Plant & Equipment, `1550` Accumulated Depreciation (contra-asset).
- **SoD Rules:**
  - `SOD-HIGH-03`: Assets Operator + Books Control Override
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `assets`
- **UI & Onboarding:** Mounted at `/assets`; supports post-cutover calibration at `/onboarding?module=assets`.
