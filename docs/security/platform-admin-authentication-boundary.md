# Platform Catalog Administrator Authentication Boundary (#1080)

- **Assessment date:** 2027-01-01
- **Decision record:** [ADR-0039](../adr/0039-platform-admin-authentication-endpoint-separation.md)
- **Scope:** Public tenant application entrypoint, v2 Auth Shell, Catalog Administrator authentication/session routes and deployment/routing configuration.

## Current source/deployment inventory (baseline before #1080)

- **Public HTML and Auth Shell UI:** `public/index.html` contained the shared Auth Shell card and an `#auth-mode-tabs` control with both `ERP System` and `Catalog Admin` tabs. `public/app.js` selected `mode: 'catalog'` and posted it to `/api/v1/auth/login`; `applyEmptyCatalogState()` auto-switched an empty multi-database deployment to the Catalog Admin tab.
- **Mixed authentication endpoints:** `src/controllers/auth.js` handled both tenant and Catalog login/setup/me/logout on `/api/v1/auth/*`; `mode: 'catalog'` selected `catalog.loginCatalogAdmin()` and issued a `catalog.<token>` session in the shared `entry_session` cookie (`src/app.js` `parseScopedCookie`/`setSessionCookie`).
- **Catalog admin API/page:** `/systems` served `public/systems.html`, and Catalog admin APIs were served under `/api/v1/catalog/*`. `public/systems.js` used `/api/v1/auth/me` and `/api/v1/auth/logout`.
- **Server/deployment surface:** `src/index.js` started one Express listener using `HOST`/`PORT`; `src/app.js` mounted static `public/` assets and API routes on the same origin. `validateRuntimeConfig()` in `src/runtime.js` validated listener/proxy settings but had no platform-admin/tenant hostname boundary.
- **Reachability assumption:** Source-level exposure was confirmed; live DNS/TLS/reverse-proxy exposure was not observable from the repository and was treated as unverified. No active compromise was asserted.

## Tenant/platform authentication flow trace

1. **Tenant sign-in:** `POST /api/v1/auth/login` (without `mode: catalog`) resolves the selected system and calls the tenant system's `ctx.auth.login()`, issuing a `sys.<slug>.<token>` session. The tenant session is accepted only by tenant-scoped routes/contexts.
2. **Catalog sign-in (before):** the same endpoint with `mode: 'catalog'` called `catalog.loginCatalogAdmin()`, minted a Catalog Admin session and wrote `catalog.<token>` into the shared `entry_session` cookie; browser/client routing then redirected to `/systems`.
3. **Catalog middleware:** multi-database request authentication parsed the cookie prefix (`catalog.` vs `sys.<slug>.`) in `src/app.js`; `req.catalogUser` and `req.user` are separate authority planes, and `requireAuth()` rejects Catalog Admin sessions from tenant APIs (`CATALOG_ADMIN_NOT_TENANT_PRINCIPAL`).
4. **Trust boundary:** the missing boundary was the public endpoint presenting platform-admin authentication and serving platform admin paths with only UI-level separation, rather than a host-gated platform endpoint and separate session cookie.

## Implemented separation (post-#1080)

- **Host classification:** `src/models/auth/platform-admin-endpoint.js` parses/validates Host values and classifies platform vs tenant requests. Production multi-database mode requires `ENTRY_CATALOG_ADMIN_HOST`; optional `ENTRY_TENANT_HOST` makes unknown hosts fail closed with HTTP 421. Shared loopback development mode is the only compatibility fallback.
- **Platform surface:** `GET /platform-admin` serves `public/platform-admin.html`; `public/platform-admin.js` uses `/api/v1/platform-admin/auth/setup-status`, `/setup`, `/login`, `/me` and `/logout`. Platform admin auth routes are mounted under `/api/v1/platform-admin` and restricted to Catalog Administrator login (`mode: catalog`).
- **Tenant surface:** `public/index.html` has no Catalog Admin tab; `public/app.js` no longer offers Catalog login or auto-switches to Catalog mode; tenant auth endpoints reject `mode: catalog` and multi-database `/api/v1/auth/setup`; `/platform-admin`, `/systems`, platform scripts and `/api/v1/catalog/*` are rejected on the tenant endpoint.
- **Platform surface allowlist:** platform host exposes only platform admin/auth pages/APIs, required shared assets, health probes and `/api/v1/catalog/*`; tenant routes/assets such as `/erp`, `/app.js`, `/api/v1/auth/systems` and `/settings` return `PLATFORM_ADMIN_SURFACE_ONLY`. Legacy `/api/v1/auth/{login,setup,logout,setup-status}` are rejected on configured platform endpoints in favour of the dedicated paths.
- **Cookies/sessions:** platform Cookie `entry_catalog_admin_session` is host-only (`HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` on HTTPS, no `Domain`); tenant cookie `entry_session` remains `SameSite=Lax`. Platform cookie is ignored on tenant host; tenant cookie cannot authenticate platform routes. Logout clears both cookies with `Max-Age=0`.
- **CSRF/origin:** existing same-origin validation applies to state-changing platform API calls; CORS is not treated as authorization.
- **Runtime config:** `validateRuntimeConfig()` validates optional hostnames, rejects schemes/ports/paths/identical hosts and requires `ENTRY_TENANT_HOST` to be paired with `ENTRY_CATALOG_ADMIN_HOST`; `src/index.js` passes the values to `createApp()`.
- **Documentation:** ADR-0039, `SECURITY.md`, `docs/deployment-configuration.md`, `deploy/entry.env.example`, the UX DSL spec/guide and UX architecture spec are updated.

## Threat model and required properties

| Asset / abuse case | Required property | Implemented control / evidence |
|---|---|---|
| Platform admin login exposed through tenant entrypoint | Tenant endpoint must never render or serve Catalog Admin authentication | Removed Auth Shell tab/setup path; tenant host rejects platform paths and Catalog login/setup with `PLATFORM_ADMIN_ENDPOINT_REQUIRED`; integration test checks HTML absence. |
| Direct URL or path-only bypass to platform login | Platform auth must require the dedicated endpoint identity, not a hidden link | Host classifier requires configured platform host; tenant `/platform-admin`, `/systems`, scripts and APIs fail closed; path-only same-origin assumption rejected in ADR-0039. |
| Host-header/routing confusion, ambiguous or unexpected Host | Unrecognized/ambiguous host must fail closed | Validated Host parsing; configured admin/tenant host classification; optional tenant host causes 421 `MISDIRECTED_REQUEST`; dedicated auth routes closed on legacy paths. |
| Cross-plane session crossover / cookie bleed | Platform and tenant sessions must be independently scoped and not accepted across boundaries | Separate cookie names/attributes, host-only/no `Domain`, platform cookie only parsed on platform host, tenant cookie rejected/ignored for platform auth; tests cover platform cookie on tenant `/auth/me` and anonymous platform `/auth/me`. |
| Token/session authority confusion | Platform session cannot establish tenant authority and vice versa | Separate `req.catalogUser` vs `req.user` paths, host-bound session parsing, platform-only login mode; existing tenant `requireAuth` rejection plus new tests. |
| CSRF / forged origin on platform mutation | State-changing platform requests must validate origin/CSRF | Existing `enforceCsrfProtection`; test rejects cross-origin logout with `CSRF_ORIGIN_MISMATCH`, accepts same-origin with required header. |
| Tenant-to-platform privilege escalation | Tenant user/session/API cannot reach platform endpoints | Platform paths rejected on tenant host; `/api/v1/catalog/*` blocked on tenant host; Catalog Admin auth is separate plane. |
| Platform-to-tenant data access | Platform endpoint must not serve tenant application routes/assets or silently establish tenant session | Platform surface allowlist rejects `/erp`, `/app.js`, `/api/v1/auth/systems`, `/settings`; platform cookie not accepted as tenant auth. |
| Misconfiguration / exposed admin endpoint | Production must fail closed when boundary is unconfigured | Production multi-db platform paths return 503 `CATALOG_ADMIN_ENDPOINT_NOT_CONFIGURED`; runtime config validates host values; test covers unconfigured production. |
| Operational failure / outage / recovery | Operator must have documented TLS/DNS/proxy, health, unavailable endpoint, backup/restore and break-glass plan | Operational requirements documented in ADR-0039 and `docs/deployment-configuration.md`; app-level fail-closed/health behavior verified in tests; real DNS/TLS/reverse-proxy/DR checks remain operator-owned deployment verification (environment limitation below). |

## Network restriction policy decision

Hostname separation is a routing and browser-origin/session boundary, not network privacy. Public DNS or internet-facing ingress may still make the platform endpoint reachable. The deployment decision is:

- Default local operation keeps the server bound to loopback (`HOST=127.0.0.1`).
- Any LAN/public exposure requires TLS termination at a trusted reverse proxy/edge plus explicit ingress policy. Where threat assessment warrants, layer private ingress, VPN or IP allowlisting; this is not assumed automatically and must be recorded in the operator deployment configuration.
- Break-glass/emergency access must use the configured platform endpoint and audited Catalog Administrator credentials; no tenant path bypass is permitted. Backup/restore and outage procedures must preserve the host boundary and fail closed if the platform hostname is unconfigured.

## Deployment and operational verification limitations

- Local/automated verification covers application host classification, surface allowlists, cookie/session isolation, CSRF, production fail-closed configuration and runtime config validation (`test/integration/catalog/platform-admin-endpoint-isolation.test.js`, `test/unit/shared/runtime-config-health.test.js`).
- Real DNS/TLS certificates, reverse-proxy rewrite/Host forwarding, firewall/VPN/IP allowlist rules and physical/logical server separation are deployment-environment checks and cannot be executed in the repository test environment. The deployment operator owns those checks using the ADR and deployment configuration checklist.
