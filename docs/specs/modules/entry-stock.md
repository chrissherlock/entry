# Module Specification: `Entry.Stock` (`entry.stock`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.stock` (`stock`)
> **Codebase Path:** `apps/stock/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Perpetual inventory items (FIFO and Weighted-Average costing), stock purchases/sales/physical-count shrinkage adjustments, **Consumables & Supplies batch tracking** (FEFO/FIFO expiry batches, consumption drawdowns, low-stock & expiry alerts).
- **Financial Authority Boundary:** Emits inventory receipt, COGS dispatch, and shrinkage events via `stock_outbox` → `POST /api/v1/ledger-events` in `Entry.Books`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/stock/<slug>.db`
- **Tables:** `stock_migrations`, `inventory_items`, `inventory_movements`, `stock_consumable_items`, `stock_batches`, `stock_consumable_movements`, `stock_outbox`.

---

## 3. REST API Surface (`/stock/api/v1/*`)
- **Status & Perpetual Inventory:** `GET /api/v1/status`, `GET/POST /api/v1/items`, `POST /api/v1/items/:id/{purchase,sale,count}`, `GET /api/v1/items/:id/movements`.
- **Consumables & Batches:** `POST /api/v1/consumables`, `POST /api/v1/consumables/:id/{purchase,consume}`, `GET /api/v1/consumables/alerts`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | GST Variant (`gstRegistered = true`) |
| :--- | :---: | :--- | :--- | :--- |
| `stock.received` | `*` | `1300` Inventory Asset | `2000` Accounts Payable | `TAX_INCLUSIVE` 10% → `2110` GST Paid |
| `stock.dispatched` | `*` | `5000` Cost of Goods Sold | `1300` Inventory Asset | — |
| `stock.shrinkage` | `*` | `5000` Cost of Goods Sold | `1300` Inventory Asset | — |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Control Account (`owner_module_key = 'entry.stock'`):** `1300` Inventory Asset.
- **SoD Rules:**
  - `SOD-HIGH-03`: Stock Operator + Books Control Override
  - `SOD-MED-01`: Stock Custodian + Payables Creator (procurement collusion risk)
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `stock`
- **UI & Onboarding:** Mounted at `/stock`; supports post-cutover calibration at `/onboarding?module=stock`.
