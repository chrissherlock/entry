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
| `inventory.valuation.changed` | Inventory purchase/sale/count via `inventory.event` |
| `journal.posted` | External journal posted via `journal.post_external` |
| `journal.reversed` | Posted journal reversed via `journal.reverse` |
| `period.closed` | Accounting period or fiscal year closed |

## Webhook Signature Verification & Secret Rotation
Every delivery carries `X-Entry-Signature: t=<unix_seconds>,v1=<hmac_sha256_hex>` computed over `${timestamp}.${rawBody}`. When rotating a subscription secret (`POST /api/v1/webhooks/subscriptions/:id/rotate-secret`), Entry retains the previous secret so consumers can verify against both secrets during the cutover window.

## Retry, Dead-Letter & Operator Replay
Failed deliveries retry with exponential backoff (`baseBackoffMs * 2^(attempt - 1)`) up to `maxAttempts` (default 5), then move to `dead_letter`. Operators can inspect deliveries via `GET /api/v1/outbox/deliveries?status=dead_letter` and replay safely via `POST /api/v1/outbox/deliveries/:id/replay` (audited as `webhook.delivery_replay`).
