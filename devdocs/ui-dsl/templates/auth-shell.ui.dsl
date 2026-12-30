@meta
  id:         auth.shell
  dsl:        2.0.0
  version:    1.0.0
  status:     draft
  owner:      entry.erp
  updated:    2026-12-30
  sources:    [src/models/auth/permission-graph.js]
  output:     [apps/shell/public/login.html]
@graph-binding
  plane:      pre-auth
  module:     auth
  roots:      []
@role-projections
  PRE_AUTH:
    anonymous: centered-card(400..440px), stripped-nav, non-prod-amber-strip
@slot-bindings auth-card
  shell: pre-auth [no-sidebar, no-topbar]
  form:  username(autocomplete="username"), password(autocomplete="current-password", toggle-aria-pressed)
@craft-per-projection
  tokens: packages/shared-ui/tokens.css [light+dark, primary>=7:1 AAA, no #000000, px/rem-only]
  a11y:   WCAG-2.2-AA + <label for> + role="alert" + Enter-submit + prefers-reduced-motion
  bans:   no-window-confirm, no-inline-handlers, no-raw-401-errors
@verify
  checks: [plane-isolation, provenance-hash, banned-patterns]
