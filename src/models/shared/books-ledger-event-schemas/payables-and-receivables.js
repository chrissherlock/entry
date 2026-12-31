/**
 * Immutable Books ledger-event payload schemas owned by Payables and Receivables.
 * Source-backed v1 payload contracts; runtime exact-pair lookup remains #1269 AC-03.1.
 * PAYABLES_PAYMENT_DISPATCHED is a receiver-only legacy handler declaration: Payables
 * hands payment batches to Treasury through a separate interaction, not a Books event.
 */
const ARTIFACT_PATH = 'src/models/shared/books-ledger-event-schemas/payables-and-receivables.js';
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
function registration({ contractId, eventType, schemaId, schemaSha256, implementationStatus, producers, evidence, schema }) {
  return deepFreeze({
    contractId, eventType, eventVersion: 1, schemaId,
    schemaArtifact: { path: ARTIFACT_PATH, exportName: `PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${eventType}.schema` },
    schemaSha256, businessOwner: eventType.startsWith('AR_') ? 'entry.books.ar' : 'entry.books.ap',
    producers,
    receiver: { module: 'entry.books', boundary: 'POST /api/v1/ledger-events', source: 'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()' },
    lifecycleStatus: 'ACTIVE', implementationStatus, evidence, replacement: null, schema,
  });
}
export const PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS = deepFreeze({
  PAYABLES_INVOICE_POSTED: registration({
    contractId: 'books.event.payables.invoice.posted.v1', eventType: 'PAYABLES_INVOICE_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/payables.invoice.posted/v1', schemaSha256: '39ed744948be9fbd6439a86f1d2bcacf4499f1f6150d52f4fd99491cce127401',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ap","sourcePath":"apps/payables/service.js","sourceActionRef":"captureAndMatchInvoice()","outboxTable":"payables_events_outbox"}],
    evidence: ["apps/payables/service.js::captureAndMatchInvoice()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "invoiceId",
        "supplierId",
        "subtotalCents",
        "taxCents",
        "taxTreatment",
        "amountCents"
      ],
      "properties": {
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "supplierId": {
          "type": "integer",
          "minimum": 1
        },
        "subtotalCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxTreatment": {
          "type": "string",
          "enum": [
            "TAX_EXCLUSIVE",
            "TAX_INCLUSIVE",
            "NONE",
            "GST_FREE"
          ]
        },
        "amountCents": {
          "type": "integer",
          "minimum": 0
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/payables.invoice.posted/v1"
    },
  }),
  PAYABLES_PAYMENT_DISPATCHED: registration({
    contractId: 'books.event.payables.payment.dispatched.v1', eventType: 'PAYABLES_PAYMENT_DISPATCHED',
    schemaId: 'entry://schemas/books/ledger-event/payables.payment.dispatched/v1', schemaSha256: 'f68c974bd3fbdde42b98c6fd2e7ec608f15be19f855745c956c2a639cde799eb',
    implementationStatus: 'DECLARED_ONLY', producers: [],
    evidence: ["src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [],
      "properties": {},
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/payables.payment.dispatched/v1"
    },
  }),
  AR_INVOICE_POSTED: registration({
    contractId: 'books.event.ar.invoice.posted.v1', eventType: 'AR_INVOICE_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/ar.invoice.posted/v1', schemaSha256: '04ff94d26530480c9c3a191055cc2dc198994c81ef0ca9bbb7849405b4928a90',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"createInvoice()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::createInvoice()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "subtotalCents",
        "taxCents",
        "taxTreatment",
        "lines",
        "invoiceId",
        "invoiceType",
        "invoiceNumber",
        "customerId",
        "currency"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 0
        },
        "subtotalCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxTreatment": {
          "type": "string",
          "enum": [
            "TAX_EXCLUSIVE",
            "TAX_INCLUSIVE",
            "NONE",
            "GST_FREE"
          ]
        },
        "lines": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "sourceLineId",
              "lineNumber",
              "amountCents",
              "taxCode"
            ],
            "properties": {
              "sourceLineId": {
                "type": "integer",
                "minimum": 1
              },
              "lineNumber": {
                "type": "integer",
                "minimum": 1
              },
              "amountCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCode": {
                "type": "string",
                "minLength": 1
              },
              "quantityMilli": {
                "type": "integer",
                "minimum": 1
              },
              "unitPriceCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCodeId": {
                "type": "integer",
                "minimum": 1
              },
              "taxCodeVersionId": {
                "type": "integer",
                "minimum": 1
              },
              "taxRateBps": {
                "type": "integer",
                "minimum": 0,
                "maximum": 10000
              },
              "taxAppliesTo": {
                "type": "string",
                "enum": [
                  "sales"
                ]
              },
              "taxIsRecoverable": {
                "type": "boolean"
              },
              "taxReportCategory": {
                "type": "string",
                "minLength": 1
              }
            },
            "forbiddenProperties": [
              "journalLines",
              "postingLines",
              "glLines",
              "debits",
              "credits",
              "trustedProducer",
              "verifiedSignature",
              "bypassAuth"
            ]
          }
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceType": {
          "type": "string",
          "enum": [
            "INVOICE",
            "CREDIT_MEMO",
            "DEBIT_MEMO",
            "LATE_FEE"
          ]
        },
        "invoiceNumber": {
          "type": "string",
          "minLength": 1
        },
        "customerId": {
          "type": "integer",
          "minimum": 1
        },
        "currency": {
          "type": "string",
          "minLength": 3,
          "maxLength": 3
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.invoice.posted/v1"
    },
  }),
  AR_CREDIT_MEMO_POSTED: registration({
    contractId: 'books.event.ar.credit.memo.posted.v1', eventType: 'AR_CREDIT_MEMO_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/ar.credit.memo.posted/v1', schemaSha256: '13dde08f2250356df193e12faabbef9209fb3023ed9e158d71f1db3868104b07',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"approveCreditMemo()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::approveCreditMemo()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "subtotalCents",
        "taxCents",
        "taxTreatment",
        "lines",
        "invoiceId",
        "originalInvoiceId",
        "invoiceType",
        "invoiceNumber",
        "customerId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 0
        },
        "subtotalCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxTreatment": {
          "type": "string",
          "enum": [
            "TAX_EXCLUSIVE",
            "TAX_INCLUSIVE",
            "NONE",
            "GST_FREE"
          ]
        },
        "lines": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "sourceLineId",
              "lineNumber",
              "amountCents",
              "taxCode"
            ],
            "properties": {
              "sourceLineId": {
                "type": "integer",
                "minimum": 1
              },
              "lineNumber": {
                "type": "integer",
                "minimum": 1
              },
              "amountCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCode": {
                "type": "string",
                "minLength": 1
              },
              "quantityMilli": {
                "type": "integer",
                "minimum": 1
              },
              "unitPriceCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCodeId": {
                "type": "integer",
                "minimum": 1
              },
              "taxCodeVersionId": {
                "type": "integer",
                "minimum": 1
              },
              "taxRateBps": {
                "type": "integer",
                "minimum": 0,
                "maximum": 10000
              },
              "taxAppliesTo": {
                "type": "string",
                "enum": [
                  "sales"
                ]
              },
              "taxIsRecoverable": {
                "type": "boolean"
              },
              "taxReportCategory": {
                "type": "string",
                "minLength": 1
              }
            },
            "forbiddenProperties": [
              "journalLines",
              "postingLines",
              "glLines",
              "debits",
              "credits",
              "trustedProducer",
              "verifiedSignature",
              "bypassAuth"
            ]
          }
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceType": {
          "type": "string",
          "enum": [
            "INVOICE",
            "CREDIT_MEMO",
            "DEBIT_MEMO",
            "LATE_FEE"
          ]
        },
        "invoiceNumber": {
          "type": "string",
          "minLength": 1
        },
        "customerId": {
          "type": "integer",
          "minimum": 1
        },
        "originalInvoiceId": {
          "type": "integer",
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.credit.memo.posted/v1"
    },
  }),
  AR_DEBIT_MEMO_POSTED: registration({
    contractId: 'books.event.ar.debit.memo.posted.v1', eventType: 'AR_DEBIT_MEMO_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/ar.debit.memo.posted/v1', schemaSha256: 'd3b2f9d04a9e6f0bf96f008e00f59ebd26d524a1ff3a134f9b663490dcb2119a',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"approveAdjustment()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::approveAdjustment()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "subtotalCents",
        "taxCents",
        "taxTreatment",
        "lines",
        "invoiceId",
        "relatedInvoiceId",
        "invoiceType",
        "invoiceNumber",
        "customerId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 0
        },
        "subtotalCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxTreatment": {
          "type": "string",
          "enum": [
            "TAX_EXCLUSIVE",
            "TAX_INCLUSIVE",
            "NONE",
            "GST_FREE"
          ]
        },
        "lines": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "sourceLineId",
              "lineNumber",
              "amountCents",
              "taxCode"
            ],
            "properties": {
              "sourceLineId": {
                "type": "integer",
                "minimum": 1
              },
              "lineNumber": {
                "type": "integer",
                "minimum": 1
              },
              "amountCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCode": {
                "type": "string",
                "minLength": 1
              },
              "quantityMilli": {
                "type": "integer",
                "minimum": 1
              },
              "unitPriceCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCodeId": {
                "type": "integer",
                "minimum": 1
              },
              "taxCodeVersionId": {
                "type": "integer",
                "minimum": 1
              },
              "taxRateBps": {
                "type": "integer",
                "minimum": 0,
                "maximum": 10000
              },
              "taxAppliesTo": {
                "type": "string",
                "enum": [
                  "sales"
                ]
              },
              "taxIsRecoverable": {
                "type": "boolean"
              },
              "taxReportCategory": {
                "type": "string",
                "minLength": 1
              }
            },
            "forbiddenProperties": [
              "journalLines",
              "postingLines",
              "glLines",
              "debits",
              "credits",
              "trustedProducer",
              "verifiedSignature",
              "bypassAuth"
            ]
          }
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceType": {
          "type": "string",
          "enum": [
            "INVOICE",
            "CREDIT_MEMO",
            "DEBIT_MEMO",
            "LATE_FEE"
          ]
        },
        "invoiceNumber": {
          "type": "string",
          "minLength": 1
        },
        "customerId": {
          "type": "integer",
          "minimum": 1
        },
        "relatedInvoiceId": {
          "type": "integer",
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.debit.memo.posted/v1"
    },
  }),
  AR_LATE_FEE_POSTED: registration({
    contractId: 'books.event.ar.late.fee.posted.v1', eventType: 'AR_LATE_FEE_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/ar.late.fee.posted/v1', schemaSha256: '436f9d26dc3a4e313e535f43d581fc61aadf631a33d023d1c464a73f77b8ff3e',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"approveAdjustment()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::approveAdjustment()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "subtotalCents",
        "taxCents",
        "taxTreatment",
        "lines",
        "invoiceId",
        "relatedInvoiceId",
        "invoiceType",
        "invoiceNumber",
        "customerId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 0
        },
        "subtotalCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxCents": {
          "type": "integer",
          "minimum": 0
        },
        "taxTreatment": {
          "type": "string",
          "enum": [
            "TAX_EXCLUSIVE",
            "TAX_INCLUSIVE",
            "NONE",
            "GST_FREE"
          ]
        },
        "lines": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "sourceLineId",
              "lineNumber",
              "amountCents",
              "taxCode"
            ],
            "properties": {
              "sourceLineId": {
                "type": "integer",
                "minimum": 1
              },
              "lineNumber": {
                "type": "integer",
                "minimum": 1
              },
              "amountCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCode": {
                "type": "string",
                "minLength": 1
              },
              "quantityMilli": {
                "type": "integer",
                "minimum": 1
              },
              "unitPriceCents": {
                "type": "integer",
                "minimum": 0
              },
              "taxCodeId": {
                "type": "integer",
                "minimum": 1
              },
              "taxCodeVersionId": {
                "type": "integer",
                "minimum": 1
              },
              "taxRateBps": {
                "type": "integer",
                "minimum": 0,
                "maximum": 10000
              },
              "taxAppliesTo": {
                "type": "string",
                "enum": [
                  "sales"
                ]
              },
              "taxIsRecoverable": {
                "type": "boolean"
              },
              "taxReportCategory": {
                "type": "string",
                "minLength": 1
              }
            },
            "forbiddenProperties": [
              "journalLines",
              "postingLines",
              "glLines",
              "debits",
              "credits",
              "trustedProducer",
              "verifiedSignature",
              "bypassAuth"
            ]
          }
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceType": {
          "type": "string",
          "enum": [
            "INVOICE",
            "CREDIT_MEMO",
            "DEBIT_MEMO",
            "LATE_FEE"
          ]
        },
        "invoiceNumber": {
          "type": "string",
          "minLength": 1
        },
        "customerId": {
          "type": "integer",
          "minimum": 1
        },
        "relatedInvoiceId": {
          "type": "integer",
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.late.fee.posted/v1"
    },
  }),
  AR_CASH_RECEIVED: registration({
    contractId: 'books.event.ar.cash.received.v1', eventType: 'AR_CASH_RECEIVED',
    schemaId: 'entry://schemas/books/ledger-event/ar.cash.received/v1', schemaSha256: 'cf8ac22ada5d68f7891b36192483e213acfff0b37a901f951988c1710ecd0446',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"recordReceipt()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::recordReceipt()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "receiptId",
        "customerId",
        "receiptReference",
        "method"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 1
        },
        "receiptId": {
          "type": "integer",
          "minimum": 1
        },
        "customerId": {
          "type": [
            "integer",
            "null"
          ],
          "minimum": 1
        },
        "receiptReference": {
          "type": "string",
          "maxLength": 120
        },
        "method": {
          "type": "string",
          "enum": [
            "ACH",
            "EFT",
            "CHECK",
            "CARD",
            "WIRE",
            "CASH",
            "OTHER"
          ]
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.cash.received/v1"
    },
  }),
  AR_CASH_APPLIED: registration({
    contractId: 'books.event.ar.cash.applied.v1', eventType: 'AR_CASH_APPLIED',
    schemaId: 'entry://schemas/books/ledger-event/ar.cash.applied/v1', schemaSha256: '1965a0662c5b58fbb77f2ae46830241675e47eb7b98d77aa9976265fb7bafbe4',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"applyReceipt()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::applyReceipt()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "receiptId",
        "invoiceId",
        "applicationId",
        "customerId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 1
        },
        "receiptId": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "applicationId": {
          "type": "integer",
          "minimum": 1
        },
        "customerId": {
          "type": "integer",
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.cash.applied/v1"
    },
  }),
  AR_BAD_DEBT_PROVISION: registration({
    contractId: 'books.event.ar.bad.debt.provision.v1', eventType: 'AR_BAD_DEBT_PROVISION',
    schemaId: 'entry://schemas/books/ledger-event/ar.bad.debt.provision/v1', schemaSha256: '666c65e5cb3d411fd9ffc54987744c2563538c67d19c64d55b9cfdd1837021ca',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"createBadDebtProvision()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::createBadDebtProvision()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "provisionId",
        "period",
        "riskClass",
        "customerId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 1
        },
        "provisionId": {
          "type": "integer",
          "minimum": 1
        },
        "period": {
          "type": "string",
          "pattern": "^\\d{4}-(0[1-9]|1[0-2])$"
        },
        "riskClass": {
          "type": "string",
          "minLength": 1
        },
        "customerId": {
          "type": [
            "integer",
            "null"
          ],
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.bad.debt.provision/v1"
    },
  }),
  AR_WRITE_OFF: registration({
    contractId: 'books.event.ar.write.off.v1', eventType: 'AR_WRITE_OFF',
    schemaId: 'entry://schemas/books/ledger-event/ar.write.off/v1', schemaSha256: '2dcc978145110d346c27cb0a30fbf332fb559351990a3eab8b0d4e2981df7823',
    implementationStatus: 'IMPLEMENTED', producers: [{"module":"entry.books.ar","sourcePath":"apps/receivables/service.js","sourceActionRef":"approveWriteOff()","outboxTable":"ar_events_outbox"}],
    evidence: ["apps/receivables/service.js::approveWriteOff()","src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()"], schema: {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "amountCents",
        "invoiceId",
        "writeOffId"
      ],
      "properties": {
        "amountCents": {
          "type": "integer",
          "minimum": 1
        },
        "invoiceId": {
          "type": "integer",
          "minimum": 1
        },
        "writeOffId": {
          "type": "integer",
          "minimum": 1
        }
      },
      "forbiddenProperties": [
        "journalLines",
        "postingLines",
        "glLines",
        "debits",
        "credits",
        "trustedProducer",
        "verifiedSignature",
        "bypassAuth"
      ],
      "$id": "entry://schemas/books/ledger-event/ar.write.off/v1"
    },
  }),
});
