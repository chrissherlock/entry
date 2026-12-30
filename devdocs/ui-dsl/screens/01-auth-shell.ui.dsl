@meta
  id:         auth.shell
  dsl:        2.0.0
  version:    1.0.0
  status:     approved
  owner:      entry.erp
  updated:    2026-12-31
  sources:    [src/models/auth/permission-graph.js, docs/specs/entry-ux-dag-projection-dsl-spec.md]
  output:     [apps/shell/public/login.html]
@graph-binding
  plane:      pre-auth
  module:     auth
  roots:      []
@role-projections
  PRE_AUTH:
    anonymous: centered-card(400..440px), stripped-nav, non-prod-amber-strip, preserved-username-on-error
@slot-bindings auth-card
  shell: pre-auth [no-sidebar, no-topbar, no-tenant-switcher, no-catalog-links]
  banner: env-warning [Testing/Development full-width amber strip]
  form:
    - username(label-for, autocomplete="username", required)
    - password(label-for, autocomplete="current-password", toggle-aria-pressed)
    - submit(Enter-submit, lock-on-flight, role="alert" calm error banner)
@craft-per-projection
  tokens: packages/shared-ui/tokens.css [light+dark, primary>=7:1 AAA, meta/amber>=4.5:1 AA, no #000000, px/rem-only]
  states: loading(>250ms/CLS=0/lock-submit), error(calm-inline-alert, no-raw-401), session-expired, first-time-setup
  a11y:   WCAG-2.2-AA + >=44x44px primary targets + <label for> + role="alert" + Enter-submit + prefers-reduced-motion
  bans:   no-window-confirm, no-inline-handlers, no-raw-401-errors, no-shared-accounts, no-prefilled-credentials
@verify
  checks: [plane-isolation, provenance-hash, banned-patterns]
