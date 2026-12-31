@meta
  id:         payables.workbench
  dsl:        2.0.0
  version:    1.0.0
  status:     approved
  owner:      entry.books.ap
  updated:    2026-12-31
  sources:    [src/models/auth/permission-graph.js, src/models/erp/sod-conflict-matrix.js, docs/specs/entry-ux-dag-projection-dsl-spec.md]
  output:     [apps/payables/public/index.html, apps/payables/public/payables-app.js]
@graph-binding
  plane:      tenant
  module:     payables
  sys-dep:    books [outbox posting + trusted tax_code picker], treasury [trusted account picker], projects [optional trusted project picker]
  roots:      [payables:bill:read, payables:batch:read, payables:supplier:read]
  data-scope: access_tier [general, payroll, banking, executive] -> mask restricted contra lines so visible Dr == Cr
@role-projections
  DUAL_DUTY_MAKER_CHECKER:
    maker:           landing=bills(DRAFT), actions=[+ New Bill, + Draft Payment Batch], handoff="Submit for Approval"
    checker:         landing=bills(PENDING_APPROVAL), action-bar=COLLAPSED, inline-control-evidence, soft-sod="Request Review"
    releaser-sparse: landing=batches(APPROVED), action-bar=COLLAPSED, row-verb="Release Batch" -> Review-Before-Commit(Dr/Cr)
    custodian:       landing=suppliers, actions=[+ Manage Supplier], no-bill-or-batch-release
    observer:        landing=first-permitted, action-bar=COLLAPSED, read-only
    auditor:         landing=first-permitted, action-bar=COLLAPSED, audit-evidence-visible
  SINGLE_OWNER:
    solo-owner:      detect-all-conflicts, show-disposition(MITIGATED|ACCEPTED|UNCONTROLLED), direct-post-with-Review-Before-Commit, self-review=NOT_INDEPENDENT
@slot-bindings workbench-4slot [monotone-collapse]
  shell:         tenant-auth [sidebar: default-fixed(240px), resizable(200..320px), collapsible(Cmd+\)]
  search:        topbar.command-palette(Cmd+K) [scoped: capabilities + access_tier]
  landing-order: [bills(payables:bill:read), batches(payables:batch:read), suppliers(payables:supplier:read)]
  slot.action-bar [collapse-if: 0 write caps | fixed-order]:
    - "+ New Bill" binds=payables:bill:create lookups=[payables:supplier:lookup] variant=primary -> drawer.bill_create
    - "+ Draft Payment Batch" binds=payables:batch:draft lookups=[payables:bill:lookup] variant=secondary -> drawer.batch_draft
    - "+ Manage Supplier" binds=payables:supplier:manage variant=secondary -> drawer.supplier_manage
  slot.queue-strip [kind: segmented-metric-tabs | BAN: pills]:
    - "Drafts" binds=payables:bill:read filter=bills:DRAFT
    - "Awaiting Approval" binds=payables:bill:approve filter=bills:PENDING_APPROVAL
    - "Ready to Release" binds=payables:batch:release filter=batches:APPROVED
    - "Posted to Books" binds=payables:bill:read filter=bills:POSTED
  slot.tabs [kind: underline-tabs | BAN: pills | land: first-permitted]:
    - bills binds=payables:bill:read -> table.bills [page(25), bulk-select-with-sod-skip]
    - batches binds=payables:batch:read -> table.batches [page(25)]
    - suppliers binds=payables:supplier:read -> table.suppliers [page(25)]
  slot.drawer [Review-Before-Commit]:
    - live-dry-run: Dr/Cr balanced journal preview, affected records, reversibility, Cancel=safe-default
@craft-per-projection
  tokens:   packages/shared-ui/tokens.css [light+dark, primary>=7:1 AAA, meta/amber>=4.5:1 AA, no #000000, px/rem-only]
  states:   loading(>250ms/CLS=0/lock-submit), empty, partial(scoped-banner), toast(4s), banner, dirty-guard, stale-409, url-state
  keyboard: Cmd+K, Cmd+\, j/k, n, Escape, ?
  a11y:     WCAG-2.2-AA + >=44x44px primary targets + prefers-reduced-motion + aria-live + icon+text
  bans:     no-pills-on-tabs-or-queues, no-window-confirm, no-inline-handlers, no-unwired-chrome, no-prefilled-bank-release
@verify
  checks:   [downward-closure, landing-coverage-all-ideals, sod-disjoint-all-ideals, lookup-read-boundary, plane-isolation, data-scope-3-states, provenance-hash, banned-patterns]
