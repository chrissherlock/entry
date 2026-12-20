## Summary

<!-- What changed and why? -->

## Behaviour and invariants

- **Expected behaviour:**
- **Invariant(s) protected:**
- **Domain/module owner:**
- **Authoritative enforcement boundary:**

## Test strategy and evidence

<!-- Explain why these test layers prove the changed behaviour. Link the invariant matrix where appropriate. -->

| Test layer | Test file(s) | Invariant / scenario proved | Result |
|---|---|---|---|
| | | | |

- **Independent expected result / fixture source:**
- **Negative, boundary and failure/recovery cases considered:**
- **Commands run and actual results:**

```text
# e.g. node --test test/<relevant-test-file>.test.js
# npm run test:accounting
# npm test
# npm run test:e2e
```

## Regression prevention and diagnostics

- **Root cause (for a bug fix):**
- **Why existing tests/controls missed it:**
- **Regression test added or strengthened:**
- **Prevention/detection improvement, or why none is warranted:**

## Documentation and consolidation

- [ ] Test-suite inventory updated where suite classification/ownership changed.
- [ ] Invariant matrix updated where evidence or enforcement changed.
- [ ] Existing meaningful assertions and distinct enforcement boundaries preserved.
- [ ] Documentation, API/contract examples and implementation remain consistent.

## Review checklist

- [ ] Tests exercise the production enforcement boundary, not only a helper or mock.
- [ ] Expected values are independent of the implementation under test.
- [ ] Monetary precision, rounding, dates, timezones and IDs are deterministic where relevant.
- [ ] Cleanup is registered immediately after low-level resource acquisition, before schema/seed/service setup; multiple resources close independently in reverse dependency order.
- [ ] HTTP tests await listener readiness and server shutdown; use ephemeral ports and the shared helper where available.
- [ ] Fixtures, databases, servers, workers and temporary resources are isolated and cleaned up.
- [ ] Simulated dispatch, static contracts and source checks are not overclaimed as consumer persistence, live API or rendered-browser evidence.
- [ ] Focused tests and required full CI checks passed on the latest PR commit.

See [Entry testing methodology](../devdocs/testing/test-methodology.md) for the required approach. If an item is not applicable, explain why rather than silently omitting it.
