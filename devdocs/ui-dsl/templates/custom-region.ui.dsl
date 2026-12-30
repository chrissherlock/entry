@custom-region <region-id>
  binds:      <module>:<resource>:<action>
  impl:       apps/<module>/public/<widget>.js
  kind:       <canvas-kind>
  invariants: [keyboard-navigable, aria-live, focus-restore, light+dark-tokens, prefers-reduced-motion, csp-strict]
  controls:   [<control-list>]
  states:     [loading, empty, warning, stale-409]
