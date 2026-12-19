# Playwright browser tests

## Purpose and boundaries

Playwright is the browser-acceptance layer for Entry. It starts a real Entry
server process with a disposable SQLite catalog and system-data directory,
then drives a real Chromium browser against that process.

These tests are separate from:

- Node unit and service tests;
- API and contract tests;
- domain integration tests;
- Books accounting integration and ledger-reconciliation tests.

A browser test passing does **not** prove that an adjustment has posted to
Books or that subledger balances reconcile. The initial smoke test proves only
that an isolated Entry process becomes live and ready and serves the browser
application. Receivables maker/checker journeys and real Books integration are
subsequent acceptance slices; they must use real server-side authorization and
the actual Books service, not mocked acknowledgements.

## Prerequisites

- Node.js version specified by `.nvmrc` (Node 22 or later).
- npm.
- Playwright Chromium and its host dependencies.

Install dependencies and Chromium:

```bash
npm ci
npx playwright install --with-deps chromium
```

## Run

Run the browser suite:

```bash
npm run test:e2e
```

Run with the Playwright UI:

```bash
npm run test:e2e:ui
```

The default server URL is `http://127.0.0.1:4173`. Override it with
`ENTRY_E2E_PORT` when a different local port is required. The test runner
starts its own server and deliberately does not reuse an existing process.
Do not point the suite at a developer, staging, or production database.

## Isolation and lifecycle

Each Playwright runner uses a process-specific data directory under
`.tmp/`. The server is started with `NODE_ENV=test`, a loopback-only bind,
and that dedicated `DATA_DIR`. Startup is bounded by a 120-second readiness
timeout against `/readyz`; individual tests and browser actions also have
bounded timeouts. The server wrapper forwards termination and waits for the
Node process to exit. Global teardown removes only the process-specific test
data directory.

The server log is written under `.artifacts/playwright/`. Playwright retains
a trace, screenshot and video on failure, and writes an HTML report. These
paths are ignored by Git.

## CI

The `browser-e2e` job installs the locked npm dependencies, installs
Chromium, and runs `npm run test:e2e` in a separate job from the existing
Node test suite. It uploads `test-results/`, `playwright-report/`, and
`.artifacts/playwright/` even when the test job fails. CI artifacts are
retained for 14 days.

## Selector and assertion contract

Prefer Playwright's accessible role, label and name locators. Use a
`data-testid` only when a stable semantic locator is not available. Avoid
CSS classes, positional selectors and assumptions about DOM nesting.
Assert visible user outcomes and persisted business state; do not make the
component tree the contract.

## Current coverage and next slices

The initial test checks the live and ready probes and loads the actual browser
shell. It intentionally does not create test users or weaken production
authentication.

Next acceptance work must add deterministic test-principal provisioning for
a preparer, independent approver and read-only user; then exercise debit-memo
creation, validation, pending state, self-approval denial, independent
approval, late-fee policy/assessment/review and error handling. A separate
integration fixture must drive the outbox through the actual Books API/service
and reconcile journals, source-invoice balances, aging and AR control balances
across adjustments, partial credits, cash applications and write-offs.
