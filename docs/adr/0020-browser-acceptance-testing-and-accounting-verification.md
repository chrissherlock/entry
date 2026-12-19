# ADR-0020: Browser Acceptance Testing and Accounting Verification

- **Status:** Proposed
- **Date:** 2026-12-20
- **Tracks:** [Issue #208](https://github.com/chrissherlock/entry/issues/208)
- **Related:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0010](0010-transactional-outbox-and-financial-event-delivery-lifecycle.md), [ADR-0014](0014-correlated-request-tracing-and-execution-diagnostics.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)

## Context

Entry's unit, service, API, and integration tests provide important coverage, but they do not by themselves prove that a user can complete a workflow through the browser, that the browser is exercising the running application, or that the resulting operational state agrees with Entry.Books.

The Receivables debit-memo and late-fee workflows make this distinction material. A service test using a deterministic Books acknowledgement stub can validate Receivables state transitions, but it cannot establish that the actual Books service accepted the event, created the expected journal, and preserved agreement between the source-invoice subledger and the AR control account.

A browser test suite also introduces its own risks: accidental use of a developer or shared database, unsafe test-only authentication paths, non-deterministic fixtures, brittle DOM selectors, unbounded waits, leaked credentials, and diagnostic artifacts containing sensitive data. Without a documented architecture, these risks tend to be reintroduced independently by each test.

Entry therefore needs a durable testing contract that distinguishes browser acceptance from accounting integration evidence, makes isolation and authorization explicit, and defines what a complete financial workflow test must prove.

## Decision

### 1. Playwright is the browser-acceptance layer

Use repository-pinned Playwright Test with Chromium to drive the actual Entry browser application through a real Entry server process and HTTP interface.

Browser tests complement, and do not replace:

- unit tests for isolated functions;
- service tests for domain rules and transactional invariants;
- API and contract tests for HTTP and authorization boundaries;
- integration tests for databases, outbox delivery and service collaboration;
- accounting reconciliation tests for journals, subledger balances, control accounts and as-of reporting.

A test is evidence only for assertions it actually executes. A browser smoke test is not an accounting integration test. A service test with a stubbed Books acknowledgement is not evidence of real Books posting.

### 2. The browser runtime is disposable and isolated

The harness must start its own application process on loopback and use a unique disposable data directory for each runner. The run identifier and absolute data-directory path must be established by the Playwright runner and passed unchanged to the server, worker fixtures and teardown; worker processes must never derive a replacement path from their own process ID. It must not silently reuse an existing server or connect to a developer, staging or production database.

Startup and shutdown are bounded and observable. Readiness is established through the application's readiness endpoint, not an arbitrary sleep. The harness retains server logs and browser diagnostics on failure. Cleanup is restricted to the exact runner-owned directory and must fail closed if its path cannot be validated.

The initial implementation uses one worker and no retries. Parallel execution may be enabled only after fixtures and database isolation are demonstrated to be concurrency-safe. Retries must not conceal intermittent failures.

### 3. Authentication and authorization remain server-authoritative

Browser acceptance must use real server-recognised principals and the normal permission model. Test-principal provisioning must use the normal first-run setup, Catalog administration, system user and authentication APIs against the runner-owned disposable data directory. It must not add a test-only authentication route, write identity tables directly, mint synthetic sessions or disable authorization. Per-run passwords are cryptographically random and held in process memory. Entry generates the first-run setup token during catalog initialization, stores only its hash in the catalog, and writes the one-time raw token to `.first-run-setup-token` in the isolated data directory with owner-only permissions. The fixture reads that file, verifies its permissions, submits the token through normal first-run setup, and never logs or copies it into artifacts. The fixture receives the runner-owned absolute data-directory path through Playwright project configuration rather than reconstructing it inside the worker.

Tests must not introduce a production authentication bypass, trust caller-supplied actor identity, disable permission checks, or use UI visibility as proof of authorization. Separation-of-duties tests must attempt the forbidden operation at the HTTP boundary as well as inspect the UI.

Secrets and real customer or financial data must not be committed or leaked into logs, traces, screenshots, video or CI artifacts.

### 3.1 Deterministic fixture provisioning

The initial fixture uses the production first-run setup contract and authenticated
administration APIs rather than test-only identity shortcuts:

1. Start Entry with the runner-owned disposable data directory. Entry generates
   its first-run setup token, stores only the token hash in the catalog, and
   writes the raw one-time token to `.first-run-setup-token` with owner-only
   permissions.
2. Confirm that the fresh catalog requires first-run setup, read the token from
   that exact runner-owned file, verify its permissions, and submit it to
   `POST /api/v1/auth/setup`.
3. Use the resulting Catalog Administrator session to create a disposable ERP
   with Receivables enabled and a system administrator.
4. Sign in to the ERP using Admin Duty and create distinct preparer, approver
   and read-only users through `POST /api/v1/users`, assigning their module
   grants through the normal ERP grant model.
5. Authenticate each principal through the ordinary operator login endpoint
   and verify its identity and denied administrative access.

Passwords and the setup token are generated from cryptographically secure
random bytes for each runner. They remain in process memory and are never
written to logs or diagnostic artifacts. The setup token is delivered to the
server only through its supported runtime configuration and consumed by the
normal setup endpoint. The fixture is worker-scoped while the runner uses one
worker and one isolated catalog. The same runner-owned data-directory path is
passed explicitly to the worker fixture. Parallel workers require separate data
directories and independent fixture instances.

This deliberately tests the real authentication and permission path without
creating a production bypass. The fixture currently establishes identity and
tenant state only; it does not yet create Receivables documents or prove Books
posting.

### 3.2 Catalog inventory authorization acceptance

The browser suite also verifies the separate Catalog Admin security boundary
introduced for the catalog-wide database inventory. The fixture provisions a
Catalog Administrator session and a catalog-owned bearer credential with the
single `catalog.systems.read` scope. The browser test exercises the actual
Catalog Admin inventory screen and makes direct HTTP requests to prove that:

- a Catalog Administrator session can read the inventory;
- the scoped bearer can read only the inventory endpoint;
- anonymous requests, ordinary ERP administrator sessions and valid tenant-scoped integration bearers are denied;
- the scoped bearer cannot list or manage credentials or mutate ERP systems;
- token creation reveals the secret once, list responses omit it, and revocation
  immediately prevents further inventory access;
- the inventory response omits filesystem paths, filenames and credential data.
- browser trace, screenshot and video capture are disabled for this test because
  its one-time bearer secret and authenticated cookies must not enter CI artifacts.

This is distinct from tenant RBAC. Catalog-wide authority is not inferred from
ERP System Administrator, Admin Duty or module permissions. The test uses
server-issued sessions and the catalog credential store; it does not add a
test-only authentication route or seed identity rows directly.

### 4. Financial acceptance requires the real Books boundary

For acceptance of a financial workflow, the scenario must drive the real Receivables outbox and actual Books API/service. It must inspect the resulting Books journal and authoritative subledger/Books balances. A mocked Books acknowledgement may be used in lower-level service tests, but must be explicitly labelled as such and cannot satisfy this acceptance criterion.

The first complete vertical slice is Receivables debit memos and late fees. It must exercise preparer and independent approver identities, validation and rejection paths, idempotent submission, outbox retry/failure behaviour, actual Books posting, and source-invoice balance projection.

### 5. Accounting evidence is movement-based and reconciled

Financial acceptance scenarios must define a deterministic opening state and expected movements, then verify the final state. At minimum, the Receivables scenario must include multiple adjustments, partial credit memos, cash applications and write-offs.

Assertions use exact integer-cent amounts and stable source-document, event and journal references. They verify that:

- pending, rejected and failed adjustments do not alter posted source-invoice or Books control balances;
- successful Books posting changes the source invoice exactly once;
- adjustment documents remain zero-balance details, not independent receivables;
- duplicate delivery cannot create a second journal or apply a movement twice;
- aging attributes movements to the source invoice and its due-date bucket;
- customer/group exposure neither double-counts nor omits pending commitments;
- reconstructed subledger balances reconcile with the relevant Books AR control account for the same ledger and as-of date.

A successful HTTP response or delivered outbox status alone is insufficient evidence.

### 6. Browser tests assert user outcomes using stable semantics

Tests prefer accessible roles, labels and names. A `data-testid` is permitted only when an accessible locator is unavailable or ambiguous. CSS classes, DOM depth, positional selectors and framework-generated attributes are not stable contracts.

Tests use bounded waits for observable conditions, not arbitrary sleeps. They assert both successful and negative outcomes, are independent of execution order, and create or use explicitly documented fixtures.

### 7. CI evidence and documentation are part of the contract

The browser suite runs as a distinct CI job from the existing Node.js suite. It uses the official Microsoft Playwright container image pinned to the same version as the repository's Playwright package (`mcr.microsoft.com/playwright:v1.57.0-noble` for `@playwright/test` 1.57.0), avoiding runtime browser downloads from the Playwright CDN. The job installs the repository Node version, verifies that Chromium can launch headlessly before starting Entry, runs against a fresh isolated application, and uploads diagnostics even on failure. The hosted runner is pinned to Ubuntu 24.04 rather than tracking a moving `ubuntu-latest` target. The container image and npm package versions must be updated together.

The browser testing guide is the operational reference for installation, execution, isolation, security, selectors, diagnostics, CI and scenario coverage. Each acceptance report or PR must identify the journeys executed, roles exercised, whether Books was real or stubbed, journals and balances inspected, exact commit/CI evidence, and remaining gaps.

## Test architecture

```mermaid
flowchart TB
    subgraph BrowserAcceptance["Browser acceptance"]
      PW["Playwright test runner"]
      CH["Chromium browser"]
      UI["Entry browser application"]
      PW --> CH --> UI
    end
    subgraph EntryRuntime["Isolated Entry runtime"]
      HTTP["HTTP routes and middleware"]
      AUTH["Authentication and permissions"]
      DOMAIN["Receivables domain services"]
      DB[("Disposable tenant and catalog databases")]
      OUTBOX["Transactional outbox"]
      HTTP --> AUTH --> DOMAIN
      DOMAIN <--> DB
      DOMAIN --> OUTBOX
    end
    subgraph Accounting["Authoritative accounting boundary"]
      DISPATCH["Shared outbox dispatcher"]
      BOOKS["Actual Entry.Books API/service"]
      JOURNAL[("Books journal and control balances")]
      DISPATCH --> BOOKS --> JOURNAL
    end
    UI --> HTTP
    OUTBOX --> DISPATCH
    PW -. "assert UI, API-visible state and evidence" .-> UI
    PW -. "inspect authorised test evidence" .-> JOURNAL
```

The diagram shows the target complete acceptance path. The initial Playwright smoke test currently covers process readiness and browser-shell delivery only; it does not yet provision principals, submit Receivables transactions or connect the Books boundary.

## Test evidence boundaries

| Test layer | May use a stub? | What a pass establishes |
| --- | --- | --- |
| Unit/service | Yes, where dependency isolation is the purpose | The tested local rule or state transition |
| API/contract | Controlled test doubles for external boundaries | The tested HTTP contract and validation behaviour |
| Browser smoke | No application/API mock for the page under test | The real server starts and serves the browser application |
| Browser workflow acceptance | No mocked Entry routes or authorization | The user journey and server-enforced permissions work |
| Accounting integration acceptance | **No mocked Books acknowledgement** | Actual Books posting and the asserted accounting reconciliation |

## Consequences

### Positive

- Browser-visible workflow failures are distinguished from domain and accounting failures.
- Disposable runtime boundaries reduce accidental data contamination.
- Authorization and maker/checker checks are exercised at the server boundary.
- Accounting acceptance is based on real journals and reconciled balances, not a successful UI notification.
- CI artifacts and the guide provide reproducible evidence for reviewers and future maintainers.

### Costs and constraints

- Browser CI takes longer and requires browser binaries and operating-system dependencies.
- Deterministic identity, tenant, ledger and chart-of-account fixtures require deliberate implementation.
- Real Books integration scenarios need controlled service startup and reliable cleanup.
- Artifacts require retention and access controls because traces and screenshots can expose application data.
- Serial execution limits throughput until fixture isolation is proven.

### Follow-on work

Issue #208 tracks the staged implementation: establish the harness; add deterministic test principals and Receivables browser journeys; connect the actual Books service; then implement the multi-document reconciliation scenario and publish CI evidence. This ADR remains Proposed until the architecture and its required safeguards are reviewed and accepted.
