@meta
  id:         <module>.workbench
  dsl:        2.0.0
  version:    1.0.0
  status:     draft
  owner:      entry.erp
  updated:    2026-12-30
  sources:    [src/models/auth/permission-graph.js, src/models/erp/sod-conflict-matrix.js]
  output:     [apps/<module>/public/index.html, apps/<module>/public/<module>.js]
@graph-binding
  plane:      tenant
  module:     <module>
  sys-dep:    books [outbox posting only]
  roots:      [<module>:<resource>:read]
  data-scope: access_tier [general, payroll, banking, executive] -> mask restricted contra lines so visible Dr == Cr
@role-projections
  DUAL_DUTY_MAKER_CHECKER:
    maker:    landing=primary(DRAFT)
    checker:  landing=primary(PENDING_APPROVAL), soft-sod="Request Review"
    observer: landing=first-permitted, action-bar=COLLAPSED
  SINGLE_OWNER:
    solo-owner: detect-all-conflicts, show-disposition(MITIGATED|ACCEPTED|UNCONTROLLED), direct-post-with-Review-Before-Commit, self-review=NOT_INDEPENDENT
@slot-bindings workbench-4slot [monotone-collapse]
  shell:         tenant-auth [sidebar: default-fixed(240px), resizable(200..320px), collapsible(Cmd+\)]
  search:        topbar.command-palette(Cmd+K) [scoped: capabilities + access_tier]
  landing-order: [primary(<module>:<resource>:read)]
  slot.action-bar [collapse-if: 0 write caps | fixed-order]:
    - "+ New Record" binds=<module>:<resource>:create variant=primary -> drawer.create
  slot.queue-strip [kind: segmented-metric-tabs | BAN: pills]:
    - "Drafts" binds=<module>:<resource>:read filter=primary:DRAFT
  slot.tabs [kind: underline-tabs | BAN: pills | land: first-permitted]:
    - Primary binds=<module>:<resource>:read -> table.primary [page(25)]
@craft-per-projection
  tokens:   packages/shared-ui/tokens.css [light+dark, primary>=7:1 AAA, meta/amber>=4.5:1 AA, no #000000, px/rem-only]
  states:   loading(>250ms/CLS=0/lock-submit), empty, partial(scoped-banner), toast(4s), banner, dirty-guard, stale-409, url-state
  keyboard: Cmd+K, Cmd+\, j/k, n, Escape, ?
  a11y:     WCAG-2.2-AA + >=44x44px primary targets + prefers-reduced-motion + aria-live + icon+text
  bans:     no-pills-on-tabs-or-queues, no-window-confirm, no-inline-handlers, no-unwired-chrome
@verify
  checks:   [downward-closure, landing-coverage-all-ideals, sod-disjoint-all-ideals, lookup-read-boundary, plane-isolation, data-scope-3-states, provenance-hash]
