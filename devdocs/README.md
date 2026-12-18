# Entry.ERP Developer & Planning Documentation Governance

> **Authoritative Master ERP Roadmap:** [2026-12-10 Entry.ERP Unified Roadmap](plans/2026-12-10-entry_erp_unified_roadmap.md)  
> **Companion Dependency Diagram:** [Implementation Dependency & Sequencing Guide](plans/entry_erp_implementation_dependency_diagram_sequencing_guide.md)  
> **GitHub Issue:** `#69`

---

## 1. Six-Level Documentation Hierarchy

To prevent stale or similarly named plans from competing as sources of truth, Entry.ERP follows a strict 6-level documentation hierarchy:

| Level | Artifact Class | Canonical Location | Authority |
| :---: | :--- | :--- | :--- |
| **1** | **Architecture & Product Charter** | `ARCHITECTURE.md`, `devdocs/architecture/entry-financial-authority.md` | Enduring purpose, financial authority doctrine, and system boundaries. |
| **2** | **Accepted ADRs** | `docs/adr/0001-*.md` – `0014-*.md` (`docs/adr/README.md`) | Binding architectural decisions and supersession history. Proposed ADRs are visible in the index but are not binding until accepted. |
| **3** | **Master ERP Roadmap** | `devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md` | **Single authoritative** dependency-ordered delivery sequence and stage gates. |
| **4** | **Module & Integration Specifications** | `docs/specs/*.md`, `docs/api/*.md`, `docs/openapi/v1.json` | Current ownership matrix, commands vs. trusted events boundary, API contracts, and precision rules. |
| **5** | **Active Implementation Plans** | `devdocs/plans/*.md` | Short-lived execution plans linked to a roadmap stage and GitHub issues. |
| **6** | **Completion Records** | `devdocs/plans/completed/*.md` | Delivered scope, test evidence, migrations, and remaining limitations. |

---

## 2. Planning Document Lifecycle Metadata Standard

Every planning document under `devdocs/plans/` (and superseded historical drafts) must include a standardized metadata block immediately below its `# Title`:

```markdown
> **Status:** `Proposed` | `Approved` | `In Progress` | `Implemented` | `Superseded`
> **Owner:** `<module or area>`
> **Updated:** `YYYY-MM-DD`
> **Roadmap Stage:** `<Link to 2026-12-10-entry_erp_unified_roadmap.md + stage>`
> **Linked Issues:** `#...`
> **Superseded By:** `<relative link>` *(required when Status is `Superseded`)*
```

- **Never delete useful historical decisions** — mark replaced drafts `Status: Superseded` with an explicit `Superseded By:` link.
- **When a plan is delivered**, move it to `devdocs/plans/completed/` and record delivered scope, commits/tests, and any remaining limitations.
- Automated enforcement runs in `test/docs-lifecycle-governance.test.js`.
