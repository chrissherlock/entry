# Shared Business Dimensions & Master-Data References (`#22`)

> **References:** [ADR-0001](../adr/0001-financial-system-of-record-architecture.md) · [ADR-0002](../adr/0002-accounting-entity-and-ledger-boundaries.md) · [ADR-0003](../adr/0003-hybrid-module-and-external-app-architecture.md)

## 1. Canonical Ownership Matrix

| Business Concept | Authoritative Owner | Stable Entry Identifier | Lifecycle Rule |
|---|---|---|---|
| **Contacts (Customers / Suppliers)** | Entry (or synced from CRM via `external_references`) | `contactId` (`contacts.id`) | Deactivate/archive (`is_active = 0`); never hard-delete once referenced by bills/invoices. |
| **Products & Services (SKUs)** | Entry Inventory / Catalog (or external POS/WMS via `external_references`) | `itemId` (`inventory_items.id`) | Deactivate when discontinued; historical COGS/movements remain intact. |
| **Departments / Cost Centres** | Entry | `departmentId` (`departments.id`) | Deactivate/archive; historical `journal_lines.department_id` remains interpretable. |
| **Projects / Jobs** | Entry (`projects`) | `projectId` (`projects.id`) | `active` → `completed` → `archived`; historical `journal_lines.project_id` remains reportable. |
| **Locations / Branches / Warehouses / Tanks** | Entry (`locations`) | `locationId` (`locations.id`) | `is_active = 1` → `0`; never modelled as separate legal entities (see ADR-0002). |
| **Tax Codes & Currencies** | Entry | `taxCodeId`, ISO-4217 `currencyCode` | Historical posted lines retain snapshotted tax rates and amounts. |
| **Documents & Attachments** | Entry (`attachments`) or external DMS link | `attachmentId` or `external_references` (`document`) | Immutable once linked to a posted journal entry. |

---

## 2. External-Reference Resolution (`external_references`)

External systems never replace Entry's internal IDs. Instead, `POST /api/v1/dimensions/external-references` maps `(ledgerId, entityType, sourceSystem, externalId) → entryEntityId` uniquely, allowing external apps to look up or reconcile Entry master data safely without coupling to SQLite internals.

---

## 3. Common Dimensional Reporting Model

Every journal line may optionally carry three orthogonal analytical dimensions:
- `departmentId` (Department / Cost Centre)
- `projectId` (Project / Job)
- `locationId` (Branch / Store / Warehouse / Tank)

`GET /api/v1/dimensions/summary?dimension=project|location|department` aggregates Income, Expenses, and Net Contribution across **all** dimensions referenced in the period (including archived/completed dimensions so historical P&L never loses meaning).

---

## 4. Non-Breaking Migration Strategy

- Existing `contacts`, `departments`, and `inventory_items` tables remain 100% unchanged and backward-compatible.
- `projects`, `locations`, and `external_references` are added via `CREATE TABLE IF NOT EXISTS`, and `project_id` / `location_id` are added additively to `journal_lines` with `NULL` default.
