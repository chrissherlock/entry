# Transactional Event Outbox & Webhook Delivery (`#21`)

## Delivery Semantics
Entry guarantees **at-least-once** delivery for committed domain events (not exactly-once across network boundaries). Consumers **must** deduplicate using the unique `eventId` (`X-Entry-Event-Id` header and `eventId` body field).

## Event Catalogue (Schema Version `1.0`)
| Event Type | Trigger |
|---|---|
| `invoice.posted` | Customer invoice issued via `invoice.issue` |
| `payment.received` | Customer receipt recorded via `receipt.record` |
| `bill.posted` | Supplier bill recorded via `bill.record` |
| `bill.paid` | Supplier payment recorded via `bill.pay` |
| `journal.posted` | External journal posted via `journal.post_external` |
| `journal.reversed` | Posted journal reversed via `journal.reverse` |
| `period.closed` | Accounting period or fiscal year closed |

## Webhook Signature Verification & Secret Rotation
Every delivery carries `X-Entry-Signature: t=<unix_seconds>,v1=<hmac_sha256_hex>` computed over `${timestamp}.${rawBody}`. When rotating a subscription secret (`POST /api/v1/webhooks/subscriptions/:id/rotate-secret`), Entry retains the previous secret so consumers can verify against both secrets during the cutover window.

## Retry, Dead-Letter & Operator Replay
Failed deliveries retry with exponential backoff (`baseBackoffMs * 2^(attempt - 1)`) up to `maxAttempts` (default 5), then move to `dead_letter`. Operators can inspect deliveries via `GET /api/v1/outbox/deliveries?status=dead_letter` and replay safely via `POST /api/v1/outbox/deliveries/:id/replay` (audited as `webhook.delivery_replay`).


## Outbound destination and egress policy (#1122)

The approved policy is implemented in `src/models/integrations/webhook-destination-policy.js` and enforced by `createSubscription()` and every `dispatchPendingDeliveries()` attempt.

- **HTTPS only:** Plain HTTP is rejected with `WEBHOOK_HTTPS_REQUIRED`. A local development exception requires both `webhookPolicy.allowInsecureHttp` and `webhookPolicy.allowLocalDevelopment` and permits only loopback or localhost destinations.
- **URL parsing:** URLs are parsed and canonicalised with the standards-compliant parser. Credentials, fragments, control characters, malformed URLs and unsupported schemes fail closed.
- **Address policy:** Every resolved IPv4 and IPv6 address must be public. Loopback, private, link-local, metadata, carrier-grade NAT, documentation, benchmark, multicast, reserved and IPv4-mapped prohibited ranges are rejected with `WEBHOOK_DESTINATION_FORBIDDEN`.
- **DNS revalidation and pinning:** Hostnames are resolved at subscription creation and again at each dispatch attempt. The production transport pins the validated address with a custom lookup callback, rejects invalid TLS certificates, ignores forwarding proxies and fails closed on unresolved hosts (`WEBHOOK_DESTINATION_UNRESOLVED`).
- **Host allowlist:** Optional `ENTRY_WEBHOOK_ALLOWED_HOSTS` or `webhookPolicy.allowedHosts` restricts destinations to approved canonical hostnames. Unlisted hosts fail with `WEBHOOK_HOST_NOT_ALLOWED`.
- **Redirects:** Redirects are never followed. The fetch-compatible transport sets `redirect: 'manual'`, and any 3xx response becomes `WEBHOOK_REDIRECT_FORBIDDEN` and moves the delivery to `dead_letter`.
- **Failure semantics:** Prohibited destinations and redirects are permanent policy failures and go directly to `dead_letter` without marking delivery successful. Transient network or HTTP failures still use bounded exponential retry and dead-letter recovery. Operator replay and secret rotation remain subject to the same policy.
- **Evidence:** `test/integration/books/webhook-destination-policy.test.js` covers IPv4/IPv6 ranges, malformed URLs, credentials, DNS resolution, mixed public and private results, host allowlists, local development exceptions, creation-time rejection, dispatch-time DNS rebinding, redirect refusal and dead-letter preservation. `test/integration/books/outbox-webhooks.test.js` retains transactional outbox, signature, retry, replay and rotation coverage.

Subscription create, rotate and revoke audit attribution remains owned by #1103.

## Messaging architecture boundary

External webhook delivery is a distinct external notification channel. Module-to-module durable delivery follows the transactional outbox architecture in [Cross-Module Messaging Architecture](cross-module-messaging-architecture.md) and [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md).
