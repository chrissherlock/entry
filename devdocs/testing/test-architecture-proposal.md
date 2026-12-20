# Entry test-suite architecture proposal

**Status: proposal for discussion — not approved for implementation.**

This proposal follows the first-pass audit of all 138 Node test files and the four Playwright browser/support files. It is intended to establish clear ownership and test-layer boundaries before moving or consolidating tests. It does not authorize deletion or weakening of existing coverage.

## 1. Design principles

1. **Production ownership is explicit.** A Books invariant belongs to Books; a satellite module owns its own domain and persistence invariants; cross-module behavior has an explicit integration owner.
2. **Test layer is visible.** Pure calculation/policy tests, database/service tests, HTTP tests, cross-module tests, architecture checks and browser acceptance are distinguishable.
3. **Legacy status is explicit.** A legacy test is retained while its model, route, migration or supported compatibility contract remains in service. Similar modern module names do not establish redundancy.
4. **Assertions protect named invariants.** A test name describes the behavior and failure mode, not only an issue number or historical implementation phase.
5. **Shared fixtures remove mechanics, not domain setup.** Extract only repeated setup/teardown whose semantics are genuinely equivalent.
6. **CI grouping follows evidence.** Keep the full suite on every PR while it remains fast. Do not trade coverage for a speculative runtime saving.
7. **No arbitrary coverage percentage.** Establish a module-level baseline and identify critical untested branches before introducing thresholds.

## 2. Proposed repository layout

```text
test/
  helpers/
    http-server.js
    # Add only proven shared helpers; no general-purpose fixture framework.

  unit/
    books/
      accounting/
      auth/
      finance/
    modules/
      payables/
      receivables/
      payroll/
      stock/
      assets/
      treasury/
      tax/
      projects/
      investments/
      loans/
      leasing/
      core/

  integration/
    books/
      accounting/
      reconciliation/
      reporting/
    modules/
      <module>/
    cross-module/
      layer1/
      layer2/
      layer3/
      layer4/
      outbox/
      control-account-reconciliation/

  contracts/
    api/
    events/
    manifests/

  architecture/
    module-registry/
    domain-ownership/
    security-boundaries/
    docs-governance/

  migrations/
    books/
    catalog/
    modules/
    backup-restore/

  legacy/
    books/
    operational-retirement/
    module-compatibility/

tests/
  browser/
    fixtures/
    *.spec.js
```

This is a proposed destination, not a prescribed one-test-per-file structure. A test can remain in a cohesive domain suite when its setup and assertions belong together. The inventory should record the exact layer and owner even when a file is not moved.

### Why this layout

- The current root-level test directory mixes pure functions, SQLite services, HTTP routes, cross-module posting, schema checks and source-text architecture checks.
- A domain-only layout would still hide the difference between a pure calculation and a real Books/outbox integration.
- A layer-only layout would make a module's complete test coverage difficult to discover.
- Legacy compatibility and migrations cut across layers, so they are explicit top-level categories with layer/owner recorded in metadata.
- Browser tests remain under Playwright's existing tests/browser structure.

## 3. Test responsibilities and required evidence

| Layer | What it proves | Examples from the current suite |
|---|---|---|
| Unit | Deterministic arithmetic, parsing, policy and state transition behavior without external resources. | Investment precision, GST tax-point engine, payroll gross-to-net, role mapping and conflict policy. |
| Service/database integration | Domain service behavior against its real SQLite schema, constraints and transactions. | Receivables lifecycle, Treasury statement evidence, Assets register, Investments FIFO lots, Catalog audit chain. |
| HTTP/API integration | Authentication, tenant/system context, permissions, request validation, status/error contract and response serialization. | Receivables HTTP, service-token scope, onboarding APIs, posting-rule admin routes. |
| Cross-module integration | Real producer → outbox → Books command/event acceptance → journal/control-account reconciliation, including rejection/replay. | Layer 1–4 workflows, shared outbox adapters, control-account tie-out. |
| Contract | OpenAPI, manifests, event schemas, version compatibility and canonical module identifiers. | OpenAPI contract, module manifests, compatibility matrix and event producer contract. |
| Architecture/governance | Deliberate repository boundaries, module ownership, registration and forbidden dependencies. | Domain ownership, module lifecycle governance, registry aliases, source/CSP contracts. |
| Migration/legacy | Upgrade, backup/restore, migration parity, deprecation, write-freeze and safe retirement. | Catalog versioning, legacy Books compatibility, operational retirement stages. |
| Browser acceptance | Rendered user journeys, real browser interaction and browser/API integration. | Catalog read-token UI and Receivables maker/checker workbench. |

A higher layer should not repeat every lower-layer assertion. It should prove the additional boundary it owns.

## 4. Ownership model

| Owner | Owns | Does not own |
|---|---|---|
| Books core | Journal invariants, period locks, account controls, Books DB migrations, Books audit and reporting. | Satellite operational state that is authoritative in a module DB. |
| Satellite module | Its schema, domain rules, service/API behavior, outbox production and module-specific reconciliation projection. | Authority to post arbitrary journal lines directly into Books. |
| Shared platform | Auth/permission framework, ERP context, module registry, shared outbox, tracing, Catalog, runtime and cross-module contracts. | Duplicating each module's business calculations. |
| Cross-module integration | Producer-to-Books lifecycle, tenant/system context, rejection/replay, control-account tie-out and end-to-end recovery. | Replacing detailed module unit/service tests. |
| Legacy compatibility | Still-supported Books routes/models, data migration, deprecation/write-freeze and retirement proof. | New feature development once the canonical owner is established and cutover is complete. |
| Browser acceptance | Selected high-value user workflows and rendered UI behavior. | Re-running all service and API edge cases in a browser. |

The inventory should include an owner field such as books-core, entry.assets, entry.receivables, shared-platform, cross-module, legacy-books or browser-acceptance.

## 5. Naming and suite conventions

- Use behavior-oriented filenames, for example receivables-credit-memo-lifecycle.test.js, treasury-statement-import-replay.test.js, books-period-lock-reversal.test.js.
- Keep issue numbers in comments or test descriptions where they preserve provenance; do not make them the only explanation of the invariant.
- Replace historical Phase 1–10 names only after the underlying legacy/canonical owner is clear.
- A file may contain multiple tests when they share a domain boundary and fixture. Split when it mixes unrelated owners/layers or makes failures hard to localize, not simply because it is long.
- Preserve distinctive test titles and assertion intent during mechanical moves. Refactor test bodies separately from file relocation.

## 6. Shared fixture policy

### First candidate: HTTP server startup

Ten files repeat near-identical startServer(app) functions using either app.listen or http.createServer(app). A shared helper should standardize the returned object:

```js
const server = await startTestServer(app);
t.after(async () => {
  await server.close();
});
// server.baseUrl
```

The helper should own only listener startup and listener closure. It must not implicitly close a Catalog, database, worker or application-specific resource; each test owns cleanup ordering for those resources.

### Other fixtures

- Use t.after or try/finally so cleanup executes after assertion failures.
- Prefer fixed dates or injected clocks where the behavior under test is not “current date.”
- Keep temporary directory ownership explicit and remove only the exact directory created by the test.
- Keep database fixtures small and domain-specific; do not add a generic fixture DSL.
- Use deterministic IDs and local fake services for retry/failure injection. Avoid external network dependencies in Node tests.
- Keep browser fixture credentials ephemeral and preserve the current prohibition on trace/video/screenshot retention without a redaction review.

## 7. Execution strategy

### Pull requests

Continue running all Node tests and browser acceptance on every PR. The measured first diagnostic run completed the overall CI workflow in 119 seconds; there is no evidence yet that moving tests to separate files or reducing PR coverage would improve feedback time.

### Diagnostics

Keep per-file isolated execution as a diagnostic layer, not as a substitute for the full suite. Once tests move into subdirectories, update scripts/ci-diagnose-test-files.sh from find test -maxdepth 1 to recursive discovery. Verify that each test is included exactly once.

### Focused checks

The shared-outbox and Receivables suites currently run three times on a successful PR: focused step, isolated diagnostic stage and full suite. Retain them until several CI runs quantify the early-feedback benefit and execution cost.

### Scheduled/release tests

Do not move tests out of PR CI yet. If runtime later warrants tiers, use measured evidence:
- fast unit/contract group;
- full Node integration group;
- Playwright acceptance group;
- expensive OCR/backup/restore stress or long-running resilience group, only if identified by timing and reliability data.

Critical accounting, authorization, idempotency, outbox, audit, migration and recovery tests remain PR gates.

## 8. Coverage and mutation strategy

1. Collect baseline coverage by production module and test layer.
2. Map critical invariants to at least one behavioral assertion and identify which production guard it exercises.
3. For high-risk guards, use mutation-oriented reasoning: if the guard is removed or inverted, does the test fail?
4. Prefer targeted branch coverage around accounting rounding, authorization deny paths, idempotency conflicts, transaction rollback, outbox replay, audit immutability and tenant isolation.
5. Introduce thresholds only after baseline and source ownership are understood. Do not use one global percentage as a proxy for accounting correctness.

## 9. Current decisions and deferred work

- No broad test deletion or consolidation is approved.
- PR #246 remains a draft candidate only. Its two mechanically extracted test bodies are preserved, but the grouping is not approved.
- The first ledger.test.js review shows 56 tests across core Books, reports/OCR, accounting phases, legacy operational models, Catalog, tutorial, UI and deployment. Do not split it wholesale. Confirm the legacy support/retirement state and choose slices that align with the final ownership model.
- The ten repeated HTTP startup helpers are a genuine low-risk fixture candidate, but should be migrated only after the helper contract and target location are agreed.
- Asset depreciation replay is tracked as a separate high-priority finding in #247.
- Loan's generic HTTP outbox enqueue/dispatch routes appear to expose trusted event production to ordinary module operators; tracked as #248.
- Payables adapter conformance and rejection/replay remain under #129; Payroll's persisted run/state/outbox lifecycle remains under #131; Stock satellite sale/count coverage remains under #140.
- The inventory and invariant matrix are the source of truth for the remaining assertion-level review.

## 10. Decisions required before implementation

1. Approve or amend the hybrid directory structure.
2. Confirm whether legacy Books compatibility tests live in a dedicated legacy/ tree or remain alongside Books integration tests with lifecycle metadata.
3. Agree the shared HTTP helper contract and cleanup ownership.
4. Agree whether the current 119-second CI baseline justifies keeping all Node tests on every PR (recommended: yes).
5. Decide when coverage instrumentation is introduced; recommendation: after assertion-level audit, before thresholds.
