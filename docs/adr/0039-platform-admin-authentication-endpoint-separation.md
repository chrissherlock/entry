# ADR-0039: Platform Catalog Administrator Authentication Endpoint Separation

- **Status:** Accepted & Implemented
- **Date:** 2027-01-01
- **Related ADRs:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0021](0021-catalog-database-inventory-and-read-api.md), [ADR-0022](0022-durable-catalog-security-audit-events.md), [ADR-0028](0028-cross-module-service-authentication-and-credential-lifecycle.md), [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md)
- **Tracked issue:** [#1080](https://github.com/chrissherlock/entry/issues/1080)

## Context

The v2.0 Auth Shell initially presented Catalog Administrator sign-in beside tenant ERP sign-in on the ordinary public application entrypoint. Platform Catalog authority is a separate authority plane, but presenting its authentication surface on the tenant endpoint couples platform authentication discovery and browser origin to the tenant application surface. Hiding a tab, link or client-side route is not a security boundary.

The system must remain operable in the supported loopback development/test environment and in multi-database production deployments with an independently addressable platform-administration hostname. A separate hostname or origin is preferred; physical server separation is not mandatory if a dedicated listener or reverse-proxy/edge boundary enforces the same isolation. Hostname separation alone does not make the endpoint network-private because public DNS/ingress can still make it internet-reachable.

## Decision

1. **Separate platform-administration endpoint.** In multi-database mode, platform Catalog authentication and administration surfaces are served only through `/platform-admin` and `/api/v1/platform-admin/auth/*` on the configured `ENTRY_CATALOG_ADMIN_HOST`. The public tenant entrypoint serves tenant authentication only.
2. **Host routing boundary.** `ENTRY_CATALOG_ADMIN_HOST` identifies the platform endpoint. Optional `ENTRY_TENANT_HOST` closes unexpected hosts with HTTP 421 (`MISDIRECTED_REQUEST`). When both are configured they must be distinct valid bare hostnames. Production multi-database mode fails closed (503 `CATALOG_ADMIN_ENDPOINT_NOT_CONFIGURED`) when the platform host is absent. Shared loopback development/test mode retains a compatibility path; it is not available in production.
3. **Surface allowlists and fail-closed routing.** The identity of the endpoint is determined from the trusted server/edge Host value, never from client-side paths or hidden links. The tenant endpoint rejects platform authentication/setup, `/platform-admin`, `/systems`, platform scripts and `/api/v1/catalog/*`. The platform endpoint rejects tenant application routes and assets (e.g. `/erp`, `/app.js`, `/api/v1/auth/systems`, `/settings`). Legacy public auth routes are closed on the configured platform endpoint in favour of the dedicated API paths.
4. **Independent browser sessions.** Platform Catalog sessions use a separate host-only cookie (`entry_catalog_admin_session`) with `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` over HTTPS. Tenant sessions use `entry_session` with `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` over HTTPS. Cookies carry no `Domain` attribute. Cross-domain cookies are not accepted on the wrong host boundary. Legacy `entry_session=catalog.*` compatibility is restricted to shared loopback development mode.
5. **Authentication/session authority separation.** Platform authentication cannot establish tenant authority and tenant authentication cannot establish platform authority. Platform admin endpoints accept only Catalog Administrator login (`mode: catalog`); tenant endpoints reject Catalog Administrator login/setup. Origin validation and CSRF protections apply to state-changing platform requests; CORS is not an authorization boundary. A tenant user cannot read or mutate `/api/v1/catalog/*` via the tenant endpoint.
6. **Network reachability policy.** Separate origin is not treated as privacy. Deployment operators must assess TLS at the trusted reverse proxy/edge, certificate/DNS configuration for both hosts, private ingress/VPN/IP allowlisting where warranted, health checks, startup failure, backup/restore, disaster recovery and safe break-glass procedures. The default loopback bind remains the development baseline; any public/LAN exposure is an explicit deployment decision.
7. **UI contract.** The unauthenticated Auth Shell (#1) contains tenant sign-in, session-expired handling and tenant first-time setup/password reset only. Catalog Administrator sign-in, first-run setup and mandatory first-login reset live on the dedicated `/platform-admin` page and refer to the Platform Catalog Administration Console (#16). The Platform Catalog Admin screen specification consumes this endpoint contract and must not reintroduce platform login into the public tenant shell.

## Alternatives considered

- **Path-only separation on the same public origin (rejected):** same browser origin, cookie scope and routing surface; cannot reliably enforce host/route confusion, session crossover or tenant-to-platform escalation boundaries without the same host-level enforcement, and leaves the platform login on the public entrypoint.
- **Hidden link/client-side route guard (rejected):** not a security control; server/edge must reject disallowed hosts and paths.
- **Dedicated listener/reverse-proxy/edge boundary (adopted through host classification):** smallest change consistent with the existing single-process deployment model, while allowing independently deployed reverse-proxy routing. Physical server separation remains an optional stronger deployment choice, not a prerequisite.
- **VPN-only/IP allowlisting as the sole control (rejected as sole control):** deployment policy is recorded separately and may be layered on top of host/origin separation, but cannot replace application authentication/session isolation.

## Consequences

- Public tenant users no longer see or can invoke Catalog Administrator sign-in; platform administrators use the dedicated endpoint URL configured for their deployment.
- Deployment must configure `ENTRY_CATALOG_ADMIN_HOST` (and preferably `ENTRY_TENANT_HOST`), DNS/TLS/reverse-proxy host routing, and operator/break-glass procedures before using multi-database production Catalog administration.
- Cookie names, attributes and host boundaries differ by authority plane, reducing accidental session crossover.
- Existing loopback development/test flows remain compatible through the shared-loopback compatibility path; production uses strict fail-closed routing.
- Automated integration tests cover tenant/platform surface exclusion, host mismatch fail-closed behaviour, dedicated login/setup, cookie isolation, CSRF and logout clearing. Residual environment-specific verification (real DNS/TLS/reverse proxy) remains a deployment responsibility documented in the issue evidence.
